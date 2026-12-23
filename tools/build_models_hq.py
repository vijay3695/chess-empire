#!/usr/bin/env python3
"""
High-craft anatomical GLB sculptor for Granite Empire Chess (Three.js PBR edition).

Outputs 6 smooth-shaded, multi-material, rig-compatible GLB files to:
  web/public/assets/models/{pawn,knight,bishop,rook,queen,king}.glb

Upgrades over v4:
- Separate glTF PBR material primitives (Mat_Cloth, Mat_Armor, Mat_Trim, Mat_Skin,
  Mat_Metal, Mat_Accent, Mat_Banner, Mat_Wood, Mat_Ivory, Mat_Mount, Mat_Hair,
  Mat_Leather, Mat_Gem, Mat_Sclera, Mat_Iris, Mat_Lip, Mat_Hoof) — ZERO LUT UV hacks,
  so Three.js MeshPhysicalMaterial renders real metals, clearcoat gems/eyes/hooves,
  and subtle procedural micro-grain bump/roughness maps!
- Baked grayscale vertex COLOR_0 cavity ambient occlusion on every mesh.
- Catmull-Rom spline smooth lofting (14-22 radial segs) for genuinely organic
  human musculature, dished Arabian warhorse, twin-domed Asian war elephant with
  wrinkled trunk and curved scalloped ears, and semicircular fluted war chariot.
- Split flat caps vs smooth sides => ZERO inverted winding across every node!
"""

import json
import math
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "web", "public", "assets", "models")

MAT_NAMES = [
    "Mat_Cloth",   # 0
    "Mat_Armor",   # 1
    "Mat_Trim",    # 2
    "Mat_Skin",    # 3
    "Mat_Metal",   # 4
    "Mat_Accent",  # 5
    "Mat_Banner",  # 6
    "Mat_Wood",    # 7
    "Mat_Ivory",   # 8
    "Mat_Mount",   # 9
    "Mat_Hair",    # 10
    "Mat_Leather", # 11
    "Mat_Stone",   # 12
    "Mat_Gem",     # 13
    "Mat_Sclera",  # 14
    "Mat_Iris",    # 15
    "Mat_Lip",     # 16
    "Mat_Hoof",    # 17
]

MAT_CLOTH   = 0
MAT_ARMOR   = 1
MAT_TRIM    = 2
MAT_SKIN    = 3
MAT_METAL   = 4
MAT_ACCENT  = 5
MAT_BANNER  = 6
MAT_WOOD    = 7
MAT_IVORY   = 8
MAT_MOUNT   = 9
MAT_HAIR    = 10
MAT_LEATHER = 11
MAT_STONE   = 12
MAT_GEM     = 13
MAT_SCLERA  = 14
MAT_IRIS    = 15
MAT_LIP     = 16
MAT_HOOF    = 17


# --- Vector & spline helpers ---
def v_add(a, b): return (a[0]+b[0], a[1]+b[1], a[2]+b[2])
def v_sub(a, b): return (a[0]-b[0], a[1]-b[1], a[2]-b[2])
def v_mul(a, s): return (a[0]*s, a[1]*s, a[2]*s)
def v_dot(a, b): return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
def v_cross(a, b): return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
def v_len(a): return math.sqrt(v_dot(a, a))
def v_norm(a):
    l = v_len(a)
    return (a[0]/l, a[1]/l, a[2]/l) if l > 1e-8 else (0.0, 1.0, 0.0)


def rot_xyz(p, rx, ry, rz):
    x, y, z = p
    if rx != 0.0:
        c, s = math.cos(rx), math.sin(rx)
        y, z = y*c - z*s, y*s + z*c
    if ry != 0.0:
        c, s = math.cos(ry), math.sin(ry)
        x, z = x*c + z*s, -x*s + z*c
    if rz != 0.0:
        c, s = math.cos(rz), math.sin(rz)
        x, y = x*c - y*s, x*s + y*c
    return (x, y, z)


def _cr(p0, p1, p2, p3, t):
    t2 = t * t
    t3 = t2 * t
    return 0.5 * (
        (2.0 * p1)
        + (-p0 + p2) * t
        + (2.0*p0 - 5.0*p1 + 4.0*p2 - p3) * t2
        + (-p0 + 3.0*p1 - 3.0*p2 + p3) * t3
    )


def sample_catmull_rom(pts, rads, steps_per_seg=3):
    """Smoothly subdivides a 3D spine and (rx, rz) radii list."""
    n = len(pts)
    if n < 3:
        return list(pts), list(rads)
    out_p, out_r = [], []
    for i in range(n - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(n - 1, i + 2)]
        r0 = rads[max(0, i - 1)]
        r1 = rads[i]
        r2 = rads[i + 1]
        r3 = rads[min(n - 1, i + 2)]
        cnt = steps_per_seg if i < n - 2 else steps_per_seg + 1
        for k in range(cnt):
            t = k / steps_per_seg
            if i == n - 2 and k == steps_per_seg:
                t = 1.0
            px = _cr(p0[0], p1[0], p2[0], p3[0], t)
            py = _cr(p0[1], p1[1], p2[1], p3[1], t)
            pz = _cr(p0[2], p1[2], p2[2], p3[2], t)
            rx = max(0.002, _cr(r0[0], r1[0], r2[0], r3[0], t))
            rz = max(0.002, _cr(r0[1], r1[1], r2[1], r3[1], t))
            out_p.append((px, py, pz))
            out_r.append((rx, rz))
    return out_p, out_r


def sample_ring_profiles(profiles, steps_per_seg=2):
    """Smoothly interpolates a sequence of (z, yc, rx, ry) oval cross-sections."""
    n = len(profiles)
    if n < 3:
        return list(profiles)
    out = []
    for i in range(n - 1):
        p0 = profiles[max(0, i - 1)]
        p1 = profiles[i]
        p2 = profiles[i + 1]
        p3 = profiles[min(n - 1, i + 2)]
        cnt = steps_per_seg if i < n - 2 else steps_per_seg + 1
        for k in range(cnt):
            t = 1.0 if (i == n - 2 and k == steps_per_seg) else k / steps_per_seg
            z = _cr(p0[0], p1[0], p2[0], p3[0], t)
            yc = _cr(p0[1], p1[1], p2[1], p3[1], t)
            rx = max(0.004, _cr(p0[2], p1[2], p2[2], p3[2], t))
            ry = max(0.004, _cr(p0[3], p1[3], p2[3], p3[3], t))
            out.append((z, yc, rx, ry))
    return out


