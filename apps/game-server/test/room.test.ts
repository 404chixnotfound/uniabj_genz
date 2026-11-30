import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorld } from '../../../packages/shared/src/world.ts';
import type { InputCmd } from '../../../packages/shared/src/protocol.ts';
import { FIXED_DT, TUNING, stepPlayer } from '../../../packages/game-core/src/movement.ts';
import { BUDGET_CAP, MAX_QUEUE, Room, RoomManager, sanitizeName, spawnState } from '../src/room.ts';
import { TokenBucket } from '../src/rate-limit.ts';
import fixture from '../../web/content/world.dev.json' with { type: 'json' };

const world = parseWorld(fixture);
const cmd = (seq: number, over: Partial<InputCmd> = {}): InputCmd => ({
  seq, strafe: 0, forward: 1, run: true, jump: false, yaw: 0, ...over,
});
const batch = (from: number, count: number) => Array.from({ length: count }, (_, i) => cmd(from + i));
const room = (max = 4, grace = 1000) => new Room('r', world, max, grace);
const join = (r: Room, name: string | null = null, token: string | null = null) => {
  const out = r.join(name, token);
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
test('players get distinct ids, tokens and spawn points', () => {
  const r = room();
  const a = join(r);
  const b = join(r);
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.token, b.token);
  assert.match(a.token, /^[0-9a-f]{32}$/);
  assert.notEqual(pos(r, a.id).x, pos(r, b.id).x);
});
test('room refuses players beyond capacity', () => {
  const r = room(2);
  join(r);
  join(r);
  assert.deepEqual(r.join(null, null), { ok: false, code: 'room_full' });
});
test('names are sanitised', () => {
  assert.equal(sanitizeName('<b>Chix</b>  dev'), 'bChixb dev');
  assert.equal(sanitizeName('x'.repeat(40)), 'x'.repeat(16));
  assert.equal(sanitizeName('!!!'), null);
  const r = room();
  assert.equal(pos(r, join(r, '???').id).name, 'Guest-1');
});

test('inputs are simulated at real time, not at the rate they arrive', () => {
  const r = room();
  const { id } = join(r);
  assert.ok(r.handleInputs(id, batch(1, 20)).ok);
  r.advance(FIXED_DT);
  assert.equal(r.ack(id), 1);
  r.advance(FIXED_DT * 4);
  assert.equal(r.ack(id), 5);
  const startZ = spawnState(world, 0).z;
  assert.ok(Math.abs(startZ - pos(r, id).z - 5 * TUNING.runSpeed * FIXED_DT) < 0.01);
});
test('a burst of inputs cannot beat real time', () => {
  const r = room();
  const { id } = join(r);
  let next = 1;
  for (let i = 0; i < 5; i++) {
    r.handleInputs(id, batch(next, 20));
    next += 20;
  }
  r.advance(0.1); // far fewer than the 100 sent inputs are allowed to run
  const moved = spawnState(world, 0).z - pos(r, id).z;
  assert.ok(moved <= TUNING.runSpeed * (0.1 + FIXED_DT), `moved ${moved}`);
});
test('idle time cannot be banked beyond the cap', () => {
  const r = room();
  const { id } = join(r);
  for (let i = 0; i < 100; i++) r.advance(0.1); // ten idle seconds
  r.handleInputs(id, batch(1, 20));
  r.advance(0.001);
  const moved = spawnState(world, 0).z - pos(r, id).z;
  assert.ok(moved <= TUNING.runSpeed * (BUDGET_CAP + FIXED_DT), `moved ${moved}`);
});
test('queue is capped and sequence numbers stay consistent', () => {
  const r = room();
  const { id } = join(r);
  const out = r.handleInputs(id, batch(1, 20));
  assert.ok(out.ok);
  const more = r.handleInputs(id, batch(21, 20));
  assert.deepEqual(more, { ok: true, dropped: 20 + 20 - MAX_QUEUE });
  assert.equal(r.handleInputs(id, [cmd(41)]).ok, true);
});
test('repeated, out-of-order or non-increasing sequences are rejected whole', () => {
  const r = room();
  const { id } = join(r);
  assert.ok(r.handleInputs(id, batch(1, 3)).ok);
  assert.equal(r.handleInputs(id, [cmd(3)]).ok, false);
  assert.equal(r.handleInputs(id, [cmd(2), cmd(5)]).ok, false);
  assert.equal(r.handleInputs(id, [cmd(5), cmd(4)]).ok, false);
  assert.equal(r.handleInputs(id, [cmd(4), cmd(5)]).ok, true);
});
test('unknown or disconnected players cannot send inputs', () => {
  const r = room();
  assert.equal(r.handleInputs(99, [cmd(1)]).ok, false);
  const { id } = join(r);
  r.detach(id, 0);
  assert.equal(r.handleInputs(id, [cmd(1)]).ok, false);
});

