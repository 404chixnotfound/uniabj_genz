/**
 * Life-simulation configuration: needs, XP, items, shops, activities.
 * Everything tunable lives in data (apps/web/content/life.dev.json) and is validated at load.
 * Values in the dev file are PLACEHOLDERS, not final balance and not real-world prices.
 */
import type { World } from './world.ts';

export const NEEDS = ['hygiene', 'hunger', 'happiness', 'energy', 'health'] as const;
export type Need = (typeof NEEDS)[number];
/** Needs that fall on their own over time. Health only changes through the rules in `needs.health`. */
export const DECAYING_NEEDS = ['hygiene', 'hunger', 'happiness', 'energy'] as const;
export type DecayingNeed = (typeof DECAYING_NEEDS)[number];

export type NeedDelta = Partial<Record<Need, number>>;
export type NeedLevels = Record<Need, number>;

export interface ItemUse {
  needs: NeedDelta;
  xp: number;
}
export interface ItemDef {
  id: string;
  name: string;
  stackMax: number;
  /** Absent means the item cannot be used (yet). */
  use?: ItemUse;
}
export interface ShopDef {
  id: string;
  name: string;
  stock: { item: string; price: number }[];
}
export interface ActivityDef {
  id: string;
  label: string;
  /** Past-tense text shown in the XP log and cash ledger, e.g. "Worked sorting crates". */
  reason: string;
  durationSec: number;
  cooldownSec: number;
  /** Applied when the activity completes. Negative values are costs (tiredness, hunger). */
  needs: NeedDelta;
  /** The activity cannot start while a listed need is below its value. */
  minNeeds: NeedDelta;
  pay: number;
  xp: number;
}

export interface LifeConfig {
  version: 1;
  /** Human-readable status of the numbers, shown in docs and never hidden from players. */
  status: string;
  currency: { name: string };
  startingCoins: number;
  needs: {
    start: NeedLevels;
    decayPerMinute: Record<DecayingNeed, number>;
    health: { lossPerMinute: number; recoverPerMinute: number; recoverAbove: number };
  };
  xp: {
    /** levels[i] is the total XP needed for level i + 1. levels[0] must be 0. */
    levels: number[];
    /** XP debt never grows past this, so a neglected character can always climb back out. */
    maxDebt: number;
    /** Repeating the same action inside the window pays less each time. */
    diminish: { windowSec: number; step: number; floor: number };
    wellbeing: {
      intervalSec: number;
      goodAtOrAbove: number;
      criticalAtOrBelow: number;
      reward: number;
      penalty: number;
      /** Most XP the wellbeing rule may add, and separately remove, in one hour of play. */
      hourlyCap: number;
    };
  };
  inventory: { slots: number };
  ledger: { maxEntries: number };
  items: ItemDef[];
  shops: ShopDef[];
  activities: ActivityDef[];
}

type Obj = Record<string, unknown>;

function fail(path: string, expected: string): never {
  throw new Error(`Invalid life config: ${path} must be ${expected}`);
}
function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'an object');
  return v as Obj;
}
function list(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(path, 'an array');
  return v;
}
function num(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(path, `a number from ${min} to ${max}`);
  return v;
}
function int(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(path, `a whole number from ${min} to ${max}`);
  return v;
}
function text(v: unknown, path: string, max = 80): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) fail(path, `a text of 1 to ${max} characters`);
  return v;
}
/** Ids are restricted so they are safe as object keys and in ledger keys. */
const ID = /^[a-z][a-z0-9-]{0,31}$/;
function id(v: unknown, path: string): string {
  if (typeof v !== 'string' || !ID.test(v)) fail(path, 'a lowercase id like "corner-shop"');
  return v;
}
function needDelta(v: unknown, path: string, min: number, max: number): NeedDelta {
  const o = obj(v, path);
  const out: NeedDelta = {};
  for (const key of Object.keys(o)) {
    if (!(NEEDS as readonly string[]).includes(key)) fail(`${path}.${key}`, `one of ${NEEDS.join(', ')}`);
    out[key as Need] = num(o[key], `${path}.${key}`, min, max);
  }
  return out;
}
function needLevels(v: unknown, path: string): NeedLevels {
  const o = obj(v, path);
  const out = {} as NeedLevels;
  for (const n of NEEDS) out[n] = num(o[n], `${path}.${n}`, 0, 100);
  return out;
}
function unique(ids: string[], path: string): void {
  if (new Set(ids).size !== ids.length) fail(path, 'free of duplicate ids');
}

