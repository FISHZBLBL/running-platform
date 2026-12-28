import { extractRunLocationEvidence } from "../shared/runLocation";

export type SplitDraft = {
  kind?: "tail";
  duration?: string;
  distanceKm: string;
  pace: string;
  heartRateBpm: string;
  powerW: string;
  cadenceSpm: string;
};

export type SplitMetricField = "pace" | "heartRateBpm" | "powerW" | "cadenceSpm";

export type SplitOcrAmbiguity = {
  index: number;
  field: SplitMetricField;
  candidates: string[];
};

export type SplitOcrResult = {
  splits: SplitDraft[];
  detectedCount: number;
  fullSplitCount: number;
  droppedIndexes: number[];
  incompleteIndexes: number[];
  missingIndexes: number[];
  ambiguousFields: SplitOcrAmbiguity[];
  powerOptional?: boolean;
  tailIndex?: number;
  tailDuration?: string;
};

export type RunOcrPatch = Partial<{
  dateTime: string;
  runLocation: string;
  distanceKm: string;
  duration: string;
  avgPace: string;
  avgPowerW: string;
  avgCadenceSpm: string;
  avgHeartRateBpm: string;
  elevationGainM: string;
  effortScore: string;
  activeCaloriesKcal: string;
  totalCaloriesKcal: string;
  temperatureC: string;
  humidityPct: string;
  aqi: string;
}>;

