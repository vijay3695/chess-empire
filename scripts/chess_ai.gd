class_name ChessAI
extends RefCounted

enum Difficulty {
	BEGINNER = 0,
	INTERMEDIATE = 1,
	ADVANCED = 2,
	EXPERT = 3
}

const INF := 1000000
const MATE_SCORE := 900000
const SEARCH_SLICE_MS := 5
const CHECK_NODE_MASK := 31

const PIECE_VALUES := {
	ChessEngine.PAWN: 100,
	ChessEngine.KNIGHT: 320,
	ChessEngine.BISHOP: 335,
	ChessEngine.ROOK: 500,
	ChessEngine.QUEEN: 900,
	ChessEngine.KING: 20000,
}

# Piece-Square Tables from White's perspective (rank 0 = rank 1 at bottom, rank 7 = rank 8 at top)
const PST_PAWN := [
	 0,  0,  0,  0,  0,  0,  0,  0,
	 5, 10, 10,-20,-20, 10, 10,  5,
	 5, -5,-10,  0,  0,-10, -5,  5,
	 0,  0,  0, 22, 22,  0,  0,  0,
	 5,  5, 10, 26, 26, 10,  5,  5,
	10, 10, 20, 32, 32, 20, 10, 10,
	50, 50, 50, 50, 50, 50, 50, 50,
	 0,  0,  0,  0,  0,  0,  0,  0,
]

const PST_KNIGHT := [
	-50,-40,-30,-30,-30,-30,-40,-50,
	-40,-20,  0,  5,  5,  0,-20,-40,
	-30,  5, 10, 15, 15, 10,  5,-30,
	-30,  0, 15, 22, 22, 15,  0,-30,
	-30,  5, 15, 22, 22, 15,  5,-30,
	-30,  0, 10, 15, 15, 10,  0,-30,
	-40,-20,  0,  0,  0,  0,-20,-40,
	-50,-40,-30,-30,-30,-30,-40,-50,
]

const PST_BISHOP := [
	-20,-10,-10,-10,-10,-10,-10,-20,
	-10,  5,  0,  0,  0,  0,  5,-10,
	-10, 10, 10, 10, 10, 10, 10,-10,
	-10,  0, 10, 12, 12, 10,  0,-10,
	-10,  5,  5, 12, 12,  5,  5,-10,
	-10,  0,  5, 10, 10,  5,  0,-10,
	-10,  0,  0,  0,  0,  0,  0,-10,
	-20,-10,-10,-10,-10,-10,-10,-20,
]

const PST_ROOK := [
	 0,  0,  0,  5,  5,  0,  0,  0,
	-5,  0,  0,  0,  0,  0,  0, -5,
	-5,  0,  0,  0,  0,  0,  0, -5,
	-5,  0,  0,  0,  0,  0,  0, -5,
	-5,  0,  0,  0,  0,  0,  0, -5,
	-5,  0,  0,  0,  0,  0,  0, -5,
	 5, 10, 10, 10, 10, 10, 10,  5,
	 0,  0,  0,  0,  0,  0,  0,  0,
]

const PST_QUEEN := [
	-20,-10,-10, -5, -5,-10,-10,-20,
	-10,  0,  5,  0,  0,  0,  0,-10,
	-10,  5,  5,  5,  5,  5,  0,-10,
	  0,  0,  5,  5,  5,  5,  0, -5,
	 -5,  0,  5,  5,  5,  5,  0, -5,
	-10,  0,  5,  5,  5,  5,  0,-10,
	-10,  0,  0,  0,  0,  0,  0,-10,
	-20,-10,-10, -5, -5,-10,-10,-20,
]

const PST_KING_MID := [
	 20, 30, 10,  0,  0, 10, 30, 20,
	 20, 20,  0,  0,  0,  0, 20, 20,
	-10,-20,-20,-20,-20,-20,-20,-10,
	-20,-30,-30,-40,-40,-30,-30,-20,
	-30,-40,-40,-50,-50,-40,-40,-30,
	-30,-40,-40,-50,-50,-40,-40,-30,
	-30,-40,-40,-50,-50,-40,-40,-30,
	-30,-40,-40,-50,-50,-40,-40,-30,
]


