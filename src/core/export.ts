import { strToU8, zipSync } from 'fflate';
import type { Mesh } from './mesh';

export interface Part { name: string; mesh: Mesh; color: string; filament: number }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const n = (x: number) => String(+x.toFixed(4));
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

function meshXml(m: Mesh): string {
  const out: string[] = ['<mesh><vertices>'];
  for (let i = 0; i < m.v.length; i += 3) out.push(`<vertex x="${n(m.v[i])}" y="${n(m.v[i + 1])}" z="${n(m.v[i + 2])}"/>`);
  out.push('</vertices><triangles>');
  for (let i = 0; i < m.t.length; i += 3) out.push(`<triangle v1="${m.t[i]}" v2="${m.t[i + 1]}" v3="${m.t[i + 2]}"/>`);
  out.push('</triangles></mesh>');
  return out.join('\n');
}

/**
 * One object made of coloured parts. Same layout as disc-golf-marker, which Bambu Studio reads
 * with per-part filaments. It deliberately does not claim to be a Bambu project: without project
 * settings inside, that claim breaks loading. The user's own printer and presets apply.
 */
export function to3mf(name: string, parts: Part[], bedCentre: [number, number]): Uint8Array {
  const uuid = () => crypto.randomUUID();
  const ns = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" '
    + 'xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" '
    + 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"';
  const asm = parts.length + 1, day = new Date().toISOString().slice(0, 10);
  const open = `${HEAD}<model unit="millimeter" xml:lang="en-US" ${ns}>\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n`;

  const model = `${open} <metadata name="Title">${esc(name)}</metadata>
 <metadata name="CreationDate">${day}</metadata>
 <resources>
  <object id="${asm}" p:UUID="${uuid()}" type="model"><components>
${parts.map((_, i) => `   <component p:path="/3D/Objects/object_1.model" objectid="${i + 1}" p:UUID="${uuid()}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`).join('\n')}
  </components></object>
 </resources>
 <build p:UUID="${uuid()}">
  <item objectid="${asm}" p:UUID="${uuid()}" transform="1 0 0 0 1 0 0 0 1 ${bedCentre[0]} ${bedCentre[1]} 0" printable="1"/>
 </build>
</model>
`;
  const objects = `${open} <resources>
  <basematerials id="100">${parts.map((p) => `<base name="${esc(p.name)}" displaycolor="${p.color.toUpperCase()}FF"/>`).join('')}</basematerials>
${parts.map((p, i) => `  <object id="${i + 1}" p:UUID="${uuid()}" type="model" pid="100" pindex="${i}">${meshXml(p.mesh)}</object>`).join('\n')}
 </resources>
 <build/>
</model>
`;
  const settings = `${HEAD}<config>
  <object id="${asm}">
    <metadata key="name" value="${esc(name)}"/>
    <metadata key="extruder" value="1"/>
${parts.map((p, i) => `    <part id="${i + 1}" subtype="normal_part">
      <metadata key="name" value="${esc(p.name)}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <metadata key="extruder" value="${p.filament}"/>
    </part>`).join('\n')}
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
    <model_instance>
      <metadata key="object_id" value="${asm}"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="100"/>
    </model_instance>
  </plate>
</config>
`;
  const rel = (target: string) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="${target}" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`;
  const types = `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="config" ContentType="text/xml"/>
</Types>
`;
  const files: Record<string, string> = {
    '[Content_Types].xml': types,
    '_rels/.rels': rel('/3D/3dmodel.model'),
    '3D/3dmodel.model': model,
    '3D/_rels/3dmodel.model.rels': rel('/3D/Objects/object_1.model'),
    '3D/Objects/object_1.model': objects,
    'Metadata/model_settings.config': settings,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

/** Binary STL of everything in one piece. */
export function toStl(meshes: Mesh[]): Uint8Array {
  const count = meshes.reduce((s, m) => s + m.t.length / 3, 0);
  const buf = new ArrayBuffer(84 + count * 50), d = new DataView(buf);
  d.setUint32(80, count, true);
  let o = 84;
  for (const m of meshes) for (let i = 0; i < m.t.length; i += 3) {
    const p = [0, 1, 2].map((j) => m.v.slice(m.t[i + j] * 3, m.t[i + j] * 3 + 3));
    const [u, w] = [1, 2].map((j) => p[j].map((c, a) => c - p[0][a]));
    const nn = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...nn) || 1;
    for (const x of [...nn.map((c) => c / l), ...p.flat()]) { d.setFloat32(o, x, true); o += 4; }
    o += 2;
  }
  return new Uint8Array(buf);
}
