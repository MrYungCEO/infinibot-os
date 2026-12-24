import { css } from "lit";

/** Office HUD: near-black glass, one gold accent, status colours only for status. */
export const officeHudStyles = css`
  :host {
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #0b0b10;
    color: var(--ink);
    font: 13px/1.4 Inter, system-ui, -apple-system, sans-serif;
    --gold: var(--g-primary, #e0b04a);
    --ink: #f5f1e8;
    --dim: rgba(245, 241, 232, 0.76);
    --glass: rgba(15, 14, 13, 0.84);
    --line: rgba(255, 255, 255, 0.09);
    --tint: rgba(255, 255, 255, 0.06);
  }
  .stage {
    position: absolute;
    inset: 0;
    z-index: 0;
    isolation: isolate;
  }
  .glass {
    border: 1px solid transparent;
    background:
      linear-gradient(135deg, color-mix(in srgb, var(--gold) 7%, transparent), transparent 42%) padding-box,
      linear-gradient(var(--glass), var(--glass)) padding-box,
      linear-gradient(155deg, color-mix(in srgb, var(--gold) 62%, transparent), rgba(255, 255, 255, 0.1) 34%, rgba(255, 255, 255, 0.06) 66%, color-mix(in srgb, var(--gold) 34%, transparent)) border-box;
    border-radius: 16px;
    backdrop-filter: blur(18px) saturate(1.15);
    -webkit-backdrop-filter: blur(18px) saturate(1.15);
    box-shadow: 0 18px 44px -8px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.07);
  }
  button {
    all: unset;
    cursor: pointer;
    box-sizing: border-box;
    -webkit-tap-highlight-color: transparent;
  }
  button:active:not([disabled]) {
    scale: 0.97;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--gold);
    outline-offset: 2px;
  }
  button[disabled] {
    opacity: 0.55;
    cursor: default;
  }
  .ib {
    display: inline-grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 11px;
    color: var(--dim);
    transition: background 0.15s, color 0.15s;
  }
  .ib:hover:not([disabled]) {
    background: var(--tint);
    color: var(--ink);
  }
  .ib[aria-pressed="true"],
  .ib[aria-expanded="true"] {
    background: color-mix(in srgb, var(--gold) 18%, transparent);
    color: var(--gold);
  }
  .ib svg,
  .tool svg {
    width: 18px;
    height: 18px;
  }

  /* Top-right tools */
  .top {
    position: absolute;
    top: 12px;
    right: 12px;
    z-index: 6;
    display: flex;
    gap: 8px;
  }
  .grp {
    display: flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 14px;
  }
  .design {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 38px;
    padding: 0 14px 0 11px;
    border-radius: 11px;
    font-weight: 600;
    color: var(--ink);
  }
  .design:hover:not([disabled]) {
    background: var(--tint);
  }
  .design[aria-pressed="true"] {
    color: var(--gold);
  }

  /* Team panel */
  .team {
    position: absolute;
    left: 12px;
    top: 12px;
    bottom: 12px;
    width: 292px;
    z-index: 5;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .team > header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 8px 8px 16px;
  }
  .team h2,
  .hello h2,
  .insp h2 {
    font-weight: 800;
    letter-spacing: -0.02em;
  }
  .team h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 20px;
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .team h2 small {
    display: block;
    margin-bottom: 2px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--gold);
  }
  .team h2 em {
    font-style: normal;
    background: linear-gradient(100deg, #fff, var(--gold));
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .find {
    position: relative;
    margin: 0 12px 10px;
  }
  .find svg {
    position: absolute;
    left: 11px;
    top: 11px;
    width: 16px;
    height: 16px;
    color: var(--dim);
    pointer-events: none;
  }
  .find input {
    width: 100%;
    height: 38px;
    box-sizing: border-box;
    padding: 0 38px 0 35px;
    border-radius: 11px;
    border: 1px solid var(--line);
    background: rgba(0, 0, 0, 0.3);
    color: var(--ink);
    font: inherit;
  }
  .find input::placeholder {
    color: var(--dim);
  }
  .find input::-webkit-search-cancel-button {
    display: none;
  }
  .find kbd,
  .find .ib {
    position: absolute;
    right: 10px;
    top: 9px;
  }
  .find .ib {
    right: 0;
    top: 0;
  }
  .filters {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
    margin: 0 12px 8px;
  }
  .filters button {
    padding: 9px 0 8px;
    text-align: center;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.025));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
    color: var(--dim);
    font-size: 11.5px;
    white-space: nowrap;
    transition: background 0.15s, border-color 0.15s;
  }
  .filters button[data-filter="needs"]:not([data-n="0"]) {
    background: color-mix(in srgb, #ffb547 14%, transparent);
    border-color: color-mix(in srgb, #ffb547 45%, transparent);
    color: var(--ink);
  }
  .filters b {
    display: block;
    font-size: 19px;
    font-weight: 650;
    line-height: 1.15;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }
  .filters button[data-n]:not([data-n="0"]) b {
    color: var(--c, var(--ink));
  }
  .filters button:hover {
    border-color: color-mix(in srgb, var(--gold) 50%, transparent);
  }
  .filters button[aria-pressed="true"] {
    background: color-mix(in srgb, var(--gold) 20%, transparent);
    border-color: var(--gold);
    color: var(--ink);
  }
  .filters button:focus-visible {
    outline-offset: -2px;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 8px 14px;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
  }
  .list h3 {
    display: flex;
    justify-content: space-between;
    margin: 12px 8px 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--dim);
    font-variant-numeric: tabular-nums;
  }
  .bar {
    grid-column: 2;
    height: 3px;
    margin-top: 6px;
    border-radius: 2px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.12);
  }
  .bar b {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--gold);
    transition: width 0.4s;
  }
  .row {
    display: grid;
    grid-template-columns: 34px minmax(0, 1fr);
    gap: 0 11px;
    align-items: center;
    width: 100%;
    padding: 9px 8px;
    border-radius: 11px;
  }
  .row:hover {
    background: var(--tint);
  }
  .row[aria-current="true"] {
    background: color-mix(in srgb, var(--gold) 13%, transparent);
  }
  .row:focus-visible {
    outline-offset: -2px;
  }
  .av {
    position: relative;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    font-size: 12px;
    font-weight: 700;
    color: #fff;
    box-shadow: 0 0 0 2px #14120f, 0 0 0 4px var(--ph, rgba(255, 255, 255, 0.2));
  }
  .row .av {
    width: 30px;
    height: 30px;
    margin: 2px;
  }
  .av img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
  }
  .nm,
  .tk {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .nm {
    font-size: 13.5px;
    font-weight: 600;
  }
  .tk {
    font-size: 12px;
    color: var(--dim);
  }
  .st {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ph);
    white-space: nowrap;
  }
  .st svg {
    width: 13px;
    height: 13px;
    stroke-width: 2.1;
  }
  .row .av {
    grid-row: 1 / 4;
  }
  .ln {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    min-width: 0;
  }
  .ln > :first-child {
    flex: 1;
    min-width: 0;
  }
  .tm {
    font-size: 12px;
    color: var(--dim);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .none {
    padding: 22px 14px;
    text-align: center;
    color: var(--dim);
  }
  .none svg {
    display: block;
    width: 26px;
    height: 26px;
    margin: 14px auto 10px;
    color: var(--gold);
  }
  .none b {
    display: block;
    margin-bottom: 4px;
    font-size: 14px;
    color: var(--ink);
  }
  .none button {
    color: var(--gold);
    font-weight: 600;
  }
  .teambtn {
    position: absolute;
    left: 12px;
    top: 12px;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 46px;
    padding: 0 15px 0 13px;
    font-weight: 600;
  }
  .teambtn svg {
    width: 18px;
    height: 18px;
    color: var(--gold);
  }
  .teambtn i {
    font-style: normal;
    color: #ffb547;
  }

  /* Views dock */
  .dockbar {
    position: absolute;
    left: calc(50% + var(--dock-shift, 0px));
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 5px;
  }
  .tool {
    position: relative;
    display: flex;
    align-items: center;
    gap: 7px;
    height: 40px;
    padding: 0 13px 0 11px;
    border-radius: 11px;
    font-weight: 600;
    color: var(--dim);
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .tool:hover:not([disabled]) {
    background: var(--tint);
    color: var(--ink);
  }
  .tool[aria-pressed="true"],
  .tool[aria-expanded="true"] {
    background: color-mix(in srgb, var(--gold) 18%, transparent);
    color: var(--gold);
  }
  .tool.needs:not([disabled]) {
    color: #ffb547;
  }
  .tool em {
    font-style: normal;
    min-width: 18px;
    padding: 1px 5px;
    box-sizing: border-box;
    border-radius: 9px;
    background: #ffb547;
    color: #1a1204;
    font-size: 11.5px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }

  /* Popovers */
  .pop {
    position: absolute;
    z-index: 8;
    padding: 14px;
    width: 280px;
    box-sizing: border-box;
  }
  .pop.settings {
    top: 66px;
    right: 12px;
  }
  .pop.rooms {
    left: calc(50% + var(--dock-shift, 0px));
    bottom: 70px;
    transform: translateX(-50%);
    width: 300px;
    max-height: min(420px, 60%);
    overflow: auto;
    padding: 8px;
  }
  .pop h3 {
    margin: 0 0 8px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--dim);
  }
  .pop h3:not(:first-child) {
    margin-top: 16px;
  }
  .seg {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 12px;
    background: rgba(0, 0, 0, 0.32);
  }
  .seg button {
    flex: 1;
    min-height: 34px;
    display: grid;
    place-items: center;
    border-radius: 9px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--dim);
  }
  .seg button:hover {
    color: var(--ink);
  }
  .seg button[aria-pressed="true"] {
    background: var(--gold);
    color: #171006;
  }
  .keys {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 7px 12px;
    font-size: 12.5px;
    color: var(--dim);
  }
  kbd {
    display: inline-block;
    min-width: 20px;
    padding: 1px 6px;
    box-sizing: border-box;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: var(--tint);
    font: 600 11px/1.5 Inter, system-ui, sans-serif;
    color: var(--ink);
    text-align: center;
  }
  .switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 40px;
    margin-top: 8px;
  }
  .switch i {
    width: 36px;
    height: 21px;
    border-radius: 11px;
    background: rgba(255, 255, 255, 0.16);
    position: relative;
    transition: background 0.15s;
  }
  .switch i::after {
    content: "";
    position: absolute;
    left: 3px;
    top: 3px;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s;
  }
  .switch[aria-checked="true"] i {
    background: var(--gold);
  }
  .switch[aria-checked="true"] i::after {
    transform: translateX(15px);
  }
  .meta {
    margin-top: 12px;
    font-size: 12px;
    color: var(--dim);
    font-variant-numeric: tabular-nums;
  }
  .rm {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    min-height: 40px;
    padding: 0 11px;
    border-radius: 10px;
    font-weight: 550;
  }
  .rm:hover {
    background: var(--tint);
  }
  .rm[aria-pressed="true"] {
    background: color-mix(in srgb, var(--gold) 14%, transparent);
    color: var(--gold);
  }
  .rm span:first-child {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ct {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--dim);
  }
  .ct::before {
    content: "";
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c);
  }

  /* Inspector */
  .insp {
    position: absolute;
    right: 12px;
    top: 66px;
    width: 328px;
    max-height: calc(100% - 160px);
    overflow: auto;
    box-sizing: border-box;
    z-index: 6;
    padding: 16px;
    animation: in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  .insp header {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .insp header .av {
    width: 46px;
    height: 46px;
    font-size: 16px;
    flex: none;
    margin: 4px;
  }
  .insp header > div {
    flex: 1;
    min-width: 0;
  }
  .insp h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 650;
    letter-spacing: -0.015em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .insp header .ib {
    align-self: flex-start;
    margin: -6px -8px 0 0;
  }
  .insp .task {
    margin: 14px 0 0;
    font-size: 14px;
    line-height: 1.5;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .insp .task.quiet {
    color: var(--dim);
  }
  .prog {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 12px;
    font-size: 12.5px;
    font-variant-numeric: tabular-nums;
    color: var(--dim);
  }
  .prog span {
    flex: 1;
    height: 5px;
    border-radius: 3px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.12);
  }
  .prog span b {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--gold);
    transition: width 0.4s;
  }
  dl {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 7px 16px;
    margin: 14px 0 0;
    padding: 12px 0 0;
    border-top: 1px solid var(--line);
    font-size: 12.5px;
  }
  dt {
    color: var(--dim);
  }
  dd {
    margin: 0;
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  dd button {
    color: var(--gold);
    font-weight: 600;
  }
  .acts {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
    margin-top: 16px;
  }
  .acts button {
    display: grid;
    justify-items: center;
    gap: 5px;
    padding: 10px 0 8px;
    border-radius: 12px;
    background: var(--tint);
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
  }
  .acts button:hover {
    background: rgba(255, 255, 255, 0.12);
  }
  .acts svg {
    width: 18px;
    height: 18px;
  }
  .acts button.go {
    background: var(--glass-gold-fill, linear-gradient(180deg, color-mix(in srgb, var(--gold) 72%, #fff6dc), var(--gold) 55%));
    color: #171006;
  }
  .acts button.go:hover {
    filter: brightness(1.08);
  }

  /* Message + review panels */
  .side {
    position: absolute;
    right: 12px;
    top: 66px;
    z-index: 9;
    width: 340px;
    max-height: calc(100% - 160px);
    overflow: auto;
    box-sizing: border-box;
    padding: 14px 16px;
  }
  .side header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
    font-size: 15px;
  }
  .side header .ib {
    margin: -6px -8px -6px 0;
  }
  .kv,
  .rv {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
  }
  .kv span,
  .note,
  .rvl small,
  .empty {
    color: var(--dim);
  }
  .kv b {
    font-weight: 600;
  }
  .note {
    font-size: 12.5px;
    margin: 0 0 8px;
  }
  .msg {
    margin: 12px 0 0;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .rvl {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }
  .rvl small {
    display: block;
    font-size: 12px;
    font-weight: 500;
  }
  .empty {
    padding: 14px 0 6px;
  }

  .hello {
    position: absolute;
    left: calc(50% + var(--shift, 0px));
    top: 50%;
    transform: translate(-50%, -50%);
    z-index: 4;
    width: min(380px, calc(100% - 32px));
    box-sizing: border-box;
    padding: 26px;
    text-align: center;
  }
  .mark {
    display: inline-grid;
    place-items: center;
    width: 52px;
    height: 52px;
    margin-bottom: 14px;
    border-radius: 16px;
    color: var(--gold);
    background: color-mix(in srgb, var(--gold) 14%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gold) 34%, transparent), 0 0 30px -8px var(--gold);
  }
  .mark svg {
    width: 24px;
    height: 24px;
  }
  .hello h2 {
    margin: 0 0 8px;
    font-size: 22px;
  }
  .hello p {
    margin: 0 0 18px;
    font-size: 14px;
    line-height: 1.55;
    color: var(--dim);
  }
  .cta {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 42px;
    padding: 0 18px;
    border-radius: 12px;
    background: var(--glass-gold-fill, linear-gradient(180deg, color-mix(in srgb, var(--gold) 72%, #fff6dc), var(--gold) 55%));
    color: #171006;
    font-weight: 650;
  }

  .dim {
    position: absolute;
    inset: 0;
    z-index: 7;
    background: radial-gradient(80% 90% at 25% 50%, rgba(4, 4, 6, 0.15), rgba(4, 4, 6, 0.62));
  }
  /* Designer dock */
  .dock {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 6;
    display: flex;
    max-width: 100%;
  }
  .dock-x {
    position: absolute;
    top: 12px;
    left: -52px;
    z-index: 2;
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    border-radius: 12px;
    background: var(--glass);
    border: 1px solid var(--line);
    color: var(--ink);
  }
  :host([designing]) .top {
    right: 468px;
  }
  .editbar {
    position: absolute;
    left: calc(50% + var(--shift, 0px));
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 5px;
  }
  .picked {
    padding: 0 12px 0 11px;
    min-width: 128px;
    font-weight: 600;
    white-space: nowrap;
  }
  .sep {
    width: 1px;
    height: 22px;
    margin: 0 5px;
    background: var(--line);
  }

  /* Walk mode */
  .walkbar {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 5;
    display: flex;
    gap: 16px;
    align-items: center;
    padding: 6px 6px 6px 18px;
    white-space: nowrap;
    color: var(--dim);
  }
  .walkbar kbd {
    margin-right: 5px;
  }
  .walk-target {
    position: absolute;
    left: 50%;
    top: calc(50% + 28px);
    transform: translateX(-50%);
    z-index: 4;
    padding: 8px 14px;
    white-space: nowrap;
    pointer-events: none;
  }
  .walk-hint {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 6px;
    height: 6px;
    margin: -3px 0 0 -3px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.85);
    box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.35);
    z-index: 3;
    pointer-events: none;
  }
  .walk-hint.on {
    width: 18px;
    height: 18px;
    margin: -9px 0 0 -9px;
    background: transparent;
    border: 2px solid var(--gold);
  }
  .stick {
    position: absolute;
    left: 18px;
    bottom: 84px;
    width: 116px;
    height: 116px;
    border-radius: 50%;
    z-index: 6;
    touch-action: none;
  }
  .stick i {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 46px;
    height: 46px;
    margin: -23px 0 0 -23px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--gold) 60%, transparent);
  }

  @media (max-width: 720px) {
    .ib {
      width: 44px;
      height: 44px;
    }
    .top {
      top: 60px;
      right: 8px;
    }
    .teambtn {
      top: 60px;
      left: 8px;
      height: 50px;
    }
    .design {
      width: 44px;
      height: 44px;
      padding: 0;
      justify-content: center;
    }
    .design span {
      display: none;
    }
    .design svg {
      width: 18px;
      height: 18px;
    }
    .dockbar {
      left: 8px;
      right: 8px;
      bottom: 8px;
      transform: none;
      justify-content: space-between;
    }
    .tool {
      flex: 1;
      flex-direction: column;
      justify-content: center;
      gap: 2px;
      height: 50px;
      padding: 0;
      font-size: 11.5px;
    }
    .tool em {
      position: absolute;
      top: 2px;
      left: calc(50% + 6px);
    }
    .team,
    .insp,
    .side,
    .pop.rooms,
    .pop.settings {
      left: 8px;
      right: 8px;
      top: auto;
      bottom: 76px;
      width: auto;
      transform: none;
      z-index: 9;
    }
    .team {
      height: 62%;
    }
    .insp,
    .side {
      max-height: 56%;
    }
    .pop.settings {
      max-height: 70%;
      overflow: auto;
    }
    .editbar.empty-pick {
      display: none;
    }
    .hello {
      left: 8px;
      right: 8px;
      top: auto;
      bottom: 76px;
      transform: none;
      width: auto;
      padding: 18px;
    }
    .hello .mark {
      display: none;
    }
    .find input {
      height: 44px;
      font-size: 16px;
    }
    .find svg {
      top: 14px;
    }
    .filters button {
      min-height: 52px;
    }
    .row {
      min-height: 54px;
    }
    .rm,
    .seg button {
      min-height: 44px;
    }
    dd:has(button) {
      overflow: visible;
    }
    dd button {
      padding: 12px 8px;
      margin: -12px -8px;
    }
    .acts button {
      min-height: 60px;
    }
    .keys {
      display: none;
    }
    .dock {
      top: auto;
      left: 0;
      height: 56%;
    }
    .dock-x {
      top: -52px;
      left: auto;
      right: 8px;
      width: 44px;
      height: 44px;
    }
    :host([designing]) .top {
      display: none;
    }
    .editbar {
      left: 8px;
      right: 60px;
      bottom: calc(56% + 8px);
      transform: none;
      justify-content: space-between;
      padding: 3px;
    }
    .editbar .ib {
      width: 40px;
    }
    .sep,
    .picked {
      display: none;
    }
    .walkbar {
      left: 8px;
      right: 8px;
      transform: none;
      justify-content: space-between;
      white-space: normal;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .insp {
      animation: none;
    }
    * {
      transition: none !important;
    }
  }
`;
