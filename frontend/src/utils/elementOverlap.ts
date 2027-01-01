import type { AntennaElement } from '@/types/models'

type Vec = [number, number, number]

interface Segment {
  start: Vec
  end: Vec
  radius: number
}

interface Wires {
  segments: Segment[]
  min: Vec
  max: Vec
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

/** Smallest distance between two line segments (Ericson, Real-Time Collision Detection, 5.1.9). */
export function segmentDistance(p1: Vec, q1: Vec, p2: Vec, q2: Vec): number {
  const d1 = sub(q1, p1)
  const d2 = sub(q2, p2)
  const r = sub(p1, p2)
  const a = dot(d1, d1)
  const e = dot(d2, d2)
  const f = dot(d2, r)
  let s = 0
  let t = 0
  if (a === 0 && e === 0) {
    // two points
  } else if (a === 0) {
    t = clamp01(f / e)
  } else {
    const c = dot(d1, r)
    if (e === 0) {
      s = clamp01(-c / a)
    } else {
      const b = dot(d1, d2)
      const denominator = a * e - b * b
      // Parallel segments: any s works, the clamping below finds the closest ends
      s = denominator > 1e-12 * a * e ? clamp01((b * f - c * e) / denominator) : 0
      t = (b * s + f) / e
      if (t < 0) {
        t = 0
        s = clamp01(-c / a)
      } else if (t > 1) {
        t = 1
        s = clamp01((b - c) / a)
      }
    }
  }
  const gap: Vec = [0, 1, 2].map((k) => r[k] + s * d1[k] - t * d2[k]) as Vec
  return Math.sqrt(dot(gap, gap))
}

/** Wire segments of an element in global coordinates, with their bounding box. */
function wiresOf(element: AntennaElement): Wires {
  const wires: Wires = {
    segments: [],
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  }
  const { nodes = [], edges = [], radii = [] } = element.mesh ?? {}
  const offset = element.position ?? [0, 0, 0]
  edges.forEach(([a, b], i) => {
    const [start, end] = [nodes[a - 1], nodes[b - 1]].map((n) => n && n.map((x, k) => x + offset[k]) as Vec)
    if (!start || !end) return // ground or appended node: no wire
    const radius = radii[i] ?? 0.001
    wires.segments.push({ start, end, radius })
    for (let k = 0; k < 3; k++) {
      wires.min[k] = Math.min(wires.min[k], start[k] - radius, end[k] - radius)
      wires.max[k] = Math.max(wires.max[k], start[k] + radius, end[k] + radius)
    }
  })
  return wires
}

/** Pairs of elements whose wires touch or run into each other. */
export function findOverlappingElements(elements: AntennaElement[]): [AntennaElement, AntennaElement][] {
  const wires = elements.map(wiresOf)
  const pairs: [AntennaElement, AntennaElement][] = []
  for (let i = 0; i < elements.length; i++) {
    for (let j = i + 1; j < elements.length; j++) {
      const [a, b] = [wires[i], wires[j]]
      if ([0, 1, 2].some((k) => a.min[k] > b.max[k] || b.min[k] > a.max[k])) continue
      const touching = a.segments.some((s) =>
        b.segments.some((t) => segmentDistance(s.start, s.end, t.start, t.end) < s.radius + t.radius),
      )
      if (touching) pairs.push([elements[i], elements[j]])
    }
  }
  return pairs
}
