import * as THREE from 'three';

export interface SpearMaterials {
  wood: THREE.Material;
  trim: THREE.Material;
  metal: THREE.Material;
  accent: THREE.Material;
}

interface StreakParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  drag: number;
  gravity: number;
  age: number;
  life: number;
  startLen: number;
  endLen: number;
  fadeMat: THREE.MeshBasicMaterial;
  killAtGround: boolean;
}

interface SpritePuff {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  vel: THREE.Vector3;
  drag: number;
  gravity: number;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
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
  spinAngle: number;
  resolve: (obj: THREE.Group) => void;
}

interface LooseObjectEntry {
  obj: THREE.Object3D;
  age: number;
  ttl: number;
}

interface ThrustStrike {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  maxLen: number;
  width: number;
}

interface BloodPool {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  grow: number;
  startScale: number;
  targetScale: number;
  opacity: number;
}

const MAX_SPLATTERS = 32;
const MAX_POOLS = 24;

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Generate organic multi-lobed directional blood splatter textures with satellite flecks & soft wet edges. */
function makeBloodSplatterTexture(seed: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const rnd = seededRand(seed);

  ctx.clearRect(0, 0, size, size);
  const cx = size * 0.40;
  const cy = size * 0.50;

  // Irregular pooled core (layered jagged lobes, NOT a circle!)
  const drawBlob = (bx: number, by: number, rad: number, stretchX: number, stretchY: number, rot: number, alpha: number) => {
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(rot);
    ctx.scale(stretchX, stretchY);
    const pts = 18;
    ctx.beginPath();
    for (let i = 0; i <= pts; i++) {
      const a = (i / pts) * Math.PI * 2;
      const wob = 0.58 + 0.52 * Math.sin(a * 3 + seed * 1.1) * 0.5 + rnd() * 0.45;
      const r = rad * wob;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    const g = ctx.createRadialGradient(-rad * 0.1, -rad * 0.1, rad * 0.08, 0, 0, rad * 1.15);
    g.addColorStop(0, `rgba(62, 4, 8, ${alpha})`);
    g.addColorStop(0.55, `rgba(104, 10, 14, ${alpha * 0.94})`);
    g.addColorStop(0.86, `rgba(130, 16, 19, ${alpha * 0.68})`);
    g.addColorStop(1, `rgba(90, 8, 11, 0)`);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  };

  // Main wet pool + overlapping offset smear lobes along +X spray direction
  drawBlob(cx, cy, 34 + rnd() * 14, 1.35, 0.85, (rnd() - 0.5) * 0.4, 0.92);
  drawBlob(cx + 26 + rnd() * 18, cy + (rnd() - 0.5) * 26, 22 + rnd() * 12, 1.65, 0.62, (rnd() - 0.5) * 0.5, 0.86);
  drawBlob(cx - 12, cy + (rnd() - 0.5) * 22, 18 + rnd() * 10, 1.1, 0.72, rnd() * 1.5, 0.82);

  // Directional radiating streaks & tear-shaped droplets fanning toward +X
  const streakCount = 16 + Math.floor(rnd() * 8);
  for (let i = 0; i < streakCount; i++) {
    const spread = (rnd() - 0.5) * 1.35;
    const dist = 32 + Math.pow(rnd(), 0.75) * 84;
    const tx = cx + Math.cos(spread) * dist;
    const ty = cy + Math.sin(spread) * dist * 0.72;
    const len = 8 + rnd() * 20;
    const w = 1.6 + rnd() * 4.4;

    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(spread);
    const dg = ctx.createLinearGradient(-len * 0.6, 0, len * 0.6, 0);
    dg.addColorStop(0, 'rgba(95, 8, 12, 0.25)');
    dg.addColorStop(0.55, 'rgba(84, 7, 11, 0.88)');
    dg.addColorStop(1, 'rgba(54, 4, 7, 0.92)');
    ctx.fillStyle = dg;
    ctx.beginPath();
    ctx.ellipse(0, 0, len * 0.5, w * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Fine satellite micro-specks
  for (let i = 0; i < 28; i++) {
    const spread = (rnd() - 0.5) * 2.1;
    const dist = 28 + rnd() * 94;
    const px = cx + Math.cos(spread) * dist;
    const py = cy + Math.sin(spread) * dist;
    const r = 1.1 + rnd() * 3.1;
    ctx.fillStyle = `rgba(${72 + Math.floor(rnd() * 42)}, ${5 + Math.floor(rnd() * 10)}, ${8 + Math.floor(rnd() * 10)}, ${0.55 + rnd() * 0.4})`;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft translucent puff sprite texture for arterial mist & billowing battlefield dust. */
function makeSoftCloudTexture(innerRgba: string, midRgba: string, outerRgba: string, seed = 7): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const rnd = seededRand(seed);
  ctx.clearRect(0, 0, size, size);

  for (let i = 0; i < 7; i++) {
    const ox = size * 0.5 + (rnd() - 0.5) * 32;
    const oy = size * 0.5 + (rnd() - 0.5) * 32;
    const r = 28 + rnd() * 24;
    const g = ctx.createRadialGradient(ox, oy, 2, ox, oy, r);
    g.addColorStop(0, innerRgba);
    g.addColorStop(0.45, midRgba);
    g.addColorStop(1, outerRgba);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(ox, oy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Crisp feathered weapon slash crescent texture (replaces flat solid polygon ring). */
function makeSlashArcTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const g = ctx.createLinearGradient(0, h * 0.5, w, h * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.4, 'rgba(255,244,210,0.45)');
  g.addColorStop(0.82, 'rgba(255,255,255,0.95)');
  g.addColorStop(1, 'rgba(255,230,170,0)');

  ctx.strokeStyle = g;
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 1.15, h * 0.92, Math.PI * 1.16, Math.PI * 1.84);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Sharp linear lance/spear thrust glint — visually distinct from the crescent sword slash. */
function makeSpearThrustTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const g = ctx.createLinearGradient(0, h * 0.5, w, h * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.24, 'rgba(255,246,220,0.32)');
  g.addColorStop(0.68, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.88, 'rgba(255,228,168,0.82)');
  g.addColorStop(1, 'rgba(255,220,150,0)');

  // Long diamond lance shaft with a hot needle core
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.5);
  ctx.lineTo(w * 0.30, h * 0.40);
  ctx.lineTo(w * 0.86, h * 0.46);
  ctx.lineTo(w, h * 0.5);
  ctx.lineTo(w * 0.86, h * 0.54);
  ctx.lineTo(w * 0.30, h * 0.60);
  ctx.closePath();
  ctx.fill();

  const core = ctx.createLinearGradient(0, 0, w, 0);
  core.addColorStop(0, 'rgba(255,255,255,0)');
  core.addColorStop(0.6, 'rgba(255,255,255,0.95)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.strokeStyle = core;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(w * 0.05, h * 0.5);
  ctx.lineTo(w * 0.98, h * 0.5);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function buildSpearMesh(mats: SpearMaterials, length = 2.1): THREE.Group {
  const g = new THREE.Group();
  const shaftGeo = new THREE.CylinderGeometry(0.020, 0.025, length * 0.78, 8);
  shaftGeo.rotateX(Math.PI * 0.5);
  const shaft = new THREE.Mesh(shaftGeo, mats.wood);
  shaft.position.z = length * 0.06;
  shaft.castShadow = true;
  g.add(shaft);

  const collarGeo = new THREE.CylinderGeometry(0.034, 0.026, 0.14, 8);
  collarGeo.rotateX(Math.PI * 0.5);
  const collar = new THREE.Mesh(collarGeo, mats.trim);
  collar.position.z = length * 0.44;
  g.add(collar);

  const bladeGeo = new THREE.ConeGeometry(0.058, 0.42, 6);
  bladeGeo.rotateX(Math.PI * 0.5);
  bladeGeo.scale(1.0, 0.34, 1.0);
  const blade = new THREE.Mesh(bladeGeo, mats.metal);
  blade.position.z = length * 0.65;
  blade.castShadow = true;
  g.add(blade);

  const buttGeo = new THREE.ConeGeometry(0.030, 0.13, 6);
  buttGeo.rotateX(-Math.PI * 0.5);
  const butt = new THREE.Mesh(buttGeo, mats.trim);
  butt.position.z = -length * 0.38;
  g.add(butt);

  const pennantGeo = new THREE.BoxGeometry(0.012, 0.13, 0.24);
  const pennant = new THREE.Mesh(pennantGeo, mats.accent);
  pennant.position.set(0, -0.075, length * 0.34);
  g.add(pennant);
  return g;
}

export function buildArrowMesh(): THREE.Group {
  const g = new THREE.Group();
  const shaftMat = new THREE.MeshStandardMaterial({ color: 0x3b2818, roughness: 0.78 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0xd4dae3, metalness: 0.88, roughness: 0.22 });
  const featherMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.9, side: THREE.DoubleSide });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xa11f1f, roughness: 0.75 });

  const shaftGeo = new THREE.CylinderGeometry(0.014, 0.016, 1.12, 6);
  shaftGeo.rotateX(Math.PI * 0.5);
  const shaft = new THREE.Mesh(shaftGeo, shaftMat);
  shaft.castShadow = true;
  g.add(shaft);

  const headGeo = new THREE.ConeGeometry(0.036, 0.20, 4);
  headGeo.rotateX(Math.PI * 0.5);
  const head = new THREE.Mesh(headGeo, steelMat);
  head.position.z = 0.62;
  head.castShadow = true;
  g.add(head);

  const bandGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.05, 6);
  bandGeo.rotateX(Math.PI * 0.5);
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.z = -0.36;
  g.add(band);

  const vaneGeo = new THREE.PlaneGeometry(0.11, 0.22);
  for (let i = 0; i < 3; i++) {
    const v = new THREE.Mesh(vaneGeo, featherMat);
    v.rotation.z = (i * Math.PI * 2) / 3;
    v.rotation.y = Math.PI * 0.5;
    v.position.z = -0.46;
    v.translateX(0.035);
    g.add(v);
  }
  return g;
}

/** Move the projectile origin from its shaft center to the blade/arrow tip so impacts land AT `to`. */
function anchorProjectileAtTip(group: THREE.Group, tipDistance: number): THREE.Group {
  for (const child of group.children) {
    child.position.z -= tipDistance;
  }
  return group;
}

const SPEAR_TIP_SHAFT_FACTOR = 0.65;
const SPEAR_BLADE_HALF = 0.21;
const ARROW_TIP_DISTANCE = 0.72;

export class FxSystem {
  readonly group = new THREE.Group();
  private readonly streaks: StreakParticle[] = [];
  private readonly puffs: SpritePuff[] = [];
  private readonly rings: RingWave[] = [];
  private readonly slashes: SlashArc[] = [];
  private readonly thrusts: ThrustStrike[] = [];
  private readonly flights: FlightTask[] = [];
  private readonly splatters: THREE.Mesh[] = [];
  private readonly pools: BloodPool[] = [];
  private readonly looseObjects: LooseObjectEntry[] = [];

  // Tapered elongated streak aligned along +Z so lookAt(pos + vel) stretches liquid/spark along motion!
  private readonly bloodStreakGeo: THREE.CylinderGeometry;
  private readonly sparkStreakGeo: THREE.CylinderGeometry;
  private readonly ringGeo = new THREE.RingGeometry(0.42, 0.54, 32);
  private readonly slashGeo = new THREE.PlaneGeometry(2.15, 1.08);
  private readonly thrustGeo = new THREE.PlaneGeometry(2.6, 0.46);
  private readonly splatterGeo = new THREE.PlaneGeometry(1.55, 1.15);

  private readonly bloodSplatterTexs: THREE.CanvasTexture[];
  private readonly bloodMistTex: THREE.CanvasTexture;
  private readonly dustTex: THREE.CanvasTexture;
  private readonly flashTex: THREE.CanvasTexture;
  private readonly slashTex: THREE.CanvasTexture;
  private readonly thrustTex: THREE.CanvasTexture;

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpNext = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);

    this.bloodStreakGeo = new THREE.CylinderGeometry(0.006, 0.022, 0.28, 5);
    this.bloodStreakGeo.rotateX(Math.PI * 0.5);

    this.sparkStreakGeo = new THREE.CylinderGeometry(0.004, 0.015, 0.36, 4);
    this.sparkStreakGeo.rotateX(Math.PI * 0.5);

    this.bloodSplatterTexs = [
      makeBloodSplatterTexture(1011),
      makeBloodSplatterTexture(2029),
      makeBloodSplatterTexture(3049),
      makeBloodSplatterTexture(4073),
    ];
    this.bloodMistTex = makeSoftCloudTexture(
      'rgba(116, 12, 16, 0.65)',
      'rgba(88, 8, 12, 0.38)',
      'rgba(60, 4, 7, 0)',
      505
    );
    this.dustTex = makeSoftCloudTexture(
      'rgba(196, 180, 152, 0.62)',
      'rgba(176, 158, 130, 0.32)',
      'rgba(156, 138, 112, 0)',
      809
    );
    this.flashTex = makeSoftCloudTexture(
      'rgba(255, 252, 232, 0.95)',
      'rgba(255, 198, 92, 0.55)',
      'rgba(255, 140, 20, 0)',
      911
    );
    this.slashTex = makeSlashArcTexture();
    this.thrustTex = makeSpearThrustTexture();
  }

  /** Track a short-lived war projectile (e.g. ground arrow). Auto-removed after ttl so nothing lingers after a kill. */
  trackLooseObject(obj: THREE.Object3D, ttl = 0.9): void {
    this.looseObjects.push({ obj, age: 0, ttl: Math.max(0.12, ttl) });
  }

  releaseProjectile(obj: THREE.Object3D): void {
    obj.removeFromParent();
    for (let i = this.looseObjects.length - 1; i >= 0; i--) {
      if (this.looseObjects[i].obj === obj) this.looseObjects.splice(i, 1);
    }
  }

  spawnShockwave(pos: THREE.Vector3, heavy = false, gold = false): void {
    const mat = new THREE.MeshBasicMaterial({
      color: gold ? 0xf2c95f : 0xe4dccb,
      transparent: true,
      opacity: heavy ? 0.68 : 0.48,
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
      life: heavy ? 0.52 : 0.36,
      maxScale: heavy ? 3.8 : 2.35,
    });
  }

  spawnSparks(pos: THREE.Vector3, dir: THREE.Vector3, count = 14): void {
    const baseDir = dir.clone();
    if (baseDir.lengthSq() < 0.001) baseDir.set(0, 1, 0);
    baseDir.normalize();

    // Hot white-gold steel impact flash
    const flashMat = new THREE.SpriteMaterial({
      map: this.flashTex,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.position.copy(pos);
    flash.scale.setScalar(0.55);
    this.group.add(flash);
    this.puffs.push({
      sprite: flash,
      mat: flashMat,
      vel: new THREE.Vector3(0, 0.15, 0),
      drag: 4,
      gravity: 0,
      age: 0,
      life: 0.16,
      startScale: 0.45,
      endScale: 1.55,
      baseOpacity: 0.95,
    });

    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xffffff : i % 2 === 0 ? 0xffd76e : 0xff9d3b,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.sparkStreakGeo, mat);
      mesh.position.copy(pos);
      const vel = new THREE.Vector3(
        baseDir.x * (2.6 + Math.random() * 2.2) + (Math.random() - 0.5) * 6.0,
        1.6 + Math.random() * 4.4,
        baseDir.z * (2.6 + Math.random() * 2.2) + (Math.random() - 0.5) * 6.0
      );
      this.tmpVec.copy(pos).add(vel);
      mesh.lookAt(this.tmpVec);
      this.group.add(mesh);
      this.streaks.push({
        mesh,
        vel,
        drag: 2.2,
        gravity: 12.5,
        age: 0,
        life: 0.22 + Math.random() * 0.16,
        startLen: 0.8 + Math.random() * 0.7,
        endLen: 0.18,
        fadeMat: mat,
        killAtGround: true,
      });
    }
  }

  spawnDust(pos: THREE.Vector3, heavy = false): void {
    const count = heavy ? 9 : 6;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.dustTex,
        transparent: true,
        opacity: heavy ? 0.5 : 0.42,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.6;
      const spd = (heavy ? 1.3 : 0.8) + Math.random() * (heavy ? 1.4 : 0.9);
      sprite.position.set(
        pos.x + Math.cos(ang) * 0.26,
        0.22 + Math.random() * 0.25,
        pos.z + Math.sin(ang) * 0.26
      );
      const startScale = heavy ? 0.85 : 0.55;
      sprite.scale.setScalar(startScale);
      this.group.add(sprite);
      this.puffs.push({
        sprite,
        mat,
        vel: new THREE.Vector3(Math.cos(ang) * spd, (heavy ? 0.85 : 0.55) + Math.random() * 0.6, Math.sin(ang) * spd),
        drag: 1.9,
        gravity: -0.15,
        age: 0,
        life: heavy ? 0.95 + Math.random() * 0.3 : 0.65 + Math.random() * 0.24,
        startScale,
        endScale: heavy ? 2.4 : 1.75,
        baseOpacity: heavy ? 0.5 : 0.42,
      });
    }
  }

  /** Low, thin scuff cloud kicked up while a corpse is dragged — never a fog bank over the body. */
  spawnDragDust(pos: THREE.Vector3, heavy = false): void {
    const count = heavy ? 3 : 2;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.dustTex,
        transparent: true,
        opacity: heavy ? 0.22 : 0.16,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      const ang = Math.random() * Math.PI * 2;
      sprite.position.set(
        pos.x + (Math.random() - 0.5) * 0.7,
        0.12 + Math.random() * 0.14,
        pos.z + (Math.random() - 0.5) * 0.7
      );
      const startScale = heavy ? 0.4 : 0.27;
      sprite.scale.setScalar(startScale);
      this.group.add(sprite);
      this.puffs.push({
        sprite,
        mat,
        vel: new THREE.Vector3(Math.cos(ang) * 0.28, 0.2 + Math.random() * 0.16, Math.sin(ang) * 0.28),
        drag: 2.4,
        gravity: -0.05,
        age: 0,
        life: 0.5 + Math.random() * 0.2,
        startScale,
        endScale: heavy ? 1.3 : 0.9,
        baseOpacity: heavy ? 0.22 : 0.16,
      });
    }
  }

  /**
   * Realistic directional blood spray:
   * - Soft arterial crimson mist puff right at wound exit
   * - Velocity-stretched tapered crimson liquid streaks fanning away from strike vector (never bouncing balls!)
   * - Organic irregular multi-lobed CanvasTexture splatter decal aligned along impact direction
   */
  spawnBlood(pos: THREE.Vector3, dir: THREE.Vector3, heavy = false): void {
    const baseDir = dir.clone();
    if (baseDir.lengthSq() < 0.001) baseDir.set(0, 0.2, 1);
    baseDir.y = Math.max(0.08, Math.min(0.42, baseDir.y + 0.16));
    baseDir.normalize();

    // 1. Soft arterial mist cloud bursts (brief & translucent so crisp floor splatters shine through!)
    const mistCount = heavy ? 3 : 2;
    for (let i = 0; i < mistCount; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.bloodMistTex,
        transparent: true,
        opacity: heavy ? 0.52 : 0.42,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(pos);
      const startScale = heavy ? 0.36 : 0.26;
      sprite.scale.setScalar(startScale);
      this.group.add(sprite);
      this.puffs.push({
        sprite,
        mat,
        vel: new THREE.Vector3(
          baseDir.x * (1.2 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.9,
          0.35 + Math.random() * 0.75,
          baseDir.z * (1.2 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.9
        ),
        drag: 3.1,
        gravity: 0.65,
        age: 0,
        life: heavy ? 0.34 + Math.random() * 0.12 : 0.26 + Math.random() * 0.1,
        startScale,
        endScale: heavy ? 1.25 : 0.92,
        baseOpacity: heavy ? 0.52 : 0.42,
      });
    }

    // 2. Elongated directional liquid arterial droplets/streaks
    const streakCount = heavy ? 28 : 16;
    const palette = [0x4c0408, 0x6c080d, 0x8a1015, 0x5c060a];
    for (let i = 0; i < streakCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: palette[i % palette.length],
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.bloodStreakGeo, mat);
      mesh.position.copy(pos);
      const speed = (heavy ? 2.8 : 2.1) + Math.random() * (heavy ? 4.4 : 2.8);
      const spreadX = (Math.random() - 0.5) * 1.15;
      const spreadY = (Math.random() - 0.22) * 0.95;
      const spreadZ = (Math.random() - 0.5) * 1.15;
      const vel = new THREE.Vector3(
        baseDir.x * speed + spreadX * 2.2,
        Math.max(0.25, baseDir.y * speed + spreadY * 2.4),
        baseDir.z * speed + spreadZ * 2.2
      );
      this.tmpVec.copy(pos).add(vel);
      mesh.lookAt(this.tmpVec);
      this.group.add(mesh);
      this.streaks.push({
        mesh,
        vel,
        drag: 1.8,
        gravity: 12.8,
        age: 0,
        life: 0.34 + Math.random() * 0.28,
        startLen: (heavy ? 1.25 : 0.85) + Math.random() * 0.85,
        endLen: 0.32,
        fadeMat: mat,
        killAtGround: true,
      });
    }

    // 3. Organic irregular multi-lobed splatter decal oriented along strike direction
    const tex = this.bloodSplatterTexs[Math.floor(Math.random() * this.bloodSplatterTexs.length)];
    const decalMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: heavy ? 0.90 : 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const decal = new THREE.Mesh(this.splatterGeo, decalMat);
    const strikeAngle = Math.atan2(baseDir.z, baseDir.x);
    decal.rotation.x = -Math.PI * 0.5;
    decal.rotation.z = -strikeAngle + (Math.random() - 0.5) * 0.25;
    const shift = heavy ? 0.42 : 0.28;
    decal.position.set(
      pos.x + baseDir.x * shift + (Math.random() - 0.5) * 0.22,
      0.032 + this.splatters.length * 0.0006,
      pos.z + baseDir.z * shift + (Math.random() - 0.5) * 0.22
    );
    const sc = heavy ? 1.25 + Math.random() * 0.55 : 0.82 + Math.random() * 0.35;
    decal.scale.set(sc * (1.05 + Math.random() * 0.25), sc * (0.85 + Math.random() * 0.25), 1);
    this.group.add(decal);
    this.splatters.push(decal);
    while (this.splatters.length > MAX_SPLATTERS) {
      const old = this.splatters.shift()!;
      (old.material as THREE.Material).dispose();
      old.removeFromParent();
    }
  }

  /**
   * Persistent growing blood decal (used for corpse pooling, oozing and drag trails).
   * Uses the same organic splatter canvases, kept dark & wet and capped so long games stay fast.
   */
  spawnBloodPool(
    pos: THREE.Vector3,
    opts?: { scale?: number; angle?: number; dark?: boolean; grow?: number; opacity?: number }
  ): void {
    const tex = this.bloodSplatterTexs[Math.floor(Math.random() * this.bloodSplatterTexs.length)];
    const targetScale = opts?.scale ?? 0.85;
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: opts?.dark ? 0xb8b0b0 : 0xffffff,
      transparent: true,
      opacity: opts?.opacity ?? (opts?.dark ? 0.72 : 0.82),
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const mesh = new THREE.Mesh(this.splatterGeo, mat);
    mesh.rotation.x = -Math.PI * 0.5;
    mesh.rotation.z = opts?.angle ?? Math.random() * Math.PI * 2;
    mesh.position.set(
      pos.x + (Math.random() - 0.5) * 0.16,
      0.031 + (this.splatters.length + this.pools.length) * 0.00045,
      pos.z + (Math.random() - 0.5) * 0.16
    );
    const startScale = targetScale * 0.16;
    mesh.scale.set(startScale, startScale * 0.86, 1);
    this.group.add(mesh);
    this.pools.push({
      mesh,
      mat,
      age: 0,
      grow: Math.max(0.08, opts?.grow ?? 0.55),
      startScale,
      targetScale,
      opacity: mat.opacity,
    });
    while (this.pools.length > MAX_POOLS) {
      const old = this.pools.shift()!;
      old.mat.dispose();
      old.mesh.removeFromParent();
    }
  }

  /** Ongoing low blood seep: small wet pool pulse + a few dark low droplets. */
  spawnBloodOoze(pos: THREE.Vector3, dir?: THREE.Vector3, scale = 0.7): void {
    const angle = dir ? Math.atan2(dir.z, dir.x) : Math.random() * Math.PI * 2;
    this.spawnBloodPool(pos, {
      scale: scale * (0.8 + Math.random() * 0.35),
      angle: angle + (Math.random() - 0.5) * 0.8,
      grow: 0.8,
      opacity: 0.78,
    });
    const drops = 2 + Math.floor(Math.random() * 2);
    const palette = [0x4a0408, 0x65080d, 0x7a0d13];
    const baseDir = dir ? dir.clone().setY(0).normalize() : new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < drops; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: palette[Math.floor(Math.random() * palette.length)],
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.bloodStreakGeo, mat);
      mesh.position.set(pos.x + (Math.random() - 0.5) * 0.34, 0.09 + Math.random() * 0.08, pos.z + (Math.random() - 0.5) * 0.34);
      const vel = new THREE.Vector3(
        baseDir.x * (0.25 + Math.random() * 0.35) + (Math.random() - 0.5) * 0.55,
        0.25 + Math.random() * 0.32,
        baseDir.z * (0.25 + Math.random() * 0.35) + (Math.random() - 0.5) * 0.55
      );
      this.tmpVec.copy(mesh.position).add(vel);
      mesh.lookAt(this.tmpVec);
      this.group.add(mesh);
      this.streaks.push({
        mesh,
        vel,
        drag: 2.4,
        gravity: 8.5,
        age: 0,
        life: 0.28 + Math.random() * 0.16,
        startLen: 0.42 + Math.random() * 0.25,
        endLen: 0.2,
        fadeMat: mat,
        killAtGround: true,
      });
    }
  }

  /** Blood smeared on granite behind a corpse being dragged off the board. */
  spawnBloodTrail(pos: THREE.Vector3, dir: THREE.Vector3, scale = 0.66): void {
    const angle = Math.atan2(dir.z, dir.x);
    this.spawnBloodPool(pos, {
      scale: scale * (0.82 + Math.random() * 0.3),
      angle: angle + (Math.random() - 0.5) * 0.5,
      grow: 0.22,
      opacity: 0.76,
    });
    if (Math.random() < 0.55) {
      this.spawnBloodOoze(pos.clone().addScaledVector(dir, 0.18), dir, scale * 0.55);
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
      map: this.slashTex,
      color: heavy ? 0xffdf85 : 0xeff6ff,
      transparent: true,
      opacity: heavy ? 0.88 : 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(this.slashGeo, mat);
    const worldOff = localOffset.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    mesh.position.copy(origin).add(worldOff);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw + Math.PI * 0.5;
    mesh.rotation.x = Math.PI * 0.28 + THREE.MathUtils.degToRad(tiltDeg);
    const startRotZ = -0.7;
    mesh.rotation.z = startRotZ;
    const sc = heavy ? 1.25 : 0.92;
    mesh.scale.set(sc, sc, sc);
    this.group.add(mesh);
    this.slashes.push({
      mesh,
      mat,
      age: 0,
      life: heavy ? 0.22 : 0.16,
      startRotZ,
      sweepZ: 1.5,
    });
  }

  /** Fast linear spear/lance thrust flash along the facing direction (never a sword crescent). */
  spawnSpearThrust(
    origin: THREE.Vector3,
    yaw: number,
    localOffset: THREE.Vector3,
    heavy = false
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: this.thrustTex,
      color: heavy ? 0xffe4a0 : 0xf4f8ff,
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(this.thrustGeo, mat);
    const worldOff = localOffset.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    mesh.position.copy(origin).add(worldOff);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw - Math.PI * 0.5;
    mesh.rotation.z = 0.10;
    mesh.scale.set(0.34, heavy ? 1.4 : 1.0, 1);
    this.group.add(mesh);
    this.thrusts.push({
      mesh,
      mat,
      age: 0,
      life: heavy ? 0.17 : 0.135,
      maxLen: heavy ? 1.26 : 0.98,
      width: heavy ? 1.38 : 0.98,
    });
  }

  /** Short un-arced forward stab used for melee second-spear takedown; resolves same as flySpear. */
  thrustSpear(
    from: THREE.Vector3,
    to: THREE.Vector3,
    mats: SpearMaterials,
    dur = 0.16
  ): Promise<THREE.Group> {
    const len = 2.4;
    const mesh = anchorProjectileAtTip(
      buildSpearMesh(mats, len),
      len * SPEAR_TIP_SHAFT_FACTOR + SPEAR_BLADE_HALF
    );
    mesh.position.copy(from);
    mesh.lookAt(to);
    this.group.add(mesh);
    return new Promise((resolve) => {
      this.flights.push({
        obj: mesh,
        from: from.clone(),
        to: to.clone(),
        arcY: 0.02,
        age: 0,
        dur: Math.max(0.08, dur),
        spinZ: 0,
        spinAngle: 0,
        resolve: () => resolve(mesh),
      });
    });
  }

  flySpear(
    from: THREE.Vector3,
    to: THREE.Vector3,
    mats: SpearMaterials,
    dur = 0.34,
    arcY = 0.85
  ): Promise<THREE.Group> {
    const len = 2.1;
    const mesh = anchorProjectileAtTip(
      buildSpearMesh(mats, len),
      len * SPEAR_TIP_SHAFT_FACTOR + SPEAR_BLADE_HALF
    );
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
        spinAngle: 0,
        resolve: () => resolve(mesh),
      });
    });
  }

  flyArrow(from: THREE.Vector3, to: THREE.Vector3, dur = 0.36, arcY = 1.65): Promise<THREE.Group> {
    const arrow = buildArrowMesh();
    // Chess-scale fletched war arrow (~0.85m) so it reads as embedded ammunition, not a giant lance.
    arrow.scale.setScalar(0.66);
    const mesh = anchorProjectileAtTip(arrow, ARROW_TIP_DISTANCE);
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
        spinAngle: 0,
        resolve: () => resolve(mesh),
      });
    });
  }

  update(dt: number): void {
    for (let i = this.streaks.length - 1; i >= 0; i--) {
      const p = this.streaks[i];
      p.age += dt;
      const t = Math.min(1, p.age / p.life);
      if (t >= 1) {
        p.mesh.removeFromParent();
        p.fadeMat.dispose();
        this.streaks.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vel.x *= damp;
      p.vel.z *= damp;
      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.killAtGround && p.mesh.position.y <= 0.03) {
        p.mesh.removeFromParent();
        p.fadeMat.dispose();
        this.streaks.splice(i, 1);
        continue;
      }
      this.tmpVec.copy(p.mesh.position).add(p.vel);
      p.mesh.lookAt(this.tmpVec);
      const speedFactor = Math.min(2.2, Math.max(0.35, p.vel.length() * 0.28));
      const len = THREE.MathUtils.lerp(p.startLen, p.endLen, t) * speedFactor;
      const width = THREE.MathUtils.lerp(1.0, 0.45, t);
      p.mesh.scale.set(width, width, len);
      p.fadeMat.opacity = 0.94 * (1 - t * t);
    }

    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      const t = Math.min(1, p.age / p.life);
      if (t >= 1) {
        p.sprite.removeFromParent();
        p.mat.dispose();
        this.puffs.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vel.multiplyScalar(damp);
      p.vel.y -= p.gravity * dt;
      p.sprite.position.addScaledVector(p.vel, dt);
      const eased = 1 - (1 - t) * (1 - t);
      p.sprite.scale.setScalar(THREE.MathUtils.lerp(p.startScale, p.endScale, eased));
      p.mat.opacity = p.baseOpacity * (1 - t * t);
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
      r.mat.opacity = 0.65 * (1 - t);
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
      s.mat.opacity = 0.88 * (1 - t * t);
    }

    for (let i = this.thrusts.length - 1; i >= 0; i--) {
      const th = this.thrusts[i];
      th.age += dt;
      const t = Math.min(1, th.age / th.life);
      if (t >= 1) {
        th.mesh.removeFromParent();
        th.mat.dispose();
        this.thrusts.splice(i, 1);
        continue;
      }
      // Snap outward quickly, then thin out as the glint dissipates
      const reach = 1 - (1 - t) * (1 - t) * (1 - t);
      th.mesh.scale.x = 0.34 + (th.maxLen - 0.34) * reach;
      th.mesh.scale.y = th.width * (1 - t * 0.45);
      th.mat.opacity = 0.96 * (1 - t * t);
    }

    for (let i = this.pools.length - 1; i >= 0; i--) {
      const p = this.pools[i];
      p.age += dt;
      const t = Math.min(1, p.age / p.grow);
      const e = 1 - (1 - t) * (1 - t);
      const sc = THREE.MathUtils.lerp(p.startScale, p.targetScale, e);
      p.mesh.scale.set(sc, sc * 0.86, 1);
      // Slow wet sheen pulse so pooling blood still feels alive
      p.mat.opacity = p.opacity * (0.9 + 0.1 * Math.sin(p.age * 1.7));
    }

    for (let i = this.looseObjects.length - 1; i >= 0; i--) {
      const lo = this.looseObjects[i];
      lo.age += dt;
      if (lo.age >= lo.ttl) {
        lo.obj.removeFromParent();
        this.looseObjects.splice(i, 1);
      }
    }

    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i];
      f.age += dt;
      const t = Math.min(1, f.age / f.dur);
      this.tmpVec.lerpVectors(f.from, f.to, t);
      this.tmpVec.y += Math.sin(t * Math.PI) * f.arcY;
      if (t < 0.98) {
        const tNext = Math.min(1, t + 0.03);
        this.tmpNext.lerpVectors(f.from, f.to, tNext);
        this.tmpNext.y += Math.sin(tNext * Math.PI) * f.arcY;
        f.obj.position.copy(this.tmpVec);
        f.obj.lookAt(this.tmpNext);
        // Absolute spin relative to lookAt orientation (never accumulates quadratically!)
        if (f.spinZ !== 0) f.obj.rotateZ(f.age * f.spinZ);
      } else {
        f.obj.position.copy(f.to);
      }
      if (t >= 1) {
        this.flights.splice(i, 1);
        f.resolve(f.obj as THREE.Group);
      }
    }
  }

  clearBattleFx(): void {
    for (const p of this.streaks) {
      p.mesh.removeFromParent();
      p.fadeMat.dispose();
    }
    this.streaks.length = 0;

    for (const p of this.puffs) {
      p.sprite.removeFromParent();
      p.mat.dispose();
    }
    this.puffs.length = 0;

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

    for (const th of this.thrusts) {
      th.mesh.removeFromParent();
      th.mat.dispose();
    }
    this.thrusts.length = 0;

    for (const p of this.pools) {
      p.mat.dispose();
      p.mesh.removeFromParent();
    }
    this.pools.length = 0;

    for (const f of this.flights) {
      f.obj.removeFromParent();
      f.resolve(f.obj as THREE.Group);
    }
    this.flights.length = 0;

    for (const sp of this.splatters) {
      (sp.material as THREE.Material).dispose();
      sp.removeFromParent();
    }
    this.splatters.length = 0;

    for (const lo of this.looseObjects) {
      lo.obj.removeFromParent();
    }
    this.looseObjects.length = 0;
  }
}
