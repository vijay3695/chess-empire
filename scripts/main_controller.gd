class_name MainController
extends Node3D

var engine: ChessEngine
var ai: ChessAI

@onready var battlefield: Battlefield = $Battlefield
@onready var camera_rig: CameraRig = $CameraRig
@onready var pieces_root: Node3D = $PiecesRoot
@onready var audio_mgr: AudioManager = $AudioManager
@onready var ui_mgr: UIManager = $UIManager

var _piece_nodes: Dictionary = {} # square_index (int) -> ChessPiece
var _selected_sq: int = -1
var _selected_moves: Array[Dictionary] = []
var _pending_promotion_moves: Array[Dictionary] = []

var _vs_ai: bool = true
var _player_color: int = ChessEngine.WHITE
var _ai_difficulty: int = ChessAI.Difficulty.INTERMEDIATE
var _cinematic_mode: bool = true
var _auto_flip_local: bool = false

var _game_active: bool = false
var _is_animating: bool = false
var _is_ai_thinking: bool = false
var _game_session_id: int = 0
var _anim_token: int = 0
var _ai_token: int = 0
var _anim_start_ms: int = 0
var _anim_timeout_ms: int = 7500
const DEFAULT_ANIM_TIMEOUT_MS := 7500
const CHECKMATE_ANIM_TIMEOUT_MS := 12000
var _ai_start_ms: int = 0
var _ai_timeout_ms: int = 4500
var _last_hover_sq: int = -1
var _last_moved_sq: int = -1

# Full-game cinematic replay state
var _is_replaying: bool = false
var _replay_paused: bool = false
var _replay_moves: Array[Dictionary] = []
var _replay_index: int = 0
var _replay_saved_cinematic: bool = true
var _replay_saved_cam_mode: int = CameraRig.CameraMode.TACTICAL
var _replay_saved_game_active: bool = false
var _replay_saved_gameover: Dictionary = {}
var _replay_start_fen: String = ""


func _process(_delta: float) -> void:
	if _is_replaying:
		return
	if _is_animating and _anim_start_ms > 0:
		if Time.get_ticks_msec() - _anim_start_ms >= _anim_timeout_ms:
			push_warning("Combat/move animation exceeded safety timeout; recovering turn state.")
			_force_complete_turn_transition()
	elif _is_ai_thinking and _ai_start_ms > 0 and _game_active:
		if Time.get_ticks_msec() - _ai_start_ms >= _ai_timeout_ms:
			push_warning("AI search exceeded safety timeout; forcing legal fallback move.")
			_force_ai_fallback_move()


func _ready() -> void:
	engine = ChessEngine.new()
	ai = ChessAI.new()

	ui_mgr.start_game_requested.connect(_on_start_game)
	ui_mgr.undo_requested.connect(_on_undo_requested)
	ui_mgr.reset_camera_requested.connect(_on_reset_camera)
	ui_mgr.camera_mode_selected.connect(_on_camera_mode_selected)
	ui_mgr.resign_requested.connect(_on_resign)
	ui_mgr.return_to_menu_requested.connect(_on_return_to_menu)
	ui_mgr.cinematic_toggled.connect(func(v: bool) -> void: _cinematic_mode = v)
	ui_mgr.auto_flip_toggled.connect(func(v: bool) -> void: _auto_flip_local = v)
	ui_mgr.graphics_quality_changed.connect(func(lvl: int) -> void: battlefield.set_graphics_quality(lvl))
	ui_mgr.audio_volumes_changed.connect(func(m: float, mu: float, s: float) -> void: audio_mgr.set_volumes(m, mu, s))
	ui_mgr.promotion_chosen.connect(_on_promotion_chosen)
	ui_mgr.promotion_cancelled.connect(_on_promotion_cancelled)
	ui_mgr.play_again_requested.connect(_on_play_again)
	ui_mgr.replay_requested.connect(_on_start_replay)
	ui_mgr.replay_pause_toggled.connect(_on_toggle_replay_pause)
	ui_mgr.replay_restart_requested.connect(_on_restart_replay)
	ui_mgr.replay_exit_requested.connect(_on_exit_replay)
	ui_mgr.ui_clicked.connect(func() -> void: audio_mgr.play_sfx("click", 0.04))

	camera_rig.camera_mode_changed.connect(func(mode: int) -> void:
		ui_mgr.update_camera_mode_ui(mode)
	)

	battlefield.set_graphics_quality(ui_mgr.config_graphics)
	ChessPiece.prewarm_fx(self)
	_spawn_all_pieces_from_engine()
	_on_start_game({
		"vs_ai": ui_mgr.config_vs_ai,
		"player_color": ui_mgr.config_player_color,
		"difficulty": ui_mgr.config_difficulty,
		"cinematic": ui_mgr.config_cinematic,
		"auto_flip": ui_mgr.config_auto_flip,
	})


func _invalidate_ai() -> void:
	_ai_token += 1
	if ai != null:
		ai.cancel_search()


func _clear_pending_promotion(clear_selection: bool = true) -> void:
	_pending_promotion_moves.clear()
	ui_mgr.hide_promotion_modal()
	if clear_selection:
		_selected_sq = -1
		_selected_moves.clear()
		if battlefield != null:
			battlefield.clear_selection_highlights()


func _on_start_game(cfg: Dictionary) -> void:
	_game_session_id += 1
	_anim_token += 1
	_anim_start_ms = 0
	_ai_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_is_replaying = false
	_replay_paused = false
	_replay_saved_gameover.clear()
	ui_mgr.set_replay_mode_ui(false)
	_invalidate_ai()
	_reset_time_scale()
	_vs_ai = bool(cfg.get("vs_ai", true))
	_player_color = int(cfg.get("player_color", ChessEngine.WHITE))
	_ai_difficulty = int(cfg.get("difficulty", ChessAI.Difficulty.INTERMEDIATE))
	_cinematic_mode = bool(cfg.get("cinematic", true))
	_auto_flip_local = bool(cfg.get("auto_flip", false))

	engine.reset()
	_selected_sq = -1
	_last_hover_sq = -1
	_last_moved_sq = -1
	_selected_moves.clear()
	_pending_promotion_moves.clear()
	ui_mgr.hide_all_modals()
	_is_animating = false
	_is_ai_thinking = false
	_game_active = true

	battlefield.clear_selection_highlights()
	battlefield.clear_battle_effects()
	battlefield.show_hover_square(-1)
	battlefield.show_last_move(-1, -1)
	battlefield.show_check_square(-1)
	_spawn_all_pieces_from_engine()

	var start_view_color: int = _player_color if _vs_ai else ChessEngine.WHITE
	_refresh_pov_target()
	camera_rig.reset_tactical_view(start_view_color)
	audio_mgr.play_battle_music()

	ui_mgr.update_captured_and_history(engine)
	ui_mgr.set_replay_available(false)
	ui_mgr.update_turn_display(engine.turn, false, false)

	if _vs_ai and engine.turn != _player_color:
		_trigger_ai_turn()


func _on_play_again() -> void:
	_on_start_game({
		"vs_ai": _vs_ai,
		"player_color": _player_color,
		"difficulty": _ai_difficulty,
		"cinematic": _cinematic_mode,
		"auto_flip": _auto_flip_local,
	})


func _on_return_to_menu() -> void:
	_game_session_id += 1
	_anim_token += 1
	_anim_start_ms = 0
	_ai_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_invalidate_ai()
	_reset_time_scale()
	_is_replaying = false
	_replay_paused = false
	_game_active = false
	_is_animating = false
	_is_ai_thinking = false
	_selected_sq = -1
	_last_hover_sq = -1
	_last_moved_sq = -1
	_selected_moves.clear()
	_pending_promotion_moves.clear()
	battlefield.clear_selection_highlights()
	battlefield.clear_battle_effects()
	battlefield.show_hover_square(-1)
	battlefield.show_check_square(-1)
	ui_mgr.set_replay_mode_ui(false)
	ui_mgr.hide_all_modals()
	camera_rig.set_menu_orbit(true)
	audio_mgr.play_battle_music()
	ui_mgr.show_main_menu()


