import type {
  AiDifficulty,
  CameraPreset,
  GameConfig,
  GraphicsQuality,
  PieceColor,
  PieceType,
} from './types';

const GLYPH_W: Record<PieceType, string> = { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' };
const GLYPH_B: Record<PieceType, string> = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };

export interface UiHandlers {
  onStartNewGame(config: GameConfig): void;
  onConfigLiveChange(config: GameConfig): void;
  onResume(): void;
  onResign(): void;
  onUndo(): void;
  onCycleCamera(): CameraPreset;
  onToggleMute(): boolean;
  onReplayStart(): void;
  onReplayTogglePause(): boolean;
  onReplayExit(): void;
}

export class UiController {
  private readonly turnSwatch = this.el('turn-swatch');
  private readonly turnText = this.el('turn-text');
  private readonly capturedW = this.el('captured-w');
  private readonly capturedB = this.el('captured-b');
  private readonly moveTicker = this.el('move-ticker');
  private readonly bannerAlert = this.el('banner-alert');
  private readonly btnCam = this.el<HTMLButtonElement>('btn-cam');
  private readonly btnUndo = this.el<HTMLButtonElement>('btn-undo');
  private readonly btnMenu = this.el<HTMLButtonElement>('btn-menu');
  private readonly btnMute = this.el<HTMLButtonElement>('btn-mute');

  private readonly modalMenu = this.el('modal-menu');
  private readonly optMode = this.el<HTMLSelectElement>('opt-mode');
  private readonly optColor = this.el<HTMLSelectElement>('opt-color');
  private readonly optDifficulty = this.el<HTMLSelectElement>('opt-difficulty');
  private readonly optQuality = this.el<HTMLSelectElement>('opt-quality');
  private readonly optCinematic = this.el<HTMLInputElement>('opt-cinematic');
  private readonly optMusic = this.el<HTMLInputElement>('opt-music');
  private readonly optVolume = this.el<HTMLInputElement>('opt-volume');
  private readonly btnResume = this.el<HTMLButtonElement>('btn-resume');
  private readonly btnResign = this.el<HTMLButtonElement>('btn-resign');
  private readonly btnStart = this.el<HTMLButtonElement>('btn-start');

  private readonly modalPromo = this.el('modal-promo');
  private readonly btnPromoCancel = this.el<HTMLButtonElement>('btn-promo-cancel');

  private readonly modalGameOver = this.el('modal-gameover');
  private readonly goTitle = this.el('gameover-title');
  private readonly goDesc = this.el('gameover-desc');
  private readonly btnGoUndo = this.el<HTMLButtonElement>('btn-gameover-undo');
  private readonly btnGoReplay = this.el<HTMLButtonElement>('btn-gameover-replay');
  private readonly btnGoAgain = this.el<HTMLButtonElement>('btn-gameover-again');

  private readonly replayBar = this.el('replay-bar');
  private readonly replayLabel = this.el('replay-label');
  private readonly btnReplayPause = this.el<HTMLButtonElement>('btn-replay-pause');
  private readonly btnReplayExit = this.el<HTMLButtonElement>('btn-replay-exit');

  private readonly loadingOverlay = this.el('loading-overlay');
  private readonly loadingStatus = this.el('loading-status');
  private readonly loadingFill = this.el('loading-fill');

  private bannerTimer: number | null = null;
  private promoResolver: ((p: PieceType | null) => void) | null = null;

