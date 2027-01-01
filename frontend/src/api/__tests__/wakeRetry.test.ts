/** A function that AWS put to sleep answers a fast 502 until it is awake. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';

function answer502(client: AxiosInstance, times: number, afterMs = 50) {
  let calls = 0;
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    calls++;
    await new Promise((r) => setTimeout(r, afterMs));
    const status = calls <= times ? 502 : 200;
    const response = { data: {}, status, statusText: '', headers: {}, config };
    if (status === 502) throw new AxiosError('status 502', 'ERR_BAD_RESPONSE', config, undefined, response);
    return response;
  };
  return () => calls;
}

describe('waking a sleeping service', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const load = async () => {
    vi.resetModules();
    return import('../client');
  };

  it('keeps trying for about 30 s (17 s were measured)', async () => {
    const { preprocessorClient } = await load();
    const calls = answer502(preprocessorClient, 7); // 1 + 2 + 5 x 3 s = 18 s
    const pending = preprocessorClient.post('/api/dipole', {});
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(calls()).toBe(8);
  });

  it('gives up in the end', async () => {
    const { solverClient, WAKE_RETRIES } = await load();
    const calls = answer502(solverClient, 99);
    const outcome = expect(solverClient.post('/x', {})).rejects.toMatchObject({ status: 502 });
    await vi.runAllTimersAsync();
    await outcome;
    expect(calls()).toBe(WAKE_RETRIES + 1);
  });

  it('does not repeat a 502 that took long (the work itself crashed)', async () => {
    const { solverClient } = await load();
    const calls = answer502(solverClient, 99, 20_000);
    const outcome = expect(solverClient.post('/x', {})).rejects.toMatchObject({ status: 502 });
    await vi.runAllTimersAsync();
    await outcome;
    expect(calls()).toBe(1);
  });

  it('projects: repeats reading, not writing', async () => {
    const { projectsClient } = await load();
    const reads = answer502(projectsClient, 1);
    const read = projectsClient.get('/api/projects');
    await vi.runAllTimersAsync();
    await expect(read).resolves.toMatchObject({ status: 200 });
    expect(reads()).toBe(2);

    const writes = answer502(projectsClient, 1);
    const outcome = expect(projectsClient.post('/api/projects', {})).rejects.toMatchObject({ status: 502 });
    await vi.runAllTimersAsync();
    await outcome;
    expect(writes()).toBe(1);
  });
});
