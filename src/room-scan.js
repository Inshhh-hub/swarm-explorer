// Makes a rough floor map from a phone camera turning on the spot.
//
// One camera cannot measure distance, but we know two extra things: how high the
// phone is, and (from its motion sensors) exactly which way it points. So:
//   1. Start at the bottom of the picture. That is the floor at your feet.
//   2. Go up until the colour stops looking like floor. A wall or a sofa starts here.
//   3. The line from the camera through that pixel hits the floor at one point.
//      The height and the angle give the distance, with simple trigonometry.
// Doing this while turning gives a distance in every direction, like a slow lidar.
// (The floor-colour idea is from Ulrich and Nourbakhsh, 2000.)
import { W, H, N, FREE, WALL, at } from './world.js';
import { colourGap } from './plan-scan.js';

const SLICES = 120;                 // directions around the circle, 3 degrees each
export const LONGEST = 8;           // metres; further than this is guesswork
const ENOUGH = 0.9;                 // share of the circle needed

export class RoomScan {
  constructor({ height = 1.4, view = 66 } = {}) {
    this.height = height;           // metres from the floor to the phone
    this.view = view * Math.PI / 180;   // how wide the camera sees along its long side
    this.slices = Array.from({ length: SLICES }, () => []);
  }

  get progress() { return this.slices.filter((s) => s.length).length / SLICES; }
  get ready() { return this.progress >= ENOUGH; }

  // picture: { data, width, height }, small is fine (about 90 x 160)
  // turn: a 3 x 3 rotation from phone to world, as a list of 9 numbers
  addFrame({ data, width, height }, turn) {
    const focal = Math.max(width, height) / 2 / Math.tan(this.view / 2);
    const floor = floorColour(data, width, height);
    const hits = [];
    for (let col = Math.round(width * 0.12); col < width * 0.88; col += Math.max(1, Math.round(width / 40))) {
      const row = topOfFloor(data, width, height, col, floor);
      const ray = rotate(turn, [col + 0.5 - width / 2, height / 2 - row, -focal]);
      const flat = Math.hypot(ray[0], ray[1]);
      if (flat < 1e-6) continue;
      const down = -ray[2] / flat;
      const distance = down > this.height / LONGEST ? this.height / down : LONGEST;
      const slice = ((Math.atan2(ray[1], ray[0]) / (2 * Math.PI) + 1) % 1) * SLICES | 0;
      hits.push([slice, distance]);
    }
    for (const [slice, distance] of hits) if (this.slices[slice].length < 60) this.slices[slice].push(distance);
    return hits.length;
  }

  // Which direction is a spot in the picture? (0 to 1 across and down)
  sliceAt(turn, across, down, width, height) {
    const focal = Math.max(width, height) / 2 / Math.tan(this.view / 2);
    const ray = rotate(turn, [(across - 0.5) * width, (0.5 - down) * height, -focal]);
    return ((Math.atan2(ray[1], ray[0]) / (2 * Math.PI) + 1) % 1) * SLICES | 0;
  }

  // The distance in every direction, with gaps filled in from the sides.
  outline() {
    const middle = this.slices.map((s) => (s.length ? s.slice().sort((a, b) => a - b)[s.length >> 1] : null));
    if (middle.every((v) => v === null)) return null;
    const filled = middle.map((v, i) => {
      if (v !== null) return v;
      let left = 1, right = 1;
      while (middle[(i - left + SLICES) % SLICES] === null) left++;
      while (middle[(i + right) % SLICES] === null) right++;
      const a = middle[(i - left + SLICES) % SLICES], b = middle[(i + right) % SLICES];
      return (a * right + b * left) / (left + right);
    });
    // One wild reading should not make a spike: use the middle of three.
    return filled.map((v, i) =>
      [filled[(i + SLICES - 1) % SLICES], v, filled[(i + 1) % SLICES]].sort((a, b) => a - b)[1]);
  }

