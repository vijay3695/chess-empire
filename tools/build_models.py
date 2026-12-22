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

    def add_uv_quad_banner(self, x, y_top, z, width, height, mat_id=MAT_BANNER):
        """Double-sided waving banner cloth hanging in the YZ plane behind chariot."""
        segs_y = 4
        for i in range(segs_y):
            v0 = i / segs_y
            v1 = (i + 1) / segs_y
            yy0 = y_top - v0 * height
            yy1 = y_top - v1 * height
            # Gentle cloth wave back toward -Z
            zz0 = z - v0 * width
            zz1 = z - v1 * width
            ox0 = math.sin(v0 * math.pi * 1.6) * 0.045
            ox1 = math.sin(v1 * math.pi * 1.6) * 0.045
            p00 = (x + ox0, yy0, zz0)
            p10 = (x + ox0, yy0, zz0 - width/segs_y*0.0)
            # Build simple flat rectangle hanging downward along Y and extending back along -Z
            y0 = y_top - v0 * height
            y1 = y_top - v1 * height
            p0 = (x + ox0, y0, z)
            p1 = (x + ox0, y0, z - width)
            p2 = (x + ox1, y1, z - width)
            p3 = (x + ox1, y1, z)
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
    # Neck
    head_mb.add_taper_tube((0, y_offset - 0.04, 0), (0, y_offset + 0.08, 0.01), 0.056, 0.054, 0.050, 0.048, MAT_SKIN, segs=8)
    # Cranium + face oval
    head_mb.add_sphere((0, y_offset + 0.165, 0.008), (0.092, 0.114, 0.098), MAT_SKIN, segs=12, rings=8)
    # Chin / jaw
    head_mb.add_sphere((0, y_offset + 0.092, 0.025), (0.068, 0.052, 0.064), MAT_SKIN, segs=10, rings=6)
    # Nose bridge
    head_mb.add_box((0.024, 0.050, 0.036), (0, y_offset + 0.148, 0.098), (-0.18, 0, 0), MAT_SKIN)
    # Ears
    for s in (-1, 1):
        head_mb.add_sphere((s * 0.090, y_offset + 0.158, -0.002), (0.018, 0.030, 0.022), MAT_SKIN, segs=6, rings=4)

    # Baked facial features (eyes, brows, mouth)
    for s in (-1, 1):
        head_mb.add_sphere((s * 0.034, y_offset + 0.172, 0.094), (0.019, 0.011, 0.009), MAT_SCLERA, segs=8, rings=4)
        head_mb.add_sphere((s * 0.034, y_offset + 0.172, 0.100), (0.010, 0.009, 0.006), MAT_IRIS, segs=6, rings=4)
        brow_rz = s * (-0.18 if head_style != "queen" else 0.14)
        head_mb.add_box((0.036, 0.011, 0.014), (s * 0.035, y_offset + 0.193, 0.095), (0, 0, brow_rz), MAT_HAIR)
    head_mb.add_box((0.034, 0.010, 0.012), (0, y_offset + 0.106, 0.092), (0, 0, 0), MAT_LIP if head_style == "queen" else MAT_SKIN)

    # Facial hair / hairstyle
    if head_style == "king":
        # Sculpted royal beard & moustache
        head_mb.add_sphere((0, y_offset + 0.072, 0.036), (0.070, 0.056, 0.060), MAT_HAIR, segs=10, rings=6)
        head_mb.add_box((0.072, 0.018, 0.020), (0, y_offset + 0.118, 0.092), (0, 0, 0), MAT_HAIR)
        # Back hair
        head_mb.add_sphere((0, y_offset + 0.155, -0.045), (0.094, 0.096, 0.072), MAT_HAIR, segs=10, rings=6)
    elif head_style == "queen":
        # Flowing dark hair framing face & falling to shoulders
        head_mb.add_sphere((0, y_offset + 0.215, -0.010), (0.102, 0.078, 0.102), MAT_HAIR, segs=10, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.195, -0.048), (0, y_offset - 0.05, -0.085), 0.092, 0.052, 0.108, 0.045, MAT_HAIR, segs=10)
    else:
        # Warrior moustache + short back hair under helmet
        head_mb.add_box((0.064, 0.015, 0.018), (0, y_offset + 0.118, 0.092), (0, 0, 0), MAT_HAIR)
        head_mb.add_sphere((0, y_offset + 0.155, -0.042), (0.088, 0.078, 0.064), MAT_HAIR, segs=8, rings=5)

    # Open-faced helmet (leaves face oval cleanly visible!)
    if head_style in ("soldier", "knight", "charioteer"):
        # Helmet dome seated high above the brows
        head_mb.add_sphere((0, y_offset + 0.218, -0.006), (0.104, 0.076, 0.108), MAT_ARMOR, segs=12, rings=6)
        # Trim brow band
        head_mb.add_taper_tube((0, y_offset + 0.205, 0.0), (0, y_offset + 0.228, 0.0), 0.107, 0.112, 0.103, 0.108, MAT_TRIM, segs=12)
        # Neck guard back
        head_mb.add_box((0.18, 0.09, 0.032), (0, y_offset + 0.145, -0.098), (0.28, 0, 0), MAT_ARMOR)
        # Crest plume
        crest_pts = [(0, y_offset + 0.285, 0.05), (0, y_offset + 0.345, -0.02), (0, y_offset + 0.315, -0.11), (0, y_offset + 0.225, -0.14)]
        if head_style == "knight":
            head_mb.add_curved_tube(crest_pts, [(0.022, 0.030), (0.026, 0.042), (0.024, 0.036), (0.014, 0.018)], MAT_ACCENT, segs=8)
        elif head_style == "charioteer":
            head_mb.add_box((0.026, 0.09, 0.19), (0, y_offset + 0.31, -0.02), (0.1, 0, 0), MAT_TRIM)
        else:
            # Soldier crisp finial spike
            head_mb.add_taper_tube((0, y_offset + 0.282, -0.005), (0, y_offset + 0.355, -0.015), 0.022, 0.022, 0.006, 0.006, MAT_TRIM, segs=8)
    elif head_style == "mahout":
        # Royal wrapped turban + small gem ornament
        head_mb.add_sphere((0, y_offset + 0.222, -0.004), (0.118, 0.072, 0.116), MAT_CLOTH, segs=12, rings=6)
        head_mb.add_taper_tube((0, y_offset + 0.205, 0.012), (0, y_offset + 0.242, -0.008), 0.118, 0.115, 0.100, 0.100, MAT_TRIM, segs=10)
        head_mb.add_sphere((0, y_offset + 0.238, 0.108), (0.020, 0.026, 0.014), MAT_GEM, segs=6, rings=4)
        head_mb.add_taper_tube((0, y_offset + 0.260, 0.095), (0, y_offset + 0.340, 0.055), 0.016, 0.012, 0.006, 0.005, MAT_ACCENT, segs=6)


