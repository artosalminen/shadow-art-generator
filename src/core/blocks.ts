import {
  area, bounds, circle, edgeDistance, inside, intersect, mapRegion, offset, pieces, roomiest, simplifyRegion,
  subtract, toRegion, union, type Box, type Pt, type Region, type Ring,
} from './geom';

/* The rule everything here rests on (see INTENT.md): with the light at height H, a block of
   height h magnifies its footprint by k = H / (H - h) away from the light. Its shadow is the
   footprint swept from scale 1 to scale k. */

export interface Light {
  pos: Pt;
  height: number;     // glow above the plate
  bodyD: number;      // candle or socket body
  bodyH: number;      // how far that body sticks up above the plate
  glow: number;       // width of the glowing part
}
export interface BuildOptions {
  layer: number;      // block heights are whole layers
  minH: number;
  holeD: number;
  blockSize: number;  // typical chunk width, mm
  spread: number;     // 0 = blocks near the light, 1 = near the outline
  gap: number;
  seed: number;
}
export interface Block {
  id: number;
  chunk: Ring;        // uncut scrap shape, around its own origin
  x: number; y: number; rot: number; size: number;
  h: number;
  footprint: Region;  // the shape that is printed, in plate coordinates
  rigid: boolean;     // moved by hand without refitting
}

const HOLE_CLEARANCE = 1.6;
const MIN_FEATURE = 0.8;
const MAX_K = 60;

export const magnification = (H: number, h: number) => (h >= H ? MAX_K : Math.min(MAX_K, H / (H - h)));

/** Radius of the dark disc a light body casts around itself. */
export const bodyShadowRadius = (l: Light) =>
  l.bodyH <= 0 ? 0 : (l.bodyD / 2) * magnification(l.height, l.bodyH);

/** Usable block height closest to the one that puts scale 1/k = s. */
function heightFor(s: number, H: number, o: BuildOptions): number {
  const max = Math.floor((H * 0.9) / o.layer) * o.layer;
  const h = Math.round((H * (1 - s)) / o.layer) * o.layer;
  return +Math.max(Math.min(o.minH, max), Math.min(max, h)).toFixed(4);
}

export const scaleAbout = (c: Pt, k: number) => (p: Pt): Pt => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k });

const ccw = (r: Ring): Ring => (area([r]) < 0 ? [...r].reverse() : r);

/** Shadow of a block on the plate, as overlapping counter-clockwise rings. */
export function shadowRings(footprint: Region, c: Pt, k: number): Region {
  const f = scaleAbout(c, k);
  const out: Region = [];
  for (const p of footprint) {
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) out.push(ccw([p[j], p[i], f(p[i]), f(p[j])]));
  }
  return out;
}
/** Rings plus caps, merged: exact shadow area. */
export const shadowRegion = (footprint: Region, c: Pt, k: number): Region =>
  union(union(footprint, mapRegion(footprint, scaleAbout(c, k))), shadowRings(footprint, c, k));

interface Edge { a: Pt; b: Pt }
export interface Field { sil: Region; edges: Edge[]; light: Light; opt: BuildOptions; keepOut: Region }

export function makeField(sil: Region, light: Light, opt: BuildOptions): Field {
  const edges: Edge[] = [];
  for (const r of sil) for (let i = 0, j = r.length - 1; i < r.length; j = i++) edges.push({ a: r[j], b: r[i] });
  return { sil, edges, light, opt, keepOut: [circle(light.pos, opt.holeD / 2 + HOLE_CLEARANCE)] };
}

const overlap = (a: Box, b: Box) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;

/**
 * Cut a chunk to the places where a block of magnification k may stand: inside the silhouette,
 * and outside everything the silhouette's edges sweep over when shrunk towards the light.
 */
