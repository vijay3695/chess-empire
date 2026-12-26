import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { PieceColor, PieceType } from './types';
import type { PieceMaterials } from './materials';
import { buildSpearMesh, type SpearMaterials } from './fx';

const MODEL_FILES = [
  'elephant_asian_armored_02',
  'maur_hero_howdah',
  'horse_marwari',
  'maur_chariot_a',
  'm_tunic_long',
  'm_tunic_short',
  'm_armor_tunic_long',
  'f_dress',
  'head_indian_1',
  'head_indian_2',
  'dudette_head_a',
  'maur_inf_turban_a',
  'maur_helmet_metal_a',
  'maur_hero_turban_a',
  'maur_inf_big_turban_maiden',
  'spear_bamboo',
  'maur_long_sword',
  'maur_shield_straight',
  'maur_shield_curved',
  'maur_shield_tall_round',
  'maur_shield_small',
] as const;

const ANIM_FILES = [
  'elephant_idle',
  'elephant_walk',
  'elephant_run',
  'elephant_attack',
  'elephant_death',
  'horse_idle',
  'horse_walk',
  'horse_gallop',
  'horse_attack',
  'horse_death',
  'chariot_idle',
  'chariot_move',
  'chariot_death',
  'biped_idle_spear',
  'biped_walk_spear',
  'biped_attack_spear',
  'biped_idle_sword',
  'biped_walk_sword',
  'biped_attack_sword_01',
  'biped_attack_sword_02',
  'biped_death_a',
  'biped_death_b',
  'biped_promotion',
  'rider_idle',
  'rider_gallop',
  'rider_attack',
  'rider_death',
  'driver_idle',
  'driver_attack',
  'driver_death',
  'chariot_crew_idle',
  'chariot_crew_move',
] as const;

export type AnimRole =
  | 'idle'
  | 'walk'
  | 'run'
  | 'attack'
  | 'attack2'
  | 'death'
  | 'death2'
  | 'celebrate';

interface RigMixerEntry {
  mixer: THREE.AnimationMixer;
  clips: Partial<Record<AnimRole, THREE.AnimationClip>>;
  current: THREE.AnimationAction | null;
  currentRole: AnimRole | null;
}

type ProcAxis = 0 | 1 | 2; // character-local X (pitch/nod), Y (yaw/turn), Z (roll/tilt)
interface ProcWave {
  axis: ProcAxis;
  amp: number;
  speed: number;
  phase: number;
  pulse?: boolean;
}
interface ProcBone {
  bone: THREE.Object3D;
  base: THREE.Quaternion;
  dirty: boolean;
  waves: ProcWave[];
}

function findFirstByName(root: THREE.Object3D, names: string[]): THREE.Object3D | null {
  for (const want of names) {
    let found: THREE.Object3D | null = null;
    root.traverse((o) => {
      if (!found && o.name === want) found = o;
    });
    if (found) return found;
  }
  return null;
}

function applyMaterial(root: THREE.Object3D, mat: THREE.Material): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.SkinnedMesh) {
      obj.material = mat;
      obj.castShadow = true;
      obj.receiveShadow = true;
      // Avoid premature frustum culling on animated skinned meshes!
      if (obj instanceof THREE.SkinnedMesh) {
        obj.frustumCulled = false;
      }
    }
  });
}

/** Normalize a weapon mesh (fixes maur_long_sword.glb microscopic export scale!) to target length in parent units. */
function normalizePropLength(obj: THREE.Object3D, desiredLen: number): THREE.Group {
  const wrap = new THREE.Group();
  // Reset any absurd root child scale baked into exported props (e.g. 5e-5)
  obj.traverse((n) => {
    if (Math.abs(n.scale.x) < 0.005 || Math.abs(n.scale.y) < 0.005 || Math.abs(n.scale.z) < 0.005) {
      n.scale.set(1, 1, 1);
    }
  });
  wrap.add(obj);
  wrap.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrap);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const s = desiredLen / maxDim;
  obj.scale.multiplyScalar(s);
  return wrap;
}

function addRoyalCrown(headSocket: THREE.Object3D, mat: THREE.Material, isQueen: boolean): void {
  const crown = new THREE.Group();
  const radius = isQueen ? 0.25 : 0.30;
  const band = new THREE.Mesh(
    new THREE.TorusGeometry(radius, isQueen ? 0.032 : 0.042, 8, 20),
    mat
  );
  band.rotation.x = Math.PI * 0.5;
  crown.add(band);

  const spikes = isQueen ? 5 : 7;
  for (let i = 0; i < spikes; i++) {
    const ang = (i / spikes) * Math.PI * 2;
    const h = i === 0 ? (isQueen ? 0.24 : 0.32) : (isQueen ? 0.16 : 0.22);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.042, h, 5), mat);
    spire.position.set(Math.cos(ang) * radius, h * 0.48, Math.sin(ang) * radius);
    crown.add(spire);
  }
  // Seated around forehead/turban crown in 0 A.D. head socket space (+Y up)
  crown.position.set(0, isQueen ? 0.56 : 0.62, 0.01);
  crown.castShadow = true;
  headSocket.add(crown);
}

/**
 * Retarget-friendly clip clone: strips missing root/IK warnings by keeping only tracks whose node exists on target.
 * For horses, every stock tail track is dropped: the untouched Marwari tail flails up like a scorpion
 * during walk/gallop, so the rig owns the tail (natural hanging bind pose + thick brush + gentle sway).
 */
