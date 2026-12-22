class_name PieceMaterialLibrary
extends RefCounted

const ARMOR_SHADER_PATH := "res://assets/shaders/royal_armor.gdshader"

const TEX_PATHS := {
	"armor_gold_alb": "res://assets/textures/pieces/armor_hammered_gold.jpg",
	"armor_gold_nrm": "res://assets/textures/pieces/armor_hammered_gold_normal.png",
	"armor_gold_rgh": "res://assets/textures/pieces/armor_hammered_gold_roughness.png",
	"armor_dark_alb": "res://assets/textures/pieces/armor_forged_obsidian.jpg",
	"armor_dark_nrm": "res://assets/textures/pieces/armor_forged_obsidian_normal.png",
	"armor_dark_rgh": "res://assets/textures/pieces/armor_forged_obsidian_roughness.png",
	"trim_alb": "res://assets/textures/pieces/armor_engraved_trim.jpg",
	"trim_nrm": "res://assets/textures/pieces/armor_engraved_trim_normal.png",
	"trim_rgh": "res://assets/textures/pieces/armor_engraved_trim_roughness.png",
	"cloth_alb": "res://assets/textures/pieces/cloth_royal_brocade.jpg",
	"cloth_nrm": "res://assets/textures/pieces/cloth_royal_brocade_normal.png",
	"cloth_rgh": "res://assets/textures/pieces/cloth_royal_brocade_roughness.png",
	"caparison_alb": "res://assets/textures/pieces/caparison_ornate.jpg",
	"caparison_nrm": "res://assets/textures/pieces/caparison_ornate_normal.png",
	"caparison_rgh": "res://assets/textures/pieces/caparison_ornate_roughness.png",
	"elephant_alb": "res://assets/textures/pieces/elephant_hide.jpg",
	"elephant_nrm": "res://assets/textures/pieces/elephant_hide_normal.png",
	"elephant_rgh": "res://assets/textures/pieces/elephant_hide_roughness.png",
	"horse_alb": "res://assets/textures/pieces/horse_coat.jpg",
	"horse_nrm": "res://assets/textures/pieces/horse_coat_normal.png",
	"horse_rgh": "res://assets/textures/pieces/horse_coat_roughness.png",
	"leather_alb": "res://assets/textures/pieces/leather_tooled.jpg",
	"leather_nrm": "res://assets/textures/pieces/leather_tooled_normal.png",
	"leather_rgh": "res://assets/textures/pieces/leather_tooled_roughness.png",
	"wood_alb": "res://assets/textures/pieces/wood_carved_teak.jpg",
	"wood_nrm": "res://assets/textures/pieces/wood_carved_teak_normal.png",
	"wood_rgh": "res://assets/textures/pieces/wood_carved_teak_roughness.png",
	"steel_alb": "res://assets/textures/pieces/steel_damascus.jpg",
	"steel_nrm": "res://assets/textures/pieces/steel_damascus_normal.png",
	"steel_rgh": "res://assets/textures/pieces/steel_damascus_roughness.png",
	"banner_white": "res://assets/textures/pieces/banner_white_tiger.jpg",
	"banner_black": "res://assets/textures/pieces/banner_black_tiger.jpg",
}

static var _tex_cache: Dictionary = {}
static var _armor_shader: Shader = null
static var _palette_cache: Dictionary = {}
static var _detail_cache: Dictionary = {}


static func _get_tex(key: String) -> Texture2D:
	if _tex_cache.has(key):
		return _tex_cache[key] as Texture2D
	var path: String = str(TEX_PATHS.get(key, ""))
	if path.is_empty():
		return null
	var tex: Texture2D = load(path) as Texture2D
	if tex != null:
		_tex_cache[key] = tex
	return tex


static func _get_armor_shader() -> Shader:
	if _armor_shader == null:
		_armor_shader = load(ARMOR_SHADER_PATH) as Shader
	return _armor_shader


static func _make_lut_tex(colors: Array) -> ImageTexture:
	var img := Image.create(128, 1, false, Image.FORMAT_RGBA8)
	for i in range(18):
		var c: Color = colors[i] if i < colors.size() else Color.WHITE
		for px in range(4):
			img.set_pixel(i * 4 + px, 0, c)
	return ImageTexture.create_from_image(img)


