# Granite Empire Chess — Fix Plan & Model Redesign Guide

This document explains **what is broken, why, and exactly how to fix it** in the current codebase — no code changes are included here, only the concrete plan, values, and references so a developer (or the next AI session) can implement it quickly.

Live URL: `https://vijay3695.github.io/chess-empire/` (deployed from `main` via `.github/workflows/deploy-pages.yml`).

---

## 0. TL;DR — The three problems and their real causes

| Symptom | Real cause | Fix in one line |
|---|---|---|
| **Game gets "stuck" on a kill / capture** | Not one deadlock. The WebGL2 build runs at ~12 FPS idle and **< 1 FPS during a capture**. Every piece is 63–118 separate meshes, 32 pieces × 4-split shadow map ≈ **15,000+ draw calls/frame**, and every capture spawns brand-new particle systems + materials that compile new WebGL shaders mid-animation. Frame time blows past the tween deadlines (`2100 ms`) and the controller's `6 s` safety timeout, so the kill animation appears frozen in slow motion while it "recovers". | Cut draw calls ~10× (merge models), pool FX + pre-warm at boot, shorten/harden the kill timeline, lower the safety timeout. |
| **Models look like blobs, not humans or animals** | The pieces are built as "prop / chess-piece base + a small torso stuck on top": king and queen have floor-length cones instead of legs, the rook is a round tub with a torso poking out, the knight's horse has a giant chest disc, the bishop's elephant has a flat gold face mask, and oversized pauldrons/shields/helmets dominate the silhouette. There is no complete human body and no real animal anatomy in the geometry. | Rebuild or replace the models with complete human figures, readable horse and elephant anatomy, a real open chariot, and body-scaled gear. See Part 3. |
| **Black (Obsidian) pieces are barely visible** | Palette is dark-on-dark: black cloth `(0.14, 0.14, 0.17)`, black horse `(0.15, 0.14, 0.18)`, dark armor `(0.28, 0.30, 0.38)` with a dark obsidian texture, ambient light only `0.20`, and the dark squares are `(0.08, 0.08, 0.11)`. | Brighten the Obsidian palette (steel-blue + bronze + indigo cloth), raise ambient/rim light, lift dark tile albedo, add a subtle team-colour underglow ring. See Part 4. |

Everything below is written against the current file layout:

- `scripts/main_controller.gd` (1588 lines) — turn flow, capture sequence, safety timeout, recovery
- `scripts/piece_rig.gd` (1292 lines) — model loading, palette binding, details, move/attack/defeat animations
- `scripts/piece_material_library.gd` (456 lines) — per-side material palette
- `scripts/battlefield_builder.gd` (1309 lines) — board, lighting, quality tiers, all capture FX
- `scripts/camera_rig.gd` (497 lines) — tactical/cinematic/POV camera
- `scripts/ui_manager.gd` — settings defaults (`config_graphics = 2`, `config_cinematic = true` at lines 80–82)
- `assets/models/*.glb` — the six generated piece models
- `assets/shaders/royal_armor.gdshader` — triplanar PBR armor shader
- `project.godot` — `msaa_3d=1`, directional shadow `2048`

---

## 1. Why the game is stuck on "killing"

### 1.1 The capture flow today

`main_controller.gd::_execute_move_sequence()` (lines 768–994), capture branch (lines 828–887):

1. `camera_rig.focus_capture_duel(...)` moves the camera to a close-up duel shot.
2. `await` a real-time `0.14 s` timer.
3. `await attacker_node.animate_attack_strike(target_world, victim_node, clash_cb, impact_cb)`.
4. `_process()` (line 54–57) watches `_is_animating`; if it exceeds `_anim_timeout_ms` (`DEFAULT_ANIM_TIMEOUT_MS = 6000`, line 32) it logs `"Combat/move animation exceeded safety timeout; recovering turn state."` and calls `_force_complete_turn_transition()` (line 677).

`piece_rig.gd::animate_attack_strike()` (lines 832–1104) is a chain of **six awaited tween phases**:

| Phase | Lines | Tween time | `_await_tween_safe` cap |
|---|---|---|---|
| Turn toward target | 865–867 | 0.08 s | 0.28 s |
| Charge to clash range | 886–925 | 0.24–0.40 s | 0.60 s |
| Wind-up | 941–981 | 0.12–0.14 s | 0.35 s |
| Recoil | 994–1001 | 0.08 s | 0.25 s |
| Killing blow lunge | 1010–1052 | 0.10–0.12 s | 0.35 s |
| Hold | 1067–1069 | 0.20 s | 0.35 s |
| Step onto square | 1077–1102 | 0.20 s | 0.40 s |

Hard deadline: `deadline_ms = Time.get_ticks_msec() + 2100` (line 839). `_await_tween_safe()` (lines 460–485) polls `get_tree().process_frame` and falls back to real wall-clock timeouts.

`animate_defeat()` (lines 1108–1186) has its own 3-phase chain (jolt → fall → sink) and a real-time `1.6 s` failsafe `queue_free()`.

### 1.2 Root causes (all of them, in order of impact)

**A. Frame-time collapse during the cinematic close-up (the dominant cause).**
- Each piece model is 63–118 separate mesh primitives. 32 pieces ≈ **2,000 – 2,700 draw calls before shadows** (plus ~15 runtime `MeshInstance3D` facial details + 8 shield rivets added per piece in `piece_rig.gd::_attach_character_details()`, lines 272–401).
- The sun light uses `SHADOW_PARALLEL_4_SPLITS` (`battlefield_builder.gd:122`), so shadow-casting geometry is drawn **4 more times** → **~12,000–15,000 draw calls/frame**.
- Each piece uses 9–11 materials, most with `uv1_triplanar = true` (9× texture samples per fragment) and the armor shader (`royal_armor.gdshader`) does **3× albedo + 3× roughness + 3× normal triplanar samples per pixel** (lines 38–51).
- The capture camera (`focus_capture_duel`, `camera_rig.gd:168–271`) pushes in to distance `6.9–8.8` with pitch around `-21°`: two pieces fill most of the viewport, so those heavy shaders run per-pixel at full screen resolution (`canvas_resize_policy=2`, DPR 2.5 → ~1217×800 backing buffer) on integrated/WebGL2 GPUs.
- **Result measured live:** ~12–13 FPS idle (`avgMs 73.7`), **~0.3 FPS during the capture probe**. Each phase of `animate_attack_strike` then takes 1–3 real seconds, blows through the `2100 ms` deadline and the `6 s` controller timeout → the player sees a frozen, half-finished kill animation.