function filterClipForObject(
  clip: THREE.AnimationClip,
  targetRoot: THREE.Object3D,
  stripHorseTailTracks = false,
  lockRootScaleNames?: string[]
): THREE.AnimationClip {
  const names = new Set<string>();
  targetRoot.traverse((o) => {
    if (o.name) names.add(o.name);
  });
  const tracks: THREE.KeyframeTrack[] = [];
  for (const tr of clip.tracks) {
    if (stripHorseTailTracks && /^Horse_Tail(?:_base|_\d+)?\./.test(tr.name)) continue;
    const dot = tr.name.indexOf('.');
    const nodeName = dot > 0 ? tr.name.slice(0, dot) : tr.name;
    if (!names.has(nodeName)) continue;
    // 0 A.D. elephant clips bake 0.8913 scale on the skeleton root while idle leaves it at 1,
    // shrinking the whole elephant ~11% whenever it walks/attacks/dies (and during every crossfade).
    // Keep the bind-pose root scale (1) in every clip so the elephant never changes size.
    if (lockRootScaleNames && tr.name.endsWith('.scale') && lockRootScaleNames.includes(nodeName)) {
      const times = Array.from(tr.times);
      tracks.push(new THREE.VectorKeyframeTrack(tr.name, times, new Array(times.length * 3).fill(1)));
      continue;
    }
    tracks.push(tr);
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

export class PieceModelLibrary {
  private readonly models = new Map<string, THREE.Group>();
  private readonly rawClips = new Map<string, THREE.AnimationClip>();
  private readonly loader = new GLTFLoader();

  async loadAll(onProgress?: (pct: number, label: string) => void): Promise<void> {
    const total = MODEL_FILES.length + ANIM_FILES.length;
    let done = 0;

    // Load models in small parallel batches for snappy load without choking mobile
    const loadModel = async (name: string) => {
      const gltf = await this.loader.loadAsync(`./assets/zeroad/models/${name}.glb`);
      this.models.set(name, gltf.scene);
      done++;
      onProgress?.(Math.round((done / total) * 100), `Loading ancient armies (${done}/${total})…`);
    };

    const loadAnim = async (name: string) => {
      const gltf = await this.loader.loadAsync(`./assets/zeroad/anims/${name}.glb`);
      if (gltf.animations[0]) {
        this.rawClips.set(name, gltf.animations[0]);
      }
      done++;
      onProgress?.(Math.round((done / total) * 100), `Preparing battle animations (${done}/${total})…`);
    };

    const tasks = [
      ...MODEL_FILES.map((n) => () => loadModel(n)),
      ...ANIM_FILES.map((n) => () => loadAnim(n)),
    ];

    const concurrency = 6;
    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (idx < tasks.length) {
        const cur = idx++;
        await tasks[cur]();
      }
    });
    await Promise.all(workers);
    onProgress?.(100, 'Preparing battlefield…');
  }

  private cloneSkinned(name: string): THREE.Object3D {
    const src = this.models.get(name);
    if (!src) throw new Error(`Missing 0 A.D. model: ${name}`);
    // CRITICAL: MUST use SkeletonUtils.clone for SkinnedMeshes!
    return SkeletonUtils.clone(src);
  }

  private cloneStatic(name: string): THREE.Object3D {
    const src = this.models.get(name);
    if (!src) throw new Error(`Missing 0 A.D. prop: ${name}`);
    return src.clone(true);
  }

  private makeClips(
    target: THREE.Object3D,
    map: Partial<Record<AnimRole, string>>,
    stripHorseTailScale = false,
    lockRootScaleNames?: string[]
  ): Partial<Record<AnimRole, THREE.AnimationClip>> {
    const out: Partial<Record<AnimRole, THREE.AnimationClip>> = {};
    for (const [role, name] of Object.entries(map) as Array<[AnimRole, string]>) {
      const raw = this.rawClips.get(name);
      if (raw) {
        out[role] = filterClipForObject(raw, target, stripHorseTailScale, lockRootScaleNames);
      }
    }
    return out;
  }

  /**
   * Thick, tapered Marwari tail: cumulatively scales the stock tail bone chain cross-section
   * (X/Z only) so the tail reads as a full flowing brush instead of a thin whip.
   */
  private thickenHorseTail(horse: THREE.Object3D): void {
    const desired = new Map<string, number>([
      ['Horse_Tail_base', 1.5],
      ['Horse_Tail', 2.3],
      ['Horse_Tail_2', 3.0],
      ['Horse_Tail_3', 3.5],
      ['Horse_Tail_4', 3.8],
      ['Horse_Tail_5', 3.8],
      ['Horse_Tail_6', 3.6],
      ['Horse_Tail_7', 3.2],
      ['Horse_Tail_8', 2.7],
      ['Horse_Tail_9', 2.2],
      ['Horse_Tail_10', 1.6],
    ]);
    // Slightly shorter (0.97^depth) so the full brush hangs at hock height without dragging on the board.
    const lenScale = 0.97;
    horse.traverse((o) => {
      const target = desired.get(o.name);
      if (target === undefined) return;
      let parentTarget = 1;
      let p = o.parent;
      while (p) {
        const pt = desired.get(p.name);
        if (pt !== undefined) {
          parentTarget = pt;
          break;
        }
        p = p.parent;
      }
      const s = target / parentTarget;
      o.scale.set(s, lenScale, s);
    });
  }

  private attachBipedGear(
    biped: THREE.Object3D,
    color: PieceColor,
    mats: PieceMaterials,
    opts: {
      headModel: string;
      headTex: string;
      helmetModel?: string;
      helmetTex?: string;
      weapon?: 'spear' | 'sword' | null;
      shield?: 'straight' | 'curved' | 'tall_round' | 'small' | null;
      crown?: 'king' | 'queen' | null;
    }
  ): { weaponNode: THREE.Object3D | null; rightHandSocket: THREE.Object3D | null } {
    // Attach head, headgear, and crown directly to upright 'head' bone (NOT -90°-rotated 'prop-head'!)
    const headSocket = findFirstByName(biped, ['head']);
    if (headSocket) {
      const head = this.cloneStatic(opts.headModel);
      applyMaterial(head, mats.getZeroAdMat(opts.headTex, { roughness: 0.72, metalness: 0.02 }));
      headSocket.add(head);

      if (opts.helmetModel && opts.helmetTex) {
        const helm = this.cloneStatic(opts.helmetModel);
        const isMetal = opts.helmetTex.includes('metal');
        applyMaterial(
          helm,
          mats.getZeroAdMat(opts.helmetTex, {
            teamColor: color,
            roughness: isMetal ? 0.34 : 0.78,
            metalness: isMetal ? 0.62 : 0.04,
            colorTint: isMetal && color === 'b' ? 0x606066 : 0xffffff,
          })
        );
        headSocket.add(helm);
      }
      if (opts.crown) {
        addRoyalCrown(headSocket, mats.getGoldCrownMat(color), opts.crown === 'queen');
      }
    }

    let weaponNode: THREE.Object3D | null = null;
    const rightHandSocket = findFirstByName(biped, ['prop-weapon_R', 'weapon_R']);
    if (rightHandSocket && opts.weapon) {
      if (opts.weapon === 'spear') {
        const spear = this.cloneStatic('spear_bamboo');
        applyMaterial(
          spear,
          mats.getZeroAdMat('maur_props_1', {
            teamColor: color,
            roughness: 0.56,
            metalness: 0.35,
            doubleSide: true,
          })
        );
        spear.rotation.set(Math.PI * 0.5, 0, 0);
        rightHandSocket.add(spear);
        weaponNode = spear;
      } else {
        const rawSword = this.cloneStatic('maur_long_sword');
        const sword = normalizePropLength(rawSword, 2.55);
        applyMaterial(
          sword,
          mats.getZeroAdMat('prop_weap', {
            roughness: 0.28,
            metalness: 0.78,
            colorTint: color === 'b' ? 0xd2d4d8 : 0xffffff,
          })
        );
        sword.rotation.set(Math.PI * 0.5, 0, 0);
        rightHandSocket.add(sword);
        weaponNode = sword;
      }
    }

    const shieldSocket = findFirstByName(biped, ['prop-shield', 'shield', 'prop-shield_arm', 'shield_arm']);
    if (shieldSocket && opts.shield) {
      const modelName = `maur_shield_${opts.shield}`;
      const texName = `maur_shield_${opts.shield}_a`;
      const shield = this.cloneStatic(modelName);
      applyMaterial(
        shield,
        mats.getZeroAdMat(texName, {
          teamColor: color,
          roughness: 0.58,
          metalness: 0.24,
          doubleSide: true,
        })
      );
      // Scale shields slightly trim & rotate +90° X to stand vertically outward on forearm!
      shield.scale.setScalar(0.82);
      shield.rotation.set(Math.PI * 0.5, 0, 0);
      shieldSocket.add(shield);
    }

    return { weaponNode, rightHandSocket };
  }

  spawn(
    color: PieceColor,
    type: PieceType,
    square: string,
    mats: PieceMaterials,
    opts?: { draggerElephant?: boolean }
  ): PieceRig {
    const mixers: RigMixerEntry[] = [];
    const rootModel = new THREE.Group();
    let mountAnchor: THREE.Object3D | null = null;
    let bodyAnchor: THREE.Object3D | null = null;
    let weaponNode: THREE.Object3D | null = null;
    let rightHandSocket: THREE.Object3D | null = null;

    const addMixer = (
      obj: THREE.Object3D,
      map: Partial<Record<AnimRole, string>>,
      stripHorseTailScale = false,
      lockRootScaleNames?: string[]
    ) => {
      const mixer = new THREE.AnimationMixer(obj);
      const clips = this.makeClips(obj, map, stripHorseTailScale, lockRootScaleNames);
      mixers.push({ mixer, clips, current: null, currentRole: null });
    };

    if (type === 'p') {
      const body = this.cloneSkinned('m_tunic_long');
      applyMaterial(
        body,
        mats.getZeroAdMat('tunic_leather', {
          teamColor: color,
          roughness: 0.72,
          metalness: 0.08,
        })
      );
      body.scale.setScalar(0.37);
      const g = this.attachBipedGear(body, color, mats, {
        headModel: 'head_indian_1',
        headTex: 'indian_face_b',
        helmetModel: 'maur_inf_turban_a',
        helmetTex: 'maur_inf_turban_a',
        weapon: 'spear',
        shield: 'straight',
      });
      weaponNode = g.weaponNode;
      rightHandSocket = g.rightHandSocket;
      bodyAnchor = body;
      rootModel.add(body);
      addMixer(body, {
        // Stock biped_idle_spear/ sword clips are empty (only 3 identity root tracks).
        // The full-skeleton chariot_crew_idle is a real standing guard idle that matches the 103-bone rig.
        idle: 'chariot_crew_idle',
        walk: 'biped_walk_spear',
        run: 'biped_walk_spear',
        attack: 'biped_attack_spear',
        attack2: 'biped_attack_spear',
        death: 'biped_death_a',
        death2: 'biped_death_b',
        celebrate: 'biped_promotion',
      });
    } else if (type === 'k') {
      const body = this.cloneSkinned('m_armor_tunic_long');
      applyMaterial(
        body,
        mats.getZeroAdMat('scale_royal', {
          teamColor: color,
          roughness: 0.36,
          metalness: 0.52,
          colorTint: color === 'b' ? 0x98989e : 0xffffff,
        })
      );
      body.scale.setScalar(0.42);
      const g = this.attachBipedGear(body, color, mats, {
        headModel: 'head_indian_1',
        headTex: 'maur_face_a',
        helmetModel: 'maur_hero_turban_a',
        helmetTex: 'maur_hero_turban_a',
        weapon: 'sword',
        shield: 'tall_round',
        crown: 'king',
      });
      weaponNode = g.weaponNode;
      rightHandSocket = g.rightHandSocket;
      bodyAnchor = body;
      rootModel.add(body);
      addMixer(body, {
        idle: 'chariot_crew_idle',
        walk: 'biped_walk_sword',
        run: 'biped_walk_sword',
        attack: 'biped_attack_sword_01',
        attack2: 'biped_attack_sword_02',
        death: 'biped_death_a',
        death2: 'biped_death_b',
        celebrate: 'biped_promotion',
      });
    } else if (type === 'q') {
      const body = this.cloneSkinned('f_dress');
      applyMaterial(
        body,
        mats.getZeroAdMat('female_dress', {
          teamColor: color,
          roughness: 0.62,
          metalness: 0.14,
          doubleSide: true,
        })
      );
      body.scale.setScalar(0.38);
      const g = this.attachBipedGear(body, color, mats, {
        headModel: 'dudette_head_a',
        headTex: 'maur_fem_b',
        helmetModel: 'maur_inf_big_turban_maiden',
        helmetTex: 'maur_hero_turban_a',
        weapon: 'sword',
        shield: 'small',
        crown: 'queen',
      });
      weaponNode = g.weaponNode;
      rightHandSocket = g.rightHandSocket;
      bodyAnchor = body;
      rootModel.add(body);
      addMixer(body, {
        idle: 'chariot_crew_idle',
        walk: 'biped_walk_sword',
        run: 'biped_walk_sword',
        attack: 'biped_attack_sword_01',
        attack2: 'biped_attack_sword_02',
        death: 'biped_death_b',
        death2: 'biped_death_a',
        celebrate: 'biped_promotion',
      });
    } else if (type === 'n') {
      // Iconic curved-ear Indian Marwari horse (WHITE for Chola, BLACK for Pandiyan!)
      const horse = this.cloneSkinned('horse_marwari');
      const horseTex = color === 'w' ? 'horse_white' : 'horse_black';
      applyMaterial(
        horse,
        mats.getZeroAdMat(horseTex, {
          normalFile: 'horse_norm.png',
          roughness: color === 'w' ? 0.56 : 0.44,
          metalness: color === 'w' ? 0.04 : 0.08,
          // Keep Pandiyan black horse neutral obsidian charcoal (never crushed pure 0 or blue!)
          colorTint: color === 'b' ? 0xc2c2c6 : 0xf6f2ea,
        })
      );
      horse.scale.setScalar(0.38);
      this.thickenHorseTail(horse);
      mountAnchor = horse;
      rootModel.add(horse);
      addMixer(
        horse,
        {
          idle: 'horse_idle',
          walk: 'horse_walk',
          run: 'horse_gallop',
          attack: 'horse_attack',
          attack2: 'horse_attack',
          death: 'horse_death',
          death2: 'horse_death',
          celebrate: 'horse_attack',
        },
        true
      );

      // Armored Lancer mounted cleanly on horse back
      const rider = this.cloneSkinned('m_armor_tunic_long');
      applyMaterial(
        rider,
        mats.getZeroAdMat('scale_01', {
          teamColor: color,
          roughness: 0.42,
          metalness: 0.42,
          colorTint: color === 'b' ? 0x9c9ca0 : 0xffffff,
        })
      );
      const rg = this.attachBipedGear(rider, color, mats, {
        headModel: 'head_indian_2',
        headTex: 'indian_face_b',
        helmetModel: 'maur_helmet_metal_a',
        helmetTex: 'maur_helmet_metal_a',
        weapon: 'spear',
        shield: 'curved',
      });
      weaponNode = rg.weaponNode;
      rightHandSocket = rg.rightHandSocket;
      bodyAnchor = rider;
      const saddle = findFirstByName(horse, ['prop_rider', 'prop_saddle']);
      if (saddle) {
        // prop_rider socket has Z = world +Y (up), -Y = world +Z (forward).
        // Seat the pelvis on top of the horse's back (measured horse back y ~1.28 vs hip y 1.08 before).
        rider.position.set(0, 0.25, 0.25);
        rider.rotation.set(Math.PI * 0.5, 0, 0);
        rider.scale.setScalar(1.0);
        saddle.add(rider);
      } else {
        rider.position.set(0, 1.0, 0.08);
        rider.scale.setScalar(0.38);
        horse.add(rider);
      }
      addMixer(rider, {
        idle: 'rider_idle',
        walk: 'rider_gallop',
        run: 'rider_gallop',
        attack: 'rider_attack',
        attack2: 'rider_attack',
        death: 'rider_death',
        death2: 'rider_death',
        // NEVER biped_promotion (full standing clip): rider must stay in the saddle while celebrating.
        celebrate: 'rider_attack',
      });
    } else if (type === 'r') {
      // REAL 0 A.D. Mauryan twin-horse war chariot pulled by color-matched Marwari horses!
      const chariot = this.cloneSkinned('maur_chariot_a');
      applyMaterial(
        chariot,
        mats.getZeroAdMat('maur_chariot_a', {
          teamColor: color,
          roughness: 0.60,
          metalness: 0.24,
        })
      );
      chariot.scale.setScalar(0.28);
      chariot.position.set(0, 0, 0.16);
      mountAnchor = chariot;
      rootModel.add(chariot);
      addMixer(chariot, {
        idle: 'chariot_idle',
        walk: 'chariot_move',
        run: 'chariot_move',
        attack: 'chariot_move',
        attack2: 'chariot_move',
        death: 'chariot_death',
        death2: 'chariot_death',
        celebrate: 'chariot_idle',
      });

      const horseTex = color === 'w' ? 'horse_white' : 'horse_black';
      for (const hSocketName of ['prop_horse2', 'prop_horse3']) {
        const hs = findFirstByName(chariot, [hSocketName]);
        if (!hs) continue;
        const h = this.cloneSkinned('horse_marwari');
        applyMaterial(
          h,
          mats.getZeroAdMat(horseTex, {
            normalFile: 'horse_norm.png',
            roughness: color === 'w' ? 0.56 : 0.44,
            metalness: color === 'w' ? 0.04 : 0.08,
            colorTint: color === 'b' ? 0xc2c2c6 : 0xf6f2ea,
          })
        );
        // Chariot sockets are rotated -90° around X in glTF export -> +90° X stands upright facing +Z!
        h.rotation.set(Math.PI * 0.5, 0, 0);
        h.scale.setScalar(0.92);
        this.thickenHorseTail(h);
        hs.add(h);
        addMixer(
          h,
          {
            idle: 'horse_idle',
            walk: 'horse_walk',
            run: 'horse_gallop',
            attack: 'horse_attack',
            attack2: 'horse_attack',
            death: 'horse_death',
            death2: 'horse_death',
            celebrate: 'horse_attack',
          },
          true
        );
      }

      // Charioteer driver (use m_tunic_long so bone names match 103/103 anims + upright head!)
      const drvSocket = findFirstByName(chariot, ['prop_driver2', 'prop_driver1']);
      if (drvSocket) {
        const drv = this.cloneSkinned('m_tunic_long');
        applyMaterial(
          drv,
          mats.getZeroAdMat('tunic_01', { teamColor: color, roughness: 0.72, metalness: 0.05 })
        );
        this.attachBipedGear(drv, color, mats, {
          headModel: 'head_indian_1',
          headTex: 'indian_face_b',
          helmetModel: 'maur_inf_turban_a',
          helmetTex: 'maur_inf_turban_a',
          weapon: null,
          shield: null,
        });
        drv.rotation.set(Math.PI * 0.5, 0, 0);
        drvSocket.add(drv);
        addMixer(drv, {
          idle: 'chariot_crew_idle',
          walk: 'chariot_crew_move',
          run: 'chariot_crew_move',
          death: 'biped_death_a',
          // driver_attack dives out of the box socket; celebrate stays planted and bounces on the model layer.
          celebrate: 'chariot_crew_idle',
        });
      }

      // Armored Chariot Warrior with spear & curved shield
      const ridSocket = findFirstByName(chariot, ['prop_rider2', 'prop_rider1']);
      if (ridSocket) {
        const war = this.cloneSkinned('m_armor_tunic_long');
        applyMaterial(
          war,
          mats.getZeroAdMat('scale_01', {
            teamColor: color,
            roughness: 0.42,
            metalness: 0.44,
            colorTint: color === 'b' ? 0x9c9ca0 : 0xffffff,
          })
        );
        const wg = this.attachBipedGear(war, color, mats, {
          headModel: 'head_indian_2',
          headTex: 'indian_face_b',
          helmetModel: 'maur_helmet_metal_a',
          helmetTex: 'maur_helmet_metal_a',
          weapon: 'spear',
          shield: 'curved',
        });
        weaponNode = wg.weaponNode;
        rightHandSocket = wg.rightHandSocket;
        bodyAnchor = war;
        war.rotation.set(Math.PI * 0.5, 0, 0);
        ridSocket.add(war);
        addMixer(war, {
          idle: 'chariot_crew_idle',
          walk: 'chariot_crew_move',
          run: 'chariot_crew_move',
          // Keep the warrior planted on the chariot floor (no ground-prone clips, no standing-up promotion).
          attack: 'chariot_crew_move',
          attack2: 'chariot_crew_move',
          death: 'biped_death_b',
          celebrate: 'chariot_crew_idle',
        });
      }
    } else {
      // BISHOP = TOWERING ARMORED MAURYAN WAR ELEPHANT + HOWDAH + MAHOUT DRIVER
      // (or, for the off-board corpse dragger, a bare-backed dusty-grey working elephant)
      const isDragger = opts?.draggerElephant === true;
      const ele = this.cloneSkinned('elephant_asian_armored_02');
      if (isDragger) {
        applyMaterial(ele, mats.getDraggerElephantMat());
        ele.scale.setScalar(0.295);
        ele.position.set(0, 0, -0.34);
        mountAnchor = ele;
        bodyAnchor = ele;
      } else {
        applyMaterial(
          ele,
          mats.getZeroAdMat('elephant_hero', {
            teamColor: color,
            normalFile: 'elephant_hero_norm.png',
            roughness: 0.72,
            metalness: 0.14,
            doubleSide: true,
          })
        );
        // Towering war elephant centered so tusks/trunk clear the front pawn cleanly while dwarfing humans & horses!
        ele.scale.setScalar(0.33);
        ele.position.set(0, 0, -0.34);
        mountAnchor = ele;
      }
      rootModel.add(ele);
      addMixer(
        ele,
        {
          idle: 'elephant_idle',
          walk: 'elephant_walk',
          run: 'elephant_run',
          attack: 'elephant_attack',
          attack2: 'elephant_attack',
          death: 'elephant_death',
          death2: 'elephant_death',
          celebrate: 'elephant_attack',
        },
        false,
        ['Elephantidae', 'Elephantidae_Asian_Quadraped']
      );

      if (!isDragger) {
        // Ornate armored Howdah turret on prop-turret (+90° X maps Y-up -> socket Z-up = world +Y!)
        const turretSocket = findFirstByName(ele, ['prop-turret']);
        if (turretSocket) {
          const howdah = this.cloneStatic('maur_hero_howdah');
          applyMaterial(
            howdah,
            mats.getZeroAdMat('maur_howdah', {
              teamColor: color,
              normalFile: 'maur_howdah_norm.png',
              roughness: 0.56,
              metalness: 0.24,
              doubleSide: true,
            })
          );
          howdah.rotation.set(Math.PI * 0.5, 0, 0);
          howdah.position.set(0, -0.35, -0.78);
          turretSocket.add(howdah);

          // Howdah royal guard: the pavilion's `prop-maurya` socket carries the armored soldier
          // alongside the mahout on the neck. Stand him upright on the howdah floor.
          const guardSocket = findFirstByName(howdah, ['prop-maurya']);
          if (guardSocket) {
            const guard = this.cloneSkinned('m_armor_tunic_long');
            applyMaterial(
              guard,
              mats.getZeroAdMat('scale_01', {
                teamColor: color,
                roughness: 0.42,
                metalness: 0.44,
                colorTint: color === 'b' ? 0x9c9ca0 : 0xffffff,
              })
            );
            this.attachBipedGear(guard, color, mats, {
              headModel: 'head_indian_2',
              headTex: 'indian_face_b',
              helmetModel: 'maur_helmet_metal_a',
              helmetTex: 'maur_helmet_metal_a',
              weapon: 'sword',
              shield: 'curved',
            });
            guardSocket.add(guard);
            rootModel.updateMatrixWorld(true);
            const sockQ = new THREE.Quaternion();
            guardSocket.getWorldQuaternion(sockQ);
            // Face forward/upright in rootModel space (the socket is tilted with the elephant back).
            guard.quaternion.copy(sockQ).invert();
            guard.scale.setScalar(1.0);
            rootModel.updateMatrixWorld(true);

            // Rest the guard's soles on the howdah floor at the prop-maurya socket.
            const floor = new THREE.Vector3();
            guardSocket.getWorldPosition(floor);
            const skinned: THREE.SkinnedMesh[] = [];
            guard.traverse((o) => {
              if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh);
            });
            const guardMesh = skinned[0] ?? null;
            let soleWorldY = floor.y;
            if (guardMesh) {
              const posAttr = guardMesh.geometry.attributes.position as THREE.BufferAttribute;
              const v = new THREE.Vector3();
              let minY = Infinity;
              for (let i = 0; i < posAttr.count; i++) {
                v.fromBufferAttribute(posAttr, i);
                guardMesh.applyBoneTransform(i, v);
                guardMesh.localToWorld(v);
                if (v.y < minY) minY = v.y;
              }
              if (Number.isFinite(minY)) soleWorldY = minY;
            }
            const guardRoot = new THREE.Vector3();
            guard.getWorldPosition(guardRoot);
            guardRoot.y += floor.y + 0.015 - soleWorldY;
            guard.position.copy(guardSocket.worldToLocal(guardRoot));
            rootModel.updateMatrixWorld(true);

            addMixer(guard, {
              idle: 'chariot_crew_idle',
              walk: 'chariot_crew_idle',
              run: 'chariot_crew_idle',
              attack: 'biped_attack_sword_01',
              attack2: 'biped_attack_sword_02',
              death: 'biped_death_a',
              death2: 'biped_death_b',
              // Stay planted in the howdah while celebrating.
              celebrate: 'chariot_crew_idle',
            });
          }
        }

        // Mahout driver perched atop neck/shoulder (use m_tunic_long so bone names match 103/103 anims + upright head!)
        const riderSocket = findFirstByName(ele, ['prop-rider']);
        if (riderSocket) {
          const drv = this.cloneSkinned('m_tunic_long');
          applyMaterial(
            drv,
            mats.getZeroAdMat('tunic_01', { teamColor: color, roughness: 0.72, metalness: 0.05 })
          );
          const dg = this.attachBipedGear(drv, color, mats, {
            headModel: 'head_indian_1',
            headTex: 'indian_face_b',
            helmetModel: 'maur_inf_turban_a',
            helmetTex: 'maur_inf_turban_a',
            weapon: 'spear',
            shield: null,
          });
          weaponNode = dg.weaponNode;
          rightHandSocket = dg.rightHandSocket;
          bodyAnchor = drv;
          drv.rotation.set(Math.PI * 0.5, 0, 0);
          // Socket +Z = world +Y (up), +Y = world -Z (back toward howdah): seat mahout cleanly behind ears!
          drv.position.set(0, 0.35, -0.95);
          riderSocket.add(drv);
          addMixer(drv, {
            idle: 'driver_idle',
            walk: 'driver_idle',
            run: 'driver_idle',
            attack: 'driver_attack',
            attack2: 'driver_attack',
            death: 'driver_death',
            death2: 'driver_death',
            // Mahout stays perched on the elephant's neck (driver_attack/rearing clips would slide him out of the howdah).
            celebrate: 'driver_idle',
          });
        }
      } else {
        // Strip any war sockets so the dragger silhouette is unmistakably a bare working elephant.
        for (const socketName of ['prop-turret', 'prop-rider']) {
          const socketObj = findFirstByName(ele, [socketName]);
          if (socketObj) {
            while (socketObj.children.length) socketObj.remove(socketObj.children[0]);
          }
        }
      }
    }

    return new PieceRig(color, type, square, rootModel, mixers, bodyAnchor, mountAnchor, weaponNode, rightHandSocket);
  }
}

