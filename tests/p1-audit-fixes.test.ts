import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractRunDraftFromText } from "../src/ocr";
import { buildImportBatch } from "../src/ocrBatch";
import { validateRunPayload } from "../shared/validation";
import { api } from "../src/api";

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(),
  createProfile: vi.fn(),
  comparePassword: vi.fn(),
  hashPassword: vi.fn(async () => "hash"),
  inviteCode: vi.fn(() => "invite-ok")
}));

vi.mock("../netlify/functions/_shared/auth", () => ({
  requireUsername: () => "runner",
  clearSessionCookie: () => "rp_session=; Max-Age=0",
  comparePassword: mocks.comparePassword,
  hashPassword: mocks.hashPassword,
  sessionCookie: () => "rp_session=tok; HttpOnly"
}));
vi.mock("../netlify/functions/_shared/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("../netlify/functions/_shared/env")>();
  return { ...original, inviteCode: mocks.inviteCode };
});
vi.mock("../netlify/functions/_shared/data", () => ({
  getProfile: mocks.getProfile,
  createProfile: mocks.createProfile,
  listRuns: vi.fn(async () => []),
  getRun: vi.fn(async () => null),
  saveRun: vi.fn(async () => undefined),
  deleteRun: vi.fn(async () => undefined),
  listShoes: vi.fn(async () => []),
  saveShoe: vi.fn(async () => undefined),
  deleteShoe: vi.fn(async () => undefined),
  listWeights: vi.fn(async () => []),
  saveWeight: vi.fn(async () => ({ date: "2026-10-01", weightKg: 70, createdAt: "", updatedAt: "" })),
  deleteWeight: vi.fn(async () => undefined),
  getRunnerProfile: vi.fn(async () => null),
  updateRunnerProfile: vi.fn(async (_u: string, fn: (p: null) => unknown) => fn(null))
}));
vi.mock("../netlify/functions/_shared/storage", () => ({
  storage: () => ({
    getText: vi.fn(async () => null),
    getFile: vi.fn(async () => null),
    putText: vi.fn(async () => undefined),
    putTextIfAbsent: vi.fn(async () => true),
    putFile: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    list: vi.fn(async () => [])
  })
}));

import auth from "../netlify/functions/auth";
import runs from "../netlify/functions/runs";
import runById from "../netlify/functions/run-by-id";
import shoes from "../netlify/functions/shoes";
import shoeById from "../netlify/functions/shoe-by-id";
import weights from "../netlify/functions/weights";
import runnerProfile from "../netlify/functions/runner-profile";
import uploads from "../netlify/functions/uploads";
import shoePhoto from "../netlify/functions/shoe-photo";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("P1-1 OCR weather & validation", () => {
  it("extracts 2-column weather layout without AQI", () => {
    const text = "−7° 27%\n天气 湿度";
    expect(extractRunDraftFromText(text)).toMatchObject({ temperatureC: "-7", humidityPct: "27" });
  });

  it("extracts AQI with trailing Chinese quality rating word", () => {
    const text = "−3° 35% 42 优\n天气 湿度 空气质量";
    expect(extractRunDraftFromText(text)).toMatchObject({ temperatureC: "-3", humidityPct: "35", aqi: "42" });
  });

  it("avoids duplicate weather self-conflict on tall split screenshots", () => {
    const page = {
      name: "scroll.png",
      text: "体能训练时间 0:30:00 距离 5.00公里 平均配速 6'00\"/公里 平均心率 155次/分 平均步频 175步/分\n单段 1.00公里\n时间 配速 心率\n1 06:00 6'00\"/公里 155次/分\n环境\n−5° 40% 28 优\n天气 湿度 空气质量"
    };
    const batch = buildImportBatch([page]);
    expect(batch.conflicts.filter((c) => c.path === "temperatureC" || c.path === "humidityPct" || c.path === "aqi")).toEqual([]);
    expect(batch.patch).toMatchObject({ temperatureC: "-5", humidityPct: "40", aqi: "28" });
  });

  it("rejects out-of-range weather values", () => {
    const base = {
      id: "run-w", dateTime: "2026-10-01T08:00:00Z", distanceKm: 5, durationSec: 1800,
      avgPowerW: 200, avgCadenceSpm: 170, avgHeartRateBpm: 150
    };
    expect(() => validateRunPayload({ ...base, weather: { temperatureC: 90, humidityPct: null, aqi: null } })).toThrow(/temperatureC/);
    expect(() => validateRunPayload({ ...base, weather: { temperatureC: null, humidityPct: 120, aqi: null } })).toThrow(/humidityPct/);
    expect(() => validateRunPayload({ ...base, weather: { temperatureC: null, humidityPct: null, aqi: 1500 } })).toThrow(/aqi/);
  });
});

