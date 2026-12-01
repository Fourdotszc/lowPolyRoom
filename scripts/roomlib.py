"""
Modelling + PBR material helpers used by build_room.py (Blender 5.x).

MB is a small mesh builder: primitives (bevelled boxes, lathes, swept tubes, cushions, ...) are
accumulated into one mesh per object with per-face materials and UVs, then smooth-shaded with
sharp edges by angle.
"""
import bpy
import bmesh
import math
import os
from mathutils import Vector, Matrix, Euler
from mathutils import geometry as mgeo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEX = os.path.join(ROOT, "textures")
R = math.radians


def hexc(h):
    h = h.lstrip("#")
    r, g, b = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    f = lambda c: c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (f(r), f(g), f(b))


def M4(loc=(0, 0, 0), rot=(0, 0, 0)):
    return Matrix.Translation(Vector(loc)) @ Euler(rot, "XYZ").to_matrix().to_4x4()


def sgn(x):
    return -1.0 if x < 0 else 1.0


# --------------------------------------------------------------------------------------
# PBR materials
# --------------------------------------------------------------------------------------
_images = {}


def _img(filename, data=False):
    path = os.path.join(TEX, filename)
    if not os.path.exists(path):
        print("[tex] missing:", filename)
        return None
    key = (filename, data)
    if key not in _images:
        im = bpy.data.images.load(path)
        if data:
            im.colorspace_settings.name = "Non-Color"
        _images[key] = im
    return _images[key]


def _gltf_output_group():
    """Node group recognised by the glTF exporter for the ambient-occlusion channel."""
    name = "glTF Material Output"
    g = bpy.data.node_groups.get(name)
    if g is None:
        g = bpy.data.node_groups.new(name, "ShaderNodeTree")
        g.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        g.nodes.new("NodeGroupInput")
    return g


def pbr(name, color="#ffffff", tex=None, nrm=None, orm=None, rough=0.8, metal=0.0, nstr=1.0,
        emit=0.0, alpha=1.0, clamp=False, sheen=0.0, coat=0.0, ior=None, tile=1.0, tint=None,
        tex_alpha=False):
    """
    Principled-BSDF PBR material.
      tex  : base-colour texture file (sRGB)            color : fallback / flat base colour
      nrm  : tangent-space normal map file               nstr  : normal strength
      orm  : packed AO(R) / roughness(G) / metallic(B)   rough, metal : scalar values when no ORM map
      tile : UV repeat multiplier for all maps of this material (Mapping node -> KHR_texture_transform)
    """
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    b = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if b is None:
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        b = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(b.outputs[0], out.inputs[0])
    rgb = hexc(color)
    b.inputs["Base Color"].default_value = (*rgb, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if ior:
        b.inputs["IOR"].default_value = ior
    ext = "EXTEND" if clamp else "REPEAT"
    mapping = None
    if tile != 1.0:
        uvn = nt.nodes.new("ShaderNodeUVMap")
        uvn.location = (-1300, 0)
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.location = (-1100, 0)
        mapping.inputs["Scale"].default_value = (tile, tile, 1.0)
        nt.links.new(uvn.outputs["UV"], mapping.inputs["Vector"])

    def teximg(img, loc):
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image, t.extension, t.location = img, ext, loc
        if mapping is not None:
            nt.links.new(mapping.outputs["Vector"], t.inputs["Vector"])
        return t

    timg = _img(tex) if tex else None
    if timg:
        t = teximg(timg, (-520, 300))
        if tint:                      # texture x constant colour (exported as baseColorFactor)
            mx = nt.nodes.new("ShaderNodeMix")
            mx.data_type, mx.blend_type, mx.location = "RGBA", "MULTIPLY", (-260, 300)
            mx.inputs[0].default_value = 1.0
            mx.inputs[7].default_value = (*hexc(tint), 1.0)
            nt.links.new(t.outputs["Color"], mx.inputs[6])
            nt.links.new(mx.outputs[2], b.inputs["Base Color"])
        else:
            nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
        if emit > 0:
            nt.links.new(t.outputs["Color"], b.inputs["Emission Color"])
        if tex_alpha:                 # opacity from the texture's alpha channel (fog cards, cut-outs)
            nt.links.new(t.outputs["Alpha"], b.inputs["Alpha"])
            try:
                m.surface_render_method = "BLENDED"
            except Exception:
                m.blend_method = "BLEND"
    if emit > 0:
        if not timg:
            b.inputs["Emission Color"].default_value = (*rgb, 1.0)
        b.inputs["Emission Strength"].default_value = emit

    oimg = _img(orm, data=True) if orm else None
    if oimg:
        t = teximg(oimg, (-820, 0))
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-520, 0)
        nt.links.new(t.outputs["Color"], sep.inputs[0])
        nt.links.new(sep.outputs[1], b.inputs["Roughness"])
        nt.links.new(sep.outputs[2], b.inputs["Metallic"])
        try:
            go = nt.nodes.new("ShaderNodeGroup")
            go.node_tree = _gltf_output_group()
            go.location = (-200, -420)
            nt.links.new(sep.outputs[0], go.inputs["Occlusion"])
        except Exception as e:
            print("[mat] no glTF occlusion group:", e)

    nimg = _img(nrm, data=True) if nrm else None
    if nimg:
        t = teximg(nimg, (-820, -320))
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.location = (-520, -320)
        nm.inputs["Strength"].default_value = nstr
        nt.links.new(t.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])

    if sheen > 0:
        try:
            b.inputs["Sheen Weight"].default_value = sheen
            b.inputs["Sheen Roughness"].default_value = 0.5
        except Exception:
            pass
    if coat > 0:
        try:
            b.inputs["Coat Weight"].default_value = coat
            b.inputs["Coat Roughness"].default_value = 0.1
        except Exception:
            pass
    if alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
        try:
            m.surface_render_method = "BLENDED"
        except Exception:
            m.blend_method = "BLEND"
    m.diffuse_color = (*rgb, alpha)
    m.roughness = rough
    m.metallic = metal
    return m


