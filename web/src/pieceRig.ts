import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { PieceColor, PieceType } from './types';
import type { PieceMaterials } from './materials';
import { buildSpearMesh, type SpearMaterials } from './fx';

const TYPE_TO_FILE: Record<PieceType, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

interface SavedTransform {
  pos: THREE.Vector3;
  rot: THREE.Euler;
  scale: THREE.Vector3;
}

export class PieceModelLibrary {
  private readonly templates = new Map<PieceType, THREE.Group>();
  private readonly loader = new GLTFLoader();

  async loadAll(onProgress?: (pct: number, label: string) => void): Promise<void> {
    const entries: Array<[PieceType, string]> = [
      ['p', 'Infantry'],
      ['n', 'Cavalry Knights'],
      ['b', 'War Elephants'],
      ['r', 'War Chariots'],
      ['q', 'Royal Queens'],
      ['k', 'Royal Kings'],
    ];

    for (let i = 0; i < entries.length; i++) {
      const [type, label] = entries[i];
      onProgress?.(Math.round((i / entries.length) * 100), `Sculpting ${label}…`);
      const file = TYPE_TO_FILE[type];
      const gltf = await this.loader.loadAsync(`./assets/models/${file}.glb`);
      this.templates.set(type, gltf.scene);
    }
    onProgress?.(100, 'Preparing battlefield…');
  }

  spawn(color: PieceColor, type: PieceType, square: string, mats: PieceMaterials): PieceRig {
    const tpl = this.templates.get(type);
    if (!tpl) {
      throw new Error(`Model template missing for piece type "${type}"`);
    }
    const clone = tpl.clone(true);
    const pal = mats.getPalette(color, type);
    const fallbackMat = pal.get('Mat_Cloth')!;

    clone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map((m) => pal.get(m.name) ?? fallbackMat);
        } else if (obj.material) {
          obj.material = pal.get(obj.material.name) ?? fallbackMat;
        }
      }
    });

    return new PieceRig(color, type, square, clone);
  }
}

export class PieceRig {
  readonly color: PieceColor;
  readonly type: PieceType;
  square: string;
  readonly root = new THREE.Group();
  readonly model: THREE.Group;
  readonly facingYaw: number;

  bodyRoot: THREE.Object3D | null = null;
  headPivot: THREE.Object3D | null = null;
  crownNode: THREE.Object3D | null = null;
  leftArm: THREE.Object3D | null = null;
  rightArm: THREE.Object3D | null = null;
  leftLeg: THREE.Object3D | null = null;
  rightLeg: THREE.Object3D | null = null;
  shieldPivot: THREE.Object3D | null = null;
  weaponNode: THREE.Object3D | null = null;
  mountPivot: THREE.Object3D | null = null;
  mountHead: THREE.Object3D | null = null;
  trunkPivot: THREE.Object3D | null = null;
  bannerCloth: THREE.Object3D | null = null;
  wheelL: THREE.Object3D | null = null;
  wheelR: THREE.Object3D | null = null;
  mountLegs: THREE.Object3D[] = [];

  busy = false;
  alive = true;
  private idlePhase: number;
  private readonly saved = new Map<THREE.Object3D, SavedTransform>();
  private tempSpear: THREE.Group | null = null;
  private readonly embedded: THREE.Object3D[] = [];

  constructor(color: PieceColor, type: PieceType, square: string, model: THREE.Group) {
    this.color = color;
    this.type = type;
    this.square = square;
    this.model = model;
    // White faces -Z (PI), Black faces +Z (0); GLB authored forward is +Z
    this.facingYaw = color === 'w' ? Math.PI : 0;
    this.idlePhase = Math.random() * Math.PI * 2;

    this.root.add(model);
    this.root.rotation.y = this.facingYaw;

    const legMap = new Map<string, THREE.Object3D>();
    model.traverse((obj) => {
      switch (obj.name) {
        case 'BodyRoot':
          this.bodyRoot = obj;
          break;
        case 'HeadPivot':
          this.headPivot = obj;
          break;
        case 'CrownNode':
          this.crownNode = obj;
          break;
        case 'LeftArm':
          this.leftArm = obj;
          break;
        case 'RightArm':
          this.rightArm = obj;
          break;
        case 'LeftLeg':
          this.leftLeg = obj;
          break;
        case 'RightLeg':
          this.rightLeg = obj;
          break;
        case 'ShieldPivot':
          this.shieldPivot = obj;
          break;
        case 'WeaponNode':
          this.weaponNode = obj;
          break;
        case 'MountPivot':
          this.mountPivot = obj;
          break;
        case 'MountHead':
          this.mountHead = obj;
          break;
        case 'TrunkPivot':
          this.trunkPivot = obj;
          break;
        case 'BannerCloth':
          this.bannerCloth = obj;
          break;
        case 'Wheel_L':
          this.wheelL = obj;
          break;
        case 'Wheel_R':
          this.wheelR = obj;
          break;
        case 'MountLeg_FL':
        case 'MountLeg_FR':
        case 'MountLeg_BL':
        case 'MountLeg_BR':
          legMap.set(obj.name, obj);
          break;
        default:
          break;
      }
    });

    for (const key of ['MountLeg_FL', 'MountLeg_FR', 'MountLeg_BL', 'MountLeg_BR']) {
      const l = legMap.get(key);
      if (l) this.mountLegs.push(l);
    }

    const tracked: Array<THREE.Object3D | null> = [
      this.model,
      this.bodyRoot,
      this.headPivot,
      this.crownNode,
      this.leftArm,
      this.rightArm,
      this.leftLeg,
      this.rightLeg,
      this.shieldPivot,
      this.weaponNode,
      this.mountPivot,
      this.mountHead,
      this.trunkPivot,
      this.bannerCloth,
      this.wheelL,
      this.wheelR,
      ...this.mountLegs,
    ];
    for (const t of tracked) {
      if (t) {
        this.saved.set(t, {
          pos: t.position.clone(),
          rot: t.rotation.clone(),
          scale: t.scale.clone(),
        });
      }
    }
  }

