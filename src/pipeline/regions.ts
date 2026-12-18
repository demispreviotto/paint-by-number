export interface Components {
  /** Per-pixel component id. */
  comp: Int32Array;
  count: number;
  area: Int32Array;
  /** Color id of each component. */
  color: Uint8Array;
}

/** 4-connected components of equal color id. */
export function labelComponents(ids: Uint8Array, w: number, h: number): Components {
  const n = w * h;
  const comp = new Int32Array(n).fill(-1);
  const areas: number[] = [];
  const colors: number[] = [];
  const stack = new Int32Array(n);
  let count = 0;
  for (let s = 0; s < n; s++) {
    if (comp[s] !== -1) continue;
    const col = ids[s];
    let sp = 0, area = 0;
    stack[sp++] = s;
    comp[s] = count;
    while (sp > 0) {
      const p = stack[--sp];
      area++;
      const x = p % w;
      if (x > 0 && comp[p - 1] === -1 && ids[p - 1] === col) { comp[p - 1] = count; stack[sp++] = p - 1; }
      if (x < w - 1 && comp[p + 1] === -1 && ids[p + 1] === col) { comp[p + 1] = count; stack[sp++] = p + 1; }
      if (p >= w && comp[p - w] === -1 && ids[p - w] === col) { comp[p - w] = count; stack[sp++] = p - w; }
      if (p < n - w && comp[p + w] === -1 && ids[p + w] === col) { comp[p + w] = count; stack[sp++] = p + w; }
    }
    areas.push(area);
    colors.push(col);
    count++;
  }
  return { comp, count, area: Int32Array.from(areas), color: Uint8Array.from(colors) };
}

const colorDistance = (lab: Float32Array, a: number, b: number) =>
  Math.hypot(lab[a * 3] - lab[b * 3], lab[a * 3 + 1] - lab[b * 3 + 1], lab[a * 3 + 2] - lab[b * 3 + 2]);

/** 3x3 majority filter on color ids; removes single-pixel noise and ragged edges. Returns a new array. */
export function modeFilter(ids: Uint8Array, w: number, h: number, passes: number): Uint8Array {
  let src: Uint8Array = ids;
  if (passes <= 0) return ids.slice();
  let dst: Uint8Array = new Uint8Array(ids.length);
  const counts = new Uint16Array(256);
  const vals = new Uint8Array(9);
  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let m = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const v = src[yy * w + xx];
            vals[m++] = v;
            counts[v]++;
          }
        }
        const center = src[y * w + x];
        let best = center, bc = counts[center];
        for (let i = 0; i < m; i++) {
          const v = vals[i];
          if (counts[v] > bc) { bc = counts[v]; best = v; }
        }
        dst[y * w + x] = best;
        for (let i = 0; i < m; i++) counts[vals[i]] = 0;
      }
    }
    [src, dst] = [dst, src];
  }
  return src;
}

/**
 * Merge every component smaller than `minArea` into the neighbor it shares the longest border with
 * (ties go to the larger neighbor). Mutates `ids`. Repeats until stable so chains of specks collapse.
 * With `scale` (per pixel), a component's threshold is minArea times its mean scale.
 * With `colors` (Lab triples per id), the neighbor of the closest color wins instead, border length
 * breaking ties.
 */
export function mergeSmallRegions(
  ids: Uint8Array, w: number, h: number, minArea: number, scale?: Float32Array, colors?: Float32Array,
): void {
  const n = w * h;
  for (let iter = 0; iter < 30; iter++) {
    const { comp, count, area, color } = labelComponents(ids, w, h);
    const small: number[] = [];
    let limit: Float64Array | null = null;
    if (scale) {
      limit = new Float64Array(count);
      for (let p = 0; p < n; p++) limit[comp[p]] += scale[p];
      for (let c = 0; c < count; c++) limit[c] = (limit[c] / area[c]) * minArea;
    }
    for (let c = 0; c < count; c++) if (area[c] < (limit ? limit[c] : minArea)) small.push(c);
    if (small.length === 0 || count === 1) return;
    small.sort((a, b) => area[a] - area[b]);

    // Pixel lists per component via counting sort.
    const start = new Int32Array(count + 1);
    for (let c = 0; c < count; c++) start[c + 1] = start[c] + area[c];
    const fill = start.slice(0, count);
    const pix = new Int32Array(n);
    for (let p = 0; p < n; p++) pix[fill[comp[p]]++] = p;

    const cur = Int32Array.from(area);
    let changed = false;
    for (const c of small) {
      if (cur[c] !== area[c]) continue; // grew by absorption (or was absorbed); revisit next iteration
      const borders = new Map<number, number>();
      for (let i = start[c]; i < start[c + 1]; i++) {
        const p = pix[i];
        const x = p % w;
        const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < n - w ? p + w : -1];
        for (const q of nb) {
          if (q < 0) continue;
          const qc = comp[q];
          if (qc !== c) borders.set(qc, (borders.get(qc) ?? 0) + 1);
        }
      }
      let best = -1, bl = 0;
      let bd = Infinity;
      for (const [qc, len] of borders) {
        const d = colors ? colorDistance(colors, color[c], color[qc]) : 0;
        if (d < bd || (d === bd && (len > bl || (len === bl && best >= 0 && cur[qc] > cur[best])))) {
          bd = d; bl = len; best = qc;
        }
      }
      if (best < 0) continue;
      for (let i = start[c]; i < start[c + 1]; i++) {
        const p = pix[i];
        comp[p] = best;
        ids[p] = color[best];
      }
      cur[best] += cur[c];
      cur[c] = 0;
      changed = true;
    }
    if (!changed) return;
  }
}
