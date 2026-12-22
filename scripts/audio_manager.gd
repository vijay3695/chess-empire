class_name AudioManager
extends Node

var master_volume: float = 0.85
var music_volume: float = 0.65
var sfx_volume: float = 0.9

var _music_player: AudioStreamPlayer
var _victory_player: AudioStreamPlayer
var _sfx_pool: Array[AudioStreamPlayer] = []
var _sfx_serial: Array[int] = []
var _next_sfx_serial: int = 0
var _sfx_streams: Dictionary = {}
var _audio_unlocked: bool = false
var _music_should_play: bool = true


func _ready() -> void:
	_music_player = AudioStreamPlayer.new()
	_music_player.autoplay = false
	_music_player.stream = load("res://assets/audio/royal_battle_theme.ogg")
	if _music_player.stream is AudioStreamOggVorbis:
		(_music_player.stream as AudioStreamOggVorbis).loop = true
	add_child(_music_player)

	_victory_player = AudioStreamPlayer.new()
	_victory_player.autoplay = false
	_victory_player.stream = load("res://assets/audio/victory_fanfare.ogg")
	add_child(_victory_player)

	for i in range(14):
		var p := AudioStreamPlayer.new()
		p.autoplay = false
		add_child(p)
		_sfx_pool.append(p)
		_sfx_serial.append(0)

	_sfx_streams = {
		"move_stone": load("res://assets/audio/sfx_move_stone.wav"),
		"horse": load("res://assets/audio/sfx_horse.wav"),
		"elephant": load("res://assets/audio/sfx_elephant.wav"),
		"chariot": load("res://assets/audio/sfx_chariot.wav"),
		"sword": load("res://assets/audio/sfx_sword_clash.wav"),
		"sword_echo": load("res://assets/audio/sfx_sword_clash_echo.wav"),
		"war_drum_hit": load("res://assets/audio/sfx_war_drum_hit.wav"),
		"war_drum_charge": load("res://assets/audio/sfx_war_drum_charge.wav"),
		"heavy_impact": load("res://assets/audio/sfx_heavy_impact.wav"),
		"spear_throw": load("res://assets/audio/sfx_spear_throw.wav"),
		"spear_impact": load("res://assets/audio/sfx_spear_impact.wav"),
		"check": load("res://assets/audio/sfx_check_horn.wav"),
		"checkmate": load("res://assets/audio/sfx_checkmate.wav"),
		"click": load("res://assets/audio/sfx_ui_click.wav"),
		"promote": load("res://assets/audio/sfx_promote.wav"),
	}

	_apply_volumes()
	_start_music_deferred()


func _start_music_deferred() -> void:
	await get_tree().process_frame
	if not is_inside_tree():
		return
	await get_tree().process_frame
	if not is_inside_tree():
		return
	if _music_should_play and not _music_player.playing:
		_music_player.play()


func _input(event: InputEvent) -> void:
	if not _audio_unlocked:
		if event is InputEventMouseButton or event is InputEventScreenTouch or event is InputEventKey:
			if event.is_pressed():
				_audio_unlocked = true
				if _music_should_play and not _music_player.playing and not _victory_player.playing:
					_music_player.play()


func set_volumes(master: float, music: float, sfx: float) -> void:
	master_volume = clampf(master, 0.0, 1.0)
	music_volume = clampf(music, 0.0, 1.0)
	sfx_volume = clampf(sfx, 0.0, 1.0)
	_apply_volumes()


func _apply_volumes() -> void:
	var m_lin: float = master_volume * music_volume
	var s_lin: float = master_volume * sfx_volume
	_music_player.volume_db = -80.0 if m_lin <= 0.001 else linear_to_db(m_lin * 0.65)
	_victory_player.volume_db = -80.0 if m_lin <= 0.001 else linear_to_db(m_lin * 0.85)
	for p: AudioStreamPlayer in _sfx_pool:
		p.volume_db = -80.0 if s_lin <= 0.001 else linear_to_db(s_lin)


func play_battle_music() -> void:
	_music_should_play = true
	if _victory_player.playing:
		_victory_player.stop()
	if not _music_player.playing:
		_music_player.play()


