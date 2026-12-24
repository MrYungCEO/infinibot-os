/**
 * Which federation device this window runs on.
 *
 * The desktop app opens a satellite's window on the MASTER's live UI (through
 * its loopback proxy) and passes `fedDevice` / `fedDeviceName` / `fedView` /
 * `fedOffline` in the URL. We keep them in localStorage so spawn pickers can
 * label "This device" and the pill can say which data you're looking at.
 */
export interface ThisDevice {
  nodeId: string;
  name: string;
  view: "master" | "local";
  offline: string | null;
  at: number;
}

const KEY = "infinibot.federation.thisDevice.v1";

export function readThisDeviceFromUrl(search: string): ThisDevice | null {
  const q = new URLSearchParams(search);
  const nodeId = q.get("fedDevice");
  if (!nodeId) return null;
  return {
    nodeId,
    name: q.get("fedDeviceName") || nodeId,
    view: q.get("fedView") === "local" ? "local" : "master",
    offline: q.get("fedOffline"),
    at: Date.now(),
  };
}

let cached: ThisDevice | null | undefined;

export function getThisDevice(): ThisDevice | null {
  if (cached !== undefined) return cached;
  try {
    const fromUrl =
      typeof location !== "undefined" ? readThisDeviceFromUrl(location.search) : null;
    if (fromUrl) {
      localStorage.setItem(KEY, JSON.stringify(fromUrl));
      cached = fromUrl;
      return cached;
    }
    const raw = localStorage.getItem(KEY);
    cached = raw ? (JSON.parse(raw) as ThisDevice) : null;
  } catch {
    cached = null;
  }
  return cached;
}

/**
 * Label for a device in a picker: "TEST_LAPTOP (this device)". In a satellite
 * window that shows the master's UI, the gateway's own node ("local") is the
 * master, not this computer, so it is labelled "Master".
 */
export function deviceLabel(nodeId: string, name: string): string {
  const me = getThisDevice();
  if (!me) return name;
  if (me.nodeId === nodeId) return `${name} (this device)`;
  if (me.view === "master" && (nodeId === "local" || /^this device$/i.test(name))) {
    return "Master";
  }
  return name;
}

/** Small fixed pill telling the user whose data this window shows. */
export function mountThisDevicePill(doc: Document = document): void {
  const me = getThisDevice();
  if (!me || doc.getElementById("ib-fed-this-device")) return;
  const el = doc.createElement("a");
  el.id = "ib-fed-this-device";
  el.href = "/federation";
  el.setAttribute("role", "status");
  const offline = me.view === "local";
  el.textContent = offline
    ? me.offline
      ? `Master offline: showing ${me.name}'s own copy`
      : `${me.name}: this device only`
    : `${me.name} · master data, live`;
  el.title = offline
    ? "This window shows this computer's own gateway. It switches back to the master's live data automatically when the master answers."
    : "This window shows the master's data live (same as its Tailscale link). Agents you send to this device run here.";
  Object.assign(el.style, {
    position: "fixed",
    top: "6px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "2147483000",
    padding: "4px 12px",
    borderRadius: "999px",
    font: "600 11.5px/1.4 Inter, system-ui, sans-serif",
    letterSpacing: "0.02em",
    textDecoration: "none",
    pointerEvents: "auto",
    color: offline ? "#ffc46b" : "#f4f1ea",
    background: offline ? "rgba(60, 40, 10, 0.86)" : "rgba(18, 17, 15, 0.78)",
    border: `1px solid ${offline ? "rgba(255,196,107,0.5)" : "rgba(251,191,36,0.35)"}`,
    backdropFilter: "blur(8px)",
    boxShadow: "0 4px 18px rgba(0,0,0,0.35)",
  } as Partial<CSSStyleDeclaration>);
  doc.body.appendChild(el);
}
