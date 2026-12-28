import type { PredictionMode, PredictionTargetConfig, RunnerProfile, RunnerSex, RunningRecord, RunningShoe, RunSplit, Weather, WeightRecord } from "./types";
import { calendarDateFromDateTime } from "./runDates";
import { isCalendarDate } from "./calendarDates";
import { isUserScreenshotKey, isUserShoePhotoKey, validateObjectId } from "./cosKeys";

export class ValidationError extends Error {
  status = 400;
}

function finiteNumber(value: unknown, label: string, min = 0): number {
  const numberValue = typeof value === "string" ? Number(value) : value;
  if (typeof numberValue !== "number" || !Number.isFinite(numberValue) || numberValue < min) {
    throw new ValidationError(`${label} must be a number greater than or equal to ${min}.`);
  }
  return numberValue;
}

function nullableNumber(value: unknown, label: string, min = 0): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  return finiteNumber(value, label, min);
}

function boundedNullableNumber(value: unknown, label: string, min: number, max: number): number | null {
  const numberValue = nullableNumber(value, label, min);
  if (numberValue !== null && numberValue > max) {
    throw new ValidationError(`${label} must be less than or equal to ${max}.`);
  }
  return numberValue;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`${label} is required.`);
  }
  return value.trim();
}

function optionalText(value: unknown, label: string, maxLength = 2000): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new ValidationError(`${label} must be text.`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new ValidationError(`${label} must be ${maxLength} characters or fewer.`);
  }
  return text;
}

function optionalString(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ValidationError(`${label} must be text.`);
  }
  return value.trim() || null;
}

function validateDateTime(value: unknown): string {
  const text = stringValue(value, "dateTime");
  const parts = text.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/);
  const date = new Date(text);
  if (!parts || !isCalendarDate(parts[1]) || Number(parts[2]) > 23 || Number(parts[3]) > 59 || Number(parts[4] ?? 0) > 59 || Number.isNaN(date.getTime())) {
    throw new ValidationError("dateTime must be a valid date.");
  }
  return text;
}

function validateDate(value: unknown, label = "date"): string {
  const text = stringValue(value, label);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new ValidationError(`${label} must use YYYY-MM-DD.`);
  }
  if (!isCalendarDate(text)) throw new ValidationError(`${label} must be a valid calendar date.`);
  return text;
}

function optionalDate(value: unknown, label: string, { allowFuture = false } = {}): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError(`${label} must use YYYY-MM-DD.`);
  }
  if (!isCalendarDate(value)) {
    throw new ValidationError(`${label} must be a valid calendar date.`);
  }
  if (!allowFuture && value > calendarDateFromDateTime(new Date().toISOString())) {
    throw new ValidationError(`${label} must be a valid date that is not in the future.`);
  }
  return value;
}

function runnerSex(value: unknown): RunnerSex | null {
  if (value === undefined || value === null || value === "") return null;
  const allowed: RunnerSex[] = ["female", "male", "other", "prefer-not-to-say"];
  if (typeof value !== "string" || !allowed.includes(value as RunnerSex)) {
    throw new ValidationError("sex is not supported.");
  }
  return value as RunnerSex;
}

function validateWeather(input: unknown): Weather {
  const weather = (input ?? {}) as Partial<Weather>;
  return {
    temperatureC: boundedNullableNumber(weather.temperatureC, "temperatureC", -80, 65),
    humidityPct: boundedNullableNumber(weather.humidityPct, "humidityPct", 0, 100),
    aqi: boundedNullableNumber(weather.aqi, "aqi", 0, 1000)
  };
}

function optionalTailMetric(value: unknown, label: string, min: number, max: number): number {
  if (value === null || value === undefined || value === "" || value === 0 || value === "0") {
    return 0;
  }
  return boundedNullableNumber(value, label, min, max) ?? 0;
}

function validateSplit(input: unknown, fallbackIndex: number): RunSplit {
  const split = input as Partial<RunSplit>;
  if (split.kind === "tail") {
    return {
      index: Math.round(finiteNumber(split.index ?? fallbackIndex, "split.index", 1)),
      kind: "tail",
      durationSec: finiteNumber(split.durationSec, "split.durationSec", 1),
      distanceKm: 0,
      paceSecPerKm: optionalTailMetric(split.paceSecPerKm, "split.paceSecPerKm", 60, 3600),
      heartRateBpm: optionalTailMetric(split.heartRateBpm, "split.heartRateBpm", 30, 250),
      powerW: optionalTailMetric(split.powerW, "split.powerW", 0, 2000),
      cadenceSpm: optionalTailMetric(split.cadenceSpm, "split.cadenceSpm", 30, 300)
    };
  }
  const rawDuration = split.durationSec as unknown;
  const durationSec = rawDuration === undefined || rawDuration === null || rawDuration === ""
    ? undefined
    : finiteNumber(rawDuration, "split.durationSec", 1);
  return {
    index: Math.round(finiteNumber(split.index ?? fallbackIndex, "split.index", 1)),
    ...(durationSec !== undefined ? { durationSec } : {}),
    distanceKm: finiteNumber(split.distanceKm, "split.distanceKm", 0.01),
    paceSecPerKm: finiteNumber(split.paceSecPerKm, "split.paceSecPerKm", 1),
    heartRateBpm: finiteNumber(split.heartRateBpm, "split.heartRateBpm", 1),
    powerW: finiteNumber(split.powerW, "split.powerW", 0),
    cadenceSpm: finiteNumber(split.cadenceSpm, "split.cadenceSpm", 1)
  };
}

