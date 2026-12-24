import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  _clearUnfurlCache,
  chatFileContentType,
  extractReaderBlocks,
  guardedFetch,
  handleChatFileRequest,
  handleChatUnfurlRequest,
  isFrameable,
  parseHtmlMeta,
  parseRange,
  parseUnfurlUrl,
  resolveChatFilePath,
  unfurlUrl,
  type ChatFileRoots,
} from "./chat-rich-http.js";
import { classifyHttpRoute } from "./http-auth.js";

let base: string;
let root: string;
let outside: string;
let tmpBase: string;
let roots: ChatFileRoots;

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chatrich-test-")));
  root = path.join(base, "state");
  outside = path.join(base, "outside");
  tmpBase = path.join(base, "tmp");
  for (const d of [
    root,
    outside,
    tmpBase,
    path.join(root, "media"),
    path.join(root, "credentials"),
    path.join(root, "My Photos"),
    path.join(tmpBase, "infinibot-run"),
    path.join(tmpBase, "other"),
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(root, "media", "cat.png"), Buffer.from("PNGDATA0123456789"));
  fs.writeFileSync(path.join(root, "media", "page.html"), "<h1>hi</h1>");
  fs.writeFileSync(path.join(root, "My Photos", "beach day.jpg"), "JPG");
  fs.writeFileSync(path.join(root, "credentials", "telegram.json"), "{}");
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  fs.writeFileSync(path.join(root, "auth-profiles.json"), "{}");
  fs.writeFileSync(path.join(root, "infinibot.json"), "{}");
  fs.writeFileSync(path.join(outside, "secret.txt"), "nope");
  fs.writeFileSync(path.join(tmpBase, "infinibot-run", "clip.mp4"), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(tmpBase, "other", "x.png"), "x");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "media", "link.txt"));
  fs.symlinkSync(outside, path.join(root, "linked-dir"));
  roots = { dirs: [root], tmpDirs: [tmpBase] };
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe("resolveChatFilePath — allowlist + traversal", () => {
  it("serves a file inside an allowed root", () => {
    const r = resolveChatFilePath(path.join(root, "media", "cat.png"), roots);
    expect(r).toMatchObject({ ok: true, path: path.join(root, "media", "cat.png") });
  });

  it("handles spaces, file:// URLs and ~/ paths", () => {
    expect(resolveChatFilePath(path.join(root, "My Photos", "beach day.jpg"), roots).ok).toBe(true);
    const fileUrl = `file://${encodeURI(path.join(root, "My Photos", "beach day.jpg"))}`;
    expect(resolveChatFilePath(fileUrl, roots).ok).toBe(true);
    // ~ expands against the given home
    expect(resolveChatFilePath("~/media/cat.png", roots, root).ok).toBe(true);
  });

  it.each([
    ["dot-dot escape", () => path.join(root, "media") + "/../../outside/secret.txt"],
    ["dot-dot that normalises back inside", () => path.join(root, "media") + "/../media/cat.png"],
    ["encoded-looking but literal ..", () => `${root}/media/..%2f..%2foutside/secret.txt`],
    ["outside any root", () => path.join(outside, "secret.txt")],
    ["/etc/passwd", () => "/etc/passwd"],
    ["relative path", () => "media/cat.png"],
    ["NUL byte", () => `${root}/media/cat.png\0.txt`],
    ["symlinked file escaping the root", () => path.join(root, "media", "link.txt")],
    ["symlinked dir escaping the root", () => path.join(root, "linked-dir", "secret.txt")],
    ["tmp dir not named infinibot*", () => path.join(tmpBase, "other", "x.png")],
    ["tmp dir itself", () => tmpBase],
  ])("rejects %s", (_label, make) => {
    const r = resolveChatFilePath(make(), roots);
    expect(r.ok).toBe(false);
    if (!r.ok) expect([400, 403, 404]).toContain(r.status);
  });

  it("never treats a traversal as found (403 not 404 for ..)", () => {
    const r = resolveChatFilePath(`${root}/../outside/secret.txt`, roots);
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it.each([".env", "auth-profiles.json", "infinibot.json", "credentials/telegram.json"])(
    "refuses sensitive file %s inside an allowed root",
    (rel) => {
      expect(resolveChatFilePath(path.join(root, rel), roots)).toMatchObject({
        ok: false,
        status: 403,
      });
    },
  );

  it("refuses private state + key stores inside a state-dir root, still serves its media", () => {
    const state = path.join(base, "state");
    const files = [
      "auth.json",
      "android-ops-secrets.json",
      "ebook-render.token",
      "users/fah/devices/paired.json",
      "users/fah/notes.txt",
      "devices/paired.json",
      "federation/hub-keypair.json",
      "browser/chrome/user-data/Default/Cookies",
      "agents/cmo/agent/models.json",
      "agents/cmo/agent/notes.txt",
      "plugin-data/robovoice/secrets.json",
      "memory/main.sqlite",
      "media/out.png",
      "agents/cmo/workspace/out.png",
    ];
    for (const rel of files) {
      fs.mkdirSync(path.dirname(path.join(state, rel)), { recursive: true });
      fs.writeFileSync(path.join(state, rel), "x");
    }
    const r = { dirs: [state], tmpDirs: [], stateDirs: [state] };
    for (const rel of files.slice(0, -2)) {
      expect(resolveChatFilePath(path.join(state, rel), r), rel).toMatchObject({
        ok: false,
        status: 403,
      });
    }
    expect(resolveChatFilePath(path.join(state, "media/out.png"), r).ok).toBe(true);
    expect(resolveChatFilePath(path.join(state, "agents/cmo/workspace/out.png"), r).ok).toBe(true);
    // Same folder names outside the state dir (a project's users/ dir) are fine.
    fs.mkdirSync(path.join(state, "proj", "users"), { recursive: true });
    fs.writeFileSync(path.join(state, "proj", "users", "avatar.png"), "x");
    expect(resolveChatFilePath(path.join(state, "proj/users/avatar.png"), r).ok).toBe(true);
  });

  it("allows /tmp/infinibot* children", () => {
    expect(resolveChatFilePath(path.join(tmpBase, "infinibot-run", "clip.mp4"), roots).ok).toBe(
      true,
    );
  });

  it("rejects directories and missing files", () => {
    expect(resolveChatFilePath(path.join(root, "media"), roots)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(resolveChatFilePath(path.join(root, "media", "nope.png"), roots)).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});

describe("Range + content types", () => {
  it("parses byte ranges", () => {
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=0-500", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=200-300", 100)).toBe("invalid");
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
  });
  it("maps media types", () => {
    expect(chatFileContentType("/a/b.mp4")).toBe("video/mp4");
    expect(chatFileContentType("/a/b.PDF")).toBe("application/pdf");
    expect(chatFileContentType("/a/b.ts")).toMatch(/^text\/plain/);
    expect(chatFileContentType("/a/b.bin")).toBe("application/octet-stream");
  });
});

type MockRes = ServerResponse & {
  body: Buffer;
  headers: Record<string, string>;
  done: Promise<void>;
};
function mockRes(): MockRes {
  const chunks: Buffer[] = [];
  let resolve!: () => void;
  const done = new Promise<void>((r) => (resolve = r));
  const headers: Record<string, string> = {};
  const w = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  }) as unknown as MockRes;
  Object.assign(w, {
    statusCode: 200,
    headersSent: false,
    headers,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
    },
    getHeader(k: string) {
      return headers[k.toLowerCase()];
    },
    done,
  });
  const origEnd = w.end.bind(w);
  (w as unknown as { end: (...a: unknown[]) => unknown }).end = (...args: unknown[]) => {
    const r = origEnd(...(args as []));
    return r;
  };
  w.on("finish", () => {
    w.body = Buffer.concat(chunks);
    resolve();
  });
  return w;
}
function mockReq(
  url: string,
  headers: Record<string, string> = {},
  method = "GET",
): IncomingMessage {
  return { url, method, headers } as unknown as IncomingMessage;
}

