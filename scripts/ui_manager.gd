class_name UIManager
extends Node

signal start_game_requested(config: Dictionary)
signal undo_requested()
signal reset_camera_requested()
signal camera_mode_selected(mode: int)
signal resign_requested()
signal return_to_menu_requested()
signal cinematic_toggled(enabled: bool)
signal auto_flip_toggled(enabled: bool)
signal graphics_quality_changed(level: int)
signal audio_volumes_changed(master: float, music: float, sfx: float)
signal promotion_chosen(piece_type: int)
signal promotion_cancelled()
signal play_again_requested()
signal replay_requested()
signal replay_pause_toggled()
signal replay_restart_requested()
signal replay_exit_requested()
signal ui_clicked()

var _font_bold: FontVariation
var _font_reg: FontVariation
var _theme: Theme
var _is_touch: bool = false

# CanvasLayer (single clean HUD layer — NO blocking center-screen modal dialogues!)
var _hud_layer: CanvasLayer
var _hud_root: Control

# Top bar controls
var _turn_label: Label
var _status_label: Label
var _cinematic_hud_btn: Button
var _undo_btn: Button
var _options_btn: Button
var _cam_mode_btns: Array[Button] = []
var _current_cam_mode: int = 0

# Side compact docks
var _captured_white_lbl: Label
var _captured_black_lbl: Label
var _history_rtl: RichTextLabel

# Non-blocking top-center banners & strips
var _check_banner: PanelContainer
var _check_banner_lbl: Label
var _promo_strip: PanelContainer
var _gameover_banner: PanelContainer
var _go_title_lbl: Label
var _go_subtitle_lbl: Label
var _go_replay_btn: Button
var _replay_bar: PanelContainer
var _replay_status_lbl: Label
var _replay_pause_btn: Button

# Non-blocking top-right compact options drawer (replaces modal setup/settings dialogues)
var _options_drawer: PanelContainer
var _mode_ai_btn: Button
var _mode_local_btn: Button
var _side_white_btn: Button
var _side_black_btn: Button
var _side_row: Control
var _diff_row: Control
var _diff_btns: Array[Button] = []
var _master_slider: HSlider
var _music_slider: HSlider
var _sfx_slider: HSlider
var _quality_btns: Array[Button] = []
var _settings_cinematic_chk: CheckButton
var _settings_autoflip_chk: CheckButton
var _replay_menu_btn: Button
var _replay_available: bool = false

# Current configuration
var config_vs_ai: bool = true
var config_player_color: int = ChessEngine.WHITE
var config_difficulty: int = ChessAI.Difficulty.INTERMEDIATE
var config_cinematic: bool = true
var config_auto_flip: bool = false
var config_graphics: int = 1

const PIECE_UNICODE := {
	ChessEngine.PAWN: "♟",
	ChessEngine.KNIGHT: "♞",
	ChessEngine.BISHOP: "♝",
	ChessEngine.ROOK: "♜",
	ChessEngine.QUEEN: "♛",
	ChessEngine.KING: "♚",
}


func _ready() -> void:
	_is_touch = DisplayServer.is_touchscreen_available()
	_build_theme()
	_build_hud_layer()


func _make_font(ttf_path: String) -> FontVariation:
	var fv := FontVariation.new()
	fv.base_font = load(ttf_path)
	fv.fallbacks = [
		load("res://assets/fonts/NotoSansSymbols2-Regular.ttf"),
		load("res://assets/fonts/NotoEmoji-Regular.ttf"),
	]
	return fv


func _make_stylebox(bg: Color, border: Color, radius: int = 8, border_w: int = 2, pad_h: int = 12, pad_v: int = 7) -> StyleBoxFlat:
	var sb := StyleBoxFlat.new()
	sb.bg_color = bg
	sb.border_color = border
	sb.set_border_width_all(border_w)
	sb.set_corner_radius_all(radius)
	sb.content_margin_left = pad_h
	sb.content_margin_right = pad_h
	sb.content_margin_top = pad_v
	sb.content_margin_bottom = pad_v
	sb.shadow_color = Color(0, 0, 0, 0.35)
	sb.shadow_size = 4
	return sb


