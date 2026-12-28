import { extractRunLocationEvidence } from "../shared/runLocation";
import { extractIndexedSplitEvidence, extractRunDraftFromText, getRunOcrWarnings, type RunOcrPatch, type SplitDraft } from "./ocr";

/** OCR text is kept with its image and pass. Never concatenate arbitrary images. */
export type ImportPage = {
  name: string;
  text: string;
  splitText?: string;
  overviewText?: string;
  error?: string;
};

export type ImportConflict = {
  path: string;
  label: string;
  choices: Array<{ value: string; source: string }>;
};

export type ImportBatch = {
  patch: RunOcrPatch;
  splits: SplitDraft[];
  conflicts: ImportConflict[];
  notes: string[];
  kinds: string[];
  /** Splits were recognized but cannot safely be assigned a distance. */
  needsDistance: boolean;
  /** Images show inconsistent workout identifiers; do not apply any OCR data. */
  blocked: boolean;
};

const overviewMarker = /体能训练(?:详细信息|时间)|训练时间|总用时|动态[干千]卡|总[干千]卡|平均\s*(?:配速|心率|步频|功率)|(?:距离|距高)\s*[:：]?\s*\d+(?:\.\d+)?\s*(?:km|公里)|累计爬升|总爬升高度/i;
const splitMarker = /单段|分段(?:配速|数据|时间)|\b(?:splits|laps)\b/i;
const weatherMarker = /(?:气\s*温|氣\s*溫|温\s*度|溫\s*度|湿\s*度|濕\s*度|空气\s*质量|空氣\s*品質|A\s*Q\s*I|℃|°\s*[CF]|temperature|humidity|(?:环境|天气|氣象|气象)[\s\S]{0,80}(?:°|\d{1,3}\s*%))/i;

function splitHeading(text: string): number {
  return text.search(splitMarker);
}

