import { css } from "lit";

export const libraryStyles = css`
  :host { display: block; height: 100%; container-type: inline-size; }
  :host { --lib-text: color-mix(in srgb, var(--fx-fg) 90%, transparent); --lib-soft: color-mix(in srgb, var(--fx-fg) 78%, transparent); }
  .lib { height: 100%; }
  button, a, input, select, summary { outline-offset: 2px; }
  :focus-visible { outline: 2px solid var(--fx-gold); }

  .lib { background-image: radial-gradient(70% 220px at 12% 0%, color-mix(in srgb, var(--fx-gold) 13%, transparent), transparent 100%); }
  .top { display: flex; align-items: center; gap: 8px; padding: 12px 12px 10px 16px; }
  .top h2 { margin: 0; font-size: 24px; line-height: 1.1; font-weight: 750; letter-spacing: -0.02em; width: fit-content; color: transparent; background: linear-gradient(100deg, var(--fx-fg) 35%, var(--fx-gold)); -webkit-background-clip: text; background-clip: text; }
  .top .ttl { flex: 1; min-width: 0; display: grid; gap: 3px; }
  .top .app { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--fx-gold); }
  .tabs { display: grid; grid-template-columns: repeat(4, 1fr); padding: 0 12px; border-bottom: 1px solid var(--fx-stroke); }
  .tabs button { height: 42px; display: flex; align-items: center; justify-content: center; gap: 7px; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; background: none; color: var(--lib-soft); font-size: 14.5px; font-weight: 600; cursor: pointer; }
  .tabs button svg { width: 15px; height: 15px; }
  .tabs button:hover { color: var(--fx-fg); }
  .tabs button[aria-selected="true"] { color: var(--fx-gold); border-bottom-color: var(--fx-gold); }
  .body { position: relative; flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
  .scroll { flex: 1 1 0; min-height: 0; overflow: auto; padding: 14px 16px 20px; scrollbar-width: thin; scrollbar-color: var(--fx-stroke-strong) transparent; overscroll-behavior: contain; }
  .scroll.flush { padding: 0; }
  .inner { padding: 14px 16px 20px; }
  .tools { display: grid; gap: 10px; padding: 14px 16px 12px; border-bottom: 1px solid var(--fx-stroke); }

  .btn { min-height: 36px; display: inline-flex; align-items: center; justify-content: center; gap: 7px; padding: 0 13px; border-radius: 10px; border: 1px solid var(--fx-stroke); background: rgba(255, 255, 255, 0.04); color: var(--fx-fg); font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap; text-decoration: none; transition: background 0.15s ease, border-color 0.15s ease; }
  .btn svg { width: 15px; height: 15px; }
  .btn:hover:not(:disabled) { border-color: var(--fx-stroke-strong); background: color-mix(in srgb, var(--fx-gold) 9%, transparent); }
  .btn:active:not(:disabled), .chip:active { transform: scale(0.97); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .btn.gold:disabled { color: var(--lib-soft); background: rgba(255, 255, 255, 0.06); border-color: var(--fx-stroke); opacity: 1; }
  .btn.gold:not(:disabled) { color: #1a1305; border-color: transparent; background: linear-gradient(180deg, #f9e3a0, var(--fx-gold)); }
  .btn.gold:hover:not(:disabled) { background: linear-gradient(180deg, #ffedb8, #f7d565); }
  .btn.icon { width: 36px; padding: 0; }
  .btn.quiet { border-color: transparent; background: none; color: var(--lib-soft); }
  .btn.quiet:hover:not(:disabled) { color: var(--fx-fg); }
  .link { border: 0; padding: 4px 0; background: none; color: var(--fx-gold); font-size: 13.5px; font-weight: 600; cursor: pointer; text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--fx-gold) 40%, transparent); text-underline-offset: 3px; }

  .search { position: relative; display: flex; gap: 8px; }
  .search > svg, .search .glass svg { position: absolute; left: 13px; top: 13px; width: 16px; height: 16px; color: var(--lib-soft); pointer-events: none; }
  .search input, .field { width: 100%; min-width: 0; height: 42px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--fx-stroke); background: rgba(0, 0, 0, 0.28); color: var(--fx-fg); font: 500 15px/1 inherit; font-family: inherit; }
  .search input { padding-left: 38px; }
  .search input::placeholder, .field::placeholder { color: color-mix(in srgb, var(--fx-fg) 55%, transparent); }
  .search input:focus, .field:focus { outline: none; border-color: var(--fx-gold); box-shadow: 0 0 0 3px color-mix(in srgb, var(--fx-gold) 16%, transparent); }

  .pick-one { appearance: none; min-width: 0; height: 38px; padding: 0 34px 0 13px; border-radius: 11px; border: 1px solid var(--fx-stroke); background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' fill='none' stroke='%23f2c14e' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 5 4 4 4-4'/%3E%3C/svg%3E") no-repeat right 12px center, rgba(255, 255, 255, 0.05); color: var(--fx-fg); font: 600 14px/1 inherit; font-family: inherit; cursor: pointer; text-overflow: ellipsis; }
  .pick-one:hover { border-color: var(--fx-stroke-strong); }
  .pick-one option { background: #16130c; color: #f4f1ea; }
  .sw { appearance: none; position: relative; flex: none; width: 38px; height: 22px; margin: 0; border-radius: 999px; border: 1px solid var(--fx-stroke-strong); background: rgba(255, 255, 255, 0.09); cursor: pointer; transition: background 0.16s ease; }
  .sw::after { content: ""; position: absolute; left: 2px; top: 2px; width: 16px; height: 16px; border-radius: 50%; background: #f4f1ea; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4); transition: transform 0.16s ease; }
  .sw:checked { background: var(--fx-gold); border-color: transparent; }
  .sw:checked::after { transform: translateX(16px); background: #1a1305; }
  .chips { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; margin: 0 -16px; padding: 0 16px; -webkit-mask: linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 34px), transparent); mask: linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 34px), transparent); }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: none; height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--fx-stroke); background: transparent; color: var(--lib-text); font-size: 14px; font-weight: 550; cursor: pointer; }
  .chip:hover { border-color: var(--fx-stroke-strong); }
  .chip.on { color: #1a1305; border-color: var(--fx-gold); background: var(--fx-gold); }

  .seg { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 3px; padding: 3px; border-radius: 12px; background: rgba(0, 0, 0, 0.28); border: 1px solid var(--fx-stroke); }
  .seg button { min-height: 32px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 10px; border: 0; border-radius: 9px; background: none; color: var(--lib-soft); font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap; }
  .seg button svg { width: 14px; height: 14px; }
  .seg button.on { color: var(--fx-gold); background: color-mix(in srgb, var(--fx-gold) 15%, transparent); }
  .row { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .row .grow { flex: 1; min-width: 0; }
  .label { font-size: 13.5px; color: var(--lib-soft); }
  .hint { margin: 0; font-size: 14px; line-height: 1.5; color: var(--lib-soft); }
  .clip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  h3 { margin: 0; font-size: 15.5px; font-weight: 650; letter-spacing: -0.005em; }

  /* styles */
  .brand { display: grid; gap: 12px; padding: 16px; margin-bottom: 18px; border-radius: 16px; border: 1px solid var(--fx-stroke-strong); background: radial-gradient(120% 160% at 100% 0%, color-mix(in srgb, var(--fx-gold) 16%, transparent), transparent 60%), rgba(255, 255, 255, 0.02); }
  .brand .dots { display: flex; gap: 7px; align-items: center; }
  .dot { width: 26px; height: 26px; border-radius: 50%; border: 1px solid rgba(255, 255, 255, 0.28); padding: 0; cursor: pointer; }
  .dot.on { outline: 2px solid var(--fx-fg); outline-offset: 2px; }
  .packs { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 14px; }
  .pack { position: relative; display: flex; flex-direction: column; border-radius: 16px; overflow: hidden; border: 1px solid var(--fx-stroke); background: linear-gradient(180deg, rgba(255, 255, 255, 0.075), rgba(255, 255, 255, 0.028)); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.13), 0 12px 28px -8px rgba(0, 0, 0, 0.5); transition: border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease; }
  .pack:hover, .comp:hover { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 18px 34px -10px rgba(0, 0, 0, 0.6); }
  .pack:hover { border-color: var(--fx-stroke-strong); transform: translateY(-2px); }
  .pack.on { border-color: var(--fx-gold); box-shadow: 0 0 0 1px var(--fx-gold); }
  .pack .shot { position: relative; display: block; width: 100%; aspect-ratio: 16 / 9.4; padding: 0; border: 0; overflow: hidden; cursor: pointer; background: #111; }
  /* The top left of the pack's preview page: its name in its own type, its colours, buttons and a card. */
  .pack .shot img { position: absolute; left: 0; top: 0; width: 197%; max-width: none; height: auto; margin-top: -4.4%; display: block; transform-origin: 0 0; transition: transform 0.35s ease; }
  .pack:hover .shot img { transform: scale(1.03); }
  .pack .tag { flex: none; display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px; border-radius: 999px; background: var(--fx-gold); color: #1a1305; font-size: 13px; font-weight: 700; }
  .pack .tag svg { width: 12px; height: 12px; }
  .pack .meta { display: grid; gap: 9px; padding: 12px; }
  .mini { position: absolute; inset: 0; display: grid; align-content: center; justify-items: start; gap: 7px; padding: 8px 13px; text-align: left; }
  .mini b { font-size: 17px; line-height: 1.1; letter-spacing: -0.02em; }
  .mini .sws, .mini .ctas { display: flex; gap: 5px; }
  .mini .sws i { width: 13px; height: 13px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.25); }
  .mini .ctas i { font-style: normal; padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .mini .card { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; width: 100%; padding: 7px 11px; border-radius: 10px; }
  .mini .card small { font-size: 11px; }
  .mini .card strong { font-size: 17px; }

  /* components */
  .scroll.flush > .inner { padding-bottom: 34px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 14px; }
  .comp { display: flex; flex-direction: column; border-radius: 16px; overflow: hidden; border: 1px solid var(--fx-stroke); background: linear-gradient(180deg, rgba(255, 255, 255, 0.075), rgba(255, 255, 255, 0.028)); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.13), 0 12px 28px -8px rgba(0, 0, 0, 0.5); transition: border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease; }
  .comp:hover { border-color: var(--fx-stroke-strong); transform: translateY(-2px); }
  .comp .meta strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.25; }
  .comp.wide { grid-column: 1 / -1; }
  .comp .shot { position: relative; display: block; width: 100%; aspect-ratio: 8 / 5; padding: 0; border: 0; background: #eef1ef; cursor: pointer; overflow: hidden; }
  .comp .shot img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 0.35s ease; }
  .comp:hover .shot img { transform: scale(1.025); }
  .comp .shot .peek { position: absolute; right: 9px; bottom: 9px; display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 999px; background: rgba(10, 10, 10, 0.82); color: #fff; font-size: 13px; font-weight: 600; opacity: 0; transition: opacity 0.15s ease; }
  .comp .shot .peek svg { width: 12px; height: 12px; }
  .comp:hover .peek, .shot:focus-visible .peek { opacity: 1; }
  .comp .meta { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 12px; }
  .comp .meta > div { flex: 1; min-width: 0; }
  .comp .meta strong { font-size: 14.5px; font-weight: 600; }
  .lic { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--lib-soft); }
  .lic svg { width: 12px; height: 12px; }
  .lic.warn { color: #ffcf8a; }

  /* where it goes */
  .place { display: grid; gap: 8px; padding: 10px 16px 12px; border-top: 1px solid var(--fx-stroke); background: rgba(0, 0, 0, 0.18); }

  /* live view */
  .sheet { position: absolute; inset: 0; z-index: 3; display: flex; flex-direction: column; background: var(--fx-glass-3, #0b0b0b); background-color: #0c0b0a; animation: lib-in 0.2s ease; }
  @keyframes lib-in { from { opacity: 0; transform: translateY(8px); } }
  .sheet-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--fx-stroke); }
  .sheet-head h3 { flex: 1; min-width: 0; }
  .stage { position: relative; flex: 1 1 0; min-height: 0; background: #fff; overflow: hidden; }
  .stage iframe { position: absolute; left: 0; top: 0; width: 1100px; border: 0; transform-origin: 0 0; }
  .stage .busy { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 12px; background: #0c0b0a; color: var(--lib-soft); font-size: 14.5px; }
  .sheet-foot { display: grid; gap: 10px; padding: 12px 16px 14px; border-top: 1px solid var(--fx-stroke); }
  .board { flex: 1 1 0; min-height: 0; width: 100%; border: 0; background: transparent; display: block; }

  /* photos */
  .shots { columns: 190px; column-gap: 12px; }
  .photo { position: relative; break-inside: avoid; margin: 0 0 12px; border-radius: 14px; overflow: hidden; border: 2px solid transparent; background: rgba(255, 255, 255, 0.04); }
  .photo.on { border-color: var(--fx-gold); }
  .photo button.pick { display: block; width: 100%; padding: 0; border: 0; background: none; cursor: pointer; }
  .photo img { display: block; width: 100%; height: auto; min-height: 90px; }
  .photo figcaption { position: absolute; left: 0; right: 0; bottom: 0; padding: 24px 10px 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 550; line-height: 1.4; color: #fff; background: linear-gradient(0deg, rgba(0, 0, 0, 0.82), rgba(0, 0, 0, 0.55) 60%, transparent); pointer-events: none; }
  .photo figcaption a { color: inherit; text-decoration: none; pointer-events: auto; }
  .photo figcaption a:hover, .photo figcaption a:focus-visible { text-decoration: underline; }
  .unchk { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; padding: 8px 12px; border-radius: 10px; font-size: 13.5px; color: var(--lib-text); background: color-mix(in srgb, var(--fx-gold) 8%, transparent); }
  .unchk svg { flex: none; width: 15px; height: 15px; color: var(--fx-gold); }
  .photo .ok { position: absolute; right: 8px; top: 8px; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 50%; background: var(--fx-gold); color: #1a1305; }
  .photo .ok svg { width: 15px; height: 15px; }
  .note { display: grid; gap: 10px; padding: 14px; border-radius: 14px; border: 1px solid var(--fx-stroke); background: rgba(255, 255, 255, 0.025); margin-bottom: 14px; }
  .note.act { border-color: var(--fx-stroke-strong); background: color-mix(in srgb, var(--fx-gold) 7%, transparent); }
  .slots { display: grid; gap: 10px; }
  .slot { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 12px; align-items: center; padding: 10px; border-radius: 14px; border: 1px solid var(--fx-stroke); background: rgba(255, 255, 255, 0.025); }
  .slot .frame { width: 96px; height: 72px; border-radius: 10px; overflow: hidden; display: grid; place-items: center; background: rgba(255, 255, 255, 0.05); color: var(--lib-soft); padding: 0; border: 0; }
  .slot .frame img { width: 100%; height: 100%; object-fit: cover; }
  .slot .frame svg { width: 20px; height: 20px; }
  .slot .field { height: 38px; font-size: 14.5px; }
  .keys { margin-top: 18px; padding: 0 14px; border-radius: 14px; border: 1px solid var(--fx-stroke); background: rgba(255, 255, 255, 0.03); }
  .keys summary { display: flex; align-items: center; gap: 10px; min-height: 46px; cursor: pointer; font-size: 14px; font-weight: 600; color: var(--lib-text); list-style: none; }
  .keys summary::-webkit-details-marker { display: none; }
  .keys summary .grow { flex: 1; }
  .keys summary svg { width: 16px; height: 16px; color: var(--fx-gold); transition: transform 0.16s ease; }
  .keys[open] summary svg:last-child { transform: rotate(180deg); }
  .keys[open] { padding-bottom: 14px; }
  .keys .row { margin-top: 8px; }

  /* in this app */
  .list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; margin: 10px 0 22px; padding: 0; list-style: none; }
  .list li { display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 14px; border-radius: 13px; border: 1px solid var(--fx-stroke); background: rgba(255, 255, 255, 0.025); }
  .list li > div { flex: 1; min-width: 0; }
  .list strong { display: block; font-size: 14.5px; font-weight: 600; }
  .list small { display: block; font-size: 13.5px; color: var(--lib-soft); }

  .toast { position: absolute; left: 12px; right: 12px; bottom: 12px; z-index: 6; display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 14px; border-radius: 14px; border: 1px solid var(--fx-stroke-strong); background: #16130c; color: var(--fx-fg); font-size: 14.5px; box-shadow: 0 18px 44px rgba(0, 0, 0, 0.5); animation: lib-in 0.2s ease; }
  .toast > span { flex: 1; min-width: 0; line-height: 1.4; }
  .toast.err { border-color: rgba(255, 107, 125, 0.5); background: #1d1012; }
  .toast svg { width: 16px; height: 16px; color: var(--fx-gold); }
  .toast.err > svg { color: var(--fx-red); }
  .center { margin: auto; padding: 32px 22px; max-width: 400px; display: grid; justify-items: center; gap: 12px; text-align: center; }
  .center .badge { width: 54px; height: 54px; display: grid; place-items: center; border-radius: 18px; border: 1px solid var(--fx-stroke-strong); color: var(--fx-gold); background: color-mix(in srgb, var(--fx-gold) 9%, transparent); }
  .center .badge svg { width: 24px; height: 24px; }
  .center h3 { font-size: 18px; }
  .skel { border-radius: 16px; background: linear-gradient(100deg, rgba(255, 255, 255, 0.06) 30%, rgba(255, 255, 255, 0.15) 50%, rgba(255, 255, 255, 0.06) 70%) 0 0 / 220% 100%; animation: lib-sk 1.4s linear infinite; }
  @keyframes lib-sk { to { background-position: -220% 0; } }
  .spin { width: 18px; height: 18px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--fx-gold) 25%, transparent); border-top-color: var(--fx-gold); animation: lib-spin 0.8s linear infinite; flex: none; }
  @keyframes lib-spin { to { transform: rotate(1turn); } }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }

  @media (max-width: 600px) {
    .top { padding: 6px 6px 4px 14px; }
    .top .ttl { gap: 1px; }
    .top .app { font-size: 11.5px; }
    .top h2 { font-size: 20px; }
    .label:has(.sw), .pick-one { min-height: 48px; }
    .pick-one { font-size: 16px; }
    .place:has(.where) { display: flex; align-items: center; gap: 12px; }
    .place:has(.where) .seg { flex: 1; min-width: 0; }
    .place .where { flex: none; font-size: 0; }
    .place .where::before { content: "Add at"; font-size: 14px; }
    .place:has(.link) { display: grid; gap: 4px; }
    .place.idle, .lvl { display: none; }
    .inner { padding: 12px 14px 18px; }
    .comp .shot { aspect-ratio: 16 / 9; }
    .tabs { padding: 0 6px; }
    .tabs button { height: 48px; gap: 5px; font-size: 14px; }
    .btn, .chip { min-height: 48px; }
    .btn.icon { width: 48px; }
    .chip { padding: 0 15px; }
    .seg button { min-height: 48px; padding: 0 6px; }
    .search input, .field, .slot .field { height: 48px; font-size: 16px; }
    .search > svg { top: 16px; }
    .grid, .packs { grid-template-columns: 1fr; }
    .shots { columns: 2; column-gap: 10px; }
    .tools { padding: 12px 14px; }
    .scroll { padding: 14px 14px 18px; }
    .dot { width: 48px; height: 48px; }
    .link { min-height: 48px; }
    .comp .shot .peek { opacity: 1; }
    .place { padding: 8px 14px 10px; }
  }
  @media (prefers-reduced-motion: reduce) { .comp, .comp .shot img, .pack, .pack .shot img, .btn, .sw, .sw::after { transition: none; } .pack:hover, .comp:hover, .comp:hover .shot img { transform: none; } .pack:hover .shot img { transform: none; } }
`;