function carve(f: Field, chunk: Ring, k: number, others: Region = []): Region | null {
  const box = bounds([chunk]);
  const f1 = scaleAbout(f.light.pos, 1 / k);
  const cut: Region = [...f.keepOut, ...others];
  for (const { a, b } of f.edges) {
    const q = [a, b, f1(b), f1(a)];
    if (overlap(bounds([q]), box)) cut.push(ccw(q));
  }
  const base = intersect([ccw(chunk)], f.sil);
  if (!base.length) return null;
  const open = subtract(base, union(cut));
  if (!open.length) return null;
  // Drop slivers too thin to print, then keep the biggest piece.
  const eroded = offset(open, -MIN_FEATURE / 2);
  if (!eroded.length) return null;
  const solid = intersect(offset(eroded, MIN_FEATURE / 2), open);
  let best: Region | null = null, bestA = 3; // mm²
  for (const p of pieces(solid)) {
    const r = toRegion(p), a = area(r);
    if (a > bestA) { bestA = a; best = r; }
  }
  if (!best) return null;
  best = simplifyRegion(best, 0.015);
  return best.length ? best : null;
}

/** Distances from the light where a ray crosses the silhouette, ascending. */
function crossings(f: Field, dir: Pt): number[] {
  const L = f.light.pos, out: number[] = [];
  for (const { a, b } of f.edges) {
    const ax = a.x - L.x, ay = a.y - L.y, bx = b.x - L.x, by = b.y - L.y;
    const sa = dir.x * ay - dir.y * ax, sb = dir.x * by - dir.y * bx;
    if (sa > 0 === sb > 0) continue;
    const t = sa / (sa - sb), r = dir.x * (ax + t * (bx - ax)) + dir.y * (ay + t * (by - ay));
    if (r > 0) out.push(r);
  }
  return out.sort((p, q) => p - q);
}
/** The stretch [in, out] of silhouette around distance r on a ray. */
function span(f: Field, dir: Pt, r: number): [number, number] | null {
  let prev = 0;
  let within = inside(f.sil, f.light.pos);
  for (const x of crossings(f, dir)) {
    if (within && r >= prev && r <= x) return [prev, x];
    prev = x; within = !within;
  }
  return null;
}

export const chunkInPlace = (b: Pick<Block, 'chunk' | 'x' | 'y' | 'rot' | 'size'>): Ring => {
  const c = Math.cos(b.rot) * b.size, s = Math.sin(b.rot) * b.size;
  return b.chunk.map((p) => ({ x: b.x + p.x * c - p.y * s, y: b.y + p.x * s + p.y * c }));
};

/** How far the placed chunk reaches from its centre, away from the light. */
function reach(b: Block, dir: Pt): number {
  return Math.max(...chunkInPlace(b).map((p) => (p.x - b.x) * dir.x + (p.y - b.y) * dir.y));
}

/**
 * Give a block the height and shape that make its shadow meet the outline from where it stands.
 * Returns null when nothing useful fits there.
 */
export function refit(f: Field, b: Block): Block | null {
  const L = f.light.pos, d = { x: b.x - L.x, y: b.y - L.y }, r = Math.hypot(d.x, d.y);
  if (r < 0.01) return null;
  const dir = { x: d.x / r, y: d.y / r };
  const sp = span(f, dir, r);
  if (!sp) return null;
  const h = heightFor((r + reach(b, dir) * 0.45) / sp[1], f.light.height, f.opt);
  const footprint = carve(f, chunkInPlace(b), magnification(f.light.height, h));
  return footprint && { ...b, h, footprint, rigid: false };
}

/** Keep the layout when the light height changes: same magnification, new block height. */
export function rescale(f: Field, b: Block, oldH: number): Block {
  if (b.rigid) return b;
  const h = heightFor(1 / magnification(oldH, b.h), f.light.height, f.opt);
  const footprint = carve(f, chunkInPlace(b), magnification(f.light.height, h));
  return footprint ? { ...b, h, footprint } : b;
}

export function moveRigid(b: Block, x: number, y: number, rot = b.rot, size = b.size): Block {
  const t = rot - b.rot, k = size / b.size, c = Math.cos(t) * k, s = Math.sin(t) * k;
  return {
    ...b, x, y, rot, size, rigid: true,
    footprint: mapRegion(b.footprint, (p) => {
      const dx = p.x - b.x, dy = p.y - b.y;
      return { x: x + dx * c - dy * s, y: y + dx * s + dy * c };
    }),
  };
}