def make_crown_node(style="king", y_offset=0.22):
    mb = MeshBuilder()
    if style == "king":
        # Tall regal multi-point golden crown + velvet cap + jewel
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.068, 0), 0.104, 0.104, 0.112, 0.112, MAT_TRIM, segs=12)
        mb.add_sphere((0, y_offset + 0.065, 0), (0.092, 0.062, 0.092), MAT_ACCENT, segs=10, rings=5)
        for i in range(6):
            a = 2.0 * math.pi * i / 6.0
            h = 0.135 if i % 2 == 0 else 0.095
            bx, bz = math.cos(a) * 0.102, math.sin(a) * 0.102
            mb.add_taper_tube((bx, y_offset + 0.055, bz), (bx * 1.12, y_offset + 0.055 + h, bz * 1.12), 0.022, 0.018, 0.007, 0.007, MAT_TRIM, segs=6)
        mb.add_sphere((0, y_offset + 0.135, 0), (0.022, 0.032, 0.022), MAT_GEM, segs=8, rings=4)
        mb.add_sphere((0, y_offset + 0.042, 0.108), (0.018, 0.022, 0.012), MAT_GEM, segs=6, rings=4)
    else:
        # Elegant slender queen tiara crown
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.042, 0), 0.098, 0.098, 0.104, 0.104, MAT_TRIM, segs=12)
        for i in range(5):
            a = -0.95 + 1.90 * (i / 4.0)
            h = 0.105 if i == 2 else (0.072 if i in (1, 3) else 0.052)
            bx, bz = math.sin(a) * 0.098, math.cos(a) * 0.098
            mb.add_taper_tube((bx, y_offset + 0.038, bz), (bx * 1.08, y_offset + 0.038 + h, bz * 1.08), 0.016, 0.014, 0.005, 0.005, MAT_TRIM, segs=6)
        mb.add_sphere((0, y_offset + 0.068, 0.106), (0.016, 0.022, 0.012), MAT_GEM, segs=6, rings=4)
    return NodeDef("CrownNode", (0, 0, 0), mesh=mb)


def build_human_leg(side, hip_y=0.90, armored=True):
    """Builds articulated human leg (thigh, knee cop, shin/greave, boot/foot)."""
    mb = MeshBuilder()
    # Pivot is at hip (0, 0, 0) in local coords!
    knee_y = -hip_y * 0.48
    ankle_y = -hip_y + 0.11
    boot_y = -hip_y
    # Thigh
    mb.add_taper_tube((0, 0.02, 0), (0, knee_y, 0.02), 0.088, 0.092, 0.068, 0.072, MAT_CLOTH, segs=10)
    # Knee cap
    mb.add_sphere((0, knee_y, 0.048), (0.056, 0.054, 0.046), MAT_ARMOR if armored else MAT_LEATHER, segs=8, rings=5)
    # Shin / greave
    mb.add_taper_tube((0, knee_y, 0.01), (0, ankle_y, -0.01), 0.066, 0.070, 0.048, 0.052, MAT_ARMOR if armored else MAT_LEATHER, segs=10)
    # Boot & foot pointing +Z
    mb.add_box((0.098, 0.095, 0.215), (0, boot_y + 0.048, 0.062), (0, 0, 0), MAT_LEATHER)
    mb.add_sphere((0, boot_y + 0.052, 0.155), (0.048, 0.044, 0.046), MAT_LEATHER, segs=8, rings=5)
    name = "LeftLeg" if side > 0 else "RightLeg"
    return NodeDef(name, (side * 0.118, hip_y, 0.0), mesh=mb)


