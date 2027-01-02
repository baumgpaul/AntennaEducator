import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AntennaElement } from '@/types/models';
import { defaultArrowSize } from './arrowSize';
import { installChunkReload } from './chunkReload';
import { variableUsers } from './variableUsage';

describe('variableUsers', () => {
  it('finds whole names in antennas and other variables', () => {
    const elements = [
      { name: 'Dipole', expressions: { length: 'arm*2' } },
      { name: 'Loop', expressions: { radius: 'armature' } },
      { name: 'Rod' },
    ] as unknown as AntennaElement[];
    const variables = [{ name: 'arm', expression: '0.2' }, { name: 'gap', expression: 'arm/10' }];
    expect(variableUsers('arm', variables, elements)).toEqual(['Dipole', 'gap']);
    expect(variableUsers('gap', variables, elements)).toEqual([]);
  });
});

describe('defaultArrowSize', () => {
  it('follows the size of the region', () => {
    expect(defaultArrowSize([[0, 0, 0], [0.9, 1.2, 0]])).toBeCloseTo(0.1);
    expect(defaultArrowSize([[0, 0, 0], [9, 12, 0]])).toBeCloseTo(1);
    expect(defaultArrowSize(undefined)).toBe(0.01);
    expect(defaultArrowSize([[1, 1, 1], [1, 1, 1]])).toBe(0.01);
  });
});

describe('installChunkReload', () => {
  let remove: () => void;
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    remove = installChunkReload(reload);
  });
  afterEach(() => remove());

  it('reloads once, then lets the error through', () => {
    const first = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    const second = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
