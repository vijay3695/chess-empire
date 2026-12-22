#!/usr/bin/env python3
"""
Procedural low-poly human & animal GLB generator for Granite Empire Chess.

Produces 6 optimized, rig-compatible GLB files under assets/models/:
  pawn.glb, knight.glb, bishop.glb, rook.glb, queen.glb, king.glb

Design goals:
- Complete, anatomically readable human figures (head, neck, torso, waist,
  hips, thighs, knees, shins, boots, elbows, hands) — NO chess-pawn cones!
- Real horse anatomy (lofted barrel, arched neck, mane, wedge skull, muzzle,
  upright ears, 4 jointed legs with knees/hocks/hooves, tail) + seated rider
  with visible legs astride inside stirrups.
- Real elephant anatomy (barrel body, sloped back, domed skull, large fan ears,
  S-curved wrinkled trunk, curved ivory tusks, 4 pillar legs with toenails) +
  open low-railed howdah + visible seated commander.
- Real open 2-wheeled war chariot (deck floor, low hip-height front/sides,
  open back, outside 12-spoke wheels, draft pole + yoke, rear banner pole with
  UV-mapped tiger banner) + standing charioteer with visible legs.
- Merged per rigid animation group: 1 draw call per animated part (~300 total
  across all 32 pieces instead of ~2,780!).
- Vertex attributes for built-in StandardMaterial3D (zero custom shader risk on WebGL2):
    TEXCOORD_0 : ((material_id * 4 + 2) / 128.0, 0.5) on Mat_Piece (real UVs on Mat_Banner)
    COLOR_0    : (ao_shade, ao_shade, ao_shade, 1.0) grayscale cavity AO
"""

import json
import math
import os
import struct

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "models")

# Material IDs matching assets/shaders/palette.gdshader & piece_material_library.gd
MAT_CLOTH = 0
MAT_ARMOR = 1
MAT_TRIM = 2
MAT_SKIN = 3
MAT_METAL = 4
MAT_ACCENT = 5
MAT_BANNER = 6
MAT_WOOD = 7
MAT_IVORY = 8
MAT_MOUNT = 9
MAT_HAIR = 10
MAT_LEATHER = 11
MAT_STONE = 12
MAT_GEM = 13
MAT_SCLERA = 14
MAT_IRIS = 15
MAT_LIP = 16
MAT_HOOF = 17

# (metallic, roughness) defaults per material ID
MAT_PBR = {
    MAT_CLOTH:   (0.02, 0.84),
    MAT_ARMOR:   (0.68, 0.30),
    MAT_TRIM:    (0.76, 0.24),
    MAT_SKIN:    (0.00, 0.66),
    MAT_METAL:   (0.90, 0.20),
    MAT_ACCENT:  (0.04, 0.74),
    MAT_BANNER:  (0.04, 0.76),
    MAT_WOOD:    (0.03, 0.74),
    MAT_IVORY:   (0.03, 0.30),
    MAT_MOUNT:   (0.05, 0.56),
    MAT_HAIR:    (0.05, 0.58),
    MAT_LEATHER: (0.04, 0.66),
    MAT_STONE:   (0.00, 0.76),
    MAT_GEM:     (0.30, 0.14),
    MAT_SCLERA:  (0.00, 0.18),
    MAT_IRIS:    (0.00, 0.10),
    MAT_LIP:     (0.00, 0.48),
    MAT_HOOF:    (0.08, 0.42),
}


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