func _build_theme() -> void:
	_font_bold = _make_font("res://assets/fonts/Spectral-Bold.ttf")
	_font_reg = _make_font("res://assets/fonts/Spectral-Regular.ttf")

	_theme = Theme.new()
	_theme.default_font = _font_reg
	_theme.default_font_size = 20 if _is_touch else 14

	var panel_sb := _make_stylebox(Color(0.09, 0.07, 0.06, 0.84), Color(0.84, 0.67, 0.28, 0.82), 9, 2, 12, 9)
	_theme.set_stylebox("panel", "PanelContainer", panel_sb)

	var btn_norm := _make_stylebox(Color(0.16, 0.12, 0.09, 0.90), Color(0.74, 0.58, 0.25, 0.82), 6, 1, 11, 6)
	var btn_hover := _make_stylebox(Color(0.28, 0.21, 0.14, 0.96), Color(0.98, 0.82, 0.38, 1.0), 6, 2, 11, 6)
	var btn_press := _make_stylebox(Color(0.42, 0.31, 0.14, 1.0), Color(1.0, 0.88, 0.45, 1.0), 6, 2, 11, 6)
	var btn_dis := _make_stylebox(Color(0.12, 0.10, 0.09, 0.55), Color(0.35, 0.30, 0.24, 0.5), 6, 1, 11, 6)

	_theme.set_stylebox("normal", "Button", btn_norm)
	_theme.set_stylebox("hover", "Button", btn_hover)
	_theme.set_stylebox("pressed", "Button", btn_press)
	_theme.set_stylebox("disabled", "Button", btn_dis)
	_theme.set_font("font", "Button", _font_bold)
	_theme.set_font_size("font_size", "Button", 20 if _is_touch else 13)
	_theme.set_color("font_color", "Button", Color(0.96, 0.92, 0.82))
	_theme.set_color("font_hover_color", "Button", Color(1.0, 0.94, 0.72))
	_theme.set_color("font_pressed_color", "Button", Color(1.0, 0.97, 0.85))
	_theme.set_color("font_color", "Label", Color(0.95, 0.91, 0.82))


func _make_btn(text: String, cb: Callable, min_w: float = 0.0) -> Button:
	var b := Button.new()
	b.text = text
	b.focus_mode = Control.FOCUS_NONE
	if _is_touch:
		b.custom_minimum_size = Vector2(maxf(min_w, 82.0), 50.0)
	elif min_w > 0.0:
		b.custom_minimum_size = Vector2(min_w, 30.0)
	b.pressed.connect(func() -> void:
		ui_clicked.emit()
		cb.call()
	)
	return b


func _style_toggle_btn(btn: Button, active: bool) -> void:
	if btn == null:
		return
	if active:
		btn.add_theme_stylebox_override("normal", _make_stylebox(Color(0.54, 0.38, 0.12, 0.98), Color(1.0, 0.86, 0.40, 1.0), 6, 2, 11, 6))
		btn.add_theme_color_override("font_color", Color(1.0, 0.98, 0.90))
	else:
		btn.remove_theme_stylebox_override("normal")
		btn.remove_theme_color_override("font_color")


func _make_section_label(text: String) -> Label:
	var l := Label.new()
	l.text = text
	l.horizontal_alignment = HORIZONTAL_ALIGNMENT_LEFT
	l.add_theme_font_override("font", _font_bold)
	l.add_theme_font_size_override("font_size", 12)
	l.add_theme_color_override("font_color", Color(0.90, 0.76, 0.42))
	return l