# --------------------------------------------------------------------------------------
# mesh builder
# --------------------------------------------------------------------------------------
class MB:
    def __init__(self, name, sharp=40.0, wn=True, smooth=True):
        self.name = name
        self.V, self.F, self.FM, self.UV, self.mats = [], [], [], [], []
        self.base = Matrix.Identity(4)
        self.sharp, self.wn, self.smooth = sharp, wn, smooth

    def mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    @staticmethod
    def _proj(c, n, s, rot):
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        if az >= ax and az >= ay:
            u, v = c.x, c.y
        elif ax >= ay:
            u, v = c.y, c.z
        else:
            u, v = c.x, c.z
        if rot:
            u, v = v, u
        return (u / s, v / s)

    @staticmethod
    def _planar(c, axis, s, rot):
        if axis == "z":
            u, v = c.x, c.y
        elif axis == "x":
            u, v = c.y, c.z
        else:
            u, v = c.x, c.z
        if rot:
            u, v = v, u
        return (u / s, v / s)

    def face(self, mat, pts, uvs=None, uv=1.0, uvrot=False):
        cos = [self.base @ Vector(p) for p in pts]
        off = len(self.V)
        self.V.extend(tuple(c) for c in cos)
        self.F.append(list(range(off, off + len(cos))))
        self.FM.append(self.mi(mat))
        if uvs is None:
            n = mgeo.normal(cos)
            uvs = [self._proj(c, n, uv, uvrot) for c in cos]
        self.UV.extend(uvs)

    def grid(self, mat, P, UVS=None, uv=1.0, uvrot=False, flip=False):
        """Quad sheet with shared vertices. P = rows x cols of 3D points, UVS = matching (u, v)."""
        rows, cols = len(P), len(P[0])
        off = len(self.V)
        cos = [[self.base @ Vector(p) for p in row] for row in P]
        for row in cos:
            self.V.extend(tuple(c) for c in row)
        mi = self.mi(mat)
        for r in range(rows - 1):
            for c in range(cols - 1):
                q = [(r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)]
                if flip:
                    q.reverse()
                self.F.append([off + a * cols + b_ for a, b_ in q])
                self.FM.append(mi)
                if UVS is not None:
                    self.UV.extend(UVS[a][b_] for a, b_ in q)
                else:
                    fc = [cos[a][b_] for a, b_ in q]
                    n = mgeo.normal(fc)
                    self.UV.extend(self._proj(p, n, uv, uvrot) for p in fc)

    def _take(self, bm, mat, M, uv=1.0, uvrot=False, proj=None, uvrect=None):
        M = self.base @ M
        off = len(self.V)
        bm.verts.index_update()
        loc = [v.co.copy() for v in bm.verts]
        cos = [M @ c for c in loc]
        self.V.extend(tuple(c) for c in cos)
        mi = self.mi(mat)
        for f in bm.faces:
            idx = [v.index for v in f.verts]
            self.F.append([off + i for i in idx])
            self.FM.append(mi)
            if uvrect:                # every face fills the same atlas rectangle (u0, v0, u1, v1)
                u0, v0, u1, v1 = uvrect
                corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
                self.UV.extend(corners[k % 4] for k in range(len(idx)))
            elif proj:
                self.UV.extend(self._planar(loc[i], proj, uv, uvrot) for i in idx)
            else:
                fc = [cos[i] for i in idx]
                n = mgeo.normal(fc)
                self.UV.extend(self._proj(c, n, uv, uvrot) for c in fc)
        bm.free()

    # ---- primitives -------------------------------------------------------------
    def box(self, mat, size, center, rot=(0, 0, 0), bevel=0.0, seg=2, uv=1.0, uvrot=False, proj=None,
            taper=None, uvrect=None):
        """Box. `taper` = (sx, sy) scale applied to the top face (keycaps, tapered legs...)."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((size[0], size[1], size[2], 1.0)))
        if taper:
            for v in bm.verts:
                if v.co.z > 0:
                    v.co.x *= taper[0]
                    v.co.y *= taper[1]
        if bevel > 0:
            bevel = min(bevel, min(size) * 0.49)
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=seg, profile=0.5,
                            affect="EDGES", clamp_overlap=True)
        self._take(bm, mat, M4(center, rot), uv, uvrot, proj, uvrect)

    def bx(self, mat, xr, yr, zr, **kw):
        size = (xr[1] - xr[0], yr[1] - yr[0], zr[1] - zr[0])
        center = ((xr[0] + xr[1]) / 2, (yr[0] + yr[1]) / 2, (zr[0] + zr[1]) / 2)
        self.box(mat, size, center, **kw)

    def cyl(self, mat, r1, h, base, r2=None, segs=24, rot=(0, 0, 0), uv=1.0, caps=True, bevel=0.0):
        """Cylinder / cone along local +Z starting at `base`. r1 = bottom radius, r2 = top radius."""
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=segs, radius1=r1,
                              radius2=r1 if r2 is None else r2, depth=h,
                              matrix=Matrix.Translation((0, 0, h / 2)))
        if bevel > 0:
            es = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-6]
            bmesh.ops.bevel(bm, geom=es, offset=bevel, segments=2, profile=0.5, affect="EDGES",
                            clamp_overlap=True)
        self._take(bm, mat, M4(base, rot), uv)

    def sph(self, mat, r, center, scale=(1, 1, 1), sub=3, rot=(0, 0, 0), uv=1.0):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r,
                                   matrix=Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0)))
        self._take(bm, mat, M4(center, rot), uv)

    def puff(self, mat, size, center, rot=(0, 0, 0), e=0.45, n=6, uv=1.0, uvrot=False, proj=None):
        """Super-ellipsoid ("pillowy box"). e -> 0 boxy, e = 1 ellipsoid. e may be (ex, ey, ez)."""
        ex, ey, ez = (e, e, e) if isinstance(e, (int, float)) else e
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=2.0)
        bmesh.ops.subdivide_edges(bm, edges=list(bm.edges), cuts=n, use_grid_fill=True)
        for v in bm.verts:
            d = v.co.normalized()
            v.co = Vector((sgn(d.x) * abs(d.x) ** ex * size[0] / 2,
                           sgn(d.y) * abs(d.y) ** ey * size[1] / 2,
                           sgn(d.z) * abs(d.z) ** ez * size[2] / 2))
        self._take(bm, mat, M4(center, rot), uv, uvrot, proj)

    def cushion(self, mat, w, d, t, center, rot=(0, 0, 0), nx=0, ny=0, tuft=0.0, p=6.0, back=1.0,
                pinch=0.0, uv=1.0, uvrot=False, res=None, corner=0.0):
        """
        Cushion / pillow in local space: width X, depth Y, thickness Z (seam at z = 0).
        nx, ny + tuft > 0 give a quilted (tufted) top; `back` scales the underside thickness;
        `pinch` pulls the outline in between the corners (classic pillow shape);
        `corner` (metres) rounds the corners of the outline.
        """
        nu = res or max(14, nx * 7)
        nv = res or max(14, ny * 7)
        ha, hb = w / 2, d / 2
        cr = min(corner, ha, hb)

        def rounded(u, v):
            """Move a point of the square grid so that the outline becomes a rounded rectangle."""
            m = max(abs(u), abs(v))
            if cr <= 0 or m < 1e-9:
                return u, v
            dx, dy = abs(u) * ha, abs(v) * hb                     # ray from the centre through this point
            tb = min(ha / dx if dx > 1e-12 else 1e18, hb / dy if dy > 1e-12 else 1e18)
            k = 1.0
            if tb * dx > ha - cr and tb * dy > hb - cr:           # the ray leaves through a corner arc
                cx, cy = ha - cr, hb - cr
                dc, dd = dx * cx + dy * cy, dx * dx + dy * dy
                tr = (dc + math.sqrt(max(0.0, dc * dc - dd * (cx * cx + cy * cy - cr * cr)))) / dd
                k = tr / tb
            f = 1 + (k - 1) * m * m
            return u * f, v * f
        bm = bmesh.new()
        top, bot = {}, {}
        for i in range(nu + 1):
            for j in range(nv + 1):
                s, q = i / nu, j / nv
                u, v = 2 * s - 1, 2 * q - 1
                env = math.sqrt(max(0.0, (1 - abs(u) ** p) * (1 - abs(v) ** p)))
                tf = 1.0
                if nx and ny and tuft > 0:
                    cell = (abs(math.sin(math.pi * nx * s)) * abs(math.sin(math.pi * ny * q))) ** 0.5
                    tf = 1 - tuft * (1 - cell)
                ur, vr = rounded(u, v)
                x = ur * w / 2 * (1 - pinch * (1 - v * v))
                y = vr * d / 2 * (1 - pinch * (1 - u * u))
                edge = i in (0, nu) or j in (0, nv)
                top[i, j] = bm.verts.new((x, y, t / 2 * env * tf))
                bot[i, j] = top[i, j] if edge else bm.verts.new((x, y, -t / 2 * env * back))
        for i in range(nu):
            for j in range(nv):
                bm.faces.new([top[i, j], top[i + 1, j], top[i + 1, j + 1], top[i, j + 1]])
                bm.faces.new([bot[i, j], bot[i, j + 1], bot[i + 1, j + 1], bot[i + 1, j]])
        self._take(bm, mat, M4(center, rot), uv, uvrot, proj="z")

    def tube(self, mat, pts, r, segs=10, caps=True, uv=1.0, closed=False):
        """Swept tube along a polyline. r = radius or list of radii (one per point)."""
        P = [Vector(p) for p in pts]
        n = len(P)
        rad = list(r) if isinstance(r, (list, tuple)) else [r] * n
        T = []
        for i in range(n):
            if closed:
                t = (P[(i + 1) % n] - P[i]).normalized() + (P[i] - P[i - 1]).normalized()
            elif i == 0:
                t = P[1] - P[0]
            elif i == n - 1:
                t = P[-1] - P[-2]
            else:
                t = (P[i + 1] - P[i]).normalized() + (P[i] - P[i - 1]).normalized()
            T.append(t.normalized())
        up = Vector((0, 0, 1)) if abs(T[0].z) < 0.9 else Vector((1, 0, 0))
        nrm = T[0].cross(up).normalized()
        bm = bmesh.new()
        rings = []
        for i in range(n):
            if i > 0:
                nrm = T[i - 1].rotation_difference(T[i]) @ nrm
                nrm = (nrm - T[i] * nrm.dot(T[i])).normalized()
            b = T[i].cross(nrm)
            rings.append([bm.verts.new(P[i] + (nrm * math.cos(k * math.tau / segs) +
                                               b * math.sin(k * math.tau / segs)) * rad[i])
                          for k in range(segs)])
        pairs = list(zip(rings[:-1], rings[1:]))
        if closed:
            pairs.append((rings[-1], rings[0]))
        for a, b_ in pairs:
            for k in range(segs):
                k2 = (k + 1) % segs
                bm.faces.new([a[k], a[k2], b_[k2], b_[k]])
        if caps and not closed:
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        self._take(bm, mat, Matrix.Identity(4), uv)

    def loft(self, rings, mat, inside, tip0=None, tip1=None, matfn=None, uv=1.0):
        """One smooth skin over closed rings of points (all rings have the same number of points).

        `tip0` / `tip1` close the first / last ring with a fan to that point. `inside(p)` returns a point inside the
        shape near p; faces are wound to look away from it. `matfn(i, j)` may pick another material per face
        (i = ring index of the quad row, -1 / len(rings) - 1 for the two fans; j = column).
        """
        n = len(rings[0])
        loc = [Vector(p) for ring in rings for p in ring]
        tips = {}
        for key, tip in (("a", tip0), ("b", tip1)):
            if tip is not None:
                tips[key] = len(loc)
                loc.append(Vector(tip))
        off = len(self.V)
        cos = [self.base @ p for p in loc]
        self.V.extend(tuple(c) for c in cos)

        def add(idx, i, j):
            centre = sum((loc[k] for k in idx), Vector()) / len(idx)
            if mgeo.normal([loc[k] for k in idx]).dot(centre - Vector(inside(centre))) < 0:
                idx = idx[::-1]
            m = matfn(i, j) if matfn else None
            self.F.append([off + k for k in idx])
            self.FM.append(self.mi(m or mat))
            fc = [cos[k] for k in idx]
            nrm = mgeo.normal(fc)
            self.UV.extend(self._proj(c, nrm, uv, False) for c in fc)

        for i in range(len(rings) - 1):
            for j in range(n):
                j2 = (j + 1) % n
                add([i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j], i, j)
        last = len(rings) - 1
        for j in range(n):
            j2 = (j + 1) % n
            if "a" in tips:
                add([tips["a"], j2, j], -1, j)
            if "b" in tips:
                add([tips["b"], last * n + j, last * n + j2], last, j)

    def lathe(self, mat, prof, base=(0, 0, 0), rot=(0, 0, 0), segs=32, uv=1.0):
        """Surface of revolution around local Z. prof = [(radius, z), ...]; radius 0 closes the end."""
        bm = bmesh.new()
        rings = []
        for (r, z) in prof:
            if r <= 1e-6:
                rings.append([bm.verts.new((0, 0, z))])
            else:
                rings.append([bm.verts.new((r * math.cos(k * math.tau / segs), r * math.sin(k * math.tau / segs), z))
                              for k in range(segs)])
        for a, b in zip(rings[:-1], rings[1:]):
            if len(a) == 1 and len(b) == 1:
                continue
            for k in range(segs):
                k2 = (k + 1) % segs
                if len(a) == 1:
                    bm.faces.new([a[0], b[k], b[k2]])
                elif len(b) == 1:
                    bm.faces.new([a[k], a[k2], b[0]])
                else:
                    bm.faces.new([a[k], a[k2], b[k2], b[k]])
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        self._take(bm, mat, M4(base, rot), uv)

    def prism(self, mat, pts2d, z0, z1, bevel=0.0, uv=1.0, uvrot=False):
        bm = bmesh.new()
        lo = [bm.verts.new((p[0], p[1], z0)) for p in pts2d]
        hi = [bm.verts.new((p[0], p[1], z1)) for p in pts2d]
        bm.faces.new(hi)
        bm.faces.new(list(reversed(lo)))
        n = len(pts2d)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new([lo[i], lo[j], hi[j], hi[i]])
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if bevel > 0:
            es = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-6 and e.verts[0].co.z > (z0 + z1) / 2]
            bmesh.ops.bevel(bm, geom=es, offset=bevel, segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
        self._take(bm, mat, Matrix.Identity(4), uv, uvrot)

    def leaf(self, mat, pos, direction, size, width=0.8, droop=0.25, fold=0.18):
        """Heart-shaped (pothos-like) leaf: 5 quads per half, folded along the midrib, drooping tip."""
        f = Vector(direction).normalized()
        side = f.cross(Vector((0, 0, 1)))
        if side.length < 1e-3:
            side = Vector((1, 0, 0))
        side.normalize()
        nrm = side.cross(f).normalized()
        p0 = Vector(pos)
        outline = [(0.0, 0.0), (0.12, 0.30), (0.34, 0.50), (0.60, 0.44), (0.84, 0.24), (1.0, 0.0)]

        def pt(y, x):
            return p0 + f * (y * size) + side * (x * size * width) + nrm * ((abs(x) * fold - droop * y * y) * size)

        mid = [pt(y, 0.0) for y, _ in outline]
        for s in (-1, 1):
            edge = [pt(y, s * x) for y, x in outline]
            for i in range(len(outline) - 1):
                quad = [mid[i], edge[i], edge[i + 1], mid[i + 1]]
                if i == 0:
                    quad = [mid[0], edge[1], mid[1]]
                elif i == len(outline) - 2:
                    quad = [mid[i], edge[i], mid[i + 1]]
                if s < 0:
                    quad.reverse()
                self.face(mat, quad)

    # ---- finish -----------------------------------------------------------------
    def done(self, col, loc=(0, 0, 0), rotz=0.0):
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(self.V, [], self.F)
        me.polygons.foreach_set("material_index", self.FM)
        uvl = me.uv_layers.new(name="UVMap")
        uvl.data.foreach_set("uv", [c for uv in self.UV for c in uv])
        for m in self.mats:
            me.materials.append(m)
        me.update(calc_edges=True)
        if self.smooth:
            try:
                me.shade_smooth()
                me.set_sharp_from_angle(angle=R(self.sharp))
            except Exception as e:
                print("[mesh] smooth failed:", e)
        ob = bpy.data.objects.new(self.name, me)
        col.objects.link(ob)
        ob.location = loc
        ob.rotation_euler = (0, 0, rotz)
        if self.smooth and self.wn:
            try:
                md = ob.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
                md.keep_sharp = True
                md.weight = 50
            except Exception as e:
                print("[mesh] weighted normal failed:", e)
        return ob


# --------------------------------------------------------------------------------------
# foliage helpers
# --------------------------------------------------------------------------------------
def leaf_bush(mb, mats, stem_mat, center, radius, n, rng, size=0.09, squash=0.75, root=None):
    c = Vector(center)
    root = Vector(root) if root is not None else c - Vector((0, 0, radius * 0.6))
    for _ in range(n):
        a = rng.uniform(0, math.tau)
        e = rng.uniform(-0.2, 1.0)
        h = math.sqrt(max(0, 1 - e * e))
        d = Vector((math.cos(a) * h, math.sin(a) * h, e))
        pos = c + Vector((d.x, d.y, d.z * squash)) * radius * rng.uniform(0.3, 0.9)
        direction = d + Vector((0, 0, -0.3))
        if stem_mat is not None:
            mid = root.lerp(pos, 0.55) + Vector((0, 0, radius * 0.25))
            mb.tube(stem_mat, [root, mid, pos], 0.004, segs=4, caps=False)
        mb.leaf(rng.choice(mats), pos, direction, size * rng.uniform(0.8, 1.35))


def leaf_vine(mb, mats, stem_mat, pts, n, rng, size=0.085, spread=0.035):
    """Trailing vine along a polyline with leaves hanging off it."""
    P = [Vector(p) for p in pts]
    if stem_mat is not None:
        mb.tube(stem_mat, P, 0.004, segs=4, caps=False)
    segl = [(b - a).length for a, b in zip(P[:-1], P[1:])]
    total = sum(segl)
    for i in range(n):
        t = (i + rng.uniform(0.1, 0.9)) / n * total
        k = 0
        while k < len(segl) - 1 and t > segl[k]:
            t -= segl[k]
            k += 1
        pos = P[k].lerp(P[k + 1], min(1.0, t / max(segl[k], 1e-6)))
        ang = rng.uniform(0, math.tau)
        off = Vector((math.cos(ang), math.sin(ang), 0)) * spread
        direction = Vector((math.cos(ang) * 0.8, math.sin(ang) * 0.8, -0.9))
        mb.leaf(rng.choice(mats), pos + off * 0.3, direction, size * rng.uniform(0.8, 1.3))


def pot(mb, mat, soil, base=(0, 0, 0), r=0.08, h=0.12, saucer=True):
    prof = [(0, 0), (r * 0.70, 0), (r * 0.74, 0.004), (r * 0.98, h * 0.80), (r * 1.08, h * 0.80), (r * 1.10, h * 0.84),
            (r * 1.10, h), (r * 0.98, h), (r * 0.96, h * 0.9), (0, h * 0.9)]
    mb.lathe(mat, prof, base=base, segs=24)
    mb.cyl(soil, r * 0.95, 0.004, (base[0], base[1], base[2] + h * 0.9), segs=24)
    if saucer:
        mb.lathe(mat, [(0, -0.012), (r * 0.9, -0.012), (r * 1.0, 0.004), (r * 0.92, 0.004), (r * 0.86, -0.004), (0, -0.004)],
                 base=(base[0], base[1], base[2] + 0.012), segs=24)


# --------------------------------------------------------------------------------------
# books (textured from the book_spines atlas: spines on top, plain cover cloth in the bottom row)
# --------------------------------------------------------------------------------------
BOOKS_N = 8
BOOK_COVER_ROW = 0.2


def book(mb, atlas, paper, idx, d, t, h):
    """Hardcover book in local space: spine facing -X, thickness along Y, standing on z = 0."""
    idx = idx % BOOKS_N
    c = 0.0035                                   # board thickness
    u0, u1 = idx / BOOKS_N, (idx + 1) / BOOKS_N
    pad = (u1 - u0) * 0.07
    su0, su1, sv0, sv1 = u0 + pad, u1 - pad, BOOK_COVER_ROW + 0.012, 0.988
    cover = (u0 + pad, 0.02, u1 - pad, BOOK_COVER_ROW - 0.02)
    # rounded spine strip, mapped onto this book's spine in the atlas
    bulge = min(0.006, t * 0.16)
    ys = [t / 2 - t * k / 6 for k in range(7)]
    arc = [(-d / 2 - bulge * (1 - (2 * y / t) ** 2), y) for y in ys]
    P = [[(x, y, z) for x, y in arc] for z in (0.0, h)]
    UV = [[(su0 + (su1 - su0) * k / 6, v) for k in range(7)] for v in (sv0, sv1)]
    mb.grid(atlas, P, UV)
    cuv = [((cover[0] + cover[2]) / 2, (cover[1] + cover[3]) / 2)]
    for z, flip in ((h, False), (0.0, True)):    # little caps closing the spine at top / bottom
        pts = [(x, y, z) for x, y in arc] + [(-d / 2 + 0.008, -t / 2, z), (-d / 2 + 0.008, t / 2, z)]
        if not flip:
            pts.reverse()
        mb.face(atlas, pts, uvs=cuv * len(pts))
    # boards
    for sy in (-1, 1):
        mb.box(atlas, (d, c, h), (0, sy * (t / 2 - c / 2), h / 2), uvrect=cover)
    # page block, slightly recessed
    mb.box(paper, (d - 0.012, t - 2 * c, h - 0.008), (0.002, 0, h / 2), uv=1.0)
