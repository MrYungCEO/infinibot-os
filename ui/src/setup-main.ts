/**
 * Entry for the local setup wizard (`infinibot quickstart`), built as
 * dist/control-ui/setup.html and served by the standalone setup server
 * (src/setup-ui/server.ts). It shares the hosted onboarding's console
 * (ui/onboarding/*) but none of the app shell, so it stays small.
 */
import "./styles/low-power.css";
import "./styles/gpu-mode.css";
import { html, render } from "lit";
import { MISSING_TOKEN_DETAIL, resolveSetupEntry } from "./setup-entry";
import { applyLowPowerClass } from "./ui/perf";
import { renderSaasBootScreen, renderSaasSetupNotice } from "./ui/saas-terminal-ambient";
import {
  createHttpTransport,
  renderLocalSetup,
  type LocalSetupStatus,
} from "./ui/views/local-setup";

// Low-power devices and prefers-reduced-motion drop every animation; the
// console's resting styles are its final, readable state.
applyLowPowerClass();

/** The CLI puts the one-time token in the URL hash; keep it for reloads, drop it from history. */
function readToken(): string {
  try {
    const params = new URLSearchParams(location.hash.replace(/^#/, ""));
    const t = params.get("token");
    if (t) {
      sessionStorage.setItem("infinibot.setup.token", t);
      history.replaceState(null, "", location.pathname);
      return t;
    }
    return sessionStorage.getItem("infinibot.setup.token") ?? "";
  } catch {
    return "";
  }
}

const REDIRECT_KEY = "infinibot.setup.cloudRedirectAt";
function lastCloudRedirect(): number | null {
  try {
    const v = Number(sessionStorage.getItem(REDIRECT_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}
function markCloudRedirect(): void {
  try {
    sessionStorage.setItem(REDIRECT_KEY, String(Date.now()));
  } catch {
    /* private mode: the path rule alone prevents a loop */
  }
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const root = document.getElementById("setup-root")!;
const fontLink = document.createElement("link");
fontLink.rel = "stylesheet";
fontLink.href =
  "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap";
document.head.appendChild(fontLink);

async function boot(): Promise<void> {
  render(renderSaasBootScreen(["Setup server reached", "Reading this machine's config", "Preparing the console"]), root);
  const retry = () => location.reload();
  const entry = resolveSetupEntry({
    token: readToken(),
    pathname: location.pathname,
    search: location.search,
    hostname: location.hostname,
    cloudBuild: import.meta.env.VITE_INFINIBOT_CLOUD === "1",
    lastRedirectAt: lastCloudRedirect(),
  });
  if (entry.kind === "cloud-redirect") {
    // A cloud member never has a terminal token: open the signed-in app instead.
    markCloudRedirect();
    location.replace(entry.href);
    return;
  }
  if (entry.kind === "missing-token") {
    render(
      renderSaasSetupNotice({
        title: "Setup link incomplete",
        detail: MISSING_TOKEN_DETAIL,
        testid: "ls-missing-token",
        actions: [
          { label: "Reload", onClick: retry, primary: true },
          {
            label: "Open InfiniBot Cloud",
            onClick: () => location.assign("https://cloud.infinibotos.com/app/"),
            testid: "ls-open-cloud",
          },
        ],
      }),
      root,
    );
    return;
  }
  const token = entry.token;
  const send = createHttpTransport(token);
  let status: LocalSetupStatus;
  try {
    status = await send<LocalSetupStatus>("setup.status");
  } catch (err) {
    render(
      renderSaasSetupNotice({
        title: "Can't reach the setup server",
        detail: `${String((err as Error)?.message ?? err)} Keep the terminal running \`infinibot quickstart\` open, or run it again.`,
        testid: "ls-unreachable",
        actions: [{ label: "Try again", onClick: retry, primary: true }],
      }),
      root,
    );
    return;
  }
  let queued = false;
  const draw = () => {
    queued = false;
    render(html`${renderLocalSetup({ send, status, requestUpdate, storage: storage() })}`, root);
  };
  function requestUpdate(): void {
    if (queued) return;
    queued = true;
    queueMicrotask(draw);
  }
  draw();
}

void boot();
