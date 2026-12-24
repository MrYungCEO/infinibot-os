#!/usr/bin/env python3
"""Resident AT-SPI perception + action helper for the InfiniBot desktop operator.

JSON lines on stdin/stdout. One request per line: {"id": n, "op": "...", ...}.
One reply per request: {"id": n, "ok": true, ...} or {"id": n, "ok": false, "error": "..."}.

Ops
  ping                                     → {pid}
  apps                                     → {apps:[{pid, name, windows:[{wid, name, role, active}]}]}
  snapshot {pid?, app?, title?, maxNodes?, all?}
                                           → {window:{wid,name,pid,app}, rev, elements:[...], truncated, ms, cached}
           element: {id, role, name, x, y, w, h, st:"fsec…", value?}
           x/y are WINDOW-relative (Wayland has no global coordinates); the
           caller adds the compositor's window origin.
  act {el, action, text?}                  action: click | focus | set_text | insert_text | select | toggle | expand
  wait_change {wid?, sinceRev, timeoutMs}  → {rev, changed} (cheap verify: AT-SPI events, no screenshot)
  rev {wid?}                               → {rev}

Ids are stable per helper process (object path → "e<n>"), so a plan can name
ids from one snapshot and act on them after the tree changed.

Cache: one entry per top-level window, invalidated by AT-SPI events
(children-changed, state-changed, name/value changes, window activate).
A snapshot with no event since the last one is served from cache (~0 ms).

All AT-SPI calls run on the GLib main loop thread; stdin is read on a worker
thread and handed over with GLib.idle_add.
"""
import json
import os
import sys
import threading
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402

INTERACTIVE = {
    "push button", "toggle button", "check box", "radio button", "menu item", "check menu item",
    "radio menu item", "menu", "link", "entry", "password text", "text", "combo box", "list item",
    "page tab", "tree item", "slider", "spin button", "switch", "button", "search box", "table cell",
    "icon", "tool bar", "menu bar", "tab", "editbar", "document web", "heading", "dialog",
    "alert", "file chooser", "toggle", "row",
}
CONTEXT = {"label", "static", "heading", "alert", "notification", "status bar"}
MAX_NODES_DEFAULT = 220
MAX_DEPTH = 40

S = Atspi.StateType


