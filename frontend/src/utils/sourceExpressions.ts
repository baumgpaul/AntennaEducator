/**
 * Excitation expressions of an element's sources (no re-mesh needed):
 *   sourceAmplitude  magnitude of the first source
 *   sourcePhase      its phase in degrees
 * The first source gets A·e^{jφ}; the others keep their ratio to it, so a
 * balanced ±V pair stays balanced. Same rule as the server-side rebuild
 * (backend/optimizer/peec_model.py apply_source_expressions).
 */
import type { Source } from '@/types/models';
import { parseComplexString } from './complexNumber';

export const SOURCE_EXPR_KEYS = ['sourceAmplitude', 'sourcePhase'] as const;

type C = { re: number; im: number };

function toComplex(amplitude: Source['amplitude'] | undefined): C {
  if (typeof amplitude === 'number') return { re: amplitude, im: 0 };
  if (typeof amplitude === 'string') {
    const z = parseComplexString(amplitude);
    if (z) return { re: z.real, im: z.imag };
    const x = Number(amplitude);
    return Number.isFinite(x) ? { re: x, im: 0 } : { re: 1, im: 0 };
  }
  if (amplitude && typeof amplitude === 'object' && 'real' in amplitude) {
    return { re: amplitude.real, im: amplitude.imag ?? 0 };
  }
  return { re: 1, im: 0 };
}

export function hasSourceExpressions(resolved: Record<string, number>): boolean {
  return SOURCE_EXPR_KEYS.some((k) => k in resolved);
}

/** New sources with the excitation from the resolved expressions (unchanged if none). */
export function applySourceExpressions(
  sources: Source[] | undefined,
  resolved: Record<string, number>,
): Source[] | undefined {
  if (!sources || sources.length === 0 || !hasSourceExpressions(resolved)) return sources;
  const first = toComplex(sources[0].amplitude);
  const mag0 = Math.hypot(first.re, first.im);
  const magnitude = resolved.sourceAmplitude ?? mag0;
  const phaseDeg = resolved.sourcePhase ?? (mag0 > 0 ? (Math.atan2(first.im, first.re) * 180) / Math.PI : 0);
  const ph = (phaseDeg * Math.PI) / 180;
  const target: C = { re: magnitude * Math.cos(ph), im: magnitude * Math.sin(ph) };
  const d = first.re * first.re + first.im * first.im;
  return sources.map((s) => {
    const z = toComplex(s.amplitude);
    // ratio = z / first (1 when the first source is zero)
    const ratio: C = d > 0
      ? { re: (z.re * first.re + z.im * first.im) / d, im: (z.im * first.re - z.re * first.im) / d }
      : { re: 1, im: 0 };
    return {
      ...s,
      amplitude: {
        real: target.re * ratio.re - target.im * ratio.im,
        imag: target.re * ratio.im + target.im * ratio.re,
      },
    };
  });
}

/** True when applying the expressions would change the excitation. */
export function sourceExcitationChanged(
  sources: Source[] | undefined,
  resolved: Record<string, number>,
): boolean {
  const next = applySourceExpressions(sources, resolved);
  if (!sources || !next || next === sources) return false;
  return sources.some((s, i) => {
    const a = toComplex(s.amplitude);
    const b = toComplex(next[i].amplitude);
    return Math.abs(a.re - b.re) > 1e-12 || Math.abs(a.im - b.im) > 1e-12;
  });
}
