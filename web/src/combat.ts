import * as THREE from 'three';
import type { PieceColor } from './types';
import type { AudioEngine } from './audio';
import type { CameraRig } from './cameraRig';
import type { FxSystem, SpearMaterials } from './fx';
import type { PieceRig } from './pieceRig';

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

function yawTo(from: THREE.Vector3, to: THREE.Vector3): number {
  return Math.atan2(to.x - from.x, to.z - from.z);
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

interface ActiveAnim {
  duration: number;
  elapsed: number;
  onUpdate: (t: number, dt: number) => void;
  resolve: () => void;
}

export class CombatDirector {
  private readonly anims: ActiveAnim[] = [];
  private generation = 0;
  private hitStopTimer = 0;

  constructor(
    private readonly fx: FxSystem,
    private readonly audio: AudioEngine,
    private readonly cam: CameraRig,
    private readonly getSpearMats: (color: PieceColor) => SpearMaterials
  ) {}

  cancelAll(): void {
    this.generation++;
    this.hitStopTimer = 0;
    const copy = this.anims.splice(0, this.anims.length);
    for (const a of copy) {
      a.resolve();
    }
  }

  getGeneration(): number {
    return this.generation;
  }

  /** Brief freeze-frame on heavy clashes/kills so strikes feel weighty & cinematic. */
  isHitStopped(): boolean {
    return this.hitStopTimer > 0;
  }

  private triggerHitStop(sec = 0.065): void {
    this.hitStopTimer = Math.max(this.hitStopTimer, sec);
  }

  update(dt: number): void {
    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
      return;
    }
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

  /** Guarantee camera finishes framing the clash BEFORE any strike swings! */
  private async waitForCameraFrame(maxWait = 0.56): Promise<void> {
    const gen = this.generation;
    let waited = 0;
    while (waited < maxWait && !this.cam.isSettled(1.1) && this.generation === gen) {
      await this.wait(0.05);
      waited += 0.05;
    }
    if (this.generation === gen && waited < 0.24) {
      await this.wait(0.24 - waited);
    }
  }

  async animateMove(
    rig: PieceRig,
    targetPos: THREE.Vector3,
    fast = false,
    onLand?: () => void
  ): Promise<void> {
    const gen = this.generation;
    const startPos = rig.root.position.clone();
    const dist = startPos.distanceTo(targetPos);
    const faceYaw = yawTo(startPos, targetPos);
    rig.busy = true;
    this.audio.playMove(rig.type);

    const speedDiv = fast ? 1.85 : 1.0;

    if (rig.type === 'n') {
      const dur = THREE.MathUtils.clamp((0.56 + dist * 0.05) / speedDiv, 0.30, 0.88);
      const peakY = fast ? 1.45 : 2.15;
      const startYaw = rig.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);
      rig.playAnim('run', { loop: true, speed: 1.45, fade: 0.1 });

      await this.tween(dur, (t) => {
        if (this.generation !== gen) return;
        const p = easeInOutQuad(t);
        rig.root.position.lerpVectors(startPos, targetPos, p);
        rig.root.position.y = Math.sin(t * Math.PI) * peakY;
        rig.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.5));
      });
      if (this.generation !== gen) return;
      this.fx.spawnDust(targetPos, false);
      this.fx.spawnShockwave(targetPos, false, false);
      this.cam.addShake(0.14, 0.16);
      onLand?.();
    } else {
      const dur = THREE.MathUtils.clamp((0.30 + dist * 0.072) / speedDiv, 0.24, 0.96);
      const startYaw = rig.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);
      rig.playAnim(rig.type === 'r' ? 'run' : 'walk', { loop: true, speed: fast ? 1.9 : 1.35, fade: 0.1 });

      await this.tween(dur, (t) => {
        if (this.generation !== gen) return;
        const p = easeInOutQuad(t);
        rig.root.position.lerpVectors(startPos, targetPos, p);
        rig.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 3.0));
      });
      if (this.generation !== gen) return;
      if (rig.type === 'b' || rig.type === 'r') {
        this.fx.spawnDust(targetPos, rig.type === 'b');
        this.cam.addShake(rig.type === 'b' ? 0.16 : 0.09, 0.18);
      }
      onLand?.();
    }

    if (this.generation === gen) {
      const curYaw = rig.root.rotation.y;
      const backDiff = shortestAngleDiff(curYaw, rig.facingYaw);
      await this.tween(0.16 / speedDiv, (t) => {
        rig.root.rotation.y = curYaw + backDiff * easeOutCubic(t);
      });
      rig.root.position.copy(targetPos);
      rig.resetPoseImmediate();
    }
  }

  /**
   * SILENT Ally Victory Celebration: surviving allies play real 0 A.D. promotion weapon-pump anim!
   * ZERO audio calls — strictly silent per user request.
   */
  triggerAlliesCelebrate(allies: PieceRig[], killerColor: PieceColor, attackerSq: string): void {
    const gen = this.generation;
    const survivors = allies.filter((p) => p.alive && p.color === killerColor && !p.busy);

    survivors.forEach((ally, idx) => {
      const delay = ally.square === attackerSq ? 0.04 : 0.08 + (idx % 6) * 0.05;
      void (async () => {
        await this.wait(delay);
        if (this.generation !== gen || !ally.alive || ally.busy) return;
        ally.busy = true;
        const dur = Math.max(1.25, ally.playAnim('celebrate', { loop: false, speed: 1.0, fade: 0.12, clamp: false }));
        await this.wait(Math.min(1.65, dur));
        if (this.generation === gen && ally.alive) {
          ally.resetPoseImmediate();
        }
      })();
    });
  }

  /**
   * SILENT Ally Shock Reaction: surviving allies turn sharply toward fallen ally & flinch back!
   * ZERO audio calls — strictly silent per user request.
   */
  triggerAlliesShock(allies: PieceRig[], victimColor: PieceColor, fallenPos: THREE.Vector3): void {
    const gen = this.generation;
    const survivors = allies.filter((p) => p.alive && p.color === victimColor && !p.busy);

    survivors.forEach((ally) => {
      const dist = ally.root.position.distanceTo(fallenPos);
      const delay = THREE.MathUtils.clamp(dist * 0.025, 0.02, 0.25);
      const lookYaw = yawTo(ally.root.position, fallenPos);
      const startYaw = ally.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, lookYaw);
      const basePos = ally.root.position.clone();
      const recoil = ally.root.position.clone().sub(fallenPos);
      recoil.y = 0;
      if (recoil.lengthSq() < 0.001) recoil.set(0, 0, ally.color === 'w' ? 1 : -1);
      recoil.normalize();
      const strength = THREE.MathUtils.clamp(1.15 - dist * 0.055, 0.45, 1.0);

      void (async () => {
        await this.wait(delay);
        if (this.generation !== gen || !ally.alive || ally.busy) return;
        ally.busy = true;

        await this.tween(1.05, (t) => {
          if (this.generation !== gen || !ally.alive) return;
          let shock = 0;
          if (t < 0.16) shock = easeOutCubic(t / 0.16);
          else if (t < 0.68) shock = 1.0 - (t - 0.16) * 0.15;
          else shock = (1.0 - 0.52 * 0.15) * (1 - easeInOutQuad((t - 0.68) / 0.32));
          const shudder = Math.sin(t * 48) * 0.028 * (1 - t) * strength;
          ally.root.rotation.y = startYaw + dYaw * 0.65 * shock;
          ally.root.position.set(
            basePos.x + recoil.x * 0.18 * shock * strength + shudder,
            basePos.y,
            basePos.z + recoil.z * 0.18 * shock * strength
          );
        });

        if (this.generation === gen && ally.alive) {
          ally.root.position.copy(basePos);
          ally.resetPoseImmediate();
        }
      })();
    });
  }

  /**
   * Real skeletal death collapse using 0 A.D. death_a / death_b / horse_death / chariot_death clips!
   * Holds the fallen body clearly visible on granite before gentle dignified sink.
   */
  private async defeatRealSkeletal(victim: PieceRig, attackerPos: THREE.Vector3): Promise<void> {
    const gen = this.generation;
    victim.alive = false;
    victim.busy = true;
    const hitDir = victim.root.position.clone().sub(attackerPos);
    hitDir.y = 0;
    if (hitDir.lengthSq() < 0.001) hitDir.set(0, 0, 1);
    hitDir.normalize();
    const startPos = victim.root.position.clone();

    const clipDur = victim.playAnim(Math.random() < 0.5 ? 'death' : 'death2', {
      loop: false,
      speed: 0.92,
      fade: 0.08,
      clamp: true,
    });
    const fallDur = Math.max(1.05, Math.min(1.55, clipDur));

    await this.tween(fallDur, (t) => {
      if (this.generation !== gen) return;
      const push = easeOutCubic(Math.min(1, t * 2.2));
      victim.root.position.set(
        startPos.x + hitDir.x * 0.34 * push,
        startPos.y,
        startPos.z + hitDir.z * 0.34 * push
      );
    });
    if (this.generation !== gen) return;
    victim.markDeadFrozen();
    this.fx.spawnDust(victim.root.position, victim.type === 'n' || victim.type === 'r');

    // Dramatic beat so the player clearly sees the fallen body & organic blood splatter!
    await this.wait(0.75);
    if (this.generation !== gen) return;

    const endY = victim.root.position.y;
    await this.tween(0.45, (t) => {
      if (this.generation !== gen) return;
      victim.root.position.y = endY - easeInOutQuad(t) * 1.1;
    });
    victim.root.visible = false;
    victim.clearEmbedded();
  }

  /**
   * SPECIAL 2-SPEAR ELEPHANT TAKEDOWN:
   * - Never killed in 1 strike! ANY attacker uses a spear (Queen/King swap sword -> Royal War Spear).
   * - Strike #1 wounds & embeds spear #1; Elephant trumpets, plays attack recoil, stays STANDING!
   * - Strike #2 embeds fatal spear #2 -> real 0 A.D. elephant_asian_death.glb slow collapse!
   */
  private async playElephantTakedown(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    cinematic: boolean,
    allPieces: PieceRig[]
  ): Promise<void> {
    const gen = this.generation;
    const startPos = attacker.root.position.clone();
    const faceYaw = yawTo(startPos, targetPos);
    const victimFace = yawTo(targetPos, startPos);
    const toTarget = targetPos.clone().sub(startPos).normalize();
    const stopPos = targetPos.clone().addScaledVector(toTarget, -2.75);
    stopPos.y = 0;
    const dist = startPos.distanceTo(stopPos);

    attacker.busy = true;
    victim.busy = true;
    const spearMats = this.getSpearMats(attacker.color);
    attacker.setTemporarySpear(true, spearMats);

    if (cinematic) {
      this.cam.focusDuel(startPos, targetPos, true, allPieces.filter((p) => p.alive).map((p) => p.root.position));
      await this.waitForCameraFrame(0.58);
      if (this.generation !== gen) return;
    }

    this.audio.playCharge(attacker.type);

    const startYaw = attacker.root.rotation.y;
    const dYaw = shortestAngleDiff(startYaw, faceYaw);
    const vStartYaw = victim.root.rotation.y;
    const vdYaw = shortestAngleDiff(vStartYaw, victimFace);
    if (dist > 0.35) {
      attacker.playAnim(attacker.type === 'n' ? 'run' : 'walk', { loop: true, speed: 1.4, fade: 0.1 });
      await this.tween(Math.min(0.65, 0.25 + dist * 0.08), (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(startPos, stopPos, easeInOutQuad(t));
        attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.6));
        victim.root.rotation.y = vStartYaw + vdYaw * easeOutCubic(Math.min(1, t * 2.0));
      });
    } else {
      attacker.root.rotation.y = faceYaw;
      victim.root.rotation.y = victimFace;
    }
    if (this.generation !== gen) return;

    // ─── STRIKE #1: WOUNDING SPEAR (Elephant STAYS STANDING!) ───
    attacker.playAnim('attack', { loop: false, speed: 1.15, fade: 0.08, clamp: false });
    await this.wait(0.28);
    if (this.generation !== gen) return;
    this.audio.playSpearThrow();

    const s1From = attacker.getHitPoint(1.5).addScaledVector(toTarget, 0.55);
    const sidePerp = new THREE.Vector3(-toTarget.z, 0, toTarget.x);
    const s1To = targetPos
      .clone()
      .add(new THREE.Vector3(0, 1.82, 0))
      .addScaledVector(sidePerp, 0.42)
      .addScaledVector(toTarget, -0.45);
    const spear1 = await this.fx.flySpear(s1From, s1To, spearMats, 0.32, 0.85);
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
    this.cam.addShake(0.28, 0.25);
    this.triggerHitStop(0.065);

    // Elephant rears/attacks in wounded rage — DOES NOT DIE on Strike #1!
    victim.playAnim('attack', { loop: false, speed: 1.0, fade: 0.1, clamp: false });
    await this.wait(1.05);
    if (this.generation !== gen) return;
    this.fx.spawnDust(targetPos, true);

    // ─── STRIKE #2: FATAL SPEAR ───
    attacker.playAnim('attack2', { loop: false, speed: 1.15, fade: 0.08, clamp: false });
    this.audio.playSpearThrow();
    const s2From = attacker.getHitPoint(1.55).addScaledVector(toTarget, 0.55);
    const s2To = targetPos
      .clone()
      .add(new THREE.Vector3(0, 1.66, 0))
      .addScaledVector(sidePerp, -0.35)
      .addScaledVector(toTarget, -0.38);

    let spear2: THREE.Group;
    if (attacker.type === 'n') {
      const leapStart = attacker.root.position.clone();
      const landSpot = targetPos.clone().addScaledVector(toTarget, -1.85);
      landSpot.y = 0;
      const spear2Promise = this.fx.flySpear(
        leapStart.clone().add(new THREE.Vector3(0, 2.2, 0)),
        s2To,
        spearMats,
        0.34,
        0.95
      );
      await this.tween(0.46, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(leapStart, landSpot, easeInOutQuad(t));
        attacker.root.position.y = Math.sin(t * Math.PI) * 2.2;
      });
      spear2 = await spear2Promise;
    } else {
      await this.wait(0.22);
      spear2 = await this.fx.flySpear(s2From, s2To, spearMats, 0.30, 0.58);
    }
    if (this.generation !== gen) {
      this.fx.releaseProjectile(spear2);
      return;
    }

    victim.attachEmbedded(spear2, true);
    this.audio.playSpearImpact();
    this.audio.playImpact(true);
    this.fx.spawnBlood(s2To, toTarget, true);
    this.fx.spawnSparks(s2To, toTarget.clone().negate(), 16);
    this.fx.spawnShockwave(targetPos, true, true);
    this.cam.addShake(0.45, 0.38);
    this.triggerHitStop(0.085);

    // ─── REAL 0 A.D. ELEPHANT SLOW FALLING DEATH (~2.75s) ───
    victim.alive = false;
    const eleDur = victim.playAnim('death', { loop: false, speed: 0.62, fade: 0.12, clamp: true });
    const collapseDur = Math.max(2.55, Math.min(3.1, eleDur));
    let dustStage1 = false;
    let dustStage2 = false;

    await this.tween(collapseDur, (t) => {
      if (this.generation !== gen) return;
      if (!dustStage1 && t > 0.38) {
        dustStage1 = true;
        this.fx.spawnDust(targetPos, true);
        this.cam.addShake(0.28, 0.28);
      }
      if (!dustStage2 && t > 0.72) {
        dustStage2 = true;
        this.fx.spawnDust(targetPos, true);
        this.fx.spawnShockwave(targetPos, true, false);
        this.audio.play('elephant_fall', 0.9, 0.04);
        this.cam.addShake(0.55, 0.42);
      }
    });
    if (this.generation !== gen) return;
    victim.markDeadFrozen();
    await this.wait(0.85);
    if (this.generation !== gen) return;

    const endY = victim.root.position.y;
    await this.tween(0.55, (t) => {
      victim.root.position.y = endY - easeInOutQuad(t) * 1.45;
    });
    victim.root.visible = false;
    victim.clearEmbedded();

    attacker.setTemporarySpear(false, null);
    const curAttPos = attacker.root.position.clone();
    attacker.playAnim('walk', { loop: true, speed: 1.35, fade: 0.1 });
    await this.tween(0.42, (t) => {
      if (this.generation !== gen) return;
      attacker.root.position.lerpVectors(curAttPos, targetPos, easeInOutQuad(t));
    });
    if (this.generation === gen) {
      attacker.root.position.copy(targetPos);
      attacker.resetPoseImmediate();
    }
  }

  async playCapture(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    cinematic: boolean,
    allPieces: PieceRig[]
  ): Promise<void> {
    const gen = this.generation;

    if (victim.type === 'b') {
      await this.playElephantTakedown(attacker, victim, targetPos, cinematic, allPieces);
      if (this.generation !== gen) return;
      this.triggerAlliesShock(allPieces, victim.color, targetPos);
      this.triggerAlliesCelebrate(allPieces, attacker.color, attacker.square);
      await this.wait(0.65);
      if (cinematic) this.cam.restoreAfterAction();
      return;
    }

    const startPos = attacker.root.position.clone();
    const faceYaw = yawTo(startPos, targetPos);
    const victimFace = yawTo(targetPos, startPos);
    const toTarget = targetPos.clone().sub(startPos);
    const fullDist = toTarget.length();
    if (fullDist < 0.001) return;
    toTarget.divideScalar(fullDist);

    attacker.busy = true;
    victim.busy = true;

    // ─── FRAME CLEAR UNOBSTRUCTED SHOT FIRST, THEN FIGHT! ───
    if (cinematic) {
      const blockers = allPieces.filter((p) => p.alive).map((p) => p.root.position);
      this.cam.focusDuel(startPos, targetPos, victim.type === 'r' || attacker.type === 'b' || attacker.type === 'r', blockers);
      await this.waitForCameraFrame(0.55);
      if (this.generation !== gen) return;
    }

    this.audio.playCharge(attacker.type);

    if (attacker.type === 'n') {
      // ─── KNIGHT: Soaring parabolic leap + MID-AIR LANCE IMPALE + landing on victim's square ───
      const startYaw = attacker.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);
      const vYaw = victim.root.rotation.y;
      const vdYaw = shortestAngleDiff(vYaw, victimFace);
      const strikeU = THREE.MathUtils.clamp(1 - 1.18 / Math.max(fullDist, 2.0), 0.62, 0.78);
      const peakY = 2.65;
      let struck = false;
      let guardBreak = false;

      attacker.playAnim('run', { loop: true, speed: 1.5, fade: 0.08 });
      await this.tween(0.20, (t) => {
        if (this.generation !== gen) return;
        const p = easeOutCubic(t);
        attacker.root.rotation.y = startYaw + dYaw * p;
        victim.root.rotation.y = vYaw + vdYaw * p;
      });

      let deathTask: Promise<void> | null = null;
      await this.tween(0.76, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(startPos, targetPos, t);
        attacker.root.position.y = Math.sin(t * Math.PI) * peakY;

        if (!guardBreak && t >= strikeU - 0.16) {
          guardBreak = true;
          attacker.playAnim('attack', { loop: false, speed: 1.35, fade: 0.06, clamp: false });
          this.audio.playClash();
          this.fx.spawnSparks(victim.getHitPoint(1.2), toTarget.clone().negate(), 14);
        }
        if (!struck && t >= strikeU) {
          struck = true;
          const hp = victim.getHitPoint(1.18);
          this.audio.playSpearImpact();
          this.audio.playImpact(true);
          this.fx.spawnSlashArc(hp, faceYaw, new THREE.Vector3(0, 0.05, 0.18), true, -24);
          this.fx.spawnBlood(hp, toTarget, true);
          this.fx.spawnShockwave(targetPos, true, true);
          this.cam.addShake(0.42, 0.32);
          this.triggerHitStop(0.075);
          deathTask = this.defeatRealSkeletal(victim, attacker.root.position);
        }
      });

      if (this.generation !== gen) return;
      this.fx.spawnDust(targetPos, true);
      attacker.root.position.copy(targetPos);
      attacker.resetPoseImmediate();
      if (deathTask) await deathTask;
    } else {
      // ─── INFANTRY / ELEPHANT / CHARIOT / QUEEN / KING: Live 2-strike skeletal melee duel ───
      const stopGap = attacker.type === 'b' ? 2.15 : attacker.type === 'r' ? 2.25 : 1.55;
      const stopPos = targetPos.clone().addScaledVector(toTarget, -stopGap);
      stopPos.y = 0;
      const moveDist = startPos.distanceTo(stopPos);
      const startYaw = attacker.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);
      const vYaw = victim.root.rotation.y;
      const vdYaw = shortestAngleDiff(vYaw, victimFace);

      if (moveDist > 0.25) {
        attacker.playAnim(attacker.type === 'r' ? 'run' : 'walk', { loop: true, speed: 1.4, fade: 0.1 });
        await this.tween(Math.max(0.24, Math.min(0.66, 0.18 + moveDist * 0.085)), (t) => {
          if (this.generation !== gen) return;
          attacker.root.position.lerpVectors(startPos, stopPos, easeInOutQuad(t));
          attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.5));
          victim.root.rotation.y = vYaw + vdYaw * easeOutCubic(Math.min(1, t * 2.5));
        });
      } else {
        attacker.root.rotation.y = faceYaw;
        victim.root.rotation.y = victimFace;
      }
      if (this.generation !== gen) return;

      // Strike #1: Real skeletal attack -> shield block clash + sparks + hit-stop!
      attacker.playAnim('attack', { loop: false, speed: 1.25, fade: 0.08, clamp: false });
      await this.wait(0.38);
      if (this.generation !== gen) return;

      const clashPt = victim.getHitPoint(1.18).addScaledVector(toTarget, -0.35);
      this.audio.playShieldBlock();
      this.fx.spawnSparks(clashPt, toTarget.clone().negate(), 16);
      this.fx.spawnSlashArc(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.32, 0.9), false, 18);
      this.cam.addShake(0.18, 0.16);
      this.triggerHitStop(0.06);

      // Victim briefly recoils from blocked strike
      await this.tween(0.18, (t) => {
        if (this.generation !== gen) return;
        const push = Math.sin(t * Math.PI) * 0.16;
        victim.root.position.set(
          targetPos.x + toTarget.x * push,
          targetPos.y,
          targetPos.z + toTarget.z * push
        );
      });
      if (this.generation !== gen) return;
      victim.root.position.copy(targetPos);

      // Strike #2: LETHAL forward lunge + real blood mist/streaks/organic splatter + hit-stop!
      attacker.playAnim('attack2', { loop: false, speed: 1.3, fade: 0.07, clamp: false });
      const lungePos = stopPos.clone().addScaledVector(toTarget, 0.45);
      await this.tween(0.28, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(stopPos, lungePos, easeOutCubic(t));
      });
      if (this.generation !== gen) return;

      const heavy = attacker.type === 'b' || attacker.type === 'r' || attacker.type === 'k';
      const hitPt = victim.getHitPoint(1.15);
      this.audio.playImpact(heavy);
      this.fx.spawnSlashArc(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.25, 0.95), true, -14);
      this.fx.spawnBlood(hitPt, toTarget, heavy);
      this.fx.spawnShockwave(targetPos, heavy, true);
      this.cam.addShake(heavy ? 0.38 : 0.28, 0.26);
      this.triggerHitStop(0.075);

      const deathTask = this.defeatRealSkeletal(victim, attacker.root.position);
      await this.wait(0.32);
      if (this.generation !== gen) return;

      // Fluidly advance onto conquered square while victim collapses
      const stepFrom = attacker.root.position.clone();
      attacker.playAnim(attacker.type === 'r' ? 'run' : 'walk', { loop: true, speed: 1.35, fade: 0.1 });
      await this.tween(0.36, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(stepFrom, targetPos, easeInOutQuad(t));
      });
      await deathTask;
      if (this.generation !== gen) return;
      attacker.root.position.copy(targetPos);
      attacker.resetPoseImmediate();
    }

    // Trigger SILENT ally shock & SILENT weapon-lift celebration!
    this.triggerAlliesShock(allPieces, victim.color, targetPos);
    this.triggerAlliesCelebrate(allPieces, attacker.color, attacker.square);
    await this.wait(0.55);
    if (cinematic) this.cam.restoreAfterAction();
  }

  /**
   * CHECKMATE SEQUENCE:
   * If defeated King still has >= 1 living ally on the board:
   *   11 fletched arrows rain from off-screen on opponent's side with real CC0 bow/volley/impact SFX!
   *   Surviving allies silently recoil in shock; victorious army silently lifts weapons!
   */
  async playCheckmateSequence(
    king: PieceRig,
    attackerColor: PieceColor,
    allPieces: PieceRig[]
  ): Promise<void> {
    const gen = this.generation;
    const livingAllies = allPieces.filter((p) => p.alive && p.color === king.color && p !== king);
    const kingPos = king.root.position.clone();
    king.busy = true;

    this.audio.play('checkmate', 0.9, 0.02);

    if (livingAllies.length > 0) {
      this.cam.focusArrowVolley(kingPos, attackerColor);
      await this.waitForCameraFrame(0.62);
      if (this.generation !== gen) return;

      this.triggerAlliesShock(allPieces, king.color, kingPos);
      this.audio.playBowRelease();
      this.audio.playArrowVolley();

      const oppDirZ = attackerColor === 'w' ? 1 : -1;
      const totalArrows = 11;
      const arrowPromises: Array<Promise<void>> = [];

      for (let i = 0; i < totalArrows; i++) {
        const launchDelay = i * 0.11;
        arrowPromises.push(
          (async () => {
            await this.wait(launchDelay);
            if (this.generation !== gen) return;

            const origin = new THREE.Vector3(
              kingPos.x + (Math.random() - 0.5) * 6.5,
              11.5 + Math.random() * 2.5,
              kingPos.z + oppDirZ * (15.5 + Math.random() * 3.5)
            );
            const hitsKing = i >= 3;
            const target = hitsKing
              ? new THREE.Vector3(
                  kingPos.x + (Math.random() - 0.5) * 0.42,
                  0.92 + Math.random() * 0.65,
                  kingPos.z + (Math.random() - 0.5) * 0.34
                )
              : new THREE.Vector3(
                  kingPos.x + Math.cos((i / 3) * Math.PI * 2 + 0.5) * (0.95 + Math.random() * 0.3),
                  0.08,
                  kingPos.z + Math.sin((i / 3) * Math.PI * 2 + 0.5) * (0.95 + Math.random() * 0.3)
                );

            if (i % 2 === 0) this.audio.playArrowWhistle();
            const arrow = await this.fx.flyArrow(origin, target, 0.34 + Math.random() * 0.08, 0.9);
            if (this.generation !== gen) {
              this.fx.releaseProjectile(arrow);
              return;
            }

            if (hitsKing) {
              king.attachEmbedded(arrow, false);
              this.audio.playArrowHit(true);
              this.fx.spawnBlood(target, new THREE.Vector3(0, 0.2, -oppDirZ), i >= 8);
              this.fx.spawnSparks(target, new THREE.Vector3(0, 1, 0), 5);
              this.cam.addShake(i >= 8 ? 0.28 : 0.14, 0.18);
            } else {
              this.fx.trackLooseObject(arrow);
              this.fx.spawnDust(target, false);
              this.fx.spawnSparks(target, new THREE.Vector3(0, 1, 0), 4);
              this.audio.playArrowHit(false);
            }
          })()
        );
      }

      await Promise.all(arrowPromises);
      if (this.generation !== gen) return;
      await this.wait(0.24);
    } else {
      const blockers = allPieces.filter((p) => p.alive).map((p) => p.root.position);
      this.cam.focusDuel(
        kingPos.clone().add(new THREE.Vector3(0, 0, attackerColor === 'w' ? 3 : -3)),
        kingPos,
        false,
        blockers
      );
      await this.waitForCameraFrame(0.55);
    }

    // Real skeletal royal collapse + SILENT victory weapon-lift!
    king.alive = false;
    this.triggerAlliesCelebrate(allPieces, attackerColor, '');
    const dur = Math.max(1.3, king.playAnim('death', { loop: false, speed: 0.78, fade: 0.1, clamp: true }));
    await this.wait(dur);
    if (this.generation !== gen) return;
    king.markDeadFrozen();
    this.fx.spawnDust(kingPos, true);
    this.fx.spawnShockwave(kingPos, true, true);
    this.audio.playImpact(true);
    this.cam.addShake(0.32, 0.3);
    this.audio.playVictory();
  }
}
