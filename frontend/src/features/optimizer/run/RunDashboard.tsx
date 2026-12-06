import { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  Box,

  Chip,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import type { Evaluation, RunSummary } from '../api';
import { paretoFront } from '../model';
import { fmt } from '../format';
import { ChartCard, ConvergenceChart, DesignScatter, DiversityChart, ParallelCoordinates } from './charts';
import type { RunHistory } from './useRunHistory';

export function StatusChip({ run }: { run: RunSummary }) {
  const label = run.stale ? 'no response' : run.stop_requested && run.status === 'running' ? 'stopping' : run.status;
  const color =
    run.status === 'done' ? 'success' : run.status === 'failed' || run.stale ? 'error' : run.status === 'running' ? 'info' : 'default';
  return <Chip size="small" label={label} color={color} variant={run.status === 'queued' ? 'outlined' : 'filled'} />;
}

interface Props {
  history: RunHistory;
  selected: number | null;
  onSelect: (id: number) => void;
}

/** Live view of a run: convergence, spread, KPIs, variables, trade-offs. */
export default function RunDashboard({ history, selected, onSelect }: Props) {
  const { run, detail, evaluations, iterations } = history;
  const spec = detail?.spec;
  const kpiNames = useMemo(() => {
    const s = new Set<string>();
    evaluations.slice(0, 50).forEach((e) => Object.keys(e.kpis).forEach((k) => s.add(k)));
    return [...s];
  }, [evaluations]);
  const free = useMemo(() => (spec?.variables ?? []).filter((v) => !v.fixed), [spec]);

  const [traceKpi, setTraceKpi] = useState('');
  const [kx, setKx] = useState('');
  const [ky, setKy] = useState('');
  const [maxX, setMaxX] = useState(true);
  const [maxY, setMaxY] = useState(false);
  const [vx, setVx] = useState('');
  const [vy, setVy] = useState('');
  const tk = traceKpi || kpiNames[0] || '';
  const sx = kx || kpiNames[0] || '';
  const sy = ky || kpiNames[1] || kpiNames[0] || '';
  const lx = vx || free[0]?.name || '';
  const ly = vy || free[1]?.name || free[0]?.name || '';

  const idOf = useCallback((e: Evaluation) => e.id, []);
  const traceOf = useCallback((e: Evaluation) => e.kpis[tk], [tk]);
  const kxOf = useCallback((e: Evaluation) => e.kpis[sx], [sx]);
  const kyOf = useCallback((e: Evaluation) => e.kpis[sy], [sy]);
  const vxOf = useCallback((e: Evaluation) => e.values[lx], [lx]);
  const vyOf = useCallback((e: Evaluation) => e.values[ly], [ly]);
  const front = useMemo(() => {
    if (!sx || !sy || sx === sy) return [];
    return paretoFront(evaluations, sx, sy, maxX, maxY).map((e) => e.id);
  }, [evaluations, sx, sy, maxX, maxY]);

  if (!run) return <LinearProgress />;
  const failed = evaluations.filter((e) => e.error).length;
  const progress = run.max_evaluations ? Math.min(100, (100 * run.evaluations) / run.max_evaluations) : 0;
  const select = (label: string, value: string, set: (v: string) => void, options: string[]) => (
    <TextField select size="small" label={label} value={value} onChange={(e) => set(e.target.value)} sx={{ minWidth: 120 }}>
      {options.map((o) => (
        <MenuItem key={o} value={o}>
          {o}
        </MenuItem>
      ))}
    </TextField>
  );

  return (
    <Stack spacing={2}>
      <Box>
        <Stack direction="row" spacing={3} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
          <Typography variant="body2">
            <b>{run.evaluations}</b> / {run.max_evaluations ?? '∞'} designs · {run.iterations} iterations ·{' '}
            {fmt(run.seconds, 3)} s
          </Typography>
          <Typography variant="body2">
            best cost <b>{fmt(run.best_cost)}</b> {run.best_id !== null && `(design ${run.best_id})`}
          </Typography>
          {failed > 0 && (
            <Typography variant="body2" color="text.secondary">
              {failed} designs failed (no cost)
            </Typography>
          )}
          {run.stop_reason && (
            <Typography variant="body2" color="text.secondary">
              stopped: {run.stop_reason}
            </Typography>
          )}
        </Stack>
        <LinearProgress variant="determinate" value={progress} sx={{ mt: 1 }} />
      </Box>
      {run.error && <Alert severity="error">The run failed: {run.error}</Alert>}
      {run.stale && (
        <Alert severity="warning">
          No progress for a while: the worker stopped (e.g. a restart). Resume the run to continue from its last checkpoint.
        </Alert>
      )}
      {!evaluations.length ? (
        <Typography color="text.secondary">Waiting for the first designs…</Typography>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2 }}>
          <ChartCard title="Convergence" subtitle="Cost of every design and the best so far (outliers above the 90th percentile clipped). Click a dot to select it.">
            <ConvergenceChart evaluations={evaluations} onSelect={onSelect} />
          </ChartCard>
          <ChartCard title="Spread of the population" subtitle="Largest distance between two current members, % of the range diagonal. Near 0: converged (or stuck).">
            <DiversityChart iterations={iterations} />
          </ChartCard>
          <ChartCard title={`KPI over the run: ${tk}`} subtitle="Darker = lower cost. Orange: the selected design.">
            <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
              <Box sx={{ mb: 1 }}>{select('KPI', tk, setTraceKpi, kpiNames)}</Box>
              <Box sx={{ flex: 1, minHeight: 0 }}>
                <DesignScatter
                  evaluations={evaluations}
                  x={idOf}
                  y={traceOf}
                  xLabel="design"
                  yLabel={tk}
                  selected={selected}
                  onSelect={onSelect}
                />
              </Box>
            </Box>
          </ChartCard>
          <ChartCard title="Variables of the best designs" subtitle="Parallel coordinates: one line per design (best 150), each axis its own range, cost on the right.">
            <ParallelCoordinates evaluations={evaluations} variables={spec?.variables ?? []} selected={selected} onSelect={onSelect} />
          </ChartCard>
          <ChartCard title="Trade-off between two KPIs" subtitle="Orange line: the designs no other design beats in both (Pareto front)." height={300}>
            <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }} useFlexGap>
                {select('x', sx, setKx, kpiNames)}
                <FormControlLabel control={<Switch size="small" checked={maxX} onChange={(e) => setMaxX(e.target.checked)} />} label={maxX ? 'higher better' : 'lower better'} />
                {select('y', sy, setKy, kpiNames)}
                <FormControlLabel control={<Switch size="small" checked={maxY} onChange={(e) => setMaxY(e.target.checked)} />} label={maxY ? 'higher better' : 'lower better'} />
              </Stack>
              <Box sx={{ flex: 1, minHeight: 0 }}>
                <DesignScatter
                  evaluations={evaluations}
                  x={kxOf}
                  y={kyOf}
                  xLabel={sx}
                  yLabel={sy}
                  selected={selected}
                  onSelect={onSelect}
                  front={front}
                />
              </Box>
            </Box>
          </ChartCard>
          <ChartCard title="Where the optimiser searched" subtitle="Designs in two variables (darker = lower cost). With two variables this is the cost landscape." height={300}>
            <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
              <Stack direction="row" spacing={1} sx={{ mb: 1 }}>
                {select('x', lx, setVx, free.map((v) => v.name))}
                {select('y', ly, setVy, free.map((v) => v.name))}
              </Stack>
              <Box sx={{ flex: 1, minHeight: 0 }}>
                <DesignScatter
                  evaluations={evaluations}
                  x={vxOf}
                  y={vyOf}
                  xLabel={lx}
                  yLabel={ly}
                  selected={selected}
                  onSelect={onSelect}
                />
              </Box>
            </Box>
          </ChartCard>
        </Box>
      )}
    </Stack>
  );
}
