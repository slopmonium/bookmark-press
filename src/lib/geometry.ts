// Pure geometry: pixel-label grid -> clipped, extruded, watertight meshes per color.
import ClipperLib from "clipper-lib";
import libtess from "libtess";

export type Mesh = { positions: Float32Array; indices: Uint32Array };
export type Pt = { X: number; Y: number };
export type ExPoly = { outer: Pt[]; holes: Pt[][] };

const SCALE = 1000; // clipper integer units per mm (1 µm)

export interface ShapeSpec {
  width: number; // mm
  height: number; // mm
  radius: number; // mm
  hole: { enabled: boolean; diameter: number; offset: number }; // offset = center distance from top edge, mm
}

function area(path: Pt[]) {
  let a = 0;
  for (let i = 0, n = path.length; i < n; i++) {
    const p = path[i], q = path[(i + 1) % n];
    a += p.X * q.Y - q.X * p.Y;
  }
  return a / 2;
}

/** Rounded rectangle (CCW) and optional hole circle (CW), in clipper units, origin bottom-left. */
export function shapePaths(s: ShapeSpec): Pt[][] {
  const W = s.width * SCALE, H = s.height * SCALE;
  const r = Math.max(0, Math.min(s.radius, s.width / 2, s.height / 2)) * SCALE;
  const outer: Pt[] = [];
  if (r < 1) {
    outer.push({ X: 0, Y: 0 }, { X: W, Y: 0 }, { X: W, Y: H }, { X: 0, Y: H });
  } else {
    const seg = Math.max(6, Math.ceil(r / SCALE) * 4);
    const corners = [
      [W - r, r, -Math.PI / 2],
      [W - r, H - r, 0],
      [r, H - r, Math.PI / 2],
      [r, r, Math.PI],
    ];
    for (const [cx, cy, a0] of corners) {
      for (let k = 0; k <= seg; k++) {
        const a = a0 + (k / seg) * (Math.PI / 2);
        outer.push({ X: Math.round(cx + r * Math.cos(a)), Y: Math.round(cy + r * Math.sin(a)) });
      }
    }
  }
  const paths = [outer];
  if (s.hole.enabled && s.hole.diameter > 0) {
    const hr = (s.hole.diameter / 2) * SCALE;
    const cx = W / 2, cy = H - s.hole.offset * SCALE;
    const circ: Pt[] = [];
    const n = 72;
    for (let k = 0; k < n; k++) {
      const a = -(k / n) * Math.PI * 2; // clockwise
      circ.push({ X: Math.round(cx + hr * Math.cos(a)), Y: Math.round(cy + hr * Math.sin(a)) });
    }
    paths.push(circ);
  }
  return paths;
}

/** Trace boundary loops of all pixels with labels[i] === c. Loops are CCW around filled area (y up). */
export function traceLabel(labels: Uint8Array, gw: number, gh: number, c: number, mirror: boolean): Pt[][] {
  const at = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= gw || y >= gh) return false;
    const sx = mirror ? gw - 1 - x : x;
    return labels[y * gw + sx] === c; // y = image row (0 = top)
  };
  // Lattice vertex (X, Yu) where Yu = gh - row. Up to 2 outgoing edges per vertex.
  const VW = gw + 1;
  const nV = VW * (gh + 1);
  const out0 = new Int32Array(nV).fill(-1);
  const out1 = new Int32Array(nV).fill(-1);
  let edgeCount = 0;
  const add = (ax: number, ay: number, bx: number, by: number) => {
    const a = ay * VW + ax, b = by * VW + bx;
    if (out0[a] === -1) out0[a] = b;
    else out1[a] = b;
    edgeCount++;
  };
  for (let row = 0; row < gh; row++) {
    const y0 = gh - row - 1, y1 = gh - row;
    for (let x = 0; x < gw; x++) {
      if (!at(x, row)) continue;
      if (!at(x, row + 1)) add(x, y0, x + 1, y0); // bottom
      if (!at(x + 1, row)) add(x + 1, y0, x + 1, y1); // right
      if (!at(x, row - 1)) add(x + 1, y1, x, y1); // top
      if (!at(x - 1, row)) add(x, y1, x, y0); // left
    }
  }
  const loops: Pt[][] = [];
  if (!edgeCount) return loops;
  for (let start = 0; start < nV; start++) {
    while (out0[start] !== -1 || out1[start] !== -1) {
      const loop: number[] = [];
      let v = start;
      let guard = 0;
      do {
        loop.push(v);
        let nxt: number;
        if (out0[v] !== -1) { nxt = out0[v]; out0[v] = out1[v]; out1[v] = -1; }
        else { nxt = out1[v]; out1[v] = -1; }
        v = nxt;
        if (++guard > edgeCount + 4) break;
      } while (v !== start && v !== -1);
      // drop collinear vertices
      const pts: Pt[] = [];
      const n = loop.length;
      for (let i = 0; i < n; i++) {
        const p = loop[(i - 1 + n) % n], q = loop[i], r = loop[(i + 1) % n];
        const px = p % VW, py = (p / VW) | 0, qx = q % VW, qy = (q / VW) | 0, rx = r % VW, ry = (r / VW) | 0;
        if ((qx - px) * (ry - qy) - (qy - py) * (rx - qx) !== 0) pts.push({ X: qx, Y: qy });
      }
      if (pts.length >= 3) loops.push(pts);
    }
  }
  return loops;
}