def build_human_arm(side, shoulder_y=1.35, shoulder_x=0.255, with_weapon=None, with_shield=None):
    """Builds fitted pauldron, upper arm, elbow, forearm, hand + optional WeaponNode / ShieldPivot."""
    mb = MeshBuilder()
    # Fitted pauldron (adds ~0.04m, NOT giant sphere blobs!)
    mb.add_sphere((side * 0.02, 0.01, 0.0), (0.078, 0.064, 0.086), MAT_ARMOR, segs=8, rings=5)
    mb.add_taper_tube((side * 0.02, 0.01, 0.0), (side * 0.04, -0.05, 0.0), 0.076, 0.084, 0.082, 0.090, MAT_TRIM, segs=8)
    # Upper arm slightly angled outward
    elbow = (side * 0.045, -0.27, 0.02)
    mb.add_taper_tube((0, -0.02, 0), elbow, 0.058, 0.058, 0.048, 0.048, MAT_CLOTH, segs=8)
    # Elbow cop
    mb.add_sphere(elbow, (0.046, 0.046, 0.048), MAT_ARMOR, segs=8, rings=5)
    # Bent forearm forward toward +Z to grip weapon/shield naturally
    hand = (side * 0.025, -0.46, 0.18)
    mb.add_taper_tube(elbow, hand, 0.048, 0.048, 0.038, 0.040, MAT_ARMOR, segs=8)
    # Gauntlet fist
    mb.add_sphere(hand, (0.042, 0.042, 0.046), MAT_LEATHER, segs=8, rings=5)

    children = []
    if with_weapon:
        wmb = MeshBuilder()
        if with_weapon == "spear":
            # Vertical war spear held forward-up in hand (2.05m total)
            wmb.add_taper_tube((0, -0.82, -0.10), (0, 0.96, 0.24), 0.020, 0.020, 0.018, 0.018, MAT_WOOD, segs=8)
            wmb.add_taper_tube((0, 0.94, 0.235), (0, 1.03, 0.252), 0.028, 0.028, 0.024, 0.024, MAT_TRIM, segs=8)
            wmb.add_taper_tube((0, 1.02, 0.250), (0, 1.32, 0.305), 0.038, 0.012, 0.004, 0.003, MAT_METAL, segs=6, smooth=False)
            # Small pennant below spearhead
            wmb.add_box((0.008, 0.16, 0.09), (0, 0.87, 0.19), (-0.18, 0, 0), MAT_ACCENT)
        elif with_weapon in ("sword", "broadsword", "scimitar"):
            wlen = 0.86 if with_weapon == "broadsword" else 0.78
            bw = 0.042 if with_weapon == "broadsword" else 0.034
            # Grip + pommel
            wmb.add_taper_tube((0, -0.12, -0.02), (0, 0.08, 0.02), 0.020, 0.020, 0.022, 0.022, MAT_LEATHER, segs=8)
            wmb.add_sphere((0, -0.135, -0.024), (0.030, 0.028, 0.030), MAT_TRIM, segs=8, rings=5)
            # Crossguard
            wmb.add_box((0.18 if with_weapon == "broadsword" else 0.15, 0.028, 0.038), (0, 0.09, 0.025), (-0.28, 0, 0), MAT_TRIM)
            # Steel blade angled forward-up for fierce ready silhouette
            p_base = (0, 0.10, 0.03)
            p_tip = (0, 0.10 + wlen * 0.82, 0.03 + wlen * 0.56)
            wmb.add_taper_tube(p_base, p_tip, bw, 0.012, 0.005, 0.003, MAT_METAL, segs=6, smooth=False)
        children.append(NodeDef("WeaponNode", hand, mesh=wmb))

    if with_shield:
        smb = MeshBuilder()
        if with_shield == "round":
            # Compact body-scaled round shield (0.42m diameter, held on forearm)
            smb.add_taper_tube((0.03, 0, 0), (0.08, 0, 0), 0.21, 0.21, 0.19, 0.19, MAT_ARMOR, segs=12)
            smb.add_taper_tube((0.075, 0, 0), (0.092, 0, 0), 0.215, 0.215, 0.20, 0.20, MAT_TRIM, segs=12)
            smb.add_sphere((0.095, 0, 0), (0.042, 0.064, 0.064), MAT_TRIM, segs=8, rings=5)
            smb.add_sphere((0.118, 0, 0), (0.020, 0.028, 0.028), MAT_GEM, segs=6, rings=4)
        else:
            # Regal heater / kite shield (0.40m wide x 0.50m tall)
            smb.add_box((0.042, 0.36, 0.34), (0.05, -0.02, 0.03), (0, 0, 0), MAT_ARMOR)
            smb.add_taper_tube((0.05, -0.18, 0.03), (0.05, -0.36, 0.03), 0.022, 0.16, 0.018, 0.02, MAT_TRIM, segs=6, smooth=False)
            smb.add_box((0.052, 0.38, 0.04), (0.055, -0.02, 0.19), (0, 0, 0), MAT_TRIM)
            smb.add_box((0.052, 0.38, 0.04), (0.055, -0.02, -0.13), (0, 0, 0), MAT_TRIM)
            smb.add_sphere((0.078, -0.01, 0.03), (0.024, 0.044, 0.044), MAT_GEM, segs=6, rings=4)
        children.append(NodeDef("ShieldPivot", (side * 0.055, -0.39, 0.12), mesh=smb))

    name = "LeftArm" if side > 0 else "RightArm"
    return NodeDef(name, (side * shoulder_x, shoulder_y, 0.0), mesh=mb, children=children)


