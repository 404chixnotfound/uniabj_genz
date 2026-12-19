/**
 * Single-player life simulation: needs, XP, cash ledger, inventory, shops and timed activities.
 * Pure and deterministic: no DOM, no clock, no randomness. Time is simulation seconds passed in by the caller.
 * Every function takes a state and returns a new one, so a server can run the same rules later and stay authoritative.
 * Callers must check WHERE the player is before calling `startActivity` or `buyItem`; this layer knows nothing of space.
 */
import { NEEDS, type ActivityDef, type LifeConfig, type Need } from '../../shared/src/life-config.ts';
import { appendEntry, balanceOf, emptyLedger, type Ledger } from './ledger.ts';
import { addItem, countOf, emptyInventory, removeItem, type Inventory } from './inventory.ts';
import { applyNeeds, decayNeeds, firstUnmet, lowestNeed, needLabel, type Needs } from './needs.ts';
import { awardAction, levelOf, levelProgress, newXp, wellbeingChange, type XpState } from './xp.ts';

export interface Doing {
  readonly activity: string;
  /** Simulation second at which the activity completes. */
  readonly endsAt: number;
}

export interface LifeState {
  /** Whole simulation seconds played. Only advances while the game is running. */
  readonly t: number;
  /** Fraction of a second not yet simulated. */
  readonly acc: number;
  readonly needs: Needs;
  readonly xp: XpState;
  readonly ledger: Ledger;
  readonly inventory: Inventory;
  /** Activity id -> simulation second when it can be done again. */
  readonly cooldowns: Readonly<Record<string, number>>;
  /** Counters that make ledger keys unique: "act:<id>" completions and "buy" purchases. */
  readonly counters: Readonly<Record<string, number>>;
  readonly doing: Doing | null;
}

export type LifeEvent =
  | { kind: 'xp'; delta: number; reason: string }
  | { kind: 'cash'; delta: number; reason: string }
  | { kind: 'item'; delta: number; name: string }
  | { kind: 'info'; text: string }
  | { kind: 'warn'; text: string };

export type ActionFailure =
  | 'busy' | 'unknown' | 'cooldown' | 'needs_low' | 'no_room' | 'insufficient'
  | 'not_usable' | 'no_effect' | 'missing' | 'invalid' | 'duplicate' | 'limit';

export type ActionResult =
  | { ok: true; state: LifeState; events: LifeEvent[] }
  | { ok: false; code: ActionFailure; message: string };

/** Longest stretch one `advance` call will simulate. Larger gaps (a sleeping tab) are cut, not caught up. */
export const MAX_ADVANCE_SEC = 120;

const fail = (code: ActionFailure, message: string): ActionResult => ({ ok: false, code, message });
const activityOf = (config: LifeConfig, id: string) => config.activities.find((a) => a.id === id);
const counter = (s: LifeState, key: string) => (Object.hasOwn(s.counters, key) ? s.counters[key]! : 0);

/** Fresh character. The starting coins are a ledger entry like any other, so the balance is always explainable. */
export function newLife(config: LifeConfig): LifeState {
  let ledger = emptyLedger();
  if (config.startingCoins > 0) {
    const grant = appendEntry(ledger, { amount: config.startingCoins, reason: 'Starting coins (dev)', key: 'start', t: 0 }, config.ledger.maxEntries);
    if (grant.ok) ledger = grant.ledger;
  }
  return { t: 0, acc: 0, needs: { ...config.needs.start }, xp: newXp(), ledger, inventory: emptyInventory(), cooldowns: {}, counters: {}, doing: null };
}

export interface LifeSummary {
  level: number;
  /** XP inside the current level, and XP needed to finish it (null at the top level). */
  into: number;
  needed: number | null;
  xp: number;
  debt: number;
  coins: number;
}
export function summarize(s: LifeState, config: LifeConfig): LifeSummary {
  const p = levelProgress(s.xp.xp, config.xp.levels);
  return { level: p.level, into: p.into, needed: p.needed, xp: s.xp.xp, debt: s.xp.debt, coins: balanceOf(s.ledger) };
}

/** Turn an XP change into player-facing events, including level changes. */
function xpEvents(before: XpState, after: XpState, applied: number, config: LifeConfig, events: LifeEvent[]): void {
  if (applied === 0) return;
  events.push({ kind: 'xp', delta: applied, reason: after.log[after.log.length - 1]!.reason });
  const was = levelOf(before.xp, config.xp.levels);
  const now = levelOf(after.xp, config.xp.levels);
  if (now > was) events.push({ kind: 'info', text: `Level up! You are now level ${now}.` });
  else if (now < was) events.push({ kind: 'warn', text: `Level dropped to ${now}. Look after your needs to climb back.` });
}

