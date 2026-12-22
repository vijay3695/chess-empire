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
        segs_y = 5
        for i in range(segs_y):
            v0 = i / segs_y
            v1 = (i + 1) / segs_y
            y0 = y_top - v0 * height
            y1 = y_top - v1 * height
            w0 = width * (1.0 - 0.14 * v0)
            w1 = width * (1.0 - 0.14 * v1)
            ox0 = math.sin(v0 * math.pi * 1.5) * 0.042
            ox1 = math.sin(v1 * math.pi * 1.5) * 0.042
            # Subtle V-notch swallow-tail on bottom edge
            y0_end = y0 + (0.0 if i < segs_y - 1 else 0.0)
            y1_end = y1 + (0.08 if i == segs_y - 1 else 0.0)
            p0 = (x + ox0, y0_end, z)
            p1 = (x + ox0, y0_end, z - w0)
            p2 = (x + ox1, y1_end, z - w1)
            p3 = (x + ox1, y1_end, z)
            self._push_tri(p0, p1, p2, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (1,v0), (1,v1))
            self._push_tri(p0, p2, p3, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (0,v1))
            # Back face
            self._push_tri(p0, p2, p1, (-1,0,0), (-1,0,0), (-1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (1,v0))
            self._push_tri(p0, p3, p2, (-1,0,0), (-1,0,0), (-1,0,0), mat_id, 1,1,1, (0,v0), (0,v1), (1,v1))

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
    """Builds clean oval head, neck, nose, jaw, ears, eyes, brows, mouth, and headgear."""
    # Muscular neck blending cleanly down into trapezius/collar
    head_mb.add_taper_tube((0, y_offset - 0.055, -0.005), (0, y_offset + 0.085, 0.008), 0.068, 0.064, 0.052, 0.050, MAT_SKIN, segs=10)
    # Cranium + face oval
    head_mb.add_sphere((0, y_offset + 0.162, 0.008), (0.095, 0.114, 0.100), MAT_SKIN, segs=12, rings=8)
    # Chin / strong jawline
    head_mb.add_sphere((0, y_offset + 0.096, 0.026), (0.072, 0.052, 0.066), MAT_SKIN, segs=10, rings=6)
    # Subtle sculpted nose
    head_mb.add_taper_tube((0, y_offset + 0.170, 0.096), (0, y_offset + 0.130, 0.112), 0.011, 0.010, 0.014, 0.012, MAT_SKIN, segs=6)
    # Ears
    for s in (-1, 1):
        head_mb.add_sphere((s * 0.092, y_offset + 0.156, -0.004), (0.018, 0.030, 0.020), MAT_SKIN, segs=6, rings=4)

    # Baked facial features (eyes slightly recessed, expressive brows, lips)
    for s in (-1, 1):
        head_mb.add_sphere((s * 0.034, y_offset + 0.169, 0.090), (0.018, 0.010, 0.008), MAT_SCLERA, segs=8, rings=4)
        head_mb.add_sphere((s * 0.034, y_offset + 0.169, 0.096), (0.010, 0.008, 0.005), MAT_IRIS, segs=6, rings=4)
        brow_rz = s * (-0.16 if head_style != "queen" else 0.12)
        head_mb.add_box((0.034, 0.010, 0.012), (s * 0.035, y_offset + 0.189, 0.093), (0, 0, brow_rz), MAT_HAIR)
    head_mb.add_sphere((0, y_offset + 0.106, 0.088), (0.020, 0.007, 0.010), MAT_LIP if head_style == "queen" else MAT_SKIN, segs=6, rings=4)

    # Facial hair / hairstyle
    if head_style == "king":
        head_mb.add_sphere((0, y_offset + 0.072, 0.036), (0.074, 0.058, 0.064), MAT_HAIR, segs=10, rings=6)
        head_mb.add_box((0.072, 0.018, 0.018), (0, y_offset + 0.118, 0.092), (0, 0, 0), MAT_HAIR)
        head_mb.add_sphere((0, y_offset + 0.155, -0.044), (0.096, 0.098, 0.074), MAT_HAIR, segs=10, rings=6)
    elif head_style == "queen":
        head_mb.add_sphere((0, y_offset + 0.212, -0.010), (0.104, 0.080, 0.104), MAT_HAIR, segs=10, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.195, -0.048), (0, y_offset - 0.04, -0.088), 0.094, 0.050, 0.110, 0.042, MAT_HAIR, segs=10)
    else:
        head_mb.add_box((0.060, 0.014, 0.016), (0, y_offset + 0.118, 0.092), (0, 0, 0), MAT_HAIR)
        head_mb.add_sphere((0, y_offset + 0.155, -0.042), (0.090, 0.078, 0.064), MAT_HAIR, segs=8, rings=5)

    # Open-faced helmet / turban
    if head_style in ("soldier", "knight", "charioteer"):
        head_mb.add_sphere((0, y_offset + 0.216, -0.006), (0.106, 0.076, 0.110), MAT_ARMOR, segs=12, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.204, 0.0), (0, y_offset + 0.228, 0.0), 0.109, 0.114, 0.105, 0.110, MAT_TRIM, segs=12)
        head_mb.add_box((0.18, 0.088, 0.032), (0, y_offset + 0.145, -0.098), (0.28, 0, 0), MAT_ARMOR)
        crest_pts = [(0, y_offset + 0.284, 0.05), (0, y_offset + 0.348, -0.02), (0, y_offset + 0.312, -0.11), (0, y_offset + 0.218, -0.14)]
        if head_style == "knight":
            # Bold cavalry horsehair plume crest
            head_mb.add_curved_tube(crest_pts, [(0.026, 0.036), (0.032, 0.050), (0.028, 0.042), (0.016, 0.022)], MAT_ACCENT, segs=8)
        elif head_style == "charioteer":
            head_mb.add_curved_tube([(0, y_offset + 0.282, 0.06), (0, y_offset + 0.335, -0.01), (0, y_offset + 0.295, -0.10)],
                                    [(0.020, 0.030), (0.024, 0.038), (0.016, 0.024)], MAT_TRIM, segs=8)
        else:
            head_mb.add_taper_tube((0, y_offset + 0.280, -0.005), (0, y_offset + 0.335, -0.012), 0.024, 0.024, 0.006, 0.006, MAT_TRIM, segs=8)
    elif head_style == "mahout":
        head_mb.add_sphere((0, y_offset + 0.220, -0.004), (0.122, 0.074, 0.118), MAT_CLOTH, segs=12, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.204, 0.012), (0, y_offset + 0.242, -0.008), 0.122, 0.118, 0.104, 0.102, MAT_TRIM, segs=10)
        head_mb.add_sphere((0, y_offset + 0.236, 0.112), (0.022, 0.028, 0.014), MAT_GEM, segs=6, rings=4)
        head_mb.add_taper_tube((0, y_offset + 0.258, 0.098), (0, y_offset + 0.330, 0.058), 0.018, 0.013, 0.007, 0.005, MAT_ACCENT, segs=6)


