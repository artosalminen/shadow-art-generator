import './style.css';
import * as B from './core/blocks';
import { to3mf, toStl } from './core/export';
import { area, bounds, edgeDistance, inside, type Pt, type Region } from './core/geom';
import { blocksMesh, plateMesh } from './core/mesh';
import { minPoleHole, legsFit, POLE_FIT, poleLevels, poleMesh, type PoleSpec } from './core/pole';
import { canShareLinks, decode, encode, minifySvg, packBlocks, unpackBlocks } from './core/share';
import { fitSilhouette, silhouetteFromSvg } from './core/svg';
import { Stage } from './scene';
import bird from './samples/bird.svg?raw';
import butterfly from './samples/butterfly.svg?raw';
import cat from './samples/cat.svg?raw';
import heart from './samples/heart.svg?raw';
import horse from './samples/horse.svg?raw';
import raven from './samples/raven.svg?raw';
import swallow from './samples/swallow.svg?raw';

const SAMPLES: Record<string, string> = { Bird: bird, Raven: raven, Swallow: swallow, Butterfly: butterfly, Horse: horse, Cat: cat, Heart: heart };
const LIGHTS: Record<string, { label: string; lightH: number; holeD: number; bodyH: number; glow: number; pole: boolean }> = {
  led: { label: '5 mm LED on a printed pole', lightH: 19, holeD: 9.4, bodyH: 15, glow: 3, pole: true },
  tea: { label: 'LED tea candle', lightH: 20, holeD: 39, bodyH: 10, glow: 5, pole: false },
  e14: { label: 'E14 socket, LED bulb', lightH: 60, holeD: 28, bodyH: 30, glow: 12, pole: false },
};
const BEDS: Record<string, { label: string; w: number; h: number }> = {
  mini: { label: 'A1 mini (180 × 180)', w: 180, h: 180 },
  std: { label: 'A1, P1, X1 (256 × 256)', w: 256, h: 256 },
  h2: { label: 'H2D, one nozzle (325 × 320)', w: 325, h: 320 },
};

interface Design {
  name: string; svg: string;
  size: number; rotation: number;
  plateW: number; plateH: number; plateT: number; bed: string;
  preset: string; lightH: number; holeD: number; bodyH: number; glow: number; light: Pt | null;
  pole: boolean; ledD: number; ledRise: number; legD: number; legPitch: number; slotW: number; slotT: number; connectorL: number;
  blockSize: number; spread: number; gap: number; layer: number; seed: number;
  baseColor: string; blockColor: string;
}
const DEFAULTS: Design = {
  name: 'Horse', svg: horse, size: 90, rotation: 0,
  plateW: 200, plateH: 200, plateT: 3, bed: 'std',
  preset: 'led', lightH: 19, holeD: 9.4, bodyH: 15, glow: 3, light: null,
  pole: true, ledD: 5.4, ledRise: 4, legD: 1, legPitch: 2.54, slotW: 5.5, slotT: 2.9, connectorL: 14,
  blockSize: 14, spread: 55, gap: 0.8, layer: 0.2, seed: 1,
  baseColor: '#f4efe6', blockColor: '#c98f52',
};
type NumKey = { [K in keyof Design]: Design[K] extends number ? K : never }[keyof Design];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- state

let design: Design = { ...DEFAULTS };
let blocks: B.Block[] = [];
let raw: Region = [];
let sil: Region = [];
let targets: B.Target[] = [];
let auto: Pt = { x: 0, y: 0 };
let selected: number | null = null;
let previewH: number | null = null; // null: the design height
let edited = false;                 // blocks changed by hand since the last layout
let refitOnMove = true, showOutline = false, lit = true, room = 0.1;
let dragLight: Pt | null = null;

type Snap = { design: Design; blocks: B.Block[]; edited: boolean };
let past: Snap[] = [], future: Snap[] = [];
let saved: Snap; // state after the last committed step
let fromLink = false; // opened from a share link: not stored on this device until changed

