import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import authReducer from '@/store/authSlice';
import type { Catalog, Evaluation, Template } from '../api';

const api = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  getTemplate: vi.fn(),
  listRuns: vi.fn(),
  startRun: vi.fn(),
  getRun: vi.fn(),
  getHistory: vi.fn(),
  evaluateDesign: vi.fn(),
  solveDesign: vi.fn(),
  stopRun: vi.fn(),
  resumeRun: vi.fn(),
  deleteRun: vi.fn(),
}));
const allowed = vi.hoisted(() => ({ value: true }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));
vi.mock('@/api/projects', () => ({ getProjects: vi.fn().mockResolvedValue([]), getProject: vi.fn(), createProject: vi.fn() }));
vi.mock('@/config/features', () => ({ canUseOptimizer: () => allowed.value, FEATURE_OPTIMIZER: true }));

import OptimizerLabPage from '../OptimizerLabPage';

const CATALOG: Catalog = {
  algorithms: [
    {
      key: 'de',
      label: 'Differential evolution',
      description: 'Population method',
      multi_objective: false,
      params: [{ name: 'population', label: 'Population size', default: 15, kind: 'int', lower: 4, upper: 500, choices: [], help: '' }],
    },
  ],
  kpis: [
    { kind: 'directivity', label: 'Directivity in a direction', params: ['theta', 'phi', 'unit'] },
    { kind: 'impedance', label: 'Feed impedance', params: ['element', 'part', 'z0'] },
  ],
  transforms: [
    { key: 'maximize', label: 'Maximize', formula: '-w x', params: [] },
    { key: 'window', label: 'Stay in a window', formula: '', params: ['lower', 'upper'] },
  ],
  benchmarks: [],
  templates: [{ key: 'yagi3', name: 'Yagi-Uda, 3 elements', description: 'Three dipoles' }],
  limits: { max_evaluations: 20000, max_active_runs: 2, async: true },
};

const TEMPLATE: Template = {
  key: 'yagi3',
  name: 'Yagi-Uda, 3 elements',
  description: '',
  design_state: {
    elements: [{ id: 'element_1', name: 'Driven', type: 'dipole', sources: [{}] }],
    variables: [
      { name: 'freq', expression: '300e6' },
      { name: 'L_d', expression: '0.47' },
      { name: 'd_r', expression: '0.2' },
    ],
  },
  suggested: {
    frequency: 'freq',
    variables: [{ name: 'L_d', lower: 0.4, upper: 0.55, start: 0.47 }],
    kpis: [{ name: 'D_front', kind: 'directivity', theta: 90, phi: 0, unit: 'dB' }],
    cost: [{ kpi: 'D_front', transform: 'maximize', weight: 1, params: {} }],
    optimizer: { algorithm: 'de', settings: { population: 15 }, seed: 1 },
    stop: { max_evaluations: 450 },
  },
};

const RUN = {
  run_id: 'r1',
  name: 'Yagi run',
  status: 'done' as const,
  stale: false,
  stop_reason: 'evaluation budget used',
  error: null,
  problem: 'Yagi',
  algorithm: 'de',
  evaluations: 3,
  iterations: 1,
  max_evaluations: 3,
  best_cost: -7.5,
  best_id: 1,
  seconds: 1.2,
  stop_requested: false,
  created_at: '2026-12-06T10:00:00Z',
  updated_at: '2026-12-06T10:01:00Z',
};

const ev = (id: number, cost: number | null, L: number, D: number): Evaluation => ({
  id,
  iteration: 1,
  values: { L_d: L },
  kpis: { D_front: D },
  terms: [cost],
  cost,
  error: cost === null ? 'failed' : null,
});

