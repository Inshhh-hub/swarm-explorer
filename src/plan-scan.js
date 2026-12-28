// Turns a camera picture of a floor plan into walls and floor.
// Works on any { data, width, height } picture, 8 pixels per map cell.
import { W, H, N, FREE, WALL, at } from './world.js';

export const PIXELS = 8;
export const PICTURE = { width: W * PIXELS, height: H * PIXELS };

// mode 'plan': dark lines on paper become walls.
// mode 'objects': looking down at a table or floor, anything that is not the
//                 colour of the surface becomes a wall.
// strength: 0 to 1, how easily something counts as a wall.
export function readPlan(picture, { mode = 'plan', strength = 0.5 } = {}) {
  const solid = mode === 'plan' ? findInk(picture, strength) : findObjects(picture, strength);
  const cells = new Uint8Array(N).fill(FREE);
  const needed = PIXELS * PIXELS * (mode === 'plan' ? 0.3 - 0.2 * strength : 0.5);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let count = 0;
    for (let j = 0; j < PIXELS; j++) for (let i = 0; i < PIXELS; i++)
      count += solid[(y * PIXELS + j) * picture.width + x * PIXELS + i];
    if (count > needed) cells[at(x, y)] = WALL;
  }
  removeSpecks(cells, mode === 'plan' ? 11 : 3);
  return cells;
}

// Compare every pixel with the average around it instead of with one fixed
// level. That way a shadow across the paper does not turn into a wall.
// (Bradley and Roth's adaptive threshold, using a running-sum table.)
function findInk({ data, width, height }, strength) {
  const grey = new Float32Array(width * height);
  let border = 0, count = 0;
  for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  let middle = 0;
  for (let i = 0; i < grey.length; i += 7) { middle += grey[i]; count++; }
  middle /= count;
  // White lines on a dark background? Turn the picture into its negative.
  let brighter = 0;
  for (let i = 0; i < grey.length; i += 7) if (grey[i] > middle) brighter++;
  if (brighter / count < 0.35 && middle < 120) for (let i = 0; i < grey.length; i++) grey[i] = 255 - grey[i];

  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += grey[y * width + x];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const half = Math.round(width / 14);
  const darker = 0.72 + 0.2 * strength;       // how dark compared with its surroundings
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(height, y + half);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(width, x + half);
      const total = sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1]
                  - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0];
      const v = grey[y * width + x];
      if (v < (total / ((x1 - x0) * (y1 - y0))) * darker || v < 45) ink[y * width + x] = 1;
    }
  }
  return ink;
}

// The most common colour is taken to be the empty surface.
function findObjects({ data, width, height }, strength) {
  const bins = new Map();
  for (let i = 0; i < width * height; i += 5) {
    const key = (data[i * 4] >> 5) << 10 | (data[i * 4 + 1] >> 5) << 5 | (data[i * 4 + 2] >> 5);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    bin[0]++; bin[1] += data[i * 4]; bin[2] += data[i * 4 + 1]; bin[3] += data[i * 4 + 2];
    bins.set(key, bin);
  }
  const [n, r, g, b] = [...bins.values()].reduce((a, c) => (c[0] > a[0] ? c : a));
  const surface = [r / n, g / n, b / n];
  const limit = 95 - 60 * strength;
  const solid = new Uint8Array(width * height);
  for (let i = 0; i < solid.length; i++)
    if (colourGap(data, i * 4, surface) > limit) solid[i] = 1;
  return solid;
}

// Distance between two colours, going easy on brightness so soft shadows pass.
export function colourGap(data, i, [r, g, b]) {
  const dr = data[i] - r, dg = data[i + 1] - g, db = data[i + 2] - b;
  const light = (dr + dg + db) / 3;
  return Math.hypot(dr - light, dg - light, db - light) * 1.8 + Math.abs(light) * 0.9;
}

// Letters, numbers and dirt are small and stand alone. Walls are long.
function removeSpecks(cells, longest) {
  const seen = new Uint8Array(N);
  for (let start = 0; start < N; start++) {
    if (cells[start] !== WALL || seen[start]) continue;
    const list = [start];
    let x0 = W, x1 = 0, y0 = H, y1 = 0;
    seen[start] = 1;
    for (let i = 0; i < list.length; i++) {
      const x = list[i] % W, y = (list[i] / W) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const n = at(nx, ny);
        if (cells[n] === WALL && !seen[n]) { seen[n] = 1; list.push(n); }
      }
    }
    if (Math.max(x1 - x0, y1 - y0) + 1 < longest) for (const c of list) cells[c] = FREE;
  }
}

// Has the picture settled? Used to start by itself once the phone is held still.
export function changed(a, b) {
  let different = 0;
  for (let i = 0; i < N; i++) if (a[i] !== b[i]) different++;
  return different / N;
}