func _build_hud_layer() -> void:
	_hud_layer = CanvasLayer.new()
	_hud_layer.layer = 10
	add_child(_hud_layer)

	var margin := MarginContainer.new()
	margin.theme = _theme
	margin.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	margin.add_theme_constant_override("margin_left", 14)
	margin.add_theme_constant_override("margin_right", 14)
	margin.add_theme_constant_override("margin_top", 12)
	margin.add_theme_constant_override("margin_bottom", 12)
	margin.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_layer.add_child(margin)

	_hud_root = Control.new()
	_hud_root.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_hud_root.mouse_filter = Control.MOUSE_FILTER_IGNORE
	margin.add_child(_hud_root)

	# --- Minimal Top Bar ---
	var top_bar := HBoxContainer.new()
	top_bar.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	top_bar.add_theme_constant_override("separation", 8)
	top_bar.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(top_bar)

	# Compact Turn Plaque (Top-Left)
	var turn_panel := PanelContainer.new()
	turn_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	top_bar.add_child(turn_panel)

	var turn_vbox := VBoxContainer.new()
	turn_vbox.add_theme_constant_override("separation", 1)
	turn_vbox.mouse_filter = Control.MOUSE_FILTER_IGNORE
	turn_panel.add_child(turn_vbox)

	_turn_label = Label.new()
	_turn_label.text = "IVORY KINGDOM"
	_turn_label.add_theme_font_override("font", _font_bold)
	_turn_label.add_theme_font_size_override("font_size", 22 if _is_touch else 16)
	_turn_label.add_theme_color_override("font_color", Color(0.98, 0.86, 0.46))
	_turn_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	turn_vbox.add_child(_turn_label)

	_status_label = Label.new()
	_status_label.text = "Your turn"
	_status_label.add_theme_font_size_override("font_size", 16 if _is_touch else 12)
	_status_label.add_theme_color_override("font_color", Color(0.86, 0.82, 0.74))
	_status_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	turn_vbox.add_child(_status_label)

	var spacer := Control.new()
	spacer.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	spacer.mouse_filter = Control.MOUSE_FILTER_IGNORE
	top_bar.add_child(spacer)

	# Compact Top-Right Action Strip
	var btn_box := HBoxContainer.new()
	btn_box.add_theme_constant_override("separation", 6)
	btn_box.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	btn_box.mouse_filter = Control.MOUSE_FILTER_IGNORE
	top_bar.add_child(btn_box)

	_undo_btn = _make_btn("Undo", func() -> void: undo_requested.emit())
	btn_box.add_child(_undo_btn)

	btn_box.add_child(_make_btn("New Battle", func() -> void:
		_emit_start_game()
	))

	_cinematic_hud_btn = _make_btn("Cinematic: ON", func() -> void:
		config_cinematic = not config_cinematic
		_refresh_cinematic_labels()
		cinematic_toggled.emit(config_cinematic)
	)
	btn_box.add_child(_cinematic_hud_btn)

	btn_box.add_child(_make_btn("Reset Cam", func() -> void: reset_camera_requested.emit()))

	_options_btn = _make_btn("Match & Audio ▾", func() -> void:
		_options_drawer.visible = not _options_drawer.visible
		_style_toggle_btn(_options_btn, _options_drawer.visible)
	)
	btn_box.add_child(_options_btn)

	# --- Compact Left Corner: Fallen Warriors ---
	var cap_panel := PanelContainer.new()
	cap_panel.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_LEFT)
	cap_panel.offset_left = 0
	cap_panel.offset_right = 184
	cap_panel.offset_top = -148
	cap_panel.offset_bottom = -26
	cap_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(cap_panel)

	var cap_vbox := VBoxContainer.new()
	cap_vbox.add_theme_constant_override("separation", 3)
	cap_vbox.mouse_filter = Control.MOUSE_FILTER_IGNORE
	cap_panel.add_child(cap_vbox)

	var cap_hdr := Label.new()
	cap_hdr.text = "CAPTURED"
	cap_hdr.add_theme_font_override("font", _font_bold)
	cap_hdr.add_theme_font_size_override("font_size", 12)
	cap_hdr.add_theme_color_override("font_color", Color(0.92, 0.78, 0.40))
	cap_hdr.mouse_filter = Control.MOUSE_FILTER_IGNORE
	cap_vbox.add_child(cap_hdr)

	_captured_white_lbl = Label.new()
	_captured_white_lbl.text = "Ivory: —"
	_captured_white_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_captured_white_lbl.add_theme_font_size_override("font_size", 14)
	_captured_white_lbl.mouse_filter = Control.MOUSE_FILTER_IGNORE
	cap_vbox.add_child(_captured_white_lbl)

	_captured_black_lbl = Label.new()
	_captured_black_lbl.text = "Obsidian: —"
	_captured_black_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_captured_black_lbl.add_theme_font_size_override("font_size", 14)
	_captured_black_lbl.mouse_filter = Control.MOUSE_FILTER_IGNORE
	cap_vbox.add_child(_captured_black_lbl)

	# Hidden/compact chronicle holder (kept for update_captured_and_history compatibility)
	_history_rtl = RichTextLabel.new()
	_history_rtl.visible = false
	_hud_root.add_child(_history_rtl)

	# --- Bottom Control Hint ---
	var hint := Label.new()
	hint.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_WIDE)
	hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	hint.text = "Tap piece & destination  •  Camera & Replay in Match & Audio" if _is_touch else "Left-Click: Move  •  Right-Drag / Q-E: Orbit  •  Wheel / W-S: Zoom  •  C: Cycle Camera"
	hint.add_theme_font_size_override("font_size", 14 if _is_touch else 12)
	hint.add_theme_color_override("font_color", Color(0.95, 0.90, 0.78, 0.85))
	hint.add_theme_constant_override("outline_size", 3)
	hint.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.85))
	hint.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(hint)

	# --- Minimal Non-Blocking CHECK / CHECKMATE State Banner ---
	_check_banner = PanelContainer.new()
	_check_banner.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	_check_banner.offset_top = 66
	_check_banner.offset_left = -160
	_check_banner.offset_right = 160
	_check_banner.add_theme_stylebox_override("panel", _make_stylebox(Color(0.55, 0.08, 0.06, 0.94), Color(1.0, 0.82, 0.30, 1.0), 10, 2, 20, 10))
	_check_banner.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_check_banner.visible = false
	_hud_root.add_child(_check_banner)

	_check_banner_lbl = Label.new()
	_check_banner_lbl.text = "CHECK"
	_check_banner_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_check_banner_lbl.add_theme_font_override("font", _font_bold)
	_check_banner_lbl.add_theme_font_size_override("font_size", 26)
	_check_banner_lbl.add_theme_color_override("font_color", Color(1.0, 0.92, 0.62))
	_check_banner_lbl.add_theme_constant_override("outline_size", 3)
	_check_banner_lbl.add_theme_color_override("font_outline_color", Color(0.12, 0.02, 0.02, 0.95))
	_check_banner_lbl.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_check_banner.add_child(_check_banner_lbl)

	# --- Non-Blocking Top Promotion Strip (No Dark Modal Backdrop!) ---
	_build_promotion_strip()

	# --- Non-Blocking Top Game Over Banner (Keeps 3D Battlefield Visible!) ---
	_build_gameover_banner()

	# --- Non-Blocking Top Cinematic Replay Control Bar ---
	_build_replay_bar()

	# --- Compact Top-Right Options Popover Drawer (No Center Modal Dialog!) ---
	_build_options_drawer()


