/**
 * Two pages the panel shows in an iframe: one component on its own, and the
 * motion board (every entrance and hover preset playing on a small example).
 * Compiled by build-worker against the UI Forge kit, cached per style.
 */
export const PREVIEW_ENTRY = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { installEntrances } from '@/kit/motion/entrance';
import { installHover } from '@/kit/motion/hover';
import Section from 'ib-src/section.tsx';
const BLEED = __BLEED__;
class Guard extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { parent.postMessage({ type: 'ib-library:preview-error', message: String(err && err.message) }, '*'); }
  render() { return this.state.err ? null : this.props.children; }
}
const el = document.getElementById('stage');
createRoot(el).render(<Guard><div className={BLEED ? 'ib-lib-bleed' : 'ib-lib-box'}><Section /></div></Guard>);
document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a) e.preventDefault(); }, true);
installHover(); setTimeout(() => { installEntrances(); parent.postMessage({ type: 'ib-library:preview-ready', height: document.documentElement.scrollHeight }, '*'); }, 120);
`;

/** What each entrance looks like, in plain words (the kit describes how it is built). */
export const ENTRANCE_TEXT: Record<string, string> = {
  "fade-up": "Rises gently into place.",
  "fade-in": "Quietly appears. The calmest one.",
  "blur-in": "Starts soft, then turns sharp.",
  "mask-reveal": "Slides up from behind an edge.",
  "wipe-left": "Uncovers from left to right.",
  "wipe-right": "Uncovers from right to left.",
  "wipe-diagonal": "Uncovers from corner to corner.",
  "circle-reveal": "Opens as a circle from the middle.",
  "split-words": "Words rise one after another.",
  "split-chars": "Letters drop in one by one.",
  "split-lines": "Lines of text rise in turn.",
  "stagger-grid": "Items appear in a wave.",
  "stagger-list": "Rows slide in one by one.",
  "scale-anchor": "Grows out of its corner.",
  "scale-pop": "Pops in with a small bounce.",
  "draw-svg": "The line draws itself.",
  "counter-roll": "The number counts up.",
  "parallax-rise": "A long, slow rise.",
  "flip-x": "Flips up like a card.",
  "tilt-in": "Swings in from a slight angle.",
  typewriter: "Types itself with a cursor.",
  "highlight-sweep": "A marker sweeps behind the text.",
  "slide-left": "Slides in from the left.",
  "slide-right": "Slides in from the right.",
  "zoom-settle": "Starts close, then eases back.",
  curtain: "A coloured bar passes to reveal it.",
  "underline-draw": "A line draws under the text.",
  "glow-in": "Appears with a soft glow.",
  "skew-rise": "Rises while it straightens.",
  "tracking-in": "Wide letters move together.",
  "chart-grow": "Bars grow from the bottom.",
  "rotate-soft": "Appears with a tiny turn.",
};

/** "Clip wipe →" reads better as "Clip wipe right". */
export const presetName = (name: string): string => name.replace("→", "right").replace("←", "left");

export const MOTION_ENTRY = String.raw`
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, ArrowUpRight, Bell, Check, Compass, Home, Layers, LineChart, Play, RotateCcw, Search, Settings, Sparkles, Star, TrendingUp, Zap } from 'lucide-react';
import { AvatarStack, Button, HoverText, IconTile, PillBarChart, Sparkline, sceneFor } from '@/kit';
import { ENTRANCES } from '@/kit/motion/entrance/pick.mjs';
import { installEntrances } from '@/kit/motion/entrance';
import { installHover, resolveHovers } from '@/kit/motion/hover';
import { CATALOGUE as HOVERS } from '@/kit/motion/hover/catalogue.mjs';

const still = matchMedia('(prefers-reduced-motion: reduce)');
const SVGROLE = ['svg', 'chart'];

