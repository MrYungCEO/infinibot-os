// KinglyVault onboarding: "finish setting up this InfiniBot" over the relay.
//
// KV shows what is left to set up and finishes it without the member leaving
// KinglyVault. There is NO second setup logic here: every answer comes from
// the gateway's own registry and RPCs, and every write is the same RPC the
// InfiniBot setup pages call.
//   read : setup.status (core + plugin checks), coders.status, business.list,
//          onboarding.profile.get, saas.onboarding.status (Cloud tenants)
//   write: coders.login.start/poll/submit/cancel (Claude Code / Codex sign-in),
//          saas.onboarding.business.save (Cloud) | business.save (desktop),
//          onboarding.profile.set
//
// Secrets: API keys and channel tokens are NEVER accepted here. KV sends the
// member to this InfiniBot's own key page for those. A CLI sign-in may pass a
// one-time authorization code (useless without the PKCE verifier only this
// machine holds); it is forwarded to the CLI and never logged or returned.
// The relay marks both setup.* actions ephemeral, so params are scrubbed off
// KV's rows after the browser reads the result.

export const SETUP_SCOPES = ['setup.manage'];
export const SETUP_SCOPE_TEXT = {
  'setup.manage': 'See what is left to set up on this InfiniBot and finish it from KinglyVault (AI sign-in, business profile, goals). Keys stay on this InfiniBot.',
};
// Reading what is left is harmless, so a chat-only link may read it too.
export const SETUP_ACTIONS = {
  'setup.status': ['setup.manage', 'chat'],
  'setup.apply': ['setup.manage'],
};
export const SETUP_FEATURE = 'kv-setup';

/** AI sign-in options KV offers first (CLI logins), in this order. */
export const LOGIN_CODERS = ['claude-code', 'codex'];
const CODER_LABEL = { 'claude-code': 'Claude Code', codex: 'Codex' };
/** Same ids as the InfiniBot first-run onboarding (ui/src/ui/onboarding/use-cases.ts). */
export const USE_CASE_IDS = ['business', 'content', 'coding', 'assistant', 'research', 'trading', 'voice'];

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const SESSION_RE = /^[A-Za-z0-9_-]{6,100}$/;

async function safe(p) {
  try {
    return await p;
  } catch {
    return null;
  }
}

function checkById(snapshot, id) {
  return (Array.isArray(snapshot?.checks) ? snapshot.checks : []).find((c) => c?.id === id) || null;
}

/** ready → done; needs-setup / error → todo; optional → optional; missing → unknown. */
function stateOf(check) {
  if (!check) return 'unknown';
  if (check.state === 'ready') return 'done';
  if (check.state === 'optional') return 'optional';
  return 'todo';
}

function coderView(c) {
  return {
    id: c.id,
    name: CODER_LABEL[c.id] || c.id,
    installed: c.installed === true,
    signedIn: c.auth === 'signed-in' || c.auth === 'api-key' || c.auth === 'env',
    installable: c.installable === true,
    installing: !!(c.job && !c.job.finishedAt && c.job.phase !== 'done' && c.job.phase !== 'failed'),
  };
}

function activeBusiness(list) {
  const all = Array.isArray(list?.businesses) ? list.businesses : [];
  return all.find((b) => b?.id === list?.activeId) || all[0] || null;
}

/**
 * Pure: the step list KV renders, built from the gateway's own answers.
 * Exported for tests.
 */