def make_crown_node(style="king", y_offset=0.22):
    mb = MeshBuilder()
    if style == "king":
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.078, 0), 0.106, 0.106, 0.116, 0.116, MAT_TRIM, segs=12)
        mb.add_sphere((0, y_offset + 0.075, 0), (0.094, 0.068, 0.094), MAT_ACCENT, segs=10, rings=5)
        for i in range(6):
            a = 2.0 * math.pi * i / 6.0
            h = 0.165 if i % 2 == 0 else 0.115
            bx, bz = math.cos(a) * 0.104, math.sin(a) * 0.104
            mb.add_taper_tube((bx, y_offset + 0.062, bz), (bx * 1.12, y_offset + 0.062 + h, bz * 1.12), 0.024, 0.020, 0.008, 0.008, MAT_TRIM, segs=6)
        mb.add_sphere((0, y_offset + 0.160, 0), (0.026, 0.036, 0.026), MAT_GEM, segs=8, rings=4)
        mb.add_sphere((0, y_offset + 0.048, 0.112), (0.020, 0.024, 0.014), MAT_GEM, segs=6, rings=4)
    else:
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.052, 0), 0.100, 0.100, 0.108, 0.108, MAT_TRIM, segs=12)
        for i in range(5):
            a = -1.0 + 2.0 * (i / 4.0)
            h = 0.132 if i == 2 else (0.092 if i in (1, 3) else 0.064)
            bx, bz = math.sin(a) * 0.100, math.cos(a) * 0.100
            mb.add_taper_tube((bx, y_offset + 0.046, bz), (bx * 1.10, y_offset + 0.046 + h, bz * 1.10), 0.019, 0.016, 0.006, 0.006, MAT_TRIM, segs=6)
        mb.add_sphere((0, y_offset + 0.082, 0.110), (0.018, 0.024, 0.013), MAT_GEM, segs=6, rings=4)
    return NodeDef("CrownNode", (0, 0, 0), mesh=mb)


def build_human_leg(side, hip_y=0.90, armored=True):
    """Builds sculpted athletic human leg (curved thigh, knee cop, muscular calf/greave, grounded boot)."""
    mb = MeshBuilder()
    knee_y = -hip_y * 0.48
    calf_y = -hip_y * 0.65
    ankle_y = -hip_y + 0.11
    boot_y = -hip_y
    # Thigh (tapered from hip to knee)
    mb.add_taper_tube((0, 0.03, 0), (0, knee_y, 0.018), 0.102, 0.104, 0.072, 0.076, MAT_CLOTH, segs=10)
    # Rounded armored knee cop
    mb.add_sphere((0, knee_y, 0.044), (0.056, 0.054, 0.044), MAT_ARMOR if armored else MAT_LEATHER, segs=8, rings=5)
    # Calf muscle swelling -> tapered ankle
    mb.add_taper_tube((0, knee_y, 0.006), (0, calf_y, -0.018), 0.070, 0.072, 0.072, 0.078, MAT_ARMOR if armored else MAT_LEATHER, segs=10)
    mb.add_taper_tube((0, calf_y, -0.018), (0, ankle_y, -0.012), 0.072, 0.076, 0.052, 0.054, MAT_ARMOR if armored else MAT_LEATHER, segs=10)
    # Proportioned grounded boot (less blocky protruding toe)
    mb.add_box((0.108, 0.096, 0.195), (0, boot_y + 0.048, 0.044), (0, 0, 0), MAT_LEATHER)
    mb.add_sphere((0, boot_y + 0.048, 0.128), (0.052, 0.044, 0.042), MAT_LEATHER, segs=8, rings=5)
    name = "LeftLeg" if side > 0 else "RightLeg"
    return NodeDef(name, (side * 0.124, hip_y, 0.0), mesh=mb)


