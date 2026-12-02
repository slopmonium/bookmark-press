# Bookmark Press

Turn a photo into a multicolor 3D-printable bookmark. Pick an image and size, crop it, reduce it to filament colors, round the corners, preview it in 3D and download a `.3mf` that opens in Bambu Studio with each color already assigned to its own filament slot.

Runs entirely in the browser. The build is a single self-contained HTML file.

**Use it:** https://slopmonium.github.io/bookmark-press/

## Features

- Bookmark size presets or custom width and height, plus base and image-layer thickness
- Crop with drag, zoom and rotate, framed to the bookmark's proportions
- Color palettes: official Bambu Lab PLA Basic (default), PLA Matte, PETG HF, Overture PLA and Matte PLA, or best-match free colors
- Corner radius, optional tassel hole, and face-down printing (image mirrored to read correctly)
- 3D preview and Bambu Studio-compatible 3MF export: one object, one part per color, filament slots pre-assigned
- Opens JPG, PNG, WebP and iPhone HEIC photos

## Develop

```sh
npm install
npm run dev        # local dev server
npm run build      # writes dist/index.html, a single file you can open offline
npm run typecheck
```

## Deploy

Every push to `main` builds the app and publishes it to GitHub Pages (`.github/workflows/pages.yml`).

## Printing

Open the `.3mf` in Bambu Studio (choose to load geometry if asked), load the filaments shown in the export step into the matching slots, and slice.

## Color data sources

- Bambu Lab: `filaments_color_codes.json` from the BambuStudio repo (`resources/profiles/BBL/filament`)
- Overture: Overture's published Filament Hex Code List (PDF). Overture notes these are reference values.
