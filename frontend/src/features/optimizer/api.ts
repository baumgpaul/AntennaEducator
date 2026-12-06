/** Optimizer Lab client (solver service, /api/optimizer); part of the optimizer chunk. */
import { solverClient } from '@/api/client';

export type Scalar = number | string;

export interface ParamInfo {
  name: string;
  label: string;
  default: Scalar;
  kind: 'float' | 'int' | 'choice';
  lower: number | null;
  upper: number | null;
  choices: string[];
  help: string;
}

export interface AlgorithmInfo {
  key: string;
  label: string;
  description: string;
  multi_objective: boolean;
  params: ParamInfo[];
}

export interface KpiKindInfo {
  kind: string;
  label: string;
  params: string[];
}

export interface TransformInfo {
  key: string;
  label: string;
  formula: string;
  params: string[];
}

export interface BenchmarkInfo {
  key: string;
  label: string;
  description: string;
  lower: number;
  upper: number;
  kpis: string[];
  fixed_dim: number | null;
}

export interface TemplateInfo {
  key: string;
  name: string;
  description: string;
}

export interface Catalog {
  algorithms: AlgorithmInfo[];
  kpis: KpiKindInfo[];
  transforms: TransformInfo[];
  benchmarks: BenchmarkInfo[];
  templates: TemplateInfo[];
  limits: { max_evaluations: number; max_active_runs: number; async: boolean };
}

export interface KpiSpec {
  name: string;
  kind: string;
  element?: string | null;
  part?: 're' | 'im' | 'abs' | 's11_db' | 'vswr';
  z0?: number;
  theta?: number;
  phi?: number;
  plane?: 'phi' | 'theta';
  unit?: 'dB' | 'linear';
  point?: [number, number, number] | null;
  field?: 'E' | 'H';
}

export interface DesignVariable {
  name: string;
  expression: string;
  unit?: string;
  description?: string;
}

/** A PEEC project's design_state (only what the optimizer reads). */
export interface DesignState {
  elements: Array<Record<string, unknown> & { id: string; name: string; type: string }>;
  variables?: DesignVariable[];
  ground_plane?: boolean;
  [key: string]: unknown;
}

export type ProblemSpec =
  | {
      kind: 'peec';
      project_id?: string | null;
      project_name?: string;
      design: DesignState;
      frequency: string;
      kpis: KpiSpec[];
    }
  | { kind: 'benchmark'; function: string; dim: number };

export interface VariableSpec {
  name: string;
  lower: number;
  upper: number;
  start: number | null;
  fixed?: boolean;
}

export interface TermSpec {
  kpi: string;
  transform: string;
  weight: number;
  params: Record<string, number | null>;
  label?: string;
}

export interface StopSpec {
  max_evaluations: number | null;
  max_iterations?: number | null;
  max_seconds?: number | null;
  target_cost?: number | null;
  stagnation_iterations?: number | null;
  stagnation_tolerance?: number;
  min_diversity?: number | null;
}

export interface OptimizationSpec {
  name: string;
  problem: ProblemSpec;
  variables: VariableSpec[];
  cost: TermSpec[];
  optimizer: { algorithm: string; settings: Record<string, Scalar>; seed: number | null };
  stop: StopSpec;
}

export interface Template {
  key: string;
  name: string;
  description: string;
  design_state: DesignState;
  suggested: {
    frequency: string;
    variables: VariableSpec[];
    kpis: KpiSpec[];
    cost: TermSpec[];
    optimizer: OptimizationSpec['optimizer'];
    stop: StopSpec;
  };
}

/** One evaluated design. Non-finite numbers arrive as null. */
export interface Evaluation {
  id: number;
  iteration: number;
  values: Record<string, number>;
  kpis: Record<string, number | null>;
  terms: Array<number | null>;
  cost: number | null;
  error: string | null;
}

export interface IterationRecord {
  iteration: number;
  evaluations: number;
  best_cost: number | null;
  best_id: number | null;
  diversity: number;
  seconds: number;
  elapsed: number;
}