def build_human_arm(side, shoulder_y=1.35, shoulder_x=0.255, with_weapon=None, with_shield=None, weapon_scale=1.0):
    """Builds fitted pauldron, muscular arm, hand + heroic WeaponNode / angled readable ShieldPivot."""
    mb = MeshBuilder()
    # Fitted layered pauldron hugging the deltoid cleanly
    mb.add_sphere((side * 0.012, 0.012, 0.0), (0.088, 0.072, 0.092), MAT_ARMOR, segs=10, rings=6)
    mb.add_taper_tube((side * 0.010, 0.008, 0.0), (side * 0.036, -0.055, 0.0), 0.082, 0.088, 0.088, 0.094, MAT_TRIM, segs=10)
    # Muscular upper arm angled naturally
    elbow = (side * 0.042, -0.26, 0.025)
    mb.add_taper_tube((0, -0.02, 0), elbow, 0.064, 0.064, 0.052, 0.052, MAT_CLOTH, segs=8)
    mb.add_sphere(elbow, (0.049, 0.049, 0.050), MAT_ARMOR, segs=8, rings=5)
    # Bent forearm forward toward +Z gripping weapon/shield
    hand = (side * 0.022, -0.44, 0.19)
    mb.add_taper_tube(elbow, hand, 0.052, 0.052, 0.042, 0.042, MAT_ARMOR, segs=8)
    mb.add_sphere(hand, (0.044, 0.044, 0.046), MAT_LEATHER, segs=8, rings=5)

    children = []
    if with_weapon:
        wmb = MeshBuilder()
        sc = weapon_scale
        if with_weapon == "lance":
            # Iconic Cavalry War-Lance / Spear held angled proudly forward-up!
            # Rear counterweight butt -> grip at (0,0,0) -> bronze vamplate guard -> long tapered shaft -> steel leaf spearhead + pennant
            p_rear = (0.0, -0.58 * sc, -0.28 * sc)
            p_guard = (0.0, 0.14 * sc, 0.08 * sc)
            p_collar = (0.0, 1.18 * sc, 0.56 * sc)
            p_tip = (0.0, 1.54 * sc, 0.72 * sc)
            wmb.add_taper_tube(p_rear, (0, 0, 0), 0.028 * sc, 0.028 * sc, 0.024 * sc, 0.024 * sc, MAT_WOOD, segs=8)
            wmb.add_sphere(p_rear, (0.036 * sc, 0.036 * sc, 0.036 * sc), MAT_TRIM, segs=8, rings=5)
            wmb.add_taper_tube((0, 0, 0), p_collar, 0.024 * sc, 0.024 * sc, 0.019 * sc, 0.019 * sc, MAT_WOOD, segs=8)
            # Conical brass hand-guard vamplate right in front of fist
            wmb.add_taper_tube((0.0, 0.04 * sc, 0.02 * sc), p_guard, 0.078 * sc, 0.078 * sc, 0.026 * sc, 0.026 * sc, MAT_TRIM, segs=10)
            wmb.add_taper_tube((0.0, 1.10 * sc, 0.52 * sc), p_collar, 0.030 * sc, 0.030 * sc, 0.026 * sc, 0.026 * sc, MAT_TRIM, segs=8)
            # Bold forged steel diamond spearhead
            wmb.add_sword_blade(p_collar, p_tip, 0.095 * sc, 0.032 * sc, MAT_METAL)
            # Flowing crimson cavalry pennant streaming behind blade
            wmb.add_box((0.012, 0.19 * sc, 0.28 * sc), (0.0, 1.03 * sc, 0.34 * sc), (-0.42, 0, 0), MAT_ACCENT)
            wmb.add_taper_tube((0.0, 0.99 * sc, 0.22 * sc), (0.0, 0.88 * sc, 0.04 * sc), 0.008, 0.045 * sc, 0.004, 0.008, MAT_ACCENT, segs=6)
        elif with_weapon == "spear":
            # Forward-angled warrior spear (clean silhouette, doesn't dwarf King/Queen)
            p_bot = (0.0, -0.52 * sc, -0.14 * sc)
            p_col = (0.0, 0.68 * sc, 0.22 * sc)
            p_tip = (0.0, 0.98 * sc, 0.31 * sc)
            wmb.add_taper_tube(p_bot, p_col, 0.021, 0.021, 0.019, 0.019, MAT_WOOD, segs=8)
            wmb.add_taper_tube((0.0, 0.62 * sc, 0.20 * sc), p_col, 0.030, 0.030, 0.025, 0.025, MAT_TRIM, segs=8)
            wmb.add_sword_blade(p_col, p_tip, 0.082 * sc, 0.026 * sc, MAT_METAL)
            wmb.add_box((0.010, 0.15 * sc, 0.12 * sc), (0.0, 0.56 * sc, 0.12 * sc), (-0.28, 0, 0), MAT_ACCENT)
        elif with_weapon in ("sword", "broadsword", "scimitar"):
            wlen = (0.98 if with_weapon == "broadsword" else 0.88) * sc
            bw = (0.090 if with_weapon == "broadsword" else 0.070) * sc
            bt = (0.028 if with_weapon == "broadsword" else 0.022) * sc
            wmb.add_taper_tube((0, -0.14, -0.03), (0, 0.08, 0.02), 0.024, 0.024, 0.026, 0.026, MAT_LEATHER, segs=8)
            wmb.add_sphere((0, -0.155, -0.034), (0.036, 0.032, 0.036), MAT_TRIM, segs=8, rings=5)
            wmb.add_box((0.22 if with_weapon == "broadsword" else 0.18, 0.036, 0.048), (0, 0.09, 0.026), (-0.30, 0, 0), MAT_TRIM)
            p_base = (0, 0.10, 0.03)
            p_tip = (0, 0.10 + wlen * 0.80, 0.03 + wlen * 0.60)
            wmb.add_sword_blade(p_base, p_tip, bw, bt, MAT_METAL)
        children.append(NodeDef("WeaponNode", hand, mesh=wmb))

    if with_shield:
        smb = MeshBuilder()
        # Rotate shield face forward ~34° so front & 3/4 views show its emblem clearly instead of edge-on slab!
        sh_ry = -side * 0.58
        if with_shield == "round":
            smb.add_taper_tube((0.02, 0, 0), (0.072, 0, 0), 0.23, 0.23, 0.21, 0.21, MAT_ARMOR, segs=12)
            smb.add_taper_tube((0.068, 0, 0), (0.088, 0, 0), 0.235, 0.235, 0.218, 0.218, MAT_TRIM, segs=12)
            smb.add_sphere((0.090, 0, 0), (0.046, 0.068, 0.068), MAT_TRIM, segs=8, rings=5)
            smb.add_sphere((0.116, 0, 0), (0.022, 0.030, 0.030), MAT_GEM, segs=6, rings=4)
        else:
            smb.add_box((0.046, 0.38, 0.36), (0.048, -0.02, 0.02), (0, 0, 0), MAT_ARMOR)
            smb.add_taper_tube((0.048, -0.19, 0.02), (0.048, -0.39, 0.02), 0.026, 0.17, 0.020, 0.02, MAT_TRIM, segs=6, smooth=False)
            smb.add_box((0.056, 0.40, 0.044), (0.054, -0.02, 0.19), (0, 0, 0), MAT_TRIM)
            smb.add_box((0.056, 0.40, 0.044), (0.054, -0.02, -0.15), (0, 0, 0), MAT_TRIM)
            smb.add_sphere((0.082, -0.01, 0.02), (0.026, 0.048, 0.048), MAT_GEM, segs=6, rings=4)
        # Apply yaw rotation directly to mesh vertices around shield pivot so GLB node needs no extra rotation track
        smb.pos = [rot_xyz(p, 0.0, sh_ry, 0.0) for p in smb.pos]
        smb.nrm = [rot_xyz(n, 0.0, sh_ry, 0.0) for n in smb.nrm]
        children.append(NodeDef("ShieldPivot", (side * 0.062, -0.38, 0.15), mesh=smb))

    name = "LeftArm" if side > 0 else "RightArm"
    return NodeDef(name, (side * shoulder_x, shoulder_y, 0.0), mesh=mb, children=children)


