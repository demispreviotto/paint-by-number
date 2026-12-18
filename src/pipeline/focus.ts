/** An oval the user marked as important. All values are fractions of the working image (0..1). */
export interface FocusEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** Edge softness: importance fades from 1 at the oval's rim to 0 at this multiple of its radius. */
const FEATHER = 1.2;

/** Per-pixel importance 0..1, or null when nothing is marked (the pipeline then behaves like v1). */
export function buildImportance(w: number, h: number, areas: FocusEllipse[]): Float32Array | null {
  if (areas.length === 0) return null;
  const mask = new Float32Array(w * h);
  let any = false;
  for (const a of areas) {
    const cx = a.cx * w, cy = a.cy * h;
    const rx = Math.max(1, a.rx * w), ry = Math.max(1, a.ry * h);
    const x0 = Math.max(0, Math.floor(cx - rx * FEATHER)), x1 = Math.min(w, Math.ceil(cx + rx * FEATHER));
    const y0 = Math.max(0, Math.floor(cy - ry * FEATHER)), y1 = Math.min(h, Math.ceil(cy + ry * FEATHER));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const d = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
        const m = d <= 1 ? 1 : Math.max(0, (FEATHER - d) / (FEATHER - 1));
        if (m > mask[y * w + x]) { mask[y * w + x] = m; any = true; }
      }
    }
  }
  return any ? mask : null; // ovals entirely cropped away count as "nothing marked"
}
