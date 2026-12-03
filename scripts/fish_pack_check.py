"""Check the packed atlases of scripts/fish_ktx2.py against the grid atlases they were cut from.

    python scripts/fish_pack_check.py                   # every packed clip
    python scripts/fish_pack_check.py new_hop new_eat

For every frame, random points on her are looked up the way the viewer does (fish.js showFrame / setQuad: the
frame's box, its place in the packed atlas) and the way the grid atlas has them; both must give the same source
pixel, in the regular, the sharp and the normal atlas. Also checks that no frame's box cuts off any of her and that
the packed normal map on disk is what the packing makes. Prints OK or MISMATCH.
"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parent))
import fish_ktx2 as K

OUT = K.OUT
meta = json.loads((OUT / 'sprites.json').read_text(encoding='utf-8'))
ids = sys.argv[1:] or [k for k in meta['anims'] if 'pack' in meta['anims'][k]]
rng = np.random.default_rng(0)

def sample(img, s, t, down):        # nearest texel at texture coords (s, t), as WebGL would address them
    th, tw = img.shape[:2]
    x = np.clip(np.floor(s * tw).astype(int), 0, tw - 1)
    y = np.floor((t if down else 1 - t) * th).astype(int)
    return img[np.clip(y, 0, th - 1), x]

def packed_uv(rect, box, cellW, cellH, tw, th, down, u, v):   # fish.js showFrame (packed)
    ax, ay, cx, cy = rect[:4]; x0, y0, x1, y1 = box
    bottom = (ay - cy + y1 * cellH) / th; span = (y1 - y0) * cellH / th
    rep = ((x1 - x0) * cellW / tw, -span if down else span)
    off = ((ax - cx + x0 * cellW) / tw, bottom if down else 1 - bottom)
    return u * rep[0] + off[0], v * rep[1] + off[1]

worst = 0
for id_ in ids:
    a = meta['anims'][id_]; cols = a.get('cols') or meta['cols']; n = a['frames']
    rgba = lambda f: np.array(Image.open(OUT / f).convert('RGBA'))
    lo = rgba(a['file']); hi = rgba(a['hi']['file']); nrm = rgba(a['normal'])
    P = a['pack']
    # the packed atlases, rebuilt exactly as fish_ktx2 wrote them (before compression)
    lsz = (max(r[0] + K.up(r[4]) for r in P['lo']), max(r[1] + K.up(r[5]) for r in P['lo']))
    plo = K.compose(K.cells(lo, a['w'], a['h'], cols, n), P['lo'], lsz, 0)
    pn = K.compose(K.cells(nrm, a['w'], a['h'], cols, n), P['lo'], lsz, K.FLAT)
    H = a['hi']
    hsz = (max(r[0] + K.up(r[4]) for r in P['hi']), max(r[1] + K.up(r[5]) for r in P['hi']))
    phi = K.compose(K.cells(hi, H['w'], H['h'], H['cols'], n), P['hi'], hsz, 0)
    # the real atlas sizes are the packed size rounded up (fish_ktx2.pack): use the encoded files' headers
    import struct
    def ktx_size(f):
        b = (OUT / f).read_bytes()[:28 + 8]; return struct.unpack('<II', b[20:28])
    ktw, kth = ktx_size(a['ktx2']); htw, hth = ktx_size(H['ktx2'])
    nimg = Image.open(OUT / P['normal']); ntw, nth = nimg.size
    assert (ktw, kth) == (ntw, nth), (id_, ktw, kth, ntw, nth)
    def pad(img, w, h, fill):
        out = np.zeros((h, w, 4), np.uint8); out[:] = fill; out[:img.shape[0], :img.shape[1]] = img; return out
    plo = pad(plo, ktw, kth, 0); pn = pad(pn, ntw, nth, K.FLAT); phi = pad(phi, htw, hth, 0)
    # check the normal webp on disk is what we rebuilt
    assert np.array_equal(np.array(nimg.convert('RGBA')), pn), id_ + ': normal file differs'
    bad = 0
    for f in range(n):
        r = P['lo'][f]; box = (r[2] / a['w'], r[3] / a['h'], (r[2] + r[4]) / a['w'], (r[3] + r[5]) / a['h'])
        u, v = rng.random(4000), rng.random(4000)
        # grid reference: the same point as a fraction of the cell (y down), sampled in the grid atlas
        fx = box[0] + u * (box[2] - box[0]); fy = box[3] - v * (box[3] - box[1])
        col, row = f % cols, f // cols
        g_lo = lo[np.minimum((row * a['h'] + fy * a['h']).astype(int), lo.shape[0] - 1), np.minimum((col * a['w'] + fx * a['w']).astype(int), lo.shape[1] - 1)]
        g_n = nrm[np.minimum((row * a['h'] + fy * a['h']).astype(int), nrm.shape[0] - 1), np.minimum((col * a['w'] + fx * a['w']).astype(int), nrm.shape[1] - 1)]
        hc, hr = f % H['cols'], f // H['cols']
        g_hi = hi[np.minimum((hr * H['h'] + fy * H['h']).astype(int), hi.shape[0] - 1), np.minimum((hc * H['w'] + fx * H['w']).astype(int), hi.shape[1] - 1)]
        s, t = packed_uv(r, box, a['w'], a['h'], ktw, kth, True, u, v); p_lo = sample(plo, s, t, True)
        s, t = packed_uv(r, box, a['w'], a['h'], ntw, nth, False, u, v); p_n = sample(pn, s, t, False)
        s, t = packed_uv(P['hi'][f], box, H['w'], H['h'], htw, hth, True, u, v); p_hi = sample(phi, s, t, True)
        for g, p in ((g_lo, p_lo), (g_n, p_n), (g_hi, p_hi)):
            bad += int((np.abs(g.astype(int) - p.astype(int)).max(1) > 0).sum())
        # nothing of her is cut off: everything outside the box is empty in the grid cell
        cell = lo[row * a['h']:(row + 1) * a['h'], col * a['w']:(col + 1) * a['w'], 3].copy()
        cell[r[3]:r[3] + r[5], r[2]:r[2] + r[4]] = 0
        bad += int(cell.max() > 0) * 10**6
    print(f'{id_}: {n} frames, mismatched samples {bad} of {n * 4000 * 3}')
    worst = max(worst, bad)
print('OK' if worst == 0 else 'MISMATCH')
