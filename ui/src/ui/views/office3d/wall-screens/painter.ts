/**
 * Paints a PanelModel onto a 16:9 canvas — premium terminal look: near-black
 * glass, gold + emerald accents, crisp Inter type, KPI tiles, segment bars,
 * sparkline / bar series and a ranked list. No emoji; icons come from
 * ui/src/ui/icons.ts (rendered to an <img> once and cached).
 */
import { render } from "lit";
import { icons, type IconName } from "../../../icons";
import type { PanelModel, Tone } from "./types";

export const TONE: Record<Tone, string> = {
  gold: "#e3c165",
  good: "#3fdc9c",
  warn: "#f4b350",
  bad: "#ff6b6b",
  info: "#7cc4ff",
  muted: "#8d95a8",
};

const FONT = "Inter, 'SF Pro Display', system-ui, -apple-system, sans-serif";
const MONO = "'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, monospace";

const iconCache = new Map<string, HTMLImageElement | null>();

/** Icon as an image (async-loaded; null until ready — the next repaint picks it up). */
export function iconImage(name: IconName, color: string, onReady?: () => void): HTMLImageElement | null {
  const key = `${name}|${color}`;
  if (iconCache.has(key)) {
    const img = iconCache.get(key)!;
    return img && img.complete && img.naturalWidth ? img : null;
  }
  iconCache.set(key, null);
  if (typeof document === "undefined") return null;
  try {
    const host = document.createElement("div");
    render(icons[name], host);
    let svg = host.innerHTML.replace(/<!--[^>]*-->/g, "").trim();
    if (!svg.startsWith("<svg")) return null;
    if (!/xmlns=/.test(svg)) svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
    svg = svg.replace(/currentColor/g, color);
    if (!/stroke=/.test(svg.slice(0, 200))) svg = svg.replace("<svg", `<svg stroke="${color}"`);
    const img = new Image();
    img.onload = () => {
      iconCache.set(key, img);
      onReady?.();
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    /* icon optional */
  }
  return null;
}

function roundRect(x: CanvasRenderingContext2D, l: number, t: number, w: number, h: number, r: number): void {
  x.beginPath();
  if (!(w > 0 && h > 0)) return;
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  x.moveTo(l + r, t);
  x.arcTo(l + w, t, l + w, t + h, r);
  x.arcTo(l + w, t + h, l, t + h, r);
  x.arcTo(l, t + h, l, t, r);
  x.arcTo(l, t, l + w, t, r);
  x.closePath();
}

function fit(x: CanvasRenderingContext2D, text: string, max: number): string {
  if (x.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (x.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

export interface PaintOpts {
  icon?: IconName;
  roomName?: string;
  hover?: boolean;
  onIconReady?: () => void;
  now?: number;
  /** Phones: KPIs + 4 big rows only (legible on a 390 px screen). */
  compact?: boolean;
}

/** Paint the model. Canvas is any size with ~16:9 aspect; layout scales from 1920 wide. */
export function paintPanel(canvas: HTMLCanvasElement, m: PanelModel, o: PaintOpts = {}): void {
  const x = canvas.getContext("2d");
  if (!x) return;
  const W = canvas.width;
  const H = canvas.height;
  const k = W / 1920;
  x.setTransform(k, 0, 0, k, 0, 0);
  const w = 1920;
  const h = H / k;
  // Background: deep glass with a soft gold vignette.
  const bg = x.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#0b0e15");
  bg.addColorStop(1, "#05070b");
  x.fillStyle = bg;
  x.fillRect(0, 0, w, h);
  const glow = x.createRadialGradient(w * 0.15, 0, 0, w * 0.15, 0, w * 0.7);
  glow.addColorStop(0, "rgba(227,193,101,0.10)");
  glow.addColorStop(1, "rgba(227,193,101,0)");
  x.fillStyle = glow;
  x.fillRect(0, 0, w, h);
  // Fine grid.
  x.strokeStyle = "rgba(255,255,255,0.025)";
  x.lineWidth = 1;
  for (let gx = 0; gx < w; gx += 64) {
    x.beginPath();
    x.moveTo(gx, 0);
    x.lineTo(gx, h);
    x.stroke();
  }
  // Frame.
  x.strokeStyle = o.hover ? "rgba(227,193,101,0.95)" : "rgba(227,193,101,0.35)";
  x.lineWidth = o.hover ? 8 : 3;
  roundRect(x, 6, 6, w - 12, h - 12, 18);
  x.stroke();

  // Header.
  const pad = 56;
  const icon = o.icon ? iconImage(o.icon, TONE.gold, o.onIconReady) : null;
  let tx = pad;
  if (icon) {
    x.fillStyle = "rgba(227,193,101,0.12)";
    roundRect(x, pad, 40, 76, 76, 16);
    x.fill();
    x.drawImage(icon, pad + 16, 56, 44, 44);
    tx = pad + 100;
  }
  x.textBaseline = "alphabetic";
  x.fillStyle = "#f6efdc";
  x.font = `700 50px ${FONT}`;
  x.fillText(fit(x, m.title, 1180), tx, 88);
  x.fillStyle = TONE.muted;
  x.font = `500 26px ${FONT}`;
  const sub = [o.roomName, m.subtitle].filter(Boolean).join("  ·  ");
  if (sub) x.fillText(fit(x, sub, 1180), tx, 124);
  // Live pill.
  const stateLabel = m.state === "live" ? "LIVE" : m.state === "loading" ? "LOADING" : m.state === "not-connected" ? "NOT CONNECTED" : "ERROR";
  const stateTone = m.state === "live" ? TONE.good : m.state === "loading" ? TONE.info : m.state === "not-connected" ? TONE.muted : TONE.bad;
  x.font = `700 24px ${FONT}`;
  const pw = x.measureText(stateLabel).width + 64;
  x.fillStyle = "rgba(255,255,255,0.05)";
  roundRect(x, w - pad - pw, 50, pw, 50, 25);
  x.fill();
  x.strokeStyle = stateTone;
  x.lineWidth = 2;
  x.stroke();
  x.fillStyle = stateTone;
  x.beginPath();
  x.arc(w - pad - pw + 28, 75, 8, 0, Math.PI * 2);
  x.fill();
  x.fillText(stateLabel, w - pad - pw + 46, 84);
  if (m.state === "live") {
    x.fillStyle = TONE.muted;
    x.font = `500 22px ${MONO}`;
    const t = new Date(m.updatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const tw = x.measureText(t).width;
    x.fillText(t, w - pad - tw, 132);
  }
  // Divider.
  const dg = x.createLinearGradient(pad, 0, w - pad, 0);
  dg.addColorStop(0, "rgba(227,193,101,0.6)");
  dg.addColorStop(1, "rgba(227,193,101,0)");
  x.fillStyle = dg;
  x.fillRect(pad, 150, w - pad * 2, 2);

  if (m.state !== "live") {
    paintMessage(x, m, w, h, pad);
    x.setTransform(1, 0, 0, 1, 0, 0);
    return;
  }

  // KPI tiles.
  const kpis = m.kpis.slice(0, 4);
  const top = 182;
  const kh = 178;
  const gap = 24;
  const kw = kpis.length ? (w - pad * 2 - gap * (kpis.length - 1)) / kpis.length : 0;
  kpis.forEach((kp, i) => {
    const l = pad + i * (kw + gap);
    x.fillStyle = "rgba(255,255,255,0.045)";
    roundRect(x, l, top, kw, kh, 16);
    x.fill();
    const tone = TONE[kp.tone ?? "gold"];
    x.fillStyle = tone;
    roundRect(x, l, top, 6, kh, 3);
    x.fill();
    x.fillStyle = TONE.muted;
    x.font = `600 24px ${FONT}`;
    x.fillText(fit(x, kp.label.toUpperCase(), kw - 48), l + 30, top + 44);
    x.fillStyle = kp.value === "not connected" ? TONE.muted : "#ffffff";
    const big = kp.value.length > 9 ? 52 : 70;
    x.font = `700 ${big}px ${FONT}`;
    x.fillText(fit(x, kp.value, kw - 48), l + 28, top + 44 + big + 10);
    if (kp.sub) {
      x.fillStyle = tone;
      x.font = `500 22px ${FONT}`;
      x.fillText(fit(x, kp.sub, kw - 48), l + 30, top + kh - 20);
    }
  });

  // Lower area: left = chart(s), right = rows.
  const lowTop = top + kh + 34;
  const lowH = h - lowTop - pad + 10;
  const hasLeft = !o.compact && !!(m.segments?.length || m.series?.values.length);
  const leftW = hasLeft ? Math.round((w - pad * 2) * 0.46) : -36;
  const rightL = pad + leftW + 36;
  const rightW = w - pad - rightL;
  let ly = lowTop;
  if (hasLeft && m.segments?.length) {
    const segH = m.series ? Math.min(250, lowH * 0.5) : lowH;
    paintSegments(x, m, pad, ly, leftW, segH - 20);
    ly += segH;
  }
  if (hasLeft && m.series && m.series.values.length) paintSeries(x, m, pad, ly, leftW, lowTop + lowH - ly);
  paintRows(x, m, rightL, lowTop, rightW, lowH, o.compact ? 1.45 : 1);
  x.setTransform(1, 0, 0, 1, 0, 0);
}

function paintMessage(x: CanvasRenderingContext2D, m: PanelModel, w: number, h: number, pad: number): void {
  x.textAlign = "center";
  x.fillStyle = m.state === "loading" ? TONE.info : m.state === "error" ? TONE.bad : "#d8d2c2";
  x.font = `700 64px ${FONT}`;
  x.fillText(m.state === "loading" ? "Loading live data…" : (m.message ?? "Not connected"), w / 2, h / 2 - 20);
  if (m.state !== "loading") {
    x.fillStyle = TONE.muted;
    x.font = `500 30px ${FONT}`;
    const failed = m.sources.filter((s) => !s.ok).map((s) => s.name);
    if (failed.length) x.fillText(fit(x, `No answer from ${failed.join(", ")}`, w - pad * 4), w / 2, h / 2 + 40);
    x.font = `700 30px ${FONT}`;
    const label = m.state === "not-connected" ? "CLICK TO CONNECT" : "CLICK TO OPEN";
    const bw = x.measureText(label).width + 80;
    x.strokeStyle = TONE.gold;
    x.lineWidth = 3;
    roundRect(x, w / 2 - bw / 2, h / 2 + 90, bw, 70, 35);
    x.stroke();
    x.fillStyle = TONE.gold;
    x.fillText(label, w / 2, h / 2 + 136);
  }
  x.textAlign = "left";
}

function paintSegments(x: CanvasRenderingContext2D, m: PanelModel, l: number, t: number, w: number, h: number): void {
  const segs = (m.segments ?? []).slice(0, 8);
  x.fillStyle = TONE.muted;
  x.font = `600 24px ${FONT}`;
  x.fillText((m.segmentsTitle ?? "").toUpperCase(), l, t + 24);
  const max = Math.max(1, ...segs.map((s) => s.value));
  const rowsAvail = h - 44;
  const rh = Math.min(56, rowsAvail / Math.max(1, segs.length));
  const labelW = 210;
  segs.forEach((s, i) => {
    const y = t + 44 + i * rh;
    x.fillStyle = "#d9d4c7";
    x.font = `500 ${Math.min(26, rh * 0.55)}px ${FONT}`;
    x.fillText(fit(x, s.label, labelW - 12), l, y + rh * 0.62);
    const bw = w - labelW - 110;
    x.fillStyle = "rgba(255,255,255,0.06)";
    roundRect(x, l + labelW, y + rh * 0.22, bw, rh * 0.5, rh * 0.25);
    x.fill();
    const fill = Math.max(s.value > 0 ? 8 : 0, (s.value / max) * bw);
    const g = x.createLinearGradient(l + labelW, 0, l + labelW + bw, 0);
    const tone = TONE[s.tone ?? "info"];
    g.addColorStop(0, tone);
    g.addColorStop(1, `${tone}99`);
    x.fillStyle = g;
    if (fill > 0) {
      roundRect(x, l + labelW, y + rh * 0.22, fill, rh * 0.5, rh * 0.25);
      x.fill();
    }
    x.fillStyle = "#ffffff";
    x.font = `700 ${Math.min(28, rh * 0.6)}px ${MONO}`;
    const v = s.value.toLocaleString("en-US");
    x.fillText(v, l + w - x.measureText(v).width, y + rh * 0.64);
  });
}

function paintSeries(x: CanvasRenderingContext2D, m: PanelModel, l: number, t: number, w: number, h: number): void {
  const s = m.series!;
  if (h < 80) return;
  x.fillStyle = TONE.muted;
  x.font = `600 24px ${FONT}`;
  x.fillText(s.label.toUpperCase(), l, t + 24);
  const vals = s.values;
  const max = Math.max(...vals, 0);
  const ct = t + 44;
  const ch = h - 60;
  x.fillStyle = "rgba(255,255,255,0.035)";
  roundRect(x, l, ct, w, ch, 12);
  x.fill();
  const tone = TONE[s.tone ?? "gold"];
  if (max <= 0) {
    x.fillStyle = TONE.muted;
    x.font = `500 26px ${FONT}`;
    x.fillText("No activity in this window", l + 24, ct + ch / 2 + 9);
    return;
  }
  const n = vals.length;
  const ip = 16;
  if (s.kind === "bars") {
    const bw = (w - ip * 2) / n;
    vals.forEach((v, i) => {
      const bh = (v / max) * (ch - ip * 2);
      const g = x.createLinearGradient(0, ct + ch - ip - bh, 0, ct + ch - ip);
      g.addColorStop(0, tone);
      g.addColorStop(1, `${tone}44`);
      x.fillStyle = g;
      roundRect(x, l + ip + i * bw + bw * 0.14, ct + ch - ip - bh, Math.max(2, bw * 0.72), Math.max(1, bh), Math.min(6, bw * 0.3));
      x.fill();
    });
  } else {
    x.beginPath();
    vals.forEach((v, i) => {
      const px = l + ip + (i / Math.max(1, n - 1)) * (w - ip * 2);
      const py = ct + ch - ip - (v / max) * (ch - ip * 2);
      if (i) x.lineTo(px, py);
      else x.moveTo(px, py);
    });
    x.strokeStyle = tone;
    x.lineWidth = 4;
    x.stroke();
  }
  x.fillStyle = "#ffffff";
  x.font = `700 24px ${MONO}`;
  const last = vals[n - 1] ?? 0;
  const lab = `max ${Math.round(max).toLocaleString("en-US")} · now ${Math.round(last).toLocaleString("en-US")}`;
  x.fillText(lab, l + w - x.measureText(lab).width - 18, ct + 34);
}

function paintRows(x: CanvasRenderingContext2D, m: PanelModel, l: number, t: number, w: number, h: number, fs = 1): void {
  x.fillStyle = TONE.muted;
  x.font = `600 ${Math.round(24 * fs)}px ${FONT}`;
  x.fillText((m.rowsTitle ?? "").toUpperCase(), l, t + 24 * fs);
  const rows = m.rows.slice(0, fs > 1 ? 4 : 7);
  const head = 44 * fs;
  const rh = Math.min(92 * fs, (h - head) / Math.max(1, rows.length));
  rows.forEach((r, i) => {
    const y = t + head + i * rh;
    x.fillStyle = i % 2 ? "rgba(255,255,255,0.02)" : "rgba(255,255,255,0.045)";
    roundRect(x, l, y, w, rh - 8, 12);
    x.fill();
    const tone = TONE[r.tone ?? "muted"];
    x.fillStyle = tone;
    x.beginPath();
    x.arc(l + 24, y + (rh - 8) / 2, 7, 0, Math.PI * 2);
    x.fill();
    let valW = 0;
    if (r.value) {
      x.font = `700 ${Math.round(24 * fs)}px ${FONT}`;
      const v = fit(x, r.value.toUpperCase(), 250 * fs);
      valW = x.measureText(v).width + 34;
      x.fillStyle = `${tone}22`;
      roundRect(x, l + w - valW - 14, y + (rh - 8) / 2 - 20 * fs, valW, 40 * fs, 20 * fs);
      x.fill();
      x.fillStyle = tone;
      x.fillText(v, l + w - valW + 3, y + (rh - 8) / 2 + 9 * fs);
    }
    const textW = w - 60 - valW - 30;
    x.fillStyle = "#f1ece0";
    x.font = `600 ${Math.round((r.meta ? 27 : 29) * fs)}px ${FONT}`;
    x.fillText(fit(x, r.label, textW), l + 46, r.meta ? y + rh * 0.4 : y + (rh - 8) / 2 + 10 * fs);
    if (r.meta) {
      x.fillStyle = TONE.muted;
      x.font = `500 ${Math.round(21 * fs)}px ${FONT}`;
      x.fillText(fit(x, r.meta, textW), l + 46, y + rh * 0.4 + 30 * fs);
    }
    if (r.progress != null) {
      const pw = textW;
      x.fillStyle = "rgba(255,255,255,0.08)";
      x.fillRect(l + 46, y + rh - 16, pw, 4);
      x.fillStyle = TONE.good;
      x.fillRect(l + 46, y + rh - 16, pw * r.progress, 4);
    }
  });
}
