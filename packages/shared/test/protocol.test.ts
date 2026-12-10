import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, parseClientMessage, parseServerMessage } from '../src/protocol.ts';

const input = (seq: number, over: Record<string, unknown> = {}) => ({
  seq, strafe: 0, forward: 1, run: false, jump: false, yaw: 0, ...over,
});
const send = (inputs: unknown[]) => parseClientMessage(JSON.stringify({ t: 'input', inputs }));
const player = { id: 1, name: 'A', x: 0, y: 0, z: 0, vy: 0, facing: 0, grounded: true };

test('accepts a valid hello and applies defaults', () => {
  const r = parseClientMessage('{"t":"hello","v":2,"session":"v1.abc.123.sig"}');
  assert.deepEqual(r, { ok: true, value: { t: 'hello', v: 2, room: 'main', name: null, session: 'v1.abc.123.sig' } });
});
test('rejects bad hello fields', () => {
  for (const hello of [
    { t: 'hello', v: 1.5, session: 's' },
    { t: 'hello', v: 2 },
    { t: 'hello', v: 2, session: '' },
    { t: 'hello', v: 2, session: 'has space' },
    { t: 'hello', v: 2, session: 's'.repeat(201) },
    { t: 'hello', v: 2, session: 5 },
    { t: 'hello', v: 2, session: 's', room: 'Bad Room!' },
    { t: 'hello', v: 2, session: 's', name: 'x'.repeat(65) },
    { t: 'hello', v: 2, session: 's', name: 5 },
  ]) assert.equal(parseClientMessage(JSON.stringify(hello)).ok, false, JSON.stringify(hello));
});
test('rejects garbage, unknown types and non-objects', () => {
  for (const raw of ['', 'nope', '[]', 'null', '5', '{"t":"teleport"}', '{}']) {
    assert.equal(parseClientMessage(raw).ok, false, raw);
  }
});
test('accepts valid inputs', () => {
  assert.equal(send([input(1), input(2, { run: true, jump: true, yaw: -3.1 })]).ok, true);
});
test('rejects out-of-range, non-finite and wrongly typed inputs', () => {
  for (const bad of [
    input(1, { forward: 1.01 }), input(1, { strafe: -2 }), input(1, { yaw: 1001 }),
    input(0), input(1.5), input(1, { run: 1 }), input(1, { jump: 'yes' }), input(1, { forward: null }),
  ]) assert.equal(send([bad]).ok, false, JSON.stringify(bad));
  assert.equal(parseClientMessage('{"t":"input","inputs":[{"seq":1,"strafe":1e999,"forward":0,"run":false,"jump":false,"yaw":0}]}').ok, false);
});
test('rejects empty and oversized input batches', () => {
  assert.equal(send([]).ok, false);
  const many = Array.from({ length: LIMITS.maxInputsPerMessage + 1 }, (_, i) => input(i + 1));
  assert.equal(send(many).ok, false);
  assert.equal(send(many.slice(0, LIMITS.maxInputsPerMessage)).ok, true);
});
test('server messages are validated too', () => {
  assert.equal(parseServerMessage(JSON.stringify({ t: 'snap', tick: 3, ack: 2, players: [player] })).ok, true);
  assert.equal(parseServerMessage(JSON.stringify({ t: 'snap', tick: 3, ack: 2, players: [{ ...player, x: 'far' }] })).ok, false);
  assert.equal(parseServerMessage(JSON.stringify({ t: 'error', code: 'room_full', message: 'Full' })).ok, true);
  assert.equal(parseServerMessage(JSON.stringify({ t: 'error', code: 'made_up', message: 'x' })).ok, false);
  assert.equal(parseServerMessage('{"t":"welcome"}').ok, false);
});