const plateRegion = (): Region => {
  const x = design.plateW / 2, y = design.plateH / 2;
  return [[{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }]];
};
const light = (): B.Light => ({
  pos: design.light ?? auto, height: design.lightH, glow: design.glow,
  bodyD: Math.max(1, design.holeD - (design.pole ? POLE_FIT : 1)), bodyH: design.pole ? poleTop() : design.bodyH,
});
const poleTop = () => Math.max(0, design.lightH - design.ledRise);
const poleSpec = (): PoleSpec => ({ ...design, plateT: plateT(), top: poleTop() });
const options = (): B.BuildOptions => ({
  layer: design.layer, minH: Math.max(1.2, design.layer * 4), holeD: design.holeD,
  blockSize: design.blockSize, spread: design.spread / 100, gap: design.gap, seed: design.seed,
});
const field = () => B.makeField(sil, light(), options());
const plateT = () => Math.max(1, Math.round(design.plateT / design.layer)) * design.layer;

/** Silhouette, light position and targets for the current design. */
function prepare() {
  sil = fitSilhouette(raw, { plateW: design.plateW, plateH: design.plateH, size: design.size / 100, rotation: design.rotation });
  auto = B.bestLightSpot(sil);
  targets = B.targets(field());
}

function commit() {
  fromLink = false;
  past.push(saved);
  if (past.length > 100) past.shift();
  future = [];
  remember();
}
function remember() {
  saved = { design: { ...design }, blocks, edited };
  if (fromLink) return;
  try { localStorage.setItem('shadow-art', JSON.stringify(saved)); } catch { /* storage full or blocked */ }
}
function restore(s: Snap) {
  const svgChanged = s.design.svg !== design.svg;
  design = { ...s.design }; blocks = s.blocks; edited = s.edited; selected = null; previewH = null;
  if (svgChanged || !raw.length) raw = silhouetteFromSvg(design.svg);
  prepare(); remember(); sync();
}
function step(from: Snap[], to: Snap[]) {
  const s = from.pop();
  if (!s) return;
  to.push(saved);
  restore(s);
}

let layoutTimer = 0;
function relayout(keepSeed = true) {
  if (!keepSeed) design.seed = Math.floor(Math.random() * 1e6);
  const lost = edited;
  $('busy').hidden = false;
  clearTimeout(layoutTimer);
  layoutTimer = window.setTimeout(() => {
    prepare();
    blocks = inside(sil, light().pos) || design.light ? B.generate(field(), targets) : [];
    selected = null; edited = false; previewH = null;
    commit(); sync();
    $('busy').hidden = true;
    if (lost) toast('Blocks were laid out again, replacing your changes. Undo brings them back.');
  }, 30);
}

let toastTimer = 0;
function toast(text: string) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ($('toast').hidden = true), 5000);
}

// ---------------------------------------------------------------- blocks

function replace(id: number, next: B.Block | null): boolean {
  if (!next) return false;
  blocks = blocks.map((b) => (b.id === id ? next : b));
  edited = true;
  return true;
}
/** Move, turn or resize: refit to the outline, or keep the piece as it is. */
function change(b: B.Block, to: Partial<Pick<B.Block, 'x' | 'y' | 'rot' | 'size'>>): boolean {
  const n = { ...b, ...to };
  return replace(b.id, refitOnMove ? B.refit(field(), n) : B.moveRigid(b, n.x, n.y, n.rot, n.size));
}
const current = () => blocks.find((b) => b.id === selected);
const nextId = () => blocks.reduce((m, b) => Math.max(m, b.id), 0) + 1;

