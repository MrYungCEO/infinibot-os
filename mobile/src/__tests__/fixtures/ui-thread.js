/**
 * Runs worklets the way a phone does: compiled by the app's Babel preset, then
 * evaluated from their source string in a separate world that has nothing but
 * its captured closure. The web export and plain jest keep module scope, so
 * they cannot see code that only breaks on the UI thread.
 */
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import path from 'path';
import vm from 'vm';

const req = createRequire(path.resolve(__dirname, '../../../package.json'));
const seen = {};

/** Source strings of every worklet per file (paths from mobile/). */
export function workletsOf(files) {
  const todo = files.filter((f) => !seen[f]);
  if (todo.length) Object.assign(seen, JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'compile-worklets.cjs'), ...todo], { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, NODE_ENV: 'production', BABEL_ENV: 'production' } })));
  return Object.fromEntries(files.map((f) => [f, seen[f]]));
}
export const workletSources = (file) => workletsOf([file])[file];

export const closureNames = (code) => {
  const m = /const\s*[[{]([^\]}]*)[\]}]\s*=\s*this\.__closure/.exec(code);
  return m ? m[1].split(',').map((s) => s.split(':').pop().trim()) : [];
};
/** Default parameter expressions of a worklet. */
export function defaults(code) {
  const fn = req('@babel/parser').parseExpression(code);
  return fn.params.filter((p) => p.type === 'AssignmentPattern').map((p) => code.slice(p.right.start, p.right.end));
}

/** The worklet as a callable on a bare "UI runtime"; `closure` maps captured names to values. */
export function onUIThread(code, closure = {}) {
  const context = vm.createContext({ console, _WORKLET: true });
  const fn = vm.runInContext(code, context);
  const names = closureNames(code);
  const missing = names.filter((n) => !(n in closure));
  if (missing.length) throw new Error(`closure lacks ${missing.join(', ')}`);
  const list = names.map((n) => closure[n]);
  return fn.bind({ __closure: /const\s*\[/.test(code) ? list : closure });
}