class MeshBuilder:
    """Accumulates triangles for a single rigid animation group."""
    def __init__(self, use_uv_material=False):
        self.pos = []
        self.nrm = []
        self.uv0 = []
        self.uv1 = []
        self.col = []
        self.idx = []
        self.use_uv_material = use_uv_material

    def _push_tri(self, p0, p1, p2, n0, n1, n2, mat_id, ao0=1.0, ao1=1.0, ao2=1.0, uv0=(0,0), uv1=(0,0), uv2=(0,0)):
        base = len(self.pos)
        pal_u = (mat_id * 4 + 2.0) / 128.0
        for p, n, ao, uv in ((p0, n0, ao0, uv0), (p1, n1, ao1, uv1), (p2, n2, ao2, uv2)):
            self.pos.append(p)
            self.nrm.append(v_norm(n))
            if self.use_uv_material:
                self.uv0.append(uv)
                self.col.append((1.0, 1.0, 1.0, 1.0))
            else:
                ao_c = max(0.58, min(1.0, ao))
                self.uv0.append((pal_u, 0.5))
                self.col.append((ao_c, ao_c, ao_c, 1.0))
        self.idx.extend((base, base+1, base+2))

    def _add_indexed(self, verts, faces, mat_id, smooth=True, ao_fn=None):
        """faces: list of (i0, i1, i2) CCW outward."""
        if smooth:
            vn = [[0.0, 0.0, 0.0] for _ in verts]
            for a, b, c in faces:
                fn = v_cross(v_sub(verts[b], verts[a]), v_sub(verts[c], verts[a]))
                for k in (a, b, c):
                    vn[k][0] += fn[0]; vn[k][1] += fn[1]; vn[k][2] += fn[2]
            norms = [v_norm(tuple(x)) for x in vn]
            for a, b, c in faces:
                ao0 = ao_fn(verts[a], norms[a]) if ao_fn else 1.0
                ao1 = ao_fn(verts[b], norms[b]) if ao_fn else 1.0
                ao2 = ao_fn(verts[c], norms[c]) if ao_fn else 1.0
                self._push_tri(verts[a], verts[b], verts[c], norms[a], norms[b], norms[c], mat_id, ao0, ao1, ao2)
        else:
            for a, b, c in faces:
                fn = v_norm(v_cross(v_sub(verts[b], verts[a]), v_sub(verts[c], verts[a])))
                ao0 = ao_fn(verts[a], fn) if ao_fn else 1.0
                ao1 = ao_fn(verts[b], fn) if ao_fn else 1.0
                ao2 = ao_fn(verts[c], fn) if ao_fn else 1.0
                self._push_tri(verts[a], verts[b], verts[c], fn, fn, fn, mat_id, ao0, ao1, ao2)

    def add_box(self, size, center=(0,0,0), rot=(0,0,0), mat_id=MAT_ARMOR, ao=1.0):
        hx, hy, hz = size[0]*0.5, size[1]*0.5, size[2]*0.5
        corners = [
            (-hx,-hy,-hz), ( hx,-hy,-hz), ( hx, hy,-hz), (-hx, hy,-hz),
            (-hx,-hy, hz), ( hx,-hy, hz), ( hx, hy, hz), (-hx, hy, hz),
        ]
        rx, ry, rz = rot
        verts = [v_add(rot_xyz(c, rx, ry, rz), center) for c in corners]
        quads = [
            (4,5,6,7), # +Z
            (1,0,3,2), # -Z
            (5,1,2,6), # +X
            (0,4,7,3), # -X
            (7,6,2,3), # +Y
            (0,1,5,4), # -Y
        ]
        faces = []
        for a, b, c, d in quads:
            faces.append((a, b, c))
            faces.append((a, c, d))
        self._add_indexed(verts, faces, mat_id, smooth=False, ao_fn=lambda p, n: ao * (0.86 if n[1] < -0.5 else 1.0))

    def add_loft(self, rings, mat_id, cap_start=True, cap_end=True, smooth=True, ao=1.0):
        """
        rings: list of rings, each ring is list of N 3D points in CCW order
               when looking from ring[i+1] back toward ring[i].
        """
        nr = len(rings)
        ns = len(rings[0])
        verts = [p for r in rings for p in r]
        faces = []
        for ri in range(nr - 1):
            b0 = ri * ns
            b1 = (ri + 1) * ns
            for si in range(ns):
                sn = (si + 1) % ns
                # Outward normal for ascending ring stacked along +dir
                faces.append((b0 + si, b0 + sn, b1 + sn))
                faces.append((b0 + si, b1 + sn, b1 + si))
        if cap_start:
            c = tuple(sum(p[k] for p in rings[0])/ns for k in range(3))
            ci = len(verts); verts.append(c)
            for si in range(ns):
                sn = (si + 1) % ns
                faces.append((ci, sn, si))
        if cap_end:
            c = tuple(sum(p[k] for p in rings[-1])/ns for k in range(3))
            ci = len(verts); verts.append(c)
            b = (nr - 1) * ns
            for si in range(ns):
                sn = (si + 1) % ns
                faces.append((ci, b + si, b + sn))
        # Ensure outward winding using signed volume check around centroid
        cent = tuple(sum(p[k] for p in verts)/len(verts) for k in range(3))
        vol = 0.0
        for a, b, c in faces:
            va = v_sub(verts[a], cent)
            vb = v_sub(verts[b], cent)
            vc = v_sub(verts[c], cent)
            vol += v_dot(va, v_cross(vb, vc))
        if vol < 0.0:
            faces = [(a, c, b) for (a, b, c) in faces]
        self._add_indexed(verts, faces, mat_id, smooth=smooth, ao_fn=lambda p, n: ao * (0.85 if n[1] < -0.45 else 1.0))

    def add_taper_tube(self, p0, p1, r0x, r0z, r1x, r1z, mat_id, segs=10, mid_scale=None, smooth=True, ao=1.0, cap_start=True, cap_end=True):
        """Tube between p0 and p1 with elliptical radii (rx, rz) perpendicular to axis."""
        axis = v_sub(p1, p0)
        ln = v_len(axis)
        if ln < 1e-6:
            return
        up = v_mul(axis, 1.0 / ln)
        ref = (0.0, 0.0, 1.0) if abs(up[2]) < 0.9 else (1.0, 0.0, 0.0)
        right = v_norm(v_cross(up, ref))
        fwd = v_norm(v_cross(right, up))
        # Align right near +X when vertical
        if abs(up[1]) > 0.85:
            right = (1.0, 0.0, 0.0)
            fwd = v_norm(v_cross(up, right))
            right = v_norm(v_cross(fwd, up))

        def make_ring(ctr, rx, rz):
            ring = []
            for i in range(segs):
                a = 2.0 * math.pi * i / segs
                ring.append(v_add(ctr, v_add(v_mul(right, math.cos(a)*rx), v_mul(fwd, math.sin(a)*rz))))
            return ring

        rings = [make_ring(p0, r0x, r0z)]
        if mid_scale is not None:
            mid = v_mul(v_add(p0, p1), 0.5)
            rings.append(make_ring(mid, 0.5*(r0x+r1x)*mid_scale, 0.5*(r0z+r1z)*mid_scale))
        rings.append(make_ring(p1, r1x, r1z))
        self.add_loft(rings, mat_id, cap_start=cap_start, cap_end=cap_end, smooth=smooth, ao=ao)

    def add_sphere(self, center, radii, mat_id, segs=10, rings=6, rot=(0,0,0), smooth=True, ao=1.0):
        rx, ry, rz = radii
        verts = []
        r_ang = rot
        for ri in range(1, rings):
            phi = math.pi * ri / rings
            sy = math.cos(phi)
            sr = math.sin(phi)
            for si in range(segs):
                th = 2.0 * math.pi * si / segs
                p = (math.cos(th)*sr*rx, sy*ry, math.sin(th)*sr*rz)
                verts.append(v_add(rot_xyz(p, *r_ang), center))
        top_i = len(verts); verts.append(v_add(rot_xyz((0.0, ry, 0.0), *r_ang), center))
        bot_i = len(verts); verts.append(v_add(rot_xyz((0.0, -ry, 0.0), *r_ang), center))
        faces = []
        for si in range(segs):
            sn = (si + 1) % segs
            faces.append((top_i, sn, si))
        for ri in range(rings - 2):
            b0 = ri * segs
            b1 = (ri + 1) * segs
            for si in range(segs):
                sn = (si + 1) % segs
                faces.append((b0+si, b0+sn, b1+sn))
                faces.append((b0+si, b1+sn, b1+si))
        lb = (rings - 2) * segs
        for si in range(segs):
            sn = (si + 1) % segs
            faces.append((bot_i, lb+si, lb+sn))
        # Ensure outward winding
        vol = 0.0
        for a, b, c in faces:
            va = v_sub(verts[a], center); vb = v_sub(verts[b], center); vc = v_sub(verts[c], center)
            vol += v_dot(va, v_cross(vb, vc))
        if vol < 0.0:
            faces = [(a, c, b) for (a, b, c) in faces]
        self._add_indexed(verts, faces, mat_id, smooth=smooth, ao_fn=lambda p, n: ao * (0.85 if n[1] < -0.45 else 1.0))

    def add_curved_tube(self, path_pts, radii_xz, mat_id, segs=8, cap_start=True, cap_end=True, ao=1.0):
        """Follows a 3D polyline with varying (rx, rz) cross-sections."""
        rings = []
        np = len(path_pts)
        for i, pt in enumerate(path_pts):
            if i == 0:
                t = v_norm(v_sub(path_pts[1], pt))
            elif i == np - 1:
                t = v_norm(v_sub(pt, path_pts[i-1]))
            else:
                t = v_norm(v_sub(path_pts[i+1], path_pts[i-1]))
            ref = (1.0, 0.0, 0.0) if abs(t[0]) < 0.85 else (0.0, 1.0, 0.0)
            b1 = v_norm(v_cross(t, ref))
            b2 = v_norm(v_cross(t, b1))
            rx, rz = radii_xz[i]
            ring = []
            for si in range(segs):
                a = 2.0 * math.pi * si / segs
                ring.append(v_add(pt, v_add(v_mul(b1, math.cos(a)*rx), v_mul(b2, math.sin(a)*rz))))
            rings.append(ring)
        self.add_loft(rings, mat_id, cap_start=cap_start, cap_end=cap_end, smooth=True, ao=ao)

    def add_sword_blade(self, p_base, p_tip, width, thickness, mat_id=MAT_METAL):
        """Crisp 4-facet diamond cross-section sword blade clearly visible from every angle."""
        axis = v_sub(p_tip, p_base)
        ln = v_len(axis)
        if ln < 1e-5:
            return
        fwd = v_mul(axis, 1.0 / ln)
        # Blade width lies in the YZ vertical plane so side & 3/4 angles read bold; thickness along X
        right = (1.0, 0.0, 0.0)
        edge = v_norm(v_cross(fwd, right))
        right = v_norm(v_cross(edge, fwd))
        p_mid = v_add(p_base, v_mul(axis, 0.72))
        hw0, ht0 = width * 0.5, thickness * 0.5
        hw1, ht1 = width * 0.44, thickness * 0.42
        r0 = [
            v_add(p_base, v_mul(edge, hw0)),
            v_add(p_base, v_mul(right, ht0)),
            v_add(p_base, v_mul(edge, -hw0)),
            v_add(p_base, v_mul(right, -ht0)),
        ]
        r1 = [
            v_add(p_mid, v_mul(edge, hw1)),
            v_add(p_mid, v_mul(right, ht1)),
            v_add(p_mid, v_mul(edge, -hw1)),
            v_add(p_mid, v_mul(right, -ht1)),
        ]
        r2 = [
            v_add(p_tip, v_mul(edge, 0.004)),
            v_add(p_tip, v_mul(right, 0.004)),
            v_add(p_tip, v_mul(edge, -0.004)),
            v_add(p_tip, v_mul(right, -0.004)),
        ]
        self.add_loft([r0, r1, r2], mat_id, cap_start=True, cap_end=True, smooth=False)

    def add_uv_quad_banner(self, x, y_top, z, width, height, mat_id=MAT_BANNER):
        """Double-sided waving tapered banner cloth hanging in the YZ plane behind chariot."""
        segs_y = 6
        for i in range(segs_y):
            v0 = i / segs_y
            v1 = (i + 1) / segs_y
            y0 = y_top - v0 * height
            y1 = y_top - v1 * height
            w0 = width * (1.0 - 0.16 * v0)
            w1 = width * (1.0 - 0.16 * v1)
            ox0 = math.sin(v0 * math.pi * 1.6) * 0.045
            ox1 = math.sin(v1 * math.pi * 1.6) * 0.045
            y1_end = y1 + (0.09 if i == segs_y - 1 else 0.0)
            # +X side: (p1-p0)=(0,0,-w), (p2-p0)=(0,-h,-w) => cross=(-wh,0,0), so wind p0->p2->p1 for +X normal
            p0 = (x + ox0 + 0.004, y0, z)
            p1 = (x + ox0 + 0.004, y0, z - w0)
            p2 = (x + ox1 + 0.004, y1_end, z - w1)
            p3 = (x + ox1 + 0.004, y1_end, z)
            self._push_tri(p0, p2, p1, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (1,v0))
            self._push_tri(p0, p3, p2, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (0,v1), (1,v1))
            # -X side: wind p0->p1->p2 for -X normal
            q0 = (x + ox0 - 0.004, y0, z)
            q1 = (x + ox0 - 0.004, y0, z - w0)
            q2 = (x + ox1 - 0.004, y1_end, z - w1)
            q3 = (x + ox1 - 0.004, y1_end, z)
            self._push_tri(q0, q1, q2, (-1,0,0), (-1,0,0), (-1,0,0), mat_id, 1,1,1, (0,v0), (1,v0), (1,v1))
            self._push_tri(q0, q2, q3, (-1,0,0), (-1,0,0), (-1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (0,v1))

    def is_empty(self):
        return len(self.idx) == 0


class NodeDef:
    def __init__(self, name, pos=(0,0,0), rot=(0,0,0), mesh=None, children=None):
        self.name = name
        self.pos = pos
        self.rot = rot
        self.mesh = mesh
        self.children = children or []


# =============================================================================
# Reusable Anatomical Builders
# =============================================================================

def add_human_head(head_mb, head_style="soldier", y_offset=0.0):
    """Builds sculpted warrior head, neck, clean jaw, nose, ears, eyes, brows, and royal headgear."""
    # Strong neck tapering naturally into shoulders
    head_mb.add_taper_tube((0, y_offset - 0.06, -0.005), (0, y_offset + 0.095, 0.006), 0.072, 0.066, 0.056, 0.054, MAT_SKIN, segs=12)
    # Sculpted cranium + face oval
    head_mb.add_sphere((0, y_offset + 0.165, 0.008), (0.098, 0.118, 0.104), MAT_SKIN, segs=14, rings=8)
    # Smooth blended jaw/chin (no dark step crease under cheeks)
    head_mb.add_sphere((0, y_offset + 0.108, 0.022), (0.078, 0.060, 0.076), MAT_SKIN, segs=12, rings=6)
    # Refined straight nose
    head_mb.add_taper_tube((0, y_offset + 0.174, 0.096), (0, y_offset + 0.134, 0.116), 0.012, 0.010, 0.016, 0.013, MAT_SKIN, segs=6)
    # Ears
    for s in (-1, 1):
        head_mb.add_sphere((s * 0.095, y_offset + 0.160, -0.004), (0.018, 0.032, 0.020), MAT_SKIN, segs=6, rings=4)

    # Clear recessed eyes + expressive brows + lips
    for s in (-1, 1):
        head_mb.add_sphere((s * 0.035, y_offset + 0.172, 0.094), (0.018, 0.010, 0.009), MAT_SCLERA, segs=8, rings=4)
        head_mb.add_sphere((s * 0.035, y_offset + 0.172, 0.101), (0.010, 0.008, 0.005), MAT_IRIS, segs=6, rings=4)
        brow_rz = s * (-0.12 if head_style != "queen" else 0.10)
        head_mb.add_box((0.034, 0.009, 0.011), (s * 0.036, y_offset + 0.192, 0.097), (0, 0, brow_rz), MAT_HAIR)
    head_mb.add_sphere((0, y_offset + 0.110, 0.092), (0.021, 0.007, 0.010), MAT_LIP if head_style == "queen" else MAT_SKIN, segs=6, rings=4)

    # Hair / beard
    if head_style == "king":
        head_mb.add_sphere((0, y_offset + 0.082, 0.036), (0.078, 0.062, 0.068), MAT_HAIR, segs=12, rings=6)
        head_mb.add_box((0.074, 0.017, 0.018), (0, y_offset + 0.122, 0.096), (0, 0, 0), MAT_HAIR)
        head_mb.add_sphere((0, y_offset + 0.158, -0.044), (0.100, 0.102, 0.076), MAT_HAIR, segs=12, rings=6)
    elif head_style == "queen":
        head_mb.add_sphere((0, y_offset + 0.214, -0.010), (0.108, 0.084, 0.108), MAT_HAIR, segs=12, rings=6)
        # Flowing layered back hair draping naturally over upper shoulders
        hair_pts = [(0, y_offset + 0.195, -0.056), (0, y_offset + 0.08, -0.086), (0, y_offset - 0.06, -0.104)]
        hair_rad = [(0.100, 0.052), (0.112, 0.048), (0.124, 0.036)]
        head_mb.add_curved_tube(hair_pts, hair_rad, MAT_HAIR, segs=10)
    else:
        head_mb.add_box((0.060, 0.014, 0.015), (0, y_offset + 0.122, 0.096), (0, 0, 0), MAT_HAIR)
        head_mb.add_sphere((0, y_offset + 0.158, -0.042), (0.094, 0.080, 0.066), MAT_HAIR, segs=10, rings=5)

    # Headgear (sleek open helmets & dignified royal turban)
    if head_style in ("soldier", "knight", "charioteer"):
        head_mb.add_sphere((0, y_offset + 0.220, -0.006), (0.108, 0.078, 0.112), MAT_ARMOR, segs=14, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.208, 0.0), (0, y_offset + 0.232, 0.0), 0.112, 0.117, 0.107, 0.112, MAT_TRIM, segs=14)
        # Curved flared neck guard
        head_mb.add_sphere((0, y_offset + 0.148, -0.095), (0.095, 0.055, 0.032), MAT_ARMOR, segs=10, rings=5)
        if head_style == "knight":
            crest_pts = [(0, y_offset + 0.286, 0.048), (0, y_offset + 0.352, -0.025), (0, y_offset + 0.312, -0.118), (0, y_offset + 0.214, -0.146)]
            head_mb.add_curved_tube(crest_pts, [(0.024, 0.036), (0.030, 0.048), (0.026, 0.040), (0.014, 0.022)], MAT_ACCENT, segs=8)
        elif head_style == "charioteer":
            crest_pts = [(0, y_offset + 0.284, 0.054), (0, y_offset + 0.336, -0.012), (0, y_offset + 0.292, -0.102)]
            head_mb.add_curved_tube(crest_pts, [(0.020, 0.030), (0.024, 0.036), (0.015, 0.022)], MAT_TRIM, segs=8)
        else:
            head_mb.add_taper_tube((0, y_offset + 0.282, -0.005), (0, y_offset + 0.338, -0.012), 0.026, 0.026, 0.006, 0.006, MAT_TRIM, segs=8)
    elif head_style == "mahout":
        # Dignified layered royal silk turban with gold wrap & jewel brooch (clear above brow!)
        head_mb.add_sphere((0, y_offset + 0.236, -0.006), (0.128, 0.076, 0.124), MAT_CLOTH, segs=14, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.214, 0.004), (0, y_offset + 0.256, -0.006), 0.126, 0.122, 0.114, 0.110, MAT_TRIM, segs=14)
        head_mb.add_sphere((0, y_offset + 0.244, 0.118), (0.024, 0.030, 0.016), MAT_TRIM, segs=8, rings=4)
        head_mb.add_sphere((0, y_offset + 0.244, 0.130), (0.015, 0.020, 0.010), MAT_GEM, segs=6, rings=4)
        head_mb.add_curved_tube([(0, y_offset + 0.266, 0.102), (0, y_offset + 0.336, 0.068), (0, y_offset + 0.352, 0.026)],
                                [(0.018, 0.014), (0.014, 0.010), (0.007, 0.005)], MAT_ACCENT, segs=6)


