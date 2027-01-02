import { describe, expect, it } from 'vitest';
import designReducer, { generateCustom } from '../designSlice';
import type { AntennaElement } from '@/types/models';
import { feedNodes } from '@/utils/feedNodes';

type Node = { id: number; x: number; y: number; z: number; nodeType?: 'regular' | 'terminal' };
const node = (id: number, nodeType?: Node['nodeType']): Node => ({ id, x: 0, y: 0, z: id, nodeType });

/** What the preprocessor answers: nodes numbered 1…N by id, no terminals. */
function generate(state: ReturnType<typeof designReducer> | undefined, nodes: Node[], elementId?: string) {
  const sorted = [...nodes].sort((a, b) => a.id - b.id).map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z }));
  const payload = {
    element: { type: 'custom', parameters: { nodes: sorted, edges: [] }, sources: [] },
    mesh: { nodes: sorted.map((n) => [n.x, n.y, n.z]), edges: [], radii: [] },
    formData: { name: 'Wire', elementId, nodes, edges: [] },
  };
  return designReducer(state, { type: generateCustom.fulfilled.type, payload });
}

describe('custom antenna', () => {
  it('keeps the terminals under their mesh numbers', () => {
    const state = generate(undefined, [node(7, 'terminal'), node(2, 'terminal'), node(5, 'regular')]);
    expect(feedNodes(state.elements[0])).toEqual([1, 3]);
  });

  it('is edited in place and keeps its circuit on the same nodes', () => {
    let state = generate(undefined, [node(1, 'terminal'), node(2), node(3, 'terminal')]);
    const before = state.elements[0];
    const element = {
      ...before,
      color: '#123456',
      sources: [{ type: 'voltage', amplitude: 1, node_start: 3, node_end: -1 }],
      lumped_elements: [
        { id: 'a', type: 'resistor', value: 50, node_start: -1, node_end: 0 },
        { id: 'b', type: 'resistor', value: 50, node_start: 2, node_end: 0 },
      ],
    } as unknown as AntennaElement;
    state = { ...state, elements: [element] };

    // Node 2 is deleted: node 3 becomes mesh node 2
    state = generate(state, [node(1, 'terminal'), node(3, 'terminal')], before.id);
    expect(state.elements).toHaveLength(1);
    const after = state.elements[0];
    expect(after).toMatchObject({ id: before.id, color: '#123456' });
    expect(after.mesh.nodes).toHaveLength(2);
    expect(after.sources?.[0]).toMatchObject({ node_start: 2, node_end: -1 });
    expect(after.lumped_elements?.map((l) => l.id)).toEqual(['a']);
  });

  it('a failed edit leaves the antenna as it was', () => {
    const state = generate(undefined, [node(1), node(2)]);
    const next = designReducer(state, { type: generateCustom.rejected.type, payload: 'bad geometry' });
    expect(next.elements).toEqual(state.elements);
  });
});