**B. Every capture allocates and compiles new rendering resources at the worst moment.**
`battlefield_builder.gd` creates brand-new objects on every capture:
- `spawn_impact_burst()` (lines 800–869): 2 `TorusMesh` + 2 new `StandardMaterial3D` (glow) + 1 `GPUParticles3D` + `ParticleProcessMaterial` + `BoxMesh` + material + `CurveTexture`.
- `spawn_steel_sparks()` (lines 932–1035): `SphereMesh` + glow material + 2 `GPUParticles3D` systems with their own process materials, meshes, materials and curves.
- `spawn_blood_splatter()` (lines 1038–1167): 2 more `GPUParticles3D` systems (54–86 droplets, 24–42 mist quads), 2–4 blood decal meshes **each with a new material** (up to 28 persistent decals).
- `spawn_dust_puff()` (lines 888–929): another `GPUParticles3D`.

In WebGL2, each new material/particle configuration can trigger a **shader program compilation** (tens to hundreds of milliseconds, sometimes seconds on ANGLE/Intel), on top of spawning hundreds of particles inside the frame where the hit-stop already slows time. That is why the stall is concentrated exactly in the "killing" moment.

**C. The animation/recovery chain is fragile under frame drops.**
- The per-phase `_await_tween_safe` caps add up to **2.58 s** while the function deadline is **2.1 s**; on a slow frame the function can bail at any phase boundary via `finish_immediately`, which is called from a lambda that also triggers `animate_defeat()`; timing then depends on which phase the deadline fell in.
- Tweens are created with `create_tween()` on nodes; `set_ignore_time_scale(true)` is used, but the controller's `_trigger_hitstop()` (lines 1004–1021) sets `Engine.time_scale` to `0.28–0.35` using real-time timers, so FX tweens (created **without** `set_ignore_time_scale(true)`, e.g. `spawn_impact_burst`, `spawn_blood_splatter`, `launch_checkmate_spear`) run on scaled time while piece tweens run on real time.
- If the 6 s controller timeout fires mid-sequence, `_force_complete_turn_transition()` (lines 677–737) calls `cancel_action()` on every piece. For an already-defeated piece `cancel_action()` calls `queue_free()` (piece_rig.gd:446–448); `_verify_and_sync_board_visuals()` (lines 414–438) can then decide a rebuild is needed and `_spawn_all_pieces_from_engine()` **re-instantiates all 32 pieces × ~100 nodes** — another multi-second hitch right at recovery.
- `victim.animate_defeat()` relies on its 1.6 s `queue_free` failsafe, and `animate_attack_strike()` never checks `is_instance_valid(victim)` after awaiting; combined with token changes this leaves timing races that only show up when frames are slow.

**D. Defaults make it worse.**
`ui_manager.gd:80–82` defaults to `config_cinematic = true` and `config_graphics = 2` (High: 4 shadow splits + glow + dust). On the WebGL2 build the default should be Medium/Low with an automatic downgrade if FPS is low.

### 1.3 How to fix it (step by step)

#### Step 1 — Cut draw calls in the models (biggest win, see Part 2)
Merge each GLB so each animated rigid group renders as **1 draw call** instead of 15–45. Expected: **~2,700 → ~300 draw calls**, and ~15,000 → ~900 including shadows. This alone typically moves WebGL2 from ~12 FPS to 40–60 FPS and makes the capture camera cheap.

#### Step 2 — Reduce lighting/shadow/post cost
- `battlefield_builder.gd:122`: `SHADOW_PARALLEL_4_SPLITS` → `SHADOW_PARALLEL_2_SPLITS` (High) and `SHADOW_DISABLED` or 1 split on Low. `directional_shadow_max_distance = 46.0` → `32.0` (only the board needs shadows). Consider `directional_shadow/size=2048` (keep) but `project.godot`: `anti_aliasing/quality/msaa_3d=1` → `0`.
- `set_graphics_quality()` (lines 1286–1308): tier 0 disables fog, glow, torch omni lights, dust; tier 1 should disable glow (it already does), use 2 shadow splits; tier 2 uses 2 splits, not 4.
- `ui_manager.gd`: `config_graphics = 1` (Medium) by default; optionally detect `OS.has_feature("web")` and pick Low/Medium.
- Ambient light is currently `0.20` (line 101) — see Part 4 for the new value (it also helps visibility).

#### Step 3 — Pool and pre-build all capture FX at boot
Refactor `battlefield_builder.gd` so **no new materials/meshes are created during gameplay**:
1. Create shared resources once in `_ready()` / lazily cached in static fields:
   - `TorusMesh` for the shockwave rings (2 sizes), `BoxMesh` for spark needles, `SphereMesh` for embers/blood drops, `QuadMesh` + `_get_soft_disc_texture()` for dust/mist.
   - Cached materials: gold/orange/red glow, spark/ember/blood drop unlit emissive, dust/mist alpha billboard (as today for dust particles), blood decal materials for both splat textures.
   - Cached `ParticleProcessMaterial` + `CurveTexture`/`GradientTexture1D` per effect variant (normal/heavy, gold/red).
2. Instead of fading glow materials per-spawn (e.g. `rtw.tween_property(rmat, "albedo_color:a", 0.0, dur)`), fade the instance: `GeometryInstance3D.transparency` (0 → 1) works with a shared material and needs no material copy.
3. Pre-create a small fixed pool of `GPUParticles3D` nodes at boot (e.g. 2 sparks, 2 embers, 2 dust, 3 blood sprays, 3 mists, 2 impact bursts) with `emitting = false`, `one_shot = true`. On spawn: set `global_position`, `restart()`, `emitting = true`; hide after `lifetime + 0.2 s`. Hide/unhide is cheap and all shaders are compiled during the loading screen.
4. Reduce particle counts (they are invisible at gameplay distance anyway): sparks `42 → 18`, embers `16 → 8`, impact burst `48/34 → 22/14`, dust `36/22 → 16/10`, blood spray `86/54 → 32/20`, mist `42/24 → 16/10`. Reduce `MAX_BLOOD_POOLS` from `28` to `12`.
5. Rings: reuse 2 `MeshInstance3D` per side or simple `queue_free` of a mesh with a shared mesh+material (no new material). Keep tween durations short (`0.25–0.35 s`).

