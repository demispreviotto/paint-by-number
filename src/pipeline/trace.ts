/**
 * Boundary vectorization on the pixel "crack" grid.
 *
 * Every unit edge between two different regions is emitted exactly once, then chained into
 * polylines that break only at junctions (vertices touching != 2 boundary edges). Because each
 * shared boundary exists once, there are no doubled strokes, and because junctions are pinned
 * during smoothing, neighboring contours still meet without gaps.
 */

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

interface Polyline {
  /** Flat x,y pairs. */
  pts: number[];
  closed: boolean;
}

export function traceContours(regionMap: Int32Array, w: number, h: number, smoothPasses: number): string[] {
  // 1 = boundary edge present, 2 = already consumed.
  const hE = new Uint8Array((h + 1) * w); // edge (x,y)-(x+1,y)
  const vE = new Uint8Array(h * (w + 1)); // edge (x,y)-(x,y+1)
  for (let y = 1; y < h; y++)
    for (let x = 0; x < w; x++)
      if (regionMap[(y - 1) * w + x] !== regionMap[y * w + x]) hE[y * w + x] = 1;
  for (let y = 0; y < h; y++)
    for (let x = 1; x < w; x++)
      if (regionMap[y * w + x - 1] !== regionMap[y * w + x]) vE[y * (w + 1) + x] = 1;

  const edgeIdx = (x: number, y: number, d: number): number => {
    switch (d) {
      case 0: return x < w ? y * w + x : -1;
      case 1: return y < h ? y * (w + 1) + x : -1;
      case 2: return x > 0 ? y * w + x - 1 : -1;
      default: return y > 0 ? (y - 1) * (w + 1) + x : -1;
    }
  };
  const arr = (d: number) => (d % 2 === 0 ? hE : vE);
  const st = (x: number, y: number, d: number): number => {
    const i = edgeIdx(x, y, d);
    return i < 0 ? 0 : arr(d)[i];
  };
  const consume = (x: number, y: number, d: number) => {
    arr(d)[edgeIdx(x, y, d)] = 2;
  };
  const degree = (x: number, y: number) => {
    let n = 0;
    for (let d = 0; d < 4; d++) if (st(x, y, d) > 0) n++;
    return n;
  };

  const lines: Polyline[] = [];

  const walk = (sx: number, sy: number, sd: number): Polyline => {
    const pts = [sx, sy];
    let x = sx, y = sy, d = sd;
    let closed = false;
    for (;;) {
      consume(x, y, d);
      x += DX[d];
      y += DY[d];
      pts.push(x, y);
      if (x === sx && y === sy) { closed = degree(sx, sy) === 2; break; }
      if (degree(x, y) !== 2) break;
      const back = (d + 2) % 4;
      let next = -1;
      for (let nd = 0; nd < 4; nd++) if (nd !== back && st(x, y, nd) === 1) { next = nd; break; }
      if (next < 0) break;
      d = next;
    }
    return { pts, closed };
  };

  // Open chains: start at junctions / dangling ends.
  for (let y = 0; y <= h; y++) {
    for (let x = 0; x <= w; x++) {
      const deg = degree(x, y);
      if (deg === 0 || deg === 2) continue;
      for (let d = 0; d < 4; d++) if (st(x, y, d) === 1) lines.push(walk(x, y, d));
    }
  }
  // Whatever remains consists of isolated closed loops.
  for (let y = 0; y <= h; y++) {
    for (let x = 0; x <= w; x++) {
      for (let d = 0; d < 4; d++) if (st(x, y, d) === 1) lines.push(walk(x, y, d));
    }
  }

  return lines.map((l) => toPath(l, smoothPasses)).filter((p) => p.length > 0);
}

function smooth(pts: number[], closed: boolean, passes: number): number[] {
  let n = pts.length / 2;
  if (closed && n > 1) { pts = pts.slice(0, -2); n -= 1; } // drop duplicated start point
  if (n < 3) return pts;
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const next = cur.slice();
    for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
      const a = (i - 1 + n) % n, b = (i + 1) % n;
      next[i * 2] = 0.25 * cur[a * 2] + 0.5 * cur[i * 2] + 0.25 * cur[b * 2];
      next[i * 2 + 1] = 0.25 * cur[a * 2 + 1] + 0.5 * cur[i * 2 + 1] + 0.25 * cur[b * 2 + 1];
    }
    cur = next;
  }
  return cur;
}

/** Ramer-Douglas-Peucker on a flat coordinate array. */
function simplify(pts: number[], eps: number): number[] {
  const n = pts.length / 2;
  if (n < 3) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i * 2] - ax, py = pts[i * 2 + 1] - ay;
      let d2: number;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const ex = px - t * dx, ey = py - t * dy;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > md) { md = d2; mi = i; }
    }
    if (md > eps * eps) {
      keep[mi] = 1;
      stack.push([a, mi], [mi, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

function toPath(line: Polyline, passes: number): string {
  let pts = smooth(line.pts, line.closed, passes);
  if (line.closed) {
    // Simplify as an open path from the start point back to itself, then drop the duplicate.
    pts = simplify([...pts, pts[0], pts[1]], 0.45);
    pts = pts.slice(0, -2);
    const n = pts.length / 2;
    if (n < 3) return "";
    // Quadratic curves through edge midpoints give a smooth closed loop.
    const mx = (i: number, j: number, o: number) => (pts[i * 2 + o] + pts[j * 2 + o]) / 2;
    let d = `M${r1(mx(n - 1, 0, 0))} ${r1(mx(n - 1, 0, 1))}`;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      d += `Q${r1(pts[i * 2])} ${r1(pts[i * 2 + 1])} ${r1(mx(i, j, 0))} ${r1(mx(i, j, 1))}`;
    }
    return d + "Z";
  }
  pts = simplify(pts, 0.45);
  const n = pts.length / 2;
  if (n < 2) return "";
  let d = `M${r1(pts[0])} ${r1(pts[1])}`;
  if (n === 2) return d + `L${r1(pts[2])} ${r1(pts[3])}`;
  d += `L${r1((pts[0] + pts[2]) / 2)} ${r1((pts[1] + pts[3]) / 2)}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${r1(pts[i * 2])} ${r1(pts[i * 2 + 1])} ${r1((pts[i * 2] + pts[i * 2 + 2]) / 2)} ${r1((pts[i * 2 + 1] + pts[i * 2 + 3]) / 2)}`;
  }
  return d + `L${r1(pts[(n - 1) * 2])} ${r1(pts[(n - 1) * 2 + 1])}`;
}
