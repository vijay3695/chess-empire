class_name Battlefield
extends Node3D

const SQUARE_SIZE := 2.0
const BOARD_OFFSET := -7.0 # Centers 8 squares (0..7) at -7, -5, -3, -1, 1, 3, 5, 7

var _sun_light: DirectionalLight3D
var _rim_light: DirectionalLight3D
var _world_env: WorldEnvironment
var _dust_particles: GPUParticles3D
var _banners: Array[MeshInstance3D] = []
var _torch_lights: Array[OmniLight3D] = []
var _torch_flames: Array[MeshInstance3D] = []
var _torch_base_energy: float = 0.62
var _graphics_quality: int = 2
var _banner_time: float = 0.0

# Highlight overlays
var _highlight_root: Node3D
var _selected_group: Node3D
var _last_from_mesh: MeshInstance3D
var _last_to_mesh: MeshInstance3D
var _check_group: Node3D
var _hover_group: Node3D
var _legal_meshes: Array[Node3D] = []
var _pulse_time: float = 0.0


func _ready() -> void:
	_setup_lighting_and_env()
	_build_granite_board()
	_build_temple_courtyard()
	_setup_highlights()
	_setup_dust_particles()
	set_graphics_quality(_graphics_quality)
	# Pre-warm procedural FX textures at boot so the first capture never hitches in WebGL2
	_get_soft_disc_texture()
	_get_blood_splat_texture(0)


func _process(delta: float) -> void:
	_banner_time += delta * 2.1
	for i in range(_banners.size()):
		var b: MeshInstance3D = _banners[i]
		b.rotation.z = sin(_banner_time + float(i) * 0.9) * 0.08
		b.rotation.y = cos(_banner_time * 0.7 + float(i) * 1.2) * 0.12

	# Subtle torch flame flicker for dark, moody torchlit royal arena atmosphere
	for i in range(_torch_lights.size()):
		var tl: OmniLight3D = _torch_lights[i]
		var flk: float = sin(_banner_time * 4.3 + float(i) * 1.7) * 0.10 + cos(_banner_time * 7.1 + float(i)) * 0.06
		tl.light_energy = maxf(0.15, _torch_base_energy + flk)
		if i < _torch_flames.size():
			var fm: MeshInstance3D = _torch_flames[i]
			fm.scale = Vector3(1.0 + flk * 0.22, 1.0 + flk * 0.45, 1.0 + flk * 0.22)

	_pulse_time += delta * 4.2
	var pulse_scale: float = 1.0 + sin(_pulse_time) * 0.065
	for m: Node3D in _legal_meshes:
		if is_instance_valid(m):
			m.scale = Vector3(pulse_scale, 1.0, pulse_scale)

	if _check_group != null and _check_group.visible:
		var cp: float = 1.0 + sin(_pulse_time * 1.4) * 0.08
		_check_group.scale = Vector3(cp, 1.0, cp)


func square_to_world(sq: int) -> Vector3:
	var f: int = sq & 7
	var r: int = sq >> 3
	# File 0 (a) -> X = -7, File 7 (h) -> X = +7
	# Rank 0 (1, White) -> Z = +7, Rank 7 (8, Black) -> Z = -7
	return Vector3(BOARD_OFFSET + float(f) * SQUARE_SIZE, 0.0, -BOARD_OFFSET - float(r) * SQUARE_SIZE)


func world_to_square(world_pos: Vector3) -> int:
	var fx: float = (world_pos.x - BOARD_OFFSET) / SQUARE_SIZE + 0.5
	var rz: float = (-BOARD_OFFSET - world_pos.z) / SQUARE_SIZE + 0.5
	var f: int = int(floor(fx))
	var r: int = int(floor(rz))
	if f < 0 or f > 7 or r < 0 or r > 7:
		return -1
	return r * 8 + f


func _setup_lighting_and_env() -> void:
	_world_env = WorldEnvironment.new()
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	var sky := Sky.new()
	var sky_mat := ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.025, 0.032, 0.075)
	sky_mat.sky_horizon_color = Color(0.16, 0.10, 0.09)
	sky_mat.ground_bottom_color = Color(0.02, 0.02, 0.03)
	sky_mat.ground_horizon_color = Color(0.08, 0.06, 0.06)
	sky_mat.sun_angle_max = 18.0
	sky.sky_material = sky_mat
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.24, 0.28, 0.42)
	env.ambient_light_energy = 0.20
	env.tonemap_mode = Environment.TONE_MAPPER_ACES
	env.tonemap_exposure = 0.90
	env.tonemap_white = 1.15
	env.fog_enabled = true
	env.fog_light_color = Color(0.08, 0.07, 0.11)
	env.fog_light_energy = 0.45
	env.fog_density = 0.0082
	env.glow_enabled = true
	env.glow_intensity = 0.30
	env.glow_bloom = 0.08
	env.glow_hdr_threshold = 1.18
	env.glow_blend_mode = Environment.GLOW_BLEND_MODE_SOFTLIGHT
	_world_env.environment = env
	add_child(_world_env)

	# Dramatic raking directional key light carving crisp armor facets and long shadows
	_sun_light = DirectionalLight3D.new()
	_sun_light.light_color = Color(1.0, 0.89, 0.74)
	_sun_light.light_energy = 0.96
	_sun_light.shadow_enabled = true
	_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
	_sun_light.directional_shadow_max_distance = 46.0
	_sun_light.shadow_bias = 0.018
	_sun_light.shadow_normal_bias = 0.75
	_sun_light.shadow_blur = 1.15
	_sun_light.rotation_degrees = Vector3(-40.0, 42.0, 0.0)
	add_child(_sun_light)

	# Cool moonlight steel-blue rim so dark Obsidian warriors & metallic edges gleam sharply
	_rim_light = DirectionalLight3D.new()
	_rim_light.light_color = Color(0.52, 0.72, 1.0)
	_rim_light.light_energy = 0.42
	_rim_light.shadow_enabled = false
	_rim_light.rotation_degrees = Vector3(-22.0, -138.0, 0.0)
	add_child(_rim_light)


