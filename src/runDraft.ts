import { applyRunLocationEvidence } from "@shared/runLocation";
import { resolveRunTime, runInputMinute } from "@shared/runDates";
import type { RunningRecord, RunSplit } from "@shared/types";
import type { SplitDraft } from "./ocr";
import { buildImportBatch, type ImportBatch, type ImportConflict, type ImportPage } from "./ocrBatch";

export type RunDraft = {
  id: string;
  dateTime: string;
  shoeId: string;
  runLocation: string;
  distanceKm: string;
  duration: string;
  avgPace: string;
  avgPowerW: string;
  avgCadenceSpm: string;
  avgHeartRateBpm: string;
  effortScore: string;
  activeCaloriesKcal: string;
  totalCaloriesKcal: string;
  performanceType: "" | "race" | "time-trial";
  elevationGainM: string;
  temperatureC: string;
  humidityPct: string;
  aqi: string;
  notes: string;
  splits: SplitDraft[];
  screenshotKeys: string[];
};

export const emptySplit: SplitDraft = {
  duration: "",
  distanceKm: "1",
  pace: "",
  heartRateBpm: "",
  powerW: "",
  cadenceSpm: ""
};

export const emptyTailSplit: SplitDraft = {
  kind: "tail",
  duration: "",
  distanceKm: "",
  pace: "",
  heartRateBpm: "",
  powerW: "",
  cadenceSpm: ""
};

