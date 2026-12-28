// The page: buttons, panels and the clock. The robots themselves live in swarm.js.
import { MAPS, W, H, N, FREE, WALL, makeWorld } from './world.js';
import { Swarm, DT, runToEnd } from './swarm.js';
import { MapView, ICONS, still } from './render.js';
import { STRATEGIES } from './strategies.js';
import { PROBLEMS } from './problems.js';
import { countKnown, valueOf } from './mapping.js';
import { setUpScanner } from './scanner.js';
import { setUpSites, recordOf, levelOf } from './sites.js';
import results from './results.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const percent = (v) => (v >= 0.995 ? 100 : Math.floor(v * 100));

// ---- settings, remembered in this browser -------------------------------------------
const settings = { place: 'warehouse', seed: 1, robots: 20, radio: 20, batteries: true, mixed: false, strategy: 'teamwork', hide: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem('swarm-explorer') ?? '{}')); } catch { /* first visit */ }
if (!MAPS[settings.place]) settings.place = 'warehouse';
const remember = () => { try { localStorage.setItem('swarm-explorer', JSON.stringify(settings)); } catch { /* private window */ } };

const view = new MapView($('map'));
let swarm, scanned = null, painted = false;
let playing = !still, speed = 1, mode = 'map', tool = 'look';
let chosen = null, focus = null, onlyIt = false, replay = null, replayMap = new Int32Array(N);
let space = null, comparison = null, mission = null, placing = null;

function options() {
  const { robots, radio, batteries, mixed, strategy, seed } = settings;
  return { robots, radio, batteries, mixed, strategy, seed };
}
const freshWorld = () => (mission ? { ...mission.world, cells: mission.world.cells.slice() } : scanned ? { ...scanned, cells: scanned.cells.slice() } : withoutProblems(makeWorld(settings.place, settings.seed)));
function withoutProblems(world) {
  if (!settings.hide) { world.things = []; world.thingAt.fill(0); }
  return world;
}

function restart(headStart = 0) {
  swarm = new Swarm(freshWorld(), options());
  chosen = focus = replay = comparison = null;
  onlyIt = $('onlyIt').checked = false;
  painted = false;
  view.forget();
  for (let i = 0; i < headStart / DT; i++) swarm.step();
  $('banner').textContent = '';
  setPlaying(!still || headStart === 0 ? true : false);
  for (const b of $('places').children) b.setAttribute('aria-pressed', mission ? false : scanned ? b.dataset.place === 'scan' : b.dataset.place === settings.place);
  refresh();
}

function setPlaying(on) {
  playing = on;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  $('playIcon').setAttribute('d', on ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M7 4l13 8-13 8z');
}

// ---- side panel ------------------------------------------------------------------------
let lastFound = '';
function refresh() {
  const now = replay === null ? null : swarm.frames[Math.floor(replay)];
  const time = now ? now.tick * DT : swarm.time;
  const explored = now ? now.explored : swarm.explored;
  const list = swarm.findings.filter((f) => f.time <= time + 1e-6).sort((a, b) => b.score - a.score);   // worst first

  $('percent').textContent = percent(explored) + '%';
  $('bar').style.width = percent(explored) + '%';
  $('clock').textContent = clock(time);
  const slider = $('time');
  slider.max = swarm.frames.length - 1;
  if (replay === null) slider.value = slider.max;
  slider.setAttribute('aria-valuetext', clock(time));
  $('facts').textContent = `${swarm.working.length} of ${swarm.robots.length} robots working. They drove ${Math.round(swarm.metres)} m in total.`;

  $('foundCount').textContent = list.length;
  $('foundNone').hidden = list.length > 0;
  $('foundNone').textContent = swarm.done ? 'No problems found.' : 'Nothing yet. The robots are looking.';
  const key = list.map((f) => f.key + Math.round(f.sure * 20)).join() + focus;
  if (key !== lastFound) {
    lastFound = key;
    $('found').replaceChildren(...list.map((f) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', ICONS[f.type]); svg.append(path);
      const button = el('button', {}, svg, el('span', { textContent: title(f) }), el('small', { textContent: f.real ? detail(f) : `${detail(f)}. ${Math.round(f.sure * 100)}% sure` }), el('em', { className: levelOf(f.score)[1], textContent: f.level }), ...(f.real ? [el('em', { className: 'ai', textContent: 'Seen by the AI' })] : []));
      button.setAttribute('aria-pressed', f.key === focus);
      button.addEventListener('click', () => { focus = focus === f.key ? null : f.key; refresh(); });
      return el('li', {}, button);
    }));
  }
  showRobot();
  showBanner();
  showMission();
}
const isScan = () => swarm.world.kind === 'scan';
const detail = (f) => (f.type === 'safety' ? 'Its place on the wall is empty'
  : isScan() && f.type === 'hidden' ? 'No way in. It may be a sealed room or a piece of furniture' : f.detail);
