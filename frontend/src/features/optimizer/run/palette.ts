/**
 * Chart colours of the Optimizer Lab (validated: categorical slots 1-2 of the
 * reference palette, light and dark; sequential blue ramp for the cost).
 */
type Mode = 'light' | 'dark';

const SERIES: Record<Mode, string[]> = {
  light: ['#257de0', '#f47230'],
  dark: ['#338ced', '#e76624'],
};

/** Slot 0: data, slot 1: highlight (selected design, Pareto front, start design). */
export function seriesColor(slot: 0 | 1, mode: Mode): string {
  return SERIES[mode][slot];
}

export function chartInk(mode: Mode) {
  return mode === 'dark'
    ? { surface: '#191919', primary: '#efefef', secondary: '#9c9c9c', grid: '#303030', axis: '#474747', muted: '#5a5a5a' }
    : { surface: '#ffffff', primary: '#191919', secondary: '#666666', grid: '#e7e7e7', axis: '#c2c2c2', muted: '#c2c2c2' };
}

// Blue ramp, light -> dark (steps 250 ... 700)
const RAMP = ['#84b9f3', '#6aabf1', '#519ced', '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac', '#0f4a96', '#0e3d7e'];

/**
 * Colour for a design by quality q in [0, 1] (1 = best). Light mode: better =
 * darker; dark mode: better = lighter (prominent against the dark surface).
 */
export function qualityColor(q: number, mode: Mode): string {
  const t = Math.max(0, Math.min(1, q));
  const ramp = mode === 'dark' ? [...RAMP.slice(0, 9)].reverse() : RAMP;
  return ramp[Math.round(t * (ramp.length - 1))];
}

/** Quality of each cost: rank-based, so a few huge costs do not wash out the rest. */
export function qualityByRank(costs: Array<number | null>): number[] {
  const idx = costs
    .map((c, i) => [c, i] as const)
    .filter(([c]) => c !== null)
    .sort((a, b) => (a[0] as number) - (b[0] as number));
  const q = costs.map(() => 0);
  const n = idx.length;
  idx.forEach(([, i], r) => {
    q[i] = n > 1 ? 1 - r / (n - 1) : 1;
  });
  return q;
}