export class PieceRig {
  readonly color: PieceColor;
  readonly type: PieceType;
  square: string;
  readonly root = new THREE.Group();
  readonly model: THREE.Group;
  readonly facingYaw: number;

  busy = false;
  alive = true;
  private readonly mixers: RigMixerEntry[];
  private readonly bodyAnchor: THREE.Object3D | null;
  private readonly mountAnchor: THREE.Object3D | null;
  private readonly weaponNode: THREE.Object3D | null;
  private readonly rightHandSocket: THREE.Object3D | null;
  private tempSpear: THREE.Group | null = null;
  private readonly embedded: THREE.Object3D[] = [];
  private readonly tailBones: Array<{ bone: THREE.Object3D; base: THREE.Quaternion; depth: number }> = [];
  private tailTime = 0;
  private readonly tailDeltaQ = new THREE.Quaternion();
  private readonly tailEuler = new THREE.Euler();
  private animPhase: number;
  private deathFrozen = false;
  private reactionSeq = 0;

  // Procedural "living idle" layer: additive bone rotations applied on top of resting clips
  // so every unit (including empty-clip pawns/kings/queens/elephants and chariot crews) breathes,
  // shifts weight, looks around, flicks ears, sways trunks and tails.
  private readonly procBones: ProcBone[] = [];
  private procTime = Math.random() * 20;
  private readonly procRootQ = new THREE.Quaternion();
  private readonly procParentQ = new THREE.Quaternion();
  private readonly procR = new THREE.Quaternion();
  private readonly procRInv = new THREE.Quaternion();
  private readonly procDeltaChar = new THREE.Quaternion();
  private readonly procDeltaParent = new THREE.Quaternion();
  private readonly procEuler = new THREE.Euler();

