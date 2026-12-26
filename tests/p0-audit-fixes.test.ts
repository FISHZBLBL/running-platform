import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({
  file: null as { body: Buffer; contentType: string } | null
}));
const adapter = vi.hoisted(() => ({
  getText: vi.fn(async () => null),
  getFile: vi.fn(async () => stored.file),
  putText: vi.fn(async () => undefined),
  putTextIfAbsent: vi.fn(async () => true),
  putFile: vi.fn(async () => undefined),
  delete: vi.fn(async () => undefined),
  list: vi.fn(async () => [])
}));
const data = vi.hoisted(() => ({
  getAiDeepAnalysis: vi.fn(),
  getAiPrediction: vi.fn(),
  getDeepseekSecret: vi.fn(),
  getDeepseekCustomPrompt: vi.fn(),
  getRunnerProfile: vi.fn(),
  listRuns: vi.fn(),
  listWeights: vi.fn(),
  saveAiDeepAnalysis: vi.fn(),
  saveAiPrediction: vi.fn(),
  withAiPredictionLock: vi.fn()
}));
const aiModel = vi.hoisted(() => ({
  aiDataFingerprint: vi.fn(),
  buildPlanningContext: vi.fn(),
  deepAnalysisFingerprint: vi.fn(),
  generateDeepAnalysis: vi.fn(),
  generateStandardAnalysis: vi.fn(),
  hasCurrentStructuredTrainingPlan: vi.fn(),
  hydrateCachedDeepAnalysis: vi.fn(),
  predictionTargetHash: vi.fn()
}));

vi.mock("../netlify/functions/_shared/auth", () => ({ requireUsername: () => "runner" }));
vi.mock("../netlify/functions/_shared/session", () => ({ requireAiUsername: () => "runner" }));
vi.mock("../netlify/functions/_shared/storage", () => ({ storage: () => adapter }));
vi.mock("../netlify/functions/_shared/data", () => data);
vi.mock("../netlify/functions/_shared/secrets", () => ({ decryptDeepseekApiKey: () => "sk-test-only" }));
vi.mock("../netlify/functions/_shared/aiPrediction", () => aiModel);

import shoePhoto, { config as shoePhotoConfig } from "../netlify/functions/shoe-photo";
import aiPrediction from "../netlify/functions/ai-prediction";

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);
const JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

beforeEach(() => {
  vi.clearAllMocks();
  stored.file = null;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  data.getAiPrediction.mockResolvedValue(null);
  data.getAiDeepAnalysis.mockResolvedValue(null);
  data.getDeepseekSecret.mockResolvedValue({ updatedAt: "key-v1" });
  data.getDeepseekCustomPrompt.mockResolvedValue("");
  data.getRunnerProfile.mockResolvedValue(null);
  data.listRuns.mockResolvedValue([]);
  data.listWeights.mockResolvedValue([]);
  data.withAiPredictionLock.mockImplementation(async (_u: string, _t: string, task: () => Promise<unknown>) => task());
  aiModel.aiDataFingerprint.mockReturnValue("fp");
  aiModel.deepAnalysisFingerprint.mockReturnValue("deep-fp");
  aiModel.predictionTargetHash.mockReturnValue("hash");
  aiModel.hasCurrentStructuredTrainingPlan.mockReturnValue(true);
  aiModel.hydrateCachedDeepAnalysis.mockImplementation((deep: Record<string, unknown>) => ({ ...deep, cached: true }));
});

afterEach(() => vi.restoreAllMocks());

function postPhoto(file: File, origin = "https://audit.invalid") {
  const form = new FormData();
  form.set("shoeId", "shoe-1");
  form.set("photo", file);
  return shoePhoto(new Request("https://audit.invalid/api/shoe-photo", {
    method: "POST",
    headers: origin ? { Origin: origin } : undefined,
    body: form
  }));
}

describe("P0-2 shoe-photo security & validation", () => {
  it("declares rate limiting for uploads", () => {
    expect(shoePhotoConfig.rateLimit).toMatchObject({ windowLimit: 12, windowSize: 60 });
  });

  it("rejects SVG uploads and SVG spoofed as PNG before touching storage", async () => {
    const svg = new File([SVG_BYTES], "shoe.svg", { type: "image/svg+xml" });
    const spoofed = new File([SVG_BYTES], "shoe.png", { type: "image/png" });
    expect((await postPhoto(svg)).status).toBe(400);
    expect((await postPhoto(spoofed)).status).toBe(400);
    expect(adapter.putFile).not.toHaveBeenCalled();
  });

  it("rejects oversized shoe photos (>4 MB) with 413", async () => {
    const huge = new Uint8Array(4 * 1024 * 1024 + 1);
    huge.set(PNG_BYTES, 0);
    const file = new File([huge], "big.png", { type: "image/png" });
    expect((await postPhoto(file)).status).toBe(413);
    expect(adapter.putFile).not.toHaveBeenCalled();
  });

  it("accepts valid PNG and JPEG magic bytes and derives safe extension", async () => {
    const png = new File([PNG_BYTES], "evil.svg", { type: "image/png" });
    const resPng = await postPhoto(png);
    expect(resPng.status).toBe(201);
    const jsonPng = await resPng.json() as { key: string };
    expect(jsonPng.key.endsWith(".png")).toBe(true);

    const jpg = new File([JPEG_BYTES], "photo.jpeg", { type: "image/jpeg" });
    const resJpg = await postPhoto(jpg);
    expect(resJpg.status).toBe(201);
    const jsonJpg = await resJpg.json() as { key: string };
    expect(jsonJpg.key.endsWith(".jpg")).toBe(true);
  });

  it("hardens GET headers and downgrades legacy SVG content types", async () => {
    const key = "users/runner/shoes/shoe-1/photos/photo-1.svg";
    stored.file = { body: Buffer.from(SVG_BYTES), contentType: "image/svg+xml" };
    const response = await shoePhoto(new Request(`https://audit.invalid/api/shoe-photo?key=${encodeURIComponent(key)}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("cache-control")).toContain("private");
  });
});

describe("P0-3 AI prediction cacheOnly mode", () => {
  it("returns null without invoking either model when cacheOnly misses", async () => {
    const response = await aiPrediction(new Request("https://audit.invalid/api/ai-prediction", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
      body: JSON.stringify({ kind: "current", cacheOnly: true, targetDistanceKm: 10 })
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ analysis: null, proCacheStatus: "missing" });
    expect(aiModel.generateStandardAnalysis).not.toHaveBeenCalled();
    expect(aiModel.generateDeepAnalysis).not.toHaveBeenCalled();
    expect(data.withAiPredictionLock).not.toHaveBeenCalled();
  });

  it("returns cached deep analysis on cacheOnly hit without calling models", async () => {
    data.getAiPrediction.mockResolvedValue({ kind: "standard", dataFingerprint: "fp", cached: false });
    data.getAiDeepAnalysis.mockResolvedValue({ kind: "deep", dataFingerprint: "deep-fp", cached: false });
    const response = await aiPrediction(new Request("https://audit.invalid/api/ai-prediction", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
      body: JSON.stringify({ kind: "current", cacheOnly: true, targetDistanceKm: 21.0975 })
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      analysis: { kind: "deep", cached: true },
      proCacheStatus: "restored"
    });
    expect(aiModel.generateStandardAnalysis).not.toHaveBeenCalled();
    expect(aiModel.generateDeepAnalysis).not.toHaveBeenCalled();
  });
});