describe("handleChatFileRequest", () => {
  const q = (p: string) => `/api/chat/file?path=${encodeURIComponent(p)}`;

  it("ignores other routes", () => {
    expect(handleChatFileRequest(mockReq("/api/other"), mockRes(), { roots })).toBe(false);
  });

  it("serves a png with nosniff + correct type", async () => {
    const res = mockRes();
    expect(
      handleChatFileRequest(mockReq(q(path.join(root, "media", "cat.png"))), res, { roots }),
    ).toBe(true);
    await res.done;
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.body.toString()).toBe("PNGDATA0123456789");
  });

  it("supports Range requests for video", async () => {
    const res = mockRes();
    handleChatFileRequest(
      mockReq(q(path.join(tmpBase, "infinibot-run", "clip.mp4")), { range: "bytes=100-199" }),
      res,
      { roots },
    );
    await res.done;
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 100-199/1000");
    expect(res.headers["content-length"]).toBe("100");
    expect(res.body.length).toBe(100);
  });

  it("416 on an unsatisfiable range", async () => {
    const res = mockRes();
    handleChatFileRequest(
      mockReq(q(path.join(tmpBase, "infinibot-run", "clip.mp4")), { range: "bytes=5000-" }),
      res,
      { roots },
    );
    await res.done;
    expect(res.statusCode).toBe(416);
  });

  it("sandboxes HTML so it cannot script the gateway origin", async () => {
    const res = mockRes();
    handleChatFileRequest(mockReq(q(path.join(root, "media", "page.html"))), res, { roots });
    await res.done;
    expect(res.headers["content-security-policy"]).toMatch(/^sandbox /);
    expect(res.headers["content-security-policy"]).not.toMatch(/allow-same-origin/);
  });

  it("403s traversal and out-of-root paths, never leaking bytes", async () => {
    for (const p of [
      `${root}/media/../../outside/secret.txt`,
      path.join(outside, "secret.txt"),
      "/etc/passwd",
    ]) {
      const res = mockRes();
      handleChatFileRequest(mockReq(q(p)), res, { roots });
      await res.done;
      expect(res.statusCode).toBe(403);
      expect(res.body.toString()).not.toContain("nope");
    }
  });

  it("refuses non-GET methods", async () => {
    const res = mockRes();
    handleChatFileRequest(mockReq(q(path.join(root, "media", "cat.png")), {}, "POST"), res, {
      roots,
    });
    await res.done;
    expect(res.statusCode).toBe(405);
  });

  it("is behind the HTTP auth gate (protected, not public/static)", () => {
    for (const p of ["/api/chat/file", "/api/chat/unfurl", "/api/chat/reader"]) {
      expect(classifyHttpRoute("GET", p)).toBe("protected");
      expect(classifyHttpRoute("HEAD", p)).toBe("protected");
    }
  });
});