func _on_reset_camera() -> void:
	var view_c: int = _player_color if _vs_ai else (engine.turn if _auto_flip_local else ChessEngine.WHITE)
	camera_rig.reset_tactical_view(view_c)


func _on_camera_mode_selected(mode: int) -> void:
	_refresh_pov_target()
	camera_rig.set_camera_mode(mode)


func _refresh_pov_target() -> void:
	var target: ChessPiece = null
	if _selected_sq >= 0 and _piece_nodes.has(_selected_sq):
		var sp: ChessPiece = _piece_nodes[_selected_sq]
		if sp != null and is_instance_valid(sp):
			target = sp
	if target == null and _last_moved_sq >= 0 and _piece_nodes.has(_last_moved_sq):
		var lp: ChessPiece = _piece_nodes[_last_moved_sq]
		if lp != null and is_instance_valid(lp):
			target = lp
	if target == null:
		var pref_color: int = _player_color if _vs_ai else engine.turn
		var ksq: int = engine.find_king(pref_color)
		if ksq >= 0 and _piece_nodes.has(ksq):
			var kp: ChessPiece = _piece_nodes[ksq]
			if kp != null and is_instance_valid(kp):
				target = kp
	if target == null:
		for sq_key in _piece_nodes.keys():
			var pn: ChessPiece = _piece_nodes[sq_key]
			if pn != null and is_instance_valid(pn):
				target = pn
				break
	camera_rig.set_pov_target(target)


func _on_resign() -> void:
	if _is_replaying or not _game_active or _is_animating:
		return
	_game_session_id += 1
	_anim_token += 1
	_anim_start_ms = 0
	_ai_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_invalidate_ai()
	_reset_time_scale()
	_is_ai_thinking = false
	_game_active = false
	_clear_pending_promotion(true)
	battlefield.show_hover_square(-1)
	ui_mgr.hide_state_banner()
	# The resigning side loses: the human in PvAI, or the side to move in local 2P.
	var loser_color: int = _player_color if _vs_ai else engine.turn
	var winner_color: int = -loser_color
	var winner_name: String = "Ivory Kingdom" if winner_color == ChessEngine.WHITE else "Obsidian Kingdom"
	var loser_name: String = "Ivory Kingdom" if loser_color == ChessEngine.WHITE else "Obsidian Kingdom"
	var title_text: String = "VICTORY" if (not _vs_ai or winner_color == _player_color) else "DEFEAT"
	var sub_text: String = "%s resigned — %s wins" % [loser_name, winner_name]
	_replay_saved_gameover = {"title": title_text, "subtitle": sub_text}
	audio_mgr.play_victory_fanfare()
	ui_mgr.set_replay_available(not engine.move_history.is_empty())
	ui_mgr.show_game_over(title_text, sub_text, "")


func _on_undo_requested() -> void:
	var is_draw_over: bool = (not _game_active and String(_replay_saved_gameover.get("title", "")) == "DRAW")
	if _is_replaying or _is_animating or engine.move_history.is_empty():
		return
	if not _game_active and not is_draw_over:
		return
	_game_session_id += 1
	_anim_token += 1
	_anim_start_ms = 0
	_ai_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_invalidate_ai()
	_reset_time_scale()
	_is_ai_thinking = false
	_game_active = true
	_replay_saved_gameover.clear()
	_clear_pending_promotion(true)
	ui_mgr.hide_all_modals()
	battlefield.show_hover_square(-1)

	# In PvAI mode, undo 2 plies so it returns to the human player's turn
	if _vs_ai:
		if engine.turn == _player_color and engine.move_history.size() >= 2:
			engine.undo_last_move()
			engine.undo_last_move()
		else:
			engine.undo_last_move()
	else:
		engine.undo_last_move()

	_selected_sq = -1
	_selected_moves.clear()
	_pending_promotion_moves.clear()
	battlefield.clear_selection_highlights()
	ui_mgr.hide_promotion_modal()
	_last_hover_sq = -1
	_last_moved_sq = -1
	_spawn_all_pieces_from_engine()

	if not engine.move_history.is_empty():
		var last_mv: Dictionary = engine.move_history.back()["move"]
		_last_moved_sq = int(last_mv["to"])
		battlefield.show_last_move(int(last_mv["from"]), int(last_mv["to"]))
	else:
		battlefield.show_last_move(-1, -1)

	_update_check_visuals()
	_refresh_pov_target()
	ui_mgr.update_captured_and_history(engine)
	ui_mgr.set_replay_available(not engine.move_history.is_empty())
	ui_mgr.update_turn_display(engine.turn, false, engine.is_in_check(engine.turn))

	# Example: player is Black and undoes the AI's opening move -> AI is to move again.
	if _vs_ai and engine.turn != _player_color:
		_trigger_ai_turn()


func _piece_code(p_type: int, p_color: int) -> int:
	return p_type * p_color


func _spawn_all_pieces_from_engine() -> void:
	# Reconcile the existing pieces instead of destroying/recreating all 32 rigs.
	# Unchanged squares keep their node, displaced pieces are reused by type/color,
	# and only genuinely missing pieces (e.g. an undone capture) are instantiated.
	var reusable: Dictionary = {}
	var kept_nodes: Dictionary = {}
	var tracked: Dictionary = {}
	var world_facing_white: float = PI
	var world_facing_black: float = 0.0

	for sq_key in _piece_nodes.keys():
		var sq: int = int(sq_key)
		var node: ChessPiece = _piece_nodes[sq_key]
		if node == null or not is_instance_valid(node):
			continue
		tracked[node.get_instance_id()] = true
		if node.is_defeated():
			# A fallen/checkmated piece cannot be revived; let it be cleaned up below.
			node.cancel_action()
			continue
		var p: int = engine.board[sq] if sq >= 0 and sq < 64 else ChessEngine.EMPTY
		var matches: bool = (
			p != ChessEngine.EMPTY
			and node.piece_type == ChessEngine.piece_type(p)
			and node.piece_color == ChessEngine.piece_color(p)
		)
		node.cancel_action()
		if matches:
			kept_nodes[sq] = node
		else:
			var code: int = _piece_code(node.piece_type, node.piece_color)
			if not reusable.has(code):
				reusable[code] = []
			(reusable[code] as Array).append(node)
	_piece_nodes.clear()

	# Remove untracked leftovers (e.g. defeat-animation corpses still fading out).
	for c in pieces_root.get_children():
		var cid: int = c.get_instance_id()
		if tracked.has(cid):
			continue
		if c is ChessPiece:
			(c as ChessPiece).cancel_action()
		pieces_root.remove_child(c)
		c.queue_free()

	for sq in range(64):
		var p: int = engine.board[sq]
		if p == ChessEngine.EMPTY:
			continue
		var world_pos: Vector3 = battlefield.square_to_world(sq)
		if kept_nodes.has(sq):
			var kept: ChessPiece = kept_nodes[sq]
			kept.board_square = sq
			kept.position = world_pos
			kept.rotation.y = world_facing_white if kept.piece_color == ChessEngine.WHITE else world_facing_black
			kept.set_defensive_check_stance(false)
			_piece_nodes[sq] = kept
			continue

		var pt: int = ChessEngine.piece_type(p)
		var pc: int = ChessEngine.piece_color(p)
		var code: int = _piece_code(pt, pc)
		var node: ChessPiece = null
		if reusable.has(code) and not (reusable[code] as Array).is_empty():
			node = (reusable[code] as Array).pop_back() as ChessPiece
		if node == null or not is_instance_valid(node):
			node = ChessPiece.new()
			node.setup(pt, pc, sq)
			pieces_root.add_child(node)
			tracked[node.get_instance_id()] = true
		node.cancel_action()
		node.board_square = sq
		node.position = world_pos
		node.rotation.y = world_facing_white if pc == ChessEngine.WHITE else world_facing_black
		node.set_defensive_check_stance(false)
		node.visible = true
		_piece_nodes[sq] = node

	# Free any pooled nodes left over from the previous layout.
	for code_key in reusable.keys():
		var arr: Array = reusable[code_key]
		for leftover in arr:
			if leftover is ChessPiece and is_instance_valid(leftover):
				var ln: ChessPiece = leftover as ChessPiece
				pieces_root.remove_child(ln)
				ln.queue_free()


