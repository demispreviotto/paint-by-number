import "./style.css";
import { buildMixerPayload, buildSvg, paintTotals } from "./pipeline/export.ts";
import { DEFAULT_PARAMS } from "./pipeline/run.ts";
import { DEFAULT_CROP, MAX_CROP_ZOOM, parseProject, PROJECT_EXTENSION, serializeProject } from "./project.ts";
import type { CropState } from "./project.ts";
import type { FocusEllipse } from "./pipeline/focus.ts";
import type { PipelineParams, PipelineResult, RasterImage } from "./types.ts";
import type { WorkerRequest, WorkerResponse } from "./worker.ts";

type View = "original" | "quantized" | "outline";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const params: PipelineParams = { ...DEFAULT_PARAMS };
let workingDpi = 100;
const MAX_PIXELS = 8e6;
let source: HTMLImageElement | null = null;
let crop: CropState = { ...DEFAULT_CROP };
let focusAreas: FocusEllipse[] = []; // fractions of the original photo
let marking = false; // Original tab: drag draws a subject oval instead of panning the crop
let working: RasterImage | null = null;
let result: PipelineResult | null = null;
let view: View = "original";

// The pipeline is synchronous inside the worker, so a stale job cannot be interrupted politely.
// Instead, starting a new job while one is running terminates the worker and spawns a fresh one:
// otherwise every intermediate slider position would still run to completion, in order, before
// the latest result could arrive.
let worker = spawnWorker();
let requestId = 0;
let busy = false;

function spawnWorker(): Worker {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = onResult;
  w.onerror = (e) => { setBusy(false); setStatus("Worker error: " + (e.message || "unknown")); };
  return w;
}

function setBusy(b: boolean) {
  busy = b;
  $("busy").hidden = !b;
  $("stage").classList.toggle("stale", b);
  // Exports must never hand out a result that no longer matches the settings on screen.
  if (b) {
    $<HTMLButtonElement>("dl-svg").disabled = true;
    $<HTMLButtonElement>("dl-json").disabled = true;
  }
}

// ---- controls ----
const sliders = ["k", "smoothing", "minRegionMm2", "workingDpi", "labelFontMm", "lineWidthMm", "subjectDetail"] as const;
const numbers = ["canvasWidthCm", "canvasHeightCm", "coverageCm2PerMl", "extraPaintPct"] as const;
const numberMin: Record<(typeof numbers)[number], number> = {
  canvasWidthCm: 1, canvasHeightCm: 1, coverageCm2PerMl: 0.1, extraPaintPct: 0,
};
let debounce = 0;

for (const key of sliders) {
  const el = $<HTMLInputElement>(key);
  el.value = String(key === "workingDpi" ? workingDpi : params[key]);
  $(`o-${key}`).textContent = el.value;
  el.addEventListener("input", () => {
    $(`o-${key}`).textContent = el.value;
    if (key === "workingDpi") workingDpi = Number(el.value);
    else params[key] = Number(el.value);
    if (key === "lineWidthMm") renderView(); // display-only: no need to recompute the pipeline
    else schedule(key === "workingDpi");
  });
}
for (const key of numbers) {
  const el = $<HTMLInputElement>(key);
  el.value = String(params[key]);
  el.addEventListener("input", () => {
    params[key] = Math.max(numberMin[key], Number(el.value) || 0);
    if (lock.checked && (key === "canvasWidthCm" || key === "canvasHeightCm")) {
      const wide = key === "canvasWidthCm";
      const other = wide ? "canvasHeightCm" : "canvasWidthCm";
      params[other] = Math.max(1, Math.round(params[key] * (wide ? 1 / ratio : ratio) * 10) / 10);
      $<HTMLInputElement>(other).value = String(params[other]);
    }
    renderPaintSummary();
    if (result) renderLegend();
    // Canvas size changes the crop shape and the pixel size of the working image (DPI is per inch).
    if (key === "canvasWidthCm" || key === "canvasHeightCm") {
      updateFrame();
      schedule(true);
    }
  });
}

// Crop zoom: 1 = the largest window of the canvas' shape that fits the photo.
const zoomEl = $<HTMLInputElement>("cropZoom");
zoomEl.max = String(MAX_CROP_ZOOM);
renderPaintSummary();
zoomEl.addEventListener("input", () => {
  crop.zoom = Number(zoomEl.value);
  $("o-cropZoom").textContent = crop.zoom.toFixed(2) + "×";
  updateFrame();
  schedule(true);
});

