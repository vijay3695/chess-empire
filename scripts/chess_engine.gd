class_name ChessEngine
extends RefCounted

# Piece type constants (positive = White, negative = Black)
const EMPTY := 0
const PAWN := 1
const KNIGHT := 2
const BISHOP := 3
const ROOK := 4
const QUEEN := 5
const KING := 6

const WHITE := 1
const BLACK := -1

# Castling right bitmask
const CASTLE_WK := 1
const CASTLE_WQ := 2
const CASTLE_BK := 4
const CASTLE_BQ := 8

# Game status
enum GameStatus {
	IN_PROGRESS,
	CHECK,
	CHECKMATE,
	STALEMATE,
	DRAW_50_MOVE,
	DRAW_INSUFFICIENT,
	DRAW_REPETITION
}

const FILE_CHARS := ["a", "b", "c", "d", "e", "f", "g", "h"]
const PIECE_LETTERS := {
	PAWN: "",
	KNIGHT: "N",
	BISHOP: "B",
	ROOK: "R",
	QUEEN: "Q",
	KING: "K",
}
const PIECE_NAMES := {
	PAWN: "Foot Soldier",
	KNIGHT: "Horse Warrior",
	BISHOP: "Elephant Warrior",
	ROOK: "War Chariot",
	QUEEN: "Warrior Queen",
	KING: "Warrior King",
}

const KNIGHT_OFFSETS := [
	Vector2i(1, 2), Vector2i(2, 1), Vector2i(2, -1), Vector2i(1, -2),
	Vector2i(-1, -2), Vector2i(-2, -1), Vector2i(-2, 1), Vector2i(-1, 2)
]
const BISHOP_DIRS := [
	Vector2i(1, 1), Vector2i(1, -1), Vector2i(-1, 1), Vector2i(-1, -1)
]
const ROOK_DIRS := [
	Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, 1), Vector2i(0, -1)
]
const KING_DIRS := [
	Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, 1), Vector2i(0, -1),
	Vector2i(1, 1), Vector2i(1, -1), Vector2i(-1, 1), Vector2i(-1, -1)
]

var board: PackedInt32Array = PackedInt32Array()
var turn: int = WHITE
var castling_rights: int = CASTLE_WK | CASTLE_WQ | CASTLE_BK | CASTLE_BQ
var en_passant_sq: int = -1
var halfmove_clock: int = 0
var fullmove_number: int = 1
var position_counts: Dictionary = {}
var move_history: Array[Dictionary] = []
var captured_by_white: Array[int] = [] # Black piece types captured by White
var captured_by_black: Array[int] = [] # White piece types captured by Black


func _init() -> void:
	board.resize(64)
	reset()


func reset() -> void:
	board.fill(EMPTY)
	var back_rank: Array[int] = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK]
	for f in range(8):
		board[0 * 8 + f] = back_rank[f]
		board[1 * 8 + f] = PAWN
		board[6 * 8 + f] = -PAWN
		board[7 * 8 + f] = -back_rank[f]

	turn = WHITE
	castling_rights = CASTLE_WK | CASTLE_WQ | CASTLE_BK | CASTLE_BQ
	en_passant_sq = -1
	halfmove_clock = 0
	fullmove_number = 1
	position_counts.clear()
	move_history.clear()
	captured_by_white.clear()
	captured_by_black.clear()
	_record_position()


