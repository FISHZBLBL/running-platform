import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractIndexedSplitEvidence, extractRunDraftFromText } from "../src/ocr";
import { buildImportBatch } from "../src/ocrBatch";
import { applyImportToDraft, buildRunPayloadFromDraft, draftFromRun, newRunDraft } from "../src/runDraft";
import { runKey, runsIndexKey } from "../shared/cosKeys";
import type { RunningRecord } from "../shared/types";

const perf = vi.hoisted(() => ({
  memory: new Map<string, string>(),
  files: new Map<string, { body: Buffer; contentType: string }>(),
  ops: { getText: 0, putText: 0, putTextIfAbsent: 0, putFile: 0, delete: 0, list: 0 },
  inFlight: 0,
  waves: 0,
  maxFileConcurrency: 0,
  fileInFlight: 0,
  failPutKey: "",
  failPutFileAt: 0,
  putFileCount: 0,
  onPutKey: undefined as undefined | ((key: string) => void),
  onDeleteKey: undefined as undefined | ((key: string) => void)
}));

function track<T>(op: keyof typeof perf.ops, fn: () => Promise<T>): Promise<T> {
  perf.ops[op] += 1;
  if (perf.inFlight === 0) perf.waves += 1;
  perf.inFlight += 1;
  return new Promise<T>((resolve, reject) => {
    setTimeout(() => {
      fn().then(resolve, reject).finally(() => {
        perf.inFlight -= 1;
      });
    }, 5);
  });
}

vi.mock("../netlify/functions/_shared/auth", () => ({
  requireUsername: () => "runner"
}));
vi.mock("../netlify/functions/_shared/storage", () => ({
  storage: () => ({
    getText: (key: string) => track("getText", async () => perf.memory.get(key) ?? null),
    putText: (key: string, value: string) => track("putText", async () => {
      if (perf.failPutKey === key) {
        perf.failPutKey = "";
        throw new Error(`injected putText failure: ${key}`);
      }
      perf.memory.set(key, value);
      perf.onPutKey?.(key);
    }),
    putTextIfAbsent: (key: string, value: string) => track("putTextIfAbsent", async () => {
      if (perf.memory.has(key)) return false;
      perf.memory.set(key, value);
      return true;
    }),
    getFile: async (key: string) => perf.files.get(key) ?? null,
    putFile: (key: string, file: { body: Buffer; contentType: string }) => {
      perf.fileInFlight += 1;
      perf.maxFileConcurrency = Math.max(perf.maxFileConcurrency, perf.fileInFlight);
      perf.putFileCount += 1;
      const attempt = perf.putFileCount;
      return track("putFile", async () => {
        if (perf.failPutFileAt === attempt) {
          perf.failPutFileAt = 0;
          throw new Error(`injected putFile failure at #${attempt}`);
        }
        perf.files.set(key, file);
      }).finally(() => {
        perf.fileInFlight -= 1;
      });
    },
    delete: (key: string) => track("delete", async () => {
      perf.memory.delete(key);
      perf.files.delete(key);
      perf.onDeleteKey?.(key);
    }),
    list: (prefix: string) => track("list", async () => [...perf.memory.keys()].filter((k) => k.startsWith(prefix)))
  })
}));

import { saveRun, listRuns } from "../netlify/functions/_shared/data";
import runsEndpoint from "../netlify/functions/runs";
import runById from "../netlify/functions/run-by-id";
import uploads from "../netlify/functions/uploads";

function resetPerf() {
  perf.ops = { getText: 0, putText: 0, putTextIfAbsent: 0, putFile: 0, delete: 0, list: 0 };
  perf.inFlight = 0;
  perf.waves = 0;
  perf.maxFileConcurrency = 0;
  perf.fileInFlight = 0;
  perf.failPutKey = "";
  perf.failPutFileAt = 0;
  perf.putFileCount = 0;
  perf.onPutKey = undefined;
  perf.onDeleteKey = undefined;
}

function totalOps() {
  return Object.values(perf.ops).reduce((sum, count) => sum + count, 0);
}

