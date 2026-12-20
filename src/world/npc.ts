import * as THREE from 'three';
import { surfaceHeight, stepVisualY, VEHICLE_STEP_UP, type Collider } from './city';
import { resolveColliderPocket, insideAnyCollider, vehicleOverlapsColliders, vehiclePairOverlapsFwd } from '../game/life';
import { Character } from '../entities/character';
import type { Appearance } from '../../shared/protocol';
export type NPCDef={id:string;name:string;job:string;district:string;home:[number,number];work:[number,number];leisure:[number,number];personality:string;color:string;lines:string[];important?:boolean};
export const NPCS:NPCDef[]=[
 {id:'co-ba',name:'Cô Ba',job:'Chủ quán bánh mì',district:'Trung Tâm Ánh Dương',home:[-30,58],work:[-16,40],leisure:[0,30],personality:'ấm áp, hay trêu',color:'#d95d4e',lines:['Ăn sáng chưa con? Bánh mì cô Ba còn nóng nè.','Hai đứa mới tới thành phố hả? Cứ ghé cô, thiếu gì cô chỉ.'],important:true},
 {id:'anh-hung',name:'Anh Hùng',job:'Thợ sửa xe',district:'Phố Cũ Vĩnh An',home:[-205,62],work:[-196,22],leisure:[-185,48],personality:'thẳng tính, giỏi nghề',color:'#315d7d',lines:['Xe kêu ở đâu, nổ máy lên anh nghe thử.','Đừng tiếc tiền thay nhớt, tiếc là dắt bộ đó.'],important:true},
 {id:'chi-lan',name:'Chị Lan',job:'Tiểu thương chợ',district:'Phố Cũ Vĩnh An',home:[-218,20],work:[-185,48],leisure:[-170,66],personality:'nhanh nhẹn',color:'#3f7d3a',lines:['Rau mới hái sáng nay, tươi lắm em.','Chợ đêm cuối tuần vui hơn nhiều.']},
 {id:'chu-tam',name:'Chú Tám',job:'Ngư dân',district:'Vịnh Lam',home:[176,58],work:[238,150],leisure:[218,168],personality:'trầm, kể chuyện biển',color:'#23706b',lines:['Chiều nay biển êm, cá vào gần bờ.','Đi thuyền nhớ xem mây phía đông.'],important:true},
 {id:'mai',name:'Mai',job:'Nhiếp ảnh gia',district:'Vịnh Lam',home:[160,52],work:[205,120],leisure:[238,176],personality:'mơ mộng',color:'#a44a7a',lines:['Hoàng hôn ở cầu tàu đẹp nhất lúc 17 giờ 40.','Hai bạn đứng gần nhau chút, mình chụp cho.']},
 {id:'khoa',name:'Khoa',job:'Tài xế giao hàng',district:'Trung Tâm Ánh Dương',home:[42,64],work:[14,28],leisure:[-16,43],personality:'hài hước',color:'#d29a3a',lines:['Đơn này giao trước giờ cao điểm là thắng đời 1-0.','Hẻm Vĩnh An tắt hơn đường lớn đó.']},
 {id:'ba-sau',name:'Bà Sáu',job:'Chủ nhà vườn, giữ bản đồ mực xanh',district:'Ngoại Ô An Bình',home:[-248,150],work:[-238,142],leisure:[-205,222],personality:'hiền, nhớ dai',color:'#6b7f59',lines:['Vườn năm nay sai trái, hai đứa phụ bà một tay nhé.','Bản đồ mực xanh bà giữ cả đời — thành phố này sắp bị người ta vẽ lại.'],important:true},
 {id:'ong-tu',name:'Ông Tư',job:'Chủ kho cảng Đông Thành',district:'Cảng Đông Thành',home:[205,-38],work:[205,-52],leisure:[218,72],personality:'trầm, nghĩa khí',color:'#5d5346',lines:['Kho cảng này từng cứu cả chợ một mùa bão. Bão tới, cửa kho mở cho bà con.','Xe cũ của ông chưa từng bỏ ai giữa đường đâu con.'],important:true},
 {id:'duc',name:'Đức',job:'Hướng dẫn viên đèo',district:'Đèo Hải Vân',home:[8,-205],work:[-8,-262],leisure:[28,-248],personality:'phiêu lưu',color:'#5d7a3a',lines:['Qua cua nhớ giảm tốc, cảnh đẹp không chạy mất đâu.','Trên đèo có trạm cũ ít người biết.'],important:true},
 {id:'linh',name:'Linh',job:'Sinh viên',district:'Trung Tâm Ánh Dương',home:[58,-18],work:[0,24],leisure:[92,58],personality:'năng động',color:'#e9b44c',lines:['Chiều nay quảng trường có nhạc mộc đó.','Mình đang săn ảnh 6 khu của Vịnh Dương.']},
 {id:'ong-phat',name:'Ông Phát',job:'Người giữ nhà cổ Vĩnh An',district:'Phố Cũ Vĩnh An',home:[-205,30],work:[-205,30],leisure:[-185,48],personality:'bí ẩn',color:'#655044',lines:['Nhà cổ này còn vết mực xanh vẽ chiều cao của bà Sáu từng năm.','Bản đồ là của bà Sáu giữ; ông chỉ giữ căn nhà và những chuyện cũ.'],important:true},
 {id:'vy',name:'Vy',job:'Tay đua ven biển',district:'Vịnh Lam',home:[196,54],work:[205,132],leisure:[218,168],personality:'hiếu thắng, giữ lời',color:'#3a8ea5',lines:['Đường ven biển này mình thuộc từng cua. Muốn đua thì hẹn giờ.','Thua thì mình giữ lời, thắng thì đừng khoe khắp chợ nhé.'],important:true}];

// ---------------------------------------------------------------------------
// Lightweight NPC / traffic rendering.
//
// The previous build instantiated the full player Character (~140-166k tri)
// 12 times and the full Vehicle (24-47k tri) 8 times: 2.12M tri in the group,
// ~725k tri rendered at the city centre, 905 draw calls, 410 shadow casters
// and a multi-second build. NPCs/traffic now use purpose-built low-poly
// models with three distance LODs on one shared rig:
//   NPC near  (~2.6k tri) face texture, hair/hat, clothes detail, name tag
//   NPC mid   (~1.1k tri) same silhouette, plain head, fewer segments
//   NPC far   (~0.5k tri) merged torso+head, one-piece arms/legs, no shadows
//   Car near  (~2.1k tri) extruded body profile, glasshouse, interior+driver
//   Bike near (~2.2k tri) frame/tank/fork + seated rider with helmet
//   Vehicle far (~0.6k)   one merged body mesh + two axle meshes
// All parts are merged per animated segment with baked vertex colours, so a
// handful of shared materials and shared primitive/wheel geometries serve
// every NPC and vehicle; only the small merged segment geometry is per-NPC.
// Adult proportions (~1.78 m, ~7 heads) and muted palettes keep the look
// mature rather than toy-like.
// ---------------------------------------------------------------------------

type Part = { g: THREE.BufferGeometry; m: THREE.Matrix4; c: string };
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3();
function M(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx): THREE.Matrix4 {
  return new THREE.Matrix4().compose(_v.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
}
const P = (g: THREE.BufferGeometry, c: string, m: THREE.Matrix4 = M()): Part => ({ g, c, m });
const shade = (hex: string, f: number): string => '#' + new THREE.Color(hex).multiplyScalar(f).getHexString(THREE.SRGBColorSpace);
const mix = (a: string, b: string, t: number): string => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString(THREE.SRGBColorSpace);

// Shared primitive templates; merging never mutates them.
const geoCache = new Map<string, THREE.BufferGeometry>();
function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geoCache.get(key); if (!g) { g = make(); geoCache.set(key, g); } return g;
}
const sph = (w: number, h: number, ps = 0, pl = Math.PI * 2, ts = 0, tl = Math.PI) =>
  cached(`s${w},${h},${ps.toFixed(2)},${pl.toFixed(2)},${ts.toFixed(2)},${tl.toFixed(2)}`, () => new THREE.SphereGeometry(1, w, h, ps, pl, ts, tl));
const cap = (r: number, len: number, rad: number, cs = 2) =>
  cached(`c${r},${len},${rad},${cs}`, () => new THREE.CapsuleGeometry(r, len, cs, rad));
const cyl = (rt: number, rb: number, h: number, rad: number, open = false, ts = 0, tl = Math.PI * 2) =>
  cached(`y${rt},${rb},${h},${rad},${open},${ts.toFixed(2)},${tl.toFixed(2)}`, () => new THREE.CylinderGeometry(rt, rb, h, rad, 1, open, ts, tl));
const box = () => cached('box', () => new THREE.BoxGeometry(1, 1, 1));
const cone = (r: number, h: number, rad: number, open = false) =>
  cached(`k${r},${h},${rad},${open}`, () => new THREE.ConeGeometry(r, h, rad, 1, open));
const tor = (r: number, t: number, rad: number, tub: number, arc = Math.PI * 2) =>
  cached(`t${r},${t},${rad},${tub},${arc.toFixed(2)}`, () => new THREE.TorusGeometry(r, t, rad, tub, arc));
const lathe = (pts: [number, number][], seg: number) =>
  cached(`l${seg}|${pts.flat().join(',')}`, () => new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), seg));

// Merge transformed, vertex-coloured parts into one geometry (one draw call).
const flatCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
function mergeParts(parts: Part[]): THREE.BufferGeometry {
  let verts = 0;
  const flat = parts.map(p => {
    let g = flatCache.get(p.g);
    if (!g) { g = p.g.index ? p.g.toNonIndexed() : p.g; flatCache.set(p.g, g); }
    verts += g.attributes.position.count;
    return g;
  });
  const pos = new Float32Array(verts * 3), nor = new Float32Array(verts * 3), col = new Float32Array(verts * 3), uv = new Float32Array(verts * 2);
  const nm = new THREE.Matrix3(), tv = new THREE.Vector3(), tn = new THREE.Vector3(), tc = new THREE.Color();
  let o = 0, ou = 0;
  parts.forEach((p, i) => {
    const g = flat[i], pa = g.attributes.position, na = g.attributes.normal, ca = g.attributes.color, ua = g.attributes.uv;
    nm.getNormalMatrix(p.m); if (p.c) tc.set(p.c); // empty colour = keep baked vertex colours
    for (let j = 0; j < pa.count; j++) {
      tv.fromBufferAttribute(pa, j).applyMatrix4(p.m);
      tn.fromBufferAttribute(na, j).applyMatrix3(nm).normalize();
      pos.set([tv.x, tv.y, tv.z], o); nor.set([tn.x, tn.y, tn.z], o);
      if (p.c || !ca) col.set([tc.r, tc.g, tc.b], o);
      else col.set([ca.getX(j), ca.getY(j), ca.getZ(j)], o);
      if (ua) uv.set([ua.getX(j), ua.getY(j)], ou); ou += 2;
      o += 3;
    }
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}
function mesh(parts: Part[], mat: THREE.Material, cast = false): THREE.Mesh {
  const m = new THREE.Mesh(mergeParts(parts), mat);
  m.castShadow = cast; m.receiveShadow = cast;
  return m;
}

// Shared materials (vertex colours carry per-NPC / per-vehicle identity).
const clothTex = (() => { // original procedural weave: grain + seams, multiplied by vertex colour
  if (typeof document === 'undefined') return undefined;
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const c = cv.getContext('2d')!; c.fillStyle = '#e8e6e0'; c.fillRect(0, 0, 256, 256);
  let seed = 1234567; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let y = 0; y < 256; y += 3) { c.fillStyle = `rgba(90,84,76,${0.025 + rnd() * 0.035})`; c.fillRect(0, y, 256, 1); }
  for (let x = 0; x < 256; x += 3) { c.fillStyle = `rgba(255,255,252,${0.02 + rnd() * 0.03})`; c.fillRect(x, 0, 1, 256); }
  for (let i = 0; i < 1800; i++) { c.fillStyle = `rgba(${70 + rnd() * 60 | 0},${64 + rnd() * 52 | 0},56,${0.02 + rnd() * 0.04})`;
    c.fillRect(rnd() * 256, rnd() * 256, 2, 1); }
  for (let i = 0; i < 14; i++) { c.fillStyle = `rgba(96,88,76,${0.008 + rnd() * 0.014})`;
    c.beginPath(); c.ellipse(rnd() * 256, rnd() * 256, 14 + rnd() * 42, 8 + rnd() * 22, rnd() * 3, 0, 7); c.fill(); }
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; })();
const clothMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: clothTex ?? null, bumpMap: clothTex ?? null, bumpScale: 0.35, roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
const paintMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.22 });
const wheelMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.3 });
const glassMat = new THREE.MeshStandardMaterial({ color: '#243845', roughness: 0.14, metalness: 0.3 });
const headlightMat = new THREE.MeshStandardMaterial({ color: '#e8e2c8', roughness: 0.25, emissive: '#ffedb8', emissiveIntensity: 0.12 });