def make_crown_node(style="king", y_offset=0.22):
    mb = MeshBuilder()
    if style == "king":
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.082, 0), 0.108, 0.108, 0.120, 0.120, MAT_TRIM, segs=14)
        mb.add_sphere((0, y_offset + 0.078, 0), (0.098, 0.070, 0.098), MAT_ACCENT, segs=12, rings=5)
        for i in range(6):
            a = 2.0 * math.pi * i / 6.0
            h = 0.170 if i % 2 == 0 else 0.118
            bx, bz = math.cos(a) * 0.108, math.sin(a) * 0.108
            mb.add_taper_tube((bx, y_offset + 0.064, bz), (bx * 1.12, y_offset + 0.064 + h, bz * 1.12), 0.024, 0.020, 0.007, 0.007, MAT_TRIM, segs=6)
        mb.add_sphere((0, y_offset + 0.166, 0), (0.028, 0.038, 0.028), MAT_GEM, segs=8, rings=4)
        mb.add_sphere((0, y_offset + 0.050, 0.116), (0.020, 0.024, 0.014), MAT_GEM, segs=6, rings=4)
    else:
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.056, 0), 0.104, 0.104, 0.112, 0.112, MAT_TRIM, segs=14)
        for i in range(5):
            a = -1.0 + 2.0 * (i / 4.0)
            h = 0.136 if i == 2 else (0.096 if i in (1, 3) else 0.066)
            bx, bz = math.sin(a) * 0.104, math.cos(a) * 0.104
            mb.add_taper_tube((bx, y_offset + 0.048, bz), (bx * 1.10, y_offset + 0.048 + h, bz * 1.10), 0.020, 0.016, 0.006, 0.006, MAT_TRIM, segs=6)
        mb.add_sphere((0, y_offset + 0.086, 0.114), (0.019, 0.025, 0.013), MAT_GEM, segs=6, rings=4)
    return NodeDef("CrownNode", (0, 0, 0), mesh=mb)


def build_human_leg(side, hip_y=0.90, armored=True):
    """Builds wide grounded warrior leg (muscular thigh, knee cop, flared greave, sculpted boot with heel & rounded toe)."""
    mb = MeshBuilder()
    knee_y = -hip_y * 0.48
    calf_y = -hip_y * 0.65
    ankle_y = -hip_y + 0.11
    boot_y = -hip_y
    out_x = side * 0.018
    # Muscular thigh angled gently outward for strong athletic stance
    mb.add_taper_tube((0, 0.03, 0), (out_x, knee_y, 0.020), 0.106, 0.108, 0.074, 0.078, MAT_CLOTH, segs=12)
    # Sculpted rounded knee cop + brass rim
    mb.add_sphere((out_x, knee_y, 0.048), (0.058, 0.056, 0.044), MAT_ARMOR if armored else MAT_LEATHER, segs=8, rings=5)
    # Calf muscle swelling -> tapered ankle
    mb.add_taper_tube((out_x, knee_y, 0.008), (out_x * 1.2, calf_y, -0.016), 0.072, 0.074, 0.075, 0.082, MAT_ARMOR if armored else MAT_LEATHER, segs=12)
    mb.add_taper_tube((out_x * 1.2, calf_y, -0.016), (out_x * 1.3, ankle_y, -0.010), 0.075, 0.080, 0.055, 0.058, MAT_ARMOR if armored else MAT_LEATHER, segs=12)
    # Sculpted cuffed armored boot (sole + rounded toe + slight outward turn)
    fx = out_x * 1.3
    mb.add_taper_tube((fx, boot_y + 0.056, -0.038), (fx + side * 0.012, boot_y + 0.042, 0.145), 0.058, 0.052, 0.050, 0.038, MAT_LEATHER, segs=10)
    mb.add_sphere((fx + side * 0.012, boot_y + 0.038, 0.148), (0.050, 0.038, 0.044), MAT_LEATHER, segs=8, rings=5)
    mb.add_taper_tube((fx, ankle_y + 0.01, -0.008), (fx, boot_y + 0.068, 0.01), 0.060, 0.064, 0.058, 0.060, MAT_TRIM if armored else MAT_LEATHER, segs=10)
    name = "LeftLeg" if side > 0 else "RightLeg"
    return NodeDef(name, (side * 0.138, hip_y, 0.0), mesh=mb)


