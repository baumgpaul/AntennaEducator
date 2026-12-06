/**
 * Optimizer Lab charts. Colour: blue = data, orange = highlight (selected
 * design, Pareto front); design quality (cost rank) on the sequential blue ramp.
 * Each chart has hover tooltips; clicking a design selects it everywhere.
 */
import { useMemo, useState } from 'react';
import { Box, Typography, useTheme } from '@mui/material';
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import type { Evaluation, IterationRecord, VariableSpec } from '../api';
import { fmt } from '../format';
import { chartInk, qualityByRank, qualityColor, seriesColor } from './palette';

type Mode = 'light' | 'dark';

function useInk() {
  const mode = useTheme().palette.mode as Mode;
  return { mode, ink: chartInk(mode) };
}

export function ChartCard({ title, subtitle, children, height = 260 }: { title: string; subtitle?: string; children: React.ReactNode; height?: number }) {
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5, minWidth: 0 }}>
      <Typography variant="subtitle2">{title}</Typography>
      {subtitle && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          {subtitle}
        </Typography>
      )}
      <Box sx={{ height, mt: 1 }}>{children}</Box>
    </Box>
  );
}

/** Cost range that keeps outliers (failed or terrible designs) from flattening the plot. */
function robustDomain(values: number[]): [number, number] | ['auto', 'auto'] {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length < 5) return ['auto', 'auto'];
  const lo = v[0];
  const hi = v[Math.floor(0.9 * (v.length - 1))];
  const pad = (hi - lo) * 0.05 || Math.abs(lo) * 0.05 || 1;
  return [lo - pad, hi + pad];
}

// --- convergence ------------------------------------------------------------------