// Face texture per (skin tone, gender), shared by every near-LOD NPC.
// SphereGeometry puts +Z (character forward) at u=0.25, canvas top at crown.
const faceMatCache = new Map<string, THREE.MeshStandardMaterial>();
function faceMaterial(skin: string, female: boolean, variant = 0): THREE.MeshStandardMaterial {
  const key = skin + (female ? 'f' : 'm') + variant;
  let mat = faceMatCache.get(key); if (mat) return mat;
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256;
  const c = cv.getContext('2d')!;
  c.fillStyle = skin; c.fillRect(0, 0, 512, 256);
  const cx = 128; // face centre
  // Three face families per gender (eye spacing / brow / nose / mouth /
  // age / stubble): one painted face recoloured by skin tone was the
  // clone-crowd read at conversational distance. Cache is bounded by
  // 7 skins x 2 x 3 and only built for combos actually spawned.
  const eyeDx = [28, 25, 31][variant];
  const browLift = [0, 3, -2][variant];
  const noseW = [6, 7.5, 5][variant];
  const mouthW = [14, 16, 12][variant];
  const aged = variant === 2;
  const grad = c.createLinearGradient(0, 60, 0, 256);
  grad.addColorStop(0, 'rgba(255,255,255,0.10)'); grad.addColorStop(0.55, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(60,30,15,0.20)'); // jaw/neck shading
  c.fillStyle = grad; c.fillRect(0, 0, 512, 256);
  // Skin mottle + plane shading (temples, cheek hollows, jaw shadow):
  // a flat fill with painted features is the doll/clay read at 2-4 m.
  let fseed = (female ? 987654 : 123987) + variant * 7919;
  const frnd = () => { fseed = (fseed * 16807) % 2147483647; return fseed / 2147483647; };
  for (let i = 0; i < 900; i++) {
    const x = frnd() * 512, y = frnd() * 256, r = 2 + frnd() * 9;
    c.fillStyle = frnd() < 0.5 ? `rgba(255,225,200,${0.02 + frnd() * 0.05})` : `rgba(90,50,30,${0.02 + frnd() * 0.05})`;
    c.beginPath(); c.ellipse(x, y, r, r * 0.6, frnd() * 3, 0, 7); c.fill();
  }
  for (const sd of [-1, 1]) {
    const sh = (x: number, y: number, rx: number, ry: number, a: number) => {
      const g = c.createRadialGradient(x, y, 0, x, y, rx);
      g.addColorStop(0, `rgba(80,44,26,${a})`); g.addColorStop(1, 'rgba(80,44,26,0)');
      c.save(); c.translate(x, y); c.scale(1, ry / rx); c.translate(-x, -y);
      c.fillStyle = g; c.beginPath(); c.arc(x, y, rx, 0, 7); c.fill(); c.restore();
    };
    sh(cx + sd * 52, 102, 26, 34, 0.20);   // temple hollow
    sh(cx + sd * 40, 144, 24, 20, aged ? 0.22 : 0.16);  // cheek hollow
    sh(cx + sd * 34, 184, 30, 26, 0.12);  // jaw shadow
    sh(cx + sd * eyeDx, 110, 20, 12, 0.18);  // eye socket
  }
  // Male stubble / female lip tint variant; age lines on variant 2.
  if (!female && variant === 1) {
    c.fillStyle = 'rgba(46,32,24,0.20)';
    c.beginPath(); c.ellipse(cx, 182, 42, 30, 0, 0, Math.PI); c.fill();
    c.fillStyle = 'rgba(46,32,24,0.13)';
    c.beginPath(); c.ellipse(cx, 158, 20, 7, 0, 0, Math.PI * 2); c.fill();
  }
  if (aged) {
    c.strokeStyle = 'rgba(90,55,38,0.18)'; c.lineWidth = 1.6; c.lineCap = 'round';
    for (const y of [84, 92]) { c.beginPath(); c.moveTo(cx - 30, y); c.quadraticCurveTo(cx, y - 4, cx + 30, y); c.stroke(); }
    for (const sd of [-1, 1]) {
      c.beginPath(); c.moveTo(cx + sd * 12, 148); c.quadraticCurveTo(cx + sd * 20, 160, cx + sd * 17, 172); c.stroke();
      c.beginPath(); c.moveTo(cx + sd * (eyeDx - 10), 130); c.quadraticCurveTo(cx + sd * eyeDx, 134, cx + sd * (eyeDx + 10), 130); c.stroke();
    }
  }
  const dark = aged ? 'rgba(70,52,42,0.85)' : 'rgba(38,24,18,0.92)', soft = 'rgba(70,42,28,0.55)';
  for (const s of [-1, 1]) {
    const ex = cx + s * eyeDx;
    // brow: straight, slightly angled — adult, not arched-cartoon
    c.strokeStyle = dark; c.lineWidth = female ? 4.5 : aged ? 5 : 6; c.lineCap = 'round';
    c.beginPath(); c.moveTo(ex - s * 15, 104 - browLift);
    c.quadraticCurveTo(ex, 98 - browLift - (variant === 1 ? 2 : 0), ex + s * 15, 102 - browLift); c.stroke();
    // eye: small almond, iris partly under the upper lid (a full round
    // iris + white ring is the painted-doll stare), lid shadow on top
    c.fillStyle = 'rgba(214,202,188,0.92)';
    c.beginPath(); c.ellipse(ex, 119, 10, 4.0, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = variant === 1 ? '#241408' : '#33200f';
    c.beginPath(); c.arc(ex, 119.6, 4.4, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#120b06'; c.beginPath(); c.arc(ex, 119.6, 2.1, 0, Math.PI * 2); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.8)'; c.beginPath(); c.arc(ex + 1.4, 118.4, 1.1, 0, Math.PI * 2); c.fill();
    c.fillStyle = 'rgba(90,58,40,0.35)';
    c.beginPath(); c.ellipse(ex, 115.5, 11, 3.2, 0, Math.PI, Math.PI * 2); c.fill();
    c.strokeStyle = dark; c.lineWidth = 2.6;
    c.beginPath(); c.ellipse(ex, 119, 11.5, 5, 0, Math.PI * 1.08, Math.PI * 1.92); c.stroke();
    if (female) { c.lineWidth = 1.6; c.beginPath(); c.moveTo(ex + s * 11, 117); c.lineTo(ex + s * 15, 114); c.stroke(); }
    // cheek shading / faint blush
    c.fillStyle = female ? `rgba(190,110,90,${variant === 1 ? 0.22 : 0.16})` : 'rgba(120,70,45,0.10)';
    c.beginPath(); c.ellipse(cx + s * 36, 141, 15, 9, 0, 0, Math.PI * 2); c.fill();
  }
  // nose: soft bridge shadow + nostrils, no outline cartoon
  c.strokeStyle = soft; c.lineWidth = 3;
  c.beginPath(); c.moveTo(cx - 4, 126); c.quadraticCurveTo(cx - 6, 140, cx - 5, 146); c.stroke();
  c.strokeStyle = 'rgba(255,230,205,0.35)'; c.lineWidth = 4;
  c.beginPath(); c.moveTo(cx + 1, 124); c.quadraticCurveTo(cx + 1, 138, cx, 145); c.stroke();
  c.fillStyle = 'rgba(90,50,32,0.28)';
  c.beginPath(); c.ellipse(cx, 152, noseW + 4, 4, 0, 0, Math.PI * 2); c.fill(); // under-nose shadow
  c.fillStyle = soft;
  for (const s of [-1, 1]) { c.beginPath(); c.ellipse(cx + s * noseW, 149, 3.4, 2.2, 0, 0, Math.PI * 2); c.fill(); }
  // mouth: muted lips, closed, slight width
  c.fillStyle = female ? `rgba(158,84,78,${variant === 1 ? 0.95 : 0.9})` : 'rgba(140,88,76,0.85)';
  c.beginPath(); c.ellipse(cx, 165, mouthW + (female ? 1 : 0), female ? 4.6 : aged ? 3.2 : 3.8, 0, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(90,45,40,0.7)'; c.lineWidth = 1.8;
  c.beginPath(); c.moveTo(cx - mouthW, 165); c.quadraticCurveTo(cx, 167, cx + mouthW, 165); c.stroke();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.58, metalness: 0 });
  mat.envMapIntensity = 0.35;
  faceMatCache.set(key, mat);
  return mat;
}
// Adult head shape baked into the shared sphere (UVs untouched, so the
// painted face stays registered): jaw narrows to a chin, cheeks keep
// width, crown slightly flattened. A plain ellipsoid + painted face is
// the mannequin head in every crowd close-up.
function headGeometry(w: number, h: number, jawK = 0.30): THREE.BufferGeometry {
  return cached(`head${w},${h},${jawK}`, () => {
    const g = new THREE.SphereGeometry(1, w, h);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const jaw = Math.max(0, Math.min(1, (-y - 0.08) / 0.72)); // 0 cheek -> 1 chin
      x *= 1 - jawK * jaw * jaw;
      z *= 1 - 0.16 * jaw * jaw;
      if (z > 0) z += 0.05 * Math.exp(-((y + 0.86) ** 2) / 0.02) * Math.exp(-(x * x) / 0.08); // chin
      if (z > 0) z -= 0.035 * Math.exp(-((y - 0.30) ** 2) / 0.03); // brow plane settle
      if (y > 0.55) y = 0.55 + (y - 0.55) * 0.94; // crown not a dome
      pos.setXYZ(i, x, y, z);
    }
    g.computeVertexNormals();
    return g;
  });
}
function nameTag(name: string): THREE.Sprite {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 56;
  const c = cv.getContext('2d')!;
  c.fillStyle = 'rgba(10,18,28,.62)';
  c.beginPath(); c.roundRect(28, 8, 200, 38, 18); c.fill();
  c.fillStyle = '#fff'; c.font = '700 24px system-ui'; c.textAlign = 'center'; c.fillText(name, 128, 35);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(1.32, 0.29, 1); sp.position.y = 2.02;
  return sp;
}

// ---------------------------------------------------------------- NPC model
type HairStyle = 'short' | 'sidepart' | 'bun' | 'ponytail' | 'long' | 'buzz' | 'bob' | 'fringe';
type Look = { female?: boolean; hair: HairStyle; hairColor: string; pants: string; hat?: 'conical' | 'cap' | 'bucket'; hatColor?: string;
  dress?: boolean; shorts?: boolean; apron?: boolean; vest?: boolean; backpack?: string; longSleeve?: boolean;
  tote?: string; scarf?: string; glasses?: boolean; stripe?: string;
  // Silhouette variants so a crowd is not one body in recolours: sleeve
  // length (0 short, 1 long, 2 three-quarter), trouser length, skirt
  // length, untucked shirt hem, shoulder breadth.
  sleeve?: 0 | 1 | 2; capri?: boolean; longSkirt?: boolean; untucked?: boolean; broad?: number; elder?: boolean;
  height: number; build: number; shoes?: string };
const LOOKS: Record<string, Look> = {
  'co-ba':    { female: true, hair: 'bun', hairColor: '#3a2a22', pants: '#5b4a3f', apron: true, sleeve: 2, height: 0.96, build: 1.08, broad: 0.98 },
  'anh-hung': { hair: 'fringe', hairColor: '#1f1a17', pants: '#33404d', hat: 'cap', hatColor: '#7a3b2e', sleeve: 2, height: 1.03, build: 1.07, broad: 1.08 },
  'chi-lan':  { female: true, hair: 'bob', hairColor: '#241a14', pants: '#3c4653', capri: true, untucked: true, height: 0.97, build: 0.96 },
  'chu-tam':  { hair: 'short', hairColor: '#4a423c', pants: '#4d5548', hat: 'conical', height: 0.99, build: 1.0 },
  'mai':      { female: true, hair: 'long', hairColor: '#2c1e16', pants: '#a44a7a', dress: true, longSkirt: true, tote: '#c9b896', height: 0.99, build: 0.93 },
  'khoa':     { hair: 'sidepart', hairColor: '#191512', pants: '#2f3a45', hat: 'cap', hatColor: '#2e4a63', backpack: '#b3543f', height: 1.0, build: 0.98 },
  'ba-sau':   { female: true, hair: 'bun', hairColor: '#8a8378', pants: '#54483a', hat: 'conical', sleeve: 1, longSleeve: true, height: 0.93, build: 0.97, elder: true },
  'ong-tu':    { hair: 'buzz', hairColor: '#8a8378', pants: '#3d4448', vest: true, sleeve: 1, longSleeve: true, height: 0.97, build: 1.02, broad: 1.05, elder: true },
  'duc':      { hair: 'short', hairColor: '#241a12', pants: '#4a5138', backpack: '#55663c', hat: 'bucket', hatColor: '#5d5546', capri: true, height: 1.02, build: 1.0, broad: 1.04 },
  'linh':     { female: true, hair: 'long', hairColor: '#4a2c1c', pants: '#3a4a63', backpack: '#7a4a6b', untucked: true, glasses: true, height: 0.98, build: 0.92 },
  'ong-phat': { hair: 'buzz', hairColor: '#9a938a', pants: '#4a4038', longSleeve: true, sleeve: 1, scarf: '#7a5a6e', height: 0.95, build: 0.92, elder: true },
  'vy':       { female: true, hair: 'ponytail', hairColor: '#1e150f', pants: '#26303a', shorts: true, shoes: '#d5d5d0', height: 1.0, build: 0.96 },
};
const SKINS = ['#c98d64', '#b87a52', '#d9a077', '#a9714b', '#e0aa80', '#96603e', '#e8b98f'];
const HIP_Y = 0.92;
// Deterministic seed helpers (important NPCs must behave identically for a
// given world seed on both co-op machines; no Math.random in this module).
export function hashSeed(...parts: (string | number)[]): number {
  let h = 2166136261 >>> 0;
  const s = parts.join(':');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rngFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------------------------------------------------------- crowd gait
// Round 9 FK audit (leg geometry simulated over the cycle): the old pure
// sine hip swing made the stance foot speed vary 0->2x ground speed
// (mean slide deviation 0.62 m/s at 1.4 m/s — the visible skate/stiff
// read), cadence was 135 spm at 1.4 m/s (hurried shuffle: stride too
// short), swing clearance was 19 cm (march), toe droop dragged through
// the ground mid-swing, and the ankle pitch snapped 0.42->-0.02 at
// toe-off. crowdSwing reshapes the swing toward constant angular
// velocity during stance (asin shaping, smooth reversal), stride
// lengthens with speed so cadence stays human, and knee/ankle/bob are
// FK-tuned so the sole stays within ~1 cm through stance at walk speeds.
export function crowdSwing(phase: number): number {
  return Math.asin(0.97 * Math.sin(phase)) * 0.7546; // 1/asin(0.97)
}
export type CrowdGait = { stride: number; rate: number; run: number };
export function crowdGaitParams(speed: number, build = 1, elder = false,
  rainK = 0, out: CrowdGait = { stride: 0, rate: 0, run: 0 }): CrowdGait {
  const sp = Math.max(0, speed);
  out.run = THREE.MathUtils.clamp((sp - 2.05) / 1.05, 0, 1);
  // Elder stride is shorter; cadence then rises to foot-lock (the old
  // extra 0.9 cadence factor skated elders ~10%). Build scales the
  // horizontal leg travel (group z-scale), so it divides the rate:
  // ignoring it skated broad NPCs and glided slim ones by up to 18%.
  out.stride = Math.min(0.74, 0.18 + sp * 0.17) * (elder ? 0.82 : 1)
    * (1 - 0.07 * rainK);
  // Foot-lock: step length 2*0.84*sin(stride)*build per half cycle.
  out.rate = sp < 0.05 ? 0
    : Math.min(13.5, Math.max(3.0,
      sp / (0.535 * Math.sin(out.stride) * Math.max(0.7, build))));
  return out;
}
/** Per-leg pose: out = [swing(-1..1), kneeFlex, anklePitch]. Phase 0 =
 *  leg passing forward; heel strike at phase pi/2 (cyc 0). */
export function crowdLegPose(phase: number, stride: number,
  out: [number, number, number]): [number, number, number] {
  const cyc = (((phase - Math.PI / 2) % (Math.PI * 2)) + Math.PI * 2)
    % (Math.PI * 2) / (Math.PI * 2);
  out[0] = crowdSwing(phase);
  const toePitch = 0.20 + stride * 0.5; // full pitch at slow stride digs the toe 2 cm
  out[1] = Math.max(0, -Math.sin(phase - 0.95)) * (0.18 + stride * 0.30)
    + (cyc < 0.5 ? 0.08 * Math.exp(-((cyc - 0.18) ** 2) / 0.012) : 0)
    + Math.max(0, Math.sin(phase + 2.0)) * 0.07;
  if (cyc < 0.1) out[2] = -0.12 * Math.cos(Math.PI / 2 * cyc / 0.1); // heel strike, toe up
  else if (cyc < 0.36) out[2] = 0; // flat stance
  else if (cyc < 0.5) { const u = (cyc - 0.36) / 0.14; out[2] = toePitch * u * u * (3 - 2 * u); } // toe-off roll
  else { const u = (cyc - 0.5) / 0.5;
    out[2] = toePitch * Math.exp(-(cyc - 0.5) / 0.055)
      - 0.15 * Math.sin(Math.PI * u) - 0.12 * u * u * u; } // decay + dorsiflex into contact: no snap/drag
  return out;
}
/** Pelvis bob (<=0): drop grows with stride so the angled stance leg
 *  reaches the ground without sinking at mid-stance. */
export function crowdBob(phase: number, stride: number): number {
  return (Math.pow(Math.abs(Math.cos(phase)), 1.4) - 1) * (0.005 + stride * 0.06);
}
const _gait: CrowdGait = { stride: 0, rate: 0, run: 0 };
const _legPose: [number, number, number] = [0, 0, 0];

class LightNPC {
  group = new THREE.Group();
  private hips = new THREE.Group();
  private headPivot = new THREE.Group();
  private shoulder: THREE.Group[] = []; private elbow: THREE.Group[] = [];
  private legHip: THREE.Group[] = []; private knee: THREE.Group[] = [];
  private ankle: THREE.Group[] = [];
  private lodMeshes: THREE.Object3D[][] = [[], [], [], []];
  private torsoMeshes: THREE.Mesh[] = [];
  private eyelids: THREE.Mesh[] = [];
  private tag: THREE.Sprite;
  lod = -1;
  look!: Look; skinTone = '#c98d64'; shirtTone = '#888888';
  pantsTone = '#3c4653'; hairTone = '#241a14'; // actual drifted tones (hero-pool swap must not recolour)
  private detail: 'full' | 'ambient';
  private t: number; private phase: number;
  private walkAmt = 0; private sitAmt = 0; private exAmt = 0; private sleepAmt = 0; private workAmt = 0;
  private waveAmt = 0; private smoothSpeed = 1.3;
  private sitSpread = 0.1; private sitLean = 0; private sitArmAsym = 0;
  private sitKneeAsym = 0; private tapSide = 0; private tapAmp = 0;
  private idleStance = 0; private idleArm = [0, 0]; private idleBend = [0, 0]; private idleShift = 0;
  private gestureSeed = 0;
  private faceVariant = 0; private headW = 0.093; private headH = 0.110;
  private jawK = 0.30; private slouch = 0; private hairSweep = 1;
  private hairVol = 1; private poseSeed = 0; private armAsym = 0;
  private bellyK = 1; private chestK = 1; private stanceK = 1;
  seatY = 0.5; // world seat-top height when sitting (set by NPCSystem)
  private heroHidden = false;

  constructor(def: NPCDef, idx: number, opts: { detail?: 'full' | 'ambient'; seed?: number } = {}) {
    this.detail = opts.detail ?? 'full';
    const seedRng = rngFrom(hashSeed(opts.seed ?? 20261217, def.id, idx));
    this.t = seedRng() * 20; this.phase = seedRng() * 6;
    this.idleStance = 0.01 + seedRng() * 0.10;
    this.idleArm = [(seedRng() - 0.5) * 0.52, (seedRng() - 0.5) * 0.52];
    this.idleBend = [0.06 + seedRng() * 0.72, 0.06 + seedRng() * 0.72];
    this.idleShift = (seedRng() - 0.5) * 0.12;
    seedRng(); // (was fixed poseKind; idle pose now rotates in update)
    this.gestureSeed = seedRng() * 40;
    this.faceVariant = (seedRng() * 3) | 0;
    this.headW = 0.086 + seedRng() * 0.015;
    this.headH = 0.102 + seedRng() * 0.016;
    this.jawK = [0.24, 0.30, 0.37][this.faceVariant];
    this.slouch = seedRng() * 0.075;
    this.hairSweep = seedRng() < 0.5 ? -1 : 1;
    this.hairVol = 0.92 + seedRng() * 0.20;
    this.poseSeed = seedRng() * 100;
    // Seated variation derived from poseSeed (no extra rng draws, so the
    // seeded look sequence is unchanged): a cafe row in one identical
    // sit pose was a clone read.
    const sv = (k: number) => { const x = Math.sin(this.poseSeed * k) * 43758.5453; return x - Math.floor(x); };
    this.sitSpread = 0.04 + sv(12.9898) * 0.13;
    this.sitLean = -0.02 + sv(78.233) * 0.10;
    this.sitArmAsym = (sv(39.425) - 0.5) * 0.34;
    this.sitKneeAsym = (sv(17.317) - 0.5) * 0.16;
    this.tapSide = sv(55.91) < 0.5 ? 0 : 1;
    this.tapAmp = sv(91.17) < 0.45 ? 0.13 : 0;
    this.armAsym = 0.84 + seedRng() * 0.32;
    // Torso/stance silhouette: slim waist vs paunch, chest breadth,
    // stance width — same lathe, different body per agent.
    this.bellyK = 0.90 + seedRng() * 0.26;
    this.chestK = 0.93 + seedRng() * 0.18;
    this.stanceK = 0.88 + seedRng() * 0.30;
    // Ambient townsfolk get a seeded look (no hand-authored LOOKS entry) and
    // skip the near face LOD + name tag: mid silhouette (with face texture)
    // is their closest LOD, which keeps 84 extra pedestrians cheap.
    const ambientLook = (): Look => {
      const r = seedRng, pick = <T,>(arr: T[]) => arr[(r() * arr.length) | 0];
      const female = r() < 0.48;
      const hairs: HairStyle[] = female ? ['bun', 'ponytail', 'long', 'bob', 'bob'] : ['short', 'sidepart', 'buzz', 'fringe', 'fringe'];
      const job = def.job;
      const port = /cảng|kiểm hàng|bốc xếp|container/.test(job);
      const vendor = /bán|tiểu thương|chủ sạp|chủ quán|thợ may/.test(job);
      const beach = /biển|ngư dân|câu cá|tắm biển/.test(job);
      const farmer = /nông dân|làm vườn|chăn nuôi/.test(job);
      const retiree = /hưu trí|bà |ông /.test(job);
      return {
        female, hair: pick(hairs),
        hairColor: retiree && r() < 0.6 ? pick(['#8a8378', '#9a938a', '#6e6258'])
          : r() < 0.12 ? pick(['#6e4a3a', '#7a5a6e', '#5d4a38', '#8a4a3a', '#5d6e8a'])
          : pick(['#241a14', '#332016', '#4a423c', '#191512', '#2c1e16']),
        pants: pick(['#3c4653', '#4a4038', '#33404d', '#54483a', '#2f3a45', '#5d5546', '#3a4a44',
          '#4a6a8a', '#6a86a8', '#a89878', '#ddd6c4', '#2c2c30', '#6b7a4a']),
        hat: farmer || (beach && r() < 0.5) ? 'conical' : r() < 0.16 ? 'cap' : r() < 0.1 ? 'bucket' : undefined,
        hatColor: pick(['#7a3b2e', '#2e4a63', '#3f5a4a', '#5d5546', '#8a6a52', '#44546b']),
        backpack: r() < 0.3 ? pick(['#9a5a48', '#55663c', '#6e5468', '#4a6274']) : undefined,
        apron: vendor && r() < 0.55, vest: port,
        dress: female && !vendor && !port && r() < 0.24,
        shorts: beach ? r() < 0.6 : r() < 0.1,
        tote: r() < 0.2 ? pick(['#c9b896', '#8a6a52', '#5d6e62', '#9a5a48']) : undefined,
        scarf: r() < 0.12 ? pick(['#a85a4c', '#5d7d84', '#c9b18a', '#7a5a6e']) : undefined,
        glasses: r() < 0.16,
        stripe: r() < 0.3 ? pick(['#e6dcc8', '#3a4046', '#a85a4c', '#5d7d84']) : undefined,
        longSleeve: r() < 0.3, sleeve: (r() < 0.42 ? 0 : r() < 0.55 ? 2 : 1) as 0 | 1 | 2,
        capri: r() < 0.18, longSkirt: r() < 0.4, untucked: r() < 0.34,
        broad: 0.88 + r() * 0.26, elder: retiree,
        height: retiree ? 0.86 + r() * 0.10 : 0.88 + r() * 0.20, build: 0.84 + r() * 0.34,
        shoes: r() < 0.55 ? pick(['#d5d5d0', '#e8e4da', '#8a8578', '#5d4a38', '#7a3b2e', '#3a4a63', '#a83a32', '#3f7d8c']) : undefined,
      };
    };
    const look = LOOKS[def.id] ?? ambientLook();
    this.look = look;
    if (look.elder) { this.faceVariant = 2; this.jawK = 0.37; this.slouch += 0.075; }
    // Colour drift per agent: the same def.color at the same 0.2 grey mix
    // made every crowd shirt one flat swatch. Desat + value wander, pants
    // value wander, skin blended between two neighbouring tones.
    const skinBase = SKINS[(seedRng() * SKINS.length) | 0];
    const skin = shade(skinBase, 0.92 + seedRng() * 0.16); // value drift; face texture stays on the 7 cached tones
    // Only ~55% desaturate toward grey-brown: applying it to everyone
    // flattened the whole crowd to one muted earthy register.
    const shirt = shade(seedRng() < 0.55
      ? mix(def.color, seedRng() < 0.5 ? '#6b6259' : '#7a7268', 0.04 + seedRng() * 0.20)
      : def.color, 0.80 + seedRng() * 0.34);
    const shirtDark = shade(shirt, 0.72);
    this.skinTone = skin; this.shirtTone = shirt;
    const pants = shade(look.pants, 0.84 + seedRng() * 0.28);
    const hairC = shade(look.hairColor, 0.85 + seedRng() * 0.4);
    this.pantsTone = pants; this.hairTone = hairC;
    // Dress skirt sometimes a contrasting colour (hash-derived, no rng
    // shift): dress = shirt colour head-to-hem read as a uniform.
    const skirtHash = hashSeed(def.id, 'skirt');
    const skirtC = skirtHash % 3 === 0
      ? ['#a85a4c', '#44546b', '#e6dcc8', '#4d6b62', '#7a5a6e', '#c9b18a'][skirtHash % 6]
      : shade(shirt, 0.94);
    const shoeC = look.shoes ?? (idx % 2 ? '#4a3626' : '#33302c');
    const f = !!look.female;
    this.group.scale.set(look.build, look.height, look.build);
    this.group.rotation.order = 'YXZ'; // yaw, then slope pitch (NPCSystem)
    this.hips.position.y = HIP_Y;
    this.group.add(this.hips);
    this.headPivot.position.set(0, 0.585, 0); this.hips.add(this.headPivot);
    for (const s of [-1, 1]) {
      const sh = new THREE.Group(); sh.position.set(s * 0.188 * (look.broad ?? 1), 0.498 + (s > 0 ? 1 : -1) * (this.armAsym - 1) * 0.02, 0); this.hips.add(sh);
      const el = new THREE.Group(); el.position.y = -0.30; sh.add(el);
      const lh = new THREE.Group(); lh.position.set(s * 0.095 * this.stanceK, -0.02, 0); this.hips.add(lh);
      const kn = new THREE.Group(); kn.position.y = -0.42; lh.add(kn);
      const an = new THREE.Group(); an.position.y = -0.42; kn.add(an);
      this.shoulder.push(sh); this.elbow.push(el); this.legHip.push(lh); this.knee.push(kn);
      this.ankle.push(an);
    }
    this.tag = this.detail === 'ambient' ? new THREE.Sprite() : nameTag(def.name);
    this.tag.visible = false; this.group.add(this.tag);

    const broad = look.broad ?? 1;
    const torsoParts = (level: number): Part[] => {
      const seg = [15, 11, 8][level], rad = [8, 6, 6][level];
      // Hem below the pelvis top (untucked lower still): the old hem ended
      // at the belt and left a dark pelvis sphere reading as underwear.
      const hemY = look.dress ? 0.02 : look.untucked || look.shorts ? -0.105 : -0.018;
      const hemR = look.untucked || look.shorts ? 0.170 : 0.154;
      const bk = this.bellyK, ck = this.chestK;
      const prof: [number, number][] = f
        ? [[hemR * bk, hemY], [0.156 * bk, 0.06], [0.122 * (0.6 + bk * 0.4), 0.20], [0.136 * ck, 0.30], [0.154 * ck, 0.40], [0.152 * ck, 0.47], [0.118, 0.54], [0.064, 0.585]]
        : [[(hemR - 0.004) * bk, hemY], [0.150 * bk, 0.06], [0.136 * (0.6 + bk * 0.4), 0.20], [0.152 * ck, 0.31], [0.172 * ck, 0.42], [0.166 * ck, 0.48], [0.130, 0.54], [0.066, 0.585]];
      const parts: Part[] = [
        P(lathe(prof, seg), shirt, M(0, 0, 0, 0, 0, 0, (f ? 1.02 : 1.08) * broad, 1, 0.72)),
        P(sph(rad + 2, rad - 1), look.dress ? shirt : pants, M(0, look.shorts ? -0.05 : -0.02, 0, 0, 0, 0, f ? 0.166 : 0.162, look.shorts ? 0.11 : 0.085, 0.105)),
        P(cyl(0.050, 0.060, 0.11, rad), skin, M(0, 0.60, 0, 0, 0, 0, 1, 1, 0.92)), // neck + traps below
      ];
      // Sloped shoulder caps, elongated down the arm — the old 0.074 balls
      // read as balloon sleeves / doll deltoids in every lineup shot.
      // Deltoid cap must bridge torso->arm pivot (0.208*broad) and cover
      // the top of the upper arm: the old small cap left a bare skin ball
      // (cold-shoulder) in every lineup shot.
      for (const sd of [-1, 1]) parts.push(P(sph(rad, rad - 2), shirt,
        M(sd * 0.168 * broad, 0.470, 0, 0, 0, sd * -0.38, 0.062, 0.074, 0.056))); // deltoid mass over the arm pivot, not a pointed wing
      if (look.dress) {
        const hem = look.longSkirt ? -0.52 : -0.32;
        const skirt: [number, number][] = [[look.longSkirt ? 0.205 : 0.222, hem],
          [0.196, hem + 0.18], [0.172, -0.02], [0.148, 0.10]];
        parts.push(P(lathe(skirt, seg), skirtC, M(0, 0, 0, 0, 0, 0, 1, 1, 0.82)));
        parts.push(P(cyl(0.146, 0.150, 0.035, seg, true), shirtDark, M(0, 0.10, 0, 0, 0, 0, 1, 1, 0.78))); // waist seam
        if (level < 2) parts.push(P(cyl(look.longSkirt ? 0.207 : 0.224, look.longSkirt ? 0.209 : 0.226, 0.028, seg, true),
          shade(skirtC, 0.82), M(0, hem + 0.02, 0, 0, 0, 0, 1, 1, 0.82))); // hem band
      } else if (level < 2 && !look.untucked && !look.shorts) {
        parts.push(P(cyl(0.160, 0.163, 0.042, seg, true), '#3a2e24', M(0, -0.005, 0, 0, 0, 0, broad, 1, 0.76))); // belt
      }
      if (look.backpack) {
        parts.push(P(sph(rad + 2, rad), look.backpack, M(0, 0.28, -0.160, 0.05, 0, 0, 0.140, 0.195, 0.082))); // rounded pack body
        parts.push(P(sph(rad + 1, rad - 2), shade(look.backpack, 0.82), M(0, 0.45, -0.170, 0.12, 0, 0, 0.130, 0.052, 0.078))); // top flap
        if (level < 2) {
          parts.push(P(sph(8, 6), shade(look.backpack, 0.88), M(0, 0.19, -0.230, 0, 0, 0, 0.092, 0.098, 0.026))); // front pocket
          // Straps hug the chest and roll over the shoulder (the old flat
          // slabs floated 3cm in front of the shirt like ribbons).
          for (const sd of [-1, 1]) {
            parts.push(P(cap(0.020, 0.21, 6), shade(look.backpack, 0.82), M(sd * 0.102 * broad, 0.33, 0.104, 0.07, -sd * 0.08, sd * 0.04, 1, 1, 0.5)));
            parts.push(P(cap(0.019, 0.09, 6), shade(look.backpack, 0.82), M(sd * 0.120 * broad, 0.505, 0.006, 1.30, 0, sd * 0.06, 1, 1, 0.55)));
          } // padded straps: rounded, narrower, ends tucked — never flat plates
        }
      }
      if (look.tote && level < 2) { // shoulder tote at the hip, strap to shoulder
        parts.push(P(sph(rad + 1, rad - 1), look.tote, M(0.222, -0.06, 0.01, 0, 0, -0.05, 0.048, 0.125, 0.135))); // soft bag body, not a box
        parts.push(P(cap(0.013, 0.46, 5), shade(look.tote, 0.82), M(0.158, 0.29, 0.068, 0.04, 0, 0.40, 1, 1, 0.5)));
      }
      if (look.scarf && level < 2)
        parts.push(P(cyl(0.080, 0.090, 0.075, 10, true), look.scarf, M(0, 0.545, 0, 0.06, 0, 0, 1, 1, 0.86)));
      if (look.stripe && level < 2 && !look.apron && !look.vest)
        parts.push(P(cyl(0.166, 0.170, 0.05, seg, true), look.stripe, M(0, 0.37, 0, 0, 0, 0, (f ? 1.0 : 1.06) * broad, 1, 0.74)));
      if (look.apron && level < 2) {
        // Curved front shell (cylinder arc, theta 0 = +z front) hugging the
        // torso ellipse — flat boxes read as a board strapped to the chest.
        parts.push(P(cyl(0.152, 0.176, 0.48, 10, true, -0.82, 1.64), '#e2d6be', M(0, 0.10, 0, 0, 0, 0, broad, 1, 0.76)));
        parts.push(P(cyl(0.148, 0.156, 0.22, 10, true, -0.60, 1.20), '#ece1ca', M(0, 0.42, 0, 0, 0, 0, broad, 1, 0.76)));
        parts.push(P(cyl(0.158, 0.160, 0.035, seg, true), '#d0bf9e', M(0, 0.16, 0, 0, 0, 0, broad, 1, 0.76))); // waist tie
        if (level === 0) parts.push(P(cyl(0.178, 0.182, 0.10, 8, true, -0.48, 0.96), '#d0bf9e', M(0, -0.02, 0, 0, 0, 0, broad, 1, 0.76))); // pocket arc
      }
      if (look.vest) {
        const vestC = '#b85f28';
        if (level === 2) { parts.push(P(lathe(prof.map(pt => [pt[0] * 1.04, pt[1]] as [number, number]), seg), vestC, M(0, 0.01, 0, 0, 0, 0, broad, 1, 0.76))); }
        else {
          // Curved shells front+back with side gaps (armholes); flat panels
          // read as cardboard sandwich boards.
          parts.push(P(cyl(0.164, 0.172, 0.44, 10, true, -0.98, 1.96), vestC, M(0, 0.30, 0, 0, 0, 0, broad, 1, 0.76)));
          parts.push(P(cyl(0.164, 0.172, 0.44, 10, true, Math.PI - 0.98, 1.96), vestC, M(0, 0.30, 0, 0, 0, 0, broad, 1, 0.76)));
          if (level === 0) for (const y of [0.20, 0.38]) {
            parts.push(P(cyl(0.170, 0.172, 0.028, 10, true, -0.98, 1.96), '#c8ccd0', M(0, y, 0, 0, 0, 0, broad, 1, 0.76)));
            parts.push(P(cyl(0.170, 0.172, 0.028, 10, true, Math.PI - 0.98, 1.96), '#c8ccd0', M(0, y, 0, 0, 0, 0, broad, 1, 0.76)));
          }
        }
      }
      if (level === 0 && !look.apron && !look.vest) {
        parts.push(P(cyl(0.072, 0.088, 0.045, 14, true), shirtDark, M(0, 0.565, 0, 0, 0, 0, 1, 1, 0.85))); // collar
        if (!look.dress) {
          parts.push(P(box(), shade(shirt, 0.86), M(0, 0.40, 0.120, -0.05, 0, 0, 0.013, 0.27, 0.006))); // placket, tone-on-tone
          for (const y of [0.31, 0.40, 0.49]) parts.push(P(sph(6, 5), '#2c2622', M(0, y, 0.128 - Math.abs(y - 0.40) * 0.05, 0, 0, 0, 0.0075, 0.0075, 0.004)));
          if (idx % 2 === 0) parts.push(P(box(), shade(shirt, 0.88), M(-0.088 * broad, 0.415, 0.110, -0.06, 0.30, 0, 0.060, 0.068, 0.008))); // chest pocket
          if (!look.untucked) parts.push(P(box(), '#8a8f94', M(0, -0.005, 0.122, 0, 0, 0, 0.046, 0.032, 0.010))); // buckle
        }
      }
      return parts;
    };
    const hairParts = (level: number, dy: number): Part[] => {
      const w = [16, 12, 9][level];
      const theta = { short: 1.80, sidepart: 1.86, bun: 2.0, ponytail: 1.96, long: 2.46, buzz: 1.54, bob: 2.14, fringe: 1.84 }[look.hair];
      // Hairline sits lower/forward than before: the old cap left a tall
      // bare forehead that read as a helmet on a mannequin head.
      const hairM = M(0, dy + 0.139, -0.004, -0.16, 0, this.hairSweep * 0.03, 0.098 * this.hairVol, (look.hair === 'long' ? 0.130 : 0.117) * this.hairVol, 0.106);
      const parts: Part[] = [ // crown cap + back/side fall, leaving the face open
        P(sph(w, 4, 0, Math.PI * 2, 0, 1.24), hairC, hairM),
        P(sph(w, 5, Math.PI / 2 + 0.80, Math.PI * 2 - 1.60, 1.02, theta - 1.02), hairC, hairM),
      ];
      if (look.hair === 'bun') parts.push(P(sph(9, 7), hairC, M(0, dy + 0.242, -0.070, 0, 0, 0, 0.050, 0.045, 0.050)));
      if (look.hair === 'ponytail') parts.push(P(cap(0.035, 0.24, 7), hairC, M(0, dy + 0.01, -0.116, 0.16, 0, 0)));
      if (look.hair === 'long') {
        parts.push(P(cap(0.074, 0.26, 8), hairC, M(0, dy - 0.05, -0.090, 0.06, 0, 0, 1, 1, 0.55)));
        if (level < 2) for (const sd of [-1, 1]) // side strands frame the face
          parts.push(P(cap(0.019, 0.20, 6), hairC, M(sd * 0.088, dy + 0.01, 0.002, 0.05, 0, sd * 0.06, 1, 1, 0.7)));
      }
      if (look.hair === 'bob' && level < 2) for (const sd of [-1, 1])
        parts.push(P(cap(0.027, 0.13, 6), hairC, M(sd * 0.089, dy + 0.045, -0.002, 0.03, 0, sd * 0.05, 1, 1, 0.75)));
      if (level < 2) {
        // Swept top clumps in two shades + sideburns: one smooth cap in
        // one flat colour is the helmet. Deterministic per look (no rng
        // here: hairParts runs per LOD and must match across levels).
        const hc2 = shade(hairC, 1.35), hc3 = shade(hairC, 0.72);
        const sweep = (look.hair === 'sidepart' || look.hair === 'fringe' ? 0.030 : 0.012) * this.hairSweep;
        parts.push(P(sph(8, 5), hc2, M(sweep, dy + 0.202, 0.030, -0.38, 0, -0.22, 0.068, 0.022, 0.056)));
        parts.push(P(sph(8, 5), hc3, M(-sweep * 0.7, dy + 0.208, -0.034, 0.22, 0, 0.16, 0.072, 0.021, 0.060)));
        if (look.hair !== 'long' && look.hair !== 'bob')
          for (const sd of [-1, 1]) parts.push(P(cap(0.013, 0.045, 6), hairC,
            M(sd * 0.088, dy + 0.118, 0.038, 0.06, 0, sd * 0.05, 1, 1, 0.7))); // sideburns
      }
      if (look.hair === 'sidepart' && level === 0) parts.push(P(sph(10, 7), hairC, M(0.022, dy + 0.216, 0.050, -0.25, 0, -0.14, 0.080, 0.040, 0.050)));
      if (look.hair === 'fringe' && level < 2) // swept fringe across the forehead
        parts.push(P(sph(11, 6, Math.PI / 2 - 0.85, 1.7, 0.72, 0.62), hairC,
          M(0.008, dy + 0.142, -0.002, -0.10, 0, -0.08, 0.099, 0.118, 0.107)));
      if (look.hat === 'conical') {
        parts.push(P(cone(0.205, 0.12, level === 0 ? 18 : 12), '#c9a86a', M(0, dy + 0.246, 0)));
        if (level === 0) parts.push(P(tor(0.202, 0.007, 5, 18), '#a98a52', M(0, dy + 0.188, 0, Math.PI / 2, 0, 0)));
      }
      if (look.hat === 'cap') {
        parts.push(P(sph(w, 6, 0, Math.PI * 2, 0, 1.30), look.hatColor ?? '#444', M(0, dy + 0.147, -0.004, -0.07, 0, 0, 0.100, 0.100, 0.108)));
        parts.push(P(sph(10, 5), shade(look.hatColor ?? '#444', 0.85), M(0, dy + 0.190, 0.082, 0.22, 0, 0, 0.082, 0.013, 0.068))); // curved brim
      }
      if (look.hat === 'bucket') {
        parts.push(P(cyl(0.094, 0.104, 0.095, level === 0 ? 14 : 10), look.hatColor ?? '#5d5546', M(0, dy + 0.205, -0.002, 0.04, 0, 0.03)));
        parts.push(P(cyl(0.140, 0.152, 0.018, level === 0 ? 14 : 10), shade(look.hatColor ?? '#5d5546', 0.9), M(0, dy + 0.160, -0.002, 0.04, 0, 0.03)));
      }
      if (level < 2) for (const sd of [-1, 1]) parts.push(P(sph(6, 5), skin, M(sd * 0.090, dy + 0.126, 0, 0, 0, 0, 0.014, 0.024, 0.019))); // ears
      if (look.glasses && level < 2) {
        for (const sd of [-1, 1]) parts.push(P(tor(0.024, 0.0038, 4, 10), '#2c2622', M(sd * 0.034, dy + 0.156, 0.094)));
        parts.push(P(box(), '#2c2622', M(0, dy + 0.159, 0.096, 0, 0, 0, 0.028, 0.005, 0.005)));
      }
      return parts;
    };
    // Tapered limb profiles (lathe): uniform capsules read as wooden
    // mannequin sticks with a pinch at every joint.
    const armUpperProf: [number, number][] = [[0.036, -0.30], [0.045, -0.20], [0.053, -0.08], [0.055, -0.01], [0.050, 0.035], [0.034, 0.062], [0.001, 0.075]];
    const armForeProf: [number, number][] = [[0.025, -0.26], [0.034, -0.16], [0.042, -0.05], [0.040, 0.01], [0.001, 0.03]];
    // Sleeve strictly outside the skin profile at every height (the old
    // sleeve was thinner than the arm at the top -> skin ball poked out).
    const sleeveProf: [number, number][] = [[0.050, -0.175], [0.057, -0.09], [0.058, -0.02], [0.053, 0.03], [0.038, 0.062], [0.001, 0.082]]; // domed sleeve head, no flat tube top
    const armParts = (level: number, whole: boolean): { upper: Part[]; fore: Part[] } => {
      const rad = [9, 7, 6][level];
      const sleeve = look.sleeve ?? (look.longSleeve ? 1 : 0);
      const hand = (dy: number): Part[] => [
        // palm + merged finger block (tapered, slightly curled forward)
        // instead of one mitten oval
        P(sph(8, 6), skin, M(0, dy + 0.028, 0.002, 0.10, 0, 0, 0.033, 0.045, 0.018)),
        P(sph(7, 5), skin, M(0, dy - 0.026, 0.010, 0.28, 0, 0, 0.029, 0.041, 0.014)),
        ...(level < 2 ? [P(sph(6, 5), skin, M(0.030, dy + 0.030, 0.016, 0.2, 0, -0.55, 0.013, 0.034, 0.014))] : []), // thumb
      ];
      if (whole) {
        // Far LOD arm is one merged mesh, but bake a natural elbow bend
        // into it: a straight shoulder->hand stick swinging from the
        // shoulder was the stiff-scissor read in every walk frame.
        const elbowM = M(0, -0.30, 0, -0.5, 0, 0);
        return { upper: [
          P(lathe(sleeveProf, rad), shirt),
          P(lathe(armUpperProf, rad), sleeve === 0 ? skin : shirt),
          P(lathe(armForeProf, rad), sleeve === 1 ? shirt : skin, elbowM),
          ...hand(-0.295).map(pt => P(pt.g, pt.c, elbowM.clone().multiply(pt.m))),
        ], fore: [] };
      }
      return {
        upper: sleeve === 0
          ? [P(lathe(sleeveProf, rad), shirt), P(lathe(armUpperProf, rad), skin)]
          : [P(lathe(armUpperProf, rad), shirt)],
        fore: sleeve === 1
          ? [P(lathe(armForeProf, rad), shirt), ...hand(-0.295)]
          : sleeve === 2
            ? [P(lathe([[0.037, -0.15], [0.042, -0.05], [0.039, 0.01], [0.001, 0.03]], rad), shirt),
               P(lathe(armForeProf, rad), skin), ...hand(-0.295)]
            : [P(lathe(armForeProf, rad), skin), ...hand(-0.295),
               ...(level === 0 && idx % 3 === 0 ? [P(cyl(0.037, 0.037, 0.028, 10, true), '#2c2c30', M(0, -0.235, 0))] : [])],
      };
    };
    const thighProf: [number, number][] = [[0.052, -0.42], [0.064, -0.30], [0.079, -0.12], [0.085, -0.02], [0.063, 0.045], [0.001, 0.06]];
    const shinProf: [number, number][] = [[0.034, -0.42], [0.043, -0.28], [0.057, -0.13], [0.055, -0.03], [0.041, 0.02], [0.001, 0.035]];
    // Trousers sit proud of the leg with a straight fall + hem break;
    // same profile as skin read as leggings/clay.
    const pantsThigh: [number, number][] = [[0.061, -0.42], [0.071, -0.30], [0.086, -0.12], [0.091, -0.02], [0.068, 0.045], [0.001, 0.06]];
    const pantsShin: [number, number][] = [[0.048, -0.425], [0.050, -0.34], [0.052, -0.20], [0.061, -0.08], [0.059, -0.02], [0.045, 0.02], [0.001, 0.035]];
    const legParts = (level: number, whole: boolean): { thigh: Part[]; shin: Part[]; shoe: Part[] } => {
      const rad = [9, 7, 6][level];
      const bare = look.dress || look.shorts;
      // Shoe in ankle-local coords (ankle pivot at shin end): near/mid
      // LODs get a real ankle joint so the foot can stay flat through
      // stance, heel-strike toe-up and toe-off instead of rotating
      // rigidly with the shin (toe-first contact, hovering heel).
      const shoe: Part[] = [
        // heel counter + sloping vamp + almond toe; narrow sole. The old
        // 92mm-wide flat box+sole was the plank/'chan be' read.
        P(sph(8, 6), shoeC, M(0, -0.018, -0.018, 0, 0, 0, 0.038, 0.034, 0.052)),
        P(box(), shoeC, M(0, -0.028, 0.045, -0.16, 0, 0, 0.072, 0.034, 0.150)),
        P(sph(8, 6), shade(shoeC, 0.92), M(0, -0.036, 0.118, 0, 0, 0, 0.034, 0.018, 0.042)),
        ...(level < 2 ? [P(box(), '#2a2724', M(0, -0.052, 0.040, 0, 0, 0, 0.078, 0.014, 0.220)),
          P(box(), '#2a2724', M(0, -0.048, -0.040, 0, 0, 0, 0.070, 0.026, 0.050))] : []), // sole + heel
      ];
      if (whole) {
        // Far LOD leg is one merged mesh with a baked knee bend (same
        // reason as the far arm): straight hip->toe sticks scissoring
        // ±24° was the stiff walk read. Bend 0.42 puts the front shin
        // near vertical at heel strike and the trail shin back at
        // toe-off, matching the near-LOD gait silhouette.
        const kneeM = M(0, -0.42, 0, 0.42, 0, 0);
        const shinPart = look.shorts || look.dress
          ? P(lathe(shinProf, rad), skin, kneeM)
          : P(lathe(look.capri ? shinProf : pantsShin, rad), look.capri ? skin : pants, kneeM);
        const ankleM = kneeM.clone().multiply(M(0, -0.42, 0));
        return {
          thigh: [
            P(lathe(look.shorts || look.dress ? thighProf : pantsThigh, rad),
              look.dress ? skin : pants),
            shinPart,
            ...shoe.map(pt => P(pt.g, pt.c, ankleM.clone().multiply(pt.m))),
          ],
          shin: [], shoe: [],
        };
      }
      return {
        thigh: look.shorts
          ? [P(lathe([[0.074, -0.24], [0.086, -0.10], [0.088, -0.02], [0.064, 0.045], [0.001, 0.06]], rad), pants),
             P(lathe(thighProf, rad), skin)]
          : [P(lathe(bare ? thighProf : pantsThigh, rad), bare ? skin : pants)],
        shin: look.capri && !bare
          ? [P(lathe([[0.058, -0.20], [0.064, -0.10], [0.062, -0.03], [0.046, 0.02], [0.001, 0.035]], rad), pants),
             P(lathe(shinProf, rad), skin)]
          : [P(lathe(bare ? shinProf : pantsShin, rad), bare ? skin : pants)],
        shoe,
      };
    };

    for (const level of this.detail === 'ambient' ? [1, 2] : [0, 1, 2]) {
      const cast = level < 2;
      const add = (m: THREE.Object3D, parent: THREE.Object3D) => { parent.add(m); this.lodMeshes[level].push(m); return m; };
      if (level === 2) {
        // Far: torso+head merged into the hips, one-piece limbs.
        const headParts = [P(headGeometry(9, 7, this.jawK), skin, M(0, 0.720, 0, 0, 0, 0, this.headW, this.headH, 0.100)), ...hairParts(2, 0.585)];
        add(mesh([...torsoParts(2), ...headParts], clothMat), this.hips);
      } else {
        const torso = mesh(torsoParts(level), clothMat, cast);
        this.torsoMeshes.push(torso); add(torso, this.hips);
        // Face texture at BOTH near and mid LOD (shared geometry/material,
        // +1 mesh at mid): ambient townsfolk never reach near LOD, and a
        // blank skin sphere at conversational distance was the strongest
        // mannequin/clone read in the crowd.
        {
          const head = new THREE.Mesh(level === 0 ? headGeometry(17, 12, this.jawK) : headGeometry(13, 10, this.jawK),
            faceMaterial(skinBase, f, this.faceVariant));
          head.scale.set(this.headW, this.headH, 0.100); head.position.y = 0.128;
          head.castShadow = level === 0;
          add(head, this.headPivot);
          add(mesh(hairParts(level, 0), clothMat), this.headPivot);
        }
        if (level === 0) {
          // Blink eyelids (near LOD only): skin patches over the painted
          // eyes, scaled open in update(). Painted eyes that never blink
          // are the foreground-NPC doll stare; 2 tiny meshes, no texture.
          for (const s of [-1, 1]) {
            const lid = mesh([P(sph(8, 6), shade(skin, 0.97),
              M(s * 0.031 * [1, 0.89, 1.11][this.faceVariant], 0.152, 0.0935, -0.12, s * 0.3, 0, 0.0175, 0.0105, 0.007))], clothMat);
            lid.scale.y = 0.12;
            this.eyelids.push(lid);
            add(lid, this.headPivot);
          }
        }
      }
      const arm = armParts(level, level === 2), leg = legParts(level, level === 2);
      const upperGeo = mergeParts(arm.upper), thighGeo = mergeParts(leg.thigh);
      const foreGeo = arm.fore.length ? mergeParts(arm.fore) : null;
      const shinGeo = leg.shin.length ? mergeParts(leg.shin) : null;
      const shoeGeo = leg.shoe.length ? mergeParts(leg.shoe) : null;
      for (let i = 0; i < 2; i++) {
        const up = new THREE.Mesh(upperGeo, clothMat); add(up, this.shoulder[i]);
        const th = new THREE.Mesh(thighGeo, clothMat); add(th, this.legHip[i]); // legs never cast: 2 fewer shadow draws/NPC
        if (foreGeo) add(new THREE.Mesh(foreGeo, clothMat), this.elbow[i]);
        if (shinGeo) add(new THREE.Mesh(shinGeo, clothMat), this.knee[i]);
        if (shoeGeo) add(new THREE.Mesh(shoeGeo, clothMat), this.ankle[i]);
      }
    }
    // LOD 3 (ultra-far): the whole figure merged into ONE mesh. Beyond
    // ~34m at Low a pedestrian is a few dozen pixels; 5 segment meshes
    // (x ~30 visible far agents) were pure draw-call cost. Hips bob/sway
    // in update() still animates the merged figure; sit/sleep/exercise
    // keep LOD 2 so poses never read as standing-through-a-bench.
    {
      const arm = armParts(2, true), leg = legParts(2, true);
      const parts: Part[] = [...torsoParts(2),
        P(headGeometry(9, 7, this.jawK), skin, M(0, 0.720, 0, 0, 0, 0, this.headW, this.headH, 0.100)),
        ...hairParts(2, 0.585)];
      for (const sd of [-1, 1]) {
        for (const pt of arm.upper)
          parts.push(P(pt.g, pt.c, M(sd * 0.188 * broad, 0.498, 0, 0, 0, sd * 0.08).multiply(pt.m)));
        for (const pt of leg.thigh)
          parts.push(P(pt.g, pt.c, M(sd * 0.095, -0.02, 0).multiply(pt.m)));
      }
      const merged = mesh(parts, clothMat);
      this.hips.add(merged); this.lodMeshes[3].push(merged);
    }
    // Start ultra-far: hysteresis exit bands key off the current level,
    // so starting at LOD2 granted every never-seen NPC the widened far
    // band on first sight (5 meshes at 27m instead of 1).
    this.setLOD(3);
  }

  setLOD(level: number) {
    const mapped = this.detail === 'ambient' && level === 0 ? 1 : level; // ambient has no near face LOD
    if (mapped === this.lod) return;
    this.lod = mapped;
    this.lodMeshes.forEach((list, i) => list.forEach(m => { m.visible = i === mapped; }));
  }
  setTagVisible(v: boolean) { this.tag.visible = v && this.detail === 'full'; }

  setHeroHidden(h: boolean) { this.heroHidden = h; this.hips.visible = !h; }
  /** speed = measured ground speed (m/s) from NPCSystem displacement,
   *  so phase advance is distance-locked through accel/turns/blocking.
   *  rainK 0..1 hunch/folded arms; turnK -1..1 signed yaw error. */
  update(dt: number, anim: string, speed = 1.4, rainK = 0, turnK = 0) {
    this.t += dt;
    const lerpAmt = (cur: number, on: boolean, rate = 4) => cur + ((on ? 1 : 0) - cur) * Math.min(1, dt * rate);
    this.walkAmt = lerpAmt(this.walkAmt, anim === 'walk', anim === 'walk' ? 9 : 7);
    this.sitAmt = lerpAmt(this.sitAmt, anim === 'sit', 3.2);
    this.exAmt = lerpAmt(this.exAmt, anim === 'exercise', 3.2);
    this.sleepAmt = lerpAmt(this.sleepAmt, anim === 'sleep', 2.5);
    this.workAmt = lerpAmt(this.workAmt, anim === 'work', 3.5);
    this.waveAmt = lerpAmt(this.waveAmt, anim === 'greet', 6);
    // Stride amplitude follows smoothed speed (no amplitude pop when a
    // commute/rain/hurry multiplier steps); phase rate uses the actual
    // speed so the stance foot stays planted through speed changes.
    this.smoothSpeed += (speed - this.smoothSpeed) * Math.min(1, dt * 5);
    const elderK = this.look.elder ? 0.82 : 1;
    const gait = crowdGaitParams(this.smoothSpeed, this.look.build,
      !!this.look.elder, rainK, _gait);
    const stride = gait.stride * (1 - 0.30 * Math.min(1, Math.abs(turnK)));
    const run = gait.run;
    if (anim === 'walk' && speed > 0.03)
      this.phase += dt * Math.min(13.5,
        speed / (0.535 * Math.sin(stride) * Math.max(0.7, this.look.build)));
    const w = this.walkAmt, sit = this.sitAmt, ex = this.exAmt, sl = this.sleepAmt, wk = this.workAmt;
    const idleAmt = (1 - w) * (1 - sit) * (1 - ex) * (1 - sl) * (1 - wk) * (1 - this.waveAmt);
    const sw = crowdSwing(this.phase);
    const exFreq = 3.0 + (this.gestureSeed % 1) * 0.8;
    const exRaise = 0.5 + 0.5 * Math.sin(this.t * exFreq);
    // Sitting: pelvis rests ON the actual seat top (bench 0.565, cafe chair
    // 0.485, market stool 0.285, banyan stone 0.84). The old fixed drop put
    // hips at 0.49 — sunk through every bench, floating over every stool.
    const sitHipsY = (this.seatY + 0.085) / Math.max(0.8, this.look.height);
    // Idle weight transfer: hold one hip ~9 s, ease across ~1.6 s,
    // hold the other (hash per segment). A sine sway around centre
    // never actually commits weight to a leg — the mannequin tell.
    const wSeg = Math.floor((this.t + this.poseSeed) / 7);
    const wHash = (n: number) => {
      const x = Math.sin(n * 127.1 + this.poseSeed * 311.7) * 43758.5453;
      return (x - Math.floor(x)) * 2 - 1;
    };
    const wT = Math.min(1, ((this.t + this.poseSeed) % 7) / 1.5);
    const wEase = wT * wT * (3 - 2 * wT);
    const shift = (wHash(wSeg - 1) + (wHash(wSeg) - wHash(wSeg - 1)) * wEase)
      * idleAmt;
    // Bob: crowdBob (stride-scaled drop, FK-tuned sole contact).
    this.hips.position.y = HIP_Y + (sitHipsY - HIP_Y) * sit
      + (crowdBob(this.phase, stride) + run * 0.012) * w
      + ex * exRaise * 0.05 - Math.abs(shift) * 0.014
      + Math.sin(this.t * 0.55 + this.gestureSeed) * 0.004 * idleAmt;
    this.hips.position.x = this.idleShift * (1 - w) * (1 - sit)
      + shift * 0.043 + Math.sin(this.phase) * 0.026 * w;
    this.hips.rotation.set(
      w * (0.05 + this.slouch + run * 0.10 + rainK * 0.07)
        + sit * (-0.03 + this.sitLean) + sl * 0.10 - ex * 0.04
        + this.slouch * idleAmt
        + wk * (0.10 + 0.05 * Math.sin(this.t * 1.7 + this.gestureSeed)),
      sw * 0.09 * w + shift * 0.05 + turnK * 0.5 * w, // pelvis leads into the turn
      sw * 0.055 * w + shift * 0.078 - turnK * 0.10 * w // lean into turn
        + sl * Math.sin(this.t * 0.45 + this.gestureSeed) * 0.022
        + Math.sin(this.t * 0.5 + this.gestureSeed) * 0.01 * idleAmt);
    // LOD3 (single merged mesh in hips) / hero-hidden (GLB shows instead):
    // hips bob/sway above is all that can read — amounts/phase already
    // advanced, so an LOD upgrade or hero release resumes seamlessly.
    // Walking merged figures get extra roll/yaw/lean so the silhouette
    // rocks with the stride instead of gliding like a statue (visible
    // from ~25 m at Low, well inside the 68 m visibility range).
    if (this.lod >= 3 && w > 0.01) {
      this.hips.rotation.x += (0.05 + run * 0.08) * w
        + Math.cos(this.phase * 2) * 0.02 * w;
      this.hips.rotation.y += sw * 0.10 * w;
      this.hips.rotation.z += sw * 0.085 * w;
    }
    if (this.lod >= 3 || this.heroHidden) return;
    // LOD2: torso/head are merged into the hips mesh; the separate torso
    // meshes/head pivot are invisible there (limbs below still animate).
    const breathe = 1 + Math.sin(this.t * (sl > 0.5 ? 0.9 : 1.7)) * 0.014 * (1 - w);
    if (this.lod < 2) for (const m of this.torsoMeshes) {
      m.scale.set(breathe, 1, 1 + (breathe - 1) * 1.5);
      m.rotation.set(this.slouch * (idleAmt + w * 0.7),
        -sw * 0.06 * w - shift * 0.04
          + Math.sin(this.t * 0.4 + this.gestureSeed) * 0.046 * idleAmt,
        -sw * 0.042 * w - shift * 0.045); // chest counter-roll vs pelvis
    }
    // Blink (near LOD eyelids): per-NPC phase from the seeded clock,
    // fast close / slower open, occasional double-blink.
    if (this.eyelids.length && this.lod === 0) {
      const bt = (this.t % 3.9) - ((Math.sin(Math.floor(this.t / 3.9) * 127.1) * 43758.5453) % 1 + 1) % 1 * 1.7;
      const blinkAt = (x: number) => x < 0 || x > 0.26 ? 0 : x < 0.09 ? x / 0.09 : 1 - (x - 0.09) / 0.17;
      const lid = Math.max(blinkAt(bt), Math.floor(this.t / 3.9) % 4 === 2 ? blinkAt(bt - 0.38) : 0);
      for (const m of this.eyelids) m.scale.y = 0.12 + lid * 0.95;
    }
    // Head: stepped glances (hold, then turn) instead of sine drift,
    // plus stride counter-bob while walking. Work looks down at the task.
    if (this.lod < 2) {
    const glanceSeg = Math.floor(this.t / 2.1);
    const glanceHash = (n: number) => {
      const x = Math.sin(n * 127.1 + this.phase * 311.7) * 43758.5453;
      return (x - Math.floor(x)) * 2 - 1;
    };
    const glanceT = Math.min(1, (this.t % 2.1) / 0.45);
    const glanceEase = glanceT * glanceT * (3 - 2 * glanceT);
    const glance = glanceHash(glanceSeg - 1)
      + (glanceHash(glanceSeg) - glanceHash(glanceSeg - 1)) * glanceEase;
    const glanceDown = Math.max(0, glanceHash(glanceSeg + 40)) * 0.16 * idleAmt;
    this.headPivot.position.z = this.slouch * 0.38 * (1 - sit) * (1 - sl);
    this.headPivot.rotation.set(
      sl * (0.44 + Math.sin(this.t * 0.45 + this.gestureSeed) * 0.05)
        + sit * 0.06 + wk * 0.22 + glanceDown + rainK * 0.10 * (w + idleAmt)
        + Math.sin(this.t * 0.9) * 0.03 * (1 - w) - w * 0.03
        - this.slouch * 0.55 * (idleAmt + w)
        + Math.sin(this.phase * 2) * 0.013 * w,
      glance * 0.33 * (1 - w) * (1 - sl) * (1 - wk * 0.7) + sw * 0.025 * w
        - shift * 0.05,
      Math.sin(this.t * 0.5 + this.gestureSeed) * 0.025 * (1 - w)
        + shift * 0.035 - Math.cos(this.phase) * 0.02 * w);
    }
    // Occasional small idle gesture (shift weight, lift a hand) on a slow
    // per-agent cycle — stillness is what reads as "đơ cứng".
    const gCycle = (this.t + this.gestureSeed * 3.1) % 8.5;
    const gesture = idleAmt * (gCycle < 1.9 ? Math.sin(gCycle / 1.9 * Math.PI) : 0);
    const gestSide = Math.floor((this.t + this.gestureSeed * 3.1) / 8.5) % 2;
    // Sit leg geometry from seat height: thigh slopes down from a high
    // bench, knees up on a low stool, feet planted either way.
    const sitThigh = Math.max(-1.62, Math.min(-0.72, -1.50 + (this.seatY - 0.485) * 1.05));
    const sitKnee = Math.max(0.55, Math.min(2.05, 1.62 - (this.seatY - 0.485) * 1.55));
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const pose = crowdLegPose(this.phase + (i ? Math.PI : 0), stride, _legPose);
      const s = pose[0];
      // Legs (negative rotation.x = swing forward)
      // Free leg (opposite the weight shift) drifts forward, knee
      // soft, foot turned out; loaded leg stays straight.
      const free = idleAmt * Math.max(0, Math.min(1,
        0.5 + (i === 0 ? shift : -shift) * 0.5));
      this.legHip[i].rotation.set(
        -s * stride * w * (1 - sit) + sit * sitThigh + ex * 0.05
          - free * 0.09
          + idleAmt * (i === 0 ? this.idleArm[0] * 0.18 : -this.idleArm[1] * 0.16),
        sit * side * (0.06 + this.sitSpread) + idleAmt * side * (0.03 + this.idleStance * 0.5)
          + free * side * 0.13,
        side * (0.014 + this.idleStance * idleAmt * 0.7 + sit * (0.05 + this.sitSpread * 0.6) + ex * exRaise * 0.16));
      this.knee[i].rotation.x = pose[1] * w * (1 - sit)
        + sit * (sitKnee + side * this.sitKneeAsym) + ex * (1 - exRaise) * 0.42
        + idleAmt * this.idleBend[i] * 0.10 + free * 0.17;
      // Ankle: foot pitch by gait phase (0 = heel strike, 0.5 =
      // toe-off, then swing droop), compensating hip+knee so the
      // sole meets the ground flat through stance instead of
      // rotating rigidly with the shin. Sit/idle keep the foot flat.
      {
        const pitch = pose[2]
          + sit * (i === this.tapSide
            ? this.tapAmp * Math.max(0, Math.sin(this.t * 2.3 + this.gestureSeed)) : 0);
        this.ankle[i].rotation.x = pitch * w + (pitch - pose[2]) * sit
          - (this.legHip[i].rotation.x + this.knee[i].rotation.x);
      }
      // Arms: counter-swing walk; sit forearms rest toward thighs; work is
      // a two-hand task cycle (serve/type/sort), phase-offset per agent.
      const workPhase = this.t * (2.0 + (this.gestureSeed % 1) * 0.9) + this.gestureSeed;
      const workGesture = wk * (i === 1
        ? 0.62 + 0.26 * Math.sin(workPhase)
        : 0.48 + 0.22 * Math.sin(workPhase + 2.1));
      // Idle pose family rotates every ~13 s per agent and eases
      // across 2.6 s (a pose held forever is a statue, however natural
      // the pose). Params: shoulder x/z, elbow, shoulder yaw.
      const poseAt = (kind: number, out: number[]) => {
        if (kind === 1 && i === 1) { out[0]=0.16; out[1]=0.46; out[2]=1.62; out[3]=0.30; } // hand on hip
        else if (kind === 2) { out[0]=-0.22; out[1]=-0.10; out[2]=1.95; out[3]=-side * 0.92; } // folded arms
        else if (kind === 3 && i === 1) { out[0]=-0.48; out[1]=0.13; out[2]=1.38; out[3]=0.08; } // phone/bag up
        else if (kind === 4) { out[0]=-0.26; out[1]=-0.12; out[2]=0.92; out[3]=-side * 0.48; } // hands clasped
        else { out[0]=this.idleArm[i]; out[1]=0.07; out[2]=this.idleBend[i]; out[3]=0; }
      };
      const pSeg = Math.floor((this.t + this.poseSeed * 2.7) / 13);
      const pHash = (n: number) => {
        const x = Math.sin(n * 78.233 + this.poseSeed * 12.9) * 43758.5453;
        return Math.floor(((x - Math.floor(x)) * 5)) % 5;
      };
      const pT = Math.min(1, ((this.t + this.poseSeed * 2.7) % 13) / 2.6);
      const pEase = pT * pT * (3 - 2 * pT);
      // Rain shelter idle: folded/clasped arms, not phone/hand-on-hip.
      const rainPose = (k: number) => rainK > 0.45 && k !== 2 && k !== 4
        ? (k % 2 ? 2 : 4) : k;
      poseAt(rainPose(pHash(pSeg - 1)), _poseA);
      poseAt(rainPose(pHash(pSeg)), _poseB);
      const pa = _poseA, pb = _poseB;
      const poseX = pa[0] + (pb[0] - pa[0]) * pEase;
      const poseZ = pa[1] + (pb[1] - pa[1]) * pEase;
      const poseElbow = pa[2] + (pb[2] - pa[2]) * pEase;
      const poseY = pa[3] + (pb[3] - pa[3]) * pEase;
      const gestArm = i === gestSide ? gesture * 0.36 : gesture * 0.08; // small lift, not a zombie reach
      const armSwing = crowdSwing(this.phase + (i ? Math.PI : 0) - 0.38);
      const asym = i === 0 ? this.armAsym : 2 - this.armAsym;
      // Tote strap hand stays down: that arm barely swings.
      const carryK = this.look.tote && i === 1 ? 0.45 : 1;
      const exRaiseI = 0.5 + 0.5 * Math.sin(this.t * exFreq + i * 0.35);
      this.shoulder[i].rotation.set(
        armSwing * (0.30 + stride * 0.34 + run * 0.22) * asym * carryK // arm swing lags the leg: no metronome
          * elderK * w * (1 - sit) - sit * (0.52 + side * this.sitArmAsym) - workGesture - ex * 0.12
          + idleAmt * poseX - gestArm + Math.sin(this.t * 0.7 + i * 2.4) * 0.025 * idleAmt,
        idleAmt * (side * 0.05 + poseY) + armSwing * 0.08 * w,
        side * (0.055 - rainK * 0.02 + sit * 0.03 + ex * (0.22 + exRaiseI * 1.85)) + idleAmt * side * (poseZ - 0.07)
          + Math.sin(this.t * 1.3 + i * 2) * 0.014 * (1 - w));
      this.elbow[i].rotation.x = -(0.14 + idleAmt * poseElbow + gesture * (i === gestSide ? 0.7 : 0.15)
        // Elbow flexes most as the arm comes forward (armSwing<0); the
        // old same-side-leg-forward phase flexed it backward — stiff.
        + (0.30 + run * 0.34 + Math.max(0, -armSwing) * 0.40) * asym * w + sit * 0.55
        + wk * (i === 1 ? 0.55 + 0.28 * Math.sin(workPhase + 0.8) : 0.48 + 0.24 * Math.sin(workPhase + 2.9))
        + ex * (0.22 + (1 - exRaiseI) * 0.35) + sl * 0.1);
      if (this.waveAmt > 0.01 && i === 1) { // greeting wave (right arm)
        const wv = this.waveAmt;
        this.shoulder[i].rotation.x += (-0.25 - this.shoulder[i].rotation.x) * wv;
        this.shoulder[i].rotation.z +=
          (2.45 + Math.sin(this.t * 7.5) * 0.28 - this.shoulder[i].rotation.z) * wv;
        this.elbow[i].rotation.x += (-0.35 - this.elbow[i].rotation.x) * wv;
      }
    }
  }
}

// ------------------------------------------------------------ traffic model
export type TrafficKind = 'motorbike' | 'scooter' | 'sedan' | 'hatchback' | 'suv' | 'delivery';
// Capsule limb between two points (rider/driver arms and legs, forks, bars).
function limb(r: number, a: [number, number, number], b: [number, number, number], c: string, rad = 7): Part {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const dir = vb.clone().sub(va), len = Math.max(0.01, dir.length() - r * 1.2);
  const m = new THREE.Matrix4().compose(
    va.add(vb).multiplyScalar(0.5),
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()),
    new THREE.Vector3(1, 1, 1));
  return P(cap(r, len, rad), c, m);
}
// Side-profile extrusion: shape x = vehicle length (front +x), extruded
// across the width, then rotated so the front faces +Z.
function extrudeProfile(pts: [number, number][], width: number, bevel: number): THREE.BufferGeometry {
  const key = `x${width},${bevel}|${pts.flat().map(n => n.toFixed(2)).join(',')}`;
  return cached(key, () => {
    const shape = new THREE.Shape();
    pts.forEach((p, i) => i === 0 ? shape.moveTo(p[0], p[1]) : shape.lineTo(p[0], p[1]));
    shape.closePath();
    const depth = Math.max(0.05, width - bevel * 2);
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.85, bevelSegments: 1, steps: 1 });
    g.translate(0, 0, -depth / 2); g.rotateY(-Math.PI / 2);
    return g;
  });
}
// Shared wheel geometry (tire + rim + spokes) per size class.
const wheelGeoCache = new Map<string, THREE.BufferGeometry>();
function wheelGeo(r: number, w: number, level: number): THREE.BufferGeometry {
  const key = `${r},${w},${level}`;
  let g = wheelGeoCache.get(key); if (g) return g;
  const seg = level === 0 ? 16 : 12;
  const tire: [number, number][] = [[r * 0.60, -w / 2], [r * 0.86, -w / 2], [r * 0.985, -w * 0.30], [r, 0], [r * 0.985, w * 0.30], [r * 0.86, w / 2], [r * 0.60, w / 2]];
  const parts: Part[] = [
    P(lathe(tire, seg), '#1c1c1e', M(0, 0, 0, 0, 0, Math.PI / 2)),
    P(cyl(r * 0.60, r * 0.60, w * 0.86, seg), '#2e3236', M(0, 0, 0, 0, 0, Math.PI / 2)),
    P(cyl(r * 0.17, r * 0.17, w * 0.98, 8), '#9aa0a4', M(0, 0, 0, 0, 0, Math.PI / 2)),
  ];
  if (level === 0) for (let i = 0; i < 5; i++) {
    const a = i / 5 * Math.PI * 2;
    parts.push(P(box(), '#84898e', M(0, Math.cos(a) * r * 0.33, Math.sin(a) * r * 0.33, a, 0, 0, w * 0.92, r * 0.54, r * 0.13)));
  }
  g = mergeParts(parts); wheelGeoCache.set(key, g);
  return g;
}
function axleGeo(r: number, w: number, track: number): THREE.BufferGeometry {
  const key = `axle${r},${w},${track}`;
  let g = wheelGeoCache.get(key); if (g) return g;
  const wheel = wheelGeo(r, w, 1);
  g = mergeParts([P(wheel, '', M(-track / 2, 0, 0)), P(wheel, '', M(track / 2, 0, 0))]);
  wheelGeoCache.set(key, g);
  return g;
}

