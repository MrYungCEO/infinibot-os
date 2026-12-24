/**
 * Shaders of the phone office. Lamp and sky light is baked (vertex colours /
 * floor lightmap); the sun is one static height map looked up per pixel, so
 * desks, walls and people all get real window light without a shadow pass.
 * Everything works in linear light and leaves through one film curve.
 */
import * as THREE from "three";

/** Shared per-frame uniforms (one object, referenced by every material). */
export const shared = {
  uTime: { value: 0 },
  uFog: { value: new THREE.Color(0x0c1222) },
  uFogD: { value: 0.006 },
  /** Orbit: camera direction over the ground (walls facing it drop); walk: 0. */
  uView: { value: new THREE.Vector2() },
  /** Height kept by dropped walls (1 = full). */
  uCut: { value: 0.16 },
  uLight: { value: null as THREE.Texture | null },
  /** lightmap: world xz → uv (scale.xy, offset.zw). */
  uLightT: { value: new THREE.Vector4(1, 1, 0, 0) },
  /** Highest thing between a floor point and the sun (height / SUN_H). */
  uSun: { value: null as THREE.Texture | null },
  uSunT: { value: new THREE.Vector4(1, 1, 0, 0) },
  /** Metres a sun ray moves sideways per metre of height. */
  uSunK: { value: new THREE.Vector2() },
  uSunC: { value: new THREE.Color(0, 0, 0) },
  uSunD: { value: new THREE.Vector3(0, 1, 0) },
  uSunPx: { value: new THREE.Vector2(0.001, 0.001) },
  /** Seen from above, blurred: r = height, g = touches the floor. */
  uAo: { value: null as THREE.Texture | null },
  uAoT: { value: new THREE.Vector4(1, 1, 0, 0) },
  /** Tiling grain: r wood, g weave, b leather / stone, a brushed. */
  uDetail: { value: null as THREE.Texture | null },
  uWarm: { value: new THREE.Color(1, 1, 1) },
};

/** Baked light and vertex colours are stored as sqrt(v / range). */
export const LIGHT_RANGE = 8;
export const COLOR_RANGE = 6;
export const SUN_H = 3.2;
export const AO_H = 1.3;

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);

export const TONE = `vec3 tone(vec3 c){ c *= 0.98; c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14); return pow(clamp(c, 0.0, 1.0), vec3(0.4545)); }`;
/** Same curve on the CPU (one channel). */
export function toneByte(v: number): number {
  const c = Math.max(0, v) * 0.98;
  const t = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  return Math.round(Math.pow(Math.min(1, Math.max(0, t)), 0.4545) * 255);
}

export const SUN = `uniform sampler2D uSun; uniform vec4 uSunT; uniform vec2 uSunK; uniform vec2 uSunPx;
  vec2 sunUv(vec3 p){ return (p.xz - p.y * uSunK) * uSunT.xy + uSunT.zw; }
  float sunTap(vec2 q, float y){ return 1.0 - smoothstep(0.0, 0.05, texture2D(uSun, q).r * ${f(SUN_H)} - y); }
  float sunAt(vec3 p){ vec2 q = sunUv(p); float y = p.y + 0.055;
    return 0.25 * (sunTap(q + uSunPx * vec2(-0.45, -1.1), y) + sunTap(q + uSunPx * vec2(1.1, -0.45), y) + sunTap(q + uSunPx * vec2(0.45, 1.1), y) + sunTap(q + uSunPx * vec2(-1.1, 0.45), y)); }`;

/** What shiny things see: warm room, bright windows up-sun, rows of lamps. */
export const ENV = `uniform vec3 uWarm; vec3 envAt(vec3 d){ vec3 c = mix(vec3(0.09, 0.05, 0.035), vec3(0.5, 0.34, 0.22), smoothstep(-0.5, 0.9, d.y));
    c += vec3(1.7, 1.3, 0.85) * smoothstep(0.45, 0.7, -d.x) * smoothstep(-0.12, 0.02, d.y) * (1.0 - smoothstep(0.4, 0.55, d.y));
    c += vec3(1.8, 1.2, 0.6) * smoothstep(0.55, 0.9, sin(d.x * 7.0 + 0.6) * sin(d.z * 7.0 + 1.0)) * smoothstep(0.25, 0.45, d.y); return c * uWarm; }`;