func _build_granite_board() -> void:
	var board_root := Node3D.new()
	board_root.name = "GraniteChessboard"
	add_child(board_root)

	var tex_light: Texture2D = load("res://assets/textures/granite_light.jpg")
	var tex_dark: Texture2D = load("res://assets/textures/granite_dark.jpg")
	var tex_temple: Texture2D = load("res://assets/textures/temple_stone.jpg")

	# Crisp, polished alternating Ivory granite vs Obsidian granite with rich specular contrast
	var mat_light := StandardMaterial3D.new()
	mat_light.albedo_texture = tex_light
	mat_light.albedo_color = Color(0.84, 0.80, 0.72)
	mat_light.roughness = 0.32
	mat_light.metallic = 0.06

	var mat_dark := StandardMaterial3D.new()
	mat_dark.albedo_texture = tex_dark
	mat_dark.albedo_color = Color(0.08, 0.08, 0.11)
	mat_dark.roughness = 0.22
	mat_dark.metallic = 0.14

	var mat_border := StandardMaterial3D.new()
	mat_border.albedo_texture = tex_temple
	mat_border.albedo_color = Color(0.26, 0.21, 0.17)
	mat_border.roughness = 0.74
	mat_border.uv1_scale = Vector3(4, 4, 4)

	var mat_gold_trim := StandardMaterial3D.new()
	mat_gold_trim.albedo_color = Color(0.86, 0.68, 0.26)
	mat_gold_trim.metallic = 0.88
	mat_gold_trim.roughness = 0.22

	# Stepped granite plinth beneath the 8x8 board
	var plinth := MeshInstance3D.new()
	var plinth_mesh := BoxMesh.new()
	plinth_mesh.size = Vector3(18.6, 0.90, 18.6)
	plinth.mesh = plinth_mesh
	plinth.material_override = mat_border
	plinth.position = Vector3(0, -0.52, 0)
	board_root.add_child(plinth)

	var sub_plinth := MeshInstance3D.new()
	var sub_mesh := BoxMesh.new()
	sub_mesh.size = Vector3(20.2, 0.50, 20.2)
	sub_plinth.mesh = sub_mesh
	sub_plinth.material_override = mat_border
	sub_plinth.position = Vector3(0, -1.15, 0)
	board_root.add_child(sub_plinth)

	# Carved gold inlay frame around the 16x16 playing surface
	for side_pos: Array in [
		[Vector3(0, -0.02, 8.15), Vector3(16.5, 0.14, 0.22)],
		[Vector3(0, -0.02, -8.15), Vector3(16.5, 0.14, 0.22)],
		[Vector3(8.15, -0.02, 0), Vector3(0.22, 0.14, 16.5)],
		[Vector3(-8.15, -0.02, 0), Vector3(0.22, 0.14, 16.5)],
	]:
		var trim := MeshInstance3D.new()
		var tm := BoxMesh.new()
		tm.size = side_pos[1]
		trim.mesh = tm
		trim.material_override = mat_gold_trim
		trim.position = side_pos[0]
		board_root.add_child(trim)

	# 64 carved granite tiles (a1 = dark, h1 = light)
	var tile_mesh := BoxMesh.new()
	tile_mesh.size = Vector3(SQUARE_SIZE - 0.04, 0.18, SQUARE_SIZE - 0.04)

	for r in range(8):
		for f in range(8):
			var sq: int = r * 8 + f
			var is_light: bool = ((r + f) & 1) == 1
			var tile := MeshInstance3D.new()
			tile.mesh = tile_mesh
			tile.material_override = mat_light if is_light else mat_dark
			var pos: Vector3 = square_to_world(sq)
			tile.position = Vector3(pos.x, -0.09, pos.z)
			board_root.add_child(tile)

	# Etched A-H and 1-8 coordinate labels on the stone rim
	var letters: Array[String] = ["A", "B", "C", "D", "E", "F", "G", "H"]
	for f in range(8):
		var x: float = BOARD_OFFSET + float(f) * SQUARE_SIZE
		_add_rim_label(board_root, letters[f], Vector3(x, 0.01, 8.78), Vector3(-PI * 0.5, 0, 0))
		_add_rim_label(board_root, letters[f], Vector3(x, 0.01, -8.78), Vector3(-PI * 0.5, PI, 0))
	for r in range(8):
		var z: float = -BOARD_OFFSET - float(r) * SQUARE_SIZE
		_add_rim_label(board_root, str(r + 1), Vector3(-8.78, 0.01, z), Vector3(-PI * 0.5, 0, 0))
		_add_rim_label(board_root, str(r + 1), Vector3(8.78, 0.01, z), Vector3(-PI * 0.5, PI, 0))


func _add_rim_label(parent: Node3D, text: String, pos: Vector3, rot: Vector3) -> void:
	var lbl := Label3D.new()
	lbl.text = text
	lbl.font_size = 54
	lbl.pixel_size = 0.01
	lbl.modulate = Color(0.95, 0.84, 0.52, 0.95)
	lbl.outline_modulate = Color(0.08, 0.06, 0.05, 0.95)
	lbl.outline_size = 8
	lbl.position = pos
	lbl.rotation = rot
	parent.add_child(lbl)


func _build_temple_courtyard() -> void:
	var env_root := Node3D.new()
	env_root.name = "RoyalTempleCourtyard"
	add_child(env_root)

	var tex_temple: Texture2D = load("res://assets/textures/temple_stone.jpg")

	var mat_stone := StandardMaterial3D.new()
	mat_stone.albedo_texture = tex_temple
	mat_stone.albedo_color = Color(0.28, 0.24, 0.21)
	mat_stone.roughness = 0.80
	mat_stone.uv1_scale = Vector3(12, 12, 12)

	var mat_pillar := StandardMaterial3D.new()
	mat_pillar.albedo_texture = tex_temple
	mat_pillar.albedo_color = Color(0.36, 0.30, 0.25)
	mat_pillar.roughness = 0.74
	mat_pillar.uv1_scale = Vector3(2, 4, 2)

	var mat_gopuram := StandardMaterial3D.new()
	mat_gopuram.albedo_texture = tex_temple
	mat_gopuram.albedo_color = Color(0.24, 0.20, 0.18)
	mat_gopuram.roughness = 0.84
	mat_gopuram.uv1_scale = Vector3(3, 5, 3)

	var mat_gold := StandardMaterial3D.new()
	mat_gold.albedo_color = Color(0.86, 0.68, 0.28)
	mat_gold.metallic = 0.86
	mat_gold.roughness = 0.24

	# Wide courtyard stone floor
	var floor_mi := MeshInstance3D.new()
	var floor_mesh := BoxMesh.new()
	floor_mesh.size = Vector3(120, 0.5, 120)
	floor_mi.mesh = floor_mesh
	floor_mi.material_override = mat_stone
	floor_mi.position = Vector3(0, -1.65, 0)
	env_root.add_child(floor_mi)

	# Carved southern temple pillars framing the royal arena
	var pillar_coords: Array[Vector3] = [
		Vector3(-14, -1.4, -14), Vector3(-14, -1.4, -5), Vector3(-14, -1.4, 5), Vector3(-14, -1.4, 14),
		Vector3(14, -1.4, -14), Vector3(14, -1.4, -5), Vector3(14, -1.4, 5), Vector3(14, -1.4, 14),
		Vector3(-6, -1.4, -16), Vector3(6, -1.4, -16),
		Vector3(-6, -1.4, 16), Vector3(6, -1.4, 16),
	]
	for p: Vector3 in pillar_coords:
		_build_carved_pillar(env_root, p, mat_pillar, mat_gold)

	# Stepped ancient stone Gopuram towers in the background
	_build_gopuram(env_root, Vector3(0, -1.4, -30), 1.25, mat_gopuram, mat_gold)
	_build_gopuram(env_root, Vector3(-24, -1.4, -26), 0.85, mat_gopuram, mat_gold)
	_build_gopuram(env_root, Vector3(24, -1.4, -26), 0.85, mat_gopuram, mat_gold)
	_build_gopuram(env_root, Vector3(0, -1.4, 32), 1.15, mat_gopuram, mat_gold)

	# Royal Banners: Ivory Kingdom on South (+Z), Obsidian Kingdom on North (-Z)
	var mat_white_banner := StandardMaterial3D.new()
	mat_white_banner.albedo_color = Color(0.90, 0.85, 0.74)
	mat_white_banner.roughness = 0.65

	var mat_black_banner := StandardMaterial3D.new()
	mat_black_banner.albedo_color = Color(0.11, 0.11, 0.14)
	mat_black_banner.roughness = 0.65

	_build_banner(env_root, Vector3(-11.2, -1.4, 11.0), mat_white_banner, mat_gold)
	_build_banner(env_root, Vector3(11.2, -1.4, 11.0), mat_white_banner, mat_gold)
	_build_banner(env_root, Vector3(-11.2, -1.4, -11.0), mat_black_banner, mat_gold)
	_build_banner(env_root, Vector3(11.2, -1.4, -11.0), mat_black_banner, mat_gold)

	# 4 Flaming Royal Fire Braziers flanking the chessboard corners
	for bpos: Vector3 in [
		Vector3(-9.8, -0.9, 9.8),
		Vector3(9.8, -0.9, 9.8),
		Vector3(-9.8, -0.9, -9.8),
		Vector3(9.8, -0.9, -9.8),
	]:
		_build_fire_brazier(env_root, bpos, mat_pillar, mat_gold)


