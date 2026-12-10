import { describe, it, expect } from 'vitest';
import { sweepPointCount } from '../solveStatus';

describe('sweepPointCount', () => {
  it('counts a parameter study first', () => {
    expect(sweepPointCount({ results: [1, 2] }, { results: [1, 2, 3] })).toBe(2);
  });

  it('falls back to a frequency sweep in the older format (course examples)', () => {
    expect(sweepPointCount(null, { results: new Array(21).fill({}) })).toBe(21);
    expect(sweepPointCount({ results: [] }, { results: [1] })).toBe(1);
  });

  it('is zero without any sweep results', () => {
    expect(sweepPointCount(null, null)).toBe(0);
    expect(sweepPointCount(undefined, { results: [] })).toBe(0);
  });
});
