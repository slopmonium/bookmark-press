// Pure color processing: adjustments, k-means palette, cleanup filters.
export type RGB = [number, number, number];

export interface Adjust {
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
}

export function applyAdjust(src: Uint8ClampedArray, a: Adjust): Float32Array {
  const n = src.length / 4;
  const out = new Float32Array(n * 3);
  const b = a.brightness * 1.28;
  const cf = (259 * (a.contrast * 1.275 + 255)) / (255 * (259 - a.contrast * 1.275));
  const s = 1 + a.saturation / 100;
  for (let i = 0; i < n; i++) {
    let r = src[4 * i], g = src[4 * i + 1], bl = src[4 * i + 2];
    const al = src[4 * i + 3] / 255;
    // composite transparency over white
    r = r * al + 255 * (1 - al); g = g * al + 255 * (1 - al); bl = bl * al + 255 * (1 - al);
    r = cf * (r + b - 128) + 128; g = cf * (g + b - 128) + 128; bl = cf * (bl + b - 128) + 128;
    const l = 0.299 * r + 0.587 * g + 0.114 * bl;
    r = l + (r - l) * s; g = l + (g - l) * s; bl = l + (bl - l) * s;
    out[3 * i] = Math.max(0, Math.min(255, r));
    out[3 * i + 1] = Math.max(0, Math.min(255, g));
    out[3 * i + 2] = Math.max(0, Math.min(255, bl));
  }
  return out;
}

// sRGB -> CIELAB for perceptual clustering
export function toLab(r: number, g: number, b: number): RGB {
  const f = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const R = f(r), G = f(g), B = f(b);
  let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  let y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  let z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const h = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = h(x); y = h(y); z = h(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Quantized { labels: Uint8Array; palette: RGB[]; counts: number[] }

/** K-means in Lab space. Returns palette sorted dark -> light. */
export function quantize(rgb: Float32Array, k: number): Quantized {
  const n = rgb.length / 3;
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [L, A, B] = toLab(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
    lab[3 * i] = L; lab[3 * i + 1] = A; lab[3 * i + 2] = B;
  }
  const rand = mulberry32(1234);
  const sampleN = Math.min(n, 24000);
  const sample = new Int32Array(sampleN);
  for (let i = 0; i < sampleN; i++) sample[i] = sampleN === n ? i : Math.floor(rand() * n);
  const d2 = (i: number, c: Float32Array, j: number) => {
    const a = lab[3 * i] - c[3 * j], b = lab[3 * i + 1] - c[3 * j + 1], d = lab[3 * i + 2] - c[3 * j + 2];
    return a * a + b * b + d * d;
  };
  // k-means++ init
  const cent = new Float32Array(k * 3);
  const first = sample[Math.floor(rand() * sampleN)];
  cent.set(lab.subarray(3 * first, 3 * first + 3), 0);
  const dist = new Float32Array(sampleN).fill(Infinity);
  for (let c = 1; c < k; c++) {
    let sum = 0;
    for (let s = 0; s < sampleN; s++) { const d = d2(sample[s], cent, c - 1); if (d < dist[s]) dist[s] = d; sum += dist[s]; }
    let r = rand() * sum, pick = sample[sampleN - 1];
    for (let s = 0; s < sampleN; s++) { r -= dist[s]; if (r <= 0) { pick = sample[s]; break; } }
    cent.set(lab.subarray(3 * pick, 3 * pick + 3), 3 * c);
  }
  const assign = new Int32Array(sampleN);
  for (let it = 0; it < 20; it++) {
    const acc = new Float64Array(k * 3), cnt = new Float64Array(k);
    let moved = 0;
    for (let s = 0; s < sampleN; s++) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < k; c++) { const d = d2(sample[s], cent, c); if (d < bd) { bd = d; best = c; } }
      if (assign[s] !== best) moved++;
      assign[s] = best;
      const i = sample[s];
      acc[3 * best] += lab[3 * i]; acc[3 * best + 1] += lab[3 * i + 1]; acc[3 * best + 2] += lab[3 * i + 2]; cnt[best]++;
    }
    for (let c = 0; c < k; c++) if (cnt[c]) { cent[3 * c] = acc[3 * c] / cnt[c]; cent[3 * c + 1] = acc[3 * c + 1] / cnt[c]; cent[3 * c + 2] = acc[3 * c + 2] / cnt[c]; }
    if (it > 2 && moved === 0) break;
  }
  // assign all pixels; average RGB per cluster for display color
  const raw = new Uint8Array(n);
  const racc = new Float64Array(k * 3), rcnt = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    let best = 0, bd = Infinity;
    for (let c = 0; c < k; c++) { const d = d2(i, cent, c); if (d < bd) { bd = d; best = c; } }
    raw[i] = best;
    racc[3 * best] += rgb[3 * i]; racc[3 * best + 1] += rgb[3 * i + 1]; racc[3 * best + 2] += rgb[3 * i + 2]; rcnt[best]++;
  }
  const used = [...Array(k).keys()].filter((c) => rcnt[c] > 0);
  const colors = used.map((c) => [racc[3 * c] / rcnt[c], racc[3 * c + 1] / rcnt[c], racc[3 * c + 2] / rcnt[c]].map(Math.round) as RGB);
  const order = used.map((_, i) => i).sort((a, b) => lum(colors[a]) - lum(colors[b]));
  const remap = new Uint8Array(k);
  order.forEach((oi, newI) => { remap[used[oi]] = newI; });
  const labels = new Uint8Array(n);
  for (let i = 0; i < n; i++) labels[i] = remap[raw[i]];
  const palette = order.map((oi) => colors[oi]);
  return { labels, palette, counts: countLabels(labels, palette.length) };
}

