import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCrackAI, findCrack } from '../src/crack-ai.js';

await loadCrackAI(JSON.parse(readFileSync(new URL('../model/crack-model.json', import.meta.url))));

function wall(draw) {
  const width = 320, height = 200, data = new Uint8ClampedArray(width * height * 4);
  let seed = 3;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 8;
  for (let i = 0; i < width * height; i++) data.fill(185 + noise(), i * 4, i * 4 + 3);
  draw?.((x, y, v) => { if (x >= 0 && y >= 0 && x < width && y < height) data.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3); });
  return { data, width, height };
}

test('the AI finds a jagged crack on a wall and points at the right place', () => {
  const crack = findCrack(wall((dot) => {
    let x = 200, turn = 7;
    for (let y = 20; y < 180; y++) { turn = (turn * 48271) % 2147483647; x += (turn % 5) - 2; for (let i = 0; i < 3; i++) dot(x + i, y, 95); }
  }));
  assert.ok(crack);
  assert.ok(Math.abs(crack.across - 200 / 320) < 0.12, String(crack.across));
  assert.ok(crack.sure > 0.6);
});

test('the AI leaves a clean wall alone', () => assert.equal(findCrack(wall()), null));