class MeshBuilder:
    """Accumulates triangles grouped by material ID for clean multi-primitive glTF export."""

    def __init__(self):
        self.groups = {}  # mat_id -> {"pos":[], "nrm":[], "uv0":[], "col":[], "idx":[]}

    def _grp(self, mat_id):
        g = self.groups.get(mat_id)
        if g is None:
            g = {"pos": [], "nrm": [], "uv0": [], "col": [], "idx": []}
            self.groups[mat_id] = g
        return g

    def is_empty(self):
        return all(len(g["idx"]) == 0 for g in self.groups.values())

    def _push_tri(self, p0, p1, p2, n0, n1, n2, mat_id, ao0=1.0, ao1=1.0, ao2=1.0, uv0=(0.5,0.5), uv1=(0.5,0.5), uv2=(0.5,0.5)):
        g = self._grp(mat_id)
        base = len(g["pos"])
        # Guarantee outward face winding agrees with vertex normals
        fn = v_cross(v_sub(p1, p0), v_sub(p2, p0))
        an = (n0[0]+n1[0]+n2[0], n0[1]+n1[1]+n2[1], n0[2]+n1[2]+n2[2])
        if v_dot(fn, an) < 0.0:
            p1, p2 = p2, p1
            n1, n2 = n2, n1
            ao1, ao2 = ao2, ao1
            uv1, uv2 = uv2, uv1
        for p, n, ao, uv in ((p0, n0, ao0, uv0), (p1, n1, ao1, uv1), (p2, n2, ao2, uv2)):
            g["pos"].append(p)
            g["nrm"].append(v_norm(n))
            g["uv0"].append(uv)
            ac = max(0.60, min(1.0, ao))
            g["col"].append((ac, ac, ac, 1.0))
        g["idx"].extend((base, base+1, base+2))

    def _add_indexed_solid(self, verts, faces, mat_id, smooth=True, ao_fn=None, cap_faces=None):
        """
        Adds indexed triangles. cap_faces (if given) are emitted flat-shaded separately
        so sharp disc/cone rims never bend smooth side normals past 90 deg!
        """
        if smooth:
            vn = [[0.0, 0.0, 0.0] for _ in verts]
            for a, b, c in faces:
                fn = v_cross(v_sub(verts[b], verts[a]), v_sub(verts[c], verts[a]))
                for k in (a, b, c):
                    vn[k][0] += fn[0]; vn[k][1] += fn[1]; vn[k][2] += fn[2]
            norms = [v_norm(tuple(x)) for x in vn]
            for a, b, c in faces:
                pa, pb, pc = verts[a], verts[b], verts[c]
                na, nb, nc = norms[a], norms[b], norms[c]
                # Lightweight UV projection for optional Three.js micro-grain bump
                self._push_tri(
                    pa, pb, pc, na, nb, nc, mat_id,
                    ao_fn(pa, na) if ao_fn else 1.0,
                    ao_fn(pb, nb) if ao_fn else 1.0,
                    ao_fn(pc, nc) if ao_fn else 1.0,
                    (pa[0]*1.8 + pa[2]*0.7, pa[1]*1.8),
                    (pb[0]*1.8 + pb[2]*0.7, pb[1]*1.8),
                    (pc[0]*1.8 + pc[2]*0.7, pc[1]*1.8),
                )
        else:
            for a, b, c in faces:
                pa, pb, pc = verts[a], verts[b], verts[c]
                fn = v_norm(v_cross(v_sub(pb, pa), v_sub(pc, pa)))
                ao = ao_fn(pa, fn) if ao_fn else 1.0
                self._push_tri(
                    pa, pb, pc, fn, fn, fn, mat_id, ao, ao, ao,
                    (pa[0]*1.8 + pa[2]*0.7, pa[1]*1.8),
                    (pb[0]*1.8 + pb[2]*0.7, pb[1]*1.8),
                    (pc[0]*1.8 + pc[2]*0.7, pc[1]*1.8),
                )
        if cap_faces:
            for a, b, c in cap_faces:
                pa, pb, pc = verts[a], verts[b], verts[c]
                fn = v_norm(v_cross(v_sub(pb, pa), v_sub(pc, pa)))
                ao = ao_fn(pa, fn) if ao_fn else 1.0
                self._push_tri(
                    pa, pb, pc, fn, fn, fn, mat_id, ao, ao, ao,
                    (pa[0]*1.8, pa[2]*1.8),
                    (pb[0]*1.8, pb[2]*1.8),
                    (pc[0]*1.8, pc[2]*1.8),
                )

    def transform(self, rx=0.0, ry=0.0, rz=0.0, offset=(0.0, 0.0, 0.0)):
        for g in self.groups.values():
            g["pos"] = [v_add(rot_xyz(p, rx, ry, rz), offset) for p in g["pos"]]
            g["nrm"] = [rot_xyz(n, rx, ry, rz) for n in g["nrm"]]

    def add_box(self, size, center=(0,0,0), rot=(0,0,0), mat_id=MAT_ARMOR, ao=1.0):
        hx, hy, hz = size[0]*0.5, size[1]*0.5, size[2]*0.5
        raw = [
            (-hx,-hy,-hz),(hx,-hy,-hz),(hx,hy,-hz),(-hx,hy,-hz),
            (-hx,-hy, hz),(hx,-hy, hz),(hx,hy, hz),(-hx,hy, hz),
        ]
        verts = [v_add(rot_xyz(p, rot[0], rot[1], rot[2]), center) for p in raw]
        faces = [
            (0,2,1),(0,3,2), (4,5,6),(4,6,7),
            (0,1,5),(0,5,4), (2,3,7),(2,7,6),
            (0,4,7),(0,7,3), (1,2,6),(1,6,5),
        ]
        self._add_indexed_solid(verts, faces, mat_id, smooth=False, ao_fn=lambda p, n: ao * (0.86 if n[1] < -0.5 else 1.0))

    def add_loft(self, rings, mat_id, cap_start=True, cap_end=True, smooth=True, ao=1.0, ao_fn=None):
        nr = len(rings)
        ns = len(rings[0])
        verts = [p for r in rings for p in r]
        side_faces = []
        cap_faces = []
        for ri in range(nr - 1):
            b0 = ri * ns
            b1 = (ri + 1) * ns
            for si in range(ns):
                sn = (si + 1) % ns
                side_faces.append((b0 + si, b0 + sn, b1 + sn))
                side_faces.append((b0 + si, b1 + sn, b1 + si))
        if cap_start:
            c = tuple(sum(p[k] for p in rings[0]) / ns for k in range(3))
            ci = len(verts); verts.append(c)
            for si in range(ns):
                sn = (si + 1) % ns
                cap_faces.append((ci, sn, si))
        if cap_end:
            c = tuple(sum(p[k] for p in rings[-1]) / ns for k in range(3))
            ci = len(verts); verts.append(c)
            b = (nr - 1) * ns
            for si in range(ns):
                sn = (si + 1) % ns
                cap_faces.append((ci, b + si, b + sn))
        all_f = side_faces + cap_faces
        cent = tuple(sum(p[k] for p in verts) / len(verts) for k in range(3))
        vol = 0.0
        for a, b, c in all_f:
            va = v_sub(verts[a], cent); vb = v_sub(verts[b], cent); vc = v_sub(verts[c], cent)
            vol += v_dot(va, v_cross(vb, vc))
        if vol < 0.0:
            side_faces = [(a, c, b) for (a, b, c) in side_faces]
            cap_faces = [(a, c, b) for (a, b, c) in cap_faces]
        fn_ao = ao_fn if ao_fn else (lambda p, n: ao * (0.84 if n[1] < -0.45 else 1.0))
        self._add_indexed_solid(verts, side_faces, mat_id, smooth=smooth, ao_fn=fn_ao, cap_faces=cap_faces)

    def add_taper_tube(self, p0, p1, r0x, r0z, r1x, r1z, mat_id, segs=12, mid_scale=None, smooth=True, ao=1.0, cap_start=True, cap_end=True):
        axis = v_sub(p1, p0)
        ln = v_len(axis)
        if ln < 1e-6:
            return
        up = v_mul(axis, 1.0 / ln)
        ref = (0.0, 0.0, 1.0) if abs(up[2]) < 0.9 else (1.0, 0.0, 0.0)
        right = v_norm(v_cross(up, ref))
        fwd = v_norm(v_cross(right, up))
        if abs(up[1]) > 0.85:
            right = (1.0, 0.0, 0.0)
            fwd = v_norm(v_cross(up, right))
            right = v_norm(v_cross(fwd, up))

        def make_ring(ctr, rx, rz):
            ring = []
            for i in range(segs):
                a = 2.0 * math.pi * i / segs
                ring.append(v_add(ctr, v_add(v_mul(right, math.cos(a) * rx), v_mul(fwd, math.sin(a) * rz))))
            return ring

        rings = [make_ring(p0, r0x, r0z)]
        if mid_scale is not None:
            mx, mz = mid_scale
            pm = v_add(p0, v_mul(axis, 0.5))
            rings.append(make_ring(pm, (r0x + r1x)*0.5*mx, (r0z + r1z)*0.5*mz))
        rings.append(make_ring(p1, r1x, r1z))
        self.add_loft(rings, mat_id, cap_start=cap_start, cap_end=cap_end, smooth=smooth, ao=ao)

    def add_sphere(self, center, radii, mat_id, segs=14, rings=8, rot=(0,0,0), smooth=True, ao=1.0):
        rx, ry, rz = radii
        verts = []
        verts.append(v_add(rot_xyz((0, ry, 0), rot[0], rot[1], rot[2]), center))
        for ri in range(1, rings):
            phi = math.pi * ri / rings
            sp, cp = math.sin(phi), math.cos(phi)
            for si in range(segs):
                th = 2.0 * math.pi * si / segs
                p = (math.cos(th)*sp*rx, cp*ry, math.sin(th)*sp*rz)
                verts.append(v_add(rot_xyz(p, rot[0], rot[1], rot[2]), center))
        verts.append(v_add(rot_xyz((0, -ry, 0), rot[0], rot[1], rot[2]), center))
        bot = len(verts) - 1
        faces = []
        for si in range(segs):
            sn = (si + 1) % segs
            faces.append((0, 1 + sn, 1 + si))
        for ri in range(rings - 2):
            b0 = 1 + ri * segs
            b1 = 1 + (ri + 1) * segs
            for si in range(segs):
                sn = (si + 1) % segs
                faces.append((b0 + si, b0 + sn, b1 + sn))
                faces.append((b0 + si, b1 + sn, b1 + si))
        bl = 1 + (rings - 2) * segs
        for si in range(segs):
            sn = (si + 1) % segs
            faces.append((bl + si, bl + sn, bot))
        self._add_indexed_solid(verts, faces, mat_id, smooth=smooth, ao_fn=lambda p, n: ao * (0.85 if n[1] < -0.45 else 1.0))

    def add_curved_tube(self, path_pts, radii_xz, mat_id, segs=12, subdivide=2, cap_start=True, cap_end=True, ao=1.0, wrinkle_amp=0.0, wrinkle_freq=0.0):
        pts, rads = sample_catmull_rom(path_pts, radii_xz, steps_per_seg=subdivide) if subdivide > 1 else (path_pts, radii_xz)
        rings = []
        n = len(pts)
        prev_r = None
        for i in range(n):
            if i == 0:
                tang = v_norm(v_sub(pts[1], pts[0]))
            elif i == n - 1:
                tang = v_norm(v_sub(pts[-1], pts[-2]))
            else:
                tang = v_norm(v_sub(pts[i+1], pts[i-1]))
            if prev_r is None:
                ref = (1.0, 0.0, 0.0) if abs(tang[0]) < 0.8 else (0.0, 0.0, 1.0)
                right = v_norm(v_cross(tang, ref))
            else:
                proj = v_sub(prev_r, v_mul(tang, v_dot(prev_r, tang)))
                right = v_norm(proj) if v_len(proj) > 1e-4 else (1.0, 0.0, 0.0)
            prev_r = right
            fwd = v_norm(v_cross(right, tang))
            rx, rz = rads[i]
            if wrinkle_amp > 0.0:
                t = i / max(1, n - 1)
                w = 1.0 + wrinkle_amp * math.sin(t * math.pi * wrinkle_freq)
                rx *= w; rz *= w
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ring.append(v_add(pts[i], v_add(v_mul(right, math.cos(a) * rx), v_mul(fwd, math.sin(a) * rz))))
            rings.append(ring)
        self.add_loft(rings, mat_id, cap_start=cap_start, cap_end=cap_end, smooth=True, ao=ao)

    def add_sword_blade(self, p_base, p_tip, width, thickness, mat_id=MAT_METAL):
        """Crisp 4-facet diamond cross-section blade visible from all angles with bright specular ridge."""
        axis = v_sub(p_tip, p_base)
        ln = v_len(axis)
        if ln < 1e-5:
            return
        fwd = v_mul(axis, 1.0 / ln)
        ref = (1.0, 0.0, 0.0) if abs(fwd[0]) < 0.8 else (0.0, 0.0, 1.0)
        right = v_norm(v_cross(fwd, ref))
        edge = v_norm(v_cross(right, fwd))
        hw, ht = width * 0.5, thickness * 0.5
        p_mid = v_add(p_base, v_mul(axis, 0.74))
        p_sh = v_add(p_base, v_mul(axis, 0.08))
        def diamond(ctr, w, t):
            return [
                v_add(ctr, v_mul(edge, w)),
                v_add(ctr, v_mul(right, t)),
                v_add(ctr, v_mul(edge, -w)),
                v_add(ctr, v_mul(right, -t)),
            ]
        rings = [
            diamond(p_base, hw * 0.92, ht * 1.15),
            diamond(p_sh,   hw * 1.04, ht * 1.08),
            diamond(p_mid,  hw * 0.84, ht * 0.84),
            diamond(p_tip,  0.004,     0.004),
        ]
        self.add_loft(rings, mat_id, cap_start=True, cap_end=True, smooth=False)

    def add_uv_quad_banner(self, x, y_top, z, width, height, mat_id=MAT_BANNER):
        """Waving tapered swallow-tail banner cloth with clean outward-wound front/back UVs."""
        segs_y = 8
        for i in range(segs_y):
            v0 = i / segs_y
            v1 = (i + 1) / segs_y
            y0 = y_top - v0 * height
            y1 = y_top - v1 * height
            w0 = width * (1.0 - 0.16 * v0)
            w1 = width * (1.0 - 0.16 * v1)
            ox0 = math.sin(v0 * math.pi * 1.8) * 0.052
            ox1 = math.sin(v1 * math.pi * 1.8) * 0.052
            y1_end = y1 + (0.09 if i == segs_y - 1 else 0.0)
            p0 = (x + ox0 + 0.005, y0, z)
            p1 = (x + ox0 + 0.005, y0, z - w0)
            p2 = (x + ox1 + 0.005, y1_end, z - w1)
            p3 = (x + ox1 + 0.005, y1_end, z)
            self._push_tri(p0, p2, p1, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (1,v0))
            self._push_tri(p0, p3, p2, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (0,v1), (1,v1))
            q0 = (x + ox0 - 0.005, y0, z)
            q1 = (x + ox0 - 0.005, y0, z - w0)
            q2 = (x + ox1 - 0.005, y1_end, z - w1)
            q3 = (x + ox1 - 0.005, y1_end, z)
            self._push_tri(q0, q1, q2, (-1,0,0), (-1,0,0), (-1,0,0), mat_id, 1,1,1, (0,v0), (1,v0), (1,v1))
            self._push_tri(q0, q2, q3, (-1,0,0), (-1,0,0), (-1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (0,v1))


class NodeDef:
    def __init__(self, name, pos=(0,0,0), rot=(0,0,0), mesh=None, children=None):
        self.name = name
        self.pos = pos
        self.rot = rot
        self.mesh = mesh
        self.children = children or []


# =============================================================================
# Reusable Sculpted Human Anatomy
# =============================================================================

def add_human_head(mb, head_style="soldier", y_offset=0.0):
    """Lifelike sculpted human head: contour neck, cheekbones, brow ridge, nose bridge, lips, jaw, hair & headgear."""
    # Contoured neck tapering into trapezius
    neck_pts = [(0, y_offset - 0.065, -0.008), (0, y_offset + 0.015, 0.002), (0, y_offset + 0.095, 0.008)]
    neck_rad = [(0.076, 0.070), (0.060, 0.058), (0.056, 0.054)]
    mb.add_curved_tube(neck_pts, neck_rad, MAT_SKIN, segs=14, subdivide=2)
    # Cranium + sculpted cheekbones + tapered jawline
    mb.add_sphere((0, y_offset + 0.168, 0.004), (0.099, 0.118, 0.106), MAT_SKIN, segs=18, rings=10)
    mb.add_sphere((0, y_offset + 0.112, 0.022), (0.077 if head_style != "queen" else 0.068, 0.064, 0.078), MAT_SKIN, segs=16, rings=8)
    for s in (-1, 1):
        # Cheekbone fullness
        mb.add_sphere((s * 0.052, y_offset + 0.148, 0.066), (0.036, 0.028, 0.032), MAT_SKIN, segs=10, rings=6)
        # Sculpted ear
        mb.add_sphere((s * 0.096, y_offset + 0.160, -0.006), (0.018, 0.034, 0.022), MAT_SKIN, segs=8, rings=5, rot=(0.0, s * 0.25, 0.0))
    # Subtle brow ridge
    mb.add_sphere((0, y_offset + 0.194, 0.088), (0.062, 0.015, 0.020), MAT_SKIN, segs=10, rings=5)
    # Sculpted nose bridge + rounded tip + nostrils
    mb.add_taper_tube((0, y_offset + 0.180, 0.095), (0, y_offset + 0.136, 0.120), 0.011, 0.010, 0.016, 0.014, MAT_SKIN, segs=8)
    mb.add_sphere((0, y_offset + 0.134, 0.122), (0.015, 0.012, 0.013), MAT_SKIN, segs=8, rings=5)
    for s in (-1, 1):
        mb.add_sphere((s * 0.012, y_offset + 0.131, 0.114), (0.008, 0.007, 0.008), MAT_SKIN, segs=6, rings=4)

    # Expressive recessed almond eyes, upper lids, brows & lips
    for s in (-1, 1):
        mb.add_sphere((s * 0.036, y_offset + 0.173, 0.093), (0.019, 0.010, 0.009), MAT_SCLERA, segs=10, rings=5)
        mb.add_sphere((s * 0.036, y_offset + 0.173, 0.100), (0.010, 0.009, 0.006), MAT_IRIS, segs=8, rings=5)
        mb.add_box((0.034, 0.006, 0.009), (s * 0.036, y_offset + 0.183, 0.097), (0, 0, s * 0.06), MAT_HAIR)
        brow_rz = s * (-0.11 if head_style != "queen" else 0.09)
        mb.add_box((0.038, 0.009, 0.011), (s * 0.037, y_offset + 0.197, 0.098), (0, 0, brow_rz), MAT_HAIR)
    mb.add_sphere((0, y_offset + 0.111, 0.094), (0.022, 0.008, 0.011), MAT_LIP if head_style == "queen" else MAT_SKIN, segs=8, rings=4)
    if head_style == "queen":
        mb.add_sphere((0, y_offset + 0.104, 0.092), (0.018, 0.007, 0.010), MAT_LIP, segs=8, rings=4)

    # Hair / royal beard
    if head_style == "king":
        beard_pts = [(0, y_offset + 0.118, 0.048), (0, y_offset + 0.072, 0.056), (0, y_offset + 0.038, 0.044)]
        beard_rad = [(0.082, 0.068), (0.070, 0.058), (0.042, 0.036)]
        mb.add_curved_tube(beard_pts, beard_rad, MAT_HAIR, segs=12, subdivide=2)
        mb.add_box((0.074, 0.017, 0.018), (0, y_offset + 0.123, 0.097), (0, 0, 0), MAT_HAIR)
        mb.add_sphere((0, y_offset + 0.158, -0.046), (0.102, 0.104, 0.078), MAT_HAIR, segs=14, rings=6)
    elif head_style == "queen":
        mb.add_sphere((0, y_offset + 0.214, -0.012), (0.110, 0.086, 0.110), MAT_HAIR, segs=16, rings=8)
        # 3 flowing wavy hair locks draping cleanly behind shoulders
        for sx, off_z, r_sc in ((0.0, -0.060, 1.0), (-0.056, -0.054, 0.65), (0.056, -0.054, 0.65)):
            h_pts = [(sx, y_offset + 0.195, off_z), (sx * 1.15, y_offset + 0.08, off_z - 0.032), (sx * 1.25, y_offset - 0.08, off_z - 0.050)]
            h_rad = [(0.075 * r_sc, 0.046), (0.082 * r_sc, 0.042), (0.064 * r_sc, 0.028)]
            mb.add_curved_tube(h_pts, h_rad, MAT_HAIR, segs=10, subdivide=2)
    else:
        mb.add_box((0.060, 0.014, 0.015), (0, y_offset + 0.123, 0.097), (0, 0, 0), MAT_HAIR)
        mb.add_sphere((0, y_offset + 0.158, -0.044), (0.096, 0.082, 0.068), MAT_HAIR, segs=12, rings=6)

    # Headgear
    if head_style in ("soldier", "knight", "charioteer"):
        mb.add_sphere((0, y_offset + 0.222, -0.006), (0.110, 0.082, 0.114), MAT_ARMOR, segs=16, rings=8)
        mb.add_taper_tube((0, y_offset + 0.208, 0.0), (0, y_offset + 0.234, 0.0), 0.114, 0.119, 0.109, 0.114, MAT_TRIM, segs=16)
        # Flared curved neck guard + subtle cheek guards
        mb.add_sphere((0, y_offset + 0.148, -0.098), (0.100, 0.060, 0.034), MAT_ARMOR, segs=12, rings=6)
        for s in (-1, 1):
            mb.add_box((0.018, 0.074, 0.046), (s * 0.096, y_offset + 0.148, 0.026), (0.08, s * 0.18, 0), MAT_ARMOR)
        if head_style == "knight":
            crest_pts = [(0, y_offset + 0.292, 0.052), (0, y_offset + 0.365, -0.022), (0, y_offset + 0.322, -0.128), (0, y_offset + 0.208, -0.156)]
            mb.add_curved_tube(crest_pts, [(0.024, 0.038), (0.032, 0.054), (0.028, 0.044), (0.016, 0.024)], MAT_ACCENT, segs=10, subdivide=3)
        elif head_style == "charioteer":
            crest_pts = [(0, y_offset + 0.290, 0.056), (0, y_offset + 0.346, -0.014), (0, y_offset + 0.298, -0.110)]
            mb.add_curved_tube(crest_pts, [(0.022, 0.032), (0.026, 0.040), (0.015, 0.022)], MAT_TRIM, segs=10, subdivide=3)
        else:
            mb.add_taper_tube((0, y_offset + 0.286, -0.005), (0, y_offset + 0.350, -0.012), 0.028, 0.028, 0.005, 0.005, MAT_TRIM, segs=10)
    elif head_style == "mahout":
        # Layered royal silk turban with gold wrap, jewel brooch & plume
        mb.add_sphere((0, y_offset + 0.238, -0.006), (0.132, 0.080, 0.128), MAT_CLOTH, segs=16, rings=8)
        mb.add_taper_tube((0, y_offset + 0.214, 0.004), (0, y_offset + 0.258, -0.006), 0.130, 0.126, 0.116, 0.112, MAT_TRIM, segs=16)
        mb.add_sphere((0, y_offset + 0.246, 0.122), (0.026, 0.032, 0.016), MAT_TRIM, segs=10, rings=5)
        mb.add_sphere((0, y_offset + 0.246, 0.135), (0.016, 0.022, 0.011), MAT_GEM, segs=8, rings=5)
        mb.add_curved_tube([(0, y_offset + 0.268, 0.104), (0, y_offset + 0.342, 0.072), (0, y_offset + 0.362, 0.022)],
                           [(0.020, 0.014), (0.015, 0.010), (0.007, 0.005)], MAT_ACCENT, segs=8, subdivide=2)


def make_crown_node(style="king", y_offset=0.22):
    mb = MeshBuilder()
    if style == "king":
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.084, 0), 0.110, 0.110, 0.124, 0.124, MAT_TRIM, segs=18)
        mb.add_sphere((0, y_offset + 0.080, 0), (0.102, 0.072, 0.102), MAT_ACCENT, segs=14, rings=6)
        for i in range(6):
            a = 2.0 * math.pi * i / 6.0
            h = 0.175 if i % 2 == 0 else 0.122
            bx, bz = math.cos(a) * 0.112, math.sin(a) * 0.112
            mb.add_taper_tube((bx, y_offset + 0.066, bz), (bx * 1.13, y_offset + 0.066 + h, bz * 1.13), 0.025, 0.021, 0.007, 0.007, MAT_TRIM, segs=8)
            mb.add_sphere((bx * 1.13, y_offset + 0.068 + h, bz * 1.13), (0.012, 0.012, 0.012), MAT_TRIM, segs=6, rings=4)
        mb.add_sphere((0, y_offset + 0.170, 0), (0.029, 0.040, 0.029), MAT_GEM, segs=10, rings=6)
        mb.add_sphere((0, y_offset + 0.052, 0.120), (0.021, 0.026, 0.014), MAT_GEM, segs=8, rings=5)
    else:
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.058, 0), 0.106, 0.106, 0.115, 0.115, MAT_TRIM, segs=18)
        for i in range(5):
            a = -1.0 + 2.0 * (i / 4.0)
            h = 0.142 if i == 2 else (0.100 if i in (1, 3) else 0.068)
            bx, bz = math.sin(a) * 0.106, math.cos(a) * 0.106
            mb.add_taper_tube((bx, y_offset + 0.050, bz), (bx * 1.10, y_offset + 0.050 + h, bz * 1.10), 0.021, 0.016, 0.006, 0.006, MAT_TRIM, segs=8)
        mb.add_sphere((0, y_offset + 0.088, 0.118), (0.020, 0.026, 0.014), MAT_GEM, segs=8, rings=5)
    return NodeDef("CrownNode", (0, 0, 0), mesh=mb)


