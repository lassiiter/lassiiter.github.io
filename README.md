# Tristan Lassiter — Portfolio (`lassiiter.github.io`)

Personal portfolio for **Tristan Lassiter**, Staff Technical Artist at Meta Reality Labs: **[lassiiter.github.io](https://lassiiter.github.io/)**

Built as a zero-build, zero-framework static site (vanilla HTML, CSS, ES JavaScript, and WebGL 2) where page lighting, soft shadows, multi-bounce global illumination, stained-glass refraction/absorption, and autonomous flocking lights are rendered live behind the DOM.

---

## Highlights

### Live WebGL 2 Radiance Cascades Lighting
The background canvas (`#radiance-page`) reads live DOM geometry and renders real-time 2D global illumination synced to scroll, resize, and pointer movement:

* **DOM-driven scene geometry** — Measures `[data-baffle]`, `[data-aperture-baffle]`, `[data-emitter]`, `[data-reflector]`, and rotated `[data-scene-glass]` elements (including CSS `border-radius` corners and `.gallery-strip` scroll clipping) and uploads them into `RGBA32F` data textures.
* **4-level 2D Radiance Cascades GI** — Traces cascade intervals `[0, 0.058]`, `[0.058, 0.21]`, `[0.21, 0.74]`, and `[0.74, 2.6]` across a `64×48` base grid with 4× angular branching per level (`8 → 32 → 128 → 512` rays).
  * **Refined bilinear merge** — 16-tap parent-aligned interval bridging paired with a 9-neighbor wall-aware tent gather near occluders to prevent light leaking across thin baffles.
  * **Packed transmission & multi-bounce** — Packs 3×8-bit RGB transmission into the 24-bit significand of `RGBA32F` alpha while feeding previous-frame scene irradiance and reflector panels back into cascade hits (pre-seeded on frame 1 to avoid a frame-2 brightness pop).
* **Analytic area-disk shadows & stained glass** — Evaluates exact disk-integral soft shadows (`asin(x) + x√(1 − x²)`) with rounded-corner intersections, subtle penumbra diffraction, Beer–Lambert spectral absorption, per-channel RGB edge dispersion on glass panes, and highlight-driven lateral chromatic aberration.
* **Title glyph lighting** — Rasterizes hovered or focused headings onto an offscreen canvas (`glyphCanvas`) to emit soft tinted light directly from the letterforms.
* **Fast cold shader startup** — Splits direct light, glass masks, halos, and flock accumulation across compact MRT passes compiled asynchronously via `KHR_parallel_shader_compile` (with a lightweight opening pass fallback when `EXT_color_buffer_float` is unavailable), reducing cold shader compilation from ~30s to under 2s. Per-light `R16UI` culling and viewport-band partitioning keep runtime work bounded.
* **Autonomous boid flock (`radiance-flock.js`)** — Schools of luminous boids patrol the left corridor across sections (plus a solo patroller inside the interactive mini chamber), navigating around OBB baffles and glass panes, splitting/merging dynamically, migrating through partition gaps, and scattering away from the cursor.
* **Interactive controls & live probe inspector** — Floating 6-color Prism light palette (`White`, `Blue`, `Violet`, `Red`, `Orange`, `Green`), pin up to 5 lights in open space, an inline interactive light chamber in the *Portfolio Website* card, and a draggable split-screen **Radiance Cascades** inspector toggling cascade levels (`0–3`), bilinear fix (`Refined` / `Original`), and `Multi-bounce` (`On` / `Off`).

### Portfolio Content & Interactive Media
* **Professional work** — Meta Quest Home Environments (autoplaying Immersive Home system loops, Connect 2025 keynote clip selector, and a 12-environment scrollable gallery strip) plus Ray-Ban Meta & Quest Hardware featuring a lazy-warmed interactive Draco glTF `<model-viewer>` (Gen 1 & Gen 2 Wayfarer frames with custom glTF material overrides) and studio renders.
* **Projects** — Technical art and graphics projects (*Geometry Nodes Bridge*, *Texture Graph Material Bridge*, *ComfyUI Sapiens2*, *Portfolio Website*, and *Duelyst II*) with viewport-aware looping previews and multi-media lightboxes.
* **Real-time Art** — Curated 3×3 showcase pulled from [ArtStation](https://lassiter.artstation.com/) covering Unreal Engine 5.7 (*Snowy Forest* with looping preview, 8 breakdown videos, and PCG/Snow shader graphs), environments, hero assets, and grouped *Weapons* and *Procedural Materials* lightboxes with dynamic per-slide ArtStation links.
* **Experience & Contact** — Career timeline, resume PDF, and profile links.
* **Accessibility & graceful fallbacks** — Native `<dialog>` lightbox with keyboard navigation (`←`, `→`, `Esc`), `prefers-reduced-motion` support (pauses preview loops, boid motion, turntable rotation, and transitions), and clean `forced-colors` / print fallbacks.

---

## Project Structure

```text
.
├── index.html                  # Single-page markup, semantic sections, and lightbox dialog
├── radiance-portfolio.css      # Base layout, typography, and structural rules
├── radiance-minimal.css        # Aperture layout, Prism UI chrome, optics placement, responsive rules
├── environment-gallery.css     # Galleries, 3D viewer stage, 3×3 art grid, and lightbox dialog styles
├── radiance-webgl.js           # WebGL 2 context bootstrap, async KHR_parallel_shader_compile loader, FBO helpers
├── radiance-color-studies.js   # Prism color palette, swatch setup, and CSS theme variables
├── radiance-flock.js           # 2D boid flocking simulation, OBB obstacle avoidance, and corridor migration
├── radiance-portfolio.js       # 2D Radiance Cascades GI, analytic soft shadows, glass optics, and inspector UI
├── radiance-minimal.js         # Custom range scrollbar sync for horizontal strips and project media sizing
├── environment-gallery.js      # Unified modal lightbox, video preview observer, keynote player, and <model-viewer>
├── assets/                     # Resume PDF
├── radiance/
│   ├── environments/           # Quest Home environment stills, matte thumbnails, and Immersive Home loops
│   ├── hardware/               # Ray-Ban Meta Draco .glb models, HDRIs, vendored model-viewer, headset renders
│   ├── keynotes/               # Meta Connect 2025 keynote clips and posters
│   ├── projects/               # Looping previews, walkthrough videos, and stills for featured projects
│   └── art/                    # Optimized WebP renders, thumbnails, and UE 5.7 clips for Real-time Art
└── portfolio-concepts/         # Archived exploratory layout and debugger prototypes
```

---

## Running Locally

Because the site loads ES modules (`model-viewer`), `.glb` assets, and `.hdr` environment maps over HTTP, serve the repository from a local static server rather than opening `index.html` via `file://`:

```bash
python -m http.server 4173 --bind 127.0.0.1
```

Then open [http://127.0.0.1:4173/](http://127.0.0.1:4173/).

> **Tip:** Append `?shader-rev=1` (any positive integer) to bust the browser's compiled WebGL shader cache when iterating on GLSL in `radiance-portfolio.js`.

---

## Deployment

Hosted directly from `main` via **GitHub Pages** (`https://lassiiter.github.io/`). No build or bundling step is required—assets are pre-optimized as `.webp`, `+faststart` H.264 `.mp4`, and Draco-compressed `.glb`, with versioned query strings in `index.html` for cache busting.

---

## Credits & Third-Party Assets

* **3D Viewer:** [`@google/model-viewer`](https://modelviewer.dev/) (vendored in `radiance/hardware/glasses/vendor/`).
* **HDRI:** *Studio Wizja 02* by [Poly Haven](https://polyhaven.com/a/studio_wizja_02) (CC0).