func load_fen(fen: String) -> bool:
	var parts: PackedStringArray = fen.strip_edges().split(" ", false)
	if parts.size() < 4 or parts.size() > 6:
		return false
	if parts[1] != "w" and parts[1] != "b":
		return false

	# Parse into a temporary board so a malformed FEN never corrupts live state.
	var new_board: PackedInt32Array = PackedInt32Array()
	new_board.resize(64)
	new_board.fill(EMPTY)
	var ranks: PackedStringArray = parts[0].split("/")
	if ranks.size() != 8:
		return false
	var piece_map := {
		"P": PAWN, "N": KNIGHT, "B": BISHOP, "R": ROOK, "Q": QUEEN, "K": KING,
		"p": -PAWN, "n": -KNIGHT, "b": -BISHOP, "r": -ROOK, "q": -QUEEN, "k": -KING,
	}
	for r_idx in range(8):
		var rank: int = 7 - r_idx
		var file: int = 0
		var row_str: String = ranks[r_idx]
		if row_str.is_empty():
			return false
		for ci in range(row_str.length()):
			var ch: String = row_str.substr(ci, 1)
			if ch >= "1" and ch <= "8":
				file += int(ch)
			elif piece_map.has(ch):
				if file > 7:
					return false
				new_board[rank * 8 + file] = int(piece_map[ch])
				file += 1
			else:
				return false
			if file > 8:
				return false
		if file != 8:
			return false

	var white_kings: int = 0
	var black_kings: int = 0
	for sq in range(64):
		if new_board[sq] == KING:
			white_kings += 1
		elif new_board[sq] == -KING:
			black_kings += 1
	if white_kings != 1 or black_kings != 1:
		return false

	var new_castling: int = 0
	var cstr: String = parts[2]
	if cstr != "-":
		if cstr.is_empty():
			return false
		for ci in range(cstr.length()):
			match cstr.substr(ci, 1):
				"K":
					if (new_castling & CASTLE_WK) != 0:
						return false
					new_castling |= CASTLE_WK
				"Q":
					if (new_castling & CASTLE_WQ) != 0:
						return false
					new_castling |= CASTLE_WQ
				"k":
					if (new_castling & CASTLE_BK) != 0:
						return false
					new_castling |= CASTLE_BK
				"q":
					if (new_castling & CASTLE_BQ) != 0:
						return false
					new_castling |= CASTLE_BQ
				_:
					return false

	var new_ep: int = -1
	if parts[3] != "-":
		if parts[3].length() != 2:
			return false
		var ep_f: int = FILE_CHARS.find(parts[3].substr(0, 1))
		var ep_rank_ch: String = parts[3].substr(1, 1)
		if ep_f < 0 or ep_rank_ch < "1" or ep_rank_ch > "8":
			return false
		new_ep = (int(ep_rank_ch) - 1) * 8 + ep_f

	var new_halfmove: int = 0
	var new_fullmove: int = 1
	if parts.size() >= 5:
		if not parts[4].is_valid_int():
			return false
		new_halfmove = int(parts[4])
		if new_halfmove < 0:
			return false
	if parts.size() >= 6:
		if not parts[5].is_valid_int():
			return false
		new_fullmove = int(parts[5])
		if new_fullmove < 1:
			return false

	# Commit validated state atomically.
	board = new_board
	turn = WHITE if parts[1] == "w" else BLACK
	castling_rights = new_castling
	en_passant_sq = new_ep
	halfmove_clock = new_halfmove
	fullmove_number = new_fullmove
	position_counts.clear()
	move_history.clear()
	captured_by_white.clear()
	captured_by_black.clear()
	_record_position()
	return true


func to_fen() -> String:
	var ranks: PackedStringArray = PackedStringArray()
	for rank in range(7, -1, -1):
		var row: String = ""
		var empty_run: int = 0
		for file in range(8):
			var p: int = board[rank * 8 + file]
			if p == EMPTY:
				empty_run += 1
				continue
			if empty_run > 0:
				row += str(empty_run)
				empty_run = 0
			var ch: String = "?"
			match absi(p):
				PAWN:
					ch = "P"
				KNIGHT:
					ch = "N"
				BISHOP:
					ch = "B"
				ROOK:
					ch = "R"
				QUEEN:
					ch = "Q"
				KING:
					ch = "K"
			if p < 0:
				ch = ch.to_lower()
			row += ch
		if empty_run > 0:
			row += str(empty_run)
		ranks.append(row)

	var side: String = "w" if turn == WHITE else "b"
	var castle: String = ""
	if (castling_rights & CASTLE_WK) != 0:
		castle += "K"
	if (castling_rights & CASTLE_WQ) != 0:
		castle += "Q"
	if (castling_rights & CASTLE_BK) != 0:
		castle += "k"
	if (castling_rights & CASTLE_BQ) != 0:
		castle += "q"
	if castle.is_empty():
		castle = "-"
	var ep: String = "-"
	if en_passant_sq >= 0 and en_passant_sq < 64:
		ep = FILE_CHARS[en_passant_sq & 7] + str((en_passant_sq >> 3) + 1)
	return "%s %s %s %s %d %d" % ["/".join(ranks), side, castle, ep, halfmove_clock, fullmove_number]