  /** Cancel any ephemeral model-layer reaction (movement/combat always takes ownership). */
  cancelReaction(): void {
    this.reactionSeq++;
    this.model.position.set(0, 0, 0);
    this.model.rotation.set(0, 0, 0);
  }

  getReactionSeq(): number {
    return this.reactionSeq;
  }

  constructor(
    color: PieceColor,
    type: PieceType,
    square: string,
    model: THREE.Group,
    mixers: RigMixerEntry[],
    bodyAnchor: THREE.Object3D | null,
    mountAnchor: THREE.Object3D | null,
    weaponNode: THREE.Object3D | null,
    rightHandSocket: THREE.Object3D | null
  ) {
    this.color = color;
    this.type = type;
    this.square = square;
    this.model = model;
    this.mixers = mixers;
    this.bodyAnchor = bodyAnchor;
    this.mountAnchor = mountAnchor;
    this.weaponNode = weaponNode;
    this.rightHandSocket = rightHandSocket;
    // White faces -Z (PI), Black faces +Z (0); 0 A.D. glTF exports face +Z!
    this.facingYaw = color === 'w' ? Math.PI : 0;
    this.animPhase = Math.random() * 2.5;

    this.root.add(model);
    this.root.rotation.y = this.facingYaw;

    // Capture relaxed bind-pose tail bones once; stock tail clips are stripped on horses.
    model.traverse((o) => {
      if (!/^Horse_Tail/.test(o.name)) return;
      const m = /^Horse_Tail_(\d+)$/.exec(o.name);
      const depth = o.name === 'Horse_Tail_base' ? 0 : m ? Number(m[1]) : 1;
      this.tailBones.push({ bone: o, base: o.quaternion.clone(), depth });
    });

    this.collectIdleProcedural(model);

    // Start desynchronized breathing idle immediately
    this.playAnim('idle', { loop: true, fade: 0 });
    this.mixers.forEach((m) => m.mixer.update(this.animPhase));
  }

