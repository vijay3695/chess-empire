import { Chess, type Move, type PieceSymbol } from 'chess.js';
import type { AiRequest, AiResponse } from '../types';

const INF = 1_000_000;
const MATE = 900_000;

const VAL: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 335,
  r: 500,
  q: 900,
  k: 20_000,
};

// Piece-square tables indexed rank 8 -> rank 1 (matches chess.board() row 0..7)
const PST_P = [
   0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 32, 32, 20, 10, 10,
   5,  5, 10, 26, 26, 10,  5,  5,
   0,  0,  0, 22, 22,  0,  0,  0,
   5, -5,-10,  0,  0,-10, -5,  5,
   5, 10, 10,-20,-20, 10, 10,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
];
const PST_N = [
  -50,-40,-30,-30,-30,-30,-40,-50,
  -40,-20,  0,  0,  0,  0,-20,-40,
  -30,  0, 10, 15, 15, 10,  0,-30,
  -30,  5, 15, 22, 22, 15,  5,-30,
  -30,  0, 15, 22, 22, 15,  0,-30,
  -30,  5, 10, 15, 15, 10,  5,-30,
  -40,-20,  0,  5,  5,  0,-20,-40,
  -50,-40,-30,-30,-30,-30,-40,-50,
];
const PST_B = [
  -20,-10,-10,-10,-10,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5, 10, 10,  5,  0,-10,
  -10,  5,  5, 12, 12,  5,  5,-10,
  -10,  0, 10, 12, 12, 10,  0,-10,
  -10, 10, 10, 10, 10, 10, 10,-10,
  -10,  5,  0,  0,  0,  0,  5,-10,
  -20,-10,-10,-10,-10,-10,-10,-20,
];
const PST_R = [
   0,  0,  0,  0,  0,  0,  0,  0,
   5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
   0,  0,  0,  5,  5,  0,  0,  0,
];
const PST_Q = [
  -20,-10,-10, -5, -5,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5,  5,  5,  5,  0,-10,
   -5,  0,  5,  5,  5,  5,  0, -5,
    0,  0,  5,  5,  5,  5,  0, -5,
  -10,  5,  5,  5,  5,  5,  0,-10,
  -10,  0,  5,  0,  0,  0,  0,-10,
  -20,-10,-10, -5, -5,-10,-10,-20,
];
const PST_K = [
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -20,-30,-30,-40,-40,-30,-30,-20,
  -10,-20,-20,-20,-20,-20,-20,-10,
   20, 20,  0,  0,  0,  0, 20, 20,
   20, 30, 10,  0,  0, 10, 30, 20,
];

const PST: Record<PieceSymbol, number[]> = {
  p: PST_P, n: PST_N, b: PST_B, r: PST_R, q: PST_Q, k: PST_K,
};

function evaluate(chess: Chess): number {
  const board = chess.board();
  let score = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sq = board[r][c];
      if (!sq) continue;
      const idx = sq.color === 'w' ? r * 8 + c : (7 - r) * 8 + c;
      const v = VAL[sq.type] + PST[sq.type][idx];
      score += sq.color === 'w' ? v : -v;
    }
  }
  return chess.turn() === 'w' ? score : -score;
}

function orderScore(m: Move, pvKey: string): number {
  const key = m.from + m.to + (m.promotion ?? '');
  if (key === pvKey) return 1_000_000;
  let s = 0;
  if (m.captured) s += 10_000 + VAL[m.captured] * 10 - VAL[m.piece];
  if (m.promotion) s += 9_000 + VAL[m.promotion];
  if (m.san.includes('+')) s += 450;
  return s;
}

interface SearchCtx {
  deadline: number;
  nodes: number;
  aborted: boolean;
}

function checkAbort(ctx: SearchCtx): boolean {
  if ((ctx.nodes & 127) === 0 && performance.now() >= ctx.deadline) {
    ctx.aborted = true;
  }
  return ctx.aborted;
}