func get_initial_fen() -> String:
	# Reconstruct the position before the first recorded move without touching
	# the live engine state (used to restore/replay games from any start FEN).
	var tmp: ChessEngine = clone_state()
	for i in range(move_history.size() - 1, -1, -1):
		var record: Dictionary = move_history[i]
		tmp.unmake_move_fast(record["move"], record["snap"])
		tmp.fullmove_number = int(record["fullmove_before"])
	return tmp.to_fen()


func clone_state() -> ChessEngine:
	var copy := ChessEngine.new()
	copy.board = board.duplicate()
	copy.turn = turn
	copy.castling_rights = castling_rights
	copy.en_passant_sq = en_passant_sq
	copy.halfmove_clock = halfmove_clock
	copy.fullmove_number = fullmove_number
	copy.position_counts = position_counts.duplicate()
	return copy


static func sq_of(file: int, rank: int) -> int:
	return rank * 8 + file


static func file_of(sq: int) -> int:
	return sq & 7


static func rank_of(sq: int) -> int:
	return sq >> 3


static func sq_name(sq: int) -> String:
	if sq < 0 or sq >= 64:
		return "-"
	return FILE_CHARS[sq & 7] + str((sq >> 3) + 1)


static func piece_color(p: int) -> int:
	if p > 0:
		return WHITE
	elif p < 0:
		return BLACK
	return 0


static func piece_type(p: int) -> int:
	return absi(p)


func find_king(color: int) -> int:
	var target: int = KING * color
	for i in range(64):
		if board[i] == target:
			return i
	return -1


func get_position_key() -> String:
	var sb: PackedStringArray = PackedStringArray()
	for i in range(64):
		sb.append(str(board[i]))
	# FIDE repetition only distinguishes an en-passant target when a legal
	# en-passant capture is actually available in this position.
	return ",".join(sb) + "|" + str(turn) + "|" + str(castling_rights) + "|" + str(_ep_key_square())


func _ep_key_square() -> int:
	if en_passant_sq < 0 or en_passant_sq >= 64:
		return -1
	var color: int = turn
	var ep_rank: int = en_passant_sq >> 3
	var ep_file: int = en_passant_sq & 7
	var pawn_rank: int = ep_rank - color
	if pawn_rank < 0 or pawn_rank > 7:
		return -1
	var victim_sq: int = pawn_rank * 8 + ep_file
	var victim: int = board[victim_sq]
	if victim != -PAWN * color:
		return -1
	var pawn: int = PAWN * color
	for df: int in [-1, 1]:
		var pf: int = ep_file + df
		if pf < 0 or pf > 7:
			continue
		var from_sq: int = pawn_rank * 8 + pf
		if board[from_sq] != pawn:
			continue
		var ep_mv: Dictionary = _make_move_dict(from_sq, en_passant_sq, pawn, victim, 0, true)
		var snap: Dictionary = make_move_fast(ep_mv)
		var legal: bool = not is_in_check(color)
		unmake_move_fast(ep_mv, snap)
		if legal:
			return en_passant_sq
	return -1


func _record_position() -> void:
	var key: String = get_position_key()
	var prev: int = int(position_counts.get(key, 0))
	position_counts[key] = prev + 1


func _unrecord_position(key: String) -> void:
	if position_counts.has(key):
		var c: int = int(position_counts[key]) - 1
		if c <= 0:
			position_counts.erase(key)
		else:
			position_counts[key] = c


