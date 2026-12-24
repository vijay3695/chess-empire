import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraPreset, PieceColor } from './types';

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private preset: CameraPreset = 'tactical';
  private side: PieceColor = 'w';
  private goalPos: THREE.Vector3 | null = null;
  private goalTarget: THREE.Vector3 | null = null;
  private focusActive = false;
  private shakeMag = 0;
  private shakeTime = 0;
  private shakeDur = 0;
  private readonly shakeOffset = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, dom: HTMLElement) {
    this.camera = camera;
    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 4.2;
    this.controls.maxDistance = 52;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.target.set(0, 0.6, 0);

    this.controls.addEventListener('start', () => {
      if (!this.focusActive) {
        this.goalPos = null;
        this.goalTarget = null;
      }
    });

    this.applyPreset('tactical', 'w', true);
  }

  getPreset(): CameraPreset {
    return this.preset;
  }

  cyclePreset(): CameraPreset {
    const order: CameraPreset[] = ['tactical', 'top', 'cinematic', 'free'];
    const idx = order.indexOf(this.preset);
    const next = order[(idx + 1) % order.length];
    this.applyPreset(next, this.side, false);
    return next;
  }

  applyPreset(preset: CameraPreset, side: PieceColor, immediate = false): void {
    this.clearShakeOffset();
    this.preset = preset;
    this.side = side;
    this.focusActive = false;
    const sgn = side === 'w' ? 1 : -1;
    const aspect = this.camera.aspect || 1;
    const portraitScale = aspect < 1 ? Math.min(2.15, (1.02 / aspect) * 0.92) : 1.0;
    let p: THREE.Vector3;
    let t: THREE.Vector3;

    if (preset === 'top') {
      p = new THREE.Vector3(0, 23.0 * portraitScale, 0.9 * sgn);
      t = new THREE.Vector3(0, 0, 0);
    } else if (preset === 'cinematic') {
      p = new THREE.Vector3(
        9.5 * sgn * Math.max(1, portraitScale * 0.8),
        8.2 * portraitScale * 0.85,
        16.5 * sgn * portraitScale * 0.92
      );
      t = new THREE.Vector3(0, 1.2, -0.8 * sgn);
    } else if (preset === 'free') {
      p = new THREE.Vector3(
        12.2 * sgn * Math.max(1, portraitScale * 0.85),
        11.8 * portraitScale * 0.9,
        14.5 * sgn * portraitScale * 0.92
      );
      t = new THREE.Vector3(0, 0.8, 0);
    } else {
      p = new THREE.Vector3(0, (aspect < 1 ? 14.5 : 12.2) * portraitScale * 0.96, 18.2 * sgn * portraitScale);
      t = new THREE.Vector3(0, 0.9, -0.8 * sgn);
    }

    if (immediate) {
      this.camera.position.copy(p);
      this.controls.target.copy(t);
      this.goalPos = null;
      this.goalTarget = null;
      this.controls.update();
    } else {
      this.goalPos = p;
      this.goalTarget = t;
    }
  }

  isFocusActive(): boolean {
    return this.focusActive;
  }

  /**
   * Score candidate camera spots around the duel midpoint and choose the clearest unobstructed angle
   * well inside the widened temple colonnade so pillars/banners NEVER hide combat!
   */
  focusDuel(
    attackerPos: THREE.Vector3,
    targetPos: THREE.Vector3,
    wide = false,
    blockers: THREE.Vector3[] = []
  ): void {
    this.focusActive = true;
    const mid = attackerPos.clone().lerp(targetPos, 0.52);
    const dir = targetPos.clone().sub(attackerPos);
    dir.y = 0;
    if (dir.lengthSq() < 0.001) dir.set(0, 0, -1);
    dir.normalize();
    const perp = new THREE.Vector3(-dir.z, 0, dir.x);

    const aspect = this.camera.aspect || 1;
    const portraitBoost = aspect < 1 ? 1.28 : 1.0;
    const dist = (wide ? 9.8 : 7.0) * portraitBoost;
    const height = (wide ? 6.4 : 4.6) * portraitBoost;
    const targetPt = new THREE.Vector3(mid.x, wide ? 1.85 : 1.25, mid.z);

    // Evaluate 4 flanking angles and pick the one with zero/minimum intervening pieces
    const candidates: THREE.Vector3[] = [
      mid.clone().addScaledVector(perp, dist).addScaledVector(dir, -1.3),
      mid.clone().addScaledVector(perp, -dist).addScaledVector(dir, -1.3),
      mid.clone().addScaledVector(perp, dist * 0.78).addScaledVector(dir, 1.9),
      mid.clone().addScaledVector(perp, -dist * 0.78).addScaledVector(dir, 1.9),
    ];

    let bestPos = candidates[0];
    let bestScore = Infinity;

    for (const c of candidates) {
      c.y = height;
      // Keep well inside the ±19.0 colonnade pillars and ±29.0 Gopurams!
      c.x = THREE.MathUtils.clamp(c.x, -13.2, 13.2);
      c.z = THREE.MathUtils.clamp(c.z, -13.8, 13.8);
      const ray = new THREE.Vector3().subVectors(targetPt, c);
      const rayLen = ray.length();
      if (rayLen < 0.1) continue;
      const rayDir = ray.divideScalar(rayLen);

      let penalty = c.length() * 0.06;
      const playerZ = this.side === 'w' ? 1 : -1;
      if (c.z * playerZ < 0) penalty += 1.2;

      for (const b of blockers) {
        if (b.distanceTo(attackerPos) < 0.4 || b.distanceTo(targetPos) < 0.4) continue;
        const toB = new THREE.Vector3(b.x - c.x, 1.4 - c.y, b.z - c.z);
        const proj = toB.dot(rayDir);
        if (proj > 0.5 && proj < rayLen - 0.8) {
          const perpDist = toB.addScaledVector(rayDir, -proj).length();
          if (perpDist < 2.1) {
            penalty += (2.1 - perpDist) * 8.0;
          }
        }
      }
      if (penalty < bestScore) {
        bestScore = penalty;
        bestPos = c;
      }
    }

    this.goalTarget = targetPt;
    this.goalPos = bestPos;
  }

  focusArrowVolley(kingPos: THREE.Vector3, attackerSide: PieceColor): void {
    this.focusActive = true;
    const sgn = attackerSide === 'w' ? -1 : 1;
    const aspect = this.camera.aspect || 1;
    const scale = aspect < 1 ? 1.25 : 1.0;
    this.goalTarget = new THREE.Vector3(kingPos.x, 1.35, kingPos.z);
    this.goalPos = new THREE.Vector3(
      THREE.MathUtils.clamp(kingPos.x + (kingPos.x > 0 ? -7.0 : 7.0) * scale, -13.2, 13.2),
      6.4 * scale,
      THREE.MathUtils.clamp(kingPos.z - sgn * 9.5 * scale, -13.8, 13.8)
    );
  }

  restoreAfterAction(): void {
    if (!this.focusActive) return;
    this.focusActive = false;
    this.applyPreset(this.preset, this.side, false);
  }

  addShake(mag: number, dur = 0.25): void {
    this.shakeMag = Math.max(this.shakeMag, mag);
    this.shakeDur = Math.max(dur, 0.05);
    this.shakeTime = this.shakeDur;
  }

  /** Remove last frame's ephemeral shake so OrbitControls always moves the clean base camera. */
  private clearShakeOffset(): void {
    if (this.shakeOffset.lengthSq() > 0) {
      this.camera.position.sub(this.shakeOffset);
      this.shakeOffset.set(0, 0, 0);
    }
  }

  update(dt: number): void {
    this.clearShakeOffset();

    if (this.goalPos && this.goalTarget) {
      // Snappy swift lock-in during active combat so action is framed cleanly with zero dead wait!
      const speed = this.focusActive ? 11.2 : 5.2;
      const k = 1 - Math.exp(-dt * speed);
      this.camera.position.lerp(this.goalPos, k);
      this.controls.target.lerp(this.goalTarget, k);
      if (
        this.camera.position.distanceTo(this.goalPos) < 0.08 &&
        this.controls.target.distanceTo(this.goalTarget) < 0.08
      ) {
        if (!this.focusActive) {
          this.goalPos = null;
          this.goalTarget = null;
        }
      }
    }
    this.controls.update();

    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      if (this.shakeTime <= 0) {
        this.shakeMag = 0;
      } else {
        const decay = this.shakeTime / this.shakeDur;
        const amp = this.shakeMag * decay;
        // Purely ephemeral additive offset: subtracted at the start of the next update (zero drift).
        this.shakeOffset.set(
          (Math.random() - 0.5) * amp,
          (Math.random() - 0.5) * amp * 0.7,
          (Math.random() - 0.5) * amp
        );
        this.camera.position.add(this.shakeOffset);
      }
    }
  }
}
