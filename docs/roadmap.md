# Milestones

| # | Milestone | Depends on | Done when |
|---|-----------|-----------|-----------|
| M0 | Foundation + single-player greybox | none | Built. Real-device testing still pending |
| M1 | Dependencies, lockfile, lint, CI, git. In progress: needs lockfile and first CI run | package access | Clean install and `check` pass in CI; Three.js decision recorded |
| M2 | Multiplayer spike: 2 clients, authoritative movement. Built on branch m2-multiplayer; not yet merged or CI-verified | M1 | Two browsers see each other; server rejects bad input; reconnect tested |
| M3 | Auth, profile, persistence (completes Phase 1). Built on branch m3-accounts with guest accounts + SQLite; not merged; lint/CI not run; real auth provider and Postgres still open | M2, auth + DB choice | Only authenticated players join; profile survives restart; migrations tested |
| M4a | Single-player life-sim slice: needs, XP + debt, coin ledger, bag, shop, timed activities, local save (ADR 0007). Built; local only | M0 | Pure rules tested; save round-trips; headless browser run passes |
| M4 | Server-side needs, XP, virtual ledger, inventory (reuse M4a rules) | M3, M4a, balance rules | Server-side rule, idempotency and abuse tests pass |
| M5 | Vehicles, jobs, inbox, leaderboards (completes Phase 2) | M4, wealth metric | Persistence, block/report and anti-cheat tests pass |
| M6 | World, interiors, music, social systems (Phase 3) | campus references, music + rights | Mobile performance targets met |
| M7 | Marketplace and payments (Phase 4) | M3, legal review, provider choice, policies | Sandbox booking passes, including bad/duplicate webhooks and last-bed race |
| M8 | Scale and release (Phase 5) | all above | Load, security and recovery gates approved |

Phase 0 is not complete: multiplayer connectivity prototype (M2), campus references, device targets,
asset and audio format checks, and payment/compliance questions are still open.

## Open decisions
- XP debt: proposed default is to store debt separately, level never below 1.
- Wealth leaderboard: proposed default is liquid virtual cash.
- Authentication provider, database host, target devices, first playable zone.
- Campus references with permission; music files with usage rights.
- Before M7: gateway, fee bearer, rates, refund and verification policies, Nigerian legal/accounting review.
  Selling virtual currency (in the product vision, not placed in a roadmap phase) needs the same review.