const title = (f) => (f.type === 'safety' ? `${f.detail} missing` : isScan() && f.type === 'hidden' ? 'Closed-off space' : PROBLEMS[f.type].name);

function showRobot() {
  $('robotCard').hidden = !chosen;
  if (!chosen) return;
  const kind = { scout: ' (scout)', inspector: ' (inspector)', standard: '' }[chosen.role];
  const doing = !chosen.alive ? `It ${swarm.breaks.find((b) => b.id === chosen.id)?.why ?? 'broke'}. The others are finishing its work.`
    : chosen.charging ? 'Charging its battery.'
    : chosen.task === 'charge' ? 'Battery is low, so it is driving home to charge.'
    : chosen.task === 'share' ? 'It lost the others, so it is going back to share its map.'
    : swarm.strategy === 'wander' ? 'Driving around without a plan.'
    : chosen.goal === null ? 'Waiting for new work.'
    : { edge: 'Driving to a dark spot to see what is there.', look: 'Going to look at a wall up close.', recheck: 'Going back for a second look.' }[chosen.goalKind];
  $('robotName').textContent = `Robot ${chosen.id + 1}${kind}`;
  $('robotText').textContent = `${doing}${chosen.alive && settings.batteries ? ` Battery ${Math.round(chosen.battery * 100)}%.` : ''} It knows ${percent(countKnown(chosen.map, swarm.world.discoverable) / swarm.world.total)}% of the place.`;
}

function showBanner() {
  let text = '';
  if (placing) text = 'Press the wall where you saw the crack';
  else if (replay !== null) text = 'Watching the past';
  else if (swarm.done && !swarm.working.length) text = 'All robots broke. Press New map to try again.';
  else if (swarm.done) {
    text = swarm.explored > 0.99 ? `All mapped in ${clock(swarm.time)}` : `Finished what they could reach in ${clock(swarm.time)}`;
    if (comparison) text += comparison;
  }
  if ($('banner').textContent !== text) $('banner').textContent = text;
}

// If robots broke, quietly run the same mission again without breakdowns to see
// what they cost.
function compare() {
  if (comparison !== null || painted || !swarm.breaks.length) return;
  comparison = '';
  const twin = new Swarm(freshWorld(), options()), real = swarm;
  (function work() {
    if (swarm !== real) return;
    const until = performance.now() + 12;
    while (!twin.done && twin.time < 900 && performance.now() < until) twin.step();
    if (!twin.done && twin.time < 900) return void setTimeout(work);
    const lost = real.time - twin.time, n = real.breaks.length;
    comparison = lost > 0.5
      ? `. Losing ${n} robot${n > 1 ? 's' : ''} cost ${Math.max(1, Math.round(lost))} second${Math.round(lost) > 1 ? 's' : ''} (${Math.round(100 * lost / twin.time)}% slower).`
      : `. Losing ${n} robot${n > 1 ? 's' : ''} cost no time at all.`;
    showBanner();
  })();
}

