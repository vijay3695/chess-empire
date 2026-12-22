class_name CameraRig
extends Node3D

enum CameraMode {
	TACTICAL = 0,
	TOP_DOWN = 1,
	CINEMATIC = 2,
	PIECE_POV = 3,
}

const MODE_NAMES: Array[String] = ["Tactical", "Top-Down", "Cinematic", "Piece POV"]

signal camera_mode_changed(mode: int)

@export var default_pitch_deg: float = -46.0
@export var default_distance: float = 20.2
@export var min_distance: float = 6.2
@export var max_distance: float = 28.0

var camera: Camera3D
var camera_mode: int = CameraMode.TACTICAL

var _target_focus: Vector3 = Vector3(0, 0.15, 0.0)
var _current_focus: Vector3 = Vector3(0, 0.15, 0.0)
var _target_yaw: float = 0.0
var _current_yaw: float = 0.0
var _target_pitch: float = deg_to_rad(-46.0)
var _current_pitch: float = deg_to_rad(-46.0)
var _target_dist: float = 20.2
var _current_dist: float = 20.2

var _saved_yaw: float = 0.0
var _saved_pitch: float = deg_to_rad(-46.0)
var _saved_dist: float = 20.2
var _saved_focus: Vector3 = Vector3(0, 0.15, 0.0)

var _pov_piece: Node3D = null
var _pov_yaw_offset: float = 0.0
var _pov_pitch_offset: float = 0.0
var _pov_dist: float = 3.85
var _pov_cam_pos: Vector3 = Vector3(0, 8, 12)
var _pov_look_target: Vector3 = Vector3.ZERO
var _pov_initialized: bool = false

var _is_dragging: bool = false
var _last_drag_pos: Vector2 = Vector2.ZERO
var _cinematic_active: bool = false
var _cinematic_orbit_speed: float = 0.0
var _menu_orbit_active: bool = true
var _white_side_yaw: float = 0.0

const MAX_SHAKE_OFFSET: float = 0.42
const MAX_SHAKE_ROLL: float = 0.046 # ~2.6 degrees max roll so it never disorients

var _shake_time: float = 0.0
var _shake_duration: float = 0.0
var _shake_intensity: float = 0.0
var _shake_freq: float = 26.0
var _shake_phase: float = 0.0
var _shake_dir: Vector3 = Vector3.ZERO
var _shake_roll_sign: float = 1.0


func _ready() -> void:
	camera = Camera3D.new()
	camera.fov = 46.0
	camera.near = 0.15
	camera.far = 200.0
	add_child(camera)
	_apply_camera_transform(1.0)


func get_mode_name(mode: int = -1) -> String:
	var m: int = camera_mode if mode < 0 else mode
	if m >= 0 and m < MODE_NAMES.size():
		return MODE_NAMES[m]
	return "Tactical"


func set_pov_target(piece: Node3D) -> void:
	if piece != null and is_instance_valid(piece):
		if _pov_piece != piece:
			_pov_initialized = false
		_pov_piece = piece
	else:
		_pov_piece = null
		_pov_initialized = false


func set_menu_orbit(enabled: bool) -> void:
	_menu_orbit_active = enabled
	_cinematic_orbit_speed = 0.0
	if enabled:
		_cinematic_active = false
		_target_focus = Vector3(0, 0.65, 0)
		_target_pitch = deg_to_rad(-26.0)
		_target_dist = 16.2


func reset_tactical_view(for_color: int = ChessEngine.WHITE) -> void:
	_cinematic_active = false
	_cinematic_orbit_speed = 0.0
	_menu_orbit_active = false
	_white_side_yaw = 0.0 if for_color == ChessEngine.WHITE else PI
	set_camera_mode(CameraMode.TACTICAL, true)


func set_camera_mode(mode: int, force_emit: bool = false) -> void:
	var clamped: int = clampi(mode, 0, CameraMode.PIECE_POV)
	var changed: bool = (clamped != camera_mode) or force_emit
	camera_mode = clamped
	_cinematic_active = false
	_cinematic_orbit_speed = 0.0
	_pov_yaw_offset = 0.0
	_pov_pitch_offset = 0.0
	_pov_dist = 4.60

	match camera_mode:
		CameraMode.TACTICAL:
			_target_focus = Vector3(0, 0.15, 0.0)
			_target_yaw = _white_side_yaw
			_target_pitch = deg_to_rad(default_pitch_deg)
			_target_dist = default_distance
		CameraMode.TOP_DOWN:
			var z_bias: float = -0.35 if _white_side_yaw < 1.0 else 0.35
			_target_focus = Vector3(0, 0.0, z_bias)
			_target_yaw = _white_side_yaw
			_target_pitch = deg_to_rad(-86.0)
			_target_dist = 24.4
		CameraMode.CINEMATIC:
			_target_focus = Vector3(0, 0.55, 0)
			_target_yaw = _white_side_yaw + 0.28
			_target_pitch = deg_to_rad(-30.0)
			_target_dist = 17.8
		CameraMode.PIECE_POV:
			_pov_initialized = false

	if changed:
		camera_mode_changed.emit(camera_mode)