function clip(subject: Pt[][], clipPaths: Pt[][]): ExPoly[] {
  const c = new ClipperLib.Clipper();
  c.StrictlySimple = true;
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(clipPaths, ClipperLib.PolyType.ptClip, true);
  const solution: Pt[][] = [];
  c.Execute(ClipperLib.ClipType.ctIntersection, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  // Shrink by 2 µm: separates regions that touch only at a corner, so every mesh edge is manifold.
  const off = new ClipperLib.ClipperOffset(2, 0.25);
  off.AddPaths(solution, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const tree = new ClipperLib.PolyTree();
  off.Execute(tree, -2);
  const ex = ClipperLib.JS.PolyTreeToExPolygons(tree) as { outer: Pt[]; holes: Pt[][] }[];
  return ex
    .map((e) => ({ outer: e.outer, holes: e.holes || [] }))
    .filter((e) => e.outer.length >= 3 && Math.abs(area(e.outer)) > 1);
}

/** Region polygons (clipper units) for a label, clipped to the bookmark shape. */
export function regionPolys(labels: Uint8Array, gw: number, gh: number, c: number, spec: ShapeSpec, mirror: boolean): ExPoly[] {
  const loops = traceLabel(labels, gw, gh, c, mirror);
  if (!loops.length) return [];
  const sx = (spec.width * SCALE) / gw, sy = (spec.height * SCALE) / gh;
  const scaled = loops.map((l) => l.map((p) => ({ X: Math.round(p.X * sx), Y: Math.round(p.Y * sy) })));
  return clip(scaled, shapePaths(spec));
}

export function shapePolys(spec: ShapeSpec): ExPoly[] {
  const W = spec.width * SCALE, H = spec.height * SCALE;
  const full = [[{ X: -10, Y: -10 }, { X: W + 10, Y: -10 }, { X: W + 10, Y: H + 10 }, { X: -10, Y: H + 10 }]];
  return clip(full, shapePaths(spec));
}

/** Extrude polygons between z0 and z1 into a single watertight mesh (mm, centered on XY origin). */
export function extrude(polys: ExPoly[], z0: number, z1: number, spec: ShapeSpec): Mesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const ox = spec.width / 2, oy = spec.height / 2;
  for (const poly of polys) {
    const rings = [poly.outer, ...poly.holes].map((r, i) => {
      const a = area(r);
      const wantPositive = i === 0;
      return (a > 0) === wantPositive ? r : r.slice().reverse();
    });
    const flat: number[] = [];
    let count = 0;
    for (const r of rings) for (const p of r) { flat.push(p.X / SCALE, p.Y / SCALE); count++; }
    const base = pos.length / 3;
    for (let i = 0; i < count; i++) pos.push(flat[2 * i] - ox, flat[2 * i + 1] - oy, z0);
    for (let i = 0; i < count; i++) pos.push(flat[2 * i] - ox, flat[2 * i + 1] - oy, z1);
    const tris = tessellate(rings);
    for (let t = 0; t < tris.length; t += 3) {
      // libtess emits triangles counter-clockwise about the +z normal, including zero-area ones that stitch collinear vertices.
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      idx.push(base + count + a, base + count + b, base + count + c); // top, facing +z
      idx.push(base + a, base + c, base + b); // bottom, facing -z
    }
    let off = 0;
    for (const r of rings) {
      const n = r.length;
      for (let i = 0; i < n; i++) {
        const a0 = base + off + i, b0 = base + off + ((i + 1) % n);
        const a1 = a0 + count, b1 = b0 + count;
        idx.push(a0, b0, b1, a0, b1, a1);
      }
      off += n;
    }
  }
  return weld(pos, idx);
}

let tess: any = null;
/** Triangulate rings (outer + holes, integer coords) with the GLU tessellator. Returns indices into the concatenated rings. */
function tessellate(rings: Pt[][]): number[] {
  if (!tess) {
    tess = new libtess.GluTesselator();
    tess.gluTessCallback(libtess.gluEnum.GLU_TESS_VERTEX_DATA, (data: number, out: number[]) => { out.push(data); });
    tess.gluTessCallback(libtess.gluEnum.GLU_TESS_BEGIN, () => {});
    tess.gluTessCallback(libtess.gluEnum.GLU_TESS_ERROR, (e: number) => { throw new Error("tessellation error " + e); });
    tess.gluTessCallback(libtess.gluEnum.GLU_TESS_COMBINE, (coords: number[], data: number[]) => data[0]);
    tess.gluTessCallback(libtess.gluEnum.GLU_TESS_EDGE_FLAG, () => {}); // forces plain triangles
    tess.gluTessProperty(libtess.gluEnum.GLU_TESS_WINDING_RULE, libtess.windingRule.GLU_TESS_WINDING_ODD);
    tess.gluTessNormal(0, 0, 1);
  }
  const out: number[] = [];
  tess.gluTessBeginPolygon(out);
  let i = 0;
  for (const r of rings) {
    tess.gluTessBeginContour();
    for (const p of r) { tess.gluTessVertex([p.X, p.Y, 0], i++); }
    tess.gluTessEndContour();
  }
  tess.gluTessEndPolygon();
  return out;
}

/** Merge vertices with identical positions and drop degenerate triangles, so touching rings share edges. */
function weld(pos: number[], idx: number[]): Mesh {
  const map = new Map<string, number>();
  const remap = new Uint32Array(pos.length / 3);
  const outPos: number[] = [];
  for (let i = 0; i < pos.length / 3; i++) {
    const k = `${Math.round(pos[3 * i] * 1000)},${Math.round(pos[3 * i + 1] * 1000)},${Math.round(pos[3 * i + 2] * 1000)}`;
    let j = map.get(k);
    if (j === undefined) { j = outPos.length / 3; map.set(k, j); outPos.push(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]); }
    remap[i] = j;
  }
  const outIdx: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = remap[idx[t]], b = remap[idx[t + 1]], c = remap[idx[t + 2]];
    if (a !== b && b !== c && a !== c) outIdx.push(a, b, c);
  }
  return { positions: new Float32Array(outPos), indices: new Uint32Array(outIdx) };
}

export interface BuildOptions {
  spec: ShapeSpec;
  labels: Uint8Array;
  gw: number;
  gh: number;
  paletteCount: number;
  baseThickness: number;
  colorThickness: number;
  faceDown: boolean;
}

export interface Part { name: string; colorIndex: number; mesh: Mesh; kind: "base" | "color" }

export function buildParts(o: BuildOptions, baseColorIndex: number): Part[] {
  const parts: Part[] = [];
  const cz0 = o.faceDown ? 0 : o.baseThickness;
  const cz1 = cz0 + o.colorThickness;
  const bz0 = o.faceDown ? o.colorThickness : 0;
  const bz1 = bz0 + o.baseThickness;
  if (o.baseThickness > 0) {
    parts.push({ name: "Base", colorIndex: baseColorIndex, kind: "base", mesh: extrude(shapePolys(o.spec), bz0, bz1, o.spec) });
  }
  for (let c = 0; c < o.paletteCount; c++) {
    const polys = regionPolys(o.labels, o.gw, o.gh, c, o.spec, o.faceDown);
    if (!polys.length) continue;
    parts.push({ name: `Color ${c + 1}`, colorIndex: c, kind: "color", mesh: extrude(polys, cz0, cz1, o.spec) });
  }
  return parts;
}