# Every search owns its own state so an older cancelled coroutine can never
# corrupt the node count, deadline, or abort flag of a newer search.
class SearchState extends RefCounted:
	var generation: int = 0
	var nodes: int = 0
	var search_deadline_ms: int = 0
	var slice_deadline_ms: int = 0
	var aborted: bool = false


# Monotonically increasing search id. cancel_search() or starting a newer search
# invalidates every older in-flight choose_move_async call.
var _generation: int = 0


func cancel_search() -> void:
	_generation += 1


func is_search_cancelled(generation: int) -> bool:
	return generation != _generation


# Async, frame-sliced best move search so the UI and 3D animations never freeze
func choose_move_async(engine: ChessEngine, difficulty: int, tree: SceneTree) -> Dictionary:
	_generation += 1
	var gen: int = _generation
	var sim: ChessEngine = engine.clone_state()
	var legal_moves: Array[Dictionary] = sim.generate_legal_moves(sim.turn)
	if legal_moves.is_empty():
		return {}
	if legal_moves.size() == 1:
		return legal_moves[0]

	# Beginner: mostly shallow/random with slight preference for captures
	if difficulty == Difficulty.BEGINNER:
		await tree.process_frame
		if is_search_cancelled(gen):
			return {}
		return _choose_beginner_move(sim, legal_moves)

	var max_depth: int = 2
	var time_budget_ms: int = 600
	var use_quiescence: bool = false

	match difficulty:
		Difficulty.INTERMEDIATE:
			max_depth = 2
			time_budget_ms = 550
			use_quiescence = false
		Difficulty.ADVANCED:
			max_depth = 3
			time_budget_ms = 900
			use_quiescence = true
		Difficulty.EXPERT:
			max_depth = 4
			time_budget_ms = 1350
			use_quiescence = true

	var start_ms: int = Time.get_ticks_msec()
	var st := SearchState.new()
	st.generation = gen
	st.search_deadline_ms = start_ms + time_budget_ms
	st.slice_deadline_ms = start_ms + SEARCH_SLICE_MS

	var best_move: Dictionary = legal_moves[0]
	legal_moves.shuffle()
	_order_moves(legal_moves, {})

	# Iterative deepening from depth 1..max_depth
	for depth in range(1, max_depth + 1):
		if is_search_cancelled(gen):
			return {}
		if Time.get_ticks_msec() >= st.search_deadline_ms:
			break
		st.aborted = false
		var alpha: int = -INF
		var beta: int = INF
		var current_best_move: Dictionary = legal_moves[0]
		var current_best_score: int = -INF
		var completed_moves: int = 0

		_order_moves(legal_moves, best_move)

		for mv: Dictionary in legal_moves:
			if is_search_cancelled(gen):
				return {}
			if Time.get_ticks_msec() >= st.search_deadline_ms:
				st.aborted = true
				break
			var snap: Dictionary = sim.make_move_fast(mv)
			var child_score: int = await _negamax(sim, depth - 1, -beta, -alpha, use_quiescence, tree, st, 1)
			var score: int = -child_score
			sim.unmake_move_fast(mv, snap)

			if is_search_cancelled(gen):
				return {}
			if st.aborted:
				break
			completed_moves += 1

			if score > current_best_score:
				current_best_score = score
				current_best_move = mv
			elif score == current_best_score and difficulty == Difficulty.INTERMEDIATE:
				# Pick randomly among equally good root moves for variety without corrupting scores.
				if (randi() & 1) == 0:
					current_best_move = mv
			if score > alpha:
				alpha = score

		# Only adopt an iteration that finished cleanly; a time-aborted iteration
		# could contain misleading scores after the cut-off point.
		if not st.aborted and completed_moves == legal_moves.size():
			best_move = current_best_move
			if current_best_score >= MATE_SCORE - 100:
				break
		else:
			break

		if Time.get_ticks_msec() >= st.search_deadline_ms:
			break

	if is_search_cancelled(gen):
		return {}
	return best_move