func _verify_and_sync_board_visuals() -> void:
	var needs_rebuild: bool = false
	for sq in range(64):
		var p: int = engine.board[sq]
		var pn: ChessPiece = _piece_nodes.get(sq, null)
		if p == ChessEngine.EMPTY:
			if pn != null:
				_piece_nodes.erase(sq)
				if is_instance_valid(pn):
					pn.queue_free()
		else:
			if pn == null or not is_instance_valid(pn) or pn.is_defeated():
				needs_rebuild = true
				break
			var want_type: int = ChessEngine.piece_type(p)
			var want_color: int = ChessEngine.piece_color(p)
			if pn.piece_type != want_type or pn.piece_color != want_color:
				pn.setup(want_type, want_color, sq)
			pn.board_square = sq
			pn.position = battlefield.square_to_world(sq)

	if not needs_rebuild and _piece_nodes.size() != _count_engine_pieces():
		needs_rebuild = true

	if needs_rebuild:
		_spawn_all_pieces_from_engine()


func _count_engine_pieces() -> int:
	var n: int = 0
	for sq in range(64):
		if engine.board[sq] != ChessEngine.EMPTY:
			n += 1
	return n


func _unhandled_input(event: InputEvent) -> void:
	if ui_mgr.is_any_modal_open():
		if event is InputEventKey and event.pressed and not event.echo and event.keycode == KEY_ESCAPE:
			ui_mgr.hide_promotion_modal()
			_on_promotion_cancelled()
		return

	if camera_rig.handle_input(event):
		return

	if not _game_active or _is_animating or _is_ai_thinking:
		return
	if _vs_ai and engine.turn != _player_color:
		return

	if event is InputEventMouseMotion:
		var mm: InputEventMouseMotion = event
		var hsq: int = _pick_square_from_screen(mm.position)
		if hsq != _last_hover_sq:
			_last_hover_sq = hsq
			battlefield.show_hover_square(hsq)
		return

	var click_pos: Vector2 = Vector2(-1, -1)
	if event is InputEventMouseButton:
		var mb: InputEventMouseButton = event
		if mb.button_index == MOUSE_BUTTON_LEFT and mb.pressed:
			click_pos = mb.position
	elif event is InputEventScreenTouch:
		var st: InputEventScreenTouch = event
		if st.pressed:
			click_pos = st.position

	if click_pos.x >= 0.0:
		var sq: int = _pick_square_from_screen(click_pos)
		if sq >= 0:
			_handle_square_clicked(sq)


func _pick_square_from_screen(screen_pos: Vector2) -> int:
	# Exact board-plane square plus sorted 3D capped-cylinder piece hits.
	# Tile clicks always take priority over tall pieces standing in front of them,
	# while clicking directly on the upper body of a valid piece still selects/captures it.
	var hit: Vector3 = camera_rig.screen_to_board_plane(screen_pos)
	var board_sq: int = battlefield.world_to_square(hit)

	var origin: Vector3 = camera_rig.camera.project_ray_origin(screen_pos)
	var dir: Vector3 = camera_rig.camera.project_ray_normal(screen_pos)
	var hit_pieces: Array[Dictionary] = []

	for sq: int in _piece_nodes:
		var pn: ChessPiece = _piece_nodes[sq]
		if pn == null or not is_instance_valid(pn):
			continue
		var t_hit: float = _ray_hit_capped_cylinder(origin, dir, pn.global_position, pn.get_hit_radius(), pn.get_hit_height())
		if t_hit > 0.0:
			hit_pieces.append({"sq": sq, "t": t_hit})

	hit_pieces.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return float(a["t"]) < float(b["t"]))

	if _selected_sq >= 0:
		# 1. If the exact board tile clicked is a legal destination (move or capture), honor it!
		if board_sq >= 0 and _is_selected_destination(board_sq):
			# Unless the player clicked directly on a DIFFERENT legal capture target piece in front
			if engine.board[board_sq] == ChessEngine.EMPTY:
				for hp: Dictionary in hit_pieces:
					var hsq: int = int(hp["sq"])
					if _is_selected_destination(hsq) and engine.board[hsq] != ChessEngine.EMPTY:
						return hsq
			return board_sq

		# 2. If the player clicked the upper torso/head of a legal capture target piece
		for hp: Dictionary in hit_pieces:
			var hsq: int = int(hp["sq"])
			if _is_selected_destination(hsq):
				return hsq

		# 3. Switching selection to another friendly piece: exact board tile first
		if board_sq >= 0:
			var bp: int = engine.board[board_sq]
			if bp != ChessEngine.EMPTY and ChessEngine.piece_color(bp) == engine.turn:
				return board_sq

		for hp: Dictionary in hit_pieces:
			var hsq: int = int(hp["sq"])
			var bp: int = engine.board[hsq]
			if bp != ChessEngine.EMPTY and ChessEngine.piece_color(bp) == engine.turn:
				return hsq

		return board_sq

	# No piece selected yet: prefer exact board tile if it holds a friendly piece
	if board_sq >= 0:
		var bp: int = engine.board[board_sq]
		if bp != ChessEngine.EMPTY and ChessEngine.piece_color(bp) == engine.turn:
			return board_sq

	for hp: Dictionary in hit_pieces:
		var hsq: int = int(hp["sq"])
		var bp: int = engine.board[hsq]
		if bp != ChessEngine.EMPTY and ChessEngine.piece_color(bp) == engine.turn:
			return hsq

	return board_sq


func _is_selected_destination(sq: int) -> bool:
	for mv: Dictionary in _selected_moves:
		if int(mv["to"]) == sq:
			return true
	return false


func _ray_hit_capped_cylinder(origin: Vector3, dir: Vector3, base_pos: Vector3, radius: float, height: float) -> float:
	var best_t: float = 1e9
	var r2: float = radius * radius

	# Side wall intersection
	var ox: float = origin.x - base_pos.x
	var oz: float = origin.z - base_pos.z
	var a: float = dir.x * dir.x + dir.z * dir.z
	if a > 0.00001:
		var b: float = 2.0 * (ox * dir.x + oz * dir.z)
		var c: float = ox * ox + oz * oz - r2
		var disc: float = b * b - 4.0 * a * c
		if disc >= 0.0:
			var sqrt_d: float = sqrt(disc)
			var t0: float = (-b - sqrt_d) / (2.0 * a)
			var t1: float = (-b + sqrt_d) / (2.0 * a)
			for t: float in [t0, t1]:
				if t > 0.0 and t < best_t:
					var y_hit: float = origin.y + dir.y * t
					if y_hit >= base_pos.y and y_hit <= base_pos.y + height:
						best_t = t

	# Top circular cap intersection (essential for high-angle / top-down clicks)
	if absf(dir.y) > 0.0001:
		var t_top: float = (base_pos.y + height - origin.y) / dir.y
		if t_top > 0.0 and t_top < best_t:
			var hx: float = origin.x + dir.x * t_top - base_pos.x
			var hz: float = origin.z + dir.z * t_top - base_pos.z
			if hx * hx + hz * hz <= r2:
				best_t = t_top

	return best_t if best_t < 1e8 else -1.0


