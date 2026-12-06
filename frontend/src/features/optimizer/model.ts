/**
 * Optimizer Lab: building a spec (from a template, a PEEC project or a
 * benchmark), the cost transforms (same as optlab, for the curve previews),
 * and analysis of a run's evaluations (ranking, distinct optima).
 */
import type {
  BenchmarkInfo,
  Catalog,
  DesignState,
  Evaluation,
  KpiSpec,
  OptimizationSpec,
  Scalar,
  SolutionResult,
  Template,
  TermSpec,
  VariableSpec,
} from './api';

const NUMBER = /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i;

/** Design variables with a plain number (not derived from others): the candidates. */
export function variableCandidates(design: DesignState): Array<{ name: string; value: number; unit: string }> {
  return (design.variables ?? [])
    .filter((v) => NUMBER.test(v.expression))
    .map((v) => ({ name: v.name, value: Number(v.expression), unit: v.unit ?? '' }));
}

/** A default range around a nominal value: +-20 % (or +-1 around 0). */
export function defaultRange(value: number): [number, number] {
  if (value === 0) return [-1, 1];
  const d = Math.abs(value) * 0.2;
  return [value - d, value + d];
}

export function defaultSettings(catalog: Catalog, algorithm: string): Record<string, Scalar> {
  const info = catalog.algorithms.find((a) => a.key === algorithm);
  return Object.fromEntries((info?.params ?? []).map((p) => [p.name, p.default]));
}

export function specFromTemplate(t: Template): OptimizationSpec {
  const s = t.suggested;
  return {
    name: t.name,
    problem: {
      kind: 'peec',
      project_id: null,
      project_name: t.name,
      design: t.design_state,
      frequency: s.frequency,
      kpis: s.kpis,
    },
    variables: s.variables.map((v) => ({ ...v })),
    cost: s.cost.map((c) => ({ ...c, params: { ...c.params } })),
    optimizer: { ...s.optimizer, settings: { ...s.optimizer.settings } },
    stop: { ...s.stop },
  };
}

/** The first fed element (a source), for the default impedance KPI. */
export function fedElements(design: DesignState): Array<{ id: string; name: string }> {
  return design.elements
    .filter((e) => Array.isArray(e.sources) && (e.sources as unknown[]).length > 0)
    .map((e) => ({ id: e.id, name: e.name }));
}

export function specFromProject(
  design: DesignState,
  projectId: string | null,
  projectName: string,
): OptimizationSpec {
  const candidates = variableCandidates(design);
  const fed = fedElements(design);
  const kpis: KpiSpec[] = [
    { name: 'D_front', kind: 'directivity', theta: 90, phi: 0, unit: 'dB' },
  ];
  if (fed.length) {
    kpis.push({ name: 'Z_re', kind: 'impedance', element: fed[0].id, part: 're' });
    kpis.push({ name: 'Z_im', kind: 'impedance', element: fed[0].id, part: 'im' });
  }
  const hasFreq = candidates.some((c) => c.name === 'freq');
  const variables: VariableSpec[] = candidates
    .filter((c) => c.name !== 'freq')
    .slice(0, 1)
    .map((c) => {
      const [lower, upper] = defaultRange(c.value);
      return { name: c.name, lower, upper, start: c.value };
    });
  return {
    name: `Optimize ${projectName}`,
    problem: {
      kind: 'peec',
      project_id: projectId,
      project_name: projectName,
      design,
      frequency: hasFreq ? 'freq' : '300e6',
      kpis,
    },
    variables,
    cost: [{ kpi: 'D_front', transform: 'maximize', weight: 1, params: {} }],
    optimizer: { algorithm: 'de', settings: {}, seed: null },
    stop: { max_evaluations: 300, stagnation_iterations: 15 },
  };
}

export function specFromBenchmark(b: BenchmarkInfo, dim: number): OptimizationSpec {
  const n = b.fixed_dim ?? dim;
  return {
    name: b.label,
    problem: { kind: 'benchmark', function: b.key, dim: n },
    variables: Array.from({ length: n }, (_, i) => ({
      name: `x${i + 1}`,
      lower: b.lower,
      upper: b.upper,
      start: null,
    })),
    cost: b.kpis.map((k) => ({ kpi: k, transform: 'minimize', weight: 1, params: {} })),
    optimizer: { algorithm: b.kpis.length > 1 ? 'nsga2' : 'de', settings: {}, seed: null },
    stop: { max_evaluations: 1000 },
  };
}

