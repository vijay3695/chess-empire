# Granite Empire Chess — Fix Plan & Model Redesign Guide

This document explains **what is broken, why, and exactly how to fix it** in the current codebase — no code changes are included here, only the concrete plan, values, and references so a developer (or the next AI session) can implement it quickly.

Live URL: `https://vijay3695.github.io/chess-empire/` (deployed from `main` via `.github/workflows/deploy-pages.yml`).

---

## 0. TL;DR — The three problems and their real causes

| Symptom | Real cause | Fix in one line |
|---|---|---|
| **Game gets "stuck" on a kill / capture** | Not one deadlock. The WebGL2 build runs at ~12 FPS idle and **< 1 FPS during a capture**. Every piece is 63–118 separate meshes, 32 pieces × 4-split shadow map ≈ **15,000+ draw calls/frame**, and every capture spawns brand-new particle systems + materials that compile new WebGL shaders mid-animation. Frame time blows past the tween deadlines (`2100 ms`) and the controller's `6 s` safety timeout, so the kill animation appears frozen in slow motion while it "recovers". | Cut draw calls ~10× (merge models), pool FX + pre-warm at boot, shorten/harden the kill timeline, lower the safety timeout. |
| **Models don't look like humans** | The models *are* humanoid, but at the default camera each piece is only ~80 px tall (a head ≈ 7 px, an eye < 1 px). White pieces are rotated **away** from the white player (`rotation.y = PI`), so you see capes/backs; helmets + shields hide faces and torsos; the Obsidian palette is near-black. | Face own army toward the viewer (or 3/4), zoom camera in, open up helmets/shields, use colour-blocked proportions and a bigger stylized face. |
| **Black (Obsidian) pieces are barely visible** | Palette is dark-on-dark: black cloth `(0.14, 0.14, 0.17)`, black horse `(0.15, 0.14, 0.18)`, dark armor `(0.28, 0.30, 0.38)` with a dark obsidian texture, ambient light only `0.20`, and the dark squares are `(0.08, 0.08, 0.11)`. | Brighten the Obsidian palette (steel-blue + bronze + indigo cloth), raise ambient/rim light, lift dark tile albedo, add a subtle team-colour underglow ring. |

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

## 3. Model design: how to make the pieces look like humans

### 3.1 Why they currently don't read as people

1. **They face away from their owner.** `piece_rig.gd::setup()` (line 64):
   `rotation.y = PI if piece_color == WHITE else 0.0`.
   The models' front is `+Z` (eyes at `z=+0.088`, chest gems at `z≈+0.15`). The white player's camera sits at `+Z` looking north, so **white pieces show their backs** (royal capes, back of helmets) to the player. The black army faces the camera, but it is too dark to read (Part 4).
2. **Too small on screen.** Tactical camera: `default_distance = 20.2`, `default_pitch_deg = -46.0`, `fov = 46` (`camera_rig.gd:15–16, 66`). At 1280×720 the visible height at the focus plane is `2 × 20.2 × tan(23°) ≈ 17.1 m` → **~42 px per metre**. A 2.3 m king is ~97 px, a 0.19 m head is **~8 px**, and the 0.02 m eyes are **< 1 px**. The detailed faces, gem rims and rivets are invisible at the default zoom; only colour blocks and silhouette remain.
3. **Helmets, shields and capes hide the human shape.** Most pawns hold a 0.62 m round shield in front of the torso; the king/queen have long capes behind; the helmet cheek guards + dome cover most of the head. From behind you see only cape + helmet; from the front at 8 px/head you see a blob.
4. **Colour noise and low contrast.** Triplanar textures at ~3 texel/m add high-frequency noise that disappears into grey at distance, while faces/cloth share similar values. The black army is dark-on-dark.
5. **Tiny head-to-body ratio for stylization.** Realistic 1:7.5 head ratio is unreadable at board scale; stylized tabletop miniatures use **1:4.5–1:5.5** (bigger head, shorter legs) and exaggerated weapons/shoulders.

### 3.2 Redesign rules that make them read as humans at gameplay distance

- **Face the player.** Either
  - (recommended) at rest make each army face its own player: White `rotation.y = 0` (toward `+Z`, the white camera) and Black `rotation.y = PI` when viewed from Black's side — note the board camera flips for Black (`camera_rig.gd::flip_side_view`), so "own player" = `+Z` in local side space; or
  - 3/4 stance: rotate rest facing ±30° toward the camera so you see the face and chest, not a flat front.
  Combat/attack/move animations already call `face_world_point()` / `_shortest_yaw_target()` and then `reset_facing()`; update `reset_facing()` (lines 521–527) and `setup()` (line 64) together. If you keep POV mode, keep `base_fwd` in `camera_rig.gd:390–395` pointing toward the enemy so the POV camera frames the hero's face + battlefield.
