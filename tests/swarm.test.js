import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, MAPS, W, H, N, FREE, WALL, at } from '../src/world.js';
import { newMap, encode, valueOf, mergeInto } from '../src/mapping.js';
import { scan } from '../src/sensing.js';
import { findFrontiers, isFrontier } from '../src/frontiers.js';
import { groundOf, searchFrom, pathTo } from '../src/planner.js';
import { priorityOf } from '../src/problems.js';
import { Swarm, runToEnd } from '../src/swarm.js';

const same = (a, b) => assert.deepEqual([...a], [...b]);

test('the same seed always builds the same map', () => {
  for (const kind of Object.keys(MAPS)) same(makeWorld(kind, 5).cells, makeWorld(kind, 5).cells);
});

test('every map leaves most of the floor reachable', () => {
  for (const kind of Object.keys(MAPS)) for (let seed = 1; seed <= 20; seed++)
    assert.ok(makeWorld(kind, seed).total > N * 0.6, `${kind} ${seed}`);
});

test('merging maps gives the same answer in any order, and twice changes nothing', () => {
  const a = newMap(), b = newMap();
  a[1] = encode(5, FREE); b[1] = encode(9, WALL);   // b saw it later
  a[2] = encode(7, WALL);                           // only a saw it
  const ab = a.slice(), ba = b.slice();
  mergeInto(ab, b); mergeInto(ba, a);
  same(ab, ba);
  const again = ab.slice(); mergeInto(again, b);
  same(again, ab);
  assert.equal(valueOf(ab[1]), WALL);
});

test('lidar cannot see through walls', () => {
  const world = makeWorld('empty', 1);
  for (let y = 0; y < H; y++) world.cells[at(20, y)] = WALL;
  const robot = { map: newMap(), seen: new Uint8Array(N), checked: new Uint8Array(N), trust: new Uint8Array(N), found: new Map(), sensor: 10, camera: 5, x: 15.5, y: 30.5 };
  scan(world, robot, 1);
  assert.equal(valueOf(robot.map[at(18, 30)]), FREE);
  assert.equal(valueOf(robot.map[at(20, 30)]), WALL);
  for (let x = 21; x < W; x++) assert.equal(robot.map[at(x, 30)], 0);
});

test('every frontier cell is free floor next to the unknown', () => {
  const swarm = new Swarm(makeWorld('offices', 2), { robots: 6 });
  for (let i = 0; i < 100; i++) swarm.step();
  const pieces = findFrontiers(swarm.teamMap);
  assert.ok(pieces.length > 0);
  for (const p of pieces) for (const c of p.cells) assert.ok(isFrontier(swarm.teamMap, c));
});

test('paths are connected, stay on known floor and are the shortest', () => {
  const map = newMap().fill(encode(1, FREE));
  for (let i = 0; i < N; i++) if (i % W === 0 || i % W === W - 1 || i < W || i >= N - W) map[i] = encode(1, WALL);
  for (let y = 1; y < 40; y++) map[at(30, y)] = encode(1, WALL);
  const search = searchFrom(groundOf(map), at(20, 20));
  const path = pathTo(search, at(40, 20));
  assert.equal(path[0], at(20, 20));
  assert.equal(path.at(-1), at(40, 20));
  for (let i = 0; i < path.length; i++) {
    assert.equal(valueOf(map[path[i]]), FREE);
    if (i) assert.ok(Math.max(Math.abs(path[i] % W - path[i - 1] % W), Math.abs((path[i] / W | 0) - (path[i - 1] / W | 0))) === 1);
  }
  assert.equal(search.dist[at(20, 25)], 50);          // 5 straight steps
  assert.equal(search.dist[at(23, 23)], 42);          // 3 diagonal steps
});

test('robots never drive into a wall', () => {
  for (const strategy of ['teamwork', 'nearest', 'wander']) {
    const swarm = new Swarm(makeWorld('rubble', 3), { strategy });
    for (let i = 0; i < 600 && !swarm.done; i++) {
      swarm.step();
      for (const r of swarm.robots) assert.equal(swarm.world.cells[at(r.x | 0, r.y | 0)], FREE);
    }
  }
});

test('teamwork finishes every kind of map', () => {
  for (const kind of Object.keys(MAPS)) for (const seed of [1, 2, 3]) {
    const swarm = runToEnd(new Swarm(makeWorld(kind, seed), { seed }), 600);
    assert.ok(swarm.explored > 0.99, `${kind} ${seed}: ${swarm.explored}`);
  }
});

test('with the radio off, robots keep separate maps', () => {
  const swarm = new Swarm(makeWorld('warehouse', 1), { robots: 5, radio: 0 });
  for (let i = 0; i < 200; i++) swarm.step();
  assert.equal(swarm.links.length, 0);
  assert.notDeepEqual([...swarm.robots[0].map], [...swarm.robots[1].map]);
});

test('the swarm still finishes when half the robots break', () => {
  const swarm = new Swarm(makeWorld('offices', 1), {});
  for (let i = 0; i < 120; i++) swarm.step();
  swarm.robots.slice(0, 10).forEach((r) => swarm.breakRobot(r));
  runToEnd(swarm, 900);
  assert.equal(swarm.working.length, 10);
  assert.ok(swarm.explored > 0.99, String(swarm.explored));
});

test('a wall painted mid-run is noticed and driven around', () => {
  const swarm = new Swarm(makeWorld('empty', 1), {});
  for (let i = 0; i < 60; i++) swarm.step();
  for (let y = 1; y < H - 5; y++) swarm.paint(60, y, WALL);
  swarm.repaired();
  runToEnd(swarm, 600);
  assert.ok(swarm.explored > 0.99, String(swarm.explored));
});


test('robots go back and check a spot when asked', () => {
  const swarm = runToEnd(new Swarm(makeWorld('warehouse', 1), {}), 300);
  assert.ok(swarm.done);
  swarm.askFor(60, 30);
  assert.ok(!swarm.done);
  assert.equal(swarm.robots[0].trust[at(60, 30)], 0);
  runToEnd(swarm, 600);
  assert.ok(swarm.done && swarm.sure > 0.99);
});

test('robots on battery power charge in time and finish', () => {
  for (const map of ['warehouse', 'offices', 'rubble']) {
    const swarm = runToEnd(new Swarm(makeWorld(map, 4), { batteries: true, robots: 8 }), 900);
    assert.equal(swarm.working.length, 8, map);
    assert.ok(swarm.explored > 0.99, `${map} ${swarm.explored}`);
  }
});

test('scouts and inspectors together find every practice problem', () => {
  const world = makeWorld('warehouse', 2);
  const swarm = runToEnd(new Swarm(world, { mixed: true }), 900);
  const hidden = world.things.filter((t) => t.type !== 'safety' || t.missing).length;
  assert.equal(swarm.findings.filter((f) => f.type !== 'hidden').length, hidden);
});

test('a wide crack by the door matters more than a thin one far away', () => {
  const world = makeWorld('warehouse', 1), { dock } = world;
  const near = priorityOf({ type: 'crack', width: 8, x: dock.x, y: dock.y }, world);
  const far = priorityOf({ type: 'crack', width: 3, x: W - 2, y: 1 }, world);
  assert.ok(near.score > far.score);
  assert.equal(near.level, 'Fix first');
});