export function parseLifeConfig(input: unknown, world: World): LifeConfig {
  const c = obj(input, 'root');
  if (c.version !== 1) fail('version', '1');

  const needs = obj(c.needs, 'needs');
  const decay = obj(needs.decayPerMinute, 'needs.decayPerMinute');
  const health = obj(needs.health, 'needs.health');
  const decayPerMinute = {} as Record<DecayingNeed, number>;
  for (const n of DECAYING_NEEDS) decayPerMinute[n] = num(decay[n], `needs.decayPerMinute.${n}`, 0, 60);

  const xp = obj(c.xp, 'xp');
  const levels = list(xp.levels, 'xp.levels').map((v, i) => int(v, `xp.levels[${i}]`, 0, 1_000_000));
  if (levels.length < 2 || levels[0] !== 0) fail('xp.levels', 'a list starting at 0 with at least 2 levels');
  for (let i = 1; i < levels.length; i++) {
    if (levels[i]! <= levels[i - 1]!) fail(`xp.levels[${i}]`, 'greater than the level before it');
  }
  const diminish = obj(xp.diminish, 'xp.diminish');
  const wellbeing = obj(xp.wellbeing, 'xp.wellbeing');
  const good = num(wellbeing.goodAtOrAbove, 'xp.wellbeing.goodAtOrAbove', 1, 100);
  const critical = num(wellbeing.criticalAtOrBelow, 'xp.wellbeing.criticalAtOrBelow', 0, 99);
  if (critical >= good) fail('xp.wellbeing.criticalAtOrBelow', 'lower than goodAtOrAbove');

  const items = list(c.items, 'items').map((raw, i): ItemDef => {
    const p = `items[${i}]`;
    const o = obj(raw, p);
    const item: ItemDef = { id: id(o.id, `${p}.id`), name: text(o.name, `${p}.name`), stackMax: int(o.stackMax, `${p}.stackMax`, 1, 99) };
    if (o.use !== undefined) {
      const use = obj(o.use, `${p}.use`);
      item.use = { needs: needDelta(use.needs, `${p}.use.needs`, -100, 100), xp: int(use.xp, `${p}.use.xp`, 0, 1000) };
    }
    return item;
  });
  unique(items.map((i) => i.id), 'items');
  const itemIds = new Set(items.map((i) => i.id));

  const shops = list(c.shops, 'shops').map((raw, i): ShopDef => {
    const p = `shops[${i}]`;
    const o = obj(raw, p);
    const stock = list(o.stock, `${p}.stock`).map((s, j) => {
      const q = `${p}.stock[${j}]`;
      const so = obj(s, q);
      const item = id(so.item, `${q}.item`);
      if (!itemIds.has(item)) fail(`${q}.item`, 'an item defined in items');
      return { item, price: int(so.price, `${q}.price`, 1, 1_000_000) };
    });
    unique(stock.map((s) => s.item), `${p}.stock`);
    return { id: id(o.id, `${p}.id`), name: text(o.name, `${p}.name`), stock };
  });
  unique(shops.map((s) => s.id), 'shops');

  const activities = list(c.activities, 'activities').map((raw, i): ActivityDef => {
    const p = `activities[${i}]`;
    const o = obj(raw, p);
    return {
      id: id(o.id, `${p}.id`),
      label: text(o.label, `${p}.label`),
      reason: text(o.reason, `${p}.reason`),
      durationSec: int(o.durationSec, `${p}.durationSec`, 1, 600),
      cooldownSec: int(o.cooldownSec, `${p}.cooldownSec`, 0, 86_400),
      needs: needDelta(o.needs, `${p}.needs`, -100, 100),
      minNeeds: needDelta(o.minNeeds, `${p}.minNeeds`, 0, 100),
      pay: int(o.pay, `${p}.pay`, 0, 1_000_000),
      xp: int(o.xp, `${p}.xp`, 0, 1000),
    };
  });
  unique(activities.map((a) => a.id), 'activities');

  const config: LifeConfig = {
    version: 1,
    status: text(c.status, 'status', 200),
    currency: { name: text(obj(c.currency, 'currency').name, 'currency.name') },
    startingCoins: int(c.startingCoins, 'startingCoins', 0, 1_000_000),
    needs: {
      start: needLevels(needs.start, 'needs.start'),
      decayPerMinute,
      health: {
        lossPerMinute: num(health.lossPerMinute, 'needs.health.lossPerMinute', 0, 60),
        recoverPerMinute: num(health.recoverPerMinute, 'needs.health.recoverPerMinute', 0, 60),
        recoverAbove: num(health.recoverAbove, 'needs.health.recoverAbove', 0, 100),
      },
    },
    xp: {
      levels,
      maxDebt: int(xp.maxDebt, 'xp.maxDebt', 0, 100_000),
      diminish: {
        windowSec: int(diminish.windowSec, 'xp.diminish.windowSec', 1, 86_400),
        step: num(diminish.step, 'xp.diminish.step', 0, 1),
        floor: num(diminish.floor, 'xp.diminish.floor', 0, 1),
      },
      wellbeing: {
        intervalSec: int(wellbeing.intervalSec, 'xp.wellbeing.intervalSec', 1, 3600),
        goodAtOrAbove: good,
        criticalAtOrBelow: critical,
        reward: int(wellbeing.reward, 'xp.wellbeing.reward', 0, 1000),
        penalty: int(wellbeing.penalty, 'xp.wellbeing.penalty', 0, 1000),
        hourlyCap: int(wellbeing.hourlyCap, 'xp.wellbeing.hourlyCap', 0, 100_000),
      },
    },
    inventory: { slots: int(obj(c.inventory, 'inventory').slots, 'inventory.slots', 1, 200) },
    ledger: { maxEntries: int(obj(c.ledger, 'ledger').maxEntries, 'ledger.maxEntries', 10, 10_000) },
    items,
    shops,
    activities,
  };

  // The world refers to shops and activities by id: every reference must resolve.
  const shopIds = new Set(shops.map((s) => s.id));
  const activityIds = new Set(activities.map((a) => a.id));
  for (const it of world.interactables) {
    const action = it.action;
    if (!action) continue;
    const known = action.type === 'shop' ? shopIds : activityIds;
    if (!known.has(action.id)) fail(`interactable "${it.id}"`, `linked to an existing ${action.type}, not "${action.id}"`);
  }
  return config;
}