func cycle_camera_mode() -> void:
	set_camera_mode((camera_mode + 1) % 4)


func flip_side_view(for_color: int) -> void:
	if _cinematic_active:
		return
	_white_side_yaw = 0.0 if for_color == ChessEngine.WHITE else PI
	if camera_mode != CameraMode.PIECE_POV:
		_target_yaw = _white_side_yaw + (0.42 if camera_mode == CameraMode.CINEMATIC else 0.0)


func focus_cinematic(world_target: Vector3, yaw_offset: float, pitch_deg: float, dist: float, orbit_speed: float = 0.0) -> void:
	if not _cinematic_active:
		_saved_yaw = _target_yaw
		_saved_pitch = _target_pitch
		_saved_dist = _target_dist
		_saved_focus = _target_focus
	_cinematic_active = true
	_cinematic_orbit_speed = orbit_speed
	_target_focus = world_target + Vector3(0, 1.05, 0)
	_target_yaw = _saved_yaw + yaw_offset
	_target_pitch = deg_to_rad(clampf(pitch_deg, -65.0, -16.0))
	_target_dist = clampf(dist, 5.8, 24.0)


func focus_capture_duel(
	attacker_pos: Vector3,
	defender_pos: Vector3,
	occupied_positions: Array[Vector3],
	attacker_height: float = 1.9,
	defender_height: float = 1.9
) -> void:
	if not _cinematic_active:
		_saved_yaw = _target_yaw
		_saved_pitch = _target_pitch
		_saved_dist = _target_dist
		_saved_focus = _target_focus
	_cinematic_active = true

	var duel_vec: Vector3 = defender_pos - attacker_pos
	duel_vec.y = 0.0
	var duel_dist: float = duel_vec.length()
	var duel_dir: Vector3 = duel_vec / duel_dist if duel_dist > 0.01 else Vector3(0, 0, -1)

	# Focus right between where the attacker engages and where the defender braces
	var engage_pos: Vector3 = defender_pos - duel_dir * minf(1.42, maxf(duel_dist * 0.55, 0.5))
	var focus_y: float = clampf(maxf(attacker_height, defender_height) * 0.48, 0.92, 1.28)
	var mid_focus: Vector3 = engage_pos.lerp(defender_pos, 0.52) + Vector3(0.0, focus_y, 0.0)

	# Duel axis yaw; viewing ~66-92 degrees off the duel axis frames both fighters side-by-side
	var duel_yaw: float = atan2(duel_dir.x, duel_dir.z)
	var brazier_positions: Array[Vector3] = [
		Vector3(-9.8, 1.4, 9.8),
		Vector3(9.8, 1.4, 9.8),
		Vector3(-9.8, 1.4, -9.8),
		Vector3(9.8, 1.4, -9.8),
	]

	var best_score: float = -1e9
	var best_yaw: float = _current_yaw
	var best_pitch_deg: float = -22.0
	var best_dist: float = 7.4
	var best_side_sign: float = 1.0

	var angle_offsets: Array[float] = [deg_to_rad(68.0), deg_to_rad(-68.0), deg_to_rad(84.0), deg_to_rad(-84.0), deg_to_rad(104.0), deg_to_rad(-104.0)]
	var pitch_candidates: Array[float] = [-21.0, -25.5, -31.0]
	var dist_candidates: Array[float] = [6.9, 7.8, 8.8]

	for ang_off: float in angle_offsets:
		var cand_yaw: float = duel_yaw + ang_off
		var yaw_delta: float = absf(angle_difference(_current_yaw, cand_yaw))
		for p_deg: float in pitch_candidates:
			var p_rad: float = deg_to_rad(p_deg)
			for d_cand: float in dist_candidates:
				var dir := Vector3(
					sin(cand_yaw) * cos(p_rad),
					-sin(p_rad),
					cos(cand_yaw) * cos(p_rad)
				)
				var cam_pos: Vector3 = mid_focus + dir * d_cand
				var score: float = 0.0

				# Prefer closer yaw continuity so camera glides smoothly without whipping 180 deg
				score -= yaw_delta * 1.45
				# Prefer intimate dramatic framing (around -21 to -25 deg, dist ~7.2)
				score -= absf(p_deg + 22.0) * 0.12
				score -= absf(d_cand - 7.3) * 0.35

				# Keep well above the granite board & rim trim
				if cam_pos.y < 2.05:
					score -= (2.05 - cam_pos.y) * 18.0

				# Keep inside temple pillars
				if absf(cam_pos.x) > 12.2 or absf(cam_pos.z) > 12.2:
					score -= 7.5

				# Avoid clipping into corner fire braziers
				for bpos: Vector3 in brazier_positions:
					var bd: float = cam_pos.distance_to(bpos)
					if bd < 2.5:
						score -= (2.5 - bd) * 10.0

				# Avoid clipping into or being blocked by adjacent chess pieces
				var seg: Vector3 = mid_focus - cam_pos
				var seg_len_sq: float = maxf(seg.length_squared(), 0.001)
				for occ: Vector3 in occupied_positions:
					var occ_center: Vector3 = occ + Vector3(0.0, 1.05, 0.0)
					var cam_d: float = cam_pos.distance_to(occ_center)
					if cam_d < 2.2:
						score -= (2.2 - cam_d) * 14.0
					var t_proj: float = clampf((occ_center - cam_pos).dot(seg) / seg_len_sq, 0.0, 1.0)
					if t_proj > 0.05 and t_proj < 0.88:
						var closest: Vector3 = cam_pos + seg * t_proj
						var los_d: float = closest.distance_to(occ_center)
						if los_d < 1.28:
							score -= (1.28 - los_d) * 16.0

				if score > best_score:
					best_score = score
					best_yaw = cand_yaw
					best_pitch_deg = p_deg
					best_dist = d_cand
					best_side_sign = 1.0 if ang_off >= 0.0 else -1.0

	_target_focus = mid_focus
	_target_yaw = _current_yaw + angle_difference(_current_yaw, best_yaw)
	_target_pitch = deg_to_rad(best_pitch_deg)
	_target_dist = best_dist
	_cinematic_orbit_speed = 0.14 * best_side_sign


