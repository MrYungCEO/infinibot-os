/**
 * furniture-wallstreet.ts — 90s trading-floor pieces: LED ticker wall,
 * 6-screen trading desk, mahogany partner desk, banker's lamp, chesterfield,
 * bronze bull, brass rail, world clocks, red runner, back-bar, globe bar.
 */
import * as THREE from "three";
import { registerFurniture, type FurnitureBuildContext } from "../editor/scene-port";
import { cushion, monitor, screenMaterial } from "./furniture-common";
import {
  M,
  at,
  cyl,
  finish,
  grp,
  lathe,
  legs4,
  pointGlow,
  rbox,
  sphere,
  std,
  textTexture,
  tinted,
  torus,
  wantsLights,
} from "./three-kit";

const TICKERS =
  "AAPL 31.25 ▲0.75   IBM 104.50 ▼1.25   GE 52.12 ▲0.50   MSFT 88.38 ▲2.12   INFINI 6.50 ▲4.00   DOW 3,754 ▲38   KO 41.88 ▼0.25   XOM 61.75 ▲0.62   ";

function tickerWall({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const tape = textTexture("ticker-tape", 2048, 64, (ctx, w, h) => {
    ctx.fillStyle = "#050302";
    ctx.fillRect(0, 0, w, h);
    ctx.font = "bold 44px 'Courier New', monospace";
    ctx.textBaseline = "middle";
    let x = 0;
    const parts = (TICKERS + TICKERS).split("   ");
    for (const p of parts) {
      ctx.fillStyle = p.includes("▼") ? "#ff3b30" : p.includes("INFINI") ? "#ffd54a" : "#35ff6a";
      ctx.fillText(p, x, h / 2);
      x += ctx.measureText(`${p}   `).width;
      if (x > w) break;
    }
    // LED dot mask
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    for (let yy = 0; yy < h; yy += 4) ctx.fillRect(0, yy, w, 1);
    for (let xx = 0; xx < w; xx += 4) ctx.fillRect(xx, 0, 1, h);
  });
  const board = textTexture("ticker-board", 512, 256, (ctx, w, h) => {
    ctx.fillStyle = "#040404";
    ctx.fillRect(0, 0, w, h);
    ctx.font = "bold 22px 'Courier New', monospace";
    const rows = ["NYSE", "NASDAQ", "AMEX", "S&P 500", "BONDS 30Y", "GOLD", "YEN", "CRUDE"];
    rows.forEach((r, i) => {
      ctx.fillStyle = "#ffbf3f";
      ctx.fillText(r, 12, 28 + i * 30);
      const up = (i * 7) % 3 !== 0;
      ctx.fillStyle = up ? "#35ff6a" : "#ff3b30";
      ctx.fillText(`${(100 + i * 37.3).toFixed(2)} ${up ? "▲" : "▼"}${(0.25 + i * 0.13).toFixed(2)}`, 250, 28 + i * 30);
    });
  });
  const frame = at(rbox(7.0, 2.4, 0.22, M.mahogany(), 0.03), 0, 2.1, 0);
  const brassTrim = grp(at(rbox(7.06, 0.05, 0.25, M.brass(), 0.01), 0, 3.32, 0), at(rbox(7.06, 0.05, 0.25, M.brass(), 0.01), 0, 0.88, 0));
  const tapeMat = std("ticker-tape", { color: "#000", emissive: "#ffffff", emissiveMap: tape, emissiveIntensity: tape ? 1.6 : 0 });
  const tapeMesh = at(new THREE.Mesh(new THREE.PlaneGeometry(6.8, 0.36), tapeMat), 0, 2.95, 0.115);
  if (tape) {
    tapeMesh.onBeforeRender = () => {
      tape.offset.x = (performance.now() / 24000) % 1;
    };
  }
  const boards = grp();
  for (let i = 0; i < 3; i++) {
    const m = std("ticker-board", { color: "#000", emissive: "#ffffff", emissiveMap: board, emissiveIntensity: board ? 1.2 : 0 });
    boards.add(at(new THREE.Mesh(new THREE.PlaneGeometry(2.1, 1.5), m), -2.25 + i * 2.25, 1.9, 0.115));
  }
  const clockTex = textTexture("ticker-clock", 256, 64, (ctx, w, h) => {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#ff3b30";
    ctx.font = "bold 46px 'Courier New', monospace";
    ctx.fillText("09:30:00", 12, 48);
  });
  const clock = at(new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.25), std("ticker-clock", { color: "#000", emissive: "#fff", emissiveMap: clockTex, emissiveIntensity: clockTex ? 1.4 : 0 })), 0, 3.55, 0.03);
  const clockBox = at(rbox(1.1, 0.32, 0.06, M.blackMetal(), 0.01), 0, 3.55, 0);
  const g = grp(frame, brassTrim, tapeMesh, boards, clockBox, clock);
  if (wantsLights(lighting)) g.add(at(pointGlow("#5dff8a", 3, 6), 0, 2.4, 1.2));
  void item;
  return finish(g, "ticker-wall");
}