const CAR_DIMS: Record<string, { L: number; W: number; H: number; r: number; wb: number; track: number; belt: number; hood: number; trunk: number; cabF: number; cabR: number; roofF: number; roofR: number }> = {
  sedan:     { L: 4.65, W: 1.85, H: 1.45, r: 0.335, wb: 2.75, track: 1.58, belt: 0.96, hood: 0.88, trunk: 0.98, cabF: 0.92, cabR: -1.15, roofF: 0.30, roofR: -0.72 },
  hatchback: { L: 4.05, W: 1.78, H: 1.50, r: 0.32, wb: 2.55, track: 1.52, belt: 0.98, hood: 0.90, trunk: 1.02, cabF: 0.80, cabR: -1.55, roofF: 0.20, roofR: -1.18 },
  suv:       { L: 4.80, W: 1.98, H: 1.78, r: 0.37, wb: 2.85, track: 1.66, belt: 1.12, hood: 1.06, trunk: 1.16, cabF: 0.88, cabR: -1.72, roofF: 0.34, roofR: -1.48 },
  delivery:  { L: 4.70, W: 1.95, H: 1.90, r: 0.35, wb: 2.90, track: 1.62, belt: 1.08, hood: 1.00, trunk: 1.08, cabF: 1.05, cabR: 0.28, roofF: 0.62, roofR: 0.30 },
};
const VEH_COLORS: Record<string, string[]> = {
  motorbike: ['#7e332a', '#33506b'], scooter: ['#8a4a3a', '#3f5a6b', '#5d6e62'], sedan: ['#2e4a63', '#6b7076'],
  hatchback: ['#b9832f', '#4a6b5a'], suv: ['#3d5247', '#54423a'], delivery: ['#9aa4ac', '#7d8a94'],
};
const RIDER_SHIRTS = ['#5a6b7a', '#7a4a3a', '#3f5a4a', '#6b5a7a', '#8a6d3b', '#44546b', '#7a3b4a', '#4a5d3a'];
const HELMETS = ['#c8c8c8', '#2e4a63', '#8a3324', '#d8d8d8', '#33503d', '#b9832f', '#3a3a3e', '#7a4a6b'];

class LightVehicle {
  group = new THREE.Group();
  speed = 0; steer = 0;
  color: string;
  private body = new THREE.Group();
  private lodMeshes: THREE.Object3D[][] = [[], [], []];
  private spinPivots: THREE.Object3D[] = [];
  private steerPivots: THREE.Object3D[] = [];
  private tailMat = new THREE.MeshStandardMaterial({ color: '#7a1f1f', roughness: 0.3, emissive: '#ff2a1e', emissiveIntensity: 0.25 });
  private wheelR: number; private prevSpeed = 0; private steerVis = 0; private spin = 0;
  lod = -1;

  constructor(public kind: TrafficKind, idx: number) {
    const palette = VEH_COLORS[kind];
    const color = palette[idx % palette.length];
    this.color = color;
    const isBike = kind === 'motorbike' || kind === 'scooter';
    this.wheelR = isBike ? (kind === 'scooter' ? 0.28 : 0.30) : CAR_DIMS[kind].r;
    this.group.add(this.body);
    if (isBike) this.buildBike(color, idx); else this.buildCar(color, idx);
    this.setLOD(2); // ultra-far until first update proves it near (hysteresis bands key off current level)
  }
  private add(level: number, m: THREE.Object3D, parent: THREE.Object3D = this.body) {
    parent.add(m); this.lodMeshes[level].push(m); return m;
  }
  setLOD(level: number) {
    if (level === this.lod) return;
    this.lod = level;
    this.lodMeshes.forEach((list, i) => list.forEach(m => { m.visible = i === level; }));
  }

  private buildCar(color: string, idx: number) {
    const d = CAR_DIMS[this.kind], hl = d.L / 2, arch = d.r + 0.10, fx = d.wb / 2, rx = -d.wb / 2;
    const archPts = (cx: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 4; i++) { const a = i / 4 * Math.PI; pts.push([cx + Math.cos(a) * arch, 0.24 + Math.sin(a) * arch * 0.94]); }
      return pts;
    };
    const bodyPts: [number, number][] = [
      [-hl + 0.05, 0.32], [-hl - 0.01, 0.58], [-hl + 0.05, d.trunk - 0.10], [-hl + 0.62, d.trunk],
      [d.cabR - 0.05, d.belt + 0.015], [d.cabF, d.belt], [hl - 0.78, d.hood], [hl - 0.20, d.hood - 0.13],
      [hl + 0.01, d.hood - 0.30], [hl - 0.03, 0.36], [fx + arch, 0.26],
      ...archPts(fx).slice(1), [rx + arch, 0.24], ...archPts(rx).slice(1), [-hl + 0.08, 0.30],
    ];
    const cabPts: [number, number][] = [
      [d.cabR, d.belt - 0.05], [d.roofR, d.H - 0.06], [d.roofF, d.H - 0.02], [d.cabF + 0.04, d.belt - 0.05],
    ];
    const bodyGeo = extrudeProfile(bodyPts, d.W, 0.055);
    const cabGeo = extrudeProfile(cabPts, d.W * 0.84, 0.075);
    const dark = '#26282b', trim = shade(color, 0.72);
    const common = (level: number): Part[] => {
      const parts: Part[] = [
        P(bodyGeo, color), ...(level === 1 ? [P(cabGeo, '#141e26')] : []), // far: glass baked dark; near: real glass mesh
        P(box(), color, M(0, d.H - 0.005, (d.roofF + d.roofR) / 2, 0, 0, 0, d.W * 0.80, 0.06, Math.abs(d.roofF - d.roofR) + 0.24)), // roof
        P(box(), dark, M(0, 0.40, hl - 0.02, 0, 0, 0, d.W * 0.94, 0.24, 0.14)), // front bumper
        P(box(), dark, M(0, 0.42, -hl + 0.02, 0, 0, 0, d.W * 0.94, 0.26, 0.14)), // rear bumper
        P(box(), '#17191b', M(0, d.hood - 0.24, hl - 0.015, 0, 0, 0, d.W * 0.52, 0.17, 0.05)), // grille
        P(box(), '#e8e8e4', M(0, 0.40, hl + 0.055, 0, 0, 0, 0.44, 0.13, 0.02)), // plates
        P(box(), '#e8e8e4', M(0, 0.52, -hl - 0.055, 0, 0, 0, 0.44, 0.13, 0.02)),
      ];
      if (this.kind === 'delivery') {
        const cargoTop = 2.08, cargoBot = 0.52;
        parts.push(P(box(), color, M(0, (cargoTop + cargoBot) / 2, -d.L * 0.20, 0, 0, 0, d.W - 0.04, cargoTop - cargoBot, d.L * 0.56))); // cargo box
        parts.push(P(box(), '#3a6b8a', M(0, 1.02, -d.L * 0.20, 0, 0, 0, d.W - 0.02, 0.20, d.L * 0.565))); // side stripe
        parts.push(P(box(), shade(color, 0.82), M(0, (cargoTop + cargoBot) / 2, -hl - 0.01, 0, 0, 0, d.W - 0.10, cargoTop - cargoBot - 0.08, 0.03))); // rear doors
      }
      if (level === 1) { // far lights baked in, no separate emissive meshes
        for (const s of [-1, 1]) {
          parts.push(P(box(), '#ddd6b8', M(s * d.W * 0.33, d.hood - 0.16, hl - 0.03, 0, 0, 0, 0.34, 0.11, 0.06)));
          parts.push(P(box(), '#8a2420', M(s * d.W * 0.34, d.trunk - 0.14, -hl + 0.01, 0, 0, 0, 0.36, 0.11, 0.05)));
        }
        return parts;
      }
      for (const s of [-1, 1]) { // mirrors, handles, skirts, pillars
        parts.push(P(box(), trim, M(s * (d.W / 2 + 0.045), d.belt + 0.14, d.cabF - 0.18, 0, 0, 0, 0.07, 0.03, 0.03)));
        parts.push(P(box(), color, M(s * (d.W / 2 + 0.10), d.belt + 0.16, d.cabF - 0.18, 0, 0, 0, 0.06, 0.11, 0.16)));
        parts.push(P(box(), trim, M(s * (d.W / 2 - 0.005), d.belt - 0.15, d.cabF - 0.55, 0, 0, 0, 0.02, 0.035, 0.20)));
        parts.push(P(box(), trim, M(s * (d.W / 2 - 0.005), d.belt - 0.15, d.cabR + 0.45, 0, 0, 0, 0.02, 0.035, 0.20)));
        parts.push(P(box(), dark, M(s * (d.W / 2 - 0.03), 0.26, 0, 0, 0, 0, 0.06, 0.14, d.wb - 0.5)));
        parts.push(P(box(), shade(color, 1.14), M(s * (d.W / 2 + 0.002), d.belt - 0.34, -0.05, 0, 0, 0, 0.015, 0.028, d.wb + 0.55))); // flank crease
        const aLen = Math.hypot(d.cabF - d.roofF, d.H - d.belt);
        parts.push(P(box(), color, M(s * d.W * 0.40, (d.belt + d.H) / 2 - 0.02, (d.cabF + d.roofF) / 2, -Math.atan2(d.cabF - d.roofF, d.H - d.belt), 0, 0, 0.055, aLen, 0.07)));
        parts.push(P(box(), '#1a1c1e', M(s * d.W * 0.415, (d.belt + d.H) / 2 - 0.03, (d.roofF + d.roofR) / 2, 0, 0, 0, 0.04, d.H - d.belt - 0.02, 0.07)));
      }
      parts.push(P(box(), trim, M(0, d.H + 0.035, d.roofR + 0.10, -0.35, 0, 0, 0.035, 0.09, 0.20))); // shark fin
      parts.push(P(cyl(0.035, 0.035, 0.16, 8), '#6a6e72', M(d.W * 0.32, 0.24, -hl - 0.03, Math.PI / 2, 0, 0))); // exhaust
      return parts;
    };
    // Near LOD
    const nearBody = mesh(common(0), paintMat, true); this.add(0, nearBody);
    const glass = new THREE.Mesh(cabGeo, glassMat); this.add(0, glass);
    const seatC = '#33383e', skin = SKINS[idx % 3], shirtC = RIDER_SHIRTS[idx % RIDER_SHIRTS.length];
    const dz = d.cabF - 0.62, seatY = d.belt - 0.28;
    const interior: Part[] = [
      P(box(), '#22262b', M(0, d.belt - 0.06, d.cabF - 0.12, 0, 0, 0, d.W * 0.76, 0.20, 0.34)), // dash
      P(box(), seatC, M(0, seatY - 0.12, d.cabR + 0.42, 0, 0, 0, d.W * 0.72, 0.16, 0.48)), // rear bench
      P(box(), seatC, M(0, seatY + 0.16, d.cabR + 0.20, -0.16, 0, 0, d.W * 0.72, 0.52, 0.14)),
    ];
    for (const s of [-1, 1]) {
      interior.push(P(box(), seatC, M(s * 0.42, seatY - 0.10, dz, 0, 0, 0, 0.52, 0.15, 0.50)));
      interior.push(P(box(), seatC, M(s * 0.42, seatY + 0.20, dz - 0.26, -0.18, 0, 0, 0.52, 0.58, 0.14)));
    }
    // Driver (left seat): torso, head, arms to the wheel — the "drive" pose.
    interior.push(P(cap(0.145, 0.30, 7), shirtC, M(-0.42, seatY + 0.30, dz - 0.06, 0.10, 0, 0)));
    interior.push(P(sph(10, 8), skin, M(-0.42, seatY + 0.66, dz - 0.02, 0, 0, 0, 0.088, 0.11, 0.097)));
    interior.push(P(sph(10, 4, 0, Math.PI * 2, 0, 1.10), '#241a14', M(-0.42, seatY + 0.67, dz - 0.027, -0.2, 0, 0, 0.093, 0.116, 0.102)));
    interior.push(P(sph(10, 4, Math.PI / 2 + 0.85, Math.PI * 2 - 1.7, 0.95, 0.8), '#241a14', M(-0.42, seatY + 0.67, dz - 0.027, -0.2, 0, 0, 0.093, 0.116, 0.102)));
    interior.push(P(tor(0.185, 0.021, 5, 14), '#1c1e20', M(-0.42, seatY + 0.34, dz + 0.34, -0.5, 0, 0)));
    for (const s of [-1, 1]) {
      interior.push(limb(0.048, [-0.42 + s * 0.19, seatY + 0.46, dz - 0.04], [-0.42 + s * 0.24, seatY + 0.26, dz + 0.16], shirtC));
      interior.push(limb(0.040, [-0.42 + s * 0.24, seatY + 0.26, dz + 0.16], [-0.42 + s * 0.17, seatY + 0.36, dz + 0.33], skin));
    }
    this.add(0, mesh(interior, clothMat));
    const headParts: Part[] = [], tailParts: Part[] = [];
    for (const s of [-1, 1]) {
      headParts.push(P(sph(10, 7), '#ffffff', M(s * d.W * 0.33, d.hood - 0.16, hl - 0.045, 0, s * 0.18, 0, 0.19, 0.065, 0.05)));
      tailParts.push(P(box(), '#ffffff', M(s * d.W * 0.34, d.trunk - 0.14, -hl + 0.005, 0, 0, 0, 0.37, 0.105, 0.045)));
    }
    this.add(0, mesh(headParts, headlightMat));
    this.add(0, mesh(tailParts, this.tailMat));
    // Far LOD: one merged body + two axle meshes.
    this.add(1, mesh(common(1), paintMat));
    // Ultra-far LOD: body + axles in one mesh (wheel spin is invisible
    // past ~52m at Low; menu traffic sits here too).
    this.add(2, mesh([...common(1),
      P(axleGeo(d.r, 0.24, d.track), '', M(0, d.r, fx)),
      P(axleGeo(d.r, 0.24, d.track), '', M(0, d.r, rx))], paintMat));
    for (let level = 0; level < 2; level++) {
      for (const front of [true, false]) {
        const z = front ? fx : rx;
        if (level === 0) {
          for (const s of [-1, 1]) {
            const steerPivot = new THREE.Group(); steerPivot.position.set(s * d.track / 2, d.r, z);
            const wheel = new THREE.Mesh(wheelGeo(d.r, 0.24, 0), wheelMat); // wheels never cast (body shadow is enough)
            steerPivot.add(wheel); this.group.add(steerPivot);
            this.lodMeshes[0].push(steerPivot); this.spinPivots.push(wheel);
            if (front) this.steerPivots.push(steerPivot);
          }
        } else {
          const steerPivot = new THREE.Group(); steerPivot.position.set(0, d.r, z);
          const spinPivot = new THREE.Group();
          spinPivot.add(new THREE.Mesh(axleGeo(d.r, 0.24, d.track), wheelMat));
          steerPivot.add(spinPivot); this.group.add(steerPivot);
          this.lodMeshes[1].push(steerPivot); this.spinPivots.push(spinPivot);
          if (front) this.steerPivots.push(steerPivot);
        }
      }
    }
  }

  private buildBike(color: string, idx: number) {
    const scooter = this.kind === 'scooter';
    const r = this.wheelR, fz = scooter ? 0.64 : 0.66, rz = scooter ? -0.64 : -0.66;
    const shirtC = RIDER_SHIRTS[idx % RIDER_SHIRTS.length], pantsC = ['#33404d', '#3c3a36', '#2f3a45', '#4a4038'][idx % 4];
    const helmetC = HELMETS[idx % HELMETS.length], skin = SKINS[idx % 3];
    const gripY = scooter ? 1.04 : 1.07, gripZ = scooter ? 0.34 : 0.40;
    const bodyParts = (level: number): Part[] => {
      const rad = level === 0 ? 8 : 6, dark = '#26282b';
      const parts: Part[] = scooter ? [
        P(cap(0.155, 0.34, rad), color, M(0, 0.63, 0.50, 0.30, 0, 0, 1.18, 1, 0.40)), // leg shield
        P(box(), dark, M(0, 0.33, 0.10, 0, 0, 0, 0.36, 0.05, 0.46)), // floorboard
        P(sph(rad + 2, rad - 1), color, M(0, 0.62, -0.42, 0, 0, 0, 0.20, 0.21, 0.44)), // rear body
        P(cap(0.11, 0.46, rad), '#2c2622', M(0, 0.84, -0.38, Math.PI / 2 - 0.06, 0, 0, 1.22, 0.55, 1)), // seat
        P(box(), dark, M(0, 0.38, -0.30, 0, 0, 0, 0.30, 0.26, 0.40)), // engine
      ] : [
        P(sph(rad + 2, rad - 1), color, M(0, 0.83, 0.16, -0.16, 0, 0, 0.165, 0.135, 0.31)), // tank
        P(cap(0.11, 0.42, rad), '#2c2622', M(0, 0.81, -0.38, Math.PI / 2 - 0.05, 0, 0, 1.2, 0.55, 1)), // seat
        P(box(), shade(color, 0.85), M(0, 0.62, -0.28, 0.1, 0, 0, 0.30, 0.24, 0.44)), // side body
        P(box(), '#33373b', M(0, 0.40, -0.02, 0, 0, 0, 0.32, 0.30, 0.44)), // engine
        P(cyl(0.045, 0.055, 0.52, 8), '#8a8f94', M(0.17, 0.34, -0.42, Math.PI / 2 - 0.10, 0, 0)), // muffler
        P(tor(r + 0.045, 0.035, 5, 10, 1.9), color, M(0, r, rz, 0, Math.PI / 2, 0.5, 1, 1, 1.6)), // rear fender
      ];
      if (scooter) parts.push(P(cyl(0.04, 0.05, 0.44, 8), '#8a8f94', M(0.16, 0.32, -0.48, Math.PI / 2 - 0.08, 0, 0)));
      if (level === 1) { // far: fork/bars/lights baked into the merged body
        for (const s of [-1, 1]) parts.push(limb(0.028, [s * 0.07, r, fz], [s * 0.07, gripY - 0.04, gripZ + 0.06], '#4a4e52', 6));
        parts.push(P(cyl(0.022, 0.022, 0.56, 6), dark, M(0, gripY, gripZ, 0, 0, Math.PI / 2)));
        parts.push(P(sph(8, 6), '#ddd6b8', M(0, gripY - 0.10, gripZ + 0.13, 0, 0, 0, 0.085, 0.085, 0.06)));
        parts.push(P(box(), '#8a2420', M(0, 0.78, rz - 0.24, 0, 0, 0, 0.14, 0.07, 0.04)));
      }
      return parts;
    };
    const riderParts = (level: number): Part[] => {
      const rad = level === 0 ? 7 : 6;
      const hipZ = scooter ? -0.30 : -0.32, lean = scooter ? 0.12 : 0.30;
      const parts: Part[] = [
        P(sph(rad + 2, rad), pantsC, M(0, 0.93, hipZ, 0, 0, 0, 0.165, 0.115, 0.135)),
        P(cap(0.148, 0.32, rad + 1), shirtC, M(0, 1.19, hipZ + 0.10, lean, 0, 0, 1.12, 1, 0.82)),
        P(sph(10, 8), skin, M(0, 1.52, hipZ + 0.24, 0, 0, 0, 0.087, 0.108, 0.096)),
        P(sph(11, 7, 0, Math.PI * 2, 0, 1.92), helmetC, M(0, 1.545, hipZ + 0.235, -0.18, 0, 0, 0.104, 0.112, 0.112)),
      ];
      if (level === 0) parts.push(P(box(), '#14181c', M(0, 1.535, hipZ + 0.335, -0.25, 0, 0, 0.155, 0.052, 0.02))); // visor
      for (const s of [-1, 1]) {
        const shoulder: [number, number, number] = [s * 0.20, 1.40, hipZ + 0.20];
        const elbow: [number, number, number] = [s * 0.27, 1.14, hipZ + 0.42];
        const grip: [number, number, number] = [s * 0.26, gripY, gripZ];
        parts.push(limb(0.052, shoulder, elbow, shirtC, rad));
        parts.push(limb(0.042, elbow, grip, skin, rad));
        const knee: [number, number, number] = scooter ? [s * 0.18, 0.68, 0.26] : [s * 0.21, 0.64, 0.04];
        const foot: [number, number, number] = scooter ? [s * 0.14, 0.38, 0.16] : [s * 0.20, 0.36, -0.14];
        parts.push(limb(0.072, [s * 0.11, 0.92, hipZ], knee, pantsC, rad));
        parts.push(limb(0.052, knee, foot, pantsC, rad));
        parts.push(P(box(), '#33302c', M(foot[0], foot[1] - 0.03, foot[2] + 0.05, 0, 0, 0, 0.09, 0.055, 0.23)));
      }
      return parts;
    };
    // Near: body + rider + steering fork assembly + shared wheels.
    this.add(0, mesh(bodyParts(0), paintMat, true));
    this.add(0, mesh(riderParts(0), clothMat, true));
    const fork = new THREE.Group(); fork.position.set(0, r, fz); this.body.add(fork);
    this.lodMeshes[0].push(fork); this.steerPivots.push(fork);
    const forkParts: Part[] = [
      P(tor(r + 0.04, 0.032, 5, 10, 1.7), color, M(0, 0, 0, 0, Math.PI / 2, 0.85, 1, 1, 1.7)), // front fender
      P(cyl(0.021, 0.021, 0.58, 7), '#3a3e42', M(0, gripY - r, gripZ - fz, 0, 0, Math.PI / 2)), // handlebar
      P(sph(10, 8), shade(color, 0.8), M(0, gripY - r - 0.09, gripZ - fz + 0.10, 0, 0, 0, 0.088, 0.088, 0.07)), // headlight bucket
    ];
    for (const s of [-1, 1]) {
      forkParts.push(limb(0.027, [s * 0.07, 0, 0], [s * 0.07, gripY - r - 0.03, gripZ - fz + 0.05], '#6a6e72', 7));
      forkParts.push(P(cyl(0.026, 0.026, 0.13, 7), '#242220', M(s * 0.26, gripY - r, gripZ - fz, 0, 0, Math.PI / 2))); // grips
      forkParts.push(limb(0.008, [s * 0.20, gripY - r, gripZ - fz], [s * 0.27, gripY - r + 0.17, gripZ - fz - 0.03], '#3a3e42', 5));
      forkParts.push(P(box(), '#22262b', M(s * 0.28, gripY - r + 0.20, gripZ - fz - 0.035, 0, s * 0.3, 0, 0.11, 0.07, 0.02))); // mirrors
    }
    fork.add(mesh(forkParts, paintMat)); // fork/bars never cast
    fork.add(mesh([P(sph(10, 8), '#ffffff', M(0, gripY - r - 0.09, gripZ - fz + 0.155, 0, 0, 0, 0.072, 0.072, 0.03))], headlightMat));
    const tail = mesh([P(box(), '#ffffff', M(0, 0.79, rz - 0.26, 0, 0, 0, 0.15, 0.07, 0.04))], this.tailMat);
    this.add(0, tail);
    for (let level = 0; level < 2; level++) {
      for (const front of [true, false]) {
        const wheel = new THREE.Mesh(wheelGeo(r, scooter ? 0.11 : 0.13, level), wheelMat);
        if (level === 0 && front) { fork.add(wheel); } // steers with the fork
        else { wheel.position.set(0, r, front ? fz : rz); this.body.add(wheel); this.lodMeshes[level].push(wheel); }
        this.spinPivots.push(wheel);
      }
    }
    // Far: body + rider merged into one mesh.
    this.add(1, mesh([...bodyParts(1), ...riderParts(1)], clothMat));
    // Ultra-far: body + rider + both wheels, one mesh.
    this.add(2, mesh([...bodyParts(1), ...riderParts(1),
      P(wheelGeo(r, scooter ? 0.11 : 0.13, 1), '', M(0, r, fz)),
      P(wheelGeo(r, scooter ? 0.11 : 0.13, 1), '', M(0, r, rz))], clothMat));
  }

  updateVisual(dt: number, braking: boolean, night: boolean) {
    this.spin += this.speed * dt / this.wheelR;
    for (const p of this.spinPivots) p.rotation.x = this.spin;
    this.steerVis += (this.steer * 0.5 - this.steerVis) * Math.min(1, dt * 8);
    for (const p of this.steerPivots) p.rotation.y = this.steerVis;
    const accel = dt > 0 ? (this.speed - this.prevSpeed) / dt : 0;
    this.prevSpeed = this.speed;
    const isBike = this.kind === 'motorbike' || this.kind === 'scooter';
    const lean = -this.steer * Math.min(1, Math.abs(this.speed) / 12);
    this.body.rotation.z = isBike ? lean * 0.38 : lean * 0.035;
    this.body.rotation.x = THREE.MathUtils.clamp(-accel * 0.0035, -0.03, 0.03);
    this.body.position.y = Math.sin(this.spin * 7.3) * 0.0015 * Math.min(1, Math.abs(this.speed) / 6);
    this.tailMat.emissiveIntensity = braking ? 2.4 : night ? 1.0 : 0.25;
  }
}