// ── Unfurl SSRF guard ────────────────────────────────────────────────────────

const publicLookup = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
const html = `<html><head><title>Fallback</title>
<meta property="og:title" content="Example &amp; Co">
<meta name="description" content="A test page">
<meta property="og:image" content="/img/card.png">
<meta property="og:site_name" content="Example">
<link rel="icon" href="/fav.svg"></head><body><article><h1>Hello</h1><p>First para.</p><script>x()</script><p>Second.</p></article></body></html>`;

function htmlResponse(body = html, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

describe("unfurl SSRF guard", () => {
  beforeEach(() => _clearUnfurlCache());

  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ftp://x.com/",
    "gopher://x",
    "http://user:pw@example.com/",
    "not a url",
    "",
  ])("rejects %s before any network work", (u) => {
    expect(() => parseUnfurlUrl(u)).toThrow();
  });

  it.each([
    "http://127.0.0.1:18789/api/chat/file?path=/etc/passwd",
    "http://localhost/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://192.168.1.1/",
    "http://[::1]/",
    "http://metadata.google.internal/",
  ])("blocks private target %s", async (u) => {
    let fetched = false;
    await expect(
      guardedFetch(new URL(u), {
        fetchImpl: async () => ((fetched = true), htmlResponse()),
        lookupFn: publicLookup,
        allowPrivateHosts: [],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(fetched).toBe(false);
  });

  it("blocks public hostnames that resolve to private IPs (DNS rebinding)", async () => {
    const evilLookup = (async () => [{ address: "127.0.0.1", family: 4 }]) as never;
    await expect(
      guardedFetch(new URL("https://evil.example/"), {
        fetchImpl: async () => htmlResponse(),
        lookupFn: evilLookup,
        allowPrivateHosts: [],
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("re-checks every redirect hop (redirect to a private IP is blocked)", async () => {
    const calls: string[] = [];
    const fetchImpl = async (u: URL) => {
      calls.push(u.href);
      return new Response(null, { status: 302, headers: { location: "http://10.1.2.3/admin" } });
    };
    await expect(
      guardedFetch(new URL("https://public.example/"), {
        fetchImpl,
        lookupFn: publicLookup,
        allowPrivateHosts: [],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(calls).toEqual(["https://public.example/"]);
  });

  it("refuses redirects to non-http schemes", async () => {
    const fetchImpl = async () =>
      new Response(null, { status: 301, headers: { location: "file:///etc/passwd" } });
    await expect(
      guardedFetch(new URL("https://public.example/"), { fetchImpl, lookupFn: publicLookup }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("allows an explicitly allowlisted local service", async () => {
    const out = await guardedFetch(new URL("http://127.0.0.1:3000/"), {
      fetchImpl: async () => htmlResponse(),
      allowPrivateHosts: ["127.0.0.1:3000"],
    });
    expect(out.res.status).toBe(200);
  });

  it("times out slow hosts", async () => {
    const fetchImpl = (_u: URL, init: RequestInit) =>
      new Promise<Response>((_r, rej) =>
        init.signal?.addEventListener("abort", () =>
          rej(Object.assign(new Error("t"), { name: "TimeoutError" })),
        ),
      );
    await expect(
      guardedFetch(new URL("https://slow.example/"), {
        fetchImpl,
        lookupFn: publicLookup,
        timeoutMs: 50,
      }),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("caps the body size", async () => {
    const big = `<title>x</title>${"a".repeat(5_000_000)}`;
    const out = await guardedFetch(new URL("https://big.example/"), {
      fetchImpl: async () => htmlResponse(big),
      lookupFn: publicLookup,
      maxBytes: 100_000,
    });
    expect(out.body.length).toBeLessThanOrEqual(100_000);
  });

  it("unfurls metadata and reports framing", async () => {
    const r = await unfurlUrl("https://example.com/post", {
      fetchImpl: async () => htmlResponse(html, { "x-frame-options": "DENY" }),
      lookupFn: publicLookup,
    });
    expect(r).toMatchObject({
      title: "Example & Co",
      description: "A test page",
      siteName: "Example",
      image: "https://example.com/img/card.png",
      favicon: "https://example.com/fav.svg",
      frameable: false,
    });
  });

  it("caches results", async () => {
    let n = 0;
    const opts = { fetchImpl: async () => (n++, htmlResponse()), lookupFn: publicLookup };
    await unfurlUrl("https://cache.example/", opts);
    await unfurlUrl("https://cache.example/", opts);
    expect(n).toBe(1);
  });

  it("HTTP handler returns 403 JSON for blocked targets", async () => {
    const res = mockRes();
    await handleChatUnfurlRequest(
      mockReq(`/api/chat/unfurl?url=${encodeURIComponent("http://127.0.0.1:22/")}`),
      res,
      { allowPrivateHosts: [] },
    );
    await res.done;
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body.toString())).toMatchObject({ ok: false });
  });
});

describe("meta + framing parsers", () => {
  it("isFrameable reads XFO and frame-ancestors", () => {
    expect(isFrameable(new Headers({}))).toBe(true);
    expect(isFrameable(new Headers({ "x-frame-options": "SAMEORIGIN" }))).toBe(false);
    expect(
      isFrameable(
        new Headers({ "content-security-policy": "default-src 'self'; frame-ancestors 'none'" }),
      ),
    ).toBe(false);
    expect(
      isFrameable(
        new Headers({ "content-security-policy": "frame-ancestors 'self' https://x.com" }),
      ),
    ).toBe(false);
    expect(isFrameable(new Headers({ "content-security-policy": "frame-ancestors *" }))).toBe(true);
  });
  it("parseHtmlMeta drops javascript: images", () => {
    const m = parseHtmlMeta(
      `<meta property="og:image" content="javascript:alert(1)">`,
      new URL("https://a.com/"),
    );
    expect(m.image).toBeNull();
  });
  it("reader extracts article blocks without scripts", () => {
    const blocks = extractReaderBlocks(html);
    expect(blocks.map((b) => b.text)).toEqual(["Hello", "First para.", "Second."]);
  });
});