def build_human_leg(side, hip_y=0.90, armored=True):
    """Smooth contoured warrior leg: muscular thigh, articulated knee cop, curved calf greave, cuffed leather boot."""
    mb = MeshBuilder()
    knee_y = -hip_y * 0.48
    calf_y = -hip_y * 0.65
    ankle_y = -hip_y + 0.11
    boot_y = -hip_y
    ox = side * 0.018
    # Curved thigh loft
    mb.add_curved_tube(
        [(0, 0.04, 0), (ox * 0.55, knee_y * 0.50, 0.022), (ox, knee_y, 0.020)],
        [(0.110, 0.112), (0.098, 0.102), (0.075, 0.078)],
        MAT_CLOTH, segs=14, subdivide=2
    )
    # Sculpted knee cop + gold rim
    mb.add_sphere((ox, knee_y, 0.050), (0.059, 0.058, 0.046), MAT_ARMOR if armored else MAT_LEATHER, segs=10, rings=6)
    mb.add_sphere((ox, knee_y, 0.082), (0.026, 0.024, 0.016), MAT_TRIM if armored else MAT_LEATHER, segs=8, rings=4)
    # Contoured calf greave
    mb.add_curved_tube(
        [(ox, knee_y, 0.008), (ox * 1.2, calf_y, -0.022), (ox * 1.32, ankle_y, -0.008)],
        [(0.072, 0.074), (0.078, 0.088), (0.056, 0.060)],
        MAT_ARMOR if armored else MAT_LEATHER, segs=14, subdivide=2
    )
    # Sculpted cuffed boot with arched instep, heel & rounded toe cap
    fx = ox * 1.32
    mb.add_taper_tube((fx, boot_y + 0.058, -0.040), (fx + side * 0.012, boot_y + 0.040, 0.148), 0.060, 0.054, 0.052, 0.040, MAT_LEATHER, segs=12)
    mb.add_sphere((fx + side * 0.012, boot_y + 0.036, 0.152), (0.052, 0.038, 0.048), MAT_LEATHER, segs=10, rings=6)
    mb.add_taper_tube((fx, ankle_y + 0.012, -0.008), (fx, boot_y + 0.072, 0.010), 0.062, 0.066, 0.060, 0.062, MAT_TRIM if armored else MAT_LEATHER, segs=12)
    return NodeDef("LeftLeg" if side > 0 else "RightLeg", (side * 0.140, hip_y, 0.0), mesh=mb)