static func _make_palette_std_mat(is_white: bool, is_royal: bool, mount_key: String) -> StandardMaterial3D:
	var mat := StandardMaterial3D.new()
	var alb: Array = []
	var met_arr: Array = []
	var rgh_arr: Array = []
	var em_arr: Array = []

	if is_white:
		alb = [
			Color(0.76, 0.73, 0.67), # 0 Cloth (warm ivory, no blowout!)
			Color(0.74, 0.59, 0.28) if not is_royal else Color(0.78, 0.63, 0.31), # 1 Armor (rich antique gold)
			Color(0.84, 0.68, 0.30), # 2 Trim (burnished gold)
			Color(0.66, 0.46, 0.32), # 3 Skin
			Color(0.70, 0.72, 0.76), # 4 Metal (forged steel)
			Color(0.58, 0.10, 0.10), # 5 Accent (deep royal crimson)
			Color(0.74, 0.70, 0.62), # 6 Banner fallback
			Color(0.44, 0.29, 0.17), # 7 Wood
			Color(0.78, 0.74, 0.65), # 8 Ivory tusks
			Color(0.72, 0.69, 0.64) if mount_key == "horse" else Color(0.52, 0.50, 0.46), # 9 Mount
			Color(0.11, 0.09, 0.07), # 10 Hair
			Color(0.38, 0.24, 0.14), # 11 Leather
			Color(0.56, 0.54, 0.50), # 12 Stone
			Color(0.74, 0.10, 0.12), # 13 Gem (ruby)
			Color(0.82, 0.80, 0.76), # 14 Sclera
			Color(0.12, 0.08, 0.06), # 15 Iris
			Color(0.54, 0.17, 0.18), # 16 Lip
			Color(0.16, 0.13, 0.10), # 17 Hoof
		]
	else:
		# TRUE NEUTRAL BLACK (ZERO blue tint!) with clear sculpted charcoal contrast & antique gold trim
		alb = [
			Color(0.135, 0.135, 0.14), # 0 Cloth (rich charcoal black)
			Color(0.25, 0.25, 0.26) if not is_royal else Color(0.30, 0.30, 0.31), # 1 Armor (blackened forged iron)
			Color(0.82, 0.65, 0.32), # 2 Trim (burnished antique gold/bronze)
			Color(0.60, 0.42, 0.30), # 3 Skin
			Color(0.66, 0.66, 0.68), # 4 Metal (forged steel blades)
			Color(0.48, 0.10, 0.10), # 5 Accent (oxblood crimson)
			Color(0.16, 0.15, 0.14), # 6 Banner fallback
			Color(0.30, 0.22, 0.16), # 7 Wood (dark walnut)
			Color(0.78, 0.74, 0.65), # 8 Ivory tusks
			Color(0.18, 0.18, 0.185) if mount_key == "horse" else Color(0.34, 0.34, 0.35), # 9 Mount (readable ebony warhorse / slate elephant)
			Color(0.08, 0.08, 0.085), # 10 Hair
			Color(0.28, 0.22, 0.17), # 11 Leather
			Color(0.28, 0.28, 0.29), # 12 Stone
			Color(0.74, 0.14, 0.13), # 13 Gem (dark ruby)
			Color(0.82, 0.80, 0.76), # 14 Sclera
			Color(0.08, 0.06, 0.05), # 15 Iris
			Color(0.44, 0.16, 0.16), # 16 Lip
			Color(0.12, 0.12, 0.125), # 17 Hoof
		]

	# Balanced (metallic, roughness) for non-IBL AMBIENT_SOURCE_COLOR so gold/steel stay rich & readable
	var met_vals: Array = [0.02, 0.46, 0.56, 0.00, 0.66, 0.04, 0.04, 0.03, 0.03, 0.04, 0.04, 0.04, 0.00, 0.28, 0.00, 0.00, 0.00, 0.06]
	var rgh_vals: Array = [0.84, 0.36, 0.28, 0.68, 0.26, 0.76, 0.78, 0.76, 0.34, 0.56, 0.60, 0.66, 0.80, 0.18, 0.22, 0.14, 0.50, 0.44]
	for i in range(18):
		var mv: float = float(met_vals[i])
		var rv: float = float(rgh_vals[i])
		met_arr.append(Color(mv, mv, mv, 1.0))
		rgh_arr.append(Color(rv, rv, rv, 1.0))
		em_arr.append(alb[i] if i == 13 else Color(0.0, 0.0, 0.0, 1.0))

	mat.albedo_color = Color.WHITE
	mat.albedo_texture = _make_lut_tex(alb)
	mat.metallic = 1.0
	mat.metallic_texture = _make_lut_tex(met_arr)
	mat.metallic_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_RED
	mat.roughness = 1.0
	mat.roughness_texture = _make_lut_tex(rgh_arr)
	mat.roughness_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_RED
	mat.emission_enabled = true
	mat.emission = Color.BLACK # EMISSION_OP_ADD: only ruby gem texels (slot 13) emit
	mat.emission_energy_multiplier = 0.22 if is_white else 0.20
	mat.emission_texture = _make_lut_tex(em_arr)
	mat.texture_filter = BaseMaterial3D.TEXTURE_FILTER_NEAREST
	mat.texture_repeat = false
	mat.vertex_color_use_as_albedo = true
	mat.cull_mode = BaseMaterial3D.CULL_BACK
	mat.rim_enabled = true
	mat.rim = 0.06 if is_white else 0.28
	mat.rim_tint = 0.0
	return mat


