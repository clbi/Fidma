# 0002: Own canvas engine behind a renderer interface, Canvas 2D first

Status: accepted (2026-12-15)

## Context
A design tool needs an infinite canvas with thousands of vector nodes,
precise hit testing, text layout and export. DOM or SVG rendering does not
scale to that. WebGL (or WebGPU) is fastest but costs much more to build,
especially for text, gradients, blur and clipping.

## Decision
- Fidma has its own canvas engine in `web/src/canvas/`.
- The editor talks to a `Renderer` interface and a scene API, never to a
  drawing context directly.
- The first renderer uses Canvas 2D (`OffscreenCanvas` where possible). It
  covers fills, strokes, gradients, images, text, shadows, blur and clipping
  with browser support.
- Spatial index with `rbush` for hit testing and culling.
- Performance budget: 60 fps pan and zoom at 5 000 nodes. If benchmarks in
  C-03 miss it, a WebGL renderer is planned behind the same interface.

## Consequences
- The engine can be built and tested in parallel with the editor UI.
- Export (PNG, PDF) reuses the same renderer on an offscreen canvas.
- Very large files will need the WebGL renderer later.
