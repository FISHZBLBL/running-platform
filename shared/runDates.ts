import type { RunningRecord } from "./types";

export const DEFAULT_RUN_TIME_ZONE = "Asia/Shanghai";

const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = dateFormatters.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  dateFormatters.set(timeZone, formatter);
  return formatter;
}

export function calendarDateFromDateTime(dateTime: string, timeZone = DEFAULT_RUN_TIME_ZONE): string {
  const date = new Date(dateTime);
  if (Number.isNaN(date.getTime())) return dateTime.slice(0, 10);
  const parts = dateFormatter(timeZone).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : dateTime.slice(0, 10);
}

export function runLocalDate(run: Pick<RunningRecord, "dateTime" | "localDate">): string {
  if (run.localDate && calendarDatePattern.test(run.localDate)) return run.localDate;
  return calendarDateFromDateTime(run.dateTime);
}

export function runLocalMonth(run: Pick<RunningRecord, "dateTime" | "localDate">): string {
  return runLocalDate(run).slice(0, 7);
}

type RunTime = Pick<RunningRecord, "dateTime" | "localDate">;

// datetime-local has no zone or seconds. Do not rewrite the source timestamp
// (or its saved calendar date) on an unrelated edit, including after travel.
export function runInputMinute(dateTime: string): string {
  const d = new Date(dateTime);
  if (!Number.isFinite(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function resolveRunTime(minute: string, existing?: RunTime | null) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(minute) || runInputMinute(minute) !== minute) {
    throw new Error("请填写有效的跑步日期和开始时间。");
  }
  if (existing && minute === runInputMinute(existing.dateTime)) {
    return { dateTime: existing.dateTime, localDate: runLocalDate(existing) };
  }
  return { dateTime: new Date(minute).toISOString(), localDate: minute.slice(0, 10) };
}

type RunIdentity = Pick<RunningRecord, "id" | "dateTime" | "distanceKm" | "durationSec">;

// A warning only, not a unique key. Compare at the precision visible on the form.
export function findLikelyDuplicate<T extends RunIdentity>(runs: readonly T[], next: RunIdentity): T | undefined {
  const minute = Math.floor(Date.parse(next.dateTime) / 60000);
  return runs.find(run =>
    run.id !== next.id &&
    Math.floor(Date.parse(run.dateTime) / 60000) === minute &&
    Math.round(run.distanceKm * 100) === Math.round(next.distanceKm * 100) &&
    Math.round(run.durationSec) === Math.round(next.durationSec)
  );
}

type WeeklyRun = Pick<RunningRecord, "dateTime" | "localDate" | "distanceKm">;

/** Monday–Sunday calendar window; stored localDate is authoritative for each record. */
export function buildWeekSummary(runs: readonly WeeklyRun[], todayDate: string) {
  const monday = new Date(`${todayDate}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday);
    date.setUTCDate(date.getUTCDate() + index);
    return { date: date.toISOString().slice(0, 10), distanceKm: 0 };
  });
  const byDate = new Map(days.map((day) => [day.date, day]));
  let distanceKm = 0;
  let longestDistanceKm = 0;
  let runCount = 0;
  for (const run of runs) {
    const day = byDate.get(runLocalDate(run));
    if (!day || !Number.isFinite(run.distanceKm) || run.distanceKm <= 0) continue;
    distanceKm += run.distanceKm;
    day.distanceKm += run.distanceKm;
    longestDistanceKm = Math.max(longestDistanceKm, run.distanceKm);
    runCount += 1;
  }
  return { days, distanceKm, longestDistanceKm, runCount };
}
