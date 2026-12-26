import type { PredictionMode } from "@shared/types";

export const predictionPresets = [[5, "5 km"], [10, "10 km"], [21.0975, "半马"], [42.195, "全马"]] as const;

// A distance tab is a read-only view. Date and finish constraints belong only to the saved race.
export function displayedTarget(preview: number | null, savedDistance: number, savedMode: PredictionMode,
  savedFinish: number | null, savedDate: string) {
  const mode: PredictionMode = preview === null ? savedMode : "distance-date";
  return {
    distance: preview ?? savedDistance,
    mode,
    finishSec: mode === "finish-date" ? savedFinish : null,
    date: mode === "date-finish" ? savedDate : null
  };
}