function addBlock() {
  const f = field(), box = bounds(sil), r = B.rng(Date.now());
  for (let i = 0; i < 300; i++) {
    const p = { x: box.x0 + r() * (box.x1 - box.x0), y: box.y0 + r() * (box.y1 - box.y0) };
    // Prefer free ground; settle for anywhere that works.
    if (!inside(sil, p) || (i < 200 && blocks.some((b) => inside(b.footprint, p) || edgeDistance(b.footprint, p) < 3))) continue;
    const w = design.blockSize;
    const b = B.refit(f, { id: nextId(), chunk: B.scrap(r, w, w * 0.6), ...p, rot: r() * 6.28, size: 1, h: 0, footprint: [], rigid: false });
    if (!b) continue;
    blocks = [...blocks, b]; selected = b.id; edited = true;
    commit(); sync();
    return;
  }
  toast('No room for another block.');
}

function act(what: string) {
  const b = current();
  if (!b) return;
  let ok = true;
  if (what === 'delete') { blocks = blocks.filter((x) => x !== b); selected = null; edited = true; }
  else if (what === 'copy') {
    const f = field(), id = nextId();
    const spots = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, y]) => ({ ...b, id, x: b.x + x * design.blockSize, y: b.y + y * design.blockSize }));
    const n = refitOnMove ? spots.map((s) => B.refit(f, s)).find(Boolean) : { ...B.moveRigid(b, spots[0].x, spots[0].y), id };
    ok = !!n;
    if (n) { blocks = [...blocks, n]; selected = id; edited = true; }
  }
  else if (what === 'refit') ok = replace(b.id, B.refit(field(), b));
  else if (what === 'cw' || what === 'ccw') ok = change(b, { rot: b.rot + (what === 'cw' ? -1 : 1) * (Math.PI / 18) });
  else ok = change(b, { size: Math.min(4, Math.max(0.3, b.size * (what === 'larger' ? 1.12 : 1 / 1.12))) });
  if (!ok) return toast('That doesn’t fit here.');
  commit(); sync();
}

// ---------------------------------------------------------------- controls

interface Ctl { key: NumKey; label: string; unit: string; min: number; max: number; step: number; does: 'layout' | 'height' | 'view' }
const CONTROLS: Record<string, Ctl[]> = {
  picture: [
    { key: 'size', label: 'Picture size', unit: '%', min: 40, max: 98, step: 1, does: 'layout' },
    { key: 'rotation', label: 'Rotation', unit: '°', min: -180, max: 180, step: 1, does: 'layout' },
  ],
  plate: [
    { key: 'plateW', label: 'Width', unit: 'mm', min: 80, max: 350, step: 1, does: 'layout' },
    { key: 'plateH', label: 'Height', unit: 'mm', min: 80, max: 350, step: 1, does: 'layout' },
    { key: 'plateT', label: 'Thickness', unit: 'mm', min: 1, max: 10, step: 0.2, does: 'view' },
  ],
  light: [
    { key: 'lightH', label: 'Glow above plate', unit: 'mm', min: 6, max: 120, step: 0.5, does: 'height' },
    { key: 'holeD', label: 'Hole diameter', unit: 'mm', min: 3, max: 80, step: 0.1, does: 'layout' },
    { key: 'bodyH', label: 'Body sticks up', unit: 'mm', min: 0, max: 100, step: 0.5, does: 'layout' },
    { key: 'glow', label: 'Glow width', unit: 'mm', min: 0.5, max: 40, step: 0.5, does: 'view' },
  ],
  pole: [
    { key: 'ledD', label: 'LED hole', unit: 'mm', min: 3, max: 12, step: 0.1, does: 'view' },
    { key: 'ledRise', label: 'Glow above pole top', unit: 'mm', min: 1, max: 12, step: 0.5, does: 'layout' },
    { key: 'legD', label: 'Leg holes', unit: 'mm', min: 0.6, max: 2, step: 0.1, does: 'view' },
    { key: 'legPitch', label: 'Leg spacing', unit: 'mm', min: 1.5, max: 5, step: 0.01, does: 'view' },
    { key: 'slotW', label: 'Connector pair width', unit: 'mm', min: 4, max: 12, step: 0.1, does: 'view' },
    { key: 'slotT', label: 'Connector pair depth', unit: 'mm', min: 2, max: 8, step: 0.1, does: 'view' },
    { key: 'connectorL', label: 'Connector length', unit: 'mm', min: 5, max: 30, step: 0.5, does: 'view' },
  ],
  blocks: [
    { key: 'blockSize', label: 'Block size', unit: 'mm', min: 5, max: 50, step: 1, does: 'layout' },
    { key: 'spread', label: 'Closeness to outline', unit: '%', min: 0, max: 100, step: 5, does: 'layout' },
    { key: 'gap', label: 'Gap between blocks', unit: 'mm', min: 0.4, max: 6, step: 0.2, does: 'layout' },
    { key: 'layer', label: 'Layer height', unit: 'mm', min: 0.08, max: 0.4, step: 0.04, does: 'height' },
  ],
};
const refreshers: (() => void)[] = [];
let heightBase: { H: number; blocks: B.Block[] } | null = null;

