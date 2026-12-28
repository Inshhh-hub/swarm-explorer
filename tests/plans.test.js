import test from 'node:test';
import assert from 'node:assert/strict';
import { N, makeWorld, at, FREE } from '../src/world.js';
import { packMap, unpackMap, planOf, worldOf, changes } from '../src/plans.js';
import { Swarm, runToEnd } from '../src/swarm.js';

test('a map survives being saved and opened again', () => {
  const { cells } = makeWorld('rubble', 3);
  const text = packMap((c) => cells[c]);
  assert.ok(text.length < 9000, String(text.length));
  assert.deepEqual([...unpackMap(text)], [...cells]);
});

test('between visits cracks grow, new ones appear and fixed things are gone', () => {
  const plan = { kind: 'warehouse', seed: 1 };
  const cracks = (w) => w.things.filter((t) => t.type === 'crack');
  const first = worldOf(plan, 0), third = worldOf(plan, 2);
  assert.equal(cracks(first).length, 3);
  assert.equal(cracks(third).length, 5);
  assert.ok(cracks(third)[0].width > cracks(first)[0].width);
  const pile = first.things.find((t) => t.type === 'blocked');
  const repaired = worldOf(plan, 1, [pile]);
  assert.ok(!repaired.things.some((t) => t.type === 'blocked' && t.x === pile.x && t.y === pile.y));
  assert.ok(pile.cells.every((c) => repaired.cells[c] === FREE));
});

test('the history says what is new, worse, the same and gone', () => {
  const crack = (x, width) => ({ type: 'crack', x, y: 5, width });
  const { list, gone } = changes([crack(10, 7), crack(30, 4), crack(50, 3)], [crack(10, 5), crack(30.4, 4), crack(80, 2)]);
  assert.deepEqual(list.map((f) => f.change), ['worse', 'same', 'new']);
  assert.equal(gone.length, 1);
});

test('a real inspection found twice matches itself', () => {
  const run = (visits) => runToEnd(new Swarm(worldOf({ kind: 'offices', seed: 3 }, visits), {}), 300).findings;
  const { list, gone } = changes(run(1), run(0));
  assert.equal(gone.length, 0);
  assert.ok(list.some((f) => f.change === 'worse') && list.some((f) => f.change === 'new') && list.some((f) => f.change === 'same'));
});