/** Names the cost terms can use. */
export function kpiNames(spec: OptimizationSpec, catalog: Catalog | null): string[] {
  if (spec.problem.kind === 'peec') return spec.problem.kpis.map((k) => k.name);
  const fn = spec.problem.function;
  return catalog?.benchmarks.find((b) => b.key === fn)?.kpis ?? ['f'];
}

/** Variables a run can change (all design variables with a plain number). */
export function variableNames(spec: OptimizationSpec): string[] {
  if (spec.problem.kind === 'benchmark')
    return Array.from({ length: spec.problem.dim }, (_, i) => `x${i + 1}`);
  return variableCandidates(spec.problem.design).map((c) => c.name);
}

// --- cost transforms (optlab/cost.py) ------------------------------------------

const LN9 = Math.log(9);

function sigmoid(x: number, x10: number, x90: number): number {
  if (x10 === x90) return NaN;
  const c = 0.5 * (x10 + x90);
  const a = (2 * LN9) / (x90 - x10);
  const z = -a * (x - c);
  return z > 700 ? 0 : 1 / (1 + Math.exp(z));
}

/** T(x) of a cost term (before its weight). NaN if a needed parameter is missing. */
export function transformValue(kind: string, x: number, p: Record<string, number | null>): number {
  const need = (k: string) => (p[k] === null || p[k] === undefined ? NaN : (p[k] as number));
  switch (kind) {
    case 'minimize':
      return x;
    case 'maximize':
      return -x;
    case 'target':
      return Math.abs(x - need('target')) ** (p.power ?? 1);
    case 'window': {
      const lo = p.lower, hi = p.upper;
      if (lo !== null && lo !== undefined && x < lo) return lo - x;
      if (hi !== null && hi !== undefined && x > hi) return x - hi;
      return 0;
    }
    case 'sigmoid':
      return sigmoid(x, need('x10'), need('x90'));
    case 'band':
      return 2 - sigmoid(x, need('lo10'), need('lo90')) - sigmoid(x, need('hi10'), need('hi90'));
    default:
      return NaN;
  }
}

/** An x range that shows a term's interesting part (around its parameters and a value). */
export function transformRange(term: TermSpec, value: number | null | undefined): [number, number] {
  const pts = Object.values(term.params).filter((v): v is number => typeof v === 'number');
  if (typeof value === 'number' && Number.isFinite(value)) pts.push(value);
  if (!pts.length) return [-1, 1];
  let lo = Math.min(...pts), hi = Math.max(...pts);
  const span = hi - lo || Math.max(1, Math.abs(lo));
  lo -= 0.4 * span;
  hi += 0.4 * span;
  return [lo, hi];
}

export function curve(term: TermSpec, range: [number, number], n = 121): Array<{ x: number; y: number }> {
  const [a, b] = range;
  return Array.from({ length: n }, (_, i) => {
    const x = a + ((b - a) * i) / (n - 1);
    return { x, y: term.weight * transformValue(term.transform, x, term.params) };
  });
}

// --- analysis of a run ---------------------------------------------------------

export function ranked(evaluations: Evaluation[]): Evaluation[] {
  return evaluations
    .filter((e) => e.cost !== null && !e.error)
    .sort((a, b) => (a.cost as number) - (b.cost as number) || a.id - b.id);
}

/** Position of a design in the unit cube of the free variables. */
export function unitPoint(e: Evaluation, variables: VariableSpec[]): number[] {
  return variables
    .filter((v) => !v.fixed)
    .map((v) => (v.upper === v.lower ? 0 : (e.values[v.name] - v.lower) / (v.upper - v.lower)));
}

export interface Optimum {
  best: Evaluation;
  members: number;
}

/**
 * Distinct optima: the best design, then the next best one farther than
 * `radius` (share of the unit cube's diagonal) from every optimum so far, and
 * so on, among the best `pool` designs. Members: designs of the pool nearest
 * to each optimum.
 */