  // Draw the outline onto the robots' grid, as large as fits.
  toMap() {
    const ranges = this.outline();
    if (!ranges) return null;
    const points = ranges.map((r, i) => {
      const angle = (i + 0.5) / SLICES * 2 * Math.PI;
      return [Math.cos(angle) * r, -Math.sin(angle) * r];
    });
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const metresPerCell = Math.max((x1 - x0) / (W - 10), (y1 - y0) / (H - 10), 0.02);
    const ox = W / 2 - (x0 + x1) / 2 / metresPerCell, oy = H / 2 - (y0 + y1) / 2 / metresPerCell;

    const cells = new Uint8Array(N).fill(WALL);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const dx = (x + 0.5 - ox) * metresPerCell, dy = -(y + 0.5 - oy) * metresPerCell;
      const slice = ((Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1) * SLICES | 0;
      if (Math.hypot(dx, dy) < ranges[slice]) cells[at(x, y)] = FREE;
    }
    // The wall cell you hit when walking from the middle in one direction.
    const wallAt = (slice) => {
      const angle = (slice + 0.5) / SLICES * 2 * Math.PI;
      for (let d = 1; d < W; d += 0.5) {
        const x = Math.floor(ox + Math.cos(angle) * d), y = Math.floor(oy - Math.sin(angle) * d);
        if (x < 0 || y < 0 || x >= W || y >= H) return -1;
        if (cells[at(x, y)] === WALL) return at(x, y);
      }
      return -1;
    };
    return { cells, metresPerCell, wallAt, dock: { x: Math.floor(ox), y: Math.floor(oy) } };
  }
}

// The typical colour of a small patch at the bottom middle of the picture.
function floorColour(data, width, height) {
  const samples = [[], [], []];
  for (let y = Math.floor(height * 0.9); y < height; y++)
    for (let x = Math.floor(width * 0.3); x < width * 0.7; x++)
      for (let k = 0; k < 3; k++) samples[k].push(data[(y * width + x) * 4 + k]);
  return samples.map((s) => s.sort((a, b) => a - b)[s.length >> 1]);
}

// Walk up one column until several pixels in a row do not look like floor.
function topOfFloor(data, width, height, col, floor) {
  const inARow = Math.max(3, Math.round(height / 40));
  let odd = 0;
  const colour = floor.slice();
  for (let row = height - 1; row >= 0; row--) {
    const i = (row * width + col) * 4;
    if (colourGap(data, i, colour) > 38) {
      if (++odd >= inARow) return row + odd;
    } else {
      odd = 0;
      for (let k = 0; k < 3; k++) colour[k] += (data[i + k] - colour[k]) * 0.04;   // follow slow changes in light
    }
  }
  return 0;
}

const rotate = (m, [x, y, z]) => [
  m[0] * x + m[1] * y + m[2] * z,
  m[3] * x + m[4] * y + m[5] * z,
  m[6] * x + m[7] * y + m[8] * z,
];

// Phones report three angles (alpha, beta, gamma). This turns them into the
// rotation used above. `screen` is how far the display itself is turned.
export function phoneRotation(alpha, beta, gamma, screen = 0) {
  const rad = Math.PI / 180;
  const [ca, sa] = [Math.cos(alpha * rad), Math.sin(alpha * rad)];
  const [cb, sb] = [Math.cos(beta * rad), Math.sin(beta * rad)];
  const [cg, sg] = [Math.cos(gamma * rad), Math.sin(gamma * rad)];
  const m = [
    ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg,
    sa * cg + ca * sb * sg, ca * cb, sa * sg - ca * sb * cg,
    -cb * sg, sb, cb * cg,
  ];
  const [cs, ss] = [Math.cos(screen * rad), Math.sin(screen * rad)];
  return [0, 3, 6].flatMap((r) => [m[r] * cs + m[r + 1] * ss, -m[r] * ss + m[r + 1] * cs, m[r + 2]]);
}

// A recorded video has no motion data. We assume one slow full turn, holding the
// phone upright and tipped down a little. Rougher, but it still gives a sketch.
export const assumedRotation = (share, tilt = 20) => phoneRotation(360 - share * 360, 90 - tilt, 0);
