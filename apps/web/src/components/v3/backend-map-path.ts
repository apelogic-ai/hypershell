// One smooth curve from a source handle to a target handle that bows through a lane (a y between card rows),
// so a path that must clear cards still has no corners: two cubic segments that leave level, cross the lane
// level halfway across, and arrive level. Only M and C commands.
export function laneCurvePath(sourceX: number, sourceY: number, targetX: number, targetY: number, laneY: number): string {
  const midX = (sourceX + targetX) / 2;
  const reach = Math.abs(targetX - sourceX) / 4;
  const point = (x: number, y: number) => `${round(x)},${round(y)}`;
  return [
    `M ${point(sourceX, sourceY)}`,
    `C ${point(sourceX + reach, sourceY)} ${point(midX - reach, laneY)} ${point(midX, laneY)}`,
    `C ${point(midX + reach, laneY)} ${point(targetX - reach, targetY)} ${point(targetX, targetY)}`,
  ].join(" ");
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
