#!/usr/bin/env python3
"""InfiniBot orb shell — the desktop hotkey surfaces on Wayland (Hyprland).

One long-running process that owns three kinds of layer-shell surfaces:

  * the ORB      — a floating, draggable, transparent WebKit view that loads the
                   gateway's /orb.html (pinned agents, quick voice actions, the
                   live voice call, the lasso send sheet, the data cards);
  * the LASSO    — one full-screen surface per monitor: drag a freeform loop
                   around anything; the inside is captured (grim), masked to the
                   loop, private windows blacked out, and handed to the orb;
  * the SHARE PILL — the always-visible "screen shared · Stop" indicator while a
                   voice call has screen context switched on (one click stops);
  * the ACTION RING — Skydive-style: while the agent acts on a screen region
                   (gateway desktopOrb.action → op "act"), the orb shrinks to its
                   compact strip and glides beside the target (never over it,
                   inside the monitor's work area), and a click-through surface
                   per monitor draws an animated black-gold ring around it.

It is started on demand by the hotkey command itself:

    orb-shell.py --config <file> toggle|show|hide|lasso|share-on|share-off|ping|shutdown

If no shell is listening on the socket named in <file>, the command becomes the
shell (daemon) and then performs the action. The config file is written by the
gateway (src/desktop/orb/controller.ts) with mode 0600:

    {"gatewayHttp":"http://127.0.0.1:18789","token":"…","socket":"/run/user/1000/…sock",
     "uiPath":"/orb.html","denyClasses":["keepassxc",…],"denyTitles":["password",…]}

Privacy: nothing is written to disk. A lasso clip lives in memory until the orb
page sends or discards it; the screen-context pill is shown for as long as the
gateway reports a live share.

Requires python3-gi, gir1.2-gtk-3.0, gir1.2-gtklayershell-0.1, gir1.2-webkit2-4.1,
grim, hyprctl. Exit code 2 = a dependency is missing (message on stderr).
"""

from __future__ import annotations

import base64
import io
import json
import math
import os
import socket
import subprocess
import sys
import threading
import urllib.parse
import time
from typing import Any, Dict, List, Optional, Tuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import orb_dock  # noqa: E402  (pure Skydive geometry, unit-tested)

GOLD = (0.851, 0.714, 0.341)  # #d9b657
IVORY = (0.965, 0.941, 0.886)  # #f6f0e2
INK = (0.039, 0.035, 0.031)  # #0a0908

# ── CLI client side (no GTK needed) ──────────────────────────────────────────


def load_config(path: Optional[str]) -> Dict[str, Any]:
    if not path:
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:  # noqa: BLE001
        sys.stderr.write(f"orb-shell: cannot read config {path}: {e}\n")
        return {}


def auth_fragment(cfg: Dict[str, Any]) -> str:
    """URL fragment carrying the gateway credential (token, or password on password-auth gateways)."""
    parts = {"token": str(cfg.get("token") or "")}
    if cfg.get("password"):
        parts["password"] = str(cfg["password"])
    return urllib.parse.urlencode(parts)


def socket_path(cfg: Dict[str, Any]) -> str:
    p = cfg.get("socket")
    if p:
        return str(p)
    runtime = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"
    return os.path.join(runtime, "infinibot-orb.sock")


def send(cfg: Dict[str, Any], msg: Dict[str, Any], timeout: float = 2.0) -> Optional[Dict[str, Any]]:
    path = socket_path(cfg)
    if not os.path.exists(path):
        return None
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(timeout)
        s.connect(path)
        s.sendall((json.dumps(msg) + "\n").encode("utf-8"))
        buf = b""
        while not buf.endswith(b"\n"):
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
        s.close()
        return json.loads(buf.decode("utf-8") or "{}")
    except Exception:  # noqa: BLE001
        return None


def spawn_daemon(config_path: Optional[str], cfg: Dict[str, Any]) -> bool:
    args = [sys.executable, os.path.abspath(__file__)]
    if config_path:
        args += ["--config", config_path]
    args.append("daemon")
    # Small per-run log next to the socket (tmpfs; truncated on every start).
    log_path = os.path.splitext(socket_path(cfg))[0] + ".log"
    try:
        log = open(log_path, "wb")
    except OSError:
        log = open(os.devnull, "wb")
    subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    for _ in range(80):  # ≤ 8 s for GTK + WebKit to come up
        time.sleep(0.1)
        r = send(cfg, {"op": "ping"}, timeout=0.5)
        if r and r.get("ok"):
            return True
    return False


def client_main(config_path: Optional[str], cmd: str) -> int:
    cfg = load_config(config_path)
    r = send(cfg, {"op": cmd})
    if r is None:
        if cmd in ("hide", "shutdown", "ping", "share-off", "status", "cards-clear"):
            print(json.dumps({"ok": False, "running": False}))
            return 0 if cmd != "ping" else 1
        if not spawn_daemon(config_path, cfg):
            sys.stderr.write("orb-shell: shell did not start\n")
            return 1
        r = send(cfg, {"op": cmd}, timeout=4.0)
    print(json.dumps(r or {"ok": False}))
    return 0 if r and r.get("ok") else 1


# ── geometry helpers (pure; unit-tested from the TS side via fixtures) ───────


def polygon_bbox(points: List[Tuple[float, float]]) -> Tuple[int, int, int, int]:
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    x0, y0 = math.floor(min(xs)), math.floor(min(ys))
    x1, y1 = math.ceil(max(xs)), math.ceil(max(ys))
    return x0, y0, max(1, x1 - x0), max(1, y1 - y0)


def polygon_area(points: List[Tuple[float, float]]) -> float:
    a = 0.0
    for i in range(len(points)):
        x0, y0 = points[i]
        x1, y1 = points[(i + 1) % len(points)]
        a += x0 * y1 - x1 * y0
    return abs(a) / 2.0


def rect_intersect(a: Tuple[int, int, int, int], b: Tuple[int, int, int, int]) -> Optional[Tuple[int, int, int, int]]:
    x0 = max(a[0], b[0])
    y0 = max(a[1], b[1])
    x1 = min(a[0] + a[2], b[0] + b[2])
    y1 = min(a[1] + a[3], b[1] + b[3])
    if x1 <= x0 or y1 <= y0:
        return None
    return x0, y0, x1 - x0, y1 - y0


def parse_css_color(v: Any, fallback: Tuple[float, float, float]) -> Tuple[float, float, float]:
    """'#rgb' / '#rrggbb' / 'rgb(r, g, b)' → (r, g, b) in 0..1; anything else → fallback."""
    s = str(v or "").strip().lower()
    try:
        if s.startswith("#"):
            h = s[1:]
            if len(h) in (3, 4):
                h = "".join(c * 2 for c in h[:3])
            if len(h) >= 6:
                return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)
        if s.startswith("rgb"):
            parts = s[s.index("(") + 1 : s.index(")")].replace("/", " ").replace(",", " ").split()
            r, g, b = (float(x) for x in parts[:3])
            return (r / 255.0, g / 255.0, b / 255.0)
    except Exception:  # noqa: BLE001
        pass
    return fallback


def monitors_union(bbox: Tuple[int, int, int, int], monitors: List[Dict[str, Any]]) -> Optional[Tuple[int, int, int, int]]:
    """Logical rect covering every monitor the selection touches (the 'whole screen' for context)."""
    hit: Optional[List[int]] = None
    for m in monitors:
        sc = float(m.get("scale") or 1)
        r = (int(m["x"]), int(m["y"]), int(m["width"] / sc), int(m["height"] / sc))
        if rect_intersect(bbox, r) is None:
            continue
        if hit is None:
            hit = [r[0], r[1], r[0] + r[2], r[1] + r[3]]
        else:
            hit = [min(hit[0], r[0]), min(hit[1], r[1]), max(hit[2], r[0] + r[2]), max(hit[3], r[1] + r[3])]
    if hit is None:
        return None
    return (hit[0], hit[1], hit[2] - hit[0], hit[3] - hit[1])


def glow_pill_spot(
    bbox: Tuple[int, int, int, int],
    monitors: List[Tuple[int, int, int, int]],
    avoid: Optional[Tuple[int, int, int, int]] = None,
    size: Tuple[int, int] = (150, 32),
) -> Optional[Tuple[int, int, int, int]]:
    """Where the glow's Dismiss pill goes (global px): next to the selection,
    fully on one monitor the selection touches, never under the orb window."""
    pw, ph = size
    bx, by, bw, bh = bbox
    gap = 14
    cands = [
        (bx + bw / 2 - pw / 2, by + bh + gap),  # below, centred
        (bx + bw / 2 - pw / 2, by - ph - gap),  # above, centred
        (bx, by + bh + gap),  # below-left
        (bx + bw - pw, by + bh + gap),  # below-right
        (bx, by - ph - gap),  # above-left
        (bx + bw - pw, by - ph - gap),  # above-right
        (bx - pw - gap, by + bh / 2 - ph / 2),  # left
        (bx + bw + gap, by + bh / 2 - ph / 2),  # right
        (bx + gap, by + gap),  # inside, top-left
        (bx + bw - pw - gap, by + bh - ph - gap),  # inside, bottom-right
    ]
    touched = [m for m in monitors if rect_intersect(bbox, m) is not None] or monitors[:1]
    fallback = None
    for cx, cy in cands:
        r = (int(cx), int(cy), pw, ph)
        if not any(rect_intersect(r, m) == r for m in touched):
            continue
        if fallback is None:
            fallback = r
        if avoid is None or rect_intersect(r, avoid) is None:
            return r
    return fallback


def is_private_window(win: Dict[str, Any], deny_classes: List[str], deny_titles: List[str]) -> bool:
    cls = f"{win.get('class') or ''} {win.get('initialClass') or ''}".lower()
    title = f"{win.get('title') or ''}".lower()
    if any(d and d.lower() in cls for d in deny_classes):
        return True
    if any(d and d.lower() in title for d in deny_titles):
        return True
    return False


def hyprctl_json(*args: str) -> Any:
    try:
        out = subprocess.run(["hyprctl", "-j", *args], capture_output=True, timeout=3, check=False)
        return json.loads(out.stdout.decode("utf-8") or "null")
    except Exception:  # noqa: BLE001
        return None


def private_rects(bbox: Tuple[int, int, int, int], cfg: Dict[str, Any]) -> List[Tuple[int, int, int, int]]:
    """Visible windows inside the lasso box that must not be captured."""
    deny_classes = list(cfg.get("denyClasses") or [])
    deny_titles = list(cfg.get("denyTitles") or [])
    monitors = hyprctl_json("monitors") or []
    visible_ws = {m.get("activeWorkspace", {}).get("id") for m in monitors}
    visible_ws |= {m.get("specialWorkspace", {}).get("id") for m in monitors if m.get("specialWorkspace", {}).get("id")}
    out = []
    for w in hyprctl_json("clients") or []:
        if not w.get("mapped", True) or w.get("hidden"):
            continue
        if w.get("workspace", {}).get("id") not in visible_ws:
            continue
        if not is_private_window(w, deny_classes, deny_titles):
            continue
        at = w.get("at") or [0, 0]
        size = w.get("size") or [0, 0]
        hit = rect_intersect(bbox, (int(at[0]), int(at[1]), int(size[0]), int(size[1])))
        if hit:
            out.append(hit)
    return out


