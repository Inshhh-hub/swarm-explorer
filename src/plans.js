// Saving buildings and maps as short text, and comparing two inspections.
import { N, FREE, WALL, at, W, H, makeWorld, worldFromCells, refreshDiscoverable } from './world.js';
import { indexThings } from './problems.js';

// "12.3#4 " means 12 floor cells, 3 wall cells, 4 unknown cells.
const SIGN = [' ', '.', '#'];
export function packMap(valueAt) {
  let text = '', run = 0, sign = null;
  for (let c = 0; c <= N; c++) {
    const next = c < N ? SIGN[valueAt(c)] : null;
    if (next === sign) { run++; continue; }
    if (sign !== null) text += run + sign;
    sign = next; run = 1;
  }
  return text;
}
export function unpackMap(text) {
  const cells = new Uint8Array(N);
  let c = 0;
  for (const [, count, sign] of text.matchAll(/(\d+)([ .#])/g)) {
    cells.fill(SIGN.indexOf(sign), c, Math.min(N, c + Number(count)));
    c += Number(count);
  }
  return cells;
}

export function planOf(world, seed) {
  if (world.kind !== 'scan') return { kind: world.kind, seed };
  const { name, metresPerCell, dock, hollow, measured } = world;
  return {
    kind: 'scan', name, metresPerCell, dock, hollow, measured, cells: packMap((c) => world.cells[c]),
    things: world.things.filter((t) => t.real).map(({ photo, ...t }) => t),
  };
}

// Builds the place again for the next inspection. In the built-in practice buildings
// time passes: cracks grow a little between visits, a new one turns up now and then,
// and whatever was marked as fixed is gone.
export function worldOf(plan, visits = 0, fixed = []) {
  if (plan.kind === 'scan') {
    const world = worldFromCells(unpackMap(plan.cells), plan);
    world.measured = plan.measured;
    world.things = (plan.things ?? []).filter((t) => !isFixed(t, fixed));
    indexThings(world);
    return world;
  }
  const world = makeWorld(plan.kind, plan.seed);
  let crack = 0;
  world.things = world.things.filter((thing) => {
    if (thing.type === 'crack') {
      const order = crack++;
      if (order >= 3 + visits) return false;                      // has not appeared yet
      thing.width += Math.max(0, visits - Math.max(0, order - 2)) * [2, 0, 1][order % 3];
      thing.detail = `About ${thing.width} mm wide`;
    }
    if (!isFixed(thing, fixed)) return true;
    if (thing.type === 'safety') { thing.missing = false; return true; }
    if (thing.type === 'blocked') for (const c of thing.cells) world.cells[c] = FREE;
    return false;
  });
  refreshDiscoverable(world);
  indexThings(world);
  return world;
}
const near = (a, b) => a.type === b.type && Math.hypot(a.x - b.x, a.y - b.y) < 2.5;
const isFixed = (thing, fixed) => fixed.some((f) => near(thing, f));

// What changed since last time? Problems are matched by kind and place.
export function changes(now, before) {
  if (!before) return { list: now.map((f) => ({ ...f, change: 'new' })), gone: [] };
  const left = before.filter((b) => !b.fixed_at), gone = new Set(before);
  const list = now.map((f) => {
    const old = left.find((b) => near(f, b));
    if (!old) return { ...f, change: 'new' };
    gone.delete(old);
    const grew = f.width && old.width ? f.width - old.width : 0;
    return { ...f, change: grew > 0.4 ? 'worse' : 'same', grew, before: old };
  });
  return { list, gone: [...gone] };
}
export const sameProblem = near;