export function buildSetupSteps({ snapshot, coders, business, profile, cloudOnboarding }) {
  const models = checkById(snapshot, 'core.models');
  const codersList = (Array.isArray(coders?.coders) ? coders.coders : []).filter((c) => LOGIN_CODERS.includes(c?.id)).map(coderView);
  const anyCliSignedIn = codersList.some((c) => c.installed && c.signedIn);
  // The gateway's core.models already counts CLI sign-ins, local models and keys.
  const aiState = models ? stateOf(models) : anyCliSignedIn ? 'done' : 'todo';
  // Business: a Cloud tenant keeps it in its quickstart record (saas.onboarding.status.business);
  // a desktop keeps it in the Business pack (business.list). Neither available → the step is
  // left out, exactly like InfiniBot's own quickstart (stepsFor drops "business" without a store).
  const tenant = cloudOnboarding?.saasMode === true;
  const tenantBiz = tenant && cloudOnboarding?.business && typeof cloudOnboarding.business === 'object' ? cloudOnboarding.business : null;
  const biz = tenant ? tenantBiz : activeBusiness(business);
  const businessAvailable = tenant || !!business;
  const bizDone = !!(biz && str(biz.name) && str(biz.name) !== 'New Business');
  const useCases = Array.isArray(profile?.profile?.useCases) ? profile.profile.useCases : [];
  const channels = checkById(snapshot, 'core.channels');
  const voice = checkById(snapshot, 'core.voice');

  const steps = [
    {
      id: 'ai',
      title: 'Give it a brain',
      required: true,
      state: aiState === 'done' ? 'done' : 'todo',
      reason: aiState === 'done' ? '' : str(models?.reason) || 'InfiniBot needs an AI to think with.',
      coders: codersList,
    },
    businessAvailable && {
      id: 'business',
      title: 'Tell it about your business',
      required: true,
      state: bizDone ? 'done' : 'todo',
      reason: bizDone ? '' : 'So your agents know what you sell and who you help.',
      current: biz
        ? {
            name: str(biz.name),
            industry: str(biz.industry),
            context: str(biz.context || biz.description || '', 2000),
            website: str(biz.website || '', 300),
            tagline: str(biz.tagline || '', 200),
          }
        : null,
    },
    {
      id: 'goals',
      title: 'Pick what you want help with',
      required: true,
      state: useCases.length ? 'done' : 'todo',
      reason: useCases.length ? '' : 'So it suggests the right agents and lessons.',
      current: useCases.filter((u) => USE_CASE_IDS.includes(u)),
    },
    {
      id: 'channels',
      title: 'Chat from your phone',
      required: false,
      state: stateOf(channels) === 'done' ? 'done' : 'optional',
      reason: stateOf(channels) === 'done' ? '' : str(channels?.reason) || 'Optional: Telegram, WhatsApp or Discord.',
      action: channels?.action || { label: 'Connect a channel', tab: 'channels' },
    },
    {
      id: 'voice',
      title: 'Talk to it',
      required: false,
      state: stateOf(voice) === 'done' ? 'done' : 'optional',
      reason: stateOf(voice) === 'done' ? '' : str(voice?.reason) || 'Optional: talk out loud to your agents.',
      action: voice?.action || { label: 'Set up voice', tab: 'setup', section: 'voice' },
    },
  ].filter(Boolean);
  const left = steps.filter((s) => s.required && s.state !== 'done').length;
  return {
    steps,
    ready: left === 0,
    left,
    cloud: snapshot?.cloud === true,
    cloudOnboardingRequired: cloudOnboarding?.required === true,
    // The gateway's raw registry (titles/states only), so KV can show anything else that glows.
    checks: (Array.isArray(snapshot?.checks) ? snapshot.checks : []).map((c) => ({ id: c.id, title: c.title, state: c.state, reason: c.reason || '' })),
    evaluatedAt: snapshot?.evaluatedAt ?? Date.now(),
  };
}

export async function readSetupStatus(gw, { force = true } = {}) {
  const [snapshot, coders, business, profile, cloudOnboarding] = await Promise.all([
    safe(gw.request('setup.status', { force })),
    safe(gw.request('coders.status', {})),
    safe(gw.request('business.list', {})),
    safe(gw.request('onboarding.profile.get', {})),
    safe(gw.request('saas.onboarding.status', {})),
  ]);
  if (!snapshot) throw new Error('This InfiniBot is too old to report its setup. Update InfiniBot, then try again.');
  return buildSetupSteps({ snapshot, coders, business, profile, cloudOnboarding });
}

function loginView(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    sessionId: str(s.sessionId, 100),
    coderId: str(s.coderId, 40),
    status: str(s.status, 20),
    url: /^https:\/\//.test(String(s.url || '')) ? String(s.url).slice(0, 2000) : null,
    userCode: str(s.userCode || '', 40) || null,
    needsCode: s.needsCode === true,
    error: str(s.error || '', 300) || null,
  };
}

/** Business fields KV may send (the member's KV business context, edited by them). */
export function sanitizeBusinessInput(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const name = str(b.name, 80);
  if (!name) throw new Error('Add your business name first.');
  return {
    name,
    industry: str(b.industry, 80),
    description: str(b.description, 1500),
    audience: str(b.audience, 300),
    website: /^https?:\/\//i.test(str(b.website, 300)) ? str(b.website, 300) : '',
    tagline: str(b.tagline, 160),
  };
}

