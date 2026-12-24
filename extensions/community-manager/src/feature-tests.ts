/**
 * "Send a test" per feature. Unlike the sandbox dry run (setup.ts runTestRun),
 * these really post on Discord, but only where staff look: the Bot test channel
 * (→ Staff → Mod log), or a private thread nobody else can see. No member is
 * pinged, DMed, timed out or given a role. Everything a test creates is put in
 * the undo log so the dashboard can remove it with one click.
 *
 *   greeting    the real welcome post (embed + link buttons) for a pretend member
 *   onboarding  the Verify panel members will see, plus a check that the roles are reachable
 *   moderation  a scam-looking message posted and removed again + a mod-log entry
 *   disclaimer  a bot post with the risk disclaimer footer
 *   tickets     a private test ticket thread under the support channel
 *   campaigns   a test scheduled post (no @everyone) + the @everyone approval rule
 *   guide       a private 1:1 guide thread for the Tester role (staff test mode)
 */

import { pingsEveryone } from "./approval-gate.js";
import { classifyMessage, withDisclaimer } from "./compliance.js";
import { CHANNEL_PURPOSES, FEATURE_META, type Feature, type FeatureTest, type Settings } from "./contract.js";
import { verifyPanelComponents, type DiscordPort } from "./engine.js";
import { featureMappingIssues, resolveChannelNeed, testChannelId } from "./features.js";
import { greetingButtons, greetingPost } from "./greeting.js";
import { guideOf, guideWelcome } from "./guide.js";
import { redactToken } from "./setup.js";
import { matchAutoResponse, normalizeAutoResponses } from "./autoresponder.js";
import type { CommunityStore } from "./store.js";

export type FeatureTestDeps = {
  settings: Settings;
  store: Pick<CommunityStore, "addUndo" | "addActivity">;
  rest: Pick<DiscordPort, "sendMessage" | "deleteMessage" | "createPrivateThread" | "archiveThread" | "listRoles" | "getMember" | "getCurrentUser">;
  token: string | null;
  now?: number;
};

const TAG = "[Test] Community Manager";
const NO_PINGS = { parse: [] as Array<"users" | "roles" | "everyone">, users: [] as string[], roles: [] as string[] };