function bankerLamp({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const base = at(rbox(0.26, 0.03, 0.16, M.brass(), 0.01), 0, 0.775, 0);
  const stem = at(cyl(0.01, 0.01, 0.28, M.brass(), 10), 0, 0.92, -0.03);
  const shadeGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.34, 24, 1, true, 0, Math.PI);
  const shade = new THREE.Mesh(shadeGeo, tinted(M.greenGlass(), item.color));
  shade.rotation.set(0, 0, Math.PI / 2);
  shade.position.set(0, 1.08, 0.0);
  const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.33, 24, 1, true, 0, Math.PI), std("warmGlowBack", { color: "#ffe2a8", emissive: "#ffcf73", emissiveIntensity: 2.2, side: THREE.BackSide }));
  inner.rotation.copy(shade.rotation);
  inner.position.copy(shade.position);
  const chain = at(cyl(0.003, 0.003, 0.12, M.brass(), 4), 0.1, 1.0, 0.04);
  const g = grp(base, stem, shade, inner, chain);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffd27a", 0.9, 2.2), 0, 0.98, 0.05));
  return finish(g, "banker-lamp");
}

function tradingDesk({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const wood = tinted(M.mahogany(), item.color);
  const top = at(rbox(3.2, 0.05, 1.05, wood, 0.015), 0, 0.74, 0);
  const edge = at(rbox(3.22, 0.02, 0.04, M.brass(), 0.008), 0, 0.73, 0.52);
  const modesty = at(rbox(3.0, 0.64, 0.04, wood, 0.01), 0, 0.38, -0.45);
  const sides = grp(at(rbox(0.06, 0.72, 0.95, wood, 0.01), -1.55, 0.36, 0), at(rbox(0.06, 0.72, 0.95, wood, 0.01), 1.55, 0.36, 0));
  const riser = at(rbox(3.0, 0.06, 0.3, M.blackMetal(), 0.01), 0, 0.8, -0.32);
  const screens = grp();
  // two stations, each with a 3x? bank (2 lower + 1 upper) => 6 screens total
  const kinds: Array<Parameters<typeof screenMaterial>[0]> = ["chart", "dash", "chart", "chart", "code", "chart"];
  let i = 0;
  for (const sx of [-0.78, 0.78]) {
    for (const [dx, dy, ry] of [
      [-0.36, 1.06, 0.2],
      [0.36, 1.06, -0.2],
      [0, 1.42, 0],
    ] as const) {
      screens.add(at(monitor(0.56, 0.32, kinds[i++ % kinds.length]), sx + dx, dy, -0.3, ry, dy > 1.2 ? 0.12 : 0));
    }
    screens.add(at(rbox(0.42, 0.018, 0.13, M.graphite(), 0.006), sx, 0.775, 0.2));
    // turret phone
    screens.add(at(rbox(0.24, 0.06, 0.18, M.graphite(), 0.01), sx + 0.45, 0.8, 0.12, -0.3, -0.25));
    screens.add(at(torus(0.05, 0.012, M.blackMetal(), Math.PI), sx + 0.45, 0.86, 0.12, -0.3));
  }
  const papers = grp(
    at(rbox(0.21, 0.01, 0.3, std("paper-plain", { color: "#f5f1e6", roughness: 0.9 }), 0.002), -0.1, 0.775, 0.25, 0.3),
    at(rbox(0.21, 0.01, 0.3, std("paper-plain", { color: "#f5f1e6", roughness: 0.9 }), 0.002), 0.05, 0.783, 0.27, -0.2),
  );
  const g = grp(top, edge, modesty, sides, riser, screens, papers);
  if (wantsLights(lighting)) g.add(at(pointGlow("#9ad7ff", 0.8, 2.5), 0, 1.2, 0.4));
  return finish(g, "trading-desk");
}

function mahoganyDesk({ item }: FurnitureBuildContext): THREE.Object3D {
  const wood = tinted(M.mahogany(), item.color);
  const top = at(rbox(2.5, 0.07, 1.15, wood, 0.025), 0, 0.76, 0);
  const leather = at(rbox(1.5, 0.005, 0.7, M.greenFelt(), 0.002), 0, 0.797, 0.02);
  const peds = grp();
  for (const sx of [-1, 1]) {
    peds.add(at(rbox(0.7, 0.72, 1.05, wood, 0.02), sx * 0.86, 0.36, 0));
    for (let r = 0; r < 3; r++) {
      peds.add(at(rbox(0.6, 0.2, 0.02, wood, 0.01), sx * 0.86, 0.16 + r * 0.22, 0.53));
      peds.add(at(torus(0.025, 0.006, M.brass(), Math.PI), sx * 0.86, 0.18 + r * 0.22, 0.55, 0, 0, Math.PI));
    }
  }
  const plinth = at(rbox(2.55, 0.06, 1.2, M.ebony(), 0.01), 0, 0.03, 0);
  const pen = at(cyl(0.006, 0.006, 0.16, M.gold(), 8), 0.3, 0.81, 0.15, 0.6, 0, Math.PI / 2);
  const humidor = at(rbox(0.3, 0.1, 0.2, M.walnut(), 0.01), -0.85, 0.845, -0.3);
  const phone = grp(at(rbox(0.22, 0.07, 0.18, M.ebony(), 0.02), 0.85, 0.83, -0.3), at(torus(0.06, 0.015, M.ebony(), Math.PI), 0.85, 0.88, -0.3));
  const mon = at(monitor(0.62, 0.36, "chart"), 0, 1.1, -0.35);
  return finish(grp(top, leather, peds, plinth, pen, humidor, phone, mon), "mahogany-desk");
}

function leatherExecChair({ item }: FurnitureBuildContext): THREE.Object3D {
  const lea = tinted(M.oxblood(), item.color);
  const seat = at(cushion(0.62, 0.14, 0.6, lea), 0, 0.5, 0);
  const back = at(cushion(0.62, 0.86, 0.14, lea), 0, 1.0, -0.28, 0, -0.1);
  const tufts = grp();
  for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) tufts.add(at(sphere(0.012, M.brass(), 6), -0.18 + c * 0.18, 0.75 + r * 0.17, -0.2 + r * 0.017));
  const arms = grp(at(cushion(0.12, 0.2, 0.56, lea), -0.36, 0.66, 0), at(cushion(0.12, 0.2, 0.56, lea), 0.36, 0.66, 0));
  const post = at(cyl(0.035, 0.035, 0.32, M.chrome(), 12), 0, 0.28, 0);
  const star = grp();
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    star.add(at(rbox(0.34, 0.035, 0.06, M.chrome(), 0.012), Math.cos(a) * 0.16, 0.08, Math.sin(a) * 0.16, -a));
    star.add(at(sphere(0.035, M.blackMetal(), 10), Math.cos(a) * 0.32, 0.035, Math.sin(a) * 0.32));
  }
  return finish(grp(seat, back, tufts, arms, post, star), "leather-exec-chair");
}