func _handle_square_clicked(sq: int) -> void:
	if not _game_active or _is_animating or _is_ai_thinking or _is_replaying:
		return
	if _vs_ai and engine.turn != _player_color:
		return
	# Check if clicked square is a legal destination for currently selected piece
	if _selected_sq >= 0:
		var matching: Array[Dictionary] = []
		for mv: Dictionary in _selected_moves:
			if int(mv["to"]) == sq:
				matching.append(mv)
		if not matching.is_empty():
			if matching.size() > 1:
				# Pawn promotion choice
				_pending_promotion_moves = matching
				ui_mgr.show_promotion_modal()
			else:
				_execute_move_sequence(matching[0])
			return

	# Otherwise try selecting a friendly piece on sq
	var p: int = engine.board[sq]
	if p != ChessEngine.EMPTY and ChessEngine.piece_color(p) == engine.turn:
		_selected_sq = sq
		_selected_moves = engine.get_legal_moves_from(sq)
		battlefield.show_selection_and_moves(sq, _selected_moves)
		_refresh_pov_target()
		audio_mgr.play_sfx("click", 0.06)
	else:
		_selected_sq = -1
		_selected_moves.clear()
		battlefield.clear_selection_highlights()


func _on_promotion_cancelled() -> void:
	_pending_promotion_moves.clear()
	ui_mgr.hide_promotion_modal()


func _on_promotion_chosen(piece_type: int) -> void:
	ui_mgr.hide_promotion_modal()
	var had_pending: bool = not _pending_promotion_moves.is_empty()
	if not had_pending:
		return
	if not _game_active or _is_animating or _is_ai_thinking or _is_replaying:
		_clear_pending_promotion(false)
		return
	if _vs_ai and engine.turn != _player_color:
		_clear_pending_promotion(false)
		return

	var chosen: Dictionary = {}
	for mv: Dictionary in _pending_promotion_moves:
		if int(mv["promotion"]) == piece_type:
			chosen = mv
			break
	_pending_promotion_moves.clear()
	if chosen.is_empty():
		_selected_sq = -1
		_selected_moves.clear()
		battlefield.clear_selection_highlights()
		return

	# Re-validate against the live position so a stale promotion choice can never fire.
	var still_legal: bool = false
	for lm: Dictionary in engine.generate_legal_moves(engine.turn):
		if (
			int(lm["from"]) == int(chosen["from"])
			and int(lm["to"]) == int(chosen["to"])
			and int(lm["promotion"]) == piece_type
		):
			chosen = lm
			still_legal = true
			break
	if not still_legal:
		_selected_sq = -1
		_selected_moves.clear()
		battlefield.clear_selection_highlights()
		return
	_execute_move_sequence(chosen)


func _force_complete_turn_transition() -> void:
	_anim_token += 1
	_anim_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_reset_time_scale()
	camera_rig.return_to_tactical()

	# Clean up any active piece tweens, reset action flags, and remove lingering defeated pieces
	for child in pieces_root.get_children():
		if child is ChessPiece:
			var cp: ChessPiece = child as ChessPiece
			cp.cancel_action()

	_selected_sq = -1
	_selected_moves.clear()
	_pending_promotion_moves.clear()
	battlefield.clear_selection_highlights()
	battlefield.show_hover_square(-1)
	ui_mgr.hide_promotion_modal()
	_verify_and_sync_board_visuals()
	_refresh_pov_target()
	var status: ChessEngine.GameStatus = engine.get_game_status()
	_update_check_visuals()
	_is_animating = false

	if status == ChessEngine.GameStatus.CHECKMATE:
		_invalidate_ai()
		_is_ai_thinking = false
		_ai_start_ms = 0
		_game_active = false
		var winner_color: int = -engine.turn
		var winner_name: String = "Ivory Kingdom" if winner_color == ChessEngine.WHITE else "Obsidian Kingdom"
		var title_text: String = "VICTORY" if (not _vs_ai or winner_color == _player_color) else "DEFEAT"
		var sub_text: String = "Checkmate — %s wins" % winner_name
		_replay_saved_gameover = {"title": title_text, "subtitle": sub_text}
		ui_mgr.set_replay_available(not engine.move_history.is_empty())
		ui_mgr.show_game_over(title_text, sub_text, "")
		return

	if status in [
		ChessEngine.GameStatus.STALEMATE,
		ChessEngine.GameStatus.DRAW_50_MOVE,
		ChessEngine.GameStatus.DRAW_INSUFFICIENT,
		ChessEngine.GameStatus.DRAW_REPETITION
	]:
		_invalidate_ai()
		_is_ai_thinking = false
		_ai_start_ms = 0
		_game_active = false
		var draw_reason: String = _get_draw_reason(status)
		_replay_saved_gameover = {"title": "DRAW", "subtitle": draw_reason}
		ui_mgr.set_replay_available(not engine.move_history.is_empty())
		ui_mgr.show_game_over("DRAW", draw_reason, "")
		return

	if not _vs_ai and _auto_flip_local:
		camera_rig.flip_side_view(engine.turn)

	ui_mgr.update_turn_display(engine.turn, false, status == ChessEngine.GameStatus.CHECK)
	if _vs_ai and engine.turn != _player_color and _game_active:
		_trigger_ai_turn()


func _force_ai_fallback_move() -> void:
	_invalidate_ai()
	_is_ai_thinking = false
	_ai_start_ms = 0
	if _is_replaying or not _game_active or _is_animating:
		return
	if _vs_ai and engine.turn == _player_color:
		ui_mgr.update_turn_display(engine.turn, false, engine.is_in_check(engine.turn))
		return
	var legal: Array[Dictionary] = engine.generate_legal_moves(engine.turn)
	if legal.is_empty():
		_force_complete_turn_transition()
		return
	_execute_move_sequence(legal[0], true)


func _get_draw_reason(status: ChessEngine.GameStatus) -> String:
	match status:
		ChessEngine.GameStatus.DRAW_50_MOVE:
			return "50-move rule"
		ChessEngine.GameStatus.DRAW_INSUFFICIENT:
			return "Insufficient material"
		ChessEngine.GameStatus.DRAW_REPETITION:
			return "Threefold repetition"
		_:
			return "Stalemate"