func _build_fire_brazier(parent: Node3D, pos: Vector3, mat_stone: Material, mat_gold: Material) -> void:
	var b := Node3D.new()
	b.position = pos
	parent.add_child(b)

	# Carved pedestal & dark bronze bowl
	_add_box(b, Vector3(1.1, 0.45, 1.1), mat_stone, Vector3(0, 0.22, 0))
	var col := MeshInstance3D.new()
	var cm := CylinderMesh.new()
	cm.top_radius = 0.32
	cm.bottom_radius = 0.42
	cm.height = 1.65
	col.mesh = cm
	col.material_override = mat_stone
	col.position = Vector3(0, 1.25, 0)
	b.add_child(col)

	var bowl := MeshInstance3D.new()
	var bm := CylinderMesh.new()
	bm.top_radius = 0.62
	bm.bottom_radius = 0.34
	bm.height = 0.45
	bowl.mesh = bm
	bowl.material_override = mat_gold
	bowl.position = Vector3(0, 2.25, 0)
	b.add_child(bowl)

	# Rich amber-crimson sculpted outer flame (no blown-out white cones)
	var flame := MeshInstance3D.new()
	var fm := CylinderMesh.new()
	fm.top_radius = 0.02
	fm.bottom_radius = 0.34
	fm.height = 0.92
	flame.mesh = fm
	var fmat := StandardMaterial3D.new()
	fmat.albedo_color = Color(0.95, 0.26, 0.03)
	fmat.emission_enabled = true
	fmat.emission = Color(1.0, 0.30, 0.04)
	fmat.emission_energy_multiplier = 2.0
	fmat.roughness = 0.25
	flame.material_override = fmat
	flame.position = Vector3(0, 2.82, 0)
	b.add_child(flame)
	_torch_flames.append(flame)

	var core := MeshInstance3D.new()
	var cmesh := CylinderMesh.new()
	cmesh.top_radius = 0.015
	cmesh.bottom_radius = 0.18
	cmesh.height = 0.56
	core.mesh = cmesh
	var cmat := StandardMaterial3D.new()
	cmat.albedo_color = Color(1.0, 0.68, 0.12)
	cmat.emission_enabled = true
	cmat.emission = Color(1.0, 0.62, 0.10)
	cmat.emission_energy_multiplier = 2.4
	core.material_override = cmat
	core.position = Vector3(0, 2.68, 0)
	b.add_child(core)

	# Warm localized brazier point light (tight attenuation so it enriches corners without washing out the board)
	var tl := OmniLight3D.new()
	tl.light_color = Color(1.0, 0.44, 0.12)
	tl.light_energy = _torch_base_energy
	tl.omni_range = 7.2
	tl.omni_attenuation = 2.0
	tl.shadow_enabled = false
	tl.position = Vector3(0, 3.15, 0)
	b.add_child(tl)
	_torch_lights.append(tl)


func _build_carved_pillar(parent: Node3D, pos: Vector3, mat_stone: Material, mat_gold: Material) -> void:
	var p := Node3D.new()
	p.position = pos
	parent.add_child(p)
	_add_box(p, Vector3(2.2, 0.9, 2.2), mat_stone, Vector3(0, 0.45, 0))
	_add_box(p, Vector3(1.7, 0.5, 1.7), mat_stone, Vector3(0, 1.15, 0))
	_add_box(p, Vector3(1.15, 6.2, 1.15), mat_stone, Vector3(0, 4.5, 0))
	_add_box(p, Vector3(1.45, 0.35, 1.45), mat_gold, Vector3(0, 7.6, 0))
	_add_box(p, Vector3(2.1, 0.7, 2.1), mat_stone, Vector3(0, 8.1, 0))


func _build_gopuram(parent: Node3D, pos: Vector3, sc: float, mat_stone: Material, mat_gold: Material) -> void:
	var g := Node3D.new()
	g.position = pos
	g.scale = Vector3.ONE * sc
	parent.add_child(g)
	var tiers: Array[Array] = [
		[Vector3(14.0, 3.6, 8.0), 1.8],
		[Vector3(11.6, 2.8, 6.6), 5.0],
		[Vector3(9.4, 2.5, 5.4), 7.65],
		[Vector3(7.4, 2.2, 4.3), 10.0],
		[Vector3(5.6, 1.9, 3.4), 12.05],
		[Vector3(4.0, 1.6, 2.6), 13.8],
	]
	for t: Array in tiers:
		_add_box(g, t[0], mat_stone, Vector3(0, float(t[1]), 0))
	for kx: float in [-1.2, 0.0, 1.2]:
		var fin := MeshInstance3D.new()
		var cm := CylinderMesh.new()
		cm.top_radius = 0.08
		cm.bottom_radius = 0.32
		cm.height = 1.4
		fin.mesh = cm
		fin.material_override = mat_gold
		fin.position = Vector3(kx, 15.2, 0)
		g.add_child(fin)


func _build_banner(parent: Node3D, pos: Vector3, mat_cloth: Material, mat_gold: Material) -> void:
	var b := Node3D.new()
	b.position = pos
	parent.add_child(b)
	_add_box(b, Vector3(1.1, 0.5, 1.1), mat_gold, Vector3(0, 0.25, 0))
	var pole := MeshInstance3D.new()
	var pm := CylinderMesh.new()
	pm.top_radius = 0.09
	pm.bottom_radius = 0.11
	pm.height = 8.4
	pole.mesh = pm
	pole.material_override = mat_gold
	pole.position = Vector3(0, 4.4, 0)
	b.add_child(pole)
	_add_box(b, Vector3(2.2, 0.14, 0.14), mat_gold, Vector3(0, 8.1, 0))
	var cloth := _add_box(b, Vector3(1.85, 4.6, 0.08), mat_cloth, Vector3(0, 5.7, 0))
	_banners.append(cloth)


func _add_box(parent: Node3D, size: Vector3, mat: Material, pos: Vector3) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var m := BoxMesh.new()
	m.size = size
	mi.mesh = m
	mi.material_override = mat
	mi.position = pos
	parent.add_child(mi)
	return mi


