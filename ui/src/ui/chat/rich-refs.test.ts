import { describe, expect, it } from "vitest";

import {
  chatFileUrl,
  extractRichRefs,
  findLocalPaths,
  kindForName,
  maskCode,
  parseChoicesBody,
  pathFromChatFileUrl,
  prepareChatMarkdown,
  stripRichDirectives,
  trimUrl,
} from "./rich-refs";

const paths = (text: string) => extractRichRefs(text).media.map((m) => m.path ?? m.url);
const kinds = (text: string) => extractRichRefs(text).media.map((m) => m.kind);

describe("local path detection", () => {
  it("finds bare absolute, ~/ and file:// paths", () => {
    const t = "Saved /home/u/.infinibot/media/cat.png and ~/clips/intro.mp4 plus file:///tmp/infinibot-x/report.pdf";
    expect(paths(t)).toEqual(["/home/u/.infinibot/media/cat.png", "~/clips/intro.mp4", "/tmp/infinibot-x/report.pdf"]);
    expect(kinds(t)).toEqual(["image", "video", "pdf"]);
  });

  it("strips trailing punctuation", () => {
    expect(paths("Done: /tmp/infinibot/a.png.")).toEqual(["/tmp/infinibot/a.png"]);
    expect(paths("(see /tmp/infinibot/a.png), ok")).toEqual(["/tmp/infinibot/a.png"]);
    expect(paths("Is it /tmp/infinibot/a.png?")).toEqual(["/tmp/infinibot/a.png"]);
    expect(paths("files: /a/b/x.mp4; /a/b/y.mp3!")).toEqual(["/a/b/x.mp4", "/a/b/y.mp3"]);
  });

  it("handles paths with spaces (quoted, backticked, MEDIA:, markdown <>) and flags bare spaced ones", () => {
    expect(paths('Open "/home/u/My Photos/beach day.jpg" now')).toEqual(["/home/u/My Photos/beach day.jpg"]);
    expect(paths("Saved to `/home/u/My Photos/beach day.jpg`")).toEqual(["/home/u/My Photos/beach day.jpg"]);
    expect(paths("MEDIA: /home/u/My Videos/final cut.mp4")).toEqual(["/home/u/My Videos/final cut.mp4"]);
    expect(paths("![shot](</home/u/My Photos/a b.png>)")).toEqual(["/home/u/My Photos/a b.png"]);
    const bare = extractRichRefs("Wrote /home/u/My Photos/beach day.jpg for you").media;
    expect(bare.map((m) => m.path)).toEqual(["/home/u/My Photos/beach day.jpg"]);
    expect(bare[0]!.tentative).toBe(true);
  });

  it("never crosses into a second path", () => {
    expect(paths("compare /a/one.png /b/two.png")).toEqual(["/a/one.png", "/b/two.png"]);
    expect(paths("dirs /usr and /home/u/x.png")).toEqual(["/home/u/x.png"]);
  });

  it("does NOT mine fenced code blocks", () => {
    const t = "Here:\n```bash\nffmpeg -i /tmp/in.mp4 /tmp/out.png\n```\nand nothing else";
    expect(paths(t)).toEqual([]);
    const tilde = "~~~\n/home/u/x.pdf\n~~~";
    expect(paths(tilde)).toEqual([]);
  });

  it("does not rewrite inline code in markdown (but still offers the media)", () => {
    const md = prepareChatMarkdown("Saved `/tmp/infinibot/a.png` and /tmp/infinibot/b.png");
    expect(md).toContain("`/tmp/infinibot/a.png`");
    expect(md).toContain(`[/tmp/infinibot/b.png](<${chatFileUrl("/tmp/infinibot/b.png")}>)`);
    expect(paths("Saved `/tmp/infinibot/a.png`")).toEqual(["/tmp/infinibot/a.png"]);
  });

  it("leaves fenced code untouched in markdown", () => {
    const src = "```\ncat /etc/hosts.txt\n```";
    expect(prepareChatMarkdown(src)).toBe(src);
  });

  it("ignores URL paths, directories and non-file tokens", () => {
    expect(paths("see example.com/img/cat.png")).toEqual([]);
    expect(paths("the folder /home/u/project is ready")).toEqual([]);
    expect(paths("ratio 1/2.5 and and/or")).toEqual([]);
    expect(paths("https://cdn.x.com/a/b.html is a page")).toEqual([]);
  });

  it("dedupes repeated references", () => {
    expect(paths("/a/x.png again /a/x.png and MEDIA: /a/x.png")).toEqual(["/a/x.png"]);
  });

  it("detects path:line code refs for linking", () => {
    const hits = findLocalPaths(maskCode("bug at /repo/src/app.ts:42 here"), { anyExt: true });
    expect(hits[0]).toMatchObject({ path: "/repo/src/app.ts", line: 42 });
    const md = prepareChatMarkdown("bug at /repo/src/app.ts:42:7 here");
    expect(md).toContain("&line=42");
    expect(pathFromChatFileUrl(chatFileUrl("/repo/src/app.ts") + "&line=42")).toEqual({ path: "/repo/src/app.ts", line: 42 });
  });

  it("rewrites markdown image targets with local paths to the gateway route", () => {
    const md = prepareChatMarkdown("![chart](/home/u/.infinibot/media/c.png)");
    expect(md).toBe(`![chart](<${chatFileUrl("/home/u/.infinibot/media/c.png")}>)`);
    expect(prepareChatMarkdown("![x](https://a.com/c.png)")).toBe("![x](https://a.com/c.png)");
  });

  it("classifies extensions", () => {
    expect(kindForName("a.JPG")).toBe("image");
    expect(kindForName("a.webm")).toBe("video");
    expect(kindForName("a.flac")).toBe("audio");
    expect(kindForName("index.html")).toBe("html");
    expect(kindForName("data.csv")).toBe("file");
    expect(kindForName("noext")).toBeNull();
  });
});