func _execute_move_sequence(mv: Dictionary, from_ai: bool = false) -> void:
	if not _game_active or _is_animating or _is_replaying:
		return
	if _vs_ai:
		if from_ai and engine.turn == _player_color:
			return
		if not from_ai and engine.turn != _player_color:
			return
	var session_id: int = _game_session_id
	# Validate & apply move to chess engine first so rules/status are authoritative
	var applied: Dictionary = engine.apply_move(mv)
	if applied.is_empty():
		return
	mv = applied["move"]

	_anim_token += 1
	var anim_tok: int = _anim_token
	_is_animating = true
	_anim_start_ms = Time.get_ticks_msec()
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_pending_promotion_moves.clear()
	ui_mgr.hide_promotion_modal()
	_selected_sq = -1
	_selected_moves.clear()
	battlefield.clear_selection_highlights()
	battlefield.show_hover_square(-1)

	var from_sq: int = int(mv["from"])
	var to_sq: int = int(mv["to"])
	var p_type: int = ChessEngine.piece_type(int(mv["piece"]))
	var is_capture: bool = int(mv["captured"]) != ChessEngine.EMPTY
	var is_ep: bool = bool(mv["is_en_passant"])
	var is_castle: bool = bool(mv["is_castle"])
	var promo_type: int = int(mv["promotion"])
	var entered_cinematic: bool = false

	var cap_sq: int = to_sq
	if is_ep:
		cap_sq = (from_sq >> 3) * 8 + (to_sq & 7)

	var attacker_node: ChessPiece = _piece_nodes.get(from_sq, null)
	var victim_node: ChessPiece = _piece_nodes.get(cap_sq, null) if is_capture else null
	var target_world: Vector3 = battlefield.square_to_world(to_sq)
	var impact_world: Vector3 = battlefield.square_to_world(cap_sq)

	battlefield.show_last_move(from_sq, to_sq)
	ui_mgr.update_captured_and_history(engine)
	ui_mgr.set_replay_available(not engine.move_history.is_empty())

	# Update piece dictionary mapping & POV target
	_piece_nodes.erase(from_sq)
	if is_capture and victim_node != null:
		_piece_nodes.erase(cap_sq)
	if attacker_node != null:
		attacker_node.board_square = to_sq
		_piece_nodes[to_sq] = attacker_node
		_last_moved_sq = to_sq
		camera_rig.set_pov_target(attacker_node)

	# --- Play 3D Movement / Capture Animation ---
	if is_capture and victim_node != null and attacker_node != null:
		var is_heavy_attacker: bool = p_type in [ChessEngine.KNIGHT, ChessEngine.BISHOP, ChessEngine.ROOK, ChessEngine.KING]
		var impact_dir: Vector3 = (impact_world - attacker_node.global_position)
		impact_dir.y = 0.0
		impact_dir = impact_dir.normalized() if impact_dir.length_squared() > 0.001 else Vector3(0, 0, -1)

		if _cinematic_mode:
			entered_cinematic = true
			var occupied_pos: Array[Vector3] = []
			for occ_sq: int in _piece_nodes:
				if occ_sq == to_sq or occ_sq == cap_sq or occ_sq == from_sq:
					continue
				var occ_n: ChessPiece = _piece_nodes[occ_sq]
				if occ_n != null and is_instance_valid(occ_n):
					occupied_pos.append(occ_n.global_position)
			camera_rig.focus_capture_duel(
				attacker_node.global_position,
				impact_world,
				occupied_pos,
				attacker_node.get_hit_height(),
				victim_node.get_hit_height()
			)
			audio_mgr.play_capture_charge_sfx(p_type, attacker_node.piece_color)

		var clash_cb := func() -> void:
			audio_mgr.play_parry_clash_sfx()
			var spark_h: float = 1.38 if p_type == ChessEngine.KNIGHT else 1.18
			var spark_pos: Vector3 = impact_world - impact_dir * 0.42 + Vector3(0, spark_h, 0)
			battlefield.spawn_steel_sparks(spark_pos, impact_dir)
			if _cinematic_mode:
				camera_rig.add_shake(0.15, 0.16, impact_dir, 36.0)
				_trigger_hitstop(0.035, 0.35, 0.0, 1.0)

		var impact_cb := func() -> void:
			audio_mgr.play_piece_capture_sfx(p_type)
			battlefield.spawn_impact_burst(impact_world, false, is_heavy_attacker)
			var blood_h: float = 1.24 if p_type == ChessEngine.KNIGHT else 1.08
			battlefield.spawn_blood_splatter(impact_world + Vector3(0, blood_h, 0), impact_dir, is_heavy_attacker)
			if p_type != ChessEngine.KNIGHT:
				battlefield.spawn_dust_puff(impact_world, is_heavy_attacker)
			if _cinematic_mode:
				match p_type:
					ChessEngine.BISHOP:
						camera_rig.add_shake(0.40, 0.46, impact_dir + Vector3(0, -0.45, 0), 16.0)
					ChessEngine.ROOK:
						camera_rig.add_shake(0.36, 0.42, impact_dir, 20.0)
					ChessEngine.KNIGHT:
						camera_rig.add_shake(0.34, 0.34, impact_dir + Vector3(0, -0.25, 0), 26.0)
					_:
						camera_rig.add_shake(0.30, 0.34, impact_dir, 28.0)
				_trigger_hitstop(0.055, 0.28, 0.10, 0.55)

		var land_cb := func() -> void:
			battlefield.spawn_dust_puff(target_world, true)
			if _cinematic_mode:
				camera_rig.add_shake(0.18, 0.20, Vector3(0, -1, 0), 24.0)

		if _cinematic_mode:
			await attacker_node.animate_attack_strike(target_world, victim_node, clash_cb, impact_cb, land_cb)
		else:
			impact_cb.call()
			victim_node.animate_defeat(impact_dir, is_heavy_attacker)
			await attacker_node.animate_move_to(target_world, true)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return
	elif attacker_node != null:
		audio_mgr.play_piece_move_sfx(p_type)
		var land_cb := func() -> void:
			battlefield.spawn_dust_puff(target_world, p_type == ChessEngine.BISHOP or p_type == ChessEngine.ROOK)
			match p_type:
				ChessEngine.KNIGHT:
					camera_rig.add_shake(0.11, 0.16, Vector3(0, -1, 0), 22.0)
				ChessEngine.BISHOP:
					camera_rig.add_shake(0.14, 0.22, Vector3(0, -1, 0), 15.0)
				ChessEngine.ROOK:
					camera_rig.add_shake(0.11, 0.18, Vector3(0, -0.7, 0), 19.0)
		await attacker_node.animate_move_to(target_world, not _cinematic_mode, land_cb)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return

	# Handle Castling rook slide
	if is_castle:
		var rook_from: int = -1
		var rook_to: int = -1
		match to_sq:
			6:
				rook_from = 7
				rook_to = 5
			2:
				rook_from = 0
				rook_to = 3
			62:
				rook_from = 63
				rook_to = 61
			58:
				rook_from = 56
				rook_to = 59
		var rook_node: ChessPiece = _piece_nodes.get(rook_from, null)
		if rook_node != null:
			_piece_nodes.erase(rook_from)
			rook_node.board_square = rook_to
			_piece_nodes[rook_to] = rook_node
			audio_mgr.play_sfx("chariot", 0.05)
			await rook_node.animate_move_to(battlefield.square_to_world(rook_to), not _cinematic_mode)
			if session_id != _game_session_id or anim_tok != _anim_token:
				return

	# Handle Pawn Promotion transformation
	if promo_type != 0 and attacker_node != null and is_instance_valid(attacker_node):
		audio_mgr.play_sfx("promote", 0.03)
		battlefield.spawn_impact_burst(target_world, true, true)
		if _cinematic_mode:
			camera_rig.add_shake(0.18, 0.25, Vector3(0, -0.6, 0), 22.0)
		attacker_node.setup(promo_type, attacker_node.piece_color, to_sq)
		attacker_node.position = target_world

	# Guarantee 100% visual-to-engine board synchronization after every move
	_verify_and_sync_board_visuals()

	# Check post-move game status (Check, Checkmate, Stalemate, Draws)
	var status: ChessEngine.GameStatus = engine.get_game_status()
	_update_check_visuals()

	if status == ChessEngine.GameStatus.CHECKMATE:
		_anim_timeout_ms = CHECKMATE_ANIM_TIMEOUT_MS
		_anim_start_ms = Time.get_ticks_msec()
		await _play_checkmate_sequence(attacker_node, anim_tok)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return
		_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
		_anim_start_ms = 0
		_is_animating = false
		return

	if status == ChessEngine.GameStatus.CHECK:
		await _play_check_sequence(attacker_node, anim_tok)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return

	if entered_cinematic:
		_reset_time_scale()
		camera_rig.return_to_tactical()

	# Check Draw conditions
	if status in [
		ChessEngine.GameStatus.STALEMATE,
		ChessEngine.GameStatus.DRAW_50_MOVE,
		ChessEngine.GameStatus.DRAW_INSUFFICIENT,
		ChessEngine.GameStatus.DRAW_REPETITION
	]:
		_game_active = false
		_anim_start_ms = 0
		_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
		_is_animating = false
		var draw_reason: String = _get_draw_reason(status)
		_replay_saved_gameover = {"title": "DRAW", "subtitle": draw_reason}
		ui_mgr.set_replay_available(not engine.move_history.is_empty())
		ui_mgr.show_game_over("DRAW", draw_reason, "")
		return

	# Auto-flip camera for 2P local if enabled
	if not _vs_ai and _auto_flip_local:
		camera_rig.flip_side_view(engine.turn)

	_reset_time_scale()
	_anim_start_ms = 0
	_is_animating = false
	ui_mgr.update_turn_display(engine.turn, false, status == ChessEngine.GameStatus.CHECK)

	if _vs_ai and engine.turn != _player_color and _game_active:
		_trigger_ai_turn()


var _time_scale_token: int = 0


