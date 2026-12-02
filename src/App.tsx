import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Cropper from "react-easy-crop";
import {
  ImageUp, Crop as CropIcon, Palette, Square, Box, Download, ChevronLeft, ChevronRight, RotateCw, RotateCcw, Layers, Loader2, Check, RefreshCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { applyAdjust, quantize, modeFilter, removeIslands, countLabels, hex, fromHex, lum, chooseFilaments, assignNearest, type RGB } from "@/lib/colors";
import { FILAMENT_PALETTES } from "@/lib/filaments";
import { buildParts, type Part, type ShapeSpec } from "@/lib/geometry";
import { build3mf } from "@/lib/threemf";
import { makeSampleImage, loadImage, loadImageFile, renderCrop, drawFlat, canvasPng, type Area } from "@/lib/canvas";
import Viewer3D from "@/components/Viewer3D";

const PRESETS: Record<string, { label: string; w: number; h: number }> = {
  classic: { label: "Classic · 50 × 150", w: 50, h: 150 },
  slim: { label: "Slim · 40 × 140", w: 40, h: 140 },
  wide: { label: "Wide · 60 × 180", w: 60, h: 180 },
  mini: { label: "Mini · 35 × 100", w: 35, h: 100 },
  custom: { label: "Custom", w: 0, h: 0 },
};
const BEDS: Record<string, { label: string; center: [number, number] }> = {
  "256": { label: "256 × 256 mm · X1, P1, A1", center: [128, 128] },
  "180": { label: "180 × 180 mm · A1 mini", center: [90, 90] },
  "350": { label: "350 × 320 mm · H2D", center: [175, 160] },
};
const STEPS = [
  { key: "image", title: "Image & size", icon: ImageUp },
  { key: "crop", title: "Crop", icon: CropIcon },
  { key: "colors", title: "Colors", icon: Palette },
  { key: "shape", title: "Shape", icon: Square },
  { key: "export", title: "Preview & export", icon: Box },
] as const;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const mm = (v: number, d = 1) => `${+v.toFixed(d)} mm`;

function Field({ id, label, value, children, hint }: { id: string; label: string; value?: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        {value !== undefined && <span className="font-mono text-xs text-muted-foreground tabular">{value}</span>}
      </div>
      {children}
      {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

function NumberInput({ id, value, onChange, min, max, step = 1, suffix = "mm" }: { id: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; suffix?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <div className="relative">
      <Input id={id} inputMode="decimal" value={text} className="pr-10 font-mono tabular"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { const n = parseFloat(text); if (isFinite(n)) onChange(clamp(Math.round(n / step) * step, min, max)); else setText(String(value)); }}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{suffix}</span>
    </div>
  );
}

/**
 * Isolated cropper: the drag position lives here, so moving the photo re-renders only this
 * component. The crop area is reported to the app at most once per animation frame.
 */
const CropStage = memo(function CropStage({ src, aspect, zoom, rotation, radiusX, radiusY, onZoom, onRotation, onArea, interactive, posRef }: {
  src: string; aspect: number; zoom: number; rotation: number; radiusX: number; radiusY: number;
  onZoom: (z: number) => void; onRotation: (r: number) => void; onArea: (a: Area) => void;
  /** Only the Crop step may move the photo; elsewhere this is a read-only view of the framing. */
  interactive: boolean;
  /** Position kept outside this component so it survives leaving and returning to the Crop step. */
  posRef: React.MutableRefObject<{ x: number; y: number }>;
}) {
  const [crop, setCropState] = useState(posRef.current);
  const setCrop = useCallback((c: { x: number; y: number }) => { posRef.current = c; setCropState(c); }, [posRef]);
  const wrap = useRef<HTMLDivElement>(null);
  // react-easy-crop adds a document-level Safari "gesturechange" listener on pinch but removes the
  // misspelled "gesturemove" instead, so the listener outlives the gesture and the component.
  // Remove it ourselves after every gesture and on unmount.
  const inst = useRef<any>(null);
  const keepInst = useCallback((c: any) => { if (c) inst.current = c; }, []);
  useEffect(() => {
    const unhook = () => {
      const c = inst.current;
      if (c?.onGestureMove) (c.currentDoc || document).removeEventListener("gesturechange", c.onGestureMove);
    };
    const onEnd = () => setTimeout(unhook, 0);
    document.addEventListener("gestureend", onEnd);
    return () => { document.removeEventListener("gestureend", onEnd); unhook(); };
  }, []);
  useEffect(() => {
    // `inert` keeps the read-only view out of reach of mouse, touch, wheel and keyboard focus.
    if (wrap.current) (wrap.current as any).inert = !interactive;
  }, [interactive]);
  const pending = useRef<Area | null>(null);
  const raf = useRef(0);
  const report = useCallback((_: unknown, px: Area) => {
    pending.current = px;
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => { raf.current = 0; if (pending.current) onArea(pending.current); });
  }, [onArea]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const style = useMemo(() => ({
    containerStyle: { background: "transparent" },
    cropAreaStyle: { border: "2px solid hsl(var(--primary))", color: "hsl(var(--stage) / 0.78)", borderRadius: `${radiusX}% / ${radiusY}%` },
  }), [radiusX, radiusY]);
  return (
    <div ref={wrap} className={cn("absolute inset-0", !interactive && "pointer-events-none")} aria-hidden={!interactive || undefined}>
      <Cropper ref={keepInst} image={src} crop={crop} zoom={zoom} rotation={rotation} aspect={aspect} minZoom={1} maxZoom={6}
        onCropChange={setCrop} onZoomChange={onZoom} onRotationChange={onRotation} onCropComplete={report}
        objectFit="contain" restrictPosition style={style} showGrid={interactive} zoomWithScroll={interactive} />
    </div>
  );
});

export default function App() {
  // ---------- state ----------
  const [step, setStep] = useState(0);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [imgName, setImgName] = useState("Sample: dusk ridges");
  const [isSample, setIsSample] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [converting, setConverting] = useState(false);
  const [preset, setPreset] = useState("classic");
  const [width, setWidth] = useState(50);
  const [height, setHeight] = useState(150);
  const [baseT, setBaseT] = useState(0.8);
  const [colorT, setColorT] = useState(0.6);

  const [cropReset, setCropReset] = useState(0);
  const cropPos = useRef({ x: 0, y: 0 });
  // Zoom and rotation coming from the cropper's own gestures only count on the Crop step.
  const cropStepActive = useRef(false);
  cropStepActive.current = step === 1;
  const cropZoom = useCallback((z: number) => { if (cropStepActive.current) setZoom(z); }, []);
  const cropRotation = useCallback((r: number) => { if (cropStepActive.current) setRotation(r); }, []);
  const resetCrop = () => { cropPos.current = { x: 0, y: 0 }; setCropReset((n) => n + 1); };
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [area, setArea] = useState<Area | null>(null);

  const [count, setCount] = useState(4);
  const [pixel, setPixel] = useState(0.4);
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(10);
  const [saturation, setSaturation] = useState(10);
  const [smooth, setSmooth] = useState(1);
  const [minIsland, setMinIsland] = useState(0.5);
  const [overrides, setOverrides] = useState<Record<number, string>>({});
  const [paletteId, setPaletteId] = useState("bambu-pla-basic"); // "best" = free colors
  const [swaps, setSwaps] = useState<Record<number, number>>({}); // chosen filament -> user's replacement
  const [baseChoice, setBaseChoice] = useState<string>("auto");

  const [radius, setRadius] = useState(5);
  const [hole, setHole] = useState(true);
  const [holeDia, setHoleDia] = useState(5);
  const [holeOffset, setHoleOffset] = useState(10);
  const [faceDown, setFaceDown] = useState(true);

  const [bed, setBed] = useState("256");
  const [fileName, setFileName] = useState("bookmark");
  const [view, setView] = useState<"flat" | "3d">("flat");
  const [parts, setParts] = useState<Part[]>([]);
  const [building, setBuilding] = useState(false);
  const [exportState, setExportState] = useState<"idle" | "working" | "done" | "error">("idle");
  const [exportMsg, setExportMsg] = useState("");

  const fileRef = useRef<HTMLInputElement>(null);
  const flatRef = useRef<HTMLCanvasElement>(null);
  const [dragOver, setDragOver] = useState(false);

  // ---------- image loading ----------
  useEffect(() => { loadImage(makeSampleImage()).then(setImg); }, []);
  const openFile = useCallback(async (file?: File | null) => {
    if (!file) return;
    setLoadError(""); setConverting(false);
    try {
      const im = await loadImageFile(file, () => setConverting(true));
      setConverting(false);
      setImg(im); setImgName(file.name); setIsSample(false);
      resetCrop(); setZoom(1); setRotation(0); setOverrides({});
      setFileName(file.name.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "-").toLowerCase() || "bookmark");
      setArea(null); setStep(1);
    } catch (e: any) { setConverting(false); setLoadError(e.message); setStep(0); }
  }, []);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith("image/") || /\.hei[cf]$/i.test(x.name));
      if (f) openFile(f);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [openFile]);

  const choosePreset = (k: string) => {
    setPreset(k);
    if (k !== "custom") { setWidth(PRESETS[k].w); setHeight(PRESETS[k].h); }
  };

  // ---------- pipeline ----------
  const maxRadius = Math.min(width, height) / 2;
  const r = clamp(radius, 0, maxRadius);
  const gw = Math.max(8, Math.round(width / pixel));
  const gh = Math.max(8, Math.round(height / pixel));

  const dBright = useDeferredValue(brightness);
  const dContrast = useDeferredValue(contrast);
  const dSat = useDeferredValue(saturation);
  const dCount = useDeferredValue(count);
  const dSmooth = useDeferredValue(smooth);
  const dIsland = useDeferredValue(minIsland);

  // Nothing downstream is visible while framing the crop, so hold the pipeline until the Colors step.
  const reachedColors = step >= 2;
  const cropRGBA = useMemo(
    () => (reachedColors && img && area ? renderCrop(img, area, rotation, gw, gh) : null),
    [reachedColors, img, area, rotation, gw, gh]
  );
  const fp = FILAMENT_PALETTES.find((p) => p.id === paletteId) || null;
  const filRGB = useMemo(() => (fp ? fp.colors.map((c) => fromHex(c.hex)) : []), [fp]);
  const maxColors = fp ? Math.min(8, fp.colors.length) : 8;
  const kColors = Math.min(dCount, maxColors);
  const adj = useMemo(
    () => (cropRGBA ? applyAdjust(cropRGBA, { brightness: dBright, contrast: dContrast, saturation: dSat }) : null),
    [cropRGBA, dBright, dContrast, dSat]
  );
  // Filament mode: pick the k filaments that best reproduce the image.
  const chosen = useMemo(() => (adj && fp ? chooseFilaments(adj, kColors, filRGB) : null), [adj, fp, kColors, filRGB]);
  useEffect(() => setSwaps({}), [chosen]);
  const quant = useMemo(() => {
    if (!adj) return null;
    if (!fp || !chosen) {
      const q = quantize(adj, kColors);
      return { labels: q.labels, palette: q.palette, filament: null as null | number[], origin: null as null | number[] };
    }
    // apply the user's swaps, drop duplicates, order dark -> light like free mode
    const seen = new Set<number>();
    const pairs: { orig: number; cur: number }[] = [];
    for (const f of chosen) {
      const cur = swaps[f] ?? f;
      if (!seen.has(cur)) { seen.add(cur); pairs.push({ orig: f, cur }); }
    }
    pairs.sort((a, b) => lum(filRGB[a.cur]) - lum(filRGB[b.cur]));
    const palette = pairs.map((p) => filRGB[p.cur]);
    return { labels: assignNearest(adj, palette), palette, filament: pairs.map((p) => p.cur), origin: pairs.map((p) => p.orig) };
  }, [adj, fp, chosen, swaps, filRGB, kColors]);
  const labels = useMemo(() => {
    if (!quant) return null;
    const k = quant.palette.length;
    const minPx = Math.round(dIsland / (pixel * pixel));
    return removeIslands(modeFilter(quant.labels, gw, gh, k, dSmooth), gw, gh, k, minPx);
  }, [quant, dSmooth, dIsland, gw, gh, pixel]);

  useEffect(() => setOverrides({}), [dCount, paletteId]);

  const palette: RGB[] = useMemo(
    () => (quant ? quant.palette.map((c, i) => (!quant.filament && overrides[i] ? fromHex(overrides[i]) : c)) : []),
    [quant, overrides]
  );
  /** Filament name for palette entry i, when a filament palette is in use. */
  const filName = (i: number) => (fp && quant?.filament ? fp.colors[quant.filament[i]]?.name : undefined);
  const colorLabel = (i: number) => {
    const n = filName(i);
    return n ? `${fp!.label} ${n} ${hex(palette[i]).toUpperCase()}` : hex(palette[i]).toUpperCase();
  };
  const counts = useMemo(() => (labels && quant ? countLabels(labels, quant.palette.length) : []), [labels, quant]);
  const total = gw * gh;
  const autoBase = counts.length ? counts.indexOf(Math.max(...counts)) : 0;
  const baseIndex = baseChoice === "auto" ? autoBase : clamp(parseInt(baseChoice), 0, Math.max(0, palette.length - 1));

  // filament slots: colours actually present (plus the base), numbered in palette order
  const slots = useMemo(() => {
    const used = palette.map((_, i) => i).filter((i) => counts[i] > 0 || (baseT > 0 && i === baseIndex));
    const map = new Map<number, number>();
    used.forEach((i, n) => map.set(i, n + 1));
    return map;
  }, [palette, counts, baseIndex, baseT]);

  const spec: ShapeSpec = useMemo(
    () => ({ width, height, radius: r, hole: { enabled: hole, diameter: holeDia, offset: clamp(holeOffset, holeDia / 2 + 1, height / 2) } }),
    [width, height, r, hole, holeDia, holeOffset]
  );

  // flat preview
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ w: 600, h: 600 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const flatScale = Math.max(0.5, Math.min((stageSize.w - 120) / width, (stageSize.h - 110) / height));
  const showFlat = step >= 2 && view === "flat";
  useEffect(() => {
    if (!showFlat || !labels || !flatRef.current) return;
    drawFlat(flatRef.current, labels, gw, gh, palette, spec, flatScale, Math.min(2, window.devicePixelRatio || 1));
  }, [showFlat, labels, gw, gh, palette, spec, flatScale]);

  // 3D parts (debounced)
  const show3d = (step >= 2 && view === "3d") || step === 4;
  useEffect(() => {
    if (!show3d || !labels || !quant) return;
    setBuilding(true);
    const t = setTimeout(() => {
      try {
        setParts(buildParts({ spec, labels, gw, gh, paletteCount: quant.palette.length, baseThickness: baseT, colorThickness: colorT, faceDown }, baseIndex));
      } finally { setBuilding(false); }
    }, 200);
    return () => clearTimeout(t);
  }, [show3d, labels, quant, spec, gw, gh, baseT, colorT, faceDown, baseIndex]);

  useEffect(() => { if (step === 4) setView("3d"); }, [step]);
  useEffect(() => setExportState("idle"), [parts]);

  const triCount = parts.reduce((s, p) => s + p.mesh.indices.length / 3, 0);

  const doExport = async () => {
    if (!labels || !quant) return;
    setExportState("working");
    try {
      await new Promise((res) => setTimeout(res, 30));
      const finalParts = parts.length ? parts : buildParts({ spec, labels, gw, gh, paletteCount: quant.palette.length, baseThickness: baseT, colorThickness: colorT, faceDown }, baseIndex);
      // thumbnail from a small flat render
      const tc = document.createElement("canvas");
      drawFlat(tc, labels, gw, gh, palette, spec, 256 / Math.max(width, height));
      const thumb = await canvasPng(tc);
      const name = (fileName.trim() || "bookmark").replace(/\.3mf$/i, "");
      const data = build3mf({
        name, parts: finalParts, bedCenter: BEDS[bed].center, thumbnailPng: thumb,
        slotFor: (i) => slots.get(i) ?? 1, colorHex: colorLabel,
      });
      const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: "model/3mf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${name}.3mf`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setExportState("done");
      setExportMsg(`${name}.3mf · ${(data.length / 1024).toFixed(0)} KB`);
    } catch (e: any) {
      setExportState("error");
      setExportMsg(e?.message || "Export failed.");
    }
  };

  // ---------- step panels ----------
  const summary = [
    `${width} × ${height} mm`,
    rotation ? `${zoom.toFixed(1)}× · ${rotation}°` : `${zoom.toFixed(1)}× zoom`,
    `${Math.min(count, maxColors)} colors · ${fp ? fp.label : "best match"}`,
    `${mm(r)} corners${hole ? " · hole" : ""}`,
    slots.size ? `${slots.size} filaments` : "–",
  ];

  const panelImage = (
    <div className="grid gap-5">
      <div className="flex items-center gap-3 rounded-lg border bg-muted/40 p-3">
        <div className="h-16 w-12 shrink-0 overflow-hidden rounded-md border bg-background">
          {img && <img src={img.src} alt="" className="h-full w-full object-cover" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{imgName}</p>
          <p className="text-xs text-muted-foreground tabular">{img ? `${img.naturalWidth} × ${img.naturalHeight} px` : "Loading…"}{isSample ? " · example" : ""}</p>
        </div>
        <Button size="sm" variant={isSample ? "default" : "outline"} onClick={() => fileRef.current?.click()}>
          <ImageUp /> {isSample ? "Choose" : "Replace"}
        </Button>
      </div>
      {converting && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Converting iPhone photo (HEIC)…</p>}
      {loadError && (
        <div className="grid gap-1.5">
          <p className="whitespace-pre-line text-sm text-destructive">{loadError.split("\nDetails: ")[0]}</p>
          {loadError.includes("\nDetails: ") && (
            <p className="select-all break-words rounded-md bg-muted px-2 py-1.5 font-mono text-[11px] leading-relaxed text-muted-foreground">{loadError.split("\nDetails: ")[1]}</p>
          )}
        </div>
      )}
      <p className="-mt-2 text-xs text-muted-foreground">You can also drop an image on the stage or paste one.</p>
      <Separator />
      <Field id="preset" label="Bookmark size">
        <Select value={preset} onValueChange={choosePreset}>
          <SelectTrigger id="preset"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(PRESETS).map(([k, p]) => <SelectItem key={k} value={k}>{p.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="w" label="Width"><NumberInput id="w" value={width} min={15} max={120} step={0.5} onChange={(v) => { setWidth(v); setPreset("custom"); }} /></Field>
        <Field id="h" label="Height"><NumberInput id="h" value={height} min={30} max={300} step={0.5} onChange={(v) => { setHeight(v); setPreset("custom"); }} /></Field>
      </div>
      <Separator />
      <Field id="baseT" label="Base thickness" value={mm(baseT, 2)} hint="Solid backing layer in one filament.">
        <Slider id="baseT" min={0} max={2} step={0.2} value={[baseT]} onValueChange={([v]) => setBaseT(v)} />
      </Field>
      <Field id="colorT" label="Image layer thickness" value={mm(colorT, 2)} hint="Use at least 0.6 mm when light colors sit over a dark base, so they stay opaque.">
        <Slider id="colorT" min={0.2} max={1.6} step={0.2} value={[colorT]} onValueChange={([v]) => setColorT(v)} />
      </Field>
      <p className="font-mono text-xs text-muted-foreground tabular">Total thickness {mm(baseT + colorT, 2)}</p>
    </div>
  );

  const panelCrop = (
    <div className="grid gap-5">
      <p className="text-sm text-muted-foreground">Drag the image to position it inside the {width} × {height} mm frame. Scroll or pinch to zoom.</p>
      <Field id="zoom" label="Zoom" value={`${zoom.toFixed(2)}×`}>
        <Slider id="zoom" min={1} max={6} step={0.01} value={[zoom]} onValueChange={([v]) => setZoom(v)} />
      </Field>
      <Field id="rot" label="Rotation" value={`${rotation}°`}>
        <Slider id="rot" min={-180} max={180} step={1} value={[rotation]} onValueChange={([v]) => setRotation(v)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setRotation((r) => ((r - 90 + 540) % 360) - 180)}><RotateCcw /> 90°</Button>
        <Button variant="outline" size="sm" onClick={() => setRotation((r) => ((r + 90 + 540) % 360) - 180)}><RotateCw /> 90°</Button>
        <Button variant="ghost" size="sm" onClick={() => { setZoom(1); setRotation(0); resetCrop(); }}><RefreshCcw /> Reset</Button>
      </div>
    </div>
  );

  const panelColors = (
    <div className="grid gap-5">
      <Field id="palette" label="Color palette" hint={fp ? `Picks the ${fp.label} colors that best match your image.` : "Any colors. Match them to your filaments by clicking a swatch."}>
        <Select value={paletteId} onValueChange={setPaletteId}>
          <SelectTrigger id="palette"><SelectValue /></SelectTrigger>
          <SelectContent>
            {["Bambu Lab", "Overture"].map((brand) => (
              <SelectGroup key={brand}>
                <SelectLabel>{brand}</SelectLabel>
                {FILAMENT_PALETTES.filter((p) => p.brand === brand).map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.label} <span className="text-muted-foreground">· {p.colors.length}</span></SelectItem>
                ))}
              </SelectGroup>
            ))}
            <SelectGroup>
              <SelectLabel>Other</SelectLabel>
              <SelectItem value="best">Best match (any color)</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <Field id="count" label="Colors" value={`${Math.min(count, maxColors)}`} hint="One filament per color. A single AMS holds 4.">
        <Slider id="count" min={2} max={maxColors} step={1} value={[Math.min(count, maxColors)]} onValueChange={([v]) => setCount(v)} />
      </Field>
      <div className="grid gap-2">
        {palette.map((c, i) => {
          const pct = total ? (counts[i] / total) * 100 : 0;
          return (
            <div key={i} className={cn("flex items-center gap-3 rounded-md border px-2.5 py-1.5", counts[i] === 0 && "opacity-50")}>
              {fp && quant?.filament ? (
                <Select value={String(quant.filament[i])}
                  onValueChange={(v) => setSwaps((sw) => ({ ...sw, [quant.origin![i]]: Number(v) }))}>
                  <SelectTrigger aria-label={`Filament ${i + 1}`} className="h-8 min-w-0 flex-1 border-0 px-1 shadow-none">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="h-6 w-8 shrink-0 rounded-md border" style={{ background: hex(c) }} />
                      <div className="truncate text-sm">{filName(i)}</div>
                    </div>
                  </SelectTrigger>
                  <SelectContent className="max-h-80">
                    {fp.colors.map((f, j) => (
                      <SelectItem key={j} value={String(j)}>
                        <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded-sm border" style={{ background: f.hex }} />{f.name}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <>
                  <input type="color" aria-label={`Filament color ${i + 1}`} className="swatch h-7 w-9 shrink-0" value={hex(c)}
                    onChange={(e) => setOverrides((o) => ({ ...o, [i]: e.target.value }))} />
                  <span className="font-mono text-xs uppercase tabular">{hex(c)}</span>
                </>
              )}
              {!quant?.filament && overrides[i] && (
                <button className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setOverrides((o) => { const n = { ...o }; delete n[i]; return n; })}>reset</button>
              )}
              <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground tabular">{pct < 0.1 && pct > 0 ? "<0.1" : pct.toFixed(1)}%</span>
              {slots.has(i) && <Badge variant="secondary" className="shrink-0 font-mono tabular">Slot {slots.get(i)}</Badge>}
            </div>
          );
        })}
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        {fp ? "Click a filament to swap it for another one you have. The image is re-matched to your choice."
            : "Click a swatch to match it to the filament you'll load. This changes the preview and the part names, not which pixels get which color."}
      </p>
      <Separator />
      <Field id="pixel" label="Detail" value={`${pixel.toFixed(2)} mm`} hint="Smallest printed feature. 0.4 mm suits a standard 0.4 mm nozzle.">
        <Slider id="pixel" min={0.2} max={1.2} step={0.05} value={[pixel]} onValueChange={([v]) => setPixel(v)} />
      </Field>
      <Field id="bright" label="Brightness" value={`${brightness > 0 ? "+" : ""}${brightness}`}>
        <Slider id="bright" min={-100} max={100} step={1} value={[brightness]} onValueChange={([v]) => setBrightness(v)} />
      </Field>
      <Field id="contrast" label="Contrast" value={`${contrast > 0 ? "+" : ""}${contrast}`}>
        <Slider id="contrast" min={-100} max={100} step={1} value={[contrast]} onValueChange={([v]) => setContrast(v)} />
      </Field>
      <Field id="sat" label="Saturation" value={`${saturation > 0 ? "+" : ""}${saturation}`}>
        <Slider id="sat" min={-100} max={100} step={1} value={[saturation]} onValueChange={([v]) => setSaturation(v)} />
      </Field>
      <Separator />
      <Field id="smooth" label="Smoothing" value={`${smooth} ${smooth === 1 ? "pass" : "passes"}`}>
        <Slider id="smooth" min={0} max={4} step={1} value={[smooth]} onValueChange={([v]) => setSmooth(v)} />
      </Field>
      <Field id="island" label="Remove specks smaller than" value={`${minIsland.toFixed(1)} mm²`} hint="Tiny islands of color print badly and add filament swaps.">
        <Slider id="island" min={0} max={5} step={0.1} value={[minIsland]} onValueChange={([v]) => setMinIsland(v)} />
      </Field>
    </div>
  );

  const panelShape = (
    <div className="grid gap-5">
      <Field id="radius" label="Corner radius" value={mm(r)}>
        <Slider id="radius" min={0} max={Math.floor(maxRadius * 2) / 2} step={0.5} value={[r]} onValueChange={([v]) => setRadius(v)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        {[0, 3, 6, maxRadius].map((v, i) => (
          <Button key={i} size="sm" variant={Math.abs(r - v) < 0.01 ? "secondary" : "outline"} onClick={() => setRadius(v)}>
            {i === 3 ? "Rounded ends" : v === 0 ? "Square" : mm(v, 0)}
          </Button>
        ))}
      </div>
      <Separator />
      <div className="flex items-center justify-between gap-4">
        <div className="grid gap-1">
          <Label htmlFor="hole">Tassel hole</Label>
          <p className="text-xs text-muted-foreground">Centered near the top edge.</p>
        </div>
        <Switch id="hole" checked={hole} onCheckedChange={setHole} />
      </div>
      {hole && (
        <>
          <Field id="holeDia" label="Hole diameter" value={mm(holeDia)}>
            <Slider id="holeDia" min={2} max={Math.min(12, width - 6)} step={0.5} value={[holeDia]} onValueChange={([v]) => setHoleDia(v)} />
          </Field>
          <Field id="holeOff" label="Distance from top" value={mm(spec.hole.offset)}>
            <Slider id="holeOff" min={holeDia / 2 + 1} max={30} step={0.5} value={[spec.hole.offset]} onValueChange={([v]) => setHoleOffset(v)} />
          </Field>
        </>
      )}
      <Separator />
      <div className="flex items-center justify-between gap-4">
        <div className="grid gap-1">
          <Label htmlFor="facedown">Print image face-down</Label>
          <p className="text-xs leading-relaxed text-muted-foreground">Puts the image on the build plate for a plate-textured or glossy finish. The image is mirrored so it reads correctly when flipped.</p>
        </div>
        <Switch id="facedown" checked={faceDown} onCheckedChange={setFaceDown} />
      </div>
    </div>
  );

  const panelExport = (
    <div className="grid gap-5">
      <div className="grid gap-2">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Filament slots</p>
        <div className="overflow-hidden rounded-md border">
          {[...slots.entries()].map(([i, s]) => (
            <div key={i} className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0">
              <span className="w-12 font-mono text-xs tabular">Slot {s}</span>
              <span className="h-4 w-4 rounded-sm border" style={{ background: hex(palette[i]) }} />
              <span className="min-w-0 truncate text-xs">{filName(i) ?? <span className="font-mono uppercase tabular">{hex(palette[i])}</span>}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {[i === baseIndex && baseT > 0 ? "base" : "", counts[i] > 0 ? "image" : ""].filter(Boolean).join(" + ")}
              </span>
            </div>
          ))}
        </div>
      </div>
      <Field id="base" label="Base filament" hint="Defaults to the most-used color, which keeps the edges consistent.">
        <Select value={baseChoice} onValueChange={setBaseChoice}>
          <SelectTrigger id="base"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Most-used color ({palette[autoBase] ? filName(autoBase) ?? hex(palette[autoBase]) : "–"})</SelectItem>
            {palette.map((c, i) => (
              <SelectItem key={i} value={String(i)}>
                <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded-sm border" style={{ background: hex(c) }} />{filName(i) ?? <span className="font-mono">{hex(c)}</span>}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field id="bed" label="Printer bed" hint="Places the bookmark at the center of the plate.">
        <Select value={bed} onValueChange={setBed}>
          <SelectTrigger id="bed"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.entries(BEDS).map(([k, b]) => <SelectItem key={k} value={k}>{b.label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <Field id="fname" label="File name">
        <div className="relative">
          <Input id="fname" value={fileName} onChange={(e) => setFileName(e.target.value)} className="pr-12" />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">.3mf</span>
        </div>
      </Field>
      <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-3 text-center">
        {[["Parts", String(parts.length)], ["Triangles", triCount ? `${(triCount / 1000).toFixed(1)}k` : "–"], ["Height", mm(baseT + colorT, 2)]].map(([k, v]) => (
          <div key={k}><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">{k}</dt><dd className="font-mono text-sm tabular">{v}</dd></div>
        ))}
      </dl>
      <Button size="lg" onClick={doExport} disabled={!labels || exportState === "working" || building}>
        {exportState === "working" ? <Loader2 className="animate-spin" /> : <Download />}
        {exportState === "working" ? "Building 3MF…" : "Download .3mf"}
      </Button>
      {exportState === "done" && <p className="flex items-center gap-2 text-sm text-primary"><Check className="size-4" /> Downloaded {exportMsg}</p>}
      {exportState === "error" && <p className="text-sm text-destructive">{exportMsg}</p>}
      <div className="rounded-lg border border-dashed p-3 text-xs leading-relaxed text-muted-foreground">
        In Bambu Studio, open the file and choose to import geometry if asked. Each color is a separate part already assigned to the slot above. Set your filaments in those slots, then slice.
      </div>
    </div>
  );

  const panels = [panelImage, panelCrop, panelColors, panelShape, panelExport];
  const descriptions = [
    "Pick a photo and the size you want to print.",
    "Frame the part of the image that goes on the bookmark.",
    "Reduce the image to a few printable filament colors.",
    "Round the corners and add a hole for a tassel.",
    "Check the model, then download it for Bambu Studio.",
  ];

  // ---------- stage ----------
  const aspect = width / height;
  const stage = (
    <div ref={stageRef}
      className={cn("stage-dots relative h-full w-full overflow-hidden", dragOver && "ring-2 ring-inset ring-primary")}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); openFile(e.dataTransfer.files?.[0]); }}>
      {step < 2 && img && (
        <div className="absolute inset-4 sm:inset-8">
          <CropStage key={`${img.src}|${cropReset}`} src={img.src} aspect={aspect} zoom={zoom} rotation={rotation}
            radiusX={(r / width) * 100} radiusY={(r / height) * 100}
            onZoom={cropZoom} onRotation={cropRotation} onArea={setArea}
            interactive={step === 1} posRef={cropPos} />
        </div>
      )}
      {step === 0 && img && (
        <div className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2">
          <Button size="sm" variant="secondary" className="shadow-sm" onClick={() => setStep(1)}><CropIcon /> Adjust crop</Button>
        </div>
      )}
      {step >= 2 && (
        <div className="absolute right-3 top-3 z-10">
          <Tabs value={view} onValueChange={(v) => setView(v as any)}>
            <TabsList>
              <TabsTrigger value="flat"><Layers /> Flat</TabsTrigger>
              <TabsTrigger value="3d"><Box /> 3D</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      )}
      {showFlat && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="relative" style={{ width: width * flatScale, height: height * flatScale }}>
            <canvas ref={flatRef} style={{ width: width * flatScale, height: height * flatScale }} className="block drop-shadow-[0_6px_18px_rgba(0,0,0,0.25)]" />
            <div className="absolute -bottom-7 left-0 right-0 flex items-center gap-2">
              <span className="h-px flex-1 bg-foreground/30" />
              <span className="font-mono text-[11px] text-muted-foreground tabular">{width} mm</span>
              <span className="h-px flex-1 bg-foreground/30" />
            </div>
            <div className="absolute -left-8 bottom-0 top-0 flex flex-col items-center gap-2">
              <span className="w-px flex-1 bg-foreground/30" />
              <span className="font-mono text-[11px] text-muted-foreground tabular [writing-mode:vertical-rl] rotate-180">{height} mm</span>
              <span className="w-px flex-1 bg-foreground/30" />
            </div>
          </div>
          {faceDown && <Badge variant="outline" className="absolute bottom-3 left-3 bg-background/80">Shown as seen from the image side</Badge>}
        </div>
      )}
      {show3d && view === "3d" && (
        <>
          <Viewer3D parts={parts} colors={palette} size={{ w: width, h: height }} flip={faceDown} thickness={baseT + colorT} />
          <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 text-xs text-muted-foreground">
            {building ? <><Loader2 className="size-3.5 animate-spin" /> Building mesh…</> : <span>Drag to orbit · scroll to zoom{faceDown ? " · shown image side up, prints face-down" : ""}</span>}
          </div>
        </>
      )}
      {!img && <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground"><Loader2 className="mr-2 size-4 animate-spin" /> Loading</div>}
    </div>
  );

  // ---------- layout ----------
  return (
    <div className="flex min-h-full flex-col lg:h-full">
      <input ref={fileRef} id="file" type="file" accept="image/*,.heic,.heif" hidden onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = ""; }} />
      <header className="flex items-center justify-between gap-4 border-b px-4 py-3 sm:px-6">
        <div className="flex items-baseline gap-3">
          <h1 className="font-display text-xl font-semibold tracking-tight">Bookmark Press</h1>
          <span className="hidden text-sm text-muted-foreground sm:inline">Photo to multicolor 3MF for Bambu Studio</span>
        </div>
        <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}><ImageUp /> Open image</Button>
      </header>

      <div className="flex flex-1 flex-col-reverse lg:min-h-0 lg:flex-row">
        <aside className="flex w-full flex-col border-t lg:w-[400px] lg:shrink-0 lg:border-r lg:border-t-0">
          <nav aria-label="Steps" className="border-b px-4 py-3 sm:px-6">
            <ol className="flex gap-1 overflow-x-auto lg:grid lg:gap-0.5 lg:overflow-visible">
              {STEPS.map((s, i) => {
                const active = i === step;
                return (
                  <li key={s.key} className="shrink-0">
                    <button onClick={() => setStep(i)}
                      className={cn("flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground")}
                      aria-current={active ? "step" : undefined}>
                      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[11px]",
                        active ? "border-primary bg-primary text-primary-foreground" : i < step ? "border-primary/50 text-primary" : "")}>{i + 1}</span>
                      <span className="font-medium">{s.title}</span>
                      <span className="ml-auto hidden truncate font-mono text-[11px] text-muted-foreground tabular lg:inline">{summary[i]}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
          <div className="flex-1 lg:overflow-y-auto">
            <Card className="m-4 border-0 shadow-none sm:m-6 bg-transparent">
              <CardHeader className="px-0 pt-0">
                <CardTitle className="font-display text-2xl font-semibold">{STEPS[step].title}</CardTitle>
                <CardDescription>{descriptions[step]}</CardDescription>
              </CardHeader>
              <CardContent className="px-0 pb-0">{panels[step]}</CardContent>
            </Card>
          </div>
          <div className="flex items-center justify-between gap-2 border-t px-4 py-3 sm:px-6">
            <Button variant="ghost" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}><ChevronLeft /> Back</Button>
            <span className="font-mono text-xs text-muted-foreground tabular">{step + 1} / {STEPS.length}</span>
            {step < STEPS.length - 1 ? (
              <Button onClick={() => setStep((s) => s + 1)}>Next <ChevronRight /></Button>
            ) : (
              <Button onClick={doExport} disabled={!labels || exportState === "working" || building}><Download /> .3mf</Button>
            )}
          </div>
        </aside>
        <main className="relative h-[62vh] min-h-[380px] lg:h-auto lg:flex-1">{stage}</main>
      </div>
    </div>
  );
}
