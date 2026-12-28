// The simulation. Every robot repeats the same loop:
//   look -> remember -> share over radio -> choose where to go -> drive
import { W, H, N, FREE, WALL, at, refreshDiscoverable } from './world.js';
import { newMap, mergeInto, countKnown } from './mapping.js';
import { scan, sureness, SHAKY } from './sensing.js';
import { findFrontiers, findUnchecked, findShaky } from './frontiers.js';
import { groundOf, searchFrom, pathTo, COST_PER_CELL, UNREACHABLE } from './planner.js';
import { nearest, teamwork, learned } from './strategies.js';
import { findHiddenRooms, priorityOf } from './problems.js';
import { makeRandom } from './random.js';

export const DT = 0.1;               // seconds per step
const TURN = 7;                      // radians per second
const BODY = 0.34;                   // robot radius in cells
const SENSE_EVERY = 2;               // steps between scans
const THINK_EVERY = 5;               // steps between sharing and planning
const DONE_AT = 0.995;
const FORGET_AFTER = 12;             // seconds of silence before a claim is dropped
const CHECK_IN_AFTER = 15;           // seconds alone before a robot goes back to share
const BATTERY = 150;                 // seconds of driving on a full charge
const CHARGE_TIME = 10;              // seconds to fill an empty battery

// speed in cells per second, sensor and camera range in cells
const ROLES = {
  standard: { speed: 3, sensor: 8, camera: 5 },
  scout: { speed: 4, sensor: 9, camera: 0 },          // fast, but cannot see cracks
  inspector: { speed: 2.6, sensor: 7, camera: 7 },    // slow, with a good camera
};

export class Swarm {
  constructor(world, options = {}) {
    const { robots = 20, radio = 20, strategy = 'teamwork', seed = 1, mixed = false, batteries = false, weights } = options;
    Object.assign(this, { world, options, radio, strategy, batteries, weights });
    this.random = makeRandom(seed * 104729 + 5);
    this.tick = 0;
    this.robots = startingSpots(world, robots).map((spot, id) =>
      makeRobot(id, spot, mixed ? (id % 5 < 3 ? 'scout' : 'inspector') : 'standard', this.random, batteries));

    // What the working robots know between them. The page draws this.
    this.teamMap = newMap();
    this.teamChecked = new Uint8Array(N);
    this.teamTrust = new Uint8Array(N);
    this.firstSeen = new Int32Array(N).fill(-1);   // when each cell was first mapped, for the replay
    this.findings = [];
    this.links = [];
    this.explored = 0;
    this.checked = 0;
    this.sure = 0;

    this.frames = [];                // robot positions twice a second, for the replay
    this.breaks = [];                // when robots broke
    this.flag = null;                // a spot the visitor asked the robots to check
    this.done = false;
    this.sense();
    this.shareAndPlan();
  }

  get time() { return this.tick * DT; }
  get working() { return this.robots.filter((r) => r.alive); }
  get metres() { return this.robots.reduce((sum, r) => sum + r.travelled, 0) * this.world.metresPerCell; }

  step() {
    if (this.done) return;
    this.tick++;
    for (const robot of this.working) this.drive(robot);
    if (this.tick % SENSE_EVERY === 0) this.sense();
    if (this.tick % THINK_EVERY === 0) this.shareAndPlan();
  }

  sense() {
    for (const robot of this.working) robot.outline = scan(this.world, robot, this.tick + 1);
  }

  // ---- radio -----------------------------------------------------------------

  shareAndPlan() {
    const team = this.working;
    if (this.flag && this.time > this.flag.until) this.flag = null;
    this.teamMap.fill(0);
    this.teamChecked.fill(0);
    this.teamTrust.fill(0);
    const reports = new Map();
    let anythingLeft = false;

    for (const group of this.findGroups(team)) {
      const { map, checked, trust, found } = this.shareWithin(group);
      mergeInto(this.teamMap, map);
      mergeInto(this.teamChecked, checked);
      mergeInto(this.teamTrust, trust);
      keepEarliest(reports, found);

      const news = shareNews(group, this.tick);
      const pieces = [...findFrontiers(map), ...findUnchecked(map, checked), ...findShaky(map, trust)];
      const free = this.lookAfterThemselves(group, team.length, news);
      if (this.strategy !== 'wander') this.chooseGoals(group, free, pieces, news);
      if (pieces.length && (this.strategy === 'wander' || group.some((r) => r.task || r.goal !== null))) anythingLeft = true;
    }

    this.findings = this.describe(reports);
    this.measure();
    this.recordFrame();
    const finished = this.explored >= DONE_AT && this.checked >= DONE_AT && this.sure >= DONE_AT;
    if (!team.length || finished || (!anythingLeft && this.tick > 20)) this.done = true;
  }

