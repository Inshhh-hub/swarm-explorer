// Teaches the "Learned" strategy by trial and error.
//   npm run train
//
// The bidding formula has ten numbers (one weight per clue in strategies.js).
// Each round we try many slightly different sets of numbers, run the swarm with
// each one on practice maps, keep the quickest quarter, and start the next round
// near their average. This is reinforcement learning by policy search, using the
// cross-entropy method: the only feedback is the reward, which is finishing sooner.
import { writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { makeWorld } from '../src/world.js';
import { Swarm, runToEnd } from '../src/swarm.js';
import { makeRandom } from '../src/random.js';

const ROUNDS = Number(process.env.ROUNDS ?? 20);
const TRIES = 16, KEEP = 4, MAPS_PER_ROUND = 8, LIMIT = 300;
const KINDS = ['warehouse', 'offices', 'cave', 'rubble'];
const START = [-20, 0, 0, 0, 42, 3, -6, -6, 0, 0];      // roughly the hand-made formula
const SPREAD = [8, 6, 8, 8, 14, 3, 6, 6, 10, 8];

function practise({ map, seed, robots, strategy, weights }) {
  return runToEnd(new Swarm(makeWorld(map, seed), { seed, robots, strategy, weights }), LIMIT).time;
}

if (!isMainThread) {
  parentPort.on('message', ({ id, job }) => parentPort.postMessage({ id, time: practise(job) }));
} else {
  const workers = [0, 1].map(() => new Worker(new URL(import.meta.url)));
  const runAll = (jobs) => new Promise((resolve) => {
    const times = [];
    let next = 0, left = jobs.length;
    const give = (w) => { if (next < jobs.length) { w.postMessage({ id: next, job: jobs[next] }); next++; } };
    for (const w of workers) {
      w.removeAllListeners('message');
      w.on('message', ({ id, time }) => { times[id] = time; if (--left) give(w); else resolve(times); });
      give(w);
    }
  });

  const random = makeRandom(2026);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  let mean = START.slice(), spread = SPREAD.slice(), runs = 0;
  const progress = [];

  for (let round = 0; round < ROUNDS; round++) {
    const maps = Array.from({ length: MAPS_PER_ROUND }, (_, i) => ({
      map: KINDS[i % 4], seed: 1000 + Math.floor(random() * 9000), robots: 6 + Math.floor(random() * 10),
    }));
    const tries = Array.from({ length: TRIES }, (_, i) =>
      (i === 0 ? mean.slice() : mean.map((m, k) => m + normal() * spread[k])));
    const jobs = [...maps.map((m) => ({ ...m, strategy: 'teamwork' })),
      ...tries.flatMap((weights) => maps.map((m) => ({ ...m, strategy: 'learned', weights })))];
    const times = await runAll(jobs);
    runs += jobs.length;
    // Score 1.00 means as quick as the hand-made formula on the same maps.
    const scores = tries.map((weights, i) => ({
      weights,
      score: maps.reduce((sum, _, m) => sum + times[MAPS_PER_ROUND * (i + 1) + m] / times[m], 0) / MAPS_PER_ROUND,
    }));
    const centre = scores[0].score;
    scores.sort((a, b) => a.score - b.score);
    const best = scores.slice(0, KEEP);
    mean = mean.map((_, k) => best.reduce((s, b) => s + b.weights[k], 0) / KEEP);
    spread = spread.map((old, k) =>
      0.4 * old + 0.6 * Math.sqrt(best.reduce((s, b) => s + (b.weights[k] - mean[k]) ** 2, 0) / KEEP) + 0.1);
    progress.push(Number(centre.toFixed(3)));
    console.log(`round ${round + 1}: average try ${centre.toFixed(3)}, best ${best[0].score.toFixed(3)}  [${mean.map((v) => v.toFixed(1))}]`);
    writeFileSync(new URL('../src/learned.js', import.meta.url),
      `// Written by scripts/train.js. Do not edit by hand.\nexport const LEARNED = ${JSON.stringify({
        weights: mean.map((v) => Number(v.toFixed(2))), practiceRuns: runs, progress })};\n`);
  }
  workers.forEach((w) => w.terminate());
}
