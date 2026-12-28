import test from 'node:test';
import assert from 'node:assert/strict';
import { W, H, N, FREE, WALL, at, worldFromCells } from '../src/world.js';
import { readPlan, PICTURE, PIXELS } from '../src/plan-scan.js';
import { RoomScan, phoneRotation } from '../src/room-scan.js';
import { Swarm, runToEnd } from '../src/swarm.js';

const blank = (width, height, [r, g, b]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([r, g, b, 255], i * 4);
  return { data, width, height };
};
const box = (p, x0, y0, w, h, colour) => {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) p.data.set([...colour, 255], (y * p.width + x) * 4);
};

function drawPlan(paper, ink) {
  const p = blank(PICTURE.width, PICTURE.height, paper);
  const [w, h] = [600, 380], [x, y] = [80, 50];
  for (const r of [[x, y, w, 6], [x, y + h, w, 6], [x, y, 6, h], [x + w, y, 6, h + 6], [x + 300, y, 6, 150], [x + 300, y + 220, 6, 166]]) box(p, ...r, ink);
  for (let i = 0; i < 6; i++) box(p, x + 60 + i * 12, y + 100, 5, 14, ink);         // a word on the plan
  return p;
}

test('a drawn plan becomes walls, even with a shadow across the paper', () => {
  const p = drawPlan([240, 236, 228], [40, 40, 50]);
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const light = 0.55 + 0.45 * Math.min(1, Math.max(0, (x - 260) / 60));       // a soft edge, like a hand's shadow
    for (let k = 0; k < 3; k++) p.data[(y * p.width + x) * 4 + k] *= light;
  }
  const cells = readPlan(p);
  assert.equal(cells[at((80 + 303) / PIXELS | 0, 12)], WALL);        // the middle wall
  assert.equal(cells[at((80 + 303) / PIXELS | 0, 30)], FREE);        // its doorway
  assert.equal(cells[at(20, 20)], FREE);                              // the word is ignored
  const share = cells.reduce((s, c) => s + (c === WALL), 0) / N;
  assert.ok(share < 0.12, `only thin walls, got ${share}`);
});

test('white lines on a blueprint work too', () => {
  const cells = readPlan(drawPlan([20, 50, 110], [235, 240, 250]));
  assert.equal(cells[at((80 + 303) / PIXELS | 0, 12)], WALL);
  assert.equal(cells[at(30, 30)], FREE);
});

test('robots start inside the scanned building and map all of it', () => {
  const world = worldFromCells(readPlan(drawPlan([240, 236, 228], [40, 40, 50])));
  assert.ok(world.dock.x > 10 && world.dock.x < 84 && world.dock.y > 6 && world.dock.y < 53);
  assert.equal(world.things.length, 0);
  const swarm = runToEnd(new Swarm(world), 200);
  assert.ok(swarm.explored > 0.99);
});

test('a blank page is refused', () => {
  const cells = new Uint8Array(N).fill(WALL);
  assert.equal(worldFromCells(cells), null);
});

// Film a make-believe room: a 6 x 4 metre box with a cupboard, drawn by tracing
// a line from the phone through every pixel. Then see if the scan gets it back.
function film(room, turn, height, view, width = 60, tall = 100) {
  const picture = blank(width, tall, [0, 0, 0]);
  const focal = tall / 2 / Math.tan(view * Math.PI / 360);
  for (let row = 0; row < tall; row++) for (let col = 0; col < width; col++) {
    const v = [col + 0.5 - width / 2, tall / 2 - row - 0.5, -focal];
    const d = [0, 3, 6].map((r) => turn[r] * v[0] + turn[r + 1] * v[1] + turn[r + 2] * v[2]);
    let best = Infinity, colour = [250, 250, 250];
    if (d[2] < 0) { best = -height / d[2]; const [x, y] = [d[0] * best, d[1] * best]; const s = (Math.floor(x * 5) + Math.floor(y * 5)) % 2 ? 6 : 0; colour = [150 + s, 110 + s, 70 + s]; }
    for (const [x0, y0, x1, y1, c] of room) for (const [axis, plane] of [[0, x0], [0, x1], [1, y0], [1, y1]]) {
      const t = plane / d[axis];
      const other = d[1 - axis] * t, [lo, hi] = axis ? [x0, x1] : [y0, y1];
      if (t > 1e-6 && t < best && other >= lo && other <= hi && height + d[2] * t > 0 && height + d[2] * t < 2.4) { best = t; colour = c; }
    }
    picture.data.set([...colour, 255], (row * width + col) * 4);
  }
  return picture;
}

test('turning on the spot gives a map close to the real room', () => {
  const room = [[-2.5, -2, 3.5, 2, [225, 225, 220]], [1.5, 0.8, 3.5, 2, [90, 40, 40]]];
  const scan = new RoomScan({ height: 1.4, view: 66 });
  for (let a = 0; a < 360; a += 5) {
    const turn = phoneRotation(a, 65 + 3 * Math.sin(a), 2 * Math.cos(a));      // a slightly shaky hand
    scan.addFrame(film(room, turn, 1.4, 66), turn);
  }
  assert.ok(scan.ready);
  const { cells, metresPerCell, dock } = scan.toMap();
  const floor = cells.reduce((s, c) => s + (c === FREE), 0) * metresPerCell ** 2;
  assert.ok(Math.abs(floor - (24 - 2.4)) / 21.6 < 0.15, `floor is ${floor.toFixed(1)} m2, should be about 21.6`);
  const isWall = (x, y) => cells[at(Math.floor(dock.x + x / metresPerCell), Math.floor(dock.y - y / metresPerCell))] === WALL;
  assert.ok(!isWall(1.2, 0) && !isWall(-2, -1.5) && !isWall(3, 0));
  assert.ok(isWall(2.6, 1.5), 'the cupboard is there');
});
