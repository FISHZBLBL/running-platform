import type { Worker } from "tesseract.js";

const OCR_IDLE_MS = 120_000;
const OCR_TIMEOUT_MS = 45_000;
const MAX_SPLIT_CANVAS_SIDE = 1800;

let sharedWorker: Promise<Worker> | null = null;
let idleTimer = 0;
let progressReporter: ((status: string) => void) | null = null;

function scheduleIdleRelease() {
  if (typeof window === "undefined") return;
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    void resetOcrWorker();
  }, OCR_IDLE_MS);
}

export async function resetOcrWorker(): Promise<void> {
  if (typeof window !== "undefined") window.clearTimeout(idleTimer);
  idleTimer = 0;
  const current = sharedWorker;
  sharedWorker = null;
  if (!current) return;
  try {
    const worker = await current;
    await worker.terminate();
  } catch {
    // Ignore cleanup errors for an already failed worker.
  }
}

export async function getOcrWorker(onProgress?: (status: string) => void): Promise<Worker> {
  if (typeof window !== "undefined") window.clearTimeout(idleTimer);
  progressReporter = onProgress ?? null;
  if (!sharedWorker) {
    sharedWorker = (async () => {
      const { createWorker } = await import("tesseract.js");
      return createWorker(["eng", "chi_sim"], undefined, {
        logger: (message) => {
          if (!progressReporter) return;
          if (message.status === "loading tesseract core") {
            progressReporter("正在加载识别核心…");
          } else if (message.status === "loading language traineddata") {
            const pct = Math.round((message.progress ?? 0) * 100);
            progressReporter(`正在加载中文识别模型 ${pct}%`);
          } else if (message.status === "initializing tesseract" || message.status === "initializing api") {
            progressReporter("正在初始化识别引擎…");
          }
        }
      });
    })().catch((error) => {
      sharedWorker = null;
      throw error;
    });
  }
  return sharedWorker;
}

export function releaseOcrWorkerLater() {
  progressReporter = null;
  scheduleIdleRelease();
}

export async function withOcrTimeout<T>(task: Promise<T>, label: string, timeoutMs = OCR_TIMEOUT_MS): Promise<T> {
  let timer = 0;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = window.setTimeout(() => {
          reject(new Error(`${label}超时，请检查网络或手动录入。`));
        }, timeoutMs);
      })
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

export async function decodeImageForOcr(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if ("createImageBitmap" in window) {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Fall back to HTMLImageElement for older WebViews / Safari variants.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("图片解码失败，请换一张常见格式截图。"));
      element.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      close: () => URL.revokeObjectURL(url)
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function yieldToMainThread(): Promise<void> {
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
}

export function splitCanvasScale(width: number, height: number): number {
  const longest = Math.max(1, width, height);
  return Math.min(1.5, MAX_SPLIT_CANVAS_SIDE / longest);
}
