/**
 * Save format for the life simulation, version 1.
 * A local save is NOT trusted by a server: this only protects the player from corrupt data.
 * Parsing is strict. Anything that does not add up returns null, and the caller starts a new game.
 * Items and activities that no longer exist in config are dropped, so content can change between versions.
 */
import type { LifeConfig } from '../../shared/src/life-config.ts';
import { NEEDS, type NeedLevels } from '../../shared/src/life-config.ts';
import type { LifeState } from './life.ts';
import { verifyLedger, type Ledger, type LedgerEntry } from './ledger.ts';
import { slotsUsed } from './inventory.ts';
import { LOG_LIMIT, type XpLogEntry, type XpState } from './xp.ts';

export const SAVE_VERSION = 1;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

const COUNTER_KEY = /^(buy|act:[a-z][a-z0-9-]{0,31})$/;
const HISTORY_KEY = /^(act|item):[a-z][a-z0-9-]{0,31}$/;

/** Plain, JSON-safe data. The activity in progress is not saved: it simply did not happen. */
export function serializeLife(s: LifeState): unknown {
  return {
    v: SAVE_VERSION,
    t: s.t,
    needs: s.needs,
    xp: s.xp,
    ledger: s.ledger,
    inventory: s.inventory,
    cooldowns: s.cooldowns,
    counters: s.counters,
  };
}

function parseXp(raw: unknown, t: number, config: LifeConfig): XpState | null {
  if (!isObj(raw)) return null;
  const { xp, debt, nextSeq } = raw;
  if (!isInt(xp, 0, 1_000_000_000) || !isInt(debt, 0, config.xp.maxDebt) || !isInt(nextSeq, 1, 1_000_000_000)) return null;
  if (xp > 0 && debt > 0) return null;
  if (!Array.isArray(raw.log) || raw.log.length > LOG_LIMIT || nextSeq < 1 + raw.log.length) return null;

  const log: XpLogEntry[] = [];
  let seq = nextSeq - raw.log.length;
  for (const e of raw.log as unknown[]) {
    if (!isObj(e) || e.seq !== seq++) return null;
    if (!isNum(e.t, 0, t) || !isInt(e.delta, -1_000_000, 1_000_000) || e.delta === 0 || !isText(e.reason, 120)) return null;
    if (!isInt(e.xp, 0, 1_000_000_000) || !isInt(e.debt, 0, config.xp.maxDebt)) return null;
    log.push({ seq: e.seq, t: e.t, delta: e.delta, reason: e.reason, xp: e.xp, debt: e.debt });
  }

  if (!isObj(raw.history)) return null;
  const history: Record<string, number[]> = {};
  const keys = Object.keys(raw.history);
  if (keys.length > 100) return null;
  for (const key of keys) {
    const times = raw.history[key];
    if (!HISTORY_KEY.test(key) || !Array.isArray(times) || times.length > 200) return null;
    if (!times.every((x) => isNum(x, 0, t))) return null;
    history[key] = times as number[];
  }

  const w = raw.window;
  if (!isObj(w) || !isInt(w.index, 0, 1_000_000) || !isInt(w.gained, 0, 100_000) || !isInt(w.lost, 0, 100_000)) return null;
  return { xp, debt, nextSeq, log, history, window: { index: w.index, gained: w.gained, lost: w.lost } };
}

function parseLedger(raw: unknown, t: number, config: LifeConfig): Ledger | null {
  if (!isObj(raw) || !Array.isArray(raw.entries) || raw.entries.length > config.ledger.maxEntries) return null;
  const entries: LedgerEntry[] = [];
  for (const e of raw.entries as unknown[]) {
    if (!isObj(e)) return null;
    if (typeof e.seq !== 'number' || typeof e.t !== 'number' || typeof e.amount !== 'number' || typeof e.balance !== 'number') return null;
    if (typeof e.reason !== 'string' || typeof e.key !== 'string' || e.t > t) return null;
    entries.push({ seq: e.seq, t: e.t, amount: e.amount, reason: e.reason, key: e.key, balance: e.balance });
  }
  if (typeof raw.opening !== 'number' || typeof raw.nextSeq !== 'number') return null;
  const ledger: Ledger = { opening: raw.opening, nextSeq: raw.nextSeq, entries };
  return verifyLedger(ledger) ? ledger : null;
}

/** Rebuild a state from saved data, or null when the data is damaged or from a newer version. */
export function parseLifeSave(raw: unknown, config: LifeConfig): LifeState | null {
  if (!isObj(raw) || raw.v !== SAVE_VERSION) return null;
  if (!isInt(raw.t, 0, 1_000_000_000)) return null;
  const t = raw.t;

  if (!isObj(raw.needs)) return null;
  const needs = {} as NeedLevels;
  for (const n of NEEDS) {
    const v = raw.needs[n];
    if (!isNum(v, 0, 100)) return null;
    needs[n] = v;
  }

  const xp = parseXp(raw.xp, t, config);
  const ledger = parseLedger(raw.ledger, t, config);
  if (!xp || !ledger) return null;

  if (!isObj(raw.inventory)) return null;
  const inventory: Record<string, number> = {};
  for (const item of config.items) {
    if (!Object.hasOwn(raw.inventory, item.id)) continue;
    const qty = raw.inventory[item.id];
    if (!isInt(qty, 1, 9999)) return null;
    inventory[item.id] = qty;
  }
  if (slotsUsed(inventory, config.items) > config.inventory.slots) return null;

  if (!isObj(raw.cooldowns) || !isObj(raw.counters)) return null;
  const cooldowns: Record<string, number> = {};
  for (const a of config.activities) {
    if (!Object.hasOwn(raw.cooldowns, a.id)) continue;
    const ready = raw.cooldowns[a.id];
    if (!isNum(ready, 0, 2_000_000_000)) return null;
    cooldowns[a.id] = Math.min(ready, t + a.cooldownSec); // A tampered save cannot lock an activity for longer than its cooldown.
  }
  const counters: Record<string, number> = {};
  for (const key of Object.keys(raw.counters)) {
    const v = raw.counters[key];
    if (!COUNTER_KEY.test(key) || !isInt(v, 0, 1_000_000_000)) return null;
    counters[key] = v;
  }

  return { t, acc: 0, needs, xp, ledger, inventory, cooldowns, counters, doing: null };
}
