import './styles.css';
import * as THREE from 'three';
import { Chess, type Move, type Square } from 'chess.js';
import type {
  AiRequest,
  AiResponse,
  CameraPreset,
  GameConfig,
  MoveRecord,
  PieceColor,
  PieceType,
} from './types';
import { AudioEngine } from './audio';
import { squareToWorld, TempleBoard, worldToSquare } from './board';
import { CameraRig } from './cameraRig';
import { CombatDirector } from './combat';
import { FxSystem } from './fx';
import { PieceMaterials } from './materials';
import { PieceModelLibrary, type PieceRig } from './pieceRig';
import { UiController } from './ui';

function getEnPassantCaptureSquare(move: Move): string {
  return move.to[0] + move.from[1];
}

function getCastlingRookSquares(move: Move): { from: string; to: string } | null {
  if (move.flags.includes('k')) {
    return move.color === 'w' ? { from: 'h1', to: 'f1' } : { from: 'h8', to: 'f8' };
  }
  if (move.flags.includes('q')) {
    return move.color === 'w' ? { from: 'a1', to: 'd1' } : { from: 'a8', to: 'd8' };
  }
  return null;
}

class GraniteEmpireGame {
  private readonly canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly texLoader = new THREE.TextureLoader();
  private readonly board: TempleBoard;
  private readonly materials: PieceMaterials;
  private readonly lib = new PieceModelLibrary();
  private readonly audio = new AudioEngine();
  private readonly camRig: CameraRig;
  private readonly fx: FxSystem;
  private readonly combat: CombatDirector;
  private readonly ui: UiController;

  private readonly pieceGroup = new THREE.Group();
  private readonly rigs = new Map<string, PieceRig>();
  private allRigs: PieceRig[] = [];

  private chess = new Chess();
  private history: MoveRecord[] = [];
  private config: GameConfig;
  private gameOver = false;
  private animating = false;
  private muted = false;

  private selectedSq: string | null = null;
  private selectedRig: PieceRig | null = null;
  private legalFromSelected: Move[] = [];
  private raycaster = new THREE.Raycaster();
  private boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private planeHit = new THREE.Vector3();
  private pointerDownPos = new THREE.Vector2();
  private pointerNdc = new THREE.Vector2();
  private activePointers = new Set<number>();
  private multiTouchUsed = false;

  private aiWorker: Worker | null = null;
  private aiReqId = 0;
  private aiThinking = false;

  private replaying = false;
  private replayPaused = false;
  private replayToken = 0;
  private replayBackup: { moves: MoveRecord[]; gameOver: boolean } | null = null;

  private lastTime = 0;
  private rafId = 0;

  constructor() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.88;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera = new THREE.PerspectiveCamera(44, w / Math.max(1, h), 0.2, 180);

    this.materials = new PieceMaterials(this.texLoader);
    this.board = new TempleBoard(this.scene, this.renderer, this.texLoader);
    this.scene.add(this.pieceGroup);

    this.camRig = new CameraRig(this.camera, this.canvas);
    this.fx = new FxSystem(this.scene);
    this.combat = new CombatDirector(this.fx, this.audio, this.camRig, (color) =>
      this.materials.getSharedSpearMaterials(color)
    );

    this.ui = new UiController({
      onStartNewGame: (cfg) => this.startNewGame(cfg),
      onConfigLiveChange: (cfg) => this.applyLiveConfig(cfg),
      onCameraSelect: (preset: CameraPreset) => this.camRig.applyPreset(preset, this.getCameraSide(), false),
      onResign: () => this.resignGame(),
      onUndo: () => this.undoMove(),
      onCycleCamera: () => this.camRig.cyclePreset(),
      onToggleMute: () => this.toggleMute(),
      onReplayStart: () => void this.startReplay(),
      onReplayTogglePause: () => {
        this.replayPaused = !this.replayPaused;
        return this.replayPaused;
      },
      onReplayExit: () => this.exitReplay(),
    });
    this.config = this.ui.readConfig();
    this.applyLiveConfig(this.config);

