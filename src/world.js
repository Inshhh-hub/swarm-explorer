// The real world the robots are dropped into. Robots never read this directly:
// they only learn about it through their sensors (see sensing.js).
import { makeRandom } from './random.js';
import { addProblems, indexThings } from './problems.js';

export const W = 96;             // cells across
export const H = 60;             // cells down
export const N = W * H;
export const METRES_PER_CELL = 0.5;

export const FREE = 1;
export const WALL = 2;           // 0 is kept for "unknown" in the robots' maps

export const MAPS = {
  warehouse: 'Warehouse',
  offices: 'Offices',
  cave: 'Cave',
  rubble: 'Collapsed building',
  empty: 'Empty floor',
};

export const at = (x, y) => y * W + x;

export function makeWorld(kind = 'warehouse', seed = 1) {
  const random = makeRandom(seed * 7919 + 17);
  const cells = new Uint8Array(N).fill(FREE);
  const dock = { x: 5, y: H - 6 };   // where the robots start

  ({ warehouse, offices, cave, rubble, empty: () => {} })[kind](cells, random);

  // A clear floor around the dock.
  rect(cells, dock.x - 3, dock.y - 4, 10, 8, FREE);
  return finish({ kind, seed, name: MAPS[kind], cells, dock, hollow: kind !== 'cave' }, random, true);
}

// A world made from a real place: a scanned floor plan or a filmed room.
export function worldFromCells(cells, { name = 'Your place', metresPerCell = METRES_PER_CELL, dock = null, hollow = true, problems = false, seed = 1 } = {}) {
  const world = { kind: 'scan', seed, name, cells: cells.slice(), dock, hollow, metresPerCell };
  addOuterWall(world.cells);
  world.dock = dock ?? bestStart(world.cells);
  return world.dock ? finish(world, makeRandom(seed * 7919 + 17), problems) : null;
}

function finish(world, random, problems) {
  world.metresPerCell ??= METRES_PER_CELL;
  addOuterWall(world.cells);
  world.things = [];
  refreshDiscoverable(world);
  if (problems) addProblems(world, random); else indexThings(world);
  return world;
}

function addOuterWall(cells) {
  for (let x = 0; x < W; x++) cells[at(x, 0)] = cells[at(x, H - 1)] = WALL;
  for (let y = 0; y < H; y++) cells[at(0, y)] = cells[at(W - 1, y)] = WALL;
}

// Where should the robots start on a scanned map? In the biggest open area that
// is not just the paper around the building, as far from the walls as possible.
function bestStart(cells) {
  const area = new Int32Array(N).fill(-1);
  const areas = [];
  for (let start = 0; start < N; start++) {
    if (cells[start] === WALL || area[start] >= 0) continue;
    const list = [start];
    let outside = false;
    area[start] = areas.length;
    for (let i = 0; i < list.length; i++) {
      const c = list[i], x = c % W, y = (c / W) | 0;
      if (x === 1 || y === 1 || x === W - 2 || y === H - 2) outside = true;
      for (const n of [c - 1, c + 1, c - W, c + W])
        if (cells[n] !== WALL && area[n] < 0) { area[n] = areas.length; list.push(n); }
    }
    areas.push({ list, outside });
  }
  if (!areas.length) return null;
  const biggest = (group) => group.reduce((a, b) => (b.list.length > (a?.list.length ?? 0) ? b : a), null);
  const inside = biggest(areas.filter((a) => !a.outside));
  const chosen = inside && inside.list.length > N * 0.06 ? inside : biggest(areas);
  if (chosen.list.length < 60) return null;

  let best = null, bestGap = -1;
  for (const c of chosen.list) {
    const x = c % W, y = (c / W) | 0;
    let gap = 1;
    while (gap < 6 && roomFor(cells, x, y, gap)) gap++;
    if (gap > bestGap) { bestGap = gap; best = { x, y }; }
  }
  return best;
}

function roomFor(cells, x, y, gap) {
  for (let dy = -gap; dy <= gap; dy++) for (let dx = -gap; dx <= gap; dx++) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H || cells[at(nx, ny)] === WALL) return false;
  }
  return true;
}

// Which cells could ever be seen? Everything reachable from the dock, plus the
// walls around it. "Explored 100%" is measured against this, so sealed rooms
// do not count against the robots.
export function refreshDiscoverable(world) {
  const { cells, dock } = world;
  const seen = new Uint8Array(N);
  const stack = [at(dock.x, dock.y)];
  seen[stack[0]] = 1;
  while (stack.length) {
    const c = stack.pop();
    const x = c % W, y = (c / W) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = at(nx, ny);
      if (seen[n]) continue;
      if (cells[n] === WALL) { seen[n] = 1; continue; }
      if (dx && dy) continue;          // robots do not squeeze through diagonal gaps
      seen[n] = 1;
      stack.push(n);
    }
  }
  world.discoverable = seen;
  world.total = seen.reduce((sum, v) => sum + v, 0);
  // Wall faces a robot could look at up close.
  world.isFace = new Uint8Array(N);
  world.faces = 0;
  for (let c = 0; c < N; c++) if (seen[c] && isFace(cells, seen, c)) { world.isFace[c] = 1; world.faces++; }
}