def build_human_arm(side, shoulder_y=1.35, shoulder_x=0.26, with_weapon=None, with_shield=None, weapon_scale=1.0):
    """Layered 3-plate curved pauldron, contoured muscular arm, vambrace, gauntlet, outward weapon & angled shield."""
    mb = MeshBuilder()
    # 3-lame sculpted pauldron wrapping shoulder cleanly
    mb.add_sphere((side * 0.022, 0.016, 0.0), (0.088, 0.066, 0.094), MAT_ARMOR, segs=14, rings=7, rot=(0, 0, -side * 0.25))
    mb.add_taper_tube((side * 0.016, 0.008, 0.0), (side * 0.054, -0.046, 0.0), 0.082, 0.088, 0.086, 0.092, MAT_ARMOR, segs=14, smooth=False)
    mb.add_taper_tube((side * 0.042, -0.038, 0.0), (side * 0.072, -0.082, 0.0), 0.080, 0.086, 0.088, 0.096, MAT_TRIM, segs=14, smooth=False)
    # Contoured upper arm (bicep/tricep curve) -> elbow couter -> vambrace forearm -> gauntlet fist
    elbow = (side * 0.076, -0.255, 0.018)
    hand = (side * 0.068, -0.435, 0.195)
    mb.add_curved_tube([(side * 0.012, -0.02, 0.0), (side * 0.050, -0.14, 0.010), elbow], [(0.066, 0.066), (0.062, 0.066), (0.054, 0.054)], MAT_CLOTH, segs=12, subdivide=2)
    mb.add_sphere(elbow, (0.052, 0.052, 0.054), MAT_ARMOR, segs=10, rings=6)
    mb.add_curved_tube([elbow, (side * 0.074, -0.35, 0.105), hand], [(0.054, 0.054), (0.050, 0.052), (0.044, 0.044)], MAT_ARMOR, segs=12, subdivide=2)
    mb.add_taper_tube((side * 0.070, -0.40, 0.155), (side * 0.068, -0.432, 0.192), 0.048, 0.048, 0.045, 0.045, MAT_TRIM, segs=10)
    mb.add_sphere(hand, (0.046, 0.046, 0.050), MAT_LEATHER, segs=10, rings=6)

    children = []
    if with_weapon:
        wmb = MeshBuilder()
        sc = weapon_scale
        if with_weapon == "lance":
            p_rear = (side * 0.01, -0.52 * sc, -0.24 * sc)
            p_guard = (side * 0.03, 0.16 * sc, 0.08 * sc)
            p_collar = (side * 0.06, 1.06 * sc, 0.50 * sc)
            p_tip = (side * 0.08, 1.42 * sc, 0.67 * sc)
            wmb.add_taper_tube(p_rear, (0, 0, 0), 0.026 * sc, 0.026 * sc, 0.022 * sc, 0.022 * sc, MAT_WOOD, segs=10)
            wmb.add_sphere(p_rear, (0.038 * sc, 0.038 * sc, 0.038 * sc), MAT_TRIM, segs=10, rings=6)
            wmb.add_taper_tube((0, 0, 0), p_collar, 0.023 * sc, 0.023 * sc, 0.018 * sc, 0.018 * sc, MAT_WOOD, segs=10)
            wmb.add_taper_tube((side * 0.008, 0.04 * sc, 0.02 * sc), p_guard, 0.082 * sc, 0.082 * sc, 0.024 * sc, 0.024 * sc, MAT_TRIM, segs=14, smooth=False)
            wmb.add_taper_tube((side * 0.056, 0.98 * sc, 0.46 * sc), p_collar, 0.030 * sc, 0.030 * sc, 0.026 * sc, 0.026 * sc, MAT_TRIM, segs=10)
            wmb.add_sword_blade(p_collar, p_tip, 0.100 * sc, 0.034 * sc, MAT_METAL)
            # Flowing double-tail crimson silk cavalry pennant
            wmb.add_box((0.012, 0.19 * sc, 0.30 * sc), (side * 0.055, 0.94 * sc, 0.29 * sc), (-0.42, 0, 0), MAT_ACCENT)
            wmb.add_taper_tube((side * 0.055, 0.90 * sc, 0.16 * sc), (side * 0.055, 0.80 * sc, -0.02), 0.008, 0.048 * sc, 0.004, 0.008, MAT_ACCENT, segs=6)
        elif with_weapon == "spear":
            p_bot = (side * 0.02, -0.50 * sc, -0.13 * sc)
            p_col = (side * 0.07, 0.68 * sc, 0.22 * sc)
            p_tip = (side * 0.09, 1.00 * sc, 0.32 * sc)
            wmb.add_taper_tube(p_bot, p_col, 0.021, 0.021, 0.019, 0.019, MAT_WOOD, segs=10)
            wmb.add_taper_tube((side * 0.064, 0.62 * sc, 0.20 * sc), p_col, 0.032, 0.032, 0.026, 0.026, MAT_TRIM, segs=10)
            wmb.add_sword_blade(p_col, p_tip, 0.088 * sc, 0.028 * sc, MAT_METAL)
            wmb.add_box((0.010, 0.15 * sc, 0.12 * sc), (side * 0.062, 0.56 * sc, 0.12 * sc), (-0.28, 0, 0), MAT_ACCENT)
        elif with_weapon in ("sword", "broadsword"):
            wlen = (1.00 if with_weapon == "broadsword" else 0.90) * sc
            bw = (0.096 if with_weapon == "broadsword" else 0.076) * sc
            bt = (0.030 if with_weapon == "broadsword" else 0.024) * sc
            wmb.add_taper_tube((-side * 0.02, -0.14, -0.03), (side * 0.02, 0.08, 0.02), 0.024, 0.024, 0.026, 0.026, MAT_LEATHER, segs=10)
            wmb.add_sphere((-side * 0.025, -0.160, -0.034), (0.038, 0.034, 0.038), MAT_TRIM, segs=10, rings=6)
            wmb.add_box((0.24 if with_weapon == "broadsword" else 0.20, 0.036, 0.050), (side * 0.02, 0.09, 0.026), (-0.30, 0, -side * 0.22), MAT_TRIM)
            p_base = (side * 0.022, 0.10, 0.03)
            p_tip = (side * 0.23, 0.10 + wlen * 0.80, 0.03 + wlen * 0.55)
            wmb.add_sword_blade(p_base, p_tip, bw, bt, MAT_METAL)
        children.append(NodeDef("WeaponNode", hand, mesh=wmb))

    if with_shield:
        smb = MeshBuilder()
        sh_ry = -side * 0.44
        if with_shield == "round":
            smb.add_taper_tube((0.02, 0, 0), (0.068, 0, 0), 0.23, 0.23, 0.21, 0.21, MAT_ARMOR, segs=18, smooth=False)
            smb.add_taper_tube((0.064, 0, 0), (0.084, 0, 0), 0.238, 0.238, 0.222, 0.222, MAT_TRIM, segs=18, smooth=False)
            smb.add_sphere((0.088, 0, 0), (0.044, 0.070, 0.070), MAT_TRIM, segs=10, rings=6)
            smb.add_sphere((0.116, 0, 0), (0.022, 0.032, 0.032), MAT_GEM, segs=8, rings=5)
        else:
            smb.add_box((0.046, 0.36, 0.34), (0.048, -0.01, 0.01), (0, 0, 0), MAT_ARMOR)
            smb.add_taper_tube((0.048, -0.18, 0.01), (0.048, -0.37, 0.01), 0.024, 0.165, 0.018, 0.024, MAT_TRIM, segs=4, smooth=False)
            smb.add_box((0.056, 0.38, 0.042), (0.054, -0.01, 0.175), (0, 0, 0), MAT_TRIM)
            smb.add_box((0.056, 0.38, 0.042), (0.054, -0.01, -0.155), (0, 0, 0), MAT_TRIM)
            smb.add_sphere((0.082, 0.0, 0.01), (0.026, 0.052, 0.052), MAT_GEM, segs=8, rings=5)
        smb.transform(ry=sh_ry)
        children.append(NodeDef("ShieldPivot", (side * 0.092, -0.36, 0.145), mesh=smb))

    return NodeDef("LeftArm" if side > 0 else "RightArm", (side * shoulder_x, shoulder_y, 0.0), mesh=mb, children=children)


