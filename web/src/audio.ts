import type { PieceType } from './types';

// Real recorded CC0 SFX from DandanITman/Nations-Reforged/public/sfx/
// (Strictly excluding any CC-BY 4.0 voice/ambience files.)
const SFX_GROUPS = {
  clang: [
    './assets/audio/sfx/sword/sword-hit-qubodup.ogg',
    './assets/audio/sfx/sword/real-swords-10sword01.ogg',
    './assets/audio/sfx/sword/swords-clash-hq2.ogg',
  ],
  armor: [
    './assets/audio/sfx/armour/real-sword-armour-01armor02.ogg',
    './assets/audio/sfx/armour/clank-sword-fight.ogg',
  ],
  shield: [
    './assets/audio/sfx/shield/fx009-sword-contact-wood.ogg',
    './assets/audio/sfx/shield/sword-hitting-wood.ogg',
  ],
  flesh: [
    './assets/audio/sfx/flesh/deep-cut-slash-gash.ogg',
    './assets/audio/sfx/flesh/sword-hits-the-body.ogg',
  ],
  bowTwang: [
    './assets/audio/sfx/bow/longbow-release-1.ogg',
    './assets/audio/sfx/bow/longbow-release-2.ogg',
  ],
  arrowWhoosh: [
    './assets/audio/sfx/arrow/arrow-whoosh-1.ogg',
    './assets/audio/sfx/arrow/archery-flyby-2.ogg',
  ],
  volley: [
    './assets/audio/sfx/arrow/volley-1.ogg',
    './assets/audio/sfx/arrow/volley-2.ogg',
    './assets/audio/sfx/arrow/volley-3.ogg',
    './assets/audio/sfx/arrow/volley-4.ogg',
  ],
  arrowFlesh: [
    './assets/audio/sfx/arrow/large-swede-stab-whoosh.ogg',
  ],
  arrowGround: [
    './assets/audio/sfx/arrow/arrow-into-wood-shed.ogg',
    './assets/audio/sfx/arrow/arrow-into-archery-target.ogg',
  ],
} as const;

