import { describe, expect, it } from "vitest";

import { laneCurvePath } from "./backend-map-path";

// Every command letter in an SVG path, in order.
const commands = (path: string) => path.match(/[A-Za-z]/gu) ?? [];

function numbers(path: string): number[] {
  return (path.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

describe("laneCurvePath", () => {
  it("is one smooth curve: a move and two cubic segments, never a straight run or a corner", () => {
    for (const [source, target, lane] of [
      [{ x: 10, y: 300 }, { x: 400, y: 120 }, 40],
      [{ x: 10, y: 60 }, { x: 400, y: 300 }, 250],
      [{ x: 200, y: 200 }, { x: 260, y: 200 }, 8],
    ] as const) {
      const path = laneCurvePath(source.x, source.y, target.x, target.y, lane);
      expect(commands(path)).toEqual(["M", "C", "C"]);
      expect(path).not.toMatch(/[LlQqHhVvSsTtAaZz]/u);
    }
  });

  it("starts at the source, passes through the lane between them, and ends at the target", () => {
    const path = laneCurvePath(10, 300, 410, 120, 40);
    const values = numbers(path);
    expect(values.slice(0, 2)).toEqual([10, 300]);
    // The first segment ends at the lane, halfway across.
    expect(values.slice(6, 8)).toEqual([210, 40]);
    expect(values.slice(-2)).toEqual([410, 120]);
  });

  it("leaves and arrives level, so the arrowhead points into the card", () => {
    const values = numbers(laneCurvePath(10, 300, 410, 120, 40));
    // First control point is level with the source; last control point is level with the target.
    expect(values[3]).toBe(300);
    expect(values[13]).toBe(120);
  });
});
