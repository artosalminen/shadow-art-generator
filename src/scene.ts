import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { bodyShadowRadius, magnification, scaleAbout, type Block, type Light } from './core/blocks';
import type { Pt, Region } from './core/geom';
import { addPrism, plateMesh, type Mesh } from './core/mesh';

export interface View {
  plateW: number; plateH: number; plateT: number; holeD: number;
  baseColor: string; blockColor: string;
  light: Light;               // as previewed
  blocks: Block[]; selected: number | null;
  outline: Region; showOutline: boolean;
  on: boolean; room: number;  // light switched on; room light 0..1
}
export interface Handlers {
  select(id: number | null): void;
  drag(id: number, to: Pt): void;
  dragLight(to: Pt): void;
  drop(what: 'block' | 'light'): void;
}

const WARM = new THREE.Color(1, 0.8, 0.55);
const ROOM = new THREE.Color(0.86, 0.92, 1);

function geometry(m: Mesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(m.v, 3));
  g.setIndex(m.t);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

/** Points spread through the glowing part, so shadow edges soften the way they really do. */
function glowSamples(n: number, width: number): [number, number, number][] {
  return Array.from({ length: n }, (_, i) => {
    const z = n === 1 ? 0 : 1 - (2 * (i + 0.5)) / n, a = i * 2.39996, r = Math.sqrt(1 - z * z);
    const w = (width / 2) * 0.8;
    return [Math.cos(a) * r * w, Math.sin(a) * r * w, z * w];
  });
}

