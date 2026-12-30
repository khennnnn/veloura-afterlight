import * as THREE from 'three';
import { assetUrl } from '../core/assetVersion';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
// GLTFLoader + MeshoptDecoder + SkeletonUtils are imported lazily in
// loadCharAsset: the GLB itself already loads async behind the procedural
// fallback, so their parse cost must not sit in the menu-boot bundle.
import type { Appearance } from '../../shared/protocol';
import { AnimationStateMachine } from '../core/systems';

/**
 * Procedural adult character, ~1.79 m, head ~1/7.5 of height.
 *
 * Construction is sculpted-loft based: head, torso, pelvis and every limb
 * segment are single smooth surfaces generated from anatomical profile rings
 * (superellipse cross-sections) with displacement for nose/brow/cheeks,
 * pecs, drape folds, quadriceps, calf, etc. Nothing is a glued-on ball or
 * slab — the previous ellipsoid/box assembly read as a deformed mannequin
 * with a tactical vest, which is exactly what this rebuild removes.
 *
 * Outfit: crew-neck tee (shirt colour, short sleeves), jeans, sneakers,
 * optional backpack with ribbon straps that follow the torso. No open
 * jacket, no bib, no harness.
 *
 * Animation is pose-based: each frame builds a target pose from rest and
 * damps toward it with per-joint rates, so state switches never leak
 * rotations and feet track the gait cycle instead of skating.
 */

/**
 * r41 GLB accessory/hair fit constants (head-local metres unless noted).
 * Measured against the hero GLB in the r41a close-up gate: the cap brim
 * was a 210mm plank reaching z=0.252, glasses centred 6mm below the eye
 * line, the belt a 356x50mm girdle ring, backpack straps sunk in the
 * GLB chest, hair alpha erosion sawing the fringe into teeth. Pinned
 * by tests/character-r41.test.ts; keep code and constants in sync.
 */
export const GLB_ACCESSORY_FIT = {
  capDome: { rx: 0.104, ry: 0.098, rz: 0.112, cy: 0.104, cz: -0.012 },
  capBrim: { rx: 0.084, rz: 0.06, cy: 0.108, cz: 0.115, thick: 0.005 },
  glasses: { cy: 0.048, lensOpacity: 0.18 },
  watch: { bandR: 0.026, faceR: 0.0175, faceX: -0.025 },
  belt: {
    rings: [
      { y: -0.03, rx: 0.17, rz: 0.15 },
      { y: -0.002, rx: 0.165, rz: 0.145 },
      { y: 0.014, rx: 0.161, rz: 0.141 },
    ],
  },
  packStrapGlbFrontZ: 0.148,
  packStrapTopY: 0.362,
  packStrapStartTaper: 0.35,
  // r47: 21mm strap read as two grey blades pinned to the chest
  // (1920 hero-front): the run above/below the chest sank into the
  // shirt, leaving a pointed floating segment. Real padded strap
  // width + a path that stays on the surface shoulder->waist.
  packStrapWidth: 0.044, // r55 48mm flat black slab on the chest (hero-female); padded crown carries the width read
  // r47 shirt placket: collar V with no button stand read as clay
  // onesie. Ribbon + 4 buttons down the centre front (Spine2 holder
  // at world y 1.04, so y 0.32 = just under the V point).
  placket: { topY: 0.32, botY: -0.01, width: 0.022, buttons: 4 },
  // r50 temple locks: GLB card hairline ends ~55mm above the ear,
  // leaving a bald temple wedge + exposed ear top in every 3/4
  // close-up (visual-r50b/before hero-face/female/walk). Tapered
  // ribbons temple->sideburn (male) / face-frame (female), merged
  // into one mesh: +1 draw, ~96 tri.
  templeLock: { maleLen: 0.130, femaleLen: 0.20, width: 0.042, x: 0.082 }, // r53 wider/longer: 34mm lock tapered to a 7mm strand read as one thin sideburn hair in hero-face 1920
  // r50 female strap: spine scale shrank the male path into the
  // bust, so only the buckles poked out at the torso edge as black
  // tags (hero-female). Female front run sits proud of the bust.
  femaleStrap: { buckleX: 0.102, buckleZOff: 0.020, frontZBoost: 0.040, boosts: [0.016, 0.040, 0.036, 0.004] as const }, // r55 lower boosts hug the bust: r53 run floated as a proud arc in side view (hero-female-side); boosts per path point 4-7, crest->waist
  // r44 residual fit (1920 close-ups, screenshots/visual-r44b/before):
  // shirt-colour + pants-colour waistband skirts peek above/below the
  // belt band so the Shirt/Pants split triangles and the pale hem
  // sliver at the hip stay covered; belt holder rotation blends
  // toward Spine1 so the ring stops detaching as a horizontal plank
  // when the torso leans (ride/drive). Watch holder sits distal of
  // the cuff on wrist skin (bone +Y runs toward the fingers; the old
  // -0.03 offset buried the band in the sleeve and only a black face
  // blob poked out). Strap ends bury inside the pack body.
  waistband: { shirtTopY: 0.022, pantsBotY: -0.048, skirtRx: 0.171, skirtRz: 0.152 },
  beltLeanBlend: 0.45,
  watchHolderY: 0.014,
  packStrapEnd: [0.115, 0.09, -0.13] as const,
  packStrapStart: [0.05, 0.345, -0.175] as const,
  hair: { rootFloor: 0.62, tipFloor: 0.58, strandAmp: 0.16, clumpAmp: 0.1 },
} as const;

// ---------------------------------------------------------------- textures
// Subtle procedural surface maps, shared module-wide. Near-white multipliers:
// material colour stays in charge, the map only breaks up flatness. Contrast
// and bump are deliberately low — heavy grain read as stone/concrete before.
type TexKind = 'weave' | 'denim' | 'ripstop' | 'skin' | 'hair' | 'mesh';
const texCache = new Map<string, THREE.Texture>();
function getTex(kind: TexKind, repeat: number): THREE.Texture | undefined {
  if (typeof document === 'undefined') return undefined;
  const key = `${kind}:${repeat}`;
  const hit = texCache.get(key);
  if (hit) return hit;
  let seed = 987123 + kind.length * 131;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const S = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const c = cv.getContext('2d')!;
  c.fillStyle = '#f4f4f4'; c.fillRect(0, 0, S, S);
  const px = (x: number, y: number, w: number, h: number, v: number, a = 1) => {
    c.fillStyle = `rgba(${v},${v},${v},${a})`; c.fillRect(x, y, w, h);
  };
  if (kind === 'weave') {
    for (let y = 0; y < S; y += 3) for (let x = 0; x < S; x += 3)
      px(x, y, 3, 3, 233 + rnd() * 20);
    for (let i = 0; i < 900; i++) px(rnd() * S, rnd() * S, 2, 1, 205 + rnd() * 40, 0.4);
  } else if (kind === 'denim') {
    for (let i = -S; i < S; i += 4) {
      c.strokeStyle = `rgba(${205 + rnd() * 40},${208 + rnd() * 40},${218 + rnd() * 34},0.85)`;
      c.lineWidth = 2; c.beginPath(); c.moveTo(i, 0); c.lineTo(i + S * 0.55, S); c.stroke();
    }
    for (let i = 0; i < 26; i++) px(rnd() * S, 0, 2 + rnd() * 8, S, 240 + rnd() * 15, 0.16);
    for (let i = 0; i < 700; i++) px(rnd() * S, rnd() * S, 1.6, 1, 190 + rnd() * 50, 0.35);
  } else if (kind === 'ripstop') {
    for (let y = 0; y < S; y += 16) px(0, y, S, 2, 222);
    for (let x = 0; x < S; x += 16) px(x, 0, 2, S, 222);
    for (let i = 0; i < 1600; i++) px(rnd() * S, rnd() * S, 1.8, 1, 214 + rnd() * 36, 0.4);
  } else if (kind === 'skin') {
    c.fillStyle = '#fdf8f3'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 160; i++) {
      const r = 8 + rnd() * 30, gx = rnd() * S, gy = rnd() * S;
      const g = c.createRadialGradient(gx, gy, 0, gx, gy, r);
      g.addColorStop(0, rnd() > 0.45 ? 'rgba(236,205,182,0.13)' : 'rgba(214,196,188,0.11)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(gx - r, gy - r, r * 2, r * 2);
    }
    for (let i = 0; i < 1600; i++) px(rnd() * S, rnd() * S, 1.1, 1.1, 228 + rnd() * 24, 0.25);
  } else if (kind === 'hair') {
    c.fillStyle = '#e2e2e2'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 1100; i++) { // strands run down the V axis
      const x = rnd() * S, v = 70 + rnd() * 185;
      c.strokeStyle = `rgba(${v},${v},${v},${0.3 + rnd() * 0.5})`;
      c.lineWidth = 0.8 + rnd() * 1.5;
      c.beginPath(); c.moveTo(x, -4);
      c.bezierCurveTo(x + (rnd() - 0.5) * 12, S * 0.35, x + (rnd() - 0.5) * 12, S * 0.7, x + (rnd() - 0.5) * 8, S + 4);
      c.stroke();
    }
  } else { // shoe mesh
    for (let y = 0; y < S; y += 7) for (let x = 0; x < S; x += 7)
      px(x + ((y / 7) % 2) * 3, y, 3.4, 3.4, 196 + rnd() * 44, 0.7);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(repeat, repeat);
  texCache.set(key, tex);
  return tex;
}

/** Painted eye: almond white, brown iris, lash line. Soft edges, no doll dot. */
function eyeTexture(): THREE.Texture | undefined {
  const hit = texCache.get('eye');
  if (hit) return hit;
  if (typeof document === 'undefined') return undefined;
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
  const c = cv.getContext('2d')!;
  c.clearRect(0, 0, 256, 128);
  const almond = () => {
    c.beginPath();
    c.moveTo(18, 68);
    c.bezierCurveTo(68, 26, 152, 20, 238, 62);   // upper lid line
    c.bezierCurveTo(182, 100, 76, 102, 18, 68);  // lower lid line
    c.closePath();
  };
  almond();
  const wg = c.createLinearGradient(0, 20, 0, 110);
  wg.addColorStop(0, '#bfae97'); wg.addColorStop(0.35, '#e2d5c0'); wg.addColorStop(1, '#cbb69c');
  c.fillStyle = wg; c.fill();
  c.save(); almond(); c.clip();
  // iris, partly covered by the upper lid (adult eye, not a marble)
  const ig = c.createRadialGradient(128, 58, 4, 128, 62, 40);
  ig.addColorStop(0, '#6b4426'); ig.addColorStop(0.55, '#4a2c17'); ig.addColorStop(0.92, '#2c1a0e'); ig.addColorStop(1, '#1d1109');
  c.fillStyle = ig;
  c.beginPath(); c.arc(128, 64, 40, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#120b06';
  c.beginPath(); c.arc(128, 64, 15, 0, Math.PI * 2); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.92)';
  c.beginPath(); c.arc(140, 50, 5.5, 0, Math.PI * 2); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.35)';
  c.beginPath(); c.arc(112, 80, 5, 0, Math.PI * 2); c.fill();
  // lid shadow over the top of the iris + corner warmth
  const sg = c.createLinearGradient(0, 8, 0, 52);
  sg.addColorStop(0, 'rgba(70,45,32,0.5)'); sg.addColorStop(1, 'rgba(70,45,32,0)');
  c.fillStyle = sg; c.fillRect(0, 0, 256, 62);
  c.fillStyle = 'rgba(190,120,100,0.35)';
  c.beginPath(); c.ellipse(22, 72, 13, 8, 0, 0, Math.PI * 2); c.fill();
  c.restore();
  almond();
  c.strokeStyle = 'rgba(38,24,18,0.8)'; c.lineWidth = 4; c.stroke(); // lash line
  c.beginPath(); // lower lid, faint
  c.moveTo(30, 82); c.bezierCurveTo(90, 112, 180, 106, 232, 68);
  c.strokeStyle = 'rgba(120,80,64,0.4)'; c.lineWidth = 4; c.stroke();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  texCache.set('eye', tex);
  return tex;
}

/** Painted lips: muted rose-brown, soft gradient, darker centre line. */
function lipTexture(): THREE.Texture | undefined {
  const hit = texCache.get('lip');
  if (hit) return hit;
  if (typeof document === 'undefined') return undefined;
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
  const c = cv.getContext('2d')!;
  c.clearRect(0, 0, 256, 128);
  const upper = () => {
    c.beginPath();
    c.moveTo(18, 66);
    c.bezierCurveTo(66, 26, 104, 34, 128, 50);   // cupid's bow
    c.bezierCurveTo(152, 34, 190, 26, 238, 66);
    c.bezierCurveTo(190, 74, 66, 74, 18, 66);
    c.closePath();
  };
  const lower = () => {
    c.beginPath();
    c.moveTo(22, 68);
    c.bezierCurveTo(80, 78, 176, 78, 234, 68);
    c.bezierCurveTo(200, 118, 56, 118, 22, 68);
    c.closePath();
  };
  upper();
  const ug = c.createLinearGradient(0, 34, 0, 76);
  ug.addColorStop(0, 'rgba(128,78,66,0.92)'); ug.addColorStop(1, 'rgba(102,58,50,0.94)');
  c.fillStyle = ug; c.fill();
  lower();
  const lg = c.createLinearGradient(0, 66, 0, 112);
  lg.addColorStop(0, 'rgba(140,88,74,0.94)'); lg.addColorStop(0.6, 'rgba(150,98,82,0.92)'); lg.addColorStop(1, 'rgba(116,68,58,0.88)');
  c.fillStyle = lg; c.fill();
  c.beginPath(); // centre line
  c.moveTo(20, 67); c.bezierCurveTo(90, 76, 166, 76, 236, 67);
  c.strokeStyle = 'rgba(66,32,28,0.85)'; c.lineWidth = 5; c.stroke();
  c.fillStyle = 'rgba(255,225,210,0.16)'; // lower-lip sheen
  c.beginPath(); c.ellipse(128, 90, 52, 9, 0, 0, Math.PI * 2); c.fill();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  texCache.set('lip', tex);
  return tex;
}


// ------------------------------------------------- GLB surface detail
// Original procedural micro-detail for the GLB hero materials. The stock
// MakeHuman skin map is a smooth painted atlas multiplied by a saturated
// orange factor, and its roughness map averages ~0.62 effective — together
// that is the plastic/orange close-up. These tileable maps + the shader
// tweaks in upgradeGlbMaterial() break the smoothness without new assets.
function detailCanvas(size: number, draw: (c: CanvasRenderingContext2D, rnd: () => number) => void): THREE.CanvasTexture | undefined {
  if (typeof document === 'undefined') return undefined;
  let seed = 1357911;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  draw(cv.getContext('2d')!, rnd);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}
const detailTexCache = new Map<string, THREE.Texture | undefined>();
// Shared repeat-clones of the detail textures (see cloneTex in
// upgradeGlbMaterial) + the 1x1 white map for solid-factor materials:
// created once, reused by every GLB attach, never disposed per-teardown.
const detailCloneCache = new Map<string, THREE.Texture>();
let whiteTex: THREE.DataTexture | null = null;
function whiteTexShared(): THREE.DataTexture {
  if (!whiteTex) {
    whiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    whiteTex.colorSpace = THREE.SRGBColorSpace; whiteTex.needsUpdate = true;
  }
  return whiteTex;
}
// Soft radial contact shadow shared by player/hero/remote figures. The
// old flat-opacity circle had a hard rim that read as a dark disc glued
// under the feet at Low (coarse shadow map); a gradient falloff grounds
// the figure without the sticker edge. One texture/material for all.
let contactShadowMat: THREE.MeshBasicMaterial | null = null;
function contactShadowMaterial(): THREE.MeshBasicMaterial {
  if (!contactShadowMat) {
    let map: THREE.Texture | undefined;
    if (typeof document !== 'undefined') {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const c = cv.getContext('2d')!;
      const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
      g.addColorStop(0, 'rgba(0,0,0,0.46)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.28)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g; c.fillRect(0, 0, 128, 128);
      map = new THREE.CanvasTexture(cv);
    }
    contactShadowMat = new THREE.MeshBasicMaterial(map
      ? { map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }
      : { color: 0x000000, transparent: true, opacity: 0.2, depthWrite: false });
  }
  return contactShadowMat;
}
function makeContactShadow(): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.92), contactShadowMaterial());
  m.rotation.x = -Math.PI / 2; m.position.y = 0.015; m.renderOrder = 1;
  m.userData.keep = true;
  return m;
}
function skinBumpTexture(): THREE.Texture | undefined {
  if (!detailTexCache.has('skinBump')) {
    detailTexCache.set('skinBump', detailCanvas(512, (c, rnd) => {
      c.fillStyle = '#808080'; c.fillRect(0, 0, 512, 512);
      // soft blotches (wrap-drawn so the tile has no hard seam)
      for (let i = 0; i < 260; i++) {
        const x = rnd() * 512, y = rnd() * 512, r = 14 + rnd() * 52;
        const v = 112 + rnd() * 32;
        for (const ox of [-512, 0, 512]) for (const oy of [-512, 0, 512]) {
          const g = c.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
          g.addColorStop(0, `rgba(${v},${v},${v},0.20)`);
          g.addColorStop(1, 'rgba(128,128,128,0)');
          c.fillStyle = g; c.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
        }
      }
      // Pores at two scales: the old single sub-pixel scale vanished
      // under mip/anisotropy and left clay. Larger pits carry the
      // close-up, fine pits keep it from reading as orange peel.
      for (let i = 0; i < 2600; i++) {
        const x = rnd() * 512, y = rnd() * 512, r = 1.1 + rnd() * 2.3;
        c.fillStyle = `rgba(48,48,48,${0.32 + rnd() * 0.42})`;
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
        c.fillStyle = 'rgba(205,205,205,0.34)';
        c.beginPath(); c.arc(x + r * 0.72, y + r * 0.82, r * 0.78, 0, Math.PI * 2); c.fill();
      }
      for (let i = 0; i < 5200; i++) {
        const x = rnd() * 512, y = rnd() * 512, r = 0.55 + rnd() * 1.1;
        c.fillStyle = `rgba(62,62,62,${0.2 + rnd() * 0.34})`;
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
      }
      // fine crease lines
      c.lineWidth = 0.9;
      for (let i = 0; i < 560; i++) {
        const x = rnd() * 512, y = rnd() * 512, a = rnd() * Math.PI, l = 6 + rnd() * 24;
        c.strokeStyle = `rgba(84,84,84,${0.16 + rnd() * 0.24})`;
        c.beginPath(); c.moveTo(x, y);
        c.quadraticCurveTo(x + Math.cos(a) * l * 0.5, y + Math.sin(a) * l * 0.5 + (rnd() - 0.5) * 4,
          x + Math.cos(a) * l, y + Math.sin(a) * l);
        c.stroke();
      }
    }));
  }
  return detailTexCache.get('skinBump');
}
function skinRoughTexture(): THREE.Texture | undefined {
  if (!detailTexCache.has('skinRough')) {
    detailTexCache.set('skinRough', detailCanvas(256, (c, rnd) => {
      c.fillStyle = '#cfcfcf'; c.fillRect(0, 0, 256, 256); // ~0.81 base
      for (let i = 0; i < 1100; i++) {
        const x = rnd() * 256, y = rnd() * 256, r = 4 + rnd() * 30;
        const v = 158 + Math.floor(rnd() * 78); // 0.62..0.92: living sheen variation, not uniform clay
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(${v},${v},${v},0.58)`);
        g.addColorStop(1, 'rgba(207,207,207,0)');
        c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }));
  }
  return detailTexCache.get('skinRough');
}
/** Vertical strand alpha card (fringe/clumps/lashes) + hair bump source. */
function strandTexture(): THREE.Texture | undefined {
  if (!detailTexCache.has('strand')) {
    detailTexCache.set('strand', detailCanvas(256, (c, rnd) => {
      c.clearRect(0, 0, 256, 256);
      for (let i = 0; i < 110; i++) {
        const x = rnd() * 256, w = 0.7 + rnd() * 1.5;
        const top = -6, len = 150 + rnd() * 112, sway = (rnd() - 0.5) * 26;
        const v = 150 + Math.floor(rnd() * 105);
        const g = c.createLinearGradient(0, top, 0, top + len);
        g.addColorStop(0, `rgba(${v},${v},${v},0)`);
        g.addColorStop(0.22, `rgba(${v},${v},${v},0.85)`);
        g.addColorStop(0.75, `rgba(${v},${v},${v},0.7)`);
        g.addColorStop(1, `rgba(${v},${v},${v},0)`);
        c.strokeStyle = g; c.lineWidth = w; c.lineCap = 'round';
        c.beginPath(); c.moveTo(x, top);
        c.bezierCurveTo(x + sway * 0.3, len * 0.4, x + sway * 0.7, len * 0.75, x + sway, top + len);
        c.stroke();
      }
    }));
    const t = detailTexCache.get('strand');
    if (t) t.colorSpace = THREE.SRGBColorSpace;
  }
  return detailTexCache.get('strand');
}
/** Dense hair-card texture: solid alpha core fading at the card edges,
 *  hundreds of strands, tips feathered at varying lengths (canvas top =
 *  root, v=1; bottom = tip, v=0). Original procedural texture. */
function hairCardTexture(): THREE.Texture | undefined {
  if (!detailTexCache.has('hairCard')) {
    detailTexCache.set('hairCard', detailCanvas(256, (c, rnd) => {
      c.clearRect(0, 0, 256, 256);
      // alpha core: opaque centre, soft card edges
      const core = c.createLinearGradient(0, 0, 256, 0);
      core.addColorStop(0, 'rgba(210,210,210,0)');
      core.addColorStop(0.16, 'rgba(215,215,215,0.92)');
      core.addColorStop(0.5, 'rgba(225,225,225,0.98)');
      core.addColorStop(0.84, 'rgba(215,215,215,0.92)');
      core.addColorStop(1, 'rgba(210,210,210,0)');
      c.fillStyle = core;
      c.fillRect(0, 0, 256, 218);
      // feathered tip zone
      const tip = c.createLinearGradient(0, 190, 0, 256);
      tip.addColorStop(0, 'rgba(215,215,215,0.55)');
      tip.addColorStop(1, 'rgba(215,215,215,0)');
      c.fillStyle = tip;
      c.fillRect(14, 190, 228, 66);
      // strands: dark and light, root to varying tip lengths
      for (let i = 0; i < 340; i++) {
        const x = 6 + rnd() * 244;
        const edgeFade = Math.sin((x / 256) * Math.PI);
        const len = 205 + rnd() * 51;
        const sway = (rnd() - 0.5) * 14;
        const dark = rnd() > 0.42;
        const v = dark ? 70 + Math.floor(rnd() * 80) : 190 + Math.floor(rnd() * 65);
        const g = c.createLinearGradient(0, 0, 0, len);
        g.addColorStop(0, `rgba(${v},${v},${v},${0.5 + edgeFade * 0.5})`);
        g.addColorStop(0.82, `rgba(${v},${v},${v},${0.45 + edgeFade * 0.45})`);
        g.addColorStop(1, `rgba(${v},${v},${v},0)`);
        c.strokeStyle = g;
        c.lineWidth = 0.7 + rnd() * 1.6;
        c.lineCap = 'round';
        c.beginPath(); c.moveTo(x, -4);
        c.bezierCurveTo(x + sway * 0.3, len * 0.4, x + sway * 0.7, len * 0.75, x + sway, len);
        c.stroke();
      }
    }));
    const t = detailTexCache.get('hairCard');
    if (t) { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; }
  }
  return detailTexCache.get('hairCard');
}
function weaveBumpTexture(): THREE.Texture | undefined {
  if (!detailTexCache.has('weaveBump')) {
    detailTexCache.set('weaveBump', detailCanvas(256, (c, rnd) => {
      c.fillStyle = '#808080'; c.fillRect(0, 0, 256, 256);
      for (let y = 0; y < 256; y += 3) for (let x = 0; x < 256; x += 3) {
        const v = ((x + y) / 3) % 2 === 0 ? 150 + rnd() * 40 : 96 + rnd() * 36;
        c.fillStyle = `rgb(${v},${v},${v})`; c.fillRect(x, y, 3, 3);
      }
      for (let i = 0; i < 700; i++) { // fibre fuzz
        c.fillStyle = `rgba(${170 + rnd() * 60},${170 + rnd() * 60},${170 + rnd() * 60},0.35)`;
        c.fillRect(rnd() * 256, rnd() * 256, 2.4, 0.9);
      }
    }));
  }
  return detailTexCache.get('weaveBump');
}

const NOISE_GLSL = `
  float velHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float velNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(velHash(i), velHash(i + vec2(1, 0)), f.x),
               mix(velHash(i + vec2(0, 1)), velHash(i + vec2(1, 1)), f.x), f.y);
  }`;
/**
 * Rebuild a stock GLB material as MeshPhysicalMaterial with per-part
 * surface treatment: skin gets pore bump + roughness variation + a warm
 * fresnel SSS fake and mottling; hair gets strand bump, sheen and
 * alpha-to-coverage soft edges; eyes get a darkened iris + clearcoat;
 * cloth gets weave bump + sheen so the white tee stops blowing out flat.
 */
function upgradeGlbMaterial(src: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const physical = ['Skin', 'Mouth', 'Hair', 'HairUnder', 'HairTie', 'Eyes', 'Shirt', 'Pants', 'Blouse', 'Shoes', 'Shoe laces', 'Shoe sole', 'Teeth'].includes(src.name);
  const m: THREE.MeshStandardMaterial = physical
    ? new THREE.MeshPhysicalMaterial({
      name: src.name, map: src.map, normalMap: src.normalMap,
      roughnessMap: src.roughnessMap, color: src.color.clone(),
      roughness: src.roughness, metalness: src.metalness,
      transparent: src.transparent, alphaTest: src.alphaTest, side: src.side,
      vertexColors: src.vertexColors,
    })
    : src.clone();
  const pm = m as THREE.MeshPhysicalMaterial;
  // Solid-factor materials (prune folded near-solid textures into the base
  // colour: sculpted hair, suit cloth) have no map, so the noise shaders
  // below would reference an undeclared vMapUv. A 1x1 white map keeps the
  // varying alive without changing the colour.
  if (physical && !m.map) m.map = whiteTexShared();
  // Sharp close-ups at grazing angles: anisotropic filtering on the
  // baked maps (no blur-for-FPS; textures stay <=1024, LOD <=512).
  for (const t of [m.map, m.normalMap, m.roughnessMap])
    if (t && t.image && (t.image as { width?: number }).width! > 1) t.anisotropy = 8;
  const cloneTex = (t: THREE.Texture | undefined, rx: number, ry: number) => {
    if (!t) return undefined;
    // qa8h-final texture leak: every GLB attach (preset LOD switch
    // Low<->Medium+, distance LOD crossing) cloned ~14 detail textures
    // and teardownGlb only disposed the materials, orphaning the clones
    // on the GPU (+~28 textures per Low<->Medium cycle, measured).
    // Sources are module-cached singletons and repeats are fixed per
    // material, so cache the clones by source+repeat and share them
    // across attaches: bounded (~14), no re-upload on LOD switch, and
    // teardown must NOT dispose them (shared, like the GLB maps).
    const key = t.uuid + '|' + rx + '|' + ry;
    let c = detailCloneCache.get(key);
    if (!c) { c = t.clone(); c.repeat.set(rx, ry); c.needsUpdate = true;
      detailCloneCache.set(key, c); }
    return c;
  };
  switch (src.name) {
    case 'Skin': case 'Mouth': {
      m.roughness = 1.0;
      // Lower repeats than before: at 14/20 the pore/roughness detail
      // was sub-pixel on the face's share of the atlas, hence clay.
      m.roughnessMap = cloneTex(skinRoughTexture(), 8, 8) ?? m.roughnessMap;
      m.bumpMap = cloneTex(skinBumpTexture(), 11, 11) ?? null;
      m.bumpScale = src.name === 'Skin' ? 0.4 : 0.2;
      m.envMapIntensity = 0.17; // r10 close-up: env wash flattened face planes (Medium reflection)
      // Living skin needs a broad, broken specular response; the old
      // near-zero values flattened it, while clearcoat stays minimal
      // so it does not turn glossy/plastic under a studio key.
      pm.specularIntensity = 0.36; // r10: T-zone highlight separates nose/cheek from clay
      pm.clearcoat = 0.06; pm.clearcoatRoughness = 0.6;
      pm.sheen = 0.08; pm.sheenRoughness = 0.8;
      pm.sheenColor = new THREE.Color(0x8a6a58); // desaturated: warm sheen was orange fuzz on the jaw
      m.onBeforeCompile = sh => {
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vBindPos;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvBindPos=position;');
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>\nvarying vec3 vBindPos;\n${NOISE_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>
            {
              // Anatomical face shading in normalized bind space (crown
              // y=1, eyes y~.875 x~+-.051, mouth y~.81, chin y~.72): the
              // baked sculpt is smooth, so socket/nose/jaw planes must
              // come from albedo or the face reads as a clay mask.
              {
                vec3 bp = vBindPos;
                float face = smoothstep(0.66, 0.74, bp.y)
                  * smoothstep(0.10, 0.075, abs(bp.x))
                  * smoothstep(0.0, 0.02, bp.z);
                if (face > 0.003) {
                  float ax = abs(bp.x);
                  // hairline contact shadow, deeper at the temples,
                  // edge broken by noise so it is not a ruler line
                  float hl = smoothstep(0.905, 0.975, bp.y
                    + (velNoise(vec2(bp.x * 90.0, 3.7)) - 0.5) * 0.035);
                  diffuseColor.rgb *= 1.0 - face * hl * (0.13 + smoothstep(0.035, 0.07, ax) * 0.18); // r10 softer: hard band = bald-temple wedge
                  // eye sockets
                  float sock = exp(-(pow((ax - 0.051) / 0.026, 2.0)
                    + pow((bp.y - 0.878) / 0.020, 2.0)));
                  diffuseColor.rgb *= 1.0 - face * sock * 0.16; // r10: deep socket + white sclera = doll stare
                  // nose bridge highlight + side shadow
                  float bridge = exp(-pow(bp.x / 0.011, 2.0))
                    * smoothstep(0.80, 0.845, bp.y) * smoothstep(0.905, 0.875, bp.y);
                  diffuseColor.rgb *= 1.0 + face * bridge * 0.07;
                  float noseSide = exp(-pow((ax - 0.021) / 0.009, 2.0))
                    * smoothstep(0.795, 0.83, bp.y) * smoothstep(0.885, 0.855, bp.y);
                  diffuseColor.rgb *= 1.0 - face * noseSide * 0.10;
                  // cheek warmth + hollow under the cheekbone
                  float cheek = exp(-(pow((ax - 0.046) / 0.024, 2.0)
                    + pow((bp.y - 0.832) / 0.022, 2.0)));
                  diffuseColor.rgb = mix(diffuseColor.rgb,
                    diffuseColor.rgb * vec3(1.03, 0.97, 0.95), face * cheek * 0.65);
                  float hollow = exp(-(pow((ax - 0.052) / 0.026, 2.0)
                    + pow((bp.y - 0.798) / 0.020, 2.0)));
                  diffuseColor.rgb *= 1.0 - face * hollow * 0.035; // r10: user hollow-cheek tell, halved
                  // jaw shadow + under-chin falloff into the neck
                  float jaw = smoothstep(0.775, 0.72, bp.y)
                    * smoothstep(0.018, 0.05, ax);
                  diffuseColor.rgb *= 1.0 - face * jaw * 0.15; // r10: gaunt jaw shading softened
                  // lip definition (mouth y~.81): pale flat lips read pointy/grey
                  float lip = exp(-pow((bp.y - 0.812) / 0.009, 2.0)) * smoothstep(0.036, 0.014, ax);
                  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.05, 0.76, 0.74), face * lip * 0.38);
                  float lipLine = exp(-pow((bp.y - 0.810) / 0.0026, 2.0)) * smoothstep(0.03, 0.01, ax);
                  diffuseColor.rgb *= 1.0 - face * lipLine * 0.16;
                }
                // neck shadow under the jaw (all around, not just face)
                float neck = smoothstep(0.74, 0.66, bp.y)
                  * smoothstep(0.58, 0.66, bp.y)
                  * smoothstep(0.09, 0.05, abs(bp.x));
                diffuseColor.rgb *= 1.0 - neck * 0.16;
                // r6: the old 1.18 saturation boost + blue cut turned the
                // atlas clay-orange at sunset/noon alike. Slight desat and
                // a neutral balance keep chroma without the tangerine cast.
                float lum = dot(diffuseColor.rgb, vec3(0.35, 0.45, 0.2));
                diffuseColor.rgb = mix(vec3(lum), diffuseColor.rgb, 0.94) * vec3(0.985, 0.985, 1.0);
              }
              // Frequencies account for the face occupying only part
              // of the skin atlas; multi-scale variation (large tone,
              // capillary warmth, pore speckle) replaces uniform clay.
              float mottle = velNoise(vMapUv * 150.0) * 0.5
                + velNoise(vMapUv * 520.0) * 0.32
                + velNoise(vMapUv * 1180.0) * 0.18;
              float blood = velNoise(vMapUv * 78.0 + 7.3);
              ${src.name === 'Mouth' ? 'diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.07, 0.83, 0.85), 0.42); // muted lip, not painted red' : ''}
              float pore = velNoise(vMapUv * 1750.0 + 3.1);
              float porePit = smoothstep(0.72, 0.94, pore);
              diffuseColor.rgb *= 0.94 + mottle * 0.11; // r10: narrower range, blotch read as dirt at portrait distance
              diffuseColor.rgb *= 0.988 + pore * 0.026 - porePit * 0.03;
              diffuseColor.rgb = mix(diffuseColor.rgb,
                diffuseColor.rgb * vec3(1.04, 0.96, 0.93), smoothstep(0.48, 0.86, blood) * 0.26); // r4 pale flat face in noon crop
              // faint cool shadow mottling breaks the uniform clay tone
              diffuseColor.rgb = mix(diffuseColor.rgb,
                diffuseColor.rgb * vec3(0.93, 0.96, 1.03),
                smoothstep(0.6, 0.92, velNoise(vMapUv * 62.0 + 19.0)) * 0.2);
            }`)
          .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
            {
              float fres = pow(1.0 - abs(dot(geometryNormal, geometryViewDir)), 2.6);
              reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.38, 0.16, 0.1) * fres * 0.12; // SSS hint, not orange rim
            }`);
      };
      m.customProgramCacheKey = () => src.name === 'Mouth' ? 'vel-mouth3' : 'vel-skin3';
      break;
    }
    case 'Hair': {
      // Cross-ribbon locks (iteration 7, baked in the GLB): two ribbons
      // crossing around each guide-curve spine, strand-bundle atlas
      // (4 variants x 7 bundles) with real alpha gaps between bundles.
      // MASK + alpha-to-coverage + depthWrite is the sorting strategy:
      // opaque-queue depth resolves lock overlap per fragment, so no
      // transparent sorting artifacts; cutoff 0.28 keeps bundle gaps
      // open instead of merging locks into a helmet slab (the old
      // 0.12 cutoff + smoothstep(0.02, 0.27) remap filled every gap).
      m.roughness = 0.68; // r10: matte black shell -> strand sheen can separate locks
      m.bumpMap = cloneTex(strandTexture(), 2, 1.5) ?? null;
      m.bumpScale = 0.09;
      m.alphaTest = src.map ? 0.2 : 0; // r41 0.3 cut bundle gaps into fringe teeth at 1920 close-up
      m.alphaToCoverage = true;
      m.depthWrite = true;
      m.transparent = false;
      if (m.map) m.map.anisotropy = 8;
      // More env/sheen separation for crown/back, but anisotropy is
      // reduced: at 0.45 it blew whole Vy crown locks to white patches.
      m.envMapIntensity = 0.2; // r7 crown sheen read as polished bowl cap; r10 portrait was black shell, mid value
      pm.sheen = 0.26; pm.sheenRoughness = 0.52;
      pm.sheenColor = new THREE.Color(0x5a3f2a);
      pm.specularIntensity = 0.2;
      pm.anisotropy = 0.16; // r10 shaft highlight band, below r7 white-patch level
      // Secondary hair motion: tips lag/sway in the vertex shader
      // (locks are rigidly skinned to Head, so without this the hair
      // is glued to the skull during gait/turns).
      const hairU = {
        uHairTime: { value: 0 },
        uHairSway: { value: new THREE.Vector2(0, 0) },
      };
      m.userData.hairU = hairU;
      m.onBeforeCompile = sh => {
        sh.uniforms.uHairTime = hairU.uHairTime;
        sh.uniforms.uHairSway = hairU.uHairSway;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>',
            '#include <common>\nuniform float uHairTime;\nuniform vec2 uHairSway;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            {
              float tipW = pow(clamp(1.0 - uv.y, 0.0, 1.0), 2.0);
              transformed.x += (uHairSway.x
                + sin(uHairTime * 7.0 + position.y * 22.0) * 0.0016) * tipW;
              transformed.z += uHairSway.y * tipW;
            }`);
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>\n${NOISE_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>
            {
              // card UVs (shipped glTF): v=1 root -> v=0 tip; u spans one
              // atlas variant (4 across), so fract(u*4) is bundle space.
              float bu = fract(vMapUv.x * 4.0);
              float strand = velNoise(vec2(bu * 64.0, vMapUv.y * 4.0));
              float clump = velNoise(vec2(bu * 6.0, vMapUv.y * 2.5));
              float rootShade = 0.74 + 0.26 * smoothstep(1.0, 0.55, vMapUv.y); // r7 deeper root = crown volume, not cap; r10 crown was black cap
              float shaft = smoothstep(0.3, 0.58, vMapUv.y)
                * smoothstep(0.94, 0.66, vMapUv.y);
              diffuseColor.rgb *= (${(1 - (GLB_ACCESSORY_FIT.hair.strandAmp + GLB_ACCESSORY_FIT.hair.clumpAmp) / 2).toFixed(2)} + strand * ${GLB_ACCESSORY_FIT.hair.strandAmp} + clump * ${GLB_ACCESSORY_FIT.hair.clumpAmp}) // r41 swing 0.56->0.36: crown read as woven planks in the 1920 close-up
                * rootShade;
              diffuseColor.rgb += diffuseColor.rgb * vec3(0.22, 0.13, 0.06)
                * shaft * strand * strand;
              // soften only the bundle edge for alpha-to-coverage;
              // gaps (alpha ~0) stay discarded at the 0.28 cutoff
              diffuseColor.a = smoothstep(0.12, 0.55, diffuseColor.a); // r10 wider A2C feather, less sawtooth fringe
              // Hairline breakup: erode alpha near the root (v=1) by
              // bundle noise so the fringe edge scallops into the
              // HairUnder shadow instead of ending on one straight
              // ruler line across the forehead. Tips break up too.
              // r4 1920 crop: erosion floor 0.1/0.12 thinned locks into
              // separated ropes and a sawtooth bowl fringe. Raise the
              // floor + halve the noise swing: locks keep body, fringe
              // still scallops instead of a ruler line.
              float rootErode = smoothstep(1.0, 0.76,
                vMapUv.y + (clump - 0.5) * 0.36 + (strand - 0.5) * 0.14); // r53 wider swing: fringe edge was one straight ruler line across the forehead at 1920 (floors unchanged, locks keep body)
              float tipErode = smoothstep(0.0, 0.3, // r44 wider clump swing: long-hair hem was one straight curtain edge at 1920 (back view = gameplay view); varied tip lengths, floor unchanged so locks keep body
                vMapUv.y + (clump - 0.5) * 0.50 + (strand - 0.5) * 0.26); // r55 wider tip swing: hem lengths still one curtain line (hero-female-back)
              // r55 pow curve: linear erosion bottomed at alpha .58,
              // above the .2 cutoff, so fringe/hem never actually
              // broke up — straight slab edges at 1920 (hero-female).
              // Mid-lock (erode 1) untouched; only root/tip rows thin
              // into alpha-to-coverage breakup.
              float erodeK = mix(${GLB_ACCESSORY_FIT.hair.rootFloor}, 1.0, rootErode)
                * mix(${GLB_ACCESSORY_FIT.hair.tipFloor}, 1.0, tipErode);
              diffuseColor.a *= pow(erodeK, 2.2);
            }`);
      };
      m.customProgramCacheKey = () => 'vel-hair13'; // r55 pow erosion breakup
      break;
    }
    case 'HairUnder': {
      // Tight scalp-shadow underlay with painted flow streaks
      // (iteration 7): no dome volume -- locks carry the silhouette,
      // gaps between them shade as hair shadow, never skin or a
      // helmet rim. Matte, vertex colours darken the hairline edge.
      m.roughness = 0.8; // r7 underlay matte: sheen dome showed through gaps as helmet
      m.bumpMap = cloneTex(strandTexture(), 14, 4) ?? null;
      m.bumpScale = 0.22;
      if (m.map) m.map.anisotropy = 8;
      m.envMapIntensity = 0.14;
      pm.sheen = 0.22; pm.sheenRoughness = 0.6;
      pm.sheenColor = new THREE.Color(0x4a3424);
      pm.specularIntensity = 0.16;
      break;
    }
    case 'Eyes': {
      // r6 grey sclera: env .55 + full clearcoat laid a sky-blue film
      // over the whole eyeball. The painted catchlight carries the wet
      // read now; env/specular only edge it.
      m.roughness = 0.09; // r10 wet cornea glint, painted catchlight alone = doll
      m.envMapIntensity = 0.16;
      pm.clearcoat = 0.5; pm.clearcoatRoughness = 0.08;
      pm.specularIntensity = 0.55;
      // The stock dark-brown iris texture is already near-black in linear
      // space; darkening it further (previous shader) made doll-black
      // eyes with no iris/catchlight. Rebuild the iris in shader from
      // the atlas geometry instead: the two iris discs sit at known UV
      // centres (measured from the CC0 eye texture), radius ~0.115 UV.
      // Warm brown with radial striations, darker limbal ring, black
      // pupil and a painted catchlight; sclera keeps its veins, warmed
      // and slightly dimmed so it never reads as white plastic.
      m.onBeforeCompile = sh => {
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>\n${NOISE_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>
            {
              // glTF UV origin is image top-left (flipY=false)
              vec2 c1 = vec2(0.288, 0.709);
              vec2 c2 = vec2(0.704, 0.297);
              float d1 = distance(vMapUv, c1);
              float d2 = distance(vMapUv, c2);
              vec2 ctr = (d1 < d2 ? c1 : c2) + vec2(0.0, 0.03);
              float d = min(d1, d2);
              vec2 rel = vMapUv - ctr;
              float ang = atan(rel.y, rel.x);
              // Rendered iris is shrunk well inside the texture disc:
              // the stock iris fills the whole eye opening (doll read);
              // adult eyes show sclera above/below the iris.
              float iris = smoothstep(0.093, 0.083, d); // larger iris: less grey-white ring
              float pupil = smoothstep(0.036, 0.027, d); // r10 smaller pupil, iris colour visible
              float limbal = smoothstep(0.05, 0.09, d);
              float striae = velNoise(vec2(ang * 14.0, d * 60.0)) * 0.6
                + velNoise(vec2(ang * 38.0 + 9.0, d * 130.0)) * 0.4;
              vec3 irisCol = mix(vec3(0.21, 0.115, 0.055), vec3(0.055, 0.03, 0.016), // r10 warm brown, not black dot
                clamp(limbal * 0.85 + (1.0 - striae) * 0.35, 0.0, 1.0));
              irisCol *= 0.9 + striae * 0.55; // warm brown reads, not a black dot
              // sclera rebuilt too (texture is dark where the shrunk
              // iris no longer covers): warm off-white, dimmer at edges
              // warm off-white (linear ~.62/.57/.5), veined + pinked at
              // the rim: the old .375/.35/.32 was mid-grey in sRGB.
              vec3 sclera = vec3(0.62, 0.57, 0.5)
                * (0.76 + 0.24 * smoothstep(0.2, 0.09, d));
              sclera *= 0.95 + velNoise(vMapUv * 240.0 + 4.0) * 0.09;
              sclera = mix(sclera, vec3(0.46, 0.31, 0.27),
                smoothstep(0.1, 0.17, d) * smoothstep(0.24, 0.17, d) * 0.2); // r10 pink rim read as sore/red eye
              sclera *= vec3(0.8, 0.78, 0.76); // r10 dimmer sclera: bright white ring = doll marble
              vec3 eyeCol = mix(sclera, irisCol, iris);
              eyeCol = mix(eyeCol, vec3(0.006, 0.005, 0.004), pupil);
              // Upper-lid shadow + lid margin (glTF v grows downward, so
              // rel.y < 0 is up): the lid must cover the top of the iris
              // or the eye stares like a doll marble.
              float lidShadow = smoothstep(-0.01, -0.085, rel.y);
              eyeCol *= 1.0 - lidShadow * 0.27; // lid shade, not a grey band
              float lidLine = exp(-pow((rel.y + 0.062) / 0.012, 2.0))
                * smoothstep(0.13, 0.05, abs(rel.x));
              eyeCol = mix(eyeCol, vec3(0.13, 0.07, 0.055), lidLine * 0.55); // r10 defined upper lid margin
              // lower lid waterline sheen + faint inner-corner warmth
              float water = exp(-pow((rel.y - 0.055) / 0.01, 2.0))
                * smoothstep(0.11, 0.04, abs(rel.x));
              eyeCol += vec3(0.06, 0.045, 0.04) * water;
              float catch1 = exp(-pow(distance(vMapUv, ctr + vec2(-0.017, -0.024)) / 0.0085, 2.0));
              float catch2 = exp(-pow(distance(vMapUv, ctr + vec2(0.015, 0.02)) / 0.007, 2.0));
              eyeCol += vec3(0.9, 0.93, 0.95) * catch1 * iris * 0.65; // r10 smaller/softer painted catchlight
              eyeCol += vec3(0.55, 0.52, 0.48) * catch2 * iris * 0.15; // warm-neutral, not sky blue
              diffuseColor.rgb = eyeCol;
            }`);
      };
      m.customProgramCacheKey = () => 'vel-eyes2';
      break;
    }
    case 'Shirt': case 'Pants': case 'Blouse': {
      m.side = THREE.DoubleSide; // hem/collar folds must not see through
      m.roughness = 0.97;
      m.bumpMap = cloneTex(weaveBumpTexture(), 5, 5) ?? null;
      m.bumpScale = 0.12;
      if (m.normalMap) { const ns = src.name === 'Shirt' ? 0.3 : src.name === 'Blouse' ? 0.22 : 0.18; m.normalScale.set(ns, ns); } // r10 facet triangles on chest
      m.envMapIntensity = 0.09; // r10 white tee/blouse blowout vs skin
      pm.sheen = src.name === 'Blouse' ? 0.32 : src.name === 'Shirt' ? 0.24 : 0.12;
      pm.sheenRoughness = src.name === 'Blouse' ? 0.5 : 0.75;
      pm.sheenColor = new THREE.Color(0xcfc8bc);
      pm.specularIntensity = src.name === 'Blouse' ? 0.24 : src.name === 'Shirt' ? 0.14 : 0.06;
      m.onBeforeCompile = sh => {
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>\n${NOISE_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>
            {
              float grain = velNoise(vMapUv * 260.0) * 0.55 + velNoise(vMapUv * 64.0) * 0.45;
              // low-frequency anisotropic drape variation so large flat
              // garment panels (suit blazer/trousers) stop reading as
              // moulded plastic even where the mesh has no fold geometry
              // r4: y-freq 8/22 stretched noise into horizontal bands
              // across the shirt/pants (1920 crop); near-isotropic drape
              // breaks the banding while keeping panel variation.
              float drape = velNoise(vec2(vMapUv.x * 27.0, vMapUv.y * 27.0)) * 0.6
                + velNoise(vec2(vMapUv.x * 11.0 + 4.7, vMapUv.y * 15.0)) * 0.4;
              // vertical fold streaks + stronger range: flat panels were
              // the clay read on the white shirt / dark trousers
              float folds = velNoise(vec2(vMapUv.x * 72.0, vMapUv.y * 17.0)); // r4 broken folds, not long stripes
              diffuseColor.rgb *= 0.92 + grain * 0.05 + drape * 0.06
                + folds * 0.04; // r10 dirty grey blotches on white shirt
            }`);
      };
      m.customProgramCacheKey = () => 'vel-cloth';
      break;
    }
    case 'Shoes': {
      m.side = THREE.DoubleSide; // shoe opening interior
      m.roughness = 0.88;
      m.bumpMap = cloneTex(weaveBumpTexture(), 5, 5) ?? null;
      m.bumpScale = 0.14;
      m.envMapIntensity = 0.12;
      pm.sheen = 0.2; pm.sheenRoughness = 0.8;
      // scuff/grain breakup so white shoes stop reading as clay blocks
      m.onBeforeCompile = sh => {
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>\n${NOISE_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>
            {
              float scuff = velNoise(vMapUv * 120.0) * 0.6
                + velNoise(vMapUv * 26.0 + 5.0) * 0.4;
              diffuseColor.rgb *= 0.86 + scuff * 0.16;
            }`);
      };
      m.customProgramCacheKey = () => 'vel-shoe';
      break;
    }
    case 'Shoe laces': {
      m.roughness = 0.95; m.envMapIntensity = 0.08;
      m.color.multiplyScalar(0.72); // laces were near-black stripes on clay
      break;
    }
    case 'Shoe sole': {
      m.roughness = 0.98; m.envMapIntensity = 0.05;
      m.bumpMap = cloneTex(weaveBumpTexture(), 8, 8) ?? null;
      m.bumpScale = 0.2;
      break;
    }
    case 'Teeth': {
      m.roughness = 0.35; m.envMapIntensity = 0.25;
      pm.clearcoat = 0.4; pm.clearcoatRoughness = 0.4;
      break;
    }
    case 'Eyebrows': {
      // softer, less painted-on brows
      m.roughness = 1; m.alphaTest = 0.15; m.depthWrite = false; // r10 thinner brow strokes
      m.transparent = true; m.opacity = 1.0; // r4 brows washed out at gameplay distance
      m.envMapIntensity = 0.1;
      break;
    }
    case 'Eyelashes': {
      // stock lashes are doll-thick; cut the sparse fringe of the card
      m.roughness = 0.85; m.alphaTest = 0.5; m.depthWrite = false; // r10 spiky orange lower-lash fringe cut
      m.transparent = true; m.opacity = 1.0; // r4 lash line definition
      m.envMapIntensity = 0.1;
      break;
    }
    case 'Skin details': {
      // makeup overlay (coral lipstick/blush on Vy): mute + fade it so
      // lips read as lips, not glossy coral plastic
      m.roughness = 0.92; m.depthWrite = false;
      m.transparent = true; m.opacity = 0.34; // r10 coral makeup overlay muted further
      m.color.setRGB(0.9, 0.86, 0.86);
      m.polygonOffset = true; m.polygonOffsetFactor = -2;
      m.envMapIntensity = 0.08;
      break;
    }
    default:
      m.envMapIntensity = 0.2;
  }
  return m;
}