function HoverDemo({ p, role }) {
  const hv = { 'data-hover': p.id, 'data-hover-role': role, 'data-hover-c': 'MotionBoard' };
  const has = (n) => (p.needs || []).includes(n);
  if (role === 'card' && has('stack')) return <div {...hv} className="relative mx-auto h-24 w-40">{[0, 1, 2].map((i) => <div key={i} className="absolute inset-0 rounded-card bg-surface p-3 shadow-card ring-1 ring-inset ring-line" style={{ zIndex: 3 - i, top: i * 7, scale: String(1 - i * .05) }}><p className="text-xs font-semibold">Review {i + 1}</p></div>)}</div>;
  if (role === 'card') return <div {...hv} className="relative rounded-card bg-surface p-4 shadow-card ring-1 ring-inset ring-line"><IconTile icon={Sparkles} hover="none" size={32} /><p className="mt-3 text-sm font-semibold">Fast setup</p><p className="mt-0.5 text-xs text-ink-muted">Ready in one afternoon.</p></div>;
  if (role === 'pricing') return <div {...hv} className="relative rounded-card bg-surface p-4 shadow-card ring-1 ring-inset ring-line"><div className="flex items-center justify-between text-xs font-semibold">Growth<span data-hv-part="badge" className="rounded-pill bg-accent/20 px-2 py-0.5 text-[10px]">Popular</span></div><p className="mt-1 font-display text-2xl font-semibold">$49</p><ul className="mt-2 space-y-1 text-[11px]">{['10 projects', 'Priority help'].map((f) => <li key={f} className="flex items-center gap-1.5"><Check size={12} />{f}</li>)}</ul></div>;
  if (role === 'button') { const icon = p.id === 'btn-icon-swap' ? Zap : undefined; return <div className="grid place-items-center"><Button hover={p.id} icon={icon} iconRight={icon ? undefined : ArrowRight}>Book a call</Button></div>; }
  if (role === 'nav' && has('rail')) return <nav className="mx-auto flex w-fit gap-1.5 rounded-panel bg-surface p-1.5 shadow-card ring-1 ring-inset ring-line">{[Home, Compass, LineChart].map((I, i) => <button key={i} type="button" {...hv} aria-label={['Home', 'Explore', 'Reports'][i]} className="grid h-10 w-10 place-items-center rounded-full text-ink-muted"><I size={17} /></button>)}</nav>;
  if (role === 'nav') return <nav className="mx-auto flex w-fit items-center rounded-panel bg-surface p-1 text-xs shadow-card ring-1 ring-inset ring-line">{['Work', 'Prices', 'Contact'].map((l) => <button key={l} type="button" {...hv} aria-label={l} className="flex h-9 items-center rounded-pill px-2.5 font-medium"><HoverText>{l}</HoverText></button>)}</nav>;
  if (role === 'link') return <p className="text-center text-sm text-ink-muted">Read the <a href="#" {...hv} className="inline-flex items-center gap-1 font-medium text-ink"><HoverText>full story</HoverText><ArrowUpRight size={14} /></a></p>;
  if (role === 'media' && has('avatars')) return <div className="grid place-items-center"><AvatarStack hover={p.id} names={['Ava Chen', 'Leo Park', 'Mia Ross', 'Sam Diaz']} size={38} /></div>;
  if (role === 'media') return <figure {...hv} className="relative mx-auto w-full overflow-hidden rounded-card"><div className="overflow-hidden rounded-card"><img src={sceneFor(p.id.length % 6)} alt="" className="aspect-[16/9] w-full object-cover" /></div>{has('video') && <span data-hv-part="play" className="absolute left-1/2 top-1/2 grid h-10 w-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-black"><Play size={15} fill="currentColor" /></span>}</figure>;
  if (role === 'stat' && has('bars')) return <div {...hv} className="rounded-card bg-surface p-3 shadow-card ring-1 ring-inset ring-line"><PillBarChart height={84} /></div>;
  if (role === 'stat') return <div {...hv} className="relative rounded-card bg-surface p-4 shadow-card ring-1 ring-inset ring-line"><div className="flex items-center justify-between text-[11px] text-ink-muted">Bookings<span data-hv-part="delta" className="inline-flex items-center gap-1 rounded-pill bg-success/15 px-1.5 py-0.5 font-semibold text-success"><TrendingUp size={10} />12%</span></div><p className="mt-1 font-display text-2xl font-semibold tabular-nums">48,920</p><div className="[&_svg]:w-full"><Sparkline data={[12, 18, 15, 24, 21, 30, 27, 36, 42]} height={30} width={180} /></div></div>;
  if (role === 'row') return <ul className="overflow-hidden rounded-card bg-surface shadow-card ring-1 ring-inset ring-line">{['Haircut', 'Colour', 'Styling'].map((t, i) => <li key={t} {...hv} className="flex items-center gap-2 border-b border-line/60 px-3 py-2 text-xs last:border-0"><span className="font-medium">{t}</span><span className="ml-auto pr-4 text-ink-muted">{[40, 90, 35][i]} min</span></li>)}</ul>;
  if (role === 'icon') return <div className="flex justify-center gap-3">{[Bell, Settings, Star].map((I, i) => <span key={i} {...hv} className="relative inline-grid h-11 w-11 place-items-center rounded-tile bg-brand/12 text-brand"><I size={20} /></span>)}</div>;
  if (role === 'input' && p.id === 'toggle-squish') return <div className="grid place-items-center"><button type="button" {...hv} aria-label="Example switch" className="relative h-8 w-14 rounded-pill bg-brand p-1"><span className="block h-6 w-6 translate-x-6 rounded-full bg-surface shadow-card" /></button></div>;
  if (role === 'input' && /chip|fill/.test(p.id)) return <div className="flex justify-center gap-2">{['Design', 'Build'].map((c) => <button key={c} type="button" {...hv} className="relative h-9 rounded-pill bg-surface px-3 text-xs font-medium ring-1 ring-inset ring-line">{c}</button>)}</div>;
  return <label {...hv} className="relative flex h-11 items-center gap-2 rounded-tile bg-surface px-3 ring-1 ring-inset ring-line"><Search size={14} className="text-ink-muted" /><input aria-label="Example field" className="w-full min-w-0 bg-transparent text-xs outline-none" placeholder="Search" /></label>;
}