# --- High-Contrast Glowing Move & Selection Highlights ---
func _setup_highlights() -> void:
	_highlight_root = Node3D.new()
	_highlight_root.name = "BoardHighlights"
	add_child(_highlight_root)

	# Selected square: bright luminous gold perimeter border + translucent fill
	_selected_group = _create_bordered_square(
		Color(1.0, 0.84, 0.18, 0.36),
		Color(1.0, 0.88, 0.22, 0.96),
		1.8
	)
	_selected_group.visible = false
	_highlight_root.add_child(_selected_group)

	# Last move: clean subtle warm amber overlay
	_last_from_mesh = _create_square_overlay(Color(0.92, 0.72, 0.18, 0.26), Color(0.95, 0.76, 0.22), 0.9)
	_last_to_mesh = _create_square_overlay(Color(0.96, 0.78, 0.22, 0.36), Color(0.98, 0.80, 0.24), 1.1)

	# Check square: intense crimson danger frame + fill
	_check_group = _create_bordered_square(
		Color(1.0, 0.12, 0.10, 0.45),
		Color(1.0, 0.18, 0.14, 0.98),
		2.4
	)
	_check_group.visible = false
	_highlight_root.add_child(_check_group)

	# Hover square: subtle crisp ivory-gold targeting outline
	_hover_group = _create_bordered_square(
		Color(0.95, 0.90, 0.65, 0.14),
		Color(1.0, 0.94, 0.62, 0.78),
		1.25
	)
	_hover_group.visible = false
	_highlight_root.add_child(_hover_group)


func _make_glow_mat(albedo: Color, emission: Color, energy: float) -> StandardMaterial3D:
	var mat := StandardMaterial3D.new()
	mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mat.albedo_color = albedo
	mat.emission_enabled = true
	mat.emission = emission
	mat.emission_energy_multiplier = energy
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	return mat


func _create_square_overlay(albedo: Color, emission: Color, energy: float = 1.1) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(SQUARE_SIZE - 0.10, SQUARE_SIZE - 0.10)
	mi.mesh = pm
	mi.material_override = _make_glow_mat(albedo, emission, energy)
	mi.visible = false
	_highlight_root.add_child(mi)
	return mi


func _create_bordered_square(fill_col: Color, border_col: Color, energy: float) -> Node3D:
	var g := Node3D.new()
	var fill := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(SQUARE_SIZE - 0.14, SQUARE_SIZE - 0.14)
	fill.mesh = pm
	fill.material_override = _make_glow_mat(fill_col, Color(border_col.r, border_col.g, border_col.b), energy * 0.7)
	g.add_child(fill)

	var bmat := _make_glow_mat(border_col, Color(border_col.r, border_col.g, border_col.b), energy)
	var half: float = (SQUARE_SIZE - 0.16) * 0.5
	var thick: float = 0.12
	var h: float = 0.05
	for spec: Array in [
		[Vector3(0, h * 0.5, -half), Vector3(SQUARE_SIZE - 0.08, h, thick)],
		[Vector3(0, h * 0.5, half),  Vector3(SQUARE_SIZE - 0.08, h, thick)],
		[Vector3(-half, h * 0.5, 0), Vector3(thick, h, SQUARE_SIZE - 0.08)],
		[Vector3(half, h * 0.5, 0),  Vector3(thick, h, SQUARE_SIZE - 0.08)],
	]:
		_add_box(g, spec[1], bmat, spec[0])
	return g


func clear_selection_highlights() -> void:
	_selected_group.visible = false
	for m: Node3D in _legal_meshes:
		if is_instance_valid(m):
			m.queue_free()
	_legal_meshes.clear()


func show_selection_and_moves(selected_sq: int, legal_moves: Array[Dictionary]) -> void:
	clear_selection_highlights()
	if selected_sq >= 0:
		var pos: Vector3 = square_to_world(selected_sq)
		_selected_group.position = Vector3(pos.x, 0.028, pos.z)
		_selected_group.visible = true

	var seen_targets: Dictionary = {}
	for mv: Dictionary in legal_moves:
		var to_sq: int = int(mv["to"])
		if seen_targets.has(to_sq):
			continue
		seen_targets[to_sq] = true

		var is_cap: bool = int(mv["captured"]) != ChessEngine.EMPTY
		var pos: Vector3 = square_to_world(to_sq)

		var marker := Node3D.new()
		marker.position = Vector3(pos.x, 0.038, pos.z)

		if is_cap:
			# Vivid pulsing crimson target ring + square frame (clearly visible on both black & white!)
			var cap_mat := _make_glow_mat(Color(1.0, 0.16, 0.14, 0.96), Color(1.0, 0.14, 0.10), 2.3)
			var ring := MeshInstance3D.new()
			var tm := TorusMesh.new()
			tm.inner_radius = 0.66
			tm.outer_radius = 0.86
			ring.mesh = tm
			ring.material_override = cap_mat
			ring.position.y = 0.03
			marker.add_child(ring)

			var frame := _create_bordered_square(
				Color(1.0, 0.12, 0.10, 0.28),
				Color(1.0, 0.20, 0.16, 0.94),
				2.0
			)
			marker.add_child(frame)
		else:
			# High-contrast luminous emerald-teal ring + bright inner beacon + dark contrast halo
			# Pops sharply on BOTH pure white ivory and pure black obsidian granite!
			var halo := MeshInstance3D.new()
			var hm := CylinderMesh.new()
			hm.top_radius = 0.56
			hm.bottom_radius = 0.58
			hm.height = 0.025
			halo.mesh = hm
			halo.material_override = _make_glow_mat(Color(0.02, 0.18, 0.12, 0.72), Color(0.02, 0.15, 0.10), 0.4)
			marker.add_child(halo)

			var em_mat := _make_glow_mat(Color(0.10, 0.96, 0.56, 0.96), Color(0.12, 1.0, 0.58), 2.1)
			var ring := MeshInstance3D.new()
			var tm := TorusMesh.new()
			tm.inner_radius = 0.34
			tm.outer_radius = 0.48
			ring.mesh = tm
			ring.material_override = em_mat
			ring.position.y = 0.04
			marker.add_child(ring)

			var dot := MeshInstance3D.new()
			var cm := CylinderMesh.new()
			cm.top_radius = 0.18
			cm.bottom_radius = 0.20
			cm.height = 0.06
			dot.mesh = cm
			dot.material_override = _make_glow_mat(Color(0.75, 1.0, 0.85, 0.98), Color(0.45, 1.0, 0.75), 2.4)
			dot.position.y = 0.035
			marker.add_child(dot)

		_highlight_root.add_child(marker)
		_legal_meshes.append(marker)


func show_last_move(from_sq: int, to_sq: int) -> void:
	if from_sq < 0 or to_sq < 0:
		_last_from_mesh.visible = false
		_last_to_mesh.visible = false
		return
	var p1: Vector3 = square_to_world(from_sq)
	var p2: Vector3 = square_to_world(to_sq)
	_last_from_mesh.position = Vector3(p1.x, 0.015, p1.z)
	_last_to_mesh.position = Vector3(p2.x, 0.015, p2.z)
	_last_from_mesh.visible = true
	_last_to_mesh.visible = true


func show_check_square(king_sq: int) -> void:
	if king_sq < 0:
		_check_group.visible = false
		return
	var pos: Vector3 = square_to_world(king_sq)
	_check_group.position = Vector3(pos.x, 0.032, pos.z)
	_check_group.visible = true


