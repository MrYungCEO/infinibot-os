"""Skydive dock math for the Linux layer-shell orb (pure: no GTK, unit-tested).

Python twin of apps/desktop/src/orb-dock.ts (the Electron orb). When the agent
acts on a screen region the orb glides next to it:

  * on the monitor that holds the target (multi-monitor aware)
  * beside it (right, left, below, above: the first that fits), never covering it
  * fully inside that monitor's work area (bars / exclusive zones excluded)

and the ring is drawn on every monitor the target touches, in monitor-local
coordinates. All rects are dicts {x, y, width, height} in global logical px
(the same space as Hyprland's layout and the gateway's desktopOrb.action).
"""

from __future__ import annotations

import math
from typing import Any, Dict, Iterable, List, Optional

Rect = Dict[str, int]
Display = Dict[str, Any]  # {"id": int, "bounds": Rect, "workArea": Rect, "name"?: str}

DOCK_GAP = 18
# Room kept around the target so the ring's glow is never under the orb.
TARGET_PAD = 10
# Compact "acting" strip (the orb page switches layout on the "dock" event).
DOCK_W, DOCK_H = 388, 164
# The orb waits this long after the last action ends before gliding home.
UNDOCK_AFTER_MS = 2200
# A start without an end never leaves a ring behind.
RING_SAFETY_MS = 30_000


def rect(x: float, y: float, w: float, h: float) -> Rect:
    return {"x": int(round(x)), "y": int(round(y)), "width": int(round(w)), "height": int(round(h))}


def intersects(a: Rect, b: Rect) -> bool:
    return a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["height"] and b["y"] < a["y"] + a["height"]


def inflate(r: Rect, by: int) -> Rect:
    return {"x": r["x"] - by, "y": r["y"] - by, "width": r["width"] + by * 2, "height": r["height"] + by * 2}


def _round(v: float) -> int:
    # JS Math.round semantics (half up), so both orbs land on the same pixel.
    return int(math.floor(v + 0.5))


def clamp_into(x: float, y: float, w: int, h: int, area: Rect) -> Dict[str, int]:
    """Move w×h at (x, y) fully inside `area` (top-left wins if it cannot fit)."""
    cx = min(max(x, area["x"]), area["x"] + max(0, area["width"] - w))
    cy = min(max(y, area["y"]), area["y"] + max(0, area["height"] - h))
    return {"x": _round(cx), "y": _round(cy)}


def overlap_area(a: Rect, b: Rect) -> int:
    w = min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"])
    h = min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"])
    return w * h if w > 0 and h > 0 else 0


def display_for_rect(r: Rect, displays: List[Display]) -> Display:
    """The display that holds most of `r` (none: nearest to its centre)."""
    if not displays:
        raise ValueError("no displays")
    best, best_overlap = displays[0], -1
    for d in displays:
        o = overlap_area(r, d["bounds"])
        if o > best_overlap:
            best, best_overlap = d, o
    if best_overlap > 0:
        return best
    cx = r["x"] + r["width"] / 2
    cy = r["y"] + r["height"] / 2
    nearest, nd = displays[0], math.inf
    for d in displays:
        b = d["bounds"]
        dx = max(b["x"] - cx, 0, cx - (b["x"] + b["width"]))
        dy = max(b["y"] - cy, 0, cy - (b["y"] + b["height"]))
        dist = dx * dx + dy * dy
        if dist < nd:
            nearest, nd = d, dist
    return nearest


def display_for_point(x: float, y: float, displays: List[Display]) -> Display:
    return display_for_rect(rect(x, y, 1, 1), displays)


def dock_placement(target: Rect, orb_w: int, orb_h: int, displays: List[Display], gap: int = DOCK_GAP) -> Dict[str, Any]:
    """Where the orb (orb_w×orb_h) docks for `target`.

    Tries the four sides (centred on the target, then clamped to the work
    area) and takes the first that does not touch the padded target;
    otherwise the work-area corner that covers the least of it.
    Returns {x, y, side, displayId} in global px.
    """
    d = display_for_rect(target, displays)
    wa = d["workArea"]
    keep_out = inflate(target, TARGET_PAD)
    mid_y = target["y"] + target["height"] / 2 - orb_h / 2
    mid_x = target["x"] + target["width"] / 2 - orb_w / 2
    tries = [
        ("right", target["x"] + target["width"] + gap, mid_y),
        ("left", target["x"] - gap - orb_w, mid_y),
        ("below", mid_x, target["y"] + target["height"] + gap),
        ("above", mid_x, target["y"] - gap - orb_h),
    ]
    for side, x, y in tries:
        p = clamp_into(x, y, orb_w, orb_h, wa)
        # A side "fits" only if clamping did not slide the orb onto the target.
        if not intersects({"x": p["x"], "y": p["y"], "width": orb_w, "height": orb_h}, keep_out):
            return {**p, "side": side, "displayId": d["id"]}
    corners = [
        (wa["x"], wa["y"]),
        (wa["x"] + wa["width"] - orb_w, wa["y"]),
        (wa["x"], wa["y"] + wa["height"] - orb_h),
        (wa["x"] + wa["width"] - orb_w, wa["y"] + wa["height"] - orb_h),
    ]
    best, best_cover = None, math.inf
    for cx, cy in corners:
        c = clamp_into(cx, cy, orb_w, orb_h, wa)
        cover = overlap_area({"x": c["x"], "y": c["y"], "width": orb_w, "height": orb_h}, keep_out)
        if cover < best_cover:
            best, best_cover = c, cover
    assert best is not None
    return {**best, "side": "corner", "displayId": d["id"]}