// ---- drawing ------------------------------------------------------------------------------
function scene() {
  if (replay !== null) {
    const frame = swarm.frames[Math.floor(replay)];
    const next = swarm.frames[Math.min(swarm.frames.length - 1, Math.floor(replay) + 1)];
    const part = replay % 1;
    for (let c = 0; c < N; c++) replayMap[c] = swarm.firstSeen[c] >= 0 && swarm.firstSeen[c] <= frame.tick ? swarm.teamMap[c] : 0;
    return {
      map: replayMap, checked: null, trust: swarm.teamTrust, stamp: 'past' + frame.tick, mode, dock: swarm.world.dock, batteries: settings.batteries,
      robots: frame.robots.map(([x, y, heading, alive], i) => ({ x: x + (next.robots[i][0] - x) * part, y: y + (next.robots[i][1] - y) * part, heading, alive: !!alive, role: swarm.robots[i].role, path: [], at: 0 })),
      findings: swarm.findings.filter((f) => f.time <= frame.tick * DT + 1e-6), focus,
    };
  }
  const one = onlyIt && chosen;
  return {
    map: one ? chosen.map : swarm.teamMap, checked: one ? chosen.checked : swarm.teamChecked, trust: one ? chosen.trust : swarm.teamTrust,
    robots: one ? [chosen] : swarm.robots, links: one ? [] : swarm.links,
    findings: one ? swarm.findings.filter((f) => chosen.found.has(f.key)) : swarm.findings,
    stamp: swarm.tick + (one ? 'one' : 'all') + swarm.explored, dock: swarm.world.dock, batteries: settings.batteries, mode, chosen, focus, flag: swarm.flag,
  };
}

let last = performance.now(), owed = 0, panel = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (playing && replay !== null) {
    replay += dt * speed * 1.3 * 2;                                   // two frames are kept per second
    if (replay >= swarm.frames.length - 1) replay = null;
  } else if (playing) {
    owed += dt * speed * 1.3;
    while (owed >= DT) { swarm.step(); owed -= DT; }
    if (swarm.done) compare();
  }
  if (document.visibilityState === 'visible' && !$('pageExplore').hidden) {
    const picture = scene();
    view.draw(picture, now);
    if (mode === '3d' && space) space.draw(picture);
    if (now - panel > 200) { panel = now; refresh(); }
    race.draw(now);
  }
  requestAnimationFrame(frame);
}

// ---- controls -------------------------------------------------------------------------------
$('play').addEventListener('click', () => {
  if (!playing && swarm.done && replay === null) replay = 0;           // finished: play it again
  setPlaying(!playing);
});
$('time').addEventListener('input', (e) => {
  const at = Number(e.target.value);
  replay = at >= swarm.frames.length - 1 ? null : at;
  setPlaying(false);
  refresh();
});
$('speed').addEventListener('click', () => { speed = { 1: 2, 2: 5, 5: 1 }[speed]; $('speed').textContent = speed + 'x'; });
$('again').addEventListener('click', () => { if (!scanned && !mission) { settings.seed = 1 + Math.floor(Math.random() * 9999); remember(); } restart(); });
$('onlyIt').addEventListener('change', (e) => { onlyIt = e.target.checked; view.forget(); });

const HINT = { map: '', heat: 'Bright is seen well. Dark needs a second look.', '3d': 'Drag to turn, pinch or scroll to zoom.' };
async function setView(next) {
  mode = next;
  for (const [id, m] of [['viewMap', 'map'], ['viewHeat', 'heat'], ['view3d', '3d']]) $(id).setAttribute('aria-pressed', m === mode);
  $('viewHint').textContent = HINT[mode];
  $('space').hidden = mode !== '3d';
  if (mode !== '3d' || space) return;
  $('viewHint').textContent = 'Loading the 3D view';
  try {
    const { View3D } = await import('./view3d.js');
    space = new View3D($('space'), view.base);
    if (mode === '3d') $('viewHint').textContent = HINT['3d'];
  } catch {
    await setView('map');
    $('viewHint').textContent = 'The 3D view could not start on this device.';
  }
}
$('viewMap').addEventListener('click', () => setView('map'));
$('viewHeat').addEventListener('click', () => setView('heat'));
$('view3d').addEventListener('click', () => setView('3d'));

document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => {
  tool = b.dataset.tool;
  document.querySelectorAll('[data-tool]').forEach((o) => o.setAttribute('aria-pressed', o === b));
  $('map').classList.toggle('paint', tool === 'wall' || tool === 'erase');
}));

const nearest = (p, list, reach) => list.reduce((best, r) => {
  const d = Math.hypot(r.x - p.x, r.y - p.y);
  return d < (best?.d ?? reach) ? { r, d } : best;
}, null)?.r ?? null;