func show_hover_square(sq: int) -> void:
	if _hover_group == null:
		return
	if sq < 0 or sq >= 64:
		_hover_group.visible = false
		return
	var pos: Vector3 = square_to_world(sq)
	_hover_group.position = Vector3(pos.x, 0.022, pos.z)
	_hover_group.visible = true


static var _soft_disc_tex: ImageTexture = null
static var _blood_splat_textures: Array[ImageTexture] = []


static func _get_soft_disc_texture() -> ImageTexture:
	if _soft_disc_tex != null:
		return _soft_disc_tex
	var sz: int = 64
	var img := Image.create(sz, sz, false, Image.FORMAT_RGBA8)
	var half: float = float(sz) * 0.5
	for y in range(sz):
		for x in range(sz):
			var dx: float = (float(x) + 0.5 - half) / half
			var dy: float = (float(y) + 0.5 - half) / half
			var d: float = sqrt(dx * dx + dy * dy)
			var a: float = clampf(1.0 - d, 0.0, 1.0)
			a = a * a * (3.0 - 2.0 * a)
			img.set_pixel(x, y, Color(1.0, 1.0, 1.0, a))
	_soft_disc_tex = ImageTexture.create_from_image(img)
	return _soft_disc_tex


static func _get_blood_splat_texture(variant: int) -> ImageTexture:
	if _blood_splat_textures.is_empty():
		var seeds: Array[int] = [17, 89]
		for s_val: int in seeds:
			var rng := RandomNumberGenerator.new()
			rng.seed = s_val
			var sz: int = 64
			var img := Image.create(sz, sz, false, Image.FORMAT_RGBA8)
			var half: float = float(sz) * 0.5
			var lobe_phases: Array[float] = []
			var lobe_amps: Array[float] = []
			for k in range(4):
				lobe_phases.append(rng.randf_range(0.0, TAU))
				lobe_amps.append(rng.randf_range(0.06, 0.15))
			var droplets: Array[Array] = []
			for d_i in range(6):
				var ang: float = rng.randf_range(0.0, TAU)
				var dist_d: float = rng.randf_range(0.46, 0.84)
				var rad_d: float = rng.randf_range(0.05, 0.13)
				var stretch_d: float = rng.randf_range(1.15, 2.0)
				droplets.append([cos(ang) * dist_d, sin(ang) * dist_d, rad_d, cos(-ang), sin(-ang), stretch_d])

			for y in range(sz):
				var ny: float = (float(y) + 0.5 - half) / half
				for x in range(sz):
					var nx: float = (float(x) + 0.5 - half) / half
					var r: float = sqrt(nx * nx + ny * ny)
					var th: float = atan2(ny, nx)
					var edge: float = 0.44
					edge += sin(th * 2.0 + lobe_phases[0]) * lobe_amps[0]
					edge += sin(th * 3.0 + lobe_phases[1]) * lobe_amps[1]
					edge += cos(th * 5.0 + lobe_phases[2]) * (lobe_amps[2] * 0.65)
					edge += sin(th * 7.0 + lobe_phases[3]) * (lobe_amps[3] * 0.35)

					var alpha: float = clampf((edge - r) / 0.09, 0.0, 1.0)
					if alpha < 0.99:
						for dr: Array in droplets:
							var ddx: float = nx - float(dr[0])
							var ddy: float = ny - float(dr[1])
							var ca: float = float(dr[3])
							var sa: float = float(dr[4])
							var rx: float = (ddx * ca - ddy * sa) / float(dr[5])
							var ry: float = ddx * sa + ddy * ca
							var dr_dist: float = sqrt(rx * rx + ry * ry)
							var da: float = clampf((float(dr[2]) - dr_dist) / 0.04, 0.0, 1.0)
							if da > alpha:
								alpha = da

					if alpha > 0.01:
						var core: float = clampf(1.0 - r * 1.15, 0.0, 1.0)
						var cr: float = lerpf(0.30, 0.46, core)
						var cg: float = lerpf(0.012, 0.022, core)
						var cb: float = lerpf(0.016, 0.026, core)
						img.set_pixel(x, y, Color(cr, cg, cb, alpha * 0.90))
					else:
						img.set_pixel(x, y, Color(0.0, 0.0, 0.0, 0.0))
			_blood_splat_textures.append(ImageTexture.create_from_image(img))
	return _blood_splat_textures[variant % _blood_splat_textures.size()]


func _make_alpha_fade_ramp(base_col: Color, peak_alpha: float) -> GradientTexture1D:
	var grad := Gradient.new()
	grad.offsets = PackedFloat32Array([0.0, 0.14, 0.72, 1.0])
	grad.colors = PackedColorArray([
		Color(base_col.r, base_col.g, base_col.b, 0.0),
		Color(base_col.r, base_col.g, base_col.b, peak_alpha),
		Color(base_col.r * 0.85, base_col.g * 0.85, base_col.b * 0.85, peak_alpha * 0.48),
		Color(base_col.r * 0.7, base_col.g * 0.7, base_col.b * 0.7, 0.0),
	])
	var tex := GradientTexture1D.new()
	tex.gradient = grad
	return tex


func _make_scale_curve(start_v: float, peak_v: float, end_v: float) -> CurveTexture:
	var c := Curve.new()
	c.add_point(Vector2(0.0, start_v))
	c.add_point(Vector2(0.28, peak_v))
	c.add_point(Vector2(1.0, end_v))
	var ct := CurveTexture.new()
	ct.curve = c
	return ct


func _setup_dust_particles() -> void:
	_dust_particles = GPUParticles3D.new()
	_dust_particles.amount = 65
	_dust_particles.lifetime = 6.5
	_dust_particles.position = Vector3(0, 3.0, 0)

	var pmat := ParticleProcessMaterial.new()
	pmat.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	pmat.emission_box_extents = Vector3(13.0, 3.2, 13.0)
	pmat.gravity = Vector3(0.08, 0.06, 0.04)
	pmat.initial_velocity_min = 0.05
	pmat.initial_velocity_max = 0.22
	pmat.scale_min = 0.05
	pmat.scale_max = 0.12
	pmat.color = Color(1.0, 0.88, 0.62, 0.55)
	_dust_particles.process_material = pmat

	var mesh := QuadMesh.new()
	mesh.size = Vector2(0.16, 0.16)
	var mat := StandardMaterial3D.new()
	mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mat.albedo_texture = _get_soft_disc_texture()
	mat.albedo_color = Color(1.0, 0.90, 0.65, 0.55)
	mat.emission_enabled = true
	mat.emission = Color(1.0, 0.85, 0.50)
	mat.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mat.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
	mesh.material = mat
	_dust_particles.draw_pass_1 = mesh
	add_child(_dust_particles)


