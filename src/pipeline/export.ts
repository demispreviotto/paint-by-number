import type { MixerPayload, PipelineParams, PipelineResult } from "../types.ts";
import { DIGIT_STROKE, textPath } from "./digits.ts";

export interface SvgOptions {
  /** Paint each region with its palette color under the lines. */
  fills?: boolean;
  numbers?: boolean;
}

/** Numbered line art. One <path> per contour chain, so shared borders are stroked once. */
export function buildSvg(res: PipelineResult, params: PipelineParams, opts: SvgOptions = {}): string {
  const { width: w, height: h } = res;
  // Physical sizing: the SVG is declared in cm, so printing at 100% gives the real line width.
  const pxPerMm = w / (params.canvasWidthCm * 10);
  const stroke = Math.round(params.lineWidthMm * pxPerMm * 1000) / 1000;
  // The working image is cropped to the canvas shape, so the declared height is the real canvas height.
  const heightCm = params.canvasHeightCm;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${params.canvasWidthCm}cm" height="${heightCm}cm" font-family="Arial, Helvetica, sans-serif">`,
    `<rect width="${w}" height="${h}" fill="#fff"/>`,
  );
  if (opts.fills) {
    parts.push(fillLayer(res));
  }
  parts.push(
    `<g fill="none" stroke="#222" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round">`,
    `<path d="${res.contours.join("")}"/>`,
    `<rect x="${stroke / 2}" y="${stroke / 2}" width="${w - stroke}" height="${h - stroke}"/>`,
    `</g>`,
  );
  if (opts.numbers !== false) {
    // Numbers are vector strokes (see digits.ts): same geometry on screen, in print, on any machine.
    let d = "";
    let height = 0;
    for (const r of res.regions) {
      if (!r.label.visible) continue;
      height = r.label.fontSize;
      d += textPath(String(r.colorId), r.label.x, r.label.y, height);
    }
    if (d) {
      parts.push(
        `<path d="${d}" fill="none" stroke="#222" stroke-width="${Math.round(height * DIGIT_STROKE * 1000) / 1000}" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }
  }
  parts.push(`</svg>`);
  return parts.join("\n");
}

/** Horizontal runs merged into one path per color: compact and exact. */
function fillLayer(res: PipelineResult): string {
  const { width: w, height: h, colorMap, palette } = res;
  const paths: string[] = palette.map(() => "");
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      const c = colorMap[y * w + x];
      let x2 = x + 1;
      while (x2 < w && colorMap[y * w + x2] === c) x2++;
      paths[c] += `M${x} ${y}h${x2 - x}v1h${-(x2 - x)}z`;
      x = x2;
    }
  }
  return palette
    .map((p, i) => `<path fill="${p.hex}" stroke="${p.hex}" stroke-width="0.4" d="${paths[i]}"/>`)
    .join("\n");
}

/** Paint needed, derived from the surface: nothing is typed in by hand. */
export function paintTotals(params: PipelineParams) {
  const areaCm2 = params.canvasWidthCm * params.canvasHeightCm;
  const baseMl = areaCm2 / Math.max(0.01, params.coverageCm2PerMl);
  const margin = 1 + Math.max(0, params.extraPaintPct) / 100;
  return { areaCm2, baseMl, totalMl: baseMl * margin, margin };
}

export function buildMixerPayload(res: PipelineResult, params: PipelineParams): MixerPayload {
  const { areaCm2, baseMl, totalMl, margin } = paintTotals(params);
  return {
    version: 1,
    canvas: { widthCm: params.canvasWidthCm, heightCm: params.canvasHeightCm, areaCm2 },
    paint: {
      coverageCm2PerMl: params.coverageCm2PerMl,
      extraPaintPct: params.extraPaintPct,
      baseMl: round2(baseMl),
      totalMl: round2(totalMl),
    },
    colors: res.palette.map((p, i) => {
      const s = res.stats[i];
      return {
        id: p.id,
        hex: p.hex,
        rgb: p.rgb,
        lab: p.lab.map((v) => Math.round(v * 100) / 100) as typeof p.lab,
        pixelCount: s.pixelCount,
        areaShare: s.areaShare,
        areaCm2: s.areaShare * areaCm2,
        regionCount: s.regionCount,
        baseVolumeMl: round2(s.areaShare * baseMl),
        volumeMl: round2(s.areaShare * baseMl * margin),
      };
    }),
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;