// ---------------------------------------------------------------- random scrap

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rand = () => number;
const between = (r: Rand, a: number, b: number) => a + (b - a) * r();

/** An offcut about `w` wide (x) and `d` deep (y). */
export function scrap(r: Rand, w: number, d: number): Ring {
  const x = w / 2, y = d / 2, kind = r();
  if (kind < 0.5) { // sawn at a slight angle
    const a = between(r, -0.2, 0.2) * d, b = between(r, -0.2, 0.2) * d;
    return [{ x: -x - a, y: -y }, { x: x - b, y: -y }, { x: x + b, y }, { x: -x + a, y }];
  }
  if (kind < 0.72) { // trapezoid
    const c = between(r, 0.1, 0.35) * w;
    return [{ x: -x, y: -y }, { x, y: -y }, { x: x - c, y }, { x: -x + c * r(), y }];
  }
  if (kind < 0.86) return [{ x: -x, y: -y }, { x, y: -y * 0.6 }, { x: between(r, -0.3, 0.6) * x, y }]; // triangle
  const arc: Ring = []; // half round
  for (let i = 0; i <= 14; i++) { const t = (i / 14) * Math.PI; arc.push({ x: x * Math.cos(t), y: -y + d * Math.sin(t) }); }
  return arc;
}

// ---------------------------------------------------------------- coverage

export interface Target { p: Pt; kind: 'edge' | 'fill' }

function segmentsMeet(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return o(a, b, c) > 0 !== o(a, b, d) > 0 && o(c, d, a) > 0 !== o(c, d, b) > 0;
}
/** Does this block put plate point p in the dark (or stand on it)? */
export function shades(footprint: Region, c: Pt, k: number, p: Pt): boolean {
  const q = scaleAbout(c, 1 / k)(p);
  if (inside(footprint, q) || inside(footprint, p)) return true;
  for (const r of footprint) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (segmentsMeet(p, q, r[j], r[i])) return true;
  return false;
}

/** Points that should end up dark: just inside the outline, and across the interior. */
export function targets(f: Field): Target[] {
  const L = f.light.pos, out: Target[] = [];
  const total = f.edges.reduce((s, { a, b }) => s + Math.hypot(b.x - a.x, b.y - a.y), 0);
  const step = Math.max(1, total / 900);
  let carry = step / 2;
  for (const { a, b } of f.edges) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!len) continue;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    for (; carry < len; carry += step) {
      const p = { x: a.x + ux * carry - uy * 0.35, y: a.y + uy * carry + ux * 0.35 };
      if (inside(f.sil, p)) out.push({ p, kind: 'edge' });
    }
    carry -= len;
  }
  const box = bounds(f.sil), g = Math.max(2.5, (box.x1 - box.x0) / 50);
  for (let x = box.x0 + g / 2; x < box.x1; x += g) for (let y = box.y0 + g / 2; y < box.y1; y += g) {
    const p = { x, y };
    if (!inside(f.sil, p) || edgeDistance(f.sil, p) < 1) continue;
    const r = Math.hypot(x - L.x, y - L.y);
    const sp = span(f, { x: (x - L.x) / r, y: (y - L.y) / r }, r);
    // The core around the light stays lit; that glow is part of the look.
    if (sp && (sp[0] > 0 || r > sp[1] * 0.62)) out.push({ p, kind: 'fill' });
  }
  return out;
}

/** The light seen at another height: candle and glow move up or down together. */
export const lightAtHeight = (l: Light, H: number): Light => ({ ...l, height: H, bodyH: Math.max(0, l.bodyH + H - l.height) });

/** Share of the outline that has shadow right inside it. */
export function coverage(ts: Target[], blocks: Block[], l: Light): number {
  const edge = ts.filter((t) => t.kind === 'edge');
  if (!edge.length) return 0;
  const ks = blocks.map((b) => magnification(l.height, b.h)), dark = bodyShadowRadius(l);
  let n = 0;
  for (const { p } of edge)
    if (Math.hypot(p.x - l.pos.x, p.y - l.pos.y) < dark || blocks.some((b, i) => shades(b.footprint, l.pos, ks[i], p))) n++;
  return n / edge.length;
}