def add_human_torso(mb, y_pelvis=0.90, style="soldier"):
    """Sculpted athletic torso: pelvis, belt, mid-thigh tassets/battle-skirt, waist, broad chest."""
    # Pelvis / hips
    mb.add_taper_tube((0, y_pelvis - 0.04, 0), (0, y_pelvis + 0.12, 0), 0.185, 0.132, 0.158, 0.118, MAT_CLOTH, segs=10)
    # Waist belt & buckle
    mb.add_taper_tube((0, y_pelvis + 0.09, 0), (0, y_pelvis + 0.155, 0), 0.165, 0.126, 0.165, 0.126, MAT_LEATHER, segs=10)
    mb.add_box((0.075, 0.058, 0.040), (0, y_pelvis + 0.122, 0.132), (0, 0, 0), MAT_TRIM)

    # Short mid-thigh tassets / battle skirt (legs remain CLEARLY visible underneath!)
    if style == "queen":
        # Fitted royal armored battle skirt ending above the knees
        mb.add_taper_tube((0, y_pelvis - 0.28, 0), (0, y_pelvis + 0.08, 0), 0.255, 0.195, 0.172, 0.128, MAT_CLOTH, segs=12)
        mb.add_taper_tube((0, y_pelvis - 0.28, 0), (0, y_pelvis - 0.24, 0), 0.262, 0.200, 0.256, 0.196, MAT_TRIM, segs=12)
    else:
        # Layered hip/thigh armor tassets (open front/back gap so thighs read sharply!)
        for s in (-1, 1):
            mb.add_box((0.042, 0.22, 0.18), (s * 0.195, y_pelvis - 0.02, 0.0), (0, 0, -s * 0.14), MAT_ARMOR)
        mb.add_box((0.14, 0.19, 0.032), (0, y_pelvis - 0.01, 0.128), (-0.12, 0, 0), MAT_ACCENT)
        mb.add_box((0.14, 0.19, 0.032), (0, y_pelvis - 0.01, -0.128), (0.12, 0, 0), MAT_CLOTH)

    # Ribcage & broad cuirass chest
    chest_w_bot = 0.150 if style == "queen" else 0.165
    chest_w_top = 0.200 if style == "queen" else 0.228
    mb.add_taper_tube((0, y_pelvis + 0.14, 0), (0, y_pelvis + 0.48, 0.01), chest_w_bot, 0.118, chest_w_top, 0.142, MAT_ARMOR, segs=12)
    # Trim collar / gorget
    mb.add_taper_tube((0, y_pelvis + 0.45, 0.01), (0, y_pelvis + 0.505, 0.01), 0.142, 0.115, 0.105, 0.095, MAT_TRIM, segs=10)
    # Breastplate gem / emblem
    if style in ("king", "queen"):
        mb.add_sphere((0, y_pelvis + 0.34, 0.145), (0.032, 0.040, 0.024), MAT_GEM, segs=8, rings=4)
        # Royal cape / shoulder mantle ending at mid-thigh (NOT floor-length cone!)
        cape_pts = [
            (0, y_pelvis + 0.46, -0.11),
            (0, y_pelvis + 0.20, -0.19),
            (0, y_pelvis - 0.12, -0.25),
        ]
        if style == "king":
            cape_pts.append((0, y_pelvis - 0.32, -0.29))
        # Tapered draped mantle sheet
        rings = []
        for i, pt in enumerate(cape_pts):
            hw = 0.21 + i * 0.045
            rings.append([
                (pt[0]-hw, pt[1], pt[2]+0.03),
                (pt[0]-hw*0.4, pt[1], pt[2]-0.015),
                (pt[0]+hw*0.4, pt[1], pt[2]-0.015),
                (pt[0]+hw, pt[1], pt[2]+0.03),
                (pt[0]+hw*0.4, pt[1], pt[2]+0.01),
                (pt[0]-hw*0.4, pt[1], pt[2]+0.01),
            ])
        mb.add_loft(rings, MAT_ACCENT, smooth=True)
    elif style == "soldier":
        mb.add_box((0.08, 0.08, 0.030), (0, y_pelvis + 0.34, 0.140), (0, 0, 0), MAT_TRIM)