function syntheticRun(id: string, distanceKm = 5.02): RunningRecord {
  const ts = "2026-12-28T09:52:00.000Z";
  return {
    id,
    dateTime: ts,
    localDate: "2026-12-28",
    shoeId: null,
    distanceKm,
    durationSec: 2000,
    avgPaceSecPerKm: 398,
    avgPowerW: 0,
    avgCadenceSpm: 168,
    avgHeartRateBpm: 181,
    effortScore: 8,
    effortSource: "apple-watch",
    performanceType: null,
    runLocation: "indoor",
    elevationGainM: null,
    weather: { temperatureC: 0, humidityPct: 39, aqi: 47 },
    notes: "",
    splits: [],
    screenshotKeys: [],
    createdAt: ts,
    updatedAt: ts
  };
}

beforeEach(() => {
  perf.memory.clear();
  perf.files.clear();
  resetPerf();
});

describe("overview effort vs calories and garbled-caption weather recovery", () => {
  it("never confuses calorie counts or tab-bar noise with effort score", () => {
    const text = `
      2026年12月28日 17:52-18:26
      体能训练时间 距离
      33:20 5.02 公里
      动态干卡 总干卡数
      518=FF 575 FF
      平均步频 平均配速
      168步/分 6'38"/公里
      平均心率 181次/分
      耗 能 +
      加
      3 4 i
      JI
      摘要 体能训练 共享
    `;
    const draft = extractRunDraftFromText(text, new Date(2026, 11, 28, 21, 0));
    expect(draft.effortScore).toBeUndefined();
    expect(draft).toMatchObject({
      dateTime: "2026-12-28T17:52",
      distanceKm: "5.02",
      duration: "33:20",
      avgPace: "6:38",
      avgCadenceSpm: "168",
      avgHeartRateBpm: "181"
    });
  });

  it("keeps calorie units out of effort score even when adjacent", () => {
    const draft = extractRunDraftFromText("动态千卡 513千卡 总千卡数 575千卡 耗能 513千卡 575千卡 摘要");
    expect(draft.effortScore).toBeUndefined();
  });

  it("preserves exact valid score inside the Apple Watch effort label range", () => {
    expect(extractRunDraftFromText("耗能 8 困难 摘要").effortScore).toBe("8");
    expect(extractRunDraftFromText("耗能 10 竭尽全力 摘要").effortScore).toBe("10");
    expect(extractRunDraftFromText("耗能 5 适中 摘要").effortScore).toBe("5");
  });

  it("recovers 0° / humidity / AQI when 天气 and 湿度 captions are garbled above 空气质量", () => {
    const text = "CO0° =39% 47\nx5 EE 空气质量\n体能训练详细信息";
    expect(extractRunDraftFromText(text)).toMatchObject({
      temperatureC: "0",
      humidityPct: "39",
      aqi: "47"
    });
  });

  it("does not fabricate weather when line above caption lacks intact ° or % units", () => {
    const text = "12 39 47\n空气质量";
    const draft = extractRunDraftFromText(text);
    expect(draft.temperatureC).toBeUndefined();
    expect(draft.humidityPct).toBeUndefined();
    expect(draft.aqi).toBeUndefined();
  });
});