export function createLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function localDateTime(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export function parseNumber(value: string, fallback = 0): number {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const numberValue = Number(trimmed);
  return Number.isFinite(numberValue) ? numberValue : fallback;
}

export function parseDuration(value: string): number {
  const parts = value
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) {
    return Number(value) * 60;
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return parts[0] * 60;
}

export function parsePace(value: string): number {
  const parts = value
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (parts.length === 2 && parts.every((part) => Number.isFinite(part))) {
    return parts[0] * 60 + parts[1];
  }
  return parseNumber(value, 0);
}

export function normalizeClockInput(value: string): string {
  const compact = value.trim().replace(/\s/g, "");
  if (!compact || compact.includes(":") || !/^\d+$/.test(compact) || compact.length <= 2) {
    return value.trim();
  }
  if (compact.length <= 4) {
    return `${compact.slice(0, -2)}:${compact.slice(-2)}`;
  }
  if (compact.length <= 6) {
    return `${compact.slice(0, -4)}:${compact.slice(-4, -2)}:${compact.slice(-2)}`;
  }
  return value.trim();
}

export function formatPace(seconds: number): string {
  if (!Number.isFinite(seconds)) return "-";
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const rest = (rounded % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${rest}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "-";
  const roundedSeconds = Math.round(seconds);
  const hours = Math.floor(roundedSeconds / 3600);
  const minutes = Math.floor((roundedSeconds % 3600) / 60);
  const rest = roundedSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function newRunDraft(): RunDraft {
  return {
    id: createLocalId(),
    dateTime: localDateTime(),
    shoeId: "",
    runLocation: "",
    distanceKm: "",
    duration: "",
    avgPace: "",
    avgPowerW: "",
    avgCadenceSpm: "",
    avgHeartRateBpm: "",
    effortScore: "",
    activeCaloriesKcal: "",
    totalCaloriesKcal: "",
    performanceType: "",
    elevationGainM: "",
    temperatureC: "",
    humidityPct: "",
    aqi: "",
    notes: "",
    splits: [],
    screenshotKeys: []
  };
}

export function draftFromRun(run: RunningRecord): RunDraft {
  return {
    id: run.id,
    dateTime: runInputMinute(run.dateTime),
    shoeId: run.shoeId ?? "",
    runLocation: run.runLocation ?? "",
    distanceKm: String(run.distanceKm),
    duration: formatDuration(run.durationSec),
    avgPace: formatPace(run.avgPaceSecPerKm),
    avgPowerW: run.avgPowerW > 0 ? String(run.avgPowerW) : "",
    avgCadenceSpm: String(run.avgCadenceSpm),
    avgHeartRateBpm: String(run.avgHeartRateBpm),
    effortScore: run.effortScore === null || run.effortScore === undefined ? "" : String(run.effortScore),
    activeCaloriesKcal: run.activeCaloriesKcal === null || run.activeCaloriesKcal === undefined ? "" : String(run.activeCaloriesKcal),
    totalCaloriesKcal: run.totalCaloriesKcal === null || run.totalCaloriesKcal === undefined ? "" : String(run.totalCaloriesKcal),
    performanceType: run.performanceType ?? "",
    elevationGainM: run.elevationGainM === null || run.elevationGainM === undefined ? "" : String(run.elevationGainM),
    temperatureC: run.weather.temperatureC === null ? "" : String(run.weather.temperatureC),
    humidityPct: run.weather.humidityPct === null ? "" : String(run.weather.humidityPct),
    aqi: run.weather.aqi === null ? "" : String(run.weather.aqi),
    notes: run.notes ?? "",
    splits: run.splits.map((split) => split.kind === "tail"
      ? {
          kind: "tail",
          duration: formatDuration(split.durationSec ?? 0),
          distanceKm: "",
          pace: split.paceSecPerKm > 0 ? formatPace(split.paceSecPerKm) : "",
          heartRateBpm: split.heartRateBpm > 0 ? String(split.heartRateBpm) : "",
          powerW: split.powerW > 0 ? String(split.powerW) : "",
          cadenceSpm: split.cadenceSpm > 0 ? String(split.cadenceSpm) : ""
        }
      : {
          ...(split.durationSec !== undefined && split.durationSec > 0 ? { duration: formatDuration(split.durationSec) } : { duration: "" }),
          distanceKm: String(split.distanceKm),
          pace: formatPace(split.paceSecPerKm),
          heartRateBpm: String(split.heartRateBpm),
          powerW: split.powerW > 0 ? String(split.powerW) : "",
          cadenceSpm: String(split.cadenceSpm)
        }),
    screenshotKeys: run.screenshotKeys
  };
}

function optionalBounded(raw: string, label: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label}需在 ${min} 至 ${max} 之间，或留空。`);
  }
  return value;
}

export function validateRunDraftForSave(
  draft: RunDraft
): { distanceKm: number; durationSec: number; activeCaloriesKcal: number | null; totalCaloriesKcal: number | null; section?: "performance" | "environment" } {
  const durationSec = parseDuration(draft.duration);
  const distanceKm = parseNumber(draft.distanceKm);
  if (!Number.isFinite(distanceKm) || distanceKm < 0.01 || !Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error("请填写大于 0 的距离和总用时。");
  }
  if (!Number.isFinite(Number(draft.avgHeartRateBpm)) || Number(draft.avgHeartRateBpm) < 1 ||
      !Number.isFinite(Number(draft.avgCadenceSpm)) || Number(draft.avgCadenceSpm) < 1) {
    throw Object.assign(new Error("请在跑步表现中填写平均心率和平均步频（均需大于 0）。"), { section: "performance" as const });
  }
  if (draft.effortScore.trim()) {
    const score = Number(draft.effortScore);
    if (!Number.isInteger(score) || score < 1 || score > 10) {
      throw Object.assign(new Error("耗能评分需为 1–10 的整数，或留空。"), { section: "performance" as const });
    }
  }
  let activeCaloriesKcal: number | null;
  let totalCaloriesKcal: number | null;
  try {
    activeCaloriesKcal = optionalBounded(draft.activeCaloriesKcal, "动态千卡", 0, 20000);
    totalCaloriesKcal = optionalBounded(draft.totalCaloriesKcal, "总千卡", 0, 20000);
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error("千卡数值无效。"), { section: "performance" as const });
  }
  if (draft.elevationGainM.trim()) {
    const elevation = Number(draft.elevationGainM);
    if (!Number.isFinite(elevation) || elevation < 0) {
      throw Object.assign(new Error("累计爬升需为大于或等于 0 的数字，或留空。"), { section: "performance" as const });
    }
  }
  if (draft.temperatureC.trim()) {
    const temp = Number(draft.temperatureC);
    if (!Number.isFinite(temp) || temp < -80 || temp > 65) {
      throw Object.assign(new Error("气温需在 -80℃ 至 65℃ 之间，或留空。"), { section: "environment" as const });
    }
  }
  if (draft.humidityPct.trim()) {
    const humidity = Number(draft.humidityPct);
    if (!Number.isFinite(humidity) || humidity < 0 || humidity > 100) {
      throw Object.assign(new Error("湿度需在 0% 至 100% 之间，或留空。"), { section: "environment" as const });
    }
  }
  if (draft.aqi.trim()) {
    const aqi = Number(draft.aqi);
    if (!Number.isFinite(aqi) || aqi < 0 || aqi > 1000) {
      throw Object.assign(new Error("AQI 需在 0 至 1000 之间，或留空。"), { section: "environment" as const });
    }
  }
  return { distanceKm, durationSec, activeCaloriesKcal, totalCaloriesKcal };
}

export function buildSplitsFromDraft(draftSplits: SplitDraft[]): RunSplit[] {
  return draftSplits.map((split, index) => {
    if (split.kind === "tail") {
      const tailDuration = parseDuration(split.duration ?? "");
      if (!(tailDuration > 0)) {
        throw new Error(`请补齐第 ${index + 1} 段尾段的有效时间，或删除后再保存。`);
      }
      const paceRaw = split.pace.trim();
      const paceSecPerKm = paceRaw ? parsePace(paceRaw) : 0;
      if (paceRaw && (!Number.isFinite(paceSecPerKm) || paceSecPerKm < 60 || paceSecPerKm > 3600)) {
        throw new Error(`第 ${index + 1} 段尾段配速需在 1:00 至 60:00 之间，或留空。`);
      }
      const heartRateBpm = optionalBounded(split.heartRateBpm, `第 ${index + 1} 段尾段心率`, 30, 250) ?? 0;
      const powerW = optionalBounded(split.powerW, `第 ${index + 1} 段尾段功率`, 0, 2000) ?? 0;
      const cadenceSpm = optionalBounded(split.cadenceSpm, `第 ${index + 1} 段尾段步频`, 30, 300) ?? 0;
      return {
        index: index + 1,
        kind: "tail",
        durationSec: tailDuration,
        // Incomplete tail segment preserves < 1 km semantics without inventing distance.
        distanceKm: 0,
        paceSecPerKm,
        heartRateBpm,
        powerW,
        cadenceSpm
      };
    }

    const splitDist = parseNumber(split.distanceKm, Number.NaN);
    const splitHr = parseNumber(split.heartRateBpm, Number.NaN);
    const splitCadence = parseNumber(split.cadenceSpm, Number.NaN);
    const splitPower = split.powerW.trim() ? parseNumber(split.powerW, Number.NaN) : 0;
    const durationRaw = (split.duration ?? "").trim();
    const durationSec = durationRaw ? parseDuration(durationRaw) : undefined;
    if (!Number.isFinite(splitDist) || splitDist < 0.01) {
      throw new Error(`请填写第 ${index + 1} 段的有效距离（≥ 0.01 km）。`);
    }
    if (durationRaw && (!Number.isFinite(durationSec) || (durationSec ?? 0) <= 0)) {
      throw new Error(`第 ${index + 1} 段时长需为大于 0 的时间，或留空。`);
    }
    if (!split.pace || !(parsePace(split.pace) > 0)) {
      throw new Error(`请补齐第 ${index + 1} 段的有效配速。`);
    }
    if (!Number.isFinite(splitHr) || splitHr < 1 || !Number.isFinite(splitCadence) || splitCadence < 1) {
      throw new Error(`请补齐第 ${index + 1} 段的心率和步频（均需大于 0）。`);
    }
    if (!Number.isFinite(splitPower) || splitPower < 0) {
      throw new Error(`第 ${index + 1} 段的功率需为大于或等于 0 的数字，或留空。`);
    }
    return {
      index: index + 1,
      ...(durationSec !== undefined ? { durationSec } : {}),
      distanceKm: splitDist,
      paceSecPerKm: parsePace(split.pace),
      heartRateBpm: splitHr,
      powerW: splitPower,
      cadenceSpm: splitCadence
    };
  });
}

export function buildRunPayloadFromDraft(
  draft: RunDraft,
  options: {
    editingRun: RunningRecord | null;
    locationLocked: boolean;
    uploadedKeys?: string[];
    nowIso?: string;
  }
): RunningRecord {
  const { distanceKm, durationSec, activeCaloriesKcal, totalCaloriesKcal } = validateRunDraftForSave(draft);
  const { dateTime, localDate } = resolveRunTime(draft.dateTime, options.editingRun);
  const splits = buildSplitsFromDraft(draft.splits);
  const nowIso = options.nowIso ?? new Date().toISOString();
  return {
    id: draft.id,
    dateTime,
    localDate,
    shoeId: draft.shoeId || null,
    distanceKm,
    durationSec,
    avgPaceSecPerKm: draft.avgPace ? parsePace(draft.avgPace) : durationSec / distanceKm,
    avgPowerW: parseNumber(draft.avgPowerW),
    avgCadenceSpm: parseNumber(draft.avgCadenceSpm),
    avgHeartRateBpm: parseNumber(draft.avgHeartRateBpm),
    effortScore: draft.effortScore ? parseNumber(draft.effortScore) : null,
    effortSource: draft.effortScore ? (options.editingRun?.effortSource ?? "apple-watch") : null,
    activeCaloriesKcal,
    totalCaloriesKcal,
    performanceType: draft.performanceType || null,
    ...(draft.runLocation === "indoor" || draft.runLocation === "outdoor"
      ? { runLocation: draft.runLocation }
      : options.locationLocked
        ? { runLocation: null }
        : {}),
    elevationGainM: draft.elevationGainM ? parseNumber(draft.elevationGainM) : null,
    weather: {
      temperatureC: draft.temperatureC ? parseNumber(draft.temperatureC) : null,
      humidityPct: draft.humidityPct ? parseNumber(draft.humidityPct) : null,
      aqi: draft.aqi ? parseNumber(draft.aqi) : null
    },
    notes: draft.notes,
    splits,
    screenshotKeys: [...draft.screenshotKeys, ...(options.uploadedKeys ?? [])],
    createdAt: options.editingRun?.createdAt ?? nowIso,
    updatedAt: nowIso
  };
}

export function applyImportToDraft(
  current: RunDraft,
  pages: ImportPage[],
  options: {
    editingRun: RunningRecord | null;
    editedDate: boolean;
    locationLocked: boolean;
    manualFields: Set<string>;
    referenceDate?: Date;
  }
): {
  draft: RunDraft;
  report: ImportBatch;
  conflicts: ImportConflict[];
  hasDateTime: boolean;
  openEnvironment: boolean;
} {
  const result = buildImportBatch(pages, current.distanceKm, options.referenceDate);
  const issues = result.conflicts
    .filter((item) => !(options.locationLocked && item.path === "runLocation"))
    .map((item) => ({ ...item, choices: [...item.choices] }));
  const out: RunDraft = { ...current, splits: current.splits.map((split) => ({ ...split })) };
  const labels: Record<string, string> = {
    dateTime: "开始时间",
    distanceKm: "距离",
    duration: "用时",
    avgPace: "平均配速",
    runLocation: "跑步类型",
    avgPowerW: "平均功率",
    avgCadenceSpm: "平均步频",
    avgHeartRateBpm: "平均心率",
    elevationGainM: "爬升",
    effortScore: "耗能评分",
    activeCaloriesKcal: "动态千卡",
    totalCaloriesKcal: "总千卡",
    temperatureC: "气温",
    humidityPct: "湿度",
    aqi: "空气质量",
    pace: "配速",
    heartRateBpm: "心率",
    powerW: "功率",
    cadenceSpm: "步频"
  };

  const assign = (path: string, old: string, incoming: string) => {
    if (options.manualFields.has(path) && old) {
      const conflictIndex = issues.findIndex((item) => item.path === path);
      if (conflictIndex >= 0) issues.splice(conflictIndex, 1);
      return old;
    }
    if (!incoming) return old;
    const same = old === incoming
      || (/^\d+:\d\d(?::\d\d)?$/.test(old) && old.replace(/^0+(?=\d)/, "") === incoming.replace(/^0+(?=\d)/, ""))
      || (/^-?\d+(\.\d+)?$/.test(old) && Number(old) === Number(incoming));
    if (!old || same) return incoming;
    const [first, field] = path.split(":");
    if (!issues.some((item) => item.path === path)) {
      issues.push({
        path,
        label: field ? `第 ${first} 段 · ${labels[field] ?? field}` : (labels[path] ?? path),
        choices: [{ value: old, source: "当前表单" }, { value: incoming, source: "此次截图" }]
      });
    }
    return old;
  };

  let hasDateTime = false;
  if (!result.blocked) {
    for (const [key, value] of Object.entries(result.patch)) {
      if (key === "runLocation") {
        if (!options.locationLocked && out.runLocation && value && out.runLocation !== value) {
          assign(key, out.runLocation, value);
        } else {
          out.runLocation = applyRunLocationEvidence(out.runLocation, value, options.locationLocked);
        }
        continue;
      }
      const fieldKey = key as Exclude<keyof typeof result.patch, "runLocation">;
      out[fieldKey] = assign(
        key,
        fieldKey === "dateTime" && !options.editingRun && !options.editedDate ? "" : out[fieldKey],
        value ?? ""
      );
    }
    hasDateTime = Boolean(result.patch.dateTime);
    if (result.splits.length && issues.some((item) => item.path === "dateTime" || item.path === "distanceKm")) {
      result.notes.push("距离或开始时间与表单不同，暂不合并分段。请核对记录后按“重新核对”再合并。");
    } else if (result.splits.length) {
      result.splits.forEach((split, i) => {
        const prior = out.splits[i];
        if (!prior) {
          const tailIdx = out.splits.findIndex((item) => item.kind === "tail");
          if (split.kind !== "tail" && tailIdx >= 0) out.splits.splice(tailIdx, 0, { ...split });
          else out.splits.push({ ...split });
          return;
        }
        if (prior.kind !== split.kind) {
          result.notes.push(`第 ${i + 1} 段和已有分段类型不同，已保留表单原值，请手动核对。`);
          return;
        }
        const merged = { ...prior };
        for (const k of ["duration", "distanceKm", "pace", "heartRateBpm", "powerW", "cadenceSpm"] as const) {
          if (split[k]) merged[k] = assign(`${i + 1}:${k}`, prior[k] ?? "", split[k]!);
        }
        out.splits[i] = merged;
      });
    }
  }

  const openEnvironment =
    result.patch.temperatureC !== undefined ||
    result.patch.humidityPct !== undefined ||
    result.patch.aqi !== undefined ||
    issues.some((item) => ["temperatureC", "humidityPct", "aqi"].includes(item.path));

  return { draft: result.blocked ? current : out, report: result, conflicts: issues, hasDateTime, openEnvironment };
}