- **Bring the camera in.** `default_distance = 20.2 → 18.2–18.8`, `default_pitch_deg = -46 → -43`, `camera.fov = 46 → 42`, focus slightly toward the player's side (`_target_focus.z = +0.4` for white). That lifts the piece scale by ~25–30%; a head becomes ~12–14 px, enough for a bold face. `min_distance` can stay `6.2`.
- **Open up the silhouette.**
  - Helmet: remove or shorten cheek guards; move the helm up/back so the whole face (skin oval + eyes + brows + moustache/beard) is visible. Keep the crest/finial for height.
  - Shields: hold them on the left side at ~35–50° out from the torso (`ShieldPivot` rotation.y ≈ `-0.7` to `-0.9`) and reduce diameter by ~15%, so the chest gem, tunic and legs stay visible.
  - Capes: shorten royal capes/queen sari so they are behind the shoulders (not wider than the hips); they should frame the figure, not replace it.
  - Arms: keep forearms/hands in **skin** (currently `Mat_Skin` exists but bracers/pauldrons cover up to the wrist) and position the right arm holding the weapon out to the side so the body outline is human, not a rectangle.
  - Add readable legs: tunic hem at mid-thigh, visible shins/greaves with skin knees, slightly wider stance.
- **Stylize proportions (tabletop miniature style).**
  - Head: enlarge `HeadPivot` + `HeadSculpt` by `1.25–1.35×` (and neck), so head ≈ 1/5 of total height.
  - Hands: 1.3× bigger; shoulders slightly narrower (pauldron radius −10%); weapon and shield 1.1–1.2× bigger for silhouette.
  - Boots/feet: visible, 1.2× wider.
- **Bold, simple face (paint, not micro-geometry).** At 12–14 px a face needs only 5 strong marks: skin-toned head oval, two dark brows, two dark eyes (single dot/oval each, not 3 layered spheres + kohl), a nose, a moustache/beard for warriors, red lips/bindi for the queen. Use flat/unshaded or low-roughness face-following patches slightly proud of the head (z offset `+0.005`), at **2× the current sizes**: eyes `0.04 s × 0.022 s`, brows `0.055 s × 0.014 s`, mouth `0.045 s × 0.014 s`. Keep them as vertex-coloured triangles in the merged mesh (no extra draw calls). Ensure the face oval is clearly lighter than the helmet/armour.
  - Per-rank face style: pawn/rook/king = moustache + beard; knight/bishop riders = beard/helmet visible; queen = gold tilak/bindi + red lips.
- **Colour-block each rank** so the eye reads body parts from top to bottom:
  - White (Ivory): bright ivory tunic, gold breastplate/crown trim, warm skin, crimson sash/accents, ruby gems.
  - Black (Obsidian): deep indigo cloth, blue-steel armor, bright bronze-gold trim, warm brown skin (not dark grey), sapphire gems. See Part 4 for exact values.
- **Reduce triangle count while merging.** 8.8k–15.9k triangles per piece is far more than needed at board scale. During the Python merge you can decimate hidden/small parts (rivets, helmet interior, high-segment spheres/cylinders) — target **3k–5k tris** per piece; total for 32 pieces ≤ ~150k tris. That also helps WebGL vertex load.

### 3.3 How to author the new models

Two viable routes (the first matches the current codebase):

**Route A — edit the generated GLBs with a Python pipeline (recommended here).**
The current GLBs are procedurally generated low-poly assemblies with named nodes; the same generator can produce better ones. If the generator script is not available, write a converter that:
1. Parses each `assets/models/<type>.glb` JSON + BIN chunk (struct/JSON in Python; no Blender needed).
2. Adjusts geometry per the redesign rules (scale head, move/rotate shield, shrink cape mesh extents, enlarge eyes/brows in the detail pass, open helmet by removing/cheek scaling).
3. Bakes details (eyes/brows/lips/tilak/rivets) as triangles into the `HeadPivot`/`ShieldPivot` merged mesh using the same local coordinates as `_attach_warrior_face_details()` (`piece_rig.gd:280–401`) with material IDs 14–20.
4. Merges per rigid group and writes `COLOR_0` (material ID/emission) + `TEXCOORD_1` (metal/rough) + `Mat_Piece` (and `Mat_Banner` for the rook banner).
5. Writes back in place (`assets/models/*.glb`) so existing `.import` files/UIDs stay valid; keep the converter in `tools/` for reproducibility.
6. Update `piece_material_library.gd` to build the palette uniforms + the single palette `ShaderMaterial`; add `assets/shaders/palette.gdshader`.

