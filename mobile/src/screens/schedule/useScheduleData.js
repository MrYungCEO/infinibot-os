/**
 * Everything the calendar shows, read from the same gateway methods as the web
 * Schedule page. Each source loads and fails on its own, the last good answer
 * is kept on the phone for offline, and changes show before they are saved.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DAY, monthIdx, monthStart, partsAt, wallToMs } from './time';
import { createGoogle } from './google';
import { isReminderJob } from './model';
import { patchData, sourceOf } from './move';

const CACHE = 'infinibot-schedule-cache-v1';
const EMPTY = { google: [], calendars: [], local: [], calendly: [], bookings: [], tasks: [], posts: null, postTitles: {}, entries: [] };
export const SOURCE_NAME = { google: 'Google Calendar', local: 'InfiniBot calendar', calendly: 'Calendly', bookings: 'Bookings', tasks: 'Tasks', posts: 'Content Studio', entries: 'Agent jobs' };
const ORDER = ['entries', 'local', 'bookings', 'google', 'calendly', 'posts', 'tasks'];
const YEAR = 366 * DAY;

export function friendly(e) {
  const m = String(e?.message || e || 'Something went wrong');
  if (/not connected|websocket/i.test(m)) return 'InfiniBot is not connected.';
  if (/timeout/i.test(m)) return 'InfiniBot did not answer in time.';
  if (/missing scope|operator\.admin|forbidden|unauthori[sz]ed/i.test(m)) return 'This sign-in is not allowed to read or change that.';
  if (/unknown method|no handler/i.test(m)) return 'Update InfiniBot on your computer to use this.';
  if (/network request failed|failed to fetch/i.test(m)) return 'No internet connection.';
  return m.replace(/^Error: /, '');
}

/** Only fields the calendar draws; keeps a month of history light on the phone. */
const slimTask = ({ id, title, dueDate, status, done, projectId, projectName, priority, description, ownerId, sessionKey }) => ({ id, title, dueDate, status, done, projectId, projectName, priority, ownerId, sessionKey, description: description ? String(description).slice(0, 600) : undefined });

