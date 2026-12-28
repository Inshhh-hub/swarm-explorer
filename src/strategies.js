// How robots decide where to go next. This is the brain of the project, so it is
// the best place to experiment.
import { W, N } from './world.js';
import { COST_PER_CELL, UNREACHABLE } from './planner.js';
import { LEARNED } from './learned.js';

export const STRATEGIES = {
  teamwork: 'Teamwork',
  learned: 'Learned',
  nearest: 'Nearest first',
  wander: 'Random',
};

// Tuning knobs for teamwork, chosen on maps that are not in the published benchmark.
const VALUE_PER_CELL = 3;     // how much one unseen edge cell is worth, in cells of driving
const LOOK_VALUE = 0.5;       // looking at a wall is worth half as much as new floor
const KEEP_GOING = 3;         // bonus for the current goal, so robots do not dither
const TAKEN = 0.3;            // below this, a teammate already has the area covered
const STAY_BACK = 6;          // spare robots follow the front line at this distance
const ASKED = 40;             // bonus for places near a spot the visitor asked for
const FAR = UNREACHABLE / COST_PER_CELL;

const driving = (robot, piece) => {
  let best = UNREACHABLE;
  for (const c of piece.cells) if (robot.search.dist[c] < best) best = robot.search.dist[c];
  return best / COST_PER_CELL;
};
const isCurrent = (robot, piece) =>
  robot.goal !== null && Math.hypot(robot.goalX - piece.x, robot.goalY - piece.y) < 3;
const canDo = (robot, piece) => piece.kind !== 'look' || robot.camera > 0;

// Nearest first: every robot goes to whatever is closest and ignores the others.
// Simple, but robots that start together tend to pick the same place.
export function nearest(robots, pieces) {
  const plan = new Map();
  for (const robot of robots) {
    let best = null, bestCost = FAR;
    for (const piece of pieces) {
      if (!canDo(robot, piece)) continue;
      const cost = driving(robot, piece) - (isCurrent(robot, piece) ? 2 : 0);
      if (cost < bestCost) { bestCost = cost; best = piece; }
    }
    plan.set(robot, best);
  }
  return plan;
}

// Teamwork: robots bid for places and the best bid wins. Once a place is won,
// everything close to it becomes worth less, because the winner will probably
// see that too. That pushes the robots apart.
// (Based on Burgard, Moors, Stachniss and Schneider, 2005.)
const handMadeBid = (robot, piece, cost, worth) =>
  VALUE_PER_CELL * (piece.kind === 'edge' ? 1 : LOOK_VALUE) * piece.size * worth
  - cost + (isCurrent(robot, piece) ? KEEP_GOING : 0);

export const teamwork = (robots, pieces, context) => auction(robots, pieces, context, handMadeBid);

// Learned: the same auction, but nobody wrote the bidding formula by hand. It adds
// up the ten clues below, and how much each clue counts was found by trial and
// error over thousands of practice runs (see scripts/train.js).
export const CLUES = [
  'how far it is', 'far trips cost extra', 'how big the spot is', 'nobody else is going',
  'big and nobody else is going', 'already heading there', 'it is a wall to inspect',
  'it needs a second look', 'how much is unknown around it', 'how far from the dock',
];
function clues(robot, piece, cost, worth, context) {
  piece.unknown ??= unknownAround(context.map, piece.cell);
  return [
    cost / 20, (cost / 40) ** 2, piece.size / 14, worth, piece.size / 14 * worth,
    isCurrent(robot, piece) ? 1 : 0, piece.kind === 'look' ? 1 : 0, piece.kind === 'recheck' ? 1 : 0,
    piece.unknown, Math.hypot(piece.x - context.dock.x, piece.y - context.dock.y) / 60,
  ];
}
export function learned(robots, pieces, context) {
  const weights = context.weights ?? LEARNED.weights;
  return auction(robots, pieces, context, (...args) => {
    let bid = 0;
    clues(...args, context).forEach((clue, i) => { bid += clue * weights[i]; });
    return bid;
  });
}

function unknownAround(map, cell) {
  let count = 0;
  for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
    const c = cell + dy * W + dx;
    if (c >= 0 && c < N && map[c] === 0) count++;
  }
  return count / 121;
}

// `context.claims` are goals of teammates who are out of radio range but were
// heard from recently.
function auction(robots, pieces, context, bidFor) {
  const plan = new Map();
  for (const robot of robots) robot.spare = false;
  const worth = pieces.map(() => 1);
  const discount = (x, y) => pieces.forEach((p, i) => {
    const reach = 1.6 * (p.kind === 'edge' ? 8 : 5);
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < reach) worth[i] *= d / reach;
  });
  context.claims.forEach((c) => discount(c.x, c.y));

  const { flag } = context;
  const asked = pieces.map((p) => !!flag && Math.hypot(p.x - flag.x, p.y - flag.y) < 9);
  const cost = robots.map((r) => pieces.map((p) => (canDo(r, p) ? driving(r, p) : FAR)));
  const waiting = new Set(robots.keys());

  while (waiting.size) {
    let bid = -Infinity, winner = -1, prize = -1;
    for (const r of waiting) for (let i = 0; i < pieces.length; i++) {
      if (worth[i] < TAKEN || cost[r][i] >= FAR) continue;
      const score = bidFor(robots[r], pieces[i], cost[r][i], worth[i]) + (asked[i] ? ASKED : 0);
      if (score > bid) { bid = score; winner = r; prize = i; }
    }
    if (winner < 0) break;                       // everything useful is taken
    plan.set(robots[winner], pieces[prize]);
    waiting.delete(winner);
    discount(pieces[prize].x, pieces[prize].y);
  }

  // Spare robots do not sit at the door. They follow the nearest front line and
  // wait just behind it, ready for the moment a new room opens up or a teammate
  // goes quiet.
  for (const r of waiting) {
    let near = -1;
    pieces.forEach((_, i) => { if (near < 0 || cost[r][i] < cost[r][near]) near = i; });
    const follow = near >= 0 && cost[r][near] > STAY_BACK && cost[r][near] < FAR;
    plan.set(robots[r], follow ? pieces[near] : null);
    robots[r].spare = true;
  }
  return plan;
}