function isFace(cells, seen, c) {
  if (cells[c] !== WALL) return false;
  for (const n of [c - 1, c + 1, c - W, c + W])
    if (n >= 0 && n < N && seen[n] && cells[n] === FREE && Math.abs(n % W - c % W) <= 1) return true;
  return false;
}

function rect(cells, x0, y0, w, h, value) {
  for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++)
    for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) cells[at(x, y)] = value;
}

function warehouse(cells, random) {
  // Rows of shelving with aisles between them, and some bays left empty.
  for (let y = 7; y < H - 12; y += 7) {
    let x = 7;
    while (x < 68) {
      const length = 7 + Math.floor(random() * 7);
      if (random() > 0.12) rect(cells, x, y, Math.min(length, 68 - x), 3, WALL);
      x += length + 4;
    }
  }
  // A strip of side rooms on the right, each with one door.
  rect(cells, 74, 0, 1, H, WALL);
  for (let y = 0; y < H; y += 12) {
    rect(cells, 74, y, W - 74, 1, WALL);
    rect(cells, 74, y + 4 + Math.floor(random() * 4), 1, 3, FREE);
    if (random() > 0.4) rect(cells, 82 + Math.floor(random() * 6), y + 5, 4, 3, WALL);
  }
}

function offices(cells, random) {
  // Keep cutting the floor into smaller rooms, leaving a door in every new wall.
  (function split(x, y, w, h, depth) {
    const wide = w > h * 1.2 ? true : h > w * 1.2 ? false : random() > 0.5;
    if ((wide ? w : h) < 17 || depth > 6) return;
    const cut = Math.floor((wide ? w : h) * (0.35 + random() * 0.3));
    if (wide) {
      rect(cells, x + cut, y, 1, h, WALL);
      for (const door of doors(h)) rect(cells, x + cut, y + door, 1, 3, FREE);
      split(x, y, cut, h, depth + 1);
      split(x + cut + 1, y, w - cut - 1, h, depth + 1);
    } else {
      rect(cells, x, y + cut, w, 1, WALL);
      for (const door of doors(w)) rect(cells, x + door, y + cut, 3, 1, FREE);
      split(x, y, w, cut, depth + 1);
      split(x, y + cut + 1, w, h - cut - 1, depth + 1);
    }
  })(1, 1, W - 2, H - 2, 0);

  function doors(length) {
    const spots = [2 + Math.floor(random() * Math.max(1, length / 2 - 5))];
    if (length > 26) spots.push(Math.floor(length / 2 + random() * (length / 2 - 5)));
    return spots;
  }
}

function cave(cells, random) {
  // Cellular automaton: start with noise, then let every cell copy its neighbours.
  for (let i = 0; i < N; i++) cells[i] = random() < 0.43 ? WALL : FREE;
  for (let pass = 0; pass < 6; pass++) {
    const old = cells.slice();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let walls = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || old[at(nx, ny)] === WALL) walls++;
      }
      cells[at(x, y)] = walls >= 5 ? WALL : FREE;
    }
  }
  // Join the pockets with a few winding tunnels so most of the cave is reachable.
  for (let t = 0; t < 7; t++) {
    let x = 5, y = H - 6;
    const gx = 8 + random() * (W - 16), gy = 6 + random() * (H - 12);
    for (let step = 0; step < 400 && Math.hypot(gx - x, gy - y) > 2; step++) {
      const angle = Math.atan2(gy - y, gx - x) + (random() - 0.5) * 2.6;
      x += Math.cos(angle); y += Math.sin(angle);
      rect(cells, Math.round(x) - 1, Math.round(y) - 1, 3, 3, FREE);
    }
  }
}

function rubble(cells, random) {
  offices(cells, random);
  for (let i = 0; i < 26; i++)       // walls that have fallen open
    rect(cells, 2 + random() * (W - 8) | 0, 2 + random() * (H - 8) | 0, 5, 4, FREE);
  for (let i = 0; i < 80; i++) {     // debris on the floor
    const x = 2 + random() * (W - 6) | 0, y = 2 + random() * (H - 6) | 0;
    rect(cells, x, y, 1 + random() * 3 | 0, 1 + random() * 2 | 0, WALL);
  }
}