  // Robots within range can talk, and messages hop from robot to robot,
  // so a chain of robots counts as one group.
  findGroups(team) {
    const leader = team.map((_, i) => i);
    const find = (i) => (leader[i] === i ? i : (leader[i] = find(leader[i])));
    this.links = [];
    for (let i = 0; i < team.length; i++) for (let j = i + 1; j < team.length; j++)
      if (Math.hypot(team[i].x - team[j].x, team[i].y - team[j].y) <= this.radio) {
        this.links.push([team[i], team[j]]);
        leader[find(i)] = find(j);
      }
    const groups = new Map();
    team.forEach((robot, i) => {
      const key = find(i);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(robot);
    });
    return [...groups.values()];
  }

  // Merge what everyone in the group knows, then give everyone the result.
  shareWithin(group) {
    const [first, ...others] = group;
    for (const other of others) {
      mergeInto(first.map, other.map);
      mergeInto(first.checked, other.checked);
      mergeInto(first.trust, other.trust);
      keepEarliest(first.found, other.found);
    }
    if (this.world.hollow)
      for (const room of findHiddenRooms(first.map))
        if (!first.found.has(room.key)) first.found.set(room.key, { tick: this.tick, by: first.id, room });
    for (const other of others) {
      other.map.set(first.map);
      other.checked.set(first.checked);
      other.trust.set(first.trust);
      other.found = new Map(first.found);
    }
    return first;
  }

  // ---- choosing where to go --------------------------------------------------

  // Battery first, then staying in touch. Returns the robots that are free to explore.
  lookAfterThemselves(group, teamSize, news) {
    const { dock } = this.world;
    const ground = groundOf(group[0].map);
    for (const robot of group) {
      robot.search = searchFrom(ground, at(robot.x | 0, robot.y | 0));
      const alone = group.length === 1 && teamSize > 1 && this.radio > 0;
      if (!alone) robot.lastContact = this.tick;

      const home = robot.search.dist[at(dock.x, dock.y)] / COST_PER_CELL;
      const range = robot.battery * BATTERY * robot.topSpeed;
      if (this.batteries && robot.task !== 'charge' && range < home * 1.2 + 10) robot.task = 'charge';
      if (robot.task === 'charge') { this.send(robot, at(dock.x, dock.y)); continue; }

      // Alone for a while: drive to where a teammate was last heard and swap maps.
      if (alone && (this.tick - robot.lastContact) * DT > CHECK_IN_AFTER) {
        let nearestCell = null, nearestDistance = UNREACHABLE;
        for (const [id, item] of news) {
          const c = at(item.x | 0, item.y | 0);
          if (id !== robot.id && robot.search.dist[c] < nearestDistance) { nearestDistance = robot.search.dist[c]; nearestCell = c; }
        }
        if (nearestCell !== null && nearestDistance > 30) { robot.task = 'share'; this.send(robot, nearestCell); continue; }
        robot.lastContact = this.tick;               // nobody there: carry on exploring
      }
      robot.task = null;
    }
    return group.filter((r) => !r.task);
  }

  send(robot, cell) {
    robot.goal = null;
    robot.spare = false;
    robot.path = pathTo(robot.search, cell);
    robot.at = 1;
  }

  chooseGoals(group, free, pieces, news) {
    // Teammates we cannot hear now, but heard from recently. If a robot breaks,
    // it goes quiet, its claim runs out, and someone else takes over its area.
    const here = new Set(group.map((r) => r.id));
    const claims = [];
    for (const [id, item] of news)
      if (!here.has(id) && item.goal !== null && (this.tick - item.tick) * DT < FORGET_AFTER)
        claims.push({ x: item.goalX, y: item.goalY });

    const context = { claims, map: group[0].map, dock: this.world.dock, weights: this.weights, flag: this.flag };
    const plan = { nearest, teamwork, learned }[this.strategy](free, pieces, context);

    for (const [robot, piece] of plan) {
      if (!piece) { robot.goal = null; robot.path = []; continue; }
      let goal = piece.cell;
      for (const c of piece.cells) if (robot.search.dist[goal] > robot.search.dist[c] + 40) goal = c;
      robot.goal = goal;
      robot.goalX = piece.x;
      robot.goalY = piece.y;
      robot.goalKind = piece.kind;
      robot.path = pathTo(robot.search, goal);
      robot.at = 1;
    }
  }

  // ---- driving ---------------------------------------------------------------

