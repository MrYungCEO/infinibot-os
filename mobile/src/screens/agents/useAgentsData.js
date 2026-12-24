/**
 * useAgentsData — everything the Agents hub knows about agents: the configured
 * roster (config.get + sessions.list), the model / skill / MCP catalogues for
 * the editors, and the live feed the web page uses (lib/agents/web-agents:
 * verification, sub-agent history and registry, knowledge profiles, credits).
 *
 * A source that fails is reported (sourceErrors), never replaced by zeros.
 */
import { createGate, createRunFeed } from '../../lib/agents/run-feed';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  agentAllowedMcps, agentModelChoices, agentsLive, buildEdges, buildRoster, collectAvailableMcpNames,
  computeKpis, loadAgentsLive, sortRoster, startAgentsLive, stopAgentsLive,
} from '../../lib/agents/web-agents.generated';
import { buildAgentEntries, modelOptions, readConfigSnapshot } from '../../lib/agents/agent-entries';
import { gatewayHttp } from '../../infini/voice-client';

const LIVE_EVENTS = ['subagent.spawned', 'subagent.complete', 'subagent.error', 'subagent.timeout', 'subagent.checkpoint', 'agent', 'chat'];
export const TOOL_NAMES = [
  'exec', 'read', 'write', 'edit', 'web_search', 'web_fetch', 'browser', 'kanban', 'image', 'sessions_spawn', 'subagent_progress',
  'subagents_list', 'cron', 'message', 'gateway', 'tts', 'vision', 'memory_search', 'memory_get', 'notes', 'research', 'workflows', 'budget',
];
const SESSIONS_MS = 60_000;
const SETTLE_MS = 2500; // on the page this long before the full run history loads
const EMPTY = { config: null, sessions: [], models: [], skills: [], mcps: [], channels: null };
const errText = (e) => e?.message || String(e);

/**
 * `active`: the roster is on screen (live repaints). Otherwise only the count
 * in the header needs it, every few seconds; `quiet` (walking in the office)
 * stops repaints until the page is back.
 */
