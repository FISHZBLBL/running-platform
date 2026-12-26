import {RecordPicker, RecordSummary} from "./RecordNavigation";
import { ShoePhoto, createShoePhotoCache, shoeUsesOriginal, saveShoePhotoMode } from "./ShoePhoto";
import "./shoe-product.css";
import {createRecognitionSession} from "./ocrSession";
import {predictionPresets, displayedTarget} from "./predictionDistance";
import "./prediction-distance.css";
import {shiftDate} from "./trackMath";
import {TrackHome} from "./TrackHome";
import {GlassNav} from "./GlassNav";
import {ChevronLeft,ChevronRight,Plus,Activity,Scale,Eye,EyeOff} from "lucide-react";
import type * as echarts from "echarts";
import { Component, Fragment, createContext, startTransition, useContext, useDeferredValue, type FormEvent, type ReactNode, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { buildImportBatch, classifyPage } from "./ocrBatch";
import { decodeImageForOcr, getOcrWorker, releaseOcrWorkerLater, resetOcrWorker, splitCanvasScale, withOcrTimeout, yieldToMainThread } from "./ocrEngine";
import "./screenshot-import.css";
import { classifyGestureDirection, nearestPixelIndex, type GestureDirection } from "./chartInteraction";
import {
  buildOverviewMetricSupplement,
  extractRunDraftFromText as extractRunDraftFromOcrText,
  type SplitDraft,
  type SplitMetricField,
  type SplitOcrResult
} from "./ocr";
import { buildHeartRateBaseline, type HeartRateBaseline } from "@shared/physiology";
import { buildPrediction, buildPredictionBacktest } from "@shared/predictions";
import { buildWeekSummary, calendarDateFromDateTime, findLikelyDuplicate, resolveRunTime, runInputMinute, runLocalDate, runLocalMonth } from "@shared/runDates";
import { normalizeTailDurationInput } from "@shared/timeInputs";
import { TRAINING_PLAN_SYSTEM_GUIDANCE } from "@shared/aiPrompts";
import type {
  AiDeepAnalysis,
  AiPredictionAnalysis,
  DeepseekKeyStatus,
  PredictionMode,
  PredictionBacktestEntry,
  PredictionBacktestResult,
  PredictionResult,
  PublicUser,
  RunnerProfile,
  RunnerSex,
  RunningRecord,
  RunningShoe,
  RunSplit,
  WeightRecord
} from "@shared/types";
import { TRAINING_PACE_LABELS, VDOT_DISTANCES, buildVdotModel } from "@shared/vdot";

type FormGuard={current:{dirty:boolean;saving:boolean}};
type AuthMode = "login" | "register";
type AppView = "home" | "records" | "vdot" | "prediction" | "shoes";
const dashboardResourceLabels = {
  runs: "跑步记录",
  shoes: "跑鞋",
  weights: "体重记录",
  profile: "个人资料",
  aiSettings: "智能分析设置"
};
type DashboardResource = keyof typeof dashboardResourceLabels;
type LoadedResources = Partial<Record<DashboardResource, boolean>>;
type VolumeChartMode = "weekly" | "monthly";
type ProCacheStatus = "restored" | "missing" | "outdated" | "target-date-passed" | "target-date-required";
type HistoryMonth = {
  month: string;
  runs: RunningRecord[];
  weights: WeightRecord[];
};

type RunDraft = {
  id: string;
  dateTime: string;
  shoeId: string;
  distanceKm: string;
  duration: string;
  avgPace: string;
  avgPowerW: string;
  avgCadenceSpm: string;
  avgHeartRateBpm: string;
  effortScore: string;
  performanceType: "" | "race" | "time-trial";
  elevationGainM: string;
  temperatureC: string;
  humidityPct: string;
  aqi: string;
  notes: string;
  splits: SplitDraft[];
  screenshotKeys: string[];
};

type RunnerProfileDraft = {
  birthDate: string;
  sex: RunnerSex | "";
  heightCm: string;
};

type TextDetectionResult = {
  rawValue?: string;
};

type ErrorBoundaryProps = {
  children: ReactNode;
};

type ErrorBoundaryState = {
  error: Error | null;
};

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <main className="auth-shell">
          <div className="error-panel-dark" role="alert">
            <h1>页面出现异常</h1>
            <p>{this.state.error.message}</p>
            <button type="button" className="auth-submit" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

declare global {
  interface Window {
    TextDetector?: new () => {
      detect(source: ImageBitmapSource): Promise<TextDetectionResult[]>;
    };
  }
}

const emptySplit: SplitDraft = {
  distanceKm: "1",
  pace: "",
  heartRateBpm: "",
  powerW: "",
  cadenceSpm: ""
};

const emptyTailSplit: SplitDraft = {
  kind: "tail",
  duration: "",
  distanceKm: "",
  pace: "",
  heartRateBpm: "",
  powerW: "",
  cadenceSpm: ""
};

function createLocalId(): string {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function localDateTime(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

function newRunDraft(): RunDraft {
  return {
    id: createLocalId(),
    dateTime: localDateTime(),
    shoeId: "",
    distanceKm: "",
    duration: "",
    avgPace: "",
    avgPowerW: "",
    avgCadenceSpm: "",
    avgHeartRateBpm: "",
    effortScore: "",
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

function draftFromRun(run: RunningRecord): RunDraft {
  return {
    id: run.id,
    dateTime: runInputMinute(run.dateTime),
    shoeId: run.shoeId ?? "",
    distanceKm: String(run.distanceKm),
    duration: formatDuration(run.durationSec),
    avgPace: formatPace(run.avgPaceSecPerKm),
    avgPowerW: run.avgPowerW > 0 ? String(run.avgPowerW) : "",
    avgCadenceSpm: String(run.avgCadenceSpm),
    avgHeartRateBpm: String(run.avgHeartRateBpm),
    effortScore: run.effortScore === null || run.effortScore === undefined ? "" : String(run.effortScore),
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
          pace: "",
          heartRateBpm: "",
          powerW: "",
          cadenceSpm: ""
        }
      : {
          distanceKm: String(split.distanceKm),
          pace: formatPace(split.paceSecPerKm),
          heartRateBpm: String(split.heartRateBpm),
          powerW: split.powerW > 0 ? String(split.powerW) : "",
          cadenceSpm: String(split.cadenceSpm)
        }),
    screenshotKeys: run.screenshotKeys
  };
}

function parseNumber(value: string, fallback = 0): number {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const numberValue = Number(trimmed);
  return Number.isFinite(numberValue) ? numberValue : fallback;
}

function parseDuration(value: string): number {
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

function parsePace(value: string): number {
  const parts = value
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (parts.length === 2 && parts.every((part) => Number.isFinite(part))) {
    return parts[0] * 60 + parts[1];
  }
  return parseNumber(value, 0);
}

function normalizeClockInput(value: string): string {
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

function formatPace(seconds: number): string {
  if (!Number.isFinite(seconds)) return "-";
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const rest = (rounded % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${rest}`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "-";
  const roundedSeconds = Math.round(seconds);
  const hours = Math.floor(roundedSeconds / 3600);
  const minutes = Math.floor((roundedSeconds % 3600) / 60);
  const rest = roundedSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

function predictionErrorLabel(errorSec: number, actualFinishSec: number): string {
  if (!Number.isFinite(errorSec) || !Number.isFinite(actualFinishSec) || actualFinishSec <= 0) return "误差 -";
  if (Math.abs(errorSec) < 0.5) return "与实际一致";
  const errorPercent = Math.abs(errorSec) / actualFinishSec * 100;
  return `预测偏${errorSec > 0 ? "慢" : "快"} ${formatDuration(Math.abs(errorSec))}（${errorPercent.toFixed(1)}%）`;
}

function BacktestDetailRow({ entry }: { entry: PredictionBacktestEntry }) {
  return (
    <article className="backtest-history-row">
      <header><span>{entry.date}</span><strong>{entry.benchmarkLabel}</strong></header>
      <div className="backtest-history-values">
        <div><span>实际成绩</span><strong>{formatDuration(entry.actualFinishSec)}</strong></div>
        <div><span>智能预测</span><strong>{formatDuration(entry.smartPredictedFinishSec)}</strong></div>
        <div><span>VDOT 对照</span><strong>{formatDuration(entry.vdotPredictedFinishSec)}</strong></div>
      </div>
      <p className="backtest-history-error">{predictionErrorLabel(entry.smartErrorSec, entry.actualFinishSec)}</p>
      <p className="backtest-history-inputs">
        当时使用 {entry.inputRunCount} 条历史跑步 · {entry.performanceSampleCount} 条表现数据 · {entry.calibrationSampleCount} 条个人校准样本 · 可信度 {entry.smartConfidenceScore}/100
      </p>
    </article>
  );
}

function formatKm(value: number): string {
  if (!Number.isFinite(value)) return "0.0";
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function sortRuns(records: RunningRecord[]): RunningRecord[] {
  return [...records].sort((a, b) => new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime());
}

function sortShoes(records: RunningShoe[]): RunningShoe[] {
  return [...records].sort((a, b) => a.name.localeCompare(b.name));
}

function sortWeights(records: WeightRecord[]): WeightRecord[] {
  return [...records].sort((a, b) => b.date.localeCompare(a.date));
}

function isCompleteDecimalInput(value: string): boolean {
  return /^\d+(\.\d+)?$/.test(value.trim());
}

function movingAverage(values: number[], windowSize = 3): number[] {
  return values.map((_value, index) => {
    const start = Math.max(0, index - windowSize + 1);
    const window = values.slice(start, index + 1);
    return window.reduce((sum, value) => sum + value, 0) / window.length;
  });
}

function monthlyMileage(runs: RunningRecord[]): Array<{ month: string; distanceKm: number; longestDistanceKm: number }> {
  const totals = new Map<string, { distanceKm: number; longestDistanceKm: number }>();
  for (const run of runs) {
    const month = runLocalMonth(run);
    const current = totals.get(month) ?? { distanceKm: 0, longestDistanceKm: 0 };
    totals.set(month, {
      distanceKm: current.distanceKm + run.distanceKm,
      longestDistanceKm: Math.max(current.longestDistanceKm, run.distanceKm)
    });
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, value]) => ({ month, ...value }));
}

function isoWeekKey(dateKey: string): string {
  const [year, month, dayOfMonth] = dateKey.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, dayOfMonth));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function weeklyMileage(runs: RunningRecord[]): Array<{ week: string; distanceKm: number; longestDistanceKm: number }> {
  const totals = new Map<string, { distanceKm: number; longestDistanceKm: number }>();
  for (const run of runs) {
    const week = isoWeekKey(runLocalDate(run));
    const current = totals.get(week) ?? { distanceKm: 0, longestDistanceKm: 0 };
    totals.set(week, {
      distanceKm: current.distanceKm + run.distanceKm,
      longestDistanceKm: Math.max(current.longestDistanceKm, run.distanceKm)
    });
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week, value]) => ({ week, ...value }));
}

function groupHistoryByMonth(runs: RunningRecord[], weights: WeightRecord[]): HistoryMonth[] {
  const grouped = new Map<string, HistoryMonth>();
  for (const run of runs) {
    const month = runLocalMonth(run);
    if (!grouped.has(month)) grouped.set(month, { month, runs: [], weights: [] });
    grouped.get(month)!.runs.push(run);
  }
  for (const weight of weights) {
    const month = weight.date.slice(0, 7);
    if (!grouped.has(month)) grouped.set(month, { month, runs: [], weights: [] });
    grouped.get(month)!.weights.push(weight);
  }
  return [...grouped.values()]
    .map((entry) => ({
      ...entry,
      runs: entry.runs.sort((a, b) => new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime()),
      weights: entry.weights.sort((a, b) => b.date.localeCompare(a.date))
    }))
    .sort((a, b) => b.month.localeCompare(a.month));
}

function shoePhotoSrc(shoe: RunningShoe): string {
  if (shoe.photoKey?.startsWith("users/")) {
    return `/api/shoe-photo?key=${encodeURIComponent(shoe.photoKey)}`;
  }
  return shoe.photoUrl ?? "";
}

function SplitBadgeIcon() {
  return (
    <svg className="badge-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 6h10M7 12h10M7 18h10" />
      <circle cx="4" cy="6" r="1" />
      <circle cx="4" cy="12" r="1" />
      <circle cx="4" cy="18" r="1" />
    </svg>
  );
}

function ShoeBadgeIcon() {
  return (
    <svg className="badge-svg shoe-svg" viewBox="0 0 32 24" aria-hidden="true">
      <path d="M4 15.5c3.6 1.2 7.1 1.7 10.5 1.4 1.5-.1 2.6-1 3.2-2.4l.5-1.1c2.4 2.2 5 3.5 7.8 4 .9.2 1.5.9 1.4 1.8-.1.8-.8 1.4-1.7 1.4H6.2c-1.7 0-3.2-1-3.8-2.6-.4-1 .5-2.1 1.6-1.7Z" />
      <path d="M8.4 8.4c1.5 1.8 3.2 3 5.2 3.7" />
      <path d="M22.8 15.5c.8-1.1 1.1-2.2 1-3.4" />
    </svg>
  );
}

function HistoryDataBadge({
  present,
  title,
  children,
  className
}: {
  present: boolean;
  title: string;
  children: ReactNode;
  className: string;
}) {
  return (
    <span
      className={`history-badge ${className} ${present ? "present" : "missing"}`}
      title={title}
      aria-label={title}
    >
      <span className="badge-icon" aria-hidden="true">{children}</span>
      <span className="badge-check" aria-hidden="true">{present ? "✓" : "×"}</span>
    </span>
  );
}

function normalizeDurationToken(value: string): string {
  const parts = value.split(":");
  if (parts.length === 2 && parts[0].length === 3) {
    return `${parts[0][0]}:${parts[0].slice(1)}:${parts[1]}`;
  }
  return value;
}

function sectionAfterLabel(text: string, label: RegExp, stopLabels: string[]): string {
  const match = label.exec(text);
  if (!match || match.index === undefined) return "";
  const start = match.index + match[0].length;
  const stop = stopLabels
    .map((item) => text.indexOf(item, start))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  return text.slice(start, stop ?? start + 120);
}

function metricInRange(section: string, min: number, max: number): string | null {
  const matches = [...section.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
  const value = matches.find((item) => item >= min && item <= max);
  return value === undefined ? null : String(value);
}

function formatPaceCandidate(minutesText: string, secondsText: string): string | null {
  const minutes = Number(minutesText);
  const seconds = Number(secondsText);
  if (minutes < 2 || minutes > 15 || seconds < 0 || seconds >= 60) return null;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function extractPaceValue(text: string, section: string): string | null {
  const pacePatterns = [
    /(\d{1,2})\s*['′’‘＇´:：]\s*(\d{2})\s*(?:['"″”]|''|’’|…|\d|\s){0,5}(?:[\/／]?\s*(?:km|KM|公里))/,
    /(\d{1,2})\s+(\d{2})\s*(?:"|″|”|''|’’)?\s*(?:[\/／]\s*(?:km|KM|公里))/,
    /(\d{1,2})\s*['′’‘＇´:：]\s*(\d{2})\s*(?:"|″|”|''|’’)?/
  ];
  for (const pattern of pacePatterns) {
    const match = section.match(pattern);
    if (!match) continue;
    const value = formatPaceCandidate(match[1], match[2]);
    if (value) return value;
  }

  const labeledMatch = text.match(
    /(?:平均配速|配速).{0,180}?(\d{1,2})\s*['′’‘＇´:：]\s*(\d{2})\s*(?:['"″”]|''|’’|…|\d|\s){0,5}(?:[\/／]?\s*(?:km|KM|公里))/
  );
  if (labeledMatch) return formatPaceCandidate(labeledMatch[1], labeledMatch[2]);

  const unitMatch = text.match(/(\d{1,2})\s*['′’‘＇´:：]\s*(\d{2})\s*(?:['"″”]|''|’’|…|\d|\s){0,5}(?:[\/／]?\s*(?:km|KM|公里))/);
  return unitMatch ? formatPaceCandidate(unitMatch[1], unitMatch[2]) : null;
}

function extractCadenceValue(text: string, section: string): string | null {
  const unitMatch = text.match(/(\d{2,3})\s*(?:步\s*[\/／]\s*(?:分|分钟|分鐘)|步\s*(?:分|分钟|分鐘)|spm|SPM)/);
  if (unitMatch) {
    const value = Number(unitMatch[1]);
    if (value >= 120 && value <= 230) return String(value);
  }
  return metricInRange(section, 120, 230);
}

function normalizeSplitText(text: string): string {
  return text
    .replace(/[，,]/g, "")
    .replace(/[：]/g, ":")
    .replace(/[／]/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeOcrLine(line: string): string {
  return line
    .replace(/[，,]/g, "")
    .replace(/[：]/g, ":")
    .replace(/[／]/g, "/")
    .replace(/[′’‘＇´]/g, "'")
    .replace(/[″”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function splitOcrLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(normalizeOcrLine)
    .filter(Boolean);
}

function splitLinesAfter(lines: string[], labels: string[]): string[] {
  const index = lines.findIndex((line) => labels.some((label) => line.includes(label)));
  return index >= 0 ? lines.slice(index + 1) : lines;
}

function numberInLine(line: string, min: number, max: number): string | null {
  const values = [...line.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
  const value = values.find((item) => item >= min && item <= max);
  return value === undefined ? null : String(value);
}

function paceFromLine(line: string): string | null {
  const direct = extractPaceValue(line, line);
  if (direct) return direct;
  const compact = line.match(/(?:^|\D)(\d{1,2})\s*(\d{2})\s*(?:"|''|’’|公里|km|KM)/);
  return compact ? formatPaceCandidate(compact[1], compact[2]) : null;
}

function parseTimePaceHeartSplits(lines: string[]): SplitDraft[] {
  const source = splitLinesAfter(lines, ["时间", "配速"]);
  const splits: SplitDraft[] = [];
  let pendingTime = "";
  let pendingPace = "";

  for (const line of source) {
    const timeMatch = line.match(/\b(\d{1,2}:\d{2})\b/);
    if (timeMatch && !pendingTime) {
      pendingTime = timeMatch[1];
      continue;
    }

    const pace = paceFromLine(line);
    if (pace) {
      pendingPace = pace;
      continue;
    }

    const heartRate = line.includes("次") || /bpm|BPM/.test(line) ? numberInLine(line, 60, 220) : null;
    if (heartRate && (pendingTime || pendingPace)) {
      splits.push({
        ...emptySplit,
        distanceKm: "1",
        pace: pendingPace || pendingTime,
        heartRateBpm: heartRate
      });
      pendingTime = "";
      pendingPace = "";
    }
  }

  return splits;
}

function parseEffortSplits(lines: string[]): SplitDraft[] {
  const source = splitLinesAfter(lines, ["心率", "功率", "步频"]);
  const splits: SplitDraft[] = [];
  let pendingHeartRate = "";
  let pendingPower = "";

  for (const line of source) {
    const heartRate = line.includes("次") || /bpm|BPM/.test(line) ? numberInLine(line, 60, 220) : null;
    if (heartRate && !pendingHeartRate) {
      pendingHeartRate = heartRate;
      continue;
    }

    const power = /瓦|W|w|FR|R\b|K\b/.test(line) ? numberInLine(line, 50, 600) : null;
    if (power && pendingHeartRate && !pendingPower) {
      pendingPower = power;
      continue;
    }

    const cadence = /步|spm|SPM|%\s*\/\s*(?:9|%)/.test(line) ? numberInLine(line, 120, 230) : null;
    if (cadence && pendingHeartRate) {
      splits.push({
        ...emptySplit,
        distanceKm: "1",
        heartRateBpm: pendingHeartRate,
        powerW: pendingPower,
        cadenceSpm: cadence
      });
      pendingHeartRate = "";
      pendingPower = "";
    }
  }

  return splits;
}

function upsertSplit(map: Map<number, SplitDraft>, index: number, patch: Partial<SplitDraft>) {
  const current = map.get(index) ?? { ...emptySplit };
  map.set(index, { ...current, ...patch });
}

function extractSplitRows(text: string): Map<number, SplitDraft> {
  const normalized = normalizeSplitText(text);
  const rowPattern = /(?:^|\s)(\d{1,2})(?=\s+(?:\d{1,2}:\d{2}|\d{2,3}\s*(?:次|bpm|BPM)))/g;
  const rows = [...normalized.matchAll(rowPattern)].map((match) => ({ index: Number(match[1]), start: match.index ?? 0 }));
  const splits = new Map<number, SplitDraft>();

  rows.forEach((row, rowPosition) => {
    const next = rows[rowPosition + 1]?.start ?? normalized.length;
    const chunk = normalized.slice(row.start, next);
    const timeMatch = chunk.match(/\b(\d{1,2}:\d{2})\b/);
    const paceValue = extractPaceValue(chunk, chunk);
    const heartRate = metricInRange(chunk.match(/\d{2,3}\s*次\s*\/\s*分/)?.[0] ?? "", 60, 220);
    const power = metricInRange(chunk.match(/\d{2,4}\s*(?:瓦|W|w)/)?.[0] ?? "", 50, 600);
    const cadence = extractCadenceValue(chunk, chunk);
    const patch: Partial<SplitDraft> = { distanceKm: "1" };

    if (paceValue) {
      patch.pace = paceValue;
    } else if (timeMatch) {
      patch.pace = timeMatch[1];
    }
    if (heartRate) patch.heartRateBpm = heartRate;
    if (power) patch.powerW = power;
    if (cadence) patch.cadenceSpm = cadence;

    upsertSplit(splits, row.index, patch);
  });

  return splits;
}

function mergeSplitLists(primary: SplitDraft[], secondary: SplitDraft[]): Map<number, SplitDraft> {
  const splitMap = new Map<number, SplitDraft>();
  const count = Math.max(primary.length, secondary.length);
  for (let index = 0; index < count; index += 1) {
    const first = primary[index] ?? emptySplit;
    const second = secondary[index] ?? emptySplit;
    const merged: SplitDraft = {
      distanceKm: first.distanceKm || second.distanceKm || "1",
      pace: first.pace || second.pace,
      heartRateBpm: first.heartRateBpm || second.heartRateBpm,
      powerW: first.powerW || second.powerW,
      cadenceSpm: first.cadenceSpm || second.cadenceSpm
    };
    splitMap.set(index + 1, merged);
  }
  return splitMap;
}

function extractSplitsFromText(text: string, totalDistanceKm: number): SplitOcrResult {
  const fullSplitCount = Math.max(0, Math.floor(totalDistanceKm));
  const lines = splitOcrLines(text);
  const timePaceHeartSplits = parseTimePaceHeartSplits(lines);
  const effortSplits = parseEffortSplits(lines);
  const splitMap =
    timePaceHeartSplits.length > 0 || effortSplits.length > 0 ? mergeSplitLists(timePaceHeartSplits, effortSplits) : extractSplitRows(text);
  const detectedIndexes = [...splitMap.keys()].sort((a, b) => a - b);
  const droppedIndexes = detectedIndexes.filter((index) => fullSplitCount > 0 && index > fullSplitCount);
  const splits = detectedIndexes
    .filter((index) => fullSplitCount === 0 || index <= fullSplitCount)
    .map((index) => splitMap.get(index)!)
    .filter((split) => split.pace || split.heartRateBpm || split.powerW || split.cadenceSpm);

  return {
    splits,
    detectedCount: detectedIndexes.length,
    fullSplitCount,
    droppedIndexes,
    incompleteIndexes: [],
    missingIndexes: [],
    ambiguousFields: []
  };
}

function extractRunDraftFromText(text: string): Partial<RunDraft> {
  const normalized = text.replace(/\s+/g, " ");
  const distanceMatch = normalized.match(/(\d+(?:\.\d+)?)\s*(?:km|KM|公里)/);
  const durationMatch =
    normalized.match(/(?:体能训练时间|训练时间|总用时|用时).{0,80}?(\d{1,3}:\d{2}(?::\d{2})?)/) ??
    normalized.match(/(\d{1,3}:\d{2}(?::\d{2})?)/);
  const paceSection = sectionAfterLabel(normalized, /(?:平均配速|配速)/, ["平均心率", "平均步频", "平均功率", "环境"]);
  const heartRateSection = sectionAfterLabel(normalized, /(?:平均心率|心率)/, ["平均步频", "平均功率", "平均配速", "环境"]);
  const cadenceSection = sectionAfterLabel(normalized, /(?:平均步频|步频)/, ["平均配速", "平均心率", "平均功率", "环境"]);
  const powerSection = sectionAfterLabel(normalized, /(?:平均功率|功率)/, ["平均配速", "平均步频", "平均心率", "环境"]);
  const paceValue = extractPaceValue(normalized, paceSection);
  const result: Partial<RunDraft> = {};
  if (distanceMatch) result.distanceKm = distanceMatch[1];
  if (durationMatch) result.duration = normalizeDurationToken(durationMatch[1]);
  if (paceValue) result.avgPace = paceValue;
  result.avgHeartRateBpm = metricInRange(heartRateSection, 60, 220) ?? result.avgHeartRateBpm;
  result.avgCadenceSpm = extractCadenceValue(normalized, cadenceSection) ?? result.avgCadenceSpm;
  result.avgPowerW = metricInRange(powerSection, 50, 600) ?? result.avgPowerW;
  return result;
}

function effortCropRectangle(width: number, height: number) {
  const left = Math.floor(width * 0.06);
  const top = Math.floor(height * 0.82);
  const right = Math.floor(width * 0.18);
  const bottom = Math.floor(height * 0.88);
  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top)
  };
}

async function createEffortScoreCanvas(file: File): Promise<HTMLCanvasElement> {
  const decoded = await decodeImageForOcr(file);
  const rectangle = effortCropRectangle(decoded.width, decoded.height);
  const scale = 4;
  const canvas = document.createElement("canvas");
  canvas.width = rectangle.width * scale;
  canvas.height = rectangle.height * scale;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    decoded.close();
    throw new Error("无法创建耗能评分识别画布");
  }
  context.imageSmoothingEnabled = false;
  context.drawImage(
    decoded.source,
    rectangle.left,
    rectangle.top,
    rectangle.width,
    rectangle.height,
    0,
    0,
    canvas.width,
    canvas.height
  );
  decoded.close();
  await yieldToMainThread();

  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 0; index < image.data.length; index += 4) {
    const isBrightGlyph = Math.max(image.data[index], image.data[index + 1], image.data[index + 2]) >= 125;
    const value = isBrightGlyph ? 0 : 255;
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
    image.data[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

async function createSplitOcrCanvas(file: File): Promise<HTMLCanvasElement> {
  const decoded = await decodeImageForOcr(file);
  const isPortraitScreenshot = decoded.height > decoded.width * 1.3;
  const sourceHeight = isPortraitScreenshot ? Math.floor(decoded.height * 0.68) : decoded.height;
  const scale = splitCanvasScale(decoded.width, sourceHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(decoded.width * scale));
  canvas.height = Math.max(1, Math.round(sourceHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    decoded.close();
    throw new Error("无法创建单段增强识别画布");
  }
  context.imageSmoothingEnabled = false;
  context.drawImage(decoded.source, 0, 0, decoded.width, sourceHeight, 0, 0, canvas.width, canvas.height);
  decoded.close();
  await yieldToMainThread();

  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 0; index < image.data.length; index += 4) {
    // Apple Watch 深色页面上的白色和彩色数字都具有较高的单通道亮度。
    // 二值化后再识别一次，可减少 3 的开口被噪点封闭成 8 的情况。
    const maxChannel = Math.max(image.data[index], image.data[index + 1], image.data[index + 2]);
    const value = maxChannel >= 120 ? 0 : 255;
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
    image.data[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

async function createOverviewMetricCanvases(file: File, text: string): Promise<HTMLCanvasElement[]> {
  const patch = extractRunDraftFromOcrText(text);
  const needsPower = !patch.avgPowerW;
  const needsCadence = !patch.avgCadenceSpm;
  const needsHeartRate = !patch.avgHeartRateBpm;
  const needsPace = !patch.avgPace;
  if (!needsPower && !needsCadence && !needsHeartRate && !needsPace) return [];
  if (!/体能训练时间|训练时间|动态[干千]卡|总[干千]卡/.test(text)) return [];

  const bitmap = await createImageBitmap(file);
  const source = document.createElement("canvas");
  source.width = bitmap.width;
  source.height = bitmap.height;
  const sourceContext = source.getContext("2d", { willReadFrequently: true });
  if (!sourceContext) {
    bitmap.close();
    return [];
  }
  sourceContext.drawImage(bitmap, 0, 0);
  const { data } = sourceContext.getImageData(0, 0, source.width, source.height);
  const activeRows: number[] = [];
  for (let y = Math.floor(source.height * 0.3); y < source.height * 0.8; y += 1) {
    let coloredPixels = 0;
    for (let x = Math.floor(source.width * 0.05); x < source.width * 0.95; x += 1) {
      const offset = (y * source.width + x) * 4;
      const [r, g, b] = [data[offset], data[offset + 1], data[offset + 2]];
      const powerColor = needsPower && g > 130 && r > 55 && g > r * 1.15 && g > b * 1.5;
      const cadenceColor = (needsCadence || needsPace) && g > 110 && b > 90 && r < 120 && g > r * 1.4 && b > r * 1.4;
      const heartRateColor = needsHeartRate && r > 150 && g > 35 && g < 125 && b < 100;
      if (powerColor || cadenceColor || heartRateColor) coloredPixels += 1;
    }
    if (coloredPixels > source.width * 0.01) activeRows.push(y);
  }

  const bands: Array<{ top: number; bottom: number }> = [];
  for (const y of activeRows) {
    const previous = bands.at(-1);
    if (previous && y - previous.bottom < source.height * 0.005) previous.bottom = y;
    else bands.push({ top: y, bottom: y });
  }
  const canvases = bands.filter(({ top, bottom }) => bottom - top >= source.height * 0.008).map(({ top, bottom }) => {
    const glyphHeight = bottom - top + 1;
    const cropTop = Math.max(0, Math.round(top - glyphHeight * 1.2));
    const cropHeight = Math.min(source.height - cropTop, Math.round(glyphHeight * 2.5));
    const cropLeft = Math.floor(source.width * 0.04);
    const cropWidth = Math.floor(source.width * 0.92);
    const canvas = document.createElement("canvas");
    canvas.width = cropWidth * 2;
    canvas.height = cropHeight * 2;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, cropLeft, cropTop, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let offset = 0; offset < image.data.length; offset += 4) {
      const value = Math.max(image.data[offset], image.data[offset + 1], image.data[offset + 2]) >= 120 ? 0 : 255;
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = value;
      image.data[offset + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    return canvas;
  });
  bitmap.close();
  return canvases;
}

type ScreenshotPage = {
  name: string; text: string; splitText?: string; overviewText?: string; error?: string;
};

const ocrTerms = ["体能训练详细信息","体能训练时间","总千卡数","动态千卡","环境","相对湿度","空气质量","湿度","天气","气温","温度","距离","平均功率","平均配速","平均心率","平均步频","时间","单段","配速","心率","步频","功率","公里","耗能评分"].map(term=>[new RegExp([...term].join("[ \\t]*"), "g"),term] as const);
const cleanOcrSpacing = (value:string) => ocrTerms.reduce((text,[pattern,term])=>text.replace(pattern,term),value).replace(/[ \t]+\n/g,"\n").trim();

// Rebuild reading order by row when a native detector returns separate columns out of order.
type PositionedText = { text: string; x: number; y: number; h: number };
function orderedText(items: PositionedText[], fallback: string) {
  if (!items.length) return cleanOcrSpacing(fallback);
  const lines: Array<{ mid: number; height: number; items: PositionedText[] }> = [];
  for (const item of items.filter(x=>x.text.trim() && x.h>0).sort((a,b)=>a.y+a.h/2-b.y-b.h/2 || a.x-b.x)) {
    const mid=item.y+item.h/2;
    const line=lines.at(-1);
    if (line && Math.abs(line.mid-mid) <= Math.max(3, Math.min(line.height,item.h)*0.60)) {
      line.items.push(item);
    } else lines.push({mid, height:item.h, items:[item]});
  }
  return cleanOcrSpacing(lines.map(l=>l.items.sort((a,b)=>a.x-b.x).map(x=>x.text.trim()).join(" ")).join("\n") || fallback);
}

async function readWorkoutImages(files: File[], report: (status: string) => void, stillCurrent: () => boolean): Promise<ScreenshotPage[]> {
  const pages: ScreenshotPage[] = [];
  const native = window.TextDetector ? new window.TextDetector() : null;
  let usedTesseract = false;
  const read = async (source: File | HTMLCanvasElement, digit = false): Promise<string> => {
    if (native) {
      let decoded: Awaited<ReturnType<typeof decodeImageForOcr>> | undefined;
      try {
        const detections = await native.detect(source instanceof File ? (decoded = await decodeImageForOcr(source)).source : source);
        const regions = detections.map(item => ({...item, box:(item as TextDetectionResult & { boundingBox?: DOMRect }).boundingBox}));
        const text = orderedText(regions.every(r => !!r.box && !r.rawValue?.trim().includes("\n"))
          ? regions.map(r => ({text:r.rawValue ?? "",x:r.box!.x,y:r.box!.y,h:r.box!.height})) : [],
          detections.map(r=>r.rawValue ?? "").join("\n"));
        if (text) return text;
      } catch { /* Unsupported native source: use the shared local WASM engine. */ }
      finally { decoded?.close(); }
    }
    usedTesseract = true;
    const { PSM } = await import("tesseract.js");
    const worker = await withOcrTimeout(
      getOcrWorker((status) => { if (stillCurrent()) report(status); }),
      "识别引擎加载"
    );
    await worker.setParameters({
      tessedit_pageseg_mode: digit ? PSM.SINGLE_CHAR : PSM.SINGLE_BLOCK,
      tessedit_char_whitelist: digit ? "0123456789" : "",
      preserve_interword_spaces: "1"
    });
    const { data } = await withOcrTimeout(
      worker.recognize(source, {}, { text: true, blocks: !digit }),
      "截图识别"
    );
    return orderedText((data.blocks??[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words.map(w=>({
      text:w.text,x:w.bbox.x0,y:w.bbox.y0,h:w.bbox.y1-w.bbox.y0
    }))))), data.text);
  };
  try {
    for (const [index,file] of files.entries()) {
      if (!stillCurrent()) break;
      report(`正在识别第 ${index+1} / ${files.length} 张`);
      const page: ScreenshotPage = {name:`图 ${index+1} · ${file.name}`,text:""};
      try {
        page.text=await read(file);
        const kind=classifyPage(page.text);
        if (kind.overview && stillCurrent()) {
          const supplements:string[]=[];
          try {
            for (const canvas of await createOverviewMetricCanvases(file,page.text)) {
              if(!stillCurrent()) break;
              const recovered=buildOverviewMetricSupplement(page.text,await read(canvas));
              if (recovered) supplements.push(recovered);
            }
            if (stillCurrent() && /耗能|努力程度/.test(page.text) && !extractRunDraftFromOcrText(page.text).effortScore) {
              const score=await read(await createEffortScoreCanvas(file),true);
              if (/^[1-9]$|^10$/.test(score)) supplements.push(`耗能评分 ${score}`);
            }
          } catch { /* Keep the readable full page if an optional crop fails. */ }
          page.overviewText=supplements.join("\n");
        }
        if ((kind.splits || (!kind.overview && !kind.weather)) && stillCurrent()) {
          try { page.splitText=await read(await createSplitOcrCanvas(file)); } catch { /* full page remains usable */ }
        }
        if (!page.text.trim() && !page.splitText?.trim()) page.error="没有识别到文字";
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message.includes("超时")) {
          page.error = message;
          await resetOcrWorker();
        } else {
          page.error = "无法读取，请检查图片或手动录入";
        }
      }
      pages.push(page);
    }
  } finally {
    if (usedTesseract) releaseOcrWorkerLater();
  }
  return pages;
}


function nearestWeight(run: RunningRecord, weights: WeightRecord[]): WeightRecord | null {
  const runMs = new Date(run.dateTime).getTime();
  let best: { weight: WeightRecord; delta: number } | null = null;
  for (const weight of weights) {
    const delta = Math.abs(new Date(`${weight.date}T00:00:00`).getTime() - runMs);
    if (delta <= 3 * 86_400_000 && (!best || delta < best.delta)) {
      best = { weight, delta };
    }
  }
  return best?.weight ?? null;
}

function AuthDialog({ onAuthed }: { onAuthed: (user: PublicUser) => void }) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const registering = mode === "register";

  function choose(next: AuthMode) {
    if (busy || next === mode) return;
    setMode(next);
    setVisible(false);
    setError("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result =
        mode === "login"
          ? await api.login({ username, password })
          : await api.register({ username, password, inviteCode });
      onAuthed(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : registering ? "注册失败。" : "登录失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <form className="auth-panel" method="post" onSubmit={submit} aria-labelledby="auth-title" aria-busy={busy}>
        <header>
          <svg viewBox="0 0 88 100" aria-hidden="true" fill="none" strokeWidth="3.3" strokeLinecap="round">
            <g transform="rotate(18 44 50)">
              {["#ff3677","#f3e924","#a5f224","#22dbeb"].map((color,i)=>
                <rect key={color} x={12+i*5} y={5+i*5} width={64-i*10} height={90-i*10}
                  rx={32-i*5} stroke={color} pathLength={48-i*6} strokeDasharray=".01 .99" />)}
            </g>
          </svg>
          <h1 id="auth-title">跑步数据平台</h1>
        </header>
        <div className="auth-modes" role="group" aria-label="账户操作">
          <button type="button" disabled={busy} aria-pressed={!registering} onClick={()=>choose("login")}>登录</button>
          <button type="button" disabled={busy} aria-pressed={registering} onClick={()=>choose("register")}>注册</button>
        </div>
        <div className="auth-fields">
          <div>
            <label htmlFor="auth-name">用户名</label>
            <input id="auth-name" name="username" autoCapitalize="none" spellCheck={false} autoComplete="username"
              pattern={registering ? "[A-Za-z0-9_-]{3,32}" : undefined}
              title={registering ? "用户名仅支持 3–32 位字母、数字、下划线或短横线" : undefined}
              placeholder={registering ? "3–32 位字母、数字、_ 或 -" : undefined}
              value={username} onChange={event=>setUsername(event.target.value)} readOnly={busy} required />
          </div>
          <div>
            <label htmlFor="auth-password">密码</label>
            <input id="auth-password" name="password" type={visible ? "text" : "password"} autoCapitalize="none" spellCheck={false}
              autoComplete={registering ? "new-password" : "current-password"} minLength={registering ? 6 : undefined}
              placeholder={registering ? "至少 6 位" : undefined} value={password}
              onChange={event=>setPassword(event.target.value)} readOnly={busy} required />
            <button type="button" className="auth-eye" aria-label={visible ? "隐藏密码" : "显示密码"}
              aria-controls="auth-password" onClick={()=>setVisible(v=>!v)}>
              {visible ? <EyeOff size={20} aria-hidden="true"/> : <Eye size={20} aria-hidden="true"/>}
            </button>
          </div>
          {registering && <div>
            <label htmlFor="auth-invite">邀请码</label>
            <input id="auth-invite" name="inviteCode" autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={inviteCode} onChange={event=>setInviteCode(event.target.value)} readOnly={busy} required />
          </div>}
        </div>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button type="submit" className="auth-submit" disabled={busy} aria-live="polite">
          {busy ? (registering ? "正在注册…" : "正在登录…") : registering ? "注册并进入" : "登录"}
        </button>
      </form>
    </main>
  );
}

function roundDownToStep(value: number, step: number) {
  return Math.floor(value / step) * step;
}

function roundUpToStep(value: number, step: number) {
  return Math.ceil(value / step) * step;
}

function paceAxis(values: number[]) {
  if (values.length === 0) return { min: 180, max: 540 };
  const fastest = Math.min(...values);
  const slowest = Math.max(...values);
  const padding = Math.max(35, (slowest - fastest) * 0.25);
  return {
    min: Math.max(120, roundDownToStep(fastest - padding, 30)),
    max: roundUpToStep(slowest + padding, 30)
  };
}

function valueAxis(values: number[], fallback: { min: number; max: number }, step: number, minRange: number) {
  if (values.length === 0) return fallback;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = Math.max(minRange, high - low);
  const padding = range * 0.35;
  return {
    min: Math.max(0, roundDownToStep(low - padding, step)),
    max: roundUpToStep(high + padding, step)
  };
}

function simpleRegressionLine(points: number[][], xIndex: number, yIndex: number): number[][] {
  if (points.length < 2) return [];
  const xs = points.map((point) => point[xIndex]);
  const ys = points.map((point) => point[yIndex]);
  const xMean = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const yMean = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  const numerator = xs.reduce((sum, value, index) => sum + (value - xMean) * (ys[index] - yMean), 0);
  const denominator = xs.reduce((sum, value) => sum + (value - xMean) ** 2, 0);
  if (denominator === 0) return [];
  const slope = numerator / denominator;
  const intercept = yMean - slope * xMean;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  return [
    [minX, slope * minX + intercept],
    [maxX, slope * maxX + intercept]
  ];
}

function chartTooltipFormatter(params: unknown) {
  const items = Array.isArray(params) ? params : [params];
  const first = items[0] as { axisValueLabel?: string; name?: string } | undefined;
  const header = first?.axisValueLabel ?? first?.name ?? "";
  const lines = header ? [`<strong>${header}</strong>`] : [];
  items.forEach((item) => {
    const point = item as { marker?: string; seriesName?: string; value?: unknown };
    const name = point.seriesName ?? "";
    const value = point.value;
    let formatted = "";
    if (name === "体重-配速" && Array.isArray(value)) {
      lines.push(`${point.marker ?? ""}${name}`);
      lines.push(`体重：${Number(value[0]).toFixed(1)} kg`);
      lines.push(`配速：${formatPace(Number(value[1]))} /km`);
      lines.push(`距离：${Number(value[2]).toFixed(1)} km`);
      return;
    } else if (name === "体重-心率" && Array.isArray(value)) {
      lines.push(`${point.marker ?? ""}${name}`);
      lines.push(`体重：${Number(value[0]).toFixed(1)} kg`);
      lines.push(`心率：${Number(value[1]).toFixed(0)} bpm`);
      lines.push(`距离：${Number(value[2]).toFixed(1)} km`);
      return;
    } else if (name === "配速-心率" && Array.isArray(value)) {
      lines.push(`${point.marker ?? ""}${name}`);
      lines.push(`日期：${value[3]}`);
      lines.push(`配速：${formatPace(Number(value[0]))} /km`);
      lines.push(`心率：${Number(value[1]).toFixed(0)} bpm`);
      lines.push(`距离：${Number(value[2]).toFixed(1)} km`);
      return;
    } else if ((name === "心率拟合" || name === "线性趋势") && Array.isArray(value)) {
      lines.push(`${point.marker ?? ""}${name}`);
      lines.push(`配速：${formatPace(Number(value[0]))} /km`);
      lines.push(`心率：${Number(value[1]).toFixed(0)} bpm`);
      return;
    } else if (name.includes("配速") || name.includes("移动平均")) {
      formatted = `${formatPace(Number(value))} /km`;
    } else if (name.includes("心率")) {
      formatted = `${Number(value).toFixed(0)} bpm`;
    } else if (name.includes("体重")) {
      formatted = `${Number(value).toFixed(1)} kg`;
    } else if (name.includes("距离") || name.includes("跑量") || name.includes("最长单次")) {
      formatted = `${Number(value).toFixed(2)} km`;
    } else {
      formatted = String(value ?? "");
    }
    lines.push(`${point.marker ?? ""}${name}: ${formatted}`);
  });
  return lines.join("<br />");
}

type TooltipPositionSize = {
  contentSize: [number, number];
  viewSize: [number, number];
};

function boundedTooltipPosition(point: number[], _params: unknown, _dom: unknown, _rect: unknown, size: TooltipPositionSize) {
  const margin = 8;
  const [pointX, pointY] = point;
  const [contentWidth, contentHeight] = size.contentSize;
  const [viewWidth, viewHeight] = size.viewSize;
  let left = pointX + 12;
  let top = pointY + 12;

  if (left + contentWidth + margin > viewWidth) {
    left = pointX - contentWidth - 12;
  }
  if (top + contentHeight + margin > viewHeight) {
    top = pointY - contentHeight - 12;
  }

  return [
    Math.max(margin, Math.min(left, viewWidth - contentWidth - margin)),
    Math.max(margin, Math.min(top, viewHeight - contentHeight - margin))
  ];
}

function isErrorMessage(message: string): boolean {
  return /失败|错误|无效|不能|超过|不足|请填写|请先|请输入|请选|不存在|已存在|尚未|无法|异常|拒绝|重试|冲突|未保存/.test(message);
}

const CHART_COLORS = {
  primary: "#32d9f2",
  trend: "#b5f32d",
  load: "#ff6b4a",
  heart: "#ff315e",
  violet: "#a78bfa",
  grid: "rgba(255, 255, 255, 0.1)",
  axis: "#52525a",
  label: "#adaeb4"
} as const;

function pearsonCoefficient(points: Array<[number, number]>): number | null {
  if (points.length < 3) return null;
  const meanX = points.reduce((sum, point) => sum + point[0], 0) / points.length;
  const meanY = points.reduce((sum, point) => sum + point[1], 0) / points.length;
  const numerator = points.reduce((sum, point) => sum + (point[0] - meanX) * (point[1] - meanY), 0);
  const denominator = Math.sqrt(
    points.reduce((sum, point) => sum + (point[0] - meanX) ** 2, 0) *
      points.reduce((sum, point) => sum + (point[1] - meanY) ** 2, 0)
  );
  return denominator === 0 ? null : numerator / denominator;
}

function formatCorrelation(value: number | null): string {
  return value === null ? "样本不足" : `r ${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
}

const scienceAxisLine = { lineStyle: { color: CHART_COLORS.axis, width: 1 } };
const scienceAxisTick = { lineStyle: { color: CHART_COLORS.axis } };
const scienceAxisLabel = { color: CHART_COLORS.label, fontSize: 11 };
const scienceSplitLine = { lineStyle: { color: CHART_COLORS.grid, width: 1 } };

function chartTooltip(extra: echarts.EChartsOption["tooltip"] = {}): echarts.EChartsOption["tooltip"] {
  return {
    formatter: chartTooltipFormatter,
    confine: true,
    position: boundedTooltipPosition,
    backgroundColor: "rgba(255, 255, 255, 0.97)",
    borderColor: "#cbd7e3",
    borderWidth: 1,
    textStyle: { color: "#203247", fontSize: 12 },
    extraCssText:
      "max-width:min(260px, calc(100vw - 32px));white-space:normal;line-height:1.45;overflow-wrap:anywhere;box-shadow:0 12px 30px rgba(15,23,42,.18);",
    ...extra
  };
}

function xAxisZoom(count: number, visibleCount = 8): echarts.EChartsOption["dataZoom"] {
  const start = count > visibleCount ? Math.max(0, ((count - visibleCount) / count) * 100) : 0;
  return [
    {
      type: "slider",
      xAxisIndex: 0,
      start,
      end: 100,
      bottom: 8,
      height: 26,
      filterMode: "filter",
      showDataShadow: false,
      brushSelect: false,
      handleSize: "160%",
      moveHandleSize: 12,
      backgroundColor: "#161618",
      fillerColor: "rgba(50, 217, 242, 0.22)",
      borderColor: "#3c3c42",
      textStyle: { color: "#adaeb4" },
      handleStyle: {
        color: "#2e2e33",
        borderColor: "#32d9f2",
        borderWidth: 1.5
      },
      moveHandleStyle: {
        color: "#32d9f2"
      }
    }
  ];
}

function xValueZoom(): echarts.EChartsOption["dataZoom"] {
  return [
    {
      type: "slider",
      xAxisIndex: 0,
      start: 0,
      end: 100,
      bottom: 8,
      height: 26,
      filterMode: "filter",
      showDataShadow: false,
      brushSelect: false,
      handleSize: "160%",
      moveHandleSize: 12,
      backgroundColor: "#161618",
      fillerColor: "rgba(50, 217, 242, 0.22)",
      borderColor: "#3c3c42",
      textStyle: { color: "#adaeb4" },
      handleStyle: {
        color: "#2e2e33",
        borderColor: "#32d9f2",
        borderWidth: 1.5
      },
      moveHandleStyle: {
        color: "#32d9f2"
      }
    }
  ];
}

type ChartInteractionMode = "category" | "scatter";

type InteractiveChartSeries = {
  name?: string;
  type?: string;
  data?: unknown[];
  xAxisIndex?: number;
};

type InteractiveChartAxis = {
  data?: Array<string | number>;
};

type ChartSelectionItem = {
  label: string;
  value: string;
  color: string;
};

type ChartSelection = {
  key: string;
  heading: string;
  items: ChartSelectionItem[];
  seriesIndexes: number[];
  dataIndex: number;
  left: number;
  top: number;
};

type ChartGesture = {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  direction: GestureDirection;
  ignore: boolean;
};

type ChartZoomState = {
  start: number;
  end: number;
  startValue?: string | number;
  endValue?: string | number;
  atEnd: boolean;
};

function optionArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function chartDataValue(item: unknown): unknown {
  if (item && typeof item === "object" && "value" in item) {
    return (item as { value: unknown }).value;
  }
  return item;
}

function chartMetricValue(name: string, value: unknown): string {
  const numericValue = Number(value);
  if (name.includes("配速") || name.includes("移动平均")) return `${formatPace(numericValue)} /km`;
  if (name.includes("心率")) return `${numericValue.toFixed(0)} bpm`;
  if (name.includes("体重")) return `${numericValue.toFixed(1)} kg`;
  if (name.includes("距离") || name.includes("跑量") || name.includes("最长单次")) return `${numericValue.toFixed(2)} km`;
  return String(value ?? "-");
}

function chartSeriesColors(option: echarts.EChartsOption): string[] {
  if (!Array.isArray(option.color)) return [];
  return option.color.filter((color): color is string => typeof color === "string");
}

function categorySelection(
  option: echarts.EChartsOption,
  dataIndex: number,
  left: number,
  top: number
): ChartSelection | null {
  const axis = optionArray(option.xAxis as InteractiveChartAxis | InteractiveChartAxis[] | undefined)[0];
  const heading = axis?.data?.[dataIndex];
  const series = optionArray(option.series as InteractiveChartSeries | InteractiveChartSeries[] | undefined);
  const colors = chartSeriesColors(option);
  const items: ChartSelectionItem[] = [];
  const seriesIndexes: number[] = [];

  series.forEach((entry, seriesIndex) => {
    if ((entry.xAxisIndex ?? 0) !== 0 || !entry.name || !entry.data) return;
    const value = chartDataValue(entry.data[dataIndex]);
    if (value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value))) return;
    items.push({
      label: entry.name,
      value: chartMetricValue(entry.name, value),
      color: colors[seriesIndex % Math.max(colors.length, 1)] ?? CHART_COLORS.primary
    });
    seriesIndexes.push(seriesIndex);
  });

  if (heading === undefined || items.length === 0) return null;
  return {
    key: `category-${dataIndex}`,
    heading: String(heading),
    items,
    seriesIndexes,
    dataIndex,
    left,
    top
  };
}

function scatterSelection(
  option: echarts.EChartsOption,
  seriesIndex: number,
  dataIndex: number,
  left: number,
  top: number
): ChartSelection | null {
  const series = optionArray(option.series as InteractiveChartSeries | InteractiveChartSeries[] | undefined);
  const entry = series[seriesIndex];
  const value = chartDataValue(entry?.data?.[dataIndex]);
  if (!entry?.name || !Array.isArray(value)) return null;
  const colors = chartSeriesColors(option);
  const color = colors[seriesIndex % Math.max(colors.length, 1)] ?? CHART_COLORS.primary;
  let heading = String(value[3] ?? entry.name);
  let items: ChartSelectionItem[] = [];

  if (entry.name === "体重-配速" || entry.name === "体重-心率") {
    heading = String(value[3] ?? entry.name);
    const pace = entry.name === "体重-配速" ? Number(value[1]) : Number(value[4]);
    const heartRate = entry.name === "体重-心率" ? Number(value[1]) : Number(value[4]);
    items = [
      { label: "体重", value: `${Number(value[0]).toFixed(1)} kg`, color },
      { label: "配速", value: `${formatPace(pace)} /km`, color: CHART_COLORS.primary },
      { label: "心率", value: `${heartRate.toFixed(0)} bpm`, color: CHART_COLORS.violet },
      { label: "距离", value: `${Number(value[2]).toFixed(1)} km`, color: CHART_COLORS.load }
    ];
  } else if (entry.name === "配速-心率") {
    items = [
      { label: "配速", value: `${formatPace(Number(value[0]))} /km`, color },
      { label: "心率", value: `${Number(value[1]).toFixed(0)} bpm`, color: CHART_COLORS.trend },
      { label: "距离", value: `${Number(value[2]).toFixed(1)} km`, color: CHART_COLORS.load }
    ];
  }

  if (items.length === 0) return null;
  const relatedSeriesIndexes = series
    .map((candidate, candidateIndex) => candidate.type === "scatter" && candidate.data?.[dataIndex] !== undefined ? candidateIndex : -1)
    .filter((candidateIndex) => candidateIndex >= 0);
  return {
    key: `scatter-${seriesIndex}-${dataIndex}`,
    heading,
    items,
    seriesIndexes: relatedSeriesIndexes,
    dataIndex,
    left,
    top
  };
}

function interactiveChartOption(option: echarts.EChartsOption, zoomState?: ChartZoomState): echarts.EChartsOption {
  const dataZoom = optionArray(option.dataZoom).map((zoom) => {
    if (!zoomState || zoomState.atEnd || typeof zoom !== "object" || zoom === null) return zoom;
    return {
      ...zoom,
      start: zoomState.start,
      end: zoomState.end,
      ...(zoomState.startValue !== undefined ? { startValue: zoomState.startValue } : {}),
      ...(zoomState.endValue !== undefined ? { endValue: zoomState.endValue } : {})
    };
  });
  return {
    ...option,
    tooltip: { ...(typeof option.tooltip === "object" && !Array.isArray(option.tooltip) ? option.tooltip : {}), show: false, triggerOn: "none" },
    dataZoom
  };
}

type ChartInitializer = typeof import("./chartRuntime").init;
const ChartEngineContext = createContext<ChartInitializer | null>(null);

function ChartCanvas({
  option,
  className = "",
  label,
  interaction,
  zoomKey = "default"
}: {
  option: echarts.EChartsOption;
  className?: string;
  label: string;
  interaction: ChartInteractionMode;
  zoomKey?: string;
}) {
  const initChart = useContext(ChartEngineContext);
  const ref = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ReturnType<ChartInitializer> | null>(null);
  const optionRef = useRef(option);
  const interactionRef = useRef(interaction);
  const zoomKeyRef = useRef(zoomKey);
  const zoomStatesRef = useRef(new Map<string, ChartZoomState>());
  const gestureRef = useRef<ChartGesture | null>(null);
  const pinnedRef = useRef(false);
  const selectionRef = useRef<ChartSelection | null>(null);
  const [selection, setSelection] = useState<ChartSelection | null>(null);
  const selectionId = useId();

  optionRef.current = option;
  interactionRef.current = interaction;
  zoomKeyRef.current = zoomKey;

  useEffect(() => {
    if (!ref.current || !initChart) return;
    const element = ref.current;
    const chart = initChart(element);
    chartRef.current = chart;

    const clearSelection = () => {
      const current = selectionRef.current;
      if (current) {
        current.seriesIndexes.forEach((seriesIndex) => chart.dispatchAction({ type: "downplay", seriesIndex, dataIndex: current.dataIndex }));
      }
      selectionRef.current = null;
      pinnedRef.current = false;
      setSelection(null);
    };

    const publishSelection = (nextSelection: ChartSelection | null) => {
      if (!nextSelection) return false;
      const previous = selectionRef.current;
      if (previous && previous.key !== nextSelection.key) {
        previous.seriesIndexes.forEach((seriesIndex) => chart.dispatchAction({ type: "downplay", seriesIndex, dataIndex: previous.dataIndex }));
      }
      nextSelection.seriesIndexes.forEach((seriesIndex) => chart.dispatchAction({ type: "highlight", seriesIndex, dataIndex: nextSelection.dataIndex }));
      selectionRef.current = nextSelection;
      setSelection(nextSelection);
      window.dispatchEvent(new CustomEvent("running-platform:chart-selection", { detail: { id: selectionId } }));
      return true;
    };

    const localPoint = (event: PointerEvent): [number, number] => {
      const bounds = element.getBoundingClientRect();
      return [event.clientX - bounds.left, event.clientY - bounds.top];
    };

    const selectionAt = (x: number, y: number): ChartSelection | null => {
      if (!chart.containPixel({ gridIndex: 0 }, [x, y])) return null;
      const currentOption = optionRef.current;
      const width = element.clientWidth;
      const height = element.clientHeight;
      const popoverLeft = Math.max(8, Math.min(x + 12, width - 292));
      const popoverTop = Math.max(8, Math.min(y + 12, height - 112));

      if (interactionRef.current === "category") {
        const axis = optionArray(currentOption.xAxis as InteractiveChartAxis | InteractiveChartAxis[] | undefined)[0];
        const axisData = axis?.data ?? [];
        const positions = axisData.map((axisValue) => {
          const pixel = chart.convertToPixel({ xAxisIndex: 0 }, axisValue);
          return typeof pixel === "number" ? pixel : Number.NaN;
        });
        const dataIndex = nearestPixelIndex(positions, x);
        return dataIndex < 0 ? null : categorySelection(currentOption, dataIndex, popoverLeft, popoverTop);
      }

      const series = optionArray(currentOption.series as InteractiveChartSeries | InteractiveChartSeries[] | undefined);
      let nearest: { seriesIndex: number; dataIndex: number; distance: number } | null = null;
      series.forEach((entry, seriesIndex) => {
        if (entry.type !== "scatter" || !entry.data) return;
        entry.data.forEach((dataItem, dataIndex) => {
          const value = chartDataValue(dataItem);
          if (!Array.isArray(value)) return;
          const pixel = chart.convertToPixel({ seriesIndex }, [Number(value[0]), Number(value[1])]);
          if (!Array.isArray(pixel) || !Number.isFinite(pixel[0]) || !Number.isFinite(pixel[1])) return;
          const distance = Math.hypot(pixel[0] - x, pixel[1] - y);
          if (!nearest || distance < nearest.distance) nearest = { seriesIndex, dataIndex, distance };
        });
      });
      if (!nearest) return null;
      const resolvedNearest = nearest as { seriesIndex: number; dataIndex: number; distance: number };
      return scatterSelection(currentOption, resolvedNearest.seriesIndex, resolvedNearest.dataIndex, popoverLeft, popoverTop);
    };

    const handlePointerDown = (event: PointerEvent) => {
      gestureRef.current = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        startX: event.clientX,
        startY: event.clientY,
        direction: "pending",
        ignore: event.pointerType === "touch" && event.clientX <= 20
      };
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "mouse") {
        if (pinnedRef.current || event.buttons !== 0) return;
        const [x, y] = localPoint(event);
        publishSelection(selectionAt(x, y));
        return;
      }

      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId || gesture.ignore) return;
      if (gesture.direction === "pending") {
        gesture.direction = classifyGestureDirection(event.clientX - gesture.startX, event.clientY - gesture.startY);
      }
      if (gesture.direction !== "horizontal") return;
      if (event.cancelable) event.preventDefault();
      const [x, y] = localPoint(event);
      publishSelection(selectionAt(x, y));
    };

    const handlePointerUp = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gestureRef.current = null;
      if (gesture.ignore || gesture.direction === "vertical") return;
      const [x, y] = localPoint(event);
      const nextSelection = gesture.direction === "pending" ? selectionAt(x, y) : selectionRef.current;
      if (nextSelection) {
        publishSelection(nextSelection);
        pinnedRef.current = true;
      } else if (gesture.direction === "pending") {
        clearSelection();
      }
    };

    const handlePointerLeave = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && !pinnedRef.current) clearSelection();
    };

    const handleSelectionFromAnotherChart = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string }>).detail;
      if (detail?.id !== selectionId) clearSelection();
    };

    const handleZoom = () => {
      const appliedOption = chart.getOption() as {
        dataZoom?: Array<{ start?: number; end?: number; startValue?: string | number; endValue?: string | number }>;
      };
      const zoom = appliedOption.dataZoom?.[0];
      if (typeof zoom?.start !== "number" || typeof zoom.end !== "number") return;
      zoomStatesRef.current.set(zoomKeyRef.current, {
        start: zoom.start,
        end: zoom.end,
        startValue: zoom.startValue,
        endValue: zoom.endValue,
        atEnd: zoom.end >= 99.5
      });
    };

    let resizeFrame = 0;
    const resize = () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        if (!chart.isDisposed() && element.clientWidth > 0 && element.clientHeight > 0) chart.resize();
      });
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(element);
    element.addEventListener("pointerdown", handlePointerDown);
    element.addEventListener("pointermove", handlePointerMove, { passive: false });
    element.addEventListener("pointerup", handlePointerUp);
    element.addEventListener("pointercancel", handlePointerUp);
    element.addEventListener("pointerleave", handlePointerLeave);
    window.addEventListener("running-platform:chart-selection", handleSelectionFromAnotherChart);
    window.addEventListener("resize", resize);
    chart.on("datazoom", handleZoom);
    return () => {
      element.removeEventListener("pointerdown", handlePointerDown);
      element.removeEventListener("pointermove", handlePointerMove);
      element.removeEventListener("pointerup", handlePointerUp);
      element.removeEventListener("pointercancel", handlePointerUp);
      element.removeEventListener("pointerleave", handlePointerLeave);
      window.removeEventListener("running-platform:chart-selection", handleSelectionFromAnotherChart);
      window.removeEventListener("resize", resize);
      resizeObserver.disconnect();
      cancelAnimationFrame(resizeFrame);
      chart.off("datazoom", handleZoom);
      chart.dispose();
      chartRef.current = null;
    };
  }, [initChart, selectionId]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const currentSelection = selectionRef.current;
    if (currentSelection) {
      currentSelection.seriesIndexes.forEach((seriesIndex) => chart.dispatchAction({ type: "downplay", seriesIndex, dataIndex: currentSelection.dataIndex }));
    }
    selectionRef.current = null;
    pinnedRef.current = false;
    setSelection(null);
    chart.setOption(interactiveChartOption(option, zoomStatesRef.current.get(zoomKey)), true);
  }, [initChart, option, zoomKey]);

  return (
    <div className={`chart-interaction-shell ${selection ? "has-selection" : ""}`}>
      <div className={`chart chart-interaction-surface ${className}`} ref={ref} role="img" aria-label={label} />
      {selection && (
        <div
          className="chart-selection-popover"
          style={{ left: selection.left, top: selection.top }}
          role="status"
          aria-live="polite"
        >
          <strong>{selection.heading}</strong>
          <span className="chart-selection-items">
            {selection.items.map((item) => (
              <span className="chart-selection-item" key={`${item.label}-${item.value}`}>
                <i style={{ backgroundColor: item.color }} />
                <small>{item.label}</small>
                <b>{item.value}</b>
              </span>
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

function useNarrowViewport() {
  const [isNarrow, setIsNarrow] = useState(() => (typeof window === "undefined" ? false : window.matchMedia("(max-width: 720px)").matches));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 720px)");
    const update = () => setIsNarrow(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, []);

  return isNarrow;
}

type ScientificChartMetric = {
  label: string;
  value: string;
  tone?: "primary" | "trend" | "neutral";
};

function ScientificChartHeading({
  title,
  description,
  metrics,
  actions
}: {
  title: string;
  description?: string;
  metrics: ScientificChartMetric[];
  actions?: ReactNode;
}) {
  return (
    <div className="science-chart-header">
      <div className="science-chart-title-row">
        <div className="science-chart-copy">
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
        {actions}
      </div>
      <div className="science-chart-metrics" aria-label={`${title}统计摘要`}>
        {metrics.map((metric) => (
          <span className={`science-chart-metric ${metric.tone ?? "neutral"}`} key={`${metric.label}-${metric.value}`}>
            <small>{metric.label}</small>
            <strong>{metric.value}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}

function RunTrendChart({ runs }: { runs: RunningRecord[] }) {
  const isNarrow = useNarrowViewport();
  const summary = useMemo(() => {
    const sorted = [...runs].sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());
    const latest = sorted[sorted.length - 1];
    const rolling = movingAverage(sorted.map((run) => run.avgPaceSecPerKm));
    return {
      count: sorted.length,
      latestPace: latest ? formatPace(latest.avgPaceSecPerKm) : "-",
      rollingPace: rolling.length > 0 ? formatPace(rolling[rolling.length - 1]) : "-"
    };
  }, [runs]);
  const option = useMemo<echarts.EChartsOption>(() => {
    const sorted = [...runs].sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());
    const dates = sorted.map(runLocalDate);
    const paces = sorted.map((run) => run.avgPaceSecPerKm);
    const paceAverage = movingAverage(paces);
    const distances = sorted.map((run) => run.distanceKm);
    const heartRates = sorted.map((run) => run.avgHeartRateBpm);
    const paceRange = paceAxis(paces);
    const distanceRange = valueAxis(distances, { min: 0, max: 15 }, 2, 6);
    const heartRateRange = valueAxis(heartRates, { min: 120, max: 180 }, 5, 20);

    return {
      aria: { enabled: true },
      animationDuration: 360,
      color: [CHART_COLORS.primary, CHART_COLORS.trend, CHART_COLORS.load, CHART_COLORS.heart],
      tooltip: chartTooltip({ trigger: "axis" }),
      legend: {
        top: 10,
        left: isNarrow ? 4 : 12,
        right: isNarrow ? 4 : undefined,
        type: "plain",
        itemGap: isNarrow ? 5 : 12,
        itemWidth: isNarrow ? 18 : 25,
        itemHeight: isNarrow ? 10 : 14,
        textStyle: { color: CHART_COLORS.label, fontSize: isNarrow ? 10 : 12 },
        data: ["实际配速", "3次移动平均", "单次距离", "平均心率"]
      },
      grid: isNarrow
        ? { top: 92, left: 42, right: 34, bottom: 68, containLabel: true }
        : { top: 70, left: 62, right: 162, bottom: 68, containLabel: true },
      dataZoom: xAxisZoom(dates.length, 8),
      xAxis: {
        type: "category",
        data: dates,
        boundaryGap: true,
        axisLine: scienceAxisLine,
        axisTick: scienceAxisTick,
        axisLabel: { ...scienceAxisLabel, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: [
        {
          type: "value",
          name: isNarrow ? "" : "配速 /km",
          nameLocation: "middle",
          nameGap: isNarrow ? 0 : 46,
          inverse: true,
          min: paceRange.min,
          max: paceRange.max,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { ...scienceAxisLabel, formatter: (value: number) => formatPace(value) },
          splitLine: scienceSplitLine
        },
        {
          type: "value",
          name: isNarrow ? "" : "距离 km",
          nameLocation: "middle",
          nameGap: isNarrow ? 0 : 50,
          position: "right",
          min: distanceRange.min,
          max: distanceRange.max,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { ...scienceAxisLabel, margin: 10 },
          splitLine: { show: false }
        },
        {
          type: "value",
          name: isNarrow ? "" : "心率 bpm",
          nameLocation: "middle",
          nameGap: isNarrow ? 0 : 52,
          position: "right",
          offset: isNarrow ? 0 : 82,
          min: heartRateRange.min,
          max: heartRateRange.max,
          axisLine: { show: false },
          axisLabel: { ...scienceAxisLabel, show: !isNarrow, margin: 10 },
          axisTick: { show: !isNarrow },
          splitLine: { show: false }
        }
      ],
      series: [
        {
          name: "实际配速",
          type: "line",
          data: paces,
          smooth: 0.38,
          smoothMonotone: "x",
          symbol: "circle",
          symbolSize: 7,
          lineStyle: { width: 2.4 },
          itemStyle: { borderColor: "#202022", borderWidth: 2 },
          z: 4,
          clip: true
        },
        {
          name: "3次移动平均",
          type: "line",
          data: paceAverage,
          smooth: 0.44,
          smoothMonotone: "x",
          lineStyle: { type: "dashed", width: 2.2 },
          symbol: "none",
          z: 3,
          clip: true
        },
        {
          name: "单次距离",
          type: "bar",
          yAxisIndex: 1,
          data: distances,
          barMaxWidth: 18,
          itemStyle: { opacity: 0.46, borderRadius: [2, 2, 0, 0] },
          z: 1,
          clip: true
        },
        {
          name: "平均心率",
          type: "line",
          yAxisIndex: 2,
          data: heartRates,
          smooth: 0.38,
          smoothMonotone: "x",
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { width: 1.8 },
          itemStyle: { borderColor: "#202022", borderWidth: 1.5 },
          z: 3,
          clip: true
        }
      ]
    };
  }, [runs, isNarrow]);

  return (
    <div className="chart-block">
      <ScientificChartHeading
        title="跑步表现趋势"
        metrics={[
          { label: "记录", value: `${summary.count} 次`, tone: "neutral" },
          { label: "最近配速", value: `${summary.latestPace} /km`, tone: "primary" },
          { label: "3次均值", value: `${summary.rollingPace} /km`, tone: "trend" }
        ]}
      />
      <ChartCanvas
        option={option}
        className="run-trend-chart"
        label="跑步配速、移动平均、单次距离与平均心率趋势图"
        interaction="category"
      />
    </div>
  );
}

function WeightRelationChart({ runs, weights }: { runs: RunningRecord[]; weights: WeightRecord[] }) {
  const isNarrow = useNarrowViewport();
  const summary = useMemo(() => {
    const matched = runs
      .map((run) => {
        const weight = nearestWeight(run, weights);
        return weight ? { weight: weight.weightKg, pace: run.avgPaceSecPerKm, heartRate: run.avgHeartRateBpm } : null;
      })
      .filter((item): item is { weight: number; pace: number; heartRate: number } => Boolean(item));
    return {
      count: matched.length,
      paceCorrelation: pearsonCoefficient(matched.map((item) => [item.weight, item.pace])),
      heartCorrelation: pearsonCoefficient(matched.map((item) => [item.weight, item.heartRate]))
    };
  }, [runs, weights]);
  const option = useMemo<echarts.EChartsOption>(() => {
    const sorted = [...runs].sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());
    const paces = sorted.map((run) => run.avgPaceSecPerKm);
    const heartRates = sorted.map((run) => run.avgHeartRateBpm);
    const sortedWeights = [...weights].sort((a, b) => a.date.localeCompare(b.date));
    const weightValues = sortedWeights.map((weight) => weight.weightKg);
    const paceRange = paceAxis(paces);
    const weightRange = valueAxis(weightValues, { min: 65, max: 105 }, 2, 12);
    const heartRateRange = valueAxis(heartRates, { min: 120, max: 180 }, 5, 20);
    const weightPaceScatter = sorted
      .map((run) => {
        const weight = nearestWeight(run, weights);
        return weight
          ? [weight.weightKg, run.avgPaceSecPerKm, run.distanceKm, runLocalDate(run), run.avgHeartRateBpm]
          : null;
      })
      .filter(Boolean);
    const weightHeartRateScatter = sorted
      .map((run) => {
        const weight = nearestWeight(run, weights);
        return weight
          ? [weight.weightKg, run.avgHeartRateBpm, run.distanceKm, runLocalDate(run), run.avgPaceSecPerKm]
          : null;
      })
      .filter(Boolean);

    return {
      aria: { enabled: true },
      animationDuration: 360,
      color: [CHART_COLORS.heart, CHART_COLORS.violet],
      tooltip: chartTooltip(),
      legend: {
        top: 10,
        left: 12,
        itemGap: isNarrow ? 8 : 14,
        textStyle: { color: CHART_COLORS.label, fontSize: isNarrow ? 10 : 12 },
        data: ["体重-配速", "体重-心率"]
      },
      grid: isNarrow
        ? { top: 64, left: 42, right: 38, bottom: 68, containLabel: true }
        : { top: 64, left: 62, right: 86, bottom: 68, containLabel: true },
      dataZoom: xValueZoom(),
      xAxis: {
        type: "value",
        name: "体重 kg",
        nameLocation: "middle",
        nameGap: isNarrow ? 24 : 32,
        min: weightRange.min,
        max: weightRange.max,
        axisLine: scienceAxisLine,
        axisTick: scienceAxisTick,
        axisLabel: scienceAxisLabel,
        splitLine: { lineStyle: { color: CHART_COLORS.grid, type: "dashed" } }
      },
      yAxis: [
        {
          type: "value",
          name: isNarrow ? "" : "配速 /km",
          nameLocation: "middle",
          nameGap: isNarrow ? 0 : 46,
          inverse: true,
          min: paceRange.min,
          max: paceRange.max,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { ...scienceAxisLabel, formatter: (value: number) => formatPace(value) },
          splitLine: scienceSplitLine
        },
        {
          type: "value",
          name: isNarrow ? "" : "心率 bpm",
          nameLocation: "middle",
          nameGap: isNarrow ? 0 : 48,
          position: "right",
          min: heartRateRange.min,
          max: heartRateRange.max,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: scienceAxisLabel,
          splitLine: { show: false }
        }
      ],
      series: [
        {
          name: "体重-配速",
          type: "scatter",
          data: weightPaceScatter,
          symbolSize: (value: number[]) => Math.max(8, Math.min(24, value[2] * 1.5)),
          itemStyle: { opacity: 0.78, borderColor: "#202022", borderWidth: 1.5 },
          clip: true
        },
        {
          name: "体重-心率",
          type: "scatter",
          yAxisIndex: 1,
          data: weightHeartRateScatter,
          symbolSize: (value: number[]) => Math.max(8, Math.min(24, value[2] * 1.5)),
          itemStyle: { opacity: 0.7, borderColor: "#202022", borderWidth: 1.5 },
          clip: true
        }
      ]
    };
  }, [runs, weights, isNarrow]);

  return (
    <div className="chart-block">
      <ScientificChartHeading
        title="体重与跑步表现"
        description="匹配跑步日前后 3 天内最近体重；点越大代表单次距离越长。"
        metrics={[
          { label: "配对样本", value: `${summary.count} 次`, tone: "neutral" },
          { label: "体重-配速", value: formatCorrelation(summary.paceCorrelation), tone: "primary" },
          { label: "体重-心率", value: formatCorrelation(summary.heartCorrelation), tone: "trend" }
        ]}
      />
      <ChartCanvas
        option={option}
        className="relation-chart"
        label="体重与跑步配速、平均心率关系散点图"
        interaction="scatter"
      />
    </div>
  );
}

function PaceHeartChart({ runs }: { runs: RunningRecord[] }) {
  const summary = useMemo(() => {
    const points = runs
      .filter((run) => Number.isFinite(run.avgPaceSecPerKm) && Number.isFinite(run.avgHeartRateBpm))
      .map((run): [number, number] => [run.avgPaceSecPerKm, run.avgHeartRateBpm]);
    return { count: points.length, correlation: pearsonCoefficient(points) };
  }, [runs]);
  const option = useMemo<echarts.EChartsOption>(() => {
    const sorted = [...runs].sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());
    const paces = sorted.map((run) => run.avgPaceSecPerKm);
    const heartRates = sorted.map((run) => run.avgHeartRateBpm);
    const paceRange = paceAxis(paces);
    const heartRateRange = valueAxis(heartRates, { min: 120, max: 180 }, 5, 20);
    const paceHeartScatter = sorted
      .map((run) => {
        if (!Number.isFinite(run.avgPaceSecPerKm) || !Number.isFinite(run.avgHeartRateBpm)) return null;
        return [run.avgPaceSecPerKm, run.avgHeartRateBpm, run.distanceKm, runLocalDate(run)];
      })
      .filter((item): item is [number, number, number, string] => Boolean(item));
    const paceHeartLine = simpleRegressionLine(
      paceHeartScatter.map(([pace, heartRate]) => [pace, heartRate]),
      0,
      1
    );

    return {
      aria: { enabled: true },
      animationDuration: 360,
      color: [CHART_COLORS.primary, CHART_COLORS.trend],
      tooltip: chartTooltip(),
      legend: {
        top: 10,
        left: 12,
        textStyle: { color: CHART_COLORS.label, fontSize: 12 },
        data: ["配速-心率", "线性趋势"]
      },
      grid: { top: 64, left: 62, right: 52, bottom: 68, containLabel: true },
      dataZoom: xValueZoom(),
      xAxis: {
        type: "value",
        name: "配速 /km",
        nameLocation: "middle",
        nameGap: 32,
        min: paceRange.min,
        max: paceRange.max,
        axisLine: scienceAxisLine,
        axisTick: scienceAxisTick,
        axisLabel: { ...scienceAxisLabel, formatter: (value: number) => formatPace(value) },
        splitLine: { lineStyle: { color: CHART_COLORS.grid, type: "dashed" } }
      },
      yAxis: {
        type: "value",
        name: "心率 bpm",
        nameLocation: "middle",
        nameGap: 46,
        min: heartRateRange.min,
        max: heartRateRange.max,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: scienceAxisLabel,
        splitLine: scienceSplitLine
      },
      series: [
        {
          name: "配速-心率",
          type: "scatter",
          data: paceHeartScatter,
          symbolSize: (value: number[]) => Math.max(8, Math.min(24, value[2] * 1.5)),
          itemStyle: { opacity: 0.78, borderColor: "#202022", borderWidth: 1.5 },
          clip: true
        },
        {
          name: "线性趋势",
          type: "line",
          data: paceHeartLine,
          symbol: "none",
          lineStyle: { type: "dashed", width: 2.2 },
          clip: true
        }
      ]
    };
  }, [runs]);

  return (
    <div className="chart-block">
      <ScientificChartHeading
        title="配速与心率"
        description="用于观察相近配速下心率是否下降；点越大代表单次距离越长。"
        metrics={[
          { label: "有效样本", value: `${summary.count} 次`, tone: "neutral" },
          { label: "Pearson 相关", value: formatCorrelation(summary.correlation), tone: "primary" }
        ]}
      />
      <ChartCanvas
        option={option}
        className="scatter-chart"
        label="平均配速与平均心率关系散点图和线性趋势"
        interaction="scatter"
      />
    </div>
  );
}

function VolumeChart({ runs }: { runs: RunningRecord[] }) {
  const [volumeMode, setVolumeMode] = useState<VolumeChartMode>("weekly");
  const summary = useMemo(() => {
    const data = volumeMode === "weekly" ? weeklyMileage(runs) : monthlyMileage(runs);
    const latest = data[data.length - 1];
    return {
      count: data.length,
      distance: latest?.distanceKm ?? 0,
      longest: latest?.longestDistanceKm ?? 0
    };
  }, [runs, volumeMode]);
  const option = useMemo<echarts.EChartsOption>(() => {
    const sorted = [...runs].sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());
    const monthly = monthlyMileage(sorted);
    const weekly = weeklyMileage(sorted);
    const volumeData = volumeMode === "weekly" ? weekly : monthly;
    const volumeLabels = volumeData.map((item) => ("week" in item ? item.week : item.month));
    const volumeLabel = volumeMode === "weekly" ? "周跑量" : "月跑量";
    const volumeLongestLabel = volumeMode === "weekly" ? "周内最长单次" : "月内最长单次";
    const volumeDistanceRange = valueAxis(
      [...volumeData.map((item) => item.distanceKm), ...volumeData.map((item) => item.longestDistanceKm)],
      volumeMode === "weekly" ? { min: 0, max: 40 } : { min: 0, max: 80 },
      volumeMode === "weekly" ? 5 : 10,
      volumeMode === "weekly" ? 20 : 30
    );

    return {
      aria: { enabled: true },
      animationDuration: 360,
      color: [CHART_COLORS.trend, CHART_COLORS.primary],
      tooltip: chartTooltip({ trigger: "axis" }),
      legend: {
        top: 10,
        left: 12,
        textStyle: { color: CHART_COLORS.label, fontSize: 12 },
        data: [volumeLabel, volumeLongestLabel]
      },
      grid: { top: 64, left: 62, right: 52, bottom: 68, containLabel: true },
      dataZoom: xAxisZoom(volumeLabels.length, 6),
      xAxis: {
        type: "category",
        data: volumeLabels,
        axisLine: scienceAxisLine,
        axisTick: scienceAxisTick,
        axisLabel: { ...scienceAxisLabel, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: {
        type: "value",
        name: `${volumeLabel} km`,
        nameLocation: "middle",
        nameGap: 44,
        min: volumeDistanceRange.min,
        max: volumeDistanceRange.max,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: scienceAxisLabel,
        splitLine: scienceSplitLine
      },
      series: [
        {
          name: volumeLabel,
          type: "bar",
          data: volumeData.map((item) => Number(item.distanceKm.toFixed(1))),
          barMaxWidth: 28,
          itemStyle: { borderRadius: [3, 3, 0, 0], opacity: 0.88 },
          clip: true
        },
        {
          name: volumeLongestLabel,
          type: "line",
          data: volumeData.map((item) => Number(item.longestDistanceKm.toFixed(1))),
          smooth: 0.18,
          symbolSize: 7,
          lineStyle: { width: 2.2 },
          itemStyle: { borderColor: "#202022", borderWidth: 2 },
          clip: true
        }
      ]
    };
  }, [runs, volumeMode]);

  return (
    <div className="chart-block volume-chart-block">
      <ScientificChartHeading
        title={volumeMode === "weekly" ? "周跑量" : "月跑量"}
        metrics={[
          { label: "统计周期", value: `${summary.count} 个`, tone: "neutral" },
          { label: "最近跑量", value: `${summary.distance.toFixed(1)} km`, tone: "trend" },
          { label: "最长单次", value: `${summary.longest.toFixed(1)} km`, tone: "primary" }
        ]}
        actions={
          <div className="chart-volume-tabs" aria-label="跑量图切换">
            <button type="button" className={volumeMode === "weekly" ? "active" : ""} onClick={() => setVolumeMode("weekly")}>
              周跑量
            </button>
            <button type="button" className={volumeMode === "monthly" ? "active" : ""} onClick={() => setVolumeMode("monthly")}>
              月跑量
            </button>
          </div>
        }
      />
      <ChartCanvas
        option={option}
        className="volume-chart"
        label={`${volumeMode === "weekly" ? "周" : "月"}跑量与周期内最长单次距离趋势图`}
        interaction="category"
        zoomKey={volumeMode}
      />
    </div>
  );
}

function WeightTrendChart({ weights }: { weights: WeightRecord[] }) {
  const summary = useMemo(() => {
    const sorted = [...weights].sort((a, b) => a.date.localeCompare(b.date));
    const first = sorted[0];
    const latest = sorted[sorted.length - 1];
    const change = first && latest ? latest.weightKg - first.weightKg : 0;
    return { count: sorted.length, latest: latest?.weightKg ?? 0, change };
  }, [weights]);
  const option = useMemo<echarts.EChartsOption>(() => {
    const sortedWeights = [...weights].sort((a, b) => a.date.localeCompare(b.date));
    const weightDates = sortedWeights.map((weight) => weight.date);
    const weightValues = sortedWeights.map((weight) => weight.weightKg);
    const weightRange = valueAxis(weightValues, { min: 65, max: 105 }, 2, 12);

    return {
      aria: { enabled: true },
      animationDuration: 360,
      color: [CHART_COLORS.primary],
      tooltip: chartTooltip({ trigger: "axis" }),
      legend: { top: 10, left: 12, textStyle: { color: CHART_COLORS.label, fontSize: 12 }, data: ["体重"] },
      grid: { top: 64, left: 62, right: 52, bottom: 68, containLabel: true },
      dataZoom: xAxisZoom(weightDates.length, 10),
      xAxis: {
        type: "category",
        data: weightDates,
        boundaryGap: false,
        axisLine: scienceAxisLine,
        axisTick: scienceAxisTick,
        axisLabel: { ...scienceAxisLabel, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: {
        type: "value",
        name: "体重 kg",
        nameLocation: "middle",
        nameGap: 46,
        min: weightRange.min,
        max: weightRange.max,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: scienceAxisLabel,
        splitLine: scienceSplitLine
      },
      series: [
        {
          name: "体重",
          type: "line",
          data: weightValues,
          smooth: false,
          symbol: "circle",
          symbolSize: 7,
          lineStyle: { width: 2.3 },
          itemStyle: { borderColor: "#202022", borderWidth: 2 },
          areaStyle: { color: "rgba(50, 217, 242, 0.12)" },
          clip: true
        }
      ]
    };
  }, [weights]);

  return (
    <div className="chart-block">
      <ScientificChartHeading
        title="体重趋势"
        description="展示原始体重记录，不计算移动平均。"
        metrics={[
          { label: "记录", value: `${summary.count} 条`, tone: "neutral" },
          { label: "最近体重", value: `${summary.latest.toFixed(1)} kg`, tone: "primary" },
          {
            label: "区间变化",
            value: `${summary.change > 0 ? "+" : ""}${summary.change.toFixed(1)} kg`,
            tone: summary.change <= 0 ? "trend" : "neutral"
          }
        ]}
      />
      <ChartCanvas
        option={option}
        className="weight-trend-chart"
        label="按日期排列的体重原始记录趋势图"
        interaction="category"
      />
    </div>
  );
}

type ResearchView = "run" | "volume" | "heart" | "weight" | "relation";

function TrainingTrends({ runs, weights }: { runs: RunningRecord[]; weights: WeightRecord[] }) {
  const [view, setView] = useState<ResearchView>(runs.length ? "run" : "weight");
  const [runtime, setRuntime] = useState<{ init: ChartInitializer } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void import("./chartRuntime").then(
      (engine) => { if (!cancelled) setRuntime(engine); },
      () => { if (!cancelled) setFailed(true); }
    );
    return () => { cancelled = true; };
  }, []);

  if (failed) return <p className="empty-chart" role="alert">趋势图加载失败，请刷新页面重试。记录仍可正常查看。</p>;
  if (!runtime) return <p className="empty-chart" role="status">正在加载趋势图…</p>;

  const choices: Array<{ key: ResearchView; label: string }> = [];
  if (runs.length) choices.push({ key: "run", label: "配速趋势" }, { key: "volume", label: "跑量" }, { key: "heart", label: "配速与心率" });
  if (weights.length) choices.push({ key: "weight", label: "体重" });
  if (runs.length && weights.length) choices.push({ key: "relation", label: "体重与表现" });
  const selected = choices.some((choice) => choice.key === view) ? view : choices[0]?.key;
  return (
    <ChartEngineContext.Provider value={runtime.init}>
      <div className="chart-volume-tabs training-chart-controls" role="group" aria-label="选择趋势图">
        {choices.map(({ key, label }) => (
          <button key={key} type="button" className={selected === key ? "active" : ""} aria-pressed={selected === key} onClick={() => setView(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="research-chart">
        {selected === "run" && <RunTrendChart runs={runs} />}
        {selected === "volume" && <VolumeChart runs={runs} />}
        {selected === "heart" && <PaceHeartChart runs={runs} />}
        {selected === "weight" && <WeightTrendChart weights={weights} />}
        {selected === "relation" && <WeightRelationChart runs={runs} weights={weights} />}
      </div>
    </ChartEngineContext.Provider>
  );
}

function clarifyAiText(value: string): string {
  return value.replace(/PA\s*数据/gi, "跑步表现分析数据");
}

function AiInsightList({ items }: { items: AiDeepAnalysis["metricConflicts"] }) {
  if (items.length === 0) return null;
  return (
    <div className="ai-signal-list">
      {items.slice(0, 6).map((item, index) => (
        <details key={`${item.title}-${index}`}>
          <summary>
            <span>{item.severity === "critical" ? "高风险" : item.severity === "warning" ? "需留意" : "观察"}</span>
            <strong>{item.title}</strong>
          </summary>
          <p>{clarifyAiText(item.detail)}</p>
          {item.evidence ? <small>依据：{clarifyAiText(item.evidence)}</small> : null}
        </details>
      ))}
    </div>
  );
}

function FlashAnalysisContent({ analysis }: { analysis: AiPredictionAnalysis }) {
  return (
    <>
      <div className="ai-summary-grid">
        <article><span>综合结论</span><p>{clarifyAiText(analysis.summary)}</p></article>
        <article><span>近期能力趋势</span><p>{clarifyAiText(analysis.recentTrend)}</p></article>
      </div>
      <AiInsightList items={[...analysis.anomalies, ...analysis.risks].slice(0, 4)} />
      <details className="ai-adjustment-details">
        <summary><span>查看算法基线、Flash 调整与依据</span><strong>{signedPercent(analysis.appliedAdjustmentPercent)}</strong></summary>
        <div className="ai-adjustment-metrics">
          <div><span>算法基线</span><strong>{formatDuration(analysis.algorithmPredictionSec)}</strong></div>
          <div><span>Flash 综合预测</span><strong>{formatDuration(analysis.aiPredictionSec)}</strong></div>
          <div><span>动态区间</span><strong>{formatDuration(analysis.dynamicRangeSec.optimistic)} - {formatDuration(analysis.dynamicRangeSec.conservative)}</strong></div>
        </div>
        <p>{clarifyAiText(analysis.predictionExplanation)}</p>
        {analysis.adjustmentStatus === "rejected-outside-range" ? <p className="ai-boundary-note">Flash 建议超出当前证据区间，数值调整未采用。</p> : null}
        {analysis.evidence.length > 0 ? (
          <div className="ai-evidence-list">{analysis.evidence.map((item) => <p key={`${item.metric}-${item.value}`}><strong>{item.metric} · {item.value}</strong><span>{item.impact}</span></p>)}</div>
        ) : null}
      </details>
    </>
  );
}

function ProAnalysisContent({ analysis }: { analysis: AiDeepAnalysis }) {
  return (
    <>
      <div className="ai-summary-grid pro-summary-grid">
        <article><span>综合结论</span><p>{clarifyAiText(analysis.overview)}</p></article>
        <article><span>能力演变</span><p>{clarifyAiText(analysis.capabilityEvolution)}</p></article>
      </div>
      <AiInsightList items={[...analysis.metricConflicts, ...analysis.riskCauses]} />
      <details className="ai-adjustment-details" open>
        <summary><span>预测调整与依据</span><strong>{signedPercent(analysis.appliedAdjustmentPercent)}</strong></summary>
        <div className="ai-adjustment-metrics">
          <div><span>算法基线</span><strong>{formatDuration(analysis.flashPredictionSec)}</strong></div>
          <div><span>智能预测</span><strong>{formatDuration(analysis.aiPredictionSec)}</strong></div>
          <div><span>动态区间</span><strong>{formatDuration(analysis.dynamicRangeSec.optimistic)} - {formatDuration(analysis.dynamicRangeSec.conservative)}</strong></div>
        </div>
        <p>{clarifyAiText(analysis.predictionExplanation)}</p>
        {analysis.adjustmentStatus === "rejected-outside-range" ? <p className="ai-boundary-note">建议超出本地算法动态区间，本次调整未采用。</p> : null}
        {analysis.evidence.length > 0 ? (
          <div className="ai-evidence-list">{analysis.evidence.map((item) => <p key={`${item.metric}-${item.value}`}><strong>{item.metric} · {item.value}</strong><span>{item.impact}</span></p>)}</div>
        ) : null}
      </details>
    </>
  );
}

function formatKilometerRange(range: { min: number; max: number }): string {
  return range.min === range.max ? `${range.min} km` : `${range.min}-${range.max} km`;
}

function TrainingPlanContent({ analysis }: { analysis: AiDeepAnalysis }) {
  if (!analysis.trainingPlan.length) return null;
  const remaining = analysis.trainingPlanDaysRemaining === null ? "" : ` · 距比赛 ${analysis.trainingPlanDaysRemaining} 天`;
  return (
    <section className="pro-training-plan" aria-label="下一步训练计划">
      <div className="pro-training-plan-heading">
        <div><span>下一步训练计划</span><small>{analysis.trainingPlanTargetDate ? `从 ${analysis.trainingPlanStartDate} 到 ${analysis.trainingPlanTargetDate}${remaining}` : `从 ${analysis.trainingPlanStartDate} 起的 6 周能力建设路线`}</small></div>
        <i>按周执行</i>
      </div>
      <div className="pro-training-week-list">
        {analysis.trainingPlan.map((week) => (
          <article key={`${week.label}-${week.startDate}`}>
            <header><strong>{week.label}</strong><span>{week.startDate} 至 {week.endDate}</span></header>
            <div className="pro-training-week-metrics">
              <p><span>周跑量</span><strong>{formatKilometerRange(week.weeklyDistanceKm)}</strong></p>
              <p><span>跑步次数</span><strong>{week.sessionsPerWeek} 次</strong></p>
              <p><span>长跑</span><strong>{formatKilometerRange(week.longRunKm)}</strong></p>
            </div>
            <dl>
              <div><dt>关键训练</dt><dd>{clarifyAiText(week.keySession)}</dd></div>
              <div><dt>轻松跑</dt><dd>{clarifyAiText(week.easyRunFocus)}</dd></div>
              <div><dt>恢复安排</dt><dd>{clarifyAiText(week.recovery)}</dd></div>
              <details className="plan-adjustment-reason"><summary>调整理由</summary><p>{clarifyAiText(week.adjustmentReason)}</p></details>
            </dl>
          </article>
        ))}
      </div>
    </section>
  );
}

function FlashTrainingPlanContent({ recommendations, warnings }: { recommendations: string[]; warnings: string[] }) {
  if (!recommendations.length) return null;
  return (
    <section className="pro-training-plan flash-training-plan" aria-label="下一步训练计划">
      <div className="pro-training-plan-heading">
        <div><span>下一步训练计划</span><small>Flash 基础版 · 生成 Pro 后会替换为按周计划</small></div>
        <i>基础版</i>
      </div>
      <div className="coach-recommendations">
        {recommendations.map((item, index) => <div key={item}><span>建议 {index + 1}</span><p>{clarifyAiText(item)}</p></div>)}
      </div>
      {warnings.length > 0 ? <div className="coach-warning-list">{warnings.map((item) => <p key={item}>{item}</p>)}</div> : null}
    </section>
  );
}

function DeepPromptEditor({
  id,
  value,
  savedValue,
  saving,
  error,
  onChange,
  onSave,
  showSystemGuidance = false
}: {
  id: string;
  value: string;
  savedValue: string;
  saving: boolean;
  error: string;
  onChange: (value: string) => void;
  onSave: () => Promise<void>;
  showSystemGuidance?: boolean;
}) {
  const dirty = value.trim() !== savedValue;
  return (
    <div className="deep-prompt-editor">
      <label htmlFor={id}>个性化分析提示词 <span>可选 · 账户内同步</span></label>
      <textarea
        id={id}
        value={value}
        maxLength={1000}
        rows={3}
        onChange={(event) => onChange(event.target.value)}
        placeholder="例如：重点关注半程马拉松耐力，训练建议以每周跑 4 次为前提，表达直接一些。"
      />
      <div className="deep-prompt-meta">
        <span>{value.length}/1000 · 影响智能建议重点，不能绕过安全规则</span>
        <button type="button" className="ghost-button small-button" disabled={!dirty || saving} onClick={() => void onSave().catch(() => undefined)}>
          {saving ? "保存并分析中..." : dirty ? "保存并重新分析" : "已保存"}
        </button>
      </div>
      {showSystemGuidance ? (
        <details className="system-prompt-details" open>
          <summary>内置训练计划提示词 <span>每次智能分析都会使用</span></summary>
          <p>以下规则由系统固定附加；上方内容是你可自行补充的个性化偏好。</p>
          <pre>{TRAINING_PLAN_SYSTEM_GUIDANCE}</pre>
        </details>
      ) : null}
      {error ? <p className="target-error">{error}</p> : null}
    </div>
  );
}

function PredictionPanel({
  prediction,
  mode,
  backtest,
  deepseekConfigured,
  aiAnalysis,
  deepAnalysis,
  aiLoading,
  deepLoading,
  deepPhase,
  deepElapsedSeconds,
  aiError,
  deepError,
  proCacheStatus,
  deepPrompt,
  savedDeepPrompt,
  promptSaving,
  promptError,
  onDeepPromptChange,
  onSaveDeepPrompt,
  onRequestDeepAnalysis, onRetryAi
}: {
  prediction: PredictionResult | null;
  mode: PredictionMode;
  backtest: PredictionBacktestResult;
  deepseekConfigured: boolean;
  aiAnalysis: AiPredictionAnalysis | null;
  deepAnalysis: AiDeepAnalysis | null;
  aiLoading: boolean;
  deepLoading: boolean;
  deepPhase: "preparing" | "analyzing" | "finalizing";
  deepElapsedSeconds: number;
  aiError: string;
  deepError: string;
  proCacheStatus: ProCacheStatus;
  deepPrompt: string;
  savedDeepPrompt: string;
  promptSaving: boolean;
  promptError: string;
  onDeepPromptChange: (value: string) => void;
  onSaveDeepPrompt: () => Promise<void>;
  onRequestDeepAnalysis: (force?: boolean) => void;
  onRetryAi:()=>void;
}) {
  const [backtestPage,setBacktestPage]=useState(1);
  const [backtestOpen, setBacktestOpen] = useState(false);

  function expandBacktestHistory() {setBacktestPage(1);setBacktestOpen(true);}
  function collapseBacktestHistory() {setBacktestOpen(false);}

  if (!prediction) {
    return <div className="panel muted-panel">等待预测数据...</div>;
  }
  const primaryLabel =
    mode === "distance-date" ? "距离达成日期" : mode === "finish-date" ? "预计达标日期" : "预计最快完赛";
  const primaryValue =
    mode === "distance-date"
      ? prediction.achievedTargetDate
        ? `已于 ${prediction.achievedTargetDate} 达成`
        : prediction.predictedDistanceDate ?? "-"
      : mode === "finish-date"
        ? prediction.predictedGoalFinishDate ?? "-"
        : prediction.predictedFinishSecAtTargetDate
          ? formatDuration(prediction.predictedFinishSecAtTargetDate)
          : "-";
  const vdotRange = prediction.vdotModel.range;
  const vdotRangeText = vdotRange ? `${vdotRange.min.toFixed(1)}-${vdotRange.max.toFixed(1)}` : "-";
  const vdotFinishText = prediction.vdotPredictedFinishRangeSec
    ? `${formatDuration(prediction.vdotPredictedFinishRangeSec.fastest)} - ${formatDuration(prediction.vdotPredictedFinishRangeSec.conservative)}`
    : "-";
  const smart = prediction.smartPrediction;
  const smartConfidence = smart
    ? `${smart.confidence === "high" ? "高" : smart.confidence === "medium" ? "中" : "低"}可信 · ${smart.confidenceScore}/100`
    : "数据不足";
  const smartFinishText = deepAnalysis
    ? formatDuration(deepAnalysis.aiPredictionSec)
    : aiAnalysis
      ? formatDuration(aiAnalysis.aiPredictionSec)
      : smart
        ? formatDuration(smart.predictedFinishSec)
        : vdotFinishText;
  const coveragePercent = prediction.targetDistanceKm > 0
    ? Math.min(100, Math.round((prediction.longestDistanceKm / prediction.targetDistanceKm) * 100))
    : 0;
  const currentMarkerPosition = Math.min(96, Math.max(5, coveragePercent));
  const loadFactor = smart?.factors.find((factor) => factor.key === "training-load");
  const loadMatch = loadFactor?.detail.match(/最近 7 天负荷\s*([\d.]+).*?负荷比\s*([\d.]+)/);
  const loadSummary = loadMatch
    ? `${loadMatch[1]} · 比值 ${loadMatch[2]}`
    : loadFactor
      ? signedPercent(loadFactor.impactPercent)
      : "数据不足";
  const smartError = backtest.smartMetrics?.meanAbsolutePercentageError ?? null;
  const vdotError = backtest.vdotMetrics?.meanAbsolutePercentageError ?? null;
  const improvement = backtest.smartImprovementPercent;
  const errorScale = Math.max(vdotError ?? 0, smartError ?? 0, 1);
  const actionable = prediction.recommendations.filter((item) => /训练|跑量|节奏|长距离|恢复|配速|距离/.test(item));
  const flashTrainingRecommendations = [...new Set([
    ...(aiAnalysis?.recommendations.map((item) => item.title) ?? []),
    ...actionable,
    ...prediction.recommendations
  ])].slice(0, 3);
  const confidenceLabel = smart
    ? smart.confidence === "high"
      ? "高可信"
      : smart.confidence === "medium"
        ? "中可信"
        : "低可信"
    : "数据不足";
  const deepPhaseIndex = deepPhase === "preparing" ? 0 : deepPhase === "analyzing" ? 1 : 2;
  const deepPhaseLabels = ["准备数据", "智能分析中", "整理结果"];
  const backtestEntries = [...backtest.entries].reverse();
  const latestBacktestEntries = backtestEntries.slice(0, 3);
  const historyBacktestEntries = backtestEntries.slice(latestBacktestEntries.length);
  const totalBacktestPages = Math.max(1, Math.ceil(historyBacktestEntries.length / 5));
  const safeBacktestPage = Math.min(backtestPage, totalBacktestPages);
  const backtestIsOpen = backtestOpen;
  const showHistoryBacktestEntries = backtestOpen;
  return (
    <section className="panel prediction-panel prediction-fusion-panel">
      <div className="prediction-core">
        <div className="prediction-core-main">
          <div className="prediction-forecast">
            <div>
              <span>{prediction.targetDistanceKm.toFixed(1)} km 参考完赛时间</span>
              <strong>{smartFinishText === "-" ? "数据不足" : smartFinishText}</strong>{smart && <small>参考完赛范围：{formatDuration(smart.rangeSec.optimistic)} – {formatDuration(smart.rangeSec.conservative)}</small>}{!smart && prediction.vdotPredictedFinishRangeSec && <small>VDOT 参考范围：{vdotFinishText}</small>}
              <small>{primaryLabel}：{primaryValue}</small>
            </div>
            <div className="prediction-target-summary">
              <span>目标距离</span>
              <strong>{prediction.targetDistanceKm.toFixed(1)} km</strong>
              <small>当前最长 {prediction.longestDistanceKm.toFixed(1)} km</small>
            </div>
          </div>
          {prediction.warnings.length > 0 && (
            <div className="prediction-warnings" role="note" aria-label="预测提示">
              {prediction.warnings.map((warning) => <p key={warning}>{warning}</p>)}
            </div>
          )}
          <details className="c1-disclosure c1-key-metrics"><summary>预测依据</summary><div className="prediction-key-metrics">
            <div><span>速度能力</span><strong>VDOT {vdotRangeText}</strong></div>
            <div><span>距离准备</span><strong>目标覆盖 {coveragePercent}%</strong></div>
            <div>
              <span>近期负荷</span>
              <strong>{loadSummary}</strong>
              {loadFactor && <small>{signedPercent(loadFactor.impactPercent)} 调整</small>}
            </div>
            <div>
              <span>历史回测</span>
              <strong>{smartError === null ? "数据不足" : `误差 ${smartError.toFixed(1)}%`}</strong>
              {improvement !== null && <small>{improvement<0?"误差上升":"改善"} {Math.abs(improvement).toFixed(1)}%</small>}
            </div>
          </div></details>
        </div>
        <div className="prediction-confidence" aria-label={`模型可信度 ${smart?.confidenceScore ?? 0} 分，${confidenceLabel}`}>
          <div className="prediction-confidence-ring">
            <svg viewBox="0 0 44 44" aria-hidden="true">
              <circle className="confidence-track" cx="22" cy="22" r="18" pathLength="100" />
              <circle
                className="confidence-value"
                cx="22"
                cy="22"
                r="18"
                pathLength="100"
                style={{ strokeDasharray: `${smart?.confidenceScore ?? 0} 100` }}
              />
            </svg>
            <strong>{smart?.confidenceScore ?? "-"}</strong>
          </div>
          <span>模型可信度 / 100</span>
          <small>{confidenceLabel}</small>
          {smart && smart.calibrationSampleCount > 0 && <small>个人模型强度 {Math.round(smart.calibrationStrengthPercent)}%</small>}
        </div>
      </div>

      <details className="c1-disclosure c1-prediction-detail">
        <summary><span>智能训练建议</span>{(deepLoading || aiLoading) && <span className="c1-detail-hint">分析中</span>}</summary>
        <section className="ai-analysis-sheet" aria-live="polite">
        <div className="prediction-section-heading compact-heading">
          <div>
            <h3>智能训练建议</h3>
          </div>
          {deepLoading ? (
            <i className="ai-model-badge pro-badge">智能分析中</i>
          ) : deepAnalysis ? (
            <i className="ai-model-badge pro-badge">{deepAnalysis.cached ? "已保存" : "已更新"}</i>
          ) : aiAnalysis ? (
            <i className="ai-model-badge">Flash · {aiAnalysis.cached ? "缓存" : "新分析"}</i>
          ) : null}
        </div>
        {!deepseekConfigured ? (
          <p className="ai-empty-state">在右上角个人资料中配置 DeepSeek API Key 后启用。现有算法预测仍可正常使用。</p>
        ) : aiLoading ? (
          <p className="ai-loading-state"><i />正在恢复已保存的分析或检查最新数据...</p>
        ) : aiError ? (
          <div className="coach-warning-list ai-error-state"><p>智能分析暂不可用。原算法预测仍可查看。</p><p>{aiError}</p><button type="button" className="ghost-button" onClick={onRetryAi}>重试智能分析</button> <button type="button" className="ghost-button" onClick={()=>document.querySelector<HTMLButtonElement>(".profile-menu-trigger")?.click()}>检查设置</button></div>
        ) : deepLoading ? (
          <div className="deep-progress-card" role="status" aria-label={`${deepPhaseLabels[deepPhaseIndex]}，已等待 ${deepElapsedSeconds} 秒`}>
            <div className="deep-progress-orbit"><i /><span>AI</span></div>
            <div className="deep-progress-copy">
              <strong>{deepPhaseLabels[deepPhaseIndex]}</strong>
              <span>已等待 {deepElapsedSeconds} 秒 · 请保持页面开启</span>
            </div>
            <ol>
              {deepPhaseLabels.map((label, index) => (
                <li key={label} className={index < deepPhaseIndex ? "complete" : index === deepPhaseIndex ? "active" : ""}>
                  <i>{index < deepPhaseIndex ? "✓" : index + 1}</i><span>{label}</span>
                </li>
              ))}
            </ol>
          </div>
        ) : deepAnalysis && aiAnalysis ? (
          <>
            <ProAnalysisContent analysis={deepAnalysis} />
            <TrainingPlanContent analysis={deepAnalysis} />
            <DeepPromptEditor id="prediction-analysis-prompt" value={deepPrompt} savedValue={savedDeepPrompt} saving={promptSaving} error={promptError} onChange={onDeepPromptChange} onSave={onSaveDeepPrompt} />
          </>
        ) : aiAnalysis ? (
          <>
            {deepError ? (
              <div className="deep-error-banner">
                <span>{deepError}</span>
                <button type="button" className="ghost-button small-button" onClick={() => onRequestDeepAnalysis()}>重新尝试</button>
              </div>
            ) : null}
            {proCacheStatus === "outdated" ? <p className="ai-boundary-note">历史 Pro 缓存不包含新版逐周训练计划，已切换至 Flash；需要时可手动生成新版 Pro。</p> : null}
            {proCacheStatus === "target-date-required" ? <p className="ai-boundary-note">请先在上方选择“目标距离 + 达成日期”并点击“保存目标”；Pro 才会生成按周训练计划。</p> : null}
            {proCacheStatus === "target-date-passed" ? <p className="ai-boundary-note">目标比赛日期已过，请先修改为未来日期后再生成 Pro 训练计划。</p> : null}
            <FlashAnalysisContent analysis={aiAnalysis} />
            <FlashTrainingPlanContent recommendations={flashTrainingRecommendations} warnings={[]} />
            <DeepPromptEditor
              id="prediction-flash-analysis-prompt"
              value={deepPrompt}
              savedValue={savedDeepPrompt}
              saving={promptSaving}
              error={promptError}
              onChange={onDeepPromptChange}
              onSave={onSaveDeepPrompt}
            />
            {proCacheStatus !== "target-date-passed" && proCacheStatus !== "target-date-required" ? (
              <div className="deep-analysis-action">
                <div><span>Pro 会替代当前主分析，并在本地动态区间内给出最终预测调整。</span></div>
                <button type="button" className="ghost-button" onClick={() => onRequestDeepAnalysis()}>生成深度分析</button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="ai-generate-cta">
            <p className="ai-empty-state">已按需暂停自动调用。点击按钮才会使用 DeepSeek 额度生成 {prediction.targetDistanceKm.toFixed(1)} km 的智能分析。</p>
            <button type="button" className="ghost-button" onClick={onRetryAi}>生成智能分析</button>
          </div>
        )}
      </section>

      </details>
      <details className="c1-disclosure c1-prediction-detail">
        <summary><span>达标路线与模型依据</span></summary>
      <div className="prediction-roadmap">
        <div className="prediction-section-heading">
          <h3>{Math.abs(prediction.targetDistanceKm-21.0975)<.1 ? "半程马拉松达标路线" : Math.abs(prediction.targetDistanceKm-42.195)<.1 ? "全程马拉松达标路线" : `${prediction.targetDistanceKm.toFixed(1)} km 达标路线`}</h3>
        </div>
        <div className="roadmap-line" aria-label={`当前最长 ${prediction.longestDistanceKm.toFixed(1)} km，目标 ${prediction.targetDistanceKm.toFixed(1)} km，覆盖 ${coveragePercent}%`}>
          <i className="roadmap-progress" style={{ width: `${coveragePercent}%` }} />
          <span className="roadmap-marker roadmap-start"><i /><b>训练起点</b></span>
          <span className="roadmap-marker roadmap-current" style={{ left: `${currentMarkerPosition}%` }}><i /><b>当前 {prediction.longestDistanceKm.toFixed(1)} km</b><small>覆盖 {coveragePercent}%</small></span>
          <span className="roadmap-marker roadmap-goal"><i /><b>目标 {prediction.targetDistanceKm.toFixed(1)} km</b><small>{primaryValue}</small></span>
        </div>
      </div>

      <div className="prediction-analysis-grid">
          <section className="prediction-factor-sheet">
            <div className="prediction-section-heading compact-heading">
              <h3>智能模型影响因素</h3><span>{smartConfidence}</span>
            </div>
            {smart ? (
              <div className="prediction-factor-bars">
                {smart.factors.map((factor) => {
                  const barWidth = factor.impactPercent === 0 ? 24 : Math.min(100, Math.max(16, Math.abs(factor.impactPercent) * 8));
                  const impactLabel = factor.impactPercent === 0 ? "权重项" : signedPercent(factor.impactPercent);
                  return (
                    <details key={factor.key} className="prediction-factor-row">
                      <summary>
                        <span>{factor.label}</span>
                        <i className="factor-track"><i style={{ width: `${barWidth}%` }} /></i>
                        <strong>{impactLabel}</strong>
                      </summary>
                      <p>{factor.detail}</p>
                    </details>
                  );
                })}
              </div>
            ) : <p className="muted-text">数据不足，暂时无法分析模型影响因素。</p>}
          </section>

          <section className="prediction-backtest-sheet">
            <div className="prediction-section-heading compact-heading">
              <h3>历史预测回测</h3>
              {backtest.status === "ready" ? (
                <button
                  type="button"
                  className={`backtest-history-toggle backtest-heading-toggle${backtestIsOpen ? " is-open" : ""}`}
                  aria-expanded={backtestIsOpen}
                  aria-controls="prediction-backtest-history"
                  onClick={backtestIsOpen ? collapseBacktestHistory : expandBacktestHistory}
                >
                  <span>全部参与回测的数据</span><strong>{backtest.sampleCount} 条</strong>
                </button>
              ) : <span>等待样本</span>}
            </div>
            {backtest.status === "ready" ? (
              <>
                <div className="backtest-bars" aria-label={`原始 VDOT 误差 ${vdotError?.toFixed(1) ?? "-"}%，智能模型误差 ${smartError?.toFixed(1) ?? "-"}%`}>
                  <div><i style={{ height: `${Math.max(22, ((vdotError ?? 0) / errorScale) * 100)}%` }}>{vdotError?.toFixed(1)}%</i><span>原始 VDOT</span></div>
                  <div><i className="smart-bar" style={{ height: `${Math.max(22, ((smartError ?? 0) / errorScale) * 100)}%` }}>{smartError?.toFixed(1)}%</i><span>智能模型</span></div>
                  <p>{improvement!==null && improvement<0?"误差上升":"误差改善"} <strong>{improvement===null?"—":Math.abs(improvement).toFixed(1)+"%"}</strong></p>
                </div>
                <div
                  id="prediction-backtest-history"
                  className="backtest-records-stage"
                >
                  <div className="backtest-latest-list" aria-label="最近三条历史回测">
                    {latestBacktestEntries.map((entry) => (
                      <div key={entry.runId} className="backtest-reveal-row">
                        {backtestOpen ? (
                          <BacktestDetailRow entry={entry} />
                        ) : (
                          <div className="backtest-latest-row">
                            <span>{entry.date} · {entry.benchmarkLabel}</span>
                            <div>
                              <span>智能预测 <strong>{formatDuration(entry.smartPredictedFinishSec)}</strong></span>
                              <span>实际 <strong>{formatDuration(entry.actualFinishSec)}</strong></span>
                            </div>
                            <small>{predictionErrorLabel(entry.smartErrorSec, entry.actualFinishSec)}</small>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {showHistoryBacktestEntries ? (
                    <>
                      <p className="backtest-history-intro">每次预测只使用该日期之前的跑步和回测样本。</p>
                      <div id="prediction-backtest-history-list" className="backtest-history-list" aria-label="其余参与回测的数据">
                        {historyBacktestEntries.slice((safeBacktestPage-1)*5,safeBacktestPage*5).map((entry) => (
                          <div key={entry.runId} className="backtest-history-shutter">
                            <div className="backtest-history-shutter-content">
                              <BacktestDetailRow entry={entry} />
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="fitness-pagination"><button type="button" className="ghost-button" disabled={safeBacktestPage===1} onClick={()=>setBacktestPage(Math.max(1,safeBacktestPage-1))}>上一页</button><span>{safeBacktestPage} / {totalBacktestPages}</span><button type="button" className="ghost-button" disabled={safeBacktestPage>=totalBacktestPages} onClick={()=>setBacktestPage(Math.min(totalBacktestPages,safeBacktestPage+1))}>下一页</button><button type="button" className="ghost-button" onClick={collapseBacktestHistory}>收起</button></div>
                    </>
                  ) : null}
                </div>
              </>
            ) : <p className="muted-text">系统会使用历史 PB 与比赛记录验证预测误差。</p>}
          </section>
      </div>
      </details>
    </section>
  );
}

function runnerProfileDraft(profile: RunnerProfile | null): RunnerProfileDraft {
  return {
    birthDate: profile?.birthDate ?? "",
    sex: profile?.sex ?? "",
    heightCm: profile?.heightCm === null || profile?.heightCm === undefined ? "" : String(profile.heightCm)
  };
}

function nullableDraftNumber(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function RunnerProfileMenu({
  username,
  profile,
  profileLoaded,
  deepseekStatus,
  deepPrompt,
  promptSaving,
  promptError,
  onSaved,
  onDeepseekStatusChanged,
  onDeepPromptChange,
  onSaveDeepPrompt,
  onLogout
}: {
  username: string;
  profile: RunnerProfile | null;
  profileLoaded: boolean;
  deepseekStatus: DeepseekKeyStatus;
  deepPrompt: string;
  promptSaving: boolean;
  promptError: string;
  onSaved: (profile: RunnerProfile) => void;
  onDeepseekStatusChanged: (status: DeepseekKeyStatus) => void;
  onDeepPromptChange: (value: string) => void;
  onSaveDeepPrompt: () => Promise<void>;
  onLogout: () => void;
}) {
  const [draft, setDraft] = useState<RunnerProfileDraft>(() => runnerProfileDraft(profile));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMessage, setKeyMessage] = useState("");
  const [showKey, setShowKey] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const profileDialog = useRef<HTMLDialogElement>(null);
  function closeProfile() {
    if (busy || keyBusy || promptSaving) return;
    setKeyDraft("");setShowKey(false);setKeyMessage("");setMessage("");
    setDraft(runnerProfileDraft(profile));onDeepPromptChange(deepseekStatus.customPrompt);
    setOpen(false);
  }

  useEffect(() => {
    setDraft(runnerProfileDraft(profile));
  }, [profile]);

  useEffect(() => {
    if (!open) return;
    const dialog = profileDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = prevOverflow;
    };
  }, [open]);

  function setField<K extends keyof RunnerProfileDraft>(key: K, value: RunnerProfileDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profileLoaded) {
      setMessage("请先成功加载个人资料后再保存。");
      return;
    }
    const rawHeight = draft.heightCm.trim();
    if (rawHeight && (!isCompleteDecimalInput(rawHeight) || Number(rawHeight)<100 || Number(rawHeight)>250)) {
      setMessage("请输入 100–250 cm 的有效身高，或留空。");return;
    }
    setBusy(true);
    setMessage("");
    try {
      const now = new Date().toISOString();
      const payload: RunnerProfile = {
        birthDate: draft.birthDate || null,
        sex: draft.sex || null,
        heightCm: nullableDraftNumber(draft.heightCm),
        restingHeartRateBpm: profile?.restingHeartRateBpm ?? null,
        measuredMaxHeartRateBpm: profile?.measuredMaxHeartRateBpm ?? null,
        predictionTarget: profile?.predictionTarget ?? null,
        createdAt: profile?.createdAt ?? now,
        updatedAt: now
      };
      const saved = (await api.saveRunnerProfile(payload)).profile;
      onSaved(saved);
      setMessage("个人资料已保存。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存个人资料失败。");
    } finally {
      setBusy(false);
    }
  }

  async function saveDeepseekKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setKeyBusy(true);
    setKeyMessage("");
    try {
      const result = await api.saveDeepseekKey(keyDraft);
      onDeepseekStatusChanged(result.deepseek);
      setKeyDraft("");
      setShowKey(false);
      setKeyMessage("API Key 验证成功并已加密保存。");
    } catch (error) {
      setKeyMessage(error instanceof Error ? error.message : "保存 DeepSeek API Key 失败。");
    } finally {
      setKeyBusy(false);
    }
  }

  async function deleteDeepseekKey() {
    if (!window.confirm("确定删除当前账户绑定的 DeepSeek API Key 吗？历史分析会保留。")) return;
    setKeyBusy(true);
    setKeyMessage("");
    try {
      const result = await api.deleteDeepseekKey();
      onDeepseekStatusChanged(result.deepseek);
      setKeyDraft("");
      setKeyMessage("DeepSeek API Key 已删除，历史分析仍然保留。");
    } catch (error) {
      setKeyMessage(error instanceof Error ? error.message : "删除 DeepSeek API Key 失败。");
    } finally {
      setKeyBusy(false);
    }
  }

  return (
    <div className="profile-menu" ref={menuRef}>
      <button
        type="button"
        className="profile-menu-trigger"
        aria-label={username+" 的个人资料与设置"}
        aria-expanded={open}
        aria-controls="runner-profile-popover"
        onClick={() => {
          setMessage("");
          if(open) closeProfile(); else setOpen(true);
        }}
      >
        <span className="user-avatar" aria-hidden="true">{username.slice(0, 1).toUpperCase()}</span>
        <span className="user-name">{username}</span>
        <span className="profile-menu-caret" aria-hidden="true" />
      </button>
      {open ? (
        <dialog ref={profileDialog} className="profile-popover" id="runner-profile-popover" aria-label="个人资料"
          onCancel={e=>{e.preventDefault();closeProfile();}}
          onClick={e=>{if(e.target!==e.currentTarget)return;const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeProfile();}}>
          <div className="fitness-modal-bar"><h2>个人资料与设置</h2><button type="button" className="ghost-button" onClick={closeProfile} disabled={busy||keyBusy||promptSaving}>关闭</button></div>
          <div className="profile-popover-heading">
            <p className="eyebrow">Runner Profile</p>
            <h2>个人资料</h2>
            <span className="profile-account-name">{username}</span>
          </div>
          <form className="profile-popover-form" onSubmit={submit}>
          <label>
            出生日期
            <input type="date" value={draft.birthDate} onChange={(event) => setField("birthDate", event.target.value)} />
          </label>
          <label>
            性别
            <select value={draft.sex} onChange={(event) => setField("sex", event.target.value as RunnerProfileDraft["sex"])}>
              <option value="">暂不填写</option>
              <option value="female">女</option>
              <option value="male">男</option>
              <option value="other">其他</option>
              <option value="prefer-not-to-say">不愿透露</option>
            </select>
          </label>
          <label>
            身高 cm
            <input type="text" inputMode="decimal" value={draft.heightCm} onChange={(event) => setField("heightCm", event.target.value)} />
          </label>
          <button className="primary-button" disabled={busy || !profileLoaded}>{busy ? "保存中..." : "保存个人资料"}</button>
          {!profileLoaded && <p className="form-message profile-message">个人资料尚未成功加载，请先重试加载。</p>}
          <a className="nav-icon-credit" href="/nav-icon-credits.html" target="_blank" rel="noopener noreferrer">图标署名</a>
          <button type="button" className="ghost-button profile-logout-action" onClick={onLogout}>退出账户</button>
          {message && <p className={`form-message profile-message${isErrorMessage(message) ? " is-error" : ""}`}>{message}</p>}
        </form>
        <section className="deepseek-settings" aria-labelledby="deepseek-settings-title">
          <div className="deepseek-settings-heading">
            <div>
              <span>AI Service</span>
              <h3 id="deepseek-settings-title">DeepSeek 智能分析</h3>
            </div>
            <i className={deepseekStatus.configured ? "configured" : ""}>
              {deepseekStatus.configured ? "已配置" : "未配置"}
            </i>
          </div>
          {deepseekStatus.configured ? (
            <p className="deepseek-key-status">
              当前密钥 <strong>{deepseekStatus.maskedKey}</strong>
              <small>保存后不会再次显示完整 Key</small>
            </p>
          ) : (
            <p className="deepseek-key-help">绑定个人 API Key 后，进入预测页才会按最新数据生成分析。</p>
          )}
          <form className="deepseek-key-form" onSubmit={saveDeepseekKey}>
            <label>
              {deepseekStatus.configured ? "替换 API Key" : "API Key"}
              <span className="secret-input-wrap">
                <input
                  type={showKey ? "text" : "password"}
                  autoComplete="off"
                  value={keyDraft}
                  onChange={(event) => setKeyDraft(event.target.value)}
                  placeholder="sk-..."
                  disabled={keyBusy}
                />
                <button type="button" onClick={() => setShowKey((current) => !current)}>{showKey ? "隐藏" : "显示"}</button>
              </span>
            </label>
            <div className="deepseek-key-actions">
              <button className="primary-button" disabled={keyBusy || !keyDraft.trim()}>
                {keyBusy ? "验证中..." : "验证并保存"}
              </button>
              {deepseekStatus.configured ? (
                <button type="button" className="danger-text-button" disabled={keyBusy} onClick={deleteDeepseekKey}>删除 Key</button>
              ) : null}
            </div>
          </form>
          {keyMessage ? <p className={`form-message profile-message${isErrorMessage(keyMessage) ? " is-error" : ""}`}>{keyMessage}</p> : null}
          <DeepPromptEditor
            id="profile-analysis-prompt"
            value={deepPrompt}
            savedValue={deepseekStatus.customPrompt}
            saving={promptSaving}
            error={promptError}
            onChange={onDeepPromptChange}
            onSave={onSaveDeepPrompt}
            showSystemGuidance
          />
        </section>
        </dialog>
      ) : null}
    </div>
  );
}

function HeartRateBaselinePanel({ baseline }: { baseline: HeartRateBaseline }) {
  return (
    <section className="panel heart-rate-baseline-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Heart Rate Baseline</p>
          <h2>公式心率分区</h2>
        </div>
        <span className="formula-badge">208 - 0.7 × 年龄</span>
      </div>
      <div className="heart-rate-baseline-layout">
        <div className="estimated-max-heart-rate">
          <span>估算最大心率</span>
          <strong>{baseline.effectiveMaxHeartRateBpm ?? "-"}</strong>
          <small>{baseline.effectiveMaxHeartRateBpm ? "bpm · 根据出生日期自动计算" : "在右上角个人资料中填写出生日期后生成"}</small>
        </div>
        <div className="baseline-zones">
          <div className="zone-header"><strong>当前心率分区</strong><span>最大心率比例</span></div>
          <div className="zone-strip">
            {baseline.zones.map((zone) => (
              <div key={zone.zone} className={`zone-item zone-${zone.zone}`}>
                <span>Z{zone.zone}</span>
                <strong>{zone.minBpm}-{zone.maxBpm}</strong>
              </div>
            ))}
            {baseline.zones.length === 0 ? <p className="muted-text">填写出生日期后自动生成心率分区。</p> : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function signedPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function PredictionBacktestPanel({ backtest }: { backtest: PredictionBacktestResult }) {
  return (
    <section className="panel backtest-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Walk-forward Backtest</p>
          <h2>历史预测回测</h2>
        </div>
      </div>
      {backtest.status === "ready" ? (
        <>
          <div className="backtest-metrics">
            <div><span>PB/比赛样本</span><strong>{backtest.sampleCount}</strong></div>
            <div><span>原始 VDOT 误差</span><strong>{backtest.vdotMetrics ? `${backtest.vdotMetrics.meanAbsolutePercentageError.toFixed(1)}%` : "-"}</strong></div>
            <div><span>智能模型误差</span><strong>{backtest.smartMetrics ? `${backtest.smartMetrics.meanAbsolutePercentageError.toFixed(1)}%` : "-"}</strong></div>
            <div><span>智能误差改善</span><strong>{signedPercent(backtest.smartImprovementPercent)}</strong></div>
          </div>
          <details className="backtest-history" open>
            <summary><span>全部参与回测的数据</span><strong>{backtest.sampleCount} 条</strong></summary>
            <div className="backtest-history-list">
              {[...backtest.entries].reverse().map((entry) => (
                <article key={entry.runId} className="backtest-history-row">
                  <header><span>{entry.date}</span><strong>{entry.benchmarkLabel}</strong></header>
                  <div className="backtest-history-values">
                    <div><span>实际成绩</span><strong>{formatDuration(entry.actualFinishSec)}</strong></div>
                    <div><span>智能预测</span><strong>{formatDuration(entry.smartPredictedFinishSec)}</strong></div>
                    <div><span>VDOT 对照</span><strong>{formatDuration(entry.vdotPredictedFinishSec)}</strong></div>
                  </div>
                  <p className="backtest-history-error">{predictionErrorLabel(entry.smartErrorSec, entry.actualFinishSec)}</p>
                  <p className="backtest-history-inputs">
                    当时使用 {entry.inputRunCount} 条历史跑步 · {entry.performanceSampleCount} 条表现数据 · {entry.calibrationSampleCount} 条个人校准样本 · 可信度 {entry.smartConfidenceScore}/100
                  </p>
                </article>
              ))}
            </div>
          </details>
        </>
      ) : (
        <div className="empty-chart">系统会自动识别标准距离 PB，并将 PB 与比赛记录作为回测目标。每次回测只使用该日期之前的跑步数据。</div>
      )}
    </section>
  );
}

function VdotPage({ runs }: { runs: RunningRecord[] }) {
  const model = useMemo(() => buildVdotModel(runs), [runs]);
  const range = model.range;
  const [openPbKey, setOpenPbKey] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  const vdotScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showTable) return;
    const el=vdotScroll.current, row=el?.querySelector("thead tr:first-child");
    if(!el || !row) return;
    const measure=()=>el.style.setProperty("--vdot-header-height", row.getBoundingClientRect().height+"px");
    measure();
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(measure):null;
    observer?.observe(row);
    return ()=>observer?.disconnect();
  },[showTable]);

  return (
    <section className="vdot-page">
      <section className="panel vdot-summary-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">VDOT Model</p>
            <h2>跑力值</h2>
          </div>
        </div>
        <div className="vdot-summary-grid">
          <div className="prediction-metric primary-metric">
            <span>当前 VDOT 范围</span>
            <strong>{range ? (Math.abs(range.max-range.min)<0.05 ? range.min.toFixed(1) : `${range.min.toFixed(1)} – ${range.max.toFixed(1)}`) : "数据不足"}</strong>
          </div>
          {range && <div className="c1-vdot-ruler" aria-label="当前跑力值区间"><div className="c1-vdot-ruler-line"><i style={{left:`${100/(range.max-range.min+2)}%`,right:`${100/(range.max-range.min+2)}%`}}/></div><span>{Math.max(0,range.min-1).toFixed(1)}</span><b>{range.min.toFixed(1)} – {range.max.toFixed(1)}</b><span>{(range.max+1).toFixed(1)}</span></div>}
        </div>
        <h3 className="c1-list-title">个人最佳成绩</h3>
        <div className="pb-grid">
          <div className="pb-cards-wrapper">
            {model.personalBests.map((pb) => {
              const history = model.performanceHistory[pb.key];
              const isOpen = openPbKey === pb.key;
              return (
                <Fragment key={pb.key}>
                  <button
                    aria-expanded={isOpen}
                    className={`pb-card${isOpen ? " pb-card-active" : ""}`}
                    data-pb-distance={pb.key}
                    onClick={() => setOpenPbKey(isOpen ? null : pb.key)}
                    type="button"
                  >
                    <span>{pb.label}</span>
                    <strong>{formatDuration(pb.estimatedDurationSec)}</strong>
                    <small>
                      {formatPace(pb.paceSecPerKm)} /km · VDOT {pb.vdot.toFixed(1)}
                    </small>
                    <small>
                      {pb.sourceDate} · {history.length} 条历史成绩
                    </small><span className="fitness-chevron" aria-hidden="true"><ChevronRight size={15}/></span>
                  </button>
                  {isOpen && (
                    <div className="pb-history-drawer pb-history-drawer-open" data-pb-distance={pb.key}>
                      <div className="pb-history-list">
                        {history.map((entry, index) => {
                          const isCurrentPb = entry.runId === pb.sourceRunId && Math.abs(entry.durationSec - pb.estimatedDurationSec) < 0.5;
                          const statusText = entry.isPersonalBest
                            ? entry.improvementSec === null
                              ? "首个 PB"
                              : `比上次 PB 快 ${formatDuration(entry.improvementSec)}`
                            : "比赛成绩，未刷新 PB";
                          return (
                            <article
                              className="pb-history-entry"
                              key={entry.runId}
                              style={{ ["--blind-index" as unknown as string]: index }}
                            >
                              <div className="pb-history-main">
                                <div className="pb-history-performance">
                                  <time dateTime={entry.date}>{entry.date}</time>
                                  <strong>{formatDuration(entry.durationSec)}</strong>
                                  <span>{formatPace(entry.paceSecPerKm)} /km · VDOT {entry.vdot.toFixed(1)}</span>
                                </div>
                                <div className="pb-history-badges">
                                  {entry.isPersonalBest && <span>{isCurrentPb ? "当前 PB" : "PB"}</span>}
                                  {entry.isRace && <span className="race-badge">比赛</span>}
                                </div>
                              </div>
                              <div className="pb-history-metrics">
                                <div><span>平均心率</span><strong>{entry.averageHeartRateBpm === null ? "-" : `${Math.round(entry.averageHeartRateBpm)} bpm`}</strong></div>
                                <div><span>平均功率</span><strong>{entry.averagePowerW === null ? "-" : `${Math.round(entry.averagePowerW)} W`}</strong></div>
                                <div><span>平均步频</span><strong>{entry.averageCadenceSpm === null ? "-" : `${Math.round(entry.averageCadenceSpm)} spm`}</strong></div>
                                <div><span>耗能评分</span><strong>{entry.effortScore === null ? "-" : `${entry.effortScore}/10`}</strong></div>
                              </div>
                              <footer>{statusText}</footer>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
            {model.personalBests.length === 0 && <p className="muted-text">保存跑步记录后，这里会根据不同标准距离 PB 估算 VDOT。</p>}
          </div>
        </div>
      </section>

      <section className="panel vdot-table-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">VDOT Chart</p>
            <h2>完整 VDOT 表</h2>
          </div>
        </div>
        <button type="button" className="ghost-button c1-flow-control" aria-expanded={showTable} aria-controls="vdot-complete-table" onClick={() => setShowTable(!showTable)}>
          {showTable ? "收起完整 VDOT 表" : "查看完整 VDOT 表"}
        </button>
        <div className="vdot-table-wrap" ref={vdotScroll} id="vdot-complete-table" hidden={!showTable}>{showTable && (
          <table className="vdot-table">
            <thead>
              <tr>
                <th rowSpan={2}>VDOT</th>
                {VDOT_DISTANCES.map((distance) => (
                  <th key={distance.key}>{distance.label}</th>
                ))}
                {Object.entries(TRAINING_PACE_LABELS).map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
              </tr>
              <tr>
                {VDOT_DISTANCES.map((distance) => (
                  <th key={distance.key}>时间 / 配速</th>
                ))}
                {Object.keys(TRAINING_PACE_LABELS).map((key) => (
                  <th key={key}>/km</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {model.table.map((row) => (
                <tr key={row.vdot} className={row.highlighted ? "highlighted-vdot-row" : ""}>
                  <th>{row.vdot}</th>
                  {VDOT_DISTANCES.map((distance) => {
                    const race = row.racePaces[distance.key];
                    return (
                      <td key={distance.key}>
                        <strong>{formatDuration(race.durationSec)}</strong>
                        <span>{formatPace(race.paceSecPerKm)}</span>
                      </td>
                    );
                  })}
                  {Object.keys(TRAINING_PACE_LABELS).map((key) => (
                    <td key={key}>
                      <strong>{formatPace(row.trainingPaces[key as keyof typeof TRAINING_PACE_LABELS])}</strong>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}</div>
      </section>
    </section>
  );
}

function RunForm({
  runs,
  editingRun,
  shoes, guard, screenshot,
  onCancelEdit,
  onSaved
}: {
  guard:FormGuard;screenshot:boolean;
  runs: RunningRecord[];
  editingRun: RunningRecord | null;
  shoes: RunningShoe[];
  onCancelEdit: () => void;
  onSaved: (run: RunningRecord) => void;
}) {
  const saving = useRef(false);
  const [draft, setDraft] = useState<RunDraft>(() => (editingRun ? draftFromRun(editingRun) : newRunDraft()));
  const baseline=useRef(draft);
  const [files, setFiles] = useState<File[]>([]);
  const [attachImages,setAttachImages] = useState(true);
  const attachmentLimit = files.length > 6 || files.reduce((sum,f)=>sum+f.size,0) > 4*1024*1024 ||
    files.some(f=>!["image/jpeg","image/png","image/webp","image/heic","image/heif"].includes(f.type.toLowerCase()));
  const [filePreviews, setFilePreviews] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [recognizedText, setRecognizedText] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importPages, setImportPages] = useState<ScreenshotPage[]>([]);
  const [importReport, setImportReport] = useState<ReturnType<typeof buildImportBatch> | null>(null);
  const [importConflicts, setImportConflicts] = useState<ReturnType<typeof buildImportBatch>["conflicts"]>([]);
  const [progress, setProgress] = useState("");
  const recognitionSession = useRef(createRecognitionSession()).current;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const editedDate = useRef(false);
  const clearIssue = (path: string) => setImportConflicts((prev) => prev.filter(item => item.path !== path));
  const isNarrow = useNarrowViewport();
  const [mobileSections, setMobileSections] = useState({ performance: true, environment: false, notes: false });

  useEffect(() => {
    baseline.current=editingRun ? draftFromRun(editingRun) : newRunDraft();setDraft(baseline.current);
    setFiles([]);
    setRecognizedText("");
    recognitionSession.invalidate();
    editedDate.current = false;
    setImportBusy(false); setImportPages([]); setImportReport(null); setImportConflicts([]); setProgress(""); setMessage("");
    setMobileSections({
      performance: true,
      environment: Boolean(editingRun),
      notes: Boolean(editingRun)
    });
    return () => { recognitionSession.invalidate(); };
  }, [editingRun]);

  useEffect(() => {
    const previews = files.map((file) => URL.createObjectURL(file));
    setFilePreviews(previews);
    return () => previews.forEach((preview) => URL.revokeObjectURL(preview));
  }, [files]);

  useEffect(()=>{guard.current={dirty:!!files.length||JSON.stringify(draft)!==JSON.stringify(baseline.current),saving:busy};},[draft,files,busy,guard]);

  function setField<K extends keyof RunDraft>(key: K, value: RunDraft[K]) {
    if (key === "dateTime") editedDate.current = true;
    clearIssue(String(key));
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function toggleMobileSection(section: keyof typeof mobileSections) {
    setMobileSections((current) => ({ ...current, [section]: !current[section] }));
  }

  function setSplit(index: number, key: keyof SplitDraft, value: string) {
    setDraft((current) => ({
      ...current,
      splits: current.splits.map((split, splitIndex) => (splitIndex === index ? { ...split, [key]: value } : split))
    }));
    clearIssue(`${index + 1}:${key}`);
  }

  function splitNeedsReview(index: number, field: SplitMetricField): boolean {
    return importConflicts.some(item => item.path === `${index + 1}:${field}`);
  }

  function addCompleteSplit() {
    setDraft((current) => {
      const splits = [...current.splits];
      const tailIndex = splits.findIndex((split) => split.kind === "tail");
      if (tailIndex >= 0) {
        splits.splice(tailIndex, 0, { ...emptySplit });
      } else {
        splits.push({ ...emptySplit });
      }
      return { ...current, splits };
    });
  }

  function removeSplit(index: number) {
    setImportConflicts(prev => prev.filter(item => !item.path.startsWith(`${index + 1}:`)).map(item => {
      const match = /^(\d+):(.*)$/.exec(item.path);
      if (!match || Number(match[1]) <= index + 1) return item;
      const nextIndex = Number(match[1]) - 1;
      return {
        ...item,
        path: `${nextIndex}:${match[2]}`,
        label: item.label.replace(/^第 \d+ 段/, `第 ${nextIndex} 段`)
      };
    }));
    setDraft((current) => ({
      ...current,
      splits: current.splits.filter((_split, splitIndex) => splitIndex !== index)
    }));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving.current || importBusy || importConflicts.length || importReport?.blocked || importReport?.needsDistance) return;
    saving.current = true;
    setBusy(true);
    setMessage("");
    try {
      const durationSec = parseDuration(draft.duration);
      const distanceKm = parseNumber(draft.distanceKm);
      if (!Number.isFinite(distanceKm) || distanceKm < 0.01 || !Number.isFinite(durationSec) || durationSec <= 0) {
        throw new Error("请填写大于 0 的距离和总用时。");
      }
      if (!Number.isFinite(Number(draft.avgHeartRateBpm)) || Number(draft.avgHeartRateBpm) < 1 ||
          !Number.isFinite(Number(draft.avgCadenceSpm)) || Number(draft.avgCadenceSpm) < 1) {
        setMobileSections((current) => ({ ...current, performance: true }));
        throw new Error("请在跑步表现中填写平均心率和平均步频（均需大于 0）。");
      }
      if (draft.effortScore.trim()) {
        const score = Number(draft.effortScore);
        if (!Number.isInteger(score) || score < 1 || score > 10) {
          setMobileSections((current) => ({ ...current, performance: true }));
          throw new Error("耗能评分需为 1–10 的整数，或留空。");
        }
      }
      if (draft.elevationGainM.trim()) {
        const elevation = Number(draft.elevationGainM);
        if (!Number.isFinite(elevation) || elevation < 0) {
          setMobileSections((current) => ({ ...current, performance: true }));
          throw new Error("累计爬升需为大于或等于 0 的数字，或留空。");
        }
      }
      if (draft.temperatureC.trim()) {
        const temp = Number(draft.temperatureC);
        if (!Number.isFinite(temp) || temp < -80 || temp > 65) {
          setMobileSections((current) => ({ ...current, environment: true }));
          throw new Error("气温需在 -80℃ 至 65℃ 之间，或留空。");
        }
      }
      if (draft.humidityPct.trim()) {
        const humidity = Number(draft.humidityPct);
        if (!Number.isFinite(humidity) || humidity < 0 || humidity > 100) {
          setMobileSections((current) => ({ ...current, environment: true }));
          throw new Error("湿度需在 0% 至 100% 之间，或留空。");
        }
      }
      if (draft.aqi.trim()) {
        const aqi = Number(draft.aqi);
        if (!Number.isFinite(aqi) || aqi < 0 || aqi > 1000) {
          setMobileSections((current) => ({ ...current, environment: true }));
          throw new Error("AQI 需在 0 至 1000 之间，或留空。");
        }
      }
      // Check before uploading: cancelling a suspected duplicate must not leave orphan images.
      const { dateTime, localDate } = resolveRunTime(draft.dateTime, editingRun);
      const duplicate = findLikelyDuplicate(runs, { id: draft.id, dateTime, distanceKm, durationSec });
      if (duplicate && !window.confirm(
        `已有一条开始时间、距离和用时相同的记录：${runLocalDate(duplicate)}，${duplicate.distanceKm.toFixed(2)} km，${formatDuration(duplicate.durationSec)}。确认仍要保存吗？`
      )) {
        setMessage("已取消保存，输入和截图已保留，请先核对历史记录。");
        return;
      }
      for (const [index, split] of draft.splits.entries()) {
        if (split.kind === "tail") {
          if (!(parseDuration(split.duration ?? "") > 0)) {
            throw new Error(`请补齐第 ${index + 1} 段尾段的有效时间，或删除后再保存。`);
          }
          continue;
        }
        const splitDist = parseNumber(split.distanceKm, Number.NaN);
        const splitHr = parseNumber(split.heartRateBpm, Number.NaN);
        const splitCadence = parseNumber(split.cadenceSpm, Number.NaN);
        const splitPower = split.powerW.trim() ? parseNumber(split.powerW, Number.NaN) : 0;
        if (!Number.isFinite(splitDist) || splitDist < 0.01) {
          throw new Error(`请填写第 ${index + 1} 段的有效距离（≥ 0.01 km）。`);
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
      }
      const uploaded = files.length > 0 && attachImages && !attachmentLimit ? await api.uploadScreenshots(draft.id, files) : { keys: [] };
      const splits: RunSplit[] = draft.splits.map((split, index) => split.kind === "tail"
        ? {
            index: index + 1,
            kind: "tail",
            durationSec: parseDuration(split.duration ?? ""),
            distanceKm: 0,
            paceSecPerKm: 0,
            heartRateBpm: 0,
            powerW: 0,
            cadenceSpm: 0
          }
        : {
            index: index + 1,
            distanceKm: parseNumber(split.distanceKm, 1),
            paceSecPerKm: parsePace(split.pace),
            heartRateBpm: parseNumber(split.heartRateBpm),
            powerW: parseNumber(split.powerW),
            cadenceSpm: parseNumber(split.cadenceSpm)
          });
      const payload: RunningRecord = {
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
        effortSource: draft.effortScore ? (editingRun?.effortSource ?? "apple-watch") : null,
        performanceType: draft.performanceType || null,
        elevationGainM: draft.elevationGainM ? parseNumber(draft.elevationGainM) : null,
        weather: {
          temperatureC: draft.temperatureC ? parseNumber(draft.temperatureC) : null,
          humidityPct: draft.humidityPct ? parseNumber(draft.humidityPct) : null,
          aqi: draft.aqi ? parseNumber(draft.aqi) : null
        },
        notes: draft.notes,
        splits,
        screenshotKeys: [...draft.screenshotKeys, ...uploaded.keys],
        createdAt: editingRun?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      let savedRun: RunningRecord;
      if (editingRun) {
        savedRun = (await api.updateRun(payload)).run;
      } else {
        savedRun = (await api.createRun(payload)).run;
      }
      setDraft(newRunDraft());
      setFiles([]);
      setRecognizedText(""); setImportReport(null); setImportPages([]); setImportConflicts([]);
      setMessage(editingRun ? "跑步记录已更新。" : "跑步记录已保存。");
      onSaved(savedRun);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败。");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function applyRecognition(pages: ScreenshotPage[]) {
    const current = draftRef.current;
    const result = buildImportBatch(pages, current.distanceKm);
    const issues = result.conflicts.map(i => ({ ...i, choices: [...i.choices] }));
    // A populated draft is not disposable. Manual entries and stored records always participate in review.
    const out: RunDraft = { ...current, splits: current.splits.map(s=>({...s})) };
    const labels:Record<string,string> = {dateTime:"开始时间",distanceKm:"距离",duration:"用时",avgPace:"平均配速",
      avgPowerW:"平均功率",avgCadenceSpm:"平均步频",avgHeartRateBpm:"平均心率",elevationGainM:"爬升",
      effortScore:"耗能评分",temperatureC:"气温",humidityPct:"湿度",aqi:"空气质量",pace:"配速",heartRateBpm:"心率",powerW:"功率",cadenceSpm:"步频"};
    const assign = (path:string, old:string, incoming:string) => {
      if (!incoming) return old;
      const same = old === incoming || (/^\d+:\d\d(?::\d\d)?$/.test(old) && old.replace(/^0+(?=\d)/,"")===incoming.replace(/^0+(?=\d)/,""))
        || (/^-?\d+(\.\d+)?$/.test(old) && Number(old) === Number(incoming));
      if (!old || same) return incoming;
      const [first,field] = path.split(":");
      if (!issues.some(i=>i.path===path)) issues.push({path,label:field ? `第 ${first} 段 · ${labels[field] ?? field}` : (labels[path]??path),
        choices:[{value:old,source:"当前表单"},{value:incoming,source:"此次截图"}]});
      return old;
    };
    if (!result.blocked) {
      for (const [key,value] of Object.entries(result.patch)) {
        const k=key as keyof typeof result.patch;
        out[k] = assign(key, k==="dateTime" && !editingRun && !editedDate.current ? "" : out[k],value ?? "");
      }
      if (result.patch.dateTime) editedDate.current=true;
      // Do not attach the wrong workout's splits while its overview identity is unresolved.
      if (result.splits.length && issues.some(i=>i.path==="dateTime" || i.path==="distanceKm")) {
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
            result.notes.push(`第 ${i+1} 段和已有分段类型不同，已保留表单原值，请手动核对。`); return;
          }
          const merged = { ...prior };
          for (const k of ["duration","distanceKm","pace","heartRateBpm","powerW","cadenceSpm"] as const) {
            if (split[k]) merged[k] = assign(`${i+1}:${k}`, prior[k] ?? "", split[k]!);
          }
          out.splits[i] = merged;
        });
      }
      setDraft(out);
      if (result.patch.temperatureC!==undefined || result.patch.humidityPct!==undefined || result.patch.aqi!==undefined
        || issues.some(i=>["temperatureC","humidityPct","aqi"].includes(i.path))) {
        setMobileSections(s=>({...s,environment:true}));
      }
    }
    setImportReport(result); setImportConflicts(issues);
    setMessage("");
  }

  async function importScreenshots(selected: File[]) {
    const isCurrent=recognitionSession.begin();
    setAttachImages(true); setFiles(selected); setRecognizedText(""); setImportPages([]); setImportReport(null); setImportConflicts([]); setMessage(""); setProgress("");
    if (!selected.length) {setImportBusy(false);return;}
    setImportBusy(true);
    try {
      const pages=await readWorkoutImages(selected, status=>{if(isCurrent())setProgress(status)}, ()=>isCurrent());
      if (!isCurrent()) return;
      setImportPages(pages);
      setRecognizedText(pages.map(p=>`${p.name}\n${p.text||p.error||"未识别到文字"}`).join("\n\n"));
      applyRecognition(pages);
    } catch {
      if (isCurrent()) setMessage("未能完成识别，已保留表单。可重新选择图片或手动录入。");
    } finally {
      if(isCurrent()) {setImportBusy(false);setProgress("");}
    }
  }

  function chooseCandidate(path: string,value:string) {
    const m=/^(\d+):(\w+)$/.exec(path);
    if(m) setSplit(Number(m[1])-1,m[2] as keyof SplitDraft,value);
    else setField(path as keyof Omit<RunDraft,"splits"|"screenshotKeys">,value);
  }


  return (
    <section className="panel run-entry-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Run Entry</p>
          <h2 id="record-run" className="record-focus-target" tabIndex={-1}>{editingRun ? "编辑跑步记录" : screenshot ? "截图识别录入" : "手动记跑步"}</h2>
        </div>
        <div className="inline-actions">
          <button type="button" className="ghost-button" onClick={onCancelEdit} disabled={busy}>{editingRun?"取消编辑":"取消录入"}</button>
          <button type="button" className="ghost-button" onClick={addCompleteSplit}>
            + 分段
          </button>
          <button
            type="button"
            className="ghost-button"
            disabled={draft.splits.some((split) => split.kind === "tail")}
            onClick={() => setField("splits", [...draft.splits, { ...emptyTailSplit }])}
          >
            + 尾段
          </button>
        </div>
      </div>
      <form className="data-form run-form" onSubmit={submit}>
        <details className="wide rn-import" open={screenshot || undefined}><summary>跑步截图</summary><section className="screenshot-import" aria-label="截图识别录入">
          <div className="screenshot-import-header">
            <div><strong>截图识别录入</strong><p>可同时选择同一次跑步的总览、分段和天气截图，不用按顺序。</p></div>
            <label className="screenshot-picker">
              <span>{importBusy ? "识别中…" : files.length ? "重选截图" : "选择截图"}</span>
              <input type="file" accept="image/*" multiple disabled={importBusy || busy} aria-label="选择跑步截图"
                onChange={e=>{const selected=Array.from(e.currentTarget.files??[]);e.currentTarget.value="";if(selected.length)void importScreenshots(selected);}} />
            </label>
          </div>
          {progress && <div role="status">{progress}</div>}
          {importBusy && <button type="button" className="ghost-button" onClick={()=>{void importScreenshots([]);setMessage("已取消本批识别，表单原有内容已保留。");}}>取消本批识别</button>}
          {importReport && <div className="screenshot-report" role="status">
            <strong>{importReport.blocked ? "先核对是否同一次跑步" : importReport.needsDistance ? "还需要本次总距离" :
              importConflicts.length ? `有 ${importConflicts.length} 个数字需要确认` :
              Object.keys(importReport.patch).length || importReport.splits.length ? "已填入表单，核对后再保存" : "未识别到可填写的数据"}</strong>
            {importReport.notes.map((n,i)=><p key={i}>{n}</p>)}
            {importReport.needsDistance && <p>在下方填写总距离，再点“重新核对”。无需再次识图。</p>}
          </div>}
          {!importReport?.blocked && importConflicts.length>0 && <div className="screenshot-conflicts" role="group" aria-label="待确认的识别结果">
            <p>请选正确的数字，或在表单中手动修改。</p>
            {importConflicts.map(issue=><div key={issue.path}>
              <strong>{issue.label}</strong>
              {issue.choices.map((c,i)=><button type="button" key={i} onClick={()=>chooseCandidate(issue.path,c.value)}>{c.value} <small>{c.source}</small></button>)}
            </div>)}
          </div>}
          {!!filePreviews.length && <details className="screenshot-details"><summary>
            查看 {filePreviews.length} 张截图{importPages.length ? "与识别文字" : ""}</summary>
            <div className="screenshot-grid">{filePreviews.map((preview,index)=>
              <figure key={preview}><img src={preview} alt={`原始截图 ${index+1}`} /><figcaption>图 {index+1} · {importReport?.kinds[index] ?? "待识别"}</figcaption></figure>)}</div>
            {recognizedText && <textarea readOnly value={recognizedText} aria-label="逐图识别文字" />}
          </details>}
          {!!files.length && (attachmentLimit ? <p>本批超过附件限制（6 张、合计 4 MB）或格式不支持。仍可识别并保存数字，不附原图。</p> :
            <label className="screenshot-attach"><input type="checkbox" checked={attachImages} onChange={e=>setAttachImages(e.target.checked)} />保存记录时附上原图</label>)}
          {!!files.length && !importBusy && <div className="screenshot-tools">
            {importPages.length>0 && <button type="button" className="ghost-button small-button" onClick={()=>applyRecognition(importPages)}>重新核对</button>}
            <button type="button" className="ghost-button small-button" onClick={()=>{if(window.confirm("移除截图附件及识别核对信息？当前表单的数字与手填内容保留，请再次检查后保存。")){void importScreenshots([]);setMessage("截图已移除，已填写数字仍保留，请核对。");}}}>移除截图附件（保留数字）</button>
          </div>}
        </section></details>

        <label className="wide">
          日期时间
          <input type="datetime-local" required value={draft.dateTime} onChange={(event) => setField("dateTime", event.target.value)} />
        </label>
        <label className="wide">
          本次跑鞋
          <select value={draft.shoeId} onChange={(event) => setField("shoeId", event.target.value)}>
            <option value="">未选择跑鞋</option>
            {shoes.map((shoe) => (
              <option key={shoe.id} value={shoe.id}>
                {shoe.name}
              </option>
            ))}
          </select>
        </label>
        <div className="form-row wide two-cols">
          <label>
            距离 km
            <input value={draft.distanceKm} onChange={(event) => setField("distanceKm", event.target.value)} inputMode="decimal" />
          </label>
          <label>
            总用时
            <input
              value={draft.duration}
              onChange={(event) => setField("duration", event.target.value)}
              onBlur={(event) => setField("duration", normalizeClockInput(event.target.value))}
              inputMode="numeric"
              placeholder="4530 或 13520"
            />
          </label>
        </div>
        <button
          type="button"
          className="mobile-form-section-toggle wide"
          aria-expanded={!isNarrow || mobileSections.performance}
          onClick={() => toggleMobileSection("performance")}
        >
          <span><strong>跑步表现</strong></span>
          <i aria-hidden="true" />
        </button>
        {(!isNarrow || mobileSections.performance) && <div className="form-section wide">
          <p>跑步表现</p>
          <div className="performance-grid">
            <label>
              平均配速
              <input
                value={draft.avgPace}
                onChange={(event) => setField("avgPace", event.target.value)}
                onBlur={(event) => setField("avgPace", normalizeClockInput(event.target.value))}
                inputMode="numeric"
                placeholder="例如 520"
              />
            </label>
            <label>
              平均心率 bpm
              <input value={draft.avgHeartRateBpm} onChange={(event) => setField("avgHeartRateBpm", event.target.value)} inputMode="numeric" aria-required="true" placeholder="必填" />
            </label>
            <label>
              平均步频 spm
              <input value={draft.avgCadenceSpm} onChange={(event) => setField("avgCadenceSpm", event.target.value)} inputMode="numeric" aria-required="true" placeholder="必填" />
            </label>
            <label>
              平均功率 W
              <input value={draft.avgPowerW} onChange={(event) => setField("avgPowerW", event.target.value)} inputMode="numeric" />
            </label>
            <label>
              Apple Watch 耗能评分
              <input
                type="text"
                value={draft.effortScore}
                onChange={(event) => setField("effortScore", event.target.value)}
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={2}
                placeholder="1-10，可后补"
              />
            </label>
            <label>
              成绩性质
              <select value={draft.performanceType} onChange={(event) => setField("performanceType", event.target.value as RunDraft["performanceType"])}>
                <option value="">普通跑步</option>
                <option value="race">比赛</option>
                <option value="time-trial">计时测试</option>
              </select>
            </label>
            <label>
              累计爬升 m（可选）
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={draft.elevationGainM}
                onChange={(event) => setField("elevationGainM", event.target.value)}
              />
            </label>
          </div>
        </div>}
        <button
          type="button"
          className="mobile-form-section-toggle wide"
          aria-expanded={!isNarrow || mobileSections.environment}
          onClick={() => toggleMobileSection("environment")}
        >
          <span><strong>环境</strong></span>
          <i aria-hidden="true" />
        </button>
        {(!isNarrow || mobileSections.environment) && <div className="form-section weather-section wide">
          <p>环境</p>
          <div className="weather-grid">
            <label>
              气温 ℃
              <input type="text" value={draft.temperatureC} onChange={(event) => setField("temperatureC", event.target.value)} placeholder="例如 -7 或 18" />
            </label>
            <label>
              湿度 %
              <input value={draft.humidityPct} onChange={(event) => setField("humidityPct", event.target.value)} inputMode="numeric" />
            </label>
            <label>
              AQI
              <input value={draft.aqi} onChange={(event) => setField("aqi", event.target.value)} inputMode="numeric" />
            </label>
          </div>
        </div>}
        <button
          type="button"
          className="mobile-form-section-toggle wide"
          aria-expanded={!isNarrow || mobileSections.notes}
          onClick={() => toggleMobileSection("notes")}
        >
          <span><strong>主观感受</strong></span>
          <i aria-hidden="true" />
        </button>
        {(!isNarrow || mobileSections.notes) && <div className="form-section notes-section wide">
          <p>主观感受</p>
          <label>
            备注
            <textarea
              value={draft.notes}
              maxLength={2000}
              onChange={(event) => setField("notes", event.target.value)}
              placeholder="例如：感觉轻松、后半程心率偏高、睡眠不足、天气闷热、腿部疲劳等"
            />
          </label>
        </div>}
        {draft.splits.length > 0 && (
          <div className="split-table wide">
            {draft.splits.map((split, index) => split.kind === "tail" ? (
              <div className="split-row tail-split-row" key={index}>
                <strong>尾段</strong>
                <input
                  aria-label="尾段时间"
                  value={split.duration ?? ""}
                  onChange={(event) => setSplit(index, "duration", event.target.value)}
                  onBlur={(event) => setSplit(index, "duration", normalizeTailDurationInput(event.target.value))}
                  inputMode="numeric"
                  placeholder="时间"
                />
                <span className="tail-split-note">仅记录时间，不填写配速、心率、功率和步频</span>
                <button type="button" className="ghost-button small-button danger-button split-delete-button" onClick={() => removeSplit(index)}>
                  删除
                </button>
              </div>
            ) : (
              <div className="split-row" key={index}>
                <strong>{index + 1}</strong>
                <input value={split.distanceKm} onChange={(event) => setSplit(index, "distanceKm", event.target.value)} inputMode="decimal" placeholder="km" />
                <input
                  className={splitNeedsReview(index, "pace") ? "ocr-review-field" : undefined}
                  value={split.pace}
                  onChange={(event) => setSplit(index, "pace", event.target.value)}
                  onBlur={(event) => setSplit(index, "pace", normalizeClockInput(event.target.value))}
                  inputMode="numeric"
                  placeholder="配速"
                />
                <input className={splitNeedsReview(index, "heartRateBpm") ? "ocr-review-field" : undefined} value={split.heartRateBpm} onChange={(event) => setSplit(index, "heartRateBpm", event.target.value)} inputMode="numeric" placeholder="心率" />
                <input className={splitNeedsReview(index, "powerW") ? "ocr-review-field" : undefined} value={split.powerW} onChange={(event) => setSplit(index, "powerW", event.target.value)} inputMode="numeric" placeholder="功率（可选）" />
                <input className={splitNeedsReview(index, "cadenceSpm") ? "ocr-review-field" : undefined} value={split.cadenceSpm} onChange={(event) => setSplit(index, "cadenceSpm", event.target.value)} inputMode="numeric" placeholder="步频" />
                <button type="button" className="ghost-button small-button danger-button split-delete-button" onClick={() => removeSplit(index)}>
                  删除
                </button>
              </div>
            ))}
          </div>
        )}
        {message && <p className={`form-message wide${isErrorMessage(message) ? " is-error" : ""}`}>{message}</p>}
        <div className="run-save-bar wide">
          <button className="primary-button" disabled={busy || importBusy || importConflicts.length > 0 || Boolean(importReport?.blocked || importReport?.needsDistance)}>
            {busy ? "保存中..." : editingRun ? "确认更新记录" : "保存跑步记录"}
          </button>
        </div>
      </form>
    </section>
  );
}

function ShoeLibrary({
  shoes,
  runs,
  onSaved,
  onDeleted,
  onReload
}: {
  shoes: RunningShoe[];
  runs: RunningRecord[];
  onSaved: (shoe: RunningShoe) => void;
  onDeleted: (shoeId: string) => void;
  onReload: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState("");
  const [photoCache]=useState(createShoePhotoCache);
  const [showOriginal,setShowOriginal]=useState(false);
  const [savedModes,setSavedModes]=useState<Record<string,boolean>>({});
  const [editingShoe, setEditingShoe] = useState<RunningShoe | null>(null);
  const [shoeEditorOpen, setShoeEditorOpen] = useState(false);
  const [expandedShoe,setExpandedShoe]=useState<string|null>(null);
  const shoeNameInput = useRef<HTMLInputElement>(null);
  const shoeFileInput = useRef<HTMLInputElement>(null);
  const shoeReturnFocus = useRef<HTMLElement|null>(null);
  const shoeReturnScroll=useRef(0);
  const shoeToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (shoeEditorOpen) shoeNameInput.current?.focus();
  }, [shoeEditorOpen, editingShoe]);
  function closeShoeEditor() {
    setShoeEditorOpen(false);
    setPhoto(null);if(shoeFileInput.current)shoeFileInput.current.value="";
    requestAnimationFrame(() => { (shoeReturnFocus.current??shoeToggle.current)?.focus({preventScroll:true});window.scrollTo({top:shoeReturnScroll.current});});
  }
  const [deletingShoeId, setDeletingShoeId] = useState<string | null>(null);
  const [deleteFailure, setDeleteFailure] = useState<{ shoe: RunningShoe; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!photo) {
      setPhotoPreview("");
      return;
    }
    const preview = URL.createObjectURL(photo);
    setPhotoPreview(preview);
    return () => URL.revokeObjectURL(preview);
  }, [photo]);

  useEffect(() => {
    if (!editingShoe) return;
    setName(editingShoe.name);setShowOriginal(shoeUsesOriginal(editingShoe.id));
    setPhoto(null);if(shoeFileInput.current)shoeFileInput.current.value="";
    setMessage("");
  }, [editingShoe]);

  const mileageByShoe = useMemo(() => {
    const totals = new Map<string, number>();
    for (const run of runs) {
      if (!run.shoeId) continue;
      totals.set(run.shoeId, (totals.get(run.shoeId) ?? 0) + run.distanceKm);
    }
    return totals;
  }, [runs]);

  const runCountByShoe = useMemo(() => {
    const counts = new Map<string, number>();
    for (const run of runs) {
      if (!run.shoeId) continue;
      counts.set(run.shoeId, (counts.get(run.shoeId) ?? 0) + 1);
    }
    return counts;
  }, [runs]);

  const lastRunByShoe = useMemo(() => {
    const dates = new Map<string, string>();
    for (const run of runs) {
      if (!run.shoeId) continue;
      const date = runLocalDate(run);
      if (!dates.has(run.shoeId) || date > dates.get(run.shoeId)!) {
        dates.set(run.shoeId, date);
      }
    }
    return dates;
  }, [runs]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setMessage("请填写跑鞋名称。");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const now = new Date().toISOString();
      const shoeId = editingShoe?.id ?? createLocalId();
      const uploaded = photo ? await api.uploadShoePhoto(shoeId, photo) : { key: null, url: null };
      const shoe: RunningShoe = {
        id: shoeId,
        name: trimmedName,
        photoKey: uploaded.key ?? editingShoe?.photoKey ?? null,
        photoUrl: uploaded.url ?? editingShoe?.photoUrl ?? null,
        createdAt: editingShoe?.createdAt ?? now,
        updatedAt: now
      };
      let savedShoe: RunningShoe;
      if (editingShoe) {
        savedShoe = (await api.updateShoe(shoe)).shoe;
      } else {
        savedShoe = (await api.createShoe(shoe)).shoe;
      }
      setName("");
      setPhoto(null);
      setEditingShoe(null);
      setMessage(editingShoe ? "跑鞋已更新。" : "跑鞋已添加。");
      saveShoePhotoMode(savedShoe.id,showOriginal);setSavedModes(m=>({...m,[savedShoe.id]:showOriginal}));onSaved(savedShoe);
      closeShoeEditor();
    } catch (error) {
      setMessage(error instanceof Error && /quota/i.test(error.message) ? "存储空间不足，跑鞋未保存。" : error instanceof Error ? error.message : "保存跑鞋失败。");
    } finally {
      setBusy(false);
    }
  }

  function cancelEdit() {
    closeShoeEditor();
    setEditingShoe(null);
    setName("");
    setPhoto(null);
    setMessage("");
  }

  async function removeShoe(shoe: RunningShoe) {
    if (deletingShoeId) return;
    const usedKm = mileageByShoe.get(shoe.id) ?? 0;
    const ok = window.confirm(`确定删除「${shoe.name}」吗？已关联的 ${formatKm(usedKm)} km 跑步记录会变为未选择跑鞋。`);
    if (!ok) return;
    setDeletingShoeId(shoe.id);
    setDeleteFailure(null);
    try {
      await api.deleteShoe(shoe.id);
      onDeleted(shoe.id);
      if (editingShoe?.id === shoe.id) cancelEdit();setMessage("跑鞋已删除，关联跑步记录保留。");
    } catch (error) {
      setDeleteFailure({ shoe, message: "删除未完成，请重试或检查存储空间及网络。" });
      await onReload();
    } finally {
      setDeletingShoeId(null);
    }
  }

  return (
    <section className="shoe-page">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Shoe Library</p>
            <h2>{editingShoe ? "编辑跑鞋" : "我的鞋库"}</h2>
          </div>
          <div className="shoe-library-actions">
            <span className="shoe-count">{shoes.length} 双跑鞋</span>
            <button ref={shoeToggle} type="button" className="ghost-button" aria-expanded={shoeEditorOpen} aria-controls="shoe-editor" disabled={busy} onClick={() => {
              if (shoeEditorOpen) { cancelEdit(); }
              else {shoeReturnFocus.current=shoeToggle.current;shoeReturnScroll.current=window.scrollY;setName("");setPhoto(null);setShowOriginal(false); setEditingShoe(null); setMessage(""); setShoeEditorOpen(true); }
            }}>{shoeEditorOpen ? (editingShoe ? "取消编辑" : "收起") : "添加跑鞋"}</button>
          </div>
        </div>
        {shoeEditorOpen&&<form id="shoe-editor" className="shoe-form" onSubmit={submit}>
          <label>
            跑鞋名称
            <input ref={shoeNameInput} value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 Nike Pegasus 41" />
          </label>
          <label>
            跑鞋照片
            <span className="shoe-file-control">
              <span className="shoe-file-trigger">{photo ? "重新选择" : "选择图片"}</span>
              <span id="shoe-photo-state" className="shoe-file-status" aria-live="polite">{photo ? "已选择图片" : editingShoe && shoePhotoSrc(editingShoe) ? "已有照片" : "未选择图片"}</span>
              <input ref={shoeFileInput} type="file" accept="image/*" aria-label="跑鞋照片" aria-describedby="shoe-photo-state" onChange={(event) => {const next=event.target.files?.[0];if(next){setPhoto(next);setShowOriginal(false);}event.target.value="";}} />
            </span>
          </label>
          {(photoPreview || (editingShoe && shoePhotoSrc(editingShoe))) && (
            <><ShoePhoto key={(photoPreview||shoePhotoSrc(editingShoe!))+showOriginal} className="shoe-preview" src={photoPreview || shoePhotoSrc(editingShoe!)} alt="跑鞋照片预览" original={showOriginal} cache={photoCache}/>
            <label className="shoe-display-choice"><input type="checkbox" checked={!showOriginal} onChange={e=>setShowOriginal(!e.target.checked)}/>自动去除浅色背景</label></>
          )}
          <button className="primary-button" disabled={busy}>
            {busy ? "保存中..." : editingShoe ? "保存修改" : "添加跑鞋"}
          </button>
        </form>}
        {message && <p className={`form-message${isErrorMessage(message) ? " is-error" : ""}`} role="status">{message}</p>}
      </section>

      {deleteFailure && (
        <section className="data-load-error" role="alert" aria-label="跑鞋删除失败">
          <div><strong>跑鞋删除失败</strong><p>{deleteFailure.message}</p></div>
          {shoes.some((shoe) => shoe.id === deleteFailure.shoe.id) && <button type="button" className="ghost-button" disabled={Boolean(deletingShoeId)} onClick={() => void removeShoe(deleteFailure.shoe)}>重试删除</button>}
        </section>
      )}
      <h3 className="c1-list-title">跑鞋里程</h3>
      <section className="shoe-grid">
        {shoes.map((shoe) => {
          const usedKm = mileageByShoe.get(shoe.id) ?? 0;
          const runCount = runCountByShoe.get(shoe.id) ?? 0;
          const lastRunDate = lastRunByShoe.get(shoe.id) ?? "-";
          const imageSrc = shoePhotoSrc(shoe);
          return (
            <article className="shoe-card" key={shoe.id}>
              <button className="c1-shoe-detail-button" type="button" aria-expanded={expandedShoe===shoe.id} onClick={()=>setExpandedShoe(prev=>prev===shoe.id?null:shoe.id)}>
              <span className="shoe-photo">
                {imageSrc ? <ShoePhoto key={imageSrc+String(savedModes[shoe.id]??shoeUsesOriginal(shoe.id))} src={imageSrc} alt={shoe.name} original={savedModes[shoe.id]??shoeUsesOriginal(shoe.id)} cache={photoCache}/> : <span>{shoe.name.slice(0, 2).toUpperCase()}</span>}
              </span>
              <span className="shoe-card-body">
                <span className="shoe-card-heading">
                  <span className="shoe-card-heading-inner">
                    <span className="eyebrow shoe-card-eyebrow">Running Shoe</span>
                    <span className="shoe-card-title">{shoe.name}</span>
                  </span>
                </span>
                <span className="shoe-performance-strip">
                  <span className="shoe-mileage">
                    <span>累计跑量</span>
                    <strong>{formatKm(usedKm)} km</strong>
                  </span>
                </span>
              </span>
              <span className="fitness-chevron" aria-hidden="true"><ChevronRight size={15}/></span></button>
                <div className="c1-shoe-expanded" hidden={expandedShoe!==shoe.id}><p className="fitness-full-shoe-name">{shoe.name}</p><div className="shoe-performance-strip">
                  <div className="shoe-run-count">
                    <span>关联跑步</span>
                    <strong>{runCount} 次</strong>
                  </div>
                  <div className="shoe-last-run">
                    <span>最近使用</span>
                    <strong>{lastRunDate}</strong>
                  </div>
                </div>
                <div className="shoe-actions">
                  <button type="button" className="ghost-button small-button" onClick={e => {shoeReturnFocus.current=e.currentTarget;shoeReturnScroll.current=window.scrollY;setEditingShoe(shoe);setShoeEditorOpen(true);}}>
                    编辑
                  </button>
                  <button type="button" className="ghost-button small-button danger-button" disabled={Boolean(deletingShoeId)} onClick={() => void removeShoe(shoe)}>
                    {deletingShoeId === shoe.id ? "删除中..." : "删除"}
                  </button>
                </div></div>
            </article>
          );
        })}
        {shoes.length === 0 && <div className="empty-shoes">添加第一双跑鞋后，这里会显示它的照片、名称和累计里程。</div>}
      </section>

    </section>
  );
}

function WeightForm({
  weights,
  editingWeight,
  onCancelEdit,
  onSaved,
  onReload, guard,
  onSaveError
}: {
  guard:FormGuard;
  weights: WeightRecord[];
  editingWeight: WeightRecord | null;
  onCancelEdit: () => void;
  onSaved: (weight: WeightRecord, previousDate: string | null) => void;
  onReload: () => Promise<void>;
  onSaveError: (message: string) => void;
}) {
  const [date, setDate] = useState(() => editingWeight?.date ?? localDateTime().slice(0, 10));
  const [weightKg, setWeightKg] = useState(editingWeight ? String(editingWeight.weightKg) : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setDate(editingWeight?.date ?? localDateTime().slice(0, 10));
    setWeightKg(editingWeight ? String(editingWeight.weightKg) : "");
    setMessage("");
  }, [editingWeight]);

  const initialDate=useRef(date);
  useEffect(()=>{guard.current={dirty:date!==(editingWeight?.date??initialDate.current)||weightKg!==(editingWeight?String(editingWeight.weightKg):""),saving:busy};},[date,editingWeight,weightKg,busy,guard]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (weights.some((weight) => weight.date === date && weight.date !== editingWeight?.date)) {
      setMessage("该日期已有体重记录，请编辑该条记录，或选择其他日期。");
      return;
    }
    const numericWeight = parseNumber(weightKg, Number.NaN);
    if (!Number.isFinite(numericWeight) || numericWeight < 20 || numericWeight > 300) {
      setMessage("请输入 20–300 kg 之间的有效体重。");
      return;
    }
    setBusy(true);
    setMessage("");
    onSaveError("");
    try {
      const saved = await api.saveWeight({ date, weightKg: parseNumber(weightKg), previousDate: editingWeight?.date });
      const previousDate = editingWeight && editingWeight.date !== date ? editingWeight.date : null;
      setWeightKg("");
      setMessage(editingWeight ? "体重记录已更新。" : "体重记录已保存。");
      onSaved(saved.weight, previousDate);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "保存失败。";
      try {
        await onReload();
        onSaveError(`保存请求失败：${reason} 已重新加载当前记录，请核对结果后重试。`);
      } catch {
        onSaveError(`保存请求失败：${reason} 当前记录也未能重新加载，请稍后刷新核对。`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Weight Entry</p>
          <h2 id="record-weight" className="record-focus-target" tabIndex={-1}>{editingWeight ? "编辑体重记录" : "体重记录"}</h2>
        </div>
        <button type="button" className="ghost-button" onClick={onCancelEdit} disabled={busy}>{editingWeight?"取消编辑":"取消录入"}</button>
      </div>
      <form className="data-form compact" onSubmit={submit}>
        <label>
          日期
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} required disabled={busy} />
        </label>
        <label>
          体重 kg
          <input value={weightKg} onChange={(event) => setWeightKg(event.target.value)} inputMode="decimal" required disabled={busy} />
        </label>
        <button className="primary-button" disabled={busy}>{busy ? "保存中..." : editingWeight ? "确认更新体重" : "保存体重"}</button>
        {message && <p className={`form-message wide${isErrorMessage(message) ? " is-error" : ""}`} role="status">{message}</p>}
      </form>
    </section>
  );
}

function WeeklyHistory({selectedRun,onSelectRun,runs,weights,onRun,onWeight,onDeleteRun,onDeleteWeight,deleting,reveal}:{
 selectedRun:string|null;onSelectRun:(id:string|null)=>void;
 runs:RunningRecord[]; weights:WeightRecord[]; onRun:(r:RunningRecord)=>void; onWeight:(w:WeightRecord)=>void;
 onDeleteRun:(r:RunningRecord)=>void; onDeleteWeight:(w:WeightRecord)=>void; deleting:boolean;
 reveal:{id:string;nonce:number}|null
}) {
 const [offset,setOffset]=useState(0);
 const [filter,setFilter]=useState<"all"|"run"|"weight">("all");
 const [day,setDay]=useState<string|null>(null);
 const [selectedWeight,setSelectedWeight]=useState<string|null>(null);
 const [today,setToday]=useState(()=>calendarDateFromDateTime(new Date().toISOString()));
 useEffect(()=>{
   const sync=()=>setToday(calendarDateFromDateTime(new Date().toISOString()));
   document.addEventListener("visibilitychange",sync);
   const timer=setInterval(sync,60000);
   return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",sync);};
 },[]);
 const week=buildWeekSummary([],shiftDate(today,offset*7));
 const start=week.days[0].date,end=week.days[6].date;
 const runDateSet=useMemo(()=>new Set(runs.map(runLocalDate)),[runs]);
 const weightDateSet=useMemo(()=>new Set(weights.map(w=>w.date)),[weights]);
 useEffect(()=>{
   if(!reveal)return; const run=runs.find(r=>r.id===reveal.id);if(!run)return;
   const d=runLocalDate(run), monday=(date:string)=>buildWeekSummary([],date).days[0].date;
   setOffset(Math.round((Date.parse(monday(d))-Date.parse(monday(today)))/604800000));setDay(null);setFilter("run");onSelectRun(run.id);
   const id=requestAnimationFrame(()=>document.getElementById("record-row-"+run.id)?.focus());return ()=>cancelAnimationFrame(id);
 },[reveal]);
 const dates=week.days.map(d=>d.date).filter(d=>!day||d===day).reverse();
 const short=(d:string)=>d.slice(5).replace("-",".");
 const count=dates.reduce((n,d)=>n+(filter!=="weight"?runs.filter(r=>runLocalDate(r)===d).length:0)+(filter!=="run"?weights.filter(w=>w.date===d).length:0),0);
 function move(n:number){setOffset(o=>Math.min(0,o+n));setDay(null);}
 return <section className="c1-history">
 <nav className="c1-segments" aria-label="记录类型">{([["all","全部"],["run","跑步"],["weight","体重"]] as const).map(([k,label])=><button type="button" key={k} aria-pressed={filter===k} onClick={()=>setFilter(k)}>{label}</button>)}</nav>
 <div className="c1-period c1-record-period"><button type="button" aria-label="上一周" onClick={()=>move(-1)}><ChevronLeft/></button><button type="button" className="c1-date" onClick={()=>setDay(null)} aria-label="查看整周">{short(start)} – {short(end)}</button><button type="button" aria-label="下一周" onClick={()=>move(1)} disabled={!offset}><ChevronRight/></button></div>
 <div className="c1-weekstrip" aria-label="筛选日期">{week.days.map((d,i)=><button type="button" key={d.date} className={d.date===today?"today":""} aria-pressed={d.date===day} onClick={()=>setDay(prev=>prev===d.date?null:d.date)}><span>周{"一二三四五六日"[i]}</span><b>{Number(d.date.slice(-2))}</b><span className="c1-day-dots" aria-hidden="true">{filter!=="weight"&&runDateSet.has(d.date)&&<i className="run-dot"/>}{filter!=="run"&&weightDateSet.has(d.date)&&<i className="weight-dot"/>}</span></button>)}</div>
 <div className="c1-week-records">{dates.map(d=>{const rr=filter==="weight"?[]:runs.filter(r=>runLocalDate(r)===d);const ww=filter==="run"?[]:weights.filter(w=>w.date===d);return rr.length+ww.length===0?null:<section key={d}><h3>{short(d)} <small>周{"一二三四五六日"[week.days.findIndex(x=>x.date===d)]}</small></h3>{rr.map(r=><Fragment key={r.id}><button type="button" className="c1-record-row run" id={"record-row-"+r.id} key={r.id} onClick={()=>onSelectRun(selectedRun===r.id?null:r.id)} aria-expanded={selectedRun===r.id}><Activity size={29}/><span><b>跑步</b><small>{r.distanceKm.toFixed(1)} km · {formatDuration(r.durationSec)} · {formatPace(r.avgPaceSecPerKm)}/km</small></span><span className="fitness-chevron"><ChevronRight size={15}/></span></button>{selectedRun===r.id && <div className="fitness-record-detail"><span>平均心率 <b>{r.avgHeartRateBpm} bpm</b></span><span>平均步频 <b>{r.avgCadenceSpm} spm</b></span><span>平均功率 <b>{r.avgPowerW} W</b></span><span>气温 <b>{r.weather?.temperatureC??"—"} °C</b></span><div className="fitness-record-detail-actions"><button className="ghost-button" type="button" onClick={()=>onRun(r)}>编辑记录</button><button className="ghost-button danger-button" type="button" disabled={deleting} onClick={()=>onDeleteRun(r)}>删除记录</button></div></div>}</Fragment>)}{ww.map(w=><Fragment key={w.date}><button type="button" className="c1-record-row weight" key={w.date} onClick={()=>setSelectedWeight(selectedWeight===w.date?null:w.date)} aria-expanded={selectedWeight===w.date}><Scale size={28}/><span><b>体重</b><small>{w.weightKg.toFixed(1)} kg</small></span><span className="fitness-chevron"><ChevronRight size={15}/></span></button>{selectedWeight===w.date&&<div className="fitness-record-detail"><div className="fitness-record-detail-actions"><button type="button" className="ghost-button" onClick={()=>onWeight(w)}>编辑体重</button><button type="button" className="ghost-button danger-button" disabled={deleting} onClick={()=>onDeleteWeight(w)}>删除体重</button></div></div>}</Fragment>)}</section>})}{!count&&<p className="c1-empty">所选日期没有记录</p>}</div>
 </section>
}

function HistoryManager({
  runs,
  shoes,
  weights,
  onEditRun,
  onEditWeight,
  onDeleteRun,
  onDeleteWeight,
  deleting = false
}: {
  runs: RunningRecord[];
  shoes: RunningShoe[];
  weights: WeightRecord[];
  onEditRun: (run: RunningRecord) => void;
  onEditWeight: (weight: WeightRecord) => void;
  onDeleteRun: (run: RunningRecord) => void;
  onDeleteWeight: (weight: WeightRecord) => void;
  deleting?: boolean;
}) {
  const months = useMemo(() => groupHistoryByMonth(runs, weights), [runs, weights]);
  const shoeNames = useMemo(() => new Map(shoes.map((shoe) => [shoe.id, shoe.name])), [shoes]);
  const [expandedMonths, setExpandedMonths] = useState<Set<string>>(() => new Set());
  const initializedHistory = useRef(false);
  const latestMonth = months[0]?.month;
  useEffect(() => {
    if (latestMonth && !initializedHistory.current) {
      initializedHistory.current = true;
      setExpandedMonths(new Set([latestMonth]));
    }
  }, [latestMonth]);

  function toggleMonth(month: string) {
    setExpandedMonths((current) => {
      const next = new Set(current);
      if (next.has(month)) {
        next.delete(month);
      } else {
        next.add(month);
      }
      return next;
    });
  }

  return (
    <section className="panel history-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">History</p>
          <h2 id="record-history" className="record-focus-target" tabIndex={-1}>历史记录管理</h2>
        </div>
      </div>
      <div className="history-list">
        {months.map((month) => {
          const isExpanded = expandedMonths.has(month.month);
          return (
            <section className="history-month" key={month.month}>
              <button
                type="button"
                className="history-month-heading"
                aria-expanded={isExpanded}
                onClick={() => toggleMonth(month.month)}
              >
                <span className="history-month-title">
                  <strong>{month.month}</strong>
                  <span>
                    {month.runs.length} 次跑步 · {month.weights.length} 条体重
                  </span>
                </span>
                <span className="history-month-toggle">{isExpanded ? "收起" : "展开"}</span>
              </button>
              {isExpanded && (
                <div className="history-columns">
                  <div>
                    <h3>跑步</h3>
                    <div className="history-items">
                      {month.runs.map((run) => {
                        const completeSplitCount = run.splits.filter((split) => split.kind !== "tail").length;
                        const tailSplit = run.splits.find((split) => split.kind === "tail");
                        const hasSplits = completeSplitCount > 0 || Boolean(tailSplit);
                        const hasShoe = Boolean(run.shoeId);
                        const shoeName = run.shoeId ? shoeNames.get(run.shoeId) ?? "已删除跑鞋" : "未关联跑鞋";
                        return (
                          <div className="history-item" key={run.id}>
                            <div className="history-item-main">
                              <div className="history-title-row">
                                <strong>{runLocalDate(run)}</strong>
                                <span className="history-badges">
                                  <HistoryDataBadge
                                    present={hasSplits}
                                    title={hasSplits
                                      ? `${completeSplitCount} 段${tailSplit ? ` + 尾段 ${formatDuration(tailSplit.durationSec ?? 0)}` : ""}`
                                      : "未录入分段"}
                                    className="split-badge"
                                  >
                                    <SplitBadgeIcon />
                                  </HistoryDataBadge>
                                  <HistoryDataBadge present={hasShoe} title={shoeName} className="shoe-badge">
                                    <ShoeBadgeIcon />
                                  </HistoryDataBadge>
                                </span>
                              </div>
                              <div className="history-stat-row">
                                <span className="history-stat">
                                  <small>里程</small>
                                  <b>{run.distanceKm.toFixed(2)} km</b>
                                </span>
                                <span className="history-stat">
                                  <small>配速</small>
                                  <b>{formatPace(run.avgPaceSecPerKm)} /km</b>
                                </span>
                                <span className="history-stat">
                                  <small>用时</small>
                                  <b>{formatDuration(run.durationSec)}</b>
                                </span>
                                <span className="history-stat">
                                  <small>耗能评分</small>
                                  <b>{run.effortScore ?? "-"}</b>
                                </span>
                              </div>
                            </div>
                            <div className="record-actions">
                              <button type="button" className="ghost-button small-button" onClick={() => onEditRun(run)}>
                                编辑
                              </button>
                              <button type="button" className="ghost-button small-button danger-button" disabled={deleting} onClick={() => onDeleteRun(run)}>
                                删除
                              </button>
                            </div>
                          </div>
                        );
                      })}
                      {month.runs.length === 0 && <p className="muted-text">本月没有跑步记录。</p>}
                    </div>
                  </div>
                  <div>
                    <h3>体重</h3>
                    <div className="history-items">
                      {month.weights.map((weight) => (
                        <div className="history-item" key={weight.date}>
                          <div className="history-item-main">
                            <strong>{weight.date}</strong>
                            <div className="history-stat-row weight-stat-row">
                              <span className="history-stat weight-stat">
                                <small>体重</small>
                                <b>{weight.weightKg.toFixed(1)} kg</b>
                              </span>
                            </div>
                          </div>
                          <div className="record-actions">
                            <button type="button" className="ghost-button small-button" onClick={() => onEditWeight(weight)}>
                              编辑
                            </button>
                            <button type="button" className="ghost-button small-button danger-button" disabled={deleting} onClick={() => onDeleteWeight(weight)}>
                              删除
                            </button>
                          </div>
                        </div>
                      ))}
                      {month.weights.length === 0 && <p className="muted-text">本月没有体重记录。</p>}
                    </div>
                  </div>
                </div>
              )}
            </section>
          );
        })}
        {months.length === 0 && <p className="muted-text">还没有历史记录。</p>}
      </div>
    </section>
  );
}

function Dashboard({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  useEffect(() => {
    const tag = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const old = tag?.content; if (tag) tag.content = "#000";
    return () => { if (tag && old !== undefined) tag.content = old; };
  }, []);
  const [runs, setRuns] = useState<RunningRecord[]>([]);
  const [shoes, setShoes] = useState<RunningShoe[]>([]);
  const [weights, setWeights] = useState<WeightRecord[]>([]);
  const [runnerProfile, setRunnerProfile] = useState<RunnerProfile | null>(null);
  const [deepseekStatus, setDeepseekStatus] = useState<DeepseekKeyStatus>({ configured: false, maskedKey: null, updatedAt: null, customPrompt: "" });
  const [aiAnalysis, setAiAnalysis] = useState<AiPredictionAnalysis | null>(null);
  const [deepAnalysis, setDeepAnalysis] = useState<AiDeepAnalysis | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepPhase, setDeepPhase] = useState<"preparing" | "analyzing" | "finalizing">("preparing");
  const [deepElapsedSeconds, setDeepElapsedSeconds] = useState(0);
  const [aiError, setAiError] = useState("");
  const [deepError, setDeepError] = useState("");
  const [proCacheStatus, setProCacheStatus] = useState<ProCacheStatus>("missing");
  const [deepPrompt, setDeepPrompt] = useState("");
  const [promptSaving, setPromptSaving] = useState(false);
  const [promptError, setPromptError] = useState("");
  const [targetDistance, setTargetDistance] = useState(21.0975);
  const [previewDistance, setPreviewDistance] = useState<number | null>(null);
  const [editingTarget, setEditingTarget] = useState(false);
  const [targetDistanceInput, setTargetDistanceInput] = useState("21.0975");
  const [predictionMode, setPredictionMode] = useState<PredictionMode>("distance-date");
  const [appliedPredictionMode, setAppliedPredictionMode] = useState<PredictionMode>("distance-date");
  const [targetFinishInput, setTargetFinishInput] = useState("2:00:00");
  const [appliedTargetFinishInput, setAppliedTargetFinishInput] = useState("2:00:00");
  const [targetDateInput, setTargetDateInput] = useState(() => {
    const date = new Date();
    date.setMonth(date.getMonth() + 6);
    return date.toISOString().slice(0, 10);
  });
  const [appliedTargetDateInput, setAppliedTargetDateInput] = useState(targetDateInput);
  const [targetError, setTargetError] = useState("");
  const [aiRetry,setAiRetry]=useState(0);
  const [targetSaving, setTargetSaving] = useState(false);
  const targetSaveVersion = useRef(0);
  const targetSavePending = useRef(false);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState<Partial<Record<DashboardResource, string>>>({});
  const [loadedResources, setLoadedResources] = useState<LoadedResources>({});
  const loadVersion = useRef(0);
  const dashboardMounted = useRef(false);
  const aiRequestVersion = useRef(0);
  const promptRequestVersion = useRef(0);
  const [editingRun, setEditingRun] = useState<RunningRecord | null>(null);
  const [editingWeight, setEditingWeight] = useState<WeightRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<{ message: string; run?: RunningRecord; weight?: WeightRecord } | null>(null);
  const [weightSaveError, setWeightSaveError] = useState("");
  const [activeView, setActiveView] = useState<AppView>("home");
  const [trendOpen, setTrendOpen] = useState(false);
  const [savedRun, setSavedRun] = useState<RunningRecord | null>(null);

  // c1-short-flows
  type RecordPane = "record-history" | "record-run" | "record-weight";
  const [recordPane, setRecordPane] = useState<RecordPane>("record-history");
  const [recordsVisited, setRecordsVisited] = useState(false);
  const historyScroll=useRef(0), historyOrigin=useRef<HTMLElement|null>(null);
  const guard=useRef({dirty:false,saving:false});
  const [picker,setPicker]=useState(false),[screenshot,setScreenshot]=useState(false),[saveNotice,setSaveNotice]=useState("");
  const [reveal,setReveal]=useState<{id:string;nonce:number}|null>(null);
  const nonce=useRef(0),afterBack=useRef<null|(()=>void)>(null),session=useRef(0);
  function openPicker(){
    history.pushState({...history.state,recordChooser:true},"");
    setPicker(true);
  }
  function closePicker(){
    if(history.state?.recordChooser)history.back();else setPicker(false);
  }
  useEffect(()=>{
    if(!picker)return;
    const close=()=>setPicker(false);window.addEventListener("popstate",close);
    return ()=>window.removeEventListener("popstate",close);
  },[picker]);
  function mayLeave(){
    return activeView!=="records"||recordPane==="record-history"||(!guard.current.saving&&(!guard.current.dirty||window.confirm("当前修改尚未保存，放弃修改并离开？")));
  }
  function leave(action:()=>void, saved=false){
    if(!saved&&!mayLeave())return;
    if(activeView==="records"&&recordPane!=="record-history"&&history.state?.runningRecord===session.current){afterBack.current=action;history.back();}
    else action();
  }
  useEffect(()=>{
    if(activeView!=="records"||recordPane==="record-history")return;
    const pop=()=>{const action=afterBack.current;afterBack.current=null;if(action){action();return;}if(mayLeave())returnToHistory();else history.pushState({...history.state,runningRecord:session.current},"");};
    const unload=(e:BeforeUnloadEvent)=>{if(guard.current.dirty||guard.current.saving){e.preventDefault();e.returnValue="";}};
    window.addEventListener("popstate",pop);window.addEventListener("beforeunload",unload);
    return ()=>{window.removeEventListener("popstate",pop);window.removeEventListener("beforeunload",unload);};
  },[activeView,recordPane]);
  const [historySelected,setHistorySelected]=useState<string|null>(null);
  const [recordFocus, setRecordFocus] = useState<{ id: RecordPane; screenshot: boolean } | null>(null);

  function switchView(view: AppView) {
    if(view==="records"&&activeView==="records"){if(recordPane!=="record-history")leave(returnToHistory);return;}
    leave(()=>{setPicker(false);
    if (view === "records") {
      setRecordPane("record-history");
      setRecordsVisited(true);
      setEditingRun(null);setEditingWeight(null);
    }
    setRecordFocus(null);
    startTransition(() => setActiveView(view));
    requestAnimationFrame(() => window.scrollTo({ top: 0 }));
    });
  }

  function returnToHistory() {
    setRecordFocus(null);setRecordPane("record-history");
    setEditingRun(null);setEditingWeight(null);guard.current={dirty:false,saving:false};
    requestAnimationFrame(()=>{historyOrigin.current?.focus({preventScroll:true});window.scrollTo({top:historyScroll.current,behavior:"instant"});});
  }
  function goToRecord(id: RecordPane, screenshot = false) {
    if(activeView==="records" && recordPane==="record-history"){historyScroll.current=window.scrollY;if(!picker)historyOrigin.current=document.activeElement as HTMLElement;}
    if(id!=="record-history"){setSaveNotice("");setSavedRun(null);setScreenshot(screenshot);guard.current={dirty:false,saving:false};const state={...history.state,runningRecord:++session.current};delete state.recordChooser;if(picker&&history.state?.recordChooser)history.replaceState(state,"");else history.pushState(state,"");}
    setPicker(false);
    if(id!=="record-weight"){setEditingWeight(null);setWeightSaveError("");}
    if(id!=="record-run")setEditingRun(null);
    setRecordsVisited(true);
    setActiveView("records");
    setRecordPane(id);
    setRecordFocus({ id, screenshot });
  }

  useEffect(() => {
    if (activeView !== "records" || !recordFocus) return;
    const target = recordFocus.screenshot
      ? document.querySelector<HTMLElement>(".screenshot-picker input")
      : document.getElementById(recordFocus.id);
    target?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
    setRecordFocus(null);
  }, [activeView, recordFocus]);

  async function refresh(resources = Object.keys(dashboardResourceLabels) as DashboardResource[]) {
    const version = ++loadVersion.current;
    setLoading(true);

    async function load<T>(resource: DashboardResource, request: () => Promise<T>, apply: (data: T) => void) {
      if (!resources.includes(resource)) return;
      try {
        const data = await request();
        if (version !== loadVersion.current) return;
        apply(data);
        setLoadedResources((current) => ({ ...current, [resource]: true }));
        setLoadErrors((current) => {
          const next = { ...current };
          delete next[resource];
          return next;
        });
      } catch (error) {
        if (version !== loadVersion.current) return;
        setLoadErrors((current) => ({
          ...current,
          [resource]: error instanceof Error ? error.message : "请检查网络后重试。"
        }));
      }
    }

    await Promise.all([
      load("runs", api.listRuns, (data) => setRuns(sortRuns(data.runs))),
      load("shoes", api.listShoes, (data) => setShoes(sortShoes(data.shoes))),
      load("weights", api.listWeights, (data) => setWeights(sortWeights(data.weights))),
      load("profile", api.getRunnerProfile, (data) => {
        setRunnerProfile(data.profile);
        const savedTarget = data.profile?.predictionTarget;
        if (!savedTarget) return;
        setTargetDistance(savedTarget.targetDistanceKm);
        setTargetDistanceInput(String(savedTarget.targetDistanceKm));
        setPredictionMode(savedTarget.mode);
        setAppliedPredictionMode(savedTarget.mode);
        const finishInput = savedTarget.targetFinishSec ? formatDuration(savedTarget.targetFinishSec) : "2:00:00";
        setTargetFinishInput(finishInput);
        setAppliedTargetFinishInput(finishInput);
        if (savedTarget.targetDate) {
          setTargetDateInput(savedTarget.targetDate);
          setAppliedTargetDateInput(savedTarget.targetDate);
        }
      }),
      load("aiSettings", api.getDeepseekSettings, (data) => {
        setDeepseekStatus(data.deepseek);
        setDeepPrompt(data.deepseek.customPrompt);
      })
    ]);
    if (version === loadVersion.current) setLoading(false);
  }

  useEffect(() => {
    dashboardMounted.current = true;
    void refresh();
    return () => {
      dashboardMounted.current = false;
      loadVersion.current += 1;
      aiRequestVersion.current += 1;
      promptRequestVersion.current += 1;
      targetSaveVersion.current += 1;
    };
  }, []);

  const displayed = displayedTarget(previewDistance, targetDistance, appliedPredictionMode,
    parseDuration(appliedTargetFinishInput), appliedTargetDateInput);
  const savedDistanceLabel = predictionPresets.find(([distance]) => distance === targetDistance)?.[1] ?? `${targetDistance} km`;
  const { distance: predictionDistance, mode: displayMode, finishSec: aiTargetFinishSec, date: aiTargetDate } = displayed;
  const prediction = useMemo(() => {
    if (activeView !== "prediction") return null;
    try {
      return buildPrediction(runs, weights, predictionDistance, {
        targetFinishSec: aiTargetFinishSec,
        targetDate: aiTargetDate,
        runnerProfile
      });
    } catch {
      return null;
    }
  }, [activeView, runs, weights, runnerProfile, predictionDistance, aiTargetFinishSec, aiTargetDate]);

  const aiContext = useMemo(() => ({
    activeView,
    configured: deepseekStatus.configured,
    keyUpdatedAt: deepseekStatus.updatedAt,
    predictionStatus: prediction?.status,
    targetDistance: predictionDistance,
    targetFinishSec: aiTargetFinishSec,
    targetDate: aiTargetDate,
    runs,
    weights,
    runnerProfile,
    username: user.username
  }), [activeView, deepseekStatus.configured, deepseekStatus.updatedAt, prediction?.status,
    predictionDistance, aiTargetFinishSec, aiTargetDate, runs, weights, runnerProfile, user.username]);
  const currentAiContext = useRef(aiContext);
  currentAiContext.current = aiContext;
  // Never paint an earlier distance's time under a newly selected distance, even for one frame.
  const resultContext = useRef<typeof aiContext | null>(null);
  const [pendingDeepRequest, setPendingDeepRequest] = useState<{
    context: typeof aiContext;
    force: boolean;
    promptVersion: number;
  } | null>(null);

  function samePredictionInput(first: typeof aiContext, second: typeof aiContext) {
    return first.activeView === second.activeView && first.username === second.username &&
      first.targetDistance === second.targetDistance && first.targetFinishSec === second.targetFinishSec &&
      first.targetDate === second.targetDate && first.runs === second.runs && first.weights === second.weights &&
      first.runnerProfile === second.runnerProfile && first.predictionStatus === second.predictionStatus;
  }

  useEffect(() => {
    const version = ++aiRequestVersion.current;
    const isCurrent = () => dashboardMounted.current && version === aiRequestVersion.current && currentAiContext.current === aiContext;
    resultContext.current = aiContext;
    setAiAnalysis(null);
    setDeepAnalysis(null);
    setDeepError("");
    setDeepLoading(false);
    setAiLoading(false);
    setProCacheStatus("missing");
    setAiError("");
    if (aiContext.activeView !== "prediction" || !aiContext.configured || aiContext.predictionStatus !== "ready") return;
    setAiLoading(true);
    const timer = window.setTimeout(() => { void api.aiPrediction({
      kind: "current",
      cacheOnly: true,
      targetDistanceKm: predictionDistance,
      targetFinishSec: aiTargetFinishSec,
      targetDate: aiTargetDate
    }).then((result) => {
      if (isCurrent()) {
        setProCacheStatus(result.proCacheStatus ?? "missing");
        if (!result.analysis) {
          setAiAnalysis(null);
          setDeepAnalysis(null);
        } else if (result.analysis.kind === "deep") {
          setDeepAnalysis(result.analysis);
          if (result.standard) setAiAnalysis(result.standard);
        } else {
          setAiAnalysis(result.analysis);
          setDeepAnalysis(null);
        }
      }
    }).catch((error) => {
      if (isCurrent()) setAiError(error instanceof Error ? error.message : "AI 分析缓存读取失败。");
    }).finally(() => {
      if (isCurrent()) setAiLoading(false);
    }); }, 200);
    return () => {
      window.clearTimeout(timer);
      if (version === aiRequestVersion.current) aiRequestVersion.current += 1;
    };
  }, [aiContext,aiRetry]);

  async function requestCurrentAiAnalysis(): Promise<void> {
    const context = currentAiContext.current;
    if (!dashboardMounted.current || context.activeView !== "prediction" || !context.configured || context.predictionStatus !== "ready") return;
    const version = ++aiRequestVersion.current;
    const isCurrent = () => dashboardMounted.current && version === aiRequestVersion.current && currentAiContext.current === context;
    setAiError("");
    setDeepError("");
    setAiLoading(true);
    try {
      const result = await api.aiPrediction({
        kind: "current",
        targetDistanceKm: context.targetDistance,
        targetFinishSec: context.targetFinishSec,
        targetDate: context.targetDate
      });
      if (!isCurrent()) return;
      setProCacheStatus(result.proCacheStatus ?? "missing");
      if (!result.analysis) {
        setAiAnalysis(null);
        setDeepAnalysis(null);
      } else if (result.analysis.kind === "deep") {
        setDeepAnalysis(result.analysis);
        if (result.standard) setAiAnalysis(result.standard);
      } else {
        setAiAnalysis(result.analysis);
        setDeepAnalysis(null);
      }
    } catch (error) {
      if (isCurrent()) setAiError(error instanceof Error ? error.message : "AI 分析生成失败。");
    } finally {
      if (isCurrent()) setAiLoading(false);
    }
  }

  useEffect(() => {
    if (!pendingDeepRequest) return;
    setPendingDeepRequest(null);
    if (dashboardMounted.current && pendingDeepRequest.promptVersion === promptRequestVersion.current &&
      samePredictionInput(pendingDeepRequest.context, aiContext)) {
      void generateDeepAnalysis(pendingDeepRequest.force).catch(() => undefined);
    }
  }, [aiContext, pendingDeepRequest]);

  useEffect(() => {
    if (!deepLoading) return;
    setDeepElapsedSeconds(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setDeepElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deepLoading]);

  async function saveDeepPrompt(regenerate = true): Promise<void> {
    const version = ++promptRequestVersion.current;
    const context = currentAiContext.current;
    const isCurrent = () => dashboardMounted.current && version === promptRequestVersion.current;
    aiRequestVersion.current += 1;
    setAiLoading(false);
    setDeepLoading(false);
    setPromptSaving(true);
    setPromptError("");
    try {
      const result = await api.saveDeepseekPrompt(deepPrompt);
      if (!isCurrent()) return;
      setDeepseekStatus(result.deepseek);
      setDeepPrompt(result.deepseek.customPrompt);
      if (regenerate && currentAiContext.current.activeView === "prediction" && (aiAnalysis || deepAnalysis) &&
        samePredictionInput(currentAiContext.current, context) && result.deepseek.configured && context.predictionStatus === "ready") {
        setPendingDeepRequest({ context, force: true, promptVersion: version });
      }
    } catch (error) {
      if (!isCurrent()) return;
      setPromptError(error instanceof Error ? error.message : "个性化提示词保存失败。");
      throw error;
    } finally {
      if (isCurrent()) setPromptSaving(false);
    }
  }

  async function generateDeepAnalysis(force = false): Promise<void> {
    const context = currentAiContext.current;
    if (!dashboardMounted.current || !context.configured || context.predictionStatus !== "ready") return;
    const version = ++aiRequestVersion.current;
    const isCurrent = () => dashboardMounted.current && version === aiRequestVersion.current && currentAiContext.current === context;
    setAiLoading(false);
    setAiError("");
    setDeepLoading(true);
    setDeepPhase("preparing");
    setDeepError("");
    try {
      setDeepPhase("analyzing");
      const result = await api.aiPrediction({
        kind: "deep",
        targetDistanceKm: context.targetDistance,
        targetFinishSec: context.targetFinishSec,
        targetDate: context.targetDate,
        force
      });
      if (!isCurrent()) return;
      setDeepPhase("finalizing");
      await new Promise((resolve) => window.setTimeout(resolve, 320));
      if (!isCurrent()) return;
      if (result.analysis?.kind === "deep") {
        setDeepAnalysis(result.analysis);
        setProCacheStatus("restored");
      }
      if (result.standard) setAiAnalysis(result.standard);
    } catch (error) {
      if (!isCurrent()) return;
      setDeepError(error instanceof Error ? error.message : "深度分析生成失败。");
      throw error;
    } finally {
      if (isCurrent()) setDeepLoading(false);
    }
  }

  async function requestDeepAnalysis(force = false) {
    const context = currentAiContext.current;
    if (deepPrompt.trim() !== deepseekStatus.customPrompt) {
      try {
        await saveDeepPrompt(false);
      } catch {
        return;
      }
      if (dashboardMounted.current && samePredictionInput(currentAiContext.current, context)) {
        setPendingDeepRequest({ context, force, promptVersion: promptRequestVersion.current });
      }
      return;
    }
    if (!dashboardMounted.current || currentAiContext.current !== context) return;
    await generateDeepAnalysis(force).catch(() => undefined);
  }

  function upsertRun(run: RunningRecord) {
    setRuns((current) => sortRuns([run, ...current.filter((item) => item.id !== run.id)]));
  }

  function saveRunAndShow(run: RunningRecord) {
    upsertRun(run);
    leave(()=>{returnToHistory();setSavedRun(run);setSaveNotice("跑步记录已保存");},true);
  }

  function upsertWeight(weight: WeightRecord, previousDate: string | null = null) {
    setWeights((current) =>
      sortWeights([weight, ...current.filter((item) => item.date !== weight.date && item.date !== previousDate)])
    );
  }

  function upsertShoe(shoe: RunningShoe) {
    setShoes((current) => sortShoes([shoe, ...current.filter((item) => item.id !== shoe.id)]));
  }

  function removeShoeFromState(shoeId: string) {
    setShoes((current) => current.filter((shoe) => shoe.id !== shoeId));
    setRuns((current) => current.map((run) => (run.shoeId === shoeId ? { ...run, shoeId: null, updatedAt: new Date().toISOString() } : run)));
  }

  const summary = useMemo(() => {
    const totalDistance = runs.reduce((sum, run) => sum + run.distanceKm, 0);
    const bestPace = runs.reduce<number | null>((best, run) => {
      const pace = run.avgPaceSecPerKm;
      return Number.isFinite(pace) && pace > 0 && (best === null || pace < best) ? pace : best;
    }, null);
    const latestWeight = weights[0]?.weightKg ?? null;
    return { totalDistance, bestPace, latestWeight };
  }, [runs, weights]);

  const heartRateBaseline = useMemo(() => buildHeartRateBaseline(runnerProfile, runs), [runnerProfile, runs]);
  const deferredView = useDeferredValue(activeView);
  const predictionBacktest = useMemo(
    () => deferredView === "prediction" ? buildPredictionBacktest(runs, weights, { runnerProfile }) : null,
    [deferredView, runs, weights, runnerProfile]
  );

  const targetIsDirty =
    targetDistanceInput !== String(targetDistance) ||
    predictionMode !== appliedPredictionMode ||
    targetFinishInput !== appliedTargetFinishInput ||
    targetDateInput !== appliedTargetDateInput;

  function resetTargetDraft() {
    setTargetDistanceInput(String(targetDistance));
    setPredictionMode(appliedPredictionMode);
    setTargetFinishInput(appliedTargetFinishInput);
    setTargetDateInput(appliedTargetDateInput);
    setTargetError("");
  }

  function browseDistance(distance: number | null) {
    if (targetSavePending.current) return;
    setEditingTarget(false);
    setPreviewDistance(distance);
  }

  async function applyPredictionTarget(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (targetSavePending.current) return;
    const trimmedDistance = targetDistanceInput.trim();
    if (!isCompleteDecimalInput(trimmedDistance)) {
      setTargetError("请先完整输入目标距离。");
      return;
    }

    const nextDistance = Number(trimmedDistance);
    if (!Number.isFinite(nextDistance) || nextDistance <= 0) {
      setTargetError("目标距离需要大于 0。");
      return;
    }

    const nextMode = predictionMode;
    const nextFinishSec = nextMode === "finish-date" ? parseDuration(targetFinishInput) : null;
    const nextDate = nextMode === "date-finish" ? targetDateInput : null;
    if(nextMode==="finish-date"&&(!nextFinishSec||!Number.isFinite(nextFinishSec)||nextFinishSec<=0)){setTargetError("请输入有效的目标完赛用时，例如 2:00:00。");return;}
    if (nextMode === "date-finish" && (typeof nextDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(nextDate))) {
      setTargetError("请选择有效的目标日期。");
      return;
    }
    const version = ++targetSaveVersion.current;
    const isCurrent = () => dashboardMounted.current && version === targetSaveVersion.current;
    targetSavePending.current = true;
    setTargetSaving(true);
    try {
      const saved = (await api.savePredictionTarget({
        mode: nextMode, targetDistanceKm: nextDistance, targetFinishSec: nextFinishSec, targetDate: nextDate
      })).profile;
      if (!isCurrent()) return;
      setRunnerProfile(saved);
      setLoadedResources((current) => ({ ...current, profile: true }));
      setLoadErrors((current) => {
        const next = { ...current };
        delete next.profile;
        return next;
      });
    } catch (error) {
      if (isCurrent()) setTargetError(error instanceof Error ? `目标未保存：${error.message}` : "目标保存失败，请稍后重试。");
      return;
    } finally {
      if (isCurrent()) {
        targetSavePending.current = false;
        setTargetSaving(false);
      }
    }
    setTargetError("");
    setTargetDistance(nextDistance);
    setTargetDistanceInput(String(nextDistance));
    setAppliedPredictionMode(predictionMode);
    setAppliedTargetFinishInput(targetFinishInput);
    setAppliedTargetDateInput(targetDateInput);
    setPreviewDistance(null);
    setEditingTarget(false);
  }

  async function deleteRunRecord(run: RunningRecord) {
    if (deleting) return;
    const ok = window.confirm(`确定删除 ${runLocalDate(run)} 的跑步记录吗？此操作不能撤销。`);
    if (!ok) return;
    setDeleting(true);
    setDeleteFailure(null);
    try {
      await api.deleteRun(run.id);
      if (editingRun?.id === run.id) setEditingRun(null);
      setSavedRun((current) => current?.id === run.id ? null : current);
      setRuns((current) => current.filter((item) => item.id !== run.id));
    } catch (error) {
      setDeleteFailure({ run, message: error instanceof Error ? error.message : "请稍后重试。" });
      await refresh(["runs"]);
    } finally {
      setDeleting(false);
    }
  }

  async function deleteWeightRecord(weight: WeightRecord) {
    if (deleting) return;
    const ok = window.confirm(`确定删除 ${weight.date} 的体重记录吗？此操作不能撤销。`);
    if (!ok) return;
    setDeleting(true);
    setDeleteFailure(null);
    try {
      await api.deleteWeight(weight.date);
      if (editingWeight?.date === weight.date) setEditingWeight(null);
      setWeights((current) => current.filter((item) => item.date !== weight.date));
    } catch (error) {
      setDeleteFailure({ weight, message: error instanceof Error ? error.message : "请稍后重试。" });
      await refresh(["weights"]);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className={`app-shell c1-home-shell c1-view-${activeView}`}>
      <header className="topbar">
        <div className="topbar-main">
          <div className="brand-lockup">
            <span className="brand-mark" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <h1>RUNNING PLATFORM</h1>
          </div>
          <GlassNav active={activeView} onSelect={switchView}/>
        </div>
        <div className="user-actions">
          <RunnerProfileMenu
            username={user.username}
            profile={runnerProfile}
            profileLoaded={loadedResources.profile === true}
            deepseekStatus={deepseekStatus}
            deepPrompt={deepPrompt}
            promptSaving={promptSaving}
            promptError={promptError}
            onSaved={setRunnerProfile}
            onDeepseekStatusChanged={(status) => {
              setDeepseekStatus(status);
              if (!status.configured) {
                setAiAnalysis(null);
                setDeepAnalysis(null);
              }
            }}
            onDeepPromptChange={(value) => {
              setDeepPrompt(value.slice(0, 1000));
              setPromptError("");
            }}
            onSaveDeepPrompt={saveDeepPrompt}
            onLogout={onLogout}
          />
          <button className="ghost-button desktop-logout-button" onClick={onLogout}>退出</button>
        </div>
      </header>

      {Object.keys(loadErrors).length > 0 && (
        <section className="data-load-error" role="alert" aria-label="数据加载失败">
          <div>
            <strong>部分数据加载失败</strong>
            <p>已加载的数据仍可查看；请重试失败的项目。</p>
            <ul>
              {Object.entries(loadErrors).map(([resource, message]) => (
                <li key={resource}>{dashboardResourceLabels[resource as DashboardResource]}：{message}</li>
              ))}
            </ul>
          </div>
          <button
            type="button"
            className="ghost-button"
            disabled={loading}
            onClick={() => void refresh(Object.keys(loadErrors) as DashboardResource[])}
          >
            {loading ? "加载中..." : "重试加载"}
          </button>
        </section>
      )}

      {deleteFailure && (
        <section className="data-load-error" role="alert" aria-label="删除失败">
          <div><strong>删除请求失败</strong><p>{deleteFailure.message}</p><p>已尝试重新加载记录，请核对当前列表。</p></div>
          {((deleteFailure.run && runs.some((run) => run.id === deleteFailure.run?.id)) ||
            (deleteFailure.weight && weights.some((weight) => weight.date === deleteFailure.weight?.date))) && (
            <button
              type="button"
              className="ghost-button"
              disabled={deleting}
              onClick={() => {
                if (deleteFailure.run) void deleteRunRecord(deleteFailure.run);
                else if (deleteFailure.weight) void deleteWeightRecord(deleteFailure.weight);
              }}
            >重试删除</button>
          )}
        </section>
      )}

      {activeView === "home" && (
        <section className="home-dashboard">
          <TrackHome username={user.username}
            runs={runs}
            ready={loadedResources.runs === true}
            failed={Boolean(loadErrors.runs)}
            onAdd={() => {goToRecord("record-history");openPicker();}}
            onHistory={(run)=>{goToRecord("record-history");setReveal({id:run.id,nonce:++nonce.current});}}
          />
          <details className="c1-more"><summary>累计数据与训练趋势</summary>
          <section className="summary-grid" aria-label="累计数据概览">
            <div className="metric-card">
              <span>累计距离</span>
              <strong>{loadedResources.runs ? `${summary.totalDistance.toFixed(1)} km` : "待加载"}</strong>
            </div>
            <div className="metric-card">
              <span>最佳平均配速</span>
              <strong>{!loadedResources.runs ? "待加载" : summary.bestPace ? formatPace(summary.bestPace) : "-"}</strong>
            </div>
            <div className="metric-card">
              <span>最新体重</span>
              <strong>{!loadedResources.weights ? "待加载" : summary.latestWeight ? `${summary.latestWeight.toFixed(1)} kg` : "-"}</strong>
            </div>
            <div className="metric-card">
              <span>记录次数</span>
              <strong>{loadedResources.runs ? runs.length : "待加载"}</strong>
            </div>
          </section>

          <section className="panel training-trends-panel">
            <div className="training-recent-header">
              <div>

                <h2>跑步表现与训练负荷</h2>
              </div>
              {(runs.length > 0 || weights.length > 0) && <button
                type="button"
                className="ghost-button training-history"
                aria-expanded={trendOpen}
                aria-controls="training-trends-body"
                onClick={() => setTrendOpen((open) => !open)}
              >{trendOpen ? "收起趋势图" : "展开趋势图"}</button>}
            </div>
            <div id="training-trends-body" hidden={!trendOpen}>
              {trendOpen && (runs.length > 0 || weights.length > 0) && <TrainingTrends runs={runs} weights={weights} />}
            </div>
            {runs.length === 0 && weights.length === 0 && loadedResources.runs && loadedResources.weights && <p className="training-date">保存记录后可查看趋势。</p>}
          </section></details>
        </section>
      )}

      {activeView === "prediction" && (
        <section className="prediction-page">
          <section className="panel prediction-control-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Prediction Workspace</p>
                <h2>预测建议</h2>
              </div>
            </div>
            <nav className="c1-segments c1-race-tabs" aria-label="选择预测距离">
              {predictionPresets.map(([distance, label]) => <button key={distance} type="button"
                aria-pressed={predictionDistance === distance} disabled={targetSaving}
                onClick={() => browseDistance(distance)}>{label}</button>)}
            </nav>
            <div className="prediction-goal-toolbar">
              <button type="button" className="prediction-saved-goal" aria-pressed={previewDistance === null}
                disabled={targetSaving} onClick={() => browseDistance(null)}>{previewDistance === null ? "我的目标" : "查看我的目标"} · {savedDistanceLabel}</button>
              <button type="button" className="prediction-edit-goal" aria-expanded={editingTarget}
                aria-controls="c1-target-editor" disabled={targetSaving}
                onClick={() => { resetTargetDraft(); setEditingTarget(!editingTarget); }}>调整目标</button>
            </div>
            {editingTarget && <form id="c1-target-editor" className="target-controls" onSubmit={applyPredictionTarget}>
              <label className="target-input">
                预测模式
                <select value={predictionMode} disabled={targetSaving} onChange={(event) => setPredictionMode(event.target.value as PredictionMode)}>
                  <option value="distance-date">只看距离达成日期</option>
                  <option value="finish-date">目标距离 + 完赛时间</option>
                  <option value="date-finish">目标距离 + 达成日期</option>
                </select>
              </label>
              <label className="target-input">
                目标距离 km
                <input inputMode="decimal" value={targetDistanceInput} disabled={targetSaving} onChange={(event) => setTargetDistanceInput(event.target.value)} />
              </label>
              {predictionMode === "finish-date" && (
                <label className="target-input">
                  目标完赛
                  <input value={targetFinishInput} disabled={targetSaving} onChange={(event) => setTargetFinishInput(event.target.value)} onBlur={(event) => setTargetFinishInput(normalizeClockInput(event.target.value))} placeholder="2:00:00" />
                </label>
              )}
              {predictionMode === "date-finish" && (
                <label className="target-input">
                  目标日期
                  <input type="date" value={targetDateInput} disabled={targetSaving} onChange={(event) => setTargetDateInput(event.target.value)} />
                </label>
              )}
              <div className="target-apply prediction-goal-actions">
                {targetIsDirty && <span role="status">修改尚未保存</span>}
                <button type="submit" className="primary-button small-primary" disabled={targetSaving}>{targetSaving ? "保存中…" : "保存目标"}</button>
                <button className="ghost-button" type="button" disabled={targetSaving}
                  onClick={() => { resetTargetDraft(); setEditingTarget(false); }}>取消调整</button>
              </div>
              {targetError && <p role="alert" className="target-error">{targetError}</p>}
            </form>}
          </section>
          {predictionBacktest && <PredictionPanel
            prediction={prediction}
            mode={displayMode}
            backtest={predictionBacktest}
            deepseekConfigured={deepseekStatus.configured}
            aiAnalysis={resultContext.current === aiContext ? aiAnalysis : null}
            deepAnalysis={resultContext.current === aiContext ? deepAnalysis : null}
            aiLoading={aiLoading}
            deepLoading={deepLoading}
            deepPhase={deepPhase}
            deepElapsedSeconds={deepElapsedSeconds}
            aiError={aiError}
            deepError={deepError}
            proCacheStatus={proCacheStatus}
            deepPrompt={deepPrompt}
            savedDeepPrompt={deepseekStatus.customPrompt}
            promptSaving={promptSaving}
            promptError={promptError}
            onDeepPromptChange={(value) => {
              setDeepPrompt(value.slice(0, 1000));
              setPromptError("");
            }}
            onSaveDeepPrompt={saveDeepPrompt}
            onRequestDeepAnalysis={requestDeepAnalysis} onRetryAi={() => { void requestCurrentAiAnalysis(); }}
          />}
        </section>
      )}

      {(recordsVisited || activeView === "records") && (
        <section className="records-page" hidden={activeView !== "records"}>
          <header className="c1-header c1-inner-header"><h1>{recordPane==="record-history"?"运动记录":"记录录入"}</h1>{recordPane==="record-history"&&<button type="button" className="c1-add" onClick={e=>{historyOrigin.current=e.currentTarget;openPicker();}}><Plus size={18}/>记一次</button>}</header>
          {picker&&<RecordPicker onClose={closePicker} onChoose={mode=>{setEditingRun(null);setEditingWeight(null);setWeightSaveError("");goToRecord(mode==="weight"?"record-weight":"record-run",mode==="screenshot");}}/>}
          {recordPane==="record-history"&&saveNotice&&<div className="rn-notice" role="status"><b>{saveNotice}</b>{savedRun&&<button onClick={()=>{setSaveNotice("");switchView("home");}}>查看跑量</button>}<button aria-label="关闭保存提示" onClick={()=>setSaveNotice("")}>×</button></div>}
          {recordPane === "record-weight" && weightSaveError && (
            <section className="data-load-error" role="alert" aria-label="体重保存失败">
              <div><strong>体重保存请求失败</strong><p>{weightSaveError}</p></div>
            </section>
          )}
          <div className="c1-record-pane" hidden={recordPane !== "record-run"}>
            {activeView==="records" && recordPane === "record-run" && <RunForm runs={runs} shoes={shoes} editingRun={editingRun} guard={guard} screenshot={screenshot} onCancelEdit={()=>leave(returnToHistory)} onSaved={saveRunAndShow} />}
          </div>
          <div className="c1-record-pane" hidden={recordPane !== "record-weight"}>
              {activeView==="records" && recordPane==="record-weight" && <WeightForm
                weights={weights}
                editingWeight={editingWeight}
                guard={guard} onCancelEdit={()=>leave(returnToHistory)}
                onSaved={(w,prev)=>{upsertWeight(w,prev);leave(()=>{returnToHistory();setSaveNotice("体重记录已保存");},true);}}
                onSaveError={setWeightSaveError}
                onReload={async () => {
                  const result = await api.listWeights();
                  setWeights(result.weights);
                  if (editingWeight && !result.weights.some((weight) => weight.date === editingWeight.date)) setEditingWeight(null);
                }}
              />}
          </div>
          <div className="c1-record-pane" hidden={recordPane !== "record-history"}>
          <RecordSummary runs={runs} weights={weights} shoes={shoes} loaded={loadedResources} onLatest={id=>setReveal({id,nonce:++nonce.current})}/>
          <WeeklyHistory selectedRun={historySelected} onSelectRun={setHistorySelected} runs={runs} weights={weights} onRun={run => {setSavedRun(null);setEditingRun(run);goToRecord("record-run");}} onWeight={weight=>{setWeightSaveError("");setEditingWeight(weight);goToRecord("record-weight");}} onDeleteRun={deleteRunRecord} onDeleteWeight={deleteWeightRecord} deleting={deleting} reveal={reveal} />
          <details className="c1-disclosure c1-history-manager"><summary>按月管理记录</summary>
          <HistoryManager
            runs={runs}
            shoes={shoes}
            weights={weights}
            onEditRun={(run) => {
              setSavedRun(null);
              setEditingRun(run);
              goToRecord("record-run");
            }}
            onEditWeight={(weight) => {
              setWeightSaveError("");
              setEditingWeight(weight);
              goToRecord("record-weight");
            }}
            onDeleteRun={deleteRunRecord}
            onDeleteWeight={deleteWeightRecord}
            deleting={deleting}
          /></details>

          </div>
        </section>
      )}

      {activeView === "vdot" && <VdotPage runs={runs} />}

      {activeView === "shoes" && (
        <ShoeLibrary shoes={shoes} runs={runs} onSaved={upsertShoe} onDeleted={removeShoeFromState} onReload={() => refresh(["shoes", "runs"])} />
      )}
    </main>
  );
}

export default function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [booted, setBooted] = useState(false);

  // Keep the same first-paint shell mounted until the destination is committed.
  useLayoutEffect(() => {
    if (booted) window.dispatchEvent(new Event("run-start-done"));
  }, [booted]);

  useEffect(() => {
    let active = true;
    api.me().then((result) => {
      if (!active) return;
      setUser(result.user);
      setBooted(true);
    }).catch((error: unknown) => {
      if (!active) return;
      if ((error as { status?: number })?.status === 401) {
        setUser(null);
        setBooted(true);
      } else {
        window.dispatchEvent(new Event("run-start-failed"));
      }
    });
    return () => { active = false; };
  }, []);

  async function logout() {
    await api.logout().catch(() => undefined);
    setUser(null);
  }

  if (!booted) {
    return null;
  }

  return <ErrorBoundary>{user ? <Dashboard user={user} onLogout={logout} /> : <AuthDialog onAuthed={setUser} />}</ErrorBoundary>;
}
