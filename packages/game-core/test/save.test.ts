import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAVE_VERSION, parseLifeSave, serializeLife } from '../src/save.ts';
import { buyItem, newLife, startActivity, useItem, type ActionResult, type LifeState } from '../src/life.ts';
import { config, loadConfig, run } from './helpers.ts';

const take = (r: ActionResult): LifeState => {
  assert.ok(r.ok);
  return r.state;
};

/** A character with some history in every part of the state. */
function played(): LifeState {
  let s = newLife(config);
  s = take(buyItem(s, config, 'corner-shop', 'bread', 2));
  s = take(buyItem(s, config, 'corner-shop', 'soap', 1));
  s = run(s, 30);
  s = take(useItem(s, config, 'bread'));
  s = take(startActivity(s, config, 'sort-crates'));
  s = run(s, 25);
  s = take(startActivity(s, config, 'rest')); // in progress when saved
  return run(s, 3);
}
/** What a browser does to a save: stringify, store, read back, parse. */
const through = (value: unknown): any => JSON.parse(JSON.stringify(value));
const saved = (s: LifeState = played()) => through(serializeLife(s));

test('a save survives a JSON round trip exactly, minus the unfinished activity', () => {
  const s = played();
  assert.ok(s.doing, 'test setup: an activity is running');
  const back = parseLifeSave(saved(s), config)!;
  assert.deepEqual(back, { ...s, doing: null, acc: 0 });
  assert.equal(back.t, s.t);
});

test('a fresh game round-trips too', () => {
  const s = newLife(config);
  assert.deepEqual(parseLifeSave(saved(s), config), s);
});

test('rejects things that are not saves', () => {
  for (const junk of [null, undefined, 5, 'x', [], {}, { v: 2 }, { ...saved(), v: SAVE_VERSION + 1 }]) {
    assert.equal(parseLifeSave(junk, config), null);
  }
});

test('rejects damaged or tampered data', () => {
  const damage: [string, (d: any) => void][] = [
    ['negative time', (d) => (d.t = -1)],
    ['fractional time', (d) => (d.t = 1.5)],
    ['need above 100', (d) => (d.needs.hunger = 101)],
    ['need NaN as null', (d) => (d.needs.hunger = null)],
    ['missing need', (d) => delete d.needs.energy],
    ['negative xp', (d) => (d.xp.xp = -5)],
    ['xp and debt together', (d) => ((d.xp.xp = 5), (d.xp.debt = 5))],
    ['debt above cap', (d) => ((d.xp.xp = 0), (d.xp.debt = config.xp.maxDebt + 1))],
    ['edited ledger balance', (d) => (d.ledger.entries[0].balance += 1000)],
    ['edited ledger amount', (d) => (d.ledger.entries[1].amount = -1)],
    ['ledger entry from the future', (d) => (d.ledger.entries.at(-1).t = d.t + 100)],
    ['duplicate ledger key', (d) => (d.ledger.entries[2].key = d.ledger.entries[1].key)],
    ['ledger too long', (d) => (d.ledger.entries = Array(config.ledger.maxEntries + 1).fill(d.ledger.entries[0]))],
    ['bad inventory quantity', (d) => (d.inventory.bread = -2)],
    ['fractional inventory quantity', (d) => (d.inventory.bread = 1.5)],
    ['inventory over capacity', (d) => ((d.inventory.bread = 90), (d.inventory.snack = 90))],
    ['bad cooldown', (d) => (d.cooldowns['sort-crates'] = 'soon')],
    ['bad counter key', (d) => (d.counters['x y'] = 1)],
    ['bad counter value', (d) => (d.counters.buy = -1)],
    ['bad history key', (d) => (d.xp.history['Bad Key'] = [1])],
    ['history time in the future', (d) => (d.xp.history['act:rest'] = [d.t + 50])],
    ['xp log out of sequence', (d) => (d.xp.log[0].seq += 5)],
    ['xp log reason too long', (d) => (d.xp.log[0].reason = 'x'.repeat(500))],
  ];
  for (const [name, change] of damage) {
    const d = saved();
    change(d);
    assert.equal(parseLifeSave(d, config), null, name);
  }
});

test('a __proto__ key in a save cannot reach prototypes', () => {
  const text = JSON.stringify(saved()).replace('"counters":{', '"counters":{"__proto__":{"polluted":1},');
  assert.equal(parseLifeSave(JSON.parse(text), config), null);
  const inv = JSON.stringify(saved()).replace('"inventory":{', '"inventory":{"__proto__":{"polluted":1},');
  const back = parseLifeSave(JSON.parse(inv), config)!;
  assert.equal(Object.getPrototypeOf(back.inventory), Object.prototype);
  assert.equal(({} as any).polluted, undefined);
  assert.equal((back.inventory as any).polluted, undefined);
});

test('content that no longer exists is dropped, not fatal', () => {
  const d = saved();
  d.inventory.old_item = 3;
  d.inventory.gold = 3;
  d.cooldowns['removed-job'] = 5;
  const back = parseLifeSave(d, config)!;
  assert.deepEqual(Object.keys(back.inventory).sort(), ['bread', 'soap']);
  assert.ok(!('removed-job' in back.cooldowns));
  // Items removed from config are dropped when the config changes between versions.
  const smaller = loadConfig((raw) => {
    raw.items = raw.items.filter((i: any) => i.id !== 'soap');
    raw.shops[0].stock = raw.shops[0].stock.filter((s: any) => s.item !== 'soap');
  });
  const migrated = parseLifeSave(saved(), smaller)!;
  assert.deepEqual(Object.keys(migrated.inventory), ['bread']);
});

test('a tampered cooldown cannot lock an activity for longer than its real cooldown', () => {
  const d = saved();
  d.cooldowns['sort-crates'] = 1_000_000_000;
  const back = parseLifeSave(d, config)!;
  const def = config.activities.find((a) => a.id === 'sort-crates')!;
  assert.ok(back.cooldowns['sort-crates']! <= back.t + def.cooldownSec);
});

test('unknown extra fields are ignored and not carried over', () => {
  const d = saved();
  d.cheat = { coins: 999999 };
  d.ledger.bonus = 1;
  const back = parseLifeSave(d, config)!;
  assert.ok(!('cheat' in back));
});
