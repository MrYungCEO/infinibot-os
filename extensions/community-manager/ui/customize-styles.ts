/**
 * Styles for the Customize tab, community switcher and template picker (light DOM, injected
 * once, everything under `.cmx` / `.cmc`). Builds on the tokens in styles.ts.
 */

const CSS = `
.cmc { display:flex; flex-direction:column; gap:14px; min-width:0; }
.cmc-hero { display:flex; align-items:center; gap:14px; flex-wrap:wrap; padding:14px 16px; }
.cmc-hero-b { display:flex; gap:12px; align-items:center; flex:1 1 320px; min-width:0; }
.cmc-hero-icon { width:40px; height:40px; border-radius:12px; display:grid; place-items:center; flex-shrink:0; color: var(--cmx-gold);
  background: color-mix(in srgb, var(--cmx-gold) 12%, transparent); border:1px solid var(--cmx-line-gold); }
.cmc-hero-icon svg { width:20px; height:20px; }
.cmc-hero h2 { margin:0; font-size:16px; font-weight:700; }
.cmc-hero p { margin:2px 0 0; font-size:12.5px; color: var(--cmx-dim); line-height:1.45; }
.cmc-template { flex:0 1 240px; display:flex; flex-direction:column; gap:4px; }
.cmc-layout { display:grid; grid-template-columns: 220px minmax(0,1fr); gap:14px; align-items:start; }
.cmc-nav { display:flex; flex-direction:column; gap:4px; position:sticky; top:8px; padding:6px; border-radius: var(--cmx-radius);
  background: var(--cmx-glass), var(--cmx-panel); border:1px solid var(--cmx-line); }
.cmc-nav-b { appearance:none; display:flex; gap:10px; align-items:center; text-align:left; padding:9px 10px; border-radius:10px; border:1px solid transparent;
  background:transparent; color: var(--cmx-dim); cursor:pointer; min-height:44px; }
.cmc-nav-b svg { width:16px; height:16px; flex-shrink:0; }
.cmc-nav-b span { display:flex; flex-direction:column; min-width:0; }
.cmc-nav-b b { font-size:13px; color: var(--cmx-text); font-weight:600; }
.cmc-nav-b small { font-size:11px; color: var(--cmx-faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.cmc-nav-b:hover { background: rgba(255,255,255,.04); }
.cmc-nav-b.on { border-color: var(--cmx-line-gold); background: color-mix(in srgb, var(--cmx-gold) 9%, transparent); color: var(--cmx-gold); }
.cmc-body { display:flex; flex-direction:column; gap:12px; min-width:0; }
.cmc-panel .cmx-panel-b { display:flex; flex-direction:column; gap:12px; }
.cmc-panel label { display:flex; flex-direction:column; gap:5px; min-width:0; }
.cmc-sub { margin:0; font-size:12.5px; color: var(--cmx-dim); line-height:1.5; }
.cmc-offers { display:flex; flex-direction:column; gap:10px; }
.cmc-offer { display:flex; flex-direction:column; gap:10px; padding:12px; border-radius:12px; border:1px solid var(--cmx-line);
  background: rgba(255,255,255,.025); }
.cmc-offer-h { display:flex; gap:8px; align-items:center; }
.cmc-offer-h .grow, .cmx-row .grow { flex:1 1 auto; min-width:0; }
.cmc-offer-name { font-weight:700; flex:1 1 auto; min-width:0; }
.cmc-id { font-size:11px; color: var(--cmx-faint); white-space:nowrap; }
.cmc-2 { display:grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap:10px; }
.cmc-3 { display:grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap:10px; }
.cmc-col { display:flex; flex-direction:column; gap:6px; }
.cmc-gates { display:flex; flex-wrap:wrap; gap:6px 14px; align-items:center; }
.cmc-panel label.cmc-check, label.cmc-check { flex-direction:row; align-items:center; gap:8px; font-size:13px; color: var(--cmx-text); cursor:pointer; min-height:32px; }
.cmc-check input { width:16px; height:16px; accent-color: var(--cmx-gold); flex-shrink:0; }
.cmc-chips { display:flex; flex-wrap:wrap; gap:6px; }
.cmc-chips .cmx-chip { min-height:32px; padding:5px 12px; font-size:12.5px; }
.cmc-issues { margin:0; padding:8px 12px 8px 28px; border-radius:10px; border:1px solid color-mix(in srgb, var(--cmx-warn) 40%, transparent);
  background: color-mix(in srgb, var(--cmx-warn) 8%, transparent); font-size:12.5px; }
.cmc-pre { margin-top:4px; line-height:1.5; font-size:13px; }
.cmx-textarea.sm { min-height:60px; }
.cmx-textarea.tall { min-height:160px; }
.cmx-btn.ghost { background:transparent; border-color: var(--cmx-line); }
.cmc-struct { display:flex; flex-direction:column; gap:6px; }
.cmc-struct-row { display:grid; grid-template-columns: minmax(0,180px) minmax(0,1fr) auto; gap:10px; align-items:center; }
.cmc-struct-l { font-size:12.5px; color: var(--cmx-dim); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }

/* community switcher (header) */
.cmc-switch { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.cmc-switch .cmx-select { width:auto; min-width:160px; max-width:240px; min-height:36px; }
.cmc-new { display:grid; grid-template-columns: minmax(0,1fr) minmax(0,220px) auto auto; gap:8px; align-items:end; padding:12px 14px; }
.cmc-new label { display:flex; flex-direction:column; gap:4px; min-width:0; }
.cmc-new label.cmc-check { grid-column: 1 / -1; flex-direction:row; align-items:flex-start; gap:8px; font-size:13px; color: var(--cmx-text, inherit); }
.cmc-new label.cmc-check input { accent-color: var(--cmx-gold, #d4af37); margin-top:2px; }

/* template picker (wizard step 4) */
.cmx-templates { display:grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap:8px; }
.cmx-template { appearance:none; display:flex; flex-direction:column; gap:4px; text-align:left; padding:12px; border-radius:12px; cursor:pointer;
  border:1px solid var(--cmx-line); background: rgba(255,255,255,.025); color: var(--cmx-text); min-height:44px; }
.cmx-template b { font-size:13.5px; }
.cmx-template span { font-size:12px; color: var(--cmx-dim); line-height:1.4; }
.cmx-template small { font-size:11px; color: var(--cmx-faint); }
.cmx-template.sel { border-color: var(--cmx-line-gold); background: color-mix(in srgb, var(--cmx-gold) 9%, transparent); }
.cmx-template.sel b { color: var(--cmx-gold); }

@media (max-width: 900px) {
  .cmc-layout { grid-template-columns: 1fr; }
  .cmc-nav { position:static; flex-direction:row; overflow-x:auto; scrollbar-width:none; }
  .cmc-nav::-webkit-scrollbar { display:none; }
  .cmc-nav-b { flex:0 0 auto; }
  .cmc-nav-b small { display:none; }
}
@media (max-width: 720px) {
  .cmc-2, .cmc-3 { grid-template-columns: 1fr; }
  .cmc-struct-row { grid-template-columns: 1fr; gap:4px; }
  .cmc-new { grid-template-columns: 1fr; }
  .cmc-template { flex:1 1 100%; }
  .cmc-switch { width:100%; }
  .cmc-switch .cmx-select { flex:1 1 auto; max-width:none; }
}
`;

let injected = false;
export function ensureCustomizeStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  const style = document.createElement("style");
  style.id = "community-manager-customize-styles";
  style.textContent = CSS;
  document.head.appendChild(style);
}