def add_human_torso(mb, y_pelvis=0.90, style="soldier", scale_w=1.0):
    """Sculpted athletic torso: hips, belt, hip tassets, V-taper chest, trapezius collar, curved royal cape."""
    sw = scale_w
    # Pelvis / hips
    mb.add_taper_tube((0, y_pelvis - 0.04, 0), (0, y_pelvis + 0.12, 0), 0.190 * sw, 0.135 * sw, 0.155 * sw, 0.118 * sw, MAT_CLOTH, segs=12)
    # Waist belt & brass buckle
    mb.add_taper_tube((0, y_pelvis + 0.09, 0), (0, y_pelvis + 0.158, 0), 0.165 * sw, 0.128 * sw, 0.165 * sw, 0.128 * sw, MAT_LEATHER, segs=12)
    mb.add_box((0.078 * sw, 0.062, 0.042), (0, y_pelvis + 0.124, 0.134 * sw), (0, 0, 0), MAT_TRIM)

    if style == "queen":
        # Open-front pleated royal war skirt ending above knees (legs clearly visible!)
        for s in (-1, 1):
            mb.add_box((0.056, 0.28, 0.24), (s * 0.20 * sw, y_pelvis - 0.08, -0.01), (0, 0, -s * 0.18), MAT_CLOTH)
            mb.add_box((0.062, 0.05, 0.25), (s * 0.22 * sw, y_pelvis - 0.20, -0.01), (0, 0, -s * 0.18), MAT_TRIM)
        mb.add_box((0.28 * sw, 0.30, 0.044), (0, y_pelvis - 0.08, -0.145 * sw), (0.18, 0, 0), MAT_CLOTH)
        mb.add_box((0.30 * sw, 0.05, 0.050), (0, y_pelvis - 0.21, -0.17 * sw), (0.18, 0, 0), MAT_TRIM)
        mb.add_box((0.125 * sw, 0.24, 0.036), (0, y_pelvis - 0.05, 0.132 * sw), (-0.12, 0, 0), MAT_ACCENT)
    else:
        # Layered hip/thigh armor tassets (open gap showing thighs cleanly)
        for s in (-1, 1):
            mb.add_box((0.046, 0.23, 0.19), (s * 0.20 * sw, y_pelvis - 0.03, 0.0), (0, 0, -s * 0.14), MAT_ARMOR)
        mb.add_box((0.14 * sw, 0.20, 0.034), (0, y_pelvis - 0.02, 0.132 * sw), (-0.12, 0, 0), MAT_ACCENT)
        mb.add_box((0.14 * sw, 0.20, 0.034), (0, y_pelvis - 0.02, -0.132 * sw), (0.12, 0, 0), MAT_CLOTH)

    # Athletic V-taper cuirass chest (narrow waist -> wide broad chest)
    waist_w = (0.142 if style == "queen" else 0.158) * sw
    chest_w = (0.210 if style == "queen" else 0.244) * sw
    chest_h = 0.49 if style in ("king", "queen") else 0.46
    mb.add_taper_tube((0, y_pelvis + 0.14, 0), (0, y_pelvis + chest_h, 0.01), waist_w, 0.118 * sw, chest_w, 0.148 * sw, MAT_ARMOR, segs=12)
    # Shoulder trapezius / upper chest yoke connecting neck and arms seamlessly
    mb.add_sphere((0, y_pelvis + chest_h - 0.03, 0.0), (chest_w * 1.04, 0.088, 0.155 * sw), MAT_ARMOR, segs=12, rings=6)
    # Trim collar / gorget
    mb.add_taper_tube((0, y_pelvis + chest_h - 0.01, 0.01), (0, y_pelvis + chest_h + 0.048, 0.01), 0.148 * sw, 0.120 * sw, 0.105 * sw, 0.095 * sw, MAT_TRIM, segs=10)

    if style in ("king", "queen"):
        mb.add_sphere((0, y_pelvis + 0.34, 0.150 * sw), (0.034, 0.042, 0.024), MAT_GEM, segs=8, rings=4)
        # Soft curved draped mantle wrapping shoulders and billowing gently behind back (NOT flat board!)
        cape_y = [y_pelvis + chest_h + 0.01, y_pelvis + 0.34, y_pelvis + 0.14, y_pelvis - 0.12, y_pelvis - (0.34 if style == "king" else 0.24)]
        cape_z = [-0.11 * sw, -0.17 * sw, -0.20 * sw, -0.24 * sw, -0.27 * sw]
        cape_hw = [0.22 * sw, 0.26 * sw, 0.29 * sw, 0.33 * sw, 0.36 * sw]
        rings = []
        for cy, cz, hw in zip(cape_y, cape_z, cape_hw):
            rings.append([
                (-hw, cy, cz + 0.055),
                (-hw * 0.55, cy, cz - 0.012),
                (0.0, cy, cz - 0.028),
                (hw * 0.55, cy, cz - 0.012),
                (hw, cy, cz + 0.055),
                (hw * 0.55, cy, cz + 0.018),
                (0.0, cy, cz + 0.008),
                (-hw * 0.55, cy, cz + 0.018),
            ])
        mb.add_loft(rings, MAT_ACCENT, smooth=True)
    elif style == "soldier":
        mb.add_box((0.082, 0.082, 0.032), (0, y_pelvis + 0.33, 0.144 * sw), (0, 0, 0), MAT_TRIM)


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
# 4. KNIGHT — Muscular Warhorse + Armored Lancer with Long Cavalry Spear!
# =============================================================================
def build_knight():
    mount_y = 0.96
    h_mb = MeshBuilder()

    def oval_ring(z, yc, rx, ry, segs=12):
        return [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]

    # Smooth 9-ring muscular equine barrel: rounded rump -> tucked flank -> full ribcage -> deep muscular chest -> rounded brisket
    torso_rings = [
        oval_ring(-0.68, 0.14, 0.08, 0.09),
        oval_ring(-0.56, 0.15, 0.22, 0.22),
        oval_ring(-0.36, 0.13, 0.265, 0.255),
        oval_ring(-0.10, 0.09, 0.255, 0.245),
        oval_ring( 0.18, 0.10, 0.270, 0.275),
        oval_ring( 0.42, 0.15, 0.260, 0.280),
        oval_ring( 0.58, 0.16, 0.195, 0.215),
        oval_ring( 0.67, 0.15, 0.09, 0.10),
    ]
    h_mb.add_loft(torso_rings, MAT_MOUNT, smooth=True)
    # Shoulder muscle mounds & hindquarter rump mounds for authentic organic horse silhouette
    for s in (-1, 1):
        h_mb.add_sphere((s * 0.16, 0.12, 0.40), (0.145, 0.21, 0.20), MAT_MOUNT, segs=10, rings=6)
        h_mb.add_sphere((s * 0.15, 0.15, -0.44), (0.165, 0.22, 0.22), MAT_MOUNT, segs=10, rings=6)

    # Thick sweeping arched muscular neck blending cleanly from deep chest up to poll
    neck_pts = [(0, 0.20, 0.34), (0, 0.34, 0.45), (0, 0.50, 0.54), (0, 0.65, 0.61), (0, 0.74, 0.65)]
    neck_rad = [(0.195, 0.235), (0.172, 0.205), (0.142, 0.170), (0.114, 0.136), (0.095, 0.112)]
    h_mb.add_curved_tube(neck_pts, neck_rad, MAT_MOUNT, segs=10)

    # Layered flowing mane crest
    mane_pts = [(0, 0.30, 0.25), (0, 0.47, 0.35), (0, 0.64, 0.45), (0, 0.77, 0.54), (0, 0.80, 0.62)]
    mane_rad = [(0.036, 0.068), (0.044, 0.088), (0.042, 0.082), (0.036, 0.068), (0.022, 0.040)]
    h_mb.add_curved_tube(mane_pts, mane_rad, MAT_HAIR, segs=8)

    # Lush sweeping tail flowing from rear dock
    tail_pts = [(0, 0.22, -0.59), (0, 0.12, -0.75), (0, -0.18, -0.85), (0, -0.52, -0.84), (0, -0.74, -0.76)]
    tail_rad = [(0.056, 0.056), (0.082, 0.072), (0.095, 0.076), (0.072, 0.056), (0.028, 0.024)]
    h_mb.add_curved_tube(tail_pts, tail_rad, MAT_HAIR, segs=8)

    # Draped side saddlecloth panels (NO belt wrapping under belly!)
    for s in (-1, 1):
        h_mb.add_box((0.036, 0.34, 0.50), (s * 0.278, 0.17, -0.02), (0, 0, s * 0.10), MAT_ACCENT)
        h_mb.add_box((0.042, 0.045, 0.52), (s * 0.296, 0.02, -0.02), (0, 0, s * 0.10), MAT_TRIM)
    # Contoured war saddle (seat + high pommel + high cantle)
    h_mb.add_box((0.36, 0.07, 0.42), (0, 0.35, -0.02), (0, 0, 0), MAT_LEATHER)
    h_mb.add_box((0.32, 0.11, 0.07), (0, 0.42,  0.17), (-0.20, 0, 0), MAT_LEATHER)
    h_mb.add_box((0.34, 0.13, 0.07), (0, 0.43, -0.21), ( 0.20, 0, 0), MAT_TRIM)
    # Leather stirrup straps + irons
    for s in (-1, 1):
        h_mb.add_taper_tube((s * 0.27, 0.28, 0.03), (s * 0.31, -0.10, 0.09), 0.015, 0.015, 0.015, 0.015, MAT_LEATHER, segs=6)
        h_mb.add_box((0.08, 0.025, 0.09), (s * 0.31, -0.11, 0.09), (0, 0, 0), MAT_TRIM)
    # Breast strap + ornate chest medallion
    h_mb.add_taper_tube((-0.22, 0.18, 0.46), (0.0, 0.16, 0.62), 0.026, 0.034, 0.028, 0.036, MAT_LEATHER, segs=6)
    h_mb.add_taper_tube(( 0.22, 0.18, 0.46), (0.0, 0.16, 0.62), 0.026, 0.034, 0.028, 0.036, MAT_LEATHER, segs=6)
    h_mb.add_sphere((0, 0.16, 0.65), (0.070, 0.070, 0.028), MAT_TRIM, segs=8, rings=4)
    h_mb.add_sphere((0, 0.16, 0.676), (0.026, 0.026, 0.012), MAT_GEM, segs=6, rings=4)
    # Leather reins curving back from bridle toward rider
    for s in (-1, 1):
        h_mb.add_curved_tube([(s * 0.08, 0.63, 0.88), (s * 0.19, 0.50, 0.52), (s * 0.22, 0.47, 0.20)],
                             [(0.011, 0.011), (0.011, 0.011), (0.011, 0.011)], MAT_LEATHER, segs=6)

    # MountHead — proud sculpted Arabian warhorse head!
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.02, 0.07), (0.112, 0.120, 0.148), MAT_MOUNT, segs=10, rings=6)
    # Sculpted jaw cheeks
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.068, -0.02, 0.10), (0.056, 0.074, 0.086), MAT_MOUNT, segs=8, rings=5)
    # Smooth tapered nasal bridge -> muzzle
    mh_mb.add_taper_tube((0, 0.04, 0.10), (0, -0.15, 0.42), 0.092, 0.106, 0.056, 0.064, MAT_MOUNT, segs=10)
    mh_mb.add_sphere((0, -0.155, 0.43), (0.062, 0.056, 0.056), MAT_MOUNT, segs=8, rings=5)
    # Glossy eyes, nostrils, and upright pointed alert ears
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.096, 0.046, 0.156), (0.018, 0.024, 0.024), MAT_IRIS, segs=6, rings=4)
        mh_mb.add_sphere((s * 0.036, -0.142, 0.468), (0.015, 0.014, 0.012), MAT_HAIR, segs=6, rings=4)
        mh_mb.add_taper_tube((s * 0.056, 0.11, 0.01), (s * 0.074, 0.29, 0.07), 0.034, 0.026, 0.008, 0.008, MAT_MOUNT, segs=6)
    mh_mb.add_taper_tube((0, 0.12, 0.09), (0, 0.07, 0.24), 0.034, 0.020, 0.012, 0.009, MAT_HAIR, segs=6)
    # Golden chamfron forehead plate & bridle noseband
    mh_mb.add_box((0.074, 0.20, 0.022), (0, -0.02, 0.255), (-0.54, 0, 0), MAT_TRIM)
    mh_mb.add_taper_tube((0, -0.08, 0.30), (0, -0.12, 0.37), 0.076, 0.084, 0.072, 0.078, MAT_LEATHER, segs=8)
    mount_head = NodeDef("MountHead", (0, 0.72, 0.64), mesh=mh_mb)

    # 4 muscular jointed legs strictly resting on y = 0 (local -0.96)
    leg_fl = NodeDef("MountLeg_FL", ( 0.18, -0.04,  0.40))
    leg_fr = NodeDef("MountLeg_FR", (-0.18, -0.04,  0.40))
    leg_bl = NodeDef("MountLeg_BL", ( 0.185, -0.02, -0.41))
    leg_br = NodeDef("MountLeg_BR", (-0.185, -0.02, -0.41))
    for leg in (leg_fl, leg_fr):
        leg_mb = MeshBuilder()
        y_top = 0.92
        knee = (0, -y_top * 0.44, 0.035)
        fet = (0, -y_top + 0.13, 0.018)
        leg_mb.add_taper_tube((0, 0.12, 0), knee, 0.105, 0.118, 0.056, 0.062, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(knee, (0.058, 0.060, 0.062), MAT_MOUNT, segs=8, rings=5)
        leg_mb.add_taper_tube(knee, fet, 0.048, 0.052, 0.038, 0.040, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(fet, (0.044, 0.040, 0.046), MAT_MOUNT, segs=6, rings=4)
        leg_mb.add_taper_tube(fet, (0, -y_top, 0.055), 0.040, 0.042, 0.060, 0.064, MAT_HOOF, segs=8)
        leg.mesh = leg_mb
    for leg in (leg_bl, leg_br):
        leg_mb = MeshBuilder()
        y_top = 0.94
        stifle = (0, -y_top * 0.28, 0.065)
        hock = (0, -y_top * 0.56, -0.135)
        fet = (0, -y_top + 0.13, -0.085)
        leg_mb.add_taper_tube((0, 0.14, -0.02), stifle, 0.135, 0.155, 0.098, 0.112, MAT_MOUNT, segs=8)
        leg_mb.add_taper_tube(stifle, hock, 0.092, 0.104, 0.056, 0.066, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(hock, (0.054, 0.058, 0.064), MAT_MOUNT, segs=8, rings=5)
        leg_mb.add_taper_tube(hock, fet, 0.046, 0.050, 0.038, 0.040, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(fet, (0.044, 0.040, 0.046), MAT_MOUNT, segs=6, rings=4)
        leg_mb.add_taper_tube(fet, (0, -y_top, -0.035), 0.040, 0.042, 0.060, 0.064, MAT_HOOF, segs=8)
        leg.mesh = leg_mb

    # Armored cavalry lancer seated firmly in saddle holding a long war-lance/spear!
    r_mb = MeshBuilder()
    add_human_torso(r_mb, y_pelvis=0.04, style="knight", scale_w=0.98)
    for s in (-1, 1):
        knee = (s * 0.295, -0.14, 0.21)
        ankle = (s * 0.305, -0.45, 0.08)
        r_mb.add_taper_tube((s * 0.15, 0.04, 0.0), knee, 0.088, 0.088, 0.066, 0.066, MAT_CLOTH, segs=8)
        r_mb.add_sphere(knee, (0.056, 0.056, 0.056), MAT_ARMOR, segs=8, rings=5)
        r_mb.add_taper_tube(knee, ankle, 0.062, 0.064, 0.048, 0.048, MAT_ARMOR, segs=8)
        r_mb.add_box((0.095, 0.085, 0.18), (s * 0.305, -0.47, 0.13), (0, 0, 0), MAT_LEATHER)

    r_head_mb = MeshBuilder()
    add_human_head(r_head_mb, head_style="knight", y_offset=0.0)
    r_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=r_head_mb)
    r_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.25, with_shield="heater")
    r_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.25, with_weapon="lance", weapon_scale=1.08)
    rider = NodeDef("BodyRoot", (0, 0.36, -0.02), mesh=r_mb, children=[r_head, r_larm, r_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=h_mb,
                   children=[mount_head, leg_fl, leg_fr, leg_bl, leg_br, rider])


# =============================================================================
# 5. BISHOP — Regal War Elephant + Open Howdah + Commander with Spear
# =============================================================================
def build_bishop():
    mount_y = 0.86
    e_mb = MeshBuilder()

    def oval_ring(z, yc, rx, ry, segs=12):
        return [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]

    # Indian war-elephant barrel: proud high shoulders, gracefully sloped rump
    body_rings = [
        oval_ring(-0.74, 0.06, 0.14, 0.16),
        oval_ring(-0.56, 0.12, 0.36, 0.34),
        oval_ring(-0.20, 0.16, 0.42, 0.40),
        oval_ring( 0.22, 0.21, 0.44, 0.44),
        oval_ring( 0.54, 0.19, 0.38, 0.40),
        oval_ring( 0.69, 0.14, 0.19, 0.20),
    ]
    e_mb.add_loft(body_rings, MAT_MOUNT, smooth=True)
    e_mb.add_curved_tube([(0, 0.10, -0.71), (0, -0.18, -0.82), (0, -0.40, -0.80)],
                         [(0.040, 0.040), (0.028, 0.028), (0.044, 0.036)], MAT_MOUNT, segs=6)

    # Draped royal caparison side blankets with gold borders (NO ugly belly cylinder!)
    for s in (-1, 1):
        e_mb.add_box((0.055, 0.48, 0.64), (s * 0.435, 0.26, -0.02), (0, 0, s * 0.08), MAT_ACCENT)
        e_mb.add_box((0.064, 0.058, 0.66), (s * 0.456, 0.04, -0.02), (0, 0, s * 0.08), MAT_TRIM)
    e_mb.add_box((0.86, 0.055, 0.66), (0, 0.53, -0.02), (0, 0, 0), MAT_ACCENT)

    # Open low-railed gilded howdah
    hw_y = 0.55
    e_mb.add_box((0.68, 0.065, 0.62), (0, hw_y, -0.02), (0, 0, 0), MAT_WOOD)
    for sx in (-1, 1):
        for sz in (-1, 1):
            e_mb.add_taper_tube((sx * 0.30, hw_y + 0.02, -0.02 + sz * 0.27),
                                (sx * 0.30, hw_y + 0.25, -0.02 + sz * 0.27),
                                0.032, 0.032, 0.028, 0.028, MAT_TRIM, segs=6)
    e_mb.add_box((0.64, 0.048, 0.048), (0, hw_y + 0.22, -0.29), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.048, 0.048, 0.56), ( 0.30, hw_y + 0.22, -0.02), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.048, 0.048, 0.56), (-0.30, hw_y + 0.22, -0.02), (0, 0, 0), MAT_TRIM)

    # Domed elephant skull + sculpted teardrop fan ears + sweeping ivory tusks with gold bands
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.05, 0.14), (0.29, 0.30, 0.27), MAT_MOUNT, segs=12, rings=8)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.115, 0.18, 0.21), (0.13, 0.125, 0.13), MAT_MOUNT, segs=8, rings=5)
        mh_mb.add_sphere((s * 0.23, 0.07, 0.26), (0.026, 0.026, 0.026), MAT_IRIS, segs=6, rings=4)
        # Contoured curved ear fan (2 overlapping lobes tapering downward, angled softly backward)
        mh_mb.add_sphere((s * 0.38, 0.12, -0.05), (0.23, 0.25, 0.044), MAT_MOUNT, segs=10, rings=6, rot=(0.06, -s * 0.44, -s * 0.12))
        mh_mb.add_sphere((s * 0.33, -0.07, -0.08), (0.17, 0.18, 0.036), MAT_MOUNT, segs=8, rings=5, rot=(0.06, -s * 0.48, -s * 0.16))
        tusk_pts = [
            (s * 0.15, -0.14, 0.26),
            (s * 0.21, -0.22, 0.48),
            (s * 0.22, -0.14, 0.72),
            (s * 0.17,  0.02, 0.88),
        ]
        tusk_rad = [(0.054, 0.050), (0.045, 0.040), (0.029, 0.025), (0.009, 0.009)]
        mh_mb.add_curved_tube(tusk_pts, tusk_rad, MAT_IVORY, segs=8)
        # Gold tusk band
        mh_mb.add_taper_tube((s * 0.21, -0.21, 0.46), (s * 0.218, -0.19, 0.54), 0.048, 0.044, 0.045, 0.041, MAT_TRIM, segs=8)
    # Ornate forehead jhul plate
    mh_mb.add_sphere((0, 0.19, 0.365), (0.092, 0.115, 0.032), MAT_TRIM, segs=8, rings=5)
    mh_mb.add_sphere((0, 0.19, 0.398), (0.032, 0.040, 0.016), MAT_GEM, segs=6, rings=4)

    # Smooth S-curved wrinkled trunk
    tk_mb = MeshBuilder()
    trunk_pts = [
        (0,  0.02, -0.02),
        (0, -0.16,  0.14),
        (0, -0.36,  0.22),
        (0, -0.58,  0.18),
        (0, -0.72,  0.24),
        (0, -0.70,  0.34),
    ]
    trunk_rad = [(0.118, 0.112), (0.094, 0.088), (0.074, 0.070), (0.056, 0.054), (0.044, 0.042), (0.034, 0.032)]
    tk_mb.add_curved_tube(trunk_pts, trunk_rad, MAT_MOUNT, segs=8)
    trunk = NodeDef("TrunkPivot", (0, -0.06, 0.34), mesh=tk_mb)
    mount_head = NodeDef("MountHead", (0, 0.21, 0.54), mesh=mh_mb, children=[trunk])

    # 4 sturdy pillar legs with subtle sculpted ankle cuffs strictly resting at y = 0
    leg_nodes = []
    for name, lx, lz in [
        ("MountLeg_FL",  0.26,  0.35),
        ("MountLeg_FR", -0.26,  0.35),
        ("MountLeg_BL",  0.26, -0.38),
        ("MountLeg_BR", -0.26, -0.38),
    ]:
        lmb = MeshBuilder()
        lmb.add_taper_tube((0, 0.10, 0), (0, -mount_y + 0.10, 0), 0.150, 0.160, 0.120, 0.126, MAT_MOUNT, segs=10)
        lmb.add_taper_tube((0, -mount_y + 0.11, 0), (0, -mount_y, 0.02), 0.128, 0.134, 0.146, 0.154, MAT_MOUNT, segs=10)
        # Subtle gold anklet war-band
        lmb.add_taper_tube((0, -mount_y + 0.20, 0), (0, -mount_y + 0.26, 0), 0.132, 0.138, 0.132, 0.138, MAT_TRIM, segs=10)
        for ti in (-1, 0, 1):
            lmb.add_sphere((ti * 0.058, -mount_y + 0.032, 0.142), (0.028, 0.022, 0.022), MAT_IVORY, segs=6, rings=4)
        leg_nodes.append(NodeDef(name, (lx, 0.0, lz), mesh=lmb))

    # Visible royal commander seated prominently above low howdah rail
    c_mb = MeshBuilder()
    add_human_torso(c_mb, y_pelvis=0.04, style="soldier", scale_w=0.98)
    c_head_mb = MeshBuilder()
    add_human_head(c_head_mb, head_style="mahout", y_offset=0.0)
    c_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=c_head_mb)
    c_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.25, with_shield="round")
    c_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.25, with_weapon="spear", weapon_scale=0.88)
    commander = NodeDef("BodyRoot", (0, hw_y + 0.08, -0.02), mesh=c_mb, children=[c_head, c_larm, c_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=e_mb, children=[mount_head, *leg_nodes, commander])


# =============================================================================
# 6. ROOK — Curved-Front Open War Chariot + Spoked Wheels + Tiger Banner
# =============================================================================
def build_chariot_wheel(name, x_pos, radius=0.45):
    mb = MeshBuilder()
    segs = 18
    wood_r = radius - 0.030
    iron_r = radius + 0.008
    for i in range(segs):
        a0 = 2.0 * math.pi * i / segs
        a1 = 2.0 * math.pi * (i + 1) / segs
        p0 = (0.0, math.sin(a0) * wood_r, math.cos(a0) * wood_r)
        p1 = (0.0, math.sin(a1) * wood_r, math.cos(a1) * wood_r)
        mb.add_taper_tube(p0, p1, 0.056, 0.042, 0.056, 0.042, MAT_WOOD, segs=6, smooth=False)
        q0 = (0.0, math.sin(a0) * iron_r, math.cos(a0) * iron_r)
        q1 = (0.0, math.sin(a1) * iron_r, math.cos(a1) * iron_r)
        mb.add_taper_tube(q0, q1, 0.048, 0.018, 0.048, 0.018, MAT_METAL, segs=6, smooth=False)
    for i in range(12):
        a = 2.0 * math.pi * i / 12.0
        p1 = (0.0, math.sin(a) * (wood_r - 0.01), math.cos(a) * (wood_r - 0.01))
        mb.add_taper_tube((0.0, 0.0, 0.0), p1, 0.025, 0.025, 0.020, 0.020, MAT_WOOD, segs=6)
    mb.add_taper_tube((-0.11, 0.0, 0.0), (0.11, 0.0, 0.0), 0.095, 0.095, 0.078, 0.078, MAT_TRIM, segs=10)
    return NodeDef(name, (x_pos, radius + 0.024, 0.0), mesh=mb)


def build_rook():
    c_mb = MeshBuilder()
    deck_y = 0.44
    # Sturdy timber deck with dark metal rim
    c_mb.add_box((1.02, 0.095, 0.82), (0, deck_y, 0.0), (0, 0, 0), MAT_WOOD)
    c_mb.add_taper_tube((-0.66, deck_y + 0.03, 0.0), (0.66, deck_y + 0.03, 0.0), 0.062, 0.062, 0.062, 0.062, MAT_ARMOR, segs=8)

    # Curved 5-panel armored front breastwork (much sleeker than flat box!)
    for idx, (ang, px, pz, pw) in enumerate([
        ( 0.0,    0.0,  0.41, 0.42),
        ( 0.36,  0.29,  0.35, 0.24),
        (-0.36, -0.29,  0.35, 0.24),
        ( 0.88,  0.46,  0.22, 0.22),
        (-0.88, -0.46,  0.22, 0.22),
    ]):
        c_mb.add_box((pw, 0.54, 0.068), (px, deck_y + 0.30, pz), (0, ang, 0), MAT_ARMOR)
        c_mb.add_box((pw + 0.02, 0.065, 0.085), (px, deck_y + 0.57, pz), (0, ang, 0), MAT_TRIM)
    # Embossed lion/sun boss emblem on front
    c_mb.add_sphere((0, deck_y + 0.31, 0.46), (0.13, 0.13, 0.044), MAT_TRIM, segs=10, rings=5)
    c_mb.add_sphere((0, deck_y + 0.31, 0.50), (0.046, 0.046, 0.018), MAT_GEM, segs=8, rings=4)

    # Low sculpted wooden side wings (OPEN back so standing driver's legs read clearly!)
    for s in (-1, 1):
        c_mb.add_box((0.065, 0.42, 0.58), (s * 0.49, deck_y + 0.24, -0.09), (0, 0, 0), MAT_WOOD)
        c_mb.add_box((0.085, 0.058, 0.62), (s * 0.49, deck_y + 0.45, -0.09), (0, 0, 0), MAT_TRIM)
        c_mb.add_taper_tube((s * 0.49, deck_y + 0.04, -0.38), (s * 0.49, deck_y + 0.48, -0.38), 0.036, 0.036, 0.030, 0.030, MAT_TRIM, segs=6)

    # Short heroic bronze upturned ram/dragon-head prow (no lonely yoke stick pointing into empty air!)
    c_mb.add_curved_tube([(0, deck_y + 0.02, 0.40), (0, deck_y + 0.14, 0.68), (0, deck_y + 0.32, 0.84)],
                         [(0.058, 0.048), (0.048, 0.040), (0.036, 0.034)], MAT_TRIM, segs=8)
    c_mb.add_sphere((0, deck_y + 0.34, 0.86), (0.052, 0.052, 0.068), MAT_TRIM, segs=8, rings=5)

    # Rear banner pole + crossbar + UV-mapped tiger banner cloth
    pole_x, pole_z = -0.44, -0.36
    c_mb.add_taper_tube((pole_x, deck_y + 0.04, pole_z), (pole_x, 2.24, pole_z), 0.026, 0.026, 0.020, 0.020, MAT_WOOD, segs=8)
    c_mb.add_sphere((pole_x, 2.28, pole_z), (0.046, 0.060, 0.046), MAT_TRIM, segs=8, rings=5)

    b_mb = MeshBuilder(use_uv_material=True)
    b_mb.add_uv_quad_banner(0.0, 0.0, 0.0, 0.56, 0.72, MAT_BANNER)
    banner = NodeDef("BannerCloth", (pole_x, 2.16, pole_z), mesh=b_mb)

    # Standing charioteer inside the open car (feet on deck at y = deck_y + 0.04 = 0.48)
    d_y = deck_y + 0.04
    add_human_torso(c_mb, y_pelvis=d_y + 0.84, style="soldier", scale_w=0.98)
    d_head_mb = MeshBuilder()
    add_human_head(d_head_mb, head_style="charioteer", y_offset=0.0)
    d_head = NodeDef("HeadPivot", (0, d_y + 1.34, 0.0), mesh=d_head_mb)
    d_lleg = build_human_leg( 1, hip_y=0.84, armored=True)
    d_lleg.pos = ( 0.13, d_y + 0.84, 0.0)
    d_rleg = build_human_leg(-1, hip_y=0.84, armored=True)
    d_rleg.pos = (-0.13, d_y + 0.84, 0.0)
    d_larm = build_human_arm( 1, shoulder_y=d_y + 1.28, shoulder_x=0.25, with_shield="round")
    d_rarm = build_human_arm(-1, shoulder_y=d_y + 1.28, shoulder_x=0.25, with_weapon="spear", weapon_scale=0.88)

    wheel_l = build_chariot_wheel("Wheel_L",  0.58, radius=0.45)
    wheel_r = build_chariot_wheel("Wheel_R", -0.58, radius=0.45)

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
