# GEN Z (Phase 0 prototype)

Third-person browser greybox with a small authoritative multiplayer room and a single-player life-sim slice (needs, XP, coins, bag, shop, jobs, save/load). **The map is a fictional development fixture, not a campus map.**

## Run
Single-player: open `dist/index.html` in a browser (after a build). No server needed.

Multiplayer (Node 22.13+):

    npm install
    npm run play       # builds, then serves the game and WebSocket at http://localhost:8080

Open that address in two browser windows. Settings are environment variables (see `.env.example`):
`PORT`, `HOST`, `MAX_PLAYERS_PER_ROOM`, `ALLOWED_ORIGINS`, `DATABASE_PATH`, `GENZ_SESSION_SECRET`,
`GUEST_RETENTION_DAYS`. `HOST` defaults to this computer only. There is no TLS: do not expose it publicly.
First visit creates a guest account (stored in this browser). Name and last position are saved in a SQLite file
(`data/genz.sqlite`, git-ignored; needs Node 22.13+, prints an experimental-SQLite warning). Clearing browser data
means a new guest. `NODE_ENV=production` refuses to start without `GENZ_SESSION_SECRET` (32+ chars).
If a page is served without a game server behind it, it falls back to single-player after a few seconds.

Development (Node 22.13+):

    npm install        # first time, or after dependencies change: updates package-lock.json, commit it
    npm run dev        # http://localhost:5173, rebuilds on reload
    npm run check      # lint, typecheck, boundaries, tests, build

After the lockfile is committed, use `npm ci` for clean installs.

## Git and CI
Work on a branch and open a pull request into `main`. CI (`.github/workflows/ci.yml`) runs on pull
requests and on pushes to `main`. It fails until `package-lock.json` is committed.

`PORT` optionally overrides the dev server port. `GENZ_SESSION_SECRET` is a real secret in production:
never commit it. Dev mode generates one and stores it in the local database.

## Controls
WASD move, Shift run, Space jump, E use, drag to look. Keys, sensitivity and graphics are in Settings.
Touch devices get a movement stick and Run/Use/Jump buttons.

## Life-sim slice (single-player, local)
Walk to the glowing cubes and press E: rest on the bench, wash at the standpipe, sleep in the bed (small room), sort crates for coins,
buy food and soap at the shop. **Bag** shows items, the coin ledger and why XP changed. The game saves in this browser
(`genz.save.v1`); Settings has "New game (erase save)". Balance lives in `apps/web/content/life.dev.json` and is placeholder data.
Works with or without the server, but the state is local and **not server-verified**. See ADR 0007.

## Layout
    apps/web              browser client; content/world.dev.json holds the map
    apps/game-server      authoritative room server (HTTP + WebSocket)
    packages/shared       world schema, network protocol and validation
    packages/game-core    movement, camera, interaction, prediction, interpolation, life-sim rules and save format (no DOM)
    docs/                 architecture decisions and roadmap

`apps/api` is added when its milestone starts.

## Known limitations
- Multiplayer is early: guest accounts only (no email, social login or recovery; lose browser data = lose the guest),
  position and name persist, nothing else does. No player collision, everyone in a room sees everyone. ADR 0005, 0006. Audio, vehicles and payments do not exist; the economy is local only (ADR 0007).
- Temporary box renderer (ADR 0001). No physics engine, art assets, LOD, culling or instancing.
- Collision uses axis-aligned boxes only.
- Multiplayer verified with two headless Chromium pages on one machine only. Not tested over real networks, on
  real phones, Safari or Firefox. No latency, packet-loss or load testing. No performance targets set.
- FPS readout is local only; nothing is sent anywhere.
- Life-sim balance is untuned placeholder data; saves are local and editable by the player (ADR 0007).
- No lockfile yet. CI has never run (lint, typecheck, boundaries, tests and build pass locally).
