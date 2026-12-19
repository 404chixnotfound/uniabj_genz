import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awardAction, changeXp, levelOf, levelProgress, newXp, repeatMultiplier, wellbeingChange } from '../src/xp.ts';
import { config } from './helpers.ts';

const { levels } = config.xp;

test('level is 1 at zero, rises at thresholds, and never goes below 1 or past the top', () => {
  assert.equal(levelOf(0, levels), 1);
  assert.equal(levelOf(99, levels), 1);
  assert.equal(levelOf(100, levels), 2);
  assert.equal(levelOf(249, levels), 2);
  assert.equal(levelOf(250, levels), 3);
  assert.equal(levelOf(-500, levels), 1);
  assert.equal(levelOf(10_000_000, levels), levels.length);
  assert.deepEqual(levelProgress(130, levels), { level: 2, into: 30, needed: 150 });
  assert.equal(levelProgress(10_000_000, levels).needed, null);
});

test('losing XP past zero becomes debt, capped, and the level stays at 1', () => {
  let s = changeXp(newXp(), 30, 'a', 1, config).state;
  let r = changeXp(s, -50, 'b', 2, config);
  assert.equal(r.state.xp, 0);
  assert.equal(r.state.debt, 20);
  assert.equal(r.applied, -50);
  assert.equal(levelOf(r.state.xp, levels), 1);
  s = r.state;
  r = changeXp(s, -1000, 'c', 3, config);
  assert.equal(r.state.debt, config.xp.maxDebt);
  assert.equal(r.applied, -(config.xp.maxDebt - 20), 'log records the real net change');
});

test('gains pay debt off first, and xp and debt are never both above zero', () => {
  let s = changeXp(newXp(), -40, 'neglect', 1, config).state;
  assert.equal(s.debt, 40);
  s = changeXp(s, 15, 'a', 2, config).state;
  assert.deepEqual([s.xp, s.debt], [0, 25]);
  s = changeXp(s, 30, 'b', 3, config).state;
  assert.deepEqual([s.xp, s.debt], [5, 0]);
});

test('every change is logged with reason and totals; zero changes are not', () => {
  let s = changeXp(newXp(), 10, 'first', 5, config).state;
  s = changeXp(s, -4, 'second', 6, config).state;
  assert.equal(changeXp(s, 0, 'nothing', 7, config).state, s);
  assert.equal(changeXp(s, 1.5, 'fractional', 7, config).state, s);
  assert.deepEqual(s.log.map((e) => [e.seq, e.t, e.delta, e.reason, e.xp]), [[1, 5, 10, 'first', 10], [2, 6, -4, 'second', 6]]);
});

test('the log keeps only the most recent entries', () => {
  let s = newXp();
  for (let i = 0; i < 80; i++) s = changeXp(s, 1, `r${i}`, i, config).state;
  assert.equal(s.log.length, 50);
  assert.equal(s.log[0]!.seq, 31);
  assert.equal(s.xp, 80);
});

test('repeating an action inside the window pays less, down to the floor, then recovers', () => {
  let s = newXp();
  const paid: number[] = [];
  for (let i = 0; i < 6; i++) {
    const r = awardAction(s, 'act:work', 8, 'Worked', i * 10, config);
    s = r.state;
    paid.push(r.applied);
  }
  assert.deepEqual(paid, [8, 6, 4, 2, 0, 0]);
  assert.equal(repeatMultiplier(s, 'act:work', 59, config), 0);
  assert.equal(repeatMultiplier(s, 'act:work', 59 + 600, config), 1, 'window has passed');
  assert.equal(repeatMultiplier(s, 'act:other', 59, config), 1, 'other actions are separate');
  const later = awardAction(s, 'act:work', 8, 'Worked', 700, config);
  assert.equal(later.applied, 8);
});

test('reduced rewards say so in the log', () => {
  let s = awardAction(newXp(), 'act:x', 4, 'Did x', 0, config).state;
  s = awardAction(s, 'act:x', 4, 'Did x', 1, config).state;
  assert.equal(s.log[0]!.reason, 'Did x');
  assert.match(s.log[1]!.reason, /repeated, reduced/);
});

test('the wellbeing rule is capped separately for gains and losses each hour', () => {
  let s = newXp();
  let gained = 0;
  for (let i = 0; i < 100; i++) {
    const r = wellbeingChange(s, 'gain', 'good', 100 + i, config);
    s = r.state;
    gained += r.applied;
  }
  assert.equal(gained, config.xp.wellbeing.hourlyCap);
  const loss = wellbeingChange(s, 'loss', 'bad', 200, config);
  assert.equal(loss.applied, -1, 'losses have their own allowance');
  const nextHour = wellbeingChange(s, 'gain', 'good', 3600 + 5, config);
  assert.equal(nextHour.applied, 1, 'allowance resets in a new hour');
});