func return_to_tactical() -> void:
	_cinematic_active = false
	_cinematic_orbit_speed = 0.0
	if camera_mode == CameraMode.PIECE_POV:
		_pov_initialized = false
		return
	_target_focus = _saved_focus
	_target_yaw = _saved_yaw
	_target_pitch = _saved_pitch
	_target_dist = _saved_dist


func add_shake(intensity: float = 0.24, duration: float = 0.30, impulse_dir: Vector3 = Vector3.ZERO, freq: float = 26.0) -> void:
	var clamped_int: float = clampf(intensity, 0.0, MAX_SHAKE_OFFSET)
	if clamped_int >= _shake_intensity * 0.75 or _shake_time <= 0.0:
		_shake_freq = clampf(freq, 12.0, 48.0)
		_shake_roll_sign = 1.0 if (randi() & 1) == 0 else -1.0
		if impulse_dir.length_squared() > 0.001:
			_shake_dir = impulse_dir.normalized()
		else:
			_shake_dir = Vector3(0.0, -0.65, 0.0)
	_shake_intensity = clampf(maxf(_shake_intensity, clamped_int), 0.0, MAX_SHAKE_OFFSET)
	_shake_duration = maxf(_shake_duration, clampf(duration, 0.06, 0.85))
	_shake_time = _shake_duration


