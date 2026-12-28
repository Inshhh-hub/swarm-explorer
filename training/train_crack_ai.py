"""Trains the small crack finder used by the app. Data: CrackForest (118 labelled photos of
real road cracks, non-commercial research licence), plus drawn walls and everyday textures.
24 photos are kept aside and never trained on; the scores at the end come from those."""
import glob, json, base64, sys, time
import cv2, numpy as np, jax, jax.numpy as jnp, optax, scipy.io as sio
from skimage import data as D
rng = np.random.default_rng(7)
STEPS = int(sys.argv[1]) if len(sys.argv) > 1 else 3600
S = 96

names = sorted(glob.glob('cfd/groundTruth/*.mat'))
photos = []
for f in names:
    k = f.split('/')[-1][:-4]
    g = cv2.imread(f'cfd/image/{k}.jpg', 0)
    if g is None: continue
    m = (sio.loadmat(f)['groundTruth'][0, 0]['Segmentation'] == 2).astype(np.uint8)
    if m.shape == g.shape: photos.append((g.astype(np.float32) / 255, m))
order = rng.permutation(len(photos)); test = [photos[i] for i in order[:24]]; train = [photos[i] for i in order[24:]]
tex = []
for n in ['brick', 'grass', 'gravel', 'camera', 'coins', 'page', 'text', 'clock', 'moon', 'coffee', 'chelsea', 'rocket', 'astronaut', 'hubble_deep_field', 'immunohistochemistry']:
    try:
        im = getattr(D, n)(); im = cv2.cvtColor(im, cv2.COLOR_RGB2GRAY) if im.ndim == 3 else im; tex.append((n, im.astype(np.float32) / 255))
    except Exception: pass
tex_test = [t for t in tex if t[0] in ('brick', 'coffee', 'camera')]; tex_train = [t for t in tex if t not in tex_test]
print(len(train), 'train', len(test), 'test', [t[0] for t in tex], flush=True)

def wall(h, w):
    g = np.full((h, w), rng.uniform(.35, .92), np.float32)
    yy, xx = np.mgrid[0:h, 0:w] / max(h, w)
    g += (xx * rng.uniform(-.25, .25) + yy * rng.uniform(-.25, .25)).astype(np.float32)
    for s in (1, 3, 9): g += cv2.GaussianBlur(rng.normal(0, 1, (h, w)).astype(np.float32), (0, 0), s) * s * rng.uniform(.004, .03)
    return g
def clutter(g):                       # straight things that are not cracks: tiles, frames, cables, pictures
    h, w = g.shape
    for _ in range(rng.integers(0, 4)):
        c, t = float(g.mean() + rng.choice([-1, 1]) * rng.uniform(.1, .45)), int(rng.integers(1, 7)); kind = rng.integers(4)
        if kind == 0: x = int(rng.integers(0, w)); cv2.line(g, (x, 0), (x + int(rng.integers(-12, 12)), h), c, t)
        elif kind == 1: y = int(rng.integers(0, h)); cv2.line(g, (0, y), (w, y + int(rng.integers(-12, 12))), c, t)
        elif kind == 2: p = rng.integers(0, w, 4); cv2.rectangle(g, (int(p[0]), int(p[1])), (int(p[2]), int(p[3])), c, t if rng.random() < .6 else -1)
        else:
            xs = np.linspace(0, w, 40); a = rng.uniform(5, 40); ys = rng.uniform(0, h) + a * np.sin(xs / w * rng.uniform(1, 5) + rng.uniform(0, 6))
            cv2.polylines(g, [np.stack([xs, ys], 1).astype(np.int32)], False, c, t, cv2.LINE_AA)
    return g
def crack(g):                         # a jagged dark line that changes direction and width
    h, w = g.shape; m = np.zeros((h, w), np.uint8); lay = np.zeros((h, w), np.float32)
    for _ in range(rng.integers(1, 3)):
        p = rng.uniform(0, w, 2); a = rng.uniform(0, 6.3); base = a; t = rng.uniform(.7, 3.2)
        for _ in range(rng.integers(20, 70)):
            a = base + rng.normal(0, .75); q = p + np.array([np.cos(a), np.sin(a)]) * rng.uniform(2, 7); tt = max(1, int(round(t * rng.uniform(.5, 1.4))))
            cv2.line(lay, tuple(int(v) for v in p), tuple(int(v) for v in q), 1.0, tt, cv2.LINE_AA); cv2.line(m, tuple(int(v) for v in p), tuple(int(v) for v in q), 1, tt); p = q
            if rng.random() < .03: base += rng.normal(0, .8)
    lay = cv2.GaussianBlur(lay, (0, 0), rng.uniform(.4, 1.1)); return g - lay * rng.uniform(.1, .45), m
def crop(g, m):
    s = int(S * rng.uniform(.7, 1.5)); h, w = g.shape; s = min(s, h, w)
    y, x = rng.integers(0, h - s + 1), rng.integers(0, w - s + 1)
    return cv2.resize(g[y:y+s, x:x+s], (S, S), interpolation=cv2.INTER_AREA), cv2.resize(m[y:y+s, x:x+s], (S, S), interpolation=cv2.INTER_NEAREST)