// ------------------------------------------------------------------- system
// World simulation (Vòng D): seeded schedules, waypoint-graph navigation,
// rain sheltering, player/vehicle/horn reactions, dialogue memory, and a
// density-managed traffic pool with car-following, lights and yielding.
// Everything is deterministic for a given seed (important NPCs included) and
// LOD/perf behaviour from the lightweight models above is preserved: far
// agents simulate at a reduced rate, animation is frame-throttled by
// distance, pathfinding is cached and budgeted per frame.
export type NPCProgress = { completed?: readonly string[] | number; campaignMission?: number; level?: number };
export type VehicleObstacle = {
  x: number; z: number; y: number; yaw: number; length: number; width: number;
};
export type NPCContext = {
  playerVelocity?: THREE.Vector3; playerInVehicle?: boolean; partnerPos?: THREE.Vector3;
  progress?: NPCProgress; hornAt?: number; hornPos?: THREE.Vector3;
  /** Parked/owned/stolen/player/police/rival vehicles (exact OBBs).
   *  Route-locked traffic must brake for and never overlap these —
   *  previously it only saw the player point, so it drove through a
   *  parked car the moment the player stepped out of it. */
  vehicleObstacles?: readonly VehicleObstacle[];
};
export type NPCMemory = {
  talks: number; greetings: number; nearMisses: number; hornScares: number; shelterRuns: number;
  lastTalkAt: number; lastSeenAt: number; lastProgress: number; familiarity: number; topics: string[];
};
type AnchorSet = { home: [number, number]; work: [number, number]; leisure: [number, number]; shelter: [number, number] };
type Archetype = { wake: number; workStart: number; lunch: number; workEnd: number; leisureEnd: number; sleep: number; outdoorWork: boolean; exercise: boolean };
const ARCHETYPES: Record<string, Archetype> = {
  vendor:   { wake: 4.7, workStart: 5.4, lunch: 11.2, workEnd: 19.6, leisureEnd: 21.0, sleep: 22.2, outdoorWork: false, exercise: false },
  office:   { wake: 6.6, workStart: 8.4, lunch: 12.0, workEnd: 17.4, leisureEnd: 21.4, sleep: 23.0, outdoorWork: false, exercise: true },
  student:  { wake: 6.2, workStart: 7.8, lunch: 11.6, workEnd: 16.4, leisureEnd: 21.8, sleep: 23.4, outdoorWork: false, exercise: true },
  fisher:   { wake: 4.4, workStart: 5.2, lunch: 11.0, workEnd: 17.8, leisureEnd: 20.4, sleep: 21.6, outdoorWork: true, exercise: false },
  farmer:   { wake: 5.0, workStart: 5.8, lunch: 11.4, workEnd: 17.6, leisureEnd: 20.6, sleep: 21.8, outdoorWork: true, exercise: false },
  port:     { wake: 5.6, workStart: 6.8, lunch: 11.8, workEnd: 18.2, leisureEnd: 21.2, sleep: 22.6, outdoorWork: true, exercise: false },
  guide:    { wake: 6.0, workStart: 7.4, lunch: 12.2, workEnd: 17.8, leisureEnd: 21.0, sleep: 22.4, outdoorWork: true, exercise: true },
  athlete:  { wake: 5.4, workStart: 7.0, lunch: 11.8, workEnd: 17.2, leisureEnd: 21.6, sleep: 22.8, outdoorWork: true, exercise: true },
  delivery: { wake: 6.0, workStart: 7.2, lunch: 12.4, workEnd: 19.2, leisureEnd: 21.8, sleep: 23.2, outdoorWork: true, exercise: false },
  retiree:  { wake: 5.2, workStart: 7.6, lunch: 11.4, workEnd: 16.2, leisureEnd: 20.2, sleep: 21.4, outdoorWork: false, exercise: true },
};
const NAMED_ARCHETYPE: Record<string, string> = {
  'co-ba': 'vendor', 'anh-hung': 'office', 'chi-lan': 'vendor', 'chu-tam': 'fisher', 'mai': 'guide',
  'khoa': 'delivery', 'ba-sau': 'farmer', 'ong-tu': 'port', 'duc': 'guide', 'linh': 'student',
  'ong-phat': 'retiree', 'vy': 'athlete',
};
// Doorstep/work-spot anchors: raw home/work points of several defs sit inside
// building footprints, so agents stand/commute to these open spots instead.
const NAMED_ANCHORS: Record<string, AnchorSet> = {
  'co-ba':    { home: [-30, 52.5], work: [-21, 44.6], leisure: [2.8, 34.8], shelter: [-24.5, 50] },
  'anh-hung': { home: [-208.5, 50.8], work: [-196, 22], leisure: [-182, 58.5], shelter: [-196, 22] },
  'chi-lan':  { home: [-217, 21.8], work: [-178, 58], leisure: [-170, 66], shelter: [-189, 55] },
  'chu-tam':  { home: [176, 72], work: [238, 150], leisure: [218, 168], shelter: [196, 146] },
  'mai':      { home: [160, 72], work: [205, 120], leisure: [238, 176], shelter: [196, 146] },
  'khoa':     { home: [46, 54], work: [17.5, 29.5], leisure: [-16, 47], shelter: [-24.5, 50] }, // work was at bench/flower-planter edge
  'ba-sau':   { home: [-248, 154], work: [-238, 146], leisure: [-205, 214], shelter: [-238, 128] },
  'ong-tu':    { home: [190, -50], work: [205, -52], leisure: [218, 72], shelter: [214, -52] }, // home was on the loading dock
  'duc':      { home: [1.2, -194.6], work: [-8, -262], leisure: [25.6, -244.8], shelter: [1.2, -194.6] },
  'linh':     { home: [57, 3], work: [0, 33], leisure: [92, 58], shelter: [-24.5, 50] },
  'ong-phat': { home: [-206, 26], work: [-206, 26], leisure: [-188, 58.5], shelter: [-206, 26] },
  'vy':       { home: [196, 72], work: [205, 132], leisure: [218, 168], shelter: [196, 146] },
};

