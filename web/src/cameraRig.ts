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

  constructor(camera: THREE.PerspectiveCamera, dom: HTMLElement) {
    this.camera = camera;
    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 4.2;
    this.controls.maxDistance = 30;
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
    const next: CameraPreset =
      this.preset === 'tactical' ? 'top' : this.preset === 'top' ? 'free' : 'tactical';
    this.applyPreset(next, this.side, false);
    return next;
  }

  applyPreset(preset: CameraPreset, side: PieceColor, immediate = false): void {
    this.preset = preset;
    this.side = side;
    this.focusActive = false;
    const sgn = side === 'w' ? 1 : -1;
    let p: THREE.Vector3;
    let t: THREE.Vector3;

    if (preset === 'top') {
      p = new THREE.Vector3(0, 21.5, 0.8 * sgn);
      t = new THREE.Vector3(0, 0, 0);
    } else if (preset === 'free') {
      p = new THREE.Vector3(11 * sgn, 11.5, 13.5 * sgn);
      t = new THREE.Vector3(0, 0.7, 0);
    } else {
      p = new THREE.Vector3(0, 13.5, 16.2 * sgn);
      t = new THREE.Vector3(0, 0.5, -0.4 * sgn);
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

  focusDuel(attackerPos: THREE.Vector3, targetPos: THREE.Vector3, wide = false): void {
    this.focusActive = true;
    const mid = attackerPos.clone().lerp(targetPos, 0.52);
    const dir = targetPos.clone().sub(attackerPos);
    dir.y = 0;
    if (dir.lengthSq() < 0.001) dir.set(0, 0, -1);
    dir.normalize();
    const perp = new THREE.Vector3(-dir.z, 0, dir.x);
    // Pick camera side facing slightly away from the far edge toward center
    if (mid.clone().add(perp).lengthSq() > mid.clone().sub(perp).lengthSq()) {
      perp.negate();
    }
    const dist = wide ? 8.2 : 6.0;
    const height = wide ? 4.8 : 3.5;
    this.goalTarget = new THREE.Vector3(mid.x, wide ? 1.35 : 1.15, mid.z);
    this.goalPos = mid.clone().addScaledVector(perp, dist).addScaledVector(dir, -1.6);
    this.goalPos.y = height;
  }

  focusArrowVolley(kingPos: THREE.Vector3, attackerSide: PieceColor): void {
    this.focusActive = true;
    const sgn = attackerSide === 'w' ? -1 : 1; // look over King & nearby shocked army toward sky where arrows fall
    this.goalTarget = new THREE.Vector3(kingPos.x, 1.4, kingPos.z);
    this.goalPos = new THREE.Vector3(kingPos.x + 5.8, 5.4, kingPos.z - sgn * 8.2);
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

  update(dt: number): void {
    if (this.goalPos && this.goalTarget) {
      const k = 1 - Math.exp(-dt * 4.8);
      this.camera.position.lerp(this.goalPos, k);
      this.controls.target.lerp(this.goalTarget, k);
      if (this.camera.position.distanceTo(this.goalPos) < 0.08 && this.controls.target.distanceTo(this.goalTarget) < 0.08) {
        if (!this.focusActive) {
          this.goalPos = null;
          this.goalTarget = null;
        }
      }
    }
    this.controls.update();

    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      const decay = this.shakeTime / this.shakeDur;
      const amp = this.shakeMag * decay;
      this.camera.position.x += (Math.random() - 0.5) * amp;
      this.camera.position.y += (Math.random() - 0.5) * amp * 0.7;
      this.camera.position.z += (Math.random() - 0.5) * amp;
      if (this.shakeTime <= 0) this.shakeMag = 0;
    }
  }
}
