import type { FrequencySweepResult, MultiAntennaSolutionResponse } from '@/types/api';
import type { ParameterStudyResult } from '@/types/parameterStudy';

/**
 * Frequency-sweep view of a parameter study, used by the frequency selector and
 * the plots: the first result at each frequency, in order of appearance.
 */
export function frequencySweepFromStudy(
  study: Pick<ParameterStudyResult, 'results'> | null | undefined,
): FrequencySweepResult | null {
  if (!study || study.results.length === 0) return null;
  const byFrequency = new Map<number, MultiAntennaSolutionResponse>();
  for (const point of study.results) {
    const response = point.solverResponse as MultiAntennaSolutionResponse;
    if (!byFrequency.has(response.frequency)) byFrequency.set(response.frequency, response);
  }
  const frequencies = [...byFrequency.keys()];
  return {
    frequencies,
    results: [...byFrequency.values()],
    completedCount: frequencies.length,
    totalCount: frequencies.length,
    isComplete: true,
    currentDistributions: [],
  };
}

/** A single solve as a one-point sweep, so that table and Smith chart can show it. */
export function singlePointSweep(
  result: MultiAntennaSolutionResponse | null | undefined,
): FrequencySweepResult | null {
  if (!result) return null;
  return {
    frequencies: [result.frequency],
    results: [result],
    completedCount: 1,
    totalCount: 1,
    isComplete: true,
    currentDistributions: [],
  };
}
