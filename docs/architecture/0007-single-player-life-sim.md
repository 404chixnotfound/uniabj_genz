# ADR 0007: Single-player life simulation (needs, XP, cash ledger, inventory, activities, save/load)

Status: accepted for the vertical slice. Date: 2026-12-13. All balance numbers are **dev placeholders**.

## Decision
- **Rules are pure and live in `packages/game-core`** (`needs`, `xp`, `ledger`, `inventory`, `life`, `save`). No DOM, clock or
  randomness: time is simulation seconds passed in. State is immutable; every action returns a new state plus player-readable events.
  A server can run the same code later and become the authority without a rewrite.
- **Content is data.** `apps/web/content/life.dev.json` (needs rates, XP levels, items, shop stock, activities) is validated by
  `parseLifeConfig` in `packages/shared`. World interactables gain an optional `action` (`activity` or `shop` id); every id must resolve.
- **Needs:** hygiene, hunger, happiness, energy, health, 0 to 100. Four decay per minute at configured rates. Health drops while hunger,
  energy or hygiene is 0 and recovers while all four others are at or above `recoverAbove`. Game meters only, not health advice.
- **XP:** `xp` and `xpDebt` are stored separately; at most one is above zero. Losses drain XP first, then grow debt up to `maxDebt`
  (default 100, so recovery is always possible); gains pay debt first. Level comes from `xp` only and is never below 1.
  Sources: activities, item use, and a once-a-minute wellbeing rule (+1 when all needs >= 50, -1 for the worst need when any is <= 10,
  each capped at 30 per hour). Every change is logged with a reason and shown in the Bag ("Why did my XP change?").
- **Anti-farming:** repeating the same source inside 10 minutes pays 100%, 75%, 50%, 25%, then 0% (rounded); plus per-activity cooldowns,
  needs costs and minimum needs for work, and the hourly wellbeing cap.
- **Cash ledger:** append-only, whole coins, balance derived from entries, never negative. Every entry has an idempotency key
  (`act:<id>:<n>`, `buy:<n>` or a caller `requestId`); replaying a key is rejected. Prices and pay come from config only.
  Only the newest 200 entries are kept; older ones fold into an opening balance (their keys can no longer be checked for duplicates,
  which matters only to a future server and its database). Coins are virtual: no Naira, no cash-out.
- **Inventory:** slots (default 8), stack limits per item, all-or-nothing add/remove. Buying changes ledger and bag together or not at all.
- **Activities** are timed (2-20 s), apply needs, pay and XP together on completion, and are cancelled with no reward if the player moves
  or leaves the spot. The client checks position; the rules layer does not know about space (a server must check it too).
- **Save/load:** `genz.save.v1` in localStorage, separate from settings and the account. `parseLifeSave` is strict (ranges, ledger chain,
  sequence numbers, key uniqueness, inventory capacity); anything damaged returns null, the bytes are kept under `genz.save.v1.bad`,
  and a new game starts with a visible notice. Unknown items/activities are dropped so content can change. Saved on every cash/XP/item
  change, every 15 s, and on tab hide/leave. Needs do not decay while the game is closed. The unfinished activity and the player position
  are not saved (solo restarts at the spawn; online, the server restores position as before, ADR 0006).
- **Two tabs:** the older tab stops saving when another tab writes the slot (a 2 s startup grace avoids a reload locking itself).
- **Runs in both solo and online mode.** In online mode the life state is still local and **not server-verified**; the Bag says so.
  Multiplayer (M2/M3) is unchanged.

## Not done / known gaps
- A local save can be edited by the player. It is for play, not rankings. Server-side authority, API and database persistence are M4 proper.
- No money or XP leaderboard, no inbox, jobs beyond one placeholder job, vehicles, illegal activities, police, or audio.
- Balance is untuned and unplayed by real players. Item names and prices are placeholders, not real-world prices.
- Health at 0 has no consequence beyond the XP neglect rule (no hospital/faint yet).
- Position is not in the local save. Interactable markers are floating cubes; no interior art.
- Verified in headless Chromium only (desktop and a phone-sized viewport); no real phone, Safari or Firefox.