func spawn_impact_burst(pos: Vector3, is_gold: bool = false, heavy: bool = false) -> void:
	# 1. Double expanding cinematic shockwave ring on the granite tile
	var ring_scale_target: float = 4.6 if heavy else 3.6
	for ri in range(2):
		var ring := MeshInstance3D.new()
		var tm := TorusMesh.new()
		tm.inner_radius = 0.20 if ri == 0 else 0.12
		tm.outer_radius = 0.34 if ri == 0 else 0.22
		ring.mesh = tm
		var col_a: Color
		var col_e: Color
		if is_gold:
			col_a = Color(1.0, 0.88, 0.32, 0.95) if ri == 0 else Color(1.0, 0.96, 0.68, 0.85)
			col_e = Color(1.0, 0.84, 0.24)
		else:
			col_a = Color(1.0, 0.40, 0.14, 0.92) if ri == 0 else Color(1.0, 0.78, 0.36, 0.88)
			col_e = Color(1.0, 0.30, 0.10) if ri == 0 else Color(1.0, 0.72, 0.26)
		var rmat := _make_glow_mat(col_a, col_e, 2.8 if ri == 0 else 3.4)
		ring.material_override = rmat
		ring.position = pos + Vector3(0, 0.11 + float(ri) * 0.05, 0)
		add_child(ring)

		var dur: float = (0.48 if heavy else 0.40) if ri == 0 else 0.26
		var end_sc: float = ring_scale_target if ri == 0 else ring_scale_target * 0.68
		var rtw: Tween = create_tween()
		rtw.set_parallel(true)
		rtw.tween_property(ring, "scale", Vector3(end_sc, 1.0, end_sc), dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
		rtw.tween_property(rmat, "albedo_color:a", 0.0, dur)
		rtw.chain().tween_callback(func() -> void:
			if is_instance_valid(ring):
				ring.queue_free()
		)

	# 2. Dramatic hot spark & granite debris burst
	var burst := GPUParticles3D.new()
	burst.one_shot = true
	burst.explosiveness = 0.95
	burst.amount = 48 if heavy else 34
	burst.lifetime = 0.78 if heavy else 0.66
	burst.position = pos + Vector3(0, 0.85, 0)

	var pmat := ParticleProcessMaterial.new()
	pmat.direction = Vector3(0, 0.85, 0)
	pmat.spread = 86.0
	pmat.initial_velocity_min = 3.2 if heavy else 2.5
	pmat.initial_velocity_max = 7.8 if heavy else 6.0
	pmat.gravity = Vector3(0, -11.5, 0)
	pmat.scale_min = 0.06
	pmat.scale_max = 0.16 if heavy else 0.13
	pmat.scale_curve = _make_scale_curve(1.0, 0.85, 0.05)
	burst.process_material = pmat

	var mesh := BoxMesh.new()
	mesh.size = Vector3(0.09, 0.09, 0.18)
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(1.0, 0.88, 0.34) if is_gold else Color(1.0, 0.42, 0.16)
	mat.emission_enabled = true
	mat.emission = Color(1.0, 0.82, 0.24) if is_gold else Color(1.0, 0.36, 0.12)
	mat.emission_energy_multiplier = 2.6
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mesh.material = mat
	burst.draw_pass_1 = mesh
	add_child(burst)
	burst.emitting = true

	var timer: SceneTreeTimer = get_tree().create_timer(1.15)
	timer.timeout.connect(func() -> void:
		if is_instance_valid(burst):
			burst.queue_free()
	)


var _battle_fx_nodes: Array[Node3D] = []
var _blood_pool_nodes: Array[Node3D] = []
const MAX_BLOOD_POOLS := 28


func clear_battle_effects() -> void:
	for n: Node3D in _battle_fx_nodes:
		if is_instance_valid(n):
			n.queue_free()
	_battle_fx_nodes.clear()
	for b: Node3D in _blood_pool_nodes:
		if is_instance_valid(b):
			b.queue_free()
	_blood_pool_nodes.clear()


func spawn_dust_puff(pos: Vector3, heavy: bool = false) -> void:
	var dust := GPUParticles3D.new()
	dust.one_shot = true
	dust.explosiveness = 0.92
	dust.amount = 36 if heavy else 22
	dust.lifetime = 0.92 if heavy else 0.68
	dust.position = pos + Vector3(0, 0.16, 0)

	var pmat := ParticleProcessMaterial.new()
	pmat.direction = Vector3(0, 0.32, 0)
	pmat.spread = 88.0
	pmat.initial_velocity_min = 1.5 if heavy else 0.95
	pmat.initial_velocity_max = 4.4 if heavy else 2.6
	pmat.damping_min = 1.6
	pmat.damping_max = 2.8
	pmat.gravity = Vector3(0, -0.8, 0)
	pmat.scale_min = 0.32 if heavy else 0.22
	pmat.scale_max = 0.78 if heavy else 0.50
	pmat.scale_curve = _make_scale_curve(0.45, 1.0, 1.35)
	pmat.color_ramp = _make_alpha_fade_ramp(Color(0.74, 0.62, 0.46, 1.0), 0.62 if heavy else 0.48)
	dust.process_material = pmat

	var qmesh := QuadMesh.new()
	qmesh.size = Vector2(0.46, 0.46)
	var dmat := StandardMaterial3D.new()
	dmat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	dmat.vertex_color_use_as_albedo = true
	dmat.albedo_texture = _get_soft_disc_texture()
	dmat.albedo_color = Color(0.76, 0.64, 0.48, 0.75)
	dmat.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
	dmat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	dmat.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
	qmesh.material = dmat
	dust.draw_pass_1 = qmesh
	add_child(dust)
	dust.emitting = true

	var t_d: SceneTreeTimer = get_tree().create_timer(1.3)
	t_d.timeout.connect(func() -> void:
		if is_instance_valid(dust):
			dust.queue_free()
	)


func spawn_steel_sparks(pos: Vector3, impact_dir: Vector3 = Vector3.ZERO) -> void:
	# 1. Crisp white-gold metallic clash flash core at the exact point of blade contact
	var flash := MeshInstance3D.new()
	var fm := SphereMesh.new()
	fm.radius = 0.22
	fm.height = 0.44
	fm.radial_segments = 8
	fm.rings = 4
	flash.mesh = fm
	var fmat := _make_glow_mat(Color(1.0, 0.97, 0.82, 0.96), Color(1.0, 0.88, 0.45), 4.5)
	flash.material_override = fmat
	flash.position = pos
	flash.scale = Vector3(0.35, 0.35, 0.35)
	add_child(flash)

	var ftw: Tween = create_tween()
	ftw.set_parallel(true)
	ftw.tween_property(flash, "scale", Vector3(1.65, 1.65, 1.65), 0.11).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	ftw.tween_property(fmat, "albedo_color:a", 0.0, 0.12)
	ftw.chain().tween_callback(func() -> void:
		if is_instance_valid(flash):
			flash.queue_free()
	)

	# 2. Sharp elongated velocity-aligned metallic clash spark needles
	var sparks := GPUParticles3D.new()
	sparks.one_shot = true
	sparks.explosiveness = 0.97
	sparks.amount = 42
	sparks.lifetime = 0.36
	sparks.position = pos

	var spray_dir: Vector3 = Vector3(0, 0.55, 0)
	if impact_dir.length_squared() > 0.001:
		var side_vec: Vector3 = impact_dir.cross(Vector3.UP).normalized()
		spray_dir = (side_vec * (1.0 if (randi() & 1) == 0 else -1.0) * 0.45 + Vector3(0, 0.65, 0)).normalized()

	var pmat := ParticleProcessMaterial.new()
	pmat.particle_flag_align_y = true
	pmat.direction = spray_dir
	pmat.spread = 82.0
	pmat.initial_velocity_min = 4.6
	pmat.initial_velocity_max = 10.6
	pmat.gravity = Vector3(0, -15.0, 0)
	pmat.scale_min = 0.55
	pmat.scale_max = 1.15
	pmat.scale_curve = _make_scale_curve(1.0, 0.8, 0.05)
	sparks.process_material = pmat

	var smesh := BoxMesh.new()
	smesh.size = Vector3(0.026, 0.30, 0.026)
	var smat := StandardMaterial3D.new()
	smat.albedo_color = Color(1.0, 0.95, 0.72)
	smat.emission_enabled = true
	smat.emission = Color(1.0, 0.84, 0.36)
	smat.emission_energy_multiplier = 4.2
	smat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	smesh.material = smat
	sparks.draw_pass_1 = smesh
	add_child(sparks)
	sparks.emitting = true

	# 3. Secondary drifting hot amber embers
	var embers := GPUParticles3D.new()
	embers.one_shot = true
	embers.explosiveness = 0.92
	embers.amount = 16
	embers.lifetime = 0.58
	embers.position = pos

	var emat := ParticleProcessMaterial.new()
	emat.direction = Vector3(0, 0.8, 0)
	emat.spread = 95.0
	emat.initial_velocity_min = 1.6
	emat.initial_velocity_max = 4.2
	emat.gravity = Vector3(0, -5.5, 0)
	emat.scale_min = 0.04
	emat.scale_max = 0.09
	emat.scale_curve = _make_scale_curve(1.0, 0.7, 0.0)
	embers.process_material = emat

	var emesh := SphereMesh.new()
	emesh.radius = 0.05
	emesh.height = 0.10
	emesh.radial_segments = 5
	emesh.rings = 3
	var esmat := StandardMaterial3D.new()
	esmat.albedo_color = Color(1.0, 0.62, 0.18)
	esmat.emission_enabled = true
	esmat.emission = Color(1.0, 0.48, 0.10)
	esmat.emission_energy_multiplier = 3.2
	esmat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	emesh.material = esmat
	embers.draw_pass_1 = emesh
	add_child(embers)
	embers.emitting = true

	var t_s: SceneTreeTimer = get_tree().create_timer(0.85)
	t_s.timeout.connect(func() -> void:
		if is_instance_valid(sparks):
			sparks.queue_free()
		if is_instance_valid(embers):
			embers.queue_free()
	)


func spawn_blood_splatter(hit_pos: Vector3, impact_dir: Vector3, intense: bool = false) -> void:
	var dir_n: Vector3 = impact_dir
	dir_n.y = 0.28
	if dir_n.length_squared() < 0.001:
		dir_n = Vector3(0, 0.4, 1)
	dir_n = dir_n.normalized()

	# 1. Visceral directional arterial crimson droplet jet
	var spray := GPUParticles3D.new()
	spray.one_shot = true
	spray.explosiveness = 0.95
	spray.amount = 86 if intense else 54
	spray.lifetime = 0.92 if intense else 0.76
	spray.position = hit_pos

	var pmat := ParticleProcessMaterial.new()
	pmat.particle_flag_align_y = true
	pmat.direction = dir_n
	pmat.spread = 44.0 if intense else 52.0
	pmat.initial_velocity_min = 3.4 if intense else 2.6
	pmat.initial_velocity_max = 9.2 if intense else 6.8
	pmat.gravity = Vector3(0, -13.5, 0)
	pmat.scale_min = 0.55 if intense else 0.45
	pmat.scale_max = 1.35 if intense else 1.05
	pmat.scale_curve = _make_scale_curve(1.0, 0.9, 0.2)
	spray.process_material = pmat

	var drop_mesh := SphereMesh.new()
	drop_mesh.radius = 0.048
	drop_mesh.height = 0.165
	drop_mesh.radial_segments = 6
	drop_mesh.rings = 3
	var bmat := StandardMaterial3D.new()
	bmat.albedo_color = Color(0.46, 0.015, 0.02)
	bmat.roughness = 0.14
	bmat.metallic = 0.08
	bmat.emission_enabled = true
	bmat.emission = Color(0.30, 0.01, 0.015)
	bmat.emission_energy_multiplier = 0.42
	drop_mesh.material = bmat
	spray.draw_pass_1 = drop_mesh
	add_child(spray)
	spray.emitting = true

	var t_spray: SceneTreeTimer = get_tree().create_timer(1.45)
	t_spray.timeout.connect(func() -> void:
		if is_instance_valid(spray):
			spray.queue_free()
	)

	# 2. Soft organic crimson mist cloud (radial soft disc texture + smooth alpha fade-out, ZERO squares!)
	var mist := GPUParticles3D.new()
	mist.one_shot = true
	mist.explosiveness = 0.95
	mist.amount = 42 if intense else 24
	mist.lifetime = 0.82 if intense else 0.62
	mist.position = hit_pos

	var m_pmat := ParticleProcessMaterial.new()
	m_pmat.direction = dir_n * 0.55 + Vector3(0, 0.35, 0)
	m_pmat.spread = 88.0
	m_pmat.initial_velocity_min = 1.3
	m_pmat.initial_velocity_max = 4.0 if intense else 2.8
	m_pmat.damping_min = 2.0
	m_pmat.damping_max = 3.2
	m_pmat.gravity = Vector3(0, -3.8, 0)
	m_pmat.scale_min = 0.42 if intense else 0.30
	m_pmat.scale_max = 0.92 if intense else 0.65
	m_pmat.scale_curve = _make_scale_curve(0.45, 1.0, 1.25)
	m_pmat.color_ramp = _make_alpha_fade_ramp(Color(0.54, 0.02, 0.025, 1.0), 0.78 if intense else 0.66)
	mist.process_material = m_pmat

	var qmesh := QuadMesh.new()
	qmesh.size = Vector2(0.42, 0.42)
	var qmat := StandardMaterial3D.new()
	qmat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	qmat.vertex_color_use_as_albedo = true
	qmat.albedo_texture = _get_soft_disc_texture()
	qmat.albedo_color = Color(0.58, 0.02, 0.025, 0.82)
	qmat.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
	qmat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	qmat.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
	qmesh.material = qmat
	mist.draw_pass_1 = qmesh
	add_child(mist)
	mist.emitting = true

	var t_mist: SceneTreeTimer = get_tree().create_timer(1.25)
	t_mist.timeout.connect(func() -> void:
		if is_instance_valid(mist):
			mist.queue_free()
	)

	# 3. Persistent organic irregular crimson blood splatter pools on the granite tiles
	var decal_count: int = 4 if intense else 2
	var base_ground := Vector3(hit_pos.x, 0.014, hit_pos.z)
	for i in range(decal_count):
		var splat := MeshInstance3D.new()
		var pm := PlaneMesh.new()
		var sz_base: float = randf_range(0.75, 1.32) if intense else randf_range(0.62, 1.08)
		pm.size = Vector2(sz_base, sz_base)
		splat.mesh = pm
		var decal_mat := StandardMaterial3D.new()
		decal_mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		decal_mat.albedo_texture = _get_blood_splat_texture(randi())
		decal_mat.albedo_color = Color(0.88, 0.88, 0.88, 0.92)
		decal_mat.roughness = 0.14
		decal_mat.metallic = 0.06
		decal_mat.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
		splat.material_override = decal_mat
		var spread_off := Vector3(
			dir_n.x * randf_range(0.06, 0.72) + randf_range(-0.32, 0.32),
			0.0009 * float(i),
			dir_n.z * randf_range(0.06, 0.72) + randf_range(-0.32, 0.32)
		)
		splat.position = base_ground + spread_off
		splat.rotation.y = randf_range(0.0, TAU)
		splat.scale = Vector3(0.08, 1.0, 0.08)
		add_child(splat)
		_blood_pool_nodes.append(splat)

		var stw: Tween = create_tween()
		stw.tween_property(splat, "scale", Vector3(randf_range(0.90, 1.32), 1.0, randf_range(0.85, 1.28)), 0.24).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)

	# Cap total persistent blood decals to keep WebGL2 draw calls crisp
	while _blood_pool_nodes.size() > MAX_BLOOD_POOLS:
		var oldest: Node3D = _blood_pool_nodes.pop_front()
		if is_instance_valid(oldest):
			oldest.queue_free()


