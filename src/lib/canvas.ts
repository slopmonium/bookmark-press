// Browser-only image helpers.
import type { RGB } from "./colors";
import type { ShapeSpec } from "./geometry";

export interface Area { x: number; y: number; width: number; height: number }

/** Sample scene so the tool opens in a working state: dusk over layered ridges. */
export function makeSampleImage(): string {
  const W = 600, H = 1500;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d")!;
  const sky = g.createLinearGradient(0, 0, 0, H * 0.7);
  sky.addColorStop(0, "#14284b");
  sky.addColorStop(0.45, "#4b5d8f");
  sky.addColorStop(0.75, "#e58a5a");
  sky.addColorStop(1, "#f6c879");
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  // stars
  g.fillStyle = "#f4f1e6";
  let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 60; i++) { const r = rnd() * 3 + 1.5; g.beginPath(); g.arc(rnd() * W, rnd() * H * 0.32, r, 0, Math.PI * 2); g.fill(); }
  // sun
  g.fillStyle = "#fbe3a1"; g.beginPath(); g.arc(W * 0.62, H * 0.6, 120, 0, Math.PI * 2); g.fill();
  const ridge = (base: number, amp: number, freq: number, phase: number, color: string) => {
    g.fillStyle = color; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 4) {
      const y = base - amp * (0.6 * Math.sin(x * freq + phase) + 0.4 * Math.sin(x * freq * 2.7 + phase * 1.9)) - (x % 97 < 30 ? 10 : 0) * 0;
      g.lineTo(x, y);
    }
    g.lineTo(W, H); g.closePath(); g.fill();
  };
  ridge(H * 0.66, 70, 0.012, 1.2, "#7c6a8e");
  ridge(H * 0.74, 90, 0.009, 3.1, "#3f5a6b");
  ridge(H * 0.84, 80, 0.014, 0.4, "#1f3a40");
  // pines
  g.fillStyle = "#0e1f22";
  for (let i = 0; i < 9; i++) {
    const x = 30 + i * 70 + rnd() * 20, h = 160 + rnd() * 160, base = H * 0.93 + rnd() * 30;
    g.beginPath(); g.moveTo(x, base - h);
    for (let k = 0; k < 5; k++) {
      const y = base - h + ((k + 1) / 5) * h;
      const w = ((k + 1) / 5) * h * 0.28;
      g.lineTo(x + w, y); g.lineTo(x + w * 0.35, y);
    }
    for (let k = 4; k >= 0; k--) {
      const y = base - h + ((k + 1) / 5) * h;
      const w = ((k + 1) / 5) * h * 0.28;
      g.lineTo(x - w * 0.35, y); g.lineTo(x - w, y);
    }
    g.closePath(); g.fill();
  }
  g.fillRect(0, H * 0.95, W, H * 0.05);
  return c.toDataURL("image/png");
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("image element failed to load"));
    img.src = src;
  });
}

export const BUILD = "2026-10-08e";

// Includes the brands recent iPhones write (MiHE/MiHB/MiPr for HDR and 48 MP shots, tmap for gain maps).
const HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "mif2", "msf1", "miaf", "MiHE", "MiHB", "MiHA", "MiPr", "tmap", "avci"];
const MAX_SIDE = 3000; // far more than the finest print detail needs (150 mm at 0.2 mm = 750 px)

async function header(file: File) {
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  return String.fromCharCode(...head);
}

/** iPhone photos are HEIC; check the type, the extension, then the file's own header. */
export async function looksLikeHeic(file: File): Promise<boolean> {
  if (/image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) return true;
  const text = await header(file);
  return text.slice(4, 8) === "ftyp" && HEIF_BRANDS.some((b) => text.slice(8, 64).includes(b));
}

function describe(file: File, head: string) {
  const sig = head.slice(4, 8) === "ftyp"
    ? `ftyp ${head.slice(8, 12)}`
    : [...head.slice(0, 8)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join(" ");
  return `${file.name || "pasted image"} · ${(file.size / 1048576).toFixed(1)} MB · type "${file.type || "none"}" · header ${sig} · build ${BUILD}`;
}

function errText(e: unknown) {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "type" in e) return `${(e as Event).type} event`;
  return String(e);
}

/**
 * Draw any decoded source onto a canvas (capped at MAX_SIDE) and return it as a data: URL image.
 * No blob: URLs anywhere, so this works in viewers that block them.
 */
async function toImage(src: CanvasImageSource, w: number, h: number, alpha: boolean): Promise<HTMLImageElement> {
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(src, 0, 0, c.width, c.height);
  return loadImage(c.toDataURL(alpha ? "image/png" : "image/jpeg", 0.92));
}

function readAsDataURL(file: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(r.error || new Error("file read failed"));
    r.readAsDataURL(file);
  });
}

