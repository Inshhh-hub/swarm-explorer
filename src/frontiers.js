// Frontier detection. A frontier is a known free cell that touches an unknown
// cell: the edge of the map so far. Drive to a frontier and you are guaranteed
// to see something new. (Yamauchi, 1997.)
import { W, H, N, FREE, WALL } from './world.js';
import { valueOf } from './mapping.js';
import { SHAKY } from './sensing.js';

const NEAR = [-1, 1, -W, W];
const AROUND = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1];
const MAX_PIECE = 14;   // long edges are cut into pieces so several robots can share them

export function isFrontier(map, c) {
  if (valueOf(map[c]) !== FREE) return false;
  for (const d of NEAR) if (map[c + d] === 0) return true;
  return false;
}

// Returns a list of { cell, cells, size, x, y }, one per piece of frontier.
export const findFrontiers = (map) => pieces((c) => isFrontier(map, c), 'edge');

// Floor next to a wall that no camera has looked at yet. Going there does not
// make the map bigger, but it is how cracks get found.
export const findUnchecked = (map, checked) => pieces((c) => {
  if (valueOf(map[c]) !== FREE) return false;
  for (const d of NEAR) if (!checked[c + d] && valueOf(map[c + d]) === WALL) return true;
  return false;
}, 'look');

// Floor that was only glimpsed from far away. Worth a second look.
export const findShaky = (map, trust) =>
  pieces((c) => valueOf(map[c]) === FREE && trust[c] < SHAKY, 'recheck').filter((p) => p.size > 2);

function pieces(wanted, kind) {
  const edge = new Uint8Array(N);
  for (let y = 1; y < H - 1; y++)
    for (let c = y * W + 1; c < y * W + W - 1; c++) if (wanted(c)) edge[c] = 1;

  const list = [];
  for (let start = 0; start < N; start++) {
    if (!edge[start]) continue;
    // Flood outwards from here, collecting neighbouring edge cells.
    const cells = [start];
    edge[start] = 0;
    for (let i = 0; i < cells.length && cells.length < MAX_PIECE; i++)
      for (const d of AROUND) {
        const n = cells[i] + d;
        if (edge[n] && cells.length < MAX_PIECE) { edge[n] = 0; cells.push(n); }
      }
    list.push(describe(cells, kind));
  }
  return list;
}

function describe(cells, kind) {
  let mx = 0, my = 0;
  for (const c of cells) { mx += c % W; my += (c / W) | 0; }
  mx /= cells.length; my /= cells.length;
  // Aim for the member closest to the middle: it is certain to be free floor.
  let cell = cells[0], best = Infinity;
  for (const c of cells) {
    const d = (c % W - mx) ** 2 + (((c / W) | 0) - my) ** 2;
    if (d < best) { best = d; cell = c; }
  }
  return { kind, cell, cells, size: cells.length, x: cell % W + 0.5, y: ((cell / W) | 0) + 0.5 };
}
