// Run once from the project root: node scripts/setup-face-detector.mjs
import { cpSync, mkdirSync, writeFileSync } from "node:fs";

const MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";

mkdirSync("public/mediapipe", { recursive: true });
cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/mediapipe/wasm", { recursive: true });

const res = await fetch(MODEL);
if (!res.ok) throw new Error(`Model download failed: ${res.status}`);
writeFileSync("public/mediapipe/blaze_face_short_range.tflite", Buffer.from(await res.arrayBuffer()));
console.log("Face detector files are in public/mediapipe");