func _build_promotion_strip() -> void:
	_promo_strip = PanelContainer.new()
	_promo_strip.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	_promo_strip.offset_top = 64
	_promo_strip.offset_left = -260
	_promo_strip.offset_right = 260
	_promo_strip.add_theme_stylebox_override("panel", _make_stylebox(Color(0.12, 0.09, 0.06, 0.94), Color(0.96, 0.78, 0.32, 1.0), 10, 2, 14, 10))
	_promo_strip.visible = false
	_hud_root.add_child(_promo_strip)

	var vb := VBoxContainer.new()
	vb.add_theme_constant_override("separation", 8)
	_promo_strip.add_child(vb)

	var hdr := Label.new()
	hdr.text = "PROMOTE PAWN"
	hdr.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	hdr.add_theme_font_override("font", _font_bold)
	hdr.add_theme_font_size_override("font_size", 15)
	hdr.add_theme_color_override("font_color", Color(0.98, 0.84, 0.42))
	vb.add_child(hdr)

	var hb := HBoxContainer.new()
	hb.add_theme_constant_override("separation", 8)
	hb.alignment = BoxContainer.ALIGNMENT_CENTER
	vb.add_child(hb)

	var choices: Array[Array] = [
		["♛ Queen", ChessEngine.QUEEN],
		["♜ Chariot", ChessEngine.ROOK],
		["♝ Elephant", ChessEngine.BISHOP],
		["♞ Horse", ChessEngine.KNIGHT],
	]
	for ch: Array in choices:
		var pt: int = int(ch[1])
		var b := _make_btn(str(ch[0]), func() -> void:
			hide_promotion_modal()
			promotion_chosen.emit(pt)
		, 108)
		hb.add_child(b)
	var cancel_b := _make_btn("Cancel", func() -> void:
		hide_promotion_modal()
		promotion_cancelled.emit()
	, 82)
	cancel_b.add_theme_stylebox_override("normal", _make_stylebox(Color(0.28, 0.12, 0.10, 0.96), Color(0.86, 0.50, 0.36, 0.95), 6, 1, 11, 6))
	hb.add_child(cancel_b)


