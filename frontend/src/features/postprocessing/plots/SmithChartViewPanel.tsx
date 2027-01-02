/**
 * SmithChartViewPanel — wrapper that extracts impedance data from
 * frequency sweep or parameter study and renders SmithChart.
 */
import React from 'react';
import { SmithChart, type SmithChartPoint } from './SmithChart';
import type { SmithDataSource } from '@/types/plotDefinitions';
import type { FrequencySweepResult } from '@/types/api';
import type { ParameterStudyResult } from '@/types/parameterStudy';
import { formatSweepValue, sweepCurve, sweepCurveLabel } from '@/types/sweepCurves';
import { parseComplex } from '@/utils/complexNumber';
import type { MultiAntennaSolutionResponse } from '@/types/api';

// ============================================================================
// Helpers
// ============================================================================


function extractFromSweep(
  sweep: FrequencySweepResult,
  antennaIndex: number,
): SmithChartPoint[] {
  return sweep.results.map((result, i) => {
    const sol = result.antenna_solutions?.[antennaIndex];
    const z = parseComplex(sol?.input_impedance);
    const freqMHz = (sweep.frequencies[i] ?? result.frequency) / 1e6;
    return {
      zReal: z.real,
      zImag: z.imag,
      label: `${freqMHz.toFixed(1)} MHz`,
    };
  });
}

function extractFromParamStudy(
  study: ParameterStudyResult,
  antennaIndex: number,
  sweepPointIndex: number,
): SmithChartPoint[] {
  const { xVariable: varName, results } = sweepCurve(study, sweepPointIndex);
  return results.map((pr) => {
    const sol = (pr.solverResponse as MultiAntennaSolutionResponse | undefined)?.antenna_solutions?.[antennaIndex];
    const z = parseComplex(sol?.input_impedance);
    const xVal = varName ? (pr.point.values[varName] ?? 0) : 0;
    return {
      zReal: z.real,
      zImag: z.imag,
      label: varName ? `${varName} = ${formatSweepValue(xVal)}` : undefined,
    };
  });
}

// ============================================================================
// Component
// ============================================================================

export interface SmithChartViewPanelProps {
  dataSource: SmithDataSource;
  frequencySweep: FrequencySweepResult | null;
  parameterStudy: ParameterStudyResult | null;
  /** Selected sweep point: fixes the second variable of a two-variable sweep */
  sweepPointIndex?: number;
  antennaIndex?: number;
  z0?: number;
  title?: string;
  size?: number;
}

export const SmithChartViewPanel: React.FC<SmithChartViewPanelProps> = ({
  dataSource,
  frequencySweep,
  parameterStudy,
  sweepPointIndex = 0,
  antennaIndex = 0,
  z0 = 50,
  title,
  size,
}) => {
  let points: SmithChartPoint[] = [];
  let heading = title;
  // One locus per chart: a two-variable sweep is shown for the selected second value
  const twoVariables = (parameterStudy?.config?.sweepVariables?.length ?? 0) > 1;

  if (
    (dataSource === 'parameter-study' || twoVariables) &&
    parameterStudy &&
    parameterStudy.results.length > 0
  ) {
    points = extractFromParamStudy(parameterStudy, antennaIndex, sweepPointIndex);
    if (twoVariables) heading = sweepCurveLabel(title ?? 'Smith Chart', sweepCurve(parameterStudy, sweepPointIndex));
  } else if (frequencySweep && frequencySweep.results.length > 0) {
    points = extractFromSweep(frequencySweep, antennaIndex);
  }

  if (points.length === 0) {
    return (
      <div style={{ padding: 16, textAlign: 'center', color: '#999' }}>
        No data available
      </div>
    );
  }

  return (
    <SmithChart data={points} z0={z0} title={heading} size={size} vswrCircles={[1.5, 2, 3]} />
  );
};
