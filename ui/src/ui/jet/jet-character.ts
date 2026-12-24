/**
 * Jet — the character. Pure SVG + CSS (no emoji, no images): a glossy
 * obsidian capsule robot with gold trim, a glass visor with expressive
 * eyes, a gold antenna light, little arms (one waves) and twin thrusters
 * whose flames scale with `--thrust`.
 *
 * Expressions are driven by the host's `data-mood` attribute:
 *   idle | happy | focus | flying | think | wave
 */

import { css, svg, type SVGTemplateResult } from "lit";

export type JetMood = "idle" | "happy" | "focus" | "flying" | "think" | "wave";

export function jetSvg(uid = "j"): SVGTemplateResult {
  const g = (n: string) => `${uid}-${n}`;
  return svg`<svg class="jet-svg" viewBox="0 0 120 132" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id=${g("shell")} x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="#3a3530"/>
      <stop offset="0.45" stop-color="#1b1916"/>
      <stop offset="1" stop-color="#0b0a09"/>
    </linearGradient>
    <linearGradient id=${g("gold")} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff1c4"/>
      <stop offset="0.35" stop-color="#f0c766"/>
      <stop offset="0.7" stop-color="#b8862f"/>
      <stop offset="1" stop-color="#f5d27e"/>
    </linearGradient>
    <linearGradient id=${g("visor")} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#11161d"/>
      <stop offset="1" stop-color="#040507"/>
    </linearGradient>
    <radialGradient id=${g("eye")} cx="0.5" cy="0.45" r="0.6">
      <stop offset="0" stop-color="#fffdf2"/>
      <stop offset="0.55" stop-color="#ffe7a3"/>
      <stop offset="1" stop-color="#f2b84b"/>
    </radialGradient>
    <linearGradient id=${g("flame")} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fffbe6"/>
      <stop offset="0.25" stop-color="#ffe08a"/>
      <stop offset="0.6" stop-color="#ff9d2e"/>
      <stop offset="1" stop-color="#ff5a1f" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id=${g("glow")} cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffd977" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#ffd977" stop-opacity="0"/>
    </radialGradient>
    <filter id=${g("soft")} x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="1.6"/>
    </filter>
  </defs>

  <!-- thruster flames (behind the body) -->
  <g class="flames">
    <g class="flame flame-l" transform="translate(42 100)">
      <ellipse class="flame-glow" cx="0" cy="12" rx="11" ry="16" fill=${`url(#${g("glow")})`}/>
      <path class="flame-core" d="M-6 0 C-6 10 -3 20 0 30 C3 20 6 10 6 0 Z" fill=${`url(#${g("flame")})`}/>
      <path class="flame-inner" d="M-3 0 C-3 6 -1 12 0 17 C1 12 3 6 3 0 Z" fill="#fffdf0" opacity="0.9"/>
    </g>
    <g class="flame flame-r" transform="translate(78 100)">
      <ellipse class="flame-glow" cx="0" cy="12" rx="11" ry="16" fill=${`url(#${g("glow")})`}/>
      <path class="flame-core" d="M-6 0 C-6 10 -3 20 0 30 C3 20 6 10 6 0 Z" fill=${`url(#${g("flame")})`}/>
      <path class="flame-inner" d="M-3 0 C-3 6 -1 12 0 17 C1 12 3 6 3 0 Z" fill="#fffdf0" opacity="0.9"/>
    </g>
  </g>

  <!-- thruster pods -->
  <g class="pods">
    <rect x="33" y="84" width="18" height="18" rx="7" fill=${`url(#${g("shell")})`} stroke=${`url(#${g("gold")})`} stroke-width="1.6"/>
    <rect x="35.5" y="98" width="13" height="4" rx="2" fill="#090807" stroke=${`url(#${g("gold")})`} stroke-width="1"/>
    <rect x="69" y="84" width="18" height="18" rx="7" fill=${`url(#${g("shell")})`} stroke=${`url(#${g("gold")})`} stroke-width="1.6"/>
    <rect x="71.5" y="98" width="13" height="4" rx="2" fill="#090807" stroke=${`url(#${g("gold")})`} stroke-width="1"/>
  </g>

  <!-- arms -->
  <g class="arm arm-l"><rect x="17" y="70" width="10" height="20" rx="5" fill=${`url(#${g("shell")})`} stroke=${`url(#${g("gold")})`} stroke-width="1.2"/><circle cx="22" cy="91" r="4" fill=${`url(#${g("gold")})`}/></g>
  <g class="arm arm-r"><rect x="93" y="70" width="10" height="20" rx="5" fill=${`url(#${g("shell")})`} stroke=${`url(#${g("gold")})`} stroke-width="1.2"/><circle cx="98" cy="91" r="4" fill=${`url(#${g("gold")})`}/></g>

  <!-- body -->
  <path d="M30 70 C30 62 38 58 60 58 C82 58 90 62 90 70 L88 88 C86 96 76 100 60 100 C44 100 34 96 32 88 Z"
        fill=${`url(#${g("shell")})`} stroke=${`url(#${g("gold")})`} stroke-width="1.6"/>
  <path d="M36 76 Q60 82 84 76" fill="none" stroke=${`url(#${g("gold")})`} stroke-width="1.4" opacity="0.85"/>
  <circle class="core" cx="60" cy="88" r="4.2" fill=${`url(#${g("eye")})`}/>
  <circle class="core-glow" cx="60" cy="88" r="9" fill=${`url(#${g("glow")})`}/>

  <!-- antenna -->
  <path d="M60 18 L60 8" stroke=${`url(#${g("gold")})`} stroke-width="2.2" stroke-linecap="round"/>
  <circle class="ant-glow" cx="60" cy="6" r="8" fill=${`url(#${g("glow")})`}/>
  <circle class="ant" cx="60" cy="6" r="3.6" fill=${`url(#${g("eye")})`}/>

  <!-- head -->
  <g class="head">
    <rect x="18" y="16" width="84" height="50" rx="24" fill=${`url(#${g("shell")})`} stroke=${`url(#${g("gold")})`} stroke-width="1.8"/>
    <rect x="12" y="33" width="8" height="16" rx="4" fill=${`url(#${g("gold")})`}/>
    <rect x="100" y="33" width="8" height="16" rx="4" fill=${`url(#${g("gold")})`}/>
    <rect x="26" y="23" width="68" height="36" rx="17" fill=${`url(#${g("visor")})`} stroke="#000" stroke-opacity="0.6"/>
    <path d="M33 28 Q46 24 58 25" stroke="#ffffff" stroke-opacity="0.22" stroke-width="2.4" fill="none" stroke-linecap="round"/>
    <g class="eyes">
      <g class="eye eye-l" transform="translate(46 41)">
        <ellipse class="eye-glow" rx="9" ry="9" fill=${`url(#${g("glow")})`}/>
        <rect class="eye-open" x="-4.6" y="-6.6" width="9.2" height="13.2" rx="4.6" fill=${`url(#${g("eye")})`}/>
        <path class="eye-happy" d="M-5 2 Q0 -5 5 2" stroke=${`url(#${g("eye")})`} stroke-width="3" fill="none" stroke-linecap="round"/>
        <circle class="eye-spark" cx="1.6" cy="-3" r="1.4" fill="#fff"/>
      </g>
      <g class="eye eye-r" transform="translate(74 41)">
        <ellipse class="eye-glow" rx="9" ry="9" fill=${`url(#${g("glow")})`}/>
        <rect class="eye-open" x="-4.6" y="-6.6" width="9.2" height="13.2" rx="4.6" fill=${`url(#${g("eye")})`}/>
        <path class="eye-happy" d="M-5 2 Q0 -5 5 2" stroke=${`url(#${g("eye")})`} stroke-width="3" fill="none" stroke-linecap="round"/>
        <circle class="eye-spark" cx="1.6" cy="-3" r="1.4" fill="#fff"/>
      </g>
    </g>
    <path class="mouth" d="M55 52 Q60 56 65 52" stroke="#ffe7a3" stroke-width="1.8" fill="none" stroke-linecap="round" opacity="0.9"/>
    <ellipse cx="35" cy="51" rx="4" ry="2" fill="#ff9e7a" opacity="0.22"/>
    <ellipse cx="85" cy="51" rx="4" ry="2" fill="#ff9e7a" opacity="0.22"/>
  </g>
</svg>`;
}

/** Character styles (host provides --bank, --thrust, data-mood, data-blink). */
export const jetCharacterStyles = css`
  .jet-svg {
    width: 100%;
    height: 100%;
    overflow: visible;
    display: block;
    filter: drop-shadow(0 10px 18px rgba(0, 0, 0, 0.55)) drop-shadow(0 0 14px rgba(242, 199, 102, 0.18));
  }
  .bob {
    width: 100%;
    height: 100%;
    animation: jet-bob 2.6s ease-in-out infinite;
    transform-origin: 50% 60%;
  }
  .tilt {
    width: 100%;
    height: 100%;
    transform: rotate(calc(var(--bank, 0) * 1deg));
    transform-origin: 50% 55%;
    transition: transform 120ms linear;
  }
  @keyframes jet-bob {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-5px); }
  }
  .flame {
    transform-box: fill-box;
  }
  .flame-core,
  .flame-inner,
  .flame-glow {
    transform-box: fill-box;
    transform-origin: 50% 0%;
    transform: scaleY(calc(0.45 + var(--thrust, 0.3) * 0.9)) scaleX(calc(0.85 + var(--thrust, 0.3) * 0.25));
    transition: transform 140ms ease-out;
  }
  .flame-core {
    animation: jet-flicker 0.11s steps(2) infinite alternate;
  }
  .flame-r .flame-core {
    animation-delay: 0.05s;
  }
  @keyframes jet-flicker {
    from { opacity: 0.86; }
    to { opacity: 1; }
  }
  .eye-open,
  .eye-glow {
    transform-box: fill-box;
    transform-origin: 50% 50%;
    transition: transform 90ms ease-in-out;
  }
  .eye-happy {
    opacity: 0;
  }
  :host([data-blink]) .eye-open {
    transform: scaleY(0.08);
  }
  :host([data-mood="happy"]) .eye-open,
  :host([data-mood="wave"]) .eye-open {
    opacity: 0;
  }
  :host([data-mood="happy"]) .eye-happy,
  :host([data-mood="wave"]) .eye-happy {
    opacity: 1;
  }
  :host([data-mood="happy"]) .eye-spark,
  :host([data-mood="wave"]) .eye-spark {
    opacity: 0;
  }
  :host([data-mood="focus"]) .eye-open {
    transform: scaleY(0.72) translateX(1.2px);
  }
  :host([data-mood="flying"]) .eye-open {
    transform: scale(1.08, 1.12);
  }
  :host([data-mood="think"]) .eye-l .eye-open {
    transform: scaleY(0.55) translateY(-1px);
  }
  :host([data-mood="think"]) .mouth {
    d: path("M56 53 L64 53");
  }
  :host([data-mood="flying"]) .mouth {
    d: path("M57 52 Q60 56.5 63 52 Z");
  }
  .arm {
    transform-box: fill-box;
    transform-origin: 50% 10%;
    transition: transform 260ms cubic-bezier(0.3, 1.4, 0.5, 1);
  }
  :host([data-mood="wave"]) .arm-r {
    animation: jet-wave 0.42s ease-in-out 3 alternate;
  }
  :host([data-mood="focus"]) .arm-r,
  :host([data-pointing="left"]) .arm-l {
    transform: rotate(56deg);
  }
  :host([data-pointing="right"]) .arm-r {
    transform: rotate(-120deg);
  }
  :host([data-pointing="left"]) .arm-l {
    transform: rotate(120deg);
  }
  :host([data-mood="flying"]) .arm-l {
    transform: rotate(26deg);
  }
  :host([data-mood="flying"]) .arm-r {
    transform: rotate(-26deg);
  }
  @keyframes jet-wave {
    from { transform: rotate(-150deg); }
    to { transform: rotate(-110deg); }
  }
  .ant,
  .ant-glow,
  .core-glow {
    animation: jet-pulse 2.2s ease-in-out infinite;
    transform-box: fill-box;
    transform-origin: 50% 50%;
  }
  @keyframes jet-pulse {
    0%, 100% { opacity: 0.75; }
    50% { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .bob,
    .flame-core,
    .ant,
    .ant-glow,
    .core-glow,
    :host([data-mood="wave"]) .arm-r {
      animation: none !important;
    }
    .tilt {
      transform: none !important;
    }
  }
`;
