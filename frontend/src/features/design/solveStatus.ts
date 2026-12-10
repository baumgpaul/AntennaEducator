/**
 * Number of solved sweep points, whichever format the sweep is stored in.
 *
 * Sweeps run today land in `parameterStudy`. Older projects — including the
 * course examples (M1, M6, M8, M9) — keep a frequency sweep in `frequencySweep`
 * only; counting just `parameterStudy` showed those solved projects as
 * "Unsolved" in the Solver tab.
 */
export function sweepPointCount(
  parameterStudy: { results?: readonly unknown[] } | null | undefined,
  frequencySweep: { results?: readonly unknown[] } | null | undefined,
): number {
  const study = parameterStudy?.results?.length ?? 0;
  if (study > 0) return study;
  return frequencySweep?.results?.length ?? 0;
}