  /** Register additive idle bone waves for whichever skeletons this rig carries. */
  private collectIdleProcedural(model: THREE.Group): void {
    const byName = new Map<string, THREE.Object3D[]>();
    model.traverse((o) => {
      if (!o.name) return;
      const arr = byName.get(o.name);
      if (arr) arr.push(o);
      else byName.set(o.name, [o]);
    });
    const seed = this.animPhase * 1.7;
    const add = (name: string, waves: ProcWave[], phaseStep = 2.3) => {
      const list = byName.get(name);
      if (!list) return;
      list.forEach((bone, i) => {
        this.procBones.push({
          bone,
          base: bone.quaternion.clone(),
          dirty: false,
          waves: waves.map((w) => ({ ...w, phase: w.phase + seed + i * phaseStep })),
        });
      });
    };
    const wv = (axis: ProcAxis, amp: number, speed: number, phase = 0): ProcWave => ({
      axis,
      amp,
      speed,
      phase,
    });
    const pulse = (axis: ProcAxis, amp: number, speed: number, phase = 0): ProcWave => ({
      axis,
      amp,
      speed,
      phase,
      pulse: true,
    });

    // ── Biped skeletons (foot pieces, riders, chariot crews, mahouts) ──
    add('spine', [wv(2, 0.024, 0.62, 0.0), wv(0, 0.012, 1.65, 1.1)]);
    add('spine1', [wv(0, 0.014, 1.5, 0.4), wv(2, 0.012, 0.55, 2.0)]);
    add('chest', [wv(0, 0.018, 1.72, 1.4), wv(2, 0.01, 0.5, 0.7)]);
    add('neck', [wv(1, 0.05, 0.45, 0.3), wv(0, 0.016, 1.1, 0.8)]);
    add('head', [
      wv(1, 0.09, 0.43, 1.7),
      wv(1, 0.035, 1.13, 0.2),
      wv(0, 0.028, 0.9, 0.5),
      wv(2, 0.02, 0.37, 1.2),
    ]);
    add('arm_L', [wv(0, 0.026, 0.75, 0.3), wv(2, 0.014, 0.5, 1.0)]);
    add('arm_R', [wv(0, 0.028, 0.72, 1.9), wv(2, 0.014, 0.52, 2.4)]);
    add('forearm_L', [wv(0, 0.02, 0.8, 1.1)]);
    add('forearm_R', [wv(0, 0.022, 0.78, 2.7)]);
    add('shoulder_L', [wv(2, 0.01, 1.6, 0.2)]);
    add('shoulder_R', [wv(2, 0.01, 1.6, 1.4)]);

    // ── Horse skeletons (knight mount & twin chariot horses) ──
    add('Horse_Spine', [wv(2, 0.022, 0.52, 0.0), wv(1, 0.014, 0.4, 1.1)]);
    add('Horse_Neck', [wv(0, 0.042, 0.68, 0.3), wv(0, 0.018, 1.85, 1.2), wv(1, 0.036, 0.45, 0.6)]);
    add('Horse_Neck_1', [wv(0, 0.03, 0.7, 0.9), wv(1, 0.025, 0.46, 1.5)]);
    add('Horse_Neck_2', [wv(0, 0.026, 0.72, 1.5)]);
    add('Horse_Head', [
      wv(0, 0.05, 0.74, 0.2),
      pulse(0, 0.06, 0.55, 2.2),
      wv(1, 0.065, 0.42, 1.0),
      wv(1, 0.03, 1.25, 0.4),
      wv(2, 0.03, 0.5, 2.6),
    ]);
    add('Horse_ear_L', [pulse(0, 0.24, 1.7, 0.5), wv(2, 0.07, 0.8, 0.3)]);
    add('Horse_ear_R', [pulse(0, 0.24, 1.6, 2.4), wv(2, 0.07, 0.9, 1.6)]);
    add('Horse_ear_2_L', [pulse(0, 0.14, 1.7, 0.5)]);
    add('Horse_ear_2_R', [pulse(0, 0.14, 1.6, 2.4)]);

    // ── Elephant skeleton (war elephant & dragger): trunk, ears, tail, head, breathing ──
    add('Elephantidae_Vertebrae_Dorsal', [wv(0, 0.008, 1.05, 0.2), wv(2, 0.006, 0.48, 1.3)]);
    add('Elephantidae_Belly', [wv(0, 0.006, 1.2, 0.9)]);
    add('Elephantidae_Vertebrae_Cervical', [wv(0, 0.018, 0.55, 0.4), wv(1, 0.022, 0.34, 1.1)]);
    add('Elephantidae_Head', [
      wv(0, 0.03, 0.5, 0.3),
      wv(0, 0.012, 1.2, 0.9),
      wv(1, 0.038, 0.32, 1.8),
      wv(2, 0.02, 0.4, 0.6),
    ]);
    const trunkSide = [0.022, 0.026, 0.03, 0.034, 0.038, 0.044, 0.05, 0.056, 0.062, 0.068, 0.075];
    const trunkCurl = [0.012, 0.014, 0.016, 0.018, 0.02, 0.022, 0.024, 0.026, 0.028, 0.03, 0.03];
    for (let i = 1; i <= 11; i++) {
      add(`Elephantidae_Trunk_${i}`, [
        wv(2, trunkSide[i - 1], 0.88, -i * 0.44),
        wv(0, trunkCurl[i - 1], 0.63, -i * 0.36 + 0.7),
      ]);
    }
    // Ears fan in opposite directions (R outward positive Z roll, L mirrored).
    const earWaves = (side: number, scale: number): ProcWave[] => [
      pulse(2, 0.17 * side * scale, 2.05, 0.3),
      wv(0, 0.045 * side * scale, 0.75, 1.1),
      wv(2, 0.035 * side * scale, 0.42, 0.2),
    ];
    add('Elephantidae_Ear_1_R', earWaves(1, 1.0));
    add('Elephantidae_Ear_2_R', earWaves(1, 0.7).map((w) => ({ ...w, phase: w.phase - 0.25 })));
    add('Elephantidae_Ear_3_R', earWaves(1, 0.45).map((w) => ({ ...w, phase: w.phase - 0.5 })));
    add('Elephantidae_Ear_1_L', earWaves(-1, 1.0).map((w) => ({ ...w, phase: w.phase + 1.35 })));
    add('Elephantidae_Ear_2_L', earWaves(-1, 0.7).map((w) => ({ ...w, phase: w.phase + 1.1 })));
    add('Elephantidae_Ear_3_L', earWaves(-1, 0.45).map((w) => ({ ...w, phase: w.phase + 0.85 })));
    for (let i = 1; i <= 7; i++) {
      add(`Elephantidae_Tail_${i}`, [
        wv(1, 0.05, 0.82, -i * 0.5),
        wv(0, 0.016, 0.64, -i * 0.38 + 0.4),
      ]);
    }
  }