function setValue(c: Ctl, value: number, done: boolean) {
  if (!Number.isFinite(value)) return sync();
  value = Math.min(c.max, Math.max(c.min, value));
  const before = design[c.key];
  if (c.does === 'height') {
    // Always rescale from where the drag began, so rounding to layers doesn't pile up.
    heightBase ??= { H: design.lightH, blocks };
    design[c.key] = value;
    previewH = null;
    const f = field(), base = heightBase;
    blocks = base.blocks.map((b) => B.rescale(f, b, base.H));
    if (done) heightBase = null;
  } else design[c.key] = value;
  if (!design.pole && ['lightH', 'holeD', 'bodyH', 'glow'].includes(c.key)) design.preset = 'custom';
  if (!done) return c.does === 'layout' ? refreshers.forEach((r) => r()) : sync();
  if (c.key === 'plateW' || c.key === 'plateH') {
    const old = Math.min(saved.design.plateW, saved.design.plateH), now = Math.min(design.plateW, design.plateH);
    design.blockSize = Math.min(50, Math.max(5, Math.round((saved.design.blockSize * now) / old)));
    if (design.light) design.light = { x: (design.light.x * design.plateW) / saved.design.plateW, y: (design.light.y * design.plateH) / saved.design.plateH };
  }
  if (c.does !== 'layout') { commit(); sync(); }
  else if (before !== value || saved.design[c.key] !== value) relayout();
}

function buildControls() {
  for (const [group, list] of Object.entries(CONTROLS)) for (const c of list) {
    const el = document.createElement('div');
    el.className = 'ctl';
    const attrs = `min="${c.min}" max="${c.max}" step="${c.step}"`;
    el.innerHTML = `<label for="n-${c.key}">${c.label}</label><input type="number" id="n-${c.key}" ${attrs}><span class="unit">${c.unit}</span><input type="range" aria-label="${c.label}" ${attrs}>`;
    const [num, range] = [...el.querySelectorAll('input')];
    range.oninput = () => setValue(c, +range.value, false);
    range.onchange = () => setValue(c, +range.value, true);
    num.onchange = () => setValue(c, num.value === '' ? NaN : +num.value, true);
    if (c.key === 'bodyH') refreshers.push(() => (el.hidden = design.pole));
    refreshers.push(() => { num.value = String(+design[c.key].toFixed(2)); range.value = String(design[c.key]); });
    $(`g-${group}`).append(el);
  }
  const pick = (group: string, key: 'preset' | 'bed', label: string, opts: Record<string, { label: string }>, on: (v: string) => void) => {
    const el = document.createElement('div');
    el.className = 'ctl pick';
    el.innerHTML = `<label for="s-${key}">${label}</label><select id="s-${key}">${Object.entries(opts).map(([k, o]) => `<option value="${k}">${o.label}</option>`).join('')}</select>`;
    const s = el.querySelector('select')!;
    s.onchange = () => on(s.value);
    refreshers.push(() => (s.value = design[key]));
    $(`g-${group}`).prepend(el);
  };
  pick('light', 'preset', 'Type', { ...LIGHTS, custom: { label: 'Custom' } }, (v) => {
    design.preset = v;
    if (!LIGHTS[v]) return commit();
    const { label: _, ...values } = LIGHTS[v];
    Object.assign(design, values);
    relayout();
  });
  pick('plate', 'bed', 'Printer', BEDS, (v) => { design.bed = v; commit(); sync(); });

  for (const [name, svg] of Object.entries(SAMPLES)) {
    const b = document.createElement('button');
    b.type = 'button'; b.title = name; b.setAttribute('aria-label', name); b.innerHTML = svg;
    b.onclick = () => load(svg, name);
    refreshers.push(() => b.setAttribute('aria-pressed', String(design.svg === svg)));
    $('samples').append(b);
  }
}

