import { describe, it, expect } from "vitest";
import { createRecognitionSession } from "../src/ocrSession";

describe("screenshot recognition editor generation", () => {
  it("rejects a late result when leaving the editor and starting a new run", async () => {
    const oldEditor = createRecognitionSession();
    const oldResult = oldEditor.begin();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let newDraft = "";
    const asyncRecognition = pending.then(() => { if (oldResult()) newDraft = "3.02"; });
    oldEditor.invalidate();
    const nextEditor = createRecognitionSession();
    const nextResult = nextEditor.begin();
    release();
    await asyncRecognition;
    expect(newDraft).toBe("");
    expect(nextResult()).toBe(true);
  });
  it("cancels a batch and allows selecting the same files again", () => {
    const session = createRecognitionSession();
    const first = session.begin();
    session.invalidate();
    const second = session.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
  it("invalidates superseded recognition without cancelling the newer batch", () => {
    const session = createRecognitionSession();
    const stale = session.begin(), latest = session.begin();
    expect(stale()).toBe(false);
    expect(latest()).toBe(true);
  });
});