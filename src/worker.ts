import { runPipeline } from "./pipeline/run.ts";
import type { FocusEllipse } from "./pipeline/focus.ts";
import type { PipelineParams, PipelineResult, RasterImage } from "./types.ts";

export interface WorkerRequest { id: number; image: RasterImage; params: PipelineParams; focus: FocusEllipse[] }
export type WorkerResponse =
  | { id: number; result: PipelineResult }
  | { id: number; error: string };

const ctx = self as unknown as Worker;

ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const { id, image, params, focus } = e.data;
  try {
    const result = runPipeline(image, params, focus);
    ctx.postMessage({ id, result } satisfies WorkerResponse, [result.colorMap.buffer, result.regionMap.buffer]);
  } catch (err) {
    ctx.postMessage({ id, error: String(err) } satisfies WorkerResponse);
  }
};
