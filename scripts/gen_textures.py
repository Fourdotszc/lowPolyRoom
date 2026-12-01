"""
Generate the room's textures with the Codex CLI (image generation tool), then build PBR map sets.

    python scripts/gen_textures.py                 # generate whatever is missing in textures/raw, then post-process
    python scripts/gen_textures.py plaid_purple    # force-regenerate specific textures
    python scripts/gen_textures.py --post          # only re-run the post-processing / PBR map derivation

Raw images land in textures/raw/<name>.png.  Final game-ready maps in textures/:
    <name>.png       base colour (albedo)
    <name>_n.png     tangent-space normal map (OpenGL / +Y, as used by Blender and glTF)
    <name>_orm.png   R = ambient occlusion, G = roughness, B = metallic   (glTF packing)

Surface materials (wood, fabric, plaster...) are generated as photo-scan style albedo maps; pictures
(paintings, wallpaper, rug print, window view) stay illustrated to match the reference art.
Tileable albedos are made seamless by 2x2 mirror tiling (2048 px); plaid is cropped to whole periods.
Normal / ORM maps are derived from the albedo (or from a procedural weave / fuzz height field),
so they are pixel-aligned with the base colour by construction.
"""
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "textures", "raw")
OUT = os.path.join(ROOT, "textures")
REF = os.path.join(ROOT, "reference", "ref_iso.png")

ART = ("Art style: cozy stylized anime / hand-painted illustration that matches the attached reference "
       "image of a purple whale-themed bedroom. ")
PHOTO = ("Style: PHOTOREALISTIC material texture, like a professionally photo-scanned PBR base-colour (albedo) map: "
         "real-world surface detail, shot straight-on (orthographic) under perfectly diffuse, shadowless, "
         "cross-polarised studio light, so there are NO shadows, NO specular highlights, NO vignette, NO perspective. "
         "The material fills the entire image edge to edge with uniform scale and uniform brightness; no objects, "
         "no borders, no text. Use the attached room image only as a colour-palette reference. ")
SWATCH = ("It must be a FLAT orthographic texture swatch that fills the entire image edge to edge: "
          "completely even lighting, no shadows, no highlights, no vignette, no perspective, no objects, "
          "no borders, no text. ")