#### Step 4 — Harden and shorten the kill sequence
In `piece_rig.gd::animate_attack_strike()`:
- Replace the six chained awaits + `_await_tween_safe` polling with **one driver tween** on a single `Tween` (or a small state machine in `_process`) that drives position/arm/body/torso directly via `tween_method`, and fire callbacks at fixed timeline marks (`clash` at ~0.28 s, `impact` at ~0.55 s, step onto square by ~0.9 s total). This removes 6 frame-polling loops and the per-phase timeout mismatch.
- Keep one hard deadline (e.g. `1400 ms`): a single `SceneTreeTimer` or `_process` check calls `_finish_attack()` once. `_finish_attack()` must be idempotent and must: fire `on_impact` and `victim.animate_defeat()` if not yet fired, set attacker position to `target_pos`, reset pose, set `_is_animating_action = false`, call `reset_facing()`.
- Always guard with `if not is_inside_tree(): return` and `is_instance_valid(victim)` after awaits, and never `await` a tween whose owner can be freed mid-await.
- Simplify `animate_defeat()` to one ~0.55 s tween (jolt + fall) then a short sink/free at ~0.9 s; keep the failsafe timer but align it (`1.1 s`). Make the victim's defeat animation independent of the attacker (fire-and-forget with its own token), so the attacker can finish even if the victim is freed/rebuilt.
- Make `_trigger_hitstop()` simpler: either remove the `Engine.time_scale` manipulation (it is a major source of timing weirdness and only looks dramatic if frames are stable) or make every FX tween/piece tween explicitly `set_ignore_time_scale(true)` and keep hit-stop ≤ 0.04 s.
- In `main_controller.gd`: lower `DEFAULT_ANIM_TIMEOUT_MS` from `6000` to `3500` and `CHECKMATE_ANIM_TIMEOUT_MS` from `12000` to `8000`; in `_execute_move_sequence()` wrap the post-animation recovery so `_is_animating = false`, camera return and turn update always run even if an anim returns early (use an `anim_tok`/session guard but make sure the early-return paths are only for genuinely cancelled sessions, not for per-piece token changes).
- In `_force_complete_turn_transition()`: avoid calling `_verify_and_sync_board_visuals()` rebuild loops during recovery more than once; `_piece_nodes` is already authoritative from move time, so it should only reposition existing nodes instead of respawning 32 pieces.

#### Step 5 — Verify
- Headless: run the existing controller/edge/engine test scripts (kept outside the repo, previously in `%TEMP%/opencode`); expect `FAILURES: 0`.
- Live: in the deployed page, make 3–4 consecutive captures (incl. one with Cinematic ON and one OFF). Success criteria: no `"Combat/move animation exceeded safety timeout"` warning in the console; the kill completes in ≤ ~1.2 s; attacker lands on the target square; victim disappears; HUD/captured list updates; AI replies.
- Performance: idle ≥ 40 FPS on the same machine/browser; capture ≥ 25 FPS; no multi-second frame in a 5 s `requestAnimationFrame` sample around a capture.

---

## 2. Performance / optimization plan (rendering budget)

### 2.1 Current draw-call math (from the actual GLB files)

| Piece | Mesh nodes (primitives) | Triangles | Materials |
|---|---|---|---|
| Pawn | 63 | 8,824 | 10 |
| Knight | 91 | 13,364 | 10 |
| Bishop | 108 | 15,924 | 11 |
| Rook | 118 | 12,338 | 10 |
| Queen | 70 | 11,580 | 9 |
| King | 71 | 9,488 | 9 |

- 32 pieces × average ~87 primitives ≈ **2,780 draw calls** (plus runtime faces/rivets ≈ 2,700+ MeshInstances, ~15 per piece + 8 rivets).
- Directional shadow with 4 splits redraws shadow casters ≈ 4× → **~13,000+ draw-call submissions**.
- The WebGL2 build is single-threaded, gl_compatibility, ~1217×800 framebuffer, and fill-rate heavy when the capture camera is close.

### 2.2 Target budget

| Metric | Now | Target |
|---|---|---|
| Draw calls / frame (pieces) | ~2,700 | **~300** (1 per rigid group per piece) |
| Materials per piece | 9–11 | **1** (+1 textured banner for rook) |
| Shadow splits | 4 | **2** (High), 1 or off (Low) |
| Per-capture new materials / shaders | ~10–14 | **0** |
| Runtime detail MeshInstances per piece | ~15–23 | **0** (baked into model) |
| FPS idle / capture | ~12 / <1 | **≥ 40 / ≥ 25** |

### 2.3 Model optimization: merge each piece into one mesh per rigid animation group

The rigs only animate a handful of nodes (arms, head, legs, mount parts, wheels, banner, shield, weapons, crown). Everything else under `BodyRoot` is static. So each GLB can be rewritten offline (Python, no Blender needed) into:

- `BodyRoot` — 1 merged `MeshInstance3D` for all static body geometry
- `HeadPivot` — 1 merged mesh (head, helmet, **and baked facial details**)
- `LeftArm`, `RightArm` — 1 merged mesh each
- `LeftLeg`, `RightLeg` — 1 merged mesh each (humanoids)
- `MountPivot`, `MountHead`, `TrunkPivot`, `MountLeg_FL/FR/BL/BR` — 1 merged mesh each (knight/bishop)
- `WeaponNode`, `ShieldPivot`, `CrownNode`, `BannerCloth`, `Wheel_L`, `Wheel_R` — 1 merged mesh each
- For `Rook`, keep the banner cloth as a second surface/material (`Mat_Banner`) because it uses a UV texture.

**How to encode all the materials into one draw call — palette shader:**
Bake per-vertex attributes during the merge:
- `POSITION`, `NORMAL`: transform by each source node's accumulated transform.
- `COLOR_0` (VEC4): `r = material_id / 32.0`, `g = emission_strength` (0–1), `b = 0`, `a = 1`.
- `TEXCOORD_1` (VEC2): `(metallic, roughness)`.
- `TEXCOORD_0`: zero (keep the attribute so the banner surface can use UVs).
- Indices `uint16` (or `uint32` if a group exceeds 65k verts).

