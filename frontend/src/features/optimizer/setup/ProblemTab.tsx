import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  CircularProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { getProject, getProjects } from '@/api/projects';
import type { Project } from '@/types/models';
import { getTemplate, errorText, type Catalog, type DesignState, type OptimizationSpec } from '../api';
import { specFromBenchmark, specFromProject, specFromTemplate } from '../model';
import { NumField } from './fields';

interface Props {
  catalog: Catalog;
  spec: OptimizationSpec | null;
  onSpec: (spec: OptimizationSpec) => void;
}

/** Where the design comes from: a template, one of your PEEC projects, or a test function. */
export default function ProblemTab({ catalog, spec, onSpec }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState('');
  const [bench, setBench] = useState(catalog.benchmarks[0]?.key ?? '');
  const [dim, setDim] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getProjects()
      .then((ps) => setProjects(ps.filter((p) => (p.kind ?? 'peec') === 'peec')))
      .catch(() => setProjects([]));
  }, []);

  const run = async (fn: () => Promise<OptimizationSpec>) => {
    setBusy(true);
    setError(null);
    try {
      onSpec(await fn());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const fromProject = () =>
    run(async () => {
      const p = await getProject(projectId);
      const design = p.design_state as DesignState | undefined;
      if (!design?.elements?.length) throw new Error('This project has no antenna elements yet.');
      return specFromProject(design, String(p.id), p.name);
    });

  const b = catalog.benchmarks.find((x) => x.key === bench);

  return (
    <Stack spacing={3}>
      {spec && (
        <Alert severity="info">
          Current problem: <b>{spec.problem.kind === 'peec' ? spec.problem.project_name || 'PEEC design' : spec.name}</b>.
          Choosing another one replaces the whole setup.
        </Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}

      <Box>
        <Typography variant="subtitle1" gutterBottom>
          Templates (small, fast PEEC models with a suggested setup)
        </Typography>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
          {catalog.templates.map((t) => (
            <Card key={t.key} variant="outlined" sx={{ flex: 1 }}>
              <CardActionArea disabled={busy} onClick={() => run(async () => specFromTemplate(await getTemplate(t.key)))}>
                <CardContent>
                  <Typography variant="subtitle2">{t.name}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {t.description}
                  </Typography>
                </CardContent>
              </CardActionArea>
            </Card>
          ))}
        </Stack>
      </Box>

      <Box>
        <Typography variant="subtitle1" gutterBottom>
          One of your PEEC projects
        </Typography>
        <Typography variant="body2" color="text.secondary" gutterBottom>
          The run uses a snapshot of the project's design. Design variables with a plain number
          (e.g. <code>L = 0.47</code>) can be optimised; everything built from them follows.
        </Typography>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
          <TextField
            select
            size="small"
            label="Project"
            sx={{ minWidth: 320 }}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            disabled={!projects?.length}
            helperText={projects && !projects.length ? 'No PEEC projects' : ' '}
          >
            {(projects ?? []).map((p) => (
              <MenuItem key={p.id} value={String(p.id)}>
                {p.name}
              </MenuItem>
            ))}
          </TextField>
          <Button variant="outlined" disabled={!projectId || busy} onClick={fromProject}>
            Use project
          </Button>
          {projects === null && <CircularProgress size={20} />}
        </Stack>
      </Box>

      <Box>
        <Typography variant="subtitle1" gutterBottom>
          Test function (to learn how the optimisers behave)
        </Typography>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
          <TextField select size="small" label="Function" sx={{ minWidth: 220 }} value={bench} onChange={(e) => setBench(e.target.value)}>
            {catalog.benchmarks.map((x) => (
              <MenuItem key={x.key} value={x.key}>
                {x.label}
              </MenuItem>
            ))}
          </TextField>
          <NumField
            label="Variables"
            integer
            value={b?.fixed_dim ?? dim}
            disabled={!!b?.fixed_dim}
            onChange={(v) => v !== null && setDim(Math.max(2, Math.min(30, v)))}
            sx={{ width: 110 }}
          />
          <Button variant="outlined" disabled={!b || busy} onClick={() => b && run(async () => specFromBenchmark(b, dim))}>
            Use function
          </Button>
        </Stack>
        {b && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {b.description}
          </Typography>
        )}
      </Box>
    </Stack>
  );
}
