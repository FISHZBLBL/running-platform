import { describe, expect, it } from "vitest";
import { buildWeekSummary, calendarDateFromDateTime, findLikelyDuplicate, resolveRunTime, runInputMinute, runLocalDate, runLocalMonth } from "../shared/runDates";

describe("running record calendar dates", () => {
  it("restores the July 14 morning run from its UTC timestamp", () => {
    expect(calendarDateFromDateTime("2026-07-13T23:32:00.000Z")).toBe("2026-07-14");
  });

  it("restores the July 7 morning run from its UTC timestamp", () => {
    expect(calendarDateFromDateTime("2026-07-06T23:58:00.000Z")).toBe("2026-07-07");
  });

  it("keeps an evening run on the same calendar date", () => {
    expect(calendarDateFromDateTime("2026-07-16T14:07:00.000Z")).toBe("2026-07-16");
  });

  it("uses the explicitly saved local date before deriving a legacy fallback", () => {
    expect(runLocalDate({ dateTime: "2026-07-13T23:32:00.000Z", localDate: "2026-07-15" })).toBe("2026-07-15");
  });

  it("groups an early first-of-month run into the correct month", () => {
    expect(runLocalMonth({ dateTime: "2026-06-30T23:30:00.000Z" })).toBe("2026-07");
  });
});

describe("run edit and import safeguards", () => {
  const run = { id: "old", dateTime: "2026-06-30T23:31:52.637Z", localDate: "2026-07-01", distanceKm: 5, durationSec: 1638 };
  it("retains seconds, milliseconds and the recorded day when editing unrelated fields", () => {
    const previous = { ...run, localDate: "2026-06-30" };
    expect(resolveRunTime(runInputMinute(previous.dateTime), previous)).toEqual({ dateTime: run.dateTime, localDate: previous.localDate });
  });
  it("retains the Shanghai calendar day for a legacy record without localDate", () => {
    expect(resolveRunTime(runInputMinute(run.dateTime), {dateTime: run.dateTime}).localDate).toBe("2026-07-01");
  });
  it("updates the instant and display date for a deliberately changed input", () => {
    expect(resolveRunTime("2026-08-18T09:00", run)).toEqual({ dateTime: new Date("2026-08-18T09:00").toISOString(), localDate: "2026-08-18" });
  });
  it.each(["", "bad-date", "2026-02-30T20:00", "2026-12-31T24:00"])("rejects invalid time %s before upload", value => {
    expect(() => resolveRunTime(value)).toThrow("有效");
  });
  it("warns on an equivalent minute, distance and time, regardless of ISO offset", () => {
    expect(findLikelyDuplicate([run], { ...run, id: "another", dateTime: "2026-07-01T07:31:00+08:00" })).toBe(run);
  });
  it("does not warn for the same ID, another time, or different metrics", () => {
    expect(findLikelyDuplicate([run], run)).toBeUndefined();
    for (const patch of [{durationSec: 1640}, {distanceKm: 5.1}, {dateTime:"2026-06-30T23:32:00.000Z"}]) {
      expect(findLikelyDuplicate([run], { ...run, id: "other", ...patch })).toBeUndefined();
    }
  });
});

describe("dashboard week overview", () => {
  it("uses Monday through Sunday across the new year, grouping both runs on the same day", () => {
    const overview = buildWeekSummary([
      { dateTime: "2025-12-29T00:30:04Z", localDate: "2025-12-28", distanceKm: 99 },
      { dateTime: "2025-12-28T23:30:04Z", distanceKm: 4 },
      { dateTime: "2025-12-29T11:30:04Z", distanceKm: 6 },
      { dateTime: "2026-01-04T23:20:00Z", localDate: "2026-01-04", distanceKm: 8 }
    ], "2026-01-01");
    expect(overview.days.map(d => d.date)).toEqual(["2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"]);
    expect(overview.days.map(d => d.distanceKm)).toEqual([10, 0, 0, 0, 0, 0, 8]);
    expect(overview).toMatchObject({ distanceKm: 18, runCount: 3, longestDistanceKm: 8 });
  });

  it("distinguishes an empty week from invalid and previous-week distances", () => {
    const overview = buildWeekSummary([
      { dateTime: "2026-06-07T15:59:00.000Z", distanceKm: 4 },
      { dateTime: "2026-06-08T10:00:00.000Z", distanceKm: NaN },
      { dateTime: "2026-06-09T10:00:00.000Z", distanceKm: -8 }
    ], "2026-06-14");
    expect(overview.days[0].date).toBe("2026-06-08");
    expect(overview).toMatchObject({ distanceKm: 0, runCount: 0, longestDistanceKm: 0 });
  });
});