function chesterfield({ item }: FurnitureBuildContext): THREE.Object3D {
  const lea = tinted(M.oxblood(), item.color);
  const base = at(rbox(2.4, 0.28, 0.95, lea, 0.06), 0, 0.3, 0);
  const back = at(rbox(2.4, 0.42, 0.22, lea, 0.08), 0, 0.68, -0.37);
  const arms = grp();
  for (const sx of [-1, 1]) {
    const roll = at(cyl(0.17, 0.17, 0.95, lea, 20), sx * 1.1, 0.68, 0, 0, Math.PI / 2);
    arms.add(roll, at(rbox(0.3, 0.38, 0.95, lea, 0.06), sx * 1.08, 0.45, 0));
  }
  const backRoll = at(cyl(0.12, 0.12, 2.4, lea, 20), 0, 0.88, -0.37, 0, 0, Math.PI / 2);
  const seats = grp(at(cushion(1.0, 0.14, 0.7, lea), -0.5, 0.5, 0.08), at(cushion(1.0, 0.14, 0.7, lea), 0.5, 0.5, 0.08));
  const tufts = grp();
  for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) tufts.add(at(sphere(0.012, M.ebony(), 6), -0.96 + c * 0.24 + (r % 2) * 0.12, 0.58 + r * 0.1, -0.25));
  const feet = grp();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) feet.add(at(lathe([[0, 0], [0.04, 0], [0.05, 0.06], [0.035, 0.14], [0, 0.14]], M.walnut(), 12), sx * 1.1, 0, sz * 0.38));
  return finish(grp(base, back, arms, backRoll, seats, tufts, feet), "chesterfield");
}