def add_human_torso(mb, y_pelvis=0.90, style="soldier", scale_w=1.0):
    """Contoured torso with pectoral chest, narrow waist, pleated flaring skirt/battle coat & multi-fold draped velvet cloak."""
    sw = scale_w
    mb.add_taper_tube((0, y_pelvis - 0.04, 0), (0, y_pelvis + 0.12, 0), 0.194 * sw, 0.140 * sw, 0.156 * sw, 0.118 * sw, MAT_CLOTH, segs=16)
    mb.add_taper_tube((0, y_pelvis + 0.09, 0), (0, y_pelvis + 0.158, 0), 0.168 * sw, 0.132 * sw, 0.168 * sw, 0.132 * sw, MAT_LEATHER, segs=16)
    mb.add_box((0.086 * sw, 0.066, 0.042), (0, y_pelvis + 0.124, 0.138 * sw), (0, 0, 0), MAT_TRIM)

    if style in ("queen", "king"):
        # Multi-pleated sinusoidal flared war-skirt / armored battle coat
        skirt_mat = MAT_CLOTH if style == "queen" else MAT_ARMOR
        skirt_len = 0.25 if style == "queen" else 0.22
        segs = 20
        rings = []
        for ri in range(4):
            t = ri / 3.0
            y = y_pelvis + 0.09 - t * skirt_len
            rx = (0.172 + t * 0.098) * sw
            rz = (0.134 + t * 0.064) * sw
            pleat = 0.014 * t
            ring = []
            for si in range(segs):
                a = 2.0 * math.pi * si / segs
                w = 1.0 + pleat * math.sin(a * 8.0) / max(rx, 0.05)
                ring.append((math.cos(a) * rx * w, y, math.sin(a) * rz * w))
            rings.append(ring)
        mb.add_loft(rings, skirt_mat, smooth=True)
        # Gold brocade hem border
        mb.add_taper_tube((0, y_pelvis + 0.09 - skirt_len + 0.03, 0), (0, y_pelvis + 0.09 - skirt_len - 0.015, 0), 0.260 * sw, 0.192 * sw, 0.278 * sw, 0.204 * sw, MAT_TRIM, segs=20, smooth=False)
        mb.add_box((0.108 * sw, 0.30, 0.034), (0, y_pelvis - 0.06, 0.178 * sw), (-0.15, 0, 0), MAT_ACCENT)
    else:
        for s in (-1, 1):
            mb.add_box((0.044, 0.21, 0.18), (s * 0.19 * sw, y_pelvis - 0.03, 0.0), (0, 0, -s * 0.09), MAT_ARMOR)
        mb.add_box((0.125 * sw, 0.19, 0.032), (0, y_pelvis - 0.02, 0.132 * sw), (-0.10, 0, 0), MAT_ACCENT)
        mb.add_box((0.125 * sw, 0.19, 0.032), (0, y_pelvis - 0.02, -0.132 * sw), (0.10, 0, 0), MAT_CLOTH)

    waist_w = (0.144 if style == "queen" else 0.160) * sw
    chest_w = (0.214 if style == "queen" else 0.248) * sw
    chest_h = 0.49 if style in ("king", "queen") else 0.46
    mb.add_taper_tube((0, y_pelvis + 0.14, 0), (0, y_pelvis + chest_h, 0.01), waist_w, 0.120 * sw, chest_w, 0.152 * sw, MAT_ARMOR, segs=18)
    # Refined breastplate contour (broad flat armor plates for males, tasteful subtle curve for Queen)
    if style == "queen":
        for s in (-1, 1):
            mb.add_sphere((s * 0.072 * sw, y_pelvis + chest_h - 0.155, 0.108 * sw), (0.072 * sw, 0.056, 0.034 * sw), MAT_ARMOR, segs=12, rings=6)
    else:
        for s in (-1, 1):
            mb.add_box((0.128 * sw, 0.125, 0.040 * sw), (s * 0.076 * sw, y_pelvis + chest_h - 0.145, 0.118 * sw), (-0.12, s * 0.22, 0), MAT_ARMOR)
    mb.add_sphere((0, y_pelvis + chest_h - 0.03, 0.0), (chest_w * 1.05, 0.090, 0.158 * sw), MAT_ARMOR, segs=18, rings=8)
    mb.add_taper_tube((0, y_pelvis + chest_h - 0.01, 0.01), (0, y_pelvis + chest_h + 0.052, 0.01), 0.152 * sw, 0.124 * sw, 0.106 * sw, 0.096 * sw, MAT_TRIM, segs=16)

    if style in ("king", "queen"):
        mb.add_sphere((0, y_pelvis + 0.34, 0.160 * sw), (0.038, 0.046, 0.024), MAT_TRIM, segs=10, rings=5)
        mb.add_sphere((0, y_pelvis + 0.34, 0.174 * sw), (0.024, 0.030, 0.016), MAT_GEM, segs=8, rings=5)
        # Shoulder clasps anchoring draped multi-fold velvet mantle
        for s in (-1, 1):
            mb.add_sphere((s * 0.195 * sw, y_pelvis + chest_h - 0.02, -0.06 * sw), (0.036, 0.032, 0.036), MAT_TRIM, segs=10, rings=5)
        # 6-ring undulating draped cape (smooth sinusoidal cloth folds!)
        ny = 6
        end_y = y_pelvis - (0.44 if style == "king" else 0.34)
        top_y = y_pelvis + chest_h - 0.02
        rings = []
        for ri in range(ny):
            t = ri / (ny - 1)
            cy = top_y + (end_y - top_y) * t
            cz = (-0.08 - 0.21 * (t ** 0.85)) * sw
            hw = (0.21 + 0.18 * t) * sw
            fold_amp = 0.012 + 0.022 * t
            front_pts, back_pts = [], []
            cols = 7
            for ci in range(cols):
                u = (ci / (cols - 1)) * 2.0 - 1.0  # -1..1
                x = u * hw
                curve_z = 0.055 * (u * u)
                wave = math.sin(u * math.pi * 2.0) * fold_amp
                back_pts.append((x, cy, cz + curve_z - 0.024 + wave))
            for ci in range(cols - 1, -1, -1):
                u = (ci / (cols - 1)) * 2.0 - 1.0
                x = u * hw
                curve_z = 0.055 * (u * u)
                wave = math.sin(u * math.pi * 2.0) * fold_amp
                front_pts.append((x, cy, cz + curve_z + 0.018 + wave))
            rings.append(back_pts + front_pts)
        mb.add_loft(rings, MAT_ACCENT, smooth=False)
    elif style == "soldier":
        mb.add_sphere((0, y_pelvis + 0.33, 0.150 * sw), (0.048, 0.048, 0.024), MAT_TRIM, segs=10, rings=5)


# =============================================================================
# 1. PAWN — Infantry Spearman (~1.60m)
# =============================================================================
def build_pawn():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.78, style="soldier", scale_w=0.92)
    head_mb = MeshBuilder(); add_human_head(head_mb, head_style="soldier", y_offset=0.0)
    head = NodeDef("HeadPivot", (0, 1.24, 0.0), mesh=head_mb)
    l_leg = build_human_leg( 1, hip_y=0.78, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.78, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.18, shoulder_x=0.242, with_shield="round")
    r_arm = build_human_arm(-1, shoulder_y=1.18, shoulder_x=0.242, with_weapon="spear", weapon_scale=0.86)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 2. QUEEN — Tall Regal Warrior Queen (~1.92m)