def _p(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


class Helper:
    def __init__(self):
        self.ids = {}  # object path → short id
        self.objs = {}  # short id → Accessible
        self.next_id = 1
        self.rev = {}  # wid → int
        self.global_rev = 0
        self.cache = {}  # wid → (rev, payload)
        self.waiters = []  # (wid, since, deadline, reqid)
        self.win_of_path = {}
        self._listen()

    # ── events → revisions ────────────────────────────────────────────────
    def _listen(self):
        self.listener = Atspi.EventListener.new(self._on_event)
        for ev in (
            "object:children-changed",
            "object:state-changed:showing",
            "object:state-changed:visible",
            "object:state-changed:checked",
            "object:state-changed:selected",
            "object:state-changed:expanded",
            "object:state-changed:focused",
            "object:state-changed:sensitive",
            "object:property-change:accessible-name",
            "object:text-changed",
            "object:value-changed",
            "window:activate",
            "window:create",
            "window:destroy",
        ):
            try:
                self.listener.register(ev)
            except Exception:
                pass

    def _on_event(self, ev):
        self.global_rev += 1
        wid = None
        try:
            src = ev.source
            p = getattr(src, "path", None)
            wid = self.win_of_path.get(p)
            if wid is None:
                top = self._toplevel(src)
                wid = self._wid(top) if top is not None else None
        except Exception:
            wid = None
        if wid is not None:
            self.rev[wid] = self.rev.get(wid, 0) + 1
            self.cache.pop(wid, None)
        else:
            # Unknown window: drop every cache (rare; cheap to rebuild).
            for k in list(self.rev):
                self.rev[k] += 1
            self.cache.clear()
        self._wake()

    def _wake(self):
        now = time.time()
        keep = []
        for wid, since, deadline, reqid in self.waiters:
            cur = self.rev.get(wid, 0) if wid else self.global_rev
            if cur > since:
                _p({"id": reqid, "ok": True, "rev": cur, "changed": True})
            elif now >= deadline:
                _p({"id": reqid, "ok": True, "rev": cur, "changed": False})
            else:
                keep.append((wid, since, deadline, reqid))
        self.waiters = keep

    def _tick(self):
        if self.waiters:
            self._wake()
        return True

    # ── identity ──────────────────────────────────────────────────────────
    def _id(self, acc):
        p = getattr(acc, "path", None) or str(id(acc))
        key = f"{self._pid(acc)}:{p}"
        sid = self.ids.get(key)
        if sid is None:
            sid = f"e{self.next_id}"
            self.next_id += 1
            self.ids[key] = sid
        self.objs[sid] = acc
        return sid

    def _pid(self, acc):
        try:
            return acc.get_process_id()
        except Exception:
            return 0

    def _wid(self, win):
        return self._id(win)

    def _toplevel(self, acc):
        cur = acc
        for _ in range(60):
            try:
                parent = cur.get_parent()
            except Exception:
                return None
            if parent is None:
                return None
            try:
                if parent.get_role() == Atspi.Role.APPLICATION:
                    return cur
            except Exception:
                return None
            cur = parent
        return None

    # ── ops ───────────────────────────────────────────────────────────────
    def apps(self, _req):
        d = Atspi.get_desktop(0)
        out = []
        for i in range(d.get_child_count()):
            a = d.get_child_at_index(i)
            if a is None:
                continue
            wins = []
            try:
                for j in range(a.get_child_count()):
                    w = a.get_child_at_index(j)
                    if w is None:
                        continue
                    st = w.get_state_set()
                    wins.append({
                        "wid": self._wid(w),
                        "name": w.get_name() or "",
                        "role": w.get_role_name(),
                        "active": st.contains(S.ACTIVE),
                        "showing": st.contains(S.SHOWING),
                    })
            except Exception:
                pass
            out.append({"pid": self._pid(a), "name": a.get_name() or "", "windows": wins})
        return {"apps": out}

    def _pick_window(self, req):
        pid = req.get("pid")
        app = (req.get("app") or "").lower()
        title = (req.get("title") or "").lower()
        wid = req.get("wid")
        if wid and wid in self.objs:
            return self.objs[wid]
        d = Atspi.get_desktop(0)
        best = None
        best_score = -1
        for i in range(d.get_child_count()):
            a = d.get_child_at_index(i)
            if a is None:
                continue
            apid = self._pid(a)
            aname = (a.get_name() or "").lower()
            if pid and apid != pid:
                continue
            if app and app not in aname:
                continue
            for j in range(a.get_child_count()):
                w = a.get_child_at_index(j)
                if w is None:
                    continue
                try:
                    st = w.get_state_set()
                    name = (w.get_name() or "").lower()
                except Exception:
                    continue
                if title and title not in name:
                    continue
                score = (4 if st.contains(S.ACTIVE) else 0) + (2 if st.contains(S.SHOWING) else 0) + (1 if w.get_role() in (Atspi.Role.DIALOG, Atspi.Role.FILE_CHOOSER, Atspi.Role.ALERT) else 0)
                if score > best_score:
                    best, best_score = w, score
        return best

    def snapshot(self, req):
        t0 = time.time()
        win = self._pick_window(req)
        if win is None:
            return {"window": None, "elements": [], "rev": 0, "truncated": False}
        wid = self._wid(win)
        rev = self.rev.get(wid, 0)
        max_nodes = int(req.get("maxNodes") or MAX_NODES_DEFAULT)
        hit = self.cache.get(wid)
        if hit and hit[0] == rev and hit[1].get("maxNodes") == max_nodes and not req.get("fresh"):
            out = dict(hit[1])
            out["cached"] = True
            out["ms"] = round((time.time() - t0) * 1000, 1)
            return out
        els = []
        truncated = False
        include_all = bool(req.get("all"))

        def walk(n, depth):
            nonlocal truncated
            if depth > MAX_DEPTH or truncated:
                return
            try:
                st = n.get_state_set()
                if not st.contains(S.SHOWING) and depth > 1:
                    return
                role = n.get_role_name()
                name = n.get_name() or ""
                self.win_of_path[getattr(n, "path", None)] = wid
                interesting = include_all or role in INTERACTIVE or (role in CONTEXT and name)
                if interesting and depth > 0:
                    try:
                        e = n.get_extents(Atspi.CoordType.WINDOW)
                        box = (e.x, e.y, e.width, e.height)
                    except Exception:
                        box = (0, 0, 0, 0)
                    if box[2] > 0 and box[3] > 0:
                        flags = ""
                        if st.contains(S.FOCUSED): flags += "f"
                        if not st.contains(S.SENSITIVE): flags += "d"
                        if st.contains(S.EDITABLE): flags += "e"
                        if st.contains(S.CHECKED) or st.contains(S.PRESSED): flags += "c"
                        if st.contains(S.SELECTED): flags += "s"
                        if st.contains(S.EXPANDED): flags += "x"
                        el = {"id": self._id(n), "role": role, "name": name[:80], "x": box[0], "y": box[1], "w": box[2], "h": box[3], "st": flags}
                        if role in ("entry", "text", "password text", "search box", "combo box", "spin button") and role != "password text":
                            try:
                                ti = n.get_text_iface() if hasattr(n, "get_text_iface") else n
                                cnt = Atspi.Text.get_character_count(n)
                                if cnt:
                                    el["value"] = Atspi.Text.get_text(n, 0, min(cnt, 120))
                            except Exception:
                                pass
                        if role == "password text":
                            el["secret"] = True
                        els.append(el)
                        if len(els) >= max_nodes:
                            truncated = True
                            return
                for i in range(n.get_child_count()):
                    c = n.get_child_at_index(i)
                    if c is not None:
                        walk(c, depth + 1)
            except Exception:
                return

        walk(win, 0)
        app = win.get_application()
        try:
            fe = win.get_extents(Atspi.CoordType.WINDOW)
            fbox = [fe.x, fe.y, fe.width, fe.height]
        except Exception:
            fbox = None
        payload = {
            "window": {"wid": wid, "name": win.get_name() or "", "pid": self._pid(win), "app": (app.get_name() if app else "") or "", "role": win.get_role_name(), "frame": fbox},
            "rev": rev,
            "elements": els,
            "truncated": truncated,
            "maxNodes": max_nodes,
        }
        self.cache[wid] = (rev, payload)
        out = dict(payload)
        out["cached"] = False
        out["ms"] = round((time.time() - t0) * 1000, 1)
        return out

    def _actions(self, acc):
        names = []
        try:
            n = Atspi.Action.get_n_actions(acc)
            for i in range(n):
                names.append((Atspi.Action.get_action_name(acc, i) or "").lower())
        except Exception:
            pass
        return names

    def act(self, req):
        sid = req.get("el")
        acc = self.objs.get(sid)
        if acc is None:
            raise ValueError(f"unknown element id {sid}")
        action = (req.get("action") or "click").lower()
        role = acc.get_role_name()
        if action in ("set_text", "insert_text"):
            if role == "password text":
                raise PermissionError("refusing to type into a password field")
            text = str(req.get("text") or "")
            try:
                Atspi.Component.grab_focus(acc)
            except Exception:
                pass
            if action == "set_text":
                ok = Atspi.EditableText.set_text_contents(acc, text)
            else:
                pos = Atspi.Text.get_caret_offset(acc)
                ok = Atspi.EditableText.insert_text(acc, max(pos, 0), text, len(text.encode("utf-8")))
            return {"done": bool(ok), "via": "editable-text"}
        if action == "focus":
            return {"done": bool(Atspi.Component.grab_focus(acc)), "via": "grab-focus"}
        if action == "select":
            parent = acc.get_parent()
            try:
                idx = acc.get_index_in_parent()
                ok = Atspi.Selection.select_child(parent, idx)
                if ok:
                    return {"done": True, "via": "selection"}
            except Exception:
                pass
        names = self._actions(acc)
        want = {
            "click": ("click", "press", "activate", "jump", "open", "toggle"),
            "select": ("select", "click", "activate", "press"),
            "toggle": ("toggle", "click", "press", "activate"),
            "expand": ("expand or contract", "expand", "open", "click", "press", "activate"),
        }.get(action, ("click", "press", "activate"))
        for w in want:
            for i, n in enumerate(names):
                if n == w or (n.startswith(w) and "." not in n):
                    ok = Atspi.Action.do_action(acc, i)
                    return {"done": bool(ok), "via": f"action:{n}"}
        # Text areas / entries: a "click" means "put the caret here".
        if role in ("text", "entry", "terminal", "document text", "paragraph", "search box", "spin button"):
            return {"done": bool(Atspi.Component.grab_focus(acc)), "via": "grab-focus"}
        benign = [i for i, n in enumerate(names) if n in ("default", "invoke", "showmenu", "show menu")]
        if benign:
            ok = Atspi.Action.do_action(acc, benign[0])
            return {"done": bool(ok), "via": f"action:{names[benign[0]]}"}
        raise RuntimeError("element has no AT-SPI click action; use a pointer click at its bounds")

    def handle(self, req):
        op = req.get("op")
        rid = req.get("id")
        try:
            if op == "ping":
                res = {"pid": os.getpid()}
            elif op == "apps":
                res = self.apps(req)
            elif op == "snapshot":
                res = self.snapshot(req)
            elif op == "act":
                res = self.act(req)
                # An act always means the tree will change: invalidate now.
            elif op == "rev":
                wid = req.get("wid")
                res = {"rev": self.rev.get(wid, 0) if wid else self.global_rev}
            elif op == "wait_change":
                wid = req.get("wid")
                since = int(req.get("sinceRev") or 0)
                cur = self.rev.get(wid, 0) if wid else self.global_rev
                if cur > since:
                    res = {"rev": cur, "changed": True}
                else:
                    self.waiters.append((wid, since, time.time() + float(req.get("timeoutMs") or 400) / 1000.0, rid))
                    return False
            else:
                raise ValueError(f"unknown op {op}")
            out = {"id": rid, "ok": True}
            out.update(res)
            _p(out)
        except Exception as e:  # noqa: BLE001
            _p({"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"})
        return False


def main():
    helper = Helper()
    loop = GLib.MainLoop()
    GLib.timeout_add(25, helper._tick)

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception:
                continue
            GLib.idle_add(helper.handle, req)
        GLib.idle_add(loop.quit)

    threading.Thread(target=reader, daemon=True).start()
    _p({"id": 0, "ok": True, "ready": True, "pid": os.getpid()})
    loop.run()


if __name__ == "__main__":
    main()