    // Safe Web Worker creation with main-thread fallback if a mobile WebView blocks module workers
    try {
      this.aiWorker = new Worker(new URL('./workers/ai.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.aiWorker.onmessage = (ev: MessageEvent<AiResponse>) => {
        void this.handleAiResponse(ev.data);
      };
      this.aiWorker.onerror = () => {
        this.aiWorker = null;
      };
    } catch {
      this.aiWorker = null;
    }

    window.addEventListener('error', (ev) => {
      this.ui.showBanner(`Error: ${ev.message}`, 'error', 6000);
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const msg = ev.reason instanceof Error ? ev.reason.message : String(ev.reason);
      this.ui.showBanner(`Error: ${msg}`, 'error', 6000);
    });

    window.addEventListener('resize', this.onResize);
    this.canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);

    void this.boot();
  }

  private getCameraSide(): PieceColor {
    if (!this.config.vsAi && this.config.autoFlip) return this.chess.turn();
    return this.config.playerColor;
  }

  private async boot(): Promise<void> {
    try {
      this.ui.setLoading(12, 'Preparing Chola & Pandiyan armies…');
      await Promise.all([
        this.lib.loadAll((pct, label) => this.ui.setLoading(15 + pct * 0.8, label)),
        this.audio.preload(),
      ]);
      this.rebuildBoardPieces();
      this.camRig.applyPreset('tactical', this.getCameraSide(), true);
      this.ui.setLoading(100, 'Ready!', true);
      this.syncHud();
      this.ui.showBanner('Battle ready — tap a piece to move', 'info', 2600);
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.loop);

      // Immediately let AI open if user saved side = Pandiyan (Black)
      if (this.config.vsAi && this.chess.turn() !== this.config.playerColor) {
        this.requestAiMove();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.ui.setLoading(100, `Failed to load assets: ${msg}`, false);
    }
  }

  private onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.applyPixelRatio();
  };

  private applyPixelRatio(): void {
    const cap = this.config.quality === 0 ? 1 : this.config.quality === 1 ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));
  }

  private applyLiveConfig(cfg: GameConfig): void {
    this.config = cfg;
    this.board.setQuality(cfg.quality);
    this.applyPixelRatio();
    this.audio.setSettings(cfg.masterVolume, this.muted, cfg.musicEnabled);
  }

  private toggleMute(): boolean {
    this.muted = !this.muted;
    this.audio.setSettings(this.config.masterVolume, this.muted, this.config.musicEnabled);
    return this.muted;
  }

  private tagPieceMeshes(rig: PieceRig): void {
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData.pieceSquare = rig.square;
      }
    });
  }

  private setSelectedSquare(sq: string | null, moves: Move[]): void {
    // Gently drop previous lifted piece
    if (this.selectedRig && this.selectedRig.alive && !this.selectedRig.busy) {
      this.selectedRig.root.position.y = 0;
    }
    this.selectedSq = sq;
    this.legalFromSelected = moves;
    this.selectedRig = sq ? (this.rigs.get(sq) ?? null) : null;
    if (this.selectedRig && this.selectedRig.alive && !this.selectedRig.busy) {
      this.selectedRig.root.position.y = 0.28;
    }
    this.refreshBoardMarkers();
  }

  private clearAllPieces(): void {
    for (const r of this.allRigs) {
      r.clearEmbedded();
      r.root.removeFromParent();
    }
    this.allRigs = [];
    this.rigs.clear();
    this.selectedRig = null;
  }

  private rebuildBoardPieces(): void {
    this.clearAllPieces();
    const b = this.chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = b[r][c];
        if (!cell) continue;
        const sq = String.fromCharCode(97 + c) + String(8 - r);
        const rig = this.lib.spawn(cell.color, cell.type, sq, this.materials);
        rig.root.position.copy(squareToWorld(sq));
        this.tagPieceMeshes(rig);
        this.pieceGroup.add(rig.root);
        this.rigs.set(sq, rig);
        this.allRigs.push(rig);
      }
    }
    this.refreshBoardMarkers();
  }

  private refreshBoardMarkers(): void {
    const last = this.history[this.history.length - 1];
    this.board.setLastMove(last?.from ?? null, last?.to ?? null);

    if (this.chess.inCheck()) {
      const kSq = this.findKingSquare(this.chess.turn());
      this.board.setCheck(kSq);
    } else {
      this.board.setCheck(null);
    }

    if (this.selectedSq) {
      this.board.showSelection(
        this.selectedSq,
        this.legalFromSelected.map((m) => ({
          to: m.to,
          capture: Boolean(m.captured),
        }))
      );
    } else {
      this.board.showSelection(null, []);
    }
  }

  private findKingSquare(color: PieceColor): string | null {
    const b = this.chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = b[r][c];
        if (cell && cell.color === color && cell.type === 'k') {
          return String.fromCharCode(97 + c) + String(8 - r);
        }
      }
    }
    return null;
  }

  private syncHud(): void {
    const capW: PieceType[] = [];
    const capB: PieceType[] = [];
    for (const m of this.history) {
      if (!m.captured) continue;
      if (m.color === 'w') capW.push(m.captured);
      else capB.push(m.captured);
    }
    this.ui.setCaptured(capW, capB);
    this.ui.setTurn(this.chess.turn(), this.aiThinking);
    this.ui.setUndoEnabled(this.history.length > 0 && !this.replaying);
    this.ui.setMenuActionsEnabled(!this.gameOver, this.history.length > 0);
    const last = this.history[this.history.length - 1];
    this.ui.setTicker(last ? `${this.history.length}. ${last.san}` : 'Ready');
  }

  private cancelPendingWork(): void {
    this.aiReqId++;
    this.aiThinking = false;
    this.replayToken++;
    this.replaying = false;
    this.replayPaused = false;
    this.ui.setReplayState(false, 0, 0);
    this.combat.cancelAll();
    this.fx.clearBattleFx();
    this.animating = false;
    this.setSelectedSquare(null, []);
  }

  private startNewGame(cfg: GameConfig): void {
    this.audio.unlock();
    this.cancelPendingWork();
    this.applyLiveConfig(cfg);
    this.chess.reset();
    this.history = [];
    this.gameOver = false;
    this.ui.hideGameOver();
    this.ui.hideSettings();
    this.audio.play('click', 0.65, 0.03);
    this.audio.playBattleMusic();
    this.rebuildBoardPieces();
    this.camRig.applyPreset(this.camRig.getPreset(), this.getCameraSide(), false);
    this.syncHud();

    if (cfg.vsAi && cfg.playerColor === 'b') {
      this.requestAiMove();
    }
  }

  private resignGame(): void {
    if (this.gameOver) return;
    this.cancelPendingWork();
    this.gameOver = true;
    const loser = this.config.vsAi ? this.config.playerColor : this.chess.turn();
    const winner = loser === 'w' ? 'Pandiyan' : 'Chola';
    this.ui.showGameOver('Resigned', `${winner} claims victory.`, this.history.length > 0, this.history.length > 0);
    this.syncHud();
  }

  /**
   * Undo works cleanly in ALL states — including Draw, Checkmate, Resign, and vs AI!
   */
  private undoMove(): void {
    if (this.history.length === 0) return;
    this.audio.unlock();
    this.audio.play('click', 0.6, 0.04);
    this.cancelPendingWork();
    this.ui.hideGameOver();

    const popTwo = this.config.vsAi && this.chess.turn() === this.config.playerColor && this.history.length >= 2;
    const plies = popTwo ? 2 : 1;
    for (let i = 0; i < plies; i++) {
      if (this.chess.undo()) {
        this.history.pop();
      }
    }

    this.gameOver = false;
    this.audio.playBattleMusic();
    this.rebuildBoardPieces();
    this.camRig.restoreAfterAction();
    this.syncHud();
    this.ui.showBanner('Move undone', 'info', 1400);

    if (this.config.vsAi && this.chess.turn() !== this.config.playerColor && !this.gameOver) {
      this.requestAiMove();
    }
  }

  private runFallbackAi(reqId: number): void {
    window.setTimeout(() => {
      if (reqId !== this.aiReqId || this.gameOver || this.replaying) return;
      const moves = this.chess.moves({ verbose: true });
      if (moves.length === 0) return;
      const caps = moves.filter((m) => m.captured);
      const pool = caps.length > 0 ? caps : moves;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      void this.handleAiResponse({ id: reqId, from: pick.from, to: pick.to, promotion: pick.promotion });
    }, 280);
  }

  private requestAiMove(): void {
    if (!this.config.vsAi || this.gameOver || this.replaying) return;
    if (this.chess.turn() === this.config.playerColor) return;
    const reqId = ++this.aiReqId;
    this.aiThinking = true;
    this.syncHud();

    if (this.aiWorker) {
      const req: AiRequest = {
        id: reqId,
        fen: this.chess.fen(),
        difficulty: this.config.difficulty,
      };
      this.aiWorker.postMessage(req);
    } else {
      this.runFallbackAi(reqId);
    }
  }

  private async handleAiResponse(res: AiResponse): Promise<void> {
    if (res.id !== this.aiReqId || this.gameOver || this.replaying || !res.from || !res.to) {
      return;
    }
    this.aiThinking = false;
    await this.executeMove(res.from, res.to, res.promotion ?? 'q', false);
  }

  private pickSquare(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1. Check sculpted 3D pieces first (walks parent chain cleanly)
    const pieceHits = this.raycaster.intersectObjects(this.pieceGroup.children, true);
    for (const hit of pieceHits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        const sq = cur.userData.pieceSquare as string | undefined;
        if (sq && this.rigs.get(sq)?.alive) return sq;
        cur = cur.parent;
      }
    }

    // 2. Check board tile meshes
    const tileHits = this.raycaster.intersectObjects(this.board.tileMeshes, false);
    if (tileHits.length > 0) {
      return (tileHits[0].object.userData.square as string | undefined) ?? null;
    }

    // 3. Fallback: intersect infinite y=0 board plane so seam taps on mobile never miss!
    if (this.raycaster.ray.intersectPlane(this.boardPlane, this.planeHit)) {
      return worldToSquare(this.planeHit);
    }
    return null;
  }

  private onPointerDown = (ev: PointerEvent): void => {
    this.audio.unlock();
    this.activePointers.add(ev.pointerId);
    if (this.activePointers.size > 1) {
      this.multiTouchUsed = true;
      return;
    }
    this.multiTouchUsed = false;
    this.pointerDownPos.set(ev.clientX, ev.clientY);
  };

  private onPointerCancel = (ev: PointerEvent): void => {
    this.activePointers.delete(ev.pointerId);
    if (this.activePointers.size === 0) this.multiTouchUsed = false;
  };

  private onPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerType !== 'mouse' || this.animating || this.gameOver || this.replaying) {
      this.board.setHover(null);
      return;
    }
    this.board.setHover(this.pickSquare(ev.clientX, ev.clientY));
  };

  private onPointerUp = (ev: PointerEvent): void => {
    this.activePointers.delete(ev.pointerId);
    const wasMulti = this.multiTouchUsed;
    if (this.activePointers.size === 0) this.multiTouchUsed = false;
    if (wasMulti) return;

    // Only filter mouse button — touch pointerup can report button === -1 on mobile WebKit/WebView!
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;

    const slop = ev.pointerType === 'mouse' ? 10 : 22;
    if (this.pointerDownPos.distanceTo(new THREE.Vector2(ev.clientX, ev.clientY)) > slop) return;
    if (this.gameOver || this.animating || this.aiThinking || this.replaying) return;
    if (this.config.vsAi && this.chess.turn() !== this.config.playerColor) return;

    const sq = this.pickSquare(ev.clientX, ev.clientY);
    if (!sq) {
      this.setSelectedSquare(null, []);
      return;
    }

    const matchMoves = this.legalFromSelected.filter((m) => m.to === sq);
    if (matchMoves.length > 0 && this.selectedSq) {
      const fromSq = this.selectedSq;
      const isPromo = matchMoves.some((m) => Boolean(m.promotion));
      if (isPromo) {
        void (async () => {
          const choice = await this.ui.promptPromotion();
          if (!choice) return;
          await this.executeMove(fromSq, sq, choice, false);
        })();
      } else {
        void this.executeMove(fromSq, sq, undefined, false);
      }
      return;
    }

    const cell = this.chess.get(sq as Square);
    if (cell && cell.color === this.chess.turn()) {
      this.audio.play('click', 0.48, 0.08);
      this.setSelectedSquare(sq, this.chess.moves({ square: sq as Square, verbose: true }));
    } else {
      this.setSelectedSquare(null, []);
    }
  };

  private async executeMove(
    from: string,
    to: string,
    promotion: PieceType | undefined,
    fastReplay: boolean
  ): Promise<void> {
    let move: Move;
    try {
      move = this.chess.move({ from, to, promotion });
    } catch {
      return;
    }

    const gen = this.combat.getGeneration();
    this.animating = true;
    this.setSelectedSquare(null, []);

    this.history.push({
      from: move.from,
      to: move.to,
      san: move.san,
      color: move.color,
      piece: move.piece,
      captured: move.captured,
      promotion: move.promotion,
      flags: move.flags,
    });
    this.syncHud();
    this.refreshBoardMarkers();

    const attacker = this.rigs.get(move.from);
    const targetWorld = squareToWorld(move.to);
    const captureSq = move.flags.includes('e') ? getEnPassantCaptureSquare(move) : move.to;
    const victim = move.captured ? this.rigs.get(captureSq) : undefined;

    if (attacker) {
      attacker.root.position.y = 0;
      this.rigs.delete(move.from);
      if (victim) this.rigs.delete(captureSq);
      attacker.square = move.to;
      this.tagPieceMeshes(attacker);
      this.rigs.set(move.to, attacker);

      if (victim && !fastReplay) {
        await this.combat.playCapture(
          attacker,
          victim,
          targetWorld,
          this.config.cinematic,
          this.allRigs
        );
        victim.root.removeFromParent();
        this.allRigs = this.allRigs.filter((r) => r !== victim);
      } else {
        if (victim) {
          victim.alive = false;
          victim.root.removeFromParent();
          this.allRigs = this.allRigs.filter((r) => r !== victim);
          this.fx.spawnBlood(targetWorld.clone().add(new THREE.Vector3(0, 1.0, 0)), new THREE.Vector3(0, 0.3, 1), false);
          this.audio.playImpact(false);
        }
        await this.combat.animateMove(attacker, targetWorld, fastReplay);
      }
    }

    if (this.combat.getGeneration() !== gen) return;

    const castle = getCastlingRookSquares(move);
    if (castle) {
      const rook = this.rigs.get(castle.from);
      if (rook) {
        this.rigs.delete(castle.from);
        rook.square = castle.to;
        this.tagPieceMeshes(rook);
        this.rigs.set(castle.to, rook);
        await this.combat.animateMove(rook, squareToWorld(castle.to), fastReplay);
      }
    }

    if (this.combat.getGeneration() !== gen) return;

    if (move.promotion) {
      const oldPawn = this.rigs.get(move.to);
      if (oldPawn) {
        oldPawn.root.removeFromParent();
        this.allRigs = this.allRigs.filter((r) => r !== oldPawn);
      }
      const promoted = this.lib.spawn(move.color, move.promotion, move.to, this.materials);
      promoted.root.position.copy(targetWorld);
      this.tagPieceMeshes(promoted);
      this.pieceGroup.add(promoted.root);
      this.rigs.set(move.to, promoted);
      this.allRigs.push(promoted);
      this.fx.spawnShockwave(targetWorld, true, true);
      if (!fastReplay) this.audio.play('promote', 0.8, 0.02);
    }

    this.animating = false;
    this.refreshBoardMarkers();
    this.syncHud();

    if (fastReplay) return;

    if (!this.config.vsAi && this.config.autoFlip) {
      this.camRig.applyPreset(this.camRig.getPreset(), this.chess.turn(), false);
    }

    if (this.chess.isCheckmate()) {
      this.gameOver = true;
      const loserColor = this.chess.turn();
      const kSq = this.findKingSquare(loserColor);
      const loserKing = kSq ? this.rigs.get(kSq) : undefined;
      this.ui.showBanner('CHECKMATE!', 'win', 3800);
      if (loserKing) {
        this.animating = true;
        await this.combat.playCheckmateSequence(loserKing, move.color, this.allRigs);
        this.animating = false;
      }
      if (this.combat.getGeneration() !== gen) return;
      const winnerName = move.color === 'w' ? 'Chola Empire' : 'Pandiyan Empire';
      this.ui.showGameOver('Checkmate!', `${winnerName} claims the temple throne.`, true, true);
      this.syncHud();
      return;
    }

    if (this.chess.isDraw()) {
      this.gameOver = true;
      let reason = 'Game drawn.';
      if (this.chess.isStalemate()) reason = 'Stalemate — no legal moves remain.';
      else if (this.chess.isThreefoldRepetition()) reason = 'Draw by threefold repetition.';
      else if (this.chess.isInsufficientMaterial()) reason = 'Draw by insufficient material.';
      this.ui.showBanner('DRAW', 'info', 3000);
      this.ui.showGameOver('Draw', reason, true, true);
      this.syncHud();
      return;
    }

    if (this.chess.inCheck()) {
      this.audio.play('check', 0.72, 0.04);
      this.ui.showBanner('Check!', 'check', 1800);
    }

    if (this.config.vsAi && this.chess.turn() !== this.config.playerColor) {
      this.requestAiMove();
    }
  }

  private async startReplay(): Promise<void> {
    if (this.history.length === 0) return;
    const savedMoves = [...this.history];
    const wasGameOver = this.gameOver;
    this.cancelPendingWork();
    this.replayBackup = { moves: savedMoves, gameOver: wasGameOver };
    const token = ++this.replayToken;
    this.replaying = true;
    this.replayPaused = false;
    this.ui.hideGameOver();
    this.ui.setReplayState(true, 0, savedMoves.length, false);

    this.chess.reset();
    this.history = [];
    this.rebuildBoardPieces();
    this.camRig.applyPreset(this.camRig.getPreset(), this.getCameraSide(), false);

    for (let i = 0; i < savedMoves.length; i++) {
      while (this.replayPaused && this.replayToken === token) {
        await new Promise((r) => window.setTimeout(r, 100));
      }
      if (this.replayToken !== token) return;
      const m = savedMoves[i];
      await this.executeMove(m.from, m.to, m.promotion, true);
      if (this.replayToken !== token) return;
      this.ui.setReplayState(true, i + 1, savedMoves.length, this.replayPaused);
      await new Promise((r) => window.setTimeout(r, 260));
    }

    if (this.replayToken === token) {
      this.replaying = false;
      this.replayBackup = null;
      this.ui.setReplayState(false, savedMoves.length, savedMoves.length);
      this.ui.showGameOver('Replay Complete', 'Review finished.', true, true);
      this.syncHud();
    }
  }

  private exitReplay(): void {
    const backup = this.replayBackup;
    this.replayBackup = null;
    this.cancelPendingWork();
    if (backup) {
      this.chess.reset();
      this.history = [];
      for (const m of backup.moves) {
        try {
          const mv = this.chess.move({ from: m.from, to: m.to, promotion: m.promotion });
          this.history.push({
            from: mv.from,
            to: mv.to,
            san: mv.san,
            color: mv.color,
            piece: mv.piece,
            captured: mv.captured,
            promotion: mv.promotion,
            flags: mv.flags,
          });
        } catch {
          break;
        }
      }
      this.gameOver = backup.gameOver;
    }
    this.rebuildBoardPieces();
    this.syncHud();
    if (this.gameOver) {
      this.ui.showGameOver('Battle Ended', 'Resume review or start a new game.', this.history.length > 0, this.history.length > 0);
    }
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.combat.update(dt);
    const frozen = this.combat.isHitStopped();
    this.fx.update(frozen ? dt * 0.25 : dt);
    this.board.update(dt, this.camera.position.z);
    this.camRig.update(dt);
    if (!frozen) {
      for (let i = 0; i < this.allRigs.length; i++) {
        this.allRigs[i].updateIdle(dt);
      }
    }
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.aiWorker?.terminate();
  }
}

