// Draws the map on a canvas, in calm night colours. It only draws what the robots know.
import { W, H, N, FREE, WALL, at } from './world.js';
import { valueOf } from './mapping.js';

export const COLOURS = {
  night: '#151A2E', net: '#222A45', floor: [42, 63, 92], flash: [142, 214, 211],
  wall: '#3C5575', edge: '#8ED6D3', dimEdge: '#6A7FA6', front: '#F0909F',
  robot: '#F5DC8C', inspector: '#F0B183', broken: '#7C86A6', text: '#EDF0F8',
};

// Icons for problems, drawn on a 24 x 24 grid. The page uses the same shapes.
export const ICONS = {
  blocked: 'M3 19h18M5 19l3-7 5 2 2 5M9 11l2-6 6 3-1 6M14 19l2-4 4 1 1 3',
  safety: 'M9 21V10a3 3 0 0 1 6 0v11zM12 7V4M12 4h5l2 3M12 4H9',
  crack: 'M14 2l-4 6 5 4-6 5 4 5',
  hidden: 'M4 4h16v16H4zM9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.4-1 .9-1 1.700M12 16.800v.2',
};
const paths = {};
const icon = (type) => (paths[type] ??= new Path2D(ICONS[type]));

export class MapView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.base = document.createElement('canvas');           // floor and walls, redrawn only when the map changes
    this.small = document.createElement('canvas');          // one pixel per cell
    this.small.width = W; this.small.height = H;
    this.pixels = this.small.getContext('2d').createImageData(W, H);
    this.fresh = new Float32Array(N);                       // how recently a cell was discovered
    this.known = new Uint8Array(N);
    this.size = 0;
    this.stamp = null;
  }

  // Make the canvas sharp at whatever size the page gives it.
  fit() {
    const box = this.canvas.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(box.width * ratio)), height = Math.round(width * H / W);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = this.base.width = width;
      this.canvas.height = this.base.height = height;
      this.stamp = null;
    }
    this.size = width / W;
  }

  // Page position to map cell.
  toCell(event) {
    const box = this.canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width * W, y: (event.clientY - box.top) / box.height * H };
  }

  forget() { this.fresh.fill(0); this.known.fill(0); this.stamp = null; }

  // scene: { map, checked, trust, robots, findings, links, dock, mode, stamp, chosen, things }
  draw(scene, now = performance.now()) {
    this.fit();
    const { ctx, size: s } = this;
    if (this.stamp !== scene.stamp || this.glowing || this.mode !== scene.mode) this.drawBase(scene);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.base, 0, 0);
    if (scene.dock) this.drawDock(scene.dock, scene.batteries);
    if (scene.links) this.drawLinks(scene.links);
    for (const robot of scene.robots) if (robot.alive && robot.outline?.length && scene.mode !== 'heat') this.drawScan(robot, robot === scene.chosen);
    if (scene.chosen?.alive) this.drawPath(scene.chosen);
    if (scene.flag) this.drawFlag(scene.flag, now);
    for (const f of scene.findings ?? []) this.drawFinding(f, now, scene.focus != null && scene.focus === f.key);
    for (const robot of scene.robots) this.drawRobot(robot, robot === scene.chosen);
    ctx.lineWidth = Math.max(1, s * 0.1);
  }

  drawBase({ map, checked, trust, mode, stamp }) {
    const { base, size: s } = this, b = base.getContext('2d');
    this.stamp = stamp; this.mode = mode;
    let glowing = false;
    const { data } = this.pixels;
    for (let c = 0; c < N; c++) {
      const v = valueOf(map[c]);
      if (v && !this.known[c]) { this.known[c] = 1; this.fresh[c] = 1; }
      if (!v) this.known[c] = 0;
      const f = this.fresh[c];
      if (f > 0) { this.fresh[c] = Math.max(0, f - 0.03); glowing = true; }
      const i = c * 4;
      if (v !== FREE) { data[i + 3] = 0; continue; }
      let colour = COLOURS.floor;
      if (mode === 'heat') colour = heat(trust[c]);
      for (let k = 0; k < 3; k++) data[i + k] = colour[k] + (COLOURS.flash[k] - colour[k]) * f * 0.55;
      data[i + 3] = 255;
    }
    this.glowing = glowing;
    this.small.getContext('2d').putImageData(this.pixels, 0, 0);

    b.fillStyle = COLOURS.night;
    b.fillRect(0, 0, base.width, base.height);
    lines(b, s, 4, COLOURS.net, Math.max(1, s * 0.08));
    b.imageSmoothingEnabled = false;
    b.drawImage(this.small, 0, 0, base.width, base.height);
    if (s > 6 && mode !== 'heat') { b.globalCompositeOperation = 'source-atop'; lines(b, s, 2, 'rgba(200,220,240,.045)', 1); b.globalCompositeOperation = 'source-over'; }

    // Walls: solid blocks, with a soft line wherever a wall meets something else.
    const fill = new Path2D(), bright = new Path2D(), dim = new Path2D(), front = new Path2D();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = at(x, y), v = valueOf(map[c]);
      if (v === WALL) fill.rect(x * s - 0.3, y * s - 0.3, s + 0.6, s + 0.6);
      if (v !== FREE) continue;
      side(c - 1, x, y, x, y + 1); side(c + 1, x + 1, y, x + 1, y + 1);
      side(c - W, x, y, x + 1, y); side(c + W, x, y + 1, x + 1, y + 1);
    }
    function side(n, x0, y0, x1, y1) {
      const other = valueOf(map[n]);
      if (other === FREE) return;
      const path = other === WALL ? (!checked || checked[n] ? bright : dim) : front;
      path.moveTo(x0 * s, y0 * s); path.lineTo(x1 * s, y1 * s);
    }
    b.fillStyle = COLOURS.wall; b.fill(fill);
    b.lineCap = 'round';
    edge(b, dim, COLOURS.dimEdge, s * 0.16);
    edge(b, bright, COLOURS.edge, s * 0.2);
    edge(b, front, COLOURS.front, s * 0.2);
  }

  drawDock({ x, y }, batteries) {
    const { ctx, size: s } = this, cx = (x + 0.5) * s, cy = (y + 0.5) * s;
    ctx.strokeStyle = COLOURS.edge;
    ctx.lineWidth = s * 0.18;
    ctx.globalAlpha = 0.8;
    ctx.beginPath(); ctx.roundRect(cx - 2.6 * s, cy - 2.6 * s, 5.2 * s, 5.2 * s, s); ctx.stroke();
    ctx.globalAlpha = 1;
    if (!batteries) return;
    ctx.fillStyle = COLOURS.robot;
    ctx.beginPath();
    [[0.3, -1.4], [-0.9, 0.3], [-0.1, 0.3], [-0.3, 1.4], [0.9, -0.3], [0.1, -0.3]].forEach(([a, b], i) => ctx[i ? 'lineTo' : 'moveTo'](cx + a * s, cy + b * s));
    ctx.fill();
  }

  drawLinks(links) {
    const { ctx, size: s } = this;
    ctx.beginPath();
    for (const [a, b] of links) { ctx.moveTo(a.x * s, a.y * s); ctx.lineTo(b.x * s, b.y * s); }
    ctx.strokeStyle = 'rgba(142,214,211,.16)';
    ctx.lineWidth = Math.max(1, s * 0.09);
    ctx.stroke();
  }

  drawScan({ outline }, strong) {
    const { ctx, size: s } = this;
    ctx.beginPath();
    for (let i = 0; i < outline.length; i += 2) ctx[i ? 'lineTo' : 'moveTo'](outline[i] * s, outline[i + 1] * s);
    ctx.closePath();
    ctx.fillStyle = strong ? 'rgba(245,220,140,.14)' : 'rgba(142,214,211,.09)';
    ctx.fill();
    if (strong) { ctx.strokeStyle = 'rgba(245,220,140,.55)'; ctx.lineWidth = Math.max(1, s * 0.1); ctx.stroke(); }
  }

  drawPath(robot) {
    if (robot.path.length <= robot.at) return;
    const { ctx, size: s } = this;
    ctx.beginPath();
    ctx.moveTo(robot.x * s, robot.y * s);
    for (let i = robot.at; i < robot.path.length; i++) ctx.lineTo((robot.path[i] % W + 0.5) * s, ((robot.path[i] / W | 0) + 0.5) * s);
    ctx.setLineDash([s * 0.2, s * 0.9]);
    ctx.lineCap = 'round';
    ctx.strokeStyle = COLOURS.robot;
    ctx.lineWidth = s * 0.35;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  drawFinding({ type, x, y }, now, focus) {
    const { ctx, size: s } = this, r = Math.max(9 * (window.devicePixelRatio > 1 ? 1.6 : 1), s * 1.7);
    const cx = Math.min(this.canvas.width - r - 2, Math.max(r + 2, (x + 0.5) * s));
    const cy = Math.min(this.canvas.height - r - 2, Math.max(r + 2, (y + 0.5) * s));
    const pulse = still ? 0.4 : (now / 3200) % 1;
    ctx.strokeStyle = COLOURS.front;
    ctx.globalAlpha = 1 - pulse;
    ctx.lineWidth = s * 0.25;
    ctx.beginPath(); ctx.arc(cx, cy, r * (1 + pulse * (focus ? 1.6 : 0.6)), 0, 7); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = focus ? COLOURS.robot : COLOURS.front;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fill();
    ctx.save();
    ctx.translate(cx - r * 0.68, cy - r * 0.68);
    ctx.scale(r * 1.36 / 24, r * 1.36 / 24);
    ctx.strokeStyle = COLOURS.night; ctx.lineWidth = 2.6; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.stroke(icon(type));
    ctx.restore();
  }

  // Where the visitor asked the robots to go: slow rings, like a drop in water.
  drawFlag({ x, y }, now) {
    const { ctx, size: s } = this;
    ctx.strokeStyle = COLOURS.text;
    ctx.lineWidth = Math.max(1, s * 0.16);
    for (const shift of still ? [0.3] : [0, 0.5]) {
      const t = (now / 2600 + shift) % 1;
      ctx.globalAlpha = 0.8 * (1 - t);
      ctx.beginPath(); ctx.arc(x * s, y * s, s * (0.8 + 4.5 * t), 0, 7); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  drawRobot(robot, chosen) {
    const { ctx, size: s } = this;
    const big = robot.role === 'inspector' ? 1.25 : robot.role === 'scout' ? 0.95 : 1.1;
    const r = Math.max(s * big, 5.5 * (window.devicePixelRatio > 1 ? 1.5 : 1));
    ctx.save();
    ctx.translate(robot.x * s, robot.y * s);
    if (chosen) { ctx.strokeStyle = COLOURS.text; ctx.lineWidth = s * 0.22; ctx.beginPath(); ctx.arc(0, 0, r * 1.7, 0, 7); ctx.stroke(); }
    if (robot.task === 'share') { ctx.strokeStyle = COLOURS.front; ctx.lineWidth = s * 0.16; ctx.setLineDash([s * 0.5, s * 0.5]); ctx.beginPath(); ctx.arc(0, 0, r * 1.5, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
    ctx.rotate(robot.heading);
    if (robot.alive) { ctx.fillStyle = 'rgba(245,220,140,.16)'; ctx.beginPath(); ctx.arc(0, 0, r * 1.35, 0, 7); ctx.fill(); }
    ctx.fillStyle = COLOURS.night;
    ctx.fillRect(-r * 0.7, -r * 0.98, r * 1.2, r * 1.96);                    // wheels
    ctx.fillStyle = !robot.alive ? COLOURS.broken : robot.role === 'inspector' ? COLOURS.inspector : COLOURS.robot;
    ctx.beginPath();
    ctx.moveTo(r * 1.05, -r * 0.35); ctx.lineTo(r * 1.05, r * 0.35); ctx.lineTo(r * 0.55, r * 0.78);
    ctx.lineTo(-r * 0.85, r * 0.78); ctx.lineTo(-r * 0.85, -r * 0.78); ctx.lineTo(r * 0.55, -r * 0.78);
    ctx.fill();
    ctx.fillStyle = COLOURS.night;
    if (robot.alive) {
      ctx.fillRect(r * 0.12, -r * 0.48, r * 0.5, r * 0.96);
      ctx.fillStyle = COLOURS.edge;
      ctx.fillRect(r * 0.26, -r * 0.34, r * 0.24, r * 0.22); ctx.fillRect(r * 0.26, r * 0.12, r * 0.24, r * 0.22);
    } else {
      ctx.strokeStyle = COLOURS.front; ctx.lineWidth = r * 0.24; ctx.beginPath();
      ctx.moveTo(-r * 0.4, -r * 0.4); ctx.lineTo(r * 0.5, r * 0.4); ctx.moveTo(r * 0.5, -r * 0.4); ctx.lineTo(-r * 0.4, r * 0.4); ctx.stroke();
    }
    ctx.restore();
    if (robot.alive && (robot.charging || robot.task === 'charge')) {        // battery bar
      const w = r * 2.2, x = robot.x * s - w / 2, y = robot.y * s - r * 2.1;
      ctx.fillStyle = COLOURS.night; ctx.fillRect(x - 1, y - 1, w + 2, r * 0.5 + 2);
      ctx.fillStyle = robot.charging ? COLOURS.edge : COLOURS.front; ctx.fillRect(x, y, w * robot.battery, r * 0.5);
    }
  }
}

export const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// One colour ramp, from dark (barely seen) to light (seen many times, up close).
export function heat(trust) {
  const stops = [[52, 54, 88], [58, 84, 118], [84, 132, 148], [134, 184, 180]];
  const p = Math.min(0.999, Math.log(1 + trust) / Math.log(256)) ** 1.6 * 3, i = p | 0;
  return stops[i].map((v, k) => v + (stops[i + 1][k] - v) * (p - i));
}

function edge(ctx, path, colour, width) {
  ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1, width);
  ctx.stroke(path);
}

function lines(ctx, s, every, colour, width) {
  ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.beginPath();
  for (let x = 0; x <= W; x += every) { ctx.moveTo(x * s, 0); ctx.lineTo(x * s, H * s); }
  for (let y = 0; y <= H; y += every) { ctx.moveTo(0, y * s); ctx.lineTo(W * s, y * s); }
  ctx.stroke();
}
