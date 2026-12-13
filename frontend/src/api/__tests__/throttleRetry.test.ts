/**
 * A whole class solving at once hits the Lambdas' reserved concurrency: AWS
 * answers 429 (or 503) at once. The compute clients wait and retry with
 * exponential backoff and jitter instead of showing the error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';

/** Answer the queued statuses in order (200 once the queue is empty). */
function respondWith(client: AxiosInstance, statuses: number[]) {
  const queue = [...statuses];
  const calls: number[] = [];
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    calls.push(Date.now());
    const status = queue.shift() ?? 200;
    const response = { data: { ok: status === 200 }, status, statusText: '', headers: {}, config };
    if (status >= 400) {
      throw new AxiosError(`status ${status}`, 'ERR_BAD_RESPONSE', config, undefined, response);
    }
    return response;
  };
  return calls;
}

async function clients() {
  vi.resetModules();
  return import('../client');
}

describe('retry of throttled compute requests', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries 429 until the request goes through', async () => {
    const { solverClient } = await clients();
    const calls = respondWith(solverClient, [429, 429, 429]);

    const pending = solverClient.post('/api/solve/multi', { frequency: 3e8 });
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toMatchObject({ data: { ok: true } });
    expect(calls).toHaveLength(4);
  });

  it('retries 503 as well, on every compute client', async () => {
    const { preprocessorClient, postprocessorClient } = await clients();
    for (const client of [preprocessorClient, postprocessorClient]) {
      const calls = respondWith(client, [503]);
      const pending = client.get('/x');
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ status: 200 });
      expect(calls).toHaveLength(2);
    }
  });

  it('gives up after 10 retries (about 15 s) with the 429 error', async () => {
    const { solverClient } = await clients();
    const calls = respondWith(solverClient, Array(20).fill(429));

    const pending = solverClient.post('/api/jobs/solve', {});
    const outcome = expect(pending).rejects.toMatchObject({ status: 429 });
    await vi.runAllTimersAsync();
    await outcome;

    expect(calls).toHaveLength(11);
    const waited = calls[calls.length - 1] - calls[0];
    expect(waited).toBeGreaterThan(8_000);
    expect(waited).toBeLessThanOrEqual(16_000);
  });

  it('does not retry other errors', async () => {
    const { solverClient } = await clients();
    const calls = respondWith(solverClient, [500]);
    const pending = solverClient.post('/api/solve/multi', {});
    const outcome = expect(pending).rejects.toMatchObject({ status: 500 });
    await vi.runAllTimersAsync();
    await outcome;
    expect(calls).toHaveLength(1);
  });

  it('leaves the projects and auth clients alone (not idempotent)', async () => {
    const { projectsClient, authClient } = await clients();
    for (const client of [projectsClient, authClient]) {
      const calls = respondWith(client, [429]);
      const pending = client.post('/api/projects', {});
      const outcome = expect(pending).rejects.toMatchObject({ status: 429 });
      await vi.runAllTimersAsync();
      await outcome;
      expect(calls).toHaveLength(1);
    }
  });
});

describe('throttleRetryDelay', () => {
  it('doubles from 0.25 s to at most 2 s, with jitter in the upper half', async () => {
    const { throttleRetryDelay } = await clients();
    const ceilings = [250, 500, 1000, 2000, 2000];
    ceilings.forEach((ceiling, attempt) => {
      expect(throttleRetryDelay(attempt, () => 0)).toBe(ceiling / 2);
      expect(throttleRetryDelay(attempt, () => 1)).toBe(ceiling);
    });
  });
});