def build_human_arm(side, shoulder_y=1.35, shoulder_x=0.255, with_weapon=None, with_shield=None, weapon_scale=1.0):
    """Builds layered curved pauldron, heroic angled arm, and weapons held clearly outside the torso."""
    mb = MeshBuilder()
    # Layered curved pauldron (2 overlapping flared plates hugging deltoid seamlessly)
    mb.add_sphere((side * 0.020, 0.014, 0.0), (0.086, 0.064, 0.090), MAT_ARMOR, segs=12, rings=6, rot=(0, 0, -side * 0.25))
    mb.add_taper_tube((side * 0.016, 0.004, 0.0), (side * 0.062, -0.066, 0.0), 0.080, 0.086, 0.086, 0.094, MAT_TRIM, segs=12)
    # Muscular upper arm angled slightly outward for proud silhouette
    elbow = (side * 0.072, -0.25, 0.016)
    mb.add_taper_tube((side * 0.01, -0.02, 0), elbow, 0.065, 0.065, 0.054, 0.054, MAT_CLOTH, segs=10)
    mb.add_sphere(elbow, (0.050, 0.050, 0.052), MAT_ARMOR, segs=8, rings=5)
    # Forearm bent cleanly forward gripping weapon/shield clear of hips
    hand = (side * 0.064, -0.43, 0.19)
    mb.add_taper_tube(elbow, hand, 0.053, 0.053, 0.044, 0.044, MAT_ARMOR, segs=10)
    mb.add_sphere(hand, (0.045, 0.045, 0.048), MAT_LEATHER, segs=8, rings=5)

    children = []
    if with_weapon:
        wmb = MeshBuilder()
        sc = weapon_scale
        if with_weapon == "lance":
            # Balanced heroic cavalry war-lance / spear angled boldly forward-up outside right shoulder!
            p_rear = (side * 0.01, -0.52 * sc, -0.24 * sc)
            p_guard = (side * 0.03, 0.14 * sc, 0.08 * sc)
            p_collar = (side * 0.06, 1.06 * sc, 0.50 * sc)
            p_tip = (side * 0.08, 1.40 * sc, 0.66 * sc)
            wmb.add_taper_tube(p_rear, (0, 0, 0), 0.026 * sc, 0.026 * sc, 0.022 * sc, 0.022 * sc, MAT_WOOD, segs=8)
            wmb.add_sphere(p_rear, (0.035 * sc, 0.035 * sc, 0.035 * sc), MAT_TRIM, segs=8, rings=5)
            wmb.add_taper_tube((0, 0, 0), p_collar, 0.022 * sc, 0.022 * sc, 0.018 * sc, 0.018 * sc, MAT_WOOD, segs=8)
            wmb.add_taper_tube((side * 0.008, 0.04 * sc, 0.02 * sc), p_guard, 0.076 * sc, 0.076 * sc, 0.024 * sc, 0.024 * sc, MAT_TRIM, segs=12)
            wmb.add_taper_tube((side * 0.056, 0.98 * sc, 0.46 * sc), p_collar, 0.029 * sc, 0.029 * sc, 0.025 * sc, 0.025 * sc, MAT_TRIM, segs=8)
            wmb.add_sword_blade(p_collar, p_tip, 0.095 * sc, 0.032 * sc, MAT_METAL)
            # Flowing crimson cavalry pennant streaming behind blade
            wmb.add_box((0.012, 0.18 * sc, 0.28 * sc), (side * 0.055, 0.94 * sc, 0.30 * sc), (-0.42, 0, 0), MAT_ACCENT)
            wmb.add_taper_tube((side * 0.055, 0.90 * sc, 0.18 * sc), (side * 0.055, 0.80 * sc, 0.00), 0.008, 0.044 * sc, 0.004, 0.008, MAT_ACCENT, segs=6)
        elif with_weapon == "spear":
            # Forward-angled warrior spear held clear outside right shoulder
            p_bot = (side * 0.02, -0.50 * sc, -0.13 * sc)
            p_col = (side * 0.07, 0.68 * sc, 0.22 * sc)
            p_tip = (side * 0.09, 0.99 * sc, 0.31 * sc)
            wmb.add_taper_tube(p_bot, p_col, 0.021, 0.021, 0.019, 0.019, MAT_WOOD, segs=8)
            wmb.add_taper_tube((side * 0.064, 0.62 * sc, 0.20 * sc), p_col, 0.030, 0.030, 0.025, 0.025, MAT_TRIM, segs=8)
            wmb.add_sword_blade(p_col, p_tip, 0.084 * sc, 0.026 * sc, MAT_METAL)
            wmb.add_box((0.010, 0.14 * sc, 0.11 * sc), (side * 0.062, 0.56 * sc, 0.12 * sc), (-0.28, 0, 0), MAT_ACCENT)
        elif with_weapon in ("sword", "broadsword", "scimitar"):
            wlen = (0.98 if with_weapon == "broadsword" else 0.88) * sc
            bw = (0.092 if with_weapon == "broadsword" else 0.072) * sc
            bt = (0.028 if with_weapon == "broadsword" else 0.022) * sc
            wmb.add_taper_tube((-side * 0.02, -0.14, -0.03), (side * 0.02, 0.08, 0.02), 0.024, 0.024, 0.026, 0.026, MAT_LEATHER, segs=8)
            wmb.add_sphere((-side * 0.025, -0.155, -0.034), (0.036, 0.032, 0.036), MAT_TRIM, segs=8, rings=5)
            wmb.add_box((0.22 if with_weapon == "broadsword" else 0.18, 0.036, 0.048), (side * 0.02, 0.09, 0.026), (-0.30, 0, -side * 0.22), MAT_TRIM)
            p_base = (side * 0.022, 0.10, 0.03)
            # Angle sword boldly outward & forward so it NEVER slices across the torso or face!
            p_tip = (side * 0.22, 0.10 + wlen * 0.80, 0.03 + wlen * 0.55)
            wmb.add_sword_blade(p_base, p_tip, bw, bt, MAT_METAL)
        children.append(NodeDef("WeaponNode", hand, mesh=wmb))

    if with_shield:
        smb = MeshBuilder()
        # Natural forward angle (~25°) tucked cleanly onto forearm with embossed rim & gem
        sh_ry = -side * 0.44
        if with_shield == "round":
            smb.add_taper_tube((0.02, 0, 0), (0.068, 0, 0), 0.23, 0.23, 0.21, 0.21, MAT_ARMOR, segs=14, smooth=False)
            smb.add_taper_tube((0.064, 0, 0), (0.084, 0, 0), 0.236, 0.236, 0.220, 0.220, MAT_TRIM, segs=14, smooth=False)
            smb.add_sphere((0.088, 0, 0), (0.044, 0.068, 0.068), MAT_TRIM, segs=8, rings=5)
            smb.add_sphere((0.114, 0, 0), (0.022, 0.030, 0.030), MAT_GEM, segs=6, rings=4)
        else:
            smb.add_box((0.046, 0.36, 0.34), (0.048, -0.01, 0.01), (0, 0, 0), MAT_ARMOR)
            # Solid wedge bottom tip (flat-shaded so outward normals never invert past 90°)
            smb.add_taper_tube((0.048, -0.18, 0.01), (0.048, -0.37, 0.01), 0.024, 0.165, 0.018, 0.024, MAT_TRIM, segs=4, smooth=False)
            smb.add_box((0.056, 0.38, 0.042), (0.054, -0.01, 0.175), (0, 0, 0), MAT_TRIM)
            smb.add_box((0.056, 0.38, 0.042), (0.054, -0.01, -0.155), (0, 0, 0), MAT_TRIM)
            smb.add_sphere((0.082, 0.0, 0.01), (0.026, 0.050, 0.050), MAT_GEM, segs=6, rings=4)
        smb.pos = [rot_xyz(p, 0.0, sh_ry, 0.0) for p in smb.pos]
        smb.nrm = [rot_xyz(n, 0.0, sh_ry, 0.0) for n in smb.nrm]
        children.append(NodeDef("ShieldPivot", (side * 0.088, -0.36, 0.14), mesh=smb))

    name = "LeftArm" if side > 0 else "RightArm"
    return NodeDef(name, (side * shoulder_x, shoulder_y, 0.0), mesh=mb, children=children)


