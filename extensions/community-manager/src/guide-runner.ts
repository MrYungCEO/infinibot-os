/**
 * 1:1 guide threads — the Discord side. Decides (guide.ts criteria + guards), opens a PRIVATE
 * thread under the Guide channel (invite-only: the member + the bot; staff with Manage Threads
 * see it), welcomes, qualifies with select menus, routes with direct links (routing.ts), grants
 * the interest roles the member is entitled to, answers free text with the owner's model (or
 * fixed replies), hands off to a human on request / when stuck, and archives idle threads with
 * a transcript summary to staff.
 *
 * Safety layers (all must allow it):
 *   1. guide.mode: "off" (default) | "test" (only the staff test role / ids) | "on"
 *   2. engine gate: paused stops everything; mode "live", or "guide" in liveModules while in
 *      Shadow, is needed to act — otherwise every decision is only logged
 *   3. guards: staff, role/channel lists, opt-out, human thread exists, open guide, caps, cooldown
 */

import { assertCompliantOutbound, OutboundBlockedError } from "./compliance.js";
import type { ActivityKind, GuideSession, GuideTrigger, Lead, LiveModule, RolePurpose, Settings } from "./contract.js";
import { GUIDE_TRIGGER_LABELS, ROLE_PURPOSES } from "./contract.js";
import { offerLabels } from "./routing.js";
import {
  cleanAiReply,
  detectMessageTrigger,
  guideVocab,
  evaluateGuideGuards,
  guideButtons,
  guideChannelId,
  guideClosingText,
  guideHandoffText,
  guideOf,
  guideQuestionComponents,
  guideQuestionsLeft,
  guideRouteText,
  guideSummary,
  guideSummaryChannelId,
  guideSystemPrompt,
  guideWelcome,
  soundsStuck,
  staffRoleIds,
  StuckTracker,
  wantsHuman,
  wantsStop,
} from "./guide.js";
import { scoreLead } from "./scoring.js";
import type { CommunityStore } from "./store.js";

type RestOpts = { botToken: string; guildId: string };
type Reply = { content: string; ephemeral?: boolean; components?: unknown[] };
type User = { id: string; username: string; bot?: boolean };

/** What the runner needs from the engine (its gate, REST and log). */
export type GuideHost = {
  store: CommunityStore;
  rest: {
    createPrivateThread: (o: RestOpts, channelId: string, name: string, options?: { autoArchiveMinutes?: 60 | 1440 | 4320 | 10080 }) => Promise<{ id: string; name: string }>;
    addThreadMember: (o: RestOpts, threadId: string, userId: string) => Promise<void>;
    sendMessage: (o: RestOpts, channelId: string, content: string, options?: { components?: unknown[]; allowedMentions?: { parse?: Array<"users" | "roles" | "everyone">; users?: string[]; roles?: string[] } }) => Promise<{ id: string }>;
    assignRole: (o: RestOpts, userId: string, roleId: string, reason?: string) => Promise<void>;
    getMember: (o: RestOpts, userId: string) => Promise<{ roles: string[] } | null>;
    archiveThread?: (o: RestOpts, threadId: string, options?: { locked?: boolean; reason?: string }) => Promise<void>;
  };
  actState: (s: Settings, module?: LiveModule) => { act: boolean; why: string };
  opts: (s: Settings) => RestOpts | null;
  activity: (kind: ActivityKind, text: string, dry?: boolean) => void;
  alertOwner?: ((a: { title: string; body: string; severity?: "warning" | "critical"; link?: string }) => Promise<void>) | null;
  /** One completion on the owner's default model (null = fixed replies only). */
  llm?: ((system: string, user: string) => Promise<string>) | null;
  log?: { warn: (m: string) => void } | null;
};

const ROLE_LABEL = new Map(ROLE_PURPOSES.map((r) => [r.id, r.label]));
const ROLES_TTL_MS = 10 * 60_000;
const SKIP_LOG_EVERY_MS = 60 * 60_000;