let pen = null;
$('map').addEventListener('pointerdown', (e) => {
  const p = view.toCell(e);
  if (replay !== null) replay = null;
  if (placing) return putCrack(p);
  if (tool === 'look') {
    const problem = nearest(p, swarm.findings.map((f) => ({ x: f.x + 0.5, y: f.y + 0.5, f })), 2);
    const robot = nearest(p, swarm.robots, 5);
    if (problem && !(robot && Math.hypot(robot.x - p.x, robot.y - p.y) < 1)) focus = problem.f.key;
    else { chosen = robot === chosen ? null : robot; if (!chosen) onlyIt = $('onlyIt').checked = false; view.forget(); }
  } else if (tool === 'call') {
    swarm.askFor(p.x, p.y);
    if (!playing) setPlaying(true);
  } else if (tool === 'break') {
    swarm.breakRobot(nearest(p, swarm.working, 5));
  } else { pen = p; e.target.setPointerCapture(e.pointerId); paint(p); }
  refresh();
});
$('map').addEventListener('pointermove', (e) => { if (pen) paint(view.toCell(e)); });
for (const type of ['pointerup', 'pointercancel']) $('map').addEventListener(type, () => {
  if (!pen) return;
  pen = null;
  swarm.repaired();
  if (!playing) setPlaying(true);
});
function paint(to) {
  const steps = Math.ceil(Math.max(Math.abs(to.x - pen.x), Math.abs(to.y - pen.y)) * 2) + 1;
  for (let i = 0; i <= steps; i++) {
    const x = Math.floor(pen.x + (to.x - pen.x) * i / steps), y = Math.floor(pen.y + (to.y - pen.y) * i / steps);
    for (const [dx, dy] of tool === 'erase' ? [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 0], [0, -1]] : [[0, 0], [1, 0], [0, 1], [1, 1]])
      painted = swarm.paint(x + dx, y + dy, tool === 'wall' ? WALL : FREE) || painted;
  }
  pen = to;
}
$('map').addEventListener('keydown', (e) => {
  if (e.key === ' ') { e.preventDefault(); $('play').click(); }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    const step = e.key === 'ArrowRight' ? 1 : -1, n = swarm.robots.length;
    chosen = swarm.robots[((chosen?.id ?? (step > 0 ? -1 : 0)) + step + n) % n];
    refresh();
  }
  if ((e.key === 'Enter' || e.key === 'Delete') && chosen && tool === 'break') { swarm.breakRobot(chosen); refresh(); }
});