One new `ShaderMaterial` per side (white/black) — a `palette.gdshader`:
```glsl
shader_type spatial;
render_mode cull_back, depth_draw_opaque, diffuse_burley, specular_schlick_ggx;
uniform vec4 palette[24]; // rgb = linear albedo, a = emission strength
uniform float rim_strength = 0.35;
uniform vec3 rim_color : source_color = vec3(1.0, 0.92, 0.78);
void fragment() {
    int id = int(COLOR.r * 32.0 + 0.5);
    vec4 c = palette[clamp(id, 0, 23)];
    ALBEDO = c.rgb;
    METALLIC = UV2.x;
    ROUGHNESS = UV2.y;
    RIM = rim_strength;
    RIM_TINT = 0.6;
    EMISSION = c.rgb * c.a * 1.6;
}
```
`COLOR.g` can carry per-vertex extra emission if needed. Material IDs used by the models (extend to 24 for details):
`0 Cloth, 1 Armor, 2 Trim, 3 Skin, 4 Metal, 5 Accent, 6 Banner, 7 Wood, 8 Ivory, 9 Mount, 10 Hair, 11 Leather, 12 Stone, 13 Gem, 14 Sclera, 15 Iris, 16 Kohl, 17 Lip, 18 WarpaintPrimary, 19 WarpaintSecondary, 20 WarpaintGold`.

This removes:
- all triplanar/to-texture sampling (the current `royal_armor` shader does 9 texture fetches per fragment),
- all per-surface `set_surface_override_material()` loops in `piece_rig.gd::_bind_and_recolor_recursive()` (lines 190–256) — replace with a single material override on each merged mesh or rely on the mesh's `Mat_Piece` surface,
- the runtime `_attach_character_details()` (lines 272–401): bake eyes/brows/lips/tilak into the `HeadPivot` merged mesh in Python (same positions/scale math as the GDScript), and bake the 8 shield rivets into `ShieldPivot`. Then delete the `_attach_character_details()` call in `_build_rig()` (line 179). This alone removes ~500–700 MeshInstances across 32 pieces.

Preserve the rig node names (the code binds them by name, see the list in Part 3.4). Remove hidden `WhiteOnly*`/`BlackOnly*` nodes by baking only the visible set per side — or simply fold them into the merged mesh by choosing the right material ID per side if you keep one GLB per piece.

**Time/effort:** a Python converter of ~250–350 lines (parse GLB JSON+BIN, compose transforms, append attributes, write GLB). No Blender required. Optionally keep the script in `tools/` so models are reproducible.

### 2.4 Other CPU/GPU wins
- `piece_rig.gd::_process()` runs on all 32 pieces every frame (idle breathing/turning). Cheap, but you can skip it for pieces whose screen size is tiny or batch it into the controller; not critical after draw calls drop.
- `battlefield_builder.gd::show_selection_and_moves()` creates a new `TorusMesh`/`CylinderMesh`/materials for every legal-move marker on every selection. Pool ~30 marker nodes at boot (or cache the meshes/materials statically) to avoid a hitch on the first click.
- Highlight overlays: 5 meshes per selection group; fine.
- Keep `Config.graphics` default at Medium; let the settings panel stay.
- In `project.godot`: `anti_aliasing/quality/msaa_3d=1` → `0` (2× MSAA at 1217×800 is expensive in WebGL2); `lights_and_shadows/positional_shadow/atlas_size` can drop to `1024` (torch lights have shadows off anyway).

---

## 3. Model design: why the pieces look like blobs (not humans or animals)

Close-up renders of the six current pieces (front 3/4 view, white and black) show the real problem: **the geometry is a chess-piece/prop hybrid with a torso stuck on top, not a human or animal figure.** This has nothing to do with camera distance, facing direction, or head scale — the body itself is missing or buried.

### 3.1 What each piece is built from today, and why it reads as a blob

| Piece | Current construction (from the GLB hierarchy and close-up renders) | Why it reads as a blob |
|---|---|---|
| **Pawn** | Torso + conical helmet + 0.62 m round shield + spear; tunic and boots | The closest to human, but oversized round pauldrons and the large shield cover the torso; head sits straight on the gorget with no neck; the helmet spike/guard hides the face. |
| **Knight** | Horse assembled from rounded ellipsoids/cylinders: body, upright neck tube, head, 4 straight stick legs, tail, a giant gold chest disc, saddle cloth — plus a small rider torso | The ~0.6 m gold chest disc reads as a second head / blob; the horse has no muzzle, jaw, ears, mane crest, knee/hock joints or shaped hooves; the rider is a tiny torso with no visible legs, merged into the horse's back. From the game camera horse + rider are one lump. |
| **Bishop** | Large grey ellipsoid body, flat gold face-mask plate over the forehead, small white stub tusks, trunk cylinder, 4 thick peg legs, dark box howdah, small rider torso on top | No skull/brow or ear silhouette (the flat gold mask replaces the face); tusks are stubby white blobs; legs are featureless pegs; the howdah is a dark box hiding the rider; the rider is tiny and cut off above the box. |
| **Rook** | A round tub ("ChariotParapet", 9 small pillars, lion-relief disc, wheels) with a soldier torso sticking out of the top and a banner | The "chariot" is a cauldron/basket on wheels — there is no chassis, front, draft pole or open car; the wheels overlap the tub; the driver's legs are inside the barrel; from above it is a gold bowl with a head. |
| **Queen** | Floor-length chess-pawn cone (`BattleTunic` 0.68×0.89×0.58 + `QueenPeplum` + `SariGoldHem`), human torso on top, round shield, sword, cape, crown | Literally a chess pawn base with a torso on top: hips, legs and feet are hidden inside the cone; the lower half of the piece is a white/gold cone blob. |
| **King** | Same floor-length bell robe (`BattleTunic` 0.72×0.9×0.58 + `KingCoatHem` + long `RoyalCape`), torso, tall crown, sword; only tiny boots peek out | Same as the queen: the lower half is a robe cone with no legs; crown + pauldrons + cape + robe merge into one tall gold/white mass. |