export function lum(c: RGB) { return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]; }

export function countLabels(labels: Uint8Array, k: number) {
  const counts = new Array(k).fill(0);
  for (let i = 0; i < labels.length; i++) counts[labels[i]]++;
  return counts;
}

/** 3x3 majority filter passes. */
export function modeFilter(labels: Uint8Array, w: number, h: number, k: number, passes: number): Uint8Array {
  let cur = labels;
  const hist = new Int32Array(k);
  for (let p = 0; p < passes; p++) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      hist.fill(0);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy));
        hist[cur[yy * w + xx]]++;
      }
      const self = cur[y * w + x];
      let best = self, bc = hist[self];
      for (let c = 0; c < k; c++) if (hist[c] > bc) { bc = hist[c]; best = c; }
      next[y * w + x] = best;
    }
    cur = next;
  }
  return cur;
}

/** Merge 4-connected islands smaller than minPixels into their most common neighbour. */
export function removeIslands(labels: Uint8Array, w: number, h: number, k: number, minPixels: number): Uint8Array {
  if (minPixels <= 1) return labels;
  const out = labels.slice();
  const comp = new Int32Array(w * h).fill(-1);
  const stack: number[] = [];
  const members: number[] = [];
  const nb = new Int32Array(k);
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (comp[s] !== -1) continue;
    const c = out[s];
    members.length = 0; stack.push(s); comp[s] = id; nb.fill(0);
    while (stack.length) {
      const p = stack.pop()!; members.push(p);
      const x = p % w, y = (p / w) | 0;
      const ns = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of ns) {
        if (q < 0) continue;
        if (out[q] === c) { if (comp[q] === -1) { comp[q] = id; stack.push(q); } }
        else nb[out[q]]++;
      }
    }
    if (members.length < minPixels) {
      let best = -1, bc = 0;
      for (let j = 0; j < k; j++) if (nb[j] > bc) { bc = nb[j]; best = j; }
      if (best >= 0) for (const p of members) out[p] = best;
    }
    id++;
  }
  return out;
}

