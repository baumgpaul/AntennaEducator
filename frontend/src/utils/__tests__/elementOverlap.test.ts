import { describe, it, expect } from 'vitest';
import { findOverlappingElements, segmentDistance } from '../elementOverlap';
import { validateGeometry } from '../multiAntennaBuilder';
import type { AntennaElement } from '@/types/models';

type V = [number, number, number];

function wire(name: string, from: V, to: V, position: V = [0, 0, 0], radius = 0.001): AntennaElement {
  return {
    id: name,
    name,
    type: 'rod',
    visible: true,
    locked: false,
    position,
    rotation: [0, 0, 0],
    config: {},
    sources: [{ type: 'voltage', node_start: 0, node_end: 1, amplitude: 1 }],
    mesh: { nodes: [from, to], edges: [[1, 2]], radii: [radius] },
  } as unknown as AntennaElement;
}

describe('segmentDistance', () => {
  it.each<[string, V, V, V, V, number]>([
    ['crossing', [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], 0],
    ['skew', [-1, 0, 0], [1, 0, 0], [0, -1, 2], [0, 1, 2], 2],
    ['parallel side by side', [0, 0, 0], [1, 0, 0], [0, 3, 0], [1, 3, 0], 3],
    ['parallel, one behind the other', [0, 0, 0], [1, 0, 0], [3, 0, 0], [5, 0, 0], 2],
    ['parallel, opposite direction', [0, 0, 0], [1, 0, 0], [5, 0, 0], [3, 0, 0], 2],
    ['collinear overlap', [0, 0, 0], [2, 0, 0], [1, 0, 0], [3, 0, 0], 0],
    ['identical', [0, 0, 0], [1, 1, 1], [0, 0, 0], [1, 1, 1], 0],
    ['end to middle', [0, 0, 0], [2, 0, 0], [1, 4, 0], [1, 9, 0], 4],
  ])('%s', (_, p1, q1, p2, q2, expected) => {
    expect(segmentDistance(p1, q1, p2, q2)).toBeCloseTo(expected, 12);
    expect(segmentDistance(p2, q2, p1, q1)).toBeCloseTo(expected, 12);
  });
});

describe('overlapping elements', () => {
  const a = wire('A', [0, 0, -0.25], [0, 0, 0.25]);

  it('finds identical and touching wires, each pair once', () => {
    const copy = wire('B', [0, 0, -0.25], [0, 0, 0.25]);
    const nearlyTouching = wire('C', [0, 0, -0.25], [0, 0, 0.25], [0.0015, 0, 0]);
    expect(findOverlappingElements([a, copy]).map((p) => p.map((e) => e.name))).toEqual([['A', 'B']]);
    expect(findOverlappingElements([a, nearlyTouching])).toHaveLength(1);
  });

  it('takes the position into account: a Yagi is fine', () => {
    const director = wire('B', [0, 0, -0.2], [0, 0, 0.2], [0.1, 0, 0]);
    expect(findOverlappingElements([a, director])).toEqual([]);
  });

  it('is reported by Validate', () => {
    const issues = validateGeometry([a, wire('B', [0, 0, -0.25], [0, 0, 0.25])]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'warning', element: 'A' });
    expect(issues[0].message).toContain('"B"');
  });
});