def capture_screen(cfg: Dict[str, Any], monitor_name: Optional[str] = None, max_side: int = 1600) -> Dict[str, Any]:
    """Screen context for a voice call: the monitor under the cursor (or the named
    one), private windows blacked out, ≤ max_side px. Returned in memory only."""
    import cairo

    monitors = hyprctl_json("monitors") or []
    if not monitors:
        return {"ok": False, "error": "no monitors (Hyprland not reachable)"}
    mon = None
    if monitor_name:
        mon = next((m for m in monitors if m.get("name") == monitor_name), None)
    if mon is None:
        cur = hyprctl_json("cursorpos") or {}
        cx, cy = int(cur.get("x", 0)), int(cur.get("y", 0))
        for m in monitors:
            sc = float(m.get("scale") or 1)
            w, h = int(m["width"] / sc), int(m["height"] / sc)
            if m["x"] <= cx < m["x"] + w and m["y"] <= cy < m["y"] + h:
                mon = m
                break
    mon = mon or next((m for m in monitors if m.get("focused")), monitors[0])
    sc = float(mon.get("scale") or 1)
    box = (int(mon["x"]), int(mon["y"]), int(mon["width"] / sc), int(mon["height"] / sc))
    try:
        out = subprocess.run(["grim", "-o", str(mon["name"]), "-t", "png", "-"], capture_output=True, timeout=8, check=True)
        src = cairo.ImageSurface.create_from_png(io.BytesIO(out.stdout))
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"capture failed: {e}"}
    sw, sh = src.get_width(), src.get_height()
    px_per_logical = sw / float(box[2])
    fit = min(1.0, float(max_side) / max(sw, sh))
    ow, oh = max(1, int(sw * fit)), max(1, int(sh * fit))
    dst = cairo.ImageSurface(cairo.FORMAT_RGB24, ow, oh)
    ctx = cairo.Context(dst)
    ctx.scale(fit, fit)
    ctx.set_source_surface(src, 0, 0)
    ctx.paint()
    hidden = private_rects(box, cfg)
    for rx, ry, rw, rh in hidden:
        ctx.rectangle((rx - box[0]) * px_per_logical, (ry - box[1]) * px_per_logical, rw * px_per_logical, rh * px_per_logical)
        ctx.set_source_rgb(0.04, 0.035, 0.03)
        ctx.fill()
    buf = io.BytesIO()
    dst.write_to_png(buf)
    mime, payload = "image/png", buf.getvalue()
    try:  # JPEG is ~8× smaller for screenshots; PIL is optional.
        from PIL import Image

        jbuf = io.BytesIO()
        Image.open(io.BytesIO(payload)).convert("RGB").save(jbuf, "JPEG", quality=78, optimize=True)
        mime, payload = "image/jpeg", jbuf.getvalue()
    except Exception:  # noqa: BLE001
        pass
    return {
        "ok": True,
        "mimeType": mime,
        "data": base64.b64encode(payload).decode("ascii"),
        "width": ow,
        "height": oh,
        # image px → global logical px: gx = monitor.x + ix * imageToLogical
        "monitor": {"name": mon["name"], "x": box[0], "y": box[1], "width": box[2], "height": box[3]},
        "imageToLogical": box[2] / float(ow),
        "privateHidden": len(hidden),
    }


# ── GTK side ─────────────────────────────────────────────────────────────────