func _reset_time_scale() -> void:
	_time_scale_token += 1
	Engine.time_scale = 1.0


func _trigger_hitstop(_freeze_sec: float, _freeze_scale: float, _follow_slowmo_sec: float = 0.0, _follow_scale: float = 0.55) -> void:
	# Intentionally leave Engine.time_scale at 1.0 on WebGL2 to avoid timing skew across tweens/timers.
	_reset_time_scale()


func _update_check_visuals() -> void:
	# Clear defensive stances on both kings first
	for sq: int in _piece_nodes:
		var pn: ChessPiece = _piece_nodes[sq]
		if pn != null and is_instance_valid(pn) and pn.piece_type == ChessEngine.KING:
			pn.set_defensive_check_stance(false)

	if engine.is_in_check(engine.turn):
		var ksq: int = engine.find_king(engine.turn)
		battlefield.show_check_square(ksq)
		var king_node: ChessPiece = _piece_nodes.get(ksq, null)
		if king_node != null:
			king_node.set_defensive_check_stance(true)
	else:
		battlefield.show_check_square(-1)


func _play_check_sequence(attacker_node: ChessPiece, anim_tok: int) -> void:
	var session_id: int = _game_session_id
	var ksq: int = engine.find_king(engine.turn)
	var king_world: Vector3 = battlefield.square_to_world(ksq)

	audio_mgr.play_sfx_scaled("check", 0.78, 0.02)
	audio_mgr.play_sfx_scaled("war_drum_hit", 0.28, 0.04)
	ui_mgr.show_check_banner()

	if _cinematic_mode and attacker_node != null and is_instance_valid(attacker_node):
		var mid: Vector3 = attacker_node.global_position.lerp(king_world, 0.5)
		camera_rig.focus_cinematic(mid, -0.40, -25.0, 10.6, 0.16)
		camera_rig.add_shake(0.18, 0.28, Vector3(0, -0.8, 0), 20.0)
		await attacker_node.animate_give_check(king_world)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return
		camera_rig.return_to_tactical()


func _play_checkmate_sequence(attacker_node: ChessPiece, anim_tok: int) -> void:
	var session_id: int = _game_session_id
	_game_active = false
	var loser_color: int = engine.turn
	var winner_color: int = -loser_color
	var ksq: int = engine.find_king(loser_color)
	var king_world: Vector3 = battlefield.square_to_world(ksq)
	var defeated_king: ChessPiece = _piece_nodes.get(ksq, null)

	audio_mgr.play_sfx_scaled("checkmate", 0.78, 0.02)
	audio_mgr.play_sfx_scaled("war_drum_charge", 0.48, 0.03)
	ui_mgr.show_state_banner("CHECKMATE", Color(0.64, 0.08, 0.08, 0.96))

	# Determine board Chebyshev distance between checkmating attacker and defeated King
	var sq_dist: int = 1
	if attacker_node != null and is_instance_valid(attacker_node):
		var af: int = attacker_node.board_square & 7
		var ar: int = attacker_node.board_square >> 3
		var kf: int = ksq & 7
		var kr: int = ksq >> 3
		sq_dist = maxi(absi(af - kf), absi(ar - kr))

	var is_long_range: bool = (attacker_node != null and is_instance_valid(attacker_node) and sq_dist > 1)
	if is_long_range:
		var launch_pos: Vector3 = attacker_node.get_spear_launch_world_pos()
		var king_chest: Vector3 = king_world + Vector3(0, 1.28, 0)
		var spear_dir: Vector3 = (king_chest - launch_pos).normalized()

		# 1. Frame the attacking warrior winding up the spear throw
		if _cinematic_mode:
			camera_rig.focus_cinematic(attacker_node.global_position, -0.35, -22.0, 8.2, 0.14)
		await attacker_node.animate_spear_throw_windup(king_world)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return

		# 2. Launch spear across the battlefield directly at the defeated King!
		audio_mgr.play_sfx("spear_throw", 0.03)
		attacker_node.animate_spear_throw_release()

		var spear_hit_done := {"hit": false}
		var on_spear_hit := func() -> void:
			spear_hit_done["hit"] = true
			audio_mgr.play_sfx("spear_impact", 0.02)
			audio_mgr.play_checkmate_impact_sfx()
			battlefield.spawn_steel_sparks(king_chest, spear_dir)
			battlefield.spawn_blood_splatter(king_chest, spear_dir, true)
			battlefield.spawn_impact_burst(king_world, false, true)
			battlefield.spawn_dust_puff(king_world, true)
			if _cinematic_mode:
				camera_rig.add_shake(0.42, 0.56, spear_dir, 18.0)
				_trigger_hitstop(0.055, 0.28, 0.12, 0.50)

		if _cinematic_mode:
			camera_rig.focus_cinematic(king_world, 0.45, -21.0, 7.6, 0.22)

		var spear_node: Node3D = battlefield.launch_checkmate_spear(
			launch_pos,
			king_chest,
			winner_color == ChessEngine.WHITE,
			on_spear_hit
		)

		# Wait until the spear strikes the King (bounded by real wall-clock time)
		var wait_start_ms: int = Time.get_ticks_msec()
		while not bool(spear_hit_done["hit"]) and Time.get_ticks_msec() - wait_start_ms < 1400:
			await get_tree().process_frame
			if session_id != _game_session_id or anim_tok != _anim_token:
				return

		# 3. King collapses dramatically with crown and broadsword tumbling to the granite floor
		if defeated_king != null and is_instance_valid(defeated_king):
			await defeated_king.animate_checkmate_king_fall(spear_dir)
		if is_instance_valid(spear_node):
			var stw: Tween = create_tween()
			stw.tween_property(spear_node, "position:y", 0.35, 0.45).set_trans(Tween.TRANS_QUAD)
	else:
		if _cinematic_mode:
			camera_rig.focus_cinematic(king_world, 0.48, -21.0, 7.8, 0.24)
			await get_tree().create_timer(0.36, true, false, true).timeout
			if session_id != _game_session_id or anim_tok != _anim_token:
				return

		if attacker_node != null and is_instance_valid(attacker_node):
			attacker_node.face_world_point(king_world)
			await attacker_node.animate_give_check(king_world)
			if session_id != _game_session_id or anim_tok != _anim_token:
				return

		var strike_dir: Vector3 = (king_world - attacker_node.global_position).normalized() if (attacker_node != null and is_instance_valid(attacker_node)) else Vector3(0, 0, 1)
		audio_mgr.play_checkmate_impact_sfx()
		battlefield.spawn_steel_sparks(king_world + Vector3(0, 1.25, 0), strike_dir)
		battlefield.spawn_impact_burst(king_world, true, true)
		battlefield.spawn_blood_splatter(king_world + Vector3(0, 1.25, 0), strike_dir, true)
		battlefield.spawn_dust_puff(king_world, true)
		if _cinematic_mode:
			camera_rig.add_shake(0.42, 0.54, strike_dir, 18.0)
			_trigger_hitstop(0.055, 0.28, 0.12, 0.50)
		if defeated_king != null and is_instance_valid(defeated_king):
			await defeated_king.animate_checkmate_king_fall(strike_dir)

	if session_id != _game_session_id or anim_tok != _anim_token:
		return

	_reset_time_scale()

	# Winning army celebrates!
	for sq: int in _piece_nodes:
		var pn: ChessPiece = _piece_nodes[sq]
		if pn != null and is_instance_valid(pn) and pn.piece_color == winner_color:
			pn.animate_victory_celebrate()

	audio_mgr.play_victory_fanfare()

	if _cinematic_mode:
		camera_rig.focus_cinematic(Vector3.ZERO, 0.9, -32.0, 22.0, 0.28)
		await get_tree().create_timer(1.25, true, false, true).timeout
		if session_id != _game_session_id or anim_tok != _anim_token:
			return

	var winner_name: String = "Ivory Kingdom" if winner_color == ChessEngine.WHITE else "Obsidian Kingdom"
	var title_text: String = "VICTORY"
	if _vs_ai and winner_color != _player_color:
		title_text = "DEFEAT"
	var sub_text: String = "Checkmate — %s wins" % winner_name
	_replay_saved_gameover = {"title": title_text, "subtitle": sub_text}

	if not _is_replaying:
		ui_mgr.show_game_over(title_text, sub_text, "")