function quiesce(chess: Chess, alpha: number, beta: number, qdepth: number, ctx: SearchCtx): number {
  ctx.nodes++;
  if (checkAbort(ctx)) return 0;

  if (chess.isCheckmate()) return -MATE;
  if (chess.isDraw()) return 0;

  const standPat = evaluate(chess);
  if (standPat >= beta) return beta;
  if (standPat > alpha) alpha = standPat;
  if (qdepth <= 0) return alpha;

  const caps = chess.moves({ verbose: true }).filter((m) => m.captured || m.promotion);
  caps.sort((a, b) => orderScore(b, '') - orderScore(a, ''));

  for (const m of caps) {
    if (checkAbort(ctx)) return 0;
    const gain = (m.captured ? VAL[m.captured] : 0) + (m.promotion ? VAL[m.promotion] : 0);
    if (standPat + gain + 180 < alpha) continue;
    chess.move(m);
    const sc = -quiesce(chess, -beta, -alpha, qdepth - 1, ctx);
    chess.undo();
    if (ctx.aborted) return 0;
    if (sc >= beta) return beta;
    if (sc > alpha) alpha = sc;
  }
  return alpha;
}

function negamax(chess: Chess, depth: number, alpha: number, beta: number, ply: number, useQ: boolean, ctx: SearchCtx): number {
  ctx.nodes++;
  if (checkAbort(ctx)) return 0;

  if (chess.isCheckmate()) return -MATE + ply;
  if (chess.isDraw()) return 0;
  if (depth <= 0) {
    return useQ ? quiesce(chess, alpha, beta, 2, ctx) : evaluate(chess);
  }

  const moves = chess.moves({ verbose: true });
  moves.sort((a, b) => orderScore(b, '') - orderScore(a, ''));

  let best = -INF;
  for (const m of moves) {
    chess.move(m);
    const sc = -negamax(chess, depth - 1, -beta, -alpha, ply + 1, useQ, ctx);
    chess.undo();
    if (ctx.aborted) return 0;
    if (sc > best) best = sc;
    if (sc > alpha) alpha = sc;
    if (alpha >= beta) break;
  }
  return best;
}

function chooseBestMove(req: AiRequest): AiResponse {
  const chess = new Chess(req.fen);
  const moves = chess.moves({ verbose: true });
  if (moves.length === 0) return { id: req.id, from: '', to: '' };
  if (moves.length === 1) {
    return { id: req.id, from: moves[0].from, to: moves[0].to, promotion: moves[0].promotion };
  }

  // Beginner: quick variety
  if (req.difficulty === 0) {
    const scored = moves.map((m) => {
      chess.move(m);
      const s = -evaluate(chess) + (Math.random() - 0.5) * 320;
      chess.undo();
      return { m, s };
    });
    scored.sort((a, b) => b.s - a.s);
    const pick = scored[Math.floor(Math.random() * Math.min(4, scored.length))].m;
    return { id: req.id, from: pick.from, to: pick.to, promotion: pick.promotion };
  }

  const maxDepth = req.difficulty === 1 ? 2 : req.difficulty === 2 ? 3 : 4;
  const budgetMs = req.difficulty === 1 ? 550 : req.difficulty === 2 ? 1200 : 2200;
  const useQ = req.difficulty >= 2;
  const ctx: SearchCtx = { deadline: performance.now() + budgetMs, nodes: 0, aborted: false };

  let bestMove = moves[0];
  let pvKey = '';

  // Shuffle lightly before iterative deepening
  for (let i = moves.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [moves[i], moves[j]] = [moves[j], moves[i]];
  }

  for (let depth = 1; depth <= maxDepth; depth++) {
    ctx.aborted = false;
    moves.sort((a, b) => orderScore(b, pvKey) - orderScore(a, pvKey));
    let alpha = -INF;
    const beta = INF;
    let curBest = moves[0];
    let curScore = -INF;
    let done = 0;

    for (const m of moves) {
      if (performance.now() >= ctx.deadline) {
        ctx.aborted = true;
        break;
      }
      chess.move(m);
      const sc = -negamax(chess, depth - 1, -beta, -alpha, 1, useQ, ctx);
      chess.undo();
      if (ctx.aborted) break;
      done++;
      if (sc > curScore) {
        curScore = sc;
        curBest = m;
      }
      if (sc > alpha) alpha = sc;
    }

    if (!ctx.aborted && done === moves.length) {
      bestMove = curBest;
      pvKey = curBest.from + curBest.to + (curBest.promotion ?? '');
      if (curScore >= MATE - 50) break;
    } else {
      break;
    }
  }

  return {
    id: req.id,
    from: bestMove.from,
    to: bestMove.to,
    promotion: bestMove.promotion,
  };
}

const workerScope = globalThis as unknown as {
  postMessage(msg: AiResponse): void;
  addEventListener(type: 'message', handler: (ev: MessageEvent<AiRequest>) => void): void;
};

workerScope.addEventListener('message', (ev) => {
  const res = chooseBestMove(ev.data);
  workerScope.postMessage(res);
});
