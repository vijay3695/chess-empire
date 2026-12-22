class_name ChessPiece
extends Node3D

const MODEL_PATHS := {
	ChessEngine.PAWN: "res://assets/models/pawn.glb",
	ChessEngine.KNIGHT: "res://assets/models/knight.glb",
	ChessEngine.BISHOP: "res://assets/models/bishop.glb",
	ChessEngine.ROOK: "res://assets/models/rook.glb",
	ChessEngine.QUEEN: "res://assets/models/queen.glb",
	ChessEngine.KING: "res://assets/models/king.glb",
}

signal _attack_finished()

static var _scene_cache: Dictionary = {}
static var _unit_sphere: SphereMesh = null
static var _unit_box: BoxMesh = null
static var _unit_cyl: CylinderMesh = null
static var _unit_torus: TorusMesh = null
static var _slash_arc_mesh: TorusMesh = null
static var _slash_arc_mat: StandardMaterial3D = null

var piece_type: int = ChessEngine.PAWN
var piece_color: int = ChessEngine.WHITE
var board_square: int = 0

var _model_root: Node3D
var _body_root: Node3D
var _body_base_y: float = 0.0
var _mount_base_y: float = 0.0
var _head_pivot: Node3D
var _head_sculpt_mesh: MeshInstance3D
var _crown_node: Node3D
var _right_arm: Node3D
var _left_arm: Node3D
var _left_leg: Node3D
var _right_leg: Node3D
var _weapon_node: Node3D
var _mount_pivot: Node3D
var _mount_head: Node3D
var _trunk_pivot: Node3D
var _banner_cloth: Node3D
var _shield_pivot: Node3D
var _shield_body_mesh: MeshInstance3D
var _elephant_caparison: MeshInstance3D
var _horse_caparison: MeshInstance3D
var _wheels: Array[Node3D] = []
var _mount_legs: Array[Node3D] = []

var _right_arm_base_rot: Vector3 = Vector3.ZERO
var _left_arm_base_rot: Vector3 = Vector3.ZERO
var _idle_phase: float = 0.0
var _is_animating_action: bool = false
var _in_defensive_check: bool = false
var _is_defeated: bool = false

var _mat_map: Dictionary = {}
var _detail_mats: Dictionary = {}

# Clamped-delta combat duel state machine (prevents wall-clock frame skips from trimming combat)
var _attack_active: bool = false
var _attack_elapsed: float = 0.0
var _attack_duration: float = 1.65
var _attack_tok: int = 0
var _attack_victim: ChessPiece = null
var _attack_start_pos: Vector3 = Vector3.ZERO
var _attack_approach_pos: Vector3 = Vector3.ZERO
var _attack_lunge_pos: Vector3 = Vector3.ZERO
var _attack_target_pos: Vector3 = Vector3.ZERO
var _attack_knight_mid: Vector3 = Vector3.ZERO
var _attack_dir_n: Vector3 = Vector3.FORWARD
var _attack_start_yaw: float = 0.0
var _attack_travel_yaw: float = 0.0
var _attack_dist_total: float = 0.0
var _attack_is_heavy: bool = false
var _attack_on_clash: Callable = Callable()
var _attack_on_impact: Callable = Callable()
var _attack_braced: bool = false
var _attack_clash_fired: bool = false
var _attack_impact_fired: bool = false


func setup(p_type: int, p_color: int, sq: int) -> void:
	piece_type = p_type
	piece_color = p_color
	board_square = sq
	_idle_phase = randf() * TAU
	_create_materials()
	_build_rig()
	# Face opposing kingdom: White faces -Z (toward rank 7), Black faces +Z (toward rank 0)
	rotation.y = PI if piece_color == ChessEngine.WHITE else 0.0


func get_hit_height() -> float:
	match piece_type:
		ChessEngine.KING:
			return 2.30
		ChessEngine.QUEEN:
			return 1.98
		ChessEngine.BISHOP:
			return 2.25
		ChessEngine.KNIGHT:
			return 2.15
		ChessEngine.ROOK:
			return 2.35
		_:
			return 1.72


func get_hit_radius() -> float:
	match piece_type:
		ChessEngine.BISHOP, ChessEngine.ROOK:
			return 0.58
		ChessEngine.KNIGHT:
			return 0.50
		_:
			return 0.42


func get_spear_launch_world_pos() -> Vector3:
	if _right_arm != null and is_instance_valid(_right_arm):
		return _right_arm.global_position + Vector3(0, 0.25, 0)
	return global_position + Vector3(0, get_hit_height() * 0.72, 0)


func _create_materials() -> void:
	_mat_map = PieceMaterialLibrary.get_piece_palette(piece_color, piece_type)
	_detail_mats = PieceMaterialLibrary.get_detail_materials(piece_color)


static func _ensure_detail_meshes() -> void:
	if _unit_sphere == null:
		_unit_sphere = SphereMesh.new()
		_unit_sphere.radius = 0.5
		_unit_sphere.height = 1.0
		_unit_sphere.radial_segments = 10
		_unit_sphere.rings = 6
	if _unit_box == null:
		_unit_box = BoxMesh.new()
		_unit_box.size = Vector3.ONE
	if _unit_cyl == null:
		_unit_cyl = CylinderMesh.new()
		_unit_cyl.top_radius = 0.5
		_unit_cyl.bottom_radius = 0.5
		_unit_cyl.height = 1.0
		_unit_cyl.radial_segments = 10
	if _unit_torus == null:
		_unit_torus = TorusMesh.new()
		_unit_torus.inner_radius = 0.34
		_unit_torus.outer_radius = 0.50
		_unit_torus.rings = 10
		_unit_torus.ring_segments = 8


func _get_model_scene(p_type: int) -> PackedScene:
	if _scene_cache.has(p_type):
		return _scene_cache[p_type]
	var path: String = str(MODEL_PATHS.get(p_type, MODEL_PATHS[ChessEngine.PAWN]))
	var ps: PackedScene = load(path)
	if ps != null:
		_scene_cache[p_type] = ps
	return ps


func _build_rig() -> void:
	for c in get_children():
		remove_child(c)
		c.queue_free()

	_wheels.clear()
	_mount_legs.clear()
	_model_root = null
	_body_root = null
	_head_pivot = null
	_head_sculpt_mesh = null
	_crown_node = null
	_right_arm = null
	_left_arm = null
	_left_leg = null
	_right_leg = null
	_weapon_node = null
	_mount_pivot = null
	_mount_head = null
	_trunk_pivot = null
	_banner_cloth = null
	_shield_pivot = null
	_shield_body_mesh = null
	_elephant_caparison = null
	_horse_caparison = null
	_right_arm_base_rot = Vector3.ZERO
	_left_arm_base_rot = Vector3.ZERO

	var ps: PackedScene = _get_model_scene(piece_type)
	if ps == null:
		push_error("Failed to load 3D model for piece type %d" % piece_type)
		return

	var inst: Node = ps.instantiate()
	_model_root = inst as Node3D
	if _model_root == null:
		_model_root = Node3D.new()
		_model_root.add_child(inst)
	add_child(_model_root)

	_bind_and_recolor_recursive(_model_root)

	if _body_root == null:
		_body_root = _model_root
	_body_base_y = _body_root.position.y
	if _mount_pivot != null:
		_mount_base_y = _mount_pivot.position.y
	if _right_arm != null:
		_right_arm_base_rot = _right_arm.rotation
	if _left_arm != null:
		_left_arm_base_rot = _left_arm.rotation


func _exit_tree() -> void:
	_attack_finished.emit()


