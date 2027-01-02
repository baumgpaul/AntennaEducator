import { describe, expect, it } from 'vitest';
import { extractPortTraceData } from './plotDataExtractors';
import type { PlotTrace } from './plotDefinitions';
import type { ParameterStudyResult, SweepVariable } from './parameterStudy';
import { formatSweepValue, sweepCurve, sweepCurveLabel } from './sweepCurves';

const freqs = [200e6, 300e6, 400e6];
const lengths = [0.4, 0.5];
const variable = (variableName: string, v: number[]): SweepVariable =>
  ({ variableName, min: v[0], max: v[v.length - 1], numPoints: v.length, spacing: 'linear' });

/** R = f[MHz] + length, so each point is recognisable. */
const study = {
  config: { sweepVariables: [variable('freq', freqs), variable('len', lengths)] },
  gridPoints: [],
  totalTimeMs: 1,
  results: freqs.flatMap((f, i) =>
    lengths.map((l, j) => ({
      point: { values: { freq: f, len: l }, indices: [i, j] },
      converged: true,
      solverResponse: { frequency: f, antenna_solutions: [{ input_impedance: { real: f / 1e6 + l, imag: 0 } }] },
    }))),
} as unknown as ParameterStudyResult;

const trace = (overlay?: PlotTrace['overlay']): PlotTrace => ({
  id: 't', label: 'R', color: '#000', lineStyle: 'solid', yAxisId: 'left',
  quantity: { source: 'port', quantity: 'impedance_real' }, overlay,
});
const data = (pointIndex: number, overlay?: PlotTrace['overlay']) =>
  extractPortTraceData(trace(overlay), null, study, undefined, undefined, null, pointIndex);

describe('curves of a two-variable sweep', () => {
  it('each curve of a group has its own value', () => {
    expect(data(0, { variable: 'len', value: 0.4 })).toEqual(freqs.map((x) => ({ x, y: x / 1e6 + 0.4 })));
    expect(data(0, { variable: 'len', value: 0.5 })).toEqual(freqs.map((x) => ({ x, y: x / 1e6 + 0.5 })));
  });
  it('a curve per frequency runs over the other variable', () => {
    expect(data(0, { variable: 'freq', value: 300e6 })).toEqual(lengths.map((x) => ({ x, y: 300 + x })));
  });
  it('a single curve follows the selected sweep point', () => {
    expect(data(0).map((p) => p.y)).toEqual([200.4, 300.4, 400.4]);
    expect(data(3).map((p) => p.y)).toEqual([200.5, 300.5, 400.5]);
  });
  it('names the fixed value, also for labels of older projects', () => {
    const curve = sweepCurve(study, 1);
    expect(sweepCurveLabel('R', curve)).toBe('R (len = 0.5)');
    expect(sweepCurveLabel('R (len=500m)', curve)).toBe('R (len = 0.5)');
    expect(formatSweepValue(0.4)).toBe('0.4');
    expect(formatSweepValue(250e6)).toBe('250M');
  });
  it('leaves a one-variable sweep alone', () => {
    const one = { ...study, config: { sweepVariables: [variable('freq', freqs)] } };
    expect(sweepCurve(one, 0)).toEqual({ xVariable: 'freq', results: study.results });
  });
});