# name -> (size, kind, style, prompt)
#   kind: "tile" (mirror-tiled) | "period" (cropped to whole pattern periods) | "raw" | aspect ratio (float)
TEXTURES = {
    "floor_wood": ("1024x1024", "tile", PHOTO,
                   "Hardwood plank floor seen straight from above: long boards running horizontally (left to right), "
                   "8 rows of boards, tight dark seams, staggered end joints, natural fine grain with a few small knots, "
                   "satin lacquer. Colour: warm cherry / chestnut brown with a slight rosy-plum tint (around #8f4f3f)."),
    "wall_wood": ("1024x1024", "tile", PHOTO,
                  "Vertical tongue-and-groove wooden wall panelling: 6 boards running top to bottom, narrow darker "
                  "V-grooves between boards, stained wood with visible natural grain. Colour: dusky plum-brown / "
                  "mauve-brown stain (around #7a4452)."),
    "furniture_wood": ("1024x1024", "tile", PHOTO,
                       "Smooth solid cherry-wood furniture surface with fine straight horizontal grain, no plank seams, "
                       "no knots, satin finish. Colour: warm medium reddish-brown (around #9a5a40)."),
    "desk_wood": ("1024x1024", "tile", PHOTO,
                  "Solid-wood desktop made of 5 wide planks running horizontally, very tight seams, rich fine grain, "
                  "smooth oiled finish. Colour: warm honey-cherry brown, slightly orange (around #a8623f)."),
    "plaid_purple": ("1024x1024", "period", PHOTO,
                     "Close-up of soft brushed cotton flannel in a gingham / buffalo-check pattern: a perfectly straight, "
                     "axis-aligned grid of equal squares, exactly 6 checks across and 6 checks down, visible fine "
                     "weave and slight fuzz. Colours: deep purple (#6a55b5), mid lavender (#9c88da) and pale "
                     "lilac-cream (#e9dcf5)."),
    "knit_cream": ("1024x1024", "tile", PHOTO,
                   "Close-up of a chunky hand-knitted merino wool blanket: thick braided cables running vertically, "
                   "soft fuzzy yarn fibres. Colour: warm cream / pale peach (#f3dccd)."),
    "curtain_whale": ("1024x1024", "tile", ART,
                      "Curtain fabric: lavender-purple cloth (#8468cc) printed with CLEARLY VISIBLE pale-lilac / pinkish "
                      "(#d9c2f5) thin line-art: a few large cute whale outlines (each about a third of the image wide), "
                      "small cloud outlines, and constellation lines with star dots, evenly scattered with generous "
                      "spacing. " + SWATCH),
    "rug_fuzzy": ("1024x1024", "tile", PHOTO,
                  "Top-down close-up of a deep shaggy / sherpa pile rug: dense curly tufts of yarn. Colour: soft "
                  "lavender purple (#a98cd0)."),
    "ceiling_plaster": ("1024x1024", "tile", PHOTO,
                        "Painted plaster ceiling: matte emulsion paint with a very subtle roller stipple and faint "
                        "trowel variation, clean and even. Colour: dusky mauve-purple (#7b4f8f)."),
    "upholstery": ("1024x1024", "tile", PHOTO,
                   "Close-up of upholstery fabric: soft woven chenille / boucle weave with fine nubby texture. "
                   "Colour: muted greyish lavender (#8f7fb5)."),
    "book_spines": ("1536x1024", "raw", PHOTO,
                    "A row of EXACTLY 8 hardcover book spines standing upright side by side, seen straight-on. All 8 "
                    "spines have exactly the same width (one eighth of the image each) and run the full height of the "
                    "image; they touch each other with no gaps and fill the whole image edge to edge - no shelf, no "
                    "background. Cloth-bound covers, each a different colour from left to right: deep purple, lavender, "
                    "blush pink, navy blue, cream, plum, dusty rose, periwinkle blue. Each spine has small gold-foil "
                    "decoration: thin bands near top and bottom, a tiny whale or star emblem and abstract title bars "
                    "(no readable letters)."),
    "rug_whale": ("1024x1024", 0.9,
                  ART,
                  "Top-down design of a rug, almost square (slightly taller than wide): purple background (#7c5fb6), "
                  "one big cute pale-lilac whale swimming horizontally in the centre, stylized lilac clouds in the "
                  "corners and along the edges, tiny stars, and a thin lighter border line just inside the edge. The "
                  "rug design fills the whole image edge to edge: no floor, no fringe, no perspective, no shadows, "
                  "no text."),
    "painting_whale_1": ("1536x1024", 1.23, ART,
                         "A painting: a cute rounded whale flying through a deep-blue starry night sky above layered "
                         "purple and violet clouds. Keep the whale in the centre. The picture fills the whole image: "
                         "no frame, no wall, no text."),
    "painting_whale_2": ("1536x1024", 1.23, ART,
                         "A painting: a cute rounded whale diving between big purple-pink clouds at night, crescent "
                         "moon and a few stars, deep-blue sky. Keep the whale in the centre. The picture fills the whole "
                         "image: no frame, no wall, no text."),
    "monitor_wallpaper": ("1536x1024", 1.74, ART,
                          "A desktop wallpaper: a cute pale-lilac whale flying upward in a violet-blue sky, pink-purple "
                          "clouds along the bottom, small stars. Keep the important content in the central horizontal "
                          "band. No UI, no icons, no text, no monitor frame."),
    "window_night": ("1536x1024", 2.44, ART,
                     "The view out of a window on a rainy night, wide panorama: dark blue sky, dark-blue silhouettes of "
                     "leafy trees, a row of small warm orange glowing lights with soft bokeh across the lower third, "
                     "thin vertical rain streaks. Keep all the important content in the central horizontal band. "
                     "No window frame, no interior, no text."),
    "sky_night": ("1536x1024", "skyh", ART,
                  "A dreamy night-sky backdrop for a game scene, wide panorama: deep indigo-blue at the top fading "
                  "through violet to a soft pink-magenta glow along the very bottom edge (the horizon); many small "
                  "stars and a faint milky-way band. NO moon, NO clouds, NO trees, NO ground, no text. Smooth painterly "
                  "gradient that fills the whole image."),
    "sky_day": ("1536x1024", "skyh", ART,
                "A bright, dreamy DAYTIME sky backdrop for a game scene, wide panorama: soft azure blue at the top "
                "fading to a pale peach-pink haze along the very bottom edge (the horizon); a few soft, fluffy pastel "
                "cumulus clouds, mostly in the lower half. NO sun disc, NO moon, NO birds, NO trees, NO ground, no "
                "text. Smooth painterly anime style that fills the whole image."),
    "sky_dusk": ("1536x1024", "skyh", ART,
                 "A dreamy DUSK / sunset sky backdrop for a game scene, wide panorama: deep violet-blue at the top fading "
                 "through magenta and rose to a glowing orange-gold band along the very bottom edge (the horizon); a few "
                 "long, thin clouds lit pink and orange from below, and two or three faint early stars near the top. "
                 "NO sun disc, NO moon, NO birds, NO trees, NO ground, no text. Smooth painterly anime style that fills "
                 "the whole image."),
    "moon_pink": ("1024x1024", "raw", ART,
                  "A huge full moon, soft pink-lilac (from #f0b6f7 to #c58af0) with gentle painterly craters and a "
                  "slightly brighter rim, perfectly centred and filling the image so that the round disc touches all "
                  "four edges. Pure black background outside the disc. No stars, no clouds, no text."),
    "aquarium_bg": ("1536x1024", 1.85, ART,
                    "The glowing backdrop inside a fish tank: luminous underwater gradient, bright cyan-blue at the top "
                    "fading to deep royal blue at the bottom, soft vertical light rays from above, a few tiny bubbles. "
                    "No fish, no plants, no rocks, no glass, no frame, no text. Fills the whole image."),
}