describe("MEDIA: lines", () => {
  it("are removed from the text and shown as media", () => {
    const t = "Here is the render.\nMEDIA: /tmp/infinibot/out.mp4\nMEDIA: https://cdn.x.com/pic.webp";
    expect(stripRichDirectives(t).trim()).toBe("Here is the render.");
    expect(extractRichRefs(t).media.map((m) => [m.kind, m.url.startsWith("https") ? m.url : m.path])).toEqual([
      ["video", "/tmp/infinibot/out.mp4"],
      ["image", "https://cdn.x.com/pic.webp"],
    ]);
  });
  it("in a code block are kept as text", () => {
    const t = "```\nMEDIA: /tmp/x.png\n```";
    expect(stripRichDirectives(t)).toBe(t);
    expect(paths(t)).toEqual([]);
  });
});

describe("links", () => {
  it("picks standalone URLs (own line, bullet, <>, [url](url), label: url)", () => {
    const t = [
      "Two sources:",
      "https://example.com/a",
      "- <https://news.site/b>.",
      "Docs: https://docs.x.dev/c",
      "inline https://inline.com/x is not standalone",
      "```",
      "https://code.example/z",
      "```",
    ].join("\n");
    expect(extractRichRefs(t).links).toEqual(["https://example.com/a", "https://news.site/b", "https://docs.x.dev/c"]);
  });
  it("media URLs are media, not cards", () => {
    const r = extractRichRefs("https://cdn.x.com/v.mp4");
    expect(r.links).toEqual([]);
    expect(r.media[0]!.kind).toBe("video");
  });
  it("trims trailing punctuation and unbalanced parens", () => {
    expect(trimUrl("https://a.com/x).")).toBe("https://a.com/x");
    expect(trimUrl("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
  });
  it("collects footnote sources as numbered chips", () => {
    const t = "Claim[^1] and more[^2].\n\n[^1]: Reuters report https://reuters.com/x\n[^2]: https://bbc.co.uk/y";
    expect(extractRichRefs(t).sources).toEqual([
      { n: 1, label: "Reuters report", url: "https://reuters.com/x" },
      { n: 2, label: "2", url: "https://bbc.co.uk/y" },
    ]);
  });
});

describe("choices", () => {
  it("parses a ```choices block (line format) and strips it", () => {
    const t = "Pick a target.\n\n```choices\n? Where should I deploy?\n- Staging\n- **Production**\n```";
    const r = extractRichRefs(t);
    expect(r.choices).toEqual({ prompt: "Where should I deploy?", type: "single", options: ["Staging", "Production"], placeholder: null, source: "block" });
    expect(stripRichDirectives(t).trim()).toBe("Pick a target.");
  });
  it("supports multi / confirm / text and JSON", () => {
    expect(parseChoicesBody("type: multi\n- A\n- B\n- C")).toMatchObject({ type: "multi", options: ["A", "B", "C"] });
    expect(parseChoicesBody("type: confirm\nShip it?")).toMatchObject({ type: "confirm", options: ["Yes", "No"], prompt: "Ship it?" });
    expect(parseChoicesBody("type: text\nplaceholder: Your name\n? What should I call you?")).toMatchObject({ type: "text", placeholder: "Your name", prompt: "What should I call you?" });
    expect(parseChoicesBody('{"question":"Color?","multi":true,"options":["Red",{"label":"Blue"}]}')).toMatchObject({ type: "multi", options: ["Red", "Blue"], prompt: "Color?" });
  });
  it("treats bare lines as options", () => {
    expect(parseChoicesBody("Yes, go\nNot yet")).toMatchObject({ options: ["Yes, go", "Not yet"] });
  });
  it("rejects empty blocks", () => {
    expect(parseChoicesBody("")).toBeNull();
    expect(parseChoicesBody("type: single")).toBeNull();
  });
  it("offers trailing numbered options after a question", () => {
    const t = "Which plan do you want?\n\n1. Starter\n2. **Pro** — best value\n3. Team";
    expect(extractRichRefs(t).choices).toMatchObject({ source: "list", options: ["Starter", "Pro", "Team"] });
  });
  it("ignores numbered lists that are not answers to a question", () => {
    expect(extractRichRefs("Steps:\n1. Install\n2. Run").choices).toBeNull();
    expect(extractRichRefs("Which?\n1. a\n2. b\n\nThen more prose.").choices).toBeNull();
  });
  it("a ```choices block inside a bigger code fence is ignored", () => {
    expect(extractRichRefs("````md\n```choices\n- A\n- B\n```\n````").choices).toBeNull();
  });
});