function bullStatue(): THREE.Object3D {
  const bronze = M.bronze();
  const body = at(sphere(0.32, bronze, 24), 0, 0.72, 0);
  body.scale.set(1.9, 1.0, 1.05);
  const chest = at(sphere(0.3, bronze, 20), 0.42, 0.78, 0);
  chest.scale.set(1.0, 1.15, 1.1);
  const head = at(sphere(0.17, bronze, 18), 0.78, 0.58, 0);
  head.scale.set(1.3, 0.95, 0.9);
  const horns = grp(at(torus(0.12, 0.022, bronze, Math.PI * 0.8), 0.78, 0.74, 0.12, 0.3, 0.2), at(torus(0.12, 0.022, bronze, Math.PI * 0.8), 0.78, 0.74, -0.12, -0.3, -0.2));
  const legs = grp();
  for (const [x, z, r] of [
    [0.5, 0.14, -0.35],
    [0.4, -0.14, 0.15],
    [-0.45, 0.15, 0.35],
    [-0.5, -0.15, -0.1],
  ] as const) {
    legs.add(at(cyl(0.06, 0.045, 0.55, bronze, 10), x, 0.36, z, 0, 0, r));
  }
  const tail = at(torus(0.2, 0.015, bronze, Math.PI * 0.8), -0.62, 0.8, 0, 0, Math.PI / 2, 0.5);
  const plinth = at(rbox(1.6, 0.12, 0.8, M.blackMarble(), 0.02), 0, 0.06, 0);
  return finish(grp(plinth, body, chest, head, horns, legs, tail), "bull-statue");
}

function brassRail(): THREE.Object3D {
  const g = grp(at(cyl(0.025, 0.025, 3.0, M.brass(), 16), 0, 0.95, 0, 0, 0, Math.PI / 2));
  for (const x of [-1.45, 0, 1.45]) {
    g.add(at(lathe([[0, 0], [0.12, 0], [0.12, 0.04], [0.04, 0.08], [0.03, 0.9], [0.05, 0.92], [0.05, 0.98], [0, 0.98]], M.brass(), 18), x, 0, 0));
  }
  return finish(g, "brass-rail");
}

function worldClocks(): THREE.Object3D {
  const g = grp();
  const cities = ["NEW YORK", "LONDON", "TOKYO", "HONG KONG"];
  cities.forEach((city, i) => {
    const x = -1.2 + i * 0.8;
    const face = textTexture(`clock:${city}`, 128, 128, (ctx, w, h) => {
      ctx.fillStyle = "#f6efe0";
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#1a1a1a";
      ctx.lineWidth = 3;
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(w / 2 + Math.cos(a) * 50, h / 2 + Math.sin(a) * 50);
        ctx.lineTo(w / 2 + Math.cos(a) * 58, h / 2 + Math.sin(a) * 58);
        ctx.stroke();
      }
      const hr = ((i * 5 + 9) % 12) / 12;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(w / 2, h / 2);
      ctx.lineTo(w / 2 + Math.sin(hr * Math.PI * 2) * 30, h / 2 - Math.cos(hr * Math.PI * 2) * 30);
      ctx.moveTo(w / 2, h / 2);
      ctx.lineTo(w / 2, h / 2 - 45);
      ctx.stroke();
    });
    const disc = at(new THREE.Mesh(new THREE.CircleGeometry(0.26, 32), std(`clockface:${city}`, { color: face ? "#fff" : "#f6efe0", map: face, roughness: 0.4 })), x, 2.3, 0.04);
    const rim = at(torus(0.27, 0.025, M.brass()), x, 2.3, 0.03);
    const label = textTexture(`clocklabel:${city}`, 256, 48, (ctx, w, h) => {
      ctx.fillStyle = "#c9a24a";
      ctx.font = "bold 28px Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText(city, w / 2, h - 12);
    });
    const plate = at(new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.13), std(`clocklbl:${city}`, { color: "#000", emissive: "#fff", emissiveMap: label, emissiveIntensity: label ? 0.8 : 0, transparent: true, alphaMap: label ?? undefined })), x, 1.92, 0.04);
    g.add(disc, rim, plate);
  });
  g.add(at(rbox(3.2, 0.9, 0.03, M.mahogany(), 0.01), 0, 2.15, 0));
  return finish(g, "world-clocks");
}