def add_human_torso(mb, y_pelvis=0.90, style="soldier", scale_w=1.0):
    """Sculpted athletic torso: hips, jeweled belt, smooth flared royal skirt/tassets, V-taper cuirass, anchored curved cape."""
    sw = scale_w
    # Pelvis / hips
    mb.add_taper_tube((0, y_pelvis - 0.04, 0), (0, y_pelvis + 0.12, 0), 0.192 * sw, 0.138 * sw, 0.156 * sw, 0.118 * sw, MAT_CLOTH, segs=14)
    # Waist belt & ornate buckle
    mb.add_taper_tube((0, y_pelvis + 0.09, 0), (0, y_pelvis + 0.158, 0), 0.166 * sw, 0.130 * sw, 0.166 * sw, 0.130 * sw, MAT_LEATHER, segs=14)
    mb.add_box((0.084 * sw, 0.064, 0.042), (0, y_pelvis + 0.124, 0.136 * sw), (0, 0, 0), MAT_TRIM)

    if style == "queen":
        # Continuous smooth flared royal war-skirt ending gracefully above knees (NO side wing flaps!)
        mb.add_taper_tube((0, y_pelvis + 0.09, 0), (0, y_pelvis - 0.23, 0), 0.172 * sw, 0.134 * sw, 0.268 * sw, 0.196 * sw, MAT_CLOTH, segs=14)
        mb.add_taper_tube((0, y_pelvis - 0.20, 0), (0, y_pelvis - 0.25, 0), 0.260 * sw, 0.190 * sw, 0.278 * sw, 0.204 * sw, MAT_TRIM, segs=14)
        mb.add_box((0.105 * sw, 0.30, 0.032), (0, y_pelvis - 0.06, 0.175 * sw), (-0.16, 0, 0), MAT_ACCENT)
    elif style == "king":
        # Dignified flared armored battle coat with crimson front stole
        mb.add_taper_tube((0, y_pelvis + 0.09, 0), (0, y_pelvis - 0.20, 0), 0.178 * sw, 0.140 * sw, 0.252 * sw, 0.184 * sw, MAT_ARMOR, segs=14)
        mb.add_taper_tube((0, y_pelvis - 0.18, 0), (0, y_pelvis - 0.22, 0), 0.246 * sw, 0.180 * sw, 0.260 * sw, 0.190 * sw, MAT_TRIM, segs=14)
        mb.add_box((0.115 * sw, 0.29, 0.036), (0, y_pelvis - 0.05, 0.172 * sw), (-0.15, 0, 0), MAT_ACCENT)
    else:
        # Layered fitted hip/thigh tassets hugging hips cleanly
        for s in (-1, 1):
            mb.add_box((0.044, 0.21, 0.18), (s * 0.19 * sw, y_pelvis - 0.03, 0.0), (0, 0, -s * 0.09), MAT_ARMOR)
        mb.add_box((0.125 * sw, 0.19, 0.032), (0, y_pelvis - 0.02, 0.132 * sw), (-0.10, 0, 0), MAT_ACCENT)
        mb.add_box((0.125 * sw, 0.19, 0.032), (0, y_pelvis - 0.02, -0.132 * sw), (0.10, 0, 0), MAT_CLOTH)

    # Athletic V-taper cuirass chest
    waist_w = (0.144 if style == "queen" else 0.160) * sw
    chest_w = (0.212 if style == "queen" else 0.246) * sw
    chest_h = 0.49 if style in ("king", "queen") else 0.46
    mb.add_taper_tube((0, y_pelvis + 0.14, 0), (0, y_pelvis + chest_h, 0.01), waist_w, 0.120 * sw, chest_w, 0.150 * sw, MAT_ARMOR, segs=14)
    # Shoulder trapezius / upper chest yoke connecting neck and arms seamlessly
    mb.add_sphere((0, y_pelvis + chest_h - 0.03, 0.0), (chest_w * 1.04, 0.088, 0.156 * sw), MAT_ARMOR, segs=14, rings=6)
    # Trim collar / gorget
    mb.add_taper_tube((0, y_pelvis + chest_h - 0.01, 0.01), (0, y_pelvis + chest_h + 0.050, 0.01), 0.150 * sw, 0.122 * sw, 0.106 * sw, 0.096 * sw, MAT_TRIM, segs=12)

    if style in ("king", "queen"):
        mb.add_sphere((0, y_pelvis + 0.34, 0.152 * sw), (0.036, 0.044, 0.024), MAT_GEM, segs=8, rings=4)
        # Shoulder clasps anchoring the draped royal mantle seamlessly into upper back
        for s in (-1, 1):
            mb.add_sphere((s * 0.19 * sw, y_pelvis + chest_h - 0.02, -0.06 * sw), (0.034, 0.030, 0.034), MAT_TRIM, segs=8, rings=4)
        cape_y = [y_pelvis + chest_h - 0.02, y_pelvis + 0.30, y_pelvis + 0.08, y_pelvis - 0.16, y_pelvis - (0.40 if style == "king" else 0.30)]
        cape_z = [-0.08 * sw, -0.155 * sw, -0.195 * sw, -0.235 * sw, -0.265 * sw]
        cape_hw = [0.21 * sw, 0.25 * sw, 0.29 * sw, 0.33 * sw, 0.37 * sw]
        rings = []
        for cy, cz, hw in zip(cape_y, cape_z, cape_hw):
            rings.append([
                (-hw, cy, cz + 0.055),
                (-hw * 0.55, cy, cz - 0.018),
                (0.0, cy, cz - 0.038),
                (hw * 0.55, cy, cz - 0.018),
                (hw, cy, cz + 0.055),
                (hw * 0.55, cy, cz + 0.022),
                (0.0, cy, cz + 0.012),
                (-hw * 0.55, cy, cz + 0.022),
            ])
        mb.add_loft(rings, MAT_ACCENT, smooth=False)
    elif style == "soldier":
        mb.add_box((0.084, 0.084, 0.032), (0, y_pelvis + 0.33, 0.146 * sw), (0, 0, 0), MAT_TRIM)


# =============================================================================
# 1. PAWN — Compact armored spearman (~1.58m body / ~1.74m spear tip)
# =============================================================================
def build_pawn():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.78, style="soldier", scale_w=0.92)
    head_mb = MeshBuilder()
    add_human_head(head_mb, head_style="soldier", y_offset=0.0)
    head = NodeDef("HeadPivot", (0, 1.24, 0.0), mesh=head_mb)
    l_leg = build_human_leg( 1, hip_y=0.78, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.78, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.18, shoulder_x=0.238, with_shield="round")
    r_arm = build_human_arm(-1, shoulder_y=1.18, shoulder_x=0.238, with_weapon="spear", weapon_scale=0.86)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 2. QUEEN — Tall regal armored warrior queen (~1.98m crown, clearly taller than Pawns!)