let heifModule: any = null;
async function decodeHeif(file: File): Promise<HTMLImageElement> {
  if (!heifModule) {
    const factory = (await import("libheif-js/libheif-wasm/libheif-bundle.mjs")).default;
    heifModule = await factory();
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const decoder = new heifModule.HeifDecoder();
  const images = decoder.decode(data);
  if (!images || !images.length) throw new Error("no HEIF image found in file");
  const image = images[0];
  const w = image.get_width(), h = image.get_height();
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  const id = g.createImageData(w, h);
  await new Promise<void>((res, rej) => image.display(id, (out: ImageData | null) => (out ? res() : rej(new Error("HEIF processing error")))));
  g.putImageData(id, 0, 0);
  for (const im of images) im.free?.();
  return toImage(c, w, h, false);
}

/**
 * Open any supported photo. Tries, in order: the browser's bitmap decoder, a data: URL in an <img>
 * (Safari reads HEIC this way), then libheif for HEIC files other browsers can't read.
 */
export async function loadImageFile(file: File, onConverting?: () => void): Promise<HTMLImageElement> {
  const isHeic = await looksLikeHeic(file);
  const alpha = !isHeic && !/jpe?g/i.test(file.type);
  const reasons: string[] = [];
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      const img = await toImage(bmp, bmp.width, bmp.height, alpha);
      bmp.close();
      return img;
    } catch (e) { reasons.push(`bitmap: ${errText(e)}`); }
  }
  try {
    const raw = await loadImage(await readAsDataURL(file));
    return await toImage(raw, raw.naturalWidth, raw.naturalHeight, alpha);
  } catch (e) { reasons.push(`img: ${errText(e)}`); }
  onConverting?.();
  await new Promise((r) => setTimeout(r, 30)); // let the "Converting" note paint before decoding
  try {
    return await decodeHeif(file);
  } catch (e) { reasons.push(`heif: ${errText(e)}`); }
  throw new Error(
    (isHeic ? "This HEIC photo couldn't be converted." : "That file couldn't be read as an image. Try a JPG, PNG, WebP or HEIC.") +
      `\nDetails: ${describe(file, await header(file).catch(() => ""))} · ${reasons.join(" · ")}`
  );
}

/** Render the cropped (and rotated) region into an outW x outH RGBA buffer. */
export function renderCrop(img: HTMLImageElement, area: Area, rotation: number, outW: number, outH: number): Uint8ClampedArray {
  const rad = (rotation * Math.PI) / 180;
  const sin = Math.abs(Math.sin(rad)), cos = Math.abs(Math.cos(rad));
  const bw = img.naturalWidth * cos + img.naturalHeight * sin;
  const bh = img.naturalWidth * sin + img.naturalHeight * cos;
  // Step 1: extract the crop at source resolution (capped) from the rotated image.
  const maxSide = 2400;
  const k = Math.min(1, maxSide / Math.max(area.width, area.height));
  const mid = document.createElement("canvas");
  mid.width = Math.max(1, Math.round(area.width * k));
  mid.height = Math.max(1, Math.round(area.height * k));
  const m = mid.getContext("2d")!;
  m.fillStyle = "#ffffff"; m.fillRect(0, 0, mid.width, mid.height);
  m.scale(k, k);
  m.translate(-area.x, -area.y);
  m.translate(bw / 2, bh / 2);
  m.rotate(rad);
  m.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  // Step 2: downsample in halving steps for a clean average.
  let src: HTMLCanvasElement = mid;
  while (src.width / 2 >= outW && src.height / 2 >= outH) {
    const half = document.createElement("canvas");
    half.width = Math.round(src.width / 2); half.height = Math.round(src.height / 2);
    const h = half.getContext("2d")!;
    h.imageSmoothingQuality = "high";
    h.drawImage(src, 0, 0, half.width, half.height);
    src = half;
  }
  const out = document.createElement("canvas");
  out.width = outW; out.height = outH;
  const o = out.getContext("2d", { willReadFrequently: true })!;
  o.imageSmoothingQuality = "high";
  o.drawImage(src, 0, 0, outW, outH);
  return o.getImageData(0, 0, outW, outH).data;
}

export function shapePath(ctx: CanvasRenderingContext2D, spec: ShapeSpec, scale: number) {
  const W = spec.width * scale, H = spec.height * scale;
  const r = Math.max(0, Math.min(spec.radius, spec.width / 2, spec.height / 2)) * scale;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.arcTo(W, 0, W, H, r);
  ctx.arcTo(W, H, 0, H, r);
  ctx.arcTo(0, H, 0, 0, r);
  ctx.arcTo(0, 0, W, 0, r);
  ctx.closePath();
  if (spec.hole.enabled && spec.hole.diameter > 0) {
    ctx.moveTo(W / 2 + (spec.hole.diameter / 2) * scale, spec.hole.offset * scale);
    ctx.arc(W / 2, spec.hole.offset * scale, (spec.hole.diameter / 2) * scale, 0, Math.PI * 2, true);
  }
}

/** Draw quantized labels, clipped to the bookmark outline, at `scale` px per mm. */
export function drawFlat(
  canvas: HTMLCanvasElement, labels: Uint8Array, gw: number, gh: number, colors: RGB[], spec: ShapeSpec, scale: number, dpr = 1
) {
  const pix = document.createElement("canvas");
  pix.width = gw; pix.height = gh;
  const p = pix.getContext("2d")!;
  const id = p.createImageData(gw, gh);
  for (let i = 0; i < labels.length; i++) {
    const c = colors[labels[i]] || [255, 0, 255];
    id.data[4 * i] = c[0]; id.data[4 * i + 1] = c[1]; id.data[4 * i + 2] = c[2]; id.data[4 * i + 3] = 255;
  }
  p.putImageData(id, 0, 0);
  canvas.width = Math.round(spec.width * scale * dpr);
  canvas.height = Math.round(spec.height * scale * dpr);
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  shapePath(ctx, spec, scale);
  ctx.clip("evenodd");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(pix, 0, 0, spec.width * scale, spec.height * scale);
  ctx.restore();
}

export async function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array | undefined> {
  const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/png"));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
}
