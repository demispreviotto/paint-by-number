import type { FocusEllipse } from "./pipeline/focus.ts";
import type { PipelineParams } from "./types.ts";

export interface CropState { cx: number; cy: number; zoom: number }
export const DEFAULT_CROP: CropState = { cx: 0.5, cy: 0.5, zoom: 1 };
export const MAX_CROP_ZOOM = 8;

/** Self-contained project: settings plus the original image, so one file reopens everything. */
export interface ProjectFile {
  format: "paint-by-number-project";
  version: 1;
  savedAt: string;
  params: PipelineParams;
  /** Working resolution slider (not part of the pipeline params). */
  workingDpi: number;
  lockRatio: boolean;
  /** Crop window: center as fractions of the photo, zoom >= 1. Its shape always follows the canvas. */
  crop: CropState;
  /** Marked subject ovals, as fractions of the original photo (they follow the crop). */
  focus: FocusEllipse[];
  image: { name: string; dataUrl: string } | null;
}

export const PROJECT_EXTENSION = ".pbn.json";

export function serializeProject(p: Omit<ProjectFile, "format" | "version" | "savedAt">): string {
  const file: ProjectFile = { format: "paint-by-number-project", version: 1, savedAt: new Date().toISOString(), ...p };
  return JSON.stringify(file);
}

/** Parses and validates a project file; missing or invalid settings fall back to `defaults`. */
export function parseProject(text: string, defaults: PipelineParams, defaultDpi: number): ProjectFile {
  if (!text.trim()) throw new Error("The file is empty (0 bytes). The save that created it did not finish; save the project again.");
  let raw: any;
  try { raw = JSON.parse(text); } catch { throw new Error("Not a valid project file (bad JSON)."); }
  if (raw?.format !== "paint-by-number-project") throw new Error("Not a paint-by-number project file.");
  if (raw.version !== 1) throw new Error(`Unsupported project version ${raw.version}.`);

  const params = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof PipelineParams)[]) {
    const v = raw.params?.[key];
    if (typeof v === "number" && Number.isFinite(v)) params[key] = v;
  }
  const workingDpi = typeof raw.workingDpi === "number" && Number.isFinite(raw.workingDpi) ? raw.workingDpi : defaultDpi;
  const num = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  const crop: CropState = {
    cx: num(raw.crop?.cx, 0, 1, DEFAULT_CROP.cx),
    cy: num(raw.crop?.cy, 0, 1, DEFAULT_CROP.cy),
    zoom: num(raw.crop?.zoom, 1, MAX_CROP_ZOOM, 1),
  };
  const focus: FocusEllipse[] = (Array.isArray(raw.focus) ? raw.focus : []).slice(0, 20).map((f: any) => ({
    cx: num(f?.cx, 0, 1, 0.5), cy: num(f?.cy, 0, 1, 0.5), rx: num(f?.rx, 0, 1, 0), ry: num(f?.ry, 0, 1, 0),
  })).filter((f: FocusEllipse) => f.rx > 0 && f.ry > 0);
  const img = raw.image;
  const image =
    img && typeof img.dataUrl === "string" && img.dataUrl.startsWith("data:image/")
      ? { name: String(img.name ?? "image"), dataUrl: img.dataUrl as string }
      : null;
  return {
    format: "paint-by-number-project",
    version: 1,
    savedAt: String(raw.savedAt ?? ""),
    params,
    workingDpi,
    lockRatio: raw.lockRatio !== false,
    crop,
    focus,
    image,
  };
}
