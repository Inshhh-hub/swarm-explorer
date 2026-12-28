// Runs the swarm without drawing it and saves the averages the page shows.
//   npm run benchmark
import { writeFileSync } from 'node:fs';
import { makeWorld } from '../src/world.js';
import { Swarm, runToEnd, timeToReach } from '../src/swarm.js';

const MAPS = ['warehouse', 'offices', 'cave', 'rubble'];
const SEEDS = [1, 2, 3, 4, 5];
const LIMIT = 600;
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const round = (v, digits = 1) => Number(v.toFixed(digits));

function measure(options) {
  const runs = MAPS.flatMap((map) => SEEDS.map((seed) =>
    runToEnd(new Swarm(makeWorld(map, seed), { ...options, seed }), LIMIT)));
  const finished = runs.map((r) => timeToReach(r, 0.95));
  return {
    seconds: round(mean(finished.map((t) => t ?? LIMIT))),   // to explore 95%
    unfinished: finished.filter((t) => t === null).length,
    metres: Math.round(mean(runs.map((r) => r.metres))),
  };
}

const results = { runs: MAPS.length * SEEDS.length, limit: LIMIT, strategies: {}, robots: {}, radio: {} };
for (const strategy of ['teamwork', 'learned', 'nearest', 'wander']) results.strategies[strategy] = measure({ strategy });
for (const robots of [1, 2, 5, 10, 20, 40]) results.robots[robots] = measure({ robots });
for (const radio of [0, 6, 12, 20]) results.radio[radio] = measure({ radio });

writeFileSync(new URL('../src/results.js', import.meta.url),
  `// Written by scripts/benchmark.js. Do not edit by hand.\nexport default ${JSON.stringify(results, null, 1)};\n`);
console.table(results.strategies, ['seconds', 'unfinished', 'metres']);
console.table(results.robots);
console.table(results.radio);
