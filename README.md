# lassiiter.github.io

Personal portfolio for **Tristan Lassiter**, Staff Technical Artist at Meta Reality Labs — live at **[lassiiter.github.io](https://lassiiter.github.io/)**.

The site is a zero-build, zero-framework static page (vanilla HTML, CSS, ES JavaScript, and WebGL 2) whose background is a real-time **2D Radiance Cascades** global-illumination engine driven directly by the page's DOM geometry.

![Live WebGL 2 2D Radiance Cascades chamber showing analytic soft shadows, cobalt reflector bounce, and stained-glass spectral dispersion](radiance/mini-chamber.webp)

---

## How the Radiance Cascades Renderer Works

Traditional 2D global illumination either traces many rays per pixel (expensive) or interpolates a single uniform probe grid (prone to ringing and blurred shadows). **Radiance Cascades**—introduced by Alexander Sannikov—exploits the *penumbra theorem*: light from nearby surfaces changes rapidly across space but only needs coarse angular sampling, whereas light from distant surfaces varies smoothly across space and demands high angular resolution.

This implementation splits ray tracing into **4 hierarchical cascades** over a `64×48` base probe grid. Each coarser level halves spatial resolution while quadrupling angular resolution (`8 → 32 → 128 → 512` rays) across progressively longer ray intervals (`[0, 0.058]`, `[0.058, 0.21]`, `[0.21, 0.74]`, `[0.74, 2.6]`). Cascades are merged top-down from far field to near field so distant radiance propagates cleanly into the dense near-field grid, which is then integrated into a continuous 2D irradiance field.

Rather than rendering a static scene, the page treats the **live DOM as a 2D optical environment**. On layout and scroll, DOM elements tagged as baffles (`[data-baffle]`, `[data-aperture-baffle]`), emitters (`[data-emitter]`), reflectors (`[data-reflector]`), and rotated stained-glass panes (`[data-scene-glass]`) are measured—preserving CSS `border-radius` geometry and scroll-strip clipping—and uploaded to `RGBA32F` data textures. Autonomous boid schools (`radiance-flock.js`) steer around those same walls and glass panes as moving light sources alongside the cursor and user-placed pins.

You can inspect the underlying solver directly on the site via the probe toggle in the left lighting toolbar, which exposes a split-screen view of cascade levels `0–3`, the bilinear fix, and multi-bounce illumination.

### Technical Highlights

* **Bilinear Fix & Wall-Aware Gather** — Eliminates light leaking across thin baffles by replacing naive bilinear parent lookups with a 16-tap parent-aligned interval bridge, paired with a visibility-tested 9-neighbor tent gather near occluder boundaries (toggleable live against the unrefined merge in the inspector).
* **Single-Target Packed Transmission & Pre-Seeded Multi-Bounce GI** — Packs 3×8-bit RGB glass transmission into the 24-bit significand of an `RGBA32F` alpha channel while keeping RGB linear for radiance. Previous-frame scene irradiance and reflector panels feed back into cascade hits for diffuse multi-bounce GI, pre-seeded on frame 1 so lighting converges immediately without a frame-2 brightness pop.
* **Hybrid Analytic Area-Disk Shadows & Spectral Glass** — Combines Radiance Cascades indirect GI with exact projected-interval disk integration (`asin(x) + x√(1 − x²)`) for smooth penumbrae around rounded DOM corners, plus Beer–Lambert spectral absorption, RGB edge dispersion through stained-glass panes, and offscreen glyph rasterization for hovered headings.
* **Sub-2s Cold Shader Compilation** — Decomposes direct light, glass masks, halos, and flock accumulation into compact split MRT passes compiled asynchronously via `KHR_parallel_shader_compile`, backed by per-light `R16UI` blocker/glass culling and viewport-band geometry partitioning—cutting cold shader loads from ~30s to under 2s.

---

## Repository Overview

```text
.
├── index.html                  # Portfolio markup and native <dialog> lightbox
├── radiance-webgl.js           # WebGL 2 context bootstrap and async shader compiler
├── radiance-portfolio.js       # 2D Radiance Cascades GI, analytic shadows, glass optics, probe inspector
├── radiance-flock.js           # 2D boid flocking simulation and OBB obstacle avoidance
├── radiance-color-studies.js   # Prism color palette and CSS theme tokens
├── radiance-minimal.js         # Horizontal strip scrollbar sync and media sizing
├── environment-gallery.js      # Lightbox controller, preview video observer, keynote & 3D viewers
├── *.css                       # Base, Aperture layout, and gallery styles
├── radiance/                   # Self-hosted WebP stills, MP4 loops, Draco .glb models, and HDRIs
└── assets/                     # Resume PDF
```

---

## Running Locally

Serve the directory over HTTP (required for ES modules, `.glb` models, and `.hdr` maps):

```bash
python -m http.server 4173 --bind 127.0.0.1
```

Then open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). Append `?shader-rev=1` (any positive integer) to force a fresh GLSL compile when iterating on shaders.

Deployed directly from `main` via GitHub Pages. Vendored 3D viewer by [`@google/model-viewer`](https://modelviewer.dev/); *Studio Wizja 02* HDRI by [Poly Haven](https://polyhaven.com/a/studio_wizja_02) (CC0).
