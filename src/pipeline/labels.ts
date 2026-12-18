import type { RegionLabel } from "../types.ts";
import { DIGIT_STROKE, textWidth } from "./digits.ts";

/**
 * Places one number per region, all at the same digit height.
 *
 * A region gets a number only if the number's real rectangle (digit ink + its stroke + half the
 * outline width + a hairline margin) fits entirely inside it. Fit is tested exactly with two
 * summed-area tables of "crack" pixels (neighbors in different regions): a rectangle lies inside
 * one region iff it encloses no crack. Candidates are scanned in one pass over the image and the
 * most interior fitting position (largest distance from the boundary) wins.
 */
export function computeLabels(
  regionMap: Int32Array,
  w: number,
  h: number,
  regionCount: number,
  digitHeightPx: number,
  lineWidthPx: number,
  digitsOf: Uint8Array,
): RegionLabel[] {
  const dist = boundaryDistance(regionMap, w, h); // x3 chamfer units

  // Summed-area tables: sum(H) over a rect > 0 iff a horizontal crack lies inside it.
  const W1 = w + 1;
  const sh = new Int32Array(W1 * (h + 1));
  const sv = new Int32Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rh = 0, rv = 0;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x < w - 1 && regionMap[p] !== regionMap[p + 1]) rh++;
      if (y < h - 1 && regionMap[p] !== regionMap[p + w]) rv++;
      sh[(y + 1) * W1 + x + 1] = sh[y * W1 + x + 1] + rh;
      sv[(y + 1) * W1 + x + 1] = sv[y * W1 + x + 1] + rv;
    }
  }
  const rect = (s: Int32Array, x0: number, y0: number, x1: number, y1: number) =>
    x1 < x0 || y1 < y0 ? 0 : s[(y1 + 1) * W1 + x1 + 1] - s[y0 * W1 + x1 + 1] - s[(y1 + 1) * W1 + x0] + s[y0 * W1 + x0];

  const pad = (digitHeightPx * DIGIT_STROKE) / 2 + lineWidthPx / 2 + 0.1;
  const fits = (cx: number, cy: number, hw: number, hh: number): boolean => {
    // Pixels covered at least half by the rectangle (corner coordinates).
    const x0 = Math.round(cx - hw), x1 = Math.round(cx + hw) - 1;
    const y0 = Math.round(cy - hh), y1 = Math.round(cy + hh) - 1;
    if (x0 < 0 || y0 < 0 || x1 >= w || y1 >= h || x1 < x0 || y1 < y0) return false;
    return rect(sh, x0, y0, x1 - 1, y1) === 0 && rect(sv, x0, y0, x1, y1 - 1) === 0;
  };

  const bestDist = new Int32Array(regionCount).fill(-1);
  const bestX = new Float32Array(regionCount);
  const bestY = new Float32Array(regionCount);
  const maxDist = new Int32Array(regionCount).fill(0);
  const size = digitsOf.length ? digitsOf : new Uint8Array(regionCount).fill(1);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const r = regionMap[p];
      const d = dist[p];
      if (d > maxDist[r]) maxDist[r] = d;
      if (d <= bestDist[r]) continue;
      const hw = (textWidth(size[r]) * digitHeightPx) / 2 + pad;
      const hh = digitHeightPx / 2 + pad;
      // Necessary condition: the inscribed circle must be at least as wide as the short half-side.
      if (d < Math.min(hw, hh) * 3 - 3) continue;
      // Rectangle may sit on a pixel center or a pixel corner on each axis: gains sub-pixel fit.
      for (const [ox, oy] of [[0.5, 0.5], [0, 0.5], [0.5, 0], [0, 0]] as const) {
        if (fits(x + ox, y + oy, hw, hh)) {
          bestDist[r] = d;
          bestX[r] = x + ox;
          bestY[r] = y + oy;
          break;
        }
      }
    }
  }

  const labels: RegionLabel[] = [];
  for (let r = 0; r < regionCount; r++) {
    const ok = bestDist[r] >= 0;
    labels.push({
      x: ok ? bestX[r] : 0,
      y: ok ? bestY[r] : 0,
      radius: maxDist[r] / 3,
      fontSize: Math.round(digitHeightPx * 100) / 100,
      visible: ok,
    });
  }
  return labels;
}

/** Distance (x3, 3-4 chamfer) from each pixel to the nearest pixel of another region or the image edge. */
function boundaryDistance(regionMap: Int32Array, w: number, h: number): Int32Array {
  const INF = 1 << 28;
  const dist = new Int32Array(w * h).fill(INF);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const r = regionMap[p];
      if (
        x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        regionMap[p - 1] !== r || regionMap[p + 1] !== r || regionMap[p - w] !== r || regionMap[p + w] !== r
      ) dist[p] = 2;
    }
  }
  const relax = (p: number, q: number, wt: number) => {
    if (regionMap[q] === regionMap[p] && dist[q] + wt < dist[p]) dist[p] = dist[q] + wt;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x > 0) relax(p, p - 1, 3);
      if (y > 0) {
        relax(p, p - w, 3);
        if (x > 0) relax(p, p - w - 1, 4);
        if (x < w - 1) relax(p, p - w + 1, 4);
      }
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x;
      if (x < w - 1) relax(p, p + 1, 3);
      if (y < h - 1) {
        relax(p, p + w, 3);
        if (x < w - 1) relax(p, p + w + 1, 4);
        if (x > 0) relax(p, p + w - 1, 4);
      }
    }
  }
  return dist;
}
