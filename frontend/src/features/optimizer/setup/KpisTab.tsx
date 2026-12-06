import { Button, IconButton, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { Add, Delete } from '@mui/icons-material';
import type { Catalog, KpiSpec, OptimizationSpec } from '../api';
import { fedElements } from '../model';
import { NumField } from './fields';

interface Props {
  catalog: Catalog;
  spec: OptimizationSpec;
  onSpec: (spec: OptimizationSpec) => void;
  readOnly?: boolean;
}

const PARTS = [
  ['re', 'Re Z [Ω]'],
  ['im', 'Im Z [Ω]'],
  ['abs', '|Z| [Ω]'],
  ['s11_db', 'S11 [dB]'],
  ['vswr', 'VSWR'],
] as const;

function uniqueName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  let i = 2;
  while (taken.includes(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

/** What to measure on each design (PEEC problems; test functions have their own KPIs). */
export default function KpisTab({ catalog, spec, onSpec, readOnly }: Props) {
  if (spec.problem.kind !== 'peec') {
    const b = catalog.benchmarks.find((x) => spec.problem.kind === 'benchmark' && x.key === spec.problem.function);
    return (
      <Typography color="text.secondary">
        A test function has fixed KPIs: {(b?.kpis ?? ['f']).map((k) => <code key={k}>{k} </code>)}
      </Typography>
    );
  }
  const problem = spec.problem;
  const fed = fedElements(problem.design);
  const setKpis = (kpis: KpiSpec[], renamed?: [string, string]) =>
    onSpec({
      ...spec,
      problem: { ...problem, kpis },
      cost: renamed
        ? spec.cost.map((t) => (t.kpi === renamed[0] ? { ...t, kpi: renamed[1] } : t))
        : spec.cost,
    });
  const patch = (i: number, p: Partial<KpiSpec>) => {
    const old = problem.kpis[i];
    const next = problem.kpis.map((k, j) => (j === i ? { ...k, ...p } : k));
    setKpis(next, p.name !== undefined && p.name !== old.name ? [old.name, p.name] : undefined);
  };
  const add = () =>
    setKpis([
      ...problem.kpis,
      {
        name: uniqueName('D', problem.kpis.map((k) => k.name)),
        kind: 'directivity',
        theta: 90,
        phi: 0,
        unit: 'dB',
      },
    ]);

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Angles: θ from +z, φ from +x in the xy-plane (θ = 90°, φ = 0° is +x). Directivity uses the
        radiated power from the solver's power balance; gain includes the losses. A cut is the full
        great circle through the direction: "φ plane" keeps φ (θ varies), "θ plane" keeps θ.
      </Typography>
      {problem.kpis.map((k, i) => {
        const params = catalog.kpis.find((c) => c.kind === k.kind)?.params ?? [];
        const has = (p: string) => params.includes(p);
        return (
          <Paper key={i} variant="outlined" sx={{ p: 1.5 }}>
            <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <TextField
                size="small"
                label="Name"
                value={k.name}
                disabled={readOnly}
                error={!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k.name)}
                onChange={(e) => patch(i, { name: e.target.value })}
                sx={{ width: 130 }}
              />
              <TextField
                select
                size="small"
                label="Kind"
                value={k.kind}
                disabled={readOnly}
                onChange={(e) => patch(i, { kind: e.target.value, element: e.target.value === 'impedance' ? k.element ?? fed[0]?.id : k.element })}
                sx={{ width: 300 }}
              >
                {catalog.kpis.map((c) => (
                  <MenuItem key={c.kind} value={c.kind}>
                    {c.label}
                  </MenuItem>
                ))}
              </TextField>
              {has('element') && (
                <TextField select size="small" label="Fed element" value={k.element ?? ''} disabled={readOnly} onChange={(e) => patch(i, { element: e.target.value || null })} sx={{ width: 170 }}>
                  {fed.map((e) => (
                    <MenuItem key={e.id} value={e.id}>
                      {e.name}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              {has('part') && (
                <TextField select size="small" label="Quantity" value={k.part ?? 're'} disabled={readOnly} onChange={(e) => patch(i, { part: e.target.value as KpiSpec['part'] })} sx={{ width: 130 }}>
                  {PARTS.map(([v, l]) => (
                    <MenuItem key={v} value={v}>
                      {l}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              {has('z0') && (k.part === 's11_db' || k.part === 'vswr') && (
                <NumField label="Z0 [Ω]" value={k.z0 ?? 50} disabled={readOnly} onChange={(v) => v !== null && patch(i, { z0: v })} sx={{ width: 90 }} />
              )}
              {has('theta') && (
                <NumField label="θ [°]" value={k.theta ?? 90} disabled={readOnly} onChange={(v) => v !== null && patch(i, { theta: v })} sx={{ width: 80 }} />
              )}
              {has('phi') && (
                <NumField label="φ [°]" value={k.phi ?? 0} disabled={readOnly} onChange={(v) => v !== null && patch(i, { phi: v })} sx={{ width: 80 }} />
              )}
              {has('plane') && (
                <TextField select size="small" label="Cut" value={k.plane ?? 'phi'} disabled={readOnly} onChange={(e) => patch(i, { plane: e.target.value as 'phi' | 'theta' })} sx={{ width: 120 }}>
                  <MenuItem value="phi">φ plane</MenuItem>
                  <MenuItem value="theta">θ plane</MenuItem>
                </TextField>
              )}
              {has('unit') && (
                <TextField select size="small" label="Unit" value={k.unit ?? 'dB'} disabled={readOnly} onChange={(e) => patch(i, { unit: e.target.value as 'dB' | 'linear' })} sx={{ width: 100 }}>
                  <MenuItem value="dB">dB</MenuItem>
                  <MenuItem value="linear">linear</MenuItem>
                </TextField>
              )}
              {has('point') &&
                (['x', 'y', 'z'] as const).map((ax, j) => (
                  <NumField
                    key={ax}
                    label={`${ax} [m]`}
                    value={k.point?.[j] ?? 0}
                    disabled={readOnly}
                    onChange={(v) => {
                      if (v === null) return;
                      const pt = [...(k.point ?? [1, 0, 0])] as [number, number, number];
                      pt[j] = v;
                      patch(i, { point: pt });
                    }}
                    sx={{ width: 90 }}
                  />
                ))}
              {has('field') && (
                <TextField select size="small" label="Field" value={k.field ?? 'E'} disabled={readOnly} onChange={(e) => patch(i, { field: e.target.value as 'E' | 'H' })} sx={{ width: 90 }}>
                  <MenuItem value="E">|E| [V/m]</MenuItem>
                  <MenuItem value="H">|H| [A/m]</MenuItem>
                </TextField>
              )}
              <IconButton
                aria-label={`remove KPI ${k.name}`}
                disabled={readOnly || problem.kpis.length <= 1}
                onClick={() => setKpis(problem.kpis.filter((_, j) => j !== i))}
                sx={{ ml: 'auto' }}
              >
                <Delete />
              </IconButton>
            </Stack>
          </Paper>
        );
      })}
      {!readOnly && (
        <Button startIcon={<Add />} onClick={add} disabled={problem.kpis.length >= 20} sx={{ alignSelf: 'flex-start' }}>
          Add KPI
        </Button>
      )}
    </Stack>
  );
}