function completeActivity(s: LifeState, def: ActivityDef, config: LifeConfig, events: LifeEvent[]): LifeState {
  const runs = counter(s, `act:${def.id}`) + 1;
  let ledger = s.ledger;
  if (def.pay > 0) {
    const paid = appendEntry(ledger, { amount: def.pay, reason: def.reason, key: `act:${def.id}:${runs}`, t: s.t }, config.ledger.maxEntries);
    if (!paid.ok) {
      // Nothing is applied when the payment cannot be recorded: all or nothing.
      events.push({ kind: 'warn', text: `${def.label} could not be finished (${paid.code}).` });
      return { ...s, doing: null };
    }
    ledger = paid.ledger;
  }
  events.push({ kind: 'info', text: `${def.reason}.` });
  if (def.pay > 0) events.push({ kind: 'cash', delta: def.pay, reason: def.reason });
  const award = awardAction(s.xp, `act:${def.id}`, def.xp, def.reason, s.t, config);
  xpEvents(s.xp, award.state, award.applied, config, events);
  return {
    ...s,
    needs: applyNeeds(s.needs, def.needs),
    xp: award.state,
    ledger,
    cooldowns: { ...s.cooldowns, [def.id]: s.t + def.cooldownSec },
    counters: { ...s.counters, [`act:${def.id}`]: runs },
    doing: null,
  };
}

/** Simulate exactly one second. */
function step(prev: LifeState, config: LifeConfig, events: LifeEvent[]): LifeState {
  let s: LifeState = { ...prev, t: prev.t + 1 };
  const before = s.needs;
  s = { ...s, needs: decayNeeds(before, config, 1) };

  const { criticalAtOrBelow, goodAtOrAbove, intervalSec } = config.xp.wellbeing;
  for (const n of NEEDS) {
    if (before[n] > criticalAtOrBelow && s.needs[n] <= criticalAtOrBelow) {
      events.push({ kind: 'warn', text: `${needLabel(n)} is critically low.` });
    }
  }

  if (s.t % intervalSec === 0) {
    if (NEEDS.every((n) => s.needs[n] >= goodAtOrAbove)) {
      const r = wellbeingChange(s.xp, 'gain', 'All needs well looked after', s.t, config);
      xpEvents(s.xp, r.state, r.applied, config, events);
      s = { ...s, xp: r.state };
    } else if (NEEDS.some((n) => s.needs[n] <= criticalAtOrBelow)) {
      const worst = lowestNeed(s.needs);
      const r = wellbeingChange(s.xp, 'loss', `Neglected ${worst}`, s.t, config);
      xpEvents(s.xp, r.state, r.applied, config, events);
      s = { ...s, xp: r.state };
    }
  }

  if (s.doing && s.t >= s.doing.endsAt) {
    const def = activityOf(config, s.doing.activity);
    s = def ? completeActivity(s, def, config, events) : { ...s, doing: null };
  }
  return s;
}

/** Move simulation time forward by `seconds` (any real number; capped at MAX_ADVANCE_SEC). */
export function advance(state: LifeState, seconds: number, config: LifeConfig): { state: LifeState; events: LifeEvent[] } {
  const events: LifeEvent[] = [];
  if (!Number.isFinite(seconds) || seconds <= 0) return { state, events };
  let s: LifeState = { ...state, acc: state.acc + Math.min(seconds, MAX_ADVANCE_SEC) };
  while (s.acc >= 1) {
    s = { ...s, acc: s.acc - 1 };
    s = step(s, config, events);
  }
  return { state: s, events };
}

export function startActivity(state: LifeState, config: LifeConfig, activityId: string): ActionResult {
  const def = activityOf(config, activityId);
  if (!def) return fail('unknown', 'Unknown activity.');
  if (state.doing) return fail('busy', 'Finish or cancel what you are doing first.');
  const ready = Object.hasOwn(state.cooldowns, def.id) ? state.cooldowns[def.id]! : 0;
  if (ready > state.t) return fail('cooldown', `${def.label}: wait ${Math.ceil(ready - state.t)} s.`);
  const low = firstUnmet(state.needs, def.minNeeds);
  if (low) return fail('needs_low', `${def.label}: ${needLabel(low)} is too low (needs ${def.minNeeds[low]}).`);
  return {
    ok: true,
    state: { ...state, doing: { activity: def.id, endsAt: state.t + def.durationSec } },
    events: [{ kind: 'info', text: `${def.label}… (${def.durationSec} s, move to cancel)` }],
  };
}

