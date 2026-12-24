/**
 * Browser runtime compiled into `ib-library/library.js`. It mounts the inserted
 * sections at their place on the page, plays entrance / hover motion (kit
 * runtimes, which show a still version when the visitor prefers reduced motion),
 * swaps images and lists photo credits. Kept as a string because it is bundled
 * by esbuild against the UI Forge kit, not by the gateway's own tsc build.
 */
export const LIBRARY_RUNTIME = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { installEntrances } from '@/kit/motion/entrance';
import { installHover, resolveHovers } from '@/kit/motion/hover';

const ROLE_TARGETS = {
  card: 'article,li[class],[class*="card" i],[class*="tile" i],[class*="feature" i]',
  pricing: 'article,[class*="plan" i],[class*="pricing" i] > *,[class*="card" i]',
  button: 'button,[role="button"],a[class*="btn" i],a[class*="button" i],a[class*="cta" i],input[type="submit"]',
  nav: 'nav a,nav button,header a', link: 'p a,li a,footer a,a', media: 'figure,picture,[class*="media" i],[class*="image" i],a:has(> img),div:has(> img)',
  stat: '[class*="stat" i],[class*="metric" i],[class*="kpi" i]', row: 'tr,[role="row"],li', icon: '[class*="icon" i]', input: 'label:has(input),[class*="field" i],input,textarea',
};
const HEAD_ROLES = ['heading', 'text'];

function pagePath() {
  const script = document.querySelector('script[data-ib-library]');
  if (script && script.dataset.ibPage) return script.dataset.ibPage;
  let p = location.pathname;
  const base = document.querySelector('base');
  if (base) { const b = new URL(base.href).pathname; if (p.startsWith(b)) p = '/' + p.slice(b.length); }
  return norm(p);
}
const norm = (p) => (p || '/').replace(/index\.html?$/i, '').replace(/(.)\/+$/, '$1') || '/';
const q = (sel) => { try { const el = document.querySelector(sel); return el && !el.closest('.ib-lib') ? el : null; } catch { return null; } };

function place(node, anchor) {
  if (anchor && anchor.selector && (anchor.mode === 'before' || anchor.mode === 'after')) {
    const lib = anchor.selector.match(/\[data-ib-item="([^"]+)"\]/);
    const target = lib ? document.querySelector(anchor.selector) : q(anchor.selector);
    if (target && target.parentNode) { target.parentNode.insertBefore(node, anchor.mode === 'before' ? target : target.nextSibling); return true; }
  }
  if (anchor && anchor.mode === 'start') { const main = document.querySelector('main'); const host = main && main.parentElement ? main.parentElement : document.body; host.insertBefore(node, main || host.firstChild); return true; }
  const foots = [...document.querySelectorAll('footer')].filter((f) => !f.closest('.ib-lib') && !f.parentElement.closest('article,section,blockquote'));
  const foot = foots[foots.length - 1];
  if (foot) { foot.parentNode.insertBefore(node, foot); return true; }
  const scripts = document.body.querySelector(':scope > script');
  const root = document.querySelector('main')?.parentElement ?? document.body;
  if (root === document.body && scripts) root.insertBefore(node, scripts); else root.appendChild(node);
  return true;
}

function motionTargets(el, role) {
  const tagged = [...el.querySelectorAll('[data-hover-role="' + role + '"]')];
  if (tagged.length) return tagged;
  const sel = ROLE_TARGETS[role]; if (!sel) return [el];
  if (el.matches(sel)) return [el];
  const all = [...el.querySelectorAll(sel)].filter((n) => role === 'link' || !n.parentElement.closest(sel) || n.parentElement.closest(sel) === el);
  return all.length ? all.slice(0, 60) : [el];
}
function applyHover(el, hover) {
  if (!hover) return;
  for (const t of motionTargets(el, hover.role)) { t.setAttribute('data-hover', hover.id); t.setAttribute('data-hover-role', hover.role); if (!t.closest('.ib-lib')) t.setAttribute('data-ib-motion', ''); }
}
function applyEntrance(el, id) {
  if (!id) return;
  const preset = ENT[id]; const roles = preset ? preset.roles : [];
  let targets = [el];
  if (roles.length && roles.every((r) => HEAD_ROLES.includes(r) || r === 'button')) targets = el.matches('h1,h2,h3,p') ? [el] : [...el.querySelectorAll('h1,h2')].slice(0, 2);
  else if (preset && preset.js === 'stagger') { const grid = [...el.querySelectorAll('*')].find((n) => n.children.length >= 3 && /grid|flex/.test(getComputedStyle(n).display) && n.clientWidth > el.clientWidth * .5); targets = [grid || el]; }
  else if (preset && preset.js === 'count') targets = [...el.querySelectorAll('.tabular-nums,[class*="stat" i] strong,[class*="stat" i] b')].filter((n) => !n.children.length).slice(0, 8);
  else if (preset && preset.js === 'draw') targets = [...el.querySelectorAll('svg')].slice(0, 4);
  if (!targets.length) targets = [el];
  for (const t of targets) { if (t.getAttribute('data-ent') === id) continue; t.setAttribute('data-ent', id); t.removeAttribute('data-entered'); t.removeAttribute('data-ent-seen'); if (!t.closest('.ib-lib')) t.setAttribute('data-ib-motion', ''); }
}

class Guard extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { console.error('[ib-library] ' + this.props.name + ': ' + (err && err.message)); }
  render() { return this.state.err ? null : this.props.children; }
}

