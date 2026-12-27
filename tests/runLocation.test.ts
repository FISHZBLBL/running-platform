import { describe, expect, it } from "vitest";
import { extractRunLocationEvidence, applyRunLocationEvidence, runLocationLabel } from "../shared/runLocation";
import { extractRunDraftFromText } from "../src/ocr";
import { buildImportBatch } from "../src/ocrBatch";
import { validateRunPayload } from "../shared/validation";

const referenceDate = new Date(2026, 6, 15);
const overview = "7月15日 07:38-08:01 体能训练时间 0:22:32 距离 3.13公里 平均心率 159次/分 平均步频 166步/分";
const base = { id:"sample-location", dateTime:"2026-07-15T07:38", distanceKm:3.13, durationSec:1352, avgPowerW:0, avgCadenceSpm:166, avgHeartRateBpm:159 };

describe("run location classification", () => {
  it.each([["室内跑步", "indoor"], ["室 内 跑 步", "indoor"], ["室內跑步", "indoor"], ["Indoor Run", "indoor"], ["户外跑步", "outdoor"], ["戶外跑步", "outdoor"], ["室外跑步", "outdoor"], ["Outdoor Running", "outdoor"]])("extracts explicit workout label %s", (title, location) => {
    expect(extractRunDraftFromText(title + "\n" + overview, referenceDate).runLocation).toBe(location);
  });
  it("does not infer from weather, location, sensor data or split headings", () => {
    expect(extractRunDraftFromText(overview + " 气温 5°C 湿度 50% 北京市 单段", referenceDate).runLocation).toBeUndefined();
    expect(extractRunLocationEvidence("室内温度 24°C 室外空气质量 50")).toEqual([]);
  });
  it("recognizes consistent explicit type across independently parsed screenshots", () => {
    const batch = buildImportBatch([{name:"overview", text:"室内跑步 " + overview},{name:"type only",text:"Indoor Run"}], undefined, referenceDate);
    expect(batch.patch.runLocation).toBe("indoor");
    expect(batch.conflicts).toEqual([]);
  });
  it("exposes conflicting labels for user selection without guessing", () => {
    const batch = buildImportBatch([{name:"first",text:"室内跑步 " + overview},{name:"second",text:"户外跑步"}], undefined, referenceDate);
    expect(batch.patch.runLocation).toBe("");
    expect(batch.blocked).toBe(false);
    expect(batch.conflicts.find(i=>i.path==="runLocation")?.choices).toEqual([
      { value:"indoor", source:"first" }, { value:"outdoor", source:"second" }
    ]);
    expect(extractRunDraftFromText("室内跑步 户外跑步").runLocation).toBeUndefined();
  });
  it("preserves manual classifications and explicit unknown, but accepts OCR for a fresh draft", () => {
    expect(applyRunLocationEvidence("indoor","outdoor",true)).toBe("indoor");
    expect(applyRunLocationEvidence("","outdoor",true)).toBe("");
    expect(applyRunLocationEvidence("","outdoor",false)).toBe("outdoor");
    expect(applyRunLocationEvidence("","",false)).toBe("");
    expect(runLocationLabel("indoor")).toBe("室内跑步");
    expect(runLocationLabel(undefined)).toBe("未分类");
  });
  it("saves both types, preserves absent old-client field and allows explicit clear", () => {
    const legacy = validateRunPayload(base);
    expect(legacy).not.toHaveProperty("runLocation");
    const indoor = validateRunPayload({...base,runLocation:"indoor"}, legacy);
    expect(indoor.runLocation).toBe("indoor");
    expect(validateRunPayload(base, indoor).runLocation).toBe("indoor");
    const outdoor = validateRunPayload({...base,runLocation:"outdoor"}, indoor);
    expect(JSON.parse(JSON.stringify(outdoor)).runLocation).toBe("outdoor");
    expect(validateRunPayload({...base,runLocation:null}, outdoor).runLocation).toBeNull();
    expect(()=>validateRunPayload({...base,runLocation:"invalid"})).toThrow("runLocation");
  });
});
