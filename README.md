# GEN Z (Phase 0 prototype)

Third-person browser greybox with a small authoritative multiplayer room. **The map is a fictional development fixture, not a campus map.**

## Run
Single-player: open `dist/index.html` in a browser (after a build). No server needed.

Multiplayer (Node 22.13+):

    npm install
    npm run play       # builds, then serves the game and WebSocket at http://localhost:8080

Open that address in two browser windows. Use `PORT`, `HOST`, `MAX_PLAYERS_PER_ROOM`, `ALLOWED_ORIGINS`
(see `.env.example`). `HOST` defaults to this computer only. The server has no login or TLS: do not expose it publicly.
If a page is served without a game server behind it, it falls back to single-player after a few seconds.

Development (Node 22.13+):

    npm install        # first time, or after dependencies change: updates package-lock.json, commit it
    npm run dev        # http://localhost:5173, rebuilds on reload
    npm run check      # lint, typecheck, boundaries, tests, build

After the lockfile is committed, use `npm ci` for clean installs.

## Git and CI
Work on a branch and open a pull request into `main`. CI (`.github/workflows/ci.yml`) runs on pull
requests and on pushes to `main`. It fails until `package-lock.json` is committed.

`PORT` optionally overrides the dev server port. No other environment variables or secrets.
The server listens on localhost only.

## Controls
WASD move, Shift run, Space jump, E use, drag to look. Keys, sensitivity and graphics are in Settings.
Touch devices get a movement stick and Run/Use/Jump buttons.

## Layout
    apps/web              browser client; content/world.dev.json holds the map
    apps/game-server      authoritative room server (HTTP + WebSocket)
    packages/shared       world schema, network protocol and validation
    packages/game-core    movement, camera, interaction, prediction, interpolation (no DOM)
    docs/                 architecture decisions and roadmap

`apps/api` is added when its milestone starts.

## Known limitations
- Multiplayer is a spike: guest sessions only, no accounts, no persistence across server restarts, no player collision,
  everyone in a room sees everyone. See ADR 0005. No economy, audio, vehicles or payments.
- Temporary box renderer (ADR 0001). No physics engine, art assets, LOD, culling or instancing.
- Collision uses axis-aligned boxes only.
- Multiplayer verified with two headless Chromium pages on one machine only. Not tested over real networks, on
  real phones, Safari or Firefox. No latency, packet-loss or load testing. No performance targets set.
- FPS readout is local only; nothing is sent anywhere.
- No lockfile yet. Lint and CI are configured but have never run.
