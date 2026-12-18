/**
 * Compact single-stroke digit font, drawn as vector paths instead of <text>.
 * Because the geometry is ours, the size measured when placing a number is exactly the size
 * that prints: no dependence on installed fonts. Glyphs are 0.6 wide x 1.0 tall (in units of
 * digit height), which is narrower than Arial's digits, so two-digit numbers fit tight regions.
 */
type Pt = [number, number];

// Grid: x 0..6, y 0..10 (y down). Each glyph is a list of polylines.
const GLYPHS: Record<string, Pt[][]> = {
  "0": [[[1, 0], [5, 0], [6, 1.5], [6, 8.5], [5, 10], [1, 10], [0, 8.5], [0, 1.5], [1, 0]]],
  "1": [[[1, 2.2], [3.4, 0], [3.4, 10]]],
  "2": [[[0.2, 2.2], [1.2, 0.4], [3, 0], [4.8, 0.4], [5.8, 2], [5.4, 4], [0, 10], [6, 10]]],
  "3": [[[0.3, 1.2], [1.5, 0], [4.5, 0], [5.7, 1.2], [5.7, 3.6], [4.5, 4.8], [2.4, 4.8], [4.6, 4.8], [5.9, 6], [5.9, 8.6], [4.6, 10], [1.4, 10], [0.2, 8.8]]],
  "4": [[[4.5, 10], [4.5, 0], [0, 6.8], [6, 6.8]]],
  "5": [[[5.6, 0], [0.8, 0], [0.4, 4.6], [1.6, 4], [4, 4], [5.8, 5.6], [5.8, 8.4], [4.4, 10], [1.4, 10], [0.2, 8.8]]],
  "6": [[[5.4, 0.6], [4.2, 0], [2, 0], [0.4, 1.8], [0.2, 5], [0.2, 8.4], [1.6, 10], [4.4, 10], [5.8, 8.4], [5.8, 6.2], [4.4, 4.8], [1.8, 4.8], [0.2, 6.2]]],
  "7": [[[0, 0], [6, 0], [2.4, 10]]],
  "8": [
    [[3, 0], [5, 0], [5.8, 1.2], [5.8, 3.4], [4.6, 4.9], [1.4, 4.9], [0.2, 3.4], [0.2, 1.2], [1, 0], [3, 0]],
    [[1.4, 4.9], [0.1, 6.4], [0.1, 8.6], [1.1, 10], [4.9, 10], [5.9, 8.6], [5.9, 6.4], [4.6, 4.9]],
  ],
  "9": [[[0.6, 9.4], [1.8, 10], [4, 10], [5.6, 8.2], [5.8, 5], [5.8, 1.6], [4.4, 0], [1.6, 0], [0.2, 1.6], [0.2, 3.8], [1.6, 5.2], [4.2, 5.2], [5.8, 3.8]]],
};

// Narrower than Arial/Barlow-Condensed digits and tightly spaced: two-digit numbers need ~1.24x their
// height in width. The visible gap between neighbors is GAP minus the stroke (0.1) = 0.1 of height.
export const GLYPH_WIDTH = 0.52; // of digit height
export const GLYPH_GAP = 0.2;

/** Ink width of an n-digit number, in units of digit height. */
export const textWidth = (n: number) => n * GLYPH_WIDTH + (n - 1) * GLYPH_GAP;

/** Stroke width used to draw digits, as a fraction of digit height. */
export const DIGIT_STROKE = 0.1;

/** SVG path data for `text` centered on (cx, cy) with the given digit height (px). */
export function textPath(text: string, cx: number, cy: number, height: number): string {
  const left = cx - (textWidth(text.length) * height) / 2;
  const top = cy - height / 2;
  const r = (v: number) => Math.round(v * 100) / 100;
  let d = "";
  for (let i = 0; i < text.length; i++) {
    const off = left + i * (GLYPH_WIDTH + GLYPH_GAP) * height;
    for (const line of GLYPHS[text[i]] ?? []) {
      line.forEach(([x, y], j) => {
        d += `${j === 0 ? "M" : "L"}${r(off + (x / 6) * GLYPH_WIDTH * height)} ${r(top + (y / 10) * height)}`;
      });
    }
  }
  return d;
}
