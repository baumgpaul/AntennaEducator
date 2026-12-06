import { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
  useTheme,
} from '@mui/material';
import { Add, Delete, PlayArrow } from '@mui/icons-material';
import { CartesianGrid, Line, LineChart, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { evaluateDesign, errorText, type Catalog, type EvaluateResult, type OptimizationSpec, type TermSpec } from '../api';
import { curve, kpiNames, startValues, transformRange, transformValue } from '../model';
import { chartInk, seriesColor } from '../run/palette';
import { NumField } from './fields';
import { fmt } from '../format';

interface Props {
  catalog: Catalog;
  spec: OptimizationSpec;
  onSpec: (spec: OptimizationSpec) => void;
  readOnly?: boolean;
  onEvaluated?: (result: EvaluateResult) => void;
}

function TermCurve({ term, value }: { term: TermSpec; value: number | null | undefined }) {
  const theme = useTheme();
  const ink = chartInk(theme.palette.mode);
  const range = transformRange(term, value);
  const data = curve(term, range).filter((p) => Number.isFinite(p.y));
  if (!data.length) return <Box sx={{ width: 260, height: 110 }} />;
  const here = typeof value === 'number' ? term.weight * transformValue(term.transform, value, term.params) : null;
  return (
    <Box sx={{ width: 260, height: 110 }} aria-label={`cost contribution of ${term.kpi}`}>
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={ink.grid} vertical={false} />
          <XAxis dataKey="x" type="number" domain={range} tickFormatter={(v) => fmt(v, 3)} tick={{ fontSize: 10, fill: ink.secondary }} stroke={ink.axis} />
          <YAxis width={38} tickFormatter={(v) => fmt(v, 2)} tick={{ fontSize: 10, fill: ink.secondary }} stroke={ink.axis} />
          <Tooltip formatter={(v) => fmt(Number(v))} labelFormatter={(x) => `${term.kpi} = ${fmt(Number(x))}`} />
          <Line dataKey="y" name="contribution" stroke={seriesColor(0, theme.palette.mode)} strokeWidth={2} dot={false} isAnimationActive={false} />
          {here !== null && Number.isFinite(here) && (
            <ReferenceDot x={value as number} y={here} r={5} fill={seriesColor(1, theme.palette.mode)} stroke={ink.surface} strokeWidth={2} />
          )}
        </LineChart>
      </ResponsiveContainer>
    </Box>
  );
}

/** The scalar cost: a weighted sum of transformed KPIs, built term by term with a preview. */
export default function CostTab({ catalog, spec, onSpec, readOnly, onEvaluated }: Props) {
  const [result, setResult] = useState<EvaluateResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = kpiNames(spec, catalog);
  const multi = catalog.algorithms.find((a) => a.key === spec.optimizer.algorithm)?.multi_objective;

  const setTerms = (cost: TermSpec[]) => onSpec({ ...spec, cost });
  const patch = (i: number, p: Partial<TermSpec>) => setTerms(spec.cost.map((t, j) => (j === i ? { ...t, ...p } : t)));

  const evaluate = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await evaluateDesign(spec, startValues(spec));
      setResult(r);
      onEvaluated?.(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        cost = Σ weight · T(KPI), minimised. <b>Maximize</b>/<b>minimize</b> keep pulling; a{' '}
        <b>window</b> costs nothing inside and grows linearly outside; <b>sigmoid</b> and <b>band</b>{' '}
        saturate (0.1 and 0.9 at the given points), so one bad KPI cannot dominate. KPIs in dB add
        well; mix linear quantities with care. The orange dot is the start design.
        {multi && ' This optimiser is multi-objective: each term is an objective of its own (weights scale them).'}
      </Typography>
      {spec.cost.map((t, i) => {
        const params = catalog.transforms.find((x) => x.key === t.transform)?.params ?? [];
        const kpiValue = result?.kpis[t.kpi];
        return (
          <Paper key={i} variant="outlined" sx={{ p: 1.5 }}>
            <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <TextField select size="small" label="KPI" value={t.kpi} disabled={readOnly} onChange={(e) => patch(i, { kpi: e.target.value })} sx={{ width: 140 }}>
                {names.map((n) => (
                  <MenuItem key={n} value={n}>
                    {n}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                size="small"
                label="Transform"
                value={t.transform}
                disabled={readOnly}
                onChange={(e) => patch(i, { transform: e.target.value, params: {} })}
                sx={{ width: 170 }}
              >
                {catalog.transforms.map((x) => (
                  <MenuItem key={x.key} value={x.key}>
                    {x.label}
                  </MenuItem>
                ))}
              </TextField>
              <NumField label="Weight" value={t.weight} disabled={readOnly} onChange={(v) => v !== null && patch(i, { weight: v })} sx={{ width: 90 }} />
              {params.map((p) => (
                <NumField
                  key={p}
                  label={p}
                  allowEmpty
                  value={t.params[p] ?? null}
                  disabled={readOnly}
                  onChange={(v) => patch(i, { params: { ...t.params, [p]: v } })}
                  sx={{ width: 90 }}
                />
              ))}
              <TermCurve term={t} value={kpiValue} />
              <Box sx={{ minWidth: 120 }}>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  start design
                </Typography>
                <Typography variant="body2">
                  {t.kpi} = {fmt(kpiValue)}
                </Typography>
                <Typography variant="body2">contribution {fmt(result?.terms[i])}</Typography>
              </Box>
              <IconButton
                aria-label={`remove term ${t.kpi}`}
                disabled={readOnly || spec.cost.length <= 1}
                onClick={() => setTerms(spec.cost.filter((_, j) => j !== i))}
                sx={{ ml: 'auto' }}
              >
                <Delete />
              </IconButton>
            </Stack>
            <Typography variant="caption" color="text.secondary">
              {catalog.transforms.find((x) => x.key === t.transform)?.formula}
            </Typography>
          </Paper>
        );
      })}
      {!readOnly && (
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
          <Button startIcon={<Add />} onClick={() => setTerms([...spec.cost, { kpi: names[0], transform: 'minimize', weight: 1, params: {} }])} disabled={spec.cost.length >= 20}>
            Add term
          </Button>
          <Button variant="outlined" startIcon={<PlayArrow />} onClick={evaluate} disabled={busy}>
            {busy ? 'Evaluating…' : 'Evaluate start design'}
          </Button>
        </Stack>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {result && (
        <Box>
          {result.error && <Alert severity="warning">The start design failed: {result.error}</Alert>}
          <Typography variant="subtitle2" sx={{ mt: 1 }}>
            Start design: cost {fmt(result.cost)} ({fmt(result.seconds, 2)} s per evaluation)
          </Typography>
          <Table size="small" sx={{ maxWidth: 520 }}>
            <TableHead>
              <TableRow>
                <TableCell>KPI</TableCell>
                <TableCell align="right">Value</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {Object.entries(result.kpis).map(([k, v]) => (
                <TableRow key={k}>
                  <TableCell>
                    <code>{k}</code>
                  </TableCell>
                  <TableCell align="right">{fmt(v)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
    </Stack>
  );
}
