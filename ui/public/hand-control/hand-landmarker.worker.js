/* eslint-disable */
/**
 * On-device hand tracking worker (CLASSIC worker — do not load with { type: "module" }).
 *
 * MediaPipe Hand Landmarker (WASM + optional WebGL), fed ImageBitmaps from the camera. Frames never
 * leave this machine: the loader, the WASM runtime and the model are all served by the InfiniBot
 * gateway from <base>/hand-control/ (the runtime is mirrored into wasm/ by ui/vite.config.ts).
 *
 * Why classic: MediaPipe loads its WASM glue with importScripts() and then reads self.ModuleFactory.
 * It also CLEARS self.ModuleFactory after every createFromOptions(), so a GPU→CPU retry must load the
 * glue again. Native importScripts does that on every engine; the old module-worker eval shim did not
 * ("ModuleFactory not set." in the desktop window).
 *
 * Protocol (same as before):
 *   in:  {type:"init", modelUrl, delegate:"auto"|"gpu"|"cpu", numHands} | {type:"frame", bitmap, t} | {type:"close"}
 *   out: {type:"ready", delegate, simd, renderer} | {type:"result", t, width, height, hands, inferMs}
 *        | {type:"error", message, fatal}
 */
"use strict";

var WASM_BASE = new URL("wasm/", self.location.href).href;

// MediaPipe's WASM logs routine INFO/W lines through console.error. Keep real errors, demote chatter.
var rawError = console.error.bind(console);
console.error = function () {
  var first = String(arguments[0] == null ? "" : arguments[0]);
  if (/^(INFO:|I\d{4} |W\d{4} |WARNING: )/.test(first)) console.debug.apply(console, arguments);
  else rawError.apply(console, arguments);
};

// vision_bundle.js is the package's CommonJS build (vision_bundle.cjs): give it a module/exports pair and load it synchronously.
var module = { exports: {} };
var exports = module.exports;
importScripts(WASM_BASE + "vision_bundle.js"); // = tasks-vision vision_bundle.cjs, renamed so it is served as JS
var vision = module.exports;

var landmarker = null;
var lastTs = 0;

/** WebGL renderer name, or null without WebGL2 in workers. Software GL is slower than the WASM CPU path. */
function glRenderer() {
  try {
    if (typeof OffscreenCanvas === "undefined") return null;
    var gl = new OffscreenCanvas(1, 1).getContext("webgl2");
    if (!gl) return null;
    var ext = gl.getExtension("WEBGL_debug_renderer_info");
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch (e) {
    return null;
  }
}

function opts(msg, delegate) {
  var o = {
    baseOptions: { modelAssetPath: msg.modelUrl, delegate: delegate },
    runningMode: "VIDEO",
    numHands: msg.numHands,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.6,
    minTrackingConfidence: 0.55,
  };
  if (delegate === "GPU" && typeof OffscreenCanvas !== "undefined") o.canvas = new OffscreenCanvas(1, 1);
  return o;
}

async function init(msg) {
  // forVisionTasks picks the SIMD or no-SIMD build; each createFromOptions importScripts() the glue again.
  var fileset = await vision.FilesetResolver.forVisionTasks(WASM_BASE.replace(/\/$/, ""));
  var simd = /vision_wasm_internal/.test(fileset.wasmLoaderPath);
  var renderer = msg.delegate === "cpu" ? null : glRenderer();
  var softwareGl = !renderer || /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);
  var delegate = msg.delegate === "cpu" ? "CPU" : msg.delegate === "gpu" ? "GPU" : softwareGl ? "CPU" : "GPU";
  var gpuError = null;
  try {
    landmarker = await vision.HandLandmarker.createFromOptions(fileset, opts(msg, delegate));
  } catch (err) {
    if (delegate === "CPU") throw err;
    gpuError = String((err && err.message) || err);
    delegate = "CPU";
    landmarker = await vision.HandLandmarker.createFromOptions(fileset, opts(msg, "CPU"));
  }
  self.postMessage({
    type: "ready",
    delegate: delegate,
    simd: simd,
    gpuError: gpuError,
    renderer: renderer ? renderer.replace(/^ANGLE \((.*)\)$/, "$1").slice(0, 60) : null,
  });
}

function detect(msg) {
  var bmp = msg.bitmap;
  try {
    if (!landmarker) return;
    // VIDEO mode requires strictly increasing timestamps.
    var ts = Math.max(msg.t, lastTs + 1);
    lastTs = ts;
    var t0 = performance.now();
    var r = landmarker.detectForVideo(bmp, ts);
    var inferMs = performance.now() - t0;
    var hands = (r.landmarks || []).map(function (lms, i) {
      var cat = (r.handedness && r.handedness[i] && r.handedness[i][0]) || (r.handednesses && r.handednesses[i] && r.handednesses[i][0]);
      // MediaPipe labels assume a mirrored (selfie) image; our frames are raw → flip.
      var label = cat && cat.categoryName === "Left" ? "right" : "left";
      return {
        landmarks: lms.map(function (p) {
          return { x: p.x, y: p.y, z: p.z };
        }),
        handedness: label,
        score: (cat && cat.score) || 0,
      };
    });
    self.postMessage({ type: "result", t: msg.t, width: bmp.width, height: bmp.height, hands: hands, inferMs: inferMs });
  } catch (err) {
    self.postMessage({ type: "error", message: String((err && err.message) || err), fatal: false });
  } finally {
    bmp.close();
  }
}

self.onmessage = function (e) {
  var msg = e.data;
  if (msg.type === "init") {
    init(msg).catch(function (err) {
      self.postMessage({ type: "error", message: String((err && err.message) || err), fatal: true });
    });
  } else if (msg.type === "frame") {
    detect(msg);
  } else if (msg.type === "close") {
    if (landmarker) landmarker.close();
    landmarker = null;
    self.close();
  }
};
