import type { AntennaElement, CustomConfig, Mesh } from '@/types/models';

/** First node (1-based) that is not joined to its successor: the lower side of a feed gap. */
function gapNode(mesh: Mesh): number | null {
  const joined = new Set(mesh.edges.map(([a, b]) => Math.min(a, b) * 1e6 + Math.max(a, b)));
  for (let n = 1; n < mesh.nodes.length; n++) {
    if (!joined.has(n * 1e6 + n + 1)) return n;
  }
  return null;
}

/**
 * Mesh nodes (1-based) the circuit editor offers as connection points.
 *
 * Taken from the geometry, not only from the sources: an antenna whose sources
 * were all deleted must keep its feed points, or it can never be fed again.
 */
export function feedNodes(element: AntennaElement): number[] {
  const nodes = new Set<number>();
  const mesh = element.mesh;
  const count = mesh?.nodes?.length ?? 0;

  if (element.type === 'custom') {
    const cfg = element.config as CustomConfig & { parameters?: CustomConfig };
    for (const n of (cfg?.parameters ?? cfg)?.nodes ?? []) {
      if (n.nodeType === 'terminal') nodes.add(n.id);
    }
  } else if (count >= 2 && mesh.edges) {
    if (element.type === 'dipole') {
      // With a gap: its two sides. Without: the middle segment (as the preprocessor feeds it)
      const lower = gapNode(mesh) ?? Math.floor(mesh.edges.length / 2) + 1;
      nodes.add(lower);
      nodes.add(Math.min(lower + 1, count));
    } else if (element.type === 'loop' || element.type === 'rod') {
      // Loop: both sides of the feed gap. Rod: both ends (base feed of a monopole)
      nodes.add(1);
      nodes.add(count);
    }
  }

  for (const src of element.sources ?? []) {
    if (src.node_start != null && src.node_start > 0) nodes.add(src.node_start);
    if (src.node_end != null && src.node_end > 0) nodes.add(src.node_end);
  }
  return [...nodes].sort((a, b) => a - b);
}
