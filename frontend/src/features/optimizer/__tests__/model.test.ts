import { describe, expect, it } from 'vitest';
import type { Catalog, DesignState, Evaluation, OptimizationSpec } from '../api';
import {
  distinctOptima,
  paretoFront,
  ranked,
  specFromBenchmark,
  specFromProject,
  specIssues,
  transformValue,
  variableCandidates,
} from '../model';

const catalog = {
  algorithms: [],
  kpis: [],
  transforms: [
    { key: 'minimize', label: '', formula: '', params: [] },
    { key: 'maximize', label: '', formula: '', params: [] },
    { key: 'target', label: '', formula: '', params: ['target', 'power'] },
    { key: 'window', label: '', formula: '', params: ['lower', 'upper'] },
    { key: 'sigmoid', label: '', formula: '', params: ['x10', 'x90'] },
    { key: 'band', label: '', formula: '', params: ['lo10', 'lo90', 'hi90', 'hi10'] },
  ],
  benchmarks: [
    { key: 'zdt1', label: 'ZDT1', description: '', lower: 0, upper: 1, kpis: ['f1', 'f2'], fixed_dim: null },
  ],
  templates: [],
  limits: { max_evaluations: 20000, max_active_runs: 2, async: true },
} as Catalog;

const design: DesignState = {
  elements: [
    { id: 'element_0', name: 'R', type: 'dipole', sources: [] },
    { id: 'element_1', name: 'D', type: 'dipole', sources: [{ type: 'voltage' }] },
  ],
  variables: [
    { name: 'freq', expression: '300e6' },
    { name: 'wavelength', expression: 'C_0 / freq' },
    { name: 'L', expression: '0.47' },
    { name: 'neg', expression: '-2.5e-3' },
  ],
};

function ev(id: number, cost: number | null, values: Record<string, number>, kpis = {}): Evaluation {
  return { id, iteration: 1, values, kpis, terms: [cost], cost, error: cost === null ? 'x' : null };
}

describe('optimizer model', () => {
  it('offers plain-number variables only', () => {
    expect(variableCandidates(design).map((c) => c.name)).toEqual(['freq', 'L', 'neg']);
  });

  it('builds a project spec with impedance KPIs of the fed element', () => {
    const s = specFromProject(design, 'p1', 'Yagi');
    expect(s.problem.kind).toBe('peec');
    if (s.problem.kind !== 'peec') return;
    expect(s.problem.frequency).toBe('freq');
    expect(s.problem.kpis.find((k) => k.name === 'Z_re')?.element).toBe('element_1');
    expect(s.variables.map((v) => [v.name, v.start])).toEqual([['L', 0.47]]);
    expect(s.variables[0].lower).toBeCloseTo(0.376, 12);
    expect(s.variables[0].upper).toBeCloseTo(0.564, 12);
    expect(specIssues(s, catalog)).toEqual([]);
  });

  it('builds a benchmark spec, multi-objective -> NSGA-II', () => {
    const s = specFromBenchmark(catalog.benchmarks[0], 3);
    expect(s.variables.map((v) => v.name)).toEqual(['x1', 'x2', 'x3']);
    expect(s.optimizer.algorithm).toBe('nsga2');
    expect(s.cost.map((c) => c.kpi)).toEqual(['f1', 'f2']);
  });

  it('transforms match optlab', () => {
    expect(transformValue('maximize', 3, {})).toBe(-3);
    expect(transformValue('target', 3, { target: 1, power: 2 })).toBe(4);
    expect(transformValue('window', 3, { lower: 5 })).toBe(2);
    expect(transformValue('window', 7, { lower: 5, upper: 6 })).toBe(1);
    expect(transformValue('window', 5.5, { lower: 5, upper: 6 })).toBe(0);
    expect(transformValue('sigmoid', 10, { x10: 10, x90: 20 })).toBeCloseTo(0.1, 12);
    expect(transformValue('sigmoid', 20, { x10: 10, x90: 20 })).toBeCloseTo(0.9, 12);
    expect(transformValue('band', 42, { lo10: 30, lo90: 35, hi90: 50, hi10: 55 })).toBeLessThan(0.03);
    expect(transformValue('band', 20, { lo10: 30, lo90: 35, hi90: 50, hi10: 55 })).toBeGreaterThan(0.99);
    expect(transformValue('sigmoid', 1, { x10: 1 })).toBeNaN();
  });

  it('reports what blocks a run', () => {
    const s = specFromProject(design, null, 'P') as OptimizationSpec;
    s.variables[0].start = 5;
    s.cost = [{ kpi: 'D_front', transform: 'band', weight: 1, params: { lo10: 1 } }];
    const issues = specIssues(s, catalog);
    expect(issues).toContain('L: the start value is outside the range.');
    expect(issues).toContain('D_front: set lo90 of the band transform.');
  });

  it('ranks, finds distinct optima and the Pareto front', () => {
    const vars = [
      { name: 'x', lower: 0, upper: 1, start: null },
      { name: 'y', lower: 0, upper: 1, start: null },
    ];
    const evals = [
      ev(0, 1.0, { x: 0.1, y: 0.1 }),
      ev(1, 0.5, { x: 0.12, y: 0.1 }),
      ev(2, null, { x: 0.5, y: 0.5 }),
      ev(3, 0.6, { x: 0.9, y: 0.9 }),
      ev(4, 0.7, { x: 0.88, y: 0.9 }),
    ];
    expect(ranked(evals).map((e) => e.id)).toEqual([1, 3, 4, 0]);
    const optima = distinctOptima(evals, vars, 0.1);
    expect(optima.map((o) => [o.best.id, o.members])).toEqual([
      [1, 2],
      [3, 2],
    ]);
    const kp = [
      ev(0, 1, {}, { a: 1, b: 1 }),
      ev(1, 1, {}, { a: 2, b: 0.5 }),
      ev(2, 1, {}, { a: 2, b: 2 }),
      ev(3, 1, {}, { a: 3, b: 0.1 }),
    ];
    expect(paretoFront(kp, 'a', 'b', false, false).map((e) => e.id)).toEqual([0, 1, 3]);
    expect(paretoFront(kp, 'a', 'b', true, true).map((e) => e.id)).toEqual([3, 2]);
  });
});
