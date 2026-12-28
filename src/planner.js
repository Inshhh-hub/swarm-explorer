// Path planning on the robot's own map, using Dijkstra's algorithm.
//
// One search from the robot gives the driving distance to every cell it knows,
// so it can compare all the places it might go at once.
import { W, N, FREE, WALL } from './world.js';
import { valueOf } from './mapping.js';

const STEPS = [
  [-1, 10], [1, 10], [-W, 10], [W, 10],
  [-W - 1, 14], [-W + 1, 14], [W - 1, 14], [W + 1, 14],   // 14 is about 10 * sqrt(2)
];
const NEXT_TO_WALL = 6;          // small extra cost, so paths keep off the walls
export const COST_PER_CELL = 10;
export const UNREACHABLE = 1 << 29;

// What a robot can drive on: 0 no, 1 yes, 2 yes but right next to a wall.
export function groundOf(map) {
  const ground = new Uint8Array(N);
  for (let c = W; c < N - W; c++) {
    if (valueOf(map[c]) !== FREE) continue;
    ground[c] = valueOf(map[c - 1]) === WALL || valueOf(map[c + 1]) === WALL ||
                valueOf(map[c - W]) === WALL || valueOf(map[c + W]) === WALL ? 2 : 1;
  }
  return ground;
}

// Every step costs at most 20, so a ring of 32 buckets works as a very fast queue
// (this version of Dijkstra is known as Dial's algorithm). Each bucket is a chain:
// `first` is its newest entry and `after` links to the one before.
const RING = 32;
const first = new Int32Array(RING);
const after = new Int32Array(N * 8);
const entry = new Int32Array(N * 8);

export function searchFrom(ground, start) {
  const dist = new Int32Array(N).fill(UNREACHABLE);
  const parent = new Int32Array(N).fill(-1);
  first.fill(-1);
  let used = 0, waiting = 1;
  dist[start] = 0;
  entry[0] = start; after[0] = -1; first[0] = 0; used = 1;

  for (let d = 0; waiting > 0; d++) {
    const b = d % RING;
    while (first[b] !== -1) {
      const e = first[b], c = entry[e];
      first[b] = after[e];
      waiting--;
      if (dist[c] !== d) continue;                 // an older, longer entry
      for (let s = 0; s < 8; s++) {
        const step = STEPS[s][0], n = c + step;
        const here = ground[n];
        if (!here) continue;
        if (s > 3) {                               // do not cut corners
          const side = step > 0 ? W : -W;
          if (!ground[c + side] || !ground[c + step - side]) continue;
        }
        const nd = d + STEPS[s][1] + (here === 2 ? NEXT_TO_WALL : 0);
        if (nd < dist[n]) {
          dist[n] = nd;
          parent[n] = c;
          entry[used] = n;
          after[used] = first[nd % RING];
          first[nd % RING] = used++;
          waiting++;
        }
      }
    }
  }
  return { dist, parent };
}

// Follow the parents back from the goal to get the route.
export function pathTo({ dist, parent }, goal) {
  if (dist[goal] >= UNREACHABLE) return [];
  const path = [];
  for (let c = goal; c !== -1; c = parent[c]) path.push(c);
  return path.reverse();
}
