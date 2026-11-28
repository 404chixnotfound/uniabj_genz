# ADR 0002: Pure, shared simulation and data-driven world

Status: accepted. Date: 2026-11-27.

**Decision.** Movement, camera and interaction rules live in `packages/game-core` with no DOM or renderer code.
Movement uses a fixed 60 Hz step and clamps its input. World content is JSON validated by `parseWorld`.

**Consequences.** A game server can run the same movement code. This is **not** server authority yet:
the prototype runs entirely in the browser and nothing in it is trusted.
Packages are imported by relative path until a dependency install and workspace linking are possible.
