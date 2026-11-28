# ADR 0001: Temporary WebGL2 box renderer

Status: accepted for the Phase 0 prototype; to be superseded by ADR 0004. Date: 2026-11-27.

**Context.** The brief suggests Three.js, Vite and Rapier. Package installs were unavailable in the build environment.

**Decision.** Raw WebGL2, bundled with esbuild, no runtime dependencies. Custom box collision for the character only.

**Consequences.** Boxes only: no model loading, textures, LOD, culling or instancing. One draw call per box.
Replace with Three.js before any art-asset work; `renderer.ts`, `scene.ts` and `math.ts` are the swap area.
Evaluate Rapier before vehicles. React and Vite are deferred until there is UI that needs them.