export function validateRunPayload(input: unknown, existing?: RunningRecord, username?: string): RunningRecord {
  const payload = input as Partial<RunningRecord>;
  const provided = (key: keyof RunningRecord) => Object.prototype.hasOwnProperty.call(payload, key);
  const now = new Date().toISOString();
  const distanceKm = finiteNumber(payload.distanceKm, "distanceKm", 0.01);
  const durationSec = finiteNumber(payload.durationSec, "durationSec", 1);
  const avgPaceSecPerKm = payload.avgPaceSecPerKm
    ? finiteNumber(payload.avgPaceSecPerKm, "avgPaceSecPerKm", 1)
    : durationSec / distanceKm;
  const effortScoreValue = boundedNullableNumber(provided("effortScore") ? payload.effortScore : existing?.effortScore, "effortScore", 1, 10);
  const effortSourceValue = optionalString(provided("effortSource") ? payload.effortSource : existing?.effortSource, "effortSource");
  const activeCaloriesKcal = boundedNullableNumber(
    provided("activeCaloriesKcal") ? payload.activeCaloriesKcal : existing?.activeCaloriesKcal,
    "activeCaloriesKcal",
    0,
    20000
  );
  const totalCaloriesKcal = boundedNullableNumber(
    provided("totalCaloriesKcal") ? payload.totalCaloriesKcal : existing?.totalCaloriesKcal,
    "totalCaloriesKcal",
    0,
    20000
  );
  if (effortSourceValue && effortSourceValue !== "apple-watch" && effortSourceValue !== "manual") {
    throw new ValidationError("effortSource is not supported.");
  }
  const performanceTypeValue = optionalString(provided("performanceType") ? payload.performanceType : existing?.performanceType, "performanceType");
  if (performanceTypeValue && performanceTypeValue !== "race" && performanceTypeValue !== "time-trial") {
    throw new ValidationError("performanceType is not supported.");
  }
  const rawRunLocation = provided("runLocation") ? payload.runLocation : existing?.runLocation;
  if (rawRunLocation != null && rawRunLocation !== "indoor" && rawRunLocation !== "outdoor") {
    throw new ValidationError("runLocation is not supported.");
  }
  const dateTime = validateDateTime(payload.dateTime);
  const requestedLocalDate = provided("localDate") ? payload.localDate : existing?.localDate;
  const localDate = requestedLocalDate ? validateDate(requestedLocalDate, "localDate") : calendarDateFromDateTime(dateTime);
  const id = validateObjectId(stringValue(payload.id ?? existing?.id ?? crypto.randomUUID(), "id"));
  const screenshotKeys = Array.isArray(payload.screenshotKeys) ? payload.screenshotKeys.filter((key) => typeof key === "string") : [];
  if (username && screenshotKeys.some((key) => !isUserScreenshotKey(username, id, key))) {
    throw new ValidationError("screenshotKeys must belong to this user's run.");
  }
  const shoeId = optionalString(payload.shoeId, "shoeId");
  if (shoeId) validateObjectId(shoeId, "shoeId");

  return {
    id,
    dateTime,
    localDate,
    shoeId,
    distanceKm,
    durationSec,
    avgPaceSecPerKm,
    avgPowerW: finiteNumber(payload.avgPowerW, "avgPowerW", 0),
    avgCadenceSpm: finiteNumber(payload.avgCadenceSpm, "avgCadenceSpm", 1),
    avgHeartRateBpm: finiteNumber(payload.avgHeartRateBpm, "avgHeartRateBpm", 1),
    effortScore: effortScoreValue === null ? null : Math.round(effortScoreValue),
    effortSource: effortScoreValue === null ? null : ((effortSourceValue as RunningRecord["effortSource"]) ?? "apple-watch"),
    ...(provided("activeCaloriesKcal") || existing?.activeCaloriesKcal !== undefined ? { activeCaloriesKcal } : {}),
    ...(provided("totalCaloriesKcal") || existing?.totalCaloriesKcal !== undefined ? { totalCaloriesKcal } : {}),
    performanceType: (performanceTypeValue as RunningRecord["performanceType"]) ?? null,
    ...(rawRunLocation !== undefined ? { runLocation: rawRunLocation } : {}),
    elevationGainM: nullableNumber(provided("elevationGainM") ? payload.elevationGainM : existing?.elevationGainM, "elevationGainM", 0),
    weather: validateWeather(payload.weather),
    notes: optionalText(payload.notes, "notes"),
    splits: Array.isArray(payload.splits) ? payload.splits.map(validateSplit) : [],
    screenshotKeys,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
}

export function validateRunnerProfilePayload(input: unknown, existing?: RunnerProfile): RunnerProfile {
  const payload = input as Partial<RunnerProfile>;
  const now = new Date().toISOString();
  return {
    birthDate: optionalDate(payload.birthDate, "birthDate"),
    sex: runnerSex(payload.sex),
    heightCm: boundedNullableNumber(payload.heightCm, "heightCm", 100, 250),
    restingHeartRateBpm: boundedNullableNumber(payload.restingHeartRateBpm, "restingHeartRateBpm", 30, 120),
    measuredMaxHeartRateBpm: boundedNullableNumber(payload.measuredMaxHeartRateBpm, "measuredMaxHeartRateBpm", 100, 240),
    predictionTarget: validatePredictionTarget(payload.predictionTarget, existing?.predictionTarget ?? null),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
}

export function validatePredictionTargetPatch(input: unknown, existing?: RunnerProfile): RunnerProfile {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("Prediction target patch must be an object.");
  }
  const payload = input as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(payload, "predictionTarget") || Object.keys(payload).some((key) => key !== "predictionTarget")) {
    throw new ValidationError("Prediction target patch must contain only predictionTarget.");
  }
  const base = existing ?? validateRunnerProfilePayload({});
  return {
    ...base,
    predictionTarget: validatePredictionTarget(payload.predictionTarget, base.predictionTarget ?? null),
    updatedAt: new Date().toISOString()
  };
}

