#!/usr/bin/env python3
"""
Chola vs Pandiyan Royal Battlefield — High-Craft Anatomical GLB Sculptor.

Generates 6 smooth-shaded, multi-material, rig-compatible GLB files into:
  web/public/assets/models/{pawn,knight,bishop,rook,queen,king}.glb

Key fixes over previous version:
1. TRUE ROYAL SCALE hierarchy (matching board square size = 2.0m):
   - Pawn (Infantry Spearman / Velaikkarar):      ~1.58m tall
   - Queen (Warrior Empress / Arasi):             ~1.96m tall
   - King (Supreme Monarch / Rajaraja/Pandiyan):  ~2.24m tall
   - Knight (Marwari Warhorse + Armored Lancer):  ~2.56m tall (horse withers 1.24m)
   - Rook (Royal Chariot + COLOR-MATCHED HORSE!): ~2.42m tall (chariot + pulling horse!)
   - Bishop (MASSIVE Asian War Elephant!):        ~3.08m tall (elephant back 1.98m,
     CLEARLY towering over every human, horse, and king on the board!)
2. ROOK (Chariot) now includes a FULL sculpted pulling WARHORSE hitched with wooden
   harness shafts, brass yoke, and collar! Uses Mat_Mount so White (Chola) gets a
   WHITE royal warhorse and Black (Pandiyan) gets a BLACK royal warhorse automatically!
3. ELEPHANT completely re-sculpted from scratch: towering arched Asian elephant profile,
   sloped hind quarters, broad ribcage, muscular high shoulders, sculpted twin-domed
   skull with temple forehead depression, HUGE curved fan-shaped Asian ears (NOT tiny
   mouse discs!), wrinkled columnar pillar legs with bent knee/ankle & ivory toenails,
   thick muscular tapered S-trunk, sweeping banded war tusks, ornate golden forehead
   nettipattam, velvet fringed caparison, and carved temple howdah pavilion!
4. Authentic South Indian Chola / Pandiyan royal silhouettes: pleated veshti/dhoti
   war-skirts, crimson angavastram sashes, bronze haram chest necklaces & medallions,
   fitted layered pauldrons (no bulbous yellow football pads!), conical kirita/makuta
   royal crowns, leaf-bladed Vel spears, round bossed kedayam shields, and curved swords.
5. Auto-verified outward winding (bad_winding=0) & cavity AO vertex colors (no_color=0).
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
        st = steps_per_seg if i < n - 2 else steps_per_seg + 1
        for k in range(st):
            if i < n - 2 and k == st:
                continue
            t = k / float(steps_per_seg)
            px = _cr(p0[0], p1[0], p2[0], p3[0], t)
            py = _cr(p0[1], p1[1], p2[1], p3[1], t)
            pz = _cr(p0[2], p1[2], p2[2], p3[2], t)
            rx = max(0.004, _cr(r0[0], r1[0], r2[0], r3[0], t))
            rz = max(0.004, _cr(r0[1], r1[1], r2[1], r3[1], t))
            out_p.append((px, py, pz))
            out_r.append((rx, rz))
    return out_p, out_r


def sample_ring_profiles(profiles, steps_per_seg=2):
    n = len(profiles)
    if n < 3:
        return list(profiles)
    out = []
    for i in range(n - 1):
        a = profiles[max(0, i - 1)]
        b = profiles[i]
        c = profiles[i + 1]
        d = profiles[min(n - 1, i + 2)]
        st = steps_per_seg if i < n - 2 else steps_per_seg + 1
        for k in range(st):
            t = k / float(steps_per_seg)
            out.append(tuple(_cr(a[j], b[j], c[j], d[j], t) for j in range(len(a))))
    return out


class MeshBuilder:
    def __init__(self):
        self.buckets = {}

    def _bucket(self, mat_id):
        b = self.buckets.get(mat_id)
        if b is None:
            b = {"pos": [], "nrm": [], "col": [], "uv": [], "idx": []}
            self.buckets[mat_id] = b
        return b

    def _push_tri(self, p0, p1, p2, n0, n1, n2, mat_id, ao0=1.0, ao1=1.0, ao2=1.0,
                  uv0=(0.0, 0.0), uv1=(0.0, 0.0), uv2=(0.0, 0.0)):
        fn = v_cross(v_sub(p1, p0), v_sub(p2, p0))
        if v_len(fn) < 1e-10:
            return
        avg_n = (n0[0]+n1[0]+n2[0], n0[1]+n1[1]+n2[1], n0[2]+n1[2]+n2[2])
        if v_dot(fn, avg_n) < 0.0:
            p1, p2 = p2, p1
            n1, n2 = n2, n1
            ao1, ao2 = ao2, ao1
            uv1, uv2 = uv2, uv1
        b = self._bucket(mat_id)
        base = len(b["pos"])
        b["pos"].extend([p0, p1, p2])
        b["nrm"].extend([v_norm(n0), v_norm(n1), v_norm(n2)])
        b["col"].extend([(ao0, ao0, ao0, 1.0), (ao1, ao1, ao1, 1.0), (ao2, ao2, ao2, 1.0)])
        b["uv"].extend([uv0, uv1, uv2])
        b["idx"].extend([base, base + 1, base + 2])

    def _push_quad(self, p0, p1, p2, p3, n0, n1, n2, n3, mat_id,
                   ao0=1.0, ao1=1.0, ao2=1.0, ao3=1.0,
                   uv0=(0.0, 0.0), uv1=(1.0, 0.0), uv2=(1.0, 1.0), uv3=(0.0, 1.0)):
        self._push_tri(p0, p1, p2, n0, n1, n2, mat_id, ao0, ao1, ao2, uv0, uv1, uv2)
        self._push_tri(p0, p2, p3, n0, n2, n3, mat_id, ao0, ao2, ao3, uv0, uv2, uv3)

    def transform(self, tx=0.0, ty=0.0, tz=0.0, rx=0.0, ry=0.0, rz=0.0, sx=1.0, sy=1.0, sz=1.0):
        for b in self.buckets.values():
            new_pos, new_nrm = [], []
            for p, n in zip(b["pos"], b["nrm"]):
                sp = (p[0]*sx, p[1]*sy, p[2]*sz)
                rp = rot_xyz(sp, rx, ry, rz)
                new_pos.append((rp[0]+tx, rp[1]+ty, rp[2]+tz))
                sn = (n[0]/sx if sx else n[0], n[1]/sy if sy else n[1], n[2]/sz if sz else n[2])
                new_nrm.append(v_norm(rot_xyz(sn, rx, ry, rz)))
            b["pos"] = new_pos
            b["nrm"] = new_nrm

    def merge(self, other, tx=0.0, ty=0.0, tz=0.0, rx=0.0, ry=0.0, rz=0.0, sc=1.0):
        for mat_id, ob in other.buckets.items():
            db = self._bucket(mat_id)
            base = len(db["pos"])
            for p, n, c, u in zip(ob["pos"], ob["nrm"], ob["col"], ob["uv"]):
                rp = rot_xyz((p[0]*sc, p[1]*sc, p[2]*sc), rx, ry, rz)
                db["pos"].append((rp[0]+tx, rp[1]+ty, rp[2]+tz))
                db["nrm"].append(v_norm(rot_xyz(n, rx, ry, rz)))
                db["col"].append(c)
                db["uv"].append(u)
            for idx in ob["idx"]:
                db["idx"].append(base + idx)

    def add_sphere(self, center, radii, mat_id, segs=16, rings=10, rot=(0.0, 0.0, 0.0), ao_top=1.0, ao_bot=0.72):
        cx, cy, cz = center
        rx, ry, rz = radii
        grid = []
        nrm_grid = []
        ao_grid = []
        for r in range(rings + 1):
            v = r / rings
            phi = v * math.pi
            sp, cp = math.sin(phi), math.cos(phi)
            row_p, row_n, row_a = [], [], []
            for s in range(segs):
                th = (s / segs) * 2.0 * math.pi
                lx, ly, lz = sp * math.cos(th), cp, sp * math.sin(th)
                p = rot_xyz((lx * rx, ly * ry, lz * rz), *rot)
                n = v_norm(rot_xyz((lx / max(rx, 1e-5), ly / max(ry, 1e-5), lz / max(rz, 1e-5)), *rot))
                row_p.append((cx + p[0], cy + p[1], cz + p[2]))
                row_n.append(n)
                row_a.append(ao_bot + (ao_top - ao_bot) * (0.5 + 0.5 * ly))
            grid.append(row_p)
            nrm_grid.append(row_n)
            ao_grid.append(row_a)
        for r in range(rings):
            for s in range(segs):
                sn = (s + 1) % segs
                p0, p1, p2, p3 = grid[r][s], grid[r][sn], grid[r+1][sn], grid[r+1][s]
                n0, n1, n2, n3 = nrm_grid[r][s], nrm_grid[r][sn], nrm_grid[r+1][sn], nrm_grid[r+1][s]
                a0, a1, a2, a3 = ao_grid[r][s], ao_grid[r][sn], ao_grid[r+1][sn], ao_grid[r+1][s]
                if r > 0:
                    self._push_tri(p0, p2, p1, n0, n2, n1, mat_id, a0, a2, a1)
                if r < rings - 1:
                    self._push_tri(p0, p3, p2, n0, n3, n2, mat_id, a0, a3, a2)

    def add_box(self, size, center, rot=(0.0, 0.0, 0.0), mat_id=MAT_ARMOR, ao=0.92):
        hx, hy, hz = size[0]*0.5, size[1]*0.5, size[2]*0.5
        cx, cy, cz = center
        faces = [
            ((1,0,0),  [(hx,-hy,-hz),(hx,hy,-hz),(hx,hy,hz),(hx,-hy,hz)]),
            ((-1,0,0), [(-hx,-hy,hz),(-hx,hy,hz),(-hx,hy,-hz),(-hx,-hy,-hz)]),
            ((0,1,0),  [(-hx,hy,hz),(hx,hy,hz),(hx,hy,-hz),(-hx,hy,-hz)]),
            ((0,-1,0), [(-hx,-hy,-hz),(hx,-hy,-hz),(hx,-hy,hz),(-hx,-hy,hz)]),
            ((0,0,1),  [(-hx,-hy,hz),(hx,-hy,hz),(hx,hy,hz),(-hx,hy,hz)]),
            ((0,0,-1), [(hx,-hy,-hz),(-hx,-hy,-hz),(-hx,hy,-hz),(hx,hy,-hz)]),
        ]
        for ln, verts in faces:
            rn = v_norm(rot_xyz(ln, *rot))
            pts = [v_add((cx, cy, cz), rot_xyz(v, *rot)) for v in verts]
            f_ao = ao * (1.03 if rn[1] > 0.4 else (0.78 if rn[1] < -0.4 else 0.94))
            f_ao = min(1.0, f_ao)
            self._push_quad(pts[0], pts[1], pts[2], pts[3], rn, rn, rn, rn, mat_id, f_ao, f_ao, f_ao, f_ao)

    def _frame_from_tangent(self, tangent, prev_ref=None):
        t = v_norm(tangent)
        if prev_ref is None:
            ref = (1.0, 0.0, 0.0) if abs(t[0]) < 0.85 else (0.0, 0.0, 1.0)
        else:
            dot = v_dot(prev_ref, t)
            proj = v_sub(prev_ref, v_mul(t, dot))
            ref = v_norm(proj) if v_len(proj) > 1e-4 else ((1.0, 0.0, 0.0) if abs(t[0]) < 0.85 else (0.0, 0.0, 1.0))
        b = v_norm(v_cross(t, ref))
        ref = v_norm(v_cross(b, t))
        return ref, b, t

    def add_taper_tube(self, p0, p1, r0x, r0z, r1x, r1z, mat_id, segs=12, cap=True, smooth=True):
        axis = v_sub(p1, p0)
        if v_len(axis) < 1e-6:
            return
        u, b, t = self._frame_from_tangent(axis)
        ring0, ring1, nrms = [], [], []
        for i in range(segs):
            a = 2.0 * math.pi * i / segs
            ca, sa = math.cos(a), math.sin(a)
            d0 = v_add(v_mul(u, ca * r0x), v_mul(b, sa * r0z))
            d1 = v_add(v_mul(u, ca * r1x), v_mul(b, sa * r1z))
            ring0.append(v_add(p0, d0))
            ring1.append(v_add(p1, d1))
            nrms.append(v_norm(v_add(v_mul(u, ca / max(r0x, 1e-4)), v_mul(b, sa / max(r0z, 1e-4)))))
        for i in range(segs):
            j = (i + 1) % segs
            if smooth:
                self._push_quad(ring0[i], ring0[j], ring1[j], ring1[i], nrms[i], nrms[j], nrms[j], nrms[i], mat_id, 0.85, 0.85, 0.98, 0.98)
            else:
                fn = v_norm(v_cross(v_sub(ring0[j], ring0[i]), v_sub(ring1[i], ring0[i])))
                self._push_quad(ring0[i], ring0[j], ring1[j], ring1[i], fn, fn, fn, fn, mat_id, 0.86, 0.86, 0.98, 0.98)
        if cap:
            nt0 = v_mul(t, -1.0)
            for i in range(segs):
                j = (i + 1) % segs
                self._push_tri(p0, ring0[j], ring0[i], nt0, nt0, nt0, mat_id, 0.72, 0.76, 0.76)
                self._push_tri(p1, ring1[i], ring1[j], t, t, t, mat_id, 0.94, 0.96, 0.96)

    def add_curved_tube(self, pts, rads, mat_id, segs=12, subdivide=2, cap=True, wrinkle_amp=0.0, wrinkle_freq=6.0):
        sp, sr = sample_catmull_rom(pts, rads, steps_per_seg=subdivide)
        m = len(sp)
        rings, nrm_rings = [], []
        prev_u = None
        for idx in range(m):
            if idx == 0:
                tan = v_sub(sp[1], sp[0])
            elif idx == m - 1:
                tan = v_sub(sp[-1], sp[-2])
            else:
                tan = v_sub(sp[idx + 1], sp[idx - 1])
            u, b, _ = self._frame_from_tangent(tan, prev_u)
            prev_u = u
            w = 1.0 + (math.sin(idx / max(1, m - 1) * math.pi * wrinkle_freq) * wrinkle_amp if wrinkle_amp else 0.0)
            rx, rz = sr[idx][0] * w, sr[idx][1] * w
            ring, nr = [], []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ca, sa = math.cos(a), math.sin(a)
                ring.append(v_add(sp[idx], v_add(v_mul(u, ca * rx), v_mul(b, sa * rz))))
                nr.append(v_norm(v_add(v_mul(u, ca / max(rx, 1e-4)), v_mul(b, sa / max(rz, 1e-4)))))
            rings.append(ring)
            nrm_rings.append(nr)
        for idx in range(m - 1):
            ao0 = 0.78 + 0.22 * (idx / max(1, m - 1))
            ao1 = 0.78 + 0.22 * ((idx + 1) / max(1, m - 1))
            for s in range(segs):
                sn = (s + 1) % segs
                self._push_quad(
                    rings[idx][s], rings[idx][sn], rings[idx+1][sn], rings[idx+1][s],
                    nrm_rings[idx][s], nrm_rings[idx][sn], nrm_rings[idx+1][sn], nrm_rings[idx+1][s],
                    mat_id, ao0, ao0, ao1, ao1
                )
        if cap:
            t0 = v_norm(v_sub(sp[0], sp[1]))
            t1 = v_norm(v_sub(sp[-1], sp[-2]))
            for s in range(segs):
                sn = (s + 1) % segs
                self._push_tri(sp[0], rings[0][sn], rings[0][s], t0, t0, t0, mat_id, 0.72, 0.78, 0.78)
                self._push_tri(sp[-1], rings[-1][s], rings[-1][sn], t1, t1, t1, mat_id, 0.94, 0.96, 0.96)

    def add_loft(self, rings, mat_id, smooth=True, cap=True):
        m = len(rings)
        segs = len(rings[0])
        centroids = [
            (sum(p[0] for p in r)/segs, sum(p[1] for p in r)/segs, sum(p[2] for p in r)/segs)
            for r in rings
        ]
        nrm_rings = []
        for idx, r in enumerate(rings):
            c = centroids[idx]
            nr = []
            for p in r:
                d = v_sub(p, c)
                nr.append(v_norm(d) if v_len(d) > 1e-6 else (0.0, 1.0, 0.0))
            nrm_rings.append(nr)
        for idx in range(m - 1):
            for s in range(segs):
                sn = (s + 1) % segs
                p0, p1, p2, p3 = rings[idx][s], rings[idx][sn], rings[idx+1][sn], rings[idx+1][s]
                if smooth:
                    n0, n1, n2, n3 = nrm_rings[idx][s], nrm_rings[idx][sn], nrm_rings[idx+1][sn], nrm_rings[idx+1][s]
                    a0 = 0.78 + 0.22 * (0.5 + 0.5 * n0[1])
                    a1 = 0.78 + 0.22 * (0.5 + 0.5 * n1[1])
                    a2 = 0.78 + 0.22 * (0.5 + 0.5 * n2[1])
                    a3 = 0.78 + 0.22 * (0.5 + 0.5 * n3[1])
                    self._push_quad(p0, p1, p2, p3, n0, n1, n2, n3, mat_id, a0, a1, a2, a3)
                else:
                    fn = v_norm(v_cross(v_sub(p1, p0), v_sub(p3, p0)))
                    self._push_quad(p0, p1, p2, p3, fn, fn, fn, fn, mat_id, 0.9, 0.9, 0.94, 0.94)
        if cap:
            t0 = v_norm(v_sub(centroids[0], centroids[1]))
            t1 = v_norm(v_sub(centroids[-1], centroids[-2]))
            for s in range(segs):
                sn = (s + 1) % segs
                self._push_tri(centroids[0], rings[0][sn], rings[0][s], t0, t0, t0, mat_id, 0.74, 0.80, 0.80)
                self._push_tri(centroids[-1], rings[-1][s], rings[-1][sn], t1, t1, t1, mat_id, 0.92, 0.95, 0.95)

    def add_sword_blade(self, p_base, p_tip, width, thick, mat_id, leaf_spear=False):
        axis = v_sub(p_tip, p_base)
        L = v_len(axis)
        if L < 1e-5:
            return
        u, b, t = self._frame_from_tangent(axis)
        p_mid = v_add(p_base, v_mul(t, L * (0.42 if leaf_spear else 0.72)))
        w0 = width * (0.34 if leaf_spear else 0.50)
        wm = width * (0.62 if leaf_spear else 0.38)
        tm = thick * 0.50
        base_r = [
            v_add(p_base, v_mul(u,  w0)),
            v_add(p_base, v_mul(b,  tm)),
            v_add(p_base, v_mul(u, -w0)),
            v_add(p_base, v_mul(b, -tm)),
        ]
        mid_r = [
            v_add(p_mid, v_mul(u,  wm)),
            v_add(p_mid, v_mul(b,  tm * 0.82)),
            v_add(p_mid, v_mul(u, -wm)),
            v_add(p_mid, v_mul(b, -tm * 0.82)),
        ]
        for i in range(4):
            j = (i + 1) % 4
            fn = v_norm(v_cross(v_sub(base_r[j], base_r[i]), v_sub(mid_r[i], base_r[i])))
            self._push_quad(base_r[i], base_r[j], mid_r[j], mid_r[i], fn, fn, fn, fn, mat_id, 0.9, 0.9, 1.0, 1.0)
            fn2 = v_norm(v_cross(v_sub(mid_r[j], mid_r[i]), v_sub(p_tip, mid_r[i])))
            self._push_tri(mid_r[i], mid_r[j], p_tip, fn2, fn2, fn2, mat_id, 0.96, 0.96, 1.0)

    def add_uv_quad_banner(self, x, y_top, z, width, height, mat_id):
        segs_y = 8
        for i in range(segs_y):
            v0 = i / segs_y
            v1 = (i + 1) / segs_y
            y0 = y_top - v0 * height
            y1 = y_top - v1 * height
            w0 = width * (1.0 - 0.14 * v0)
            w1 = width * (1.0 - 0.14 * v1)
            ox0 = math.sin(v0 * math.pi * 1.9) * 0.048
            ox1 = math.sin(v1 * math.pi * 1.9) * 0.048
            y1_end = y1 + (0.08 if i == segs_y - 1 else 0.0)
            # Both sides explicit with UV 0..1 so Chola Tiger / Pandiyan Twin Fish read sharply!
            p0 = (x + ox0 + 0.004, y0, z)
            p1 = (x + ox0 + 0.004, y0, z - w0)
            p2 = (x + ox1 + 0.004, y1_end, z - w1)
            p3 = (x + ox1 + 0.004, y1_end, z)
            self._push_tri(p0, p2, p1, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (1,v1), (1,v0))
            self._push_tri(p0, p3, p2, (1,0,0), (1,0,0), (1,0,0), mat_id, 1,1,1, (0,v0), (0,v1), (1,v1))
            q0 = (x + ox0 - 0.004, y0, z)
            q1 = (x + ox0 - 0.004, y0, z - w0)
            q2 = (x + ox1 - 0.004, y1_end, z - w1)
            q3 = (x + ox1 - 0.004, y1_end, z)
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
# Reusable Chola / Pandiyan Sculpted Human Warrior Anatomy
# =============================================================================

def add_human_head(mb, head_style="soldier", y_offset=0.0):
    neck_pts = [(0, y_offset - 0.055, -0.006), (0, y_offset + 0.02, 0.002), (0, y_offset + 0.095, 0.008)]
    mb.add_curved_tube(neck_pts, [(0.068, 0.064), (0.054, 0.052), (0.052, 0.050)], MAT_SKIN, segs=14, subdivide=2)
    # Sculpted noble South Indian oval face, brow, nose, lips & jawline
    mb.add_sphere((0, y_offset + 0.168, 0.004), (0.096, 0.118, 0.104), MAT_SKIN, segs=18, rings=10)
    mb.add_sphere((0, y_offset + 0.110, 0.024), (0.072 if head_style != "queen" else 0.064, 0.062, 0.074), MAT_SKIN, segs=16, rings=8)
    for s in (-1, 1):
        mb.add_sphere((s * 0.050, y_offset + 0.148, 0.064), (0.034, 0.026, 0.030), MAT_SKIN, segs=10, rings=6)
        mb.add_sphere((s * 0.094, y_offset + 0.160, -0.006), (0.017, 0.033, 0.020), MAT_SKIN, segs=8, rings=5, rot=(0.0, s * 0.25, 0.0))
        # Royal South Indian gold ear ornament (kundala)
        mb.add_sphere((s * 0.098, y_offset + 0.130, -0.002), (0.014, 0.018, 0.014), MAT_TRIM, segs=8, rings=5)
    mb.add_sphere((0, y_offset + 0.194, 0.086), (0.058, 0.014, 0.018), MAT_SKIN, segs=10, rings=5)
    mb.add_taper_tube((0, y_offset + 0.178, 0.092), (0, y_offset + 0.136, 0.118), 0.011, 0.010, 0.015, 0.013, MAT_SKIN, segs=8)
    mb.add_sphere((0, y_offset + 0.134, 0.119), (0.014, 0.011, 0.012), MAT_SKIN, segs=8, rings=5)
    # Eyes + bold brows + lips
    for s in (-1, 1):
        mb.add_sphere((s * 0.035, y_offset + 0.172, 0.091), (0.018, 0.010, 0.009), MAT_SCLERA, segs=10, rings=5)
        mb.add_sphere((s * 0.035, y_offset + 0.172, 0.098), (0.010, 0.009, 0.006), MAT_IRIS, segs=8, rings=5)
        brow_rz = s * (-0.11 if head_style != "queen" else 0.08)
        mb.add_box((0.037, 0.009, 0.011), (s * 0.036, y_offset + 0.196, 0.096), (0, 0, brow_rz), MAT_HAIR)
    # Royal forehead tilakam (kumkum dot/mark)
    mb.add_sphere((0, y_offset + 0.198, 0.104), (0.007, 0.012, 0.005), MAT_ACCENT, segs=8, rings=4)
    mb.add_sphere((0, y_offset + 0.112, 0.092), (0.022, 0.008, 0.011), MAT_LIP if head_style == "queen" else MAT_SKIN, segs=8, rings=4)

    # Distinct warrior moustache / royal beard / flowing braided hair
    if head_style == "king":
        beard_pts = [(0, y_offset + 0.118, 0.048), (0, y_offset + 0.072, 0.056), (0, y_offset + 0.036, 0.044)]
        mb.add_curved_tube(beard_pts, [(0.080, 0.066), (0.068, 0.056), (0.040, 0.034)], MAT_HAIR, segs=12, subdivide=2)
        for s in (-1, 1):
            mb.add_curved_tube([(0, y_offset + 0.124, 0.096), (s * 0.034, y_offset + 0.122, 0.094), (s * 0.060, y_offset + 0.132, 0.084)],
                               [(0.012, 0.011), (0.010, 0.010), (0.005, 0.005)], MAT_HAIR, segs=8, subdivide=2)
        mb.add_sphere((0, y_offset + 0.158, -0.046), (0.102, 0.104, 0.078), MAT_HAIR, segs=14, rings=6)
    elif head_style == "queen":
        mb.add_sphere((0, y_offset + 0.212, -0.012), (0.108, 0.084, 0.108), MAT_HAIR, segs=16, rings=8)
        # Ornate South Indian floral jasmine/gold hair bun (kondai) & flowing braid
        mb.add_sphere((0, y_offset + 0.175, -0.106), (0.066, 0.062, 0.062), MAT_HAIR, segs=12, rings=6)
        mb.add_taper_tube((0, y_offset + 0.175, -0.082), (0, y_offset + 0.175, -0.122), 0.068, 0.068, 0.058, 0.058, MAT_TRIM, segs=12)
        mb.add_curved_tube([(0, y_offset + 0.15, -0.095), (0, y_offset - 0.02, -0.125), (0, y_offset - 0.20, -0.115)],
                           [(0.046, 0.038), (0.036, 0.028), (0.018, 0.016)], MAT_HAIR, segs=10, subdivide=2)
    else:
        for s in (-1, 1):
            mb.add_curved_tube([(0, y_offset + 0.124, 0.096), (s * 0.030, y_offset + 0.121, 0.093), (s * 0.050, y_offset + 0.126, 0.084)],
                               [(0.010, 0.009), (0.008, 0.008), (0.004, 0.004)], MAT_HAIR, segs=8, subdivide=2)
        mb.add_sphere((0, y_offset + 0.156, -0.044), (0.096, 0.082, 0.068), MAT_HAIR, segs=12, rings=6)

    # Authentic Chola / Pandiyan Headgear
    if head_style in ("soldier", "knight", "charioteer"):
        # Sleek tiered bronze conical Chola war helm (NOT a bulky ball!)
        mb.add_taper_tube((0, y_offset + 0.202, 0.0), (0, y_offset + 0.232, 0.0), 0.106, 0.112, 0.102, 0.108, MAT_TRIM, segs=16)
        mb.add_curved_tube(
            [(0, y_offset + 0.222, -0.004), (0, y_offset + 0.282, -0.008), (0, y_offset + 0.345, -0.010)],
            [(0.098, 0.104), (0.068, 0.072), (0.016, 0.016)],
            MAT_ARMOR, segs=14, subdivide=2
        )
        mb.add_sphere((0, y_offset + 0.354, -0.010), (0.022, 0.028, 0.022), MAT_TRIM, segs=10, rings=6)
        # Neck guard & royal crest
        mb.add_sphere((0, y_offset + 0.148, -0.094), (0.092, 0.056, 0.030), MAT_ARMOR, segs=12, rings=6)
        if head_style == "knight":
            crest_pts = [(0, y_offset + 0.34, 0.008), (0, y_offset + 0.41, -0.058), (0, y_offset + 0.32, -0.155), (0, y_offset + 0.16, -0.180)]
            mb.add_curved_tube(crest_pts, [(0.022, 0.034), (0.030, 0.050), (0.026, 0.042), (0.014, 0.020)], MAT_ACCENT, segs=10, subdivide=3)
        elif head_style == "charioteer":
            crest_pts = [(0, y_offset + 0.34, 0.01), (0, y_offset + 0.39, -0.055), (0, y_offset + 0.30, -0.135)]
            mb.add_curved_tube(crest_pts, [(0.020, 0.030), (0.024, 0.036), (0.014, 0.020)], MAT_ACCENT, segs=10, subdivide=2)
    elif head_style == "mahout":
        # Royal silk South Indian elephant commander turban (thalappagai) + ruby kalgi plume
        mb.add_sphere((0, y_offset + 0.236, -0.004), (0.128, 0.080, 0.124), MAT_ACCENT, segs=16, rings=8)
        mb.add_taper_tube((0, y_offset + 0.212, 0.004), (0, y_offset + 0.262, -0.004), 0.128, 0.124, 0.114, 0.110, MAT_TRIM, segs=16)
        mb.add_sphere((0, y_offset + 0.244, 0.118), (0.026, 0.032, 0.016), MAT_TRIM, segs=10, rings=5)
        mb.add_sphere((0, y_offset + 0.244, 0.132), (0.016, 0.022, 0.011), MAT_GEM, segs=8, rings=5)
        mb.add_curved_tube([(0, y_offset + 0.268, 0.102), (0, y_offset + 0.352, 0.070), (0, y_offset + 0.375, 0.018)],
                           [(0.020, 0.014), (0.016, 0.010), (0.007, 0.005)], MAT_IVORY, segs=8, subdivide=2)


def make_crown_node(style="king", y_offset=0.21):
    """Authentic tall tiered South Indian temple Makuta / Kirita crown."""
    mb = MeshBuilder()
    if style == "king":
        # Multi-tier conical Chola/Pandiyan imperial Makuta crown
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.070, 0), 0.106, 0.108, 0.118, 0.118, MAT_TRIM, segs=18)
        mb.add_taper_tube((0, y_offset + 0.068, 0), (0, y_offset + 0.155, 0), 0.102, 0.102, 0.082, 0.082, MAT_ARMOR, segs=16)
        mb.add_taper_tube((0, y_offset + 0.152, 0), (0, y_offset + 0.235, 0), 0.080, 0.080, 0.048, 0.048, MAT_TRIM, segs=16)
        mb.add_taper_tube((0, y_offset + 0.232, 0), (0, y_offset + 0.305, 0), 0.044, 0.044, 0.014, 0.014, MAT_TRIM, segs=12)
        mb.add_sphere((0, y_offset + 0.320, 0), (0.024, 0.036, 0.024), MAT_GEM, segs=10, rings=6)
        # Temple flame arches (kirtimukha / makara) ringing crown base
        for i in range(8):
            a = 2.0 * math.pi * i / 8.0
            h = 0.095 if i % 2 == 0 else 0.062
            bx, bz = math.cos(a) * 0.114, math.sin(a) * 0.114
            mb.add_taper_tube((bx, y_offset + 0.055, bz), (bx * 1.06, y_offset + 0.055 + h, bz * 1.06), 0.022, 0.018, 0.005, 0.005, MAT_TRIM, segs=8)
        mb.add_sphere((0, y_offset + 0.048, 0.120), (0.022, 0.028, 0.014), MAT_GEM, segs=8, rings=5)
        mb.add_sphere((0, y_offset + 0.150, 0.084), (0.016, 0.020, 0.012), MAT_GEM, segs=8, rings=5)
    else:
        # Graceful tiered South Indian Empress Kirita crown
        mb.add_taper_tube((0, y_offset, 0), (0, y_offset + 0.052, 0), 0.102, 0.104, 0.110, 0.110, MAT_TRIM, segs=18)
        mb.add_taper_tube((0, y_offset + 0.050, 0), (0, y_offset + 0.126, 0), 0.094, 0.094, 0.056, 0.056, MAT_TRIM, segs=16)
        mb.add_taper_tube((0, y_offset + 0.124, 0), (0, y_offset + 0.195, 0), 0.052, 0.052, 0.014, 0.014, MAT_TRIM, segs=12)
        mb.add_sphere((0, y_offset + 0.205, 0), (0.020, 0.028, 0.020), MAT_GEM, segs=10, rings=5)
        for i in range(6):
            a = -1.2 + 2.4 * (i / 5.0)
            bx, bz = math.sin(a) * 0.104, math.cos(a) * 0.104
            mb.add_taper_tube((bx, y_offset + 0.042, bz), (bx * 1.08, y_offset + 0.112, bz * 1.08), 0.018, 0.014, 0.005, 0.005, MAT_TRIM, segs=8)
        mb.add_sphere((0, y_offset + 0.068, 0.110), (0.018, 0.024, 0.012), MAT_GEM, segs=8, rings=5)
    return NodeDef("CrownNode", (0, 0, 0), mesh=mb)


def add_human_torso(mb, y_pelvis=0.80, style="soldier", scale_w=1.0):
    """Natural sculpted South Indian royal torso: athletic bronze/skin shoulders, flat fitted
    kavacha breastplate, ornate haram necklace, pleated veshti/dhoti war-skirt & silk sash."""
    w = scale_w
    is_q = style == "queen"
    is_k = style == "king"
    h_torso = 0.50 if is_k else (0.46 if is_q else 0.44)

    # Athletic torso loft (V-taper male, sculpted waist female — ZERO bulbous balls!)
    t_prof = [
        (y_pelvis - 0.02, 0.145 * w, 0.102),
        (y_pelvis + h_torso * 0.28, (0.118 if is_q else 0.132) * w, 0.094),
        (y_pelvis + h_torso * 0.62, 0.178 * w, 0.118),
        (y_pelvis + h_torso * 0.88, (0.192 if is_q else 0.222) * w, 0.116),
        (y_pelvis + h_torso,        0.092 * w, 0.082),
    ]
    p_rings = []
    segs = 16
    for y, rx, rz in t_prof:
        p_rings.append([(math.cos(2*math.pi*i/segs)*rx, y, math.sin(2*math.pi*i/segs)*rz) for i in range(segs)])
    mb.add_loft(p_rings, MAT_ARMOR if (is_k or style == "knight") else MAT_SKIN, smooth=True)

    # Fitted sculpted chest kavacha / ornate bronze armor harness (clean flat planes!)
    chest_y = y_pelvis + h_torso * 0.72
    if is_q:
        mb.add_box((0.29 * w, 0.16, 0.044), (0, chest_y, 0.104), (-0.12, 0, 0), MAT_ARMOR)
        mb.add_box((0.26 * w, 0.036, 0.056), (0, chest_y - 0.06, 0.104), (0, 0, 0), MAT_TRIM)
    else:
        for s in (-1, 1):
            mb.add_box((0.15 * w, 0.17, 0.042), (s * 0.072 * w, chest_y + 0.01, 0.108), (-0.10, -s * 0.16, 0), MAT_ARMOR)
        mb.add_box((0.044, 0.18, 0.048), (0, chest_y + 0.01, 0.118), (-0.08, 0, 0), MAT_TRIM)

    # Diagonal crimson royal angavastram silk sash + jewelled bronze chest medallion
    mb.add_taper_tube((-0.17 * w, y_pelvis + h_torso * 0.90, 0.05), (0.14 * w, y_pelvis + 0.06, 0.092), 0.034, 0.018, 0.032, 0.018, MAT_ACCENT, segs=8)
    mb.add_taper_tube((-0.17 * w, y_pelvis + h_torso * 0.90, -0.05), (0.14 * w, y_pelvis + 0.06, -0.092), 0.032, 0.016, 0.030, 0.016, MAT_ACCENT, segs=8)
    mb.add_sphere((0, y_pelvis + h_torso * 0.72, 0.132), (0.042, 0.044, 0.020), MAT_TRIM, segs=12, rings=6)
    mb.add_sphere((0, y_pelvis + h_torso * 0.72, 0.146), (0.020, 0.024, 0.012), MAT_GEM, segs=8, rings=5)

    # Layered South Indian gold necklace collar (haram)
    collar_pts = [(math.cos(a) * 0.132 * w, y_pelvis + h_torso * 0.94 - math.sin(a) * 0.055, math.sin(a) * 0.110)
                  for a in [math.pi * (0.05 + 0.90 * k / 8.0) for k in range(9)]]
    mb.add_curved_tube(collar_pts, [(0.020, 0.014)] * len(collar_pts), MAT_TRIM, segs=8, subdivide=2)

    # Jeweled royal waist belt (oddiyanam) with gold buckle
    mb.add_taper_tube((0, y_pelvis + 0.04, 0), (0, y_pelvis + 0.10, 0), 0.158 * w, 0.116, 0.148 * w, 0.110, MAT_TRIM, segs=16, smooth=False)
    mb.add_sphere((0, y_pelvis + 0.07, 0.118), (0.038, 0.036, 0.020), MAT_GEM, segs=10, rings=5)

    # Authentic pleated South Indian veshti / dhoti royal war-skirt + crimson front drape
    skirt_h = 0.56 if is_q else (0.52 if is_k else 0.38)
    s_rings = []
    s_segs = 18
    for row, (dy, fl) in enumerate([(0.05, 1.0), (-skirt_h * 0.5, 1.18), (-skirt_h, 1.38)]):
        ring = []
        for i in range(s_segs):
            a = 2.0 * math.pi * i / s_segs
            pleat = 1.0 + (0.055 if i % 2 == 0 else -0.025) * (row / 2.0)
            rx = (0.160 * w * fl) * pleat
            rz = (0.118 * fl) * pleat
            ring.append((math.cos(a) * rx, y_pelvis + dy, math.sin(a) * rz))
        s_rings.append(ring)
    mb.add_loft(s_rings, MAT_CLOTH, smooth=True)
    # Gold border hem
    hem_pts = s_rings[-1]
    mb.add_curved_tube(hem_pts + [hem_pts[0]], [(0.018, 0.020)] * (len(hem_pts) + 1), MAT_TRIM, segs=6, subdivide=1, cap=False)
    # Crimson silk front kacham drape
    mb.add_box((0.115 * w, skirt_h * 0.94, 0.024), (0, y_pelvis - skirt_h * 0.44, 0.146), (-0.06, 0, 0), MAT_ACCENT)
    mb.add_box((0.125 * w, 0.044, 0.028), (0, y_pelvis - skirt_h * 0.88, 0.162), (-0.06, 0, 0), MAT_TRIM)

    # Billowing royal silk cape for King & Queen
    if is_k or is_q:
        cw = 0.25 if is_k else 0.21
        ch = 1.18 if is_k else 1.04
        mb.add_curved_tube(
            [(0, y_pelvis + h_torso * 0.92, -0.095), (0, y_pelvis + 0.12, -0.22), (0, y_pelvis + 0.12 - ch * 0.72, -0.34)],
            [(cw, 0.026), (cw * 1.24, 0.024), (cw * 1.38, 0.018)],
            MAT_ACCENT, segs=12, subdivide=2
        )


def build_human_leg(side, hip_y=0.80, armored=True):
    mb = MeshBuilder()
    knee_y = -hip_y * 0.48
    ankle_y = -hip_y + 0.10
    boot_y = -hip_y
    ox = side * 0.015
    mb.add_curved_tube(
        [(0, 0.04, 0), (ox * 0.5, knee_y * 0.52, 0.020), (ox, knee_y, 0.016)],
        [(0.098, 0.100), (0.088, 0.090), (0.068, 0.070)],
        MAT_CLOTH, segs=14, subdivide=2
    )
    mb.add_sphere((ox, knee_y, 0.046), (0.052, 0.050, 0.040), MAT_ARMOR if armored else MAT_LEATHER, segs=10, rings=6)
    mb.add_curved_tube(
        [(ox, knee_y, 0.008), (ox * 1.15, -hip_y * 0.66, -0.018), (ox * 1.24, ankle_y, -0.008)],
        [(0.066, 0.068), (0.072, 0.080), (0.050, 0.054)],
        MAT_SKIN if not armored else MAT_LEATHER, segs=14, subdivide=2
    )
    fx = ox * 1.24
    mb.add_taper_tube((fx, ankle_y, -0.006), (fx, boot_y + 0.068, 0.008), 0.056, 0.058, 0.054, 0.056, MAT_TRIM, segs=12)
    mb.add_taper_tube((fx, boot_y + 0.050, -0.036), (fx + side * 0.01, boot_y + 0.036, 0.138), 0.056, 0.048, 0.046, 0.034, MAT_LEATHER, segs=12)
    return NodeDef("LeftLeg" if side > 0 else "RightLeg", (side * 0.128, hip_y, 0.0), mesh=mb)


def build_human_arm(side, shoulder_y=1.22, shoulder_x=0.22, with_weapon=None, with_shield=None, weapon_scale=1.0):
    """Fitted South Indian royal arm with sculpted slim shoulder guard (NOT giant spheres!),
    bronze armlet (keyura), vambrace, hand, weapon & bossed shield."""
    mb = MeshBuilder()
    # Sleek fitted shoulder guard plate wrapping upper deltoid
    mb.add_sphere((side * 0.018, 0.010, 0.0), (0.066, 0.050, 0.072), MAT_ARMOR, segs=12, rings=6, rot=(0, 0, -side * 0.28))
    mb.add_taper_tube((side * 0.012, -0.008, 0.0), (side * 0.044, -0.058, 0.0), 0.062, 0.068, 0.064, 0.070, MAT_TRIM, segs=12, smooth=False)
    elbow = (side * 0.066, -0.242, 0.016)
    hand = (side * 0.060, -0.415, 0.188)
    mb.add_curved_tube([(side * 0.010, -0.02, 0.0), (side * 0.046, -0.13, 0.010), elbow],
                       [(0.058, 0.058), (0.054, 0.058), (0.048, 0.048)], MAT_SKIN, segs=12, subdivide=2)
    # Royal golden bicep armlet (keyura)
    mb.add_taper_tube((side * 0.036, -0.095, 0.006), (side * 0.048, -0.135, 0.010), 0.059, 0.060, 0.056, 0.058, MAT_TRIM, segs=12)
    mb.add_sphere(elbow, (0.044, 0.044, 0.046), MAT_SKIN, segs=10, rings=6)
    mb.add_curved_tube([elbow, (side * 0.064, -0.335, 0.102), hand],
                       [(0.048, 0.048), (0.044, 0.046), (0.040, 0.040)], MAT_ARMOR, segs=12, subdivide=2)
    mb.add_taper_tube((side * 0.061, -0.382, 0.152), (side * 0.060, -0.412, 0.184), 0.044, 0.044, 0.042, 0.042, MAT_TRIM, segs=10)
    mb.add_sphere(hand, (0.042, 0.042, 0.046), MAT_SKIN, segs=10, rings=6)

    children = []
    if with_weapon:
        wmb = MeshBuilder()
        sc = weapon_scale
        if with_weapon == "lance":
            p_rear = (side * 0.01, -0.50 * sc, -0.22 * sc)
            p_guard = (side * 0.03, 0.16 * sc, 0.08 * sc)
            p_collar = (side * 0.06, 1.06 * sc, 0.50 * sc)
            p_tip = (side * 0.08, 1.44 * sc, 0.68 * sc)
            wmb.add_taper_tube(p_rear, p_collar, 0.023 * sc, 0.023 * sc, 0.017 * sc, 0.017 * sc, MAT_WOOD, segs=10)
            wmb.add_sphere(p_rear, (0.036 * sc, 0.036 * sc, 0.036 * sc), MAT_TRIM, segs=10, rings=6)
            wmb.add_taper_tube((side * 0.008, 0.04 * sc, 0.02 * sc), p_guard, 0.078 * sc, 0.078 * sc, 0.022 * sc, 0.022 * sc, MAT_TRIM, segs=14, smooth=False)
            wmb.add_sword_blade(p_collar, p_tip, 0.112 * sc, 0.034 * sc, MAT_METAL, leaf_spear=True)
            wmb.add_box((0.012, 0.22 * sc, 0.34 * sc), (side * 0.056, 0.94 * sc, 0.27 * sc), (-0.42, 0, 0), MAT_ACCENT)
        elif with_weapon == "spear":
            # Authentic South Indian leaf-bladed VEL war spear!
            p_bot = (side * 0.02, -0.52 * sc, -0.14 * sc)
            p_col = (side * 0.07, 0.72 * sc, 0.22 * sc)
            p_tip = (side * 0.09, 1.06 * sc, 0.33 * sc)
            wmb.add_taper_tube(p_bot, p_col, 0.019, 0.019, 0.017, 0.017, MAT_WOOD, segs=10)
            wmb.add_sphere(p_col, (0.034, 0.034, 0.034), MAT_TRIM, segs=10, rings=6)
            wmb.add_sword_blade(p_col, p_tip, 0.105 * sc, 0.030 * sc, MAT_METAL, leaf_spear=True)
            wmb.add_box((0.010, 0.16 * sc, 0.14 * sc), (side * 0.064, 0.60 * sc, 0.12 * sc), (-0.28, 0, 0), MAT_ACCENT)
        elif with_weapon in ("sword", "broadsword"):
            wlen = (1.02 if with_weapon == "broadsword" else 0.88) * sc
            bw = (0.098 if with_weapon == "broadsword" else 0.074) * sc
            bt = (0.030 if with_weapon == "broadsword" else 0.024) * sc
            wmb.add_taper_tube((-side * 0.02, -0.14, -0.03), (side * 0.02, 0.08, 0.02), 0.022, 0.022, 0.024, 0.024, MAT_LEATHER, segs=10)
            wmb.add_sphere((-side * 0.024, -0.162, -0.034), (0.036, 0.032, 0.036), MAT_TRIM, segs=10, rings=6)
            wmb.add_box((0.22 if with_weapon == "broadsword" else 0.18, 0.032, 0.044), (side * 0.02, 0.09, 0.024), (-0.30, 0, -side * 0.22), MAT_TRIM)
            p_base = (side * 0.022, 0.10, 0.03)
            p_tip = (side * 0.22, 0.10 + wlen * 0.82, 0.03 + wlen * 0.52)
            wmb.add_sword_blade(p_base, p_tip, bw, bt, MAT_METAL)
        children.append(NodeDef("WeaponNode", hand, mesh=wmb))

    if with_shield:
        smb = MeshBuilder()
        sh_ry = -side * 0.44
        if with_shield == "round":
            # Authentic embossed round kedayam shield with 4 lotus bosses
            smb.add_taper_tube((0.02, 0, 0), (0.060, 0, 0), 0.23, 0.23, 0.21, 0.21, MAT_ARMOR, segs=18, smooth=False)
            smb.add_taper_tube((0.056, 0, 0), (0.074, 0, 0), 0.238, 0.238, 0.222, 0.222, MAT_TRIM, segs=18, smooth=False)
            smb.add_sphere((0.078, 0, 0), (0.040, 0.066, 0.066), MAT_TRIM, segs=10, rings=6)
            smb.add_sphere((0.104, 0, 0), (0.020, 0.030, 0.030), MAT_GEM, segs=8, rings=5)
            for a in (0, math.pi * 0.5, math.pi, math.pi * 1.5):
                smb.add_sphere((0.076, math.sin(a) * 0.14, math.cos(a) * 0.14), (0.018, 0.022, 0.022), MAT_TRIM, segs=6, rings=4)
        else:
            smb.add_box((0.044, 0.38, 0.34), (0.044, -0.01, 0.01), (0, 0, 0), MAT_ARMOR)
            smb.add_taper_tube((0.044, -0.19, 0.01), (0.044, -0.39, 0.01), 0.022, 0.165, 0.016, 0.022, MAT_TRIM, segs=4, smooth=False)
            smb.add_box((0.054, 0.40, 0.038), (0.050, -0.01, 0.172), (0, 0, 0), MAT_TRIM)
            smb.add_box((0.054, 0.40, 0.038), (0.050, -0.01, -0.152), (0, 0, 0), MAT_TRIM)
            smb.add_sphere((0.078, 0.0, 0.01), (0.024, 0.052, 0.052), MAT_GEM, segs=8, rings=5)
        smb.transform(ry=sh_ry)
        children.append(NodeDef("ShieldPivot", (side * 0.086, -0.34, 0.138), mesh=smb))

    return NodeDef("LeftArm" if side > 0 else "RightArm", (side * shoulder_x, shoulder_y, 0.0), mesh=mb, children=children)


# =============================================================================
# Reusable Muscular Marwari / South Indian Warhorse Builder!
# Used for BOTH Knight AND pulling the Rook Imperial Chariot (color-matched!)
# =============================================================================
def build_warhorse_parts(scale=1.0, with_saddle=True, with_harness=False):
    """Returns (mount_y, body_mb, head_node, leg_nodes[FL, FR, BL, BR])."""
    sc = scale
    mount_y = 0.98 * sc
    h_mb = MeshBuilder()

    raw_profiles = [
        (-0.68, 0.15, 0.085, 0.095),
        (-0.54, 0.17, 0.242, 0.242),
        (-0.32, 0.15, 0.278, 0.264),
        (-0.06, 0.10, 0.258, 0.244),
        ( 0.20, 0.11, 0.272, 0.282),
        ( 0.44, 0.18, 0.268, 0.298),
        ( 0.61, 0.19, 0.200, 0.224),
        ( 0.70, 0.16, 0.088, 0.098),
    ]
    profiles = sample_ring_profiles(raw_profiles, steps_per_seg=2)
    segs = 18
    torso_rings = [
        [(math.cos(2*math.pi*i/segs)*rx*sc, (yc + math.sin(2*math.pi*i/segs)*ry)*sc, z*sc) for i in range(segs)]
        for (z, yc, rx, ry) in profiles
    ]
    h_mb.add_loft(torso_rings, MAT_MOUNT, smooth=True)
    # Sculpted pectorals, shoulder blades, withers & muscular haunches
    for s in (-1, 1):
        h_mb.add_sphere((s*0.162*sc, 0.145*sc, 0.43*sc), (0.156*sc, 0.226*sc, 0.214*sc), MAT_MOUNT, segs=12, rings=7)
        h_mb.add_sphere((s*0.158*sc, 0.178*sc, -0.45*sc), (0.178*sc, 0.242*sc, 0.236*sc), MAT_MOUNT, segs=12, rings=7)
    h_mb.add_sphere((0, 0.362*sc, 0.36*sc), (0.142*sc, 0.112*sc, 0.215*sc), MAT_MOUNT, segs=12, rings=6)

    # Proud arched neck blending seamlessly into withers
    neck_pts = [(0, 0.20*sc, 0.30*sc), (0, 0.38*sc, 0.44*sc), (0, 0.57*sc, 0.54*sc), (0, 0.72*sc, 0.60*sc), (0, 0.78*sc, 0.64*sc)]
    neck_rad = [(0.215*sc, 0.262*sc), (0.180*sc, 0.218*sc), (0.142*sc, 0.175*sc), (0.112*sc, 0.138*sc), (0.092*sc, 0.112*sc)]
    h_mb.add_curved_tube(neck_pts, neck_rad, MAT_MOUNT, segs=16, subdivide=3)

    # Sweeping thick mane & lush multi-strand flowing tail
    mane_pts = [(0, 0.34*sc, 0.22*sc), (0, 0.53*sc, 0.34*sc), (0, 0.71*sc, 0.45*sc), (0, 0.82*sc, 0.54*sc), (0, 0.85*sc, 0.62*sc)]
    mane_rad = [(0.036*sc, 0.072*sc), (0.048*sc, 0.096*sc), (0.044*sc, 0.088*sc), (0.036*sc, 0.072*sc), (0.020*sc, 0.040*sc)]
    h_mb.add_curved_tube(mane_pts, mane_rad, MAT_HAIR, segs=10, subdivide=2)
    for sx, ox_r in ((0.0, 1.0), (-0.042, 0.62), (0.042, 0.62)):
        t_pts = [(sx*0.5*sc, 0.24*sc, -0.59*sc), (sx*sc, 0.12*sc, -0.77*sc), (sx*1.15*sc, -0.18*sc, -0.89*sc), (sx*1.2*sc, -0.54*sc, -0.86*sc), (sx*1.1*sc, -0.76*sc, -0.76*sc)]
        t_rad = [(0.052*ox_r*sc, 0.052*sc), (0.080*ox_r*sc, 0.072*sc), (0.092*ox_r*sc, 0.076*sc), (0.068*ox_r*sc, 0.054*sc), (0.026*ox_r*sc, 0.020*sc)]
        h_mb.add_curved_tube(t_pts, t_rad, MAT_HAIR, segs=10, subdivide=2)

    # Caparison breast-band & medallion
    h_mb.add_taper_tube((-0.24*sc, 0.18*sc, 0.45*sc), (0.0, 0.17*sc, 0.64*sc), 0.032*sc, 0.040*sc, 0.032*sc, 0.040*sc, MAT_LEATHER, segs=8)
    h_mb.add_taper_tube(( 0.24*sc, 0.18*sc, 0.45*sc), (0.0, 0.17*sc, 0.64*sc), 0.032*sc, 0.040*sc, 0.032*sc, 0.040*sc, MAT_LEATHER, segs=8)
    h_mb.add_sphere((0, 0.17*sc, 0.68*sc), (0.082*sc, 0.082*sc, 0.028*sc), MAT_TRIM, segs=12, rings=5)
    h_mb.add_sphere((0, 0.17*sc, 0.706*sc), (0.032*sc, 0.032*sc, 0.015*sc), MAT_GEM, segs=8, rings=5)

    if with_saddle:
        for s in (-1, 1):
            h_mb.add_box((0.036*sc, 0.34*sc, 0.50*sc), (s*0.285*sc, 0.18*sc, -0.02*sc), (0, 0, s*0.11), MAT_ACCENT)
            h_mb.add_box((0.042*sc, 0.048*sc, 0.52*sc), (s*0.304*sc, 0.02*sc, -0.02*sc), (0, 0, s*0.11), MAT_TRIM)
        h_mb.add_box((0.37*sc, 0.072*sc, 0.44*sc), (0, 0.35*sc, -0.02*sc), (0, 0, 0), MAT_LEATHER)
        h_mb.add_box((0.33*sc, 0.11*sc, 0.07*sc), (0, 0.425*sc, 0.175*sc), (-0.22, 0, 0), MAT_LEATHER)
        h_mb.add_box((0.35*sc, 0.13*sc, 0.07*sc), (0, 0.435*sc, -0.215*sc), (0.22, 0, 0), MAT_TRIM)
        for s in (-1, 1):
            h_mb.add_taper_tube((s*0.275*sc, 0.28*sc, 0.03*sc), (s*0.312*sc, -0.10*sc, 0.09*sc), 0.015*sc, 0.015*sc, 0.015*sc, 0.015*sc, MAT_LEATHER, segs=8)
            h_mb.add_box((0.084*sc, 0.025*sc, 0.094*sc), (s*0.312*sc, -0.11*sc, 0.09*sc), (0, 0, 0), MAT_TRIM)

    if with_harness:
        # Chariot pulling collar (yoke ring) + ornate crimson loin cloth!
        h_mb.add_taper_tube((-0.26*sc, 0.24*sc, 0.34*sc), (0.26*sc, 0.24*sc, 0.34*sc), 0.056*sc, 0.056*sc, 0.056*sc, 0.056*sc, MAT_TRIM, segs=10)
        h_mb.add_box((0.54*sc, 0.055*sc, 0.36*sc), (0, 0.36*sc, -0.02*sc), (0, 0, 0), MAT_ACCENT)
        for s in (-1, 1):
            h_mb.add_box((0.032*sc, 0.26*sc, 0.34*sc), (s*0.278*sc, 0.20*sc, -0.02*sc), (0, 0, s*0.09), MAT_ACCENT)
            h_mb.add_box((0.040*sc, 0.044*sc, 0.36*sc), (s*0.292*sc, 0.08*sc, -0.02*sc), (0, 0, s*0.09), MAT_TRIM)

    # Noble Marwari skull with lyre-curved ears & golden noseband/forehead plate!
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.025*sc, 0.068*sc), (0.118*sc, 0.128*sc, 0.156*sc), MAT_MOUNT, segs=16, rings=8)
    for s in (-1, 1):
        mh_mb.add_sphere((s*0.072*sc, -0.022*sc, 0.102*sc), (0.058*sc, 0.076*sc, 0.088*sc), MAT_MOUNT, segs=12, rings=6)
    mh_mb.add_curved_tube([(0, 0.045*sc, 0.098*sc), (0, -0.062*sc, 0.265*sc), (0, -0.155*sc, 0.422*sc)],
                          [(0.094*sc, 0.108*sc), (0.074*sc, 0.084*sc), (0.058*sc, 0.064*sc)], MAT_MOUNT, segs=14, subdivide=2)
    mh_mb.add_sphere((0, -0.160*sc, 0.432*sc), (0.068*sc, 0.058*sc, 0.058*sc), MAT_MOUNT, segs=12, rings=6)
    for s in (-1, 1):
        mh_mb.add_sphere((s*0.096*sc, 0.050*sc, 0.156*sc), (0.020*sc, 0.024*sc, 0.024*sc), MAT_IRIS, segs=8, rings=5)
        mh_mb.add_sphere((s*0.039*sc, -0.145*sc, 0.470*sc), (0.017*sc, 0.015*sc, 0.012*sc), MAT_HAIR, segs=8, rings=5)
        # Signature inward-curving Marwari warhorse ears!
        mh_mb.add_curved_tube([(s*0.058*sc, 0.112*sc, 0.012*sc), (s*0.082*sc, 0.232*sc, 0.048*sc), (s*0.044*sc, 0.308*sc, 0.076*sc)],
                              [(0.034*sc, 0.026*sc), (0.022*sc, 0.016*sc), (0.006*sc, 0.006*sc)], MAT_MOUNT, segs=8, subdivide=2)
    mh_mb.add_taper_tube((0, 0.125*sc, 0.090*sc), (0, 0.070*sc, 0.242*sc), 0.036*sc, 0.022*sc, 0.012*sc, 0.009*sc, MAT_HAIR, segs=8)
    mh_mb.add_box((0.078*sc, 0.21*sc, 0.022*sc), (0, -0.02*sc, 0.258*sc), (-0.54, 0, 0), MAT_TRIM)
    mh_mb.add_taper_tube((0, -0.08*sc, 0.300*sc), (0, -0.12*sc, 0.370*sc), 0.078*sc, 0.086*sc, 0.074*sc, 0.080*sc, MAT_TRIM, segs=12)
    # Royal plume on horse head
    mh_mb.add_curved_tube([(0, 0.16*sc, 0.04*sc), (0, 0.28*sc, -0.02*sc), (0, 0.25*sc, -0.12*sc)],
                          [(0.022*sc, 0.022*sc), (0.030*sc, 0.036*sc), (0.014*sc, 0.018*sc)], MAT_ACCENT, segs=8, subdivide=2)
    head_node = NodeDef("MountHead", (0, 0.74*sc, 0.63*sc), mesh=mh_mb)

    leg_fl = NodeDef("MountLeg_FL", ( 0.186*sc, -0.04*sc,  0.41*sc))
    leg_fr = NodeDef("MountLeg_FR", (-0.186*sc, -0.04*sc,  0.41*sc))
    leg_bl = NodeDef("MountLeg_BL", ( 0.190*sc, -0.02*sc, -0.41*sc))
    leg_br = NodeDef("MountLeg_BR", (-0.190*sc, -0.02*sc, -0.41*sc))
    for leg in (leg_fl, leg_fr):
        lmb = MeshBuilder()
        y_top = 0.94 * sc
        knee = (0, -y_top * 0.44, 0.072*sc)
        fet = (0, -y_top + 0.14*sc, 0.026*sc)
        hoof = (0, -y_top, 0.092*sc)
        lmb.add_taper_tube((0, 0.14*sc, -0.02*sc), knee, 0.118*sc, 0.132*sc, 0.056*sc, 0.062*sc, MAT_MOUNT, segs=12)
        lmb.add_sphere(knee, (0.058*sc, 0.060*sc, 0.062*sc), MAT_MOUNT, segs=10, rings=6)
        lmb.add_taper_tube(knee, fet, 0.048*sc, 0.052*sc, 0.038*sc, 0.040*sc, MAT_MOUNT, segs=12)
        lmb.add_sphere(fet, (0.046*sc, 0.042*sc, 0.048*sc), MAT_MOUNT, segs=10, rings=5)
        lmb.add_taper_tube(fet, hoof, 0.038*sc, 0.040*sc, 0.068*sc, 0.072*sc, MAT_HOOF, segs=12, smooth=False)
        leg.mesh = lmb
    for leg in (leg_bl, leg_br):
        lmb = MeshBuilder()
        y_top = 0.96 * sc
        stifle = (0, -y_top * 0.28, 0.080*sc)
        hock = (0, -y_top * 0.56, -0.156*sc)
        fet = (0, -y_top + 0.14*sc, -0.088*sc)
        hoof = (0, -y_top, -0.018*sc)
        lmb.add_taper_tube((0, 0.16*sc, -0.02*sc), stifle, 0.146*sc, 0.166*sc, 0.102*sc, 0.118*sc, MAT_MOUNT, segs=12)
        lmb.add_taper_tube(stifle, hock, 0.096*sc, 0.110*sc, 0.056*sc, 0.066*sc, MAT_MOUNT, segs=12)
        lmb.add_sphere(hock, (0.058*sc, 0.062*sc, 0.068*sc), MAT_MOUNT, segs=10, rings=6)
        lmb.add_taper_tube(hock, fet, 0.048*sc, 0.052*sc, 0.038*sc, 0.040*sc, MAT_MOUNT, segs=12)
        lmb.add_sphere(fet, (0.046*sc, 0.042*sc, 0.048*sc), MAT_MOUNT, segs=10, rings=5)
        lmb.add_taper_tube(fet, hoof, 0.038*sc, 0.040*sc, 0.068*sc, 0.072*sc, MAT_HOOF, segs=12, smooth=False)
        leg.mesh = lmb

    return mount_y, h_mb, head_node, [leg_fl, leg_fr, leg_bl, leg_br]


# =============================================================================
# 1. PAWN — Velaikkarar Infantry Spearman (~1.58m)
# =============================================================================
def build_pawn():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.76, style="soldier", scale_w=0.92)
    head_mb = MeshBuilder(); add_human_head(head_mb, head_style="soldier", y_offset=0.0)
    head = NodeDef("HeadPivot", (0, 1.21, 0.0), mesh=head_mb)
    l_leg = build_human_leg( 1, hip_y=0.76, armored=False)
    r_leg = build_human_leg(-1, hip_y=0.76, armored=False)
    l_arm = build_human_arm( 1, shoulder_y=1.16, shoulder_x=0.220, with_shield="round")
    r_arm = build_human_arm(-1, shoulder_y=1.16, shoulder_x=0.220, with_weapon="spear", weapon_scale=0.88)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 2. QUEEN — Tall Regal Chola/Pandiyan Warrior Empress (~1.96m)
# =============================================================================
def build_queen():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=0.96, style="queen", scale_w=0.96)
    head_mb = MeshBuilder(); add_human_head(head_mb, head_style="queen", y_offset=0.0)
    crown = make_crown_node("queen", y_offset=0.21)
    head = NodeDef("HeadPivot", (0, 1.46, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=0.96, armored=True)
    r_leg = build_human_leg(-1, hip_y=0.96, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.40, shoulder_x=0.224, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.40, shoulder_x=0.224, with_weapon="sword", weapon_scale=1.06)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 3. KING — Towering Imperial Monarch (~2.24m)
# =============================================================================
def build_king():
    body = MeshBuilder()
    add_human_torso(body, y_pelvis=1.06, style="king", scale_w=1.08)
    head_mb = MeshBuilder(); add_human_head(head_mb, head_style="king", y_offset=0.0)
    crown = make_crown_node("king", y_offset=0.22)
    head = NodeDef("HeadPivot", (0, 1.60, 0.0), mesh=head_mb, children=[crown])
    l_leg = build_human_leg( 1, hip_y=1.06, armored=True)
    r_leg = build_human_leg(-1, hip_y=1.06, armored=True)
    l_arm = build_human_arm( 1, shoulder_y=1.54, shoulder_x=0.256, with_shield="heater")
    r_arm = build_human_arm(-1, shoulder_y=1.54, shoulder_x=0.256, with_weapon="broadsword", weapon_scale=1.12)
    return NodeDef("BodyRoot", (0, 0, 0), mesh=body, children=[head, l_leg, r_leg, l_arm, r_arm])


# =============================================================================
# 4. KNIGHT — Proud Marwari Warhorse + Armored Cavalry Lancer (~2.56m)
# =============================================================================
def build_knight():
    mount_y, h_mb, mount_head, leg_nodes = build_warhorse_parts(scale=1.02, with_saddle=True, with_harness=False)
    for s in (-1, 1):
        h_mb.add_curved_tube([(s*0.08, 0.64, 0.90), (s*0.21, 0.50, 0.52), (s*0.24, 0.46, 0.20)],
                             [(0.012, 0.012)] * 3, MAT_LEATHER, segs=6, subdivide=2)

    r_mb = MeshBuilder()
    add_human_torso(r_mb, y_pelvis=0.04, style="knight", scale_w=0.96)
    for s in (-1, 1):
        knee = (s * 0.300, -0.14, 0.20)
        ankle = (s * 0.308, -0.44, 0.07)
        r_mb.add_taper_tube((s * 0.14, 0.04, 0.0), knee, 0.088, 0.088, 0.066, 0.066, MAT_CLOTH, segs=10)
        r_mb.add_sphere(knee, (0.056, 0.056, 0.056), MAT_ARMOR, segs=10, rings=6)
        r_mb.add_taper_tube(knee, ankle, 0.060, 0.062, 0.046, 0.046, MAT_LEATHER, segs=10)
    r_head_mb = MeshBuilder(); add_human_head(r_head_mb, head_style="knight", y_offset=0.0)
    r_head = NodeDef("HeadPivot", (0, 0.50, 0.01), mesh=r_head_mb)
    r_larm = build_human_arm( 1, shoulder_y=0.44, shoulder_x=0.228, with_shield="heater")
    r_rarm = build_human_arm(-1, shoulder_y=0.44, shoulder_x=0.228, with_weapon="lance", weapon_scale=0.92)
    rider = NodeDef("BodyRoot", (0, 0.36, -0.02), mesh=r_mb, children=[r_head, r_larm, r_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=h_mb, children=[mount_head, *leg_nodes, rider])


# =============================================================================
# 5. BISHOP — MASSIVE Towering Chola/Pandiyan Royal War Elephant! (~3.08m!)
# Back rises to y=1.98m, shoulders ~2.04m — CLEARLY TOWERING over the 2.24m King!
# =============================================================================
def build_bishop():
    # Massive ground clearance so legs stand tall & majestic (y_back = 1.98m!)
    mount_y = 1.24
    e_mb = MeshBuilder()

    # Authentic Asian elephant barrel profile: domed high shoulders, sloped massive hindquarters
    raw_profiles = [
        (-0.88, 0.14, 0.22, 0.26),
        (-0.68, 0.24, 0.50, 0.52),
        (-0.34, 0.30, 0.58, 0.60),
        ( 0.06, 0.36, 0.59, 0.64),
        ( 0.44, 0.39, 0.55, 0.66),
        ( 0.72, 0.32, 0.42, 0.52),
        ( 0.86, 0.22, 0.20, 0.24),
    ]
    profiles = sample_ring_profiles(raw_profiles, steps_per_seg=2)
    segs = 22
    body_rings = [
        [(math.cos(2*math.pi*i/segs)*rx, yc + math.sin(2*math.pi*i/segs)*ry, z) for i in range(segs)]
        for (z, yc, rx, ry) in profiles
    ]
    e_mb.add_loft(body_rings, MAT_MOUNT, smooth=True)

    # Muscular broad shoulders & heavy hip haunches blended cleanly into torso
    for s in (-1, 1):
        e_mb.add_sphere((s * 0.33, 0.24, 0.46), (0.28, 0.40, 0.34), MAT_MOUNT, segs=14, rings=8)
        e_mb.add_sphere((s * 0.31, 0.20, -0.48), (0.27, 0.36, 0.32), MAT_MOUNT, segs=14, rings=8)
    # Thick wrinkled neck blending massive skull smoothly into shoulders (ZERO neck gap!)
    e_mb.add_curved_tube(
        [(0, 0.36, 0.36), (0, 0.38, 0.62), (0, 0.34, 0.78)],
        [(0.44, 0.48), (0.42, 0.46), (0.37, 0.41)],
        MAT_MOUNT, segs=16, subdivide=2
    )
    # Thick rope-like tufted tail
    e_mb.add_curved_tube([(0, 0.22, -0.82), (0, -0.18, -0.96), (0, -0.56, -0.93)],
                         [(0.056, 0.056), (0.036, 0.036), (0.062, 0.048)], MAT_MOUNT, segs=8, subdivide=2)

    # Royal velvet caparison blanket hugging curved flanks with double gold border & bell tassel
    for s in (-1, 1):
        e_mb.add_box((0.068, 0.62, 0.88), (s * 0.635, 0.40, -0.02), (0, 0, s * 0.06), MAT_ACCENT)
        e_mb.add_box((0.080, 0.084, 0.91), (s * 0.660, 0.11, -0.02), (0, 0, s * 0.06), MAT_TRIM)
        for tz in (-0.34, 0.0, 0.30):
            e_mb.add_sphere((s * 0.672, 0.04, tz), (0.036, 0.046, 0.036), MAT_TRIM, segs=8, rings=5)
    e_mb.add_box((1.28, 0.075, 0.90), (0, 0.72, -0.02), (0, 0, 0), MAT_ACCENT)

    # Ornate carved gilded Chola/Pandiyan temple howdah pavilion (ambari)
    hw_y = 0.75
    e_mb.add_box((0.88, 0.088, 0.78), (0, hw_y, -0.02), (0, 0, 0), MAT_WOOD)
    e_mb.add_box((0.86, 0.18, 0.055), (0, hw_y + 0.125, -0.38), (0, 0, 0), MAT_ACCENT)
    for s in (-1, 1):
        e_mb.add_box((0.055, 0.18, 0.74), (s * 0.40, hw_y + 0.125, -0.02), (0, 0, 0), MAT_ACCENT)
        e_mb.add_box((0.070, 0.062, 0.76), (s * 0.40, hw_y + 0.25, -0.02), (0, 0, 0), MAT_TRIM)
    e_mb.add_box((0.86, 0.062, 0.070), (0, hw_y + 0.25, -0.38), (0, 0, 0), MAT_TRIM)
    for sx in (-1, 1):
        for sz in (-1, 1):
            px, pz = sx * 0.40, -0.02 + sz * 0.36
            e_mb.add_taper_tube((px, hw_y + 0.02, pz), (px, hw_y + 0.34, pz), 0.044, 0.044, 0.036, 0.036, MAT_TRIM, segs=10)
            e_mb.add_sphere((px, hw_y + 0.385, pz), (0.048, 0.060, 0.048), MAT_TRIM, segs=10, rings=6)

    # Massive sculpted Asian Elephant Head — twin-domed brow, real huge fan ears, thick tusks!
    mh_mb = MeshBuilder()
    mh_mb.add_sphere((0, 0.08, 0.12), (0.41, 0.44, 0.37), MAT_MOUNT, segs=20, rings=12)
    # High forehead twin parietal domes (unmistakable royal Asian elephant!)
    for s in (-1, 1):
        mh_mb.add_sphere((s * 0.165, 0.28, 0.19), (0.195, 0.195, 0.190), MAT_MOUNT, segs=14, rings=8)
        # Cheek/jaw temple muscle ridges & deep-set dark intelligent eye
        mh_mb.add_sphere((s * 0.27, -0.08, 0.20), (0.14, 0.19, 0.16), MAT_MOUNT, segs=12, rings=6)
        mh_mb.add_sphere((s * 0.328, 0.10, 0.338), (0.032, 0.032, 0.032), MAT_IRIS, segs=8, rings=5)
        mh_mb.add_box((0.056, 0.022, 0.030), (s * 0.326, 0.145, 0.330), (0, -s * 0.5, s * 0.12), MAT_MOUNT)

        # TRUE LARGE CURVED ASIAN ELEPHANT EARS (swept broad fan silhouette, NOT mouse discs!)
        ear_pts = [
            (s * 0.36, 0.28, -0.06),
            (s * 0.64, 0.20, -0.12),
            (s * 0.72, -0.06, -0.18),
            (s * 0.54, -0.36, -0.18),
        ]
        ear_rads = [(0.12, 0.05), (0.28, 0.054), (0.24, 0.046), (0.10, 0.034)]
        mh_mb.add_curved_tube(ear_pts, ear_rads, MAT_MOUNT, segs=12, subdivide=2)
        mh_mb.add_sphere((s * 0.58, 0.04, -0.12), (0.28, 0.34, 0.040), MAT_MOUNT, segs=12, rings=6, rot=(0.06, -s * 0.34, -s * 0.14))
        # Subtle gold ceremonial ear rim bead
        mh_mb.add_sphere((s * 0.72, 0.04, -0.15), (0.028, 0.055, 0.028), MAT_TRIM, segs=8, rings=5)

        # Massive sweeping curved ivory war tusks w/ triple bronze collars & sharp gold spear tips!
        tusk_pts = [
            (s * 0.21, -0.18, 0.30),
            (s * 0.30, -0.34, 0.62),
            (s * 0.33, -0.22, 0.96),
            (s * 0.25,  0.04, 1.18),
        ]
        tusk_rad = [(0.082, 0.076), (0.068, 0.064), (0.048, 0.044), (0.018, 0.018)]
        mh_mb.add_curved_tube(tusk_pts, tusk_rad, MAT_IVORY, segs=12, subdivide=2)
        mh_mb.add_taper_tube((s * 0.30, -0.32, 0.56), (s * 0.312, -0.29, 0.67), 0.076, 0.070, 0.070, 0.065, MAT_TRIM, segs=12)
        mh_mb.add_taper_tube((s * 0.278, -0.05, 1.09), (s * 0.246,  0.07, 1.21), 0.034, 0.032, 0.010, 0.010, MAT_TRIM, segs=10)

    # Ornate South Indian Golden NETTIPATTAM forehead headdress plate!
    mh_mb.add_curved_tube([(0, 0.42, 0.33), (0, 0.24, 0.46), (0, 0.06, 0.49)],
                          [(0.125, 0.026), (0.148, 0.028), (0.118, 0.024)], MAT_TRIM, segs=10, subdivide=2)
    mh_mb.add_sphere((0, 0.28, 0.485), (0.052, 0.064, 0.024), MAT_GEM, segs=10, rings=5)

    # Thick muscular wrinkled S-curved Asian elephant trunk reaching gracefully near the stone!
    tk_mb = MeshBuilder()
    trunk_pts = [
        (0,  0.08, -0.04),
        (0, -0.18,  0.16),
        (0, -0.46,  0.26),
        (0, -0.78,  0.22),
        (0, -1.00,  0.29),
        (0, -0.96,  0.46),
    ]
    trunk_rad = [(0.190, 0.178), (0.150, 0.140), (0.116, 0.110), (0.088, 0.084), (0.066, 0.062), (0.048, 0.044)]
    tk_mb.add_curved_tube(trunk_pts, trunk_rad, MAT_MOUNT, segs=16, subdivide=3, wrinkle_amp=0.075, wrinkle_freq=11.0)
    trunk = NodeDef("TrunkPivot", (0, -0.08, 0.40), mesh=tk_mb)
    mount_head = NodeDef("MountHead", (0, 0.26, 0.62), mesh=mh_mb, children=[trunk])

    # 4 MASSIVE wrinkled columnar legs grounded cleanly at y = 0 w/ broad flat pads & 5 ivory toenails!
    leg_nodes = []
    for name, lx, lz in [
        ("MountLeg_FL",  0.34,  0.46),
        ("MountLeg_FR", -0.34,  0.46),
        ("MountLeg_BL",  0.34, -0.48),
        ("MountLeg_BR", -0.34, -0.48),
    ]:
        lmb = MeshBuilder()
        lmb.add_curved_tube(
            [(0, 0.18, 0), (0, -mount_y * 0.48, 0.032), (0, -mount_y + 0.10, 0.022), (0, -mount_y + 0.02, 0.024)],
            [(0.222, 0.236), (0.182, 0.194), (0.174, 0.184), (0.214, 0.226)],
            MAT_MOUNT, segs=16, subdivide=2, wrinkle_amp=0.045, wrinkle_freq=5.0
        )
        # Golden royal ankle bangle (kolusu/anklet)
        lmb.add_taper_tube((0, -mount_y + 0.24, 0.02), (0, -mount_y + 0.30, 0.02), 0.188, 0.196, 0.186, 0.194, MAT_TRIM, segs=14, smooth=False)
        for ti in (-2.0, -1.0, 0.0, 1.0, 2.0):
            lmb.add_sphere((ti * 0.052, -mount_y + 0.042, 0.222 - abs(ti) * 0.015), (0.028, 0.028, 0.024), MAT_IVORY, segs=6, rings=4)
        leg_nodes.append(NodeDef(name, (lx, 0.0, lz), mesh=lmb))

    # Royal commander seated proudly inside the tall golden howdah!
    c_mb = MeshBuilder()
    add_human_torso(c_mb, y_pelvis=0.04, style="soldier", scale_w=0.96)
    c_head_mb = MeshBuilder(); add_human_head(c_head_mb, head_style="mahout", y_offset=0.0)
    c_head = NodeDef("HeadPivot", (0, 0.50, 0.01), mesh=c_head_mb)
    c_larm = build_human_arm( 1, shoulder_y=0.44, shoulder_x=0.224, with_shield="round")
    c_rarm = build_human_arm(-1, shoulder_y=0.44, shoulder_x=0.224, with_weapon="spear", weapon_scale=0.90)
    commander = NodeDef("BodyRoot", (0, hw_y + 0.10, -0.02), mesh=c_mb, children=[c_head, c_larm, c_rarm])

    return NodeDef("MountPivot", (0, mount_y, 0), mesh=e_mb, children=[mount_head, *leg_nodes, commander])


# =============================================================================
# 6. ROOK — Imperial Chola/Pandiyan War Chariot PULLED BY COLOR-MATCHED HORSE!
# Uses Mat_Mount so White (Chola) = WHITE horse, Black (Pandiyan) = BLACK horse!
# =============================================================================
def build_chariot_wheel(name, x_pos, z_pos, radius=0.44):
    mb = MeshBuilder()
    segs = 24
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
        mb.add_taper_tube((0.0, 0.0, 0.0), p1, 0.024, 0.024, 0.018, 0.018, MAT_TRIM if i % 2 == 0 else MAT_WOOD, segs=8)
    mb.add_taper_tube((-0.11, 0.0, 0.0), (0.11, 0.0, 0.0), 0.100, 0.100, 0.080, 0.080, MAT_TRIM, segs=16, smooth=False)
    return NodeDef(name, (x_pos, radius + 0.02, z_pos), mesh=mb)


def build_rook():
    cart_z = -0.34
    deck_y = 0.44
    pole_x, pole_z = -0.45, cart_z - 0.35

    b_mb = MeshBuilder()
    b_mb.add_uv_quad_banner(0.0, 0.0, 0.0, 0.54, 0.68, MAT_BANNER)
    banner = NodeDef("BannerCloth", (pole_x, 2.30, pole_z), mesh=b_mb)

    # PULLING WARHORSE (scaled 0.72x so chariot + horse fit cleanly inside 2.0m square!)
    # Uses Mat_Mount => White side (Chola) = WHITE horse, Black side (Pandiyan) = BLACK horse!
    horse_z = 0.52
    horse_sc = 0.72
    h_mount_y, horse_mb, horse_head, horse_legs = build_warhorse_parts(
        scale=horse_sc, with_saddle=False, with_harness=True
    )
    horse_node = NodeDef("MountPivot", (0, h_mount_y, horse_z), mesh=horse_mb, children=[horse_head, *horse_legs])

    d_y = deck_y + 0.04
    c_torso = MeshBuilder()
    add_human_torso(c_torso, y_pelvis=d_y + 0.76, style="soldier", scale_w=0.95)
    c_mb2 = MeshBuilder()
    c_mb2.add_box((1.00, 0.095, 0.74), (0, deck_y, cart_z), (0, 0, 0), MAT_WOOD)
    c_mb2.add_taper_tube((-0.64, deck_y + 0.02, cart_z), (0.64, deck_y + 0.02, cart_z), 0.060, 0.060, 0.060, 0.060, MAT_ARMOR, segs=12)
    for ang, px, pz, pw in [
        ( 0.0,    0.0,  0.37, 0.32),
        ( 0.28,  0.23,  0.33, 0.19),
        (-0.28, -0.23,  0.33, 0.19),
        ( 0.68,  0.38,  0.24, 0.17),
        (-0.68, -0.38,  0.24, 0.17),
        ( 1.12,  0.46,  0.11, 0.17),
        (-1.12, -0.46,  0.11, 0.17),
    ]:
        c_mb2.add_box((pw, 0.48, 0.064), (px, deck_y + 0.27, cart_z + pz), (0, ang, 0), MAT_ARMOR)
        c_mb2.add_box((pw + 0.02, 0.062, 0.084), (px, deck_y + 0.51, cart_z + pz), (0, ang, 0), MAT_TRIM)
    c_mb2.add_sphere((0, deck_y + 0.28, cart_z + 0.42), (0.128, 0.128, 0.046), MAT_TRIM, segs=16, rings=7)
    c_mb2.add_sphere((0, deck_y + 0.28, cart_z + 0.462), (0.046, 0.046, 0.020), MAT_GEM, segs=10, rings=5)
    for s in (-1, 1):
        c_mb2.add_box((0.062, 0.38, 0.50), (s * 0.480, deck_y + 0.22, cart_z - 0.10), (0, 0, 0), MAT_WOOD)
        c_mb2.add_box((0.084, 0.054, 0.54), (s * 0.480, deck_y + 0.42, cart_z - 0.10), (0, 0, 0), MAT_TRIM)
        c_mb2.add_taper_tube((s * 0.480, deck_y + 0.04, cart_z - 0.34), (s * 0.480, deck_y + 0.46, cart_z - 0.34), 0.036, 0.036, 0.028, 0.028, MAT_TRIM, segs=10)
        # Wooden harness shafts & arched brass yoke connecting chariot prow to horse collar
        c_mb2.add_taper_tube((s * 0.25, deck_y + 0.16, cart_z + 0.34), (s * 0.20, h_mount_y + 0.18 * horse_sc, horse_z + 0.22 * horse_sc), 0.032, 0.032, 0.026, 0.026, MAT_WOOD, segs=8)
        c_mb2.add_curved_tube(
            [(s * 0.06, h_mount_y + 0.48 * horse_sc, horse_z + 0.62 * horse_sc),
             (s * 0.20, deck_y + 0.90, cart_z + 0.48),
             (s * 0.14, deck_y + 0.96, cart_z + 0.12)],
            [(0.011, 0.011)] * 3, MAT_LEATHER, segs=6, subdivide=2
        )
    c_mb2.add_taper_tube((pole_x, deck_y + 0.04, pole_z), (pole_x, 2.38, pole_z), 0.025, 0.025, 0.019, 0.019, MAT_WOOD, segs=10)
    c_mb2.add_sphere((pole_x, 2.42, pole_z), (0.046, 0.062, 0.046), MAT_TRIM, segs=10, rings=6)
    c_mb2.merge(c_torso, tz=cart_z - 0.02)

    d_head_mb = MeshBuilder(); add_human_head(d_head_mb, head_style="charioteer", y_offset=0.0)
    d_head = NodeDef("HeadPivot", (0, d_y + 1.21, cart_z - 0.02), mesh=d_head_mb)
    d_lleg = build_human_leg( 1, hip_y=0.76, armored=True); d_lleg.pos = ( 0.128, d_y + 0.76, cart_z - 0.02)
    d_rleg = build_human_leg(-1, hip_y=0.76, armored=True); d_rleg.pos = (-0.128, d_y + 0.76, cart_z - 0.02)
    d_larm = build_human_arm( 1, shoulder_y=d_y + 1.16, shoulder_x=0.220, with_shield="round")
    d_larm.pos = (d_larm.pos[0], d_larm.pos[1], cart_z - 0.02)
    d_rarm = build_human_arm(-1, shoulder_y=d_y + 1.16, shoulder_x=0.220, with_weapon="spear", weapon_scale=0.88)
    d_rarm.pos = (d_rarm.pos[0], d_rarm.pos[1], cart_z - 0.02)

    wheel_l = build_chariot_wheel("Wheel_L",  0.58, cart_z, radius=0.44)
    wheel_r = build_chariot_wheel("Wheel_R", -0.58, cart_z, radius=0.44)

    return NodeDef("BodyRoot", (0, 0, 0), mesh=c_mb2, children=[
        banner, wheel_l, wheel_r, horse_node, d_head, d_lleg, d_rleg, d_larm, d_rarm
    ])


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
        {"name": mn, "doubleSided": (mn == "Mat_Banner"),
         "pbrMetallicRoughness": {"baseColorFactor": [1,1,1,1], "metallicFactor": 0.1, "roughnessFactor": 0.6}}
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

    def emit_node(nd):
        nonlocal total_tris, total_prims
        child_indices = [emit_node(ch) for ch in nd.children]
        node_obj = {"name": nd.name}
        if nd.pos != (0, 0, 0):
            node_obj["translation"] = [round(v, 5) for v in nd.pos]
        if nd.mesh and nd.mesh.buckets:
            prims = []
            for mat_id in sorted(nd.mesh.buckets.keys()):
                b = nd.mesh.buckets[mat_id]
                if not b["idx"]:
                    continue
                pos_acc = add_vec_acc(b["pos"], 3, with_minmax=True)
                nrm_acc = add_vec_acc(b["nrm"], 3)
                col_acc = add_vec_acc(b["col"], 4)
                uv_acc  = add_vec_acc(b["uv"],  2)
                idx_acc = add_idx_acc(b["idx"])
                prims.append({
                    "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc, "COLOR_0": col_acc, "TEXCOORD_0": uv_acc},
                    "indices": idx_acc,
                    "material": mat_id,
                })
                total_tris += len(b["idx"]) // 3
                total_prims += 1
            if prims:
                mesh_idx = len(meshes)
                meshes.append({"name": f"{nd.name}_Mesh", "primitives": prims})
                node_obj["mesh"] = mesh_idx
        if child_indices:
            node_obj["children"] = child_indices
        n_idx = len(nodes)
        nodes.append(node_obj)
        return n_idx

    root_idx = emit_node(root_node)
    while len(bin_buf) % 4 != 0:
        bin_buf.append(0)

    gltf = {
        "asset": {"version": "2.0", "generator": "GraniteEmpire-CholaPandiyan-Sculptor"},
        "scene": 0,
        "scenes": [{"nodes": [root_idx]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_buf)}],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_buf)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_buf), 0x004E4942))
        f.write(bin_buf)
    print(f"Built {os.path.basename(filepath):11s}: {len(nodes):2d} nodes, {total_prims:2d} prims, {total_tris:5d} tris, {total_len//1024:4d} KB")


def main():
    builders = {
        "pawn.glb": build_pawn,
        "knight.glb": build_knight,
        "bishop.glb": build_bishop,
        "rook.glb": build_rook,
        "queen.glb": build_queen,
        "king.glb": build_king,
    }
    for fname, fn in builders.items():
        write_glb(fn(), os.path.join(OUT_DIR, fname))


if __name__ == "__main__":
    main()