async function saveBusiness(gw, input) {
  const b = sanitizeBusinessInput(input);
  // Cloud tenant: the quickstart's own save (also writes the tenant's business context).
  const saas = await gw
    .request('saas.onboarding.business.save', {
      name: b.name,
      industry: b.industry || undefined,
      description: b.description || undefined,
      audience: b.audience || undefined,
      website: b.website || undefined,
      tagline: b.tagline || undefined,
    })
    .catch(() => null);
  if (saas && saas.ok === true) return { saved: true, via: 'saas.onboarding.business.save' };
  if (saas && saas.ok === false && saas.error) throw new Error(String(saas.error).slice(0, 300));
  // Desktop / self-host: Business › Profile's own save (auto-creates the first business).
  await gw.request('business.save', {
    name: b.name,
    industry: b.industry,
    context: [b.description, b.audience ? `Customers: ${b.audience}` : ''].filter(Boolean).join('\n\n'),
    ...(b.website ? { website: b.website } : {}),
    ...(b.tagline ? { tagline: b.tagline } : {}),
  });
  return { saved: true, via: 'business.save' };
}

async function saveGoals(gw, useCases) {
  const picked = [...new Set((Array.isArray(useCases) ? useCases : []).filter((u) => USE_CASE_IDS.includes(u)))];
  if (!picked.length) throw new Error('Pick at least one thing you want help with.');
  const cur = (await safe(gw.request('onboarding.profile.get', {})))?.profile || null;
  const profile = {
    useCases: picked,
    courses: cur?.courses || [],
    plugins: cur?.plugins || [],
    agents: cur?.agents || [],
    ...(cur?.dashboard ? { dashboard: cur.dashboard } : {}),
    ...(typeof cur?.localModels === 'boolean' ? { localModels: cur.localModels } : {}),
    ...(typeof cur?.secureMode === 'boolean' ? { secureMode: cur.secureMode } : {}),
    ...(cur?.voice ? { voice: cur.voice } : {}),
    updatedAt: Date.now(),
    completedAt: cur?.completedAt ?? null,
  };
  await gw.request('onboarding.profile.set', { profile });
  return { saved: true, useCases: picked };
}

/**
 * setup.apply { step, op, ... } → { ok, result, status } (status = fresh step list).
 * Ops:
 *   ai:       login.start {coder} | login.poll {sessionId} | login.submit {sessionId, code} | login.cancel {sessionId} | install {coder}
 *   business: save {business}
 *   goals:    save {useCases}
 */
export async function applySetupStep(gw, params) {
  const step = str(params?.step, 20);
  const op = str(params?.op, 20);
  let result;
  if (step === 'ai') {
    const coder = str(params?.coder, 40);
    if (op === 'install' || op === 'login.start') {
      if (!LOGIN_CODERS.includes(coder)) throw new Error('Pick Claude Code or Codex.');
    }
    if (op === 'install') {
      await gw.request('coders.install', { id: coder });
      result = { installing: true, coder };
    } else if (op === 'login.start') {
      const st = await safe(gw.request('coders.status', { id: coder }));
      if (st?.coder && st.coder.installed !== true) {
        if (st.coder.installable !== true) throw new Error(`${CODER_LABEL[coder]} can't be installed on this InfiniBot. Use an API key instead.`);
        await gw.request('coders.install', { id: coder });
        return { ok: true, result: { installing: true, coder }, status: await readSetupStatus(gw) };
      }
      result = { login: loginView(await gw.request('coders.login.start', { id: coder })) };
    } else if (op === 'login.poll' || op === 'login.submit' || op === 'login.cancel') {
      const sessionId = str(params?.sessionId, 100);
      if (!SESSION_RE.test(sessionId)) throw new Error('That sign-in expired. Start again.');
      if (op === 'login.poll') result = { login: loginView(await gw.request('coders.login.poll', { sessionId })) };
      else if (op === 'login.cancel') result = await gw.request('coders.login.cancel', { sessionId });
      else {
        const code = typeof params?.code === 'string' ? params.code.trim().slice(0, 2000) : '';
        if (!code) throw new Error('Paste the code from the sign-in page.');
        await gw.request('coders.login.submit', { sessionId, code });
        result = { submitted: true };
      }
      // A poll is cheap; only re-read the full setup when something may have changed.
      if (op === 'login.poll' && result.login?.status !== 'succeeded') return { ok: true, result, status: null };
    } else {
      throw new Error(`Unknown AI step action ${op}.`);
    }
  } else if (step === 'business' && op === 'save') {
    result = await saveBusiness(gw, params?.business);
  } else if (step === 'goals' && op === 'save') {
    result = await saveGoals(gw, params?.useCases);
  } else {
    throw new Error(`KinglyVault can't do "${step} ${op}" here. Open InfiniBot for that step.`);
  }
  return { ok: true, result, status: await readSetupStatus(gw) };
}

export async function runSetupAction(action, params, { gw }) {
  if (action === 'setup.status') return readSetupStatus(gw, { force: params?.force !== false });
  if (action === 'setup.apply') return applySetupStep(gw, params);
  throw new Error(`Unsupported action ${action}`);
}
