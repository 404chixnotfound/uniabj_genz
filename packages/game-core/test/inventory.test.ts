import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addItem, countOf, emptyInventory, removeItem, slotsUsed } from '../src/inventory.ts';
import { config } from './helpers.ts';

const { items } = config;
const slots = 2;

test('stacks share a slot up to stackMax, then take another', () => {
  let inv = addItem(emptyInventory(), items, slots, 'bread', 10)!;
  assert.equal(slotsUsed(inv, items), 1);
  inv = addItem(inv, items, slots, 'bread', 1)!;
  assert.equal(slotsUsed(inv, items), 2);
  assert.equal(countOf(inv, 'bread'), 11);
});

test('adding without room fails whole and changes nothing', () => {
  const inv = addItem(emptyInventory(), items, slots, 'bread', 20)!;
  assert.equal(addItem(inv, items, slots, 'soap', 1), null);
  assert.equal(addItem(inv, items, slots, 'bread', 1), null);
  assert.equal(countOf(inv, 'bread'), 20);
  assert.equal(countOf(inv, 'soap'), 0);
});

test('rejects unknown items and bad quantities', () => {
  for (const [id, qty] of [['gold', 1], ['bread', 0], ['bread', -1], ['bread', 1.5], ['bread', NaN], ['bread', 100], ['__proto__', 1], ['constructor', 1]] as const) {
    assert.equal(addItem(emptyInventory(), items, 8, id, qty), null, `${id} x ${qty}`);
  }
});

test('lookups ignore object prototype names', () => {
  assert.equal(countOf(emptyInventory(), 'toString'), 0);
  assert.equal(countOf(emptyInventory(), '__proto__'), 0);
});

test('remove takes items out and drops empty stacks', () => {
  const inv = addItem(emptyInventory(), items, 8, 'snack', 3)!;
  const less = removeItem(inv, 'snack', 2)!;
  assert.equal(countOf(less, 'snack'), 1);
  const none = removeItem(less, 'snack', 1)!;
  assert.deepEqual(none, {});
  assert.equal(removeItem(none, 'snack', 1), null);
  assert.equal(removeItem(inv, 'snack', 4), null);
  assert.equal(removeItem(inv, 'snack', 0), null);
  assert.equal(countOf(inv, 'snack'), 3, 'original is untouched');
});
