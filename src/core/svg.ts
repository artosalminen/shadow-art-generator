import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { area, bounds, mapRegion, simplifyRegion, subtract, union, type FillRule, type Region } from './geom';

/**
 * Turn an SVG into one silhouette, y pointing up.
 * Shapes are composited in paint order: dark paint adds, near-white paint cuts away, so a white
 * page background or white eyes behave the way they look.
 */
export function silhouetteFromSvg(text: string): Region {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.nodeName.toLowerCase() !== 'svg')
    throw new Error('This file is not a readable SVG.');
  const { paths } = new SVGLoader().parse(text);

  const layers: { region: Region; light: boolean; filled: boolean }[] = [];
  for (const path of paths) {
    const style = (path.userData?.style ?? {}) as Record<string, any>;
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity ?? 1) === 0) continue;
    const rings = path.subPaths
      .map((s) => s.getPoints(24).map((p) => ({ x: p.x, y: -p.y })))
      .filter((r) => r.length >= 3);
    if (!rings.length) continue;
    const filled = style.fill !== 'none' && style.fill !== 'transparent' && Number(style.fillOpacity ?? 1) > 0;
    const c = path.color;
    const light = filled && 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.8;
    layers.push({ region: union(rings, [], (style.fillRule ?? 'nonzero') as FillRule), light, filled });
  }
  let use = layers.filter((l) => l.filled);
  if (!use.length) use = layers; // line art only: fill what the lines enclose
  let out: Region = [];
  for (const l of use) out = l.light ? subtract(out, l.region) : union(out, l.region);
  if (area(out) < 1e-9) { // white-on-nothing artwork
    out = [];
    for (const l of use) out = union(out, l.region);
  }
  if (area(out) < 1e-9)
    throw new Error('No filled shapes found. Convert text and strokes to paths, then try again.');
  return out;
}

export interface FitOptions { plateW: number; plateH: number; size: number; rotation: number }

/** Scale, rotate and centre the raw silhouette on the plate (mm, origin at the plate centre). */
export function fitSilhouette(raw: Region, o: FitOptions): Region {
  const t = (o.rotation * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const turned = mapRegion(raw, (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
  const b = bounds(turned);
  const k = Math.min((o.plateW * o.size) / (b.x1 - b.x0), (o.plateH * o.size) / (b.y1 - b.y0));
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const fitted = mapRegion(turned, (p) => ({ x: (p.x - cx) * k, y: (p.y - cy) * k }));
  return simplifyRegion(union(fitted), 0.05).filter((r) => Math.abs(area([r])) > 2);
}