func is_square_attacked(sq: int, by_color: int) -> bool:
	var f: int = sq & 7
	var r: int = sq >> 3

	# Pawn attacks: if by_color is WHITE, white pawns sit at r - 1 attacking r
	var pawn_rank: int = r - by_color
	if pawn_rank >= 0 and pawn_rank < 8:
		var attacker_pawn: int = PAWN * by_color
		if f > 0 and board[pawn_rank * 8 + (f - 1)] == attacker_pawn:
			return true
		if f < 7 and board[pawn_rank * 8 + (f + 1)] == attacker_pawn:
			return true

	# Knight attacks
	var attacker_knight: int = KNIGHT * by_color
	for off: Vector2i in KNIGHT_OFFSETS:
		var nf: int = f + off.x
		var nr: int = r + off.y
		if nf >= 0 and nf < 8 and nr >= 0 and nr < 8:
			if board[nr * 8 + nf] == attacker_knight:
				return true

	# King attacks
	var attacker_king: int = KING * by_color
	for d: Vector2i in KING_DIRS:
		var kf: int = f + d.x
		var kr: int = r + d.y
		if kf >= 0 and kf < 8 and kr >= 0 and kr < 8:
			if board[kr * 8 + kf] == attacker_king:
				return true

	# Bishop / Queen diagonal attacks
	var attacker_bishop: int = BISHOP * by_color
	var attacker_queen: int = QUEEN * by_color
	for d: Vector2i in BISHOP_DIRS:
		var cf: int = f + d.x
		var cr: int = r + d.y
		while cf >= 0 and cf < 8 and cr >= 0 and cr < 8:
			var p: int = board[cr * 8 + cf]
			if p != EMPTY:
				if p == attacker_bishop or p == attacker_queen:
					return true
				break
			cf += d.x
			cr += d.y

	# Rook / Queen orthogonal attacks
	var attacker_rook: int = ROOK * by_color
	for d: Vector2i in ROOK_DIRS:
		var cf: int = f + d.x
		var cr: int = r + d.y
		while cf >= 0 and cf < 8 and cr >= 0 and cr < 8:
			var p: int = board[cr * 8 + cf]
			if p != EMPTY:
				if p == attacker_rook or p == attacker_queen:
					return true
				break
			cf += d.x
			cr += d.y

	return false


func is_in_check(color: int) -> bool:
	var ksq: int = find_king(color)
	if ksq == -1:
		return false
	return is_square_attacked(ksq, -color)


func get_checking_squares(king_color: int) -> Array[int]:
	var result: Array[int] = []
	var ksq: int = find_king(king_color)
	if ksq == -1:
		return result
	var f: int = ksq & 7
	var r: int = ksq >> 3
	var enemy: int = -king_color

	var pawn_rank: int = r - enemy
	if pawn_rank >= 0 and pawn_rank < 8:
		var ep: int = PAWN * enemy
		if f > 0 and board[pawn_rank * 8 + (f - 1)] == ep:
			result.append(pawn_rank * 8 + (f - 1))
		if f < 7 and board[pawn_rank * 8 + (f + 1)] == ep:
			result.append(pawn_rank * 8 + (f + 1))

	var en: int = KNIGHT * enemy
	for off: Vector2i in KNIGHT_OFFSETS:
		var nf: int = f + off.x
		var nr: int = r + off.y
		if nf >= 0 and nf < 8 and nr >= 0 and nr < 8:
			if board[nr * 8 + nf] == en:
				result.append(nr * 8 + nf)

	var eb: int = BISHOP * enemy
	var eq: int = QUEEN * enemy
	for d: Vector2i in BISHOP_DIRS:
		var cf: int = f + d.x
		var cr: int = r + d.y
		while cf >= 0 and cf < 8 and cr >= 0 and cr < 8:
			var p: int = board[cr * 8 + cf]
			if p != EMPTY:
				if p == eb or p == eq:
					result.append(cr * 8 + cf)
				break
			cf += d.x
			cr += d.y

	var er: int = ROOK * enemy
	for d: Vector2i in ROOK_DIRS:
		var cf: int = f + d.x
		var cr: int = r + d.y
		while cf >= 0 and cf < 8 and cr >= 0 and cr < 8:
			var p: int = board[cr * 8 + cf]
			if p != EMPTY:
				if p == er or p == eq:
					result.append(cr * 8 + cf)
				break
			cf += d.x
			cr += d.y

	return result