func _build_gameover_banner() -> void:
	_gameover_banner = PanelContainer.new()
	_gameover_banner.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	_gameover_banner.offset_top = 64
	_gameover_banner.offset_left = -255
	_gameover_banner.offset_right = 255
	_gameover_banner.add_theme_stylebox_override("panel", _make_stylebox(Color(0.11, 0.08, 0.06, 0.94), Color(1.0, 0.82, 0.34, 1.0), 12, 2, 18, 12))
	_gameover_banner.visible = false
	_hud_root.add_child(_gameover_banner)

	var vb := VBoxContainer.new()
	vb.add_theme_constant_override("separation", 6)
	_gameover_banner.add_child(vb)

	_go_title_lbl = Label.new()
	_go_title_lbl.text = "CHECKMATE"
	_go_title_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_go_title_lbl.add_theme_font_override("font", _font_bold)
	_go_title_lbl.add_theme_font_size_override("font_size", 28)
	_go_title_lbl.add_theme_color_override("font_color", Color(1.0, 0.86, 0.40))
	vb.add_child(_go_title_lbl)

	_go_subtitle_lbl = Label.new()
	_go_subtitle_lbl.text = "Ivory Kingdom wins"
	_go_subtitle_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_go_subtitle_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	vb.add_child(_go_subtitle_lbl)

	var hb := HBoxContainer.new()
	hb.alignment = BoxContainer.ALIGNMENT_CENTER
	hb.add_theme_constant_override("separation", 10)
	vb.add_child(hb)

	var again_btn := _make_btn("Play Again", func() -> void:
		_gameover_banner.visible = false
		play_again_requested.emit()
	, 132)
	again_btn.add_theme_stylebox_override("normal", _make_stylebox(Color(0.58, 0.39, 0.11, 1.0), Color(1.0, 0.88, 0.42, 1.0), 7, 2, 14, 7))
	hb.add_child(again_btn)

	_go_replay_btn = _make_btn("Watch Replay", func() -> void:
		_gameover_banner.visible = false
		replay_requested.emit()
	, 142)
	_go_replay_btn.add_theme_stylebox_override("normal", _make_stylebox(Color(0.24, 0.17, 0.10, 0.96), Color(0.96, 0.78, 0.34, 1.0), 7, 2, 14, 7))
	hb.add_child(_go_replay_btn)


func _build_replay_bar() -> void:
	_replay_bar = PanelContainer.new()
	_replay_bar.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	_replay_bar.offset_top = 60
	_replay_bar.offset_left = -270
	_replay_bar.offset_right = 270
	_replay_bar.add_theme_stylebox_override("panel", _make_stylebox(Color(0.09, 0.07, 0.05, 0.92), Color(0.96, 0.78, 0.32, 0.95), 10, 2, 14, 8))
	_replay_bar.visible = false
	_hud_root.add_child(_replay_bar)

	var hb := HBoxContainer.new()
	hb.alignment = BoxContainer.ALIGNMENT_CENTER
	hb.add_theme_constant_override("separation", 8)
	_replay_bar.add_child(hb)

	_replay_status_lbl = Label.new()
	_replay_status_lbl.text = "CINEMATIC REPLAY  •  Move 0 / 0"
	_replay_status_lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_replay_status_lbl.add_theme_font_override("font", _font_bold)
	_replay_status_lbl.add_theme_font_size_override("font_size", 15 if _is_touch else 13)
	_replay_status_lbl.add_theme_color_override("font_color", Color(1.0, 0.88, 0.46))
	hb.add_child(_replay_status_lbl)

	_replay_pause_btn = _make_btn("Pause", func() -> void:
		replay_pause_toggled.emit()
	, 78)
	hb.add_child(_replay_pause_btn)

	hb.add_child(_make_btn("Restart", func() -> void:
		replay_restart_requested.emit()
	, 78))

	var exit_btn := _make_btn("Exit Replay", func() -> void:
		replay_exit_requested.emit()
	, 96)
	exit_btn.add_theme_stylebox_override("normal", _make_stylebox(Color(0.46, 0.12, 0.10, 0.96), Color(0.96, 0.52, 0.36, 0.95), 6, 1, 11, 6))
	hb.add_child(exit_btn)