// Lock keeps width/height = ratio. Defaults to the current canvas, then follows the uploaded image.
const lock = $<HTMLInputElement>("lockRatio");
let ratio = params.canvasWidthCm / params.canvasHeightCm;
lock.addEventListener("change", () => {
  if (lock.checked) ratio = params.canvasWidthCm / params.canvasHeightCm;
});

// A later plain change must not cancel an earlier pending re-sample (DPI / canvas size), so the
// flag accumulates until the debounced run actually fires.
let pendingResample = false;
function schedule(resample: boolean) {
  pendingResample ||= resample;
  clearTimeout(debounce);
  debounce = window.setTimeout(() => {
    if (pendingResample) working = rasterize();
    pendingResample = false;
    run();
  }, 250);
}

// ---- image + project loading ----
let sourceName = "image";
let sourceDataUrl: string | null = null;

function readAsDataUrl(f: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

/** `fitCanvas`: reshape the canvas to the photo (new upload). Opening a project keeps its saved size. */
function loadImage(dataUrl: string, name: string, fitCanvas: boolean) {
  const img = new Image();
  img.onload = () => {
    source = img;
    sourceName = name;
    sourceDataUrl = dataUrl;
    if (fitCanvas) {
      crop = { ...DEFAULT_CROP };
      focusAreas = [];
      syncControls();
    }
    if (fitCanvas && lock.checked) {
      // Canvas takes the photo's shape, so nothing is cropped until the user zooms.
      ratio = img.naturalWidth / img.naturalHeight;
      params.canvasHeightCm = Math.round((params.canvasWidthCm / ratio) * 10) / 10;
      $<HTMLInputElement>("canvasHeightCm").value = String(params.canvasHeightCm);
    }
    working = rasterize();
    view = "original";
    result = null;
    run();
  };
  img.onerror = () => setStatus("Could not decode the image.");
  img.src = dataUrl;
}

$<HTMLInputElement>("file").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  nameInput.value = f.name.replace(/\.[^.]+$/, "");
  loadImage(await readAsDataUrl(f), f.name, true);
});

/** Push current params into every control. */
function syncControls() {
  for (const key of sliders) {
    const v = key === "workingDpi" ? workingDpi : params[key];
    $<HTMLInputElement>(key).value = String(v);
    $(`o-${key}`).textContent = String(v);
  }
  for (const key of numbers) $<HTMLInputElement>(key).value = String(params[key]);
  renderPaintSummary();
  zoomEl.value = String(crop.zoom);
  $("o-cropZoom").textContent = crop.zoom.toFixed(2) + "×";
}

$<HTMLInputElement>("open-project").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (f) openProjectText(await f.text(), f.name.replace(/\.pbn\.json$|\.json$/i, ""));
});

function openProjectText(text: string, name: string) {
  try {
    const p = parseProject(text, DEFAULT_PARAMS, 100);
    nameInput.value = name;
    Object.assign(params, p.params);
    workingDpi = p.workingDpi;
    lock.checked = p.lockRatio;
    ratio = params.canvasWidthCm / params.canvasHeightCm;
    crop = { ...p.crop };
    focusAreas = p.focus.map((f) => ({ ...f }));
    syncControls();
    if (p.image) loadImage(p.image.dataUrl, p.image.name, false);
    else setStatus("Project opened (it has no image; upload one).");
  } catch (err) {
    setStatus("Open failed: " + (err instanceof Error ? err.message : String(err)));
  }
}

// ---- project folder (served by the dev server; see vite.config.ts) ----
const nameInput = $<HTMLInputElement>("projectName");
const projectList = $<HTMLSelectElement>("project-list");

async function refreshProjects(select?: string) {
  try {
    const r = await fetch("/api/projects");
    if (!r.ok) throw new Error(String(r.status));
    const { dir, projects } = (await r.json()) as { dir: string; projects: { name: string }[] };
    $("projects").classList.add("has-folder");
    $("folder-path").textContent = dir;
    projectList.replaceChildren(...projects.map((p) => new Option(p.name, p.name)));
    if (select) projectList.value = select;
  } catch {
    $("projects").classList.remove("has-folder"); // static build: only file export/import
  }
}