export class Stage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(28, 1, 5, 5000);
  private orbit: OrbitControls;
  private plate = new THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>();
  private blockGroup = new THREE.Group();
  private candle = new THREE.Group();
  private lines = new THREE.Group();
  private lamp = new THREE.PointLight(WARM, 1, 0, 1);
  private ambient = new THREE.AmbientLight(ROOM, 1);
  private sky = new THREE.DirectionalLight(ROOM, 1);
  private map = document.createElement('canvas');
  private one = document.createElement('canvas');
  private texture = new THREE.CanvasTexture(this.map);
  private meshes = new Map<Block, THREE.Mesh>();
  private mats = [new THREE.MeshStandardMaterial({ roughness: 0.85 }), new THREE.MeshStandardMaterial({ roughness: 0.85 })];
  private view!: View;
  private plateKey = ''; private candleKey = ''; private outlineKey: unknown = null;
  private queued = false; private refine = 0;

  constructor(private host: HTMLElement, private on: Handlers) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    host.append(this.renderer.domElement);
    this.scene.background = new THREE.Color('#15120f');
    this.camera.up.set(0, 0, 1);
    this.lamp.castShadow = true;
    this.lamp.shadow.mapSize.set(1024, 1024);
    this.lamp.shadow.camera.near = 1;
    this.lamp.shadow.normalBias = 0.4;
    this.sky.position.set(-0.5, 0.8, 1.4);
    this.plate.material = new THREE.ShaderMaterial({
      uniforms: {
        shadow: { value: this.texture }, size: { value: new THREE.Vector2() }, base: { value: new THREE.Color() },
        light: { value: new THREE.Vector3() }, refD: { value: 60 }, warm: { value: WARM }, roomC: { value: ROOM },
        room: { value: 0.1 }, power: { value: 1 },
      },
      vertexShader: `varying vec3 p; varying vec3 n;
        void main() { p = position; n = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D shadow; uniform vec2 size; uniform vec3 base, light, warm, roomC;
        uniform float refD, room, power; varying vec3 p; varying vec3 n;
        void main() {
          float top = step(0.5, n.z);
          vec2 d = p.xy - light.xy; float h = max(light.z, 0.5);
          // Real falloff on a plate lit at a grazing angle, then a soft shoulder like a camera.
          float e = pow((refD * refD + h * h) / (dot(d, d) + h * h), 1.5);
          float lit = (1.0 - exp(-1.5 * e)) * texture2D(shadow, p.xy / size + 0.5).r * power * top;
          float shade = mix(0.55 + 0.25 * n.y, 1.0, top);
          gl_FragColor = vec4(base * (roomC * room * shade + warm * lit), 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.scene.add(this.plate, this.blockGroup, this.candle, this.lines, this.lamp, this.ambient, this.sky);
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.maxPolarAngle = Math.PI / 2 - 0.05;
    this.orbit.addEventListener('change', () => this.draw());
    this.pointer();
    new ResizeObserver(() => this.resize()).observe(host);
  }

  look(from: 'top' | 'angle') {
    const { plateW, plateH } = this.view;
    const a = Math.max(0.2, this.host.clientWidth / this.host.clientHeight);
    const half = Math.max(plateH / 2, plateW / 2 / a) * 1.24;
    const d = half / Math.tan((this.camera.fov / 2) * Math.PI / 180);
    this.orbit.target.set(0, 0, 0);
    if (from === 'top') this.camera.position.set(0, -d * 0.0005, d);
    else this.camera.position.set(d * 0.35, -d * 0.72, d * 0.68);
    this.orbit.update();
    this.draw();
  }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.draw();
  }

  update(v: View) {
    this.view = v;
    const { light } = v, u = this.plate.material.uniforms;
    const key = [v.plateW, v.plateH, v.plateT, v.holeD, light.pos.x, light.pos.y].join();
    if (key !== this.plateKey) {
      this.plateKey = key;
      this.plate.geometry.dispose();
      this.plate.geometry = geometry(plateMesh({ w: v.plateW, h: v.plateH, t: v.plateT, hole: light.pos, holeD: v.holeD })).translate(0, 0, -v.plateT);
      const px = 1024 / Math.max(v.plateW, v.plateH);
      for (const c of [this.map, this.one]) { c.width = Math.round(v.plateW * px); c.height = Math.round(v.plateH * px); }
      this.texture.dispose();
    }
    const room = v.on ? v.room : 0.95;
    u.size.value.set(v.plateW, v.plateH);
    u.base.value.set(v.baseColor);
    u.light.value.set(light.pos.x, light.pos.y, light.height);
    u.refD.value = Math.max(v.plateW, v.plateH) * 0.33;
    u.room.value = room; u.power.value = v.on ? 1 : 0;

    this.lamp.visible = v.on;
    this.lamp.position.set(light.pos.x, light.pos.y, light.height);
    this.lamp.intensity = Math.PI * Math.max(v.plateW, v.plateH) * 0.28;
    this.ambient.intensity = Math.PI * room * 0.6;
    this.sky.intensity = Math.PI * room * 0.5;

    this.mats[0].color.set(v.blockColor);
    this.mats[1].color.set(v.blockColor);
    this.mats[1].emissive.set('#2f7cf6'); this.mats[1].emissiveIntensity = 0.55;
    const live = new Set(v.blocks);
    for (const [b, m] of this.meshes) if (!live.has(b)) { this.blockGroup.remove(m); m.geometry.dispose(); this.meshes.delete(b); }
    for (const b of v.blocks) {
      let m = this.meshes.get(b);
      if (!m) {
        m = new THREE.Mesh(geometry(addPrism({ v: [], t: [] }, b.footprint, 0, b.h)));
        m.castShadow = m.receiveShadow = true;
        m.userData.id = b.id;
        this.meshes.set(b, m); this.blockGroup.add(m);
      }
      m.material = this.mats[b.id === v.selected ? 1 : 0];
    }
    this.drawCandle(v);
    if (this.outlineKey !== v.outline) {
      this.outlineKey = v.outline;
      this.lines.children.forEach((l) => (l as THREE.LineLoop).geometry.dispose());
      this.lines.clear();
      const mat = new THREE.LineBasicMaterial({ color: '#2f7cf6' });
      for (const r of v.outline)
        this.lines.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(r.map((p) => new THREE.Vector3(p.x, p.y, 0.25))), mat));
    }
    this.lines.visible = v.showOutline;

    this.shadowMap(6);
    clearTimeout(this.refine);
    this.refine = window.setTimeout(() => { this.shadowMap(64); this.draw(); }, 90);
    this.draw();
  }

  private drawCandle(v: View) {
    const { light } = v, key = [v.plateT, light.bodyD, light.bodyH, light.height, light.glow, v.on].join();
    this.candle.position.set(light.pos.x, light.pos.y, 0);
    if (key === this.candleKey) return;
    this.candleKey = key;
    this.candle.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.candle.clear();
    const r = light.bodyD / 2, len = v.plateT + light.bodyH;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 48).rotateX(Math.PI / 2).translate(0, 0, light.bodyH - len / 2),
      new THREE.MeshStandardMaterial({ color: '#e9e4da', roughness: 0.6 }));
    const stem = Math.max(0.5, light.height - light.bodyH);
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16).scale(light.glow, light.glow, Math.max(light.glow, stem * 1.2)).translate(0, 0, light.height),
      new THREE.MeshBasicMaterial({ color: v.on ? '#ffe9bd' : '#cfc8ba' }));
    const grab = new THREE.Mesh(new THREE.CylinderGeometry(Math.max(r, 5), Math.max(r, 5), light.height, 16).rotateX(Math.PI / 2).translate(0, 0, light.height / 2),
      new THREE.MeshBasicMaterial({ visible: false }));
    this.candle.add(body, flame, grab);
  }

  /** Exact projected shadows, averaged over the glowing part. */
  private shadowMap(samples: number) {
    const { light, blocks, plateW } = this.view;
    const { map, one } = this, W = map.width, H = map.height, px = W / plateW;
    const out = map.getContext('2d')!, c = one.getContext('2d')!;
    out.globalCompositeOperation = 'source-over'; out.globalAlpha = 1;
    out.fillStyle = '#000'; out.fillRect(0, 0, W, H);
    out.globalCompositeOperation = 'lighter'; out.globalAlpha = 1 / samples;
    for (const [dx, dy, dz] of glowSamples(samples, light.glow)) {
      const L = { x: light.pos.x + dx, y: light.pos.y + dy }, z = Math.max(0.5, light.height + dz);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
      c.setTransform(px, 0, 0, -px, W / 2, H / 2);
      c.fillStyle = '#000';
      c.beginPath();
      for (const b of blocks) {
        const f = scaleAbout(L, magnification(z, b.h));
        for (const ring of b.footprint) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const p = ring[j], q = ring[i], q2 = f(q), p2 = f(p);
          // Same winding for every quad, so overlaps never cancel out.
          const cross = (q.x - p.x) * (q2.y - p.y) - (q.y - p.y) * (q2.x - p.x) + (q2.x - p.x) * (p2.y - p.y) - (q2.y - p.y) * (p2.x - p.x);
          const o = cross > 0 ? [p, q, q2, p2] : [p, p2, q2, q];
          c.moveTo(o[0].x, o[0].y); c.lineTo(o[1].x, o[1].y); c.lineTo(o[2].x, o[2].y); c.lineTo(o[3].x, o[3].y); c.closePath();
        }
      }
      c.fill();
      // The magnified top of each block; needed where the swept walls enclose an area.
      c.beginPath();
      for (const b of blocks) {
        const f = scaleAbout(L, magnification(z, b.h));
        for (const ring of b.footprint) { ring.forEach((p, i) => { const q = f(p); i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y); }); c.closePath(); }
      }
      c.fill();
      if (light.bodyH > 0) {
        const k = magnification(z, light.bodyH), centre = scaleAbout(L, k)(light.pos);
        c.beginPath(); c.arc(centre.x, centre.y, bodyShadowRadius({ ...light, height: z }), 0, 7); c.fill();
      }
      out.drawImage(one, 0, 0);
    }
    this.texture.needsUpdate = true;
  }

  private pointer() {
    const el = this.renderer.domElement, ray = new THREE.Raycaster(), at = new THREE.Vector2();
    let held: { id: number | 'light'; plane: THREE.Plane; dx: number; dy: number; moved: boolean } | null = null;
    let down: { x: number; y: number } | null = null;
    const aim = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      at.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
      ray.setFromCamera(at, this.camera);
    };
    const pick = () => {
      const hits = ray.intersectObjects([...this.blockGroup.children, this.candle], true);
      const h = hits[0];
      return h && { point: h.point, id: (h.object.userData.id ?? 'light') as number | 'light' };
    };
    // Capture phase: decide before the orbit controls see the event.
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      aim(e);
      down = { x: e.clientX, y: e.clientY };
      const h = pick();
      if (!h) return;
      const from = h.id === 'light' ? this.view.light.pos : this.view.blocks.find((b) => b.id === h.id)!;
      held = { id: h.id, plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -h.point.z), dx: from.x - h.point.x, dy: from.y - h.point.y, moved: false };
      this.orbit.enabled = false;
      el.setPointerCapture(e.pointerId);
      if (h.id !== 'light') this.on.select(h.id);
    }, true);
    el.addEventListener('pointermove', (e) => {
      aim(e);
      if (!held) { if (!e.buttons) el.style.cursor = pick() ? 'grab' : ''; return; }
      if (!held.moved && down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) return;
      held.moved = true;
      el.style.cursor = 'grabbing';
      const p = ray.ray.intersectPlane(held.plane, new THREE.Vector3());
      if (!p) return;
      const to = { x: p.x + held.dx, y: p.y + held.dy };
      if (held.id === 'light') this.on.dragLight(to); else this.on.drag(held.id, to);
    });
    const end = (e: PointerEvent) => {
      if (held) { if (held.moved) this.on.drop(held.id === 'light' ? 'light' : 'block'); }
      else if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) this.on.select(null);
      held = down = null;
      this.orbit.enabled = true;
      el.style.cursor = '';
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  draw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; if (this.view) this.renderer.render(this.scene, this.camera); });
  }
}
