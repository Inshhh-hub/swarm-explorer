// How robots remember and share what they have seen.
//
// Each robot keeps one number per cell:   (time it was seen) * 4 + (what it was)
// "What it was" is 0 unknown, 1 free floor, 2 wall.
//
// The useful trick: a newer reading is always a bigger number. So two robots can
// merge maps by keeping the bigger number in every cell. It does not matter who
// merges first, or if they merge twice. The result is the same.
// (In distributed systems this is called a last-writer-wins map, a kind of CRDT.)
import { N } from './world.js';

export const newMap = () => new Int32Array(N);
export const encode = (tick, value) => tick * 4 + value;
export const valueOf = (entry) => entry & 3;

export function mergeInto(target, source) {
  for (let i = 0; i < N; i++) if (source[i] > target[i]) target[i] = source[i];
}

export function countKnown(map, discoverable) {
  let known = 0;
  for (let i = 0; i < N; i++) if (map[i] && discoverable[i]) known++;
  return known;
}