test('disconnect hides the player, keeps their place, and resume restores it', () => {
  const r = room();
  const a = join(r);
  const b = join(r);
  r.handleInputs(a.id, batch(1, 10));
  for (let i = 0; i < 10; i++) r.advance(FIXED_DT);
  const before = pos(r, a.id);
  r.detach(a.id, 100);
  assert.deepEqual(r.snapshotPlayers().map((p) => p.id), [b.id]);
  for (let i = 0; i < 30; i++) r.advance(FIXED_DT);
  assert.deepEqual(pos(r, a.id), before);
  const back = join(r, null, a.token);
  assert.equal(back.resumed, true);
  assert.equal(back.id, a.id);
  assert.equal(r.ack(a.id), 0);
  assert.ok(r.handleInputs(a.id, [cmd(1)]).ok); // numbering restarts
  assert.equal(r.snapshotPlayers().length, 2);
});
test('grace period expiry removes the player; the old token then gives a fresh player', () => {
  const r = room(4, 1000);
  const a = join(r);
  r.detach(a.id, 0);
  assert.deepEqual(r.sweep(999), []);
  assert.deepEqual(r.sweep(1000), [a.id]);
  const again = join(r, null, a.token);
  assert.equal(again.resumed, false);
  assert.notEqual(again.token, a.token);
});
test('a wrong token never resumes someone else', () => {
  const r = room();
  const a = join(r);
  r.detach(a.id, 0);
  const forged = join(r, null, 'f'.repeat(32));
  assert.equal(forged.resumed, false);
  assert.notEqual(forged.id, a.id);
});

test('rooms are isolated and tokens do not cross rooms', () => {
  const m = new RoomManager(world, { maxRooms: 2, maxPlayersPerRoom: 2, graceMs: 1000 });
  const a = m.join('alpha', null, null);
  assert.ok(a.ok);
  const b = m.join('beta', null, a.token);
  assert.ok(b.ok);
  assert.equal(b.resumed, false);
  a.room.handleInputs(a.id, batch(1, 5));
  m.advance(FIXED_DT);
  assert.equal(b.room.ack(b.id), 0);
  assert.deepEqual(b.room.snapshotPlayers().map((p) => p.id), [b.id]);
  assert.equal(m.join('gamma', null, null).ok, false);
});
test('empty rooms are discarded and a full room is not left behind', () => {
  const m = new RoomManager(world, { maxRooms: 1, maxPlayersPerRoom: 1, graceMs: 10 });
  const a = m.join('alpha', null, null);
  assert.ok(a.ok);
  assert.deepEqual(m.join('alpha', null, null), { ok: false, code: 'room_full' });
  a.room.detach(a.id, 0);
  m.sweep(100);
  assert.equal(m.roomCount, 0);
  assert.ok(m.join('beta', null, null).ok);
});

test('token bucket allows a burst, then refills over time', () => {
  const b = new TokenBucket(3, 2);
  assert.deepEqual([b.take(0), b.take(0), b.take(0), b.take(0)], [true, true, true, false]);
  assert.equal(b.take(500), true);
  assert.equal(b.take(500), false);
  assert.equal(b.take(10_000), true);
});