func generate_pseudo_legal_moves(color: int = 0) -> Array[Dictionary]:
	if color == 0:
		color = turn
	var moves: Array[Dictionary] = []

	for sq in range(64):
		var p: int = board[sq]
		if p == EMPTY or piece_color(p) != color:
			continue
		var ptype: int = absi(p)
		var f: int = sq & 7
		var r: int = sq >> 3

		match ptype:
			PAWN:
				var forward: int = color
				var start_rank: int = 1 if color == WHITE else 6
				var promo_rank: int = 7 if color == WHITE else 0
				var next_r: int = r + forward

				if next_r >= 0 and next_r < 8:
					var fwd_sq: int = next_r * 8 + f
					if board[fwd_sq] == EMPTY:
						if next_r == promo_rank:
							for prom: int in [QUEEN, ROOK, BISHOP, KNIGHT]:
								moves.append(_make_move_dict(sq, fwd_sq, p, EMPTY, prom))
						else:
							moves.append(_make_move_dict(sq, fwd_sq, p, EMPTY))
							if r == start_rank:
								var dbl_sq: int = (r + forward * 2) * 8 + f
								if board[dbl_sq] == EMPTY:
									moves.append(_make_move_dict(sq, dbl_sq, p, EMPTY, 0, false, false, true))

					for df: int in [-1, 1]:
						var cf: int = f + df
						if cf >= 0 and cf < 8:
							var cap_sq: int = next_r * 8 + cf
							var target: int = board[cap_sq]
							if target != EMPTY and piece_color(target) == -color:
								if next_r == promo_rank:
									for prom: int in [QUEEN, ROOK, BISHOP, KNIGHT]:
										moves.append(_make_move_dict(sq, cap_sq, p, target, prom))
								else:
									moves.append(_make_move_dict(sq, cap_sq, p, target))
							elif cap_sq == en_passant_sq:
								var ep_cap_sq: int = r * 8 + cf
								var ep_victim: int = board[ep_cap_sq]
								if ep_victim == -PAWN * color:
									moves.append(_make_move_dict(sq, cap_sq, p, ep_victim, 0, true))

			KNIGHT:
				for off: Vector2i in KNIGHT_OFFSETS:
					var nf: int = f + off.x
					var nr: int = r + off.y
					if nf >= 0 and nf < 8 and nr >= 0 and nr < 8:
						var nsq: int = nr * 8 + nf
						var target: int = board[nsq]
						if target == EMPTY or piece_color(target) == -color:
							moves.append(_make_move_dict(sq, nsq, p, target))

			BISHOP:
				_add_sliding_moves(moves, sq, f, r, p, color, BISHOP_DIRS)

			ROOK:
				_add_sliding_moves(moves, sq, f, r, p, color, ROOK_DIRS)

			QUEEN:
				_add_sliding_moves(moves, sq, f, r, p, color, KING_DIRS)

			KING:
				for d: Vector2i in KING_DIRS:
					var nf: int = f + d.x
					var nr: int = r + d.y
					if nf >= 0 and nf < 8 and nr >= 0 and nr < 8:
						var nsq: int = nr * 8 + nf
						var target: int = board[nsq]
						if target == EMPTY or piece_color(target) == -color:
							moves.append(_make_move_dict(sq, nsq, p, target))

				# Castling
				if color == WHITE and sq == 4 and not is_square_attacked(4, BLACK):
					if (castling_rights & CASTLE_WK) != 0:
						if board[5] == EMPTY and board[6] == EMPTY and board[7] == ROOK:
							if not is_square_attacked(5, BLACK) and not is_square_attacked(6, BLACK):
								moves.append(_make_move_dict(4, 6, p, EMPTY, 0, false, true))
					if (castling_rights & CASTLE_WQ) != 0:
						if board[3] == EMPTY and board[2] == EMPTY and board[1] == EMPTY and board[0] == ROOK:
							if not is_square_attacked(3, BLACK) and not is_square_attacked(2, BLACK):
								moves.append(_make_move_dict(4, 2, p, EMPTY, 0, false, true))
				elif color == BLACK and sq == 60 and not is_square_attacked(60, WHITE):
					if (castling_rights & CASTLE_BK) != 0:
						if board[61] == EMPTY and board[62] == EMPTY and board[63] == -ROOK:
							if not is_square_attacked(61, WHITE) and not is_square_attacked(62, WHITE):
								moves.append(_make_move_dict(60, 62, p, EMPTY, 0, false, true))
					if (castling_rights & CASTLE_BQ) != 0:
						if board[59] == EMPTY and board[58] == EMPTY and board[57] == EMPTY and board[56] == -ROOK:
							if not is_square_attacked(59, WHITE) and not is_square_attacked(58, WHITE):
								moves.append(_make_move_dict(60, 58, p, EMPTY, 0, false, true))

	return moves