// ---- places and settings -----------------------------------------------------------------------
function thumbnail(world, canvas) {
  const map = new Int32Array(N), all = new Uint8Array(N).fill(1);
  for (let c = 0; c < N; c++) if (world.discoverable[c]) map[c] = world.cells[c];
  const picture = new MapView(canvas);
  picture.known.fill(1);
  picture.draw({ map, checked: all, trust: all, robots: [], mode: 'map', stamp: 1 });
}
const drawn = [];
for (const [id, name] of Object.entries(MAPS)) {
  const canvas = el('canvas');
  const button = el('button', {}, canvas, name);
  button.dataset.place = id;
  button.addEventListener('click', () => { scanned = mission = null; settings.place = id; remember(); restart(); $('map').scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' }); });
  $('places').append(button);
  drawn.push(() => thumbnail(makeWorld(id, 1), canvas));
}
{
  const button = el('button', {}, el('img', { src: 'assets/scan-go.svg', alt: '' }), 'Your own place');
  button.dataset.place = 'scan';
  button.addEventListener('click', () => { mission = null; if (scanned) restart(); else $('openScan').click(); });
  $('places').append(button);
}

for (const id of ['strategy', 'brainA', 'brainB']) $(id).append(...Object.entries(STRATEGIES).map(([value, text]) => el('option', { value, textContent: text })));
$('brainA').value = 'teamwork'; $('brainB').value = 'nearest';

const show = {
  robots: (v) => { $('robotsOut').textContent = v; },
  radio: (v) => { $('radioOut').textContent = v ? `${v / 2} m` : 'off'; },
};
for (const id of ['robots', 'radio', 'batteries', 'mixed', 'hide', 'strategy']) {
  const input = $(id), box = input.type === 'checkbox';
  if (box) input.checked = settings[id]; else input.value = settings[id];
  show[id]?.(settings[id]);
  input.addEventListener('input', () => { if (!box) show[id]?.(Number(input.value)); });
  input.addEventListener('change', () => {
    settings[id] = box ? input.checked : id === 'strategy' ? input.value : Number(input.value);
    remember();
    restart();
  });
}

// A crack the AI saw in a photo gets pinned to the wall the person points at.
function putCrack(p) {
  const { isFace } = swarm.world;
  let best = -1, gap = 6;
  for (let c = 0; c < N; c++) if (isFace[c]) {
    const d = Math.hypot(c % W + 0.5 - p.x, (c / W | 0) + 0.5 - p.y);
    if (d < gap) { gap = d; best = c; }
  }
  if (best < 0) return;
  swarm.world.things.push({ ...placing, x: best % W, y: best / W | 0, cells: [best] });
  swarm.world.thingAt[best] = swarm.world.things.length;
  if (scanned) { scanned.things = swarm.world.things; scanned.thingAt = swarm.world.thingAt; }
  placing = null;
  swarm.askFor(best % W, best / W | 0);
  setPlaying(true);
  refresh();
}
const toMap = () => { location.hash = '#explore'; $('map').scrollIntoView({ block: 'center' }); };
setUpScanner({
  onWorld: (world) => { scanned = world; mission = null; restart(); toMap(); },
  onCrack: (crack) => { placing = crack; toMap(); refresh(); },
  wantsProblems: () => false,
});

// ---- inspecting a saved site ---------------------------------------------------------------------
const sites = setUpSites({
  box: $('pageSites'),
  naming: (f) => ({ title: title(f), detail: detail(f) }),
  currentWorld: () => ({ world: scanned ?? makeWorld(settings.place, settings.seed), seed: settings.seed }),
  onInspect: (job) => { mission = { ...job, saved: false }; restart(); toMap(); },
});
function showMission() {
  $('mission').hidden = !mission;
  if (!mission) return;
  $('missionName').textContent = mission.site.name;
  $('missionText').textContent = swarm.done ? 'Finished. Save it to the site history.' : 'The robots are inspecting. You can save when they finish.';
  $('saveMission').hidden = !swarm.done;
}
$('saveMission').addEventListener('click', async (e) => {
  e.target.disabled = true;
  const { inspection, findings } = recordOf(swarm, (f) => ({ title: title(f), detail: detail(f) }));
  const { site, team, store } = mission;
  try {
    await store.saveInspection(team.id, site.id, inspection, findings);
    mission = null;
    await sites.open(site.id);
    location.hash = '#sites';
  } catch (error) { $('missionText').textContent = error.message; }
  e.target.disabled = false;
});
$('leaveMission').addEventListener('click', () => { mission = null; restart(); });

function showPage() {
  const onSites = location.hash === '#sites';
  $('pageSites').hidden = !onSites; $('pageExplore').hidden = onSites; $('openScan').hidden = onSites;
  $('navSites').toggleAttribute('aria-current', onSites); $('navExplore').toggleAttribute('aria-current', !onSites);
  scrollTo(0, 0);
  if (onSites) { setPlaying(false); if (!$('pageSites').childElementCount) sites.open(); }
}
addEventListener('hashchange', showPage);

// ---- the report ----------------------------------------------------------------------------------
$('copy').addEventListener('click', async () => {
  const { world } = swarm, m = world.metresPerCell;
  let floor = 0;
  const rows = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) { const v = valueOf(swarm.teamMap[y * W + x]); if (v === FREE) floor++; row += v === FREE ? '.' : v === WALL ? '#' : ' '; }
    rows.push(row.trimEnd());
  }
  const size = isScan() && !world.measured ? `Open floor: ${Math.round(100 * floor / N)}% of the picture` : `Open floor: about ${(floor * m * m).toFixed(floor * m * m < 50 ? 1 : 0)} m²`;
  const text = [`Swarm explorer report: ${world.name}`, `Mapped: ${percent(swarm.explored)}% in ${clock(swarm.time)}`, size,
    `Robots: ${swarm.working.length} of ${swarm.robots.length} working, ${Math.round(swarm.metres)} m driven`, '',
    `Problems found: ${swarm.findings.length}${settings.hide && !isScan() ? ' (practice problems hidden by the app)' : ''}`,
    ...swarm.findings.slice().sort((a, b) => b.score - a.score).map((f) => `- [${f.level}, ${f.score}/100] ${title(f)}: ${detail(f)}, ${(f.x * m).toFixed(1)} m across and ${(f.y * m).toFixed(1)} m down, ${Math.round(f.sure * 100)}% sure`),
    '', 'Map (# wall, . floor)', ...rows].join('\n');
  try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'Copying is not allowed here'; }
  setTimeout(() => { $('copy').textContent = 'Copy the report'; }, 2200);
});