func _process(delta: float) -> void:
	if _menu_orbit_active:
		_target_yaw += delta * 0.16
	elif _cinematic_active:
		if absf(_cinematic_orbit_speed) > 0.001:
			_target_yaw += delta * _cinematic_orbit_speed
	elif camera_mode == CameraMode.PIECE_POV:
		var look_dir: float = 0.0
		if Input.is_action_pressed("cam_orbit_left"):
			look_dir += 1.0
		if Input.is_action_pressed("cam_orbit_right"):
			look_dir -= 1.0
		if look_dir != 0.0:
			_pov_yaw_offset = clampf(_pov_yaw_offset + look_dir * delta * 1.4, -1.65, 1.65)
		var p_zoom: float = 0.0
		if Input.is_action_pressed("cam_zoom_in"):
			p_zoom -= 1.0
		if Input.is_action_pressed("cam_zoom_out"):
			p_zoom += 1.0
		if p_zoom != 0.0:
			_pov_dist = clampf(_pov_dist + p_zoom * delta * 3.5, 2.6, 6.8)
	else:
		var orbit_dir: float = 0.0
		if Input.is_action_pressed("cam_orbit_left"):
			orbit_dir -= 1.0
		if Input.is_action_pressed("cam_orbit_right"):
			orbit_dir += 1.0
		if orbit_dir != 0.0:
			_target_yaw += orbit_dir * delta * 1.45

		var zoom_dir: float = 0.0
		if Input.is_action_pressed("cam_zoom_in"):
			zoom_dir -= 1.0
		if Input.is_action_pressed("cam_zoom_out"):
			zoom_dir += 1.0
		if zoom_dir != 0.0:
			_target_dist = clampf(_target_dist + zoom_dir * delta * 10.0, min_distance, max_distance)

	if _shake_time > 0.0:
		_shake_time = maxf(_shake_time - delta, 0.0)
		_shake_phase += delta * _shake_freq
		if _shake_time <= 0.0:
			_shake_intensity = 0.0
			_shake_dir = Vector3.ZERO

	var smooth: float = clampf(delta * (7.2 if _cinematic_active else 8.5), 0.0, 1.0)
	_current_focus = _current_focus.lerp(_target_focus, smooth)
	_current_yaw = lerp_angle(_current_yaw, _target_yaw, smooth)
	_current_pitch = lerpf(_current_pitch, _target_pitch, smooth)
	_current_dist = lerpf(_current_dist, _target_dist, smooth)
	_apply_camera_transform(smooth)


func _compute_shake_data() -> Dictionary:
	if _shake_time > 0.0 and _shake_duration > 0.0 and _shake_intensity > 0.0001:
		var t_norm: float = clampf(_shake_time / _shake_duration, 0.0, 1.0)
		var decay: float = t_norm * t_norm
		var mag: float = minf(_shake_intensity * decay, MAX_SHAKE_OFFSET)

		# Layered multi-frequency sinusoidal shake for weighty, non-jittery motion
		var sx: float = (sin(_shake_phase * 1.0) * 0.65 + sin(_shake_phase * 2.37 + 1.1) * 0.35) * mag
		var sy: float = (cos(_shake_phase * 1.29 + 0.5) * 0.65 + sin(_shake_phase * 2.71 + 2.3) * 0.35) * mag * 0.85
		var sz: float = (sin(_shake_phase * 0.89 + 2.0) * 0.60 + cos(_shake_phase * 1.93) * 0.40) * mag * 0.70

		# Directional impact punch that kicks hard on frame 1 and settles smoothly
		var punch_env: float = pow(t_norm, 3.0) * sin(minf((1.0 - t_norm) * PI * 2.5, PI))
		var punch: Vector3 = _shake_dir * (_shake_intensity * 0.55 * punch_env)

		var off: Vector3 = Vector3(sx, sy, sz) + punch
		if off.length() > MAX_SHAKE_OFFSET:
			off = off.normalized() * MAX_SHAKE_OFFSET

		var roll: float = clampf(
			sin(_shake_phase * 1.15) * _shake_roll_sign * (_shake_intensity / MAX_SHAKE_OFFSET) * MAX_SHAKE_ROLL * decay,
			-MAX_SHAKE_ROLL,
			MAX_SHAKE_ROLL
		)
		return {"offset": off, "roll": roll}
	return {"offset": Vector3.ZERO, "roll": 0.0}