func _spawn_slash_arc(heavy: bool = false, tilt_deg: float = 28.0) -> void:
	if not is_inside_tree():
		return
	if _slash_arc_mesh == null:
		_slash_arc_mesh = TorusMesh.new()
		_slash_arc_mesh.inner_radius = 0.72
		_slash_arc_mesh.outer_radius = 0.90
		_slash_arc_mesh.rings = 24
		_slash_arc_mesh.ring_segments = 6

		_slash_arc_mat = StandardMaterial3D.new()
		_slash_arc_mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		_slash_arc_mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		_slash_arc_mat.albedo_color = Color(1.0, 0.97, 0.88, 0.92)
		_slash_arc_mat.emission_enabled = true
		_slash_arc_mat.emission = Color(1.0, 0.92, 0.72)
		_slash_arc_mat.emission_energy_multiplier = 2.6

	var arc := MeshInstance3D.new()
	arc.mesh = _slash_arc_mesh
	arc.material_override = _slash_arc_mat
	arc.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	var base_y: float = 1.48 if (piece_type == ChessEngine.KNIGHT or piece_type == ChessEngine.BISHOP) else 1.24
	arc.position = Vector3(0.0, base_y, 0.68)
	arc.rotation_degrees = Vector3(90.0, 0.0, tilt_deg)
	arc.scale = Vector3(0.65, 0.16, 0.65)
	arc.transparency = 0.05
	add_child(arc)

	var end_sc: float = 1.38 if heavy else 1.12
	var dur: float = 0.24 if heavy else 0.19
	var tw: Tween = create_tween()
	tw.set_ignore_time_scale(true)
	tw.set_parallel(true)
	tw.tween_property(arc, "scale", Vector3(end_sc, 0.16, end_sc), dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
	tw.tween_property(arc, "rotation_degrees:z", tilt_deg - 95.0, dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
	tw.tween_property(arc, "transparency", 1.0, dur)
	tw.chain().tween_callback(func() -> void:
		if is_instance_valid(arc):
			arc.queue_free()
	)


func _bind_and_recolor_recursive(node: Node) -> void:
	var n3 := node as Node3D
	if n3 != null:
		var nm: String = String(n3.name)
		if nm.begins_with("WhiteOnly"):
			n3.visible = (piece_color == ChessEngine.WHITE)
		elif nm.begins_with("BlackOnly"):
			n3.visible = (piece_color == ChessEngine.BLACK)

		match nm:
			"BodyRoot":
				_body_root = n3
			"HeadPivot":
				_head_pivot = n3
			"CrownNode":
				_crown_node = n3
			"RightArm":
				_right_arm = n3
			"LeftArm":
				_left_arm = n3
			"LeftLeg":
				_left_leg = n3
			"RightLeg":
				_right_leg = n3
			"WeaponNode":
				_weapon_node = n3
			"MountPivot":
				_mount_pivot = n3
			"MountHead":
				_mount_head = n3
			"TrunkPivot":
				_trunk_pivot = n3
			"BannerCloth":
				_banner_cloth = n3
			"ShieldPivot":
				_shield_pivot = n3
			"Wheel_L", "Wheel_R":
				_wheels.append(n3)
			"MountLeg_FL", "MountLeg_FR", "MountLeg_BL", "MountLeg_BR":
				_mount_legs.append(n3)

	if node is MeshInstance3D:
		var mi: MeshInstance3D = node
		match mi.name:
			"HeadSculpt":
				_head_sculpt_mesh = mi
			"ShieldBody":
				_shield_body_mesh = mi
			"ElephantCaparison":
				_elephant_caparison = mi
			"HorseCaparison":
				_horse_caparison = mi
		var mesh: Mesh = mi.mesh
		if mesh != null:
			var aabb_sz: Vector3 = mesh.get_aabb().size
			var max_dim: float = maxf(aabb_sz.x, maxf(aabb_sz.y, aabb_sz.z))
			if max_dim < 0.35:
				mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
			var sc: int = mesh.get_surface_count()
			for si in range(sc):
				var orig_mat: Material = mesh.surface_get_material(si)
				var mname: String = ""
				if orig_mat != null:
					mname = orig_mat.resource_name
					var dot_idx: int = mname.find(".")
					if dot_idx > 0:
						mname = mname.substr(0, dot_idx)
				if _mat_map.has(mname):
					mi.set_surface_override_material(si, _mat_map[mname])
				elif mi.name != "BannerCloth" and _mat_map.has("Mat_Piece"):
					mi.set_surface_override_material(si, _mat_map["Mat_Piece"])

	for child in node.get_children():
		_bind_and_recolor_recursive(child)


func _spawn_detail_part(parent: Node3D, mesh: Mesh, mat: Material, pos: Vector3, scl: Vector3, rot_deg: Vector3 = Vector3.ZERO) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.material_override = mat
	mi.position = pos
	mi.scale = scl
	if rot_deg != Vector3.ZERO:
		mi.rotation_degrees = rot_deg
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	parent.add_child(mi)
	return mi


func _attach_character_details() -> void:
	_ensure_detail_meshes()
	if _head_pivot != null:
		_attach_warrior_face_details(_head_pivot)


func _attach_warrior_face_details(head_pivot: Node3D) -> void:
	# Derive exact facial scale from HeadSculpt AABB so features sit cleanly on all 6 unit sizes
	var s: float = 1.0
	if _head_sculpt_mesh != null and _head_sculpt_mesh.mesh != null:
		var aabb: AABB = _head_sculpt_mesh.mesh.get_aabb()
		if aabb.size.x > 0.01:
			s = aabb.size.x / 0.170

	var face_root := Node3D.new()
	face_root.name = "FacialDetails"
	head_pivot.add_child(face_root)

	var m_sclera: Material = _detail_mats["sclera"] as Material
	var m_iris: Material = _detail_mats["iris"] as Material
	var m_kohl: Material = _detail_mats["kohl"] as Material
	var m_hair: Material = _mat_map["Mat_Hair"] as Material
	var m_paint_pri: Material = _detail_mats["warpaint_primary"] as Material
	var m_paint_sec: Material = _detail_mats["warpaint_secondary"] as Material
	var m_paint_gold: Material = _detail_mats["warpaint_gold"] as Material
	var is_queen: bool = (piece_type == ChessEngine.QUEEN)
	var is_king: bool = (piece_type == ChessEngine.KING)

	# 1. Almond eyes: shadowed upper lid / kohl rim + bright sclera + dark glossy iris
	var eye_y: float = 0.174 * s
	var eye_z: float = 0.088 * s
	var eye_x: float = 0.031 * s
	for side: float in [-1.0, 1.0]:
		_spawn_detail_part(
			face_root, _unit_sphere, m_kohl,
			Vector3(side * eye_x, eye_y + 0.002 * s, eye_z - 0.003 * s),
			Vector3(0.025 * s, 0.014 * s, 0.012 * s),
			Vector3(0.0, side * 14.0, side * (-6.0 if not is_queen else 4.0))
		)
		_spawn_detail_part(
			face_root, _unit_sphere, m_sclera,
			Vector3(side * eye_x, eye_y, eye_z + 0.001 * s),
			Vector3(0.021 * s, 0.011 * s, 0.010 * s),
			Vector3(0.0, side * 14.0, 0.0)
		)
		_spawn_detail_part(
			face_root, _unit_sphere, m_iris,
			Vector3(side * eye_x, eye_y, eye_z + 0.0055 * s),
			Vector3(0.011 * s, 0.010 * s, 0.007 * s)
		)

		var brow_angle: float = (-16.0 if not is_queen else 10.0)
		if is_king:
			brow_angle = -11.0
		var brow_thick: float = 0.0075 * s if is_queen else 0.0105 * s
		_spawn_detail_part(
			face_root, _unit_box, m_hair,
			Vector3(side * (eye_x + 0.002 * s), eye_y + 0.016 * s, eye_z + 0.004 * s),
			Vector3(0.030 * s, brow_thick, 0.011 * s),
			Vector3(0.0, side * 14.0, side * brow_angle)
		)

	# 3. Sculpted lips / mouth
	var m_lip: Material = (_detail_mats["lip_queen"] if is_queen else _detail_mats["lip_warrior"]) as Material
	var lip_y: float = (0.114 if is_queen else 0.104) * s
	var lip_z: float = 0.091 * s
	_spawn_detail_part(
		face_root, _unit_sphere, m_lip,
		Vector3(0.0, lip_y, lip_z),
		Vector3((0.030 if is_queen else 0.028) * s, (0.011 if is_queen else 0.009) * s, 0.012 * s)
	)

	# 4. Unit-specific royal forehead tilak / bindi
	if is_queen:
		_spawn_detail_part(
			face_root, _unit_sphere, m_paint_gold,
			Vector3(0.0, 0.197 * s, 0.096 * s),
			Vector3(0.013 * s, 0.019 * s, 0.008 * s)
		)
		_spawn_detail_part(
			face_root, _unit_sphere, m_paint_sec,
			Vector3(0.0, 0.197 * s, 0.099 * s),
			Vector3(0.008 * s, 0.012 * s, 0.006 * s)
		)
	elif is_king:
		_spawn_detail_part(
			face_root, _unit_box, m_paint_gold,
			Vector3(0.0, 0.198 * s, 0.095 * s),
			Vector3(0.011 * s, 0.026 * s, 0.008 * s)
		)
		_spawn_detail_part(
			face_root, _unit_sphere, m_paint_sec,
			Vector3(0.0, 0.196 * s, 0.099 * s),
			Vector3(0.007 * s, 0.015 * s, 0.006 * s)
		)
	else:
		for i in range(3):
			var fy: float = (0.192 + float(i) * 0.0085) * s
			_spawn_detail_part(
				face_root, _unit_box, m_paint_pri,
				Vector3(0.0, fy, 0.095 * s),
				Vector3(0.044 * s, 0.004 * s, 0.007 * s)
			)
		_spawn_detail_part(
			face_root, _unit_sphere, m_paint_sec,
			Vector3(0.0, 0.198 * s, 0.098 * s),
			Vector3(0.009 * s, 0.011 * s, 0.006 * s)
		)


func _attach_shield_rivets(shield_pivot: Node3D, shield_body: MeshInstance3D) -> void:
	if shield_body.mesh == null:
		return
	var aabb: AABB = shield_body.mesh.get_aabb()
	var rad: float = maxf(aabb.size.x, aabb.size.y) * 0.40
	if rad < 0.05:
		return
	var m_trim: Material = _mat_map["Mat_Trim"] as Material
	var rivets_root := Node3D.new()
	rivets_root.name = "ShieldRivets"
	shield_pivot.add_child(rivets_root)
	for i in range(8):
		var ang: float = float(i) * (TAU / 8.0)
		_spawn_detail_part(
			rivets_root, _unit_sphere, m_trim,
			Vector3(cos(ang) * rad, sin(ang) * rad, 0.045),
			Vector3(0.024, 0.024, 0.016)
		)


# --- Continuous subtle idle life (feet stay 100% planted on the granite board!) ---
func _process(delta: float) -> void:
	if _is_defeated:
		return
	if _attack_active:
		_step_attack_animation(minf(delta, 0.05))
		return
	_idle_phase += delta * (2.6 if _in_defensive_check else 1.7)
	if _is_animating_action:
		return

	if _body_root != null:
		_body_root.position.y = _body_base_y
		_body_root.scale.y = 1.0 + sin(_idle_phase) * 0.010

	if _head_pivot != null:
		_head_pivot.rotation.y = sin(_idle_phase * 0.65) * 0.05
	if _mount_head != null:
		_mount_head.rotation.x = sin(_idle_phase * 0.85) * 0.05
	if _trunk_pivot != null:
		_trunk_pivot.rotation.x = sin(_idle_phase * 1.1) * 0.12
	if _banner_cloth != null:
		_banner_cloth.rotation.y = sin(_idle_phase * 2.2) * 0.15

	if _in_defensive_check and _right_arm != null:
		_right_arm.rotation.x = lerpf(_right_arm.rotation.x, _right_arm_base_rot.x - 0.85 + sin(_idle_phase * 2.4) * 0.08, delta * 6.0)
	elif _right_arm != null:
		_right_arm.rotation.x = lerpf(_right_arm.rotation.x, _right_arm_base_rot.x + sin(_idle_phase) * 0.04, delta * 5.0)


var _active_tweens: Array[Tween] = []
var _action_token: int = 0


func _kill_active_tweens() -> void:
	for t: Tween in _active_tweens:
		if t != null and t.is_valid():
			t.kill()
	_active_tweens.clear()


func cancel_action() -> void:
	_action_token += 1
	_attack_active = false
	_attack_victim = null
	_attack_on_clash = Callable()
	_attack_on_impact = Callable()
	_kill_active_tweens()
	_is_animating_action = false
	_attack_finished.emit()
	if _is_defeated:
		if is_inside_tree():
			queue_free()
	else:
		_reset_pose_immediate()


func _new_tween() -> Tween:
	var t: Tween = create_tween()
	t.set_ignore_time_scale(true)
	_active_tweens.append(t)
	return t


func _await_tween_safe(tw: Tween, max_real_sec: float = 1.6, expected_tok: int = -1) -> bool:
	if tw == null or not tw.is_valid() or not is_inside_tree():
		return false
	if expected_tok >= 0 and expected_tok != _action_token:
		if tw.is_valid():
			tw.kill()
		return false
	var done := {"ok": false}
	tw.finished.connect(func() -> void: done["ok"] = true, CONNECT_ONE_SHOT)
	var start_ms: int = Time.get_ticks_msec()
	var max_ms: int = int(maxf(max_real_sec, 0.20) * 1000.0)
	while not bool(done["ok"]):
		if not is_inside_tree():
			return false
		if expected_tok >= 0 and expected_tok != _action_token:
			if tw != null and tw.is_valid():
				tw.kill()
			return false
		if tw == null or not tw.is_valid() or not tw.is_running():
			return bool(done["ok"])
		if Time.get_ticks_msec() - start_ms >= max_ms:
			if tw != null and tw.is_valid():
				tw.kill()
			return false
		await get_tree().process_frame
	return true


func _reset_pose_immediate() -> void:
	if _body_root != null:
		_body_root.position.y = _body_base_y
		_body_root.rotation = Vector3.ZERO
		_body_root.scale = Vector3.ONE
	if _head_pivot != null:
		_head_pivot.rotation = Vector3.ZERO
	if _right_arm != null:
		_right_arm.rotation = _right_arm_base_rot
	if _left_arm != null:
		_left_arm.rotation = _left_arm_base_rot
	if _left_leg != null:
		_left_leg.rotation = Vector3.ZERO
	if _right_leg != null:
		_right_leg.rotation = Vector3.ZERO
	if _mount_pivot != null:
		_mount_pivot.position.y = _mount_base_y
		_mount_pivot.rotation = Vector3.ZERO
	if _mount_head != null:
		_mount_head.rotation = Vector3.ZERO
	if _trunk_pivot != null:
		_trunk_pivot.rotation = Vector3.ZERO
	for leg: Node3D in _mount_legs:
		leg.rotation = Vector3.ZERO


func set_defensive_check_stance(active: bool) -> void:
	_in_defensive_check = active


func _shortest_yaw_target(target_yaw: float) -> float:
	return rotation.y + angle_difference(rotation.y, target_yaw)


func reset_facing() -> void:
	if _is_defeated or not is_inside_tree():
		return
	var base_yaw: float = PI if piece_color == ChessEngine.WHITE else 0.0
	var shortest: float = _shortest_yaw_target(base_yaw)
	var tw: Tween = _new_tween()
	tw.tween_property(self, "rotation:y", shortest, 0.20).set_trans(Tween.TRANS_SINE).set_ease(Tween.EASE_OUT)


func face_world_point(target_pos: Vector3) -> void:
	var dir: Vector3 = target_pos - global_position
	dir.y = 0.0
	if dir.length_squared() > 0.001:
		rotation.y = atan2(dir.x, dir.z)


func face_world_point_smooth(target_pos: Vector3, dur: float = 0.14) -> void:
	if not is_inside_tree():
		return
	var dir: Vector3 = target_pos - global_position
	dir.y = 0.0
	if dir.length_squared() > 0.001:
		var target_yaw: float = _shortest_yaw_target(atan2(dir.x, dir.z))
		var tw: Tween = _new_tween()
		tw.tween_property(self, "rotation:y", target_yaw, dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)


# --- Piece-specific Movement Animation ---
func animate_move_to(target_pos: Vector3, fast_mode: bool, on_land: Callable = Callable()) -> void:
	if not is_inside_tree():
		return
	_action_token += 1
	var tok: int = _action_token
	_kill_active_tweens()
	_is_animating_action = true
	var start_pos: Vector3 = global_position
	var dist: float = start_pos.distance_to(target_pos)
	var dur: float = 0.15 if fast_mode else clampf(0.34 + dist * 0.052, 0.36, 0.72)

	# Smooth shortest-angle turn toward travel vector (never spins awkwardly!)
	var dir: Vector3 = target_pos - start_pos
	dir.y = 0.0
	if dir.length_squared() > 0.001:
		var travel_yaw: float = _shortest_yaw_target(atan2(dir.x, dir.z))
		if fast_mode:
			rotation.y = travel_yaw
		else:
			var turn_tw: Tween = _new_tween()
			turn_tw.tween_property(self, "rotation:y", travel_yaw, 0.09).set_trans(Tween.TRANS_QUAD)
			await _await_tween_safe(turn_tw, 0.6, tok)
			if tok != _action_token:
				return
			if not is_inside_tree():
				_is_animating_action = false
				return

	if piece_type == ChessEngine.KNIGHT and not fast_mode:
		# Athletic warhorse gather -> dynamic leaping gallop -> cushioned landing (rider stays locked in saddle!)
		var rear_tw: Tween = _new_tween()
		rear_tw.set_parallel(true)
		if _mount_pivot != null:
			rear_tw.tween_property(_mount_pivot, "position:y", _mount_base_y - 0.06, 0.12).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
			rear_tw.tween_property(_mount_pivot, "rotation:x", -0.24, 0.12).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
		if _mount_head != null:
			rear_tw.tween_property(_mount_head, "rotation:x", 0.18, 0.12)
		if _body_root != null:
			rear_tw.tween_property(_body_root, "rotation:x", 0.16, 0.12)
		for i in range(_mount_legs.size()):
			var front: bool = (i < 2)
			rear_tw.tween_property(_mount_legs[i], "rotation:x", -0.58 if front else 0.42, 0.12)
		rear_tw.tween_interval(0.12)
		await _await_tween_safe(rear_tw, 0.5, tok)
		if tok != _action_token:
			return
		if not is_inside_tree():
			_is_animating_action = false
			return

		var leap_dur: float = 0.46
		var mid: Vector3 = start_pos.lerp(target_pos, 0.5)
		mid.y += 0.82
		var leap_tw: Tween = _new_tween()
		leap_tw.tween_method(func(t: float) -> void:
			if tok != _action_token:
				return
			var p0: Vector3 = start_pos.lerp(mid, t)
			var p1: Vector3 = mid.lerp(target_pos, t)
			global_position = p0.lerp(p1, t)
			if _mount_pivot != null:
				_mount_pivot.position.y = _mount_base_y
				_mount_pivot.rotation.x = lerpf(-0.26, 0.16, t)
			if _mount_head != null:
				_mount_head.rotation.x = lerpf(0.18, -0.14, t) + sin(t * PI * 2.0) * 0.08
			if _body_root != null:
				_body_root.rotation.x = lerpf(0.16, 0.24, sin(t * PI))
			if _right_arm != null:
				_right_arm.rotation.x = _right_arm_base_rot.x - 0.35 * sin(t * PI)
			# Dynamic 4-beat gallop extension -> landing tuck
			for i in range(_mount_legs.size()):
				var front: bool = (i < 2)
				var asym: float = 0.12 if (i == 0 or i == 3) else -0.12
				if front:
					_mount_legs[i].rotation.x = lerpf(-0.68, 0.42, t) + asym * sin(t * PI * 2.0)
				else:
					_mount_legs[i].rotation.x = lerpf(0.56, -0.28, t) - asym * sin(t * PI * 2.0)
		, 0.0, 1.0, leap_dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN_OUT)
		await _await_tween_safe(leap_tw, 1.1, tok)
		if tok != _action_token:
			return
		if not is_inside_tree():
			_is_animating_action = false
			return

		global_position = target_pos
		if on_land.is_valid():
			on_land.call()
		var land_tw: Tween = _new_tween()
		land_tw.set_parallel(true)
		if _mount_pivot != null:
			land_tw.tween_property(_mount_pivot, "position:y", _mount_base_y - 0.08, 0.08).set_trans(Tween.TRANS_QUAD)
			land_tw.tween_property(_mount_pivot, "rotation:x", 0.08, 0.08)
		if _body_root != null:
			land_tw.tween_property(_body_root, "rotation:x", 0.08, 0.08)
		land_tw.tween_interval(0.08)
		await _await_tween_safe(land_tw, 0.4, tok)
		if tok != _action_token:
			return
		if not is_inside_tree():
			_is_animating_action = false
			return

		var rec_tw: Tween = _new_tween()
		rec_tw.set_parallel(true)
		if _mount_pivot != null:
			rec_tw.tween_property(_mount_pivot, "position:y", _mount_base_y, 0.12).set_trans(Tween.TRANS_SINE)
			rec_tw.tween_property(_mount_pivot, "rotation:x", 0.0, 0.12)
		if _mount_head != null:
			rec_tw.tween_property(_mount_head, "rotation:x", 0.0, 0.12)
		if _body_root != null:
			rec_tw.tween_property(_body_root, "rotation:x", 0.0, 0.12)
		if _right_arm != null:
			rec_tw.tween_property(_right_arm, "rotation", _right_arm_base_rot, 0.12)
		for leg: Node3D in _mount_legs:
			rec_tw.tween_property(leg, "rotation:x", 0.0, 0.12)
		rec_tw.tween_interval(0.12)
		await _await_tween_safe(rec_tw, 0.4, tok)
		if tok != _action_token:
			return
		if not is_inside_tree():
			_is_animating_action = false
			return
	else:
		var tw: Tween = _new_tween()
		if piece_type == ChessEngine.ROOK and not fast_mode:
			tw.tween_method(func(t: float) -> void:
				if tok != _action_token:
					return
				global_position = start_pos.lerp(target_pos, t)
				if _body_root != null:
					_body_root.rotation.x = sin(t * PI) * 0.05
				for w: Node3D in _wheels:
					w.rotation.x = t * dist * 2.2
			, 0.0, 1.0, dur).set_trans(Tween.TRANS_CUBIC).set_ease(Tween.EASE_IN_OUT)
		elif piece_type == ChessEngine.BISHOP and not fast_mode:
			tw.tween_method(func(t: float) -> void:
				if tok != _action_token:
					return
				global_position = start_pos.lerp(target_pos, t)
				var walk_ph: float = t * PI * 4.0
				if _mount_pivot != null:
					_mount_pivot.position.y = _mount_base_y + absf(sin(walk_ph)) * 0.07
					_mount_pivot.rotation.z = sin(walk_ph) * 0.035
				if _mount_head != null:
					_mount_head.rotation.x = sin(walk_ph) * 0.07
				if _trunk_pivot != null:
					_trunk_pivot.rotation.x = sin(walk_ph * 0.5) * 0.24 - 0.10
				for i in range(_mount_legs.size()):
					var ph: float = walk_ph + (PI if (i == 1 or i == 2) else 0.0)
					_mount_legs[i].rotation.x = sin(ph) * 0.28
			, 0.0, 1.0, dur).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN_OUT)
		else:
			tw.tween_method(func(t: float) -> void:
				if tok != _action_token:
					return
				global_position = start_pos.lerp(target_pos, t)
				if not fast_mode:
					var stride_phase: float = t * PI * 4.0
					if _body_root != null:
						_body_root.position.y = _body_base_y + absf(sin(stride_phase)) * 0.055
						_body_root.rotation.x = 0.08 * sin(t * PI)
						_body_root.rotation.z = sin(stride_phase) * 0.025
					if _left_leg != null:
						_left_leg.rotation.x = sin(stride_phase) * 0.44
					if _right_leg != null:
						_right_leg.rotation.x = -sin(stride_phase) * 0.44
					if _left_arm != null:
						_left_arm.rotation.x = _left_arm_base_rot.x - sin(stride_phase) * 0.28
					if _right_arm != null:
						_right_arm.rotation.x = _right_arm_base_rot.x + sin(stride_phase) * 0.28
			, 0.0, 1.0, dur).set_trans(Tween.TRANS_SINE).set_ease(Tween.EASE_IN_OUT)
		await _await_tween_safe(tw, 1.6, tok)
		if tok != _action_token:
			return
		if not is_inside_tree():
			_is_animating_action = false
			return
		global_position = target_pos
		# Landing FX (dust/shake) should fire for every piece type in all camera modes.
		if on_land.is_valid():
			on_land.call()
		if tok != _action_token:
			return

	if not is_inside_tree():
		_is_animating_action = false
		return
	global_position = target_pos
	_reset_pose_immediate()
	_is_animating_action = false
	reset_facing()


# --- Dramatic Long-Range Checkmate Spear Throw Windup & Release ---
func animate_spear_throw_windup(target_pos: Vector3) -> void:
	if not is_inside_tree():
		return
	_action_token += 1
	var tok: int = _action_token
	_kill_active_tweens()
	_is_animating_action = true
	face_world_point_smooth(target_pos, 0.14)
	var tw: Tween = _new_tween()
	tw.set_parallel(true)
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", -2.30, 0.34).set_trans(Tween.TRANS_BACK).set_ease(Tween.EASE_OUT)
	if _body_root != null:
		tw.tween_property(_body_root, "rotation:x", -0.20, 0.34).set_trans(Tween.TRANS_SINE)
	if _mount_pivot != null:
		tw.tween_property(_mount_pivot, "rotation:x", -0.20, 0.34).set_trans(Tween.TRANS_SINE)
	tw.tween_interval(0.34)
	await _await_tween_safe(tw, 1.0, tok)
	if tok != _action_token:
		return


func animate_spear_throw_release() -> void:
	if not is_inside_tree():
		_is_animating_action = false
		return
	_action_token += 1
	var tok: int = _action_token
	_kill_active_tweens()
	var tw: Tween = _new_tween()
	tw.set_parallel(true)
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", 0.65, 0.14).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _body_root != null:
		tw.tween_property(_body_root, "rotation:x", 0.15, 0.14).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _mount_pivot != null:
		tw.tween_property(_mount_pivot, "rotation:x", 0.0, 0.18)
	tw.tween_interval(0.18)
	await _await_tween_safe(tw, 0.8, tok)
	if tok != _action_token:
		return
	if not is_inside_tree():
		_is_animating_action = false
		return
	var tw2: Tween = _new_tween()
	tw2.set_parallel(true)
	if _right_arm != null:
		tw2.tween_property(_right_arm, "rotation:x", 0.0, 0.30)
	if _body_root != null:
		tw2.tween_property(_body_root, "rotation:x", 0.0, 0.30)
	tw2.tween_interval(0.30)
	await _await_tween_safe(tw2, 0.9, tok)
	if tok != _action_token:
		return
	_is_animating_action = false


# --- Defender Defensive Stance & Weighty Guard-Break Stagger/Recoil ---
func animate_defensive_brace(attacker_pos: Vector3) -> void:
	if _is_defeated or not is_inside_tree():
		return
	_action_token += 1
	_kill_active_tweens()
	_is_animating_action = true
	face_world_point_smooth(attacker_pos, 0.12)
	var tw: Tween = _new_tween()
	tw.set_parallel(true)
	if _left_arm != null:
		tw.tween_property(_left_arm, "rotation:x", -1.12, 0.16).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
		tw.tween_property(_left_arm, "rotation:y", 0.36, 0.16)
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", -1.24, 0.16).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)
	if _body_root != null:
		tw.tween_property(_body_root, "rotation:x", -0.09, 0.16)
		tw.tween_property(_body_root, "position:y", _body_base_y - 0.05, 0.16)


func animate_guard_break(impact_dir: Vector3 = Vector3.ZERO) -> void:
	if _is_defeated or not is_inside_tree():
		return
	_action_token += 1
	_kill_active_tweens()
	var push_dir: Vector3 = impact_dir
	push_dir.y = 0.0
	if push_dir.length_squared() < 0.001:
		push_dir = -global_transform.basis.z
	else:
		push_dir = push_dir.normalized()

	var recoil_pos: Vector3 = global_position + push_dir * 0.24
	var tw: Tween = _new_tween()
	tw.set_parallel(true)
	# Physical backward stagger jolt across the granite tile
	tw.tween_property(self, "global_position", recoil_pos, 0.10).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _left_arm != null:
		tw.tween_property(_left_arm, "rotation:y", -0.96, 0.09).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
		tw.tween_property(_left_arm, "rotation:x", -0.35, 0.09)
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", -1.65, 0.09).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _head_pivot != null:
		tw.tween_property(_head_pivot, "rotation:x", -0.34, 0.09).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _mount_pivot != null:
		tw.tween_property(_mount_pivot, "rotation:x", -0.16, 0.10).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _mount_head != null:
		tw.tween_property(_mount_head, "rotation:x", -0.26, 0.10)
	if _body_root != null:
		tw.tween_property(_body_root, "rotation:x", -0.24, 0.09).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
		tw.tween_property(_body_root, "rotation:y", -0.38, 0.09).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
		tw.tween_property(_body_root, "position:y", _body_base_y - 0.08, 0.09)
		# Crisp damped recoil shudder on Z axis so steel impact feels physical
		tw.tween_method(func(s: float) -> void:
			if _body_root != null and is_instance_valid(_body_root):
				_body_root.rotation.z = sin(s * PI * 4.0) * (1.0 - s) * 0.14
		, 0.0, 1.0, 0.16)


# --- Full, Dramatic, Piece-Specific Battlefield Duel (clamped-delta state machine — never trimmed!) ---
func animate_attack_strike(target_pos: Vector3, victim: ChessPiece, on_clash: Callable, on_impact: Callable) -> void:
	if not is_inside_tree():
		return
	_action_token += 1
	_attack_tok = _action_token
	_kill_active_tweens()
	_is_animating_action = true

	_attack_start_pos = global_position
	_attack_start_yaw = rotation.y
	var attack_dir: Vector3 = target_pos - _attack_start_pos
	attack_dir.y = 0.0
	_attack_dir_n = attack_dir.normalized() if attack_dir.length_squared() > 0.001 else Vector3(0, 0, -1)
	_attack_travel_yaw = _shortest_yaw_target(atan2(_attack_dir_n.x, _attack_dir_n.z))
	_attack_is_heavy = piece_type in [ChessEngine.KNIGHT, ChessEngine.BISHOP, ChessEngine.ROOK, ChessEngine.KING]

	var victim_rad: float = victim.get_hit_radius() if (victim != null and is_instance_valid(victim)) else 0.44
	var engage_dist: float = maxf(get_hit_radius() + victim_rad + 0.46, 1.32)
	_attack_dist_total = _attack_start_pos.distance_to(target_pos)
	_attack_target_pos = target_pos
	_attack_approach_pos = target_pos - _attack_dir_n * minf(engage_dist, maxf(_attack_dist_total - 0.15, 0.0))
	_attack_lunge_pos = _attack_approach_pos.lerp(target_pos, 0.36)
	_attack_knight_mid = _attack_start_pos.lerp(_attack_approach_pos, 0.5) + Vector3(0, 0.85, 0)

	_attack_victim = victim
	_attack_on_clash = on_clash
	_attack_on_impact = on_impact
	_attack_braced = false
	_attack_clash_fired = false
	_attack_impact_fired = false
	_attack_elapsed = 0.0
	_attack_duration = 1.65
	_attack_active = true

	await _attack_finished


func _step_attack_animation(dt: float) -> void:
	if _attack_tok != _action_token or not is_inside_tree():
		_attack_active = false
		_attack_finished.emit()
		return

	_attack_elapsed += dt
	var e_t: float = _attack_elapsed
	var victim: ChessPiece = _attack_victim

	# Phase 1 (0.00 - 0.14s): Turn cleanly to face opponent; defender raises weapon/shield
	if e_t < 0.14:
		var u: float = clampf(e_t / 0.14, 0.0, 1.0)
		rotation.y = lerpf(_attack_start_yaw, _attack_travel_yaw, u)
		return
	rotation.y = _attack_travel_yaw

	if not _attack_braced:
		_attack_braced = true
		if victim != null and is_instance_valid(victim) and not victim.is_defeated():
			victim.animate_defensive_brace(_attack_start_pos)

	# Phase 2 (0.14 - 0.52s): Decisive piece-specific charge into clash range
	if e_t < 0.52:
		var u: float = clampf((e_t - 0.14) / 0.38, 0.0, 1.0)
		var ease_q: float = u * u
		if piece_type == ChessEngine.KNIGHT:
			# Powerful cavalry charge with slight leap arc & galloping legs (rider locked in saddle!)
			global_position = _attack_start_pos.lerp(_attack_knight_mid, ease_q).lerp(_attack_knight_mid.lerp(_attack_approach_pos, ease_q), ease_q)
			var gal: float = u * PI * 4.0
			if _mount_pivot != null:
				_mount_pivot.position.y = _mount_base_y
				_mount_pivot.rotation.x = lerpf(-0.24, 0.10, ease_q)
			if _mount_head != null:
				_mount_head.rotation.x = sin(gal) * 0.12
			if _body_root != null:
				_body_root.rotation.x = lerpf(0.0, 0.22, ease_q)
			for i in range(_mount_legs.size()):
				var front: bool = (i < 2)
				_mount_legs[i].rotation.x = sin(gal + (0.0 if front else PI)) * 0.52
		elif piece_type == ChessEngine.ROOK:
			global_position = _attack_start_pos.lerp(_attack_approach_pos, u * u * u)
			if _body_root != null:
				_body_root.rotation.x = lerpf(0.0, 0.08, ease_q)
			for w: Node3D in _wheels:
				w.rotation.x = ease_q * _attack_dist_total * 3.2
		elif piece_type == ChessEngine.BISHOP:
			global_position = _attack_start_pos.lerp(_attack_approach_pos, ease_q)
			var walk_ph: float = u * PI * 4.0
			if _mount_pivot != null:
				_mount_pivot.position.y = _mount_base_y + absf(sin(walk_ph)) * 0.08
				_mount_pivot.rotation.z = sin(walk_ph) * 0.04
			if _mount_head != null:
				_mount_head.rotation.x = lerpf(0.0, 0.16, ease_q)
			if _trunk_pivot != null:
				_trunk_pivot.rotation.x = sin(walk_ph * 0.5) * 0.28
			for i in range(_mount_legs.size()):
				var ph: float = walk_ph + (PI if (i == 1 or i == 2) else 0.0)
				_mount_legs[i].rotation.x = sin(ph) * 0.28
		else:
			global_position = _attack_start_pos.lerp(_attack_approach_pos, ease_q)
			var sp: float = u * PI * 4.0
			if _left_leg != null:
				_left_leg.rotation.x = sin(sp) * 0.48
			if _right_leg != null:
				_right_leg.rotation.x = -sin(sp) * 0.48
			if _left_arm != null:
				_left_arm.rotation.x = _left_arm_base_rot.x - sin(sp) * 0.30
			if _body_root != null:
				_body_root.rotation.x = lerpf(0.0, 0.16, ease_q)
		return

	# Plant feet cleanly at clash range before sword wind-up
	if e_t < 0.90:
		global_position = _attack_approach_pos
	if _left_leg != null:
		_left_leg.rotation.x = 0.0
	if _right_leg != null:
		_right_leg.rotation.x = 0.0
	if piece_type != ChessEngine.KNIGHT:
		for leg: Node3D in _mount_legs:
			leg.rotation.x = 0.0

	# Phase 3 (0.52 - 0.72s): High dramatic wind-up (horse rears & kicks front legs!)
	if e_t < 0.72:
		var u: float = clampf((e_t - 0.52) / 0.20, 0.0, 1.0)
		var se: float = sin(u * PI * 0.5)
		if _right_arm != null:
			# Raise sword/spear high overhead (-2.48 rad) ready to cleave forward
			_right_arm.rotation.x = lerpf(_right_arm_base_rot.x, -2.48, se)
			_right_arm.rotation.z = lerpf(0.0, 0.32, se)
		if _left_arm != null:
			_left_arm.rotation.x = lerpf(_left_arm_base_rot.x, -1.15, se)
		if piece_type == ChessEngine.KNIGHT:
			if _mount_pivot != null:
				_mount_pivot.rotation.x = lerpf(0.10, -0.34, se)
				_mount_pivot.position.y = _mount_base_y + 0.10 * se
			if _mount_head != null:
				_mount_head.rotation.x = lerpf(0.0, 0.24, se)
			for i in range(_mount_legs.size()):
				_mount_legs[i].rotation.x = lerpf(0.0, -0.78 if i < 2 else 0.24, se)
			if _body_root != null:
				_body_root.rotation.x = lerpf(0.22, -0.06, se)
				_body_root.rotation.y = lerpf(0.0, -0.36, se)
		elif piece_type == ChessEngine.BISHOP:
			if _mount_pivot != null:
				_mount_pivot.position.y = _mount_base_y
				_mount_pivot.rotation.z = 0.0
			if _mount_head != null:
				_mount_head.rotation.x = lerpf(0.16, -0.38, se)
			if _trunk_pivot != null:
				_trunk_pivot.rotation.x = lerpf(0.0, -0.88, se)
			if _body_root != null:
				_body_root.rotation.y = lerpf(0.0, -0.28, se)
		elif _body_root != null:
			_body_root.rotation.x = lerpf(0.16, -0.18, se)
			_body_root.rotation.y = lerpf(0.0, -0.44, se)
		return

	# Fire first steel-on-shield clash + diagonal slash arc!
	if not _attack_clash_fired:
		_attack_clash_fired = true
		_spawn_slash_arc(false, 42.0)
		if _attack_on_clash.is_valid():
			_attack_on_clash.call()
		if victim != null and is_instance_valid(victim) and not victim.is_defeated():
			victim.animate_guard_break(_attack_dir_n)

	# Phase 4 (0.72 - 0.90s): First slash sweeps across enemy shield, then rebounds high for lethal blow
	if e_t < 0.90:
		var u: float = clampf((e_t - 0.72) / 0.18, 0.0, 1.0)
		if u < 0.45:
			var k: float = u / 0.45
			if _right_arm != null:
				_right_arm.rotation.x = lerpf(-2.48, -0.95, k)
				_right_arm.rotation.z = lerpf(0.32, -0.42, k)
			if _body_root != null:
				_body_root.rotation.y = lerpf(-0.44, 0.46, k)
			if piece_type == ChessEngine.KNIGHT and _mount_pivot != null:
				_mount_pivot.rotation.x = lerpf(-0.34, 0.08, k)
				_mount_pivot.position.y = lerpf(_mount_base_y + 0.10, _mount_base_y, k)
		else:
			var k: float = (u - 0.45) / 0.55
			if _right_arm != null:
				_right_arm.rotation.x = lerpf(-0.95, -2.55, k)
				_right_arm.rotation.z = lerpf(-0.42, 0.15, k)
			if _body_root != null:
				_body_root.rotation.y = lerpf(0.46, -0.30, k)
		return

	# Phase 5 (0.90 - 1.08s): Lethal killing blow lunge forward!
	if e_t < 1.08:
		var u: float = clampf((e_t - 0.90) / 0.18, 0.0, 1.0)
		var e_in: float = u * u * u
		global_position = _attack_approach_pos.lerp(_attack_lunge_pos, e_in)
		if _right_arm != null:
			# Violent overhead cleave straight down through target forward (-0.98 rad)
			_right_arm.rotation.x = lerpf(-2.55, -0.92, e_in)
			_right_arm.rotation.z = lerpf(0.15, -0.22, e_in)
		if piece_type == ChessEngine.KNIGHT:
			if _mount_pivot != null:
				_mount_pivot.rotation.x = lerpf(0.08, 0.18, e_in)
				_mount_pivot.position.y = _mount_base_y
			for i in range(_mount_legs.size()):
				_mount_legs[i].rotation.x = lerpf(_mount_legs[i].rotation.x, 0.34 if i < 2 else -0.24, e_in)
			if _body_root != null:
				_body_root.rotation.x = lerpf(0.0, 0.24, e_in)
				_body_root.rotation.y = lerpf(-0.30, 0.52, e_in)
		elif piece_type == ChessEngine.BISHOP:
			if _mount_head != null:
				_mount_head.rotation.x = lerpf(-0.38, 0.30, e_in)
			if _trunk_pivot != null:
				_trunk_pivot.rotation.x = lerpf(-0.88, 0.58, e_in)
			if _body_root != null:
				_body_root.rotation.y = lerpf(-0.28, 0.48, e_in)
		elif _body_root != null:
			_body_root.rotation.x = lerpf(-0.18, 0.24, e_in)
			_body_root.rotation.y = lerpf(-0.30, 0.56, e_in)
		return

	# Fire killing impact FX + heavy steel slash arc + independent knockdown collapse
	if not _attack_impact_fired:
		_attack_impact_fired = true
		_spawn_slash_arc(true, 18.0)
		if _attack_on_impact.is_valid():
			_attack_on_impact.call()
		if victim != null and is_instance_valid(victim) and not victim.is_defeated():
			victim.animate_defeat(_attack_dir_n, _attack_is_heavy)

	# Phase 6 (1.08 - 1.32s): Triumphant follow-through hold while enemy collapses
	if e_t < 1.32:
		return

	# Phase 7 (1.32 - 1.65s): Step decisively onto the conquered square & recover stance
	if e_t < _attack_duration:
		var rec_u: float = clampf((e_t - 1.32) / (_attack_duration - 1.32), 0.0, 1.0)
		var se: float = sin(rec_u * PI * 0.5)
		global_position = _attack_lunge_pos.lerp(_attack_target_pos, se)
		if _body_root != null:
			_body_root.rotation = _body_root.rotation.lerp(Vector3.ZERO, se)
			_body_root.position.y = lerpf(_body_root.position.y, _body_base_y, se)
		if _head_pivot != null:
			_head_pivot.rotation = _head_pivot.rotation.lerp(Vector3.ZERO, se)
		if _right_arm != null:
			_right_arm.rotation = _right_arm.rotation.lerp(_right_arm_base_rot, se)
		if _left_arm != null:
			_left_arm.rotation = _left_arm.rotation.lerp(_left_arm_base_rot, se)
		if _mount_pivot != null:
			_mount_pivot.position.y = lerpf(_mount_pivot.position.y, _mount_base_y, se)
			_mount_pivot.rotation = _mount_pivot.rotation.lerp(Vector3.ZERO, se)
		if _mount_head != null:
			_mount_head.rotation = _mount_head.rotation.lerp(Vector3.ZERO, se)
		if _trunk_pivot != null:
			_trunk_pivot.rotation = _trunk_pivot.rotation.lerp(Vector3.ZERO, se)
		for leg: Node3D in _mount_legs:
			leg.rotation = leg.rotation.lerp(Vector3.ZERO, se)
		return

	_finish_attack_state()


func _finish_attack_state() -> void:
	_attack_active = false
	var victim: ChessPiece = _attack_victim
	var on_impact: Callable = _attack_on_impact
	_attack_victim = null
	_attack_on_clash = Callable()
	_attack_on_impact = Callable()

	if _attack_tok != _action_token:
		_attack_finished.emit()
		return
	if not _attack_impact_fired:
		_attack_impact_fired = true
		if on_impact.is_valid():
			on_impact.call()
		if victim != null and is_instance_valid(victim) and not victim.is_defeated():
			victim.animate_defeat(_attack_dir_n, _attack_is_heavy)
	if is_inside_tree():
		global_position = _attack_target_pos
		_reset_pose_immediate()
	_is_animating_action = false
	if is_inside_tree():
		reset_facing()
	_attack_finished.emit()


# --- Dramatic, Independent Knockdown & Collapse (mounted units tip whole mount + rider together!) ---
func animate_defeat(impact_dir: Vector3 = Vector3.ZERO, heavy_blow: bool = false) -> void:
	if _is_defeated or not is_inside_tree():
		return
	_action_token += 1
	var tok: int = _action_token
	_attack_active = false
	_kill_active_tweens()
	_is_defeated = true
	_is_animating_action = true

	var failsafe: SceneTreeTimer = get_tree().create_timer(1.65, true, false, true)
	failsafe.timeout.connect(func() -> void:
		if is_instance_valid(self):
			queue_free()
	)

	var knock_dir: Vector3 = impact_dir
	knock_dir.y = 0.0
	if knock_dir.length_squared() < 0.001:
		knock_dir = -global_transform.basis.z
	else:
		knock_dir = knock_dir.normalized()

	# Drop weapon to the stone floor on lethal blow
	if _weapon_node != null and is_instance_valid(_weapon_node):
		var w_pos: Vector3 = _weapon_node.global_position
		_weapon_node.reparent(self)
		_weapon_node.global_position = w_pos
		var wtw: Tween = _new_tween()
		wtw.set_parallel(true)
		wtw.tween_property(_weapon_node, "position", Vector3(randf_range(-0.52, 0.52), 0.08, randf_range(-0.52, 0.52)), 0.34).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN)
		wtw.tween_property(_weapon_node, "rotation", Vector3(1.55, randf_range(-1.1, 1.1), 0.7), 0.34)

	var is_mounted: bool = (_mount_pivot != null and (piece_type == ChessEngine.KNIGHT or piece_type == ChessEngine.BISHOP))
	var start_pos: Vector3 = global_position
	var jolt_pos: Vector3 = start_pos + knock_dir * (0.45 if heavy_blow else 0.34)
	var knocked_pos: Vector3 = jolt_pos + knock_dir * (0.66 if heavy_blow else 0.56)
	var twist_sign: float = 1.0 if (randi() & 1) == 0 else -1.0
	var fall_side: float = twist_sign * randf_range(0.14, 0.24)

	var tw: Tween = _new_tween()
	tw.tween_method(func(t: float) -> void:
		if tok != _action_token or not is_inside_tree():
			return
		if is_mounted:
			# Horse / Elephant & rider collapse together realistically onto their side
			if t < 0.18:
				var u: float = clampf(t / 0.18, 0.0, 1.0)
				global_position = start_pos.lerp(jolt_pos, 1.0 - (1.0 - u) * (1.0 - u))
				_mount_pivot.rotation.x = lerpf(0.0, -0.32, u)
				_mount_pivot.rotation.z = lerpf(0.0, twist_sign * 0.24, u)
				if _mount_head != null:
					_mount_head.rotation.x = lerpf(0.0, -0.30, u)
				if _body_root != null:
					_body_root.rotation.x = lerpf(0.0, -0.28, u)
			elif t < 0.58:
				var u: float = clampf((t - 0.18) / 0.40, 0.0, 1.0)
				var e_in: float = u * u
				global_position = jolt_pos.lerp(knocked_pos, u)
				_mount_pivot.rotation.z = lerpf(twist_sign * 0.24, twist_sign * PI * 0.46, e_in)
				_mount_pivot.rotation.x = lerpf(-0.32, -0.10, e_in)
				_mount_pivot.position.y = lerpf(_mount_base_y, 0.34, e_in)
			elif t < 0.72:
				var u: float = clampf((t - 0.58) / 0.14, 0.0, 1.0)
				_mount_pivot.position.y = 0.34 + sin(u * PI) * 0.05
			else:
				var u: float = clampf((t - 0.72) / 0.28, 0.0, 1.0)
				position.y = lerpf(0.0, -1.05, u * u)
		else:
			if t < 0.18:
				var u: float = clampf(t / 0.18, 0.0, 1.0)
				global_position = start_pos.lerp(jolt_pos, 1.0 - (1.0 - u) * (1.0 - u))
				if _body_root != null:
					_body_root.rotation.x = lerpf(0.0, -0.46, u)
					_body_root.rotation.y = lerpf(0.0, twist_sign * 0.34, u)
					_body_root.position.y = lerpf(_body_base_y, _body_base_y + (0.09 if heavy_blow else 0.04), u)
				if _head_pivot != null:
					_head_pivot.rotation.x = lerpf(0.0, -0.52, u)
				if _right_arm != null:
					_right_arm.rotation.x = lerpf(_right_arm_base_rot.x, -2.15, u)
				if _left_arm != null:
					_left_arm.rotation.x = lerpf(_left_arm_base_rot.x, -1.55, u)
			elif t < 0.58:
				var u: float = clampf((t - 0.18) / 0.40, 0.0, 1.0)
				var e_in: float = u * u
				global_position = jolt_pos.lerp(knocked_pos, u)
				if _body_root != null:
					_body_root.rotation.x = lerpf(-0.46, -PI * 0.48, e_in)
					_body_root.rotation.z = lerpf(0.0, fall_side, u)
					_body_root.position.y = lerpf(_body_base_y + (0.09 if heavy_blow else 0.04), 0.06, e_in)
			elif t < 0.72:
				var u: float = clampf((t - 0.58) / 0.14, 0.0, 1.0)
				if _body_root != null:
					_body_root.position.y = 0.06 + sin(u * PI) * 0.05
			else:
				var u: float = clampf((t - 0.72) / 0.28, 0.0, 1.0)
				position.y = lerpf(0.0, -0.95, u * u)
	, 0.0, 1.0, 1.25)
	tw.tween_callback(func() -> void:
		if tok == _action_token and is_inside_tree():
			queue_free()
	)


