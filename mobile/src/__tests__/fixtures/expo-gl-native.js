/**
 * A stand-in for expo-gl's native context, so the 3D bundles can be run the
 * way a phone runs them. It is built from expo-gl's own lists
 * (common/EXWebGLMethods.def, EXWebGLConstants.def) and copies the behaviour
 * of common/*.cpp that differs from a browser:
 *
 *  - WebGL2RenderingContext extends WebGLRenderingContext (EXWebGLRenderer.cpp),
 *    so a WebGL2 context is `instanceof WebGLRenderingContext`. In browsers the
 *    two classes are unrelated.
 *  - methods live on the prototypes and only work on a context;
 *  - some methods and getParameter names throw "isn't implemented yet";
 *  - texImage2D / texSubImage2D take 6|9 and 7|9 arguments only;
 *  - there is no `document`, and window === self === globalThis.
 *
 * It draws nothing. Shaders "compile", and a program's active uniforms and
 * attributes are the ones its source declares, so three uploads them all.
 */
const fs = require('fs');
const path = require('path');

const common = path.join(path.dirname(require.resolve('expo-gl/package.json')), 'common');
const live = (file) => fs.readFileSync(path.join(common, file), 'utf8').split('\n').map((l) => l.trim());
const METHODS = live('EXWebGLMethods.def').map((l) => /^NATIVE(_WEBGL2)?_METHOD\((\w+)/.exec(l)).filter(Boolean).map((m) => ({ name: m[2], gl2: !!m[1] }));
const CONSTANTS = live('EXWebGLConstants.def').map((l) => /^GL_CONSTANT\((\w+)\)\s*\/\*\s*(-?\d+)/.exec(l)).filter(Boolean).map((m) => [m[1], Number(m[2])]);
const CPP = live('EXWebGLMethods.cpp').join('\n');
const UNIMPLEMENTED = new Set([...CPP.matchAll(/UNIMPL_NATIVE(?:_WEBGL2)?_METHOD\((\w+)\)/g)].map((m) => m[1]));
const UNREADABLE = new Set([...(/\/\/ Unimplemented\.\.\.([\s\S]*?)throw/.exec(CPP)?.[1] || '').matchAll(/GL_(\w+)/g)].map((m) => m[1]));

const TYPES = {
  float: 0x1406, vec2: 0x8b50, vec3: 0x8b51, vec4: 0x8b52, int: 0x1404, ivec2: 0x8b53, ivec3: 0x8b54, ivec4: 0x8b55, bool: 0x8b56,
  uint: 0x1405, mat2: 0x8b5a, mat3: 0x8b5b, mat4: 0x8b5c, sampler2D: 0x8b5e, sampler3D: 0x8b5f, samplerCube: 0x8b60, sampler2DShadow: 0x8b62, sampler2DArray: 0x8dc1,
};
const isNumbers = (v) => Array.isArray(v) || ArrayBuffer.isView(v);

/** The GLSL preprocessor, as far as three's shaders use it: what a driver would report as active. */
function preprocess(source) {
  const defines = { GL_ES: '1', __VERSION__: '300' };
  const value = (expr) => {
    const js = expr.replace(/defined\s*\(?\s*(\w+)\s*\)?/g, (_, n) => (n in defines ? '1' : '0'))
      .replace(/\b[A-Za-z_]\w*\b/g, (n) => (Number.isFinite(Number(defines[n])) && defines[n] !== '' ? defines[n] : '0'));
    // eslint-disable-next-line no-new-func
    return !!new Function(`return (${js})`)();
  };
  const stack = []; // { on, taken }
  const out = [];
  for (const line of source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').split('\n')) {
    const on = stack.every((s) => s.on);
    const m = /^\s*#\s*(\w+)\s*(.*?)\s*$/.exec(line);
    if (!m) { if (on) out.push(line); continue; }
    const [, word, rest] = m;
    const top = stack[stack.length - 1];
    if (word === 'if' || word === 'ifdef' || word === 'ifndef') {
      const yes = on && (word === 'if' ? value(rest) : (rest in defines) === (word === 'ifdef'));
      stack.push({ on: yes, taken: yes });
    } else if (word === 'elif' || word === 'else') {
      const yes = !top.taken && stack.slice(0, -1).every((s) => s.on) && (word === 'else' || value(rest));
      top.on = yes;
      top.taken = top.taken || yes;
    } else if (word === 'endif') stack.pop();
    else if (on && word === 'define') { const d = /^(\w+)(?!\()\s*(.*)$/.exec(rest); if (d) defines[d[1]] = d[2]; }
    else if (on && word === 'undef') delete defines[rest];
  }
  return { flat: out.join('\n'), defines };
}

function declared(source, words, into) {
  const { flat, defines } = preprocess(source);
  const re = new RegExp(`(?:^|[;{}\\n])\\s*(?:layout\\s*\\([^)]*\\)\\s*)?(?:${words})\\s+(?:(?:highp|mediump|lowp)\\s+)?(\\w+)\\s+([^;]+);`, 'g');
  for (const m of flat.matchAll(re)) {
    if (!TYPES[m[1]]) continue;
    for (const part of m[2].split(',')) {
      const d = /^\s*(\w+)\s*(?:\[\s*(\w+)\s*\])?/.exec(part);
      if (d) into.set(d[1], { type: TYPES[m[1]], size: d[2] ? Number(d[2]) || Number(defines[d[2]]) || 1 : 1, array: !!d[2] });
    }
  }
}

/** Install expo-gl's global classes. Returns { createContext, restore }. */
function installExpoGL() {
  const g = globalThis;
  const saved = {};
  const put = (k, v) => { saved[k] = Object.getOwnPropertyDescriptor(g, k); Object.defineProperty(g, k, { value: v, configurable: true, writable: true }); };
  put('window', g);
  put('self', g);

  // Plain functions, like expo-gl's evalStubConstructors.
  const GL1 = function WebGLRenderingContext() {};
  const GL2 = function WebGL2RenderingContext() {};
  GL2.prototype = Object.create(GL1.prototype);
  Object.defineProperty(GL2.prototype, 'constructor', { value: GL2, enumerable: false, configurable: true, writable: true });
  Object.setPrototypeOf(GL2, GL1);
  for (const [name, value] of CONSTANTS) { GL1[name] = value; GL1.prototype[name] = value; }
  put('WebGLRenderingContext', GL1);
  put('WebGL2RenderingContext', GL2);

  const special = {
    getContextAttributes: () => ({ alpha: true, depth: true, stencil: true, antialias: false, premultipliedAlpha: false }),
    isContextLost: () => false,
    getError: () => 0,
    checkFramebufferStatus: () => 36053,
    getSupportedExtensions: () => [],
    getExtension: () => null,
    getParameter(pname) {
      const name = CONSTANTS.find((c) => c[1] === pname)?.[0];
      if (UNREADABLE.has(name)) throw new Error(`EXGL: getParameter() doesn't support gl.${pname} yet!`);
      if (name === 'SCISSOR_BOX' || name === 'VIEWPORT') return new Int32Array([0, 0, this.drawingBufferWidth, this.drawingBufferHeight]);
      if (['RENDERER', 'VENDOR', 'VERSION', 'SHADING_LANGUAGE_VERSION'].includes(name)) return 'OpenGL ES 3.0 Apple';
      return /^MAX_.*(SIZE)$/.test(name) ? 4096 : 16;
    },
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    shaderSource(shader, source) { shader.source = source; },
    attachShader(program, shader) {
      declared(shader.source, 'uniform', program.uniforms);
      if (shader.kind === this.VERTEX_SHADER) declared(shader.source, 'attribute|in', program.attributes);
    },
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getProgramParameter(program, p) {
      if (p === this.ACTIVE_UNIFORMS) return program.uniforms.size;
      if (p === this.ACTIVE_ATTRIBUTES) return program.attributes.size;
      return true;
    },
    getActiveUniform(program, i) { const [name, u] = [...program.uniforms][i]; return { name: u.array ? `${name}[0]` : name, size: u.size, type: u.type }; },
    getActiveAttrib(program, i) { const [name, a] = [...program.attributes][i]; return { name, size: a.size, type: a.type }; },
    getUniformLocation: (program, name) => (program.uniforms.has(name.replace(/\[\d+\]$/, '')) ? { name } : null),
    getAttribLocation: (program, name) => [...program.attributes.keys()].indexOf(name),
    texImage2D(...a) { if (a.length !== 6 && a.length !== 9) throw new Error('EXGL: Invalid number of arguments to gl.texImage2D()!'); },
    texSubImage2D(...a) { if (a.length !== 7 && a.length !== 9) throw new Error('EXGL: Invalid number of arguments to gl.texSubImage2D()!'); },
  };
  let nextId = 1;
  for (const { name, gl2 } of METHODS) {
    const run = special[name]
      || (/^create[A-Z]/.test(name) ? (kind) => ({ id: nextId++, kind, uniforms: new Map(), attributes: new Map() }) : null)
      || (/^uniform(Matrix)?\d.*v$/.test(name) ? (...a) => { if (a[0] && !isNumbers(a[a.length - 1])) throw new Error(`EXGL: ${name} needs an array`); } : null)
      || (() => undefined);
    (gl2 ? GL2 : GL1).prototype[name] = function native(...args) {
      if (!this?.contextId) throw new Error(`EXGL: ${name} called without a context`);
      if (UNIMPLEMENTED.has(name)) throw new Error(`EXGL: ${name}() isn't implemented yet!`);
      this.calls[name] = (this.calls[name] || 0) + 1;
      return run.apply(this, args);
    };
  }

  return {
    createContext(width = 1170, height = 2532) {
      const gl = Object.create(GL2.prototype);
      return Object.assign(gl, { contextId: nextId++, drawingBufferWidth: width, drawingBufferHeight: height, calls: {} });
    },
    restore() {
      for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
    },
  };
}

module.exports = { installExpoGL, UNIMPLEMENTED, UNREADABLE, METHODS, CONSTANTS };
