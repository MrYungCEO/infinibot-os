/**
 * Pure logic of the mobile live browser panel (BrowserPanel.js), unit-tested
 * under jest. Mirrors the web panel (ui/src/ui/components/live-browser-logic.ts)
 * and the gateway contract (src/gateway/server-methods/browser-viewer.ts):
 *
 *   browser.viewer.status {}                       → { available, reason? }
 *   browser.viewer.open   { targetId?, profile? }  → ViewerState
 *   browser.viewer.close / ack {}
 *   browser.viewer.input  { events: [...] }        (x/y normalized 0..1)
 *   browser.viewer.navigate { action: back|forward|reload|goto, url? }
 *   browser.viewer.control { action: take|release|status } → { by, since }
 *   events: browser.viewer.frame { data, targetId, width, height, ts }
 *           browser.viewer.state ViewerState (control.by = agent|user)
 */

export const FRAME_EVENT = 'browser.viewer.frame';
export const STATE_EVENT = 'browser.viewer.state';

/** Panels sharing the one per-connection subscription; the last one closes it. */
const visible = new Set();
export function enterView(id) {
  visible.add(id);
}
/** True when `id` was the last visible panel (the caller sends browser.viewer.close). */
export function leaveView(id) {
  const had = visible.delete(id);
  return had && visible.size === 0;
}
export function resetViewsForTests() {
  visible.clear();
}

/**
 * A tap at (locationX, locationY) inside a box of `box` size showing a frame of
 * `vp` size with resizeMode "contain" → normalized page coordinates, or null
 * when the tap hit the letterbox bars.
 */
export function tapToFrame(locationX, locationY, box, vp) {
  if (!box?.width || !box?.height || !vp?.width || !vp?.height) return null;
  const scale = Math.min(box.width / vp.width, box.height / vp.height);
  const w = vp.width * scale;
  const h = vp.height * scale;
  const left = (box.width - w) / 2;
  const top = (box.height - h) / 2;
  const x = (locationX - left) / w;
  const y = (locationY - top) / h;
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  return { x, y };
}

/** One tap = move + down + up at the point (what the gateway expects for a click). */
export function tapEvents(pt) {
  return [
    { kind: 'mouse', type: 'move', x: pt.x, y: pt.y },
    { kind: 'mouse', type: 'down', x: pt.x, y: pt.y, button: 0, clickCount: 1 },
    { kind: 'mouse', type: 'up', x: pt.x, y: pt.y, button: 0, clickCount: 1 },
  ];
}

export function keyEvents(key) {
  const codes = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27 };
  const keyCode = codes[key] ?? 0;
  return [
    { kind: 'key', type: 'down', key, code: key, keyCode },
    { kind: 'key', type: 'up', key, code: key, keyCode },
  ];
}

export function scrollEvents(direction) {
  return [{ kind: 'wheel', x: 0.5, y: 0.5, deltaX: 0, deltaY: direction === 'up' ? -500 : 500 }];
}

/** Label + button for the control strip. */
export function controlLabel(control, agentActive) {
  if (control?.by === 'user') return { by: 'user', title: "You're in control", hint: 'The agent waits until you give it back.', action: 'release', button: 'Give back' };
  return {
    by: 'agent',
    title: agentActive ? 'Agent is controlling' : 'Watching live',
    hint: 'Take over any time to tap and type.',
    action: 'take',
    button: 'Take over',
  };
}

/** Panel query → open params (only what the gateway understands). */
export function openParams(query) {
  const q = query && typeof query === 'object' ? query : {};
  const out = {};
  const s = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const targetId = s(q.targetId) || s(q.tabId);
  if (targetId) out.targetId = targetId;
  if (s(q.profile)) out.profile = s(q.profile);
  return out;
}