# =============================================================================
def build_queen():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.98, style="queen", scale_w=0.98)
    head_mb = MeshBuilder(); add_human_head(head_mb, head_style="queen", y_offset=0.0)
    crown = make_crown_node("queen", y_offset=0.22)
    head = NodeDef("HeadPivot", (0, 1.50, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=0.98, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.98, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.43, shoulder_x=0.248, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.43, shoulder_x=0.248, with_weapon="sword", weapon_scale=1.06)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 3. KING — Tallest Commanding Monarch (~2.12m)
# =============================================================================
def build_king():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=1.08, style="king", scale_w=1.10)
    head_mb = MeshBuilder(); add_human_head(head_mb, head_style="king", y_offset=0.0)
    crown = make_crown_node("king", y_offset=0.23)
    head = NodeDef("HeadPivot", (0, 1.62, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=1.08, armored=True)
    r_leg = build_human_leg(-1, hip_y=1.08, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.55, shoulder_x=0.288, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.55, shoulder_x=0.288, with_weapon="broadsword", weapon_scale=1.12)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 4. KNIGHT — Sculpted Arabian Warhorse + Armored Lancer w/ Cavalry Spear
# =============================================================================
def build_knight():
    mount_y = 0.96
    h_mb = MeshBuilder()

    # Smooth Catmull-Rom 15-ring anatomical equine barrel
    raw_profiles = [
        (-0.69, 0.14, 0.085, 0.095),
        (-0.56, 0.16, 0.235, 0.235),
        (-0.34, 0.14, 0.278, 0.262),
        (-0.08, 0.09, 0.262, 0.242),
        ( 0.18, 0.10, 0.276, 0.278),
        ( 0.42, 0.17, 0.270, 0.296),
        ( 0.60, 0.18, 0.205, 0.228),
        ( 0.70, 0.16, 0.092, 0.104),
    ]
    profiles = sample_ring_profiles(raw_profiles, steps_per_seg=2)
    segs = 18
    torso_rings = [
        [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]
        for (z, yc, rx, ry) in profiles
    ]
    h_mb.add_loft(torso_rings, MAT_MOUNT, smooth=True)
    # Sculpted muscular pectorals, shoulder blades, withers, & rounded haunches
    for s in (-1, 1):
        h_mb.add_sphere((s * 0.162, 0.135, 0.42), (0.158, 0.225, 0.215), MAT_MOUNT, segs=12, rings=7)
        h_mb.add_sphere((s * 0.158, 0.168, -0.45), (0.176, 0.238, 0.236), MAT_MOUNT, segs=12, rings=7)
        h_mb.add_sphere((s * 0.095, 0.130, 0.60), (0.112, 0.155, 0.110), MAT_MOUNT, segs=10, rings=6)
    h_mb.add_sphere((0, 0.348, 0.36), (0.145, 0.105, 0.210), MAT_MOUNT, segs=12, rings=6)

    # Graceful arched swan neck blending from deep brisket to poll
    neck_pts = [(0, 0.20, 0.30), (0, 0.36, 0.44), (0, 0.54, 0.54), (0, 0.68, 0.61), (0, 0.75, 0.65)]
    neck_rad = [(0.222, 0.268), (0.186, 0.226), (0.146, 0.180), (0.116, 0.142), (0.098, 0.116)]
    h_mb.add_curved_tube(neck_pts, neck_rad, MAT_MOUNT, segs=16, subdivide=3)

    # Layered sweeping wind-blown mane crest
    mane_pts = [(0, 0.32, 0.22), (0, 0.50, 0.34), (0, 0.67, 0.45), (0, 0.79, 0.55), (0, 0.82, 0.63)]
    mane_rad = [(0.036, 0.072), (0.048, 0.096), (0.044, 0.088), (0.036, 0.072), (0.020, 0.040)]
    h_mb.add_curved_tube(mane_pts, mane_rad, MAT_HAIR, segs=10, subdivide=2)
    # Lush flowing multi-strand horse tail
    for sx, ox_r in ((0.0, 1.0), (-0.042, 0.62), (0.042, 0.62)):
        t_pts = [(sx * 0.5, 0.23, -0.59), (sx, 0.12, -0.77), (sx * 1.15, -0.18, -0.89), (sx * 1.2, -0.54, -0.87), (sx * 1.1, -0.77, -0.77)]
        t_rad = [(0.052*ox_r, 0.052), (0.080*ox_r, 0.072), (0.092*ox_r, 0.076), (0.068*ox_r, 0.054), (0.026*ox_r, 0.020)]
        h_mb.add_curved_tube(t_pts, t_rad, MAT_HAIR, segs=10, subdivide=2)

    # Molded velvet saddlecloth panels hugging barrel curvature + gold trim
    for s in (-1, 1):
        h_mb.add_box((0.034, 0.35, 0.52), (s * 0.285, 0.17, -0.02), (0, 0, s * 0.11), MAT_ACCENT)
        h_mb.add_box((0.040, 0.046, 0.54), (s * 0.304, 0.015, -0.02), (0, 0, s * 0.11), MAT_TRIM)
    h_mb.add_box((0.37, 0.072, 0.44), (0, 0.35, -0.02), (0, 0, 0), MAT_LEATHER)
    h_mb.add_box((0.33, 0.115, 0.072), (0, 0.425,  0.175), (-0.22, 0, 0), MAT_LEATHER)
    h_mb.add_box((0.35, 0.135, 0.072), (0, 0.435, -0.215), ( 0.22, 0, 0), MAT_TRIM)
    for s in (-1, 1):
        h_mb.add_taper_tube((s * 0.275, 0.28, 0.03), (s * 0.312, -0.10, 0.09), 0.015, 0.015, 0.015, 0.015, MAT_LEATHER, segs=8)
        h_mb.add_box((0.084, 0.025, 0.094), (s * 0.312, -0.11, 0.09), (0, 0, 0), MAT_TRIM)
    h_mb.add_taper_tube((-0.24, 0.18, 0.46), (0.0, 0.16, 0.65), 0.028, 0.036, 0.030, 0.038, MAT_LEATHER, segs=8)
    h_mb.add_taper_tube(( 0.24, 0.18, 0.46), (0.0, 0.16, 0.65), 0.028, 0.036, 0.030, 0.038, MAT_LEATHER, segs=8)
    h_mb.add_sphere((0, 0.16, 0.68), (0.080, 0.080, 0.028), MAT_TRIM, segs=12, rings=5)
    h_mb.add_sphere((0, 0.16, 0.706), (0.030, 0.030, 0.014), MAT_GEM, segs=8, rings=5)
    for s in (-1, 1):
        h_mb.add_curved_tube([(s * 0.08, 0.63, 0.89), (s * 0.20, 0.50, 0.52), (s * 0.24, 0.46, 0.20)],
                             [(0.012, 0.012), (0.012, 0.012), (0.012, 0.012)], MAT_LEATHER, segs=6, subdivide=2)

    # MountHead — dished noble Arabian skull!
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.022, 0.072), (0.118, 0.128, 0.156), MAT_MOUNT, segs=16, rings=8)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.074, -0.022, 0.105), (0.060, 0.078, 0.090), MAT_MOUNT, segs=12, rings=6)
    mh_mb.add_curved_tube([(0, 0.045, 0.10), (0, -0.062, 0.27), (0, -0.155, 0.425)],
                          [(0.096, 0.110), (0.076, 0.086), (0.060, 0.066)], MAT_MOUNT, segs=14, subdivide=2)
    mh_mb.add_sphere((0, -0.160, 0.435), (0.068, 0.058, 0.058), MAT_MOUNT, segs=12, rings=6)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.098, 0.050, 0.158), (0.020, 0.025, 0.025), MAT_IRIS, segs=8, rings=5)
        mh_mb.add_sphere((s * 0.040, -0.145, 0.474), (0.018, 0.016, 0.013), MAT_HAIR, segs=8, rings=5)
        mh_mb.add_taper_tube((s * 0.060, 0.112, 0.012), (s * 0.078, 0.298, 0.082), 0.036, 0.028, 0.008, 0.008, MAT_MOUNT, segs=8)
    mh_mb.add_taper_tube((0, 0.125, 0.092), (0, 0.072, 0.245), 0.036, 0.022, 0.012, 0.009, MAT_HAIR, segs=8)
    mh_mb.add_box((0.078, 0.21, 0.022), (0, -0.02, 0.262), (-0.54, 0, 0), MAT_TRIM)
    mh_mb.add_taper_tube((0, -0.08, 0.302), (0, -0.12, 0.372), 0.080, 0.088, 0.076, 0.082, MAT_TRIM, segs=12)
    mount_head = NodeDef("MountHead", (0, 0.72, 0.64), mesh=mh_mb)

    # 4 articulated athletic equine legs grounded at y = 0
    leg_fl = NodeDef("MountLeg_FL", ( 0.188, -0.04,  0.415))
    leg_fr = NodeDef("MountLeg_FR", (-0.188, -0.04,  0.415))
    leg_bl = NodeDef("MountLeg_BL", ( 0.192, -0.02, -0.415))
    leg_br = NodeDef("MountLeg_BR", (-0.192, -0.02, -0.415))
    for leg in (leg_fl, leg_fr):
        lmb = MeshBuilder()
        y_top = 0.92
        knee = (0, -y_top * 0.44, 0.074)
        fet = (0, -y_top + 0.14, 0.026)
        hoof = (0, -y_top, 0.094)
        lmb.add_taper_tube((0, 0.14, -0.02), knee, 0.120, 0.135, 0.056, 0.062, MAT_MOUNT, segs=12)
        lmb.add_sphere(knee, (0.060, 0.062, 0.064), MAT_MOUNT, segs=10, rings=6)
        lmb.add_taper_tube(knee, fet, 0.048, 0.052, 0.038, 0.040, MAT_MOUNT, segs=12)
        lmb.add_sphere(fet, (0.046, 0.042, 0.048), MAT_MOUNT, segs=10, rings=5)
        lmb.add_taper_tube(fet, hoof, 0.038, 0.040, 0.066, 0.070, MAT_HOOF, segs=12, smooth=False)
        leg.mesh = lmb
    for leg in (leg_bl, leg_br):
        lmb = MeshBuilder()
        y_top = 0.94
        stifle = (0, -y_top * 0.28, 0.082)
        hock = (0, -y_top * 0.56, -0.158)
        fet = (0, -y_top + 0.14, -0.088)
        hoof = (0, -y_top, -0.018)
        lmb.add_taper_tube((0, 0.16, -0.02), stifle, 0.148, 0.168, 0.104, 0.120, MAT_MOUNT, segs=12)
        lmb.add_taper_tube(stifle, hock, 0.098, 0.112, 0.056, 0.068, MAT_MOUNT, segs=12)
        lmb.add_sphere(hock, (0.058, 0.062, 0.070), MAT_MOUNT, segs=10, rings=6)
        lmb.add_taper_tube(hock, fet, 0.048, 0.052, 0.038, 0.040, MAT_MOUNT, segs=12)
        lmb.add_sphere(fet, (0.046, 0.042, 0.048), MAT_MOUNT, segs=10, rings=5)
        lmb.add_taper_tube(fet, hoof, 0.038, 0.040, 0.066, 0.070, MAT_HOOF, segs=12, smooth=False)
        leg.mesh = lmb

    # Armored cavalry lancer seated firmly in saddle holding cavalry spear/lance
    r_mb = MeshBuilder()
    add_human_torso(r_mb, y_pelvis=0.04, style="knight", scale_w=0.98)
    for s in (-1, 1):
        knee = (s * 0.302, -0.14, 0.21)
        ankle = (s * 0.310, -0.45, 0.08)
        r_mb.add_taper_tube((s * 0.15, 0.04, 0.0), knee, 0.092, 0.092, 0.068, 0.068, MAT_CLOTH, segs=10)
        r_mb.add_sphere(knee, (0.060, 0.060, 0.060), MAT_ARMOR, segs=10, rings=6)
        r_mb.add_taper_tube(knee, ankle, 0.064, 0.066, 0.048, 0.048, MAT_ARMOR, segs=10)
        r_mb.add_taper_tube((s * 0.310, -0.45, 0.05), (s * 0.310, -0.47, 0.195), 0.052, 0.044, 0.044, 0.036, MAT_LEATHER, segs=10)
    r_head_mb = MeshBuilder(); add_human_head(r_head_mb, head_style="knight", y_offset=0.0)
    r_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=r_head_mb)
    r_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.258, with_shield="heater")
    r_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.258, with_weapon="lance", weapon_scale=0.94)
    rider = NodeDef("BodyRoot", (0, 0.36, -0.02), mesh=r_mb, children=[r_head, r_larm, r_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=h_mb, children=[mount_head, leg_fl, leg_fr, leg_bl, leg_br, rider])


# =============================================================================
# 5. BISHOP — Sculpted Asian War Elephant + Ornate Howdah + Commander
# =============================================================================
def build_bishop():
    mount_y = 0.86
    e_mb = MeshBuilder()

    raw_profiles = [
        (-0.74, 0.06, 0.15, 0.17),
        (-0.56, 0.12, 0.38, 0.36),
        (-0.20, 0.17, 0.44, 0.42),
        ( 0.22, 0.22, 0.46, 0.46),
        ( 0.54, 0.20, 0.41, 0.43),
        ( 0.70, 0.14, 0.21, 0.23),
    ]
    profiles = sample_ring_profiles(raw_profiles, steps_per_seg=2)
    segs = 18
    body_rings = [
        [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]
        for (z, yc, rx, ry) in profiles
    ]
    e_mb.add_loft(body_rings, MAT_MOUNT, smooth=True)
    e_mb.add_curved_tube([(0, 0.10, -0.71), (0, -0.18, -0.82), (0, -0.40, -0.80)],
                         [(0.044, 0.044), (0.028, 0.028), (0.048, 0.038)], MAT_MOUNT, segs=8, subdivide=2)

    # Draped royal velvet caparison side blankets with double gold fringe
    for s in (-1, 1):
        e_mb.add_box((0.056, 0.48, 0.66), (s * 0.448, 0.26, -0.02), (0, 0, s * 0.09), MAT_ACCENT)
        e_mb.add_box((0.068, 0.062, 0.68), (s * 0.472, 0.04, -0.02), (0, 0, s * 0.09), MAT_TRIM)
    e_mb.add_box((0.90, 0.056, 0.68), (0, 0.535, -0.02), (0, 0, 0), MAT_ACCENT)

    # Ornate carved gilded howdah
    hw_y = 0.55
    e_mb.add_box((0.72, 0.072, 0.66), (0, hw_y, -0.02), (0, 0, 0), MAT_WOOD)
    e_mb.add_box((0.70, 0.15, 0.048), (0, hw_y + 0.105, -0.32), (0, 0, 0), MAT_ACCENT)
    for s in (-1, 1):
        e_mb.add_box((0.048, 0.15, 0.62), (s * 0.33, hw_y + 0.105, -0.02), (0, 0, 0), MAT_ACCENT)
        e_mb.add_box((0.062, 0.054, 0.64), (s * 0.33, hw_y + 0.215, -0.02), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.70, 0.054, 0.062), (0, hw_y + 0.215, -0.32), (0, 0, 0), MAT_TRIM)
    for sx in (-1, 1):
        for sz in (-1, 1):
            px, pz = sx * 0.33, -0.02 + sz * 0.30
            e_mb.add_taper_tube((px, hw_y + 0.02, pz), (px, hw_y + 0.26, pz), 0.038, 0.038, 0.030, 0.030, MAT_TRIM, segs=10)
            e_mb.add_sphere((px, hw_y + 0.295, pz), (0.042, 0.052, 0.042), MAT_TRIM, segs=10, rings=6)

    # Twin-domed Asian elephant skull + scalloped curved ears + sweeping tusks w/ bronze tips
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.06, 0.14), (0.31, 0.32, 0.29), MAT_MOUNT, segs=18, rings=10)
    for s in (-1, 1):
        # Twin parietal skull domes
        mh_mb.add_sphere((s * 0.125, 0.20, 0.215), (0.145, 0.140, 0.145), MAT_MOUNT, segs=12, rings=7)
        mh_mb.add_sphere((s * 0.244, 0.075, 0.275), (0.026, 0.026, 0.026), MAT_IRIS, segs=8, rings=5)
        # Multi-lobed curved ear fan angled softly backward
        mh_mb.add_sphere((s * 0.41, 0.13, -0.055), (0.26, 0.28, 0.050), MAT_MOUNT, segs=14, rings=7, rot=(0.06, -s * 0.42, -s * 0.12))
        mh_mb.add_sphere((s * 0.35, -0.08, -0.095), (0.19, 0.20, 0.040), MAT_MOUNT, segs=12, rings=6, rot=(0.06, -s * 0.48, -s * 0.16))
        tusk_pts = [(s * 0.158, -0.14, 0.26), (s * 0.220, -0.22, 0.50), (s * 0.232, -0.11, 0.76), (s * 0.178, 0.09, 0.92)]
        tusk_rad = [(0.060, 0.056), (0.050, 0.046), (0.034, 0.030), (0.012, 0.012)]
        mh_mb.add_curved_tube(tusk_pts, tusk_rad, MAT_IVORY, segs=10, subdivide=2)
        mh_mb.add_taper_tube((s * 0.220, -0.21, 0.47), (s * 0.228, -0.19, 0.55), 0.054, 0.050, 0.051, 0.047, MAT_TRIM, segs=10)
        mh_mb.add_taper_tube((s * 0.196,  0.02, 0.85), (s * 0.174,  0.11, 0.94), 0.026, 0.024, 0.008, 0.008, MAT_TRIM, segs=10)
    mh_mb.add_sphere((0, 0.21, 0.388), (0.098, 0.124, 0.036), MAT_TRIM, segs=12, rings=6)
    mh_mb.add_sphere((0, 0.21, 0.422), (0.036, 0.044, 0.018), MAT_GEM, segs=8, rings=5)

    # Wrinkled S-curved muscular trunk
    tk_mb = MeshBuilder()
    trunk_pts = [(0, 0.02, -0.02), (0, -0.16, 0.15), (0, -0.37, 0.23), (0, -0.59, 0.19), (0, -0.73, 0.25), (0, -0.71, 0.36)]
    trunk_rad = [(0.132, 0.124), (0.106, 0.098), (0.082, 0.078), (0.062, 0.060), (0.048, 0.046), (0.038, 0.034)]
    tk_mb.add_curved_tube(trunk_pts, trunk_rad, MAT_MOUNT, segs=14, subdivide=3, wrinkle_amp=0.065, wrinkle_freq=9.0)
    trunk = NodeDef("TrunkPivot", (0, -0.06, 0.34), mesh=tk_mb)
    mount_head = NodeDef("MountHead", (0, 0.21, 0.54), mesh=mh_mb, children=[trunk])

    # 4 sturdy wrinkled pillar legs grounded at y = 0 w/ 4 ivory toenails
    leg_nodes = []
    for name, lx, lz in [
        ("MountLeg_FL",  0.27,  0.36),
        ("MountLeg_FR", -0.27,  0.36),
        ("MountLeg_BL",  0.27, -0.39),
        ("MountLeg_BR", -0.27, -0.39),
    ]:
        lmb = MeshBuilder()
        lmb.add_curved_tube(
            [(0, 0.12, 0), (0, -mount_y * 0.50, 0.025), (0, -mount_y, 0.018)],
            [(0.160, 0.170), (0.130, 0.138), (0.154, 0.162)],
            MAT_MOUNT, segs=14, subdivide=2, wrinkle_amp=0.04, wrinkle_freq=4.0
        )
        lmb.add_taper_tube((0, -mount_y + 0.19, 0.01), (0, -mount_y + 0.24, 0.01), 0.134, 0.142, 0.134, 0.142, MAT_TRIM, segs=14, smooth=False)
        for ti in (-1.5, -0.5, 0.5, 1.5):
            lmb.add_sphere((ti * 0.044, -mount_y + 0.032, 0.156), (0.022, 0.022, 0.020), MAT_IVORY, segs=6, rings=4)
        leg_nodes.append(NodeDef(name, (lx, 0.0, lz), mesh=lmb))

    c_mb = MeshBuilder()
    add_human_torso(c_mb, y_pelvis=0.04, style="soldier", scale_w=0.98)
    c_head_mb = MeshBuilder(); add_human_head(c_head_mb, head_style="mahout", y_offset=0.0)
    c_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=c_head_mb)
    c_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.258, with_shield="round")
    c_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.258, with_weapon="spear", weapon_scale=0.88)
    commander = NodeDef("BodyRoot", (0, hw_y + 0.08, -0.02), mesh=c_mb, children=[c_head, c_larm, c_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=e_mb, children=[mount_head, *leg_nodes, commander])


# =============================================================================
# 6. ROOK — Curved-Front Imperial War Chariot + Spoked Wheels + Tiger Banner
# =============================================================================
def build_chariot_wheel(name, x_pos, radius=0.45):
    mb = MeshBuilder()
    segs = 24
    wood_r = radius - 0.030
    iron_r = radius + 0.008
    for i in range(segs):
        a0 = 2.0 * math.pi * i / segs
        a1 = 2.0 * math.pi * (i + 1) / segs
        p0 = (0.0, math.sin(a0) * wood_r, math.cos(a0) * wood_r)
        p1 = (0.0, math.sin(a1) * wood_r, math.cos(a1) * wood_r)
        mb.add_taper_tube(p0, p1, 0.058, 0.046, 0.058, 0.046, MAT_WOOD, segs=6, smooth=False)
        q0 = (0.0, math.sin(a0) * iron_r, math.cos(a0) * iron_r)
        q1 = (0.0, math.sin(a1) * iron_r, math.cos(a1) * iron_r)
        mb.add_taper_tube(q0, q1, 0.050, 0.018, 0.050, 0.018, MAT_METAL, segs=6, smooth=False)
    for i in range(12):
        a = 2.0 * math.pi * i / 12.0
        p1 = (0.0, math.sin(a) * (wood_r - 0.01), math.cos(a) * (wood_r - 0.01))
        mb.add_taper_tube((0.0, 0.0, 0.0), p1, 0.025, 0.025, 0.019, 0.019, MAT_WOOD, segs=8)
    mb.add_taper_tube((-0.115, 0.0, 0.0), (0.115, 0.0, 0.0), 0.102, 0.102, 0.082, 0.082, MAT_TRIM, segs=16, smooth=False)
    return NodeDef(name, (x_pos, radius + 0.024, 0.0), mesh=mb)


def build_rook():
    c_mb = MeshBuilder()
    deck_y = 0.44
    c_mb.add_box((1.08, 0.095, 0.86), (0, deck_y, 0.0), (0, 0, 0), MAT_WOOD)
    c_mb.add_taper_tube((-0.68, deck_y + 0.03, 0.0), (0.68, deck_y + 0.03, 0.0), 0.064, 0.064, 0.064, 0.064, MAT_ARMOR, segs=12)

    # Smooth 7-panel curved bronze breastwork + embossed vertical ribs
    for ang, px, pz, pw in [
        ( 0.0,    0.0,  0.43, 0.34),
        ( 0.28,  0.24,  0.39, 0.20),
        (-0.28, -0.24,  0.39, 0.20),
        ( 0.68,  0.40,  0.30, 0.18),
        (-0.68, -0.40,  0.30, 0.18),
        ( 1.12,  0.49,  0.16, 0.18),
        (-1.12, -0.49,  0.16, 0.18),
    ]:
        c_mb.add_box((pw, 0.50, 0.068), (px, deck_y + 0.28, pz), (0, ang, 0), MAT_ARMOR)
        c_mb.add_box((pw + 0.02, 0.064, 0.088), (px, deck_y + 0.53, pz), (0, ang, 0), MAT_TRIM)
    for sx in (-0.21, 0.21):
        c_mb.add_box((0.044, 0.48, 0.094), (sx, deck_y + 0.27, 0.42), (0, 0, 0), MAT_TRIM)
    c_mb.add_sphere((0, deck_y + 0.29, 0.48), (0.140, 0.140, 0.048), MAT_TRIM, segs=16, rings=7)
    c_mb.add_sphere((0, deck_y + 0.29, 0.525), (0.050, 0.050, 0.020), MAT_GEM, segs=10, rings=5)

    for s in (-1, 1):
        c_mb.add_box((0.066, 0.40, 0.58), (s * 0.515, deck_y + 0.23, -0.10), (0, 0, 0), MAT_WOOD)
        c_mb.add_box((0.088, 0.056, 0.62), (s * 0.515, deck_y + 0.43, -0.10), (0, 0, 0), MAT_TRIM)
        c_mb.add_taper_tube((s * 0.515, deck_y + 0.04, -0.39), (s * 0.515, deck_y + 0.48, -0.39), 0.038, 0.038, 0.030, 0.030, MAT_TRIM, segs=10)

    # Sweeping upturned bronze dragon/makara prow
    c_mb.add_curved_tube([(0, deck_y + 0.02, 0.42), (0, deck_y + 0.14, 0.70), (0, deck_y + 0.34, 0.87)],
                         [(0.062, 0.052), (0.052, 0.044), (0.038, 0.034)], MAT_TRIM, segs=12, subdivide=2)
    c_mb.add_sphere((0, deck_y + 0.36, 0.89), (0.058, 0.058, 0.074), MAT_TRIM, segs=10, rings=6)

    pole_x, pole_z = -0.47, -0.38
    c_mb.add_taper_tube((pole_x, deck_y + 0.04, pole_z), (pole_x, 2.24, pole_z), 0.026, 0.026, 0.020, 0.020, MAT_WOOD, segs=10)
    c_mb.add_sphere((pole_x, 2.28, pole_z), (0.048, 0.064, 0.048), MAT_TRIM, segs=10, rings=6)

    b_mb = MeshBuilder()
    b_mb.add_uv_quad_banner(0.0, 0.0, 0.0, 0.58, 0.74, MAT_BANNER)
    banner = NodeDef("BannerCloth", (pole_x, 2.16, pole_z), mesh=b_mb)

    d_y = deck_y + 0.04
    add_human_torso(c_mb, y_pelvis=d_y + 0.84, style="soldier", scale_w=0.98)
    d_head_mb = MeshBuilder(); add_human_head(d_head_mb, head_style="charioteer", y_offset=0.0)
    d_head = NodeDef("HeadPivot", (0, d_y + 1.34, 0.0), mesh=d_head_mb)
    d_lleg = build_human_leg( 1, hip_y=0.84, armored=True); d_lleg.pos = ( 0.145, d_y + 0.84, -0.02)
    d_rleg = build_human_leg(-1, hip_y=0.84, armored=True); d_rleg.pos = (-0.145, d_y + 0.84, -0.02)
    d_larm = build_human_arm( 1, shoulder_y=d_y + 1.28, shoulder_x=0.258, with_shield="round")
    d_rarm = build_human_arm(-1, shoulder_y=d_y + 1.28, shoulder_x=0.258, with_weapon="spear", weapon_scale=0.88)

    wheel_l = build_chariot_wheel("Wheel_L",  0.60, radius=0.45)
    wheel_r = build_chariot_wheel("Wheel_R", -0.60, radius=0.45)

    return NodeDef("BodyRoot", (0, 0, 0), mesh=c_mb, children=[banner, wheel_l, wheel_r, d_head, d_lleg, d_rleg, d_larm, d_rarm])


# =============================================================================
# glTF 2.0 Multi-Material Binary Writer
# =============================================================================
def write_glb(root_node, filepath):
    bin_buf = bytearray()
    buffer_views = []
    accessors = []
    meshes = []
    nodes = []
    materials = [
        {"name": mn, "doubleSided": (mn == "Mat_Banner"), "pbrMetallicRoughness": {"baseColorFactor": [1,1,1,1], "metallicFactor": 0.1, "roughnessFactor": 0.6}}
        for mn in MAT_NAMES
    ]

    def add_bv(raw_bytes, target):
        while len(bin_buf) % 4 != 0:
            bin_buf.append(0)
        offset = len(bin_buf)
        bin_buf.extend(raw_bytes)
        idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw_bytes), "target": target})
        return idx

    def add_vec_acc(data, comps, target=34962, with_minmax=False):
        fmt = "<" + "f" * (len(data) * comps)
        flat = [c for v in data for c in v]
        bv = add_bv(struct.pack(fmt, *flat), target)
        acc = {"bufferView": bv, "componentType": 5126, "count": len(data), "type": f"VEC{comps}"}
        if with_minmax:
            acc["min"] = [min(v[i] for v in data) for i in range(comps)]
            acc["max"] = [max(v[i] for v in data) for i in range(comps)]
        idx = len(accessors)
        accessors.append(acc)
        return idx

    def add_idx_acc(indices):
        if max(indices) < 65536:
            raw = struct.pack("<" + "H" * len(indices), *indices)
            ctype = 5123
        else:
            raw = struct.pack("<" + "I" * len(indices), *indices)
            ctype = 5125
        bv = add_bv(raw, 34963)
        idx = len(accessors)
        accessors.append({"bufferView": bv, "componentType": ctype, "count": len(indices), "type": "SCALAR"})
        return idx

    total_tris = 0
    total_prims = 0

    def emit(node):
        nonlocal total_tris, total_prims
        child_indices = [emit(ch) for ch in node.children]
        nd = {"name": node.name}
        if node.pos != (0, 0, 0):
            nd["translation"] = [round(x, 5) for x in node.pos]
        if child_indices:
            nd["children"] = child_indices
        if node.mesh is not None and not node.mesh.is_empty():
            prims = []
            for mat_id in sorted(node.mesh.groups.keys()):
                g = node.mesh.groups[mat_id]
                if not g["idx"]:
                    continue
                total_tris += len(g["idx"]) // 3
                total_prims += 1
                prims.append({
                    "attributes": {
                        "POSITION": add_vec_acc(g["pos"], 3, with_minmax=True),
                        "NORMAL": add_vec_acc(g["nrm"], 3),
                        "TEXCOORD_0": add_vec_acc(g["uv0"], 2),
                        "COLOR_0": add_vec_acc(g["col"], 4),
                    },
                    "indices": add_idx_acc(g["idx"]),
                    "material": mat_id,
                })
            mi = len(meshes)
            meshes.append({"name": node.name, "primitives": prims})
            nd["mesh"] = mi
        ni = len(nodes)
        nodes.append(nd)
        return ni

    root_idx = emit(root_node)
    while len(bin_buf) % 4 != 0:
        bin_buf.append(0)
    gltf = {
        "asset": {"version": "2.0", "generator": "build_models_hq.py"},
        "scene": 0,
        "scenes": [{"nodes": [root_idx]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_buf)}],
    }
    jb = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(jb) % 4 != 0:
        jb += b" "
    total_len = 12 + 8 + len(jb) + 8 + len(bin_buf)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(jb), 0x4E4F534A))
        f.write(jb)
        f.write(struct.pack("<II", len(bin_buf), 0x004E4942))
        f.write(bin_buf)
    print(f"wrote {os.path.basename(filepath):11s} nodes={len(nodes):2d} prims={total_prims:2d} tris={total_tris:5d} size={total_len//1024:4d}KB")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, fn in [
        ("pawn.glb", build_pawn),
        ("knight.glb", build_knight),
        ("bishop.glb", build_bishop),
        ("rook.glb", build_rook),
        ("queen.glb", build_queen),
        ("king.glb", build_king),
    ]:
        write_glb(fn(), os.path.join(OUT_DIR, name))


if __name__ == "__main__":
    main()
