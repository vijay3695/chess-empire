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