func play_victory_fanfare() -> void:
	_music_should_play = false
	if _music_player.playing:
		_music_player.stop()
	_victory_player.play()


func play_sfx(key: String, pitch_variance: float = 0.05) -> void:
	play_sfx_scaled(key, 1.0, pitch_variance)


func play_sfx_scaled(key: String, vol_scale: float = 1.0, pitch_variance: float = 0.05) -> void:
	if not _sfx_streams.has(key):
		return
	var stream: AudioStream = _sfx_streams[key]
	if stream == null:
		return
	var s_lin: float = master_volume * sfx_volume * clampf(vol_scale, 0.0, 1.35)
	if s_lin <= 0.001:
		return
	for i in range(_sfx_pool.size()):
		var p: AudioStreamPlayer = _sfx_pool[i]
		if not p.playing:
			_next_sfx_serial += 1
			_sfx_serial[i] = _next_sfx_serial
			p.stream = stream
			p.pitch_scale = 1.0 + randf_range(-pitch_variance, pitch_variance)
			p.volume_db = linear_to_db(s_lin)
			p.play()
			return
	# Pool exhausted: overwrite the voice that was started earliest.
	var oldest_idx: int = 0
	for i in range(1, _sfx_pool.size()):
		if _sfx_serial[i] < _sfx_serial[oldest_idx]:
			oldest_idx = i
	var oldest: AudioStreamPlayer = _sfx_pool[oldest_idx]
	_next_sfx_serial += 1
	_sfx_serial[oldest_idx] = _next_sfx_serial
	oldest.stream = stream
	oldest.pitch_scale = 1.0 + randf_range(-pitch_variance, pitch_variance)
	oldest.volume_db = linear_to_db(s_lin)
	oldest.play()


func play_piece_move_sfx(piece_type: int) -> void:
	match piece_type:
		ChessEngine.KNIGHT:
			play_sfx("horse", 0.06)
		ChessEngine.BISHOP:
			play_sfx("elephant", 0.04)
			play_sfx_scaled("war_drum_hit", 0.42, 0.04)
		ChessEngine.ROOK:
			play_sfx("chariot", 0.04)
			play_sfx_scaled("war_drum_hit", 0.35, 0.05)
		_:
			play_sfx("move_stone", 0.08)


func play_capture_charge_sfx(piece_type: int, _piece_color: int) -> void:
	play_sfx_scaled("war_drum_charge", 0.78, 0.04)
	match piece_type:
		ChessEngine.KNIGHT:
			play_sfx_scaled("horse", 0.85, 0.06)
		ChessEngine.BISHOP:
			play_sfx_scaled("elephant", 0.90, 0.04)
		ChessEngine.ROOK:
			play_sfx_scaled("chariot", 0.85, 0.05)


func play_parry_clash_sfx() -> void:
	play_sfx_scaled("sword_echo", 0.95, 0.06)
	play_sfx_scaled("sword", 0.62, 0.09)


func play_piece_capture_sfx(piece_type: int) -> void:
	play_sfx_scaled("war_drum_hit", 0.92, 0.04)
	play_sfx_scaled("heavy_impact", 0.96, 0.05)
	match piece_type:
		ChessEngine.KNIGHT:
			play_sfx_scaled("horse", 0.75, 0.05)
			play_sfx_scaled("sword_echo", 0.72, 0.07)
		ChessEngine.BISHOP:
			play_sfx_scaled("elephant", 0.85, 0.05)
			play_sfx_scaled("move_stone", 0.70, 0.05)
		ChessEngine.ROOK:
			play_sfx_scaled("chariot", 0.80, 0.05)
			play_sfx_scaled("sword_echo", 0.72, 0.06)
		_:
			play_sfx_scaled("sword_echo", 0.82, 0.08)


func play_checkmate_impact_sfx() -> void:
	play_sfx_scaled("war_drum_hit", 1.05, 0.03)
	play_sfx_scaled("heavy_impact", 1.05, 0.04)
	play_sfx_scaled("sword_echo", 0.85, 0.04)