export type RunStatus = 'queued' | 'running' | 'stopped' | 'done' | 'failed';

export interface RunSummary {
  run_id: string;
  name: string;
  status: RunStatus;
  stale: boolean;
  stop_reason: string | null;
  error: string | null;
  problem: string;
  algorithm: string;
  evaluations: number;
  iterations: number;
  max_evaluations: number | null;
  best_cost: number | null;
  best_id: number | null;
  seconds: number;
  stop_requested: boolean;
  created_at: string;
  updated_at: string;
}

export interface RunDetail extends RunSummary {
  spec: OptimizationSpec;
}

export interface HistoryPage {
  run: RunSummary;
  evaluations: Evaluation[];
  iterations: IterationRecord[];
  pareto: number[];
  total_evaluations: number;
  more: boolean;
}

export interface EvaluateResult {
  values: Record<string, number>;
  kpis: Record<string, number | null>;
  terms: Array<number | null>;
  cost: number | null;
  error: string | null;
  seconds: number;
}

export interface SolutionResult extends Omit<EvaluateResult, 'error'> {
  frequency: number;
  /** Directivity [dBi], 360 values at 1 deg: xy from +x (phi), xz / yz from +z (theta) */
  patterns: { xy: number[]; xz: number[]; yz: number[] };
  design_state: DesignState;
  request: {
    frequency: number;
    antennas: Array<{
      antenna_id: string;
      nodes: number[][];
      edges: number[][];
      radii: number[];
    }>;
  };
  solution: {
    antenna_solutions: Array<{ antenna_id: string; branch_currents: unknown[] }>;
    [key: string]: unknown;
  };
}

const BASE = '/api/optimizer';

export async function getCatalog(): Promise<Catalog> {
  return (await solverClient.get(`${BASE}/catalog`)).data;
}

export async function getTemplate(key: string): Promise<Template> {
  return (await solverClient.get(`${BASE}/templates/${encodeURIComponent(key)}`)).data;
}

export async function evaluateDesign(
  spec: OptimizationSpec,
  values: Record<string, number> = {},
): Promise<EvaluateResult> {
  return (await solverClient.post(`${BASE}/evaluate`, { spec, values })).data;
}

export async function solveDesign(
  spec: OptimizationSpec,
  values: Record<string, number>,
): Promise<SolutionResult> {
  return (await solverClient.post(`${BASE}/solution`, { spec, values })).data;
}

export async function startRun(spec: OptimizationSpec): Promise<RunSummary> {
  return (await solverClient.post(`${BASE}/runs`, { spec })).data;
}

export async function listRuns(): Promise<RunSummary[]> {
  return (await solverClient.get(`${BASE}/runs`)).data;
}

export async function getRun(runId: string): Promise<RunDetail> {
  return (await solverClient.get(`${BASE}/runs/${runId}`)).data;
}

export async function getHistory(
  runId: string,
  since = 0,
  sinceIteration = 0,
): Promise<HistoryPage> {
  return (
    await solverClient.get(`${BASE}/runs/${runId}/history`, {
      params: { since, since_iteration: sinceIteration },
    })
  ).data;
}

export async function stopRun(runId: string): Promise<RunSummary> {
  return (await solverClient.post(`${BASE}/runs/${runId}/stop`)).data;
}

export async function resumeRun(runId: string, extraEvaluations: number): Promise<RunSummary> {
  return (
    await solverClient.post(`${BASE}/runs/${runId}/resume`, {
      extra_evaluations: extraEvaluations,
    })
  ).data;
}

export async function deleteRun(runId: string): Promise<void> {
  await solverClient.delete(`${BASE}/runs/${runId}`);
}

/** The server's error text (FastAPI `detail`), else the error's own message. */
export function errorText(err: unknown): string {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string };
  const d = e?.response?.data?.detail;
  if (typeof d === 'string') return d;
  if (d && typeof d === 'object' && 'message' in d) return String((d as { message: unknown }).message);
  return e?.message ?? String(err);
}