func _add_sliding_moves(moves: Array[Dictionary], sq: int, f: int, r: int, p: int, color: int, dirs: Array) -> void:
	for d: Vector2i in dirs:
		var cf: int = f + d.x
		var cr: int = r + d.y
		while cf >= 0 and cf < 8 and cr >= 0 and cr < 8:
			var nsq: int = cr * 8 + cf
			var target: int = board[nsq]
			if target == EMPTY:
				moves.append(_make_move_dict(sq, nsq, p, EMPTY))
			else:
				if piece_color(target) == -color:
					moves.append(_make_move_dict(sq, nsq, p, target))
				break
			cf += d.x
			cr += d.y


func _make_move_dict(
	from_sq: int,
	to_sq: int,
	piece: int,
	captured: int,
	promotion: int = 0,
	is_ep: bool = false,
	is_castle: bool = false,
	is_double_push: bool = false
) -> Dictionary:
	return {
		"from": from_sq,
		"to": to_sq,
		"piece": piece,
		"captured": captured,
		"promotion": promotion,
		"is_en_passant": is_ep,
		"is_castle": is_castle,
		"is_double_push": is_double_push,
	}


func generate_legal_moves(color: int = 0) -> Array[Dictionary]:
	if color == 0:
		color = turn
	var pseudo: Array[Dictionary] = generate_pseudo_legal_moves(color)
	var legal: Array[Dictionary] = []
	for mv: Dictionary in pseudo:
		var snap: Dictionary = make_move_fast(mv)
		if not is_in_check(color):
			legal.append(mv)
		unmake_move_fast(mv, snap)
	return legal


func get_legal_moves_from(from_sq: int) -> Array[Dictionary]:
	var all_legal: Array[Dictionary] = generate_legal_moves(turn)
	var filtered: Array[Dictionary] = []
	for mv: Dictionary in all_legal:
		if int(mv["from"]) == from_sq:
			filtered.append(mv)
	return filtered


