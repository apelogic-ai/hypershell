import { describe, expect, it } from "vitest";

import { laneCurvePath } from "./backend-map-path";

// Every command letter in an SVG path, in order.
const commands = (path: string) => path.match(/[A-Za-z]/gu) ?? [];

function numbers(path: string): number[] {
  return (path.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

// Points along the path's cubic segments, for checking where the curve goes.
function samples(path: string): Array<{ x: number; y: number }> {
  const values = numbers(path);
  const points: Array<{ x: number; y: number }> = [];
  let start = { x: values[0]!, y: values[1]! };
  for (let index = 2; index + 5 < values.length; index += 6) {
    const [c1x, c1y, c2x, c2y, ex, ey] = values.slice(index, index + 6) as [number, number, number, number, number, number];
    for (let step = 0; step <= 20; step += 1) {
      const t = step / 20;
      const u = 1 - t;
      points.push({
        x: u ** 3 * start.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t ** 3 * ex,
        y: u ** 3 * start.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t ** 3 * ey,
      });
    }
    start = { x: ex, y: ey };
  }
  return points;
}

describe("laneCurvePath", () => {
  it("is made only of a move and cubic curves, never a straight segment or a corner", () => {
    for (const [source, target, lane] of [
      [{ x: 10, y: 300 }, { x: 400, y: 120 }, 8],
      [{ x: 10, y: 60 }, { x: 400, y: 300 }, 250],
      [{ x: 200, y: 200 }, { x: 260, y: 200 }, 8],
    ] as const) {
      const path = laneCurvePath(source.x, source.y, target.x, target.y, lane, 12);
      expect(commands(path)).toEqual(["M", "C", "C", "C"]);
      expect(path).not.toMatch(/[LlQqHhVvSsTtAaZz]/u);
    }
  });

  it("starts at the source, ends at the target, and leaves and arrives level", () => {
    const values = numbers(laneCurvePath(10, 300, 410, 120, 8, 12));
    expect(values.slice(0, 2)).toEqual([10, 300]);
    expect(values[3]).toBe(300);
    expect(values.slice(-2)).toEqual([410, 120]);
    expect(values.at(-3)).toBe(120);
  });

  it("climbs to the lane within the turn room, runs along it, and comes down within the turn room", () => {
    // Cards sit between x 34 and 386 and below y 20; the lane is above them at y 8.
    const path = laneCurvePath(10, 300, 410, 120, 8, 12);
    for (const point of samples(path)) {
      const overCards = point.x > 34 && point.x < 386;
      if (overCards) expect(point.y, `x ${point.x.toFixed(1)}`).toBeLessThanOrEqual(8.01);
    }
  });
});