  constructor(private readonly handlers: UiHandlers) {
    this.btnCam.addEventListener('click', () => {
      const preset = this.handlers.onCycleCamera();
      this.btnCam.textContent =
        preset === 'tactical' ? 'Camera' : preset === 'top' ? 'Top View' : 'Free Cam';
    });
    this.btnUndo.addEventListener('click', () => this.handlers.onUndo());
    this.btnMenu.addEventListener('click', () => this.showMenu(true, true));
    this.btnMute.addEventListener('click', () => {
      const muted = this.handlers.onToggleMute();
      this.btnMute.textContent = muted ? 'Sound: Off' : 'Sound: On';
    });

    this.btnStart.addEventListener('click', () => {
      this.modalMenu.classList.add('hidden');
      this.handlers.onStartNewGame(this.readConfig());
    });
    this.btnResume.addEventListener('click', () => {
      this.modalMenu.classList.add('hidden');
      this.handlers.onResume();
    });
    this.btnResign.addEventListener('click', () => {
      this.modalMenu.classList.add('hidden');
      this.handlers.onResign();
    });

    const emitLive = () => this.handlers.onConfigLiveChange(this.readConfig());
    this.optQuality.addEventListener('change', emitLive);
    this.optCinematic.addEventListener('change', emitLive);
    this.optMusic.addEventListener('change', emitLive);
    this.optVolume.addEventListener('input', emitLive);

    this.modalPromo.querySelectorAll<HTMLButtonElement>('.promo-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.promo as PieceType;
        this.resolvePromo(p);
      });
    });
    this.btnPromoCancel.addEventListener('click', () => this.resolvePromo(null));

    this.btnGoUndo.addEventListener('click', () => {
      this.modalGameOver.classList.add('hidden');
      this.handlers.onUndo();
    });
    this.btnGoReplay.addEventListener('click', () => {
      this.modalGameOver.classList.add('hidden');
      this.handlers.onReplayStart();
    });
    this.btnGoAgain.addEventListener('click', () => {
      this.modalGameOver.classList.add('hidden');
      this.handlers.onStartNewGame(this.readConfig());
    });

    this.btnReplayPause.addEventListener('click', () => {
      const paused = this.handlers.onReplayTogglePause();
      this.btnReplayPause.textContent = paused ? 'Resume' : 'Pause';
    });
    this.btnReplayExit.addEventListener('click', () => this.handlers.onReplayExit());
  }

  private el<T extends HTMLElement = HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing DOM element #${id}`);
    return node as T;
  }

  readConfig(): GameConfig {
    return {
      vsAi: this.optMode.value === 'ai',
      playerColor: this.optColor.value as PieceColor,
      difficulty: parseInt(this.optDifficulty.value, 10) as AiDifficulty,
      cinematic: this.optCinematic.checked,
      quality: parseInt(this.optQuality.value, 10) as GraphicsQuality,
      musicEnabled: this.optMusic.checked,
      masterVolume: parseInt(this.optVolume.value, 10) / 100,
    };
  }

  setLoading(pct: number, status: string, done = false): void {
    this.loadingFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    this.loadingStatus.textContent = status;
    if (done) {
      this.loadingOverlay.classList.add('hidden');
    } else {
      this.loadingOverlay.classList.remove('hidden');
    }
  }

  showMenu(inGame: boolean, canResign: boolean): void {
    this.btnResume.classList.toggle('hidden', !inGame);
    this.btnResign.classList.toggle('hidden', !canResign);
    this.modalMenu.classList.remove('hidden');
  }

  hideMenu(): void {
    this.modalMenu.classList.add('hidden');
  }

  hideGameOver(): void {
    this.modalGameOver.classList.add('hidden');
  }

  setTurn(turn: PieceColor, thinking: boolean, vsAi: boolean, playerColor: PieceColor): void {
    this.turnSwatch.className = `swatch swatch-${turn}`;
    if (thinking) {
      this.turnText.textContent = `${turn === 'w' ? 'White' : 'Black'} AI thinking…`;
    } else if (vsAi && turn !== playerColor) {
      this.turnText.textContent = `${turn === 'w' ? 'White' : 'Black'} to move`;
    } else {
      this.turnText.textContent = `${turn === 'w' ? 'White' : 'Black'} to move`;
    }
  }

  setUndoEnabled(enabled: boolean): void {
    this.btnUndo.disabled = !enabled;
  }

  setTicker(text: string): void {
    this.moveTicker.textContent = text;
  }

  setCaptured(whiteCaptured: PieceType[], blackCaptured: PieceType[]): void {
    this.capturedW.textContent = whiteCaptured.map((t) => GLYPH_B[t]).join('') || '—';
    this.capturedB.textContent = blackCaptured.map((t) => GLYPH_W[t]).join('') || '—';
  }

  showBanner(text: string, kind: 'check' | 'info' | 'win' = 'info', ms = 2200): void {
    if (this.bannerTimer !== null) {
      window.clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }
    this.bannerAlert.textContent = text;
    this.bannerAlert.className = `event-banner ${kind}`;
    this.bannerTimer = window.setTimeout(() => {
      this.bannerAlert.classList.add('hidden');
      this.bannerTimer = null;
    }, ms);
  }

  promptPromotion(): Promise<PieceType | null> {
    this.modalPromo.classList.remove('hidden');
    return new Promise((resolve) => {
      this.promoResolver = resolve;
    });
  }

  private resolvePromo(p: PieceType | null): void {
    this.modalPromo.classList.add('hidden');
    const r = this.promoResolver;
    this.promoResolver = null;
    r?.(p);
  }

  showGameOver(title: string, desc: string, canUndo: boolean, canReplay: boolean): void {
    this.goTitle.textContent = title;
    this.goDesc.textContent = desc;
    this.btnGoUndo.classList.toggle('hidden', !canUndo);
    this.btnGoReplay.classList.toggle('hidden', !canReplay);
    this.modalGameOver.classList.remove('hidden');
  }

  setReplayState(visible: boolean, cur: number, total: number, paused = false): void {
    this.replayBar.classList.toggle('hidden', !visible);
    this.replayLabel.textContent = `Replay ${cur}/${total}`;
    this.btnReplayPause.textContent = paused ? 'Resume' : 'Pause';
  }
}
