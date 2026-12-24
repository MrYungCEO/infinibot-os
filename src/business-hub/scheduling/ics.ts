/**
 * iCalendar (RFC 5545) — invites for invitees (REQUEST / CANCEL with a stable
 * UID and increasing SEQUENCE so calendar apps update instead of duplicating)
 * and a small busy-time parser for ICS feed calendars (the no-OAuth fallback).
 */

import { wallTimeToUtc, isValidTimeZone } from "./tz.js";
import type { BusyInterval } from "./types.js";

export function icsEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/[,;]/g, (m) => `\\${m}`);
}

export function icsDate(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

/** Fold lines longer than 75 octets (RFC 5545 §3.1). */
function fold(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, "utf8") > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = "";
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

export type InviteInput = {
  uid: string;
  sequence: number;
  method: "REQUEST" | "CANCEL";
  startsAt: number;
  endsAt: number;
  createdAt: number;
  summary: string;
  description: string;
  location?: string | null;
  url?: string | null;
  organizer: { name: string; email?: string | null };
  attendee: { name: string; email: string };
};

export function buildInvite(i: InviteInput): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//InfiniBot//Scheduler//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${i.method}`,
    "BEGIN:VEVENT",
    `UID:${i.uid}`,
    `SEQUENCE:${i.sequence}`,
    `DTSTAMP:${icsDate(Date.now())}`,
    `CREATED:${icsDate(i.createdAt)}`,
    `DTSTART:${icsDate(i.startsAt)}`,
    `DTEND:${icsDate(i.endsAt)}`,
    `SUMMARY:${icsEscape(i.summary)}`,
    `DESCRIPTION:${icsEscape(i.description)}`,
    i.location ? `LOCATION:${icsEscape(i.location)}` : "",
    i.url ? `URL:${i.url}` : "",
    i.organizer.email
      ? `ORGANIZER;CN=${icsEscape(i.organizer.name)}:mailto:${i.organizer.email}`
      : "",
    `ATTENDEE;CN=${icsEscape(i.attendee.name)};ROLE=REQ-PARTICIPANT;RSVP=FALSE:mailto:${i.attendee.email}`,
    `STATUS:${i.method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`,
    "TRANSP:OPAQUE",
    i.method === "REQUEST"
      ? "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\nTRIGGER:-PT15M\r\nEND:VALARM"
      : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean);
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

// ── busy-time parsing for ICS feeds ─────────────────────────────────────────

type Prop = { name: string; params: Record<string, string>; value: string };

function unfold(text: string): string[] {
  return text
    .replace(/\r\n[ \t]/g, "")
    .replace(/\n[ \t]/g, "")
    .split(/\r?\n/);
}

function parseProp(line: string): Prop | null {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const head = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const p of head.slice(1)) {
    const [k, v] = p.split("=");
    if (k && v) params[k.toUpperCase()] = v.replace(/^"|"$/g, "");
  }
  return { name: head[0].toUpperCase(), params, value: line.slice(colon + 1) };
}

/** Parse an ICS date/date-time to epoch ms; floating times use `fallbackTz`. */
export function parseIcsTime(p: Prop, fallbackTz: string): { ms: number; allDay: boolean } | null {
  const v = p.value.trim();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  const tz = p.params.TZID && isValidTimeZone(p.params.TZID) ? p.params.TZID : fallbackTz;
  if (d || p.params.VALUE === "DATE") {
    if (!d) return null;
    const ms = wallTimeToUtc(`${d[1]}-${d[2]}-${d[3]}`, 0, tz);
    return ms == null ? null : { ms, allDay: true };
  }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!t) return null;
  if (t[7])
    return { ms: Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +(t[6] ?? 0)), allDay: false };
  const ms = wallTimeToUtc(`${t[1]}-${t[2]}-${t[3]}`, +t[4] * 60 + +t[5], tz);
  return ms == null ? null : { ms, allDay: false };
}

function parseDuration(v: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    v.trim(),
  );
  if (!m) return 0;
  const ms =
    (+(m[2] ?? 0) * 7 * 86400 +
      +(m[3] ?? 0) * 86400 +
      +(m[4] ?? 0) * 3600 +
      +(m[5] ?? 0) * 60 +
      +(m[6] ?? 0)) *
    1000;
  return m[1] === "-" ? -ms : ms;
}

const DAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/**
 * Busy intervals from an ICS feed within [from, to]. Handles UTC / TZID /
 * floating / all-day times, DURATION, TRANSP:TRANSPARENT and STATUS:CANCELLED,
 * EXDATE, RECURRENCE-ID overrides, and the common RRULEs (DAILY / WEEKLY with
 * BYDAY / MONTHLY / YEARLY, INTERVAL, COUNT, UNTIL). Anything it cannot expand
 * still blocks its first occurrence — conflict checks err on the side of busy.
 */
