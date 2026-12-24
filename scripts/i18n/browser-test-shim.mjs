// Minimal vitest-compatible shim (describe/it/expect/afterEach) so the i18n
// DOM tests run in a real headless Chrome via scripts/i18n/run-dom-tests.mjs
// (the repo's vitest browser provider has mixed versions and hangs here).
const suites = [];
let current = { name: "", tests: [], after: [] };
export function describe(name, fn) {
  const prev = current;
  current = { name, tests: [], after: [...prev.after] };
  suites.push(current);
  fn();
  current = prev;
}
export function it(name, fn) {
  current.tests.push({ name, fn });
}
export const test = it;
export function afterEach(fn) {
  current.after.push(fn);
}
const fmt = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function eq(a, b) { return fmt(a) === fmt(b); }
export function expect(actual, label) {
  const fail = (m) => { throw new Error((label ? `[${label}] ` : "") + m); };
  const api = {
    toBe: (e) => { if (!Object.is(actual, e)) fail(`expected ${fmt(actual)} to be ${fmt(e)}`); },
    toEqual: (e) => { if (!eq(actual, e)) fail(`expected ${fmt(actual)} to equal ${fmt(e)}`); },
    toContain: (e) => { if (!actual.includes(e)) fail(`expected ${fmt(actual)} to contain ${fmt(e)}`); },
    toBeGreaterThan: (e) => { if (!(actual > e)) fail(`expected ${actual} > ${e}`); },
    toBeLessThan: (e) => { if (!(actual < e)) fail(`expected ${actual} < ${e}`); },
    toBeTruthy: () => { if (!actual) fail(`expected truthy, got ${fmt(actual)}`); },
    toBeNull: () => { if (actual !== null) fail(`expected null, got ${fmt(actual)}`); },
  };
  api.not = {
    toBe: (e) => { if (Object.is(actual, e)) fail(`expected not ${fmt(e)}`); },
    toContain: (e) => { if (actual.includes(e)) fail(`expected ${fmt(actual)} not to contain ${fmt(e)}`); },
  };
  return api;
}
export async function __run() {
  const results = [];
  for (const s of suites) {
    for (const t of s.tests) {
      const t0 = performance.now();
      try {
        await t.fn();
        results.push({ suite: s.name, name: t.name, ok: true, ms: Math.round(performance.now() - t0) });
      } catch (e) {
        results.push({ suite: s.name, name: t.name, ok: false, error: String(e?.stack || e) });
      }
      for (const a of s.after) { try { await a(); } catch {} }
    }
  }
  return results;
}