export async function runFeatureTest(feature: Feature, deps: FeatureTestDeps): Promise<FeatureTest> {
  const s = deps.settings;
  const steps: FeatureTest["steps"] = [];
  const step = (label: string, ok: boolean, detail: string) => steps.push({ label, ok, detail });
  const result = (): FeatureTest => {
    const ok = steps.length > 0 && steps.every((x) => x.ok);
    const failed = steps.find((x) => !x.ok);
    return { ok, at: deps.now ?? Date.now(), detail: ok ? `${steps.length}/${steps.length} passed` : `${failed?.label}: ${failed?.detail}`, steps };
  };
  const safe = (err: unknown) => redactToken(err instanceof Error ? err.message : String(err), deps.token).slice(0, 180);

  if (!deps.token || !s.guildId) {
    step("Bot connected and server picked", false, "Finish steps 2 and 3 of the setup first");
    return result();
  }
  const o = { botToken: deps.token, guildId: s.guildId };
  const issues = featureMappingIssues(s, feature);
  if (issues.length) {
    step("Channels and roles mapped", false, issues.join(" "));
    return result();
  }
  const testCh = testChannelId(s);
  const label = FEATURE_META[feature].label;
  const undo = (kind: "delete_message" | "archive_thread", ref: Record<string, string>, what: string) =>
    deps.store.addUndo({ feature, label: `Test: ${what}`, kind, ref, source: "test" });
  const post = async (channelId: string, content: string, extra: Record<string, unknown> = {}, what = "test message") => {
    const msg = await deps.rest.sendMessage(o, channelId, content, { allowedMentions: NO_PINGS, ...extra } as never);
    undo("delete_message", { channelId, messageId: msg.id }, what);
    return msg;
  };
  const needTestChannel = (): string | null => {
    if (testCh) return testCh;
    step("Test channel", false, "Map a Bot test (or Staff / Mod log) channel so tests have a safe place to land");
    return null;
  };

  try {
    switch (feature) {
      case "greeting": {
        const ch = needTestChannel();
        if (!ch) break;
        const me = await deps.rest.getCurrentUser(deps.token);
        const p = greetingPost(s, [{ id: me.id }]);
        const msg = await post(
          ch,
          `${TAG}: this is the welcome post new members get in <#${s.channelMap.welcome}>.\n${p.content}`,
          { embed: p.embed, components: greetingButtons(s), allowedMentions: NO_PINGS },
          "welcome greeting",
        );
        step("Welcome post sent to the test channel", true, `Message ${msg.id.slice(-6)}: check it looks right`);
        step("Welcome channel set", Boolean(s.channelMap.welcome), s.channelMap.welcome ? "Real greetings will go there" : "Map a Welcome channel");
        break;
      }
      case "onboarding": {
        const ch = needTestChannel();
        if (!ch) break;
        await post(ch, `${TAG}: this is the Verify panel members will see in <#${s.channelMap["start-here"]}>. Pressing it here only logs (test mode).`, { components: verifyPanelComponents() }, "Verify panel");
        step("Verify panel sent to the test channel", true, "Buttons render");
        const me = await deps.rest.getCurrentUser(deps.token);
        const [roles, bot] = await Promise.all([deps.rest.listRoles(o), deps.rest.getMember(o, me.id)]);
        const top = Math.max(0, ...(bot?.roles ?? []).map((id) => roles.find((r) => r.id === id)?.position ?? 0));
        for (const purpose of ["unverified", "verified"] as const) {
          const role = roles.find((r) => r.id === s.roleMap[purpose]);
          step(
            `Bot can give the ${purpose} role`,
            Boolean(role && !role.managed && role.position < top),
            !role ? "Role not found" : role.position >= top ? `@${role.name} sits above the bot's role` : `@${role.name} is below the bot`,
          );
        }
        step("Questions ready", s.questions.length > 0 && s.questions.length <= 5, `${s.questions.length} question(s)`);
        break;
      }
      case "moderation": {
        const ch = needTestChannel();
        if (!ch) break;
        const sample = "free nitro here https://discord-nitro.gift/test";
        const finding = classifyMessage(sample, { extraClaims: s.moderation.extraBannedClaims, extraDomains: s.moderation.extraScamDomains, blockInvites: s.moderation.blockInvites });
        step("Scam detector catches a fake Nitro link", Boolean(finding), finding ? `Rule: ${finding.rule}` : "Not caught");
        const msg = await deps.rest.sendMessage(o, ch, `${TAG}: pretend scam message (deleted in a second): ${sample.replace("https://", "hxxps://")}`, { allowedMentions: NO_PINGS });
        await deps.rest.deleteMessage(o, ch, msg.id, "Community Manager test");
        step("Bot can delete a message", true, "Posted and removed again in the test channel");
        const log = s.channelMap["mod-log"]!;
        await post(log, `${TAG}: this is how moderation actions are logged here. No member was affected.`, {}, "mod-log entry");
        step("Mod-log entry posted", true, "Check your mod-log channel");
        break;
      }
      case "disclaimer": {
        const ch = needTestChannel();
        if (!ch) break;
        const text = withDisclaimer(`${TAG}: a bot post in a trading channel looks like this.`, s.compliance.disclaimer);
        step("Disclaimer text set", Boolean(s.compliance.disclaimer.trim()), `${s.compliance.disclaimer.trim().length} characters`);
        await post(ch, text, {}, "disclaimer sample");
        step("Sample post sent to the test channel", true, `${s.compliance.tradingChannelIds.length} trading channel(s) tagged`);
        break;
      }
      case "tickets": {
        const parent = s.channelMap.support!;
        const thread = await deps.rest.createPrivateThread(o, parent, "Test ticket", { autoArchiveMinutes: 60 });
        undo("archive_thread", { threadId: thread.id }, "ticket thread");
        step("Private ticket thread opened", true, `Under the support channel (only staff with Manage Threads see it)`);
        await deps.rest.sendMessage(o, thread.id, `${TAG}: this is what a member sees after pressing **Get help**. Staff answer here. You can close this thread.`, { allowedMentions: NO_PINGS });
        step("Bot can write in ticket threads", true, "Message posted in the thread");
        break;
      }
      case "campaigns": {
        const ch = needTestChannel();
        if (!ch) break;
        step("@everyone posts wait for approval", pingsEveryone("@everyone hi") && !pingsEveryone("hello"), "Checked the approval rule");
        await post(ch, `${TAG}: a scheduled post would look like this in <#${s.channelMap.announcements}>.`, {}, "scheduled post sample");
        step("Sample post sent to the test channel", true, "Posts go to your announcements channel when live");
        break;
      }
      case "autoreplies": {
        const ch = needTestChannel();
        if (!ch) break;
        const rules = normalizeAutoResponses(s.autoResponses ?? []).filter((r) => r.enabled);
        if (!rules.length) {
          step("At least one auto-reply rule", false, "Add a rule on Customize › Auto-replies first");
          break;
        }
        const r = rules[0]!;
        const sample = `hey, ${r.triggers[0]}?`;
        const hit = matchAutoResponse(rules, sample, r.channelIds[0] ?? ch);
        step("A matching message triggers the rule", hit?.id === r.id, `"${sample}" → ${hit ? hit.id : "no match"}`);
        await post(ch, `${TAG}: when someone writes "${r.triggers[0]}" the bot replies:\n${r.reply}`, {}, "auto-reply sample");
        step("Sample reply sent to the test channel", true, `${rules.length} rule(s) on; replies never ping anyone`);
        break;
      }
      case "guide": {
        const parent = resolveChannelNeed(s, ["guide", "help", "start-here"])!;
        const tester = s.roleMap.tester ?? guideOf(s).testRoleId ?? null;
        const thread = await deps.rest.createPrivateThread(o, parent, "Guide test", { autoArchiveMinutes: 60 });
        undo("archive_thread", { threadId: thread.id }, "1:1 guide thread");
        step("Private guide thread opened", true, "Under your guide channel (only the bot, testers and staff with Manage Threads see it)");
        const me = await deps.rest.getCurrentUser(deps.token);
        const intro = guideWelcome("tester", me.id, "manual", null).split(`<@${me.id}>`).join("tester");
        // A role mention in a private thread adds that role's members: the testers, nobody else.
        await deps.rest.sendMessage(o, thread.id, `${TAG}${tester ? ` for <@&${tester}>` : ""}\n\n${intro}`, {
          allowedMentions: tester ? { parse: [], users: [], roles: [tester] } : NO_PINGS,
        });
        step(
          "Testers added",
          true,
          tester ? "Members with the Tester role were added to the thread" : "No Tester role mapped: only staff with Manage Threads can see it",
        );
        break;
      }
    }
  } catch (err) {
    step(`${label} test`, false, safe(err));
  }
  deps.store.addActivity("system", `test ${steps.every((x) => x.ok) && steps.length ? "passed" : "failed"}: ${label}`, true);
  return result();
}

export const purposeName = (p: string) => CHANNEL_PURPOSES.find((x) => x.id === p)?.label ?? p;
