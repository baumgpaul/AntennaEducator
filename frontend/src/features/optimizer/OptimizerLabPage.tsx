/**
 * Optimizer Lab (preview, admins, behind VITE_FEATURE_OPTIMIZER): set up an
 * optimisation (problem -> variables -> KPIs -> cost -> optimiser), run it in
 * the background, watch it on the dashboard and browse its solutions.
 */
import { useCallback, useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  LinearProgress,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Add, ContentCopy, Delete, PlayArrow, Replay, Stop } from '@mui/icons-material';
import { useAppSelector } from '@/store/hooks';
import { canUseOptimizer } from '@/config/features';
import { getProject } from '@/api/projects';
import {
  deleteRun,
  errorText,
  getCatalog,
  listRuns,
  resumeRun,
  startRun,
  stopRun,
  type Catalog,
  type DesignState,
  type OptimizationSpec,
  type RunSummary,
} from './api';
import { specFromProject, specIssues } from './model';
import ProblemTab from './setup/ProblemTab';
import VariablesTab from './setup/VariablesTab';
import KpisTab from './setup/KpisTab';
import CostTab from './setup/CostTab';
import OptimizerTab from './setup/OptimizerTab';
import { NumField } from './setup/fields';
import { fmt } from './format';
import RunDashboard, { StatusChip } from './run/RunDashboard';
import SolutionsView from './run/SolutionsView';
import { isActive, useRunHistory } from './run/useRunHistory';

const SETUP_TABS = ['Problem', 'Variables', 'KPIs', 'Cost', 'Optimizer'] as const;

function RunList({ runs, selected, onSelect }: { runs: RunSummary[] | null; selected: string | null; onSelect: (id: string) => void }) {
  if (runs === null) return <LinearProgress />;
  if (!runs.length)
    return (
      <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
        No runs yet.
      </Typography>
    );
  return (
    <List dense disablePadding>
      {runs.map((r) => (
        <ListItemButton key={r.run_id} selected={r.run_id === selected} onClick={() => onSelect(r.run_id)}>
          <ListItemText
            primary={
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" noWrap sx={{ flex: 1 }}>
                  {r.name}
                </Typography>
                <StatusChip run={r} />
              </Stack>
            }
            secondary={`${r.algorithm} · ${r.evaluations}/${r.max_evaluations ?? '∞'} · best ${fmt(r.best_cost, 3)}`}
          />
        </ListItemButton>
      ))}
    </List>
  );
}

/** Route: only in builds with the flag, only for admins (else home, before any request). */
export default function OptimizerLabPage() {
  const user = useAppSelector((state) => state.auth.user);
  if (!canUseOptimizer(user)) return <Navigate to="/" replace />;
  return <OptimizerLab />;
}