**Common geometry causes:**
1. **No complete human body.** There is no readable chain of head → neck → shoulders → ribcage → waist → hips → thighs → knees → shins → boots. King and queen have cones instead of legs; the rook driver has no legs; riders' legs are buried in the mount. Only head + shoulders + pauldrons stick out.
2. **The largest volumes are non-human.** Barrel/tub, cones, elephant face mask, horse chest disc, oversized pauldrons and floor capes dominate the silhouette. The human part is only ~15–25% of the visible mass.
3. **Props are oversized and in front of the body.** A 0.62 m shield on a 1.72 m soldier, cheek-plated helmet + gorget swallowing the face, horse chest disc larger than a torso, elephant mask wider than its skull. These read as round lumps.
4. **Limbs and animals are undifferentiated primitives.** Arms and legs are stacked cylinders/cones without joints or taper; horse and elephant lack anatomical landmarks (muzzle/jaw/mane; skull/brow/fan ears/tusked trunk; knees/hocks/hooves).
5. **Noisy procedural PBR textures on tiny curved parts** (hammered gold, brocade) dissolve into sparkly mush at board scale.

### 3.2 The redesign: rebuild the models so they read as humans and animals

**Goal:** every piece must be identifiable as a specific complete human figure, or human + animal, from its geometry alone — before any texture or lighting.

**A. Human figure (pawn, rook driver, knight rider, bishop mahout, king, queen)**
- Construct a complete body first, then dress it. Realistic-to-stylized tabletop proportions (~6.5–7 heads tall):
  - Head 0.22–0.25 m tall (including helmet), connected by a visible neck.
  - Shoulder span ~0.44–0.48 m; chest wider than waist; hips slightly wider than waist.
  - Upper arm ~0.30 m + forearm ~0.26 m + hand ~0.11 m, with elbow bend.
  - Thigh ~0.42 m + shin ~0.42 m + boot/foot ~0.24 m, with a visible knee break.
- **Legs must be visible on the lower half** of every piece: king and queen wear knee-length coats/tassets with greaves and boots underneath — the floor-length cone/robe is removed. The rook driver stands inside an open car so legs are visible above hip height.
- **Shoulders:** fitted pauldrons that add only ~3–5 cm beyond the shoulder joint; no sphere pauldrons.
- **Head:** helmet as a cap/crest that leaves the face oval visible (cheek guards shortened or removed); face with simple dark brows, eyes, nose line and moustache/beard on a clean skin oval at normal human scale.
- **Gear scaled to the body:** shield diameter 0.40–0.45 m held on the left forearm; spear ~2.0–2.2 m held vertically in the right hand; sword blade 0.7–0.85 m; one prop per hand; nothing bulky in front of the chest.

**B. Knight's horse (actual horse anatomy)**
- Body: barrel (≈0.95 m long, 0.45 m deep) + rounded hindquarters + chest, on 4 legs.
- Neck: arched, tapering from the shoulders to the head; a mane crest along the top.
- Head: wedge shape clearly longer than tall, with a muzzle, nostril, jaw/cheek, two upright ears and a forelock; carried forward-down at ~45° (not a vertical tube).
- Legs: 4 jointed legs — upper segment, knee (front) / hock (hind), cannon, fetlock, hoof; front legs straight, hind legs angled at the hock; clearly separated.
- Tail from the dock, hanging behind the hindquarters.
- Caparison/saddle cloth as thin panels following the body; breast strap medallion ≤ 0.18 m (replace the giant gold disc).
- Rider sits in a saddle with visible thighs/calves astride and stirrups; the rider's torso + head rises ~0.95–1.05 m above the horse's back.

**C. Bishop's elephant (actual elephant anatomy)**
- Body: large barrel with high shoulders and a sloping back to the hindquarters; belly line defined.
- Head: domed skull with brow; two large fan-shaped ears (thin plates slightly curled at the top) on both sides; small eyes; tapered trunk hanging in an S-curve; two curved ivory tusks (0.6–0.8 m, oval section) emerging from the jaw.
- Legs: 4 thick pillar legs with visible knees and rounded feet with toenails.
- Remove the flat gold face mask; use a small forehead ornament/headplate (≤ 0.3 m) with a gem.
- Howdah: open four-post seat or low railing on the elephant's back so the mahout's torso, arms and head are clearly visible; howdah smaller than the elephant's back.

**D. Rook's chariot (a real vehicle)**
- Open two-wheeled war chariot: floor (~1.1 m wide × 0.8 m deep), front panel, low side panels rising only to hip height (~0.5–0.55 m), open at the back; axle underneath; two large spoked wheels (diameter 0.9–1.0 m, 12–16 spokes) mounted **outside** the car; draft pole + yoke extending forward.
- Driver stands inside the car with full torso, head, arms and visible legs/feet above the panels, holding reins and a spear; banner pole mounted on the rear corner.

**E. Queen and King**
- Same complete human body as the foot soldiers, not a cone base.
- Queen: fitted armored bodice, knee-length battle skirt with greaves and boots visible, short shoulder cloak that ends above the hips, crown, sword and small shield.
- King: royal cuirass, layered tassets to mid-thigh, greaves and boots, hip-length mantle (not floor-length), tall crown, broadsword.
- Rank identity comes from headgear, colors, weapons and back props — not from replacing the lower body with a chess-piece cone.

### 3.3 How to get there — two practical routes

**Route A — replace the procedural models with real low-poly CC0 models (recommended, fastest way to look like humans/animals).**
1. Sources (all CC0): Quaternius (modular low-poly humans, animals), Kenney (Mini Characters, animal kits), KayKit (Adventurers, medieval props), Poly Pizza (filter CC0: "knight", "soldier", "horse", "elephant", "chariot"). Godot itself ships no character or animal assets — see Part 5.
2. Pick low-poly static/rigid-friendly meshes (≤ 2.5k tris per body part): a humanoid, a horse, an elephant, and either a simple cart/chariot or build the chariot from ~15 clean boxes/cylinders. Avoid high-poly or skinned Mixamo-style characters (too heavy ×32 on WebGL2, licence issues).
3. Assemble each piece under the existing rig pivots (see §3.4): body/legs under `BodyRoot` (or `LeftLeg`/`RightLeg`), head+helmet under `HeadPivot`, arms under `LeftArm`/`RightArm`, shield under `ShieldPivot`, weapon under `WeaponNode`, horse/elephant body under `MountPivot`, animal head under `MountHead`, trunk under `TrunkPivot`, legs under `MountLeg_FL/FR/BL/BR`, chariot wheels under `Wheel_L/R`, banner under `BannerCloth`, crown under `CrownNode`.
4. Normalize each piece: origin between the feet at y = 0, front facing +Z, heights matching `get_hit_height()` in `piece_rig.gd` (pawn 1.72, queen 1.98, knight 2.15, bishop 2.25, king 2.30, rook 2.35); apply all transforms.
5. Recolor per side using the palette from Part 4, then merge per rigid group to 1 draw call per group (Part 2) so the web build stays fast.
6. Save the six results as `assets/models/{pawn,knight,bishop,rook,queen,king}.glb` and keep `LICENSE.txt` files for the source packs.