function load(svg: string, name: string) {
  try {
    const next = silhouetteFromSvg(svg);
    raw = next;
    design = { ...design, svg, name, light: null, rotation: 0 };
    relayout();
  } catch (e) { toast((e as Error).message); }
}
async function loadFile(f?: File) {
  if (!f) return;
  if (f.size > 5e6) return toast('That SVG is over 5 MB. Simplify it and try again.');
  load(await f.text(), f.name.replace(/\.svg$/i, ''));
}

// ---------------------------------------------------------------- output

const previewLight = () => B.lightAtHeight({ ...light(), pos: dragLight ?? light().pos }, previewH ?? design.lightH);
const mm = (n: number) => `${+n.toFixed(2)} mm`;

function sync() {
  const l = previewLight();
  stage.update({
    plateW: design.plateW, plateH: design.plateH, plateT: plateT(), holeD: design.holeD,
    baseColor: design.baseColor, blockColor: design.blockColor, light: l,
    blocks, selected, outline: sil, showOutline, on: lit, room,
  });
  refreshers.forEach((r) => r());
  ($('baseColor') as HTMLInputElement).value = design.baseColor;
  ($('blockColor') as HTMLInputElement).value = design.blockColor;
  $('fileName').textContent = Object.values(SAMPLES).includes(design.svg) ? 'Choose an SVG or drop it here' : `${design.name}.svg – choose another`;
  ($('undo') as HTMLButtonElement).disabled = !past.length;
  ($('redo') as HTMLButtonElement).disabled = !future.length;
  $('poleBox').hidden = $('dlPole').hidden = !design.pole;
  $('power').setAttribute('aria-pressed', String(lit));
  $('power').textContent = lit ? 'Light on' : 'Light off';

  const p = $<HTMLInputElement>('previewH'), off = previewH !== null && previewH !== design.lightH;
  p.max = String(Math.max(60, Math.ceil(design.lightH * 2.5)));
  p.value = String(previewH ?? design.lightH);
  $('previewOut').textContent = `${+(previewH ?? design.lightH).toFixed(1)} mm`;
  $('previewReset').hidden = $('previewUse').hidden = !off;

  const b = current();
  $('sel').hidden = !b;
  if (b) {
    if (document.activeElement !== $('selH')) $<HTMLInputElement>('selH').value = String(+b.h.toFixed(2));
    $('refitOne').hidden = !b.rigid;
  }
  clearTimeout(reportTimer);
  reportTimer = window.setTimeout(report, 160);
}

