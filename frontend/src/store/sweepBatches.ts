/**
 * Frequency sweeps in batches.
 *
 * A sweep used to send one /solve/multi request per frequency: a class of 30
 * students with 100-point sweeps meant 3000 Lambda invocations and throttling.
 * Now consecutive points with the same geometry go to /solve/multi/sweep in
 * batches of up to 25 frequencies, with up to 4 batches running in parallel
 * (throttled requests are retried by the API client). The results are the
 * same /solve/multi responses, so the stored sweep format does not change.
 */
import { solveMultiAntennaSweep } from '@/api/solver';
import type { AntennaInput, MultiAntennaSolutionResponse, SolverConfiguration } from '@/types/api';

export const SWEEP_BATCH_MAX = 25;
export const SWEEP_CONCURRENCY = 4;

/** Points per request: spread the sweep over the parallel requests, 25 at most. */
export function sweepBatchSize(totalPoints: number): number {
  return Math.max(1, Math.min(SWEEP_BATCH_MAX, Math.ceil(totalPoints / SWEEP_CONCURRENCY)));
}

/** The frequency-independent part of a solve request (one geometry). */
export interface SweepGeometry {
  antennas: AntennaInput[];
  config?: SolverConfiguration;
}

interface OpenBatch {
  geometry: SweepGeometry;
  indices: number[];
  frequencies: number[];
}

/**
 * Collects sweep points (in order) and solves them in batches while more are
 * pushed. Points share a request only if they were pushed with the same
 * geometry object, one after another.
 */
export class BatchedSweep {
  failure: unknown = undefined;

  private readonly batchSize: number;
  private readonly responses: MultiAntennaSolutionResponse[];
  private readonly pending: Promise<void>[] = [];
  private readonly queue: Array<() => void> = [];
  private open: OpenBatch | null = null;
  private running = 0;
  private done = 0;

  constructor(
    private readonly total: number,
    private readonly onProgress: (done: number, total: number) => void,
  ) {
    this.batchSize = sweepBatchSize(total);
    this.responses = new Array(total);
  }

  push(geometry: SweepGeometry, index: number, frequency: number): void {
    if (this.open && (this.open.geometry !== geometry || this.open.indices.length >= this.batchSize)) {
      this.flush();
    }
    this.open ??= { geometry, indices: [], frequencies: [] };
    this.open.indices.push(index);
    this.open.frequencies.push(frequency);
  }

  /** All responses, in point order; rejects with the first failure. */
  async results(): Promise<MultiAntennaSolutionResponse[]> {
    this.flush();
    await Promise.all(this.pending);
    if (this.failure !== undefined) throw this.failure;
    return this.responses;
  }

  private flush(): void {
    const batch = this.open;
    this.open = null;
    if (!batch) return;
    this.pending.push(
      new Promise<void>((resolve) => {
        this.queue.push(() => {
          this.solve(batch)
            .catch((error) => {
              this.failure ??= error;
            })
            .finally(() => {
              this.running--;
              resolve();
              this.next();
            });
        });
        this.next();
      }),
    );
  }

  private next(): void {
    while (this.running < SWEEP_CONCURRENCY && this.queue.length > 0) {
      this.running++;
      this.queue.shift()!();
    }
  }

  private async solve({ geometry, indices, frequencies }: OpenBatch): Promise<void> {
    if (this.failure !== undefined) return; // an earlier batch failed: send no more
    const results = await solveMultiAntennaSweep({
      frequencies,
      antennas: geometry.antennas,
      ...(geometry.config ? { config: geometry.config } : {}),
    });
    if (results.length !== indices.length) {
      throw new Error(`The solver returned ${results.length} of ${indices.length} sweep points`);
    }
    indices.forEach((index, i) => {
      this.responses[index] = results[i];
    });
    this.done += indices.length;
    this.onProgress(this.done, this.total);
  }
}
