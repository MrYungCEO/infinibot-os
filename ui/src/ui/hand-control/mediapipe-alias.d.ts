// Vite alias (ui/vite.config.ts): "ib-mediapipe-vision" → the installed @mediapipe/tasks-vision package dir.
// Only the main-thread fallback (main-thread-landmarker.ts) imports it; the worker is a classic script in
// public/hand-control/ that loads the same package's vision_bundle.cjs as wasm/vision_bundle.js (mirrored there by vite.config.ts).
declare module "ib-mediapipe-vision/vision_bundle.mjs" {
  export * from "@mediapipe/tasks-vision";
}