let reportTimer = 0;
function report() {
  const l = previewLight(), t = plateT(), tall = blocks.reduce((m, b) => Math.max(m, b.h), 0);
  const cover = B.coverage(targets, blocks, l), out = B.spill(sil, blocks, l, plateRegion());
  const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 && x > 0 ? 1 : 0)}%`;
  $('stats').innerHTML = [
    ['Outline drawn', pct(cover)], ['Shadow outside picture', pct(out.blocks + out.body)],
    ['Blocks', blocks.length], ['Tallest block', mm(tall)], ['Printed size', `${design.plateW} × ${design.plateH} × ${+(t + tall).toFixed(1)} mm`],
  ].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');

  const say: string[] = [], bed = BEDS[design.bed], off = l.height !== design.lightH;
  const p = l.pos, r = design.holeD / 2;
  if (design.plateW > bed.w || design.plateH > bed.h) say.push(`The plate is larger than the ${bed.label} bed.`);
  if (Math.abs(p.x) + r + 2 > design.plateW / 2 || Math.abs(p.y) + r + 2 > design.plateH / 2) say.push('The light hole runs off the edge of the plate.');
  if (design.pole) {
    const need = minPoleHole(design), q = poleLevels(poleSpec());
    if (r * 2 < need - 1e-6) say.push(`The connectors and LED don’t fit in a pole this thin. Make the plate hole at least ${mm(Math.ceil(need * 10) / 10)}.`);
    if (!legsFit(design)) say.push('The LED leg holes don’t fit: check their size and spacing.');
    $('poleInfo').textContent = `Pole: ${mm(r * 2 - POLE_FIT)} thick, ${mm(q.height)} long. Its flange sticks out ${mm(q.flange)} behind the plate, plus room for the wires.`;
  }
  $<HTMLButtonElement>('dlPole').disabled = design.pole && !poleFits();
  if (!inside(sil, p)) say.push('The light is outside the picture, so its hole and glow won’t be hidden by it.');
  else if (edgeDistance(sil, p) < r) say.push('The light hole is wider than the picture there and cuts into its outline.');
  if (l.bodyH >= l.height) say.push('The light’s body is taller than its glow, so no light would reach the plate. Check the two heights.');
  else if (out.body > 0.004) say.push(`The light’s own body shades a ${Math.round(B.bodyShadowRadius(l) * 2)} mm wide circle, and part of it falls outside the picture. Make the picture bigger, or sink the light so that less of its body sticks up.`);
  if (blocks.length && out.blocks > 0.01) say.push(off ? 'Blocks throw shadow outside the picture at this preview height.' : 'Some blocks throw shadow outside the picture. Select them and press Refit, or undo.');
  if (!off && cover < 0.9) say.push('Part of the outline isn’t drawn. Try smaller blocks, a bigger picture or Shuffle all.');
  $('messages').replaceChildren(...say.map((s) => Object.assign(document.createElement('li'), { textContent: s })));
  const n = Math.round(t / design.layer);
  const towerFits = Math.max((bed.w - design.plateW) / 2, (bed.h - design.plateH) / 2) > 45;
  $('swap').textContent = `The 3MF uses filament 1 for the base and 2 for the blocks. Without an AMS, print it all in one filament and add a filament change at layer ${n + 1} (${mm(t + design.layer)}). Use a ${mm(design.layer)} layer height and no supports.${
    towerFits ? '' : ' With an AMS, turn off the prime tower: this plate leaves no room for it, and there is only one colour change.'}`;
}

function download(data: Uint8Array, ext: string, prefix = 'shadow-art') {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: ext === '3mf' ? 'model/3mf' : 'model/stl' }));
  const slug = design.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'design';
  Object.assign(document.createElement('a'), { href: url, download: `${prefix}-${slug}.${ext}` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const parts = () => {
  const t = plateT();
  return [
    { name: 'Base', mesh: plateMesh({ w: design.plateW, h: design.plateH, t, hole: light().pos, holeD: design.holeD }), color: design.baseColor, filament: 1 },
    { name: 'Blocks', mesh: blocksMesh(blocks, t), color: design.blockColor, filament: 2 },
  ].filter((p) => p.mesh.t.length);
};

const poleFits = () => design.holeD >= minPoleHole(design) - 1e-6
  && legsFit(design);

// ---------------------------------------------------------------- wiring

const stage = new Stage($('view'), {
  select(id) { if (id !== selected) { selected = id; sync(); } },
  drag(id, to) { const b = blocks.find((x) => x.id === id); if (b && change(b, to)) sync(); },
  dragLight(to) { dragLight = to; sync(); },
  drop(what) {
    if (what === 'block') { commit(); sync(); return; }
    const x = design.plateW / 2 - design.holeD / 2 - 2, y = design.plateH / 2 - design.holeD / 2 - 2;
    const to = dragLight!;
    design.light = { x: Math.max(-x, Math.min(x, to.x)), y: Math.max(-y, Math.min(y, to.y)) };
    dragLight = null;
    relayout();
  },
});

buildControls();
const look = (from: 'top' | 'angle') => {
  stage.look(from);
  $('camTop').setAttribute('aria-pressed', String(from === 'top'));
  $('camAngle').setAttribute('aria-pressed', String(from === 'angle'));
};
$('camTop').onclick = () => look('top');
$('camAngle').onclick = () => look('angle');
$('power').onclick = () => { lit = !lit; sync(); };
$('undo').onclick = () => step(past, future);
$('redo').onclick = () => step(future, past);
$('shuffle').onclick = () => relayout(false);
$('add').onclick = addBlock;
$('centre').onclick = () => { design.light = null; relayout(); };
$('sel').onclick = (e) => { const a = (e.target as HTMLElement).closest('button')?.dataset.act; if (a) act(a); };
const box = (id: string, get: () => boolean, set: (v: boolean) => void) => {
  const el = $<HTMLInputElement>(id);
  el.checked = get();
  el.onchange = () => { set(el.checked); sync(); };
};
box('outline', () => showOutline, (v) => (showOutline = v));
box('refit', () => refitOnMove, (v) => (refitOnMove = v));
for (const id of ['baseColor', 'blockColor'] as const) {
  $<HTMLInputElement>(id).oninput = (e) => { design[id] = (e.target as HTMLInputElement).value; sync(); };
  $<HTMLInputElement>(id).onchange = commit;
}
$<HTMLInputElement>('previewH').oninput = (e) => { previewH = +(e.target as HTMLInputElement).value; sync(); };
$('previewReset').onclick = () => { previewH = null; sync(); };
$('previewUse').onclick = () => {
  const c = CONTROLS.light[0], H = previewH!;
  design.bodyH = B.lightAtHeight(light(), H).bodyH; // the light moved as a whole
  setValue(c, H, true);
};
$<HTMLInputElement>('selH').onchange = (e) => {
  const b = current(), v = +(e.target as HTMLInputElement).value;
  if (!b || !(v > 0)) return sync();
  const h = +(Math.max(1, Math.round(Math.min(v, 150) / design.layer)) * design.layer).toFixed(4);
  replace(b.id, { ...b, h, rigid: true });
  commit(); sync();
};
$<HTMLInputElement>('file').onchange = (e) => { const i = e.target as HTMLInputElement; void loadFile(i.files?.[0]); i.value = ''; };
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', () => $('drop').classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); void loadFile(e.dataTransfer?.files[0]); });
$('dl3mf').onclick = () => { const b = BEDS[design.bed]; download(to3mf(`Shadow art ${design.name}`, parts(), [b.w / 2, b.h / 2]), '3mf'); };
$('dlPole').onclick = () => {
  const b = BEDS[design.bed];
  download(to3mf('LED pole', [{ name: 'LED pole', mesh: poleMesh(poleSpec()), color: design.baseColor, filament: 1 }], [b.w / 2, b.h / 2]), '3mf', 'led-pole');
};
$('dlStl').onclick = () => download(toStl(parts().map((p) => p.mesh)), 'stl');

// ---------------------------------------------------------------- share links

/** What a link holds. A built-in picture goes by its name. */
interface Shared { design: Design; sample?: string; blocks: ReturnType<typeof packBlocks>; edited: boolean }
function shareState(): Shared {
  const sample = Object.keys(SAMPLES).find((k) => SAMPLES[k] === design.svg);
  return { design: { ...design, svg: sample ? '' : minifySvg(design.svg) }, sample, blocks: packBlocks(blocks), edited };
}
function fromShared(s: Shared | null): Snap | null {
  if (!s?.design || !Array.isArray(s.blocks)) return null;
  try {
    return { design: { ...s.design, svg: (s.sample && SAMPLES[s.sample]) || s.design.svg }, blocks: unpackBlocks(s.blocks), edited: !!s.edited };
  } catch { return null; }
}
if (!canShareLinks) Object.assign($<HTMLButtonElement>('share'), { disabled: true, title: 'Share links need a newer browser' });
$('share').onclick = async () => {
  const url = `${location.origin}${location.pathname}#s=${await encode(shareState())}`;
  try {
    await navigator.clipboard.writeText(url);
    toast(url.length > 8000
      ? `Link copied. It is ${Math.round(url.length / 1000)}k characters long because of the SVG, so some chat apps may cut it.`
      : 'Link copied. Anyone who opens it sees this design.');
  } catch { prompt('Copy this link:', url); }
};
// Pasting another link into the same tab changes only the fragment.
addEventListener('hashchange', () => { if (location.hash.startsWith('#s=')) location.reload(); });