describe("complementary multi-screenshot split merging and clipping guards", () => {
  const ref = new Date(2026, 11, 28, 21, 0);
  const overview = {
    name: "overview.jpg",
    text: `2026年12月28日 17:52-18:26
      CO0° =39% 47
      x5 EE 空气质量
      体能训练详细信息
      体能训练时间 距离
      33:20 5.02公里
      动态千卡 总千卡数
      513千卡 575千卡
      平均步频 平均配速
      168步/分 6'38"/公里
      平均心率 181次/分
      耗 能 +
      加
      3 4 i`,
    overviewText: "室内跑步\n耗能评分 8"
  };
  const leftSplit = {
    name: "left.png",
    text: `单段
      1.00 公里
      时间 配速 心率 步频
      1 06:56 6'56"/公里 153次/分 16
      2 06:40 6'40"/公里 175次/分 16:
      3 06:44 6'44"/公里 1386次/分 16
      4 06:30 6'30"/公里 193次/分 171
      5 06:16 6'16"/公里 199次/分 171
      6 00:14 8'31"/公里 1983次/分 12`,
    splitText: `单段
      1.00公里
      时间 配速 心率 步频
      1 06:56 6'56'/公里 153次/分 16
      2 06:40 6'40'/公里 175次/分 16
      3 06:44 6'44'"1/公里 186次/分 16!
      4 06:30 6'30'"/1/公里 193次/分 17
      5 06:16 6'16'/公里 199次/分 171
      6 00:14 8'31"/公里 198次/分 12`
  };
  const rightSplit = {
    name: "right.png",
    text: `单段
      1.00 公里
      BE 心率 步频
      1 8'56"/公里 153次/分 166步/分
      2 8'40"/公里 175次/分 169步/分
      3 85'44"/公里 186次/分 169步/分
      4 8'30"/公里 193次/分 171步/分
      5 8'16"/公里 199次/分 171步/分
      6 8'31"/公里 198次/分 129步/分`,
    splitText: `单段
      1.00公里
      iE 心率 $47
      1 53'56"/公里 153次/分 166步/分
      2 5'40"/公里 175次/分 169步/分
      3 53'44" 1 公里 186次/分 169步/分
      4 3'30"/公里 193次/分 171步/分
      5 3'16"/公里 199次/分 171步/分
      6 8'31"/公里 198次/分 129步/分`
  };

  const expectedSplits = [
    { duration: "06:56", distanceKm: "1", pace: "6:56", heartRateBpm: "153", powerW: "", cadenceSpm: "166" },
    { duration: "06:40", distanceKm: "1", pace: "6:40", heartRateBpm: "175", powerW: "", cadenceSpm: "169" },
    { duration: "06:44", distanceKm: "1", pace: "6:44", heartRateBpm: "186", powerW: "", cadenceSpm: "169" },
    { duration: "06:30", distanceKm: "1", pace: "6:30", heartRateBpm: "193", powerW: "", cadenceSpm: "171" },
    { duration: "06:16", distanceKm: "1", pace: "6:16", heartRateBpm: "199", powerW: "", cadenceSpm: "171" },
    { kind: "tail", duration: "00:14", distanceKm: "", pace: "8:31", heartRateBpm: "198", powerW: "", cadenceSpm: "129" }
  ];

  it("merges overview + left + right screens with exact metrics and zero conflicts", () => {
    const batch = buildImportBatch([overview, leftSplit, rightSplit], undefined, ref);
    expect(batch.blocked).toBe(false);
    expect(batch.conflicts).toEqual([]);
    expect(batch.patch).toEqual({
      dateTime: "2026-12-28T17:52",
      runLocation: "indoor",
      distanceKm: "5.02",
      duration: "0:33:20",
      avgPace: "6:38",
      avgCadenceSpm: "168",
      avgHeartRateBpm: "181",
      effortScore: "8",
      activeCaloriesKcal: "513",
      totalCaloriesKcal: "575",
      temperatureC: "0",
      humidityPct: "39",
      aqi: "47"
    });
    expect(batch.splits).toEqual(expectedSplits);
  });

  it("is order-independent and duplicate-safe", () => {
    const swapped = buildImportBatch([rightSplit, overview, leftSplit], undefined, ref);
    const duplicated = buildImportBatch([leftSplit, leftSplit, rightSplit, overview], undefined, ref);
    expect(swapped.conflicts).toEqual([]);
    expect(swapped.splits).toEqual(expectedSplits);
    expect(swapped.patch.runLocation).toBe("indoor");
    expect(duplicated.conflicts).toEqual([]);
    expect(duplicated.splits).toEqual(expectedSplits);
  });

  it("merges partial screens without fabricating missing rows or metrics", () => {
    const top = {
      name: "top.png",
      text: `单段 1.00公里\n时间 配速 心率 步频\n1 06:56 6'56"/公里 153次/分 166步/分\n2 06:40 6'40"/公里 175次/分 169步/分`
    };
    const bottom = {
      name: "bottom.png",
      text: `单段 1.00公里\n时间 配速 心率 步频\n4 06:30 6'30"/公里 193次/分 171步/分\n5 06:16 6'16"/公里 199次/分 171步/分`
    };
    const batch = buildImportBatch([top, bottom], "5.00", ref);
    expect(batch.splits).toHaveLength(5);
    expect(batch.splits[2]).toEqual({ distanceKm: "1", pace: "", heartRateBpm: "", powerW: "", cadenceSpm: "" });
    expect(batch.notes.some((n) => n.includes("第 3 段"))).toBe(true);
  });

  it("round-trips calories, effort, explicit split durations, and readable tail metrics across save, reload, and re-edit", async () => {
    const initialDraft = newRunDraft();
    initialDraft.id = "e2e-tail-run";
    const merged = applyImportToDraft(initialDraft, [overview, leftSplit, rightSplit], {
      editingRun: null,
      editedDate: false,
      locationLocked: false,
      manualFields: new Set(),
      referenceDate: ref
    });
    expect(merged.conflicts).toEqual([]);
    expect(merged.draft.activeCaloriesKcal).toBe("513");
    expect(merged.draft.totalCaloriesKcal).toBe("575");
    expect(merged.draft.effortScore).toBe("8");
    expect(merged.draft.splits[5]).toMatchObject({
      kind: "tail",
      distanceKm: "",
      duration: "00:14",
      pace: "8:31",
      heartRateBpm: "198",
      powerW: "",
      cadenceSpm: "129"
    });

    const payload = buildRunPayloadFromDraft(merged.draft, {
      editingRun: null,
      locationLocked: false
    });
    const postRes = await runsEndpoint(new Request("https://audit.invalid/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
      body: JSON.stringify(payload)
    }));
    expect(postRes.status).toBe(201);

    const getRes = await runById(new Request("https://audit.invalid/api/runs/e2e-tail-run"), {
      params: { id: "e2e-tail-run" }
    });
    expect(getRes.status).toBe(200);
    const loadedRun = (await getRes.json()).run as RunningRecord;
    expect(loadedRun.activeCaloriesKcal).toBe(513);
    expect(loadedRun.totalCaloriesKcal).toBe(575);
    expect(loadedRun.effortScore).toBe(8);
    expect(loadedRun.splits.slice(0, 5).map((s) => s.durationSec)).toEqual([416, 400, 404, 390, 376]);
    expect(loadedRun.splits[5]).toEqual({
      index: 6,
      kind: "tail",
      durationSec: 14,
      distanceKm: 0,
      paceSecPerKm: 511,
      heartRateBpm: 198,
      powerW: 0,
      cadenceSpm: 129
    });

    // Re-open in draft, verify all values survive, edit a non-1km split duration/pace separately & tweak tail cadence
    const reopened = draftFromRun(loadedRun);
    expect(reopened.activeCaloriesKcal).toBe("513");
    expect(reopened.totalCaloriesKcal).toBe("575");
    expect(reopened.effortScore).toBe("8");
    expect(reopened.splits[5]).toEqual({
      kind: "tail",
      duration: "0:14",
      distanceKm: "",
      pace: "8:31",
      heartRateBpm: "198",
      powerW: "",
      cadenceSpm: "129"
    });

    reopened.notes = "重开复核";
    reopened.splits[0] = { ...reopened.splits[0], distanceKm: "1.5", duration: "9:30", pace: "6:20" };
    reopened.splits[5] = { ...reopened.splits[5], cadenceSpm: "130" };
    const editedPayload = buildRunPayloadFromDraft(reopened, {
      editingRun: loadedRun,
      locationLocked: true
    });
    const putRes = await runById(new Request("https://audit.invalid/api/runs/e2e-tail-run", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
      body: JSON.stringify(editedPayload)
    }), { params: { id: "e2e-tail-run" } });
    expect(putRes.status).toBe(200);

    const reloadedRes = await runById(new Request("https://audit.invalid/api/runs/e2e-tail-run"), {
      params: { id: "e2e-tail-run" }
    });
    const reloaded = (await reloadedRes.json()).run as RunningRecord;
    expect(reloaded.splits[0]).toMatchObject({ distanceKm: 1.5, durationSec: 570, paceSecPerKm: 380 });
    expect(reloaded.splits[5]).toMatchObject({
      kind: "tail",
      distanceKm: 0,
      durationSec: 14,
      paceSecPerKm: 511,
      heartRateBpm: 198,
      powerW: 0,
      cadenceSpm: 130
    });
    expect(reloaded.activeCaloriesKcal).toBe(513);
    expect(reloaded.totalCaloriesKcal).toBe(575);
    expect(reloaded.effortScore).toBe(8);
  });

  it("keeps legacy time-only tail splits compatible across reload and re-save", async () => {
    const legacy = {
      ...syntheticRun("legacy-tail"),
      splits: [{ index: 1, kind: "tail" as const, durationSec: 9, distanceKm: 0, paceSecPerKm: 0, heartRateBpm: 0, powerW: 0, cadenceSpm: 0 }]
    };
    const draft = draftFromRun(legacy);
    expect(draft.splits[0]).toEqual({
      kind: "tail",
      duration: "0:09",
      distanceKm: "",
      pace: "",
      heartRateBpm: "",
      powerW: "",
      cadenceSpm: ""
    });
    const payload = buildRunPayloadFromDraft(draft, { editingRun: legacy, locationLocked: true });
    expect(payload.splits[0]).toEqual({
      index: 1,
      kind: "tail",
      durationSec: 9,
      distanceKm: 0,
      paceSecPerKm: 0,
      heartRateBpm: 0,
      powerW: 0,
      cadenceSpm: 0
    });
  });

  it("preserves hidden calories and standard split durations when editing only visible fields", async () => {
    const stored: RunningRecord = {
      ...syntheticRun("hidden-data-run"),
      activeCaloriesKcal: 513,
      totalCaloriesKcal: 575,
      splits: [
        { index: 1, durationSec: 416, distanceKm: 1, paceSecPerKm: 416, heartRateBpm: 153, powerW: 0, cadenceSpm: 166 },
        { index: 2, durationSec: 400, distanceKm: 1, paceSecPerKm: 400, heartRateBpm: 175, powerW: 0, cadenceSpm: 169 },
        { index: 3, kind: "tail", durationSec: 14, distanceKm: 0, paceSecPerKm: 511, heartRateBpm: 198, powerW: 0, cadenceSpm: 129 }
      ]
    };
    await saveRun("runner", stored);

    const draft = draftFromRun(stored);
    // Simulate user changing ONLY a visible field (notes) without touching hidden kcal / split duration inputs.
    draft.notes = "仅修改备注";
    const editedPayload = buildRunPayloadFromDraft(draft, { editingRun: stored, locationLocked: true });
    const putRes = await runById(new Request("https://audit.invalid/api/runs/hidden-data-run", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
      body: JSON.stringify(editedPayload)
    }), { params: { id: "hidden-data-run" } });
    expect(putRes.status).toBe(200);
    const saved = (await putRes.json()).run as RunningRecord;
    expect(saved.notes).toBe("仅修改备注");
    expect(saved.activeCaloriesKcal).toBe(513);
    expect(saved.totalCaloriesKcal).toBe(575);
    expect(saved.splits[0].durationSec).toBe(416);
    expect(saved.splits[1].durationSec).toBe(400);
    expect(saved.splits[2]).toEqual({
      index: 3,
      kind: "tail",
      durationSec: 14,
      distanceKm: 0,
      paceSecPerKm: 511,
      heartRateBpm: 198,
      powerW: 0,
      cadenceSpm: 129
    });
  });

  it("keeps indoor classification when split pages lack a title and respects manual overrides", () => {
    const splitsFirst = applyImportToDraft(newRunDraft(), [leftSplit, rightSplit, overview], {
      editingRun: null, editedDate: false, locationLocked: false, manualFields: new Set(), referenceDate: ref
    });
    expect(splitsFirst.draft.runLocation).toBe("indoor");

    const recheckSplitsOnly = applyImportToDraft(splitsFirst.draft, [leftSplit, rightSplit], {
      editingRun: null, editedDate: true, locationLocked: false, manualFields: new Set(), referenceDate: ref
    });
    expect(recheckSplitsOnly.draft.runLocation).toBe("indoor");

    const manualOutdoor = { ...newRunDraft(), runLocation: "outdoor" };
    const keepOutdoor = applyImportToDraft(manualOutdoor, [overview, leftSplit, rightSplit], {
      editingRun: null, editedDate: false, locationLocked: true, manualFields: new Set(["runLocation"]), referenceDate: ref
    });
    expect(keepOutdoor.draft.runLocation).toBe("outdoor");

    const manualEmpty = { ...newRunDraft(), runLocation: "" };
    const keepEmpty = applyImportToDraft(manualEmpty, [overview, leftSplit, rightSplit], {
      editingRun: null, editedDate: false, locationLocked: true, manualFields: new Set(["runLocation"]), referenceDate: ref
    });
    expect(keepEmpty.draft.runLocation).toBe("");
  });

  it("flags real conflicts between intact unclipped screens instead of silently picking one", () => {
    const altLeft = {
      name: "alt.png",
      text: `单段 1.00公里\n时间 配速 心率\n3 06:44 6'44"/公里 188次/分`
    };
    const batch = buildImportBatch([overview, leftSplit, rightSplit, altLeft], undefined, ref);
    expect(batch.conflicts).toContainEqual({
      path: "3:heartRateBpm",
      label: "第 3 段心率",
      choices: [
        { value: "186", source: "left.png（增强识别）、right.png、right.png（增强识别）" },
        { value: "188", source: "alt.png" }
      ]
    });
    expect(batch.splits[2].heartRateBpm).toBe("");
  });

  it("prevents left-clipped-only screens from filling corrupted pace digits", () => {
    const batch = buildImportBatch([rightSplit], "5.02", ref);
    expect(batch.splits.slice(0, 5).every((s) => s.pace === "")).toBe(true);
    expect(batch.splits.slice(0, 5).map((s) => s.cadenceSpm)).toEqual(["166", "169", "169", "171", "171"]);
  });

  it("prevents a unitless right-clipped cadence from leaking into powerW", () => {
    const evidence = extractIndexedSplitEvidence(`单段 1.00公里\n心率 功率 步频\n4 193次/分 171`);
    expect(evidence[0]?.patch.powerW).toBeUndefined();
    expect(evidence[0]?.patch.cadenceSpm).toBeUndefined();
  });

  it("rejects an implausible full-km extra row on 5.02 km", () => {
    const bogusTail = {
      name: "bogus.png",
      text: `单段 1.00公里\n时间 配速 心率\n1 06:56 6'56"/公里 153次/分\n6 06:10 6'10"/公里 198次/分`
    };
    const batch = buildImportBatch([bogusTail], "5.02", ref);
    expect(batch.splits).toHaveLength(5);
    expect(batch.notes.some((n) => n.includes("尾段时间与总距离不符"))).toBe(true);
  });
});

