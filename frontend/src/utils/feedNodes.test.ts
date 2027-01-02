import { describe, it, expect } from 'vitest';
import type { AntennaElement } from '@/types/models';
import { feedNodes } from './feedNodes';

const chain = (n: number, skip?: number) => ({
  nodes: Array.from({ length: n }, (_, i) => [0, 0, i]),
  edges: Array.from({ length: n - 1 }, (_, i) => [i + 1, i + 2]).filter(([a]) => a !== skip),
  radii: [],
});
const element = (type: string, rest: object) =>
  ({ id: 'e', type, name: 'E', sources: [], config: {}, ...rest }) as unknown as AntennaElement;

describe('feedNodes: kept when all sources are deleted', () => {
  it('dipole with a gap: both sides of the gap', () => {
    expect(feedNodes(element('dipole', { mesh: chain(10, 5) }))).toEqual([5, 6]);
  });
  it('dipole without a gap: the middle segment', () => {
    expect(feedNodes(element('dipole', { mesh: chain(4) }))).toEqual([2, 3]);
  });
  it('loop and rod: first and last node', () => {
    expect(feedNodes(element('loop', { mesh: chain(8) }))).toEqual([1, 8]);
    expect(feedNodes(element('rod', { mesh: chain(5) }))).toEqual([1, 5]);
  });
  it('custom: the terminals, plus nodes that are fed', () => {
    const config = { nodes: [{ id: 1, nodeType: 'terminal' }, { id: 2 }, { id: 3, nodeType: 'terminal' }, { id: 4 }] };
    const sources = [{ type: 'voltage', node_start: 4, node_end: 0 }];
    expect(feedNodes(element('custom', { mesh: chain(4), config, sources }))).toEqual([1, 3, 4]);
  });
});
