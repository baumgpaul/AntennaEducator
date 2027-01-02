import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AddCurveDialog from '../AddCurveDialog';
import type { ParameterStudyResult } from '@/types/parameterStudy';

const study = {
  config: {
    sweepVariables: [
      { variableName: 'freq', min: 1e8, max: 3e8, numPoints: 3, spacing: 'linear' },
      { variableName: 'len', min: 0.01, max: 1, numPoints: 3, spacing: 'logarithmic' },
    ],
  },
  gridPoints: [],
  results: [],
  totalTimeMs: 0,
} as ParameterStudyResult;

describe('AddCurveDialog, curve group', () => {
  it('adds one curve per value of the overlay variable', () => {
    const onAdd = vi.fn();
    render(
      <AddCurveDialog open onClose={vi.fn()} onAdd={onAdd} parameterStudy={study} existingTraceCount={0} hasPortData hasFarfieldData />,
    );
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByText('Single curves only')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Port Quantities'));
    fireEvent.click(screen.getByText('Re(Z)'));
    fireEvent.click(screen.getByText('Overlay: len'));
    fireEvent.click(screen.getByText('Add 3 Curves'));

    const overlays = onAdd.mock.calls[0][0].traces.map((t: { overlay: object }) => t.overlay);
    expect(overlays).toHaveLength(3);
    // Log spacing, as the sweep was computed
    [0.01, 0.1, 1].forEach((value, i) => {
      expect(overlays[i].variable).toBe('len');
      expect(overlays[i].value).toBeCloseTo(value, 9);
    });
  });
});