static func _make_armor_shader_mat(
	alb_key: String,
	nrm_key: String,
	rgh_key: String,
	tint: Color,
	patina: Color,
	rim_col: Color,
	tri_scale: float,
	nrm_str: float,
	metallic: float,
	roughness: float,
	patina_str: float,
	rim_str: float,
	base_emission: float = 0.0
) -> Material:
	var sh: Shader = _get_armor_shader()
	if sh == null:
		var fallback := StandardMaterial3D.new()
		fallback.albedo_color = tint
		fallback.metallic = metallic
		fallback.roughness = roughness
		return fallback

	var sm := ShaderMaterial.new()
	sm.shader = sh
	sm.set_shader_parameter("albedo_tex", _get_tex(alb_key))
	sm.set_shader_parameter("normal_tex", _get_tex(nrm_key))
	sm.set_shader_parameter("roughness_tex", _get_tex(rgh_key))
	sm.set_shader_parameter("albedo_tint", tint)
	sm.set_shader_parameter("patina_color", patina)
	sm.set_shader_parameter("rim_color", rim_col)
	sm.set_shader_parameter("triplanar_scale", tri_scale)
	sm.set_shader_parameter("normal_strength", nrm_str)
	sm.set_shader_parameter("metallic_base", metallic)
	sm.set_shader_parameter("roughness_base", roughness)
	sm.set_shader_parameter("roughness_contrast", 0.28)
	sm.set_shader_parameter("patina_strength", patina_str)
	sm.set_shader_parameter("rim_strength", rim_str)
	sm.set_shader_parameter("rim_power", 3.0)
	sm.set_shader_parameter("base_emission_strength", base_emission)
	return sm


static func _make_triplanar_pbr(
	alb_key: String,
	nrm_key: String,
	rgh_key: String,
	tint: Color,
	uv_scale: float,
	roughness: float,
	metallic: float = 0.0,
	normal_scale: float = 1.0,
	rim_amount: float = 0.0,
	rim_tint: float = 0.5
) -> StandardMaterial3D:
	var mat := StandardMaterial3D.new()
	mat.albedo_color = tint
	if not alb_key.is_empty():
		mat.albedo_texture = _get_tex(alb_key)
	if not nrm_key.is_empty():
		var ntex: Texture2D = _get_tex(nrm_key)
		if ntex != null:
			mat.normal_enabled = true
			mat.normal_texture = ntex
			mat.normal_scale = normal_scale
	if not rgh_key.is_empty():
		var rtex: Texture2D = _get_tex(rgh_key)
		if rtex != null:
			mat.roughness_texture = rtex
			mat.roughness_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_RED
	mat.roughness = roughness
	mat.metallic = metallic
	mat.uv1_triplanar = true
	mat.uv1_triplanar_sharpness = 4.0
	mat.uv1_scale = Vector3(uv_scale, uv_scale, uv_scale)
	if rim_amount > 0.001:
		mat.rim_enabled = true
		mat.rim = rim_amount
		mat.rim_tint = rim_tint
	return mat


static func get_piece_palette(piece_color: int, piece_type: int) -> Dictionary:
	var is_white: bool = (piece_color == ChessEngine.WHITE)
	var is_royal: bool = (piece_type == ChessEngine.KING or piece_type == ChessEngine.QUEEN)
	var mount_key: String = "horse" if piece_type == ChessEngine.KNIGHT else ("elephant" if piece_type == ChessEngine.BISHOP else "none")
	var cache_key: String = "%s_%s_%s" % ["W" if is_white else "B", "R" if is_royal else "S", mount_key]
	if _palette_cache.has(cache_key):
		return _palette_cache[cache_key] as Dictionary

	var pal: Dictionary = {}
	pal["Mat_Piece"] = _make_palette_std_mat(is_white, is_royal, mount_key)

	var m_banner := StandardMaterial3D.new()
	m_banner.albedo_texture = _get_tex("banner_white" if is_white else "banner_black")
	m_banner.albedo_color = Color(0.76, 0.74, 0.70) if is_white else Color(0.82, 0.82, 0.82)
	m_banner.roughness = 0.78
	m_banner.metallic = 0.04
	m_banner.cull_mode = BaseMaterial3D.CULL_DISABLED
	pal["Mat_Banner"] = m_banner

	_palette_cache[cache_key] = pal
	return pal



