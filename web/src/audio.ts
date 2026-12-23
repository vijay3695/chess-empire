import type { PieceType } from './types';

const SFX_FILES: Record<string, string> = {
  move_stone: './assets/audio/sfx_move_stone.wav',
  horse: './assets/audio/sfx_horse.wav',
  elephant: './assets/audio/sfx_elephant.wav',
  chariot: './assets/audio/sfx_chariot.wav',
  sword: './assets/audio/sfx_sword_clash.wav',
  sword_echo: './assets/audio/sfx_sword_clash_echo.wav',
  war_drum_hit: './assets/audio/sfx_war_drum_hit.wav',
  war_drum_charge: './assets/audio/sfx_war_drum_charge.wav',
  heavy_impact: './assets/audio/sfx_heavy_impact.wav',
  spear_throw: './assets/audio/sfx_spear_throw.wav',
  spear_impact: './assets/audio/sfx_spear_impact.wav',
  check: './assets/audio/sfx_check_horn.wav',
  checkmate: './assets/audio/sfx_checkmate.wav',
  click: './assets/audio/sfx_ui_click.wav',
  promote: './assets/audio/sfx_promote.wav',
};

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private musicEl: HTMLAudioElement | null = null;
  private victoryEl: HTMLAudioElement | null = null;
  private unlocked = false;
  private masterVolume = 0.8;
  private muted = false;
  private musicEnabled = true;

  async preload(): Promise<void> {
    this.musicEl = new Audio('./assets/audio/royal_battle_theme.ogg');
    this.musicEl.loop = true;
    this.musicEl.preload = 'auto';

    this.victoryEl = new Audio('./assets/audio/victory_fanfare.ogg');
    this.victoryEl.preload = 'auto';

    try {
      const ctx = this.ensureContext();
      if (!ctx) return;

      const decodeTask = Promise.allSettled(
        Object.entries(SFX_FILES).map(async ([key, url]) => {
          try {
            const res = await fetch(url);
            if (!res.ok) return;
            const arr = await res.arrayBuffer();
            const buf = await ctx.decodeAudioData(arr);
            this.buffers.set(key, buf);
          } catch {
            // Skip any SFX clip that fails to decode on this device
          }
        })
      );
      await Promise.race([
        decodeTask,
        new Promise<void>((resolve) => window.setTimeout(resolve, 4000)),
      ]);
      this.applyVolumes();
    } catch {
      // Never block game startup on audio errors
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    this.ctx = new AudioCtx();
    return this.ctx;
  }

  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume();
    }
    this.syncMusic();
  }

  setSettings(volume: number, muted: boolean, musicEnabled: boolean): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    this.muted = muted;
    this.musicEnabled = musicEnabled;
    this.applyVolumes();
    this.syncMusic();
  }

  private applyVolumes(): void {
    const eff = this.muted ? 0 : this.masterVolume;
    if (this.musicEl) this.musicEl.volume = eff * 0.28;
    if (this.victoryEl) this.victoryEl.volume = eff * 0.55;
  }

  private syncMusic(): void {
    if (!this.musicEl) return;
    if (!this.unlocked || this.muted || !this.musicEnabled || this.masterVolume <= 0.01) {
      this.musicEl.pause();
    } else if (this.victoryEl?.paused !== false) {
      void this.musicEl.play().catch(() => undefined);
    }
  }

  playVictory(): void {
    if (this.musicEl) this.musicEl.pause();
    if (this.muted || this.masterVolume <= 0.01 || !this.victoryEl) return;
    this.victoryEl.currentTime = 0;
    void this.victoryEl.play().catch(() => undefined);
  }

  playBattleMusic(): void {
    if (this.victoryEl) {
      this.victoryEl.pause();
      this.victoryEl.currentTime = 0;
    }
    this.syncMusic();
  }

  play(key: string, volScale = 1.0, pitchVar = 0.05): void {
    if (this.muted || this.masterVolume <= 0.01) return;
    const ctx = this.ensureContext();
    const buf = this.buffers.get(key);
    if (!ctx || !buf) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 1 + (Math.random() * 2 - 1) * pitchVar;
    const gain = ctx.createGain();
    gain.gain.value = Math.min(1.2, this.masterVolume * volScale);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  }

  playMove(type: PieceType): void {
    if (type === 'n') this.play('horse', 0.65, 0.06);
    else if (type === 'b') this.play('elephant', 0.72, 0.04);
    else if (type === 'r') this.play('chariot', 0.7, 0.05);
    else this.play('move_stone', 0.52, 0.06);
  }

  playCharge(type: PieceType): void {
    this.play('war_drum_charge', 0.48, 0.03);
    if (type === 'n') this.play('horse', 0.58, 0.05);
    else if (type === 'b') this.play('elephant', 0.65, 0.04);
    else if (type === 'r') this.play('chariot', 0.55, 0.04);
  }

  playClash(): void {
    this.play('sword', 0.88, 0.06);
  }

  playImpact(heavy: boolean): void {
    this.play(heavy ? 'heavy_impact' : 'sword_echo', heavy ? 0.85 : 0.72, 0.05);
    this.play('war_drum_hit', heavy ? 0.5 : 0.3, 0.04);
  }

  playSpearThrow(): void {
    this.play('spear_throw', 0.75, 0.07);
  }

  playSpearImpact(): void {
    this.play('spear_impact', 0.85, 0.05);
  }

  playArrowWhistle(): void {
    this.play('spear_throw', 0.38, 0.22);
  }

  playArrowHit(): void {
    this.play('spear_impact', 0.46, 0.16);
  }
}
