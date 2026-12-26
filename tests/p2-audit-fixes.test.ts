import { describe, expect, it, vi } from "vitest";
import { cleanupUnreferencedMedia, planOrphanMediaCleanup } from "../netlify/functions/_shared/mediaCleanup";

describe("P2-4 safe orphan media cleanup helper", () => {
  const activeRuns = [{ screenshotKeys: ["users/runner/runs/run-1/screenshots/keep.png"] }];
  const activeShoes = [{ photoKey: "users/runner/shoes/shoe-1/photos/keep.jpg" }];
  const candidates = [
    "users/runner/runs/run-1/screenshots/keep.png",
    "users/runner/shoes/shoe-1/photos/keep.jpg",
    "users/runner/runs/run-2/screenshots/orphan.png",
    "users/runner/shoes/shoe-2/photos/orphan.webp",
    "users/victim/shoes/shoe-1/photos/foreign.jpg",
    "users/runner/shoes/x/photos/../../../../victim/profile.json",
    "users/runner/runs/run-2/screenshots/orphan.png"
  ];

  it("partitions referenced, orphan, and invalid keys with deduplication", () => {
    const plan = planOrphanMediaCleanup("runner", candidates, activeRuns, activeShoes);
    expect(plan.keptReferenced).toEqual([
      "users/runner/runs/run-1/screenshots/keep.png",
      "users/runner/shoes/shoe-1/photos/keep.jpg"
    ]);
    expect(plan.deletable).toEqual([
      "users/runner/runs/run-2/screenshots/orphan.png",
      "users/runner/shoes/shoe-2/photos/orphan.webp"
    ]);
    expect(plan.rejectedInvalid).toEqual([
      "users/victim/shoes/shoe-1/photos/foreign.jpg",
      "users/runner/shoes/x/photos/../../../../victim/profile.json"
    ]);
  });

  it("defaults to dryRun and never calls storage.delete unless explicitly opted in", async () => {
    const del = vi.fn(async () => undefined);
    const dry = await cleanupUnreferencedMedia({ delete: del }, "runner", candidates, activeRuns, activeShoes);
    expect(dry.dryRun).toBe(true);
    expect(dry.deleted).toEqual([]);
    expect(del).not.toHaveBeenCalled();

    const real = await cleanupUnreferencedMedia({ delete: del }, "runner", candidates, activeRuns, activeShoes, { dryRun: false });
    expect(real.dryRun).toBe(false);
    expect(real.deleted).toEqual([
      "users/runner/runs/run-2/screenshots/orphan.png",
      "users/runner/shoes/shoe-2/photos/orphan.webp"
    ]);
    expect(del).toHaveBeenCalledTimes(2);
  });
});
