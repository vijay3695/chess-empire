import * as THREE from 'three';

export interface SpearMaterials {
  wood: THREE.Material;
  trim: THREE.Material;
  metal: THREE.Material;
  accent: THREE.Material;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  gravity: number;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  growMode: boolean;
  fadeMat: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial;
}

interface RingWave {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  maxScale: number;
}

interface SlashArc {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  startRotZ: number;
  sweepZ: number;
}

interface FlightTask {
  obj: THREE.Object3D;
  from: THREE.Vector3;
  to: THREE.Vector3;
  arcY: number;
  age: number;
  dur: number;
  spinZ: number;
  resolve: (obj: THREE.Group) => void;
}

const MAX_SPLATTERS = 10;

export function buildSpearMesh(mats: SpearMaterials, length = 2.05): THREE.Group {
  // Oriented along +Z (tip forward at +Z) so Object3D.lookAt(target) aims spearhead accurately
  const g = new THREE.Group();
  const shaftGeo = new THREE.CylinderGeometry(0.022, 0.026, length * 0.78, 8);
  shaftGeo.rotateX(Math.PI * 0.5);
  const shaft = new THREE.Mesh(shaftGeo, mats.wood);
  shaft.position.z = length * 0.06;
  shaft.castShadow = true;
  g.add(shaft);

  const collarGeo = new THREE.CylinderGeometry(0.036, 0.028, 0.14, 8);
  collarGeo.rotateX(Math.PI * 0.5);
  const collar = new THREE.Mesh(collarGeo, mats.trim);
  collar.position.z = length * 0.44;
  g.add(collar);

  const bladeGeo = new THREE.ConeGeometry(0.062, 0.42, 6);
  bladeGeo.rotateX(Math.PI * 0.5);
  bladeGeo.scale(1.0, 0.36, 1.0);
  const blade = new THREE.Mesh(bladeGeo, mats.metal);
  blade.position.z = length * 0.65;
  blade.castShadow = true;
  g.add(blade);

  const buttGeo = new THREE.ConeGeometry(0.032, 0.13, 6);
  buttGeo.rotateX(-Math.PI * 0.5);
  const butt = new THREE.Mesh(buttGeo, mats.trim);
  butt.position.z = -length * 0.38;
  g.add(butt);

  const pennantGeo = new THREE.BoxGeometry(0.014, 0.14, 0.24);
  const pennant = new THREE.Mesh(pennantGeo, mats.accent);
  pennant.position.set(0, -0.08, length * 0.34);
  g.add(pennant);

  return g;
}

export function buildArrowMesh(): THREE.Group {
  // Fletched war arrow pointing along +Z (bodkin tip forward)
  const g = new THREE.Group();
  const shaftMat = new THREE.MeshStandardMaterial({ color: 0x3b2818, roughness: 0.78 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0xd4dae3, metalness: 0.88, roughness: 0.22 });
  const featherMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.9, side: THREE.DoubleSide });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xa11f1f, roughness: 0.75 });

  const shaftGeo = new THREE.CylinderGeometry(0.014, 0.016, 1.05, 6);
  shaftGeo.rotateX(Math.PI * 0.5);
  const shaft = new THREE.Mesh(shaftGeo, shaftMat);
  shaft.castShadow = true;
  g.add(shaft);

  const headGeo = new THREE.ConeGeometry(0.036, 0.19, 4);
  headGeo.rotateX(Math.PI * 0.5);
  const head = new THREE.Mesh(headGeo, steelMat);
  head.position.z = 0.59;
  head.castShadow = true;
  g.add(head);

  const bandGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.05, 6);
  bandGeo.rotateX(Math.PI * 0.5);
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.z = -0.34;
  g.add(band);

  const vaneGeo = new THREE.PlaneGeometry(0.11, 0.21);
  for (let i = 0; i < 3; i++) {
    const v = new THREE.Mesh(vaneGeo, featherMat);
    v.rotation.z = (i * Math.PI * 2) / 3;
    v.rotation.y = Math.PI * 0.5;
    v.position.z = -0.43;
    v.translateX(0.035);
    g.add(v);
  }
  return g;
}

