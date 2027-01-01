// Share links, the same scheme as disc-golf-marker: the design as JSON, deflate-compressed
// and base64url-encoded in the URL fragment (#s=...). The fragment is never sent to the
// server. Compression uses the browser's own CompressionStream.

import type { Block } from './blocks';
import type { Pt, Ring } from './geom';

export const canShareLinks = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(str: string): Uint8Array {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  w.write(bytes as Uint8Array<ArrayBuffer>).catch(() => {}); w.close().catch(() => {}); // errors surface on the read
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

/** Shrink an SVG: comments, editor metadata and extra whitespace add nothing. */
export function minifySvg(svg: string): string {
  return svg
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<(metadata|sodipodi:namedview|title|desc)\b[\s\S]*?<\/\1>/g, '')
    .replace(/<sodipodi:namedview\b[^>]*\/>/g, '')
    .replace(/\s(?:inkscape|sodipodi):[\w-]+="[^"]*"/g, '')
    .replace(/\s+/g, ' ')
    .replace(/>\s+</g, '><')
    .trim();
}

/** Round numbers to 0.001: finer than any printer, and it keeps the link short. */
const round = (_: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);

export async function encode(state: unknown): Promise<string> {
  return toBase64Url(await pipe(new TextEncoder().encode(JSON.stringify(state, round)), new CompressionStream('deflate-raw')));
}

export async function decode(fragment: string): Promise<unknown> {
  const bytes = await pipe(fromBase64Url(fragment), new DecompressionStream('deflate-raw'));
  return JSON.parse(new TextDecoder().decode(bytes));
}

// Blocks in a link: points as whole 0.01 mm steps in flat arrays, not {x, y} objects.
// This makes a typical link about a third shorter.
type Packed = [id: number, x: number, y: number, rot: number, size: number, h: number, rigid: 0 | 1, chunk: number[], footprint: number[][]];
const flat = (r: Ring) => r.flatMap((p) => [Math.round(p.x * 100), Math.round(p.y * 100)]);
const ring = (a: number[]) => {
  const r: Pt[] = [];
  for (let i = 0; i + 1 < a.length; i += 2) r.push({ x: a[i] / 100, y: a[i + 1] / 100 });
  return r;
};

export const packBlocks = (bs: Block[]): Packed[] =>
  bs.map((b) => [b.id, b.x, b.y, b.rot, b.size, b.h, b.rigid ? 1 : 0, flat(b.chunk), b.footprint.map(flat)]);

export const unpackBlocks = (ps: Packed[]): Block[] =>
  ps.map(([id, x, y, rot, size, h, rigid, chunk, footprint]) => ({ id, x, y, rot, size, h, rigid: !!rigid, chunk: ring(chunk), footprint: footprint.map(ring) }));