func _build_options_drawer() -> void:
	_options_drawer = PanelContainer.new()
	_options_drawer.set_anchors_and_offsets_preset(Control.PRESET_TOP_RIGHT)
	_options_drawer.offset_left = -316
	_options_drawer.offset_right = 0
	_options_drawer.offset_top = 56
	_options_drawer.offset_bottom = 656
	_options_drawer.add_theme_stylebox_override("panel", _make_stylebox(Color(0.08, 0.06, 0.05, 0.95), Color(0.88, 0.70, 0.28, 0.90), 10, 2, 12, 10))
	_options_drawer.visible = false
	_hud_root.add_child(_options_drawer)

	var scroll := ScrollContainer.new()
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_options_drawer.add_child(scroll)

	var vb := VBoxContainer.new()
	vb.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vb.add_theme_constant_override("separation", 6)
	scroll.add_child(vb)

	# Battle Mode
	vb.add_child(_make_section_label("MODE"))
	var mode_hb := HBoxContainer.new()
	mode_hb.add_theme_constant_override("separation", 6)
	vb.add_child(mode_hb)

	_mode_ai_btn = _make_btn("vs AI", func() -> void:
		config_vs_ai = true
		_refresh_menu_toggles()
		_emit_start_game()
	)
	_mode_ai_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_mode_local_btn = _make_btn("2-Player", func() -> void:
		config_vs_ai = false
		_refresh_menu_toggles()
		_emit_start_game()
	)
	_mode_local_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	mode_hb.add_child(_mode_ai_btn)
	mode_hb.add_child(_mode_local_btn)

	# Side selection
	_side_row = VBoxContainer.new()
	_side_row.add_theme_constant_override("separation", 4)
	vb.add_child(_side_row)
	_side_row.add_child(_make_section_label("KINGDOM"))
	var side_hb := HBoxContainer.new()
	side_hb.add_theme_constant_override("separation", 6)
	_side_row.add_child(side_hb)

	_side_white_btn = _make_btn("Ivory & Gold", func() -> void:
		config_player_color = ChessEngine.WHITE
		_refresh_menu_toggles()
		_emit_start_game()
	)
	_side_white_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_side_black_btn = _make_btn("Obsidian", func() -> void:
		config_player_color = ChessEngine.BLACK
		_refresh_menu_toggles()
		_emit_start_game()
	)
	_side_black_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	side_hb.add_child(_side_white_btn)
	side_hb.add_child(_side_black_btn)

	# Difficulty
	_diff_row = VBoxContainer.new()
	_diff_row.add_theme_constant_override("separation", 4)
	vb.add_child(_diff_row)
	_diff_row.add_child(_make_section_label("AI DIFFICULTY"))
	var diff_grid := GridContainer.new()
	diff_grid.columns = 2
	diff_grid.add_theme_constant_override("h_separation", 6)
	diff_grid.add_theme_constant_override("v_separation", 5)
	_diff_row.add_child(diff_grid)

	var diff_names: Array[String] = ["Beginner", "Intermediate", "Advanced", "Expert"]
	for i in range(diff_names.size()):
		var idx: int = i
		var db := _make_btn(diff_names[i], func() -> void:
			config_difficulty = idx
			_refresh_menu_toggles()
			_emit_start_game()
		)
		db.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		diff_grid.add_child(db)
		_diff_btns.append(db)

	vb.add_child(HSeparator.new())

	# Camera View Selector (moved from bottom-right HUD into Match & Audio settings)
	vb.add_child(_make_section_label("CAMERA VIEW  (Hotkey: C)"))
	var cam_grid := GridContainer.new()
	cam_grid.columns = 2
	cam_grid.add_theme_constant_override("h_separation", 6)
	cam_grid.add_theme_constant_override("v_separation", 5)
	vb.add_child(cam_grid)

	_cam_mode_btns.clear()
	var cam_names: Array[String] = ["Tactical", "Top-Down", "Cinematic", "Piece POV"]
	for i in range(cam_names.size()):
		var mode_idx: int = i
		var cb_btn := _make_btn(cam_names[i], func() -> void:
			update_camera_mode_ui(mode_idx)
			camera_mode_selected.emit(mode_idx)
		)
		cb_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		cam_grid.add_child(cb_btn)
		_cam_mode_btns.append(cb_btn)
	update_camera_mode_ui(_current_cam_mode)

	vb.add_child(HSeparator.new())

	# Audio Sliders
	vb.add_child(_make_section_label("AUDIO"))
	_master_slider = _add_slider_row(vb, "Master", 0.85)
	_music_slider = _add_slider_row(vb, "Music", 0.65)
	_sfx_slider = _add_slider_row(vb, "SFX", 0.90)

	# Graphics Quality
	vb.add_child(_make_section_label("GRAPHICS"))
	var q_hb := HBoxContainer.new()
	q_hb.add_theme_constant_override("separation", 5)
	vb.add_child(q_hb)
	var q_names: Array[String] = ["Low", "Med", "High"]
	for i in range(3):
		var q_idx: int = i
		var qb := _make_btn(q_names[i], func() -> void:
			config_graphics = q_idx
			_refresh_quality_btns()
			graphics_quality_changed.emit(q_idx)
		)
		qb.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		q_hb.add_child(qb)
		_quality_btns.append(qb)
	_refresh_quality_btns()

	_settings_autoflip_chk = CheckButton.new()
	_settings_autoflip_chk.text = "Auto-Flip Camera (2P)"
	_settings_autoflip_chk.button_pressed = config_auto_flip
	_settings_autoflip_chk.focus_mode = Control.FOCUS_NONE
	_settings_autoflip_chk.toggled.connect(func(v: bool) -> void:
		config_auto_flip = v
		auto_flip_toggled.emit(v)
	)
	vb.add_child(_settings_autoflip_chk)

	vb.add_child(HSeparator.new())

	# Watch Full-Game Cinematic Replay
	_replay_menu_btn = _make_btn("Watch Replay (Cinematic)", func() -> void:
		_options_drawer.visible = false
		_style_toggle_btn(_options_btn, false)
		replay_requested.emit()
	)
	_replay_menu_btn.disabled = true
	vb.add_child(_replay_menu_btn)

	var resign_btn := _make_btn("Resign Match", func() -> void:
		_options_drawer.visible = false
		_style_toggle_btn(_options_btn, false)
		resign_requested.emit()
	)
	vb.add_child(resign_btn)

	_refresh_menu_toggles()


