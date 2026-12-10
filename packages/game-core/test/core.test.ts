import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorld, type Block, type World } from '../../shared/src/world.ts';
import { FIXED_DT, TUNING, isPositionFree, spawnPlayer, stepPlayer, type MoveInput, type PlayerState } from '../src/movement.ts';
import { cameraPosition } from '../src/camera.ts';
import { findInteractable } from '../src/interaction.ts';
import fixture from '../../../apps/web/content/world.dev.json' with { type: 'json' };

const block = (over: Partial<Block> = {}): Block => ({
  id: 'b', x: 0, z: -5, width: 4, depth: 1, height: 3, base: 0, color: [1, 1, 1], solid: true, ...over,
});
const world = (blocks: Block[] = []): World => ({
  version: 1, name: 't', provenance: 'fictional', halfSize: 20,
  spawn: { x: 0, z: 0, yaw: 0 }, blocks, interactables: [],
});
const idle: MoveInput = { strafe: 0, forward: 0, run: false, jump: false, cameraYaw: 0 };
function sim(w: World, input: Partial<MoveInput>, seconds: number, from = spawnPlayer(w)): PlayerState {
  let s = from;
  for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) s = stepPlayer(s, { ...idle, ...input }, w);
  return s;
}
const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('walk and run speed', () => {
  near(sim(world(), { forward: 1 }, 1).z, -TUNING.walkSpeed);
  near(sim(world(), { forward: 1, run: true }, 1).z, -TUNING.runSpeed);
});
test('diagonal and oversized input cannot exceed top speed', () => {
  const s = sim(world(), { forward: 100, strafe: 100, run: true }, 1);
  near(Math.hypot(s.x, s.z), TUNING.runSpeed);
});
test('non-finite input is ignored', () => {
  const s = sim(world(), { forward: NaN, strafe: Infinity, cameraYaw: NaN }, 1);
  assert.deepEqual([s.x, s.z], [0, 0]);
});
test('movement follows camera yaw', () => {
  const s = sim(world(), { forward: 1, cameraYaw: Math.PI / 2 }, 1);
  near(s.x, -TUNING.walkSpeed);
  near(s.z, 0);
});
test('solid blocks stop the player; non-solid do not', () => {
  near(sim(world([block()]), { forward: 1, run: true }, 2).z, -4.5 + TUNING.radius);
  assert.ok(sim(world([block({ solid: false })]), { forward: 1, run: true }, 2).z < -10);
});
test('world boundary holds', () => {
  near(sim(world(), { forward: 1, run: true }, 10).z, -(20 - TUNING.radius));
});
test('jump leaves ground, lands, and cannot double jump', () => {
  const up = sim(world(), { jump: true }, 0.25);
  assert.ok(up.y > 0.7 && !up.grounded);
  assert.ok(sim(world(), { jump: true }, 0.34).y < 1.1);
  const down = sim(world(), {}, 1, up);
  assert.equal(down.y, 0);
  assert.ok(down.grounded);
});
test('player can jump onto a low block and stand on it', () => {
  const w = world([block({ height: 0.6, depth: 4, z: -3 })]);
  let s = sim(w, { forward: 1, jump: true }, 0.5);
  s = sim(w, {}, 0.5, s);
  near(s.y, 0.6);
  assert.ok(s.grounded);
});
test('fixture room is enterable through its doorway', () => {
  const w = parseWorld(fixture);
  const start = { ...spawnPlayer(w), x: -18, z: -10 };
  const s = sim(w, { forward: 1 }, 3, start);
  assert.ok(s.z < -18, `stopped at z=${s.z}`);
});
test('spawn point is not inside a solid block', () => {
  const w = parseWorld(fixture);
  const s = sim(w, {}, 0.1);
  assert.deepEqual([s.x, s.y, s.z], [w.spawn.x, 0, w.spawn.z]);
});
test('camera keeps full distance when clear and pulls in at a wall', () => {
  near(cameraPosition([0, 1.5, 0], 0, 0, 6, [])[2], 6);
  near(cameraPosition([0, 1.5, 0], 0, 0, 6, [block({ z: 3 })])[2], 2.25);
});
test('camera never ends up inside a wall the player is touching', () => {
  // Wall face at z = TUNING.radius, directly behind a player at the origin.
  const wall = block({ z: TUNING.radius + 0.2, depth: 0.4 });
  const eye = cameraPosition([0, 1.6, 0], 0, 0.1, 6, [wall]);
  assert.ok(eye[2] < TUNING.radius, `camera at z=${eye[2]}`);
});
test('interaction picks the nearest in range', () => {
  const item = (id: string, x: number) => ({ id, x, z: 0, radius: 2, prompt: 'p', message: 'm' });
  assert.equal(findInteractable(0, 0, [item('far', 1.5), item('near', 0.5)])?.id, 'near');
  assert.equal(findInteractable(10, 0, [item('a', 0)]), null);
});

test('isPositionFree rejects blocks, boundary, bad numbers, and allows standing on top', () => {
  const w = world([block({ x: 0, z: 0, width: 4, depth: 4, height: 3 })]);
  assert.equal(isPositionFree(w, 5, 0, 5), true);
  assert.equal(isPositionFree(w, 0, 0, 0), false);
  assert.equal(isPositionFree(w, 0, 3, 0), true); // standing on the roof
  assert.equal(isPositionFree(w, 0, 1.5, 0), false);
  assert.equal(isPositionFree(w, 19.9, 0, 0), false); // outside the boundary
  assert.equal(isPositionFree(w, Number.NaN, 0, 0), false);
  assert.equal(isPositionFree(w, 5, -1, 5), false);
});
