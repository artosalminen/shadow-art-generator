import { circle, pieces, subtract, union, type Region, type Ring } from './geom';
import { addPrism, type Mesh } from './mesh';

/**
 * Holder for a bare LED. It goes through the plate from behind until its flange stops it.
 * From the top: a shallow hole for the LED, two leg holes, and a slot, open at the back, that
 * holds two Dupont connectors. Printed standing on its flange, without supports.
 */
export interface PoleSpec {
  plateT: number;
  top: number;        // pole top above the plate surface
  holeD: number;      // hole in the plate
  ledD: number; legD: number; legPitch: number;
  slotW: number; slotT: number; connectorL: number;
}
export const POLE_FIT = 0.4;       // pole is this much thinner than the hole
export const POLE_WALL = 1;
export const LEG_EXTRA = 0.4;      // holes this small print undersized, so they are modelled wider
const LED_DEPTH = 1, LEG_FLOOR = 2, FLANGE = 2, FLANGE_LIP = 3, SIDES = 96;

/** Smallest plate hole whose pole still has proper walls. */
export const minPoleHole = (p: Pick<PoleSpec, 'ledD' | 'slotW' | 'slotT'>) =>
  Math.max(p.ledD, Math.hypot(p.slotW, p.slotT)) + 2 * POLE_WALL + POLE_FIT;

/** Leg holes as modelled need a wall between them, and must stay within the LED hole and the slot. */
export const legsFit = (p: Pick<PoleSpec, 'ledD' | 'legD' | 'legPitch' | 'slotW'>) =>
  p.legPitch >= p.legD + LEG_EXTRA + 0.6 && p.legPitch + p.legD + LEG_EXTRA <= Math.min(p.ledD, p.slotW);

/** Heights from the print bed. Short poles get a thicker flange, so the connectors stay inside. */
export function poleLevels(p: PoleSpec) {
  const roof = LED_DEPTH + LEG_FLOOR;
  const flange = Math.max(FLANGE, p.connectorL + roof - p.plateT - p.top);
  const height = flange + p.plateT + p.top;
  return { flange, slotEnd: height - roof, ledFloor: height - LED_DEPTH, height };
}

export function poleMesh(p: PoleSpec): Mesh {
  const o = { x: 0, y: 0 }, r = (p.holeD - POLE_FIT) / 2, z = poleLevels(p);
  const shaft: Region = [circle(o, r, SIDES)];
  const slot: Ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: (x * p.slotW) / 2, y: (y * p.slotT) / 2 }));
  const legs: Region = [-1, 1].map((s) => circle({ x: (s * p.legPitch) / 2, y: 0 }, (p.legD + LEG_EXTRA) / 2, 24));
  return stack([
    { region: subtract([circle(o, r + FLANGE_LIP, SIDES)], [slot]), z: 0 },
    { region: subtract(shaft, [slot]), z: z.flange },
    { region: subtract(shaft, legs), z: z.slotEnd },
    { region: subtract(shaft, [circle(o, p.ledD / 2, SIDES)]), z: z.ledFloor },
  ], z.height);
}

/** One watertight solid from slabs whose outlines nest: walls, plus only the exposed flats. */
function stack(slabs: { region: Region; z: number }[], top: number): Mesh {
  const m: Mesh = { v: [], t: [] }, ids = new Map<string, number>();
  // addPrism gives bottom, top and walls; keep the triangles that are wanted, welding vertices.
  const take = (region: Region, z0: number, z1: number, want: 'wall' | 'up' | 'down') => {
    if (!pieces(region).length) return;
    const s = addPrism({ v: [], t: [] }, region, z0, z1);
    const id = (i: number) => {
      const c = s.v.slice(i * 3, i * 3 + 3), key = c.map((x) => Math.round(x * 1e4)).join();
      let n = ids.get(key);
      if (n === undefined) { n = m.v.length / 3; ids.set(key, n); m.v.push(...c); }
      return n;
    };
    for (let i = 0; i < s.t.length; i += 3) {
      const t = s.t.slice(i, i + 3), zs = t.map((k) => s.v[k * 3 + 2]);
      const kind = zs.every((q) => q === z0) ? 'down' : zs.every((q) => q === z1) ? 'up' : 'wall';
      if (kind === want) m.t.push(...t.map(id));
    }
  };
  slabs.forEach(({ region, z }, i) => {
    const r = union(region), below = slabs[i - 1]?.region ?? [], above = slabs[i + 1];
    const end = above?.z ?? top;
    take(r, z, end, 'wall');
    take(below.length ? subtract(r, below) : r, z, end, 'down');
    take(above ? subtract(r, above.region) : r, z, end, 'up');
  });
  return m;
}