# Fast in-place make/unmake for AI search (does not update history/SAN/position_counts)
func make_move_fast(mv: Dictionary) -> Dictionary:
	var snap: Dictionary = {
		"castling_rights": castling_rights,
		"en_passant_sq": en_passant_sq,
		"halfmove_clock": halfmove_clock,
		"turn": turn,
	}

	var from_sq: int = int(mv["from"])
	var to_sq: int = int(mv["to"])
	var p: int = int(mv["piece"])
	var color: int = piece_color(p)
	var ptype: int = absi(p)
	var cap: int = int(mv["captured"])
	var prom: int = int(mv["promotion"])

	board[from_sq] = EMPTY
	if prom != 0:
		board[to_sq] = prom * color
	else:
		board[to_sq] = p

	if bool(mv["is_en_passant"]):
		var cap_sq: int = (from_sq >> 3) * 8 + (to_sq & 7)
		board[cap_sq] = EMPTY

	if bool(mv["is_castle"]):
		if to_sq == 6:
			board[7] = EMPTY
			board[5] = ROOK
		elif to_sq == 2:
			board[0] = EMPTY
			board[3] = ROOK
		elif to_sq == 62:
			board[63] = EMPTY
			board[61] = -ROOK
		elif to_sq == 58:
			board[56] = EMPTY
			board[59] = -ROOK

	# Update castling rights
	if from_sq == 4 or to_sq == 4:
		castling_rights &= ~(CASTLE_WK | CASTLE_WQ)
	if from_sq == 60 or to_sq == 60:
		castling_rights &= ~(CASTLE_BK | CASTLE_BQ)
	if from_sq == 7 or to_sq == 7:
		castling_rights &= ~CASTLE_WK
	if from_sq == 0 or to_sq == 0:
		castling_rights &= ~CASTLE_WQ
	if from_sq == 63 or to_sq == 63:
		castling_rights &= ~CASTLE_BK
	if from_sq == 56 or to_sq == 56:
		castling_rights &= ~CASTLE_BQ

	# Update en passant square
	if bool(mv["is_double_push"]):
		en_passant_sq = (from_sq + to_sq) >> 1
	else:
		en_passant_sq = -1

	if ptype == PAWN or cap != EMPTY:
		halfmove_clock = 0
	else:
		halfmove_clock += 1

	turn = -turn
	return snap


func unmake_move_fast(mv: Dictionary, snap: Dictionary) -> void:
	turn = int(snap["turn"])
	castling_rights = int(snap["castling_rights"])
	en_passant_sq = int(snap["en_passant_sq"])
	halfmove_clock = int(snap["halfmove_clock"])

	var from_sq: int = int(mv["from"])
	var to_sq: int = int(mv["to"])
	var p: int = int(mv["piece"])
	var cap: int = int(mv["captured"])

	board[from_sq] = p
	if bool(mv["is_en_passant"]):
		board[to_sq] = EMPTY
		var cap_sq: int = (from_sq >> 3) * 8 + (to_sq & 7)
		board[cap_sq] = cap
	else:
		board[to_sq] = cap

	if bool(mv["is_castle"]):
		if to_sq == 6:
			board[5] = EMPTY
			board[7] = ROOK
		elif to_sq == 2:
			board[3] = EMPTY
			board[0] = ROOK
		elif to_sq == 62:
			board[61] = EMPTY
			board[63] = -ROOK
		elif to_sq == 58:
			board[59] = EMPTY
			board[56] = -ROOK


# Full game move execution with SAN, history, captures, and repetition tracking
func apply_move(mv: Dictionary) -> Dictionary:
	var all_legal_before: Array[Dictionary] = generate_legal_moves(turn)
	var canonical_mv: Dictionary = {}
	var mv_from: int = int(mv.get("from", -1))
	var mv_to: int = int(mv.get("to", -1))
	var mv_prom: int = int(mv.get("promotion", 0))
	for legal_mv: Dictionary in all_legal_before:
		if int(legal_mv["from"]) == mv_from and int(legal_mv["to"]) == mv_to and int(legal_mv["promotion"]) == mv_prom:
			canonical_mv = legal_mv
			break
	if canonical_mv.is_empty():
		push_error("ChessEngine.apply_move rejected illegal move: %s" % str(mv))
		return {}

	mv = canonical_mv
	var san_prefix: String = _compute_san_prefix(mv, all_legal_before)

	var snap: Dictionary = make_move_fast(mv)
	if turn == WHITE:
		fullmove_number += 1

	var cap: int = int(mv["captured"])
	if cap != EMPTY:
		if piece_color(cap) == BLACK:
			captured_by_white.append(absi(cap))
		else:
			captured_by_black.append(absi(cap))

	_record_position()
	var pos_key: String = get_position_key()

	var status: GameStatus = get_game_status()
	var san: String = san_prefix
	if status == GameStatus.CHECKMATE:
		san += "#"
	elif status == GameStatus.CHECK:
		san += "+"

	var record: Dictionary = {
		"move": mv.duplicate(),
		"snap": snap,
		"san": san,
		"pos_key": pos_key,
		"fullmove_before": fullmove_number - (1 if turn == WHITE else 0),
	}
	move_history.append(record)
	return record


