/**
 * Typed client for the community-manager plugin RPCs. Shapes come from the
 * plugin contract (extensions/community-manager/src/contract.ts). The bot
 * token is only ever sent (validate/save), never received.
 */

import {
  RPC,
  type Activity,
  type AnalyticsSummary,
  type Campaign,
  type ComplianceSettings,
  type GuildDiscovery,
  type GuideSession,
  type GuideSettings,
  type GuideTrigger,
  type GuildSummary,
  type IntakeQuestion,
  type Lead,
  type LeadStage,
  type LiveModule,
  type ModAction,
  type ModPreset,
  type Settings,
  type StatusResponse,
  type TeamMember,
  type TestRunResult,
  type Ticket,
  type TicketState,
  type TokenValidation,
  type Feature,
  type FeatureState,
  type FeatureTest,
  type SetupCheckResult,
  type UndoableAction,
  type CommunitySummary,
  type Customization,
  type OfferDef,
  type TemplateId,
  type TemplateSummary,
} from "../src/contract.js";

export interface GatewayCallable {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export type PendingApproval = { id: string; title: string; summary: string; createdAt: number };

export class CommunityApi {
  /** `communityId`: which community every call is for (null = the install's active community). */
  constructor(
    private client: GatewayCallable,
    public communityId: string | null = null,
  ) {}

  private req<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.client.request<T>(method, this.communityId ? { ...params, communityId: this.communityId } : params);
  }

