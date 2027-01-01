// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import * as B from '../src/core/blocks';
import { area, bounds, circle, inside, intersect, roomiest, type Region } from '../src/core/geom';
import { to3mf, toStl } from '../src/core/export';
import { blocksMesh, plateMesh, type Mesh } from '../src/core/mesh';
import { minPoleHole, poleLevels, poleMesh, LEG_EXTRA, type PoleSpec } from '../src/core/pole';
import { fitSilhouette, silhouetteFromSvg } from '../src/core/svg';

const opt: B.BuildOptions = { layer: 0.2, minH: 1.2, holeD: 39, blockSize: 14, spread: 0.55, gap: 0.8, seed: 7 };
const plate: Region = [[{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }]];
const sample = (n: string) => fitSilhouette(silhouetteFromSvg(readFileSync(`src/samples/${n}.svg`, 'utf8')),
  { plateW: 200, plateH: 200, size: 0.9, rotation: 0 });
const lightAt = (pos: { x: number; y: number }, over: Partial<B.Light> = {}): B.Light =>
  ({ pos, height: 20, bodyD: 38, bodyH: 10, glow: 5, ...over });
const svg = (body: string) => silhouetteFromSvg(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);

/** Every edge must be used once in each direction. */
function openEdges(m: Mesh): number {
  const e = new Map<string, number>();
  for (let i = 0; i < m.t.length; i += 3) for (let j = 0; j < 3; j++) {
    const a = m.t[i + j], b = m.t[i + ((j + 1) % 3)], key = a < b ? `${a}_${b}` : `${b}_${a}`;
    e.set(key, (e.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  return [...e.values()].filter((v) => v !== 0).length;
}
function volume(m: Mesh): number {
  let v = 0;
  for (let i = 0; i < m.t.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => m.v.slice(m.t[i + j] * 3, m.t[i + j] * 3 + 3));
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
}

describe('svg', () => {
  it('cuts white shapes out of dark ones and ignores a white page', () => {
    const s = svg('<rect width="100" height="100" fill="#fff"/><rect x="10" y="10" width="50" height="50"/><rect x="20" y="20" width="10" height="10" fill="white"/>');
    expect(area(s)).toBeCloseTo(2400, 1);
  });
  it('respects even-odd holes and fills line art', () => {
    expect(area(svg('<path fill-rule="evenodd" d="M0 0H10V10H0ZM2 2H8V8H2Z"/>'))).toBeCloseTo(64, 2);
    expect(area(svg('<path fill="none" stroke="#000" d="M0 0H10V10H0Z"/>'))).toBeCloseTo(100, 2);
  });
  it('explains unusable files', () => {
    expect(() => silhouetteFromSvg('nope')).toThrow(/SVG/);
    expect(() => svg('<text>hi</text>')).toThrow(/No filled shapes/);
  });
});

describe('shadow geometry', () => {
  it('magnifies by H / (H - h)', () => {
    expect(B.magnification(20, 10)).toBe(2);
    const sh = B.shadowRegion([[{ x: 10, y: -1 }, { x: 12, y: -1 }, { x: 12, y: 1 }, { x: 10, y: 1 }]], { x: 0, y: 0 }, 2);
    expect(bounds(sh).x1).toBeCloseTo(24, 3);
    expect(bounds(sh).x0).toBeCloseTo(10, 3);
  });
  it('gives the candle body its own dark disc', () => expect(B.bodyShadowRadius(lightAt({ x: 0, y: 0 }))).toBe(38));
});

describe.each(['bird', 'raven', 'swallow', 'butterfly', 'cat', 'horse', 'heart'])('layout: %s', (name) => {
  const sil = sample(name), light = lightAt(roomiest(sil)), f = B.makeField(sil, light, opt);
  const ts = B.targets(f), blocks = B.generate(f, ts);

  it('draws the outline without spilling outside it', () => {
    const c = B.coverage(ts, blocks, light), s = B.spill(sil, blocks, light, plate).blocks;
    expect(c).toBeGreaterThan(0.95);
    expect(s).toBeLessThan(0.003);
  });
  it('keeps blocks apart, on whole layers, below the light and off the hole', () => {
    blocks.forEach((b, i) => {
      expect(Math.abs(b.h / 0.2 - Math.round(b.h / 0.2))).toBeLessThan(1e-6);
      expect(b.h).toBeLessThan(light.height);
      expect(area(intersect(b.footprint, [circle(light.pos, 20)]))).toBeLessThan(0.01);
      for (const c of blocks.slice(i + 1)) expect(area(intersect(b.footprint, c.footprint))).toBeLessThan(0.01);
    });
  });
  it('makes watertight parts', () => {
    const p = plateMesh({ w: 200, h: 200, t: 3, hole: light.pos, holeD: 39 }), m = blocksMesh(blocks, 3);
    expect(openEdges(p)).toBe(0);
    expect(openEdges(m)).toBe(0);
    expect(volume(p)).toBeCloseTo((200 * 200 - Math.PI * 19.5 ** 2) * 3, -2);
    expect(volume(m)).toBeCloseTo(blocks.reduce((s, b) => s + area(b.footprint) * b.h, 0), 0);
  });
  it('keeps the picture when the light height changes or blocks are dragged', () => {
    const up = { ...light, height: 34 }, g = B.makeField(sil, up, opt);
    const moved = blocks.map((b) => B.rescale(g, b, light.height));
    // The raven's long, thin wings reach far from the light: rounding to layers loses a little more.
    expect(B.coverage(ts, moved, up)).toBeGreaterThan(name === 'raven' ? 0.87 : 0.9);
    expect(B.spill(sil, moved, up, plate).blocks).toBeLessThan(0.003);
    const dragged = blocks.map((b) => B.refit(f, { ...b, x: b.x + 4, y: b.y - 3 })).filter((b) => b !== null);
    expect(dragged.length).toBeGreaterThan(blocks.length * 0.6);
    expect(B.spill(sil, dragged, light, plate).blocks).toBeLessThan(0.003);
    // Rigid moves are allowed to break it.
    expect(B.spill(sil, blocks.map((b) => B.moveRigid(b, b.x + 12, b.y)), light, plate).blocks).toBeGreaterThan(0.01);
  });
});

it('leaves holes and gaps lit', () => {
  const sil = fitSilhouette(svg('<path fill-rule="evenodd" d="M0 0H100V100H0ZM75 40H88V60H75Z"/><rect x="110" y="30" width="15" height="40"/>'),
    { plateW: 200, plateH: 200, size: 0.9, rotation: 0 });
  const light = lightAt({ x: -30, y: 0 }), f = B.makeField(sil, light, opt), blocks = B.generate(f);
  expect(B.spill(sil, blocks, light, plate).blocks).toBeLessThan(0.003);
  expect(blocks.some((b) => b.x > 65 && inside(sil, b))).toBe(true);
});

it('writes a two-part 3MF and an STL', () => {
  const m = plateMesh({ w: 20, h: 20, t: 2, hole: { x: 0, y: 0 }, holeD: 5 });
  const z = unzipSync(to3mf('A & B', [
    { name: 'base', mesh: m, color: '#ffffff', filament: 1 }, { name: 'blocks', mesh: m, color: '#c08040', filament: 2 }], [128, 128]));
  for (const f of Object.keys(z).filter((k) => /model$|config$|rels$|xml$/.test(k)))
    expect(new DOMParser().parseFromString(strFromU8(z[f]), 'text/xml').querySelector('parsererror')).toBeNull();
  expect(strFromU8(z['Metadata/model_settings.config'])).toContain('key="extruder" value="2"');
  expect(toStl([m]).length).toBe(84 + (m.t.length / 3) * 50);
});

describe('LED pole', () => {
  const spec: PoleSpec = { plateT: 3, top: 15, holeD: 9.4, ledD: 5.4, legD: 1, legPitch: 2.54, slotW: 5.5, slotT: 2.9, connectorL: 14 };
  it.each([spec, { ...spec, top: 5 }, { ...spec, top: 60, holeD: 14, ledD: 8 }])('is one watertight solid that holds the connectors', (p) => {
    const m = poleMesh(p), z = poleLevels(p), r = (p.holeD - 0.4) / 2;
    expect(openEdges(m)).toBe(0);
    expect(z.slotEnd).toBeGreaterThanOrEqual(p.connectorL);
    expect(z.height - z.flange - p.plateT).toBeCloseTo(p.top, 6);
    const c = (d: number) => (Math.PI * d * d) / 4;
    const want = c(2 * r + 6) * z.flange + c(2 * r) * (z.height - z.flange) - p.slotW * p.slotT * z.slotEnd - 2 * c(p.legD + LEG_EXTRA) * 2 - c(p.ledD);
    expect(Math.abs(volume(m) / want - 1)).toBeLessThan(0.01);
  });
  it('asks for a hole wide enough for the connectors', () => expect(minPoleHole(spec)).toBeLessThanOrEqual(9.4));
});

describe('share links', () => {
  it('round-trips blocks through the link fragment', async () => {
    const { encode, decode, minifySvg, packBlocks, unpackBlocks } = await import('../src/core/share');
    const f = B.makeField(sample('bird'), lightAt({ x: 0, y: 0 }), opt);
    const blocks = B.generate(f);
    const link = await encode({ size: 90.12345, blocks: packBlocks(blocks) });
    expect(link).toMatch(/^[\w-]+$/);
    const back = await decode(link) as { size: number; blocks: Parameters<typeof unpackBlocks>[0] };
    expect(back.size).toBe(90.123);
    const bs = unpackBlocks(back.blocks);
    expect(bs.length).toBe(blocks.length);
    expect(bs[3].rigid).toBe(blocks[3].rigid);
    expect(bs[3].footprint[0][2].x).toBeCloseTo(blocks[3].footprint[0][2].x, 2);
    expect(bs[3].chunk.length).toBe(blocks[3].chunk.length);
    expect(openEdges(blocksMesh(bs, 3))).toBe(0);
    await expect(decode('garbage')).rejects.toThrow();
    expect(minifySvg('<?xml version="1.0"?>\n<!-- x -->\n<svg>\n  <title>t</title>\n  <path d="M0 0"/>\n</svg>')).toBe('<svg><path d="M0 0"/></svg>');
  });
});