/** Shadow falling outside the silhouette, as a share of the silhouette's area. */
export function spill(sil: Region, blocks: Block[], l: Light, plate: Region): { blocks: number; body: number } {
  const share = (r: Region) => area(subtract(intersect(r, plate), sil)) / area(sil);
  const all: Region = [];
  for (const b of blocks) all.push(...shadowRegion(b.footprint, l.pos, magnification(l.height, b.h)));
  const dark = bodyShadowRadius(l);
  return { blocks: share(union(all)), body: dark ? share([circle(l.pos, dark)]) : 0 };
}

// ---------------------------------------------------------------- layout

export function generate(f: Field, ts = targets(f)): Block[] {
  const { opt: o, light } = f, L = light.pos, r = rng(o.seed);
  const blocks: Block[] = [];
  const taken: Region = []; // existing blocks, grown by the gap
  const dark = bodyShadowRadius(light);
  const tooClose = o.holeD / 2 + HOLE_CLEARANCE + 1;
  let open = ts.filter((t) => Math.hypot(t.p.x - L.x, t.p.y - L.y) > Math.max(dark, tooClose));
  const misses = new Map<Target, number>();
  const sMid = 0.35 + 0.5 * o.spread, sMax = 1 - o.minH / light.height;

  for (let turn = 0; turn < 900 && open.length && blocks.length < 220; turn++) {
    const edges = open.filter((t) => t.kind === 'edge');
    const pool = edges.length ? edges : open;
    const t = pool[Math.floor(r() * pool.length)];
    const d = { x: t.p.x - L.x, y: t.p.y - L.y }, dist = Math.hypot(d.x, d.y);
    const dir = { x: d.x / dist, y: d.y / dist };
    const sp = span(f, dir, dist);
    const tries = misses.get(t) ?? 0;
    const shrink = Math.pow(0.8, tries);
    let best: { b: Block; hit: Set<Target>; score: number } | null = null;

    if (sp) for (let c = 0; c < 7; c++) {
      const w = Math.max(2.5, o.blockSize * between(r, 0.65, 1.5) * shrink);
      const depth = Math.max(2.5, w * between(r, 0.4, 0.75));
      // Where the block's outer face goes on this ray, as a fraction of the outline distance.
      const lo = Math.max(tooClose + 1, sp[0] + 0.5) / sp[1];
      let s = Math.min(sMax, sMid + between(r, -0.2, 0.2) * (1 + tries * 0.5));
      if (s < lo) s = Math.min(sMax, lo + between(r, 0.05, 0.5) * (1 - lo));
      // An inner outline or a patch behind the ring needs a block standing right there.
      if (t.p && s * sp[1] > dist) s = Math.min(s, (dist + depth * 0.5) / sp[1]);
      const h = heightFor(s, light.height, o), k = magnification(light.height, h);
      const at = Math.max(sp[0] + 0.2, sp[1] / k - depth * 0.3);
      const b: Block = {
        id: 0, chunk: scrap(r, w, depth), x: L.x + dir.x * at, y: L.y + dir.y * at,
        rot: Math.atan2(dir.y, dir.x) - Math.PI / 2 + between(r, -0.6, 0.6), size: 1, h, footprint: [], rigid: false,
      };
      const box = bounds([chunkInPlace(b)]);
      const fp = carve(f, chunkInPlace(b), k, taken.filter((q) => overlap(bounds([q]), box)));
      if (!fp) continue;
      b.footprint = fp;
      const hit = new Set(open.filter((q) => shades(fp, L, k, q.p)));
      if (!hit.has(t)) continue;
      let score = 0;
      for (const q of hit) score += q.kind === 'edge' ? 1 : 0.25;
      if (!best || score > best.score) best = { b, hit, score };
    }
    if (!best) {
      misses.set(t, tries + 1);
      if (tries >= 5) open = open.filter((q) => q !== t); // give up on this point
      continue;
    }
    best.b.id = blocks.length + 1;
    blocks.push(best.b);
    taken.push(...offset([pieces(best.b.footprint)[0].outer], o.gap));
    const { hit } = best;
    open = open.filter((q) => !hit.has(q));
  }
  return blocks;
}

export const bestLightSpot = roomiest;
