import { describe, expect, it } from "vitest";
import { classicAgencyLayout } from "./default-layout";
import { registerBuiltinFurniture } from "./furniture/index";
import { buildOffice } from "./scene-builder";
import { clampPitch, findClearSpot, isTypingTarget, keyName, PITCH_LIMIT, slideMove, WalkInput } from "./walk-input";

const key = (code: string, extra: Partial<KeyboardEvent> & { path?: unknown[] } = {}) => {
  const { path, ...rest } = extra;
  const k = code.startsWith("Key") ? code.slice(3).toLowerCase() : code === "Space" ? " " : code.replace(/Left$|Right$/, "");
  return { key: k, code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...rest, composedPath: () => (path ?? [{ tagName: "CANVAS" }]) as EventTarget[] };
};
const el = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) => ({ tagName, isContentEditable, getAttribute: (k: string) => attrs[k] ?? null });

describe("walk input: enter / exit / pointer lock", () => {
  it("is inert until walk mode is entered", () => {
    const w = new WalkInput();
    expect(w.keyDown(key("KeyW"))).toEqual({ handled: false, action: "none" });
    expect(w.keys.size).toBe(0);
  });

  it("enter starts free, engages look when the lock lands, Esc exits", () => {
    const w = new WalkInput();
    w.enter();
    expect(w.phase).toBe("free");
    expect(w.lockChanged(true, true)).toBe("none");
    expect(w.phase).toBe("look");
    expect(w.keyDown(key("Escape")).action).toBe("exit");
    expect(w.exit()).toBe(true); // was locked → caller releases the lock
    expect(w.phase).toBe("off");
    // our own release must not be read as a user Esc
    expect(w.lockChanged(false, true)).toBe("none");
  });

  it("an unlock we did not ask for = browser ate Esc → exit; on window blur → just free", () => {
    const w = new WalkInput();
    w.enter();
    w.lockChanged(true, true);
    expect(w.lockChanged(false, true)).toBe("exit");
    w.enter();
    w.lockChanged(true, true);
    expect(w.lockChanged(false, false)).toBe("none");
    expect(w.phase).toBe("free");
  });
});

describe("walk input: Ctrl frees / re-captures the mouse", () => {
  it("Ctrl while looking frees (and keys still move), Ctrl again re-captures", () => {
    const w = new WalkInput();
    w.enter();
    w.lockChanged(true, true);
    expect(w.keyDown(key("ControlLeft"))).toEqual({ handled: true, action: "free" });
    expect(w.phase).toBe("free");
    expect(w.lockChanged(false, true)).toBe("none"); // expected unlock — stay in walk
    expect(w.phase).toBe("free");
    w.keyDown(key("KeyW"));
    expect(w.intent().forward).toBe(1);
    expect(w.keyDown(key("ControlRight"))).toEqual({ handled: true, action: "capture" });
    w.lockChanged(true, true);
    expect(w.phase).toBe("look");
  });

  it("held Ctrl auto-repeat does not toggle back and forth", () => {
    const w = new WalkInput();
    w.enter();
    w.lockChanged(true, true);
    w.keyDown(key("ControlLeft"));
    expect(w.keyDown(key("ControlLeft", { repeat: true, ctrlKey: true })).action).toBe("none");
    expect(w.phase).toBe("free");
  });

  it("free() for popovers releases only when locked", () => {
    const w = new WalkInput();
    w.enter();
    expect(w.free()).toBe(false);
    w.lockChanged(true, true);
    expect(w.free()).toBe(true);
    expect(w.lockChanged(false, true)).toBe("none");
  });

  it("mouse look only while locked; pitch clamped; first-event spikes dropped", () => {
    const w = new WalkInput();
    w.enter();
    expect(w.look(0, 0, 100, 0)).toEqual({ yaw: 0, pitch: 0 });
    w.lockChanged(true, true);
    const a = w.look(0, 0, 100, 0);
    expect(a.yaw).toBeLessThan(0);
    expect(w.look(0, 0, 0, -100000 / 1000).pitch).toBeGreaterThan(0);
    expect(w.look(0, 0, 4000, 0)).toEqual({ yaw: 0, pitch: 0 });
    let p = 0;
    for (let i = 0; i < 100; i++) p = w.look(0, p, 0, -200).pitch;
    expect(p).toBeCloseTo(PITCH_LIMIT);
    expect(clampPitch(-9)).toBe(-PITCH_LIMIT);
  });
});