  drive(robot) {
    let vx = 0, vy = 0;
    const { dock } = this.world;
    if (robot.task === 'charge' && Math.hypot(robot.x - dock.x - 0.5, robot.y - dock.y - 0.5) < 3.2) {
      robot.battery = Math.min(1, robot.battery + DT / CHARGE_TIME);
      robot.charging = true;
      robot.speed = 0;
      if (robot.battery >= 1) { robot.task = null; robot.charging = false; }
      return;
    }
    robot.charging = false;
    if (this.batteries) {
      robot.battery -= (DT / BATTERY) * (0.25 + 0.75 * robot.speed / robot.topSpeed);
      if (robot.battery <= 0) { this.breakRobot(robot, 'ran out of battery'); return; }
    }

    if (this.strategy === 'wander' && !robot.task) {
      if (robot.blocked || this.random() < 0.01) robot.heading = this.random() * 2 * Math.PI;
      vx = Math.cos(robot.heading); vy = Math.sin(robot.heading);
    } else if (robot.at < robot.path.length) {
      // Head for the next cell on the path, moving on once it is close.
      const last = robot.path.length - 1;
      while (robot.at < last && distanceTo(robot, robot.path[robot.at]) < 0.7) robot.at++;
      const c = robot.path[robot.at];
      const dx = c % W + 0.5 - robot.x, dy = ((c / W) | 0) + 0.5 - robot.y;
      const d = Math.hypot(dx, dy);
      if (d < 0.2) robot.at++;
      else { vx = dx / d; vy = dy / d; }
    }

    // Give way to teammates: a gentle push away, with a sideways nudge so two
    // robots meeting head-on both step to the same side and pass.
    for (const other of this.robots) {
      if (other === robot || !other.alive) continue;
      const dx = robot.x - other.x, dy = robot.y - other.y, d = Math.hypot(dx, dy);
      if (d > 1.5 || d < 1e-6) continue;
      const push = 0.55 * (1 - d / 1.5);
      vx += (dx / d) * push - (dy / d) * push;
      vy += (dy / d) * push + (dx / d) * push;
    }

    const want = Math.hypot(vx, vy);
    robot.speed = 0;
    robot.blocked = false;
    if (want < 0.05) return;

    // Turn towards where we want to go, and slow down for sharp turns.
    const turn = wrap(Math.atan2(vy, vx) - robot.heading);
    robot.heading = wrap(robot.heading + Math.max(-TURN * DT, Math.min(TURN * DT, turn)));
    const speed = robot.topSpeed * Math.min(1, want) * Math.max(0.15, Math.cos(turn));
    const sx = (vx / want) * speed * DT, sy = (vy / want) * speed * DT;
    const ox = robot.x, oy = robot.y;
    if (this.fits(ox + sx, oy)) robot.x += sx; else robot.blocked = true;
    if (this.fits(robot.x, oy + sy)) robot.y += sy; else robot.blocked = true;
    const moved = Math.hypot(robot.x - ox, robot.y - oy);
    robot.travelled += moved;
    robot.speed = moved / DT;
  }

  fits(x, y) {
    for (const dx of [-BODY, BODY]) for (const dy of [-BODY, BODY]) {
      const cx = (x + dx) | 0, cy = (y + dy) | 0;
      if (cx < 0 || cy < 0 || cx >= W || cy >= H || this.world.cells[at(cx, cy)] === WALL) return false;
    }
    return true;
  }

  // ---- keeping score -----------------------------------------------------------

  measure() {
    const { cells, discoverable, total, faces } = this.world;
    this.explored = countKnown(this.teamMap, discoverable) / total;
    let looked = 0, sure = 0, floor = 0;
    for (let c = 0; c < N; c++) {
      if (this.teamMap[c] && this.firstSeen[c] < 0) this.firstSeen[c] = this.tick;
      if (!discoverable[c]) continue;
      if (cells[c] === FREE) { floor++; if (this.teamTrust[c] >= SHAKY) sure++; }
      else if (this.world.isFace[c] && this.teamChecked[c]) looked++;
    }
    this.sure = Math.min(1, sure / floor * 1.004);
    this.checked = this.robots.some((r) => r.camera) ? looked / Math.max(1, faces) : 1;
  }

  // Turn raw reports into a list people can read, in the order things were found.
  describe(reports) {
    const list = [];
    for (const [key, { tick, by, room }] of reports) {
      const where = room ?? this.world.things[key];
      if (!room && where.type === 'safety' && !where.missing) continue;
      const trust = room ? 90 : Math.max(...where.cells.map((c) => this.teamTrust[c]));
      list.push({
        key, by, time: tick * DT, x: where.x, y: where.y, sure: sureness(trust),
        type: room ? 'hidden' : where.type,
        width: where.width, real: !!where.real, photo: where.photo,
        ...priorityOf({ ...where, type: room ? 'hidden' : where.type }, this.world),
        detail: room ? `About ${Math.round(room.size * this.world.metresPerCell ** 2)} m², no way in` : where.detail,
      });
    }
    return list.sort((a, b) => a.time - b.time);
  }

