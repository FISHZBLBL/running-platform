import { isUserScreenshotKey, isUserShoePhotoKey } from "../../../shared/cosKeys";
import type { RunningRecord, RunningShoe } from "../../../shared/types";
import type { StorageAdapter } from "./storage";

export type OrphanMediaPlan = {
  deletable: string[];
  keptReferenced: string[];
  rejectedInvalid: string[];
};

export type OrphanMediaCleanupResult = OrphanMediaPlan & {
  dryRun: boolean;
  deleted: string[];
};

function isOwnedMediaKey(username: string, key: string): boolean {
  if (isUserShoePhotoKey(username, key)) return true;
  const parts = key.split("/");
  if (parts.length === 5 && parts[0] === "users" && parts[1] === username && parts[2] === "runs" && parts[4] === "screenshots") {
    return false;
  }
  if (parts.length === 6 && parts[0] === "users" && parts[1] === username && parts[2] === "runs" && parts[4] === "screenshots") {
    return isUserScreenshotKey(username, parts[3], key);
  }
  return false;
}

/**
 * Pure reference-integrity planner for orphaned media objects.
 * Never touches storage and never treats an invalid or cross-user key as deletable.
 */
export function planOrphanMediaCleanup(
  username: string,
  candidateKeys: readonly string[],
  activeRuns: readonly Pick<RunningRecord, "screenshotKeys">[],
  activeShoes: readonly Pick<RunningShoe, "photoKey">[]
): OrphanMediaPlan {
  const referenced = new Set<string>();
  for (const run of activeRuns) {
    for (const key of run.screenshotKeys ?? []) referenced.add(key);
  }
  for (const shoe of activeShoes) {
    if (shoe.photoKey) referenced.add(shoe.photoKey);
  }

  const seen = new Set<string>();
  const deletable: string[] = [];
  const keptReferenced: string[] = [];
  const rejectedInvalid: string[] = [];

  for (const key of candidateKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isOwnedMediaKey(username, key)) {
      rejectedInvalid.push(key);
      continue;
    }
    if (referenced.has(key)) {
      keptReferenced.push(key);
      continue;
    }
    deletable.push(key);
  }

  return { deletable, keptReferenced, rejectedInvalid };
}

/**
 * Safe, reversible media cleanup helper. Defaults to dryRun=true so callers
 * must explicitly opt in before deleting any unreferenced object.
 */
export async function cleanupUnreferencedMedia(
  adapter: Pick<StorageAdapter, "delete">,
  username: string,
  candidateKeys: readonly string[],
  activeRuns: readonly Pick<RunningRecord, "screenshotKeys">[],
  activeShoes: readonly Pick<RunningShoe, "photoKey">[],
  options: { dryRun?: boolean } = {}
): Promise<OrphanMediaCleanupResult> {
  const dryRun = options.dryRun !== false;
  const plan = planOrphanMediaCleanup(username, candidateKeys, activeRuns, activeShoes);
  const deleted: string[] = [];
  if (!dryRun) {
    for (const key of plan.deletable) {
      await adapter.delete(key);
      deleted.push(key);
    }
  }
  return { ...plan, dryRun, deleted };
}
