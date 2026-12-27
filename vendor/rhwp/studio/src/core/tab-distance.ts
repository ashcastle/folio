// The renderer halves the stored tab distance before converting HWPUNIT to pixels.
// Paragraph tabs and the section default both follow this rule. Column spacing does not.
const TAB_UNITS_PER_POINT = 200;

export function tabDistance(points: number) {
  if (!Number.isFinite(points)) return 0;
  return Math.max(0, Math.min(0x7fffffff, Math.round(points * TAB_UNITS_PER_POINT)));
}

export function tabPoints(raw: number) {
  const points = raw / TAB_UNITS_PER_POINT;
  return Number.isInteger(points) ? points.toFixed(1) : String(points);
}