function OptimizerLab() {
  const [params, setParams] = useSearchParams();
  const runId = params.get('run');
  const projectParam = params.get('project');

  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [draft, setDraft] = useState<OptimizationSpec | null>(null);
  const [setupTab, setSetupTab] = useState(0);
  const [runTab, setRunTab] = useState(0);
  const [selectedDesign, setSelectedDesign] = useState<number | null>(null);
  const [secondsPerEval, setSecondsPerEval] = useState<number | null>(null);
  const [extra, setExtra] = useState<number | null>(200);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const history = useRunHistory(runId);

  const refreshRuns = useCallback(() => {
    listRuns()
      .then(setRuns)
      .catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    getCatalog()
      .then(setCatalog)
      .catch((e) => setError(errorText(e)));
    refreshRuns();
  }, [refreshRuns]);

  // keep the run list fresh while something is going on
  const anyActive = (runs ?? []).some(isActive);
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(refreshRuns, 5000);
    return () => clearInterval(t);
  }, [anyActive, refreshRuns]);

  // ?project=<id> (from the PEEC designer's "Optimize…")
  useEffect(() => {
    if (!projectParam) return;
    getProject(projectParam)
      .then((p) => {
        const design = p.design_state as DesignState | undefined;
        if (!design?.elements?.length) throw new Error('This project has no antenna elements yet.');
        setDraft(specFromProject(design, String(p.id), p.name));
        setSetupTab(1);
      })
      .catch((e) => setError(errorText(e)))
      .finally(() => {
        params.delete('project');
        setParams(params, { replace: true });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectParam]);

  const [designsOf, setDesignsOf] = useState(runId);
  if (designsOf !== runId) {
    setDesignsOf(runId); // another run: no design selected
    setSelectedDesign(null);
  }
  // the open run's status is polled more often than the list
  const shownRuns = runs?.map((r) => (history.run && r.run_id === history.run.run_id ? history.run : r)) ?? null;

  const openRun = (id: string | null) => {
    if (id) params.set('run', id);
    else params.delete('run');
    setParams(params);
    setRunTab(0);
  };

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      refreshRuns();
      history.refresh();
    }
  };

  const start = () =>
    act(async () => {
      if (!draft) return;
      const r = await startRun(draft);
      setDraft(null);
      openRun(r.run_id);
    });

  const issues = draft && catalog ? specIssues(draft, catalog) : [];
  const run = history.run;

  return (
    <Box sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2, minHeight: 0 }} data-testid="optimizer-lab">
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Typography variant="h5">Optimizer Lab</Typography>
        <Chip size="small" label="Preview · admins" variant="outlined" />
      </Stack>
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {!catalog ? (
        <CircularProgress />
      ) : (
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Paper variant="outlined" sx={{ width: { xs: '100%', md: 300 }, flexShrink: 0 }}>
            <Box sx={{ p: 1.5 }}>
              <Button
                fullWidth
                variant={runId ? 'outlined' : 'contained'}
                startIcon={<Add />}
                onClick={() => {
                  openRun(null);
                  if (!draft) setSetupTab(0);
                }}
              >
                New optimisation
              </Button>
            </Box>
            <Divider />
            <RunList runs={shownRuns} selected={runId} onSelect={openRun} />
          </Paper>

          <Paper variant="outlined" sx={{ flex: 1, minWidth: 0, p: 2, width: '100%' }}>
            {!runId ? (
              <Stack spacing={2}>
                <Tabs value={setupTab} onChange={(_, v) => setSetupTab(v)} variant="scrollable">
                  {SETUP_TABS.map((t, i) => (
                    <Tab key={t} label={t} disabled={i > 0 && !draft} />
                  ))}
                </Tabs>
                {setupTab === 0 && <ProblemTab catalog={catalog} spec={draft} onSpec={(s) => { setDraft(s); setSecondsPerEval(null); setSetupTab(1); }} />}
                {draft && setupTab === 1 && <VariablesTab spec={draft} onSpec={setDraft} />}
                {draft && setupTab === 2 && <KpisTab catalog={catalog} spec={draft} onSpec={setDraft} />}
                {draft && setupTab === 3 && (
                  <CostTab catalog={catalog} spec={draft} onSpec={setDraft} onEvaluated={(r) => setSecondsPerEval(r.seconds)} />
                )}
                {draft && setupTab === 4 && (
                  <OptimizerTab catalog={catalog} spec={draft} onSpec={setDraft} secondsPerEvaluation={secondsPerEval} />
                )}
                {draft && (
                  <>
                    <Divider />
                    <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                      <TextField size="small" label="Run name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} sx={{ width: 320 }} />
                      <Tooltip title={issues.join(' ')}>
                        <span>
                          <Button variant="contained" startIcon={<PlayArrow />} disabled={busy || issues.length > 0} onClick={start}>
                            Start run
                          </Button>
                        </span>
                      </Tooltip>
                      {setupTab < SETUP_TABS.length - 1 && <Button onClick={() => setSetupTab(setupTab + 1)}>Next: {SETUP_TABS[setupTab + 1]}</Button>}
                      {!catalog.limits.async && (
                        <Typography variant="caption" color="text.secondary">
                          Local mode: the run goes on in the service process.
                        </Typography>
                      )}
                    </Stack>
                    {issues.length > 0 && (
                      <Alert severity="info">
                        Before starting: {issues.slice(0, 3).join(' ')}
                        {issues.length > 3 && ` (+${issues.length - 3} more)`}
                      </Alert>
                    )}
                  </>
                )}
              </Stack>
            ) : (
              <Stack spacing={2}>
                <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography variant="h6" sx={{ mr: 1 }}>
                    {run?.name ?? history.detail?.name ?? '…'}
                  </Typography>
                  {run && <StatusChip run={run} />}
                  <Box sx={{ flex: 1 }} />
                  {run && isActive(run) && (
                    <Button size="small" startIcon={<Stop />} disabled={busy || run.stop_requested} onClick={() => act(() => stopRun(run.run_id))}>
                      Stop
                    </Button>
                  )}
                  {run && !isActive(run) && (
                    <>
                      <NumField label="more designs" integer value={extra} onChange={setExtra} sx={{ width: 120 }} />
                      <Button size="small" startIcon={<Replay />} disabled={busy} onClick={() => act(() => resumeRun(run.run_id, extra ?? 0))}>
                        Continue
                      </Button>
                    </>
                  )}
                  <Button
                    size="small"
                    startIcon={<ContentCopy />}
                    disabled={!history.detail}
                    onClick={() => {
                      if (!history.detail) return;
                      setDraft({ ...history.detail.spec, name: `${history.detail.spec.name} (copy)` });
                      setSetupTab(1);
                      openRun(null);
                    }}
                  >
                    Copy setup
                  </Button>
                  {run && !isActive(run) && (
                    <Button
                      size="small"
                      color="error"
                      startIcon={<Delete />}
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete the run "${run.name}" and all its designs?`))
                          act(async () => {
                            await deleteRun(run.run_id);
                            openRun(null);
                          });
                      }}
                    >
                      Delete
                    </Button>
                  )}
                </Stack>
                {history.error && <Alert severity="warning">{history.error}</Alert>}
                <Tabs value={runTab} onChange={(_, v) => setRunTab(v)}>
                  <Tab label="Dashboard" />
                  <Tab label="Solutions" />
                  <Tab label="Setup" />
                </Tabs>
                {runTab === 0 && <RunDashboard history={history} selected={selectedDesign} onSelect={setSelectedDesign} />}
                {runTab === 1 && <SolutionsView history={history} selected={selectedDesign} onSelect={setSelectedDesign} />}
                {runTab === 2 && history.detail && (
                  <Stack spacing={3}>
                    <VariablesTab spec={history.detail.spec} onSpec={() => undefined} readOnly />
                    <KpisTab catalog={catalog} spec={history.detail.spec} onSpec={() => undefined} readOnly />
                    <CostTab catalog={catalog} spec={history.detail.spec} onSpec={() => undefined} readOnly />
                    <OptimizerTab catalog={catalog} spec={history.detail.spec} onSpec={() => undefined} readOnly />
                  </Stack>
                )}
              </Stack>
            )}
          </Paper>
        </Stack>
      )}
    </Box>
  );
}
