# ADR 0006: Accounts and persistence (M3)

Status: accepted for the prototype; the provider and database host are still open decisions.

## Decision
- **Guest accounts.** `POST /api/guest` creates an account and returns a signed session. The browser keeps it in
  `localStorage` (`genz.account.v1`). The WebSocket `hello` must carry a valid session; otherwise `unauthorized`.
- **Sessions** are `v1.<account uuid>.<expiry>.<HMAC-SHA256>`, 30-day TTL, verified in constant time. No account data
  is inside the token beyond the id. A suspended or deleted account is rejected even with a valid token.
- **Secret.** `GENZ_SESSION_SECRET` (32+ chars). Production refuses to start without it. Dev generates one and keeps
  it in the `meta` table. Rotating the secret invalidates all sessions (clients then get a new guest account).
- **Storage.** SQLite via `node:sqlite`, behind a `Store` interface. STRICT tables, CHECK constraints, foreign keys
  with cascade, parameterised queries only. Tables: `accounts`, `profiles`, `player_state` (per account + world), `meta`.
- **Migrations.** Append-only list in `migrations.ts`, each in a transaction, recorded in `schema_migrations`.
  A database newer than the code is refused. Never edit a shipped migration; add a new one.
- **Persistence.** Name and last position (`x,y,z,facing`) saved on leave, on removal, every 30 s, and on shutdown.
  On join the saved position is used only if still free in the current world (`isPositionFree`); else the spawn slot.
- **One connection per account.** A new connection replaces the old one (`replaced`). Moving rooms saves first.
- **Abuse limits.** Per-IP guest creation limiter (burst 5, 5/min), account cap (10 000), guest retention purge
  (default 180 days, at startup). Logs never contain sessions or account ids.

## Why
Cheapest path to "only authenticated players join, profile survives restart" without choosing a provider blind.
The `Store` interface and the session check are the seams where a real provider (Supabase or other) and PostgreSQL
plug in later without touching room or movement code.

## Not done / known gaps
- No email, phone or social login, no account recovery, no linking a guest to a real identity. Guest = browser storage.
- localStorage token can be stolen by XSS. No CSP, no TLS in the repo yet. Cookie-based sessions to be reconsidered.
- Per-IP limit trusts the socket address: behind a proxy it needs a trusted `X-Forwarded-For` policy.
- SQLite is single-process, single-host. No PostgreSQL adapter, no backups, no multi-instance rooms.
- `node:sqlite` is experimental in Node 22.
- Only name and position persist. Inventory, XP and ledger arrive with M4 and need their own migrations and tests.
- Data protection (NDPR) review of what is stored and for how long is not done.
- Not exercised: Safari/Firefox, real phones, real networks, load.
