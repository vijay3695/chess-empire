import * as THREE from 'three';
import type { PieceColor, PieceType } from './types';
import type { FxSystem } from './fx';
import type { PieceMaterials } from './materials';
import type { PieceModelLibrary, PieceRig } from './pieceRig';
import { hashSeed, makeRng } from './seededRng';

type Rng = () => number;

interface DraggerActor {
  rig: PieceRig;
  isElephant: boolean;
  lateral: number;
  ahead: number;
  phase: 'approach' | 'grab' | 'drag';
  startPos: THREE.Vector3;
  approachPos: THREE.Vector3;
  timer: number;
  duration: number;
  rope: THREE.Line | null;
}

interface CorpseTask {
  rig: PieceRig;
  color: PieceColor;
  type: PieceType;
  start: THREE.Vector3;
  exit: THREE.Vector3;
  dragDir: THREE.Vector3;
  perp: THREE.Vector3;
  phase: 'waiting' | 'approach' | 'grab' | 'dragging';
  timer: number;
  waitDur: number;
  dragDur: number;
  bloodTimer: number;
  trailTimer: number;
  actors: DraggerActor[];
  rng: Rng;
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function easeOutCubic(t: number): number {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Purely visual corpse + out-of-game bearer/dragger simulation.
 * Owns its own scene group; dead rigs never re-enter the chess `rigs`/`allRigs` lists,
 * so dragging never blocks movement, AI, picking, undo or replays.
 */
export class CorpseSystem {
  private readonly group = new THREE.Group();
  private readonly corpses: CorpseTask[] = [];
  private serial = 0;

  constructor(
    scene: THREE.Scene,
    private readonly fx: FxSystem,
    private readonly lib: PieceModelLibrary,
    private readonly materials: PieceMaterials
  ) {
    this.group.name = 'CorpseSystem';
    scene.add(this.group);
  }

  /** Register a fully collapsed, frozen victim rig for blood pooling, waiting and dragging away. */
  addCorpse(rig: PieceRig, color: PieceColor): void {
    const start = rig.root.position.clone();
    start.y = 0;
    rig.root.removeFromParent();
    rig.root.position.copy(start);
    rig.root.visible = true;
    this.group.add(rig.root);

    const type = rig.type;
    const side = color === 'w' ? 1 : -1; // Chola (White) home edge +Z, Pandiyan (Black) home edge -Z
    const rng = makeRng(
      hashSeed(`corpse:${color}:${type}:${this.serial++}:${start.x.toFixed(2)}:${start.z.toFixed(2)}`)
    );
    // Calculated reaction delay before retainers arrive (heavier corpse = longer solemn pause)
    const base = type === 'b' ? 2.5 : type === 'n' ? 1.9 : type === 'r' ? 2.1 : 1.35;
    const spread = type === 'b' ? 1.1 : 0.75;
    const waitDur = base + rng() * spread;

    const exit = new THREE.Vector3(
      THREE.MathUtils.clamp(start.x, -10.5, 10.5),
      0,
      side * 12.6
    );
    const dragDir = exit.clone().sub(start);
    dragDir.y = 0;
    if (dragDir.length() < 0.5) {
      dragDir.set(0, 0, side);
    } else {
      dragDir.normalize();
    }
    const perp = new THREE.Vector3(-dragDir.z, 0, dragDir.x);

    const task: CorpseTask = {
      rig,
      color,
      type,
      start,
      exit,
      dragDir,
      perp,
      phase: 'waiting',
      timer: waitDur,
      waitDur,
      dragDur: 2.4,
      bloodTimer: 0.28,
      trailTimer: 0,
      actors: [],
      rng,
    };
    this.corpses.push(task);
    // Initial dark pooling under the fallen warrior
    this.fx.spawnBloodPool(start, {
      scale: type === 'b' ? 1.75 : type === 'n' ? 1.2 : type === 'r' ? 1.15 : 0.95,
      dark: true,
      grow: 0.9,
      opacity: 0.82,
    });
  }

  private makeRope(): THREE.Line {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const mat = new THREE.LineBasicMaterial({ color: 0x6b4a26, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    line.visible = false;
    this.group.add(line);
    return line;
  }

  private spawnActor(
    task: CorpseTask,
    type: PieceType,
    isElephant: boolean,
    approachPos: THREE.Vector3,
    lateral: number,
    ahead: number,
    spawnPos: THREE.Vector3
  ): DraggerActor {
    const rig = this.lib.spawn(
      task.color,
      type,
      '',
      this.materials,
      isElephant ? { draggerElephant: true } : undefined
    );
    rig.root.position.copy(spawnPos);
    rig.busy = true;
    rig.playAnim('walk', { loop: true, speed: isElephant ? 1.0 : 1.15, fade: 0.1 });
    this.group.add(rig.root);
    const dist = spawnPos.distanceTo(approachPos);
    const actor: DraggerActor = {
      rig,
      isElephant,
      lateral,
      ahead,
      phase: 'approach',
      startPos: spawnPos.clone(),
      approachPos: approachPos.clone(),
      timer: 0,
      duration: THREE.MathUtils.clamp(dist / (isElephant ? 2.15 : 2.65), 0.65, 3.2),
      rope: this.makeRope(),
    };
    return actor;
  }

  /** Spawn the out-of-game retainers (or an outside elephant for fallen elephants/horses). */
  private summonDraggers(task: CorpseTask): void {
    const side = task.color === 'w' ? 1 : -1;
    const rng = task.rng;
    const dist = task.start.distanceTo(task.exit);
    const heavy = task.type === 'b' || task.type === 'n';
    task.dragDur = THREE.MathUtils.clamp(dist / (heavy ? 2.15 : 2.55), 1.3, 5.2);
    task.phase = 'approach';
    task.timer = 0;

    if (heavy) {
      // Outside elephant walks in from the fallen side, turns, and drags the carcass out
      const spawnPos = new THREE.Vector3(
        THREE.MathUtils.clamp(task.start.x + (rng() - 0.5) * 1.4, -10.8, 10.8),
        0,
        side * 12.9
      );
      const approachPos = task.start.clone().addScaledVector(task.dragDir, 3.0);
      approachPos.y = 0;
      task.actors.push(
        this.spawnActor(task, 'b', true, approachPos, 0, 2.95, spawnPos)
      );
    } else {
      // Two out-of-game people from the fallen side hurry over and drag the body out
      const roles: Array<'p' | 'q' | 'k'> = ['p', 'p'];
      for (let i = 0; i < roles.length; i++) {
        const lateral = i === 0 ? -0.62 : 0.62;
        const spawnPos = new THREE.Vector3(
          THREE.MathUtils.clamp(task.start.x + lateral * 1.5 + (rng() - 0.5) * 0.9, -11.5, 11.5),
          0,
          side * (11.6 + rng() * 1.1)
        );
        const approachPos = task.start
          .clone()
          .addScaledVector(task.perp, lateral)
          .addScaledVector(task.dragDir, 0.95);
        approachPos.y = 0;
        task.actors.push(
          this.spawnActor(task, roles[i], false, approachPos, lateral, 0.95, spawnPos)
        );
      }
    }
  }

  private updateRopes(task: CorpseTask): void {
    const corpsePos = task.rig.root.position;
    for (const a of task.actors) {
      const rope = a.rope;
      if (!rope) continue;
      rope.visible = task.phase === 'dragging';
      if (!rope.visible) continue;
      const posAttr = rope.geometry.getAttribute('position') as THREE.BufferAttribute;
      const from = a.isElephant
        ? a.rig.root.position.clone().addScaledVector(task.dragDir, -1.15).add(new THREE.Vector3(0, 1.25, 0))
        : a.rig.root.position
            .clone()
            .add(new THREE.Vector3(0, 0.98, 0))
            .addScaledVector(task.dragDir, -0.12);
      const to = corpsePos
        .clone()
        .add(new THREE.Vector3(0, a.isElephant ? 0.82 : 0.42, 0))
        .addScaledVector(task.perp, a.lateral * 0.25);
      posAttr.setXYZ(0, from.x, from.y, from.z);
      posAttr.setXYZ(1, to.x, to.y, to.z);
      posAttr.needsUpdate = true;
    }
  }

  update(dt: number): void {
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i];
      const corpsePos = c.rig.root.position;

      // Ongoing blood: low wet seep + droplets while the body lies or is dragged
      c.bloodTimer -= dt;
      if (c.bloodTimer <= 0) {
        c.bloodTimer = 0.55 + c.rng() * 0.3;
        this.fx.spawnBloodOoze(
          new THREE.Vector3(corpsePos.x, 0.04, corpsePos.z),
          c.dragDir,
          c.type === 'b' ? 0.95 : c.type === 'n' ? 0.78 : 0.62
        );
      }

      if (c.phase === 'waiting') {
        c.timer -= dt;
        if (c.timer <= 0) {
          this.summonDraggers(c);
        }
        continue;
      }

      if (c.phase === 'approach' || c.phase === 'grab') {
        for (const a of c.actors) {
          a.timer += dt;
          if (a.phase === 'approach') {
            const t = clamp01(a.timer / a.duration);
            const e = clamp01(t); // steady purposeful jog/walk from off-board
            a.rig.root.position.lerpVectors(a.startPos, a.approachPos, e);
            a.rig.root.position.y = 0;
            const dir = a.approachPos.clone().sub(a.startPos);
            if (dir.lengthSq() > 0.001) {
              a.rig.root.rotation.y = Math.atan2(dir.x, dir.z);
            }
            a.rig.setAnimTimeScale(a.isElephant ? 1.0 : 1.12);
            if (t >= 1) {
              a.phase = 'grab';
              a.timer = 0;
              a.duration = a.isElephant ? 0.55 : 0.18;
              a.rig.root.position.copy(a.approachPos);
            }
          } else if (a.phase === 'grab') {
            const t = clamp01(a.timer / a.duration);
            const endYaw = Math.atan2(c.dragDir.x, c.dragDir.z);
            const startYaw = a.isElephant
              ? Math.atan2(-c.dragDir.x, -c.dragDir.z)
              : a.rig.root.rotation.y;
            if (a.isElephant) {
              // Trunk bear-hug, then pivot around to haul the carcass outward behind it
              a.rig.root.rotation.y = startYaw + shortestAngleDiff(startYaw, endYaw) * easeInOutQuad(t);
              a.rig.root.position.copy(a.approachPos);
              a.rig.setAnimTimeScale(0.7);
            } else {
              a.rig.root.rotation.y = startYaw + shortestAngleDiff(startYaw, endYaw) * easeOutCubic(t);
              a.rig.root.position.copy(a.approachPos);
              a.rig.setAnimTimeScale(0.85);
            }
            if (t >= 1) {
              a.phase = 'drag';
              a.timer = 0;
              a.rig.playAnim('walk', { loop: true, speed: a.isElephant ? 1.05 : 1.18, fade: 0.12 });
            }
          }
          a.rig.updateIdle(dt);
        }
        if (c.actors.length > 0 && c.actors.every((a) => a.phase === 'drag')) {
          c.phase = 'dragging';
          c.timer = 0;
          c.trailTimer = 0;
        }
        // Keep waiting poses alive if somehow no actors exist
        continue;
      }

      // Dragging phase: corpse slides steadily along its drag vector while retainers haul it
      c.timer += dt;
      const t = clamp01(c.timer / c.dragDur);
      // Gentle start/stop with steady mid-pull
      let e: number;
      if (t < 0.12) e = easeInOutQuad(t / 0.12) * 0.12;
      else if (t > 0.88) e = 0.88 + easeInOutQuad((t - 0.88) / 0.12) * 0.12;
      else e = t;

      const pos = c.start.clone().lerp(c.exit, e);
      c.rig.root.position.set(pos.x, c.rig.root.position.y, pos.z);

      for (const a of c.actors) {
        if (a.isElephant) {
          const p = pos.clone().addScaledVector(c.dragDir, a.ahead);
          a.rig.root.position.set(p.x, 0, p.z);
          a.rig.root.rotation.y = Math.atan2(c.dragDir.x, c.dragDir.z);
          a.rig.setAnimTimeScale(1.03);
        } else {
          const p = pos
            .clone()
            .addScaledVector(c.perp, a.lateral)
            .addScaledVector(c.dragDir, a.ahead);
          a.rig.root.position.set(p.x, 0, p.z);
          a.rig.root.rotation.y = Math.atan2(c.dragDir.x, c.dragDir.z);
          a.rig.setAnimTimeScale(1.14);
          // Slight model-layer haul sway (never touches game state)
          a.rig.model.rotation.z = Math.sin(c.timer * 7 + a.lateral * 3) * 0.035;
        }
        a.rig.updateIdle(dt);
      }

      this.updateRopes(c);

      // Leaving a wet smear behind the dragged body
      c.trailTimer -= dt;
      if (c.trailTimer <= 0) {
        c.trailTimer = 0.24 + c.rng() * 0.14;
        const trailPos = pos.clone().addScaledVector(c.dragDir, -0.3);
        this.fx.spawnBloodTrail(trailPos, c.dragDir, c.type === 'b' ? 0.95 : c.type === 'n' ? 0.8 : 0.68);
      }
      if (c.timer > 0.25 && c.rng() < dt * 2.4) {
        this.fx.spawnDragDust(pos, c.type === 'b');
      }

      if (t >= 1) {
        this.fx.spawnDust(c.exit, c.type === 'b');
        this.fx.spawnBloodPool(c.exit, { scale: c.type === 'b' ? 1.2 : 0.7, dark: true, grow: 0.35 });
        this.removeCorpse(c);
        this.corpses.splice(i, 1);
      }
    }
  }

  private removeCorpse(c: CorpseTask): void {
    c.rig.clearEmbedded();
    c.rig.root.removeFromParent();
    for (const a of c.actors) {
      if (a.rope) {
        a.rope.removeFromParent();
        a.rope.geometry.dispose();
        (a.rope.material as THREE.Material).dispose();
      }
      a.rig.clearEmbedded();
      a.rig.root.removeFromParent();
    }
  }

  /** Remove every corpse, external dragger and rope (New Game / Undo / Replay / Resign). */
  clear(): void {
    for (const c of this.corpses) {
      this.removeCorpse(c);
    }
    this.corpses.length = 0;
    // Safety sweep for orphaned rope/actor children
    for (let i = this.group.children.length - 1; i >= 0; i--) {
      this.group.remove(this.group.children[i]);
    }
  }
}