function validatePredictionTarget(value: unknown, fallback: PredictionTargetConfig | null): PredictionTargetConfig | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new ValidationError("predictionTarget must be an object or null.");
  const target = value as Partial<PredictionTargetConfig>;
  const mode = target.mode;
  if (mode !== "distance-date" && mode !== "finish-date" && mode !== "date-finish") {
    throw new ValidationError("predictionTarget.mode is invalid.");
  }
  const targetDistanceKm = finiteNumber(target.targetDistanceKm, "predictionTarget.targetDistanceKm", 0.1);
  if (targetDistanceKm > 200) throw new ValidationError("predictionTarget.targetDistanceKm must be 200 or fewer.");
  const targetFinishSec = target.targetFinishSec === null || target.targetFinishSec === undefined
    ? null
    : finiteNumber(target.targetFinishSec, "predictionTarget.targetFinishSec", 1);
  const targetDate = target.targetDate === null || target.targetDate === undefined
    ? null
    : optionalDate(target.targetDate, "predictionTarget.targetDate", { allowFuture: true });
  if (mode === "finish-date" && targetFinishSec === null) throw new ValidationError("predictionTarget.targetFinishSec is required.");
  if (mode === "date-finish" && targetDate === null) throw new ValidationError("predictionTarget.targetDate is required.");
  return { mode: mode as PredictionMode, targetDistanceKm, targetFinishSec, targetDate };
}

export function validateShoePayload(input: unknown, existing?: RunningShoe, username?: string): RunningShoe {
  const payload = input as Partial<RunningShoe>;
  const now = new Date().toISOString();
  const name = stringValue(payload.name, "name");
  if (name.length > 80) {
    throw new ValidationError("name must be 80 characters or fewer.");
  }
  const id = validateObjectId(stringValue(payload.id ?? existing?.id ?? crypto.randomUUID(), "id"));
  const photoKey = optionalString(payload.photoKey, "photoKey");
  if (username && photoKey && !isUserShoePhotoKey(username, photoKey, id)) {
    throw new ValidationError("photoKey must belong to this user's shoe.");
  }
  return {
    id,
    name,
    photoKey,
    photoUrl: optionalString(payload.photoUrl, "photoUrl"),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
}

export function validateWeightPayload(input: unknown, existing?: WeightRecord): WeightRecord {
  const payload = input as Partial<WeightRecord>;
  const now = new Date().toISOString();
  return {
    date: validateDate(payload.date),
    weightKg: finiteNumber(payload.weightKg, "weightKg", 20),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
}