export class FxSystem {
  readonly group = new THREE.Group();
  private readonly particles: BurstParticle[] = [];
  private readonly rings: RingWave[] = [];
  private readonly slashes: SlashArc[] = [];
  private readonly flights: FlightTask[] = [];
  private readonly splatters: THREE.Mesh[] = [];
  private readonly looseObjects: THREE.Object3D[] = [];

  private readonly sparkGeo = new THREE.BoxGeometry(0.035, 0.035, 0.26);
  private readonly dustGeo = new THREE.SphereGeometry(0.14, 7, 5);
  private readonly bloodGeo = new THREE.SphereGeometry(0.06, 6, 5);
  private readonly ringGeo = new THREE.RingGeometry(0.45, 0.58, 28);
  private readonly slashGeo = new THREE.RingGeometry(0.75, 1.32, 20, 1, -0.75, 1.5);
  private readonly splatterGeo = new THREE.CircleGeometry(0.48, 12);

  private readonly sparkMatBase = new THREE.MeshBasicMaterial({ color: 0xffd578, transparent: true, opacity: 1 });
  private readonly dustMatBase = new THREE.MeshStandardMaterial({ color: 0xb9aa92, roughness: 0.96, transparent: true, opacity: 0.7 });
  private readonly bloodMatBase = new THREE.MeshStandardMaterial({ color: 0x8f1116, roughness: 0.42, transparent: true, opacity: 0.95 });
  private readonly splatterMat = new THREE.MeshBasicMaterial({
    color: 0x6e0d12,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpNext = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  trackLooseObject(obj: THREE.Object3D): void {
    this.looseObjects.push(obj);
  }

  releaseProjectile(obj: THREE.Object3D): void {
    obj.removeFromParent();
  }

  spawnShockwave(pos: THREE.Vector3, heavy = false, gold = false): void {
    const mat = new THREE.MeshBasicMaterial({
      color: gold ? 0xf2c95f : 0xe4dccb,
      transparent: true,
      opacity: heavy ? 0.8 : 0.62,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.rotation.x = -Math.PI * 0.5;
    mesh.position.set(pos.x, 0.045, pos.z);
    this.group.add(mesh);
    this.rings.push({
      mesh,
      mat,
      age: 0,
      life: heavy ? 0.48 : 0.34,
      maxScale: heavy ? 3.8 : 2.35,
    });
  }

  spawnSparks(pos: THREE.Vector3, dir: THREE.Vector3, count = 12): void {
    const baseDir = dir.clone();
    if (baseDir.lengthSq() < 0.001) baseDir.set(0, 1, 0);
    baseDir.normalize();

    for (let i = 0; i < count; i++) {
      const mat = this.sparkMatBase.clone();
      if (i % 3 === 0) mat.color.setHex(0xffffff);
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.copy(pos);
      const vel = new THREE.Vector3(
        baseDir.x * 2.2 + (Math.random() - 0.5) * 4.8,
        1.8 + Math.random() * 3.8,
        baseDir.z * 2.2 + (Math.random() - 0.5) * 4.8
      );
      mesh.lookAt(pos.clone().add(vel));
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel,
        gravity: 9.8,
        age: 0,
        life: 0.24 + Math.random() * 0.16,
        startScale: 1.0,
        endScale: 0.2,
        growMode: false,
        fadeMat: mat,
      });
    }
  }

  spawnDust(pos: THREE.Vector3, heavy = false): void {
    const count = heavy ? 14 : 7;
    for (let i = 0; i < count; i++) {
      const mat = this.dustMatBase.clone();
      const mesh = new THREE.Mesh(this.dustGeo, mat);
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const spd = (heavy ? 1.5 : 0.9) + Math.random() * (heavy ? 1.6 : 0.8);
      mesh.position.set(pos.x + Math.cos(ang) * 0.22, 0.12 + Math.random() * 0.15, pos.z + Math.sin(ang) * 0.22);
      const vel = new THREE.Vector3(Math.cos(ang) * spd, (heavy ? 1.3 : 0.7) + Math.random() * 0.8, Math.sin(ang) * spd);
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel,
        gravity: 0.4,
        age: 0,
        life: heavy ? 0.75 + Math.random() * 0.28 : 0.45 + Math.random() * 0.18,
        startScale: heavy ? 1.0 : 0.65,
        endScale: heavy ? 2.6 : 1.55,
        growMode: true,
        fadeMat: mat,
      });
    }
  }