/** Stop the current activity. Nothing is applied and no cooldown starts. */
export function cancelActivity(state: LifeState): ActionResult {
  if (!state.doing) return fail('invalid', 'Nothing to cancel.');
  return { ok: true, state: { ...state, doing: null }, events: [{ kind: 'info', text: 'Cancelled.' }] };
}

const REQUEST_ID = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Buy from a shop. The price comes from config only. The debit and the items change together or not at all.
 * `requestId` makes the call idempotent: replaying the same id never charges twice.
 */
export function buyItem(
  state: LifeState, config: LifeConfig, shopId: string, itemId: string, qty: number, requestId?: string,
): ActionResult {
  if (state.doing) return fail('busy', 'Finish or cancel what you are doing first.');
  const shop = config.shops.find((s) => s.id === shopId);
  const stock = shop?.stock.find((s) => s.item === itemId);
  const item = config.items.find((i) => i.id === itemId);
  if (!shop || !stock || !item) return fail('unknown', 'That is not sold here.');
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return fail('invalid', 'Quantity must be 1 to 99.');
  if (requestId !== undefined && !REQUEST_ID.test(requestId)) return fail('invalid', 'Bad request id.');

  const inventory = addItem(state.inventory, config.items, config.inventory.slots, itemId, qty);
  if (!inventory) return fail('no_room', 'Your bag is full.');
  const key = requestId === undefined ? `buy:${counter(state, 'buy') + 1}` : `buy:${requestId}`;
  const paid = appendEntry(
    state.ledger,
    { amount: -(stock.price * qty), reason: `Bought ${qty} ${item.name}`, key, t: state.t },
    config.ledger.maxEntries,
  );
  if (!paid.ok) {
    if (paid.code === 'insufficient') return fail('insufficient', `Not enough ${config.currency.name}.`);
    if (paid.code === 'duplicate') return fail('duplicate', 'That purchase was already processed.');
    return fail(paid.code, 'That purchase could not be recorded.');
  }
  return {
    ok: true,
    state: { ...state, ledger: paid.ledger, inventory, counters: { ...state.counters, buy: counter(state, 'buy') + 1 } },
    events: [
      { kind: 'cash', delta: -(stock.price * qty), reason: paid.entry.reason },
      { kind: 'item', delta: qty, name: item.name },
    ],
  };
}

/** Use one item from the bag. Rejected when it would do nothing, so it is not wasted. */
export function useItem(state: LifeState, config: LifeConfig, itemId: string): ActionResult {
  if (state.doing) return fail('busy', 'Finish or cancel what you are doing first.');
  const item = config.items.find((i) => i.id === itemId);
  if (!item) return fail('unknown', 'Unknown item.');
  if (countOf(state.inventory, itemId) < 1) return fail('missing', `You have no ${item.name}.`);
  if (!item.use) return fail('not_usable', `${item.name} cannot be used yet.`);
  const targets = (Object.entries(item.use.needs) as [Need, number][]).filter(([, d]) => d > 0);
  const onlyHelps = Object.values(item.use.needs).every((d) => d >= 0);
  if (onlyHelps && targets.every(([n]) => state.needs[n] >= 100)) return fail('no_effect', 'You do not need that right now.');

  const inventory = removeItem(state.inventory, itemId, 1)!;
  const events: LifeEvent[] = [{ kind: 'item', delta: -1, name: item.name }];
  const award = awardAction(state.xp, `item:${item.id}`, item.use.xp, `Used ${item.name}`, state.t, config);
  xpEvents(state.xp, award.state, award.applied, config, events);
  return { ok: true, state: { ...state, needs: applyNeeds(state.needs, item.use.needs), inventory, xp: award.state }, events };
}

/** One readable line for the activity feed. */
export function describeEvent(e: LifeEvent, currency = 'coins'): string {
  const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);
  switch (e.kind) {
    case 'xp': return `${sign(e.delta)} XP · ${e.reason}`;
    case 'cash': return `${sign(e.delta)} ${currency.toLowerCase()} · ${e.reason}`;
    case 'item': return `${e.delta > 0 ? 'Got' : 'Used'} ${Math.abs(e.delta)} ${e.name}`;
    default: return e.text;
  }
}
