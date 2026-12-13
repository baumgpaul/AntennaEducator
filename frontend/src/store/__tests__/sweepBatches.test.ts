/**
 * Frequency sweeps go to the solver in batches (one request per batch, a few
 * batches in parallel) instead of one request per frequency.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { solveMultiAntennaSweep } = vi.hoisted(() => ({ solveMultiAntennaSweep: vi.fn() }));
vi.mock('@/api/solver', () => ({ solveMultiAntennaSweep }));

import { BatchedSweep, sweepBatchSize } from '../sweepBatches';
import type { AntennaInput } from '@/types/api';

const antennas = [{ antenna_id: 'a' }] as unknown as AntennaInput[];
const base = { antennas, config: { ground_plane: false } };

const answer = (request: { frequencies: number[] }) =>
  Promise.resolve(request.frequencies.map((frequency) => ({ frequency, antenna_solutions: [] })));

const freqs = (n: number) => Array.from({ length: n }, (_, i) => 1e8 + i * 1e6);

describe('sweepBatchSize', () => {
  it('spreads a sweep over the parallel requests, 25 points at most', () => {
    expect(sweepBatchSize(1)).toBe(1);
    expect(sweepBatchSize(9)).toBe(3);
    expect(sweepBatchSize(100)).toBe(25);
    expect(sweepBatchSize(1000)).toBe(25);
  });
});

describe('BatchedSweep', () => {
  beforeEach(() => {
    solveMultiAntennaSweep.mockReset().mockImplementation(answer);
  });

  it('solves 100 points in 4 requests and returns them in order', async () => {
    const progress: number[] = [];
    const sweep = new BatchedSweep(100, (done) => progress.push(done));
    freqs(100).forEach((f, i) => sweep.push(base, i, f));

    const results = await sweep.results();

    expect(solveMultiAntennaSweep).toHaveBeenCalledTimes(4);
    expect(solveMultiAntennaSweep.mock.calls[0][0]).toEqual({
      frequencies: freqs(100).slice(0, 25),
      antennas,
      config: { ground_plane: false },
    });
    expect(results.map((r) => r.frequency)).toEqual(freqs(100));
    expect(progress).toEqual([25, 50, 75, 100]); // one progress step per batch
  });

  it('starts a new request when the geometry changes', async () => {
    const sweep = new BatchedSweep(4, () => {});
    const other = { antennas: [...antennas], config: base.config };
    sweep.push(base, 0, 1e8);
    sweep.push(base, 1, 2e8);
    sweep.push(other, 2, 1e8);
    sweep.push(other, 3, 2e8);

    await sweep.results();

    const sent = solveMultiAntennaSweep.mock.calls.map((c) => c[0]);
    expect(sent.map((r) => r.frequencies)).toEqual([[1e8], [2e8], [1e8], [2e8]]); // batch size 1 for 4 points
    expect(sent[2].antennas).toBe(other.antennas);
  });

  it('runs at most 4 requests at the same time', async () => {
    let running = 0;
    let peak = 0;
    solveMultiAntennaSweep.mockImplementation(async (request) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return answer(request);
    });
    const sweep = new BatchedSweep(400, () => {});
    freqs(400).forEach((f, i) => sweep.push(base, i, f));

    await sweep.results();

    expect(solveMultiAntennaSweep).toHaveBeenCalledTimes(16);
    expect(peak).toBe(4);
  });

  it('fails with the first error and sends no further batches', async () => {
    solveMultiAntennaSweep.mockRejectedValueOnce(new Error('solver down'));
    const sweep = new BatchedSweep(200, () => {});
    freqs(200).forEach((f, i) => sweep.push(base, i, f));

    await expect(sweep.results()).rejects.toThrow('solver down');
    expect(sweep.failure).toBeInstanceOf(Error);
    expect(solveMultiAntennaSweep.mock.calls.length).toBeLessThan(8);
  });
});
