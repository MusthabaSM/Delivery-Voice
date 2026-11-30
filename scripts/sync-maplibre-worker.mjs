import fs from 'node:fs';
import path from 'node:path';

const src = path.join(
  process.cwd(),
  'node_modules',
  'maplibre-gl',
  'dist',
  'maplibre-gl-worker.mjs'
);
const destDir = path.join(process.cwd(), 'public', 'vendor');
const dest = path.join(destDir, 'maplibre-gl-worker.mjs');

if (fs.existsSync(src)) {
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(src, dest);
}

const mediapipeWasmSrc = path.join(
  process.cwd(),
  'node_modules',
  '@mediapipe',
  'tasks-audio',
  'wasm'
);
const mediapipeWasmDest = path.join(destDir, 'mediapipe');

if (fs.existsSync(mediapipeWasmSrc)) {
  fs.mkdirSync(mediapipeWasmDest, { recursive: true });
  for (const file of fs.readdirSync(mediapipeWasmSrc)) {
    fs.copyFileSync(path.join(mediapipeWasmSrc, file), path.join(mediapipeWasmDest, file));
  }
}
