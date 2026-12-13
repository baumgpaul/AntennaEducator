import * as THREE from 'three';

/**
 * Sphere mesh for a far-field pattern on a uniform θ/φ grid.
 *
 * The backend samples θ ∈ [0, π] and φ ∈ [0, 2π] (both ends included) and
 * flattens the pattern θ-major — the same vertex order as THREE.SphereGeometry
 * with widthSegments = φ-count − 1 and heightSegments = θ-count − 1.
 *
 * THREE.SphereGeometry puts a vertex at (−cos φ sin θ, cos θ, sin φ sin θ):
 * poles on y, φ = 0 on −x. Starting φ at π and rotating +90° about x maps the
 * vertex for (θ, φ) to (sin θ cos φ, sin θ sin φ, cos θ), the physics
 * convention used by the solver. (Without phiStart = π the pattern came out
 * rotated by 180° about z: a Yagi's main lobe pointed at its reflector.)
 *
 * @param thetaCount number of θ samples
 * @param phiCount number of φ samples
 * @param radii radial scale per sample, θ-major (length thetaCount·phiCount)
 * @param baseRadius radius of the unscaled sphere
 */
export function directivitySphere(
  thetaCount: number,
  phiCount: number,
  radii: ArrayLike<number>,
  baseRadius: number,
): THREE.SphereGeometry {
  const geometry = new THREE.SphereGeometry(baseRadius, phiCount - 1, thetaCount - 1, Math.PI);
  const positions = geometry.attributes.position.array as Float32Array;
  const n = Math.min(radii.length, positions.length / 3);
  for (let v = 0; v < n; v++) {
    positions[3 * v] *= radii[v];
    positions[3 * v + 1] *= radii[v];
    positions[3 * v + 2] *= radii[v];
  }
  geometry.attributes.position.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.rotateX(Math.PI / 2);
  return geometry;
}