const ABOUT = ${JSON.stringify(ENTRANCE_TEXT)};
const DEMOS = [[Layers, 'Fast setup', 'Ready in one afternoon.'], [Star, 'Loved by guests', 'Rated 4.9 this year.'], [Bell, 'Never miss one', 'We remind you in time.'], [Zap, 'Quick replies', 'Answers in a minute.'], [Compass, 'Find your way', 'Clear steps, no guessing.']];
function EntDemo({ p }) {
  const demo = DEMOS[ENTRANCES.findIndex((x) => x.id === p.id) % DEMOS.length] || DEMOS[0];
  const DemoIcon = demo[0];
  const a = { 'data-ent': p.id };
  const r = p.roles;
  if (p.js === 'draw' || r.every((x) => SVGROLE.includes(x))) return <svg {...a} viewBox="0 0 200 90" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="mx-auto h-24 w-full text-brand"><path d="M8 76 C 40 70 52 34 84 42 S 130 62 150 28 S 180 14 192 12" /><path d="M8 84 H192" strokeWidth="1.5" opacity=".4" /></svg>;
  if (p.js === 'count') return <p {...a} className="text-center font-display text-4xl font-semibold tabular-nums">12,480</p>;
  if (p.js === 'stagger') return <div {...a} className="grid grid-cols-3 gap-2">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-11 rounded-tile bg-surface shadow-card ring-1 ring-inset ring-line"><span className="m-2 block h-1.5 w-1/2 rounded-full bg-brand/70" /></div>)}</div>;
  if (r[0] === 'heading' || r.every((x) => x === 'heading' || x === 'text')) return <p {...a} className="text-center font-display text-2xl font-semibold leading-tight tracking-tight">Made with care</p>;
  if (r[0] === 'media') return <div {...a} className="overflow-hidden rounded-card"><img src={sceneFor(p.id.length % 6)} alt="" className="aspect-[16/9] w-full object-cover" /></div>;
  if (r[0] === 'button') return <div className="grid place-items-center"><span {...a} className="inline-flex h-11 items-center rounded-pill bg-brand px-5 text-sm font-semibold text-brand-ink">Book a call</span></div>;
  return <div {...a} className="rounded-card bg-surface p-4 shadow-card ring-1 ring-inset ring-line"><span className="grid h-8 w-8 place-items-center rounded-tile bg-brand/12 text-brand"><DemoIcon size={16} /></span><p className="mt-3 text-sm font-semibold">{demo[1]}</p><p className="mt-0.5 text-xs text-ink-muted">{demo[2]}</p></div>;
}

