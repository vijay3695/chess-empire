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

/** Retarget-friendly clip clone: strips missing root/IK warnings safely by keeping only tracks whose node exists on target. */
function filterClipForObject(clip: THREE.AnimationClip, targetRoot: THREE.Object3D): THREE.AnimationClip {
  const names = new Set<string>();
  targetRoot.traverse((o) => {
    if (o.name) names.add(o.name);
  });
  const tracks = clip.tracks.filter((tr) => {
    const dot = tr.name.indexOf('.');
    const nodeName = dot > 0 ? tr.name.slice(0, dot) : tr.name;
    return names.has(nodeName);
  });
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
    map: Partial<Record<AnimRole, string>>
  ): Partial<Record<AnimRole, THREE.AnimationClip>> {
    const out: Partial<Record<AnimRole, THREE.AnimationClip>> = {};
    for (const [role, name] of Object.entries(map) as Array<[AnimRole, string]>) {
      const raw = this.rawClips.get(name);
      if (raw) {
        out[role] = filterClipForObject(raw, target);
      }
    }
    return out;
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

  spawn(color: PieceColor, type: PieceType, square: string, mats: PieceMaterials): PieceRig {
    const mixers: RigMixerEntry[] = [];
    const rootModel = new THREE.Group();
    let mountAnchor: THREE.Object3D | null = null;
    let bodyAnchor: THREE.Object3D | null = null;
    let weaponNode: THREE.Object3D | null = null;
    let rightHandSocket: THREE.Object3D | null = null;

    const addMixer = (obj: THREE.Object3D, map: Partial<Record<AnimRole, string>>) => {
      const mixer = new THREE.AnimationMixer(obj);
      const clips = this.makeClips(obj, map);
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
        idle: 'biped_idle_spear',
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
        idle: 'biped_idle_sword',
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
        idle: 'biped_idle_sword',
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
      mountAnchor = horse;
      rootModel.add(horse);
      addMixer(horse, {
        idle: 'horse_idle',
        walk: 'horse_walk',
        run: 'horse_gallop',
        attack: 'horse_attack',
        attack2: 'horse_attack',
        death: 'horse_death',
        death2: 'horse_death',
        celebrate: 'horse_attack',
      });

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
        // prop_rider socket has Z = world +Y (up), -Y = world +Z (forward); seat hips cleanly atop saddle!
        rider.position.set(0, 0.25, -0.35);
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
        celebrate: 'biped_promotion',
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
        hs.add(h);
        addMixer(h, {
          idle: 'horse_idle',
          walk: 'horse_walk',
          run: 'horse_gallop',
          attack: 'horse_attack',
          attack2: 'horse_attack',
          death: 'horse_death',
          death2: 'horse_death',
          celebrate: 'horse_attack',
        });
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
          celebrate: 'biped_promotion',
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
          attack: 'biped_attack_spear',
          attack2: 'biped_attack_spear',
          death: 'biped_death_b',
          celebrate: 'biped_promotion',
        });
      }
    } else {
      // BISHOP = TOWERING ARMORED MAURYAN WAR ELEPHANT + HOWDAH + MAHOUT DRIVER
      const ele = this.cloneSkinned('elephant_asian_armored_02');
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
      rootModel.add(ele);
      addMixer(ele, {
        idle: 'elephant_idle',
        walk: 'elephant_walk',
        run: 'elephant_run',
        attack: 'elephant_attack',
        attack2: 'elephant_attack',
        death: 'elephant_death',
        death2: 'elephant_death',
        celebrate: 'elephant_attack',
      });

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
          celebrate: 'biped_promotion',
        });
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
  private animPhase: number;
  private deathFrozen = false;
  private reactionSeq = 0;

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

    // Start desynchronized breathing idle immediately
    this.playAnim('idle', { loop: true, fade: 0 });
    this.mixers.forEach((m) => m.mixer.update(this.animPhase));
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

  attachEmbedded(worldObj: THREE.Object3D, preferMount = false): void {
    const target = preferMount && this.mountAnchor ? this.mountAnchor : (this.bodyAnchor ?? this.model);
    target.attach(worldObj);
    this.embedded.push(worldObj);
  }

  clearEmbedded(): void {
    for (const e of this.embedded) {
      e.removeFromParent();
    }
    this.embedded.length = 0;
  }

  markDeadFrozen(): void {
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

  private idleAccum = Math.random() * 0.045;

  updateIdle(dt: number, priority = false): void {
    if (!this.alive && this.deathFrozen) return;
    // Active combatants & moving units update at full 60Hz; quiet resting units throttle to ~22Hz to cut CPU lag ~60%!
    if (!this.busy && !priority && this.alive) {
      this.idleAccum += dt;
      if (this.idleAccum < 0.045) return;
      const step = this.idleAccum;
      this.idleAccum = 0;
      for (let i = 0; i < this.mixers.length; i++) {
        this.mixers[i].mixer.update(step);
      }
      return;
    }
    this.idleAccum = 0;
    for (let i = 0; i < this.mixers.length; i++) {
      this.mixers[i].mixer.update(dt);
    }
  }
}