# name -> PBR derivation settings
#   src: "lum" (height from albedo luminance, high-passed at `hp` px), "weave", "fuzz", "canvas", "plaster"
PBR = {
    "floor_wood":       dict(src="lum", hp=10, nstr=0.55, rough=0.30, rvar=0.20, ao=0.6),
    "wall_wood":        dict(src="lum", hp=10, nstr=0.65, rough=0.58, rvar=0.15, ao=0.6),
    "furniture_wood":   dict(src="lum", hp=5, nstr=0.25, rough=0.40, rvar=0.12, ao=0.2),
    "desk_wood":        dict(src="lum", hp=8, nstr=0.35, rough=0.27, rvar=0.15, ao=0.4),
    "plaid_purple":     dict(src="lum", hp=2.5, nstr=0.5, rough=0.88, rvar=0.06, ao=0.25),
    "knit_cream":       dict(src="lum", hp=16, nstr=1.8, rough=0.92, rvar=0.05, ao=0.8),
    "curtain_whale":    dict(src="weave", period=4, nstr=0.3, rough=0.80, rvar=0.05, ao=0.15),
    "rug_fuzzy":        dict(src="lum", hp=7, nstr=1.2, rough=0.96, rvar=0.03, ao=0.6),
    "ceiling_plaster":  dict(src="lum", hp=6, nstr=0.35, rough=0.92, rvar=0.04, ao=0.15),
    "upholstery":       dict(src="lum", hp=4, nstr=0.8, rough=0.9, rvar=0.05, ao=0.4),
    "rug_whale":        dict(src="fuzz", nstr=0.8, rough=0.96, rvar=0.03, ao=0.4),
    "painting_whale_1": dict(src="canvas", nstr=0.4, rough=0.55, rvar=0.08, ao=0.2),
    "painting_whale_2": dict(src="canvas", nstr=0.4, rough=0.55, rvar=0.08, ao=0.2),
}
# generic detail maps for flat-colour materials (no albedo): name -> settings
GENERIC = {
    "fabric":  dict(src="weave", period=8, nstr=0.5, rough=0.86, rvar=0.06, ao=0.25),
    "fuzz":    dict(src="fuzz", nstr=0.8, rough=0.95, rvar=0.03, ao=0.4),
    "plaster": dict(src="plaster", nstr=0.3, rough=0.9, rvar=0.05, ao=0.1),
}
BOOKS_N = 8               # spines in the book atlas
BOOK_COVER_ROW = 0.2      # bottom fraction of the atlas holding the plain cover-cloth tiles


