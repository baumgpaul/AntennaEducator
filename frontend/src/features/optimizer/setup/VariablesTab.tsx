import {
  Checkbox,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import type { OptimizationSpec, VariableSpec } from '../api';
import { defaultRange, variableCandidates } from '../model';
import { NumField } from './fields';
import { fmt } from '../format';

interface Props {
  spec: OptimizationSpec;
  onSpec: (spec: OptimizationSpec) => void;
  readOnly?: boolean;
}

/** Design variables: which ones change, their ranges, start values (empty: random). */
export default function VariablesTab({ spec, onSpec, readOnly }: Props) {
  const rows: Array<{ name: string; nominal: number | null; unit: string }> =
    spec.problem.kind === 'peec'
      ? variableCandidates(spec.problem.design).map((c) => ({ name: c.name, nominal: c.value, unit: c.unit }))
      : Array.from({ length: spec.problem.dim }, (_, i) => ({ name: `x${i + 1}`, nominal: null, unit: '' }));
  const byName = new Map(spec.variables.map((v) => [v.name, v]));

  const set = (vars: VariableSpec[]) => onSpec({ ...spec, variables: vars });
  const toggle = (name: string, nominal: number | null, on: boolean) => {
    if (!on) return set(spec.variables.filter((v) => v.name !== name));
    const [lower, upper] = nominal === null ? [-1, 1] : defaultRange(nominal);
    const order = rows.map((r) => r.name);
    const next = [...spec.variables, { name, lower, upper, start: nominal }];
    set(next.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)));
  };
  const patch = (name: string, p: Partial<VariableSpec>) =>
    set(spec.variables.map((v) => (v.name === name ? { ...v, ...p } : v)));

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Tick the variables the optimiser may change. Leave a start value empty to start it at a
        random value in its range (population methods: only the first member uses the start values).
        A fixed variable keeps its start value. {spec.problem.kind === 'peec' &&
          'Variables you do not tick keep their value from the design; derived variables follow.'}
      </Typography>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell padding="checkbox" />
            <TableCell>Variable</TableCell>
            <TableCell>In the design</TableCell>
            <TableCell>Lower</TableCell>
            <TableCell>Upper</TableCell>
            <TableCell>Start (empty: random)</TableCell>
            <TableCell>Fixed</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((r) => {
            const v = byName.get(r.name);
            return (
              <TableRow key={r.name} selected={!!v}>
                <TableCell padding="checkbox">
                  <Checkbox
                    checked={!!v}
                    disabled={readOnly}
                    onChange={(e) => toggle(r.name, r.nominal, e.target.checked)}
                    slotProps={{ input: { 'aria-label': `optimise ${r.name}` } }}
                  />
                </TableCell>
                <TableCell>
                  <code>{r.name}</code> {r.unit && <Typography component="span" variant="caption" color="text.secondary">[{r.unit}]</Typography>}
                </TableCell>
                <TableCell>{fmt(r.nominal)}</TableCell>
                {v ? (
                  <>
                    <TableCell>
                      <NumField value={v.lower} disabled={readOnly} onChange={(x) => x !== null && patch(r.name, { lower: x })} sx={{ width: 110 }} />
                    </TableCell>
                    <TableCell>
                      <NumField value={v.upper} disabled={readOnly} onChange={(x) => x !== null && patch(r.name, { upper: x })} sx={{ width: 110 }} />
                    </TableCell>
                    <TableCell>
                      <NumField
                        value={v.start}
                        allowEmpty
                        disabled={readOnly}
                        placeholder="random"
                        error={v.start !== null && (v.start < v.lower || v.start > v.upper)}
                        onChange={(x) => patch(r.name, { start: x })}
                        sx={{ width: 130 }}
                      />
                    </TableCell>
                    <TableCell>
                      <Tooltip title={v.start === null ? 'Set a start value to fix the variable' : ''}>
                        <span>
                          <Switch
                            size="small"
                            checked={!!v.fixed}
                            disabled={readOnly || v.start === null}
                            onChange={(e) => patch(r.name, { fixed: e.target.checked })}
                          />
                        </span>
                      </Tooltip>
                    </TableCell>
                  </>
                ) : (
                  <TableCell colSpan={4} />
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {!rows.length && (
        <Typography color="text.secondary">
          The design has no variables with a plain number. Add variables in the PEEC designer and use
          them in the element dimensions first.
        </Typography>
      )}
    </Stack>
  );
}