export type ConsiderResult = { opened: GuideSession | null; reason: string };

export class GuideRunner {
  private stuck = new StuckTracker();
  private roleCache = new Map<string, { roles: string[] | null; at: number }>();
  private lastSkipLog = new Map<string, number>();
  private pending = new Set<Promise<unknown>>();

  constructor(private h: GuideHost) {}

  /**
   * Run slow follow-up work (close: archive + AI gist + summary; hand-off: pings + owner alert)
   * after a button press has been answered — Discord needs the interaction reply within 3 s.
   */
  private background(task: () => Promise<unknown>): void {
    const p = task()
      .catch((err) => this.h.log?.warn(`community guide: background task failed: ${String(err)}`))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Wait for background guide work (tests, shutdown). */
  async settle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /** Member role ids: from the event, else a cached REST read (null when unknown). */
  async roles(s: Settings, userId: string, fromEvent?: string[] | null): Promise<string[] | null> {
    if (Array.isArray(fromEvent)) {
      this.roleCache.set(userId, { roles: fromEvent, at: Date.now() });
      return fromEvent;
    }
    const hit = this.roleCache.get(userId);
    if (hit && Date.now() - hit.at < ROLES_TTL_MS) return hit.roles;
    const o = this.h.opts(s);
    let roles: string[] | null = null;
    if (o) {
      try {
        roles = (await this.h.rest.getMember(o, userId))?.roles ?? null;
      } catch {
        roles = null;
      }
    }
    this.roleCache.set(userId, { roles, at: Date.now() });
    return roles;
  }

  private isStaff(s: Settings, userId: string, roles: string[] | null): boolean {
    if (this.h.store.listTeam().some((t) => t.discordId === userId && t.active)) return true;
    const staff = staffRoleIds(s);
    return !!roles?.some((r) => staff.includes(r));
  }

  /** A human already handles this member: an open ticket, or a lead an onboarder has claimed. */
  private humanThread(s: Settings, memberId: string): boolean {
    if (this.h.store.openTicketFor(s.guildId!, memberId)) return true;
    const lead = this.h.store.latestLeadFor(s.guildId!, memberId);
    return !!lead && !!lead.assigneeId && (lead.stage === "contacted" || lead.stage === "call_booked" || lead.stage === "offer_sent");
  }

  /** Send into a guide thread (compliance-checked, mentions limited) and log it in the transcript. */
  private async say(
    s: Settings,
    session: GuideSession,
    content: string,
    opts: { components?: unknown[]; roles?: string[] } = {},
  ): Promise<boolean> {
    if (!session.threadId) return false;
    assertCompliantOutbound(content, { extraClaims: s.moderation.extraBannedClaims, disclaimer: s.compliance.disclaimer });
    const o = this.h.opts(s);
    if (!o || !this.h.actState(s, "guide").act) return false;
    try {
      await this.h.rest.sendMessage(o, session.threadId, content, {
        components: opts.components,
        allowedMentions: { users: [session.memberId], roles: opts.roles ?? [] },
      });
      this.h.store.addGuideMessage(session.id, "bot", content);
      return true;
    } catch (err) {
      this.h.activity("system", `guide message to <#${session.threadId}> failed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
      return false;
    }
  }

  // ── criteria entry points ───────────────────────────────────────────────

  /** A message in a public channel (not a guide thread). */
  async onPublicMessage(
    s: Settings,
    ev: { channelId: string; author: User; content: string; memberRoleIds?: string[] },
  ): Promise<ConsiderResult | null> {
    const g = guideOf(s);
    if (g.mode === "off") return null;
    const now = Date.now();
    const stuck = g.triggers.stuck && this.stuck.note(ev.channelId, ev.author.id, ev.content, now, g.stuckWindowMinutes * 60_000);
    this.stuck.prune(now, 24 * 3_600_000);
    const hit = stuck ? { trigger: "stuck" as const, detail: ev.content.slice(0, 80) } : detectMessageTrigger(ev.content, g.triggers, guideVocab(s));
    if (!hit) return null;
    return this.consider(s, ev.author, hit.trigger, hit.detail, { channelId: ev.channelId, roleIds: ev.memberRoleIds });
  }

  /** The member finished the onboarding questions. */
  async onIntakeComplete(s: Settings, user: User, lead: Lead): Promise<ConsiderResult | null> {
    if (guideOf(s).mode === "off") return null;
    return this.consider(s, user, "intake-complete", `score ${lead.score} · ${offerLabels(s)[lead.primaryOffer]}`, { score: lead.score });
  }

  /**
   * Decide and (when every layer allows it) open the guide thread. Never throws; the reason
   * says which guard / gate stopped it.
   */
  async consider(
    s: Settings,
    user: User,
    trigger: GuideTrigger,
    detail: string,
    ctx: { channelId?: string | null; roleIds?: string[] | null; score?: number } = {},
  ): Promise<ConsiderResult> {
    try {
      if (!s.guildId) return { opened: null, reason: "no server" };
      if (guideOf(s).mode === "off") return { opened: null, reason: "guide is off" };
      const roles = await this.roles(s, user.id, ctx.roleIds);
      const decision = evaluateGuideGuards({
        settings: s,
        trigger,
        member: user,
        roleIds: roles,
        channelId: ctx.channelId ?? null,
        teamIds: new Set(this.h.store.listTeam().filter((t) => t.active).map((t) => t.discordId)),
        prefs: this.h.store.guidePrefs(s.guildId, user.id),
        openSession: !!this.h.store.openGuideSessionFor(s.guildId, user.id),
        humanThread: this.humanThread(s, user.id),
        threadsLast24h: this.h.store.guideThreadsSince(s.guildId, Date.now() - 86_400_000),
        score: ctx.score,
        now: Date.now(),
      });
      if (!decision.open) {
        this.logSkip(user, trigger, decision.reason);
        return { opened: null, reason: decision.reason };
      }
      const st = this.h.actState(s, "guide");
      if (!st.act) {
        this.logOnce(`would:${user.id}`, () =>
          this.h.activity("guide", `[${st.why}] would open a private 1:1 guide thread for @${user.username} (${GUIDE_TRIGGER_LABELS[trigger]})`, true),
        );
        return { opened: null, reason: st.why };
      }
      const opened = await this.open(s, user, trigger, detail, ctx.channelId ?? null);
      return { opened, reason: opened ? "opened" : "open failed" };
    } catch (err) {
      this.h.log?.warn(`community guide: consider failed: ${String(err)}`);
      return { opened: null, reason: `error: ${String(err instanceof Error ? err.message : err).slice(0, 120)}` };
    }
  }

  private logOnce(key: string, fn: () => void): void {
    const now = Date.now();
    const last = this.lastSkipLog.get(key) ?? 0;
    if (now - last < SKIP_LOG_EVERY_MS) return;
    this.lastSkipLog.set(key, now);
    if (this.lastSkipLog.size > 5000) this.lastSkipLog.clear();
    fn();
  }

  private logSkip(user: User, trigger: GuideTrigger, reason: string): void {
    // "off" and the routine guards stay out of the feed; the interesting ones are logged once an hour per member.
    if (reason === "guide is off" || reason === "cooldown" || reason === "a guide thread is already open" || reason.startsWith("test mode")) return;
    this.logOnce(`skip:${user.id}:${reason}`, () =>
      this.h.activity("guide", `no 1:1 guide for @${user.username} (${GUIDE_TRIGGER_LABELS[trigger]}): ${reason}`, true),
    );
  }

  // ── open ────────────────────────────────────────────────────────────────

  private async open(s: Settings, user: User, trigger: GuideTrigger, detail: string, sourceChannelId: string | null): Promise<GuideSession | null> {
    const o = this.h.opts(s);
    const parent = guideChannelId(s);
    if (!o || !parent) {
      this.h.activity("system", "skipped a 1:1 guide thread: no bot token, server or guide channel", true);
      return null;
    }
    const g = guideOf(s);
    let threadId: string;
    try {
      const thread = await this.h.rest.createPrivateThread(o, parent, `Guide · ${user.username}`, { autoArchiveMinutes: g.autoArchiveMinutes });
      threadId = thread.id;
    } catch (err) {
      this.h.activity("system", `failed to open a 1:1 guide thread for @${user.username}: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
      return null;
    }
    try {
      await this.h.rest.addThreadMember(o, threadId, user.id);
    } catch (err) {
      this.h.activity("system", `could not add @${user.username} to guide thread <#${threadId}>: ${String(err).slice(0, 120)}`);
      await this.h.rest.archiveThread?.(o, threadId, { locked: true, reason: "guide: member could not be added" }).catch(() => {});
      return null;
    }
    let session = this.h.store.createGuideSession({ guildId: s.guildId!, memberId: user.id, username: user.username, threadId, trigger, triggerDetail: detail });
    this.h.store.markGuideOpened(s.guildId!, user.id);
    this.h.activity("guide", `opened a private 1:1 guide thread for @${user.username} (${GUIDE_TRIGGER_LABELS[trigger]})`);

    const welcome = guideWelcome(user.username, user.id, trigger, sourceChannelId);
    const answers = this.h.store.answers(s.guildId!, user.id);
    const left = guideQuestionsLeft(s.questions, answers, trigger === "trading-intent", s);
    if (left.length === 0) {
      const { text } = await this.routeAndGrant(s, session, user);
      session = this.h.store.getGuideSession(session.id) ?? session;
      await this.say(s, session, `${welcome}\n\n${text}`, { components: guideButtons(session.id) });
    } else {
      const q = left[0]!;
      await this.say(s, session, `${welcome}\n\n**${q.label}**`, {
        components: [...guideQuestionComponents(session.id, q), ...guideButtons(session.id)],
      });
    }
    return this.h.store.getGuideSession(session.id);
  }

  /** Route from the stored answers, grant entitled interest roles, make sure a lead exists. */
  private async routeAndGrant(s: Settings, session: GuideSession, user: User): Promise<{ text: string }> {
    const answers = this.h.store.answers(s.guildId!, user.id);
    const result = scoreLead(s.questions, answers, s);
    const route = result.route;
    const granted = new Set(session.rolesGranted);
    for (const purpose of result.roles) {
      const roleId = s.roleMap[purpose];
      const label = ROLE_LABEL.get(purpose as RolePurpose) ?? purpose;
      if (!roleId || granted.has(label)) continue;
      const o = this.h.opts(s);
      if (!o || !this.h.actState(s, "guide").act) continue;
      try {
        await this.h.rest.assignRole(o, user.id, roleId, "Community Manager: 1:1 guide route");
        granted.add(label);
        this.h.activity("guide", `gave @${user.username} the ${label} role (guide)`);
      } catch (err) {
        this.h.activity("system", `guide role ${label} for @${user.username} failed: ${String(err).slice(0, 120)}`);
      }
    }
    if (!this.h.store.latestLeadFor(s.guildId!, user.id)) {
      this.h.store.createLead({
        guildId: s.guildId!,
        memberId: user.id,
        username: user.username,
        primaryOffer: route.primaryOffer,
        secondaryOffer: route.secondaryOffer,
        cta: route.cta,
        routeReason: route.reason,
        score: result.score,
        tier: result.tier,
        breakdown: result.breakdown,
        stage: "new",
        assigneeId: null,
        assigneeName: null,
        slaDueAt: null,
        threadId: session.threadId,
      });
      this.h.store.bumpMetric(s.guildId!, "leads");
    }
    this.h.store.updateGuideSession(session.id, {
      state: session.state === "handoff" ? "handoff" : "routed",
      primaryOffer: route.primaryOffer,
      secondaryOffer: route.secondaryOffer,
      routeReason: route.reason,
      rolesGranted: [...granted],
    });
    this.h.activity("guide", `guided @${user.username} → ${offerLabels(s)[route.primaryOffer]} + ${offerLabels(s)[route.secondaryOffer]}`);
    return { text: guideRouteText(route, [...granted], s) };
  }

  // ── inside the thread ───────────────────────────────────────────────────

  /** True when `channelId` is a guide thread (the message was handled here). */
  async onThreadMessage(s: Settings, ev: { channelId: string; author: User; content: string; memberRoleIds?: string[] }): Promise<boolean> {
    const session = this.h.store.guideSessionByThread(ev.channelId);
    if (!session) return false;
    if (session.state === "closed" || ev.author.bot) return true;
    const now = Date.now();
    if (ev.author.id !== session.memberId) {
      this.h.store.addGuideMessage(session.id, "staff", ev.content);
      if (!session.humanJoined) {
        this.h.store.updateGuideSession(session.id, { humanJoined: true });
        this.h.activity("guide", `staff @${ev.author.username} joined the guide thread for @${session.username} — the AI stays quiet`);
      } else {
        this.h.store.updateGuideSession(session.id, {});
      }
      return true;
    }
    this.h.store.addGuideMessage(session.id, "member", ev.content, now);
    let cur = this.h.store.updateGuideSession(session.id, { memberMessages: session.memberMessages + 1, lastMemberAt: now }) ?? session;
    const g = guideOf(s);
    const st = this.h.actState(s, "guide");
    if (wantsStop(ev.content)) {
      this.h.store.setGuideOptOut(s.guildId!, session.memberId, true);
      await this.close(s, cur, "stop");
      return true;
    }
    if (wantsHuman(ev.content)) {
      await this.handoff(s, cur, "member asked for a human");
      return true;
    }
    if (cur.state === "handoff" || cur.humanJoined || !st.act || g.mode === "off") return true;
    if (soundsStuck(ev.content)) {
      const n = this.h.store.guideCounters(cur.id).stuckSignals + 1;
      cur = this.h.store.updateGuideSession(cur.id, { stuckSignals: n }) ?? cur;
      if (n >= 2) {
        await this.handoff(s, cur, "member still stuck after the guide's answers");
        return true;
      }
    }
    if (cur.aiTurns >= g.maxAiTurns) {
      await this.handoff(s, cur, `reply limit (${g.maxAiTurns}) reached`);
      return true;
    }
    await this.reply(s, cur);
    return true;
  }

  private fixedReply(s: Settings, session: GuideSession): string {
    if (!session.primaryOffer) return "Pick an option in the menu above so I can point you to the right place — or press **Talk to a human**.";
    const answers = this.h.store.answers(s.guildId!, session.memberId);
    const route = scoreLead(s.questions, answers, s).route;
    return `Your next step is still:\n${route.cta}\nFor anything else, press **Talk to a human** and the team will reply here.`;
  }

  private async reply(s: Settings, session: GuideSession): Promise<void> {
    const g = guideOf(s);
    let text: string | null = null;
    let handoff: string | null = null;
    if (g.aiReplies && this.h.llm) {
      try {
        const transcript = this.h.store
          .guideMessages(session.id, 12)
          .map((m) => `${m.role === "member" ? "Member" : m.role === "staff" ? "Staff" : "Guide"}: ${m.text}`)
          .join("\n");
        const raw = await this.h.llm(guideSystemPrompt(s, session), `Conversation so far:\n${transcript}\n\nReply to the member's last message.`);
        const cleaned = cleanAiReply(raw ?? "");
        if (!cleaned.text) throw new Error("empty reply");
        assertCompliantOutbound(cleaned.text, { extraClaims: s.moderation.extraBannedClaims, disclaimer: s.compliance.disclaimer });
        text = cleaned.text;
        if (cleaned.handoff) handoff = "the AI was not confident / sensitive topic";
      } catch (err) {
        if (err instanceof OutboundBlockedError) {
          handoff = "AI reply blocked by the compliance filter";
        } else {
          const failures = this.h.store.guideCounters(session.id).aiFailures + 1;
          this.h.store.updateGuideSession(session.id, { aiFailures: failures });
          this.h.log?.warn(`community guide: AI reply failed: ${String(err).slice(0, 160)}`);
          if (failures >= 2) handoff = "the AI could not answer twice";
        }
        text = null;
      }
    }
    if (!text && !handoff) text = this.fixedReply(s, session);
    if (text) {
      const sent = await this.say(s, session, text, { components: guideButtons(session.id) });
      if (sent) this.h.store.updateGuideSession(session.id, { aiTurns: session.aiTurns + 1 });
    }
    if (handoff) await this.handoff(s, this.h.store.getGuideSession(session.id) ?? session, handoff);
  }

  // ── components ──────────────────────────────────────────────────────────

  /** `cm:a=g;s=<session>;c=human|done|stop` */
  async onButton(s: Settings, user: User & { memberRoleIds?: string[] }, sessionId: string, choice: string): Promise<Reply> {
    const session = this.h.store.getGuideSession(sessionId);
    if (!session || session.state === "closed") return { content: "This guide thread is closed. Ask in the server or open a ticket any time." };
    const isMember = user.id === session.memberId;
    if (!isMember) {
      const staff = this.isStaff(s, user.id, await this.roles(s, user.id, user.memberRoleIds));
      if (!staff) return { content: "These buttons belong to the member this thread is for." };
      if (choice === "done" || choice === "stop") {
        this.background(() => this.close(s, session, "staff"));
        return { content: "Closing — the summary goes to staff." };
      }
      return { content: "You're staff — just reply in the thread; the AI stays quiet once you do." };
    }
    if (choice === "human") {
      this.background(() => this.handoff(s, session, "member pressed Talk to a human"));
      return { content: "On it — I'm pinging the team; someone will reply right here." };
    }
    if (choice === "stop") {
      this.h.store.setGuideOptOut(s.guildId!, session.memberId, true);
      this.background(() => this.close(s, session, "stop"));
      return { content: "Got it — no more guide threads for you. Staff are still here if you need them." };
    }
    if (choice === "done") {
      this.background(() => this.close(s, session, "done"));
      return { content: "Glad you're sorted! Closing this thread." };
    }
    return { content: "Unknown option." };
  }

  /** `cmsel:g=<session>;q=<question>` — one qualifying answer. */
  async onAnswer(s: Settings, user: User, sessionId: string, questionId: string, value: string): Promise<Reply> {
    const session = this.h.store.getGuideSession(sessionId);
    if (!session || session.state === "closed") return { content: "This guide thread is closed." };
    if (user.id !== session.memberId) return { content: "Only the member this thread is for can answer here." };
    const q = s.questions.find((x) => x.id === questionId);
    const opt = q?.options.find((o) => o.value === value);
    if (!q || !opt) return { content: "That question has changed — press **Talk to a human** and the team will help." };
    this.h.store.recordAnswer(s.guildId!, user.id, q.id, value);
    this.h.store.addGuideMessage(session.id, "member", `${q.label} → ${opt.label}`);
    const left = guideQuestionsLeft(s.questions, this.h.store.answers(s.guildId!, user.id), session.trigger === "trading-intent", s);
    if (left.length) {
      const next = left[0]!;
      this.h.store.addGuideMessage(session.id, "bot", next.label);
      return { content: `**${next.label}**`, components: [...guideQuestionComponents(session.id, next), ...guideButtons(session.id)], ephemeral: false };
    }
    const { text } = await this.routeAndGrant(s, session, user);
    assertCompliantOutbound(text, { extraClaims: s.moderation.extraBannedClaims, disclaimer: s.compliance.disclaimer });
    this.h.store.addGuideMessage(session.id, "bot", text);
    return { content: text, components: guideButtons(session.id), ephemeral: false };
  }

  // ── hand-off + close ────────────────────────────────────────────────────

  async handoff(s: Settings, session: GuideSession, reason: string): Promise<void> {
    if (session.state === "handoff" || session.state === "closed") return;
    const cur = this.h.store.updateGuideSession(session.id, { state: "handoff", handoffReason: reason }) ?? session;
    const pingRoles = staffRoleIds(s).slice(0, 3);
    await this.say(s, cur, guideHandoffText(pingRoles), { roles: pingRoles }).catch(() => false);
    const o = this.h.opts(s);
    const lead = this.h.store.latestLeadFor(s.guildId!, session.memberId);
    if (o && lead?.assigneeId && this.h.actState(s, "guide").act) {
      await this.h.rest.addThreadMember(o, session.threadId ?? "", lead.assigneeId).catch(() => {});
    }
    this.h.activity("guide", `guide hand-off for @${session.username}: ${reason}`);
    if (this.h.actState(s, "guide").act) {
      await this.h.alertOwner?.({
        title: `1:1 guide hand-off: @${session.username}`,
        body: `${reason}${cur.primaryOffer ? ` · routed to ${offerLabels(s)[cur.primaryOffer]}` : ""}. Reply in the thread on Discord.`,
        link: "/community",
      }).catch(() => {});
    }
  }

  async close(s: Settings, session: GuideSession, why: "idle" | "done" | "stop" | "staff"): Promise<GuideSession | null> {
    if (session.state === "closed") return session;
    const st = this.h.actState(s, "guide");
    const o = this.h.opts(s);
    if (st.act && o && session.threadId) {
      await this.say(s, session, guideClosingText(why)).catch(() => false);
      await this.h.rest.archiveThread?.(o, session.threadId, { reason: `guide closed: ${why}` }).catch((err) =>
        this.h.activity("system", `could not archive guide thread <#${session.threadId}>: ${String(err).slice(0, 120)}`),
      );
    }
    const now = Date.now();
    const fresh = this.h.store.getGuideSession(session.id) ?? session;
    const transcript = this.h.store.guideMessages(session.id, 60);
    const label = { idle: "closed after going quiet", done: "member is sorted", stop: "member opted out", staff: "closed by staff" }[why];
    let summary = guideSummary(fresh, transcript, label, now, s);
    if (guideOf(s).aiReplies && this.h.llm && transcript.some((m) => m.role === "member")) {
      try {
        const gist = await this.h.llm(
          "Summarise this support conversation for the staff team in at most 2 short sentences: what the member wanted and what is still open. No names of offers you are unsure of, no advice.",
          transcript.map((m) => `${m.role}: ${m.text}`).join("\n").slice(0, 6000),
        );
        const clean = cleanAiReply(gist ?? "").text.slice(0, 400);
        if (clean) summary += `\nGist: ${clean}`;
      } catch {
        // deterministic summary is enough
      }
    }
    const closed = this.h.store.updateGuideSession(session.id, { state: "closed", closedAt: now, summary });
    const ch = guideSummaryChannelId(s);
    if (ch && st.act && o) {
      try {
        assertCompliantOutbound(summary, { extraClaims: s.moderation.extraBannedClaims, disclaimer: s.compliance.disclaimer });
        await this.h.rest.sendMessage(o, ch, summary.slice(0, 1900), { allowedMentions: { parse: [] } });
      } catch (err) {
        this.h.activity("system", `guide summary post failed: ${String(err).slice(0, 120)}`);
      }
    }
    this.h.activity("guide", `closed the guide thread for @${session.username} (${label})`, !st.act);
    return closed;
  }

  /** Close idle guide threads (called from the engine ticker). */
  async tick(s: Settings, now = Date.now()): Promise<number> {
    if (!s.guildId || !this.h.actState(s, "guide").act) return 0;
    const g = guideOf(s);
    let n = 0;
    for (const session of this.h.store.idleGuideSessions(now - g.idleCloseHours * 3_600_000)) {
      await this.close(s, session, "idle");
      n += 1;
    }
    return n;
  }
}
