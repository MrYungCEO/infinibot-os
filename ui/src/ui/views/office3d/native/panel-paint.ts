/** Wall-screen content: the web's PanelModel (wall-screens/sources.ts) laid out as GL quads. */
import type { PanelModel, Tone } from "../wall-screens/types";
import type { ReviewRow } from "../office-comms";
import { VERDICT_CSS, VERDICT_TEXT } from "../run-phase";
import { QuadList, cssHex, rgba, textWidth } from "./text";

export const PANEL_W = 960;
export const PANEL_H = 540;

const TONES: Record<Tone, number> = { gold: 0xe3c165, good: 0x3ddc84, warn: 0xffb547, bad: 0xff6b6b, info: 0x7cc4ff, muted: 0x8d95a8 };
const tone = (t?: Tone) => TONES[t ?? "info"];
const INK = rgba(0xf3eee2);
const DIM = rgba(0x98a1b4);

function frame(q: QuadList, h = PANEL_H): void {
  q.rect(0, 0, PANEL_W, h, 4, rgba(0x0a0d14));
  q.rect(0, 0, PANEL_W, 84, 4, rgba(0x121723));
  q.rect(0, 82, PANEL_W, 3, 0, rgba(0xe3c165, 0.75));
}

export function paintModel(m: PanelModel): QuadList {
  const q = new QuadList();
  frame(q);
  const live = m.state === "live";
  q.text(m.title, 30, 24, 32, INK, "l", 720);
  const st = live ? "LIVE" : m.state === "loading" ? "LOADING" : m.state === "error" ? "ERROR" : "NOT CONNECTED";
  const sc = live ? 0x3ddc84 : m.state === "loading" ? 0x8d95a8 : 0xffb547;
  q.text(st, PANEL_W - 30, 30, 20, rgba(sc), "r");
  q.rect(PANEL_W - 52 - textWidth(st, 20), 36, 13, 13, 7, rgba(sc));
  if (!live && !m.kpis.length) {
    q.text(m.message || (m.state === "loading" ? "Loading…" : "No data yet"), PANEL_W / 2, 260, 34, DIM, "c", 860);
    return q;
  }
  let y = 108;
  const k = m.kpis.slice(0, 4);
  if (k.length) {
    const w = (PANEL_W - 60 - (k.length - 1) * 14) / k.length;
    k.forEach((p, i) => {
      const x = 30 + i * (w + 14);
      q.rect(x, y, w, 118, 12, rgba(0xffffff, 0.06));
      q.text(p.label.toUpperCase(), x + 16, y + 12, 18, DIM, "l", w - 28);
      let size = 46;
      while (size > 24 && textWidth(p.value, size) > w - 30) size -= 4;
      q.text(p.value, x + 16, y + 38 + (46 - size) / 2, size, rgba(p.tone ? tone(p.tone) : 0xffffff), "l", w - 28);
      if (p.sub) q.text(p.sub, x + 16, y + 90, 17, DIM, "l", w - 28);
    });
    y += 136;
  }
  const seg = m.segments?.slice(0, 6);
  if (seg?.length) {
    const max = Math.max(1, ...seg.map((s) => s.value));
    const w = (PANEL_W - 60) / seg.length;
    seg.forEach((s, i) => {
      const x = 30 + i * w;
      const h = 8 + (s.value / max) * 60;
      q.rect(x, y + 76 - h, w - 14, h, 5, rgba(tone(s.tone ?? "gold"), 0.85));
      q.text(String(s.value), x + (w - 14) / 2, y + 80, 22, INK, "c");
      q.text(s.label, x + (w - 14) / 2, y + 106, 16, DIM, "c", w - 16);
    });
    y += 138;
  } else if (m.series?.values.length) {
    const vals = m.series.values.slice(-40);
    const max = Math.max(1e-9, ...vals);
    const min = Math.min(0, ...vals);
    const w = (PANEL_W - 60) / vals.length;
    q.text(m.series.label, 30, y, 18, DIM, "l", 600);
    vals.forEach((v, i) => {
      const h = 3 + ((v - min) / (max - min || 1)) * 74;
      q.rect(30 + i * w, y + 106 - h, Math.max(2, w - 4), h, 3, rgba(tone(m.series!.tone ?? "gold"), 0.5 + 0.5 * (i / vals.length)));
    });
    y += 122;
  }
  const room = Math.floor((PANEL_H - 16 - y) / 46);
  for (const r of m.rows.slice(0, Math.max(0, room))) {
    const vw = r.value ? textWidth(r.value, 22) + 20 : 0;
    q.rect(30, y + 9, 8, 22, 4, rgba(tone(r.tone ?? "muted")));
    q.text(r.label, 52, y + 4, 24, INK, "l", PANEL_W - 110 - vw - (r.meta ? 220 : 0));
    if (r.meta) q.text(r.meta, PANEL_W - 40 - vw, y + 7, 19, DIM, "r", 205);
    if (r.value) q.text(r.value, PANEL_W - 30, y + 5, 22, rgba(tone(r.tone ?? "gold")), "r");
    if (typeof r.progress === "number") {
      q.rect(52, y + 36, PANEL_W - 82, 4, 2, rgba(0xffffff, 0.1));
      q.rect(52, y + 36, (PANEL_W - 82) * Math.max(0.01, Math.min(1, r.progress)), 4, 2, rgba(0xe3c165));
    }
    y += 46;
  }
  return q;
}

/** The Auditor room's review board. */
export function paintReviews(rows: readonly ReviewRow[], now = Date.now()): QuadList {
  const q = new QuadList();
  frame(q);
  q.text("Auditor · Review board", 30, 24, 32, INK);
  q.text(rows.length ? `${rows.length} in review` : "Clear", PANEL_W - 30, 28, 22, rgba(rows.length ? 0xb48bff : 0x3ddc84), "r");
  if (!rows.length) {
    q.text("No runs under review", PANEL_W / 2, 250, 34, DIM, "c");
    return q;
  }
  rows.slice(0, 7).forEach((r, i) => {
    const y = 104 + i * 60;
    q.rect(30, y, PANEL_W - 60, 50, 10, rgba(0xffffff, 0.06));
    const chip = r.verdict ? VERDICT_TEXT[r.verdict] : "Reviewing";
    const c = r.verdict ? cssHex(VERDICT_CSS[r.verdict]) : 0xb48bff;
    const w = textWidth(chip, 20) + 28;
    q.rect(PANEL_W - 44 - w, y + 9, w, 32, 16, rgba(c));
    q.text(chip, PANEL_W - 44 - w / 2, y + 13, 20, rgba(0x0b0b0d), "c");
    q.text(r.label, 48, y + 11, 24, INK, "l", PANEL_W - 250 - w);
    q.text(`${Math.max(0, Math.round((now - r.since) / 1000))}s`, PANEL_W - 64 - w, y + 14, 20, DIM, "r");
  });
  return q;
}
