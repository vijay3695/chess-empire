import * as THREE from 'three';
import type { PieceColor } from './types';
import type { AudioEngine } from './audio';
import type { CameraRig } from './cameraRig';
import type { FxSystem, SpearMaterials } from './fx';
import type { PieceRig } from './pieceRig';
import { hashSeed, makeRng } from './seededRng';

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function easeOutCubic(t: number): number {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

/** Smooth S-curve position + instantaneous normalized velocity for natural footstep-matched gait! */
function smoothStep5(t: number): { pos: number; vel: number } {
  const x = clamp01(t);
  const pos = x * x * x * (x * (x * 6 - 15) + 10);
  const vel = 30 * x * x * (1 - x) * (1 - x); // peak 1.875 at x=0.5, 0 at start/end
  return { pos, vel };
}

function yawTo(from: THREE.Vector3, to: THREE.Vector3): number {
  return Math.atan2(to.x - from.x, to.z - from.z);
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Chosen knight route around blockers: walk/gallop L-path when a corner is clear, leap only when blocked. */
export interface KnightRoute {
  corner: THREE.Vector3;
  blocked: boolean;
}

interface ActiveAnim {
  duration: number;
  elapsed: number;
  onUpdate: (t: number, dt: number) => void;
  resolve: () => void;
}

type StrikeRole = 'attack' | 'attack2';

export class CombatDirector {
  private readonly anims: ActiveAnim[] = [];
  private generation = 0;

  constructor(
    private readonly fx: FxSystem,
    private readonly audio: AudioEngine,
    private readonly cam: CameraRig,
    private readonly getSpearMats: (color: PieceColor) => SpearMaterials
  ) {}

  cancelAll(): void {
    this.generation++;
    const copy = this.anims.splice(0, this.anims.length);
    for (const a of copy) {
      a.resolve();
    }
  }

  getGeneration(): number {
    return this.generation;
  }

  update(dt: number): void {
    for (let i = this.anims.length - 1; i >= 0; i--) {
      const a = this.anims[i];
      a.elapsed += dt;
      const t = a.duration <= 0 ? 1 : clamp01(a.elapsed / a.duration);
      a.onUpdate(t, dt);
      if (t >= 1) {
        this.anims.splice(i, 1);
        a.resolve();
      }
    }
  }

  private tween(duration: number, onUpdate: (t: number, dt: number) => void): Promise<void> {
    if (duration <= 0.001) {
      onUpdate(1, 0);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.anims.push({ duration, elapsed: 0, onUpdate, resolve });
    });
  }

  private wait(duration: number): Promise<void> {
    return this.tween(duration, () => undefined);
  }

  /**
   * Natural, human-like 3-phase locomotion:
   * 1. Pivot & lean-in anticipation (0.22s)
   * 2. Quintic S-curve stride with live velocity-matched animation speed (zero ice-skating!)
   * 3. Relaxed deceleration settle (0.30s) & smooth turn back toward the enemy army
   * Pawns (and all non-capture foot moves) always use this pure walk path — never an attack/guard stance.
   */
  async animateMove(
    rig: PieceRig,
    targetPos: THREE.Vector3,
    fast = false,
    knightRoute?: KnightRoute,
    onLand?: () => void
  ): Promise<void> {
    const gen = this.generation;
    rig.cancelReaction();
    const startPos = rig.root.position.clone();
    const dist = startPos.distanceTo(targetPos);
    const faceYaw = yawTo(startPos, targetPos);
    const startYaw = rig.root.rotation.y;
    const dYaw = shortestAngleDiff(startYaw, faceYaw);
    rig.busy = true;
    this.audio.playMove(rig.type);

    const speedDiv = fast ? 1.8 : 1.0;

    if (rig.type === 'n') {
      await this.animateHorseMove(rig, startPos, targetPos, startYaw, dYaw, fast, speedDiv, knightRoute, gen);
    } else {
      // Phase 1: Natural pivot toward destination before first full stride
      if (Math.abs(dYaw) > 0.22 && !fast) {
        rig.playAnim('walk', { loop: true, speed: 0.65, fade: 0.15 });
        await this.tween(0.22, (t) => {
          if (this.generation !== gen) return;
          rig.root.rotation.y = startYaw + dYaw * easeOutCubic(t);
        });
        if (this.generation !== gen) return;
      }

      // Phase 2: Velocity-matched natural stride (feet plant cleanly without sliding!)
      const isHeavy = rig.type === 'b';
      const dur = isHeavy
        ? THREE.MathUtils.clamp((0.68 + dist * 0.16) / speedDiv, 0.62, 2.4)
        : THREE.MathUtils.clamp((0.52 + dist * 0.13) / speedDiv, 0.48, 2.1);
      const baseRate = isHeavy ? 1.15 : rig.type === 'r' ? 1.25 : 1.18;
      // Pawns walk with their spear/shield locomotion clip; empty squares never trigger a combat stance.
      rig.playAnim(rig.type === 'r' ? 'run' : 'walk', { loop: true, speed: baseRate * speedDiv, fade: 0.14 });
      let stepPuff = 0.42;

      await this.tween(dur, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        rig.root.position.lerpVectors(startPos, targetPos, pos);
        if (Math.abs(dYaw) <= 0.22 || fast) {
          rig.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 3.0));
        }
        // Subtle body momentum pitch (leans slightly forward when accelerating, eases upright when stopping)
        const lean = rig.type === 'r' ? 0 : Math.sin(t * Math.PI * 2) * 0.032;
        rig.root.rotation.x = lean;
        // Live gait tempo matches travel speed so shoes/hooves don't ice-skate
        const rate = (0.48 + vel * 0.62) * baseRate * speedDiv;
        rig.setAnimTimeScale(rate);

        if (isHeavy && t >= stepPuff && t < 0.9) {
          stepPuff += 0.27;
          this.fx.spawnDust(rig.root.position, false);
          this.cam.addShake(0.055, 0.1);
        } else if (rig.type === 'r' && t >= stepPuff && t < 0.9) {
          stepPuff += 0.38;
          this.fx.spawnDust(rig.root.position, false);
        }
      });
      if (this.generation !== gen) return;
      rig.root.rotation.x = 0;

      if (rig.type === 'b' || rig.type === 'r') {
        this.fx.spawnDust(targetPos, rig.type === 'b');
        this.cam.addShake(rig.type === 'b' ? 0.14 : 0.08, 0.16);
      }
      onLand?.();
    }

    if (this.generation !== gen) return;

    // Phase 3: Relaxed settle & natural turn-back crossfade into breathing idle
    if (this.generation === gen) {
      rig.playAnim('idle', { loop: true, fade: 0.22 });
      const curYaw = rig.root.rotation.y;
      const backDiff = shortestAngleDiff(curYaw, rig.facingYaw);
      if (Math.abs(backDiff) > 0.08 && !fast) {
        await this.tween(0.30, (t) => {
          if (this.generation !== gen) return;
          rig.root.rotation.y = curYaw + backDiff * easeInOutQuad(t);
        });
        if (this.generation !== gen) return;
      }
      rig.root.position.copy(targetPos);
      rig.root.rotation.set(0, rig.facingYaw, 0);
      rig.busy = false;
    }
  }

  /** Horse locomotion: clear L-path walks then gallops around the corner; only blocked intermediates leap! */
  private async animateHorseMove(
    rig: PieceRig,
    startPos: THREE.Vector3,
    targetPos: THREE.Vector3,
    startYaw: number,
    _dYawToTarget: number,
    fast: boolean,
    speedDiv: number,
    route: KnightRoute | undefined,
    gen: number
  ): Promise<void> {
    if (route && !route.blocked) {
      const corner = route.corner.clone();
      corner.y = 0;
      const leg1 = startPos.distanceTo(corner);
      const leg2 = corner.distanceTo(targetPos);
      const yaw1 = leg1 > 0.05 ? yawTo(startPos, corner) : yawTo(startPos, targetPos);
      const yaw2 = yawTo(corner, targetPos);

      const d1 = shortestAngleDiff(startYaw, yaw1);
      const turnDur = 0.20 / Math.min(1.3, speedDiv);
      rig.playAnim('walk', { loop: true, speed: 1.05 * speedDiv, fade: 0.14 });
      if (Math.abs(d1) > 0.03) {
        await this.tween(turnDur, (t) => {
          if (this.generation !== gen) return;
          rig.root.rotation.y = startYaw + d1 * easeOutCubic(t);
        });
        if (this.generation !== gen) return;
      }

      // Leg 1: steady walk to the clear L-corner
      const leg1FromYaw = rig.root.rotation.y;
      const dLeg1 = shortestAngleDiff(leg1FromYaw, yaw1);
      const dur1 = THREE.MathUtils.clamp((0.26 + leg1 * 0.095) / speedDiv, 0.26, 1.15);
      await this.tween(dur1, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        rig.root.position.lerpVectors(startPos, corner, pos);
        rig.root.position.y = Math.abs(Math.sin(t * Math.PI * 2)) * 0.055;
        rig.root.rotation.y = leg1FromYaw + dLeg1 * easeOutCubic(Math.min(1, t * 3));
        rig.setAnimTimeScale((0.5 + vel * 0.58) * speedDiv);
      });
      if (this.generation !== gen) return;
      rig.root.position.copy(corner);
      rig.root.position.y = 0;

      // Corner pivot toward the second leg
      const cYaw0 = rig.root.rotation.y;
      const cdYaw = shortestAngleDiff(cYaw0, yaw2);
      rig.playAnim('walk', { loop: true, speed: 0.85, fade: 0.12 });
      await this.tween(0.18 / Math.min(1.3, speedDiv), (t) => {
        if (this.generation !== gen) return;
        rig.root.rotation.y = cYaw0 + cdYaw * easeInOutQuad(t);
      });
      if (this.generation !== gen) return;
      this.fx.spawnDust(corner, false);

      // Leg 2: gallop down the clear lane onto the destination
      rig.playAnim('run', { loop: true, speed: 1.3 * speedDiv, fade: 0.12 });
      const dur2 = THREE.MathUtils.clamp((0.32 + leg2 * 0.105) / speedDiv, 0.30, 1.35);
      await this.tween(dur2, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        rig.root.position.lerpVectors(corner, targetPos, pos);
        rig.root.position.y = Math.abs(Math.sin(t * Math.PI * 3)) * 0.085;
        rig.root.rotation.y = yaw2;
        rig.root.rotation.x = Math.sin(t * Math.PI * 2) * 0.028;
        rig.setAnimTimeScale((0.62 + vel * 0.55) * speedDiv);
      });
      if (this.generation !== gen) return;
      rig.root.position.copy(targetPos);
      rig.root.rotation.x = 0;
      this.fx.spawnDust(targetPos, false);
      this.cam.addShake(0.05, 0.12);
      return;
    }

    // Blocked intermediate: gather -> soaring jump over the blocker -> cushioned landing
    const dist = startPos.distanceTo(targetPos);
    const faceYaw = yawTo(startPos, targetPos);
    const dYaw = shortestAngleDiff(startYaw, faceYaw);
    const gatherDur = 0.20 / speedDiv;
    rig.playAnim('walk', { loop: true, speed: 1.15, fade: 0.12 });
    await this.tween(gatherDur, (t) => {
      if (this.generation !== gen) return;
      const p = easeOutCubic(t);
      rig.root.rotation.y = startYaw + dYaw * p * 0.85;
      rig.root.rotation.x = 0.08 * Math.sin(t * Math.PI);
    });
    if (this.generation !== gen) return;

    const curYaw = rig.root.rotation.y;
    const remYaw = shortestAngleDiff(curYaw, faceYaw);
    const dur = THREE.MathUtils.clamp((0.72 + dist * 0.075) / speedDiv, 0.55, 1.3);
    // A natural clearing hop over the blocking piece — never a soaring circus jump.
    const peakY = fast ? 0.48 : 0.7;
    rig.playAnim('run', { loop: true, speed: 1.3 * speedDiv, fade: 0.1 });

    await this.tween(dur, (t) => {
      if (this.generation !== gen) return;
      const { pos, vel } = smoothStep5(t);
      rig.root.position.lerpVectors(startPos, targetPos, pos);
      rig.root.position.y = Math.sin(t * Math.PI) * peakY;
      rig.root.rotation.y = curYaw + remYaw * easeOutCubic(Math.min(1, t * 3));
      rig.root.rotation.x = -Math.cos(t * Math.PI) * 0.12;
      rig.setAnimTimeScale((0.72 + vel * 0.45) * speedDiv);
    });
    if (this.generation !== gen) return;
    rig.root.rotation.x = 0;
    rig.root.position.y = 0;
    this.fx.spawnDust(targetPos, false);
    this.fx.spawnShockwave(targetPos, false, false);
    this.cam.addShake(0.12, 0.15);
    onLandNoop();
  }

  /**
   * SILENT Ally Victory Celebration: surviving allies silently lift/pump weapons on the MODEL layer.
   * Never touches root position/rotation, never takes `busy` (movement can cancel instantly), never resets dead rigs.
   */
  triggerAlliesCelebrate(allies: PieceRig[], killerColor: PieceColor, attackerSq: string): void {
    const gen = this.generation;
    const survivors = allies.filter((p) => p.alive && p.color === killerColor && !p.busy);

    survivors.forEach((ally, idx) => {
      const delay = ally.square === attackerSq ? 0.04 : 0.08 + (idx % 6) * 0.05;
      const seq = ally.getReactionSeq();
      void (async () => {
        await this.wait(delay);
        if (this.generation !== gen || !ally.alive || ally.busy || ally.getReactionSeq() !== seq) return;
        // Clamp the one-shot celebrate pose so the cross-fade back to idle blends from its final
        // pose instead of dropping both actions to the bind pose (which stood riders on horses).
        const dur = Math.max(1.08, ally.playAnim('celebrate', { loop: false, speed: 1.05, fade: 0.16, clamp: true }));
        const bounceDur = Math.min(dur, 1.3);
        await this.tween(bounceDur, (t) => {
          if (
            this.generation !== gen ||
            !ally.alive ||
            ally.busy ||
            ally.getReactionSeq() !== seq
          ) {
            return;
          }
          ally.model.position.y = Math.abs(Math.sin(t * Math.PI * 2.5)) * 0.07 * (1 - t * 0.45);
          ally.model.rotation.z = Math.sin(t * Math.PI * 4) * 0.025 * (1 - t);
        });
        if (this.generation !== gen || !ally.alive || ally.getReactionSeq() !== seq) return;
        ally.model.position.set(0, 0, 0);
        ally.model.rotation.set(0, 0, 0);
        if (!ally.busy) {
          ally.playAnim('idle', { loop: true, fade: 0.18 });
        }
      })();
    });
  }

  /**
   * SILENT Ally Shock Reaction: surviving allies flinch toward fallen ally on the MODEL layer only.
   * Root position/rotation stay authoritative; movement cancels it via reaction sequence; no long `busy`.
   */
  triggerAlliesShock(allies: PieceRig[], victimColor: PieceColor, fallenPos: THREE.Vector3): void {
    const gen = this.generation;
    const survivors = allies.filter((p) => p.alive && p.color === victimColor && !p.busy);

    survivors.forEach((ally) => {
      const dist = ally.root.position.distanceTo(fallenPos);
      const delay = THREE.MathUtils.clamp(dist * 0.025, 0.02, 0.24);
      const lookYaw = yawTo(ally.root.position, fallenPos);
      const localLook = shortestAngleDiff(ally.root.rotation.y, lookYaw);
      const worldRecoil = ally.root.position.clone().sub(fallenPos);
      worldRecoil.y = 0;
      if (worldRecoil.lengthSq() < 0.001) worldRecoil.set(0, 0, ally.color === 'w' ? 1 : -1);
      worldRecoil.normalize();
      const cos = Math.cos(ally.root.rotation.y);
      const sin = Math.sin(ally.root.rotation.y);
      const localX = worldRecoil.x * cos - worldRecoil.z * sin;
      const localZ = worldRecoil.x * sin + worldRecoil.z * cos;
      const strength = THREE.MathUtils.clamp(1.15 - dist * 0.055, 0.45, 1.0);
      const seq = ally.getReactionSeq();

      void (async () => {
        await this.wait(delay);
        if (this.generation !== gen || !ally.alive || ally.busy || ally.getReactionSeq() !== seq) return;
        await this.tween(0.95, (t) => {
          if (
            this.generation !== gen ||
            !ally.alive ||
            ally.busy ||
            ally.getReactionSeq() !== seq
          ) {
            return;
          }
          let shock = 0;
          if (t < 0.16) shock = easeOutCubic(t / 0.16);
          else if (t < 0.65) shock = 1.0 - (t - 0.16) * 0.15;
          else shock = (1.0 - 0.49 * 0.15) * (1 - easeInOutQuad((t - 0.65) / 0.35));
          const shudder = Math.sin(t * 44) * 0.022 * (1 - t) * strength;
          ally.model.rotation.y = localLook * 0.65 * shock;
          ally.model.position.set(
            localX * 0.16 * shock * strength + shudder,
            0,
            localZ * 0.16 * shock * strength
          );
        });
        if (this.generation !== gen || !ally.alive || ally.getReactionSeq() !== seq) return;
        ally.model.position.set(0, 0, 0);
        ally.model.rotation.set(0, 0, 0);
      })();
    });
  }

  /** Clear on-board side spot next to a capture square (kept inside the outer board edge). */
  private sideSpot(targetPos: THREE.Vector3, toTarget: THREE.Vector3, dist: number): THREE.Vector3 {
    const perp = new THREE.Vector3(-toTarget.z, 0, toTarget.x);
    // Choose the side pointing toward the board center (least clamping)
    if (perp.x * targetPos.x + perp.z * targetPos.z > 0) perp.negate();
    const p = targetPos
      .clone()
      .addScaledVector(perp, dist)
      .addScaledVector(toTarget, -0.35);
    p.x = THREE.MathUtils.clamp(p.x, -6.7, 6.7);
    p.z = THREE.MathUtils.clamp(p.z, -6.7, 6.7);
    p.y = 0;
    return p;
  }

  /**
   * Real skeletal collapse: full 0 A.D. death clip to completion, root shifts slightly along hit direction
   * (never scaled, never hidden, never reset!) and freezes for the corpse/dragger system.
   */
  private async defeatRealSkeletal(
    victim: PieceRig,
    attackerPos: THREE.Vector3,
    rng: () => number,
    pushDist = 0.62,
    hitDirOverride?: THREE.Vector3
  ): Promise<void> {
    const gen = this.generation;
    victim.alive = false;
    victim.busy = true;
    victim.cancelReaction();
    const hitDir = hitDirOverride ? hitDirOverride.clone() : victim.root.position.clone().sub(attackerPos);
    hitDir.y = 0;
    if (hitDir.lengthSq() < 0.001) hitDir.set(0, 0, 1);
    hitDir.normalize();
    const startPos = victim.root.position.clone();

    const useDeath2 = rng() < 0.5;
    const clipDur = victim.playAnim(useDeath2 ? 'death2' : 'death', {
      loop: false,
      speed: 1.02,
      fade: 0.1,
      clamp: true,
    });
    const fallDur = Math.max(0.9, clipDur);

    await this.tween(fallDur, (t) => {
      if (this.generation !== gen) return;
      const push = easeOutCubic(Math.min(1, t * 2.1));
      victim.root.position.set(
        startPos.x + hitDir.x * pushDist * push,
        startPos.y,
        startPos.z + hitDir.z * pushDist * push
      );
    });
    if (this.generation !== gen) return;
    victim.markDeadFrozen();
    this.fx.spawnDust(victim.root.position, victim.type === 'n' || victim.type === 'r');
  }

  /** Common walk/run approach to a melee stop position while turning both duellists to face each other. */
  private async approachDuellists(
    attacker: PieceRig,
    victim: PieceRig,
    startPos: THREE.Vector3,
    stopPos: THREE.Vector3,
    targetPos: THREE.Vector3,
    victimFace: number,
    gen: number,
    anim: 'walk' | 'run' = 'walk',
    speedMul = 1.0
  ): Promise<boolean> {
    const faceYaw = yawTo(startPos, targetPos);
    const startYaw = attacker.root.rotation.y;
    const dYaw = shortestAngleDiff(startYaw, faceYaw);
    const vYaw = victim.root.rotation.y;
    const vdYaw = shortestAngleDiff(vYaw, victimFace);
    const moveDist = startPos.distanceTo(stopPos);
    if (moveDist > 0.25) {
      attacker.playAnim(anim, { loop: true, speed: (anim === 'run' ? 1.3 : 1.28) * speedMul, fade: 0.12 });
      const dur = THREE.MathUtils.clamp((0.30 + moveDist * 0.092) * speedMul, 0.30, 0.88);
      await this.tween(dur, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        attacker.root.position.lerpVectors(startPos, stopPos, pos);
        attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.6));
        victim.root.rotation.y = vYaw + vdYaw * easeOutCubic(Math.min(1, t * 2.6));
        attacker.setAnimTimeScale((0.65 + vel * 0.55) * speedMul);
      });
    } else {
      await this.tween(0.24, (t) => {
        if (this.generation !== gen) return;
        attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(t);
        victim.root.rotation.y = vYaw + vdYaw * easeOutCubic(t);
      });
    }
    return this.generation === gen;
  }

  /** Attacker steps onto the conquered square while the victim collapses, then resets safely to idle. */
  private async advanceIntoSquare(
    attacker: PieceRig,
    fromPos: THREE.Vector3,
    targetPos: THREE.Vector3,
    gen: number,
    anim: 'walk' | 'run' = 'walk',
    dur = 0.44
  ): Promise<boolean> {
    attacker.playAnim(anim, { loop: true, speed: 1.2, fade: 0.15 });
    await this.tween(dur, (t) => {
      if (this.generation !== gen) return;
      const { pos, vel } = smoothStep5(t);
      attacker.root.position.lerpVectors(fromPos, targetPos, pos);
      attacker.setAnimTimeScale(0.6 + vel * 0.55);
    });
    if (this.generation !== gen) return false;
    attacker.root.position.copy(targetPos);
    attacker.resetPoseImmediate();
    return true;
  }

  /** Launch a visible lance/spear from the attacker and leave it embedded in the victim's body. */
  private embedLance(
    attacker: PieceRig,
    victim: PieceRig,
    hitPoint: THREE.Vector3,
    gen: number
  ): void {
    if (victim.type === 'r') return; // wooden chariot — no flesh to embed a lance
    const from = attacker.root.position
      .clone()
      .add(new THREE.Vector3(0, 1.35, 0))
      .addScaledVector(hitPoint.clone().sub(attacker.root.position).setY(0).normalize(), 0.55);
    void this.fx.thrustSpear(from, hitPoint, this.getSpearMats(attacker.color), 0.12).then((spear) => {
      if (this.generation !== gen || !victim.root.parent) {
        this.fx.releaseProjectile(spear);
        return;
      }
      victim.attachEmbedded(spear, true);
    });
  }

  /**
   * PAWN: smart shield + spear usage with seeded variations:
   * shield bash -> thrust, probing thrust -> bash -> thrust, or bash -> probe -> thrust.
   * Pure spear thrust FX (never sword crescents); empty-square moves never enter this method.
   */
  private async playPawnCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    faceYaw: number,
    victimFace: number,
    gen: number,
    rng: () => number
  ): Promise<void> {
    const stopPos = targetPos.clone().addScaledVector(toTarget, -1.5);
    stopPos.y = 0;
    if (!(await this.approachDuellists(attacker, victim, startPos, stopPos, targetPos, victimFace, gen, 'walk'))) {
      return;
    }

    const plans: Array<Array<'bash' | 'probe' | 'lethal'>> = [
      ['bash', 'lethal'],
      ['probe', 'bash', 'lethal'],
      ['bash', 'probe', 'lethal'],
    ];
    const plan = plans[Math.floor(rng() * plans.length) % plans.length];
    let strikeIdx = 0;

    for (const step of plan) {
      const role: StrikeRole = strikeIdx % 2 === 0 ? 'attack' : 'attack2';
      strikeIdx++;
      if (step === 'lethal') {
        attacker.playAnim(role, { loop: false, speed: 1.08, fade: 0.1, clamp: false });
        await this.wait(0.22);
        if (this.generation !== gen) return;
        const hitPt = victim.getHitPoint();
        this.audio.playSpearImpact();
        this.audio.playImpact(false);
        this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.02, 0.78), false);
        this.fx.spawnBlood(hitPt, toTarget, false);
        this.fx.spawnShockwave(targetPos, false, true);
        this.cam.addShake(0.2, 0.2);
        const deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, 0.6);
        await this.wait(0.1);
        if (this.generation !== gen) return;
        const stepFrom = attacker.root.position.clone();
        const advanced = await this.advanceIntoSquare(attacker, stepFrom, targetPos, gen, 'walk', 0.44);
        await deathTask;
        if (!advanced || this.generation !== gen) return;
        return;
      }

      attacker.playAnim(role, { loop: false, speed: 1.12, fade: 0.1, clamp: false });
      await this.wait(0.24);
      if (this.generation !== gen) return;
      const clashPt = victim.getHitPoint().addScaledVector(toTarget, -0.34);
      if (step === 'bash') {
        this.audio.playShieldBlock();
        this.fx.spawnSparks(clashPt, toTarget.clone().negate(), 14);
        this.fx.spawnShockwave(victim.root.position, false, false);
        this.cam.addShake(0.12, 0.14);
        // Shield shove nudge (returns cleanly to the square before any killing blow)
        const from = victim.root.position.clone();
        const shoved = from.clone().addScaledVector(toTarget, 0.16);
        await this.tween(0.16, (t) => {
          if (this.generation !== gen) return;
          victim.root.position.lerpVectors(from, shoved, Math.sin(t * Math.PI * 0.5));
        });
        if (this.generation !== gen) return;
        await this.tween(0.12, (t) => {
          if (this.generation !== gen) return;
          victim.root.position.lerpVectors(shoved, targetPos, easeInOutQuad(t));
        });
      } else {
        this.audio.playClash();
        this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.04, 0.62), false);
        this.fx.spawnSparks(clashPt, toTarget.clone().negate(), 10);
        this.cam.addShake(0.08, 0.12);
        await this.wait(0.1);
      }
      if (this.generation !== gen) return;
      victim.root.position.copy(targetPos);
    }
  }

  /**
   * QUEEN / KING: seeded sword combos alternating attack_01 / attack_02, double-edged slash arcs,
   * guard clash first, decisive crescent slash finisher. Sword users use sword arcs (never spear thrusts).
   */
  private async playSwordCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    faceYaw: number,
    victimFace: number,
    gen: number,
    rng: () => number
  ): Promise<void> {
    const stopPos = targetPos.clone().addScaledVector(toTarget, -1.45);
    stopPos.y = 0;
    if (!(await this.approachDuellists(attacker, victim, startPos, stopPos, targetPos, victimFace, gen, 'walk'))) {
      return;
    }

    const combos: Array<Array<StrikeRole | 'finisher'>> = [
      ['attack', 'finisher'],
      ['attack2', 'finisher'],
      ['attack', 'attack2', 'finisher'],
      ['attack2', 'attack', 'finisher'],
    ];
    const combo = combos[Math.floor(rng() * combos.length) % combos.length];
    const heavy = attacker.type === 'k';
    const side = rng() < 0.5 ? 1 : -1;
    let idx = 0;

    for (const step of combo) {
      const role: StrikeRole = step === 'finisher' ? (idx % 2 === 0 ? 'attack2' : 'attack') : step;
      idx++;
      if (step === 'finisher') {
        attacker.playAnim(role, { loop: false, speed: 1.08, fade: 0.1, clamp: false });
        await this.wait(0.22);
        if (this.generation !== gen) return;
        const hitPt = victim.getHitPoint();
        this.audio.playImpact(heavy);
        this.fx.spawnSlashArc(
          attacker.root.position,
          faceYaw,
          new THREE.Vector3(side * 0.08, 1.02, 0.88),
          true,
          -14 * side
        );
        this.fx.spawnBlood(hitPt, toTarget, heavy);
        this.fx.spawnShockwave(targetPos, heavy, true);
        this.cam.addShake(heavy ? 0.28 : 0.22, 0.24);
        const deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, heavy ? 0.68 : 0.62);
        await this.wait(0.12);
        if (this.generation !== gen) return;
        const stepFrom = attacker.root.position.clone();
        const advanced = await this.advanceIntoSquare(attacker, stepFrom, targetPos, gen, 'walk', 0.46);
        await deathTask;
        if (!advanced || this.generation !== gen) return;
        return;
      }

      attacker.playAnim(step, { loop: false, speed: 1.12, fade: 0.1, clamp: false });
      await this.wait(0.24);
      if (this.generation !== gen) return;
      const clashPt = victim.getHitPoint().addScaledVector(toTarget, -0.32);
      this.audio.playClash();
      this.fx.spawnSparks(clashPt, toTarget.clone().negate(), 14);
      this.fx.spawnSlashArc(
        attacker.root.position,
        faceYaw,
        new THREE.Vector3(side * (0.12 + idx * 0.04), 1.05, 0.78),
        false,
        side * (16 + idx * 10)
      );
      this.cam.addShake(0.12, 0.14);
      await this.wait(0.08);
      if (this.generation !== gen) return;
    }
  }

  /**
   * ROOK CHARIOT: seeded drive-by spear sweep or tight wheel-turn around the victim.
   * Chariot wheels never shrink or vanish; uses spear thrust FX, dust, heavy impact.
   */
  private async playChariotCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    fullDist: number,
    faceYaw: number,
    victimFace: number,
    gen: number,
    rng: () => number
  ): Promise<void> {
    const variant = rng() < 0.5 ? 'drive-by' : 'wheel-turn';
    const sideVec = new THREE.Vector3(-toTarget.z, 0, toTarget.x).multiplyScalar(rng() < 0.5 ? 1 : -1);

    if (variant === 'drive-by') {
      const passPos = targetPos
        .clone()
        .addScaledVector(toTarget, 1.5)
        .addScaledVector(sideVec, 1.15);
      passPos.y = 0;
      const chargeDur = THREE.MathUtils.clamp(0.52 + fullDist * 0.075, 0.5, 1.25);
      const startYaw = attacker.root.rotation.y;
      const chargeYaw = yawTo(startPos, passPos);
      const dYaw = shortestAngleDiff(startYaw, chargeYaw);
      const vYaw = victim.root.rotation.y;
      const vdYaw = shortestAngleDiff(vYaw, victimFace);
      attacker.playAnim('run', { loop: true, speed: 1.3, fade: 0.1 });
      let struck = false;
      let clashed = false;
      let deathTask: Promise<void> | null = null;
      const strikeU = 0.6;

      await this.tween(chargeDur, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        attacker.root.position.lerpVectors(startPos, passPos, pos);
        attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.2));
        attacker.root.rotation.z = Math.sin(t * Math.PI) * 0.03;
        victim.root.rotation.y = vYaw + vdYaw * easeOutCubic(Math.min(1, t * 2.4));
        attacker.setAnimTimeScale(0.7 + vel * 0.5);
        if (!clashed && t >= 0.42) {
          clashed = true;
          attacker.playAnim('attack', { loop: false, speed: 1.1, fade: 0.08, clamp: false });
          this.audio.playClash();
          this.fx.spawnSparks(
            victim.getHitPoint().addScaledVector(toTarget, -0.25),
            sideVec.clone().negate(),
            12
          );
        }
        if (!struck && t >= strikeU) {
          struck = true;
          const hitPt = victim.getHitPoint(1.15);
          this.audio.playSpearImpact();
          this.audio.playImpact(true);
          this.fx.spawnSpearThrust(
            attacker.root.position,
            attacker.root.rotation.y,
            new THREE.Vector3(0, 1.2, 0.4).addScaledVector(sideVec, -0.75),
            true
          );
          this.fx.spawnBlood(hitPt, sideVec.clone().negate(), true);
          this.fx.spawnShockwave(targetPos, true, true);
          this.cam.addShake(0.34, 0.28);
          deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, 0.7);
        }
      });
      if (this.generation !== gen) return;
      attacker.root.rotation.z = 0;

      // Wheel back onto the conquered square with a trailing dust plume
      const retStart = attacker.root.position.clone();
      const retYaw = attacker.root.rotation.y;
      const targetYaw = yawTo(retStart, targetPos);
      const dRet = shortestAngleDiff(retYaw, targetYaw);
      attacker.playAnim('run', { loop: true, speed: 1.15, fade: 0.12 });
      await this.tween(0.56, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        attacker.root.position.lerpVectors(retStart, targetPos, pos);
        attacker.root.rotation.y = retYaw + dRet * easeOutCubic(Math.min(1, t * 1.8));
        attacker.root.rotation.z = -Math.sin(t * Math.PI) * 0.05;
        attacker.setAnimTimeScale(0.7 + vel * 0.5);
        if (t > 0.2 && t < 0.85 && Math.floor(t * 10) % 3 === 0) {
          this.fx.spawnDust(attacker.root.position, false);
        }
      });
      if (this.generation !== gen) return;
      attacker.root.rotation.z = 0;
      attacker.root.position.copy(targetPos);
      this.fx.spawnDust(targetPos, true);
      this.cam.addShake(0.1, 0.14);
      attacker.resetPoseImmediate();
      if (deathTask) await deathTask;
      return;
    }

    // Wheel-turn: approach, carve a tight wheel arc, spear the victim, roll back onto the square
    const stopPos = targetPos.clone().addScaledVector(toTarget, -2.25);
    stopPos.y = 0;
    if (
      !(await this.approachDuellists(
        attacker,
        victim,
        startPos,
        stopPos,
        targetPos,
        victimFace,
        gen,
        'run',
        0.9
      ))
    ) {
      return;
    }
    const baseYaw = attacker.root.rotation.y;
    attacker.playAnim('run', { loop: true, speed: 1.05, fade: 0.12 });
    await this.tween(0.52, (t) => {
      if (this.generation !== gen) return;
      const ang = easeInOutQuad(t) * 1.55;
      attacker.root.position
        .copy(stopPos)
        .addScaledVector(sideVec, Math.sin(ang) * 0.72)
        .addScaledVector(toTarget, (1 - Math.cos(ang)) * 0.72);
      attacker.root.rotation.y = baseYaw + ang * 0.75;
      attacker.setAnimTimeScale(0.85);
      if (Math.floor(t * 8) !== Math.floor((t - 0.08) * 8)) {
        this.fx.spawnDust(attacker.root.position, false);
      }
    });
    if (this.generation !== gen) return;

    attacker.playAnim('attack', { loop: false, speed: 1.1, fade: 0.1, clamp: false });
    await this.wait(0.22);
    if (this.generation !== gen) return;
    const hitPt = victim.getHitPoint(1.2);
    this.audio.playSpearImpact();
    this.audio.playImpact(true);
    this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.2, 0.7), true);
    this.fx.spawnBlood(hitPt, toTarget, true);
    this.fx.spawnShockwave(targetPos, true, true);
    this.cam.addShake(0.34, 0.28);
    const deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, 0.7);
    await this.wait(0.08);
    if (this.generation !== gen) return;

    const fromPos = attacker.root.position.clone();
    const fromYaw = attacker.root.rotation.y;
    const endYaw = yawTo(fromPos, targetPos);
    const dEnd = shortestAngleDiff(fromYaw, endYaw);
    attacker.playAnim('run', { loop: true, speed: 1.15, fade: 0.12 });
    await this.tween(0.46, (t) => {
      if (this.generation !== gen) return;
      const { pos, vel } = smoothStep5(t);
      attacker.root.position.lerpVectors(fromPos, targetPos, pos);
      attacker.root.rotation.y = fromYaw + dEnd * easeOutCubic(Math.min(1, t * 2.2));
      attacker.setAnimTimeScale(0.68 + vel * 0.5);
    });
    if (this.generation !== gen) return;
    attacker.root.position.copy(targetPos);
    this.fx.spawnDust(targetPos, true);
    attacker.resetPoseImmediate();
    await deathTask;
  }

  /**
   * KNIGHT: clear L-path gallops around the corner then couches the lance for a melee impale;
   * only a blocked intermediate triggers the soaring parabolic leap. Slow impact near landing,
   * lance/spear thrust FX (never a sword slash), full collapse with no shrinking.
   */
  private async playKnightCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    fullDist: number,
    faceYaw: number,
    victimFace: number,
    gen: number,
    rng: () => number,
    knightRoute?: KnightRoute
  ): Promise<void> {
    const blocked = knightRoute?.blocked ?? true;

    if (!blocked && knightRoute) {
      // Clear L-path: walk first leg, gallop second leg, rein in before the victim, couch lance
      const corner = knightRoute.corner.clone();
      corner.y = 0;
      const aimDir = targetPos.clone().sub(corner);
      aimDir.y = 0;
      if (aimDir.lengthSq() < 0.001) aimDir.copy(toTarget);
      aimDir.normalize();
      const stopGap = 1.5;
      const strikeSpot = targetPos.clone().addScaledVector(aimDir, -stopGap);
      strikeSpot.y = 0;

      const vYaw0 = victim.root.rotation.y;
      const vdYaw = shortestAngleDiff(vYaw0, victimFace);
      const yaw1 = yawTo(startPos, corner);
      const yaw2 = yawTo(corner, targetPos);
      const sYaw = attacker.root.rotation.y;
      const d1 = shortestAngleDiff(sYaw, yaw1);
      attacker.playAnim('walk', { loop: true, speed: 1.05, fade: 0.14 });
      await this.tween(0.18, (t) => {
        if (this.generation !== gen) return;
        attacker.root.rotation.y = sYaw + d1 * easeOutCubic(t);
        victim.root.rotation.y = vYaw0 + vdYaw * easeOutCubic(Math.min(1, t * 0.6));
      });
      if (this.generation !== gen) return;

      const leg1 = startPos.distanceTo(corner);
      const dur1 = THREE.MathUtils.clamp(0.26 + leg1 * 0.09, 0.26, 1.05);
      await this.tween(dur1, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        attacker.root.position.lerpVectors(startPos, corner, pos);
        attacker.root.position.y = Math.abs(Math.sin(t * Math.PI * 2)) * 0.06;
        attacker.setAnimTimeScale(0.52 + vel * 0.58);
      });
      if (this.generation !== gen) return;
      attacker.root.position.copy(corner);
      attacker.root.position.y = 0;

      const cYaw = attacker.root.rotation.y;
      const cd = shortestAngleDiff(cYaw, yaw2);
      attacker.playAnim('walk', { loop: true, speed: 0.85, fade: 0.12 });
      await this.tween(0.16, (t) => {
        if (this.generation !== gen) return;
        attacker.root.rotation.y = cYaw + cd * easeInOutQuad(t);
        victim.root.rotation.y = vYaw0 + vdYaw * Math.min(1, 0.3 + t * 0.7);
      });
      if (this.generation !== gen) return;
      this.fx.spawnDust(corner, false);

      const leg2 = corner.distanceTo(strikeSpot);
      const dur2 = THREE.MathUtils.clamp(0.30 + leg2 * 0.1, 0.30, 1.15);
      attacker.playAnim('run', { loop: true, speed: 1.3, fade: 0.12 });
      await this.tween(dur2, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        attacker.root.position.lerpVectors(corner, strikeSpot, pos);
        attacker.root.position.y = Math.abs(Math.sin(t * Math.PI * 3)) * 0.09;
        attacker.root.rotation.x = Math.sin(t * Math.PI * 2) * 0.03;
        attacker.setAnimTimeScale(0.62 + vel * 0.55);
      });
      if (this.generation !== gen) return;
      attacker.root.position.copy(strikeSpot);
      attacker.root.rotation.y = yaw2;
      attacker.root.rotation.x = 0;
      attacker.root.position.y = 0;
      victim.root.rotation.y = victimFace;
      this.fx.spawnDust(strikeSpot, false);

      // Melee lance thrust
      attacker.playAnim('attack', { loop: false, speed: 1.12, fade: 0.08, clamp: false });
      await this.wait(0.18);
      if (this.generation !== gen) return;
      this.audio.playClash();
      this.fx.spawnSparks(victim.getHitPoint().addScaledVector(toTarget, -0.3), toTarget.clone().negate(), 10);
      await this.wait(0.1);
      if (this.generation !== gen) return;
      const curPos = attacker.root.position.clone();
      const hitPt = victim.getHitPoint(1.35);
      this.audio.playSpearImpact();
      this.audio.playImpact(true);
      this.fx.spawnSpearThrust(curPos, yaw2, new THREE.Vector3(0, 1.35, 0.45), true);
      this.fx.spawnBlood(hitPt, toTarget, true);
      this.fx.spawnShockwave(targetPos, true, true);
      this.cam.addShake(0.3, 0.26);
      this.embedLance(attacker, victim, hitPt, gen);
      const deathTask = this.defeatRealSkeletal(victim, curPos, rng, 0.64);
      await this.wait(0.1);
      if (this.generation !== gen) return;
      const advanced = await this.advanceIntoSquare(attacker, curPos, targetPos, gen, 'walk', 0.46);
      await deathTask;
      if (!advanced || this.generation !== gen) return;
      return;
    }

    // Blocked intermediate: soaring leap, guard break, lance impale near landing
    const startYaw = attacker.root.rotation.y;
    const dYaw = shortestAngleDiff(startYaw, faceYaw);
    const vYaw = victim.root.rotation.y;
    const vdYaw = shortestAngleDiff(vYaw, victimFace);
    // Impact late in the arc (near landing) with a slower full leap
    const strikeU = THREE.MathUtils.clamp(1 - 1.0 / Math.max(fullDist, 2.2), 0.7, 0.84);
    const peakY = 0.78;

    attacker.playAnim('walk', { loop: true, speed: 1.2, fade: 0.1 });
    await this.tween(0.22, (t) => {
      if (this.generation !== gen) return;
      const p = easeOutCubic(t);
      attacker.root.rotation.y = startYaw + dYaw * p * 0.85;
      victim.root.rotation.y = vYaw + vdYaw * p;
      attacker.root.rotation.x = 0.08 * Math.sin(t * Math.PI);
    });
    if (this.generation !== gen) return;

    const curYaw = attacker.root.rotation.y;
    const remYaw = shortestAngleDiff(curYaw, faceYaw);
    const leapDur = 1.02;
    attacker.playAnim('run', { loop: true, speed: 1.32, fade: 0.08 });
    let struck = false;
    let guardBreak = false;
    let deathTask: Promise<void> | null = null;

    await this.tween(leapDur, (t) => {
      if (this.generation !== gen) return;
      const { pos, vel } = smoothStep5(t);
      attacker.root.position.lerpVectors(startPos, targetPos, pos);
      attacker.root.position.y = Math.sin(t * Math.PI) * peakY;
      attacker.root.rotation.x = -Math.cos(t * Math.PI) * 0.11;
      if (t < 0.65) {
        attacker.root.rotation.y = curYaw + remYaw * easeOutCubic(Math.min(1, t / 0.55));
      }
      attacker.setAnimTimeScale(0.72 + vel * 0.42);

      if (!guardBreak && t >= strikeU - 0.16) {
        guardBreak = true;
        attacker.playAnim('attack', { loop: false, speed: 1.12, fade: 0.08, clamp: false });
        this.audio.playClash();
        this.fx.spawnSparks(victim.getHitPoint().addScaledVector(toTarget, -0.35), toTarget.clone().negate(), 14);
      }
      if (!struck && t >= strikeU) {
        struck = true;
        const hp = victim.getHitPoint(1.35);
        this.audio.playSpearImpact();
        this.audio.playImpact(true);
        this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.35, 0.35), true);
        this.fx.spawnBlood(hp, toTarget, true);
        this.fx.spawnShockwave(targetPos, true, true);
        this.cam.addShake(0.32, 0.26);
        this.embedLance(attacker, victim, hp, gen);
        deathTask = this.defeatRealSkeletal(victim, startPos, rng, 0.64);
      }
    });
    if (this.generation !== gen) return;

    attacker.root.rotation.x = 0;
    attacker.root.position.y = 0;
    attacker.root.rotation.y = attacker.facingYaw;
    this.fx.spawnDust(targetPos, true);
    this.cam.addShake(0.16, 0.18);
    attacker.root.position.copy(targetPos);
    attacker.resetPoseImmediate();
    if (deathTask) await deathTask;
  }

  /**
   * ELEPHANT vs FOOT/HORSE/CHARIOT: seeded tusk gore, trunk sweep or stomp takedown.
   * Heavy linear gore FX, dust & earth shockwaves; victim collapses fully (no scale tricks).
   */
  private async playElephantCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    faceYaw: number,
    victimFace: number,
    gen: number,
    rng: () => number
  ): Promise<void> {
    const variants = ['tusk', 'trunk', 'stomp'] as const;
    const variant = variants[Math.floor(rng() * variants.length) % variants.length];
    const stopPos = targetPos.clone().addScaledVector(toTarget, -2.35);
    stopPos.y = 0;
    if (
      !(await this.approachDuellists(attacker, victim, startPos, stopPos, targetPos, victimFace, gen, 'walk', 1.05))
    ) {
      return;
    }

    const perp = new THREE.Vector3(-toTarget.z, 0, toTarget.x);
    if (perp.x * targetPos.x + perp.z * targetPos.z > 0) perp.negate();
    let deathTask: Promise<void>;

    if (variant === 'tusk') {
      attacker.playAnim('attack', { loop: false, speed: 1.08, fade: 0.1, clamp: false });
      await this.wait(0.26);
      if (this.generation !== gen) return;
      const hitPt = victim.getHitPoint(1.05);
      this.audio.playImpact(true);
      this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.55, 1.05), true);
      this.fx.spawnSparks(hitPt, toTarget.clone().negate(), 16);
      this.fx.spawnBlood(hitPt, toTarget, true);
      this.fx.spawnShockwave(targetPos, true, true);
      this.cam.addShake(0.36, 0.3);
      deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, 0.85);
    } else if (variant === 'trunk') {
      attacker.playAnim('attack2', { loop: false, speed: 1.05, fade: 0.1, clamp: false });
      await this.wait(0.24);
      if (this.generation !== gen) return;
      this.audio.playImpact(true);
      this.fx.spawnDust(targetPos, true);
      this.fx.spawnShockwave(targetPos, true, true);
      this.fx.spawnBlood(victim.getHitPoint(), perp, true);
      this.fx.spawnSparks(victim.getHitPoint(), perp, 12);
      this.cam.addShake(0.38, 0.3);
      deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, 0.95, perp);
    } else {
      attacker.playAnim('attack', { loop: false, speed: 1.05, fade: 0.1, clamp: false });
      await this.wait(0.3);
      if (this.generation !== gen) return;
      attacker.playAnim('attack2', { loop: false, speed: 1.1, fade: 0.08, clamp: false });
      await this.wait(0.14);
      if (this.generation !== gen) return;
      this.audio.playImpact(true);
      this.audio.play('elephant_fall', 0.78, 0.08);
      this.fx.spawnDust(targetPos, true);
      this.fx.spawnShockwave(targetPos, true, true);
      this.fx.spawnBlood(victim.getHitPoint(0.6), perp, true);
      this.cam.addShake(0.44, 0.36);
      deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, 1.0, perp);
    }

    await this.wait(0.12);
    if (this.generation !== gen) return;
    const stepFrom = attacker.root.position.clone();
    const advanced = await this.advanceIntoSquare(attacker, stepFrom, targetPos, gen, 'walk', 0.64);
    await deathTask;
    if (!advanced || this.generation !== gen) return;
  }

  /** ELEPHANT vs ELEPHANT: tusks lock and shove in a dust-raising contest, then the winner gores the loser. */
  private async playElephantClash(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    victimFace: number,
    gen: number,
    rng: () => number
  ): Promise<void> {
    const stopPos = targetPos.clone().addScaledVector(toTarget, -2.55);
    stopPos.y = 0;
    if (
      !(await this.approachDuellists(attacker, victim, startPos, stopPos, targetPos, victimFace, gen, 'walk', 1.05))
    ) {
      return;
    }
    const faceYaw = yawTo(startPos, targetPos);
    const lockPt = stopPos.clone().lerp(targetPos, 0.55);
    lockPt.y = 1.55;

    attacker.playAnim('attack', { loop: false, speed: 1.06, fade: 0.1, clamp: false });
    victim.playAnim('attack', { loop: false, speed: 1.02, fade: 0.1, clamp: false });
    await this.wait(0.18);
    if (this.generation !== gen) return;
    this.audio.playClash();
    this.audio.play('elephant', 0.82, 0.05);
    this.fx.spawnSparks(lockPt, toTarget, 20);
    this.fx.spawnShockwave(targetPos, true, false);
    this.cam.addShake(0.26, 0.24);

    // Tusk-lock shoving contest
    await this.tween(0.72, (t) => {
      if (this.generation !== gen) return;
      const push = Math.sin(t * Math.PI * 2);
      attacker.root.position.copy(stopPos).addScaledVector(toTarget, 0.14 * Math.max(0, push));
      victim.root.position.copy(targetPos).addScaledVector(toTarget, -0.16 * Math.max(0, -push));
      attacker.root.rotation.x = 0.04 * Math.sin(t * Math.PI * 3);
      victim.root.rotation.x = -0.04 * Math.sin(t * Math.PI * 3);
    });
    if (this.generation !== gen) return;
    attacker.root.rotation.x = 0;
    victim.root.rotation.x = 0;
    attacker.root.position.copy(stopPos);
    victim.root.position.copy(targetPos);
    this.fx.spawnDust(stopPos, true);
    this.fx.spawnDust(targetPos, true);
    this.cam.addShake(0.12, 0.14);

    // Winning gore knocks the rival sideways onto a clear square
    attacker.playAnim('attack2', { loop: false, speed: 1.08, fade: 0.1, clamp: false });
    await this.wait(0.26);
    if (this.generation !== gen) return;
    const sideSpot = this.sideSpot(targetPos, toTarget, 1.65);
    const sideDir = sideSpot.clone().sub(targetPos);
    sideDir.y = 0;
    const sideDist = Math.max(0.6, sideDir.length());
    sideDir.normalize();
    const hitPt = victim.getHitPoint(1.45);
    this.audio.playSpearImpact();
    this.audio.playImpact(true);
    this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.55, 1.0), true);
    this.fx.spawnSparks(hitPt, sideDir.clone().negate(), 18);
    this.fx.spawnBlood(hitPt, toTarget, true);
    this.fx.spawnShockwave(targetPos, true, true);
    this.cam.addShake(0.42, 0.36);
    const deathTask = this.defeatRealSkeletal(victim, attacker.root.position, rng, sideDist, sideDir);

    await this.wait(0.14);
    if (this.generation !== gen) return;
    const stepFrom = attacker.root.position.clone();
    const advanced = await this.advanceIntoSquare(attacker, stepFrom, targetPos, gen, 'walk', 0.72);
    await deathTask;
    if (!advanced || this.generation !== gen) return;
  }

  /**
   * SPECIAL 2-SPEAR ELEPHANT TAKEDOWN:
   * - Never killed in 1 strike! ANY attacker uses a spear (Q/K swap sword -> Royal War Spear).
   * - Strike #1 wounds & embeds spear #1; Elephant trumpets & rears, stays STANDING!
   * - Strike #2 is a MELEE spear thrust for foot/chariot units; a knight only leaps if its L-path is blocked.
   * - Strike #2 embeds fatal spear #2 -> full 0 A.D. elephant collapse with dust, never any root scaling!
   */
  private async playElephantTakedown(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    startPos: THREE.Vector3,
    faceYaw: number,
    victimFace: number,
    toTarget: THREE.Vector3,
    gen: number,
    knightRoute?: KnightRoute
  ): Promise<void> {
    const stopPos = targetPos.clone().addScaledVector(toTarget, -2.95);
    stopPos.y = 0;
    const speedMul = attacker.type === 'n' ? 0.9 : 1.05;
    const spearMats = this.getSpearMats(attacker.color);
    attacker.setTemporarySpear(true, spearMats);

    if (
      !(await this.approachDuellists(
        attacker,
        victim,
        startPos,
        stopPos,
        targetPos,
        victimFace,
        gen,
        attacker.type === 'n' ? 'run' : 'walk',
        speedMul
      ))
    ) {
      return;
    }

    // ─── STRIKE #1: WOUNDING SPEAR (Elephant STAYS STANDING!) ───
    attacker.playAnim('attack', { loop: false, speed: 1.12, fade: 0.1, clamp: false });
    await this.wait(0.24);
    if (this.generation !== gen) return;
    this.audio.playSpearThrow();

    const s1From = attacker.getHitPoint(1.25).addScaledVector(toTarget, 0.5);
    const sidePerp = new THREE.Vector3(-toTarget.z, 0, toTarget.x);
    const s1To = targetPos
      .clone()
      .add(new THREE.Vector3(0, 2.05, 0))
      .addScaledVector(sidePerp, 0.44)
      .addScaledVector(toTarget, -0.45);
    const spear1 = await this.fx.flySpear(s1From, s1To, spearMats, 0.32, 0.78);
    if (this.generation !== gen) {
      this.fx.releaseProjectile(spear1);
      return;
    }

    victim.attachEmbedded(spear1, true);
    this.audio.playSpearImpact();
    this.audio.play('elephant', 0.92, 0.06);
    this.fx.spawnSparks(s1To, toTarget.clone().negate(), 12);
    this.fx.spawnBlood(s1To, toTarget, false);
    this.fx.spawnShockwave(targetPos, false, false);
    this.cam.addShake(0.22, 0.22);

    // Elephant rears in wounded rage — DOES NOT DIE on Strike #1!
    victim.playAnim('attack', { loop: false, speed: 1.05, fade: 0.12, clamp: false });
    await this.wait(0.72);
    if (this.generation !== gen) return;
    this.fx.spawnDust(targetPos, true);

    // ─── STRIKE #2: FATAL MELEE / LEAP SPEAR ───
    attacker.playAnim('attack2', { loop: false, speed: 1.08, fade: 0.1, clamp: false });
    this.audio.playSpearThrow();
    const s2To = targetPos
      .clone()
      .add(new THREE.Vector3(0, 1.88, 0))
      .addScaledVector(sidePerp, -0.36)
      .addScaledVector(toTarget, -0.38);

    let spear2: THREE.Group;
    if (attacker.type === 'n') {
      const blocked = knightRoute?.blocked ?? true;
      if (blocked) {
        const leapStart = attacker.root.position.clone();
        const landSpot = targetPos.clone().addScaledVector(toTarget, -2.0);
        landSpot.y = 0;
        const spear2Promise = this.fx.flySpear(
          leapStart.clone().add(new THREE.Vector3(0, 1.38, 0)),
          s2To,
          spearMats,
          0.32,
          0.9
        );
        attacker.playAnim('run', { loop: true, speed: 1.25, fade: 0.1 });
        await this.tween(0.52, (t) => {
          if (this.generation !== gen) return;
          const { pos } = smoothStep5(t);
          attacker.root.position.lerpVectors(leapStart, landSpot, pos);
          attacker.root.position.y = Math.sin(t * Math.PI) * 0.72;
          attacker.root.rotation.x = -Math.cos(t * Math.PI) * 0.1;
        });
        attacker.root.rotation.x = 0;
        spear2 = await spear2Promise;
        if (this.generation !== gen) {
          this.fx.releaseProjectile(spear2);
          return;
        }
      } else {
        // Clear L-path: rein in on the ground to melee range instead of leaping
        const closeSpot = targetPos.clone().addScaledVector(toTarget, -1.78);
        closeSpot.y = 0;
        const fromPos = attacker.root.position.clone();
        attacker.playAnim('run', { loop: true, speed: 1.25, fade: 0.1 });
        await this.tween(0.34, (t) => {
          if (this.generation !== gen) return;
          const { pos, vel } = smoothStep5(t);
          attacker.root.position.lerpVectors(fromPos, closeSpot, pos);
          attacker.setAnimTimeScale(0.65 + vel * 0.5);
        });
        if (this.generation !== gen) return;
        attacker.root.position.copy(closeSpot);
        attacker.playAnim('attack2', { loop: false, speed: 1.08, fade: 0.08, clamp: false });
        await this.wait(0.16);
        if (this.generation !== gen) return;
        spear2 = await this.fx.thrustSpear(
          attacker.getHitPoint(1.35).addScaledVector(toTarget, 0.6),
          s2To,
          spearMats,
          0.14
        );
        if (this.generation !== gen) {
          this.fx.releaseProjectile(spear2);
          return;
        }
      }
    } else {
      // Foot / chariot units close distance and drive the second spear home in melee
      const closeGap = attacker.type === 'r' ? 2.0 : 1.72;
      const closeSpot = targetPos.clone().addScaledVector(toTarget, -closeGap);
      closeSpot.y = 0;
      const fromPos = attacker.root.position.clone();
      attacker.playAnim(attacker.type === 'r' ? 'run' : 'walk', { loop: true, speed: 1.25, fade: 0.12 });
      await this.tween(0.32, (t) => {
        if (this.generation !== gen) return;
        const { pos, vel } = smoothStep5(t);
        attacker.root.position.lerpVectors(fromPos, closeSpot, pos);
        attacker.setAnimTimeScale(0.62 + vel * 0.52);
      });
      if (this.generation !== gen) return;
      attacker.root.position.copy(closeSpot);
      attacker.playAnim('attack2', { loop: false, speed: 1.08, fade: 0.08, clamp: false });
      await this.wait(0.16);
      if (this.generation !== gen) return;
      spear2 = await this.fx.thrustSpear(
        attacker.getHitPoint(1.3).addScaledVector(toTarget, 0.55),
        s2To,
        spearMats,
        0.14
      );
      if (this.generation !== gen) {
        this.fx.releaseProjectile(spear2);
        return;
      }
    }

    victim.attachEmbedded(spear2, true);
    this.audio.playSpearImpact();
    this.audio.playImpact(true);
    this.fx.spawnSpearThrust(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.4, 0.8), true);
    this.fx.spawnBlood(s2To, toTarget, true);
    this.fx.spawnSparks(s2To, toTarget.clone().negate(), 14);
    this.fx.spawnShockwave(targetPos, true, true);
    this.cam.addShake(0.36, 0.34);

    // ─── REAL 0 A.D. ELEPHANT FULL COLLAPSE (never scaled, never sunk) ───
    victim.alive = false;
    const eleDur = victim.playAnim('death', { loop: false, speed: 0.72, fade: 0.14, clamp: true });
    const collapseDur = Math.max(2.0, eleDur);
    let dustStage1 = false;
    let dustStage2 = false;

    await this.tween(collapseDur, (t) => {
      if (this.generation !== gen) return;
      if (!dustStage1 && t > 0.38) {
        dustStage1 = true;
        this.fx.spawnDust(targetPos, true);
        this.cam.addShake(0.22, 0.24);
      }
      if (!dustStage2 && t > 0.72) {
        dustStage2 = true;
        this.fx.spawnDust(targetPos, true);
        this.fx.spawnShockwave(targetPos, true, false);
        this.audio.play('elephant_fall', 0.9, 0.04);
        this.cam.addShake(0.42, 0.36);
      }
    });
    if (this.generation !== gen) return;
    victim.markDeadFrozen();
    await this.wait(0.38);
    if (this.generation !== gen) return;

    // Attacker claims the square while the fallen elephant is eased onto a clear side spot
    attacker.setTemporarySpear(false, null);
    const curAttPos = attacker.root.position.clone();
    const victimStart = victim.root.position.clone();
    const sideSpot = this.sideSpot(targetPos, toTarget, 1.55);
    attacker.playAnim('walk', { loop: true, speed: 1.12, fade: 0.14 });
    await this.tween(0.6, (t) => {
      if (this.generation !== gen) return;
      const { pos, vel } = smoothStep5(t);
      attacker.root.position.lerpVectors(curAttPos, targetPos, pos);
      attacker.setAnimTimeScale(0.58 + vel * 0.5);
      victim.root.position.lerpVectors(victimStart, sideSpot, easeInOutQuad(t));
    });
    if (this.generation !== gen) return;
    victim.root.position.copy(sideSpot);
    attacker.root.position.copy(targetPos);
    attacker.resetPoseImmediate();
  }

  async playCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    cinematic: boolean,
    allPieces: PieceRig[],
    knightRoute?: KnightRoute,
    seed?: string
  ): Promise<void> {
    const gen = this.generation;
    attacker.cancelReaction();
    victim.cancelReaction();
    const startPos = attacker.root.position.clone();
    const faceYaw = yawTo(startPos, targetPos);
    const victimFace = yawTo(targetPos, startPos);
    const toTarget = targetPos.clone().sub(startPos);
    const fullDist = toTarget.length();
    if (fullDist < 0.001) return;
    toTarget.divideScalar(fullDist);
    const rng = makeRng(
      hashSeed(seed ?? `${attacker.type}${attacker.color}:${victim.type}${victim.color}:${attacker.square}>${victim.square}`)
    );

    attacker.busy = true;
    victim.busy = true;

    if (cinematic) {
      const wide =
        victim.type === 'b' || victim.type === 'r' || attacker.type === 'b' || attacker.type === 'r';
      const blockers = allPieces.filter((p) => p.alive).map((p) => p.root.position);
      this.cam.focusDuel(startPos, targetPos, wide, blockers);
    }
    this.audio.playCharge(attacker.type);

    if (victim.type === 'b') {
      if (attacker.type === 'b') {
        await this.playElephantClash(attacker, victim, targetPos, startPos, toTarget, victimFace, gen, rng);
      } else {
        await this.playElephantTakedown(
          attacker,
          victim,
          targetPos,
          startPos,
          faceYaw,
          victimFace,
          toTarget,
          gen,
          knightRoute
        );
      }
    } else if (attacker.type === 'n') {
      await this.playKnightCapture(
        attacker,
        victim,
        targetPos,
        startPos,
        toTarget,
        fullDist,
        faceYaw,
        victimFace,
        gen,
        rng,
        knightRoute
      );
    } else if (attacker.type === 'r') {
      await this.playChariotCapture(
        attacker,
        victim,
        targetPos,
        startPos,
        toTarget,
        fullDist,
        faceYaw,
        victimFace,
        gen,
        rng
      );
    } else if (attacker.type === 'b') {
      await this.playElephantCapture(
        attacker,
        victim,
        targetPos,
        startPos,
        toTarget,
        faceYaw,
        victimFace,
        gen,
        rng
      );
    } else if (attacker.type === 'p') {
      await this.playPawnCapture(
        attacker,
        victim,
        targetPos,
        startPos,
        toTarget,
        faceYaw,
        victimFace,
        gen,
        rng
      );
    } else {
      await this.playSwordCapture(
        attacker,
        victim,
        targetPos,
        startPos,
        toTarget,
        faceYaw,
        victimFace,
        gen,
        rng
      );
    }

    if (this.generation !== gen) return;

    // Trigger SILENT ally shock & SILENT weapon-lift celebration (model-layer, cancelable)
    this.triggerAlliesShock(allPieces, victim.color, victim.root.position.clone());
    this.triggerAlliesCelebrate(allPieces, attacker.color, attacker.square);
    await this.wait(0.3);
    if (this.generation !== gen) return;
    if (cinematic) this.cam.restoreAfterAction();
  }

  /**
   * CHECKMATE SEQUENCE:
   * If defeated King still has >= 1 living ally on the board:
   *   11 seeded fletched arrows rain from off-screen on opponent's side with real CC0 bow/volley/impact SFX!
   *   Surviving allies silently recoil in shock; the King collapses fully (never shrunk/reset) and stays as a corpse.
   */
  async playCheckmateSequence(
    king: PieceRig,
    attackerColor: PieceColor,
    allPieces: PieceRig[],
    seed?: string
  ): Promise<void> {
    const gen = this.generation;
    const rng = makeRng(hashSeed(seed ?? `checkmate:${king.square}:${attackerColor}`));
    const livingAllies = allPieces.filter((p) => p.alive && p.color === king.color && p !== king);
    const kingPos = king.root.position.clone();
    king.cancelReaction();
    king.busy = true;

    this.audio.play('checkmate', 0.9, 0.02);

    if (livingAllies.length > 0) {
      this.cam.focusArrowVolley(kingPos, attackerColor);
      this.triggerAlliesShock(allPieces, king.color, kingPos);
      await this.wait(0.35);
      if (this.generation !== gen) return;

      this.audio.playBowRelease();
      this.audio.playArrowVolley();

      const oppDirZ = attackerColor === 'w' ? 1 : -1;
      const totalArrows = 11;
      const arrowPromises: Array<Promise<void>> = [];

      for (let i = 0; i < totalArrows; i++) {
        const launchDelay = i * 0.1;
        arrowPromises.push(
          (async () => {
            await this.wait(launchDelay);
            if (this.generation !== gen) return;

            const origin = new THREE.Vector3(
              kingPos.x + (rng() - 0.5) * 6.5,
              11.5 + rng() * 2.5,
              kingPos.z + oppDirZ * (15.5 + rng() * 3.5)
            );
            const hitsKing = i >= 3;
            const target = hitsKing
              ? new THREE.Vector3(
                  kingPos.x + (rng() - 0.5) * 0.36,
                  0.82 + rng() * 0.52,
                  kingPos.z + (rng() - 0.5) * 0.28
                )
              : new THREE.Vector3(
                  kingPos.x + Math.cos((i / 3) * Math.PI * 2 + 0.5) * (0.95 + rng() * 0.3),
                  0.08,
                  kingPos.z + Math.sin((i / 3) * Math.PI * 2 + 0.5) * (0.95 + rng() * 0.3)
                );

            if (i % 2 === 0) this.audio.playArrowWhistle();
            const arrow = await this.fx.flyArrow(origin, target, 0.32 + rng() * 0.08, 0.9);
            if (this.generation !== gen) {
              this.fx.releaseProjectile(arrow);
              return;
            }

            if (hitsKing) {
              king.attachEmbedded(arrow, false);
              this.audio.playArrowHit(true);
              this.fx.spawnBlood(target, new THREE.Vector3(0, 0.2, -oppDirZ), i >= 8);
              this.fx.spawnSparks(target, new THREE.Vector3(0, 1, 0), 5);
              this.cam.addShake(i >= 8 ? 0.24 : 0.12, 0.16);
            } else {
              // Ground arrows are short-lived battlefield debris, never permanent markers at the kill square.
              this.fx.trackLooseObject(arrow, 0.55 + rng() * 0.35);
              this.fx.spawnDust(target, false);
              this.fx.spawnSparks(target, new THREE.Vector3(0, 1, 0), 4);
              this.audio.playArrowHit(false);
            }
          })()
        );
      }

      await Promise.all(arrowPromises);
      if (this.generation !== gen) return;
      await this.wait(0.2);
      if (this.generation !== gen) return;
    } else {
      const blockers = allPieces.filter((p) => p.alive).map((p) => p.root.position);
      this.cam.focusDuel(
        kingPos.clone().add(new THREE.Vector3(0, 0, attackerColor === 'w' ? 3 : -3)),
        kingPos,
        false,
        blockers
      );
      await this.wait(0.28);
      if (this.generation !== gen) return;
    }

    king.alive = false;
    const dur = Math.max(1.1, king.playAnim('death', { loop: false, speed: 0.88, fade: 0.12, clamp: true }));
    await this.wait(dur);
    if (this.generation !== gen) return;
    king.markDeadFrozen();
    this.fx.spawnDust(kingPos, true);
    this.fx.spawnShockwave(kingPos, true, true);
    this.audio.playImpact(true);
    this.cam.addShake(0.28, 0.26);
    this.audio.playVictory();
    this.triggerAlliesCelebrate(allPieces, attackerColor, '');
    await this.wait(0.25);
    if (this.generation !== gen) return;
    this.cam.restoreAfterAction();
  }
}

function onLandNoop(): void {
  // Kept for readability of landing punctuation in horse jump path
}