describe("walk input: key routing", () => {
  it("uses physical keys (code) so AZERTY etc. still walk with WASD positions", () => {
    expect(keyName({ key: "z", code: "KeyW" })).toBe("w");
    expect(keyName({ key: " ", code: "Space" })).toBe("space");
    expect(keyName({ key: "Shift", code: "ShiftLeft" })).toBe("shift");
    expect(keyName({ key: "ArrowUp", code: "ArrowUp" })).toBe("arrowup");
  });

  it("WASD + arrows move, Shift runs, Space/E interact, other plain keys swallowed", () => {
    const w = new WalkInput();
    w.enter();
    for (const c of ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowLeft", "ShiftLeft"]) expect(w.keyDown(key(c)).handled).toBe(true);
    expect(w.keys.has("shift")).toBe(true);
    expect(w.intent().run).toBe(true);
    expect(w.keyDown(key("Space")).action).toBe("interact");
    expect(w.keyDown(key("KeyE")).action).toBe("interact");
    expect(w.keyDown(key("KeyE", { repeat: true })).action).toBe("none");
    // app hotkeys like "/" or "k" must not fire during Walk
    expect(w.keyDown({ ...key("Slash"), key: "/" }).handled).toBe(true);
    // but Tab, F-keys and browser shortcuts pass through
    expect(w.keyDown({ ...key("Tab"), key: "Tab" }).handled).toBe(false);
    expect(w.keyDown({ ...key("F5"), key: "F5" }).handled).toBe(false);
    expect(w.keyDown(key("KeyC", { ctrlKey: true })).handled).toBe(false);
    expect(w.keyDown(key("KeyR", { metaKey: true })).handled).toBe(false);
  });

  it("ignores keys typed into inputs / textareas / contenteditable, even inside shadow DOM", () => {
    const w = new WalkInput();
    w.enter();
    const shadowInput = [el("INPUT"), { nodeName: "#document-fragment" }, el("OFFICE-3D-VIEW"), el("BODY")];
    expect(w.keyDown(key("KeyW", { path: shadowInput }))).toEqual({ handled: false, action: "none" });
    expect(w.keyDown(key("KeyE", { path: [el("TEXTAREA")] })).handled).toBe(false);
    expect(w.keyDown(key("Escape", { path: [el("DIV", {}, true)] })).handled).toBe(false);
    expect(w.keyDown(key("KeyD", { path: [el("SPAN"), el("DIV", { contenteditable: "plaintext-only" })] })).handled).toBe(false);
    expect(w.keys.size).toBe(0);
    // buttons / checkboxes are not typing targets
    expect(isTypingTarget({ composedPath: () => [el("BUTTON")] as unknown as EventTarget[] })).toBe(false);
    expect(isTypingTarget({ composedPath: () => [el("INPUT", { type: "checkbox" })] as unknown as EventTarget[] })).toBe(false);
  });

  it("keyup releases; blur releases everything (no stuck keys)", () => {
    const w = new WalkInput();
    w.enter();
    w.keyDown(key("KeyW"));
    w.keyDown(key("KeyD"));
    expect(w.keyUp(key("KeyW"))).toBe(true);
    expect([...w.keys]).toEqual(["d"]);
    w.releaseAll();
    expect(w.keys.size).toBe(0);
    expect(w.intent()).toEqual({ forward: 0, strafe: 0, run: false });
  });

  it("diagonal + touch joystick intent is normalised", () => {
    const w = new WalkInput();
    w.enter();
    w.keyDown(key("KeyW"));
    w.keyDown(key("KeyD"));
    const i = w.intent();
    expect(Math.hypot(i.forward, i.strafe)).toBeCloseTo(1);
    w.releaseAll();
    expect(w.intent({ x: 0, y: -1 }).forward).toBe(1); // joystick pushed up = forward
  });
});

describe("walk collision", () => {
  // wall: everything with x >= 1 is solid
  const wall = (x: number) => x >= 1;
  it("slides along a wall instead of sticking", () => {
    const [x, z] = slideMove(0.9, 0, 0.2, 0.2, (x) => wall(x));
    expect(x).toBe(0.9);
    expect(z).toBeCloseTo(0.2);
  });
  it("moves freely when nothing is in the way, stops head-on", () => {
    expect(slideMove(0, 0, 0.1, 0, (x) => wall(x))).toEqual([0.1, 0]);
    expect(slideMove(0.95, 0, 0.1, 0, (x) => wall(x))).toEqual([0.95, 0]);
  });
  it("lets a walker that starts inside a footprint step out (never permanently stuck)", () => {
    const box = (x: number, z: number) => Math.abs(x) < 0.5 && Math.abs(z) < 0.5;
    expect(slideMove(0, 0, 0.1, 0, box)).toEqual([0.1, 0]);
  });
  it("findClearSpot moves a spawn out of furniture to the nearest free point", () => {
    const box = (x: number, z: number) => Math.abs(x) < 0.6 && Math.abs(z) < 0.6;
    const s = findClearSpot(0, 0, box)!;
    expect(box(s[0], s[1])).toBe(false);
    expect(Math.hypot(s[0], s[1])).toBeLessThan(1);
    expect(findClearSpot(3, 3, box)).toEqual([3, 3]);
  });
});

describe("walk spawn + doors on the real office layout", () => {
  registerBuiltinFurniture();
  const built = buildOffice(classicAgencyLayout());
  const nav = built.nav;
  const probe = (x: number, z: number) => [[0, 0], [0.18, 0], [-0.18, 0], [0, 0.18], [0, -0.18]].some(([dx, dz]) => !nav.walkable(x + dx!, z + dz!));

  it("every door opening is walkable straight through (no plant / desk sealing a room)", () => {
    let doors = 0;
    for (const w of built.walls)
      for (const d of w.doors) {
        doors++;
        const mid = (d.from + d.to) / 2;
        for (let t = -0.6; t <= 0.6; t += 0.1) {
          const [x, z] = w.axis === "x" ? [mid, w.at + t] : [w.at + t, mid];
          expect(probe(x, z), `door ${w.roomId} ${w.axis}@${w.at} t=${t.toFixed(1)}`).toBe(false);
        }
      }
    expect(doors).toBeGreaterThan(3);
  });

  it("the street-entrance spawn resolves to a walkable spot", () => {
    const ent = built.walls.find((w) => w.doors.some((d) => d.entrance))!;
    const d = ent.doors.find((x) => x.entrance)!;
    const mid = (d.from + d.to) / 2;
    const out = ent.outward!;
    const [x, z] = ent.axis === "x" ? [mid, ent.at - out.z * 1.6] : [ent.at - out.x * 1.6, mid];
    const s = findClearSpot(x, z, probe)!;
    expect(s).not.toBeNull();
    expect(probe(s[0], s[1])).toBe(false);
  });
});