func _choose_beginner_move(sim: ChessEngine, legal_moves: Array[Dictionary]) -> Dictionary:
	var scored: Array[Dictionary] = []
	for mv: Dictionary in legal_moves:
		var snap: Dictionary = sim.make_move_fast(mv)
		var s: int = -_evaluate(sim) + randi_range(-160, 160)
		sim.unmake_move_fast(mv, snap)
		scored.append({"move": mv, "score": s})
	scored.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return int(a["score"]) > int(b["score"]))
	var pool_size: int = mini(4, scored.size())
	var pick: int = randi() % pool_size
	return scored[pick]["move"]


func _search_should_stop(st: SearchState) -> bool:
	if is_search_cancelled(st.generation):
		st.aborted = true
		return true
	if Time.get_ticks_msec() >= st.search_deadline_ms:
		st.aborted = true
		return true
	return false


func _negamax(
	sim: ChessEngine,
	depth: int,
	alpha: int,
	beta: int,
	use_quiescence: bool,
	tree: SceneTree,
	st: SearchState,
	ply: int
) -> int:
	st.nodes += 1
	if (st.nodes & CHECK_NODE_MASK) == 0:
		if _search_should_stop(st):
			return 0
		var now: int = Time.get_ticks_msec()
		if now >= st.slice_deadline_ms:
			await tree.process_frame
			if _search_should_stop(st):
				return 0
			now = Time.get_ticks_msec()
			if now >= st.search_deadline_ms:
				st.aborted = true
				return 0
			st.slice_deadline_ms = now + SEARCH_SLICE_MS

	if depth <= 0:
		if use_quiescence:
			return _quiescence(sim, alpha, beta, 2 if st.search_deadline_ms - Time.get_ticks_msec() < 550 else 3, st, ply)
		# Even at the horizon, detect checkmate so the engine never overlooks a mate in one.
		if sim.is_in_check(sim.turn):
			var replies: Array[Dictionary] = sim.generate_legal_moves(sim.turn)
			if replies.is_empty():
				return -MATE_SCORE + ply
		return _evaluate(sim)

	if sim.halfmove_clock >= 100:
		return 0

	var legal_moves: Array[Dictionary] = sim.generate_legal_moves(sim.turn)
	if legal_moves.is_empty():
		if sim.is_in_check(sim.turn):
			return -MATE_SCORE + ply
		return 0 # Stalemate

	_order_moves(legal_moves, {})

	var best: int = -INF
	for mv: Dictionary in legal_moves:
		var snap: Dictionary = sim.make_move_fast(mv)
		var child_score: int = await _negamax(sim, depth - 1, -beta, -alpha, use_quiescence, tree, st, ply + 1)
		var score: int = -child_score
		sim.unmake_move_fast(mv, snap)

		if st.aborted:
			return 0

		if score > best:
			best = score
		if score > alpha:
			alpha = score
		if alpha >= beta:
			break

	return best


