import ClipperLib from 'clipper-lib';

export interface Pt { x: number; y: number }
export type Ring = Pt[];
/** A region: outer rings counter-clockwise, holes clockwise. */
export type Region = Ring[];
export interface Poly { outer: Ring; holes: Ring[] }

const SCALE = 10000; // clipper works on integers: 0.1 µm steps
type IPath = { X: number; Y: number }[];

const toPath = (r: Ring): IPath =>
  r.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) }));
const fromPath = (p: IPath): Ring => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));

export type FillRule = 'nonzero' | 'evenodd';
const fill = (r: FillRule) =>
  r === 'evenodd' ? ClipperLib.PolyFillType.pftEvenOdd : ClipperLib.PolyFillType.pftNonZero;

function run(op: number, a: Region, b: Region, rule: FillRule, out: unknown) {
  const c = new ClipperLib.Clipper();
  c.StrictlySimple = true;
  if (a.length) c.AddPaths(a.map(toPath), ClipperLib.PolyType.ptSubject, true);
  if (b.length) c.AddPaths(b.map(toPath), ClipperLib.PolyType.ptClip, true);
  c.Execute(op, out, fill(rule), ClipperLib.PolyFillType.pftNonZero);
}
function bool(op: number, a: Region, b: Region, rule: FillRule = 'nonzero'): Region {
  const out: IPath[] = [];
  run(op, a, b, rule, out);
  return out.map(fromPath);
}
export const union = (a: Region, b: Region = [], rule?: FillRule) =>
  bool(ClipperLib.ClipType.ctUnion, a, b, rule);
export const intersect = (a: Region, b: Region) => bool(ClipperLib.ClipType.ctIntersection, a, b);
export const subtract = (a: Region, b: Region) => bool(ClipperLib.ClipType.ctDifference, a, b);

export function offset(a: Region, d: number, round = false): Region {
  const co = new ClipperLib.ClipperOffset(3, 0.02 * SCALE);
  co.AddPaths(
    a.map(toPath),
    round ? ClipperLib.JoinType.jtRound : ClipperLib.JoinType.jtMiter,
    ClipperLib.EndType.etClosedPolygon,
  );
  const out: IPath[] = [];
  co.Execute(out, d * SCALE);
  return out.map(fromPath);
}

/** Split a region into connected pieces, each with its own holes. */
export function pieces(a: Region): Poly[] {
  const tree = new ClipperLib.PolyTree();
  run(ClipperLib.ClipType.ctUnion, a, [], 'nonzero', tree);
  return ClipperLib.JS.PolyTreeToExPolygons(tree).map((e: { outer: IPath; holes: IPath[] }) => ({
    outer: fromPath(e.outer),
    holes: e.holes.map(fromPath),
  }));
}
export const toRegion = (p: Poly): Region => [p.outer, ...p.holes];

export function ringArea(r: Ring): number {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j].x * r[i].y - r[i].x * r[j].y;
  return s / 2;
}
export const area = (a: Region) => a.reduce((s, r) => s + ringArea(r), 0);

export function inside(a: Region, p: Pt): boolean {
  let c = false;
  for (const r of a)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const u = r[i], v = r[j];
      if (u.y > p.y !== v.y > p.y && p.x < ((v.x - u.x) * (p.y - u.y)) / (v.y - u.y) + u.x) c = !c;
    }
  return c;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }
export function bounds(a: Region): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const r of a) for (const p of r) {
    b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x);
    b.y0 = Math.min(b.y0, p.y); b.y1 = Math.max(b.y1, p.y);
  }
  return b;
}

export const mapRegion = (a: Region, f: (p: Pt) => Pt): Region => a.map((r) => r.map(f));

export function circle(c: Pt, r: number, n = 96): Ring {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    return { x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) };
  });
}

function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
export function edgeDistance(a: Region, p: Pt): number {
  let d = Infinity;
  for (const r of a) for (let i = 0, j = r.length - 1; i < r.length; j = i++) d = Math.min(d, segDist(p, r[j], r[i]));
  return d;
}

/** Douglas-Peucker on a closed ring. */
export function simplify(r: Ring, eps: number): Ring {
  if (r.length < 4) return r;
  let far = 0, best = -1;
  r.forEach((p, i) => {
    const d = Math.hypot(p.x - r[0].x, p.y - r[0].y);
    if (d > best) { best = d; far = i; }
  });
  const half = (pts: Ring): Ring => {
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack: [number, number][] = [[0, pts.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop()!;
      let m = -1, md = eps;
      for (let k = i + 1; k < j; k++) {
        const d = segDist(pts[k], pts[i], pts[j]);
        if (d > md) { md = d; m = k; }
      }
      if (m > 0) { keep[m] = 1; stack.push([i, m], [m, j]); }
    }
    return pts.filter((_, i) => keep[i]);
  };
  const a = half(r.slice(0, far + 1)), b = half([...r.slice(far), r[0]]);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
export const simplifyRegion = (a: Region, eps: number): Region =>
  a.map((r) => simplify(r, eps)).filter((r) => r.length >= 3 && Math.abs(ringArea(r)) > 1e-6);

/** The point furthest from every edge: the roomiest spot in the shape. */
export function roomiest(a: Region): Pt {
  const b = bounds(a);
  let best = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, bd = -1;
  let cx = best.x, cy = best.y, w = b.x1 - b.x0, h = b.y1 - b.y0;
  for (let pass = 0; pass < 4; pass++) {
    const n = pass ? 10 : 48;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const p = { x: cx + (i / n - 0.5) * w, y: cy + (j / n - 0.5) * h };
      if (!inside(a, p)) continue;
      const d = edgeDistance(a, p);
      if (d > bd) { bd = d; best = p; }
    }
    cx = best.x; cy = best.y;
    w = pass ? w / 5 : w / 12; h = pass ? h / 5 : h / 12;
  }
  return best;
}