**Route B — rebuild the existing procedural GLB generator.**
Keep the current rig/node names and rewrite geometry per piece using the specs in §3.2:
1. Write a reusable `build_human()` that returns rigid parts with proper joint positions: pelvis + torso under `BodyRoot`, head + helmet under `HeadPivot`, upper arm + forearm + hand under `LeftArm`/`RightArm`, thigh + shin + boot under `LeftLeg`/`RightLeg`. Use tapered cylinders/rounded boxes, not spheres.
2. Reuse it for pawn, king, queen, rook driver, knight rider and bishop mahout.
3. Rebuild the horse (body + neck + mane + tail in `MountPivot`; wedge head + ears + muzzle in `MountHead`; jointed legs in `MountLeg_*`) and the elephant (body + tail in `MountPivot`; domed head + fan ears in `MountHead`; curved trunk in `TrunkPivot`; pillar legs in `MountLeg_*`; tusks on the head).
4. Rebuild the rook as an open rectangular chariot with outside spoked wheels, draft pole, rear banner pole, and a standing driver.
5. Remove: the queen/king cones and floor robes, the rook tub, the elephant face mask and dark box howdah, the horse chest disc, the oversized 0.62 m shield, and the spherical pauldrons.
6. Export the six GLBs, then run the merge step from Part 2.

### 3.4 Rig node names to preserve (bound in `piece_rig.gd`)

`BodyRoot`, `HeadPivot`, `HeadSculpt` (AABB only — can be baked/removed if you hard-code face scale), `CrownNode`, `RightArm`, `LeftArm`, `LeftLeg`, `RightLeg`, `WeaponNode`, `MountPivot`, `MountHead`, `TrunkPivot`, `BannerCloth`, `ShieldPivot`, `ShieldBody` (AABB only), `Wheel_L`, `Wheel_R`, `MountLeg_FL`, `MountLeg_FR`, `MountLeg_BL`, `MountLeg_BR`, `WhiteOnly*`, `BlackOnly*`, plus mesh names `ElephantCaparison`, `HorseCaparison` (assigned but unused).
Animation semantics to preserve when moving pivots: `_body_base_y` is `BodyRoot.position.y`; arm base rotations are captured at build; legs rotate around their pivot; `MountPivot`/`MountHead`/`TrunkPivot`/`WeaponNode`/`CrownNode` rotations are tweened in attack/defeat/checkmate; `Wheel_L/R` rotate around X.

---

## 4. Why black (Obsidian) pieces are not visible clearly — and exact fixes

### 4.1 Measured cause (current values in the repo)

| Element | Current value (Obsidian/black) | Where | Problem |
|---|---|---|---|
| Tunic / cloth | `Color(0.14, 0.14, 0.17)`, royal `(0.11, 0.11, 0.14)` | `piece_material_library.gd:156–158` | Near-black; lit only by ambient `0.20`. |
| Armor | tint `(0.28, 0.30, 0.38)`, dark obsidian albedo texture, heavy patina `(0.08, 0.09, 0.12)` | `piece_material_library.gd:186–197` | Texture is already dark → multiplied result is ~`0.05–0.15`. |
| Horse / elephant mount | `(0.15, 0.14, 0.18)` / `(0.36, 0.35, 0.40)` | lines 309–321 | Horse is a black blob; elephant reads as a grey rock. |
| Leather / accent / stone | `(0.36, 0.28, 0.24)` / `(0.24, 0.20, 0.24)` / `(0.20, 0.19, 0.24)` | lines 256, 347, 361 | All low value, low saturation. |
| Skin | `(0.50, 0.33, 0.22)` | line 229 | Dark warm brown under blue ambient `(0.24, 0.28, 0.42) × 0.20` → reads grey-brown. |
| Ambient light | color `(0.24, 0.28, 0.42)`, energy **0.20** | `battlefield_builder.gd:100–101` | Almost no fill light; shadow side crushes to black. |
| Key light | `(1.0, 0.89, 0.74) × 0.96`, 4-split shadows, `max_distance 46` | lines 119–127 | Once per pixel from one side; shadowed side + top pieces in the far part of the board are dark. Tone exposure `0.90` reduces further. |
| Dark board squares | albedo `(0.08, 0.08, 0.11)` × `granite_dark.jpg`, roughness 0.22 | lines 155–159 | Black pieces on black squares = zero figure-ground contrast. |
| Fog | density `0.0082`, light `(0.08, 0.07, 0.11)` | lines 105–108 | Adds dark haze over the far (black) army. |
| Gem | sapphire `(0.14, 0.50, 0.96)`, emission `0.85` | lines 366–376 | The only bright part — appears as stray blue dots (visible in the live screenshot). |

Live evidence: the screenshot of the deployed build shows the Obsidian pieces as near-black silhouettes with only blue chest-gem dots and a faint blue rim.

### 4.2 Exact fixes

**A. New Obsidian palette (target sRGB values for the new vertex-colour shader / `get_piece_palette`):**