// ------------------------------------------------- GLB geometry surgery
// The shipped GLBs are meshopt+quantized: POSITION is normalized int16
// (values in [-1,1] after shader dequantization, anisotropic world scale
// baked into the inverse bind matrices) and several primitives (male
// hair, female suit/shoes) carry no TEXCOORD_0 at all — which is why
// their weave/strand shaders sampled a constant and rendered as flat
// plastic. On attach we clone those geometries, convert positions/
// normals to float (same normalized space, so skinning is unchanged),
// synthesize cylindrical UVs where missing, and restyle the hair:
// female blunt bob -> tapered, wavy, side-swept fringe exposing the
// brows; male sculpted locks -> smoothed so they stop reading as rope.
// All of this is original procedural work on the CC0 asset; the shared
// cached geometry is never mutated and clones are disposed on teardown.
const _lifeEuler = new THREE.Euler();
const _lifeQuat = new THREE.Quaternion();
// Temps for aimBone() (locomotion/air pose correction, no per-frame alloc).
const _aimA = new THREE.Vector3(), _aimB = new THREE.Vector3();
const _aimQ = new THREE.Quaternion(), _aimQ2 = new THREE.Quaternion();
const _beltQ = new THREE.Quaternion(), _beltQ2 = new THREE.Quaternion();
const _pitchDir = new THREE.Vector3();
const sstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
function floatAttr(attr: THREE.BufferAttribute, itemSize: number): Float32Array {
  const out = new Float32Array(attr.count * itemSize);
  let maxAbs = 0;
  for (let i = 0; i < attr.count; i++) {
    for (let k = 0; k < itemSize; k++) {
      const v = attr.getComponent(i, k);
      out[i * itemSize + k] = v;
      if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
    }
  }
  // normalized integer attribute: shader divides by the type max
  if (attr.normalized && maxAbs > 2) {
    const s = 1 / (itemSize === 3 && maxAbs > 1000 ? 32767 : 127);
    for (let i = 0; i < out.length; i++) out[i] *= s;
  }
  return out;
}
/** Hero sculpt/hair/garment shaping is baked into the GLB at build time
 * (tools/character/blender_hero.py); runtime geometry work is only UV
 * synthesis for primitives that ship without UVs, so weave/strand
 * shaders have a real varying to sample. Returns null when untouched. */
function processGlbGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry | null {
  if (src.attributes.uv) return null;
  const geo = src.clone();
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const pos = floatAttr(posAttr, 3);
  const uv = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    uv[i * 2] = Math.atan2(x, z) / (Math.PI * 2) + 0.5;
    uv[i * 2 + 1] = (y + 1) * 0.75;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------- materials
function mat(color: string, roughness = 0.9, opts: {
  metal?: number; tex?: TexKind; repeat?: number; desat?: number; dl?: number; vcol?: boolean;
} = {}): THREE.MeshStandardMaterial {
  const col = new THREE.Color(color);
  col.offsetHSL(0, -(opts.desat ?? 0.04), opts.dl ?? -0.01);
  const params: THREE.MeshStandardMaterialParameters = {
    color: col, roughness, metalness: opts.metal ?? 0, vertexColors: !!opts.vcol,
  };
  if (opts.tex) {
    const t = getTex(opts.tex, opts.repeat ?? 3);
    if (t) {
      params.map = t; params.bumpMap = t;
      params.bumpScale = opts.tex === 'skin' ? 0.25 : opts.tex === 'hair' ? 0.7 : 0.4;
      // three r180 bump is derivative-based; these values are subtle in
      // practice because the maps themselves are low contrast.
    }
  }
  return new THREE.MeshStandardMaterial(params);
}
function shade(color: string, dl: number, ds = 0): string {
  const c = new THREE.Color(color); c.offsetHSL(0, ds, dl);
  return `#${c.getHexString()}`;
}
const clamp = THREE.MathUtils.clamp;
const gauss = (x: number, w: number) => Math.exp(-(x * x) / (w * w));

// ---------------------------------------------------------------- geometry
type V3 = [number, number, number];

/** One profile ring of a loft. y along the limb/body axis, rx/rz half-extents. */
interface Ring { y: number; rx: number; rz: number; cx?: number; cz?: number }
interface LoftOpts {
  seg?: number;          // radial segments
  rows?: number;         // sampled rows (default from height)
  exp?: number;          // superellipse exponent: 2 ellipse, >2 flatter faces
  capTop?: boolean; capBottom?: boolean;
  uvRep?: number;
  /** displacement + baked shade; a=angle (0 = +Z front), returns [dx,dz,shade] */
  disp?: (a: number, y: number, x: number, z: number) => [number, number, number, number?];
}
function sampleRing(rings: Ring[], y: number): Required<Ring> {
  const n = rings.length;
  if (y <= rings[0].y) { const r = rings[0]; return { y, rx: r.rx, rz: r.rz, cx: r.cx ?? 0, cz: r.cz ?? 0 }; }
  if (y >= rings[n - 1].y) { const r = rings[n - 1]; return { y, rx: r.rx, rz: r.rz, cx: r.cx ?? 0, cz: r.cz ?? 0 }; }
  let i = 0;
  while (i < n - 2 && rings[i + 1].y < y) i++;
  const p1 = rings[i], p2 = rings[i + 1];
  const p0 = rings[Math.max(0, i - 1)], p3 = rings[Math.min(n - 1, i + 2)];
  const t = (y - p1.y) / (p2.y - p1.y), t2 = t * t, t3 = t2 * t;
  const cr = (a: number, b: number, cc: number, d: number) =>
    0.5 * ((2 * b) + (-a + cc) * t + (2 * a - 5 * b + 4 * cc - d) * t2 + (-a + 3 * b - 3 * cc + d) * t3);
  const g = (r: Ring, k: 'rx' | 'rz' | 'cx' | 'cz') => r[k] ?? 0;
  return {
    y,
    rx: Math.max(0.001, cr(g(p0, 'rx'), g(p1, 'rx'), g(p2, 'rx'), g(p3, 'rx'))),
    rz: Math.max(0.001, cr(g(p0, 'rz'), g(p1, 'rz'), g(p2, 'rz'), g(p3, 'rz'))),
    cx: cr(g(p0, 'cx'), g(p1, 'cx'), g(p2, 'cx'), g(p3, 'cx')),
    cz: cr(g(p0, 'cz'), g(p1, 'cz'), g(p2, 'cz'), g(p3, 'cz')),
  };
}
/**
 * Smooth lofted surface from profile rings (sorted by y ascending).
 * Angle a: 0 faces +Z (front), +a turns toward +X.
 */
function loft(rings: Ring[], opts: LoftOpts = {}): THREE.BufferGeometry {
  const seg = opts.seg ?? 28;
  const y0 = rings[0].y, y1 = rings[rings.length - 1].y;
  const rows = opts.rows ?? Math.max(6, Math.round((y1 - y0) * 36));
  const e = 2 / (opts.exp ?? 2);
  const uvRep = opts.uvRep ?? 2.2;
  const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const y = y0 + (y1 - y0) * (r / rows);
    const ring = sampleRing(rings, y);
    for (let s = 0; s <= seg; s++) {
      const a = (s / seg) * Math.PI * 2;
      const dx = Math.sin(a), dz = Math.cos(a);
      let x = ring.cx + ring.rx * Math.sign(dx) * Math.pow(Math.abs(dx), e);
      let z = ring.cz + ring.rz * Math.sign(dz) * Math.pow(Math.abs(dz), e);
      let sh = 1, dy = 0;
      if (opts.disp) {
        const d = opts.disp(a, y, x, z);
        x += d[0]; z += d[1]; sh = d[2]; dy = d[3] ?? 0;
      }
      pos.push(x, y + dy, z);
      uv.push((s / seg) * uvRep, y * uvRep);
      col.push(sh, sh, sh);
    }
  }
  const stride = seg + 1;
  for (let r = 0; r < rows; r++) for (let s = 0; s < seg; s++) {
    const i = r * stride + s;
    idx.push(i, i + 1, i + stride, i + 1, i + stride + 1, i + stride);
  }
  const cap = (ring: Ring, top: boolean) => {
    const ci = pos.length / 3;
    pos.push(ring.cx ?? 0, ring.y, ring.cz ?? 0);
    uv.push(0.5, ring.y * uvRep); col.push(0.92, 0.92, 0.92);
    const base = top ? rows * stride : 0;
    for (let s = 0; s < seg; s++) {
      if (top) idx.push(base + s + 1, ci, base + s);
      else idx.push(base + s, ci, base + s + 1);
    }
  };
  if (opts.capBottom) cap(rings[0], false);
  if (opts.capTop) cap(rings[rings.length - 1], true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const nor = g.attributes.normal;
  for (let r = 0; r <= rows; r++) {
    const i0 = r * stride, i1 = r * stride + seg;
    const nx = nor.getX(i0) + nor.getX(i1), ny = nor.getY(i0) + nor.getY(i1), nz = nor.getZ(i0) + nor.getZ(i1);
    const il = 1 / (Math.hypot(nx, ny, nz) || 1);
    nor.setXYZ(i0, nx * il, ny * il, nz * il);
    nor.setXYZ(i1, nx * il, ny * il, nz * il);
  }
  return g;
}

/** Tapered tube along a curve (fingers, thumb, ponytail). Radius profile fn of t. */
function taperTube(points: V3[], radius: (t: number) => number, seg = 10, flat = 1): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const rows = Math.max(6, points.length * 5);
  const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
  const frames = curve.computeFrenetFrames(rows, false);
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const p = curve.getPointAt(t);
    const N = frames.normals[r], B = frames.binormals[r];
    const rad = radius(t);
    for (let s = 0; s <= seg; s++) {
      const a = (s / seg) * Math.PI * 2;
      const ox = Math.cos(a) * rad, oy = Math.sin(a) * rad * flat;
      pos.push(p.x + N.x * ox + B.x * oy, p.y + N.y * ox + B.y * oy, p.z + N.z * ox + B.z * oy);
      uv.push(s / seg, t * 2); col.push(1, 1, 1);
    }
  }
  const stride = seg + 1;
  for (let r = 0; r < rows; r++) for (let s = 0; s < seg; s++) {
    const i = r * stride + s;
    idx.push(i, i + 1, i + stride, i + 1, i + stride + 1, i + stride);
  }
  // rounded-ish end caps: centre points pushed along the tangent
  const capEnd = (t: number, dir: number) => {
    const p = curve.getPointAt(t), tan = curve.getTangentAt(t);
    const ci = pos.length / 3;
    pos.push(p.x + tan.x * radius(t) * dir, p.y + tan.y * radius(t) * dir, p.z + tan.z * radius(t) * dir);
    uv.push(0.5, t * 2); col.push(1, 1, 1);
    const base = t === 0 ? 0 : rows * stride;
    for (let s = 0; s < seg; s++) {
      if (dir > 0) idx.push(base + s + 1, ci, base + s);
      else idx.push(base + s, ci, base + s + 1);
    }
  };
  capEnd(0, -1); capEnd(1, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Flat strap with thickness following a curve (backpack straps, brow).
 * `normals` gives the outward direction at each control point; width runs
 * perpendicular to it. Width may taper via widthFn(t).
 */
function ribbon(points: V3[], normals: V3[], width: number, thick: number,
  widthFn: (t: number) => number = () => 1, crown = 0): THREE.BufferGeometry { // r55 crown>0: padded centre ridge + edge shading (flat strap slab)
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const nCurve = new THREE.CatmullRomCurve3(normals.map(p => new THREE.Vector3(...p)));
  const rows = Math.max(10, points.length * 7);
  const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
  const samples: THREE.Vector3[][] = [];
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    let nor = nCurve.getPointAt(t).normalize();
    nor = nor.sub(tan.clone().multiplyScalar(nor.dot(tan))).normalize();
    const side = new THREE.Vector3().crossVectors(tan, nor).normalize();
    const w = width * widthFn(t) / 2;
    samples.push([
      p.clone().addScaledVector(side, -w).addScaledVector(nor, thick / 2),
      p.clone().addScaledVector(side, w).addScaledVector(nor, thick / 2),
      p.clone().addScaledVector(side, w).addScaledVector(nor, -thick / 2),
      p.clone().addScaledVector(side, -w).addScaledVector(nor, -thick / 2),
      p.clone().addScaledVector(nor, thick * (0.5 + crown)), // crown centre
    ]);
  }
  // one vertex strip per face: shared corners averaged normals around the
  // box section and turned straps black
  const faceShade = [0.80, 0.68, 0.50, 0.68]; // r55 edge/side falloff; only vcol materials read it
  for (let f = 0; f < 4; f++) {
    const f2 = (f + 1) % 4;
    const cols = f === 0 && crown > 0 ? [0, 4, 1] : [f, f2];
    const base = pos.length / 3;
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      cols.forEach((ci, k) => {
        const c = samples[r][ci];
        pos.push(c.x, c.y, c.z);
        const sh = ci === 4 ? 1.10 : faceShade[f];
        col.push(sh, sh, sh);
        uv.push(k / (cols.length - 1), t * 3);
      });
    }
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols.length - 1; k++) {
      const a = base + r * cols.length + k;
      idx.push(a, a + 1, a + cols.length, a + 1, a + cols.length + 1, a + cols.length);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Domed rectangular patch for painted features (eyes, lips). */
function patch(w: number, h: number, dome: number): THREE.BufferGeometry {
  const nx = 14, ny = 10;
  const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const u = i / nx, v = j / ny;
    const x = (u - 0.5) * w, y = (v - 0.5) * h;
    const z = dome * Math.max(0, 1 - Math.pow(x / (w / 2), 2) * 0.85 - Math.pow(y / (h / 2), 2) * 0.6);
    pos.push(x, y, z); uv.push(u, v); col.push(1, 1, 1);
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i;
    idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function put(parent: THREE.Object3D, mesh: THREE.Mesh, pos: V3, rot: V3 = [0, 0, 0], shadow = false): THREE.Mesh {
  mesh.position.set(...pos); mesh.rotation.set(...rot); mesh.castShadow = shadow;
  parent.add(mesh); return mesh;
}
function withColorAttr(g: THREE.BufferGeometry): THREE.BufferGeometry {
  // vertexColors materials render black on geometry without a color attribute
  const n = g.attributes.position.count;
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  return g;
}
function ell(parent: THREE.Object3D, radii: V3, m: THREE.Material, pos: V3, rot: V3 = [0, 0, 0], shadow = false): THREE.Mesh {
  const mesh = new THREE.Mesh(withColorAttr(new THREE.SphereGeometry(1, 16, 11)), m);
  mesh.scale.set(...radii);
  return put(parent, mesh, pos, rot, shadow);
}
function rbox(parent: THREE.Object3D, size: V3, radius: number, m: THREE.Material, pos: V3, rot: V3 = [0, 0, 0], shadow = false): THREE.Mesh {
  const seg = Math.max(...size) >= 0.05 ? 2 : 1;
  return put(parent, new THREE.Mesh(withColorAttr(new RoundedBoxGeometry(size[0], size[1], size[2], seg, radius)), m), pos, rot, shadow);
}
/** Thin stitched/seam line along points. */
function seam(parent: THREE.Object3D, points: V3[], r: number, m: THREE.Material): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const mesh = new THREE.Mesh(withColorAttr(new THREE.TubeGeometry(curve, 20, r, 5)), m);
  parent.add(mesh); return mesh;
}

// ---------------------------------------------------------------- pose
interface Pose {
  bodyX: number; bodyY: number; bodyRX: number; bodyRY: number; bodyRZ: number;
  hipsRY: number; hipsRZ: number;
  chestRX: number; chestRY: number; chestRZ: number;
  headRX: number; headRY: number; headRZ: number;
  armLX: number; armLY: number; armLZ: number; armRX: number; armRY: number; armRZ: number;
  foreLX: number; foreLZ: number; foreRX: number; foreRZ: number;
  handLX: number; handLY: number; handLZ: number; handRX: number; handRY: number; handRZ: number;
  legLX: number; legLZ: number; legRX: number; legRZ: number;
  shinLX: number; shinRX: number; footLX: number; footRX: number; footLY: number; footRY: number;
  breath: number;
}
const REST_POSE: Pose = {
  bodyX: 0, bodyY: 0, bodyRX: 0, bodyRY: 0, bodyRZ: 0,
  hipsRY: 0, hipsRZ: 0, chestRX: 0.015, chestRY: 0, chestRZ: 0,
  headRX: 0, headRY: 0, headRZ: 0,
  armLX: 0.03, armLY: 0.14, armLZ: -0.125, armRX: 0.03, armRY: -0.14, armRZ: 0.125,
  foreLX: -0.24, foreLZ: 0.03, foreRX: -0.21, foreRZ: -0.03,
  handLX: -0.05, handLY: 0, handLZ: 0, handRX: -0.05, handRY: 0, handRZ: 0,
  legLX: 0, legLZ: -0.025, legRX: 0, legRZ: 0.025,
  shinLX: 0.03, shinRX: 0.03, footLX: 0, footRX: 0, footLY: -0.05, footRY: 0.05,
  breath: 0,
};
function restPose(): Pose { return { ...REST_POSE }; }
// Damping rate per pose key (moving, still), precomputed once: the
// per-update loop used to Object.keys() the target pose and run four
// regexes per key (~42 keys) every frame on the procedural path.
const POSE_DAMP: [string, number, number][] = Object.keys(REST_POSE).map(key =>
  key === 'breath' ? [key, 30, 30]
  : /^(leg|shin|foot|bodyY)/.test(key) ? [key, 58, 16]
  : /^(arm|fore|hand)/.test(key) ? [key, 42, 14]
  : /^head/.test(key) ? [key, 16, 16]
  : [key, 30, 11]);

// Head profile (head-local: chin ~0.02, crown ~0.26, pivot at skull base).
const HEAD_RINGS: Ring[] = [
  { y: 0.008, rx: 0.026, rz: 0.034, cz: 0.014 },
  { y: 0.03, rx: 0.05, rz: 0.056, cz: 0.01 },
  { y: 0.054, rx: 0.06, rz: 0.062, cz: 0.005 },
  { y: 0.082, rx: 0.066, rz: 0.067, cz: 0.002 },
  { y: 0.11, rx: 0.071, rz: 0.071, cz: -0.001 },
  { y: 0.14, rx: 0.0725, rz: 0.072, cz: -0.004 },
  { y: 0.168, rx: 0.073, rz: 0.0735, cz: -0.007 },
  { y: 0.198, rx: 0.071, rz: 0.073, cz: -0.011 },
  { y: 0.224, rx: 0.064, rz: 0.069, cz: -0.013 },
  { y: 0.244, rx: 0.051, rz: 0.058, cz: -0.014 },
  { y: 0.258, rx: 0.034, rz: 0.042, cz: -0.014 },
  { y: 0.266, rx: 0.013, rz: 0.019, cz: -0.014 },
];
const HEAD_EXP = 2.02;
/** Front surface z of the base skull at (x,y), before feature displacement. */
function faceZ(x: number, y: number): number {
  const r = sampleRing(HEAD_RINGS, y);
  const t = clamp(Math.abs(x) / r.rx, 0, 1);
  return r.cz + r.rz * Math.pow(1 - Math.pow(t, HEAD_EXP), 1 / HEAD_EXP);
}


// ---------------------------------------------------------------- GLB asset
// Hero characters are real rigged/animated GLB assets (MakeHuman CC0 data via
// Ara 3D Gen, CMU mocap clips; see public/assets/character/LICENSE.md),
// loaded asynchronously per appearance variant. The procedural body above is
// the instant fallback while loading and if the asset fails; NPC crowds keep
// their own lightweight meshes and never load these. Two variants only:
// hairStyle 2 (ponytail) / 4 (bun) use the female asset, the rest the male
// asset — Appearance has no gender field, so hair style is the selector.
type CharVariant = 'minh' | 'vy';
function variantFor(a: Appearance): CharVariant {
  return a.hairStyle === 2 || a.hairStyle === 4 ? 'vy' : 'minh';
}
interface CharAsset {
  scene: THREE.Group; animations: THREE.AnimationClip[];
  clone: (source: THREE.Object3D) => THREE.Object3D;
}
const assetCache = new Map<string, Promise<CharAsset>>();
function loadCharAsset(variant: CharVariant, lod = false): Promise<CharAsset> {
  const key = lod ? `${variant}-lod` : variant;
  let hit = assetCache.get(key);
  if (!hit) {
    const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
    hit = (async () => {
      const [{ GLTFLoader }, { MeshoptDecoder }, { clone }] = await Promise.all([
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/libs/meshopt_decoder.module.js'),
        import('three/examples/jsm/utils/SkeletonUtils.js'),
      ]);
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const g = await loader.loadAsync(assetUrl(`${base}assets/character/${key}.glb`));
      return { scene: g.scene as THREE.Group, animations: g.animations, clone };
    })();
    // A failed load must not poison the cache for the next character.
    hit.catch(() => assetCache.delete(key));
    assetCache.set(key, hit);
  }
  return hit;
}
// Game anim -> GLB clip, root offset (metres) and playback rate. Offsets put
// the pelvis on the vehicle seat anchor contract (hips ~0.47 m above the
// group origin in drive/passenger, crown under the roofline) and centre the
// chair-sit / climb / swim clips, whose roots sit elsewhere.
const CLIP_MAP: Record<string, { clip: string; y?: number; z?: number }> = {
  idle: { clip: 'Idle' }, walk: { clip: 'Walk' }, run: { clip: 'Run' },
  sprint: { clip: 'Run' }, jump: { clip: 'Jump (in air)' }, fall: { clip: 'Fall' },
  wave: { clip: 'Wave' }, highfive: { clip: 'Cheer' }, dance: { clip: 'Dance (groove)' },
  // sit y 0, not -0.06: feet/toes measured -0.036/-0.068 m under
  // the floor at the old offset; hips ~0.56 puts the seat contact
  // on a standard chair cushion with soles flat.
  sit: { clip: 'Sit idle (chair)', y: 0.035, z: 0.5 },
  drive: { clip: 'Drive modern sports car', y: 0.15 },
  passenger: { clip: 'Sit (sports car passenger)', y: 0.15 },
  ride: { clip: 'Ride motorcycle', y: -0.1 },
  swim: { clip: 'Swim forward (front crawl)', y: 0.05 },
  phone: { clip: 'Phone call' }, carry: { clip: 'Carry walk' },
  // climb y -0.54, not -0.6: toe measured -0.084 m at cycle bottom.
  photo: { clip: 'Take a picture' }, climb: { clip: 'Climb ladder up', y: -0.5 },
  crouch: { clip: 'Crouch idle', y: 0.04 }, // toe was -0.05 m at y=0
};
// Gait cadence vs ground speed. The mocap clips have fixed stride
// geometry, so rate ∝ speed (the old speed/1.55, speed/4.1) gave a
// 192 spm shuffle at walk-label 2.6 m/s and 312 spm at sprint 8.2.
// Real gait lengthens stride and raises cadence only modestly; the
// life layer amplifies thigh/arm swing to lengthen the stride. The
// previous rates (walk 122 / run 168 / sprint 216 spm) left the
// stance foot skating forward at 15-32% of ground speed (skate p50
// 0.85/0.82/0.72, tests/loco-measure.mjs) — the glide read. These
// rates trade a little cadence for foot lock: walk 1.8 -> ~128 spm,
// run 4.6 -> ~189 spm, sprint 8.2 -> ~254 spm (step ~0.84/1.46/
// 1.93 m, all human for those speeds), with the thigh aim below
// lengthening stride the rest of the way. Measured after: skate p50
// walk 0.97/0.91, run 1.00/0.96, sprint 0.96/0.86.
const walkRate = (speed: number) => clamp(0.58 + speed * 0.3, 0.6, 1.32);
const runRate = (speed: number) => clamp(0.63 + speed * 0.107, 0.75, 1.52);
function clipRate(anim: string, speed: number): number {
  switch (anim) {
    case 'walk': return walkRate(speed);
    case 'run': case 'sprint': return runRate(speed);
    // Carry clip stride geometry is short (foot amp 0.84 m): the old
    // speed/1.3 capped at 1.5 skated 35% at 2.6 m/s and ~60% at the
    // 4.2 m/s carry cap, and the 0.18 floor marched in place at a
    // standstill. Rate for foot lock, near-freeze when standing.
    case 'carry': return clamp(speed / 1.18, 0.03, 2.6);
    case 'swim': return clamp(0.55 + speed * 0.22, 0.55, 1.5);
    case 'climb': return 0.9;
    default: return 1;
  }
}
// Measured clip cycle lengths (both GLB variants, seconds per full
// two-step cycle). Cadence/stride below are derived, never guessed:
// spm = 120 * rate / cycle, stride = speed / steps-per-second.
export const WALK_CYCLE_S = 1.042;
export const RUN_CYCLE_S = 0.708;
export function gaitCadenceSpm(speed: number): number {
  const w = locoTargetWeights(speed);
  const walkSpm = 120 * walkRate(speed) / WALK_CYCLE_S;
  const runSpm = 120 * runRate(speed) / RUN_CYCLE_S;
  const gait = w.walk + w.run;
  return gait < 1e-4 ? 0 : (walkSpm * w.walk + runSpm * w.run) / gait;
}
export function gaitStrideM(speed: number): number {
  const spm = gaitCadenceSpm(speed);
  return spm < 1e-4 ? 0 : speed / (spm / 60);
}
/** Idle/walk/run blend targets from speed alone. The anim label lags
 * physics (remote label, stop/start thresholds): forcing idle weight
 * from the label planted the feet while the body still moved, and
 * forcing gait from the label swung the legs at near-zero speed. */
export function locoTargetWeights(speed: number):
  { idle: number; walk: number; run: number } {
  const run = sstep(2.0, 3.3, speed);
  const idle = 1 - sstep(0.12, 0.9, speed);
  const walk = Math.max(0, 1 - run - idle);
  const sum = Math.max(1e-4, idle + walk + run);
  return { idle: idle / sum, walk: walk / sum, run: run / sum };
}
/** One damped blend step; same k for every weight keeps the sum at 1
 * and bounds the per-frame change (no threshold pop). */
export function stepLocoWeights(
  w: { idle: number; walk: number; run: number },
  speed: number, dt: number, snap = false): void {
  const t = locoTargetWeights(speed);
  const k = snap ? 1 : 1 - Math.exp(-dt * 6.5);
  w.idle += (t.idle - w.idle) * k;
  w.walk += (t.walk - w.walk) * k;
  w.run += (t.run - w.run) * k;
}
export function dampWeight(cur: number, target: number, dt: number,
  rate: number): number {
  return cur + (target - cur) * (1 - Math.exp(-dt * rate));
}
/** Gait phase for the additive layer, normalized to walk-clip phase.
 * Left-foot max-forward sits at walk phase 0.503 and run phase 0.619,
 * and the run clip is phase-locked at walkPhase + 0.116, so BOTH
 * clips strike at walk-equivalent 0.503 at every blend weight. The
 * old phi interpolated the offset by run weight and switched phase
 * source at walkW=0.02, jumping phi by 0.114 cycle (~41 deg) in one
 * frame: pelvis sway, toe roll and arm-bend modulation all snapped
 * mid-stride at ~3.3 m/s. */
export function gaitPhi(walkPhase: number, runPhase: number,
  walkW: number): number {
  const equiv = walkW > 0.02 ? walkPhase : runPhase - 0.116;
  return equiv - 0.503;
}
/** Natural air pose, per side: [upperPitch, upperOut, elbowBend,
 * foreOut]. Pitch <= 0 always (arms never reach forward — the zombie
 * read), out >= 0.37 (arms opened to the sides), elbow always bent. */
export function airArmPose(side: number, runK: number, fallK: number,
  longK: number): [number, number, number, number] {
  const asym = side > 0 ? 1 : 0.88;
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  const jump: [number, number, number, number] = [
    lerp(-0.02, -0.18 * asym, runK), lerp(0.58, 0.42 * asym, runK),
    0.68 * asym, 0.3 * asym];
  const fall: [number, number, number, number] = [
    -0.12, (0.78 + longK * 0.27) * asym, 0.62 * asym, 0.5 * asym];
  return jump.map((v, i) => lerp(v, fall[i], fallK)) as
    [number, number, number, number];
}
/** [thighPitch, kneeBend, thighOut] per side (L front, R trail). */
export function airLegPose(side: number, runK: number, fallK: number,
  scissor: number): [number, number, number] {
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  const jump: [number, number, number] = side > 0
    ? [lerp(0.45, 0.72, runK), lerp(1.05, 1.32, runK), 0.06]
    : [lerp(0.36, -0.3, runK), lerp(0.9, 0.3, runK), 0.07];
  const fall: [number, number, number] = side > 0
    ? [0.2 + scissor, 0.42, 0.09] : [0.04 - scissor, 0.3, 0.09];
  return jump.map((v, i) => lerp(v, fall[i], fallK)) as
    [number, number, number];
}
export { walkRate, runRate };
export function carryRate(speed: number): number {
  return clipRate('carry', speed);
}
/** Thigh-pitch amplification for stride lengthening, by speed/blend.
 * Measured skate (tests/loco-measure.mjs + r8 probe): the old flat
 * 1.12 + runW*0.28 overstrided (foot dragged backward) at slow walk
 * 1.0 m/s (skate p50 1.30 — clip stride is near-full while cadence
 * is low, so steps must shorten, k<1) and through the walk->run
 * blend 2.6-3.2 m/s (1.09-1.21 — run clip stride is already long
 * at low run cadence), while walk 1.8, run 4.6 and sprint needed
 * the full amplification. Vy's shorter legs skate 9-22% at the
 * same cadence and the right leg skates ~5-10% more than the left
 * at every speed, so both get extra stride. */
export function thighAmpK(speed: number, runW: number, sprintK: number,
  side: number, vy: boolean): number {
  // Base stride amplification (walk 1.12, full run/sprint on top);
  // the correction below withholds most of the run term until the
  // ground speed earns it, because the run clip's stride is already
  // long at low run cadence (blend overstride measured above). At
  // speed >= 5.2 the correction is just the +0.02 run base, so the
  // full base amplification applies where skate was measured.
  const thighK = 1.12 + runW * (0.28 + sprintK * 0.3);
  let k = thighK + runW * (0.02 - 0.28 * (1 - sstep(3.4, 5.2, speed)));
  // Slow walk: shorten the step toward the ground speed.
  k *= 0.74 + 0.26 * sstep(0.9, 1.8, speed);
  if (vy) k *= 1.1;
  if (side < 0) k *= 1.05;
  return k;
}
/** Seated lean for vehicle anims: [roll, pitch] radians. r38: the
 * bike leaned up to ~0.48 rad under a rider whose torso stayed
 * perfectly upright (turn lean was gated to the loco layer), so the
 * rider read as a chess piece glued to a tilting seat. Roll follows
 * the physics lean atan(v*yawRate/g) with the loco leanZ sign
 * convention (yawRate > 0 turning left -> roll < 0, top toward
 * local +x/left); cars get a third of it as cornering sway. Pitch is
 * inertial: braking (accel < 0) pitches the torso forward, throttle
 * presses it back. Pure so the sign/clamp contract is unit-tested. */
export function rideLeanAngles(yawRate: number, speed: number,
  accel: number, anim: string): [number, number] {
  const k = anim === 'ride' ? 1
    : anim === 'drive' || anim === 'passenger' ? 0.3 : 0;
  if (!k || !Number.isFinite(yawRate) || !Number.isFinite(speed)
    || !Number.isFinite(accel)) return [0, 0];
  const roll = clamp(-Math.atan2(Math.abs(speed) * yawRate, 9.81),
    -0.42, 0.42) * k;
  const pitch = clamp(-accel * 0.012, -0.055, 0.085) * k;
  return [roll, pitch];
}

// ---------------------------------------------------------------- character
export class Character {
  group = new THREE.Group();
  body = new THREE.Group();
  head = new THREE.Group();
  torso: THREE.Mesh;
  armL = new THREE.Group(); armR = new THREE.Group();
  legL = new THREE.Group(); legR = new THREE.Group();
  foreL = new THREE.Group(); foreR = new THREE.Group();
  shinL = new THREE.Group(); shinR = new THREE.Group();
  fsm = new AnimationStateMachine();
  phase = 0;
  appearance: Appearance;
  nameTag: THREE.Sprite;

  private hips = new THREE.Group();
  private chest = new THREE.Group();
  private handL = new THREE.Group(); private handR = new THREE.Group();
  private footL = new THREE.Group(); private footR = new THREE.Group();
  private eyeL: THREE.Mesh | null = null; private eyeR: THREE.Mesh | null = null;
  private pose: Pose = restPose();
  private poseTarget: Pose = restPose(); // reused target, reset per update
  private clock = Math.random() * 10;
  private charName = '';
  private materials: THREE.Material[] = [];
  private detailMeshes: THREE.Mesh[] = [];
  private detailOn = true;
  // GLB hero asset state (procedural body is the fallback until it loads).
  private glbRoot: THREE.Group | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private currentClip = '';
  private prevAnim = 'idle';
  private glbState: 'procedural' | 'loading' | 'glb' | 'error' = 'procedural';
  private glbVariant: CharVariant | null = null;
  private glbMats: THREE.MeshStandardMaterial[] = [];
  private glbBaseColor = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  private glbBones = new Map<string, THREE.Object3D>();
  private glbDetailMeshes: THREE.Mesh[] = [];
  private glbTailMeshes: THREE.Mesh[] = [];
  private glbMorphMeshes: THREE.Mesh[] = [];
  private glbOwnedGeos: THREE.BufferGeometry[] = [];
  private glbFingerBind = new Map<string, THREE.Quaternion>();
  // Bind quats for clavicles/Spine1: their clip tracks sit far from
  // bind on the female rig (left arm raised through idle), so the
  // life layer blends them mostly back to bind each frame instead
  // of either freezing them (full reset = stiff shoulders) or
  // trusting the track (zombie arm).
  private glbBindQuat = new Map<string, THREE.Quaternion>();
  private glbRate = 1;
  // Locomotion blend space (idle/walk/run weighted by speed, phase
  // synced) + turn/accel lean state. The old single-clip crossfade
  // popped at walk<->run and the life layer swayed on its own clock,
  // unrelated to the gait clip -- a core 'stiff mannequin' cause.
  private glbMode: 'loco' | 'clip' = 'clip';
  private locoW = { idle: 1, walk: 0, run: 0 };
  // Clip -> loco crossfade ramp. setEffectiveWeight() kills any
  // fadeIn interpolant (three's stopFading), and the loco branch
  // sets weights every frame, so entering loco used to slam the
  // gait clips to full weight in one frame while the emote/sit/fall
  // clip faded out over 0.28-0.46 s: measured hand jump 0.50 m in
  // one frame on wave->idle, 0.37 m sit->stand. Ramp the loco
  // weights in over the same duration the old clip fades out so
  // cumulative weight stays ~1 (no bind-pose bleed).
  private locoFade = 1;
  private locoFadeDur = 0.3;
  // Pre-life-layer pose snapshot, restored at the next updateGlb.
  // three's PropertyMixer.apply only writes a property when the
  // accumulated value CHANGED since last frame, so a constant track
  // (Crouch idle Hips.position is a single constant key) is never
  // rewritten — every additive offset (hips.position +=, rot())
  // then accumulates forever: crouch drifted -10 m in 6 s, and any
  // constant-track bone in sit/drive/phone slowly spins. Snapshot
  // the mixer pose, layer offsets on top for render, restore the
  // snapshot before the next mixer.update so offsets apply once.
  private poseSnapBones: THREE.Object3D[] = [];
  private poseSnap: Float32Array | null = null;
  private poseSnapValid = false;
  private gaitPhase = 0;
  // Air-pose correction weight/time (jump/fall clips raise both arms
  // straight forward — the 'cương thi' read; glbLifeLayer aims the
  // arms/legs to a natural air pose while airW ramps in/out).
  private airW = 0;
  private airTime = 0;
  private fallTime = 0;
  // Landing absorption: dip timer/amp set on air->ground transition,
  // scaled by how long the fall lasted (a hop barely dips, a long
  // fall crouches). Without it the body snapped from fall pose to
  // full-height gait in one crossfade — feet planted, no weight.
  private landT = 1;
  private landAmp = 0;
  // Hips-height correction weight held through the landing
  // crossfade: airW decays at 11/s but the fall clip (hips
  // crumpled ~0.4 m) fades over 0.18 s, so mid-blend the pelvis
  // sank to 0.69 m and toes went 11 cm under the floor.
  private landHipsW = 0;
  private prevYaw: number | null = null;
  private yawRate = 0;
  private prevSpeedSm = 0;
  private accelSm = 0;
  // Additive-layer weights, damped toward their targets every frame.
  // The gait/idle layers used to switch on the anim label in one
  // frame (arm aim at 0.88 weight while the clip blend was still
  // mostly idle on start; full contrapposto the frame the label
  // flipped to idle on stop) — the start/stop pop. lifeW ramps the
  // whole layer back in after a clip transition instead of the old
  // `fading` gate, which held the layer off then snapped it on at
  // full amplitude when the crossfade ended.
  private gaitLayerW = 0;
  private idleLayerW = 1;
  private lifeW = 1;
  // Smoothed speed for cadence/effort/lean: animSpeed is recorded per
  // fixed step and repeats/jumps across render frames, so raw speed
  // made cadence and lean judder against the smooth camera.
  private gaitSpeedSm = 0;
  private stepPhase = 0; // turn-in-place shuffle steps
  /** Optional head-look target (radians; yaw + = character's left,
   * pitch + = down). Game may set these; zero = straight ahead.
   * Smoothed and clamped in the life layer, split spine/neck/head. */
  lookYaw = 0;
  lookPitch = 0;
  private lookYawSm = 0;
  private lookPitchSm = 0;
  private hairUniforms: { uHairTime: { value: number };
    uHairSway: { value: THREE.Vector2 } }[] = [];
  private accessoryHolders: THREE.Group[] = [];
  // r44 belt lean follow: reference world quats captured at build so
  // the per-frame blend is delta-based (build pose = zero delta).
  private beltFollow: {
    holder: THREE.Group; hips: THREE.Object3D; spine: THREE.Object3D;
    hipsRef: THREE.Quaternion; spineRef: THREE.Quaternion;
    holderRef: THREE.Quaternion;
  } | null = null;
  private accessoryMats: THREE.Material[] = [];
  private accessoryDetailStart = -1;
  private loadToken = 0;
  private assetRetries = 0;
  private glbLod = false;
  private glbOnly = false;
  private forcedLod = false;
  private lodSwitching = false;
  private shadowMesh: THREE.Mesh | null = null;
  private disposed = false;
  private lastAnim = 'idle';
  private lastSpeed = 0;
  /** True once the GLB hero asset replaced the procedural fallback. */
  get assetReady() { return this.glbState === 'glb'; }
  get assetState() { return this.glbState; }

  constructor(appearance: Appearance, name = '', opts: { asset?: boolean; lod?: boolean; glbOnly?: boolean } = {}) {
    this.forcedLod = !!opts.lod; this.glbLod = this.forcedLod;
    this.appearance = { ...appearance };
    this.charName = name;
    if (opts.glbOnly) {
      // Hero-pool slots stay hidden until the GLB lands and are only ever
      // assigned once assetReady, so the full procedural fallback body
      // (~120 meshes, 60-100ms synchronous build) was pure spawn hitch:
      // built, never shown, hidden again on attach. Skip it entirely;
      // LightNPC covers the agent until the hero is ready.
      this.glbOnly = true;
      this.torso = new THREE.Mesh();
      const shadow = makeContactShadow();
      this.shadowMesh = shadow;
      this.group.add(shadow);
      this.body.visible = false;
      this.group.add(this.body);
      this.nameTag = new THREE.Sprite();
      this.nameTag.visible = false;
      this.nameTag.position.y = 1.94;
      this.group.add(this.nameTag);
      this.bindDetailLOD();
      if (opts.asset !== false) this.beginAssetLoad();
      return;
    }
    const a = appearance;
    const M = <T extends THREE.Material>(m: T): T => { this.materials.push(m); return m; };

    const skin = M(mat(a.skin, 0.74, { tex: 'skin', repeat: 2, desat: 0.075, dl: -0.035, vcol: true }));
    const skinPlain = M(mat(a.skin, 0.74, { tex: 'skin', repeat: 2, desat: 0.075, dl: -0.035 }));
    const hairM = M(mat(a.hair, 0.84, { tex: 'hair', repeat: 3, desat: 0.03, dl: 0.015, vcol: true }));
    hairM.side = THREE.DoubleSide;
    const hairPlain = M(mat(a.hair, 0.86, { tex: 'hair', repeat: 2, desat: 0.03, dl: 0 }));
    // Tee: full shirt-colour torso (no vest/bib). Cap lightness so a cream
    // shirt stays fabric under noon sun instead of blowing out.
    const teeCol = new THREE.Color(a.shirt);
    const th = { h: 0, s: 0, l: 0 }; teeCol.getHSL(th);
    teeCol.setHSL(th.h, Math.max(th.s, th.l > 0.72 ? 0.32 : th.s), Math.min(th.l, 0.4));
    const teeHex = `#${teeCol.getHexString()}`;
    const tee = M(mat(teeHex, 0.94, { tex: 'weave', repeat: 4, dl: -0.045, vcol: true }));
    const teeShade = M(mat(shade(teeHex, -0.13), 0.95, { tex: 'weave', repeat: 4, dl: -0.01, vcol: true }));
    const pants = M(mat(a.pants, 0.95, { tex: 'denim', repeat: 3, vcol: true, dl: 0.055 }));
    const pantsDark = M(mat(shade(a.pants, -0.025), 0.95, { tex: 'denim', repeat: 3, vcol: true, dl: 0.04 }));
    const stitch = M(mat('#8a6c48', 0.9, { desat: 0.18 }));
    const shoeCol = new THREE.Color(a.shoes);
    const sh = { h: 0, s: 0, l: 0 }; shoeCol.getHSL(sh);
    shoeCol.setHSL(sh.h === 0 ? 0.58 : sh.h, Math.max(sh.s, 0.45), Math.min(sh.l, 0.165));
    const shoeHex = `#${shoeCol.getHexString()}`;
    const shoeM = M(mat(shoeHex, 0.92, { tex: 'mesh', repeat: 3, desat: 0.05, dl: -0.02, vcol: true }));
    const shoeDark = M(mat(shade(shoeHex, -0.085, 0.02), 0.88, { tex: 'mesh', repeat: 3, vcol: true }));
    const laceM = M(mat('#cfc6b4', 0.95, { tex: 'weave', repeat: 2, desat: 0.08, dl: -0.04 }));
    const soleM = M(mat('#57493a', 0.94, { desat: 0.06, dl: -0.02 }));
    const outsoleM = M(mat('#3a352f', 0.96));
    const darkM = M(mat('#4a423a', 0.78));
    const metal = M(mat('#9aa0a4', 0.38, { metal: 0.75, desat: 0 }));

    // ---- pelvis / jeans seat (hips pivot at hip-joint height 0.95)
    this.hips.position.y = 0.95;
    const pelvis = new THREE.Mesh(loft([
      { y: -0.058, rx: 0.086, rz: 0.056, cz: -0.014 },
      { y: -0.042, rx: 0.121, rz: 0.075, cz: -0.008 },
      { y: -0.01, rx: 0.135, rz: 0.085, cz: -0.004 },
      { y: 0.05, rx: 0.133, rz: 0.084, cz: -0.002 },
      { y: 0.11, rx: 0.129, rz: 0.081 },
      { y: 0.15, rx: 0.123, rz: 0.078 },
    ], {
      seg: 30, exp: 2.4, capBottom: true, uvRep: 2.6,
      disp: (ang, y, x) => {
        const back = Math.max(0, -Math.cos(ang));
        const front = Math.max(0, Math.cos(ang));
        let dz = 0, sh2 = 1;
        dz -= back * gauss(Math.abs(x) - 0.078, 0.052) * gauss(y + 0.06, 0.075) * 0.014; // glutes
        dz -= back * gauss(x, 0.02) * gauss(y + 0.04, 0.09) * -0.006; // centre-back crease (inward = +z)
        dz -= front * gauss(x, 0.055) * gauss(y + 0.01, 0.11) * 0.02; // flat front, no pouch
        sh2 -= back * gauss(y + 0.09, 0.045) * 0.1; // under-seat shadow
        sh2 -= front * gauss(Math.abs(x) - 0.13, 0.04) * gauss(y - 0.02, 0.07) * 0.1; // hip crease
        return [0, dz, sh2];
      },
    }), pants);
    pelvis.castShadow = true;
    this.hips.add(pelvis);
    // jeans details: pocket arcs, fly, back pockets with stitching
    for (const s of [-1, 1]) {
      this.detail(seam(this.hips, [
        [s * 0.13, 0.075, 0.04], [s * 0.106, 0.03, 0.07], [s * 0.076, -0.005, 0.087], [s * 0.066, -0.045, 0.09],
      ], 0.0017, stitch));
      const pocket = rbox(this.hips, [0.082, 0.082, 0.006], 0.012, pantsDark,
        [s * 0.07, 0.012, -0.082], [0.08, -s * 0.18, 0]);
      pocket.castShadow = false;
      this.detail(seam(this.hips, [
        [s * 0.038, 0.045, -0.089], [s * 0.074, 0.05, -0.092], [s * 0.108, 0.042, -0.083],
        [s * 0.106, -0.018, -0.081], [s * 0.074, -0.032, -0.088], [s * 0.042, -0.02, -0.087],
        [s * 0.038, 0.045, -0.089],
      ], 0.0016, stitch));
    }
    this.detail(seam(this.hips, [[0, 0.1, 0.086], [0, 0.03, 0.09], [0, -0.028, 0.082]], 0.0017, stitch));
    this.body.add(this.hips);

    // ---- torso: tee loft, waist pivot at 1.04
    this.chest.position.y = 1.04;
    this.torso = new THREE.Mesh(loft([
      { y: -0.118, rx: 0.161, rz: 0.106 },
      { y: -0.085, rx: 0.152, rz: 0.1 },
      { y: -0.03, rx: 0.144, rz: 0.095 },
      { y: 0.045, rx: 0.14, rz: 0.092 },
      { y: 0.12, rx: 0.141, rz: 0.093 },
      { y: 0.2, rx: 0.148, rz: 0.098 },
      { y: 0.28, rx: 0.16, rz: 0.104 },
      { y: 0.345, rx: 0.164, rz: 0.106 },
      { y: 0.4, rx: 0.16, rz: 0.102 },
      { y: 0.44, rx: 0.144, rz: 0.093, cz: -0.003 },
      { y: 0.468, rx: 0.108, rz: 0.078, cz: -0.002 },
      { y: 0.486, rx: 0.074, rz: 0.064 },
    ], {
      seg: 32, exp: 2.28, uvRep: 2.8,
      disp: (ang, y, x) => {
        const front = Math.max(0, Math.cos(ang));
        const back = Math.max(0, -Math.cos(ang));
        const side = Math.abs(Math.sin(ang));
        let dz = 0, sh2 = 1;
        dz += front * gauss(Math.abs(x) - 0.08, 0.055) * gauss(y - 0.33, 0.07) * 0.017; // pecs
        dz -= front * gauss(x, 0.022) * gauss(y - 0.33, 0.09) * 0.004; // sternum
        dz += front * gauss(x, 0.07) * gauss(y - 0.13, 0.09) * 0.004; // abdomen
        dz -= back * gauss(Math.abs(x) - 0.09, 0.06) * gauss(y - 0.35, 0.085) * 0.009; // shoulder blades
        dz += back * gauss(x, 0.025) * gauss(y - 0.24, 0.16) * 0.005; // spine groove
        // drape folds: deep at waist/hem, diagonal pull toward the sides
        const foldAmp = (0.0042 * gauss(y + 0.03, 0.17) + 0.0014) * (1 - gauss(y - 0.46, 0.05));
        const fold = Math.sin(ang * 8 + y * 7 + Math.sin(ang * 3) * 1.6);
        const fold2 = Math.sin(ang * 13 - y * 11 + 2.1);
        dz += Math.cos(ang) * (fold * foldAmp + fold2 * foldAmp * 0.35);
        sh2 -= Math.max(0, -fold) * 0.42 * gauss(y + 0.01, 0.21);
        sh2 -= Math.max(0, -fold2) * 0.08 * gauss(y + 0.05, 0.14);
        sh2 += front * gauss(x, 0.09) * gauss(y - 0.3, 0.14) * 0.05; // chest light plane
        sh2 -= side * side * 0.22; // side planes fall off — kills the tube read
        sh2 -= front * gauss(y - 0.245, 0.035) * gauss(Math.abs(x) - 0.08, 0.07) * 0.13; // under-pec
        sh2 -= front * gauss(y - 0.06, 0.028) * (0.06 + 0.05 * Math.sin(x * 55)); // waist crease
        sh2 -= side * gauss(y - 0.38, 0.06) * 0.2; // armpit
        sh2 -= gauss(y + 0.075, 0.04) * 0.13; // hem shadow
        // shoulder slope: outer top falls away from the neck (trap line),
        // hem curves up slightly at the sides like a real tee
        const dy = side * side * gauss(y + 0.105, 0.028) * 0.007;
        return [Math.sin(ang) * (fold * foldAmp + fold2 * foldAmp * 0.3) * 0.7, dz, sh2, dy];
      },
    }), tee);
    this.torso.castShadow = true;
    this.chest.add(this.torso);
    // tee hem band + collar rib
    const hem = new THREE.Mesh(loft([
      { y: -0.121, rx: 0.163, rz: 0.1075 }, { y: -0.1, rx: 0.158, rz: 0.104 }, { y: -0.08, rx: 0.1535, rz: 0.1015 },
    ] , { seg: 36, exp: 2.28, uvRep: 3 }), teeShade);
    // chest pocket breaks the plain-tee slab
    const pocketTee = rbox(this.chest, [0.052, 0.058, 0.007], 0.004, teeShade,
      [0.082, 0.285, 0.1], [0.1, 0.32, 0]);
    pocketTee.castShadow = false;
    this.detail(seam(this.chest, [
      [0.058, 0.31, 0.108], [0.082, 0.314, 0.112], [0.106, 0.306, 0.1],
    ], 0.0015, teeShade));
    this.chest.add(hem);
    const collar = new THREE.Mesh(loft([
      { y: 0.444, rx: 0.078, rz: 0.067, cz: 0.002 }, { y: 0.468, rx: 0.07, rz: 0.06, cz: 0.003 }, { y: 0.486, rx: 0.064, rz: 0.055, cz: 0.004 },
    ] , {
      seg: 32, exp: 2.15, uvRep: 3,
      disp: (ang, y) => [0, 0, 1, -Math.max(0, Math.cos(ang)) * gauss(y - 0.486, 0.03) * 0.016],
    }), teeShade);
    this.chest.add(collar);
    this.body.add(this.chest);

    // ---- neck (skin) rising from the collar; trapezius is the tee slope
    const neck = new THREE.Mesh(loft([
      { y: 0.38, rx: 0.058, rz: 0.052, cz: 0.004 },
      { y: 0.45, rx: 0.045, rz: 0.041, cz: 0.005 },
      { y: 0.5, rx: 0.042, rz: 0.0385, cz: 0.006 },
      { y: 0.545, rx: 0.043, rz: 0.0395, cz: 0.005 },
      { y: 0.575, rx: 0.042, rz: 0.0385, cz: 0.004 },
    ], {
      seg: 24, exp: 2.3, uvRep: 2,
      disp: (ang, y, x) => {
        const front = Math.max(0, Math.cos(ang));
        let dz = front * gauss(x, 0.012) * gauss(y - 0.515, 0.02) * 0.005; // Adam's apple
        dz -= front * gauss(Math.abs(x) - 0.032, 0.016) * gauss(y - 0.49, 0.05) * 0.003; // SCM grooves
        const sh2 = 1 - gauss(y - 0.555, 0.03) * 0.24 - gauss(y - 0.465, 0.035) * 0.13; // jaw/collar shadow
        return [0, dz, sh2];
      },
    }), skin);
    neck.castShadow = true;
    this.chest.add(neck);

    // ---- head (pivot at skull base, world ~1.545; crown ~1.80 with hair)
    this.head.position.set(0, 0.494, 0.008);
    this.head.scale.set(1.0, 0.965, 1);
    this.buildHead(skin, skinPlain, hairM, hairPlain, M);
    this.chest.add(this.head);

    // ---- arms / legs
    const armL = this.buildArm(-1, skin, skinPlain, tee, teeShade);
    const armR = this.buildArm(1, skin, skinPlain, tee, teeShade);
    this.armL = armL.shoulder; this.foreL = armL.fore; this.handL = armL.hand;
    this.armR = armR.shoulder; this.foreR = armR.fore; this.handR = armR.hand;
    const legL = this.buildLeg(-1, pants, pantsDark, stitch, shoeM, soleM, outsoleM, darkM, shoeDark, laceM);
    const legR = this.buildLeg(1, pants, pantsDark, stitch, shoeM, soleM, outsoleM, darkM, shoeDark, laceM);
    this.legL = legL.hip; this.shinL = legL.shin; this.footL = legL.foot;
    this.legR = legR.hip; this.shinR = legR.shin; this.footR = legR.foot;

    this.buildAccessories(darkM, metal, M);

    // soft contact shadow + name tag (shared gradient material: not in
    // this.materials, so per-character dispose must not kill it)
    const shadow = makeContactShadow();
    this.shadowMesh = shadow;
    this.group.add(shadow);
    this.group.add(this.body);
    this.nameTag = this.makeNameTag(name);
    this.nameTag.position.y = this.glbVariant === 'vy' ? 1.86 : this.glbRoot ? 1.9 : 1.94;
    this.group.add(this.nameTag);
    this.torso.userData.keep = true;
    this.bindDetailLOD();
    if (opts.asset !== false) this.beginAssetLoad();
  }

  // ---------------------------------------------------------- GLB asset
  private beginAssetLoad() {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
    const variant = variantFor(this.appearance);
    const token = ++this.loadToken;
    this.glbState = 'loading';
    loadCharAsset(variant, this.glbLod).then(asset => {
      if (this.disposed || token !== this.loadToken) return;
      this.assetRetries = 0;
      this.attachAsset(asset, variant);
    }).catch(() => {
      if (this.disposed || token !== this.loadToken) return;
      this.glbState = 'error'; // procedural fallback stays on screen
      // A transient failure (offline during menu preload, server restart
      // mid-deploy) used to pin the procedural fallback for the whole
      // session. Retry a few times with backoff; the asset cache already
      // evicted the failed promise, so this is a real refetch.
      if (this.assetRetries < 3) {
        this.assetRetries++;
        setTimeout(() => {
          if (!this.disposed && token === this.loadToken && this.glbState === 'error')
            this.beginAssetLoad();
        }, 5000 * this.assetRetries);
      }
    });
  }
  /** Distance LOD: hero GLB near, simplified GLB past 24 m (hysteresis
   * back at 17 m). The far asset loads first, so the swap never shows
   * the procedural fallback or a blank frame. */
  /** Preset-driven LOD: Low-and-below machines render the decimated GLB
   *  (~29k vs ~69k tri for the player at camera distance). Medium+ keeps
   *  the full hero. Swap loads the far asset first, never a blank frame. */
  setForcedLod(lod: boolean) {
    if (this.forcedLod === lod) return;
    this.forcedLod = lod;
    if (lod) this.switchLod(true);
    else if (this.glbState === 'glb') this.switchLod(false);
    else this.glbLod = false;
  }
  private switchLod(lod: boolean) {
    if (this.lodSwitching || lod === this.glbLod || this.glbState !== 'glb') return;
    this.lodSwitching = true;
    const variant = variantFor(this.appearance);
    const token = this.loadToken;
    loadCharAsset(variant, lod).then(asset => {
      this.lodSwitching = false;
      if (this.disposed || token !== this.loadToken) return;
      this.teardownGlb();
      this.glbLod = lod;
      this.attachAsset(asset, variant);
    }).catch(() => { this.lodSwitching = false; });
  }
  private attachAsset(asset: CharAsset, variant: CharVariant) {
    const root = asset.clone(asset.scene) as THREE.Group;
    root.userData.sharedAsset = true;
    this.glbRoot = root;
    this.glbVariant = variant;
    root.traverse(o => {
      if (o.name) this.glbBones.set(o.name, o);
      // Bind pose of the finger joints: the mocap clips curl them into a
      // claw at rest; the life layer relaxes them back toward bind.
      if (/Hand(Thumb|Index|Middle|Ring|Pinky)[1-4]$/.test(o.name))
        this.glbFingerBind.set(o.name, o.quaternion.clone());
      if (['LeftShoulder', 'RightShoulder', 'Spine1'].includes(o.name))
        this.glbBindQuat.set(o.name, o.quaternion.clone());
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.receiveShadow = true;
      m.frustumCulled = false; // skinned bounds do not follow the pose
      const mats = (Array.isArray(m.material) ? m.material : [m.material]) as THREE.MeshStandardMaterial[];
      // hair cards must not cast: alpha-tested depth leaves black
      // fragment dots on the forehead; body shadow grounds the figure
      m.castShadow = !mats.some(x => x.name === 'Hair' || x.name === 'HairUnder');
      // MASK hair after opaque body: alpha-to-coverage edges composite
      // against skin instead of the clear colour; depth still resolves
      // lock-vs-lock overlap (no transparent sorting needed)
      if (mats.some(x => x.name === 'Hair')) m.renderOrder = 1;
      const cloned = mats.map(src => {
        const c = upgradeGlbMaterial(src);
        if (c.name === 'Hair' && c.userData.hairU)
          this.hairUniforms.push(c.userData.hairU);
        this.glbMats.push(c);
        this.glbBaseColor.set(c, c.color.clone());
        return c;
      });
      if (m.morphTargetDictionary && m.morphTargetInfluences) this.glbMorphMeshes.push(m);
      m.material = Array.isArray(m.material) ? cloned : cloned[0];
      // Sculpt is baked into the asset; only UV-less primitives are
      // cloned (shared cached geometry + morph targets stay untouched).
      const processed = processGlbGeometry(m.geometry);
      if (processed) { m.geometry = processed; this.glbOwnedGeos.push(processed); }
      if (m.name.startsWith('HairTail')) this.glbTailMeshes.push(m);
      if (['Eyelashes', 'Eyebrows', 'Skin details'].includes(cloned[0].name)) {
        this.glbDetailMeshes.push(m);
        m.visible = this.detailOn;
      }
    });
    this.group.add(root);
    this.body.visible = false;
    // Snapshot set: every named node (bones + meshes) plus the root
    // (landing dip offsets root.position). Accessory holders are
    // unnamed and rebuilt on appearance change, so they stay out.
    this.poseSnapBones = [...new Set(this.glbBones.values())];
    this.poseSnap = new Float32Array((this.poseSnapBones.length + 1) * 7);
    this.poseSnapValid = false;
    this.mixer = new THREE.AnimationMixer(root);
    for (const clip of asset.animations) {
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      this.actions.set(clip.name, action);
    }
    this.glbState = 'glb';
    this.nameTag.position.y = variant === 'vy' ? 1.88 : 1.94;
    this.applyGlbAppearance();
    this.buildGlbAccessories();
    // Trim small casters on EVERY attach (initial load, LOD switch,
    // variant change): Game's one-shot trim flag never re-ran after a
    // preset LOD swap, so Medium inherited 18 caster meshes / ~53k
    // shadow triangles from fingers/seams/accessories.
    this.trimShadowCasters(4000);
    this.currentClip = '';
    this.updateGlb(0, this.lastAnim, this.lastSpeed, true);
  }
  /** Appearance colours tint the real GLB materials (shirt/pants were split
   *  into separate materials with neutralised textures at asset build time). */
  private applyGlbAppearance() {
    const a = this.appearance;
    const ratio = (hex: string, baseHex: string, lo: number, hi: number) => {
      const c = new THREE.Color(hex), b = new THREE.Color(baseHex);
      return new THREE.Color(
        clamp(c.r / Math.max(b.r, 1e-4), lo, hi),
        clamp(c.g / Math.max(b.g, 1e-4), lo, hi),
        clamp(c.b / Math.max(b.b, 1e-4), lo, hi));
    };
    // r14 screenshot gate: the old 0.62 desaturate + 1.2 blue gain washed
    // the warm stock factor (0.888,0.672,0.451) to near-grey dddadc, so
    // face/hands rendered statue-white next to tan NPCs at the default
    // #c98d64 tone. The atlas is pale, not a second saturated orange, so
    // only a light rebalance is needed to keep chroma at any chosen tone.
    const skinCorrect = (c: THREE.Color) => {
      const lum = c.r * 0.35 + c.g * 0.45 + c.b * 0.2;
      c.lerp(new THREE.Color(lum, lum, lum), 0.19); // r6: clay-orange -> living tan (guard: <=0.2, no statue wash)
      c.r *= 0.98; c.g *= 1.0; c.b *= 1.08; // r10 studio portrait orange-tan clay: cool/deepen, no warm-up
      return c.multiplyScalar(0.93);
    };
    for (const m of this.glbMats) {
      const base = this.glbBaseColor.get(m)!;
      switch (m.name) {
        // Fabric textures are neutralised light grey; multi-piece outfits
        // (blazer over blouse) fold to solid factors whose luminance keeps
        // the pieces apart under one tint colour.
        // r10 close-up gate contrast (deeper shirt/blouse vs skin, richer
        // denim vs pale shirt): the r13 luminance-adaptive lift
        // (k up to 0.84, pants grey 0.10) washed that contrast back out
        // and failed the gate. Keep only its reduced blouse grey-wash
        // (0.10, was 0.18) and deeper pants multiply (0.98, was 1.05).
        case 'Shirt': m.color.copy(new THREE.Color(a.shirt))
          .multiplyScalar(0.47 * clamp(base.r * 0.35 + base.g * 0.45 + base.b * 0.2, 0.55, 1)); break; // white tee albedo: blew pale against sunset plaza
        case 'Blouse': m.color.copy(new THREE.Color(a.shirt))
          .lerp(new THREE.Color(0xb8ab9c), 0.10).multiplyScalar(0.48); break; // r10 blouse/skin contrast
        case 'Pants': m.color.copy(new THREE.Color(a.pants))
          .lerp(new THREE.Color(0x4a4640), 0.19) // denim grey, not saturated navy clay; r10 richer denim vs pale shirt
          .multiplyScalar(0.98 * clamp(base.r * 0.35 + base.g * 0.45 + base.b * 0.2, 0.62, 1)); break;
        case 'Shoes': case 'Sneaker leather': m.color.copy(new THREE.Color(a.shoes))
          .lerp(new THREE.Color(0x8a7f72), 0.34) // worn warm grey, not clay white
          .multiplyScalar(0.28 + 0.44 * clamp(base.r * 0.35 + base.g * 0.45 + base.b * 0.2, 0, 1)); break;
        // laces/sole derive from the shoe colour (darkened), so a white
        // shoe stops wearing painted near-black stripes + a black slab
        case 'Shoe laces': m.color.copy(new THREE.Color(a.shoes))
          .lerp(new THREE.Color(0x1a1714), 0.58); break;
        case 'Shoe sole': m.color.copy(new THREE.Color(a.shoes))
          .lerp(new THREE.Color(0x211d1a), 0.8); break;
        case 'Skin': case 'Mouth':
          m.color.copy(skinCorrect(base.clone().multiply(ratio(a.skin, '#c98d64', 0.45, 1.35)))); break;
        // stock hair factor is near-black; lift it so strands/sheen can read
        case 'Hair': m.color.copy(base).multiply(ratio(a.hair, '#241a16', 0.3, 6)).multiplyScalar(1.42); break; // r10 black shell lift
        case 'HairUnder': m.color.copy(base).multiply(ratio(a.hair, '#241a16', 0.3, 6)).multiplyScalar(1.1); break; // gaps read as hair shadow, not a second helmet
        case 'Eyebrows': m.color.copy(base).multiply(ratio(a.hair, '#241a16', 0.3, 3)).multiplyScalar(0.8); break; // r10 grey painted brow arcs darkened
        case 'Eyes': m.color.setRGB(0.93, 0.91, 0.89); break;
        default: m.color.copy(base);
      }
    }
    // Face redesign proportions: the stock MakeHuman head is wide with a
    // high forehead and small features (reads young/kid). Narrow + lengthen
    // the skull, strengthen (male) / refine (female) the jaw, and enlarge
    // the eyeballs slightly for a mature, defined face. Face variants
    // multiply on top.
    const head = this.glbBones.get('Head');
    if (head) {
      // Slightly shorter/wider than the previous narrow-long scaling,
      // which stretched both faces and sharpened Vy's chin.
      const base = [1, 1, 1]; // hero face proportions are baked; no bone rescale
      const f = a.face === 1 ? [0.97, 1.0, 0.99] : a.face === 2 ? [1.04, 0.98, 1.02] : [1, 1, 1];
      head.scale.set(base[0] * f[0], base[1] * f[1], base[2] * f[2]);
    }
    const jaw = this.glbBones.get('Jaw');
    if (jaw) jaw.scale.set(1, 1, 1);
    for (const eyeName of ['LeftEye', 'RightEye']) {
      const eye = this.glbBones.get(eyeName);
      if (eye) eye.scale.setScalar(1);
    }
  }
  private clearGlbAccessories() {
    for (const h of this.accessoryHolders) {
      h.parent?.remove(h);
      h.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    }
    this.accessoryHolders = [];
    this.beltFollow = null;
    for (const m of this.accessoryMats) m.dispose();
    this.accessoryMats = [];
    if (this.accessoryDetailStart >= 0) {
      this.detailMeshes.length = this.accessoryDetailStart;
      this.accessoryDetailStart = -1;
    }
  }
  /**
   * Original procedural hero hair on the Head bone, replacing the GLB
   * hair (female blunt-bob helmet with sawtooth fringe, male rope-like
   * sculpted locks — both rejected at the gate). A shaped scalp shell
   * with a side-part hairline plus ~100 tapered strand ribbons (one
   * merged geometry, alpha strand texture, vertex-colour variation):
   * long layered waves + side-swept fringe for Vy, short swept-back
   * layers for Minh, bun for hairStyle 4, sides-only under a cap.
   * Head-local metres: eyes y~0.035 z~0.082, crown y~0.17, chin y~-0.09.
   */
  private buildHeroHair(head: THREE.Group, M: <T extends THREE.Material>(m: T) => T) {
    const a = this.appearance;
    const female = this.glbVariant === 'vy';
    const bun = female && a.hairStyle === 4;
    const capped = a.hat === 1;
    const hairCol = new THREE.Color(a.hair).multiplyScalar(3.1);
    let seed = female ? 918273 : 564738;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const cy = 0.03, cz = -0.012;
    const rx = female ? 0.088 : 0.089, ry = 0.136, rz = 0.1;
    const edgeCtrl: [number, number][] = female
      ? [[0, 0.104], [0.6, 0.096], [1.1, 0.07], [1.57, 0.022], [2.2, -0.028], [Math.PI, -0.052]]
      : [[0, 0.11], [0.6, 0.1], [1.1, 0.078], [1.57, 0.04], [2.2, 0.008], [Math.PI, -0.008]];
    const edgeY = (ang: number) => {
      const aa = Math.min(Math.abs(ang), Math.PI);
      for (let i = 0; i < edgeCtrl.length - 1; i++) {
        const [a0, y0] = edgeCtrl[i], [a1, y1] = edgeCtrl[i + 1];
        if (aa >= a0 && aa <= a1) {
          const t = (aa - a0) / (a1 - a0);
          return y0 + (y1 - y0) * (0.5 - 0.5 * Math.cos(t * Math.PI));
        }
      }
      return edgeCtrl[edgeCtrl.length - 1][1];
    };
    // Point on the scalp shell: ang 0 = front, v 0 = crown, 1 = hairline.
    const shellPoint = (ang: number, v: number, out = 0): THREE.Vector3 => {
      const tEdge = Math.acos(clamp((edgeY(ang) - cy) / ry, -1, 1));
      const t = 0.02 + (tEdge - 0.02) * Math.pow(v, 0.92);
      const horiz = Math.sin(t) * (1 + Math.sin(ang * 9 + v * 4) * 0.012
        + Math.sin(ang * 17 - v * 7) * 0.006);
      const x = Math.sin(ang) * (rx + out) * horiz;
      let z = cz + Math.cos(ang) * (rz + out) * horiz;
      z += Math.max(0, Math.cos(ang)) * 0.022 * Math.sin(t); // forehead plane
      return new THREE.Vector3(x, cy + ry * Math.cos(t), z);
    };
    const shellMat = M(new THREE.MeshPhysicalMaterial({
      color: hairCol, roughness: 0.72, side: THREE.DoubleSide,
      sheen: 0.26, sheenRoughness: 0.52, sheenColor: new THREE.Color(0x5a4030), // r10 align bun gloss with GLB hair
      specularIntensity: 0.22, envMapIntensity: 0.18, vertexColors: true,
      alphaTest: 0.14, alphaToCoverage: true,
    }));
    const strand = strandTexture();
    if (strand) {
      const bump = strand.clone();
      bump.repeat.set(7, 2); bump.needsUpdate = true;
      shellMat.bumpMap = bump; shellMat.bumpScale = 0.35;
    }
    const card = hairCardTexture();
    if (card) {
      const shellMap = card.clone();
      shellMap.wrapS = shellMap.wrapT = THREE.RepeatWrapping;
      shellMap.repeat.set(3, 1); shellMap.needsUpdate = true;
      shellMat.map = shellMap;
    }
    if (bun && !capped) {
      // Bun sits at the ponytail gather (the baked tail meshes are
      // hidden by buildGlbAccessories); sleek scalp cards stay.
      const bunMesh = ell(head, [0.041, 0.037, 0.041], shellMat, [0, 0.104, -0.072], [0.35, 0, 0], true);
      bunMesh.scale.set(0.041, 0.037, 0.041);
      return;
    }
    // ---- strand ribbons, merged into one geometry
    const rPos: number[] = [], rUv: number[] = [], rCol: number[] = [], rIdx: number[] = [];
    const ribbon = (pts: THREE.Vector3[], width: number, shade: number) => {
      const base = rPos.length / 3;
      for (let i = 0; i < pts.length; i++) {
        const t = i / (pts.length - 1);
        const tangent = pts[Math.min(i + 1, pts.length - 1)].clone()
          .sub(pts[Math.max(i - 1, 0)]).normalize();
        const outward = new THREE.Vector3(pts[i].x, 0, pts[i].z - cz).normalize();
        let side = new THREE.Vector3().crossVectors(tangent, outward);
        if (side.lengthSq() < 0.01) side.set(1, 0, 0);
        side.normalize().multiplyScalar(width * 0.5 * (1 - t * 0.72));
        const l = pts[i].clone().sub(side), r = pts[i].clone().add(side);
        rPos.push(l.x, l.y, l.z, r.x, r.y, r.z);
        rUv.push(0, 1 - t, 1, 1 - t);
        const c = shade * (0.76 + t * 0.38);
        rCol.push(c, c, c, c, c, c);
        if (i > 0) {
          const b = base + (i - 1) * 2;
          rIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
        }
      }
    };
    const longRibbon = (ang0: number, vRoot: number, len: number, width: number,
      drift: number, phase: number, out: number) => {
      const root = shellPoint(ang0, vRoot, out);
      const pts: THREE.Vector3[] = [];
      const steps = 6;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const ang = ang0 + drift * t;
        const rad = 1 + Math.sin(t * Math.PI) * 0.16 - t * t * 0.2; // belly out, tip curls in
        const p = new THREE.Vector3(
          Math.sin(ang) * (rx + out) * rad + Math.cos(ang) * Math.sin(t * 5 + phase) * 0.011 * t,
          root.y - len * Math.pow(t, 0.94),
          cz + Math.cos(ang) * (rz + out) * rad - Math.sin(ang) * Math.sin(t * 5 + phase) * 0.011 * t,
        );
        if (i === 0) p.copy(root);
        pts.push(p);
      }
      ribbon(pts, width, 0.82 + rnd() * 0.36);
    };
    if (female && !bun) {
      const count = capped ? 80 : 104;
      for (let i = 0; i < count; i++) {
        const sideSign = rnd() > 0.5 ? 1 : -1;
        // sides + back + face-framing; never across the face
        const ang = sideSign * (0.64 + Math.pow(rnd(), 0.8) * (Math.PI - 0.64));
        const framing = Math.abs(ang) < 1.05;
        const len = capped ? 0.13 + rnd() * 0.07
          : framing ? 0.21 + rnd() * 0.07 : 0.19 + rnd() * 0.09;
        longRibbon(ang, capped ? 0.92 : 0.3 + rnd() * 0.68, len,
          0.019 + rnd() * 0.012, sideSign * (0.04 + rnd() * 0.1), rnd() * 6.28,
          0.006 + rnd() * 0.009);
      }
      if (!capped) {
        // side-swept fringe: diagonal ribbons across the forehead,
        // tips ending above the brows — no blunt fringe line
        for (let i = 0; i < 21; i++) {
          const t0 = i / 20;
          const a0 = -0.62 + t0 * 0.95;
          const root = shellPoint(a0, 0.42 + rnd() * 0.25, 0.012);
          const pts: THREE.Vector3[] = [];
          for (let sIdx = 0; sIdx <= 5; sIdx++) {
            const t = sIdx / 5;
            const ang = a0 + 0.62 * t;
            const p = shellPoint(ang, 0.72 + t * 0.34, 0.013 + t * 0.007);
            p.y = root.y + (0.072 + t0 * 0.024 - root.y) * Math.pow(t, 1.25);
            pts.push(p);
          }
          ribbon(pts, 0.02 + rnd() * 0.009, 0.85 + rnd() * 0.3);
        }
      }
    } else if (female && bun) {
      for (let i = 0; i < 26; i++) {
        const sideSign = rnd() > 0.5 ? 1 : -1;
        const ang = sideSign * (0.5 + rnd() * 0.9);
        longRibbon(ang, 0.55 + rnd() * 0.4, 0.1 + rnd() * 0.06,
          0.01 + rnd() * 0.006, sideSign * 0.06, rnd() * 6.28, 0.003 + rnd() * 0.006);
      }
    } else {
      // male: short layers swept back/side over the shell
      const count = capped ? 44 : 0; // GLB locks + front sweep only; overlay layers read as rope
      for (let i = 0; i < count; i++) {
        const sideSign = rnd() > 0.5 ? 1 : -1;
        const ang = sideSign * (0.25 + Math.pow(rnd(), 0.85) * (Math.PI - 0.25));
        const top = Math.abs(ang) < 1.2;
        longRibbon(ang, capped ? 0.9 : 0.18 + rnd() * 0.72,
          top ? 0.055 + rnd() * 0.04 : 0.04 + rnd() * 0.03,
          0.02 + rnd() * 0.012, sideSign * (0.22 + rnd() * 0.3), rnd() * 6.28,
          0.004 + rnd() * 0.007);
      }
      if (!capped) {
        // front sweep: a few longer locks across the hairline to +x
        for (let i = 0; i < 12; i++) {
          const t0 = i / 11;
          const a0 = -0.55 + t0 * 0.8;
          const root = shellPoint(a0, 0.35 + rnd() * 0.2, 0.004);
          const pts: THREE.Vector3[] = [];
          for (let sIdx = 0; sIdx <= 5; sIdx++) {
            const t = sIdx / 5;
            const ang = a0 + 0.55 * t;
            const p = shellPoint(ang, 0.6 + t * 0.42, 0.005 + t * 0.002);
            p.y = root.y + (0.088 + t0 * 0.018 - root.y) * Math.pow(t, 1.2);
            pts.push(p);
          }
          ribbon(pts, 0.021 + rnd() * 0.009, 0.85 + rnd() * 0.3);
        }
      }
    }
    if (rPos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(rCol, 3));
      g.setIndex(rIdx); g.computeVertexNormals();
      const ribbonMat = M(new THREE.MeshPhysicalMaterial({
        map: hairCardTexture(), color: hairCol, vertexColors: true,
        alphaTest: 0.12, side: THREE.DoubleSide, roughness: 0.74, // r10 bun ribbons were glossy plastic vs GLB hair
        sheen: 0.34, sheenRoughness: 0.5, sheenColor: new THREE.Color(0x5a4030),
        specularIntensity: 0.26, envMapIntensity: 0.22,
      }));
      const mesh = new THREE.Mesh(g, ribbonMat);
      mesh.renderOrder = 2;
      head.add(mesh);
    }
  }
  /** Hat/glasses/backpack/watch as procedural pieces on the GLB bones. */
  private buildGlbAccessories() {
    this.clearGlbAccessories();
    if (!this.glbRoot) return;
    this.accessoryDetailStart = this.detailMeshes.length;
    const a = this.appearance;
    const M = <T extends THREE.Material>(m: T): T => { this.accessoryMats.push(m); return m; };
    const holder = (boneName: string, pos: V3) => {
      const bone = this.glbBones.get(boneName);
      if (!bone) return null;
      const h = new THREE.Group();
      h.position.set(...pos);
      bone.add(h);
      this.accessoryHolders.push(h);
      return h;
    };
    const head = holder('Head', [0, 0, 0]);
    // The baked GLB card hair is the hero hair and stays visible in
    // every style: under a cap it reads as hair below the dome, and
    // the bun style only adds a bun mesh on top of it.
    // Ponytail tail (baked HairTail* meshes) hides for the bun style.
    for (const m of this.glbTailMeshes)
      m.visible = !(this.glbVariant === 'vy' && a.hairStyle === 4);
    if (head && this.glbVariant === 'vy' && a.hairStyle === 4)
      this.buildHeroHair(head, M);
    // r50 temple/sideburn locks (see GLB_ACCESSORY_FIT.templeLock).
    // Skipped under beanie/helmet/straw (shell covers the temple);
    // kept under a cap, where the sideburn is what sells the fit.
    if (head && a.hat !== 2 && a.hat !== 3 && a.hat !== 4) {
      const female = this.glbVariant === 'vy';
      const T = GLB_ACCESSORY_FIT.templeLock;
      const len = female ? T.femaleLen : T.maleLen;
      const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
      let seed = female ? 424243 : 171717;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (const sd of [-1, 1]) for (let k = 0; k < 6; k++) {
        const base = pos.length / 3;
        const z0 = 0.048 - k * 0.012, y0 = (female ? 0.104 : 0.116) - k * 0.005; // r50 root buried in the hairline: 0.128 roots spiked above the silhouette (cat ears)
        const shadeK = 0.78 + rnd() * 0.34;
        for (let i = 0; i <= 4; i++) {
          const t = i / 4;
          const x = sd * (T.x - 0.016 + Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.5) * 0.016 - t * t * 0.006); // root buried in the narrower crown, belly at the temple, tip tucked
          const y = y0 - len * (0.82 + (k % 3) * 0.09) * Math.pow(t, 0.94);
          const z = z0 - t * (female ? 0.020 : 0.030) + Math.sin(t * 4 + k) * 0.002;
          const w = T.width * 0.5 * (1 - t * 0.62); // r53 tip keeps 38% width: 22% tip vanished, sideburn read as a strand
          // diagonal ribbon width: pure-z width was edge-on (invisible)
          // from the front 3/4, the angle players actually see
          pos.push(x - sd * w * 0.55, y, z - w * 0.84, x + sd * w * 0.55, y, z + w * 0.84);
          uv.push(0, 1 - t, 1, 1 - t);
          const c = shadeK * (0.8 + t * 0.3);
          col.push(c, c, c, c, c, c);
          if (i > 0) { const b = base + (i - 1) * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx); g.computeVertexNormals();
      const lockMat = M(new THREE.MeshPhysicalMaterial({
        map: hairCardTexture(), color: new THREE.Color(a.hair).multiplyScalar(3.1),
        vertexColors: true, alphaTest: 0.12, side: THREE.DoubleSide, roughness: 0.74,
        sheen: 0.34, sheenRoughness: 0.5, sheenColor: new THREE.Color(0x5a4030),
        specularIntensity: 0.26, envMapIntensity: 0.22,
      }));
      const locks = new THREE.Mesh(g, lockMat);
      locks.renderOrder = 2;
      head.add(locks);
    }
    if (head && a.hat === 1) {
      const capM = M(mat('#9c4a3a', 0.92, { tex: 'weave', repeat: 3 }));
      const capDark = M(mat('#7e3a2e', 0.92, { tex: 'weave', repeat: 3 }));
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.58), capM);
      dome.scale.set(GLB_ACCESSORY_FIT.capDome.rx, GLB_ACCESSORY_FIT.capDome.ry, GLB_ACCESSORY_FIT.capDome.rz);
      put(head, dome, [0, GLB_ACCESSORY_FIT.capDome.cy, GLB_ACCESSORY_FIT.capDome.cz], [-0.08, 0, 0], true);
      // r41: full-ellipse disc was 210mm wide reaching z=0.252 — a plank
      // through the head. Real brim: 164mm wide, front edge z=0.167.
      const brim = new THREE.Mesh(
        new THREE.CylinderGeometry(1, 1, GLB_ACCESSORY_FIT.capBrim.thick, 28), capDark);
      brim.scale.set(GLB_ACCESSORY_FIT.capBrim.rx, 1, GLB_ACCESSORY_FIT.capBrim.rz);
      put(head, brim, [0, GLB_ACCESSORY_FIT.capBrim.cy, GLB_ACCESSORY_FIT.capBrim.cz], [0.14, 0, 0], true);
      // r41 panel seams + button (detail LOD): the plain dome read as a
      // salmon egg; the procedural cap already had both.
      const D = GLB_ACCESSORY_FIT.capDome;
      for (const a of [-0.72, 0, 0.72]) {
        const pts: V3[] = [];
        for (let i = 0; i <= 4; i++) {
          const th = 0.18 + (i / 4) * 1.18;
          pts.push([
            D.rx * Math.sin(th) * Math.sin(a) * 1.015,
            D.cy + D.ry * Math.cos(th) * 1.015,
            D.cz + D.rz * Math.sin(th) * Math.cos(a) * 1.015,
          ]);
        }
        this.detail(seam(head, pts, 0.0016, capDark));
      }
      this.detail(ell(head, [0.013, 0.007, 0.013], capDark, [0, D.cy + D.ry + 0.001, D.cz]));
    } else if (head && a.hat === 2) {
      const straw = M(mat('#c8ab76', 0.95, { tex: 'weave', repeat: 4 }));
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.215, 0.009, 32), straw);
      brim.scale.z = 0.94;
      put(head, brim, [0, 0.148, -0.006], [0.05, 0, 0.03], true);
      const crown = new THREE.Mesh(loft([
        { y: 0.142, rx: 0.088, rz: 0.094, cz: -0.01 },
        { y: 0.2, rx: 0.084, rz: 0.09, cz: -0.01 },
        { y: 0.228, rx: 0.066, rz: 0.072, cz: -0.01 },
        { y: 0.238, rx: 0.032, rz: 0.038, cz: -0.01 },
      ], { seg: 28, exp: 2.3, capTop: true, uvRep: 2.4 }), straw);
      crown.castShadow = true;
      head.add(crown);
    } else if (head && a.hat === 3) {
      // Beanie (wardrobe 'Mũ len'): ribbed knit dome + folded band. This
      // used to ship as hat:2 and render as the straw hat.
      const knit = M(mat('#4a5568', 0.98, { tex: 'weave', repeat: 5 }));
      const knitDark = M(mat('#39424f', 0.98, { tex: 'weave', repeat: 5 }));
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), knit);
      dome.scale.set(0.112, 0.118, 0.12);
      put(head, dome, [0, 0.088, -0.012], [-0.04, 0, 0], true);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.02, 0.038, 28), knitDark);
      band.scale.set(0.111, 1, 0.119);
      put(head, band, [0, 0.06, -0.012], [-0.04, 0, 0], true);
      for (let i = -3; i <= 3; i++)
        this.detail(seam(head, [[i * 0.028, 0.042, 0.1 - Math.abs(i) * 0.012],
          [i * 0.03, 0.078, 0.102 - Math.abs(i) * 0.013]], 0.0016, knit));
    } else if (head && a.hat === 4) {
      // Helmet (wardrobe 'Mũ bảo hiểm'): hard shell + rim + chin strap.
      // This used to ship as hat:3, which no renderer branch drew.
      const shellM = M(mat('#b8402f', 0.32, { metal: 0.08 }));
      const trimM = M(mat('#26262a', 0.7));
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.6), shellM);
      dome.scale.set(0.124, 0.13, 0.132);
      put(head, dome, [0, 0.092, -0.014], [-0.05, 0, 0], true);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.01, 0.016, 32), trimM);
      rim.scale.set(0.125, 1, 0.133);
      put(head, rim, [0, 0.068, -0.014], [-0.05, 0, 0], true);
      rbox(head, [0.09, 0.008, 0.045], 0.003, trimM, [0, 0.072, 0.128], [0.16, 0, 0], true);
      for (const sd of [-1, 1])
        seam(head, [[sd * 0.112, 0.062, -0.01], [sd * 0.082, -0.03, 0.028],
          [sd * 0.02, -0.078, 0.045]], 0.004, trimM);
    }
    // The male asset has no eyelash mesh, so a thin upper-lash seam
    // still defines his eye opening; the female asset ships real lashes.
    if (head && this.glbVariant !== 'vy') {
      const lashM = M(mat('#3a2a20', 0.85));
      for (const sd of [-1, 1]) {
        const cx = sd * 0.031;
        seam(head, [
          [cx - sd * 0.015, 0.05, 0.079], [cx - sd * 0.007, 0.0575, 0.084],
          [cx + sd * 0.004, 0.0585, 0.083], [cx + sd * 0.014, 0.053, 0.076],
          [cx + sd * 0.018, 0.049, 0.07],
        ], 0.00095, lashM);
      }
    }
    if (head && a.glasses > 0) {
      const frameM = M(mat('#2c2622', 0.45, { metal: 0.3 }));
      const lensM = M(new THREE.MeshStandardMaterial({
        color: a.glasses === 2 ? '#141d26' : '#a8c8d4', roughness: 0.12, metalness: 0.25,
        transparent: true, opacity: a.glasses === 2 ? 0.78 : GLB_ACCESSORY_FIT.glasses.lensOpacity,
      }));
      for (const sd of [-1, 1]) {
        const w = a.glasses === 2 ? 0.05 : 0.046, hh = a.glasses === 2 ? 0.037 : 0.034;
        const gz = 0.099, cy = GLB_ACCESSORY_FIT.glasses.cy; // r41: was 0.042, top bar across the pupil
        rbox(head, [w, hh, 0.0035], 0.009, lensM, [sd * 0.034, cy, gz], [0, sd * 0.1, 0]);
        // r41 full rim loop: top/bottom bars alone floated as two lines
        // with no side rims. One seam loop replaces both bars
        // (-1 draw, ~-400 tri per side vs the two rounded boxes).
        const hx = w / 2 + 0.002, hy = hh / 2 + 0.002, cx = sd * 0.034;
        seam(head, [
          [cx - hx + 0.007, cy + hy, gz + 0.001], [cx + hx - 0.007, cy + hy, gz + 0.001],
          [cx + hx, cy + hy - 0.007, gz + 0.001], [cx + hx, cy - hy + 0.007, gz + 0.001],
          [cx + hx - 0.007, cy - hy, gz + 0.001], [cx - hx + 0.007, cy - hy, gz + 0.001],
          [cx - hx, cy - hy + 0.007, gz + 0.001], [cx - hx, cy + hy - 0.007, gz + 0.001],
          [cx - hx + 0.007, cy + hy, gz + 0.001],
        ], 0.0023, frameM);
        seam(head, [[sd * (0.034 + w / 2), cy + hh / 2 - 0.004, gz - 0.002], [sd * 0.074, 0.056, 0.02], [sd * 0.075, 0.048, -0.03]], 0.0022, frameM);
      }
      rbox(head, [0.02, 0.0045, 0.005], 0.002, frameM, [0, 0.061, 0.094]);
    }
    // Belt band covers the Shirt/Pants material split line on the
    // one-piece male outfit (triangle-vote boundary reads sawtooth).
    if (this.glbVariant === 'minh') {
      // Hips bone local axes are not world-aligned; place the belt in
      // world space (bind pose) and counter-rotate the holder.
      const hipsBone = this.glbBones.get('Hips');
      let hips: THREE.Group | null = null;
      if (hipsBone) {
        hipsBone.updateWorldMatrix(true, false);
        const bw = new THREE.Vector3(), bq = new THREE.Quaternion();
        hipsBone.getWorldPosition(bw); hipsBone.getWorldQuaternion(bq);
        hips = new THREE.Group();
        hips.quaternion.copy(bq.invert());
        hips.position.copy(new THREE.Vector3(0, 1.024, 0.004).sub(bw).applyQuaternion(hips.quaternion));
        hipsBone.add(hips);
        this.accessoryHolders.push(hips);
      }
      if (hips) {
        const beltM = M(mat('#3a2b1e', 0.66, { tex: 'weave', repeat: 3 })); // r13 less saturated plank brown
        // Narrower + slightly larger ellipse than iteration 3: the
        // shirt poked through the side as a white patch (gate 00)
        // and the 5 cm band read as a plank. Tapered top follows the
        // waist; stitch seams top/bottom sell it as leather.
        // r13: 54mm band read as a dark plank girdle in the loco crop.
        // 42mm with a flared bottom ring: a straight 36mm band exposed
        // the sawtooth Shirt/Pants split triangles below it (r13 shot).
        // r29 ellipse +4-5mm: pale shirt triangles still poked through
        // the band's lower edge/sides in the close-upper gate shot.
        // r41: rx 0.178/height 50mm read as a floating girdle ring in
        // the 1920 close-up (waist ~0.155 half-width). Narrower ellipse
        // with a waist-like rx/rz ratio, 44mm tall; lower flare kept
        // so the Shirt/Pants split line stays covered.
        const belt = new THREE.Mesh(loft(
          GLB_ACCESSORY_FIT.belt.rings.map(r => ({ ...r })),
          { seg: 40, exp: 2.4, uvRep: 3 }), beltM);
        belt.castShadow = true;
        hips.add(belt);
        // r44 waistband skirts under the band: the r41-narrowed ring
        // left a red shirt triangle poking through the front lower
        // edge and a pale hem sliver above the side edge (1920
        // waist-close). Shirt-colour skirt peeks above the band as
        // the tucked shirt tail, pants-colour skirt below it as the
        // trouser waistband; both flare past the split line so no
        // sawtooth triangle can reach the surface. +2 draws, ~+380 tri.
        const W = GLB_ACCESSORY_FIT.waistband;
        // Radii stay INSIDE the belt band where they overlap it —
        // only the part beyond the band edge may show (first cut
        // flared past the band and read as a red/green sandwich
        // swallowing the belt in the after shot).
        const shirtSkirt = new THREE.Mesh(loft([
          { y: -0.004, rx: 0.16, rz: 0.14 },
          { y: 0.012, rx: 0.16, rz: 0.142 },
          { y: W.shirtTopY, rx: 0.154, rz: 0.135 },
        ], { seg: 32, rows: 3, exp: 2.4, uvRep: 3 }),
          M(mat(a.shirt, 0.92, { tex: 'weave', repeat: 3, dl: -0.13 }))); // GLB shirt tint renders darker than the raw colour; match it or the skirt is a bright strip
        hips.add(shirtSkirt);
        const pantsSkirt = new THREE.Mesh(loft([
          { y: W.pantsBotY, rx: W.skirtRx, rz: W.skirtRz },
          { y: -0.034, rx: 0.169, rz: 0.15 },
          { y: -0.012, rx: 0.164, rz: 0.146 },
        ], { seg: 32, rows: 3, exp: 2.4, uvRep: 3 }),
          M(mat(a.pants, 0.94, { tex: 'denim', repeat: 3, dl: -0.045 })));
        hips.add(pantsSkirt);
        // r44 lean follow registration (see updateGlb tail): without
        // it the Hips-only holder kept the ring horizontal while the
        // skinned torso leaned away — a detached plank in ride/drive.
        const spineBone = this.glbBones.get('Spine1');
        if (spineBone && hipsBone) {
          hips.updateWorldMatrix(true, false);
          spineBone.updateWorldMatrix(true, false);
          const hipsRef = new THREE.Quaternion(), spineRef = new THREE.Quaternion();
          const holderRef = new THREE.Quaternion();
          hipsBone.getWorldQuaternion(hipsRef);
          spineBone.getWorldQuaternion(spineRef);
          hips.getWorldQuaternion(holderRef);
          this.beltFollow = { holder: hips, hips: hipsBone, spine: spineBone, hipsRef, spineRef, holderRef };
        }
        const stitchM = M(mat('#7a5f42', 0.85)); // r41 pale tan read as a wire loop over the band edge
        for (const [sy, srx, srz] of [[-0.016, 0.1675, 0.1475], [0.007, 0.1625, 0.1425]] as const) { // stitch ring hugs band surface
          const seamPts: V3[] = [];
          for (let i = 0; i <= 24; i++) {
            const ang = (i / 24) * Math.PI * 2;
            seamPts.push([Math.sin(ang) * srx, sy, Math.cos(ang) * srz]);
          }
          this.detail(seam(hips, seamPts, 0.0011, stitchM));
        }
        const buckleM = M(mat('#8a8f94', 0.42, { metal: 0.7, desat: 0 }));
        rbox(hips, [0.034, 0.02, 0.007], 0.004, buckleM, [0, -0.002, 0.143]); // r41 buckle sized to the band, was a tiny tag
        rbox(hips, [0.022, 0.011, 0.004], 0.003, beltM, [0, -0.002, 0.146]);
      }
    }
    // r47 shirt placket + buttons (male asset): the collar V ran into
    // one smooth clay panel with no button stand — onesie read in
    // every front shot. Ribbon hugs the centre-front surface curve,
    // buttons are detail-LOD. Spine2 world-aligned holder like the
    // backpack straps; +1 draw, buttons detail only.
    if (this.glbVariant === 'minh') {
      const spineBone = this.glbBones.get('Spine2');
      if (spineBone) {
        spineBone.updateWorldMatrix(true, false);
        const bw = new THREE.Vector3(), bq = new THREE.Quaternion();
        spineBone.getWorldPosition(bw); spineBone.getWorldQuaternion(bq);
        const chest = new THREE.Group();
        chest.quaternion.copy(bq.invert());
        chest.position.copy(new THREE.Vector3(0, 1.04, 0).sub(bw)
          .applyQuaternion(chest.quaternion));
        spineBone.add(chest);
        this.accessoryHolders.push(chest);
        const P = GLB_ACCESSORY_FIT.placket;
        const placket = new THREE.Mesh(ribbon(
          [[0, P.topY + 0.03, 0.126], [0, P.topY, 0.141], [0, 0.2, 0.15],
           [0, 0.08, 0.146], [0, P.botY, 0.138]],
          [[0, 0.3, 1], [0, 0.15, 1], [0, 0, 1], [0, 0, 1], [0, -0.1, 1]],
          P.width, 0.004,
        ), M(mat(a.shirt, 0.92, { tex: 'weave', repeat: 3, dl: -0.085 }))); // r50 dl -0.07 red strip, -0.10 black strip, -0.02 brighter red: -0.085 sits between
        chest.add(placket);
        const btnM = M(mat('#2e2a26', 0.45, { desat: 0 }));
        for (let i = 0; i < P.buttons; i++) {
          const y = 0.27 - i * 0.085;
          const z = 0.15 - Math.abs(y - 0.2) * 0.055;
          this.detail(put(chest, new THREE.Mesh(withColorAttr(new THREE.CylinderGeometry(0.0062, 0.0062, 0.003, 12)), btnM), [0, y, z + 0.002], [Math.PI / 2, 0, 0])); // r50 round button: 13mm square read as a black tag at 1920
        }
      }
    }
    if (a.backpack > 0) {
      // r41: Spine2 local axes are not world-aligned, so chest-local
      // strap coords sliced diagonally through the torso (front straps
      // invisible, then poking out as shards when offset). Counter-
      // rotate the holder like the belt holder so buildBackpack coords
      // are world-aligned at bind pose, anchored at the chest pivot.
      const female = this.glbVariant === 'vy';
      const spineBone = this.glbBones.get('Spine2');
      let spine: THREE.Group | null = null;
      if (spineBone) {
        spineBone.updateWorldMatrix(true, false);
        const bw = new THREE.Vector3(), bq = new THREE.Quaternion();
        spineBone.getWorldPosition(bw); spineBone.getWorldQuaternion(bq);
        spine = new THREE.Group();
        spine.quaternion.copy(bq.invert());
        spine.position.copy(
          new THREE.Vector3(0, female ? 0.98 : 1.04, 0).sub(bw).applyQuaternion(spine.quaternion));
        spineBone.add(spine);
        this.accessoryHolders.push(spine);
      }
      if (spine) {
        if (female) spine.scale.set(0.86, 0.94, 0.9);
        this.buildBackpack(a.backpack, M(mat('#9aa0a4', 0.38, { metal: 0.75, desat: 0 })), M, spine, true, female);
      }
    }
    if (head && a.accessory === 2) {
      // Cloth mask (wardrobe 'Khẩu trang'): pleated panel + ear loops.
      // accessory:2 used to fall into the watch branch below.
      const maskM = M(mat('#7fa3a8', 0.95, { tex: 'weave', repeat: 3 }));
      const maskDark = M(mat('#64868c', 0.95, { tex: 'weave', repeat: 3 }));
      // z must clear the nose/cheeks (glasses sit at z 0.099); the first
      // cut at z 0.084 was sunk inside the face and invisible in shots.
      rbox(head, [0.088, 0.064, 0.014], 0.008, maskM, [0, -0.02, 0.112], [0.16, 0, 0], true);
      for (const sd of [-1, 1]) {
        rbox(head, [0.045, 0.058, 0.01], 0.006, maskM,
          [sd * 0.055, -0.016, 0.084], [0.1, sd * 0.62, 0], true);
        seam(head, [[sd * 0.072, 0.004, 0.058], [sd * 0.084, 0.03, -0.005],
          [sd * 0.074, -0.032, 0.042]], 0.0018, maskDark);
      }
      for (const py of [-0.006, -0.024])
        rbox(head, [0.08, 0.0035, 0.004], 0.0015, maskDark, [0, py, 0.121], [0.16, 0, 0]);
    }
    if (a.accessory === 1) {
      // r44: bone +Y runs toward the fingers, so the old holder at
      // y=-0.03 sat 3cm up the forearm inside the sleeve — band
      // hidden, only half the black face poked out of the cuff as a
      // blob (waist-close before). Sit distal of the cuff on wrist
      // skin: flat strap shell around the wrist (cylinder axis = bone
      // Y = arm axis), steel case + pale dial so it reads as a watch.
      const wrist = holder('LeftHand', [0, GLB_ACCESSORY_FIT.watchHolderY, 0]);
      if (wrist) {
        const bandM = M(mat('#2c2622', 0.6, { tex: 'weave', repeat: 2 }));
        bandM.side = THREE.DoubleSide;
        const band = new THREE.Mesh(
          new THREE.CylinderGeometry(GLB_ACCESSORY_FIT.watch.bandR, GLB_ACCESSORY_FIT.watch.bandR, 0.02, 20, 1, true),
          bandM);
        wrist.add(band);
        const face = new THREE.Mesh(
          new THREE.CylinderGeometry(GLB_ACCESSORY_FIT.watch.faceR, GLB_ACCESSORY_FIT.watch.faceR, 0.007, 20),
          M(mat('#8a9096', 0.32, { metal: 0.75, desat: 0 })));
        face.rotation.z = Math.PI / 2;
        face.position.set(GLB_ACCESSORY_FIT.watch.faceX, 0, 0);
        wrist.add(face);
        const dial = new THREE.Mesh(
          new THREE.CylinderGeometry(GLB_ACCESSORY_FIT.watch.faceR * 0.8, GLB_ACCESSORY_FIT.watch.faceR * 0.8, 0.002, 20),
          M(mat('#d8d2c2', 0.3, { desat: 0 })));
        dial.rotation.z = Math.PI / 2;
        dial.position.set(GLB_ACCESSORY_FIT.watch.faceX - 0.0035, 0, 0);
        this.detail(dial);
        wrist.add(dial);
      }
    }
    this.trimShadowCasters(4000); // rebuilt accessories must not re-add small casters
  }
  private snapshotPose() {
    if (!this.poseSnap || !this.glbRoot) return;
    const s = this.poseSnap;
    let o = 0;
    for (const b of this.poseSnapBones) {
      s[o++] = b.position.x; s[o++] = b.position.y; s[o++] = b.position.z;
      s[o++] = b.quaternion.x; s[o++] = b.quaternion.y;
      s[o++] = b.quaternion.z; s[o++] = b.quaternion.w;
    }
    const r = this.glbRoot;
    s[o++] = r.position.x; s[o++] = r.position.y; s[o++] = r.position.z;
    s[o++] = r.quaternion.x; s[o++] = r.quaternion.y;
    s[o++] = r.quaternion.z; s[o++] = r.quaternion.w;
    this.poseSnapValid = true;
  }
  private restorePose() {
    if (!this.poseSnapValid || !this.poseSnap || !this.glbRoot) return;
    const s = this.poseSnap;
    let o = 0;
    for (const b of this.poseSnapBones) {
      b.position.set(s[o], s[o + 1], s[o + 2]);
      b.quaternion.set(s[o + 3], s[o + 4], s[o + 5], s[o + 6]);
      o += 7;
    }
    this.glbRoot.position.set(s[o], s[o + 1], s[o + 2]);
    this.glbRoot.quaternion.set(s[o + 3], s[o + 4], s[o + 5], s[o + 6]);
    this.poseSnapValid = false;
  }
  private updateGlb(dt: number, anim: string, speed: number, snap = false) {
    if (!this.mixer || !this.glbRoot) return;
    // Undo last frame's additive layer (see poseSnap): the mixer
    // only rewrites properties whose accumulated value changed, so
    // without this, offsets on constant tracks accumulate forever.
    // This also undoes the landing dip on root.position, which the
    // old code subtracted every frame against the root damping —
    // equilibrium 0.27 m below ground (measured foot -0.27 m).
    this.restorePose();
    const spec = CLIP_MAP[anim] ?? CLIP_MAP.idle;
    // Air -> ground: start the landing dip (fallTime still holds the
    // finished fall's duration; the life layer resets it below).
    if (!snap && (this.prevAnim === 'jump' || this.prevAnim === 'fall')
      && anim !== 'jump' && anim !== 'fall') {
      this.landT = 0;
      this.landAmp = clamp(0.3 + this.fallTime * 1.1, 0.3, 1);
      this.landHipsW = 1;
    }
    const loco = anim === 'idle' || anim === 'walk' || anim === 'run'
      || anim === 'sprint';
    // yawRate/accelSm are differenced in update() (r38: the
    // procedural fallback needs them for seated lean too, and it
    // never reached this GLB-only block).
    this.gaitSpeedSm = snap ? speed
      : dampWeight(this.gaitSpeedSm, speed, dt, 12);
    if (loco) {
      if (this.glbMode !== 'loco' || snap) {
        // Enter blend space: fade out any single clip while the loco
        // weights ramp in over the same duration (locoFade — a
        // fadeIn interpolant would be killed by the per-frame
        // setEffectiveWeight below). Do NOT reset() the gait clips:
        // resuming their frozen time keeps gait phase continuous
        // across jump/fall/emote instead of snapping legs to phase 0.
        const still = ['wave', 'sit', 'phone', 'photo', 'crouch'];
        // Air exit fades faster: the fall clip's hips crumple must
        // not outlive the air-pose correction that was cancelling it
        // (hips sank to 0.59 m, feet -0.14 m, on a standing landing).
        this.locoFadeDur = still.includes(this.prevAnim) ? 0.4
          : this.prevAnim === 'jump' || this.prevAnim === 'fall' ? 0.18
          : 0.28;
        this.locoFade = snap ? 1 : 0;
        for (const [name, a] of this.actions)
          if (!['Idle', 'Walk', 'Run'].includes(name) && a.isRunning())
            a.fadeOut(snap ? 0 : this.locoFadeDur);
        for (const name of ['Idle', 'Walk', 'Run']) {
          const a = this.actions.get(name);
          // play() alone does not re-enable an action that a
          // completed fadeOut stopped (enabled=false, effective
          // weight pinned 0 — the character then poses on bind-pose
          // bleed + the fading clip). reset() did, but also zeroed
          // gait phase; set the flags directly instead.
          if (a && !a.isRunning()) { a.enabled = true; a.paused = false; a.play(); }
        }
        // Snap blend weights to the entry speed: locoW is stale from
        // before the clip (run weight after a long fall would run
        // the legs in place for ~0.3 s on a standing landing). The
        // locoFade ramp above is what makes this pop-free.
        stepLocoWeights(this.locoW, speed, dt, true);
        this.glbMode = 'loco';
        this.currentClip = '';
        if (!snap) this.lifeW = Math.min(this.lifeW, 0.25);
      }
      if (this.locoFade < 1)
        this.locoFade = Math.min(1, this.locoFade + dt / this.locoFadeDur);
      // Blend weights from speed alone (anim label lags the physics):
      // idle -> walk -> run with wide overlaps, no pop at thresholds.
      // The label no longer forces idle: a stale 'idle' label at
      // 2 m/s (remote lag, stop threshold) planted the feet while
      // the body kept moving — the stop-glide.
      stepLocoWeights(this.locoW, speed, dt, snap);
      const idleA = this.actions.get('Idle');
      const walkA = this.actions.get('Walk');
      const runA = this.actions.get('Run');
      if (idleA) { idleA.setEffectiveWeight(this.locoW.idle * this.locoFade); idleA.setEffectiveTimeScale(1); }
      if (walkA) {
        walkA.setEffectiveWeight(this.locoW.walk * this.locoFade);
        walkA.setEffectiveTimeScale(walkRate(this.gaitSpeedSm));
      }
      if (runA) {
        runA.setEffectiveWeight(this.locoW.run * this.locoFade);
        // Phase-lock run to walk so feet never double-step in the
        // blend. Clip phase origins differ: left foot reaches max
        // forward at walk phase 0.503 but run phase 0.619 (measured),
        // so the run clip must sit at walkPhase + 0.116. The old
        // hard time reset every frame also froze the
        // run clip to walk cadence, then released it in one frame
        // at walkW=0.02 (+10% cadence jump). Lock by rate instead:
        // match walk phase rate, correct phase error gradually, and
        // release to the natural run rate as walk weight fades.
        let runScale = runRate(this.gaitSpeedSm);
        if (walkA && this.locoW.walk > 0.02 && this.locoW.run > 0.02) {
          const wd = walkA.getClip().duration, rd = runA.getClip().duration;
          const target = (walkA.time / wd + 0.116) % 1;
          let err = target - (runA.time / rd) % 1;
          err -= Math.round(err); // wrap to [-0.5, 0.5]
          const locked = walkRate(this.gaitSpeedSm) * rd / wd
            * (1 + clamp(err * 2.2, -0.3, 0.3));
          const lockW = clamp(this.locoW.walk * 4, 0, 1);
          runScale += (locked - runScale) * lockW;
        }
        runA.setEffectiveTimeScale(runScale);
      }
      // Additive-layer phase, walk-equivalent (see gaitPhi): source
      // switch at walkW=0.02 is continuous because the lock keeps
      // runPhase = walkPhase + 0.116 while both weights are live.
      if (walkA && runA) {
        this.gaitPhase = this.locoW.walk > 0.02
          ? (walkA.time / walkA.getClip().duration) % 1
          : (runA.time / runA.getClip().duration) % 1 - 0.116;
      }
      this.prevAnim = anim;
    } else {
      if (this.glbMode === 'loco' || spec.clip !== this.currentClip) {
        const next = this.actions.get(spec.clip);
        if (next) {
          const still = ['wave', 'sit', 'phone', 'photo', 'crouch'];
          const fade = snap ? 0
            : still.includes(anim) || still.includes(this.prevAnim) ? 0.46
            : anim === 'jump' || anim === 'fall' ? 0.14 : 0.3;
          next.reset().setEffectiveWeight(1).setEffectiveTimeScale(1).play();
          if (fade > 0) next.fadeIn(fade);
          for (const [name, a] of this.actions)
            if (name !== spec.clip && a.isRunning()) a.fadeOut(fade);
          if (!snap) this.lifeW = Math.min(this.lifeW, 0.25);
          this.currentClip = spec.clip;
        }
        this.glbMode = 'clip';
        this.prevAnim = anim;
      }
      const action = this.actions.get(this.currentClip);
      if (action) {
        const target = clipRate(anim, speed);
        this.glbRate = snap ? target
          : this.glbRate + (target - this.glbRate) * (1 - Math.exp(-dt * 7));
        action.setEffectiveTimeScale(this.glbRate);
      }
    }
    // Vy rig stands ~2.5 cm high on the same clips (idle toe min
    // 0.066 m vs Minh 0.038, walk ankle min 0.123 vs 0.099 — the
    // hover read). Drop standing/loco clips only; seat/drive/swim
    // anchors are measured contracts and stay untouched.
    const vyDrop = this.glbVariant === 'vy' && (loco
      || anim === 'crouch' || anim === 'wave' || anim === 'dance'
      || anim === 'highfive' || anim === 'carry') ? -0.025 : 0;
    const ty = (spec.y ?? 0) + vyDrop, tz = spec.z ?? 0;
    if (snap) this.glbRoot.position.set(0, ty, tz);
    else {
      // 4.5/s, not 10/s: root offsets (sit/crouch/climb/drive)
      // must travel at crossfade speed — at 10/s the offset was
      // gone in 0.1 s while the clip blended for 0.4 s, sinking
      // toes 3-5 cm under the floor on every sit-stand/crouch exit.
      const k = 1 - Math.exp(-dt * 4.5);
      this.glbRoot.position.y += (ty - this.glbRoot.position.y) * k;
      this.glbRoot.position.z += (tz - this.glbRoot.position.z) * k;
    }
    this.mixer.update(dt);
    // Snapshot the pure mixer pose; life layer + landing dip offset
    // it for render and restorePose() undoes them next frame.
    this.snapshotPose();
    this.glbLifeLayer(anim, speed, dt);
    if (this.landT < 1) {
      // Landing absorption over ~0.3 s: root drops, knees/spine give,
      // then recover. Feet stay planted (root drop is small vs the
      // knee bend), so the weight reads without foot penetration.
      this.landT = Math.min(1, this.landT + dt / 0.3);
      const dip = Math.sin(this.landT * Math.PI) * this.landAmp;
      this.glbRoot.position.y -= dip * 0.04;
      const bend = (name: string, x: number) => {
        const b = this.glbBones.get(name);
        if (!b) return;
        _lifeEuler.set(x, 0, 0);
        b.quaternion.multiply(_lifeQuat.setFromEuler(_lifeEuler));
      };
      bend('LeftLeg', dip * 0.34); bend('RightLeg', dip * 0.3);
      bend('LeftUpLeg', -dip * 0.2); bend('RightUpLeg', -dip * 0.18);
      bend('Spine', dip * 0.1); bend('Head', -dip * 0.06);
    }
    // Hair secondary motion: tips trail speed, sway with gait, lag turns.
    const hairAmp = this.glbVariant === 'vy' ? 1.7 : 0.45;
    const swayX = (Math.sin(this.gaitPhase * Math.PI * 2) * 0.009
      * clamp(speed / 3, 0, 1.4) - this.yawRate * 0.012) * hairAmp;
    const swayZ = (-clamp(speed * 0.0045, 0, 0.026)
      + Math.sin(this.gaitPhase * Math.PI * 4) * 0.003
      * clamp(speed / 3, 0, 1)) * hairAmp;
    for (const u of this.hairUniforms) {
      u.uHairTime.value = this.clock;
      u.uHairSway.value.set(swayX, swayZ);
    }
    // r44 belt lean follow: blend the holder's world rotation from
    // the Hips delta toward the Spine1 delta so the belt + waistband
    // skirts tilt with the leaning torso instead of staying a
    // horizontal ring detached from shirt and pants (ride-lean
    // before shot). Delta-based from build references; zero alloc.
    const bf = this.beltFollow;
    if (bf && bf.holder.parent) {
      bf.hips.updateWorldMatrix(true, false);
      bf.spine.updateWorldMatrix(true, false);
      bf.hips.getWorldQuaternion(_beltQ);
      _beltQ.multiply(_aimQ.copy(bf.hipsRef).invert()); // hips delta
      bf.spine.getWorldQuaternion(_beltQ2);
      _beltQ2.multiply(_aimQ.copy(bf.spineRef).invert()); // spine delta
      _beltQ.slerp(_beltQ2, GLB_ACCESSORY_FIT.beltLeanBlend);
      _beltQ.multiply(bf.holderRef); // desired holder world quat
      bf.holder.parent.getWorldQuaternion(_aimQ).invert();
      bf.holder.quaternion.copy(_aimQ.multiply(_beltQ));
    }
  }
  /**
   * Small procedural offsets layered over the mocap clip each frame (the
   * mixer rewrites bone transforms first, so offsets never accumulate).
   * Only still/social poses get them — locomotion, driving, swimming and
   * climbing keep the authored clip untouched. This is what stops idle
   * reading as a frozen mannequin: breathing, weight shift, head drift.
   */
  /** Current direction of bone->child in character-group space
   * (forward +Z, left +X), written into _pitchDir. */
  private boneDir(name: string, childName: string): boolean {
    const bone = this.glbBones.get(name), child = this.glbBones.get(childName);
    if (!bone || !child) return false;
    bone.updateWorldMatrix(true, false); child.updateWorldMatrix(true, false);
    bone.getWorldPosition(_aimA); child.getWorldPosition(_pitchDir);
    _pitchDir.sub(_aimA);
    if (_pitchDir.lengthSq() < 1e-8) return false;
    _pitchDir.normalize();
    this.group.getWorldQuaternion(_aimQ).invert();
    _pitchDir.applyQuaternion(_aimQ);
    return true;
  }
  /** Rotate a bone so bone->child points along (dx,dy,dz) in group
   * space, blended by weight. Minimal-twist delta, so palm/knee
   * orientation from the clip survives; only the limb direction is
   * corrected. This is what fixes poses local Euler offsets cannot
   * reach reliably (bone local axes are not world-aligned). */
  private aimBone(name: string, childName: string,
    dx: number, dy: number, dz: number, weight: number) {
    if (weight <= 0.001 || !this.boneDir(name, childName)) return;
    const bone = this.glbBones.get(name)!;
    if (!bone.parent) return;
    this.group.getWorldQuaternion(_aimQ);
    _aimA.set(dx, dy, dz).normalize().applyQuaternion(_aimQ); // target, world
    _aimB.copy(_pitchDir).applyQuaternion(_aimQ); // current, world
    _aimQ2.setFromUnitVectors(_aimB, _aimA);
    if (weight < 1) { _aimQ.identity().slerp(_aimQ2, weight); _aimQ2.copy(_aimQ); }
    bone.getWorldQuaternion(_aimQ);
    _aimQ2.multiply(_aimQ); // desired world quat
    bone.parent.getWorldQuaternion(_aimQ).invert();
    bone.quaternion.copy(_aimQ.multiply(_aimQ2));
  }
  /** Aim a limb segment by sagittal pitch: pitch = atan2(z,-y) of the
   * segment (0 = straight down, + = forward). Target pitch is
   * pitch*k + m; lateral (x) component is scaled by latScale.
   * Returns the target pitch. */
  private aimPitch(name: string, childName: string, k: number, m: number,
    latScale: number, weight: number): number {
    if (!this.boneDir(name, childName)) return 0;
    const pitch = Math.atan2(_pitchDir.z, -_pitchDir.y);
    const target = pitch * k + m;
    const x = clamp(_pitchDir.x * latScale, -0.85, 0.85);
    const s = Math.sqrt(Math.max(0.05, 1 - x * x));
    this.aimBone(name, childName, x, -s * Math.cos(target), s * Math.sin(target), weight);
    return target;
  }
  private glbLifeLayer(anim: string, speed = 0, dt = 0) {
    const t = this.clock;
    // Air-pose weight: ramps in fast on jump/fall, decays on landing
    // so the correction never pops against the clip crossfade.
    if (anim === 'jump' || anim === 'fall') {
      this.airTime += dt;
      this.fallTime = anim === 'fall' ? this.fallTime + dt : 0;
      // Faster in than out: every frame below full weight is a frame
      // of the mocap zombie arms showing through the crossfade.
      this.airW += (1 - this.airW) * (1 - Math.exp(-dt * 20));
    } else {
      this.airTime = 0; this.fallTime = 0;
      this.airW *= Math.exp(-dt * 11);
      if (this.airW < 0.01) this.airW = 0;
      // Hold full correction until the loco crossfade ends,
      // then release: decaying in parallel let the fall crumple
      // pull the pelvis to 0.77 m mid-blend (toe -0.05 m).
      if (this.locoFade >= 1)
        this.landHipsW = Math.max(0, this.landHipsW - dt / 0.12);
    }
    // Layer weights ramp instead of switching on the anim label or
    // the crossfade end (both popped). Targets follow the clip
    // blend itself, so start/stop/land/emote all cross-fade the
    // additive layer at the same rate as the mocap underneath.
    this.lifeW = dampWeight(this.lifeW, 1, dt, 8);
    const locoMode = this.glbMode === 'loco';
    const gaitTarget = locoMode
      ? (this.locoW.walk + this.locoW.run) * (1 - this.airW) : 0;
    // Crouch gets only a third of the standing contrapposto layer:
    // full weight dropped the hips 2.5 cm and bent the free knee
    // 0.21 rad on top of the crouch clip, pushing the left toe
    // 9 cm under the floor (measured toe min -0.087 m).
    const idleTarget = (locoMode ? this.locoW.idle
      : anim === 'crouch' ? 0.3 : 0) * (1 - this.airW);
    this.gaitLayerW = dampWeight(this.gaitLayerW, gaitTarget, dt, 8);
    this.idleLayerW = dampWeight(this.idleLayerW, idleTarget, dt, 8);
    const gaitW = this.gaitLayerW * this.lifeW;
    const idleW = this.idleLayerW * this.lifeW;
    // rot() offsets are scaled by the active section's layer weight.
    let rotScale = 1;
    const rot = (name: string, x: number, y: number, z: number) => {
      const b = this.glbBones.get(name);
      if (!b || rotScale < 0.004) return;
      _lifeEuler.set(x * rotScale, y * rotScale, z * rotScale);
      b.quaternion.multiply(_lifeQuat.setFromEuler(_lifeEuler));
    };
    // Finger relaxation toward bind pose, per activity: open/soft hands
    // for social + locomotion, keep the grip for drive/climb/carry/phone.
    // Relax alone leaves fingers straight and spread (stiff), so a gentle
    // uniform curl is layered back on for resting/locomotion hands —
    // together they read as a natural relaxed hand instead of a claw or
    // a starfish. Wave stays open; drive grips the rim without fisting.
    const relax = anim === 'wave' || anim === 'highfive' || anim === 'dance' ? 0.8
      : anim === 'idle' || anim === 'crouch' || anim === 'sit' || anim === 'passenger' ? 0.58
      : anim === 'walk' ? 0.6
      : anim === 'run' || anim === 'sprint' || anim === 'jump' || anim === 'fall' ? 0.52
      : anim === 'swim' ? 0.7
      : 0.06;
    const curlBase = anim === 'drive' || anim === 'ride' ? 0.3
      : anim === 'run' || anim === 'sprint' ? 0.38
      : anim === 'wave' || anim === 'highfive' ? 0.05
      : anim === 'idle' || anim === 'walk' || anim === 'sit' || anim === 'passenger'
        || anim === 'crouch' ? 0.32
      : 0;
    for (const [name, bind] of this.glbFingerBind) {
      const b = this.glbBones.get(name);
      if (!b) continue;
      // Thumb bind pose splays sideways (stiff starfish in the gate
      // close-up): relax it less than the fingers and oppose it
      // toward the palm instead of slerping fully to bind.
      const thumb = name.includes('Thumb');
      b.quaternion.slerp(bind, thumb ? relax * 0.3 : relax);
      if (curlBase > 0) {
        const joint = Number(name.slice(-1));
        // Per-finger curl cascade (index straighter, pinky curls most)
        // + tip joints included: uniform curl read as a stiff claw.
        const fingerK = name.includes('Index') ? 0.72
          : name.includes('Middle') ? 0.92
          : name.includes('Ring') ? 1.08 : 1.24;
        const curl = thumb ? curlBase * 0.9
          : curlBase * fingerK * (joint === 1 ? 1 : joint === 2 ? 1.12 : joint === 3 ? 0.72 : 0.4);
        const oppose = thumb && joint === 1
          ? (name.startsWith('Left') ? 0.62 : -0.62) * Math.min(1.4, curlBase / 0.16)
          : 0;
        _lifeEuler.set(-curl, 0, oppose);
        b.quaternion.multiply(_lifeQuat.setFromEuler(_lifeEuler));
      }
    }
    // Soft elbows + wrist lag: mocap arms hang/run with locked elbows and
    // rigid wrists, a big part of the stiff read. Small local offsets
    // only; locomotion keeps the authored swing.
    // Clavicles/Spine1: blend the clip pose mostly back to bind
    // (female idle track raises the left arm; full reset froze the
    // shoulders stiff, no reset leaves a zombie arm). Spine1 keeps
    // more mocap so the upper torso still breathes/sways with gait.
    for (const [name, bind] of this.glbBindQuat) {
      const b = this.glbBones.get(name);
      if (b) b.quaternion.slerp(bind, name === 'Spine1' ? 0.5 : 0.82);
    }
    {
      // Soft-elbow amount follows the layer weights, not the label,
      // so it cross-fades through start/stop/emote with the clips.
      const seated = anim === 'sit' || anim === 'passenger'
        || anim === 'crouch' ? this.lifeW : 0;
      const elbow = -(0.11 * Math.max(idleW, seated)
        + gaitW * (0.07 - 0.02 * this.locoW.run));
      if (elbow < -0.004) {
        // Asymmetric soft elbows + slight pronation: mirrored locked
        // arms hanging parallel is the mannequin idle.
        const asym = 0.3 + 0.7 * idleW;
        rot('LeftForeArm', elbow * (1 + 0.55 * asym), 0.10 * asym * Math.max(idleW, seated), 0);
        rot('RightForeArm', elbow * (1 - 0.35 * asym), -0.07 * asym * Math.max(idleW, seated), 0);
      }
      if (gaitW > 0.01) {
        rotScale = gaitW;
        // Gait phase normalized to the legs: phi=0 at left-foot max
        // forward (heel strike), 0.25 left mid-stance, 0.5 right
        // strike. gaitPhase is already walk-equivalent (see
        // gaitPhi), so the offset is a constant 0.503 at any blend.
        const runW = this.locoW.run;
        const phi = this.gaitPhase - 0.503;
        const legL = Math.cos(phi * Math.PI * 2); // +1: left leg forward
        const midL = Math.sin(phi * Math.PI * 2); // +1: left mid-stance
        // Arms trail the legs slightly (shoulder girdle lag).
        const armL = Math.cos((phi - 0.05) * Math.PI * 2);
        const effort = clamp(this.gaitSpeedSm / 4.6, 0.25, 1.25);
        const sprintK = sstep(5.5, 8.2, this.gaitSpeedSm);
        // Stride/arm amplification only once actually moving: at a
        // 0.4 m/s shuffle the full aim swung arms and lengthened
        // steps the ground speed never asked for (foot slide).
        const speedK = sstep(0.25, 1.5, this.gaitSpeedSm);
        const leanSpeed = this.gaitSpeedSm;
        // Wrist lag + pronation (palms turn in toward the thigh as the
        // arm swings through; flat palms-forward hands read stiff).
        rot('LeftHand', -armL * 0.11, 0.14 - armL * 0.05, -armL * 0.03);
        rot('RightHand', armL * 0.11, -0.14 - armL * 0.05, armL * 0.03);
        // Pelvis yaw follows the leg swing, spine counter-rotates,
        // pelvis rolls toward the stance leg, head stays level.
        // Forward lean grows with speed (walk upright, sprint pitched
        // into the run); the mocap torso alone stayed near-vertical at
        // every speed, which read as gliding upright at sprint.
        const lean = clamp((leanSpeed - 1.6) * 0.028, 0, 0.2);
        rot('Hips', lean * 0.35, -legL * 0.045 * effort, midL * 0.03 * effort);
        rot('Spine', 0.02 * effort + lean * 0.4, legL * 0.05 * effort, -midL * 0.022 * effort);
        rot('Spine2', 0.015 + 0.06 * effort + lean * 0.45, legL * 0.045 * effort, 0);
        rot('Spine1', 0.012 * effort, legL * 0.03 * effort, 0);
        rot('Neck', -0.02 * effort - lean * 0.2, -legL * 0.02 * effort, -midL * 0.012 * effort);
        // head counter-bob at twice stride freq sells weight transfer
        rot('Head', -0.01 - 0.03 * effort - lean * 0.3
          + Math.sin(phi * Math.PI * 4) * 0.012 * effort,
          -legL * 0.018 * effort, -midL * 0.01 * effort);
        // Clavicles swing with the arms: locked shoulders were a core
        // stiff read in walk/run.
        rot('LeftShoulder', -armL * 0.05 * effort, -armL * 0.03 * effort,
          midL * 0.03 * effort);
        rot('RightShoulder', armL * 0.05 * effort, armL * 0.03 * effort,
          midL * 0.03 * effort);
        // Arm swing by aim, not Euler offsets. Measured mocap: walk
        // elbows near-locked (mean 164/154 deg) with the right arm
        // barely swinging; run hands never pass behind the hips
        // (handFwd min +0.09/-0.04 m, swing amp 0.33 m vs walk 0.61)
        // — held in front of the belly, the stiff/zombie pump.
        // Amplify upper-arm pitch around a speed-dependent centre and
        // set elbow bend from gait phase (bend grows as the hand
        // comes forward), with slight L/R asymmetry. Weight leaves
        // some mocap micro-motion; airW suppresses it on landing.
        const aimW = 0.88 * gaitW;
        const armK = 1 + (0.06 + runW * (0.34 + sprintK * 0.1)) * speedK;
        const armM = (-0.05 + runW * 0.49 + sprintK * 0.08) * speedK;
        const bendBase = 0.34 + runW * 0.91 + sprintK * 0.08;
        const bendSwing = 0.14 + runW * 0.28;
        for (const [side, leg] of [[1, armL], [-1, -armL]] as const) {
          const arm = side > 0 ? 'LeftArm' : 'RightArm';
          const fore = side > 0 ? 'LeftForeArm' : 'RightForeArm';
          const hand = side > 0 ? 'LeftHand' : 'RightHand';
          const asym = side > 0 ? 1 : 0.94;
          const upper = this.aimPitch(arm, fore, armK * asym,
            armM - leg * 0.07 * (1 - runW * 0.5), side > 0 ? 0.95 : 0.82, aimW);
          // Elbow opens as the hand swings back past the hip and
          // closes as it drives forward — a fixed bend keeps the
          // forearm pointing forward all cycle (hands never behind
          // the hips, the held-in-front pump).
          const bend = (bendBase - leg * bendSwing) * asym;
          this.aimPitch(fore, hand, 0, upper + bend, 0.9, aimW);
        }
        // Leg stride lengthening by aim: cadence is now human (see
        // walkRate/runRate), so the foot must travel further per step
        // or it skates. Amplify thigh pitch (more forward knee-drive
        // than backward extension at sprint), deepen swing knee bend,
        // and never let the knee lock straight (walk measured 180).
        for (const side of [1, -1] as const) {
          const thighK = thighAmpK(this.gaitSpeedSm, runW, sprintK,
            side, this.glbVariant === 'vy');
          const up = side > 0 ? 'LeftUpLeg' : 'RightUpLeg';
          const shin = side > 0 ? 'LeftLeg' : 'RightLeg';
          const foot = side > 0 ? 'LeftFoot' : 'RightFoot';
          let thighPitch = 0, shinPitch = 0;
          if (this.boneDir(up, shin))
            thighPitch = Math.atan2(_pitchDir.z, -_pitchDir.y);
          if (this.boneDir(shin, foot))
            shinPitch = Math.atan2(_pitchDir.z, -_pitchDir.y);
          // thighAmpK already encodes the speed curve (incl. k<1
          // step-shortening at slow walk); no extra speedK dilution.
          const k = thighPitch > 0 ? thighK + sprintK * 0.18
            : thighK - sprintK * 0.08;
          const thigh = this.aimPitch(up, shin, k, 0,
            1 - runW * 0.16, 0.9 * gaitW);
          const bend = clamp((thighPitch - shinPitch)
            * (1.04 + runW * 0.14 + sprintK * 0.1), 0.09, 2.15);
          this.aimPitch(shin, foot, 0, thigh - bend, 1, 0.9 * gaitW);
        }
        // Legs: mocap retarget splays the feet (measured walk toe-out
        // L +10..23°, run stance 0.33m vs 0.22m hips — the 'chân bè'
        // read from behind). Adduct the hips slightly and counter-yaw
        // the feet toward the travel direction; knees track inward
        // with the thigh. Mixer rewrites leg bones every loco frame,
        // so these offsets never accumulate.
        // Walk clip carries the toe-out; run clip is already near
        // neutral, so scale by walk weight or run goes toe-in.
        const legFix = effort * (0.25 + 0.75 * this.locoW.walk);
        const adduct = 0.034 * legFix + 0.018 * runW * effort;
        rot('LeftUpLeg', 0, 0.06 * legFix, -adduct);
        rot('RightUpLeg', 0, -0.06 * legFix, adduct);
        rot('LeftFoot', 0, 0.085 * legFix, 0);
        rot('RightFoot', 0, -0.085 * legFix, 0);
        // Toe roll: toes bend at push-off, flatten at heel strike, in
        // anti-phase per foot — a rigid shoe through stance is the
        // glide read even when the ankle clip is right.
        // Toe-off at phi~0.45 (left) / 0.95 (right).
        const toeL = Math.pow(Math.max(0, Math.cos((phi - 0.45) * Math.PI * 2)), 2) * 0.34 * effort;
        const toeR = Math.pow(Math.max(0, Math.cos((phi - 0.95) * Math.PI * 2)), 2) * 0.34 * effort;
        rot('LeftToeBase', -toeL, 0, 0);
        rot('RightToeBase', -toeR, 0, 0);
        const hips = this.glbBones.get('Hips');
        if (hips) {
          hips.position.x += midL * 0.018 * effort * gaitW; // weight over stance foot
          // vertical double-bounce: lowest at double support (phi 0/.5),
          // rise at mid-stance — flat pelvis height is the glide read.
          // Small: the clip already bobs 5-8 cm, this only phase-aligns.
          hips.position.y += -Math.cos(phi * Math.PI * 4) * 0.007 * effort * gaitW;
        }
      }
      rotScale = 1;
      // Turn lean (into the turn, scaled by speed) + accel/decel pitch:
      // without these the body yaws like a chess piece. Scaled by the
      // loco layer weight so it fades with the blend, not the label;
      // spine/head yaw into the turn is clamped (yawRate spikes to
      // the 6 rad/s differencing cap on a mouse flick).
      const locoWgt = Math.max(gaitW, idleW);
      if (locoWgt > 0.01) {
        rotScale = locoWgt;
        const leanZ = clamp(-this.yawRate * clamp(this.gaitSpeedSm, 0, 5) * 0.016, -0.16, 0.16);
        const leanX = clamp(this.accelSm * 0.014, -0.07, 0.09) * gaitW;
        if (leanZ || leanX || Math.abs(this.yawRate) > 0.05) {
          rot('Hips', leanX * 0.4, 0, leanZ * 0.45);
          rot('Spine', leanX * 0.6, clamp(this.yawRate * 0.02, -0.07, 0.07), leanZ * 0.55);
          rot('Head', -leanX * 0.4, clamp(this.yawRate * 0.05, -0.2, 0.2), -leanZ * 0.3);
        }
        rotScale = 1;
      }
      rotScale = this.lifeW;
      if (anim === 'wave' || anim === 'highfive') {
        rot('Head', -0.02, -0.05, 0.045);
        rot('Spine2', 0, -0.04, 0.02);
      }
      if (anim === 'sit' || anim === 'passenger') {
        rot('Spine2', 0.03 + Math.sin(t * 1.45) * 0.008, Math.sin(t * 0.3) * 0.02, 0);
        rot('Head', 0.02, Math.sin(t * 0.23) * 0.05, Math.sin(t * 0.31) * 0.015);
      }
      if (anim === 'drive' || anim === 'ride' || anim === 'passenger') {
        // r38 seated lean: torso rolls/pitches with the vehicle
        // instead of staying upright over a leaning bike (hips take
        // part, spine the rest, head counter-rolls to keep the
        // horizon and yaws into the turn). Hands stay nearer the
        // bar/rim plane because the shoulders roll with it.
        const [roll, pitch] = rideLeanAngles(this.yawRate,
          Math.abs(speed), this.accelSm, anim);
        if (roll || pitch) {
          rot('Hips', pitch * 0.35, 0, roll * 0.45);
          rot('Spine', pitch * 0.65, 0, roll * 0.55);
          rot('Spine2', pitch * 0.4, 0, roll * 0.25);
          rot('Head', -pitch * 0.5,
            clamp(this.yawRate * 0.06, -0.18, 0.18)
              * (anim === 'ride' ? 1 : 0.4), -roll * 0.35);
        }
        if (anim === 'drive') {
          // pronate wrists so palms wrap the rim instead of fisting beside it
          rot('LeftHand', 0, 0.22, 0.08);
          rot('RightHand', 0, -0.22, -0.08);
          rot('Head', 0.015, Math.sin(t * 0.4) * 0.045, 0);
        }
      }
      rotScale = 1;
    }
    if (this.airW > 0.01) {
      // Air pose (jump/fall). The mocap clips raise both arms straight
      // forward at chest height, elbows near-locked, legs symmetric
      // and splayed (measured handFwd +0.55 m, handUp +0.43 m, stance
      // 0.50 m — the zombie jump), and the fall clip then drops the
      // hips 0.3 m+ into a crumple while still airborne. Aim limbs to
      // a natural air pose instead: arms down and opened to the
      // sides with bent elbows, legs tucked staggered (front knee up,
      // trail leg extended back), opening wider and reaching down
      // for landing as fall progresses. Standing jumps tuck both
      // legs and open the arms more. Blend by fallTime; airW ramps
      // the whole correction in/out so nothing pops.
      const w = 0.96 * this.airW;
      const fallK = anim === 'fall' ? sstep(0.02, 0.38, this.fallTime) : 0;
      const runK = sstep(0.8, 2.5, speed); // 0 standing, 1 running jump
      const longK = anim === 'fall' ? sstep(0.7, 1.4, this.fallTime) : 0;
      const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
      const armPose = (side: number) => airArmPose(side, runK, fallK, longK);
      const wobble = longK * Math.sin(t * 6.1) * 0.13; // balance flail, long fall only
      for (const side of [1, -1] as const) {
        const [pitch, out, bend, foreOut] = armPose(side);
        const p = pitch + (side > 0 ? wobble : -wobble);
        const dir = (pt: number, o: number): [number, number, number] =>
          [side * Math.sin(o), -Math.cos(o) * Math.cos(pt), Math.cos(o) * Math.sin(pt)];
        this.aimBone(side > 0 ? 'LeftArm' : 'RightArm',
          side > 0 ? 'LeftForeArm' : 'RightForeArm', ...dir(p, out), w);
        this.aimBone(side > 0 ? 'LeftForeArm' : 'RightForeArm',
          side > 0 ? 'LeftHand' : 'RightHand', ...dir(p + bend, foreOut), w);
        rot(side > 0 ? 'LeftHand' : 'RightHand', -0.12, side * 0.18, 0);
      }
      const legPose = (side: number) => airLegPose(side, runK, fallK,
        longK * Math.sin(t * 5.2) * 0.22 * side);
      for (const side of [1, -1] as const) {
        const [pitch, bend, out] = legPose(side);
        const dir = (pt: number, o: number): [number, number, number] =>
          [side * Math.sin(o), -Math.cos(o) * Math.cos(pt), Math.cos(o) * Math.sin(pt)];
        this.aimBone(side > 0 ? 'LeftUpLeg' : 'RightUpLeg',
          side > 0 ? 'LeftLeg' : 'RightLeg', ...dir(pitch, out), w);
        this.aimBone(side > 0 ? 'LeftLeg' : 'RightLeg',
          side > 0 ? 'LeftFoot' : 'RightFoot', ...dir(pitch - bend, out * 0.7), w);
        // toes point down in the air, flatten toward landing
        rot(side > 0 ? 'LeftFoot' : 'RightFoot', 0.34 * (1 - fallK * 0.75), 0, 0);
      }
      // Torso: slight forward pitch on the jump, opening up in fall;
      // head keeps looking where it is going.
      const torsoPitch = lerp(0.07, 0.09, fallK) * this.airW;
      rot('Spine', torsoPitch * 0.5, 0, 0);
      rot('Spine2', torsoPitch * 0.6, 0, 0);
      rot('Head', -torsoPitch * 0.7 + fallK * 0.06, 0, 0);
    }
    // Hips height is gated separately from the air pose above: only
    // the pelvis correction is held through the landing crossfade
    // (landHipsW). Holding the whole air block kept the unscaled
    // hand/foot rot() offsets alive after touchdown — toes pointed
    // 0.34 rad down and wrists twisted while already running.
    if (this.airW > 0.01 || this.landHipsW > 0.01) {
      // Physics moves the group, so the pelvis must stay at standing
      // height relative to it — cancel the clips' rise (jump) and
      // crumple drop (fall) instead of floating/sinking.
      const hips = this.glbBones.get('Hips');
      if (hips) {
        hips.updateWorldMatrix(true, false);
        hips.getWorldPosition(_aimA);
        this.group.getWorldPosition(_aimB);
        const target = ((this.glbVariant === 'vy' ? 0.9 : 0.95)
          + (anim === 'jump' ? 0.03 : 0)) * this.group.scale.y;
        // Held through the landing crossfade via landHipsW: the
        // fall crumple outlives airW and sank the pelvis 26 cm.
        const hipsW = Math.max(this.airW, this.landHipsW);
        hips.position.y += clamp(target - (_aimA.y - _aimB.y), -0.12, 0.85)
          * hipsW;
        hips.position.z += clamp(-(_aimA.z - _aimB.z), -0.2, 0.2) * hipsW;
      }
    }
    if (idleW > 0.01) {
      rotScale = idleW;
      // Breathing with a slower exhale than inhale (asymmetric phase)
      const bp = t * 1.35;
      const breath = Math.sin(bp) + Math.sin(bp * 2) * 0.18;
      // Weight shift as stance changes, not a sine sway: hold one hip
      // for several seconds, transfer over ~1.2 s, hold the other.
      const stanceSeg = Math.floor(t / 5.4);
      const stanceHash = (n: number) => {
        const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
        return (x - Math.floor(x)) * 2 - 1;
      };
      const stanceT = clamp((t % 5.4) / 1.2, 0, 1);
      const stanceEase = stanceT * stanceT * (3 - 2 * stanceT);
      const shift = stanceHash(stanceSeg - 1)
        + (stanceHash(stanceSeg) - stanceHash(stanceSeg - 1)) * stanceEase;
      // Contrapposto: pelvis rolls/shifts toward the loaded leg,
      // shoulders counter-roll, free knee softens, free foot turns
      // out. The old amplitudes (1-2 cm, ~1 deg) were invisible, so
      // idle read as a symmetric mannequin however long it ran.
      const freeL = clamp(0.5 - shift * 0.5, 0, 1); // shift>0: weight on left
      const freeR = clamp(0.5 + shift * 0.5, 0, 1);
      rot('Spine2', breath * 0.024 + Math.abs(shift) * 0.016, shift * 0.066, -shift * 0.052);
      rot('Spine', breath * 0.014, shift * 0.04, -shift * 0.028);
      rot('Neck', breath * 0.006, -shift * 0.03, shift * 0.016);
      // head micro-motion: slow wander + tiny tremor, never frozen;
      // head tilts toward the loaded side and counter-yaws the pelvis
      rot('Head', 0.02 + Math.sin(t * 0.53 + 1.2) * 0.032 + Math.sin(t * 2.3) * 0.0035,
        Math.tanh(Math.sin(t * 0.21) + Math.sin(t * 0.083) * 0.7) * 0.098
          - shift * 0.058 + Math.sin(t * 1.9 + 0.7) * 0.004,
        Math.sin(t * 0.31) * 0.034 + shift * 0.042);
      rot('LeftShoulder', breath * 0.014, 0, 0.03 - Math.max(0, shift) * 0.045);
      rot('RightShoulder', breath * 0.014, 0, -0.03 + Math.max(0, -shift) * 0.045);
      rot('Spine1', breath * 0.01, shift * 0.032, -shift * 0.024);
      // Arm pose family rotates with the stance segment and eases
      // across the transfer: hang / one forearm bent to the waist /
      // both forearms low-folded / one hand back. Mirrored hanging
      // arms for minutes at a time was the mannequin tell.
      const poseOf = (seg: number) => {
        const h = Math.abs(Math.sin(seg * 78.233 + 12.9) * 43758.5453) % 1;
        return Math.floor(h * 4);
      };
      const armPose = (kind: number, side: number) => {
        // [shoulderX, shoulderZ, elbow] offsets for one arm
        if (kind === 1 && side > 0) return [0.05, 0.10, -0.64]; // hand to waist
        if (kind === 2) return [-0.02, -0.01, -0.46]; // low folded forearms, not pressed into ribs
        if (kind === 3 && side < 0) return [0.15, 0.06, -0.22]; // hand drifted back
        return [0.03, 0.045, -0.40]; // r4 hang: 0.085 read as stiff A-pose, elbows locked straight in crop
      };
      const kindA = poseOf(stanceSeg - 1), kindB = poseOf(stanceSeg);
      for (const [side, arm, fore] of [[1, 'LeftArm', 'LeftForeArm'],
        [-1, 'RightArm', 'RightForeArm']] as const) {
        const a = armPose(kindA, side), b = armPose(kindB, side);
        const px = a[0] + (b[0] - a[0]) * stanceEase;
        const pz = a[1] + (b[1] - a[1]) * stanceEase;
        const pe = a[2] + (b[2] - a[2]) * stanceEase;
        rot(arm, px + Math.sin(t * (side > 0 ? 0.87 : 0.79) + (side > 0 ? 0 : 1.7)) * 0.022,
          side * 0.03, side * (pz + breath * 0.012));
        rot(fore, pe, side * -0.05, 0);
        rot(side > 0 ? 'LeftHand' : 'RightHand',
          Math.sin(t * 0.63 + side) * 0.03, side * 0.10, 0);
      }
      // Free leg: thigh drifts forward a touch, knee softens, ankle
      // relaxes, toes turn out; loaded leg stays straight under hips.
      rot('LeftUpLeg', -0.072 * freeL, 0.06 * freeL, -0.045 - 0.016 * freeL);
      rot('RightUpLeg', -0.072 * freeR, -0.06 * freeR, 0.045 + 0.016 * freeR);
      rot('LeftLeg', 0.21 * freeL, 0, 0);
      rot('RightLeg', 0.21 * freeR, 0, 0);
      rot('LeftFoot', -0.05 * freeL, 0.10 * freeL, 0);
      rot('RightFoot', -0.05 * freeR, -0.10 * freeR, 0);
      const hips = this.glbBones.get('Hips');
      if (hips) {
        hips.position.x += shift * 0.054 * idleW;
        hips.position.y += (breath * 0.003 - Math.abs(shift) * 0.025) * idleW;
        hips.position.z += Math.abs(shift) * 0.010 * idleW;
      }
      rot('Hips', Math.abs(shift) * 0.02, shift * 0.066, shift * 0.098);
      // Turn-in-place shuffle: the group yaws under planted feet
      // (displayYaw turns even standing), so the soles pivot-slide
      // like a chess piece. Alternate small foot lifts at a rate
      // tied to yaw speed — reads as stepping around. Only while
      // essentially stationary; gait covers turning while moving.
      if (Math.abs(this.yawRate) > 0.6 && this.gaitSpeedSm < 0.5) {
        this.stepPhase += dt * Math.abs(this.yawRate) * 0.55;
        const amp = sstep(0.6, 2.4, Math.abs(this.yawRate));
        const liftL = Math.pow(Math.max(0, Math.sin(this.stepPhase * Math.PI * 2)), 1.5) * amp;
        const liftR = Math.pow(Math.max(0, -Math.sin(this.stepPhase * Math.PI * 2)), 1.5) * amp;
        rot('LeftUpLeg', -0.17 * liftL, 0, 0);
        rot('RightUpLeg', -0.17 * liftR, 0, 0);
        rot('LeftLeg', 0.34 * liftL, 0, 0);
        rot('RightLeg', 0.34 * liftR, 0, 0);
        rot('LeftFoot', 0.12 * liftL, 0, 0);
        rot('RightFoot', 0.12 * liftR, 0, 0);
        if (hips) hips.position.y += Math.max(liftL, liftR) * 0.012 * idleW;
      }
      rotScale = 1;
    }
    // Head look (optional target set by the game; zero = ahead).
    // Split spine/neck/head so the turn reads through the torso,
    // clamped well inside neck range; smoothed so a target snap
    // never pops the head. Skipped in air/drive/swim/climb, where
    // the clip owns the head.
    this.lookYawSm = dampWeight(this.lookYawSm,
      clamp(this.lookYaw, -0.65, 0.65), dt, 6);
    this.lookPitchSm = dampWeight(this.lookPitchSm,
      clamp(this.lookPitch, -0.38, 0.38), dt, 6);
    if ((Math.abs(this.lookYawSm) > 0.002
      || Math.abs(this.lookPitchSm) > 0.002)
      && anim !== 'jump' && anim !== 'fall' && anim !== 'drive'
      && anim !== 'swim' && anim !== 'climb') {
      rotScale = this.lifeW;
      rot('Spine2', this.lookPitchSm * 0.12, this.lookYawSm * 0.18, 0);
      rot('Neck', this.lookPitchSm * 0.3, this.lookYawSm * 0.3, 0);
      rot('Head', this.lookPitchSm * 0.58, this.lookYawSm * 0.52, 0);
      rotScale = 1;
    }
    // Resting expression: a faint smile keeps the face alive, but the
    // previous smile+press+stretch+jawOpen stack pushed Vy's full lips
    // into a glossy pout. Keep every mouth morph near neutral at rest.
    const smileBase = anim === 'wave' || anim === 'highfive' || anim === 'dance' ? 0.26
      : this.glbVariant === 'vy' ? 0.055 : 0.04;
    const smile = smileBase + Math.sin(t * 0.43 + 1.1) * 0.018
      + Math.sin(t * 1.7) * 0.006;
    // True saccades on the eye bones: hold a fixation 0.7-2.2 s, then
    // jump in ~70 ms. The old tanh-of-sines gaze drifted continuously,
    // which reads as a doll stare sliding around. Deterministic hash
    // per fixation segment (no per-frame allocation, no Math.random).
    const fixHash = (n: number, salt: number) => {
      const x = Math.sin(n * 127.1 + salt * 311.7) * 43758.5453;
      return (x - Math.floor(x)) * 2 - 1;
    };
    const fixDur = 1.45;
    const fixSeg = Math.floor(t / fixDur);
    const fixT = clamp((t % fixDur) / 0.07, 0, 1);
    const fixEase = fixT * fixT * (3 - 2 * fixT);
    const loco = anim === 'walk' || anim === 'run' || anim === 'sprint';
    // Centre-biased (cubed hash): most fixations near straight ahead,
    // occasional glance aside. Uniform hash put the gate eyes up-and-
    // sideways in most frames -- the doll stare.
    const cb = (v: number) => v * v * v * 0.72 + v * 0.28;
    const gazeAmpX = loco ? 0.03 : 0.036, gazeAmpY = loco ? 0.016 : 0.024;
    const gazeX = cb(fixHash(fixSeg - 1, 1)
      + (fixHash(fixSeg, 1) - fixHash(fixSeg - 1, 1)) * fixEase) * gazeAmpX;
    const gazeY = cb(fixHash(fixSeg - 1, 2)
      + (fixHash(fixSeg, 2) - fixHash(fixSeg - 1, 2)) * fixEase) * gazeAmpY
      + (loco ? Math.sin(this.gaitPhase * Math.PI * 4) * 0.012 : 0)
      - 0.042; // resting gaze slightly down (sign: +rot.x looks up)
    // Eye-bone local axes run opposite the naive sign: the previous
    // (gazeY-0.09, gazeX-0.15) offset parked both pupils up-and-
    // sideways in every gate close-up. Invert and centre them, with
    // a slight resting down-gaze so the lid covers the iris top.
    // r10 portrait gate: -0.24/+0.045 still parked iris at upper lid with
    // a large white sclera crescent below (doll stare). Recentre.
    rot('LeftEye', -gazeY - 0.12, -gazeX + 0.01, 0);
    rot('RightEye', -gazeY - 0.12, -gazeX + 0.01, 0);
    // Procedural blink (the clips do not reliably drive it): ~every 3.7 s
    // with jitter, occasional double-blink, fast close / slower open.
    const cycle = Math.floor(t / 3.7);
    const jitter = ((Math.sin(cycle * 127.1) * 43758.5453) % 1 + 1) % 1;
    const bt = (t % 3.7) - jitter * 1.6;
    const blinkAt = (x: number) => x < 0 || x > 0.26 ? 0
      : x < 0.09 ? x / 0.09 : 1 - (x - 0.09) / 0.17;
    const blink = Math.max(blinkAt(bt), cycle % 4 === 2 ? blinkAt(bt - 0.38) : 0);
    for (const m of this.glbMorphMeshes) {
      const d = m.morphTargetDictionary!, inf = m.morphTargetInfluences!;
      if (d.mouthSmile !== undefined) inf[d.mouthSmile] = smile;
      if (d.mouthPress !== undefined) inf[d.mouthPress] = 0.015;
      if (d.mouthFrown !== undefined) inf[d.mouthFrown] = 0;
      if (d.mouthPucker !== undefined) inf[d.mouthPucker] = 0;
      if (d.mouthUpperUp !== undefined) inf[d.mouthUpperUp] = 0;
      if (d.noseSneerLeft !== undefined) inf[d.noseSneerLeft] = 0;
      if (d.noseSneerRight !== undefined) inf[d.noseSneerRight] = 0;
      if (d.eyeSquintLeft !== undefined) inf[d.eyeSquintLeft] = 0.22 + smile * 0.18 // r10 narrower opening, less sclera crescent + (anim === 'run' || anim === 'sprint' ? 0.1 : 0);
      if (d.eyeSquintRight !== undefined) inf[d.eyeSquintRight] = 0.22 + smile * 0.18 + (anim === 'run' || anim === 'sprint' ? 0.1 : 0);
      if (d.eyeBlinkLeft !== undefined) inf[d.eyeBlinkLeft] = blink;
      if (d.eyeBlinkRight !== undefined) inf[d.eyeBlinkRight] = blink;
      if (d.browInnerUp !== undefined) inf[d.browInnerUp] = anim === 'wave' ? 0.1 : 0.015 + Math.max(0, Math.sin(t * 0.31)) * 0.03;
      if (d.mouthStretch !== undefined) inf[d.mouthStretch] = 0.025;
      if (d.jawOpen !== undefined) {
        const jaw = anim === 'phone' ? 0.035 + Math.max(0, Math.sin(t * 7)) * 0.02 : 0.008;
        inf[d.jawOpen] = Math.max(Math.min(inf[d.jawOpen], jaw), jaw);
      }
      // Barely-there eyeWide: the previous 0.05-0.08 plus the shader
      // lid shadow absence made both heroes stare. Squint carries
      // the relaxed lid instead.
      const wide = 0; // eyeWide = doll stare; squint carries the lid
      if (d.eyeWideLeft !== undefined) inf[d.eyeWideLeft] = wide;
      if (d.eyeWideRight !== undefined) inf[d.eyeWideRight] = wide;
      if (d.browDownLeft !== undefined) inf[d.browDownLeft] = this.glbVariant === 'vy' ? 0.02 : 0.055;
      if (d.browDownRight !== undefined) inf[d.browDownRight] = this.glbVariant === 'vy' ? 0.02 : 0.055;
    }
  }
  private teardownGlb() {
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.poseSnapValid = false;
    this.poseSnapBones = [];
    this.poseSnap = null;
    this.clearGlbAccessories();
    if (this.glbRoot) {
      // qa8h-final texture leak (main term): SkeletonUtils.clone gives
      // every skinned mesh a fresh Skeleton, and each skeleton uploads
      // a bone DataTexture on first render (~11 per hero attach).
      // Removing the root + disposing materials never freed them, so
      // every preset LOD switch (Low<->Medium+) and distance-LOD
      // crossing orphaned ~11 GPU textures. Dispose the cloned
      // skeletons (boneTexture) here; the cached asset's own skeleton
      // is a different object and stays untouched.
      const skeletons = new Set<THREE.Skeleton>();
      this.glbRoot.traverse(o => {
        const sm = o as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh && sm.skeleton) skeletons.add(sm.skeleton);
      });
      for (const s of skeletons) s.dispose();
      this.group.remove(this.glbRoot); this.glbRoot = null;
    }
    for (const m of this.glbMats) m.dispose();
    for (const g of this.glbOwnedGeos) g.dispose();
    this.glbOwnedGeos = [];
    this.glbMats = []; this.hairUniforms = []; this.glbBaseColor.clear(); this.glbBones.clear(); this.glbFingerBind.clear();
    this.glbDetailMeshes = []; this.glbMorphMeshes = []; this.glbTailMeshes = []; this.glbBindQuat.clear(); this.actions.clear(); this.currentClip = '';
    this.glbVariant = null; this.glbState = 'procedural';
  }

  private detail<T extends THREE.Mesh>(mesh: T): T {
    this.detailMeshes.push(mesh);
    return mesh;
  }
  private bindDetailLOD() {
    const tmp = new THREE.Vector3();
    // The contact shadow renders in both procedural and GLB states
    // (the procedural torso is hidden once the GLB attaches).
    const host = this.shadowMesh ?? this.torso;
    host.onBeforeRender = (_renderer, _scene, camera) => {
      if (!(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
      const d = camera.position.distanceTo(this.group.getWorldPosition(tmp));
      if (this.detailOn && d > 9) this.setDetailVisible(false);
      else if (!this.detailOn && d < 7.5) this.setDetailVisible(true);
      if (this.forcedLod) { if (!this.glbLod) this.switchLod(true); }
      else if (d > 24) this.switchLod(true);
      else if (d < 17) this.switchLod(false);
    };
  }
  setDetailVisible(v: boolean) {
    this.detailOn = v;
    for (const m of this.detailMeshes) m.visible = v;
    for (const m of this.glbDetailMeshes) m.visible = v;
  }
  get detailVisible() { return this.detailOn; }

  // ---------------------------------------------------------------- head
  private buildHead(skin: THREE.Material, skinPlain: THREE.Material,
    hairM: THREE.Material, hairPlain: THREE.Material,
    M: <T extends THREE.Material>(m: T) => T) {
    const h = this.head;
    const face = this.appearance.face;
    const jawScale = face === 2 ? 1.07 : face === 1 ? 0.96 : 1;
    const rings = HEAD_RINGS.map(r => ({
      ...r,
      rx: r.rx * (r.y < 0.09 ? jawScale : 1),
    }));
    const skull = new THREE.Mesh(loft(rings, {
      seg: 36, rows: 30, exp: HEAD_EXP, capBottom: true, uvRep: 1.6,
      disp: (ang, y, x) => {
        const front = clamp(Math.cos(ang) * 1.6, 0, 1);
        const ax = Math.abs(x);
        let dz = 0, sh2 = 1;
        // nose: bridge -> tip -> base, one continuous relief
        dz += gauss(x, 0.0075) * gauss(y - 0.142, 0.03) * 0.008;
        dz += gauss(x, 0.009) * gauss(y - 0.106, 0.015) * 0.0165;
        dz += gauss(x, 0.016) * gauss(y - 0.09, 0.009) * 0.004;
        dz += gauss(ax - 0.0145, 0.0065) * gauss(y - 0.094, 0.01) * 0.0032; // alae
        dz -= gauss(ax - 0.02, 0.008) * gauss(y - 0.112, 0.02) * 0.0025; // nose side hollow
        dz += gauss(ax - 0.031, 0.02) * gauss(y - 0.158, 0.01) * 0.0058; // brow ridge
        dz -= gauss(ax - 0.0305, 0.0155) * gauss(y - 0.141, 0.013) * 0.0052; // eye socket
        dz += gauss(ax - 0.055, 0.015) * gauss(y - 0.117, 0.019) * 0.0065; // cheekbone
        dz -= gauss(ax - 0.04, 0.018) * gauss(y - 0.09, 0.018) * 0.002; // cheek hollow
        dz += gauss(x, 0.022) * gauss(y - 0.068, 0.012) * 0.0028; // lip mound
        dz -= gauss(x, 0.007) * gauss(y - 0.082, 0.007) * 0.0016; // philtrum
        dz += gauss(x, 0.017) * gauss(y - 0.03, 0.015) * 0.005; // chin
        dz -= gauss(x, 0.02) * gauss(y - 0.052, 0.008) * 0.003; // under-lip crease
        dz -= gauss(ax - 0.026, 0.012) * gauss(y - 0.048, 0.012) * 0.0018; // under-lip/jaw hollow
        dz *= front;
        // baked facial planes: sides/temples turn away, centre planes catch light
        sh2 -= clamp((ax - 0.038) / 0.035, 0, 1) * (0.06 + 0.06 * gauss(y - 0.16, 0.07));
        sh2 += front * gauss(x, 0.03) * gauss(y - 0.185, 0.035) * 0.055; // forehead plane
        sh2 += front * gauss(ax - 0.046, 0.016) * gauss(y - 0.118, 0.02) * 0.06; // cheekbone light
        sh2 -= front * gauss(ax - 0.055, 0.012) * gauss(y - 0.06, 0.028) * 0.14; // jaw angle shade
        sh2 -= front * gauss(ax - 0.03, 0.02) * gauss(y - 0.03, 0.02) * 0.07; // under-jaw turn
        sh2 -= front * gauss(ax - 0.031, 0.018) * gauss(y - 0.146, 0.015) * 0.07; // socket shade
        sh2 -= front * gauss(x, 0.017) * gauss(y - 0.084, 0.007) * 0.05; // under nose
        sh2 -= front * gauss(ax - 0.0135, 0.005) * gauss(y - 0.112, 0.024) * 0.05; // nose sides
        sh2 += front * gauss(x, 0.009) * gauss(y - 0.108, 0.014) * 0.05; // tip highlight
        sh2 -= front * gauss(ax - 0.038, 0.014) * gauss(y - 0.062, 0.016) * 0.06; // mouth corners
        sh2 -= gauss(y - 0.02, 0.03) * 0.13; // under jaw
        sh2 -= clamp(-Math.cos(ang), 0, 1) * gauss(y - 0.06, 0.05) * 0.08; // nape
        return [0, dz, sh2];
      },
    }), skin);
    skull.castShadow = true;
    h.add(skull);

    // eyes: domed painted patches sunk into the sockets
    const eyeTex = eyeTexture();
    for (const s of [-1, 1]) {
      if (eyeTex) {
        const eyeMat = M(new THREE.MeshStandardMaterial({
          map: eyeTex, color: 0xe9dcc8, transparent: true, roughness: 0.32, alphaTest: 0.04,
          polygonOffset: true, polygonOffsetFactor: -2,
        }));
        const eye = new THREE.Mesh(patch(0.033, 0.0168, 0.0032), eyeMat);
        const ex = s * 0.0315, ey = 0.1435;
        eye.position.set(ex, ey, faceZ(ex, ey) - 0.0004);
        eye.rotation.y = s * 0.24;
        eye.rotation.x = -0.06;
        if (s < 0) eye.scale.x = -1; // mirror so inner corner faces the nose
        h.add(eye);
        if (s < 0) this.eyeL = eye; else this.eyeR = eye;
      }
      // brow: tapered ribbon following the brow arc on the surface
      const browLift = face === 2 && s > 0 ? 0.0035 : 0;
      const pts: V3[] = [], nors: V3[] = [];
      for (let i = 0; i <= 5; i++) {
        const t = i / 5;
        const bx = s * (0.0095 + t * 0.034);
        const by = 0.1545 + Math.sin(t * Math.PI * 0.72) * 0.0028 - t * t * 0.005 + browLift;
        pts.push([bx, by, faceZ(bx, by) + 0.0032]);
        nors.push([s * 0.35, 0.25, 1]);
      }
      const brow = new THREE.Mesh(
        ribbon(pts, nors, 0.0039, 0.0018, t => 0.5 + Math.sin(Math.min(1, t * 1.1) * Math.PI) * 0.55),
        M(mat(shade(this.appearance.hair, 0.07), 0.8)),
      );
      h.add(brow);
      // ear: flattened shell half-sunk into the skull + inner shadow
      const ear = ell(h, [0.0085, 0.024, 0.015], skinPlain, [s * 0.0675, 0.12, -0.006], [0.06, s * 0.22, s * 0.08], true);
      ear.scale.x = 0.0085;
      const inner = ell(h, [0.0035, 0.011, 0.008],
        M(mat(shade(this.appearance.skin, -0.14, -0.03), 0.65)),
        [s * 0.0735, 0.122, -0.005], [0.06, s * 0.22, s * 0.08]);
      this.detail(inner);
    }
    // lips: painted patch over the lip mound
    const lipTex = lipTexture();
    if (lipTex) {
      const lipMat = M(new THREE.MeshStandardMaterial({
        map: lipTex, color: 0xf2e2d4, transparent: true, roughness: 0.55, alphaTest: 0.04,
        polygonOffset: true, polygonOffsetFactor: -2,
      }));
      const smile = face === 0 ? 0.05 : face === 2 ? 0.1 : 0.015;
      const lips = new THREE.Mesh(patch(0.044, 0.017, 0.0028), lipMat);
      lips.position.set(0, 0.0665, faceZ(0, 0.0665) + 0.0024);
      lips.rotation.z = smile * 0.5;
      lips.rotation.x = 0.1;
      h.add(lips);
    }
    this.buildHair(hairM, hairPlain);
  }

  /** Hair shell: one surface from crown to a shaped hairline edge. */
  private hairShellGeo(style: number): THREE.BufferGeometry {
    const seg = 52, rows = 20;
    const edgeY = (a: number) => {
      const aa = Math.abs(((a + Math.PI) % (Math.PI * 2)) - Math.PI); // 0 front, PI back
      // shaped hairline: low centre front, temple recession, tapered side
      // above the ear, nape that dips at centre-back
      const ctrl: [number, number][] = style === 2 || style === 4
        ? [[0, 0.212], [0.75, 0.22], [1.57, 0.172], [2.4, 0.124], [Math.PI, 0.11]]
        : [[0, 0.2], [0.75, 0.21], [1.57, 0.16], [2.4, 0.116], [Math.PI, 0.102]];
      let y = ctrl[ctrl.length - 1][1];
      for (let i = 0; i < ctrl.length - 1; i++) {
        if (aa >= ctrl[i][0] && aa <= ctrl[i + 1][0]) {
          const t = (aa - ctrl[i][0]) / (ctrl[i + 1][0] - ctrl[i][0]);
          y = ctrl[i][1] + (ctrl[i + 1][1] - ctrl[i][1]) * (0.5 - 0.5 * Math.cos(t * Math.PI));
          break;
        }
      }
      if (style === 1) y -= gauss(a + 0.55, 0.75) * 0.018; // sweep side falls lower
      if (aa < 1.1) y -= Math.sin(a) * 0.013 * (1 - aa / 1.1); // side-part diagonal
      // broken, non-straight edge (multi-frequency, stronger at front/sides)
      const edgeAmp = 0.55 + 0.45 * Math.cos(aa * 0.5);
      y += (Math.sin(a * 9 + 1.7) * 0.0011 + Math.sin(a * 23 + 0.4) * 0.0006
        + Math.sin(a * 5 - 1.1) * 0.0013) * edgeAmp;
      return y;
    };
    const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
    for (let r = 0; r <= rows; r++) {
      const v = r / rows; // 0 crown -> 1 edge
      for (let si = 0; si <= seg; si++) {
        const a = (si / seg) * Math.PI * 2;
        const edge = edgeY(a);
        const y = 0.27 + (edge - 0.27) * Math.pow(v, 1.08);
        const ring = sampleRing(HEAD_RINGS, clamp(y, 0.01, 0.268));
        const front = Math.max(0, Math.cos(a));
        const aa = Math.abs(((a + Math.PI) % (Math.PI * 2)) - Math.PI);
        // crown volume that domes (no pole ridge), fading to a close taper
        // at the side/nape edge so it never reads as a helmet wall
        let off = 0.0042 + 0.0135 * Math.exp(-v * 3.0) * (1 - Math.abs(Math.sin(a)) * 0.4);
        off += front * gauss(y - 0.232, 0.042) * (style === 3 ? 0.003 : 0.0055); // quiff mass
        const fade = clamp((y - edge) / 0.055, 0, 1);
        if (aa > 1.05) off *= 0.38 + 0.62 * fade;
        // clump undulation breaks the silhouette all over
        off += Math.sin(a * 7 + v * 5.2) * 0.0038 + Math.sin(a * 13 - v * 8) * 0.0022
          + Math.sin(a * 23 + v * 14) * 0.001;
        const e = 2 / HEAD_EXP;
        const dx = Math.sin(a), dz = Math.cos(a);
        const x = (ring.rx + off) * Math.sign(dx) * Math.pow(Math.abs(dx), e);
        const z = ring.cz + (ring.rz + off) * Math.sign(dz) * Math.pow(Math.abs(dz), e);
        pos.push(x, y, z);
        uv.push((si / seg) * 3, v * 1.6);
        const streak = Math.sin(a * 38 + v * 6) * 0.075 + Math.sin(a * 15 - v * 4) * 0.06;
        const sh2 = 0.76 + 0.36 * (1 - v) + front * 0.05 + streak - (1 - fade) * 0.1;
        col.push(sh2, sh2, sh2);
      }
    }
    const stride = seg + 1;
    for (let r = 0; r < rows; r++) for (let r2 = 0; r2 < seg; r2++) {
      const i = r * stride + r2;
      idx.push(i, i + stride, i + 1, i + 1, i + stride, i + stride + 1);
    }
    // crown cap fan (the top ring is a small ellipse, not a point)
    const ci = pos.length / 3;
    pos.push(0, 0.283, -0.015); uv.push(0.5, 0); col.push(1.1, 1.1, 1.1);
    for (let si = 0; si < seg; si++) idx.push(si + 1, ci, si);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const nor = g.attributes.normal;
    for (let r = 0; r <= rows; r++) {
      const i0 = r * stride, i1 = r * stride + seg;
      const nx = nor.getX(i0) + nor.getX(i1), ny = nor.getY(i0) + nor.getY(i1), nz = nor.getZ(i0) + nor.getZ(i1);
      const il = 1 / (Math.hypot(nx, ny, nz) || 1);
      nor.setXYZ(i0, nx * il, ny * il, nz * il);
      nor.setXYZ(i1, nx * il, ny * il, nz * il);
    }
    return g;
  }

  private buildHair(hairM: THREE.Material, hairPlain: THREE.Material) {
    const h = this.head;
    const style = clamp(Math.round(this.appearance.hairStyle), 0, 4);
    const shell = new THREE.Mesh(this.hairShellGeo(style), hairM);
    shell.castShadow = true;
    h.add(shell);
    let seed = 424243;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

    // Fringe in layers: a back band with a toothed edge, a shorter front
    // band offset outward, then separated ribbon locks with varied tips —
    // one straight band is what read as a bowl cut.
    if (style !== 2 && style !== 4 && this.appearance.hat === 0) {
      const band = (topY0: number, len0: number, off0: number, shade0: number) => {
        const seg = 52, rows = 9;
        const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
        for (let r = 0; r <= rows; r++) {
          const v = r / rows;
          for (let si = 0; si <= seg; si++) {
            const a = -0.62 + (si / seg) * 1.72;
            const topY = topY0 - Math.abs(a) * 0.018 - a * 0.006;
            let len = style === 1 ? len0 + gauss(a + 0.5, 0.6) * 0.03
              : style === 3 ? len0 * 0.7 : len0;
            // swept diagonal: tips fall lower toward +x, rise at the temples;
            // only a whisper of irregularity — teeth read as a bowl cut
            len *= (1 - Math.abs(a) * 0.2) * (0.68 + ((a + 0.62) / 1.72) * 0.52)
              * (1 + 0.09 * Math.sin(a * 5.5 + 1.3) + 0.04 * Math.sin(a * 11 + 0.6));
            const y = topY - len * Math.pow(v, 0.94);
            const ring = sampleRing(HEAD_RINGS, clamp(y, 0.01, 0.268));
            const off = off0 + v * 0.004 + gauss(y - 0.232, 0.04) * 0.007;
            const e = 2 / HEAD_EXP;
            const dx = Math.sin(a), dz = Math.cos(a);
            const sweepX = (style === 1 ? v * 0.024 : v * 0.013) * (1 - Math.abs(a) * 0.7);
            pos.push(
              (ring.rx + off) * Math.sign(dx) * Math.pow(Math.abs(dx), e) + sweepX,
              y,
              ring.cz + (ring.rz + off) * Math.sign(dz) * Math.pow(Math.abs(dz), e),
            );
            uv.push((si / seg) * 2, v * 0.9);
            const sh2 = shade0 - v * 0.2 + Math.sin(a * 34) * 0.04;
            col.push(sh2, sh2, sh2);
          }
        }
        const stride = seg + 1;
        for (let r = 0; r < rows; r++) for (let si = 0; si < seg; si++) {
          const i = r * stride + si;
          idx.push(i, i + stride, i + 1, i + 1, i + stride, i + stride + 1);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        g.setIndex(idx);
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, hairM);
        m.castShadow = true;
        h.add(m);
      };
      band(0.25, 0.052, 0.011, 0.96);  // back layer
      band(0.256, 0.042, 0.016, 1.05);    // front layer, shorter + proud
    }
    // sideburns tapering in front of the ears (all styles)
    for (const sd of [-1, 1]) {
      const burn = new THREE.Mesh(ribbon(
        [[sd * 0.065, 0.17, 0.014], [sd * 0.0675, 0.15, 0.016], [sd * 0.0665, 0.136, 0.014]],
        [[sd, 0.1, 0.35], [sd, 0.05, 0.3], [sd, 0, 0.25]],
        0.0085, 0.0026, t => 1 - t * 0.78,
      ), hairM);
      h.add(burn);
    }
    if (style === 2) {
      // ponytail: knot + one tapered tail following the back
      ell(h, [0.034, 0.03, 0.034], hairPlain, [0, 0.232, -0.082], [0, 0, 0], true);
      const tail = new THREE.Mesh(taperTube(
        [[0, 0.228, -0.095], [0.004, 0.14, -0.118], [-0.003, 0.02, -0.122], [0.002, -0.1, -0.112], [0, -0.19, -0.098]],
        t => 0.03 * (1 - t * 0.62) * (1 + Math.sin(t * Math.PI) * 0.12), 12, 0.82,
      ), hairM);
      tail.castShadow = true;
      h.add(tail);
    } else if (style === 3) {
      // textured top: chunky flattened clumps standing up/back, varied lean
      for (let i = 0; i < 15; i++) {
        const x = -0.052 + (i % 5) * 0.026 + (rnd() - 0.5) * 0.01;
        const z = 0.038 - Math.floor(i / 5) * 0.04;
        const y = 0.256 - Math.abs(x) * 0.32 - Math.abs(z) * 0.12;
        const lean = 0.02 + rnd() * 0.03;
        const clump = new THREE.Mesh(taperTube(
          [[x, y - 0.02, z], [x + x * 0.25, y + 0.028, z - lean * 0.5], [x + x * 0.45, y + 0.03 + rnd() * 0.01, z - lean]],
          t => 0.019 * (1 - t * 0.72), 8, 0.55,
        ), hairM);
        h.add(clump);
      }
    } else if (style === 4) {
      // top bun + loose face-framing strands
      const bun = ell(h, [0.041, 0.037, 0.041], hairPlain, [0, 0.296, -0.04], [0.2, 0, 0], true);
      bun.scale.set(0.041, 0.037, 0.041);
      for (const s of [-1, 1]) {
        const strand = new THREE.Mesh(taperTube(
          [[s * 0.062, 0.216, 0.036], [s * 0.07, 0.15, 0.04], [s * 0.068, 0.09, 0.036]],
          t => 0.0075 * (1 - t * 0.6), 8, 0.6,
        ), hairPlain);
        h.add(strand);
      }
    }
  }

  // ---------------------------------------------------------------- limbs
  private buildArm(side: number, skin: THREE.Material, skinPlain: THREE.Material,
    tee: THREE.Material, teeShade: THREE.Material) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.15, 0.41, 0);
    // short sleeve over the deltoid, hem at mid-upper-arm
    const sleeve = new THREE.Mesh(loft([
      { y: -0.158, rx: 0.049, rz: 0.051, cx: side * 0.003 },
      { y: -0.105, rx: 0.052, rz: 0.054, cx: side * 0.001 },
      { y: -0.04, rx: 0.053, rz: 0.055 },
      { y: 0.012, rx: 0.05, rz: 0.052, cx: -side * 0.009 },
      { y: 0.034, rx: 0.04, rz: 0.044, cx: -side * 0.02 },
      { y: 0.046, rx: 0.024, rz: 0.029, cx: -side * 0.031 },
    ], {
      seg: 24, exp: 2.2, capTop: true, uvRep: 2.4,
      disp: (ang, y) => {
        const outer = Math.max(0, Math.sin(ang) * side);
        const inner = Math.max(0, -Math.sin(ang) * side);
        const fold = Math.sin(ang * 5 + y * 22) * 0.0016 * gauss(y + 0.15, 0.05);
        let sh2 = 1 - inner * gauss(y - 0.0, 0.09) * 0.22 - gauss(y + 0.155, 0.03) * 0.12;
        sh2 += outer * gauss(y + 0.02, 0.07) * 0.05;
        const dy = -outer * gauss(y - 0.04, 0.045) * 0.013; // deltoid slope
        return [Math.sin(ang) * fold, Math.cos(ang) * fold, sh2, dy];
      },
    }), tee);
    sleeve.castShadow = true;
    shoulder.add(sleeve);
    const sleeveHem = new THREE.Mesh(loft([
      { y: -0.166, rx: 0.0505, rz: 0.0525, cx: side * 0.003 }, { y: -0.146, rx: 0.051, rz: 0.053, cx: side * 0.003 },
    ], { seg: 24, exp: 2.2, uvRep: 2.4 }), teeShade);
    shoulder.add(sleeveHem);
    // upper arm (skin below the sleeve)
    const upper = new THREE.Mesh(loft([
      { y: -0.312, rx: 0.0335, rz: 0.0355 },
      { y: -0.27, rx: 0.0365, rz: 0.0385 },
      { y: -0.19, rx: 0.0425, rz: 0.0445 },
      { y: -0.1, rx: 0.044, rz: 0.046 },
      { y: -0.02, rx: 0.0435, rz: 0.0455 },
    ], {
      seg: 22, exp: 2.15, uvRep: 2,
      disp: (ang, y) => {
        const front = Math.max(0, Math.cos(ang)), back = Math.max(0, -Math.cos(ang));
        let dz = front * gauss(y + 0.19, 0.07) * 0.0025; // biceps
        dz -= back * gauss(y + 0.16, 0.08) * 0.0035; // triceps
        const sh2 = 1 - gauss(y + 0.295, 0.03) * 0.04;
        return [0, dz, sh2];
      },
    }), skin);
    upper.castShadow = true;
    shoulder.add(upper);

    const fore = new THREE.Group();
    fore.position.set(0, -0.295, 0);
    const elbow = ell(fore, [0.034, 0.037, 0.036], skin, [0, 0.006, -0.004], [0, 0, 0], true);
    elbow.scale.set(0.034, 0.037, 0.036);
    const forearm = new THREE.Mesh(loft([
      { y: -0.278, rx: 0.0225, rz: 0.019 },
      { y: -0.21, rx: 0.0275, rz: 0.024 },
      { y: -0.12, rx: 0.036, rz: 0.0325 },
      { y: -0.04, rx: 0.0405, rz: 0.0375 },
      { y: 0.055, rx: 0.031, rz: 0.0295 },
    ], {
      seg: 22, exp: 2.15, uvRep: 2, capTop: true,
      disp: (ang, y) => {
        const outer = Math.max(0, Math.sin(ang) * side);
        const front = Math.max(0, Math.cos(ang));
        let dx = side * outer * gauss(y + 0.07, 0.06) * 0.005; // brachioradialis
        let dz = front * gauss(y + 0.09, 0.07) * 0.004; // flexor mass
        const sh2 = 1 - front * gauss(y + 0.015, 0.03) * 0.12; // elbow crease
        return [dx, dz, sh2];
      },
    }), skin);
    forearm.castShadow = true;
    fore.add(forearm);

    // hand: palm loft + tapered-tube fingers/thumb. Local palm faces +Z,
    // fingers curl toward +Z; the orient group turns the palm to the thigh.
    const hand = new THREE.Group();
    hand.position.set(0, -0.272, 0);
    const orient = new THREE.Group();
    orient.rotation.y = -side * Math.PI / 2;
    hand.add(orient);
    const palm = new THREE.Mesh(loft([
      { y: -0.09, rx: 0.036, rz: 0.0145 },
      { y: -0.062, rx: 0.038, rz: 0.014 },
      { y: -0.03, rx: 0.0345, rz: 0.015 },
      { y: 0.012, rx: 0.025, rz: 0.013 },
    ], {
      seg: 22, exp: 2.6, capBottom: true, capTop: true, uvRep: 1.6,
      disp: (ang, y, x) => {
        const front = Math.max(0, Math.cos(ang));
        const thenar = gauss(x + side * 0.02, 0.016) * gauss(y + 0.045, 0.035);
        return [0, front * thenar * 0.005, 1 - front * gauss(y + 0.05, 0.04) * 0.05];
      },
    }), skin);
    palm.castShadow = true;
    orient.add(palm);
    const nailM = skinPlain; // nails share skin material family via detail ellipsoids below
    void nailM;
    const fingerLen = [0.062, 0.071, 0.066, 0.052];
    const fingerCurl = [0.52, 0.58, 0.66, 0.78];
    for (let i = 0; i < 4; i++) {
      const x = side * (i - 1.5) * 0.0162;
      const len = fingerLen[i], curl = fingerCurl[i];
      const spread = side * (i - 1.5) * 0.0016;
      const finger = new THREE.Mesh(taperTube([
        [x, -0.084, 0.001],
        [x + spread, -0.084 - len * 0.5, 0.001 + len * curl * 0.32],
        [x + spread * 1.7, -0.084 - len * (0.92 - curl * 0.22), 0.001 + len * curl * 0.78],
      ], t => 0.0096 * (1 - t * 0.34) * (1 + gauss(t - 0.5, 0.14) * 0.07), 10, 0.88), skinPlain);
      finger.castShadow = true;
      orient.add(finger);
    }
    const thumb = new THREE.Mesh(taperTube([
      [-side * 0.026, -0.028, 0.007],
      [-side * 0.044, -0.056, 0.015],
      [-side * 0.051, -0.088, 0.024],
    ], t => 0.0098 * (1 - t * 0.34), 10, 0.88), skinPlain);
    thumb.castShadow = true;
    orient.add(thumb);
    fore.add(hand);
    shoulder.add(fore);
    this.chest.add(shoulder);
    return { shoulder, fore, hand };
  }

  private buildLeg(side: number, pants: THREE.Material, pantsDark: THREE.Material,
    stitch: THREE.Material, shoeM: THREE.Material, soleM: THREE.Material,
    outsoleM: THREE.Material, darkM: THREE.Material,
    shoeDark: THREE.Material, laceM: THREE.Material) {
    const hip = new THREE.Group();
    hip.position.set(side * 0.073, -0.01, 0);
    const thigh = new THREE.Mesh(loft([
      { y: -0.478, rx: 0.055, rz: 0.057 },
      { y: -0.44, rx: 0.0565, rz: 0.0585 },
      { y: -0.36, rx: 0.065, rz: 0.069 },
      { y: -0.2, rx: 0.081, rz: 0.085 },
      { y: -0.05, rx: 0.078, rz: 0.082 },
      { y: 0.02, rx: 0.069, rz: 0.075 },
    ], {
      seg: 24, exp: 2.2, capTop: true, uvRep: 2.4,
      disp: (ang, y, x) => {
        const front = Math.max(0, Math.cos(ang)), back = Math.max(0, -Math.cos(ang));
        const inner = Math.max(0, -Math.sin(ang) * side);
        let dz = front * gauss(y + 0.19, 0.11) * 0.007; // quadriceps
        dz += front * gauss(y + 0.43, 0.035) * 0.004; // kneecap area
        dz -= back * gauss(y + 0.13, 0.1) * 0.007; // hamstring
        const outer = Math.max(0, Math.sin(ang) * side);
        const dx = side * outer * gauss(y + 0.17, 0.12) * 0.004; // outer quad sweep
        const fold = Math.sin(ang * 6 + y * 9) * 0.0018 * gauss(y + 0.06, 0.09);
        let sh2 = 1 - inner * 0.18 - back * gauss(y + 0.44, 0.04) * 0.14;
        sh2 += front * gauss(x, 0.045) * gauss(y + 0.2, 0.14) * 0.14; // denim fade
        sh2 -= front * gauss(Math.abs(x) - 0.045, 0.03) * gauss(y + 0.05, 0.06) * 0.08; // hip crease
        sh2 -= front * gauss(y + 0.405, 0.025) * 0.07; // above-knee crease
        return [dx + Math.sin(ang) * fold, dz + Math.cos(ang) * fold, sh2];
      },
    }), pants);
    thigh.castShadow = true;
    hip.add(thigh);
    this.detail(seam(hip, [
      [side * 0.082, -0.02, 0.004], [side * 0.084, -0.18, 0.003], [side * 0.069, -0.32, 0.002], [side * 0.057, -0.43, 0.002],
    ], 0.0016, stitch));

    const shin = new THREE.Group();
    shin.position.set(0, -0.455, 0);
    const knee = ell(shin, [0.052, 0.058, 0.053], pants, [0, 0.012, 0.002], [0, 0, 0], true);
    knee.scale.set(0.052, 0.058, 0.053);
    const shinMesh = new THREE.Mesh(loft([
      { y: -0.408, rx: 0.044, rz: 0.046 },
      { y: -0.375, rx: 0.0415, rz: 0.0435 },
      { y: -0.29, rx: 0.046, rz: 0.049 },
      { y: -0.17, rx: 0.058, rz: 0.061 },
      { y: -0.08, rx: 0.0565, rz: 0.0595 },
      { y: 0.005, rx: 0.0545, rz: 0.057 },
      { y: 0.045, rx: 0.052, rz: 0.055 },
    ], {
      seg: 24, exp: 2.2, capTop: true, capBottom: true, uvRep: 2.4,
      disp: (ang, y) => {
        const front = Math.max(0, Math.cos(ang)), back = Math.max(0, -Math.cos(ang));
        let dz = -back * gauss(y + 0.115, 0.075) * 0.011; // calf
        const dx = side * Math.max(0, Math.sin(ang) * side) * gauss(y + 0.13, 0.07) * 0.004; // calf width
        dz -= front * gauss(y + 0.22, 0.12) * 0.003; // flat shin front
        // stacking folds above the shoe
        const stack = y < -0.32 ? Math.sin((y + 0.425) * 150) * 0.0016 * gauss(y + 0.385, 0.045) : 0;
        let sh2 = 1 - back * gauss(y + 0.02, 0.035) * 0.09 - gauss(y + 0.41, 0.03) * 0.06;
        sh2 += front * gauss(y + 0.2, 0.12) * 0.12; // shin fade
        return [dx + Math.sin(ang) * stack, dz + Math.cos(ang) * stack, sh2];
      },
    }), pants);
    shinMesh.castShadow = true;
    shin.add(shinMesh);
    const hemBand = new THREE.Mesh(loft([
      { y: -0.411, rx: 0.045, rz: 0.047 }, { y: -0.384, rx: 0.0435, rz: 0.0455 },
    ], { seg: 28, exp: 2.3, uvRep: 2.4 }), pantsDark);
    shin.add(hemBand);
    this.detail(seam(shin, [
      [side * 0.056, -0.03, 0.002], [side * 0.053, -0.17, 0.002], [side * 0.043, -0.29, 0.002], [side * 0.038, -0.39, 0.002],
    ], 0.0015, stitch));

    const foot = this.buildShoe(side, shoeM, soleM, outsoleM, darkM, shoeDark, laceM);
    shin.add(foot);
    hip.add(shin);
    this.hips.add(hip);
    return { hip, shin, foot };
  }

  /** Sneaker: lofted upper along Z, extruded footprint sole, laces, collar. */
  private buildShoe(side: number, shoeM: THREE.Material, soleM: THREE.Material,
    outsoleM: THREE.Material, darkM: THREE.Material,
    shoeDark: THREE.Material, laceM: THREE.Material) {
    const foot = new THREE.Group();
    foot.position.set(0, -0.413, 0); // ankle joint; sole bottom ~ground
    // Upper sections [z, halfWidth, topY]: low toe box, vamp rising to a
    // padded ankle collar. Cross-section is a flattened arch (steep sides,
    // flatter top) and both ends are capped — the old open dome read as a
    // hollow white clog from the front.
    const sections: [number, number, number][] = [
      [-0.072, 0.031, 0.02], [-0.066, 0.04, 0.036], [-0.042, 0.043, 0.042],
      [-0.012, 0.043, 0.038], [0.018, 0.0435, 0.026], [0.052, 0.0445, 0.014],
      [0.086, 0.045, 0.004], [0.116, 0.0425, -0.006], [0.14, 0.036, -0.014],
      [0.156, 0.025, -0.02], [0.164, 0.01, -0.026],
    ];
    const upperGeo = (secs: [number, number, number][], grow: number, lift: number) => {
      const cols = 20, yBase = -0.052;
      const pos: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
      for (const [z, hw, top] of secs) {
        for (let ci = 0; ci <= cols; ci++) {
          const t = ci / cols, ang = t * Math.PI;
          const cx = Math.cos(ang), sy = Math.sin(ang);
          const x = Math.sign(cx) * Math.pow(Math.abs(cx), 0.72) * (hw + grow);
          const y = yBase + (top + lift - yBase) * Math.pow(sy, 0.58);
          pos.push(x, y, z);
          uv.push(t * 2, z * 6);
          const sh2 = 0.8 + 0.26 * Math.pow(sy, 0.7);
          col.push(sh2, sh2, sh2);
        }
      }
      const stride = cols + 1;
      for (let r = 0; r < secs.length - 1; r++) for (let ci = 0; ci < cols; ci++) {
        const i = r * stride + ci;
        idx.push(i, i + 1, i + stride, i + 1, i + stride + 1, i + stride);
      }
      // end caps fanned to a point just past each end section
      const cap = (sec: [number, number, number], base: number, dz: number, flip: boolean) => {
        const ci = pos.length / 3;
        pos.push(0, yBase + 0.003, sec[0] + dz);
        uv.push(1, sec[0] * 6); col.push(0.92, 0.92, 0.92);
        for (let c2 = 0; c2 < cols; c2++) {
          if (flip) idx.push(base + c2 + 1, ci, base + c2);
          else idx.push(base + c2, ci, base + c2 + 1);
        }
      };
      cap(secs[0], 0, -0.0015, true);
      cap(secs[secs.length - 1], (secs.length - 1) * stride, 0.0015, false);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };
    const upper = new THREE.Mesh(upperGeo(sections, 0, 0), shoeM);
    upper.castShadow = true;
    foot.add(upper);
    // toe-cap overlay (darker suede) + heel counter, both closed shells
    const toeCap = new THREE.Mesh(upperGeo(sections.slice(6), 0.0016, 0.0016), shoeDark);
    foot.add(toeCap);
    const heelCounter = new THREE.Mesh(upperGeo(sections.slice(0, 4), 0.0016, 0.0012), shoeDark);
    foot.add(heelCounter);
    this.detail(seam(foot, [
      [-0.044, -0.036, 0.082], [-0.034, -0.002, 0.09], [0, 0.008, 0.094],
      [0.034, -0.002, 0.09], [0.044, -0.036, 0.082],
    ], 0.0014, shoeDark));
    // side stripe panel each side (breaks the plain upper)
    for (const sd of [-1, 1]) {
      const stripe = new THREE.Mesh(ribbon(
        [[sd * 0.0445, -0.03, -0.045], [sd * 0.046, -0.018, 0.01], [sd * 0.046, -0.026, 0.07], [sd * 0.043, -0.034, 0.115]],
        [[sd, 0.25, 0], [sd, 0.2, 0], [sd, 0.15, 0], [sd, 0.1, 0]],
        0.017, 0.0028, t => 0.55 + Math.sin(t * Math.PI) * 0.45,
      ), shoeDark);
      foot.add(stripe);
    }
    // sole: extruded footprint, gum midsole + dark outsole, toe spring
    const footprint = (wScale: number) => {
      const s2 = new THREE.Shape();
      const pts: [number, number][] = [
        [0, -0.074], [0.028, -0.071], [0.04, -0.048], [0.0435, 0.0],
        [0.045, 0.06], [0.043, 0.11], [0.034, 0.142], [0.018, 0.156], [0, 0.16],
      ];
      s2.moveTo(0, -0.074);
      for (const [x, z] of pts.slice(1)) s2.lineTo(x * wScale, z);
      for (const [x, z] of [...pts].reverse().slice(1)) s2.lineTo(-x * wScale, z);
      s2.closePath();
      return s2;
    };
    const soleGeo = new THREE.ExtrudeGeometry(footprint(1), {
      depth: 0.0075, bevelEnabled: true, bevelThickness: 0.0018, bevelSize: 0.0018, bevelSegments: 2, curveSegments: 6,
    });
    const sole = new THREE.Mesh(soleGeo, soleM);
    sole.rotation.x = Math.PI / 2;
    sole.position.y = -0.045;
    sole.castShadow = true;
    foot.add(sole);
    const outGeo = new THREE.ExtrudeGeometry(footprint(1.005), {
      depth: 0.004, bevelEnabled: true, bevelThickness: 0.0018, bevelSize: 0.0018, bevelSegments: 1, curveSegments: 6,
    });
    const outsole = new THREE.Mesh(outGeo, outsoleM);
    outsole.rotation.x = Math.PI / 2;
    outsole.position.y = -0.0565;
    foot.add(outsole);
    // padded collar + sock + tongue + crossed laces with eyelet stays
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.008, 8, 20), shoeDark);
    collar.rotation.x = Math.PI / 2 - 0.22;
    collar.scale.set(1, 1.32, 1);
    collar.position.set(0, 0.036, -0.028);
    foot.add(collar);
    const sock = new THREE.Mesh(loft([
      { y: -0.01, rx: 0.028, rz: 0.031, cz: -0.028 }, { y: 0.052, rx: 0.027, rz: 0.03, cz: -0.028 },
    ], { seg: 18, exp: 2.2, capTop: true }), laceM);
    foot.add(sock);
    const tongue = rbox(foot, [0.038, 0.01, 0.072], 0.005, shoeDark, [0, 0.007, 0.02], [-0.52, 0, 0]);
    tongue.castShadow = false;
    for (const sd of [-1, 1]) { // eyelet stays
      const stay = new THREE.Mesh(ribbon(
        [[sd * 0.026, 0.03, -0.008], [sd * 0.028, 0.014, 0.03], [sd * 0.029, 0.0, 0.068]],
        [[sd * 0.5, 1, 0.2], [sd * 0.5, 1, 0.25], [sd * 0.5, 1, 0.3]],
        0.013, 0.003,
      ), shoeDark);
      foot.add(stay);
    }
    for (let i = 0; i < 5; i++) {
      const z = 0.068 - i * 0.0175, y = 0.004 + i * 0.0072;
      this.detail(seam(foot, [[-0.026, y, z + 0.006], [0, y + 0.004, z], [0.026, y, z - 0.006]], 0.0028, laceM));
      this.detail(seam(foot, [[0.026, y, z + 0.006], [0, y + 0.004, z], [-0.026, y, z - 0.006]], 0.0028, laceM));
    }
    // heel pull tab
    const tab = new THREE.Mesh(taperTube(
      [[0, 0.028, -0.07], [0, 0.05, -0.08], [0, 0.032, -0.082]],
      t => 0.0055 * (1 - Math.abs(t - 0.5) * 0.4), 8, 0.45,
    ), shoeDark);
    foot.add(tab);
    void side;
    return foot;
  }

  // ---------------------------------------------------------------- accessories
  private buildAccessories(darkM: THREE.Material, metal: THREE.Material,
    M: <T extends THREE.Material>(m: T) => T) {
    const a = this.appearance;
    if (a.hat === 1) {
      const capM = M(mat('#9c4a3a', 0.92, { tex: 'weave', repeat: 3 }));
      const capDark = M(mat('#7e3a2e', 0.92, { tex: 'weave', repeat: 3 }));
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.58), capM);
      dome.scale.set(0.084, 0.092, 0.092);
      put(this.head, dome, [0, 0.212, -0.01], [-0.1, 0, 0], true);
      ell(this.head, [0.014, 0.009, 0.014], capDark, [0, 0.304, -0.019]);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.007, 28), capDark);
      brim.scale.set(0.071, 1, 0.078);
      put(this.head, brim, [0, 0.212, 0.082], [0.2, 0, 0], true);
      for (let i = -1; i <= 1; i++) {
        this.detail(seam(this.head, [
          [i * 0.008, 0.3, -0.018], [i * 0.045, 0.272, 0.012], [i * 0.072, 0.228, 0.032],
        ], 0.0016, capDark));
      }
    } else if (a.hat === 2) {
      const straw = M(mat('#c8ab76', 0.95, { tex: 'weave', repeat: 4 }));
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.215, 0.009, 32), straw);
      brim.scale.z = 0.94;
      put(this.head, brim, [0, 0.238, -0.005], [0.05, 0, 0.03], true);
      const crown = new THREE.Mesh(loft([
        { y: 0.232, rx: 0.084, rz: 0.09, cz: -0.008 },
        { y: 0.29, rx: 0.08, rz: 0.086, cz: -0.008 },
        { y: 0.318, rx: 0.062, rz: 0.068, cz: -0.008 },
        { y: 0.328, rx: 0.03, rz: 0.036, cz: -0.008 },
      ], { seg: 28, exp: 2.3, capTop: true, uvRep: 2.4 }), straw);
      crown.castShadow = true;
      this.head.add(crown);
      const band = new THREE.Mesh(loft([
        { y: 0.236, rx: 0.086, rz: 0.092, cz: -0.008 }, { y: 0.262, rx: 0.0845, rz: 0.0905, cz: -0.008 },
      ], { seg: 28, exp: 2.3, uvRep: 2.4 }), M(mat('#6e4a3a', 0.9, { tex: 'weave', repeat: 3 })));
      this.head.add(band);
    } else if (a.hat === 3) {
      const knit = M(mat('#4a5568', 0.98, { tex: 'weave', repeat: 5 }));
      const knitDark = M(mat('#39424f', 0.98, { tex: 'weave', repeat: 5 }));
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), knit);
      dome.scale.set(0.088, 0.096, 0.096);
      put(this.head, dome, [0, 0.202, -0.01], [-0.04, 0, 0], true);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.02, 0.034, 28), knitDark);
      band.scale.set(0.087, 1, 0.095);
      put(this.head, band, [0, 0.178, -0.01], [-0.04, 0, 0], true);
    } else if (a.hat === 4) {
      const shellM = M(mat('#b8402f', 0.32, { metal: 0.08 }));
      const trimM = M(mat('#26262a', 0.7));
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.6), shellM);
      dome.scale.set(0.097, 0.104, 0.105);
      put(this.head, dome, [0, 0.206, -0.012], [-0.05, 0, 0], true);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.01, 0.014, 32), trimM);
      rim.scale.set(0.098, 1, 0.106);
      put(this.head, rim, [0, 0.184, -0.012], [-0.05, 0, 0], true);
      rbox(this.head, [0.072, 0.007, 0.038], 0.003, trimM, [0, 0.186, 0.1], [0.16, 0, 0], true);
      for (const sd of [-1, 1])
        seam(this.head, [[sd * 0.088, 0.18, -0.008], [sd * 0.062, 0.09, 0.032],
          [sd * 0.016, 0.03, 0.045]], 0.0035, trimM);
    }

    if (a.glasses > 0) {
      const frameM = M(mat('#2c2622', 0.45, { metal: 0.3 }));
      const lensM = M(new THREE.MeshStandardMaterial({
        color: a.glasses === 2 ? '#141d26' : '#a8c8d4', roughness: 0.12, metalness: 0.25,
        transparent: true, opacity: a.glasses === 2 ? 0.78 : GLB_ACCESSORY_FIT.glasses.lensOpacity,
      }));
      for (const s of [-1, 1]) {
        const w = a.glasses === 2 ? 0.054 : 0.048, hh = a.glasses === 2 ? 0.041 : 0.037;
        const gz = 0.0745;
        rbox(this.head, [w, hh, 0.0035], 0.009, lensM, [s * 0.0335, 0.144, gz], [0, s * 0.1, 0]);
        rbox(this.head, [w + 0.005, 0.0045, 0.005], 0.002, frameM, [s * 0.0335, 0.144 + hh / 2, gz + 0.001], [0, s * 0.1, 0]);
        rbox(this.head, [w + 0.005, 0.0045, 0.005], 0.002, frameM, [s * 0.0335, 0.144 - hh / 2, gz + 0.001], [0, s * 0.1, 0]);
        rbox(this.head, [0.0045, hh, 0.005], 0.002, frameM, [s * (0.0335 + w / 2), 0.144, gz], [0, s * 0.1, 0]);
        seam(this.head, [
          [s * (0.0335 + w / 2), 0.156, gz - 0.002], [s * 0.07, 0.152, 0.02], [s * 0.071, 0.144, -0.028],
        ], 0.0022, frameM);
      }
      rbox(this.head, [0.019, 0.0045, 0.005], 0.002, frameM, [0, 0.157, 0.076]);
    }

    if (a.backpack > 0) this.buildBackpack(a.backpack, metal, M);

    if (a.accessory === 2) {
      const maskM = M(mat('#7fa3a8', 0.95, { tex: 'weave', repeat: 3 }));
      const maskDark = M(mat('#64868c', 0.95, { tex: 'weave', repeat: 3 }));
      rbox(this.head, [0.084, 0.06, 0.013], 0.008, maskM, [0, 0.074, 0.074], [0.16, 0, 0], true);
      for (const sd of [-1, 1]) {
        rbox(this.head, [0.042, 0.054, 0.01], 0.006, maskM,
          [sd * 0.052, 0.078, 0.056], [0.1, sd * 0.62, 0], true);
        seam(this.head, [[sd * 0.066, 0.098, 0.04], [sd * 0.07, 0.122, -0.005],
          [sd * 0.066, 0.06, 0.032]], 0.0018, maskDark);
      }
      for (const py of [0.088, 0.07])
        rbox(this.head, [0.076, 0.0035, 0.004], 0.0015, maskDark, [0, py, 0.082], [0.16, 0, 0]);
    }

    if (a.accessory === 1) {
      const strapM = M(mat('#33302c', 0.85, { tex: 'weave', repeat: 2 }));
      const strap = new THREE.Mesh(new THREE.TorusGeometry(0.029, 0.0085, 8, 20), strapM);
      strap.rotation.x = Math.PI / 2;
      strap.scale.set(1, 0.82, 1);
      put(this.foreL, strap, [0, -0.238, 0]);
      rbox(this.foreL, [0.015, 0.047, 0.04], 0.006, darkM, [-0.031, -0.238, 0], [0, 0, 0.06]);
      rbox(this.foreL, [0.005, 0.039, 0.033], 0.003,
        M(new THREE.MeshStandardMaterial({ color: '#1d2b33', roughness: 0.2, emissive: '#2e5a66', emissiveIntensity: 0.55 })),
        [-0.04, -0.238, 0], [0, 0, 0.06]);
    }
  }

  private buildBackpack(kind: number, metal: THREE.Material,
    M: <T extends THREE.Material>(m: T) => T, parent: THREE.Object3D = this.chest,
    glb = false, female = false) {
    const base = kind === 2 ? '#71808c' : '#8a7263';
    const packM = M(mat(base, 0.95, { tex: 'ripstop', repeat: 3, desat: 0.05, dl: -0.01, vcol: true }));
    const packDark = M(mat(shade(base, -0.02), 0.96, { tex: 'ripstop', repeat: 3, desat: 0.04, dl: 0.03, vcol: true }));
    const strapM = M(mat(shade(base, -0.10), 0.95, { tex: 'weave', repeat: 2, vcol: true })); // r55 lighter + ribbon edge shading: near-black flat slab (hero-female)
    const pack = new THREE.Group();
    pack.position.set(0, 0.168, glb ? -0.16 : -0.104); // r41 GLB back is deeper; world-aligned holder
    pack.scale.set(0.8, 0.8, 0.68);
    pack.rotation.x = 0.04;
    const body = new THREE.Mesh(loft([
      { y: -0.225, rx: 0.112, rz: 0.052, cz: -0.018 },
      { y: -0.17, rx: 0.141, rz: 0.07, cz: -0.027 },
      { y: -0.04, rx: 0.148, rz: 0.076, cz: -0.03 },
      { y: 0.1, rx: 0.14, rz: 0.071, cz: -0.028 },
      { y: 0.19, rx: 0.115, rz: 0.059, cz: -0.023 },
      { y: 0.235, rx: 0.072, rz: 0.041, cz: -0.017 },
    ], {
      seg: 28, exp: 2.35, capTop: true, capBottom: true, uvRep: 2.4,
      disp: (ang, y, x) => {
        const out = Math.max(0, -Math.cos(ang));
        let dz = -out * gauss(y + 0.12, 0.09) * 0.008; // loaded sag
        dz += out * gauss(Math.abs(x) - 0.1, 0.03) * 0.004; // compression strap grooves
        const sh2 = 1 - gauss(y + 0.21, 0.05) * 0.16 - out * gauss(y - 0.2, 0.05) * 0.06;
        return [0, dz, sh2];
      },
    }), packM);
    body.castShadow = true;
    pack.add(body);
    // front pocket (outer face) with zipper arc
    const pocket = new THREE.Mesh(loft([
      { y: -0.155, rx: 0.078, rz: 0.026, cz: -0.088 },
      { y: -0.08, rx: 0.097, rz: 0.035, cz: -0.092 },
      { y: 0.0, rx: 0.092, rz: 0.033, cz: -0.09 },
      { y: 0.055, rx: 0.062, rz: 0.024, cz: -0.084 },
    ], { seg: 28, exp: 2.6, capTop: true, capBottom: true, uvRep: 2.2 }), packDark);
    pocket.castShadow = true;
    pack.add(pocket);
    const zipPts: V3[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = (i / 8 - 0.5) * 2;
      zipPts.push([t * 0.082, 0.028 - Math.abs(t) * 0.02, -0.122 + Math.abs(t) * 0.014]);
    }
    this.detail(seam(pack, zipPts, 0.0032, strapM));
    this.detail(rbox(pack, [0.013, 0.036, 0.006], 0.003, metal, [0.07, -0.012, -0.116], [0.3, 0, 0.15]));
    // main zipper following the lid + two pulls
    const mainZip: V3[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = (i / 8 - 0.5) * 2;
      mainZip.push([t * 0.115, 0.145 - Math.abs(t) * 0.045, -0.098 + Math.abs(t) * 0.026]);
    }
    this.detail(seam(pack, mainZip, 0.0035, strapM));
    this.detail(rbox(pack, [0.013, 0.038, 0.006], 0.003, metal, [0.04, 0.108, -0.108], [0.3, 0, -0.12]));
    this.detail(rbox(pack, [0.013, 0.038, 0.006], 0.003, metal, [0.062, 0.104, -0.105], [0.3, 0, 0.16]));
    // compression straps + buckles on the outer face, side bottle pockets
    for (const s of [-1, 1]) {
      const strap = new THREE.Mesh(ribbon(
        [[s * 0.102, 0.17, -0.088], [s * 0.104, 0.0, -0.1], [s * 0.102, -0.18, -0.09]],
        [[0, 0, -1], [0, 0, -1], [0, 0, -1]], 0.027, 0.007,
      ), strapM);
      pack.add(strap);
      rbox(pack, [0.038, 0.05, 0.016], 0.005, strapM, [s * 0.103, -0.055, -0.104]);
      this.detail(rbox(pack, [0.024, 0.032, 0.007], 0.003, metal, [s * 0.103, -0.055, -0.114]));
      const sidePocket = ell(pack, [0.01, 0.052, 0.036], packDark, [s * 0.142, -0.105, -0.032], [0, 0, s * 0.05], true);
      sidePocket.scale.set(0.01, 0.052, 0.036);
      this.detail(seam(pack, [
        [s * 0.16, -0.035, -0.075], [s * 0.172, -0.032, -0.032], [s * 0.16, -0.035, 0.012],
      ], 0.003, strapM));
    }
    // grab handle
    const handle = new THREE.Mesh(taperTube(
      [[-0.045, 0.222, -0.032], [0, 0.272, -0.038], [0.045, 0.222, -0.032]],
      t => 0.0095 * (1 - Math.abs(t - 0.5) * 0.3), 10, 0.62,
    ), strapM);
    pack.add(handle);
    parent.add(pack);

    // shoulder straps: padded ribbons hugging trap -> chest -> pack base.
    // r41: the procedural path (front z~0.066) sank inside the deeper
    // GLB chest — front straps invisible, top ends poking out beside
    // the hair. GLB gets its own path on the measured chest surface
    // (front z~0.148 at strap x), top end tucked into the pack, both
    // ends tapered. Procedural path unchanged.
    // r44: both GLB ends now bury INSIDE the pack body (the r41 ends
    // floated as brown tabs on the upper back / beside the hair and
    // at the waist hem — back view is the gameplay view), and the
    // front run hugs the narrowing waist instead of bowing out as a
    // suspender arc 3-4cm proud of the shirt.
    for (const s of [-1, 1]) {
      const fz = GLB_ACCESSORY_FIT.packStrapGlbFrontZ;
      const st = GLB_ACCESSORY_FIT.packStrapStart, en = GLB_ACCESSORY_FIT.packStrapEnd;
      const path: V3[] = glb ? [
        [s * st[0], st[1], st[2]],
        [s * 0.078, 0.37, -0.09], [s * 0.098, 0.405, -0.02],
        // r47 continuous surface run: shoulder crest -> chest -> waist
        // side, no segment sinking into the shirt (grey-blade read).
        [s * 0.096, 0.390, 0.062], [s * 0.102, 0.362, 0.122], // r55 diagonal run neck->bust->waist: vertical parallel slabs (hero-female)
        [s * 0.106, 0.3, fz - 0.014], [s * 0.112, 0.16, fz - 0.024],
        [s * 0.132, 0.082, 0.098], [s * 0.132, 0.078, 0.02], // r53 waist point x .118->.132 wraps the side earlier: pointed strap tip floated on the shirt front below the buckle (hero-face)
        [s * en[0], en[1], en[2]],
      ] : [
        [s * 0.07, GLB_ACCESSORY_FIT.packStrapTopY, -0.128],
        [s * 0.108, 0.408, -0.045], [s * 0.124, 0.4, 0.028],
        [s * 0.134, 0.325, 0.068], [s * 0.131, 0.17, 0.066],
        [s * 0.142, 0.085, 0.0], [s * 0.128, 0.095, -0.055],
      ];
      // r50 female front run proud of the bust (see femaleStrap fit)
      if (glb && female) for (let i = 4; i <= 7; i++) // r55 path already inset; boosts only
        path[i] = [path[i][0], path[i][1],
          path[i][2] + GLB_ACCESSORY_FIT.femaleStrap.boosts[i - 4]];
      const strap = new THREE.Mesh(ribbon(
        path,
        glb ? [
          [0, 0.45, -1], [s * 0.2, 0.6, -0.8], [s * 0.15, 1, -0.25],
          [s * 0.3, 0.8, 0.55], [s * 0.4, 0.35, 1],
          [s * 0.5, 0.05, 1], [s * 0.55, 0, 1], [s * 0.65, 0, 0.8],
          [s * 0.9, 0, 0.3], [s * 0.65, 0, -0.8],
        ] : [
          [0, 0.45, -1], [s * 0.15, 1, -0.25], [s * 0.35, 0.55, 1], [s * 0.5, 0.05, 1],
          [s * 0.55, 0, 1], [s * 0.85, 0, 0.45], [s * 0.65, 0, -0.8],
        ],
        glb ? GLB_ACCESSORY_FIT.packStrapWidth : 0.04, 0.008, t => (GLB_ACCESSORY_FIT.packStrapStartTaper
          + (1 - GLB_ACCESSORY_FIT.packStrapStartTaper) * clamp(t / 0.14, 0, 1))
          * (1 - clamp((t - 0.78) / 0.22, 0, 1) * 0.48), // r55 waist wrap tapers earlier: pointed dagger tip below buckle
        glb ? 0.38 : 0,
      ), strapM);
      strap.castShadow = true;
      parent.add(strap);
      const bx = female ? GLB_ACCESSORY_FIT.femaleStrap.buckleX : glb ? 0.108 : 0.136; // r55 on the diagonal strap axis
      const bz = female ? fz + GLB_ACCESSORY_FIT.femaleStrap.buckleZOff : glb ? fz - 0.016 : 0.082; // r47 buckle on strap surface; r50 female buckle was sunk in the bust
      rbox(parent, [0.034, 0.042, 0.011], 0.005, strapM, [s * bx, 0.215, bz], [0.06, -s * 0.42, 0]);
      this.detail(rbox(parent, [0.022, 0.028, 0.007], 0.003, metal, [s * (bx + 0.004), 0.215, bz + 0.007], [0.06, -s * 0.42, 0]));
    }
  }

  // ---------------------------------------------------------------- public API
  private makeNameTag(name: string): THREE.Sprite {
    // Headless (tests/tools): no canvas, empty sprite — every other
    // texture path in this file already guards `document`.
    if (typeof document === 'undefined') return new THREE.Sprite();
    const cv = document.createElement('canvas');
    const c = cv.getContext('2d')!;
    const font = '600 40px system-ui, sans-serif';
    c.font = font;
    const textW = name ? c.measureText(name).width : 0;
    cv.width = Math.ceil(textW + 64);
    cv.height = 76;
    if (name) {
      const x = 3, y = 8, w = cv.width - 6, h = 60, r = 30;
      c.beginPath(); c.roundRect(x, y, w, h, r);
      c.fillStyle = 'rgba(9,13,20,0.58)'; c.fill();
      c.strokeStyle = 'rgba(255,255,255,0.24)'; c.lineWidth = 2; c.stroke();
      c.fillStyle = '#e8b34b';
      c.beginPath(); c.arc(x + 26, y + h / 2, 6, 0, Math.PI * 2); c.fill();
      c.font = font; c.textAlign = 'left'; c.textBaseline = 'middle';
      c.shadowColor = 'rgba(0,0,0,0.55)'; c.shadowBlur = 5; c.shadowOffsetY = 2;
      c.fillStyle = '#f6f2ea';
      c.fillText(name, x + 44, y + h / 2 + 2);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.anisotropy = 4;
    const material = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const sp = new THREE.Sprite(material);
    const plateH = 0.16;
    sp.scale.set(Math.min(plateH * (cv.width / cv.height), 0.92), plateH, 1);
    sp.visible = !!name;
    const tmp = new THREE.Vector3();
    sp.onBeforeRender = (_renderer, _scene, camera) => {
      if (!(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
      const d = camera.position.distanceTo(sp.getWorldPosition(tmp));
      const near = THREE.MathUtils.smoothstep(d, 1.5, 2.6);
      const far = 1 - 0.45 * THREE.MathUtils.smoothstep(d, 18, 34);
      material.opacity = near * far;
      sp.visible = !!name;
    };
    return sp;
  }
  /** Drop small GLB meshes from the shadow pass: a hero/player carries
   *  dozens of caster meshes (fingers, seams, accessories) whose shadows
   *  are sub-texel at gameplay shadow resolutions, yet each one is a
   *  shadow draw call on every shadow refresh. Large parts keep casting,
   *  so the silhouette shadow is unchanged. Returns meshes trimmed. */
  trimShadowCasters(minTri = 4000): number {
    if (!this.glbRoot) return 0;
    let trimmed = 0;
    this.glbRoot.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.castShadow) return;
      const g = m.geometry;
      const tri = (g.index ? g.index.count : g.attributes.position.count) / 3;
      if (tri < minTri) { m.castShadow = false; trimmed++; }
    });
    return trimmed;
  }
  setName(name: string) {
    this.charName = name;
    const old = this.nameTag;
    this.group.remove(old);
    (old.material as THREE.SpriteMaterial).map?.dispose();
    old.material.dispose();
    this.nameTag = this.makeNameTag(name);
    this.nameTag.position.y = this.glbVariant === 'vy' ? 1.86 : this.glbRoot ? 1.9 : 1.94;
    this.group.add(this.nameTag);
  }
  setAppearance(a: Appearance) {
    // GLB-only slot, same variant, asset still loading: just record the
    // appearance; attachAsset applies it when the GLB lands. Rebuilding a
    // procedural body here was the hero-assignment hitch.
    if (this.glbOnly && !this.glbRoot && variantFor(a) === variantFor(this.appearance)) {
      this.appearance = { ...a };
      return;
    }
    // Same GLB variant: retint + rebuild accessories in place, no reload.
    if (this.glbRoot && variantFor(a) === this.glbVariant) {
      const prev = this.appearance;
      this.appearance = { ...a };
      this.applyGlbAppearance();
      // Colour-picker drags fire 'input' dozens of times a second; when
      // only colours changed the accessory geometry is identical, so
      // disposing/rebuilding it per tick was pure hitch on weak machines.
      if (prev.hairStyle !== a.hairStyle || (a.hairStyle === 4 && prev.hair !== a.hair)
        || prev.hat !== a.hat
        || prev.glasses !== a.glasses || prev.backpack !== a.backpack
        || prev.accessory !== a.accessory)
        this.buildGlbAccessories();
      return;
    }
    const pos = this.group.position.clone(), rot = this.group.rotation.y;
    const fresh = new Character(a, this.charName, { asset: false, lod: this.forcedLod, glbOnly: this.glbOnly });
    this.teardownGlb();
    this.loadToken++; // invalidate any pending asset load
    this.disposeProcedural();
    this.group.clear();
    this.group.add(...fresh.group.children);
    Object.assign(this, {
      body: fresh.body, head: fresh.head, torso: fresh.torso,
      armL: fresh.armL, armR: fresh.armR, legL: fresh.legL, legR: fresh.legR,
      foreL: fresh.foreL, foreR: fresh.foreR, shinL: fresh.shinL, shinR: fresh.shinR,
      hips: fresh.hips, chest: fresh.chest, handL: fresh.handL, handR: fresh.handR,
      footL: fresh.footL, footR: fresh.footR, eyeL: fresh.eyeL, eyeR: fresh.eyeR,
      appearance: fresh.appearance, nameTag: fresh.nameTag, materials: fresh.materials,
      detailMeshes: fresh.detailMeshes, detailOn: fresh.detailOn, shadowMesh: fresh.shadowMesh,
    });
    this.bindDetailLOD();
    this.group.position.copy(pos);
    this.group.rotation.y = rot;
    this.disposed = false;
    this.assetRetries = 0; // fresh appearance = fresh retry budget
    this.beginAssetLoad();
  }
  private disposeProcedural() {
    // Geometries are generated per character; textures are shared uploads.
    // The GLB subtree shares geometry/textures with the asset cache and is
    // torn down separately (only its cloned materials are disposed).
    const geos = new Set<THREE.BufferGeometry>();
    this.group.traverse(o => {
      if (o === this.glbRoot) return;
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !this.isInGlb(o)) geos.add(m.geometry);
    });
    for (const g of geos) g.dispose();
    for (const m of this.materials) m.dispose();
    const tag = this.nameTag.material as THREE.SpriteMaterial;
    tag.map?.dispose(); tag.dispose();
  }
  private isInGlb(o: THREE.Object3D): boolean {
    for (let n: THREE.Object3D | null = o; n; n = n.parent) {
      if (n === this.glbRoot) return true;
    }
    return false;
  }
  dispose() {
    this.disposed = true;
    this.loadToken++;
    this.teardownGlb();
    this.disposeProcedural();
  }

  // ---------------------------------------------------------------- animation
  update(dt: number, anim: string, speed = 0) {
    // 1/12 s cap, not 1/20: below 20 fps the old cap ran the pose in
    // slow motion against full-speed physics (gait at 75% at 15 fps
    // = guaranteed foot slide on the weak machine). All blend/damp
    // math here is exp-based and stable at this dt; the cap only
    // guards tab-switch spikes.
    // A NaN/negative dt (rAF timestamp glitch, remote state) used to
    // poison clock/phase/gait smoothing permanently — every later
    // frame stayed NaN and the figure froze in a broken pose.
    if (!(dt > 0)) dt = 0;
    dt = Math.min(dt, 1 / 12);
    if (!Number.isFinite(speed)) speed = 0;
    this.lastAnim = anim; this.lastSpeed = speed;
    this.fsm.set(anim);
    this.fsm.tick(dt);
    this.clock += dt;
    // Turn rate + acceleration for lean (group yaw is set by the game
    // each frame; differencing it here works regardless of order).
    // r38 moved out of updateGlb so the procedural seated pose leans
    // with the same signal; updateGlb's snap call (dt=0) never
    // double-counted it and still does not.
    if (dt > 0) {
      const yaw = this.group.rotation.y;
      if (this.prevYaw !== null) {
        let dy = yaw - this.prevYaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        const inst = clamp(dy / dt, -6, 6);
        this.yawRate += (inst - this.yawRate) * (1 - Math.exp(-dt * 7));
      }
      this.prevYaw = yaw;
      const acc = clamp((speed - this.prevSpeedSm) / Math.max(dt, 1e-3), -8, 8);
      this.accelSm += (acc - this.accelSm) * (1 - Math.exp(-dt * 5));
      this.prevSpeedSm += (speed - this.prevSpeedSm) * (1 - Math.exp(-dt * 8));
    }
    // GLB on screen (hero slot, or player/remote after asset load): the
    // procedural body is hidden, so computing its pose every frame —
    // restPose allocation, Object.keys + regex damping over ~40 keys,
    // applyPose rotations, eye blink — was pure CPU/GC churn. The GLB
    // path (mixer + life layer + morph blink) is self-contained.
    if (this.glbOnly || this.glbState === 'glb') { this.updateGlb(dt, anim, speed); return; }
    const t = this.clock;
    const moving = anim === 'walk' || anim === 'run' || anim === 'sprint';
    const effort = anim === 'sprint' ? 1 : anim === 'run' ? 0.72 : anim === 'walk' ? 0.42 : 0;

    if (moving) {
      // Cadence matched to stride geometry so the stance foot travels
      // backward at ground speed instead of skating.
      const amp = gaitAmp(speed);
      const rate = clamp(speed / (0.86 * amp * (0.82 + effort * 0.13)), 3.6, 14);
      this.phase += dt * rate;
    } else if (anim === 'swim' || anim === 'climb' || anim === 'dance') {
      this.phase += dt * 4.6;
    } else {
      this.phase += dt * 1.4;
    }
    const p = this.phase;
    const pose = this.poseTarget;
    Object.assign(pose, REST_POSE);

    const breathRate = moving ? 2.6 : 1.5;
    pose.breath = Math.sin(t * breathRate) * (moving ? 0.45 : 1);
    pose.chestRX += pose.breath * 0.01;
    pose.armLZ -= pose.breath * 0.01;
    pose.armRZ += pose.breath * 0.01;

    if (moving) this.gaitPose(pose, p, speed, effort);
    else if (anim === 'idle') this.idlePose(pose, t);
    else if (anim === 'jump') {
      pose.legLX = -0.48; pose.legRX = 0.3; pose.shinLX = 0.9; pose.shinRX = 0.55;
      pose.footLX = 0.45; pose.footRX = 0.5;
      pose.armLZ = -0.8; pose.armRZ = 0.8; pose.armLX = -0.32; pose.armRX = -0.32;
      pose.foreLX = -0.45; pose.foreRX = -0.45;
      pose.chestRX = 0.13; pose.headRX = -0.07;
    } else if (anim === 'fall') {
      const flail = Math.sin(t * 7) * 0.16;
      pose.armLZ = -1.85 + flail; pose.armRZ = 1.85 - flail;
      pose.foreLX = -0.32; pose.foreRX = -0.32;
      pose.legLX = 0.28; pose.legRX = -0.26; pose.shinLX = 0.42; pose.shinRX = 0.24;
      pose.footLX = 0.42; pose.footRX = 0.42;
      pose.bodyRX = -0.09; pose.headRX = 0.16;
    } else if (anim === 'sit' || anim === 'drive' || anim === 'passenger'
      || anim === 'ride') {
      pose.bodyY = -0.47; // seat anchor contract (vehicle.seatPosition) — do not change
      pose.legLX = -1.44; pose.legRX = -1.41; pose.shinLX = 1.43; pose.shinRX = 1.4;
      pose.footLX = 0.01; pose.footRX = 0.03;
      pose.legLZ = -0.045; pose.legRZ = 0.05;
      pose.chestRX = 0.05;
      if (anim === 'ride') {
        // r38: 'ride' fell through to idlePose — the fallback rider
        // stood upright on the moving bike. Seated grip pose plus
        // the same lean signal as the GLB layer (body rolls most,
        // chest adds, head counter-rolls/yaws into the turn).
        const [roll, pitch] = rideLeanAngles(this.yawRate,
          Math.abs(speed), this.accelSm, anim);
        pose.armLX = -0.85; pose.armRX = -0.85;
        pose.armLZ = -0.22; pose.armRZ = 0.22;
        pose.foreLX = -0.30; pose.foreRX = -0.30;
        pose.handLX = -0.3; pose.handRX = -0.3;
        pose.legLZ = -0.16; pose.legRZ = 0.16; // knees grip the tank
        pose.shinLX = 1.52; pose.shinRX = 1.52; // feet back on pegs
        pose.bodyRZ = roll * 0.72; pose.chestRZ = roll * 0.38;
        pose.chestRX = 0.16 + pitch;
        pose.headRZ = -roll * 0.42;
        pose.headRY = clamp(this.yawRate * 0.08, -0.22, 0.22);
        pose.headRX = -0.06 - pitch * 0.5;
      } else if (anim === 'drive') {
        const steer = Math.sin(t * 0.7) * 0.09 + Math.sin(t * 0.23) * 0.05;
        pose.armLX = -0.93 + steer * 0.28; pose.armRX = -0.93 - steer * 0.28;
        pose.armLZ = -0.17 + steer * 0.55; pose.armRZ = 0.17 + steer * 0.55;
        pose.armLY = 0.3; pose.armRY = -0.3;
        pose.foreLX = -0.58 - steer * 0.35; pose.foreRX = -0.58 + steer * 0.35;
        pose.handLX = -0.42; pose.handRX = -0.42;
        pose.handLY = 0.45; pose.handRY = -0.45; // palms wrap the rim
        pose.legRX = -1.36; pose.shinRX = 1.3; pose.footRX = 0.16;
        pose.chestRY = steer * 0.55; pose.chestRZ = steer * 0.3;
        pose.headRY = steer * 1.1 + Math.sin(t * 0.45) * 0.1;
        pose.headRX = 0.04;
        const [roll, pitch] = rideLeanAngles(this.yawRate,
          Math.abs(speed), this.accelSm, anim); // r38 cornering sway
        pose.bodyRZ = roll * 0.6; pose.chestRZ += roll * 0.4;
        pose.chestRX += pitch; pose.headRZ = -roll * 0.4;
      } else if (anim === 'passenger') {
        pose.armLX = -0.3; pose.armRX = -0.16;
        pose.armLZ = -0.2; pose.armRZ = 0.28;
        pose.foreLX = -0.85; pose.foreRX = -0.5;
        pose.chestRZ = 0.045; pose.chestRX = 0.09;
        pose.headRY = Math.sin(t * 0.35) * 0.3; pose.headRZ = 0.07;
        const [roll, pitch] = rideLeanAngles(this.yawRate,
          Math.abs(speed), this.accelSm, anim); // r38 cornering sway
        pose.bodyRZ = roll * 0.6; pose.chestRZ += roll * 0.4;
        pose.chestRX += pitch; pose.headRZ += -roll * 0.4;
        pose.legLZ = -0.06; pose.legRZ = 0.14;
      } else {
        pose.armLX = -0.5; pose.armRX = -0.46; // hands resting toward knees
        pose.armLZ = -0.26; pose.armRZ = 0.28;
        pose.foreLX = -0.18; pose.foreRX = -0.22;
        pose.handLX = -0.28; pose.handRX = -0.28;
        pose.handLY = 0.85; pose.handRY = -0.85; // palms down on thighs
        pose.chestRX = 0.1; pose.headRX = -0.05;
        pose.bodyY += Math.sin(t * 1.5) * 0.004;
      }
    } else if (anim === 'carry') {
      const sway = Math.sin(t * 2.2) * 0.03;
      pose.armLX = -0.52; pose.armRX = -0.52;
      pose.armLZ = -0.15; pose.armRZ = 0.15;
      pose.foreLX = -1.2 + sway; pose.foreRX = -1.2 - sway;
      pose.handLY = 0.7; pose.handRY = -0.7;
      pose.chestRX = 0.08; pose.headRX = 0.13;
      pose.bodyY = Math.sin(t * 2.2) * 0.008;
    } else if (anim === 'phone') {
      pose.armRX = -0.4; pose.armRZ = 0.18; pose.foreRX = -1.5;
      pose.handRY = -0.9; pose.handRZ = Math.sin(t * 5.5) * 0.06;
      pose.headRX = 0.32; pose.headRY = 0.08; pose.chestRX = 0.07;
      pose.armLX = 0.05; pose.foreLX = -0.26;
    } else if (anim === 'wave' || anim === 'highfive') {
      // Upper arm diagonal up-out, elbow soft, forearm up beside the head,
      // palm turned to the viewer. The wag lives in forearm + wrist lag.
      pose.armRZ = 2.18; pose.armRX = -0.16; pose.armRY = -0.1;
      pose.foreRZ = 0.92; pose.foreRX = -0.12;
      pose.handRY = 1.55; pose.handRX = -0.1;
      if (anim === 'wave') {
        const wag = Math.sin(t * 6.2);
        pose.foreRZ += wag * 0.3;
        pose.foreRX = -0.12 + Math.sin(t * 6.2 - 0.5) * 0.06;
        pose.handRZ = Math.sin(t * 6.2 - 0.85) * 0.52;
        pose.handRY = 1.55 + Math.sin(t * 6.2 - 0.6) * 0.16;
        pose.armRZ += Math.sin(t * 6.2 - 1.4) * 0.045;
        pose.headRZ = 0.08 + wag * 0.02; pose.headRY = -0.12;
        pose.chestRZ = 0.04; pose.chestRY = -0.1;
        pose.hipsRY = -0.04;
        pose.armLX = 0.04 + wag * 0.025; pose.armLZ = -0.15; pose.handLZ = wag * 0.04;
        pose.bodyRZ = Math.sin(t * 6.2 - 0.9) * 0.014;
        pose.bodyY = Math.abs(Math.sin(t * 3.1)) * 0.006;
      } else {
        pose.foreRZ = 0.98;
        pose.bodyY = Math.abs(Math.sin(t * 5)) * 0.028;
        pose.headRX = -0.11;
      }
      pose.armLX = 0.04; pose.foreLX = -0.26;
    } else if (anim === 'photo') {
      pose.armLX = -0.88; pose.armRX = -0.88;
      pose.armLZ = -0.32; pose.armRZ = 0.32;
      pose.foreLX = -0.48; pose.foreRX = -0.48;
      pose.handLY = 0.8; pose.handRY = -0.8;
      pose.headRZ = 0.09; pose.headRX = 0.05;
      pose.bodyY = -0.028 + Math.sin(t * 1.8) * 0.005;
      pose.shinLX = pose.shinRX = 0.11; pose.legLX = pose.legRX = -0.07;
    } else if (anim === 'dance') {
      const beat = t * 6.4;
      pose.bodyY = Math.abs(Math.sin(beat)) * 0.065;
      pose.bodyX = Math.sin(beat * 0.5) * 0.048;
      pose.hipsRY = Math.sin(beat * 0.5) * 0.28;
      pose.hipsRZ = Math.sin(beat) * 0.065;
      pose.chestRY = -Math.sin(beat * 0.5) * 0.2;
      pose.chestRZ = Math.sin(beat + 0.6) * 0.075;
      pose.armLZ = -2.3 + Math.sin(beat) * 0.42;
      pose.armRZ = 2.3 - Math.sin(beat + Math.PI) * 0.42;
      pose.foreLZ = Math.sin(beat * 2) * 0.28;
      pose.foreRZ = -Math.sin(beat * 2) * 0.28;
      pose.legLX = -0.16 + Math.max(0, Math.sin(beat)) * 0.23;
      pose.legRX = -0.16 + Math.max(0, -Math.sin(beat)) * 0.23;
      pose.shinLX = 0.28; pose.shinRX = 0.28;
      pose.headRZ = Math.sin(beat) * 0.085;
      pose.headRX = Math.sin(beat * 2) * 0.055;
    } else if (anim === 'swim') {
      pose.bodyRX = 1.16; pose.bodyY = -0.52 + Math.sin(t * 2.4) * 0.028;
      pose.bodyRZ = Math.sin(p) * 0.13;
      pose.armLX = -2.55 + Math.sin(p) * 1.45;
      pose.armRX = -2.55 + Math.sin(p + Math.PI) * 1.45;
      pose.armLZ = -0.33; pose.armRZ = 0.33;
      pose.foreLX = -0.48 - Math.max(0, Math.cos(p)) * 0.65;
      pose.foreRX = -0.48 - Math.max(0, -Math.cos(p)) * 0.65;
      pose.legLX = Math.sin(p * 2) * 0.4;
      pose.legRX = -Math.sin(p * 2) * 0.4;
      pose.shinLX = 0.24 + Math.max(0, Math.sin(p * 2)) * 0.28;
      pose.shinRX = 0.24 + Math.max(0, -Math.sin(p * 2)) * 0.28;
      pose.footLX = pose.footRX = 0.72;
      pose.headRX = -0.52; pose.headRY = Math.sin(p) * 0.33;
    } else if (anim === 'climb') {
      pose.bodyRX = 0.21; pose.chestRX = 0.1; pose.headRX = -0.28;
      pose.armLX = -2.5 + Math.sin(p) * 0.52;
      pose.armRX = -2.5 + Math.sin(p + Math.PI) * 0.52;
      pose.armLZ = -0.28; pose.armRZ = 0.28;
      pose.foreLX = -0.42 - Math.max(0, Math.sin(p)) * 0.55;
      pose.foreRX = -0.42 - Math.max(0, -Math.sin(p)) * 0.55;
      pose.legLX = -0.52 + Math.sin(p + Math.PI) * 0.56;
      pose.legRX = -0.52 + Math.sin(p) * 0.56;
      pose.shinLX = 0.66 + Math.max(0, -Math.sin(p)) * 0.55;
      pose.shinRX = 0.66 + Math.max(0, Math.sin(p)) * 0.55;
      pose.bodyY = Math.sin(p * 2) * 0.018;
      pose.hipsRY = Math.sin(p) * 0.11;
    } else {
      this.idlePose(pose, t);
    }

    // Damp toward target; feet/shins track gait almost exactly (lag there
    // reads as foot-skate), head/chest trailing slightly sells weight.
    const cur = this.pose as unknown as Record<string, number>;
    const tgt = pose as unknown as Record<string, number>;
    // One exp() per distinct rate, not per key.
    const f = (rate: number) => 1 - Math.exp(-dt * rate);
    const f58 = f(58), f42 = f(42), f30 = f(30), f16 = f(16), f14 = f(14), f11 = f(11);
    for (let i = 0; i < POSE_DAMP.length; i++) {
      const [key, rateMoving, rateStill] = POSE_DAMP[i];
      const rate = moving ? rateMoving : rateStill;
      const k = rate === 58 ? f58 : rate === 42 ? f42 : rate === 30 ? f30
        : rate === 16 ? f16 : rate === 14 ? f14 : f11;
      cur[key] += (tgt[key] - cur[key]) * k;
    }
    this.applyPose(this.pose);
    this.updateGlb(dt, anim, speed);

    // Blink + gaze wander on the eye patches.
    const cycle = Math.floor(t / 3.7);
    const jitter = ((Math.sin(cycle * 127.1) * 43758.5453) % 1 + 1) % 1;
    const bt = (t % 3.7) - jitter * 1.6;
    const blinkAt = (x: number) => x < 0 || x > 0.26 ? 0
      : x < 0.09 ? x / 0.09 : 1 - (x - 0.09) / 0.17;
    const lid = Math.max(blinkAt(bt), cycle % 4 === 2 ? blinkAt(bt - 0.38) : 0);
    const eyeScale = 1 - lid * 0.86;
    const gaze = Math.tanh(Math.sin(t * 0.37) + Math.sin(t * 0.131) * 0.85) * 0.1;
    const gazeY = Math.tanh(Math.sin(t * 0.29 + 1.3)) * 0.04;
    for (const [eye, s] of [[this.eyeL, -1], [this.eyeR, 1]] as const) {
      if (!eye) continue;
      eye.scale.set(s < 0 ? -1 : 1, eyeScale, 1);
      eye.rotation.y = s * 0.24 + gaze;
      eye.rotation.x = -0.06 + gazeY;
    }
  }

  private idlePose(pose: Pose, t: number) {
    const shift = Math.sin(t * 0.42);
    pose.bodyX = shift * 0.02;
    pose.hipsRZ = shift * 0.036;
    pose.chestRZ = -shift * 0.025;
    pose.bodyY = Math.sin(t * 1.5) * 0.005 - Math.abs(shift) * 0.007;
    pose.legLZ = -0.02 - Math.max(0, shift) * 0.028;
    pose.legRZ = 0.02 + Math.max(0, -shift) * 0.028;
    pose.shinLX = 0.03 + Math.max(0, -shift) * 0.06;
    pose.shinRX = 0.03 + Math.max(0, shift) * 0.06;
    pose.armLX = Math.sin(t * 0.87) * 0.028;
    pose.armRX = Math.sin(t * 0.79 + 1.7) * 0.025;
    pose.armLZ = -0.13 - Math.max(0, shift) * 0.024;
    pose.armRZ = 0.13 + Math.max(0, -shift) * 0.024;
    pose.foreLX = -0.25 + Math.sin(t * 0.7) * 0.035;
    pose.foreRX = -0.2 - Math.sin(t * 0.7) * 0.035;
    pose.handLX = -0.07 + Math.sin(t * 0.8) * 0.04;
    pose.handRX = -0.04 - Math.sin(t * 0.8) * 0.04;
    pose.handLY = Math.sin(t * 0.53) * 0.08; pose.handRY = -Math.sin(t * 0.47 + 1.2) * 0.08;
    pose.handLZ = Math.sin(t * 0.61 + 0.4) * 0.03; pose.handRZ = -Math.sin(t * 0.57) * 0.03;
    pose.foreLZ = Math.sin(t * 0.44) * 0.025; pose.foreRZ = -Math.sin(t * 0.44 + 0.8) * 0.025;
    pose.armLY = 0.1 + Math.sin(t * 0.39) * 0.035; pose.armRY = -0.1 - Math.sin(t * 0.35 + 2) * 0.035;
    const glance = Math.sin(t * 0.21) + Math.sin(t * 0.083) * 0.7;
    pose.headRY = Math.tanh(glance * 1.15) * 0.16;
    pose.headRX = Math.sin(t * 0.41) * 0.03;
    pose.headRZ = Math.sin(t * 0.29) * 0.02;
    pose.chestRY = pose.headRY * 0.22 - shift * 0.018;
    pose.footLY = -0.05 - Math.max(0, shift) * 0.028;
    pose.footRY = 0.05 + Math.max(0, -shift) * 0.028;
    pose.footLX = Math.max(0, -shift) * 0.045;
    pose.footRX = Math.max(0, shift) * 0.045;
    pose.hipsRY = shift * 0.028;
  }

  private gaitPose(pose: Pose, p: number, speed: number, effort: number) {
    const amp = gaitAmp(speed) * (1 + effort * 0.16);
    const sL = Math.sin(p), sR = Math.sin(p + Math.PI);
    // Leg swing sign: legLX positive swings the leg backward (rotation.x),
    // so forward reach is at sin = -1. Knee flexes through swing-through
    // and briefly at loading; ankle dorsiflexes at heel strike, plantar-
    // flexes sharply at toe-off.
    pose.legLX = sL * amp;
    pose.legRX = sR * amp * 0.97;
    pose.footLY = -0.05 - Math.max(0, -sL) * 0.03;
    pose.footRY = 0.055 + Math.max(0, -sR) * 0.028;
    const knee = (ph: number) =>
      0.05 + Math.pow(Math.max(0, Math.sin(ph - 1.15)), 1.25) * (0.6 + effort * 0.95)
      + Math.max(0, Math.cos(ph - 0.4)) * 0.1;
    pose.shinLX = knee(p);
    pose.shinRX = knee(p + Math.PI);
    const foot = (ph: number) =>
      Math.pow(Math.max(0, Math.sin(ph - 0.2)), 1.5) * (0.32 + effort * 0.32)
      - Math.pow(Math.max(0, -Math.sin(ph + 0.55)), 1.4) * 0.16;
    pose.footLX = foot(p);
    pose.footRX = foot(p + Math.PI);
    pose.legLZ = -0.018 - Math.max(0, Math.cos(p)) * 0.018;
    pose.legRZ = 0.018 + Math.max(0, -Math.cos(p)) * 0.018;

    pose.hipsRY = sL * (0.065 + effort * 0.055);
    pose.chestRY = -sL * (0.055 + effort * 0.065);
    pose.hipsRZ = Math.cos(p) * (0.038 + effort * 0.028);
    pose.chestRZ = -Math.cos(p) * 0.028 + sL * 0.011;
    pose.bodyX = Math.cos(p) * 0.013;

    // Pelvis drop at double support from stride geometry: split legs
    // at +-amp shorten vertical reach by L(1-cos amp), L~0.86 m.
    // The old effort-only bob under-dropped at run (feet hovered
    // ~3 cm at double support, then sank at mid-stance). Knee
    // flexion absorbs part, hence 0.5x and the cap (flight phase).
    const bob = clamp(0.86 * (1 - Math.cos(amp)) * 0.5, 0.02, 0.065);
    pose.bodyY = -bob * (0.5 - 0.5 * Math.cos(2 * p)) + effort * effort * 0.048 * Math.max(0, Math.sin(2 * p - 0.6));
    pose.bodyRX = effort * 0.045;
    pose.chestRX = 0.03 + effort * 0.27 + Math.sin(2 * p - 0.5) * (0.011 + effort * 0.013);

    const armAmp = amp * (0.62 + effort * 0.44);
    pose.armLX = -sL * armAmp;
    pose.armRX = -sR * armAmp;
    const elbowBase = 0.3 + effort * 0.95;
    pose.foreLX = -(elbowBase + Math.sin(p - 0.55) * (0.13 + effort * 0.2));
    pose.foreRX = -(elbowBase * 0.96 + Math.sin(p + Math.PI - 0.55) * (0.12 + effort * 0.19));
    pose.armLZ = -0.135 - effort * 0.05 + Math.cos(p) * 0.028;
    pose.armRZ = 0.135 + effort * 0.05 + Math.cos(p) * 0.028;
    pose.foreLZ = Math.max(0, Math.sin(p - 0.55)) * 0.09;
    pose.foreRZ = -Math.max(0, Math.sin(p + Math.PI - 0.55)) * 0.09;
    pose.handLZ = Math.sin(p - 0.5) * 0.08;
    pose.handRZ = -Math.sin(p - 0.5) * 0.08;
    pose.handLX = -0.1 - effort * 0.09 + Math.sin(p - 0.9) * 0.075;
    pose.handRX = -0.1 - effort * 0.09 + Math.sin(p + Math.PI - 0.9) * 0.075;
    pose.handLY = Math.sin(p - 1.1) * 0.09; pose.handRY = Math.sin(p + Math.PI - 1.1) * 0.09;
    pose.armLY = 0.12 + effort * 0.2;
    pose.armRY = -0.12 - effort * 0.2;

    pose.headRX = -(0.03 + effort * 0.16) * 0.55 + Math.sin(2 * p) * 0.018;
    pose.headRZ = -pose.hipsRZ * 0.55;
    pose.headRY = sL * 0.038;
  }

  private applyPose(pose: Pose) {
    this.body.position.set(pose.bodyX, pose.bodyY, 0);
    this.body.rotation.set(pose.bodyRX, pose.bodyRY, pose.bodyRZ);
    this.hips.rotation.set(0, pose.hipsRY, pose.hipsRZ);
    this.chest.rotation.set(pose.chestRX, pose.chestRY, pose.chestRZ);
    const b = pose.breath;
    this.chest.scale.set(1 + b * 0.01, 1, 1 + b * 0.016);
    this.head.rotation.set(pose.headRX, pose.headRY, pose.headRZ);
    this.armL.rotation.set(pose.armLX, pose.armLY, pose.armLZ);
    this.armR.rotation.set(pose.armRX, pose.armRY, pose.armRZ);
    this.foreL.rotation.set(pose.foreLX, 0, pose.foreLZ);
    this.foreR.rotation.set(pose.foreRX, 0, pose.foreRZ);
    this.handL.rotation.set(pose.handLX, pose.handLY, pose.handLZ);
    this.handR.rotation.set(pose.handRX, pose.handRY, pose.handRZ);
    this.legL.rotation.set(pose.legLX, 0, pose.legLZ);
    this.legR.rotation.set(pose.legRX, 0, pose.legRZ);
    this.shinL.rotation.x = pose.shinLX;
    this.shinR.rotation.x = pose.shinRX;
    this.footL.rotation.set(pose.footLX, pose.footLY, 0);
    this.footR.rotation.set(pose.footRX, pose.footRY, 0);
  }
}

function gaitAmp(speed: number): number {
  return clamp(0.28 + speed * 0.062, 0.34, 0.82);
}
