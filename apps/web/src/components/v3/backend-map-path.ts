// A smooth path from a source handle to a target handle that clears the cards between them by running along a
// lane (a y above or between card rows). It climbs to the lane inside the gap next to the source, within `turn`
// twice over, runs along the lane, and comes down inside the gap next to the target. Each change of height is an
// S-shaped cubic that leaves and arrives level, so there is no corner; the path has only M and C commands.
export function laneCurvePath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  laneY: number,
  turn: number,
): string {
  const point = (x: number, y: number) => `${round(x)},${round(y)}`;
  // Where the climb ends and the descent starts; they meet halfway when the endpoints are close.
  const midX = (sourceX + targetX) / 2;
  const up = Math.min(sourceX + 2 * turn, midX);
  const down = Math.max(targetX - 2 * turn, midX);
  const third = (down - up) / 3;
  return [
    `M ${point(sourceX, sourceY)}`,
    `C ${point((sourceX + up) / 2, sourceY)} ${point((sourceX + up) / 2, laneY)} ${point(up, laneY)}`,
    `C ${point(up + third, laneY)} ${point(down - third, laneY)} ${point(down, laneY)}`,
    `C ${point((down + targetX) / 2, laneY)} ${point((down + targetX) / 2, targetY)} ${point(targetX, targetY)}`,
  ].join(" ");
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