export function ConvergenceChart({ evaluations, onSelect }: { evaluations: Evaluation[]; onSelect: (id: number) => void }) {
  const { mode, ink } = useInk();
  const { points, best } = useMemo(() => {
    const pts = evaluations.filter((e) => e.cost !== null).map((e) => ({ id: e.id, cost: e.cost as number }));
    const bst: Array<{ id: number; best: number | null }> = [];
    let b = Infinity;
    for (const e of evaluations) {
      if (e.cost !== null && e.cost < b) b = e.cost;
      bst.push({ id: e.id, best: Number.isFinite(b) ? b : null });
    }
    return { points: pts, best: bst };
  }, [evaluations]);
  const domain = robustDomain(points.map((p) => p.cost));
  return (
    <ResponsiveContainer>
      <ComposedChart margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
        <CartesianGrid stroke={ink.grid} vertical={false} />
        <XAxis dataKey="id" type="number" domain={[0, 'dataMax']} name="design" tick={{ fontSize: 11, fill: ink.secondary }} stroke={ink.axis} />
        <YAxis dataKey="cost" type="number" domain={domain} allowDataOverflow tickFormatter={(v) => fmt(v, 3)} width={56} tick={{ fontSize: 11, fill: ink.secondary }} stroke={ink.axis} />
        <Tooltip formatter={(v) => fmt(Number(v))} labelFormatter={(l) => `design ${l}`} />
        <Legend wrapperStyle={{ fontSize: 12, color: ink.secondary }} />
        <Scatter name="each design" data={points} dataKey="cost" fill={ink.muted} shape="circle" isAnimationActive={false} onClick={(d) => onSelect((d as unknown as { id: number }).id)} />
        <Line name="best so far" data={best} dataKey="best" type="stepAfter" stroke={seriesColor(0, mode)} strokeWidth={2} dot={false} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function DiversityChart({ iterations }: { iterations: IterationRecord[] }) {
  const { mode, ink } = useInk();
  return (
    <ResponsiveContainer>
      <LineChart data={iterations} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
        <CartesianGrid stroke={ink.grid} vertical={false} />
        <XAxis dataKey="iteration" type="number" domain={[1, 'dataMax']} tick={{ fontSize: 11, fill: ink.secondary }} stroke={ink.axis} />
        <YAxis domain={[0, 'auto']} width={40} unit="%" tick={{ fontSize: 11, fill: ink.secondary }} stroke={ink.axis} />
        <Tooltip formatter={(v) => `${fmt(Number(v), 3)} %`} labelFormatter={(l) => `iteration ${l}`} />
        <Line dataKey="diversity" name="spread" stroke={seriesColor(0, mode)} strokeWidth={2} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

// --- scatter of designs (KPI traces, KPI vs KPI, variable landscape) -----------------

interface Pt {
  id: number;
  x: number;
  y: number;
  q: number;
}

export function DesignScatter({
  evaluations,
  x,
  y,
  xLabel,
  yLabel,
  selected,
  onSelect,
  front,
}: {
  evaluations: Evaluation[];
  x: (e: Evaluation) => number | null | undefined;
  y: (e: Evaluation) => number | null | undefined;
  xLabel: string;
  yLabel: string;
  selected: number | null;
  onSelect: (id: number) => void;
  /** ids of a front to draw as a line (e.g. Pareto) */
  front?: number[];
}) {
  const { mode, ink } = useInk();
  const data = useMemo(() => {
    const q = qualityByRank(evaluations.map((e) => e.cost));
    const pts: Pt[] = [];
    evaluations.forEach((e, i) => {
      const xv = x(e), yv = y(e);
      if (typeof xv === 'number' && typeof yv === 'number' && Number.isFinite(xv) && Number.isFinite(yv))
        pts.push({ id: e.id, x: xv, y: yv, q: q[i] });
    });
    return pts.sort((a, b) => a.q - b.q); // best drawn last (on top)
  }, [evaluations, x, y]);
  const sel = data.filter((p) => p.id === selected);
  const frontPts = useMemo(() => {
    if (!front?.length) return [];
    const byId = new Map(data.map((p) => [p.id, p]));
    return front.map((id) => byId.get(id)).filter((p): p is Pt => !!p).sort((a, b) => a.x - b.x);
  }, [front, data]);
  const pick = (d: unknown) => onSelect((d as { id: number }).id);
  return (
    <ResponsiveContainer>
      <ScatterChart margin={{ top: 8, right: 12, bottom: 16, left: 4 }}>
        <CartesianGrid stroke={ink.grid} />
        <XAxis dataKey="x" type="number" name={xLabel} domain={['auto', 'auto']} tickFormatter={(v) => fmt(v, 3)} tick={{ fontSize: 11, fill: ink.secondary }} stroke={ink.axis} label={{ value: xLabel, position: 'insideBottom', offset: -8, fontSize: 11, fill: ink.secondary }} />
        <YAxis dataKey="y" type="number" name={yLabel} domain={['auto', 'auto']} tickFormatter={(v) => fmt(v, 3)} width={56} tick={{ fontSize: 11, fill: ink.secondary }} stroke={ink.axis} label={{ value: yLabel, angle: -90, position: 'insideLeft', fontSize: 11, fill: ink.secondary }} />
        <ZAxis range={[36, 36]} />
        <Tooltip
          cursor={{ strokeDasharray: '3 3' }}
          content={({ payload }) => {
            const p = payload?.[0]?.payload as Pt | undefined;
            if (!p) return null;
            return (
              <Box sx={{ bgcolor: 'background.paper', border: 1, borderColor: 'divider', p: 1, fontSize: 12 }}>
                design {p.id}
                <br />
                {xLabel} = {fmt(p.x)}
                <br />
                {yLabel} = {fmt(p.y)}
              </Box>
            );
          }}
        />
        <Scatter
          data={data}
          isAnimationActive={false}
          onClick={pick}
          shape={(props: unknown) => {
            const { cx, cy, payload } = props as { cx: number; cy: number; payload: Pt };
            return <circle cx={cx} cy={cy} r={4} fill={qualityColor(payload.q, mode)} stroke={ink.surface} strokeWidth={1} style={{ cursor: 'pointer' }} />;
          }}
        />
        {frontPts.length > 1 && (
          <Scatter data={frontPts} line={{ stroke: seriesColor(1, mode), strokeWidth: 2 }} shape={() => <g />} isAnimationActive={false} legendType="none" />
        )}
        {sel.length > 0 && (
          <Scatter
            data={sel}
            isAnimationActive={false}
            shape={(props: unknown) => {
              const { cx, cy } = props as { cx: number; cy: number };
              return <circle cx={cx} cy={cy} r={7} fill={seriesColor(1, mode)} stroke={ink.surface} strokeWidth={2} />;
            }}
          />
        )}
      </ScatterChart>
    </ResponsiveContainer>
  );
}

// --- parallel coordinates -------------------------------------------------------------

/**
 * One polyline per design over the free variables (each axis its own range),
 * best designs on top; the cost is the last axis. Click a line to select it.
 */
export function ParallelCoordinates({
  evaluations,
  variables,
  selected,
  onSelect,
  limit = 150,
}: {
  evaluations: Evaluation[];
  variables: VariableSpec[];
  selected: number | null;
  onSelect: (id: number) => void;
  limit?: number;
}) {
  const { mode, ink } = useInk();
  const [hover, setHover] = useState<number | null>(null);
  const axes = variables.filter((v) => !v.fixed);
  const shown = useMemo(() => {
    const ok = evaluations.filter((e) => e.cost !== null);
    const best = [...ok].sort((a, b) => (a.cost as number) - (b.cost as number)).slice(0, limit);
    const sel = selected === null ? undefined : evaluations.find((e) => e.id === selected);
    if (sel && !best.includes(sel)) best.push(sel);
    return best;
  }, [evaluations, limit, selected]);
  const costs = shown.map((e) => e.cost).filter((c): c is number => c !== null);
  const cmin = Math.min(...costs), cmax = Math.max(...costs);
  const W = 640, H = 240, padX = 40, padTop = 22, padBottom = 26;
  const n = axes.length + 1;
  const ax = (i: number) => padX + ((W - 2 * padX) * i) / Math.max(1, n - 1);
  const yv = (t: number) => padTop + (1 - t) * (H - padTop - padBottom);
  const q = qualityByRank(shown.map((e) => e.cost));
  const line = (e: Evaluation) =>
    [
      ...axes.map((v, i) => `${ax(i)},${yv((e.values[v.name] - v.lower) / (v.upper - v.lower || 1))}`),
      `${ax(n - 1)},${yv(cmax > cmin ? 1 - ((e.cost as number) - cmin) / (cmax - cmin) : 0.5)}`,
    ].join(' ');
  const order = shown.map((_, i) => i).sort((a, b) => q[a] - q[b]);
  const sel = shown.find((e) => e.id === selected);
  const hov = shown.find((e) => e.id === hover);
  return (
    <Box sx={{ position: 'relative', width: '100%', height: '100%' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" preserveAspectRatio="none" role="img" aria-label="Parallel coordinates of the best designs">
        {order.map((i) => (
          <polyline
            key={shown[i].id}
            points={line(shown[i])}
            fill="none"
            stroke={qualityColor(q[i], mode)}
            strokeWidth={hover === shown[i].id ? 3 : 1.2}
            strokeOpacity={0.85}
            style={{ cursor: 'pointer' }}
            onMouseEnter={() => setHover(shown[i].id)}
            onMouseLeave={() => setHover(null)}
            onClick={() => onSelect(shown[i].id)}
          />
        ))}
        {sel && <polyline points={line(sel)} fill="none" stroke={ink.surface} strokeWidth={5} pointerEvents="none" />}
        {sel && <polyline points={line(sel)} fill="none" stroke={seriesColor(1, mode)} strokeWidth={3} pointerEvents="none" />}
        {[...axes.map((v) => [v.name, v.lower, v.upper] as const), ['cost', cmax, cmin] as const].map(([name, lo, hi], i) => (
          <g key={name}>
            <line x1={ax(i)} x2={ax(i)} y1={padTop} y2={H - padBottom} stroke={ink.axis} />
            <text x={ax(i)} y={12} textAnchor="middle" fontSize={11} fill={ink.primary}>
              {name}
            </text>
            <text x={ax(i)} y={H - padBottom + 12} textAnchor="middle" fontSize={9} fill={ink.secondary}>
              {fmt(lo, 3)}
            </text>
            <text x={ax(i)} y={padTop - 2} textAnchor="middle" fontSize={9} fill={ink.secondary} dy={-0}>
              {''}
            </text>
            <text x={ax(i) + 3} y={padTop + 8} fontSize={9} fill={ink.secondary}>
              {fmt(hi, 3)}
            </text>
          </g>
        ))}
      </svg>
      {hov && (
        <Box sx={{ position: 'absolute', right: 4, top: 0, bgcolor: 'background.paper', border: 1, borderColor: 'divider', p: 0.5, fontSize: 12, pointerEvents: 'none' }}>
          design {hov.id}: cost {fmt(hov.cost)}
        </Box>
      )}
    </Box>
  );
}

// --- solution views ----------------------------------------------------------------

/** Directivity cuts as a polar plot, normalised to the overall maximum (dB rings). */
export function PolarPattern({ cuts, range = 30 }: { cuts: Array<{ name: string; dbi: number[] }>; range?: number }) {
  const { mode, ink } = useInk();
  const [hover, setHover] = useState<string | null>(null);
  const max = Math.max(...cuts.flatMap((c) => c.dbi));
  const R = 100, C = 120;
  const r = (d: number) => (Math.max(d - max, -range) / range + 1) * R;
  const path = (dbi: number[]) =>
    dbi
      .map((d, i) => {
        const a = (i * Math.PI) / 180;
        // angle 0 at the top for elevation-type cuts is confusing: 0 to the right, counter-clockwise
        return `${i ? 'L' : 'M'}${(C + r(d) * Math.cos(a)).toFixed(2)},${(C - r(d) * Math.sin(a)).toFixed(2)}`;
      })
      .join(' ') + 'Z';
  return (
    <Box>
      <svg viewBox="0 0 240 240" width="100%" style={{ maxWidth: 320 }} role="img" aria-label="Radiation pattern cuts">
        {[0, 10, 20, 30].filter((d) => d <= range).map((d) => (
          <g key={d}>
            <circle cx={C} cy={C} r={(1 - d / range) * R} fill="none" stroke={ink.grid} />
            <text x={C + 2} y={C - (1 - d / range) * R + 9} fontSize={7} fill={ink.secondary}>
              {d ? `−${d} dB` : `${fmt(max, 3)} dBi`}
            </text>
          </g>
        ))}
        <line x1={C - R} x2={C + R} y1={C} y2={C} stroke={ink.grid} />
        <line x1={C} x2={C} y1={C - R} y2={C + R} stroke={ink.grid} />
        {cuts.map((c, k) => (
          <path
            key={c.name}
            d={path(c.dbi)}
            fill="none"
            stroke={seriesColor(k === 0 ? 0 : 1, mode)}
            strokeWidth={hover === c.name ? 3 : 2}
            onMouseEnter={() => setHover(c.name)}
            onMouseLeave={() => setHover(null)}
          >
            <title>
              {c.name}: max {fmt(Math.max(...c.dbi), 3)} dBi
            </title>
          </path>
        ))}
      </svg>
      <Box sx={{ display: 'flex', gap: 2, fontSize: 12, color: 'text.secondary' }}>
        {cuts.map((c, k) => (
          <Box key={c.name} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Box sx={{ width: 14, height: 3, bgcolor: seriesColor(k === 0 ? 0 : 1, mode), borderRadius: 1 }} />
            {c.name}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

/** Wires of a design projected on a plane (top view: x-y, side view: x-z). */
export function WireView({
  antennas,
  plane,
}: {
  antennas: Array<{ antenna_id: string; nodes: number[][]; edges: number[][] }>;
  plane: 'xy' | 'xz';
}) {
  const { mode, ink } = useInk();
  const [i, j] = plane === 'xy' ? [0, 1] : [0, 2];
  const all = antennas.flatMap((a) => a.nodes);
  if (!all.length) return null;
  const xs = all.map((p) => p[i]), ys = all.map((p) => p[j]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  const pad = span * 0.08;
  const vb = `${x0 - pad} ${-(y1 + pad)} ${x1 - x0 + 2 * pad || span} ${y1 - y0 + 2 * pad || span}`;
  return (
    <svg viewBox={vb} width="100%" height={180} role="img" aria-label={`Wires, ${plane} view`}>
      <line x1={x0 - pad} x2={x1 + pad} y1={0} y2={0} stroke={ink.grid} strokeWidth={span / 400} />
      {antennas.map((a) =>
        a.edges.map(([s, e], k) => {
          if (s <= 0 || e <= 0) return null; // edges to ground (node 0)
          const p = a.nodes[s - 1], q = a.nodes[e - 1];
          return <line key={`${a.antenna_id}-${k}`} x1={p[i]} y1={-p[j]} x2={q[i]} y2={-q[j]} stroke={seriesColor(0, mode)} strokeWidth={span / 120} strokeLinecap="round" />;
        }),
      )}
    </svg>
  );
}