def ring_rect_on_display(target: Rect, display: Display) -> Optional[Rect]:
    """Target in the display's local coordinates, clipped to it (None: not on it)."""
    b = display["bounds"]
    x0 = max(target["x"], b["x"])
    y0 = max(target["y"], b["y"])
    x1 = min(target["x"] + target["width"], b["x"] + b["width"])
    y1 = min(target["y"] + target["height"], b["y"] + b["height"])
    if x1 <= x0 or y1 <= y0:
        return None
    return {"x": x0 - b["x"], "y": y0 - b["y"], "width": x1 - x0, "height": y1 - y0}


def ease_out_cubic(t: float) -> float:
    c = min(1.0, max(0.0, t))
    return 1 - (1 - c) ** 3


def glide_at(frm: Dict[str, int], to: Dict[str, int], t_ms: float, duration_ms: float) -> Dict[str, int]:
    """Position of a glide at time t of duration (whole px)."""
    k = 1.0 if duration_ms <= 0 else ease_out_cubic(t_ms / duration_ms)
    return {"x": _round(frm["x"] + (to["x"] - frm["x"]) * k), "y": _round(frm["y"] + (to["y"] - frm["y"]) * k)}


def glide_duration(frm: Dict[str, int], to: Dict[str, int]) -> int:
    """Glide length grows a little with distance (220–420 ms)."""
    dist = math.hypot(to["x"] - frm["x"], to["y"] - frm["y"])
    return _round(min(420, 220 + dist * 0.12))


def sanitize_rect(v: Any) -> Optional[Rect]:
    """Validates a rect from the page (untrusted)."""
    if not isinstance(v, dict):
        return None
    vals = []
    for k in ("x", "y", "width", "height"):
        n = v.get(k)
        if isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n):
            return None
        vals.append(float(n))
    x, y, w, h = vals
    if w <= 0 or h <= 0 or abs(x) > 1e5 or abs(y) > 1e5 or w > 1e5 or h > 1e5:
        return None
    return {"x": _round(x), "y": _round(y), "width": _round(w), "height": _round(h)}


def to_local(p: Dict[str, int], display: Display) -> Dict[str, int]:
    """Global px → layer-shell margins (LEFT/TOP anchored) on `display`."""
    b = display["bounds"]
    return {"x": p["x"] - b["x"], "y": p["y"] - b["y"]}


def displays_from_hyprctl(monitors: Iterable[Dict[str, Any]]) -> List[Display]:
    """`hyprctl -j monitors` → displays in logical px, work area = minus `reserved`.

    Hyprland reports width/height in physical px (with `scale` and a
    `transform` that swaps them for 90/270°), x/y in layout (logical) px and
    `reserved` = [left, top, right, bottom] logical px taken by bars.
    """
    out: List[Display] = []
    for m in monitors or []:
        try:
            scale = float(m.get("scale") or 1) or 1.0
            w, h = float(m["width"]), float(m["height"])
            if int(m.get("transform") or 0) % 2 == 1:
                w, h = h, w
            bw, bh = _round(w / scale), _round(h / scale)
            bx, by = int(m["x"]), int(m["y"])
        except (KeyError, TypeError, ValueError):
            continue
        if m.get("disabled"):
            continue
        res = m.get("reserved") or [0, 0, 0, 0]
        try:
            l, t, r, btm = (max(0, int(v)) for v in list(res)[:4])
        except (TypeError, ValueError):
            l = t = r = btm = 0
        wa = {"x": bx + l, "y": by + t, "width": max(1, bw - l - r), "height": max(1, bh - t - btm)}
        out.append({"id": int(m.get("id", len(out))), "name": str(m.get("name") or ""), "bounds": {"x": bx, "y": by, "width": bw, "height": bh}, "workArea": wa})
    return out
