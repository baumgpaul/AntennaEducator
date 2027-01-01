import type { Dispatch } from '@reduxjs/toolkit';
import type { MultiAntennaSolutionResponse } from '@/types/api';
import { showWarning } from './uiSlice';

/**
 * Show the solver's model-validity warnings (e.g. a wire fed against ground)
 * as notifications. Pass the same `shown` set across a sweep or parameter
 * study so each warning appears once, not once per frequency. The solver knows
 * antennas only by id; with `elements` the warning shows their names.
 */
export function notifySolverWarnings(
  dispatch: Dispatch,
  response: Pick<MultiAntennaSolutionResponse, 'warnings'>,
  shown: Set<string> = new Set(),
  elements: ReadonlyArray<{ id: string; name: string }> = [],
): void {
  for (const warning of response.warnings ?? []) {
    if (shown.has(warning)) continue;
    shown.add(warning);
    const element = elements.find((el) => warning.startsWith(`${el.id}:`));
    const text = element?.name ? element.name + warning.slice(element.id.length) : warning;
    dispatch(showWarning(text, 15000));
  }
}