/** A bare word like 心率 or a number followed by 公里 is not an overview. */
export function classifyPage(text: string): { overview: boolean; splits: boolean; weather: boolean } {
  const body = text.normalize("NFKC");
  const boundary = splitHeading(body);
  const overviewArea = boundary >= 0 ? body.slice(0, boundary) : body;
  const overview = overviewMarker.test(overviewArea);
  const splitColumns = ["时间", "配速", "心率", "功率", "步频"].filter((label) =>
    new RegExp(`(?:^|[^均])${label}`, "m").test(body)
  );
  const explicitRows = [...body.matchAll(/^\s*[>›〉❯]?\s*\d{1,3}\s+(?:\d|['′"”])/gm)].length;
  const splits = boundary >= 0 || (!overview && ((explicitRows > 0 && splitColumns.length >= 2) || (explicitRows >= 2 && /次\s*\/?\s*分|步\s*\/?\s*分|spm|bpm/i.test(body))));
  return { overview, splits, weather: weatherMarker.test(body) };
}

type Observations = Map<string, Map<string, Set<string>>>;

const overviewLabels: Record<keyof RunOcrPatch, string> = {
  dateTime: "日期时间",
  runLocation: "跑步类型",
  distanceKm: "距离",
  duration: "总用时",
  avgPace: "平均配速",
  avgPowerW: "平均功率",
  avgCadenceSpm: "平均步频",
  avgHeartRateBpm: "平均心率",
  elevationGainM: "爬升高度",
  effortScore: "耗能评分",
  activeCaloriesKcal: "动态千卡",
  totalCaloriesKcal: "总千卡",
  temperatureC: "气温",
  humidityPct: "湿度",
  aqi: "AQI"
};

const weatherKeys = new Set<keyof RunOcrPatch>(["temperatureC", "humidityPct", "aqi"]);
const supplementKeys = new Set<keyof RunOcrPatch>(["avgPace", "avgPowerW", "avgCadenceSpm", "avgHeartRateBpm", "effortScore", "activeCaloriesKcal", "totalCaloriesKcal"]);

const splitLabels: Record<string, string> = {
  pace: "配速",
  heartRateBpm: "心率",
  powerW: "功率",
  cadenceSpm: "步频",
  duration: "时间"
};

function clockSeconds(value: string): number | null {
  const parts = value.split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const numbers = parts.map(Number);
  if (numbers[numbers.length - 1] >= 60 || (numbers.length === 3 && numbers[1] >= 60)) return null;
  const seconds = numbers.reduce((sum, number) => sum * 60 + number, 0);
  return seconds > 0 ? seconds : null;
}

function canonicalClock(seconds: number, overviewDuration = false, tail = false): string {
  const minute = Math.floor(seconds / 60);
  const second = String(seconds % 60).padStart(2, "0");
  if (overviewDuration && minute >= 60) {
    return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}:${second}`;
  }
  if (overviewDuration) return `0:${String(minute).padStart(2, "0")}:${second}`;
  return `${tail ? String(minute).padStart(2, "0") : minute}:${second}`;
}

function numberRange(value: string, min: number, max: number): string | null {
  if (value.trim() === "" || !/^[+-]?\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? String(n) : null;
}

function normalizeField(path: string, value: string): string | null {
  const key = path.includes(":") ? path.split(":")[1] : path;
  if (key === "dateTime") return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? value : null;
  if (key === "duration" || key === "avgPace" || key === "pace") {
    const seconds = clockSeconds(value);
    if (seconds === null) return null;
    return canonicalClock(seconds, path === "duration", path.includes(":") && key === "duration");
  }
  switch (key) {
    case "distanceKm": return numberRange(value, 0.01, 1000);
    case "runLocation": return value === "indoor" || value === "outdoor" ? value : null;
    case "avgHeartRateBpm":
    case "heartRateBpm": return numberRange(value, 30, 250);
    case "avgCadenceSpm":
    case "cadenceSpm": return numberRange(value, 30, 300);
    case "avgPowerW":
    case "powerW": return numberRange(value, 0, 2000);
    case "elevationGainM": return numberRange(value, 0, 30000);
    case "effortScore": return numberRange(value, 1, 10);
    case "activeCaloriesKcal":
    case "totalCaloriesKcal": return numberRange(value, 0, 20000);
    case "temperatureC": return numberRange(value, -80, 65);
    case "humidityPct": return numberRange(value, 0, 100);
    case "aqi": return numberRange(value, 0, 1000);
    default: return null;
  }
}

function record(observations: Observations, path: string, value: unknown, source: string) {
  if (typeof value !== "string" || !value.trim()) return;
  const normalized = normalizeField(path, value);
  if (normalized === null) return;
  let values = observations.get(path);
  if (!values) observations.set(path, values = new Map());
  let sources = values.get(normalized);
  if (!sources) values.set(normalized, sources = new Set());
  sources.add(source);
}

function resolve(observations: Observations, path: string, label: string, conflicts: ImportConflict[]): string | undefined {
  const values = observations.get(path);
  if (!values?.size) return undefined;
  const entries = [...values.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (entries.length > 1) {
    conflicts.push({
      path, label,
      choices: entries.map(([value, sources]) => ({value, source: [...sources].sort().join("、")}))
    });
    return "";
  }
  return entries[0][0];
}

function blankSplit(): SplitDraft {
  return {distanceKm:"1", pace:"", heartRateBpm:"", powerW:"", cadenceSpm:""};
}

function plausibleTail(duration: string, fraction: number, pace: string | undefined, totalDuration: string | undefined, fullPaces: string[]): boolean {
  const seconds = clockSeconds(duration);
  if (!seconds) return false;
  const total = totalDuration && clockSeconds(totalDuration);
  const paces = fullPaces.map(clockSeconds);
  const hasFullPaces = paces.length > 0 && paces.every((p): p is number => p !== null);
  const fullSum = hasFullPaces ? paces.reduce((s, p) => s + p, 0) : null;
  if (fraction < 0.005) {
    // A distance rounded to whole km may have a few seconds of real remainder.
    // Keep such a tail only when the explicit overview time corroborates it.
    if (!total || fullSum === null || seconds > 12) return false;
    return Math.abs(total - fullSum - seconds) <= 3;
  }
  // Apple Watch rounds displayed distance to 0.01 km (±0.005 km), which is
  // significant for very short tails like 0.02 km (0.015–0.025 km).
  const minFraction = Math.max(0.001, fraction - 0.005);
  const maxFraction = fraction + 0.005;
  if (seconds / maxFraction > 1800 || seconds / minFraction < 90) return false;
  if (total && fullSum !== null) {
    const remainder = total - fullSum;
    if (remainder > 0 && Math.abs(remainder - seconds) <= 5) return true;
  }
  const paceSeconds = pace && clockSeconds(pace);
  if (!paceSeconds) return true;
  const minExpected = paceSeconds * minFraction;
  const maxExpected = paceSeconds * maxFraction;
  const tolerance = Math.max(3, paceSeconds * fraction * 0.18);
  return seconds >= minExpected - tolerance && seconds <= maxExpected + tolerance;
}

export function buildImportBatch(pages: ImportPage[], distanceHint?: string, referenceDate = new Date()): ImportBatch {
  const observations: Observations = new Map();
  const clippedObservations: Observations = new Map();
  const splitIndexes = new Set<number>();
  const conflicts: ImportConflict[] = [];
  const notes: string[] = [];
  const kinds: string[] = [];
  let unsupportedSplitUnit = false;
  let skippedClipped = false;

  pages.forEach((page, index) => {
    const name = page.name || `第 ${index+1} 张`;
    const source = pages.filter((p) => p.name === page.name).length > 1
      ? `${name}（第 ${index+1} 张）` : name;
    const flags = classifyPage(page.text);
    const splitFlags = page.splitText ? classifyPage(page.splitText) : {splits:false};
    const locationEvidence = [
      ...extractRunLocationEvidence(page.text),
      ...(flags.overview && page.overviewText ? extractRunLocationEvidence(page.overviewText) : [])
    ];
    for (const location of locationEvidence) record(observations, "runLocation", location, source);
    const classification = [locationEvidence.length && !flags.overview && !flags.splits ? "跑步类型" : "", flags.overview ? "总览" : "", flags.splits || splitFlags.splits ? "单段" : "", flags.weather ? "天气" : ""].filter(Boolean);
    kinds.push(classification.join(" / ") || (page.error ? "识别失败" : "未知"));
    if (page.error) notes.push(`${source}：${page.error}。已保留其他截图的识别结果。`);

    // Overview parser has legacy permissive fallbacks for missing units.
    // Never invoke those fallbacks against another image or a split-only page.
    const heading = splitHeading(page.text.normalize("NFKC"));
    const overviewText = flags.overview && heading >= 0 ? page.text.normalize("NFKC").slice(0, heading) : page.text;
    if (flags.overview || flags.weather) {
      const patch = extractRunDraftFromText(overviewText, referenceDate);
      for (const key of Object.keys(overviewLabels) as Array<keyof RunOcrPatch>) {
        if (flags.overview && key !== "runLocation" && !weatherKeys.has(key)) record(observations, key, patch[key], source);
      }
      if (flags.weather) {
        // A tall scroll screenshot can place the weather below the split table.
        // Its weather is independent from that table and the overview metrics.
        const normalized = page.text.normalize("NFKC");
        const splitRegions = heading >= 0
          ? [normalized.slice(0, heading), normalized.slice(heading)].filter((text) => weatherMarker.test(text))
          : [];
        const regions = splitRegions.length > 0 ? splitRegions : [normalized];
        for (const region of regions) {
          const weather = extractRunDraftFromText(region, referenceDate);
          for (const key of weatherKeys) record(observations, key, weather[key], source);
        }
      }
      if (flags.overview && page.overviewText) {
        const supplement = extractRunDraftFromText(page.overviewText, referenceDate);
        for (const key of supplementKeys) {
          record(observations, key, supplement[key], source + "（局部识别）");
        }
      }
    }

    const passes: Array<[string, string]> = [];
    if (flags.splits) passes.push([page.text, source]);
    if (page.splitText && (flags.splits || splitFlags.splits)) passes.push([page.splitText, source + "（增强识别）"]);
    for (const [text, splitSource] of passes) {
      const normalized = text.normalize("NFKC");
      const heading = splitHeading(normalized);
      const splitText = heading >= 0 ? normalized.slice(heading) : normalized;
      const unit = splitText.match(/单段\s*(?:[X×]\s*)?(\d+(?:\.\d+)?)\s*(?:公里|km)/i);
      if (unit && Math.abs(Number(unit[1]) - 1) > 0.001) {
        unsupportedSplitUnit = true;
        continue;
      }
      const recognized = extractIndexedSplitEvidence(splitText);
      if (!recognized.length && passes.length === 1 && !flags.overview) notes.push(`${source}：未可靠识别分段数值，请核对截图。`);
      for (const evidence of recognized) {
        if (!Number.isInteger(evidence.index) || evidence.index < 1 || evidence.index > 1000) continue;
        const fields = Object.keys(splitLabels) as Array<keyof SplitDraft>;
        for (const field of fields) {
          const path = `${evidence.index}:${field}`;
          if (evidence.clippedFields?.[field]) {
            record(clippedObservations, path, evidence.patch[field], splitSource);
            continue;
          }
          record(observations, path, evidence.patch[field], splitSource);
          if (observations.has(path)) splitIndexes.add(evidence.index);
        }
      }
    }
    if (!classification.length && !page.error) notes.push(`${source}：未确认截图类型，未自动填写。`);
  });

  // Identity clashes mean the batch might contain two different workouts.
  // Unlike ordinary digit conflicts, these cannot safely be resolved by merging either one.
  const identityClashes = (["dateTime", "distanceKm"] as const).filter((key) => (observations.get(key)?.size ?? 0) > 1);
  if (identityClashes.length) {
    for (const key of identityClashes) resolve(observations, key, overviewLabels[key], conflicts);
    notes.push("总览截图的日期或距离不一致，可能属于不同跑步记录。本次未合并，请只选择同一次跑步的截图重新识别。");
    return {patch:{}, splits:[], conflicts, notes, kinds, needsDistance:false, blocked:true};
  }

  const patch: RunOcrPatch = {};
  for (const key of Object.keys(overviewLabels) as Array<keyof RunOcrPatch>) {
    const value = resolve(observations, key, overviewLabels[key], conflicts);
    if (value !== undefined) patch[key] = value;
  }
  if (pages.some((page) => classifyPage(page.text).overview)) {
    const primaryFields: Array<keyof RunOcrPatch> = ["dateTime", "distanceKm", "duration", "avgPace", "avgHeartRateBpm", "avgCadenceSpm"];
    const missing = primaryFields.filter((key) => !patch[key]).map((key) => overviewLabels[key]);
    if (missing.length) notes.push(`总览待核对：${missing.join("、")}。`);
    notes.push(...getRunOcrWarnings(patch).filter((warning) => warning.includes("不一致")));
  }

  const distance = Number(patch.distanceKm ?? distanceHint ?? "");
  const needsDistance = splitIndexes.size > 0 && (!Number.isFinite(distance) || distance <= 0 || distance > 1000);
  const splits: SplitDraft[] = [];
  if (unsupportedSplitUnit) notes.push("检测到非 1 公里的分段单位，请人工填写分段，未自动合并。");
  if (needsDistance) notes.push("已识别单段截图，但缺少总距离，请先填写总距离后重新合并。");

  if (splitIndexes.size && !needsDistance && !unsupportedSplitUnit) {
    const fullCount = Math.floor(distance + 1e-8);
    const fraction = Math.max(0, distance - fullCount);
    for (let i = 1; i <= fullCount; i++) {
      const split = blankSplit();
      const durationPath = `${i}:duration`;
      const duration = resolve(observations, durationPath, `第 ${i} 段时长`, conflicts);
      if (duration !== undefined) split.duration = duration;
      else if (clippedObservations.has(durationPath)) skippedClipped = true;
      for (const field of ["pace","heartRateBpm","powerW","cadenceSpm"] as const) {
        const path = `${i}:${field}`;
        const value = resolve(observations, path, `第 ${i} 段${splitLabels[field]}`, conflicts);
        if (value !== undefined) split[field] = value;
        else if (clippedObservations.has(path)) skippedClipped = true;
      }
      splits.push(split);
    }
    if (skippedClipped) notes.push("部分截图边缘裁切导致列值不可靠，已跳过未自动填写，请补充完整截图或手动核对。");
    const absent = splits.flatMap((split, i) => !split.pace || !split.heartRateBpm || !split.cadenceSpm ? [i+1] : []);
    if (absent.length) notes.push(`第 ${absent.join("、")} 段有配速、心率或步频待补充，请核对。`);

    // The tail segment represents a partial (< 1 km) remainder: keep readable
    // duration and optional pace/HR/power/cadence, but never fabricate distanceKm.
    const tailIndex = fullCount + 1;
    const tailPath = `${tailIndex}:duration`;
    const durations = observations.get(tailPath);
    const paceCandidates = observations.get(`${tailIndex}:pace`);
    const pace = paceCandidates?.size === 1 ? [...paceCandidates.keys()][0] : undefined;
    let tailAdded = false;
    if (durations) {
      const plausible = new Map([...durations].filter(([value]) => plausibleTail(value, fraction, pace, patch.duration, splits.map((s) => s.pace))));
      if (plausible.size) {
        // A plausible candidate must not silently win over a conflicting OCR digit.
        const duration = resolve(observations, tailPath, "尾段时间", conflicts);
        const tailPace = resolve(observations, `${tailIndex}:pace`, "尾段配速", conflicts);
        const tailHr = resolve(observations, `${tailIndex}:heartRateBpm`, "尾段心率", conflicts);
        const tailPower = resolve(observations, `${tailIndex}:powerW`, "尾段功率", conflicts);
        const tailCadence = resolve(observations, `${tailIndex}:cadenceSpm`, "尾段步频", conflicts);
        splits.push({
          ...blankSplit(),
          kind: "tail",
          distanceKm: "",
          duration: duration ?? "",
          pace: tailPace ?? "",
          heartRateBpm: tailHr ?? "",
          powerW: tailPower ?? "",
          cadenceSpm: tailCadence ?? ""
        });
        tailAdded = true;
        const tailDetails = [
          tailPace ? `配速 ${tailPace}` : "",
          tailHr ? `心率 ${tailHr}` : "",
          tailPower ? `功率 ${tailPower}` : "",
          tailCadence ? `步频 ${tailCadence}` : ""
        ].filter(Boolean);
        notes.push(`尾段${duration ? " " + duration : "时间待确认"}（不足 1 公里，未估算距离${tailDetails.length ? "；已保留" + tailDetails.join("、") : ""}）。`);
      } else {
        notes.push("尾段时间与总距离不符，未自动填写，请核对。");
      }
    }
    if (fraction >= 0.005 && !tailAdded) notes.push("有剩余不足 1 公里的距离，尾段时间待人工确认。");
    const dropped = [...splitIndexes].sort((a,b)=>a-b).filter((idx) => idx > fullCount && !(tailAdded && idx === tailIndex));
    if (dropped.length) notes.push(`第 ${dropped.join("、")} 段超出已确认的公里段或无法确认尾段时间，未写入。`);
  }

  if (conflicts.length) notes.push("存在识别值不一致的字段，请选择或手动填写正确内容。");
  return {patch, splits, conflicts, notes:[...new Set(notes)], kinds, needsDistance, blocked:false};
}
