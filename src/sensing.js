// A simulated spinning lidar. It fires rays in every direction and each ray
// stops at the first wall, so robots cannot see through walls.
//
// Robots also carry a camera. The lidar sees far but only knows "something is
// there". The camera has to be close, and it is what spots a crack.
import { W, H, FREE, WALL, at } from './world.js';
import { encode } from './mapping.js';

// Every look also adds to `trust`. Nearby cells are hit by more rays, so a close
// look counts for more than a glimpse from across the room.
const MAX_TRUST = 255;
export const SHAKY = 8;          // below this, a robot should go back and check
export const sureness = (trust) => trust / (trust + 10);

// Marks every visible cell in the robot's own map.
// Returns the end point of each ray, which the page uses to draw the scan.
export function scan(world, robot, tick) {
  const range = robot.sensor;
  const rays = Math.ceil(2 * Math.PI * range * 1.5);
  const outline = new Float32Array(rays * 2);
  const { cells } = world;
  const { map, x, y, seen, checked, found, trust } = robot;

  for (let r = 0; r < rays; r++) {
    const angle = (r / rays) * 2 * Math.PI;
    const dx = Math.cos(angle) * 0.5, dy = Math.sin(angle) * 0.5;
    let px = x, py = y;
    for (let step = 0; step <= range * 2; step++) {
      const cx = px | 0, cy = py | 0;
      if (cx < 0 || cy < 0 || cx >= W || cy >= H) break;
      const c = at(cx, cy);
      const isWall = cells[c] === WALL;
      map[c] = encode(tick, isWall ? WALL : FREE);
      seen[c] = 1;
      if (trust[c] < MAX_TRUST) trust[c]++;
      if (step <= robot.camera * 2 && !checked[c]) {
        checked[c] = 1;
        const thing = world.thingAt[c] - 1;
        if (thing >= 0 && !found.has(thing)) found.set(thing, { tick, by: robot.id });
      }
      if (isWall) break;
      px += dx; py += dy;
    }
    outline[r * 2] = px;
    outline[r * 2 + 1] = py;
  }
  return outline;
}