const game = new GraniteEmpireGame();
(window as unknown as { __pt?: unknown }).__pt = {
  setCam: (px: number, py: number, pz: number, tx: number, ty: number, tz: number) => {
    const g = game as unknown as {
      camera: THREE.PerspectiveCamera;
      camRig: { controls: { target: THREE.Vector3; update: () => void }; applyPreset: (...a: unknown[]) => void };
    };
    g.camRig.controls.target.set(tx, ty, tz);
    g.camera.position.set(px, py, pz);
    (g.camRig as unknown as { goalPos: unknown; goalTarget: unknown }).goalPos = null;
    (g.camRig as unknown as { goalPos: unknown; goalTarget: unknown }).goalTarget = null;
    g.camRig.controls.update();
  },
  setPvp: () => {
    const g = game as unknown as { config: { vsAi: boolean }; aiReqId: number; aiThinking: boolean };
    g.config.vsAi = false;
    g.aiReqId++;
    g.aiThinking = false;
  },
  move: (from: string, to: string) => {
    const g = game as unknown as { executeMove: (f: string, t: string, p?: undefined, fast?: boolean) => Promise<void> };
    return g.executeMove(from, to, undefined, false);
  },
  spawnBloodTest: (x: number, z: number) => {
    const g = game as unknown as { fx: { spawnBlood: (p: THREE.Vector3, d: THREE.Vector3, h: boolean) => void } };
    g.fx.spawnBlood(new THREE.Vector3(x, 1.15, z), new THREE.Vector3(0.45, 0.2, -0.88), true);
  },
  status: () => {
    const g = game as unknown as { chess: { fen: () => string; turn: () => string }; allRigs: unknown[]; animating: boolean };
    return { fen: g.chess.fen(), turn: g.chess.turn(), pieces: g.allRigs.length, animating: g.animating };
  },
};
window.addEventListener('beforeunload', () => game.dispose());