| Material ID | White (Ivory) | Black (Obsidian) | Metal / Rough / Emission |
|---|---|---|---|
| Cloth | `(0.97, 0.94, 0.86)` royal `(0.98, 0.95, 0.88)` | `(0.25, 0.25, 0.42)` royal `(0.21, 0.21, 0.38)` (deep indigo — not black) | m 0.02 / r 0.85 / e 0 |
| Armor | `(0.90, 0.70, 0.32)` royal `(0.95, 0.75, 0.36)` | `(0.42, 0.47, 0.64)` royal `(0.47, 0.52, 0.70)` (blue steel) | m 0.62 / r 0.30 / e 0 |
| Trim | `(0.98, 0.80, 0.36)` | `(0.93, 0.72, 0.38)` (bright bronze-gold) | m 0.72 / r 0.24 / e 0 |
| Skin | `(0.74, 0.50, 0.34)` | `(0.62, 0.42, 0.29)` | m 0 / r 0.68 / e 0 |
| Metal | `(0.84, 0.87, 0.92)` | `(0.80, 0.84, 0.94)` | m 0.90 / r 0.24 / e 0 |
| Accent | `(0.74, 0.10, 0.10)` crimson | `(0.26, 0.34, 0.68)` royal indigo | m 0.05 / r 0.70 / e 0 |
| Wood | `(0.50, 0.33, 0.18)` | `(0.36, 0.27, 0.21)` | m 0.04 / r 0.75 / e 0 |
| Ivory | `(0.96, 0.92, 0.82)` | `(0.90, 0.86, 0.76)` | m 0.03 / r 0.35 / e 0 |
| Mount | horse `(0.92, 0.88, 0.80)` / elephant `(0.74, 0.70, 0.64)` | horse `(0.38, 0.37, 0.48)` / elephant `(0.52, 0.52, 0.60)` | m 0.05 / r 0.50 (horse), r 0.80 (elephant) |
| Hair | `(0.12, 0.09, 0.08)` | `(0.11, 0.11, 0.16)` | m 0.05 / r 0.60 / e 0 |
| Leather | `(0.64, 0.44, 0.28)` | `(0.44, 0.34, 0.28)` | m 0.04 / r 0.68 / e 0 |
| Stone | `(0.78, 0.74, 0.66)` | `(0.44, 0.44, 0.52)` | m 0 / r 0.75 / e 0 |
| Gem | ruby `(0.95, 0.10, 0.16)` | sapphire `(0.20, 0.55, 1.0)` | m 0.25 / r 0.12 / **e 0.85** |
| Banner | `banner_white_tiger.jpg` | `banner_black_tiger.jpg` | keep texture |

Rule of thumb: **no Obsidian albedo below ~0.25 luminance** except hair/outlines; armor ≥ 0.45; trim ≥ 0.6. Skin stays warm/bright so faces separate from helmets.

**B. Lighting and environment (`battlefield_builder.gd::_setup_lighting_and_env`, lines 86–136):**
- `ambient_light_color = Color(0.50, 0.54, 0.68)` (less saturated blue) and `ambient_light_energy = 0.38` (was 0.20); Low quality `0.30`, Medium `0.36`, High `0.40`.
- `tonemap_exposure = 0.98` (was 0.90).
- Sun: `light_energy = 1.00–1.08`, shift rotation slightly to `(-42, 30, 0)` so front-row pieces catch key light; keep shadows on Medium/High.
- Rim light: `light_energy = 0.58` (was 0.42), color `(0.62, 0.78, 1.0)`, aimed from the camera side/opposite the sun as a cool fill. This draws a crisp outline on Obsidian armor.
- Optional third light: a soft warm `DirectionalLight3D` or `OmniLight3D` from the player's side (no shadows, energy 0.25) to lift the shadowed faces.
- Fog: disable on Medium/High for gameplay clarity or reduce density `0.0082 → 0.0040` and lighten fog color `(0.15, 0.14, 0.20)`.
- `set_graphics_quality()`: update the ambient/torch values consistently (lines 1286–1308).

**C. Board contrast (optional but very effective):**
- Dark tiles: `mat_dark.albedo_color = Color(0.16, 0.16, 0.22)` and `roughness = 0.30` (from `0.08, 0.08, 0.11`).
- Light tiles: `Color(0.78, 0.74, 0.66)` to keep separation.
- Alternatively, keep dark tiles dark and add a **team underglow ring** under each piece: a flat ring (outer radius 0.62) at `y = 0.03` using the piece's accent colour — cool blue/sapphire for Obsidian, warm gold for Ivory, emission ~0.8, no shadows. This makes every piece pop off both tile colours and is easy to toggle (and is only 1 draw call per piece if pooled/instanced, or baked into the piece's shader as an unlit base).

**D. Emissive accents:**
- Gems already glow — keep, raise emission to ~0.9. Add subtle emissive trim on Obsidian (e.g., emission `0.08–0.12` on trim/armor via palette alpha) so the metal never falls to pure black. Do not overdo it.

**E. Verification checklist for visibility:**
- In a live screenshot, the Obsidian front rank must be distinguishable from the black tiles: you should clearly see blue-steel helmets/armor, bronze crowns, indigo tunics, skin-toned faces, and silhouettes at 100% zoom.
- Run a grayscale check (desaturate screenshot): Obsidian armor/cloth should sit at ≥ ~35–40% luminance against tiles ≤ ~20%.
- Check the settings quality Low/Medium/High — Obsidian must stay readable on all tiers (ambient floor ≥ 0.30).

---

## 5. "Why can't you use assets from Godot?" — what Godot actually provides

**Godot Engine does not ship any 3D human, soldier, animal, or chess-piece models.** Out of the box it only includes:
- Primitive meshes: `BoxMesh`, `CapsuleMesh`, `SphereMesh`, `CylinderMesh`, `PrismMesh`, `TorusMesh`, `QuadMesh`, `PlaneMesh`, `TextMesh`/`Label3D`.
- Its default icon/logo, default theme, and a few fonts.
- No character library, no rigged humanoids, no animal models, no human animation library.

The **Godot Asset Library** (`https://godotengine.org/asset-library/asset`) and the editor's AssetLib tab are community-uploaded assets, not bundled with the engine. 3D character/animal packs there are limited and each comes with its own licence; most well-known free humanoid/animal packs are hosted elsewhere:

| Source | Licence | Good for |
|---|---|---|
| **Kenney** (kenney.nl) | CC0 | Stylized low-poly characters, animal kits, props — very cheap to render. |
| **Quaternius** (quaternius.com) | CC0 | Low-poly medieval/fantasy humans, modular characters, animals (GLB/FBX). |
| **KayKit** (kaylousberg.itch.io / GitHub) | CC0 | Adventurers, skeletons, medieval props — consistent stylized low-poly. |
| **Poly Pizza** (poly.pizza) | CC0/CC-BY per model | Searchable low-poly GLB library (search "horse", "elephant", "chariot"). |
| **OpenGameArt** (opengameart.org) | varies (filter CC0) | 2D/3D odds and ends. |
| **Godot Asset Library** | varies per asset | Godot-native addons; 3D model section is thin. |
| **Mixamo / Adobe** | Adobe terms, not CC0 | Rigged humans + animations, but redistribution in a repo is restricted — avoid for a public repo. |
| **Sketchfab** | filter CC0/CC-BY; many are overly detailed | High-poly models are **too heavy** for this WebGL2 build. |

