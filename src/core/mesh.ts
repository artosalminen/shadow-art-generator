import { ShapeUtils, Vector2 } from 'three';
import { circle, pieces, type Pt, type Region, type Ring } from './geom';
import type { Block } from './blocks';

export interface Mesh { v: number[]; t: number[] } // flat xyz, flat indices
const empty = (): Mesh => ({ v: [], t: [] });

/** Closed vertical prism over a region, added to a mesh. */
export function addPrism(m: Mesh, region: Region, z0: number, z1: number): Mesh {
  for (const { outer, holes } of pieces(region)) {
    const rings: Ring[] = [outer, ...holes];
    const tri = ShapeUtils.triangulateShape(
      outer.map((p) => new Vector2(p.x, p.y)), holes.map((h) => h.map((p) => new Vector2(p.x, p.y))));
    const n = rings.reduce((s, r) => s + r.length, 0), base = m.v.length / 3;
    for (const z of [z0, z1]) for (const r of rings) for (const p of r) m.v.push(p.x, p.y, z);
    const pts = rings.flat();
    for (const [a, b, c] of tri) {
      const up = (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) - (pts[b].y - pts[a].y) * (pts[c].x - pts[a].x) > 0;
      const [p, q] = up ? [b, c] : [c, b];
      m.t.push(base + n + a, base + n + p, base + n + q, base + a, base + q, base + p);
    }
    let start = 0;
    for (const r of rings) {
      for (let i = 0; i < r.length; i++) {
        const a = base + start + i, b = base + start + ((i + 1) % r.length);
        m.t.push(a, b, b + n, a, b + n, a + n);
      }
      start += r.length;
    }
  }
  return m;
}

export interface PlateSpec { w: number; h: number; t: number; hole: Pt; holeD: number }
export function plateMesh(p: PlateSpec): Mesh {
  const x = p.w / 2, y = p.h / 2;
  const rect = [{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }];
  // Slightly oversize polygon, so its flats and not its corners are the asked diameter.
  const n = 128, hole = circle(p.hole, p.holeD / 2 / Math.cos(Math.PI / n), n).reverse();
  return addPrism(empty(), [rect, hole], 0, p.t);
}
export function blocksMesh(blocks: Block[], plateT: number): Mesh {
  const m = empty();
  for (const b of blocks) addPrism(m, b.footprint, plateT, plateT + b.h);
  return m;
}
