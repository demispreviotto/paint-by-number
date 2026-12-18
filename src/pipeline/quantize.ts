import type { RasterImage } from "../types.ts";
import { rgbToLabInto } from "./color.ts";

/** Interleaved L,a,b floats; transparent pixels are composited on white. */
export function imageToLab(img: RasterImage): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n * 3);
  const d = img.data;
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3] / 255;
    const r = Math.round(d[i * 4] * a + 255 * (1 - a));
    const g = Math.round(d[i * 4 + 1] * a + 255 * (1 - a));
    const b = Math.round(d[i * 4 + 2] * a + 255 * (1 - a));
    rgbToLabInto(r, g, b, out, i * 3);
  }
  return out;
}

/** Separable box blur on a 3-channel float image (edge-clamped). */
export function blurLab(lab: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return lab;
  const tmp = new Float32Array(lab.length);
  const out = new Float32Array(lab.length);
  const win = 2 * radius + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = Math.min(w - 1, Math.max(0, x + k));
          s += lab[(y * w + xx) * 3 + c];
        }
        tmp[(y * w + x) * 3 + c] = s / win;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let k = -radius; k <= radius; k++) {
          const yy = Math.min(h - 1, Math.max(0, y + k));
          s += tmp[(yy * w + x) * 3 + c];
        }
        out[(y * w + x) * 3 + c] = s / win;
      }
    }
  }
  return out;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** k-means++ then Lloyd iterations in CIELAB on a subsample. Deterministic for a given seed. */
export function kmeansLab(lab: Float32Array, k: number, seed = 1, weights?: Float32Array): Float32Array {
  const n = lab.length / 3;
  const sn = Math.min(n, 40000);
  const sample = new Float32Array(sn * 3);
  const sw = new Float32Array(sn).fill(1); // heavier pixels attract more colors
  for (let i = 0; i < sn; i++) {
    const src = Math.floor((i * n) / sn) * 3;
    sample[i * 3] = lab[src];
    sample[i * 3 + 1] = lab[src + 1];
    sample[i * 3 + 2] = lab[src + 2];
    if (weights) sw[i] = weights[src / 3];
  }
  const rng = mulberry32(seed);
  const cent = new Float32Array(k * 3);
  const d2 = new Float32Array(sn).fill(Infinity);

  let pick = Math.floor(rng() * sn);
  for (let c = 0; c < k; c++) {
    cent.set(sample.subarray(pick * 3, pick * 3 + 3), c * 3);
    let sum = 0;
    for (let i = 0; i < sn; i++) {
      const dl = sample[i * 3] - cent[c * 3];
      const da = sample[i * 3 + 1] - cent[c * 3 + 1];
      const db = sample[i * 3 + 2] - cent[c * 3 + 2];
      const dd = dl * dl + da * da + db * db;
      if (dd < d2[i]) d2[i] = dd;
      sum += d2[i] * sw[i];
    }
    if (c + 1 < k) {
      if (sum === 0) {
        pick = Math.floor(rng() * sn);
      } else {
        let r = rng() * sum;
        pick = sn - 1;
        for (let i = 0; i < sn; i++) {
          r -= d2[i] * sw[i];
          if (r <= 0) { pick = i; break; }
        }
      }
    }
  }

  const sums = new Float64Array(k * 3);
  const counts = new Float64Array(k);
  for (let iter = 0; iter < 15; iter++) {
    sums.fill(0);
    counts.fill(0);
    for (let i = 0; i < sn; i++) {
      const c = nearest(sample, i * 3, cent, k);
      sums[c * 3] += sample[i * 3] * sw[i];
      sums[c * 3 + 1] += sample[i * 3 + 1] * sw[i];
      sums[c * 3 + 2] += sample[i * 3 + 2] * sw[i];
      counts[c] += sw[i];
    }
    let moved = 0;
    for (let c = 0; c < k; c++) {
      if (!counts[c]) continue;
      for (let j = 0; j < 3; j++) {
        const v = sums[c * 3 + j] / counts[c];
        moved += Math.abs(v - cent[c * 3 + j]);
        cent[c * 3 + j] = v;
      }
    }
    if (moved < 1e-3) break;
  }
  return cent;
}

function nearest(lab: Float32Array, o: number, cent: Float32Array, k: number): number {
  const l = lab[o], a = lab[o + 1], b = lab[o + 2];
  let best = 0, bd = Infinity;
  for (let c = 0; c < k; c++) {
    const dl = l - cent[c * 3], da = a - cent[c * 3 + 1], db = b - cent[c * 3 + 2];
    const d = dl * dl + da * da + db * db;
    if (d < bd) { bd = d; best = c; }
  }
  return best;
}

/** Assign every pixel to its nearest centroid. Returns 0-based cluster ids. */
export function assignNearest(lab: Float32Array, cent: Float32Array, k: number): Uint8Array {
  const n = lab.length / 3;
  const ids = new Uint8Array(n);
  for (let i = 0; i < n; i++) ids[i] = nearest(lab, i * 3, cent, k);
  return ids;
}