func _quiescence(sim: ChessEngine, alpha: int, beta: int, qdepth: int, st: SearchState, ply: int) -> int:
	st.nodes += 1
	if (st.nodes & CHECK_NODE_MASK) == 0 and _search_should_stop(st):
		return 0

	var in_check: bool = sim.is_in_check(sim.turn)
	if in_check:
		# Never stand pat while in check: search every legal evasion or score mate.
		var legal_moves: Array[Dictionary] = sim.generate_legal_moves(sim.turn)
		if legal_moves.is_empty():
			return -MATE_SCORE + ply
		if qdepth <= -1:
			return _evaluate(sim)
		_order_moves(legal_moves, {})
		var best: int = -INF
		for mv: Dictionary in legal_moves:
			if (st.nodes & CHECK_NODE_MASK) == 0 and _search_should_stop(st):
				return 0
			var snap: Dictionary = sim.make_move_fast(mv)
			var child_score: int = -_quiescence(sim, -beta, -alpha, qdepth - 1, st, ply + 1)
			var score: int = -child_score
			sim.unmake_move_fast(mv, snap)
			if st.aborted:
				return 0
			if score > best:
				best = score
			if score > alpha:
				alpha = score
			if alpha >= beta:
				break
		return best

	var stand_pat: int = _evaluate(sim)
	if stand_pat >= beta:
		return beta
	if stand_pat > alpha:
		alpha = stand_pat
	if qdepth <= 0:
		return alpha

	# Generate pseudo-legal tactical moves and verify legality only as we search them.
	var pseudo: Array[Dictionary] = sim.generate_pseudo_legal_moves(sim.turn)
	var tactical: Array[Dictionary] = []
	for mv: Dictionary in pseudo:
		if int(mv["captured"]) != ChessEngine.EMPTY or int(mv["promotion"]) != 0:
			tactical.append(mv)
	if tactical.is_empty():
		return alpha

	_order_moves(tactical, {})

	for mv: Dictionary in tactical:
		if (st.nodes & CHECK_NODE_MASK) == 0 and _search_should_stop(st):
			return 0
		var cap_val: int = 0
		var cap_piece: int = int(mv["captured"])
		if cap_piece != ChessEngine.EMPTY:
			cap_val = int(PIECE_VALUES[absi(cap_piece)])
		var prom_val: int = 0
		var prom_piece: int = int(mv["promotion"])
		if prom_piece != 0:
			prom_val = int(PIECE_VALUES[prom_piece])
		if stand_pat + cap_val + prom_val + 200 < alpha:
			continue

		var snap: Dictionary = sim.make_move_fast(mv)
		var mover_color: int = -sim.turn
		if sim.is_in_check(mover_color):
			sim.unmake_move_fast(mv, snap)
			continue
		var child_score: int = -_quiescence(sim, -beta, -alpha, qdepth - 1, st, ply + 1)
		var score: int = -child_score
		sim.unmake_move_fast(mv, snap)
		if st.aborted:
			return 0
		if score >= beta:
			return beta
		if score > alpha:
			alpha = score

	return alpha


func _order_moves(moves: Array[Dictionary], pv_move: Dictionary) -> void:
	var has_pv: bool = not pv_move.is_empty()
	var pv_from: int = int(pv_move.get("from", -1))
	var pv_to: int = int(pv_move.get("to", -1))

	moves.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
		return _move_order_score(a, has_pv, pv_from, pv_to) > _move_order_score(b, has_pv, pv_from, pv_to)
	)


func _move_order_score(mv: Dictionary, has_pv: bool, pv_from: int, pv_to: int) -> int:
	if has_pv and int(mv["from"]) == pv_from and int(mv["to"]) == pv_to:
		return 100000
	var s: int = 0
	var cap: int = int(mv["captured"])
	if cap != ChessEngine.EMPTY:
		var victim_val: int = int(PIECE_VALUES[absi(cap)])
		var attacker_val: int = int(PIECE_VALUES[absi(int(mv["piece"]))])
		s += 10000 + victim_val * 10 - attacker_val
	var prom: int = int(mv["promotion"])
	if prom != 0:
		s += 8000 + int(PIECE_VALUES[prom])
	if bool(mv["is_castle"]):
		s += 400
	return s


func _evaluate(sim: ChessEngine) -> int:
	var score: int = 0
	var white_bishops: int = 0
	var black_bishops: int = 0

	for sq in range(64):
		var p: int = sim.board[sq]
		if p == ChessEngine.EMPTY:
			continue
		var pt: int = absi(p)
		var val: int = int(PIECE_VALUES[pt])
		var pst_idx: int = sq if p > 0 else ((7 - (sq >> 3)) * 8 + (sq & 7))
		var pst_bonus: int = 0
		match pt:
			ChessEngine.PAWN:
				pst_bonus = PST_PAWN[pst_idx]
			ChessEngine.KNIGHT:
				pst_bonus = PST_KNIGHT[pst_idx]
			ChessEngine.BISHOP:
				pst_bonus = PST_BISHOP[pst_idx]
				if p > 0:
					white_bishops += 1
				else:
					black_bishops += 1
			ChessEngine.ROOK:
				pst_bonus = PST_ROOK[pst_idx]
			ChessEngine.QUEEN:
				pst_bonus = PST_QUEEN[pst_idx]
			ChessEngine.KING:
				pst_bonus = PST_KING_MID[pst_idx]

		if p > 0:
			score += val + pst_bonus
		else:
			score -= (val + pst_bonus)

	# Bishop pair bonus
	if white_bishops >= 2:
		score += 35
	if black_bishops >= 2:
		score -= 35

	return score * sim.turn
