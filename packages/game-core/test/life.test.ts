import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ADVANCE_SEC, advance, buyItem, cancelActivity, describeEvent, newLife, startActivity, summarize, useItem,
  type ActionResult, type LifeState,
} from '../src/life.ts';
import { balanceOf, verifyLedger } from '../src/ledger.ts';
import { countOf, slotsUsed } from '../src/inventory.ts';
import { NEEDS } from '../../shared/src/life-config.ts';
import { config, loadConfig, run } from './helpers.ts';

const ok = (r: ActionResult): { state: LifeState; events: ReturnType<typeof advance>['events'] } => {
  assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`);
  return r;
};
const coins = (s: LifeState) => balanceOf(s.ledger);
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const withNeeds = (s: LifeState, over: Partial<LifeState['needs']>): LifeState => ({ ...s, needs: { ...s.needs, ...over } });

test('a new character starts from config, and the starting coins are a ledger entry', () => {
  const s = newLife(config);
  assert.deepEqual(s.needs, config.needs.start);
  assert.equal(coins(s), config.startingCoins);
  assert.equal(s.ledger.entries.length, 1);
  assert.equal(s.ledger.entries[0]!.key, 'start');
  assert.deepEqual(summarize(s, config), { level: 1, into: 0, needed: 100, xp: 0, debt: 0, coins: config.startingCoins });
});

test('needs fall at the configured rates', () => {
  const s = run(newLife(config), 60);
  near(s.needs.hunger, 80 - 1.0);
  near(s.needs.energy, 90 - 0.7);
  near(s.needs.hygiene, 80 - 0.6);
  near(s.needs.happiness, 70 - 0.5);
  near(s.needs.health, 100);
  assert.equal(s.t, 60);
});

test('result does not depend on frame rate', () => {
  const a = run(newLife(config), 90);
  let b = newLife(config);
  for (let i = 0; i < 90 * 8; i++) b = advance(b, 0.125, config).state;
  let c = newLife(config);
  for (let i = 0; i < 9; i++) c = advance(c, 10, config).state;
  for (const n of NEEDS) {
    near(a.needs[n], b.needs[n]);
    near(a.needs[n], c.needs[n]);
  }
  assert.deepEqual([a.t, b.t, c.t], [90, 90, 90]);
});

test('one call never simulates more than the cap, and bad durations do nothing', () => {
  const s = newLife(config);
  assert.equal(advance(s, 100_000, config).state.t, MAX_ADVANCE_SEC);
  for (const bad of [0, -5, NaN, Infinity]) assert.equal(advance(s, bad, config).state, s);
});

test('a need crossing the critical line warns once', () => {
  let s = withNeeds(newLife(config), { hunger: 10.5 });
  const warnings: string[] = [];
  for (let i = 0; i < 120; i++) {
    const r = advance(s, 1, config);
    s = r.state;
    for (const e of r.events) if (e.kind === 'warn') warnings.push(e.text);
  }
  assert.deepEqual(warnings.filter((w) => /Hunger/.test(w)), ['Hunger is critically low.']);
});

test('health drops while hunger, energy or hygiene is empty and recovers when needs are good', () => {
  let s = withNeeds(newLife(config), { hunger: 0, health: 50 });
  s = run(s, 60);
  near(s.needs.health, 50 - config.needs.health.lossPerMinute);
  let g = withNeeds(newLife(config), { health: 50 });
  g = run(g, 60);
  near(g.needs.health, 50 + config.needs.health.recoverPerMinute);
  let low = withNeeds(newLife(config), { health: 50, happiness: 20 });
  low = run(low, 60);
  near(low.needs.health, 50, 1e-6); // neither hurt nor healed
});

test('keeping every need good earns XP once a minute, capped per hour', () => {
  // Needs refilled each minute so they stay good: isolates the wellbeing rule.
  let s = newLife(config);
  for (let minute = 0; minute < 90; minute++) {
    s = { ...s, needs: { ...config.needs.start, health: 100 } };
    s = run(s, 60);
  }
  // 90 minutes of play: hour one is capped at 30 although 59 minutes passed; hour two has 31 minutes and caps at 30 too.
  assert.equal(s.xp.xp, 2 * config.xp.wellbeing.hourlyCap);
  assert.ok(s.xp.log.every((e) => e.reason === 'All needs well looked after'));
});

test('neglect drains XP into debt, which is capped and recoverable', () => {
  let s = withNeeds(newLife(config), { hunger: 0, energy: 0, hygiene: 0, happiness: 0 });
  for (let hour = 0; hour < 6; hour++) {
    s = withNeeds(s, { hunger: 0, energy: 0, hygiene: 0, happiness: 0, health: 100 });
    s = run(s, 3600);
  }
  assert.equal(s.xp.xp, 0);
  assert.equal(s.xp.debt, config.xp.maxDebt);
  assert.equal(summarize(s, config).level, 1);
  assert.ok(s.xp.log.some((e) => /Neglected/.test(e.reason)));
  // Recovery: a good minute pays debt down.
  const healed = run({ ...s, needs: { ...config.needs.start } }, 120);
  assert.ok(healed.xp.debt < s.xp.debt);
});

test('an activity completes after its duration and applies needs, pay and XP together', () => {
  const def = config.activities.find((a) => a.id === 'sort-crates')!;
  let s = newLife(config);
  s = ok(startActivity(s, config, 'sort-crates')).state;
  assert.deepEqual(s.doing, { activity: 'sort-crates', endsAt: def.durationSec });
  s = run(s, def.durationSec - 1);
  assert.equal(coins(s), config.startingCoins, 'nothing paid early');
  const before = s.needs;
  const r = advance(s, 1, config);
  s = r.state;
  assert.equal(s.doing, null);
  assert.equal(coins(s), config.startingCoins + def.pay);
  assert.equal(s.xp.xp, def.xp);
  near(s.needs.energy, Math.max(0, before.energy - 0.7 / 60) + (def.needs.energy ?? 0), 0.05);
  const text = r.events.map((e) => describeEvent(e, config.currency.name));
  assert.ok(text.includes(`+${def.pay} coins · Worked sorting crates`), text.join('|'));
  assert.ok(text.some((t) => t.startsWith('+6 XP')));
  assert.ok(verifyLedger(s.ledger));
});

test('activities respect cooldown, minimum needs and one-at-a-time', () => {
  let s = newLife(config);
  s = ok(startActivity(s, config, 'wash-up')).state;
  const busy = startActivity(s, config, 'rest');
  assert.ok(!busy.ok && busy.code === 'busy');
  s = run(s, 8);
  const again = startActivity(s, config, 'wash-up');
  assert.ok(!again.ok && again.code === 'cooldown' && /wait \d+ s/.test(again.message));
  s = run(s, 30);
  assert.ok(startActivity(s, config, 'wash-up').ok);

  const tired = startActivity(withNeeds(newLife(config), { energy: 5 }), config, 'sort-crates');
  assert.ok(!tired.ok && tired.code === 'needs_low' && /Energy/.test(tired.message));
  const unknown = startActivity(newLife(config), config, 'rob-bank');
  assert.ok(!unknown.ok && unknown.code === 'unknown');
});

test('cancelling applies nothing and starts no cooldown', () => {
  let s = newLife(config);
  s = ok(startActivity(s, config, 'sort-crates')).state;
  s = run(s, 5);
  const needsBefore = s.needs;
  s = ok(cancelActivity(s)).state;
  assert.equal(s.doing, null);
  assert.equal(coins(s), config.startingCoins);
  assert.equal(s.xp.xp, 0);
  assert.deepEqual(s.cooldowns, {});
  assert.deepEqual(s.needs, needsBefore);
  assert.ok(startActivity(s, config, 'sort-crates').ok);
  assert.ok(!cancelActivity(newLife(config)).ok);
});

test('each completed run gets its own ledger key, so pay is never merged or doubled', () => {
  let s = newLife(config);
  for (let i = 0; i < 3; i++) {
    s = { ...s, needs: { ...config.needs.start } };
    s = ok(startActivity(s, config, 'sort-crates')).state;
    s = run(s, 20 + 45);
  }
  const keys = s.ledger.entries.map((e) => e.key);
  assert.deepEqual(keys, ['start', 'act:sort-crates:1', 'act:sort-crates:2', 'act:sort-crates:3']);
  assert.equal(coins(s), config.startingCoins + 3 * 40);
});

test('buying charges the configured price and adds items together', () => {
  const s0 = newLife(config);
  const r = ok(buyItem(s0, config, 'corner-shop', 'bread', 2));
  assert.equal(coins(r.state), config.startingCoins - 30);
  assert.equal(countOf(r.state.inventory, 'bread'), 2);
  assert.equal(r.state.ledger.entries.at(-1)!.reason, 'Bought 2 Bread');
  assert.deepEqual(r.events.map((e) => describeEvent(e)), ['-30 coins · Bought 2 Bread', 'Got 2 Bread']);
});

test('a purchase that fails changes nothing', () => {
  const s0 = newLife(config); // 60 coins
  const poor = buyItem(s0, config, 'corner-shop', 'bread', 5); // 75
  assert.ok(!poor.ok && poor.code === 'insufficient');
  assert.ok(!buyItem(s0, config, 'corner-shop', 'gold', 1).ok);
  assert.ok(!buyItem(s0, config, 'nowhere', 'bread', 1).ok);
  for (const qty of [0, -1, 1.5, NaN, 100]) {
    const r = buyItem(s0, config, 'corner-shop', 'bread', qty);
    assert.ok(!r.ok && r.code === 'invalid', String(qty));
  }
  const full = loadConfig((raw) => (raw.inventory.slots = 1));
  const rich: LifeState = { ...newLife(full), inventory: { bread: 10 } };
  const cramped = buyItem(rich, full, 'corner-shop', 'water', 1);
  assert.ok(!cramped.ok && cramped.code === 'no_room');
  assert.equal(coins(rich), full.startingCoins);
});

test('replaying a purchase request id charges once', () => {
  const first = ok(buyItem(newLife(config), config, 'corner-shop', 'water', 1, 'req-1'));
  const replay = buyItem(first.state, config, 'corner-shop', 'water', 1, 'req-1');
  assert.ok(!replay.ok && replay.code === 'duplicate');
  assert.equal(coins(first.state), config.startingCoins - 5);
  assert.equal(countOf(first.state.inventory, 'water'), 1);
  const bad = buyItem(first.state, config, 'corner-shop', 'water', 1, '../x');
  assert.ok(!bad.ok && bad.code === 'invalid');
});

test('using an item applies its effect, consumes one, and is refused when pointless', () => {
  let s = ok(buyItem(newLife(config), config, 'corner-shop', 'bread', 1)).state;
  assert.ok(useItem(s, config, 'bread').ok, 'hunger 80 -> 100 is still useful');
  s = withNeeds(s, { hunger: 100 });
  const wasted = useItem(s, config, 'bread');
  assert.ok(!wasted.ok && wasted.code === 'no_effect');
  assert.equal(countOf(s.inventory, 'bread'), 1, 'not consumed');
  s = withNeeds(s, { hunger: 40 });
  const eaten = ok(useItem(s, config, 'bread'));
  near(eaten.state.needs.hunger, 70);
  assert.equal(countOf(eaten.state.inventory, 'bread'), 0);
  assert.equal(eaten.state.xp.xp, 1);
  const none = useItem(eaten.state, config, 'bread');
  assert.ok(!none.ok && none.code === 'missing');
  assert.ok(!useItem(s, config, 'gold').ok);
});

test('repeating a rewarded item or job cannot farm XP', () => {
  const food = loadConfig((raw) => (raw.inventory.slots = 50));
  let s: LifeState = { ...newLife(food), inventory: { bread: 100 } };
  // 100 loaves eaten in a row, hunger reset each time so every use counts.
  let xp = 0;
  for (let i = 0; i < 40; i++) {
    s = { ...s, needs: { ...s.needs, hunger: 10 }, inventory: { bread: 5 } };
    const r = ok(useItem(s, food, 'bread'));
    s = r.state;
    xp = s.xp.xp;
  }
  assert.ok(xp <= 3, `bread XP ${xp}`); // rewards of 1 round to 1, 1, 1, then 0 inside the window

  // One hour of nothing but work, with needs refilled so work is always possible.
  let w = newLife(config);
  for (let i = 0; i < 3600 / 65; i++) {
    w = { ...w, needs: { ...config.needs.start } };
    w = ok(startActivity(w, config, 'sort-crates')).state;
    w = run(w, 65);
  }
  const worked = w.ledger.entries.filter((e) => e.key.startsWith('act:')).length;
  assert.ok(worked >= 50);
  assert.ok(w.xp.xp <= 16 * 7, `work XP ${w.xp.xp} for ${worked} jobs`);
  assert.ok(w.xp.xp < worked * 6 * 0.3, 'far below the unrestricted total');
});

test('random play never breaks an invariant', () => {
  let seed = 12345;
  const rand = (n: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % n;
  };
  const shopItems = config.shops[0]!.stock.map((s) => s.item);
  let s = newLife(config);
  for (let i = 0; i < 4000; i++) {
    const roll = rand(10);
    if (roll < 4) s = advance(s, rand(40) / 4, config).state;
    else if (roll === 4) s = (startActivity(s, config, config.activities[rand(config.activities.length)]!.id) as { state?: LifeState }).state ?? s;
    else if (roll === 5) s = (buyItem(s, config, 'corner-shop', shopItems[rand(shopItems.length)]!, 1 + rand(3)) as { state?: LifeState }).state ?? s;
    else if (roll === 6) s = (useItem(s, config, config.items[rand(config.items.length)]!.id) as { state?: LifeState }).state ?? s;
    else if (roll === 7) s = (cancelActivity(s) as { state?: LifeState }).state ?? s;
    else s = run(s, rand(120));

    for (const n of NEEDS) assert.ok(s.needs[n] >= 0 && s.needs[n] <= 100, `${n} = ${s.needs[n]}`);
    assert.ok(coins(s) >= 0 && Number.isSafeInteger(coins(s)));
    assert.ok(s.xp.xp >= 0 && s.xp.debt >= 0 && s.xp.debt <= config.xp.maxDebt && !(s.xp.xp > 0 && s.xp.debt > 0));
    assert.ok(summarize(s, config).level >= 1);
    assert.ok(slotsUsed(s.inventory, config.items) <= config.inventory.slots);
    assert.ok(verifyLedger(s.ledger));
  }
});