func undo_last_move() -> Dictionary:
	if move_history.is_empty():
		return {}
	var record: Dictionary = move_history.pop_back()
	var mv: Dictionary = record["move"]
	var snap: Dictionary = record["snap"]
	var pos_key: String = str(record["pos_key"])

	_unrecord_position(pos_key)
	unmake_move_fast(mv, snap)
	fullmove_number = int(record["fullmove_before"])

	var cap: int = int(mv["captured"])
	if cap != EMPTY:
		if piece_color(cap) == BLACK and not captured_by_white.is_empty():
			captured_by_white.pop_back()
		elif piece_color(cap) == WHITE and not captured_by_black.is_empty():
			captured_by_black.pop_back()

	return record


func _compute_san_prefix(mv: Dictionary, all_legal: Array[Dictionary]) -> String:
	if bool(mv["is_castle"]):
		var to_f: int = int(mv["to"]) & 7
		return "O-O" if to_f == 6 else "O-O-O"

	var from_sq: int = int(mv["from"])
	var to_sq: int = int(mv["to"])
	var p: int = int(mv["piece"])
	var ptype: int = absi(p)
	var is_cap: bool = int(mv["captured"]) != EMPTY

	var out: String = ""
	if ptype == PAWN:
		if is_cap:
			out += FILE_CHARS[from_sq & 7] + "x"
	else:
		out += str(PIECE_LETTERS[ptype])
		# Disambiguation
		var same_file := false
		var same_rank := false
		var ambiguous := false
		for other: Dictionary in all_legal:
			if int(other["from"]) != from_sq and int(other["to"]) == to_sq and int(other["piece"]) == p:
				ambiguous = true
				if (int(other["from"]) & 7) == (from_sq & 7):
					same_file = true
				if (int(other["from"]) >> 3) == (from_sq >> 3):
					same_rank = true
		if ambiguous:
			if not same_file:
				out += FILE_CHARS[from_sq & 7]
			elif not same_rank:
				out += str((from_sq >> 3) + 1)
			else:
				out += sq_name(from_sq)
		if is_cap:
			out += "x"

	out += sq_name(to_sq)
	var prom: int = int(mv["promotion"])
	if prom != 0:
		out += "=" + str(PIECE_LETTERS[prom])
	return out


func is_insufficient_material() -> bool:
	var white_minors: Array[int] = []
	var black_minors: Array[int] = []
	var white_bishop_colors: Array[int] = []
	var black_bishop_colors: Array[int] = []

	for sq in range(64):
		var p: int = board[sq]
		if p == EMPTY:
			continue
		var pt: int = absi(p)
		if pt == PAWN or pt == ROOK or pt == QUEEN:
			return false
		if pt == KNIGHT or pt == BISHOP:
			if p > 0:
				white_minors.append(pt)
				if pt == BISHOP:
					white_bishop_colors.append(((sq & 7) + (sq >> 3)) & 1)
			else:
				black_minors.append(pt)
				if pt == BISHOP:
					black_bishop_colors.append(((sq & 7) + (sq >> 3)) & 1)

	var total: int = white_minors.size() + black_minors.size()
	if total <= 1:
		return true
	if total == 2 and white_bishop_colors.size() == 1 and black_bishop_colors.size() == 1:
		return white_bishop_colors[0] == black_bishop_colors[0]
	return false


func get_game_status() -> GameStatus:
	var legal: Array[Dictionary] = generate_legal_moves(turn)
	var in_chk: bool = is_in_check(turn)

	if legal.is_empty():
		return GameStatus.CHECKMATE if in_chk else GameStatus.STALEMATE

	if halfmove_clock >= 100:
		return GameStatus.DRAW_50_MOVE

	if is_insufficient_material():
		return GameStatus.DRAW_INSUFFICIENT

	var key: String = get_position_key()
	if int(position_counts.get(key, 0)) >= 3:
		return GameStatus.DRAW_REPETITION

	if in_chk:
		return GameStatus.CHECK

	return GameStatus.IN_PROGRESS