  status = () => this.req<StatusResponse>(RPC.status, {});
  setupState = () => this.req<{ settings: Settings; team: TeamMember[]; status: StatusResponse }>(RPC.setupState, {});
  validateToken = (token?: string) => this.req<TokenValidation & { source: string }>(RPC.validateToken, token ? { token } : {});
  saveToken = (token: string, allowRestart = false) =>
    this.req<TokenValidation & { saved: boolean; needsRestart?: boolean; restarting?: boolean }>(RPC.saveToken, { token, ...(allowRestart ? { allowRestart: true } : {}) });
  guilds = () => this.req<{ guilds: GuildSummary[] }>(RPC.guilds, {});
  selectGuild = (guildId: string) => this.req<{ guild: GuildSummary; settings: Settings }>(RPC.selectGuild, { guildId });
  discovery = () => this.req<GuildDiscovery>(RPC.discovery, {});
  saveMapping = (p: { channelMap: Settings["channelMap"]; roleMap: Settings["roleMap"]; tradingChannelIds: string[] }) =>
    this.req<{ settings: Settings; issues: string[] }>(RPC.saveMapping, p);
  saveQuestions = (questions: IntakeQuestion[], welcomeDm: string, offerLinks?: Settings["offerLinks"]) =>
    this.req<{ settings: Settings; issues: string[] }>(RPC.saveQuestions, { questions, welcomeDm, offerLinks });
  savePreset = (p: { preset: ModPreset; extraBannedClaims?: string[]; extraScamDomains?: string[]; compliance?: Partial<ComplianceSettings> }) =>
    this.req<{ settings: Settings }>(RPC.savePreset, p);
  saveTeam = (team: TeamMember[]) => this.req<{ team: TeamMember[] }>(RPC.saveTeam, { team });
  testRun = () => this.req<TestRunResult>(RPC.testRun, {});
  goLive = (mode: "shadow" | "live", postPanel = false) =>
    this.req<{ ok: boolean; blockers?: string[]; settings?: Settings; verifyPanelPosted?: boolean }>(RPC.goLive, { mode, postPanel });
  liveModules = (modules: LiveModule[]) =>
    this.req<{ mode: string; paused: boolean; liveModules: LiveModule[] }>(RPC.liveModules, { modules });
  pause = (paused: boolean) => this.req<{ paused: boolean; mode: string }>(RPC.pause, { paused });
  activity = (afterId = 0) => this.req<{ items: Activity[] }>(RPC.activity, { afterId, limit: 120 });
  leads = () => this.req<{ leads: Lead[] }>(RPC.leads, {});
  updateLead = (id: string, patch: { stage?: LeadStage; assigneeId?: string }) => this.req<{ lead: Lead }>(RPC.leadUpdate, { id, ...patch });
  modQueue = () => this.req<{ pending: ModAction[]; approvals: PendingApproval[]; recent: ModAction[] }>(RPC.modQueue, {});
  tickets = () => this.req<{ tickets: Ticket[] }>(RPC.tickets, {});
  updateTicket = (id: string, state: TicketState) => this.req<{ ticket: Ticket }>(RPC.ticketUpdate, { id, state });
  campaigns = () => this.req<{ campaigns: Campaign[] }>(RPC.campaigns, {});
  createCampaign = (p: { title: string; content: string; scheduleAt: number; channelId?: string }) => this.req<{ campaign: Campaign }>(RPC.campaignCreate, p);
  cancelCampaign = (id: string) => this.req<{ campaign: Campaign }>(RPC.campaignCancel, { id });
  analytics = (days = 14) => this.req<AnalyticsSummary>(RPC.analytics, { days });
  guideConfig = () =>
    this.req<{
      guide: GuideSettings;
      triggers: Record<GuideTrigger, string>;
      resolved: { threadChannelId: string | null; summaryChannelId: string | null; staffRoleIds: string[]; engine: string };
      openSessions: number;
    }>(RPC.guideConfig, {});
  saveGuideConfig = (guide: Partial<GuideSettings>) =>
    this.req<{ guide: GuideSettings; warnings: string[] }>(RPC.guideSaveConfig, { guide });
  guideSessions = (open = false) => this.req<{ sessions: GuideSession[] }>(RPC.guideSessions, { open, limit: 100 });
  closeGuide = (id: string) => this.req<{ session: GuideSession }>(RPC.guideClose, { id });
  // ── standalone setup + manage ──
  check = () => this.req<SetupCheckResult>(RPC.check, {});
  suggestMapping = () =>
    this.req<{ channelMap: Settings["channelMap"]; roleMap: Settings["roleMap"]; suggested: string[]; discovery: GuildDiscovery }>(RPC.suggestMapping, {});
  createChannel = (purpose: string) =>
    this.req<{ channel: GuildDiscovery["channels"][number]; settings: Settings }>(RPC.createChannel, { purpose });
  createRole = (purpose: string) => this.req<{ role: GuildDiscovery["roles"][number]; settings: Settings }>(RPC.createRole, { purpose });
  inviteUrl = () => this.req<{ inviteUrl: string; permissions: string; applicationId: string }>(RPC.inviteUrl, {});
  enableDiscord = (confirm: boolean) =>
    this.req<{ enabled: boolean; restarting: boolean; needsConfirm?: boolean; message?: string }>(RPC.enableDiscord, { confirm });
  saveFeatures = (features: Partial<Record<Feature, boolean>>) =>
    this.req<{ features: Record<Feature, FeatureState>; settings: Settings; invitePermissions: string }>(RPC.saveFeatures, { features });
  featureTest = (feature: Feature) => this.req<{ feature: Feature; test: FeatureTest; features: Record<Feature, FeatureState> }>(RPC.featureTest, { feature });
  featureGoLive = (feature: Feature, live: boolean, postPanel = false) =>
    this.req<{ ok: boolean; blockers?: string[]; features: Record<Feature, FeatureState>; verifyPanelPosted?: boolean }>(RPC.featureGoLive, { feature, live, postPanel });
  actions = () => this.req<{ actions: UndoableAction[] }>(RPC.actions, { limit: 40 });
  undo = (id: string) => this.req<{ ok: boolean; action: UndoableAction }>(RPC.undo, { id });
  saveGreeting = (p: { greetingIntro: string; greetingLinks: Array<{ label: string; url: string }> }) =>
    this.req<{ settings: Settings }>(RPC.saveQuestions, p);
  /** Core approvals (same queue as Telegram / mobile). */
  resolveApproval = (id: string, action: "approve" | "deny") => this.client.request("approvals.resolve", { id, action });
  // ── communities + customization ──
  communities = () => this.client.request<{ communities: CommunitySummary[]; active: string }>(RPC.communities, {});
  createCommunity = (p: { name: string; template: TemplateId; accountId?: string }) =>
    this.client.request<{ community: CommunitySummary; communities: CommunitySummary[] }>(RPC.communityCreate, p);
  selectCommunity = (communityId: string) => this.client.request<{ communities: CommunitySummary[]; active: string }>(RPC.communitySelect, { communityId });
  renameCommunity = (communityId: string, name: string) => this.client.request<{ communities: CommunitySummary[] }>(RPC.communityRename, { communityId, name });
  deleteCommunity = (communityId: string) =>
    this.client.request<{ deleted: string; communities: CommunitySummary[] }>(RPC.communityDelete, { communityId, confirm: true });
  templates = () => this.req<{ templates: TemplateSummary[] }>(RPC.templates);
  applyTemplate = (template: TemplateId) => this.req<{ customization: Customization; settings: Settings }>(RPC.applyTemplate, { template });
  customization = () => this.req<{ customization: Customization }>(RPC.customization);
  saveCustomization = (customization: Partial<Customization>) =>
    this.req<{ customization: Customization; issues: Array<{ field: string; message: string }> }>(RPC.saveCustomization, { customization });
  previewRouting = (customization?: Partial<Customization>) =>
    this.req<{ rows: Array<{ id: string; who: string; route: { primaryOffer: string; secondaryOffer: string; cta: string; reason: string } }>; offers: OfferDef[] }>(
      RPC.previewRouting,
      customization ? { customization } : {},
    );
}