function Tile({ p, kind, role, on, pick, calm }) {
  const [n, setN] = useState(0);
  const host = useRef(null);
  const replay = () => { if (kind === 'entrance' && !calm) { setN((v) => v + 1); } };
  useEffect(() => { installEntrances(); resolveHovers(); }, [n]);
  return (
    <div ref={host} data-tile={p.id} onMouseEnter={replay}
      style={{ borderRadius: 16, overflow: 'hidden', background: 'linear-gradient(180deg, rgba(255,255,255,.075), rgba(255,255,255,.03))', boxShadow: on ? '0 0 0 2px #f2c14e, 0 12px 28px -8px rgba(0,0,0,.6)' : 'inset 0 0 0 1px rgba(255,255,255,.1), 0 12px 28px -8px rgba(0,0,0,.5)' }} className="group relative flex flex-col text-left transition-shadow">
      <div className="grid h-36 items-center overflow-hidden bg-canvas px-4 text-ink" style={{ margin: 6, borderRadius: 11 }}><div key={n} className="w-full min-w-0">{kind === 'hover' ? <HoverDemo p={p} role={role} /> : <EntDemo p={p} />}</div></div>
      <button type="button" data-hover="none" onClick={() => pick(p.id, role)} aria-pressed={on} style={{ color: '#f4f1ea', fontFamily: 'Inter, system-ui, sans-serif' }} className="mt-auto flex min-h-[60px] w-full items-center gap-2 px-3 pb-2.5 pt-1 text-left">
        <span className="min-w-0 flex-1"><span className="block text-[13px] font-semibold leading-snug">{p.name.replace('→', 'right').replace('←', 'left').replace('↑', 'up').replace('↓', 'down')}</span><span className="mt-0.5 text-[12px] leading-snug" style={{ color: 'rgba(244,241,234,.72)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{ABOUT[p.id] || p.desc || { subtle: 'Quiet', medium: 'Balanced', bold: 'Eye-catching' }[p.intensity]}</span></span>
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full" style={on ? { background: '#f2c14e', color: '#1a1305' } : { color: '#f4f1ea', background: 'rgba(255,255,255,.07)', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.2)' }}>{on ? <Check size={14} /> : kind === 'entrance' ? <RotateCcw size={12} /> : <ArrowRight size={12} />}</span>
      </button>
    </div>
  );
}

function Board() {
  const [f, setF] = useState({ kind: 'entrance', role: 'all', level: 'all', pick: null });
  const [calm, setCalm] = useState(still.matches);
  useEffect(() => {
    const on = (e) => { if (e.source === parent && e.data && e.data.type === 'ib-library:motion') setF((c) => ({ ...c, ...e.data.filter })); };
    const m = () => setCalm(still.matches);
    addEventListener('message', on); still.addEventListener('change', m);
    parent.postMessage({ type: 'ib-library:motion-ready' }, '*');
    return () => { removeEventListener('message', on); still.removeEventListener('change', m); };
  }, []);
  const list = useMemo(() => (f.kind === 'hover' ? HOVERS : ENTRANCES).filter((p) => p.id !== 'none' && (f.role === 'all' || p.roles.includes(f.role)) && (f.level === 'all' || p.intensity === f.level)), [f.kind, f.role, f.level]);
  useEffect(() => { scrollTo(0, 0); resolveHovers(); installEntrances(); }, [f.kind, f.role, f.level]);
  useEffect(() => { if (!f.pick) return; const t = document.querySelector('[data-tile="' + f.pick + '"]'); if (t) t.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' }); }, [f.pick]);
  const pick = (id, role) => { setF((c) => ({ ...c, pick: id })); parent.postMessage({ type: 'ib-library:motion-pick', kind: f.kind, id, role }, '*'); };
  return (
    <div className="p-3" style={{ minHeight: '100vh', background: '#0d0c0b' }}>
      {calm && <p className="mb-3 rounded-tile px-3 py-2 text-xs" style={{ color: 'rgba(244,241,234,.8)', background: 'rgba(255,255,255,.06)' }}>Your device asks for less motion, so you see the still version. Visitors with the same setting see it too.</p>}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,158px),1fr))' }}>
        {list.map((p) => <Tile key={f.kind + p.id} p={p} kind={f.kind} role={f.role !== 'all' ? f.role : p.roles[0]} on={f.pick === p.id} pick={pick} calm={calm} />)}
      </div>
      {!list.length && <p className="p-8 text-center text-sm text-ink-muted">Nothing matches these filters.</p>}
    </div>
  );
}
document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a) e.preventDefault(); }, true);
// Presets that start fully clipped can be missed by the browser's visibility check: show them once they are on screen.
const waiting = new Map();
setInterval(() => { for (const el of document.querySelectorAll('[data-ent]:not([data-entered])')) { const r = el.getBoundingClientRect(); if (r.width && r.top < innerHeight * .92 && r.bottom > 0) { const t = waiting.get(el) || Date.now(); waiting.set(el, t); if (Date.now() - t > 500) { el.setAttribute('data-entered', ''); waiting.delete(el); } } } }, 250);
createRoot(document.getElementById('stage')).render(<Board />);
installHover();
`;
