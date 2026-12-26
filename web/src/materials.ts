import * as THREE from 'three';
import type { PieceColor } from './types';

function makeGrainTexture(seed: number, amp: number, scale = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = scale;
  canvas.height = scale;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(scale, scale);
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.max(0, Math.min(255, Math.round(128 + (rnd() - 0.5) * amp * 255)));
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Re-tone the 0 A.D. elephant hide texture into a dusty, unarmored working-elephant grey (no team colors). */
function makeDustyElephantTexture(img: CanvasImageSource): THREE.CanvasTexture {
  const anyImg = img as unknown as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
  const width = anyImg.naturalWidth || anyImg.width || 512;
  const height = anyImg.naturalHeight || anyImg.height || 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  // Soften painted harness/armor motifs out of the hide before retoning so the working elephant reads as bare grey skin.
  ctx.filter = `blur(${Math.max(2, Math.round(width / 220))}px)`;
  ctx.drawImage(img, 0, 0, width, height);
  ctx.filter = 'none';
  const d = ctx.getImageData(0, 0, width, height);
  const px = d.data;
  for (let i = 0; i < px.length; i += 4) {
    const lum = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
    // Compress contrast hard so gilded/team-color armor motifs melt into natural hide wrinkles.
    const v = Math.max(0, Math.min(1, 0.5 + (lum - 0.5) * 0.34));
    // Warm ash-grey palette, lighter than the board war elephant so it reads as a separate beast.
    px[i] = Math.round(72 + v * 86);
    px[i + 1] = Math.round(68 + v * 82);
    px[i + 2] = Math.round(62 + v * 76);
  }
  ctx.putImageData(d, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export class PieceMaterials {
  private readonly texCache = new Map<string, THREE.Texture>();
  private readonly matCache = new Map<string, THREE.MeshStandardMaterial>();
  private readonly spearCache = new Map<PieceColor, {
    wood: THREE.Material;
    trim: THREE.Material;
    metal: THREE.Material;
    accent: THREE.Material;
  }>();
  private readonly bumpMetal: THREE.CanvasTexture;
  private readonly loader: THREE.TextureLoader;

  constructor(loader: THREE.TextureLoader) {
    this.loader = loader;
    this.bumpMetal = makeGrainTexture(101, 0.22);
  }

  private getTexture(file: string, isNormal = false): THREE.Texture {
    const key = `${file}_${isNormal ? 'n' : 'c'}`;
    let tex = this.texCache.get(key);
    if (!tex) {
      tex = this.loader.load(`./assets/zeroad/textures/${file}`);
      // CRITICAL: glTF/GLB UV origin is top-left -> flipY MUST be false!
      tex.flipY = false;
      tex.colorSpace = isNormal ? THREE.NoColorSpace : THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      this.texCache.set(key, tex);
    }
    return tex;
  }

  getZeroAdMat(
    name: string,
    opts?: {
      teamColor?: PieceColor;
      normalFile?: string;
      roughness?: number;
      metalness?: number;
      doubleSide?: boolean;
      colorTint?: number;
    }
  ): THREE.MeshStandardMaterial {
    const suffix = opts?.teamColor ? `_${opts.teamColor}` : '';
    const file = `${name}${suffix}.jpg`;
    const key = `${file}|${opts?.normalFile ?? ''}|${opts?.roughness ?? 0.68}|${opts?.metalness ?? 0.08}|${opts?.doubleSide ? 1 : 0}|${opts?.colorTint ?? 0xffffff}`;
    let mat = this.matCache.get(key);
    if (!mat) {
      const map = this.getTexture(file, false);
      const normalMap = opts?.normalFile ? this.getTexture(opts.normalFile, true) : null;
      mat = new THREE.MeshStandardMaterial({
        map,
        normalMap,
        normalScale: normalMap ? new THREE.Vector2(0.85, 0.85) : new THREE.Vector2(1, 1),
        color: opts?.colorTint ?? 0xffffff,
        roughness: opts?.roughness ?? 0.68,
        metalness: opts?.metalness ?? 0.08,
        envMapIntensity: opts?.teamColor === 'b' ? 0.9 : 0.72,
        side: opts?.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      });
      this.matCache.set(key, mat);
    }
    return mat;
  }

  /** Plain dusty-grey working elephant used only by the off-board corpse draggers. */
  getDraggerElephantMat(): THREE.MeshStandardMaterial {
    const key = 'elephant_dragger_hide';
    const cachedMat = this.matCache.get(key);
    if (cachedMat) return cachedMat;

    const normalMap = this.getTexture('elephant_hero_norm.png', true);
    const mat = new THREE.MeshStandardMaterial({
      map: this.getTexture('elephant_hero_w.jpg'),
      normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.5,
    });
    this.matCache.set(key, mat);

    const applyTint = (img: CanvasImageSource) => {
      const tex = makeDustyElephantTexture(img);
      mat.map = tex;
      mat.needsUpdate = true;
    };
    const sourceTex = this.texCache.get('elephant_hero_w.jpg_c');
    const readyImg = sourceTex?.image as (CanvasImageSource & { width?: number }) | undefined;
    if (readyImg && readyImg.width) {
      applyTint(readyImg);
    } else {
      // The base hide texture is already streaming in for the war elephant; tint once it arrives.
      this.loader.load(
        './assets/zeroad/textures/elephant_hero_w.jpg',
        (raw) => {
          applyTint(raw.image);
          raw.dispose();
        },
        undefined,
        () => {
          // Keep the base texture as a graceful fallback if the derived canvas cannot load.
        }
      );
    }
    return mat;
  }

  getGoldCrownMat(color: PieceColor): THREE.MeshStandardMaterial {
    const key = `crown_${color}`;
    let mat = this.matCache.get(key);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: color === 'w' ? 0xe0b54c : 0xcfa44e,
        metalness: 0.86,
        roughness: 0.24,
        bumpMap: this.bumpMetal,
        bumpScale: 0.008,
        envMapIntensity: 1.0,
      });
      this.matCache.set(key, mat);
    }
    return mat;
  }

  getSharedSpearMaterials(color: PieceColor) {
    let entry = this.spearCache.get(color);
    if (!entry) {
      const isW = color === 'w';
      entry = {
        wood: new THREE.MeshStandardMaterial({ color: isW ? 0x6f4728 : 0x453224, roughness: 0.78 }),
        trim: new THREE.MeshStandardMaterial({ color: 0xd4a64c, metalness: 0.82, roughness: 0.28 }),
        metal: new THREE.MeshStandardMaterial({ color: isW ? 0xd2d8e0 : 0xaab0b8, metalness: 0.9, roughness: 0.22 }),
        accent: new THREE.MeshStandardMaterial({
          color: isW ? 0xa31d1b : 0x202024,
          roughness: 0.76,
          side: THREE.DoubleSide,
        }),
      };
      this.spearCache.set(color, entry);
    }
    return entry;
  }
}