describe("P1-7 auth register 409 uniformity & same-origin enforcement", () => {
  it("returns identical 409 message regardless of password match on existing username", async () => {
    mocks.getProfile.mockResolvedValue({ username: "runner", passwordHash: "stored", createdAt: "", updatedAt: "" });
    const req = (password: string) => auth(new Request("https://audit.invalid/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
      body: JSON.stringify({ username: "runner", password, inviteCode: "invite-ok" })
    }));
    const r1 = await req("matching-pass");
    const r2 = await req("wrong-pass");
    expect(r1.status).toBe(409);
    expect(r2.status).toBe(409);
    expect(await r1.json()).toEqual(await r2.json());
    expect(mocks.comparePassword).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutations on all data write endpoints", async () => {
    const cross = { Origin: "https://attacker.example", "Content-Type": "application/json" };
    const checks = [
      runs(new Request("https://audit.invalid/api/runs", { method: "POST", headers: cross, body: "{}" })),
      runById(new Request("https://audit.invalid/api/runs/run-1", { method: "PUT", headers: cross, body: "{}" }), { params: { id: "run-1" } }),
      runById(new Request("https://audit.invalid/api/runs/run-1", { method: "DELETE", headers: { Origin: "https://attacker.example" } }), { params: { id: "run-1" } }),
      shoes(new Request("https://audit.invalid/api/shoes", { method: "POST", headers: cross, body: "{}" })),
      shoeById(new Request("https://audit.invalid/api/shoes/shoe-1", { method: "PUT", headers: cross, body: "{}" }), { params: { id: "shoe-1" } }),
      shoeById(new Request("https://audit.invalid/api/shoes/shoe-1", { method: "DELETE", headers: { Origin: "https://attacker.example" } }), { params: { id: "shoe-1" } }),
      weights(new Request("https://audit.invalid/api/weights", { method: "POST", headers: cross, body: "{}" })),
      weights(new Request("https://audit.invalid/api/weights?date=2026-10-01", { method: "DELETE", headers: { Origin: "https://attacker.example" } })),
      runnerProfile(new Request("https://audit.invalid/api/runner-profile", { method: "PUT", headers: cross, body: "{}" })),
      runnerProfile(new Request("https://audit.invalid/api/runner-profile", { method: "PATCH", headers: cross, body: "{}" })),
      uploads(new Request("https://audit.invalid/api/uploads", { method: "POST", headers: { Origin: "https://attacker.example" }, body: new FormData() })),
      shoePhoto(new Request("https://audit.invalid/api/shoe-photo", { method: "POST", headers: { Origin: "https://attacker.example" }, body: new FormData() }))
    ];
    const results = await Promise.all(checks);
    for (const res of results) {
      expect(res.status).toBe(403);
    }
  });
});

describe("P1-7 local preview session & port 8888 bypass", () => {
  it("persists logout across api.me() in local preview", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { location: { hostname: "localhost", port: "5173", search: "", origin: "http://localhost:5173" } });
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v)
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));

    expect((await api.me()).user?.username).toBe("local-preview");
    await api.logout();
    expect((await api.me()).user).toBeNull();
  });

  it("uses live fetch on netlify dev port 8888 instead of localStorage preview", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ user: { username: "live" } }), {
      status: 200, headers: { "Content-Type": "application/json" }
    }));
    vi.stubGlobal("window", { location: { hostname: "localhost", port: "8888", search: "", origin: "http://localhost:8888" } });
    vi.stubGlobal("fetch", fetchMock);

    const res = await api.me();
    expect(res.user?.username).toBe("live");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
