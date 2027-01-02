/**
 * Curves of a parameter study. A line plot has one x-axis, so in a two-variable
 * sweep the other variable must be fixed: to the value a curve of a group stands
 * for, or to the selected sweep point.
 */
import type { ParameterPointResult, ParameterStudyResult } from './parameterStudy';
import type { PlotTrace } from './plotDefinitions';

export interface SweepCurve {
  xVariable: string;
  results: ParameterPointResult[];
  /** The variable held constant (two-variable sweeps only). */
  fixed?: { variable: string; value: number };
}

/** Compact value for labels: 200M, 0.4, 1.5e-4. */
export function formatSweepValue(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${Number((v / 1e9).toPrecision(4))}G`;
  if (abs >= 1e6) return `${Number((v / 1e6).toPrecision(4))}M`;
  return String(Number(v.toPrecision(4)));
}

export function sweepCurve(
  study: ParameterStudyResult,
  pointIndex: number,
  overlay?: PlotTrace['overlay'],
): SweepCurve {
  const names = study.config.sweepVariables.map((v) => v.variableName);
  if (names.length < 2) return { xVariable: names[0] ?? '', results: study.results };

  const variable = overlay && names.includes(overlay.variable) ? overlay.variable : names[1];
  const xVariable = names.find((n) => n !== variable) ?? names[0];
  const value =
    overlay?.variable === variable
      ? overlay.value
      : (study.results[pointIndex] ?? study.results[0])?.point.values[variable] ?? 0;
  const tolerance = 1e-9 * Math.max(Math.abs(value), 1e-30);
  return {
    xVariable,
    results: study.results.filter((r) => Math.abs(r.point.values[variable] - value) <= tolerance),
    fixed: { variable, value },
  };
}

/** Label of a trace, naming the value of the variable that is held constant. */
export function sweepCurveLabel(label: string, curve: SweepCurve): string {
  if (!curve.fixed) return label;
  const { variable, value } = curve.fixed;
  // Groups saved by older versions carry the value in the label
  const old = label.lastIndexOf(` (${variable}=`);
  return `${old >= 0 ? label.slice(0, old) : label} (${variable} = ${formatSweepValue(value)})`;
}