$("save-project").addEventListener("click", async () => {
  const name = nameInput.value.trim() || sourceName.replace(/\.[^.]+$/, "");
  if (!name) return setStatus("Give the project a name first.");
  nameInput.value = name;
  const project = JSON.parse(serializeProject({
    params: { ...params },
    workingDpi,
    lockRatio: lock.checked,
    crop: { ...crop },
    focus: focusAreas,
    image: sourceDataUrl ? { name: sourceName, dataUrl: "" } : null,
  }));
  try {
    const r = await fetch(`/api/projects/${encodeURIComponent(name)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project, imageDataUrl: sourceDataUrl }),
    });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? r.status);
    setStatus(`Saved to ${body.path}`);
    refreshProjects(body.name);
  } catch (err) {
    setStatus("Save failed: " + (err instanceof Error ? err.message : String(err)));
  }
});

$("open-saved").addEventListener("click", async () => {
  const name = projectList.value;
  if (!name) return;
  try {
    const r = await fetch(`/api/projects/${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error((await r.json()).error ?? r.status);
    openProjectText(JSON.stringify(await r.json()), name);
  } catch (err) {
    setStatus("Open failed: " + (err instanceof Error ? err.message : String(err)));
  }
});
refreshProjects();

// ---- export to a file of your choice ----
$("export-project").addEventListener("click", async () => {
  const text = serializeProject({
    params: { ...params },
    workingDpi,
    lockRatio: lock.checked,
    crop: { ...crop },
    focus: focusAreas,
    image: sourceDataUrl ? { name: sourceName, dataUrl: sourceDataUrl } : null,
  });
  const suggested = sourceName.replace(/\.[^.]+$/, "") + PROJECT_EXTENSION;
  const picker = (window as any).showSaveFilePicker as undefined | ((o: object) => Promise<any>);
  const bytes = new Blob([text], { type: "application/json" });
  const fallback = (why: string) => {
    download(suggested, text, "application/json");
    setStatus(`${why} Downloaded ${suggested} instead (check your Downloads folder).`);
  };
  if (!picker) return fallback("");
  let handle: any;
  try {
    handle = await picker({
      suggestedName: suggested,
      types: [{ description: "Paint-by-number project", accept: { "application/json": [".json"] } }],
    });
  } catch (err) {
    if ((err as DOMException)?.name !== "AbortError") fallback("Could not open the save dialog.");
    return;
  }
  try {
    const w = await handle.createWritable();
    await w.write(bytes);
    await w.close();
    // Read it back: a save only counts if the bytes are really on disk.
    const written = await (await handle.getFile()).size;
    if (written !== bytes.size) throw new Error(`wrote ${written} of ${bytes.size} bytes`);
    setStatus(`Saved ${handle.name} (${(written / 1024).toFixed(0)} KB)`);
  } catch (err) {
    fallback(`Saving to ${handle.name} failed (${err instanceof Error ? err.message : String(err)}).`);
  }
});

function rasterize(): RasterImage | null {
  if (!source) return null;
  // Working resolution is defined on the physical canvas: DPI x canvas width. Never upscale the photo,
  // and cap the pixel count so very large canvases at high DPI stay responsive.
  // The photo is never stretched: we take the crop window (canvas shape) and scale it uniformly.
  const r = cropRect();
  const targetW = (params.canvasWidthCm / 2.54) * workingDpi;
  const scale = Math.min(1, targetW / r.w, Math.sqrt(MAX_PIXELS / (r.w * r.h)));
  const w = Math.max(1, Math.round(r.w * scale));
  const h = Math.max(1, Math.round(r.h * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  g.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h);
  return { width: w, height: h, data: d.data };
}

// ---- pipeline ----
function run() {
  if (!working) return;
  const id = ++requestId;
  if (busy) { worker.terminate(); worker = spawnWorker(); }
  setBusy(true);
  setStatus("Recalculating…");
  const req: WorkerRequest = { id, image: working, params: { ...params }, focus: focusInWorkingImage() };
  worker.postMessage(req); // structured clone: keeps `working` for later re-runs
  renderView();
}

function onResult(e: MessageEvent<WorkerResponse>) {
  const msg = e.data;
  if (msg.id !== requestId) return; // stale
  setBusy(false);
  if ("error" in msg) { setStatus("Error: " + msg.error); return; }
  result = msg.result;
  const visible = result.regions.filter((r) => r.label.visible).length;
  const effDpi = Math.round(result.width / (params.canvasWidthCm / 2.54));
  setStatus(`${result.width}×${result.height}px (${effDpi} DPI on canvas) · ${result.palette.length} colors · ${result.regions.length} regions (${visible} labeled) · color error ${result.colorError.overall.toFixed(1)}` +
    (result.colorError.subject === null ? "" : ` (subject ${result.colorError.subject.toFixed(1)})`));
  $<HTMLButtonElement>("dl-svg").disabled = false;
  $<HTMLButtonElement>("dl-json").disabled = false;
  renderLegend();
  renderView();
}

// ---- views ----
document.querySelectorAll<HTMLButtonElement>("#tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    view = b.dataset.view as View;
    renderView();
  }),
);

function renderView() {
  document.querySelectorAll("#tabs button").forEach((b) =>
    b.classList.toggle("active", (b as HTMLElement).dataset.view === view));
  const stage = $("stage");
  if (view === "original" && source) {
    if (!framer || framer.dataset.src !== sourceDataUrl) framer = buildFramer();
    if (framer.parentElement !== stage) stage.replaceChildren(framer); // keep it alive across re-renders (mid-drag)
    updateFrame();
    return;
  }
  stage.replaceChildren();
  if (!result) {
    return;
  } else if (view === "quantized") {
    const px = new Uint8ClampedArray(result.width * result.height * 4);
    for (let i = 0; i < result.colorMap.length; i++) {
      const [r, g, b] = result.palette[result.colorMap[i]].rgb;
      px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255;
    }
    stage.append(toCanvas(result.width, result.height, px));
  } else if (view === "outline") {
    stage.innerHTML = buildSvg(result, params);
    const svg = stage.firstElementChild as SVGSVGElement;
    svg.removeAttribute("width"); svg.removeAttribute("height");
    svg.style.width = "100%"; svg.style.height = "100%";
  }
}

// ---- crop framing (Original tab) ----
let framer: HTMLDivElement | null = null;

/**
 * The crop window in source pixels. Its shape is always the canvas' shape, so the photo is never
 * distorted; zoom >= 1 means it can never be larger than the photo (no empty margins). Pan is
 * clamped inside the photo, and `crop` is rewritten with the clamped center.
 */
function cropRect(): { x: number; y: number; w: number; h: number } {
  const nw = source!.naturalWidth, nh = source!.naturalHeight;
  const aspect = params.canvasWidthCm / params.canvasHeightCm;
  let w = aspect > nw / nh ? nw : nh * aspect;
  let h = aspect > nw / nh ? nw / aspect : nh;
  w /= crop.zoom; h /= crop.zoom;
  const x = Math.min(nw - w, Math.max(0, crop.cx * nw - w / 2));
  const y = Math.min(nh - h, Math.max(0, crop.cy * nh - h / 2));
  crop.cx = (x + w / 2) / nw;
  crop.cy = (y + h / 2) / nh;
  return { x, y, w, h };
}

/** Display geometry of the contained photo inside the framer. */
function frameGeom() {
  const cw = framer!.clientWidth, ch = framer!.clientHeight;
  const nw = source!.naturalWidth, nh = source!.naturalHeight;
  const s = Math.min(cw / nw, ch / nh);
  return { s, ox: (cw - nw * s) / 2, oy: (ch - nh * s) / 2 };
}

function updateFrame() {
  if (!framer || !source || !framer.isConnected) return;
  const { s, ox, oy } = frameGeom();
  const r = cropRect();
  const f = framer.querySelector<HTMLElement>(".frame")!;
  f.style.left = ox + r.x * s + "px";
  f.style.top = oy + r.y * s + "px";
  f.style.width = r.w * s + "px";
  f.style.height = r.h * s + "px";
  const nw = source.naturalWidth, nh = source.naturalHeight;
  framer.querySelectorAll(".focus").forEach((n) => n.remove());
  for (const a of focusAreas) {
    const o = document.createElement("div");
    o.className = "focus";
    o.style.left = ox + (a.cx - a.rx) * nw * s + "px";
    o.style.top = oy + (a.cy - a.ry) * nh * s + "px";
    o.style.width = 2 * a.rx * nw * s + "px";
    o.style.height = 2 * a.ry * nh * s + "px";
    framer.append(o);
  }
}

/** Marked ovals re-expressed relative to the cropped working image. */
function focusInWorkingImage(): FocusEllipse[] {
  if (!source) return [];
  const r = cropRect(), nw = source.naturalWidth, nh = source.naturalHeight;
  return focusAreas.map((a) => ({
    cx: (a.cx * nw - r.x) / r.w, cy: (a.cy * nh - r.y) / r.h,
    rx: (a.rx * nw) / r.w, ry: (a.ry * nh) / r.h,
  }));
}

function buildFramer(): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "framer";
  el.dataset.src = sourceDataUrl ?? "";
  const img = document.createElement("img");
  img.src = sourceDataUrl!;
  img.draggable = false;
  const frame = document.createElement("div");
  frame.className = "frame";
  el.append(img, frame);
  new ResizeObserver(updateFrame).observe(el);

  let drag: { x: number; y: number } | null = null;
  // Marking: the drag's start and end are opposite corners of the oval's bounding box.
  let mark: { x: number; y: number; area: FocusEllipse } | null = null;
  const photoPoint = (e: PointerEvent) => {
    const box = el.getBoundingClientRect(), { s, ox, oy } = frameGeom();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return {
      x: clamp((e.clientX - box.left - ox) / (s * source!.naturalWidth)),
      y: clamp((e.clientY - box.top - oy) / (s * source!.naturalHeight)),
    };
  };
  el.addEventListener("pointerdown", (e) => {
    if (marking && source) {
      const p = photoPoint(e);
      mark = { ...p, area: { cx: p.x, cy: p.y, rx: 0, ry: 0 } };
      focusAreas.push(mark.area);
      el.setPointerCapture(e.pointerId);
      return;
    }
    drag = { x: e.clientX, y: e.clientY };
    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
  });
  el.addEventListener("pointermove", (e) => {
    if (mark) {
      const p = photoPoint(e);
      Object.assign(mark.area, { cx: (mark.x + p.x) / 2, cy: (mark.y + p.y) / 2, rx: Math.abs(p.x - mark.x) / 2, ry: Math.abs(p.y - mark.y) / 2 });
      updateFrame();
      return;
    }
    if (!drag || !source) return;
    const { s } = frameGeom();
    crop.cx += (e.clientX - drag.x) / (s * source.naturalWidth);
    crop.cy += (e.clientY - drag.y) / (s * source.naturalHeight);
    drag = { x: e.clientX, y: e.clientY };
    updateFrame();
  });
  const end = () => {
    if (mark) {
      // A plain click is not an area.
      if (mark.area.rx < 0.005 || mark.area.ry < 0.005) focusAreas.splice(focusAreas.indexOf(mark.area), 1);
      else schedule(false);
      mark = null;
      updateFrame();
      return;
    }
    if (!drag) return;
    drag = null;
    el.classList.remove("dragging");
    schedule(true);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    crop.zoom = Math.min(MAX_CROP_ZOOM, Math.max(1, crop.zoom * Math.exp(-e.deltaY * 0.0015)));
    zoomEl.value = String(crop.zoom);
    $("o-cropZoom").textContent = crop.zoom.toFixed(2) + "×";
    updateFrame();
    schedule(true);
  }, { passive: false });
  return el;
}

