import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AMOUNT, MAX_BALANCE, appendEntry, balanceOf, emptyLedger, verifyLedger, type Ledger } from '../src/ledger.ts';

const add = (l: Ledger, amount: number, key: string, max = 100) => appendEntry(l, { amount, reason: 'test', key, t: 1 }, max);
const must = (l: Ledger, amount: number, key: string, max = 100): Ledger => {
  const r = add(l, amount, key, max);
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`);
  return r.ledger;
};

test('balance is derived from entries', () => {
  let l = must(emptyLedger(), 50, 'a');
  l = must(l, -20, 'b');
  assert.equal(balanceOf(l), 30);
  assert.deepEqual(l.entries.map((e) => e.balance), [50, 30]);
  assert.ok(verifyLedger(l));
});

test('rejects bad amounts, empty keys and overdrafts without changing anything', () => {
  const l = must(emptyLedger(), 10, 'a');
  for (const amount of [0, 1.5, NaN, Infinity, MAX_AMOUNT + 1, -MAX_AMOUNT - 1]) {
    assert.deepEqual(add(l, amount, 'x'), { ok: false, code: 'invalid' }, String(amount));
  }
  assert.deepEqual(add(l, 5, ''), { ok: false, code: 'invalid' });
  assert.deepEqual(add(l, 5, 'x'.repeat(81)), { ok: false, code: 'invalid' });
  assert.deepEqual(add(l, -11, 'x'), { ok: false, code: 'insufficient' });
  assert.equal(balanceOf(l), 10);
});

test('a replayed idempotency key never credits or debits twice', () => {
  const l = must(emptyLedger(), 40, 'pay:1');
  assert.deepEqual(add(l, 40, 'pay:1'), { ok: false, code: 'duplicate' });
  assert.deepEqual(add(l, 999, 'pay:1'), { ok: false, code: 'duplicate' });
  assert.equal(balanceOf(l), 40);
  assert.equal(l.entries.length, 1);
});

test('cannot exceed the balance limit', () => {
  const l: Ledger = { opening: MAX_BALANCE - 5, nextSeq: 1, entries: [] };
  assert.deepEqual(add(l, 6, 'x'), { ok: false, code: 'limit' });
  assert.ok(add(l, 5, 'x').ok);
});

test('old entries fold into the opening balance and the ledger still verifies', () => {
  let l = emptyLedger();
  for (let i = 1; i <= 12; i++) l = must(l, 10, `k${i}`, 5);
  assert.equal(l.entries.length, 5);
  assert.equal(l.opening, 70);
  assert.equal(balanceOf(l), 120);
  assert.equal(l.nextSeq, 13);
  assert.deepEqual(l.entries.map((e) => e.seq), [8, 9, 10, 11, 12]);
  assert.ok(verifyLedger(l));
});

test('verify catches edited, reordered and duplicated entries', () => {
  let l = must(emptyLedger(), 50, 'a');
  l = must(l, 25, 'b');
  l = must(l, -10, 'c');
  assert.ok(verifyLedger(l));
  const e = l.entries;
  assert.ok(!verifyLedger({ ...l, entries: [{ ...e[0]!, balance: 500 }, e[1]!, e[2]!] }), 'edited balance');
  assert.ok(!verifyLedger({ ...l, entries: [e[1]!, e[0]!, e[2]!] }), 'reordered');
  assert.ok(!verifyLedger({ ...l, entries: [e[0]!, { ...e[1]!, key: 'a' }, e[2]!] }), 'duplicate key');
  assert.ok(!verifyLedger({ ...l, opening: -1 }), 'negative opening');
  assert.ok(!verifyLedger({ ...l, nextSeq: 2 }), 'sequence mismatch');
});