// ---- the race --------------------------------------------------------------------------------------
const race = {
  lanes: [], running: false, seed: 11,
  set() {
    const kind = ['warehouse', 'offices', 'cave', 'rubble'][this.seed % 4];
    this.lanes = ['A', 'B'].map((side, i) => {
      const lane = this.lanes[i] ?? { view: new MapView($('race' + side)), score: $('score' + side) };
      lane.view.forget();
      lane.name = STRATEGIES[$('brain' + side).value];
      lane.swarm = new Swarm(makeWorld(kind, this.seed), { robots: 12, strategy: $('brain' + side).value, seed: this.seed });
      lane.score.textContent = 'Ready';
      lane.view.draw({ map: lane.swarm.teamMap, checked: lane.swarm.teamChecked, trust: lane.swarm.teamTrust, robots: lane.swarm.robots, stamp: 'start', mode: 'map' });
      return lane;
    });
    this.running = false;
    this.owed = 0;
    $('winner').textContent = '';
  },
  draw(now) {
    const box = $('raceA').getBoundingClientRect();
    if (box.top > innerHeight || box.bottom < 0) return;
    if (this.running) {
      this.owed += 0.0167 * 3;
      while (this.owed >= DT) { this.owed -= DT; for (const { swarm: s } of this.lanes) if (s.time < 600) s.step(); }
      const [a, b] = this.lanes;
      if ([a, b].every((l) => l.swarm.done || l.swarm.time >= 600)) {
        this.running = false;
        const [x, y] = [a, b].map((l) => (l.swarm.done ? l.swarm.time : Infinity));
        const gap = Math.abs(x - y);
        $('winner').textContent = gap < 0.6 || x === y ? 'A draw!' : `${(x < y ? a : b).name} wins${Number.isFinite(gap) ? ` by ${Math.round(gap)} seconds` : ''}.`;
      }
    }
    for (const lane of this.lanes) {
      const s = lane.swarm;
      lane.view.draw({ map: s.teamMap, checked: s.teamChecked, trust: s.teamTrust, robots: s.robots, findings: s.findings, links: s.links, stamp: s.tick, mode: 'map' }, now);
      if (this.running || s.tick) lane.score.textContent = s.done ? `Done in ${clock(s.time)}` : `${percent(s.explored)}% at ${clock(s.time)}`;
    }
  },
};
$('startRace').addEventListener('click', () => { race.seed = 1 + Math.floor(Math.random() * 9999); race.set(); race.running = true; $('startRace').textContent = 'Race again'; });
for (const id of ['brainA', 'brainB']) $(id).addEventListener('change', () => race.set());

// ---- the numbers -------------------------------------------------------------------------------------
function bars(box, rows, best) {
  const most = Math.max(...rows.map((r) => r[1]));
  box.replaceChildren(...rows.map(([name, seconds]) => {
    const bar = el('i', { textContent: `${Math.round(seconds)} s` });
    bar.style.width = `${100 * seconds / most}%`;
    return el('div', { className: name === best ? 'best' : '' }, el('span', { textContent: name }), bar);
  }));
}
const robotRows = Object.entries(results.robots).map(([n, r]) => [`${n} robot${n === '1' ? '' : 's'}`, r.seconds]);
bars($('barsRobots'), robotRows, '20 robots');
const brains = Object.entries(results.strategies).map(([k, r]) => [STRATEGIES[k], r.seconds]);
bars($('barsBrains'), brains, brains.reduce((a, b) => (b[1] < a[1] ? b : a))[0]);
$('numbersNote').textContent = `Average of ${results.runs} simulated buildings, timed until 95% was mapped. The right chart uses 20 robots.`;

// ---- go --------------------------------------------------------------------------------------------------
race.set();
restart(7);
showPage();
sites.start().then((back) => { if (back) location.hash = '#sites'; });
requestAnimationFrame(frame);
requestIdleCallback?.(() => drawn.forEach((d) => d())) ?? drawn.forEach((d) => d());