func launch_checkmate_spear(start_pos: Vector3, target_pos: Vector3, is_white_attacker: bool, on_impact: Callable) -> Node3D:
	var spear := Node3D.new()
	spear.name = "CheckmateSpear"
	spear.position = start_pos
	add_child(spear)
	_battle_fx_nodes.append(spear)

	# Build sleek 3D gilded royal war-spear oriented along -Z (so look_at aims the tip forward!)
	var mat_wood := StandardMaterial3D.new()
	mat_wood.albedo_color = Color(0.46, 0.26, 0.12) if is_white_attacker else Color(0.20, 0.14, 0.10)
	mat_wood.roughness = 0.58

	var mat_gold := StandardMaterial3D.new()
	mat_gold.albedo_color = Color(1.0, 0.84, 0.34) if is_white_attacker else Color(0.86, 0.62, 0.30)
	mat_gold.metallic = 0.94
	mat_gold.roughness = 0.16

	var mat_blade := StandardMaterial3D.new()
	mat_blade.albedo_color = Color(0.95, 0.97, 1.0)
	mat_blade.metallic = 0.96
	mat_blade.roughness = 0.12
	mat_blade.emission_enabled = true
	mat_blade.emission = Color(1.0, 0.72, 0.28)
	mat_blade.emission_energy_multiplier = 0.45

	var mat_tassel := StandardMaterial3D.new()
	mat_tassel.albedo_color = Color(0.85, 0.10, 0.10)
	mat_tassel.emission_enabled = true
	mat_tassel.emission = Color(0.75, 0.08, 0.08)
	mat_tassel.emission_energy_multiplier = 0.8

	# Shaft along Z axis
	var shaft := MeshInstance3D.new()
	var sm := CylinderMesh.new()
	sm.top_radius = 0.028
	sm.bottom_radius = 0.032
	sm.height = 1.95
	shaft.mesh = sm
	shaft.material_override = mat_wood
	shaft.rotation.x = PI * 0.5
	spear.add_child(shaft)

	# Gold collar
	var collar := MeshInstance3D.new()
	var cm := CylinderMesh.new()
	cm.top_radius = 0.044
	cm.bottom_radius = 0.038
	cm.height = 0.12
	collar.mesh = cm
	collar.material_override = mat_gold
	collar.rotation.x = PI * 0.5
	collar.position = Vector3(0, 0, -0.96)
	spear.add_child(collar)

	# Razor spearhead pointing toward -Z
	var head := MeshInstance3D.new()
	var hm := CylinderMesh.new()
	hm.top_radius = 0.004
	hm.bottom_radius = 0.072
	hm.height = 0.46
	head.mesh = hm
	head.material_override = mat_blade
	head.rotation.x = -PI * 0.5
	head.position = Vector3(0, 0, -1.22)
	spear.add_child(head)

	# Crimson war tassel
	var tassel := MeshInstance3D.new()
	var tm := CylinderMesh.new()
	tm.top_radius = 0.075
	tm.bottom_radius = 0.038
	tm.height = 0.24
	tassel.mesh = tm
	tassel.material_override = mat_tassel
	tassel.rotation.x = PI * 0.5
	tassel.position = Vector3(0, 0, -0.80)
	spear.add_child(tassel)

	# Glowing motion trail streak behind the spear
	var trail := MeshInstance3D.new()
	var trm := CylinderMesh.new()
	trm.top_radius = 0.006
	trm.bottom_radius = 0.055
	trm.height = 1.6
	trail.mesh = trm
	trail.material_override = _make_glow_mat(Color(1.0, 0.45, 0.15, 0.65), Color(1.0, 0.32, 0.10), 2.4)
	trail.rotation.x = PI * 0.5
	trail.position = Vector3(0, 0, 1.35)
	spear.add_child(trail)

	var dist: float = start_pos.distance_to(target_pos)
	var flight_dur: float = clampf(0.28 + dist * 0.026, 0.34, 0.62)
	var arc_h: float = clampf(dist * 0.14, 0.55, 2.2)
	var mid_pos: Vector3 = start_pos.lerp(target_pos, 0.5) + Vector3(0, arc_h, 0)

	var tw: Tween = create_tween()
	tw.set_ignore_time_scale(true)
	tw.tween_method(func(t: float) -> void:
		var p0: Vector3 = start_pos.lerp(mid_pos, t)
		var p1: Vector3 = mid_pos.lerp(target_pos, t)
		var cur: Vector3 = p0.lerp(p1, t)
		var tn: float = minf(t + 0.03, 1.0)
		var nxt: Vector3 = start_pos.lerp(mid_pos, tn).lerp(mid_pos.lerp(target_pos, tn), tn)
		spear.position = cur
		if cur.distance_squared_to(nxt) > 0.0001:
			spear.look_at(nxt, Vector3.UP)
	, 0.0, 1.0, flight_dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN)

	tw.tween_callback(func() -> void:
		if is_instance_valid(trail):
			trail.visible = false
		if on_impact.is_valid():
			on_impact.call()
	)
	return spear


