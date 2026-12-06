import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  FormControlLabel,
  Slider,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { OpenInNew } from '@mui/icons-material';
import { createProject } from '@/api/projects';
import { errorText, solveDesign, type Evaluation, type SolutionResult } from '../api';
import { designWithValues, distinctOptima, ranked } from '../model';
import { fmt } from '../format';
import { PolarPattern, WireView } from './charts';
import type { RunHistory } from './useRunHistory';

interface Props {
  history: RunHistory;
  selected: number | null;
  onSelect: (id: number) => void;
}

/** Browse the designs of a run: ranking, distinct optima, slider; fields of one design. */
export default function SolutionsView({ history, selected, onSelect }: Props) {
  const navigate = useNavigate();
  const { detail, evaluations, pareto } = history;
  const spec = detail?.spec;
  const [set, setSet] = useState<'ranking' | 'pareto'>('ranking');
  const [follow, setFollow] = useState(false);
  const [solutions, setSolutions] = useState<Record<number, SolutionResult>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cut, setCut] = useState<'xy' | 'xz' | 'yz'>('xy');
  const inflight = useRef(new Set<number>());

  const rank = useMemo(() => ranked(evaluations), [evaluations]);
  const paretoSet = useMemo(() => {
    const ids = new Set(pareto);
    return evaluations.filter((e) => ids.has(e.id)).sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0));
  }, [evaluations, pareto]);
  const list = set === 'pareto' && paretoSet.length ? paretoSet : rank;
  const optima = useMemo(() => (spec ? distinctOptima(evaluations, spec.variables) : []), [evaluations, spec]);
  const current: Evaluation | undefined = evaluations.find((e) => e.id === selected) ?? list[0];
  const position = current ? list.findIndex((e) => e.id === current.id) : -1;
  const isPeec = spec?.problem.kind === 'peec';
  const sol = current ? solutions[current.id] : undefined;

  const compute = async (e: Evaluation) => {
    if (!spec || inflight.current.has(e.id) || solutions[e.id]) return;
    inflight.current.add(e.id);
    setBusy(e.id);
    setError(null);
    try {
      const s = await solveDesign(spec, e.values);
      setSolutions((m) => ({ ...m, [e.id]: s }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      inflight.current.delete(e.id);
      setBusy((b) => (b === e.id ? null : b));
    }
  };

  // follow the slider: solve the shown design after it stays selected for a moment
  useEffect(() => {
    if (!follow || !isPeec || !current || solutions[current.id]) return;
    const t = setTimeout(() => compute(current), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, current?.id, isPeec]);

  const openAsProject = async () => {
    if (!spec || !current || !sol || spec.problem.kind !== 'peec') return;
    try {
      const p = await createProject({
        name: `${spec.problem.project_name || spec.name} — design ${current.id}`,
        kind: 'peec',
        description: `From optimisation "${spec.name}", cost ${fmt(current.cost)}.`,
        design_state: designWithValues(spec, sol, current.values) as unknown as Record<string, unknown>,
      });
      navigate(`/project/${p.id}/design`);
    } catch (err) {
      setError(errorText(err));
    }
  };

  if (!spec) return null;
  if (!rank.length) return <Typography color="text.secondary">No successful designs yet.</Typography>;
  const names = Object.keys(current?.kpis ?? {});

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        {paretoSet.length > 0 && (
          <ToggleButtonGroup size="small" exclusive value={set} onChange={(_, v) => v && setSet(v)}>
            <ToggleButton value="ranking">All, by cost</ToggleButton>
            <ToggleButton value="pareto">Pareto set ({paretoSet.length})</ToggleButton>
          </ToggleButtonGroup>
        )}
        <Typography variant="body2" color="text.secondary">
          Distinct optima:
        </Typography>
        {optima.map((o, k) => (
          <Chip
            key={o.best.id}
            size="small"
            label={`#${k + 1}: ${fmt(o.best.cost, 3)} (${o.members})`}
            color={current?.id === o.best.id ? 'primary' : 'default'}
            onClick={() => onSelect(o.best.id)}
            title={`design ${o.best.id}; ${o.members} of the best designs lie around it`}
          />
        ))}
      </Stack>

      <Box sx={{ px: 1 }}>
        <Typography variant="caption" color="text.secondary">
          Rank {position + 1} of {list.length} (slide to browse, best on the left)
        </Typography>
        <Slider
          value={Math.max(0, position)}
          min={0}
          max={Math.max(0, list.length - 1)}
          step={1}
          onChange={(_, v) => onSelect(list[v as number].id)}
          valueLabelDisplay="auto"
          valueLabelFormat={(v) => `#${v + 1}: ${fmt(list[v]?.cost, 3)}`}
          aria-label="design rank"
        />
      </Box>

      {current && (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr', xl: '1fr 1fr 1fr' }, gap: 2 }}>
          <Box>
            <Typography variant="subtitle2">
              Design {current.id} (iteration {current.iteration}) · cost {fmt(current.cost)}
            </Typography>
            <Table size="small">
              <TableBody>
                {spec.variables.map((v) => (
                  <TableRow key={v.name}>
                    <TableCell>
                      <code>{v.name}</code>
                    </TableCell>
                    <TableCell align="right">{fmt(current.values[v.name], 5)}</TableCell>
                    <TableCell sx={{ color: 'text.secondary', fontSize: 12 }}>
                      {fmt(v.lower, 3)} … {fmt(v.upper, 3)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
          <Box>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>KPI</TableCell>
                  <TableCell align="right">Value</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {names.map((k) => (
                  <TableRow key={k}>
                    <TableCell>
                      <code>{k}</code>
                    </TableCell>
                    <TableCell align="right">{fmt(current.kpis[k])}</TableCell>
                  </TableRow>
                ))}
                {spec.cost.map((t, i) => (
                  <TableRow key={`t${i}`}>
                    <TableCell sx={{ color: 'text.secondary' }}>
                      {t.weight} · {t.transform}({t.kpi})
                    </TableCell>
                    <TableCell align="right" sx={{ color: 'text.secondary' }}>
                      {fmt(current.terms[i])}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
          {isPeec && (
            <Box>
              <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Button size="small" variant="outlined" disabled={!!sol || busy === current.id} onClick={() => compute(current)}>
                  {busy === current.id ? 'Solving…' : sol ? 'Solved' : 'Pattern & geometry'}
                </Button>
                <FormControlLabel control={<Switch size="small" checked={follow} onChange={(e) => setFollow(e.target.checked)} />} label="follow the slider" />
                <Button size="small" startIcon={<OpenInNew />} disabled={!sol} onClick={openAsProject}>
                  Open as new project
                </Button>
                {busy === current.id && <CircularProgress size={16} />}
              </Stack>
              {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
              {sol && (
                <Box sx={{ mt: 1 }}>
                  <ToggleButtonGroup size="small" exclusive value={cut} onChange={(_, v) => v && setCut(v)}>
                    <ToggleButton value="xy">xy-plane</ToggleButton>
                    <ToggleButton value="xz">xz-plane</ToggleButton>
                    <ToggleButton value="yz">yz-plane</ToggleButton>
                  </ToggleButtonGroup>
                  <PolarPattern
                    cuts={[
                      { name: `design ${current.id}`, dbi: sol.patterns[cut] },
                      ...(rank[0] && rank[0].id !== current.id && solutions[rank[0].id]
                        ? [{ name: `best (design ${rank[0].id})`, dbi: solutions[rank[0].id].patterns[cut] }]
                        : []),
                    ]}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {cut === 'xy' ? 'Angle φ from +x (θ = 90°).' : `Angle θ from +z towards +${cut[1]}.`} Rings: dB below the maximum.
                  </Typography>
                  <Stack direction="row" spacing={1}>
                    <Box sx={{ flex: 1 }}>
                      <Typography variant="caption">top view (x-y)</Typography>
                      <WireView antennas={sol.request.antennas} plane="xy" />
                    </Box>
                    <Box sx={{ flex: 1 }}>
                      <Typography variant="caption">side view (x-z)</Typography>
                      <WireView antennas={sol.request.antennas} plane="xz" />
                    </Box>
                  </Stack>
                </Box>
              )}
            </Box>
          )}
        </Box>
      )}

      <Box>
        <Typography variant="subtitle2" gutterBottom>
          {set === 'pareto' && paretoSet.length ? 'Pareto set' : 'Best designs'}
        </Typography>
        <Box sx={{ maxHeight: 340, overflow: 'auto' }}>
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell>#</TableCell>
                <TableCell>Design</TableCell>
                <TableCell align="right">Cost</TableCell>
                {names.map((k) => (
                  <TableCell key={k} align="right">
                    {k}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {list.slice(0, 100).map((e, i) => (
                <TableRow key={e.id} hover selected={e.id === current?.id} onClick={() => onSelect(e.id)} sx={{ cursor: 'pointer' }}>
                  <TableCell>{i + 1}</TableCell>
                  <TableCell>{e.id}</TableCell>
                  <TableCell align="right">{fmt(e.cost)}</TableCell>
                  {names.map((k) => (
                    <TableCell key={k} align="right">
                      {fmt(e.kpis[k])}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      </Box>
    </Stack>
  );
}
