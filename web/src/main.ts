import './styles.css';
import * as THREE from 'three';
import { Chess, type Move, type Square } from 'chess.js';
import type {
  AiRequest,
  AiResponse,
  CameraPreset,
  GameConfig,
  LiveConfig,
  MoveRecord,
  PieceColor,
  PieceType,
} from './types';
import { AudioEngine } from './audio';
import { squareToWorld, TempleBoard, worldToSquare } from './board';
import { CameraRig } from './cameraRig';
import { CombatDirector, type KnightRoute } from './combat';
import { CorpseSystem } from './corpses';
import { FxSystem } from './fx';
import { PieceMaterials } from './materials';
import { PieceModelLibrary, type PieceRig } from './pieceRig';
import { hashSeed } from './seededRng';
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
  private readonly corpses: CorpseSystem;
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
  private aiTimeout: number | null = null;
  private aiFallbackPending = -1;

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
    this.corpses = new CorpseSystem(this.scene, this.fx, this.lib, this.materials);
    this.combat = new CombatDirector(this.fx, this.audio, this.camRig, (color) =>
      this.materials.getSharedSpearMaterials(color)
    );

    this.ui = new UiController({
      onStartNewGame: (cfg) => this.startNewGame(cfg),
      onConfigLiveChange: (live) => this.applyLiveConfig(live),
      onCameraSelect: (preset) => this.applyCameraPreset(preset, false),
      onResign: () => this.resignGame(),
      onUndo: () => this.undoMove(),
      onCycleCamera: () => {
        const preset = this.camRig.cyclePreset();
        this.config = { ...this.config, cameraPreset: preset };
        return preset;
      },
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
      const worker = new Worker(new URL('./workers/ai.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.aiWorker = worker;
      worker.onmessage = (ev: MessageEvent<AiResponse>) => {
        void this.handleAiResponse(ev.data);
      };
      worker.onerror = () => this.handleAiWorkerFailure();
      worker.onmessageerror = () => this.handleAiWorkerFailure();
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
      this.applyCameraPreset(this.config.cameraPreset, true);
      this.ui.syncCameraLabel(this.camRig.getPreset());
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

  /** Apply ONLY live-tunable fields; match-defining settings require New Battle. */
  private applyLiveConfig(cfg: LiveConfig): void {
    this.config = {
      ...this.config,
      quality: cfg.quality,
      cinematic: cfg.cinematic,
      autoFlip: cfg.autoFlip,
      musicEnabled: cfg.musicEnabled,
      masterVolume: cfg.masterVolume,
    };
    this.board.setQuality(cfg.quality);
    this.applyPixelRatio();
    this.audio.setSettings(cfg.masterVolume, this.muted, cfg.musicEnabled);
  }

  private applyCameraPreset(preset: CameraPreset, immediate = false): void {
    this.camRig.applyPreset(preset, this.getCameraSide(), immediate);
    this.config = { ...this.config, cameraPreset: this.camRig.getPreset() };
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
    this.ui.setMenuActionsEnabled(!this.gameOver || this.replaying, this.history.length > 0 && !this.replaying);
    const last = this.history[this.history.length - 1];
    this.ui.setTicker(last ? `${this.history.length}. ${last.san}` : 'Ready');
  }

  private clearAiTimeout(): void {
    if (this.aiTimeout !== null) {
      window.clearTimeout(this.aiTimeout);
      this.aiTimeout = null;
    }
  }

  private cancelPendingWork(): void {
    this.aiReqId++;
    this.aiFallbackPending = -1;
    this.clearAiTimeout();
    this.aiThinking = false;
    this.replayToken++;
    this.replaying = false;
    this.replayPaused = false;
    this.replayBackup = null;
    this.ui.setReplayState(false, 0, 0);
    this.combat.cancelAll();
    this.fx.clearBattleFx();
    this.corpses.clear();
    this.camRig.restoreAfterAction();
    this.animating = false;
    this.setSelectedSquare(null, []);
  }

  private startNewGame(cfg: GameConfig): void {
    this.audio.unlock();
    this.cancelPendingWork();
    // New Battle commits the full match config (mode/color/difficulty/camera) + live settings
    this.config = {
      quality: cfg.quality,
      cinematic: cfg.cinematic,
      autoFlip: cfg.autoFlip,
      musicEnabled: cfg.musicEnabled,
      masterVolume: cfg.masterVolume,
      vsAi: cfg.vsAi,
      playerColor: cfg.playerColor,
      difficulty: cfg.difficulty,
      cameraPreset: cfg.cameraPreset,
    };
    this.applyLiveConfig(this.config);
    this.chess.reset();
    this.history = [];
    this.gameOver = false;
    this.ui.hideGameOver();
    this.ui.hideSettings();
    this.audio.play('click', 0.65, 0.03);
    this.audio.playBattleMusic();
    this.rebuildBoardPieces();
    this.applyCameraPreset(this.config.cameraPreset, false);
    this.ui.syncCameraLabel(this.camRig.getPreset());
    this.syncHud();

    if (this.config.vsAi && this.chess.turn() !== this.config.playerColor) {
      this.requestAiMove();
    }
  }

  private resignGame(): void {
    if (this.gameOver && !this.replaying) return;
    const backup = this.replayBackup;
    const midReplay = this.replaying || backup !== null;
    this.replayBackup = null;
    this.cancelPendingWork();
    // Resigning mid-replay: recover the real pre-replay position first, then end that game.
    if (midReplay && backup) {
      this.restoreChessFromBackup(backup);
    }
    this.gameOver = true;
    const loser = this.config.vsAi ? this.config.playerColor : this.chess.turn();
    const winner = loser === 'w' ? 'Pandiyan' : 'Chola';
    this.audio.play('click', 0.65, 0.03);
    this.ui.hideSettings();
    this.ui.hideGameOver();
    // Fresh rigs, reset weapons/poses, restored camera, no stale replay backup
    this.rebuildBoardPieces();
    this.applyCameraPreset(this.config.cameraPreset, false);
    this.ui.syncCameraLabel(this.camRig.getPreset());
    this.ui.showGameOver('Resigned', `${winner} claims victory.`, this.history.length > 0, this.history.length > 0);
    this.syncHud();
  }

  /** Rebuild chess.js state + recorded history from a replay backup without touching rigs yet. */
  private restoreChessFromBackup(backup: { moves: MoveRecord[]; gameOver: boolean }): void {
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

  /** Restore the pre-replay board, HUD, camera and pending AI turn after leaving replay. */
  private restoreReplayBackup(
    backup: { moves: MoveRecord[]; gameOver: boolean },
    resumeAi = true
  ): void {
    this.restoreChessFromBackup(backup);
    this.ui.hideGameOver();
    // Wipe any replay-only FX/blood/corpses so the restored board is pristine.
    this.fx.clearBattleFx();
    this.corpses.clear();
    this.camRig.restoreAfterAction();
    this.setSelectedSquare(null, []);
    this.rebuildBoardPieces();
    this.applyCameraPreset(this.config.cameraPreset, false);
    this.ui.syncCameraLabel(this.camRig.getPreset());
    this.syncHud();
    if (resumeAi && !this.gameOver && this.config.vsAi && this.chess.turn() !== this.config.playerColor) {
      this.requestAiMove();
    }
  }

  /** Re-open the matching result modal when a finished game is restored after a replay. */
  private showRestoredResult(): void {
    if (this.chess.isCheckmate()) {
      const winner = this.chess.turn() === 'w' ? 'Pandiyan Empire' : 'Chola Empire';
      this.ui.showGameOver('Checkmate!', `${winner} claims the temple throne.`, true, true);
    } else if (this.chess.isDraw()) {
      let reason = 'Game drawn.';
      if (this.chess.isStalemate()) reason = 'Stalemate — no legal moves remain.';
      else if (this.chess.isThreefoldRepetition()) reason = 'Draw by threefold repetition.';
      else if (this.chess.isInsufficientMaterial()) reason = 'Draw by insufficient material.';
      this.ui.showGameOver('Draw', reason, true, true);
    } else {
      const loser = this.config.vsAi ? this.config.playerColor : this.chess.turn();
      const winner = loser === 'w' ? 'Pandiyan' : 'Chola';
      this.ui.showGameOver('Resigned', `${winner} claims victory.`, true, true);
    }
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
    if (reqId !== this.aiReqId || !this.aiThinking || this.gameOver || this.replaying) return;
    if (this.aiFallbackPending === reqId) return;
    this.aiFallbackPending = reqId;
    window.setTimeout(() => {
      if (this.aiFallbackPending === reqId) this.aiFallbackPending = -1;
      if (reqId !== this.aiReqId || !this.aiThinking || this.gameOver || this.replaying) return;
      const moves = this.chess.moves({ verbose: true });
      if (moves.length === 0) {
        this.clearAiTimeout();
        this.aiThinking = false;
        this.syncHud();
        return;
      }
      const caps = moves.filter((m) => m.captured);
      const pool = caps.length > 0 ? caps : moves;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      void this.handleAiResponse({ id: reqId, from: pick.from, to: pick.to, promotion: pick.promotion });
    }, 280);
  }

  private handleAiWorkerFailure(): void {
    this.clearAiTimeout();
    if (this.aiWorker) {
      try {
        this.aiWorker.terminate();
      } catch {
        // Ignore termination errors during recovery
      }
      this.aiWorker = null;
    }
    if (!this.aiThinking || this.gameOver || this.replaying) return;
    this.runFallbackAi(this.aiReqId);
  }

  private requestAiMove(): void {
    if (!this.config.vsAi || this.gameOver || this.replaying) return;
    if (this.chess.turn() === this.config.playerColor) return;
    const reqId = ++this.aiReqId;
    this.aiFallbackPending = -1;
    this.clearAiTimeout();
    this.aiThinking = true;
    this.syncHud();

    // Safety timeout: a wedged/empty worker response must never freeze the turn.
    this.aiTimeout = window.setTimeout(() => {
      if (reqId !== this.aiReqId || !this.aiThinking) return;
      this.aiTimeout = null;
      this.handleAiWorkerFailure();
    }, 6000);

    if (this.aiWorker) {
      const req: AiRequest = {
        id: reqId,
        fen: this.chess.fen(),
        difficulty: this.config.difficulty,
      };
      try {
        this.aiWorker.postMessage(req);
      } catch {
        this.handleAiWorkerFailure();
      }
    } else {
      this.runFallbackAi(reqId);
    }
  }

  private async handleAiResponse(res: AiResponse | null | undefined): Promise<void> {
    if (!res || typeof res !== 'object') return;
    if (res.id !== this.aiReqId || !this.aiThinking || this.gameOver || this.replaying) return;
    this.clearAiTimeout();

    const from = typeof res.from === 'string' ? res.from : '';
    const to = typeof res.to === 'string' ? res.to : '';
    let legalMoves: Move[] = [];
    try {
      legalMoves = from ? this.chess.moves({ square: from as Square, verbose: true }) : [];
    } catch {
      legalMoves = [];
    }
    const matches = legalMoves.filter((m) => m.to === to);
    if (matches.length === 0) {
      // Empty / malformed / illegal AI reply: keep thinking state and recover via built-in fallback.
      this.runFallbackAi(this.aiReqId);
      return;
    }

    let promotion: PieceType | undefined;
    if (matches.some((m) => Boolean(m.promotion))) {
      const wanted = typeof res.promotion === 'string' ? res.promotion : '';
      const validPromos = matches
        .map((m) => m.promotion)
        .filter((p): p is PieceType => p === 'q' || p === 'r' || p === 'b' || p === 'n');
      promotion = validPromos.includes(wanted as PieceType) ? (wanted as PieceType) : 'q';
    }

    this.aiThinking = false;
    this.aiFallbackPending = -1;
    await this.executeMove(from, to, promotion, false);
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

  /**
   * Pick the clearer of the two L-corners for a knight march using living board pieces.
   * Clear path => walk/gallop around the corner; only a blocked intermediate forces a leap.
   */
  private computeKnightRoute(
    fromSq: string,
    toSq: string,
    attacker: PieceRig,
    victim?: PieceRig
  ): KnightRoute {
    const from = squareToWorld(fromSq);
    const to = squareToWorld(toSq);
    const candidates = [
      new THREE.Vector3(to.x, 0, from.z),
      new THREE.Vector3(from.x, 0, to.z),
    ];
    const blockers = this.allRigs
      .filter((r) => r.alive && r !== attacker && r !== victim && r.root.parent === this.pieceGroup)
      .map((r) => r.root.position);

    const distToSeg = (p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number => {
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const apx = p.x - a.x;
      const apz = p.z - a.z;
      const len2 = abx * abx + abz * abz;
      const t = len2 > 1e-6 ? THREE.MathUtils.clamp((apx * abx + apz * abz) / len2, 0, 1) : 0;
      const dx = a.x + abx * t - p.x;
      const dz = a.z + abz * t - p.z;
      return Math.hypot(dx, dz);
    };

    let bestCorner = candidates[0];
    let bestScore = Infinity;
    for (const corner of candidates) {
      let score = 0;
      for (const b of blockers) {
        const d = Math.min(distToSeg(b, from, corner), distToSeg(b, corner, to));
        if (d < 0.72) score += 1 + (0.72 - d) * 4;
      }
      if (score < bestScore) {
        bestScore = score;
        bestCorner = corner;
      }
    }
    return { corner: bestCorner, blocked: bestScore > 0 };
  }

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
    const knightRoute =
      attacker?.type === 'n'
        ? this.computeKnightRoute(move.from, move.to, attacker, victim)
        : undefined;
    const seed = hashSeed(
      `${this.history.length}:${move.from}${move.to}:${move.color}${move.piece}:${move.captured ?? ''}:${move.promotion ?? ''}:${move.flags}`
    ).toString(36);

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
          this.allRigs,
          knightRoute,
          seed
        );
        if (this.combat.getGeneration() !== gen) return;
        // Dead pieces never vanish: collapse rig lives on in the corpse/dragger simulation.
        this.corpses.addCorpse(victim, victim.color);
        this.allRigs = this.allRigs.filter((r) => r !== victim);
      } else {
        if (victim) {
          victim.alive = false;
          victim.clearEmbedded();
          victim.root.removeFromParent();
          this.allRigs = this.allRigs.filter((r) => r !== victim);
          this.fx.spawnBlood(targetWorld.clone().add(new THREE.Vector3(0, 1.0, 0)), new THREE.Vector3(0, 0.3, 1), false);
          this.audio.playImpact(false);
        }
        // Empty-square moves (including pawns) always take the pure normal walk path — never a combat stance.
        await this.combat.animateMove(attacker, targetWorld, fastReplay, knightRoute);
        if (this.combat.getGeneration() !== gen) return;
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
        await this.combat.playCheckmateSequence(loserKing, move.color, this.allRigs, seed);
        if (this.combat.getGeneration() !== gen) return;
        this.animating = false;
        // Slain king also remains as a corpse and is carried out by the defeated side.
        this.corpses.addCorpse(loserKing, loserColor);
        this.allRigs = this.allRigs.filter((r) => r !== loserKing);
        if (kSq) this.rigs.delete(kSq);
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
    const backup = { moves: savedMoves, gameOver: wasGameOver };
    this.replayBackup = backup;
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
      this.replayPaused = false;
      this.replayBackup = null;
      this.ui.setReplayState(false, savedMoves.length, savedMoves.length);
      // Restore the real pre-replay game state, board, camera and pending AI turn.
      this.restoreReplayBackup(backup);
      if (this.gameOver) {
        this.ui.showGameOver(
          'Replay Complete',
          'Review finished.',
          this.history.length > 0,
          this.history.length > 0
        );
      } else {
        this.ui.showBanner('Replay complete', 'info', 2200);
      }
      this.syncHud();
    }
  }

  private exitReplay(): void {
    const backup = this.replayBackup;
    this.replayBackup = null;
    this.cancelPendingWork();
    if (backup) {
      this.restoreReplayBackup(backup);
      if (this.gameOver) this.showRestoredResult();
    } else {
      this.rebuildBoardPieces();
      this.syncHud();
    }
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.combat.update(dt);
    this.corpses.update(dt);
    this.fx.update(dt);
    this.camRig.update(dt);
    this.board.update(
      dt,
      this.camera.position,
      this.camRig.controls.target,
      this.camRig.isFocusActive()
    );
    for (let i = 0; i < this.allRigs.length; i++) {
      this.allRigs[i].updateIdle(dt);
    }
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.aiWorker?.terminate();
  }
}

const game = new GraniteEmpireGame();
window.addEventListener('beforeunload', () => game.dispose());