const emptySplit: SplitDraft = {
  distanceKm: "1",
  pace: "",
  heartRateBpm: "",
  powerW: "",
  cadenceSpm: ""
};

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
  return text.slice(start, stop ?? start + 160);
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
    /(\d{1,2})\s*['′’‘＇´:：.]\s*(\d{2})\s*(?:['"″”]|''|’’|…|\d|\s){0,5}(?:[\/／]?\s*(?:km|KM|公里))/, 
    /(\d{1,2})\s+(\d{2})\s*(?:"|″|”|''|’’)?\s*(?:[\/／]\s*(?:km|KM|公里))/, 
    /(\d{1,2})\s*['′’‘＇´:：.]\s*(\d{2})\s*(?:['"″”]|''|’’)?/,
    /(?:^|\D)(\d{1,2})(\d{2})\s*(?:"|″|”|''|’’)(?=\s|\/|公里|km|KM|$)/
  ];
  for (const pattern of pacePatterns) {
    const match = section.match(pattern);
    if (!match) continue;
    const value = formatPaceCandidate(match[1], match[2]);
    if (value) return value;
  }

  const labeledSection = sectionAfterLabel(text, /(?:平均配速|配速)/, ["平均心率", "平均步频", "平均功率", "环境"]);
  if (labeledSection && labeledSection !== section) {
    const value = extractPaceValue(labeledSection, labeledSection);
    if (value) return value;
  }

  const unitMatch = text.match(/(\d{1,2})\s*['′’‘＇´:：]\s*(\d{2})\s*(?:['"″”]|''|’’|…|\d|\s){0,5}(?:[\/／]?\s*(?:km|KM|公里))/);
  return unitMatch ? formatPaceCandidate(unitMatch[1], unitMatch[2]) : null;
}

function extractCadenceValue(text: string, section: string): string | null {
  const unitMatch = text.match(/(\d{2,3})\s*(?:步\s*[\/／]\s*(?:分|分钟|分鐘)|步\s*(?:分|分钟|分鐘)|spm|SPM|%\s*[\/／]\s*[%9])/);
  if (unitMatch) {
    const value = Number(unitMatch[1]);
    if (value >= 120 && value <= 230) return String(value);
  }
  return metricInRange(section, 120, 230);
}

function extractEffortScore(text: string): string | null {
  const normalized = text.normalize("NFKC");
  const label = /(?:耗\s*能(\s*评\s*分)?|努力程度)/;
  const match = label.exec(normalized);
  if (!match || match.index === undefined) return null;
  const isExplicitScoreLabel = Boolean(match[1]);
  const stopLabels = ["摘要", "Fitness+", "体能训练", "共享", "单段", "动态千卡", "总千卡", "千卡", "干卡"];
  const start = match.index + match[0].length;
  const stop = stopLabels
    .map((item) => normalized.indexOf(item, start))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  const rawSection = normalized.slice(start, stop ?? start + 160);
  // Strip numbers tied to workout/calorie/date units so 513/575 kcal or dates never masquerade as effort 1-10.
  const cleaned = rawSection.replace(/\d+(?:\.\d+)?\s*(?:千卡|干卡|kcal|公里|km|%|次|步|瓦|[Ww]\b|米|月|日)/gi, " ");
  const tokens = [...cleaned.matchAll(/(?:^|[^\d.:])(10|[1-9])(?=$|[^\d.:])/g)].map((item) => item[1]);

  // Apple Watch 的中文等级名称可以在数字被误识别时提供校验，但不能覆盖同档位内的合法分值（例如困难=8）。
  if (rawSection.includes("竭尽全力")) return tokens.find((token) => token === "9" || token === "10") ?? "9";
  if (rawSection.includes("非常困难") || rawSection.includes("很吃力") || rawSection.includes("困难")) {
    return tokens.find((token) => token === "7" || token === "8") ?? "7";
  }
  if (rawSection.includes("适中")) return tokens.find((token) => token === "4" || token === "5" || token === "6") ?? "6";
  if (rawSection.includes("轻松")) return tokens.find((token) => token === "1" || token === "2" || token === "3") ?? null;

  if (isExplicitScoreLabel) return tokens[0] ?? null;
  return tokens.length === 1 ? tokens[0] : null;
}

function normalizeSplitText(text: string): string {
  return text
    .split(/\r?\n/)
    .map(normalizeOcrLine)
    .filter(Boolean)
    .join("\n")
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

    const power = /瓦|W|w|FR|HR|R\b|K\b/.test(line) ? numberInLine(line, 50, 600) : null;
    if (power && pendingHeartRate && !pendingPower) {
      pendingPower = power;
      continue;
    }

    const cadence = /步|spm|SPM|%\s*\/\s*(?:9|%)/.test(line) ? numberInLine(line, 120, 230) : null;
    if (cadence && pendingHeartRate) {
      splits.push({
        ...emptySplit,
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
  const next = { ...current };
  if (patch.kind) next.kind = patch.kind;
  if (patch.duration) next.duration = patch.duration;
  if (patch.distanceKm) next.distanceKm = patch.distanceKm;
  if (patch.pace) next.pace = patch.pace;
  if (patch.heartRateBpm) next.heartRateBpm = patch.heartRateBpm;
  if (patch.powerW) next.powerW = patch.powerW;
  if (patch.cadenceSpm) next.cadenceSpm = patch.cadenceSpm;
  map.set(index, next);
}

function powerAfterHeartRate(chunk: string, hasPowerColumn = true): string | null {
  const explicitPower = chunk.match(/\b(\d{2,3})\s*(?:瓦|[Ww]\b)/);
  if (explicitPower) return metricInRange(explicitPower[1], 50, 600);
  if (!hasPowerColumn) return null;
  const heartRate = chunk.match(/\d{2,3}\s*次\s*\/?\s*分/);
  if (!heartRate || heartRate.index === undefined) return null;
  const afterHeartRate = chunk.slice(heartRate.index + heartRate[0].length);
  const cadence = afterHeartRate.match(/\d{2,3}\s*(?:步|spm|SPM|%\s*\/)/);
  const powerSection = cadence?.index === undefined ? afterHeartRate : afterHeartRate.slice(0, cadence.index);
  return numberInLine(powerSection, 50, 600);
}

function cadenceFromSplitChunk(chunk: string): string | null {
  const match = chunk.match(/(\d{2,3})\s*(?:步\s*[\/／]\s*(?:分|分钟|分鐘)|步\s*(?:分|分钟|分鐘)|spm|SPM|%\s*[\/／]\s*[%9])/);
  if (!match) return null;
  const value = Number(match[1]);
  return value >= 120 && value <= 230 ? String(value) : null;
}

type SplitCandidate = {
  count: number;
  firstSeen: number;
};

type SplitCandidateMap = Map<number, Map<SplitMetricField, Map<string, SplitCandidate>>>;

type SplitRowExtraction = {
  splits: Map<number, SplitDraft>;
  ambiguousFields: SplitOcrAmbiguity[];
};

// Apple Watch 的横向翻页箭头可能压在第 4、5 行左侧。OCR 常把它输出为 >、›、〉等前缀，
// 因此这里只容忍明确的箭头字符，不放宽为任意噪声，避免把状态栏数字误当成段号。
const splitRowPattern = /(?:^|\n)\s*(?:[>›❯»〉❭❱|｜]\s*){0,3}(\d{1,2})(?=\s+"?\s*(?:\d{1,2}:\d{2}|\d{1,2}\s*['′’‘＇´]\s*\d{2}|\d{2,3}\s*次))/g;

function splitRowStarts(normalized: string): Array<{ index: number; start: number }> {
  return [...normalized.matchAll(new RegExp(splitRowPattern.source, splitRowPattern.flags))].map((match) => ({
    index: Number(match[1]),
    start: match.index ?? 0
  }));
}

function splitColumnHeaders(normalized: string): Array<{ start: number; text: string }> {
  const sectionStarts = [0, ...[...normalized.matchAll(/\n单段/g)].map((match) => (match.index ?? 0) + 1)];
  return sectionStarts.map((start, index) => {
    const section = normalized.slice(start, sectionStarts[index + 1] ?? normalized.length);
    const firstRow = splitRowStarts(section)[0];
    const header = section.slice(0, firstRow?.start ?? section.length);
    return { start, text: header.split("\n").filter((line) => /配速|时间|心率|功率|步频/.test(line)).join(" ") };
  });
}

function addSplitCandidate(
  candidates: SplitCandidateMap,
  index: number,
  field: SplitMetricField,
  value: string | null | undefined,
  order: number
) {
  if (!value) return;
  const fields = candidates.get(index) ?? new Map<SplitMetricField, Map<string, SplitCandidate>>();
  const values = fields.get(field) ?? new Map<string, SplitCandidate>();
  const current = values.get(value);
  values.set(value, current ? { ...current, count: current.count + 1 } : { count: 1, firstSeen: order });
  fields.set(field, values);
  candidates.set(index, fields);
}

function rankSplitCandidateValues(values: Map<string, SplitCandidate>): Array<[string, SplitCandidate]> {
  return [...values.entries()].sort((left, right) => {
    const countDifference = right[1].count - left[1].count;
    return countDifference || left[1].firstSeen - right[1].firstSeen;
  });
}

function resolveHeartRateSequence(candidates: SplitCandidateMap): Map<number, string> {
  const rows = [...candidates.entries()]
    .map(([index, fields]) => {
      const ranked = rankSplitCandidateValues(fields.get("heartRateBpm") ?? new Map());
      if (ranked.length === 0) return null;
      const highestCount = ranked[0][1].count;
      return {
        index,
        // 多数票仍然优先；只有最高票数相同时，才使用相邻分段连续性打破平局。
        options: ranked.filter(([, candidate]) => candidate.count === highestCount)
      };
    })
    .filter((row): row is { index: number; options: Array<[string, SplitCandidate]> } => row !== null)
    .sort((left, right) => left.index - right.index);

  if (rows.length === 0) return new Map();

  type SequenceState = { cost: number; previousOption: number | null };
  const states: SequenceState[][] = [];

  rows.forEach((row, rowPosition) => {
    const rowStates = row.options.map(([value, candidate], optionPosition): SequenceState => {
      const deterministicTieBreak = candidate.firstSeen * 1e-6;
      if (rowPosition === 0) {
        return { cost: deterministicTieBreak, previousOption: null };
      }

      const previousRow = rows[rowPosition - 1];
      const indexGap = Math.max(1, row.index - previousRow.index);
      let bestCost = Number.POSITIVE_INFINITY;
      let bestPreviousOption = 0;
      previousRow.options.forEach(([previousValue], previousOptionPosition) => {
        const changePerSplit = Math.abs(Number(value) - Number(previousValue)) / indexGap;
        const transitionCost = states[rowPosition - 1][previousOptionPosition].cost + changePerSplit;
        if (transitionCost < bestCost) {
          bestCost = transitionCost;
          bestPreviousOption = previousOptionPosition;
        }
      });
      return {
        cost: bestCost + deterministicTieBreak + optionPosition * 1e-9,
        previousOption: bestPreviousOption
      };
    });
    states.push(rowStates);
  });

  const selected = new Map<number, string>();
  let selectedOption = states[states.length - 1].reduce(
    (best, state, index) => state.cost < states[states.length - 1][best].cost ? index : best,
    0
  );
  for (let rowPosition = rows.length - 1; rowPosition >= 0; rowPosition -= 1) {
    selected.set(rows[rowPosition].index, rows[rowPosition].options[selectedOption][0]);
    selectedOption = states[rowPosition][selectedOption].previousOption ?? 0;
  }

  return selected;
}

function resolveSplitCandidates(candidates: SplitCandidateMap): SplitRowExtraction {
  const splits = new Map<number, SplitDraft>();
  const ambiguousFields: SplitOcrAmbiguity[] = [];
  const preferredHeartRates = resolveHeartRateSequence(candidates);

  for (const [index, fields] of candidates) {
    const split = { ...emptySplit };
    for (const [field, values] of fields) {
      const ranked = rankSplitCandidateValues(values);
      const preferredValue = field === "heartRateBpm" ? preferredHeartRates.get(index) : undefined;
      if (preferredValue && ranked[0][0] !== preferredValue) {
        const preferredPosition = ranked.findIndex(([value]) => value === preferredValue);
        if (preferredPosition >= 0) {
          ranked.unshift(...ranked.splice(preferredPosition, 1));
        }
      }
      split[field] = ranked[0][0];
      if (ranked.length > 1) {
        ambiguousFields.push({
          index,
          field,
          candidates: ranked.map(([value]) => value)
        });
      }
    }
    splits.set(index, split);
  }

  return { splits, ambiguousFields };
}

function extractSplitRows(text: string): SplitRowExtraction {
  const normalized = normalizeSplitText(text);
  const rows = splitRowStarts(normalized);
  const candidates: SplitCandidateMap = new Map();
  let candidateOrder = 0;
  const headers = splitColumnHeaders(normalized);

  rows.forEach((row, rowPosition) => {
    const next = rows[rowPosition + 1]?.start ?? normalized.length;
    const chunk = normalized.slice(row.start, next);
    const timeMatch = chunk.match(/\b(\d{1,2}:\d{2})\b/);
    const paceValue = extractPaceValue(chunk, chunk);
    const heartRate = metricInRange(chunk.match(/\d{2,3}\s*次\s*\/?\s*分/)?.[0] ?? "", 60, 220);
    const header = headers.filter((item) => item.start <= row.start).at(-1)?.text ?? "";
    const hasPowerColumn = !header.includes("步频") || header.includes("功率");
    const power = powerAfterHeartRate(chunk, hasPowerColumn);
    const cadence = cadenceFromSplitChunk(chunk);
    addSplitCandidate(candidates, row.index, "pace", paceValue ?? timeMatch?.[1], candidateOrder++);
    addSplitCandidate(candidates, row.index, "heartRateBpm", heartRate, candidateOrder++);
    addSplitCandidate(candidates, row.index, "powerW", power, candidateOrder++);
    addSplitCandidate(candidates, row.index, "cadenceSpm", cadence, candidateOrder++);
  });

  return resolveSplitCandidates(candidates);
}

function mergeSplitLists(primary: SplitDraft[], secondary: SplitDraft[]): Map<number, SplitDraft> {
  const splitMap = new Map<number, SplitDraft>();
  const count = Math.max(primary.length, secondary.length);
  for (let index = 0; index < count; index += 1) {
    const first = primary[index] ?? emptySplit;
    const second = secondary[index] ?? emptySplit;
    splitMap.set(index + 1, {
      distanceKm: first.distanceKm || second.distanceKm || "1",
      pace: first.pace || second.pace,
      heartRateBpm: first.heartRateBpm || second.heartRateBpm,
      powerW: first.powerW || second.powerW,
      cadenceSpm: first.cadenceSpm || second.cadenceSpm
    });
  }
  return splitMap;
}

function isPlausibleTailDuration(
  durationSec: number,
  pace: string | null,
  totalDistanceKm: number,
  fullSplitCount: number
): boolean {
  // 保留原有短尾段规则，避免改变已经支持的 00:06、00:55 等场景。
  if (durationSec < 60) return true;

  const fractionalDistanceKm = totalDistanceKm - fullSplitCount;
  if (fractionalDistanceKm < 0.01 || fractionalDistanceKm >= 1) return false;

  const impliedPaceSecPerKm = durationSec / fractionalDistanceKm;
  if (impliedPaceSecPerKm < 120 || impliedPaceSecPerKm > 900) return false;

  const paceSecPerKm = pace ? clockToSeconds(pace) : null;
  if (paceSecPerKm === null) return true;
  const expectedDurationSec = paceSecPerKm * fractionalDistanceKm;
  const toleranceSec = Math.max(8, expectedDurationSec * 0.12);
  return Math.abs(durationSec - expectedDurationSec) <= toleranceSec;
}

function extractTailSplit(
  text: string,
  fullSplitCount: number,
  totalDistanceKm: number
): { index: number; split: SplitDraft } | null {
  if (fullSplitCount < 1) return null;
  const normalized = normalizeSplitText(text);
  const rows = splitRowStarts(normalized);
  const expectedIndex = fullSplitCount + 1;
  const candidatePositions = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.index === expectedIndex);

  for (const { row, index } of candidatePositions) {
    const next = rows[index + 1]?.start ?? normalized.length;
    const chunk = normalized.slice(row.start, next);
    const time = chunk.match(/\b(\d{1,2}:\d{2})\b/)?.[1];
    if (!time) continue;
    const durationSec = clockToSeconds(time);
    const pace = extractPaceValue(chunk, chunk);
    if (
      durationSec === null ||
      durationSec <= 0 ||
      !isPlausibleTailDuration(durationSec, pace, totalDistanceKm, fullSplitCount)
    ) {
      continue;
    }

    return {
      index: expectedIndex,
      split: {
        kind: "tail",
        duration: normalizeDurationToken(time),
        distanceKm: "",
        pace: "",
        heartRateBpm: "",
        powerW: "",
        cadenceSpm: ""
      }
    };
  }

  return null;
}

export function extractSplitsFromText(text: string, totalDistanceKm: number): SplitOcrResult {
  const fullSplitCount = Math.max(0, Math.floor(totalDistanceKm));
  const rowExtraction = extractSplitRows(text);
  const rowMap = rowExtraction.splits;
  const lines = splitOcrLines(text);
  const fallbackMap = mergeSplitLists(parseTimePaceHeartSplits(lines), parseEffortSplits(lines));
  const splitMap = new Map<number, SplitDraft>(rowMap);
  for (const [index, fallback] of fallbackMap) {
    const current = splitMap.get(index);
    if (!current) {
      splitMap.set(index, fallback);
      continue;
    }
    upsertSplit(splitMap, index, {
      distanceKm: current.distanceKm || fallback.distanceKm,
      pace: current.pace || fallback.pace,
      heartRateBpm: current.heartRateBpm || fallback.heartRateBpm,
      powerW: current.powerW || fallback.powerW,
      cadenceSpm: current.cadenceSpm || fallback.cadenceSpm
    });
  }
  const detectedIndexes = [...splitMap.keys()].sort((a, b) => a - b);
  const tail = extractTailSplit(text, fullSplitCount, totalDistanceKm);
  const droppedIndexes = detectedIndexes.filter(
    (index) => fullSplitCount > 0 && index > fullSplitCount && index !== tail?.index
  );
  const expectedIndexes = fullSplitCount > 0
    ? Array.from({ length: fullSplitCount }, (_, index) => index + 1)
    : detectedIndexes;
  const retainedEntries = expectedIndexes
    .map((index) => [index, splitMap.get(index) ?? { ...emptySplit }] as const)
    .filter(([, split]) => fullSplitCount > 0 || split.pace || split.heartRateBpm || split.powerW || split.cadenceSpm);
  const missingIndexes = retainedEntries
    .filter(([index, split]) => !splitMap.has(index) || (!split.pace && !split.heartRateBpm && !split.powerW && !split.cadenceSpm))
    .map(([index]) => index);
  const headers = splitColumnHeaders(normalizeSplitText(text));
  const hasIndoorHeader = headers.some(({ text: header }) =>
    /心率|配速|时间/.test(header) && header.includes("步频") && !header.includes("功率")
  );
  const powerOptional = hasIndoorHeader && !headers.some(({ text: header }) => header.includes("功率")) && retainedEntries.every(([, split]) => !split.powerW);
  const incompleteIndexes = retainedEntries
    .filter(([, split]) => !split.pace || !split.heartRateBpm || (!powerOptional && !split.powerW) || !split.cadenceSpm)
    .map(([index]) => index);
  const ambiguousFields = rowExtraction.ambiguousFields.filter(({ index }) => fullSplitCount === 0 || index <= fullSplitCount);

  return {
    splits: [...retainedEntries.map(([, split]) => split), ...(tail ? [tail.split] : [])],
    detectedCount: detectedIndexes.length,
    fullSplitCount,
    droppedIndexes,
    incompleteIndexes,
    missingIndexes,
    ambiguousFields,
    powerOptional,
    tailIndex: tail?.index,
    tailDuration: tail?.split.duration
  };
}

function localDateTimeFromText(text: string, referenceDate: Date): string | null {
  const normalizedTimeText = text
    .replace(/[：﹕︰]/g, ":")
    .replace(/[－–—~～]/g, "-")
    .replace(/\s*至\s*/g, "-");
  const dateMatch = normalizedTimeText.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const timeMatch = normalizedTimeText.match(/(?:^|\D)([01]?\d|2[0-3]):([0-5]\d)\s*-\s*(?:[01]?\d|2[0-3]):[0-5]\d/);
  if (!dateMatch || !timeMatch) return null;

  const month = Number(dateMatch[1]);
  const day = Number(dateMatch[2]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  let year = referenceDate.getFullYear();
  let inferred = new Date(year, month - 1, day, hour, minute);
  if (inferred.getTime() > referenceDate.getTime() + 2 * 86_400_000) {
    year -= 1;
    inferred = new Date(year, month - 1, day, hour, minute);
  }
  if (
    inferred.getFullYear() !== year ||
    inferred.getMonth() !== month - 1 ||
    inferred.getDate() !== day ||
    inferred.getHours() !== hour ||
    inferred.getMinutes() !== minute
  ) {
    return null;
  }

  const pad = (value: number) => String(value).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

export function extractRunDraftFromText(text: string, referenceDate = new Date()): RunOcrPatch {
  const normalized = text.replace(/\s+/g, " ").replace(/平均\s+(功率|步频|配速|心率)/g, "平均$1");
  const hasOverviewMarkers = /体能训练时间|训练时间|总用时|动态[干千]卡|总[干千]卡数/.test(normalized);
  const labeledDistance =
    normalized.match(/(?:距离|距高).{0,50}?(\d+\.\d+)\b/) ??
    normalized.match(/(?:距离|距高).{0,50}?(\d+(?:\.\d+)?)\s*(?:km|KM|公里)/);
  const distanceMatch = labeledDistance ?? (hasOverviewMarkers ? normalized.match(/(\d+(?:\.\d+)?)\s*(?:km|KM|公里)/) : null);
  const durationMatch =
    normalized.match(/(?:体能训练时间|训练时间|总用时|用时).{0,80}?(\d{1,3}:\d{2}(?::\d{2})?)/) ??
    (hasOverviewMarkers ? normalized.match(/\b(\d{1,3}:\d{2}:\d{2})\b/) : null);
  const elevationMatch =
    normalized.match(/(?:总爬升高度|累计爬升).{0,50}?(\d{1,4})\s*(?:米|m\b)/i) ??
    (hasOverviewMarkers ? normalized.match(/平均功率.{0,12}?(\d{1,4})\s*(?:米|K)(?=\s+\d{2,4})/) : null);
  const paceSection = sectionAfterLabel(normalized, /(?:平均配速|配速)/, ["平均心率", "平均步频", "平均功率", "环境"]);
  const heartRateSection = sectionAfterLabel(normalized, /(?:平均心率|心率)/, ["平均步频", "平均功率", "平均配速", "环境"]);
  const cadenceSection = sectionAfterLabel(normalized, /(?:平均步频|步频)/, ["平均配速", "平均心率", "平均功率", "环境"]);
  const powerSection = sectionAfterLabel(normalized, /(?:平均功率|功率)/, ["平均配速", "平均步频", "平均心率", "环境"]);
  // 两列表格的 OCR 阅读顺序可能是“标签 标签 值 值”，先按单位在总览区域内找值。
  // 截止单段标题，避免从下面的公里分段误取某一段功率或步频作为平均值。
  const overviewMetrics = hasOverviewMarkers ? normalized.split("单段")[0] : normalized;
  const powerUnitSection = sectionAfterLabel(overviewMetrics, /(?:平均功率|功率)/, ["耗能", "环境", "摘要"]);
  const labeledPower = metricInRange(powerUnitSection.match(/\d{2,3}\s*(?:瓦|[Ww]\b)/)?.[0] ?? "", 50, 600);
  const pairedPowerCadence = overviewMetrics.match(/平均功率\s+平均步频\s+(\d{2,3})[^\d]{0,20}(\d{2,3})(?=\D|$)/);
  const pairedPower = pairedPowerCadence ? metricInRange(pairedPowerCadence[1], 50, 600) : null;
  const pairedCadence = pairedPowerCadence ? metricInRange(pairedPowerCadence[2], 120, 230) : null;
  const pairedCalories = overviewMetrics.match(/动态\s*[千干]\s*卡\s+总\s*[千干]\s*卡\s*数?\s+(\d{1,5})\s*(?:[千干]\s*卡|kcal)\s+(\d{1,5})(?:\s*(?:[千干]\s*卡|kcal|FF|F\b))?/i);
  const activeCaloriesMatch = pairedCalories?.[1] ?? overviewMetrics.match(/动态\s*[千干]\s*卡\s*[:：]?\s*(\d{1,5})\s*(?:[千干]\s*卡|kcal)/i)?.[1];
  const totalCaloriesMatch = pairedCalories?.[2] ?? overviewMetrics.match(/总\s*[千干]\s*卡\s*数?\s*[:：]?\s*(\d{1,5})\s*(?:[千干]\s*卡|kcal)/i)?.[1];
  const paceValue = extractPaceValue(normalized, paceSection);
  const result: RunOcrPatch = extractWeather(text);
  const locations = extractRunLocationEvidence(text);
  if (locations.length === 1) result.runLocation = locations[0];
  const dateTime = localDateTimeFromText(normalized, referenceDate);
  if (dateTime) result.dateTime = dateTime;
  if (distanceMatch) result.distanceKm = distanceMatch[1];
  if (durationMatch) result.duration = normalizeDurationToken(durationMatch[1]);
  if (elevationMatch) result.elevationGainM = elevationMatch[1];
  if (paceValue) result.avgPace = paceValue;
  const heartRate = metricInRange(heartRateSection, 60, 220);
  const cadence = pairedCadence ?? extractCadenceValue(overviewMetrics, cadenceSection);
  const power = pairedPower ?? labeledPower ?? metricInRange(powerSection, 50, 600);
  const effortScore = extractEffortScore(normalized);
  const activeCalories = activeCaloriesMatch ? metricInRange(activeCaloriesMatch, 1, 20000) : null;
  const totalCalories = totalCaloriesMatch ? metricInRange(totalCaloriesMatch, 1, 20000) : null;
  if (heartRate) result.avgHeartRateBpm = heartRate;
  if (cadence) result.avgCadenceSpm = cadence;
  if (power) result.avgPowerW = power;
  if (effortScore) result.effortScore = effortScore;
  if (activeCalories) result.activeCaloriesKcal = activeCalories;
  if (totalCalories) result.totalCaloriesKcal = totalCalories;
  return result;
}

export function buildOverviewMetricSupplement(originalText: string, recoveredText: string): string {
  const original = extractRunDraftFromText(originalText);
  const recovered = extractRunDraftFromText(recoveredText);
  const metrics: Array<["avgPowerW" | "avgCadenceSpm" | "avgHeartRateBpm" | "avgPace" | "activeCaloriesKcal" | "totalCaloriesKcal", string, string]> = [
    ["avgPowerW", "平均功率", "瓦"],
    ["avgCadenceSpm", "平均步频", "步/分"],
    ["avgHeartRateBpm", "平均心率", "次/分"],
    ["avgPace", "平均配速", "/公里"],
    ["activeCaloriesKcal", "动态千卡", "千卡"],
    ["totalCaloriesKcal", "总千卡数", "千卡"]
  ];
  return metrics.flatMap(([key, label, unit]) =>
    !original[key] && recovered[key] ? [`${label}\n${recovered[key]}${unit}`] : []
  ).join("\n");
}

function clockToSeconds(value: string): number | null {
  const parts = value.split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

export function getRunOcrWarnings(patch: RunOcrPatch): string[] {
  const required: Array<[keyof RunOcrPatch, string]> = [
    ["distanceKm", "距离"],
    ["duration", "总用时"],
    ["avgPace", "平均配速"],
    ["avgHeartRateBpm", "平均心率"],
    ["avgCadenceSpm", "平均步频"],
    ["avgPowerW", "平均功率"],
    ["effortScore", "耗能评分"]
  ];
  const missing = required.filter(([key]) => !patch[key]).map(([, label]) => label);
  const warnings = missing.length > 0 ? [`未可靠识别：${missing.join("、")}`] : [];

  const distance = Number(patch.distanceKm);
  const duration = patch.duration ? clockToSeconds(patch.duration) : null;
  const pace = patch.avgPace ? clockToSeconds(patch.avgPace) : null;
  if (Number.isFinite(distance) && distance > 0 && duration && pace) {
    const calculatedPace = duration / distance;
    if (Math.abs(calculatedPace - pace) / calculatedPace > 0.08) {
      warnings.push("平均配速与距离、总用时不一致");
    }
  }
  return warnings;
}

/**
 * Conservative weather parsing: accept labelled values or clear units within the
 * environment panel; never borrow a bare number from heart rate, cadence or AQI.
 */
function extractWeather(text: string): RunOcrPatch {
  const normalized = text.normalize("NFKC")
    .replace(/[−﹣－–—]/g, "-")
    .replace(/环[ \t]+境/g, "环境")
    .replace(/天[ \t]+气/g, "天气")
    .replace(/气[ \t]+温/g, "气温")
    .replace(/温[ \t]+度/g, "温度")
    .replace(/湿[ \t]+度/g, "湿度")
    .replace(/空[ \t]*气[ \t]*质[ \t]*量/g, "空气质量")
    .replace(/\bA[ \t]*Q[ \t]*I\b/gi, "AQI");
  const environment = normalized.match(/(?:环境|天气|天氣|氣象|气象|weather|environment)\s*([\s\S]{0,220})/i);
  const region = environment
    ? environment[1].split(/单段|训练详细信息|心率图|摘要|共享|Fitness\+/)[0]
    : normalized;
  const temperature = "(-?\\s*\\d{1,2}(?:\\.\\d+)?)";
  const humidity = "(\\d{1,3}(?:\\.\\d+)?)";
  const airQuality = "(\\d{1,3})";
  const tempLabel = "(?:气温|氣溫|温度|溫度|temperature)";
  const humidityLabel = "(?:相对湿度|相對濕度|湿度|濕度|humidity)";
  const aqiLabel = "(?:空气质量指数|空氣品質指數|空气质量|空氣品質|AQI|air\\s*quality(?:\\s*index)?)";
  // The value must actually follow a label (not an arbitrary number within a
  // wide text window), or carry an intact, distinctive Celsius unit.
  const labelled = (label: string, number: string) =>
    new RegExp(label + "\\s*[:：]?\\s*" + number + "(?![\\d.])", "i");
  const tempUnit = new RegExp("(?<![\\d.:])" + temperature + "\\s*°\\s*[Cc]", "i");
  const tempInPanel = new RegExp("(?<![\\d.:])" + temperature + "\\s*°(?!\\s*F)", "i");
  const humidInPanel = new RegExp("(?<![\\d.])" + humidity + "\\s*%");
  const pick = (value: string | undefined, min: number, max: number) => {
    if (value === undefined) return undefined;
    const number = Number(value.replace(/\s+/g, ""));
    return Number.isFinite(number) && number >= min && number <= max ? String(number) : undefined;
  };

  // Apple Fitness often lays out a single value row above its captions:
  //     −7°     27%     21
  //     天气    湿度    空气质量
  // Only look immediately above this precise label sequence. A missing AQI
  // is not replaced by a clock, a distance, or another number on the page.
  const reverseLabels = /(?:天气|氣象|天氣|气象|温度|氣溫|weather|temperature)\s*(?:湿度|濕度|humidity)(?:\s*(?:空气质量(?:指数)?|空氣品質(?:指數)?|AQI|air\s*quality(?:\s*index)?))?/i.exec(normalized);
  const preceding = reverseLabels?.index === undefined
    ? ""
    : normalized.slice(0, reverseLabels.index).trimEnd().split(/\r?\n/).at(-1) ?? "";
  // Also recover a caption line where 天气/湿度 were OCR-garbled (e.g. "x5 EE 空气质量"),
  // as long as the immediately preceding non-empty line carries intact ° / % units.
  const lines = normalized.split(/\r?\n/);
  const fallbackCaptionIndex = lines.findIndex((line) => /(?:空气质量(?:指数)?|空氣品質(?:指數)?|\bAQI\b|湿度|濕度|humidity)/i.test(line));
  let fallbackPreceding = "";
  if (fallbackCaptionIndex > 0) {
    for (let i = fallbackCaptionIndex - 1; i >= 0; i -= 1) {
      const candidate = lines[i].trim();
      if (candidate) {
        if (tempInPanel.test(candidate) || humidInPanel.test(candidate)) {
          fallbackPreceding = candidate;
        }
        break;
      }
    }
  }
  const reverseTemperature = preceding.match(tempInPanel)?.[1] ?? fallbackPreceding.match(tempInPanel)?.[1];
  const reverseHumidity = preceding.match(humidInPanel)?.[1] ?? fallbackPreceding.match(humidInPanel)?.[1];
  // Require an intact humidity unit before any bare AQI number in this
  // value row, and allow optional Chinese/English air-quality rating words.
  const aqiSuffix = "(?:\\s*(?:优|優|良|好|中等|差|轻度污染|輕度污染|中度污染|重度污染|严重污染|嚴重污染|good|moderate|poor|fair|unhealthy))?\\s*$";
  const reverseAqiPattern = new RegExp("\\d{1,3}(?:\\.\\d+)?\\s*%[^\\d\\r\\n:\\u4e00-\\u9fff]{0,14}(\\d{1,3})" + aqiSuffix, "i");
  const reverseAqi = preceding.match(reverseAqiPattern)?.[1] ?? fallbackPreceding.match(reverseAqiPattern)?.[1];
  const result: RunOcrPatch = {};
  const t = pick(
    region.match(new RegExp(labelled(tempLabel, temperature).source + "(?!\\s*°?\\s*F\\b)", "i"))?.[1] ??
      region.match(tempUnit)?.[1] ??
      (environment ? region.match(tempInPanel)?.[1] : undefined) ?? reverseTemperature,
    -80, 60
  );
  const h = pick(
    region.match(labelled(humidityLabel, humidity))?.[1] ??
      (environment ? region.match(humidInPanel)?.[1] : undefined) ?? reverseHumidity,
    0, 100
  );
  // Some OCR engines read three labels across the row, then the values.
  // Recover AQI from a grouped layout only when the two preceding numeric
  // values carry their distinctive temperature/humidity units.
  const grouped = new RegExp(
    aqiLabel + "\\s*[:：]?\\s*" + temperature + "\\s*°\\s*[Cc]?\\s*" +
    humidity + "\\s*%\\s*" + airQuality + "(?![\\d.])", "i"
  );
  const groupedValues = region.match(grouped);
  const directAqi = region.match(new RegExp(
    aqiLabel + "\\s*[:：]?\\s*" + airQuality + "(?![\\d.]|\\s*[°%])", "i"
  ));
  const a = pick(groupedValues?.[3] ?? directAqi?.[1] ?? reverseAqi, 0, 500);
  if (t !== undefined) result.temperatureC = t;
  if (h !== undefined) result.humidityPct = h;
  if (a !== undefined) result.aqi = a;
  return result;
}

export type IndexedSplitEvidence = {
  index: number;
  patch: Partial<SplitDraft>;
  clippedFields?: Partial<Record<keyof SplitDraft, true>>;
};

/**
 * Partial, indexed evidence from a single OCR pass. No inferred row numbers,
 * no merging by array position, no time-as-pace fallback. A second result for
 * the same index is intentionally retained for the caller to flag conflicts.
 */
export function extractIndexedSplitEvidence(text: string): IndexedSplitEvidence[] {
  const normalized = normalizeSplitText(text.normalize("NFKC"));
  const rowPattern = /(?:^|\n)\s*(?:[>›❯»〉❭❱|｜]\s*){0,3}(\d{1,2})(?=\s+(?:["']?\s*)?(?:\d{1,2}:\d{2}|\d{1,2}\s*'\s*\d{2}|\d{2,3}\s*(?:次|bpm|步|spm|瓦|[Ww]\b)|0\s*(?:瓦|[Ww]\b)|[:'"]\s*\d{1,2}|\d{1,2}["']))/gi;
  const matches = [...normalized.matchAll(rowPattern)];
  const clippedPacePattern = /(?:^|[\s"”])(?:[2-9]\d|\d{3,})\s*'\s*\d{2}|(?:^|[\s"”])'\s*\d{2}\s*["']{1,3}/;

  const parsed = matches.map((row, position) => {
    const index = Number(row[1]);
    const start = (row.index ?? 0) + row[0].length;
    const end = matches[position + 1]?.index ?? normalized.length;
    const chunk = normalized.slice(start, end).split(/\n(?:单段|环境|天气|摘要|体能训练详细信息|共享|时间\s+配速|心率\s+(?:功率|步频))/)[0];
    const headerBefore = normalized.slice(0, row.index ?? 0);
    const blockStart = Math.max(headerBefore.lastIndexOf("单段"), 0);
    const header = headerBefore.slice(blockStart)
      .split("\n").filter(line => /时间|配速|心率|功率|步频/.test(line)).slice(-6).join(" ");
    return { index, chunk, header, blockStart };
  });

  const blockHasLeftClippedPace = new Set<number>();
  for (const item of parsed) {
    const hasTime = /时间/.test(item.header);
    const hasPace = /配速/.test(item.header);
    if (!hasTime && !hasPace && clippedPacePattern.test(item.chunk)) {
      blockHasLeftClippedPace.add(item.blockStart);
    }
  }

  return parsed.flatMap(({ index, chunk, header, blockStart }) => {
    if (index <= 0) return [];
    const hasTime = /时间/.test(header);
    const hasPace = /配速/.test(header);
    const hasPower = /功率/.test(header);
    const hasCadence = /步频/.test(header);
    const patch: Partial<SplitDraft> = {};
    const clippedFields: Partial<Record<keyof SplitDraft, true>> = {};

    const heart = chunk.match(/(?<![\d.:])(\d{2,3})\s*(?:次\s*\/?\s*分(?:钟)?|bpm\b)/i);
    const power = chunk.match(/(?<![\d.:])(0|\d{2,3})\s*(?:瓦|[Ww]\b)/);
    const cadence = chunk.match(/(?<![\d.:])(\d{2,3})\s*(?:步\s*\/?\s*分(?:钟)?|spm\b|%\s*\/\s*[%9])/i);

    const heartPos = heart?.index ?? Number.POSITIVE_INFINITY;
    const powerPos = power?.index ?? Number.POSITIVE_INFINITY;
    const cadencePos = cadence?.index ?? Number.POSITIVE_INFINITY;

    // A complete pace has a minute digit followed by a quote and two
    // second digits. A cropped suffix 24"/公里 or :24 is not a pace.
    // On a left-clipped right-scroll screen (no 时间 and no intact 配速 heading),
    // any clipped minute in the same table invalidates that table's pace column.
    const tablePaceClipped = !hasTime && !hasPace && blockHasLeftClippedPace.has(blockStart);
    const pace = chunk.match(/(?:^|[\s"”])(\d{1,2})\s*'\s*(\d{2})\s*(?:['"]{0,3}\s*(?:\/\s*(?:公里|km))?|(?=\s|$))/i);
    if (pace && !tablePaceClipped) {
      const pacePos = pace.index ?? 0;
      const beforeLaterColumns = pacePos < heartPos && pacePos < powerPos && pacePos < cadencePos;
      const value = beforeLaterColumns ? formatPaceCandidate(pace[1], pace[2]) : null;
      if (value) {
        patch.pace = value;
        if (!hasTime && !hasPace) clippedFields.pace = true;
      }
    }
    if (hasTime) {
      const duration = chunk.match(/^\s*(\d{1,2}:[0-5]\d)(?![\d:])/);
      if (duration) patch.duration = duration[1].padStart(5, "0");
      // Some OCR passes render both columns as colon clocks. Only use a
      // second intact clock if the screenshot explicitly has both columns.
      if (!patch.pace && patch.duration && hasPace) {
        const secondClock = chunk.match(/^\s*\d{1,2}:[0-5]\d\s+(\d{1,2}):([0-5]\d)(?![\d:])/);
        if (secondClock && (secondClock.index ?? 0) < heartPos && (secondClock.index ?? 0) < powerPos && (secondClock.index ?? 0) < cadencePos) {
          const value = formatPaceCandidate(secondClock[1], secondClock[2]);
          if (value) patch.pace = value;
        }
      }
    }

    if (heart && heartPos < powerPos && heartPos < cadencePos) {
      const value = metricInRange(heart[1], 60, 220);
      if (value) patch.heartRateBpm = value;
    }
    if (power && powerPos < cadencePos && (!heart || powerPos > heartPos)) {
      const value = metricInRange(power[1], 0, 600);
      if (value) patch.powerW = value;
    } else if (hasPower && heart?.index !== undefined) {
      // Known OCR shapes (218K, 219FR, 198HR) are accepted only with a
      // clear power-column heading and a full 3-digit number immediately
      // after the intact heart-rate reading. Do not use a clipped 2/21K,
      // nor a unitless cadence reading when a 步频 column is present.
      const afterHeart = chunk.slice(heart.index + heart[0].length);
      const powerInColumn = afterHeart.match(/^\s*(\d{3})(?:FR|HR|Rg|K)\b/i) ??
        (!hasCadence ? afterHeart.match(/^\s*(\d{3})\s*$/) : null);
      if (powerInColumn) {
        const value = metricInRange(powerInColumn[1], 50, 600);
        if (value) patch.powerW = value;
      }
    }
    if (cadence && (!heart || cadencePos > heartPos) && (!power || cadencePos > powerPos)) {
      // A plausible, intact three-digit cadence is required; truncated
      // entries (1, 17, 17¢, 17.) remain absent.
      const value = metricInRange(cadence[1], 100, 250);
      if (value) patch.cadenceSpm = value;
    }
    if (!Object.keys(patch).length) return [];
    return [Object.keys(clippedFields).length ? { index, patch, clippedFields } : { index, patch }];
  });
}