# =============================================================================
def build_queen():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.98, style="queen", scale_w=0.98)
    head_mb = MeshBuilder()
    add_human_head(head_mb, head_style="queen", y_offset=0.0)
    crown = make_crown_node("queen", y_offset=0.22)
    head = NodeDef("HeadPivot", (0, 1.50, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=0.98, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.98, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.43, shoulder_x=0.245, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.43, shoulder_x=0.245, with_weapon="sword", weapon_scale=1.06)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 3. KING — Tallest majestic armored warrior king (~2.22m crown, broad heroic broadsword)
# =============================================================================
def build_king():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=1.08, style="king", scale_w=1.10)
    head_mb = MeshBuilder()
    add_human_head(head_mb, head_style="king", y_offset=0.0)
    crown = make_crown_node("king", y_offset=0.23)
    head = NodeDef("HeadPivot", (0, 1.62, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=1.08, armored=True)
    r_leg = build_human_leg(-1, hip_y=1.08, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.55, shoulder_x=0.285, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.55, shoulder_x=0.285, with_weapon="broadsword", weapon_scale=1.12)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 4. KNIGHT — Muscular Warhorse + Armored Lancer with Balanced Cavalry Spear!
# =============================================================================
def build_knight():
    mount_y = 0.96
    h_mb = MeshBuilder()

    def oval_ring(z, yc, rx, ry, segs=14):
        return [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]

    # Smooth muscular equine barrel: rounded rump -> tucked flank -> full ribcage -> deep muscular chest
    torso_rings = [
        oval_ring(-0.68, 0.14, 0.09, 0.10),
        oval_ring(-0.56, 0.15, 0.23, 0.23),
        oval_ring(-0.36, 0.13, 0.275, 0.260),
        oval_ring(-0.10, 0.09, 0.260, 0.245),
        oval_ring( 0.18, 0.10, 0.275, 0.280),
        oval_ring( 0.42, 0.16, 0.265, 0.290),
        oval_ring( 0.59, 0.17, 0.200, 0.220),
        oval_ring( 0.69, 0.15, 0.095, 0.105),
    ]
    h_mb.add_loft(torso_rings, MAT_MOUNT, smooth=True)
    # Shoulder muscle mounds, withers, & hindquarter rump mounds
    for s in (-1, 1):
        h_mb.add_sphere((s * 0.16, 0.13, 0.41), (0.155, 0.22, 0.21), MAT_MOUNT, segs=10, rings=6)
        h_mb.add_sphere((s * 0.155, 0.16, -0.44), (0.170, 0.23, 0.23), MAT_MOUNT, segs=10, rings=6)
    h_mb.add_sphere((0, 0.34, 0.36), (0.14, 0.10, 0.20), MAT_MOUNT, segs=10, rings=6)

    # Thick sweeping arched muscular neck blending cleanly from deep brisket up to poll
    neck_pts = [(0, 0.21, 0.32), (0, 0.36, 0.45), (0, 0.52, 0.54), (0, 0.66, 0.61), (0, 0.74, 0.65)]
    neck_rad = [(0.215, 0.260), (0.184, 0.222), (0.148, 0.178), (0.118, 0.142), (0.098, 0.116)]
    h_mb.add_curved_tube(neck_pts, neck_rad, MAT_MOUNT, segs=12)

    # Layered flowing mane crest
    mane_pts = [(0, 0.32, 0.23), (0, 0.49, 0.34), (0, 0.66, 0.45), (0, 0.78, 0.54), (0, 0.81, 0.62)]
    mane_rad = [(0.036, 0.068), (0.044, 0.088), (0.042, 0.082), (0.034, 0.066), (0.020, 0.038)]
    h_mb.add_curved_tube(mane_pts, mane_rad, MAT_HAIR, segs=8)

    # Lush sweeping tail flowing gracefully from rear dock
    tail_pts = [(0, 0.23, -0.59), (0, 0.12, -0.76), (0, -0.18, -0.87), (0, -0.52, -0.86), (0, -0.75, -0.77)]
    tail_rad = [(0.058, 0.058), (0.085, 0.074), (0.098, 0.078), (0.074, 0.058), (0.030, 0.024)]
    h_mb.add_curved_tube(tail_pts, tail_rad, MAT_HAIR, segs=8)

    # Draped side saddlecloth panels with gold border
    for s in (-1, 1):
        h_mb.add_box((0.036, 0.34, 0.50), (s * 0.282, 0.17, -0.02), (0, 0, s * 0.10), MAT_ACCENT)
        h_mb.add_box((0.042, 0.045, 0.52), (s * 0.300, 0.02, -0.02), (0, 0, s * 0.10), MAT_TRIM)
    # Contoured war saddle + pommel + cantle
    h_mb.add_box((0.36, 0.07, 0.42), (0, 0.35, -0.02), (0, 0, 0), MAT_LEATHER)
    h_mb.add_box((0.32, 0.11, 0.07), (0, 0.42,  0.17), (-0.20, 0, 0), MAT_LEATHER)
    h_mb.add_box((0.34, 0.13, 0.07), (0, 0.43, -0.21), ( 0.20, 0, 0), MAT_TRIM)
    # Stirrup straps + brass irons
    for s in (-1, 1):
        h_mb.add_taper_tube((s * 0.27, 0.28, 0.03), (s * 0.31, -0.10, 0.09), 0.015, 0.015, 0.015, 0.015, MAT_LEATHER, segs=6)
        h_mb.add_box((0.08, 0.025, 0.09), (s * 0.31, -0.11, 0.09), (0, 0, 0), MAT_TRIM)
    # Breast strap + ornate chest medallion
    h_mb.add_taper_tube((-0.23, 0.18, 0.46), (0.0, 0.16, 0.64), 0.028, 0.036, 0.030, 0.038, MAT_LEATHER, segs=6)
    h_mb.add_taper_tube(( 0.23, 0.18, 0.46), (0.0, 0.16, 0.64), 0.028, 0.036, 0.030, 0.038, MAT_LEATHER, segs=6)
    h_mb.add_sphere((0, 0.16, 0.67), (0.076, 0.076, 0.028), MAT_TRIM, segs=10, rings=4)
    h_mb.add_sphere((0, 0.16, 0.696), (0.028, 0.028, 0.012), MAT_GEM, segs=6, rings=4)
    # Curved leather reins
    for s in (-1, 1):
        h_mb.add_curved_tube([(s * 0.08, 0.63, 0.88), (s * 0.20, 0.50, 0.52), (s * 0.24, 0.46, 0.20)],
                             [(0.012, 0.012), (0.012, 0.012), (0.012, 0.012)], MAT_LEATHER, segs=6)

    # MountHead — noble sculpted Arabian warhorse head!
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.02, 0.07), (0.116, 0.124, 0.152), MAT_MOUNT, segs=12, rings=6)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.072, -0.02, 0.10), (0.058, 0.076, 0.088), MAT_MOUNT, segs=8, rings=5)
    mh_mb.add_taper_tube((0, 0.04, 0.10), (0, -0.15, 0.42), 0.095, 0.108, 0.060, 0.068, MAT_MOUNT, segs=12)
    mh_mb.add_sphere((0, -0.155, 0.43), (0.066, 0.058, 0.058), MAT_MOUNT, segs=10, rings=5)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.098, 0.048, 0.156), (0.018, 0.024, 0.024), MAT_IRIS, segs=6, rings=4)
        mh_mb.add_sphere((s * 0.038, -0.142, 0.470), (0.016, 0.015, 0.012), MAT_HAIR, segs=6, rings=4)
        mh_mb.add_taper_tube((s * 0.058, 0.11, 0.01), (s * 0.076, 0.29, 0.08), 0.036, 0.028, 0.009, 0.009, MAT_MOUNT, segs=6)
    mh_mb.add_taper_tube((0, 0.12, 0.09), (0, 0.07, 0.24), 0.034, 0.020, 0.012, 0.009, MAT_HAIR, segs=6)
    mh_mb.add_box((0.076, 0.20, 0.022), (0, -0.02, 0.258), (-0.54, 0, 0), MAT_TRIM)
    mh_mb.add_taper_tube((0, -0.08, 0.30), (0, -0.12, 0.37), 0.078, 0.086, 0.074, 0.080, MAT_TRIM, segs=10)
    mount_head = NodeDef("MountHead", (0, 0.72, 0.64), mesh=mh_mb)

    # 4 articulated athletic equine legs resting cleanly on y = 0 (NO vertical peg legs!)
    leg_fl = NodeDef("MountLeg_FL", ( 0.185, -0.04,  0.41))
    leg_fr = NodeDef("MountLeg_FR", (-0.185, -0.04,  0.41))
    leg_bl = NodeDef("MountLeg_BL", ( 0.190, -0.02, -0.41))
    leg_br = NodeDef("MountLeg_BR", (-0.190, -0.02, -0.41))
    for leg in (leg_fl, leg_fr):
        leg_mb = MeshBuilder()
        y_top = 0.92
        knee = (0, -y_top * 0.44, 0.072)
        cannon_bot = (0, -y_top + 0.14, 0.026)
        hoof_bot = (0, -y_top, 0.092)
        leg_mb.add_taper_tube((0, 0.14, -0.02), knee, 0.118, 0.132, 0.056, 0.062, MAT_MOUNT, segs=10)
        leg_mb.add_sphere(knee, (0.058, 0.060, 0.062), MAT_MOUNT, segs=8, rings=5)
        leg_mb.add_taper_tube(knee, cannon_bot, 0.048, 0.052, 0.038, 0.040, MAT_MOUNT, segs=10)
        leg_mb.add_sphere(cannon_bot, (0.044, 0.040, 0.046), MAT_MOUNT, segs=8, rings=4)
        leg_mb.add_taper_tube(cannon_bot, hoof_bot, 0.038, 0.040, 0.064, 0.068, MAT_HOOF, segs=10)
        leg.mesh = leg_mb
    for leg in (leg_bl, leg_br):
        leg_mb = MeshBuilder()
        y_top = 0.94
        stifle = (0, -y_top * 0.28, 0.078)
        hock = (0, -y_top * 0.56, -0.155)
        fet = (0, -y_top + 0.14, -0.088)
        hoof_bot = (0, -y_top, -0.018)
        leg_mb.add_taper_tube((0, 0.16, -0.02), stifle, 0.145, 0.165, 0.102, 0.118, MAT_MOUNT, segs=10)
        leg_mb.add_taper_tube(stifle, hock, 0.096, 0.110, 0.056, 0.068, MAT_MOUNT, segs=10)
        leg_mb.add_sphere(hock, (0.056, 0.060, 0.068), MAT_MOUNT, segs=8, rings=5)
        leg_mb.add_taper_tube(hock, fet, 0.048, 0.052, 0.038, 0.040, MAT_MOUNT, segs=10)
        leg_mb.add_sphere(fet, (0.044, 0.040, 0.046), MAT_MOUNT, segs=8, rings=4)
        leg_mb.add_taper_tube(fet, hoof_bot, 0.038, 0.040, 0.064, 0.068, MAT_HOOF, segs=10)
        leg.mesh = leg_mb

    # Armored cavalry lancer seated firmly in saddle holding a balanced war-lance/spear!
    r_mb = MeshBuilder()
    add_human_torso(r_mb, y_pelvis=0.04, style="knight", scale_w=0.98)
    for s in (-1, 1):
        knee = (s * 0.30, -0.14, 0.21)
        ankle = (s * 0.308, -0.45, 0.08)
        r_mb.add_taper_tube((s * 0.15, 0.04, 0.0), knee, 0.090, 0.090, 0.066, 0.066, MAT_CLOTH, segs=8)
        r_mb.add_sphere(knee, (0.058, 0.058, 0.058), MAT_ARMOR, segs=8, rings=5)
        r_mb.add_taper_tube(knee, ankle, 0.062, 0.064, 0.048, 0.048, MAT_ARMOR, segs=8)
        r_mb.add_taper_tube((s * 0.308, -0.45, 0.05), (s * 0.308, -0.47, 0.19), 0.052, 0.044, 0.044, 0.036, MAT_LEATHER, segs=8)

    r_head_mb = MeshBuilder()
    add_human_head(r_head_mb, head_style="knight", y_offset=0.0)
    r_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=r_head_mb)
    r_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.255, with_shield="heater")
    r_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.255, with_weapon="lance", weapon_scale=0.94)
    rider = NodeDef("BodyRoot", (0, 0.36, -0.02), mesh=r_mb, children=[r_head, r_larm, r_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=h_mb,
                   children=[mount_head, leg_fl, leg_fr, leg_bl, leg_br, rider])


# =============================================================================
# 5. BISHOP — Regal War Elephant + Ornate Howdah + Commander with Spear
# =============================================================================
def build_bishop():
    mount_y = 0.86
    e_mb = MeshBuilder()

    def oval_ring(z, yc, rx, ry, segs=14):
        return [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]

    # Indian war-elephant barrel: broad shoulders, arched spine, sloped rump
    body_rings = [
        oval_ring(-0.74, 0.06, 0.15, 0.17),
        oval_ring(-0.56, 0.12, 0.37, 0.35),
        oval_ring(-0.20, 0.17, 0.43, 0.41),
        oval_ring( 0.22, 0.22, 0.45, 0.45),
        oval_ring( 0.54, 0.20, 0.40, 0.42),
        oval_ring( 0.70, 0.14, 0.20, 0.22),
    ]
    e_mb.add_loft(body_rings, MAT_MOUNT, smooth=True)
    e_mb.add_curved_tube([(0, 0.10, -0.71), (0, -0.18, -0.82), (0, -0.40, -0.80)],
                         [(0.042, 0.042), (0.028, 0.028), (0.046, 0.036)], MAT_MOUNT, segs=6)

    # Draped royal caparison side blankets with double gold border
    for s in (-1, 1):
        e_mb.add_box((0.056, 0.48, 0.64), (s * 0.440, 0.26, -0.02), (0, 0, s * 0.08), MAT_ACCENT)
        e_mb.add_box((0.066, 0.060, 0.66), (s * 0.462, 0.04, -0.02), (0, 0, s * 0.08), MAT_TRIM)
    e_mb.add_box((0.88, 0.055, 0.66), (0, 0.53, -0.02), (0, 0, 0), MAT_ACCENT)

    # Ornate carved gilded howdah (paneled sides + corner finials instead of thin matchsticks)
    hw_y = 0.55
    e_mb.add_box((0.70, 0.070, 0.64), (0, hw_y, -0.02), (0, 0, 0), MAT_WOOD)
    e_mb.add_box((0.68, 0.14, 0.048), (0, hw_y + 0.10, -0.31), (0, 0, 0), MAT_ACCENT)
    for s in (-1, 1):
        e_mb.add_box((0.048, 0.14, 0.60), (s * 0.32, hw_y + 0.10, -0.02), (0, 0, 0), MAT_ACCENT)
        e_mb.add_box((0.060, 0.052, 0.62), (s * 0.32, hw_y + 0.21, -0.02), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.68, 0.052, 0.060), (0, hw_y + 0.21, -0.31), (0, 0, 0), MAT_TRIM)
    for sx in (-1, 1):
        for sz in (-1, 1):
            px, pz = sx * 0.32, -0.02 + sz * 0.29
            e_mb.add_taper_tube((px, hw_y + 0.02, pz), (px, hw_y + 0.25, pz), 0.036, 0.036, 0.030, 0.030, MAT_TRIM, segs=8)
            e_mb.add_sphere((px, hw_y + 0.28, pz), (0.040, 0.048, 0.040), MAT_TRIM, segs=8, rings=5)

    # Domed elephant skull + scalloped curved fan ears + bold sweeping tusks w/ bronze tips
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.06, 0.14), (0.30, 0.31, 0.28), MAT_MOUNT, segs=14, rings=8)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.120, 0.19, 0.21), (0.135, 0.130, 0.135), MAT_MOUNT, segs=10, rings=5)
        mh_mb.add_sphere((s * 0.238, 0.07, 0.265), (0.026, 0.026, 0.026), MAT_IRIS, segs=6, rings=4)
        # Sweeping scalloped curved ear fan
        mh_mb.add_sphere((s * 0.40, 0.12, -0.05), (0.25, 0.27, 0.046), MAT_MOUNT, segs=12, rings=6, rot=(0.06, -s * 0.42, -s * 0.12))
        mh_mb.add_sphere((s * 0.34, -0.08, -0.09), (0.18, 0.19, 0.038), MAT_MOUNT, segs=10, rings=5, rot=(0.06, -s * 0.48, -s * 0.16))
        tusk_pts = [
            (s * 0.155, -0.14, 0.26),
            (s * 0.215, -0.22, 0.49),
            (s * 0.228, -0.12, 0.74),
            (s * 0.175,  0.07, 0.90),
        ]
        tusk_rad = [(0.058, 0.054), (0.048, 0.044), (0.032, 0.028), (0.012, 0.012)]
        mh_mb.add_curved_tube(tusk_pts, tusk_rad, MAT_IVORY, segs=8)
        mh_mb.add_taper_tube((s * 0.215, -0.21, 0.46), (s * 0.223, -0.19, 0.54), 0.052, 0.048, 0.049, 0.045, MAT_TRIM, segs=8)
        mh_mb.add_taper_tube((s * 0.192,  0.01, 0.84), (s * 0.172,  0.09, 0.92), 0.024, 0.022, 0.008, 0.008, MAT_TRIM, segs=8)
    # Ornate forehead jhul plate
    mh_mb.add_sphere((0, 0.20, 0.375), (0.096, 0.120, 0.034), MAT_TRIM, segs=10, rings=5)
    mh_mb.add_sphere((0, 0.20, 0.408), (0.034, 0.042, 0.018), MAT_GEM, segs=6, rings=4)

    # Smooth thicker S-curved wrinkled trunk
    tk_mb = MeshBuilder()
    trunk_pts = [
        (0,  0.02, -0.02),
        (0, -0.16,  0.15),
        (0, -0.37,  0.23),
        (0, -0.59,  0.19),
        (0, -0.73,  0.25),
        (0, -0.71,  0.36),
    ]
    trunk_rad = [(0.128, 0.120), (0.102, 0.096), (0.080, 0.076), (0.060, 0.058), (0.046, 0.044), (0.036, 0.034)]
    tk_mb.add_curved_tube(trunk_pts, trunk_rad, MAT_MOUNT, segs=10)
    trunk = NodeDef("TrunkPivot", (0, -0.06, 0.34), mesh=tk_mb)
    mount_head = NodeDef("MountHead", (0, 0.21, 0.54), mesh=mh_mb, children=[trunk])

    # 4 sculpted pillar legs with knee curve & slender gold ankle war-bands
    leg_nodes = []
    for name, lx, lz in [
        ("MountLeg_FL",  0.265,  0.35),
        ("MountLeg_FR", -0.265,  0.35),
        ("MountLeg_BL",  0.265, -0.38),
        ("MountLeg_BR", -0.265, -0.38),
    ]:
        lmb = MeshBuilder()
        lmb.add_taper_tube((0, 0.10, 0), (0, -mount_y + 0.12, 0), 0.154, 0.164, 0.122, 0.128, MAT_MOUNT, segs=12)
        lmb.add_taper_tube((0, -mount_y + 0.13, 0), (0, -mount_y, 0.02), 0.128, 0.134, 0.148, 0.156, MAT_MOUNT, segs=12)
        lmb.add_taper_tube((0, -mount_y + 0.19, 0), (0, -mount_y + 0.24, 0), 0.132, 0.138, 0.132, 0.138, MAT_TRIM, segs=12)
        for ti in (-1, 0, 1):
            lmb.add_sphere((ti * 0.058, -mount_y + 0.032, 0.144), (0.028, 0.022, 0.022), MAT_IVORY, segs=6, rings=4)
        leg_nodes.append(NodeDef(name, (lx, 0.0, lz), mesh=lmb))

    # Visible royal commander seated prominently above low paneled howdah rail
    c_mb = MeshBuilder()
    add_human_torso(c_mb, y_pelvis=0.04, style="soldier", scale_w=0.98)
    c_head_mb = MeshBuilder()
    add_human_head(c_head_mb, head_style="mahout", y_offset=0.0)
    c_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=c_head_mb)
    c_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.255, with_shield="round")
    c_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.255, with_weapon="spear", weapon_scale=0.88)
    commander = NodeDef("BodyRoot", (0, hw_y + 0.08, -0.02), mesh=c_mb, children=[c_head, c_larm, c_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=e_mb, children=[mount_head, *leg_nodes, commander])


# =============================================================================
# 6. ROOK — Curved-Front Open War Chariot + Spoked Wheels + Tiger Banner
# =============================================================================
def build_chariot_wheel(name, x_pos, radius=0.45):
    mb = MeshBuilder()
    segs = 20
    wood_r = radius - 0.030
    iron_r = radius + 0.008
    for i in range(segs):
        a0 = 2.0 * math.pi * i / segs
        a1 = 2.0 * math.pi * (i + 1) / segs
        p0 = (0.0, math.sin(a0) * wood_r, math.cos(a0) * wood_r)
        p1 = (0.0, math.sin(a1) * wood_r, math.cos(a1) * wood_r)
        mb.add_taper_tube(p0, p1, 0.056, 0.044, 0.056, 0.044, MAT_WOOD, segs=6, smooth=False)
        q0 = (0.0, math.sin(a0) * iron_r, math.cos(a0) * iron_r)
        q1 = (0.0, math.sin(a1) * iron_r, math.cos(a1) * iron_r)
        mb.add_taper_tube(q0, q1, 0.048, 0.018, 0.048, 0.018, MAT_METAL, segs=6, smooth=False)
    for i in range(12):
        a = 2.0 * math.pi * i / 12.0
        p1 = (0.0, math.sin(a) * (wood_r - 0.01), math.cos(a) * (wood_r - 0.01))
        mb.add_taper_tube((0.0, 0.0, 0.0), p1, 0.025, 0.025, 0.019, 0.019, MAT_WOOD, segs=8)
    mb.add_taper_tube((-0.11, 0.0, 0.0), (0.11, 0.0, 0.0), 0.098, 0.098, 0.080, 0.080, MAT_TRIM, segs=12)
    return NodeDef(name, (x_pos, radius + 0.024, 0.0), mesh=mb)


def build_rook():
    c_mb = MeshBuilder()
    deck_y = 0.44
    c_mb.add_box((1.06, 0.095, 0.84), (0, deck_y, 0.0), (0, 0, 0), MAT_WOOD)
    c_mb.add_taper_tube((-0.67, deck_y + 0.03, 0.0), (0.67, deck_y + 0.03, 0.0), 0.062, 0.062, 0.062, 0.062, MAT_ARMOR, segs=10)

    # Curved 5-panel armored front breastwork with vertical embossed bronze ribs
    for ang, px, pz, pw in [
        ( 0.0,    0.0,  0.42, 0.44),
        ( 0.36,  0.30,  0.36, 0.24),
        (-0.36, -0.30,  0.36, 0.24),
        ( 0.88,  0.48,  0.22, 0.22),
        (-0.88, -0.48,  0.22, 0.22),
    ]:
        c_mb.add_box((pw, 0.50, 0.068), (px, deck_y + 0.28, pz), (0, ang, 0), MAT_ARMOR)
        c_mb.add_box((pw + 0.02, 0.062, 0.086), (px, deck_y + 0.53, pz), (0, ang, 0), MAT_TRIM)
    for sx in (-0.21, 0.21):
        c_mb.add_box((0.044, 0.48, 0.092), (sx, deck_y + 0.27, 0.41), (0, 0, 0), MAT_TRIM)
    c_mb.add_sphere((0, deck_y + 0.29, 0.47), (0.135, 0.135, 0.046), MAT_TRIM, segs=12, rings=5)
    c_mb.add_sphere((0, deck_y + 0.29, 0.51), (0.048, 0.048, 0.018), MAT_GEM, segs=8, rings=4)

    for s in (-1, 1):
        c_mb.add_box((0.065, 0.40, 0.58), (s * 0.505, deck_y + 0.23, -0.09), (0, 0, 0), MAT_WOOD)
        c_mb.add_box((0.085, 0.056, 0.62), (s * 0.505, deck_y + 0.43, -0.09), (0, 0, 0), MAT_TRIM)
        c_mb.add_taper_tube((s * 0.505, deck_y + 0.04, -0.38), (s * 0.505, deck_y + 0.47, -0.38), 0.036, 0.036, 0.030, 0.030, MAT_TRIM, segs=8)

    # Short heroic bronze upturned ram/dragon-head prow
    c_mb.add_curved_tube([(0, deck_y + 0.02, 0.41), (0, deck_y + 0.14, 0.69), (0, deck_y + 0.33, 0.85)],
                         [(0.060, 0.050), (0.050, 0.042), (0.036, 0.034)], MAT_TRIM, segs=10)
    c_mb.add_sphere((0, deck_y + 0.35, 0.87), (0.056, 0.056, 0.072), MAT_TRIM, segs=8, rings=5)

    # Rear banner pole + finial + tiger banner cloth (outward-wound double-sided!)
    pole_x, pole_z = -0.46, -0.37
    c_mb.add_taper_tube((pole_x, deck_y + 0.04, pole_z), (pole_x, 2.24, pole_z), 0.026, 0.026, 0.020, 0.020, MAT_WOOD, segs=8)
    c_mb.add_sphere((pole_x, 2.28, pole_z), (0.048, 0.062, 0.048), MAT_TRIM, segs=8, rings=5)

    b_mb = MeshBuilder(use_uv_material=True)
    b_mb.add_uv_quad_banner(0.0, 0.0, 0.0, 0.56, 0.72, MAT_BANNER)
    banner = NodeDef("BannerCloth", (pole_x, 2.16, pole_z), mesh=b_mb)

    # Standing charioteer inside open car (feet squarely on deck y = 0.48)
    d_y = deck_y + 0.04
    add_human_torso(c_mb, y_pelvis=d_y + 0.84, style="soldier", scale_w=0.98)
    d_head_mb = MeshBuilder()
    add_human_head(d_head_mb, head_style="charioteer", y_offset=0.0)
    d_head = NodeDef("HeadPivot", (0, d_y + 1.34, 0.0), mesh=d_head_mb)
    d_lleg = build_human_leg( 1, hip_y=0.84, armored=True)
    d_lleg.pos = ( 0.14, d_y + 0.84, -0.02)
    d_rleg = build_human_leg(-1, hip_y=0.84, armored=True)
    d_rleg.pos = (-0.14, d_y + 0.84, -0.02)
    d_larm = build_human_arm( 1, shoulder_y=d_y + 1.28, shoulder_x=0.255, with_shield="round")
    d_rarm = build_human_arm(-1, shoulder_y=d_y + 1.28, shoulder_x=0.255, with_weapon="spear", weapon_scale=0.88)

    wheel_l = build_chariot_wheel("Wheel_L",  0.59, radius=0.45)
    wheel_r = build_chariot_wheel("Wheel_R", -0.59, radius=0.45)

    return NodeDef("BodyRoot", (0, 0, 0), mesh=c_mb, children=[banner, wheel_l, wheel_r, d_head, d_lleg, d_rleg, d_larm, d_rarm])


# =============================================================================
# GLB Binary Writer (glTF 2.0 spec)
# =============================================================================
def write_glb(root_node, filepath):
    bin_buf = bytearray()
    buffer_views = []
    accessors = []
    meshes = []
    nodes = []
    materials = [
        {"name": "Mat_Piece", "doubleSided": True, "pbrMetallicRoughness": {"baseColorFactor": [1,1,1,1], "metallicFactor": 0.2, "roughnessFactor": 0.5}},
        {"name": "Mat_Banner", "doubleSided": True, "pbrMetallicRoughness": {"baseColorFactor": [1,1,1,1], "metallicFactor": 0.05, "roughnessFactor": 0.75}},
    ]

    def pad4():
        rem = len(bin_buf) % 4
        if rem:
            bin_buf.extend(b"\x00" * (4 - rem))

    def add_bv(raw_bytes, target):
        pad4()
        off = len(bin_buf)
        bin_buf.extend(raw_bytes)
        idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": off, "byteLength": len(raw_bytes), "target": target})
        return idx

    def add_vec_acc(data, comps, target=34962, with_minmax=False):
        fmt = "<" + ("f" * comps)
        raw = bytearray()
        for d in data:
            raw.extend(struct.pack(fmt, *d))
        bv = add_bv(raw, target)
        acc = {
            "bufferView": bv,
            "componentType": 5126, # FLOAT
            "count": len(data),
            "type": {2: "VEC2", 3: "VEC3", 4: "VEC4"}[comps],
        }
        if with_minmax and data:
            acc["min"] = [min(d[k] for d in data) for k in range(comps)]
            acc["max"] = [max(d[k] for d in data) for k in range(comps)]
        idx = len(accessors)
        accessors.append(acc)
        return idx

    def add_idx_acc(indices):
        max_i = max(indices) if indices else 0
        if max_i < 65535:
            raw = struct.pack("<" + ("H" * len(indices)), *indices)
            ctype = 5123 # UNSIGNED_SHORT
        else:
            raw = struct.pack("<" + ("I" * len(indices)), *indices)
            ctype = 5125 # UNSIGNED_INT
        bv = add_bv(raw, 34963)
        idx = len(accessors)
        accessors.append({
            "bufferView": bv,
            "componentType": ctype,
            "count": len(indices),
            "type": "SCALAR",
        })
        return idx

    def emit_node(nd):
        node_obj = {"name": nd.name}
        if nd.pos != (0, 0, 0):
            node_obj["translation"] = [round(v, 5) for v in nd.pos]
        if nd.mesh is not None and not nd.mesh.is_empty():
            m = nd.mesh
            attrs = {
                "POSITION": add_vec_acc(m.pos, 3, with_minmax=True),
                "NORMAL": add_vec_acc(m.nrm, 3),
                "TEXCOORD_0": add_vec_acc(m.uv0, 2),
                "COLOR_0": add_vec_acc(m.col, 4),
            }
            mat_idx = 1 if m.use_uv_material else 0
            mesh_idx = len(meshes)
            meshes.append({
                "name": nd.name + "_Mesh",
                "primitives": [{
                    "attributes": attrs,
                    "indices": add_idx_acc(m.idx),
                    "material": mat_idx,
                }],
            })
            node_obj["mesh"] = mesh_idx
        idx = len(nodes)
        nodes.append(node_obj)
        if nd.children:
            child_ids = [emit_node(ch) for ch in nd.children]
            node_obj["children"] = child_ids
        return idx

    root_id = emit_node(root_node)
    gltf = {
        "asset": {"version": "2.0", "generator": "chess-empire/tools/build_models.py"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [root_id]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_buf)}],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4:
        json_bytes += b" "
    pad4()
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_buf)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_buf), 0x004E4942))
        f.write(bin_buf)

    tris = sum(accessors[m["primitives"][0]["indices"]]["count"] // 3 for m in meshes)
    print(f"wrote {os.path.basename(filepath):11s} nodes={len(nodes):2d} draw_calls={len(meshes):2d} tris={tris:5d} size={total_len//1024:3d}KB")


def main():
    builders = [
        ("pawn.glb", build_pawn),
        ("knight.glb", build_knight),
        ("bishop.glb", build_bishop),
        ("rook.glb", build_rook),
        ("queen.glb", build_queen),
        ("king.glb", build_king),
    ]
    for fname, fn in builders:
        write_glb(fn(), os.path.join(OUT_DIR, fname))


if __name__ == "__main__":
    main()
