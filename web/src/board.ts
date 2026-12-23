import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { GraphicsQuality } from './types';

export const SQUARE_SIZE = 2.0;
const HALF_OFFSET = -7.0; // files a..h -> -7,-5,-3,-1,1,3,5,7

export function squareToWorld(sq: string): THREE.Vector3 {
  const file = sq.charCodeAt(0) - 97;
  const rank = parseInt(sq[1], 10) - 1;
  return new THREE.Vector3(HALF_OFFSET + file * SQUARE_SIZE, 0, -HALF_OFFSET - rank * SQUARE_SIZE);
}

export function worldToSquare(pos: THREE.Vector3): string | null {
  const fx = Math.round((pos.x - HALF_OFFSET) / SQUARE_SIZE);
  const rz = Math.round((-HALF_OFFSET - pos.z) / SQUARE_SIZE);
  if (fx < 0 || fx > 7 || rz < 0 || rz > 7) return null;
  return String.fromCharCode(97 + fx) + String(rz + 1);
}

function makeBoardTileTexture(baseVal: number, amp: number, seed: number): THREE.CanvasTexture {
  const sz = 128;
  const c = document.createElement('canvas');
  c.width = sz;
  c.height = sz;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(sz, sz);
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.max(0, Math.min(255, Math.round((baseVal + (rnd() - 0.5) * amp) * 255)));
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = Math.min(255, v + (baseVal < 0.2 ? 2 : 0));
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class TempleBoard {
  readonly group = new THREE.Group();
  readonly tileMeshes: THREE.Mesh[] = [];
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly banners: THREE.Mesh[] = [];
  private readonly flames: THREE.Mesh[] = [];
  private readonly occluders: Array<{ obj: THREE.Object3D; x: number; z: number; radius: number }> = [];
  private gopNorth: THREE.Group | null = null;
  private gopSouth: THREE.Group | null = null;
  private readonly selectedRing: THREE.Mesh;
  private readonly checkRing: THREE.Mesh;
  private readonly lastFromTile: THREE.Mesh;
  private readonly lastToTile: THREE.Mesh;
  private readonly hoverTile: THREE.Mesh;
  private readonly moveDots: THREE.Mesh[] = [];
  private readonly capRings: THREE.Mesh[] = [];
  private elapsed = 0;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    loader: THREE.TextureLoader
  ) {
    // Calm natural daylight sky background + subtle PMREM IBL reflections (no harsh glare!)
    scene.background = new THREE.Color(0x9fb0c4);
    scene.fog = new THREE.FogExp2(0x9caab9, 0.008);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.42;
    pmrem.dispose();

    // Balanced daylight 3-point rig (crisp neutral black pieces, never washed-out white!)
    this.hemiLight = new THREE.HemisphereLight(0xcfe0f5, 0x6f6556, 0.48);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff5e6, 1.55);
    this.sunLight.position.set(16, 26, 18);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.left = -13;
    this.sunLight.shadow.camera.right = 13;
    this.sunLight.shadow.camera.top = 13;
    this.sunLight.shadow.camera.bottom = -13;
    this.sunLight.shadow.camera.near = 4;
    this.sunLight.shadow.camera.far = 62;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    scene.add(this.sunLight);

    this.fillLight = new THREE.DirectionalLight(0xf0ece6, 0.34);
    this.fillLight.position.set(-14, 12, -10);
    scene.add(this.fillLight);

    this.rimLight = new THREE.DirectionalLight(0xeef0f4, 0.38);
    this.rimLight.position.set(-10, 10, -22);
    scene.add(this.rimLight);

    // Subtle stone texture for temple courtyard
    const stoneTex = loader.load('./assets/textures/temple_stone.jpg');
    stoneTex.wrapS = THREE.RepeatWrapping;
    stoneTex.wrapT = THREE.RepeatWrapping;
    stoneTex.repeat.set(12, 12);
    stoneTex.colorSpace = THREE.SRGBColorSpace;

    const floorMat = new THREE.MeshStandardMaterial({
      map: stoneTex,
      color: 0x7c7263,
      roughness: 0.9,
      metalness: 0.02,
      envMapIntensity: 0.25,
    });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(110, 0.6, 110), floorMat);
    floor.position.y = -0.52;
    floor.receiveShadow = true;
    this.group.add(floor);

    // Stepped board plinth & burnished gold bevel trim
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x6f6454, roughness: 0.82, metalness: 0.05 });
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(17.8, 0.44, 17.8), plinthMat);
    plinth.position.y = -0.26;
    plinth.receiveShadow = true;
    plinth.castShadow = true;
    this.group.add(plinth);

    const goldMat = new THREE.MeshStandardMaterial({ color: 0xbd9342, roughness: 0.32, metalness: 0.72 });
    const trimDefs: Array<[number, number, number, number, number]> = [
      [16.36, 0.12, 0.18, 0, -8.12],
      [16.36, 0.12, 0.18, 0, 8.12],
      [0.18, 0.12, 16.36, -8.12, 0],
      [0.18, 0.12, 16.36, 8.12, 0],
    ];
    for (const [w, h, d, x, z] of trimDefs) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), goldMat);
      bar.position.set(x, -0.02, z);
      bar.receiveShadow = true;
      this.group.add(bar);
    }

    // TRUE crisp marble-white vs neutral obsidian-black tiles (no blinding glare, zero blue tint!)
    const lightMat = new THREE.MeshStandardMaterial({
      map: makeBoardTileTexture(0.84, 0.07, 11),
      color: 0xd0cbc2,
      roughness: 0.56,
      metalness: 0.04,
      envMapIntensity: 0.3,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      map: makeBoardTileTexture(0.84, 0.12, 22),
      color: 0x161618,
      roughness: 0.46,
      metalness: 0.08,
      envMapIntensity: 0.45,
    });
    const tileGeo = new THREE.BoxGeometry(SQUARE_SIZE - 0.04, 0.12, SQUARE_SIZE - 0.04);

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = String.fromCharCode(97 + f) + String(r + 1);
        const isLight = (r + f) % 2 === 1;
        const tile = new THREE.Mesh(tileGeo, isLight ? lightMat : darkMat);
        const wp = squareToWorld(sq);
        tile.position.set(wp.x, -0.06, wp.z);
        tile.receiveShadow = true;
        tile.userData.square = sq;
        this.tileMeshes.push(tile);
        this.group.add(tile);
      }
    }

    // Wide Dravidian mandapa colonnade (set far outside combat camera orbit so pillars NEVER hide duels!)
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x87765e, roughness: 0.84, metalness: 0.04 });
    const carveMat = new THREE.MeshStandardMaterial({ color: 0x6f5e48, roughness: 0.86, metalness: 0.05 });
    for (const sideX of [-19.0, 19.0]) {
      const sideGroup = new THREE.Group();
      for (const z of [-16, 0, 16]) {
        const pillarGrp = new THREE.Group();
        const base = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.88, 1.65), carveMat);
        base.position.set(sideX, -0.06, z);
        base.castShadow = true;
        base.receiveShadow = true;
        pillarGrp.add(base);

        const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.92, 6.0, 0.92), pillarMat);
        shaft.position.set(sideX, 3.2, z);
        shaft.castShadow = true;
        shaft.receiveShadow = true;
        pillarGrp.add(shaft);

        const lotus = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.56, 0.45, 8), carveMat);
        lotus.position.set(sideX, 6.25, z);
        pillarGrp.add(lotus);

        const cap = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.42, 1.56), goldMat);
        cap.position.set(sideX, 6.62, z);
        pillarGrp.add(cap);

        this.occluders.push({ obj: pillarGrp, x: sideX, z, radius: 2.2 });
        sideGroup.add(pillarGrp);
      }
      // Overhead stone mandapa lintel beam spanning columns
      const beamGrp = new THREE.Group();
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.72, 34.4), carveMat);
      lintel.position.set(sideX, 7.18, 0);
      lintel.castShadow = true;
      beamGrp.add(lintel);
      const frieze = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.22, 34.8), goldMat);
      frieze.position.set(sideX, 7.62, 0);
      beamGrp.add(frieze);
      this.occluders.push({ obj: beamGrp, x: sideX, z: 0, radius: 3.0 });
      sideGroup.add(beamGrp);
      this.group.add(sideGroup);
    }

    // Twin stepped Dravidian GOPURAM temple towers flanking Chola (South +Z) & Pandiyan (North -Z) horizons!
    const buildGopuram = (gz: number, accentHex: number) => {
      const gop = new THREE.Group();
      gop.position.set(0, -0.2, gz);
      const accentMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.72, metalness: 0.14 });
      for (const sx of [-4.6, 4.6]) {
        const pier = new THREE.Mesh(new THREE.BoxGeometry(4.2, 5.2, 4.2), carveMat);
        pier.position.set(sx, 2.6, 0);
        pier.receiveShadow = true;
        gop.add(pier);
      }
      const tiers = [
        [13.4, 1.9, 4.8, 5.8],
        [11.2, 1.8, 4.3, 7.6],
        [9.0, 1.65, 3.8, 9.3],
        [7.0, 1.5, 3.3, 10.85],
        [5.2, 1.35, 2.8, 12.25],
        [3.6, 1.15, 2.3, 13.5],
      ];
      for (let i = 0; i < tiers.length; i++) {
        const [tw, th, td, ty] = tiers[i];
        const tier = new THREE.Mesh(new THREE.BoxGeometry(tw, th, td), i % 2 === 0 ? pillarMat : accentMat);
        tier.position.set(0, ty, 0);
        gop.add(tier);
        const rim = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.35, 0.24, td + 0.35), goldMat);
        rim.position.set(0, ty + th * 0.5, 0);
        gop.add(rim);
      }
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.35, 3.8, 10), goldMat);
      roof.rotation.z = Math.PI * 0.5;
      roof.position.set(0, 14.8, 0);
      gop.add(roof);
      for (let k = -2; k <= 2; k++) {
        const fin = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.72, 8), goldMat);
        fin.position.set(k * 0.78, 16.0, 0);
        gop.add(fin);
      }
      this.group.add(gop);
      return gop;
    };
    this.gopNorth = buildGopuram(-29.0, 0x5c362c); // Pandiyan North temple tower
    this.gopSouth = buildGopuram( 29.0, 0x8f6239); // Chola South temple tower

    // Standing brass temple oil lamps (pushed outward clear of board corners & combat orbit!)
    const bowlMat = new THREE.MeshStandardMaterial({ color: 0x8f6729, roughness: 0.44, metalness: 0.72 });
    const flameMat = new THREE.MeshBasicMaterial({ color: 0xffaa40 });
    for (const [bx, bz] of [[-13.8, -13.8], [13.8, -13.8], [-13.8, 13.8], [13.8, 13.8]]) {
      const lampGrp = new THREE.Group();
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.72, 0.45, 10), carveMat);
      ped.position.set(bx, -0.02, bz);
      lampGrp.add(ped);

      const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, 1.95, 10), bowlMat);
      stand.position.set(bx, 1.0, bz);
      stand.castShadow = true;
      lampGrp.add(stand);

      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.28, 0.34, 12), bowlMat);
      bowl.position.set(bx, 2.02, bz);
      lampGrp.add(bowl);

      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.30, 0.88, 8), flameMat);
      flame.position.set(bx, 2.55, bz);
      this.flames.push(flame);
      lampGrp.add(flame);

      this.occluders.push({ obj: lampGrp, x: bx, z: bz, radius: 2.0 });
      this.group.add(lampGrp);
    }

    // Courtyard royal standards: Chola Tiger (South/White) vs Pandiyan Twin-Fish (North/Black)
    const wBanMat = new THREE.MeshStandardMaterial({
      map: loader.load('./assets/textures/banner_white_tiger.jpg'),
      color: 0xc8c0b2,
      roughness: 0.82,
      side: THREE.DoubleSide,
    });
    const bBanMat = new THREE.MeshStandardMaterial({
      map: loader.load('./assets/textures/banner_pandiyan_fish.jpg'),
      color: 0xd8d4cc,
      roughness: 0.82,
      side: THREE.DoubleSide,
    });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x624328, roughness: 0.72 });
    const banDefs: Array<[number, number, boolean]> = [
      [-15.8, 8.6, true],
      [15.8, 8.6, true],
      [-15.8, -8.6, false],
      [15.8, -8.6, false],
    ];
    for (const [bx, bz, isW] of banDefs) {
      const banGrp = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 7.2, 8), poleMat);
      pole.position.set(bx, 3.3, bz);
      banGrp.add(pole);
      const finial = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 6), goldMat);
      finial.position.set(bx, 6.95, bz);
      banGrp.add(finial);
      const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.75, 2.9, 1, 5), isW ? wBanMat : bBanMat);
      cloth.position.set(bx, 5.2, bz + (isW ? -0.06 : 0.06));
      cloth.rotation.y = bx < 0 ? 0.38 : -0.38;
      this.banners.push(cloth);
      banGrp.add(cloth);

      this.occluders.push({ obj: banGrp, x: bx, z: bz, radius: 2.2 });
      this.group.add(banGrp);
    }

    // Overlays: selected, check, last move, hover, legal move dots & capture rings
    const flatGeo = new THREE.PlaneGeometry(SQUARE_SIZE - 0.1, SQUARE_SIZE - 0.1);
    const makeOverlay = (color: number, opacity: number) => {
      const m = new THREE.Mesh(
        flatGeo,
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
      );
      m.rotation.x = -Math.PI * 0.5;
      m.position.y = 0.015;
      m.visible = false;
      this.group.add(m);
      return m;
    };

    this.lastFromTile = makeOverlay(0xe6ba52, 0.24);
    this.lastToTile = makeOverlay(0xe6ba52, 0.34);
    this.hoverTile = makeOverlay(0xffffff, 0.13);

    this.selectedRing = new THREE.Mesh(
      new THREE.RingGeometry(0.76, 0.94, 32),
      new THREE.MeshBasicMaterial({ color: 0xf4cf72, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false })
    );
    this.selectedRing.rotation.x = -Math.PI * 0.5;
    this.selectedRing.position.y = 0.025;
    this.selectedRing.visible = false;
    this.group.add(this.selectedRing);

    this.checkRing = new THREE.Mesh(
      new THREE.RingGeometry(0.72, 0.96, 32),
      new THREE.MeshBasicMaterial({ color: 0xd9382d, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false })
    );
    this.checkRing.rotation.x = -Math.PI * 0.5;
    this.checkRing.position.y = 0.028;
    this.checkRing.visible = false;
    this.group.add(this.checkRing);

    const dotGeo = new THREE.CircleGeometry(0.24, 20);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x2fd178, transparent: true, opacity: 0.78, depthWrite: false });
    for (let i = 0; i < 32; i++) {
      const d = new THREE.Mesh(dotGeo, dotMat);
      d.rotation.x = -Math.PI * 0.5;
      d.position.y = 0.03;
      d.visible = false;
      this.moveDots.push(d);
      this.group.add(d);
    }

    const capGeo = new THREE.RingGeometry(0.68, 0.88, 28);
    const capMat = new THREE.MeshBasicMaterial({ color: 0xe6453a, side: THREE.DoubleSide, transparent: true, opacity: 0.88, depthWrite: false });
    for (let i = 0; i < 16; i++) {
      const r = new THREE.Mesh(capGeo, capMat);
      r.rotation.x = -Math.PI * 0.5;
      r.position.y = 0.03;
      r.visible = false;
      this.capRings.push(r);
      this.group.add(r);
    }

    scene.add(this.group);
  }

  setQuality(q: GraphicsQuality): void {
    this.sunLight.castShadow = q >= 1;
    const sz = q === 2 ? 2048 : 1024;
    if (this.sunLight.shadow.mapSize.x !== sz) {
      this.sunLight.shadow.mapSize.set(sz, sz);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    this.hemiLight.intensity = q === 0 ? 0.56 : 0.48;
    this.fillLight.visible = q >= 1;
    this.rimLight.intensity = q === 2 ? 0.44 : 0.36;
  }

  update(
    dt: number,
    camPos?: THREE.Vector3,
    targetPos?: THREE.Vector3,
    cinematicActive = false
  ): void {
    this.elapsed += dt;
    const camZ = camPos ? camPos.z : 0;
    if (this.gopSouth) this.gopSouth.visible = !cinematicActive && camZ < 21;
    if (this.gopNorth) this.gopNorth.visible = !cinematicActive && camZ > -21;

    // Hide ANY pillar, beam, lamp, or banner obstructing the camera->duel line of sight!
    if (cinematicActive && camPos && targetPos) {
      const rx = targetPos.x - camPos.x;
      const rz = targetPos.z - camPos.z;
      const lenSq = rx * rx + rz * rz;
      for (let i = 0; i < this.occluders.length; i++) {
        const occ = this.occluders[i];
        const dx = occ.x - camPos.x;
        const dz = occ.z - camPos.z;
        const distCam = Math.hypot(dx, dz);
        let hide = distCam < 5.8;
        if (!hide && lenSq > 0.01) {
          const t = (dx * rx + dz * rz) / lenSq;
          if (t > -0.15 && t < 1.05) {
            const px = camPos.x + rx * t - occ.x;
            const pz = camPos.z + rz * t - occ.z;
            if (px * px + pz * pz < (occ.radius + 3.0) * (occ.radius + 3.0)) {
              hide = true;
            }
          }
        }
        occ.obj.visible = !hide;
      }
    } else {
      for (let i = 0; i < this.occluders.length; i++) {
        const occ = this.occluders[i];
        // Also avoid rear pillars overlapping low user orbit angles right behind camera lens
        const nearRear = camPos ? Math.hypot(occ.x - camPos.x, occ.z - camPos.z) < 4.5 : false;
        occ.obj.visible = !nearRear;
      }
    }

    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i];
      const s = 0.92 + Math.sin(this.elapsed * 9 + i * 1.7) * 0.14;
      f.scale.set(1, s, 1);
    }
    for (let i = 0; i < this.banners.length; i++) {
      this.banners[i].rotation.z = Math.sin(this.elapsed * 1.8 + i) * 0.04;
    }
    if (this.checkRing.visible) {
      const p = 1 + Math.sin(this.elapsed * 7) * 0.06;
      this.checkRing.scale.set(p, p, 1);
    }
  }

  setHover(sq: string | null): void {
    if (!sq) {
      this.hoverTile.visible = false;
      return;
    }
    const wp = squareToWorld(sq);
    this.hoverTile.position.set(wp.x, 0.016, wp.z);
    this.hoverTile.visible = true;
  }

  setLastMove(from: string | null, to: string | null): void {
    if (from && to) {
      const wf = squareToWorld(from);
      const wt = squareToWorld(to);
      this.lastFromTile.position.set(wf.x, 0.014, wf.z);
      this.lastToTile.position.set(wt.x, 0.014, wt.z);
      this.lastFromTile.visible = true;
      this.lastToTile.visible = true;
    } else {
      this.lastFromTile.visible = false;
      this.lastToTile.visible = false;
    }
  }

  setCheck(sq: string | null): void {
    if (!sq) {
      this.checkRing.visible = false;
      return;
    }
    const wp = squareToWorld(sq);
    this.checkRing.position.set(wp.x, 0.028, wp.z);
    this.checkRing.visible = true;
  }

  showSelection(selectedSq: string | null, legalTargets: Array<{ to: string; capture: boolean }>): void {
    this.moveDots.forEach((d) => (d.visible = false));
    this.capRings.forEach((r) => (r.visible = false));
    if (!selectedSq) {
      this.selectedRing.visible = false;
      return;
    }
    const ws = squareToWorld(selectedSq);
    this.selectedRing.position.set(ws.x, 0.025, ws.z);
    this.selectedRing.visible = true;

    let di = 0;
    let ci = 0;
    for (const t of legalTargets) {
      const wp = squareToWorld(t.to);
      if (t.capture && ci < this.capRings.length) {
        this.capRings[ci].position.set(wp.x, 0.03, wp.z);
        this.capRings[ci].visible = true;
        ci++;
      } else if (!t.capture && di < this.moveDots.length) {
        this.moveDots[di].position.set(wp.x, 0.03, wp.z);
        this.moveDots[di].visible = true;
        di++;
      }
    }
  }
}