$("mark-subject").addEventListener("click", () => {
  marking = !marking;
  $("mark-subject").classList.toggle("on", marking);
  $("stage").classList.toggle("marking", marking);
  if (marking) { view = "original"; renderView(); }
});
$("clear-subject").addEventListener("click", () => {
  if (!focusAreas.length) return;
  focusAreas = [];
  updateFrame();
  schedule(false);
});

function toCanvas(w: number, h: number, data: Uint8ClampedArray): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0);
  return c;
}

function renderPaintSummary() {
  const t = paintTotals(params);
  $("paint-summary").textContent =
    `Surface ${t.areaCm2.toFixed(0)} cm² → ${t.baseMl.toFixed(1)} mL, +${params.extraPaintPct}% = ${t.totalMl.toFixed(1)} mL to prepare.`;
}

function renderLegend() {
  renderPaintSummary();
  if (!result) return;
  const payload = buildMixerPayload(result, params);
  $("legend").replaceChildren(
    ...payload.colors.map((c) => {
      const li = document.createElement("li");
      li.innerHTML = `<span class="num">${c.id}</span><span class="sw" style="background:${c.hex}"></span>` +
        `<span>${c.hex}</span><span class="meta">${(c.areaShare * 100).toFixed(1)}% · ${c.volumeMl.toFixed(1)} mL</span>`;
      return li;
    }),
  );
}

function setStatus(s: string) { $("status").textContent = s; }

// ---- exports ----
function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
$("dl-svg").addEventListener("click", () => result && download("paint-by-number.svg", buildSvg(result, params), "image/svg+xml"));
$("dl-json").addEventListener("click", () =>
  result && download("mixer-payload.json", JSON.stringify(buildMixerPayload(result, params), null, 2), "application/json"));