export function useScheduleData(gateway, tz) {
  const online = gateway?.status === 'connected';
  const sendReq = gateway?.sendReq;
  const [data, setData] = useState(EMPTY);
  const [state, setState] = useState({});
  const [meta, setMeta] = useState({ ownerTz: null, savedAt: null, google: 'unknown', calendly: null, cacheRead: false });
  const ref = useRef({ data: EMPTY, tz, months: new Map(), inflight: new Set(), want: null, live: false, unmounted: false });
  ref.current.data = data;
  ref.current.tz = tz;

  const send = useCallback((m, p = {}) => (sendReq ? sendReq(m, p) : Promise.reject(new Error('Not connected'))), [sendReq]);
  const google = useMemo(() => createGoogle(send), [send]);
  const merge = useCallback((patch) => { if (!ref.current.unmounted) setData((d) => ({ ...d, ...patch })); }, []);

  const load = useMemo(() => ({
    async entries() {
      const [list, cron, alerts] = await Promise.all([
        send('schedules.list'),
        send('cron.list', { includeDisabled: true }).catch(() => null),
        send('schedule.listAlerts', { pending: true }).catch(() => null),
      ]);
      const jobs = new Map((cron?.jobs || []).map((j) => [j.id, j]));
      const al = new Map((alerts?.alerts || []).map((a) => [a.id, a]));
      setMeta((m) => ({ ...m, ownerTz: list.ownerTz || m.ownerTz }));
      merge({
        entries: (list.entries || []).map((e) => {
          const j = e.source === 'cron' ? jobs.get(e.sourceId) : null;
          const a = e.source === 'reminder' ? al.get(e.sourceId) : null;
          return { ...e, ...(j ? { createdAtMs: j.createdAtMs, reminder: isReminderJob(j) && !e.workflowId, job: j } : {}), ...(a ? { alert: a } : {}) };
        }),
        failed: (list.sources || []).filter((s) => s.error),
      });
    },
    async local() {
      const now = Date.now();
      merge({ local: ((await send('calendar.events.list', { fromIso: new Date(now - YEAR).toISOString(), toIso: new Date(now + 2 * YEAR).toISOString() })).events || []).filter((e) => e.calendarId === 'infinibot') });
    },
    async bookings() {
      const now = Date.now();
      merge({ bookings: (await send('hub.scheduling.appointments.list', { from: now - YEAR, to: now + YEAR })).appointments || [] });
    },
    async google() {
      const c = await send('calendar.config.get');
      setMeta((m) => ({ ...m, google: c.connected ? 'on' : 'off', googleConfig: { clientId: c.clientId, hasClientSecret: c.hasClientSecret } }));
      if (!c.connected) { ref.current.months.clear(); merge({ google: [], calendars: [] }); return; }
      const calendars = await google.calendars();
      const picked = calendars.filter((x) => x.selected || x.primary);
      const mid = ref.current.want ?? monthIdx(partsAt(Date.now(), ref.current.tz).day);
      const months = [...new Set([mid - 1, mid, mid + 1, ...[...ref.current.months.keys()].filter((k) => Math.abs(k - mid) <= 3)])];
      const got = await Promise.all(months.map(async (k) => {
        const from = wallToMs(monthStart(k), 0, ref.current.tz);
        const to = wallToMs(monthStart(k + 1), 0, ref.current.tz);
        return [k, (await Promise.all(picked.map((x) => google.events(x.id, from, to)))).flat()];
      }));
      for (const [k, v] of got) ref.current.months.set(k, v);
      const all = new Map();
      for (const v of ref.current.months.values()) for (const e of v) all.set(`${e.calendarId}:${e.id}`, e);
      merge({ calendars: picked, google: [...all.values()] });
    },
    async calendly() {
      const now = Date.now();
      const s = await send('calendly.status').catch(() => null);
      setMeta((m) => ({ ...m, calendly: !!s?.connected }));
      merge({ calendly: s && !s.connected ? [] : (await send('calendly.events.list', { minTime: new Date(now - 90 * DAY).toISOString(), maxTime: new Date(now + 180 * DAY).toISOString() })).events || [] });
    },
    async posts() {
      const posts = await send('content-studio.posting.overview').catch(() => ({ posts: [] }));
      merge({ posts });
      const have = ref.current.data.postTitles || {};
      const ids = [...new Set((posts.posts || []).map((p) => p.itemId))].filter((id) => !have[id]).slice(-80);
      const got = {};
      for (let i = 0; i < ids.length; i += 8) {
        await Promise.all(ids.slice(i, i + 8).map(async (itemId) => {
          const r = await send('content-studio.items.get', { itemId }).catch(() => null);
          if (r?.item) got[itemId] = { title: r.item.title, pageId: r.item.contentPageId || null };
        }));
      }
      if (ids.length) merge({ postTitles: { ...have, ...got } });
    },
    async tasks() {
      const r = await send('kanban.tasks.list');
      merge({ tasks: (Array.isArray(r) ? r : r?.tasks || []).filter((t) => t.dueDate).map(slimTask) });
    },
  }), [send, google, merge]);

  const refresh = useCallback(async (keys = ORDER) => {
    await Promise.all(keys.map(async (k) => {
      if (ref.current.inflight.has(k)) return;
      ref.current.inflight.add(k);
      setState((s) => ({ ...s, [k]: { ...s[k], loading: true } }));
      let error = null;
      try { await load[k](); } catch (e) { error = e; }
      ref.current.inflight.delete(k);
      // A dropped connection is shown once, as "offline", not as seven errors.
      const lost = error && /not connected/i.test(String(error.message));
      if (!ref.current.unmounted) setState((s) => ({ ...s, [k]: lost ? { ...s[k], loading: false } : { loading: false, ok: !error, error: error ? friendly(error) : null } }));
    }));
  }, [load]);

  // Last answer first, so the calendar opens full and works offline.
  useEffect(() => {
    ref.current.unmounted = false;
    AsyncStorage.getItem(CACHE).then((raw) => {
      const c = raw ? JSON.parse(raw) : null;
      if (c?.data && !ref.current.live) setData((d) => ({ ...EMPTY, ...c.data, ...Object.fromEntries(Object.entries(d).filter(([, v]) => (Array.isArray(v) ? v.length : v && Object.keys(v).length))) }));
      setMeta((m) => ({ ...m, cacheRead: true, savedAt: c?.at || null, ownerTz: m.ownerTz || c?.ownerTz || null, ...(m.google === 'unknown' && c?.google ? { google: c.google } : {}) }));
    }).catch(() => setMeta((m) => ({ ...m, cacheRead: true })));
    return () => { ref.current.unmounted = true; };
  }, []);

  useEffect(() => {
    if (!online) return undefined;
    ref.current.live = true;
    google.forget();
    refresh(ORDER.filter((k) => k !== 'tasks')).then(() => refresh(['tasks']));
    let t = null;
    const soon = () => { clearTimeout(t); t = setTimeout(() => refresh(['entries']), 1500); };
    const off = gateway.subscribeEvent?.('cron', soon);
    const tick = setInterval(() => refresh(['entries', 'bookings', 'posts']), 90000);
    return () => { off?.(); clearInterval(tick); clearTimeout(t); };
  }, [online, refresh, google]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep a copy a moment after things settle.
  // Never over a good copy with the nothing a failed read returns.
  const settled = ORDER.every((k) => state[k] && !state[k].loading) && ORDER.some((k) => state[k].ok);
  useEffect(() => {
    if (!settled || !online) return undefined;
    const t = setTimeout(() => {
      const at = Date.now();
      const entries = data.entries.map(({ job, ...e }) => e);
      const near = data.google.filter((e) => Math.abs(Date.parse(e.start?.dateTime || e.start?.date) - at) < 62 * DAY);
      AsyncStorage.setItem(CACHE, JSON.stringify({ at, ownerTz: meta.ownerTz, google: meta.google, data: { ...data, entries, google: near } })).then(() => { if (!ref.current.unmounted) setMeta((m) => ({ ...m, savedAt: at })); }, () => {});
    }, 1500);
    return () => clearTimeout(t);
  }, [settled, online, data, meta.ownerTz, meta.google]);

  /** Ask for the month in view; Google is the only source loaded by month. */
  const wantDay = useCallback((day) => {
    const k = monthIdx(day);
    ref.current.want = k;
    const m = ref.current.months;
    if (online && meta.google === 'on' && m.size && !(m.has(k - 1) && m.has(k) && m.has(k + 1))) refresh(['google']);
  }, [online, meta.google, refresh]);

  const exec = useCallback(async (ops) => {
    let last = null;
    for (const op of ops) {
      if (op.type === 'rpc') last = await send(op.method, op.params);
      else if (op.type === 'googleSeries') last = await google.shiftSeries(op.calendarId, op.id, op.startMin, op.durMs);
      else if (op.call === 'patch') last = await google.patch(op.calendarId, op.id, op.body);
      else if (op.call === 'insert') last = await google.insert(op.calendarId, op.body);
      else if (op.call === 'remove') last = await google.remove(op.calendarId, op.id);
    }
    return last;
  }, [send, google]);

  /** Show the change, save it, and put the old data back if saving fails. */
  const commit = useCallback(async (ops, { item, next, drop, touches } = {}) => {
    const before = ref.current.data;
    const key = touches || sourceOf(item?.kind);
    if (item && next) setData((d) => patchData(d, item, next, ops));
    if (drop) setData((d) => drop(d));
    try {
      const res = await exec(ops);
      setTimeout(() => refresh([key]), 700);
      return res;
    } catch (e) {
      setData((d) => ({ ...d, [key]: before[key] }));
      const err = new Error(friendly(e));
      err.raw = String(e?.message || e);
      throw err;
    }
  }, [exec, refresh]);

  const loading = ORDER.some((k) => state[k]?.loading);
  const ready = ORDER.some((k) => state[k]?.ok) || !!meta.savedAt;
  const errors = ORDER.filter((k) => state[k]?.error).map((k) => ({ key: k, name: SOURCE_NAME[k], error: state[k].error }));
  return { data, meta, state, online, loading, ready, errors, refresh, wantDay, commit, exec, send, google };
}
