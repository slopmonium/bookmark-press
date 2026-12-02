// Bambu Studio-compatible 3MF: one object made of parts, each part pre-assigned to a filament slot.
import { zipSync, strToU8 } from "fflate";
import type { Part } from "./geometry";

const NS = `xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"`;

function uuid() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (n: number) => {
  const s = n.toFixed(4);
  return s.indexOf(".") >= 0 ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};

function meshXml(part: Part, id: number) {
  const { positions, indices } = part.mesh;
  const out: string[] = [];
  out.push(`  <object id="${id}" p:UUID="${uuid()}" type="model">\n   <mesh>\n    <vertices>\n`);
  for (let i = 0; i < positions.length; i += 3) {
    out.push(`     <vertex x="${f(positions[i])}" y="${f(positions[i + 1])}" z="${f(positions[i + 2])}"/>\n`);
  }
  out.push(`    </vertices>\n    <triangles>\n`);
  for (let i = 0; i < indices.length; i += 3) {
    out.push(`     <triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>\n`);
  }
  out.push(`    </triangles>\n   </mesh>\n  </object>\n`);
  return out.join("");
}

export interface ExportInfo {
  name: string;
  parts: Part[];
  /** filament slot (1-based) for each palette index */
  slotFor: (colorIndex: number) => number;
  colorHex: (colorIndex: number) => string;
  bedCenter: [number, number];
  thumbnailPng?: Uint8Array;
}

export function build3mf(info: ExportInfo): Uint8Array {
  const { parts } = info;
  const mainId = parts.length + 1;
  const objectsXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${NS} requiredextensions="p">\n` +
    ` <metadata name="BambuStudio:3mfVersion">1</metadata>\n <resources>\n` +
    parts.map((p, i) => meshXml(p, i + 1)).join("") +
    ` </resources>\n <build/>\n</model>\n`;

  const components = parts
    .map((_, i) => `    <component p:path="/3D/Objects/object_1.model" objectid="${i + 1}" p:UUID="${uuid()}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`)
    .join("\n");
  const [cx, cy] = info.bedCenter;
  const mainXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${NS} requiredextensions="p">\n` +
    ` <metadata name="Title">${esc(info.name)}</metadata>\n` +
    ` <metadata name="Designer">Bookmark Press</metadata>\n` +
    ` <metadata name="BambuStudio:3mfVersion">1</metadata>\n` +
    ` <resources>\n  <object id="${mainId}" p:UUID="${uuid()}" type="model">\n   <components>\n${components}\n   </components>\n  </object>\n </resources>\n` +
    ` <build p:UUID="${uuid()}">\n  <item objectid="${mainId}" p:UUID="${uuid()}" transform="1 0 0 0 1 0 0 0 1 ${f(cx)} ${f(cy)} 0" printable="1"/>\n </build>\n</model>\n`;

  const ident = "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1";
  const partsCfg = parts
    .map(
      (p, i) =>
        `    <part id="${i + 1}" subtype="normal_part">\n` +
        `      <metadata key="name" value="${esc(`${p.kind === "base" ? "Base" : p.name} · ${info.colorHex(p.colorIndex)}`)}"/>\n` +
        `      <metadata key="matrix" value="${ident}"/>\n` +
        `      <metadata key="extruder" value="${info.slotFor(p.colorIndex)}"/>\n` +
        `    </part>`
    )
    .join("\n");
  const firstSlot = parts.length ? info.slotFor(parts[0].colorIndex) : 1;
  const modelSettings =
    `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <object id="${mainId}">\n` +
    `    <metadata key="name" value="${esc(info.name)}"/>\n` +
    `    <metadata key="extruder" value="${firstSlot}"/>\n${partsCfg}\n  </object>\n</config>\n`;

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
    ` <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n` +
    ` <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n` +
    ` <Default Extension="png" ContentType="image/png"/>\n` +
    ` <Default Extension="config" ContentType="text/xml"/>\n</Types>\n`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    ` <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n` +
    (info.thumbnailPng ? ` <Relationship Target="/Metadata/thumbnail.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>\n` : "") +
    `</Relationships>\n`;
  const modelRels =
    `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    ` <Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n</Relationships>\n`;

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rootRels),
    "3D/3dmodel.model": strToU8(mainXml),
    "3D/_rels/3dmodel.model.rels": strToU8(modelRels),
    "3D/Objects/object_1.model": strToU8(objectsXml),
    "Metadata/model_settings.config": strToU8(modelSettings),
  };
  if (info.thumbnailPng) files["Metadata/thumbnail.png"] = info.thumbnailPng;
  return zipSync(files, { level: 6 });
}