  private restoreProcedural(): void {
    for (let i = 0; i < this.procBones.length; i++) {
      const p = this.procBones[i];
      if (p.dirty) {
        p.bone.quaternion.copy(p.base);
        p.dirty = false;
      }
    }
  }

  private applyProcedural(t: number): void {
    if (this.procBones.length === 0) return;
    this.root.getWorldQuaternion(this.procRootQ);
    for (let i = 0; i < this.procBones.length; i++) {
      const p = this.procBones[i];
      // Skip bones that belong to a frozen/busy hierarchy? handled by caller.
      let ax = 0;
      let ay = 0;
      let az = 0;
      for (let j = 0; j < p.waves.length; j++) {
        const w = p.waves[j];
        const s = Math.sin(t * w.speed + w.phase);
        const v = w.pulse ? Math.pow(Math.max(0, s), 10) : s;
        const a = w.amp * v;
        if (w.axis === 0) ax += a;
        else if (w.axis === 1) ay += a;
        else az += a;
      }
      if (Math.abs(ax) + Math.abs(ay) + Math.abs(az) < 1e-6) continue;
      const parent = p.bone.parent;
      if (!parent) continue;
      parent.getWorldQuaternion(this.procParentQ);
      // Express character-local axis rotation in the bone parent's coordinate frame.
      this.procR.copy(this.procParentQ).invert().multiply(this.procRootQ);
      this.procRInv.copy(this.procR).invert();
      this.procEuler.set(ax, ay, az, 'YXZ');
      this.procDeltaChar.setFromEuler(this.procEuler);
      this.procDeltaParent.copy(this.procR).multiply(this.procDeltaChar).multiply(this.procRInv);
      p.base.copy(p.bone.quaternion);
      p.bone.quaternion.premultiply(this.procDeltaParent);
      p.dirty = true;
    }
  }