  getBasePos(obj: THREE.Object3D | null): THREE.Vector3 {
    if (!obj) return new THREE.Vector3();
    return this.saved.get(obj)?.pos.clone() ?? obj.position.clone();
  }

  getBaseRot(obj: THREE.Object3D | null): THREE.Euler {
    if (!obj) return new THREE.Euler();
    return this.saved.get(obj)?.rot.clone() ?? obj.rotation.clone();
  }

  getHitPoint(heightOverride?: number): THREE.Vector3 {
    const h =
      heightOverride ??
      (this.type === 'b' ? 1.48 : this.type === 'n' ? 1.42 : this.type === 'r' ? 1.32 : this.type === 'k' ? 1.32 : 1.12);
    return new THREE.Vector3(this.root.position.x, this.root.position.y + h, this.root.position.z);
  }

  setTemporarySpear(active: boolean, mats: SpearMaterials | null): void {
    // Only Queen & King wield swords by default; pawns/knights/elephants/chariots already carry spears/lances
    if (this.type !== 'q' && this.type !== 'k') return;
    if (active && mats && this.rightArm) {
      if (this.tempSpear) return;
      if (this.weaponNode) this.weaponNode.visible = false;
      const spear = buildSpearMesh(mats, 2.02);
      const anchor = this.weaponNode?.position ?? new THREE.Vector3(-0.068, -0.435, 0.195);
      spear.position.copy(anchor);
      // Tilt tip forward-up just like the authored infantry/cavalry spear grip
      spear.rotation.set(-1.18, 0.08, 0);
      this.rightArm.add(spear);
      this.tempSpear = spear;
    } else {
      if (this.tempSpear) {
        this.tempSpear.removeFromParent();
        this.tempSpear = null;
      }
      if (this.weaponNode) this.weaponNode.visible = true;
    }
  }

  attachEmbedded(worldObj: THREE.Object3D, preferMount = false): void {
    const target =
      (preferMount && this.mountPivot) ? this.mountPivot : (this.bodyRoot ?? this.model);
    target.attach(worldObj);
    this.embedded.push(worldObj);
  }

  clearEmbedded(): void {
    for (const e of this.embedded) {
      e.removeFromParent();
    }
    this.embedded.length = 0;
  }

  resetPoseImmediate(): void {
    this.busy = false;
    this.setTemporarySpear(false, null);
    this.root.rotation.set(0, this.facingYaw, 0);
    this.root.scale.set(1, 1, 1);
    this.root.visible = this.alive;
    for (const [obj, tr] of this.saved.entries()) {
      obj.position.copy(tr.pos);
      obj.rotation.copy(tr.rot);
      obj.scale.copy(tr.scale);
    }
    if (this.weaponNode) this.weaponNode.visible = true;
    if (this.crownNode) this.crownNode.visible = true;
  }

  updateIdle(dt: number): void {
    if (!this.alive || this.busy) return;
    this.idlePhase += dt * (this.type === 'b' ? 1.15 : this.type === 'n' ? 1.65 : 1.45);
    const s = Math.sin(this.idlePhase);
    const s2 = Math.sin(this.idlePhase * 0.52 + 0.8);

    if (this.bodyRoot) {
      const base = this.saved.get(this.bodyRoot)!;
      this.bodyRoot.position.y = base.pos.y + s * (this.type === 'r' ? 0.008 : 0.015);
    }
    if (this.headPivot) {
      const base = this.saved.get(this.headPivot)!;
      this.headPivot.rotation.y = base.rot.y + s2 * 0.08;
    }
    if (this.mountHead) {
      const base = this.saved.get(this.mountHead)!;
      this.mountHead.rotation.x = base.rot.x + s * (this.type === 'b' ? 0.035 : 0.045);
    }
    if (this.trunkPivot) {
      const base = this.saved.get(this.trunkPivot)!;
      this.trunkPivot.rotation.x = base.rot.x + Math.sin(this.idlePhase * 0.9) * 0.14;
      this.trunkPivot.rotation.z = base.rot.z + Math.cos(this.idlePhase * 0.7) * 0.08;
    }
    if (this.bannerCloth) {
      const base = this.saved.get(this.bannerCloth)!;
      this.bannerCloth.rotation.z = base.rot.z + Math.sin(this.idlePhase * 1.4) * 0.05;
    }
    if (this.rightArm && this.type !== 'n') {
      const base = this.saved.get(this.rightArm)!;
      this.rightArm.rotation.x = base.rot.x + s * 0.025;
    }
  }
}