function carpetRunner({ item }: FurnitureBuildContext): THREE.Object3D {
  const runner = at(rbox(1.4, 0.02, 6.0, tinted(std("runner", { color: "#8f1115", roughness: 0.95 }), item.color), 0.005), 0, 0.012, 0);
  const trims = grp(at(rbox(0.04, 0.025, 6.0, M.gold(), 0.005), -0.66, 0.014, 0), at(rbox(0.04, 0.025, 6.0, M.gold(), 0.005), 0.66, 0.014, 0));
  return finish(grp(runner, trims), "carpet-runner");
}

function liquorShelf({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const g = grp(at(rbox(3.0, 2.4, 0.06, M.mahogany(), 0.01), 0, 1.2, -0.2));
  const mirror = at(new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.5), std("mirror", { color: "#9aa3ad", roughness: 0.02, metalness: 1 })), 0, 1.55, -0.165);
  g.add(mirror);
  const cols = ["#5c2a0a", "#7a4a10", "#2d5a2a", "#c7b48a", "#3a0d0d", "#e6edf2", "#a0521a"];
  for (let s = 0; s < 3; s++) {
    const y = 0.95 + s * 0.5;
    g.add(at(rbox(2.9, 0.03, 0.4, M.brass(), 0.01), 0, y, 0));
    for (let i = 0; i < 14; i++) {
      const c = cols[(i + s * 3) % cols.length];
      const h = 0.26 + ((i * 5 + s) % 4) * 0.03;
      g.add(at(lathe([[0, 0], [0.04, 0], [0.042, h * 0.65], [0.015, h * 0.85], [0.015, h], [0, h]], std(`bottle:${c}`, { color: c, roughness: 0.08, transparent: true, opacity: 0.85 }), 12), -1.3 + i * 0.2, y + 0.015, 0.02));
    }
  }
  g.add(at(rbox(3.0, 0.85, 0.42, M.mahogany(), 0.02), 0, 0.43, 0));
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffb04a", 2, 3.5), 0, 1.6, 0.6));
  return finish(g, "liquor-shelf");
}

function globeBar(): THREE.Object3D {
  const stand = grp(
    at(cyl(0.3, 0.32, 0.04, M.walnut(), 24), 0, 0.02, 0),
    at(lathe([[0, 0], [0.05, 0], [0.07, 0.15], [0.04, 0.35], [0.06, 0.48], [0, 0.48]], M.walnut(), 16), 0, 0.02, 0),
  );
  const tex = textTexture("globe", 256, 128, (ctx, w, h) => {
    ctx.fillStyle = "#d9c38a";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#8a6a3a";
    for (const [x, y, rx, ry] of [
      [50, 40, 30, 22],
      [70, 85, 18, 28],
      [140, 40, 40, 20],
      [150, 80, 15, 25],
      [205, 90, 18, 12],
    ])
      {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = "#6a4a2a";
    for (let x = 0; x < w; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
  });
  const globe = at(sphere(0.3, std("globe", { color: tex ? "#fff" : "#d9c38a", map: tex, roughness: 0.35 }), 32), 0, 0.82, 0, 0.4, 0.2);
  const meridian = at(torus(0.33, 0.012, M.brass(), Math.PI * 1.4), 0, 0.82, 0, 0, 0, -0.5);
  return finish(grp(stand, globe, meridian, legs4(0.4, 0.4, 0.5, M.walnut(), 0.02, 0.02, 0.015)), "globe-bar");
}

const BUILDERS: Record<string, (ctx: FurnitureBuildContext) => THREE.Object3D> = {
  "ticker-wall": tickerWall,
  "banker-lamp": bankerLamp,
  "trading-desk": tradingDesk,
  "mahogany-desk": mahoganyDesk,
  "leather-exec-chair": leatherExecChair,
  chesterfield,
  "bull-statue": bullStatue,
  "brass-rail": brassRail,
  "world-clocks": worldClocks,
  "carpet-runner": carpetRunner,
  "liquor-shelf": liquorShelf,
  "globe-bar": globeBar,
};

export const WALLSTREET_TYPES = Object.keys(BUILDERS);

export function registerWallStreetFurniture(): void {
  for (const [type, b] of Object.entries(BUILDERS)) registerFurniture(type, b);
}
