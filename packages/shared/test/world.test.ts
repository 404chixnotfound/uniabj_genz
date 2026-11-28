import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorld } from '../src/world.ts';
import fixture from '../../../apps/web/content/world.dev.json' with { type: 'json' };

const copy = () => structuredClone(fixture) as any;

test('dev fixture is valid and labelled fictional', () => {
  assert.equal(parseWorld(fixture).provenance, 'fictional');
});
test('rejects bad dimensions, duplicate ids and unknown provenance', () => {
  const a = copy();
  a.blocks[0].width = -1;
  assert.throws(() => parseWorld(a), /width/);
  const b = copy();
  b.blocks[1].id = b.blocks[0].id;
  assert.throws(() => parseWorld(b), /duplicate/);
  const c = copy();
  c.provenance = 'accurate';
  assert.throws(() => parseWorld(c), /provenance/);
});
