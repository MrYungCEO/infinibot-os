/**
 * Review records for the Agents page without the megabytes. The gateway's full
 * list is about 12 MB and the shared page code asks for it every 15 s; parsing
 * it freezes a phone. Here the newest page comes first, the whole list once
 * (`loadAll`), and after that only what changed. `hold` delays every read while
 * someone walks the office.
 */
export const RECENT = 60;
export const ALL = 500;

export function createRunFeed(req, hold = async () => {}) {
  let records = null; // newest first
  let cursor = 0;
  let complete = false;

  const read = async (limit) => {
    const r = await req('verification.list', { limit });
    const fresh = Array.isArray(r?.records) ? r.records : [];
    const seen = new Set(fresh.map((x) => x.runId));
    records = limit >= ALL || !records ? fresh : [...fresh, ...records.filter((x) => !seen.has(x.runId))].slice(0, ALL);
    cursor = Number(r?.cursor) || 0;
    if (limit >= ALL) complete = true;
    return { ...r, records };
  };
  const list = async () => {
    if (!records) return read(RECENT);
    let news = RECENT; // a gateway without the event feed: read the newest page
    if (cursor) {
      try {
        const r = await req('verification.events', { cursor, limit: RECENT + 1 });
        if (Array.isArray(r?.events)) news = r.events.length;
      } catch { /* older gateway */ }
    }
    if (!news) return { records, cursor };
    return read(complete && news > RECENT ? ALL : RECENT);
  };

  return {
    async request(method, params) {
      await hold();
      return method === 'verification.list' ? list() : req(method, params);
    },
    /** The whole list, for totals. True when it was read now. */
    async loadAll() {
      if (complete) return false;
      await hold();
      await read(ALL);
      return true;
    },
    get complete() { return complete; },
  };
}

/** A gate: `wait()` resolves at once while open, else when it opens. */
export function createGate() {
  let shut = false;
  let waiting = [];
  return {
    wait: () => (shut ? new Promise((r) => waiting.push(r)) : Promise.resolve()),
    set(v) {
      shut = v;
      if (!shut) waiting.splice(0).forEach((r) => r());
    },
  };
}
