import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorld } from '../../shared/src/world.ts';
import { spawnPlayer, stepPlayer } from '../src/movement.ts';
import { Predictor, type PendingInput } from '../src/prediction.ts';
import { sampleTrack, type TrackSample } from '../src/interpolation.ts';
import fixture from '../../../apps/web/content/world.dev.json' with { type: 'json' };

const world = parseWorld(fixture);
const move = (i: number) => ({ strafe: 0, forward: 1, run: true, jump: i === 30, cameraYaw: 0.3 });

function predictorWith(count: number) {
  const p = new Predictor(world, spawnPlayer(world));
  const sent: PendingInput[] = [];
  for (let i = 0; i < count; i++) sent.push(p.apply(move(i)));
  return { p, sent };
}
function serverAfter(sent: PendingInput[], n: number) {
  let s = spawnPlayer(world);
  for (const c of sent.slice(0, n)) s = stepPlayer(s, c, world);
  return s;
}

test('no correction when the server agrees; acknowledged inputs are dropped', () => {
  const { p, sent } = predictorWith(120);
  const before = p.state;
  assert.equal(p.reconcile(serverAfter(sent, 80), 80), false);
  assert.deepEqual(p.state, before);
  assert.equal(p.pendingCount, 40);
});
test('corrects to server state plus replay when the server disagrees', () => {
  const { p, sent } = predictorWith(120);
  const server = { ...serverAfter(sent, 80), x: 5 };
  let expected = server;
  for (const c of sent.slice(80)) expected = stepPlayer(expected, c, world);
  assert.equal(p.reconcile(server, 80), true);
  assert.deepEqual(p.state, expected);
});
test('small differences are tolerated', () => {
  const { p, sent } = predictorWith(60);
  const server = serverAfter(sent, 40);
  assert.equal(p.reconcile({ ...server, x: server.x + 0.001 }, 40), false);
});
test('reset restarts numbering and clears pending inputs', () => {
  const { p } = predictorWith(10);
  p.reset(spawnPlayer(world));
  assert.equal(p.pendingCount, 0);
  assert.equal(p.apply(move(0)).seq, 1);
});
test('pending inputs are capped when the server never answers', () => {
  const { p } = predictorWith(2000);
  assert.ok(p.pendingCount <= 600);
});

const track: TrackSample[] = [
  { t: 0, x: 0, y: 0, z: 0, facing: 0 },
  { t: 100, x: 10, y: 2, z: -10, facing: Math.PI / 2 },
];
test('interpolates between samples and holds at the ends', () => {
  const mid = sampleTrack(track, 50)!;
  assert.deepEqual([mid.x, mid.y, mid.z], [5, 1, -5]);
  assert.equal(sampleTrack(track, -50)!.x, 0);
  assert.equal(sampleTrack(track, 500)!.x, 10);
  assert.equal(sampleTrack([], 5), null);
});
test('facing turns the short way round', () => {
  const wrap = sampleTrack([{ t: 0, x: 0, y: 0, z: 0, facing: 3 }, { t: 1, x: 0, y: 0, z: 0, facing: -3 }], 0.5)!;
  assert.ok(Math.abs(Math.abs(wrap.facing) - Math.PI) < 0.2, `facing ${wrap.facing}`);
});
