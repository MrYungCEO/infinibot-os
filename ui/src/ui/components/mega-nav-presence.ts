/**
 * Which surfaces currently host the Hand control + Holo HUD launchers.
 *
 * The top-bar mega-nav (<ib-topbar-mega-nav>) lists Hand control and Holo
 * mode. While at least one mega-nav trigger is on screen, the floating
 * launchers of <hand-control-layer> and <holo-hud-layer> hide; when none is
 * visible (Simple mode, the phone Chat page, embeds, the orb window) they come
 * back, so those modes are always one click away.
 */
export const MEGA_NAV_PRESENCE_EVENT = "infinibot:meganav-presence";

const visible = new Set<object>();

export function setMegaNavVisible(owner: object, on: boolean): void {
  const before = visible.size > 0;
  if (on) visible.add(owner);
  else visible.delete(owner);
  const after = visible.size > 0;
  if (before === after) return;
  try {
    window.dispatchEvent(new CustomEvent(MEGA_NAV_PRESENCE_EVENT, { detail: { visible: after } }));
  } catch {
    /* non-DOM test env */
  }
}

/** True while a mega-nav trigger is visible: the floating launchers stay hidden. */
export function megaNavHostsLaunchers(): boolean {
  return visible.size > 0;
}
