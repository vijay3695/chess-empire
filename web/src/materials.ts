import * as THREE from 'three';
import type { PieceColor, PieceType } from './types';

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
  private readonly cache = new Map<string, Map<string, THREE.Material>>();
  private readonly bumpMetal: THREE.CanvasTexture;
  private readonly bumpFabric: THREE.CanvasTexture;
  private readonly bumpSkin: THREE.CanvasTexture;
  private readonly bannerWhite: THREE.Texture;
  private readonly bannerBlack: THREE.Texture;

  constructor(loader: THREE.TextureLoader) {
    this.bumpMetal = makeGrainTexture(101, 0.24);
    this.bumpFabric = makeGrainTexture(202, 0.42);
    this.bumpSkin = makeGrainTexture(303, 0.16);

    this.bannerWhite = loader.load('./assets/textures/banner_white_tiger.jpg');
    this.bannerWhite.colorSpace = THREE.SRGBColorSpace;
    this.bannerBlack = loader.load('./assets/textures/banner_pandiyan_fish.jpg');
    this.bannerBlack.colorSpace = THREE.SRGBColorSpace;
  }

  getPalette(color: PieceColor, type: PieceType): Map<string, THREE.Material> {
    const isRoyal = type === 'q' || type === 'k';
    // Both Knight ('n') AND Rook Chariot ('r') use horse mount color (White horse vs Black horse!)
    const mount = type === 'b' ? 'elephant' : (type === 'n' || type === 'r') ? 'horse' : 'none';
    const key = `${color}_${isRoyal ? 'R' : 'S'}_${mount}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const map = new Map<string, THREE.Material>();
    const isW = color === 'w';

    const make = (
      hex: number,
      metalness: number,
      roughness: number,
      opts?: {
        clearcoat?: number;
        clearcoatRoughness?: number;
        bump?: THREE.CanvasTexture;
        bumpScale?: number;
        emissive?: number;
        emissiveIntensity?: number;
        side?: THREE.Side;
        tex?: THREE.Texture;
        vertexColors?: boolean;
      }
    ) =>
      new THREE.MeshPhysicalMaterial({
        color: hex,
        metalness,
        roughness,
        vertexColors: opts?.vertexColors ?? true,
        clearcoat: opts?.clearcoat ?? 0,
        clearcoatRoughness: opts?.clearcoatRoughness ?? 0.25,
        bumpMap: opts?.bump ?? null,
        bumpScale: opts?.bumpScale ?? 0.01,
        emissive: opts?.emissive ?? 0x000000,
        emissiveIntensity: opts?.emissiveIntensity ?? 0,
        side: opts?.side ?? THREE.FrontSide,
        map: opts?.tex ?? null,
        envMapIntensity: isW ? 0.65 : 0.85,
      });

    if (isW) {
      // CHOLA EMPIRE — Warm Ivory Silk, Rich Antique Temple Bronze, Vermilion Crimson, White Royal Horse
      map.set('Mat_Cloth', make(0xd0c8b8, 0.02, 0.84, { bump: this.bumpFabric, bumpScale: 0.014 }));
      map.set('Mat_Armor', make(isRoyal ? 0xb98d3f : 0xa67c34, 0.56, 0.36, { bump: this.bumpMetal, bumpScale: 0.010 }));
      map.set('Mat_Trim', make(0xd2a44c, 0.76, 0.28, { bump: this.bumpMetal, bumpScale: 0.006 }));
      map.set('Mat_Skin', make(0xb27952, 0.0, 0.66, { bump: this.bumpSkin, bumpScale: 0.005 }));
      map.set('Mat_Metal', make(0xc8ced8, 0.88, 0.22, { bump: this.bumpMetal, bumpScale: 0.006 }));
      map.set('Mat_Accent', make(0x9e1f1c, 0.05, 0.74, { bump: this.bumpFabric, bumpScale: 0.014 }));
      map.set('Mat_Banner', make(0xdcd4c4, 0.02, 0.82, { side: THREE.DoubleSide, tex: this.bannerWhite, vertexColors: false }));
      map.set('Mat_Wood', make(0x70482a, 0.03, 0.76, { bump: this.bumpSkin, bumpScale: 0.014 }));
      map.set('Mat_Ivory', make(0xdcd3bf, 0.03, 0.30, { clearcoat: 0.25, clearcoatRoughness: 0.28 }));
      map.set(
        'Mat_Mount',
        mount === 'horse'
          ? make(0xd2ccc0, 0.04, 0.54, { clearcoat: 0.10, clearcoatRoughness: 0.50, bump: this.bumpSkin, bumpScale: 0.01 })
          : make(0x7e786f, 0.02, 0.82, { bump: this.bumpFabric, bumpScale: 0.024 })
      );
      map.set('Mat_Hair', make(0x211914, 0.04, 0.58));
      map.set('Mat_Leather', make(0x633c22, 0.04, 0.64, { bump: this.bumpSkin, bumpScale: 0.012 }));
      map.set('Mat_Stone', make(0x928c82, 0.0, 0.82));
      map.set('Mat_Gem', make(0xc21a1e, 0.25, 0.14, { clearcoat: 0.9, clearcoatRoughness: 0.1, emissive: 0x6b0b0d, emissiveIntensity: 0.35 }));
      map.set('Mat_Sclera', make(0xdcd8ce, 0.0, 0.20, { clearcoat: 0.6 }));
      map.set('Mat_Iris', make(0x1f1510, 0.0, 0.10, { clearcoat: 0.95 }));
      map.set('Mat_Lip', make(0x8f3033, 0.0, 0.48));
      map.set('Mat_Hoof', make(0x2b241d, 0.06, 0.38, { clearcoat: 0.35 }));
    } else {
      // PANDIYAN EMPIRE — True Neutral Obsidian-Charcoal Steel (ZERO blue tint!), Antique Brass, Black Royal Horse
      map.set('Mat_Cloth', make(0x232326, 0.03, 0.82, { bump: this.bumpFabric, bumpScale: 0.014 }));
      map.set('Mat_Armor', make(isRoyal ? 0x454548 : 0x38383c, 0.68, 0.32, { bump: this.bumpMetal, bumpScale: 0.008 }));
      map.set('Mat_Trim', make(0xcea250, 0.82, 0.26, { bump: this.bumpMetal, bumpScale: 0.006 }));
      map.set('Mat_Skin', make(0x9d6c49, 0.0, 0.66, { bump: this.bumpSkin, bumpScale: 0.005 }));
      map.set('Mat_Metal', make(0xb2b4ba, 0.86, 0.24, { bump: this.bumpMetal, bumpScale: 0.006 }));
      map.set('Mat_Accent', make(0x7d191b, 0.05, 0.74, { bump: this.bumpFabric, bumpScale: 0.014 }));
      map.set('Mat_Banner', make(0xdcdad4, 0.02, 0.82, { side: THREE.DoubleSide, tex: this.bannerBlack, vertexColors: false }));
      map.set('Mat_Wood', make(0x4b3526, 0.03, 0.76, { bump: this.bumpSkin, bumpScale: 0.014 }));
      map.set('Mat_Ivory', make(0xd2c8b4, 0.03, 0.32, { clearcoat: 0.22 }));
      map.set(
        'Mat_Mount',
        mount === 'horse'
          ? make(0x242428, 0.08, 0.46, { clearcoat: 0.16, clearcoatRoughness: 0.42, bump: this.bumpSkin, bumpScale: 0.01 })
          : make(0x404044, 0.02, 0.82, { bump: this.bumpFabric, bumpScale: 0.024 })
      );
      map.set('Mat_Hair', make(0x161618, 0.05, 0.56));
      map.set('Mat_Leather', make(0x463529, 0.04, 0.64, { bump: this.bumpSkin, bumpScale: 0.012 }));
      map.set('Mat_Stone', make(0x49494c, 0.0, 0.82));
      map.set('Mat_Gem', make(0xb2201d, 0.25, 0.16, { clearcoat: 0.9, clearcoatRoughness: 0.12, emissive: 0x5c0c0b, emissiveIntensity: 0.35 }));
      map.set('Mat_Sclera', make(0xd8d5ce, 0.0, 0.20, { clearcoat: 0.6 }));
      map.set('Mat_Iris', make(0x151210, 0.0, 0.10, { clearcoat: 0.95 }));
      map.set('Mat_Lip', make(0x752c2d, 0.0, 0.50));
      map.set('Mat_Hoof', make(0x1d1d20, 0.08, 0.36, { clearcoat: 0.35 }));
    }

    this.cache.set(key, map);
    return map;
  }

  getSharedSpearMaterials(color: PieceColor) {
    const pal = this.getPalette(color, 'p');
    return {
      wood: pal.get('Mat_Wood')!,
      trim: pal.get('Mat_Trim')!,
      metal: pal.get('Mat_Metal')!,
      accent: pal.get('Mat_Accent')!,
    };
  }
}