  recordFrame() {
    this.frames.push({
      tick: this.tick,
      explored: this.explored,
      robots: this.robots.map((r) => [r.x, r.y, r.heading, r.alive ? 1 : 0]),
    });
  }

  // ---- things the visitor can do ----------------------------------------------

  breakRobot(robot, why = 'broke') {
    if (!robot?.alive) return;
    robot.alive = false;
    robot.path = [];
    robot.goal = null;
    robot.task = null;
    robot.speed = 0;
    this.breaks.push({ time: this.time, id: robot.id, why });
  }

  // "Send robots here": forget how sure we were about this spot, so it has to be
  // checked again, and make it worth more than anything else for a while.
  askFor(x, y) {
    this.flag = { x, y, until: this.time + 14 };
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const cx = (x + dx) | 0, cy = (y + dy) | 0;
      if (cx < 0 || cy < 0 || cx >= W || cy >= H || dx * dx + dy * dy > 18) continue;
      for (const robot of this.robots) { robot.trust[at(cx, cy)] = 0; robot.checked[at(cx, cy)] = 0; }
    }
    if (this.working.length) this.done = false;
  }

  paint(x, y, value) {
    if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) return false;
    if (value === WALL && this.robots.some((r) => Math.abs(r.x - x - 0.5) < 1.1 && Math.abs(r.y - y - 0.5) < 1.1)) return false;
    if (value === WALL && Math.abs(x - this.world.dock.x) < 2 && Math.abs(y - this.world.dock.y) < 2) return false;
    if (this.world.cells[at(x, y)] === value) return false;
    this.world.cells[at(x, y)] = value;
    return true;
  }

  // After painting: work out again what can be reached, and carry on exploring.
  repaired() {
    refreshDiscoverable(this.world);
    if (this.working.length) this.done = false;
  }
}

function makeRobot(id, { x, y }, role, random, batteries) {
  const { speed, sensor, camera } = ROLES[role];
  return {
    id, x, y, role, sensor, camera, topSpeed: speed, alive: true,
    heading: random() * 2 * Math.PI, speed: 0, blocked: false,
    battery: batteries ? 0.35 + 0.65 * random() : 1, charging: false,
    map: newMap(),                    // what this robot believes
    trust: new Uint8Array(N),         // how well each cell has been seen
    checked: new Uint8Array(N),       // walls a camera has looked at
    seen: new Uint8Array(N),          // what it saw with its own sensor
    found: new Map(),                 // problems it knows about
    heard: new Map(),                 // latest news of each teammate
    lastContact: 0,
    task: null,                       // 'charge' or 'share' when it is not exploring
    goal: null, goalX: 0, goalY: 0, goalKind: 'edge', path: [], at: 0, search: null,
    spare: false, travelled: 0, outline: new Float32Array(0),
  };
}

// Pass on where everyone is and where they are heading. The latest news wins.
function shareNews(group, tick) {
  const news = new Map();
  for (const robot of group) {
    const { x, y, goal, goalX, goalY } = robot;
    robot.heard.set(robot.id, { tick, x, y, goal, goalX, goalY });
    for (const [id, item] of robot.heard)
      if (!news.has(id) || news.get(id).tick < item.tick) news.set(id, item);
  }
  for (const robot of group) robot.heard = new Map(news);
  return news;
}

function keepEarliest(target, source) {
  for (const [key, item] of source)
    if (!target.has(key) || target.get(key).tick > item.tick) target.set(key, item);
}

// Fill outwards from the dock, leaving a gap between robots.
function startingSpots(world, count) {
  const spots = [], seen = new Set(), queue = [at(world.dock.x, world.dock.y)];
  for (let i = 0; i < queue.length && spots.length < count; i++) {
    const c = queue[i], x = c % W, y = (c / W) | 0;
    if (seen.has(c) || world.cells[c] === WALL) continue;
    seen.add(c);
    if (spots.every((s) => Math.max(Math.abs(s.x - x - 0.5), Math.abs(s.y - y - 0.5)) >= 1.5))
      spots.push({ x: x + 0.5, y: y + 0.5 });
    queue.push(c + 1, c - 1, c + W, c - W);
  }
  return spots;
}

function distanceTo(robot, c) {
  return Math.hypot(c % W + 0.5 - robot.x, ((c / W) | 0) + 0.5 - robot.y);
}

function wrap(angle) {
  while (angle > Math.PI) angle -= 2 * Math.PI;
  while (angle < -Math.PI) angle += 2 * Math.PI;
  return angle;
}

// Run without drawing anything. Used by the tests, the benchmark and training.
export function runToEnd(swarm, limit = 900) {
  while (!swarm.done && swarm.time < limit) swarm.step();
  return swarm;
}

export function timeToReach(swarm, share) {
  const frame = swarm.frames.find((f) => f.explored >= share);
  return frame ? frame.tick * DT : null;
}