type SfxGroupName = keyof typeof SFX_GROUPS;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private groups = new Map<SfxGroupName, AudioBuffer[]>();
  private lastIndex = new Map<SfxGroupName, number>();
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

      const jobs: Array<Promise<void>> = [];
      (Object.keys(SFX_GROUPS) as SfxGroupName[]).forEach((group) => {
        const list: AudioBuffer[] = [];
        this.groups.set(group, list);
        for (const url of SFX_GROUPS[group]) {
          jobs.push(
            (async () => {
              try {
                const res = await fetch(url);
                if (!res.ok) return;
                const arr = await res.arrayBuffer();
                const buf = await ctx.decodeAudioData(arr);
                list.push(buf);
              } catch {
                // Gracefully skip any format unsupported on this browser
              }
            })()
          );
        }
      });

      await Promise.race([
        Promise.allSettled(jobs),
        new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
      ]);
      this.applyVolumes();
    } catch {
      // Never stall game load on audio
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
    if (this.musicEl) this.musicEl.volume = eff * 0.24;
    if (this.victoryEl) this.victoryEl.volume = eff * 0.52;
  }

  private syncMusic(): void {
    if (!this.musicEl) return;
    if (!this.unlocked || this.muted || !this.musicEnabled || this.masterVolume <= 0.01) {
      this.musicEl.pause();
    } else if (this.victoryEl?.paused !== false) {
      void this.musicEl.play().catch(() => undefined);
    }
  }

  private canPlay(): boolean {
    return !this.muted && this.masterVolume > 0.01;
  }

  private effVol(scale: number): number {
    return Math.min(1.15, this.masterVolume * scale);
  }

  private playGroup(group: SfxGroupName, volScale = 0.85, pitchVar = 0.06): boolean {
    if (!this.canPlay()) return false;
    const ctx = this.ensureContext();
    const list = this.groups.get(group);
    if (!ctx || !list || list.length === 0) return false;
    if (ctx.state === 'suspended') void ctx.resume();

    let idx = Math.floor(Math.random() * list.length);
    if (list.length > 1 && idx === this.lastIndex.get(group)) {
      idx = (idx + 1) % list.length;
    }
    this.lastIndex.set(group, idx);

    const src = ctx.createBufferSource();
    src.buffer = list[idx];
    src.playbackRate.value = 1 + (Math.random() * 2 - 1) * pitchVar;
    const gain = ctx.createGain();
    gain.gain.value = this.effVol(volScale);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    return true;
  }

  // Warm low-frequency acoustic synthesis (no harsh white-noise static!)
  private playDrum(freqStart: number, freqEnd: number, dur: number, volScale: number): void {
    if (!this.canPlay()) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freqStart, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(22, freqEnd), now + dur * 0.85);

    const overtone = ctx.createOscillator();
    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(freqStart * 1.55, now);
    overtone.frequency.exponentialRampToValueAtTime(Math.max(38, freqEnd * 1.4), now + dur * 0.5);

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(320, now);

    const g1 = ctx.createGain();
    g1.gain.setValueAtTime(0.001, now);
    g1.gain.linearRampToValueAtTime(this.effVol(volScale), now + 0.008);
    g1.gain.exponentialRampToValueAtTime(0.001, now + dur);

    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.001, now);
    g2.gain.linearRampToValueAtTime(this.effVol(volScale * 0.25), now + 0.006);
    g2.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.45);

    osc.connect(g1);
    g1.connect(ctx.destination);
    overtone.connect(lpf);
    lpf.connect(g2);
    g2.connect(ctx.destination);

    osc.start(now);
    overtone.start(now);
    osc.stop(now + dur + 0.02);
    overtone.stop(now + dur + 0.02);
  }

  private playMarbleTap(volScale = 0.28): void {
    this.playDrum(165 + Math.random() * 25, 62, 0.11, volScale);
  }

  private playHoofbeats(count = 2, volScale = 0.34): void {
    for (let i = 0; i < count; i++) {
      window.setTimeout(() => {
        this.playDrum(210 + (i % 2) * 32, 78, 0.09, volScale * (i === 0 ? 1 : 0.85));
      }, i * 115);
    }
  }

  private playElephantTrumpet(volScale = 0.36): void {
    if (!this.canPlay()) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(410, now + 0.48);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.92);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(246, now);
    osc2.frequency.exponentialRampToValueAtTime(532, now + 0.14);
    osc2.frequency.exponentialRampToValueAtTime(416, now + 0.48);
    osc2.frequency.exponentialRampToValueAtTime(194, now + 0.92);

    const bpf = ctx.createBiquadFilter();
    bpf.type = 'bandpass';
    bpf.frequency.setValueAtTime(760, now);
    bpf.frequency.exponentialRampToValueAtTime(1150, now + 0.22);
    bpf.frequency.exponentialRampToValueAtTime(520, now + 0.9);
    bpf.Q.value = 3.2;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(this.effVol(volScale), now + 0.07);
    gain.gain.setValueAtTime(this.effVol(volScale * 0.85), now + 0.42);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.98);

    osc.connect(bpf);
    osc2.connect(bpf);
    bpf.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 1.0);
    osc2.stop(now + 1.0);
  }

  private playBronzeHorn(freqs: number[], dur: number, volScale: number): void {
    if (!this.canPlay()) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(640, now);
    lpf.frequency.linearRampToValueAtTime(980, now + dur * 0.28);
    lpf.frequency.exponentialRampToValueAtTime(420, now + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(this.effVol(volScale), now + 0.14);
    gain.gain.setValueAtTime(this.effVol(volScale * 0.82), now + dur * 0.62);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    lpf.connect(gain);
    gain.connect(ctx.destination);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f * 0.97, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.16);
      osc.connect(lpf);
      osc.start(now);
      osc.stop(now + dur + 0.04);
    }
  }

  playVictory(): void {
    if (this.musicEl) this.musicEl.pause();
    if (!this.canPlay() || !this.victoryEl) return;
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

  play(key: string, volScale = 0.8, _pitchVar = 0.05): void {
    if (!this.canPlay()) return;
    if (key === 'click') {
      this.playDrum(420, 210, 0.045, volScale * 0.22);
    } else if (key === 'check') {
      this.playBronzeHorn([220, 330], 0.82, volScale * 0.26);
      this.playDrum(110, 48, 0.35, volScale * 0.32);
    } else if (key === 'checkmate') {
      this.playBronzeHorn([146.83, 220, 293.66], 1.45, volScale * 0.30);
      this.playDrum(96, 36, 0.65, volScale * 0.52);
    } else if (key === 'promote') {
      // Warm bronze temple chime triad
      this.playDrum(392, 392, 0.65, volScale * 0.18);
      window.setTimeout(() => this.playDrum(493.88, 493.88, 0.72, volScale * 0.16), 90);
      window.setTimeout(() => this.playDrum(587.33, 587.33, 0.88, volScale * 0.18), 185);
    } else if (key === 'elephant') {
      this.playElephantTrumpet(volScale * 0.34);
    } else if (key === 'elephant_fall') {
      this.playDrum(72, 24, 0.72, volScale * 0.75);
    }
  }

  playMove(type: PieceType): void {
    if (type === 'n') this.playHoofbeats(3, 0.30);
    else if (type === 'b') this.playDrum(82, 34, 0.32, 0.42);
    else if (type === 'r') {
      this.playHoofbeats(2, 0.24);
      this.playDrum(105, 48, 0.22, 0.26);
    } else this.playMarbleTap(0.28);
  }

  playCharge(type: PieceType): void {
    this.playDrum(112, 42, 0.42, 0.46);
    if (type === 'n') this.playHoofbeats(3, 0.36);
    else if (type === 'b') {
      this.playDrum(76, 28, 0.45, 0.5);
      window.setTimeout(() => this.playElephantTrumpet(0.22), 140);
    } else if (type === 'r') this.playHoofbeats(2, 0.30);
  }

  playClash(): void {
    const ok = this.playGroup('clang', 0.85, 0.08);
    if (Math.random() < 0.55) this.playGroup('armor', 0.42, 0.08);
    if (!ok) this.playDrum(680, 260, 0.12, 0.2);
  }

  playShieldBlock(): void {
    const ok = this.playGroup('shield', 0.78, 0.07);
    this.playGroup('clang', 0.42, 0.09);
    if (!ok) this.playDrum(240, 95, 0.15, 0.3);
  }

  playImpact(heavy: boolean): void {
    this.playGroup('flesh', heavy ? 0.92 : 0.78, 0.07);
    if (heavy) this.playGroup('armor', 0.52, 0.07);
    this.playDrum(heavy ? 88 : 118, heavy ? 28 : 44, heavy ? 0.48 : 0.26, heavy ? 0.58 : 0.34);
  }

  playSpearThrow(): void {
    this.playGroup('arrowWhoosh', 0.85, 0.08);
  }

  playSpearImpact(): void {
    this.playGroup('flesh', 0.95, 0.06);
    this.playGroup('arrowFlesh', 0.72, 0.07);
    this.playDrum(94, 34, 0.32, 0.46);
  }

  playBowRelease(): void {
    this.playGroup('bowTwang', 0.65, 0.09);
  }

  playArrowVolley(): void {
    this.playGroup('volley', 0.78, 0.06);
  }

  playArrowWhistle(): void {
    this.playGroup('arrowWhoosh', 0.34, 0.18);
  }

  playArrowHit(hitsFlesh = true): void {
    if (hitsFlesh) {
      this.playGroup('arrowFlesh', 0.56, 0.12);
      this.playGroup('flesh', 0.38, 0.14);
    } else {
      this.playGroup('arrowGround', 0.48, 0.14);
    }
  }
}
