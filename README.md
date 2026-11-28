# GEN Z (Phase 0 prototype)

Single-player, third-person browser greybox. **The map is a fictional development fixture, not a campus map.**

## Run
Quickest: open `dist/index.html` in a browser (after a build; a built copy is shipped alongside).

Development (Node 22+):

    npm install
    npm run dev        # http://localhost:5173, rebuilds on reload
    npm run check      # typecheck, tests, build

`PORT` optionally overrides the dev server port. No other environment variables or secrets.
The server listens on localhost only.

## Controls
WASD move, Shift run, Space jump, E use, drag to look. Keys, sensitivity and graphics are in Settings.
Touch devices get a movement stick and Run/Use/Jump buttons.

## Layout
    apps/web              browser client; content/world.dev.json holds the map
    packages/shared       world schema and validation
    packages/game-core    movement, camera, interaction (no DOM)
    docs/                 architecture decisions and roadmap

`apps/game-server` and `apps/api` are added when their milestones start.

## Known limitations
- No multiplayer, accounts, persistence of game state, economy, audio, vehicles or payments.
- Temporary box renderer (ADR 0001). No physics engine, art assets, LOD, culling or instancing.
- Collision uses axis-aligned boxes only.
- Not tested on real phones, Safari or Firefox. No performance targets set.
- FPS readout is local only; nothing is sent anywhere.
- No lockfile and no lint step yet.
