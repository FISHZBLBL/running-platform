import { describe, expect, it } from "vitest";
import { buildPrediction, buildPredictionBacktest } from "../shared/predictions";
import { buildSmartPrediction } from "../shared/smartPrediction";
import type { RunningRecord } from "../shared/types";

// Invented fixtures only. Dates and records do not come from an account.
const asOf = new Date("2026-06-12T06:00:00Z");
function race(id: string, day: number, km: number, seconds: number, extra: Partial<RunningRecord> = {}): RunningRecord {
  const dateTime = `2026-06-${String(day).padStart(2,"0")}T04:00:00Z`;
  return { id, dateTime, distanceKm:km,durationSec:seconds,avgPaceSecPerKm:seconds/km,
    shoeId:null, avgPowerW:0,avgCadenceSpm:0,avgHeartRateBpm:0,effortScore:null,effortSource:null,
    elevationGainM:null,performanceType:"race",weather:{temperatureC:null,humidityPct:null,aqi:null},
    notes:"",splits:[], screenshotKeys:[],createdAt:dateTime,updatedAt:dateTime,...extra };
}
const short = [race("one",1,5,1660),race("two",4,5,1610),race("three",8,5,1650)];
describe("prediction evidence and time boundaries (synthetic)",()=>{
  it("counts one physical race once even when 5.5 km also supplies an equivalent 5 km PB",()=>{
    expect(buildSmartPrediction([race("one",1,5.5,1850)],5,{referenceDate:asOf})?.performanceSampleCount).toBe(1);
  });
  it("a nonstandard 7 km marked time trial is eligible and is not labelled a race or PB",()=>{
    const rows=[...short,race("tt",10,7,2310,{performanceType:"time-trial"})];
    const actual=buildPredictionBacktest(rows,[],{referenceDate:asOf}).entries.find(e=>e.runId==="tt");
    expect(actual).toMatchObject({benchmarkType:"time-trial",distanceKm:7,actualFinishSec:2310,inputRunCount:3});
  });
  it("only runs actually available at the specified instant may contribute",()=>{
    const noChange=[race("future",12,21.0975,7200,{dateTime:"2026-06-12T06:01:00Z"}),
      race("bad-date",1,10,500,{dateTime:"broken"}),race("bad-distance",5,NaN,500),
      race("bad-time",5,10,NaN,{avgPaceSecPerKm:NaN})];
    const result=buildPrediction(short,[],21.0975,{referenceDate:asOf});
    expect(buildPrediction([...short,...noChange],[],21.0975,{referenceDate:asOf})).toEqual(result);
    expect(result.heartRateTrend).toBeNull();
    expect(buildPrediction([...noChange,...short.slice(0,2)],[],21.0975,{referenceDate:asOf}).status).toBe("insufficient-data");
  });
  it("does not present a target date preceding known training as a prospective prediction",()=>{
    expect(buildPrediction(short,[],5,{referenceDate:asOf,targetDate:"2026-06-04"}).predictedFinishSecAtTargetDate).toBeNull();
  });
  it("short-only evidence cannot imply medium/high half-marathon support even with many calibration points",()=>{
    const rows=Array.from({length:11},(_,i)=>race(String(i),i+1,5,1600+i*3));
    const v=buildPrediction(rows,[],21.0975,{referenceDate:asOf}).smartPrediction!;
    expect(v.confidence).toBe("low");
    expect(v.rangeSec.conservative-v.rangeSec.optimistic).toBeGreaterThan(v.predictedFinishSec*0.23);
    expect(buildSmartPrediction(rows,5,{referenceDate:asOf})?.confidenceScore).toBeGreaterThan(v.confidenceScore);
  });
  it("keeps weather data descriptive, without giving a runner an unvalidated race-day bonus",()=>{
    const environment=short.map((r,i)=>({...r,weather:i===1?{temperatureC:35,humidityPct:96,aqi:160}:r.weather}));
    const before=buildSmartPrediction(short,5,{referenceDate:asOf})!;
    const after=buildSmartPrediction(environment,5,{referenceDate:asOf})!;
    expect(after.predictedFinishSec).toBe(before.predictedFinishSec);
    expect(after.rangeSec).toEqual(before.rangeSec);
    expect(after.factors.find(f=>f.key==="weather")?.detail).toContain("AQI");
    expect(after.factors.find(f=>f.key==="weather")?.impactPercent).toBe(0);
  });
  it("excludes simultaneous and later outcomes from the benchmark's training and calibration",()=>{
    const pair=[race("first",10,7,2260,{performanceType:"time-trial"}),race("second",10,10,3650)];
    const rows=[...short,...pair,race("after",11,5,1575)];
    const records=buildPredictionBacktest(rows,[],{referenceDate:asOf}).entries;
    const reversed=buildPredictionBacktest([...short,...pair.slice().reverse(),rows.at(-1)!],[],{referenceDate:asOf}).entries;
    for(const id of ["first","second"]){
      const e=records.find(e=>e.runId===id)!;
      expect(e.inputRunCount).toBe(3);
      expect(e).toEqual(reversed.find(x=>x.runId===id));
    }
  });
});