# ----------------------------------------------------------------------------------------
# codex image generation
# ----------------------------------------------------------------------------------------
def run_codex(name):
    size, kind, style, prompt = TEXTURES[name]
    rel = f"textures/raw/{name}.png"
    full = (f"Use your built-in image generation tool (do NOT draw it with code or scripts) to create ONE image, "
            f"size {size}, and save it as {rel} (PNG) inside the current working directory. "
            f"{style}Image content: {prompt} "
            f"After saving, print the final file path and stop. Do not create or modify any other files.")
    codex = shutil.which("codex") or "codex"
    cmd = [codex, "exec", "--skip-git-repo-check", "-s", "workspace-write", "-C", ROOT, "-i", REF, "-"]
    print("[gen] start", name, flush=True)
    try:
        p = subprocess.run(cmd, input=full, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=900)
        ok = os.path.exists(os.path.join(RAW, name + ".png"))
        print(f"[gen] {'ok  ' if ok else 'FAIL'} {name} (exit {p.returncode})", flush=True)
        if not ok:
            print((p.stdout or "")[-1500:], (p.stderr or "")[-1500:], flush=True)
    except Exception as e:
        print("[gen] ERROR", name, e, flush=True)


# ----------------------------------------------------------------------------------------
# PBR map derivation
# ----------------------------------------------------------------------------------------
def blur(h, sigma):
    """Periodic gaussian blur (FFT) -- keeps tileable maps tileable."""
    H, W = h.shape
    fy = np.fft.fftfreq(H)[:, None]
    fx = np.fft.fftfreq(W)[None, :]
    g = np.exp(-2 * (np.pi ** 2) * (sigma ** 2) * (fx ** 2 + fy ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(h) * g))


def norm01(h):
    lo, hi = np.percentile(h, 1), np.percentile(h, 99)
    return np.clip((h - lo) / max(hi - lo, 1e-6), 0, 1)


def noise(shape, sigma, seed):
    rng = np.random.default_rng(seed)
    return norm01(blur(rng.standard_normal(shape), sigma))


def weave(shape, period):
    H, W = shape
    y, x = np.mgrid[0:H, 0:W].astype(np.float64)
    h = 0.5 + 0.5 * np.sin(2 * np.pi * x / period) * np.sin(2 * np.pi * y / period)
    return norm01(0.8 * h + 0.2 * noise(shape, 1.2, 1))


def lum(a):
    return a @ np.array([0.299, 0.587, 0.114])


def height_for(cfg, albedo, shape):
    src = cfg["src"]
    if src == "lum":
        L = lum(albedo)
        return norm01(blur(L - blur(L, cfg["hp"]), 0.7))
    if src == "weave":
        return weave(shape, cfg["period"])
    if src == "fuzz":
        return norm01(0.6 * noise(shape, 2.0, 2) + 0.4 * noise(shape, 5.0, 3))
    if src == "plaster":
        return norm01(0.5 * noise(shape, 6.0, 4) + 0.5 * noise(shape, 18.0, 5))
    if src == "canvas":
        L = lum(albedo)
        strokes = norm01(L - blur(L, 3))
        return norm01(0.6 * weave(shape, 6) + 0.4 * strokes)
    raise ValueError(src)