export function distinctOptima(
  evaluations: Evaluation[],
  variables: VariableSpec[],
  radius = 0.1,
  pool = 200,
  max = 8,
): Optimum[] {
  const top = ranked(evaluations).slice(0, pool);
  if (!top.length) return [];
  const dim = Math.max(1, variables.filter((v) => !v.fixed).length);
  const r = radius * Math.sqrt(dim);
  const pts = top.map((e) => unitPoint(e, variables));
  const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, ai, i) => s + (ai - b[i]) ** 2, 0));
  const centers: number[] = [];
  for (let i = 0; i < top.length && centers.length < max; i++) {
    if (centers.every((c) => dist(pts[c], pts[i]) > r)) centers.push(i);
  }
  const members = centers.map(() => 0);
  pts.forEach((p) => {
    let k = 0;
    centers.forEach((c, j) => {
      if (dist(pts[c], p) < dist(pts[centers[k]], p)) k = j;
    });
    members[k] += 1;
  });
  return centers.map((c, j) => ({ best: top[c], members: members[j] }));
}

/** Non-dominated designs for two KPIs, each minimised or maximised. */
export function paretoFront(
  evaluations: Evaluation[],
  kx: string,
  ky: string,
  maxX: boolean,
  maxY: boolean,
): Evaluation[] {
  const ok = evaluations.filter(
    (e) => typeof e.kpis[kx] === 'number' && typeof e.kpis[ky] === 'number' && !e.error,
  );
  const sx = maxX ? -1 : 1, sy = maxY ? -1 : 1;
  const sorted = [...ok].sort(
    (a, b) => sx * ((a.kpis[kx] as number) - (b.kpis[kx] as number)) || sy * ((a.kpis[ky] as number) - (b.kpis[ky] as number)),
  );
  const front: Evaluation[] = [];
  let bestY = Infinity;
  for (const e of sorted) {
    const y = sy * (e.kpis[ky] as number);
    if (y < bestY) {
      front.push(e);
      bestY = y;
    }
  }
  return front;
}

/** Problems in a spec the user should fix before starting (empty: ready). */
export function specIssues(spec: OptimizationSpec, catalog: Catalog | null): string[] {
  const issues: string[] = [];
  const names = new Set(variableNames(spec));
  if (!spec.variables.length) issues.push('Choose at least one design variable.');
  for (const v of spec.variables) {
    if (!names.has(v.name)) issues.push(`Variable ${v.name} is not in the design.`);
    if (!(v.upper > v.lower)) issues.push(`${v.name}: the upper bound must be above the lower bound.`);
    if (v.start !== null && (v.start < v.lower || v.start > v.upper))
      issues.push(`${v.name}: the start value is outside the range.`);
  }
  if (spec.problem.kind === 'peec') {
    const k = spec.problem.kpis.map((x) => x.name);
    if (!k.length) issues.push('Define at least one KPI.');
    if (new Set(k).size !== k.length) issues.push('KPI names must be unique.');
    k.forEach((n) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) issues.push(`KPI name "${n}" is not an identifier.`);
    });
  }
  const kn = new Set(kpiNames(spec, catalog));
  if (!spec.cost.length) issues.push('The cost function needs at least one term.');
  spec.cost.forEach((t) => {
    if (!kn.has(t.kpi)) issues.push(`Cost term uses the unknown KPI ${t.kpi}.`);
    const needs = catalog?.transforms.find((x) => x.key === t.transform)?.params ?? [];
    const required = t.transform === 'window' ? [] : needs.filter((p) => p !== 'power');
    required.forEach((p) => {
      if (typeof t.params[p] !== 'number') issues.push(`${t.kpi}: set ${p} of the ${t.transform} transform.`);
    });
    if (t.transform === 'window' && typeof t.params.lower !== 'number' && typeof t.params.upper !== 'number')
      issues.push(`${t.kpi}: a window needs a lower or an upper limit.`);
  });
  if (!spec.stop.max_evaluations) issues.push('Set an evaluation budget.');
  return issues;
}

/** Start values where given, else the middle of the range (what "Evaluate" shows). */
export function startValues(spec: OptimizationSpec): Record<string, number> {
  return Object.fromEntries(spec.variables.map((v) => [v.name, v.start ?? 0.5 * (v.lower + v.upper)]));
}

/** The saved design with the optimised values and the rebuilt meshes: a normal PEEC project. */
export function designWithValues(spec: OptimizationSpec, sol: SolutionResult, values: Record<string, number>): DesignState {
  if (spec.problem.kind !== 'peec') throw new Error('not a PEEC problem');
  const original = spec.problem.design;
  const rebuilt = new Map(sol.design_state.elements.map((e) => [e.id, e]));
  return {
    ...original,
    variables: (original.variables ?? []).map((v) => (v.name in values ? { ...v, expression: String(values[v.name]) } : v)),
    elements: original.elements.map((e) => rebuilt.get(e.id) ?? e),
  };
}
