import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLifeConfig } from '../src/life-config.ts';
import { parseWorld } from '../src/world.ts';
import worldData from '../../../apps/web/content/world.dev.json' with { type: 'json' };
import lifeData from '../../../apps/web/content/life.dev.json' with { type: 'json' };

const world = () => parseWorld(structuredClone(worldData));
const raw = () => structuredClone(lifeData) as any;

test('dev balance is valid and says it is placeholder', () => {
  const c = parseLifeConfig(raw(), world());
  assert.match(c.status, /PLACEHOLDER/);
  assert.equal(c.xp.levels[0], 0);
});

test('every world action points at a real shop or activity', () => {
  const w = world();
  const actions = w.interactables.filter((i) => i.action);
  assert.ok(actions.length >= 5);
  const bad = structuredClone(worldData) as any;
  bad.interactables[2].action = { type: 'shop', id: 'no-such-shop' };
  assert.throws(() => parseLifeConfig(raw(), parseWorld(bad)), /no-such-shop/);
  const badActivity = structuredClone(worldData) as any;
  badActivity.interactables[1].action = { type: 'activity', id: 'no-such-job' };
  assert.throws(() => parseLifeConfig(raw(), parseWorld(badActivity)), /no-such-job/);
});

test('world rejects a malformed action', () => {
  const bad = structuredClone(worldData) as any;
  bad.interactables[0].action = { type: 'teleport', id: 'x' };
  assert.throws(() => parseWorld(bad), /action\.type/);
  bad.interactables[0].action = { type: 'shop' };
  assert.throws(() => parseWorld(bad), /action\.id/);
});

test('rejects broken balance data with a path in the message', () => {
  const cases: [string, (c: any) => void, RegExp][] = [
    ['levels must start at 0', (c) => (c.xp.levels[0] = 5), /levels/],
    ['levels must rise', (c) => (c.xp.levels[3] = c.xp.levels[2]), /levels\[3\]/],
    ['unknown need', (c) => (c.activities[0].needs.stamina = 5), /stamina/],
    ['need out of range', (c) => (c.needs.start.hunger = 150), /needs\.start\.hunger/],
    ['negative decay', (c) => (c.needs.decayPerMinute.hunger = -1), /decayPerMinute/],
    ['critical not below good', (c) => (c.xp.wellbeing.criticalAtOrBelow = 60), /criticalAtOrBelow/],
    ['fractional price', (c) => (c.shops[0].stock[0].price = 1.5), /price/],
    ['free item', (c) => (c.shops[0].stock[0].price = 0), /price/],
    ['shop sells unknown item', (c) => (c.shops[0].stock[0].item = 'gold'), /item/],
    ['duplicate item ids', (c) => (c.items[1].id = c.items[0].id), /duplicate/],
    ['duplicate activity ids', (c) => (c.activities[1].id = c.activities[0].id), /duplicate/],
    ['unsafe id', (c) => (c.items[0].id = '__proto__'), /items\[0\]\.id/],
    ['uppercase id', (c) => (c.activities[0].id = 'Rest'), /activities\[0\]\.id/],
    ['zero duration', (c) => (c.activities[0].durationSec = 0), /durationSec/],
    ['fractional pay', (c) => (c.activities[3].pay = 2.5), /pay/],
    ['missing version', (c) => delete c.version, /version/],
    ['no status label', (c) => (c.status = ''), /status/],
  ];
  for (const [name, change, pattern] of cases) {
    const c = raw();
    change(c);
    assert.throws(() => parseLifeConfig(c, world()), pattern, name);
  }
});