const live = new Map();
let page = null;
function mountItems() {
  page = pagePath();
  const want = MANIFEST.items.filter((it) => norm(it.page) === page);
  for (const [id, m] of live) if (!want.some((w) => w.id === id)) { m.root.unmount(); m.node.remove(); live.delete(id); }
  for (const it of want) {
    const cur = live.get(it.id);
    if (cur && cur.node.isConnected) continue;
    if (cur) { place(cur.node, it.anchor); continue; }
    const node = document.createElement('section');
    node.className = 'ib-lib'; node.dataset.ibItem = it.id; node.dataset.component = it.name; node.setAttribute('aria-label', it.name);
    place(node, it.anchor);
    const root = createRoot(node);
    live.set(it.id, { root, node });
    const C = COMPONENTS[it.id];
    root.render(React.createElement(Guard, { name: it.name }, React.createElement('div', { className: it.bleed ? 'ib-lib-bleed' : 'ib-lib-box' }, C ? React.createElement(C) : null)));
    // React paints asynchronously: motion goes on once the section's own DOM exists.
    requestAnimationFrame(() => setTimeout(() => { if (it.hover) applyHover(node.firstElementChild || node, it.hover); if (it.entrance) applyEntrance(node.firstElementChild || node, it.entrance); resolveHovers(); installEntrances(); }, 30));
  }
}
function decorate() {
  for (const m of MANIFEST.motions) { if (norm(m.page) !== page) continue; const el = q(m.selector); if (!el || el.dataset.ibMotionDone === m.id) continue; el.dataset.ibMotionDone = m.id; applyHover(el, m.hover); applyEntrance(el, m.entrance); }
  for (const s of MANIFEST.swaps) {
    if (norm(s.page) !== page) continue; const el = q(s.selector); if (!el) continue; const src = BASE + s.src;
    if (el.tagName === 'IMG') { if (el.getAttribute('src') !== src) { el.removeAttribute('srcset'); el.src = src; if (s.alt) el.alt = s.alt; } }
    else if (!el.style.backgroundImage.includes(s.src)) { el.style.backgroundImage = 'url("' + src + '")'; el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center'; }
  }
}
function credits() {
  const list = MANIFEST.credits.filter((c) => c.required);
  let box = document.querySelector('.ib-lib-credits');
  if (!list.length) { if (box) box.remove(); return; }
  if (box && box.isConnected) return;
  box = document.createElement('details'); box.className = 'ib-lib-credits';
  const s = document.createElement('summary'); s.textContent = 'Photo credits'; box.appendChild(s);
  const ul = document.createElement('ul');
  for (const c of list) {
    const li = document.createElement('li');
    const a = document.createElement(c.landing ? 'a' : 'span'); a.textContent = (c.title || 'Photo'); if (c.landing) { a.href = c.landing; a.target = '_blank'; a.rel = 'noopener'; }
    const l = document.createElement(c.licenceUrl ? 'a' : 'span'); l.textContent = 'CC BY'; if (c.licenceUrl) { l.href = c.licenceUrl; l.target = '_blank'; l.rel = 'noopener license'; }
    li.append(a, ' by ' + (c.creator || 'unknown') + ', ', l); ul.appendChild(li);
  }
  box.appendChild(ul); document.body.appendChild(box);
}

// Presets that start fully clipped can be missed by the browser's visibility check: show them once they are on screen.
const waiting = new Map();
setInterval(() => { for (const el of document.querySelectorAll('[data-ent]:not([data-entered])')) { const r = el.getBoundingClientRect(); if (r.width && r.top < innerHeight * .92 && r.bottom > 0) { const t = waiting.get(el) || Date.now(); waiting.set(el, t); if (Date.now() - t > 500) { el.setAttribute('data-entered', ''); waiting.delete(el); } } } }, 250);

function start() {
  if (THEME && !document.documentElement.dataset.hoverStyle) document.documentElement.dataset.hoverStyle = THEME.id;
  const run = () => { mountItems(); decorate(); credits(); resolveHovers(); installEntrances(); };
  run();
  // Single-page apps re-render or change route: put sections back where they belong.
  let t = 0; const again = () => { clearTimeout(t); t = setTimeout(() => { const lost = [...live.values()].some((m) => !m.node.isConnected); if (lost || pagePath() !== page || MANIFEST.motions.length || MANIFEST.swaps.length) run(); }, 60); };
  new MutationObserver((ms) => { if (ms.some((m) => !(m.target instanceof Element && m.target.closest('.ib-lib')))) again(); }).observe(document.body, { childList: true, subtree: true });
  addEventListener('popstate', again);
  installHover();
}
// A framework app paints after this script: wait for its first content so the place on the page exists.
function boot(n) {
  const root = document.querySelector('#root,#app,#__next');
  if (root && !root.children.length && n < 100) { setTimeout(() => boot(n + 1), 50); return; }
  start();
}
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', () => boot(0)); else boot(0);
`;

/** Standard block for a single photo ("Add as a section"). Text lives in the generated section file. */
export const IMAGE_SECTION = String.raw`
import React from 'react';
export function PhotoSection({ src, alt, title, text }) {
  return (
    <figure className="relative overflow-hidden rounded-panel shadow-float">
      <img src={src} alt={alt} loading="lazy" className="block aspect-[16/9] w-full object-cover" />
      {(title || text) && (
        <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/40 to-transparent p-6 pt-24 sm:p-10 sm:pt-32">
          {title && <h2 className="max-w-2xl font-display text-2xl font-semibold leading-tight tracking-tight text-white sm:text-4xl">{title}</h2>}
          {text && <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">{text}</p>}
        </figcaption>
      )}
    </figure>
  );
}
`;
