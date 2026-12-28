// The "Scan a real place" window: opens the camera, finds the walls and hands a
// finished world to the app.
import { W, H, N, WALL, worldFromCells } from './world.js';
import { readPlan, changed, PICTURE } from './plan-scan.js';
import { RoomScan, phoneRotation, assumedRotation } from './room-scan.js';
import { COLOURS } from './render.js';
import { loadCrackAI, findCrack } from './crack-ai.js';

const $ = (id) => document.getElementById(id);
const HINTS = {
  plan: 'Fill the frame with the floor plan and hold still. The robots start by themselves.',
  objects: 'Hold the phone straight above the table and keep still. The robots start by themselves.',
  crack: 'Point at a wall from about one metre. The AI marks what looks like a crack.',
  room: 'Stand in the middle. Tip the phone down so you see some floor, then turn around slowly, once.',
};
const STEADY = 9;                         // calm frames in a row before it starts by itself

export function setUpScanner({ onWorld, onCrack, wantsProblems }) {
  const dialog = $('scan'), video = $('video'), overlay = $('overlay');
  const work = document.createElement('canvas');
  const pen = work.getContext('2d', { willReadFrequently: true });
  let mode = null, timer = 0, stream = null, turn = null, room = null, last = null, calm = 0, clip = false, crack = null, seen = [], frames = 0;

  $('openScan').addEventListener('click', () => { reset(); dialog.showModal(); });
  $('closeScan').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', stop);
  document.querySelectorAll('[data-scan]').forEach((b) => b.addEventListener('click', () => start(b.dataset.scan)));
  $('useScan').addEventListener('click', finish);
  $('file').addEventListener('change', (e) => { if (e.target.files[0]) useFile(e.target.files[0]); e.target.value = ''; });
  addEventListener('deviceorientation', (e) => {
    if (e.alpha !== null && e.beta !== null) turn = phoneRotation(e.alpha, e.beta, e.gamma, screen.orientation?.angle ?? 0);
  });

  function reset() {
    stop();
    mode = null;
    $('scanPick').hidden = false; $('scanLive').hidden = true; $('scanError').textContent = '';
  }

  function stop() {
    clearInterval(timer);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.pause();
    if (video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); }
    video.srcObject = null;
    clip = false;
  }

  const fail = (text) => { stop(); $('scanPick').hidden = false; $('scanLive').hidden = true; $('scanError').textContent = text; };

  // ---- the permission step -------------------------------------------------------

  async function start(which) {
    mode = which;
    $('scanError').textContent = '';
    if (!navigator.mediaDevices?.getUserMedia) return fail('This browser cannot open the camera here. Use a photo or video instead.');
    try {
      // iPhones ask separately for the motion sensors, and only right after a press.
      if (mode === 'room') await window.DeviceOrientationEvent?.requestPermission?.().catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
    } catch (error) {
      return fail(error.name === 'NotFoundError'
        ? 'No camera found on this device. Use a photo or video instead.'
        : 'The camera is not allowed here. Allow it in your browser settings, or use a photo or video instead.');
    }
    if (mode === 'crack' || mode === 'room') await loadCrackAI().catch(() => {});
    video.srcObject = stream;
    await video.play();
    live();
    if (mode === 'room') setTimeout(() => {
      if (stream && !turn) fail('This device does not report which way it points, so it cannot scan a room live. Try it on a phone, or film one slow full turn and choose that video.');
    }, 1800);
  }

  async function useFile(file) {
    const which = mode ?? (file.type.startsWith('video') ? 'room' : 'plan');
    stop();
    mode = which;
    $('scanError').textContent = '';
    if (file.type.startsWith('image')) {
      if (mode === 'room') mode = 'plan';                  // one photo cannot show a whole room
      const picture = await createImageBitmap(file).catch(() => null);
      if (!picture) return fail('That picture could not be opened. Try a JPG or PNG.');
      if (mode === 'crack') return checkPhoto(picture);
      return deliver(readPlan(grab(picture, picture.width, picture.height, true), options()));
    }
    if (mode === 'crack' || mode === 'room') await loadCrackAI().catch(() => {});
    video.src = URL.createObjectURL(file);
    clip = true;
    const ready = await new Promise((done) => { video.onloadeddata = () => done(true); video.onerror = () => done(false); });
    if (!ready) return fail('That video could not be opened. Try an MP4.');
    if (mode !== 'room') { video.loop = true; await video.play(); return live(); }
    live();
    // Step through the film. It is taken as one slow, full turn on the spot.
    clearInterval(timer);
    const length = Number.isFinite(video.duration) ? video.duration : 10, stills = 90;
    for (let i = 0; i < stills && clip; i++) {
      await new Promise((done) => { video.onseeked = done; setTimeout(done, 700); video.currentTime = (i / stills) * length; });
      if (!clip) return;
      const turned = assumedRotation(i / stills);
      room.addFrame(small(), turned);
      if (i % 5 === 0) lookForCracks(turned);
      showRoom();
    }
    if (clip) finish();
  }

  // ---- looking ---------------------------------------------------------------------

  const options = () => ({ mode, strength: $('strength').value / 100 });

  function live(still = false) {
    $('scanPick').hidden = true; $('scanLive').hidden = false;
    $('scanHint').textContent = HINTS[mode];
    $('strengthBox').hidden = mode === 'room' || mode === 'crack';
    $('useScan').textContent = { room: 'That is enough', crack: 'Put it on the map' }[mode] ?? 'Use this view';
    $('useScan').hidden = mode === 'crack';
    $('scanError').textContent = '';
    document.querySelector('.finder').classList.toggle('tall', mode === 'room');
    room = new RoomScan(); last = null; calm = 0; crack = null; seen = []; frames = 0;
    $('scanBar').style.width = '0';
    if (still) return;
    timer = setInterval({ room: lookAtRoom, crack: lookAtWall }[mode] ?? lookAtPlan, { room: 120, crack: 450 }[mode] ?? 180);
  }

  // Copy the camera picture to a small canvas, cropped like the frame on screen.
  function grab(source, w, h, whole = false) {
    work.width = PICTURE.width; work.height = PICTURE.height;
    const scale = (whole ? Math.min : Math.max)(work.width / w, work.height / h);
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, work.width, work.height);
    pen.drawImage(source, (work.width - w * scale) / 2, (work.height - h * scale) / 2, w * scale, h * scale);
    return pen.getImageData(0, 0, work.width, work.height);
  }
  function small() {
    const tall = video.videoHeight >= video.videoWidth;
    work.width = tall ? 90 : 160; work.height = Math.round(work.width * video.videoHeight / video.videoWidth) || 120;
    pen.drawImage(video, 0, 0, work.width, work.height);
    return pen.getImageData(0, 0, work.width, work.height);
  }

  function lookAtPlan() {
    if (!video.videoWidth) return;
    const cells = readPlan(grab(video, video.videoWidth, video.videoHeight), options());
    let walls = 0;
    for (let i = 0; i < N; i++) if (cells[i] === WALL) walls++;
    const sensible = walls > N * 0.015 && walls < N * 0.6;
    calm = sensible && last && changed(cells, last) < 0.03 ? calm + 1 : 0;
    last = cells;
    $('scanBar').style.width = Math.min(100, 100 * calm / STEADY) + '%';
    paintCells(cells);
    if (calm >= STEADY) finish();
  }

  function lookAtRoom() {
    if (!video.videoWidth || !turn) return;
    room.addFrame(small(), turn);
    if (++frames % 6 === 0) lookForCracks(turn);
    showRoom();
    if (room.ready) finish();
  }

  // ---- the AI ------------------------------------------------------------------------

  // A picture about 320 wide is enough for the AI and quick on a phone.
  function sheet(source, w, h) {
    const scale = 320 / Math.max(w, h);
    work.width = Math.round(w * scale / 4) * 4; work.height = Math.round(h * scale / 4) * 4;
    pen.drawImage(source, 0, 0, work.width, work.height);
    return pen.getImageData(0, 0, work.width, work.height);
  }
  const snapshot = () => work.toDataURL('image/jpeg', 0.7);

  function lookAtWall() {
    if (!video.videoWidth) return;
    judge(sheet(video, video.videoWidth, video.videoHeight));
  }
  async function checkPhoto(picture) {
    try { await loadCrackAI(); } catch { return fail('The AI could not be loaded. Check your connection and try again.'); }
    live(true);
    const image = sheet(picture, picture.width, picture.height);
    judge(image);
    const ctx = overlay.getContext('2d');                       // no video here, so draw the photo underneath
    ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(work, 0, 0, overlay.width, overlay.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  function judge(image) {
    const found = findCrack(image);
    crack = found && { type: 'crack', real: true, detail: `The AI is ${Math.round(found.sure * 100)}% sure`, photo: snapshot() };
    $('scanHint').textContent = found ? `This looks like a crack. ${Math.round(found.sure * 100)}% sure.` : 'No crack seen here. Try closer, or a different angle.';
    $('scanBar').style.width = `${found ? found.sure * 100 : 0}%`;
    $('useScan').hidden = !found;
    const finder = document.querySelector('.finder');
    finder.style.aspectRatio = `${image.width} / ${image.height}`;
    overlay.width = image.width * 2; overlay.height = image.height * 2;
    if (!found) return;
    const ctx = overlay.getContext('2d'), s = overlay.width / found.w;
    ctx.fillStyle = COLOURS.front;
    ctx.globalAlpha = 0.75;
    for (const c of found.cells) ctx.fillRect((c % found.w) * s, (c / found.w | 0) * s, s, s);
    ctx.globalAlpha = 1;
  }
  // While filming a room: remember in which direction a crack was seen.
  function lookForCracks(turned) {
    let found = null;
    try { found = findCrack(sheet(video, video.videoWidth, video.videoHeight)); } catch { return; }   // no AI, no cracks
    if (!found || found.sure < 0.75) return;
    const slice = room.sliceAt(turned, found.across, found.down, video.videoWidth, video.videoHeight);
    const known = seen.find((s) => Math.min(Math.abs(s.slice - slice), 120 - Math.abs(s.slice - slice)) < 8);
    if (known) { if (found.sure > known.sure) Object.assign(known, { sure: found.sure, photo: snapshot() }); return; }
    seen.push({ slice, sure: found.sure, photo: snapshot() });
  }

  function paintCells(cells) {
    const s = 6, ctx = overlay.getContext('2d');
    overlay.width = W * s; overlay.height = H * s;
    ctx.fillStyle = COLOURS.edge;
    for (let i = 0; i < N; i++) if (cells[i] === WALL) ctx.fillRect((i % W) * s, (i / W | 0) * s, s - 1, s - 1);
  }

  // A round picture of the room so far, like a radar.
  function showRoom() {
    const ctx = overlay.getContext('2d');
    overlay.width = 300; overlay.height = 400;
    $('scanBar').style.width = Math.round(100 * room.progress) + '%';
    ctx.translate(150, 300);
    ctx.fillStyle = 'rgba(11,6,32,.75)'; ctx.beginPath(); ctx.arc(0, 0, 86, 0, 7); ctx.fill();
    ctx.fillStyle = COLOURS.edge;
    room.slices.forEach((list, i) => {
      if (!list.length) return;
      const r = Math.min(80, 8 + 72 * list[list.length >> 1] / 8), a = -i / room.slices.length * 2 * Math.PI, w = 2 * Math.PI / room.slices.length;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r, a - w, a); ctx.fill();
    });
    ctx.fillStyle = COLOURS.robot; ctx.beginPath(); ctx.arc(0, 0, 6, 0, 7); ctx.fill();
  }

  // ---- handing over -------------------------------------------------------------------

  function finish() {
    if (mode === 'crack') { const put = crack; if (!put) return; dialog.close(); return onCrack(put); }
    if (mode !== 'room') return last && deliver(last);
    const result = room.progress > 0.25 && room.toMap();
    if (!result) return fail('That was not enough of the room to draw a map. Turn slowly, with some floor in view.');
    deliver(result.cells, { ...result, hollow: false, name: 'Your room', measured: true });
  }

  function deliver(cells, extra = {}) {
    const world = worldFromCells(cells, { name: mode === 'objects' ? 'Your table' : 'Your floor plan', hollow: mode === 'plan', ...extra, problems: wantsProblems() });
    if (!world) return fail('No clear open space found. Try better light, or move so the whole place is in view.');
    world.measured = !!extra.measured;
    // Pin every crack the AI saw while filming to the wall in that direction.
    if (mode === 'room') for (const { slice, sure, photo } of seen) {
      const c = extra.wallAt(slice);
      if (c < 0) continue;
      world.things.push({ type: 'crack', real: true, detail: `The AI is ${Math.round(sure * 100)}% sure`, photo, x: c % W, y: c / W | 0, cells: [c] });
      world.thingAt[c] = world.things.length;
    }
    dialog.close();
    onWorld(world);
  }
}
