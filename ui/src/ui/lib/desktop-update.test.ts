import { describe, expect, it } from "vitest";
import {
  canBackUpManually,
  checkDesktopFeed,
  compareVersions,
  desktopChipModel,
  desktopErrorCopy,
  desktopUpdateNeedsAttention,
  detectDesktopMode,
  fetchLatestDesktopVersion,
  parseFeedVersion,
  type DesktopMode,
  type DesktopUpdateState,
} from "./desktop-update";
import { readManualBackupOffer } from "./manual-backup";

const LATEST_YML = `version: 2026.10.18
files:
  - url: InfiniBot-Setup-x64.exe
    sha512: abc==
path: InfiniBot-Setup-x64.exe
releaseDate: '2026-10-16T17:58:54.478Z'
`;

function state(p: Partial<DesktopUpdateState>): DesktopUpdateState {
  return {
    status: "idle",
    currentVersion: "2026.10.9",
    version: null,
    percent: 0,
    error: null,
    canSelfUpdate: true,
    downloadUrl: "https://infinibotos.com/download/windows",
    ...p,
  };
}

describe("compareVersions", () => {
  it("compares calendar versions numerically, not lexically", () => {
    expect(compareVersions("2026.10.18", "2026.10.9")).toBe(1);
    expect(compareVersions("2026.10.9", "2026.10.18")).toBe(-1);
    expect(compareVersions("2026.10.7", "2026.10.9")).toBe(-1); // npm latest vs desktop
    expect(compareVersions("2026.10.18", "2026.10.18")).toBe(0);
    expect(compareVersions("2027.1.1", "2026.12.31")).toBe(1);
  });
  it("accepts a v prefix and uneven lengths", () => {
    expect(compareVersions("v2026.10.18", "2026.10.18")).toBe(0);
    expect(compareVersions("2026.10.18.1", "2026.10.18")).toBe(1);
  });
  it("ranks a release above its prerelease", () => {
    expect(compareVersions("2026.10.18", "2026.10.18-beta.1")).toBe(1);
    expect(compareVersions("2026.10.18-beta.2", "2026.10.18-beta.10")).toBe(-1);
  });
  it("never claims an update for unparseable input", () => {
    expect(compareVersions("garbage", "2026.10.9")).toBe(0);
    expect(compareVersions(null, "2026.10.9")).toBe(0);
  });
});

describe("parseFeedVersion", () => {
  it("reads the version from latest.yml", () => {
    expect(parseFeedVersion(LATEST_YML)).toBe("2026.10.18");
    expect(parseFeedVersion("version: '2026.10.19'\n")).toBe("2026.10.19");
    expect(parseFeedVersion("files: []\n")).toBeNull();
  });
});

