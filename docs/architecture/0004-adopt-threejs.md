# ADR 0004: Adopt Three.js for rendering

Status: accepted as direction; not installed. Date: 2026-11-28. Supersedes ADR 0001 once the migration lands.

**Context.** The box renderer cannot load models or textures, and building that ourselves is not worthwhile.

**Decision.** Use plain Three.js. No React Three Fiber yet: there is no React in the client.

**Version.** The newest release found on 2026-11-28 was 0.187.0, dated 2026-10-30
(https://releasealert.dev/npm/_/three, a third-party tracker). At install time confirm it on npm, choose a
matching `@types/three` (its version was not verified), and pin both exactly.

**When.** Before any art asset work (M6). It is not needed for the M2 multiplayer spike.

**Acceptance.** Same movement and camera tests pass; `game-core` is unchanged; build size and frame time on
agreed test devices are recorded before and after. Only `renderer.ts`, `scene.ts`, `math.ts` and their
call sites in `main.ts` should need to change.

**Alternatives.** Babylon.js: not evaluated. Keeping raw WebGL: rejected for the reason above.