func _trigger_ai_turn() -> void:
	if _is_replaying or _is_ai_thinking or not _game_active:
		return
	if not _vs_ai or engine.turn == _player_color:
		return
	var session_id: int = _game_session_id
	_ai_token += 1
	var ai_tok: int = _ai_token
	_is_ai_thinking = true
	_ai_start_ms = Time.get_ticks_msec()
	ui_mgr.update_turn_display(engine.turn, true, engine.is_in_check(engine.turn))

	await get_tree().create_timer(0.18, true, false, true).timeout
	if (
		session_id != _game_session_id
		or ai_tok != _ai_token
		or not _game_active
		or not _is_ai_thinking
	):
		return

	var best_mv: Dictionary = await ai.choose_move_async(engine, _ai_difficulty, get_tree())
	if session_id != _game_session_id or ai_tok != _ai_token or not _game_active:
		return

	_is_ai_thinking = false
	_ai_start_ms = 0

	if _vs_ai and engine.turn == _player_color:
		ui_mgr.update_turn_display(engine.turn, false, engine.is_in_check(engine.turn))
		return

	if best_mv.is_empty():
		var legal: Array[Dictionary] = engine.generate_legal_moves(engine.turn)
		if legal.is_empty():
			_force_complete_turn_transition()
			return
		best_mv = legal[0]

	_execute_move_sequence(best_mv, true)


# ============================================================
# FULL-GAME CINEMATIC REPLAY MODE
# ============================================================
func _on_start_replay() -> void:
	if engine.move_history.is_empty():
		return
	# Snapshot the match move history cleanly before resetting board to move 0
	var snapshot: Array[Dictionary] = []
	for entry: Dictionary in engine.move_history:
		var mv: Dictionary = entry.get("move", {})
		if not mv.is_empty():
			snapshot.append(mv.duplicate(true))
	if snapshot.is_empty():
		return

	_replay_moves = snapshot
	_replay_start_fen = engine.get_initial_fen()
	_replay_saved_cinematic = _cinematic_mode
	_replay_saved_cam_mode = camera_rig.camera_mode
	_replay_saved_game_active = _game_active
	if _game_active:
		_replay_saved_gameover = {}
	_begin_replay_playback()


func _begin_replay_playback() -> void:
	_game_session_id += 1
	_anim_token += 1
	var session_id: int = _game_session_id
	_anim_start_ms = 0
	_ai_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_invalidate_ai()
	_reset_time_scale()

	_is_replaying = true
	_replay_paused = false
	_replay_index = 0
	_is_animating = false
	_is_ai_thinking = false
	_game_active = false
	_cinematic_mode = true

	_selected_sq = -1
	_last_hover_sq = -1
	_last_moved_sq = -1
	_selected_moves.clear()
	_pending_promotion_moves.clear()
	ui_mgr.hide_promotion_modal()

	engine.reset()
	if _replay_start_fen != "" and not engine.load_fen(_replay_start_fen):
		engine.reset()
	battlefield.clear_selection_highlights()
	battlefield.clear_battle_effects()
	battlefield.show_hover_square(-1)
	battlefield.show_last_move(-1, -1)
	battlefield.show_check_square(-1)
	_spawn_all_pieces_from_engine()
	_refresh_pov_target()

	# Switch into dramatic Cinematic camera perspective for whole-game combat replay
	camera_rig.set_camera_mode(CameraRig.CameraMode.CINEMATIC, true)
	audio_mgr.play_battle_music()
	ui_mgr.set_replay_mode_ui(true)
	ui_mgr.update_captured_and_history(engine)
	ui_mgr.update_turn_display(engine.turn, false, false)
	ui_mgr.update_replay_status(0, _replay_moves.size(), false, false)

	_run_replay_loop(session_id)


func _on_toggle_replay_pause() -> void:
	if not _is_replaying:
		return
	_replay_paused = not _replay_paused
	ui_mgr.update_replay_status(_replay_index, _replay_moves.size(), _replay_paused, false)


func _on_restart_replay() -> void:
	if _replay_moves.is_empty():
		return
	_begin_replay_playback()


func _on_exit_replay() -> void:
	if not _is_replaying:
		return
	_game_session_id += 1
	_anim_token += 1
	_anim_start_ms = 0
	_ai_start_ms = 0
	_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
	_invalidate_ai()
	_reset_time_scale()
	_is_replaying = false
	_replay_paused = false
	_is_animating = false
	_is_ai_thinking = false
	_cinematic_mode = _replay_saved_cinematic
	_selected_sq = -1
	_selected_moves.clear()
	_pending_promotion_moves.clear()

	# Restore the exact board state from the recorded start position + moves
	engine.reset()
	if _replay_start_fen != "" and not engine.load_fen(_replay_start_fen):
		engine.reset()
	for mv: Dictionary in _replay_moves:
		engine.apply_move(mv)

	battlefield.clear_selection_highlights()
	battlefield.clear_battle_effects()
	battlefield.show_hover_square(-1)
	_spawn_all_pieces_from_engine()

	_last_moved_sq = -1
	if not engine.move_history.is_empty():
		var last_mv: Dictionary = engine.move_history.back()["move"]
		battlefield.show_last_move(int(last_mv["from"]), int(last_mv["to"]))
		_last_moved_sq = int(last_mv["to"])
	else:
		battlefield.show_last_move(-1, -1)

	_update_check_visuals()
	_refresh_pov_target()
	camera_rig.set_camera_mode(_replay_saved_cam_mode, true)
	ui_mgr.set_replay_mode_ui(false)
	ui_mgr.update_captured_and_history(engine)
	ui_mgr.set_replay_available(not engine.move_history.is_empty())
	ui_mgr.update_turn_display(engine.turn, false, engine.is_in_check(engine.turn))

	_game_active = _replay_saved_game_active
	if not _game_active:
		if _replay_saved_gameover.is_empty():
			var status: ChessEngine.GameStatus = engine.get_game_status()
			if status == ChessEngine.GameStatus.CHECKMATE:
				var winner_color: int = -engine.turn
				var winner_name: String = "Ivory Kingdom" if winner_color == ChessEngine.WHITE else "Obsidian Kingdom"
				var title_text: String = "VICTORY" if (not _vs_ai or winner_color == _player_color) else "DEFEAT"
				_replay_saved_gameover = {"title": title_text, "subtitle": "Checkmate — %s wins" % winner_name}
			elif status in [
				ChessEngine.GameStatus.STALEMATE,
				ChessEngine.GameStatus.DRAW_50_MOVE,
				ChessEngine.GameStatus.DRAW_INSUFFICIENT,
				ChessEngine.GameStatus.DRAW_REPETITION
			]:
				_replay_saved_gameover = {"title": "DRAW", "subtitle": _get_draw_reason(status)}
		if not _replay_saved_gameover.is_empty():
			ui_mgr.show_game_over(
				str(_replay_saved_gameover.get("title", "GAME OVER")),
				str(_replay_saved_gameover.get("subtitle", "")),
				""
			)
	elif _vs_ai and engine.turn != _player_color:
		_trigger_ai_turn()


func _replay_wait(sec: float, session_id: int) -> bool:
	var elapsed: float = 0.0
	var last_ms: int = Time.get_ticks_msec()
	while elapsed < sec:
		if not is_inside_tree() or session_id != _game_session_id or not _is_replaying:
			return false
		await get_tree().process_frame
		var now_ms: int = Time.get_ticks_msec()
		if not _replay_paused:
			elapsed += float(now_ms - last_ms) / 1000.0
		last_ms = now_ms
	while _replay_paused:
		if not is_inside_tree() or session_id != _game_session_id or not _is_replaying:
			return false
		await get_tree().process_frame
	return is_inside_tree() and session_id == _game_session_id and _is_replaying


