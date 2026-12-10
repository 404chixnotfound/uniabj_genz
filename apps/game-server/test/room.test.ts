import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorld } from '../../../packages/shared/src/world.ts';
import type { InputCmd } from '../../../packages/shared/src/protocol.ts';
import { FIXED_DT, TUNING, stepPlayer, type PlayerState } from '../../../packages/game-core/src/movement.ts';
import { BUDGET_CAP, MAX_QUEUE, Room, RoomManager, sanitizeName, spawnState } from '../src/room.ts';
import { TokenBucket } from '../src/rate-limit.ts';
import fixture from '../../web/content/world.dev.json' with { type: 'json' };

const world = parseWorld(fixture);
const cmd = (seq: number, over: Partial<InputCmd> = {}): InputCmd => ({
  seq, strafe: 0, forward: 1, run: true, jump: false, yaw: 0, ...over,
});
const batch = (from: number, count: number) => Array.from({ length: count }, (_, i) => cmd(from + i));

interface Removal {
  accountId: string;
  state: PlayerState;
}
function setup(max = 4, grace = 1000) {
  const removed: Removal[] = [];
  const room = new Room('r', world, max, grace, (accountId, state) => removed.push({ accountId, state }));
  return { room, removed };
}
const join = (r: Room, account = 'acc-a', name = 'Ada', restore = null as Parameters<Room['join']>[2]) => {
  const out = r.join(account, name, restore);
  assert.ok(out.ok);
  return out;
};
const pos = (r: Room, id: number) => r.snapshotPlayer(id)!;

test('every spawn slot is free of solid blocks', () => {
  for (let slot = 0; slot < 16; slot++) {
    const s = spawnState(world, slot);
    const settled = stepPlayer(s, { strafe: 0, forward: 0, run: false, jump: false, cameraYaw: 0 }, world);
    assert.deepEqual([settled.x, settled.y, settled.z], [s.x, 0, s.z], `slot ${slot}`);
  }
});
test('different accounts get distinct ids and spawn points', () => {
  const { room } = setup();
  const a = join(room, 'a');
  const b = join(room, 'b');
  assert.notEqual(a.id, b.id);
  assert.notEqual(pos(room, a.id).x, pos(room, b.id).x);
  assert.deepEqual([a.resumed, a.restored], [false, false]);
});
test('room refuses players beyond capacity', () => {
  const { room } = setup(2);
  join(room, 'a');
  join(room, 'b');
  assert.deepEqual(room.join('c', 'C', null), { ok: false, code: 'room_full' });
});
test('names are sanitised', () => {
  assert.equal(sanitizeName('<b>Chix</b>  dev'), 'bChixb dev');
  assert.equal(sanitizeName('x'.repeat(40)), 'x'.repeat(16));
  assert.equal(sanitizeName('!!!'), null);
  assert.equal(sanitizeName(null), null);
});

test('inputs are simulated at real time, not at the rate they arrive', () => {
  const { room } = setup();
  const { id } = join(room);
  assert.ok(room.handleInputs(id, batch(1, 20)).ok);
  room.advance(FIXED_DT);
  assert.equal(room.ack(id), 1);
  room.advance(FIXED_DT * 4);
  assert.equal(room.ack(id), 5);
  assert.ok(Math.abs(spawnState(world, 0).z - pos(room, id).z - 5 * TUNING.runSpeed * FIXED_DT) < 0.01);
});
test('a burst of inputs cannot beat real time', () => {
  const { room } = setup();
  const { id } = join(room);
  let next = 1;
  for (let i = 0; i < 5; i++) {
    room.handleInputs(id, batch(next, 20));
    next += 20;
  }
  room.advance(0.1);
  const moved = spawnState(world, 0).z - pos(room, id).z;
  assert.ok(moved <= TUNING.runSpeed * (0.1 + FIXED_DT), `moved ${moved}`);
});
test('idle time cannot be banked beyond the cap', () => {
  const { room } = setup();
  const { id } = join(room);
  for (let i = 0; i < 100; i++) room.advance(0.1);
  room.handleInputs(id, batch(1, 20));
  room.advance(0.001);
  const moved = spawnState(world, 0).z - pos(room, id).z;
  assert.ok(moved <= TUNING.runSpeed * (BUDGET_CAP + FIXED_DT), `moved ${moved}`);
});
test('queue is capped and sequence numbers stay consistent', () => {
  const { room } = setup();
  const { id } = join(room);
  assert.ok(room.handleInputs(id, batch(1, 20)).ok);
  assert.deepEqual(room.handleInputs(id, batch(21, 20)), { ok: true, dropped: 20 + 20 - MAX_QUEUE });
  assert.equal(room.handleInputs(id, [cmd(41)]).ok, true);
});
test('repeated, out-of-order or non-increasing sequences are rejected whole', () => {
  const { room } = setup();
  const { id } = join(room);
  assert.ok(room.handleInputs(id, batch(1, 3)).ok);
  assert.equal(room.handleInputs(id, [cmd(3)]).ok, false);
  assert.equal(room.handleInputs(id, [cmd(2), cmd(5)]).ok, false);
  assert.equal(room.handleInputs(id, [cmd(5), cmd(4)]).ok, false);
  assert.equal(room.handleInputs(id, [cmd(4), cmd(5)]).ok, true);
});
test('unknown or disconnected players cannot send inputs', () => {
  const { room } = setup();
  assert.equal(room.handleInputs(99, [cmd(1)]).ok, false);
  const { id } = join(room);
  room.detach(id, 0);
  assert.equal(room.handleInputs(id, [cmd(1)]).ok, false);
});

