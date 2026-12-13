import { describe, it, expect } from 'vitest';
import { directivitySphere } from '../directivityGeometry';

// 19 × 37 grid, 10° steps: θ = 0…180°, φ = 0…360°, θ-major like the backend's pattern_db
const NT = 19;
const NP = 37;
const index = (thetaDeg: number, phiDeg: number) => (thetaDeg / 10) * NP + phiDeg / 10;

function vertex(radii: number[], thetaDeg: number, phiDeg: number): [number, number, number] {
  const pos = directivitySphere(NT, NP, radii, 1).attributes.position;
  const i = index(thetaDeg, phiDeg);
  return [pos.getX(i), pos.getY(i), pos.getZ(i)];
}

function expectNear(actual: [number, number, number], expected: [number, number, number]) {
  actual.forEach((a, k) => expect(a).toBeCloseTo(expected[k], 5));
}

const unit = () => new Array(NT * NP).fill(1);

describe('directivitySphere: (θ, φ) lands at (sinθ cosφ, sinθ sinφ, cosθ)', () => {
  it('θ = 0 is +z', () => {
    expectNear(vertex(unit(), 0, 0), [0, 0, 1]);
  });

  it('θ = 90°, φ = 0 is +x (a Yagi along +x points at its directors)', () => {
    expectNear(vertex(unit(), 90, 0), [1, 0, 0]);
  });

  it('θ = 90°, φ = 90° is +y', () => {
    expectNear(vertex(unit(), 90, 90), [0, 1, 0]);
  });

  it('a larger radius at θ = 90°, φ = 0 stretches the +x vertex only', () => {
    const radii = unit();
    radii[index(90, 0)] = 3;
    expectNear(vertex(radii, 90, 0), [3, 0, 0]);
    expectNear(vertex(radii, 90, 180), [-1, 0, 0]);
  });

  it('has one vertex per pattern sample', () => {
    expect(directivitySphere(NT, NP, unit(), 1).attributes.position.count).toBe(NT * NP);
  });
});