static func get_detail_materials(piece_color: int) -> Dictionary:
	var is_white: bool = (piece_color == ChessEngine.WHITE)
	var key: String = "W" if is_white else "B"
	if _detail_cache.has(key):
		return _detail_cache[key] as Dictionary

	var d: Dictionary = {}

	var m_sclera := StandardMaterial3D.new()
	m_sclera.albedo_color = Color(0.94, 0.91, 0.86)
	m_sclera.roughness = 0.18
	d["sclera"] = m_sclera

	var m_iris := StandardMaterial3D.new()
	m_iris.albedo_color = Color(0.16, 0.09, 0.05) if is_white else Color(0.10, 0.08, 0.07)
	m_iris.roughness = 0.12
	m_iris.clearcoat_enabled = true
	m_iris.clearcoat = 0.85
	d["iris"] = m_iris

	var m_animal_eye := StandardMaterial3D.new()
	m_animal_eye.albedo_color = Color(0.07, 0.04, 0.03)
	m_animal_eye.roughness = 0.08
	m_animal_eye.clearcoat_enabled = true
	m_animal_eye.clearcoat = 0.95
	m_animal_eye.rim_enabled = true
	m_animal_eye.rim = 0.35
	d["animal_eye"] = m_animal_eye

	var m_kohl := StandardMaterial3D.new()
	m_kohl.albedo_color = Color(0.08, 0.06, 0.06)
	m_kohl.roughness = 0.72
	d["kohl"] = m_kohl

	var m_lip_warrior := StandardMaterial3D.new()
	m_lip_warrior.albedo_color = Color(0.46, 0.26, 0.18) if is_white else Color(0.36, 0.20, 0.15)
	m_lip_warrior.roughness = 0.56
	d["lip_warrior"] = m_lip_warrior

	var m_lip_queen := StandardMaterial3D.new()
	m_lip_queen.albedo_color = Color(0.64, 0.16, 0.18) if is_white else Color(0.52, 0.14, 0.22)
	m_lip_queen.roughness = 0.36
	d["lip_queen"] = m_lip_queen

	var m_beard_silver := StandardMaterial3D.new()
	m_beard_silver.albedo_color = Color(0.52, 0.49, 0.46) if is_white else Color(0.38, 0.38, 0.42)
	m_beard_silver.roughness = 0.68
	d["beard_silver"] = m_beard_silver

	var m_paint_pri := StandardMaterial3D.new()
	m_paint_pri.albedo_color = Color(0.95, 0.91, 0.78) if is_white else Color(0.84, 0.78, 0.66)
	m_paint_pri.roughness = 0.68
	d["warpaint_primary"] = m_paint_pri

	var m_paint_sec := StandardMaterial3D.new()
	m_paint_sec.albedo_color = Color(0.86, 0.16, 0.12) if is_white else Color(0.20, 0.56, 0.88)
	m_paint_sec.roughness = 0.54
	m_paint_sec.emission_enabled = true
	m_paint_sec.emission = Color(0.55, 0.08, 0.06) if is_white else Color(0.12, 0.38, 0.72)
	m_paint_sec.emission_energy_multiplier = 0.22
	d["warpaint_secondary"] = m_paint_sec

	var m_paint_gold := StandardMaterial3D.new()
	m_paint_gold.albedo_color = Color(0.95, 0.78, 0.34) if is_white else Color(0.76, 0.56, 0.34)
	m_paint_gold.metallic = 0.82
	m_paint_gold.roughness = 0.28
	d["warpaint_gold"] = m_paint_gold

	var m_bridle := StandardMaterial3D.new()
	m_bridle.albedo_color = Color(0.34, 0.19, 0.10) if is_white else Color(0.18, 0.12, 0.10)
	m_bridle.roughness = 0.58
	d["bridle"] = m_bridle

	_detail_cache[key] = d
	return d