func _add_slider_row(parent: Control, label_text: String, initial_val: float) -> HSlider:
	var hb := HBoxContainer.new()
	hb.add_theme_constant_override("separation", 8)
	parent.add_child(hb)

	var lbl := Label.new()
	lbl.text = label_text
	lbl.custom_minimum_size = Vector2(62, 0)
	lbl.add_theme_font_size_override("font_size", 12)
	hb.add_child(lbl)

	var sl := HSlider.new()
	sl.min_value = 0.0
	sl.max_value = 1.0
	sl.step = 0.05
	sl.value = initial_val
	sl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	sl.value_changed.connect(func(_v: float) -> void:
		audio_volumes_changed.emit(_master_slider.value, _music_slider.value, _sfx_slider.value)
	)
	hb.add_child(sl)
	return sl


func _emit_start_game() -> void:
	hide_all_modals()
	_refresh_cinematic_labels()
	start_game_requested.emit({
		"vs_ai": config_vs_ai,
		"player_color": config_player_color,
		"difficulty": config_difficulty,
		"cinematic": config_cinematic,
		"auto_flip": config_auto_flip,
	})


func _refresh_menu_toggles() -> void:
	_style_toggle_btn(_mode_ai_btn, config_vs_ai)
	_style_toggle_btn(_mode_local_btn, not config_vs_ai)
	if _side_row != null:
		_side_row.visible = config_vs_ai
	if _diff_row != null:
		_diff_row.visible = config_vs_ai
	_style_toggle_btn(_side_white_btn, config_player_color == ChessEngine.WHITE)
	_style_toggle_btn(_side_black_btn, config_player_color == ChessEngine.BLACK)
	for i in range(_diff_btns.size()):
		_style_toggle_btn(_diff_btns[i], config_difficulty == i)


func _refresh_cinematic_labels() -> void:
	if _cinematic_hud_btn != null:
		_cinematic_hud_btn.text = "Cinematic: ON" if config_cinematic else "Cinematic: OFF"


func _refresh_quality_btns() -> void:
	for i in range(_quality_btns.size()):
		_style_toggle_btn(_quality_btns[i], config_graphics == i)


func update_camera_mode_ui(mode: int) -> void:
	_current_cam_mode = mode
	for i in range(_cam_mode_btns.size()):
		_style_toggle_btn(_cam_mode_btns[i], i == mode)


# --- Public UI State Helpers (Zero Blocking Dialogues!) ---
func show_main_menu() -> void:
	hide_all_modals()
	_options_drawer.visible = true
	_style_toggle_btn(_options_btn, true)


func hide_all_modals() -> void:
	if _options_drawer != null:
		_options_drawer.visible = false
	if _options_btn != null:
		_style_toggle_btn(_options_btn, false)
	if _promo_strip != null:
		_promo_strip.visible = false
	if _gameover_banner != null:
		_gameover_banner.visible = false
	hide_state_banner()


func show_settings(vis: bool) -> void:
	_options_drawer.visible = vis
	_style_toggle_btn(_options_btn, vis)


func show_promotion_modal() -> void:
	if _promo_strip != null:
		_promo_strip.visible = true


func hide_promotion_modal() -> void:
	if _promo_strip != null:
		_promo_strip.visible = false


func hide_state_banner() -> void:
	if _banner_tween != null and _banner_tween.is_valid():
		_banner_tween.kill()
	_banner_tween = null
	if _check_banner != null:
		_check_banner.visible = false
		_check_banner.modulate = Color(1, 1, 1, 1)


func show_game_over(title_text: String, subtitle_text: String, _stats_text: String) -> void:
	hide_promotion_modal()
	hide_state_banner()
	_go_title_lbl.text = title_text
	_go_subtitle_lbl.text = subtitle_text
	if _go_replay_btn != null:
		_go_replay_btn.visible = _replay_available
	_gameover_banner.visible = true