export const hex = (c: RGB) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// ---------- fixed filament palettes ----------

/** Unique colors (5 bits per channel) with pixel counts, in Lab. Keeps palette search fast and exact enough. */
function colorHistogram(rgb: Float32Array) {
  const counts = new Map<number, number>();
  for (let i = 0; i < rgb.length; i += 3) {
    const key = ((rgb[i] >> 3) << 10) | ((rgb[i + 1] >> 3) << 5) | (rgb[i + 2] >> 3);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const n = counts.size;
  const lab = new Float32Array(n * 3), w = new Float32Array(n);
  let j = 0;
  for (const [key, c] of counts) {
    const [L, A, B] = toLab(((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4);
    lab[3 * j] = L; lab[3 * j + 1] = A; lab[3 * j + 2] = B; w[j] = c; j++;
  }
  return { lab, w, n };
}

/**
 * Choose the k filaments (indices into `filaments`) that best reproduce the image:
 * greedy additions, then single swaps until no swap lowers the total color error.
 */
export function chooseFilaments(rgb: Float32Array, k: number, filaments: RGB[]): number[] {
  const P = filaments.length;
  k = Math.min(k, P);
  const { lab, w, n } = colorHistogram(rgb);
  const fl = filaments.map((c) => toLab(c[0], c[1], c[2]));
  // distance table: P x n
  const D = new Float32Array(P * n);
  for (let f = 0; f < P; f++) {
    const [L, A, B] = fl[f];
    for (let j = 0; j < n; j++) {
      const a = lab[3 * j] - L, b = lab[3 * j + 1] - A, c = lab[3 * j + 2] - B;
      D[f * n + j] = Math.sqrt(a * a + b * b + c * c);
    }
  }
  const cost = (set: number[]) => {
    let s = 0;
    for (let j = 0; j < n; j++) {
      let m = Infinity;
      for (const f of set) { const d = D[f * n + j]; if (d < m) m = d; }
      s += m * w[j];
    }
    return s;
  };
  const chosen: number[] = [];
  const best = new Float32Array(n).fill(Infinity);
  while (chosen.length < k) {
    let pick = -1, pickCost = Infinity;
    for (let f = 0; f < P; f++) {
      if (chosen.includes(f)) continue;
      let s = 0;
      for (let j = 0; j < n; j++) s += Math.min(best[j], D[f * n + j]) * w[j];
      if (s < pickCost) { pickCost = s; pick = f; }
    }
    chosen.push(pick);
    for (let j = 0; j < n; j++) best[j] = Math.min(best[j], D[pick * n + j]);
  }
  let cur = cost(chosen);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let i = 0; i < chosen.length; i++) {
      for (let f = 0; f < P; f++) {
        if (chosen.includes(f)) continue;
        const trial = chosen.slice(); trial[i] = f;
        const c = cost(trial);
        if (c < cur - 1e-6) { cur = c; chosen[i] = f; improved = true; }
      }
    }
    if (!improved) break;
  }
  return chosen;
}

/** Label every pixel with its nearest color (Lab distance). */
export function assignNearest(rgb: Float32Array, colors: RGB[]): Uint8Array {
  const n = rgb.length / 3;
  const cl = colors.map((c) => toLab(c[0], c[1], c[2]));
  const labels = new Uint8Array(n);
  const cache = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const r = rgb[3 * i], g = rgb[3 * i + 1], b = rgb[3 * i + 2];
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let best = cache.get(key);
    if (best === undefined) {
      const [L, A, B] = toLab(r, g, b);
      let bd = Infinity; best = 0;
      for (let c = 0; c < cl.length; c++) {
        const x = L - cl[c][0], y = A - cl[c][1], z = B - cl[c][2];
        const d = x * x + y * y + z * z;
        if (d < bd) { bd = d; best = c; }
      }
      cache.set(key, best);
    }
    labels[i] = best;
  }
  return labels;
}
