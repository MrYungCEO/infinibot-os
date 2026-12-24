import { css } from "lit";

/** Dark glass + gold, matching InfiniBot's premium surfaces. */
export const editorStyles = css`
  :host {
    --ed-gold: var(--g-primary, #e0b04a);
    --ed-gold-2: #e7c27a;
    --ed-ink: #f3ede1;
    --ed-dim: rgba(243, 237, 225, 0.74);
    --ed-line: rgba(255, 255, 255, 0.08);
    --ed-glass: rgba(14, 14, 18, 0.78);
    --ed-card: rgba(255, 255, 255, 0.035);
    display: flex;
    flex-direction: column;
    width: 404px;
    max-width: 100%;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    color: var(--ed-ink);
    font: 13px/1.4 Inter, system-ui, -apple-system, sans-serif;
    background:
      radial-gradient(120% 60% at 100% 0%, rgba(201, 162, 74, 0.1), transparent 60%),
      linear-gradient(180deg, rgba(20, 20, 26, 0.92), rgba(10, 10, 13, 0.94));
    border-left: 1px solid rgba(201, 162, 74, 0.22);
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    box-shadow: -18px 0 48px rgba(0, 0, 0, 0.45);
  }
  @media (max-width: 700px) {
    :host {
      width: 100%;
      border-left: 0;
      border-top: 1px solid rgba(201, 162, 74, 0.22);
      box-shadow: 0 -12px 32px rgba(0, 0, 0, 0.45);
    }
  }
  * { box-sizing: border-box; }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 14px 10px;
    border-bottom: 1px solid var(--ed-line);
  }
  .title { flex: 1; min-width: 0; }
  .title small { display: block; font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ed-gold); }
  .title input {
    width: 100%;
    background: transparent;
    border: 0;
    color: var(--ed-ink);
    font: 800 19px/1.25 Inter, system-ui, sans-serif;
    padding: 2px 0;
    outline: none;
    text-overflow: ellipsis;
  }
  .title input:focus { border-bottom: 1px solid var(--ed-gold); }
  .dirty {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 12px; color: var(--ed-gold-2);
    padding: 3px 8px; border-radius: 999px;
    background: rgba(201, 162, 74, 0.12); border: 1px solid rgba(201, 162, 74, 0.3);
    white-space: nowrap;
  }
  .dirty::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--ed-gold-2); box-shadow: 0 0 8px var(--ed-gold-2); }
  .saved { color: var(--ed-dim); background: transparent; border-color: var(--ed-line); }
  .saved::before { background: #34d399; box-shadow: none; }

  button, .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 34px; padding: 0 12px;
    border-radius: 10px; border: 1px solid var(--ed-line);
    background: var(--ed-card); color: var(--ed-ink);
    font: 500 12.5px/1 Inter, system-ui, sans-serif; cursor: pointer; white-space: nowrap;
    transition: background 0.15s, border-color 0.15s, transform 0.1s, color 0.15s;
  }
  button:hover:not(:disabled) { background: rgba(255, 255, 255, 0.07); border-color: rgba(201, 162, 74, 0.4); }
  button:active:not(:disabled) { transform: translateY(1px); }
  button:disabled { opacity: 0.38; cursor: default; }
  button.icon { width: 34px; padding: 0; }
  button.gold {
    background: linear-gradient(180deg, #e0b04a, #e0b04a);
    color: #17120a; border-color: rgba(255, 220, 140, 0.6); font-weight: 650;
    box-shadow: none;
  }
  button.gold:hover:not(:disabled) { background: linear-gradient(180deg, #ecc05c, #ecc05c); }
  button.danger:hover:not(:disabled) { color: #fca5a5; border-color: rgba(248, 113, 113, 0.45); }
  button.on { border-color: var(--ed-gold); color: var(--ed-gold-2); background: rgba(201, 162, 74, 0.12); }

  .actions { display: flex; gap: 6px; padding: 10px 14px; border-bottom: 1px solid var(--ed-line); }
  .actions button:not(.icon) { padding: 0 10px; }
  .actions .grow { flex: 1; }

  nav {
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px;
    padding: 8px 10px; border-bottom: 1px solid var(--ed-line);
  }
  nav button {
    flex-direction: column; gap: 4px; min-height: 52px; padding: 6px 2px;
    background: transparent; border-color: transparent; color: var(--ed-dim); font-size: 12px;
  }
  nav button.active { color: var(--ed-gold-2); background: rgba(201, 162, 74, 0.1); border-color: rgba(201, 162, 74, 0.35); }

  .body { flex: 1; min-height: 0; overflow: auto; padding: 14px; scrollbar-width: thin; scrollbar-color: rgba(201,162,74,.35) transparent; }
  h3 { margin: 16px 0 8px; font-size: 13px; color: var(--ed-ink); font-weight: 600; }
  h3:first-child { margin-top: 0; }

  .gallery { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .preset {
    position: relative; display: block; width: 100%; padding: 0; min-height: 0;
    border-radius: 14px; overflow: hidden; text-align: left;
    border: 1px solid var(--ed-line); background: #0c0c10;
  }
  .preset { white-space: normal; }
  .preset .thumb { position: relative; aspect-ratio: 16 / 10; overflow: hidden; }
  .preset .thumb svg, .preset .thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .preset .meta { padding: 8px 10px 10px; }
  .preset .meta b { display: block; font-size: 12.5px; }
  .preset .meta span { display: block; font-size: 12px; color: var(--ed-dim); line-height: 1.3; margin-top: 2px; }
  .preset.current { border-color: var(--ed-gold); box-shadow: 0 0 0 1px var(--ed-gold), 0 8px 24px rgba(201, 162, 74, 0.18); }
  .preset .badge { position: absolute; top: 8px; right: 8px; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: rgba(10,10,14,.8); color: var(--ed-gold-2); border: 1px solid rgba(201,162,74,.5); }

  .plan { width: 100%; border-radius: 14px; background: #0b0b0f; border: 1px solid var(--ed-line); touch-action: none; display: block; }
  .plan .room { cursor: move; }
  .plan .handle { cursor: nwse-resize; }
  .plan .furn { cursor: grab; }

  .list { display: flex; flex-direction: column; gap: 4px; }
  .row {
    display: flex; align-items: center; gap: 10px; width: 100%;
    min-height: 40px; padding: 6px 10px; border-radius: 10px; text-align: left;
    background: transparent; border: 1px solid transparent;
  }
  .row.sel { border-color: rgba(201, 162, 74, 0.45); background: rgba(201, 162, 74, 0.08); }
  .row .sw { width: 18px; height: 18px; border-radius: 6px; border: 1px solid rgba(255,255,255,.15); flex: none; }
  .row .grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .dim { color: var(--ed-dim); font-size: 12px; }

  .card { padding: 12px; border-radius: 14px; background: var(--ed-card); border: 1px solid var(--ed-line); margin-top: 10px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .grid4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  label.f { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ed-dim); }
  input, select {
    width: 100%; min-height: 34px; padding: 0 10px; border-radius: 9px;
    background: rgba(0, 0, 0, 0.35); color: var(--ed-ink);
    border: 1px solid var(--ed-line); font: 13px Inter, system-ui, sans-serif; outline: none;
  }
  input:focus, select:focus { border-color: var(--ed-gold); }
  input[type="color"] { padding: 3px; height: 34px; cursor: pointer; }
  .inline { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }

  .swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(34px, 1fr)); gap: 6px; }
  .swatch {
    min-height: 0; aspect-ratio: 1; padding: 0; border-radius: 9px;
    border: 1px solid rgba(255, 255, 255, 0.14);
  }
  .swatch.on { outline: 2px solid var(--ed-gold); outline-offset: 2px; }

  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { min-height: 30px; padding: 0 10px; border-radius: 999px; font-size: 12px; }
  .chip { text-transform: capitalize; }
  .cat-item small, .row .dim { display: block; }
  .cat-item small::first-letter, .row .dim::first-letter { text-transform: uppercase; }

  .catalog { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; }
  .cat-item {
    flex-direction: column; align-items: flex-start; gap: 4px; min-height: 64px; padding: 9px 10px;
    text-align: left; border-radius: 12px;
  }
  .cat-item small { color: var(--ed-dim); font-size: 12px; }
  .cat-item[draggable="true"] { cursor: grab; }

  .agent { display: flex; gap: 10px; align-items: center; }
  .avatar {
    width: 44px; height: 44px; flex: none; border-radius: 12px; overflow: hidden;
    display: grid; place-items: center; font-weight: 700; color: #111;
    border: 1px solid rgba(255,255,255,.15);
  }
  .avatar img { width: 100%; height: 100%; object-fit: cover; }
  .segmented { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .segmented button { flex-direction: column; min-height: 58px; gap: 6px; }
  .empty { color: var(--ed-dim); font-size: 12px; padding: 18px; text-align: center; border: 1px dashed var(--ed-line); border-radius: 12px; }
  .toast {
    position: sticky; bottom: 0; margin: 0 14px 12px; padding: 10px 12px; border-radius: 12px;
    background: rgba(16, 16, 20, 0.95); border: 1px solid rgba(201, 162, 74, 0.4); font-size: 12px;
  }
  .toast.err { border-color: rgba(248, 113, 113, 0.6); color: #fecaca; }
  button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--ed-gold); outline-offset: 2px; }
  @media (max-width: 720px) {
    button, .btn, input, select, .chip { min-height: 44px; }
    button.icon { width: 44px; }
    select, input { font-size: 16px; }
    .swatch { min-height: 40px; }
    .actions button:not(.icon) { flex: 1; padding: 0 6px; }
    .actions .grow { display: none; }
  }
  .bg-preview { width: 100%; aspect-ratio: 16/7; border-radius: 12px; object-fit: cover; border: 1px solid var(--ed-line); background: #0b0b0f; }
`;
