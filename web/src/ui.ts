import type {
  AiDifficulty,
  CameraPreset,
  GameConfig,
  GraphicsQuality,
  LiveConfig,
  PieceColor,
  PieceType,
} from './types';

const GLYPH_W: Record<PieceType, string> = { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' };
const GLYPH_B: Record<PieceType, string> = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const STORAGE_KEY = 'chola_pandiyan_chess_cfg_v1';

export interface UiHandlers {
  onStartNewGame(config: GameConfig): void;
  onConfigLiveChange(config: LiveConfig): void;
  onCameraSelect(preset: CameraPreset): void;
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
  private readonly controlHint = this.el('control-hint');
  private readonly btnCam = this.el<HTMLButtonElement>('btn-cam');
  private readonly btnUndo = this.el<HTMLButtonElement>('btn-undo');
  private readonly btnNewTop = this.el<HTMLButtonElement>('btn-new-top');
  private readonly btnSettings = this.el<HTMLButtonElement>('btn-settings');
  private readonly btnMute = this.el<HTMLButtonElement>('btn-mute');

  private readonly modalSettings = this.el('modal-settings');
  private readonly btnSettingsX = this.el<HTMLButtonElement>('btn-settings-x');
  private readonly optMode = this.el<HTMLSelectElement>('opt-mode');
  private readonly optColor = this.el<HTMLSelectElement>('opt-color');
  private readonly optDifficulty = this.el<HTMLSelectElement>('opt-difficulty');
  private readonly optCamera = this.el<HTMLSelectElement>('opt-camera');
  private readonly optQuality = this.el<HTMLSelectElement>('opt-quality');
  private readonly optCinematic = this.el<HTMLInputElement>('opt-cinematic');
  private readonly optAutoFlip = this.el<HTMLInputElement>('opt-autoflip');
  private readonly optMusic = this.el<HTMLInputElement>('opt-music');
  private readonly optVolume = this.el<HTMLInputElement>('opt-volume');
  private readonly optVolumeVal = this.el('opt-volume-val');
  private readonly btnReplayMenu = this.el<HTMLButtonElement>('btn-replay-menu');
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
  private canResign = false;
  private canReplay = false;
  private committedMatch: Pick<GameConfig, 'vsAi' | 'playerColor' | 'difficulty' | 'cameraPreset'> = {
    vsAi: true,
    playerColor: 'w',
    difficulty: 0,
    cameraPreset: 'tactical',
  };

  constructor(private readonly handlers: UiHandlers) {
    this.restoreSavedConfig();
    this.committedMatch = this.readMatchFields();

    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    this.controlHint.textContent = isTouch
      ? 'Tap piece & tile to move  •  Drag to orbit  •  Pinch to zoom'
      : 'Click piece & tile to move  •  Drag to orbit  •  Scroll to zoom  •  Settings anytime';

    this.btnCam.addEventListener('click', () => {
      const preset = this.handlers.onCycleCamera();
      this.syncCameraLabel(preset);
      this.commitMatchFields({ cameraPreset: preset });
    });
    this.btnUndo.addEventListener('click', () => this.handlers.onUndo());
    this.btnNewTop.addEventListener('click', () => this.startNewBattle());
    this.btnSettings.addEventListener('click', () => this.showSettings());
    this.btnSettingsX.addEventListener('click', () => this.hideSettings());
    this.btnResume.addEventListener('click', () => this.hideSettings());
    this.modalSettings.addEventListener('click', (ev) => {
      if (ev.target === this.modalSettings) this.hideSettings();
    });

    this.btnMute.addEventListener('click', () => {
      const muted = this.handlers.onToggleMute();
      this.btnMute.textContent = muted ? 'Sound: Off' : 'Sound: On';
    });

    this.btnStart.addEventListener('click', () => this.startNewBattle(true));
    this.btnResign.addEventListener('click', () => {
      this.hideSettings();
      this.handlers.onResign();
    });
    this.btnReplayMenu.addEventListener('click', () => {
      this.hideSettings();
      this.handlers.onReplayStart();
    });

    const emitLive = () => {
      const live = this.readLiveConfig();
      this.optVolumeVal.textContent = `${Math.round(live.masterVolume * 100)}%`;
      // Persist only committed match setup + live values; pending mode/color/difficulty wait for New Battle.
      this.saveConfig({ ...live, ...this.committedMatch });
      this.handlers.onConfigLiveChange(live);
    };
    this.optQuality.addEventListener('change', emitLive);
    this.optCinematic.addEventListener('change', emitLive);
    this.optAutoFlip.addEventListener('change', emitLive);
    this.optMusic.addEventListener('change', emitLive);
    this.optVolume.addEventListener('input', emitLive);
    this.optCamera.addEventListener('change', () => {
      const preset = this.optCamera.value as CameraPreset;
      this.syncCameraLabel(preset);
      this.commitMatchFields({ cameraPreset: preset });
      this.handlers.onCameraSelect(preset);
    });

    this.modalPromo.querySelectorAll<HTMLButtonElement>('.promo-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.resolvePromo(btn.dataset.promo as PieceType);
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
      this.startNewBattle();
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

  private saveConfig(cfg: GameConfig): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // Ignore storage errors in private browsing
    }
  }

  private restoreSavedConfig(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const cfg = JSON.parse(raw) as Partial<GameConfig>;
      if (typeof cfg.vsAi === 'boolean') this.optMode.value = cfg.vsAi ? 'ai' : 'local';
      if (cfg.playerColor === 'w' || cfg.playerColor === 'b') this.optColor.value = cfg.playerColor;
      if (cfg.difficulty !== undefined) this.optDifficulty.value = String(cfg.difficulty);
      if (cfg.cameraPreset === 'tactical' || cfg.cameraPreset === 'top' || cfg.cameraPreset === 'cinematic' || cfg.cameraPreset === 'free') {
        this.optCamera.value = cfg.cameraPreset;
      }
      if (cfg.quality !== undefined) this.optQuality.value = String(cfg.quality);
      if (typeof cfg.cinematic === 'boolean') this.optCinematic.checked = cfg.cinematic;
      if (typeof cfg.autoFlip === 'boolean') this.optAutoFlip.checked = cfg.autoFlip;
      if (typeof cfg.musicEnabled === 'boolean') this.optMusic.checked = cfg.musicEnabled;
      if (typeof cfg.masterVolume === 'number') {
        const pct = Math.max(0, Math.min(100, Math.round(cfg.masterVolume * 100)));
        this.optVolume.value = String(pct);
        this.optVolumeVal.textContent = `${pct}%`;
      }
    } catch {
      // Ignore corrupt saved settings
    }
  }

  readLiveConfig(): LiveConfig {
    return {
      cinematic: this.optCinematic.checked,
      autoFlip: this.optAutoFlip.checked,
      quality: parseInt(this.optQuality.value, 10) as GraphicsQuality,
      musicEnabled: this.optMusic.checked,
      masterVolume: parseInt(this.optVolume.value, 10) / 100,
    };
  }

  private readMatchFields(): Pick<GameConfig, 'vsAi' | 'playerColor' | 'difficulty' | 'cameraPreset'> {
    const cameraValue = this.optCamera.value;
    return {
      vsAi: this.optMode.value === 'ai',
      playerColor: this.optColor.value as PieceColor,
      difficulty: parseInt(this.optDifficulty.value, 10) as AiDifficulty,
      cameraPreset: (cameraValue === 'top' || cameraValue === 'cinematic' || cameraValue === 'free'
        ? cameraValue
        : 'tactical') as CameraPreset,
    };
  }

  /** Commit immediately-applied fields (camera preset) without saving pending match-setup edits. */
  private commitMatchFields(patch: Partial<Pick<GameConfig, 'cameraPreset'>>): void {
    this.committedMatch = { ...this.committedMatch, ...patch };
    this.saveConfig({ ...this.readLiveConfig(), ...this.committedMatch });
  }

  /** Commit the whole Settings form (mode/color/difficulty/camera + live values) and start a new battle. */
  private startNewBattle(hideSettings = false): void {
    const cfg = this.readConfig();
    this.committedMatch = {
      vsAi: cfg.vsAi,
      playerColor: cfg.playerColor,
      difficulty: cfg.difficulty,
      cameraPreset: cfg.cameraPreset,
    };
    this.saveConfig(cfg);
    if (hideSettings) this.hideSettings();
    this.handlers.onStartNewGame(cfg);
  }

  readConfig(): GameConfig {
    return {
      ...this.readLiveConfig(),
      ...this.readMatchFields(),
    };
  }

  syncCameraLabel(preset: CameraPreset): void {
    this.optCamera.value = preset;
    this.btnCam.textContent =
      preset === 'tactical'
        ? 'Camera'
        : preset === 'top'
          ? 'Top View'
          : preset === 'cinematic'
            ? 'Cinematic'
            : 'Free Cam';
  }

  setLoading(pct: number, status: string, done = false): void {
    this.loadingFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    this.loadingStatus.textContent = status;
    this.loadingOverlay.classList.toggle('hidden', done);
  }

  showSettings(canResign = this.canResign, canReplay = this.canReplay): void {
    this.btnResign.disabled = !canResign;
    this.btnReplayMenu.disabled = !canReplay;
    this.modalSettings.classList.remove('hidden');
  }

  setMenuActionsEnabled(canResign: boolean, canReplay: boolean): void {
    this.canResign = canResign;
    this.canReplay = canReplay;
    this.btnResign.disabled = !canResign;
    this.btnReplayMenu.disabled = !canReplay;
  }

  hideSettings(): void {
    this.modalSettings.classList.add('hidden');
  }

  hideGameOver(): void {
    this.modalGameOver.classList.add('hidden');
  }

  setTurn(turn: PieceColor, thinking: boolean): void {
    this.turnSwatch.className = `swatch swatch-${turn}`;
    const empire = turn === 'w' ? 'Chola' : 'Pandiyan';
    this.turnText.textContent = thinking ? `${empire} AI thinking…` : `${empire} to move`;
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

  showBanner(text: string, kind: 'check' | 'info' | 'win' | 'error' = 'info', ms = 2200): void {
    if (this.bannerTimer !== null) {
      window.clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }
    this.bannerAlert.textContent = text;
    this.bannerAlert.className = `event-banner ${kind}`;
    if (ms > 0) {
      this.bannerTimer = window.setTimeout(() => {
        this.bannerAlert.classList.add('hidden');
        this.bannerTimer = null;
      }, ms);
    }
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