# =============================================================================
# 1. PAWN — Complete armored spearman (~1.72m)
# =============================================================================
def build_pawn():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.88, style="soldier")
    head_mb = MeshBuilder()
    add_human_head(head_mb, head_style="soldier", y_offset=0.0)
    head = NodeDef("HeadPivot", (0, 1.38, 0.0), mesh=head_mb)
    l_leg = build_human_leg( 1, hip_y=0.88, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.88, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.32, shoulder_x=0.25, with_shield="round")
    r_arm = build_human_arm(-1, shoulder_y=1.32, shoulder_x=0.25, with_weapon="spear")
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 2. QUEEN — Complete royal armored warrior queen (~1.96m, NO cone base!)
# =============================================================================
def build_queen():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.96, style="queen")
    head_mb = MeshBuilder()
    add_human_head(head_mb, head_style="queen", y_offset=0.0)
    crown = make_crown_node("queen", y_offset=0.22)
    head = NodeDef("HeadPivot", (0, 1.46, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=0.96, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.96, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.40, shoulder_x=0.235, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.40, shoulder_x=0.235, with_weapon="sword")
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 3. KING — Complete royal armored warrior king (~2.18m, NO robe cone!)
# =============================================================================
def build_king():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=1.02, style="king")
    head_mb = MeshBuilder()
    add_human_head(head_mb, head_style="king", y_offset=0.0)
    crown = make_crown_node("king", y_offset=0.225)
    head = NodeDef("HeadPivot", (0, 1.54, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=1.02, armored=True)
    r_leg = build_human_leg(-1, hip_y=1.02, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.48, shoulder_x=0.265, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.48, shoulder_x=0.265, with_weapon="broadsword")
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 4. KNIGHT — Real Warhorse + Seated Armored Rider with visible legs (~2.15m)
# =============================================================================
def build_horse_leg(name, hip_pos, is_front):
    mb = MeshBuilder()
    y_top = hip_pos[1]
    if is_front:
        # Forearm -> knee -> slender cannon -> fetlock -> hoof on y = 0
        knee = (0, -y_top * 0.44, 0.03)
        fet = (0, -y_top + 0.14, 0.02)
        mb.add_taper_tube((0, 0.06, 0), knee, 0.095, 0.105, 0.056, 0.062, MAT_MOUNT, segs=8)
        mb.add_sphere(knee, (0.058, 0.060, 0.062), MAT_MOUNT, segs=8, rings=5)
        mb.add_taper_tube(knee, fet, 0.048, 0.052, 0.038, 0.040, MAT_MOUNT, segs=8)
        mb.add_sphere(fet, (0.044, 0.040, 0.046), MAT_MOUNT, segs=6, rings=4)
        mb.add_taper_tube(fet, (0, -y_top + 0.005, 0.06), 0.040, 0.042, 0.058, 0.062, MAT_HOOF, segs=8)
    else:
        # Muscular haunch -> backward-angled hock -> cannon -> fetlock -> hoof on y = 0
        stifle = (0, -y_top * 0.30, 0.06)
        hock = (0, -y_top * 0.56, -0.14)
        fet = (0, -y_top + 0.14, -0.09)
        mb.add_taper_tube((0, 0.10, -0.02), stifle, 0.125, 0.145, 0.095, 0.108, MAT_MOUNT, segs=8)
        mb.add_taper_tube(stifle, hock, 0.088, 0.098, 0.054, 0.064, MAT_MOUNT, segs=8)
        mb.add_sphere(hock, (0.052, 0.058, 0.064), MAT_MOUNT, segs=8, rings=5)
        mb.add_taper_tube(hock, fet, 0.046, 0.050, 0.038, 0.040, MAT_MOUNT, segs=8)
        mb.add_sphere(fet, (0.044, 0.040, 0.046), MAT_MOUNT, segs=6, rings=4)
        mb.add_taper_tube(fet, (0, -y_top + 0.005, -0.04), 0.040, 0.042, 0.058, 0.062, MAT_HOOF, segs=8)
    return NodeDef(name, hip_pos, mesh=mb)


def build_knight():
    # MountPivot sits at horse belly/chest center (0, 0.96, 0)
    # Rider BodyRoot is a CHILD of MountPivot so the rider stays locked in the saddle when rearing/leaping!
    mount_y = 0.96
    h_mb = MeshBuilder()

    # Lofted equine barrel torso (rear croup -> flank -> barrel -> deep chest -> rounded front)
    def oval_ring(z, yc, rx, ry, segs=12):
        return [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]

    torso_rings = [
        oval_ring(-0.62, 0.12, 0.14, 0.15),
        oval_ring(-0.48, 0.13, 0.25, 0.24),
        oval_ring(-0.18, 0.08, 0.26, 0.25),
        oval_ring( 0.16, 0.09, 0.27, 0.27),
        oval_ring( 0.44, 0.14, 0.25, 0.26),
        oval_ring( 0.62, 0.16, 0.14, 0.15),
    ]
    h_mb.add_loft(torso_rings, MAT_MOUNT, smooth=True)

    # Arched tapering neck rising forward-up from withers
    neck_pts = [(0, 0.22, 0.36), (0, 0.40, 0.48), (0, 0.58, 0.58), (0, 0.72, 0.66)]
    neck_rad = [(0.16, 0.18), (0.14, 0.16), (0.115, 0.135), (0.092, 0.105)]
    h_mb.add_curved_tube(neck_pts, neck_rad, MAT_MOUNT, segs=10)

    # Flowing mane crest along back of neck
    mane_pts = [(0, 0.32, 0.27), (0, 0.49, 0.38), (0, 0.66, 0.49), (0, 0.78, 0.59)]
    mane_rad = [(0.032, 0.055), (0.036, 0.068), (0.034, 0.062), (0.024, 0.040)]
    h_mb.add_curved_tube(mane_pts, mane_rad, MAT_HAIR, segs=6)

    # Flowing horse tail hanging from rear dock
    tail_pts = [(0, 0.20, -0.58), (0, 0.08, -0.74), (0, -0.22, -0.82), (0, -0.54, -0.80), (0, -0.72, -0.74)]
    tail_rad = [(0.052, 0.052), (0.072, 0.064), (0.084, 0.066), (0.062, 0.048), (0.024, 0.022)]
    h_mb.add_curved_tube(tail_pts, tail_rad, MAT_HAIR, segs=8)

    # Thin saddle & subtle caparison cloth hugging torso (NO giant gold chest disc!)
    h_mb.add_taper_tube((0, 0.09, -0.24), (0, 0.09, 0.22), 0.282, 0.270, 0.282, 0.270, MAT_ACCENT, segs=12)
    h_mb.add_box((0.36, 0.08, 0.42), (0, 0.35, -0.02), (0, 0, 0), MAT_LEATHER)
    # Leather stirrup straps
    for s in (-1, 1):
        h_mb.add_taper_tube((s * 0.27, 0.28, 0.02), (s * 0.30, -0.10, 0.09), 0.014, 0.014, 0.014, 0.014, MAT_LEATHER, segs=6)
    # Leather breast strap + small medallion (0.14m diameter)
    h_mb.add_taper_tube((0, 0.16, 0.53), (0, 0.16, 0.59), 0.18, 0.04, 0.16, 0.04, MAT_LEATHER, segs=10)
    h_mb.add_sphere((0, 0.16, 0.62), (0.068, 0.068, 0.026), MAT_TRIM, segs=8, rings=4)

    # MountHead — true elongated equine wedge skull angled ~42° forward-down!
    mh_mb = MeshBuilder()
    # Skull base / cheeks
    mh_mb.add_sphere((0, 0.02, 0.08), (0.105, 0.112, 0.145), MAT_MOUNT, segs=10, rings=6)
    # Tapered wedge bridge -> narrow muzzle pointing forward-down
    mh_mb.add_taper_tube((0, 0.03, 0.10), (0, -0.14, 0.39), 0.092, 0.102, 0.056, 0.064, MAT_MOUNT, segs=10)
    # Nostrils + muzzle tip
    mh_mb.add_sphere((0, -0.14, 0.40), (0.060, 0.054, 0.056), MAT_MOUNT, segs=8, rings=5)
    # Dark glossy equine eyes on both sides
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.092, 0.042, 0.155), (0.018, 0.024, 0.024), MAT_IRIS, segs=6, rings=4)
        # Pointed upright ears!
        mh_mb.add_taper_tube((s * 0.055, 0.10, 0.02), (s * 0.072, 0.27, 0.05), 0.030, 0.024, 0.008, 0.008, MAT_MOUNT, segs=6)
    # Forelock tuft
    mh_mb.add_taper_tube((0, 0.12, 0.09), (0, 0.06, 0.22), 0.032, 0.018, 0.010, 0.008, MAT_HAIR, segs=6)
    # Subtle leather bridle band
    mh_mb.add_taper_tube((0, -0.07, 0.27), (0, -0.11, 0.34), 0.076, 0.082, 0.072, 0.078, MAT_TRIM, segs=8)
    mount_head = NodeDef("MountHead", (0, 0.72, 0.64), mesh=mh_mb)

    # 4 jointed legs resting accurately on ground plane (y = 0 -> local -0.96)
    leg_fl = build_horse_leg("MountLeg_FL", ( 0.175, -0.06,  0.39), True)
    leg_fr = build_horse_leg("MountLeg_FR", (-0.175, -0.06,  0.39), True)
    leg_bl = build_horse_leg("MountLeg_BL", ( 0.185, -0.04, -0.40), False)
    leg_br = build_horse_leg("MountLeg_BR", (-0.185, -0.04, -0.40), False)
    for leg in (leg_fl, leg_fr):
        leg_mb = MeshBuilder()
        y_top = 0.90
        knee = (0, -y_top * 0.44, 0.03)
        fet = (0, -y_top + 0.12, 0.02)
        leg_mb.add_taper_tube((0, 0.06, 0), knee, 0.088, 0.098, 0.052, 0.058, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(knee, (0.055, 0.056, 0.058), MAT_MOUNT, segs=8, rings=5)
        leg_mb.add_taper_tube(knee, fet, 0.044, 0.048, 0.036, 0.038, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(fet, (0.042, 0.038, 0.044), MAT_MOUNT, segs=6, rings=4)
        leg_mb.add_taper_tube(fet, (0, -y_top, 0.05), 0.038, 0.040, 0.056, 0.060, MAT_HOOF, segs=8)
        leg.mesh = leg_mb
    for leg in (leg_bl, leg_br):
        leg_mb = MeshBuilder()
        y_top = 0.92
        stifle = (0, -y_top * 0.30, 0.06)
        hock = (0, -y_top * 0.56, -0.14)
        fet = (0, -y_top + 0.12, -0.09)
        leg_mb.add_taper_tube((0, 0.10, -0.02), stifle, 0.118, 0.136, 0.090, 0.102, MAT_MOUNT, segs=8)
        leg_mb.add_taper_tube(stifle, hock, 0.084, 0.094, 0.052, 0.062, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(hock, (0.050, 0.055, 0.062), MAT_MOUNT, segs=8, rings=5)
        leg_mb.add_taper_tube(hock, fet, 0.044, 0.048, 0.036, 0.038, MAT_MOUNT, segs=8)
        leg_mb.add_sphere(fet, (0.042, 0.038, 0.044), MAT_MOUNT, segs=6, rings=4)
        leg_mb.add_taper_tube(fet, (0, -y_top, -0.04), 0.038, 0.040, 0.056, 0.060, MAT_HOOF, segs=8)
        leg.mesh = leg_mb

    # Seated armored cavalry rider — thighs, knees, shins, boots clearly visible astride horse!
    r_mb = MeshBuilder()
    add_human_torso(r_mb, y_pelvis=0.04, style="knight")
    for s in (-1, 1):
        knee = (s * 0.29, -0.14, 0.22)
        ankle = (s * 0.30, -0.44, 0.08)
        r_mb.add_taper_tube((s * 0.15, 0.04, 0.0), knee, 0.082, 0.082, 0.064, 0.064, MAT_CLOTH, segs=8)
        r_mb.add_sphere(knee, (0.054, 0.054, 0.054), MAT_ARMOR, segs=8, rings=5)
        r_mb.add_taper_tube(knee, ankle, 0.060, 0.062, 0.046, 0.048, MAT_ARMOR, segs=8)
        r_mb.add_box((0.09, 0.085, 0.19), (s * 0.30, -0.46, 0.14), (0, 0, 0), MAT_LEATHER)

    r_head_mb = MeshBuilder()
    add_human_head(r_head_mb, head_style="knight", y_offset=0.0)
    r_head = NodeDef("HeadPivot", (0, 0.54, 0.01), mesh=r_head_mb)
    r_larm = build_human_arm( 1, shoulder_y=0.47, shoulder_x=0.245, with_shield="heater")
    r_rarm = build_human_arm(-1, shoulder_y=0.47, shoulder_x=0.245, with_weapon="sword")
    rider = NodeDef("BodyRoot", (0, 0.36, -0.02), mesh=r_mb, children=[r_head, r_larm, r_rarm])

    mount_pivot = NodeDef(
        "MountPivot", (0, mount_y, 0), mesh=h_mb,
        children=[mount_head, leg_fl, leg_fr, leg_bl, leg_br, rider]
    )
    return mount_pivot


# =============================================================================
# 5. BISHOP — Real War Elephant + Open Howdah + Seated Commander (~2.25m)
# =============================================================================
def build_bishop():
    mount_y = 0.84
    e_mb = MeshBuilder()

    def oval_ring(z, yc, rx, ry, segs=12):
        return [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]

    # Broad elephant barrel with high shoulders and sloped rump
    body_rings = [
        oval_ring(-0.70, 0.04, 0.18, 0.20),
        oval_ring(-0.54, 0.10, 0.38, 0.35),
        oval_ring(-0.18, 0.14, 0.45, 0.42),
        oval_ring( 0.22, 0.18, 0.46, 0.44),
        oval_ring( 0.56, 0.16, 0.39, 0.38),
        oval_ring( 0.70, 0.12, 0.21, 0.21),
    ]
    e_mb.add_loft(body_rings, MAT_MOUNT, smooth=True)
    # Small tufted tail
    e_mb.add_curved_tube([(0, 0.10, -0.68), (0, -0.18, -0.80), (0, -0.40, -0.78)],
                         [(0.042, 0.042), (0.030, 0.030), (0.046, 0.038)], MAT_MOUNT, segs=6)

    # Ornate draped caparison saddle blanket
    e_mb.add_taper_tube((0, 0.20, -0.34), (0, 0.20, 0.28), 0.485, 0.41, 0.495, 0.41, MAT_ACCENT, segs=12)
    e_mb.add_taper_tube((0, 0.18, -0.35), (0, 0.18, -0.28), 0.495, 0.42, 0.495, 0.42, MAT_TRIM, segs=12)
    e_mb.add_taper_tube((0, 0.18,  0.23), (0, 0.18,  0.30), 0.502, 0.42, 0.502, 0.42, MAT_TRIM, segs=12)

    # Open low-railed wooden howdah (4 corner posts + low rails, NO dark box hiding rider!)
    hw_y = 0.52
    e_mb.add_box((0.64, 0.06, 0.60), (0, hw_y, -0.02), (0, 0, 0), MAT_WOOD)
    for sx in (-1, 1):
        for sz in (-1, 1):
            e_mb.add_taper_tube((sx * 0.28, hw_y + 0.02, -0.02 + sz * 0.26),
                                (sx * 0.28, hw_y + 0.28, -0.02 + sz * 0.26),
                                0.030, 0.030, 0.026, 0.026, MAT_TRIM, segs=6)
    e_mb.add_box((0.60, 0.045, 0.045), (0, hw_y + 0.24, -0.28), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.045, 0.045, 0.54), ( 0.28, hw_y + 0.24, -0.02), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.045, 0.045, 0.54), (-0.28, hw_y + 0.24, -0.02), (0, 0, 0), MAT_TRIM)

    # Domed elephant head + large scalloped fan ears + curved ivory tusks
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.04, 0.14), (0.30, 0.30, 0.27), MAT_MOUNT, segs=12, rings=8)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.12, 0.15, 0.22), (0.13, 0.12, 0.13), MAT_MOUNT, segs=8, rings=5)
        mh_mb.add_sphere((s * 0.23, 0.06, 0.26), (0.026, 0.026, 0.026), MAT_IRIS, segs=6, rings=4)
        mh_mb.add_sphere((s * 0.40, 0.07, -0.04), (0.26, 0.32, 0.050), MAT_MOUNT, segs=10, rings=6, rot=(0.08, -s * 0.38, -s * 0.14))
        tusk_pts = [
            (s * 0.15, -0.14, 0.25),
            (s * 0.21, -0.22, 0.45),
            (s * 0.23, -0.16, 0.67),
            (s * 0.19, -0.02, 0.83),
        ]
        tusk_rad = [(0.055, 0.050), (0.046, 0.040), (0.030, 0.026), (0.010, 0.010)]
        mh_mb.add_curved_tube(tusk_pts, tusk_rad, MAT_IVORY, segs=8)
    mh_mb.add_sphere((0, 0.18, 0.37), (0.090, 0.110, 0.030), MAT_TRIM, segs=8, rings=5)
    mh_mb.add_sphere((0, 0.18, 0.40), (0.030, 0.038, 0.016), MAT_GEM, segs=6, rings=4)

    # S-curved tapered trunk child of MountHead
    tk_mb = MeshBuilder()
    trunk_pts = [
        (0,  0.00, 0.00),
        (0, -0.18, 0.16),
        (0, -0.40, 0.23),
        (0, -0.62, 0.18),
        (0, -0.74, 0.26),
    ]
    trunk_rad = [(0.112, 0.106), (0.088, 0.084), (0.070, 0.066), (0.054, 0.052), (0.042, 0.040)]
    tk_mb.add_curved_tube(trunk_pts, trunk_rad, MAT_MOUNT, segs=8)
    trunk = NodeDef("TrunkPivot", (0, -0.06, 0.35), mesh=tk_mb)
    mount_head = NodeDef("MountHead", (0, 0.20, 0.55), mesh=mh_mb, children=[trunk])

    # 4 thick pillar legs with rounded feet & sculpted toenails strictly resting at y = 0
    leg_nodes = []
    for name, lx, lz in [
        ("MountLeg_FL",  0.28,  0.34),
        ("MountLeg_FR", -0.28,  0.34),
        ("MountLeg_BL",  0.28, -0.38),
        ("MountLeg_BR", -0.28, -0.38),
    ]:
        lmb = MeshBuilder()
        lmb.add_taper_tube((0, 0.06, 0), (0, -mount_y + 0.08, 0), 0.148, 0.158, 0.122, 0.128, MAT_MOUNT, segs=10)
        lmb.add_taper_tube((0, -mount_y + 0.09, 0), (0, -mount_y, 0.02), 0.130, 0.136, 0.148, 0.156, MAT_MOUNT, segs=10)
        for ti in (-1, 0, 1):
            lmb.add_sphere((ti * 0.062, -mount_y + 0.03, 0.146), (0.030, 0.026, 0.024), MAT_IVORY, segs=6, rings=4)
        leg_nodes.append(NodeDef(name, (lx, 0.0, lz), mesh=lmb))

    # Visible seated mahout / war commander inside open howdah (top of turban ~2.22m!)
    c_mb = MeshBuilder()
    add_human_torso(c_mb, y_pelvis=-0.04, style="soldier")
    c_head_mb = MeshBuilder()
    add_human_head(c_head_mb, head_style="mahout", y_offset=0.0)
    c_head = NodeDef("HeadPivot", (0, 0.46, 0.01), mesh=c_head_mb)
    c_larm = build_human_arm( 1, shoulder_y=0.39, shoulder_x=0.235, with_shield="round")
    c_rarm = build_human_arm(-1, shoulder_y=0.39, shoulder_x=0.235, with_weapon="spear")
    commander = NodeDef("BodyRoot", (0, hw_y + 0.08, -0.02), mesh=c_mb, children=[c_head, c_larm, c_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=e_mb, children=[mount_head, *leg_nodes, commander])


# =============================================================================
# 6. ROOK — Real Open Two-Wheeled War Chariot + Standing Driver (~2.30m)
# =============================================================================
def build_chariot_wheel(name, x_pos, radius=0.46):
    mb = MeshBuilder()
    # Continuous tangent rim built directly from segment endpoints (ZERO sunburst bug!)
    segs = 16
    wood_r = radius - 0.025
    iron_r = radius + 0.008
    for i in range(segs):
        a0 = 2.0 * math.pi * i / segs
        a1 = 2.0 * math.pi * (i + 1) / segs
        p0 = (0.0, math.sin(a0) * wood_r, math.cos(a0) * wood_r)
        p1 = (0.0, math.sin(a1) * wood_r, math.cos(a1) * wood_r)
        mb.add_taper_tube(p0, p1, 0.044, 0.036, 0.044, 0.036, MAT_WOOD, segs=6, smooth=False)
        q0 = (0.0, math.sin(a0) * iron_r, math.cos(a0) * iron_r)
        q1 = (0.0, math.sin(a1) * iron_r, math.cos(a1) * iron_r)
        mb.add_taper_tube(q0, q1, 0.038, 0.016, 0.038, 0.016, MAT_METAL, segs=6, smooth=False)
    # 12 spokes
    for i in range(12):
        a = 2.0 * math.pi * i / 12.0
        p1 = (0.0, math.sin(a) * (wood_r - 0.01), math.cos(a) * (wood_r - 0.01))
        mb.add_taper_tube((0.0, 0.0, 0.0), p1, 0.022, 0.022, 0.018, 0.018, MAT_WOOD, segs=6)
    # Bronze hub cap
    mb.add_taper_tube((-0.09, 0.0, 0.0), (0.09, 0.0, 0.0), 0.088, 0.088, 0.074, 0.074, MAT_TRIM, segs=10)
    return NodeDef(name, (x_pos, radius + 0.02, 0.0), mesh=mb)


def build_rook():
    c_mb = MeshBuilder()
    deck_y = 0.44
    # Rectangular open chariot deck (1.06m wide x 0.84m deep)
    c_mb.add_box((1.06, 0.09, 0.84), (0, deck_y, 0.0), (0, 0, 0), MAT_WOOD)
    # Cross axle beneath deck connecting both outside wheels
    c_mb.add_taper_tube((-0.74, deck_y + 0.04, 0.0), (0.74, deck_y + 0.04, 0.0), 0.055, 0.055, 0.055, 0.055, MAT_ARMOR, segs=8)
    # Front waist-height breastwork panel (curved-bevel look using 3 panels)
    c_mb.add_box((0.74, 0.56, 0.07), (0, deck_y + 0.30, 0.40), (0, 0, 0), MAT_ARMOR)
    c_mb.add_box((0.24, 0.56, 0.07), ( 0.43, deck_y + 0.30, 0.33), (0,  0.55, 0), MAT_ARMOR)
    c_mb.add_box((0.24, 0.56, 0.07), (-0.43, deck_y + 0.30, 0.33), (0, -0.55, 0), MAT_ARMOR)
    # Brass front rail trim
    c_mb.add_box((0.78, 0.06, 0.09), (0, deck_y + 0.58, 0.40), (0, 0, 0), MAT_TRIM)
    # Small lion/emblem boss on front panel
    c_mb.add_sphere((0, deck_y + 0.32, 0.45), (0.11, 0.11, 0.04), MAT_TRIM, segs=10, rings=5)
    # Low hip-height side panels (OPEN at the back so charioteer's full legs are visible!)
    for s in (-1, 1):
        c_mb.add_box((0.06, 0.44, 0.68), (s * 0.50, deck_y + 0.24, -0.04), (0, 0, 0), MAT_WOOD)
        c_mb.add_box((0.08, 0.055, 0.72), (s * 0.50, deck_y + 0.47, -0.04), (0, 0, 0), MAT_TRIM)
        c_mb.add_taper_tube((s * 0.50, deck_y + 0.04, -0.38), (s * 0.50, deck_y + 0.50, -0.38), 0.032, 0.032, 0.028, 0.028, MAT_TRIM, segs=6)

    # Forward draft pole + crossbar yoke
    c_mb.add_taper_tube((0, deck_y, 0.42), (0, deck_y + 0.12, 1.38), 0.044, 0.044, 0.034, 0.034, MAT_WOOD, segs=8)
    c_mb.add_taper_tube((-0.44, deck_y + 0.12, 1.34), (0.44, deck_y + 0.12, 1.34), 0.030, 0.030, 0.030, 0.030, MAT_TRIM, segs=6)

    # Tall rear corner banner pole
    pole_x, pole_z = -0.42, -0.36
    c_mb.add_taper_tube((pole_x, deck_y + 0.04, pole_z), (pole_x, 2.28, pole_z), 0.024, 0.024, 0.018, 0.018, MAT_WOOD, segs=8)
    c_mb.add_sphere((pole_x, 2.31, pole_z), (0.042, 0.055, 0.042), MAT_TRIM, segs=8, rings=5)

    # Separate UV-mapped tiger banner cloth node
    b_mb = MeshBuilder(use_uv_material=True)
    b_mb.add_uv_quad_banner(0.0, 0.0, 0.0, 0.58, 0.72, MAT_BANNER)
    banner = NodeDef("BannerCloth", (pole_x, 2.18, pole_z), mesh=b_mb)

    # Standing charioteer inside the open car (feet on deck at y = deck_y + 0.04 = 0.48)
    d_y = deck_y + 0.04
    add_human_torso(c_mb, y_pelvis=d_y + 0.88, style="soldier")
    d_head_mb = MeshBuilder()
    add_human_head(d_head_mb, head_style="charioteer", y_offset=0.0)
    d_head = NodeDef("HeadPivot", (0, d_y + 1.38, 0.0), mesh=d_head_mb)
    d_lleg = build_human_leg( 1, hip_y=0.88, armored=True)
    d_lleg.pos = ( 0.125, d_y + 0.88, 0.0)
    d_rleg = build_human_leg(-1, hip_y=0.88, armored=True)
    d_rleg.pos = (-0.125, d_y + 0.88, 0.0)
    d_larm = build_human_arm( 1, shoulder_y=d_y + 1.32, shoulder_x=0.25, with_shield="round")
    d_rarm = build_human_arm(-1, shoulder_y=d_y + 1.32, shoulder_x=0.25, with_weapon="spear")

    wheel_l = build_chariot_wheel("Wheel_L",  0.65, radius=0.46)
    wheel_r = build_chariot_wheel("Wheel_R", -0.65, radius=0.46)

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
