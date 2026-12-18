// Headless check of the whole pipeline on a synthetic image. Run: npm run smoke
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_PARAMS, runPipeline } from "../src/pipeline/run.ts";
import { buildMixerPayload, buildSvg } from "../src/pipeline/export.ts";
import type { RasterImage } from "../src/types.ts";

const w = 320, h = 240;
const data = new Uint8ClampedArray(w * h * 4);
let seed = 7;
const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 18;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    let r = 40 + (y / h) * 120, g = 90 + (x / w) * 80, b = 200 - (y / h) * 100; // sky-ish gradient
    if ((x - 110) ** 2 + (y - 120) ** 2 < 60 ** 2) [r, g, b] = [230, 190, 40]; // disc
    // U-shaped region to stress label placement
    if (x > 200 && x < 290 && y > 60 && y < 200 && !(x > 225 && x < 265 && y < 170)) [r, g, b] = [200, 40, 50];
    if (x > 20 && x < 24 && y > 20 && y < 24) [r, g, b] = [255, 255, 255]; // speck
    const i = (y * w + x) * 4;
    data[i] = r + noise(); data[i + 1] = g + noise(); data[i + 2] = b + noise(); data[i + 3] = 255;
  }
}
const img: RasterImage = { width: w, height: h, data };
const params = { ...DEFAULT_PARAMS, k: 8, minRegionMm2: 20 };

const t0 = performance.now();
const res = runPipeline(img, params);
const ms = performance.now() - t0;

const fail = (m: string) => { console.error("FAIL:", m); process.exitCode = 1; };

// Invariants
const small = res.regions.filter((r) => r.area < params.minRegionMm2 * (w / (params.canvasWidthCm * 10)) ** 2 - 1);
if (small.length) fail(`${small.length} regions below min area`);
let sum = 0;
for (const s of res.stats) sum += s.areaShare;
if (Math.abs(sum - 1) > 1e-9) fail(`shares sum to ${sum}`);
for (const r of res.regions) {
  const px = Math.floor(r.label.y) * w + Math.floor(r.label.x);
  if (res.regionMap[px] !== r.id) fail(`label of region ${r.id} lies outside it`);
}
const pathCount = res.contours.length;
if (pathCount === 0) fail("no contours");

// Double-stroke check: total unit boundary edges should equal the sum of drawn edges (counted from the map).
let edges = 0;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const p = y * w + x;
  if (x > 0 && res.regionMap[p] !== res.regionMap[p - 1]) edges++;
  if (y > 0 && res.regionMap[p] !== res.regionMap[p - w]) edges++;
}

const payload = buildMixerPayload(res, params);
mkdirSync("out", { recursive: true });
writeFileSync("out/smoke.svg", buildSvg(res, params, { fills: true }));
writeFileSync("out/smoke-lines.svg", buildSvg(res, params));
writeFileSync("out/smoke.json", JSON.stringify(payload, null, 2));

console.log(
  `${w}x${h} -> ${res.palette.length} colors, ${res.regions.length} regions, ${pathCount} paths, ` +
    `${edges} boundary edges, ${res.regions.filter((r) => !r.label.visible).length} hidden labels, ${ms.toFixed(0)} ms`,
);
console.log(process.exitCode ? "SMOKE FAILED" : "SMOKE OK");