def normal_from_height(h, nstr):
    s = nstr * 6.0
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
    dy = (np.roll(h, 1, 0) - np.roll(h, -1, 0)) * 0.5       # v points up (row 0 = top)
    n = np.dstack([-dx * s, -dy * s, np.ones_like(h)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n


def save_rgb(arr, name):
    Image.fromarray(np.uint8(np.clip(arr, 0, 1) * 255 + 0.5)).save(os.path.join(OUT, name))


def write_pbr(name, cfg, albedo=None, shape=(1024, 1024)):
    if albedo is not None:
        shape = albedo.shape[:2]
    h = height_for(cfg, albedo, shape)
    save_rgb(normal_from_height(h, cfg["nstr"]) * 0.5 + 0.5, name + "_n.png")
    cav = np.clip((blur(h, 4) - h) * 3.0, 0, 1)
    ao = 1.0 - cfg["ao"] * cav
    rough = np.clip(cfg["rough"] + cfg["rvar"] * (0.5 - h) * 2.0, 0.04, 1.0)
    save_rgb(np.dstack([ao, rough, np.zeros_like(h)]), name + "_orm.png")
    print("[pbr]", name, shape)


def periodic_crop(im):
    """Crop a regular pattern (plaid) to a whole number of periods so that it repeats seamlessly."""
    a = np.asarray(im.convert("RGB"), dtype=np.float64) / 255.0
    L = lum(a)
    out = []
    for axis in (1, 0):                       # x period from column means, y period from row means
        sig = L.mean(axis=0 if axis == 1 else 1)
        sig = sig - sig.mean()
        ac = np.correlate(sig, sig, mode="full")[len(sig) - 1:]
        lo, hi = len(sig) // 12, len(sig) // 2 + 20
        p = lo + int(np.argmax(ac[lo:hi]))
        n = max(1, len(sig) // p)
        out.append((p, n))
    (px, nx), (py, ny) = out
    print(f"[post] plaid period: {px}px x {py}px -> {nx} x {ny} periods")
    return im.crop((0, 0, px * nx, py * ny)).resize((1024, 1024), Image.LANCZOS)


def make_book_atlas(im):
    """Spines row (top 80%) + per-book plain cover-cloth tiles (bottom 20%), with gold foil as real metal."""
    im = im.convert("RGB").resize((1536, 1024), Image.LANCZOS)
    a = np.asarray(im, dtype=np.float64) / 255.0
    H, Wd = a.shape[:2]
    cw = Wd // BOOKS_N
    rows = int(round(H * BOOK_COVER_ROW / (1 - BOOK_COVER_ROW)))
    atlas = np.zeros((H + rows, Wd, 3))
    atlas[:H] = a
    cols = []
    for i in range(BOOKS_N):
        patch = a[:, i * cw + cw // 4:(i + 1) * cw - cw // 4].reshape(-1, 3)
        col = np.median(patch, axis=0)
        cols.append([int(round(c * 255)) for c in col])
        atlas[H:, i * cw:(i + 1) * cw] = col
    grain = (noise(atlas.shape[:2], 1.0, 11) - 0.5) * 0.06
    atlas[H:] += grain[H:, :, None]
    save_rgb(atlas, "book_spines.png")
    # gold foil mask: warm, bright, saturated pixels in the spine row
    r, g, b = atlas[..., 0], atlas[..., 1], atlas[..., 2]
    mx, mn = atlas.max(axis=2), atlas.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1e-6)
    gold = (r > 0.62) & (g > 0.45) & (b < g * 0.92) & (r > b * 1.25) & (sat > 0.22)
    gold[H:] = False
    gm = np.clip(blur(gold.astype(np.float64), 0.8), 0, 1)
    cloth = weave(atlas.shape[:2], 4)
    h = norm01(0.55 * cloth + 0.45 * norm01(lum(atlas) - blur(lum(atlas), 3))) * (1 - gm) + gm * 0.35
    save_rgb(normal_from_height(h, 0.45) * 0.5 + 0.5, "book_spines_n.png")
    rough = 0.78 * (1 - gm) + 0.28 * gm
    save_rgb(np.dstack([np.ones_like(gm), rough, gm]), "book_spines_orm.png")
    print("[pbr] book_spines", atlas.shape[:2], "cover colours:", cols)


def post():
    for name, (size, kind, style, _) in TEXTURES.items():
        src = os.path.join(RAW, name + ".png")
        if not os.path.exists(src):
            continue
        im = Image.open(src).convert("RGB")
        if name == "book_spines":
            make_book_atlas(im)
            continue
        if kind == "period":
            im = periodic_crop(im)
        elif kind == "tile":
            w, h = im.size
            s = min(w, h)
            im = im.crop(((w - s) // 2, (h - s) // 2, (w - s) // 2 + s, (h - s) // 2 + s)).resize((1024, 1024), Image.LANCZOS)
            big = Image.new("RGB", (2048, 2048))
            big.paste(im, (0, 0))
            big.paste(im.transpose(Image.FLIP_LEFT_RIGHT), (1024, 0))
            big.paste(im.transpose(Image.FLIP_TOP_BOTTOM), (0, 1024))
            big.paste(im.transpose(Image.ROTATE_180), (1024, 1024))
            im = big                           # keep the full 2048 px (no detail lost)
        elif kind == "skyh":                   # mirror horizontally -> seamless 3:1 panorama
            w, h = im.size
            big = Image.new("RGB", (2 * w, h))
            big.paste(im, (0, 0))
            big.paste(im.transpose(Image.FLIP_LEFT_RIGHT), (w, 0))
            im = big.resize((3072, 1024), Image.LANCZOS)
        elif kind != "raw":
            w, h = im.size
            if w / h > kind:
                nw = round(h * kind)
                im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
            else:
                nh = round(w / kind)
                im = im.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
            if im.width > 1024:
                im = im.resize((1024, round(1024 * im.height / im.width)), Image.LANCZOS)
        im.save(os.path.join(OUT, name + ".png"))
        print("[post]", name, im.size)
        if name in PBR:
            write_pbr(name, PBR[name], np.asarray(im, dtype=np.float64) / 255.0)
    for name, cfg in GENERIC.items():
        write_pbr(name, cfg)
    make_fog_card()


def make_fog_card():
    """Procedural RGBA gradient for the atmospheric fog cards: dense at the bottom, clear at the top."""
    h, w = 512, 64
    v = np.linspace(1.0, 0.0, h)[:, None] * np.ones((1, w))        # 1 at the bottom row ... 0 at the top
    alpha = np.clip(v, 0, 1) ** 1.7
    lo, hi = np.array([0.80, 0.52, 0.86]), np.array([0.48, 0.42, 0.86])   # pink haze near the ground -> violet
    rgb = lo[None, None, :] * v[..., None] + hi[None, None, :] * (1 - v[..., None])
    img = np.dstack([rgb, alpha[..., None]])[::-1][::-1]
    arr = np.uint8(np.clip(img, 0, 1) * 255 + 0.5)[::-1]            # row 0 = top of the image
    Image.fromarray(arr, "RGBA").save(os.path.join(OUT, "fog_card.png"))
    print("[post] fog_card", arr.shape)


if __name__ == "__main__":
    os.makedirs(RAW, exist_ok=True)
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if "--post" not in sys.argv:
        todo = args or [n for n in TEXTURES if not os.path.exists(os.path.join(RAW, n + ".png"))]
        for n in args:
            p = os.path.join(RAW, n + ".png")
            if os.path.exists(p):
                os.remove(p)
        with ThreadPoolExecutor(max_workers=4) as ex:
            list(ex.map(run_codex, todo))
    post()
