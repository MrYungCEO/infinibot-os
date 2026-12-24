/** Business hub › Scheduling — section styles (layered on hubStyles' tokens). */

import { css, unsafeCSS } from "lit";
import { QUALIFY_STYLES } from "./scheduling-qualify";

export const schedulingStyles = css`
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  .sch { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; min-width: 0; }
  .sch > *, .sch .card { min-width: 0; }
  .sch-flat { margin: 0 0 12px; }
  .sch-mt { margin-top: 14px; }
  .sch-wrap { flex-wrap: wrap; }
  .sch-self-end { align-self: end; }
  .sch-swatch { width: 9px; height: 9px; border-radius: 3px; flex: 0 0 auto; background: var(--c, var(--bh-gold)); box-shadow: 0 0 10px color-mix(in srgb, var(--c, var(--bh-gold)) 60%, transparent); }
  .sch-note { display: flex; gap: 9px; align-items: flex-start; padding: 11px 13px; border-radius: 12px; font-size: 12.5px; color: var(--bh-text-2);
    border: 1px solid var(--bh-line); background: color-mix(in srgb, var(--bh-gold) 5%, transparent); }
  .sch-note.warn { border-color: color-mix(in srgb, var(--bh-warn) 40%, transparent); background: color-mix(in srgb, var(--bh-warn) 7%, transparent); }
  .sch-note svg { color: var(--bh-gold); margin-top: 1px; }
  .sch-note.warn svg { color: var(--bh-warn); }

  /* top: checklist + links */
  .sch-top { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: 14px; margin-bottom: 18px; align-items: start; }
  .sch-top .progress { margin: -4px 0 14px; }
  .sch-steps { display: grid; gap: 8px; }
  .sch-steps .step { width: 100%; text-align: left; color: inherit; font: inherit; }
  .sch-step-label { min-width: 0; font-size: 13px; line-height: 1.35; }
  .sch-links { display: grid; gap: 10px; }
  .sch-link { display: grid; gap: 6px; padding: 12px; border-radius: 14px; border: 1px solid var(--bh-line); background: color-mix(in srgb, var(--bh-glass-strong) 55%, transparent); min-width: 0; }
  .sch-link-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .sch-link-head b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .copy-url.sch-copy { grid-template-columns: minmax(0, 1fr) auto auto; margin: 0; }
  .copy-url.sch-copy code { font-family: var(--bh-mono); font-size: 12px; min-width: 0; }

  /* tabs */
  .sch-tabs { margin: 0 0 16px; }
  .sch-tabs .seg { display: inline-flex; max-width: 100%; }
  .sch-badge { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; display: inline-grid; place-items: center; font-size: 10.5px; font-weight: 700; color: #16110a;
    background: linear-gradient(180deg, var(--bh-gold-2), var(--bh-gold)); font-variant-numeric: tabular-nums; }

  /* appointments */
  .sch-day { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; margin-top: 18px; min-width: 0; }
  .sch-day:first-of-type { margin-top: 4px; }
  .sch-day h3 { font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: var(--bh-gold); margin: 0 0 2px; }
  .sch-appt { display: grid; grid-template-columns: 86px minmax(0, 1fr) auto; gap: 14px; align-items: center; padding: 12px 14px; border-radius: 14px;
    border: 1px solid var(--bh-line); background: color-mix(in srgb, var(--bh-glass-strong) 60%, transparent); transition: border-color .2s, transform .2s var(--bh-ease); }
  .sch-appt:hover { border-color: var(--bh-line-strong); }
  .sch-appt.pending { border-color: color-mix(in srgb, var(--bh-warn) 40%, transparent); box-shadow: inset 3px 0 0 var(--bh-warn); }
  .sch-appt.cancelled, .sch-appt.declined, .sch-appt.rescheduled { opacity: .62; }
  .sch-appt-time { display: grid; gap: 2px; padding-right: 12px; border-right: 1px solid var(--bh-line); }
  .sch-appt-time time { font-weight: 700; font-size: 15px; color: var(--bh-gold-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sch-appt-time small { color: var(--bh-text-3); font-size: 11.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sch-appt-main { display: grid; gap: 3px; min-width: 0; }
  .sch-appt-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
  .sch-appt-title b { font-weight: 620; overflow-wrap: anywhere; }
  .sch-appt-main small { color: var(--bh-text-3); font-size: 12px; overflow-wrap: anywhere; }
  .sch-appt-main small a { color: var(--bh-text-2); text-decoration: none; }
  .sch-appt-main small a:hover { text-decoration: underline; }
  .sch-answers summary { cursor: pointer; font-size: 12px; color: var(--bh-gold); margin-top: 3px; width: max-content; }
  .sch-answers .kv { margin-top: 8px; font-size: 12.5px; }
  .sch-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }

  /* slot picker */
  .sch-picker { display: grid; gap: 10px; min-width: 0; }
  .sch-picker-tz { display: inline-flex; align-items: center; gap: 6px; }
  .sch-day-strip { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: thin; min-width: 0; }
  .sch-day-chip { flex: 0 0 auto; display: grid; justify-items: center; gap: 1px; min-width: 58px; padding: 7px 8px; border-radius: 12px; cursor: pointer;
    border: 1px solid var(--bh-line); background: transparent; color: var(--bh-text-2); }
  .sch-day-chip b { font-size: 17px; color: var(--bh-text); font-variant-numeric: tabular-nums; }
  .sch-day-chip small { font-size: 10.5px; text-transform: uppercase; letter-spacing: .06em; }
  .sch-day-chip:hover { border-color: var(--bh-line-strong); }
  .sch-day-chip[aria-pressed="true"] { border-color: var(--bh-gold); background: color-mix(in srgb, var(--bh-gold) 14%, transparent); color: var(--bh-gold-2); }
  .sch-slot-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: 6px; }
  .sch-slot { min-height: 38px; border-radius: 10px; border: 1px solid var(--bh-line-strong); background: transparent; cursor: pointer; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--bh-text); }
  .sch-slot:hover { border-color: var(--bh-gold); background: color-mix(in srgb, var(--bh-gold) 8%, transparent); }
  .sch-slot[aria-checked="true"] { color: #16110a; border-color: transparent; background: linear-gradient(180deg, var(--bh-gold-2), var(--bh-gold) 60%, var(--bh-bronze)); }

  /* event types */
  .sch-et-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 14px; }
  .sch-et { display: flex; flex-direction: column; gap: 10px; overflow: hidden; }
  .sch-et > .sch-et-head::before { content: ""; position: absolute; left: -18px; top: -18px; right: -18px; height: 3px; background: linear-gradient(90deg, var(--c), transparent); }
  .sch-et.disabled { opacity: .7; }
  .sch-et-head { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
  .sch-et-name { display: grid; gap: 2px; min-width: 0; }
  .sch-et-name b { font-size: 15px; font-weight: 640; overflow-wrap: anywhere; }
  .sch-et-name small { color: var(--bh-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sch-et-desc { margin: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .sch-et .chip svg { width: 12px; height: 12px; }
  .sch-et-kv { grid-template-columns: 70px minmax(0, 1fr); font-size: 12.5px; }
  .sch-et-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: auto; padding-top: 6px; border-top: 1px solid var(--bh-line); }

  /* editor drawer */
  .sch-drawer { width: min(680px, 100vw); }
  .sch-form { gap: 16px; }
  .sch-fs { border: 1px solid var(--bh-line); border-radius: 16px; padding: 14px 16px 16px; margin: 0; display: grid; gap: 12px; min-width: 0; }
  .sch-fs legend { padding: 0 6px; font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: var(--bh-gold); font-weight: 650; }
  .sch-fs .form-grid label small { font-weight: 400; }
  .sch-chip-x { padding-right: 4px; }
  .sch-chip-x button { border: 0; background: transparent; color: inherit; cursor: pointer; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; padding: 0; }
  .sch-chip-x button:hover { background: color-mix(in srgb, var(--bh-gold) 18%, transparent); }
  .sch-chip-x svg { width: 12px; height: 12px; }
  .sch-inline-add { display: inline-flex; gap: 6px; align-items: center; }
  .sch-inline-add .input { width: 110px; min-height: 30px; padding: 4px 10px; }
  .sch-q, .sch-host { display: grid; grid-template-columns: minmax(0, 1fr) 140px auto auto; gap: 8px; align-items: center; }
  .sch-host { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 150px auto; }
  .sch-q-opts { grid-column: 1 / -1; }
  .sch-q-head { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; gap: 8px; align-items: center; grid-column: 1 / -1; }
  .sch-q-order { font-size: 12px; }
  .sch-q-order-btns { display: flex; gap: 4px; }
  .sch-q-meta { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 8px; align-items: center; }
  .sch-q-cond { grid-column: 1 / -1; margin: 4px 0 0; }
  .sch-q-cond > summary { cursor: pointer; list-style: none; }
  .sch-q-cond > summary::-webkit-details-marker { display: none; }
  .sch-q-cond-body { display: grid; gap: 8px; padding: 10px 0 0; }
  .sch-rule { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, .8fr) minmax(0, 1fr) 80px auto auto; gap: 8px; align-items: center; }
  .sch-mt { margin-top: 12px; }
  /* leads */
  .sch-leads { display: grid; gap: 12px; }
  .sch-lead { display: grid; gap: 8px; padding: 16px; }
  .sch-lead-head { display: flex; justify-content: space-between; gap: 10px; align-items: center; }
  .sch-lead-head small { overflow-wrap: anywhere; }
  .sch-lead-answers { grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr); gap: 6px 12px; }
  .sch-lead-answers dd { overflow-wrap: anywhere; }
  .sch-lead-actions { display: flex; gap: 8px; justify-content: flex-end; }
  .sch-sticky { position: sticky; bottom: -40px; margin: 0 -22px -40px; padding: 14px 22px 22px; background: linear-gradient(180deg, transparent, var(--bh-glass-strong) 30%); z-index: 2; }

  /* availability */
  .sch-avail { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap: 14px; align-items: start; }
  .sch-subhead { margin: 18px 0 8px; font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: var(--bh-gold); }
  .sch-week, .sch-ovs { display: grid; gap: 6px; }
  .sch-dayrow { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 10px; align-items: center; padding: 8px 10px; border-radius: 12px; border: 1px solid transparent; }
  .sch-dayrow.on { border-color: var(--bh-line); background: color-mix(in srgb, var(--bh-glass-strong) 45%, transparent); }
  .sch-dayrow.past { opacity: .55; }
  .sch-wins { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-width: 0; }
  .sch-win { display: inline-flex; align-items: center; gap: 4px; padding: 3px; border-radius: 11px; }
  .sch-win.invalid { box-shadow: 0 0 0 1px var(--bh-bad); }
  .sch-win .input { width: 112px; min-height: 34px; padding: 5px 8px; font-variant-numeric: tabular-nums; }
  .sch-win .icon-btn { width: 30px; height: 30px; min-height: 30px; }
  .sch-switch { display: inline-flex; align-items: center; gap: 10px; cursor: pointer; position: relative; }
  .sch-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .sch-switch-ui { width: 34px; height: 20px; border-radius: 10px; flex: 0 0 auto; background: color-mix(in srgb, var(--bh-text) 14%, transparent); position: relative; transition: background .2s; }
  .sch-switch-ui::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--bh-text); transition: transform .2s var(--bh-ease); }
  .sch-switch input:checked + .sch-switch-ui { background: linear-gradient(180deg, var(--bh-gold-2), var(--bh-gold)); }
  .sch-switch input:checked + .sch-switch-ui::after { transform: translateX(14px); background: #16110a; }
  .sch-switch input:focus-visible + .sch-switch-ui { outline: 2px solid var(--bh-gold); outline-offset: 2px; }
  .sch-switch b { font-weight: 580; }
  .sch-ov-add { display: flex; gap: 8px; align-items: end; flex-wrap: wrap; margin-bottom: 12px; }
  .sch-ov-add label { display: grid; gap: 4px; font-size: 12px; color: var(--bh-text-2); flex: 1 1 150px; }
  .sch-ov-day { display: grid; gap: 2px; }
  .sch-savebar { position: sticky; bottom: 12px; z-index: 5; margin-top: 14px; padding: 10px 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .sch-savebar.dirty { box-shadow: var(--bh-shadow-lift), 0 0 0 1px var(--bh-gold); }

  /* calendars */
  .sch-cal-top { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .sch-cal .grow span { white-space: normal; overflow-wrap: anywhere; }
  .sch-cal-kind { width: 34px; height: 34px; border-radius: 11px; display: grid; place-items: center; flex: 0 0 auto; font-weight: 700; font-size: 11px; color: var(--bh-gold);
    border: 1px solid var(--bh-line-strong); background: color-mix(in srgb, var(--bh-gold) 8%, transparent); }
  .sch-cal-ctl { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }

  /* public + relay */
  .sch-opts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .sch-opt { display: grid; gap: 8px; align-content: start; }
  .sch-opt .chip { justify-self: start; }
  .sch-opt p { margin: 0; }
  .sch-opt.rec { box-shadow: var(--bh-shadow), 0 0 0 1px var(--bh-line-strong); }
  .sch-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--bh-text-3); }
  .sch-dot.ok { background: var(--bh-ok); box-shadow: 0 0 8px var(--bh-ok); }
  .sch-dot.bad { background: var(--bh-bad); }
  .sch-dot.warn { background: var(--bh-warn); }
  .sch-relay-kv { grid-template-columns: 120px minmax(0, 1fr); }
  .sch-howto { margin-top: 14px; }
  .sch-howto summary { cursor: pointer; color: var(--bh-gold); font-size: 12.5px; font-weight: 560; }
  .sch-howto ol { margin: 8px 0 0; padding-left: 18px; display: grid; gap: 4px; }
  .sch-linkbtn { border: 0; background: none; padding: 0; cursor: pointer; font: inherit; }
  .sch-secret-warn { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: 12px; font-size: 13px;
    border: 1px solid color-mix(in srgb, var(--bh-warn) 45%, transparent); background: color-mix(in srgb, var(--bh-warn) 9%, transparent); }
  .sch-secret-warn svg { color: var(--bh-warn); margin-top: 2px; }
  .sch-env { display: grid; gap: 4px; min-width: 0; }
  .copy-url.sch-copy code.sch-secret { white-space: normal; overflow-wrap: anywhere; word-break: break-all; }
  .sch-env .copy-url.sch-copy { grid-template-columns: minmax(0, 1fr) auto; }

  @media (max-width: 1100px) {
    .sch-top, .sch-avail { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 860px) {
    .sch-cal-top, .sch-opts { grid-template-columns: minmax(0, 1fr); }
    .sch-appt { grid-template-columns: 74px minmax(0, 1fr); }
    .sch-actions { grid-column: 1 / -1; justify-content: flex-start; }
  }
  @media (max-width: 720px) {
    .sch-tabs .seg { display: flex; }
    .sch-appt { grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 12px; }
    .sch-appt-time { display: flex; gap: 6px; align-items: baseline; border-right: 0; padding: 0; }
    .sch-appt-time small::before { content: "– "; }
    .sch-actions .btn { flex: 1 1 auto; min-height: 40px; }
    .copy-url.sch-copy { grid-template-columns: minmax(0, 1fr) auto; }
    .copy-url.sch-copy code { grid-column: 1 / -1; }
    .sch-dayrow { grid-template-columns: minmax(0, 1fr); gap: 6px; }
    .sch-win .input { width: 104px; }
    .sch-q { grid-template-columns: minmax(0, 1fr) auto auto; }
    .sch-host { grid-template-columns: minmax(0, 1fr) auto; }
    .sch-q > label:first-child, .sch-host > label:first-child, .sch-host > label:nth-child(2) { grid-column: 1 / -1; }
    .sch-q-meta { grid-template-columns: minmax(0, 1fr) auto auto; }
    .sch-rule { grid-template-columns: minmax(0, 1fr); gap: 6px; }
    .sch-lead-answers { grid-template-columns: minmax(0, 1fr); }
    .sch-cal { flex-wrap: wrap; }
    .sch-cal-ctl { width: 100%; justify-content: flex-start; }
    .sch-relay-kv { grid-template-columns: 104px minmax(0, 1fr); }
    .sch-savebar { bottom: 8px; }
    .sch-savebar .row { width: 100%; }
    .sch-savebar .btn.primary { flex: 1; }
    .sch-ov-add .btn { flex: 1 1 auto; }
    .sch-slot-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .section-head > .row.sch-wrap { width: 100%; }
    .section-head > .row.sch-wrap .btn.primary { flex: 1 1 auto; }
  }
  @media (max-width: 420px) {
    .sch-win .input { width: 96px; }
  }
  ${unsafeCSS(QUALIFY_STYLES)}
`;