const FOG_V = `varying float vFog; uniform float uFogD;`;
const FOG_VM = `vFog = 1.0 - exp(-pow(length(mv.xyz) * uFogD, 2.0));`;
const CUT = `
attribute vec2 aOut; uniform vec2 uView; uniform float uCut;
float cutY(float y){
  if (dot(aOut, aOut) < 0.01) return y;
  float k = smoothstep(0.02, 0.3, dot(aOut, uView));
  return y * mix(1.0, uCut, k);
}`;

const base = (over: THREE.ShaderMaterialParameters): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({ toneMapped: false, ...over, uniforms: { ...shared, ...(over.uniforms ?? {}) } });

/**
 * Static geometry. aCol = colour × baked light (a: polish), aSun = colour × sun
 * (0 where the face looks away), aMat = how much of each grain, aUvd = grain uv.
 * `wall` adds the camera cutaway.
 */
export function flatMaterial(opts: { wall?: boolean } = {}): THREE.ShaderMaterial {
  return base({
    vertexShader: `attribute vec4 aCol; attribute vec4 aSun; attribute vec4 aMat; attribute vec4 aNrm; attribute vec2 aUvd;
      varying vec4 vC; varying vec3 vS; varying vec4 vM; varying vec3 vN; varying vec3 vP; varying vec2 vD; ${FOG_V} ${opts.wall ? CUT : "uniform sampler2D uAo; uniform vec4 uAoT;"}
      void main(){ vS = aSun.rgb; vM = aMat; vN = aNrm.xyz; vP = position; vD = aUvd / 1024.0; vec3 p = position; float ao = 1.0;
        ${opts.wall ? "p.y = cutY(p.y);" : `ao = 1.0 - 0.3 * clamp((texture2D(uAo, (p.xz + vN.xz * 0.06) * uAoT.xy + uAoT.zw).r * ${f(AO_H)} - p.y) * 1.6, 0.0, 1.0);`}
        vC = vec4(aCol.rgb * ao, aCol.a);
        vec4 mv = viewMatrix * vec4(p, 1.0); ${FOG_VM} gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `${SUN} ${TONE} ${ENV} uniform sampler2D uDetail; uniform vec3 uFog;
      varying vec4 vC; varying vec3 vS; varying vec4 vM; varying vec3 vN; varying vec3 vP; varying vec2 vD; varying float vFog;
      void main(){ vec4 d = texture2D(uDetail, vD) - 0.5; float k = max(0.0, 1.0 + dot(d, vM) * 2.0);
        vec3 c = vC.rgb * vC.rgb * ${f(COLOR_RANGE)};
        if (vS.r + vS.g + vS.b > 0.004) c += vS * vS * ${f(COLOR_RANGE)} * sunAt(vP);
        c *= k;
        if (vC.a > 0.02) { vec3 V = normalize(cameraPosition - vP), N = normalize(vN); float f5 = pow(1.0 - max(dot(N, V), 0.0), 4.0);
          vec3 r = envAt(reflect(-V, N)); float lum = min(1.0, dot(c, vec3(0.6)) + 0.25);
          c += r * mix(vec3(0.05 + 0.5 * f5) * vC.a, c * 1.5 + 0.03, smoothstep(0.45, 0.8, vC.a)) * lum; }
        gl_FragColor = vec4(mix(tone(c), uFog, vFog), 1.0); }`,
  });
}

/** Panes: nearly clear face-on, picking up the room at a slant. */
export function glassMaterial(): THREE.ShaderMaterial {
  return base({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `attribute vec4 aCol; varying vec4 vC; varying vec3 vP; ${FOG_V}
      void main(){ vC = aCol; vP = position; vec4 mv = viewMatrix * vec4(position, 1.0); ${FOG_VM} gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `${ENV} varying vec4 vC; varying vec3 vP; varying float vFog; uniform vec3 uFog;
      void main(){ vec3 N = normalize(cross(dFdx(vP), dFdy(vP))); vec3 V = normalize(cameraPosition - vP); if (dot(N, V) < 0.0) N = -N;
        float fr = 0.05 + 0.95 * pow(1.0 - dot(N, V), 4.0); vec3 r = pow(clamp(envAt(reflect(-V, N)), 0.0, 1.0), vec3(0.6));
        float a = clamp(vC.a + fr * 0.4, 0.0, 0.92); gl_FragColor = vec4(mix(mix(vC.rgb, r, fr / (fr + vC.a)), uFog, vFog), a); }`,
  });
}

/** Textured walls: painted surface × baked lamp light + window light. aCol.a = how much the face looks at the sun. */
export function wallMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  return base({
    uniforms: { uMap: { value: map } },
    vertexShader: `attribute vec4 aCol; attribute vec2 aUv; varying vec4 vC; varying vec2 vUv2; varying vec3 vP; ${FOG_V} ${CUT}
      void main(){ vC = aCol; vUv2 = aUv; vP = position; vec3 p = position; p.y = cutY(p.y);
        vec4 mv = viewMatrix * vec4(p, 1.0); ${FOG_VM} gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `${SUN} ${TONE} uniform sampler2D uMap; uniform vec3 uSunC; varying vec4 vC; varying vec2 vUv2; varying vec3 vP; varying float vFog; uniform vec3 uFog;
      void main(){ vec3 a = texture2D(uMap, vUv2).rgb; vec3 l = vC.rgb * vC.rgb * ${f(LIGHT_RANGE)};
        if (vC.a > 0.01) l += uSunC * vC.a * sunAt(vP);
        gl_FragColor = vec4(mix(tone(a * a * l), uFog, vFog), 1.0); }`,
  });
}

/** Floors: painted surface × lightmap, soft reflections on polished ones, broad tone changes so tiling never shows. */
export function floorMaterial(map: THREE.Texture, gloss: number): THREE.ShaderMaterial {
  return base({
    uniforms: { uMap: { value: map }, uGloss: { value: gloss } },
    vertexShader: `attribute vec2 aUv; varying vec2 vUv2; varying vec2 vL; varying vec3 vP; uniform vec4 uLightT; ${FOG_V}
      void main(){ vUv2 = aUv; vP = position; vL = position.xz * uLightT.xy + uLightT.zw;
        vec4 mv = viewMatrix * vec4(position, 1.0); ${FOG_VM} gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `${TONE} ${ENV} uniform sampler2D uMap; uniform sampler2D uLight; uniform sampler2D uDetail; uniform float uGloss; uniform vec3 uFog;
      varying vec2 vUv2; varying vec2 vL; varying vec3 vP; varying float vFog;
      void main(){ vec3 l = texture2D(uLight, vL).rgb; l *= l * ${f(LIGHT_RANGE)};
        vec4 t = texture2D(uMap, vUv2); vec3 a = t.rgb * t.rgb * (0.84 + 0.32 * texture2D(uDetail, vP.xz * 0.043).b);
        vec3 c = a * l;
        if (uGloss > 0.01) { vec3 V = normalize(cameraPosition - vP); float fr = 0.045 + 0.7 * pow(1.0 - max(V.y, 0.0), 5.0);
          c += envAt(vec3(-V.x, V.y, -V.z)) * fr * uGloss * t.a * min(1.2, dot(l, vec3(0.5))); }
        gl_FragColor = vec4(mix(tone(c), uFog, vFog), 1.0); }`,
  });
}

export function skyMaterial(): THREE.ShaderMaterial {
  return base({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: { uTop: { value: new THREE.Color() }, uBottom: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform vec3 uTop; uniform vec3 uBottom; uniform vec3 uGlow; uniform vec3 uSunD; varying vec3 vDir;
      void main(){ vec3 d = normalize(vDir); float h = clamp(d.y * 1.4 + 0.15, 0.0, 1.0);
        vec3 c = mix(uBottom, uTop, pow(h, 0.8)); float s = max(dot(d, uSunD), 0.0);
        c += uGlow * (pow(s, 18.0) * 0.5 + pow(s, 400.0)); gl_FragColor = vec4(c, 1.0); }`,
  });
}

/** Overview backdrop: a warm studio sweep with the light and shadow the model throws on it. */
export function backdropMaterial(): THREE.ShaderMaterial {
  return base({
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uMid: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
      uBase: { value: new THREE.Vector4(0, 0, 1, 1) }, uBaseY: { value: -0.6 },
      uX: { value: new THREE.Vector3(1, 0, 0) }, uY: { value: new THREE.Vector3(0, 1, 0) }, uZ: { value: new THREE.Vector3(0, 0, -1) },
    },
    vertexShader: `varying vec2 vU; void main(){ vU = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
    fragmentShader: `varying vec2 vU; uniform vec3 uMid; uniform vec3 uEdge; uniform vec3 uGlow; uniform vec4 uBase; uniform float uBaseY; uniform vec3 uX; uniform vec3 uY; uniform vec3 uZ;
      void main(){ vec3 d = normalize(uZ + uX * vU.x + uY * vU.y); vec3 c = mix(uMid, uEdge, smoothstep(0.0, 1.35, length(vU * vec2(0.8, 0.9) + vec2(0.0, 0.05))));
        if (d.y < -0.01) { vec2 p = (cameraPosition + d * ((uBaseY - cameraPosition.y) / d.y)).xz - uBase.xy; float s = length(max(abs(p) - uBase.zw, 0.0));
          c *= mix(0.4, 1.0, smoothstep(0.0, 6.0, s)); c += uGlow * 0.2 * exp(-s * 0.2) * smoothstep(0.0, 2.0, s); }
        float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); gl_FragColor = vec4(c + (n - 0.5) / 128.0, 1.0); }`,
  });
}

/** Instanced towers with lit windows. */
export function skylineMaterial(): THREE.ShaderMaterial {
  return base({
    uniforms: { uWin: { value: 1 }, uBody: { value: new THREE.Color(0x141a28) } },
    vertexShader: `varying vec3 vW; varying vec3 vN; varying float vS; ${FOG_V}
      void main(){ vec4 w = instanceMatrix * vec4(position, 1.0); vW = vec3((position.x + 0.5) * length(instanceMatrix[0].xyz) + (position.z + 0.5) * length(instanceMatrix[2].xyz), w.y, 0.0);
        vN = normal; vS = instanceMatrix[3].x; vec4 mv = viewMatrix * w; vFog = 1.0 - exp(-pow(length(mv.xyz) * uFogD * 0.45, 2.0)); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uFog; uniform vec3 uBody; uniform float uWin; varying vec3 vW; varying vec3 vN; varying float vS; varying float vFog;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + vS) * 43758.5453); }
      void main(){ vec2 c = vec2(vW.x / 1.6, vW.y / 2.4); vec2 f = fract(c); vec3 col = uBody * (0.7 + 0.3 * abs(vN.x));
        if (abs(vN.y) < 0.5 && f.x > 0.25 && f.x < 0.8 && f.y > 0.3 && f.y < 0.75) { float r = h(floor(c)); if (r > 0.52) col = mix(col, vec3(1.0, 0.83, 0.56) * (0.45 + r * 0.5), uWin); }
        gl_FragColor = vec4(mix(col, uFog, vFog), 1.0); }`,
  });
}

/** Instanced simple props (trees, blinds): finished display colour per vertex. */
export function instancedFlatMaterial(): THREE.ShaderMaterial {
  return base({
    vertexShader: `attribute vec4 aCol; varying vec3 vC; ${FOG_V}
      void main(){ vC = aCol.rgb; vec4 mv = viewMatrix * instanceMatrix * vec4(position, 1.0); ${FOG_VM} gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vC; varying float vFog; uniform vec3 uFog; void main(){ gl_FragColor = vec4(mix(vC, uFog, vFog), 1.0); }`,
  });
}