// Pedestrian waypoint graph: sidewalks, plaza ring, market aisles, boardwalk,
// pier, port walkway, village lanes and the pass road — hand-routed through
// the gaps between building footprints in city.ts so commutes never cut
// through houses. Chains connect consecutive points; links join chains.
type GraphNode = { x: number; z: number; edges: { to: number; w: number }[] };
const GRAPH: GraphNode[] = [];
const graphIndex = new Map<string, number>();
function gNode(x: number, z: number): number {
  const key = `${Math.round(x * 2)},${Math.round(z * 2)}`;
  let i = graphIndex.get(key);
  if (i === undefined) { i = GRAPH.length; graphIndex.set(key, i); GRAPH.push({ x, z, edges: [] }); }
  return i;
}
function gLink(a: [number, number], b: [number, number]) {
  const ia = gNode(a[0], a[1]), ib = gNode(b[0], b[1]);
  if (ia === ib) return;
  const w = Math.hypot(GRAPH[ia].x - GRAPH[ib].x, GRAPH[ia].z - GRAPH[ib].z);
  if (!GRAPH[ia].edges.some(e => e.to === ib)) GRAPH[ia].edges.push({ to: ib, w });
  if (!GRAPH[ib].edges.some(e => e.to === ia)) GRAPH[ib].edges.push({ to: ia, w });
}
function gChain(points: [number, number][], loop = false) {
  for (let i = 0; i < points.length - 1; i++) gLink(points[i], points[i + 1]);
  if (loop && points.length > 2) gLink(points[points.length - 1], points[0]);
}
{
  // Phố Cũ Vĩnh An: two clear streets between the three building rows.
  gChain([[-238, 20.5], [-220, 20.5], [-206, 20.5], [-196, 22], [-185, 20.5], [-170, 20.5], [-155, 20.5], [-145, 20.5], [-132, 20.5]]);
  gChain([[-238, 45.5], [-220, 45.5], [-206, 45.5], [-189, 45.5], [-170, 45.5], [-155, 45.5], [-145, 45.5], [-132, 45.5]]);
  gLink([-145, 20.5], [-145, 45.5]); // x=-206 vertical cut through the z=33 building row; gate chain below is the crossing
  gLink([-185, 20.5], [-206, 26]); gLink([-206, 26], [-205, 34]); gLink([-205, 34], [-206, 45.5]); // old-house gate
  gChain([[-189, 45.5], [-189, 55], [-185, 58.5], [-170, 66], [-158, 70]]); // aisle south of stalls, not through them // market aisle + alley
  gChain([[-212, 67], [-198, 69.5], [-185, 82], [-158, 70]]);
  gLink([-206, 45.5], [-208.5, 50.8]); gChain([[-208.5, 50.8], [-208, 58], [-208, 64], [-212, 67]]); // via the x=-208 gap in the z=58 building row
  // Inter-district sidewalk to the centre, then the plaza ring.
  gChain([[-132, 20.5], [-110, 18], [-88, 16], [-72, 18], [-58, 24], [-44, 27], [-30, 30], [-11.3, 24]]);
  gChain([[0, 12.2], [8.3, 15.7], [11.3, 24], [8.3, 32.3], [0, 35.8], [-8.3, 32.3], [-11.3, 24], [-8.3, 15.7]], true);
  gLink([-8.3, 15.7], [0, 12.2]);
  gChain([[11.3, 24], [24, 20.5], [40, 20.5], [48, 14], [54, 12], [56, 6], [63, 1], [78, 12], [92, 30], [105, 42], [136, 52], [148, 69], [172, 75], [196, 80], [205, 88]]);
  gChain([[0, 35.8], [-8, 41.5], [-16, 47], [-24.5, 50], [-34, 52.5], [-34, 55], [-46, 55], [-44, 48], [-62, 44], [-78, 52.5]]);
  gChain([[-34, 52.5], [-16, 52.5], [0, 52.5], [16, 52.5], [27, 52.5], [34, 55], [46, 55], [46, 54], [56, 44], [70, 48], [92, 58]]);
  gLink([8.3, 32.3], [26.5, 39.5]); gLink([26.5, 39.5], [27, 47]); gLink([27, 47], [27, 52.5]); gLink([17.5, 29.5], [11.3, 24]); gLink([0, 33], [0, 35.8]);
  gLink([-30, 52.5], [-34, 52.5]); gLink([46, 54], [46, 54]);
  // Centre north: pass road west, port road east, north street between.
  gChain([[0, 12.2], [-8, -2], [-14, -24], [-18, -48], [-18, -72], [-18, -95]]);
  gChain([[0, 12.2], [8, -6], [6, -22], [6, -44], [18, -48], [18, -72]]);
  gChain([[-58, -52], [-56, -62], [-34, -64], [-20, -60], [-20, -48], [-18, -48]]); // north street south of the ring towers
  gChain([[18, -48], [40, -52], [62, -58]]);
  gLink([57, 3], [63, 1]);
  // Port: approach road, pedestrian walkway, container-yard lanes.
  gChain([[18, -72], [55, -84], [92, -92], [130, -84], [152, -62], [185, -56.5], [205, -56.5], [225, -56.5], [250, -56.5], [270, -56.5]]);
  gChain([[270, -56.5], [288, -44], [288, 20], [272, 48]]); // east perimeter port<->beach (over quay steps)
  gLink([272, 48], [276, 44]); // perimeter meets the beach hotel-row street: without it port<->beach commutes detoured ~700m via the centre
  gChain([[185, -69.5], [205, -69.5], [225, -69.5], [245, -69.5]]);
  gLink([205, -56.5], [205, -52]); gLink([205, -52], [206, -47]); gLink([198, -47], [206, -47]);
  gLink([214, -50], [225, -56.5]); gLink([238, -50], [250, -56.5]); gLink([262, -50], [270, -56.5]);
  gLink([205, -56.5], [205, -69.5]); gLink([225, -56.5], [225, -69.5]);
  // Vịnh Lam: streets around the hotel row, boardwalk, pier, beach.
  gChain([[136, 30], [160, 28], [185, 28], [210, 28], [235, 28], [260, 28], [276, 28], [276, 44], [272, 72]]); // north of the beach hotel row (z36/46), around the x=265 hotel
  gChain([[136, 72], [160, 72], [176, 72], [190, 72], [205, 72], [218, 72], [245, 72], [272, 72]]);
  gLink([136, 38], [136, 72]); gLink([205, 72], [205, 88]);
  gChain([[205, 88], [205, 108], [200, 128], [218, 128], [224, 150], [218, 168], [205, 184], [188, 198]]);
  gChain([[150, 128], [175, 128], [200, 128], [205, 120], [225, 128], [238, 128], [260, 128]]);
  gLink([205, 132], [200, 128]); gLink([196, 146], [200, 128]); gLink([196, 146], [218, 168]);
  gChain([[238, 116], [238, 128], [238, 150], [238, 168], [238, 180]]);
  gLink([218, 168], [238, 168]); gLink([238, 176], [238, 180]);
  // Ngoại Ô An Bình: village lane, commons, canal bridge, dock, banyan.
  gLink([-185, 45.5], [-189, 45.5]); // rural lane joins the market street (was a disconnected 21-node component: A* fell back to a straight line through houses)
  gChain([[-185, 45.5], [-195, 70], [-205, 104], [-214, 122], [-225, 140], [-225, 160], [-225, 176], [-225, 194], [-215, 208], [-205, 214]]);
  gChain([[-248, 128], [-228, 128], [-208, 128], [-190, 128]]);
  gLink([-214, 122], [-228, 128]); gLink([-208, 128], [-205, 104]); gLink([-238, 128], [-248, 128]);
  gChain([[-225, 140], [-238, 146], [-248, 154]]);
  gLink([-225, 194], [-210, 205]); gLink([-210, 205], [-190, 205]);
  gLink([-249, 127], [-248, 128]); gLink([-186, 124.5], [-190, 128]);
  // Đèo Hải Vân: pass road, rest station, viewpoint, camp.
  gChain([[-18, -95], [-26, -135], [-35, -178], [-45, -210], [-58, -238], [-38, -262], [-8, -282]]);
  gChain([[-35, -178], [-12, -190], [1.2, -194.6]]);
  gChain([[-38, -262], [-8, -262], [8, -254], [20, -248], [25.6, -244.8]]);
  gLink([-8, -262], [-8, -282]);
}
function nearestGraphNode(x: number, z: number): number {
  let best = 0, bd = Infinity;
  for (let i = 0; i < GRAPH.length; i++) {
    const d = (GRAPH[i].x - x) ** 2 + (GRAPH[i].z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
const pathCache = new Map<string, number[]>();
function graphPath(from: number, to: number): number[] {
  if (from === to) return [from];
  const key = `${from}>${to}`;
  const hit = pathCache.get(key); if (hit) return hit;
  // A* over ~110 nodes; cached per node pair, so commutes are near-free.
  const open = [from], came = new Map<number, number>(), gScore = new Map<number, number>([[from, 0]]);
  const h = (i: number) => Math.hypot(GRAPH[i].x - GRAPH[to].x, GRAPH[i].z - GRAPH[to].z);
  const fScore = new Map<number, number>([[from, h(from)]]);
  const closed = new Set<number>();
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if ((fScore.get(open[i]) ?? Infinity) < (fScore.get(open[bi]) ?? Infinity)) bi = i;
    const cur = open.splice(bi, 1)[0];
    if (cur === to) {
      const path = [cur]; let c = cur;
      while (came.has(c)) { c = came.get(c)!; path.unshift(c); }
      if (pathCache.size > 600) pathCache.clear();
      pathCache.set(key, path);
      return path;
    }
    closed.add(cur);
    for (const e of GRAPH[cur].edges) {
      if (closed.has(e.to)) continue;
      const g = (gScore.get(cur) ?? Infinity) + e.w;
      if (g < (gScore.get(e.to) ?? Infinity)) {
        came.set(e.to, cur); gScore.set(e.to, g); fScore.set(e.to, g + h(e.to));
        if (!open.includes(e.to)) open.push(e.to);
      }
    }
  }
  return [from, to];
}

// Ambient townsfolk: 4 per district, seeded looks/schedules, mid/far LOD only.
const AMBIENT_SPOTS: { district: string; archetypes: string[]; jobs: string[]; home: [number, number][]; work: [number, number][]; leisure: [number, number][]; shelter: [number, number] }[] = [
  { district: 'Trung Tâm Ánh Dương', archetypes: ['office', 'student', 'vendor', 'office'], jobs: ['Nhân viên văn phòng', 'Sinh viên', 'Chủ sạp báo', 'Kế toán'],
    home: [[-44, 48], [46, 54], [57, 3], [-40, 20.5]], work: [[1.8, 38.5], [-13.5, 48.5], [26.5, 39.5], [40, 20.5]],
    leisure: [[9.6, 34.5], [-9.6, 34.5], [0, 52.5], [10.8, 27]], shelter: [-24.5, 50] },
  { district: 'Phố Cũ Vĩnh An', archetypes: ['vendor', 'vendor', 'retiree', 'delivery'], jobs: ['Tiểu thương', 'Thợ may', 'Hưu trí', 'Người giao hàng'],
    home: [[-220, 20.5], [-170, 20.5], [-220, 45.5], [-155, 45.5]], work: [[-189, 55], [-206.8, 45.5], [-170, 66], [-145, 20.5]],
    leisure: [[-185, 58.5], [-198, 69.5], [-170, 45.5], [-206, 20.5]], shelter: [-189, 55] },
  { district: 'Vịnh Lam', archetypes: ['vendor', 'athlete', 'fisher', 'guide'], jobs: ['Chủ quán nước', 'Huấn luyện viên bơi', 'Ngư dân', 'Hướng dẫn viên biển'],
    home: [[160, 72], [190, 72], [242.5, 74], [272, 72]], work: [[196, 146], [225, 128], [238, 150], [218, 145]],
    leisure: [[218, 168], [198, 179], [260, 128], [175, 128]], shelter: [196, 146] }, // was in a tide pool
  { district: 'Cảng Đông Thành', archetypes: ['port', 'port', 'office', 'delivery'], jobs: ['Công nhân cảng', 'Kiểm hàng', 'Điều phối viên', 'Tài xế container'],
    home: [[192, -53.5], [214, -50], [238, -50], [262, -50]], work: [[205, -52], [225, -56.5], [205, -69.5], [252, -69.5]], // home off dock, work off forklift
    leisure: [[218, 72], [205, 88], [250, -56.5], [185, -56.5]], shelter: [214, -52] },
  { district: 'Đèo Hải Vân', archetypes: ['guide', 'vendor', 'guide', 'retiree'], jobs: ['Hướng dẫn viên đèo', 'Chủ trạm dừng', 'Kiểm lâm', 'Người giữ trạm'],
    home: [[1.2, -194.6], [-12, -191.2], [-24, -180], [20, -248]], work: [[-8, -262], [-42, -186], [-46, -240], [25.6, -244.8]],
    leisure: [[25.6, -244.8], [-8, -262], [1.2, -194.6], [-36, -209]], shelter: [1.2, -194.6] }, // off the pass road/tunnel mouth
  { district: 'Ngoại Ô An Bình', archetypes: ['farmer', 'vendor', 'farmer', 'retiree'], jobs: ['Nông dân', 'Tiểu thương chợ quê', 'Người làm vườn', 'Hưu trí'],
    home: [[-248, 154], [-249, 127], [-186, 124.5], [-225, 160]], work: [[-238, 146], [-228, 128], [-246, 126], [-210, 205]],
    leisure: [[-205, 214], [-225, 194], [-208, 128], [-190, 205]], shelter: [-238, 128] },
];
const AMBIENT_NAMES = ['Chị Hạnh', 'Anh Tuấn', 'Cô Mai', 'Chú Bình', 'Chị Thu', 'Anh Nam', 'Bà Tư', 'Chú Lộc',
  'Chị Ngọc', 'Anh Phong', 'Cô Duyên', 'Chú Sơn', 'Chị Trâm', 'Anh Khang', 'Bà Năm', 'Chú Hải',
  'Chị Vy Anh', 'Anh Đức Anh', 'Cô Phương', 'Chú Thắng', 'Chị Quỳnh', 'Anh Long', 'Bà Bảy', 'Chú Tâm'];
const AMBIENT_COLORS = ['#5a6b7a', '#7a4a3a', '#3f5a4a', '#6b5a6e', '#8a6d3b', '#44546b', '#7a3b4a', '#4a5d3a',
  '#8a6242', '#3e5a72', '#5d7a52', '#715a78', '#9a6238', '#5d6638', '#7f5539', '#5e503f',
  '#f0ead8', '#c94f42', '#e0a83c', '#3f7d8c', '#d97b8f', '#5a7dc9', '#7a9a4d', '#e6dcc8'];
function ambientDefs(): { def: NPCDef; anchors: AnchorSet; archetype: string }[] {
  const out: { def: NPCDef; anchors: AnchorSet; archetype: string }[] = [];
  AMBIENT_SPOTS.forEach((spot, di) => {
    for (let i = 0; i < 4; i++) {
      const idx = di * 4 + i;
      out.push({
        def: {
          id: `ambient-${idx}`, name: AMBIENT_NAMES[idx], job: spot.jobs[i], district: spot.district,
          home: spot.home[i], work: spot.work[i], leisure: spot.leisure[i],
          personality: 'người dân địa phương', color: AMBIENT_COLORS[idx % AMBIENT_COLORS.length],
          lines: [`${spot.district} dạo này đông vui hơn hẳn.`, 'Hai bạn cứ thong thả, thành phố này dễ thương lắm.'],
        },
        anchors: { home: spot.home[i], work: spot.work[i], leisure: spot.leisure[i], shelter: spot.shelter },
        archetype: spot.archetypes[i],
      });
    }
  });
  return out;
}

// Crowd layer: 60 extra townsfolk at hotspots (market/plaza/beach/port...),
// split into 3 density tiers gated by quality (vegetation factor):
// tier0 always, tier1 quality>=0.75 (Medium+), tier2 quality>=0.95 (High+).
// Inactive crowd is hidden and skipped in simulation, so Low stays smooth
// while High/Ultra streets feel alive. Anchors reuse placement-audited safe
// spots with small offsets; schedules/archetypes give cafe-sitting, exercise,
// fishing/work, sheltering in rain and going home at night for free.
const CROWD_SPOTS: { district: string; archetype: string; job: string; home: [number, number]; work: [number, number]; leisure: [number, number]; shelter: [number, number] }[] = [
  // Trung Tâm: plaza ring, cafe edge, fountain, bus-stop street
  { district: 'Trung Tâm Ánh Dương', archetype: 'student', job: 'Sinh viên', home: [-44, 48], work: [10.8, 27], leisure: [9.6, 34.5], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'office', job: 'Nhân viên văn phòng', home: [46, 54], work: [-9.6, 34.5], leisure: [0, 52.5], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'vendor', job: 'Chủ sạp báo', home: [57, 3], work: [26.5, 39.5], leisure: [-15.6, 34.2], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'retiree', job: 'Hưu trí', home: [-40, 20.5], work: [1.8, 38.5], leisure: [0, 44], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'delivery', job: 'Người giao hàng', home: [46, 54], work: [40, 20.5], leisure: [9.6, 34.5], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'student', job: 'Học sinh', home: [-44, 48], work: [-13.5, 48.5], leisure: [-9.6, 34.5], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'office', job: 'Kế toán', home: [57, 3], work: [18.6, 28.4], leisure: [0, 52.5], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'athlete', job: 'Người chạy bộ', home: [-40, 20.5], work: [-10.8, 27], leisure: [-19.6, 45.2], shelter: [-24.5, 50] },
  // Phố Cũ: market aisle, stalls, old street
  { district: 'Phố Cũ Vĩnh An', archetype: 'vendor', job: 'Tiểu thương', home: [-220, 20.5], work: [-185, 58.5], leisure: [-182, 58.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'vendor', job: 'Bán hàng chợ', home: [-170, 20.5], work: [-188, 58.5], leisure: [-185, 58.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'retiree', job: 'Hưu trí', home: [-220, 45.5], work: [-198, 69.5], leisure: [-185, 58.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'delivery', job: 'Người giao hàng', home: [-155, 45.5], work: [-145, 20.5], leisure: [-170, 45.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'vendor', job: 'Thợ may', home: [-220, 20.5], work: [-206.8, 45.5], leisure: [-206, 20.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'student', job: 'Học sinh', home: [-170, 20.5], work: [-170, 66], leisure: [-198, 69.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'office', job: 'Nhân viên', home: [-155, 45.5], work: [-189, 55], leisure: [-182, 58.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'retiree', job: 'Người đi chợ', home: [-220, 45.5], work: [-185, 58.5], leisure: [-188, 58.5], shelter: [-189, 55] },
  // Vịnh Lam: promenade, beach, fishing spots
  { district: 'Vịnh Lam', archetype: 'fisher', job: 'Ngư dân', home: [160, 72], work: [238, 150], leisure: [218, 168], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'athlete', job: 'Người tắm biển', home: [190, 72], work: [225, 128], leisure: [198, 179], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'vendor', job: 'Chủ quán nước', home: [242.5, 74], work: [196, 146], leisure: [218, 168], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'guide', job: 'Hướng dẫn viên biển', home: [272, 72], work: [218, 145], leisure: [260, 128], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'fisher', job: 'Người câu cá', home: [160, 72], work: [218, 168], leisure: [238, 176], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'student', job: 'Sinh viên', home: [190, 72], work: [205, 120], leisure: [175, 127.2], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'athlete', job: 'Huấn luyện viên bơi', home: [242.5, 74], work: [260, 128], leisure: [225, 127.2], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'vendor', job: 'Bán đồ biển', home: [272, 72], work: [175, 128], leisure: [198, 179], shelter: [196, 146] },
  // Cảng: walkway, yard edge, gate
  { district: 'Cảng Đông Thành', archetype: 'port', job: 'Công nhân cảng', home: [192, -53.5], work: [225, -56.5], leisure: [218, 72], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'port', job: 'Kiểm hàng', home: [214, -50], work: [205, -52], leisure: [205, 88], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'delivery', job: 'Tài xế container', home: [238, -50], work: [252, -69.5], leisure: [250, -56.5], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'office', job: 'Điều phối viên', home: [262, -50], work: [205, -69.5], leisure: [185, -56.5], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'port', job: 'Bốc xếp', home: [192, -53.5], work: [185, -56.5], leisure: [218, 72], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'port', job: 'Thợ máy cảng', home: [214, -50], work: [250, -56.5], leisure: [205, 88], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'delivery', job: 'Giao nhận cảng', home: [238, -50], work: [225, -56.5], leisure: [250, -56.5], shelter: [214, -52] },
  { district: 'Cảng Đông Thành', archetype: 'office', job: 'Nhân viên cảng', home: [262, -50], work: [205, -52], leisure: [185, -56.5], shelter: [214, -52] },
  // Đèo: rest station, viewpoint
  { district: 'Đèo Hải Vân', archetype: 'guide', job: 'Hướng dẫn viên đèo', home: [1.2, -194.6], work: [-8, -262], leisure: [25.6, -244.8], shelter: [1.2, -194.6] },
  { district: 'Đèo Hải Vân', archetype: 'vendor', job: 'Chủ trạm dừng', home: [-12, -191.2], work: [2.2, -193.8], leisure: [-36, -209], shelter: [1.2, -194.6] },
  { district: 'Đèo Hải Vân', archetype: 'guide', job: 'Kiểm lâm', home: [-24, -180], work: [-42, -186], leisure: [25.6, -244.8], shelter: [1.2, -194.6] },
  { district: 'Đèo Hải Vân', archetype: 'retiree', job: 'Người giữ trạm', home: [20, -248], work: [25.6, -244.8], leisure: [-8, -262], shelter: [1.2, -194.6] },
  { district: 'Đèo Hải Vân', archetype: 'athlete', job: 'Người leo đèo', home: [-12, -191.2], work: [-36, -209], leisure: [1.2, -194.6], shelter: [1.2, -194.6] },
  { district: 'Đèo Hải Vân', archetype: 'guide', job: 'Hướng dẫn viên', home: [1.2, -194.6], work: [-46, -240], leisure: [25.6, -244.8], shelter: [1.2, -194.6] },
  // Ngoại Ô: village market, fields, pond
  { district: 'Ngoại Ô An Bình', archetype: 'farmer', job: 'Nông dân', home: [-248, 154], work: [-238, 146], leisure: [-205, 214], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'vendor', job: 'Tiểu thương chợ quê', home: [-249, 127], work: [-228, 128], leisure: [-208, 128], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'farmer', job: 'Người làm vườn', home: [-186, 124.5], work: [-246, 126], leisure: [-225, 194], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'retiree', job: 'Hưu trí', home: [-225, 160], work: [-210, 205], leisure: [-190, 205], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'farmer', job: 'Nông dân', home: [-248, 154], work: [-210, 205], leisure: [-225, 194], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'vendor', job: 'Bán rau chợ quê', home: [-249, 127], work: [-238, 146], leisure: [-205, 214], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'student', job: 'Học sinh', home: [-186, 124.5], work: [-228, 128], leisure: [-208, 128], shelter: [-238, 128] },
  { district: 'Ngoại Ô An Bình', archetype: 'farmer', job: 'Người chăn nuôi', home: [-225, 160], work: [-246, 126], leisure: [-190, 205], shelter: [-238, 128] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'vendor', job: 'Bán hoa quảng trường', home: [46, 54], work: [0, 52.5], leisure: [9.6, 34.5], shelter: [-24.5, 50] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'vendor', job: 'Bán bánh chợ', home: [-170, 20.5], work: [-182, 58.5], leisure: [-185, 58.5], shelter: [-189, 55] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'student', job: 'Khách cafe', home: [-44, 48], work: [9.6, 34.5], leisure: [-14.6, 45.6], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'office', job: 'Khách cafe', home: [46, 54], work: [-9.6, 34.5], leisure: [-5.4, 42.2], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'student', job: 'Người dạo quảng trường', home: [57, 3], work: [10.8, 27], leisure: [9.1, 44], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'retiree', job: 'Người tập thể dục', home: [-40, 20.5], work: [-10.8, 27], leisure: [17.1, 39], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'office', job: 'Người chờ xe', home: [46, 54], work: [0, 52.5], leisure: [24.2, 42.6], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'vendor', job: 'Bán nước quảng trường', home: [-44, 48], work: [1.8, 38.5], leisure: [-26.8, 41.2], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'student', job: 'Khách cafe', home: [57, 3], work: [26.5, 39.5], leisure: [14.9, 39], shelter: [-24.5, 50] },
  { district: 'Trung Tâm Ánh Dương', archetype: 'athlete', job: 'Người chạy bộ', home: [-40, 20.5], work: [17.5, 29.5], leisure: [17.5, 29.5], shelter: [-24.5, 50] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'vendor', job: 'Khách chợ', home: [-220, 20.5], work: [-185, 58.5], leisure: [-185, 58.5], shelter: [-189, 55] },
  { district: 'Phố Cũ Vĩnh An', archetype: 'retiree', job: 'Khách chợ', home: [-170, 20.5], work: [-182, 58.5], leisure: [-182, 58.5], shelter: [-189, 55] },
  { district: 'Vịnh Lam', archetype: 'athlete', job: 'Khách biển', home: [190, 72], work: [225, 128], leisure: [225, 127.2], shelter: [196, 146] },
  { district: 'Vịnh Lam', archetype: 'fisher', job: 'Người câu cá', home: [160, 72], work: [218, 168], leisure: [218, 168], shelter: [196, 146] },
];
// Runtime total = 96 agents (12 named + 24 ambient + 60 crowd spots, tier-gated by quality).
const CROWD_NAMES = ['Chị Lan Anh', 'Anh Tuấn Anh', 'Cô Thu Hằng', 'Chú Văn Đức', 'Chị Mỹ Linh', 'Anh Quốc Bảo', 'Bà Ngọc', 'Chú Thành',
  'Chị Khánh Vy', 'Anh Minh Tuấn', 'Cô Hồng', 'Chú Phúc', 'Chị Thảo Nguyên', 'Anh Văn Nam', 'Bà Lệ', 'Chú Dũng',
  'Chị Phương Anh', 'Anh Hữu Phước', 'Cô Kim', 'Chú Quang', 'Chị Diễm', 'Anh Thanh Tùng', 'Bà Hoa', 'Chú Nghĩa',
  'Chị Bảo Châu', 'Anh Đức Huy', 'Cô Sen', 'Chú Tài', 'Chị Uyên', 'Anh Xuân Trường', 'Bà Mận', 'Chú Hậu',
  'Chị Quỳnh Anh', 'Anh Văn Hùng', 'Cô Đào', 'Chú Kiên', 'Chị Trúc', 'Anh Nhật Minh', 'Bà Cúc', 'Chú Lợi',
  'Chị Ngân', 'Anh Phú', 'Cô Xuân', 'Chú Thọ', 'Chị Hân', 'Anh Văn Sơn', 'Bà Thơm', 'Chú Bình An',
  'Cô Tuyết', 'Anh Hoàng Nam', 'Bà Sáu Nhỏ', 'Chú Văn Ba', 'Chị Mỹ Duyên', 'Anh Tấn Phát',
  'Cô Ngọc Anh', 'Chú Hữu Nghĩa', 'Chị Thanh Trúc', 'Anh Minh Khang', 'Bà Hai', 'Chú Sáu'];
const CROWD_COLORS = ['#e6dcc8', '#44546b', '#a85a4c', '#4d6b62', '#c9b18a', '#7a5a6e', '#5d7d84', '#8a6d3b',
  '#3f5a4a', '#b98a92', '#6b7f59', '#7a4a3a', '#d8d2c0', '#546a7c', '#9a6238', '#63484e',
  '#f0ead8', '#c94f42', '#e0a83c', '#3f7d8c', '#d97b8f'];
function crowdDefs(): { def: NPCDef; anchors: AnchorSet; archetype: string; tier: number }[] {
  return CROWD_SPOTS.map((spot, i) => ({
    def: {
      id: `crowd-${i}`, name: CROWD_NAMES[i % CROWD_NAMES.length], job: spot.job, district: spot.district,
      home: spot.home, work: spot.work, leisure: spot.leisure,
      personality: 'người dân địa phương', color: CROWD_COLORS[(i * 8 + 3) % CROWD_COLORS.length], // 8 coprime with 21: full cycle
      lines: [`${spot.district} hôm nay đông vui ghê.`, 'Hai bạn đi dạo vui nhé, chỗ này dễ thương lắm.'],
    },
    // Jitter around the hotspot so groups spread out instead of stacking
    // on one anchor point (which read as a single NPC in-frame).
    anchors: {
      home: spot.home,
      work: [spot.work[0] + Math.cos(i * 2.399) * (0.38 + (i % 4) * 0.2), spot.work[1] + Math.sin(i * 2.399) * (0.38 + (i % 4) * 0.2)],
      leisure: [spot.leisure[0] + Math.cos(i * 2.399 + 1.1) * (0.42 + (i % 5) * 0.18), spot.leisure[1] + Math.sin(i * 2.399 + 1.1) * (0.42 + (i % 5) * 0.18)],
      shelter: spot.shelter,
    },
    archetype: spot.archetype,
    tier: i === 59 ? 0 : i >= 48 ? (i % 3 === 2 ? 1 : 0) : (spot.district === 'Trung Tâm Ánh Dương' || spot.district === 'Phố Cũ Vĩnh An' || spot.district === 'Vịnh Lam') ? (i % 3 === 2 ? 1 : 0) : i % 3,
  }));
}

// Traffic corridors: centreline polylines turned into right-hand-traffic lane
// loops (forward lane + turnaround arc + return lane), so vehicles keep a
// lane, queue behind a leader by arc-length, and never teleport/U-turn
// through buildings at route ends.
type Corridor = { id: string; center: [number, number][]; limit: number; kinds: TrafficKind[]; count: number };
const CORRIDORS: Corridor[] = [
  { id: 'main', limit: 11, count: 12, kinds: ['motorbike', 'scooter', 'sedan', 'motorbike', 'hatchback', 'scooter', 'suv', 'delivery'],
    center: [[-185, 21], [-132, 20], [-102, 22], [-92, 36], [-84, 50], [-62, 56.5], [-30, 57], [0, 57], [34, 58], [58, 55], [74, 52], [90, 43], [108, 38], [132, 50], [150, 70], [180, 77]] }, // terminus west of the coast junction: arc at 205,82 sat on the coast lane apex
  { id: 'oldtown', limit: 7, count: 6, kinds: ['motorbike', 'scooter', 'motorbike', 'delivery'],
    center: [[-238, 21], [-206, 21], [-185, 21], [-155, 21], [-132, 20]] },
  { id: 'port', limit: 10, count: 8, kinds: ['delivery', 'sedan', 'motorbike', 'delivery', 'scooter'],
    center: [[108, 38], [92, 30], [84, 12], [84, -16], [80, -44], [56, -58], [32, -60], [24, -64], [42, -78], [80, -84], [125, -83.2], [180, -83.2], [235, -83.2], [268, -82]] }, // terminus south of the coast arc: shared arc at 272,-55 wedged both routes
  { id: 'coast', limit: 9, count: 9, kinds: ['scooter', 'motorbike', 'hatchback', 'sedan', 'motorbike', 'suv'],
    center: [[272, -55], [288, -54], [289, -30], [289, 20], [277, 46], [276, 68], [248, 76], [214, 78], [205, 82], [214, 100], [222, 112]] }, // turnaround at promenade parking, never on sand
  { id: 'rural', limit: 7, count: 3, kinds: ['motorbike', 'delivery'],
    center: [[-185, 35], [-189, 40], [-189.5, 52], [-194, 66], [-198, 80], [-206, 104], [-213, 140], [-215, 147], [-218, 160], [-222, 172], [-225, 194]] },
  { id: 'pass', limit: 8, count: 3, kinds: ['suv', 'motorbike'],
    center: [[-24, 12], [-29, -14], [-29, -34], [-24, -58], [-18, -80], [-18, -95], [-35, -178], [-58, -238], [-40, -256], [-8, -282]] },
  { id: 'north', limit: 8, count: 2, kinds: ['scooter'],
    center: [[-62, -48], [-56, -64], [-32, -66], [-8, -69], [10, -74], [28, -66], [48, -63], [62, -58]] },
];
type RouteDef = { id: string; limit: number; center: [number, number][]; lane: THREE.Vector3[]; cum: number[]; length: number;
  // Turnaround arc zones [entryS, exitS, centreX, centreZ]: the arc
  // crosses the opposing lane (and, at shared termini / through
  // streets, other corridors' lanes), so entry is a yield point.
  arcs: [number, number, number, number][] };
function buildRoute(c: Corridor): RouteDef {
  const laneOffset = 1.95; // was 2.3: lanes clipped building corners in the 6.5m gaps between ring towers
  const offsetSide = (pts: [number, number][], side: number): [number, number][] => pts.map((p, i) => {
    const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next[0] - prev[0], dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    // Right-hand traffic: right of heading (dx,dz) is (-dz,dx) in XZ.
    return [p[0] - dz * laneOffset * side, p[1] + dx * laneOffset * side] as [number, number];
  });
  const fwd = offsetSide(c.center, 1);
  const revCenter = [...c.center].reverse();
  const rev = offsetSide(revCenter, 1);
  const arc = (end: [number, number], from: [number, number], to: [number, number]): [number, number][] => {
    const pts: [number, number][] = [];
    const a0 = Math.atan2(from[1] - end[1], from[0] - end[0]);
    let a1 = Math.atan2(to[1] - end[1], to[0] - end[0]);
    while (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
    while (a1 - a0 < -Math.PI) a1 += Math.PI * 2;
    for (let i = 1; i < 4; i++) {
      const a = a0 + (a1 - a0) * (i / 4);
      pts.push([end[0] + Math.cos(a) * laneOffset, end[1] + Math.sin(a) * laneOffset]);
    }
    return pts;
  };
  const loopPts: [number, number][] = [
    ...fwd,
    ...arc(c.center[c.center.length - 1], fwd[fwd.length - 1], rev[0]),
    ...rev,
    ...arc(c.center[0], rev[rev.length - 1], fwd[0]),
  ];
  const lane = loopPts.map(p => new THREE.Vector3(p[0], 0, p[1]));
  const cum = [0];
  for (let i = 1; i <= lane.length; i++) {
    const a = lane[i - 1], b = lane[i % lane.length];
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const n = c.center.length, length = cum[cum.length - 1];
  // Loop layout: fwd[0..n-1], arc[n..n+2], rev[n+3..2n+2], arc[2n+3..2n+5].
  const arcs: RouteDef['arcs'] = [
    [cum[n - 1], cum[n + 3], c.center[n - 1][0], c.center[n - 1][1]],
    [cum[2 * n + 2], length, c.center[0][0], c.center[0][1]],
  ];
  return { id: c.id, limit: c.limit, center: c.center, lane, cum, length, arcs };
}
const ROUTES = CORRIDORS.map(buildRoute);
const TRAFFIC_SEGMENTS = (() => {
  const out: number[] = [];
  for (const route of ROUTES) for (let i = 0; i < route.center.length - 1; i++) {
    const [ax, az] = route.center[i], [bx, bz] = route.center[i + 1];
    const dx = bx - ax, dz = bz - az;
    out.push(ax, az, dx, dz, dx * dx + dz * dz || 1,
      Math.min(ax, bx), Math.max(ax, bx), Math.min(az, bz), Math.max(az, bz));
  }
  return new Float64Array(out);
})();
function routePoint(route: RouteDef, s: number, out: THREE.Vector3, dirOut?: THREE.Vector3): number {
  const len = route.length;
  let ss = ((s % len) + len) % len;
  let lo = 0, hi = route.cum.length - 1;
  while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (route.cum[mid] <= ss) lo = mid; else hi = mid; }
  const a = route.lane[lo % route.lane.length], b = route.lane[(lo + 1) % route.lane.length];
  const segLen = Math.max(0.001, route.cum[lo + 1] - route.cum[lo]);
  const t = THREE.MathUtils.clamp((ss - route.cum[lo]) / segLen, 0, 1);
  out.set(a.x + (b.x - a.x) * t, 0, a.z + (b.z - a.z) * t);
  if (dirOut) dirOut.set((b.x - a.x) / segLen, 0, (b.z - a.z) / segLen);
  return lo % route.lane.length;
}
const VEHICLE_SIZE: Record<TrafficKind, { length: number; width: number; accel: number; brake: number; cruise: number }> = {
  motorbike: { length: 2.0, width: 0.8, accel: 3.4, brake: 5.5, cruise: 1.0 },
  scooter: { length: 1.9, width: 0.8, accel: 2.8, brake: 5.0, cruise: 0.92 },
  sedan: { length: 4.65, width: 1.85, accel: 2.6, brake: 5.2, cruise: 1.05 },
  hatchback: { length: 4.05, width: 1.78, accel: 2.7, brake: 5.2, cruise: 1.0 },
  suv: { length: 4.8, width: 1.98, accel: 2.3, brake: 4.8, cruise: 0.98 },
  delivery: { length: 4.7, width: 1.95, accel: 2.0, brake: 4.4, cruise: 0.86 },
};
// Footprint circumradius per kind: pair broadphase reach without
// running SAT (or trig) on vehicles that cannot possibly touch.
const VEHICLE_RAD: Record<TrafficKind, number> = Object.fromEntries(
  Object.entries(VEHICLE_SIZE).map(([k, v]) =>
    [k, Math.hypot(v.length / 2, v.width / 2)])) as Record<TrafficKind, number>;
// Signalised junctions on the main road (visual heads at (±20, 53.5) in
// city.ts; the carriageway centreline is z=57 there). These used to sit at
// z=12, where no corridor runs, so no vehicle ever stopped for a light.
// Both junctions share one phase: they are 40 m apart on the same EW road,
// and opposing phases made a platoon that cleared the first on green
// arrive at the second on red almost every cycle.
const LIGHTS = [
  { x: -20, z: 57, group: 0 }, { x: 20, z: 57, group: 0 },
];
export type LightState = 'green' | 'amber' | 'red';
export function trafficLightState(group: number, simTime: number): LightState {
  const cycle = 36, t = ((simTime + group * 18) % cycle + cycle) % cycle;
  if (t < 15) return 'green';
  if (t < 18) return 'amber';
  return 'red'; // includes 2s all-red before the other group turns green
}
export function rainLevel(weather: string): number {
  if (weather.includes('bão')) return 2;
  if (weather.includes('mưa lớn')) return 1.5;
  if (weather.includes('mưa')) return 1;
  return 0;
}
/** Active traffic target: rush-hour peaks, quiet nights, fewer vehicles in rain. */
export function trafficTargetFor(time: number, weather: string, quality = 1): number {
  const hourCurve: [number, number][] = [[0, 5], [4.5, 4], [5.5, 8], [7, 17], [8, 25], [9.5, 19], [11.5, 16],
    [13.5, 17], [16, 20], [17.5, 27], [19, 21], [20.5, 15], [22, 9], [23.5, 6], [24, 5]];
  const t = ((time % 24) + 24) % 24;
  let base = 12;
  for (let i = 0; i < hourCurve.length - 1; i++) {
    const [t0, v0] = hourCurve[i], [t1, v1] = hourCurve[i + 1];
    if (t >= t0 && t <= t1) { base = v0 + (v1 - v0) * ((t - t0) / Math.max(0.001, t1 - t0)); break; }
  }
  const rain = rainLevel(weather);
  const weatherFactor = rain >= 2 ? 0.45 : rain >= 1.5 ? 0.68 : rain > 0 ? 0.84 : 1;
  const qualityFactor = THREE.MathUtils.clamp(0.35 + 0.75 * quality, 0.5, 1.35);
  return Math.round(THREE.MathUtils.clamp(base * weatherFactor * qualityFactor, 3, 40));
}

export type NPCAgent = {
  def: NPCDef; char: LightNPC; target: THREE.Vector3; state: string; timer: number; speed: number;
  important: boolean; ambient: boolean; archetype: string; anchors: AnchorSet; memory: NPCMemory;
  path: THREE.Vector3[]; pathIdx: number; activity: string; anim: string;
};
type AgentInternal = NPCAgent & {
  rng: () => number; baseLines: string[]; destKey: string; pendingDest: { at: [number, number]; state: string; anim: string } | null;
  faceYaw: number; reactTimer: number; reactKind: string; avoid: THREE.Vector3; greetCooldown: number;
  talkCooldown: number; nearMissCooldown: number; hornCooldown: number; simAcc: number; animAcc: number;
  framePhase: number; decisionTimer: number; arrived: boolean; homeHidden: boolean; pendingLine: string; pendingScore: number;
  scheduleOffset: number; lastState: string; crowdTier: number;
  heroSlot: number; curAnim: string; curSpeed: number; seatIdx: number; floorY: number;
  crimeKind: '' | 'owner' | 'witness'; crimeTimer: number; crimeTarget: THREE.Vector3;
  stuckT: number; stuckX: number; stuckZ: number; wpT: number; wpDist: number; wpIdx: number;
  velSm: number; pitchSm: number; prevFloorY: number;
};
export type TrafficAgent = {
  id: string;
  veh: LightVehicle; route: THREE.Vector3[]; idx: number; speed: number; wait: number;
  routeId: string; active: boolean; retiring: boolean; s: number; desired: number; braking: boolean;
  claimedUntil?: number;
};
export type StoppedTrafficInfo = {
  id: string; kind: TrafficKind; x: number; z: number; y: number; yaw: number;
  speed: number; color: string; distance: number;
};
type TrafficInternal = TrafficAgent & {
  routeDef: RouteDef; lateral: number; lateralTarget: number; stuckTimer: number; hornTimer: number;
  hornYield: number; priority: number; visualAcc: number; creepTimer: number; floorY?: number;
  hx: number; hz: number; reverseTimer?: number; // cached heading sin/cos(yaw): dodge/crossing scans read it per agent
};

const EMPTY_ROUTE: TrafficInternal[] = [];
const _to = new THREE.Vector3(), _dir = new THREE.Vector3(), _tmp = new THREE.Vector3(), _tmp2 = new THREE.Vector3();
const _poseA = [0, 0, 0, 0], _poseB = [0, 0, 0, 0]; // LightNPC idle-pose scratch (no per-frame arrays)
const clamp = THREE.MathUtils.clamp;
function angleLerp(a: number, b: number, maxStep: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + clamp(d, -maxStep, maxStep);
}
function progressScore(p?: NPCProgress): number {
  if (!p) return 0;
  const completed = typeof p.completed === 'number' ? p.completed : (p.completed?.length ?? 0);
  return completed + (p.campaignMission ?? 0) * 3 + Math.max(0, (p.level ?? 1) - 1);
}
const PROGRESS_LINES: Record<string, string> = {
  'co-ba': 'Cô nghe hai đứa vừa làm xong một việc lớn trong phố. Ngồi xuống, cô đãi ổ bánh mì nóng nè.',
  'anh-hung': 'Nghe nói hai đứa vừa xử lý xong vụ khó đó. Xe cộ có trục trặc cứ ghé anh, đừng ngại.',
  'chu-tam': 'Biển cũng kể chuyện hai đứa đó. Làm được việc tốt thì sóng cũng hiền hơn.',
  'ba-sau': 'Bà nghe bà con khen hai đứa hoài. Vườn nhà bà lúc nào cũng mở cổng chờ.',
  'duc': 'Dân trên đèo đang đồn hai đứa vừa qua được đoạn khó nhất. Giỏi lắm!',
  'ong-phat': 'Bản đồ cũ vừa hiện thêm một nét. Hai đứa đang đi đúng hướng rồi đó.',
  'chi-lan': 'Chợ mình nghe hết rồi đó. Hai đứa làm được việc tốt, cả hẻm mừng cho hai đứa.',
  'mai': 'Mình nghe chuyện hai đứa rồi. Khoảnh khắc đẹp vậy phải chụp lại mới được.',
  'khoa': 'Nghe nói hai đứa vừa xử lý xong việc khó đó. Cần giao hàng gấp cứ gọi mình.',
  'ong-tu': 'Cảng cũng nghe tin hai đứa rồi. Kho của ông luôn mở khi bà con cần.',
  'linh': 'Cả quảng trường đang kể chuyện hai đứa đó. Ngầu thật sự luôn!',
  'vy': 'Nghe nói hai đứa vừa qua được thử thách khó. Lái vậy mới đáng đua với mình!',
};

// Real seats in city.ts: [x, z, facingYaw, seatTopY, backOffset].
// 'sit' anim is only used on one of these — sitting in mid-air / inside a
// planter was a gate failure. Seat heights are the actual furniture tops
// (bench 0.565, cafe chair 0.485, market stool 0.285, banyan stone 0.84);
// the sit pose rests the pelvis on seatTopY instead of a fixed drop.
// Plaza benches are radial spokes (length along the radius, backrest on
// the tangent), so sitters face along the ring (yaw=-a) — the old yaw
// faced the fountain and sat people sideways across the bench.
type Seat = [number, number, number, number, number];
const SEATS: Seat[] = [];
for (let i = 0; i < 8; i++) { const a = (i + .5) / 8 * Math.PI * 2;
  SEATS.push([Math.cos(a) * 13, 24 + Math.sin(a) * 13, -a, 0.565, 0.10]); }
for (const x of [-24, -16, -8, 8, 16, 24]) for (const z of [39, 44]) {
  if ((x + 24) / 8 % 2 === 0 && z === 44) continue; if ((x + 24) / 8 % 2 === 1 && z === 39) continue;
  SEATS.push([x - 1.12, z, Math.PI / 2, 0.485, 0.04], [x + 1.12, z, -Math.PI / 2, 0.485, 0.04]); }
SEATS.push([-188, 55, 0.4, 0.285, 0], [-186.8, 56.2, -0.6, 0.285, 0], [-182, 55, 2.6, 0.285, 0]);
for (let x = 154; x <= 266; x += 16) SEATS.push([x + 6, 129.6, 0, 0.565, 0.10]);
for (const x of [166, 254]) SEATS.push([x - 1.7, 115.4, Math.PI, 0.565, 0.10], [x + 1.7, 115.4, Math.PI, 0.565, 0.10]);
SEATS.push([-2, -196, 0.4, 0.565, 0.10], [-12, -267.5, 0.25, 0.565, 0.10], [-1.5, -265.5, -0.3, 0.565, 0.10]);
for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2;
  SEATS.push([-205 + Math.cos(a) * 4.6, 222 + Math.sin(a) * 4.6, Math.atan2(Math.cos(a), Math.sin(a)), 0.84, 0.12]); }
const seatCache = new Map<string, Seat | null>();
function nearestSeat(x: number, z: number, maxD = 7): Seat | null {
  const key = `${Math.round(x * 2)},${Math.round(z * 2)},${maxD}`;
  const hit = seatCache.get(key);
  if (hit !== undefined) return hit;
  let best: Seat | null = null, bd = maxD;
  for (const st of SEATS) { const d = Math.hypot(st[0] - x, st[1] - z); if (d < bd) { bd = d; best = st; } }
  if (seatCache.size > 512) seatCache.clear();
  seatCache.set(key, best);
  return best;
}

// Furniture keep-outs (plaza / market / beach hotspots, mirroring city.ts
// bench/planter/cafe/stall placement): micro-strolls and direct walks used
// to end inside planters and cafe sets. Circles [x, z, r]; sitters on a
// claimed seat are exempt (their chair is inside the cafe circle).
const KEEPOUTS: [number, number, number][] = [[0, 24, 6.3]]; // fountain
for (let i = 0; i < 8; i++) { const a = (i + .5) / 8 * Math.PI * 2;
  KEEPOUTS.push([Math.cos(a) * 13, 24 + Math.sin(a) * 13, 1.02]); } // plaza benches
for (let i = 0; i < 14; i += 2) { const a = i / 14 * Math.PI * 2;
  KEEPOUTS.push([Math.cos(a) * 16.5, 24 + Math.sin(a) * 16.5, 0.98]); } // planter ring
for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + Math.PI / 8;
  KEEPOUTS.push([Math.cos(a) * 16.05, 24 + Math.sin(a) * 16.05, 0.92]); } // flower planters (r16.05: bench-end gap widened)
for (let i = 0; i < 7; i++) { if (i === 3) continue;
  KEEPOUTS.push([-24 + i * 8, 39 + (i % 2) * 5, 1.28]); } // cafe sets
KEEPOUTS.push([-20.5, 50.8, 1.95], [21, 50.8, 1.95]); // plaza stalls
for (const x of [-40, -30, -20, 20, 30, 40]) KEEPOUTS.push([x, 19.5, 0.92]);
for (const x of [-30, -10, 10, 30]) KEEPOUTS.push([x, 50.5, 0.88]);
for (let i = 0; i < 7; i++) KEEPOUTS.push([-214 + i * 10, 52, 1.95]); // market stalls
for (let x = 154; x <= 266; x += 16) KEEPOUTS.push([x + 6, 129.6, 1.02]); // beach benches
for (let i = 0; i < 8; i++) KEEPOUTS.push([156 + i * 15, 72, 0.92]); // beach planters
function pushOutOfFurniture(x: number, z: number): [number, number] {
  const out: [number, number] = [x, z];
  pushOutOfFurnitureInto(out);
  return out;
}
/** In-place twin for the per-agent update (no tuple allocation). */
function pushOutOfFurnitureInto(p: { x: number; z: number } | [number, number]) {
  let x = Array.isArray(p) ? p[0] : p.x, z = Array.isArray(p) ? p[1] : p.z;
  // Cheap district bbox reject: keep-outs only exist at the three hotspots.
  const near = (x > -52 && x < 52 && z > 2 && z < 62)
    || (x > -232 && x < -138 && z > 38 && z < 72)
    || (x > 140 && x < 285 && z > 58 && z < 142);
  if (!near) return;
  for (let i = 0; i < KEEPOUTS.length; i++) {
    const k = KEEPOUTS[i], cx = k[0], cz = k[1], r = k[2];
    const dx = x - cx, dz = z - cz, rr = r + 0.30, d2 = dx * dx + dz * dz;
    if (d2 < rr * rr && d2 > 1e-6) {
      const d = Math.sqrt(d2);
      x = cx + dx / d * rr; z = cz + dz / d * rr;
    }
  }
  if (Array.isArray(p)) { p[0] = x; p[1] = z; } else { p.x = x; p.z = z; }
}

// Read-only nav data for tests/collision-audit.test.ts (graph edges and
// traffic lanes must stay out of city colliders).
export const NPC_NAV_AUDIT = { graph: GRAPH, routes: ROUTES, keepouts: KEEPOUTS, seats: SEATS, anchors: NAMED_ANCHORS };

const HERO_REACT = ['wave', 'phone', 'idle'];
const HERO_WORK = ['idle', 'phone', 'idle', 'crouch', 'idle'];
const HERO_IDLE = ['idle', 'idle', 'phone', 'idle', 'idle', 'photo'];

export class NPCSystem {
  group = new THREE.Group();
  agents: NPCAgent[] = [];
  traffic: TrafficAgent[] = [];
  seed: number;
  private simTime = 0;
  private frame = 0;
  private lastTime = -1;
  private lastWeather = '';
  private lastPlayerPos = new THREE.Vector3(0, 0, 40);
  private playerVel = new THREE.Vector3();
  private playerInVehicle = false;
  private vehicleObstacles: readonly VehicleObstacle[] = [];
  private curRain = 0; private curPlayerSpeed = 0; // hoisted once per update (was per agent)
  private progress: NPCProgress = {};
  private lastHornAt = -1;
  private densityTimer = 0;
  private crowdTierMax = 2; // last quality tier gate from update(); nearest/horn/crime must not see gated (invisible) crowd
  private trafficTarget = 18;
  private pathBudget = 6;
  private routeLists = new Map<RouteDef, TrafficInternal[]>();
  // Foreground hero pool: nearest NPCs render with the SAME skinned GLB +
  // mocap clips as the player (silhouette/animation standard), tinted per
  // agent look. Mid/far keep LightNPC LODs. Pool cap by quality keeps
  // draw/tri budget; slots are gender-fixed so setAppearance is a retint.
  private heroPool: { char: Character; female: boolean; agent: AgentInternal | null; appKey?: string }[] = [];
  private heroCap = 0;
  private heroTimer = 0;
  private seatOwner: (string | null)[] = SEATS.map(() => null);
  // Real city colliders (set by Game after buildCitySteps). Without them
  // agents only respect the 3-hotspot KEEPOUTS circles and walk through
  // buildings/trees/props everywhere else (graph edges, direct <7m
  // walks, flee/separation/social pushes). Grid cell 24m, colliders
  // inserted into every cell their AABB touches, expanded by the agent
  // body radius: unexpanded, a collider ending just across a cell
  // boundary was absent from the agent's cell, so the body could stand
  // overlapped into it forever (476 sampled spots on the real city).
  private colliderGrid = new Map<number, Collider[]>();
  setColliders(colliders: Collider[]) {
    this.colliderGrid.clear();
    for (const c of colliders) {
      // Cache circumradius for overlap broadphase (life.ts reads it).
      (c as { rad?: number }).rad = Math.hypot(c.hw, c.hd);
      if (c.y1 <= 0.32) continue; // step-over height (podium/dock lips)
      const x0 = Math.floor((c.x - c.hw - 0.35) / 24), x1 = Math.floor((c.x + c.hw + 0.35) / 24);
      const z0 = Math.floor((c.z - c.hd - 0.35) / 24), z1 = Math.floor((c.z + c.hd + 0.35) / 24);
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
        const key = (gx + 64) * 256 + (gz + 64);
        let cell = this.colliderGrid.get(key);
        if (!cell) { cell = []; this.colliderGrid.set(key, cell); }
        cell.push(c);
      }
    }
    // Colliders arrive after the traffic pool is seeded: any active
    // vehicle seeded inside a building/another vehicle retires to the
    // checked density-spawn path instead of driving out through it.
    if (this.traffic.length) this.retireOverlappedTraffic();
  }
  /** Returns the floor Y at pos when pos was not moved (caller reuses it
   *  instead of a second surfaceHeight query), else -1. */
  private resolveAgentColliders(pos: THREE.Vector3, floorY: number): number {
    if (!this.colliderGrid.size) return -1;
    // Push-out can land across a cell boundary inside a collider the
    // first cell never listed: re-query at the resolved spot (bounded,
    // like Game.collide) instead of leaving the agent embedded there.
    let moved = false;
    for (let i = 0; i < 3; i++) {
      const key = (Math.floor(pos.x / 24) + 64) * 256 + (Math.floor(pos.z / 24) + 64);
      const cell = this.colliderGrid.get(key);
      if (!cell) break;
      // y = surface floor reachable from the current feet: colliders whose
      // top is below it (deck lips, the deck being stepped onto) do not
      // block, while a pier/quay body beside the agent still does.
      const y = surfaceHeight(pos.x, pos.z, floorY);
      if (!insideAnyCollider(pos.x, pos.z, 0.34, cell, y))
        return moved ? -1 : y; // moved: floor must be re-queried at the new spot
      resolveColliderPocket(pos, 0.34, cell, y);
      moved = true;
    }
    return -1;
  }
  /** Exact-footprint overlap count for a traffic vehicle at its current
   *  placed position: static colliders (3x3 grid cells — the footprint
   *  reaches past the centre cell), other active traffic, and external
   *  vehicle obstacles. Route placement alone never checked any of
   *  these, so lateral yields/creeps/spawns overlapped buildings and
   *  parked cars ("xe xuyên nhà, xuyên xe"). */
  private colliderScratch: Collider[] = [];
  /** Broadphase static candidates for the footprint at its placed pose.
   *  Only the grid cells the footprint actually reaches (usually 1,
   *  max 2x2): colliders are registered in every cell their AABB
   *  touches, so the old fixed 3x3 scan re-tested the same solids
   *  up to 9 times per query. Returns the shared scratch array. */
  private trafficStaticCandidates(t: TrafficInternal, margin = 0.03): Collider[] {
    const cand = this.colliderScratch;
    cand.length = 0;
    if (!this.colliderGrid.size) return cand;
    const pos = t.veh.group.position;
    const rad = VEHICLE_RAD[t.veh.kind] + margin * 1.42;
    const x0 = Math.floor((pos.x - rad) / 24), x1 = Math.floor((pos.x + rad) / 24);
    const z0 = Math.floor((pos.z - rad) / 24), z1 = Math.floor((pos.z + rad) / 24);
    for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
      const cell = this.colliderGrid.get((gx + 64) * 256 + (gz + 64));
      if (!cell) continue;
      for (const c of cell) {
        if (cand.includes(c)) continue; // registered in several cells
        const dx = c.x - pos.x, dz = c.z - pos.z;
        const reach = rad + ((c as { rad?: number }).rad ?? Math.hypot(c.hw, c.hd));
        if (dx * dx + dz * dz > reach * reach) continue;
        cand.push(c);
      }
    }
    return cand;
  }
  private trafficStaticOverlap(t: TrafficInternal, margin = 0.03): boolean {
    const cand = this.trafficStaticCandidates(t, margin);
    if (!cand.length) return false;
    const pos = t.veh.group.position;
    const size = VEHICLE_SIZE[t.veh.kind];
    return vehicleOverlapsColliders(pos.x, pos.z, t.veh.group.rotation.y,
      size.length, size.width, cand, t.floorY ?? pos.y, margin);
  }
  /** Static-hit flag from the most recent trafficOverlapCount, so
   *  callers needing both never pay for a second static scan. */
  private trafficStaticHit = false;
  /** Exact-footprint overlap count. `limit` early-exits as soon as
   *  the count exceeds it: most callers only compare against the
   *  pre-step count, so lateral/binary tries that fail stop at the
   *  first extra contact instead of scanning every vehicle. */
  private trafficOverlapCount(t: TrafficInternal, margin = 0.03,
    limit = Infinity): number {
    const pos = t.veh.group.position;
    const size = VEHICLE_SIZE[t.veh.kind];
    const yaw = t.veh.group.rotation.y;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rad = VEHICLE_RAD[t.veh.kind] + margin * 1.42;
    this.trafficStaticHit = this.trafficStaticOverlap(t, margin);
    let count = this.trafficStaticHit ? 1 : 0;
    if (count > limit) return count;
    // Physics floors, not smoothed visual y: on a bridge/ramp the
    // visual lag made a deck vehicle read as road-level (phantom
    // hard stop) or a ramp queue read as separated (drive-in).
    const myY = t.floorY ?? pos.y;
    for (const o of this.activeTraffic) {
      if (o === t) continue;
      const op = o.veh.group.position;
      const dx = op.x - pos.x, dz = op.z - pos.z;
      if (dx > 6 || dx < -6 || dz > 6 || dz < -6) continue;
      if (Math.abs((o.floorY ?? op.y) - myY) > 1.6) continue;
      const reach = rad + VEHICLE_RAD[o.veh.kind];
      if (dx * dx + dz * dz > reach * reach) continue;
      const oSize = VEHICLE_SIZE[o.veh.kind];
      // Full margin for traffic pairs too: the old -0.65 turnaround
      // graze allowance let bodies overlap up to 0.65m before contact
      // counted ("xuyên xe" at every arc crossing). A crossing arc
      // now hard-stops/yields like any other contact.
      if (vehiclePairOverlapsFwd(pos.x, pos.z, fx, fz,
        size.length, size.width,
        op.x, op.z, o.veh.group.rotation.y, oSize.length, oSize.width,
        margin) && ++count > limit)
        return count;
    }
    for (const o of this.vehicleObstacles) {
      const dx = o.x - pos.x, dz = o.z - pos.z;
      if (dx > 7 || dx < -7 || dz > 7 || dz < -7) continue;
      if (Math.abs(o.y - myY) > 1.6) continue;
      const reach = rad + Math.hypot(o.length / 2, o.width / 2);
      if (dx * dx + dz * dz > reach * reach) continue;
      if (vehiclePairOverlapsFwd(pos.x, pos.z, fx, fz,
        size.length, size.width,
        o.x, o.z, o.yaw, o.length, o.width, margin)
        && ++count > limit) return count;
    }
    return count;
  }
  /** Deepest exact-footprint penetration at the placed pose (<=0 clear),
   *  across statics, traffic pairs and external obstacles. The hard stop
   *  used to compare only contact COUNT before/after a step: a vehicle
   *  already overlapped (seeded in, rammed, spawned at a junction) kept
   *  count 1 while driving the whole length of a building or through
   *  another vehicle ("xuyên nhà, xuyên xe"). Depth is the invariant:
   *  an overlapped vehicle may only move where depth does not grow.
   *  Only computed when a contact already exists or a lateral shift is
   *  being swept — never on the clear-path hot loop. */
  private trafficPenetration(t: TrafficInternal, margin = 0.03): number {
    const pos = t.veh.group.position;
    const size = VEHICLE_SIZE[t.veh.kind];
    const yaw = t.veh.group.rotation.y;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const hl = size.length / 2 + margin, hw = size.width / 2 + margin;
    const myY = t.floorY ?? pos.y;
    let best = 0;
    const pairDepth = (ox: number, oz: number, oyaw: number,
      olen: number, owid: number) => {
      const ofx = Math.sin(oyaw), ofz = Math.cos(oyaw);
      const dx = pos.x - ox, dz = pos.z - oz;
      let depth = Infinity;
      for (let ai = 0; ai < 4; ai++) {
        const ax = ai === 0 ? fx : ai === 1 ? -fz : ai === 2 ? ofx : -ofz;
        const az = ai === 0 ? fz : ai === 1 ? fx : ai === 2 ? ofz : ofx;
        const ra = hl * Math.abs(ax * fx + az * fz)
          + hw * Math.abs(ax * -fz + az * fx);
        const rb = (olen / 2) * Math.abs(ax * ofx + az * ofz)
          + (owid / 2) * Math.abs(ax * -ofz + az * ofx);
        const overlap = ra + rb - Math.abs(dx * ax + dz * az);
        if (overlap <= 0) return;
        if (overlap < depth) depth = overlap;
      }
      if (depth > best) best = depth;
    };
    for (const c of this.trafficStaticCandidates(t, margin)) {
      if (myY > c.y1 || myY + 1.7 <= c.y0) continue;
      const dx = pos.x - c.x, dz = pos.z - c.z;
      if (c.r !== undefined) {
        const cu = -(dx * fx + dz * fz), cv = dx * fz - dz * fx;
        const pu = Math.max(-hl, Math.min(hl, cu));
        const pv = Math.max(-hw, Math.min(hw, cv));
        const du = cu - pu, dv = cv - pv, d2 = du * du + dv * dv;
        const pen = d2 > 1e-9 ? c.r - Math.sqrt(d2)
          : Math.min(hl + c.r - Math.abs(cu), hw + c.r - Math.abs(cv));
        if (pen > best) best = pen;
        continue;
      }
      const cux = c.obb ? c.obb.ux : 1, cuz = c.obb ? c.obb.uz : 0;
      const chl = c.obb ? c.obb.hl : c.hw, chw = c.obb ? c.obb.hw : c.hd;
      let depth = Infinity, clear = false;
      for (let ai = 0; ai < 4; ai++) {
        const ax = ai === 0 ? fx : ai === 1 ? -fz : ai === 2 ? cux : -cuz;
        const az = ai === 0 ? fz : ai === 1 ? fx : ai === 2 ? cuz : cux;
        const ra = hl * Math.abs(ax * fx + az * fz)
          + hw * Math.abs(ax * -fz + az * fx);
        const rb = chl * Math.abs(ax * cux + az * cuz)
          + chw * Math.abs(ax * -cuz + az * cux);
        const overlap = ra + rb - Math.abs(dx * ax + dz * az);
        if (overlap <= 0) { clear = true; break; }
        if (overlap < depth) depth = overlap;
      }
      if (!clear && depth > best) best = depth;
    }
    const rad = VEHICLE_RAD[t.veh.kind] + margin * 1.42;
    for (const o of this.activeTraffic) {
      if (o === t) continue;
      const op = o.veh.group.position;
      const dx = op.x - pos.x, dz = op.z - pos.z;
      if (dx > 6 || dx < -6 || dz > 6 || dz < -6) continue;
      if (Math.abs((o.floorY ?? op.y) - myY) > 1.6) continue;
      const reach = rad + VEHICLE_RAD[o.veh.kind];
      if (dx * dx + dz * dz > reach * reach) continue;
      const oSize = VEHICLE_SIZE[o.veh.kind];
      pairDepth(op.x, op.z, o.veh.group.rotation.y, oSize.length, oSize.width);
    }
    for (const o of this.vehicleObstacles) {
      const dx = o.x - pos.x, dz = o.z - pos.z;
      if (dx > 7 || dx < -7 || dz > 7 || dz < -7) continue;
      if (Math.abs(o.y - myY) > 1.6) continue;
      const reach = rad + Math.hypot(o.length / 2, o.width / 2);
      if (dx * dx + dz * dz > reach * reach) continue;
      pairDepth(o.x, o.z, o.yaw, o.length, o.width);
    }
    return best;
  }
  /** Instant lateral shift candidate (static-avoid / deadlock / reverse
   *  escape), swept in <=0.3m increments: endpoint-only checks let a
   *  narrow vehicle pop clean through a roadside tree / bike flank
   *  between the two clear poses. Intermediate poses may not exceed
   *  the worse of the pre-step and candidate contact count/depth —
   *  shifting AWAY from the contact that triggered the try only ever
   *  reduces depth along the way, crossing a second body spikes it.
   *  Leaves the vehicle at the shifted pose; caller restores on reject.
   *  Returns the endpoint overlap count (prevCount+1 when swept-blocked). */
  private trafficLateralTry(t: TrafficInternal, off: number, prevYaw: number,
    dt: number, prevCount: number, prevDepth: number,
    candCount: number, candDepth: number): number {
    const baseLateral = t.lateral;
    const maxCount = Math.max(prevCount, candCount);
    const maxDepth = Math.max(prevDepth, candDepth) + 0.02;
    const steps = Math.max(1, Math.ceil(Math.abs(off) / 0.3));
    for (let i = 1; i <= steps; i++) {
      t.lateral = baseLateral + off * i / steps;
      this.placeVehicle(t, dt);
      t.veh.group.rotation.y = prevYaw + clamp(
        ((t.veh.group.rotation.y - prevYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI,
        -dt * 1.15, dt * 1.15);
      const n = this.trafficOverlapCount(t, 0.03,
        i === steps ? prevCount : maxCount);
      if (i === steps) {
        if (n > prevCount) return n;
        if (prevCount > 0 && this.trafficPenetration(t) > prevDepth + 0.0015)
          return prevCount + 1;
        return n;
      }
      if (n > maxCount) return prevCount + 1;
      if (n > 0 && this.trafficPenetration(t) > maxDepth)
        return prevCount + 1;
    }
    return prevCount + 1; // unreachable: steps >= 1
  }
  /** Retire active traffic that starts overlapped (initial seeding,
   *  setSeed teleport, colliders arriving after build): density
   *  management respawns it far from the player through the checked
   *  spawn path instead of it driving out through the other body.
   *  Deterministic in pool order (setSeed must match across clients):
   *  the first vehicle of an overlapping set keeps its spot. */
  private retireOverlappedTraffic() {
    const kept: TrafficInternal[] = [];
    for (const t of this.traffic as TrafficInternal[]) {
      if (!t.active) continue;
      this.activeTraffic = kept;
      if (this.trafficOverlapCount(t, 0, 0) > 0) {
        t.active = false; t.retiring = false; t.veh.speed = 0;
        t.veh.group.visible = false;
      } else kept.push(t);
    }
    this.activeTraffic = kept;
  }
  /** Is the corridor directly behind this traffic vehicle clear
   *  enough to reverse into? Deadlock reverse used to back up blind:
   *  into the queued follower, a parked/player car, or a pedestrian
   *  standing at the rear bumper. Statics behind are covered by the
   *  hard overlap stop on the reverse step itself. */
  private trafficRearClear(t: TrafficInternal, playerPos: THREE.Vector3): boolean {
    const pos = t.veh.group.position;
    const size = VEHICLE_SIZE[t.veh.kind];
    const yaw = t.veh.group.rotation.y;
    const hx = Math.sin(yaw), hz = Math.cos(yaw);
    const blocked = (ox: number, oz: number, olen: number, owid: number,
      gapMin: number) => {
      const dx = ox - pos.x, dz = oz - pos.z;
      const behind = -(dx * hx + dz * hz) - (size.length + olen) / 2;
      const lateral = Math.abs(dx * hz - dz * hx);
      return behind > -0.5 && behind < gapMin
        && lateral < (size.width + owid) / 2 + 0.3;
    };
    // Broadphase: a blocker must sit within ~5.4m centre distance
    // (half lengths + gap), so far vehicles/agents never reach the
    // corridor math. Agent cells scanned only where the rear
    // corridor can reach (pos +-4m, usually one 26m cell).
    for (const o of this.activeTraffic) {
      if (o === t) continue;
      const op = o.veh.group.position;
      const dx = op.x - pos.x, dz = op.z - pos.z;
      if (dx > 6 || dx < -6 || dz > 6 || dz < -6) continue;
      if (Math.abs(op.y - pos.y) > 1.6) continue;
      const oSize = VEHICLE_SIZE[o.veh.kind];
      if (blocked(op.x, op.z, oSize.length, oSize.width, 0.55)) return false;
    }
    for (const o of this.vehicleObstacles) {
      const dx = o.x - pos.x, dz = o.z - pos.z;
      if (dx > 7 || dx < -7 || dz > 7 || dz < -7) continue;
      if (Math.abs(o.y - pos.y) > 1.6) continue;
      if (blocked(o.x, o.z, o.length, o.width, 0.55)) return false;
    }
    if (Math.abs(playerPos.y - pos.y) <= 1.6
      && blocked(playerPos.x, playerPos.z, 0.9, 0.9, 0.8)) return false;
    const x0 = Math.floor((pos.x - 4) / 26), x1 = Math.floor((pos.x + 4) / 26);
    const z0 = Math.floor((pos.z - 4) / 26), z1 = Math.floor((pos.z + 4) / 26);
    for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
      const cell = this.agentGrid.get((gx + 64) * 128 + (gz + 64));
      if (!cell) continue;
      for (const a of cell) {
        const ap = a.char.group.position;
        const dx = ap.x - pos.x, dz = ap.z - pos.z;
        if (dx > 5 || dx < -5 || dz > 5 || dz < -5) continue;
        if (Math.abs(ap.y - pos.y) > 1.6) continue;
        if (blocked(ap.x, ap.z, 0.7, 0.7, 0.8)) return false;
      }
    }
    return true;
  }
  // Reused per-update working lists (no per-frame filter/map allocation):
  // active traffic for dodge/crossing scans, agents near the player for
  // separation/social, and a 26m grid of agents for traffic obstacle scans.
  private activeTraffic: TrafficInternal[] = [];
  private nearAgents: AgentInternal[] = [];
  private agentGrid = new Map<number, AgentInternal[]>();

  built = false;
  constructor(seed = 20261217, defer = false) {
    this.seed = seed;
    if (!defer) this.build();
  }
  /** Build agents/traffic once. Game defers this past menu/intro paint
   *  and drives buildSteps() in time-budgeted slices; build() is the
   *  synchronous wrapper for tests/headless. */
  build() {
    const it = this.buildSteps();
    let r = it.next();
    while (!r.done) r = it.next();
  }
  *buildSteps(): Generator<string, void, void> {
    if (this.built) return;
    this.built = true;
    let sliceT = performance.now();
    const ck = function* () {
      if (performance.now() - sliceT > 6) { yield 'npcs'; sliceT = performance.now(); }
    };
    const seed = this.seed;
    const addAgent = (def: NPCDef, anchors: AnchorSet, archetype: string, ambient: boolean, idx: number, crowdTier = -1) => {
      const char = new LightNPC(def, idx, { detail: ambient ? 'ambient' : 'full', seed });
      const spawnAt = crowdTier >= 0 ? anchors.leisure : anchors.work;
      const spawnY = surfaceHeight(spawnAt[0], spawnAt[1]);
      char.group.position.set(spawnAt[0], spawnY, spawnAt[1]);
      this.group.add(char.group);
      const rng = rngFrom(hashSeed(seed, def.id, 'behaviour'));
      const agent: AgentInternal = {
        def: { ...def, lines: [...def.lines] }, char,
        target: new THREE.Vector3(anchors.work[0], 0, anchors.work[1]),
        state: 'work', timer: rng() * 6, speed: 1.22 + rng() * 0.42,
        important: !!def.important, ambient, archetype, anchors,
        memory: { talks: 0, greetings: 0, nearMisses: 0, hornScares: 0, shelterRuns: 0,
          lastTalkAt: -999, lastSeenAt: -999, lastProgress: 0, familiarity: 0, topics: [] },
        path: [], pathIdx: 0, activity: 'work', anim: 'work',
        rng, baseLines: [...def.lines], destKey: '', pendingDest: null,
        faceYaw: rng() * Math.PI * 2, reactTimer: 0, reactKind: '', avoid: new THREE.Vector3(),
        greetCooldown: rng() * 10, talkCooldown: 0, nearMissCooldown: 0, hornCooldown: 0,
        simAcc: -((idx * 7) % 11) * 0.031, animAcc: 0, framePhase: idx % 3, decisionTimer: rng() * 0.5, // staggered far-chunk phase: no synchronized burst frame
        arrived: true, homeHidden: false, pendingLine: '', pendingScore: -1,
        scheduleOffset: (rng() - 0.5) * (def.important ? 0.35 : 0.9), lastState: 'work', crowdTier,
        heroSlot: -1, curAnim: 'idle', curSpeed: 0, seatIdx: -1,
        crimeKind: '', crimeTimer: 0, crimeTarget: new THREE.Vector3(), floorY: spawnY,
        stuckT: 0, stuckX: spawnAt[0], stuckZ: spawnAt[1], wpT: 0, wpDist: Infinity, wpIdx: -1,
        velSm: 0, pitchSm: 0, prevFloorY: spawnY,
      };
      char.group.rotation.y = agent.faceYaw;
      this.agents.push(agent);
    };
    for (let i = 0; i < NPCS.length; i++) {
      addAgent(NPCS[i], NAMED_ANCHORS[NPCS[i].id], NAMED_ARCHETYPE[NPCS[i].id] ?? 'office', false, i);
      yield* ck();
    }
    const ambient = ambientDefs();
    for (let i = 0; i < ambient.length; i++) {
      addAgent(ambient[i].def, ambient[i].anchors, ambient[i].archetype, true, NPCS.length + i);
      yield* ck();
    }
    const crowd = crowdDefs();
    for (let i = 0; i < crowd.length; i++) {
      addAgent(crowd[i].def, crowd[i].anchors, crowd[i].archetype, true, NPCS.length + 24 + i, crowd[i].tier);
      yield* ck();
    }

    // Traffic pool: 43 vehicles across 7 corridors. Only a density-managed
    // subset is active; the rest wait hidden and spawn far from the player.
    let vehIdx = 0;
    for (let ci = 0; ci < CORRIDORS.length; ci++) { const corridor = CORRIDORS[ci];
      const routeDef = ROUTES[ci];
      for (let i = 0; i < corridor.count; i++) {
        const kind = corridor.kinds[i % corridor.kinds.length];
        const veh = new LightVehicle(kind, vehIdx);
        const rng = rngFrom(hashSeed(seed, 'traffic', corridor.id, i));
        const s = routeDef.length * ((i + 0.5) / corridor.count) + (rng() - 0.5) * 18;
        const t: TrafficInternal = {
          id: 'traffic-' + vehIdx,
          veh, route: routeDef.lane, idx: 0, speed: corridor.limit * VEHICLE_SIZE[kind].cruise * (0.88 + rng() * 0.2),
          wait: 0, routeId: corridor.id, active: vehIdx < 18, retiring: false, s,
          desired: 0, braking: false, routeDef, lateral: kind === 'motorbike' || kind === 'scooter' ? 0.55 : 0,
          lateralTarget: kind === 'motorbike' || kind === 'scooter' ? 0.55 : 0,
          stuckTimer: 0, hornTimer: 0, hornYield: 0, priority: vehIdx, visualAcc: 0, creepTimer: 0, hx: 0, hz: 1,
        };
        veh.speed = t.active ? t.speed * 0.75 : 0;
        this.placeVehicle(t);
        veh.group.visible = t.active;
        this.group.add(veh.group);
        this.traffic.push(t);
        vehIdx++;
        yield* ck();
      }
    }
    // Seeded s-jitter across shared junctions can start two active
    // vehicles inside each other (screenshot overlap): retire the
    // later one; density respawn is spacing/overlap-checked.
    this.retireOverlappedTraffic();
    // Menu / first-frame culling. NPC sim does not run in the menu, so
    // without this every one of the 96 agents + 18 active vehicles was
    // visible-flagged in the menu orbit view (measured 274 draw calls of
    // NPC/traffic in the menu). Cull around the spawn/plaza focus the
    // menu camera orbits; gameplay update() re-evaluates visibility per
    // agent as soon as it simulates, so nothing stays wrongly hidden.
    for (const a of this.agents as AgentInternal[]) {
      const pos = a.char.group.position;
      const d = Math.hypot(pos.x, pos.z - 40);
      a.char.group.visible = d < 72;
      a.char.setLOD(d < 15 ? 1 : d < 34 ? 2 : 3);
    }
    for (const t of this.traffic as TrafficInternal[]) {
      const pos = t.veh.group.position;
      const d = Math.hypot(pos.x, pos.z - 40);
      t.veh.group.visible = t.active && d < 88;
      t.veh.setLOD(d < 30 ? 1 : 2);
    }
  }

  /** Re-seed schedules/spawns deterministically (e.g. from the room npcSeed). */
  setSeed(seed: number) {
    if (seed === this.seed) return;
    this.seed = seed;
    for (const a of this.agents as AgentInternal[]) {
      a.rng = rngFrom(hashSeed(seed, a.def.id, 'behaviour'));
      a.scheduleOffset = (a.rng() - 0.5) * (a.important ? 0.35 : 0.9);
      a.destKey = ''; a.decisionTimer = 0;
    }
    (this.traffic as TrafficInternal[]).forEach((t, i) => {
      const rng = rngFrom(hashSeed(seed, 'traffic', t.routeId, i));
      t.s = t.routeDef.length * rng();
      t.floorY = undefined; // teleported: re-derive floor at the new spot
      this.placeVehicle(t);
    });
    // Random re-seeding landed active vehicles inside each other at
    // shared junctions; retire those to checked density respawn.
    this.retireOverlappedTraffic();
  }
  setProgress(progress: NPCProgress) { this.progress = progress; }

  schedule(def: NPCDef, time: number, weather: string) {
    const agent = this.agents.find(a => a.def.id === def.id) as AgentInternal | undefined;
    const s = this.scheduleFor(agent ?? ({ archetype: NAMED_ARCHETYPE[def.id] ?? 'office', anchors: NAMED_ANCHORS[def.id] ?? { home: def.home, work: def.work, leisure: def.leisure, shelter: def.work }, scheduleOffset: 0 } as AgentInternal), time, weather);
    return { at: s.at, state: s.state };
  }
  private scheduleFor(a: AgentInternal, time: number, weather: string): { at: [number, number]; state: string; anim: string } {
    const arch = ARCHETYPES[a.archetype] ?? ARCHETYPES.office;
    const t = ((time % 24) + 24) % 24, off = a.scheduleOffset, rain = rainLevel(weather);
    const A = a.anchors;
    if (rain >= 2) { // storm: everyone home or under cover
      return t < arch.wake || t >= arch.sleep - 1
        ? { at: A.home, state: 'sleep', anim: 'sleep' }
        : { at: A.shelter, state: 'shelter', anim: 'idle' };
    }
    // Crowd gathers at its hotspot in the evening (cafe/market/beach groups),
    // so plazas read alive in-frame instead of dispersing to work anchors.
    // schedule() contract: destination is always an anchor. The seat itself
    // is applied as the walk target in updateAgent (see pendingDest below).
    const sitAt = (at: [number, number], state: string, p: number) => ({
      at, state,
      anim: (hashSeed(a.def.id, Math.floor(t * 2), state) % 100) / 100 < p
        && nearestSeat(at[0], at[1]) ? 'sit' : 'idle',
    });
    if (a.crowdTier >= 0 && rain === 0 && t >= 16 && t < 21.5)
      return sitAt(A.leisure, 'leisure', 0.5);
    if (t < arch.wake + off || t >= arch.sleep + off) return { at: A.home, state: 'sleep', anim: 'sleep' };
    if (t < arch.workStart + off) {
      if (arch.exercise && rain === 0 && t >= arch.wake + 0.35 + off)
        return { at: A.leisure, state: 'exercise', anim: 'exercise' };
      return { at: A.home, state: 'home', anim: 'idle' };
    }
    if (t < arch.lunch + off) {
      if (rain > 0 && arch.outdoorWork) return { at: A.shelter, state: 'shelter', anim: 'work' };
      return { at: A.work, state: 'work', anim: 'work' };
    }
    if (t < arch.lunch + 1.1 + off) {
      return rain > 0
        ? sitAt(A.shelter, 'shelter', 0.7)
        : sitAt(A.leisure, 'lunch', 0.85);
    }
    if (t < arch.workEnd + off) {
      if (rain > 0 && arch.outdoorWork) return { at: A.shelter, state: 'shelter', anim: 'work' };
      return { at: A.work, state: 'work', anim: 'work' };
    }
    if (t < arch.leisureEnd + off) {
      return rain > 0
        ? sitAt(A.shelter, 'shelter', 0.6)
        : a.ambient ? sitAt(A.leisure, 'leisure', 0.45) : { at: A.leisure, state: 'leisure', anim: 'idle' };
    }
    return { at: A.home, state: 'home', anim: 'idle' };
  }

  // ---------------------------------------------------------- dialogue/memory
  private composeLine(a: AgentInternal, time: number, weather: string): string {
    const m = a.memory, rain = rainLevel(weather), score = progressScore(this.progress);
    const t = ((time % 24) + 24) % 24;
    if (m.nearMisses > 0 && this.simTime - m.lastSeenAt < 90 && a.nearMissCooldown > 0)
      return 'Trời ơi, hồi nãy xe lao qua sát rạt! Hai bạn chạy chậm lại chút cho an toàn nhé.';
    if (score > m.lastProgress && m.talks > 0)
      return PROGRESS_LINES[a.def.id] ?? 'Mình nghe hai bạn vừa làm xong một việc tốt trong phố. Giỏi lắm, cứ thế mà phát huy!';
    if (a.activity === 'shelter' || rain > 0)
      return rain >= 2 ? 'Bão lớn quá, hai bạn trú ở đây với mình một lát, đừng ra đường lúc này.'
        : 'Mưa thế này đường trơn lắm. Hai bạn ghé trú mưa, tiện thể nói chuyện một chút không?';
    if (a.activity === 'sleep' || a.activity === 'home')
      return t < 5 || t >= 22 ? 'Khuya rồi mà hai bạn còn đi dạo à? Nhớ giữ sức, mai còn nhiều việc vui.'
        : 'Hai bạn ghé nhà mình chơi à? Vào ngồi uống nước đã.';
    if (m.talks >= 3)
      return `Lại gặp hai bạn rồi, đây là lần thứ ${m.talks + 1} mình nói chuyện đó. ${a.baseLines[m.talks % a.baseLines.length]}`;
    if (m.talks >= 1)
      return `Chào hai bạn, mình vẫn nhớ lần trước nè. ${a.baseLines[m.talks % a.baseLines.length]}`;
    if (score > 0 && PROGRESS_LINES[a.def.id])
      return PROGRESS_LINES[a.def.id];
    const bucket = Math.floor(t / 4);
    return a.baseLines[hashSeed(this.seed, a.def.id, bucket, a.activity) % a.baseLines.length];
  }
  private refreshPendingLine(a: AgentInternal, time: number, weather: string) {
    a.pendingLine = this.composeLine(a, time, weather);
    a.pendingScore = progressScore(this.progress);
    a.def.lines = [a.pendingLine]; // current Game dialogue picks from def.lines
  }
  /** Restore persistent conversation memory (talk count + the progress
   *  score already acknowledged) from the save, so an NPC who has met
   *  the player before does not greet them as a stranger after reload
   *  while the save-side counter says they have met N times. */
  seedMemory(agentOrId: NPCAgent | string, talks: number, lastProgress?: number) {
    const a = (typeof agentOrId === 'string'
      ? this.agents.find(x => x.def.id === agentOrId)
      : agentOrId) as AgentInternal | undefined;
    if (!a || !Number.isFinite(talks)) return;
    const m = a.memory;
    if (talks > m.talks) {
      m.talks = Math.floor(talks);
      m.familiarity = Math.min(1, Math.max(m.familiarity, m.talks * 0.18));
      a.pendingLine = ''; // composed with the old talk count
    }
    if (Number.isFinite(lastProgress))
      m.lastProgress = Math.max(m.lastProgress, Math.floor(lastProgress as number));
  }
  /** Record a conversation and return the line (memory-aware). */
  talk(agentOrId: NPCAgent | string, context?: NPCContext): string {
    const a = (typeof agentOrId === 'string'
      ? this.agents.find(x => x.def.id === agentOrId)
      : agentOrId) as AgentInternal | undefined;
    if (!a) return '';
    if (context?.progress) this.progress = context.progress;
    if (context?.vehicleObstacles) this.vehicleObstacles = context.vehicleObstacles;
    // Always recompose at talk time: the pending line was composed for
    // def.lines sync and can be stale re weather/time/activity/talks.
    const line = this.composeLine(a, this.lastTime >= 0 ? this.lastTime : 12, this.lastWeather);
    const m = a.memory;
    m.talks++; m.lastTalkAt = this.simTime; m.lastSeenAt = this.simTime;
    m.familiarity = Math.min(1, m.familiarity + 0.18);
    // Only a spoken progress line consumes the acknowledgement: a rain,
    // home or near-miss line must not silently eat it forever.
    const progressLine = PROGRESS_LINES[a.def.id]
      ?? 'Mình nghe hai bạn vừa làm xong một việc tốt trong phố. Giỏi lắm, cứ thế mà phát huy!';
    if (line === progressLine) m.lastProgress = progressScore(this.progress);
    for (const topic of [a.activity, rainLevel(this.lastWeather) > 0 ? 'mưa' : 'nắng']) {
      if (!m.topics.includes(topic)) m.topics.push(topic);
    }
    if (m.topics.length > 12) m.topics.splice(0, m.topics.length - 12);
    a.reactKind = 'talk'; a.reactTimer = 3.2; a.talkCooldown = 1.2;
    a.faceYaw = Math.atan2(this.lastPlayerPos.x - a.char.group.position.x, this.lastPlayerPos.z - a.char.group.position.z);
    a.pendingLine = '';
    this.refreshPendingLine(a, this.lastTime >= 0 ? this.lastTime : 12, this.lastWeather);
    return line;
  }
  dialogueFor(agentOrId: NPCAgent | string, context?: NPCContext): string { return this.talk(agentOrId, context); }

  /** Horn blast: nearby pedestrians startle/step aside, traffic yields. */
  notifyHorn(pos?: THREE.Vector3, radius = 30) {
    const at = pos ?? this.lastPlayerPos;
    for (const a of this.agents as AgentInternal[]) {
      if (a.crowdTier > this.crowdTierMax || a.homeHidden || a.activity === 'sleep') continue;
      const p = a.char.group.position;
      const d = Math.hypot(p.x - at.x, p.z - at.z);
      if (d > radius || a.hornCooldown > 0) continue;
      a.hornCooldown = 4;
      a.faceYaw = Math.atan2(at.x - p.x, at.z - p.z);
      if (d < 15) {
        a.memory.hornScares++;
        a.reactKind = 'startle'; a.reactTimer = Math.max(a.reactTimer, 0.9);
        // Step away from the horn, perpendicular-ish, toward the curb side.
        _to.set(p.x - at.x, 0, p.z - at.z).normalize();
        a.avoid.set(_to.z, 0, -_to.x).multiplyScalar(_to.x * _to.z >= 0 ? 1 : -1);
        if (a.avoid.lengthSq() < 0.01) a.avoid.copy(_to);
      } else if (a.arrived) {
        a.reactKind = 'greet'; a.reactTimer = Math.max(a.reactTimer, 1.1);
      }
    }
    for (const t of this.traffic as TrafficInternal[]) {
      if (!t.active) continue;
      const p = t.veh.group.position;
      const d = Math.hypot(p.x - at.x, p.z - at.z);
      if (d > 22) continue;
      _dir.set(t.hx, 0, t.hz);
      _to.set(at.x - p.x, 0, at.z - p.z);
      const ahead = _to.dot(_dir), lateral = Math.abs(_to.x * _dir.z - _to.z * _dir.x);
      if (ahead < -2 && lateral < 4.5) { t.hornTimer = 2.2; t.hornYield = 1; } // horn behind: pull toward curb
      else if (ahead > 2 && lateral < 4) { t.hornTimer = 1.4; t.hornYield = -1; } // horn ahead: ease off
    }
  }

  /** Stopped/queued traffic that can be taken over as a driveable vehicle.
   *  Read-only: claiming is separate so a failed lockpick never despawns it. */
  stoppedTrafficNear(pos: THREE.Vector3, radius = 5.2, maxSpeed = 1.15): StoppedTrafficInfo[] {
    const out: StoppedTrafficInfo[] = [];
    for (const t of this.traffic as TrafficInternal[]) {
      if (!t.active || (t.claimedUntil && t.claimedUntil > this.simTime)) continue;
      if (Math.abs(t.veh.speed) > maxSpeed) continue;
      const p = t.veh.group.position;
      const distance = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (distance > radius) continue;
      out.push({ id: t.id, kind: t.veh.kind, x: p.x, z: p.z, y: p.y,
        yaw: t.veh.group.rotation.y, speed: t.veh.speed,
        color: t.veh.color, distance });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }
  /** Remove one traffic vehicle from the pool after a successful theft.
   *  It returns through normal density spawning after the claim expires,
   *  far from the player, so the street does not refill in view. */
  claimTraffic(id: string, seconds = 1200): StoppedTrafficInfo | null {
    const t = (this.traffic as TrafficInternal[]).find(x => x.id === id);
    if (!t) return null;
    const p = t.veh.group.position;
    const info: StoppedTrafficInfo = { id: t.id, kind: t.veh.kind, x: p.x, z: p.z, y: p.y,
      yaw: t.veh.group.rotation.y, speed: t.veh.speed, color: t.veh.color, distance: 0 };
    t.claimedUntil = this.simTime + Math.max(30, seconds);
    t.active = false; t.retiring = false; t.veh.speed = 0; t.veh.group.visible = false;
    return info;
  }
  isTrafficClaimed(id: string): boolean {
    const t = (this.traffic as TrafficInternal[]).find(x => x.id === id);
    return !!t?.claimedUntil && t.claimedUntil > this.simTime;
  }
  /** Owner/witness reaction to a fictional vehicle theft. The nearest
   *  visible pedestrian becomes the owner and confronts; everyone else in
   *  earshot flees/steps away. Returns data for a compact subtitle. */
  notifyCrime(pos: THREE.Vector3, radius = 34):
    { ownerName: string; ownerDist: number; witnesses: number } {
    let owner: AgentInternal | null = null, ownerDist = Infinity, witnesses = 0;
    for (const a of this.agents as AgentInternal[]) {
      if (a.crowdTier > this.crowdTierMax || a.homeHidden || a.activity === 'sleep') continue;
      const p = a.char.group.position;
      const d = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (d > radius) continue;
      witnesses++;
      if (d < ownerDist) { owner = a; ownerDist = d; }
    }
    for (const a of this.agents as AgentInternal[]) {
      if (a.crowdTier > this.crowdTierMax || a.homeHidden || a.activity === 'sleep') continue;
      const p = a.char.group.position;
      const d = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (d > radius) continue;
      a.crimeTarget.copy(pos);
      a.faceYaw = Math.atan2(pos.x - p.x, pos.z - p.z);
      if (a === owner) {
        a.crimeKind = 'owner'; a.crimeTimer = 14;
        a.reactKind = 'startle'; a.reactTimer = Math.max(a.reactTimer, 1.2);
      } else {
        a.crimeKind = 'witness'; a.crimeTimer = 5 + Math.max(0, 18 - d) * .12;
        a.reactKind = 'flee'; a.reactTimer = Math.max(a.reactTimer, 1.4);
        a.memory.hornScares++;
      }
    }
    return { ownerName: owner?.def.name || 'Chủ xe', ownerDist,
      witnesses: Math.max(0, witnesses - (owner ? 1 : 0)) };
  }
  crimeOwnerDistance(pos: THREE.Vector3): number {
    let best = Infinity;
    for (const a of this.agents as AgentInternal[]) {
      if (a.crimeKind !== 'owner' || a.crimeTimer <= 0) continue;
      const p = a.char.group.position;
      best = Math.min(best, Math.hypot(p.x - pos.x, p.z - pos.z));
    }
    return best;
  }

  // ------------------------------------------------------------- navigation
  private planPath(a: AgentInternal, dest: [number, number]) {
    const pos = a.char.group.position;
    const dist = Math.hypot(dest[0] - pos.x, dest[1] - pos.z);
    const old = a.path; let used = 0; // reuse waypoint Vector3s, no GC churn
    const pushPt = (x: number, z: number) => {
      if (used < old.length) old[used].set(x, 0, z);
      else old.push(new THREE.Vector3(x, 0, z));
      used++;
    };
    a.pathIdx = 0;
    if (dist < 7) { // same open spot: direct, no graph detour
      pushPt(dest[0], dest[1]);
    } else {
      const from = nearestGraphNode(pos.x, pos.z), to = nearestGraphNode(dest[0], dest[1]);
      for (const ni of graphPath(from, to)) pushPt(GRAPH[ni].x, GRAPH[ni].z);
      const last = used ? old[used - 1] : null;
      if (!last || Math.hypot(last.x - dest[0], last.z - dest[1]) > 1.2)
        pushPt(dest[0], dest[1]);
      // Skip a first node that lies behind us on the same street.
      if (used > 2) {
        const p0 = a.path[0], p1 = a.path[1];
        const d0 = Math.hypot(p0.x - pos.x, p0.z - pos.z);
        const d1 = Math.hypot(p1.x - pos.x, p1.z - pos.z);
        const seg = Math.hypot(p1.x - p0.x, p1.z - p0.z);
        if (d0 < 3.5 && d1 < seg + 1) a.pathIdx = 1;
      }
    }
    a.path.length = used;
    a.target.set(dest[0], 0, dest[1]);
    a.arrived = dist < 1.4;
  }
  private distToTrafficCenter(x: number, z: number): number {
    // Flat segment table (ax,az,dx,dz,len2,minx,maxx,minz,maxz) built once;
    // callers only test <7.5 and >3.1, so stop as soon as best <= 3.1.
    let best2 = Infinity;
    const seg = TRAFFIC_SEGMENTS;
    for (let i = 0; i < seg.length; i += 9) {
      if (x < seg[i + 5] - 8 || x > seg[i + 6] + 8 ||
          z < seg[i + 7] - 8 || z > seg[i + 8] + 8) continue;
      const ax = seg[i], az = seg[i + 1], dx = seg[i + 2], dz = seg[i + 3];
      const t = clamp(((x - ax) * dx + (z - az) * dz) / seg[i + 4], 0, 1);
      const ex = x - (ax + dx * t), ez = z - (az + dz * t);
      const d2 = ex * ex + ez * ez;
      if (d2 < best2) { best2 = d2; if (best2 <= 9.61) break; }
    }
    return Math.sqrt(best2);
  }

  private updateAgent(a: AgentInternal, dt: number, time: number, weather: string, playerPos: THREE.Vector3, quality: number) {
    const pos = a.char.group.position;
    const startX = pos.x, startZ = pos.z;
    const pdx = pos.x - playerPos.x, pdz = pos.z - playerPos.z;
    const distPlayer = Math.sqrt(pdx * pdx + pdz * pdz);
    const rain = this.curRain;
    a.greetCooldown -= dt; a.talkCooldown -= dt; a.nearMissCooldown -= dt; a.hornCooldown -= dt;
    if (a.crimeTimer > 0) { a.crimeTimer -= dt; if (a.crimeTimer <= 0) a.crimeKind = ''; }
    a.decisionTimer -= dt; a.timer -= dt;
    if (distPlayer < 26) a.memory.lastSeenAt = this.simTime;

    // Schedule decision (staggered; pathfinding budgeted per frame).
    if (a.decisionTimer <= 0) {
      a.decisionTimer = distPlayer < 90 ? 0.6 : 2.2;
      const sched = this.scheduleFor(a, time, weather);
      const key = `${sched.state}:${sched.anim}:${sched.at[0]},${sched.at[1]}`;
      if (key !== a.destKey) {
        if (sched.state === 'shelter' && a.activity !== 'shelter') a.memory.shelterRuns++;
        a.activity = sched.state; a.anim = sched.anim; a.destKey = key;
        // Claim a free seat (one sitter per seat — two agents used to stack
        // on the same bench spot); no free seat nearby means idle standing.
        if (a.seatIdx >= 0 && this.seatOwner[a.seatIdx] === a.def.id)
          this.seatOwner[a.seatIdx] = null;
        a.seatIdx = -1;
        let seat: Seat | null = null;
        if (sched.anim === 'sit') {
          let bd = 7;
          for (let si = 0; si < SEATS.length; si++) {
            if (this.seatOwner[si]) continue;
            const st = SEATS[si], d = Math.hypot(st[0] - sched.at[0], st[1] - sched.at[1]);
            if (d < bd) { bd = d; seat = st; a.seatIdx = si; }
          }
          if (seat) { this.seatOwner[a.seatIdx] = a.def.id; a.char.seatY = seat[3]; }
          else a.anim = 'idle';
        }
        a.pendingDest = seat
          ? { ...sched, at: [seat[0] - Math.sin(seat[2]) * seat[4], seat[1] - Math.cos(seat[2]) * seat[4]] }
          : sched;
        if (seat) a.faceYaw = seat[2];
        a.homeHidden = false;
      } else if (a.arrived && a.timer <= 0 && a.reactTimer <= 0 && sched.state !== 'sleep') {
        // Sleepers stay in bed: the micro-stroll used to walk them around
        // the doorstep every few seconds all night, un-hiding them
        // (homeHidden only holds while arrived) in plain view of the street.
        a.anim = sched.anim; // undo a social-pass 'work' gesture override
        // Micro-behaviour at the destination: stroll to a nearby spot, pause,
        // face the view / a stall / the sea. Destination is pushed out of
        // bench/planter/cafe keep-outs so nobody idles inside furniture.
        a.timer = 4 + a.rng() * 8;
        if (sched.anim === 'sit' && a.seatIdx >= 0) {
          a.faceYaw = SEATS[a.seatIdx][2];
        } else if (sched.anim !== 'sit') {
          const radius = a.activity === 'exercise' ? 3.4
            : a.activity === 'leisure' ? 1.9 : a.activity === 'work' ? 1.15
            : a.activity === 'shelter' || a.activity === 'home' || a.activity === 'sleep' ? 1.0 : 1.6;
          const ang = a.rng() * Math.PI * 2, r = radius * (0.35 + a.rng() * 0.65);
          const base = sched.at;
          a.pendingDest = { at: pushOutOfFurniture(base[0] + Math.cos(ang) * r, base[1] + Math.sin(ang) * r), state: sched.state, anim: sched.anim };
          a.faceYaw = a.rng() * Math.PI * 2;
        }
      }
    }
    if (a.pendingDest && this.pathBudget > 0) {
      this.pathBudget--;
      this.planPath(a, a.pendingDest.at);
      a.pendingDest = null;
    }

    // --- reactions: fast player vehicle, horn/startle, greeting, talk ---
    const playerSpeed = this.curPlayerSpeed;
    let fleeing = false;
    if ((this.playerInVehicle || playerSpeed > 4.2) && distPlayer < 30 && playerSpeed > 3.5) {
      _to.copy(pos).sub(playerPos); _to.y = 0;
      _dir.copy(this.playerVel).normalize();
      const ahead = _to.dot(_dir);
      const lateral = Math.abs(_to.x * _dir.z - _to.z * _dir.x);
      const ttc = ahead > 0 ? ahead / playerSpeed : Infinity;
      if (ahead > 0 && lateral < 3.4 && ttc < 2.6) {
        fleeing = true;
        a.reactKind = 'flee'; a.reactTimer = Math.max(a.reactTimer, 1.3);
        const side = (_to.x * _dir.z - _to.z * _dir.x) >= 0 ? 1 : -1;
        a.avoid.set(_dir.z * side, 0, -_dir.x * side);
        if (ttc < 1.25 && lateral < 2.4 && a.nearMissCooldown <= 0) {
          a.memory.nearMisses++; a.nearMissCooldown = 25;
          this.refreshPendingLine(a, time, weather);
        }
      }
    }
    if (!fleeing && !a.homeHidden) {
      // Step out of the lane for traffic. This must also fire for a vehicle
      // already stopped behind the pedestrian and far from the player:
      // leisure/work anchors can sit in a lane (evening crowd gathers there
      // at rush hour), and if the pedestrian only dodges moving vehicles
      // near the player, the first stopped car deadlocks its whole queue
      // (main/coast junction) for as long as the anchor keeps them there.
      for (const t of this.activeTraffic) {
        const vp = t.veh.group.position;
        if (Math.abs(vp.x - pos.x) > 20 || Math.abs(vp.z - pos.z) > 20) continue;
        _dir.set(t.hx, 0, t.hz);
        _to.set(pos.x - vp.x, 0, pos.z - vp.z);
        const ahead = _to.dot(_dir);
        const lateral = _to.x * _dir.z - _to.z * _dir.x;
        const approaching = t.veh.speed >= 2.2 && ahead > 0 &&
          Math.abs(lateral) < 2.7 && ahead / t.veh.speed < 2.1;
        // Stopped/slow vehicle whose lane corridor the pedestrian blocks:
        // clear to the curb so the queue can move again.
        const blocking = t.veh.speed < 2.2 && ahead > -1 && ahead < 10 &&
          Math.abs(lateral) < 1.9;
        if (approaching || blocking) {
          fleeing = true;
          a.reactKind = 'flee'; a.reactTimer = Math.max(a.reactTimer, 1.0);
          const side = lateral >= 0 ? 1 : -1;
          a.avoid.set(_dir.z * side, 0, -_dir.x * side);
          break;
        }
      }
    }
    if (a.crimeKind === 'witness' && a.crimeTimer > 0) {
      fleeing = true; a.reactKind = 'flee'; a.reactTimer = Math.max(a.reactTimer, .8);
      _to.copy(pos).sub(a.crimeTarget); _to.y = 0;
      if (_to.lengthSq() < .01) _to.set(1, 0, 0);
      a.avoid.copy(_to.normalize());
    }
    if (!fleeing && distPlayer < 8.5 && playerSpeed < 3.2 && a.greetCooldown <= 0 && a.activity !== 'sleep') {
      a.greetCooldown = 24 + a.rng() * 18;
      a.memory.greetings++;
      if (a.arrived || a.activity === 'leisure' || a.activity === 'shelter') {
        a.reactKind = 'greet'; a.reactTimer = Math.max(a.reactTimer, 1.6);
      }
      a.faceYaw = Math.atan2(playerPos.x - pos.x, playerPos.z - pos.z);
    }
    if (a.reactTimer > 0) a.reactTimer -= dt;
    const reacting = a.reactTimer > 0 && (a.reactKind === 'talk' || a.reactKind === 'greet' || a.reactKind === 'startle');

    // --- movement along the graph path ---
    let anim = a.anim, moving = false, moveSpeed = 0;
    const waypoint = a.path[a.pathIdx];
    if (fleeing || (a.reactKind === 'startle' && a.reactTimer > 0.45)) {
      moveSpeed = fleeing ? 3.3 : 1.9;
      a.velSm = distPlayer < 45 ? a.velSm + clamp(moveSpeed - a.velSm, -8 * dt, 14 * dt) : moveSpeed;
      pos.addScaledVector(a.avoid, a.velSm * dt);
      a.faceYaw = Math.atan2(a.avoid.x, a.avoid.z);
      moving = true; anim = 'walk';
    } else if (a.crimeKind === 'owner' && a.crimeTimer > 0) {
      _to.copy(a.crimeTarget).sub(pos); _to.y = 0;
      const d = _to.length();
      a.faceYaw = Math.atan2(playerPos.x - pos.x, playerPos.z - pos.z);
      if (d > 2.35) {
        moveSpeed = 3.15;
        a.velSm += clamp(moveSpeed - a.velSm, -8 * dt, 10 * dt);
        pos.addScaledVector(_to.normalize(), Math.min(d - 2.2, a.velSm * dt));
        moving = true; anim = 'walk';
      } else anim = 'work'; // shouting/gesturing at the thief, no combat model
    } else if (!reacting && waypoint) {
      _to.copy(waypoint).sub(pos); _to.y = 0;
      const d = _to.length();
      if (d < 1.15) {
        a.pathIdx++;
        if (a.pathIdx >= a.path.length) { a.arrived = true; a.timer = Math.max(a.timer, 2.5 + a.rng() * 5); }
      } else {
        a.arrived = false;
        _to.normalize();
        // Crossing check: wait at the curb for approaching traffic, hurry
        // once already in the lane. Only near the player (perf + relevance).
        let waitCrossing = false, hurry = false;
        if (distPlayer < 110) {
          const laneDist = this.distToTrafficCenter(pos.x, pos.z);
          if (laneDist < 7.5) {
            for (const t of this.activeTraffic) {
              if (t.veh.speed < 2.5) continue;
              const vp = t.veh.group.position;
              const vd = Math.hypot(vp.x - pos.x, vp.z - pos.z);
              if (vd > 24) continue;
              _dir.set(t.hx, 0, t.hz);
              _tmp.set(pos.x - vp.x, 0, pos.z - vp.z);
              const ahead = _tmp.dot(_dir), lat = Math.abs(_tmp.x * _dir.z - _tmp.z * _dir.x);
              if (ahead > 0 && lat < 3.6 && ahead / Math.max(1, t.veh.speed) < 2.3) {
                if (laneDist > 3.1) waitCrossing = true; else hurry = true;
                break;
              }
            }
          }
        }
        if (!waitCrossing) {
          const commute = Math.hypot(a.target.x - pos.x, a.target.z - pos.z) > 26;
          moveSpeed = a.speed
            * (rain > 0 ? 1.18 : 1)              // hurry through rain
            * (hurry ? 1.55 : 1)
            * (commute && distPlayer > 190 ? 2.3 : commute && distPlayer > 95 ? 1.45 : 1); // far commutes still arrive
          // Separation from other pedestrians + step aside for the player.
          _tmp.copy(_to);
          if (distPlayer < 75) for (const other of this.nearAgents) {
            if (other === a) continue;
            const op = other.char.group.position;
            const dx = pos.x - op.x, dz = pos.z - op.z, od2 = dx * dx + dz * dz;
            if (od2 > 0.0001 && od2 < 1.32) { const od = Math.sqrt(od2);
              _tmp.addScaledVector(_tmp2.set(dx / od, 0, dz / od), (1.15 - od) * 0.9); }
          }
          if (distPlayer < 2.1 && playerSpeed > 0.6)
            _tmp.addScaledVector(_tmp2.set(pos.x - playerPos.x, 0, pos.z - playerPos.z).normalize(), 1.1);
          _tmp.normalize();
          // Accel/decel smoothing: velocity used to step 0->full in one
          // frame while legs blended in (glide start, march-in-place stop).
          // Near-player only: far-agent trajectory timing is what the
          // traffic yield/reverse logic is tuned against (smoothing it
          // re-knotted the oldtown junction, maxWait 39 s in world-sim).
          a.velSm = distPlayer < 45
            ? a.velSm + clamp(moveSpeed - a.velSm, -7 * dt, 5 * dt) : moveSpeed;
          pos.addScaledVector(_tmp, Math.min(d, a.velSm * dt));
          a.faceYaw = Math.atan2(_tmp.x, _tmp.z);
          moving = true; anim = 'walk';
        } else {
          anim = 'idle';
          a.faceYaw = Math.atan2(playerPos.x - pos.x, playerPos.z - pos.z);
        }
      }
    }
    if (!moving) {
      a.velSm = Math.max(0, a.velSm - 6 * dt);
      if (a.activity === 'sleep') anim = 'sleep';
      else if (reacting) anim = a.reactKind === 'talk' ? 'work'
        : a.reactKind === 'greet' ? 'greet' : 'idle';
      else anim = a.anim;
    }
    a.curAnim = anim; a.curSpeed = moving ? moveSpeed : 0; // refined below
    a.state = moving && Math.hypot(a.target.x - pos.x, a.target.z - pos.z) > 20 ? 'commute' : a.activity;
    // Stuck recovery: walking into a collider pocket/furniture push-out
    // loop left agents marching in place forever (two sleepers never
    // reached home, stayed visible all night). If intended movement made
    // no progress for 3 s, accept arrival near the final target or force
    // a schedule re-decision (fresh path) instead of marching forever.
    // Waypoint-progress watchdog: sliding around a furniture keep-out
    // circle can displace >0.6 m while never getting closer to the node
    // (cafe-seat sitter marching in place through a whole storm). If the
    // waypoint distance has not improved in 4 s, skip that node.
    if (moving && a.pathIdx < a.path.length) {
      const wp = a.path[a.pathIdx];
      const wd = Math.hypot(wp.x - pos.x, wp.z - pos.z);
      if (a.wpIdx !== a.pathIdx || wd < a.wpDist - 0.5) {
        a.wpIdx = a.pathIdx; a.wpDist = wd; a.wpT = 0;
      } else if ((a.wpT += dt) > 4) {
        a.wpT = 0; a.wpDist = Infinity;
        if (a.pathIdx < a.path.length - 1) { a.pathIdx++; a.wpIdx = a.pathIdx; }
        else if (wd < 4) { a.pathIdx = a.path.length; a.arrived = true; }
        else { a.destKey = ''; a.decisionTimer = 0; }
      }
    } else { a.wpT = 0; a.wpDist = Infinity; a.wpIdx = -1; }
    if (moving && a.reactTimer <= 0) {
      if (Math.hypot(pos.x - a.stuckX, pos.z - a.stuckZ) > 0.6) {
        a.stuckX = pos.x; a.stuckZ = pos.z; a.stuckT = 0;
      } else if ((a.stuckT += dt) > 3) {
        a.stuckT = 0; a.stuckX = pos.x; a.stuckZ = pos.z;
        if (Math.hypot(a.target.x - pos.x, a.target.z - pos.z) < 4) {
          a.pathIdx = a.path.length; a.arrived = true;
          a.timer = Math.max(a.timer, 2.5 + a.rng() * 5);
        } else { a.destKey = ''; a.decisionTimer = 0; }
      }
    } else { a.stuckT = 0; a.stuckX = pos.x; a.stuckZ = pos.z; }
    let surfY = -1;
    if (a.seatIdx < 0 || anim !== 'sit') {
      pushOutOfFurnitureInto(pos);
      surfY = this.resolveAgentColliders(pos, a.floorY);
    }
    a.floorY = surfY >= 0 ? surfY : surfaceHeight(pos.x, pos.z, a.floorY);
    pos.y = stepVisualY(pos.y, a.floorY, dt);
    // Measured ground speed (post-collider displacement): gait phase is
    // distance-locked to this, so separation pushes, collider slides and
    // accel ramps cannot skate. Intended-fast but barely moving = blocked
    // against a collider: stop marching in place.
    const disp = Math.hypot(pos.x - startX, pos.z - startZ);
    const actualSpeed = dt > 0 && disp < 2.5 ? disp / dt : 0;
    if (anim === 'walk' && a.velSm > 0.5 && actualSpeed < 0.10) anim = 'idle';
    a.curAnim = anim;
    a.curSpeed = moving ? actualSpeed : 0;
    let yawErr = a.faceYaw - a.char.group.rotation.y;
    while (yawErr > Math.PI) yawErr -= Math.PI * 2;
    while (yawErr < -Math.PI) yawErr += Math.PI * 2;
    // Proportional turn rate: constant-rate yaw pivoted like a turret and
    // snapped at small errors; body also lagged the instant velocity
    // direction change at waypoints (sideways slide).
    a.char.group.rotation.y = angleLerp(a.char.group.rotation.y, a.faceYaw,
      dt * (fleeing ? 9 : 2.4 + 3.4 * Math.min(1, Math.abs(yawErr))));
    // Slope pitch from floor rise over distance travelled (free: no extra
    // surface queries); upright bodies on the pass/beach slopes sank the
    // downhill foot and floated the uphill one.
    const slopeTarget = moving && disp > 0.02
      ? clamp(Math.atan((a.floorY - a.prevFloorY) / disp) * 0.55, -0.16, 0.16) : 0;
    a.pitchSm += (slopeTarget - a.pitchSm) * Math.min(1, dt * 3);
    a.prevFloorY = a.floorY;
    a.char.group.rotation.x = anim === 'sit' ? 0 : a.pitchSm;

    // Indoors at night: sleepers at home are hidden unless the player is at
    // the door (then they stand there, talkable, instead of lying in street).
    const atHome = Math.hypot(pos.x - a.anchors.home[0], pos.z - a.anchors.home[1]) < 3.5;
    a.homeHidden = a.activity === 'sleep' && a.arrived && atHome && distPlayer > 7;
    const visibleRange = quality < 0.75 ? (a.ambient ? 68 : 92) : a.ambient ? 62 + 44 * quality : 92 + 36 * quality;
    const visible = distPlayer < visibleRange && !a.homeHidden;
    a.char.group.visible = visible;
    if (visible) {
      const q = clamp(0.5 + 0.5 * quality, 0.62, 1.15);
      // Low: LightNPC LODs step down earlier (13 mid -> 5 far -> 1); the
      // nearest foreground are GLB heroes, so clarity where it reads holds.
      // Hysteresis must WIDEN the band for the level already shown (+):
      // the old '-' inverted it, so every NPC in the 5m band under a
      // threshold flipped LOD every update (1187 flips/240 frames at Low
      // centre, visible pop + visibility churn). Low enter thresholds
      // step in a little (mid enter 22.5->18.8m) so the now-stable
      // bands do not raise centre draw: at 19m a pedestrian is ~90px at
      // 1080p and the 5-mesh far rig (face/hair merged, baked
      // elbow/knee) carries the read; ultra-far still enters at 25.5m.
      const nearD = (quality < 0.75 ? 11 : 19) * q, midD = (quality < 0.75 ? 25 : 46) * q;
      const farD = (quality < 0.75 ? 34 : 52) * q;
      const posed = anim === 'sit' || anim === 'sleep' || anim === 'exercise';
      const level = distPlayer < nearD + (a.char.lod === 0 ? 3 : 0) ? 0
        : distPlayer < midD + (a.char.lod <= 1 ? 4 : 0) ? 1
        : posed || distPlayer < farD + (a.char.lod <= 2 ? 5 : 0) ? 2 : 3;
      a.char.setLOD(level);
      a.char.setTagVisible(distPlayer < (quality < 0.75 ? 24 : 34) * q);
      // Animation throttling: near every frame, mid every 2nd, far every 3rd.
      a.animAcc += dt;
      const stride = level >= 3 ? 3 : distPlayer < 45 ? 1 : distPlayer < 90 ? 2 : 3;
      if ((this.frame + a.framePhase) % stride === 0) {
        // dt cap 0.25 (was 0.12): at low fps the capped phase lagged the
        // distance actually travelled and the feet skated to catch up.
        a.char.update(Math.min(0.25, a.animAcc), anim,
          anim === 'walk' ? actualSpeed : a.speed,
          Math.min(1, rain / 1.5), clamp(yawErr, -1, 1));
        a.animAcc = 0;
      }
    }
  }

  private socialPass(playerPos: THREE.Vector3) {
    // Pairs idling near each other turn to chat (market/plaza/shelter life).
    // Near-player list only: the old all-pairs pass was 96^2/10 frames.
    const agents = this.nearAgents;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.arrived || a.reactTimer > 0 || a.seatIdx >= 0) continue; // sitters keep their seat pose
      if (a.activity !== 'leisure' && a.activity !== 'lunch' && a.activity !== 'shelter') continue;
      const ap = a.char.group.position;
      const pdx = ap.x - playerPos.x, pdz = ap.z - playerPos.z;
      if (pdx * pdx + pdz * pdz > 6400) continue;
      for (let j = i + 1; j < agents.length; j++) {
        const b = agents[j];
        if (!b.arrived || b.reactTimer > 0 || b.seatIdx >= 0) continue;
        const bp = b.char.group.position;
        const dx = ap.x - bp.x, dz = ap.z - bp.z, d2 = dx * dx + dz * dz;
        if (d2 < 1.1 && d2 > 0.0001) { // cluster separation: no stacked mannequins
          const d = Math.sqrt(d2), push = (1.05 - d) * 0.16;
          ap.x += dx / d * push; ap.z += dz / d * push;
          bp.x -= dx / d * push; bp.z -= dz / d * push;
          continue;
        }
        if (d2 > 1.44 && d2 < 11.56) {
          a.faceYaw = Math.atan2(bp.x - ap.x, bp.z - ap.z);
          b.faceYaw = Math.atan2(ap.x - bp.x, ap.z - bp.z);
          a.anim = 'work'; b.anim = 'work'; // gesturing while chatting
          break;
        }
      }
    }
  }

  // ---------------------------------------------------------------- traffic
  private placeVehicle(t: TrafficInternal, dt = 1 / 60) {
    const pos = t.veh.group.position;
    t.idx = routePoint(t.routeDef, t.s, pos, _dir);
    // Lateral offset (curb side positive) for yielding / bike filtering.
    pos.x += -_dir.z * t.lateral; pos.z += _dir.x * t.lateral;
    // Physics floor (t.floorY) is the step-up reference, not the smoothed
    // visual y: at Low the NPC step is 1/30 and visual lag rejected the
    // second quay tread, so traffic sank through the quay body. dt is the
    // real sim step for the same reason (was hardcoded 1/60).
    const fresh = t.floorY === undefined;
    t.floorY = surfaceHeight(pos.x, pos.z, t.floorY, VEHICLE_STEP_UP, true);
    pos.y = fresh ? t.floorY : stepVisualY(pos.y, t.floorY, dt);
    t.veh.group.rotation.y = Math.atan2(_dir.x, _dir.z);
    t.hx = _dir.x; t.hz = _dir.z;
  }
  private manageDensity(playerPos: THREE.Vector3) {
    const traffic = this.traffic as TrafficInternal[];
    let active = traffic.filter(t => t.active).length;
    if (active < this.trafficTarget) {
      // Activate far from the player with same-route spacing: no pop-in.
      const candidates = traffic.filter(t => !t.active && !(t.claimedUntil && t.claimedUntil > this.simTime))
        .sort((x, y) => y.veh.group.position.distanceTo(playerPos) - x.veh.group.position.distanceTo(playerPos));
      for (const t of candidates) {
        if (active >= this.trafficTarget) break;
        const spawnDist = t.veh.group.position.distanceTo(playerPos);
        if (spawnDist < 55) continue;
        const crowded = traffic.some(o => o.active && ((o.routeDef === t.routeDef &&
          Math.min(Math.abs(o.s - t.s), t.routeDef.length - Math.abs(o.s - t.s)) < 16)
          // Corridors share junctions/endpoints (main/coast, port/coast,
          // main/oldtown): same-route spacing alone spawned vehicles
          // inside another route's traffic at the shared point.
          || o.veh.group.position.distanceTo(t.veh.group.position) < 14));
        if (crowded) continue;
        // Never activate inside a building / parked car / traffic OBB.
        if (this.trafficOverlapCount(t, 0.15, 0) > 0) continue;
        t.active = true; t.retiring = false;
        this.activeTraffic.push(t); // next candidate's overlap check sees it
        t.veh.speed = t.speed * 0.7;
        t.veh.group.visible = true;
        active++;
      }
    } else if (active > this.trafficTarget) {
      const alreadyRetiring = traffic.filter(t => t.active && t.retiring).length;
      const excess = Math.max(0, active - this.trafficTarget - alreadyRetiring);
      const farthest = traffic.filter(t => t.active && !t.retiring && !(t.claimedUntil && t.claimedUntil > this.simTime))
        .sort((x, y) => y.veh.group.position.distanceTo(playerPos) - x.veh.group.position.distanceTo(playerPos));
      farthest.slice(0, excess).forEach(t => {
        if (t.veh.group.position.distanceTo(playerPos) > 80) {
          t.active = false; t.retiring = false; t.veh.speed = 0; t.veh.group.visible = false;
        } else t.retiring = true; // drive off / despawn once far away
      });
    }
  }

  private updateTraffic(dt: number, time: number, weather: string, playerPos: THREE.Vector3, quality: number, rebuildAgents = true) {
    const traffic = this.traffic as TrafficInternal[];
    const rain = this.curRain;
    const night = time > 18.4 || time < 5.2;
    headlightMat.emissiveIntensity = night || rain > 0 ? 1.7 : 0.12;
    this.densityTimer -= dt;
    if (this.densityTimer <= 0) {
      this.densityTimer = 0.8;
      this.trafficTarget = trafficTargetFor(time, weather, quality);
      this.manageDensity(playerPos);
      this.activeTraffic.length = 0;
      for (const t of traffic) if (t.active) this.activeTraffic.push(t);
    }
    const congestion = clamp(1 - Math.max(0, this.trafficTarget - 16) * 0.012, 0.78, 1);
    // Agent obstacle grid (26m cells, reused arrays): each vehicle used to
    // scan all 96 agents; now it checks nearby cells only. Agents do
    // not move during traffic substeps, so the grid is built once per
    // NPC update, not once per traffic substep.
    if (rebuildAgents) {
      const crowdTierMaxG = quality >= 0.95 ? 2 : quality >= 0.75 ? 1 : 0;
      for (const cell of this.agentGrid.values()) cell.length = 0;
      for (const a of this.agents as AgentInternal[]) {
        if (a.crowdTier > crowdTierMaxG || a.homeHidden) continue;
        const ap = a.char.group.position;
        const key = (Math.floor(ap.x / 26) + 64) * 128 + (Math.floor(ap.z / 26) + 64);
        let cell = this.agentGrid.get(key);
        if (!cell) { cell = []; this.agentGrid.set(key, cell); }
        cell.push(a);
      }
    }
    // Leader lookup per route by arc-length (wrap-around gap).
    // Reused route lists (no per-frame Map/array GC): refill + sort in place.
    for (const list of this.routeLists.values()) list.length = 0;
    for (const t of traffic) {
      if (!t.active) continue;
      let list = this.routeLists.get(t.routeDef);
      if (!list) { list = []; this.routeLists.set(t.routeDef, list); }
      list.push(t);
    }
    for (const list of this.routeLists.values()) if (list.length > 1) list.sort((x, y) => x.s - y.s);

    for (const t of traffic) {
      if (t.claimedUntil && t.claimedUntil > this.simTime) {
        t.active = false; t.retiring = false; t.veh.speed = 0; t.veh.group.visible = false; continue;
      }
      if (t.claimedUntil && t.claimedUntil <= this.simTime) t.claimedUntil = 0;
      if (!t.active) { t.veh.group.visible = false; continue; }
      const pos = t.veh.group.position;
      const size = VEHICLE_SIZE[t.veh.kind];
      const isBike = t.veh.kind === 'motorbike' || t.veh.kind === 'scooter';
      let desired = Math.min(t.speed, t.routeDef.limit)
        * (rain >= 2 ? 0.55 : rain >= 1.5 ? 0.68 : rain > 0 ? 0.8 : 1)
        * (night ? 0.9 : 1) * congestion;
      let brakeReason = false;
      let nearestAheadGap = Infinity;
      let leaderGap = Infinity;
      let pedBlock = false;
      let priorityCreep = false;
      let lightStop = false;
      t.lateralTarget = isBike ? 0.55 : 0;

      // Curve ahead: slow for heading change within braking distance.
      routePoint(t.routeDef, t.s + Math.max(8, t.veh.speed * 1.6), _tmp, _tmp2);
      _dir.set(t.hx, 0, t.hz);
      const curveDot = clamp(_dir.dot(_tmp2), -1, 1);
      if (curveDot < 0.94) desired = Math.min(desired, t.routeDef.limit * (0.42 + 0.58 * Math.max(0, curveDot)));

      // Car following (IDM-lite): desired gap grows with speed and rain.
      const siblings = this.routeLists.get(t.routeDef) ?? EMPTY_ROUTE;
      const myIdx = siblings.indexOf(t);
      const leader = siblings.length > 1 ? siblings[(myIdx + 1) % siblings.length] : null;
      if (leader && leader !== t) {
        let gap = leader.s - t.s;
        if (gap <= 0) gap += t.routeDef.length;
        gap -= (size.length + VEHICLE_SIZE[leader.veh.kind].length) / 2;
        leaderGap = gap;
        const headway = rain > 0 ? 1.5 : 1.05;
        const desiredGap = 2.2 + t.veh.speed * headway;
        if (gap < desiredGap + 14) {
          const followSpeed = Math.max(0, leader.veh.speed + (gap - desiredGap) * 0.55);
          // Bikes filter past a stopped/slow queue when the centre is clear.
          let oncomingClear = true;
          for (const o of this.activeTraffic) {
            if (o === t) continue;
            const op = o.veh.group.position;
            if (Math.abs(op.x - pos.x) < 10 && Math.abs(op.z - pos.z) < 10 &&
              o.hx * _dir.x + o.hz * _dir.z < -0.5) {
              oncomingClear = false; break;
            }
          }
          if (isBike && leader.veh.speed < 2.2 && gap > 2.5 && oncomingClear) {
            t.lateralTarget = -1.45;
            desired = Math.min(desired, leader.veh.speed + 3.6);
          } else {
            desired = Math.min(desired, followSpeed);
            if (gap < desiredGap) brakeReason = true;
          }
        }
      }

      // Traffic lights: stop line 6m before the junction centre.
      for (const light of LIGHTS) {
        _to.set(light.x - pos.x, 0, light.z - pos.z);
        const forward = _to.dot(_dir) - 6;
        const lateral = Math.abs(_to.x * _dir.z - _to.z * _dir.x);
        if (forward < -1.5 || forward > 30 || lateral > 5.2) continue;
        if (Math.abs(_dir.x) < 0.55) continue; // only EW approaches are signalised
        const state = trafficLightState(light.group, this.simTime);
        if (state === 'red' || (state === 'amber' && forward > (t.veh.speed * t.veh.speed) / (2 * size.brake) * 0.8 + 2)) {
          desired = Math.min(desired, Math.sqrt(2 * size.brake * 0.72 * Math.max(0, forward)));
          if (forward < 9) { brakeReason = true; lightStop = true; }
        }
      }

      // Player / pedestrian obstacle in the lane corridor.
      // Inline obstacle scan (no per-vehicle array/object allocation).
      // Crowd above the quality tier is hidden and not simulated (Low perf);
      // it must not block traffic as an invisible pedestrian either.
      const scanObstacle = (ox: number, oz: number, r: number) => {
        _to.set(ox - pos.x, 0, oz - pos.z);
        const ahead = _to.dot(_dir) - size.length / 2 - r;
        const lateral = Math.abs(_to.x * _dir.z - _to.z * _dir.x);
        if (ahead > -1 && ahead < 26 && lateral < size.width / 2 + Math.min(r, 0.55)) {
          desired = Math.min(desired, Math.sqrt(2 * size.brake * 0.8 * Math.max(0, ahead - 1.2)));
          if (ahead < 11) brakeReason = true;
          if (ahead < 4) pedBlock = true;
          if (isBike && ahead > 5) t.lateralTarget = lateral < 1 ? -1.2 : 1.1;
        }
      };
      scanObstacle(playerPos.x, playerPos.z, this.playerInVehicle ? 2.4 : 1.1);
      {
        // Only cells the 26m obstacle box reaches (often 2x2, not 3x3).
        const x0 = Math.floor((pos.x - 26) / 26), x1 = Math.floor((pos.x + 26) / 26);
        const z0 = Math.floor((pos.z - 26) / 26), z1 = Math.floor((pos.z + 26) / 26);
        for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
          const cell = this.agentGrid.get((gx + 64) * 128 + (gz + 64));
          if (!cell) continue;
          for (const a of cell) {
            const ap = a.char.group.position;
            if (Math.abs(ap.x - pos.x) < 26 && Math.abs(ap.z - pos.z) < 26)
              scanObstacle(ap.x, ap.z, 0.85);
          }
        }
      }

      // Other vehicles ahead in this lane, including overlapping corridors
      // (main/oldtown share a street) and crossing traffic at junctions.
      // Oncoming lanes sit ~4.6m away laterally, outside this corridor.
      for (const o of this.activeTraffic) {
        if (o === t) continue;
        const op = o.veh.group.position;
        if (Math.abs(op.x - pos.x) > 30 || Math.abs(op.z - pos.z) > 30) continue;
        const oSize = VEHICLE_SIZE[o.veh.kind];
        _to.set(op.x - pos.x, 0, op.z - pos.z);
        const ahead = _to.dot(_dir) - (size.length + oSize.length) / 2;
        const lateral = Math.abs(_to.x * _dir.z - _to.z * _dir.x);
        if (ahead > -0.5 && ahead < 28 && lateral < (size.width + oSize.width) / 2 + 0.4) {
          nearestAheadGap = Math.min(nearestAheadGap, ahead);
          // Deadlock arbitration: turnaround arcs cross through-lanes
          // (main/oldtown, main/coast), so stopped vehicles can form a
          // wait cycle no gap rule can break. After a long wait the
          // lowest-priority-number vehicle in the cycle creeps through;
          // everyone else keeps yielding to it. Exactly one vehicle in a
          // cycle satisfies priority < its blocker, so this cannot turn
          // into two vehicles forcing through at once.
          const headingDot = o.hx * _dir.x + o.hz * _dir.z;
          if (headingDot < 0.55 && o.veh.speed < 0.35 && t.wait > 6 &&
            t.priority < o.priority) priorityCreep = true;
          const gapSpeed = Math.max(0, o.veh.speed + (ahead - (2 + t.veh.speed)) * 0.5);
          desired = Math.min(desired, Math.max(gapSpeed,
            Math.min(o.veh.speed + 1, Math.sqrt(2 * size.brake * 0.85 * Math.max(0, ahead - 1.4)))));
          if (ahead < 10) brakeReason = true;
        }
      }

      // External vehicles (parked/player/police/rival) ahead in lane:
      // brake and queue behind them like traffic. Without this the
      // hard overlap stop below was the only thing between a route
      // vehicle and a parked car, at contact distance.
      for (const o of this.vehicleObstacles) {
        if (Math.abs(o.x - pos.x) > 30 || Math.abs(o.z - pos.z) > 30) continue;
        if (Math.abs(o.y - pos.y) > 1.6) continue;
        _to.set(o.x - pos.x, 0, o.z - pos.z);
        const ahead = _to.dot(_dir) - (size.length + o.length) / 2;
        const lateral = Math.abs(_to.x * _dir.z - _to.z * _dir.x);
        if (ahead > -0.5 && ahead < 28 && lateral < (size.width + o.width) / 2 + 0.4) {
          nearestAheadGap = Math.min(nearestAheadGap, ahead);
          desired = Math.min(desired,
            Math.sqrt(2 * size.brake * 0.85 * Math.max(0, ahead - 1.4)));
          if (ahead < 10) brakeReason = true;
          if (ahead < 3) pedBlock = true; // creep must not push into it
        }
      }

      // Junction yielding to crossing traffic (deterministic priority,
      // with creep timeout so two polite drivers never deadlock).
      for (const o of this.activeTraffic) {
        if (o === t) continue;
        const op = o.veh.group.position;
        const jdx = op.x - pos.x, jdz = op.z - pos.z, jd2 = jdx * jdx + jdz * jdz;
        if (jd2 > 121 || jd2 < 0.0001) continue;
        const headingDot = _dir.x * o.hx + _dir.z * o.hz;
        if (headingDot > 0.55 || headingDot < -0.82) continue; // same dir / oncoming lane
        _to.set(op.x - pos.x, 0, op.z - pos.z);
        const ahead = _to.dot(_dir);
        if (ahead > 0.5 && ahead < 9 && o.veh.speed > 0.9) {
          desired = Math.min(desired, Math.max(0, (ahead - 4.2) * 0.8));
          if (ahead < 6.5) brakeReason = true;
        } else if (ahead > 0.5 && ahead < 6 && o.veh.speed <= 0.9 && o.priority < t.priority) {
          desired = Math.min(desired, 1.6); // creep past stopped crossing traffic, no deadlock
        }
      }

      // Turnaround-arc entry yield: a U-turn crosses the opposing
      // lane — on through streets (main arc on the oldtown street,
      // oldtown arc on the main road) that lane carries another
      // corridor's through traffic, which the oncoming-lane
      // exemptions above never brake for. Entering the arc against
      // an approaching through vehicle wedged both nose-to-nose in
      // the exit lane. Yield in the entry lane until the conflict
      // zone is clear; once committed (nose at the arc) keep going.
      // (Termini that sat on another route's lane apex — main east
      // on the coast route, port east sharing the coast arc — were
      // moved off the junction instead: no yield rule can clear an
      // arc whose exit lane is another route's through lane.)
      for (const arc of t.routeDef.arcs) {
        let toEntry = arc[0] - t.s;
        if (toEntry < 0) toEntry += t.routeDef.length;
        if (toEntry > 18) continue; // includes already-in-arc (toEntry ~length)
        const stopDist = toEntry - size.length / 2 - 0.7;
        if (stopDist < 0.4) continue; // committed to the arc
        for (const o of this.activeTraffic) {
          if (o === t) continue;
          // Only opposing-lane traffic: that is the lane the arc
          // crosses. Same-direction vehicles are the queue in this
          // lane, and perpendicular crossing traffic (coast route at
          // the main terminus) must yield to the committed arc via
          // the junction rule — yielding the entry queue to it here
          // parked the queue across its path and deadlocked both.
          if (o.hx * _dir.x + o.hz * _dir.z > -0.55) continue;
          const op = o.veh.group.position;
          const dx = arc[2] - op.x, dz = arc[3] - op.z;
          const distC = Math.hypot(dx, dz);
          if (distC > 18) continue;
          const closing = distC > 0.01
            ? (o.hx * dx + o.hz * dz) / distC * o.veh.speed : 0;
          const occupied = distC < 8;
          const approaching = closing > 0.8 && distC / closing < 2.7;
          if (!occupied && !approaching) continue;
          if (o.veh.speed <= 0.35 && t.wait > 6 && t.priority < o.priority) {
            priorityCreep = true; // both stopped yielding: arbitrate
            continue;
          }
          desired = Math.min(desired,
            Math.sqrt(2 * size.brake * 0.8 * Math.max(0, stopDist - 0.4)));
          if (stopDist < 7) brakeReason = true;
          break;
        }
      }

      // Horn reactions + stuck recovery (creep/nudge, never teleport).
      if (t.hornTimer > 0) {
        t.hornTimer -= dt;
        if (t.hornYield > 0) { t.lateralTarget = isBike ? 1.15 : 0.85; desired = Math.max(desired, Math.min(t.speed, t.veh.speed + 1.6)); }
        else desired = Math.min(desired, t.veh.speed * 0.72);
      }
      if (t.veh.speed < 0.35 && ((desired > 2.2 && !brakeReason) || (t.wait > 9 && nearestAheadGap > 4.5))) {
        t.stuckTimer += dt;
        if (t.stuckTimer > 4) { t.creepTimer = 1.8; t.stuckTimer = 0; t.lateralTarget = isBike ? -1.1 : 0.7; }
      } else t.stuckTimer = 0;
      // Priority creep out of a wait cycle (see corridor loop). Latched:
      // t.wait resets as soon as the creep reaches 0.3 m/s, so an unlatched
      // creep inches 0.5 m every 6 s and never clears the junction.
      if (priorityCreep) t.creepTimer = Math.max(t.creepTimer, 2.2);
      // Never creep into a pedestrian/player or the same-route leader's tail.
      if (t.creepTimer > 0) {
        t.creepTimer -= dt;
        if (!pedBlock && leaderGap > 2.5) desired = Math.max(desired, 1.15);
      }

      // Queue-wide deadlock reverse: a long-stopped queue (not at a
      // red light) backs up together so the junction leader can clear.
      if (t.wait > 10 && nearestAheadGap < 7 && !lightStop
        && (t.reverseTimer ?? 0) <= 0
        && this.trafficRearClear(t, playerPos)) t.reverseTimer = 2.6;
      // Deadlock reverse (armed below after a long hard stop): back
      // out of the junction at walking pace to break the wait cycle.
      // Rear corridor re-checked every step: a follower/player/ped
      // closing in behind cancels the reverse instead of being hit.
      if ((t.reverseTimer ?? 0) > 0) {
        if (!this.trafficRearClear(t, playerPos)) {
          t.reverseTimer = 0; desired = Math.min(desired, 0);
        } else {
          t.reverseTimer = (t.reverseTimer ?? 0) - dt;
          desired = -1.2; brakeReason = true; t.creepTimer = 0;
          // Back out along the lane centre: a creep/lateral offset
          // held during reverse sweeps the body sideways into the
          // crossing vehicle the reverse is trying to clear.
          t.lateralTarget = isBike ? 0.55 : 0;
        }
      }
      // Longitudinal control with accel/brake limits (gentler in rain).
      t.desired = desired;
      const dv = desired - t.veh.speed;
      const rate = dv > 0 ? size.accel * (rain > 0 ? 0.72 : 1) : size.brake * (rain > 0 ? 0.85 : 1);
      t.veh.speed += clamp(dv, -rate * dt, rate * dt);
      if (t.veh.speed < 0.02 && desired >= 0 && desired < 0.05) t.veh.speed = 0;
      t.braking = brakeReason || dv < -1.4;
      const waitBefore = t.wait;
      t.wait = t.veh.speed < 0.3 ? t.wait + dt : 0;
      const prevS = t.s, prevLateral = t.lateral;
      const prevYaw = t.veh.group.rotation.y;
      const stepS = t.veh.speed * dt;
      const latDelta = clamp(t.lateralTarget - t.lateral, -dt * 1.5, dt * 1.5);
      // Stationary fast path: a stopped vehicle with no lateral
      // shift does not change pose, so prev/candidate overlap counts
      // are identical by construction. Queues/lights park most of
      // the fleet here; the old code paid 2+ full overlap scans per
      // stopped vehicle per substep for that identity.
      // ...but only once yaw has aligned to the route tangent: a
      // vehicle stopped mid-arc still rotates toward alignment each
      // step (overlap-checked below), and freezing that rotation
      // wedged turnaround knots shut.
      let stationary = stepS === 0 && latDelta === 0;
      if (stationary) {
        routePoint(t.routeDef, t.s, _tmp, _tmp2);
        let dy = Math.atan2(_tmp2.x, _tmp2.z) - prevYaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        if (Math.abs(dy) > 0.01) stationary = false;
      }
      // A stationary vehicle can still BECOME overlapped (player parks
      // into it, spawn overlap at rest): the fast path assumed count 0
      // forever and it sat inside the other body indefinitely. Stagger
      // one overlap scan per stopped vehicle per ~30 frames (perf:
      // ~1 scan/substep for the whole parked fleet); overlapped at
      // rest arms the reverse escape when the rear corridor is clear.
      if (stationary && (this.frame + t.priority) % 30 === 0
        && this.trafficOverlapCount(t) > 0) {
        if (pos.distanceTo(playerPos) > 70) {
          t.active = false; t.retiring = false; t.veh.speed = 0;
          t.veh.group.visible = false; continue;
        }
        if (t.wait > 2 && (t.reverseTimer ?? 0) <= 0
          && this.trafficRearClear(t, playerPos)) t.reverseTimer = 1.2;
      }
      const prevOverlaps = stationary ? 0 : this.trafficOverlapCount(t);
      // Depth invariant for already-overlapped vehicles (see
      // trafficPenetration): count alone let them drive through.
      const prevDepth = prevOverlaps > 0 ? this.trafficPenetration(t) : 0;
      // Spawned/seeded overlapped far from the player: retire hidden
      // instead of driving out through the other vehicle in view later.
      if (prevOverlaps > 0 && pos.distanceTo(playerPos) > 70) {
        t.active = false; t.retiring = false; t.veh.speed = 0;
        t.veh.group.visible = false; continue;
      }
      // Far-away wait-cycle knot (turnaround arc vs through lane):
      // with reverse no longer exempt from the hard stop, a knot
      // 85m+ from the player can cycle for minutes invisibly and
      // starve the whole corridor. Recycle the longest-waiting
      // vehicle through density management (respawn is spacing-
      // and overlap-checked) instead of backing through bodies.
      // Near the player the physical escapes above must resolve it.
      if (t.wait > 40 && pos.distanceTo(playerPos) > 85) {
        t.active = false; t.retiring = false; t.veh.speed = 0;
        t.wait = 0; t.reverseTimer = 0;
        t.veh.group.visible = false; continue;
      }
      if (!stationary) {
      t.s = (t.s + stepS) % t.routeDef.length;
      t.lateral += latDelta;
      const placeAt = (frac: number) => {
        t.s = ((prevS + stepS * frac) % t.routeDef.length
          + t.routeDef.length) % t.routeDef.length;
        t.lateral = prevLateral + latDelta * frac;
        this.placeVehicle(t, dt);
        let dy = t.veh.group.rotation.y - prevYaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        t.veh.group.rotation.y = prevYaw + clamp(dy, -dt * 1.15, dt * 1.15) * frac;
      };
      // Swept lateral candidate (see trafficLateralTry). candCount/
      // candDepth describe the un-shifted candidate pose, computed by
      // the branch that triggers the try.
      let candDepth = prevDepth;
      const lateralTry = (off: number) => this.trafficLateralTry(t, off,
        prevYaw, dt, prevOverlaps, prevDepth, curOverlaps, candDepth);
      placeAt(1);
      // One candidate count (early-exit past prevOverlaps) feeds the
      // static-avoid, deadlock and hard-stop checks below; the old
      // flow recomputed the same pose up to three times, plus a
      // separate static scan inside each lateral try.
      let curOverlaps = this.trafficOverlapCount(t, 0.03, prevOverlaps);
      // Candidate depth only matters when already overlapped (escape
      // must not deepen) or a lateral branch needs its swept bound.
      let curDepth = prevOverlaps > 0 && curOverlaps > 0
        ? this.trafficPenetration(t) : 0;
      candDepth = curDepth;
      // Roadside trees/props encroach on several lanes: steer around
      // within the carriageway (lateral shift) instead of stopping
      // dead or clipping through. Only shifts that keep the whole
      // footprint clear of statics AND vehicles are accepted.
      if (this.trafficStaticHit) {
        const baseLateral = t.lateral;
        if (prevOverlaps === 0) candDepth = this.trafficPenetration(t);
        let avoided = false;
        for (const off of [-0.5, 0.5, -0.9, 0.9]) {
          // Same carriageway cap as deadlock/reverse shifts: uncapped,
          // repeated avoids accumulated -0.9m/step and drove the
          // vehicle 7m off-lane around a building end, through
          // whatever stood beside the road.
          if (Math.abs(baseLateral + off) > 1.6) continue;
          t.lateral = baseLateral;
          const n = lateralTry(off);
          if (!this.trafficStaticHit && n <= prevOverlaps) {
            avoided = true; curOverlaps = n; curDepth = prevDepth; break;
          }
        }
        if (!avoided) { t.lateral = baseLateral; placeAt(1); }
        else t.veh.speed = Math.min(t.veh.speed, Math.max(2.2, t.speed * 0.55));
      }
      // Deadlock escape: nose-to-nose at a turnaround/junction, shift
      // laterally around the stopped vehicle if a clear footprint
      // exists (never through it). Only after a real wait, so normal
      // queues stay in lane.
      if (t.wait > 4 && curOverlaps > prevOverlaps) {
        const baseLateral = t.lateral;
        if (prevOverlaps === 0) candDepth = this.trafficPenetration(t);
        for (const off of [-0.6, 0.6, -1.0, 1.0, -1.45, 1.45]) {
          if (Math.abs(baseLateral + off) > 1.6) continue;
          t.lateral = baseLateral;
          const n = lateralTry(off);
          if (n <= prevOverlaps) {
            curOverlaps = n; curDepth = prevDepth;
            t.veh.speed = Math.min(Math.max(t.veh.speed, 0.8), 1.6);
            break;
          }
          t.lateral = baseLateral; placeAt(1);
        }
      }
      // Hard contact stop: the candidate footprint may not enter a
      // building, another traffic vehicle or an external vehicle.
      // Binary-search the largest clear fraction of this step; a
      // vehicle already overlapped (player drove into it) may only
      // move where the penetration DEPTH does not grow — count alone
      // stayed 1 all the way through a building. Reverse steps are
      // NOT exempt: the old exemption let deadlock reverse back
      // straight through whatever was behind it.
      const depthBlocked = prevOverlaps > 0 && curOverlaps > 0
        && curDepth > prevDepth + 0.0015;
      if (curOverlaps > prevOverlaps || depthBlocked) {
        let lo = 0, hi = 1, loCount = prevOverlaps;
        // Iterations sized to the step: ~2cm resolution, so a creep
        // step needs 1-2 tries instead of a fixed 6 full scans.
        const iters = Math.min(5, Math.max(3,
          Math.ceil(Math.log2(Math.abs(stepS) / 0.02))));
        for (let i = 0; i < iters; i++) {
          const mid = (lo + hi) / 2;
          placeAt(mid);
          const n = this.trafficOverlapCount(t, 0.03, prevOverlaps);
          if (n <= prevOverlaps && (prevOverlaps === 0 || n === 0
            || this.trafficPenetration(t) <= prevDepth + 0.0015)) {
            lo = mid; loCount = n;
          } else hi = mid;
        }
        placeAt(lo);
        curOverlaps = loCount;
        if (lo < 0.9 && stepS < 0) {
          candDepth = prevDepth;
          // Reverse pinned by a vehicle beside the arc (corner sweep,
          // not the rear corridor): shift laterally to a clear
          // footprint and keep backing out instead of grinding at
          // contact until the timer expires and the cycle repeats.
          const baseLateral = t.lateral;
          for (const off of [-0.6, 0.6, -1.0, 1.0, -1.45, 1.45]) {
            if (Math.abs(baseLateral + off) > 1.6) continue;
            t.lateral = baseLateral;
            const n = lateralTry(off);
            if (n <= prevOverlaps) {
              curOverlaps = n;
              t.lateralTarget = t.lateral;
              break;
            }
            t.lateral = baseLateral; placeAt(lo);
          }
        }
        // Pinned at contact: the binary search placed the vehicle at
        // the largest clear fraction lo, so curOverlaps is back at or
        // below prevOverlaps by construction — gating this branch on
        // curOverlaps > prevOverlaps made it dead code. The pinned
        // leader kept its commanded speed (a delivery van sat frozen
        // at a turnaround knot reporting 6.3 m/s), its wait clock
        // never accumulated, so priority creep / deadlock reverse /
        // far-knot recycle never armed for it, and followers chasing
        // the phantom leader speed compressed the queue to bumper
        // contact, closing the rear corridor reverse needs. Cap the
        // speed to the fraction actually travelled and accumulate
        // wait from the pinned step, not the commanded speed (which
        // re-accelerates past 0.3 m/s within a few substeps and
        // would reset the clock every cycle).
        if (lo < 0.9) {
          t.veh.speed *= lo; t.braking = true; t.creepTimer = 0;
          t.wait = waitBefore + dt;
          if (stepS < 0) {
            // Reverse hard-stopped at contact behind: hold position
            // (binary search already placed it clear) and let the
            // reverse timer run out / the follower back away and
            // reopen the gap. Cancelling + resetting the wait clock
            // re-created the junction gridlock reverse exists to break.
          } else if (t.wait > 10 && !lightStop
            && (t.reverseTimer ?? 0) <= 0
            && this.trafficRearClear(t, playerPos)) {
            // Long hard stop in a junction wait cycle: reverse out,
            // only with a clear rear corridor. (Priority creep
            // through the other vehicle is exactly the "xuyên xe"
            // defect; backing up is the physical escape.)
            t.reverseTimer = 2.6;
          }
        }
      }
      }
      t.hx = Math.sin(t.veh.group.rotation.y); t.hz = Math.cos(t.veh.group.rotation.y);
      t.veh.steer = clamp((t.lateralTarget - t.lateral) * 0.35, -1, 1);

      if (t.retiring && pos.distanceTo(playerPos) > 85) {
        t.active = false; t.retiring = false; t.veh.speed = 0; t.veh.group.visible = false;
        continue;
      }
      const dist = pos.distanceTo(playerPos);
      const visible = dist < (quality < 0.75 ? 76 : quality < 0.95 ? 150 : 210); // preset draw budget; sim continues off-screen
      t.veh.group.visible = visible;
      if (visible) {
        const q = clamp(0.55 + 0.45 * quality, 0.65, 1.15);
        const ultraD = quality < 0.75 ? 46 : quality < 0.95 ? 78 : 105;
        // '+' hysteresis (see NPC LOD above): '-' flipped traffic LOD
        // every update inside the band under each threshold. Low ultra
        // enters at 46m (was 52): body+axles merged, wheel spin is
        // invisible there, and the stable far band must not raise draw.
        t.veh.setLOD(dist < 34 * q + (t.veh.lod === 0 ? 4 : 0) ? 0
          : dist < ultraD + (t.veh.lod <= 1 ? 5 : 0) ? 1 : 2);
        t.visualAcc += dt;
        if (dist < 150 || this.frame % 2 === 0) {
          t.veh.updateVisual(Math.min(0.1, t.visualAcc), t.braking, night || rain > 0);
          t.visualAcc = 0;
        }
      }
    }
  }

  update(dt: number, time: number, weather: string, playerPos: THREE.Vector3, quality = 1, context?: NPCContext) {
    const step = clamp(dt, 0, 0.1);
    this.simTime += step;
    this.frame++;
    this.pathBudget = 4; // pathfinding spread over frames, no decision spike
    if (context?.progress) this.progress = context.progress;
    if (context?.vehicleObstacles) this.vehicleObstacles = context.vehicleObstacles;
    // Player velocity: explicit context wins, otherwise inferred from motion
    // (teleports ignored). Fast motion implies a vehicle for NPC reactions.
    if (context?.playerVelocity) {
      this.playerVel.copy(context.playerVelocity);
    } else if (step > 0) {
      _to.copy(playerPos).sub(this.lastPlayerPos); _to.y = 0;
      if (_to.length() < 30) {
        _to.multiplyScalar(1 / step);
        this.playerVel.lerp(_to, 1 - Math.exp(-step * 7));
      } else this.playerVel.set(0, 0, 0);
    }
    this.curPlayerSpeed = this.playerVel.length();
    this.curRain = rainLevel(weather);
    this.playerInVehicle = context?.playerInVehicle ?? this.curPlayerSpeed > 7.5;
    this.lastPlayerPos.copy(playerPos);
    if (context?.hornAt !== undefined && context.hornAt !== this.lastHornAt) {
      this.lastHornAt = context.hornAt;
      this.notifyHorn(context.hornPos ?? playerPos);
    }
    // Time/weather jumps re-decide schedules immediately (staggered by budget).
    if (this.lastTime >= 0 && (Math.abs(time - this.lastTime) > 0.3 || weather !== this.lastWeather)) {
      for (const a of this.agents as AgentInternal[]) a.decisionTimer = Math.min(a.decisionTimer, a.framePhase * 0.12);
    }
    this.lastTime = time; this.lastWeather = weather;

    const crowdTierMax = quality >= 0.95 ? 2 : quality >= 0.75 ? 1 : 0;
    this.crowdTierMax = crowdTierMax;
    this.activeTraffic.length = 0;
    for (const t of this.traffic as TrafficInternal[]) if (t.active) this.activeTraffic.push(t);
    this.nearAgents.length = 0;
    for (const a of this.agents as AgentInternal[]) {
      if (a.crowdTier > crowdTierMax) continue;
      const pos = a.char.group.position;
      const dx = pos.x - playerPos.x, dz = pos.z - playerPos.z;
      if (dx * dx + dz * dz < 9025) this.nearAgents.push(a); // <95m
    }
    for (const a of this.agents as AgentInternal[]) {
      if (a.crowdTier > crowdTierMax) {
        // Quality dropped below this agent's tier: it leaves the world, so
        // it must not keep holding a seat (5 seats stayed claimed forever
        // after a High->Low drop) and must re-decide on return instead of
        // resuming a stale 'sit' with no seat under it.
        if (a.seatIdx >= 0 && this.seatOwner[a.seatIdx] === a.def.id)
          this.seatOwner[a.seatIdx] = null;
        a.seatIdx = -1; a.destKey = ''; a.pendingDest = null;
        a.char.group.visible = false; continue;
      }
      const pos = a.char.group.position;
      const ddx = pos.x - playerPos.x, ddz = pos.z - playerPos.z;
      const dist2 = ddx * ddx + ddz * ddz;
      // Far agents simulate in accumulated chunks; near agents every frame.
      // 95m covers the whole visible range (<=92m Low) + dodge radius, so
      // chunking only ever touches off-screen agents.
      a.simAcc += step;
      const stride = dist2 < 9025 ? 0 : dist2 < 25600 ? 0.1 : dist2 < 57600 ? 0.2 : 0.34;
      if (a.simAcc >= stride) {
        this.updateAgent(a, Math.min(0.5, a.simAcc), time, weather, playerPos, quality);
        a.simAcc = 0;
      }
    }
    if (this.frame % 10 === 0) this.socialPass(playerPos); // cheap now: squared dist + early-outs
    this.updateHeroPool(step, playerPos, quality);
    // Traffic contact/queue logic is tuned for <=1/30 steps: a 0.1s
    // step moves a car >1m and collapses junction gaps into gridlock.
    {const n=Math.min(4,Math.max(1,Math.ceil(step/(1/30))));
     for(let i=0;i<n;i++)this.updateTraffic(step/n,time,weather,playerPos,quality,i===0);}
  }

  private heroAppearance(a: AgentInternal): Appearance {
    const lk = a.char.look, h = hashSeed(this.seed, a.def.id, 'hero');
    return {
      skin: a.char.skinTone, hair: a.char.hairTone,
      hairStyle: lk.female ? (lk.hair === 'bun' ? 4 : 2) : (lk.hair === 'buzz' ? 3 : lk.hair === 'sidepart' || lk.hair === 'fringe' ? 1 : 0),
      face: h % 3, shirt: a.char.shirtTone, pants: a.char.pantsTone,
      shoes: lk.shoes ?? '#e8e4da',
      hat: lk.hat === 'cap' || lk.hat === 'bucket' ? 1 : lk.hat === 'conical' ? 2 : 0,
      glasses: lk.glasses ? 1 : 0,
      backpack: lk.backpack ? 1 + (h % 2) : 0, // only 2 backpack variants render; 3 duplicated 1
      accessory: h % 4 === 0 ? 1 : 0,
    };
  }
  private heroAnim(a: AgentInternal): string {
    if (a.curAnim === 'greet') return 'wave';
    if (a.curAnim === 'walk') return 'walk';
    if (a.curAnim === 'sit') return 'sit';
    if (a.curAnim === 'sleep') return 'idle';
    if (a.curAnim === 'exercise') return hashSeed(a.def.id, 'ex') % 3 === 0 ? 'dance' : 'idle';
    // Behaviour variety in still poses, rotating slowly per agent so the
    // foreground never reads as a row of identical idle mannequins.
    const bucket = Math.floor(this.simTime / 13) + hashSeed(a.def.id, 'pose') % 7;
    if (a.reactTimer > 0) return HERO_REACT[bucket % HERO_REACT.length];
    if (a.curAnim === 'work') return HERO_WORK[bucket % HERO_WORK.length];
    // Mostly idle/phone: foreground NPCs waving/photographing at nobody
    // on a 13 s rotation read as stiff mannequin theatre.
    return HERO_IDLE[bucket % HERO_IDLE.length];
  }
  private makeHeroSlot(female: boolean) {
    // glbOnly: no procedural fallback build (the 60-100ms spawn spike);
    // the slot is hidden and only assigned once the GLB is ready, with
    // LightNPC covering the agent meanwhile.
    const char = new Character({
      skin: '#c98d64', hair: '#241a16', hairStyle: female ? 2 : 0, face: 0,
      shirt: '#7a8a99', pants: '#33404d', shoes: '#e8e4da',
      hat: 0, glasses: 0, backpack: 0, accessory: 0,
    }, '', { lod: true, glbOnly: true }); // ~30k tri LOD GLB, same rig/mocap as hero
    char.nameTag.visible = false;
    char.group.visible = false;
    this.group.add(char.group);
    const slot = { char, female, agent: null as AgentInternal | null, appKey: undefined as string | undefined };
    this.heroPool.push(slot);
    return slot;
  }
  /** Prewarm one slot per gender during boot/menu so the GLB fetch/parse
   *  and first assignment never land inside gameplay. Creation itself is
   *  now cheap (glbOnly); the asset load is async. */
  prewarmHeroes() {
    if (typeof document === 'undefined') return 0;
    let made = 0;
    for (const female of [false, true]) {
      if (!this.heroPool.some(s2 => s2.female === female)) { this.makeHeroSlot(female); made++; }
    }
    return made;
  }
  private updateHeroPool(dt: number, playerPos: THREE.Vector3, quality: number) {
    if (typeof document === 'undefined') return; // headless sim/tests: LightNPC only
    this.heroCap = quality >= 0.95 ? 3 : quality >= 0.75 ? 2 : 1; // each hero ~120 meshes: Low nearest 1 GLB hero, rest near-LOD LightNPC
    // Stagger creation (procedural fallback build) ONE per frame and only
    // as many slots as the cap can use (x2 for gender matching): building
    // 12 Characters in the first 4 gameplay frames was a spawn hitch, and
    // unassigned slots are hidden dead weight. LightNPC covers meanwhile.
    let made = 0;
    while (this.heroPool.length < this.heroCap * 2 && made < 1) {
      this.makeHeroSlot(this.heroPool.length % 2 === 1);
      made++;
    }
    const agents = this.agents as AgentInternal[];
    // Assignment/release bookkeeping at 5Hz (filter/sort/map over agents
    // every frame was allocation churn); sync+animate below stays per-frame.
    this.heroTimer -= dt;
    if (this.heroTimer <= 0) {
    this.heroTimer = 0.2;
    // Release far/hidden assignments (hysteresis 17 -> 21 m).
    for (const slot of this.heroPool) {
      const a = slot.agent; if (!a) continue;
      const pos = a.char.group.position;
      const d = Math.hypot(pos.x - playerPos.x, pos.z - playerPos.z);
      if (d > 16 || a.homeHidden || !a.char.group.visible) {
        a.heroSlot = -1; a.char.setHeroHidden(false);
        slot.agent = null; slot.char.group.visible = false;
      }
    }
    // Quality drop: release farthest slots above the new cap immediately,
    // otherwise Low inherits High's hero count (draw/tri budget blown).
    const assigned = this.heroPool.filter(s2 => s2.agent)
      .sort((a2, b2) => Math.hypot(b2.agent!.char.group.position.x - playerPos.x,
        b2.agent!.char.group.position.z - playerPos.z) -
        Math.hypot(a2.agent!.char.group.position.x - playerPos.x,
        a2.agent!.char.group.position.z - playerPos.z));
    for (const slot of assigned.slice(this.heroCap)) {
      slot.agent!.heroSlot = -1; slot.agent!.char.setHeroHidden(false);
      slot.agent = null; slot.char.group.visible = false;
    }
    // Assign nearest unassigned visible agents to free gender-matched slots.
    const active = this.heroPool.filter(s2 => s2.agent).length;
    if (active < this.heroCap) {
      const cand = agents
        .filter(a => a.heroSlot < 0 && a.char.group.visible && !a.homeHidden)
        .map(a => ({ a, d: Math.hypot(a.char.group.position.x - playerPos.x, a.char.group.position.z - playerPos.z) - (a.important ? 6 : 0) }))
        .filter(c => c.d < 13)
        .sort((x, y) => x.d - y.d);
      let n = active;
      for (const c of cand) {
        if (n >= this.heroCap) break;
        const female = !!c.a.char.look.female;
        // Only assign once the GLB is ready: a glbOnly slot has no
        // procedural body to show while loading, and hiding the LightNPC
        // for an invisible hero would pop the agent out of the world.
        const slot = this.heroPool.find(s2 => !s2.agent && s2.female === female && s2.char.assetReady);
        if (!slot) continue;
        slot.agent = c.a;
        c.a.heroSlot = this.heroPool.indexOf(slot);
        c.a.char.setHeroHidden(true);
        const appearance = this.heroAppearance(c.a);
        const appKey = JSON.stringify(appearance);
        if (slot.appKey !== appKey) {
          slot.appKey = appKey;
          slot.char.setAppearance(appearance);
          // Accessories rebuilt above re-add small casters; trim again so
          // the shadow pass only draws large hero parts.
          slot.char.trimShadowCasters(4000);
        }
        slot.char.nameTag.visible = false;
        slot.char.group.visible = true;
        n++;
      }
    }
    }
    // Position-sync assigned slots on the sim step; pose advances on
    // the render frame via animateHeroes (round7: hero mocap at the
    // 30/60Hz governor rate juddered against 90-240Hz rendering, and
    // re-ran per fixed step below 60fps for one visible pose).
    this.syncHeroes();
  }
  private syncHeroes() {
    for (const slot of this.heroPool) {
      const a = slot.agent; if (!a) continue;
      const src = a.char.group;
      slot.char.group.position.copy(src.position);
      // Hero sit clip is authored for a standard chair; lift/lower onto
      // the actual bench/stool top so the GLB pelvis meets the seat.
      if (a.curAnim === 'sit')
        slot.char.group.position.y += clamp(a.char.seatY - 0.485, -0.08, 0.08);
      slot.char.group.rotation.y = src.rotation.y;
      const lk = a.char.look;
      slot.char.group.scale.set(clamp(lk.build, 0.92, 1.08), lk.height, clamp(lk.build, 0.92, 1.08));
    }
  }
  /** Advance hero-slot mocap by one rendered frame's dt. Game calls
   *  this only while unpaused, so pause freezes hero poses with the
   *  sim. Mocap blend/foot rate handled inside Character; speed drives
   *  walk clip rate = foot lock. */
  animateHeroes(dt: number) {
    if (!(dt > 0)) return;
    this.syncHeroes();
    for (const slot of this.heroPool) {
      const a = slot.agent; if (!a) continue;
      const ha = this.heroAnim(a);
      slot.char.update(dt, ha, ha === 'walk' ? a.curSpeed : 0); // idle hero must not walk in place
    }
  }
  nearest(pos: THREE.Vector3, max = 4) {
    let best: AgentInternal | null = null, bd = max;
    for (const a of this.agents as AgentInternal[]) {
      if (a.homeHidden || a.crowdTier > this.crowdTierMax) continue; // never offer talk with an invisible gated crowd NPC
      const d = a.char.group.position.distanceTo(pos);
      if (d < bd) { bd = d; best = a; }
    }
    if (best) {
      best.faceYaw = Math.atan2(pos.x - best.char.group.position.x, pos.z - best.char.group.position.z);
      if (!best.pendingLine || best.pendingScore !== progressScore(this.progress))
        this.refreshPendingLine(best, this.lastTime >= 0 ? this.lastTime : 12, this.lastWeather);
    }
    return best;
  }

  stats() {
    const agents = this.agents as AgentInternal[];
    const traffic = this.traffic as TrafficInternal[];
    let named = 0, crowd = 0, crowdVisible = 0, visible = 0, sheltering = 0, sleeping = 0;
    for (const a of agents) {
      if (!a.ambient) named++;
      if (a.crowdTier >= 0) { crowd++; if (a.char.group.visible) crowdVisible++; }
      if (a.char.group.visible) visible++;
      if (a.activity === 'shelter') sheltering++;
      if (a.activity === 'sleep') sleeping++;
    }
    let tActive = 0, tVisible = 0, tQueued = 0;
    for (const t of traffic) {
      if (!t.active) continue;
      tActive++;
      if (t.veh.group.visible) tVisible++;
      if (t.veh.speed < 0.4) tQueued++;
    }
    let hero = 0, heroReady = 0;
    for (const s2 of this.heroPool) if (s2.agent) { hero++; if (s2.char.assetReady) heroReady++; }
    return {
      npcTotal: agents.length,
      npcNamed: named,
      npcAmbient: agents.length - named,
      npcCrowd: crowd,
      npcCrowdVisible: crowdVisible,
      npcVisible: visible,
      npcHero: hero,
      npcHeroReady: heroReady,
      npcSheltering: sheltering,
      npcSleeping: sleeping,
      trafficPool: traffic.length,
      trafficActive: tActive,
      trafficVisible: tVisible,
      trafficTarget: this.trafficTarget,
      trafficQueued: tQueued,
      graphNodes: GRAPH.length,
      lightStates: LIGHTS.map(l => trafficLightState(l.group, this.simTime)),
    };
  }
}