def daemon_main(config_path: Optional[str]) -> int:
    try:
        import gi

        gi.require_version("Gtk", "3.0")
        gi.require_version("Gdk", "3.0")
        gi.require_version("GtkLayerShell", "0.1")
        gi.require_version("WebKit2", "4.1")
        import cairo
        from gi.repository import Gdk, GLib, Gtk, GtkLayerShell, WebKit2
    except (ImportError, ValueError) as e:
        sys.stderr.write(
            "orb-shell: missing dependency — install it.\n"
            "  Debian/Ubuntu: sudo apt install gir1.2-gtklayershell-0.1 gir1.2-webkit2-4.1 python3-gi python3-gi-cairo grim\n"
            "  Arch:          sudo pacman -S gtk-layer-shell webkit2gtk-4.1 python-gobject grim\n"
            f"  Underlying error: {e}\n"
        )
        return 2

    def orb_web_view(ucm):
        """The orb's WebView. Autoplay ALLOW: WebKitGTK otherwise only starts an
        AudioContext inside a user gesture, so the voice detector's context (made
        seconds after the Voice tap, once the mic + model are ready) stays
        "suspended" for good and a call sits on "Listening" hearing nothing.
        media-playback-requires-user-gesture does not cover Web Audio."""
        try:
            policies = WebKit2.WebsitePolicies(autoplay=WebKit2.AutoplayPolicy.ALLOW)
            return WebKit2.WebView(user_content_manager=ucm, website_policies=policies)
        except (AttributeError, TypeError):
            return WebKit2.WebView.new_with_user_content_manager(ucm)

    cfg = load_config(config_path)
    sock_path = socket_path(cfg)
    # Test harness only ("testNoKeyboard": true): the orb never takes keyboard
    # focus, so an on-screen proof on a real desktop can't swallow keystrokes.
    KB_GRAB = GtkLayerShell.KeyboardMode.NONE if cfg.get("testNoKeyboard") else GtkLayerShell.KeyboardMode.ON_DEMAND

    def gdk_monitor_for(x: int, y: int):
        display = Gdk.Display.get_default()
        for i in range(display.get_n_monitors()):
            m = display.get_monitor(i)
            g = m.get_geometry()
            if g.x <= x < g.x + g.width and g.y <= y < g.y + g.height:
                return m
        return display.get_primary_monitor() or display.get_monitor(0)

    def cursor_pos() -> Tuple[int, int]:
        p = hyprctl_json("cursorpos") or {}
        return int(p.get("x", 0)), int(p.get("y", 0))

    def make_rgba(win):
        screen = win.get_screen()
        visual = screen.get_rgba_visual()
        if visual is not None:
            win.set_visual(visual)
        win.set_app_paintable(True)

    # ── the orb ──────────────────────────────────────────────────────────

    class Orb:
        W, H = 440, 560

        def __init__(self) -> None:
            self.win: Optional[Gtk.Window] = None
            self.view = None
            self.monitor = None
            self.mon_geo = None
            self.margin = [0, 0]
            self.size = [self.W, self.H]
            self.visible = False
            self.loaded = False
            self.pending: List[Dict[str, Any]] = []
            self.mode = "orb"
            self.clip: Optional[Dict[str, Any]] = None
            self.drag: Optional[Dict[str, int]] = None
            # Skydive dock state
            self.home: Optional[Dict[str, int]] = None  # global rect before docking (None = not docked)
            self.home_hidden = False  # the orb was hidden before the action: hide again once home
            self.dragged = False  # the user moved the docked orb: no glide home, only the size comes back
            self.dock_target: Optional[Dict[str, int]] = None
            self.active_act: Optional[str] = None
            self.glide_id: Optional[int] = None
            self.undock_id: Optional[int] = None
            self.seen_acts: Dict[Tuple[str, str], float] = {}

        def build(self) -> None:
            win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
            win.set_title("InfiniBot Orb")
            make_rgba(win)
            GtkLayerShell.init_for_window(win)
            GtkLayerShell.set_namespace(win, "infinibot-orb")
            GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
            GtkLayerShell.set_anchor(win, GtkLayerShell.Edge.TOP, True)
            GtkLayerShell.set_anchor(win, GtkLayerShell.Edge.LEFT, True)
            GtkLayerShell.set_exclusive_zone(win, -1)
            # Exclusive while open (like a launcher): typing goes to the orb, never
            # to the app underneath. The call view hands focus back (op "keyboard").
            GtkLayerShell.set_keyboard_mode(win, KB_GRAB)
            win.set_default_size(*self.size)
            win.set_size_request(*self.size)

            ucm = WebKit2.UserContentManager()
            ucm.register_script_message_handler("orb")
            ucm.connect("script-message-received::orb", self.on_message)
            view = orb_web_view(ucm)
            view.set_background_color(Gdk.RGBA(0, 0, 0, 0))
            s = view.get_settings()
            s.set_enable_media_stream(True)
            s.set_enable_webrtc(True)
            s.set_enable_mediasource(True)
            s.set_media_playback_requires_user_gesture(False)
            s.set_enable_developer_extras(bool(os.environ.get("INFINIBOT_ORB_DEVTOOLS")))
            s.set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER if os.environ.get("INFINIBOT_ORB_SOFTWARE") else WebKit2.HardwareAccelerationPolicy.ON_DEMAND)
            view.connect("permission-request", self.on_permission)
            view.connect("decide-policy", self.on_policy)
            view.connect("load-changed", self.on_load)
            view.connect("web-process-terminated", lambda *_: GLib.timeout_add(500, self.reload))
            win.add(view)
            win.connect("key-press-event", self.on_key)
            win.connect("delete-event", lambda *_: (self.hide(), True)[1])
            self.win, self.view = win, view
            self.reload()

        def url(self) -> str:
            base = str(cfg.get("gatewayHttp") or "http://127.0.0.1:18789").rstrip("/")
            path = str(cfg.get("uiPath") or "/orb.html")
            return f"{base}{path}#{auth_fragment(cfg)}&host=orb-shell"

        def reload(self) -> bool:
            self.loaded = False
            if self.view is not None:
                self.view.load_uri(self.url())
            return False

        # page ↔ shell ------------------------------------------------------
        def post(self, msg: Dict[str, Any]) -> None:
            if not self.loaded or self.view is None:
                self.pending = (self.pending + [msg])[-50:]
                return
            js = f"window.__infinibotOrbHost && window.__infinibotOrbHost.receive({json.dumps(msg)});"
            try:
                self.view.evaluate_javascript(js, -1, None, None, None, None, None)
            except TypeError:
                self.view.run_javascript(js, None, None, None)

        def on_load(self, _view, event) -> None:
            # The page script loads lazily: only its own "hello" means the
            # receiver exists. A (re)load start means it is gone again.
            if event == WebKit2.LoadEvent.STARTED:
                self.loaded = False

        def flush(self) -> None:
            pend, self.pending = self.pending, []
            for m in pend:
                self.post(m)

        def state_msg(self) -> Dict[str, Any]:
            return {"type": "state", "mode": self.mode, "visible": self.visible, "clip": self.clip, "share": share.active}

        def on_message(self, _ucm, result) -> None:
            try:
                val = result.get_js_value() if hasattr(result, "get_js_value") else result
                msg = json.loads(val.to_string())
            except Exception:  # noqa: BLE001
                return
            op = msg.get("op")
            if op == "hello":
                self.loaded = True
                self.post(self.state_msg())
                self.flush()
            elif op == "close":
                self.hide()
            elif op == "resize":
                w = int(max(240, min(900, msg.get("w", self.size[0]))))
                h = int(max(120, min(1000, msg.get("h", self.size[1]))))
                self.size = [w, h]
                if self.win is not None:
                    self.win.set_size_request(w, h)
                    self.win.resize(w, h)
                self.clamp()
            elif op == "keyboard":
                mode = GtkLayerShell.KeyboardMode.ON_DEMAND if msg.get("mode") == "on-demand" else KB_GRAB
                if cfg.get("testNoKeyboard"):
                    mode = GtkLayerShell.KeyboardMode.NONE
                if self.win is not None:
                    GtkLayerShell.set_keyboard_mode(self.win, mode)
            elif op == "drag-start":
                # The user moved it: the glide stops and it stays where they put it.
                self.stop_glide()
                if self.home is not None:
                    self.dragged = True
                cx, cy = cursor_pos()
                self.drag = {"cx": cx, "cy": cy, "mx": self.margin[0], "my": self.margin[1]}
                GLib.timeout_add(16, self.drag_tick)
            elif op == "drag-end":
                self.drag = None
            elif op == "clip-done":
                self.clip = None  # sent or discarded: drop it from memory
                self.mode = "orb"
            elif op == "glow-off":
                glow.clear()
            elif op == "glow-theme":
                glow.set_theme(msg.get("a"), msg.get("b"))
            elif op == "mode":
                self.mode = str(msg.get("mode") or "orb")
            elif op == "lasso":
                self.hide()
                GLib.timeout_add(140, lambda: (lasso.start(), False)[1])
            elif op == "share":
                share.set(bool(msg.get("on")), str(msg.get("label") or ""))
            elif op == "open-external":
                url = str(msg.get("url") or "")
                if url.startswith(("http://", "https://")):
                    subprocess.Popen(["xdg-open", url], start_new_session=True)
            elif op == "act":
                self.on_act(msg)

        def drag_tick(self) -> bool:
            if not self.drag or not self.visible:
                return False
            cx, cy = cursor_pos()
            self.margin = [self.drag["mx"] + cx - self.drag["cx"], self.drag["my"] + cy - self.drag["cy"]]
            self.clamp()
            return True

        def clamp(self) -> None:
            if self.win is None or self.mon_geo is None:
                return
            g = self.mon_geo
            self.margin[0] = int(max(0, min(g.width - self.size[0], self.margin[0])))
            self.margin[1] = int(max(0, min(g.height - self.size[1], self.margin[1])))
            GtkLayerShell.set_margin(self.win, GtkLayerShell.Edge.LEFT, self.margin[0])
            GtkLayerShell.set_margin(self.win, GtkLayerShell.Edge.TOP, self.margin[1])

        def rect(self) -> Optional[Tuple[int, int, int, int]]:
            """Global logical rect of the orb window (None when hidden / not placed)."""
            if self.win is None or self.mon_geo is None or not self.visible:
                return None
            g = self.mon_geo
            return (g.x + self.margin[0], g.y + self.margin[1], self.size[0], self.size[1])

        def on_permission(self, _view, req) -> bool:
            # Only our own page is ever loaded (decide-policy blocks the rest),
            # so the mic for a voice call is granted to it.
            if isinstance(req, (WebKit2.UserMediaPermissionRequest, WebKit2.DeviceInfoPermissionRequest)):
                req.allow()
                return True
            req.deny()
            return True

        def on_policy(self, _view, decision, kind) -> bool:
            if kind != WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
                return False
            uri = decision.get_navigation_action().get_request().get_uri() or ""
            base = str(cfg.get("gatewayHttp") or "http://127.0.0.1:18789").rstrip("/")
            if uri.startswith(base) or uri.startswith("about:"):
                return False
            decision.ignore()
            if uri.startswith(("http://", "https://")):
                subprocess.Popen(["xdg-open", uri], start_new_session=True)
            return True

        def on_key(self, _w, ev) -> bool:
            if ev.keyval == Gdk.KEY_Escape:
                self.post({"type": "escape"})
                return False
            return False

        # show / hide -------------------------------------------------------
        def place(self) -> None:
            cx, cy = cursor_pos()
            mon = gdk_monitor_for(cx, cy)
            geo = mon.get_geometry()
            if mon is not self.monitor:
                self.monitor, self.mon_geo = mon, geo
                GtkLayerShell.set_monitor(self.win, mon)
                self.margin = [(geo.width - self.size[0]) // 2, int((geo.height - self.size[1]) * 0.38)]
            self.clamp()

        def show(self, mode: str = "orb") -> None:
            if self.win is None:
                self.build()
            self.reset_dock()
            self.mode = mode
            GtkLayerShell.set_keyboard_mode(self.win, KB_GRAB)
            self.place()
            self.win.show_all()
            self.visible = True
            self.post(self.state_msg())
            self.post({"type": "shown", "mode": mode})

        def hide(self) -> None:
            self.drag = None
            self.reset_dock()
            if self.win is not None:
                self.win.hide()
            self.visible = False
            self.post({"type": "hidden"})

        def toggle(self) -> None:
            if self.visible:
                self.hide()
            else:
                self.show("orb")

        # ── Skydive: glide beside the action ───────────────────────────
        def global_pos(self) -> Optional[Dict[str, int]]:
            if self.mon_geo is None:
                return None
            return {"x": self.mon_geo.x + self.margin[0], "y": self.mon_geo.y + self.margin[1]}

        def apply_size(self, w: int, h: int) -> None:
            self.size = [int(w), int(h)]
            if self.win is not None:
                self.win.set_size_request(*self.size)
                self.win.resize(*self.size)

        def apply_margins(self) -> None:
            if self.win is None:
                return
            GtkLayerShell.set_margin(self.win, GtkLayerShell.Edge.LEFT, int(self.margin[0]))
            GtkLayerShell.set_margin(self.win, GtkLayerShell.Edge.TOP, int(self.margin[1]))

        def stop_glide(self) -> None:
            if self.glide_id is not None:
                GLib.source_remove(self.glide_id)
                self.glide_id = None

        def stop_undock_timer(self) -> None:
            if self.undock_id is not None:
                GLib.source_remove(self.undock_id)
                self.undock_id = None

        def glide_to(self, to: Dict[str, int], disp: Dict[str, Any], size: Tuple[int, int], reduced: bool, then=None) -> None:
            """Eased ~60 fps move via layer-shell margins (instant with reduced motion).

            Crossing monitors re-homes the surface on the target monitor and
            glides in from the nearest point of it.
            """
            self.stop_glide()
            if self.win is None:
                return
            cur = self.global_pos()
            mon = disp.get("mon")
            if mon is not None and mon is not self.monitor:
                self.monitor, self.mon_geo = mon, mon.get_geometry()
                GtkLayerShell.set_monitor(self.win, mon)
            b = disp["bounds"]
            self.apply_size(*size)
            dst = orb_dock.to_local(to, disp)
            if cur is None or reduced or not self.visible:
                self.margin = [dst["x"], dst["y"]]
                self.apply_margins()
                if then:
                    then()
                return
            # Start where the orb is (clamped onto this monitor when it changed).
            src = orb_dock.clamp_into(cur["x"] - b["x"], cur["y"] - b["y"], size[0], size[1], {"x": 0, "y": 0, "width": b["width"], "height": b["height"]})
            dur = orb_dock.glide_duration(src, dst)
            t0 = time.monotonic()
            self.margin = [src["x"], src["y"]]
            self.apply_margins()

            def tick() -> bool:
                t = (time.monotonic() - t0) * 1000.0
                p = orb_dock.glide_at(src, dst, t, dur)
                self.margin = [p["x"], p["y"]]
                self.apply_margins()
                if t >= dur:
                    self.glide_id = None
                    if then:
                        then()
                    return False
                return True

            self.glide_id = GLib.timeout_add(16, tick)

        def show_inactive(self) -> None:
            """Show for an action without taking the keyboard from the app being driven."""
            if self.win is None:
                self.build()
            GtkLayerShell.set_keyboard_mode(self.win, GtkLayerShell.KeyboardMode.NONE)
            self.place()
            self.win.show_all()
            self.visible = True
            self.post(self.state_msg())

        def dock_event(self, docked: bool, side: str = "") -> None:
            self.post({"type": "event", "event": "dock", "payload": {"docked": docked, **({"side": side} if side else {})}})

        def reset_dock(self) -> None:
            """Hotkey show / hide while docked: back to the full orb, no ring."""
            self.stop_glide()
            self.stop_undock_timer()
            ring.clear()
            was = self.home
            self.home, self.dock_target, self.active_act, self.dragged = None, None, None, False
            if was is not None:
                self.apply_size(was["width"], was["height"])
                self.dock_event(False)

        def undock(self, reduced: bool) -> bool:
            self.stop_undock_timer()
            back, hidden, dragged = self.home, self.home_hidden, self.dragged
            self.home, self.dock_target, self.active_act, self.dragged = None, None, None, False
            self.dock_event(False)
            if back is None or self.win is None:
                return False
            done = (lambda: self.hide()) if hidden else None
            if dragged:
                # The user put it somewhere: grow back to full size right there.
                g = self.global_pos() or {"x": back["x"], "y": back["y"]}
                disp = self.display_of(g["x"], g["y"])
                p = orb_dock.clamp_into(g["x"], g["y"], back["width"], back["height"], disp["workArea"])
                self.glide_to(p, disp, (back["width"], back["height"]), True, done)
            else:
                disp = self.display_of(back["x"], back["y"])
                self.glide_to({"x": back["x"], "y": back["y"]}, disp, (back["width"], back["height"]), reduced, done)
            return False

        def display_of(self, x: int, y: int) -> Dict[str, Any]:
            return orb_dock.display_for_point(x, y, displays_now())

        def on_act(self, msg: Dict[str, Any]) -> Dict[str, Any]:
            """desktopOrb.action relayed by the orb page (or the gateway via the socket)."""
            phase = str(msg.get("phase") or "")
            aid = str(msg.get("id") or msg.get("toolCallId") or "act")
            reduced = msg.get("reducedMotion") is True or not animations_enabled()
            # The page and the gateway may both relay the same event: act once.
            now = time.monotonic()
            self.seen_acts = {k: v for k, v in self.seen_acts.items() if now - v < 15}
            if phase in ("start", "end"):
                if (phase, aid) in self.seen_acts:
                    return {"ok": True, "duplicate": True}
                self.seen_acts[(phase, aid)] = now
            if phase == "clear":
                ring.clear()
                if self.home is not None:
                    self.undock(reduced)
                return {"ok": True}
            if phase == "end":
                hold = max(0, min(60_000, int(msg.get("holdMs") or 0))) if isinstance(msg.get("holdMs"), (int, float)) else 0
                raw = orb_dock.sanitize_rect(msg.get("target"))
                if raw and hold > 0:
                    ring.show(aid, raw, msg.get("point") is True, reduced)
                ring.clear_later(aid, hold or 450)
                if self.active_act == aid:
                    self.active_act = None
                if self.home is not None:
                    self.stop_undock_timer()
                    self.undock_id = GLib.timeout_add(max(orb_dock.UNDOCK_AFTER_MS, hold), lambda: self.undock(reduced) if not self.active_act else False)
                return {"ok": True}
            if phase != "start":
                return {"ok": False, "error": f"unknown phase {phase}"}
            raw = orb_dock.sanitize_rect(msg.get("target"))
            if not raw:
                return {"ok": True, "moved": False}  # label-only: the page shows the line
            self.active_act = aid
            self.stop_undock_timer()
            ring.show(aid, raw, msg.get("point") is True, reduced)
            if self.home is None:
                self.home_hidden = not self.visible
                self.dragged = False
                if not self.visible:
                    self.show_inactive()
                g = self.global_pos() or {"x": 0, "y": 0}
                self.home = {"x": g["x"], "y": g["y"], "width": self.size[0], "height": self.size[1]}
            elif not self.visible:
                self.show_inactive()
            self.dock_target = raw
            displays = displays_now()
            p = orb_dock.dock_placement(raw, orb_dock.DOCK_W, orb_dock.DOCK_H, displays)
            disp = next(d for d in displays if d["id"] == p["displayId"])
            self.dragged = False
            self.glide_to({"x": p["x"], "y": p["y"]}, disp, (orb_dock.DOCK_W, orb_dock.DOCK_H), reduced)
            self.dock_event(True, p["side"])
            return {"ok": True, "moved": True, "dock": p}

        def dock_state(self) -> Dict[str, Any]:
            return {
                "docked": self.home is not None,
                "home": self.home,
                "target": self.dock_target,
                "pos": self.global_pos(),
                "size": list(self.size),
                "gliding": self.glide_id is not None,
                "visible": self.visible,
                "rings": ring.state(),
            }

    def animations_enabled() -> bool:
        try:
            return bool(Gtk.Settings.get_default().get_property("gtk-enable-animations"))
        except Exception:  # noqa: BLE001
            return True

    def displays_now() -> List[Dict[str, Any]]:
        """Monitors in global logical px; work area from Hyprland's `reserved` when available."""
        display = Gdk.Display.get_default()
        hypr = orb_dock.displays_from_hyprctl(hyprctl_json("monitors") or []) if os.environ.get("HYPRLAND_INSTANCE_SIGNATURE") else []
        out: List[Dict[str, Any]] = []
        for i in range(display.get_n_monitors()):
            m = display.get_monitor(i)
            g = m.get_geometry()
            bounds = orb_dock.rect(g.x, g.y, g.width, g.height)
            w = m.get_workarea()
            wa = orb_dock.rect(w.x, w.y, w.width, w.height)
            for h in hypr:
                if h["bounds"] == bounds:
                    wa = h["workArea"]
                    break
            out.append({"id": i, "bounds": bounds, "workArea": wa, "mon": m})
        return out

    # ── the action ring (Skydive) ────────────────────────────────────────

    class Ring:
        """Click-through, transparent layer-shell surface per monitor drawing an
        animated black-gold ring around what the agent acts on."""

        def __init__(self) -> None:
            self.wins: Dict[int, Any] = {}  # monitor index → (win, area, display)
            self.rings: Dict[str, Dict[str, Any]] = {}
            self.timers: Dict[str, int] = {}
            self.tick_id: Optional[int] = None

        def state(self) -> List[Dict[str, Any]]:
            return [{"id": k, "rect": v["rect"], "point": v["point"], "leaving": v["out"] is not None} for k, v in self.rings.items()]

        def surface(self, disp: Dict[str, Any]):
            cur = self.wins.get(disp["id"])
            if cur is not None and cur[2]["bounds"] == disp["bounds"]:
                return cur
            if cur is not None:
                cur[0].destroy()
            win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
            win.set_title("InfiniBot action ring")
            make_rgba(win)
            GtkLayerShell.init_for_window(win)
            GtkLayerShell.set_namespace(win, "infinibot-action-ring")
            GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
            GtkLayerShell.set_monitor(win, disp["mon"])
            for e in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
                GtkLayerShell.set_anchor(win, e, True)
            GtkLayerShell.set_exclusive_zone(win, -1)
            GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.NONE)
            area = Gtk.DrawingArea()
            area.connect("draw", lambda w, ctx, d=disp: self.draw(w, ctx, d))
            win.add(area)
            # Empty input region: every click goes to the app underneath.
            win.connect("realize", lambda w: w.input_shape_combine_region(cairo.Region()))
            win.input_shape_combine_region(cairo.Region())
            entry = (win, area, {k: v for k, v in disp.items()})
            self.wins[disp["id"]] = entry
            return entry

        def show(self, aid: str, target: Dict[str, int], point: bool, reduced: bool) -> None:
            prev = self.rings.get(aid)
            now = time.monotonic()
            self.rings[aid] = {"rect": target, "point": point, "reduced": reduced, "t0": prev["t0"] if prev and prev["out"] is None else now, "out": None}
            self.clear_later(aid, orb_dock.RING_SAFETY_MS)
            self.sync()

        def clear_later(self, aid: str, ms: int) -> None:
            old = self.timers.pop(aid, None)
            if old is not None:
                GLib.source_remove(old)

            def fire() -> bool:
                self.timers.pop(aid, None)
                self.clear(aid)
                return False

            self.timers[aid] = GLib.timeout_add(int(ms), fire)

        def clear(self, aid: Optional[str] = None) -> None:
            ids = [aid] if aid else list(self.rings.keys())
            now = time.monotonic()
            for k in ids:
                r = self.rings.get(k)
                if r is None:
                    continue
                if r["reduced"]:
                    del self.rings[k]
                elif r["out"] is None:
                    r["out"] = now
                if aid is None:
                    t = self.timers.pop(k, None)
                    if t is not None:
                        GLib.source_remove(t)
            self.sync()

        def sync(self) -> None:
            displays = displays_now() if self.rings else []
            want = set()
            for d in displays:
                if any(orb_dock.ring_rect_on_display(r["rect"], d) for r in self.rings.values()):
                    want.add(d["id"])
                    win, area, _ = self.surface(d)
                    win.show_all()
                    win.input_shape_combine_region(cairo.Region())
                    area.queue_draw()
            for mid, (win, _area, _d) in list(self.wins.items()):
                if mid not in want:
                    win.hide()
            if self.rings and self.tick_id is None:
                self.tick_id = GLib.timeout_add(16, self.tick)

        def tick(self) -> bool:
            now = time.monotonic()
            for k, r in list(self.rings.items()):
                if r["out"] is not None and now - r["out"] > 0.24:
                    del self.rings[k]
            for win, area, _d in self.wins.values():
                if win.get_visible():
                    area.queue_draw()
            if not self.rings:
                self.tick_id = None
                self.sync()
                return False
            return True

        def draw(self, _w, ctx, disp) -> bool:
            ctx.set_operator(cairo.OPERATOR_SOURCE)
            ctx.set_source_rgba(0, 0, 0, 0)
            ctx.paint()
            ctx.set_operator(cairo.OPERATOR_OVER)
            now = time.monotonic()
            for r in self.rings.values():
                local = orb_dock.ring_rect_on_display(r["rect"], disp)
                if not local:
                    continue
                self.draw_one(ctx, local, r, now)
            return False

        def draw_one(self, ctx, local: Dict[str, int], r: Dict[str, Any], now: float) -> None:
            age = now - r["t0"]
            reduced = r["reduced"]
            if reduced:
                alpha, scale = 1.0, 1.0
            else:
                alpha = min(1.0, age / 0.18)
                scale = 1.08 - 0.08 * orb_dock.ease_out_cubic(age / 0.26)
            if r["out"] is not None:
                alpha *= max(0.0, 1 - (now - r["out"]) / 0.22)
            if alpha <= 0:
                return
            pad = 0 if r["point"] else 6
            w, h = local["width"] + pad * 2, local["height"] + pad * 2
            cx, cy = local["x"] + local["width"] / 2, local["y"] + local["height"] / 2
            w, h = w * scale, h * scale
            x, y = cx - w / 2, cy - h / 2
            rad = min(w, h) / 2 if r["point"] else 14
            # soft gold glow (outside), black keyline, gold border, faint fill
            for i, a in ((10, 0.07), (7, 0.10), (4, 0.16)):
                rounded(ctx, x - i, y - i, w + 2 * i, h + 2 * i, rad + i)
                ctx.set_source_rgba(*GOLD, a * alpha)
                ctx.set_line_width(3)
                ctx.stroke()
            rounded(ctx, x, y, w, h, rad)
            ctx.set_source_rgba(*GOLD, 0.05 * alpha)
            ctx.fill_preserve()
            ctx.set_source_rgba(*INK, 0.55 * alpha)
            ctx.set_line_width(4.5)
            ctx.stroke_preserve()
            ctx.set_source_rgba(0.910, 0.773, 0.416, 0.95 * alpha)  # #e8c56a
            ctx.set_line_width(2)
            ctx.stroke()
            # inner sheen
            rounded(ctx, x + 3, y + 3, max(1, w - 6), max(1, h - 6), max(1, rad - 3))
            ctx.set_source_rgba(*GOLD, 0.18 * alpha)
            ctx.set_line_width(1)
            ctx.stroke()
            if reduced:
                return
            # pulse: an outer ring breathing out every 1.4 s
            ph = (age % 1.4) / 1.4
            k = orb_dock.ease_out_cubic(ph)
            ps = 0.96 + 0.18 * k
            pw, phh = (w + 16) * ps, (h + 16) * ps
            rounded(ctx, cx - pw / 2, cy - phh / 2, pw, phh, (min(pw, phh) / 2) if r["point"] else rad + 8)
            ctx.set_source_rgba(0.910, 0.773, 0.416, 0.55 * 0.9 * (1 - ph) * alpha)
            ctx.set_line_width(1.5)
            ctx.stroke()

    ring = Ring()

    orb = Orb()

    # ── the data cards surface (phase 3) ─────────────────────────────────

    class Cards:
        W = 420

        def __init__(self) -> None:
            self.win: Optional[Gtk.Window] = None
            self.view = None
            self.loaded = False
            self.pending: List[Dict[str, Any]] = []
            self.visible = False

        def build(self) -> None:
            win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
            make_rgba(win)
            GtkLayerShell.init_for_window(win)
            GtkLayerShell.set_namespace(win, "infinibot-cards")
            GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
            GtkLayerShell.set_anchor(win, GtkLayerShell.Edge.TOP, True)
            GtkLayerShell.set_anchor(win, GtkLayerShell.Edge.RIGHT, True)
            GtkLayerShell.set_margin(win, GtkLayerShell.Edge.TOP, 64)
            GtkLayerShell.set_margin(win, GtkLayerShell.Edge.RIGHT, 12)
            GtkLayerShell.set_exclusive_zone(win, -1)
            GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.NONE)
            cx, cy = cursor_pos()
            mon = gdk_monitor_for(cx, cy)
            GtkLayerShell.set_monitor(win, mon)
            h = min(900, mon.get_geometry().height - 100)
            win.set_size_request(self.W, h)
            ucm = WebKit2.UserContentManager()
            ucm.register_script_message_handler("orb")
            ucm.connect("script-message-received::orb", self.on_message)
            view = WebKit2.WebView.new_with_user_content_manager(ucm)
            view.set_background_color(Gdk.RGBA(0, 0, 0, 0))
            view.connect("load-changed", lambda _v, ev: ev == WebKit2.LoadEvent.STARTED and setattr(self, "loaded", False))
            view.connect("decide-policy", orb.on_policy)
            win.add(view)
            # Click-through: the cards never steal a click from the app below.
            win.connect("realize", lambda w: w.input_shape_combine_region(cairo.Region()))
            self.win, self.view = win, view
            base = str(cfg.get("gatewayHttp") or "http://127.0.0.1:18789").rstrip("/")
            view.load_uri(f"{base}{cfg.get('uiPath') or '/orb.html'}#{auth_fragment(cfg)}&host=orb-shell&mode=cards")

        def _loaded(self) -> None:
            self.loaded = True
            pend, self.pending = self.pending, []
            for m in pend:
                self.post(m)

        def on_message(self, _ucm, result) -> None:
            try:
                val = result.get_js_value() if hasattr(result, "get_js_value") else result
                msg = json.loads(val.to_string())
            except Exception:  # noqa: BLE001
                return
            if msg.get("op") == "hello":
                self._loaded()
            elif msg.get("op") == "cards-empty":
                self.hide()

        def post(self, msg: Dict[str, Any]) -> None:
            if not self.loaded or self.view is None:
                self.pending = (self.pending + [msg])[-50:]
                return
            js = f"window.__infinibotOrbHost && window.__infinibotOrbHost.receive({json.dumps(msg)});"
            try:
                self.view.evaluate_javascript(js, -1, None, None, None, None, None)
            except TypeError:
                self.view.run_javascript(js, None, None, None)

        def push(self, payload: Any) -> None:
            if self.win is None:
                self.build()
            if not self.visible:
                self.win.show_all()
                self.visible = True
            self.post({"type": "event", "event": "cards", "payload": payload})

        def hide(self) -> None:
            if self.win is not None:
                self.win.hide()
            self.visible = False

    cards = Cards()

    # ── the screen-context pill ──────────────────────────────────────────

    class SharePill:
        def __init__(self) -> None:
            self.win: Optional[Gtk.Window] = None
            self.active = False
            self.label = ""
            self.t0 = 0.0
            self.hover = False

        def set(self, on: bool, label: str = "") -> None:
            self.active, self.label = on, label
            if on:
                self.t0 = time.time()
                self.show()
            elif self.win is not None:
                self.win.destroy()
                self.win = None
            orb.post({"type": "share", "on": on})

        def show(self) -> None:
            if self.win is not None:
                self.win.queue_draw()
                return
            win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
            make_rgba(win)
            GtkLayerShell.init_for_window(win)
            GtkLayerShell.set_namespace(win, "infinibot-share-pill")
            GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
            GtkLayerShell.set_anchor(win, GtkLayerShell.Edge.TOP, True)
            GtkLayerShell.set_margin(win, GtkLayerShell.Edge.TOP, 14)
            GtkLayerShell.set_exclusive_zone(win, -1)
            cx, cy = cursor_pos()
            GtkLayerShell.set_monitor(win, gdk_monitor_for(cx, cy))
            # Size to the text so the timer never runs into the Stop button.
            probe = cairo.Context(cairo.ImageSurface(cairo.FORMAT_ARGB32, 1, 1))
            probe.select_font_face("Inter", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            probe.set_font_size(12.5)
            tw = probe.text_extents(f"Screen shared with {self.label or 'agent'}  00:00").x_advance
            win.set_size_request(int(34 + tw + 18 + 70), 40)
            area = Gtk.DrawingArea()
            area.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.ENTER_NOTIFY_MASK | Gdk.EventMask.LEAVE_NOTIFY_MASK)
            area.connect("draw", self.draw)
            area.connect("button-press-event", lambda *_: (self.stop(), True)[1])
            area.connect("enter-notify-event", lambda *_: self._hover(True))
            area.connect("leave-notify-event", lambda *_: self._hover(False))
            win.add(area)
            win.show_all()
            self.win = win
            GLib.timeout_add(500, self.tick)

        def _hover(self, on: bool) -> bool:
            self.hover = on
            if self.win:
                self.win.queue_draw()
            return False

        def tick(self) -> bool:
            if not self.win:
                return False
            self.win.queue_draw()
            return True

        def stop(self) -> None:
            self.set(False)
            orb.post({"type": "share-stopped"})

        def draw(self, w, ctx) -> bool:
            W, H = w.get_allocated_width(), w.get_allocated_height()
            ctx.set_operator(cairo.OPERATOR_SOURCE)
            ctx.set_source_rgba(0, 0, 0, 0)
            ctx.paint()
            ctx.set_operator(cairo.OPERATOR_OVER)
            r = H / 2 - 1
            rounded(ctx, 1, 1, W - 2, H - 2, r)
            ctx.set_source_rgba(*INK, 0.86)
            ctx.fill_preserve()
            g = cairo.LinearGradient(0, 0, W, 0)
            g.add_color_stop_rgba(0, *GOLD, 0.95)
            g.add_color_stop_rgba(0.5, *IVORY, 0.85)
            g.add_color_stop_rgba(1, *GOLD, 0.95)
            ctx.set_source(g)
            ctx.set_line_width(1.4)
            ctx.stroke()
            # live dot (gentle pulse)
            pulse = 0.55 + 0.45 * abs(math.sin((time.time() - self.t0) * 2.2))
            ctx.arc(20, H / 2, 5, 0, 2 * math.pi)
            ctx.set_source_rgba(*GOLD, pulse)
            ctx.fill()
            secs = int(time.time() - self.t0)
            ctx.select_font_face("Inter", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            ctx.set_font_size(12.5)
            ctx.set_source_rgba(*IVORY, 0.96)
            ctx.move_to(34, H / 2 + 4.5)
            ctx.show_text(f"Screen shared with {self.label or 'agent'}  {secs // 60}:{secs % 60:02d}")
            # stop button
            bx = W - 70
            rounded(ctx, bx, 7, 60, H - 14, (H - 14) / 2)
            ctx.set_source_rgba(*GOLD, 1.0 if self.hover else 0.85)
            ctx.fill()
            ctx.set_source_rgba(*INK, 1)
            ctx.set_font_size(12)
            ctx.move_to(bx + 17, H / 2 + 4.5)
            ctx.show_text("Stop")
            return False

    share = SharePill()

    # ── the lasso ────────────────────────────────────────────────────────

    class Lasso:
        def __init__(self) -> None:
            self.wins: List[Tuple[Gtk.Window, Any]] = []
            self.points: List[Tuple[float, float]] = []
            self.drawing = False
            self.active = False

        def start(self) -> None:
            if self.active:
                return
            glow.clear()
            self.active = True
            self.points = []
            display = Gdk.Display.get_default()
            for i in range(display.get_n_monitors()):
                mon = display.get_monitor(i)
                geo = mon.get_geometry()
                win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
                make_rgba(win)
                GtkLayerShell.init_for_window(win)
                GtkLayerShell.set_namespace(win, "infinibot-lasso")
                GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
                GtkLayerShell.set_monitor(win, mon)
                for e in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
                    GtkLayerShell.set_anchor(win, e, True)
                GtkLayerShell.set_exclusive_zone(win, -1)
                GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.EXCLUSIVE)
                area = Gtk.DrawingArea()
                area.add_events(
                    Gdk.EventMask.BUTTON_PRESS_MASK
                    | Gdk.EventMask.BUTTON_RELEASE_MASK
                    | Gdk.EventMask.POINTER_MOTION_MASK
                )
                area.connect("draw", self.draw, geo)
                area.connect("button-press-event", self.on_press, geo)
                area.connect("motion-notify-event", self.on_motion, geo)
                area.connect("button-release-event", self.on_release, geo)
                win.connect("key-press-event", self.on_key)
                win.add(area)
                win.show_all()
                cursor = Gdk.Cursor.new_from_name(display, "crosshair")
                if win.get_window() is not None and cursor is not None:
                    win.get_window().set_cursor(cursor)
                self.wins.append((win, area))
            GLib.timeout_add(60_000, self.timeout)

        def timeout(self) -> bool:
            if self.active and not self.drawing:
                self.cancel()
            return False

        def redraw(self) -> None:
            for _w, a in self.wins:
                a.queue_draw()

        def on_key(self, _w, ev) -> bool:
            if ev.keyval == Gdk.KEY_Escape:
                self.cancel()
                return True
            return False

        def on_press(self, _a, ev, geo) -> bool:
            if ev.button == 3:
                self.cancel()
                return True
            if ev.button != 1:
                return False
            self.drawing = True
            self.points = [(geo.x + ev.x, geo.y + ev.y)]
            self.redraw()
            return True

        def on_motion(self, _a, ev, geo) -> bool:
            if not self.drawing:
                return False
            p = (geo.x + ev.x, geo.y + ev.y)
            last = self.points[-1]
            if (p[0] - last[0]) ** 2 + (p[1] - last[1]) ** 2 >= 9:
                self.points.append(p)
                self.redraw()
            return True

        def on_release(self, _a, ev, geo) -> bool:
            if not self.drawing:
                return False
            self.drawing = False
            pts = self.points
            if len(pts) < 6 or polygon_area(pts) < 400:
                # A click or a tiny squiggle: treat a click as "whole window under the cursor".
                self.finish_window_under(pts[0] if pts else (geo.x + ev.x, geo.y + ev.y))
                return True
            self.finish(pts)
            return True

        def close_surfaces(self) -> None:
            for w, _a in self.wins:
                w.destroy()
            self.wins = []
            self.active = False
            self.drawing = False

        def cancel(self) -> None:
            self.close_surfaces()
            self.points = []

        def finish_window_under(self, p: Tuple[float, float]) -> None:
            x, y = int(p[0]), int(p[1])
            monitors = hyprctl_json("monitors") or []
            ws = {m.get("activeWorkspace", {}).get("id") for m in monitors}
            best = None
            for w in hyprctl_json("clients") or []:
                if w.get("workspace", {}).get("id") not in ws or w.get("hidden"):
                    continue
                if (w.get("class") or "").startswith("infinibot-orb"):
                    continue
                at, size = w.get("at") or [0, 0], w.get("size") or [0, 0]
                if at[0] <= x < at[0] + size[0] and at[1] <= y < at[1] + size[1]:
                    # floating windows sit above tiled ones
                    if best is None or (w.get("floating") and not best.get("floating")):
                        best = w
            if not best:
                self.cancel()
                return
            at, size = best["at"], best["size"]
            poly = [(at[0], at[1]), (at[0] + size[0], at[1]), (at[0] + size[0], at[1] + size[1]), (at[0], at[1] + size[1])]
            self.finish(poly, source=f"window: {best.get('title') or best.get('class') or ''}"[:120])

        def finish(self, pts: List[Tuple[float, float]], source: str = "lasso") -> None:
            self.close_surfaces()
            # Let the compositor drop the dim layer before grim reads the frame.
            GLib.timeout_add(160, lambda: (self.capture(pts, source), False)[1])

        def capture(self, pts: List[Tuple[float, float]], source: str) -> None:
            bbox = polygon_bbox(pts)
            x, y, w, h = bbox
            try:
                out = subprocess.run(["grim", "-g", f"{x},{y} {w}x{h}", "-t", "png", "-"], capture_output=True, timeout=8, check=True)
                src = cairo.ImageSurface.create_from_png(io.BytesIO(out.stdout))
            except Exception as e:  # noqa: BLE001
                orb.show("lasso")
                orb.post({"type": "clip-error", "error": f"capture failed: {e}"})
                return
            sw, sh = src.get_width(), src.get_height()
            scale = sw / float(w)
            # Downscale so the longest side is ≤ 1600 px (enough for an agent to read).
            fit = min(1.0, 1600.0 / max(sw, sh))
            ow, oh = max(1, int(sw * fit)), max(1, int(sh * fit))
            dst = cairo.ImageSurface(cairo.FORMAT_ARGB32, ow, oh)
            ctx = cairo.Context(dst)
            ctx.scale(fit, fit)
            ctx.move_to((pts[0][0] - x) * scale, (pts[0][1] - y) * scale)
            for px, py in pts[1:]:
                ctx.line_to((px - x) * scale, (py - y) * scale)
            ctx.close_path()
            ctx.clip()
            ctx.set_source_surface(src, 0, 0)
            ctx.paint()
            hidden = private_rects(bbox, cfg)
            for rx, ry, rw, rh in hidden:
                ctx.rectangle((rx - x) * scale, (ry - y) * scale, rw * scale, rh * scale)
                ctx.set_source_rgba(0.04, 0.035, 0.03, 1)
                ctx.fill()
            buf = io.BytesIO()
            dst.write_to_png(buf)
            data = base64.b64encode(buf.getvalue()).decode("ascii")
            self.points = []
            full = None
            try:
                full = self.capture_full(pts, bbox)
            except Exception as e:  # noqa: BLE001 — the crop alone still works
                sys.stderr.write(f"[orb-shell] full-screen capture failed: {e}\n")
            orb.clip = {
                "dataUrl": f"data:image/png;base64,{data}",
                "width": ow,
                "height": oh,
                "bbox": {"x": x, "y": y, "width": w, "height": h},
                "source": source,
                "privateHidden": len(hidden),
                "capturedAt": int(time.time() * 1000),
                "full": full,
            }
            orb.show("lasso")
            # The selection stays outlined on screen while the user talks/types about it.
            glow.show(pts, avoid=orb.rect())

        def capture_full(self, pts: List[Tuple[float, float]], bbox: Tuple[int, int, int, int]) -> Optional[Dict[str, Any]]:
            """The whole screen(s) under the selection, the loop drawn on it as a
            highlight, private windows blacked out, ≤ 1920 px, in memory only."""
            box = monitors_union(bbox, hyprctl_json("monitors") or [])
            if box is None:
                return None
            ux, uy, uw, uh = box
            out = subprocess.run(["grim", "-g", f"{ux},{uy} {uw}x{uh}", "-t", "png", "-"], capture_output=True, timeout=10, check=True)
            src = cairo.ImageSurface.create_from_png(io.BytesIO(out.stdout))
            sw, sh = src.get_width(), src.get_height()
            k = sw / float(uw)  # image px per logical px
            fit = min(1.0, 1920.0 / max(sw, sh))
            ow, oh = max(1, int(sw * fit)), max(1, int(sh * fit))
            dst = cairo.ImageSurface(cairo.FORMAT_RGB24, ow, oh)
            ctx = cairo.Context(dst)
            ctx.scale(fit, fit)
            ctx.set_source_surface(src, 0, 0)
            ctx.paint()
            hidden = private_rects(box, cfg)
            for rx, ry, rw, rh in hidden:
                ctx.rectangle((rx - ux) * k, (ry - uy) * k, rw * k, rh * k)
                ctx.set_source_rgb(0.04, 0.035, 0.03)
                ctx.fill()
            # dim outside the loop a little, then the outline (theme colours)
            ctx.save()
            ctx.rectangle(0, 0, sw, sh)
            ctx.move_to((pts[0][0] - ux) * k, (pts[0][1] - uy) * k)
            for px, py in pts[1:]:
                ctx.line_to((px - ux) * k, (py - uy) * k)
            ctx.close_path()
            ctx.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
            ctx.set_source_rgba(0, 0, 0, 0.28)
            ctx.fill()
            ctx.restore()
            ctx.move_to((pts[0][0] - ux) * k, (pts[0][1] - uy) * k)
            for px, py in pts[1:]:
                ctx.line_to((px - ux) * k, (py - uy) * k)
            ctx.close_path()
            ctx.set_line_join(cairo.LINE_JOIN_ROUND)
            ctx.set_source_rgba(*glow.color_a, 0.35)
            ctx.set_line_width(10 * k)
            ctx.stroke_preserve()
            ctx.set_source_rgba(*glow.color_a, 1)
            ctx.set_line_width(3.2 * k)
            ctx.stroke()
            buf = io.BytesIO()
            dst.write_to_png(buf)
            mime, payload = "image/png", buf.getvalue()
            try:  # JPEG is far smaller for a full screen; PIL is optional.
                from PIL import Image

                jbuf = io.BytesIO()
                Image.open(io.BytesIO(payload)).convert("RGB").save(jbuf, "JPEG", quality=80, optimize=True)
                mime, payload = "image/jpeg", jbuf.getvalue()
            except Exception:  # noqa: BLE001
                pass
            bx, by, bw, bh = bbox
            s2 = k * fit
            return {
                "dataUrl": f"data:{mime};base64,{base64.b64encode(payload).decode('ascii')}",
                "width": ow,
                "height": oh,
                "region": {"x": int((bx - ux) * s2), "y": int((by - uy) * s2), "width": int(bw * s2), "height": int(bh * s2)},
                "privateHidden": len(hidden),
            }

        def draw(self, area, ctx, geo) -> bool:
            W, H = area.get_allocated_width(), area.get_allocated_height()
            ctx.set_operator(cairo.OPERATOR_SOURCE)
            ctx.set_source_rgba(0.02, 0.018, 0.015, 0.34)
            ctx.paint()
            ctx.set_operator(cairo.OPERATOR_OVER)
            pts = [(px - geo.x, py - geo.y) for px, py in self.points]
            if len(pts) > 1:
                ctx.move_to(*pts[0])
                for p in pts[1:]:
                    ctx.line_to(*p)
                if not self.drawing:
                    ctx.close_path()
                # Clear the dim inside the loop so the selection reads as "lit".
                ctx.save()
                ctx.set_operator(cairo.OPERATOR_SOURCE)
                ctx.set_source_rgba(*GOLD, 0.06)
                ctx.fill_preserve()
                ctx.restore()
                g = cairo.LinearGradient(0, 0, W, H)
                g.add_color_stop_rgba(0, *GOLD, 1)
                g.add_color_stop_rgba(0.5, *IVORY, 0.95)
                g.add_color_stop_rgba(1, *GOLD, 1)
                ctx.set_source(g)
                ctx.set_line_width(2.6)
                ctx.set_line_join(cairo.LINE_JOIN_ROUND)
                ctx.set_line_cap(cairo.LINE_CAP_ROUND)
                ctx.stroke()
            # hint pill, top centre of each monitor
            text = "Draw a loop around anything  ·  click a window to take all of it  ·  Esc to cancel"
            ctx.select_font_face("Inter", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            ctx.set_font_size(13)
            ext = ctx.text_extents(text)
            pw, ph = ext.width + 40, 36
            px, py = (W - pw) / 2, 22
            rounded(ctx, px, py, pw, ph, ph / 2)
            ctx.set_source_rgba(*INK, 0.88)
            ctx.fill_preserve()
            ctx.set_source_rgba(*GOLD, 0.9)
            ctx.set_line_width(1.2)
            ctx.stroke()
            ctx.set_source_rgba(*IVORY, 0.95)
            ctx.move_to(px + 20, py + ph / 2 + 4.5)
            ctx.show_text(text)
            return False

    lasso = Lasso()

    # ── the lasso glow: the selection stays outlined on screen ───────────

    class Glow:
        """Click-through outline of the last lasso (appearance-theme gradient)
        on every monitor it touches, with one clickable Dismiss pill. Cleared by
        Dismiss, the orb (Done / Discard / call ended), a new lasso, or 15 min."""

        TTL_MS = 15 * 60_000

        def __init__(self) -> None:
            self.wins: List[Gtk.Window] = []
            self.pts: List[Tuple[float, float]] = []
            self.color_a = GOLD
            self.color_b = IVORY
            self.t0 = 0.0
            self.serial = 0
            self.hover = False

        @property
        def active(self) -> bool:
            return bool(self.wins)

        def set_theme(self, a: Any, b: Any) -> None:
            self.color_a = parse_css_color(a, GOLD)
            self.color_b = parse_css_color(b, self.color_a)
            for w in self.wins:
                w.queue_draw()

        def show(self, pts: List[Tuple[float, float]], avoid: Optional[Tuple[int, int, int, int]] = None) -> None:
            self.clear()
            if len(pts) < 3:
                return
            self.pts = list(pts)
            self.t0 = time.time()
            self.serial += 1
            serial = self.serial
            bbox = polygon_bbox(self.pts)
            display = Gdk.Display.get_default()
            mons = [display.get_monitor(i).get_geometry() for i in range(display.get_n_monitors())]
            gpill = glow_pill_spot(bbox, [(g.x, g.y, g.width, g.height) for g in mons], avoid)
            pill_done = False
            for i in range(display.get_n_monitors()):
                mon = display.get_monitor(i)
                geo = mon.get_geometry()
                if rect_intersect(bbox, (geo.x, geo.y, geo.width, geo.height)) is None:
                    continue
                win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
                make_rgba(win)
                GtkLayerShell.init_for_window(win)
                GtkLayerShell.set_namespace(win, "infinibot-lasso-glow")
                # TOP: above every app window, below the orb (OVERLAY) so the
                # outline never draws across the orb's prompt.
                GtkLayerShell.set_layer(win, GtkLayerShell.Layer.TOP)
                GtkLayerShell.set_monitor(win, mon)
                for e in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
                    GtkLayerShell.set_anchor(win, e, True)
                GtkLayerShell.set_exclusive_zone(win, -1)
                GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.NONE)
                area = Gtk.DrawingArea()
                pill = None
                if not pill_done and gpill and rect_intersect(gpill, (geo.x, geo.y, geo.width, geo.height)) == gpill:
                    pill = (gpill[0] - geo.x, gpill[1] - geo.y, gpill[2], gpill[3])
                    pill_done = True
                    area.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.POINTER_MOTION_MASK | Gdk.EventMask.LEAVE_NOTIFY_MASK)
                    area.connect("button-press-event", self.on_press, pill)
                    area.connect("motion-notify-event", self.on_motion, pill)
                    area.connect("leave-notify-event", lambda *_: self._hover(False))
                area.connect("draw", self.draw, geo, pill)
                win.add(area)
                win.show_all()
                # Click-through everywhere except the Dismiss pill.
                region = cairo.Region(cairo.RectangleInt(*pill)) if pill else cairo.Region()
                win.input_shape_combine_region(region)
                self.wins.append(win)
            GLib.timeout_add(60, self.tick, serial)
            GLib.timeout_add(self.TTL_MS, lambda: (self.clear() if self.serial == serial else None, False)[1])

        def _hover(self, on: bool) -> bool:
            self.hover = on
            if self.win:
                self.win.queue_draw()
            return False

        def tick(self) -> bool:
            if not self.win:
                return False
            self.win.queue_draw()
            return True

        def stop(self) -> None:
            self.set(False)
            orb.post({"type": "share-stopped"})

        def draw(self, w, ctx) -> bool:
            W, H = w.get_allocated_width(), w.get_allocated_height()
            ctx.set_operator(cairo.OPERATOR_SOURCE)
            ctx.set_source_rgba(0, 0, 0, 0)
            ctx.paint()
            ctx.set_operator(cairo.OPERATOR_OVER)
            r = H / 2 - 1
            rounded(ctx, 1, 1, W - 2, H - 2, r)
            ctx.set_source_rgba(*INK, 0.86)
            ctx.fill_preserve()
            g = cairo.LinearGradient(0, 0, W, 0)
            g.add_color_stop_rgba(0, *GOLD, 0.95)
            g.add_color_stop_rgba(0.5, *IVORY, 0.85)
            g.add_color_stop_rgba(1, *GOLD, 0.95)
            ctx.set_source(g)
            ctx.set_line_width(1.4)
            ctx.stroke()
            # live dot (gentle pulse)
            pulse = 0.55 + 0.45 * abs(math.sin((time.time() - self.t0) * 2.2))
            ctx.arc(20, H / 2, 5, 0, 2 * math.pi)
            ctx.set_source_rgba(*GOLD, pulse)
            ctx.fill()
            secs = int(time.time() - self.t0)
            ctx.select_font_face("Inter", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            ctx.set_font_size(12.5)
            ctx.set_source_rgba(*IVORY, 0.96)
            ctx.move_to(34, H / 2 + 4.5)
            ctx.show_text(f"Screen shared with {self.label or 'agent'}  {secs // 60}:{secs % 60:02d}")
            # stop button
            bx = W - 70
            rounded(ctx, bx, 7, 60, H - 14, (H - 14) / 2)
            ctx.set_source_rgba(*GOLD, 1.0 if self.hover else 0.85)
            ctx.fill()
            ctx.set_source_rgba(*INK, 1)
            ctx.set_font_size(12)
            ctx.move_to(bx + 17, H / 2 + 4.5)
            ctx.show_text("Stop")
            return False

    share = SharePill()

    # ── the lasso ────────────────────────────────────────────────────────

    class Lasso:
        def __init__(self) -> None:
            self.wins: List[Tuple[Gtk.Window, Any]] = []
            self.points: List[Tuple[float, float]] = []
            self.drawing = False
            self.active = False

        def start(self) -> None:
            if self.active:
                return
            glow.clear()
            self.active = True
            self.points = []
            display = Gdk.Display.get_default()
            for i in range(display.get_n_monitors()):
                mon = display.get_monitor(i)
                geo = mon.get_geometry()
                win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
                make_rgba(win)
                GtkLayerShell.init_for_window(win)
                GtkLayerShell.set_namespace(win, "infinibot-lasso")
                GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
                GtkLayerShell.set_monitor(win, mon)
                for e in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
                    GtkLayerShell.set_anchor(win, e, True)
                GtkLayerShell.set_exclusive_zone(win, -1)
                GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.EXCLUSIVE)
                area = Gtk.DrawingArea()
                area.add_events(
                    Gdk.EventMask.BUTTON_PRESS_MASK
                    | Gdk.EventMask.BUTTON_RELEASE_MASK
                    | Gdk.EventMask.POINTER_MOTION_MASK
                )
                area.connect("draw", self.draw, geo)
                area.connect("button-press-event", self.on_press, geo)
                area.connect("motion-notify-event", self.on_motion, geo)
                area.connect("button-release-event", self.on_release, geo)
                win.connect("key-press-event", self.on_key)
                win.add(area)
                win.show_all()
                cursor = Gdk.Cursor.new_from_name(display, "crosshair")
                if win.get_window() is not None and cursor is not None:
                    win.get_window().set_cursor(cursor)
                self.wins.append((win, area))
            GLib.timeout_add(60_000, self.timeout)

        def timeout(self) -> bool:
            if self.active and not self.drawing:
                self.cancel()
            return False

        def redraw(self) -> None:
            for _w, a in self.wins:
                a.queue_draw()

        def on_key(self, _w, ev) -> bool:
            if ev.keyval == Gdk.KEY_Escape:
                self.cancel()
                return True
            return False

        def on_press(self, _a, ev, geo) -> bool:
            if ev.button == 3:
                self.cancel()
                return True
            if ev.button != 1:
                return False
            self.drawing = True
            self.points = [(geo.x + ev.x, geo.y + ev.y)]
            self.redraw()
            return True

        def on_motion(self, _a, ev, geo) -> bool:
            if not self.drawing:
                return False
            p = (geo.x + ev.x, geo.y + ev.y)
            last = self.points[-1]
            if (p[0] - last[0]) ** 2 + (p[1] - last[1]) ** 2 >= 9:
                self.points.append(p)
                self.redraw()
            return True

        def on_release(self, _a, ev, geo) -> bool:
            if not self.drawing:
                return False
            self.drawing = False
            pts = self.points
            if len(pts) < 6 or polygon_area(pts) < 400:
                # A click or a tiny squiggle: treat a click as "whole window under the cursor".
                self.finish_window_under(pts[0] if pts else (geo.x + ev.x, geo.y + ev.y))
                return True
            self.finish(pts)
            return True

        def close_surfaces(self) -> None:
            for w, _a in self.wins:
                w.destroy()
            self.wins = []
            self.active = False
            self.drawing = False

        def cancel(self) -> None:
            self.close_surfaces()
            self.points = []

        def finish_window_under(self, p: Tuple[float, float]) -> None:
            x, y = int(p[0]), int(p[1])
            monitors = hyprctl_json("monitors") or []
            ws = {m.get("activeWorkspace", {}).get("id") for m in monitors}
            best = None
            for w in hyprctl_json("clients") or []:
                if w.get("workspace", {}).get("id") not in ws or w.get("hidden"):
                    continue
                if (w.get("class") or "").startswith("infinibot-orb"):
                    continue
                at, size = w.get("at") or [0, 0], w.get("size") or [0, 0]
                if at[0] <= x < at[0] + size[0] and at[1] <= y < at[1] + size[1]:
                    # floating windows sit above tiled ones
                    if best is None or (w.get("floating") and not best.get("floating")):
                        best = w
            if not best:
                self.cancel()
                return
            at, size = best["at"], best["size"]
            poly = [(at[0], at[1]), (at[0] + size[0], at[1]), (at[0] + size[0], at[1] + size[1]), (at[0], at[1] + size[1])]
            self.finish(poly, source=f"window: {best.get('title') or best.get('class') or ''}"[:120])

        def finish(self, pts: List[Tuple[float, float]], source: str = "lasso") -> None:
            self.close_surfaces()
            # Let the compositor drop the dim layer before grim reads the frame.
            GLib.timeout_add(160, lambda: (self.capture(pts, source), False)[1])

        def capture(self, pts: List[Tuple[float, float]], source: str) -> None:
            bbox = polygon_bbox(pts)
            x, y, w, h = bbox
            try:
                out = subprocess.run(["grim", "-g", f"{x},{y} {w}x{h}", "-t", "png", "-"], capture_output=True, timeout=8, check=True)
                src = cairo.ImageSurface.create_from_png(io.BytesIO(out.stdout))
            except Exception as e:  # noqa: BLE001
                orb.show("lasso")
                orb.post({"type": "clip-error", "error": f"capture failed: {e}"})
                return
            sw, sh = src.get_width(), src.get_height()
            scale = sw / float(w)
            # Downscale so the longest side is ≤ 1600 px (enough for an agent to read).
            fit = min(1.0, 1600.0 / max(sw, sh))
            ow, oh = max(1, int(sw * fit)), max(1, int(sh * fit))
            dst = cairo.ImageSurface(cairo.FORMAT_ARGB32, ow, oh)
            ctx = cairo.Context(dst)
            ctx.scale(fit, fit)
            ctx.move_to((pts[0][0] - x) * scale, (pts[0][1] - y) * scale)
            for px, py in pts[1:]:
                ctx.line_to((px - x) * scale, (py - y) * scale)
            ctx.close_path()
            ctx.clip()
            ctx.set_source_surface(src, 0, 0)
            ctx.paint()
            hidden = private_rects(bbox, cfg)
            for rx, ry, rw, rh in hidden:
                ctx.rectangle((rx - x) * scale, (ry - y) * scale, rw * scale, rh * scale)
                ctx.set_source_rgba(0.04, 0.035, 0.03, 1)
                ctx.fill()
            buf = io.BytesIO()
            dst.write_to_png(buf)
            data = base64.b64encode(buf.getvalue()).decode("ascii")
            self.points = []
            full = None
            try:
                full = self.capture_full(pts, bbox)
            except Exception as e:  # noqa: BLE001 — the crop alone still works
                sys.stderr.write(f"[orb-shell] full-screen capture failed: {e}\n")
            orb.clip = {
                "dataUrl": f"data:image/png;base64,{data}",
                "width": ow,
                "height": oh,
                "bbox": {"x": x, "y": y, "width": w, "height": h},
                "source": source,
                "privateHidden": len(hidden),
                "capturedAt": int(time.time() * 1000),
                "full": full,
            }
            orb.show("lasso")
            # The selection stays outlined on screen while the user talks/types about it.
            glow.show(pts, avoid=orb.rect())

        def capture_full(self, pts: List[Tuple[float, float]], bbox: Tuple[int, int, int, int]) -> Optional[Dict[str, Any]]:
            """The whole screen(s) under the selection, the loop drawn on it as a
            highlight, private windows blacked out, ≤ 1920 px, in memory only."""
            box = monitors_union(bbox, hyprctl_json("monitors") or [])
            if box is None:
                return None
            ux, uy, uw, uh = box
            out = subprocess.run(["grim", "-g", f"{ux},{uy} {uw}x{uh}", "-t", "png", "-"], capture_output=True, timeout=10, check=True)
            src = cairo.ImageSurface.create_from_png(io.BytesIO(out.stdout))
            sw, sh = src.get_width(), src.get_height()
            k = sw / float(uw)  # image px per logical px
            fit = min(1.0, 1920.0 / max(sw, sh))
            ow, oh = max(1, int(sw * fit)), max(1, int(sh * fit))
            dst = cairo.ImageSurface(cairo.FORMAT_RGB24, ow, oh)
            ctx = cairo.Context(dst)
            ctx.scale(fit, fit)
            ctx.set_source_surface(src, 0, 0)
            ctx.paint()
            hidden = private_rects(box, cfg)
            for rx, ry, rw, rh in hidden:
                ctx.rectangle((rx - ux) * k, (ry - uy) * k, rw * k, rh * k)
                ctx.set_source_rgb(0.04, 0.035, 0.03)
                ctx.fill()
            # dim outside the loop a little, then the outline (theme colours)
            ctx.save()
            ctx.rectangle(0, 0, sw, sh)
            ctx.move_to((pts[0][0] - ux) * k, (pts[0][1] - uy) * k)
            for px, py in pts[1:]:
                ctx.line_to((px - ux) * k, (py - uy) * k)
            ctx.close_path()
            ctx.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
            ctx.set_source_rgba(0, 0, 0, 0.28)
            ctx.fill()
            ctx.restore()
            ctx.move_to((pts[0][0] - ux) * k, (pts[0][1] - uy) * k)
            for px, py in pts[1:]:
                ctx.line_to((px - ux) * k, (py - uy) * k)
            ctx.close_path()
            ctx.set_line_join(cairo.LINE_JOIN_ROUND)
            ctx.set_source_rgba(*glow.color_a, 0.35)
            ctx.set_line_width(10 * k)
            ctx.stroke_preserve()
            ctx.set_source_rgba(*glow.color_a, 1)
            ctx.set_line_width(3.2 * k)
            ctx.stroke()
            buf = io.BytesIO()
            dst.write_to_png(buf)
            mime, payload = "image/png", buf.getvalue()
            try:  # JPEG is far smaller for a full screen; PIL is optional.
                from PIL import Image

                jbuf = io.BytesIO()
                Image.open(io.BytesIO(payload)).convert("RGB").save(jbuf, "JPEG", quality=80, optimize=True)
                mime, payload = "image/jpeg", jbuf.getvalue()
            except Exception:  # noqa: BLE001
                pass
            bx, by, bw, bh = bbox
            s2 = k * fit
            return {
                "dataUrl": f"data:{mime};base64,{base64.b64encode(payload).decode('ascii')}",
                "width": ow,
                "height": oh,
                "region": {"x": int((bx - ux) * s2), "y": int((by - uy) * s2), "width": int(bw * s2), "height": int(bh * s2)},
                "privateHidden": len(hidden),
            }

        def draw(self, area, ctx, geo) -> bool:
            W, H = area.get_allocated_width(), area.get_allocated_height()
            ctx.set_operator(cairo.OPERATOR_SOURCE)
            ctx.set_source_rgba(0.02, 0.018, 0.015, 0.34)
            ctx.paint()
            ctx.set_operator(cairo.OPERATOR_OVER)
            pts = [(px - geo.x, py - geo.y) for px, py in self.points]
            if len(pts) > 1:
                ctx.move_to(*pts[0])
                for p in pts[1:]:
                    ctx.line_to(*p)
                if not self.drawing:
                    ctx.close_path()
                # Clear the dim inside the loop so the selection reads as "lit".
                ctx.save()
                ctx.set_operator(cairo.OPERATOR_SOURCE)
                ctx.set_source_rgba(*GOLD, 0.06)
                ctx.fill_preserve()
                ctx.restore()
                g = cairo.LinearGradient(0, 0, W, H)
                g.add_color_stop_rgba(0, *GOLD, 1)
                g.add_color_stop_rgba(0.5, *IVORY, 0.95)
                g.add_color_stop_rgba(1, *GOLD, 1)
                ctx.set_source(g)
                ctx.set_line_width(2.6)
                ctx.set_line_join(cairo.LINE_JOIN_ROUND)
                ctx.set_line_cap(cairo.LINE_CAP_ROUND)
                ctx.stroke()
            # hint pill, top centre of each monitor
            text = "Draw a loop around anything  ·  click a window to take all of it  ·  Esc to cancel"
            ctx.select_font_face("Inter", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            ctx.set_font_size(13)
            ext = ctx.text_extents(text)
            pw, ph = ext.width + 40, 36
            px, py = (W - pw) / 2, 22
            rounded(ctx, px, py, pw, ph, ph / 2)
            ctx.set_source_rgba(*INK, 0.88)
            ctx.fill_preserve()
            ctx.set_source_rgba(*GOLD, 0.9)
            ctx.set_line_width(1.2)
            ctx.stroke()
            ctx.set_source_rgba(*IVORY, 0.95)
            ctx.move_to(px + 20, py + ph / 2 + 4.5)
            ctx.show_text(text)
            return False

    lasso = Lasso()

    # ── the lasso glow: the selection stays outlined on screen ───────────

    class Glow:
        """Click-through outline of the last lasso (appearance-theme gradient)
        on every monitor it touches, with one clickable Dismiss pill. Cleared by
        Dismiss, the orb (Done / Discard / call ended), a new lasso, or 15 min."""

        TTL_MS = 15 * 60_000

        def __init__(self) -> None:
            self.wins: List[Gtk.Window] = []
            self.pts: List[Tuple[float, float]] = []
            self.color_a = GOLD
            self.color_b = IVORY
            self.t0 = 0.0
            self.serial = 0
            self.hover = False

        @property
        def active(self) -> bool:
            return bool(self.wins)

        def set_theme(self, a: Any, b: Any) -> None:
            self.color_a = parse_css_color(a, GOLD)
            self.color_b = parse_css_color(b, self.color_a)
            for w in self.wins:
                w.queue_draw()

        def show(self, pts: List[Tuple[float, float]], avoid: Optional[Tuple[int, int, int, int]] = None) -> None:
            self.clear()
            if len(pts) < 3:
                return
            self.pts = list(pts)
            self.t0 = time.time()
            self.serial += 1
            serial = self.serial
            bbox = polygon_bbox(self.pts)
            display = Gdk.Display.get_default()
            mons = [display.get_monitor(i).get_geometry() for i in range(display.get_n_monitors())]
            gpill = glow_pill_spot(bbox, [(g.x, g.y, g.width, g.height) for g in mons], avoid)
            pill_done = False
            for i in range(display.get_n_monitors()):
                mon = display.get_monitor(i)
                geo = mon.get_geometry()
                if rect_intersect(bbox, (geo.x, geo.y, geo.width, geo.height)) is None:
                    continue
                win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
                make_rgba(win)
                GtkLayerShell.init_for_window(win)
                GtkLayerShell.set_namespace(win, "infinibot-lasso-glow")
                # TOP: above every app window, below the orb (OVERLAY) so the
                # outline never draws across the orb's prompt.
                GtkLayerShell.set_layer(win, GtkLayerShell.Layer.TOP)
                GtkLayerShell.set_monitor(win, mon)
                for e in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
                    GtkLayerShell.set_anchor(win, e, True)
                GtkLayerShell.set_exclusive_zone(win, -1)
                GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.NONE)
                area = Gtk.DrawingArea()
                pill = None
                if not pill_done and gpill and rect_intersect(gpill, (geo.x, geo.y, geo.width, geo.height)) == gpill:
                    pill = (gpill[0] - geo.x, gpill[1] - geo.y, gpill[2], gpill[3])
                    pill_done = True
                    area.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.POINTER_MOTION_MASK | Gdk.EventMask.LEAVE_NOTIFY_MASK)
                    area.connect("button-press-event", self.on_press, pill)
                    area.connect("motion-notify-event", self.on_motion, pill)
                    area.connect("leave-notify-event", lambda *_: self._hover(False))
                area.connect("draw", self.draw, geo, pill)
                win.add(area)
                win.show_all()
                # Click-through everywhere except the Dismiss pill.
                region = cairo.Region(cairo.RectangleInt(*pill)) if pill else cairo.Region()
                win.input_shape_combine_region(region)
                self.wins.append(win)
            GLib.timeout_add(60, self.tick, serial)
            GLib.timeout_add(self.TTL_MS, lambda: (self.clear() if self.serial == serial else None, False)[1])

        def pill_rect(self, bbox, geo) -> Tuple[int, int, int, int]:
            # Centred under the selection (the orb usually sits above/near the
            # cursor, so the top corner would hide behind it); above if no room.
            pw, ph = 150, 32
            x = bbox[0] + bbox[2] / 2 - geo.x - pw / 2
            y = bbox[1] + bbox[3] - geo.y + 14
            if y + ph > geo.height - 8:
                y = bbox[1] - geo.y - ph - 14
            x = max(8, min(geo.width - pw - 8, x))
            y = max(8, min(geo.height - ph - 8, y))
            return (int(x), int(y), pw, ph)

        def _hover(self, on: bool) -> bool:
            if self.hover != on:
                self.hover = on
                for w in self.wins:
                    w.queue_draw()
            return False

        def on_motion(self, _a, ev, pill) -> bool:
            x, y, w, h = pill
            self._hover(x <= ev.x <= x + w and y <= ev.y <= y + h)
            return False

        def on_press(self, _a, ev, pill) -> bool:
            x, y, w, h = pill
            if x <= ev.x <= x + w and y <= ev.y <= y + h:
                self.clear()
                orb.post({"type": "glow-dismissed"})
                return True
            return False

        def tick(self, serial: int) -> bool:
            if serial != self.serial or not self.wins:
                return False
            for w in self.wins:
                w.queue_draw()
            return True

        def clear(self) -> None:
            for w in self.wins:
                w.destroy()
            self.wins = []
            self.pts = []
            self.hover = False

        def draw(self, area, ctx, geo, pill) -> bool:
            W, H = area.get_allocated_width(), area.get_allocated_height()
            ctx.set_operator(cairo.OPERATOR_SOURCE)
            ctx.set_source_rgba(0, 0, 0, 0)
            ctx.paint()
            ctx.set_operator(cairo.OPERATOR_OVER)
            pts = [(px - geo.x, py - geo.y) for px, py in self.pts]
            if len(pts) < 3:
                return False
            t = time.time() - self.t0
            pulse = 0.5 + 0.5 * math.sin(t * 2.4)

            def path():
                ctx.move_to(*pts[0])
                for p in pts[1:]:
                    ctx.line_to(*p)
                ctx.close_path()

            ctx.set_line_join(cairo.LINE_JOIN_ROUND)
            ctx.set_line_cap(cairo.LINE_CAP_ROUND)
            # soft outer glow (3 widening passes)
            for width, alpha in ((22, 0.07), (13, 0.13), (7, 0.22)):
                path()
                ctx.set_source_rgba(*self.color_a, alpha * (0.7 + 0.6 * pulse))
                ctx.set_line_width(width)
                ctx.stroke()
            # crisp gradient line, the light travelling around it
            bx, by, bw, bh = polygon_bbox(pts)
            ang = t * 0.9
            cx, cy = bx + bw / 2, by + bh / 2
            r = max(bw, bh) / 2 + 1
            g = cairo.LinearGradient(cx - r * math.cos(ang), cy - r * math.sin(ang), cx + r * math.cos(ang), cy + r * math.sin(ang))
            g.add_color_stop_rgba(0, *self.color_a, 1)
            g.add_color_stop_rgba(0.5, *self.color_b, 0.95)
            g.add_color_stop_rgba(1, *self.color_a, 1)
            path()
            ctx.set_source(g)
            ctx.set_line_width(2.8)
            ctx.stroke()
            if pill:
                x, y, w, h = pill
                rounded(ctx, x, y, w, h, h / 2)
                ctx.set_source_rgba(*INK, 0.9)
                ctx.fill_preserve()
                ctx.set_source_rgba(*self.color_a, 1.0 if self.hover else 0.75)
                ctx.set_line_width(1.3)
                ctx.stroke()
                ctx.select_font_face("Inter", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
                ctx.set_font_size(12)
                # ✕ glyph drawn as lines (no font dependency)
                ix, iy = x + 16, y + h / 2
                ctx.set_source_rgba(*self.color_a, 1)
                ctx.set_line_width(1.8)
                ctx.move_to(ix - 4, iy - 4)
                ctx.line_to(ix + 4, iy + 4)
                ctx.move_to(ix + 4, iy - 4)
                ctx.line_to(ix - 4, iy + 4)
                ctx.stroke()
                ctx.set_source_rgba(*IVORY, 0.96)
                ctx.move_to(x + 30, y + h / 2 + 4.3)
                ctx.show_text("Dismiss outline")
            return False

    glow = Glow()

    def rounded(ctx, x, y, w, h, r) -> None:
        r = min(r, w / 2, h / 2)
        ctx.new_sub_path()
        ctx.arc(x + w - r, y + r, r, -math.pi / 2, 0)
        ctx.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
        ctx.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
        ctx.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
        ctx.close_path()

    # ── socket server ────────────────────────────────────────────────────

    def dispatch(msg: Dict[str, Any]) -> Dict[str, Any]:
        op = msg.get("op")
        if op == "ping":
            return {"ok": True, "pid": os.getpid()}
        if op == "status":
            clip = orb.clip or {}
            return {
                "ok": True,
                "visible": orb.visible,
                "mode": orb.mode,
                "share": share.active,
                "lasso": lasso.active,
                "glow": glow.active,
                # Metadata only (never the image): lets tests see a finished lasso.
                "clip": {"width": clip.get("width"), "height": clip.get("height"), "bbox": clip.get("bbox"), "source": clip.get("source")} if clip else None,
            }
        if op == "toggle":
            orb.toggle()
        elif op == "show":
            orb.show(str(msg.get("mode") or "orb"))
        elif op == "hide":
            orb.hide()
        elif op == "lasso":
            orb.hide()
            GLib.timeout_add(120, lambda: (lasso.start(), False)[1])
        elif op == "select":
            # Programmatic selection (agents / tests): the same capture → mask →
            # hand-off path as a drawn lasso. points = [[x, y], …] in global px.
            pts = [(float(p[0]), float(p[1])) for p in (msg.get("points") or []) if isinstance(p, (list, tuple)) and len(p) >= 2]
            if len(pts) < 3:
                return {"ok": False, "error": "select needs ≥ 3 points"}
            orb.hide()
            lasso.finish(pts, source=str(msg.get("source") or "lasso"))
        elif op == "glow-off":
            glow.clear()
        elif op == "share-on":
            share.set(True, str(msg.get("label") or ""))
        elif op == "share-off":
            share.set(False)
        elif op == "event":
            # Gateway → page passthrough (data cards, highlights, call state).
            orb.post({"type": "event", "event": msg.get("event"), "payload": msg.get("payload")})
            if msg.get("show"):
                orb.show(str(msg.get("mode") or orb.mode))
        elif op == "eval" and cfg.get("testEval"):
            # Test harness only ("testEval": true in a test config; the gateway never
            # writes it): run JS in the orb page, read the result with "eval-result".
            return test_eval(str(msg.get("js") or ""))
        elif op == "eval-result" and cfg.get("testEval"):
            return {"ok": True, "result": eval_results.get(int(msg.get("id") or 0))}
        elif op == "act":
            # desktopOrb.action from the gateway (same shape as the page's "act").
            return orb.on_act(msg)
        elif op == "dock-state":
            return {"ok": True, **orb.dock_state()}
        elif op == "cards":
            cards.push(msg.get("payload") or {})
        elif op == "cards-clear":
            cards.hide()
        elif op == "start":
            pass
        elif op == "shutdown":
            GLib.idle_add(Gtk.main_quit)
        else:
            return {"ok": False, "error": f"unknown op {op}"}
        return {"ok": True, "op": op}

    eval_results: Dict[int, Any] = {}

    def test_eval(js: str) -> Dict[str, Any]:
        if orb.view is None:
            return {"ok": False, "error": "orb page not built"}
        n = len(eval_results) + 1
        eval_results[n] = {"pending": True}
        body = f"try {{ return JSON.stringify({{ ok: true, value: await (async () => {{ {js} }})() }}); }} catch (e) {{ return JSON.stringify({{ ok: false, error: String(e) }}); }}"

        def done(view, res, _data=None):
            try:
                v = view.call_async_javascript_function_finish(res)
                eval_results[n] = json.loads(v.to_string())
            except Exception as e:  # noqa: BLE001
                eval_results[n] = {"ok": False, "error": str(e)}

        # Awaits the returned promise (WebKitGTK ≥ 2.40).
        orb.view.call_async_javascript_function(body, -1, None, None, None, None, done, None)
        return {"ok": True, "id": n}

    def run_on_main(msg: Dict[str, Any]) -> Dict[str, Any]:
        box: Dict[str, Any] = {}
        done = threading.Event()

        def job():
            try:
                box["r"] = dispatch(msg)
            except Exception as e:  # noqa: BLE001
                box["r"] = {"ok": False, "error": str(e)}
            done.set()
            return False

        GLib.idle_add(job)
        done.wait(5)
        return box.get("r") or {"ok": False, "error": "timeout"}

    def serve() -> None:
        try:
            os.unlink(sock_path)
        except FileNotFoundError:
            pass
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(sock_path)
        os.chmod(sock_path, 0o600)
        srv.listen(8)
        sys.stderr.write(f"orb-shell: listening on {sock_path}\n")
        sys.stderr.flush()
        while True:
            conn, _ = srv.accept()
            threading.Thread(target=client_loop, args=(conn,), daemon=True).start()

    def client_loop(conn: socket.socket) -> None:
        buf = b""
        with conn:
            while True:
                chunk = conn.recv(65536)
                if not chunk:
                    return
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except Exception:  # noqa: BLE001
                        conn.sendall(b'{"ok":false,"error":"bad json"}\n')
                        continue
                    conn.sendall((json.dumps(run_on_main(msg)) + "\n").encode("utf-8"))

    threading.Thread(target=serve, daemon=True).start()
    try:
        Gtk.main()
    finally:
        try:
            os.unlink(sock_path)
        except OSError:
            pass
    return 0


def main(argv: List[str]) -> int:
    config_path = None
    args = list(argv)
    if "--config" in args:
        i = args.index("--config")
        config_path = args[i + 1] if i + 1 < len(args) else None
        del args[i : i + 2]
    cmd = args[0] if args else "toggle"
    if cmd == "capture":
        mon = args[1] if len(args) > 1 else None
        print(json.dumps(capture_screen(load_config(config_path), mon)))
        return 0
    if cmd == "daemon":
        return daemon_main(config_path)
    return client_main(config_path, cmd)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