addEventListener('keydown', (e) => {
  const el = e.target as HTMLElement;
  if (el.matches('input:not([type=checkbox]), select')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? step(future, past) : step(past, future); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); return step(future, past); }
  const b = current();
  if (!b || e.ctrlKey || e.metaKey) return;
  const nudge: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  if (nudge[e.key]) { e.preventDefault(); if (change(b, { x: b.x + nudge[e.key][0], y: b.y + nudge[e.key][1] })) { commit(); sync(); } }
  else if (e.key === 'Delete' || e.key === 'Backspace') act('delete');
  else if (e.key === '[') act('ccw');
  else if (e.key === ']') act('cw');
  else if (e.key === 'Escape') { selected = null; sync(); }
});

/** Show a saved or shared state. False if it doesn't make a usable design. */
function open(s: Snap | null): boolean {
  if (typeof s?.design?.svg !== 'string' || !Array.isArray(s.blocks)) return false;
  try {
    restore({ ...s, design: { ...DEFAULTS, ...s.design } });
    return area(sil) > 0;
  } catch { return false; }
}

async function start() {
  // 1. A share link wins, but is stored on this device only once it is changed.
  if (location.hash.startsWith('#s=')) {
    const s = canShareLinks ? fromShared(await decode(location.hash.slice(3)).catch(() => null) as Shared | null) : null;
    history.replaceState(null, '', location.pathname + location.search);
    fromLink = true;
    if (open(s)) return toast('Opened a shared design. It is saved on this device when you change something.');
    fromLink = false;
    toast('That share link could not be opened. Showing your last design.');
  }
  // 2. Otherwise the last design on this device.
  try {
    const s = JSON.parse(localStorage.getItem('shadow-art') ?? 'null') as Snap | null;
    const oldLed = s?.design?.preset === 'led' && s.design.pole === undefined; // saved before the pole existed
    if (open(s)) {
      if (oldLed) { const { label: _, ...values } = LIGHTS.led; Object.assign(design, values); relayout(); }
      return;
    }
  } catch { /* unreadable: start fresh */ }
  // 3. Otherwise the example.
  design = { ...DEFAULTS };
  raw = silhouetteFromSvg(design.svg);
  prepare();
  blocks = B.generate(field(), targets);
  remember(); sync();
}
void start().then(() => look('top'));
