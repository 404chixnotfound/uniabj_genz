# ADR 0005: Authoritative multiplayer over plain WebSockets

Status: accepted for the M2 spike. Date: 2026-11-29.

**Context.** The brief suggests Colyseus or an equivalent authoritative WebSocket design. Package installs were
unavailable, but `ws` was present. The protocol and room logic are the valuable part and are independent of the library.

**Decision.** Node + `ws`, JSON messages validated by `packages/shared/src/protocol.ts` on both ends.
Room logic (`apps/game-server/src/room.ts`) has no sockets or timers, so it is unit-testable and portable
to Colyseus or another transport later.

**How authority works**
- Client sends numbered inputs (move axes, run, jump, camera yaw), never positions.
- The server simulates each player with the same `game-core` movement code at real time: a per-player time budget
  (capped at 0.1 s) means sending inputs faster than 60/s, or saving them up, does not make anyone faster.
- The server broadcasts snapshots at 20 Hz including `ack` (last applied input). The client predicts locally,
  replays unacknowledged inputs on top of the server state, and corrects only when off by more than 5 cm.
  Other players are rendered 100 ms in the past, interpolated.
- Limits: 4 KB messages, 20 inputs per message, 30 queued inputs, token bucket of 60 messages (+40/s), 10 violations
  then disconnect, 5 s to say hello, per-room and total connection caps, binary frames refused, WebSocket Origin checked.
- Sessions: an unguessable token (128 bits) lets a dropped player resume for 30 s (position kept, hidden and idle meanwhile).
  A newer connection with the same token replaces the old one. Tokens are stored in `sessionStorage` and never logged.
  **These are anonymous guest sessions, not accounts.** Real authentication is M3.

**Known gaps (deliberate for the spike)**
- No interest management: everyone in a room gets everyone. Fine for 16 players, not for 100.
- Players do not collide with each other. Hard snap on correction (no smoothing).
- Strikes reset on reconnect; no bans. Limits are per connection, not per IP.
- No TLS, no CSP, no authentication. Do not expose the server publicly.
- `ws` typings are a hand-written shim (`apps/game-server/src/ws.d.ts`). Replace with `@types/ws` once installable.
- Load, latency and packet-loss behaviour are unmeasured. Tick rate and room size are untested choices, not results.
