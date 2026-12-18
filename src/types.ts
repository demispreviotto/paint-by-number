/** Shared data contracts between pipeline stages, the UI, and the mixer handoff. */

export type Lab = [number, number, number];
export type RGB = [number, number, number];

/** RGBA raster, same layout as browser ImageData. */
export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PipelineParams {
  /** Target number of paint colors (palette size before empty clusters are dropped). */
  k: number;
  /** 0..10. Drives pre-blur radius and majority-filter passes. */
  smoothing: number;
  /** Regions smaller than this many working-resolution pixels are merged into a neighbor. */
  minRegionMm2: number;
  /** Physical canvas size, used to convert area share into cm². */
  canvasWidthCm: number;
  canvasHeightCm: number;
  /** Surface one mL of paint covers for the whole job (all coats), cm². Paint needed = area / this. */
  coverageCm2PerMl: number;
  /** Extra paint on top of the computed amount for waste and uneven use by hand, %. */
  extraPaintPct: number;
  /** 1..4. Palette priority of marked subject areas, and how much bigger background pieces get. 1 = off. */
  subjectDetail: number;
  /** Printed height of the digits on the physical canvas, mm. Same for every label. */
  labelFontMm: number;
  /** Printed width of the outline strokes on the physical canvas, mm. */
  lineWidthMm: number;
}

/** One paint color. `id` is the 1-based number printed on the canvas. */
export interface PaletteColor {
  id: number;
  hex: string;
  rgb: RGB;
  lab: Lab;
}

export interface RegionLabel {
  /** Interior point (pole of inaccessibility), in pixel-corner coordinates. */
  x: number;
  y: number;
  /** Radius of the largest inscribed circle around (x, y), px. */
  radius: number;
  /** Digit height in working-resolution px (identical for all labels). */
  fontSize: number;
  /** False when the region is too small for a legible number. */
  visible: boolean;
}

export interface Region {
  id: number;
  /** Palette color id (1-based). */
  colorId: number;
  area: number;
  label: RegionLabel;
}

export interface ColorStat {
  colorId: number;
  pixelCount: number;
  areaShare: number;
  regionCount: number;
}

export interface PipelineResult {
  width: number;
  height: number;
  palette: PaletteColor[];
  /** Per-pixel palette index (0-based, i.e. colorId - 1). */
  colorMap: Uint8Array;
  /** Per-pixel region index into `regions`. */
  regionMap: Int32Array;
  regions: Region[];
  /** SVG path `d` strings; every shared boundary appears exactly once. */
  contours: string[];
  stats: ColorStat[];
  /** Mean color difference (CIE76) from the source image; `subject` is null if nothing is marked. */
  colorError: { overall: number; subject: number | null };
}

/** JSON handed to the Kubelka-Munk mixer / ESP32 dispenser step. */
export interface MixerPayload {
  version: 1;
  canvas: { widthCm: number; heightCm: number; areaCm2: number };
  paint: {
    coverageCm2PerMl: number;
    extraPaintPct: number;
    /** canvas.areaCm2 / coverageCm2PerMl: paint if used perfectly. */
    baseMl: number;
    /** baseMl * (1 + extraPaintPct / 100): what to actually prepare. */
    totalMl: number;
  };
  colors: MixerColor[];
}

export interface MixerColor {
  id: number;
  hex: string;
  rgb: RGB;
  /** CIELAB (D65) target for the color-matching solver. */
  lab: Lab;
  pixelCount: number;
  /** Fraction of canvas area, 0..1. Shares sum to 1. */
  areaShare: number;
  areaCm2: number;
  regionCount: number;
  /** areaCm2 / coverage: this color's paint if used perfectly. */
  baseVolumeMl: number;
  /** baseVolumeMl plus the extra margin: the amount to mix for this color. */
  volumeMl: number;
}