**Why I did not just drop an external model in earlier:**
1. **The current models are custom-generated GLBs whose node names the rig code binds** (`HeadPivot`, `RightArm`, `MountPivot`, `MountLeg_FL`, `Wheel_L`, `BannerCloth`, `CrownNode` …). A downloaded character has different bones/node names, so it needs an adapter/renaming pass — otherwise every animation silently breaks.
2. **Performance budget.** A typical free character is 8k–30k triangles with a skeleton and 1–3 textures; ×32 pieces on single-threaded WebGL2 it would recreate or worsen the draw-call problem unless merged/reduced first.
3. **Chess-rank silhouettes.** A generic soldier doesn't identify pawn/knight/bishop/rook/queen/king; mounts (horse, elephant), chariot, banner and crowns must be assembled around the human base.
4. **Licensing.** Anything added to the repo should be CC0/CC-BY with a committed licence/attribution file.

**Yes, external CC0 assets can and should be used** — that is Route A in §3.3. The practical steps are: download CC0 GLB models (human base, horse, elephant, chariot/props or build the chariot from primitives) → save under `assets/models/` with licence files → map/rename rigid parts to the rig node names in §3.4 (or add `AnimationPlayer` clips and a new driver) → normalize scale/origin → recolor with the Part 4 palette → merge per rigid group (Part 2) → export as the six `assets/models/{pawn,knight,bishop,rook,queen,king}.glb` files.

---

## 6. Prioritized implementation checklist

| Priority | Task | Files | Impact |
|---|---|---|---|
| **P0** | Merge GLBs per rigid group + palette shader + bake face/rivet details | `assets/models/*.glb`, new `assets/shaders/palette.gdshader`, `piece_rig.gd` (`_bind_and_recolor_recursive`, drop `_attach_character_details` call), `piece_material_library.gd` | ~10× fewer draw calls; fixes FPS and capture stall |
| **P0** | Pool FX resources, pre-build at boot, reduce particle counts, cap decals at 12 | `battlefield_builder.gd` (`spawn_*`, `_get_*_texture`, `_ready`) | Removes shader-compile hitches during kills |
| **P0** | Single-timeline `animate_attack_strike`, simplified `animate_defeat`, one idempotent finish path, timeout `6000 → 3500` ms | `piece_rig.gd:832–1186`, `main_controller.gd:31–33, 677–737, 880–887` | Kill never hangs; recovery cheap |
| **P0** | Shadows 4→2 splits (Low: off/1), max distance 32, MSAA off, default graphics Medium | `battlefield_builder.gd:119–127, 1286–1308`, `project.godot`, `ui_manager.gd:82` | +30–50% FPS |
| **P1** | Replace/rebuild the piece models: complete human bodies, real horse and elephant anatomy, open chariot, remove cones/tub/giant discs/face mask, body-scaled gear (Part 3: Route A CC0 assets or Route B generator) | `assets/models/*.glb`, new generator or CC0 assets + rig adapter | Pieces read as humans/animals instead of blobs |
| **P1** | New Obsidian palette, ambient/rim light, tile contrast, optional team underglow | `piece_material_library.gd`, `battlefield_builder.gd:86–159` | Black army clearly visible |
| **P2** | Pool selection/legal-move markers and their materials | `battlefield_builder.gd:554–625` | No first-click hitch |

### Verification commands / steps
- Local headless script checks (keep test scripts **outside** the repo, e.g. `%TEMP%/opencode/test_controller_flow.gd`), run with a Godot 4.x binary:
  `Godot --headless --path . --script <temp>/test_controller_flow.gd` → expect `FAILURES: 0`.
- After model changes, re-import and preview: render each of the six GLBs (white and black) up close from front, side and back, plus a tactical-gameplay screenshot. Judge by silhouette: can you tell it is a human, horse, elephant, chariot, king, queen before reading any HUD text?
- Live test after push (GitHub Actions workflow runs `godot --headless --import` then exports `Web`):
  1. Hard-reload `https://vijay3695.github.io/chess-empire/`.
  2. Sample FPS idle for 5 s (`requestAnimationFrame` counter in the browser console).
  3. Play 3–4 captures with Cinematic ON and OFF; watch console for safety-timeout warnings; confirm the attacker lands, victim disappears, turn advances, AI replies.
  4. Screenshot at default view: white and Obsidian armies both clearly readable.

---

## 7. File/constant quick reference

| What | Where |
|---|---|
| Safety timeout (`6000 ms`, `12000 ms`) | `scripts/main_controller.gd:31–33`, check in `_process` lines 51–61 |
| Capture sequence | `scripts/main_controller.gd:768–994`; recovery `_force_complete_turn_transition()` lines 677–737 |
| Hit-stop time scaling | `scripts/main_controller.gd:1004–1021` |
| Attack/kill animation | `scripts/piece_rig.gd:832–1104` |
| Defeat / knockdown | `scripts/piece_rig.gd:1108–1186` |
| Tween await helper | `scripts/piece_rig.gd:460–485` |
| Runtime face details / rivets | `scripts/piece_rig.gd:272–401` |
| Default camera | `scripts/camera_rig.gd:15–16` (`distance 20.2`, `pitch -46°`); FOV `46` at line 66 |
| Quality defaults | `scripts/ui_manager.gd:80–82` (`config_cinematic = true`, `config_graphics = 2`) |
| Lighting/env | `scripts/battlefield_builder.gd:86–136` |
| Board tiles | `scripts/battlefield_builder.gd:139–230` |
| Shadow splits & quality tiers | `scripts/battlefield_builder.gd:119–127`, `1286–1308` |
| Capture FX | `scripts/battlefield_builder.gd:800–1167`, spear `1169–1283` |
| Dust particles | `scripts/battlefield_builder.gd:767–797` |
| Palette | `scripts/piece_material_library.gd:145–379` (pieces), `382–456` (details) |
| Armor shader (triplanar 9-tap) | `assets/shaders/royal_armor.gdshader` |
| Project renderer settings | `project.godot:69–76` (`msaa_3d=1`, shadow size 2048) |
| Piece model paths | `scripts/piece_rig.gd:4–11` |
| Deploy workflow | `.github/workflows/deploy-pages.yml` (Godot 4.5.2 Web export on push to `main`) |

*This document is a plan only — no game code or assets were modified.*