export function useAgentsData(gateway, active, quiet = false) {
  const connected = gateway?.status === 'connected';
  const [base, setBase] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [catalogErrors, setCatalogErrors] = useState({});
  const [tick, setTick] = useState(0);
  const [httpBase, setHttpBase] = useState('');
  const gw = useRef(gateway);
  gw.current = gateway;
  const req = useCallback((method, params) => gw.current.sendReq(method, params || {}), []);
  const gate = useRef(null);
  if (!gate.current) gate.current = createGate();
  const feed = useMemo(() => createRunFeed(req, () => gate.current.wait()), [req]);
  useEffect(() => { gate.current.set(quiet); }, [quiet]);
  const alive = useRef(true);
  const pace = useRef({ active, quiet, missed: false, stale: false });
  pace.current.active = active;
  pace.current.quiet = quiet;
  useEffect(() => {
    alive.current = true; // StrictMode runs this twice
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (connected) gatewayHttp().then((h) => alive.current && setHttpBase(h.base)).catch(() => {});
  }, [connected]);

  const reload = useCallback(async () => {
    if (gw.current?.status !== 'connected') return;
    setLoading(true);
    try {
      // The roster shows as soon as the config is in; the rest fills in after.
      const config = readConfigSnapshot(await req('config.get', {}));
      if (!alive.current) return;
      setBase((b) => ({ ...b, config }));
      setError(null);
      setLoading(false);
      const [catalog, skills, mcps, sessions] = await Promise.allSettled([
        req('models.list', {}),
        req('skills.status', {}),
        collectAvailableMcpNames(req, config.list.flatMap((a) => agentAllowedMcps(a))),
        req('sessions.list', { activeMinutes: 1440, limit: 100, includeDerivedTitles: true, includeLastMessage: true }),
      ]);
      if (!alive.current) return;
      setBase((b) => ({
        ...b,
        config,
        models: modelOptions(agentModelChoices(config.providers, catalog.value || null)),
        skills: skills.status === 'fulfilled' ? (skills.value?.skills || []).map((s) => s.name).filter(Boolean).sort((x, y) => x.localeCompare(y)) : b.skills,
        mcps: mcps.status === 'fulfilled' ? mcps.value : b.mcps,
        sessions: sessions.status === 'fulfilled' ? sessions.value?.sessions || [] : b.sessions,
      }));
      setCatalogErrors({
        ...(catalog.status === 'rejected' ? { models: errText(catalog.reason) } : {}),
        ...(skills.status === 'rejected' ? { skills: errText(skills.reason) } : {}),
        ...(sessions.status === 'rejected' ? { sessions: errText(sessions.reason) } : {}),
      });
    } catch (e) {
      if (!alive.current) return;
      setError(errText(e));
      setLoading(false);
    }
  }, [req]);

  useEffect(() => {
    // After a dropped connection mid-walk this waits for the walk to end.
    if (connected) void gate.current.wait().then(() => alive.current && reload());
  }, [connected, reload]);

  // Live feed: started while connected, its polling paused while hidden.
  useEffect(() => {
    globalThis.__infinibotAgentsPaused = !active;
  }, [active]);
  useEffect(() => {
    if (!connected) return undefined;
    const client = {
      request: feed.request,
      subscribe: (fn) => {
        const offs = LIVE_EVENTS.map((event) => gw.current.subscribeEvent?.(event, (payload) => {
          // A finished run makes the feed re-read every run (megabytes): not
          // while someone walks the office. It is read once on return.
          if (pace.current.quiet) { pace.current.stale = true; return; }
          fn({ event, payload });
        }));
        return () => offs.forEach((off) => off?.());
      },
    };
    let queued = null;
    const changed = () => {
      // Tool calls arrive in bursts: repaint at most every 400 ms.
      const p = pace.current;
      if (p.quiet) { p.missed = true; return; }
      if (!p.active) p.missed = true;
      if (queued || !alive.current) return;
      queued = setTimeout(() => {
        queued = null;
        if (!alive.current || p.quiet) return;
        p.missed = false;
        setTick((n) => n + 1);
      }, p.active ? 400 : 5000);
    };
    startAgentsLive(client, changed);
    return () => { clearTimeout(queued); queued = true; stopAgentsLive(); };
  }, [connected, feed]);

  useEffect(() => {
    if (quiet || !connected || !pace.current.stale) return;
    pace.current.stale = false;
    loadAgentsLive(feed, { full: false }).then(() => alive.current && setTick((n) => n + 1)).catch(() => {});
  }, [quiet, connected, feed]);

  // Totals need the whole history: once, after the page has settled.
  useEffect(() => {
    if (!connected || !active || feed.complete) return undefined;
    const id = setTimeout(() => {
      feed.loadAll()
        .then((read) => read && loadAgentsLive(feed, { full: false }))
        .then(() => alive.current && setTick((n) => n + 1))
        .catch(() => {});
    }, SETTLE_MS);
    return () => clearTimeout(id);
  }, [connected, active, feed]);

  // Back on screen: show what came in meanwhile at once.
  useEffect(() => {
    if (quiet || !active || !pace.current.missed) return;
    pace.current.missed = false;
    setTick((n) => n + 1);
  }, [active, quiet]);

  useEffect(() => {
    if (!connected || !active) return undefined;
    const id = setInterval(() => {
      req('sessions.list', { activeMinutes: 1440, limit: 100, includeDerivedTitles: true, includeLastMessage: true })
        .then((r) => alive.current && setBase((b) => ({ ...b, sessions: r?.sessions || [] })))
        .catch(() => {});
    }, SESSIONS_MS);
    return () => clearInterval(id);
  }, [connected, active, req]);

  const refreshLive = useCallback(() => loadAgentsLive(feed, { full: true }).then(() => alive.current && setTick((n) => n + 1)).catch(() => {}), [feed]);

  const now = Date.now();
  const entries = useMemo(
    () => buildAgentEntries(base.config?.list, base.sessions).map((e) => (e.avatarViaGateway ? { ...e, avatarUrl: httpBase ? httpBase + e.avatarUrl : '' } : e)),
    [base.config, base.sessions, httpBase, tick],
  );
  const entryById = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  const views = useMemo(
    () => sortRoster(buildRoster({
      agents: entries,
      profiles: agentsLive.profiles,
      runs: agentsLive.runs,
      spendToday: agentsLive.spendRows,
      spendByBackend: agentsLive.backendDay,
      now: Date.now(),
    })),
    [entries, tick],
  );
  const edges = useMemo(() => buildEdges(views, agentsLive.runs, Date.now()), [views]);
  const kpis = useMemo(() => computeKpis(views.filter((v) => !entryById.get(v.id)?.archived), agentsLive.runs, Date.now(), agentsLive.spendToday), [views, entryById]);

  return {
    connected, req, gateway, loading, error, reload, refreshLive, now, tick,
    config: base.config, models: base.models, skills: base.skills, mcps: base.mcps, catalogErrors,
    entries, entryById, views, edges, kpis, live: agentsLive, httpBase,
  };
}