describe("detectDesktopMode", () => {
  const bridge = {
    getState: async () => state({}),
    check: async () => state({}),
    download: async () => state({}),
    install: async () => true,
    openDownload: async () => true,
    onState: () => () => {},
  };
  it("uses the IPC bridge when the preload exposes it", () => {
    expect(detectDesktopMode({ desktopUpdater: bridge })?.kind).toBe("ipc");
  });
  it("falls back to the feed in older desktop shells (Electron UA / desktop-shell class)", () => {
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 InfiniBot/2026.10.9 Chrome/134 Electron/35.0.0 Safari/537.36";
    expect(detectDesktopMode({ navigator: { userAgent: ua } })).toEqual({ kind: "feed", platform: "win32" });
    expect(
      detectDesktopMode({
        platform: { os: "linux" },
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" },
        document: { documentElement: { classList: { contains: (c: string) => c === "desktop-shell" } } },
      }),
    ).toEqual({ kind: "feed", platform: "linux" });
  });
  it("keeps the npm path in a plain browser", () => {
    expect(detectDesktopMode({ navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/134" } })).toBeNull();
    expect(detectDesktopMode(undefined)).toBeNull();
  });
});

describe("fetchLatestDesktopVersion", () => {
  it("reads latest.yml first", async () => {
    const urls: string[] = [];
    const v = await fetchLatestDesktopVersion("win32", async (url) => {
      urls.push(url);
      return { ok: true, status: 200, text: async () => LATEST_YML };
    });
    expect(v).toBe("2026.10.18");
    expect(urls[0]).toMatch(/infinibot-desktop-releases\/releases\/latest\/download\/latest\.yml$/);
  });
  it("uses latest-linux.yml on Linux and falls back to the GitHub API (CORS)", async () => {
    const urls: string[] = [];
    const v = await fetchLatestDesktopVersion("linux", async (url) => {
      urls.push(url);
      if (url.endsWith(".yml")) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, text: async () => JSON.stringify({ tag_name: "v2026.10.18" }) };
    });
    expect(v).toBe("2026.10.18");
    expect(urls[0]).toMatch(/latest-linux\.yml$/);
    expect(urls[1]).toMatch(/^https:\/\/api\.github\.com\/repos\/MrYungCEO\/infinibot-desktop-releases\/releases\/latest$/);
  });
});

describe("checkDesktopFeed", () => {
  const feed = async () => ({ ok: true, status: 200, text: async () => LATEST_YML });
  it("10.9 vs feed 10.18 → available with a download link", async () => {
    const s = await checkDesktopFeed("win32", "2026.10.9", feed);
    expect(s).toMatchObject({ status: "available", version: "2026.10.18", canSelfUpdate: false });
    expect(s.downloadUrl).toBe("https://infinibotos.com/download/windows");
    expect(desktopChipModel(s).text).toBe("Download v2026.10.18");
  });
  it("same version → up to date", async () => {
    expect((await checkDesktopFeed("linux", "2026.10.18", feed)).status).toBe("up-to-date");
  });
  it("unreachable feed → error, never up to date", async () => {
    const s = await checkDesktopFeed("linux", "2026.10.9", async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(s.status).toBe("error");
    expect(s.downloadUrl).toBe("https://infinibotos.com/download/linux");
    expect(desktopChipModel(s).text).not.toMatch(/up to date/i);
  });
});

describe("desktopChipModel", () => {
  it("available + self-updating → Update → version", () => {
    const m = desktopChipModel(state({ status: "available", version: "2026.10.18" }));
    expect(m).toMatchObject({ kind: "highlight", text: "Update → 2026.10.18", action: "download" });
  });
  it("available on .deb → Download vX", () => {
    const m = desktopChipModel(state({ status: "available", version: "2026.10.18", canSelfUpdate: false }));
    expect(m).toMatchObject({ text: "Download v2026.10.18", action: "open-download" });
  });
  it("downloading shows percent; ready offers restart", () => {
    expect(desktopChipModel(state({ status: "downloading", version: "2026.10.18", percent: 42.4 }))).toMatchObject({
      text: "Downloading 2026.10.18… 42%",
      progress: 42.4,
      action: null,
    });
    expect(desktopChipModel(state({ status: "ready", version: "2026.10.18" }))).toMatchObject({
      text: "Restart to update → 2026.10.18",
      action: "install",
    });
  });
  it("a failed update offers Try again first, with a readable reason, never only a browser link", () => {
    const s = state({ status: "error", stage: "backup", version: "2026.10.18", error: "backup failed: EBUSY", reason: "Another program is using a.db." });
    expect(desktopChipModel(s)).toMatchObject({ kind: "error", text: "Try again", action: "retry" });
    expect(desktopErrorCopy(s)).toEqual({ heading: "Update to 2026.10.18 didn't finish", reason: "Another program is using a.db." });
    // Older desktop shells send no reason: still no raw code in the text.
    expect(desktopErrorCopy({ ...s, reason: undefined })?.reason).not.toMatch(/EBUSY/);
  });
  it("a failed check → Try again, never 'up to date'", () => {
    const s = state({ status: "error", stage: "check", error: "net::ERR_INTERNET_DISCONNECTED" });
    expect(desktopChipModel(s)).toMatchObject({ kind: "error", action: "retry" });
    expect(desktopErrorCopy(s)?.heading).toBe("Couldn't check for updates");
  });
  it("a failed backup offers the manual backup next to Try again, only where the shell can do it", () => {
    const ipc = (bridge: object) => ({ kind: "ipc", bridge }) as unknown as DesktopMode;
    const now = ipc({ manualBackup: async () => true });
    const old = ipc({ retry: async () => state({}) });
    const s = state({ status: "error", stage: "backup", version: "2026.10.18" });
    expect(desktopChipModel(s).action).toBe("retry");
    expect(canBackUpManually(now, s)).toBe(true);
    expect(canBackUpManually(old, s)).toBe(false);
    expect(canBackUpManually({ kind: "feed", platform: "win32" }, s)).toBe(false);
    for (const p of [{ stage: "install" }, { stage: "download" }, { status: "ready", stage: null }, { manualBackup: true }])
      expect(canBackUpManually(now, { ...s, ...p } as DesktopUpdateState)).toBe(false);
    // While the native dialog waits there is nothing to press here.
    expect(desktopChipModel({ ...s, manualBackup: true })).toMatchObject({ text: "Waiting for your copy…", action: null });
  });
  it("shows the backup while it runs", () => {
    expect(desktopChipModel(state({ status: "ready", version: "2026.10.18", backingUp: true, backupPercent: 40 }))).toMatchObject({
      text: "Backing up your data… 40%",
      action: null,
      progress: 40,
    });
  });
  it("Simple view shows the widget only when there is something to do", () => {
    const at = (p: Partial<DesktopUpdateState>) => desktopUpdateNeedsAttention(state({ version: "2026.10.18", ...p }));
    expect(at({ status: "error" })).toBe(true);
    expect(at({ status: "ready" })).toBe(true);
    expect(at({ status: "checking" })).toBe(false);
    expect(at({ status: "up-to-date", currentVersion: "2026.10.18" })).toBe(false);
    expect(desktopUpdateNeedsAttention(null)).toBe(false);
  });
  it("up to date shows the running version", () => {
    expect(desktopChipModel(state({ status: "up-to-date", currentVersion: "2026.10.18" })).text).toBe(
      "Up to date — v2026.10.18",
    );
  });
});

describe("gateway updates: the manual backup offer", () => {
  it("needs both the token and the folder; older gateways send neither", () => {
    expect(readManualBackupOffer({ manualBackup: { token: "t", dataDir: "/d" } })).toEqual({ token: "t", dataDir: "/d" });
    for (const r of [null, {}, { manualBackup: {} }, { manualBackup: { token: "", dataDir: "/d" } }, { manualBackup: { token: "t" } }])
      expect(readManualBackupOffer(r)).toBeNull();
  });
});
