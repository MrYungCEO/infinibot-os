import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The orb's state classes ("live", "speaking", …) sit on several elements at
// once (.core.live, .call-orb.live, .chip.live). A bare rule for one of them
// leaks layout into all of them: a bare `.live { width: 100%; display: flex }`
// stretched the 96px core into a 420px ellipse and pushed the logo off-centre.
const STATE_CLASSES = ["live", "speaking", "listening", "thinking", "intr", "on"];

describe("orb styles", () => {
  const src = readFileSync(new URL("./orb-app.ts", import.meta.url), "utf8");
  const styles = src.slice(src.indexOf("static styles = css`"));
  it.each(STATE_CLASSES)("never styles the shared state class .%s on its own", (cls) => {
    const bare = new RegExp(String.raw`(^|[\s,}])\.${cls}(?![\w-])(?=[\s,{.:])`, "m");
    const lines = styles.split("\n").filter((l) => bare.test(l) && !/^\s*\/[/*]/.test(l));
    expect(lines).toEqual([]);
  });
});