describe("save path efficiency and integrity", () => {
  it("reduces steady-state saveRun and PUT /api/runs/:id ops and sequential waves (pure in-memory mock)", async () => {
    await saveRun("runner", syntheticRun("seed-run"));

    const trials = 5;
    const avg = (arr: number[]) => Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1));

    const saveTimes: number[] = [];
    let saveOpsSample = { ...perf.ops };
    let saveWavesSample = 0;
    for (let i = 1; i <= trials; i += 1) {
      resetPerf();
      const t0 = performance.now();
      await saveRun("runner", syntheticRun(`new-run-${i}`));
      saveTimes.push(performance.now() - t0);
      if (i === 1) {
        saveOpsSample = { ...perf.ops };
        saveWavesSample = perf.waves;
      }
      expect(totalOps()).toBeLessThanOrEqual(10);
      expect(perf.waves).toBeLessThanOrEqual(8);
    }

    const editTimes: number[] = [];
    let editOpsSample = { ...perf.ops };
    let editWavesSample = 0;
    for (let i = 1; i <= trials; i += 1) {
      resetPerf();
      const t0 = performance.now();
      const putResponse = await runById(
        new Request("https://audit.invalid/api/runs/new-run-1", {
          method: "PUT",
          headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
          body: JSON.stringify({ ...syntheticRun("new-run-1", 5.02 + i * 0.01) })
        }),
        { params: { id: "new-run-1" } }
      );
      editTimes.push(performance.now() - t0);
      expect(putResponse.status).toBe(200);
      expect((await putResponse.json()).run.distanceKm).toBeCloseTo(5.02 + i * 0.01, 5);
      if (i === 1) {
        editOpsSample = { ...perf.ops };
        editWavesSample = perf.waves;
      }
      expect(totalOps()).toBeLessThanOrEqual(10);
      expect(perf.waves).toBeLessThanOrEqual(8);
    }

    const fullTimes: number[] = [];
    let fullOpsSample = { ...perf.ops };
    let fullWavesSample = 0;
    for (let i = 1; i <= trials; i += 1) {
      resetPerf();
      const t0 = performance.now();
      const form = new FormData();
      form.set("runId", `combo-run-${i}`);
      form.append("screenshots", new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
      form.append("screenshots", new File([new Uint8Array([4, 5, 6])], "b.png", { type: "image/png" }));
      form.append("screenshots", new File([new Uint8Array([7, 8, 9])], "c.jpg", { type: "image/jpeg" }));
      const up = await uploads(new Request("https://audit.invalid/api/uploads", {
        method: "POST",
        headers: { Origin: "https://audit.invalid" },
        body: form
      }));
      expect(up.status).toBe(201);
      const { keys } = await up.json() as { keys: string[] };
      await saveRun("runner", { ...syntheticRun(`combo-run-${i}`), screenshotKeys: keys });
      fullTimes.push(performance.now() - t0);
      if (i === 1) {
        fullOpsSample = { ...perf.ops };
        fullWavesSample = perf.waves;
      }
    }

    expect((await listRuns("runner")).find((r) => r.id === "new-run-1")?.distanceKm).toBeCloseTo(5.07, 5);
    console.info("[in-memory-save-benchmark]", JSON.stringify({
      simDelayPerOpMs: 5,
      trials,
      saveRun: { avgMs: avg(saveTimes), totalOps: Object.values(saveOpsSample).reduce((a, b) => a + b, 0), waves: saveWavesSample, ops: saveOpsSample },
      editRunPut: { avgMs: avg(editTimes), totalOps: Object.values(editOpsSample).reduce((a, b) => a + b, 0), waves: editWavesSample, ops: editOpsSample },
      upload3AndSave: { avgMs: avg(fullTimes), totalOps: Object.values(fullOpsSample).reduce((a, b) => a + b, 0), waves: fullWavesSample, ops: fullOpsSample }
    }));
  });

  it("uploads multiple screenshots in parallel and validates MIME types before writing any file", async () => {
    const validForm = new FormData();
    validForm.set("runId", "run-upload-1");
    validForm.append("screenshots", new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
    validForm.append("screenshots", new File([new Uint8Array([4, 5, 6])], "b.png", { type: "image/png" }));
    validForm.append("screenshots", new File([new Uint8Array([7, 8, 9])], "c.jpg", { type: "image/jpeg" }));

    const ok = await uploads(new Request("https://audit.invalid/api/uploads", {
      method: "POST",
      headers: { Origin: "https://audit.invalid" },
      body: validForm
    }));
    expect(ok.status).toBe(201);
    expect((await ok.json()).keys).toHaveLength(3);
    expect(perf.maxFileConcurrency).toBe(3);
    expect(perf.waves).toBe(1);

    resetPerf();
    const mixedForm = new FormData();
    mixedForm.set("runId", "run-upload-2");
    mixedForm.append("screenshots", new File([new Uint8Array([1])], "ok.png", { type: "image/png" }));
    mixedForm.append("screenshots", new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" }));

    const bad = await uploads(new Request("https://audit.invalid/api/uploads", {
      method: "POST",
      headers: { Origin: "https://audit.invalid" },
      body: mixedForm
    }));
    expect(bad.status).toBe(400);
    expect(perf.ops.putFile).toBe(0);
  });

  it("writes the reconciled index before marking consistent-v2 on first repair", async () => {
    const idxKey = runsIndexKey("runner");
    const markerKey = `${idxKey}.consistent-v2`;
    perf.memory.set(idxKey, "[]");
    perf.memory.set(runKey("runner", "stale-real-run"), JSON.stringify(syntheticRun("stale-real-run")));
    perf.failPutKey = idxKey;

    await expect(listRuns("runner")).rejects.toThrow("injected putText failure");
    expect(perf.memory.has(markerKey)).toBe(false);

    const recovered = await listRuns("runner");
    expect(recovered.map((r) => r.id)).toEqual(["stale-real-run"]);
    expect(perf.memory.get(markerKey)).toBe("2");
  });

  it("writes the updated index before marking consistent-v2 during applyRecordMutation", async () => {
    const idxKey = runsIndexKey("runner");
    const markerKey = `${idxKey}.consistent-v2`;
    const run = syntheticRun("ordered-run");
    // Seed a durable pending intent with no consistency marker so currentRecords
    // invokes applyRecordMutation(..., alreadyConsistent = false) directly.
    perf.memory.set(idxKey, "[]");
    perf.memory.set(`${idxKey}.pending`, JSON.stringify({
      records: [run],
      puts: [{ key: runKey("runner", run.id), value: run }],
      deletes: []
    }));
    perf.failPutKey = idxKey;

    await expect(listRuns("runner")).rejects.toThrow("injected putText failure");
    expect(perf.memory.has(markerKey)).toBe(false);

    const recovered = await listRuns("runner");
    expect(recovered.map((r) => r.id)).toEqual(["ordered-run"]);
    expect(perf.memory.get(markerKey)).toBe("2");
  });

  it("always checks lock ownership before deleting the lock even for short tasks", async () => {
    const idxKey = runsIndexKey("runner");
    const lockKey = `${idxKey}.lock`;
    const otherOwnerLock = JSON.stringify({ owner: "other-instance", acquiredAt: Date.now() });
    perf.onDeleteKey = (key) => {
      if (key === `${idxKey}.pending`) {
        // Simulate a concurrent instance having taken over the lock before finally runs.
        perf.memory.set(lockKey, otherOwnerLock);
        perf.onDeleteKey = undefined;
      }
    };

    await saveRun("runner", syntheticRun("short-lock-run"));
    expect(perf.memory.get(lockKey)).toBe(otherOwnerLock);
  });

  it("rolls back partial multi-file uploads and avoids duplicate visible records on retry", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const makeForm = (runId: string) => {
        const form = new FormData();
        form.set("runId", runId);
        form.append("screenshots", new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
        form.append("screenshots", new File([new Uint8Array([4, 5, 6])], "b.png", { type: "image/png" }));
        form.append("screenshots", new File([new Uint8Array([7, 8, 9])], "c.jpg", { type: "image/jpeg" }));
        return form;
      };

      // Case A: file #2 fails during upload -> roll back succeeded files, save nothing, retry succeeds cleanly.
      perf.failPutFileAt = 2;
      const failedUpload = await uploads(new Request("https://audit.invalid/api/uploads", {
        method: "POST",
        headers: { Origin: "https://audit.invalid" },
        body: makeForm("retry-run-1")
      }));
      expect(failedUpload.status).toBe(500);
      expect(perf.files.size).toBe(0);
      expect(await listRuns("runner")).toEqual([]);

      resetPerf();
      const okUpload = await uploads(new Request("https://audit.invalid/api/uploads", {
        method: "POST",
        headers: { Origin: "https://audit.invalid" },
        body: makeForm("retry-run-1")
      }));
      expect(okUpload.status).toBe(201);
      const { keys } = await okUpload.json() as { keys: string[] };
      expect(keys).toHaveLength(3);
      expect(perf.files.size).toBe(3);

      // Case B: POST /api/runs fails mid-write, then retries with the SAME runId and keys -> exactly 1 visible run.
      perf.failPutKey = runsIndexKey("runner");
      const firstPost = await runsEndpoint(new Request("https://audit.invalid/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
        body: JSON.stringify({ ...syntheticRun("retry-run-1"), screenshotKeys: keys })
      }));
      expect(firstPost.status).toBe(500);

      const retryPost = await runsEndpoint(new Request("https://audit.invalid/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://audit.invalid" },
        body: JSON.stringify({ ...syntheticRun("retry-run-1"), screenshotKeys: keys })
      }));
      expect(retryPost.status).toBe(201);
      const visible = await listRuns("runner");
      expect(visible).toHaveLength(1);
      expect(visible[0].id).toBe("retry-run-1");
      expect(visible[0].screenshotKeys).toEqual(keys);
      expect(perf.files.size).toBe(3);
    } finally {
      errorLog.mockRestore();
    }
  });
});
