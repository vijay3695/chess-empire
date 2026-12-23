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

function easeOutBack(t: number): number {
  const x = clamp01(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function yawTo(from: THREE.Vector3, to: THREE.Vector3): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return Math.atan2(dx, dz);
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

  private applyWalkStride(rig: PieceRig, phase: number, amp = 1): void {
    const s = Math.sin(phase) * amp;
    if (rig.leftLeg && rig.rightLeg) {
      rig.leftLeg.rotation.x = s * 0.42;
      rig.rightLeg.rotation.x = -s * 0.42;
    }
    if (rig.leftArm && rig.rightArm && rig.type !== 'n') {
      rig.leftArm.rotation.x = -s * 0.24;
      rig.rightArm.rotation.x = s * 0.16;
    }
    if (rig.mountLegs.length === 4) {
      rig.mountLegs[0].rotation.x = s * (rig.type === 'b' ? 0.26 : 0.48);
      rig.mountLegs[3].rotation.x = s * (rig.type === 'b' ? 0.26 : 0.48);
      rig.mountLegs[1].rotation.x = -s * (rig.type === 'b' ? 0.26 : 0.48);
      rig.mountLegs[2].rotation.x = -s * (rig.type === 'b' ? 0.26 : 0.48);
    }
    if (rig.wheelL && rig.wheelR) {
      rig.wheelL.rotation.x += 0.24 * amp;
      rig.wheelR.rotation.x += 0.24 * amp;
    }
    if (rig.trunkPivot) {
      rig.trunkPivot.rotation.x = Math.sin(phase * 0.7) * 0.22;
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
      // Cavalry warhorse heroic arc leap with couched spear
      const dur = THREE.MathUtils.clamp((0.52 + dist * 0.05) / speedDiv, 0.28, 0.85);
      const peakY = fast ? 1.45 : 2.15;
      const startYaw = rig.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);

      await this.tween(dur, (t) => {
        if (this.generation !== gen) return;
        const p = easeInOutQuad(t);
        rig.root.position.lerpVectors(startPos, targetPos, p);
        rig.root.position.y = Math.sin(t * Math.PI) * peakY;
        rig.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.5));
        if (rig.mountPivot) {
          rig.mountPivot.rotation.x = Math.sin(t * Math.PI - Math.PI * 0.5) * -0.26;
        }
        if (rig.rightArm) {
          rig.rightArm.rotation.x = 0.55 * Math.sin(t * Math.PI);
        }
        if (rig.mountLegs.length === 4) {
          const ext = Math.sin(t * Math.PI);
          rig.mountLegs[0].rotation.x = -0.68 * ext;
          rig.mountLegs[1].rotation.x = -0.56 * ext;
          rig.mountLegs[2].rotation.x = 0.62 * ext;
          rig.mountLegs[3].rotation.x = 0.52 * ext;
        }
      });
      if (this.generation !== gen) return;
      this.fx.spawnDust(targetPos, false);
      this.fx.spawnShockwave(targetPos, false, false);
      this.cam.addShake(0.14, 0.16);
      onLand?.();
    } else {
      const dur = THREE.MathUtils.clamp((0.28 + dist * 0.068) / speedDiv, 0.22, 0.92);
      const startYaw = rig.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);
      let phase = 0;

      await this.tween(dur, (t, dt) => {
        if (this.generation !== gen) return;
        phase += dt * (rig.type === 'b' ? 7.5 : 13.5);
        const p = easeInOutQuad(t);
        rig.root.position.lerpVectors(startPos, targetPos, p);
        rig.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 3.0));
        if (rig.bodyRoot) {
          rig.bodyRoot.position.y =
            rig.getBasePos(rig.bodyRoot).y + Math.abs(Math.sin(phase)) * (rig.type === 'r' ? 0.02 : 0.06);
        }
        this.applyWalkStride(rig, phase, Math.sin(t * Math.PI));
      });
      if (this.generation !== gen) return;
      if (rig.type === 'b' || rig.type === 'r') {
        this.fx.spawnDust(targetPos, rig.type === 'b');
        this.cam.addShake(rig.type === 'b' ? 0.16 : 0.09, 0.18);
      }
      onLand?.();
    }

    // Smoothly turn back toward enemy army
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
   * SILENT Ally Victory Celebration: surviving allies lift weapons overhead & pump twice!
   * NO audio calls — strictly silent per user request.
   */
  triggerAlliesCelebrate(allies: PieceRig[], killerColor: PieceColor, attackerSq: string): void {
    const gen = this.generation;
    const survivors = allies.filter((p) => p.alive && p.color === killerColor && !p.busy);

    survivors.forEach((ally, idx) => {
      const isKiller = ally.square === attackerSq;
      const delay = isKiller ? 0.05 : 0.06 + (idx % 6) * 0.045;
      void (async () => {
        await this.wait(delay);
        if (this.generation !== gen || !ally.alive || ally.busy) return;
        ally.busy = true;
        const baseRight = ally.getBaseRot(ally.rightArm);
        const baseWep = ally.getBaseRot(ally.weaponNode);
        const baseLeft = ally.getBaseRot(ally.leftArm);
        const baseTrunk = ally.getBaseRot(ally.trunkPivot);
        const baseMount = ally.getBaseRot(ally.mountPivot);
        const baseBodyY = ally.getBasePos(ally.bodyRoot).y;

        await this.tween(1.18, (t) => {
          if (this.generation !== gen || !ally.alive) return;
          // Lift swiftly, pump twice proudly overhead, settle back cleanly
          let lift = 0;
          if (t < 0.22) lift = easeOutBack(t / 0.22);
          else if (t < 0.78) lift = 1.0 + Math.sin(((t - 0.22) / 0.56) * Math.PI * 4) * 0.16;
          else lift = 1.0 - easeInOutQuad((t - 0.78) / 0.22);

          if (ally.rightArm) {
            // Raise right arm skyward & counter-tilt wrist so blade/spear points straight up!
            ally.rightArm.rotation.x = baseRight.x - 2.38 * lift;
            ally.rightArm.rotation.z = baseRight.z - 0.12 * lift;
          }
          if (ally.weaponNode && (ally.type === 'q' || ally.type === 'k')) {
            ally.weaponNode.rotation.x = baseWep.x + 1.82 * Math.min(1, lift);
          }
          if (ally.leftArm) {
            ally.leftArm.rotation.x = baseLeft.x - 0.55 * lift;
          }
          if (ally.bodyRoot && ally.type !== 'r') {
            ally.bodyRoot.position.y = baseBodyY + Math.max(0, Math.sin(t * Math.PI * 4)) * (isKiller ? 0.10 : 0.055) * Math.min(1, lift);
          }
          if (ally.trunkPivot) {
            ally.trunkPivot.rotation.x = baseTrunk.x - 0.95 * lift;
          }
          if (ally.mountPivot && ally.type === 'n') {
            ally.mountPivot.rotation.x = baseMount.x - 0.24 * Math.max(0, lift);
          }
        });

        if (this.generation === gen && ally.alive) {
          ally.resetPoseImmediate();
        }
      })();
    });
  }

  /**
   * SILENT Ally Shock Reaction: surviving allies flinch backward, duck heads, raise shields, turn toward fallen ally.
   * NO audio calls — strictly silent per user request.
   */
  triggerAlliesShock(allies: PieceRig[], victimColor: PieceColor, fallenPos: THREE.Vector3): void {
    const gen = this.generation;
    const survivors = allies.filter((p) => p.alive && p.color === victimColor && !p.busy);

    survivors.forEach((ally) => {
      const dist = ally.root.position.distanceTo(fallenPos);
      const delay = THREE.MathUtils.clamp(dist * 0.025, 0.02, 0.28);
      const lookYaw = yawTo(ally.root.position, fallenPos);
      const startYaw = ally.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, lookYaw);
      const strength = THREE.MathUtils.clamp(1.15 - dist * 0.055, 0.5, 1.05);

      void (async () => {
        await this.wait(delay);
        if (this.generation !== gen || !ally.alive || ally.busy) return;
        ally.busy = true;
        const baseBody = ally.getBaseRot(ally.bodyRoot);
        const baseHead = ally.getBaseRot(ally.headPivot);
        const baseLeft = ally.getBaseRot(ally.leftArm);
        const baseRight = ally.getBaseRot(ally.rightArm);
        const baseTrunk = ally.getBaseRot(ally.trunkPivot);
        const basePos = ally.root.position.clone();
        const recoil = ally.root.position.clone().sub(fallenPos);
        recoil.y = 0;
        if (recoil.lengthSq() < 0.001) recoil.set(0, 0, ally.color === 'w' ? 1 : -1);
        recoil.normalize();

        await this.tween(1.08, (t) => {
          if (this.generation !== gen || !ally.alive) return;
          let shock = 0;
          if (t < 0.16) shock = easeOutCubic(t / 0.16);
          else if (t < 0.68) shock = 1.0 - (t - 0.16) * 0.18;
          else shock = (1.0 - 0.52 * 0.18) * (1 - easeInOutQuad((t - 0.68) / 0.32));

          const shudder = Math.sin(t * 48) * 0.03 * (1 - t) * strength;
          ally.root.rotation.y = startYaw + dYaw * 0.65 * shock;
          ally.root.position.set(
            basePos.x + recoil.x * 0.14 * shock * strength + shudder,
            basePos.y,
            basePos.z + recoil.z * 0.14 * shock * strength
          );
          if (ally.bodyRoot) {
            ally.bodyRoot.rotation.x = baseBody.x - 0.18 * shock * strength;
          }
          if (ally.headPivot) {
            ally.headPivot.rotation.x = baseHead.x + 0.24 * shock * strength;
          }
          if (ally.leftArm) {
            // Raise left shield arm tightly in front of chest/face defensively
            ally.leftArm.rotation.x = baseLeft.x - 1.15 * shock * strength;
            ally.leftArm.rotation.z = baseLeft.z - 0.22 * shock * strength;
          }
          if (ally.rightArm) {
            ally.rightArm.rotation.x = baseRight.x - 0.22 * shock * strength;
          }
          if (ally.trunkPivot) {
            ally.trunkPivot.rotation.x = baseTrunk.x - 0.48 * shock * strength;
          }
        });

        if (this.generation === gen && ally.alive) {
          ally.root.position.copy(basePos);
          ally.resetPoseImmediate();
        }
      })();
    });
  }

  private async defeatNormal(victim: PieceRig, attackerPos: THREE.Vector3): Promise<void> {
    const gen = this.generation;
    victim.alive = false;
    victim.busy = true;
    const hitDir = victim.root.position.clone().sub(attackerPos);
    hitDir.y = 0;
    if (hitDir.lengthSq() < 0.001) hitDir.set(0, 0, 1);
    hitDir.normalize();
    const startPos = victim.root.position.clone();
    const startRot = victim.root.rotation.clone();

    await this.tween(0.68, (t) => {
      if (this.generation !== gen) return;
      const e = easeOutCubic(t);
      victim.root.position.set(
        startPos.x + hitDir.x * 0.45 * e,
        startPos.y + Math.sin(Math.min(1, t * 2) * Math.PI) * 0.18,
        startPos.z + hitDir.z * 0.45 * e
      );
      victim.root.rotation.x = startRot.x - 1.48 * Math.pow(t, 1.35);
      victim.root.rotation.z = startRot.z + 0.28 * e;
      if (victim.rightArm) victim.rightArm.rotation.x = -0.6 * e;
      if (victim.leftArm) victim.leftArm.rotation.x = -0.45 * e;
    });
    if (this.generation !== gen) return;
    this.fx.spawnDust(victim.root.position, false);
    await this.tween(0.28, (t) => {
      victim.root.scale.setScalar(1 - easeInOutQuad(t) * 0.99);
    });
    victim.root.visible = false;
  }

  /**
   * SPECIAL ELEPHANT TAKEDOWN:
   * - Never killed in one strike!
   * - ANY attacker uses a spear (Queens/Kings temporarily swap sword -> Royal War Spear!).
   * - Strike #1 wounds & embeds Spear #1; Elephant trumpets, staggers, stays STANDING!
   * - Strike #2 embeds fatal Spear #2 deep into flank/chest.
   * - Elephant dies slowly falling (~2.85s): stagger -> knees buckle -> massive sideways collapse -> solemn stillness.
   */
  private async playElephantTakedown(
    attacker: PieceRig,
    victim: PieceRig,
    targetPos: THREE.Vector3,
    cinematic: boolean
  ): Promise<void> {
    const gen = this.generation;
    const startPos = attacker.root.position.clone();
    const faceYaw = yawTo(startPos, targetPos);
    const victimFace = yawTo(targetPos, startPos);
    const toTarget = targetPos.clone().sub(startPos).normalize();
    const stopPos = targetPos.clone().addScaledVector(toTarget, -2.55);
    stopPos.y = 0;
    const dist = startPos.distanceTo(stopPos);

    attacker.busy = true;
    victim.busy = true;
    const spearMats = this.getSpearMats(attacker.color);
    attacker.setTemporarySpear(true, spearMats);

    if (cinematic) {
      this.cam.focusDuel(startPos, targetPos, true);
    }

    this.audio.playCharge(attacker.type);

    // Move attacker to spear-throwing / melee flank range
    const startYaw = attacker.root.rotation.y;
    const dYaw = shortestAngleDiff(startYaw, faceYaw);
    const vStartYaw = victim.root.rotation.y;
    const vdYaw = shortestAngleDiff(vStartYaw, victimFace);
    if (dist > 0.35) {
      let phase = 0;
      await this.tween(Math.min(0.65, 0.25 + dist * 0.08), (t, dt) => {
        if (this.generation !== gen) return;
        phase += dt * 12;
        attacker.root.position.lerpVectors(startPos, stopPos, easeInOutQuad(t));
        attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.6));
        victim.root.rotation.y = vStartYaw + vdYaw * easeOutCubic(Math.min(1, t * 2.0));
        this.applyWalkStride(attacker, phase, 0.9);
      });
    } else {
      attacker.root.rotation.y = faceYaw;
      victim.root.rotation.y = victimFace;
    }
    if (this.generation !== gen) return;

    // ─── STRIKE #1: WOUNDING SPEAR (Elephant STAYS STANDING!) ───
    await this.tween(0.24, (t) => {
      if (this.generation !== gen) return;
      if (attacker.rightArm) attacker.rightArm.rotation.x = -1.78 * easeOutCubic(t);
    });
    this.audio.playSpearThrow();

    const s1From = attacker.getHitPoint(1.55).addScaledVector(toTarget, 0.55);
    const sidePerp = new THREE.Vector3(-toTarget.z, 0, toTarget.x);
    const s1To = targetPos.clone().add(new THREE.Vector3(0, 1.52, 0)).addScaledVector(sidePerp, 0.32).addScaledVector(toTarget, -0.45);
    const s1Promise = this.fx.flySpear(s1From, s1To, spearMats, attacker.type === 'n' ? 0.28 : 0.32, attacker.type === 'n' ? 1.1 : 0.72);

    // If Knight, rear and drive forward; others follow through throw
    await this.tween(0.22, (t) => {
      if (this.generation !== gen) return;
      if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(-1.78, 0.72, easeOutCubic(t));
    });
    const spear1 = await s1Promise;
    if (this.generation !== gen) {
      this.fx.releaseProjectile(spear1);
      return;
    }
    victim.attachEmbedded(spear1, true);
    this.audio.playSpearImpact();
    this.audio.play('elephant', 0.85, 0.08);
    this.fx.spawnSparks(s1To, toTarget.clone().negate(), 12);
    this.fx.spawnBlood(s1To, toTarget, false);
    this.fx.spawnShockwave(targetPos, false, false);
    this.cam.addShake(0.26, 0.25);

    // Elephant reels in pain, raises trunk high, stomps hard — DOES NOT DIE!
    const vBaseMount = victim.getBaseRot(victim.mountPivot);
    const vBaseTrunk = victim.getBaseRot(victim.trunkPivot);
    await this.tween(0.76, (t) => {
      if (this.generation !== gen) return;
      const recoil = Math.sin(t * Math.PI);
      if (victim.mountPivot) {
        victim.mountPivot.rotation.x = vBaseMount.x - 0.22 * recoil;
        victim.mountPivot.rotation.z = Math.sin(t * 20) * 0.08 * (1 - t);
      }
      if (victim.trunkPivot) {
        victim.trunkPivot.rotation.x = vBaseTrunk.x - 1.18 * recoil;
      }
      if (attacker.rightArm) {
        attacker.rightArm.rotation.x = THREE.MathUtils.lerp(0.72, -1.85, easeInOutQuad(t));
      }
    });
    if (this.generation !== gen) return;
    this.fx.spawnDust(targetPos, true);

    // ─── STRIKE #2: FATAL SPEAR (Knight leaps mid-air; others hurl/thrust spear #2!) ───
    this.audio.playSpearThrow();
    const s2From = attacker.getHitPoint(1.62).addScaledVector(toTarget, 0.55);
    const s2To = targetPos.clone().add(new THREE.Vector3(0, 1.38, 0)).addScaledVector(sidePerp, -0.26).addScaledVector(toTarget, -0.35);

    let spear2: THREE.Group;
    if (attacker.type === 'n') {
      // Knight leaps heroically forward and drives spear #2 mid-air!
      const leapStart = attacker.root.position.clone();
      const landSpot = targetPos.clone().addScaledVector(toTarget, -1.7);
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
        attacker.root.position.y = Math.sin(t * Math.PI) * 2.25;
        if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(-1.4, 1.15, t);
      });
      spear2 = await spear2Promise;
    } else {
      const spear2Promise = this.fx.flySpear(s2From, s2To, spearMats, 0.30, 0.55);
      await this.tween(0.24, (t) => {
        if (this.generation !== gen) return;
        if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(-1.85, 0.92, easeOutCubic(t));
      });
      spear2 = await spear2Promise;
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
    this.cam.addShake(0.42, 0.38);

    // ─── SLOW DRAMATIC FALLING DEATH (~2.85s) ───
    victim.alive = false;
    const fallSide = sidePerp.x >= 0 ? 1 : -1;
    const vStartPos = victim.root.position.clone();
    const vBaseBodyRot = victim.getBaseRot(victim.bodyRoot);
    let dustStage1 = false;
    let dustStage2 = false;

    await this.tween(2.85, (t) => {
      if (this.generation !== gen) return;
      if (t < 0.22) {
        // Phase 1: Stagger & knees tremble, trunk drops limp
        const p = easeOutCubic(t / 0.22);
        if (victim.mountPivot) {
          victim.mountPivot.rotation.z = Math.sin(t * 50) * 0.06 * (1 - p);
          victim.mountPivot.rotation.x = vBaseMount.x + 0.14 * p;
        }
        if (victim.trunkPivot) {
          victim.trunkPivot.rotation.x = vBaseTrunk.x + 0.52 * p;
        }
      } else if (t < 0.46) {
        // Phase 2: Front knees buckle heavily to the granite!
        const p = easeInOutQuad((t - 0.22) / 0.24);
        victim.root.position.y = vStartPos.y - 0.24 * p;
        if (victim.mountPivot) {
          victim.mountPivot.rotation.x = vBaseMount.x + 0.14 + 0.22 * p;
        }
        if (victim.mountLegs.length === 4) {
          victim.mountLegs[0].rotation.x = 0.85 * p;
          victim.mountLegs[1].rotation.x = 0.85 * p;
        }
        if (!dustStage1 && p > 0.72) {
          dustStage1 = true;
          this.fx.spawnDust(targetPos, true);
          this.cam.addShake(0.28, 0.26);
        }
      } else if (t < 0.82) {
        // Phase 3: Massive body slowly rolls & collapses onto its side!
        const p = easeInOutQuad((t - 0.46) / 0.36);
        const drop = p * p;
        victim.root.position.y = vStartPos.y - 0.24 - 0.20 * drop;
        victim.root.rotation.z = fallSide * 1.48 * drop;
        if (victim.bodyRoot) {
          victim.bodyRoot.rotation.z = vBaseBodyRot.z - fallSide * 0.65 * drop;
        }
        if (victim.trunkPivot) {
          victim.trunkPivot.rotation.x = vBaseTrunk.x + 0.52 + 0.35 * p;
        }
        if (!dustStage2 && p > 0.78) {
          dustStage2 = true;
          this.fx.spawnDust(targetPos, true);
          this.fx.spawnShockwave(targetPos, true, false);
          this.audio.playImpact(true);
          this.cam.addShake(0.55, 0.42);
        }
      } else {
        // Phase 4: Solemn stillness then slow fade-sink into granite
        const p = easeInOutQuad((t - 0.82) / 0.18);
        victim.root.position.y = vStartPos.y - 0.44 - 0.65 * p;
        victim.root.scale.setScalar(1 - 0.96 * p);
      }
    });

    if (this.generation !== gen) return;
    victim.root.visible = false;
    victim.clearEmbedded();

    // Restore attacker's sword & step smoothly onto conquered square!
    attacker.setTemporarySpear(false, null);
    const curAttPos = attacker.root.position.clone();
    await this.tween(0.42, (t) => {
      if (this.generation !== gen) return;
      attacker.root.position.lerpVectors(curAttPos, targetPos, easeInOutQuad(t));
      this.applyWalkStride(attacker, t * Math.PI * 2, Math.sin(t * Math.PI));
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

    // ─── SPECIAL ELEPHANT TAKEDOWN (ANY piece kills Elephant with 2 spears + slow collapse) ───
    if (victim.type === 'b') {
      await this.playElephantTakedown(attacker, victim, targetPos, cinematic);
      if (this.generation !== gen) return;
      // Silent ally shock & celebration!
      this.triggerAlliesShock(allPieces, victim.color, targetPos);
      this.triggerAlliesCelebrate(allPieces, attacker.color, attacker.square);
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
    if (cinematic) this.cam.focusDuel(startPos, targetPos, false);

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

      // Quick crouch gather & couch lance
      await this.tween(0.18, (t) => {
        if (this.generation !== gen) return;
        const p = easeOutCubic(t);
        attacker.root.rotation.y = startYaw + dYaw * p;
        victim.root.rotation.y = vYaw + vdYaw * p;
        if (attacker.mountPivot) attacker.mountPivot.rotation.x = 0.2 * p;
        if (attacker.rightArm) attacker.rightArm.rotation.x = 0.8 * p;
      });

      const leapPromise = this.tween(0.68, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(startPos, targetPos, t);
        attacker.root.position.y = Math.sin(t * Math.PI) * peakY;

        if (attacker.mountLegs.length === 4) {
          const ext = Math.sin(t * Math.PI);
          attacker.mountLegs[0].rotation.x = -0.82 * ext;
          attacker.mountLegs[1].rotation.x = -0.68 * ext;
          attacker.mountLegs[2].rotation.x = 0.72 * ext;
          attacker.mountLegs[3].rotation.x = 0.62 * ext;
        }
        if (attacker.mountPivot) {
          attacker.mountPivot.rotation.x = THREE.MathUtils.lerp(-0.28, 0.34, t);
        }
        if (attacker.rightArm) {
          // Couch forward, then steeper downward mid-air impale (+1.18), then cushion on landing!
          if (t < strikeU) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(0.80, 1.18, t / strikeU);
          else attacker.rightArm.rotation.x = THREE.MathUtils.lerp(1.18, 0.38, (t - strikeU) / (1 - strikeU));
        }

        if (!guardBreak && t >= strikeU - 0.14) {
          guardBreak = true;
          this.audio.playClash();
          this.fx.spawnSparks(victim.getHitPoint(1.2), toTarget.clone().negate(), 12);
        }
        if (!struck && t >= strikeU) {
          struck = true;
          const hp = victim.getHitPoint(1.18);
          this.audio.playSpearImpact();
          this.audio.playImpact(true);
          this.fx.spawnSlashArc(hp, faceYaw, new THREE.Vector3(0, 0.05, 0.15), true, -24);
          this.fx.spawnBlood(hp, toTarget, true);
          this.fx.spawnShockwave(targetPos, true, true);
          this.cam.addShake(0.42, 0.32);
          void this.defeatNormal(victim, attacker.root.position);
        }
      });

      await leapPromise;
      if (this.generation !== gen) return;
      this.fx.spawnDust(targetPos, true);
      attacker.root.position.copy(targetPos);
      attacker.resetPoseImmediate();
    } else {
      // ─── INFANTRY / ELEPHANT / CHARIOT / QUEEN / KING: Live 2-strike melee duel ───
      const stopPos = targetPos.clone().addScaledVector(toTarget, -1.65);
      stopPos.y = 0;
      const moveDist = startPos.distanceTo(stopPos);
      const startYaw = attacker.root.rotation.y;
      const dYaw = shortestAngleDiff(startYaw, faceYaw);
      const vYaw = victim.root.rotation.y;
      const vdYaw = shortestAngleDiff(vYaw, victimFace);

      let phase = 0;
      await this.tween(Math.max(0.18, Math.min(0.62, 0.16 + moveDist * 0.085)), (t, dt) => {
        if (this.generation !== gen) return;
        phase += dt * (attacker.type === 'b' ? 8.5 : 14);
        attacker.root.position.lerpVectors(startPos, stopPos, easeInOutQuad(t));
        attacker.root.rotation.y = startYaw + dYaw * easeOutCubic(Math.min(1, t * 2.5));
        victim.root.rotation.y = vYaw + vdYaw * easeOutCubic(Math.min(1, t * 2.5));
        this.applyWalkStride(attacker, phase, Math.sin(t * Math.PI));
      });
      if (this.generation !== gen) return;

      // Overhead backswing (-1.72) -> shield clash (+0.48)
      await this.tween(0.19, (t) => {
        if (this.generation !== gen) return;
        const p = easeOutCubic(t);
        if (attacker.rightArm) attacker.rightArm.rotation.x = -1.72 * p;
        if (victim.leftArm) victim.leftArm.rotation.x = -0.95 * p;
      });
      await this.tween(0.13, (t) => {
        if (this.generation !== gen) return;
        if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(-1.72, 0.48, easeOutCubic(t));
      });
      if (this.generation !== gen) return;

      const clashPt = victim.getHitPoint(1.18).addScaledVector(toTarget, -0.35);
      this.audio.playClash();
      this.fx.spawnSparks(clashPt, toTarget.clone().negate(), 14);
      this.fx.spawnSlashArc(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.32, 0.9), false, 18);
      this.cam.addShake(0.16, 0.16);

      // Rebound (-1.55) -> LETHAL forward lunge (+0.88)
      await this.tween(0.15, (t) => {
        if (this.generation !== gen) return;
        if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(0.48, -1.55, easeOutCubic(t));
      });
      const lungePos = stopPos.clone().addScaledVector(toTarget, 0.48);
      await this.tween(0.14, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(stopPos, lungePos, easeOutCubic(t));
        if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(-1.55, 0.88, easeOutCubic(t));
      });
      if (this.generation !== gen) return;

      const hitPt = victim.getHitPoint(1.15);
      this.audio.playImpact(attacker.type === 'b' || attacker.type === 'r' || attacker.type === 'k');
      this.fx.spawnSlashArc(attacker.root.position, faceYaw, new THREE.Vector3(0, 1.25, 0.95), true, -14);
      this.fx.spawnBlood(hitPt, toTarget, attacker.type === 'b' || attacker.type === 'r');
      this.fx.spawnShockwave(targetPos, attacker.type === 'b' || attacker.type === 'r', true);
      this.cam.addShake(0.32, 0.25);

      const deathTask = this.defeatNormal(victim, attacker.root.position);
      await this.wait(0.28);
      if (this.generation !== gen) return;

      // Fluid step onto conquered square
      const stepFrom = attacker.root.position.clone();
      await this.tween(0.34, (t) => {
        if (this.generation !== gen) return;
        attacker.root.position.lerpVectors(stepFrom, targetPos, easeInOutQuad(t));
        if (attacker.rightArm) attacker.rightArm.rotation.x = THREE.MathUtils.lerp(0.88, 0, easeOutCubic(t));
        this.applyWalkStride(attacker, t * Math.PI * 2, Math.sin(t * Math.PI));
      });
      await deathTask;
      if (this.generation !== gen) return;
      attacker.root.position.copy(targetPos);
      attacker.resetPoseImmediate();
    }

    // Trigger SILENT ally shock & victory celebration!
    this.triggerAlliesShock(allPieces, victim.color, targetPos);
    this.triggerAlliesCelebrate(allPieces, attacker.color, attacker.square);
    if (cinematic) this.cam.restoreAfterAction();
  }

  /**
   * CHECKMATE SEQUENCE:
   * If defeated King still has >= 1 other living ally on the board:
   *   ARROWS OUT OF NOWHERE volley from high off-screen on opponent's side!
   *   Surviving allies freeze/recoil in SILENT shock; opposing army SILENTLY raises weapons in celebration!
   * If King is alone (bare King):
   *   Solemn royal collapse with crown tumbling away.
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
      // Frame wide dramatic angle over doomed King & shocked allies
      this.cam.focusArrowVolley(kingPos, attackerColor);
      // Allies silently flinch & raise shields in shock immediately!
      this.triggerAlliesShock(allPieces, king.color, kingPos);

      await this.wait(0.38);
      if (this.generation !== gen) return;

      // Direction arrows originate from (high up off-screen on opponent's side!)
      const oppDirZ = attackerColor === 'w' ? 1 : -1;
      const totalArrows = 11;
      const arrowPromises: Array<Promise<void>> = [];

      for (let i = 0; i < totalArrows; i++) {
        const launchDelay = i * 0.105;
        arrowPromises.push(
          (async () => {
            await this.wait(launchDelay);
            if (this.generation !== gen) return;

            const origin = new THREE.Vector3(
              kingPos.x + (Math.random() - 0.5) * 6.5,
              11.5 + Math.random() * 2.5,
              kingPos.z + oppDirZ * (15.5 + Math.random() * 3.5)
            );
            let target: THREE.Vector3;
            const hitsKing = i >= 3;
            if (!hitsKing) {
              // Warning arrows 1-3 slam into the granite right around the King's feet
              const ang = (i / 3) * Math.PI * 2 + 0.5;
              target = new THREE.Vector3(
                kingPos.x + Math.cos(ang) * (0.95 + Math.random() * 0.3),
                0.08,
                kingPos.z + Math.sin(ang) * (0.95 + Math.random() * 0.3)
              );
            } else {
              // Arrows 4-11 strike the King's chest, shoulders, shield & flank!
              target = new THREE.Vector3(
                kingPos.x + (Math.random() - 0.5) * 0.44,
                0.92 + Math.random() * 0.65,
                kingPos.z + (Math.random() - 0.5) * 0.34
              );
            }

            this.audio.playArrowWhistle();
            const arrow = await this.fx.flyArrow(origin, target, 0.34 + Math.random() * 0.08, 0.9);
            if (this.generation !== gen) {
              this.fx.releaseProjectile(arrow);
              return;
            }

            if (hitsKing) {
              king.attachEmbedded(arrow, false);
              this.audio.playArrowHit();
              this.fx.spawnBlood(target, new THREE.Vector3(0, 0.2, -oppDirZ), i >= 8);
              this.fx.spawnSparks(target, new THREE.Vector3(0, 1, 0), 5);
              this.cam.addShake(i >= 8 ? 0.28 : 0.14, 0.18);
              if (king.bodyRoot) {
                king.bodyRoot.rotation.x = -0.18 - (i - 3) * 0.06;
              }
            } else {
              this.fx.trackLooseObject(arrow);
              this.fx.spawnDust(target, false);
              this.fx.spawnSparks(target, new THREE.Vector3(0, 1, 0), 4);
              this.audio.playArrowHit();
            }
          })()
        );
      }

      await Promise.all(arrowPromises);
      if (this.generation !== gen) return;
      await this.wait(0.22);
    } else {
      this.cam.focusDuel(kingPos.clone().add(new THREE.Vector3(0, 0, attackerColor === 'w' ? 3 : -3)), kingPos, false);
      await this.wait(0.45);
    }

    // King falls solemnly under the volley; victorious army silently lifts weapons!
    king.alive = false;
    this.triggerAlliesCelebrate(allPieces, attackerColor, '');
    const kStart = king.root.rotation.clone();
    const kPos = king.root.position.clone();
    await this.tween(1.45, (t) => {
      if (this.generation !== gen) return;
      if (t < 0.38) {
        const p = easeInOutQuad(t / 0.38);
        king.root.position.y = kPos.y - 0.18 * p;
        if (king.bodyRoot) king.bodyRoot.rotation.x = -0.6 * p;
      } else {
        const p = easeInOutQuad((t - 0.38) / 0.62);
        king.root.position.y = kPos.y - 0.18 + 0.06 * Math.sin(p * Math.PI);
        king.root.rotation.x = kStart.x - 1.48 * p;
        king.root.rotation.z = kStart.z + 0.22 * p;
      }
    });
    if (this.generation !== gen) return;
    this.fx.spawnDust(kingPos, true);
    this.fx.spawnShockwave(kingPos, true, true);
    this.audio.playImpact(true);
    this.cam.addShake(0.32, 0.3);
    this.audio.playVictory();
  }
}
