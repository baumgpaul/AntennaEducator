import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('../client', () => ({
  solverClient: { post, get },
  handleApiResponse: (r: { data: unknown }) => r.data,
}));

const request = { frequencies: [1e8, 2e8], antennas: [] };
const results = [{ frequency: 1e8 }, { frequency: 2e8 }];

async function load(asyncJobs: boolean) {
  vi.resetModules();
  vi.stubEnv('VITE_ASYNC_JOBS', asyncJobs ? 'true' : 'false');
  return import('../solver');
}

describe('solveMultiAntennaSweep', () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('sends the whole batch in one request', async () => {
    post.mockResolvedValue({ data: { frequencies: request.frequencies, results } });
    const { solveMultiAntennaSweep } = await load(false);

    await expect(solveMultiAntennaSweep(request)).resolves.toEqual(results);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/solve/multi/sweep', request);
  });

  it('goes through the sweep job endpoint with async jobs', async () => {
    post.mockResolvedValue({ data: { status: 'done', result: { results } } });
    const { solveMultiAntennaSweep } = await load(true);

    await expect(solveMultiAntennaSweep(request)).resolves.toEqual(results);
    expect(post).toHaveBeenCalledWith('/api/jobs/sweep', request);
  });
});
