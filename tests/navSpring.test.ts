import {describe, expect, it} from "vitest";
import {createNavSpring} from "../src/navSpring";

describe("navigation lens", () => {
  it("opens with one small overshoot, then sleeps at the original strong lens size", () => {
    const step = createNavSpring();
    const frames = Array.from({length: 24}, (_, i) => step(i * 16, 110, true, false));
    expect(frames[0].x).toBeLessThan(1);
    const peak = Math.max(...frames.map(f => f.x));
    expect(peak).toBeGreaterThan(1.07);
    expect(peak).toBeLessThan(1.11);
    expect(frames.at(-1)).toEqual({x: 1.06, y: 1.035, offset: 0, moving: false});
  });

  it("stretches more at speed and changes the trailing edge on reversal", () => {
    function drag(dx: number) {
      const step = createNavSpring();
      for (let i = 0; i < 24; i++) step(i * 16, 80, true, false);
      for (let i = 1; i < 8; i++) step(400 + i * 16, 80 + i * dx, true, true);
      const right = step(528, 80 + 8 * dx, true, true);
      for (let i = 1; i < 8; i++) step(528 + i * 16, 80 + (8 - i) * dx, true, true);
      const left = step(656, 80, true, true);
      expect(right.offset).toBeLessThan(0);
      expect(left.offset).toBeGreaterThan(0);
      expect(left.offset).toBeLessThan(5);
      return right;
    }
    const slow = drag(2), fast = drag(21);
    expect(fast.x).toBeGreaterThan(slow.x + .05);
    expect(fast.y).toBeLessThan(slow.y);
    expect(fast.x).toBeLessThan(1.18);
  });

  it("retains momentum across release and a new target, then converges", () => {
    const step = createNavSpring();
    for (let i = 0; i < 24; i++) step(i * 16, 110, true, false);
    const returning = step(384, 140, false, false);
    expect(returning.offset).toBeLessThan(-10);
    const redirected = step(400, 300, true, false);
    expect(300 + redirected.offset).toBeGreaterThan(140 + returning.offset);
    expect(300 + redirected.offset).toBeLessThan(220);
    for (let i = 1; i <= 24; i++) step(400 + i * 16, 300, true, false);
    expect(step(800, 300, true, false).moving).toBe(false);
  });

  it("keeps the same damping over the same elapsed time at 60 and 120 Hz", () => {
    const run = (hz: number) => {
      const step = createNavSpring();
      step(0, 60, true, false);
      for (let i = 1; i < hz / 10; i++) step(i * 1000 / hz, 60, true, false);
      return step(100, 60, true, false);
    };
    expect(run(60).x).toBeCloseTo(run(120).x, 6);
    expect(run(60).y).toBeCloseTo(run(120).y, 6);
  });
});
