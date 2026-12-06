/**
 * The designer's re-mesh must send exactly the preprocessor request that the
 * server-side rebuild of the Optimizer Lab builds (shared fixture; the backend
 * half is tests/unit/optimizer/test_peec_model.py).
 */
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../../tests/fixtures/optimizer_remesh_parity.json';
import type { AntennaElement, Source } from '@/types/models';
import { applySourceExpressions } from '@/utils/sourceExpressions';

const calls: { kind: string; payload: unknown }[] = [];
const fakeResponse = (sources: Source[] = []) => ({
  element: { sources },
  mesh: { nodes: [[0, 0, 0], [0, 0, 1]], edges: [[1, 2]], radii: [0.001] },
  message: 'ok',
});

vi.mock('@/api/preprocessor', async (orig) => {
  const actual = await orig<typeof import('@/api/preprocessor')>();
  const record = (kind: string) => async (payload: unknown) => {
    calls.push({ kind, payload: JSON.parse(JSON.stringify(payload)) });
    return fakeResponse([
      { type: 'voltage', amplitude: { real: 1, imag: 0 }, node_start: 0, node_end: 1 },
      { type: 'voltage', amplitude: { real: -1, imag: 0 }, node_start: 0, node_end: 2 },
    ]);
  };
  return { ...actual, createDipole: record('dipole'), createLoop: record('loop'), createRod: record('rod') };
});

const { default: designReducer, addElement, remeshElementExpressions } = await import('../designSlice');

describe('re-mesh request parity with the server-side rebuild', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  for (const c of fixture.cases) {
    it(c.name, async () => {
      const store = configureStore({ reducer: { design: designReducer } });
      store.dispatch(addElement(c.element as unknown as AntennaElement));
      await store.dispatch(
        remeshElementExpressions({ elementId: c.element.id, resolvedValues: c.resolved }),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].kind).toBe(c.kind);
      expect(calls[0].payload).toEqual(c.payload);
      const el = store.getState().design.elements[0];
      expect(el.position).toEqual(c.position ?? c.element.position);
    });
  }

  it('applies the phase expression to the rebuilt balanced pair', async () => {
    const c = fixture.cases[0]; // sourcePhase = 90
    const store = configureStore({ reducer: { design: designReducer } });
    store.dispatch(addElement(c.element as unknown as AntennaElement));
    await store.dispatch(
      remeshElementExpressions({ elementId: c.element.id, resolvedValues: c.resolved }),
    );
    const amps = store.getState().design.elements[0].sources!.map((s) => s.amplitude as { real: number; imag: number });
    expect(amps[0].real).toBeCloseTo(0, 12);
    expect(amps[0].imag).toBeCloseTo(1, 12);
    expect(amps[1].imag).toBeCloseTo(-1, 12);
  });
});

describe('applySourceExpressions', () => {
  const pair: Source[] = [
    { type: 'voltage', amplitude: { real: 1, imag: 0 } },
    { type: 'voltage', amplitude: { real: -1, imag: 0 } },
  ];

  it('sets magnitude and phase of the first source, keeps ratios', () => {
    const out = applySourceExpressions(pair, { sourceAmplitude: 2, sourcePhase: -90 })!;
    expect(out[0].amplitude).toEqual({ real: expect.closeTo(0, 12), imag: expect.closeTo(-2, 12) });
    expect(out[1].amplitude).toEqual({ real: expect.closeTo(0, 12), imag: expect.closeTo(2, 12) });
  });

  it('keeps the other part when only one expression is given', () => {
    const src: Source[] = [{ type: 'voltage', amplitude: { real: 0, imag: 3 } }];
    const out = applySourceExpressions(src, { sourceAmplitude: 1 })!;
    expect(out[0].amplitude).toEqual({ real: expect.closeTo(0, 12), imag: expect.closeTo(1, 12) });
    const out2 = applySourceExpressions(src, { sourcePhase: 0 })!;
    expect(out2[0].amplitude).toEqual({ real: expect.closeTo(3, 12), imag: expect.closeTo(0, 12) });
  });

  it('returns the same sources without source expressions', () => {
    expect(applySourceExpressions(pair, { length: 1 })).toBe(pair);
  });
});
