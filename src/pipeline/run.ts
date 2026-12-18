import type {
  ColorStat, Lab, PaletteColor, PipelineParams, PipelineResult, RasterImage, Region,
} from "../types.ts";
import { labToHex, labToRgb } from "./color.ts";
import { buildImportance, type FocusEllipse } from "./focus.ts";
import { computeLabels } from "./labels.ts";
import { assignNearest, blurLab, imageToLab, kmeansLab } from "./quantize.ts";
import { labelComponents, mergeSmallRegions, modeFilter } from "./regions.ts";
import { traceContours } from "./trace.ts";

export const DEFAULT_PARAMS: PipelineParams = {
  k: 16,
  smoothing: 4,
  minRegionMm2: 20,
  canvasWidthCm: 40,
  canvasHeightCm: 30,
  coverageCm2PerMl: 20, // ~2 coats of acrylic
  extraPaintPct: 20,
  subjectDetail: 2.5,
  labelFontMm: 2.5,
  lineWidthMm: 0.2,
};

/** Image -> palette + region map + vector contours + label positions. Pure and synchronous. */
export function runPipeline(img: RasterImage, params: PipelineParams, focus: FocusEllipse[] = []): PipelineResult {
  const { width: w, height: h } = img;
  const n = w * h;
  const k = Math.max(2, Math.min(64, Math.round(params.k)));

  // 1. Perceptual quantization (CIELAB k-means), on a lightly blurred copy to resist noise.
  const lab = imageToLab(img);
  // Everything pixel-based is expressed against the physical canvas so results don't depend on DPI.
  // `s` = working pixels per mm relative to the 1.75 px/mm the defaults were tuned at.
  const pxPerMm = w / (params.canvasWidthCm * 10);
  const s = pxPerMm / 1.75;
  const blurRadius = Math.floor((params.smoothing / 4) * s);
  const labForClustering = blurLab(lab, w, h, blurRadius);
  // Subject areas (if any): they get more say in the palette, and the background gets bigger pieces.
  // Pieces inside never drop below the base size (smaller ones could not hold a number), and smoothing
  // stays on everywhere: turning either off produced specks and a worse result.
  const detail = Math.max(1, params.subjectDetail);
  const marked = buildImportance(w, h, focus); // also used to score the subject, even at detail 1
  const importance = detail > 1 ? marked : null;
  let weights: Float32Array | undefined;
  let areaScale: Float32Array | undefined;
  if (importance) {
    weights = Float32Array.from(importance, (m) => 1 + (detail - 1) * m);
    // Minimum piece size: base inside, base * detail outside.
    areaScale = Float32Array.from(importance, (m) => Math.max(1, Math.pow(detail, 1 - 2 * m)));
  }

  const centroids = kmeansLab(labForClustering, k, 1, weights);
  let ids = assignNearest(labForClustering, centroids, k);

  // 2. Cleanup: majority filter, then merge specks into neighbors.
  ids = modeFilter(ids, w, h, Math.round((params.smoothing / 2) * s));
  mergeSmallRegions(ids, w, h, Math.max(1, Math.round(params.minRegionMm2 * pxPerMm * pxPerMm)), areaScale, importance ? centroids : undefined);

  // 3. Final palette: mean of the *original* Lab pixels per surviving cluster, ordered dark -> light.
  const sums = new Float64Array(k * 3);
  const counts = new Uint32Array(k);
  for (let i = 0; i < n; i++) {
    const c = ids[i];
    sums[c * 3] += lab[i * 3];
    sums[c * 3 + 1] += lab[i * 3 + 1];
    sums[c * 3 + 2] += lab[i * 3 + 2];
    counts[c]++;
  }
  const used: number[] = [];
  for (let c = 0; c < k; c++) if (counts[c] > 0) used.push(c);
  used.sort((a, b) => sums[a * 3] / counts[a] - sums[b * 3] / counts[b]);
  const remap = new Uint8Array(k);
  const palette: PaletteColor[] = used.map((c, i) => {
    remap[c] = i;
    const l: Lab = [sums[c * 3] / counts[c], sums[c * 3 + 1] / counts[c], sums[c * 3 + 2] / counts[c]];
    return { id: i + 1, hex: labToHex(l), rgb: labToRgb(l[0], l[1], l[2]), lab: l };
  });
  const colorMap = new Uint8Array(n);
  for (let i = 0; i < n; i++) colorMap[i] = remap[ids[i]];

  // 4. Regions, contours, label anchors.
  const { comp, count, area, color } = labelComponents(colorMap, w, h);
  // One digit height for every number: params.labelFontMm converted to working-resolution px.
  const digitHeight = Math.max(1, params.labelFontMm * pxPerMm);
  const digits = Uint8Array.from(color, (c) => String(c + 1).length); // per region: 1-digit ids fit tighter
  const labels = computeLabels(comp, w, h, count, digitHeight, params.lineWidthMm * pxPerMm, digits);
  const regions: Region[] = [];
  for (let r = 0; r < count; r++) {
    regions.push({ id: r, colorId: color[r] + 1, area: area[r], label: labels[r] });
  }
  const contours = traceContours(comp, w, h, Math.max(2, Math.round(3 * s)));

  const stats: ColorStat[] = palette.map((p, i) => ({
    colorId: p.id,
    pixelCount: counts[used[i]],
    areaShare: counts[used[i]] / n,
    regionCount: 0,
  }));
  for (const r of regions) stats[r.colorId - 1].regionCount++;

  // Color error against the source (mean CIE76 delta E, lower is closer), to compare settings.
  let errAll = 0, errSubject = 0, subjectPx = 0;
  for (let i = 0; i < n; i++) {
    const t = palette[colorMap[i]].lab;
    const e = Math.hypot(lab[i * 3] - t[0], lab[i * 3 + 1] - t[1], lab[i * 3 + 2] - t[2]);
    errAll += e;
    if (marked && marked[i] > 0.5) { errSubject += e; subjectPx++; }
  }
  const colorError = { overall: errAll / n, subject: subjectPx ? errSubject / subjectPx : null };

  return { width: w, height: h, palette, colorMap, regionMap: comp, regions, contours, stats, colorError };
}