# --- Piece-specific Check Threat Animation ---
func animate_give_check(enemy_king_pos: Vector3) -> void:
	if not is_inside_tree():
		return
	_action_token += 1
	var tok: int = _action_token
	_kill_active_tweens()
	_is_animating_action = true
	face_world_point_smooth(enemy_king_pos, 0.14)
	var tw: Tween = _new_tween()
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", -1.95, 0.22).set_trans(Tween.TRANS_QUAD)
	if piece_type == ChessEngine.KNIGHT and _mount_pivot != null:
		tw.parallel().tween_property(_mount_pivot, "rotation:x", -0.26, 0.22)
	elif piece_type == ChessEngine.BISHOP and _trunk_pivot != null:
		tw.parallel().tween_property(_trunk_pivot, "rotation:x", -0.80, 0.22)
	tw.tween_interval(0.38)
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", 0.0, 0.22)
	if _mount_pivot != null:
		tw.parallel().tween_property(_mount_pivot, "rotation:x", 0.0, 0.22)
	if _trunk_pivot != null:
		tw.parallel().tween_property(_trunk_pivot, "rotation:x", 0.0, 0.22)
	await _await_tween_safe(tw, 1.4, tok)
	if tok != _action_token:
		return
	_is_animating_action = false


# --- Checkmate Final Defeat: King staggers, collapses, crown & sword tumble to the granite floor ---
func animate_checkmate_king_fall(impact_dir: Vector3 = Vector3.ZERO) -> void:
	if not is_inside_tree():
		return
	_action_token += 1
	var tok: int = _action_token
	_kill_active_tweens()
	_is_defeated = true
	_in_defensive_check = false
	_is_animating_action = true

	var push_dir: Vector3 = impact_dir
	push_dir.y = 0.0
	if push_dir.length_squared() > 0.001:
		push_dir = push_dir.normalized()
	else:
		push_dir = -global_transform.basis.z

	# Initial dramatic stagger & recoil on fatal checkmate blow
	var stag_tw: Tween = _new_tween()
	stag_tw.set_parallel(true)
	stag_tw.tween_property(self, "global_position", global_position + push_dir * 0.28, 0.14).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
	if _body_root != null:
		stag_tw.tween_property(_body_root, "rotation:x", -0.34, 0.14).set_trans(Tween.TRANS_EXPO).set_ease(Tween.EASE_OUT)
		stag_tw.tween_property(_body_root, "rotation:y", 0.26, 0.14)
	if _head_pivot != null:
		stag_tw.tween_property(_head_pivot, "rotation:x", -0.45, 0.14)
	stag_tw.tween_interval(0.14)
	await _await_tween_safe(stag_tw, 0.6, tok)
	if tok != _action_token or not is_inside_tree():
		return

	if _crown_node != null and is_instance_valid(_crown_node):
		var c_pos: Vector3 = _crown_node.global_position
		_crown_node.reparent(self)
		_crown_node.global_position = c_pos
		var ctw: Tween = _new_tween()
		ctw.set_parallel(true)
		ctw.tween_property(_crown_node, "position", Vector3(0.50, 0.12, 0.36), 0.55).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN)
		ctw.tween_property(_crown_node, "rotation", Vector3(1.4, 0.8, 0.6), 0.55)

	if _weapon_node != null and is_instance_valid(_weapon_node):
		var w_pos: Vector3 = _weapon_node.global_position
		_weapon_node.reparent(self)
		_weapon_node.global_position = w_pos
		var wtw: Tween = _new_tween()
		wtw.set_parallel(true)
		wtw.tween_property(_weapon_node, "position", Vector3(-0.55, 0.10, 0.42), 0.48).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN)
		wtw.tween_property(_weapon_node, "rotation", Vector3(1.55, 0.4, 0.9), 0.48)

	var tw: Tween = _new_tween()
	if _body_root != null:
		tw.tween_property(_body_root, "position:y", -0.08, 0.34).set_trans(Tween.TRANS_SINE)
		tw.tween_property(_body_root, "rotation:x", -PI * 0.47, 0.54).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_IN)
	else:
		tw.tween_interval(0.5)
	await _await_tween_safe(tw, 1.5, tok)


func is_defeated() -> bool:
	return _is_defeated


func animate_victory_celebrate() -> void:
	if _is_defeated or not is_inside_tree():
		return
	_action_token += 1
	_kill_active_tweens()
	_is_animating_action = true
	var tw: Tween = _new_tween()
	if _right_arm != null:
		tw.tween_property(_right_arm, "rotation:x", -2.10, 0.32).set_trans(Tween.TRANS_QUAD)
	if _body_root != null:
		tw.parallel().tween_property(_body_root, "position:y", _body_base_y + 0.14, 0.24).set_trans(Tween.TRANS_SINE)
		tw.tween_property(_body_root, "position:y", _body_base_y, 0.24).set_trans(Tween.TRANS_SINE)