func set_replay_available(available: bool) -> void:
	_replay_available = available
	if _replay_menu_btn != null:
		_replay_menu_btn.disabled = not available
		if available:
			_replay_menu_btn.add_theme_stylebox_override("normal", _make_stylebox(Color(0.42, 0.28, 0.09, 0.96), Color(0.98, 0.80, 0.34, 1.0), 6, 2, 11, 6))
		else:
			_replay_menu_btn.remove_theme_stylebox_override("normal")
	if _go_replay_btn != null:
		_go_replay_btn.visible = available


func set_replay_mode_ui(active: bool) -> void:
	if _replay_bar != null:
		_replay_bar.visible = active
	if _undo_btn != null:
		_undo_btn.disabled = active
	if active:
		_options_drawer.visible = false
		_style_toggle_btn(_options_btn, false)
		_promo_strip.visible = false
		_gameover_banner.visible = false
		hide_state_banner()


func update_replay_status(move_num: int, total_moves: int, paused: bool, finished: bool = false) -> void:
	if _replay_status_lbl != null:
		if finished:
			_replay_status_lbl.text = "REPLAY COMPLETE  •  %d / %d Moves" % [total_moves, total_moves]
		elif paused:
			_replay_status_lbl.text = "REPLAY PAUSED  •  Move %d / %d" % [move_num, total_moves]
		else:
			_replay_status_lbl.text = "CINEMATIC REPLAY  •  Move %d / %d" % [move_num, total_moves]
	if _replay_pause_btn != null:
		_replay_pause_btn.disabled = finished
		_replay_pause_btn.text = "Resume" if paused else "Pause"


func is_any_modal_open() -> bool:
	return _promo_strip.visible


var _banner_tween: Tween = null


func update_turn_display(turn_color: int, is_ai_thinking: bool, in_check: bool) -> void:
	var kingdom: String = "IVORY KINGDOM" if turn_color == ChessEngine.WHITE else "OBSIDIAN KINGDOM"
	_turn_label.text = kingdom
	_turn_label.add_theme_color_override("font_color", Color(0.98, 0.88, 0.54) if turn_color == ChessEngine.WHITE else Color(0.84, 0.86, 0.92))
	if is_ai_thinking:
		_status_label.text = "Thinking..."
	elif in_check:
		_status_label.text = "CHECK"
	else:
		_status_label.text = "Your turn"


func update_captured_and_history(engine: ChessEngine) -> void:
	_captured_white_lbl.text = "Ivory: " + _format_captured(engine.captured_by_white)
	_captured_black_lbl.text = "Obsidian: " + _format_captured(engine.captured_by_black)


func _format_captured(list: Array[int]) -> String:
	if list.is_empty():
		return "—"
	var sorted: Array[int] = list.duplicate()
	sorted.sort_custom(func(a: int, b: int) -> bool: return a > b)
	var s: String = ""
	for pt: int in sorted:
		s += str(PIECE_UNICODE.get(pt, "•")) + " "
	return s.strip_edges()


func show_check_banner(_attacker_name: String = "") -> void:
	show_state_banner("CHECK", Color(0.58, 0.08, 0.06, 0.95))


func show_state_banner(text: String, bg_color: Color = Color(0.55, 0.08, 0.06, 0.94)) -> void:
	if _banner_tween != null and _banner_tween.is_valid():
		_banner_tween.kill()
	_check_banner.add_theme_stylebox_override("panel", _make_stylebox(bg_color, Color(1.0, 0.84, 0.32, 1.0), 10, 2, 20, 10))
	_check_banner_lbl.text = text
	_check_banner.visible = true
	_check_banner.modulate = Color(1, 1, 1, 0)
	_check_banner.scale = Vector2(0.88, 0.88)
	_check_banner.pivot_offset = _check_banner.size * 0.5

	_banner_tween = create_tween()
	_banner_tween.set_parallel(true)
	_banner_tween.tween_property(_check_banner, "modulate:a", 1.0, 0.16)
	_banner_tween.tween_property(_check_banner, "scale", Vector2.ONE, 0.20).set_trans(Tween.TRANS_BACK).set_ease(Tween.EASE_OUT)
	_banner_tween.chain().tween_interval(1.10)
	_banner_tween.tween_property(_check_banner, "modulate:a", 0.0, 0.24)
	_banner_tween.tween_callback(func() -> void: _check_banner.visible = false)