func _apply_camera_transform(smooth: float) -> void:
	var shake: Dictionary = _compute_shake_data()
	var shake_off: Vector3 = shake["offset"]
	var shake_roll: float = float(shake["roll"])

	if not _menu_orbit_active and not _cinematic_active and camera_mode == CameraMode.PIECE_POV:
		if _pov_piece != null and is_instance_valid(_pov_piece):
			var p_pos: Vector3 = _pov_piece.global_position
			# Anchor base POV direction to the piece's army facing so turning during combat never whips the camera
			var base_fwd: Vector3 = Vector3(0, 0, -1)
			if _pov_piece is ChessPiece:
				var cp: ChessPiece = _pov_piece as ChessPiece
				base_fwd = Vector3(0, 0, -1) if cp.piece_color == ChessEngine.WHITE else Vector3(0, 0, 1)
			elif _white_side_yaw >= 1.0:
				base_fwd = Vector3(0, 0, 1)

			var fwd: Vector3 = base_fwd.rotated(Vector3.UP, _pov_yaw_offset)
			var right_vec: Vector3 = fwd.cross(Vector3.UP).normalized()

			var eye_h: float = 1.75
			if _pov_piece.has_method("get_hit_height"):
				eye_h = float(_pov_piece.call("get_hit_height"))

			# Heroic elevated over-the-shoulder framing: clear of adjacent pieces, shows full unit & battlefield ahead
			var side_sign: float = -1.0 if p_pos.x > 3.5 else 1.0
			var desired_pos: Vector3 = p_pos - fwd * _pov_dist + right_vec * (1.15 * side_sign) + Vector3(0.0, eye_h + 2.05, 0.0)
			desired_pos.y = clampf(desired_pos.y, 2.95, 6.4)
			var desired_look: Vector3 = p_pos + fwd * 5.4 + Vector3(0.0, clampf(0.55 + _pov_pitch_offset * 2.2, -0.4, 2.2), 0.0)

			if not _pov_initialized:
				_pov_cam_pos = camera.global_position
				_pov_look_target = _current_focus
				_pov_initialized = true

			var pov_smooth: float = clampf(smooth * 1.15, 0.0, 1.0)
			_pov_cam_pos = _pov_cam_pos.lerp(desired_pos, pov_smooth)
			_pov_look_target = _pov_look_target.lerp(desired_look, pov_smooth)

			var pov_final: Vector3 = _pov_cam_pos + shake_off
			pov_final.y = maxf(pov_final.y, 1.65)
			camera.global_position = pov_final
			if camera.global_position.distance_squared_to(_pov_look_target) > 0.001:
				camera.look_at(_pov_look_target + shake_off * 0.30, Vector3.UP)
				if absf(shake_roll) > 0.0001:
					camera.rotate_object_local(Vector3.FORWARD, shake_roll * 0.75)
			return

	var dir := Vector3(
		sin(_current_yaw) * cos(_current_pitch),
		-sin(_current_pitch),
		cos(_current_yaw) * cos(_current_pitch)
	)
	var cam_pos: Vector3 = _current_focus + dir * _current_dist
	var min_y: float = 1.85 if _cinematic_active else 1.35
	if cam_pos.y < min_y:
		cam_pos.y = min_y

	var final_pos: Vector3 = cam_pos + shake_off
	final_pos.y = maxf(final_pos.y, min_y)
	camera.global_position = final_pos
	if camera.global_position.distance_squared_to(_current_focus) > 0.001:
		camera.look_at(_current_focus + shake_off * 0.35, Vector3.UP)
		if absf(shake_roll) > 0.0001:
			camera.rotate_object_local(Vector3.FORWARD, shake_roll)


func handle_input(event: InputEvent) -> bool:
	if _menu_orbit_active or _cinematic_active:
		return false

	if event is InputEventMouseButton:
		var mb: InputEventMouseButton = event
		if mb.button_index == MOUSE_BUTTON_RIGHT or mb.button_index == MOUSE_BUTTON_MIDDLE:
			_is_dragging = mb.pressed
			_last_drag_pos = mb.position
			return true
		elif mb.button_index == MOUSE_BUTTON_WHEEL_UP and mb.pressed:
			if camera_mode == CameraMode.PIECE_POV:
				_pov_dist = clampf(_pov_dist - 0.35, 2.6, 6.8)
			else:
				_target_dist = clampf(_target_dist - 1.2, min_distance, max_distance)
			return true
		elif mb.button_index == MOUSE_BUTTON_WHEEL_DOWN and mb.pressed:
			if camera_mode == CameraMode.PIECE_POV:
				_pov_dist = clampf(_pov_dist + 0.35, 2.6, 6.8)
			else:
				_target_dist = clampf(_target_dist + 1.2, min_distance, max_distance)
			return true

	elif event is InputEventMouseMotion and _is_dragging:
		var mm: InputEventMouseMotion = event
		var rel: Vector2 = mm.position - _last_drag_pos
		_last_drag_pos = mm.position
		if camera_mode == CameraMode.PIECE_POV:
			_pov_yaw_offset = clampf(_pov_yaw_offset - rel.x * 0.006, -1.65, 1.65)
			_pov_pitch_offset = clampf(_pov_pitch_offset - rel.y * 0.004, -0.55, 0.55)
		else:
			_target_yaw -= rel.x * 0.0075
			_target_pitch = clampf(_target_pitch - rel.y * 0.0055, deg_to_rad(-87.0), deg_to_rad(-14.0))
		return true

	elif event.is_action_pressed("cam_reset"):
		cycle_camera_mode()
		return true

	return false


func screen_to_board_plane(screen_pos: Vector2) -> Vector3:
	var origin: Vector3 = camera.project_ray_origin(screen_pos)
	var dir: Vector3 = camera.project_ray_normal(screen_pos)
	if absf(dir.y) < 0.0001:
		return Vector3(999, 0, 999)
	var t: float = -origin.y / dir.y
	if t < 0.0:
		return Vector3(999, 0, 999)
	return origin + dir * t