func set_graphics_quality(level: int) -> void:
	# 0 = Low, 1 = Medium, 2 = High — all tiers preserve the dark, moody temple atmosphere
	_graphics_quality = clampi(level, 0, 2)
	if _sun_light != null:
		_sun_light.shadow_enabled = (_graphics_quality >= 1)
		_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS if _graphics_quality >= 2 else DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
		_sun_light.light_energy = 0.90 if _graphics_quality == 0 else (0.93 if _graphics_quality == 1 else 0.96)
	if _rim_light != null:
		_rim_light.light_energy = 0.28 if _graphics_quality == 0 else (0.36 if _graphics_quality == 1 else 0.42)
	if _dust_particles != null:
		_dust_particles.visible = (_graphics_quality >= 1)
		_dust_particles.amount = 35 if _graphics_quality == 1 else 75
	if _world_env != null and _world_env.environment != null:
		var env: Environment = _world_env.environment
		env.ambient_light_energy = 0.22 if _graphics_quality == 0 else (0.20 if _graphics_quality == 1 else 0.19)
		env.tonemap_exposure = 0.90
		env.fog_enabled = (_graphics_quality >= 1)
		env.fog_density = 0.0052 if _graphics_quality == 1 else 0.0082
		env.glow_enabled = (_graphics_quality >= 2)
	_torch_base_energy = 0.45 if _graphics_quality == 1 else 0.62
	for tl: OmniLight3D in _torch_lights:
		tl.visible = (_graphics_quality >= 1)
		tl.light_energy = _torch_base_energy