func _run_replay_loop(session_id: int) -> void:
	if not await _replay_wait(0.45, session_id):
		return

	var total: int = _replay_moves.size()
	for i in range(total):
		if session_id != _game_session_id or not _is_replaying:
			return
		while _replay_paused:
			if not is_inside_tree() or session_id != _game_session_id or not _is_replaying:
				return
			await get_tree().process_frame

		_replay_index = i + 1
		ui_mgr.update_replay_status(_replay_index, total, _replay_paused, false)
		var mv: Dictionary = _replay_moves[i]
		var was_capture: bool = int(mv.get("captured", ChessEngine.EMPTY)) != ChessEngine.EMPTY
		await _execute_replay_move(mv, session_id)
		if session_id != _game_session_id or not _is_replaying:
			return

		var pause_dur: float = 0.48 if was_capture else 0.30
		if i < total - 1:
			if not await _replay_wait(pause_dur, session_id):
				return

	if session_id == _game_session_id and _is_replaying:
		ui_mgr.update_replay_status(total, total, false, true)


func _execute_replay_move(mv: Dictionary, session_id: int) -> void:
	var applied: Dictionary = engine.apply_move(mv)
	if applied.is_empty():
		return
	mv = applied["move"]

	_anim_token += 1
	var anim_tok: int = _anim_token
	_is_animating = true

	var from_sq: int = int(mv["from"])
	var to_sq: int = int(mv["to"])
	var p_type: int = ChessEngine.piece_type(int(mv["piece"]))
	var is_capture: bool = int(mv["captured"]) != ChessEngine.EMPTY
	var is_ep: bool = bool(mv["is_en_passant"])
	var is_castle: bool = bool(mv["is_castle"])
	var promo_type: int = int(mv["promotion"])
	var entered_cinematic: bool = false

	var cap_sq: int = to_sq
	if is_ep:
		cap_sq = (from_sq >> 3) * 8 + (to_sq & 7)

	var attacker_node: ChessPiece = _piece_nodes.get(from_sq, null)
	var victim_node: ChessPiece = _piece_nodes.get(cap_sq, null) if is_capture else null
	var target_world: Vector3 = battlefield.square_to_world(to_sq)
	var impact_world: Vector3 = battlefield.square_to_world(cap_sq)

	battlefield.show_last_move(from_sq, to_sq)
	ui_mgr.update_captured_and_history(engine)
	ui_mgr.update_turn_display(engine.turn, false, engine.is_in_check(engine.turn))

	_piece_nodes.erase(from_sq)
	if is_capture and victim_node != null:
		_piece_nodes.erase(cap_sq)
	if attacker_node != null:
		attacker_node.board_square = to_sq
		_piece_nodes[to_sq] = attacker_node
		_last_moved_sq = to_sq
		camera_rig.set_pov_target(attacker_node)

	if is_capture and victim_node != null and attacker_node != null:
		var is_heavy_attacker: bool = p_type in [ChessEngine.KNIGHT, ChessEngine.BISHOP, ChessEngine.ROOK, ChessEngine.KING]
		var impact_dir: Vector3 = (impact_world - attacker_node.global_position)
		impact_dir.y = 0.0
		impact_dir = impact_dir.normalized() if impact_dir.length_squared() > 0.001 else Vector3(0, 0, -1)

		entered_cinematic = true
		var occupied_pos: Array[Vector3] = []
		for occ_sq: int in _piece_nodes:
			if occ_sq == to_sq or occ_sq == cap_sq or occ_sq == from_sq:
				continue
			var occ_n: ChessPiece = _piece_nodes[occ_sq]
			if occ_n != null and is_instance_valid(occ_n):
				occupied_pos.append(occ_n.global_position)
		camera_rig.focus_capture_duel(
			attacker_node.global_position,
			impact_world,
			occupied_pos,
			attacker_node.get_hit_height(),
			victim_node.get_hit_height()
		)
		audio_mgr.play_capture_charge_sfx(p_type, attacker_node.piece_color)

		var clash_cb := func() -> void:
			audio_mgr.play_parry_clash_sfx()
			var spark_h: float = 1.38 if p_type == ChessEngine.KNIGHT else 1.18
			var spark_pos: Vector3 = impact_world - impact_dir * 0.42 + Vector3(0, spark_h, 0)
			battlefield.spawn_steel_sparks(spark_pos, impact_dir)
			camera_rig.add_shake(0.15, 0.16, impact_dir, 36.0)
			_trigger_hitstop(0.035, 0.35, 0.0, 1.0)

		var impact_cb := func() -> void:
			audio_mgr.play_piece_capture_sfx(p_type)
			battlefield.spawn_impact_burst(impact_world, false, is_heavy_attacker)
			var blood_h: float = 1.24 if p_type == ChessEngine.KNIGHT else 1.08
			battlefield.spawn_blood_splatter(impact_world + Vector3(0, blood_h, 0), impact_dir, is_heavy_attacker)
			if p_type != ChessEngine.KNIGHT:
				battlefield.spawn_dust_puff(impact_world, is_heavy_attacker)
			camera_rig.add_shake(0.36, 0.40, impact_dir, 22.0)
			_trigger_hitstop(0.055, 0.28, 0.10, 0.55)

		var land_cb := func() -> void:
			battlefield.spawn_dust_puff(target_world, true)
			camera_rig.add_shake(0.18, 0.20, Vector3(0, -1, 0), 24.0)

		await attacker_node.animate_attack_strike(target_world, victim_node, clash_cb, impact_cb, land_cb)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return
	elif attacker_node != null:
		audio_mgr.play_piece_move_sfx(p_type)
		var land_cb := func() -> void:
			battlefield.spawn_dust_puff(target_world, p_type == ChessEngine.BISHOP or p_type == ChessEngine.ROOK)
		await attacker_node.animate_move_to(target_world, false, land_cb)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return

	if is_castle:
		var rook_from: int = -1
		var rook_to: int = -1
		match to_sq:
			6:
				rook_from = 7
				rook_to = 5
			2:
				rook_from = 0
				rook_to = 3
			62:
				rook_from = 63
				rook_to = 61
			58:
				rook_from = 56
				rook_to = 59
		var rook_node: ChessPiece = _piece_nodes.get(rook_from, null)
		if rook_node != null:
			_piece_nodes.erase(rook_from)
			rook_node.board_square = rook_to
			_piece_nodes[rook_to] = rook_node
			audio_mgr.play_sfx("chariot", 0.05)
			await rook_node.animate_move_to(battlefield.square_to_world(rook_to), false)
			if session_id != _game_session_id or anim_tok != _anim_token:
				return

	if promo_type != 0 and attacker_node != null and is_instance_valid(attacker_node):
		audio_mgr.play_sfx("promote", 0.03)
		battlefield.spawn_impact_burst(target_world, true, true)
		camera_rig.add_shake(0.18, 0.25, Vector3(0, -0.6, 0), 22.0)
		attacker_node.setup(promo_type, attacker_node.piece_color, to_sq)
		attacker_node.position = target_world

	_verify_and_sync_board_visuals()
	var status: ChessEngine.GameStatus = engine.get_game_status()
	_update_check_visuals()

	if status == ChessEngine.GameStatus.CHECKMATE:
		_anim_timeout_ms = CHECKMATE_ANIM_TIMEOUT_MS
		await _play_checkmate_sequence(attacker_node, anim_tok)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return
		_anim_timeout_ms = DEFAULT_ANIM_TIMEOUT_MS
		_is_animating = false
		return

	if status == ChessEngine.GameStatus.CHECK:
		await _play_check_sequence(attacker_node, anim_tok)
		if session_id != _game_session_id or anim_tok != _anim_token:
			return

	if entered_cinematic:
		_reset_time_scale()
		camera_rig.return_to_tactical()

	_reset_time_scale()
	_is_animating = false

