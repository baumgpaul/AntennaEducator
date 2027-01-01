import { describe, it, expect } from 'vitest';
import { packResults, unpackResults, PACK_THRESHOLD } from '../packedResults';
import { frequencySweepFromStudy } from '../studySweep';
import type { ParameterStudyResult } from '@/types/parameterStudy';

/** A frequency study whose JSON is well above the packing threshold. */
function study(points: number, segments = 20): ParameterStudyResult {
  return {
    config: { sweepVariables: [] },
    gridPoints: [],
    totalTimeMs: 1,
    results: Array.from({ length: points }, (_, i) => ({
      point: { values: { freq: 1e8 + i * 123456.789 }, indices: [i] },
      converged: true,
      solverResponse: {
        frequency: 1e8 + i * 123456.789,
        antenna_solutions: [
          {
            antenna_id: 'a',
            branch_currents: Array.from({ length: segments }, (_, k) => ({
              real: Math.sin(i + k) / 7,
              imag: Math.cos(i * k) / 7e5,
            })),
          },
        ],
      },
    })),
  } as unknown as ParameterStudyResult;
}

describe('packed results', () => {
  it('leaves small results alone', async () => {
    expect(await packResults({ results: { frequency: 1 } })).toBeNull();
    expect(await packResults(null)).toBeNull();
  });

  it('brings a long sweep back: frequencies exactly, currents to 9 digits', async () => {
    const parameterStudy = study(1500);
    const sent = { parameterStudy, frequencySweep: frequencySweepFromStudy(parameterStudy), note: 'Ω' };
    expect(JSON.stringify(sent).length).toBeGreaterThan(PACK_THRESHOLD);

    const packed = (await packResults(sent))!;
    expect(packed.length).toBeLessThan(JSON.stringify(sent).length / 3);

    const back = await unpackResults(packed);
    expect(back.note).toBe('Ω');
    expect(back.frequencySweep).toBeNull(); // rebuilt when the project is loaded
    const rebuilt = frequencySweepFromStudy(back.parameterStudy as ParameterStudyResult)!;
    expect(rebuilt.frequencies).toEqual(sent.frequencySweep!.frequencies);
    type Solution = { branch_currents: { real: number }[] };
    const first = (s: typeof rebuilt) =>
      (s.results[700].antenna_solutions[0] as unknown as Solution).branch_currents[3].real;
    expect(first(rebuilt)).toBeCloseTo(first(sent.frequencySweep!), 9);
  });

  it('keeps a frequency sweep that is not a copy of the study', async () => {
    const frequencySweep = frequencySweepFromStudy(study(1500));
    const back = await unpackResults((await packResults({ parameterStudy: null, frequencySweep }))!);
    expect((back.frequencySweep as typeof frequencySweep)!.frequencies).toHaveLength(1500);
  });
});