test('disconnect hides the player, keeps their place, and rejoining resumes it', () => {
  const { room } = setup();
  const a = join(room, 'a');
  const b = join(room, 'b');
  room.handleInputs(a.id, batch(1, 10));
  for (let i = 0; i < 10; i++) room.advance(FIXED_DT);
  const before = pos(room, a.id);
  const left = room.detach(a.id, 100);
  assert.equal(left?.accountId, 'a');
  assert.deepEqual(room.snapshotPlayers().map((p) => p.id), [b.id]);
  for (let i = 0; i < 30; i++) room.advance(FIXED_DT);
  assert.deepEqual(pos(room, a.id), before);
  const back = join(room, 'a');
  assert.deepEqual([back.resumed, back.id], [true, a.id]);
  assert.equal(room.ack(a.id), 0);
  assert.ok(room.handleInputs(a.id, [cmd(1)]).ok);
  assert.equal(room.snapshotPlayers().length, 2);
});
test('grace period expiry removes the player, reports their final state, and a later join is fresh', () => {
  const { room, removed } = setup(4, 1000);
  const a = join(room, 'a');
  const finalState = room.detach(a.id, 0)!.state;
  assert.deepEqual(room.sweep(999), []);
  assert.deepEqual(removed, []);
  assert.deepEqual(room.sweep(1000), [a.id]);
  assert.deepEqual(removed, [{ accountId: 'a', state: finalState }]);
  const again = join(room, 'a');
  assert.equal(again.resumed, false);
});
test('removeAccount removes immediately and reports state; unknown accounts are ignored', () => {
  const { room, removed } = setup();
  join(room, 'a');
  assert.equal(room.removeAccount('a'), true);
  assert.equal(removed.length, 1);
  assert.equal(room.size, 0);
  assert.equal(room.removeAccount('a'), false);
});
test('entries includes disconnected players so they are saved too', () => {
  const { room } = setup();
  const a = join(room, 'a');
  join(room, 'b');
  room.detach(a.id, 0);
  assert.deepEqual(room.entries().map((e) => e.accountId).sort(), ['a', 'b']);
});

test('a valid saved position is restored; resuming ignores it', () => {
  const { room } = setup();
  const saved = { x: 5, y: 0, z: 5, facing: 1.5 };
  const a = join(room, 'a', 'Ada', saved);
  assert.equal(a.restored, true);
  assert.deepEqual([pos(room, a.id).x, pos(room, a.id).z, pos(room, a.id).facing], [5, 5, 1.5]);
  const again = join(room, 'a', 'Ada', { x: -9, y: 0, z: -9, facing: 0 });
  assert.deepEqual([again.resumed, again.restored, pos(room, a.id).x], [true, false, 5]);
});
test('an invalid saved position falls back to a spawn point', () => {
  const { room } = setup();
  const solid = world.blocks.find((b) => b.solid && b.base === 0)!;
  for (const bad of [
    { x: solid.x, y: 0, z: solid.z, facing: 0 }, // Inside a building.
    { x: 500, y: 0, z: 0, facing: 0 }, // Outside the world.
    { x: Number.NaN, y: 0, z: 0, facing: 0 },
    { x: 0, y: -5, z: 0, facing: 0 },
  ]) {
    const { room: r } = setup();
    const out = join(r, 'a', 'Ada', bad);
    assert.equal(out.restored, false, JSON.stringify(bad));
    assert.deepEqual([pos(r, out.id).x, pos(r, out.id).z], [spawnState(world, 0).x, spawnState(world, 0).z]);
  }
  assert.ok(room);
});

test('rooms are isolated, even for the same account', () => {
  const m = new RoomManager(world, { maxRooms: 2, maxPlayersPerRoom: 2, graceMs: 1000 });
  const a = m.join('alpha', 'acc', 'Ada', null);
  const b = m.join('beta', 'acc', 'Ada', null);
  assert.ok(a.ok && b.ok);
  assert.equal(b.resumed, false);
  a.room.handleInputs(a.id, batch(1, 5));
  m.advance(FIXED_DT);
  assert.equal(b.room.ack(b.id), 0);
  assert.equal(m.join('gamma', 'x', 'X', null).ok, false);
  assert.equal(m.entries().length, 2);
});
test('empty rooms are discarded, removals are reported, and a full room is not left behind', () => {
  const removals: string[] = [];
  const m = new RoomManager(world, { maxRooms: 1, maxPlayersPerRoom: 1, graceMs: 10, onRemove: (id) => removals.push(id) });
  const a = m.join('alpha', 'a', 'Ada', null);
  assert.ok(a.ok);
  assert.deepEqual(m.join('alpha', 'b', 'Bo', null), { ok: false, code: 'room_full' });
  a.room.detach(a.id, 0);
  m.sweep(100);
  assert.equal(m.roomCount, 0);
  assert.deepEqual(removals, ['a']);
  assert.ok(m.join('beta', 'c', 'Cy', null).ok);
});

test('token bucket allows a burst, then refills over time', () => {
  const b = new TokenBucket(3, 2);
  assert.deepEqual([b.take(0), b.take(0), b.take(0), b.take(0)], [true, true, true, false]);
  assert.equal(b.take(500), true);
  assert.equal(b.take(500), false);
  assert.equal(b.take(10_000), true);
});