export function parseIcsBusy(
  text: string,
  from: number,
  to: number,
  fallbackTz = "UTC",
): BusyInterval[] {
  const lines = unfold(text);
  const events: Prop[][] = [];
  let cur: Prop[] | null = null;
  let depth = 0;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      cur = [];
      depth = 0;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("BEGIN:")) depth++;
    else if (line === "END:VEVENT") {
      events.push(cur);
      cur = null;
    } else if (line.startsWith("END:")) depth--;
    else if (depth === 0) {
      const p = parseProp(line);
      if (p) cur.push(p);
    }
  }
  const out: BusyInterval[] = [];
  const overridden = new Map<string, Set<number>>();
  for (const ev of events) {
    const uid = ev.find((p) => p.name === "UID")?.value ?? "";
    const rid = ev.find((p) => p.name === "RECURRENCE-ID");
    if (rid) {
      const t = parseIcsTime(rid, fallbackTz);
      if (t) overridden.set(uid, (overridden.get(uid) ?? new Set()).add(t.ms));
    }
  }
  for (const ev of events) {
    const get = (n: string) => ev.find((p) => p.name === n);
    if (get("TRANSP")?.value.trim() === "TRANSPARENT") continue;
    if (get("STATUS")?.value.trim() === "CANCELLED") continue;
    const ds = get("DTSTART");
    if (!ds) continue;
    const start = parseIcsTime(ds, fallbackTz);
    if (!start) continue;
    const de = get("DTEND");
    const end = de ? parseIcsTime(de, fallbackTz) : null;
    const durProp = get("DURATION");
    const length = end
      ? end.ms - start.ms
      : durProp
        ? parseDuration(durProp.value)
        : start.allDay
          ? 86_400_000
          : 0;
    if (length <= 0) continue;
    const uid = get("UID")?.value ?? "";
    const isOverride = Boolean(get("RECURRENCE-ID"));
    const exdates = new Set<number>();
    for (const p of ev.filter((x) => x.name === "EXDATE"))
      for (const v of p.value.split(",")) {
        const t = parseIcsTime({ ...p, value: v }, fallbackTz);
        if (t) exdates.add(t.ms);
      }
    for (const ms of isOverride ? [] : (overridden.get(uid) ?? [])) exdates.add(ms);
    const rrule = get("RRULE");
    const starts =
      rrule && !isOverride ? expandRule(rrule.value, start.ms, ds, fallbackTz, to) : [start.ms];
    for (const s of starts) {
      if (exdates.has(s)) continue;
      if (s < to && s + length > from) out.push({ start: s, end: s + length });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function expandRule(
  rule: string,
  firstMs: number,
  ds: Prop,
  fallbackTz: string,
  to: number,
): number[] {
  const r: Record<string, string> = {};
  for (const part of rule.split(";")) {
    const [k, v] = part.split("=");
    if (k && v) r[k.toUpperCase()] = v;
  }
  const freq = r.FREQ;
  const interval = Math.max(1, Number(r.INTERVAL ?? 1) || 1);
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  let until = Infinity;
  if (r.UNTIL) {
    const u = parseIcsTime({ name: "UNTIL", params: {}, value: r.UNTIL }, fallbackTz);
    if (u) until = u.ms + (u.allDay ? 86_400_000 - 1 : 0);
  }
  const tz =
    ds.params.TZID && isValidTimeZone(ds.params.TZID)
      ? ds.params.TZID
      : ds.value.endsWith("Z")
        ? "UTC"
        : fallbackTz;
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(firstMs)).map((p) => [p.type, p.value]),
  );
  const baseDate = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const byday = r.BYDAY
    ? r.BYDAY.split(",")
        .map((d) => DAY_CODES.indexOf(d.slice(-2)))
        .filter((d) => d >= 0)
    : [];
  const out: number[] = [];
  const limit = Math.min(until, to);
  const add = (date: string) => {
    const ms = wallTimeToUtc(date, minutes, tz);
    if (ms != null && ms >= firstMs && ms <= limit) out.push(ms);
  };
  const [y0, m0, d0] = baseDate.split("-").map(Number);
  const iso = (y: number, m: number, d: number) =>
    new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return [firstMs];
  for (let i = 0; out.length < count && i < 2000; i++) {
    if (freq === "DAILY") {
      const date = iso(y0, m0 - 1, d0 + i * interval);
      if (Date.parse(date) > limit + 86_400_000) break;
      add(date);
    } else if (freq === "WEEKLY") {
      const weekStart = d0 - new Date(Date.UTC(y0, m0 - 1, d0)).getUTCDay() + i * 7 * interval;
      if (Date.UTC(y0, m0 - 1, weekStart) > limit + 86_400_000) break;
      const days = byday.length ? byday : [new Date(Date.UTC(y0, m0 - 1, d0)).getUTCDay()];
      for (const wd of [...days].sort()) {
        if (out.length >= count) break;
        add(iso(y0, m0 - 1, weekStart + wd));
      }
    } else if (freq === "MONTHLY") {
      const t = new Date(Date.UTC(y0, m0 - 1 + i * interval, d0));
      if (t.getUTCDate() !== d0) continue; // e.g. the 31st in a short month
      if (t.getTime() > limit + 86_400_000) break;
      add(t.toISOString().slice(0, 10));
    } else {
      const t = new Date(Date.UTC(y0 + i * interval, m0 - 1, d0));
      if (t.getTime() > limit + 86_400_000) break;
      add(t.toISOString().slice(0, 10));
    }
  }
  return out;
}
