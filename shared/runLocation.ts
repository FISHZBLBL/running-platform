import type { RunLocation } from "./types";

export function runLocationLabel(location: string | null | undefined): string {
  return location === "indoor" ? "室内跑步" : location === "outdoor" ? "户外跑步" : "未分类";
}

/** Recognize explicit workout labels only. Weather, elevation or missing power do not establish a run location. */
export function extractRunLocationEvidence(text: string): RunLocation[] {
  const body = text.normalize("NFKC");
  const result: RunLocation[] = [];
  if (/室\s*[内內]\s*跑\s*步|\bindoor\s+(?:run|running)\b/i.test(body)) result.push("indoor");
  if (/[户戶]\s*外\s*跑\s*步|室\s*外\s*跑\s*步|\boutdoor\s+(?:run|running)\b/i.test(body)) result.push("outdoor");
  return result;
}

/** A user-selected classification, including the intentional unknown value, takes precedence over automatic OCR. */
export function applyRunLocationEvidence(current: string, incoming: string | undefined, manuallySelected: boolean): string {
  if (manuallySelected || current) return current;
  return incoming === "indoor" || incoming === "outdoor" ? incoming : current;
}
