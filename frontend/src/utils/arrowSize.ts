/** Arrow length used when a vector item has none: a fraction of the region's diagonal [m]. */
export function defaultArrowSize(points: readonly (readonly number[])[] | null | undefined): number {
  if (!points || points.length < 2) return 0.01;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
  }
  const diagonal = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return diagonal > 0 ? Number((diagonal / 15).toPrecision(2)) : 0.01;
}