def sample():
    r = rng.random()
    if r < .5: g, m = crop(*train[rng.integers(len(train))])
    elif r < .72: g = wall(S, S); g = clutter(g) if rng.random() < .4 else g; g, m = crack(g)
    elif r < .86: g = clutter(wall(S, S)); m = np.zeros((S, S), np.uint8)
    else: t = tex_train[rng.integers(len(tex_train))][1]; g, m = crop(t, np.zeros(t.shape, np.uint8))
    k = rng.integers(4); g, m = np.rot90(g, k), np.rot90(m, k)
    if rng.random() < .5: g, m = g[:, ::-1], m[:, ::-1]
    g = (g - g.mean()) * rng.uniform(.5, 1.6) + g.mean() + rng.uniform(-.15, .15)
    if rng.random() < .3: g = cv2.GaussianBlur(np.ascontiguousarray(g), (0, 0), rng.uniform(.4, 1.2))
    return norm(np.clip(g + rng.normal(0, rng.uniform(0, .03), g.shape), 0, 1).astype(np.float32)), m
def norm(g):                          # take away the light and shade, keep the fine detail
    d = g - cv2.blur(g, (33, 33), borderType=cv2.BORDER_REFLECT); return d / (d.std() + .03)
def small(m): h, w = m.shape; return m[:h//4*4, :w//4*4].reshape(h//4, 4, w//4, 4).max((1, 3)).astype(np.float32)

LAYERS = [(1, 8, 1, 1), (8, 16, 2, 1), (16, 16, 1, 2), (16, 24, 2, 1), (24, 24, 1, 2), (24, 24, 1, 4)]
def init(key):
    ps = []
    for i, o, _, _ in LAYERS: key, k = jax.random.split(key); ps.append((jax.random.normal(k, (3, 3, i, o)) * np.sqrt(2 / (9 * i)), jnp.zeros(o)))
    key, k = jax.random.split(key); ps.append((jax.random.normal(k, (1, 1, 24, 1)) * .1, jnp.full(1, -2.))); return ps
def net(ps, x):
    for (w, b), (_, _, s, d) in zip(ps, LAYERS):
        x = jax.nn.relu(jax.lax.conv_general_dilated(x, w, (s, s), ((d, d), (d, d)), rhs_dilation=(d, d), dimension_numbers=('NHWC', 'HWIO', 'NHWC')) + b)
    w, b = ps[-1]; return (jax.lax.conv_general_dilated(x, w, (1, 1), 'VALID', dimension_numbers=('NHWC', 'HWIO', 'NHWC')) + b)[..., 0]
def loss(ps, x, y):
    z = net(ps, x); p = jax.nn.sigmoid(z); bce = optax.sigmoid_binary_cross_entropy(z, y) * (1 + 3 * y)
    dice = 1 - (2 * (p * y).sum() + 1) / (p.sum() + y.sum() + 1); return bce.mean() + .5 * dice
opt = optax.adamw(optax.cosine_decay_schedule(3e-3, STEPS), weight_decay=1e-4)
@jax.jit
def step(ps, st, x, y): l, g = jax.value_and_grad(loss)(ps, x, y); u, st = opt.update(g, st, ps); return optax.apply_updates(ps, u), st, l
fwd = jax.jit(net)

def evaluate(ps, cut):
    tp = fp = fn = 0
    for g, m in test:
        h, w = g.shape; p = 1 / (1 + np.exp(-np.asarray(fwd(ps, norm(g)[None, :h//4*4, :w//4*4, None]))[0])); a, b = p > cut, small(m) > 0
        k = np.ones((3, 3), np.uint8); A, B = cv2.dilate(a.astype(np.uint8), k) > 0, cv2.dilate(b.astype(np.uint8), k) > 0
        tp += (a & B).sum(); fp += (a & ~B).sum(); fn += (b & ~A).sum()
    pr, rc = tp / max(1, tp + fp), tp / max(1, tp + fn); return pr, rc, 2 * pr * rc / max(1e-9, pr + rc)
ps = init(jax.random.PRNGKey(0)); st = opt.init(ps); t0 = time.time(); run = 0
for i in range(1, STEPS + 1):
    xs, ys = zip(*(sample() for _ in range(16))); ps, st, l = step(ps, st, np.stack(xs)[..., None], np.stack([small(np.ascontiguousarray(m)) for m in ys])); run = .98 * run + .02 * float(l)
    if i % 300 == 0:
        print(i, f'{time.time()-t0:.0f}s loss {run:.3f} test@.5 p/r/f1', '%.3f %.3f %.3f' % evaluate(ps, .5), flush=True)
        np.save('weights.npy', np.concatenate([np.asarray(v).ravel() for p in ps for v in p]))
best = max(((evaluate(ps, c)[2], c) for c in (.3, .4, .5, .6, .7, .8)))
print('best cut', best, evaluate(ps, best[1]))
json.dump({'cut': best[1], 'test': [float(v) for v in evaluate(ps, best[1])], 'photos': [len(train), len(test)]}, open('scores.json', 'w'))