function render(path = '/optimizer') {
  const store = configureStore({ reducer: { auth: authReducer } });
  return rtlRender(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/optimizer" element={<OptimizerLabPage />} />
          <Route path="/" element={<div>home</div>} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('OptimizerLabPage', () => {
  beforeEach(() => {
    allowed.value = true;
    Object.values(api).forEach((f) => f.mockReset());
    api.getCatalog.mockResolvedValue(CATALOG);
    api.listRuns.mockResolvedValue([]);
    api.getTemplate.mockResolvedValue(TEMPLATE);
  });

  it('sends everyone else home', () => {
    allowed.value = false;
    render();
    expect(screen.getByText('home')).toBeInTheDocument();
    expect(api.getCatalog).not.toHaveBeenCalled();
  });

  it('sets up a run from a template and starts it', async () => {
    api.startRun.mockResolvedValue({ ...RUN, status: 'queued' });
    api.getRun.mockReturnValue(new Promise(() => undefined));
    api.getHistory.mockReturnValue(new Promise(() => undefined));
    render();
    fireEvent.click(await screen.findByText('Yagi-Uda, 3 elements'));
    // Variables tab: plain-number design variables, L_d ticked with its range
    expect(await screen.findByRole('checkbox', { name: 'optimise L_d' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'optimise d_r' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'optimise d_r' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Optimizer' }));
    expect(screen.getByText('Population method')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(api.startRun).toHaveBeenCalledTimes(1));
    const spec = api.startRun.mock.calls[0][0];
    expect(spec.variables.map((v: { name: string }) => v.name)).toEqual(['L_d', 'd_r']);
    expect(spec.variables[1]).toMatchObject({ start: 0.2 });
    expect(spec.problem.kind).toBe('peec');
    expect(spec.stop.max_evaluations).toBe(450);
  });

  it('blocks the start while the setup has problems', async () => {
    render();
    fireEvent.click(await screen.findByText('Yagi-Uda, 3 elements'));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'optimise L_d' })); // untick
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    expect(screen.getByText(/Choose at least one design variable/)).toBeInTheDocument();
  });

  it('shows a finished run: dashboard figures and the solutions with a slider', async () => {
    api.listRuns.mockResolvedValue([RUN]);
    api.getRun.mockResolvedValue({ ...RUN, spec: { ...TEMPLATE.suggested, name: 'Yagi run', problem: { kind: 'peec', design: TEMPLATE.design_state, frequency: 'freq', kpis: TEMPLATE.suggested.kpis } } });
    api.getHistory.mockResolvedValue({
      run: RUN,
      evaluations: [ev(0, -7.0, 0.45, 7.0), ev(1, -7.5, 0.47, 7.5), ev(2, null, 0.5, 0)],
      iterations: [{ iteration: 1, evaluations: 3, best_cost: -7.5, best_id: 1, diversity: 10, seconds: 1, elapsed: 1 }],
      pareto: [],
      total_evaluations: 3,
      more: false,
    });
    render('/optimizer?run=r1');
    expect(await screen.findByText(/best cost/)).toBeInTheDocument();
    expect(screen.getByText('1 designs failed (no cost)')).toBeInTheDocument();
    expect(screen.getByText('Convergence')).toBeInTheDocument();
    expect(api.getHistory).toHaveBeenCalledTimes(1); // finished: no polling

    fireEvent.click(screen.getByRole('tab', { name: 'Solutions' }));
    expect(await screen.findByText(/Design 1 \(iteration 1\)/)).toBeInTheDocument();
    expect(screen.getByText('Rank 1 of 2 (slide to browse, best on the left)')).toBeInTheDocument();
    const table = screen.getByText('Best designs').parentElement as HTMLElement;
    fireEvent.click(within(table).getAllByRole('row')[2]); // rank 2
    expect(await screen.findByText(/Design 0 \(iteration 1\)/)).toBeInTheDocument();
  });

  it('computes the pattern of a design on demand', async () => {
    api.listRuns.mockResolvedValue([RUN]);
    api.getRun.mockResolvedValue({ ...RUN, spec: { ...TEMPLATE.suggested, name: 'Yagi run', problem: { kind: 'peec', design: TEMPLATE.design_state, frequency: 'freq', kpis: TEMPLATE.suggested.kpis } } });
    api.getHistory.mockResolvedValue({ run: RUN, evaluations: [ev(1, -7.5, 0.47, 7.5)], iterations: [], pareto: [], total_evaluations: 1, more: false });
    const flat = Array.from({ length: 360 }, (_, i) => 2 * Math.cos((i * Math.PI) / 180));
    api.solveDesign.mockResolvedValue({
      values: { L_d: 0.47 },
      kpis: { D_front: 7.5 },
      terms: [-7.5],
      cost: -7.5,
      seconds: 0.2,
      frequency: 3e8,
      design_state: TEMPLATE.design_state,
      request: { frequency: 3e8, antennas: [{ antenna_id: 'a', nodes: [[0, 0, -0.2], [0, 0, 0.2]], edges: [[1, 2]], radii: [1e-3] }] },
      solution: { antenna_solutions: [] },
      patterns: { xy: flat, xz: flat, yz: flat },
    });
    render('/optimizer?run=r1');
    fireEvent.click(await screen.findByRole('tab', { name: 'Solutions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pattern & geometry' }));
    expect(await screen.findByRole('img', { name: 'Radiation pattern cuts' })).toBeInTheDocument();
    expect(api.solveDesign).toHaveBeenCalledWith(expect.objectContaining({ name: 'Yagi run' }), { L_d: 0.47 });
    expect(screen.getByRole('button', { name: /Open as new project/ })).toBeEnabled();
  });
});