  private allMixersIdle(): boolean {
    if (this.mixers.length === 0) return false;
    for (let i = 0; i < this.mixers.length; i++) {
      if (this.mixers[i].currentRole !== 'idle') return false;
    }
    return true;
  }

  getHitPoint(heightOverride?: number): THREE.Vector3 {
    const h =
      heightOverride ??
      (this.type === 'b'
        ? 1.98
        : this.type === 'n'
        ? 1.48
        : this.type === 'r'
        ? 1.24
        : this.type === 'k'
        ? 1.05
        : this.type === 'q'
        ? 0.94
        : 0.88);
    return new THREE.Vector3(this.root.position.x, this.root.position.y + h, this.root.position.z);
  }

  /** Match clip playback speed smoothly to instantaneous world velocity so feet never ice-skate! */
  setAnimTimeScale(scale: number): void {
    const clamped = Math.max(0.25, Math.min(2.4, scale));
    for (const m of this.mixers) {
      if (m.current) {
        m.current.setEffectiveTimeScale(clamped);
      }
    }
  }

  playAnim(
    role: AnimRole,
    opts?: { loop?: boolean; speed?: number; fade?: number; clamp?: boolean }
  ): number {
    const loop = opts?.loop ?? (role === 'idle' || role === 'walk' || role === 'run');
    const speed = opts?.speed ?? 1.0;
    const fade = opts?.fade ?? 0.16;
    const clamp = opts?.clamp ?? !loop;
    let longestDur = 0;

    for (const m of this.mixers) {
      const clip = m.clips[role] ?? (role === 'attack2' ? m.clips.attack : role === 'death2' ? m.clips.death : m.clips.idle);
      if (!clip) continue;
      if (m.currentRole === role && loop && m.current?.isRunning()) {
        m.current.setEffectiveTimeScale(speed);
        longestDur = Math.max(longestDur, clip.duration / Math.max(0.1, speed));
        continue;
      }

      const next = m.mixer.clipAction(clip);
      next.reset();
      next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
      next.clampWhenFinished = clamp;
      next.setEffectiveTimeScale(speed);
      next.setEffectiveWeight(1);
      if (m.current && m.current !== next && fade > 0) {
        m.current.crossFadeTo(next, fade, false);
        next.play();
      } else {
        m.mixer.stopAllAction();
        next.play();
      }
      m.current = next;
      m.currentRole = role;
      longestDur = Math.max(longestDur, clip.duration / Math.max(0.1, speed));
    }
    return longestDur;
  }

