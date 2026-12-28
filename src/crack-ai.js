// The AI that looks for cracks. It is a small neural network (17,489 numbers, a
// 24 KB file) that runs in the browser, so pictures never leave the device.
// It was trained on real photos of cracks: see training/train_crack_ai.py.
//
// It reads a grey picture and answers, for every 4 x 4 pixel square: how likely
// is it that a crack runs through here?

let model = null;
export async function loadCrackAI(source = new URL('../model/crack-model.json', import.meta.url)) {
  if (model) return model;
  const file = typeof source === 'object' && source.weights ? source : await (await fetch(source)).json();
  const tables = file.weights.map(([text, scale]) => {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    return Float32Array.from(new Int8Array(bytes.buffer), (v) => v * scale);
  });
  return (model = { ...file, tables });
}

// Take away the light and shade, keep the fine detail: every pixel minus the
// average of the 33 x 33 pixels around it.
export function prepare(grey, w, h) {
  const R = 16, out = new Float32Array(w * h), row = new Float32Array(w * h);
  const mirror = (i, n) => (i < 0 ? -i - 1 : i >= n ? 2 * n - 1 - i : i);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let i = -R; i <= R; i++) sum += grey[y * w + mirror(i, w)];
    for (let x = 0; x < w; x++) { row[y * w + x] = sum / 33; sum += grey[y * w + mirror(x + R + 1, w)] - grey[y * w + mirror(x - R, w)]; }
  }
  let total = 0, squares = 0;
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let i = -R; i <= R; i++) sum += row[mirror(i, h) * w + x];
    for (let y = 0; y < h; y++) {
      const v = grey[y * w + x] - sum / 33;
      out[y * w + x] = v; total += v; squares += v * v;
      sum += row[mirror(y + R + 1, h) * w + x] - row[mirror(y - R, h) * w + x];
    }
  }
  const n = w * h, spread = Math.sqrt(Math.max(0, squares / n - (total / n) ** 2)) + 0.03;
  for (let i = 0; i < n; i++) out[i] /= spread;
  return out;
}

// One layer: slide a 3 x 3 window over the picture and mix the channels.
function layer(x, w, h, weights, bias, [cin, cout, stride, gap]) {
  const W2 = Math.floor((w - 1) / stride) + 1, H2 = Math.floor((h - 1) / stride) + 1;
  const out = new Float32Array(W2 * H2 * cout);
  for (let oy = 0; oy < H2; oy++) for (let ox = 0; ox < W2; ox++) {
    const o = (oy * W2 + ox) * cout;
    for (let k = 0; k < cout; k++) out[o + k] = bias[k];
    for (let ky = 0; ky < 3; ky++) {
      const y = oy * stride + (ky - 1) * gap;
      if (y < 0 || y >= h) continue;
      for (let kx = 0; kx < 3; kx++) {
        const px = ox * stride + (kx - 1) * gap;
        if (px < 0 || px >= w) continue;
        const i = (y * w + px) * cin, base = (ky * 3 + kx) * cin * cout;
        for (let c = 0; c < cin; c++) {
          const v = x[i + c];
          if (v === 0) continue;
          const t = base + c * cout;
          for (let k = 0; k < cout; k++) out[o + k] += v * weights[t + k];
        }
      }
    }
    for (let k = 0; k < cout; k++) if (out[o + k] < 0) out[o + k] = 0;
  }
  return [out, W2, H2];
}

export function crackChances(grey, w, h) {
  let x = prepare(grey, w, h);
  model.layers.forEach((shape, i) => { [x, w, h] = layer(x, w, h, model.tables[i * 2], model.tables[i * 2 + 1], shape); });
  const [last, [bias]] = model.tables.slice(-2), n = last.length, out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) {
    let v = bias;
    for (let c = 0; c < n; c++) v += x[i * n + c] * last[c];
    out[i] = 1 / (1 + Math.exp(-v));
  }
  return { chances: out, w, h };
}

// picture: { data, width, height }. Joins the squares into cracks and drops tiny
// specks. Returns the biggest crack found, or null.
const SMALLEST = 0.006;                    // share of the picture
export function findCrack({ data, width, height }) {
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i++) grey[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  const { chances, w, h } = crackChances(grey, width, height);
  const seen = new Uint8Array(w * h);
  let best = null;
  for (let start = 0; start < chances.length; start++) {
    if (seen[start] || chances[start] < model.cut) continue;
    const cells = [start];
    let x0 = w, x1 = 0, y0 = h, y1 = 0, sum = 0;
    seen[start] = 1;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i], x = c % w, y = (c / w) | 0;
      sum += chances[c];
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx, ny = y + dy, n = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && !seen[n] && chances[n] >= model.cut) { seen[n] = 1; cells.push(n); }
      }
    }
    if (best && cells.length <= best.cells.length) continue;
    const length = Math.hypot(x1 - x0, y1 - y0);
    // A crack is long and thin. A blob or a full patch of texture is not.
    if (cells.length < SMALLEST * w * h || length < 0.18 * Math.min(w, h) || cells.length > 0.35 * w * h) continue;
    best = { cells, w, h, sure: sum / cells.length, length, across: ((x0 + x1) / 2 + 0.5) / w, down: ((y0 + y1) / 2 + 0.5) / h };
  }
  return best;
}
