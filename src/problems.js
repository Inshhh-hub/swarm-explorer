// Things that are wrong with a building, for the robots to find.
//
// Cracks, blocked paths and missing safety gear are made up by this file, so the
// robots have something to practise on. Hidden rooms are different: robots work
// those out for themselves, from the shape of the map (see findHiddenRooms).
import { W, H, N, FREE, WALL, at, refreshDiscoverable } from './world.js';
import { valueOf } from './mapping.js';

export const PROBLEMS = {
  blocked: { name: 'Blocked path', plural: 'Blocked paths' },
  safety: { name: 'Missing safety gear', plural: 'Missing safety gear' },
  crack: { name: 'Crack in a wall', plural: 'Cracks in walls' },
  hidden: { name: 'Hidden room', plural: 'Hidden rooms' },
};
const GEAR = ['Fire extinguisher', 'Exit sign', 'First aid box'];
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function addProblems(world, random) {
  world.things = [];
  if (world.hollow) for (let i = 0; i < 2; i++) sealRoom(world, random);
  for (let i = 0; i < 3; i++) blockPath(world, random);
  refreshDiscoverable(world);

  // Everything else hangs on a wall that robots can get to.
  const spots = wallSpots(world, random);
  const used = [];
  const take = (gap) => {
    const i = spots.findIndex((s) => used.every((u) => Math.hypot(u.x - s.x, u.y - s.y) > gap));
    if (i < 0) return null;
    used.push(spots[i]);
    return spots.splice(i, 1)[0];
  };
  for (let i = 0; i < 9; i++) {
    const spot = take(12);
    if (!spot) break;
    // One in three is missing from its bracket.
    world.things.push({ type: 'safety', missing: i % 3 === 0, detail: GEAR[(i / 3 + i | 0) % 3], ...spot, cells: [at(spot.x, spot.y)] });
  }
  for (let i = 0; i < 5; i++) {
    const spot = take(7);
    if (!spot) break;
    const along = spot.nx ? W : 1;               // run along the face of the wall
    const c = at(spot.x, spot.y);
    const cells = [c - along, c, c + along].filter((n) => world.cells[n] === WALL);
    const width = 3 + Math.floor(random() * 6);
    world.things.push({ type: 'crack', width, detail: `About ${width} mm wide`, ...spot, cells });
  }
  indexThings(world);
}

export function indexThings(world) {
  world.thingAt = new Int16Array(N);
  world.things.forEach((thing, i) => { for (const c of thing.cells) world.thingAt[c] = i + 1; });
}

// What should people fix first? A score from 0 to 100 from two simple questions:
// how bad is this kind of problem, and how close is it to the way in, where the
// most people pass. These are our own rules of thumb, not a safety standard.
export function priorityOf(problem, world) {
  const how = {
    blocked: 68,
    safety: { 'Fire extinguisher': 72, 'Exit sign': 66, 'First aid box': 52 }[problem.detail] ?? 60,
    crack: 26 + 6 * (problem.width ?? 4),
    hidden: 20,
  }[problem.type];
  const away = Math.hypot(problem.x - world.dock.x, problem.y - world.dock.y) / Math.hypot(W, H);
  const score = Math.round(Math.min(100, how + 24 * (1 - away)));
  return { score, level: score >= 80 ? 'Fix first' : score >= 60 ? 'Fix soon' : 'Keep an eye on it' };
}

function clear(world, x0, y0, w, h) {
  const { dock, cells } = world;
  if (x0 < 1 || y0 < 1 || x0 + w >= W || y0 + h >= H) return false;
  if (x0 - 4 < dock.x && dock.x < x0 + w + 4 && y0 - 4 < dock.y && dock.y < y0 + h + 4) return false;
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++)
    if (cells[at(x, y)] !== FREE || !world.discoverable[at(x, y)]) return false;
  return true;
}

// A small room with four walls and no door.
function sealRoom(world, random) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const w = 6 + Math.floor(random() * 3), h = 5 + Math.floor(random() * 2);
    const x = Math.floor(random() * W), y = Math.floor(random() * H);
    if (!clear(world, x - 2, y - 2, w + 4, h + 4)) continue;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++)
      if (!i || !j || i === w - 1 || j === h - 1) world.cells[at(x + i, y + j)] = WALL;
    return;
  }
}

// Debris that closes a gap between two walls. If it would cut off a big part of
// the building, it is taken away again and another gap is tried.
function blockPath(world, random) {
  const before = world.total;
  for (let attempt = 0; attempt < 600; attempt++) {
    const x = 3 + Math.floor(random() * (W - 6)), y = 3 + Math.floor(random() * (H - 6));
    if (!clear(world, x, y, 1, 1)) continue;
    const [dx, dy] = random() > 0.5 ? [1, 0] : [0, 1];
    const gap = [at(x, y)];
    for (const side of [1, -1])
      for (let i = 1; i < 6 && world.cells[at(x + dx * i * side, y + dy * i * side)] === FREE; i++)
        gap.push(at(x + dx * i * side, y + dy * i * side));
    if (gap.length > 4) continue;
    const pile = gap.flatMap((c) => [c, c + (dx ? W : 1)]).filter((c) => world.cells[c] === FREE);
    for (const c of pile) world.cells[c] = WALL;
    refreshDiscoverable(world);
    if (world.total < before * 0.93) {
      for (const c of pile) world.cells[c] = FREE;
      refreshDiscoverable(world);
      continue;
    }
    world.things.push({ type: 'blocked', detail: 'Debris across the way through', x, y, cells: pile });
    return;
  }
}

function wallSpots(world, random) {
  const debris = new Set(world.things.flatMap((t) => t.cells));
  const spots = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = at(x, y);
    if (world.cells[c] !== WALL || debris.has(c)) continue;
    for (const [nx, ny] of SIDES) {
      const fx = x + nx, fy = y + ny;
      if (fx < 1 || fy < 1 || fx >= W - 1 || fy >= H - 1) continue;
      if (world.cells[at(fx, fy)] === FREE && world.discoverable[at(fx, fy)]) { spots.push({ x, y, nx, ny }); break; }
    }
  }
  for (let i = spots.length - 1; i > 0; i--) {   // shuffle
    const j = Math.floor(random() * (i + 1));
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  return spots;
}

// A hidden room is an unmapped area with walls on every side. Robots never see
// inside, but once they have mapped all the way round it, they know it is there.
export function findHiddenRooms(map) {
  const seen = new Uint8Array(N);
  const rooms = [];
  for (let start = 0; start < N; start++) {
    if (seen[start] || map[start]) continue;
    const cells = [start];
    let closed = true, x0 = W, x1 = 0, y0 = H, y1 = 0;
    seen[start] = 1;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i], x = c % W, y = (c / W) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      if (!x || !y || x === W - 1 || y === H - 1) { closed = false; continue; }
      for (const n of [c - 1, c + 1, c - W, c + W]) {
        if (!map[n]) { if (!seen[n]) { seen[n] = 1; cells.push(n); } }
        else if (valueOf(map[n]) === FREE) closed = false;
      }
    }
    if (closed && cells.length >= 9 && holdsRoom(map, cells))
      rooms.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, size: cells.length, key: `hidden-${start}` });
  }
  return rooms;
}

// The inside of a shelf or a thick wall is unmapped too, but it is thin.
// A real room has a clear square of at least three by three cells.
function holdsRoom(map, cells) {
  return cells.some((c) => [0, 1, 2].every((dy) => [0, 1, 2].every((dx) => map[c + dy * W + dx] === 0)));
}