**Route B — model in Blender and export GLB.**
Rules for any Blender-authored replacement:
- Origin at the centre of the feet on the ground plane (`y = 0` in Godot), front facing **+Z**, height 1.7 m (pawn) to 2.3 m (king), real-world scale applied (`Ctrl+A` → Apply Scale).
- The exported hierarchy must contain the rig node names in 3.4; put static body meshes as children of `BodyRoot`; parent each animated part's geometry under its pivot with the pivot at the joint.
- 1 material slot maximum per mesh (use vertex colours or a tiny palette atlas); ≤ 5k triangles; no shape keys, no IK constraints, no physics; limit to 1 armature only if you also write a new animation driver (current code uses rigid node transforms, not skinning).
- Export: glTF Binary (`.glb`), `+Y up`, apply modifiers, include only selected hierarchy, no cameras/lights.

### 3.4 Rig node names that must be preserved (bound in `piece_rig.gd`)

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

Live evidence: the screenshot of the deployed build shows the Obsidian pieces as near-black silhouettes with only blue chest-gem dots and a faint blue rim; the white pieces at the bottom show brown shields / white capes but are viewed from behind.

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
- Sun: `light_energy = 1.00–1.08`, shift rotation slightly to `(-42, 30, 0)` so the camera-facing sides of front-row pieces catch key light; keep shadows on Medium/High.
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

**Godot Engine does not ship any 3D human, soldier, or chess-piece models.** Out of the box it only includes:
- Primitive meshes: `BoxMesh`, `CapsuleMesh`, `SphereMesh`, `CylinderMesh`, `PrismMesh`, `TorusMesh`, `QuadMesh`, `PlaneMesh`, `TextMesh`/`Label3D`.
- Its default icon/logo, default theme, and a few fonts.
- No character library, no rigged humanoids, no animation library for humans.

The **Godot Asset Library** (`https://godotengine.org/asset-library/asset`) and the editor's AssetLib tab are community-uploaded assets, not bundled with the engine. 3D character packs there are limited and each comes with its own licence; most well-known free humanoid packs are actually hosted elsewhere:

| Source | Licence | Good for |
|---|---|---|
| **Kenney** (kenney.nl) | CC0 | Blocky/toy "Mini Characters", castle/prop kits — very cheap to render, easy to recolour; stylized low-poly look. |
| **Quaternius** (quaternius.com) | CC0 | Low-poly medieval/fantasy characters and modular humans (GLB/FBX). |
| **KayKit** (kaylousberg.itch.io / GitHub) | CC0 | Adventurers, skeletons, medieval props — consistent stylized low-poly. |
| **Poly Pizza** (poly.pizza) | CC0/CC-BY per model | Searchable low-poly GLB library. |
| **OpenGameArt** (opengameart.org) | varies (filter CC0) | 2D/3D odds and ends. |
| **Godot Asset Library** | varies per asset | Godot-native addons; check 3D model section. |
| **Mixamo / Adobe** | Adobe terms, not CC0 | Rigged humans + animations, but redistribution in a repo is restricted — avoid for a public repo. |
| **Sketchfab** | filter CC0/CC-BY; many are overly detailed | High-poly models are **too heavy** for this WebGL2 build. |

**Why I would not just drop an external character pack in right now:**
1. **Rig coupling.** `piece_rig.gd` binds exact node names (`HeadPivot`, `RightArm`, `MountPivot`, `MountLeg_FL`, `Wheel_L`, `BannerCloth`, `CrownNode`, etc.) and drives rigid node transforms for every animation. A downloaded character has a different skeleton (often a skinned `Skeleton3D` with Mixamo-style bones), so it needs either an adapter/retarget layer or renaming + pivot placement — otherwise all animations silently break.
2. **Performance budget.** A typical free rigged character is 8k–30k triangles plus a skinned mesh with 1–3 textures. Instanced 32 times that re-creates (or worsens) the draw-call/fill-rate problem we are trying to fix; rigid, merged, vertex-coloured pieces fit the WebGL2 target far better.
3. **Chess-specific silhouettes.** A generic soldier doesn't tell pawn/knight/bishop/rook/queen/king apart; the current set already has rank-specific mounts (horse, elephant, chariot, banner, crown) that random human assets would not match without kitbashing.
4. **Licensing/attribution.** Anything added to the repo must be CC0 or CC-BY with a committed attribution file — I shouldn't pull random assets from the web into your repo without verifying that.