  setTemporarySpear(active: boolean, mats: SpearMaterials | null): void {
    // Only Queen & King wield swords by default; pawns/knights/elephants/chariots already hold spears!
    if (this.type !== 'q' && this.type !== 'k') return;
    if (active && mats && this.rightHandSocket) {
      if (this.tempSpear) return;
      if (this.weaponNode) this.weaponNode.visible = false;
      const spear = buildSpearMesh(mats, 3.8);
      spear.rotation.set(Math.PI * 0.5, 0, 0);
      this.rightHandSocket.add(spear);
      this.tempSpear = spear;
    } else {
      if (this.tempSpear) {
        this.tempSpear.removeFromParent();
        this.tempSpear = null;
      }
      if (this.weaponNode) this.weaponNode.visible = true;
    }
  }

  /**
   * Embed a spent arrow/spear INTO the victim's animated skeleton (never a static mesh root):
   * pick the torso/mount bone nearest the impact point so the projectile collapses, rolls and
   * gets dragged away with the corpse instead of hovering upright where the victim stood.
   */
  attachEmbedded(worldObj: THREE.Object3D, preferMount = false): void {
    this.root.updateWorldMatrix(true, true);
    worldObj.updateWorldMatrix(true, false);
    const hitPos = new THREE.Vector3();
    worldObj.getWorldPosition(hitPos);

    let candidates: string[];
    if (this.type === 'b') {
      candidates = [
        'Elephantidae_Vertebrae_Dorsal',
        'Elephantidae_Vertebrae_Lumbar',
        'Elephantidae_Vertebrae_Cervical',
        'Elephantidae_Pelvis',
        'Elephantidae_Belly',
        'Elephantidae_Head',
      ];
    } else if (this.type === 'n') {
      candidates = [
        'chest',
        'spine1',
        'spine',
        'Horse_Spine',
        'Horse_Spine_1',
        'Horse_Spine_2',
        'Horse_Neck',
      ];
    } else {
      candidates = ['chest', 'spine1', 'spine', 'neck', 'hip'];
    }

    let target: THREE.Object3D | null = null;
    let bestDist = Infinity;
    const bonePos = new THREE.Vector3();
    for (const name of candidates) {
      const bone = findFirstByName(this.root, [name]);
      if (!bone) continue;
      bone.getWorldPosition(bonePos);
      const d = bonePos.distanceToSquared(hitPos);
      if (d < bestDist) {
        bestDist = d;
        target = bone;
      }
    }
    if (!target) {
      target =
        preferMount && this.mountAnchor ? this.mountAnchor : (this.bodyAnchor ?? this.model);
      target.attach(worldObj);
      this.embedded.push(worldObj);
      return;
    }
    // Bind to the bone, but clamp the anchor close to the bone origin. A raw surface impact
    // point can be a long lever arm away from the bone; when the skeleton collapses and
    // rotates, that lever would swing the spent projectile out into thin air.
    target.getWorldPosition(bonePos);
    const lever = hitPos.clone().sub(bonePos);
    const maxLever = this.type === 'b' ? 0.55 : 0.32;
    if (lever.length() > maxLever) lever.setLength(maxLever);
    target.attach(worldObj);
    this.root.updateMatrixWorld(true);
    const localAnchor = target.worldToLocal(bonePos.add(lever));
    worldObj.position.copy(localAnchor);
    worldObj.updateMatrixWorld(true);
    this.embedded.push(worldObj);
  }

  clearEmbedded(): void {
    for (const e of this.embedded) {
      e.removeFromParent();
    }
    this.embedded.length = 0;
  }

  markDeadFrozen(): void {
    this.restoreProcedural();
    this.deathFrozen = true;
    this.busy = true;
  }

  resetPoseImmediate(): void {
    // Dead rigs stay frozen as corpses — never reset their bones, scale, or visibility!
    if (!this.alive) return;
    this.busy = false;
    this.deathFrozen = false;
    this.cancelReaction();
    this.setTemporarySpear(false, null);
    this.root.rotation.set(0, this.facingYaw, 0);
    this.root.scale.set(1, 1, 1);
    this.root.visible = true;
    if (this.weaponNode) this.weaponNode.visible = true;
    this.playAnim('idle', { loop: true, fade: 0.2 });
  }

  /** Soft hanging sway added on top of the bind-pose brush tail so horses never look frozen. */
  private updateTailSway(dt: number): void {
    if (this.tailBones.length === 0) return;
    this.tailTime += dt;
    const tempo = this.busy ? 2.3 : 1.25;
    const swing = (Math.sin(this.tailTime * tempo) * 0.03 + Math.sin(this.tailTime * tempo * 0.47 + 0.7) * 0.017);
    const drift = Math.sin(this.tailTime * tempo * 0.63 + 1.4) * 0.02;
    for (let i = 0; i < this.tailBones.length; i++) {
      const tb = this.tailBones[i];
      const w = tb.depth === 0 ? 0.25 : 0.55 + Math.min(1, tb.depth / 6) * 0.45;
      const phase = tb.depth * 0.42;
      const sx = Math.sin(this.tailTime * tempo - phase) * 0.03 + drift;
      this.tailEuler.set(swing * w * 0.55 + sx * w, 0, swing * w);
      this.tailDeltaQ.setFromEuler(this.tailEuler);
      tb.bone.quaternion.copy(tb.base).multiply(this.tailDeltaQ);
    }
  }

  private idleAccum = Math.random() * 0.045;

  updateIdle(dt: number, priority = false): void {
    if (!this.alive && this.deathFrozen) return;
    const settled = this.alive && this.allMixersIdle();
    // Active combatants, celebrations, draggers & moving units update at full 60Hz;
    // quiet resting units throttle to ~22Hz to cut CPU lag ~60%!
    // (Throttled frames keep the previously applied procedural pose untouched.)
    if (!this.busy && !priority && settled) {
      this.idleAccum += dt;
      if (this.idleAccum < 0.045) return;
      const step = this.idleAccum;
      this.idleAccum = 0;
      this.restoreProcedural();
      for (let i = 0; i < this.mixers.length; i++) {
        this.mixers[i].mixer.update(step);
      }
      this.updateTailSway(step);
      this.procTime += step;
      if (this.isRestingIdle()) this.applyProcedural(this.procTime);
      return;
    }
    this.idleAccum = 0;
    this.restoreProcedural();
    for (let i = 0; i < this.mixers.length; i++) {
      this.mixers[i].mixer.update(dt);
    }
    this.updateTailSway(dt);
    this.procTime += dt;
    if (this.isRestingIdle()) this.applyProcedural(this.procTime);
  }

  private isRestingIdle(): boolean {
    return this.alive && !this.busy && this.allMixersIdle();
  }
}
