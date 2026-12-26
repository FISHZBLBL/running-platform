import { describe, expect, it } from "vitest";
import { displayedTarget, predictionPresets } from "../src/predictionDistance";

describe("prediction distance browsing", () => {
  it.each(predictionPresets)("views %s km without inheriting the saved finish target", (d) => {
    expect(displayedTarget(d, 21.0975, "finish-date", 7200, "2030-01-01"))
      .toEqual({ distance: d, mode: "distance-date", finishSec: null, date: null });
  });
  it("does not inherit a custom race date, even for the same distance", () => {
    expect(displayedTarget(5, 5, "date-finish", 7200, "2030-01-01").date).toBeNull();
  });
  it("restores the correct date or duration only on returning to the saved target", () => {
    expect(displayedTarget(null, 17, "date-finish", 7200, "2030-01-01"))
      .toEqual({ distance: 17, mode: "date-finish", finishSec: null, date: "2030-01-01" });
    expect(displayedTarget(null, 21.0975, "finish-date", 7200, "2030-01-01"))
      .toEqual({ distance: 21.0975, mode: "finish-date", finishSec: 7200, date: null });
  });
});