**So can we use external assets? Yes — if you want to.** Recommended path if you'd rather replace the models than tweak the current ones:
1. Pick a CC0 low-poly pack (e.g., Kenney "Mini Characters" or Quaternius "Ultimate Modular Men"), download the GLB/FBX files, add them under `assets/models/<source>/` with a `LICENSE.txt`.
2. Add a small **rig adapter** in `piece_rig.gd`: map the imported character's bones/nodes to the names in §3.4 (or write a new animation driver using the pack's skeleton + `AnimationPlayer`), normalize scale to 1.7–2.3 m, origin at feet, facing +Z.
3. Recolour per side with the palette shader (swap/bake vertex colours) and add rank gear (helmet/crown/shield/spear/horse/elephant/chariot) as separate rigid child meshes under the existing pivot names.
4. Run the same merge pipeline on the final combined piece so the end result is still 1 draw call per rigid group and < 5k tris.
5. Keep the 6 output GLBs at `assets/models/{pawn,knight,bishop,rook,queen,king}.glb` so the rest of the pipeline (import files, `MODEL_PATHS`, tests) doesn't change.

---

## 6. Prioritized implementation checklist

| Priority | Task | Files | Impact |
|---|---|---|---|
| **P0** | Merge GLBs per rigid group + palette shader + bake face/rivet details | `assets/models/*.glb`, new `assets/shaders/palette.gdshader`, `piece_rig.gd` (`_bind_and_recolor_recursive`, drop `_attach_character_details` call), `piece_material_library.gd` | ~10× fewer draw calls; fixes FPS and capture stall |
| **P0** | Pool FX resources, pre-build at boot, reduce particle counts, cap decals at 12 | `battlefield_builder.gd` (`spawn_*`, `_get_*_texture`, `_ready`) | Removes shader-compile hitches during kills |
| **P0** | Single-timeline `animate_attack_strike`, simplified `animate_defeat`, one idempotent finish path, timeout `6000 → 3500` ms | `piece_rig.gd:832–1186`, `main_controller.gd:31–33, 677–737, 880–887` | Kill never hangs; recovery cheap |
| **P0** | Shadows 4→2 splits (Low: off/1), max distance 32, MSAA off, default graphics Medium | `battlefield_builder.gd:119–127, 1286–1308`, `project.godot`, `ui_manager.gd:82` | +30–50% FPS |
| **P1** | New Obsidian palette, ambient/rim light, tile contrast, optional team underglow | `piece_material_library.gd`, `battlefield_builder.gd:86–159` | Black army clearly visible |
| **P1** | Face own army toward viewer, camera `distance 18.5 / pitch -43 / fov 42` | `piece_rig.gd:64, 521–527`, `camera_rig.gd:15–16, 66, 390–395` | Humans readable from default view |
| **P1** | Model redesign: bigger heads/faces, open helmets, shields to the side, shorter capes, visible skin/legs, 3–5k tris | GLB generator/Python, `piece_rig.gd` detail math | Models read as human figures |
| **P2** | Pool selection/legal-move markers and their materials | `battlefield_builder.gd:554–625` | No first-click hitch |
| **P2** | Optional: replace with CC0 pack (Kenney/Quaternius/KayKit) + rig adapter | `assets/models/<pack>/`, `piece_rig.gd` | Only if you want a different art style |

### Verification commands / steps
- Local headless script checks (keep test scripts **outside** the repo, e.g. `%TEMP%/opencode/test_controller_flow.gd`), run with a Godot 4.x binary:
  `Godot --headless --path . --script <temp>/test_controller_flow.gd` → expect `FAILURES: 0`.
- After model regeneration, re-import and preview:
  `Godot --path . --script <temp>/preview.gd` (a small SceneTree script that loads the 6 GLBs in a row and saves a screenshot) — check front, back, and tactical-angle renders for white and black.
- Live test after push (GitHub Actions workflow runs `godot --headless --import` then exports `Web`):
  1. Hard-reload `https://vijay3695.github.io/chess-empire/`.
  2. Sample FPS idle for 5 s (`requestAnimationFrame` counter in the browser console).
  3. Play 3–4 captures with Cinematic ON and OFF; watch console for safety-timeout warnings; confirm the attacker lands, victim disappears, turn advances, AI replies.
  4. Screenshot at default view: white army front-facing and readable, Obsidian army clearly distinct from dark tiles.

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
| Facing | `scripts/piece_rig.gd:64` (`setup`), `521–527` (`reset_facing`) |
| Default camera | `scripts/camera_rig.gd:15–16`, `-46°` pitch; FOV `46` at line 66 |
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
