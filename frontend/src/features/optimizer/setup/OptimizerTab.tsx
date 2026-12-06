import { Alert, Box, MenuItem, Stack, TextField, Typography } from '@mui/material';
import type { Catalog, OptimizationSpec, StopSpec } from '../api';
import { defaultSettings } from '../model';
import { NumField } from './fields';

interface Props {
  catalog: Catalog;
  spec: OptimizationSpec;
  onSpec: (spec: OptimizationSpec) => void;
  readOnly?: boolean;
  secondsPerEvaluation?: number | null;
}

const STOPS: Array<[keyof StopSpec, string, string, boolean]> = [
  ['max_evaluations', 'Evaluation budget', 'Stop after this many designs (required)', true],
  ['max_iterations', 'Max. iterations', 'Generations / steps', true],
  ['max_seconds', 'Max. time [s]', 'Computing time of the run', false],
  ['target_cost', 'Target cost', 'Stop when the best cost is this low', false],
  ['stagnation_iterations', 'Stagnation: iterations', 'Stop when the best cost has not improved for this many iterations', true],
  ['min_diversity', 'Min. diversity [%]', 'Stop when the population has collapsed below this size (% of the range diagonal)', false],
];

/** Choice of optimiser, its settings and when to stop. */
export default function OptimizerTab({ catalog, spec, onSpec, readOnly, secondsPerEvaluation }: Props) {
  const algo = catalog.algorithms.find((a) => a.key === spec.optimizer.algorithm);
  const multiTerms = spec.cost.length;
  const setOpt = (p: Partial<OptimizationSpec['optimizer']>) => onSpec({ ...spec, optimizer: { ...spec.optimizer, ...p } });
  const setStop = (p: Partial<StopSpec>) => onSpec({ ...spec, stop: { ...spec.stop, ...p } });
  const settings = { ...defaultSettings(catalog, spec.optimizer.algorithm), ...spec.optimizer.settings };
  const evals = spec.stop.max_evaluations ?? 0;

  return (
    <Stack spacing={3}>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start' }}>
        <TextField
          select
          size="small"
          label="Optimiser"
          value={spec.optimizer.algorithm}
          disabled={readOnly}
          onChange={(e) => setOpt({ algorithm: e.target.value, settings: {} })}
          sx={{ width: 300 }}
        >
          {catalog.algorithms.map((a) => (
            <MenuItem key={a.key} value={a.key}>
              {a.label}
            </MenuItem>
          ))}
        </TextField>
        <NumField
          label="Random seed"
          integer
          allowEmpty
          placeholder="random"
          value={spec.optimizer.seed}
          disabled={readOnly}
          onChange={(v) => setOpt({ seed: v === null ? null : Math.max(0, v) })}
          helperText="Same seed, same run"
          sx={{ width: 150 }}
        />
      </Stack>
      {algo && (
        <Typography variant="body2" color="text.secondary">
          {algo.description}
        </Typography>
      )}
      {algo?.multi_objective && multiTerms < 2 && (
        <Alert severity="warning">A multi-objective optimiser needs at least two cost terms (one per objective).</Alert>
      )}
      {algo && algo.params.length > 0 && (
        <Box>
          <Typography variant="subtitle2" gutterBottom>
            Settings
          </Typography>
          <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
            {algo.params.map((p) =>
              p.kind === 'choice' ? (
                <TextField
                  key={p.name}
                  select
                  size="small"
                  label={p.label}
                  value={String(settings[p.name])}
                  disabled={readOnly}
                  helperText={p.help}
                  onChange={(e) => setOpt({ settings: { ...spec.optimizer.settings, [p.name]: e.target.value } })}
                  sx={{ width: 220 }}
                >
                  {p.choices.map((c) => (
                    <MenuItem key={c} value={c}>
                      {c}
                    </MenuItem>
                  ))}
                </TextField>
              ) : (
                <NumField
                  key={p.name}
                  label={p.label}
                  integer={p.kind === 'int'}
                  value={Number(settings[p.name])}
                  disabled={readOnly}
                  helperText={`${p.help}${p.lower !== null ? ` (${p.lower}…${p.upper})` : ''}`}
                  onChange={(v) => v !== null && setOpt({ settings: { ...spec.optimizer.settings, [p.name]: v } })}
                  sx={{ width: 220 }}
                />
              ),
            )}
          </Stack>
        </Box>
      )}
      <Box>
        <Typography variant="subtitle2" gutterBottom>
          Stopping criteria (the first one that holds ends the run)
        </Typography>
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {STOPS.map(([key, label, help, integer]) => (
            <NumField
              key={key}
              label={label}
              integer={integer}
              allowEmpty={key !== 'max_evaluations'}
              placeholder="off"
              value={(spec.stop[key] as number | null | undefined) ?? null}
              disabled={readOnly}
              helperText={help}
              onChange={(v) => setStop({ [key]: v })}
              sx={{ width: 220 }}
            />
          ))}
        </Stack>
        {secondsPerEvaluation ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            At {secondsPerEvaluation.toFixed(2)} s per design (the start design&apos;s evaluation) the
            budget takes about {Math.max(1, Math.ceil((evals * secondsPerEvaluation) / 60))} min.
          </Typography>
        ) : null}
      </Box>
    </Stack>
  );
}
