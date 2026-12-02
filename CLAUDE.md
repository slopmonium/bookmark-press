# Bookmark Press

Single-page React app (Vite + TypeScript + Tailwind + shadcn/ui) that turns a photo into a multicolor bookmark `.3mf` for Bambu Studio. `npm run build` produces one self-contained `dist/index.html` via vite-plugin-singlefile; keep it that way (no runtime network fetches, no separate asset files).

## Commands

- `npm run dev`, `npm run build`, `npm run typecheck`
- Verify changes by building and opening `dist/index.html` in a browser; check the full flow through to downloading a 3MF.

## Deploy

Pushes to `main` deploy `dist/` to GitHub Pages via `.github/workflows/pages.yml` (typecheck and build must pass). Live at https://slopmonium.github.io/bookmark-press/

## Layout

- `src/App.tsx`: the five-step UI (Image & size, Crop, Colors, Shape, Preview & export) and the image pipeline wiring. `CropStage` isolates the cropper so dragging doesn't re-render the app.
- `src/lib/colors.ts`: brightness/contrast/saturation, k-means "best match", filament palette selection (`chooseFilaments`, `assignNearest`), smoothing and speck removal.
- `src/lib/filaments.ts`: generated Bambu and Overture palettes (name + hex).
- `src/lib/geometry.ts`: traces each color region from the pixel grid, clips to the rounded-rect/hole outline (clipper-lib), triangulates (libtess) and extrudes into watertight meshes.
- `src/lib/threemf.ts`: writes the Bambu-flavored 3MF (production extension, one object with one part per color, `Metadata/model_settings.config` assigns each part's extruder).
- `src/lib/canvas.ts`: image loading (createImageBitmap, data: URL, then libheif for HEIC), cropping and flat preview drawing.
- `src/components/Viewer3D.tsx`: three.js preview.
- `src/components/ui/`: shadcn components.

## Things that were deliberate

- Every exported part must be manifold. Regions are shrunk by 2 µm so corner-touching regions don't share vertices, and libtess is used instead of earcut because earcut produced non-manifold edges on pixel-grid outlines.
- Photo loading avoids `blob:` URLs and web workers; some viewers block them.
- The cropper is interactive only on the Crop step. react-easy-crop leaks a Safari `gesturechange` listener (it removes `gesturemove` instead); `CropStage` removes it, and zoom/rotation updates from the cropper are ignored outside the Crop step.
- Defaults: Bambu PLA Basic palette, 4 colors, image printed face-down.