  spawnBlood(pos: THREE.Vector3, dir: THREE.Vector3, heavy = false): void {
    const baseDir = dir.clone();
    if (baseDir.lengthSq() < 0.001) baseDir.set(0, 0.4, 1);
    baseDir.normalize();

    const count = heavy ? 16 : 9;
    for (let i = 0; i < count; i++) {
      const mat = this.bloodMatBase.clone();
      const mesh = new THREE.Mesh(this.bloodGeo, mat);
      mesh.position.copy(pos);
      const vel = new THREE.Vector3(
        baseDir.x * (2.2 + Math.random() * 2.2) + (Math.random() - 0.5) * 2.4,
        1.5 + Math.random() * 2.6,
        baseDir.z * (2.2 + Math.random() * 2.2) + (Math.random() - 0.5) * 2.4
      );
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel,
        gravity: 11.0,
        age: 0,
        life: 0.36 + Math.random() * 0.24,
        startScale: heavy ? 1.3 : 0.95,
        endScale: 0.35,
        growMode: false,
        fadeMat: mat,
      });
    }

    // Add capped persistent splatter decal on granite floor
    const decal = new THREE.Mesh(this.splatterGeo, this.splatterMat);
    decal.rotation.x = -Math.PI * 0.5;
    decal.rotation.z = Math.random() * Math.PI * 2;
    decal.position.set(
      pos.x + (Math.random() - 0.5) * 0.35,
      0.032 + this.splatters.length * 0.0005,
      pos.z + (Math.random() - 0.5) * 0.35
    );
    const s = heavy ? 1.3 + Math.random() * 0.45 : 0.8 + Math.random() * 0.35;
    decal.scale.set(s, s * (0.7 + Math.random() * 0.5), 1);
    this.group.add(decal);
    this.splatters.push(decal);
    while (this.splatters.length > MAX_SPLATTERS) {
      const old = this.splatters.shift()!;
      old.removeFromParent();
    }
  }

  spawnSlashArc(
    origin: THREE.Vector3,
    yaw: number,
    localOffset: THREE.Vector3,
    heavy = false,
    tiltDeg = 0
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color: heavy ? 0xffdf85 : 0xeff6ff,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.slashGeo, mat);
    const worldOff = localOffset.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    mesh.position.copy(origin).add(worldOff);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw + Math.PI * 0.5;
    mesh.rotation.x = Math.PI * 0.5 + THREE.MathUtils.degToRad(tiltDeg);
    const startRotZ = -0.9;
    mesh.rotation.z = startRotZ;
    const sc = heavy ? 1.35 : 0.95;
    mesh.scale.set(sc, sc, sc);
    this.group.add(mesh);
    this.slashes.push({
      mesh,
      mat,
      age: 0,
      life: heavy ? 0.24 : 0.18,
      startRotZ,
      sweepZ: 1.9,
    });
  }

  flySpear(
    from: THREE.Vector3,
    to: THREE.Vector3,
    mats: SpearMaterials,
    dur = 0.34,
    arcY = 0.85
  ): Promise<THREE.Group> {
    const mesh = buildSpearMesh(mats, 2.05);
    mesh.position.copy(from);
    mesh.lookAt(to);
    this.group.add(mesh);
    return new Promise((resolve) => {
      this.flights.push({
        obj: mesh,
        from: from.clone(),
        to: to.clone(),
        arcY,
        age: 0,
        dur: Math.max(0.08, dur),
        spinZ: 0,
        resolve: () => resolve(mesh),
      });
    });
  }

  flyArrow(from: THREE.Vector3, to: THREE.Vector3, dur = 0.36, arcY = 1.65): Promise<THREE.Group> {
    const mesh = buildArrowMesh();
    mesh.position.copy(from);
    mesh.lookAt(to);
    this.group.add(mesh);
    return new Promise((resolve) => {
      this.flights.push({
        obj: mesh,
        from: from.clone(),
        to: to.clone(),
        arcY,
        age: 0,
        dur: Math.max(0.08, dur),
        spinZ: 12,
        resolve: () => resolve(mesh),
      });
    });
  }

  update(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      const t = Math.min(1, p.age / p.life);
      if (t >= 1) {
        p.mesh.removeFromParent();
        p.fadeMat.dispose();
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.mesh.position.y < 0.04) {
        p.mesh.position.y = 0.04;
        p.vel.y *= -0.2;
        p.vel.x *= 0.65;
        p.vel.z *= 0.65;
      }
      const s = THREE.MathUtils.lerp(p.startScale, p.endScale, t);
      p.mesh.scale.setScalar(s);
      p.fadeMat.opacity = (p.growMode ? 0.68 : 1.0) * (1 - t);
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      const t = Math.min(1, r.age / r.life);
      if (t >= 1) {
        r.mesh.removeFromParent();
        r.mat.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const eased = 1 - (1 - t) * (1 - t);
      r.mesh.scale.setScalar(0.3 + eased * r.maxScale);
      r.mat.opacity = 0.78 * (1 - t);
    }

    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const s = this.slashes[i];
      s.age += dt;
      const t = Math.min(1, s.age / s.life);
      if (t >= 1) {
        s.mesh.removeFromParent();
        s.mat.dispose();
        this.slashes.splice(i, 1);
        continue;
      }
      s.mesh.rotation.z = s.startRotZ + s.sweepZ * (1 - (1 - t) * (1 - t));
      s.mat.opacity = 0.92 * (1 - t * t);
    }

    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i];
      f.age += dt;
      const t = Math.min(1, f.age / f.dur);
      this.tmpVec.lerpVectors(f.from, f.to, t);
      this.tmpVec.y += Math.sin(t * Math.PI) * f.arcY;
      const tNext = Math.min(1, t + 0.03);
      if (t < 0.98) {
        this.tmpNext.lerpVectors(f.from, f.to, tNext);
        this.tmpNext.y += Math.sin(tNext * Math.PI) * f.arcY;
        f.obj.position.copy(this.tmpVec);
        f.obj.lookAt(this.tmpNext);
      } else {
        f.obj.position.copy(f.to);
      }
      if (f.spinZ !== 0) {
        f.obj.rotateZ(f.age * f.spinZ);
      }
      if (t >= 1) {
        this.flights.splice(i, 1);
        f.resolve(f.obj as THREE.Group);
      }
    }
  }

  clearBattleFx(): void {
    for (const p of this.particles) {
      p.mesh.removeFromParent();
      p.fadeMat.dispose();
    }
    this.particles.length = 0;

    for (const r of this.rings) {
      r.mesh.removeFromParent();
      r.mat.dispose();
    }
    this.rings.length = 0;

    for (const s of this.slashes) {
      s.mesh.removeFromParent();
      s.mat.dispose();
    }
    this.slashes.length = 0;

    for (const f of this.flights) {
      f.obj.removeFromParent();
      f.resolve(f.obj as THREE.Group);
    }
    this.flights.length = 0;

    for (const sp of this.splatters) {
      sp.removeFromParent();
    }
    this.splatters.length = 0;

    for (const obj of this.looseObjects) {
      obj.removeFromParent();
    }
    this.looseObjects.length = 0;
  }
}
