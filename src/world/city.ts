import * as THREE from 'three';
import { assetUrl } from '../core/assetVersion';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { seededRandom } from '../core/systems';

// hw/hd: axis-aligned extents (spatial hash/camera/LOS). r: exact radius
// for round solids — life.ts tests those circle-vs-circle so the square
// corners never block empty air (tower/fountain/lighthouse). obb: exact
// rotated footprint for long props (bench/planter/fence) — life.ts tests
// circle-vs-OBB so segment-square corners never seal a passable gap.
export type Collider={x:number;z:number;hw:number;hd:number;y0:number;y1:number;id:string;r?:number;obb?:{ux:number;uz:number;hl:number;hw:number}};
export type Interactable={id:string;label:string;x:number;y:number;z:number;kind:string;data?:any};
export type District={name:string;x:number;z:number;radius:number;desc:string;ambient:string};
export const DISTRICTS:District[]=[
 {name:'Trung Tâm Ánh Dương',x:0,z:0,radius:105,desc:'Cao ốc, quảng trường và phố đi bộ ven sông',ambient:'city'},
 {name:'Phố Cũ Vĩnh An',x:-185,z:35,radius:90,desc:'Hẻm nhỏ, nhà ống, chợ và quán ăn lâu năm',ambient:'market'},
 {name:'Vịnh Lam',x:205,z:95,radius:95,desc:'Bãi biển, cầu tàu và đường ven biển',ambient:'sea'},
 {name:'Đèo Hải Vân',x:-35,z:-225,radius:115,desc:'Đường đèo, hầm núi, suối và thác',ambient:'mountain'},
 {name:'Cảng Đông Thành',x:225,z:-85,radius:95,desc:'Bến cảng, container, kho và cần cẩu',ambient:'port'},
 {name:'Ngoại Ô An Bình',x:-225,z:185,radius:100,desc:'Đồng lúa, kênh rạch, nhà vườn và bến thuyền',ambient:'rural'}];
export function districtAt(x:number,z:number){ let best=DISTRICTS[0],bd=1e18;
 // Squared distance: same nearest district (monotonic), no hypot in the
 // per-fixed-step ambient/music lookup.
 for(const d of DISTRICTS){const dx=x-d.x,dz=z-d.z,dist=dx*dx+dz*dz;
  if(dist<bd){bd=dist;best=d;}} return best; }
export const groundHeight=(x:number,z:number)=>{ // smooth pass / hills, flat city elsewhere
 if(!Number.isFinite(x)||!Number.isFinite(z))return 0; // r22: NaN feet poisoned every floor query downstream
 // Far from the pass both gaussians are <2e-11 m: skip exp/sin/cos (this
 // runs inside every surfaceHeight floor query, ~40x per NPC update).
 const qx=(x+35)/150,qz=(z+225)/130;
 if(qx*qx+qz*qz>25)return 0;
 const pass=Math.exp(-(((x+35)/95)**2+((z+225)/80)**2)); const hill=Math.sin(x*.018)*Math.cos(z*.015)*1.2*Math.exp(-(qx*qx+qz*qz));
 return pass*13+hill; };
// ---- Raised-surface registry ---------------------------------------------
// Every walkable top above the terrain (platform/deck/pier/boardwalk/
// bridge/curb/step/porch/bund/road slab...) registers itself next to its
// geometry via CityBuilder.surf*(); buildCitySteps publishes the list here.
// surfaceHeight() is the ONE floor query for player/NPC/vehicle/props:
// with a refY (current feet) it only returns tops reachable by a step of
// at most stepUp, so nobody teleports onto the pier/bridge from the side
// or pops onto a deck overhead while walking underneath it. Without refY
// it returns the highest top (spawn/teleport/marker placement).
export const MAX_STEP_UP=.62;      // player/NPC step-up limit (m)
export const VEHICLE_STEP_UP=.5;   // vehicles mount curbs/boardwalk, not stairs
export type Surface={name:string;kind:'rect'|'disc'|'dome'|'seg'|'arch';
 x:number;z:number;hw:number;hd:number;top:number;ry:number;
 x2:number;z2:number;off:number;amp:number;vehicle:boolean;reach?:number;
 // Index-time caches (surfaces are immutable once registered):
 cosRy?:number;sinRy?:number;dx?:number;dz?:number;len2?:number;domeAmp?:number};
let activeSurfaces:Surface[]=[];
export function publishSurfaces(list:Surface[]){activeSurfaces=list;}
export function surfaceCount(){return activeSurfaces.length;}
// Spatial index over the surface registry: surfaceHeight is the floor
// query for player/NPC/traffic/vehicle/camera (~40-60 calls per sim
// update) and the old linear scan walked all ~880 surfaces per call
// (21-28us each on the QA box = the single biggest fixed-update CPU
// item). Each surface is inserted into every 24m cell its exact
// footprint bbox overlaps; a query then tests only its own cell plus
// the few oversized surfaces. Result is the same max() over the same
// exact shape tests, so heights are bit-identical. The registry is
// append-only during the sliced city build (publishSurfaces hands over
// the live array), so indexing is incremental: new tail entries are
// folded in on the next query, a replaced list rebuilds from scratch.
const SURF_CELL=24;
let surfGrid=new Map<number,Surface[]>(),surfBig:Surface[]=[];
// Parallel bbox per oversized surface (x0,z0,x1,z1) for a cheap reject
// before the exact shape test on the always-scanned list.
let surfBigBox:number[]=[];
let surfIndexed=0,surfList:Surface[]|null=null;
export function surfaceIndexStats(){
 if(surfList!==activeSurfaces||surfIndexed!==activeSurfaces.length)indexSurfaces();
 let entries=0,maxCell=0;
 for(const cell of surfGrid.values()){entries+=cell.length;if(cell.length>maxCell)maxCell=cell.length;}
 return {surfaces:activeSurfaces.length,cells:surfGrid.size,entries,big:surfBig.length,maxCell};}
function indexSurfaces(){
 // r22: truncating the SAME published list in place (length shrink)
 // used to leave stale grid entries — removed decks stayed walkable.
 if(surfList!==activeSurfaces||surfIndexed>activeSurfaces.length){surfGrid=new Map();surfBig=[];surfBigBox=[];surfIndexed=0;surfList=activeSurfaces;}
 const put=(s:Surface,cx:number,cz:number)=>{
  const k=(cx<<16)^(cz&0xffff);let cell=surfGrid.get(k);
  if(!cell){cell=[];surfGrid.set(k,cell);}cell.push(s);};
 for(let i=surfIndexed;i<activeSurfaces.length;i++){const s=activeSurfaces[i];
  if(s.ry){s.cosRy=Math.cos(s.ry);s.sinRy=Math.sin(s.ry);}
  // Dome amplitude is constant per surface; surfaceTopAt used to call
  // groundHeight(centre) (exp/sin/cos near the pass) on every floor query.
  if(s.kind==='dome')s.domeAmp=s.top-groundHeight(s.x,s.z);
  if(s.kind==='seg'){
   s.dx=s.x2-s.x;s.dz=s.z2-s.z;s.len2=s.dx*s.dx+s.dz*s.dz;
   // Insert along the capsule, not its bbox: a long diagonal road seg
   // bbox covers ~10x its real cells and used to land on the big list.
   // Any point within hw of the segment is within hw+step/2 of a
   // sample, so sample discs of that radius cover the footprint.
   const len=Math.sqrt(s.len2),step=SURF_CELL/2,rad=s.hw+step/2;
   const seen=new Set<number>();
   const n=Math.max(1,Math.ceil(len/step));
   for(let j=0;j<=n;j++){const t=j/n,px=s.x+s.dx*t,pz=s.z+s.dz*t;
    const cx0=Math.floor((px-rad)/SURF_CELL),cx1=Math.floor((px+rad)/SURF_CELL);
    const cz0=Math.floor((pz-rad)/SURF_CELL),cz1=Math.floor((pz+rad)/SURF_CELL);
    for(let cx=cx0;cx<=cx1;cx++)for(let cz=cz0;cz<=cz1;cz++){
     const k=(cx<<16)^(cz&0xffff);if(seen.has(k))continue;seen.add(k);put(s,cx,cz);}}
   continue;}
  let x0:number,z0:number,x1:number,z1:number;
  if(s.kind==='rect'&&s.ry){const c=Math.abs(s.cosRy!),sn=Math.abs(s.sinRy!);
   const ex=s.hw*c+s.hd*sn,ez=s.hw*sn+s.hd*c;
   x0=s.x-ex;x1=s.x+ex;z0=s.z-ez;z1=s.z+ez;}
  else{x0=s.x-s.hw;x1=s.x+s.hw;z0=s.z-s.hd;z1=s.z+s.hd;} // disc/dome/arch/axis rect
  const cx0=Math.floor(x0/SURF_CELL),cx1=Math.floor(x1/SURF_CELL);
  const cz0=Math.floor(z0/SURF_CELL),cz1=Math.floor(z1/SURF_CELL);
  if((cx1-cx0+1)*(cz1-cz0+1)>96){surfBig.push(s);surfBigBox.push(x0,z0,x1,z1);continue;}
  for(let cx=cx0;cx<=cx1;cx++)for(let cz=cz0;cz<=cz1;cz++)put(s,cx,cz);}
 surfIndexed=activeSurfaces.length;}
function surfaceTopAt(s:Surface,x:number,z:number,groundY:number):number|null{
 if(s.kind==='disc'||s.kind==='dome'){
  const dx=x-s.x,dz=z-s.z,d2=dx*dx+dz*dz;
  if(d2>s.hw*s.hw)return null;
  return s.kind==='disc'?(s.off?groundY+s.off:s.top)
   :groundY+(s.domeAmp??(s.top-groundHeight(s.x,s.z)))*(1-d2/(s.hw*s.hw));}
 if(s.kind==='seg'){
  const dx=s.dx??(s.x2-s.x),dz=s.dz??(s.z2-s.z),len2=s.len2??(dx*dx+dz*dz);
  const t=len2?Math.max(0,Math.min(1,((x-s.x)*dx+(z-s.z)*dz)/len2)):0;
  const ex=x-(s.x+dx*t),ez=z-(s.z+dz*t);
  if(ex*ex+ez*ez>s.hw*s.hw)return null;
  return groundY+s.off;}
 if(s.kind==='arch'){ // axis-aligned arched deck: x2=z start, z2=span
  if(Math.abs(x-s.x)>s.hw||Math.abs(z-s.z)>s.hd)return null;
  return s.top+s.amp*Math.sin(Math.PI*Math.max(0,Math.min(1,(z-s.x2)/s.z2)));}
 // rect, optionally rotated by ry around the centre
 let lx=x-s.x,lz=z-s.z;
 if(s.ry){const c=s.cosRy??Math.cos(s.ry),sn=s.sinRy??Math.sin(s.ry);
  const rx=lx*c-lz*sn;lz=lx*sn+lz*c;lx=rx;}
 if(Math.abs(lx)>s.hw||Math.abs(lz)>s.hd)return null;
 return s.off?groundY+s.off:s.top;}
export function surfaceHeight(x:number,z:number,refY?:number,stepUp=MAX_STEP_UP,vehicle=false){
 if(!Number.isFinite(x)||!Number.isFinite(z))return 0; // r22: never hand NaN back as a floor
 if(surfList!==activeSurfaces||surfIndexed!==activeSurfaces.length)indexSurfaces();
 const groundY=groundHeight(x,z);let best=groundY;
 // r22: a NaN refY/stepUp made h>refY+stepUp always false, bypassing
 // the step-up gate and popping feet onto the overhead deck. Invalid
 // refY = standing on the terrain; invalid stepUp = the default step.
 const ref=refY===undefined?undefined:Number.isFinite(refY)?refY:groundY;
 // r24: a negative stepUp made h>ref+step reject even the deck under
 // the feet (standing top 3.6, step -1 -> floor read as terrain).
 const step=Number.isFinite(stepUp)?Math.max(0,stepUp):MAX_STEP_UP;
 const cell=surfGrid.get((Math.floor(x/SURF_CELL)<<16)^(Math.floor(z/SURF_CELL)&0xffff));
 // r27: a degenerate registration (dome r=0, arch span=0, NaN top/off)
 // made surfaceTopAt return NaN; NaN<=best is false, so best became
 // NaN and the floor query poisoned feet/camera for that spot.
 if(cell)for(const s of cell){
  if(vehicle&&!s.vehicle)continue;
  const h=surfaceTopAt(s,x,z,groundY);if(h===null||!Number.isFinite(h)||h<=best)continue;
  if(ref!==undefined&&h>ref+step)continue;
  best=h;}
 for(let i=0;i<surfBig.length;i++){const s=surfBig[i];
  if(vehicle&&!s.vehicle)continue;
  const b=i*4;
  if(x<surfBigBox[b]||x>surfBigBox[b+2]||z<surfBigBox[b+1]||z>surfBigBox[b+3])continue;
  const h=surfaceTopAt(s,x,z,groundY);if(h===null||!Number.isFinite(h)||h<=best)continue;
  if(ref!==undefined&&h>ref+step)continue;
  best=h;}
 return best;}
// Smooth visual step: physics feet snap to the new top in one frame, the
// rendered body rises fast but continuously (no pop, no long sink).
// Prop placement base: highest registered top within 1.3m of terrain
// (bench/lamp/crate ON a deck), never a deck overhead (bridge 3.6m).
export const propBaseY=(x:number,z:number)=>surfaceHeight(x,z,groundHeight(x,z)+1.3-MAX_STEP_UP);
export function stepVisualY(cur:number,target:number,dt:number){
 // r22: NaN dt/target made the rendered body NaN for the session;
 // negative dt rose away from the floor. Invalid = hold / recover.
 if(!Number.isFinite(target))return Number.isFinite(cur)?cur:0;
 if(!Number.isFinite(cur))return target;
 const d=Number.isFinite(dt)&&dt>0?dt:0;
 if(target>cur)return cur+(target-cur)*(1-Math.exp(-d*14));
 return Math.max(target,cur-10*d);}

function canvasTexture(w:number,h:number,draw:(c:CanvasRenderingContext2D,w:number,h:number)=>void,repeat=1){
 if(typeof document==='undefined')return new THREE.Texture(); // headless audit/tests
 const cv=document.createElement('canvas');cv.width=w;cv.height=h;const c=cv.getContext('2d')!;draw(c,w,h);
 const t=new THREE.CanvasTexture(cv);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(repeat,repeat);
 t.anisotropy=4; // grazing-angle ground/foliage stays readable (three clamps to GPU max)
 t.colorSpace=THREE.SRGBColorSpace;return t; }
// Facade variants: window rhythm / shutters / tile band / staining differ per seed so
// neighbouring boxes stop reading as one repeated texture. Materials are cached by
// (palette, variant) and per-building scale is baked into geometry UVs (see building()).
// Wall-only facade texture: plaster/stone/tile variation, stains, cracks and a
// grime base. Windows are NOT painted here any more — building() places real
// recessed 3D frames/glass/sills/AC so fronts have actual depth and the lit
// windows stop reading as a uniform yellow grid.
function facadeTexture(base:string,trim:string,seed:number){ const rnd=seededRandom(seed); const variant=Math.abs(seed)%4;
 return canvasTexture(1024,1024,(c,w,h)=>{
 c.fillStyle=base;c.fillRect(0,0,w,h);
 for(let i=0;i<24;i++){c.fillStyle=`rgba(${90+rnd()*70|0},${80+rnd()*55|0},${60+rnd()*45|0},${.015+rnd()*.03})`;
   c.beginPath();c.ellipse(rnd()*w,rnd()*h,18+rnd()*46,13+rnd()*32,rnd()*3,0,7);c.fill();} // faint mottling only: big ellipses printed as circles on the wall
 for(let i=0;i<1500;i++){c.fillStyle=`rgba(${40+rnd()*60|0},${35+rnd()*45|0},${30+rnd()*35|0},${.02+rnd()*.05})`;c.fillRect(rnd()*w,rnd()*h,2,2);}
 // large tonal patchwork first: repaired render fields, never one flat fill
 for(let i=0;i<11;i++){const x=rnd()*w,y=rnd()*h,pw=70+rnd()*170,ph=50+rnd()*130;
   c.fillStyle=rnd()>.5?`rgba(255,250,238,${.03+rnd()*.04})`:`rgba(52,46,38,${.05+rnd()*.06})`; // r17 dirt patches halved: r8 rectangles printed as pasted cards on towers
   c.fillRect(x,y,pw,ph);c.strokeStyle='rgba(66,58,48,.08)';c.lineWidth=1;c.strokeRect(x,y,pw,ph);}
 c.strokeStyle='rgba(70,62,52,.16)';c.lineWidth=1.6; // vertical panel seams, readable at street distance
 for(let x=64;x<w;x+=128){const sg2=c.createLinearGradient(x-14,0,x+14,0); // AO falloff either side of the seam
   sg2.addColorStop(0,'rgba(40,36,30,0)');sg2.addColorStop(.5,'rgba(40,36,30,.07)');sg2.addColorStop(1,'rgba(40,36,30,0)');
   c.fillStyle=sg2;c.fillRect(x-14,0,28,h);
   c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();}
 if(variant===2){c.strokeStyle='rgba(70,60,50,.11)';c.lineWidth=1.2; // tiled old-town wall
   for(let y=0;y<h;y+=26){c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();}
   for(let x=0;x<w;x+=52){c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();}
   for(let i=0;i<10;i++){c.fillStyle=`rgba(96,72,54,${.05+rnd()*.08})`;c.fillRect((rnd()*10|0)*52,(rnd()*20|0)*26,52,26);}}
 for(let i=0;i<5;i++){const x=rnd()*w,bw2=90+rnd()*220; // r43c soft vertical tonal bands break the flat wall field
   c.fillStyle=rnd()>.5?`rgba(255,248,232,${.03+rnd()*.035})`:`rgba(46,42,36,${.035+rnd()*.04})`;c.fillRect(x,0,bw2,h);}
 if(variant===3){c.fillStyle='rgba(255,255,255,.055)';for(let x=10;x<w;x+=88+((x*7)%5)*13)c.fillRect(x,0,16,h); // r43c irregular pilaster pitch
   c.fillStyle='rgba(0,0,0,.07)';for(let x=26;x<w;x+=88+(((x-16)*7)%5)*13)c.fillRect(x,0,7,h);} // pilaster stripes
 if(variant===1){c.strokeStyle='rgba(74,64,54,.09)';c.lineWidth=1.6; // stone block courses
   for(let y=0;y<h;y+=64){c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();
     for(let x=(y/64%2)*64;x<w;x+=128){c.beginPath();c.moveTo(x,y);c.lineTo(x,y+64);c.stroke();}}}
 // patched plaster / exposed brick scars
 for(let i=0;i<7;i++){const x=rnd()*w,y=rnd()*h,pw=26+rnd()*70,ph=18+rnd()*46;
   c.fillStyle=`rgba(118,90,70,${.06+rnd()*.09})`;c.fillRect(x,y,pw,ph);
   c.strokeStyle='rgba(70,52,40,.28)';c.lineWidth=1;
   for(let yy=y+8;yy<y+ph;yy+=9){c.beginPath();c.moveTo(x,yy);c.lineTo(x+pw,yy);c.stroke();}}
 for(let i=0;i<32;i++){c.fillStyle=`rgba(50,44,36,${.08+rnd()*.12})`;const x=rnd()*w; // rain streaks
   c.fillRect(x,rnd()*h*.4,2+rnd()*7,80+rnd()*300);}
 for(let i=0;i<6;i++){c.strokeStyle=`rgba(52,46,40,${.16+rnd()*.14})`;c.lineWidth=1.2; // hairline cracks
   let x=rnd()*w,y=rnd()*h*.6;c.beginPath();c.moveTo(x,y);
   for(let k=0;k<6;k++){x+=(rnd()-.5)*36;y+=16+rnd()*30;c.lineTo(x,y);}c.stroke();}
 const g=c.createLinearGradient(0,h-180,0,h); // damp/grime base, strongest at ground
 g.addColorStop(0,'rgba(38,36,30,0)');g.addColorStop(.66,'rgba(38,36,30,.16)');g.addColorStop(1,'rgba(28,28,24,.40)'); // r17 grime base eased, feet were soot-black bands
 c.fillStyle=g;c.fillRect(0,h-180,w,180);
 const fg2=c.createLinearGradient(0,h-30,0,h); // floor-line AO band (texture repeats ~2 floors): shadow under each string course
 fg2.addColorStop(0,'rgba(24,22,18,0)');fg2.addColorStop(1,'rgba(24,22,18,.34)');
 c.fillStyle=fg2;c.fillRect(0,h-30,w,30);
 c.fillStyle='rgba(255,250,238,.07)';c.fillRect(0,0,w,3); // ledge light-catch above the AO band
 for(let i=0;i<10;i++){c.fillStyle=`rgba(66,74,58,${.06+rnd()*.1})`; // algae at the foot
   c.beginPath();c.ellipse(rnd()*w,h-8-rnd()*30,18+rnd()*44,7+rnd()*13,0,0,7);c.fill();}
 c.fillStyle=trim;c.globalAlpha=.34;c.fillRect(0,0,w,6);c.globalAlpha=1; }); }
// World-scale tile size (metres per texture repeat) per ground kind. Big tiles +
// low-contrast tileable detail + macro vertex tint = no visible checker grid.
// Tile sizes tightened (pavement 21->14m etc.): at street distance the old
// tiles read as one flat wash with stripe joints; denser detail + macro
// vertex tint keeps repeat invisible while the surface gains real grain.
export const GROUND_TILE:Record<string,number>={road:5.6,pavement:3.2,grass:3.1,sand:4.4,rice:9.2,ripe:9.2,
 concrete:3.8,dirt:4.0,stone:1.6,wood:2.1, // r10 stone 2.35->1.6: pillow setts
plaster:4.0,corrugated:6.2,roller:4.4,container:4,woven:2.6,rooftile:2.0,rock:3.4,brick:3.0};
// CC0 PBR sets (ambientCG, see public/assets/city/provenance.json + LICENSES.md).
// Self-hosted WebP, no runtime hotlink. Diffuse is sRGB; normal/roughness are
// linear data. Texture objects load async into already-built materials, so
// the city builds instantly and surfaces sharpen as files arrive.
const cc0Cache=new Map<string,THREE.Texture>();
/** Neutral stand-in colour when a CC0 file fails to load: an incomplete
 *  WebGL texture samples BLACK, so one 404/offline texture used to turn
 *  whole ground/building surfaces black for the session. Normal maps get
 *  the flat-normal colour; roughness/diffuse a mid grey the material tint
 *  can still shade. */
export function cc0FallbackColor(file:string):string{
 return file.includes('_normal')?'#8080ff':'#8a8a8a';}
export function cc0Texture(file:string,srgb=false,rx=1,ry=1){
 // r27: the cache key omitted srgb, so whichever colour space asked
 // first won for both (diffuse sampled linear / normal sampled sRGB);
 // a NaN repeat also went straight into the texture transform.
 rx=Number.isFinite(rx)&&rx>0?rx:1;ry=Number.isFinite(ry)&&ry>0?ry:1;
 const k=file+'|'+(srgb?'s':'l')+'|'+rx+'|'+ry;let t=cc0Cache.get(k);
 if(!t){
  // Headless (tests stub document but not Image): an empty texture,
  // never a ReferenceError from the fetchPriority Image loader below.
  if(typeof document==='undefined'||typeof Image==='undefined'){t=new THREE.Texture();}
  else{
   const url=assetUrl(`${(import.meta as {env?:{BASE_URL?:string}}).env?.BASE_URL ?? '/'}assets/city/${file}`);
   let retried=false;
   t=new THREE.Texture();
   // Boot streaming order: 25 city textures (~1.6MB) race the character
   // GLBs behind the menu. Diffuse is what the eye reads first, so it
   // fetches high-priority; normal/roughness detail fills in after
   // without delaying entry-critical bytes. Same texture object either
   // way, so no material recompile when the image lands.
   const load=()=>{
    const img=new Image();
    (img as HTMLImageElement&{fetchPriority?:string}).fetchPriority=
      file.includes('_diffuse')?'high':'low';
    img.onload=()=>{t!.image=img;t!.needsUpdate=true;};
    img.onerror=()=>{
     // One delayed retry (transient 5xx / network blip during boot);
     // then paint the neutral fallback into THIS texture so materials
     // already built stop sampling black, and evict the cache entry so
     // the next chunk/material build retries the real file.
     if(!retried){retried=true;setTimeout(load,3000);return;}
     const cv=document.createElement('canvas');cv.width=cv.height=2;
     const c=cv.getContext('2d');if(c){c.fillStyle=cc0FallbackColor(file);c.fillRect(0,0,2,2);}
     t!.image=cv;t!.needsUpdate=true;
     if(cc0Cache.get(k)===t)cc0Cache.delete(k);
    };
    img.src=url;
   };
   load();
  }
  t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(rx,ry);t.anisotropy=4;
  if(srgb)t.colorSpace=THREE.SRGBColorSpace;cc0Cache.set(k,t);}
 return t;}
// kind -> [asset prefix, repeatX, repeatY, normalScale, tintRGB, roughness, envI]
// Aspect corrections: paving diffuse is 1:2, concrete/brick 2:1, so a repeat
// axis restores real-world proportions inside the square world-UV tiles.
const CC0_GROUND:Record<string,[string,number,number,number,[number,number,number],number,number]>={
 // 'pavement' deliberately NOT CC0 cobble: mossy 40cm setts across the modern
 // plaza/sidewalks were the loudest kid tell in centre shots. Pavement is CC0
 // concrete detail multiplied by a painted granite-slab joint overlay
 // (patchSlabOverlay); cobble stays as 'stone' for old-town / fountain apron.
 pavement:['concrete',1,2,.58,[.405,.435,.455],.92,.18], // r19 cooler still: r17/r19 Low sunset plaza still read brown vs grey shade split; amber key warms it back
 stone:['pavement',2,1,.18,[.44,.455,.44],.97,.1], // r64c relief .3->.18 + tint darker/neutral: r49b cool tint still left yellow-green moss joints glowing against grey slabs at 17:21
 road:['road',1,1,.7,[.43,.425,.405],.94,.16],
 concrete:['concrete',1,2,.62,[.31,.29,.255],.95,.09], // r10: warmer/darker, yard still read pale blue-grey sheet at sunset
 wood:['wood',1,1,.75,[.66,.6,.53],.95,.28], // weathered grey-brown, not orange decking
 sand:['sand',1,1,.72,[.7,.64,.52],1,.18],
 grass:['grass',1,1,0,[.8,.9,.68],1,.1], // r10: deeper meadow, pass foreground read flat yellow-olive lawn
 plaster:['plaster',1,1,.6,[.84,.82,.78],.97,.28],
 dirt:['sand',1,1,.6,[.37,.33,.28],1,.2], // grey-brown soil, not pink
 rock:['rock',1,1,.9,[.4,.45,.42],.98,.12]}; // r10: cooler/darker — tunnel headwall read tan-yellow toy rock
const groundTexCache=new Map<string,THREE.Texture>();
function groundTexture(kind:string){ const hit=groundTexCache.get(kind); if(hit)return hit;
 const S=kind==='pavement'?1024:512; // pavement is the hero surface; asphalt reads fine at 512
 const tex=canvasTexture(S,S,(c,w,h)=>{
 const rnd=seededRandom(kind.length*991+kind.charCodeAt(0)*37);
 const base=kind==='road'?'#4c5054':kind==='pavement'?'#857f70':kind==='grass'?'#41563a':kind==='sand'?'#ac9168':
  kind==='rice'?'#42583c':kind==='ripe'?'#67663f':kind==='concrete'?'#76746c':kind==='dirt'?'#5d5346': // r57b ripe base darker: pale flat slab at noon
  kind==='stone'?'#6e7066':kind==='wood'?'#74604a':kind==='plaster'?'#bca98f':kind==='corrugated'?'#868f94':'#655f54';
 c.fillStyle=base;c.fillRect(0,0,w,h);
 // wrapped drawing: stamp copies only when the mark can cross a tile edge
 // (the old unconditional 9-stamp made grass blades 9x the stroke cost)
 const wrap=(x:number,y:number,rx:number,ry:number,fn:(ox:number,oy:number)=>void)=>{
  for(const ox of(x<rx?[-w,0]:x>w-rx?[0,w]:[0]))
   for(const oy of(y<ry?[-h,0]:y>h-ry?[0,h]:[0]))fn(ox,oy);};
 const blotch=(n:number,rMin:number,rMax:number,cols:string[],aMin:number,aMax:number)=>{
  for(let i=0;i<n;i++){const x=rnd()*w,y=rnd()*h,rx=rMin+rnd()*(rMax-rMin),ry=rx*(.45+rnd()*.5),rot=rnd()*3;
   c.fillStyle=cols[(rnd()*cols.length)|0];c.globalAlpha=aMin+rnd()*(aMax-aMin);
   // stamp wrapped copies only when the mark can actually cross an edge
   for(const ox of(x<rx?[-w,0]:x>w-rx?[0,w]:[0]))for(const oy of(y<ry?[-h,0]:y>h-ry?[0,h]:[0])){
     c.beginPath();c.ellipse(x+ox,y+oy,rx,ry,rot,0,7);c.fill();}}c.globalAlpha=1;};
 const grain=(n:number,cols:string[],aMax:number,sz=2)=>{
  for(let i=0;i<n;i++){const x=rnd()*w,y=rnd()*h;c.fillStyle=cols[(rnd()*cols.length)|0];
   c.globalAlpha=.03+rnd()*aMax;
   for(const ox of(x<sz?[-w,0]:x>w-sz?[0,w]:[0]))for(const oy of(y<sz?[-h,0]:y>h-sz?[0,h]:[0]))
     c.fillRect(x+ox,y+oy,sz,sz);}c.globalAlpha=1;};
 // broad tonal drift, very low contrast (macro variation lives in vertex colours)
 blotch(22,60,170,['#2e2c26','#e6decb','#5c5a4c'],.025,.06);
 if(kind==='grass'||kind==='rice'||kind==='ripe'){
  blotch(54,26,130,kind==='ripe'?['#8a8752','#6a6e44','#a29c62']:['#2c4028','#4e6440','#5f6e48','#33462e'],kind==='grass'?.16:.06,kind==='grass'?.26:.12); // r46c: paddy ovals printed as leopard spots on the ripe field (An Binh shot); grass keeps scrub mottle, paddies read from rows below
  blotch(24,12,52,['#7d6e42','#2a3c28'],.12,.21); // r19 dry/damp patches stronger on the far hill
  c.lineWidth=1.1;
  const bladeCols=kind==='ripe'?['#868254','#6a6e46','#5a5e3c']:kind==='rice'?['#58704c','#485e3e','#648054']:['#32462e','#42583a','#506646','#3a4e34'];
  for(let i=0;i<5600;i++){const x=rnd()*w,y=rnd()*h,dx=(rnd()-.5)*3.4,dy=-(2.4+rnd()*4.6);
   c.strokeStyle=bladeCols[(rnd()*bladeCols.length)|0];c.globalAlpha=.16+rnd()*.18; // r19 blade grain visible at hill distance
   wrap(x,y,8,12,(ox,oy)=>{c.beginPath();c.moveTo(x+ox,y+oy);c.lineTo(x+ox+dx,y+oy+dy);c.stroke();});}
  c.globalAlpha=1;
  if(kind==='rice'||kind==='ripe'){ // wavy, broken planting rows: clumps, not stripes
   blotch(16,24,90,kind==='rice'?['#5d7268','#4c5e50','#6d7d66']:['#8a8458','#6d6c46'],.1,.18); // r54c water/mud between rows was invisible: paddy read as flat felt
   const rowCols=kind==='rice'?['#5d7350','#4e6244','#687c56','#3e4f38']:['#a89c64','#8a8454','#75754a','#55583a']; // r57b ripe heads brighter vs darker base = row relief
   for(let rx=8;rx<w;rx+=(kind==='ripe'?21:16)){const ph=rnd()*7,drift=(rnd()-.5)*46;
    for(let y=-8;y<h+8;y+=6){if(rnd()>.9)continue; // gaps where seedlings failed
     const x=rx+Math.sin(y*.014+ph)*9+drift*(y/h);
     for(let k=0;k<3;k++){const a=-1.2+rnd()*2.4,l=5+rnd()*7;
      c.strokeStyle=rowCols[(rnd()*rowCols.length)|0];c.globalAlpha=(kind==='ripe'?.52:.36)+rnd()*.22;c.lineWidth=kind==='ripe'?2.4:1.8; // r57b ripe rows must survive Low distance // r54c planting rows must survive Low/mip distance // r46c rows stronger once blotch ovals fade
      wrap(x,y,20,20,(ox,oy)=>{c.beginPath();c.moveTo(x+ox+(rnd()-.5)*7,y+oy);
        c.quadraticCurveTo(x+ox+Math.sin(a)*l*.5,y+oy-Math.cos(a)*l*.6,
          x+ox+Math.sin(a)*l,y+oy-Math.cos(a)*l);c.stroke();});}}}
   c.globalAlpha=1;
   blotch(8,10,42,kind==='rice'?['#3e4c3a','#7d8a72']:['#5d5c3e','#9a9668'],.06,.13);}
  grain(558,['#2e3a2a','#7a7a58'],.06,2);
 } else if(kind==='sand'){
  blotch(52,26,150,['#8a7552','#bda982','#7d684c','#a28e6a'],.06,.12); // r46c: oval damp patches read as printed discs on dry sand
  c.lineWidth=1.6; // wind ripples with shadow side, broken into dashes
  for(let i=0;i<110;i++){const y0=rnd()*h,ph=rnd()*7,x0=rnd()*w,len=90+rnd()*260;
   for(const [dy,col] of [[0,'rgba(108,88,58,.15)'],[2.2,'rgba(232,218,186,.12)']] as [number,string][]){
    c.strokeStyle=col;wrap(x0+len/2,y0,len/2+8,8,(ox,oy)=>{c.beginPath();
     for(let x=0;x<=len;x+=14){const y=y0+dy+oy+Math.sin((x0+x)*.05+ph)*3.4;
      x===0?c.moveTo(x0+x+ox,y):c.lineTo(x0+x+ox,y);}c.stroke();});}}
  grain(1364,['#7d6848','#c9b48c','#8f7a56'],.1,2);
  blotch(16,10,52,['#7a6c4e','#6d6a52'],.07,.15); // damp / seaweed stains
  grain(310,['#5d4c34','#e2d6ba'],.16,2); // shell / grit speckle
 } else if(kind==='pavement'){
  // Large-format granite slabs: 6x6 per 7.2 m tile = 1.2 m slabs, staggered
  // joints per row, per-slab tone/bevel so each slab catches light slightly
  // differently (flat fill + printed joints read as bathroom tile). Macro
  // wear blotches and the dual-sample shader blend break the repeat.
  const n=6,cell=w/n,rowOff=[0,.42,.17,.68,.31,.83];
  for(let j=0;j<n;j++)for(let i=-1;i<n;i++){const replaced=rnd()>.978;
   const v=(rnd()-.5)*24+(replaced?-14:0),warm=(rnd()-.5)*17; // r17: r14 drift overshot into a checkerboard of light/dark slabs at Low
   const x=i*cell+rowOff[j]*cell,y=j*cell;
   c.fillStyle=`rgb(${180+v+warm*.55|0},${182+v|0},${182+v-warm*.55|0})`; // neutral granite base; individual slabs drift warm or cool
   c.fillRect(x,y,cell,cell);
   const sg=c.createLinearGradient(x,y,x+cell,y+cell); // honed sheen drift per slab
   sg.addColorStop(0,'rgba(255,252,240,.05)');sg.addColorStop(.55,'rgba(255,252,240,0)');
   sg.addColorStop(1,'rgba(30,30,26,.08)');c.fillStyle=sg;c.fillRect(x,y,cell,cell);
   c.fillStyle='rgba(240,236,220,.06)';c.fillRect(x,y,cell,2);c.fillRect(x,y,2,cell); // bevel highlight
   c.fillStyle='rgba(52,50,44,.22)';c.fillRect(x,y+cell-4,cell,4);c.fillRect(x+cell-4,y,4,cell); // joint shadow, sawn not grouted-black
   if(rnd()>.78){c.fillStyle=`rgba(96,92,80,${.03+rnd()*.04})`; // faint traffic polish
     c.beginPath();c.ellipse(x+rnd()*cell,y+rnd()*cell,18+rnd()*44,12+rnd()*28,rnd()*3,0,7);c.fill();}}
  // Wear must stay below slab-tone contrast: the old .1-.2 blotches printed
  // leopard ovals across the whole plaza at gameplay distance.
  blotch(46,30,220,['#9a968a','#f4efe2','#a8a294'],.045,.09);
  blotch(10,14,70,['#6e6a5e','#7d7868'],.03,.06); // damp fields, barely there
  grain(6800,['#9a968a','#ffffff','#a8a294','#c8c2b2'],.1,2); // granite aggregate speckle
  grain(1400,['#8a867a','#ffffff','#b2ac9c'],.12,2);
  for(let i=0;i<260;i++){const x=rnd()*w,y=rnd()*h; // quartz flecks
   c.fillStyle=rnd()>.5?'rgba(232,228,212,.2)':'rgba(52,50,44,.2)';c.fillRect(x,y,1.6,1.6);}
  c.strokeStyle='rgba(52,50,44,.30)';c.lineWidth=2.1; // r17 sawn joints present but not a printed grid (joints vanished at gameplay distance when thinner)
  for(let j=0;j<=n;j++){let x=-rnd()*60;
   while(x<w){const len=90+rnd()*220;c.beginPath();c.moveTo(x,j*cell);c.lineTo(Math.min(w,x+len),j*cell);c.stroke();
     x+=len+18+rnd()*54;}}
  for(let j=0;j<n;j++)for(let i=0;i<=n;i++){const x=i*cell+rowOff[j]*cell;
   let y=j*cell+rnd()*30;const yEnd=(j+1)*cell;
   while(y<yEnd){const len=50+rnd()*120;c.beginPath();c.moveTo(x,y);c.lineTo(x,Math.min(yEnd,y+len));c.stroke();
     y+=len+14+rnd()*44;}}
  for(let i=0;i<10;i++){c.strokeStyle=`rgba(50,48,42,${.16+rnd()*.16})`;c.lineWidth=1.2; // cracks crossing slabs
   let x=rnd()*w,y=rnd()*h;c.beginPath();c.moveTo(x,y);
   for(let k=0;k<6;k++){x+=(rnd()-.5)*160;y+=(rnd()-.5)*160;c.lineTo(x,y);}c.stroke();}
  blotch(26,24,170,['#8a867a','#c2bca8'],.03,.06); // wear OVER joints: breaks the grid, no dark mats
  grain(1860,['#7d7868','#c2bca8','#8a8272'],.05,2);
  blotch(10,3,10,['#57544a'],.06,.12); // gum spots
  for(let i=0;i<14;i++){const x=rnd()*w,y=rnd()*h,r2=16+rnd()*46; // pale wear polish
   const g2=c.createRadialGradient(x,y,2,x,y,r2);g2.addColorStop(0,'rgba(238,232,214,.07)');g2.addColorStop(1,'rgba(238,232,214,0)');
   c.fillStyle=g2;wrap(x,y,r2,r2,(ox,oy)=>{c.beginPath();c.arc(x+ox,y+oy,r2,0,7);c.fill();});}
 } else if(kind==='concrete'){
  blotch(34,40,170,['#5e5d58','#98968c','#6e6c64'],.05,.11);
  grain(2200,['#55544e','#a3a198','#6a6962'],.08,2);
  c.strokeStyle='rgba(56,56,52,.17)';c.lineWidth=2;c.strokeRect(1.2,1.2,w-2.4,h-2.4); // expansion joint at tile edge
  for(let i=0;i<7;i++){c.strokeStyle=`rgba(52,52,48,${.14+rnd()*.14})`;c.lineWidth=1.1; // hairline cracks
   let x=rnd()*w,y=rnd()*h;c.beginPath();c.moveTo(x,y);
   for(let k=0;k<5;k++){x+=(rnd()-.5)*90;y+=(rnd()-.5)*90;c.lineTo(x,y);}c.stroke();}
  blotch(8,10,44,['#4a4840'],.06,.13); // oil / tyre stains
 } else if(kind==='road'){
  blotch(24,40,150,['#2e3236','#565c60','#454a4e'],.06,.12);
  grain(2600,['#2a2e32','#6a7074','#484e52'],.1,2);
  blotch(14,20,100,['#24282c','#42484c'],.07,.14); // patched tar / polished wheel paths, unaligned
  for(let i=0;i<8;i++){c.strokeStyle=`rgba(18,20,22,${.24+rnd()*.2})`;c.lineWidth=2.4; // tar seams
   let x=rnd()*w,y=rnd()*h;c.beginPath();c.moveTo(x,y);
   for(let k=0;k<5;k++){x+=(rnd()-.5)*180;y+=(rnd()-.5)*180;c.lineTo(x,y);}c.stroke();}
  blotch(10,8,34,['#22252a'],.1,.18); // oil drips
  for(let i=0;i<7;i++){const x=rnd()*w,y=rnd()*h,pw=50+rnd()*130,ph=34+rnd()*80; // rectangular repair patches
   c.fillStyle=rnd()>.5?'rgba(24,26,28,.16)':'rgba(88,92,94,.10)';
   wrap(x+pw/2,y+ph/2,pw/2+4,ph/2+4,(ox,oy)=>c.fillRect(x+ox,y+oy,pw,ph));
   c.strokeStyle='rgba(18,20,22,.28)';c.lineWidth=1.6;c.strokeRect(x,y,pw,ph);}
  grain(900,['#6a6e70','#2a2d30'],.09,1.6); // exposed aggregate flecks
 } else if(kind==='stone'){
  const rows=9,rh=h/rows; // ~1.55 m courses at 14 m tile: plaza stone, not brickwork
  for(let r2=0;r2<rows;r2++)for(let i2=-1;i2<6;i2++){const bw=w/5,x=i2*bw+((r2*37)%10)/10*bw,v=(rnd()-.5)*13-(rnd()>.9?9:0);
   c.fillStyle=`rgb(${104+v*.6|0},${105+v*.6|0},${97+v*.55|0})`;c.fillRect(x+2,r2*rh+2,bw-4,rh-4);
   c.fillStyle='rgba(255,250,236,.07)';c.fillRect(x+2,r2*rh+2,bw-4,2);}
  blotch(38,24,120,['#42443e','#8f9184','#55584c'],.06,.13);grain(2600,['#42443e','#9a9c8e'],.09,2);
  c.strokeStyle='rgba(40,42,38,.15)';c.lineWidth=1.6; // broken course joints
  for(let r2=0;r2<=rows;r2++){let x=-rnd()*70;
   while(x<w){const len=60+rnd()*150;c.beginPath();c.moveTo(x,r2*rh);c.lineTo(Math.min(w,x+len),r2*rh);c.stroke();
     x+=len+24+rnd()*70;}}
 } else if(kind==='dirt'){
  blotch(38,22,120,['#474036','#5f564a','#514a3e','#595046'],.07,.13); // r19 desaturated: dirt wear planes over old-town stone printed as orange rectangles at sunset
  blotch(14,14,60,['#4c5a40','#3e4c34'],.05,.11); // weed-green drift at edges
  grain(2200,['#3d372c','#6e6355','#4c463c','#7f7668'],.1,2); // r19 grey-brown grain to match
  for(let i=0;i<190;i++){const x=rnd()*w,y=rnd()*h,r2=1.5+rnd()*3.8; // embedded stones, earth-toned
   c.fillStyle=['#6e6455','#5a5142','#776c5a'][(rnd()*3)|0];c.globalAlpha=.3+rnd()*.28;
   wrap(x,y,r2+2,r2+2,(ox,oy)=>{c.beginPath();c.ellipse(x+ox,y+oy,r2,r2*.7,rnd()*3,0,7);c.fill();});}c.globalAlpha=1;
 } else if(kind==='wood'){
  const planks=14,ph=h/planks; // 0.3 m boards at 4.2 m tile
  for(let i=0;i<planks;i++){const v=(rnd()-.5)*26,grey=.2+rnd()*.5;
   c.fillStyle=`rgb(${108+v*.8+grey*20|0},${92+v*.75+grey*18|0},${70+v*.65+grey*16|0})`;c.fillRect(0,i*ph,w,ph);
   c.strokeStyle='rgba(50,38,26,.3)';c.lineWidth=1; // grain lines
   for(let k=0;k<8;k++){const y=i*ph+rnd()*ph,ph2=rnd()*7;c.beginPath();
    for(let x=0;x<=w;x+=32){const yy=y+Math.sin(x*.03+ph2)*1.2;x===0?c.moveTo(x,yy):c.lineTo(x,yy);}c.stroke();}
   const jx=(i*197)%w; // butt joint, staggered per board
   c.fillStyle='rgba(38,28,18,.6)';c.fillRect(jx,i*ph,2.5,ph);
   c.fillStyle='rgba(34,26,16,.72)';c.fillRect(0,i*ph,w,2.5); // gap shadow
   c.fillStyle='rgba(230,220,196,.10)';c.fillRect(0,i*ph+2.5,w,1.5);
   for(const nx of[jx+12,jx+w/2]){c.fillStyle='rgba(44,40,36,.75)';c.beginPath();c.arc(nx%w,i*ph+ph/2,2.2,0,7);c.fill();}}
  blotch(16,16,80,['#4e3e2a','#8f7c5c','#6e6250'],.05,.12); // weathered grey-brown drift
  grain(1116,['#3e3020','#9a8a6c'],.07,2);
 } else if(kind==='plaster'){
  blotch(22,30,120,['#a89474','#d2c2a4','#b3a184'],.05,.11);
  grain(1364,['#8a7a5e','#d8ccb2'],.06,2);
  for(let i=0;i<12;i++){const x=rnd()*w;c.fillStyle=`rgba(90,76,58,${.05+rnd()*.08})`; // rain streaks
   wrap(x,h/2,8,0,(ox,oy)=>c.fillRect(x+ox,rnd()*h*.4+oy,2+rnd()*5,60+rnd()*160));}
  blotch(8,14,44,['#8a5a44'],.06,.12); // exposed brick patches
  c.fillStyle='rgba(70,60,46,.2)';c.fillRect(0,h-46,w,46); // damp base
 } else if(kind==='corrugated'){
  for(let x=0;x<w;x+=32){const g=c.createLinearGradient(x,0,x+32,0); // vertical ribs
   g.addColorStop(0,'#70787c');g.addColorStop(.38,'#8d959a');g.addColorStop(.62,'#7e868c');g.addColorStop(1,'#686f74');
   c.fillStyle=g;c.fillRect(x,0,32,h);}
  blotch(16,24,100,['#5c6058','#a8b0b2'],.04,.09);
  for(let i=0;i<16;i++){const x=rnd()*w;c.fillStyle=`rgba(122,84,58,${.05+rnd()*.1})`; // rust weep
   wrap(x,h/2,8,0,(ox,oy)=>c.fillRect(x+ox,rnd()*h*.5+oy,2+rnd()*4,50+rnd()*150));}
  c.fillStyle='rgba(52,54,50,.28)';c.fillRect(0,h-38,w,38);
  c.strokeStyle='rgba(60,64,66,.45)';c.lineWidth=3;c.beginPath();c.moveTo(0,h/2);c.lineTo(w,h/2);c.stroke();
 } else if(kind==='roller'){ // warehouse roller door: slats, windows, grime
  c.fillStyle='#7e858a';c.fillRect(0,0,w,h);
  const slat=42;
  for(let y=0;y<h;y+=slat){const g=c.createLinearGradient(0,y,0,y+slat);
   g.addColorStop(0,'#9aa1a6');g.addColorStop(.45,'#82898e');g.addColorStop(.85,'#6d7478');g.addColorStop(1,'#565d61');
   c.fillStyle=g;c.fillRect(0,y,w,slat);
   c.fillStyle='rgba(230,234,236,.35)';c.fillRect(0,y+2,w,2);}
  for(let x=0;x<=w;x+=128){c.fillStyle='rgba(52,56,58,.4)';c.fillRect(x-2,0,4,h);} // panel seams
  for(let i=0;i<4;i++){const x=42+i*118;c.fillStyle='#39434a';c.fillRect(x,64,88,58); // door windows
   c.fillStyle='rgba(190,208,216,.5)';c.beginPath();c.moveTo(x+8,122);c.lineTo(x+44,64);c.lineTo(x+66,64);c.lineTo(x+30,122);c.fill();
   c.strokeStyle='#4c5357';c.lineWidth=5;c.strokeRect(x,64,88,58);}
  blotch(13,16,70,['#4e5250','#8a7a5e'],.05,.12);
  for(let i=0;i<14;i++){const x=rnd()*w;c.fillStyle=`rgba(110,76,52,${.06+rnd()*.1})`;
   c.fillRect(x,rnd()*h*.45,2+rnd()*4,60+rnd()*170);} // rust weep
  c.fillStyle='#3c4144';c.fillRect(0,h-30,w,30); // bottom bar
  c.fillStyle='rgba(30,30,28,.35)';c.fillRect(0,h-64,w,34);
 } else if(kind==='container'){ // greyscale ribbed steel, tinted per-unit by vertex colour
  // r6: ribs were a soft sine wash = flat painted box. Deeper rib
  // shading + per-rib tone, weld seams, rust weep from the top rail,
  // scuffs and worn stencil patches break the flat read; the derived
  // normal map (groundMat) turns the rib contrast into real relief.
  c.fillStyle='#b4b4b4';c.fillRect(0,0,w,h);
  // r36b: rib mean ~135/255 multiplied the unit tint (lum 100-140) to
  // an effective 55-77 = near-black brown/green stacks at noon Low
  // even after the r30 palette lift. Rib stops +16, rails/grime/rust
  // eased below; relief contrast kept.
  // r41b: 42px pitch + deep valley read as bamboo slats, near-black on
  // the shade side. 64px trapezoidal pitch + lifted valley = pressed
  // steel corrugation that keeps its tint in shadow.
  for(let x=0;x<w;x+=64){const v=(rnd()-.5)*22,g=c.createLinearGradient(x,0,x+64,0);
   g.addColorStop(0,`rgb(${128+v|0},${128+v|0},${128+v|0})`);
   g.addColorStop(.3,`rgb(${202+v|0},${202+v|0},${202+v|0})`);
   g.addColorStop(.55,`rgb(${176+v|0},${176+v|0},${176+v|0})`);
   g.addColorStop(.82,`rgb(${134+v|0},${134+v|0},${134+v|0})`);
   g.addColorStop(1,`rgb(${126+v|0},${126+v|0},${126+v|0})`);
   c.fillStyle=g;c.fillRect(x,0,64,h);
   c.fillStyle='rgba(30,30,30,.14)';c.fillRect(x,0,2,h); // rib valley shadow
   c.fillStyle='rgba(255,255,255,.1)';c.fillRect(x+17,0,3,h);} // rib crown catch
  for(let x=0;x<=w;x+=128){c.fillStyle='rgba(36,36,36,.4)';c.fillRect(x-1,0,3,h); // vertical weld seams
   c.fillStyle='rgba(240,240,240,.12)';c.fillRect(x+2,0,2,h);}
  c.fillStyle='rgba(36,36,36,.22)';c.fillRect(0,h/2-2,w,4); // horizontal panel seam
  c.fillStyle='rgba(240,240,240,.1)';c.fillRect(0,h/2+2,w,2);
  c.fillStyle='rgba(34,34,34,.46)';c.fillRect(0,0,w,22);c.fillRect(0,h-26,w,26); // top/bottom rails (r36b eased: .62 black bands)
  c.fillStyle='rgba(245,245,245,.2)';c.fillRect(0,22,w,3);c.fillRect(0,h-29,w,3); // rail light-catch
  // r46c: ellipse blotches + derived normal = pale graffiti ovals all over
  // every container side (port shots). Weathering runs DOWN a steel wall:
  // vertical streak fields + low scuff bands, no closed oval outlines.
  for(let i=0;i<30;i++){const x=rnd()*w,sw=4+rnd()*16;
   c.fillStyle=rnd()>.45?`rgba(52,52,50,${.05+rnd()*.09})`:`rgba(226,226,220,${.04+rnd()*.07})`;
   c.fillRect(x,rnd()*h*.3,sw,70+rnd()*260);}
  for(let i=0;i<10;i++){const y=h*.62+rnd()*h*.34;
   c.fillStyle=`rgba(48,46,42,${.05+rnd()*.08})`;c.fillRect(rnd()*w*.7,y,60+rnd()*180,3+rnd()*7);}
  for(let i=0;i<30;i++){const x=rnd()*w;c.fillStyle=`rgba(96,60,38,${.07+rnd()*.12})`;
   c.fillRect(x,rnd()*h*.25,2+rnd()*6,90+rnd()*280);} // rust weep from top rail
  for(let i=0;i<16;i++){const x=rnd()*w,y=h*.55+rnd()*h*.4; // scuff scratches low on the wall
   c.strokeStyle=`rgba(225,225,220,${.14+rnd()*.2})`;c.lineWidth=1+rnd()*1.6;
   c.beginPath();c.moveTo(x,y);c.lineTo(x+24+rnd()*90,y+(rnd()-.5)*16);c.stroke();}
  for(let i=0;i<5;i++){const x=rnd()*w*.85,y=44+rnd()*h*.4; // worn stencil patches (abstract, no text)
   c.fillStyle=`rgba(232,230,222,${.05+rnd()*.07})`;c.fillRect(x,y,36+rnd()*54,16+rnd()*20);} // r41b: was blank paper labels
  grain(1400,['#4e4e4e','#e0e0e0'],.09,2);
  const bg2=c.createLinearGradient(0,h-110,0,h); // grime + splash zone
  bg2.addColorStop(0,'rgba(32,30,26,0)');bg2.addColorStop(1,'rgba(32,30,26,.34)'); // r36b splash grime eased
  c.fillStyle=bg2;c.fillRect(0,h-110,w,110);
 } else if(kind==='woven'){ // market / drying mat: woven strips, faded bands, worn centre
  c.fillStyle='#7d6a4e';c.fillRect(0,0,w,h);
  for(let y=0;y<h;y+=16)for(let x=0;x<w;x+=16){const over=((x+y)/16)%2===0,v=(rnd()-.5)*18;
   c.fillStyle=over?`rgb(${128+v|0},${110+v|0},${80+v|0})`:`rgb(${116+v|0},${98+v|0},${70+v|0})`;
   c.fillRect(x,y,16,16);}
  c.fillStyle='rgba(122,72,52,.34)';c.fillRect(0,26,w,20);c.fillRect(0,h-46,w,20); // faded border bands
  c.fillStyle='rgba(84,96,84,.45)';c.fillRect(0,52,w,10);c.fillRect(0,h-62,w,10);
  blotch(14,24,90,['#5d4c34','#a8916c'],.06,.13);grain(1240,['#4e3e28','#b3a07c'],.08,2);
 } else if(kind==='rooftile'){ // clay tile courses with per-tile tone + moss
  c.fillStyle='#57413a';c.fillRect(0,0,w,h);
  const rows=12,rh=h/rows,tw=w/10;
  for(let r2=0;r2<rows;r2++){for(let i2=-1;i2<11;i2++){const x=i2*tw+(r2%2)*tw/2,v=(rnd()-.5)*20-(rnd()>.9?14:0);
    const g=c.createLinearGradient(x,0,x+tw,0);
    g.addColorStop(0,`rgb(${92+v*.8|0},${64+v*.65|0},${52+v*.55|0})`);
    g.addColorStop(.5,`rgb(${108+v*.8|0},${82+v*.6|0},${66+v*.5|0})`);
    g.addColorStop(1,`rgb(${84+v*.8|0},${58+v*.65|0},${47+v*.55|0})`);
    c.fillStyle=g;c.fillRect(x,r2*rh,tw,rh+4);}
   c.fillStyle='rgba(34,22,16,.55)';c.fillRect(0,r2*rh+rh-3,w,4); // course shadow
   c.fillStyle='rgba(255,236,210,.10)';c.fillRect(0,r2*rh,w,2);}
  blotch(13,14,60,['#4c5a44','#3e3428'],.05,.12); // moss / soot
  grain(1116,['#3e2a20','#a87a5c'],.07,2);
 } else { blotch(19,30,110,['#4c483e','#c9c2ae'],.04,.09); grain(1488,['#55524a','#a8a294'],.07,2); }
 },1); groundTexCache.set(kind,tex); return tex; }
// Derive tangent-space normal + roughness variation from a painted canvas so
// joints, cracks, ribs and grain catch raking light instead of reading printed.
function derivedMaps(tex:THREE.Texture,strength=1.6){
 // Half-resolution normal map only (roughness variation was a second full-size
 // texture + shader fetch for a barely visible effect). Sampling stride 2 on
 // 1024px sources keeps the relief, quarters the JS loop and VRAM.
 const img=tex.image as HTMLCanvasElement,sw=img.width,sh=img.height;
 const step=sw>512?4:2,w=Math.floor(sw/step),h=Math.floor(sh/step); // ->256px normal maps
 const src=img.getContext('2d')!.getImageData(0,0,sw,sh).data;
 const lum=new Float32Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=((y*step)*sw+x*step)*4;
   lum[y*w+x]=(src[i]*.299+src[i+1]*.587+src[i+2]*.114)/255;}
 const nCv=document.createElement('canvas');nCv.width=w;nCv.height=h;
 const nCtx=nCv.getContext('2d')!;
 const nImg=nCtx.createImageData(w,h);
 const at=(x:number,y:number)=>lum[((y+h)%h)*w+((x+w)%w)];
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;
  const dx=(at(x+1,y-1)+2*at(x+1,y)+at(x+1,y+1))-(at(x-1,y-1)+2*at(x-1,y)+at(x-1,y+1));
  const dy=(at(x-1,y+1)+2*at(x,y+1)+at(x+1,y+1))-(at(x-1,y-1)+2*at(x,y-1)+at(x+1,y-1));
  const inv=1/Math.sqrt(dx*dx*strength*strength+dy*dy*strength*strength+1);
  nImg.data[i]=(-dx*strength*inv*.5+.5)*255;nImg.data[i+1]=(dy*strength*inv*.5+.5)*255;
  nImg.data[i+2]=inv*255;nImg.data[i+3]=255;}
 nCtx.putImageData(nImg,0,0);
 const normal=new THREE.CanvasTexture(nCv);
 normal.wrapS=normal.wrapT=THREE.RepeatWrapping;normal.anisotropy=4;
 return {normal}; }
// Ridge slope detail: light neutral mottle + downhill streaks multiplied by
// vertex colour (forest/scrub/rock hue lives in the vertices). Without a map
// the smooth-shaded ridges read as plain green cones at gameplay distance.
function ridgeTexture(){ return canvasTexture(256,256,(c,w,h)=>{const rnd=seededRandom(60221);
 // Canopy-clump mottle, NOT rock: the CC0 rock diffuse (mean ~114,113,104)
 // multiplied by the dark forest vertex colours and a .58/.72/.58 tint
 // triple-darkened the Deo ridges into grey-black smooth cones. This map
 // stays light/neutral-green so vertex hue survives; dark/light crown
 // blobs at the 21m UV repeat read as tree-canopy masses on the slope.
 c.fillStyle='#d8dcc9';c.fillRect(0,0,w,h);
 for(let i=0;i<420;i++){const x=rnd()*w,y=rnd()*h,r=7+rnd()*34;
   c.fillStyle=['rgba(74,98,62,.30)','rgba(52,76,50,.28)','rgba(112,124,84,.24)',
     'rgba(88,106,74,.26)','rgba(140,138,104,.18)'][(rnd()*5)|0];
   c.beginPath();c.ellipse(x,y,r,r*(.42+rnd()*.5),rnd()*3,0,7);c.fill();}
 for(let i=0;i<900;i++){const x=rnd()*w,y=rnd()*h,r=2.5+rnd()*6.5; // crown tops / gaps
   c.fillStyle=rnd()>.42?'rgba(44,68,44,.34)':'rgba(196,204,168,.30)';
   c.beginPath();c.ellipse(x,y,r,r*.72,rnd()*3,0,7);c.fill();}
 for(let i=0;i<130;i++){let x=rnd()*w; // gully streaks running downhill (v axis)
   c.strokeStyle=`rgba(52,66,50,${.1+rnd()*.16})`;c.lineWidth=1+rnd()*2.4;
   c.beginPath();c.moveTo(x,rnd()*h*.4);
   for(let y=0;y<3;y++){x+=(rnd()-.5)*14;c.lineTo(x,rnd()*h);}c.stroke();}
 for(let i=0;i<2600;i++){c.fillStyle=rnd()>.5?'rgba(46,62,42,.18)':'rgba(232,234,214,.14)';
   c.fillRect(rnd()*w,rnd()*h,2,2);} },1); }
// Bark: vertical fissures + ridges + moss for broadleaf/pine; ringed fibre for palm.
function barkTexture(palm=false){ return canvasTexture(256,512,(c,w,h)=>{
 const rnd=seededRandom(palm?5150:31337);
 c.fillStyle=palm?'#685843':'#66513a';c.fillRect(0,0,w,h);
 if(palm){for(let y=0;y<h;y+=26){const g=c.createLinearGradient(0,y,0,y+26);
    g.addColorStop(0,'#63543f');g.addColorStop(.55,'#504233');g.addColorStop(1,'#3a3026');
    c.fillStyle=g;c.fillRect(0,y,w,26);
    c.fillStyle='rgba(30,24,18,.55)';c.fillRect(0,y+23,w,3);}
  for(let i=0;i<550;i++){c.strokeStyle=`rgba(${40+rnd()*50|0},${32+rnd()*38|0},22,${.14+rnd()*.2})`;
    c.lineWidth=1;const x=rnd()*w,y=rnd()*h;c.beginPath();c.moveTo(x,y);c.lineTo(x+(rnd()-.5)*5,y+9+rnd()*16);c.stroke();}}
 else{for(let i=0;i<48;i++){let x=rnd()*w;c.strokeStyle=`rgba(26,20,14,${.3+rnd()*.28})`;
    c.lineWidth=2+rnd()*4.5;c.beginPath();c.moveTo(x,-10);
    for(let y=0;y<=h;y+=42){x+=(rnd()-.5)*13;c.lineTo(x,y);}c.stroke();}
  for(let i=0;i<38;i++){let x=rnd()*w;c.strokeStyle=`rgba(146,120,92,${.18+rnd()*.24})`;
    c.lineWidth=1.6+rnd()*3;c.beginPath();c.moveTo(x,-10);
    for(let y=0;y<=h;y+=48){x+=(rnd()-.5)*11;c.lineTo(x,y);}c.stroke();}
  for(let i=0;i<170;i++){c.fillStyle=`rgba(${84+rnd()*44|0},${66+rnd()*32|0},44,${.14+rnd()*.18})`;
    c.fillRect(rnd()*w,rnd()*h,3+rnd()*9,6+rnd()*22);} // bark plates
  for(let i=0;i<22;i++){c.fillStyle=`rgba(74,92,62,${.08+rnd()*.13})`; // moss in fissures
    c.beginPath();c.ellipse(rnd()*w,h*.35+rnd()*h*.65,8+rnd()*26,14+rnd()*38,0,0,7);c.fill();}}
 for(let i=0;i<800;i++){c.fillStyle=`rgba(20,16,12,${.04+rnd()*.08})`;c.fillRect(rnd()*w,rnd()*h,2,3);} },1); }
// Parasol fabric: panel seams, sun-fade gradient, rain stains (tinted per umbrella).
function fabricTexture(){ return canvasTexture(512,256,(c,w,h)=>{const rnd=seededRandom(777);
 c.fillStyle='#e8e2d4';c.fillRect(0,0,w,h);
 for(let i=0;i<6;i++){if(i%2){c.fillStyle='rgba(90,84,72,.13)';c.fillRect(i*w/6,0,w/6,h);}
   c.fillStyle='rgba(70,64,54,.5)';c.fillRect(i*w/6-1.5,0,3,h);
   c.fillStyle='rgba(255,255,255,.35)';c.fillRect(i*w/6+2,0,2,h);}
 const g=c.createLinearGradient(0,0,0,h);g.addColorStop(0,'rgba(255,252,240,.34)');
 g.addColorStop(.6,'rgba(255,252,240,0)');g.addColorStop(1,'rgba(74,66,54,.3)');
 c.fillStyle=g;c.fillRect(0,0,w,h);
 for(let i=0;i<18;i++){c.fillStyle=`rgba(96,86,70,${.05+rnd()*.09})`;
   c.beginPath();c.ellipse(rnd()*w,rnd()*h,12+rnd()*46,7+rnd()*20,rnd()*3,0,7);c.fill();}
 for(let i=0;i<1000;i++){c.fillStyle=`rgba(80,74,62,${.03+rnd()*.05})`;c.fillRect(rnd()*w,rnd()*h,2,1);} },1); }
function netTexture(){ return canvasTexture(128,64,(c,w,h)=>{c.clearRect(0,0,w,h);c.strokeStyle='rgba(245,245,240,.9)';c.lineWidth=2;
 for(let x=0;x<=w;x+=10){c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();}for(let y=0;y<=h;y+=10){c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();}
 c.fillStyle='#e6e0d0';c.fillRect(0,0,w,7);}); }
function drawSign(c:CanvasRenderingContext2D,ox:number,oy:number,w:number,h:number,text:string,bg:string,fg='#f2ead8'){
 const ground=bg.startsWith('g:');if(ground){bg=bg.slice(2);fg='#ecd98c';} // r7 ground paint: worn yard marking, not a board
 const rnd=seededRandom(text.length*131+text.charCodeAt(0)*17);
 c.save();c.translate(ox,oy);
 c.fillStyle=bg;c.fillRect(0,0,w,h);
 if(ground){for(let i=0;i<1500;i++){const v=118+rnd()*52|0;c.fillStyle=`rgba(${v},${v-3},${v-12},${.25+rnd()*.4})`;
   c.fillRect(rnd()*w,rnd()*h,1+rnd()*3,1+rnd()*2);} // concrete aggregate through the paint
  for(let i=0;i<14;i++){c.fillStyle=`rgba(70,68,60,${.05+rnd()*.09})`;c.beginPath();
   c.ellipse(rnd()*w,rnd()*h,14+rnd()*46,4+rnd()*10,rnd()*.6,0,7);c.fill();}} // tyre scuffs
 c.fillStyle='rgba(148,150,142,.14)';c.fillRect(0,0,w,h); // sun-faded wash, never saturated billboard
 if(!ground){const g=c.createLinearGradient(0,0,0,h);g.addColorStop(0,'rgba(255,255,255,.13)');g.addColorStop(.5,'rgba(255,255,255,0)');g.addColorStop(1,'rgba(0,0,0,.22)');
 c.fillStyle=g;c.fillRect(0,0,w,h);
 for(let i=0;i<8;i++){c.fillStyle=`rgba(20,18,14,${.03+rnd()*.06})`;c.fillRect(rnd()*w,0,2+rnd()*7,h);} // rain streaks
 c.fillStyle='rgba(242,234,216,.16)';c.fillRect(0,0,w,5); // top light catch
 for(let x=w/3;x<w;x+=w/3){c.fillStyle='rgba(0,0,0,.16)';c.fillRect(x,0,2,h);
   c.fillStyle='rgba(255,255,255,.07)';c.fillRect(x+2,0,1.5,h);}} // panel seams
 for(let i=0;i<240;i++){c.fillStyle=`rgba(232,226,210,${.04+rnd()*.1})`;
   c.fillRect(rnd()*w,rnd()*h,1.6,1.6);} // paint wear speckle
 if(!ground){c.fillStyle='rgba(0,0,0,.28)';c.fillRect(0,h-7,w,7); // grime foot
 c.strokeStyle='rgba(242,234,216,.34)';c.lineWidth=2;c.strokeRect(6,6,w-12,h-12);
 for(const [sx,sy] of [[14,14],[w-14,14],[14,h-14],[w-14,h-14]]){ // fixing screws
   c.fillStyle='rgba(20,20,18,.55)';c.beginPath();c.arc(sx,sy,3.4,0,7);c.fill();
   c.fillStyle='rgba(240,236,224,.5)';c.beginPath();c.arc(sx-1,sy-1,1.3,0,7);c.fill();}}
 for(let i=0;i<26;i++){c.fillStyle=`rgba(24,22,18,${.03+rnd()*.06})`;
   c.beginPath();c.ellipse(rnd()*w,h-6-rnd()*26,8+rnd()*30,3+rnd()*7,0,0,7);c.fill();}
 c.textAlign='center';c.textBaseline='middle';
 // Measured fit, never maxWidth squeeze/clip: shrink the font until
 // the widest line fits inside the border with real margins, and cap
 // by height so Vietnamese diacritics (Â/Ơ/Ư hats + tone marks) stay
 // inside the board. Long names used to run to the board edge and
 // read as cut off ('TRUNG TÂM THƯƠNG' with MẠI lost).
 const lines=text.split('\n');
 let size=text.length>18?34:text.length>13?40:48;
 if(lines.length>1)size=Math.min(size,Math.floor(h/(lines.length*1.28)));
 const setFont=()=>{c.font=`700 ${size}px system-ui, Arial`;
   try{(c as any).letterSpacing=(size>=40?'1.5px':'0.5px');}catch{}};
 setFont();
 const widest=()=>Math.max(...lines.map(l=>c.measureText(l).width));
 while(size>13&&widest()>w-64){size-=2;setFont();}
 const lineH=size*1.22,y0=h/2-(lines.length-1)*lineH/2+1;
 lines.forEach((line,i)=>{
  if(!ground){c.fillStyle='rgba(0,0,0,.32)';c.fillText(line,w/2+1.5,y0+i*lineH+1.5);}
  c.fillStyle=fg;c.fillText(line,w/2,y0+i*lineH);});
 if(ground)for(let i=0;i<520;i++){const v=122+rnd()*46|0; // paint worn through to concrete
  c.fillStyle=`rgba(${v},${v-3},${v-11},${.3+rnd()*.5})`;c.fillRect(rnd()*w,rnd()*h,1+rnd()*2.6,1+rnd()*1.8);}
 c.restore(); }

// Alpha foliage textures: hundreds of small leaves / needles / leaflets with a
// soft irregular silhouette. Crossed cards of these replace faceted blob canopies.
function foliageTexture(kind:'leaf'|'pine'|'frond'){
 if(kind==='frond')return canvasTexture(512,256,(c,w,h)=>{const rnd=seededRandom(9917);
  c.clearRect(0,0,w,h);
  const stemY=(t:number)=>h*.5+Math.sin(t*2.2)*10+t*t*36;
  for(let side=-1;side<=1;side+=2)for(let i=0;i<120;i++){const t=i/88,x=14+t*(w-30),y=stemY(t);
    const len=(1-t*.72)*100*(0.82+rnd()*.3),ang=side*(.92-t*.28);
    c.strokeStyle=['#33523e','#3d5c44','#49684c','#557454','#637c58'][(rnd()*5)|0];
    c.lineWidth=1.7-t*.8;c.globalAlpha=.92;
    c.beginPath();c.moveTo(x,y);
    c.quadraticCurveTo(x+Math.cos(ang)*len*.55,y+Math.sin(ang)*len*.55+side*7,
      x+Math.cos(ang)*len+16,y+Math.sin(ang)*len+side*16);c.stroke();}
  c.globalAlpha=1;c.strokeStyle='#5d4a36';c.lineWidth=5;c.beginPath();
  c.moveTo(4,stemY(0));for(let t=0;t<=1;t+=.1)c.lineTo(14+t*(w-30),stemY(t));c.stroke();});
 return canvasTexture(512,512,(c,w,h)=>{const rnd=seededRandom(kind==='pine'?7331:4217);
  c.clearRect(0,0,w,h);const cx=w/2,cy=h/2;
  if(kind==='pine'){
   for(let bIdx=0;bIdx<46;bIdx++){const a=bIdx/46*Math.PI*2+rnd()*.3,len=140+rnd()*82;
     const ex=cx+Math.cos(a)*len,ey=cy+Math.sin(a)*len*.82+26;
     c.strokeStyle='#3e3026';c.lineWidth=3.4;c.beginPath();c.moveTo(cx,cy);
     c.quadraticCurveTo(cx+Math.cos(a)*len*.55,cy+Math.sin(a)*len*.45,ex,ey);c.stroke();
     for(let i=0;i<64;i++){const t=Math.pow(rnd(),.7),x=cx+(ex-cx)*t,y=cy+(ey-cy)*t+Math.sin(t*3)*5;
       const na=a+(rnd()>.5?.7:-.7)+(rnd()-.5)*.45,nl=15+rnd()*22;
       c.strokeStyle=['#2e4c3c','#385844','#42644c','#4e7052','#5a7c58'][(rnd()*5)|0];
       c.lineWidth=2.1;c.globalAlpha=.92;c.beginPath();c.moveTo(x,y);
       c.lineTo(x+Math.cos(na)*nl,y+Math.sin(na)*nl+6);c.stroke();
       if(rnd()>.55){c.fillStyle=c.strokeStyle;c.beginPath(); // needle tuft, not a bare spike
         c.ellipse(x+Math.cos(na)*nl*.7,y+Math.sin(na)*nl*.7+4,6+rnd()*6,3.4+rnd()*3,na,0,7);c.fill();}}}
   c.globalAlpha=1;return;}
  // broadleaf: thousands of small leaves, dark core to sunlit rim, ragged edge,
  // a few dry leaves so the canopy is not one flat cartoon green.
  const tones=['#20382a','#2a4434','#344e3e','#3c5a46','#46644a','#506e50','#5e7a56'];
  for(let layer=0;layer<3;layer++)for(let i=0;i<2600;i++){
    const a=rnd()*Math.PI*2,rr=Math.pow(rnd(),.6)*(layer===2?.88:1);
    if(rr>.93&&rnd()>.35)continue;
    const x=cx+Math.cos(a)*rr*238,y=cy+Math.sin(a)*rr*212;
    const sz=(3.2+rnd()*5.2)*(layer===2?.8:1);
    c.fillStyle=rnd()>.965?'#7a6a44':tones[Math.min(6,Math.max(0,(layer*2.1+rnd()*2.7)|0))];
    c.globalAlpha=.9+rnd()*.1;
    c.beginPath();c.ellipse(x,y,sz,sz*.5,rnd()*3.14,0,7);c.fill();
    if(rnd()>.6){c.strokeStyle='rgba(24,38,28,.5)';c.lineWidth=1;
      c.beginPath();c.moveTo(x-sz*.7,y);c.lineTo(x+sz*.7,y+(rnd()-.5)*4);c.stroke();}}
  c.globalAlpha=.42;c.strokeStyle='#342a20';c.lineWidth=3;
  for(let i=0;i<14;i++){const a=rnd()*6.28;c.beginPath();c.moveTo(cx,cy);
    c.quadraticCurveTo(cx+Math.cos(a)*90,cy+Math.sin(a)*80,cx+Math.cos(a)*(130+rnd()*100),cy+Math.sin(a)*(112+rnd()*92));c.stroke();}
  c.globalAlpha=1;}); }

// Leaf-spray alpha card: a fan of twigs carrying dozens of small leaves.
// One 0.5m card reads as a real spray instead of one giant diamond leaf, so
// canopy density rises while quad count (the city's biggest tri bucket) falls.
// Painted near-white because vertex colours already carry dark-core->sunlit-rim.
function sprayTexture(kind:'leaf'|'pine'){
 // 512px (was 256): at foreground distance the old leaves magnified into
 // separate coin ovals. Leaves are now ~half the relative size, narrower
 // (lanceolate, pointed tip), twice as many per twig, with visible veins
 // and a dark under-layer so a card reads as dense spray, not stickers.
 return canvasTexture(512,512,(c,w,h)=>{const rnd=seededRandom(kind==='pine'?90210:42170);
  c.clearRect(0,0,w,h);
  const tones=['#7da377','#6d9467','#90ab83','#5e845f','#84a078','#567856','#a0b28c']; // r46c cooler/deeper: sunset crowns read yellow-olive plates (plaza/An Binh foreground) // r17b lifted back: first pass crowns went near-black backlit
  const darkTones=['#465f47','#3c5340','#50684e']; // r43c heart lifted: backlit crowns went near-black flat
  if(kind==='pine'){
   for(let tw=0;tw<26;tw++){const a=-1.3+tw*.104+(rnd()-.5)*.12; // r17 denser fan, shorter needles below
     const ex=w/2+Math.sin(a)*236,ey=h-16-Math.cos(a)*392;
     c.strokeStyle='rgba(88,76,58,.92)';c.lineWidth=3.4;c.beginPath();
     c.moveTo(w/2,h-8);c.quadraticCurveTo(w/2+Math.sin(a)*104,h-192,ex,ey);c.stroke();
     for(let i=0;i<110;i++){const t=Math.pow(rnd(),.72);
       const x=w/2+(ex-w/2)*t+(rnd()-.5)*13,y=(h-8)+(ey-h+8)*t+(rnd()-.5)*13;
       const na=a+(rnd()>.5?.88:-.88)+(rnd()-.5)*.42,nl=9+rnd()*11;
       c.strokeStyle=(rnd()>.72?darkTones:tones)[(rnd()*3)|0]||tones[0];
       c.lineWidth=1.5;c.globalAlpha=.96;c.beginPath();c.moveTo(x,y);
       c.quadraticCurveTo(x+Math.sin(na)*nl*.55,y-Math.cos(na)*nl*.55+3,
         x+Math.sin(na)*nl,y-Math.cos(na)*nl+8);c.stroke();}}
   c.globalAlpha=1;return;}
  // r17 multi-lobe leaf mass, NOT a fan from one base point: the fan
  // silhouette + long visible twigs were the cactus-plate read in every
  // foreground crown/planter. Nine overlapping sub-clumps of small leaves
  // (9-16px vs 14-22) fill the trapezoid card (narrow foot, broad crown),
  // dark heart -> lit top, ragged rim, real interior gaps. Same quad/tri.
  const lobes:[number,number,number][]=[];
  for(let i=0;i<9;i++){const t=i/8; // staggered rows up the card
    lobes.push([w/2+((i%3)-1)*(86+((i*37)%40))+(rnd()-.5)*36,
      h-58-t*(h-128)+(rnd()-.5)*30,86+rnd()*52]);}
  const inCard=(x:number,y:number)=>{ // trapezoid + elliptical rim thinning
    const hw=64+(1-y/h)*182;if(Math.abs(x-w/2)>hw)return false;
    const rim=Math.hypot((x-w/2)/246,(y-h*.47)/248);
    return rim<.78||rnd()>(rim-.78)*5.2;}; // r43c ragged card rim: trapezoid silhouette read as flat plate
  for(let i=0;i<2400;i++){const L=lobes[(rnd()*9)|0];
    const a=rnd()*6.28,rr=Math.pow(rnd(),.55)*L[2];
    const x=L[0]+Math.cos(a)*rr,y=L[1]+Math.sin(a)*rr*.82;
    if(!inCard(x,y))continue;
    c.fillStyle=darkTones[(rnd()*3)|0];c.globalAlpha=.10+rnd()*.07; // below alphaTest alone; stacks in the heart
    c.beginPath();c.ellipse(x,y,3+rnd()*4.6,2.2+rnd()*3.2,rnd()*3.14,0,7);c.fill();}
  c.globalAlpha=1;
  for(const L of lobes)for(let tw=0;tw<7;tw++){ // short twigs inside clumps only
    const a=rnd()*6.28;c.strokeStyle='rgba(66,54,40,.34)';c.lineWidth=1.6;
    c.beginPath();c.moveTo(L[0],L[1]);
    c.quadraticCurveTo(L[0]+Math.cos(a)*L[2]*.5,L[1]+Math.sin(a)*L[2]*.4,
      L[0]+Math.cos(a)*L[2]*.92,L[1]+Math.sin(a)*L[2]*.76);c.stroke();}
  for(let layer=0;layer<3;layer++)for(let i=0;i<2350;i++){ // r46c denser smaller leaves: foreground cards read as separate plates
    const L=lobes[(rnd()*9)|0],a=rnd()*6.28,rr=Math.pow(rnd(),layer===2?.72:.5)*L[2]*(layer===0?.82:1);
    const bx=L[0]+Math.cos(a)*rr,by=L[1]+Math.sin(a)*rr*.82;
    if(!inCard(bx,by))continue;
    if(layer<2&&rnd()>.945)continue; // r43c more pinhole gaps: solid card mass read as plate
    const la=Math.atan2(bx-w/2,-(by-h*.42))+(rnd()-.5)*1.7; // leaves point out/up, varied
    const ll=(7.4+rnd()*5.4)*(layer===2?.88:1),lw=ll*.34; // r46c leaf length down ~18%
    const tx=bx+Math.sin(la)*ll,ty=by-Math.cos(la)*ll;
    const px=Math.cos(la)*lw,py=Math.sin(la)*lw;
    const lit=layer===2||(layer===1&&by<h*.42&&rnd()>.45);
    c.fillStyle=rnd()>.992?'#b3945e':lit?tones[(rnd()*7)|0]
      :layer===0?darkTones[(rnd()*3)|0]:tones[1+((rnd()*5)|0)];
    c.globalAlpha=.96;
    c.beginPath();c.moveTo(bx,by);
    c.quadraticCurveTo(bx+(tx-bx)*.3+px,by+(ty-by)*.3+py,bx+(tx-bx)*.72+px*.45,by+(ty-by)*.72+py*.45);
    c.quadraticCurveTo(bx+(tx-bx)*.9,by+(ty-by)*.9,tx,ty);
    c.quadraticCurveTo(bx+(tx-bx)*.72-px*.45,by+(ty-by)*.72-py*.45,bx+(tx-bx)*.3-px,by+(ty-by)*.3-py);
    c.closePath();c.fill();
    if(layer===2&&rnd()>.55){c.strokeStyle='rgba(48,66,44,.42)';c.lineWidth=.9;
      c.beginPath();c.moveTo(bx,by);c.lineTo(tx,ty);c.stroke();}}
  // r8: denser spray per card — paired side leaves off each lobe point
  // (46% drawn, was 28% = see-through crown). The r17 multi-lobe rewrite
  // dropped this pass; without it lobe rims read sparse against sky even
  // though the heart is dense. Small mid-tone leaves only, texture-space
  // cost, zero extra quads/tris.
  for(const L of lobes)for(let i=0;i<240;i++){
    const a=rnd()*6.28,rr=Math.pow(rnd(),.55)*L[2];
    const bx=L[0]+Math.cos(a)*rr,by=L[1]+Math.sin(a)*rr*.82;
    if(!inCard(bx,by))continue;
    const la=Math.atan2(bx-w/2,-(by-h*.42))+(rnd()-.5)*1.2;
    for(const sd of[-1,1]){if(rnd()>.58)continue; // r41b: 58% drawn (r8 46%): planter shrubs still read as sparse sprigs over bare mulch at Low
      const ox=bx+Math.cos(la)*sd*(4+rnd()*5),oy=by+Math.sin(la)*sd*(4+rnd()*5);
      if(!inCard(ox,oy))continue;
      c.fillStyle=tones[1+((rnd()*5)|0)];c.globalAlpha=.95;
      c.beginPath();c.ellipse(ox,oy,4+rnd()*2.6,1.5+rnd()*.9,la+sd*.7,0,7);c.fill();}} // r46c side leaves smaller, less coin-oval
  c.globalAlpha=1;});}
// Window glass multiplier: sky gradient, diagonal sheen, dark reveal border
// and sill shadow painted in, so a flat pane reads recessed at street
// distance instead of a solid teal sticker. Tint lives in vertex colour.
function windowGlassTexture(){return canvasTexture(256,256,(c,w,h)=>{
 const g=c.createLinearGradient(0,0,0,h);
 g.addColorStop(0,'rgb(168,190,196)');g.addColorStop(.3,'rgb(122,148,158)'); // r19 deeper sky reflection: panes read pale stickers vs warm walls
 g.addColorStop(.58,'rgb(138,132,116)');g.addColorStop(.78,'rgb(76,94,102)');
 g.addColorStop(1,'rgb(48,66,76)'); // r14/r19: blue sky top, warm horizon band, deep interior foot
 c.fillStyle=g;c.fillRect(0,0,w,h);
 c.fillStyle='rgba(255,244,220,.13)';c.beginPath(); // diagonal warm sky sheen
 c.moveTo(w*.08,h);c.lineTo(w*.52,0);c.lineTo(w*.74,0);c.lineTo(w*.3,h);c.closePath();c.fill();
 c.fillStyle='rgba(255,255,255,.07)';c.beginPath();
 c.moveTo(w*.62,h);c.lineTo(w*.94,0);c.lineTo(w,0);c.lineTo(w*.78,h);c.closePath();c.fill();
 const rnd=seededRandom(31337);
 for(let i=0;i<38;i++){c.fillStyle=`rgba(28,34,36,${.05+rnd()*.09})`; // grime streaks
   c.fillRect(rnd()*w,0,2+rnd()*5,h*(.3+rnd()*.7));}
 c.fillStyle='rgba(18,24,28,.15)';c.fillRect(w*.58,h*.34,w*.3,h*.66); // r19 interior mass stronger: glass needs depth, not gradient card
 c.fillStyle='rgba(16,22,26,.13)';c.fillRect(0,h*.62,w*.44,h*.38); // r49b second interior mass, opposite corner
 // r49b painted mullion cross: geo mullions stop at street rows, so
 // upper/side panes (and every lit pane) read as flat sticky notes.
 // Texture-space divider subdivides every pane, zero tri.
 c.fillStyle='rgba(14,18,20,.42)';c.fillRect(w/2-5,0,10,h);c.fillRect(0,h*.34-4,w,8);
 c.fillStyle='rgba(255,250,238,.10)';c.fillRect(w/2+5,0,2,h);c.fillRect(0,h*.34+4,w,2);
 for(let y=14;y<h;y+=18){c.fillStyle='rgba(20,26,30,.045)';c.fillRect(0,y,w,2);} // blind slats
 c.strokeStyle='rgba(12,14,14,.30)';c.lineWidth=9;c.strokeRect(0,0,w,h); // reveal shadow
 c.strokeStyle='rgba(255,255,255,.28)';c.lineWidth=3;
 c.beginPath();c.moveTo(9,h-9);c.lineTo(w-9,h-9);c.stroke(); // sill light catch
 const fg=c.createLinearGradient(0,h-42,0,h);
 fg.addColorStop(0,'rgba(10,12,12,0)');fg.addColorStop(1,'rgba(10,12,12,.54)');
 c.fillStyle=fg;c.fillRect(0,h-42,w,42);});}
function curtainTexture(){return canvasTexture(256,256,(c,w,h)=>{
 c.fillStyle='rgb(186,176,158)';c.fillRect(0,0,w,h); // curtain albedo down: read as white paper at sunset
 for(let x=0;x<w;x+=18){const g=c.createLinearGradient(x,0,x+18,0); // vertical folds
   g.addColorStop(0,'rgba(70,62,50,.30)');g.addColorStop(.45,'rgba(255,252,242,.22)');
   g.addColorStop(1,'rgba(70,62,50,.30)');c.fillStyle=g;c.fillRect(x,0,18,h);}
 const g=c.createLinearGradient(0,0,0,h);
 g.addColorStop(0,'rgba(60,52,42,.34)');g.addColorStop(.25,'rgba(60,52,42,0)');
 g.addColorStop(1,'rgba(60,52,42,.4)');c.fillStyle=g;c.fillRect(0,0,w,h);
 c.fillStyle='rgba(40,36,28,.38)';c.fillRect(w/2-5,0,10,h);c.fillRect(0,h*.34-4,w,8); // r49b curtain panes get the same mullion cross, not blank paper
 c.strokeStyle='rgba(12,14,14,.5)';c.lineWidth=15;c.strokeRect(0,0,w,h);});}
// r65c lit-pane emissive multiplier: emissive was white x vertex colour
// with NO map, so at dusk/night intensity (1.99-2.6) the glow washed the
// diffuse glass/curtain texture flat -- every lit pane read as a uniform
// cream/blue sticker, mullion cross (r49b) invisible outside hero rows.
// This near-white multiplier (mean ~.8 linear, so registered day/night
// intensities keep their meaning) puts the structure INTO the glow:
// bright upper room, dimmer foot, interior masses, blind slats or curtain
// folds, and a dark mullion cross on every lit pane. Zero tri/draw change:
// same shared buckets, one extra sample on lit-pane fragments only.
function litPaneEmissiveTexture(curtain:boolean){return canvasTexture(256,256,(c,w,h)=>{
 const g=c.createLinearGradient(0,0,0,h);
 g.addColorStop(0,'rgb(252,250,246)');g.addColorStop(.45,'rgb(244,240,232)');
 g.addColorStop(.8,'rgb(214,206,192)');g.addColorStop(1,'rgb(168,158,142)');
 c.fillStyle=g;c.fillRect(0,0,w,h);
 if(curtain){for(let x=0;x<w;x+=18){const fg=c.createLinearGradient(x,0,x+18,0);
   fg.addColorStop(0,'rgba(88,78,62,.42)');fg.addColorStop(.45,'rgba(255,255,255,.16)');
   fg.addColorStop(1,'rgba(88,78,62,.42)');c.fillStyle=fg;c.fillRect(x,0,18,h);}}
 else{c.fillStyle='rgba(52,48,42,.34)';c.fillRect(w*.58,h*.34,w*.3,h*.66); // interior mass silhouettes in the glow
  c.fillStyle='rgba(52,48,42,.26)';c.fillRect(0,h*.62,w*.44,h*.38);
  for(let y=14;y<h;y+=18){c.fillStyle='rgba(60,56,48,.20)';c.fillRect(0,y,w,3);} // blind slats
  c.fillStyle='rgba(255,255,255,.20)';c.beginPath(); // lamp-side bright wedge
  c.moveTo(w*.06,h*.72);c.lineTo(w*.4,0);c.lineTo(w*.58,0);c.lineTo(w*.28,h*.72);c.closePath();c.fill();}
 c.fillStyle='rgba(24,22,20,.72)';c.fillRect(w/2-5,0,10,h);c.fillRect(0,h*.34-4,w,8); // mullion cross, dark in the glow
 c.strokeStyle='rgba(24,22,20,.55)';c.lineWidth=11;c.strokeRect(0,0,w,h);});}
type Bucket={geos:THREE.BufferGeometry[];xs:number[];zs:number[];mat:THREE.Material;cast:boolean;tier:number};
// LOD tiers: 0 core (silhouette/ground/buildings, visible to viewDist),
// 1 detail (small/thin props, hidden past ~20m at medium), 2 leaf (quad soup,
// sparse-index LOD as it recedes — same mesh, fewer quads drawn),
// 3 prop (benches/planters/cafe clutter: culled past ~54m at medium and
// never shadow-casting; contact shadows ground them).
type LodEntry={mesh:THREE.Mesh;x0:number;z0:number;x1:number;z1:number;tier:number;cast:boolean;
 idx?:THREE.BufferAttribute[];lod:number;tri:number;uploaded?:boolean;hyst?:number;farSince?:number};
const ENC_TABLE=new Uint8Array(1025);
for(let i=0;i<=1024;i++)ENC_TABLE[i]=Math.round(255*Math.pow(i/1024,1/2.2));
// Vertex colours are stored as sRGB-encoded uint8 (perceptually uniform steps;
// linear uint8 would band badly on dark props). Every vertexColors material
// decodes vColor in the fragment shader. pushGeo does the encoding.
export function patchVcSRGB(m:THREE.MeshStandardMaterial,emissive=false,nearFade=false){
 m.onBeforeCompile=(sh)=>{
  if(nearFade){ // foliage only: a card crossing the near plane used to smear
   // a giant diagonal leaf streak across the screen. Stochastic discard by
   // view depth dissolves cards inside ~3.3m of the camera (screen-door,
   // no transparency sorting, no extra draw/tri; shadow depth unchanged).
   sh.vertexShader='varying float vVelViewZ;\n'+sh.vertexShader
     .replace('#include <project_vertex>','#include <project_vertex>\n\tvVelViewZ=-mvPosition.z;');
   sh.fragmentShader='varying float vVelViewZ;\n'+sh.fragmentShader
     .replace('#include <alphatest_fragment>',`#include <alphatest_fragment>
\t{float velFade=smoothstep(.95,3.3,vVelViewZ); // gate shot: .45-1.9 left a dotted ghost of the streak at ~1.4m
\t float velHash=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
\t if(velHash>velFade)discard;}`);}
  // r61c: pow(vColor,2.2) ran per fragment on every vertex-colour
  // material (city/ground/leaf/ridge = most of the frame's fill).
  // vColor is a normalised uint8 in [0,1], where x*x*(.74+.26x)
  // tracks x^2.2 to max abs err .0054 (at x~.80, ~1.4/255 after
  // encode) with 2 mul + 1 mad per channel instead of the SFU
  // log2/exp2 pair pow() lowers to. Bench (JS replica, vec3):
  // 107.7 -> 55.2 ns (0.51x); GPU gain direction-only, no FPS claim.
  sh.fragmentShader=sh.fragmentShader
   .replace('#include <color_fragment>',
     'vec3 vcLin=vColor*vColor*(.74+.26*vColor);\n\tdiffuseColor.rgb *= vcLin;')
   .replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>'+
     (emissive?'\n\ttotalEmissiveRadiance *= vcLin;':''));};
 m.customProgramCacheKey=()=>'vc-srgb'+(emissive?'-em':'')+(nearFade?'-nf':'');return m;}
// Animated fountain water/jet. City geometry is merged in world coords,
// so the shader keys ripples/streaks off position; time advances in
// onBeforeRender (no Game.ts hook, no per-frame CPU beyond a uniform).
// userData.keep stops resolveMat normalising these into shared buckets
// (which also quantized jet opacity .16 -> .42 and killed the shader).
const fountainTime={value:0};
function fountainTick(){fountainTime.value=performance.now()/1000%3600;}
let fountainWater:THREE.MeshStandardMaterial|null=null;
function fountainWaterMat(){if(fountainWater)return fountainWater;
 const m=new THREE.MeshStandardMaterial({color:'#17404e',roughness:.26,metalness:.05, // r14: deeper teal basin so foam/jet read against it at sunset
  envMapIntensity:.38,transparent:true,opacity:.96,emissive:'#102028',emissiveIntensity:.3});
 m.userData.keep=true;m.onBeforeRender=fountainTick;
 m.onBeforeCompile=sh=>{sh.uniforms.uFTime=fountainTime;
  sh.vertexShader='varying vec3 vFPos;\n'+sh.vertexShader
   .replace('#include <begin_vertex>','#include <begin_vertex>\n\tvFPos=position;');
  sh.fragmentShader='varying vec3 vFPos;uniform float uFTime;\n'+sh.fragmentShader
   .replace('#include <color_fragment>',`#include <color_fragment>
   {float fr=length(vFPos.xz-vec2(0.0,24.0));
    float fang=atan(vFPos.z-24.0,vFPos.x);
    // expanding ripple rings from the centre column + chop
    float rip=sin(fr*13.0-uFTime*3.4)*.5+sin(fr*23.0+fang*6.0-uFTime*5.1)*.3
      +sin(fang*14.0+fr*7.0-uFTime*2.2)*.2;
    diffuseColor.rgb*=0.92+rip*0.10;
    // foam where the arcs land (r~4.05) and under the curtain (r~1.5),
    // breathing so the strike points shimmer instead of sitting painted
    float foam=exp(-pow((fr-4.05)/0.62,2.0))*(0.5+0.5*sin(uFTime*2.6+fang*9.0+sin(fang*23.0)*1.8))
      +exp(-pow((fr-1.5)/0.34,2.0))*(0.5+0.5*sin(uFTime*3.1-fang*7.0));
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.66,0.74,0.74),clamp(foam,0.0,1.0)*0.42);}`);}; // r49b shader foam carries the strike ring now the solid flecks shrank
 m.customProgramCacheKey=()=>'vel-fountain-water';
 fountainWater=m;return m;}
let fountainJet:THREE.MeshStandardMaterial|null=null;
function fountainJetMat(){if(fountainJet)return fountainJet;
 const m=new THREE.MeshStandardMaterial({color:'#a9c6d2',roughness:.35,metalness:0,
  envMapIntensity:.3,transparent:true,opacity:.46,depthWrite:false,
  side:THREE.DoubleSide,emissive:'#7d9fab',emissiveIntensity:.12});
 m.userData.keep=true;m.onBeforeRender=fountainTick;
 m.onBeforeCompile=sh=>{sh.uniforms.uFTime=fountainTime;
  sh.vertexShader='varying vec3 vFPos;uniform float uFTime;\n'+sh.vertexShader
   .replace('#include <begin_vertex>',`#include <begin_vertex>
   {vec2 fc=transformed.xz-vec2(0.0,24.0);
    float pulse=1.0+0.025*sin(uFTime*2.3+transformed.y*2.6+atan(fc.y,fc.x)*3.0);
    transformed.xz=vec2(0.0,24.0)+fc*pulse; // plume/mist breathe, arcs sway a touch
    vFPos=position;}`);
  sh.fragmentShader='varying vec3 vFPos;uniform float uFTime;\n'+sh.fragmentShader
   .replace('#include <color_fragment>',`#include <color_fragment>
   {float fr=length(vFPos.xz-vec2(0.0,24.0));
    float fang=atan(vFPos.z-24.0,vFPos.x);
    // streaks race along the flow: down the curtain, out along the arcs,
    // up the plume — one phase field keyed off radius/height/angle
    float streak=0.74+0.26*sin(fr*15.0-vFPos.y*8.0-uFTime*10.0+sin(fang*13.0)*2.6+sin(fang*29.0)*1.2);
    // r60c: curtain was a near-uniform 0.80 sheet; front+back faces of
    // the DoubleSide cylinder stacked to ~0.60 alpha and read as a
    // glass panel under the bowl. Squared-sine strands leave real
    // transparent gaps, and the sheet dissolves toward the basin so
    // the stone column shows through (stacked ceiling ~0.36).
    float strand=pow(0.5+0.5*sin(fang*37.0+sin(vFPos.y*7.0+uFTime*6.0)*2.4+sin(fang*11.0)*1.7),1.6);
    float curtain=(0.10+0.34*strand)*smoothstep(1.82,2.30,vFPos.y);
    float mist=smoothstep(1.35,0.95,vFPos.y)*smoothstep(2.6,3.6,fr);
    float a=mix(streak,curtain,smoothstep(1.9,1.45,fr)*smoothstep(1.15,1.45,fr));
    a=mix(a,0.15+0.09*sin(uFTime*1.9+fang*5.0),mist); // r49b landing mist alpha halved: solid ico edges showed through
    a*=smoothstep(5.15,4.55,vFPos.y); // plume crown dissolves, no white cone cap
    diffuseColor.a*=a;
    diffuseColor.rgb*=0.94+streak*0.12;}`);};
 m.customProgramCacheKey=()=>'vel-fountain-jet';
 fountainJet=m;return m;}
// Anti-repeat ground blend: second sample of the same map, rotated ~37deg and
// scaled 0.317x, mixed by a low-frequency field. One extra fetch on ground
// pixels only; kills the visible tile period on plaza/sidewalk/road without
// a second texture or geometry. Call AFTER patchVcSRGB (chains it).
export function patchGroundBlend(m:THREE.MeshStandardMaterial,strength=.34){
 const prev=m.onBeforeCompile;
 m.onBeforeCompile=(sh,renderer)=>{prev?.call(m,sh,renderer);
  sh.fragmentShader=sh.fragmentShader.replace('#include <map_fragment>',
   `vec4 sampledDiffuseColor = texture2D( map, vMapUv );
    vec2 gbuv = mat2( .8, -.6, .6, .8 ) * vMapUv * .53 + vec2( .371, .733 );
    float gbmix = .5 + .5 * sin( vMapUv.x * 2.13 + sin( vMapUv.y * 1.71 ) * 2.3 )
                        * sin( vMapUv.y * 1.93 + 1.3 );
    sampledDiffuseColor = mix( sampledDiffuseColor, texture2D( map, gbuv ),
      ${strength.toFixed(2)} * ( .35 + .65 * gbmix ) );
    diffuseColor *= sampledDiffuseColor;`);};
 m.customProgramCacheKey=()=>'vc-srgb-groundblend'+strength;return m;}
// Granite slab overlay for pavement: painted slab tone/joints (near-white
// multiplier canvas) over CC0 concrete detail. Slab UV = raw geometry UV
// (world metres / tile); concrete map transform repeats (1,2), hence the
// vec2(1,.5) un-scale. Chains after patchGroundBlend.
function patchSlabOverlay(m:THREE.MeshStandardMaterial,slab:THREE.Texture){
 const prev=m.onBeforeCompile;
 m.onBeforeCompile=(sh,renderer)=>{prev?.call(m,sh,renderer);
  sh.uniforms.slabMap={value:slab};
  sh.vertexShader='varying vec3 vSlabN;\n'+sh.vertexShader
   .replace('#include <beginnormal_vertex>','#include <beginnormal_vertex>\n\tvSlabN=objectNormal;');
  sh.fragmentShader=('uniform sampler2D slabMap;varying vec3 vSlabN;\n'+sh.fragmentShader)
   .replace('diffuseColor *= sampledDiffuseColor;',
    // r41b: slab joints/tone repeated on a perfect 7.2m period across
    // the whole plaza. A low-frequency warm/cool value field (period
    // ~55m, incommensurate with the tile) drifts whole slab fields so
    // the grid stops reading as one stamped sheet. Joints untouched.
    `vec4 slabTone = texture2D( slabMap, vMapUv * vec2( 1.0, 0.5 ) );
     float slabMacro = .5 + .5 * sin( vMapUv.x * .83 + sin( vMapUv.y * .61 ) * 2.6 ) * sin( vMapUv.y * .71 + 1.7 );
     slabTone.rgb *= mix( vec3( .93, .95, .99 ), vec3( 1.05, 1.02, .96 ), slabMacro );
     // r46c: slab joints are a FLOOR pattern. On vertical pavement faces
     // (planter body/rim, retaining walls) they printed as crate slats —
     // the planter still read as a wooden box after the r43 granite tint.
     // Fade the overlay out unless the face points up (merged geometry is
     // world-baked, so objectNormal is the world normal).
     slabTone = mix( vec4( 1.0 ), slabTone, smoothstep( .3, .72, normalize( vSlabN ).y ) );
     diffuseColor *= sampledDiffuseColor * slabTone * 1.06;`);};
 m.customProgramCacheKey=()=>'vc-srgb-groundblend-slab';return m;}
// Foliage / rock tones are flat-shaded; palette is deliberately desaturated and deep
// (stylized-realistic) — no candy greens, no macaron pinks anywhere in the world.
const FLAT_COLORS=new Set(['#2e4a38','#38543f','#425f42','#4d6b45','#5a7350','#31493a','#3c5a44','#47634a',
 '#263f34','#2f4a3c','#3a5546','#6f7370','#7d8078','#5d615c','#8a8d84','#4c5a50','#55665a','#6f7a76',
 '#7a7d76','#666a64','#97938a','#5d6b58','#52684c','#4a6248']);
export const LEAF=['#2e4a38','#38543f','#425f42','#4d6b45','#5a7350'];
export const PINE_LEAF=['#263f34','#2f4a3c','#3a5546','#31493a'];
export const CANVAS=['#a08e6e','#55654f','#71504a','#46586a','#8a7658','#4f5f4f']; // r17 lifted: parasols read as black discs in shade (still sun-faded, not candy)
export class CityBuilder {
 group=new THREE.Group(); colliders:Collider[]=[]; interactables:Interactable[]=[]; surfaces:Surface[]=[]; chunks=new Map<string,THREE.Group>();
 private buckets=new Map<string,Bucket>(); private mats=new Map<string,THREE.Material>(); private rnd=seededRandom(20261217); private id=0;
 private facadeMats=new Map<string,THREE.Material>(); private groundMats=new Map<string,THREE.Material>();
 private chunkKey(x:number,z:number){return `${Math.floor(x/120)},${Math.floor(z/120)}`;}
 private chunk(x:number,z:number){const k=this.chunkKey(x,z);if(!this.chunks.has(k)){const g=new THREE.Group();g.name='chunk-'+k;g.matrixAutoUpdate=false;this.chunks.set(k,g);this.group.add(g);}return this.chunks.get(k)!;}
 // ---- vertex-colour shared materials -------------------------------------
 // Every prop colour used to be its own material => its own bucket mesh per
 // chunk (199 draws in one centre chunk). Now colour lives in a uint8 vertex
 // attribute and only (roughness, metalness, flat, side, map, emissive) pick
 // the shared material: ~20 materials total, colour variety unchanged.
 // mat() returns a cached proxy carrying {vc colour, shared material};
 // pushGeo resolves it. Direct MeshStandardMaterials built in buildCity are
 // normalised the same way in resolveMat().
 private sharedMats=new Map<string,THREE.Material>();
 // r4 night: emissive buckets >=.58 are all light sources (lamp bulb,
 // lantern, shop strip, traffic, beacon, lighthouse, campfire). They
 // used to burn at one fixed intensity day and night; setLampGlow now
 // drives them (dim by day, ~1.9x after dark) with no new material/draw.
 // Lit-window buckets (.38) stay on registerNightPane, untouched.
 private glowBuckets:{mat:THREE.MeshStandardMaterial,base:number}[]=[];
 private sharedMat(o:{rough:number,metal:number,emissive?:number,flat?:boolean,side?:THREE.Side,
   transparent?:boolean,opacity?:number,map?:THREE.Texture|null,emissiveMap?:THREE.Texture|null,alphaTest?:number,depthWrite?:boolean,
   normalMap?:THREE.Texture|null,roughnessMap?:THREE.Texture|null,normalScale?:number,envI?:number}){
   const qr=o.rough<.25?.16:o.rough<.5?.42:o.rough<.76?.68:.9;
   const qm=o.metal<.14?0:o.metal<.34?.25:.5;
   const em=o.emissive? (o.emissive<.2?.12:o.emissive<.45?.38:o.emissive<.65?.58:.82):0;
   const op=o.transparent?((o.opacity??1)<.55?.42:.9):1;
   const key=[qr,qm,em,o.flat?1:0,o.side??0,o.transparent?1:0,op,o.map?o.map.uuid:'-',o.emissiveMap?o.emissiveMap.uuid:'-',o.alphaTest??0,o.depthWrite===false?0:1,o.normalMap?o.normalMap.uuid:'-',o.roughnessMap?o.roughnessMap.uuid:'-',o.envI??.55].join('|');
   let m=this.sharedMats.get(key);
   if(!m){const sm=new THREE.MeshStandardMaterial({vertexColors:true,roughness:qr,metalness:qm,
     flatShading:!!o.flat,side:o.side??THREE.FrontSide,transparent:!!o.transparent,opacity:op,
     ...(o.map?{map:o.map}:{}),...(o.emissiveMap?{emissiveMap:o.emissiveMap}:{}),alphaTest:o.alphaTest??0,depthWrite:o.depthWrite!==false,
     ...(o.normalMap?{normalMap:o.normalMap,normalScale:new THREE.Vector2(o.normalScale??.6,o.normalScale??.6)}:{}),
     ...(o.roughnessMap?{roughnessMap:o.roughnessMap}:{}),
     emissive:em?0xffffff:0x000000,emissiveIntensity:em,envMapIntensity:o.envI??.55}); // default .55: full IBL washed facades orange-flat at sunset
     patchVcSRGB(sm,!!em); // emissive tinted by vertex colour, like old per-colour mats
     if(em>=.58){this.glowBuckets.push({mat:sm,base:em});
       sm.emissiveIntensity=em*(.32+1.55*Math.max(0,this.lampGlowApplied));}
     m=sm;this.sharedMats.set(key,m);}
   return m;}
 private vcProxy(color:THREE.Color,shared:THREE.Material){
   const proxy=new THREE.MeshStandardMaterial({color});
   proxy.userData.vc={color,shared};return proxy;}
 mat(color:string,rough=.82,metal=0,emissive=0){
   const k=color+'|'+rough+'|'+metal+'|'+emissive;
   let hit=this.mats.get(k); if(hit)return hit;
   const n=parseInt(color.slice(1),16);
   const q=(v:number)=>Math.min(252,Math.round(v/9)*9); // fine step: coarse steps turned warm greys pink
   const qc=new THREE.Color(q(n>>16&255)/255,q(n>>8&255)/255,q(n&255)/255);
   // THREE.Color from 0..1 floats is linear-srgb working space; the old hex
   // colour was converted sRGB->linear. Match it or every prop washes out.
   qc.convertSRGBToLinear();
   hit=this.vcProxy(qc,this.sharedMat({rough,metal,emissive,flat:FLAT_COLORS.has(color)}));
   this.mats.set(k,hit);return hit;}
 private resolveCache=new WeakMap<THREE.Material,{mat:THREE.Material,color:THREE.Color|null}>();
 private resolveMat(mat:THREE.Material):{mat:THREE.Material,color:THREE.Color|null}{
   const hit=this.resolveCache.get(mat); if(hit)return hit;
   const out=this.resolveMatSlow(mat); this.resolveCache.set(mat,out); return out;}
 private resolveMatSlow(mat:THREE.Material):{mat:THREE.Material,color:THREE.Color|null}{
   if((mat as any).userData?.keep)return {mat,color:null}; // animated fountain water/jet: own bucket, shader time uniform
   const vc=(mat as any).userData?.vc;
   if(vc)return {mat:vc.shared,color:vc.color};
   const sm=mat as THREE.MeshStandardMaterial;
   // Textured vertex-colour materials (ground, ridge, leaf) and emissive-map
   // materials (sign atlas) are already shared: keep them as-is.
   if(sm.isMeshStandardMaterial&&!sm.emissiveMap&&!(sm.vertexColors&&sm.map)&&!sm.normalMap){
     if(sm.vertexColors)return {mat,color:null}; // leafMat
     const em=sm.emissive&&sm.emissive.getHex()!==0?sm.emissiveIntensity:0;
     if(sm.map&&sm.color.getHex()===0xffffff&&!em)return {mat,color:null}; // bark: no tint needed
     return {mat:this.sharedMat({rough:sm.roughness,metal:sm.metalness,emissive:em,
       flat:sm.flatShading,side:sm.side,transparent:sm.transparent,opacity:sm.opacity,
       map:sm.map,alphaTest:sm.alphaTest,depthWrite:sm.depthWrite}),color:sm.color};}
   return {mat,color:null};}
 // Shared textured ground material; per-mesh scale lives in geometry UVs so roads/discs merge.
 private groundMatSet=new Set<THREE.Material>();
 groundMat(kind:string){if(!this.groundMats.has(kind)){
   const cc=CC0_GROUND[kind];
   if(cc){const [pre,rx,ry,ns,tint,rough,envI]=cc;
     const m=new THREE.MeshStandardMaterial({
       map:cc0Texture(pre+'_diffuse.webp',true,rx,ry),vertexColors:true,
       ...(ns?{normalMap:cc0Texture(pre+'_normal.webp',false,rx,ry),
         normalScale:new THREE.Vector2(ns,ns),
         roughnessMap:cc0Texture(pre+'_roughness.webp',false,rx,ry)}:{}),
       roughness:rough,metalness:0,envMapIntensity:envI});
     m.color.setRGB(tint[0],tint[1],tint[2]);
     patchVcSRGB(m);
     if(['stone','road','concrete','grass','sand','dirt','pavement'].includes(kind))patchGroundBlend(m,kind==='stone'?.16:kind==='pavement'?.22:kind==='concrete'?.38:.3); // strong blend ghosted 3x-scale setts over the cobble
     if(kind==='pavement')patchSlabOverlay(m,groundTexture('pavement'));
     this.groundMats.set(kind,m);this.groundMatSet.add(m);
     return m;}
   const tex=groundTexture(kind);
   const hard=['pavement','road','concrete','stone','wood','corrugated','container','rooftile'].includes(kind);
   const dm=hard?derivedMaps(tex,kind==='corrugated'||kind==='container'?2.2:kind==='pavement'?1.1:1.5):null;
   const m=new THREE.MeshStandardMaterial({map:tex,vertexColors:true,
     ...(dm?{normalMap:dm.normal,normalScale:new THREE.Vector2(kind==='pavement'?.3:.55,kind==='pavement'?.3:.55)}:{}),
     roughness:kind==='road'?.82:kind==='sand'?.98:kind==='corrugated'?.6:
       kind==='pavement'?.87:kind==='stone'?.84:kind==='concrete'?.88:kind==='container'?.72:.97,
     metalness:kind==='road'?.03:kind==='corrugated'?.32:kind==='container'?.2:0,
     envMapIntensity:kind==='pavement'?.34:kind==='stone'?.4:kind==='container'?.44:.35});
   patchVcSRGB(m);
   if(['pavement','rice','ripe'].includes(kind))patchGroundBlend(m,kind==='pavement'?.17:.36);
   this.groundMats.set(kind,m);this.groundMatSet.add(m);}
   return this.groundMats.get(kind)!;}
 macroColor(geo:THREE.BufferGeometry,ox=0,oz=0){ // low-frequency warm/dry vs cool/damp drift
   const pos=geo.attributes.position as THREE.BufferAttribute,col=new Uint8Array(pos.count*3);
   for(let i=0;i<pos.count;i++){const wx=pos.getX(i)+ox,wz=pos.getZ(i)+oz;
     const m1=Math.sin(wx*.021+1.7)*Math.cos(wz*.017-.6)+Math.sin((wx-wz)*.008)*.7;
     const m2=Math.sin(wx*.007-2.2)*Math.cos(wz*.009+1.1);
     const v=Math.max(.84,Math.min(1.07,.94+m1*.09+m2*.07+Math.sin(wx*.31+wz*.23)*.03+Math.sin(wx*.113+Math.sin(wz*.071)*2.4)*Math.sin(wz*.097+1.3)*.045));
     // sRGB-encode like groundDisc: raw v*255 decoded through pow(2.2) made
     // ribbons/planes ~25% darker than discs of the same material.
     const enc=(t:number)=>Math.min(255,255*Math.pow(Math.max(0,Math.min(1,t)),1/2.2));
     col[i*3]=enc(v*(1+m2*.035));col[i*3+1]=enc(v);col[i*3+2]=enc(v*(1-m1*.03));}
   geo.setAttribute('color',new THREE.BufferAttribute(col,3,true));return geo;}
 uvScale(geo:THREE.BufferGeometry,su:number,sv:number){const uv=geo.attributes.uv as THREE.BufferAttribute;
   for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*su,uv.getY(i)*sv);return geo;}
 private unitBox=(()=>{const g=new THREE.BoxGeometry(1,1,1);g.computeBoundingSphere();return g;})();
 private unitPlane=(()=>{const g=new THREE.PlaneGeometry(1,1);g.computeBoundingSphere();return g;})();
 private icoCache=new Map<number,THREE.BufferGeometry>();
 private ico(detail:number){let g=this.icoCache.get(detail);
   if(!g){g=new THREE.IcosahedronGeometry(1,detail);g.computeBoundingSphere();this.icoCache.set(detail,g);}return g.clone();}
 private tmpM=new THREE.Matrix4(); private tmpQ=new THREE.Quaternion();
 private tmpE=new THREE.Euler(); private tmpV=new THREE.Vector3(); private tmpS=new THREE.Vector3();
 addGeo(geo:THREE.BufferGeometry,mat:THREE.Material,x:number,y:number,z:number,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1,cast=true,forceTier=-1){
   this.tmpQ.setFromEuler(this.tmpE.set(rx,ry,rz));
   geo.applyMatrix4(this.tmpM.compose(this.tmpV.set(x,y,z),this.tmpQ,this.tmpS.set(sx,sy,sz)));
   this.pushGeo(geo,mat,x,z,cast,forceTier); }
 // Geometry already in world coordinates (conforming roads/discs); bucket by a representative point.
 pushGeo(geo:THREE.BufferGeometry,mat:THREE.Material,x:number,z:number,cast=true,forceTier=-1){
   const {mat:bucketMat,color:vcColor}=this.resolveMat(mat);
   // Keep indexed geometry indexed (toNonIndexed tripled vertex memory and
   // vertex-shader work). Non-indexed sources (icosahedra) get a sequential
   // index so mergeGeometries accepts the mixed bucket.
   if(!geo.index){const n=geo.attributes.position.count,idx=new Uint32Array(n);
     for(let i=0;i<n;i++)idx[i]=i;geo.setIndex(new THREE.BufferAttribute(idx,1));}
   const n=geo.attributes.position.count;
   if((bucketMat as THREE.MeshStandardMaterial).vertexColors){
     const existing=geo.attributes.color as THREE.BufferAttribute|undefined;
     // Fast path: pre-encoded uint8 colours with no tint (leaf, macro ground)
     // pass through untouched — this was a per-vertex encode loop over ~1.6M verts.
     if(!(existing&&existing.array instanceof Uint8Array&&!vcColor)){
     const col=new Uint8Array(n*3);
     const mr=vcColor?vcColor.r:1,mg=vcColor?vcColor.g:1,mb=vcColor?vcColor.b:1;
     const enc=(v:number)=>ENC_TABLE[Math.max(0,Math.min(1024,Math.round(v*1024)))];
     if(existing){const isU8=existing.array instanceof Uint8Array,ea=existing.array as any;
       for(let i=0;i<n;i++){const o=i*3;
         col[o]=enc((isU8?ea[o]/255:ea[o])*mr);col[o+1]=enc((isU8?ea[o+1]/255:ea[o+1])*mg);
         col[o+2]=enc((isU8?ea[o+2]/255:ea[o+2])*mb);}}
     else{const br=enc(mr),bg=enc(mg),bb=enc(mb);
       const pat=new Uint8Array(3072);for(let i=0;i<1024;i++){pat[i*3]=br;pat[i*3+1]=bg;pat[i*3+2]=bb;}
       for(let o=0;o<n*3;o+=3072)col.set(pat.subarray(0,Math.min(3072,n*3-o)),o);}
     geo.setAttribute('color',new THREE.BufferAttribute(col,3,true));}
   } else if(geo.attributes.color)geo.deleteAttribute('color'); // ribbon macro tint on plain mats broke merges
   const bm=bucketMat as THREE.MeshStandardMaterial;
   if(bm.map||bm.normalMap||bm.emissiveMap){
     if(!geo.attributes.uv)geo.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(n*2),2));
   } else if(geo.attributes.uv)geo.deleteAttribute('uv');
   if(!geo.attributes.normal)geo.computeVertexNormals();
   {const nor=geo.attributes.normal as THREE.BufferAttribute; // int8 normals: -9B/vert
    if(!(nor.array instanceof Int8Array)){const a=new Int8Array(n*3),na=nor.array as Float32Array;
      for(let i=0;i<n*3;i++)a[i]=na[i]*127;
      geo.setAttribute('normal',new THREE.BufferAttribute(a,3,true));}}
   if(cast&&n<=600){ // small props: contact shadow is enough (radius from
     // the clone-inherited sphere when present, else one compute)
     if(!geo.boundingSphere)geo.computeBoundingSphere();
     if(geo.boundingSphere&&geo.boundingSphere.radius<.9)cast=false;}
   // LOD tier by material class + world size. Ground/facade/sign/bark/ridge/
   // contact/AO are core at any size (they carry the skyline and street read);
   // leaf quad soup gets sparse-index LOD; small or thin props are detail.
   let tier=forceTier>=0?forceTier:0;
   if(forceTier>=0){/* caller-pinned tier (sign boards stay with their text) */}
   // r15: contact/AO/lamp-pool are grounding, not detail. As tier 1 they
   // popped at the detail cell edge (11m rect at Low, ~23m Medium): whole
   // cells of tree shadows / wall AO / night pools blinked in while
   // walking, and plaza trees past 11m floated with leaf cast off at
   // Low/Medium. Tier 3 (propDist 22m Low / ~55m Medium) keeps them;
   // total merged cost is ~3.9k tri city-wide, a few extra draws.
   else if(bucketMat===this.contactMat||bucketMat===this.aoMatCache||bucketMat===this.poolMatCache)tier=3;
   else if(bucketMat===this.leafMatCache||this.sprayMatSet.has(bucketMat))tier=2;
   else if(!this.groundMatSet.has(bucketMat)&&!this.signMatSet.has(bucketMat)
     &&!this.barkMatSet.has(bucketMat)&&bucketMat!==this.ridgeMat
     &&bucketMat!==this.contactMat&&bucketMat!==this.aoMatCache){
     if(!geo.boundingSphere)geo.computeBoundingSphere();
     const r=geo.boundingSphere?geo.boundingSphere.radius:99;
     if(r<=.62)tier=1;
     else if(r<=1.35&&n<=64){ // thin parts: mullions, transoms, rails, slats
       if(!geo.boundingBox)geo.computeBoundingBox();
       const bb=geo.boundingBox!;
       const dims=[bb.max.x-bb.min.x,bb.max.y-bb.min.y,bb.max.z-bb.min.z].sort((a,b)=>a-b);
       if(dims[1]<=.09)tier=1;}
     // Street props (bench/planter/crate/cafe set): small and low. They
     // were tier-0 core, drawn to the full view distance (300m at High /
     // menu orbit) and shadow-casting — a large slice of menu draw calls
     // for objects a few pixels tall at that range.
     if(tier===0&&r<=2.3&&geo.boundingSphere&&
       geo.boundingSphere.center.y+r<=7.5)tier=3;}
   if(tier===1||tier===3)cast=false; // detail/props never cast: contact shadows ground them
   const key=(bucketMat as any).uuid+'|'+(cast?1:0)+'|'+tier;
   let bk=this.buckets.get(key);
   if(!bk){bk={geos:[],xs:[],zs:[],mat:bucketMat,cast,tier};this.buckets.set(key,bk);}
   bk.geos.push(geo);bk.xs.push(x);bk.zs.push(z); }
 box(x:number,y:number,z:number,w:number,h:number,d:number,mat:THREE.Material,ry=0,cast?:boolean){
   this.addGeo(this.unitBox.clone(),mat,x,y,z,0,ry,0,w,h,d,cast??true);}
 // Box wearing a ground texture at real-world scale (retaining walls, docks, wells).
 texBox(x:number,y:number,z:number,w:number,h:number,d:number,kind:string,ry=0,tint:number|[number,number,number]=1){ // r43c RGB tint: scalar tint could not cool the planter granite
   const tile=GROUND_TILE[kind]||8;
   const g=this.unitBox.clone();
   {const uv=g.attributes.uv as THREE.BufferAttribute; // per-face world scale: +x,-x,+y,-y,+z,-z
    const faceScale:[[number,number],[number,number],[number,number],[number,number],[number,number],[number,number]]=
      [[d/tile,h/tile],[d/tile,h/tile],[w/tile,d/tile],[w/tile,d/tile],[w/tile,h/tile],[w/tile,h/tile]];
    for(let f=0;f<6;f++)for(let v=0;v<4;v++){const i=f*4+v;
      uv.setXY(i,uv.getX(i)*Math.max(faceScale[f][0],.3),uv.getY(i)*Math.max(faceScale[f][1],.3));}}
   const hash=Math.abs(Math.sin(x*12.9898+z*78.233)*43758.5453)%1; // per-instance offset + tint
   const uv=g.attributes.uv as THREE.BufferAttribute;
   for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)+hash*3.7,uv.getY(i)+hash*1.3);
   const n=g.attributes.position.count,col=new Uint8Array(n*3),v=.9+hash*.16;
   const tv=Array.isArray(tint)?tint:[tint,tint,tint];
   const enc=(t:number)=>ENC_TABLE[Math.max(0,Math.min(1024,Math.round(t*1024)))];
   const cr=enc(v*tv[0]*(1+(hash-.5)*.05)),cg=enc(v*tv[1]),cb=enc(v*tv[2]*(1-(hash-.5)*.06));
   for(let i=0;i<n;i++){col[i*3]=cr;col[i*3+1]=cg;col[i*3+2]=cb;}
   g.setAttribute('color',new THREE.BufferAttribute(col,3,true));
   this.addGeo(g,this.groundMat(kind),x,y,z,0,ry,0,w,h,d,h>=1.6);}
 deckBox(x:number,y:number,z:number,w:number,h:number,d:number,kind='wood',rot=false,vehicle=false){
   this.surfRect('deck',x,z,w/2,d/2,y+h/2,vehicle);
   const tile=GROUND_TILE[kind]||4.8;
   const g=this.unitBox.clone();
   if(rot){const uv=g.attributes.uv as THREE.BufferAttribute;
     for(let i=0;i<uv.count;i++){const u=uv.getX(i);uv.setXY(i,uv.getY(i),u);}}
   this.uvScale(g,rot?d/tile:w/tile,rot?w/tile:d/tile);
   this.addGeo(g,this.groundMat(kind),x,y,z,0,0,0,w,h,d,false);}
 private cylCache=new Map<string,THREE.BufferGeometry>();
 private unitCyl(seg:number,ratio:number,open:boolean){
   const k=seg+'|'+ratio+'|'+(open?1:0);let g=this.cylCache.get(k);
   if(!g){g=new THREE.CylinderGeometry(ratio,1,1,seg,1,open);g.computeBoundingSphere();
     this.cylCache.set(k,g);}return g.clone();}
 cyl(x:number,y:number,z:number,r1:number,r2:number,h:number,mat:THREE.Material,seg=10,rx=0,rz=0,cast?:boolean){
   const mr=Math.max(r1,r2); // thin poles/posts do not need many sides
   if(mr<.12)seg=Math.min(seg,6);else if(mr<.3)seg=Math.min(seg,8);else if(mr<.7)seg=Math.min(seg,11);
   else if(mr<1.6)seg=Math.min(seg,14);else seg=Math.min(seg,20);
   // Poles: caps are invisible and the shadow is sub-texel at potato — open
   // geometry, no shadow cast. Chunky cylinders keep caps + cast.
   const pole=h>mr*7,ratio=Math.round(r1/r2*24)/24;
   this.addGeo(this.unitCyl(seg,ratio,pole),mat,x,y,z,rx,0,rz,r2,h,r2,cast??!pole);}
 // Deterministic radial jitter: breaks the perfect icosahedron/cone silhouette so
 // foliage and rock read as irregular masses, never as lollipop blobs. Position-hash
 // based, so duplicated vertices of non-indexed geometry move together (no cracks).
 jitter(geo:THREE.BufferGeometry,amt:number,seed:number){
   const pos=geo.attributes.position as THREE.BufferAttribute;
   for(let i=0;i<pos.count;i++){const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
     const h=Math.abs(Math.sin(x*12.9898+y*78.233+z*37.719+seed*17.13)*43758.5453)%1;
     const s=1+(h-.5)*2*amt;pos.setXYZ(i,x*s,y*s,z*s);}
   geo.computeVertexNormals();return geo;}
 private icoJitCache=new Map<string,THREE.BufferGeometry[]>();
 private icoJittered(detail:number,amt:number){
   const k=detail+'|'+amt;let arr=this.icoJitCache.get(k);
   if(!arr){arr=[];for(let i=0;i<6;i++)arr.push(this.jitter(this.ico(detail),amt,i*17.3+3));
     this.icoJitCache.set(k,arr);}
   return arr[(this.rnd()*arr.length)|0].clone();}
 sphere(x:number,y:number,z:number,r:number,mat:THREE.Material,sx=1,sy=1,sz=1,detail=0){
   if(r<.16)detail=0;
   const g=detail===0&&r>.24?this.icoJittered(0,.16):this.ico(detail);
   this.addGeo(g,mat,x,y,z,0,this.rnd()*3,0,r*sx,r*sy,r*sz,true);}
 // One irregular foliage/rock clump: 20 triangles, flat-shaded, gappy canopy unit.
 cluster(x:number,y:number,z:number,r:number,mat:THREE.Material,sx=1,sy=.72,sz=1){
   const g=r>3.4?this.icoJittered(1,.17):this.icoJittered(0,.26);
   this.addGeo(g,mat,x,y,z,(this.rnd()-.5)*.7,this.rnd()*3.14,(this.rnd()-.5)*.7,r*sx,r*sy,r*sz,true);}
 private foliageMats=new Map<string,THREE.Material>();
 depthMats=new Map<THREE.Material,THREE.Material>();
 foliageMat(kind:'leaf'|'pine'|'frond',_tint=0){
   if(!this.foliageMats.has(kind)){const tex=foliageTexture(kind);
     const m=new THREE.MeshStandardMaterial({map:tex,alphaTest:.2,
       side:THREE.DoubleSide,roughness:.95,metalness:0,color:'#dfe6d2',envMapIntensity:.5});
     this.foliageMats.set(kind,m);
     this.depthMats.set(m,new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking,
       map:tex,alphaTest:.2}));}
   return this.foliageMats.get(kind)!;}
 // ---- volumetric foliage -------------------------------------------------
 // No alpha cards: every canopy is small 3D leaf quads merged into the chunk
 // bucket, clumped around asymmetric sub-centres so the silhouette has real
 // gaps and depth. Vertex colours run dark core -> sunlit rim, dry flecks.
 stats={leafQuads:0,leafClusters:0,fronds:0};
 private leafMatCache:THREE.Material|null=null;
 leafMat(){if(!this.leafMatCache){const m=new THREE.MeshStandardMaterial({
   vertexColors:true,side:THREE.DoubleSide,roughness:.94,metalness:0,envMapIntensity:.58,
   emissive:0xffffff,emissiveIntensity:.045}); // faint translucency only: .085 + 1.3 green gain glowed candy at sunset
   m.color.setRGB(1.02,1.06,.98);this.leafMatCache=patchVcSRGB(m,true,true);}
   return this.leafMatCache;}
 private sprayMats=new Map<string,THREE.Material>(); private sprayMatSet=new Set<THREE.Material>();
 sprayMat(kind:'leaf'|'pine'){let m=this.sprayMats.get(kind);
   if(!m){const tex=sprayTexture(kind);
     m=patchVcSRGB(new THREE.MeshStandardMaterial({map:tex,alphaTest:.28, // r57b mip-diluted alpha flecked far canopy against sky
       vertexColors:true,side:THREE.DoubleSide,roughness:.94,metalness:0,
       envMapIntensity:.6,emissive:0xffffff,emissiveIntensity:.052}),true,true); // r43c translucency up: shade-side cards were black plates // r17 translucency eased: night crowns glowed pale-flat (r31 noon-silhouette fix overshot after denser texture)
     (m as THREE.MeshStandardMaterial).color.setRGB(1.02,1.06,.95); // r31 gain: spray tex x vertex colour double-darkened
     this.sprayMats.set(kind,m);this.sprayMatSet.add(m);
     this.depthMats.set(m,new THREE.MeshDepthMaterial({
       depthPacking:THREE.RGBADepthPacking,map:tex,alphaTest:.26}));}
   return m;}
 leafCluster(x:number,y:number,z:number,r:number,_mat?:THREE.Material,sx=1,sy=.72,sz=1,kind:'leaf'|'pine'='leaf',lift=0){
   this.stats.leafClusters++;
   const flat=sy<.45; // ground scrub mats: fewer, flatter quads
   let d2=1e18;for(const d of DISTRICTS){const dx=x-d.x,dz=z-d.z,dd=dx*dx+dz*dz;if(dd<d2)d2=dd;}
   // Static LOD rebalance (perf round 2): near-district canopy gets DENSER and
   // bigger quads (round-5 centre trees read thin/twiggy), far canopy pays for
   // it — outer leaf was the single biggest triangle bucket in the city.
   // Near canopy denser with SMALLER cards (centre shots read sparse/twiggy:
   // see-through crowns, bright plates); far canopy pays with fewer, bigger
   // cards. Streaming LOD then thins earlier, so Low/Medium tri still falls.
   // Wider cards + larger crown lobes carry coverage; fewer quads pay for it.
   // r8 reallocation: near crowns (the ones the player stands under) get
   // ~40% more cards; far canopy pays with a thinner lod factor. Total
   // leafQuads held at/below the r7 census — verified headless.
   const near=d2<5625, lod=near?1.16:d2<16900?.018:d2<42025?.0055:d2<108900?.0024:.0018;
   const quadScale=near?1.02: // r17 denser multi-lobe texture carries coverage; smaller cards stop reading as plates
   d2<16900?2.45:d2<42025?3.35:d2<108900?4.1:4.8; // near cards shrank: .5m solid quads read as cactus plates // far cards shrank: giant pale plates on the horizon read as white confetti
   const small=r<.78; // planter/bush/pot clusters: big cards overflowed the rim
   // Far clusters sat on the min-4 floor, so the lod factor alone paid
   // nothing: far min drops to 3 (bigger cards carry the silhouette).
   const n=Math.max(flat?(near?15:3):(near?(small?12:30):3),
     Math.min(near?90:12,Math.round(28*Math.pow(r,1.2)*(flat?.42:small?.8:near?.82:1)*(kind==='pine'?.82:1)*lod)
       +(near?(flat?5:6):0)));
   this.stats.leafQuads+=n;
   // Palette as sRGB bytes (the stored vertex-colour encoding): lerp + shade in
   // byte space, no THREE.Color churn, pushGeo takes the uint8 fast path.
   // r12b lift: small foreground shrubs (planter) sat in shade and read as
   // sparse black flecks; lift raises the palette toward lite without
   // touching quad count or the builder rnd sequence.
   const liftT=(t:number[],k:number)=>lift?t.map(c2=>Math.min(255,c2+(255-c2)*lift*k)):t;
   const dark=liftT(kind==='pine'?[46,76,58]:[52,84,58],.55), mid=liftT(kind==='pine'?[76,118,88]:[92,134,90],.8), // r43c palette lift, same quads // r14: wider dark->mid spread (lite pinned r8) so crowns model instead of one flat olive mass
     lite=liftT(kind==='pine'?[96,128,94]:[104,138,100],.45), dry=[104,96,68], warm=[116,112,80]; // r49b rim/dry flecks pulled green: sunlit crowns still read yellow-olive plates at plaza Low
   const ns=9+((this.rnd()*5)|0),centers=new Float32Array(ns*3); // fewer, wider lobes = clumpy crown with real gaps between
   for(let i=0;i<ns;i++){const a=this.rnd()*Math.PI*2,rr=(.14+this.rnd()*.66)*r;
     centers[i*3]=Math.cos(a)*rr*sx;centers[i*3+1]=(this.rnd()-.4)*r*sy*1.3;
     centers[i*3+2]=Math.sin(a)*rr*sz;}
   const pos=new Float32Array(n*12),nor=new Int8Array(n*12),
     col=new Uint8Array(n*12),idx=new Uint32Array(n*6),uv=new Float32Array(n*8);
   const spread=near?.31:.46; // tighter lobes: cards overlap into mass instead of floating apart (values pinned: changing them shifts the builder rnd sequence via the en>.15 shell draw)
   for(let i=0;i<n;i++){const ci=((this.rnd()*ns)|0)*3;
     const g3=()=>(this.rnd()+this.rnd()+this.rnd()-1.5)/1.5; // cheap gaussian
     let px=centers[ci]+g3()*r*spread*sx,py=centers[ci+1]+g3()*r*spread*sy,
       pz=centers[ci+2]+g3()*r*spread*sz;
     let en=Math.hypot(px/(r*sx),py/(r*Math.max(sy,.3)),pz/(r*sz));
     if(en>1){px/=en;py/=en;pz/=en;en=1;}
     // Three canopy layers: dark shaded core (small cards), mid mass, and a
     // sunlit ragged rim that may overshoot the ellipsoid slightly. One shell
     // read as a hollow ball of plates; layered depth reads as a real crown.
     const layerR=this.rnd();
     // Fewer hidden core cards, more mid/rim where the eye actually lands.
     const layer=flat?1:layerR<.14?0:layerR<.72?1:2; // thresholds pinned: reassigning layers shifts builder rnd (ol<.1 fallback) and shuffles every downstream tree lean; core density comes from layerCard below
     if(flat)py*=.52; // scrub mats keep vertical relief, not a flat plate
     if(!flat&&en>.15){const shell=layer===0?.3+this.rnd()*.26:layer===1?.5+this.rnd()*.24:.66+this.rnd()*.13; // rim stays attached (radii pinned: changing them shifts builder rnd via the ol<.1 fallback draw)
       const k=shell/en;px*=k;py*=k;pz*=k;en=Math.min(1,shell);}
     // r11 lobed silhouette (deterministic, no rnd draw): a pure ellipsoid
     // shell read as a mushroom/umbrella disc with a ruler-flat underside in
     // every centre shot. Rim cards now droop or lift by lobe (ci = the
     // lobe centre this card belongs to, so a lobe moves as one mass), the
     // underside centre hollows upward so branches show through, and the
     // crown domes unevenly. Same cards, same triangles.
     if(!flat&&!small&&kind==='leaf'){
       const hr=Math.hypot(px/(r*sx),pz/(r*sz));
       const lobe=Math.sin(ci*2.39)*.62+Math.sin(ci*5.17+1.3)*.38; // -1..1 per lobe
       if(hr>.45)py+=lobe*.27*r*sy*(hr-.45); // ragged rim line, no flat disc edge
       if(py<0)py*=(1-.34*Math.max(0,1-hr*1.5)); // hollow underside: fork/branches read
       else py*=1+lobe*.08*hr; // uneven crown dome
       const bulge=1+lobe*.07*hr;px*=bulge;pz*=bulge;}
     const layerCard=(layer===0?1.16:layer===2?.84:1.08)*(small?.88:flat?.72:1); // r57b planter sprigs over bare mulch (plaza foreground); same quads // r54c planter shrubs read as sparse sprigs over bare mulch (plaza foreground) // r17 small cards down: planter shrubs were individual leaf plates in the foreground // r8: core/mid cards plug the see-through heart; rim stays smaller so silhouette stays ragged; r11 small .78->.88: planter shrubs read as sparse flecks on a crate
     const layerTone=layer===0?-.3:layer===2?.16:0;
     let ox=px/(sx*sx),oy=py/Math.max(sy,.3),oz=pz/(sz*sz);
     let ol=Math.hypot(ox,oy,oz);
     if(ol<.1){ox=this.rnd()-.5;oy=1;oz=this.rnd()-.5;ol=Math.hypot(ox,oy,oz);}
     ox/=ol;oy/=ol;oz/=ol;
     let nx=ox*.95+(this.rnd()-.5)*.55,ny=oy*.88+.3+this.rnd()*.3,nz=oz*.95+(this.rnd()-.5)*.55; // r8: less up-bias, cards shaded as horizontal sky plates
     if(flat){nx*=.45;nz*=.45;ny=Math.abs(ny)+.75;} // scrub mats hug the ground
     const nl=Math.hypot(nx,ny,nz)||1;nx/=nl;ny/=nl;nz/=nl;
     // tangent = normal x ref
     const rx=Math.abs(ny)>.9?1:0,ry2=Math.abs(ny)>.9?0:1;
     let tx=ny*0-nz*ry2,ty=nz*rx-nx*0,tz=nx*ry2-ny*rx;
     const tl=Math.hypot(tx,ty,tz)||1;tx/=tl;ty/=tl;tz/=tl;
     // lenDir = (tangent x normal)*k + out*k2, droop/lift
     const k1=kind==='pine'?.35:.7,k2=kind==='pine'?.85:.45;
     let lx=(ty*nz-tz*ny)*k1+ox*k2,ly=(tz*nx-tx*nz)*k1+oy*k2+(kind==='pine'?-.38:.12),
       lz=(tx*ny-ty*nx)*k1+oz*k2;
     const ll=Math.hypot(lx,ly,lz)||1;lx/=ll;ly/=ll;lz/=ll;
     // Random roll around the twig axis: cards used to all face tangentially
     // outward, so a crown read as flat plates aimed at the camera. Rolled
     // cards intersect at varied angles = volumetric mass from every side.
     {const roll=(this.rnd()-.5)*(flat?1.05:1.32),cr2=Math.cos(roll),sr2=Math.sin(roll); // extreme roll hung cards vertical like plates
      const dot=tx*lx+ty*ly+tz*lz;
      const cxr=ly*tz-lz*ty,cyr=lz*tx-lx*tz,czr=lx*ty-ly*tx;
      tx=tx*cr2+cxr*sr2+lx*dot*(1-cr2);ty=ty*cr2+cyr*sr2+ly*dot*(1-cr2);
      tz=tz*cr2+czr*sr2+lz*dot*(1-cr2);}
     // Spray card fan of small leaves (alpha texture), trapezoid widening
     // toward the tip, tip curled out of plane, rim cards droop a little.
     const L=(kind==='pine'?.44+this.rnd()*.16:.33+Math.pow(this.rnd(),1.5)*.14)*(flat?.66:1)
       *Math.min(1.15,Math.max(.58,r*1.05))*quadScale*layerCard;
     const W=L*(kind==='pine'?.64:.82+this.rnd()*.12),cx=x+px,cy=y+py,cz=z+pz,o=i*12; // wider cards overlap: coverage per tri up
     const flip=this.rnd()>.5?1:-1,tw=(this.rnd()-.5)*W*.34;
     const bx=cx-lx*L/2,by=cy-ly*L/2,bz=cz-lz*L/2;
     const ex=cx+lx*L/2+nx*L*.22,ey=cy+ly*L/2+ny*L*.22,ez=cz+lz*L/2+nz*L*.22;
     // Twist: tip corners offset opposite along the normal so the quad is
     // non-planar and catches light in two facets — a flat quad is a plate
     // however good its texture. Zero extra triangles.
     const tw2=(this.rnd()-.5)*W*.7;
     pos[o]=bx-tx*W*.2-nx*tw2*.4;pos[o+1]=by-ty*W*.2-ny*tw2*.4;pos[o+2]=bz-tz*W*.2-nz*tw2*.4;
     pos[o+3]=bx+tx*W*.2+nx*tw2*.4;pos[o+4]=by+ty*W*.2+ny*tw2*.4;pos[o+5]=bz+tz*W*.2+nz*tw2*.4;
     pos[o+6]=ex+tx*(W*.5+tw)+nx*tw2;pos[o+7]=ey+ty*(W*.5+tw)+ny*tw2;pos[o+8]=ez+tz*(W*.5+tw)+nz*tw2;
     pos[o+9]=ex-tx*(W*.5-tw)-nx*tw2;pos[o+10]=ey-ty*(W*.5-tw)-ny*tw2;pos[o+11]=ez-tz*(W*.5-tw)-nz*tw2;
     const uo=i*8,ua=flip>0?0:1,ub=1-ua;
     uv[uo]=ua;uv[uo+1]=0;uv[uo+2]=ub;uv[uo+3]=0;
     uv[uo+4]=ub;uv[uo+5]=1;uv[uo+6]=ua;uv[uo+7]=1;
     // Per-corner normals following the twist: uniform normals made every
     // card shade as one flat plate however twisted the geometry was.
     for(let v=0;v<4;v++){const sgn=v===0||v===2?1:-1,tip=v>=2?1:-.5;
       let vx=nx+tx*sgn*.38+lx*tip*.22,vy=ny+ty*sgn*.38+ly*tip*.22,vz=nz+tz*sgn*.38+lz*tip*.22;
       const vl=Math.hypot(vx,vy,vz)||1;
       nor[o+v*3]=Math.round(vx/vl*127);nor[o+v*3+1]=Math.round(vy/vl*127);nor[o+v*3+2]=Math.round(vz/vl*127);}
     const sunT=Math.min(1,Math.max(0,.47+py/(r*Math.max(sy,.35))*.2+en*.13+layerTone+(this.rnd()-.5)*.3)); // r31: more cards in mid/lite band
     const hueJ=(this.rnd()-.5)*.14; // r17 per-card warm/cool drift, calmer (yellow/black fleck cards)
     const valJ=.92+this.rnd()*.18; // r17 floor up + spread down: value noise read as confetti at Low
     let cr:number,cg:number,cb:number;
     if(this.rnd()>.978){cr=dry[0];cg=dry[1];cb=dry[2];} // r17 dry flecks 5%->2.2%: orange dots dotted every crown
     else if(sunT<.5){const t=sunT*2;cr=dark[0]+(mid[0]-dark[0])*t;cg=dark[1]+(mid[1]-dark[1])*t;cb=dark[2]+(mid[2]-dark[2])*t;}
     else{const t=(sunT-.5)*2;cr=mid[0]+(lite[0]-mid[0])*t;cg=mid[1]+(lite[1]-mid[1])*t;cb=mid[2]+(lite[2]-mid[2])*t;
       if(en>.82&&py>0){const w2=(en-.82)*1.6;cr+=(warm[0]-cr)*w2;cg+=(warm[1]-cg)*w2;cb+=(warm[2]-cb)*w2;}}
     const flatDim=(flat?.82:1)*(near?1:.8); // r57b far crowns still black flecks over An Binh at Low // r54c .58 + quarter LOD = black flecks floating over An Binh at Low; .72 keeps far crowns green-grey
     cr=Math.min(255,cr*(1+hueJ)*valJ*flatDim);cg=Math.min(255,cg*valJ*flatDim);cb=Math.min(255,cb*(1-hueJ*.8)*valJ*flatDim);
     col[o]=cr*.8;col[o+1]=cg*.8;col[o+2]=cb*.8; // shaded twig base -> lit tip gradient
     col[o+3]=cr*.92;col[o+4]=cg*.92;col[o+5]=cb*.92;
     col[o+6]=Math.min(255,cr*1.1);col[o+7]=Math.min(255,cg*1.1);col[o+8]=Math.min(255,cb*1.1);
     col[o+9]=cr;col[o+10]=cg;col[o+11]=cb;
     const b4=i*4;idx.set([b4,b4+1,b4+2,b4,b4+2,b4+3],i*6);}
   const g=new THREE.BufferGeometry();
   g.setAttribute('position',new THREE.BufferAttribute(pos,3));
   g.setAttribute('normal',new THREE.BufferAttribute(nor,3,true));
   g.setAttribute('color',new THREE.BufferAttribute(col,3,true));
   g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
   g.setIndex(new THREE.BufferAttribute(idx,1));
   // Selective foliage shadow: only big near-district canopy clumps cast
   // (leaf shadow tris were a large slice of the shadow pass).
   this.pushGeo(g,this.sprayMat(kind),x,z,r>=1.55&&!flat&&d2<3600);}
 // Palm/banana frond as real geometry: arcing rib + paired leaflet quads in a
 // V-fold, tapering and drooping — no feather alpha card.
 frond(x:number,y:number,z:number,len:number,wid:number,a:number,droop:number,roll=0){
   this.stats.fronds++;
   let d2=1e18;for(const d of DISTRICTS){const dx=x-d.x,dz=z-d.z,dd=dx*dx+dz*dz;if(dd<d2)d2=dd;}
   const pairs=d2<25600?34:9,n=pairs*2+3; // near palms: dense feather; far: silhouette only
   this.stats.leafQuads+=n;
   const pos=new Float32Array(n*12),nor=new Int8Array(n*12),
     col=new Uint8Array(n*12),idx=new Uint32Array(n*6);
   const dark=[48,76,54],lite=[80,112,74],tipC=[98,128,84],ribC=[76,62,48]; // r31 fronds lifted with canopy
   let qi=0;
   const quad=(vx:number[],nx:number,ny:number,nz:number,cr:number,cg:number,cb:number)=>{
     const o=qi*12;
     for(let v=0;v<4;v++){pos[o+v*3]=vx[v*3];pos[o+v*3+1]=vx[v*3+1];pos[o+v*3+2]=vx[v*3+2];
       nor[o+v*3]=Math.round(nx*127);nor[o+v*3+1]=Math.round(ny*127);nor[o+v*3+2]=Math.round(nz*127);}
     col[o]=cr*.85;col[o+1]=cg*.85;col[o+2]=cb*.85;
     col[o+3]=cr;col[o+4]=cg;col[o+5]=cb;
     col[o+6]=Math.min(255,cr*1.13);col[o+7]=Math.min(255,cg*1.13);col[o+8]=Math.min(255,cb*1.13);
     col[o+9]=cr;col[o+10]=cg;col[o+11]=cb;
     const b4=qi*4;idx.set([b4,b4+1,b4+2,b4,b4+2,b4+3],qi*6);qi++;};
   const arcY=(t:number)=>-t*t*len*.24;
   for(let i=0;i<pairs;i++){const t=i/(pairs-1),px=t*len,py=arcY(t);
     const ll=wid*.66*(0.42+0.58*Math.sin(Math.PI*Math.min(1,t*1.12+.08)))*(1-t*.38)*(.9+this.rnd()*.24);
     for(const sd of[-1,1]){
       const sweep=.62-t*.18; // leaflets angle toward the tip
       let dx=Math.sin(sweep),dy=-.1-t*.42,dz=sd*Math.cos(sweep);
       const dl=Math.hypot(dx,dy,dz);dx/=dl;dy/=dl;dz/=dl;
       const wdt=.018+wid*.011,sx2=-dz*wdt,sz2=dx*wdt; // narrow leaflets: wide ones read as green paper triangles
       const mix=Math.min(1,.25+t*.55+this.rnd()*.25),tc=t>.82?tipC:lite;
       quad([px,py,0, px+sx2,py+.02,sz2, px+dx*ll,py+dy*ll,dz*ll, px-sx2,py+.02,-sz2],
         0,.88,sd*.48,
         dark[0]+(tc[0]-dark[0])*mix,dark[1]+(tc[1]-dark[1])*mix,dark[2]+(tc[2]-dark[2])*mix);}}
   for(let i=0;i<3;i++){const t0=i/3,t1=(i+1)/3; // rib segments
     const w0=.035*(1-t0*.7);
     quad([t0*len,arcY(t0),-w0, t0*len,arcY(t0)+.03,w0,
       t1*len,arcY(t1)+.03,w0*.8, t1*len,arcY(t1),-w0*.8],0,1,0,ribC[0],ribC[1],ribC[2]);}
   const g=new THREE.BufferGeometry();
   g.setAttribute('position',new THREE.BufferAttribute(pos,3));
   g.setAttribute('normal',new THREE.BufferAttribute(nor,3,true));
   g.setAttribute('color',new THREE.BufferAttribute(col,3,true));
   g.setIndex(new THREE.BufferAttribute(idx,1));
   g.rotateX(roll);g.rotateZ(-droop);g.rotateY(-a);g.translate(x,y,z);
   this.pushGeo(g,this.leafMat(),x,z,d2<44100);}
 // Smooth tapered tube along a curved spine (trunks, branches, roots): bark UVs,
 // slight radial noise, no stacked-cylinder kinks.
 private tubeTrig=new Map<number,{cos:Float32Array,sin:Float32Array,wob:Float32Array}>();
 taperedTube(pts:[number,number,number][],radii:number[],mat:THREE.Material,radial=7){
   const rings=pts.length,verts=rings*(radial+1);
   const pos=new Float32Array(verts*3),nor=new Int8Array(verts*3),uv=new Float32Array(verts*2);
   const idx=new Uint32Array((rings-1)*radial*6);
   let trig=this.tubeTrig.get(radial);
   if(!trig){const cos=new Float32Array(radial+1),sin=new Float32Array(radial+1),
       wob=new Float32Array(8*(radial+1));
     for(let j=0;j<=radial;j++){const ang=j/radial*Math.PI*2;cos[j]=Math.cos(ang);sin[j]=Math.sin(ang);
       for(let i=0;i<8;i++)wob[i*(radial+1)+j]=1+Math.sin(ang*3+i*2.7)*.05+Math.sin(ang*7-i*1.3)*.03;}
     trig={cos,sin,wob};this.tubeTrig.set(radial,trig);}
   let dist=0,vi=0;
   for(let i=0;i<rings;i++){
     const a=pts[Math.max(0,i-1)],b=pts[Math.min(rings-1,i+1)];
     let tx=b[0]-a[0],ty=b[1]-a[1],tz=b[2]-a[2];
     const tl=Math.hypot(tx,ty,tz)||1;tx/=tl;ty/=tl;tz/=tl;
     const rx=Math.abs(ty)>.92?1:0,ry2=Math.abs(ty)>.92?0:1;
     // n1 = tan x ref, n2 = tan x n1
     let n1x=ty*0-tz*ry2,n1y=tz*rx-tx*0,n1z=tx*ry2-ty*rx;
     const n1l=Math.hypot(n1x,n1y,n1z)||1;n1x/=n1l;n1y/=n1l;n1z/=n1l;
     const n2x=ty*n1z-tz*n1y,n2y=tz*n1x-tx*n1z,n2z=tx*n1y-ty*n1x;
     if(i>0)dist+=Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1],pts[i][2]-pts[i-1][2]);
     for(let j=0;j<=radial;j++){
       const dx=n1x*trig.cos[j]+n2x*trig.sin[j],dy=n1y*trig.cos[j]+n2y*trig.sin[j],
         dz=n1z*trig.cos[j]+n2z*trig.sin[j];
       const rr=radii[i]*trig.wob[Math.min(i,7)*(radial+1)+j];
       pos[vi*3]=pts[i][0]+dx*rr;pos[vi*3+1]=pts[i][1]+dy*rr;pos[vi*3+2]=pts[i][2]+dz*rr;
       nor[vi*3]=Math.round(dx*127);nor[vi*3+1]=Math.round(dy*127);nor[vi*3+2]=Math.round(dz*127);
       uv[vi*2]=j/radial;uv[vi*2+1]=dist/1.15;vi++;}}
   let ii=0;
   for(let i=0;i<rings-1;i++)for(let j=0;j<radial;j++){
     const a2=i*(radial+1)+j,b2=a2+radial+1;
     idx[ii++]=a2;idx[ii++]=b2;idx[ii++]=a2+1;idx[ii++]=b2;idx[ii++]=b2+1;idx[ii++]=a2+1;}
   const g=new THREE.BufferGeometry();
   g.setAttribute('position',new THREE.BufferAttribute(pos,3));
   g.setAttribute('normal',new THREE.BufferAttribute(nor,3,true));
   g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
   g.setIndex(new THREE.BufferAttribute(idx,1));
   // Branches/twigs/roots: shadow hides under the canopy shadow anyway and
   // is sub-texel at medium shadow resolution — only trunks cast.
   this.pushGeo(g,mat,pts[0][0],pts[0][2],Math.max(...radii)>.16);}
 cone(x:number,y:number,z:number,r:number,h:number,mat:THREE.Material,rx=0,rz=0,seg=8){
   if(r<.3)seg=Math.min(seg,6);else if(r<1.2)seg=Math.min(seg,9);else seg=Math.min(seg,14);
   this.addGeo(this.unitCyl(seg,0,false),mat,x,y,z,rx,0,rz,r,h,r,true);}
 plane(x:number,y:number,z:number,w:number,d:number,mat:THREE.Material,ry=0){
   const g=new THREE.PlaneGeometry(w,d);g.rotateX(-Math.PI/2);if(ry)g.rotateY(ry); // in-plane spin, never tilt
   // r39b hash epsilon: same-height paint planes crossing (port lane
   // grid 8x6 crossings at y=.075) z-fought; surf top below stays y.
   const eps=(Math.abs(Math.sin(x*12.9898+z*78.233)*43758.5453)%1)*.0048;
   this.addGeo(g,mat,x,y+eps,z,0,0,0,1,1,1,false);
   const h=y-groundHeight(x,z); // paint/mat/floor slab: feet belong on its top
   if(w>=.5&&d>=.5&&h>=.035&&h<=1.3)this.surfRect('slab',x,z,w/2,d/2,y,false,ry);}
 // r43c wet-sand band: one quad, vertex-colour gradient dry->wet so the
 // dry-side edge feathers into dry sand instead of a ruler-straight
 // brown stripe. t0/t1 = global wetness at the two edges (stacked
 // bands stay continuous, no sawtooth step). Same 2 tri as plane().
 wetSand(x:number,y:number,z:number,w:number,d:number,axis:'z'|'x',t0:number,t1:number,rough=.3){
   const g=new THREE.PlaneGeometry(w,d);g.rotateX(-Math.PI/2);
   const pos=g.attributes.position as THREE.BufferAttribute,col=new Float32Array(pos.count*3);
   for(let i=0;i<pos.count;i++){const lt=axis==='z'?pos.getZ(i)/d+.5:pos.getX(i)/w+.5;
     const t=t0+(t1-t0)*lt,m=1.04-.44*t*t;
     col[i*3]=m;col[i*3+1]=m*.99;col[i*3+2]=m*.965;}
   g.setAttribute('color',new THREE.BufferAttribute(col,3));
   this.addGeo(g,this.mat('#b09668',rough,.04),x,y,z,0,0,0,1,1,1,false);
   this.surfRect('slab',x,z,w/2,d/2,y,false,0);}
 private contactMat:THREE.Material|null=null; private poolMatCache:THREE.Material|null=null;
 private lampGlowApplied=-1;
 // r12b AFTERLIGHT windows: lit-pane shared materials whose emissive
 // intensity rides the same lamp-glow factor Game already pushes every
 // frame (lampGlowFactor(time,weather) -> setLampGlow). No new wiring,
 // no new geometry: pane hue/brightness variety lives in vertex colour
 // (patchVcSRGB tints emissive by vColor^2.2), so warm/cool/dim panes
 // share ONE bucket and draw/tri/program counts are unchanged.
 private nightPanes:{mat:THREE.MeshStandardMaterial,day:number,night:number}[]=[];
 registerNightPane(proxy:THREE.Material,day:number,night:number){
  const shared=(proxy as any).userData?.vc?.shared as THREE.MeshStandardMaterial|undefined;
  if(!shared||this.nightPanes.some(p=>p.mat===shared))return;
  this.nightPanes.push({mat:shared,day,night});
  const v=Math.max(0,this.lampGlowApplied);
  shared.emissiveIntensity=day+(night-day)*v;}
 /** Test/QA readback: registered night-pane materials + live intensity. */
 nightPaneStats(){return this.nightPanes.map(p=>({day:p.day,night:p.night,
   current:p.mat.emissiveIntensity}));}
 /** Street-lamp light pools follow time/weather (r12): full-strength
  *  additive pools at noon read as orange stains; at night/storm they
  *  carry the street. One shared material, so this is a single write.
  *  r12b: lit windows/curtains/shop glass ride the same factor. */
 setLampGlow(f:number){
  if(!Number.isFinite(f))return; // r22: NaN poisoned applied state + every emissive uniform
  const v=Math.min(1,Math.max(0,f));
  if(Math.abs(v-this.lampGlowApplied)<.02)return;
  this.lampGlowApplied=v;
  for(const p of this.nightPanes)p.mat.emissiveIntensity=p.day+(p.night-p.day)*v;
  for(const g of this.glowBuckets)g.mat.emissiveIntensity=g.base*(.32+1.55*v);
  // r4: shop signs are lightboxes (hộp đèn) after dark, plain boards by
  // day. Ground-paint pages are segregated in signCell and never glow.
  for(const m of this.signGlowMats)(m as THREE.MeshStandardMaterial).emissiveIntensity=.1+.5*v;
  if(this.poolMatCache){const m=this.poolMatCache as THREE.MeshBasicMaterial;
   m.opacity=v;
   // qa8h-r4 overdraw: at noon opacity~0 but every merged 8.6m pool
   // plane still rasterized in the transparent pass (centre day
   // A/B: hiding transparent = -38 draw, ~-37% render ms). Material
   // visible=false skips the draw entirely, no program change;
   // pools return the moment dusk/rain glow crosses .02.
   m.visible=v>.02;}
 }
 // Baked soft contact shadow: grounds props/trees when potato shadows are 512px mush.
 contact(x:number,z:number,r:number,elong=1,ry=0,yOff=.058,absY?:number){
   if(!this.contactMat){const cv=document.createElement('canvas');cv.width=cv.height=128;
     const c=cv.getContext('2d')!;const g=c.createRadialGradient(64,64,6,64,64,64);
     g.addColorStop(0,'rgba(14,16,12,.44)');g.addColorStop(.62,'rgba(14,16,12,.26)');g.addColorStop(1,'rgba(16,18,14,0)');
     c.fillStyle=g;c.fillRect(0,0,128,128);const tex=new THREE.CanvasTexture(cv);
     this.contactMat=new THREE.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});}
   const geo=this.unitPlane.clone();geo.scale(r*2,r*2*elong,1);geo.rotateX(-Math.PI/2);if(ry)geo.rotateY(ry);
   this.addGeo(geo,this.contactMat,x,(absY??groundHeight(x,z))+yOff,z,0,0,0,1,1,1,false);}
 private dsMats=new Map<string,THREE.Material>();
 matDS(color:string,rough=.9){const k=color+'|'+rough;
   if(!this.dsMats.has(k))this.dsMats.set(k,this.vcProxy(new THREE.Color(color),
     this.sharedMat({rough,metal:0,side:THREE.DoubleSide})));
   return this.dsMats.get(k)!;}
 private netTex:THREE.Texture|null=null; private netMats=new Map<string,THREE.Material>();
 netMat(color:string){if(!this.netMats.has(color)){
   if(!this.netTex)this.netTex=netTexture();
   this.netMats.set(color,this.vcProxy(new THREE.Color(color),
     this.sharedMat({rough:.88,metal:0,side:THREE.DoubleSide,transparent:true,opacity:.9,
       map:this.netTex,depthWrite:false})));}
   return this.netMats.get(color)!;}
 private barkMats=new Map<string,THREE.Material>(); private barkMatSet=new Set<THREE.Material>();
 barkMat(palm=false){const k=palm?'palm':'bark';
   if(!this.barkMats.has(k)){const tex=barkTexture(palm);tex.repeat.set(2,palm?3:1);
     const m=new THREE.MeshStandardMaterial({map:tex,bumpMap:tex,bumpScale:.16,roughness:.98,color:palm?'#5d4f3e':'#cbbca4'});
     this.barkMats.set(k,m);this.barkMatSet.add(m);}
   return this.barkMats.get(k)!;}
 private fabricTex:THREE.Texture|null=null; private umbrellaMats=new Map<string,THREE.Material>();
 umbrellaMat(color:string){if(!this.umbrellaMats.has(color)){
   if(!this.fabricTex){this.fabricTex=fabricTexture();this.fabricTex.repeat.set(2,1);}
   this.umbrellaMats.set(color,this.vcProxy(new THREE.Color(color),
     this.sharedMat({rough:.94,metal:0,side:THREE.DoubleSide,map:this.fabricTex,envI:.8})));} // r12b envI up: canopy underside was a flat black disc
   return this.umbrellaMats.get(color)!;}
 private aoMatCache:THREE.Material|null=null;
 // Vertical baked AO / grime gradient for wall feet, under AC units, dock bases.
 aoPlane(x:number,y:number,z:number,w:number,h:number,ry=0){
   if(!this.aoMatCache){const cv=document.createElement('canvas');cv.width=64;cv.height=128;
     const c=cv.getContext('2d')!;const g=c.createLinearGradient(0,0,0,128);
     g.addColorStop(0,'rgba(16,17,14,0)');g.addColorStop(.52,'rgba(16,17,14,.3)');
     g.addColorStop(1,'rgba(13,14,11,.64)');c.fillStyle=g;c.fillRect(0,0,64,128);
     const rnd=seededRandom(4242); // streaky, not a clean gradient
     for(let i=0;i<56;i++){c.fillStyle=`rgba(14,15,12,${.06+rnd()*.14})`;
       c.fillRect(rnd()*64,40+rnd()*60,1.5+rnd()*3,30+rnd()*58);}
     this.aoMatCache=new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(cv),
       transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});}
   this.addGeo(this.unitPlane.clone(),this.aoMatCache,x,y,z,0,ry,0,w,h,1,false);}
 // Canvas parasol: 12 fabric panels with seams/fade (fabricTexture), scalloped
 // valance, curved ribs, crank and a heavy stone base — not a toy cone.
 umbrella(x:number,z:number,baseY:number,r:number,color:string,tilt=0){
   const gy=baseY,topY=gy+r*1.48,leanX=tilt*r,mat=this.umbrellaMat(color);
   this.cyl(x,gy+.09,z,r*.24,r*.29,.18,this.mat('#6d6a62',.9),10);
   this.cyl(x+leanX*.35,gy+r*.74,z,.032,.042,r*1.5,this.mat('#5d4630',.8),7,0,-tilt);
   this.box(x+leanX*.18,gy+r*.52,z+.09,.07,.16,.07,this.mat('#3e4548',.5,.55)); // crank
   // r12b: shallow straight cone read as a flat disc. Deeper convex
   // profile (2 height rows, mid row pushed out), scalloped rim, shorter
   // valance; 6 ribs pay for the extra canopy row (net tri down).
   const canopy=new THREE.CylinderGeometry(r*.07,r,r*.44,12,2,true);
   {const pos=canopy.attributes.position as THREE.BufferAttribute;
    for(let i=0;i<pos.count;i++){const y=pos.getY(i),a=Math.atan2(pos.getZ(i),pos.getX(i));
      if(Math.abs(y)<r*.01){pos.setX(i,pos.getX(i)*1.27);pos.setZ(i,pos.getZ(i)*1.27);} // convex belly
      else if(y<0)pos.setY(i,y+Math.abs(Math.sin(a*6))*r*.035);} // scalloped rim between ribs
    canopy.computeVertexNormals();}
   this.addGeo(canopy,mat,x+leanX,topY,z,0,this.rnd()*.5,tilt);
   const valance=new THREE.CylinderGeometry(r*.995,r*.995,r*.11,16,1,true);
   {const pos=valance.attributes.position as THREE.BufferAttribute; // scalloped hem
    for(let i=0;i<pos.count;i++)if(pos.getY(i)<0){
      const a=Math.atan2(pos.getZ(i),pos.getX(i));
      pos.setY(i,pos.getY(i)+Math.abs(Math.sin(a*6))*r*.06);}
    valance.computeVertexNormals();}
   this.addGeo(valance,mat,x+leanX,topY-r*.26,z,0,0,tilt);
   for(let i=0;i<6;i++){const a=i/6*Math.PI*2; // ribs on every other panel seam
     const ex=x+leanX+Math.cos(a)*r*.98,ez=z+Math.sin(a)*r*.98;
     this.tube(x+leanX,topY+r*.1,z,ex,topY-r*.2,ez,.014,this.mat('#4c4238',.7,.3),3);}
   this.cyl(x+leanX,topY+r*.17,z,.028,.04,r*.16,this.mat('#5d4630',.8),6,0,tilt);
   this.sphere(x+leanX,topY+r*.28,z,.055,this.mat('#6b543e',.8),1,1.35,1);
   this.contact(x,z,r*.95);this.colliderCircle(x,z,Math.max(.3,r*.3),gy+r*1.1);}
 // Granite bollard: tapered, bevelled cap, recessed reflective band, base plate.
 bollard(x:number,z:number){
   const gy=propBaseY(x,z);
   this.box(x,gy+.035,z,.34,.07,.34,this.mat('#34393e',.55,.5),this.rnd()*.6); // square base plate
   const body=new THREE.CylinderGeometry(.092,.114,.66,11);
   this.addGeo(body,this.mat('#35322c',.92),x,gy+.4,z,0,this.rnd()*3,0); // dark granite; pale body read as a toy pawn
   this.cyl(x,gy+.24,z,.126,.13,.035,this.mat('#26241f',.92),11); // recessed groove rings
   this.cyl(x,gy+.62,z,.104,.106,.03,this.mat('#26241f',.92),11);
   this.cyl(x,gy+.7,z,.1,.1,.035,this.mat('#9a927c',.42,.3,.06),11); // reflective band
   this.cyl(x,gy+.82,z,.055,.1,.09,this.mat('#3c3831',.88),11); // bevelled cap
   this.contact(x,z,.42,1,0,.058,gy);this.colliderCircle(x,z,.17,gy+.88);}
 // Café set: stone-top table with metal rim, slatted chairs, cups left behind.
 cafeSet(x:number,z:number,i:number){
   const gy=propBaseY(x,z);
   this.cyl(x,gy+.04,z,.34,.38,.08,this.mat('#333a3f',.5,.55),10);
   this.cyl(x,gy+.38,z,.05,.07,.68,this.mat('#333a3f',.45,.6),8);
   const top=this.uvScale(new THREE.CylinderGeometry(.64,.64,.055,12),1.4,.2);
   this.addGeo(top,this.groundMat('stone'),x,gy+.75,z,0,i*.7,0);
   this.addGeo(new THREE.CylinderGeometry(.655,.655,.05,12,1,true),this.mat('#4a5157',.42,.6),x,gy+.75,z,0,0,0); // rim band
   for(const dx of[-.3,.26]){this.cyl(x+dx,gy+.8,z+(dx>0?.18:-.14),.09,.09,.018,this.mat('#d8d2c0',.6),7);
     this.cyl(x+dx,gy+.85,z+(dx>0?.18:-.14),.052,.04,.085,this.mat('#e6e0d0',.55),7);}
   for(const dx of[-1.12,1.12]){const cx2=x+dx,face=dx<0?1:-1;
     for(let k=0;k<2;k++)this.texBox(cx2,gy+.46,z-.14+k*.28,.5,.05,.24,'wood',0,.7);
     for(let k=0;k<2;k++)this.box(cx2-face*.26,gy+.72+k*.26,z,.05,.17,.52,this.mat(k?'#65503a':'#6e5138',.86));
     for(const dz of[-.21,.21]){this.tube(cx2-face*.24,gy+.02,z+dz,cx2-face*.26,gy+.98,z+dz,.026,this.mat('#3a4046',.45,.6),4);
       this.tube(cx2+face*.22,gy+.02,z+dz,cx2+face*.2,gy+.46,z+dz,.026,this.mat('#3a4046',.45,.6),4);
       this.tube(cx2-face*.26,gy+.66,z+dz,cx2+face*.22,gy+.66,z+dz,.022,this.mat('#3a4046',.45,.6),4);}}
   this.contact(x,z,1.55,.8,0,.058,gy);this.colliderCircle(x,z,.66,gy+1.05);for(const dx of[-1.12,1.12])this.collider(x+dx,z,.29,.27,gy+1.05);}
 // Concrete planter: plinth feet, drainage slots, rim lip, recessed soil and
 // a two-layer shrub (dark base mass + lighter top sprays) rooted below the
 // rim. Centres stay inside the rim footprint; only alpha-card spill crosses
 // the lip, so canopies never flood benches/cafe tables (clipping audit).
 planter(x:number,z:number,ry=0,s=1){[x,z]=this.clearBuildingSpot(x,z);const gy=propBaseY(x,z);
   const c=Math.cos(ry),sn=Math.sin(ry);
   const L=(lx:number,lz:number)=>[x+lx*c+lz*sn,z-lx*sn+lz*c] as const;
   for(const fx of[-.68,.68]){const [px2,pz2]=L(fx*s,0); // foot rails: grounded, shadow gap under body
     this.box(px2,gy+.045*s,pz2,.3*s,.09*s,.8*s,this.mat('#3a362e',.95),ry);}
   // r12b: pale concrete body read as a light wooden crate in the plaza
   // foreground. Dark granite body + darker rim + dark mulch, same boxes.
   this.texBox(x,gy+.32*s,z,1.7*s,.44*s,.78*s,'pavement',ry,[.6,.7,.86]); // r43c concrete tint x sunset = brown wooden crate; cool dark granite RGB tint
   this.box(x,gy+.17*s,z,1.74*s,.03*s,.82*s,this.mat('#4c4a44',.94),ry); // r43c groove thinned/lightened: thick dark line read as crate slat gap
   for(const i of[-1,1]){const [px2,pz2]=L(i*.5*s,.4*s); // drainage slots (r12b: centre slot dropped, pays cooler tri)
     this.box(px2,gy+.24*s,pz2,.13*s,.03*s,.03*s,this.mat('#33312c',.96),ry,false);
     const [qx,qz]=L(i*.5*s,-.4*s);
     this.box(qx,gy+.24*s,qz,.13*s,.03*s,.03*s,this.mat('#33312c',.96),ry,false);}
   this.texBox(x,gy+.57*s,z,1.86*s,.1*s,.94*s,'pavement',ry,[.68,.78,.94]); // r43c rim matches granite body
   // r33b: the flat pale rim top framed the soil as a wide empty slab
   // in the foreground. Stepped dark-granite inset + wider soil raised
   // flush with it: visible frame shrinks .15m -> .06m and breaks into
   // two shadowed steps instead of one flat tabletop.
   this.box(x,gy+.632*s,z,1.76*s,.035*s,.84*s,this.mat('#45413a',.92),ry);
   this.texBox(x,gy+.615*s,z,1.64*s,.08*s,.72*s,'dirt',ry,[.21,.23,.26]); // r57b soil tabletop lighter than shrub shade // r49b mulch still read as a flat orange-brown tabletop at sunset: cooler+darker so soil sits in shade under the shrub // mulch mounded flush with the inset step
   // r12b shrub: same cluster count/radii (quad + rnd budget unchanged),
   // wider/taller spread + palette lift so it reads as a foliage mound,
   // not sparse black flecks on a crate.
   // r36b: centres spanned only lx ±.36 / lz ±.11 of the 1.64x.72 soil
   // = bare mulch at both ends and both sides, one thin centre row.
   // Same 6+3 clusters/rnd, spread to lx ±.55 in two staggered rows
   // (lz ±.16) so cards spill over every rim edge; centres stay
   // inside the rim footprint (clipping audit rule above).
   for(let i=0;i<6;i++){const lx=(-.55+i*.22+(this.rnd()-.5)*.05)*s,lz=((i%2?.16:-.16)+(this.rnd()-.5)*.08)*s;
     const [px2,pz2]=L(lx,lz); // r33b base mass lower+wider so foliage spills over the rim step, not perched above bare soil
     // r41b: clusters perched above bare mulch as sparse sprigs in every
     // plaza foreground. Dropped .03 into the rim + denser spray-card
     // alpha (sprayTexture side leaves) so the same quads read as a
     // continuous mound covering the soil, not separate sprigs.
     this.leafCluster(px2,gy+(.6+this.rnd()*.1)*s,pz2,(.4+this.rnd()*.06)*s,
       this.mat(LEAF[i%LEAF.length],.97),1.26,.95,1.05,'leaf',.3);} // r49b base mass dropped .03 into the rim (sx/sz widening shifted builder rnd and cost +944 tri, reverted)
   for(let i=0;i<3;i++){const lx=(-.44+i*.44+(this.rnd()-.5)*.06)*s,lz=((i%2?.14:-.1)+(this.rnd()-.5)*.1)*s;
     const [px2,pz2]=L(lx,lz); // lighter top sprays break the single-row ball read
     this.leafCluster(px2,gy+(.82+this.rnd()*.14)*s,pz2,(.3+this.rnd()*.07)*s,
       undefined,1.24,.88,1.02,'leaf',.34);} // r49b top sprays lowered .04 so the mound closes over the mulch
   for(let i=0;i<5;i++){const lx=(this.rnd()-.5)*1.35*s,lz=(this.rnd()-.5)*.44*s;
     const [px2,pz2]=L(lx,lz);
     this.sphere(px2,gy+(.94+this.rnd()*.14)*s,pz2,.036*s,this.mat(['#b98a92','#c9b18a','#a8b09a'][i%3],.85));}
   this.contact(x,z,1.08*s,.62,ry,.058,gy);this.colliderSegs(x,z,c,-sn,.93*s,.49*s,gy+.85*s);}
 // Haystack body: convex thatch profile (bulged belly, blunt apex, flared
 // foot) with per-vertex straw streaks + course banding. The old jittered
 // cone on a disc skirt read as a smooth toy party hat at reading distance.
 hayGeo(r:number,h:number,seed:number){
   // 24 radial segs: vertex-colour straw streaks need the resolution
   // (11 segs aliased them into a smooth brown teardrop, r33b shot).
   const g=new THREE.CylinderGeometry(1,1,1,24,5,true);
   const pos=g.attributes.position as THREE.BufferAttribute;
   const col=new Float32Array(pos.count*3);
   for(let i=0;i<pos.count;i++){const px=pos.getX(i),py=pos.getY(i),pz=pos.getZ(i);
     const t=py+.5,a=Math.atan2(pz,px);
     const hash=Math.abs(Math.sin(a*12.9898+t*78.233+seed*17.13)*43758.5453)%1;
     const prof=Math.max(.1,Math.pow(1-t,.8)*(1+.1*Math.sin(t*2.7)))*(1+(hash-.5)*.1);
     pos.setXYZ(i,px*r*prof,(t-.5)*h,pz*r*prof);
     // vertical straw streaks + horizontal thatch courses, dark foot
     const v=(.72+.38*Math.min(1,t*3.2))*(.82+.3*Math.sin(a*9+seed*7)+.16*Math.sin(a*17-seed*3))
       *(.9+.1*Math.sin(t*24+seed));
     col[i*3]=v;col[i*3+1]=v*.93;col[i*3+2]=v*.78;}
   g.setAttribute('color',new THREE.BufferAttribute(col,3));
   g.computeVertexNormals();return g;}
 haySpill(x:number,z:number,r:number){ // loose straw shed around the foot
   for(let i=0;i<5;i++){const a=i/5*Math.PI*2+((x*7+i*13)%10)*.06;
     this.box(x+Math.cos(a)*r*.98,.045,z+Math.sin(a)*r*.98,.72,.05,.17,
       this.mat(i%2?'#7d6540':'#8a7148',.97),-a+.3,false);}}
 // Cylinder stretched between two world points: wires, rails, bike frames, crane cables.
 private tubeA=new THREE.Vector3(); private tubeB=new THREE.Vector3();
 private tubeQ=new THREE.Quaternion(); private static UP=new THREE.Vector3(0,1,0);
 tube(x1:number,y1:number,z1:number,x2:number,y2:number,z2:number,r:number,mat:THREE.Material,seg=5){
   const a=this.tubeA.set(x1,y1,z1),b=this.tubeB.set(x2,y2,z2);
   const dx=x2-x1,dy=y2-y1,dz=z2-z1,len=Math.hypot(dx,dy,dz);if(len<.01)return;
   if(r<.05)seg=Math.min(seg,4);else if(r<.12)seg=Math.min(seg,5);
   const geo=this.unitCyl(Math.min(seg,7),1,true); // open: ends sit in joints
   const mx=(x1+x2)/2,my=(y1+y2)/2,mz=(z1+z2)/2;
   geo.applyMatrix4(this.tmpM.compose(this.tmpV.set(mx,my,mz),
     this.tubeQ.setFromUnitVectors(CityBuilder.UP,b.sub(a).divideScalar(len)),
     this.tmpS.set(r,len,r)));
   this.pushGeo(geo,mat,mx,mz,r>.07); } // wires/rails: shadow is sub-texel
 // Sagging cable; lanterns/flags can be hung by the caller at matching t values via wirePoint().
 wirePoint(x1:number,y1:number,z1:number,x2:number,y2:number,z2:number,sag:number,t:number){
   return [x1+(x2-x1)*t, y1+(y2-y1)*t-Math.sin(t*Math.PI)*sag, z1+(z2-z1)*t] as const; }
 wire(x1:number,y1:number,z1:number,x2:number,y2:number,z2:number,sag=.6,r=.014,mat?:THREE.Material){
   const m=mat||this.mat('#26292c',.7,.3);let prev=this.wirePoint(x1,y1,z1,x2,y2,z2,sag,0);
   for(let i=1;i<=4;i++){const p=this.wirePoint(x1,y1,z1,x2,y2,z2,sag,i/4);this.tube(prev[0],prev[1],prev[2],p[0],p[1],p[2],r,m,3);prev=p;} }
 lantern(x:number,y:number,z:number,color:string,s=1){this.cyl(x,y+.34*s,z,.05*s,.07*s,.12*s,this.mat('#3a2e26',.8),6);
   this.sphere(x,y,z,.3*s,this.mat(color,.65,0,.5),1,.82,1,0);this.cyl(x,y-.3*s,z,.02,.02,.22*s,this.mat('#9a5a48',.8),5);}
 rock(x:number,z:number,r:number,yBase?:number){const gy=yBase??groundHeight(x,z);
   this.cluster(x,gy+r*.3,z,r,this.groundMat('rock'),1.18,.66,.94);
   if(r>.8)this.cluster(x+r*.75,gy+r*.16,z+r*.3,r*.42,this.groundMat('stone'),1.1,.6,.9);
   if(r>.55)this.colliderCircle(x,z,r*.78,gy+r*1.05);}
 bush(x:number,z:number,s=1,flower=false,baseY?:number){const gy=baseY??groundHeight(x,z);
   this.taperedTube([[x,gy-.05,z],[x+.08*s,gy+.36*s,z+.05*s]],[.05*s,.022*s],this.barkMat(),3);
   this.leafCluster(x,gy+.48*s,z,.62*s,this.mat(LEAF[1],.97),1.18,.72,1.02);
   for(let i=0;i<2;i++){const a=i*2.6+this.rnd()*.8,rr=(.36+this.rnd()*.2)*s;
     this.leafCluster(x+Math.cos(a)*rr,gy+(.4+this.rnd()*.28)*s,z+Math.sin(a)*rr,(.32+this.rnd()*.13)*s,
       this.mat(LEAF[(i+2)%LEAF.length],.97),1.1,.72,.95);}
   if(flower)for(let i=0;i<4;i++){const a=this.rnd()*6.28;this.sphere(x+Math.cos(a)*.5*s,gy+(.62+this.rnd()*.22)*s,z+Math.sin(a)*.5*s,.05*s,
     this.mat(['#b98a92','#c9b18a','#d8d2c0'][i%3],.85));}
   this.contact(x,z,.85*s,1,0,.058,gy);if(s>=.7)this.colliderCircle(x,z,.52*s,(baseY??gy)+.95*s);}
 grassTuft(x:number,z:number,s=1,dry=false,baseY?:number){const gy=baseY??groundHeight(x,z);
   // 9 thin bent blades (9 tri): the old 8 wide radial triangles read as a
   // cartoon crown at reading distance. Blades cluster tight, lean with a
   // per-tuft wind direction, heights/tones vary, a few dry blades mixed in.
   const blades=8,pos=new Float32Array(blades*9),nor=new Int8Array(blades*9),
     col=new Uint8Array(blades*9),idx=new Uint32Array(blades*3);
   const tones=dry?[[118,106,72],[130,116,80],[104,94,62]]:[[56,86,52],[66,98,58],[78,110,66]];
   const dryTone=[136,122,84],windA=this.rnd()*6.28,wind=.1+this.rnd()*.16;
   for(let i=0;i<blades;i++){const a=this.rnd()*6.28,rr=this.rnd()*.09*s,
       bx=x+Math.cos(a)*rr,bz=z+Math.sin(a)*rr,
       leanA=windA+(this.rnd()-.5)*1.5,lean=(wind+this.rnd()*.2)*s,
       h=(.2+Math.pow(this.rnd(),1.4)*.23)*s,w=(.03+this.rnd()*.02)*s,o=i*9; // r46c wider/shorter blades: tufts read as black/yellow spikes on sand+asphalt
     const tx=-Math.sin(leanA)*w,tz=Math.cos(leanA)*w;
     pos[o]=bx-tx;pos[o+1]=gy-.01;pos[o+2]=bz-tz;
     pos[o+3]=bx+tx;pos[o+4]=gy-.01;pos[o+5]=bz+tz;
     pos[o+6]=bx+Math.cos(leanA)*lean;pos[o+7]=gy+h;pos[o+8]=bz+Math.sin(leanA)*lean;
     for(let v=0;v<3;v++){nor[o+v*3]=Math.round(Math.cos(leanA)*62);nor[o+v*3+1]=112;
       nor[o+v*3+2]=Math.round(Math.sin(leanA)*62);}
     const t=!dry&&this.rnd()>.86?dryTone:tones[i%3];
     col[o]=t[0]*.8;col[o+1]=t[1]*.8;col[o+2]=t[2]*.8; // r46c base lift, less spike contrast
     col[o+3]=t[0]*.8;col[o+4]=t[1]*.8;col[o+5]=t[2]*.8;
     col[o+6]=Math.min(255,t[0]*1.08);col[o+7]=Math.min(255,t[1]*1.08);col[o+8]=Math.min(255,t[2]*1.08);
     idx.set([i*3,i*3+1,i*3+2],i*3);}
   const g=new THREE.BufferGeometry();
   g.setAttribute('position',new THREE.BufferAttribute(pos,3));
   g.setAttribute('normal',new THREE.BufferAttribute(nor,3,true));
   g.setAttribute('color',new THREE.BufferAttribute(col,3,true));
   g.setIndex(new THREE.BufferAttribute(idx,1));
   this.pushGeo(g,this.leafMat(),x,z,false);}
 // Pine: tapered trunk, drooping branch tiers of needle clumps — never a smooth cone.
 pine(x:number,z:number,scale=1,baseY?:number){
   for(let guard=0;guard<4;guard++){ // same sign-sightline guard as tree(): pass pines ate the tunnel sign
     const hit=this.signSpots.find(sp=>Math.abs(x-sp.x)<sp.w/2+3.4&&Math.abs(z-sp.z)<7);
     if(!hit)break;
     x=hit.x+(x>=hit.x?1:-1)*(hit.w/2+5.0);} // +5.0: canopy reach ~4.8m still ate the TTTM sign end at +4.4
   const gy=baseY??groundHeight(x,z),lean=(this.rnd()-.5)*.22;
   const dirA=this.rnd()*Math.PI*2,bx=Math.cos(dirA),bz=Math.sin(dirA);
   const topX=x+bx*lean*2.6*scale,topZ=z+bz*lean*2.6*scale;
   this.taperedTube([[x,gy-.25*scale,z],[x+bx*lean*.7*scale,gy+2.6*scale,z+bz*lean*.7*scale],
     [x+bx*lean*1.7*scale,gy+5.4*scale,z+bz*lean*1.7*scale],[topX,gy+8.1*scale,topZ]],
     [.24*scale,.16*scale,.1*scale,.045*scale],this.barkMat(),6);
   for(let tier=0;tier<8;tier++){const t=tier/7,ty=gy+(2.35+tier*.74)*scale,ring=(1.9-t*1.18)*scale;
     const cx2=x+bx*lean*(.9+t*1.6)*scale,cz2=z+bz*lean*(.9+t*1.6)*scale;
     const n=tier<4?5:4;
     for(let i=0;i<n;i++){const a=i/n*Math.PI*2+tier*.75+this.rnd()*.45;
       const ex=cx2+Math.cos(a)*ring,ez=cz2+Math.sin(a)*ring;
       this.taperedTube([[cx2,ty+.3*scale,cz2],
         [cx2+Math.cos(a)*ring*.55,ty+.02*scale,cz2+Math.sin(a)*ring*.55],
         [ex,ty-.3*scale,ez]],[.05*scale,.032*scale,.014*scale],this.barkMat(),3);
       this.leafCluster(ex,ty-.14*scale,ez,(1.18-t*.34)*scale,undefined,1.42,.6,1.12,'pine');
       if(tier<5)this.leafCluster(cx2+Math.cos(a)*ring*.58,ty+.18*scale,cz2+Math.sin(a)*ring*.58,
         (.78-t*.2)*scale,undefined,1.3,.56,1.02,'pine');}}
   this.leafCluster(topX,gy+8.35*scale,topZ,.4*scale,undefined,.85,1.1,.85,'pine');
   this.contact(x,z,1.5*scale,1,0,.058,gy);
   this.collider(x,z,.4,.4,gy+6*scale);}
 collider(x:number,z:number,hw:number,hd:number,y1=30,y0=0){this.colliders.push({x,z,hw,hd,y0,y1,id:'c'+(++this.id)});}
 // Raised-surface registration (see surfaceHeight): call beside the
 // geometry whose top it describes. vehicle=false keeps cars off stairs
 // and pedestrian decks even when the step height alone would allow it.
 surfRect(name:string,x:number,z:number,hw:number,hd:number,top:number,vehicle=false,ry=0){
  this.surfaces.push({name,kind:'rect',x,z,hw,hd,top,ry,x2:x,z2:z,off:0,amp:0,vehicle});}
 surfDisc(name:string,x:number,z:number,r:number,top:number,vehicle=false){
  this.surfaces.push({name,kind:'disc',x,z,hw:r,hd:r,top,ry:0,x2:x,z2:z,off:0,amp:0,vehicle});}
 surfDome(name:string,x:number,z:number,r:number,top:number){
  this.surfaces.push({name,kind:'dome',x,z,hw:r,hd:r,top,ry:0,x2:x,z2:z,off:0,amp:0,vehicle:true});}
 surfSeg(name:string,x1:number,z1:number,x2:number,z2:number,halfW:number,off:number,vehicle=true){
  this.surfaces.push({name,kind:'seg',x:x1,z:z1,hw:halfW,hd:halfW,top:0,ry:0,x2,z2,off,amp:0,vehicle});}
 surfArch(name:string,x:number,z:number,hw:number,hd:number,base:number,amp:number,zStart:number,span:number,vehicle=true){
  this.surfaces.push({name,kind:'arch',x,z,hw,hd,top:base,ry:0,x2:zStart,z2:span,off:0,amp,vehicle});}
 // Entry steps: solid treads from `from` height up to `to`, centred on
 // (x,z) facing dir (unit, pointing from the low side toward the deck).
 // Each tread registers its top and gets a body collider just below it,
 // so the flight is climbable step-by-step but never walk-through.
 surfSteps(name:string,x:number,z:number,dirX:number,dirZ:number,width:number,from:number,to:number,treads:number,depth=.8,vehicle=false){
  for(let i=0;i<treads;i++){const top=from+(to-from)*(i+1)/(treads+1);
   const cx=x+dirX*depth*(i+.5),cz=z+dirZ*depth*(i+.5);
   const alongX=Math.abs(dirX)>.5;
   this.texBox(cx,top/2,cz,alongX?depth:width,top,alongX?width:depth,'stone');
   this.surfRect(name,cx,cz,alongX?depth/2:width/2,alongX?width/2:depth/2,top,vehicle);
   this.collider(cx,cz,alongX?depth/2:width/2,alongX?width/2:depth/2,top-.02);}}
 colliderCircle(x:number,z:number,r:number,y1=30){this.colliders.push({x,z,hw:r,hd:r,y0:0,y1,id:'c'+(++this.id),r});}
 // Rotated long prop (bench/planter/bike/boat/fence...): one exact OBB
 // (life.ts circle-vs-OBB). The old chain of square AABB segments
 // inflated ends/corners by up to ~0.2m and sealed bench-planter gaps
 // that look passable. hw/hd stay the OBB's axis-aligned bounds for
 // spatial hash / camera / LOS consumers.
 colliderSegs(x:number,z:number,dirX:number,dirZ:number,halfLen:number,halfWid:number,y1=30){
   const len=Math.hypot(dirX,dirZ)||1,ux=dirX/len,uz=dirZ/len;
   this.colliders.push({x,z,hw:Math.abs(ux)*halfLen+Math.abs(uz)*halfWid,
     hd:Math.abs(uz)*halfLen+Math.abs(ux)*halfWid,y0:0,y1,id:'c'+(++this.id),
     obb:{ux,uz,hl:halfLen,hw:halfWid}});}
 interact(id:string,label:string,x:number,z:number,kind:string,data?:any,y=1){this.interactables.push({id,label,x,y,z,kind,data});}
 // Sign atlas: every unique sign used to be its own texture+material+bucket
 // (31 draws in the centre chunks). Signs now paint into 2048px atlas pages
 // (64 cells of 448x112 on 1792px pages); UVs point at the cell, one material/page.
 // Two back-to-back faces on a real backing board: text reads correctly from
 // both sides (never mirrored), merged into chunk buckets (no per-sign draw).
 private signPages:{ctx:CanvasRenderingContext2D,tex:THREE.CanvasTexture,mat:THREE.Material,count:number,ground:boolean}[]=[];
 private signMatSet=new Set<THREE.Material>();
 private signGlowMats=new Set<THREE.Material>(); // board pages only (r4)
 private signCells=new Map<string,{mat:THREE.Material,u0:number,v0:number,u1:number,v1:number}>();
 private signCell(text:string,bg:string){
   const k=text+'|'+bg;let cell=this.signCells.get(k);if(cell)return cell;
   const ground=bg.startsWith('g:');
   let page=[...this.signPages].reverse().find(pg=>pg.ground===ground&&pg.count<64);
   if(!page){
     const cv=document.createElement('canvas');cv.width=cv.height=1408;
     const tex=new THREE.CanvasTexture(cv);tex.anisotropy=4;tex.colorSpace=THREE.SRGBColorSpace;
     const mat=new THREE.MeshStandardMaterial({map:tex,roughness:.58,
       emissive:0xffffff,emissiveMap:tex,
       emissiveIntensity:ground?.1:.1+.5*Math.max(0,this.lampGlowApplied)});
     page={ctx:cv.getContext('2d')!,tex,mat,count:0,ground};this.signPages.push(page);
     this.signMatSet.add(mat);if(!ground)this.signGlowMats.add(mat);}
   const idx=page.count++,cx=(idx%4)*352,cy=Math.floor(idx/4)*88;
   page.ctx.fillStyle=bg.startsWith('g:')?bg.slice(2):bg;page.ctx.fillRect(cx,cy,352,88); // padding = bg, no neighbour bleed
   page.ctx.save();page.ctx.translate(cx+5,cy+5);page.ctx.scale(342/500,78/112);
   drawSign(page.ctx,0,0,500,112,text,bg);page.ctx.restore();
   page.tex.needsUpdate=true;
   cell={mat:page.mat,u0:(cx+6)/1408,u1:(cx+346)/1408,v1:1-(cy+6)/1408,v0:1-(cy+82)/1408};
   this.signCells.set(k,cell);return cell;}
 private signGeo(text:string,bg:string,w:number,h:number){
   const cell=this.signCell(text,bg),g=this.unitPlane.clone();
   const uv=g.attributes.uv as THREE.BufferAttribute;
   for(let i=0;i<uv.count;i++)uv.setXY(i,
     cell.u0+uv.getX(i)*(cell.u1-cell.u0),cell.v0+uv.getY(i)*(cell.v1-cell.v0));
   return {g,mat:cell.mat};}
 signPlane(text:string,bg:string,x:number,y:number,z:number,w:number,h:number,rx=0,ry=0){
   const {g,mat}=this.signGeo(text,bg,w,h);
   this.addGeo(g,mat,x,y,z,rx,ry,0,w,h,1,false);}
 private signSpots:{x:number,z:number,w:number}[]=[
  // Major signs planted after their district trees in build order:
  // pre-seeded so tree() sightline guard covers them too.
  {x:224,z:123.9,w:3.7},{x:238,z:116,w:5},{x:-185,z:2,w:12.5},
  {x:202,z:-30.3,w:11},{x:34,z:-23.4,w:10.5},{x:0,z:74,w:12},
  // TRUNG TÂM THƯƠNG MẠI shop signs (centre ring i=4/12/20): road()
  // plants its street trees/lamps before the ring buildings register
  // their signs, so without these seeds a road tree at (39,52.1) grew
  // straight over the i=4 sign face ('TRUNG TÂM THƯ...N' read).
  {x:36.9,z:53,w:8.4},{x:-46.6,z:19.3,w:8.4},{x:9.9,z:-51.2,w:8.4}];
 // r36b geometry scan: 8 trees + 6 lamps + 1 planter had their centre
 // INSIDE a building footprint (road() plants before the ring/old-town
 // lots register; one plaza tree sat inside its tower) — canopy/pole
 // poked through the shopfront or the whole prop was buried in the
 // slab. Footprints register in building(); the lots road props hit
 // are pre-seeded like signSpots above. A prop centred inside a lot
 // shifts out through the nearest usable face (never into the
 // carriageway, an alley mouth, or another tree/lamp), keeping the
 // rnd sequence and the street greenery.
 private buildingSpots:{x:number,z:number,w:number,d:number}[]=[
  {x:-17,z:-31,w:17.8,d:12},{x:241,z:36,w:14.2,d:10},{x:36.9,z:45.7,w:13,d:14},
  {x:-27.3,z:34.8,w:15.4,d:12},{x:-154,z:11,w:9.5,d:11},{x:-223,z:33,w:9.5,d:11},
  {x:-226,z:11,w:9.5,d:11},{x:-154,z:61,w:9.5,d:11},{x:-515.2,z:-57.6,w:17,d:10},
  {x:36.9,z:-37.7,w:17.8,d:14},{x:-20,z:88,w:14,d:11}];
 private roadSegs:{x1:number,z1:number,x2:number,z2:number,hw:number}[]=[];
 private propSpots:{x:number,z:number}[]=[]; // final tree/lamp spots
 clearBuildingSpot(x:number,z:number,clear=1.6):[number,number]{
  const hit=this.buildingSpots.find(b=>Math.abs(x-b.x)<b.w/2&&Math.abs(z-b.z)<b.d/2);
  if(!hit)return [x,z];
  // r36b: trees pass clear=1.1 — 1.6 put old-town street trees on the
  // traffic lane centre (z18.1 vs lane z18.3, collision audit); lamps
  // keep 1.6 (1.1 landed one on the pass lane at (-27,-26.9)).
  const cands=([[hit.x-hit.w/2-clear,z],[hit.x+hit.w/2+clear,z],
   [x,hit.z-hit.d/2-clear],[x,hit.z+hit.d/2+clear]] as [number,number][])
   .sort((a,b)=>Math.hypot(a[0]-x,a[1]-z)-Math.hypot(b[0]-x,b[1]-z));
  const rectDist=(px:number,pz:number,b:{x:number,z:number,w:number,d:number})=>
   Math.hypot(Math.max(Math.abs(px-b.x)-b.w/2,0),Math.max(Math.abs(pz-b.z)-b.d/2,0));
  const segDist=(px:number,pz:number,s:{x1:number,z1:number,x2:number,z2:number})=>{
   const dx=s.x2-s.x1,dz=s.z2-s.z1,len2=dx*dx+dz*dz||1;
   const t=Math.max(0,Math.min(1,((px-s.x1)*dx+(pz-s.z1)*dz)/len2));
   return Math.hypot(px-(s.x1+dx*t),pz-(s.z1+dz*t));};
  for(const [cx,cz] of cands){
   if(this.buildingSpots.some(b=>rectDist(cx,cz,b)<clear-.1))continue;
   if(this.roadSegs.some(s=>segDist(cx,cz,s)<s.hw+.6))continue;
   if(this.propSpots.some(p=>Math.hypot(cx-p.x,cz-p.z)<2.4))continue;
   return [cx,cz];}
  return cands[0];}
 sign(text:string,x:number,y:number,z:number,w:number,ry:number,bg='#173f4f'){
   const h=w*.175,nx=Math.sin(ry),nz=Math.cos(ry);
   this.signSpots.push({x,z,w});
   this.addGeo(this.unitBox.clone(),this.mat('#2e3438',.62,.35),x,y,z,0,ry,0,w+.16,h+.16,.09,false,0);
   const a=this.signGeo(text,bg,w,h);
   this.addGeo(a.g,a.mat,x+nx*.055,y,z+nz*.055,0,ry,0,w,h,1,false);
   const b=this.signGeo(text,bg,w,h);
   this.addGeo(b.g,b.mat,x-nx*.055,y,z-nz*.055,0,ry+Math.PI,0,w,h,1,false);}
 // Thin pole (power/traffic) placement: shift along x until clear of every
 // registered sign face, same sightline rule lamp() uses. Old-town power
 // poles stood dead-centre in shop signs ('QUÁN ỐC ĐÊM' read through a pole).
 clearSignX(x:number,z:number,pad=1.6){
   for(let guard=0;guard<4;guard++){
     const hit=this.signSpots.find(sp=>Math.abs(x-sp.x)<sp.w/2+pad&&Math.abs(z-sp.z)<7);
     if(!hit)break;
     x=hit.x+(x>=hit.x?1:-1)*(hit.w/2+pad);}
   return x;}
 private facadeTexs:THREE.Texture[]=[]; private facadeNormalTexs:THREE.Texture[]=[];
 private facadeMat(style:number,x:number,z:number){
   // Vietnamese street palette: mint, ochre, terracotta, cream, dusty blue,
   // sage, rose clay — hue-diverse but weathered, never candy or macaron.
   // Palette entries are TARGET final albedo (sRGB), light and hue-diverse:
   // only 3 of 16 are warm brown/ochre, the rest cream/mint/sage/dusty-blue/
   // greige/rose so a whole district never reads as one orange field.
   // r6: cool entries pulled toward grey/warm — the old blue/lavender
   // entries rendered saturated slabs on shade faces (palette chroma
   // x mapAvg blue-lift x sky IBL). Hue family stays, saturation drops.
   const palettes=[['#c9bda6','#776c5c'],['#93765f','#684e3a'],['#9db09a','#5f705f'],['#ab9370','#77644a'],['#8fa3a8','#5c6e72'],['#c0a08e','#7a5f52'],
     ['#a9b39a','#66745e'],['#a37f66','#75543e'], // r57b warm lots read orange field from An Binh['#d3c5a8','#7f725e'],['#8b9a94','#5a6660'],['#cbb694','#7d6c50'],['#a3b5a4','#647664'],
     ['#a89a86','#6a6054'],['#93a29b','#5e6a62'],['#b8a6a0','#74645e'],['#cfc2a8','#7c7262']]; // r14: r7 desaturation went too far — 16 greiges read as one brown field at sunset; hue/value spread restored AND order alternates warm/cool/dark/light so neighbouring lots (style, style+3) never cluster warm; chroma weathered so shade faces still read xanh only as a whisper
   const pi=((style%palettes.length)+palettes.length)%palettes.length;
   // 4 neutral plaster variants (tiled/stone/pilaster/plain) tinted per palette
   // by vertex colour: 24 facade materials/textures -> 4, same colour variety.
   let variant=(pi+(Math.abs(Math.floor(x*1.7+z*2.3+style*7))%2))%4;
   // Brick was ~1/4 of all facades and its fired-clay map multiplied by a
   // warm palette tint made whole streets orange. Brick is now an accent
   // (~1/10 of buildings, deterministic per lot); the rest fall back to
   // plaster so mint/blue/cream lots stay their own hue.
   if(variant===2&&Math.abs(Math.sin(x*12.9898+z*78.233+style*3.7)*43758.5453)%1>.18)variant=0;
   const k=pi+'|'+variant;
   if(!this.facadeMats.has(k)){
     // Vertex colour multiplies the diffuse map. The old code fed the raw
     // palette colour (linear ~.34/.20/.11 for a mid brown) into a mid-grey
     // map, so albedo landed ~half the intended value at double saturation
     // = dark orange slabs. Divide the target albedo by the map's average
     // colour (measured: plaster 204/200/193, brick 167/142/114, painted
     // canvas ~201/197/186) so the wall actually renders at palette value.
     const mapAvg=variant===2?[.72,.63,.56]:variant===0?[.86,.82,.78]:[.84,.81,.79]; // r6: blue lift cut (.72->.78) — it amplified cool palettes into saturated blue
     const col=new THREE.Color(palettes[pi][0]).convertLinearToSRGB();
     if(variant===2){col.r=col.r*.45+mapAvg[0]*.55;col.g=col.g*.45+mapAvg[1]*.55;col.b=col.b*.45+mapAvg[2]*.55;} // r31 palette leads more: brick towers read uniform orange-brown
     col.r=Math.min(.72,col.r/mapAvg[0]);col.g=Math.min(.72,col.g/mapAvg[1]);col.b=Math.min(.72,col.b/mapAvg[2]); // r57b cream wall blew white at beach rain-night // r30b cap .8 (tried .9, still white): cream lots clamped at 1.0 blew to white checker towers from An Binh at noon
     col.convertSRGBToLinear();
     if(variant===0||variant===2){const pre=variant===2?'brick':'plaster';
       this.facadeMats.set(k,this.vcProxy(col,this.sharedMat({rough:.94,metal:.01,
         envI:.19,map:cc0Texture(pre+'_diffuse.webp',true), // env .36 washed shade faces sky-blue
         normalMap:cc0Texture(pre+'_normal.webp'),normalScale:variant===2?.8:.5,
         roughnessMap:cc0Texture(pre+'_roughness.webp')})));}
     else{if(!this.facadeTexs[variant]){this.facadeTexs[variant]=facadeTexture('#c3c5bf','#6f726c',100+variant);
         // derived normal so panel seams / stone courses / stains catch raking
         // sun instead of reading as printed wallpaper on a flat slab
         this.facadeNormalTexs[variant]=derivedMaps(this.facadeTexs[variant],1.35).normal;}
       this.facadeMats.set(k,this.vcProxy(col,
         this.sharedMat({rough:.9,metal:.02,envI:.19,map:this.facadeTexs[variant],
           normalMap:this.facadeNormalTexs[variant],normalScale:.6})));}}
   const tc=new THREE.Color(palettes[pi][1]);tc.lerp(new THREE.Color('#565e63'),.3);
   const ts=tc.clone();ts.lerp(new THREE.Color('#7a7264'),.5);
   return {mat:this.facadeMats.get(k)!,trim:'#'+tc.getHexString(),trimSoft:'#'+ts.getHexString(),variant};}
 private glassMats:THREE.Material[]|null=null; private shopGlassMat:THREE.Material|null=null;
 private glassTex:THREE.Texture|null=null; private curtainTex:THREE.Texture|null=null;
 private litEmissiveTex:THREE.Texture|null=null; private curtainEmissiveTex:THREE.Texture|null=null;
 glassMat(v:number){if(!this.glassMats){
   if(!this.glassTex)this.glassTex=windowGlassTexture();
   if(!this.curtainTex)this.curtainTex=curtainTexture();
   if(!this.litEmissiveTex)this.litEmissiveTex=litPaneEmissiveTexture(false); // r65c glow carries pane structure
   if(!this.curtainEmissiveTex)this.curtainEmissiveTex=litPaneEmissiveTexture(true);
   const mk=(color:string,rough:number,metal:number,emissive=0,map?:THREE.Texture)=>
     this.vcProxy(new THREE.Color(color),this.sharedMat({rough,metal,emissive,map:map??this.glassTex,
       emissiveMap:emissive?(map?this.curtainEmissiveTex:this.litEmissiveTex):null}));
   // r12b: lit variants 4/8/9 share rough/metal/emissive/map, so they
   // land in ONE shared bucket; vertex colour alone sets hue+brightness
   // of the night glow (emissive *= vColor^2.2). Day intensity .1 keeps
   // them as ordinary tan/blue-grey panes at sunset (no blown stickers);
   // setLampGlow(1) raises the bucket to 2.2 after dark.
   this.glassMats=[mk('#52707f',.14,.3),          // r19 deeper blue-teal (r14 still pale at Low sunset)
     mk('#647c86',.16,.26),                       // r19 sky-washed, deepened
     mk('#2c3e47',.3,.12),                        // unlit interior with depth
     mk('#a08a68',.94,0,.3,this.curtainTex),      // curtain: soft warm glow at night (r12b)
     mk('#d9a55e',.42,.05,.3),                    // lit warm, bright (r12b: was rare+dim, night read dead)
     mk('#45646e',.14,.3),                        // r19 deeper teal glass
     mk('#425866',.2,.24),                        // deep blue-grey, older glazing
     mk('#71887c',.18,.22),                       // grey-green, dusty panes
     mk('#7d97a3',.42,.05,.3),                    // lit cool (TV/office blue-grey, dimmer than warm)
     mk('#a87f4a',.42,.05,.3)];                   // lit warm dim (half-lit room)
   this.registerNightPane(this.glassMats[4],.1,2.2); // covers 4/8/9: same shared mat
   this.registerNightPane(this.glassMats[3],.06,2.6);}
   // r22: negative/NaN index returned undefined (crash in pushGeo).
   const n=this.glassMats.length;
   return this.glassMats[Number.isFinite(v)?((Math.trunc(v)%n)+n)%n:0];}
 // Real recessed windows on all faces: proud frame, glass set back behind it,
 // mullions, sill, and per-window variation (curtain/lit/AC/shutters/balcony).
 // Deterministic per building+window so fronts differ without texture repeats.
 private facadeWindows(x:number,z:number,w:number,d:number,h:number,gy:number,ry:number,
   hash:number,trim:string,sign:boolean,enterable:boolean,simple:boolean){
   const c=Math.cos(ry),sn=Math.sin(ry);
   const L=(lx:number,ly:number,lz:number)=>[x+lx*c+lz*sn,gy+ly,z-lx*sn+lz*c] as const;
   const frameMat=this.mat(trim,.72,.12),frameMat2=this.mat('#2b3136',.5,.4); // near-black bronze mullions: mid-grey vanished against glass at street distance
   const sillMat=this.mat('#9a9484',.88);
   const faces:{axis:'z'|'x',side:number,len:number,off:number}[]=[
     {axis:'z',side:1,len:w,off:d/2},{axis:'z',side:-1,len:w,off:d/2},
     {axis:'x',side:1,len:d,off:w/2},{axis:'x',side:-1,len:d,off:w/2}];
   const yStart=(sign||enterable)?5.95:2.75; // sign band (top ~5.35) clears the first window row
   // r43c per-building bay rhythm: one stamped window grid citywide was
   // the biggest remaining facade tell. Same windows/tris, re-proportioned
   // per lot: 0 classic, 1 paired bays, 2 ribbon, 3 vertical slit,
   // 4 staggered rows. Neighbours now read as different buildings.
   const mode=simple?0:Math.floor((Math.abs(Math.sin(hash*127.1+311.7)*43758.5)%1)*5);
   for(const f of faces){
     if(simple&&f.axis==='x')continue;
     const front=f.axis==='z'&&f.side>0,back=f.axis==='z'&&f.side<0;
     // Tall slabs get a denser bay rhythm (they dominated the centre skyline
     // as near-blank walls); layer cuts below pay the triangle bill.
     // r8: back/side bays widen (rarely read, pays for front apron shadows)
     const cols=Math.max(2,Math.round(f.len/(simple?4.8:front?(h>26?3.2:3.55):back?(h>26?5.1:5.7):(h>26?4.2:4.7)))),spacing=f.len/cols;
     const faceRy=ry+(f.axis==='z'?(f.side>0?0:Math.PI):(f.side>0?Math.PI/2:-Math.PI/2));
     const rowStep=simple?3.6:h>34?3.32:3.22;
     for(let row=0;;row++){const wy=yStart+row*rowStep;if(wy>h-1.15)break;
       for(let col=0;col<cols;col++){
         let u=-f.len/2+spacing*(col+.5);
        // Corner bay tower (building()) protrudes .42m over this face:
        // front windows behind it were built hidden, only frame slivers
        // peeked past the bay cheeks. Skip them (tri saving, no visual loss;
        // the bay carries its own window column).
        if(front&&!simple&&h>12&&hash>.22&&Math.abs(u-(hash>.65?1:-1)*w*.31)<w*.16+.35)continue;
         const wh2=Math.abs(Math.sin(hash*91.7+row*17.3+col*29.1+(f.axis==='x'?7.7:0)+f.side*3.3)*43758.5)%1;
         if(wh2>.965)continue; // the odd blank bay / bricked-up window
         const rhythm=.86+((hash*13.7)%1)*.34; // per-building window proportion: one grid size citywide read as stamped toy blocks
         // r8: windows were small stickers in a wide bay (wall dominated,
         // sparse grid read). Bigger glass, taller rows: facade rhythm
         // comes from the openings, not the blank plaster between them.
         let ww2=Math.min(1.85,spacing*(wh2>.86?.6:wh2>.6?.5:.56)*rhythm),wh=(wh2>.9?2.1:wh2>.45?1.92:1.7)*(.92+((hash*7.3)%1)*.2);
         if(mode===1){u+=(col%2?-1:1)*spacing*.1;ww2*=.9;} // paired bays
         else if(mode===2){ww2=Math.min(spacing*.74,ww2*1.22);wh*=.84;} // ribbon
         else if(mode===3){ww2*=.74;wh=Math.min(rowStep*.74,wh*1.14);} // slit
         else if(mode===4)u+=(row%2?1:-1)*spacing*.16; // staggered
         {const uMax=f.len/2-Math.max(ww2,2.34)/2-.3;u=Math.max(-uMax,Math.min(uMax,u));} // balcony/frame stay on the face
         const lx=f.axis==='z'?u:f.side*f.off,lz=f.axis==='z'?f.side*f.off:u;
         const nx=f.axis==='z'?0:f.side,nz=f.axis==='z'?f.side:0;
         const put=(off:number,dy:number,bw:number,bh:number,bd:number,mat:THREE.Material,du=0)=>{
           const px2=lx+nx*off+(f.axis==='z'?du:0),pz2=lz+nz*off+(f.axis==='x'?du:0);
           const p=L(px2,wy+dy,pz2);
           const dims=f.axis==='z'?[bw,bh,bd]:[bd,bh,bw];
           this.addGeo(this.unitBox.clone(),mat,
             p[0],p[1],p[2],0,ry,0,dims[0],dims[1],dims[2],false);}; // facade detail never casts
         const putPlane=(off:number,dy:number,bw:number,bh:number,mat:THREE.Material,du=0,flipU=false)=>{
           const px2=lx+nx*off+(f.axis==='z'?du:0),pz2=lz+nz*off+(f.axis==='x'?du:0);
           const p=L(px2,wy+dy,pz2);
           const g=this.unitPlane.clone();
           if(flipU){const uv=g.attributes.uv as THREE.BufferAttribute; // mirror sheen/blinds so no two panes match
             for(let i=0;i<uv.count;i++)uv.setX(i,1-uv.getX(i));}
           this.addGeo(g,mat,
             p[0],p[1],p[2],0,faceRy,0,bw,bh,1,false);};
         // Detail LOD: street-level front keeps the proud frame box + sill box;
         // upper/side/back windows are layered planes (frame/glass/mullion).
         // (The old glass plane sat inside the frame box and was never visible;
         // glass now sits in front of the frame layer and actually reads.)
         const hero=front&&!simple&&wy<17;
         // Reveal shadow only where it can be read; upper windows keep a
         // dark frame plane + inset glass (same depth read, 2 tri saved each).
         if(!simple&&front&&wy<20)putPlane(.02,-.1,ww2+.38,wh+.4,this.mat('#2e2a24',.96),-.05); // r8 reveal + offset shadow; r36b wy<20 (upper rows unreadable at Low, pays ground-floor wrap)
         // Frame front sits proud of the glass: glass is RECESSED behind it
         // (the old glass plane sat in front of the frame = black sticker).
         if(hero)put(.03,0,ww2+.2,wh+.2,.1,wh2>.72?frameMat:frameMat2); // frame slab front at .08
         else { // r46c floor grouping up the tower: aprons stop at wy<14, so
         // upper rows were one stamped window grid. Every 3rd row the SAME
         // frame plane becomes a wider/taller trim-tone spandrel panel
         // behind the glass — zero extra tri, breaks the grid into floors.
         const spandrel=!simple&&row%3===2;
         putPlane(.04,spandrel?-.14:0,spandrel?Math.min(spacing-.46,ww2+.56):ww2+.18,
           spandrel?wh+.64:wh+.18,spandrel?this.mat(trim,.9):wh2>.72?frameMat:frameMat2);}
         // r12b AFTERLIGHT mix: ~6.5% bright warm + 6% cool + 8% dim warm
         // + 12% glowing curtain lit at night, rest dark/sky/dusty. The old
         // mix lit only wh2>.94 minus blank bays (~2.5%) at emissive .12,
         // so the night skyline read dead. Same panes, reallocated only.
         const gv=wh2>.90?4:wh2>.84?8:wh2>.76?9:wh2>.64?3:wh2>.52?0:wh2>.40?1:wh2>.30?2:wh2>.20?5:wh2>.10?6:7;
         // r32 decorrelate: wh2 also drives size/AC/balcony, so lit amber
         // panes clustered on AC units and never on balconies = stamped
         // grid. wh3 remaps ~35% of lit/curtain to dark and back-fills
         // from dark panes, night lit proportion ~unchanged.
         const wh3=Math.abs(Math.sin(hash*47.9+row*23.7+col*41.3+(f.axis==='x'?3.1:0)-f.side*5.9)*24634.6)%1;
         const litPane=gv===3||gv===4||gv===8||gv===9;
         const gv2=litPane&&wh3<.35?[0,1,2,5][(wh3*40|0)%4]
           :!litPane&&wh3>.82?(wh3>.95?4:wh3>.91?8:wh3>.87?9:3):gv;
         putPlane(hero?.082:.048,0,ww2,wh,this.glassMat(gv2),0,wh3>.5); // r8: glass tucked to frame face, border reads around it
         if(hero&&gv2!==3&&gv2!==4&&gv2!==8&&gv2!==9){ // darker interior foot over the glass gradient
           putPlane(.088,-wh*.4,ww2,wh*.18,this.mat('#24333c',.92));}
         else if(front&&!simple&&wy<17&&gv2===3){ // curtain: head + side drape, interior slit
           putPlane(.062,wh*.3,ww2,wh*.4,this.mat('#8d8474',.95));
           putPlane(.062,-wh*.12,ww2*.34,wh*.76,this.mat('#9a9080',.95),-ww2*.3);
           putPlane(.06,-wh*.12,ww2*.2,wh*.76,this.mat('#3a4248',.9),ww2*.34);}
         // Mullion/transom/sill only where a player can actually read them:
         // hero front + low front. Upper/side windows = frame + glass planes.
         if(hero||(front&&!simple&&wy<17))putPlane(hero?.094:.06,0,.095,wh,frameMat2); // mullion column line; r36b wy<17 pays ground-floor wrap
         if((hero||(front&&wy<17))&&wh2>.42)putPlane(hero?.094:.06,wh*.22,ww2,.078,frameMat2); // transom (r36b street rows)
         if(hero)put(.1,wh/2+.17,ww2+.44,.18,.34,frameMat); // deep lintel box: real shadow line over the glass
         else if(!simple&&front&&wy<17)putPlane(.05,wh/2+.16,ww2+.42,.17,frameMat); // r36b lintel plane street rows only
         if(hero)put(.12,-wh/2-.09,ww2+.44,.15,.44,sillMat);              // deep sill box
         else if(!simple&&((front&&wy<20)||(!back&&wy<15)))putPlane(.07,-wh/2-.09,ww2+.36,.14,sillMat); // r36b sill street rows
         // r8 apron shadow under every front sill (was a rare damp stain):
         // segmented spandrel shade gives each row a shadow line, so the
         // grid reads as stacked floors with depth, not printed stickers.
         // r36b: street rows only (wy<14) — upper aprons were sub-pixel
         // at Low and now pay for the side/back ground-floor glazing.
         if(!simple&&front&&wy<14)putPlane(.03,-wh/2-.3,ww2+.52,.26,this.mat(row%3===2?trim:'#4a443a',.95)); // r43c every 3rd floor apron takes trim tone: floor grouping
         if(!simple&&front&&wy<14&&wh2>.58&&wh2<.68)putPlane(.045,-wh/2-.66,ww2*.8,.42,this.mat('#3a362e',.95)); // damp stain under sill
         if(front&&!simple){
           if(wy<17&&wh2>.74&&wh2<.9){ // AC unit under the sill + fan grille + drain (r36b street rows; upper AC unreadable, pays ground wrap)
             put(.23,-wh/2-.52,.98,.68,.46,this.mat('#969a92',.62,.22),spacing*.14);
             put(.16,-wh/2-.92,.8,.07,.34,this.mat('#5d625e',.6,.4),spacing*.14); // support bracket
             putPlane(.47,-wh/2-.52,.56,.56,this.mat('#4c5458',.55,.4),spacing*.14);
             for(let vk=0;vk<2;vk++)putPlane(.475,-wh/2-.62+vk*.2,.5,.04,this.mat('#7d8386',.6,.4),spacing*.14);
             put(.2,-wh/2-1.5,.05,1.2,.05,this.mat('#8a8d84',.7,.3),spacing*.18+.42); // condensate drain
             const sp=L(lx+spacing*.14,wy-wh/2-1.35,lz+.04);
             this.aoPlane(sp[0],sp[1],sp[2],1.05,1.15,ry);}
           if(wy<23&&wh2>.32&&wh2<.46&&row>0){ // balcony: wide slab, low cheeks, rail bars, corbels (r36b top rows cut, ~200 tri each)
             put(.52,-wh/2-.18,2.34,.15,1.08,this.mat('#a99a80',.85));
             put(1.02,-wh/2+.46,2.34,.08,.08,this.mat('#3e4548',.45,.65)); // top rail
             put(1.02,-wh/2+.02,2.34,.05,.05,this.mat('#3e4548',.45,.65)); // mid rail
             put(1.0,-wh/2-.1,2.34,.2,.07,this.mat('#8f8271',.88)); // slab fascia
             for(const sd of[-1,1]){put(.52,-wh/2-.02,.07,.34,1.08,this.mat('#9a8c74',.88),sd*1.13); // low side cheeks
               put(.5,-wh/2+.46,.06,.06,1.08,this.mat('#3e4548',.45,.65),sd*1.14);
               put(.3,-wh/2-.42,.14,.34,.62,this.mat('#8f8271',.88),sd*.82);} // corbels under slab
             for(let k=-2;k<=2;k++)put(1.02,-wh/2+.22,.032,.56,.032,this.mat('#3e4548',.45,.65),k*.52);
             if(wh2>.42){put(.86,-wh/2+.02,1.6,.3,.34,this.mat('#7a5a44',.9));
               const bp=L(lx,wy-wh/2+.3,lz+.86);
               this.leafCluster(bp[0],bp[1],bp[2],.3,undefined,1.7,.55,.7);}
             else if(wh2>.36){put(.9,-wh/2+.18,.62,.78,.05,this.mat(wh2>.39?'#ddd6c6':'#7fa8b8',.92),-.45); // laundry on the rail
               put(.9,-wh/2+.3,.5,.55,.05,this.mat('#c9b18a',.92),.42);}
             else{put(.55,-wh/2+.12,.62,.55,.6,this.mat('#8a6f4e',.9),.55); // storage crate
               put(.7,-wh/2+.2,.44,.62,.08,this.mat('#4d6b62',.85),-.5);}} // folded chair
           if(wy<14&&wh2>.14&&wh2<.26)for(const sd of[-1,1]){ // louvred shutters: deep green/slate/clay, slatted (r36b street rows)
             put(.06,0,.4,wh,.07,this.mat(wh2>.21?'#42584c':wh2>.175?'#4c5e68':'#7a5a48',.85),sd*(ww2/2+.3));
             for(let vk=0;vk<3;vk++)putPlane(.102,-wh*.32+vk*wh*.32,.34,.035,this.mat('#2e2a24',.9),sd*(ww2/2+.3));}
           if(hero&&wh2>.52&&wh2<.6){ // small tiled window awning, front only
             const ap=L(lx,wy+wh/2+.34,lz+.34);
             this.addGeo(this.unitBox.clone(),this.groundMat('rooftile'),ap[0],ap[1],ap[2],.5,ry,0,ww2+.7,.07,.85,false);}
         }
       }}}
 }
 building(x:number,z:number,w:number,d:number,h:number,style=0,sign?:string,enterable=false,ry=0,simple=false){
   this.buildingSpots.push({x,z,w,d}); // r36b: later props shift out of this lot
   const {mat,trim,trimSoft,variant}=this.facadeMat(style,x,z); const gy=groundHeight(x,z);
   // Far satellite buildings (>270m from any district centre) are skyline
   // silhouette: wall + plinth + cornice + roof + sign, no window/shop detail.
   let dMin=1e9;for(const dd of DISTRICTS)dMin=Math.min(dMin,Math.hypot(x-dd.x,z-dd.z));
   const far=dMin>270&&!enterable;
   const hash=Math.abs(Math.sin(x*12.9898+z*78.233)*43758.5453)%1;
   // Vertical vertex gradient on wall boxes: grime-dark foot -> sunlit crown,
   // plus a per-building warm/cool drift. Zero extra geometry; kills the
   // flat single-tone slab read at street distance.
   const shadeWall=(g:THREE.BufferGeometry)=>{
     const pos=g.attributes.position as THREE.BufferAttribute;
     const col=new Float32Array(pos.count*3);
     const warm=.97+hash*.055,val=.86+((hash*7.31)%1)*.13; // per-building value + warm/cool drift: neighbours stop matching
     const nor=g.attributes.normal as THREE.BufferAttribute;
     for(let i=0;i<pos.count;i++){const t=pos.getY(i)+.5; // unit box local y
       // r32 per-face value: every face shared one gradient, so towers
       // read as flat printed slabs; side/back faces sit darker+cooler.
       const nx=nor.getX(i),ny=nor.getY(i),nz=nor.getZ(i);
       const face=ny>.5?1.05:ny<-.5?.6:Math.abs(nx)>.5?.92:nz<0?.94:1;
       const diag=Math.abs(nz)>.5?.94+.09*(pos.getX(i)+.5):Math.abs(nx)>.5?.94+.09*(pos.getZ(i)+.5):1; // r43c corner-to-corner falloff: flat slab faces model
       const v=(.7+.34*Math.pow(t,1.6))*val*face*diag; // foot AO deepened: walls floated on a pale base at sunset
       col[i*3]=v*warm;col[i*3+1]=v;col[i*3+2]=v*(2-warm)*.99*(Math.abs(nx)>.5?1.04:1);}
     g.setAttribute('color',new THREE.BufferAttribute(col,3));return g;};
   const wall=(ww:number,hh:number,dd:number,wx:number,wy:number,wz:number)=>{
     const tu=variant===2?2.15:variant===0?3.6:6.4,tv=variant===2?1.65:variant===0?3.6:6.4; // brick courses at real scale, not toy blocks
     const g=shadeWall(this.uvScale(this.unitBox.clone(),Math.max(.6,ww/tu),Math.max(.6,hh/tv)));
     const uv=g.attributes.uv as THREE.BufferAttribute; // per-building stain offset
     for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)+hash*2.7,uv.getY(i)+hash*1.3);
     this.addGeo(g,mat,wx,wy,wz,0,ry,0,ww,hh,dd);};
   if(!enterable){ wall(w,h,d,x,gy+h/2,z); this.collider(x,z,w/2+.18,d/2+.18,gy+h); } // plinth face is +.175
   else { const t=.45;
     // Perimeter walls sit INSIDE the footprint (outer face flush with
     // w/2, d/2 like a solid building). Centring them on the perimeter
     // pushed the face .225m out and buried every window/shopfront plane
     // behind it — enterable towers read as blank orange slabs.
     wall(w,h,t,x,gy+h/2,z-d/2+t/2); wall(t,h,d,x-w/2+t/2,gy+h/2,z); wall(t,h,d,x+w/2-t/2,gy+h/2,z);
     const seg=(w-2.4)/2; wall(seg,h,t,x-(1.2+seg/2),gy+h/2,z+d/2-t/2); wall(seg,h,t,x+(1.2+seg/2),gy+h/2,z+d/2-t/2);
     wall(2.4,h-3,t,x,gy+3+(h-3)/2,z+d/2-t/2);
     this.collider(x,z-d/2+t/2,w/2,.3,gy+h);this.collider(x-w/2+t/2,z,.3,d/2,gy+h);this.collider(x+w/2-t/2,z,.3,d/2,gy+h);
     this.collider(x-(1.2+seg/2),z+d/2-t/2,seg/2,.3,gy+h);this.collider(x+(1.2+seg/2),z+d/2-t/2,seg/2,.3,gy+h);
     this.plane(x,gy+.06,z,w-1,d-1,this.mat('#8a6a4e',.65)); this.furniture(x,z,style);
   }
   // plinth, cornice, corner pilasters, floor bands: real relief on the box
   // r8: non-shopfront towers had a blank plaster foot to the pavement;
   // taller stone podium band (same box, zero tri) grounds the slab.
   // Sign buildings keep the low plinth (shopfront piers cover the base).
   // Sign towers too: shopfront piers/glass/door sit proud of the podium
   // face, and their side/back bases were blank plaster to the pavement.
   // r30b: cobble podium read as a brick skirt under modern towers.
   if(h>9)this.texBox(x,gy+.78,z,w+.38,1.56,d+.38,'concrete',ry,1.05);
   else this.texBox(x,gy+.45,z,w+.35,.9,d+.35,'concrete',ry,1.05);
   if(!far&&!simple&&h>9){ // proud corner piers + base band: street wall has weight, shopfront stays open
     for(const sd of[-1,1])this.box(x+sd*(w/2-.32),gy+2.1,z+d/2+.09,.64,4.2,.2,this.mat(trim,.88),ry,false);
     this.box(x,gy+.98,z+d/2+.06,w,.16,.14,this.mat(trimSoft,.88),ry,false);}
   if(!far&&!simple&&h>12&&hash>.22){ // corner bay tower: breaks the slab silhouette
     const bx=x+(hash>.65?1:-1)*w*.31,bw2=w*.32;
     const bg=shadeWall(this.uvScale(this.unitBox.clone(),
       Math.max(.6,bw2/(variant===2?2.15:variant===0?3.6:6.4)),
       Math.max(.6,h/(variant===2?1.65:variant===0?3.6:6.4))));
     this.addGeo(bg,mat,bx,gy+h/2,z+d/2+.21,0,ry,0,bw2,h,.42);
     this.collider(bx,z+d/2+.21,bw2/2+.05,.27,gy+h);
     this.box(bx,gy+h-.1,z+d/2+.24,bw2+.3,.34,.62,this.mat(trim,.85),ry,false);
     for(const sd of[-1,1])this.box(bx+sd*(bw2/2-.14),gy+h/2,z+d/2+.44,.28,h,.1,this.mat(trim,.88),ry,false);
     const bStep2=h>34?3.32:3.22,bBase2=(sign||enterable)?5.95:2.75;
     for(let wy2=bBase2;wy2<h-1.2;wy2+=bStep2){ // bay window column
       const bh=Math.abs(Math.sin(hash*57.3+wy2*3.7)*43758.5)%1; // r12b: some bay floors lit at night
       this.addGeo(this.unitPlane.clone(),this.mat('#2c2822',.96),bx,gy+wy2,z+d/2+.435,0,ry,0,1.5,2.05,1,false);
       this.addGeo(this.unitPlane.clone(),this.glassMat(bh>.78?4:bh>.62?9:bh>.5?8:hash>.6?1:0),bx,gy+wy2,z+d/2+.45,0,ry,0,1.32,1.88,1,false);
       this.addGeo(this.unitPlane.clone(),this.mat('#2b3136',.5,.4),bx,gy+wy2,z+d/2+.46,0,ry,0,.095,1.88,1,false);
       this.addGeo(this.unitPlane.clone(),this.mat('#2b3136',.5,.4),bx,gy+wy2+.42,z+d/2+.46,0,ry,0,1.32,.078,1,false); // transom
       this.box(bx,gy+wy2-1.02,z+d/2+.5,1.62,.13,.3,this.mat('#9a9484',.88),ry,false);}} // bay sill
   if(!far&&h>18&&!simple) // mid-height ledge shell on tall slabs
     this.box(x,gy+h*.55,z,w+.44,.3,d+.44,this.mat(trim,.86),ry,false);
   this.box(x,gy+h-.25,z,w+.45,.5,d+.45,this.mat(trim,.85),ry);
   if(!far)this.box(x,gy+h+.06,z,w+.72,.2,d+.72,this.mat('#a89c84',.84),ry,false); // pale cornice cap catches sky
   if(!far){for(const sx2 of[-1,1])for(const sz2 of[-1,1]) // corner pilasters on ALL corners: proud + darker than trim so tower edges read as columns
       this.box(x+sx2*(w/2-.26),gy+h/2,z+sz2*(d/2+.07),.58,h,.2,this.mat('#6a5f4e',.85),ry,false);
     for(const sd of[-1,1])this.box(x+sd*(w/2+.07),gy+h/2,z,.2,h,.58,this.mat('#6a5f4e',.85),ry,false);
   // wrapping string courses every 2 floors: a thin shell reads from every side
   {const bStep=simple?3.6:h>34?3.32:3.22,bBase=(sign||enterable)?5.95:2.75;
    for(let f=2;f<Math.floor(h/bStep);f+=2) // centred between window rows, never across glass
      this.box(x,gy+bBase+f*bStep-bStep/2,z,w+.22,.17,d+.22,this.mat('#7a6f5e',.86),ry,false);}
   if(h>=20&&!simple){const bays=Math.max(3,Math.round(w/(h>26?3.2:3.55))); // vertical fins on window-grid boundaries (w/3.15 cut through glass)
     // Fins were .13m pale trimSoft: invisible, tall slabs read as flat
     // window grids. .26m proud dark-bronze columns (same boxes, zero
     // extra tri) give the tower a bay rhythm + raking-sun shadow lines.
     for(let bi=0;bi<=bays;bi++){const fx=x-w/2+bi*w/bays;
       this.box(fx,gy+h/2+1.4,z+d/2+.14,.26,h-5.6,.32,this.mat('#5a5042',.8,.08),ry,false);}
     for(let bi=1;bi<Math.max(2,Math.round(d/3.9));bi++)
       this.box(x+w/2+.14,gy+h/2+1.4,z-d/2+bi*d/Math.max(2,Math.round(d/3.9)),.32,h-5.6,.26,this.mat('#5a5042',.8,.08),ry,false);}
   if(!simple&&h>8){const bays=Math.max(2,Math.round(w/(h>26?3.2:3.55))); // recessed bay strips on window-grid boundaries, never across glass
     for(let bi=1;bi<bays;bi++)this.addGeo(this.unitPlane.clone(),this.mat('#665a4c',.9),
       x-w/2+bi*w/bays,gy+h/2+1.2,z+d/2+.045,0,ry,0,.22,h-4.4,1,false); // bay shadow strip wide/dark enough to pair with the fins above
     this.addGeo(this.unitPlane.clone(),this.mat('#3a362e',.95),x,gy+h-.62,z+d/2+.05,0,ry,0,w,.34,1,false);} // cornice shadow
   this.facadeWindows(x,z,w,d,h,gy,ry,hash,trim,!!sign,enterable,simple);
   // baked AO + grime at the wall foot (front and sides) and contact shade
   this.aoPlane(x,gy+.62,z+d/2+.04,w,1.25,ry);
   this.aoPlane(x+w/2+.04,gy+.62,z,d,1.25,ry+Math.PI/2);
   this.aoPlane(x-w/2-.04,gy+.62,z,d,1.25,ry-Math.PI/2);
   this.contact(x,z+d/2+1.1,w*.52,.34,ry,0.058,gy);}
   // roof by height/type
   const roofKind=h<11?0:(hash>.72?1:2);
   if(roofKind===0){const rh=1.6+d*.14;
     for(const s of[-1,1]){const g=this.uvScale(new THREE.BoxGeometry(w+1.1,.16,Math.hypot(d/2+.7,rh)),
         (w+1.1)/3.4,Math.hypot(d/2+.7,rh)/3.4);
       this.addGeo(g,this.groundMat('rooftile'),x,gy+h+rh/2,z+s*(d/4+.18),s*Math.atan2(rh,d/2+.7),ry,0);}
     this.box(x,gy+h+rh+.08,z,w+1.15,.18,.5,this.mat('#5d4030',.9),ry);
     for(const s of[-1,1])this.box(x,gy+h+.12,z+s*(d/2+.68),w+1.12,.3,.12,this.mat('#4e3828',.9),ry,false); // eave fascia
     for(const s of[-1,1])this.sphere(x+s*(w/2-.1),gy+h+rh*.3,z,d/2,this.mat(trim,.9),.12,.34,1,0);}
   else{ this.box(x,gy+h+.28,z,w+.7,.55,d+.7,this.mat(style%3?'#5d4b3e':'#74513c',.9),ry);
     this.box(x,gy+h+.75,z-d/2,w+.7,.5,.35,this.mat(trim,.85),ry);this.box(x,gy+h+.75,z+d/2,w+.7,.5,.35,this.mat(trim,.85),ry);
     this.box(x-w/2,gy+h+.75,z,.35,.5,d+.7,this.mat(trim,.85),ry);this.box(x+w/2,gy+h+.75,z,.35,.5,d+.7,this.mat(trim,.85),ry);
     if(roofKind===1){this.cyl(x-w*.28,gy+h+1.5,z-d*.2,1.05,1.05,2.1,this.mat('#9aa0a3',.5,.5),10);
       this.cone(x-w*.28,gy+h+2.85,z-d*.2,1.2,.7,this.mat('#6f7578',.55,.45));}
     this.box(x+w*.26,gy+h+.95,z+d*.18,2.2,1.3,1.8,this.mat('#aca28e',.85),ry);
     if(!far){this.box(x-w*.3,gy+h+1.15,z+d*.24,2.6,1.7,2.2,mat,ry); // stair bulkhead
       this.box(x-w*.3,gy+h+2.08,z+d*.24,2.9,.18,2.5,this.mat(trim,.88),ry);
       for(let ai=0;ai<3;ai++)this.box(x-w*.05+ai*1.35,gy+h+.82,z-d*.02,.95,.62,.8,this.mat('#b9bab2',.62,.25),ry,false);
       this.cyl(x+w*.4,gy+h+1.3,z+d*.3,.09,.09,1.9,this.mat('#6f7578',.5,.5),6);} // vent stack
     if(!far&&h>=22&&hash>.32){ // penthouse setback: tall slabs get a stepped crown
       const pw=w*.62,pd=d*.6,px2=x+(hash>.66?-1:1)*w*.1,pz2=z-d*.08;
       this.box(px2,gy+h+1.85,pz2,pw,2.9,pd,mat,ry);
       this.box(px2,gy+h+3.42,pz2,pw+.5,.26,pd+.5,this.mat(trim,.85),ry,false);
       const cols=Math.max(2,Math.round(pw/2.6));
       for(let ci=0;ci<cols;ci++){const wx=px2-pw/2+pw*(ci+.5)/cols;
         this.addGeo(this.unitPlane.clone(),this.glassMat([4,0,9,1,8,2][ci%6]),wx,gy+h+1.95,pz2+pd/2+.03,0,ry,0,1.35,1.7,1,false);} // r12b: penthouse crown lit at night
       this.leafCluster(px2-pw*.32,gy+h+3.85,pz2+pd*.2,.62,undefined,1.35,.5,1);
       this.leafCluster(px2+pw*.3,gy+h+3.8,pz2-pd*.18,.52,undefined,1.25,.48,.95);}
     if(hash>.45){this.cyl(x+w*.38,gy+h+2.2,z-d*.3,.035,.035,3.6,this.mat('#3e4548',.45,.6),5);
       this.box(x+w*.38,gy+h+3.6,z-d*.3,1.1,.05,.05,this.mat('#3e4548',.45,.6));}
     if(hash>.8)for(let i=0;i<3;i++)this.box(x-w*.05+i*1.7,gy+h+.85,z-d*.28,1.5,.1,2.1,this.mat('#2c4a5e',.3,.4),ry);
     if(!far&&hash>.55&&hash<.8&&w>10){const px2=x-w*.18,pz2=z+d*.16; // rooftop pergola + vine + planters
       for(const dx of[-2.2,2.2])for(const dz of[-1.4,1.4])this.cyl(px2+dx,gy+h+1.7,pz2+dz,.09,.09,2.6,this.mat('#6b4a32',.85),6);
       for(let i=0;i<5;i++)this.box(px2,gy+h+3.05,pz2-1.6+i*.8,5.2,.09,.34,this.mat('#7a5638',.88),ry,false);
       this.leafCluster(px2-1.4,gy+h+3.25,pz2,.95,undefined,1.5,.42,1.15);
       this.leafCluster(px2+1.5,gy+h+3.2,pz2+.4,.8,undefined,1.35,.4,1.05);
       this.box(px2+2.9,gy+h+.85,pz2-1.2,1.6,.55,.8,this.mat('#7a5a44',.9),ry,false);
       this.leafCluster(px2+2.9,gy+h+1.35,pz2-1.2,.55,undefined,1.4,.65,1);}}
   // striped fabric awning over the shopfront
   if(sign&&!simple&&!far){const awnD=h<26?2.25:1.85;const awn=['#6e4a3e','#3a5044','#655845','#40525e'][((style%4)+4)%4];
     const awnGeo=(bw:number,bd:number)=>this.uvScale(this.unitBox.clone(),bw/2.3,bd/2.3);
     this.addGeo(awnGeo(w*.94,awnD),this.umbrellaMat(awn),x,gy+3.44,z+d/2+awnD/2-.1,.3,ry,0,w*.94,.09,awnD,false); // sloped fabric
     this.addGeo(awnGeo(w*.95,.3),this.umbrellaMat(awn),x,gy+3.06,z+d/2+awnD-.19,0,ry,0,w*.95,.3,.06,false); // valance
     for(const sd of[-1,1])this.addGeo(awnGeo(awnD-.2,.6),this.umbrellaMat(awn),x+sd*w*.465,gy+3.22,z+d/2+awnD/2-.08,0,ry,0,.06,.6,awnD-.2,false); // side cheeks
     this.box(x,gy+3.78,z+d/2+.14,w*.94,.14,.3,this.mat('#3a352c',.9),ry,false); // wall flashing / shadow gap
     for(const sd of[-1,1]){this.cyl(x+sd*w*.45,gy+1.5,z+d/2+awnD-.33,.055,.055,3.0,this.mat('#4a4a48',.5,.6),6);
       this.tube(x+sd*w*.45,gy+2.25,z+d/2+.12,x+sd*w*.45,gy+3.3,z+d/2+awnD-.3,.032,this.mat('#4a4a48',.5,.6),5);}} // edge poles only: centre pole stood in the doorway
   // ground-floor shopfront: layered interior behind reflective glass, door,
   // roller shutter bay, step, menu board / planter (no foreground crates).
   // simple (outer expansion) buildings get the lite version only.
   if(sign&&!far){const fz=z+d/2;const L2=(lx:number,lz:number)=>[lx,lz] as const;
     if(!this.shopGlassMat){this.shopGlassMat=this.vcProxy(new THREE.Color('#a89a7d'),
       this.sharedMat({rough:.12,metal:.3,transparent:true,opacity:.42,emissive:.3}));
       this.registerNightPane(this.shopGlassMat,.05,2.0);} // r12b: warm shopfront glow after dark, plain veil by day
     this.box(x,gy+1.55,fz+.02,w*.82,2.95,.08,this.mat('#3e3126',.94),0,false); // warm interior back wall, recessed behind glass
     this.box(x,gy+.32,fz+.34,w*.82,.5,.62,this.mat('#2e2620',.95),0,false); // interior floor shadow / kick
     if(!simple){
       for(let i=0;i<4;i++){this.box(x-w*.3+i*w*.2,gy+1.5,fz+.14,w*.15,1.9,.1,
         this.mat(['#5d4230','#6b4c34','#51402e','#624832'][i%4],.88),0,false); // shelf blocks
         for(let sh=0;sh<2;sh++){this.box(x-w*.3+i*w*.2,gy+1.05+sh*.72,fz+.22,w*.15,.06,.07,this.mat('#7d5f42',.85),0,false);
           this.addGeo(this.unitPlane.clone(),this.mat(['#8a6a52','#5d6e62','#96755a','#6b7a72'][(i+sh)%4],.9),
             x-w*.3+i*w*.2,gy+1.22+sh*.72,fz+.24,0,ry,0,w*.12,.3,1,false);}}} // goods rows on shelves
     if(!simple){for(let i=0;i<=4;i++)this.box(x-w*.4+i*w*.2,gy+1.62,fz+.5,.36,3.24,.46,this.mat(trim,.85),0,false); // shop piers, proud of glass
       this.box(x-w*.1,gy+2.95,fz+.5,w*.86,.36,.46,this.mat(trim,.85),0,false); // fascia beam over glass
       this.box(x,gy+.18,fz+.52,w*.86,.36,.4,this.mat(trim,.88),0,false); // stallriser / plinth under glass
       this.surfRect('shop-stallriser',x,fz+.52,w*.43,.2,gy+.36);
       for(const sd of[-1,1]){const hp=L2(x+sd*w*.44,fz+.66);this.cyl(hp[0],gy+2.42,hp[1],.17,.13,.26,this.mat('#7a5a44',.9),7);
         this.tube(x+sd*w*.4,gy+3.05,fz+.5,hp[0],gy+2.58,hp[1],.022,this.mat('#3e4548',.5,.55),4); // hanger: pot floated off the pier
         this.leafCluster(hp[0],gy+2.62,hp[1]+.14,.19,undefined,1.05,.72,.95);} // pier-edge planters proud of the pier face: cards poked through shop glass
       this.box(x,gy+2.78,fz+.16,w*.7,.12,.06,this.mat('#ffd9a0',.35,0,.65),0,false); // warm interior light strip
       for(let li=0;li<3;li++){this.cyl(x-w*.24+li*w*.24,gy+2.62,fz+.3,.02,.02,.3,this.mat('#2d3438',.6),4,0,0,false);
         this.sphere(x-w*.24+li*w*.24,gy+2.42,fz+.3,.11,this.mat('#ffd9a0',.3,0,.7),1,.8,1,0);}
       for(const sd of[-1,1]){this.box(x+sd*w*.4,gy+1.7,fz+.74,.48,.96,.03,this.mat('#d8d2c0',.9),0,false);
         this.signPlane(sd<0?'KHUYẾN\nMÃI':'MỞ\nCỬA',sd<0?'#7a4a3a':'#33584a',
           x+sd*w*.4,gy+1.92,fz+.77,.46,.3,0,ry);}} // poster board .48 wide taped over the .36 pier: .36 squeezed text unreadable
     this.box(x,gy+.68,fz+.28,w*.62,.92,.34,this.mat('#362a20',.9),0,false);    // counter silhouette
     this.addGeo(this.unitBox.clone(),this.mat('#1c2228',.4,.6),x+w*.3,gy+1.42,fz+.34,0,0,0,w*.19,2.85,.16,false,0); // door frame reveal
     this.addGeo(this.unitBox.clone(),this.glassMat(2),x+w*.3,gy+1.42,fz+.44,0,0,0,w*.16,2.7,.08,false,0); // door leaf, core tier, proud of piers
     this.box(x+w*.3,gy+2.2,fz+.5,w*.07,.8,.04,this.glassMat(0),0,false);
     this.cyl(x+w*.245,gy+1.3,fz+.56,.03,.03,.95,this.mat('#c8ced0',.3,.75),5); // long pull handle
     this.box(x+w*.3,gy+.28,fz+.5,w*.15,.34,.03,this.mat('#8a8d84',.5,.5),0,false); // kick plate
     this.box(x+w*.3,gy+2.62,fz+.5,w*.12,.1,.03,this.mat('#c9a45e',.45,.5),0,false); // door head plate
     // Glass only over the interior bay: a full-width pane used to veil the
     // door leaf and roller shutter behind one milky sheet.
     if(simple)this.addGeo(this.unitPlane.clone(),this.shopGlassMat,x-w*.09,gy+1.62,fz+.44,0,ry,0,w*.62,2.8,1,false);
     else this.addGeo(this.unitPlane.clone(),this.shopGlassMat,x+w*.005,gy+1.62,fz+.44,0,ry,0,w*.43,2.8,1,false);
     if(!simple){
       for(let i=0;i<3;i++)this.box(x-w*.14+i*w*.145,gy+1.62,fz+.48,.08,2.85,.09,this.mat('#1c2228',.4,.6),0,false);
       this.box(x,gy+3.08,fz+.48,w*.84,.15,.12,this.mat('#1c2228',.4,.6),0,false);
       this.box(x+w*.005,gy+1.62,fz+.47,w*.43,.07,.08,this.mat('#1c2228',.4,.6),0,false); // mid transom rail
       // roller shutter bay: painted roller texture on one plane (was box + 6 slats)
       {const rg=this.unitPlane.clone();const uv=rg.attributes.uv as THREE.BufferAttribute;
       for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i),.04+uv.getY(i)*.52);
       {const col=new Uint8Array(12);for(let i=0;i<4;i++){col[i*3]=168;col[i*3+1]=174;col[i*3+2]=178;}
       rg.setAttribute('color',new THREE.BufferAttribute(col,3,true));} // weathered grey-blue shutter, not white slab
       this.addGeo(rg,this.groundMat('roller'),x-w*.31,gy+1.45,fz+.36,0,ry,0,w*.2,2.7,1,false);
       this.box(x-w*.31,gy+2.86,fz+.4,w*.22,.22,.3,this.mat('#4c5357',.55,.45),0,false);}} // shutter hood box
     this.texBox(x,gy+.14,fz+.72,w*.88,.28,1.2,'stone',ry);                  // worn step
     this.surfRect('shop-step',x,fz+.72,w*.44,.6,gy+.28,false,ry);
     if(!simple){
       if(hash>.45)this.planter(x+w*.36,fz+1.25,0,.92);
       else{ // A-frame menu board
         this.box(x+w*.36,gy+.52,fz+1.15,.78,1.05,.06,this.mat('#2e3438',.7),ry+.2);
         this.box(x+w*.36,gy+.55,fz+1.2,.62,.8,.03,this.mat('#d8d2c0',.85),ry+.2);
         this.box(x+w*.36,gy+.5,fz+1.42,.78,1.0,.06,this.mat('#4c4238',.85),ry+.2);}}
     this.contact(x,fz+1.2,w*.44,.3,ry,.058,gy);}
   // r36b side/back ground floor: shopfront lived only on the +z face
   // and facade windows start at y=5.95 on sign lots, so both side
   // faces and the back were blank plaster from pavement to ~5m —
   // the empty-slab read from every corner/alley angle. Recessed
   // glazing bays (dark reveal + glass + mullions + fascia/sill
   // planes, ~50 tri/building, existing buckets) wrap the ground
   // floor; no fake doors. Panels sit inside the +.18 collider skin.
   if(sign&&!far&&!simple&&h>8){
     const reveal=this.mat('#33291f',.94),mull=this.mat('#1c2228',.4,.6);
     for(const sd of[-1,1]){const fx=x+sd*(w/2+.03),fry=sd>0?Math.PI/2:-Math.PI/2;
       this.addGeo(this.unitPlane.clone(),reveal,fx,gy+1.62,z,0,fry,0,d*.74,2.9,1,false);
       for(let gi=-1;gi<=1;gi++)this.addGeo(this.unitPlane.clone(),
         this.glassMat(gi===0?(hash>.5?4:9):(hash>.5?0:2)),
         fx+sd*.015,gy+1.62,z+gi*d*.24,0,fry,0,d*.2,2.5,1,false);
       for(const mz of[-1,1])this.addGeo(this.unitPlane.clone(),mull,
         fx+sd*.03,gy+1.62,z+mz*d*.12,0,fry,0,.08,2.5,1,false);
       this.addGeo(this.unitPlane.clone(),this.mat(trim,.85),fx+sd*.02,gy+3.24,z,0,fry,0,d*.8,.34,1,false);
       this.addGeo(this.unitPlane.clone(),this.mat(trim,.88),fx+sd*.02,gy+.18,z,0,fry,0,d*.8,.36,1,false);}
     const bz=z-d/2-.03;
     this.addGeo(this.unitPlane.clone(),reveal,x,gy+1.62,bz,0,Math.PI,0,w*.74,2.9,1,false);
     for(let gi=-1;gi<=1;gi++)this.addGeo(this.unitPlane.clone(),
       this.glassMat(gi===0?(hash>.5?9:4):(hash>.5?2:0)),
       x+gi*w*.24,gy+1.62,bz-.015,0,Math.PI,0,w*.2,2.5,1,false);
     for(const mx of[-1,1])this.addGeo(this.unitPlane.clone(),mull,
       x+mx*w*.12,gy+1.62,bz-.03,0,Math.PI,0,.08,2.5,1,false);
     this.addGeo(this.unitPlane.clone(),this.mat(trim,.85),x,gy+3.24,bz-.02,0,Math.PI,0,w*.8,.34,1,false);
     this.addGeo(this.unitPlane.clone(),this.mat(trim,.88),x,gy+.18,bz-.02,0,Math.PI,0,w*.8,.36,1,false);}
   if(!far){this.cyl(x+w/2+.22,gy+h/2,z-d/4,.09,.09,h,this.mat('#6b6f72',.45,.6),6);
     if(!simple){const px3=x-w/2+.55; // front downpipe with shoe + gutter under cornice
       this.cyl(px3,gy+h/2,z+d/2+.18,.075,.075,h-.4,this.mat('#7a7e7c',.5,.55),6);
       this.box(px3,gy+.32,z+d/2+.3,.16,.64,.34,this.mat('#5d6264',.55,.5),ry,false);
       for(let by=3.4;by<h-1;by+=6.1)this.box(px3,gy+by,z+d/2+.1,.2,.09,.2,this.mat('#4c5254',.55,.5),ry,false);
       this.box(x,gy+h-.62,z+d/2+.3,w,.14,.3,this.mat('#6b6f72',.5,.55),ry,false);}}
   if(sign&&h<34&&!simple){
     // Blade clear of the main sign's first letter: on narrow lots
     // (w9.5, sign w*.8) x-w/2+.55 sat only .4m left of the board and
     // ate its first letter from every street angle ('TIỆM' -> 'IỆM').
     const bx=Math.min(x-w/2+.55,x-Math.min(8.4,w*.8)/2-.85);
     this.tube(Math.max(bx,x-w/2+.2),gy+4.95,z+d/2,bx,gy+4.95,z+d/2+1.7,.04,this.mat('#3e4548',.45,.6),6); // diagonal bracket if blade hangs past the corner
     this.tube(bx,gy+5.8,z+d/2,bx,gy+4.98,z+d/2+1.62,.025,this.mat('#3e4548',.45,.6),5);
     this.sign(sign,bx,gy+4.3,z+d/2+1.15,2.3,Math.PI/2,['#1d3f4a','#6e3a2e','#274d3a','#40364e'][((style%4)+4)%4]);
     for(const sd of[-1,1]){this.box(x+sd*w*.42,gy+3.62,z+d/2+.18,.16,.3,.16,this.mat('#2d3438',.5,.55),ry);
       this.sphere(x+sd*w*.42,gy+3.44,z+d/2+.24,.11,this.mat('#ffd9a0',.3,0,.75),1,1,1,1);}}
   if(sign){const sw=Math.min(8.4,w*.8);
     // Corner bay tower (above) protrudes .42m in front of the facade
     // and always overlaps the sign width: at the old +.3 offset it
     // swallowed the bay-side end of the board (TRUNG TÂM THƯƠNG MẠI
     // read '...THƯƠN', THÁP ÁNH DƯƠNG lost 'NG'). Mount bay-building
     // signs proud of the bay face; plain facades keep the flush +.3.
     const bay=!far&&!simple&&h>12&&hash>.22,signZ=z+d/2+(bay?.58:.3);
     for(const sd of[-1,1])this.tube(x+sd*sw*.38,gy+4.62,z+d/2+.02,x+sd*sw*.38,gy+4.62,signZ+.04,.035,this.mat('#3e4548',.45,.6),5);
     this.sign(sign,x,gy+4.58,signZ,sw,0,['#1d3f4a','#6e3a2e','#274d3a','#40364e'][((style%4)+4)%4]);}
 }
 furniture(x:number,z:number,style=0){ const gy=groundHeight(x,z); // indoors: never casts
   this.box(x-2.4,gy+.55,z-1.5,3.2,.55,1.25,this.mat('#315d6b',.9),0,false);
   this.box(x-2.4,gy+1.05,z-2.05,3.2,.8,.35,this.mat('#274b57',.9),0,false);
   this.box(x+2.2,gy+.48,z+.8,2.4,.16,1.2,this.mat('#7a5638',.65),0,false);
   for(const dx of[-1,1])for(const dz of[-.45,.45])
     this.box(x+2.2+dx,gy+.24,z+.8+dz,.12,.48,.12,this.mat('#4c3826',.7),0,false);
   this.box(x+3.4,gy+1.15,z-2.4,1.5,2.3,.55,this.mat('#6b4a32',.75),0,false);
   this.box(x-3.6,gy+.75,z+2.2,1.8,.18,.8,this.mat('#2d3438',.4,.4),0,false);
   this.cyl(x+.2,gy+1.55,z-2.7,.28,.38,.7,this.mat('#e8c98a',.5,0,.35),10,0,0,false);
   this.sphere(x-3.7,gy+1.25,z-2.5,.55,this.mat('#557a4e',.95),1,1.25,1);
   this.box(x,gy+2.15,z-2.82,2.2,1.25,.08,this.mat(['#b98f56','#6d8a84','#a87a62'][((style%3)+3)%3],.8),0,false); }
 tree(x:number,z:number,palm=false,scale=1){
   // Never plant a canopy in front of a sign: trees in the sign
   // sightline were the main 'biển mất chữ' read (CHỢ VĨNH AN,
   // BÃI TẮM VỊNH LAM, TRUNG TÂM THƯƠNG MẠI all tree-occluded).
   // Shift sideways along the street until the sign face is clear.
   for(let guard=0;guard<4;guard++){
     const hit=this.signSpots.find(sp=>Math.abs(x-sp.x)<sp.w/2+3.4&&Math.abs(z-sp.z)<7);
     if(!hit)break;
     x=hit.x+(x>=hit.x?1:-1)*(hit.w/2+5.0);} // +5.0: canopy reach ~4.8m still ate the TTTM sign end at +4.4
   [x,z]=this.clearBuildingSpot(x,z,1.1);this.propSpots.push({x,z}); // r36b: trunk never inside a lot
   const gy=groundHeight(x,z);const lean=(this.rnd()-.5)*.34;
   let dMin=1e9;for(const dd of DISTRICTS)dMin=Math.min(dMin,Math.hypot(x-dd.x,z-dd.z));
   const far=dMin>240; // silhouette tree: no roots/twigs/pit, fewer fronds/clumps
   if(palm){ // slender curved ringed trunk, layered geometric fronds, nut cluster
     const bend=.1+this.rnd()*.15,dirA=this.rnd()*Math.PI*2;
     const bx=Math.cos(dirA),bz=Math.sin(dirA);
     const pts:[number,number,number][]=[],radii:number[]=[],np=far?4:5;
     for(let i=0;i<=np;i++){const t=i/np;
       pts.push([x+bx*bend*t*t*3.4*scale,gy+t*6.3*scale,z+bz*bend*t*t*3.4*scale]);
       radii.push((.2-t*.09)*scale);}
     this.taperedTube(pts,radii,this.barkMat(true),far?5:6);
     const px=pts[np][0],pz=pts[np][2],topY=gy+6.35*scale;
     if(!far)for(let i=0;i<3;i++)this.sphere(px+(this.rnd()-.5)*.46,topY-.32*scale,pz+(this.rnd()-.5)*.46,.16*scale,this.mat('#5f7038',.88),1,.92,1);
     this.sphere(px,topY-.08*scale,pz,.3*scale,this.mat('#4c5a3c',.94),1,.78,1); // crown shaft
     const nf=far?9:19;
     for(let i=0;i<nf;i++){const a=i/nf*Math.PI*2+this.rnd()*.4,layer=i%3;
       const droop=(layer===0?.16:layer===1?.48:.88)+this.rnd()*.22;
       const len=(3.6-layer*.34)*scale*(0.9+this.rnd()*.18);
       this.frond(px,topY+(.4-layer*.2)*scale,pz,len,1.38*scale,a,droop,i%2?.5:-.5);}
     if(!far)for(let i=0;i<2;i++){const a=this.rnd()*6.28; // dead hanging fronds
       this.frond(px,topY-.42*scale,pz,1.7*scale,.7*scale,a,1.85,.3);}
     this.contact(x,z,2.15*scale);} // r15: frond span ~7m, old 1.7m disc hid under the trunk
   else{ // curved tapered trunk with root flare, 5-7 tapered branches each
     // carrying volumetric leaf clumps at varied heights — asymmetric, gappy.
     const dirA=this.rnd()*Math.PI*2,bx=Math.cos(dirA),bz=Math.sin(dirA);
     const forkX=x+bx*lean*1.5*scale,forkZ=z+bz*lean*1.5*scale,forkY=gy+2.85*scale;
     this.taperedTube([[x,gy-.3*scale,z],[x+bx*lean*.35*scale,gy+1.15*scale,z+bz*lean*.35*scale],
       [x+bx*lean*.95*scale,gy+2.2*scale,z+bz*lean*.95*scale],[forkX,forkY,forkZ]],
       [.36*scale,.26*scale,.18*scale,.115*scale],this.barkMat(),far?5:7); // r11: trunk was a thin cone under a wide disc; thicker taper carries the crown
     if(!far)for(let i=0;i<4;i++){const a=i/4*Math.PI*2+this.rnd()*.5; // root flare
       this.taperedTube([[x+Math.cos(a)*.1*scale,gy+.52*scale,z+Math.sin(a)*.1*scale],
         [x+Math.cos(a)*.42*scale,gy+.14*scale,z+Math.sin(a)*.42*scale],
         [x+Math.cos(a)*.78*scale,gy-.04,z+Math.sin(a)*.78*scale]],
         [.11*scale,.07*scale,.025*scale],this.barkMat(),3);}
     const nb=far?4:6+((this.rnd()*2)|0);
     for(let i=0;i<nb;i++){const a=i/nb*Math.PI*2+this.rnd()*.85,reach=(1.5+this.rnd()*1.45)*scale; // r11 wider reach spread (same draws): equal spokes = stamped umbrella
       const ex=forkX+Math.cos(a)*reach,ez=forkZ+Math.sin(a)*reach,ey=forkY+(.65+this.rnd()*1.55)*scale; // r11 branch tips at staggered heights, crown top/bottom stop aligning
       const mx=forkX+Math.cos(a)*reach*.5,mz=forkZ+Math.sin(a)*reach*.5,my=forkY+(ey-forkY)*.4;
       this.taperedTube([[forkX,forkY-.3*scale,forkZ],[mx,my,mz],[ex,ey-.3*scale,ez]],
         [.12*scale,.07*scale,.028*scale],this.barkMat(),5); // r11 branches thick enough to read under the hollowed underside
       // twig spray at the branch tip (near trees only)
       for(let k=0;k<(far?0:1);k++){const ta=a+(k-.5)*.8+this.rnd()*.3;
         this.taperedTube([[ex,ey-.3*scale,ez],
           [ex+Math.cos(ta)*.55*scale,ey+(.2+k*.18)*scale,ez+Math.sin(ta)*.55*scale]],
           [.018*scale,.007*scale],this.barkMat(),3);}
       this.leafCluster(ex,ey,ez,(1.42+this.rnd()*.5)*scale,undefined,1.42,.98,1.28); // r11 taller/narrower lobes: sx1.48 flattened every clump into the disc
       if(!far)this.leafCluster(ex+Math.cos(a+.7)*.66*scale,ey+(.3+this.rnd()*.4)*scale,ez+Math.sin(a+.7)*.66*scale,
         (.94+this.rnd()*.3)*scale,undefined,1.3,.92,1.12);
       if(!far)this.leafCluster(mx+Math.cos(a)*.42*scale,my+.5*scale,mz+Math.sin(a)*.42*scale,
         (.92+this.rnd()*.26)*scale,undefined,1.3,.92,1.1);} // mid-branch mass: bare spokes were the sparse read
     if(!far)for(let i=0;i<4;i++){const a=i/4*6.28+this.rnd()*.9,rr=(1.05+this.rnd()*.7)*scale;
       this.leafCluster(forkX+Math.cos(a)*rr,forkY+(.02+this.rnd()*.85)*scale,forkZ+Math.sin(a)*rr,
         (.72+this.rnd()*.22)*scale,undefined,1.3,.94,1.12);} // low skirt ring tucked to the fork: wide/low read as detached leaves floating by the trunk; r11 height spread breaks the skirt line
     if(!far)this.leafCluster(forkX,forkY+.62*scale,forkZ,1.22*scale,undefined,1.26,.96,1.12); // shaded heart under the fork
     this.leafCluster(forkX,forkY+1.95*scale,forkZ,1.72*scale,undefined,1.4,1.08,1.28);
     if(!far)this.leafCluster(forkX+bx*.72*scale,forkY+2.42*scale,forkZ+bz*.72*scale,.78*scale,undefined,1.14,.72,.98);
     // weathered tree pit: stone ring segments + soil (near trees only)
     if(!far){for(let i=0;i<6;i++){const a=i/6*Math.PI*2;
       this.texBox(x+Math.cos(a)*.92*scale,gy+.09,z+Math.sin(a)*.92*scale,.9*scale,.18,.26*scale,'concrete',-a+Math.PI/2,.6);} // r30b pit ring cast concrete, not sett pillows
     this.cyl(x,gy+.06,z,.88*scale,.94*scale,.12,this.mat('#3e3428',1),12);}
     this.contact(x,z,2.75*scale,1.15,dirA);} // r15: canopy ~7m wide, leaf cast off Low/Med — disc carries the grounding
   this.colliderCircle(x,z,.5,gy+5); }
 lamp(x:number,z:number,dx=1,dz=0){
   // Same sign-sightline guard as tree(): a road lamp at (39,51.7)
   // stood 1.3m in front of the TRUNG TÂM THƯƠNG MẠI face, pole
   // crossing the letters once the occluding tree moved. Pole is
   // thin, so clearing the sign edge by 1.6m is enough.
   for(let guard=0;guard<4;guard++){
     const hit=this.signSpots.find(sp=>Math.abs(x-sp.x)<sp.w/2+1.6&&Math.abs(z-sp.z)<7);
     if(!hit)break;
     x=hit.x+(x>=hit.x?1:-1)*(hit.w/2+1.6);}
   [x,z]=this.clearBuildingSpot(x,z);this.propSpots.push({x,z}); // r36b: pole never inside a lot
   // r36b: the arm always pointed +x, so lamps on the east/north side
   // of a street lit the facade/sidewalk behind them and the pool sat
   // offset from the carriageway. (dx,dz) is the arm direction —
   // road() passes toward the road centre; head + pool follow it.
   const dl=Math.hypot(dx,dz);if(!Number.isFinite(dl)||dl<.01){dx=1;dz=0;}else{dx/=dl;dz/=dl;}
   const gy=propBaseY(x,z);this.cyl(x,gy+.3,z,.3,.38,.6,this.mat('#4a5157',.6,.5),7);
   this.cyl(x,gy+2.9,z,.08,.12,5.2,this.mat('#30383d',.42,.7),6);
   this.tube(x,gy+5.45,z,x+dx*.95,gy+5.72,z+dz*.95,.06,this.mat('#30383d',.42,.7),6);
   this.box(x+dx*1.05,gy+5.68,z+dz*1.05,.62,.13,.3,this.mat('#2d3438',.45,.6),Math.atan2(-dz,dx));
   this.sphere(x+dx*1.05,gy+5.56,z+dz*1.05,.2,this.mat('#ffd9a0',.3,0,.55),1.5,.55,1);
   if(!this.poolMatCache){if(typeof document==='undefined'){this.poolMatCache=new THREE.MeshBasicMaterial({transparent:true,opacity:0});}else{const cv=document.createElement('canvas');cv.width=cv.height=128;
     const c=cv.getContext('2d')!;const g=c.createRadialGradient(64,64,4,64,64,64);
     g.addColorStop(0,'rgba(255,196,128,.62)');g.addColorStop(.55,'rgba(255,186,116,.3)'); // r4: pools were faint dots in the 1080p Low night shot
     g.addColorStop(1,'rgba(255,180,110,0)');c.fillStyle=g;c.fillRect(0,0,128,128);
     this.poolMatCache=new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(cv),vertexColors:true,
       transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-3,
       opacity:this.lampGlowApplied>=0?this.lampGlowApplied:1});}}
   // r22: sync BOTH opacity and the r4 visible gate at creation. A pool
   // material first built during streaming after a daytime
   // setLampGlow(0) kept visible=true at opacity 0, and the .02
   // threshold in setLampGlow blocked re-applying the gate.
   {const pm=this.poolMatCache as THREE.MeshBasicMaterial;
    const gv=this.lampGlowApplied>=0?this.lampGlowApplied:1;
    pm.opacity=gv;pm.visible=gv>.02;}
   const pool=this.unitPlane.clone();pool.scale(9.4,7.9,1);pool.rotateX(-Math.PI/2);
   // r4 district identity at night, zero extra draw: pool tint rides the
   // vertex colour (centre LED cool, old-town sodium, beach teal-white,
   // port industrial orange, rural dim warm, pass cool). r36b: the
   // ellipse long axis runs along the street (perpendicular to the
   // arm) instead of a hash rotation that threw pools across facades.
   const tint:Record<string,[number,number,number]>={'Trung Tâm Ánh Dương':[.78,.88,1],
     'Phố Cũ Vĩnh An':[1,.8,.52],'Vịnh Lam':[.72,.95,.95],'Đèo Hải Vân':[.82,.9,1],
     'Cảng Đông Thành':[1,.72,.46],'Ngoại Ô An Bình':[.78,.68,.51]};
   const tc=tint[districtAt(x,z).name]??[1,.88,.7];
   const pc=new Uint8Array(pool.attributes.position.count*3);
   for(let i=0;i<pool.attributes.position.count;i++){pc[i*3]=tc[0]*255;pc[i*3+1]=tc[1]*255;pc[i*3+2]=tc[2]*255;}
   pool.setAttribute('color',new THREE.BufferAttribute(pc,3,true));
   const prot=Math.atan2(-dx,-dz); // long axis perpendicular to arm = along street
   this.addGeo(pool,this.poolMatCache,x+dx*1.05,gy+.075,z+dz*1.05,0,prot,0,1,1,1,false); // warm pool under head, night read
   this.colliderCircle(x,z,.34,gy+5.6);}
 bench(x:number,z:number,ry=0){const gy=propBaseY(x,z);
   const c=Math.cos(ry),s=Math.sin(ry),L=(lx:number,lz:number)=>[x+lx*c+lz*s,z-lx*s+lz*c] as const;
   for(let i=0;i<3;i++){const [bx,bz]=L(0,-.3+i*.3);this.texBox(bx,gy+.52,bz,2.4,.09,.23,'wood',ry,.6);}
   for(let i=0;i<2;i++){const [bx,bz]=L(0,-.54-i*.05);this.texBox(bx,gy+.84+i*.33,bz,2.4,.21,.08,'wood',ry,.6);}
   for(const dx of[-1.04,1.04]){const [bx,bz]=L(dx,0);
     this.box(bx,gy+.26,bz,.11,.52,.64,this.mat('#2f363c',.5,.55),ry);
     const [ax,az]=L(dx,.14);this.box(ax,gy+.7,az,.11,.08,.88,this.mat('#2f363c',.5,.55),ry);
     const [px2,pz2]=L(dx,-.5);this.box(px2,gy+.78,pz2,.11,.62,.1,this.mat('#2f363c',.5,.55),ry);
     for(const dz of[-.3,.3]){const [fx,fz]=L(dx,dz);this.cyl(fx,gy+.04,fz,.11,.13,.08,this.mat('#2f363c',.55,.5),7);}}
   this.contact(x,z,1.45,.55,ry,.058,gy);
   this.colliderSegs(x,z,c,-s,1.21,.58,gy+1.2);}
 stall(x:number,z:number,label:string,color='#9a5a48'){const gy=propBaseY(x,z);
   this.texBox(x,gy+.55,z,3.6,1.1,1.7,'wood',0,.72);
   this.box(x,gy+.18,z+.88,3.6,.36,.1,this.mat('#4e3d2c',.92)); // scuffed kick board
   this.texBox(x,gy+1.16,z,3.85,.11,1.95,'wood',0,.85);
   for(const dx of[-1.65,1.65])for(const dz of[-.75,.75])this.cyl(x+dx,gy+1.55,z+dz,.055,.065,3.1,this.mat('#54402e',.85),6);
   this.addGeo(this.uvScale(this.unitBox.clone(),1.9,1.2),this.umbrellaMat(color),x,gy+3.18,z,.2,0,0,4.25,.08,2.7); // sloped fabric awning
   this.addGeo(this.uvScale(this.unitBox.clone(),1.9,.2),this.umbrellaMat(color),x,gy+2.9,z+1.34,0,0,0,4.25,.4,.05,false); // fabric valance
   for(const sd of[-1,1])this.box(x+sd*2.1,gy+2.98,z,.05,.52,2.6,this.umbrellaMat(color),0,false); // side flaps
   this.box(x,gy+3.42,z-1.32,4.25,.16,.08,this.mat('#4e3d2c',.9),0,false); // back beam
   // produce in shallow crates: small muted fruit, piled, not toy balls
   const fruit=['#c98a4a','#7d9a5e','#b06a52','#d3b26a','#8a9a68'];
   for(let cr=0;cr<3;cr++){const cx=x-1.18+cr*1.18;
     this.box(cx,gy+1.3,z-.1,1.05,.2,1.15,this.mat('#8a6f4e',.92));
     for(let i=0;i<6;i++)this.sphere(cx-.36+(i%3)*.36,gy+1.45,z-.3+((i/3)|0)*.52,.125,
       this.mat(fruit[(cr+i)%fruit.length],.82),1,.88,1,1);
     for(let i=0;i<3;i++)this.sphere(cx-.24+i*.24,gy+1.62,z-.05,.115,
       this.mat(fruit[(cr+i+2)%fruit.length],.82),1,.88,1,1);}
   this.box(x+2.05,gy+.4,z+.5,.8,.8,.8,this.mat('#8a6f4e',.9),.4);this.cyl(x-2.05,gy+.45,z+.4,.34,.3,.9,this.mat('#4a6274',.62,.3),9);
   this.contact(x,z,2.3,.72,0,.058,gy);
   for(const sd of[-1,1])this.tube(x+sd*1.4,gy+2.86,z+1.3,x+sd*1.4,gy+2.62,z+1.46,.025,this.mat('#3e4548',.5,.6),4);
   this.sign(label,x,gy+2.34,z+1.48,3.4,0,color);this.collider(x,z,1.9,1,gy+3.2);
   this.collider(x+2.05,z+.5,.46,.46,gy+.85);this.colliderCircle(x-2.05,z+.4,.36,gy+.95);}
 // ---- shared street / yard props (all merged geometry) ----
 crateStack(x:number,z:number,n=3,ry=0){const gy=propBaseY(x,z);
   for(let i=0;i<n;i++){const cx=x+(i%2)*.98-.46,cy=gy+.44+Math.floor(i/2)*.9,cz=z+((i*7)%3-1)*.16,a=ry+i*.24;
     const c=Math.cos(a),sn=Math.sin(a);
     const L=(lx:number,lz:number)=>[cx+lx*c+lz*sn,cz-lx*sn+lz*c] as const;
     this.box(cx,cy,cz,.8,.8,.8,this.mat('#33291e',.97),a); // shadowed interior
     for(const dx of[-.42,.42])for(const dz of[-.42,.42]){const [px2,pz2]=L(dx,dz);
       this.box(px2,cy,pz2,.1,.9,.1,this.mat('#54402e',.9),a);} // corner posts
     for(const sd of[-1,1]){
       const [fx,fz]=L(0,sd*.43);this.texBox(fx,cy+.1,fz,.9,.62,.05,'wood',a);
       const [sx2,sz2]=L(sd*.43,0);this.texBox(sx2,cy+.1,sz2,.05,.62,.9,'wood',a);}
     this.box(cx,cy+.46,cz,.94,.07,.94,this.mat('#65503a',.9),a); // top rim
     if(i===n-1)this.leafCluster(cx,cy+.58,cz,.34,undefined,1.15,.4,1.05);} // produce peeking out
   this.contact(x,z,1.3,1,0,.058,gy);
   this.colliderSegs(x,z,Math.cos(ry),-Math.sin(ry),.95,.62,gy+2);}
 // Beach cooler (r12b): the old plain .6x.48x.4 box in saturated blue
 // read as a toy cube scattered on the sand/sea edge. Lid lip, strap and
 // carry handle + sun-faded colours make it read as a cooler at distance.
 cooler(x:number,z:number,ry:number,color:string){
   const c=Math.cos(ry),sn=Math.sin(ry);
   const L=(lx:number,lz:number)=>[x+lx*c+lz*sn,z-lx*sn+lz*c] as const;
   this.box(x,.21,z,.58,.42,.38,this.mat(color,.72),ry); // body, sunk into sand
   this.box(x,.455,z,.63,.09,.43,this.mat('#d8d2c0',.62),ry); // pale lid lip
   this.box(x,.51,z,.1,.035,.44,this.mat('#4c4238',.85),ry,false); // lid strap
   const [ax,az]=L(-.24,0),[bx2,bz2]=L(.24,0);
   this.tube(ax,.47,az,x,.68,z,.022,this.mat('#5d5344',.8),4); // carry handle
   this.tube(x,.68,z,bx2,.47,bz2,.022,this.mat('#5d5344',.8),4);}
 barrel(x:number,z:number,color='#4a6274'){const gy=propBaseY(x,z);
   this.cyl(x,gy+.46,z,.33,.33,.92,this.mat(color,.55,.35),10);
   this.cyl(x,gy+.72,z,.345,.345,.07,this.mat('#2d3438',.5,.5),10);this.cyl(x,gy+.22,z,.345,.345,.07,this.mat('#2d3438',.5,.5),10);
   this.contact(x,z,.55,1,0,.058,gy); // prop tier never casts: without contact it read as floating
   this.colliderCircle(x,z,.37,gy+.95);}
 trafficCone(x:number,z:number){const gy=groundHeight(x,z);
   this.box(x,gy+.035,z,.5,.07,.5,this.mat('#3a3733',.9));this.cone(x,gy+.4,z,.25,.74,this.mat('#9a5a3c',.84));
   this.cyl(x,gy+.44,z,.155,.185,.15,this.mat('#c4bda6',.8),8);
   this.cyl(x,gy+.1,z,.24,.27,.09,this.mat('#7d4a32',.88),8); // scuffed base collar
   this.colliderCircle(x,z,.27,gy+.8);}
 signpost(x:number,z:number,boards:[string,string][],ry=0){const gy=groundHeight(x,z);
   this.cyl(x,gy+1.5,z,.06,.08,3,this.mat('#4a4238',.7,.3),7);
   boards.forEach(([txt,bg],i)=>{const a=ry+(i%2?.5:-.35);
     this.sign(txt,x+Math.sin(a)*1.05,gy+2.72-i*.62,z+Math.cos(a)*1.05,2.1,a,bg);});
   this.collider(x,z,.2,.2,gy+3);}
 fenceRun(x1:number,z1:number,x2:number,z2:number,style:'wood'|'bamboo'|'rail'='wood'){
   const len=Math.hypot(x2-x1,z2-z1),n=Math.max(1,Math.round(len/(style==='rail'?3.4:2.6))),a=Math.atan2(x2-x1,z2-z1);
   const postMat=this.mat(style==='bamboo'?'#a08a58':'#6b4a32',.9);
   for(let i=0;i<=n;i++){const t=i/n,x=x1+(x2-x1)*t,z=z1+(z2-z1)*t,gy=groundHeight(x,z);
     this.cyl(x,gy+.55,z,style==='bamboo'?.05:.07,style==='bamboo'?.05:.08,1.1,postMat,6);}
   for(const hy of[.42,.88])for(let i=0;i<n;i++){const t0=i/n,t1=(i+1)/n;
     const ax=x1+(x2-x1)*t0,az=z1+(z2-z1)*t0,bx=x1+(x2-x1)*t1,bz=z1+(z2-z1)*t1;
     this.tube(ax,groundHeight(ax,az)+hy,az,bx,groundHeight(bx,bz)+hy,bz,style==='rail'?.045:.055,postMat,6);}
   if(style==='wood')for(let i=0;i<n*2;i++){const t=(i+.5)/(n*2),x=x1+(x2-x1)*t,z=z1+(z2-z1)*t;
     this.box(x,groundHeight(x,z)+.55,z,.1,1.05,.3,this.mat(i%2?'#7a5a3c':'#8a6a4e',.9),a);}
   const fgy=Math.max(groundHeight(x1,z1),groundHeight(x2,z2));
   this.colliderSegs((x1+x2)/2,(z1+z2)/2,(x2-x1)/len,(z2-z1)/len,len/2,.3,fgy+1.15);}
 bike(x:number,z:number,ry=0,color='#4a6274'){
   // r39b: gy was bare terrain — wheels (torus bottom gy-.035) sank
   // through road/plaza slabs and half through the boardwalk deck.
   // Lift onto the registered floor, capped: a shop-step surface
   // rect can cover a pavement-parked bike centre (.35 in old town)
   // and must not levitate it. +.035 seats the tyre on the floor.
   const gy=groundHeight(x,z)+Math.min(.12,Math.max(0,propBaseY(x,z)-groundHeight(x,z)))+.035,c=Math.cos(ry),s=Math.sin(ry);
   const L=(lx:number,ly:number,lz:number)=>[x+lx*c+lz*s,gy+ly,z-lx*s+lz*c] as const;
   const frame=this.mat(color,.4,.55),dark=this.mat('#22262a',.6,.4);
   for(const lz of[-.62,.62]){const [wx,wy,wz]=L(0,.34,lz);
     const g=new THREE.TorusGeometry(.34,.035,4,9);this.addGeo(g,dark,wx,wy,wz,0,ry+Math.PI/2,0);
     for(let i=0;i<2;i++){const a=i*Math.PI/2+.4,[ax,ay,az]=L(0,.34+Math.sin(a)*.32,lz+Math.cos(a)*.32),
       [bx,by,bz]=L(0,.34-Math.sin(a)*.32,lz-Math.cos(a)*.32);this.tube(ax,ay,az,bx,by,bz,.012,this.mat('#9aa0a3',.4,.7),4);}}
   const tube=(a:[number,number,number],b:[number,number,number],r=.035,m=frame)=>{const p=L(...a),q=L(...b);this.tube(p[0],p[1],p[2],q[0],q[1],q[2],r,m,5);};
   tube([0,.34,-.62],[0,.92,-.18]);tube([0,.92,-.18],[0,.55,.08]);tube([0,.55,.08],[0,.34,-.62]);
   tube([0,.55,.08],[0,1.02,.5]);tube([0,1.02,.5],[0,.34,.62]);tube([0,.92,-.18],[0,1.0,-.28],.03,dark);
   const [sx,sy,sz]=L(0,1.04,-.3);this.box(sx,sy,sz,.3,.08,.42,dark,ry); // saddle
   const [hx,hy,hz]=L(0,1.06,.52);this.box(hx,hy,hz,.58,.05,.07,dark,ry); // handlebar
   const [kx,ky,kz]=L(0,.78,.68);this.box(kx,ky,kz,.52,.4,.34,this.mat('#a07a52',.85),ry); // front basket
   const [rx2,ry2,rz2]=L(0,.72,-.72);this.box(rx2,ry2,rz2,.44,.06,.5,this.mat('#6f7578',.45,.6),ry); // rear rack
   this.colliderSegs(x,z,s,c,.92,.42,gy+1.1);}
 scooter(x:number,z:number,ry=0,color='#9a5a48'){
   // r39b: same floor lift as bike() (capped); the rest-stop scooter
   // sat .74m under the parking-pad surface. Contact follows gy.
   const gy=groundHeight(x,z)+Math.min(.12,Math.max(0,propBaseY(x,z)-groundHeight(x,z))),c=Math.cos(ry),s=Math.sin(ry);
   const lean=.055,L=(lx:number,ly:number,lz:number)=>[x+(lx+ly*lean)*c+lz*s,gy+ly,z-(lx+ly*lean)*s+lz*c] as const;
   const body=this.mat(color,.34,.28),dark=this.mat('#22262a',.72,.25),chrome=this.mat('#b9bfc2',.32,.75);
   for(const lz of[-.64,.64]){const [wx,wy,wz]=L(0,.3,lz);
     this.addGeo(new THREE.TorusGeometry(.235,.075,6,11),dark,wx,wy,wz,0,ry+Math.PI/2,0); // tyre
     this.addGeo(new THREE.CylinderGeometry(.15,.15,.09,8),this.mat('#6f7578',.42,.6),wx,wy,wz,0,ry,Math.PI/2);
     this.addGeo(new THREE.CylinderGeometry(.05,.05,.13,8),chrome,wx,wy,wz,0,ry,Math.PI/2);
     const [mx,my,mz]=L(0,.34,lz); // mudguard arc
     this.addGeo(new THREE.TorusGeometry(.33,.045,4,8,2.1),body,mx,my,mz,0,ry+Math.PI/2,.55);}
   let p=L(0,.56,-.38);this.sphere(p[0],p[1],p[2],.5,body,.56,.62,1.15,1);      // rear cowl
   p=L(0,.44,-.05);this.box(p[0],p[1],p[2],.42,.34,.8,body,ry);                  // spine
   p=L(0,.9,-.42);this.box(p[0],p[1],p[2],.46,.16,.92,dark,ry);                  // seat
   p=L(0,.99,-.42);this.box(p[0],p[1],p[2],.4,.03,.8,this.mat('#33383e',.8),ry);
   p=L(0,.4,.26);this.box(p[0],p[1],p[2],.44,.1,.6,dark,ry);                     // floorboard
   p=L(0,.82,.6);{const g=new THREE.CylinderGeometry(.34,.38,.92,9,1,true,-.72,1.44); // r52a .84m shield read as a tan barrel from behind
     g.rotateY(ry);g.translate(p[0],p[1],p[2]);this.pushGeo(g,body,p[0],p[2],true);} // curved leg shield
   p=L(0,1.24,.52);this.box(p[0],p[1],p[2],.3,.24,.2,body,ry);                   // headset
   const hb1=L(-.34,1.36,.48),hb2=L(0,1.3,.52),hb3=L(.34,1.36,.48);
   this.tube(hb1[0],hb1[1],hb1[2],hb2[0],hb2[1],hb2[2],.028,chrome,6);
   this.tube(hb2[0],hb2[1],hb2[2],hb3[0],hb3[1],hb3[2],.028,chrome,6);
   for(const dx of[-.38,.38]){p=L(dx,1.37,.47);this.box(p[0],p[1],p[2],.13,.055,.07,dark,ry);} // grips
   p=L(0,1.14,.74);this.cyl(p[0],p[1],p[2],.105,.12,.13,chrome,9,Math.PI/2);    // headlamp housing
   p=L(0,1.14,.81);this.sphere(p[0],p[1],p[2],.09,this.mat('#ffe6b0',.22,0,.75),1,1,.55,1);
   for(const dx of[-.36,.36]){const a1=L(dx*.8,1.34,.5),a2=L(dx,1.56,.44);
     this.tube(a1[0],a1[1],a1[2],a2[0],a2[1],a2[2],.016,chrome,5);
     p=L(dx,1.6,.43);this.box(p[0],p[1],p[2],.19,.13,.04,dark,ry);
     p=L(dx,1.6,.405);this.box(p[0],p[1],p[2],.16,.1,.015,this.glassMat(1),ry);}
   const fk1=L(-.09,.78,.58),fk2=L(-.09,.3,.64),fk3=L(.09,.78,.58),fk4=L(.09,.3,.64);
   this.tube(fk1[0],fk1[1],fk1[2],fk2[0],fk2[1],fk2[2],.032,chrome,6);            // front forks
   this.tube(fk3[0],fk3[1],fk3[2],fk4[0],fk4[1],fk4[2],.032,chrome,6);
   p=L(.24,.3,-.62);this.cyl(p[0],p[1],p[2],.075,.09,.62,this.mat('#8b9094',.42,.6),10,Math.PI/2); // exhaust
   p=L(0,.98,-.98);this.box(p[0],p[1],p[2],.46,.4,.3,this.mat('#2d3438',.55,.3),ry); // top box
   p=L(0,.72,-1.02);this.box(p[0],p[1],p[2],.3,.11,.05,this.mat('#a83a32',.4,0,.5),ry); // tail light
   p=L(0,.52,-1.05);this.box(p[0],p[1],p[2],.34,.24,.03,this.mat('#e6e0d0',.6),ry);     // plate
   const st1=L(-.18,.42,-.1),st2=L(-.46,.02,-.22);
   this.tube(st1[0],st1[1],st1[2],st2[0],st2[1],st2[2],.026,dark,6);              // side stand
   this.contact(x,z,1.05,1.7,ry,.058,gy);
   this.colliderSegs(x,z,s,c,1.02,.44,gy+1.4);}
 boat(x:number,z:number,ry=0,color='#4a6274',scale=1,yBase=0){const gy=yBase+groundHeight(x,z),c=Math.cos(ry),sn=Math.sin(ry);
   const L=(lx:number,ly:number,lz:number)=>[x+(lx*c+lz*sn)*scale,gy+ly*scale,z+(-lx*sn+lz*c)*scale] as const;
   const hull=this.mat(color,.62,.12),trim=this.mat('#c9bda2',.72),dark=this.mat('#3a322a',.92);
   // Tapered plank hull from cross-sections (stern flat, bow pointed, bottom
   // narrower than gunwale, sheer rising at both ends) — not stacked boxes.
   const secs:[number,number,number,number][]=[ // z, halfWidthTop, halfWidthBottom, sheerY
     [-3.9,.82,.62,1.18],[-2.6,1.08,.8,1.02],[-.6,1.16,.86,.98],[1.4,1.06,.76,1.02],[2.9,.78,.46,1.14],[4.15,.06,.03,1.34]];
   const pos:number[]=[],idx:number[]=[];
   for(const [lz,wt,wb,sy] of secs){
     for(const [lx,ly] of [[-wt,sy],[-wb,.34],[0,.16],[wb,.34],[wt,sy]] as [number,number][]){
       const p=L(lx,ly,lz);pos.push(p[0],p[1],p[2]);}}
   for(let i=0;i<secs.length-1;i++)for(let j=0;j<4;j++){
     const a=i*5+j,b=a+5;idx.push(a,b,a+1,b,b+1,a+1);}
   {const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setIndex(idx);
    g.computeVertexNormals();this.pushGeo(g,hull,x,z,true);}
   // stern transom + dark interior floor + bench seats
   let p=L(0,.78,-3.92);this.box(p[0],p[1],p[2],1.66*scale,.86*scale,.12*scale,hull,ry);
   p=L(0,.52,-.2);this.box(p[0],p[1],p[2],1.55*scale,.08*scale,6.6*scale,dark,ry);
   for(const lz of[-2.4,-.3,1.7]){p=L(0,.86,lz);this.box(p[0],p[1],p[2],1.85*scale,.09*scale,.46*scale,this.mat('#8a6a4e',.88),ry);
     for(const sd of[-1,1]){const q=L(sd*.78,.62,lz);this.box(q[0],q[1],q[2],.1*scale,.42*scale,.4*scale,dark,ry);}}
   // gunwale rails following the sheer + plank stripes + rubbing strake
   for(const sd of[-1,1]){
     for(let i=0;i<secs.length-1;i++){
       const a=L(sd*secs[i][1],secs[i][3]+.03,secs[i][0]),b=L(sd*secs[i+1][1],secs[i+1][3]+.03,secs[i+1][0]);
       this.tube(a[0],a[1],a[2],b[0],b[1],b[2],.055*scale,trim,5);
       const a2=L(sd*(secs[i][1]*.97+.02),secs[i][3]-.34,secs[i][0]),b2=L(sd*(secs[i+1][1]*.97+.02),secs[i+1][3]-.34,secs[i+1][0]);
       this.tube(a2[0],a2[1],a2[2],b2[0],b2[1],b2[2],.028*scale,this.mat('#2e3438',.75),4);}}
   p=L(0,2.5,.4);this.cyl(p[0],p[1],p[2],.07*scale,.09*scale,3.6*scale,this.mat('#6b4a32',.85),7); // mast
   const top=L(0,4.25,.4),bow=L(0,1.4,4.05),stern=L(0,1.3,-3.8);
   this.tube(top[0],top[1],top[2],bow[0],bow[1],bow[2],.022*scale,this.mat('#3a3f44',.7),5);
   this.tube(top[0],top[1],top[2],stern[0],stern[1],stern[2],.022*scale,this.mat('#3a3f44',.7),5);
   p=L(0,1.42,-1.1);{const g=new THREE.CylinderGeometry(.16*scale,.16*scale,2.5*scale,8);g.rotateX(Math.PI/2);g.rotateY(ry);
     g.translate(p[0],p[1],p[2]);this.pushGeo(g,this.mat('#c9bda2',.92),p[0],p[2]);} // furled sail
   p=L(-.42,1.12,-3.1);this.box(p[0],p[1],p[2],.66*scale,.52*scale,.66*scale,this.mat('#a07a52',.88),ry+.3);
   p=L(.48,1.02,2.5);this.addGeo(new THREE.TorusGeometry(.28*scale,.085*scale,4,10),this.mat('#b3925a',.95),p[0],p[1],p[2],Math.PI/2,0,0);
   p=L(.72,1.8,-3.8);this.lantern(p[0],p[1],p[2],'#b98f56',.85*scale);
   this.contact(x,z,2.1*scale,2.1,ry,.05,gy+.02);
   if(yBase<=.05)this.colliderSegs(x,z,sn,c,3.6*scale,1.25*scale,gy+1.6*scale);}
 // Conforming ribbon (road / sidewalk / stream): segmented so it follows groundHeight
 // and each <=42m piece buckets into its own chunk for streaming.
 ribbon(x1:number,z1:number,x2:number,z2:number,width:number,mat:THREE.Material,yOff:number,uvScale=9,uRepeat?:number,surf?:boolean){
   const dx=x2-x1,dz=z2-z1,len=Math.hypot(dx,dz),a=Math.atan2(dx,dz),pieces=Math.max(1,Math.ceil(len/48));
   if(surf)this.surfSeg('path',x1,z1,x2,z2,width/2,yOff);
   for(let p=0;p<pieces;p++){const t0=p/pieces,t1=(p+1)/pieces,segLen=len/pieces;
     const cx=x1+dx*(t0+t1)/2,cz=z1+dz*(t0+t1)/2;
     // Terrain only moves near the pass: flat pieces get 2 segments (macro tint
     // gradient), sloped pieces conform every ~5m (narrow lines every ~9m).
     const hRange=Math.max(groundHeight(x1+dx*t0,z1+dz*t0),groundHeight(cx,cz),groundHeight(x1+dx*t1,z1+dz*t1))
       -Math.min(groundHeight(x1+dx*t0,z1+dz*t0),groundHeight(cx,cz),groundHeight(x1+dx*t1,z1+dz*t1));
     const flat=hRange<.04,segs=flat?1:Math.max(2,Math.ceil(segLen/(width<1?10:4.2)));
     const wSegs=flat?1:width>6?4:width>2.5?2:1; // cross-slope conform: no centreline dip for terrain/disc to poke through
     const g=new THREE.PlaneGeometry(width,segLen,wSegs,segs);g.rotateX(-Math.PI/2);g.rotateY(a);
     const pos=g.attributes.position as THREE.BufferAttribute;
     for(let i=0;i<pos.count;i++){const wx=cx+pos.getX(i),wz=cz+pos.getZ(i);
       pos.setXYZ(i,wx,groundHeight(wx,wz)+yOff,wz);}
     if(!flat)g.computeVertexNormals(); // flat: plane normal is already +Y
     this.uvScale(g,uRepeat??width/uvScale,segLen/uvScale);this.macroColor(g);
     this.pushGeo(g,mat,cx,cz,false);} }
 road(x1:number,z1:number,x2:number,z2:number,width=11,sidewalk=true,ext0=0,ext1=0){
   // r39b: square ribbon caps left a triangular dirt wedge on the
   // outside of every path bend and a coplanar overlap wedge inside
   // it (z-fight shimmer, same texture different UV). Interior path
   // joints now extend each ribbon past the vertex (visual only —
   // surf capsules already have round caps), and each segment gets
   // a 0/2.2/4.4mm height stagger so overlapping ribbons at joints
   // and crossings never sit exactly coplanar. Tri/draw unchanged.
   const eps=(this.roadSegs.length%3)*.0022;
   this.roadSegs.push({x1,z1,x2,z2,hw:width/2}); // r36b: prop-shift carriageway check
   const dx=x2-x1,dz=z2-z1,len=Math.hypot(dx,dz),a=Math.atan2(dx,dz);
   const ux=len?dx/len:0,uz=len?dz/len:0;
   const ex1=x1-ux*ext0,ez1=z1-uz*ext0,ex2=x2+ux*ext1,ez2=z2+uz*ext1;
   if(sidewalk){this.ribbon(ex1,ez1,ex2,ez2,width+4.6,this.groundMat('pavement'),.015+eps,GROUND_TILE.pavement);
     this.surfSeg('sidewalk',x1,z1,x2,z2,(width+4.6)/2,.015);}
   this.ribbon(ex1,ez1,ex2,ez2,width,this.groundMat('road'),.045+eps,GROUND_TILE.road);
   this.surfSeg('road',x1,z1,x2,z2,width/2,.045);
   {const px0=Math.cos(a),pz0=-Math.sin(a); // dark gutter channels + concrete sidewalk inner band
    for(const side of[-1,1]){
      if(sidewalk)this.ribbon(x1+px0*side*(width/2-.26),z1+pz0*side*(width/2-.26),
        x2+px0*side*(width/2-.26),z2+pz0*side*(width/2-.26),.52,this.mat('#454a4d',.94),.06+eps,9);
      if(sidewalk){this.ribbon(x1+px0*side*(width/2+1.55),z1+pz0*side*(width/2+1.55),
        x2+px0*side*(width/2+1.55),z2+pz0*side*(width/2+1.55),1.15,this.groundMat('concrete'),.028+eps,GROUND_TILE.concrete);
        this.surfSeg('sidewalk-band',x1+px0*side*(width/2+1.55),z1+pz0*side*(width/2+1.55),
          x2+px0*side*(width/2+1.55),z2+pz0*side*(width/2+1.55),.575,.028);}}}
   // edge lines + centre dashes, each seated on the terrain
   const px=Math.cos(a),pz=-Math.sin(a);
   for(const side of[-1,1])this.ribbon(x1+px*side*(width/2-.72),z1+pz*side*(width/2-.72),
     x2+px*side*(width/2-.72),z2+pz*side*(width/2-.72),.12,this.mat('#a39a82',.85),.065+eps,9);
   if(sidewalk){ // raised curb strips + drain grates along both gutters
     for(const side of[-1,1]){this.ribbon(x1+px*side*(width/2+.17),z1+pz*side*(width/2+.17),
       x2+px*side*(width/2+.17),z2+pz*side*(width/2+.17),.34,this.groundMat('concrete'),.1+eps,GROUND_TILE.concrete);
       this.surfSeg('curb',x1+px*side*(width/2+.17),z1+pz*side*(width/2+.17),
         x2+px*side*(width/2+.17),z2+pz*side*(width/2+.17),.17,.1);}
     const dn=Math.floor(len/21);
     for(let i=0;i<dn;i++){const t=(i+.5)/dn,side=i%2?1:-1;
       const gx=x1+dx*t+px*side*(width/2-.28),gz=z1+dz*t+pz*side*(width/2-.28);
       this.box(gx,groundHeight(gx,gz)+.075,gz,.62,.05,1.05,this.mat('#2e3438',.6,.5),a,false);
       for(let dk=-1;dk<=1;dk++)this.box(gx+Math.sin(a)*dk*.3,groundHeight(gx,gz)+.105,gz+Math.cos(a)*dk*.3,
         .5,.03,.09,this.mat('#15181a',.8),a,false);}} // drain slots
   {const steps=Math.floor(len/6),pos:number[]=[],col:number[]=[],idx:number[]=[];
    const sa=Math.sin(a),ca=Math.cos(a);let vi=0;
    for(let i=0;i<steps;i++){if(i%8===5)continue; // worn-away dash
      const t=(i+.5)/steps,x=x1+dx*t,z=z1+dz*t;
      const tone=i%3?[176,168,146]:[152,145,124];
      for(const [lx,lz] of [[-.13,-1.1],[.13,-1.1],[.13,1.1],[-.13,1.1]] as [number,number][]){
        const wx=x+lx*ca+lz*sa,wz=z-lx*sa+lz*ca;
        pos.push(wx,groundHeight(wx,wz)+.07+eps,wz);col.push(tone[0],tone[1],tone[2]);}
      idx.push(vi,vi+1,vi+2,vi,vi+2,vi+3);vi+=4;}
    if(vi){const g=new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
      const nor=new Int8Array(vi*3);for(let i=0;i<vi;i++)nor[i*3+1]=127;
      g.setAttribute('normal',new THREE.BufferAttribute(nor,3,true));
      g.setAttribute('color',new THREE.BufferAttribute(new Uint8Array(col),3,true));
      g.setIndex(idx);this.pushGeo(g,this.leafMat(),(x1+x2)/2,(z1+z2)/2,false);}}
   for(const side of[-1,1]){const ox=px*side*(width/2+1.8),oz=pz*side*(width/2+1.8),n=Math.floor(len/26);
     for(let i=0;i<n;i++){const t=(i+.5)/n;
       if((i+(side>0?1:0))%2===0)this.lamp(x1+dx*t+ox,z1+dz*t+oz,-ox,-oz); // r36b arm over the carriageway
       if(i%3===1){const tx=x1+dx*t-ox*.94,tz=z1+dz*t-oz*.94;
         if(Math.hypot(tx+58,tz+238)>32)this.tree(tx,tz,Math.abs(z1)>140&&z1>0,.82);}}} } // no road tree in the tunnel mouth
 groundPlane(x:number,z:number,w:number,d:number,kind:string,ry=0,y=.06){
   const tile=GROUND_TILE[kind]||8;
   // r39b: the one sloped groundPlane (rest-stop pad, 30x9m, terrain
   // range 3.78m) was a flat sheet at centre height: buried mid-pad,
   // floating wedges at both ends, bay lines + scooter sunk through
   // it. Sloped planes now conform per-vertex and register strip
   // surfaces along local x so feet follow the same slope; flat
   // planes keep the single quad + rect surface. The hash epsilon
   // breaks coplanar z-fight where same-height patches overlap
   // (port yard repair patches / lane paint crossings).
   const eps=(Math.abs(Math.sin(x*12.9898+z*78.233)*43758.5453)%1)*.0048;
   const c=Math.cos(ry),sn=Math.sin(ry);let lo=1e9,hi=-1e9;
   for(const [lx,lz] of [[-w/2,-d/2],[w/2,-d/2],[-w/2,d/2],[w/2,d/2],[0,0]] as const){
     const hh=groundHeight(x+lx*c+lz*sn,z-lx*sn+lz*c);lo=Math.min(lo,hh);hi=Math.max(hi,hh);}
   const sloped=hi-lo>.04;
   if(y>=.03){
     if(!sloped)this.surfRect('ground-'+kind,x,z,w/2,d/2,groundHeight(x,z)+y,
       !['rice','ripe','woven'].includes(kind),ry);
     else{const strips=Math.max(2,Math.ceil(w/5));
       for(let i=0;i<strips;i++){const lx=-w/2+w*(i+.5)/strips;
         const sx2=x+lx*c,sz2=z-lx*sn;
         this.surfRect('ground-'+kind,sx2,sz2,w/strips/2,d/2,groundHeight(sx2,sz2)+y,
           !['rice','ripe','woven'].includes(kind),ry);}}}
   const featherSand=kind==='sand'&&w>=14&&!sloped; // r54c trampled-sand rectangles printed ruler edges over promenade/road
   const segX=sloped?Math.max(2,Math.ceil(w/5)):featherSand?6:1,segZ=sloped?Math.max(1,Math.ceil(d/4.5)):featherSand?2:1;
   const g=this.uvScale(new THREE.PlaneGeometry(w,d,segX,segZ),w/tile,d/tile);
   g.rotateX(-Math.PI/2);if(ry)g.rotateY(ry);
   if(sloped){const pos=g.attributes.position as THREE.BufferAttribute;
     for(let i=0;i<pos.count;i++){const wx=x+pos.getX(i),wz=z+pos.getZ(i);
       pos.setXYZ(i,pos.getX(i),groundHeight(wx,wz)+y+eps-groundHeight(x,z),pos.getZ(i));}
     g.computeVertexNormals();}
   this.macroColor(g,x,z);
   if(featherSand){ // edge vertices cool/darken toward the paving tone so
     // the patch dies into its surround instead of ending on a straight cut
     const uvA=g.attributes.uv as THREE.BufferAttribute,colA=g.attributes.color as THREE.BufferAttribute;
     for(let i=0;i<uvA.count;i++){const u=uvA.getX(i)/(w/tile),v=uvA.getY(i)/(d/tile);
       const e=Math.min(u,1-u,v,1-v),f=.66+.34*Math.min(1,e/.2);
       colA.setXYZ(i,colA.getX(i)*f*.92,colA.getY(i)*f*.97,Math.min(1,colA.getZ(i)*f*1.04));}}
   this.addGeo(g,this.groundMat(kind),x,groundHeight(x,z)+(sloped?0:y+eps),z,0,0,0,1,1,1,false); }
 path(points:[number,number][],width=10,sidewalk=true){
   const ext=Math.min(3.2,(sidewalk?width+4.6:width)/2); // r39b joint overlap, see road(); capped: full-hw extension pushed ribbon piece counts over the tri cap
   for(let i=0;i<points.length-1;i++)this.road(points[i][0],points[i][1],points[i+1][0],points[i+1][1],
     width,sidewalk,i>0?ext:0,i<points.length-2?ext:0);}
 // District ground: 4 conforming quarter-discs (terrain-following, streamable, no floating slab edge)
 groundDisc(x:number,z:number,r:number,kind:string,y=.02){
   // conforming disc top (rim feather ignored: <=2cm at the edge)
   this.surfaces.push({name:'disc-'+kind,kind:'disc',x,z,hw:r,hd:r,top:0,ry:0,x2:x,z2:z,off:y,amp:0,vehicle:true});
   const tile=GROUND_TILE[kind]||8,sloped=z<-150; // only the pass disc needs dense rings
   for(let q=0;q<4;q++){const g=new THREE.RingGeometry(0,r,sloped?32:22,sloped?12:5,q*Math.PI/2,Math.PI/2);g.rotateX(-Math.PI/2);
     const pos=g.attributes.position as THREE.BufferAttribute;
     const col=new Uint8Array(pos.count*3);
     for(let i=0;i<pos.count;i++){const wx=x+pos.getX(i),wz=z+pos.getZ(i);
       // feather the rim into the terrain so the patch edge never reads as a wall
       const d=Math.hypot(pos.getX(i),pos.getZ(i))/r,feather=d>.86?1-(d-.86)/.14*.75:1;
       pos.setXYZ(i,wx,groundHeight(wx,wz)+y*feather-.012,wz);
       // macro tint: two low-frequency fields, warm/dry vs cool/damp, +-14%
       const m1=Math.sin(wx*.021+1.7)*Math.cos(wz*.017-.6)+Math.sin((wx-wz)*.008)*.7;
       const m2=Math.sin(wx*.007-2.2)*Math.cos(wz*.009+1.1);
       const m3=Math.sin(wx*.113+Math.sin(wz*.071)*2.4)*Math.sin(wz*.097+1.3)+Math.sin(wx*.31+wz*.23)*.45;
       // Gentle drift only: stronger fields printed dark oval mats on the plaza.
       const v=Math.max(.78,Math.min(1.12,.94+m1*.09+m2*.07+m3*(kind==='grass'?.15:.045))),enc=(t:number)=>Math.min(255,255*Math.pow(Math.max(0,t),1/2.2)); // r19 grass macro up: pass hill was a flat olive slab
       let vr=v*(1+m2*.035),vg=v,vb=v*(1-m1*.03);
       if(kind==='grass'&&m3>0){vr*=1+m3*.04;vb*=1-m3*.03;} // r19 dry scrub patches warm-shift, damp stay cool
       if(d>.78&&(kind==='dirt'||kind==='grass')){const f=(d-.78)/.22*.55; // rim tint drifts toward the neighbouring ground: no hard disc edge
         if(kind==='dirt'){vr*=1-f*.32;vg*=1+f*.1;vb*=1-f*.18;}else{vr*=1+f*.22;vg*=1-f*.06;vb*=1-f*.14;}}
       col[i*3]=enc(vr);col[i*3+1]=enc(vg);col[i*3+2]=enc(vb);}
     g.setAttribute('color',new THREE.BufferAttribute(col,3,true));
     if(sloped)g.computeVertexNormals();
     this.uvScale(g,2*r/tile,2*r/tile);
     const a=q*Math.PI/2+Math.PI/4;this.pushGeo(g,this.groundMat(kind),x+Math.cos(a)*r*.55,z-Math.sin(a)*r*.55,false);} }
 private ridgeMat:THREE.Material|null=null;
 // Custom ridge/mountain: asymmetric multi-peak radial mesh with spur/gully
 // modulation and vertex colours (forest -> scrub -> rock/scree by height, slope
 // noise). No cones, no flat grey pyramids. Returns surface sampler for planting.
 *ridgeSteps(x:number,z:number,r:number,h:number,seed:number,plant=14):Generator<string,void,void>{
   // One ridge (geometry + slope planting) was a 100-300ms boot slice;
   // yield on a 6ms budget inside the planting loops.
   let sliceT=performance.now();
   const rck=function*(){if(performance.now()-sliceT>6){yield 'ridge';sliceT=performance.now();}};
   if(!this.ridgeMat){
     // Smooth normals + light mottle map x vertex colour: flat shading made
     // facet fans, the dark grass map made near-black cones, and no map at
     // all made smooth green cones. The light map only adds grain/streaks.
     this.ridgeMat=patchVcSRGB(new THREE.MeshStandardMaterial({
       map:ridgeTexture(), // light canopy mottle; rock diffuse killed the forest hue (see ridgeTexture)
       normalMap:cc0Texture('rock_normal.webp'),
       normalScale:new THREE.Vector2(.2,.2), // relief only: .38 printed rock facets over the canopy
       roughnessMap:cc0Texture('rock_roughness.webp'),
       vertexColors:true,roughness:.98,envMapIntensity:.22}));
     (this.ridgeMat as THREE.MeshStandardMaterial).color.setRGB(1.02,1.12,.98);} // near-neutral: vertex colour is the albedo, no extra dark tint
   const gy=groundHeight(x,z)-3.5,seg=84,profile=[0,.04,.09,.15,.21,.28,.35,.42,.5,.57,.64,.71,.78,.85,.91,.96,1];
   const spur=(a:number,t:number)=>1+(Math.sin(a*3+seed*1.7)*.17+Math.sin(a*5-seed*2.3)*.11
     +Math.sin(a*9+seed*4.1)*.055)*(.3+.7*t);
   const surf=(a:number,rf:number)=>{const t=1-Math.pow(Math.max(rf,.001),1/.72);
     const rr=r*rf*spur(a,t)*(1+.045*Math.sin(a*17+seed*9+t*22)*t*(1-t)*3); // craggy plan-view edge, same tri count
     const px=x+Math.cos(seed*2.1)*r*.13*t+Math.cos(a)*rr;
     const pz=z+Math.sin(seed*2.1)*r*.1*t+Math.sin(a)*rr*.86;
     const py=gy+h*t*(1+(Math.sin(a*2+seed*3.3)*.11+Math.sin(a*6-seed*1.3)*.05)*t*t*(1-t*.85))
       -h*.05*Math.max(0,Math.sin(a*7+seed*5.2))*t*(1-t)*3
       +h*.05*Math.sin(a*11+seed*6.7+t*14)*t*(1-t) // craggy mid-slope relief
       +h*.028*Math.sin(a*19-seed*4.2+t*27)*t*(1-t)
       +h*.02*Math.sin(a*23-seed*2.9+t*31)*t;
     return [px,py,pz,t] as const;};
   const pos:number[]=[],col:number[]=[],idx:number[]=[],uv:number[]=[];
   const cForest=new THREE.Color('#1d3d24'),cScrub=new THREE.Color('#31543a'), // r10: richer forest/scrub
     cRock=new THREE.Color('#4c5548'),cScree=new THREE.Color('#5f5748'),cDry=new THREE.Color('#526040'),tmp=new THREE.Color();
   for(let ri=0;ri<profile.length;ri++){const t=profile[ri],rf=Math.pow(1-t,.72)*(ri===profile.length-1?.35:1);
     for(let si=0;si<=seg;si++){const a=si/seg*Math.PI*2;
       const [px,py,pz]=surf(a,Math.max(rf,.012));
       pos.push(px,py,pz);uv.push(px/21,pz/21); // 21m repeat: canopy blobs land at crown-clump scale, not noise
       const n=(Math.sin(a*7+seed*5.2)*.5+Math.sin(a*13-seed*3.1)*.36+Math.sin(t*9+seed)*.22
         +Math.sin(a*29+seed*8.3+t*23)*.3+Math.sin(a*47-seed*4.7+t*41)*.18)*.62; // mottle, tamed: was flipping whole faces to grey
       tmp.copy(cForest).lerp(cScrub,Math.min(1,Math.max(0,t*.82+n*.2))); // r10: scrub climbs higher
       if(n>.3)tmp.lerp(cDry,Math.min(.55,(n-.3)*1.2)); // dry spur faces
       const rockF=Math.min(1,Math.max(0,(t-.86+n*.1)*3.4)); // r10: bare grey crown shrinks
       tmp.lerp(n>0?cRock:cScree,rockF*.85); // bare crown only; slope pass below adds cliff rock
       // Canopy albedo lift: THREE.Color hex is linearised, so #1d3d24 is
       // only ~.047 green linear — multiplied by any map it rendered near
       // black. Forest/scrub get x~2.7 (real canopy albedo), crown rock
       // (rockF->1) is left alone so the bare top stays grey.
       tmp.multiplyScalar(1+(1-rockF)*1.7);
       // gully/spur relief shading + fine mottle: slopes stop reading as
       // smooth green cones even where no trees are planted.
       const gully=.88+.12*Math.sin(a*9+seed*4.1)+.07*Math.sin(a*23-seed*2.9+t*18);
       const shade=(.93+((Math.sin(a*23+seed*9+t*17)*.5+.5)*.16)
         +Math.sin(a*61+seed*13.7+t*57)*.045)*gully;
       col.push(tmp.r*shade,tmp.g*shade,tmp.b*shade);}}
   for(let ri=0;ri<profile.length-1;ri++)for(let si=0;si<seg;si++){
     const a2=ri*(seg+1)+si,b2=a2+seg+1;idx.push(a2,b2,a2+1,b2,b2+1,a2+1);}
   const g=new THREE.BufferGeometry();
   g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
   g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
   g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
   g.setIndex(idx);g.computeVertexNormals();
   {const nor=g.attributes.normal as THREE.BufferAttribute; // weld wrap seam normals
    for(let ri=0;ri<profile.length;ri++){const i0=ri*(seg+1),i1=i0+seg;
      const nx=(nor.getX(i0)+nor.getX(i1))/2,ny=(nor.getY(i0)+nor.getY(i1))/2,nz=(nor.getZ(i0)+nor.getZ(i1))/2;
      const nl=Math.hypot(nx,ny,nz)||1;
      nor.setXYZ(i0,nx/nl,ny/nl,nz/nl);nor.setXYZ(i1,nx/nl,ny/nl,nz/nl);}}
   {const nor=g.attributes.normal as THREE.BufferAttribute; // slope blend: cliffs read rock, benches stay forested
    const rockC=new THREE.Color('#5d6a58'),screeC=new THREE.Color('#6f6352'),cc=new THREE.Color();
    for(let i=0;i<nor.count;i++){const steep=Math.min(1,Math.max(0,(.52-nor.getY(i))*2.4));
      if(steep<=0)continue;
      cc.setRGB(col[i*3],col[i*3+1],col[i*3+2]);
      cc.lerp((i%3)?rockC:screeC,steep*.34); // Hai Van slopes stay vegetated; only true cliffs bare (mossy, not grey)
      col[i*3]=cc.r;col[i*3+1]=cc.g;col[i*3+2]=cc.b;}
    g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));}
   this.pushGeo(g,this.ridgeMat,x,z,true);
   this.colliderCircle(x,z,r*.42,gy+h); // round core only: the old AABB square corners were invisible walls across the waterfall/camp approaches
   // forest + scrub + rock planted ON the slope surface
   const rnd=seededRandom(seed*7919+13);
   for(let i=0;i<plant;i++){yield* rck();const a=rnd()*Math.PI*2,rf=.38+rnd()*.54;
     const [px,py,pz,t]=surf(a,rf);if(t>.72)continue;
     if(rnd()>.32)this.pine(px,pz,.68+rnd()*.5,py-.35);
     else this.bush(px,pz,1.1+rnd()*.9,false,py-.2);}
   for(let i=0;i<Math.round(plant*2.1);i++){yield* rck();const a=rnd()*Math.PI*2,rf=.22+rnd()*.72;
     const [px,py,pz,t]=surf(a,rf);if(t>.8)continue;
     this.leafCluster(px,py+.25,pz,.8+rnd()*1.05,undefined,1.28,.52,1.1,rnd()>.35?'pine':'leaf');} // scrub with relief, not plates glued to the slope
   for(let i=0;i<4;i++){const a=rnd()*Math.PI*2,rf=.35+rnd()*.55;
     const [px,py,pz]=surf(a,rf);this.rock(px,pz,.7+rnd()*1.5,py-.3);}
 }
 private mergeBucket(geos:THREE.BufferGeometry[]):THREE.BufferGeometry|null{
   // Fast path: pushGeo normalises attribute sets, so merge is plain array
   // concatenation + index offsetting (mergeGeometries re-validates everything
   // for 72k geometries). Any mismatch falls back to mergeGeometries.
   const first=geos[0],names=Object.keys(first.attributes);
   let totalVerts=0,totalIdx=0;
   for(const g of geos){
     if(!g.index||Object.keys(g.attributes).length!==names.length)return mergeGeometries(geos,false);
     for(const name of names){const a=g.attributes[name],fa=first.attributes[name];
       if(!a||a.itemSize!==fa.itemSize||a.array.constructor!==fa.array.constructor||a.normalized!==fa.normalized)
         return mergeGeometries(geos,false);}
     totalVerts+=g.attributes.position.count;totalIdx+=g.index.count;}
   const out=new THREE.BufferGeometry();
   const arrays=new Map<string,any>();
   for(const name of names){const fa=first.attributes[name];
     const arr=new (fa.array.constructor as any)(totalVerts*fa.itemSize);
     arrays.set(name,arr);
     out.setAttribute(name,new THREE.BufferAttribute(arr,fa.itemSize,fa.normalized));}
   const idx=totalVerts<65536?new Uint16Array(totalIdx):new Uint32Array(totalIdx);
   let voff=0,ioff=0;
   for(const g of geos){
     for(const name of names){const a=g.attributes[name];
       arrays.get(name).set(a.array,voff*a.itemSize);}
     const gi=g.index!.array;
     for(let i=0;i<gi.length;i++)idx[ioff+i]=gi[i]+voff;
     voff+=g.attributes.position.count;ioff+=gi.length;}
   out.setIndex(new THREE.BufferAttribute(idx,1));
   return out;}
 private lodMeshes:LodEntry[]=[];
 private streamCache={x:1e9,z:1e9,viewDist:-1,visible:0};
 private streamQueue:{e:LodEntry;d:number;lim:number;r:number}[]=[]; // reused: sweep runs per frame while driving
 /** Meshes eligible to show but deferred by the per-frame upload budget
  *  (r10). Game sweeps every frame while >0 so the queue drains even
  *  when the player stands still after a teleport. */
 streamPending=0;
 /** r35 GPU geometry eviction: merged-cell geometries used to stay
  *  resident for the whole session once visited (every district
  *  driven through kept its buffers on a weak iGPU). Entries far
  *  beyond view distance for a sustained period now dispose their
  *  GL buffers (CPU attribute arrays stay; three re-uploads on next
  *  render) and re-enter through the existing budgeted flip-on
  *  queue on return. Textures are NOT evicted: facade/ground/sign
  *  textures are shared across all districts, so disposing one
  *  would only buy a re-upload hitch near the player. Game enables
  *  this after worldReady so boot warmup instant sweeps never evict. */
 evictEnabled=false;
 evictStats={evicted:0,evictedTri:0,sweeps:0};
 private evictLastSweep=0;
 private chunkList:{g:THREE.Group,cx:number,cz:number}[]|null=null;
 /** Generate every lazily-created canvas texture in its own boot slice.
  *  First-use generation inside a district (1024px pavement/facade +
  *  derived normal maps, foliage/bark/fabric) was the worst boot slice
  *  in browser QA (0.56-1.8s) because it landed on top of geometry. */
 *prewarmTextureSteps():Generator<string,void,void>{
   for(const kind of Object.keys(GROUND_TILE)){this.groundMat(kind);yield 'textures';}
   for(let style=0;style<16;style++){this.facadeMat(style,style*3.1,style*1.7);yield 'textures';}
   this.sprayMat('leaf');yield 'textures';
   this.sprayMat('pine');yield 'textures';
   this.barkMat(false);yield 'textures';
   this.barkMat(true);yield 'textures';
   this.umbrellaMat(CANVAS[0]);yield 'textures';
   this.netMat('#8a8f94');yield 'textures';
   this.contact(0,-9999,1); // creates contactMat; geometry far off-map, culled
   yield 'textures';
 }
 *finishSteps():Generator<string,THREE.Group,void>{ let dropped=0;
   // Merge/emit is sliced like the rest of boot: one bucket cell merge can
   // be tens of ms, and finish() as a whole was a 0.8-1.5s menu freeze.
   let sliceT=performance.now();
   const fck=function*(){if(performance.now()-sliceT>6){yield 'finish';sliceT=performance.now();}};
   const emit=function*(self:CityBuilder,geos:THREE.BufferGeometry[],b:Bucket,x0:number,z0:number,cell:number):Generator<string,void,void>{
     const merged=self.mergeBucket(geos);
     if(!merged){dropped++;return;}
     yield* fck();
     merged.computeBoundingSphere();
     const mesh=new THREE.Mesh(merged,b.mat);mesh.castShadow=b.cast;mesh.receiveShadow=true;
     mesh.matrixAutoUpdate=false;
     mesh.visible=false; // r10: streaming owns visibility; default-true let the first sweep skip the upload queue entirely
     const dm=self.depthMats.get(b.mat);if(dm&&b.cast)mesh.customDepthMaterial=dm as THREE.MeshDepthMaterial;
     self.group.add(mesh);
     self.chunk(x0+cell/2,z0+cell/2); // keep the 120m chunk census for HUD/compat
     const entry:LodEntry={mesh,x0,z0,x1:x0+cell,z1:z0+cell,
       tier:b.tier,cast:b.cast,lod:0,
       tri:(merged.index?merged.index.count:merged.attributes.position.count)/3};
     if(b.tier===2&&merged.index&&merged.index.count>=24){
       // Sparse-index leaf LOD: keep every 2nd / 4th quad (6 indices each).
       // Vertex data is shared, only the index buffer swaps — no extra draw,
       // and the shadow pass thins with the colour pass automatically.
       const full=merged.index,src=full.array,quads=Math.floor(src.length/6);
       const sparse=(step:number)=>{
         const keep=Math.ceil(quads/step),arr=new (src.constructor as any)(keep*6);
         let o=0;for(let q=0;q<quads;q+=step){arr.set(src.subarray(q*6,q*6+6),o);o+=6;}
         return new THREE.BufferAttribute(arr.subarray(0,o),1);};
       entry.idx=[full,sparse(2),sparse(4)];}
     self.lodMeshes.push(entry);};
   for(const b of this.buckets.values()){
     // Density-adaptive cells: aim for a few thousand triangles per merged
     // mesh. Dense leaf/core buckets stay in 40-60m cells (frustum culling
     // still bites); light buckets (contact shadows, AO, emissive trim)
     // merge across whole districts into 180-240m cells instead of paying
     // one draw call per material per 120m chunk.
     let bucketTris=0;for(const g of b.geos)bucketTris+=(g.index?g.index.count:g.attributes.position.count)/3;
     const occupied=new Set<string>();
     for(let i=0;i<b.xs.length;i++)occupied.add(Math.floor(b.xs[i]/40)+','+Math.floor(b.zs[i]/40));
     const density=bucketTris/Math.max(1600,occupied.size*1600);
     // Bigger merged cells: draw calls were the CPU bottleneck (1.6k city
     // meshes); frustum culling still bites at these sizes and the shadow
     // camera only ever sees the central ~170m.
     const target=b.tier===2?19000:b.tier===3?20000:b.tier===1?26000:32000; // draw calls were the CPU bottleneck
     const raw=Math.sqrt(target/Math.max(density,1e-6));
     // Caster buckets cap at 120m cells: a 240m merged caster cell whose
     // bounding sphere touches the shadow frustum draws ALL its triangles
     // into the shadow map (the periodic shadow-frame spike). Smaller
     // caster cells let frustum culling reject most of that work.
     // Detail/leaf/prop tiers cap at 60/60/90m: streaming distance is the
     // distance to the cell RECTANGLE, so a 120-180m cell containing the
     // player read as distance 0 and kept its whole cell at full leaf
     // density / detail visibility (bench r4 centre Low: tier1 87k tri +
     // tier2 79k tri visible-flag, leaf LOD never reached half). Smaller
     // cells let the existing thresholds bite; the cell the player stands
     // in stays full-density, so foreground sharpness is unchanged.
     const maxCell=b.tier===2?60:b.tier===1?60:b.tier===3?90:120; // r30b tier0 non-cast was 240m: sparse glass/frame buckets spanned the west half (rect d=0 at An Binh) while subdivided wall cells culled at 127m -> floating window checker towers // r30b tried tier3 60m: plaza t3 35->64 meshes, port draw 147->182 — splitting cost more draw than the rect-cull saved, reverted
     let cell=maxCell;
     for(const c of[40,60,90,120,180,240])if(c>=raw){cell=Math.min(c,maxCell);break;}
     const cells=new Map<string,{idx:number[];kx:number;kz:number}>();
     for(let i=0;i<b.geos.length;i++){
       const kx=Math.floor(b.xs[i]/cell),kz=Math.floor(b.zs[i]/cell),ck=kx+','+kz;
       let arr=cells.get(ck);if(!arr){arr={idx:[],kx,kz};cells.set(ck,arr);}
       arr.idx.push(i);}
     // Tier-0 core subdivision (r5): the density-adaptive cell above uses
     // the bucket's GLOBAL average density, so clustered core buckets
     // (facade window planes, trim) landed in 240m cells holding 16k tri
     // whose rect read as 46m from the centre player — geometry 150m+
     // away, past the Low LOD, drawn every frame because neither
     // streaming (rect distance) nor frustum culling (240m bounding
     // sphere) could reject it. Dense tier-0 cells now split recursively
     // to 60m / ~8k tri so both culls bite; sparse cells keep their big
     // merge (draw calls unchanged there). Oversized geos (ground discs,
     // road ribbons, ridges: bounding radius >34m) stay in the original
     // cell rect — subdividing them by representative point would stream
     // out geometry the player is standing on.
     const triOf=(g:THREE.BufferGeometry)=>(g.index?g.index.count:g.attributes.position.count)/3;
     const emitTier0=function*(self:CityBuilder,idx:number[],x0:number,z0:number,size:number):Generator<string,void,void>{
       let tri=0;for(const i of idx)tri+=triOf(b.geos[i]);
       if(size<=60||tri<=8000){yield* emit(self,idx.map(i=>b.geos[i]),b,x0,z0,size);return;}
       const big:number[]=[],small:number[]=[];
       for(const i of idx){const g=b.geos[i];
         if(!g.boundingSphere)g.computeBoundingSphere();
         const bs=g.boundingSphere!;
         (bs.radius>34||Math.hypot(bs.center.x-b.xs[i],bs.center.z-b.zs[i])>34?big:small).push(i);}
       if(big.length)yield* emit(self,big.map(i=>b.geos[i]),b,x0,z0,size);
       if(!small.length)return;
       let smallTri=0;for(const i of small)smallTri+=triOf(b.geos[i]);
       if(smallTri<=8000){yield* emit(self,small.map(i=>b.geos[i]),b,x0,z0,size);return;}
       const half=size/2,mx=x0+half,mz=z0+half;
       const quads:number[][]=[[],[],[],[]];
       for(const i of small)quads[(b.xs[i]>=mx?1:0)+(b.zs[i]>=mz?2:0)].push(i);
       for(let q=0;q<4;q++)if(quads[q].length)
         yield* emitTier0(self,quads[q],x0+(q&1)*half,z0+(q>>1)*half,half);};
     for(const arr of cells.values()){
       if(b.tier===0)yield* emitTier0(this,arr.idx,arr.kx*cell,arr.kz*cell,cell);
       else yield* emit(this,arr.idx.map(i=>b.geos[i]),b,arr.kx*cell,arr.kz*cell,cell);
       yield* fck();}
     b.geos.forEach(g2=>g2.dispose()); }
   this.buckets.clear();
   let tris=0,meshes=0,casters=0;
   this.group.traverse(o=>{const m=o as THREE.Mesh;
     if(m.isMesh){meshes++;if(m.castShadow)casters++;
       const g=m.geometry;tris+=(g.index?g.index.count:g.attributes.position.count)/3;}});
   this.group.userData.stats={cityTris:Math.round(tris),cityMeshes:meshes,casters,droppedBuckets:dropped,
     signPages:this.signPages.length,signCells:this.signCells.size,sharedMats:this.sharedMats.size,
     leafQuads:this.stats.leafQuads,leafClusters:this.stats.leafClusters,fronds:this.stats.fronds,
     lodMeshes:this.lodMeshes.length,
     detailMeshes:this.lodMeshes.filter(e=>e.tier===1).length,
     propMeshes:this.lodMeshes.filter(e=>e.tier===3).length,
     leafLodMeshes:this.lodMeshes.filter(e=>e.idx).length};
   // Build-time caches are dead weight after finish: proxy materials, unit
   // geometry clones and trig tables would otherwise sit in the heap forever.
   // (Real materials/geometries stay alive through the meshes referencing them.)
   this.mats.clear();this.facadeMats.clear();this.groundMats.clear();this.sharedMats.clear();
   this.dsMats.clear();this.netMats.clear();this.umbrellaMats.clear();this.barkMats.clear();
   this.foliageMats.clear();this.depthMats.clear();this.signCells.clear();
   this.icoCache.clear();this.cylCache.clear();this.icoJitCache.clear();this.tubeTrig.clear();
   this.streamCache.viewDist=-1;
   this.chunkList=[...this.chunks].map(([k,g])=>{const [cx,cz]=k.split(',').map(Number);return{g,cx,cz};});
   // Initial cull around spawn at Low-equivalent distance: the menu's
   // first frames (and shader pre-compile) must not see the whole map
   // visible-flagged before Game's first streaming sweep.
   this.updateStreaming(0,40,118);
   return this.group; }
 finish(){const it=this.finishSteps();let r=it.next();while(!r.done)r=it.next();return r.value;}
 /** True when an eviction sweep is due (Game keeps sweeping while
  *  stationary so far districts still free their buffers). */
 evictDue(){return this.evictEnabled
   &&performance.now()-this.evictLastSweep>=2000;}
 private evictFar(x:number,z:number,viewDist:number){
   if(!this.evictEnabled)return;
   const now=performance.now();
   if(now-this.evictLastSweep<2000)return;
   this.evictLastSweep=now;this.evictStats.sweeps++;
   // Far = well beyond anything the preset can show (Low 112m LOD
   // -> evict past 272m rect distance), sustained 12s so a quick
   // teleport there-and-back keeps the instant revisit, budgeted
   // per sweep so disposal itself never spikes a frame. Merged-cell
   // geometries are unique per entry (mergeBucket output), so
   // disposing one cannot blank a near mesh.
   const farDist=viewDist+160,far2=farDist*farDist;
   let n=0,tri=0;
   for(const e of this.lodMeshes){
     if(!e.uploaded||e.mesh.visible){e.farSince=0;continue;}
     const dx=Math.max(e.x0-x,0,x-e.x1),dz=Math.max(e.z0-z,0,z-e.z1);
     if(dx<=farDist&&dz<=farDist&&dx*dx+dz*dz<=far2){
       e.farSince=0;continue;}
     if(!e.farSince){e.farSince=now;continue;}
     if(now-e.farSince<12000)continue;
     if(n>=24||tri>=120000)continue;
     // r27: geometry.dispose() only frees the CURRENT index buffer;
     // a leaf entry's other two sparse-LOD index buffers stayed GPU-
     // resident forever, defeating eviction for canopy cells. Swap
     // each in and dispose, then restore the live LOD index.
     if(e.idx){for(const ix of e.idx){e.mesh.geometry.setIndex(ix);
       e.mesh.geometry.dispose();}
      e.mesh.geometry.setIndex(e.idx[e.lod]);}
     else e.mesh.geometry.dispose();
     e.uploaded=false;e.farSince=0;n++;tri+=e.tri;
     this.evictStats.evicted++;
     this.evictStats.evictedTri+=Math.round(e.tri);}}
 updateStreaming(x:number,z:number,viewDist:number,vx=0,vz=0,instant=false){
   // r22: one NaN focus/viewDist frame hid the whole city, poisoned
   // the sweep cache and queued a budgeted pop-in on return.
   if(!Number.isFinite(x)||!Number.isFinite(z)
     ||!Number.isFinite(viewDist)||viewDist<=0)return this.streamCache.visible;
   if(!Number.isFinite(vx))vx=0;if(!Number.isFinite(vz))vz=0;
   if(!instant)this.evictFar(x,z,viewDist);
   // r10 hitch control. A first visit / teleport used to flip 150-260
   // meshes (65-238k tri, 3-17MB of buffers) visible in ONE frame, so
   // the render that followed paid every geometry upload + the shadow
   // pass at once — the district-transition freeze. Now flip-ON of a
   // never-rendered mesh is budgeted per call (Game calls per frame
   // while streamPending>0 or driving fast), nearest/deepest-inside
   // first so the foreground is sharp immediately and only far cells
   // fade in over ~3-6 frames. Already-uploaded meshes flip instantly
   // (revisits/teleports back have no pop-in delay), flip-OFF is free
   // and immediate. Velocity adds a predicted point ~0.85s ahead
   // (cap 48m): cells enter the queue before they are needed at speed
   // (detail tier is only 11m at Low — 0.15s at supercar pace) and
   // spare budget prefetches their uploads while they are still far.
   // Nothing is culled sooner than before: eligibility is the union
   // of the player circle and the predicted circle, and a prefetched
   // cell keeps a sticky hysteresis so slowing down never pops it out.
   const speed=Math.hypot(vx,vz);
   const sc=this.streamCache;
   if(!instant&&this.streamPending===0&&speed<14&&sc.viewDist===viewDist
     &&Math.abs(x-sc.x)<2&&Math.abs(z-sc.z)<2)return sc.visible;
   sc.x=x;sc.z=z;sc.viewDist=viewDist;
   const lead=speed>9?Math.min(48,speed*.85):0;
   const px=lead?x+vx/speed*lead:x,pz=lead?z+vz/speed*lead:z;
   let budget=instant?Infinity:viewDist<140?42000:viewDist<220?85000:150000;
   const queue=this.streamQueue;queue.length=0;let queueTri=0;
   const scale=Math.min(2.1,Math.max(.45,viewDist/220)); // medium = 1
   // Detail props (mullions, rails, small clutter) are unreadable past ~54m
   // at medium; leaf canopy thins earlier too — both were pure draw/tri cost.
   // r24: garbage tiny viewDist made coreDist negative = core city
   // invisible at the feet (detail/props already floored).
   const coreDist=Math.max(24,viewDist+(viewDist<140?-16:25)),detailDist=Math.max(11,(viewDist<140?19:30)*scale); // Low: detail tier is unreadable past ~10m, was a draw slice
   const propDist=viewDist<140?22:72*scale; // Low 26m (was ~35: prop tier was a large Low draw slice), Medium ~54m, High ~90m
   // Near cards are denser now, so canopy can thin earlier without going
   // twiggy: full to ~14m at Medium, half to ~29m, quarter beyond.
   const leafHalf=viewDist<140?12:17*scale,leafQuarter=viewDist<140?23:35*scale; // Low: full-density foreground canopy (plate showed most there), quarter pays beyond 23m // Low canopy thins sooner; near trees keep half density
   // Casters only inside the shadow frustum (half-span ~30m Low / 40m Medium
   // / 80m High after setShadow): cells beyond it paid shadow draws for
   // shadows that could never land in the map. Contact shadows carry far.
   const castDist=viewDist<140?20:viewDist<220?28:52; // r5: tier-0 caster cells subdivided to 60m, so cast range can cover most of the shadow half-span (30m Low/40m Medium) without dragging a 120m cell's triangles in; the old 13m rect gate dropped building shadows across cell borders
   const leafMin=0;
   // r15 sweep trim (driving sweep measured ~235us/call on this VM, run
   // every frame at speed): per-tier limits resolved once, visible flag
   // read once, axis-gap reject also for visible entries, predicted
   // distance only exact when it can be inside lim. Semantics identical:
   // axis gap > max(lim+55,lim+hyst) proves d>=gap>lim+hyst and
   // dPred>=gap-lead>lim+7 (lead<=48), so want is false; dPred sentinel
   // lim keeps want/min(d,dPred) exact when the predicted rect is out.
   const lims=[coreDist,detailDist,coreDist,propDist];
   const farLims=[coreDist+55,detailDist+55,coreDist+55,propDist+55];
   const leafCastOff=viewDist<220;
   for(const e of this.lodMeshes){
     const lim=lims[e.tier],mesh=e.mesh;
     const dx=Math.max(e.x0-x,0,x-e.x1),dz=Math.max(e.z0-z,0,z-e.z1);
     // Cheap reject: rect distance >= each axis gap, predicted point is
     // at most 48m closer, hysteresis at most ~55m — most of the 2.6k
     // entries skip the hypot/sqrt entirely on a per-frame sweep.
     if(dx>farLims[e.tier]||dz>farLims[e.tier]){
       // d>=max(dx,dz): one axis past lim+hyst already proves !want.
       if(!mesh.visible)continue;
       if(dx>lim+(e.hyst??7)||dz>lim+(e.hyst??7)){
         mesh.visible=false;e.hyst=7;continue;}
       /* hyst>55: fall through to the exact test below */}
     const d=Math.sqrt(dx*dx+dz*dz);
     let dPred=d;
     if(lead){const qx=Math.max(e.x0-px,0,px-e.x1),qz=Math.max(e.z0-pz,0,pz-e.z1);
       dPred=qx<lim&&qz<lim?Math.sqrt(qx*qx+qz*qz):lim;}
     const vis=mesh.visible;
     const want=d<lim||dPred<lim||(vis&&d<lim+(e.hyst??7));
     if(want&&!vis){
       if(e.uploaded||instant){mesh.visible=true;e.uploaded=true;
         e.hyst=Math.max(7,d-lim+7);}
       else{queue.push({e,d,lim,r:Math.min(d,dPred)/lim});queueTri+=e.tri;}
     }else if(!want&&vis){mesh.visible=false;e.hyst=7;}
     else if(vis&&d<lim)e.hyst=7; // safely inside: relax sticky prefetch hysteresis
     if(!mesh.visible)continue;
     // Leaf canopy casts only at High+: at Low/Medium the alpha-card
     // shadow pass cost more than the dapple it bought (trunk + contact
     // shadows still ground every tree).
     const cast=e.cast&&d<castDist&&!(leafCastOff&&e.tier===2);
     if(mesh.castShadow!==cast)mesh.castShadow=cast;
     if(e.idx){
       // hysteresis so crossing a threshold does not flicker canopy density
       // r24: transitions used to move one step per sweep, so a
       // teleport/revisit landing beside a quarter-density canopy
       // (lod2) only reached half density (lod1) and stayed there
       // until the player moved past Game's 5m sweep gate. Converge
       // in one sweep; hysteresis bands unchanged in between.
       let lod=e.lod;
       if(d>leafQuarter+7)lod=2;
       else if(d<leafHalf-5)lod=0;
       else if(lod===0&&d>leafHalf+5)lod=1;
       else if(lod===2&&d<leafQuarter-7)lod=1;
       lod=Math.max(lod,leafMin);
       if(lod!==e.lod){e.lod=lod;e.mesh.geometry.setIndex(e.idx[lod]);}}}
   // Drain the flip-on queue within this frame's upload budget,
   // deepest-inside-its-threshold first (foreground detail before far
   // core). At least one mesh always flips so a single oversized cell
   // can never stall the queue.
   if(queueTri>budget)queue.sort((a,b)=>a.r-b.r); // fits whole: order is irrelevant
   let flipped=0;
   for(const q of queue){
     if(flipped>0&&budget<=0)break;
     budget-=q.e.tri;flipped++;
     const e=q.e;e.mesh.visible=true;e.uploaded=true;
     e.hyst=Math.max(7,q.d-q.lim+7);
     e.mesh.castShadow=e.cast&&q.d<castDist&&!(viewDist<220&&e.tier===2);
     if(e.idx){const lod=q.d>leafQuarter?2:q.d>leafHalf?1:0;
       if(lod!==e.lod){e.lod=lod;e.mesh.geometry.setIndex(e.idx[lod]);}}}
   this.streamPending=queue.length-flipped;
   let visible=0;
   if(!this.chunkList)this.chunkList=[...this.chunks].map(([k,g])=>{const [cx,cz]=k.split(',').map(Number);return{g,cx,cz};});
   const chunkLim=viewDist+45,chunkLim2=chunkLim*chunkLim;
   for(const {g,cx,cz} of this.chunkList){
     // distance to the chunk rectangle, not its centre: a chunk whose edge is
     // 70m away is visible even if its centre is 130m away, and vice versa.
     const dx=Math.max(cx*120-x,0,x-(cx*120+120)),dz=Math.max(cz*120-z,0,z-(cz*120+120));
     g.visible=dx*dx+dz*dz<chunkLim2; if(g.visible)visible++; }
   sc.visible=visible;return visible; }
}

export function* buildCitySteps():Generator<string,CityBuilder,void>{
 const b=new CityBuilder(); const rnd=seededRandom(778899);
 publishSurfaces(b.surfaces); // floor queries see surfaces as they register
 // Cooperative time budget: yield*ck() checkpoints are sprinkled between
 // statements and inside braced loops; ck() only actually yields once the
 // current slice has run >6ms, so a district that used to block the menu
 // for 100ms-2s now interleaves with frames at any machine speed. The
 // empty-array fast path keeps the per-checkpoint cost near zero.
 let sliceT=performance.now();
 const EMPTY:readonly string[]=[];
 function* ckGen(){yield 'chunk';sliceT=performance.now();}
 const ck=()=>performance.now()-sliceT>6?ckGen():EMPTY;
 yield* b.prewarmTextureSteps();
 yield 'terrain';
 // Base terrain follows groundHeight (the pass is real relief, not a floating disc).
 // Vertex tints break the single grass fill: dry patches, rocky high ground, sandy coast.
 // 4 quadrant meshes so frustum culling can reject the far half of the
 // 2600m terrain instead of drawing all of it every frame.
 yield*ck();
 {const cGrass=new THREE.Color('#bfc2a8'),cDry=new THREE.Color('#a89066'),
   cRock=new THREE.Color('#6e7a74'),cSand=new THREE.Color('#bfa67e'),tmp=new THREE.Color();
  const enc=(v:number)=>Math.round(255*Math.pow(Math.max(0,Math.min(1,v)),1/2.2));
  for(const qx of[-650,650])for(const qz of[-650,650]){yield*ck();
   const tSeg=(qx<0&&qz<0)?40:28; // pass quadrant carries the relief
   const terrGeo=new THREE.PlaneGeometry(1300,1300,tSeg,tSeg);terrGeo.rotateX(-Math.PI/2);
   terrGeo.translate(qx,0,qz);
   const pos=terrGeo.attributes.position as THREE.BufferAttribute;
   const colors=new Uint8Array(pos.count*3);
   const tStep=1300/tSeg;
   for(let i=0;i<pos.count;i++){yield*ck();const x=pos.getX(i),z=pos.getZ(i),h=groundHeight(x,z);
     // sink by the chord-interpolation error estimate: coarse terrain
     // triangles stay under the conforming road/disc on convex flanks
     const curv=h>.4?Math.abs(groundHeight(x+tStep,z)+groundHeight(x-tStep,z)-2*h)
       +Math.abs(groundHeight(x,z+tStep)+groundHeight(x,z-tStep)-2*h):0;
     pos.setY(i,h-.09-Math.min(1.15,curv*.17));
     const slope=Math.abs(groundHeight(x+6,z)-h)+Math.abs(groundHeight(x,z+6)-h);
     const patch=Math.sin(x*.011+2.1)*Math.cos(z*.013-1.3)+Math.sin((x+z)*.004)*.7;
     tmp.copy(cGrass);if(patch>.42)tmp.lerp(cDry,Math.min(1,(patch-.42)*1.15));
     if(h>2.5)tmp.lerp(new THREE.Color('#87936e'),Math.min(.55,(h-2.5)*.09)); // pass forest floor, not lawn
     if(h>5||slope>1.5)tmp.lerp(cRock,Math.min(.85,Math.max(h-5,slope-1.5)*.16));
     const coast=Math.max((x-255)/70,(z-215)/80);if(coast>0)tmp.lerp(cSand,Math.min(1,coast));
     colors[i*3]=enc(tmp.r);colors[i*3+1]=enc(tmp.g);colors[i*3+2]=enc(tmp.b);}
   terrGeo.setAttribute('color',new THREE.BufferAttribute(colors,3,true));
   terrGeo.computeVertexNormals();
   const nor=terrGeo.attributes.normal as THREE.BufferAttribute,na=new Int8Array(nor.count*3);
   for(let i=0;i<nor.count*3;i++){yield*ck();na[i]=Math.max(-127,Math.min(127,Math.round(nor.array[i]*127)));}
   terrGeo.setAttribute('normal',new THREE.BufferAttribute(na,3,true));
   const uv=terrGeo.attributes.uv as THREE.BufferAttribute;
   for(let i=0;i<uv.count;i++){yield*ck();uv.setXY(i,(uv.getX(i)+ (qx>0?.5:0))*236,(uv.getY(i)+(qz>0?.5:0))*236);}
   terrGeo.computeBoundingSphere();
   const terrain=new THREE.Mesh(terrGeo,b.groundMat('grass'));
   terrain.receiveShadow=true;terrain.matrixAutoUpdate=false;b.group.add(terrain);}}
 // district ground identities (each quarter-disc conforms + feathers into terrain)
 yield*ck();
 b.groundDisc(0,0,112,'pavement',.02);b.groundDisc(-185,35,92,'stone',.02);b.groundDisc(205,112,94,'sand',.03);
 yield*ck();
 b.groundDisc(225,-85,98,'road',.02);b.groundDisc(-225,185,104,'grass',.02);b.groundDisc(-35,-225,122,'grass',.004); // r30b port: pale tan concrete field washed the yard; asphalt apron, concrete stays on docks/walkway
 yield*ck();
 b.groundDisc(0,24,31,'pavement',.045);         // plaza slabs; stone only as fountain medallion
 yield*ck();
 b.groundDisc(0,24,13.5,'stone',.055);
 yield*ck();
 b.groundDisc(-185,52,30,'stone',.04);          // market yard: worn stone, not a brown field
 
 yield*ck();
 b.groundDisc(-225,128,42,'dirt',.035);         // village commons
 yield*ck();
 b.groundDisc(-8,-262,20,'dirt',.04);           // pass viewpoint apron
 // road network (hand-authored, not an endless grid)
 yield*ck();
 b.path([[-185,35],[-95,22],[0,12],[95,38],[205,82]],13); b.path([[0,12],[18,-72],[92,-92],[225,-85]],12);
 yield*ck();
 b.path([[0,12],[-18,-95]],11);
 yield*ck();
 b.ribbon(-18,-95,-35,-178,15.5,b.groundMat('dirt'),.012,9);b.ribbon(-35,-178,-58,-238,15.5,b.groundMat('dirt'),.012,9);
 yield*ck();
 b.ribbon(-58,-238,-8,-282,15.5,b.groundMat('dirt'),.012,9);
 yield*ck();
 b.path([[-18,-95],[-35,-178],[-58,-238],[-8,-282]],11,false);
 b.path([[-35,-178],[-18,-186],[-8,-192]],8,false); // rest-stop access spur: parking pad was off-road with no drivable entry
 yield*ck();
 b.ribbon(-185,35,-205,112,14.5,b.groundMat('dirt'),.012,9);b.ribbon(-205,112,-225,185,14.5,b.groundMat('dirt'),.012,9);
 yield*ck();
 b.path([[-185,35],[-205,112],[-225,185]],10,false);
 b.path([[-225,196],[-205,198],[-198,202]],7,false); // dock access spur south of canal via bridge: boat landing had no drivable route back
 yield*ck();
 b.path([[205,82],[218,145],[188,205]],11); b.path([[225,-85],[245,-10],[218,72]],11);
 yield*ck();
 b.path([[-78,58],[0,58],[78,58]],9);b.path([[-58,-52],[0,-42],[62,-58]],9);
 yield 'Trung Tâm Ánh Dương';
 // --- Trung Tâm Ánh Dương ---
 // landmark tower with tapered shaft, ring and spire
 yield*ck();
 {const shaft=new THREE.CylinderGeometry(7,10,62,28,6,true);
   const sp=shaft.attributes.position as THREE.BufferAttribute,sc=new Float32Array(sp.count*3);
   for(let i=0;i<sp.count;i++){const t=sp.getY(i)/62+.5,v=.60+.40*t; // grime-dark foot -> crown, darker than the glass so bands read
     sc[i*3]=v*.92;sc[i*3+1]=v;sc[i*3+2]=v*1.08;}
   shaft.setAttribute('color',new THREE.BufferAttribute(sc,3));
   b.addGeo(shaft,b.mat('#3c4852',.8,.05),34,31,-34);} // r17 matte shaft: specular sun streak read as brushed gold
 b.cyl(34,61.8,-34,7.05,7.05,.5,b.mat('#5d6e78',.55,.3),18); // crown cap ring
 yield*ck();
 for(let i=0;i<14;i++){yield*ck();const a=i/14*Math.PI*2;b.tube(34+Math.cos(a)*10.06,2,-34+Math.sin(a)*10.06,34+Math.cos(a)*7.42,58,-34+Math.sin(a)*7.42,.17,b.mat('#2a363e',.42,.5),5);} // fins ON the shaft surface, thick+dark: .15 mid-grey read as scratches on a glass tube
 // Shaft radius at height wy is 10-wy*.048; window centres must sit on it
 // (the old 9.55-wy*.042 buried every pane inside the shaft = blank slab).
 yield*ck();
 // Continuous curtain-wall glass bands hugging the taper, spandrel shaft
 // showing between floors. The old isolated 1.5m pane plates floated on a
 // blank grey tube and caught the sun as beige cards — the single most
 // 'plate/kid' read in every centre shot. Bands cost fewer triangles.
 for(let lvl=0;lvl<12;lvl++){const wy=5.6+lvl*4.55,wr=10.04-wy*.048;
   const band=new THREE.CylinderGeometry(wr-.07,wr+.07,4.05,28,1,true);
   // Mullion rhythm painted into vertex colour (zero extra tri): dark
   // column every other segment edge, per-pane value drift, sky-light
   // top -> deep foot. Smooth unbroken bands read as a plastic tube.
   {const bp=band.attributes.position as THREE.BufferAttribute,bc=new Float32Array(bp.count*3);
    for(let i=0;i<bp.count;i++){const px=bp.getX(i),py=bp.getY(i),pz=bp.getZ(i);
      const col=Math.round((Math.atan2(px,pz)/Math.PI+1)*14)%28;
      const pane=.88+((Math.sin(col*37.7+lvl*91.3)*43758.5)%1+1)%1*.22; // r17 calmer pane drift
      const mull=col%2===0?.52:1; // r17 dark mullion column, readable at plaza distance
      const v=pane*mull*(.86+.26*(py/4.05+.5));
      bc[i*3]=v*.94;bc[i*3+1]=v;bc[i*3+2]=v*1.07;}
    band.setAttribute('color',new THREE.BufferAttribute(bc,3));}
   const tone=lvl%5===3?'#4c585c':lvl%3===2?'#334652':lvl%2?'#40586a':'#384e5c'; // r17b darker/cooler still // r17 cooler bands: warm band + amber sun turned the shaft into a gold silo
   b.addGeo(band,b.mat(tone,.56,.05),34,wy,-34,0,0,0,1,1,1,false); // r17 rougher/less metal: mirror-smooth gradient was the silo read
   const sill=new THREE.CylinderGeometry(wr+.1,wr+.16,.22,28,1,true); // shadow line under each glass band
   b.addGeo(sill,b.mat('#2c3a42',.5,.4),34,wy-2.1,-34,0,0,0,1,1,1,false);}
 yield*ck();
 for(const ty of[16,30,44]){yield*ck();const rr=10.2-ty*.048;b.cyl(34,ty,-34,rr,rr,.3,b.mat('#71828c',.34,.5),20);} // rings proud of shaft (old radius buried them)
 yield*ck();
 b.cyl(34,64,-34,10.5,8,6,b.mat('#6d6252',.48,.45),16);b.cone(34,76,-34,3.2,18,b.mat('#31485c',.42,.45));
 yield*ck();
 // r33b: at y=12 the board sat exactly behind the east plaza tree
 // (18,15.5) from the spawn sightline — first letter eaten at plaza
 // angles, whole board hidden at spawn pitch. Raised to 13.6 (below
 // the y=16 ring) and that tree scaled .9->.8: sign bottom now
 // clears the canopy top by ~3deg from spawn.
 for(const dx of[-3.6,3.6])b.tube(34+dx,14.1,-24.7,34+dx,14.1,-23.35,.07,b.mat('#36454f',.45,.5),5);
 b.sign('THÁP ÁNH DƯƠNG',34,13.6,-23.4,10.5,0,'#173f4f');b.colliderCircle(34,-34,10.1,80);
 yield*ck();
 const centerSigns=['CÀ PHÊ SÔNG LAM','NHÀ SÁCH ÁNH DƯƠNG','PHỞ GIA TRUYỀN','KHÁCH SẠN VỊNH DƯƠNG','TRUNG TÂM THƯƠNG MẠI','BÁNH MÌ CÔ BA','PHÒNG GYM SỨC TRẺ','RẠP CHIẾU PHIM SAO MAI'];
 yield*ck();
 for(let i=0;i<26;i++){yield*ck();const a=i/26*Math.PI*2;const r=48+(i%3)*17;const x=Math.cos(a)*r,z=Math.sin(a)*r*.78+4;if(Math.abs(x)<15&&z>0)continue; if([0,1,2,3,7,10,11,12,13,17,19,20,21,24,25].includes(i))continue; // ring lots sitting on road centrelines (main/pass/north streets)
   // i=5/8: ring z=63.8 laid the 16m-deep south pair across the z=58 street
   // and its parking row (veh-6 spawn 30,61.8 sat inside i=5). +10.2 puts
   // their north face at z~65.8, behind the south sidewalk/bike lane.
   b.building(x,z+((i===5||i===8)?10.2:0),13+(i%4)*2.4,12+(i%3)*2,15+((i*7)%34),i,centerSigns[i%centerSigns.length],i%9===0);}
 // Corridor setback replacements for the 15 skipped ring lots: the ring
 // alone left the centre sparse (11/26). These sit behind the main /
 // north / south street corridors (clear of lanes, NPC graph, spawn and
 // interact points) so the plaza reads enclosed without blocking roads.
 // North row fronts face the plaza (+z shopfronts), incl. the TTTM sign.
 const corridorLots:[number,number,number,number,number,string][]=[
  [-52,-84,15,12,24,'NHÀ SÁCH ÁNH DƯƠNG'],[-34,-88,13,11,31,'KHÁCH SẠN VỊNH DƯƠNG'],
  [28,-88,17,12,27,'TRUNG TÂM THƯƠNG MẠI'],[106,-44,14,12,26,'PHÒNG GYM SỨC TRẺ'],[106,-10,14,12,19,'CÀ PHÊ SÔNG LAM'],[104,68,15,12,23,'BÁNH MÌ CÔ BA'],
  [-90,-30,14,12,22,'PHỞ GIA TRUYỀN'],[-106,-10,14,12,28,'NHÀ SÁCH ÁNH DƯƠNG'],[-104,68,15,12,18,'CÀ PHÊ SÔNG LAM'],
  [-54,84,15,12,21,'BÁNH MÌ CÔ BA'],[-20,88,14,11,29,'KHÁCH SẠN VỊNH DƯƠNG'],
  [20,88,14,11,24,'TRUNG TÂM THƯƠNG MẠI'],[56,82,15,12,32,'PHÒNG GYM SỨC TRẺ']];
 for(let i=0;i<corridorLots.length;i++){yield*ck();const [x,z,w,d,h,sign]=corridorLots[i];
   b.building(x,z,w,d,h,i+3,sign,i%5===0);}
 // plaza fountain + benches + trees
 // stone fountain: weathered granite, dark basin water, thin restrained jets
 // open-ended basin wall (solid cyl caps were covering the water with stone)
 yield*ck();
 // r10 visual: raw cylinder/torus UVs are 0..1 around the whole ring, so
 // the cobble 'stone' map stretched ~19x sideways and the basin read as a
 // wood-grain log. Scale UVs to world metres (same tile as the apron).
 b.addGeo(b.uvScale(new THREE.CylinderGeometry(5.5,5.9,.92,24,1,true),Math.PI*11.4/GROUND_TILE.stone,.92/GROUND_TILE.stone),b.groundMat('stone'),0,.46,24);
 yield*ck();
 b.addGeo(new THREE.CylinderGeometry(4.95,4.95,.8,24,1,true),b.mat('#3e423c',.95),0,.5,24,0,0,0,-1,1,1); // inner wall
 yield*ck();
 b.cyl(0,.14,24,5.0,5.0,.28,b.mat('#4c5049',.95),24); // basin floor under water
 yield*ck();
 b.addGeo(b.uvScale(new THREE.TorusGeometry(5.35,.3,6,28),Math.PI*10.7/GROUND_TILE.stone,Math.PI*.6/GROUND_TILE.stone),b.groundMat('stone'),0,.94,24,Math.PI/2,0,0); // rim ring
 yield*ck();
 b.cyl(0,.78,24,4.92,4.92,.08,fountainWaterMat(),24);
 yield*ck();
 b.cyl(0,1.62,24,.3,.52,1.55,b.groundMat('stone'),11);
 yield*ck();
 b.addGeo(b.uvScale(new THREE.CylinderGeometry(1.5,1.05,.42,20,1,true),Math.PI*2.55/GROUND_TILE.stone,.42/GROUND_TILE.stone),b.groundMat('stone'),0,2.52,24);
 yield*ck();
 b.addGeo(new THREE.TorusGeometry(1.42,.09,5,20),b.mat('#6e6a5e',.88),0,2.72,24,Math.PI/2,0,0);
 yield*ck();
 b.cyl(0,2.64,24,1.42,1.42,.08,fountainWaterMat(),16);
 yield*ck();
 b.cyl(0,3.2,24,.14,.24,1.05,b.groundMat('stone'),12);b.sphere(0,3.82,24,.2,b.mat('#5d615c',.85),1,1.05,1,0);
 yield*ck();
 {const jetMat=fountainJetMat();
  // central plume: narrow-top tapered column + breathing mist crown
  // (old r .2-over-.06 cone widened upward = white party hat)
  b.cyl(0,4.42,24,.07,.17,1.0,jetMat,10,0,0,false);
  b.sphere(0,4.94,24,.25,jetMat,1.25,.42,1.25,0); // r49b plume crown was a pale mushroom cap
  // 8 parabolic jet ribbons, apex to the landing-mist ring. Wide soft
  // ribbons with scrolling streak alpha (shader), not tube wireframe:
  // 8x14x2=224 tri, paid for many times over by removed planters below.
  for(let i=0;i<8;i++){yield*ck();const a=i/8*Math.PI*2+.39,ca=Math.cos(a),sa=Math.sin(a);
    const SEG=14,pos=new Float32Array((SEG+1)*6),nor=new Int8Array((SEG+1)*6),idx=new Uint32Array(SEG*6);
    for(let k=0;k<=SEG;k++){const t=k/SEG,u=1-t;
      const r=u*u*.15+2*u*t*1.9+t*t*4.05, y=u*u*3.92+2*u*t*4.78+t*t*.95;
      const wdt=.032+t*.082, o=k*6; // r49b thinner arcs: .175m-wide ribbons read as glass slides
      pos[o]=ca*r-sa*wdt;pos[o+1]=y;pos[o+2]=24+sa*r+ca*wdt;
      pos[o+3]=ca*r+sa*wdt;pos[o+4]=y;pos[o+5]=24+sa*r-ca*wdt;
      nor[o+1]=127;nor[o+4]=127;
      if(k<SEG){const q=k*6,v=k*2;idx[q]=v;idx[q+1]=v+1;idx[q+2]=v+2;idx[q+3]=v+1;idx[q+4]=v+3;idx[q+5]=v+2;}}
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('normal',new THREE.BufferAttribute(nor,3,true));
    g.setIndex(new THREE.BufferAttribute(idx,1));
    b.pushGeo(g,jetMat,ca*2.1,24+sa*2.1,false);}
  // landing mist ring where the arcs strike
  for(let i=0;i<10;i++){yield*ck();const a=i/10*Math.PI*2+.31;
    // r49b landing mist: 1.09m-wide flattened ico discs = the big white
    // polygons ringing the basin. Smaller, flatter, sunk to waterline.
    b.sphere(Math.cos(a)*4.05,.86,24+Math.sin(a)*4.05,.2,jetMat,1.3,.2,1.3,0);}
  // falling curtain off the upper bowl lip
  b.addGeo(new THREE.CylinderGeometry(1.46,1.5,.78,20,1,true),jetMat,0,2.3,24,0,0,0,1,1,1,false); // r49b near-straight fall, was a flared cone skirt
  b.sphere(0,.9,24,.72,jetMat,1.15,.16,1.15,0);} // r49b centre sheet was a 3.1m diamond plate under the column
 yield*ck();
 b.contact(0,24,6.6);b.colliderCircle(0,24,5.95,1.0);
 yield*ck();
 // Bench/tree ring, deliberately imperfect: exact 8-fold symmetry read
 // as a stamped diagram. i=0 stays pinned (collision audit), i=6 bench
 // sealed the north pocket, i=3 bench dropped for a sightline gap.
 for(let i=0;i<8;i++){yield*ck();const a=(i+.5)/8*Math.PI*2+(i===0?0:((i*37)%5-2)*.021);
   const br=i===0?13:12.55+((i*53)%5)*.19, tr=17.3+((i*29)%5)*.38;
   if(i!==6&&i!==3)b.bench(Math.cos(a)*br,24+Math.sin(a)*br,-a+(i===0?0:((i*41)%5-2)*.05));
   b.tree(Math.cos(a+.03)*tr,24+Math.sin(a+.03)*tr,false,.84+((i*31)%5)*.07);}
 // café tables, umbrellas, planters, bollards, crosswalk and string lights around the plaza
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();if(i===3)continue;
   // x jitter pinned at i=1 (audit cafe), i=5 (cafe-planter lane x=13.8)
   // and i=6 (crowd anchor at 25.92,38.97 clears the east chair by .17m)
   const x=-24+i*8+(i===1||i===5||i===6?0:((i*43)%5-2)*.36),z=39+(i%2)*5+(i===1?0:((i*17)%3-1)*.55);
   b.cafeSet(x,z,i);
   if(i!==5)b.umbrella(x,z,0,1.62+((i*23)%3)*.17,CANVAS[(i*2+1)%CANVAS.length],((i*29)%5-2)*.035);} // i=5 table sits open to the sun
 yield*ck();
 for(let i=0;i<14;i++){yield*ck();const a=i/14*Math.PI*2+(i===0?0:((i*31)%5-2)*.016);
   if(i!==7)b.bollard(Math.cos(a)*(20.5+((i*19)%4)*.34),24+Math.sin(a)*(20.5+((i*19)%4)*.34));
   // i=0 planter pinned by collision audit; i=4/i=10 dropped (west and
   // south-west gaps), survivors vary radius/scale so no two match.
   if(i%2===0&&i!==4&&i!==10){const pr=i===0?16.5:15.85+((i*47)%5)*.31;
     b.planter(Math.cos(a)*pr,24+Math.sin(a)*pr,-a+(i===0?0:((i*13)%3-1)*.09),i===0?1:.88+((i*37)%4)*.09);}}
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();b.plane(-18+i*6,.075,12.5,2.3,7.2,b.mat(i%2?'#7e7868':'#8a8472',.88));}
 yield*ck();
 b.wire(-28,6.1,16,28,6.1,16,1.3,.016);
 yield*ck();
 for(let i=0;i<15;i++){yield*ck();const [x,y,z]=b.wirePoint(-28,6.1,16,28,6.1,16,1.3,(i+.5)/15);b.lantern(x,y-.42,z,['#a85a4c','#b98f56','#5d7d84'][i%3],.8);}
 // overhead wires, traffic lights and hanging shop signs for street density
 yield*ck();
 {const poleX=[-62,-38,18,42,66].map(x=>b.clearSignX(x,15.8)); // north street edge; -38..18 span keeps the plaza sightline pole-free, poles clear shop signs
  for(let i=0;i<poleX.length;i++){yield*ck();const x=poleX[i];
   b.cyl(x,3.6,15.8,.07,.09,7.2,b.mat('#333a3f',.45,.6),7);
   b.box(x,6.95,15.8,1.7,.1,.1,b.mat('#333a3f',.45,.6));b.contact(x,15.8,.55);b.colliderCircle(x,15.8,.16,7.2);
   if(i<poleX.length-1){const nx=poleX[i+1],sag=(nx-x)*.045;
     b.wire(x-.8,7.05,15.8,nx-.8,7.05,15.8,sag,.013);b.wire(x+.8,7.05,15.8,nx+.8,7.05,15.8,sag,.013);}}
  for(const x of[poleX[1]+.55,poleX[2]+.55]){yield*ck();b.box(x,5.7,15.8,.62,.95,.42,b.mat('#4a5157',.55,.5));}} // transformers on poles (follow sign-clear shift)
 yield*ck();
 for(const [x,z] of [[-20,7],[20,7],[-20,53.5],[20,53.5]] as [number,number][]){yield*ck();b.colliderCircle(x,z,.17,5.2);b.cyl(x,2.6,z,.09,.11,5.2,b.mat('#2d3438',.45,.6),8);b.box(x,5.15,z,.42,1.05,.32,b.mat('#20262c',.6));
   b.sphere(x,5.48,z+.19,.11,b.mat('#ff3b30',.3,0,.7));b.sphere(x,5.15,z+.19,.11,b.mat('#c9a45e',.3,0,.35));b.sphere(x,4.82,z+.19,.11,b.mat('#35d07f',.3,0,.8));}
 yield*ck();
 b.interact('plaza-photo','Chụp ảnh tại quảng trường',0,33,'photo');b.interact('cafe-center','Vào Cà phê Sông Lam',-22,48,'shop');
 yield*ck();
 b.stall(-20.5,50.8,'TRÀ ĐÁ VỈA HÈ','#4d6b62');b.stall(21,50.8,'BÁNH TRÁNG NƯỚNG','#9a5a48'); // z=47.5 sat on cafe-center interact (-22,48); 50.8 clears it + cafe sets (-16,44)/(16,44), aligns with planter row

 // tower podium, entrance canopy, lit crown ring
 yield*ck();
 b.box(34,.5,-24,20,1,9,b.mat('#8a8578',.9));b.box(34,4.6,-23.6,13,.35,5.5,b.mat('#4a6274',.4,.5));b.collider(34,-24,10.05,4.55,.98);
 b.surfRect('tower-podium',34,-24,10,4.5,1);b.surfSteps('tower-podium-steps',34,-18.1,0,-1,3,0,1,2,.7);
 yield*ck();
 for(const dx of[-5.6,5.6]){yield*ck();b.cyl(34+dx,2.3,-21.4,.14,.16,4.6,b.mat('#9aa0a3',.4,.6),8);b.colliderCircle(34+dx,-21.4,.2,4.6);}
 yield*ck();
 b.cyl(34,60.5,-34,8.6,8.6,.45,b.mat('#b7a582',.38,0,.18),18);
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();if(i!==3)b.bush(25+i*3,-18.5,.9,i%2===0);} // i=3 bush sat in the podium stair
 // sun-ring sculpture on the plaza edge (district emblem, clear of spawn/mission point)
 yield*ck();
 b.cyl(-27,.45,24,2.2,2.6,.9,b.mat('#8a8578',.88),16);b.cyl(-27,1.6,24,.32,.45,1.6,b.mat('#5d6468',.5,.5),10);
 yield*ck();
 {const ring=new THREE.TorusGeometry(2.5,.22,6,20);
  b.addGeo(ring,b.mat('#a8895a',.38,.6),-27,5.1,24,0,.5,0);
  b.sphere(-27,5.1,24,.8,b.mat('#c9a45e',.36,.5,.28),1,1,1,1);}
 yield*ck();
 b.contact(-27,24,2.9);b.colliderCircle(-27,24,2.65,.88);b.surfDisc('sculpture-plinth',-27,24,2.6,.9);
 // planter ring around the fountain (concrete + shrub clumps, gaps at the paths)
 yield*ck();
 for(let i=0;i<16;i++){yield*ck();if(i%4===0||i===7||i===14)continue; // two asymmetric gaps in the ring
   const a=i/16*Math.PI*2+((i*23)%3-1)*.02,pr=9.35+((i*41)%4)*.17;
   b.planter(Math.cos(a)*pr,24+Math.sin(a)*pr,-a+((i*17)%3-1)*.07,1.06+((i*29)%4)*.11);}

 yield 'plaza material';
 // --- plaza material + density layer: inlay rings, radial bands, fountain
 // tiers/foam/jet arcs, flower arcs, topiary, ground lights, flags, pigeons.
 // All merged buckets, no new colliders, walkways/interact points stay clear.
 yield*ck();
 {const ring=(rIn:number,rOut:number,y:number,kind:string)=>{
    const g=new THREE.RingGeometry(rIn,rOut,56);g.rotateX(-Math.PI/2);
    // r64c: rOut/4.5 made the texture tile 9m across (RingGeometry uv
    // spans the diameter) — plaza ring setts were ~1.1m mossy pillows
    // in the spawn foreground (visual-r64c/before) while every other
    // stone surface tiles at GROUND_TILE.stone=1.6m. Match it.
    b.uvScale(g,2*rOut/GROUND_TILE[kind],2*rOut/GROUND_TILE[kind]);b.macroColor(g,0,24);
    b.addGeo(g,b.groundMat(kind),0,y,24,0,0,0,1,1,1,false);};
  // r8: pavement-on-pavement rings were invisible; stone bands give the
  // plaza a readable medallion structure from spawn height.
  ring(6.9,7.7,.062,'stone');ring(11.6,12.5,.06,'stone');
  ring(19.7,20.6,.058,'stone');ring(27.8,29.1,.056,'stone');
  ring(7.7,9.3,.052,'stone'); // wet sheen apron around the fountain
  // r8 diamond medallions sit on the east/west ring where the full 3.25
  // diamond has a pavement border; the south checker diamonds stay at the
  // smaller r11 size (3.25 there filled its 4.6 cell = cobble rug).
  for(const sd of[-1,1])b.groundPlane(sd*20,24,3.25,3.25,'stone',Math.PI/4,.06);
  for(let i=0;i<12;i++){yield*ck();if(i===4||i===9)continue; // broken rhythm, not a clock face
    const a=i/12*Math.PI*2+Math.PI/12+((i*19)%3-1)*.03;
    b.groundPlane(Math.cos(a)*(15.8+((i*31)%3)*.45),24+Math.sin(a)*(15.8+((i*31)%3)*.45),6.4+((i*43)%3)*.9,.62,'stone',-a,.054);}
  b.cyl(0,.11,24,8.3,8.6,.22,b.mat('#8d8676',.9),28); // fountain steps
  b.cyl(0,.26,24,7.15,7.4,.3,b.mat('#9c9584',.88),28);
  b.surfDisc('fountain-step-low',0,24,8.45,.22);b.surfDisc('fountain-step-high',0,24,7.28,.41);
  for(let i=0;i<22;i++){yield*ck();const a=i/22*Math.PI*2+((i*37)%10)*.05; // broken foam flecks, not a torus
    // r49b: r.13-.25 x1.7 solid #cfdcd6 ico slabs floated as white ice
    // floes on the basin in every plaza shot. Half size, sunk to the
    // waterline (top .82) and grey-teal so they read as foam clumps
    // breaking the surface, not polygons sitting on it. Same tri.
    b.sphere(Math.cos(a)*(4.35+((i*53)%10)*.035),.83,24+Math.sin(a)*(4.35+((i*53)%10)*.035),
      .06+((i*29)%10)*.006,b.mat('#8fa8a2',.55),1.6,.3,1,0);}
  for(let i=0;i<8;i++){yield*ck();if(i===5||i===6)continue;const a=i/8*Math.PI*2+Math.PI/8; // flower arcs between benches; north arcs omitted: they sealed a collider pocket at (4,10)
    for(let k=-1;k<=1;k++){yield*ck();if(k===0&&(i===2||i===4))continue; // centre planter dropped on two arcs
      const aa=a+k*.132+(i===0?0:((i*7+k+3)%3-1)*.018),pr=i===0?16.05:15.7+((i*37+k+3)%4)*.24;
      const px=Math.cos(aa)*pr,pz=24+Math.sin(aa)*pr;
      if(pz>37&&Math.abs(Math.abs(px)-8)<2.3)continue; // south arc planters sat through the (±8,39) cafe table+chairs
      b.planter(px,pz,-aa-Math.PI/2,i===0?1.02:.9+((i*29+k+3)%4)*.09);}
    for(let k=0;k<9;k++){yield*ck();const aa=a+(k-4)*.055;
      const px=Math.cos(aa)*16.05,pz=24+Math.sin(aa)*16.05;
      if(pz>37&&Math.abs(Math.abs(px)-8)<2.3)continue; // no floating flower heads over the cafe terrace gap
      b.sphere(px,.98,pz,.04,
        b.mat(['#b98a92','#c9b18a','#a85a6a','#d8d2c0'][k%4],.8));}}
  for(let i=0;i<10;i++){yield*ck();if(i===3)continue;const a=i/10*Math.PI*2+.31+((i*23)%3-1)*.035;
    const tr2=23.9+((i*41)%4)*.5,x=Math.cos(a)*tr2,z=24+Math.sin(a)*tr2,ts=.82+((i*31)%4)*.13;
    if(z>42)continue; // keep cafe row clear
    if(x>20&&z<20)continue; // NE topiary (23.4,16.3) sat inside the shopfront planter at (23.4,16.8)
    b.cyl(x,.34*ts,z,.6*ts,.7*ts,.68*ts,b.groundMat('stone'),11); // topiary pot
    b.cyl(x,.82*ts,z,.06,.08,.5*ts,b.barkMat(),6);
    b.leafCluster(x,1.66*ts,z,.64*ts,undefined,.95,1.05,.92);
    b.leafCluster(x+.26*ts,2.04*ts,z+.14*ts,.38*ts,undefined,.85,.92,.85);
    b.leafCluster(x-.28*ts,1.32*ts,z-.1*ts,.36*ts,undefined,.9,.8,.88);
    b.contact(x,z,1.05*ts);b.colliderCircle(x,z,.72*ts,1.15*ts);}
  for(let i=0;i<20;i++){yield*ck();if(i===6||i===13||i===17)continue;const a=i/20*Math.PI*2+((i*17)%3-1)*.02; // recessed ground lights, a few dark
    const lr=22.1+((i*29)%3)*.35;
    b.cyl(Math.cos(a)*lr,.058,24+Math.sin(a)*lr,.06,.06,.03,b.mat('#cbb98e',.4,0,.1),8,0,0,false);}
  for(const sd of[-1,1]){yield*ck();const w=sd<0; // west side breaks the mirror
    b.tree(sd*(w?27.4:26),w?17.2:16,false,w?.86:.95);b.planter(sd*(w?12.8:12),w?15.3:14.5,w?.16:0,w?.88:.95);
    b.tree(sd*(w?17.1:18),w?14.6:15.5,false,w?1.02:.8);b.bench(sd*(w?10.7:10),w?18.6:18,Math.PI+(w?.13:0)); // east inner tree .8: canopy top clears THÁP ÁNH DƯƠNG sign from spawn (r33b); no planter at sd*5,17: it sealed a pocket against the fountain planter ring (player trapped at -5,16)
    b.groundPlane(sd*14,20.5,w?7.6:9,.44,'stone',sd*.5,.052);}
  for(const fx of[-29,29]){yield*ck();b.cyl(fx,4.4,9,.07,.1,8.8,b.mat('#9aa0a3',.4,.6),7); // flag poles, north edge
    b.box(fx+1.05,8.15,9,2.1,1.15,.05,b.mat(fx<0?'#4d6b62':'#9a5a48',.85),.12);
    b.sphere(fx,8.95,9,.13,b.mat('#c9a45e',.35,.6),1,1,1,1);b.contact(fx,9,.7);b.colliderCircle(fx,9,.16,8.8);}
  {const x=25.5,z=35,ry=-2.35,nx=Math.sin(ry),nz=Math.cos(ry); // info totem faces plaza centre
   b.box(x,1.35,z,.24,2.7,1.5,b.mat('#3a4248',.55,.4),ry);
   b.box(x+nx*.16,1.6,z+nz*.16,1.1,1.7,.06,b.mat('#33505e',.35,.25),ry);
   b.signPlane('BẢN ĐỒ VỊNH DƯƠNG','#33505e',x+nx*.21,2.05,z+nz*.21,1.04,.3,0,ry);
   b.signPlane('QUẢNG TRƯỜNG','#173f4f',x+nx*.21,1.55,z+nz*.21,1.04,.3,0,ry);
   b.box(x-nx*.16,1.6,z-nz*.16,1.1,1.7,.06,b.mat('#33505e',.35,.25),ry);
   b.signPlane('BẢN ĐỒ VỊNH DƯƠNG','#33505e',x-nx*.21,2.05,z-nz*.21,1.04,.3,0,ry+Math.PI);
   b.signPlane('QUẢNG TRƯỜNG','#173f4f',x-nx*.21,1.55,z-nz*.21,1.04,.3,0,ry+Math.PI);
   b.sign('QUẢNG TRƯỜNG ÁNH DƯƠNG',x+nx*.3,2.95,z+nz*.3,3.1,ry,'#173f4f');b.contact(x,z,.9,.6,ry);
   b.colliderSegs(x,z,Math.cos(ry),-Math.sin(ry),.78,.3,2.75);}
  for(let i=0;i<14;i++){yield*ck();const a=rnd()*6.28,rr=21.8+rnd()*5.4,x=Math.cos(a)*rr,z=24+Math.sin(a)*rr;
    if(z>40)continue;const ry=rnd()*6.28; // pigeons pecking the paving
    b.sphere(x,.17,z,.15,b.mat(i%3?'#7d8288':'#5d6468',.9),1,.85,1.35);
    b.sphere(x+Math.sin(ry)*.19,.3,z+Math.cos(ry)*.19,.085,b.mat('#4a6274',.85));
    b.box(x-Math.sin(ry)*.24,.2,z-Math.cos(ry)*.24,.16,.04,.24,b.mat('#6b7076',.9),ry,false);}
  b.groundPlane(-21,37,5.2,3.8,'woven',.18,.068); // street-performer mat + tip hat + guitar case
  b.cyl(-19.6,.1,38.2,.3,.34,.16,b.mat('#3a342c',.9),10);
  b.box(-22.4,.16,35.8,1.15,.24,.5,b.mat('#4c3826',.85),.5);}
 yield 'plaza south';
 // --- south forecourt: the spawn foreground was one empty grey slab field.
 // Trees/bench-planter pairs/inlay/leaf litter break it; centre walkway
 // (x -3..3), spawn (0,40), cafe interact (-22,48) and stalls stay clear.
 yield*ck();
 {for(const sd of[-1,1]){const w=sd<0; // east pair pinned by collision audit; west breaks the mirror
    // west tree z=51.6, not 48.4: at (-14.7,48.4) its trunk collider
    // sat 0.81m from the clothing-shop point (-14,48) — inside body
    // radius, so the shop prompt centre was inside a collider.
    b.tree(sd*(w?14.7:13.5),w?51.6:49.5,false,w?.9:1.05);
    b.bench(sd*(w?8.4:7.5),w?46.9:46.5,Math.PI+(w?.14:0));
    b.planter(sd*(w?8.4:7.5),w?49.4:48.85,w?.1:0,w?.94:1.05); // 1.27m visual gap east: 48.1 left a .52m slot that read passable but blocked
    if(!w)b.planter(sd*4.6,50.6,0,.95); // west twin dropped: one fewer duplicate planter at spawn
    b.cafeSet(sd*19.5,w?47.9:47,sd>0?3:5);b.umbrella(sd*19.5,w?47.9:47,0,w?1.55:1.7,CANVAS[sd>0?2:4],sd*.04);} // clear of cafe-row umbrellas + stalls
  for(let i=0;i<7;i++){const x=-18+i*6;if(Math.abs(x)<3)continue;b.bollard(x,53.2);}
  for(let i=0;i<9;i++){const a=Math.PI*(.18+i*.08); // inlay arc echoing fountain rings
    b.groundPlane(Math.cos(a)*25.5,24+Math.sin(a)*25.5,4.6,.44,'stone',-a,.052);}
  for(let i=0;i<80;i++){const x=(rnd()-.5)*46,z=41+rnd()*14; // fallen-leaf litter (r8 denser/bigger: foreground scale cue)
    if(Math.abs(x)<2.6&&z<48)continue;
    b.plane(x,.062,z,.16+rnd()*.2,.12+rnd()*.15,
      b.mat(['#6e6046','#5f543c','#545c44','#77684e'][i%4],.97),rnd()*3.14);}
  for(const [gx,gz] of [[-10,52],[10,52],[-19,44],[19,44]] as [number,number][])
    {b.box(gx,.07,gz,1.1,.04,.7,b.mat('#3e4448',.6,.5),0,false); // drain grates
     for(let k=0;k<4;k++)b.box(gx-.36+k*.24,.095,gz,.09,.03,.56,b.mat('#22282c',.7,.4),0,false);}
  for(let i=0;i<8;i++){const x=-21+i*6; // ground lights along south edge
    b.cyl(x,.058,51.8,.06,.06,.03,b.mat('#cbb98e',.4,0,.1),8,0,0,false);}}
 // plaza density v4: the south foreground and east/west aprons were empty
 // paving. Cafe pairs, bench-planter groups and a two-tone granite checker
 // inlay fill them; centre walkway (x -3..3), spawn (0,40), cafe interact
 // (-22,48), stalls and the fountain rings stay clear. Merged buckets only.
 yield*ck();
 {for(const sd of[-1,1]){const w=sd<0; // east bench-planter corridor pinned by audit; west breaks the mirror
    b.cafeSet(sd*(w?21.8:21),w?35.2:36,sd>0?2:6);b.umbrella(sd*(w?21.8:21),w?35.2:36,0,w?1.6:1.75,CANVAS[sd>0?1:3],sd*.04);
    b.bench(sd*(w?19.9:19),w?21.4:20.5,sd>0?-1.15:1.02);b.planter(sd*(w?21.3:20.6),w?19.5:18.6,sd*.5,w?.92:1.05);
    if(!w)b.planter(sd*12,42,0,1.05);b.planter(sd*(w?25.1:26),w?43.7:44.5,w?.22:0,w?.9:1);
    b.bench(sd*(w?18.1:19),w?43.5:42.9,Math.PI+(w?-.11:0));b.planter(sd*18,45.6,0,1); // 1.14m bench-planter gap (was .52m slot), staggered clear of cafe chairs + NPC leisure anchor (-16,47)
    b.tree(sd*(w?28.1:29),w?34.6:33,false,w?1.03:.9);}
  // two-tone granite inlay across the south apron (texture planes, 2 tri
  // each). r8: axis-aligned concrete/pavement squares were tone-identical
  // to the field = invisible. Alternate cells become rotated stone
  // diamonds (inscribed, no corner overlap) so the spawn foreground has
  // a real pattern rhythm against the slab grid.
  for(let ix=-3;ix<4;ix++)for(let iz=0;iz<2;iz++){
    if(ix===0)continue; // centre walkway stays plain
    if((ix===2&&iz===0)||(ix===-1&&iz===1)||(ix===-3&&iz===0))continue; // worn-away squares: not a chessboard
    if((ix+iz)%2)b.groundPlane(ix*4.6,47.6+iz*4.6,1.65,1.65,'pavement',Math.PI/4,.054); // r30b: 2.1m cobble diamond was the loudest foreground rug at spawn; smaller slab medallion keeps the rhythm
    else b.groundPlane(ix*4.6,47.6+iz*4.6,4.6,4.6,'concrete',0,.05);}
  for(const sd of[-1,1])for(let i=0;i<3;i++) // radial inlay spokes, east/west aprons
    b.groundPlane(sd*(23.5+i*3.4),24,3.2,.5,'stone',0,.052);}
 // bus stop shelter, route sign, bench, ad panel
 yield*ck();
 {const x=-34,z=19;b.box(x,.18,z,7,.36,3,b.mat('#918b7e',.9));b.surfRect('bus-platform',x,z,3.5,1.5,.36);b.collider(x,z,3.5,1.5,.34);
  for(const dx of[-3.2,3.2]){yield*ck();b.cyl(x+dx,1.7,z-1.1,.09,.09,3.4,b.mat('#4a6274',.45,.55),8);}
  b.box(x,3.5,z,7.6,.18,3.4,b.mat('#4d6b62',.6,.3));b.box(x,1.8,z-1.25,6.8,2.6,.1,b.mat('#7fa8b8',.18,.3));
  b.collider(x,z-1.25,3.45,.18,3.1);for(const dx of[-3.2,3.2])b.colliderCircle(x+dx,z-1.1,.15,3.4);
  b.colliderCircle(x+4.6,z,.14,3);
  b.signPlane('VỊNH DƯƠNG\nXANH','#245b43',x-2.1,1.85,z-1.17,1.7,1.5,0,0);
  b.bench(x,z-.3,0);b.sign('BẾN XE ÁNH DƯƠNG',x,4.15,z+.4,5.6,0,'#173f4f');
  b.box(x+4.6,1.5,z,.14,3,.14,b.mat('#4a5157',.5,.5));b.sign('TUYẾN 01 • 05 • 12',x+4.6,3.1,z,2.6,.4,'#245b43');}
 // news kiosk + magazine rack
 yield*ck();
 {const x=30,z=44;b.box(x,1.25,z,3.6,2.5,2.6,b.mat('#4a6274',.6,.25));b.box(x,2.72,z,4.3,.22,3.3,b.mat('#a8895a',.65));
  b.box(x,1.35,z+1.36,3.1,1.5,.1,b.mat('#2c4a57',.18,.3));
  for(let i=0;i<8;i++){yield*ck();b.box(x-1.3+(i%4)*.85,.75+Math.floor(i/4)*.85,z+1.48,.62,.72,.06,b.mat(['#a85a4c','#d3b26a','#5d7d84','#7d9a5e'][i%4],.8));}
  b.sign('SẠP BÁO SAO MAI',x,3.25,z+1.2,4.2,0,'#7a3326');b.collider(x,z,2,1.6,3.4);}
 // bike rack with parked bikes + scooter row along the south street
 yield*ck();
 for(let i=0;i<6;i++){yield*ck();const x=-44+i*2.1;b.tube(x,0,50.6,x,.85,50.6,.045,b.mat('#6f7578',.4,.65),6);
   b.tube(x,.85,50.6,x,.85,51.7,.045,b.mat('#6f7578',.4,.65),6);b.tube(x,.85,51.7,x,0,51.7,.045,b.mat('#6f7578',.4,.65),6);}
 yield*ck();
 b.bike(-43,51.2,.12,'#9a5a48');b.bike(-40.8,51.2,-.08,'#4d6b62');b.bike(-38.6,51.2,.2,'#a8895a');b.bike(-36.4,51.2,0,'#4a6274');
 yield*ck();
 b.scooter(38,51.5,.05,'#9a5a48');b.scooter(40.6,51.5,-.06,'#ddd6c6');b.scooter(43.2,51.5,.1,'#4a6274');b.scooter(45.8,51.5,0,'#3f5a4a');
 yield*ck();
 for(const [px2,pz2,pw,pd] of [[41,49.9,13,.24],[41,53.1,13,.24],[34.6,51.5,.24,3.4],[47.4,51.5,.24,3.4]] as [number,number,number,number][])
   b.plane(px2,.075,pz2,pw,pd,b.mat('#8f8874',.85)); // parking bay outline, worn paint
 // bins, hydrant, manholes, bollard row, flag banners
 yield*ck();
 for(const [x,z] of [[-18,33],[18,33],[-24,47],[24,47],[-12,15],[12,15]] as [number,number][]){yield*ck();
   b.cyl(x,.44,z,.33,.27,.88,b.mat('#2c4636',.62,.3),11);
   b.cyl(x,.9,z,.35,.35,.07,b.mat('#22382b',.6,.35),11);
   b.sphere(x,.96,z,.3,b.mat('#2c4636',.62,.3),1,.42,1,1);
   b.cyl(x,.62,z,.325,.315,.05,b.mat('#c9a45e',.45,.5),11);b.colliderCircle(x,z,.4,1.05);}
 yield*ck();
 b.cyl(-15.5,.42,18,.24,.3,.84,b.mat('#84504a',.55,.3),10);b.sphere(-15.5,.95,18,.22,b.mat('#8a554c',.55,.3),1,.8,1);
 yield*ck();
 b.cyl(-15.5,.62,18,.34,.34,.14,b.mat('#8a4632',.55,.3),10);b.colliderCircle(-15.5,18,.36,1.05);
 yield*ck();
 for(const [x,z] of [[-8,12],[14,58],[-30,58],[40,20]] as [number,number][]){yield*ck();b.cyl(x,.075,z,.62,.62,.05,b.mat('#4a5157',.55,.55),12);}
 yield*ck();
 for(let i=0;i<8;i++){yield*ck();const x=-42+i*12;if(Math.abs(x)<8)continue;b.colliderCircle(x,54,.15,6.8);b.cyl(x,3.4,54,.07,.09,6.8,b.mat('#9aa0a3',.4,.6),8);
   const bc=['#9a5a48','#4d6b62','#a8895a'][i%3];
   b.tube(x,6.55,54,x+1.5,6.55,54,.035,b.mat('#4a5157',.5,.55),5); // banner arm
   b.box(x+.82,5.35,54,1.24,2.3,.05,b.mat(bc,.88),.03); // fabric banner
   b.box(x+.82,4.32,54,1.24,.16,.06,b.mat('#e6ddc8',.88),.03); // hem stripe
   b.signPlane('ÁNH DƯƠNG',bc,x+.82,5.95,54.045,1.14,.3,0,0);
   b.signPlane('ÁNH DƯƠNG',bc,x+.82,5.95,53.955,1.14,.3,0,Math.PI);
   b.signPlane('VỊNH DƯƠNG',bc,x+.82,5.3,54.045,1.14,.3,0,0);
   b.signPlane('VỊNH DƯƠNG',bc,x+.82,5.3,53.955,1.14,.3,0,Math.PI);}
 // street density: planter rows, parked scooters/bikes, crates along both plaza streets
 yield*ck();
 for(let i=0;i<9;i++){yield*ck();const x=-40+i*10;
   if(Math.abs(x)>7&&Math.abs(x)!==10&&Math.abs(x)!==20)b.planter(x,19.5,0,.95); // x=+-10 hit fountain ring; x=+-20 overlapped bench(+-19,20.5)+planter(+-20.6,18.6)
   if(i%2===0&&Math.abs(x)>12)b.scooter(x+3.4,16.8,.04,['#8a5a4e','#ddd6c6','#4a6274','#5d6e62'][i%4]);
   if(i%3===1&&x!==30)b.bollard(x-3.6,47.5); // x=30 bollard landed on the cafe corner / car spawn
   if(i%2===1)b.planter(x,50.5,0,.9);}
 yield*ck();
 b.bike(-31,47.8,.15,'#8a5a4e');b.bike(-29.2,47.8,-.06,'#4d6b62');b.scooter(31,47.6,.08,'#ddd6c6');
 // second crosswalk + stop lines on the east-west road
 yield*ck();
 for(let i=0;i<6;i++){yield*ck();b.plane(52,.085,7+i*2.2,7.5,1.15,b.mat(i%2?'#8f8874':'#9c9480',.85));}
 yield*ck();
 b.plane(-24,.085,12,.9,11,b.mat('#8f8874',.85));
 // river promenade + bridge
 yield*ck();
 b.box(92,.35,58,105,.7,7,b.mat('#918b7e',.9));b.surfRect('promenade',92,58,52.5,3.5,.7);
 for(const sx of[84,128])b.surfSteps('promenade-steps-n',sx,52.9,0,1,4,0,.7,2);
 for(const sx of[70,102,132])b.surfSteps('promenade-steps-s',sx,63.1,0,-1,4,0,.7,2);
 for(let i=0;i<12;i++)b.lamp(48+i*8,61.5,0,-1); // r36b arm north over promenade/street
 yield*ck();
 b.box(112,3.2,22,7,.8,58,b.mat('#8a6a4e',.75));for(const dx of[-3.2,3.2])b.box(112+dx,4.3,22,.25,1.5,58,b.mat('#4a6274',.45,.5));
 b.surfRect('bridge-deck',112,22,3.5,29,3.6);
 b.collider(112,22,3.5,29,3.58,2.75); // deck body: walk/drive under, never through
 for(const dx of[-3.2,3.2])b.collider(112+dx,22,.2,29,5.05,3.55); // rails only block on deck
 b.surfSteps('bridge-steps-s',112,54.5,0,-1,3.2,.7,3.6,5,.7); // promenade -> deck
 b.surfSteps('bridge-steps-n',114.4,-13.3,0,1,3.2,0,3.6,7,.9); // ground -> deck (east of the corner lot)
 yield 'Phố Cũ Vĩnh An';
 // --- Phố Cũ Vĩnh An ---
 yield*ck();
 b.sign('CHỢ VĨNH AN',-185,7.2,2,12.5,0,'#7a3326');b.box(-185,6.2,1.6,20,1.2,1.2,b.mat('#8a4632',.8));for(const dx of[-9,9]){b.box(-185+dx,3,1.6,1.1,6,1.1,b.mat('#6b4a32',.85));b.collider(-185+dx,1.6,.62,.62,6);}
 yield*ck();
 const oldSigns=['CƠM TẤM DÌ TƯ','SỬA XE ANH HÙNG','TẠP HÓA CÔ LAN','HỦ TIẾU NAM VANG','TIỆM MAY XƯA','CHÈ BA MÀU','ĐIỆN NƯỚC MINH PHÁT','QUÁN ỐC ĐÊM'];
 yield*ck();
 for(let i=0;i<30;i++){yield*ck();const row=i%3,col=Math.floor(i/3);const x=-238+col*12+(row%2)*3,z=8+row*25+(i%2)*3;if(Math.abs(x+185)<10&&row===1)continue;
   if(Math.abs(x+185)<8&&row===2)continue; // keep the district arrival point out of a wall (audit 02)
   if(row===1&&x>-190)continue; // main road (-185,35)->(-95,22) runs through this row: buildings here walled the street
   b.building(x,z,9.5,11,11+((i*5)%17),i+2,oldSigns[i%oldSigns.length],i%7===0);}
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();b.stall(-214+i*10+(i===2?-2:0),52, // i=2 shifted west so its crate clears the rural lane
     ['RAU SẠCH','TRÁI CÂY','BÁNH CUỐN','CÁ TƯƠI','HOA TƯƠI','ĐỒ KHÔ','NƯỚC MÍA'][i],['#55684c','#a8895a','#8a5a4a','#4d6266','#7d6468','#6e5a42','#5c6e54'][i]);} // r10: faded canvas, was pink toy canopy
 yield*ck();
 b.path([[-225,78],[-198,66],[-185,82],[-158,70]],5.5); // motorbike alley / shortcut
 yield*ck();
 b.interact('market-help','Giúp tiểu thương chợ Vĩnh An',-185,48,'job');b.interact('old-house','Khám phá nhà cổ Vĩnh An',-205,30,'secret');

 // courtyard where the row breaks: gate, shade tree, stools, pots (arrival point stays open)
 yield*ck();
 b.fenceRun(-196,52.5,-192.5,52.5,'wood');b.fenceRun(-180,52.5,-174,52.5,'wood'); // gap aligns with stall gap x=-189 the rural lane uses
 yield*ck();
 b.tree(-191,61,false,1.05);b.bush(-178,60,1.1,true);
 yield*ck();
 for(const [x,z,c] of [[-188,55,'#4a6274'],[-186.8,56.2,'#9a5a48'],[-182,55,'#4d6b62']] as [number,number,string][]){yield*ck();
   b.box(x,.24,z,.46,.09,.46,b.mat(c,.7));for(const dx of[-.17,.17])for(const dz of[-.17,.17])b.box(x+dx,.11,z+dz,.07,.22,.07,b.mat(c,.7));}
 yield*ck();
 b.cyl(-183.5,.42,54,.34,.26,.84,b.mat('#9a5a44',.9),10);b.bush(-183.5,54,.75,true,.52);
 // tangled power poles + sagging wire web over both old streets, lanterns on cross spans
 yield*ck();
 for(const z of[20.5,45.5]){const poleXs=Array.from({length:8},(_,i)=>b.clearSignX(-232+i*13.5,z));
  for(let i=0;i<8;i++){const x=poleXs[i];
   b.cyl(x,3.6,z,.11,.15,7.2,b.mat('#4c4238',.9),7);b.colliderCircle(x,z,.2,7.2);b.box(x,6.9,z,2.6,.14,.14,b.mat('#4c4238',.9));
   b.box(x,6.35,z,1.9,.12,.12,b.mat('#4c4238',.9));
   if(i<7){b.wire(x,7.05,z,poleXs[i+1],7.05,z,.8,.018);}}} // poles shifted clear of shop/blade sign faces, wires follow
 yield*ck();
 for(let i=0;i<7;i+=3){yield*ck();const x=-226+i*13.5;
   b.wire(x,6.6,20.5,x+4,6.2,45.5,1.15,.016);
   for(let k=1;k<=4;k++){yield*ck();const [lx,ly,lz]=b.wirePoint(x,6.6,20.5,x+4,6.2,45.5,1.15,k/5);
     b.lantern(lx,ly-.5,lz,['#a85a4c','#b98f56','#8a6274','#5d7d84'][(i+k)%4],.92);}}
 // laundry lines across the north street
 yield*ck();
 for(const x of[-218,-196,-164]){yield*ck();b.wire(x,6.4,14.5,x+2,6.1,27,.55,.02);
   for(let k=0;k<5;k++){yield*ck();const [lx,ly,lz]=b.wirePoint(x,6.4,14.5,x+2,6.1,27,.55,.14+k*.18);
     b.box(lx,ly-.55,lz,.85,1.05,.05,b.mat(['#ddd6c6','#7fa8b8','#b98a92','#d3b26a','#7d9a5e'][k],.9),.25);}}
 // perpendicular hanging signs (read along the street, not just across it)
 yield*ck();
 for(let i=0;i<9;i++){yield*ck();const x=-230+i*11.5,z=i%2?39.2:14.8;
   b.tube(x,4.6,z,x,4.6,z+(i%2?1.6:-1.6),.04,b.mat('#3e4548',.45,.6),6);
   b.sign(oldSigns[i%oldSigns.length],x,3.85,z+(i%2?1.7:-1.7),2.5,Math.PI/2,['#7a3326','#245b43','#173f4f','#5a3d73'][i%4]);}
 // alley-edge props: crates, baskets, pots, parked bikes/scooters, stools
 yield*ck();
 for(let i=0;i<14;i++){yield*ck();const x=-234+i*7.4,z=i%2?42.6:16.6;if(Math.abs(x+185)<7||Math.abs(x+176)<5)continue;
   if(i%4===0)b.crateStack(x,z,3,i*.4);else if(i%4===1){b.cyl(x,.4,z,.42,.3,.8,b.mat('#a07a52',.92),10);b.cyl(x,.78,z,.45,.43,.1,b.mat('#8a6a44',.92),10);b.contact(x,z,.95);b.bush(x,z,.7,i%8===1,.5);}
   else if(i%4===2)b.barrel(x,z,['#4a6274','#4d6b62','#7a4a6b'][i%3]);
   else{b.cyl(x,.3,z,.52,.36,.6,b.mat('#a8895a',.95),9);b.contact(x,z,.95);
     b.leafCluster(x,.68,z,.4,b.mat(LEAF[2],.95),1.15,.55,1.05);
     b.leafCluster(x+.28,.6,z+.2,.26,b.mat(LEAF[3],.95),1.1,.55,1);}} // basket of greens
 yield*ck();
 for(const x of[-216,-196,-174,-156]){yield*ck();b.planter(x,47.5,0,.95);b.tree(x+5,15.5,false,.82);}
 yield*ck();
 b.scooter(-206,43.5,.15,'#ddd6c6');b.scooter(-204.2,43.5,-.1,'#4a6274');b.bike(-158,16.9,1.35,'#9a5a48');
 yield*ck();
 b.bike(-156.4,16.9,1.5,'#4d6b62');b.scooter(-140,43.8,.2,'#a8895a');
 // market dressing: ground mats, produce crates, parasols, lantern row over stalls
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();const x=-214+i*10;
   // woven market mat: muted field, border stripes, worn centre — not a red carpet
   b.groundPlane(x,56.5,7.5,3.6,'woven',(i%3-1)*.03,.065);
   b.plane(x,.078,56.5,7.5,.28,b.mat('#5d4c36',.96));
   b.crateStack(x-3.4,55.6,2,i);b.cyl(x+3.5,.42,55.8,.36,.3,.84,b.mat('#4a6274',.6,.3),10);
   if(i%2===0)b.umbrella(x+2.6,57.5,0,2.05,CANVAS[(i+2)%CANVAS.length],.04);}
 yield*ck();
 b.wire(-220,5.4,50,-150,5.4,50,1.6,.016);
 yield*ck();
 for(let i=0;i<13;i++){yield*ck();const [lx,ly,lz]=b.wirePoint(-220,5.4,50,-150,5.4,50,1.6,(i+.5)/13);
   b.lantern(lx,ly-.48,lz,['#a85a4c','#b98f56','#5d7d84'][i%3],1);}
 // old-house gate by the secret point + small street shrine to the south-east
 yield*ck();
 b.box(-209,1.5,24,.5,3,.5,b.mat('#8a6a52',.9));b.box(-201,1.5,24,.5,3,.5,b.mat('#8a6a52',.9));
 b.collider(-209,24,.32,.32,3);b.collider(-201,24,.32,.32,3);
 yield*ck();
 b.box(-205,3.25,24,9.4,.45,.8,b.mat('#6b4632',.88));b.box(-205,3.62,24,7.6,.32,.65,b.mat('#9a5a44',.9));
 yield*ck();
 b.sign('NHÀ CỔ VĨNH AN',-205,2.55,24.5,4.6,0,'#5a3d2a');b.lantern(-208.4,2.5,24.6,'#a85a4c',1);b.lantern(-201.6,2.5,24.6,'#a85a4c',1);
 yield*ck();
 {const x=-148,z=72;b.box(x,.35,z,7,.7,6,b.mat('#8a8578',.9));
  for(const dx of[-2.8,2.8])for(const dz of[-2.2,2.2])b.cyl(x+dx,2.2,z+dz,.24,.28,3.6,b.mat('#7a3326',.75),10);
  b.box(x,2.1,z-2.4,6.4,3.4,.4,b.mat('#c7b3a0',.88));
  b.box(x,4.55,z,8.4,.3,6.6,b.mat('#6b4632',.88));b.box(x,5.25,z,6.2,.28,4.6,b.mat('#9a5a44',.9));
  b.box(x,5.85,z,4,.26,2.8,b.mat('#7d4f3a',.9));b.cyl(x,1.15,z+.6,.55,.7,.9,b.mat('#8a6a52',.85),12);
  b.sphere(x,1.75,z+.6,.4,b.mat('#d8d2c0',.9),1,.5,1,0);
  b.lantern(x-3.4,3.6,z+2.6,'#a85a4c',1.1);b.lantern(x+3.4,3.6,z+2.6,'#a85a4c',1.1);
  b.sign('ĐÌNH VĨNH AN',x,3.9,z+2.75,4.8,0,'#7a3326');
  b.surfRect('shrine-platform',x,z,3.5,3,.7);b.collider(x,z,3.5,3,.68);
  b.collider(x,z-1,3.2,2.2,6); // shrine interior/altar stays sealed
  for(const dx of[-2.8,2.8])b.colliderCircle(x+dx,z+2.2,.3,4.2);
  b.surfSteps('shrine-step',x,z+3.8,0,-1,3,0,.7,1);}
 yield 'Vịnh Lam';
 // --- Vịnh Lam ---
 yield*ck();
 b.groundPlane(205,54,150,34,'pavement',0,.035);
 yield*ck();
 for(let i=0;i<11;i++){yield*ck();const x=145+i*12,z=36+(i%2)*10;b.building(x,z,11+(i%3)*1.6,10+(i%2)*2.5,11+((i*6)%19),i+1,i%3?'KHÁCH SẠN BIỂN XANH':'HẢI SẢN VỊNH LAM',i%8===0,(i%3-1)*.03,false);}
 // palm clusters framing (not sprinkled over) the beach: boardwalk ends, huts, pier head
 yield*ck();
 for(const [x,z] of [[142,124],[146,132],[158,118],[176,124],[196,117],[236,132],[248,118],[268,126],[276,138],[150,168],[262,166],[286,104],[138,104],[232,108]] as [number,number][]){yield*ck();
   b.tree(x+(rnd()-.5)*3,z+(rnd()-.5)*3,true,.85+rnd()*.4);}

 // boardwalk: weathered planks on joists + posts sunk in sand, edge beams, contact shade
 yield*ck();
 b.plane(210,.05,128,134,7.4,b.mat('#9a8668',.97)); // trampled sand strip under/around deck
 yield*ck();
 b.deckBox(210,.36,128,132,.2,5.6,'wood',true,true); // weathered crosswise planks
 yield*ck();
 b.box(210,.3,125.28,132,.5,.4,b.mat('#5d4a36',.92));b.box(210,.3,130.72,132,.5,.4,b.mat('#5d4a36',.92));
 b.surfRect('boardwalk-beam',210,125.28,66,.2,.55);b.surfRect('boardwalk-beam',210,130.72,66,.2,.55);
 yield*ck();
 for(let x=147;x<=273;x+=7.9){yield*ck();b.box(x,.14,128,.36,.3,5.9,b.mat('#54402e',.92)); // cross joists
   for(const dz of[-2.55,0,2.55])b.cyl(x,0,128+dz,.16,.19,.8,b.mat('#4e3d2c',.94),7);}
 yield*ck();
 for(let x=150;x<=270;x+=12){yield*ck();b.contact(x,128,4.6,.62,0,.07);}
 yield*ck();
 for(let x=154;x<=266;x+=16){yield*ck();if(x>=202&&x<=234)continue;b.lamp(x,126.2,0,1);b.bench(x+6,129.6,0);} // r36b arm south over promenade // keep coastal road (205,82)->(218,145) clear: lamp/bench row walled the race checkpoint approach
 yield*ck();
 b.sign('BÃI TẮM VỊNH LAM',246,2.5,123.9,3.7,0,'#245b6b'); // east of coastal road, was on race line
 yield*ck();
 for(const dx of[-1.65,1.65]){yield*ck();b.cyl(246+dx,1.15,123.9,.13,.16,2.3,b.mat('#4c4238',.8,.25),8);b.colliderCircle(246+dx,123.9,.2,2.3);}
 yield*ck();
 b.box(246,1.42,123.9,3.9,.14,.18,b.mat('#5d4a36',.88)); // timber rail under the board
 yield*ck();
 b.box(246,3.02,123.9,4.15,.12,.55,b.mat('#6b4a32',.88)); // weather cap over the board
 yield*ck();
 b.box(246,2.92,124.12,4.15,.16,.08,b.mat('#54402e',.9)); // braces/plinth under the sign (were orphaned at x=224 when sign moved east)
 yield*ck();
 b.tube(244.2,.25,124.6,245.2,1.9,123.95,.05,b.mat('#5d4a36',.88),6); // diagonal braces
 yield*ck();
 b.tube(247.8,.25,124.6,246.8,1.9,123.95,.05,b.mat('#5d4a36',.88),6);
 yield*ck();
 b.contact(246,124,2.6,.5);
 yield*ck();
 b.box(246,.16,123.9,4.4,.32,.7,b.mat('#7d786a',.94));b.surfRect('sign-plinth',246,123.9,2.2,.35,.32);
 // beach huts: stilt platform, woven walls, thatch roof, counter, surfboard rack
 yield*ck();
 const hut=(x:number,z:number,label:string,color:string)=>{
   b.box(x,.55,z,7,.35,5.6,b.mat('#8a6a4e',.88));b.surfRect('hut-platform',x,z,3.5,2.8,.725);
   for(const dx of[-3.1,3.1])for(const dz of[-2.4,2.4])b.cyl(x+dx,.25,z+dz,.14,.16,1.1,b.mat('#5d4630',.9),7);
   b.texBox(x,2.1,z-1.9,6.4,2.9,.35,'woven',0,.78);b.texBox(x-3.05,2.1,z,.35,2.9,4.1,'woven',0,.78);
   b.texBox(x+3.05,2.1,z,.35,2.9,4.1,'woven',0,.78);
   for(let i=0;i<7;i++)b.box(x-2.7+i*.9,2.1,z-2.1,.09,2.9,.06,b.mat('#8d7f5e',.95)); // woven wall battens
   for(const sd of[-1,1])for(let i=0;i<5;i++)b.box(x+sd*3.26,2.1,z-1.6+i*.8,.06,2.9,.09,b.mat('#8d7f5e',.95));
   b.box(x,1.35,z+2.1,6.2,.18,1.1,b.mat('#65503a',.88)); // counter
   for(const dx of[-2.9,2.9])b.cyl(x+dx,2.2,z+2.5,.1,.1,3.4,b.mat('#54402e',.92),7);
   for(const sd of[-1,1]){const g=b.uvScale(new THREE.BoxGeometry(8.3,.16,4.1),3.2,1.6); // woven thatch, not flat slab
     b.addGeo(g,b.groundMat('woven'),x,4.62,z+sd*1.62,sd*.42,0,0);
     for(let k=0;k<4;k++)b.box(x,4.62+Math.sin(sd*.42)*(1.5-k*.95)*sd*-1,z+sd*(.35+k*.95),8.34,.05,.14,b.mat('#7d6f4e',.97),0,false);} // thatch courses
   b.box(x,5.42,z,8.3,.22,.6,b.mat('#7d6f4e',.97)); // ridge cap
   for(let i=0;i<5;i++){b.cyl(x-2.2+i*1.1,1.62,z+2.1,.17,.2,.36,b.mat(['#c98a4a','#7d9a5e','#b06a52','#d3b26a','#5d7d8a'][i],.82),8);
     b.cyl(x-2.2+i*1.1,1.86,z+2.1,.025,.025,.16,b.mat('#d8cdb4',.8),5);} // drinks with straws
   b.contact(x,z,4.4,.78);
   b.sign(label,x,3.28,z+3.02,4.6,0,color);b.collider(x,z,3.4,2.6,5.4);};
 hut(162,140,'NƯỚC DỪA BÃI LAM','#245b43');hut(196,138,'HẢI SẢN TƯƠI SỐNG','#7a3326');hut(262,140,'CHO THUÊ VÁN LƯỚT','#245b6b');
 // surfboards leaning on a rack + one stuck in the sand
 yield*ck();
 const surf=(x:number,z:number,ry:number,color:string,lean=.32)=>{
   const g=new THREE.SphereGeometry(1,8,6);g.scale(.4,1.6,.085);g.rotateX(lean);g.rotateY(ry);g.translate(x,1.45,z);
   b.pushGeo(g,b.mat(color,.45,.06),x,z,true);
   const g2=new THREE.SphereGeometry(1,7,5);g2.scale(.12,1.45,.095);g2.rotateX(lean);g2.rotateY(ry);g2.translate(x,1.45,z+.02);
   b.pushGeo(g2,b.mat('#d8cdb4',.52),x,z,false);b.contact(x,z,.75);b.colliderCircle(x,z,.42,2.6);};
 surf(257.6,144.6,.2,'#a85a4c');surf(258.7,144.8,.1,'#5d7d8a');surf(259.8,144.6,0,'#c9b284');surf(266.4,144.7,-.15,'#5d7a68');
 surf(228,158,.7,'#b07a52',.12);
 yield*ck();
 b.tube(256.8,1.5,144.2,261,1.5,144.2,.05,b.mat('#6b4a32',.85),6);
 // lifeguard towers with ramp, rails, rescue ring and flag
 yield*ck();
 const lifeguard=(x:number,z:number)=>{
   for(const dx of[-1.3,1.3])for(const dz of[-1.1,1.1])b.tube(x+dx*.7,0,z+dz*.7,x+dx,3.4,z+dz,.11,b.mat('#c9bda2',.8),7);
   b.box(x,3.55,z,3.6,.28,3.2,b.mat('#a85a4c',.72));
   b.box(x,4.6,z-.9,3.2,1.9,.3,b.mat('#c9bda2',.82));b.box(x-1.45,4.6,z,.3,1.9,2.1,b.mat('#c9bda2',.82));
   b.box(x+1.45,4.6,z,.3,1.9,2.1,b.mat('#c9bda2',.82));
   b.box(x,4.75,z+1.05,2.6,1.15,.12,b.mat('#2c4a57',.18,.3));
   for(const sd of[-1,1]){const g=new THREE.BoxGeometry(4.3,.13,2.6);
     b.addGeo(g,b.mat('#9a5a48',.85),x,6.05,z+sd*.95,sd*.5,0,0);}
   b.tube(x-1.5,3.6,z+1.6,x-1.5,.1,z+6.4,.07,b.mat('#7a6248',.9),6);
   b.tube(x+1.5,3.6,z+1.6,x+1.5,.1,z+6.4,.07,b.mat('#7a6248',.9),6);
   for(let i=0;i<7;i++){const top=3.305-i*.48;b.box(x,3.25-i*.48,z+2.2+i*.68,3,.11,.62,b.mat('#8a6f4e',.9));
     b.surfRect('lifeguard-tread',x,z+2.2+i*.68,1.5,.35,top); // surface overlaps next tread: .31 left a .06 gap where floor fell to ground and the climb broke
     b.collider(x,z+2.2+i*.68,1.5,.31,top-.02,top-.11);} // tread body: no walk-through, pass under high treads
   b.surfRect('lifeguard-deck',x,z,1.8,1.6,3.69);b.surfRect('lifeguard-landing',x,z+1.78,1.5,.34,3.69); // bridge tread->deck gap
   b.addGeo(new THREE.TorusGeometry(.48,.15,6,12),b.mat('#d8cdb4',.72),x+1.75,4.4,z+.4,0,Math.PI/2,0);
   b.addGeo(new THREE.TorusGeometry(.48,.16,6,12,1.5),b.mat('#a85a4c',.72),x+1.75,4.4,z+.4,0,Math.PI/2,0);
   b.contact(x,z,2.6);
   b.cyl(x,7.3,z,.04,.04,2.4,b.mat('#6f7578',.45,.6),6);b.box(x+.62,8.15,z,1.25,.62,.05,b.mat('#a85a4c',.8));
   b.sign('CỨU HỘ',x,3.05,z+1.72,2.2,0,'#9a5a48');b.collider(x,z,1.9,1.7,3.65);
   b.collider(x,z-.9,1.6,.18,5.6);for(const sd of[-1,1])b.collider(x+sd*1.45,z,.18,1.1,5.6);
   b.collider(x,z+1.05,1.35,.12,5.35);}; // cabin walls/glass; stair flight is the entry
 lifeguard(178,156);lifeguard(246,154);
 // volleyball court: sand lines, posts, net, ball, score flip board
 yield*ck();
 {const cx=230,cz=162;b.plane(cx,.06,cz,17,9.5,b.mat('#cbb28a',.96));
  for(const [lx,lz,w2,d2] of [[0,-4.6,17,.26],[0,4.6,17,.26],[-8.4,0,.26,9.5],[8.4,0,.26,9.5]] as [number,number,number,number][]){yield*ck();
    b.plane(cx+lx,.09,cz+lz,w2,d2,b.mat('#ddd6c6',.85));}
  for(const dz of[-5.4,5.4]){yield*ck();b.cyl(cx,1.35,cz+dz,.07,.09,2.7,b.mat('#4a6274',.45,.55),8);b.collider(cx,cz+dz,.2,.2,2.8);}
  b.addGeo(b.uvScale(new THREE.PlaneGeometry(10.8,1.05),6,1),b.netMat('#cfc9b8'),
    cx,2.05,cz,0,Math.PI/2,0,1,1,1,false);
  b.sphere(cx+3.4,.32,cz+2.6,.32,b.mat('#ddd6c6',.62),1,1,1,1);
  b.sphere(cx+3.4,.32,cz+2.6,.325,b.mat('#5d7d8a',.62),.55,1,.55,1);
  b.box(cx-9.6,.85,cz,.14,1.7,1.3,b.mat('#2d3438',.6));b.sign('12:09',cx-9.6,1.45,cz+.72,1.5,0,'#173f4f');
  b.collider(cx-9.6,cz,.16,.7,1.75);}
 // towels, parasols, beach bags, coolers — lived-in sand, clear of court/boardwalk
 yield*ck();
 const towelSpots:[number,number,number][]=[[154,158,.4],[168,166,-.3],[188,162,.9],[204,170,.2],[232,166,-.6],[254,164,.5],[270,156,-.2],[160,150,1.2],[240,172,.8],[206,158,-1]];
 towelSpots.forEach(([x,z,ry],i)=>{
   b.groundPlane(x,z,1.15,2.3,'woven',ry,.07);
   b.plane(x,.078,z,.85,2.05,b.mat(['#a87a6a','#6d8288','#c9b284','#6d8474','#9a7d84'][i%5],.95),ry);
   b.plane(x,.085,z,.3,2.3,b.mat('#e0d8c6',.95),ry);
   if(i%2===0)b.umbrella(x+1.35,z-.6,0,2.05,CANVAS[(i+1)%CANVAS.length],.07);
   b.cooler(x-.95,z+.7,ry+.4,['#5d6e66','#9a5a48','#c9bda2','#6d7a72'][i%4]);
   b.contact(x,z,1.15,1.5,ry);});
 // beached + anchored fishing boats, nets drying on poles, fish crates
 yield*ck();
 b.boat(158,176,.5,'#54626a',1.05);b.boat(274,172,-.7,'#7a4a3a',.95);b.boat(231,169,-.55,'#6e4a3a',.92);b.boat(264,198,.8,'#4d6b62',1,.12);
 yield*ck();
 b.boat(306,128,-.4,'#4d6b62',1.15,.12);b.boat(252,214,.9,'#9a5a48',1.1,.12);b.boat(196,222,2.4,'#54626a',1,.12); // r12b weathered hull, saturated blue read as floating box at horizon
 yield*ck();
 for(const [x,z] of [[150,170],[282,162]] as [number,number][]){yield*ck();
   for(const dx of[-3,3]){yield*ck();b.cyl(x+dx,1.3,z,.07,.09,2.6,b.mat('#6b4a32',.9),7);}
   b.wire(x-3,2.55,z,x+3,2.55,z,.4,.02);
   b.addGeo(b.uvScale(new THREE.PlaneGeometry(5.6,1.7),5,2),b.netMat('#7d8a72'),
     x,1.55,z,0,0,0,1,1,1,false);
   b.crateStack(x+4.2,z+1.2,3,.3);}
 // rocks + dune grass + wet-sand sheen strip at the waterline
 yield*ck();
 for(const [x,z,r] of [[288,112,2.6],[292,120,1.8],[284,104,1.5],[232,196,2.2],[246,200,1.6],[150,186,1.9],[140,180,1.3]] as [number,number,number][]){yield*ck();
   b.rock(x,z,r);}
 yield*ck();
 for(let i=0;i<84;i++){yield*ck();const x=138+rnd()*156,z=i%3===0?134.5+rnd()*4.5:i%3===1?170+rnd()*12:140+rnd()*28;
   if(Math.abs(x-210)<9&&z<132)continue;if(Math.abs(z-128)<4.6)continue;
   b.grassTuft(x,z,.75+rnd()*.75,true);
   if(i%6===0)b.rock(x+2,z+1.5,.35+rnd()*.6);
   if(i%5===0)b.leafCluster(x-2,.26,z-1,1+rnd()*1.1,undefined,1.4,.26,1.1);}
 yield*ck();
 for(const [x,z,r] of [[152,146,3.2],[186,150,2.6],[224,146,3.6],[258,150,2.8],[170,176,3.4],[244,178,3],[282,146,2.4]] as [number,number,number][]){
   b.cluster(x,.18,z,r,b.mat('#bfa87e',.98),1.5,.16,1); // low dune mounds break the flat sand
   b.surfDome('dune',x,z,r,.18+r*.16);}
 yield*ck();
 for(let i=0;i<8;i++){yield*ck();if(i>=1&&i<=4)continue;b.planter(156+i*15,72,0,.95);if(i%2===0)b.bike(162+i*15,68.5,.2,['#9a5a48','#4d6b62','#4a6274'][i%3]);} // road (95,38)->(205,82) crosses this row at x171-216
 yield*ck();
 b.wetSand(210,.045,183,190,7,'z',.33,.94,.38); // r43c gradient wet-sand, no straight stripe edge
 yield*ck();
 b.plane(210,.06,187.5,190,.7,b.mat('#c9c0aa',.55)); // r41b foam line thinner/duller: was a white paper strip
 yield*ck();
 b.wetSand(289,.045,120,8,120,'x',0,1,.38); // r43c east wet-sand gradient

 yield 'beach life layer';
 // --- beach life layer: palm groves at the back/ends, dune vegetation,
 // tide pools, scalloped foam, buoys, kayaks, sandcastle, footprints, kite.
 // Visual only (no new colliders); court/boardwalk/hut fronts stay clear.
 yield*ck();
 for(const [x,z] of [[134,116],[140,124],[136,140],[148,112],[166,114],[188,112],[198,108],[252,112],[272,114],[284,124],[288,140],[282,156],[144,156],[152,120]] as [number,number][]){yield*ck();
   b.tree(x+(rnd()-.5)*2.4,z+(rnd()-.5)*2.4,true,.9+rnd()*.45);}
 yield*ck();
 for(let i=0;i<26;i++){yield*ck();const x=140+rnd()*148,z=i%2?134.5+rnd()*4:171+rnd()*9; // sea-grape dune scrub (not on promenade)
   if(Math.abs(x-238)<7)continue;
   b.bush(x,z,.85+rnd()*.7,i%5===0);
   if(i%2===0)b.grassTuft(x+1.6,z+.8,1.05+rnd()*.6,true);
   if(i%3===0)b.leafCluster(x-1.8,.42,z-1,1.05+rnd()*.7,undefined,1.45,.34,1.15);} // pandan mats
 yield*ck();
 for(const [x,z,r] of [[168,181,2.6],[206,183,3.1],[248,180,2.4],[282,150,2.2],[286,168,2.7]] as [number,number,number][]){yield*ck();
   b.cyl(x,.055,z,r,r*1.06,.07,new THREE.MeshStandardMaterial({color:'#4a707c',roughness:.3,metalness:.02,envMapIntensity:.35,transparent:true,opacity:.9}),18,0,0,false); // tide pool
   b.addGeo(new THREE.TorusGeometry(r*.96,.07,4,20),b.mat('#e6e0d0',.6),x,.09,z,Math.PI/2,0,0,1,1,.72,false);}
 yield*ck();
 for(let i=0;i<34;i++){yield*ck();const x=136+i*4.6,z=186.6+Math.sin(i*1.7)*1.15; // scalloped foam edge
   b.sphere(x,.04,z,1.15+((i*37)%10)*.09,b.mat('#cfc8b4',.55),1.55,.07,.55,0);} // r41b foam scallops flatter/duller: solid white paper wedges on the sand
 yield*ck();
 for(let i=0;i<12;i++){yield*ck();const x=292.6+Math.sin(i*1.9)*1.1,z=96+i*7.4; // east shore foam
   b.sphere(x,.04,z,1.2,b.mat('#cfc8b4',.55),.55,.07,1.55,0);} // r41b east foam, same flatten
 yield*ck();
 for(let i=0;i<9;i++){yield*ck();const x=168+i*11.5,z=199+Math.sin(i*1.3)*2.2; // swim buoys + rope
   b.sphere(x,.3,z,.34,b.mat(i%2?'#ddd6c6':'#a85a4c',.55),1,.9,1,1);
   if(i<8)b.tube(x,.34,z,x+11.5,.34,199+Math.sin((i+1)*1.3)*2.2,.025,b.mat('#8a7a5e',.9),4);}
 yield*ck();
 for(let i=0;i<5;i++){yield*ck();const x=150+i*2.1; // kayak / SUP rack by the west hut
   // r12b: tapered hull (scaled ico) not a plain box — boxes read as blue crates on the sand
   b.addGeo(new THREE.IcosahedronGeometry(1,0),b.mat(['#a85a4c','#6d7f7a','#c9b284','#5d7a68','#b07a52'][i],.5),x,.55,148.5,0,.06,0,.4,.17,1.6);
   b.box(x,.72,148.5,.42,.1,1.5,b.mat('#3e4548',.6),.06);} // cockpit rim
 yield*ck();
 b.box(151.5,.35,146.6,9,.16,.3,b.mat('#6b4a32',.9));b.box(151.5,.35,150.4,9,.16,.3,b.mat('#6b4a32',.9));
 b.collider(151.5,148.5,4.6,1.75,1.0);
 yield*ck();
 {const x=196,z=174; // sandcastle with moat, towers, flag
  b.cyl(x,.22,z,1.7,1.95,.44,b.mat('#c4aa7c',.97),14);
  b.cyl(x,.75,z,.85,1.05,.95,b.mat('#cbb284',.97),12);
  for(const [dx,dz] of [[-1.15,-.8],[1.15,-.8],[-1.15,.85],[1.15,.85]] as [number,number][]){yield*ck();
    b.cyl(x+dx,.62,z+dz,.42,.52,1.05,b.mat('#c4aa7c',.97),10);}
  b.cyl(x,1.75,z,.03,.03,1.1,b.mat('#6b4a32',.9),5);
  b.box(x+.34,2.12,z,.68,.4,.04,b.mat('#a85a4c',.85),.2);
  b.cyl(x+2.3,.3,z+1.2,.3,.24,.6,b.mat('#5d7d8a',.6),9); // bucket + spade
  b.tube(x+2.7,.12,z+1.7,x+3.25,.3,z+2.15,.035,b.mat('#c9a45e',.7),5);
  b.contact(x,z,2.3);b.colliderCircle(x,z,1.85,1.3);}
 yield*ck();
 for(let i=0;i<22;i++){yield*ck();const t=i/22,x=176+t*44+Math.sin(t*9)*1.6,z=166+t*14; // footprint trail to the water
   b.plane(x+(i%2?.34:-.34),.072,z,.3,.52,b.mat('#9a8663',.97),.5+(i%2?.16:-.16));}
 yield*ck();
 for(let i=0;i<30;i++){yield*ck();const x=142+rnd()*146,z=142+rnd()*40; // shells + seaweed flecks
   if(Math.abs(x-216)<10&&Math.abs(z-152)<7)continue;
   if(i%3)b.sphere(x,.07,z,.11+rnd()*.1,b.mat(['#e0d8c6','#c9b8a4','#b98a92'][i%3],.8),1,.45,1.25);
   else b.leafCluster(x,.12,z,.55+rnd()*.5,undefined,1.5,.2,1.1);}
 yield*ck();
 {const x=258,z=162; // picnic cluster: blanket, basket, cooler, shade sail
  b.groundPlane(x,z,3.4,2.6,'woven',.3,.07);
  b.box(x-.9,.34,z+.5,.85,.55,.6,b.mat('#a07a52',.9),.3);
  b.box(x+.95,.32,z-.6,.8,.52,.55,b.mat('#ddd6c6',.6),.3);
  b.box(x+.95,.62,z-.6,.84,.1,.59,b.mat('#7a8a80',.55),.3); // r12b muted lid, was saturated blue slab
  for(const [dx,dz] of [[-2.6,-1.8],[2.6,-1.8],[0,2.4]] as [number,number][]){yield*ck();
    b.cyl(x+dx,1.15,z+dz,.05,.06,2.3,b.mat('#6b4a32',.9),6);}
  b.addGeo(new THREE.CylinderGeometry(.2,3.1,1.15,3,1,true),b.umbrellaMat('#c2b498'),x,2.75,z,0,.5,0);}
 yield*ck();
 {const x=182,z=146; // kite in the sunset sky + string to a sand anchor
  b.addGeo(new THREE.ConeGeometry(1.05,2.3,4),b.mat('#9a5a4c',.8),x,13.5,z,0,Math.PI/4,0,.07,1,1.18,false); // r52a flatter/banked/muted: solid red pyramid in the sunset sky
  b.box(x+.1,13.5,z,2.5,.06,.05,b.mat('#c9b18a',.85),Math.PI/2,false); // cross spar
  b.box(x,12.15,z,.08,1.5,.05,b.mat('#c9b18a',.85),.4,false);
  b.tube(x,12.6,z,x-4.5,.25,z+7,.012,b.mat('#d8d2c0',.8),3);
  b.cyl(x-4.5,.22,z+7,.3,.36,.44,b.mat('#8a6f4e',.9),8);}
 yield*ck();
 for(const [x,z] of [[228,186],[244,188],[160,184]] as [number,number][]){yield*ck(); // gulls on postsyield*ck();
   b.cyl(x,.75,z,.09,.11,1.5,b.mat('#6b4a32',.92),7);
   b.sphere(x,1.68,z,.24,b.mat('#e6e0d0',.85),1,.82,1.4);
   b.sphere(x,1.9,z+.3,.13,b.mat('#ddd6c6',.85));
   b.cone(x,1.88,z+.52,.06,.3,b.mat('#c98a4a',.7),Math.PI/2,0,6);}
 // pier + lighthouse landmark
 yield*ck();
 b.deckBox(238,1.05,151,8,.26,72,'wood');
 b.collider(238,151,4,36,1.16); // pier body: no walking under/through the deck
 b.surfSteps('pier-steps',238,112.6,0,1,5,0,1.18,3);
 for(const sx of[233.3,242.7]){b.deckBox(sx,.73,128,1.4,.18,3.2,'wood');b.collider(sx,128,.7,1.6,.8);} // boardwalk crossing steps
 yield*ck();
 b.box(234.3,.72,151,.5,.62,72,b.mat('#54402e',.92));b.box(241.7,.72,151,.5,.62,72,b.mat('#54402e',.92));
 yield*ck();
 for(let z=119;z<=185;z+=7.6){yield*ck();b.box(238,.55,z,7.6,.34,.4,b.mat('#4e3d2c',.94));}
 yield*ck();
 for(let i=0;i<10;i++){yield*ck();for(const dx of[-3.4,3.4])b.cyl(238+dx,.1,118+i*7.6,.28,.36,2.6,b.mat('#5d4630',.92),8);
   if(i%2===0){b.lamp(234.8,124+i*7.6);b.cyl(241.2,1.55,124+i*7.6,.22,.26,.7,b.mat('#2d3438',.55,.5),10);}}
 yield*ck();
 for(const dx of[-3.7,3.7]){yield*ck();b.tube(238+dx,2.15,116,238+dx,2.15,186,.05,b.mat('#6b4a32',.88),6);
   for(let z=118;z<=186;z+=8.5){b.cyl(238+dx,1.65,z,.06,.06,1.05,b.mat('#6b4a32',.88),6);b.colliderCircle(238+dx,z,.13,2.2);}}
 yield*ck();
 b.crateStack(235.6,132,3,.2);b.barrel(240.6,140,'#4d6b62');b.barrel(240.6,141.1,'#4a6274');
 yield*ck();
 b.tube(241,1.3,168,244.5,3.4,171,.03,b.mat('#3a3f44',.6),5);b.tube(244.5,3.4,171,244.5,.4,171,.012,b.mat('#d8d2c0',.7),4); // fishing rod + line
 // lighthouse: tapered stone base, bands, gallery rail, lamp room, keeper's hut, rocks
 yield*ck();
 b.cyl(238,1.1,188,5.4,6.4,2.2,b.mat('#8b8d84',.92),14);
 yield*ck();
 b.cyl(238,9.6,188,3.05,4.05,15.2,b.mat('#ddd6c6',.68),14);
 yield*ck();
 b.cyl(238,7.2,188,3.62,3.85,3.4,b.mat('#9a5a48',.68),14);b.cyl(238,13.6,188,3.28,3.45,3.2,b.mat('#9a5a48',.68),14);
 yield*ck();
 b.box(238,2.6,184.15,1.5,3.1,.3,b.mat('#4a6274',.6,.3));
 yield*ck();
 for(const wy of[6,10.5,15]){yield*ck();b.box(238,wy,184.55-(wy-6)*.045,.85,1.25,.22,b.mat('#2c4a57',.2,.3));}
 yield*ck();
 b.cyl(238,17.55,188,3.7,3.7,.5,b.mat('#5d6468',.6,.4),14);
 yield*ck();
 for(let i=0;i<14;i++){yield*ck();const a=i/14*Math.PI*2;b.cyl(238+Math.cos(a)*3.55,18.35,188+Math.sin(a)*3.55,.045,.045,1.15,b.mat('#2d3438',.5,.6),5);}
 yield*ck();
 b.addGeo(new THREE.TorusGeometry(3.55,.055,4,16),b.mat('#2d3438',.5,.6),238,18.92,188,Math.PI/2,0,0,1,1,1,false);
 yield*ck();
 b.contact(238,188,7);b.colliderCircle(238,188,6.45,2.25);b.colliderCircle(238,188,4.15,17.5);
 yield*ck();
 b.cyl(238,19.1,188,1.9,2.15,2.5,b.mat('#ffd9a0',.25,0,.75),12);
 yield*ck();
 for(let i=0;i<8;i++){yield*ck();const a=i/8*Math.PI*2;b.box(238+Math.cos(a)*2.02,19.1,188+Math.sin(a)*2.02,.14,2.5,.14,b.mat('#2d3438',.5,.6),-a);}
 yield*ck();
 b.cone(238,21.7,188,2.9,2.9,b.mat('#4a6274',.55,.35));b.sphere(238,23.35,188,.3,b.mat('#a8895a',.35,.6),1,1,1,0);
 yield*ck();
 b.building(223,180,9,7,4.6,3,'TRẠM HẢI ĐĂNG',false); // r39b was (228,196): footprint z[192.5,199.5] sat inside the south sea plane (z>=188), waves slicing the podium; 223,180 is on sand west of the pier, clear of lighthouse base/towels (hash keeps the shopfront planter, rnd sequence unchanged)
 yield*ck();
 b.rock(246,196,2.4);b.rock(231,203,1.7);b.rock(249,186,1.5);
 yield*ck();
 b.sign('CẦU TÀU VỊNH LAM',238,3.5,116,5,0,'#245b6b');
 yield*ck();
 for(const dx of[-2.1,2.1]){yield*ck();b.cyl(238+dx,1.9,116,.1,.12,3,b.mat('#4c4238',.8,.25),8);b.colliderCircle(238+dx,116,.17,3.4);}
 b.interact('pier-fish','Câu cá ở cầu tàu',238,176,'activity');b.interact('sunset','Ngắm hoàng hôn Vịnh Lam',218,168,'photo');
 yield 'Đèo Hải Vân';
 // --- Đèo Hải Vân ---
 yield*ck();
 const passRoad:[number,number][]=[[-18,-95],[-35,-178],[-58,-238],[-8,-282]];
 yield*ck();
 const passClear:[number,number][][]=[passRoad,[[-35,-178],[-18,-186],[-8,-192]]];
 const distToPass=(x:number,z:number)=>{let m=1e9;for(const line of passClear)for(let i=0;i<line.length-1;i++){
   const [ax,az]=line[i],[bx,bz]=line[i+1],dx=bx-ax,dz=bz-az;
   const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz)));
   m=Math.min(m,Math.hypot(x-(ax+dx*t),z-(az+dz*t)));}return m;};
 // Ridge mountains flanking the pass (custom geometry, forested slopes).
 // Two nearer ridges enclose the road/tunnel/waterfall; the rest layer behind.
 yield*ck();
 yield* b.ridgeSteps(-118,-238,54,46,11,30);yield* b.ridgeSteps(78,-268,50,42,12,27);
 yield*ck();
 yield* b.ridgeSteps(-152,-262,58,52,1,24);yield* b.ridgeSteps(-124,-176,46,40,2,30);yield* b.ridgeSteps(64,-302,62,54,3,20);
 yield*ck();
 yield* b.ridgeSteps(88,-208,44,36,4,15);yield* b.ridgeSteps(-92,-336,72,58,5,12);yield* b.ridgeSteps(34,-356,66,52,6,12);
 yield*ck();
 yield* b.ridgeSteps(-176,-128,42,32,7,8);yield* b.ridgeSteps(102,-132,40,30,8,8);
 yield*ck();
 yield* b.ridgeSteps(-196,-300,64,48,9,8);yield* b.ridgeSteps(128,-282,56,44,10,8);
 // pine forest on the slopes + broadleaf lower down, kept off road/camp/stream/rest stop
 yield*ck();
 let planted=0,guard=0;
 while(planted<74&&guard++<1100){yield*ck();const x=-160+rnd()*260,z=-318+rnd()*190;
   // generous clearances: no pine ever fills the camera at road/viewpoint/camp/rest stop
   if(distToPass(x,z)<19||Math.hypot(x-28,z+248)<17||Math.hypot(x-8,z+205)<18||Math.hypot(x-6,z+192)<17||
      Math.hypot(x+8,z+262)<24||Math.hypot(x+58,z+252)<27||x>-78&&x<-38&&z>-262&&z<-212||Math.abs(x-36)<11&&z<-212)continue; // r8: veh-7 bay clearance (rnd shuffle planted a tree on the spawn)
   if(z>-168)b.tree(x,z,false,.8+rnd()*.5);else b.pine(x,z,.72+rnd()*.55);planted++;}
 yield*ck();
 for(let i=0;i<44;i++){yield*ck();const x=-150+rnd()*240,z=-310+rnd()*175;
   if(distToPass(x,z)<11||Math.hypot(x-6,z+192)<17)continue;b.rock(x,z,.7+rnd()*2.4);} // never on viewpoint parking pad / veh-7 bay
 yield*ck();
 for(let i=0;i<120;i++){yield*ck();const x=-120+rnd()*210,z=-305+rnd()*165;
   if(distToPass(x,z)<8.5||Math.hypot(x-28,z+248)<10||Math.hypot(x+8,z+262)<13||Math.hypot(x-6,z+192)<15)continue;
   b.grassTuft(x,z,.8+rnd()*.9,rnd()>.55);
   if(i%4===0&&distToPass(x+2,z+1)>9)b.bush(x+2,z+1,.85+rnd()*.5,i%12===0);
   if(i%3===0&&distToPass(x-2,z-1)>9.5)b.leafCluster(x-2,groundHeight(x-2,z-1)+.3,z-1,1.2+rnd()*1.4,undefined,1.3,.32,1.1,rnd()>.5?'pine':'leaf');}
 // guardrail on the drop side, stone retaining wall on the cut side (chosen by terrain)
 yield*ck();
 for(let sgm=0;sgm<passRoad.length-1;sgm++){yield*ck();const [ax,az]=passRoad[sgm],[bx,bz]=passRoad[sgm+1];
   const len=Math.hypot(bx-ax,bz-az),steps=Math.floor(len/6),ang=Math.atan2(bx-ax,bz-az);
   const px=Math.cos(ang),pz=-Math.sin(ang);
   let prevRail:[number,number,number]|null=null;
   for(let i=0;i<=steps;i++){yield*ck();const t=i/steps,x=ax+(bx-ax)*t,z=az+(bz-az)*t;
     const hL=groundHeight(x+px*11,z+pz*11),hR=groundHeight(x-px*11,z-pz*11);
     const dropSide=hL<hR?1:-1;
     const gx=x+px*dropSide*7.1,gz=z+pz*dropSide*7.1,gy=groundHeight(gx,gz);
     b.cyl(gx,gy+.42,gz,.09,.11,.85,b.mat('#6f7578',.45,.6),7);
     b.colliderSegs(gx,gz,Math.sin(ang),Math.cos(ang),3,.3,gy+1.0);
     const rail:[number,number,number]=[gx,gy+.82,gz];
     if(prevRail){b.tube(prevRail[0],prevRail[1],prevRail[2],rail[0],rail[1],rail[2],.1,b.mat('#a8adb0',.42,.6),7);
       b.tube(prevRail[0],prevRail[1]-.34,prevRail[2],rail[0],rail[1]-.34,rail[2],.065,b.mat('#969ca0',.45,.6),6);}
     prevRail=rail;
     if(i%2===0)b.box(gx-px*dropSide*.16,gy+.82,gz-pz*dropSide*.16,.3,.16,.06,b.mat(i%4?'#ddd6c6':'#a85a4c',.5,0,.35),ang);
     // retaining wall: battered stone courses on the high side, stone cap
     const wx=x-px*dropSide*8.7,wz=z-pz*dropSide*8.7,wy=groundHeight(wx,wz);
     if(Math.hypot(wx+58,wz+252)<21)continue; // keep the tunnel portal apron clear
     // At a bend the perpendicular offset from one leg lands on the
     // other leg: skip wall pieces that would stand in the carriageway.
     let bendClear=true;
     for(let s2=0;s2<passRoad.length-1;s2++){if(s2===sgm)continue;
       const [cx2,cz2]=passRoad[s2],[dx2,dz2]=passRoad[s2+1];
       const vx=dx2-cx2,vz=dz2-cz2,tt=Math.max(0,Math.min(1,((wx-cx2)*vx+(wz-cz2)*vz)/(vx*vx+vz*vz)));
       if(Math.hypot(wx-(cx2+vx*tt),wz-(cz2+vz*tt))<8.4){bendClear=false;break;}}
     if(!bendClear)continue;
     b.texBox(wx,wy+.5,wz,1.5,1.1,6.1,'stone',ang,.92);
     b.colliderSegs(wx,wz,Math.sin(ang),Math.cos(ang),3.05,.85,wy+2.1);
     b.texBox(wx-px*dropSide*.14,wy+1.5,wz-pz*dropSide*.14,1.18,.95,6.1,'stone',ang,.85);
     const hBehind=groundHeight(wx-px*dropSide*3.2,wz-pz*dropSide*3.2);
     if(hBehind>wy+2.35)b.texBox(wx-px*dropSide*.28,wy+2.42,wz-pz*dropSide*.28,.95,.9,6.1,'stone',ang,.8);
     b.texBox(wx-px*dropSide*.1,wy+(hBehind>wy+2.35?2.95:2.06),wz-pz*dropSide*.1,1.34,.17,6.15,'concrete',ang,.92); // cap slab
     if(i%2===0)b.box(wx+px*dropSide*.72,wy+.42,wz+pz*dropSide*.72,.1,.22,.34,b.mat('#2c2a24',.96),ang,false); // weep hole
     if(i%3===0)b.grassTuft(wx-px*dropSide*.9,wz-pz*dropSide*.9,.8,true);}
   // gravel/dirt shoulders blend road edge, wall base and guardrail posts
   {const hL=groundHeight((ax+bx)/2+px*11,(az+bz)/2+pz*11),hR=groundHeight((ax+bx)/2-px*11,(az+bz)/2-pz*11);
    const dropSide=hL<hR?1:-1;
    b.ribbon(ax-px*dropSide*7.3,az-pz*dropSide*7.3,bx-px*dropSide*7.3,bz-pz*dropSide*7.3,1.8,b.groundMat('dirt'),.024,GROUND_TILE.dirt);
    b.ribbon(ax+px*dropSide*7.1,az+pz*dropSide*7.1,bx+px*dropSide*7.1,bz+pz*dropSide*7.1,1.6,b.groundMat('dirt'),.022,GROUND_TILE.dirt);}}
 // warning + direction signs
 yield*ck();
 const warnSign=(x:number,z:number,ry:number)=>{const gy=groundHeight(x,z);
   b.cyl(x,gy+1.4,z,.06,.07,2.8,b.mat('#6f7578',.45,.6),7);b.colliderCircle(x,z,.13,gy+2.8);
   b.addGeo(new THREE.BoxGeometry(1.05,1.05,.07),b.mat('#c9a45e',.6),x,gy+3.1,z,0,ry,Math.PI/4,1,1,1,false);
   b.box(x+Math.sin(ry)*.06,gy+3.1,z+Math.cos(ry)*.06,.56,.16,.05,b.mat('#22262a',.6),ry);
   b.box(x-Math.sin(ry)*.06,gy+3.1,z-Math.cos(ry)*.06,.56,.16,.05,b.mat('#22262a',.6),ry);};
 warnSign(-27,-150,.3);warnSign(-52,-216,-.4);warnSign(-30,-268,1.1);
 yield*ck();
 {const x=-20,z=-196,gy=groundHeight(x,z);b.colliderCircle(x,z,.13,gy+3);b.cyl(x,gy+1.5,z,.06,.07,3,b.mat('#6f7578',.45,.6),7);
  b.cyl(x,gy+3.3,z,.62,.62,.09,b.mat('#e6e0d0',.55),18,Math.PI/2);
  b.addGeo(new THREE.TorusGeometry(.54,.085,5,14),b.mat('#9a5a48',.58),x,gy+3.3,z+.06,0,0,0,1,1,1,false);
  b.addGeo(new THREE.TorusGeometry(.54,.085,5,14),b.mat('#9a5a48',.58),x,gy+3.3,z-.06,0,0,0,1,1,1,false);
  b.sign('40',x,gy+3.3,z,1,0,'#e6e0d0');}
 yield*ck();
 b.signpost(-24,-158,[['ĐÈO HẢI VÂN ↑','#26384f'],['VỊNH LAM →','#245b6b']],.3);
 yield*ck();
 b.signpost(2,-238,[['ĐIỂM NGẮM CẢNH','#245b43'],['SUỐI • CẮM TRẠI','#7a5638']],-.6);
 // Tunnel portal + real bore: rock headwall with an arched opening, concrete
 // arch band, ribbed interior falling into darkness with crown lights and a
 // faint exit glow (was a flat black rectangle on a box).
 yield*ck();
 {const gy=groundHeight(-58,-238),pz=-252.2,R=7.5,spring=3.1;
  {const shape=new THREE.Shape(); // headwall face with arch hole
   shape.moveTo(-16,-1.5);shape.lineTo(16,-1.5);shape.lineTo(16,16.5);shape.lineTo(-16,16.5);shape.closePath();
   const hole=new THREE.Path();
   hole.moveTo(-R,-1.5);hole.lineTo(-R,spring);hole.absarc(0,spring,R,Math.PI,0,true);
   hole.lineTo(R,-1.5);hole.closePath();shape.holes.push(hole);
   const g=new THREE.ShapeGeometry(shape,20);
   const pos=g.attributes.position as THREE.BufferAttribute;
   const uv=new Float32Array(pos.count*2),col=new Uint8Array(pos.count*3);
   for(let i=0;i<pos.count;i++){yield*ck();const lx=pos.getX(i),ly=pos.getY(i);
     uv[i*2]=(lx+16)/3.6;uv[i*2+1]=(ly+1.5)/3.6;
     const base=.33+Math.min(1,Math.max(0,ly/16))*.3 // r10: darker headwall, was pale tan slab
       -Math.max(0,(Math.abs(lx)-11)/5)*.16;          // edges fall into the hillside
     const enc=(t:number)=>Math.min(255,255*Math.pow(Math.max(0,Math.min(1,t)),1/2.2));
     col[i*3]=enc(base*.94);col[i*3+1]=enc(base);col[i*3+2]=enc(base*.96);} // r10: cool grey-green, not warm tan
   g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
   g.setAttribute('color',new THREE.BufferAttribute(col,3,true));
   g.translate(-58,gy,pz);b.pushGeo(g,b.groundMat('rock'),-58,pz,true);}
  b.texBox(-58,gy+8,-283.5,34,17,6,'rock'); // mass behind the bore end cap
  for(const sd of[-1,1])b.texBox(-58+sd*15.9,gy+7.5,pz-4.5,1.4,16,9.5,'rock'); // side returns
  b.texBox(-58,gy+16.4,pz-4.5,33,1.4,9.5,'rock'); // top return
  // concrete arch band + jambs + voussoir joints
  b.addGeo(new THREE.TorusGeometry(R+.55,.62,7,22,Math.PI),b.mat('#53574e',.95),-58,gy+spring,pz+.25,0,0,0); // r10: weathered concrete arch, was cream toy ring
  for(const sd of[-1,1]){yield*ck();b.box(-58+sd*(R+.55),gy+spring/2,pz+.25,1.15,spring+.4,1.1,b.mat('#53574e',.95));
    b.box(-58+sd*(R+.55),gy+spring+.32,pz+.3,1.5,.5,1.3,b.mat('#5f6358',.94));} // impost blocks
  for(let i=1;i<10;i++){yield*ck();const a=i/10*Math.PI;
    b.box(-58+Math.cos(a)*(R+.55),gy+spring+Math.sin(a)*(R+.55),pz+.82,.16,1.05,.12,
      b.mat('#4c4a42',.95),0,false);} // radial joints on the band
  // bore interior: arched tube, vertex gradient portal->dark, rib bands
  {const rings=[0,3.5,8,14,21,27],arcSeg=16,pos:number[]=[],col:number[]=[],uvA:number[]=[],idx:number[]=[];
   const enc=(t:number)=>Math.round(255*Math.pow(Math.max(0,Math.min(1,t)),1/2.2));
   for(let ri=0;ri<rings.length;ri++){yield*ck();const depth=rings[ri];
     const fade=Math.max(.06,1-depth/24); // daylight dies down the bore
     for(let ai=0;ai<=arcSeg;ai++){yield*ck();const a=ai/arcSeg*Math.PI;
       const lx=Math.cos(a)*R,ly=spring+Math.sin(a)*R;
       pos.push(-58+lx,gy+ly,pz-depth);
       const rib=(ri%2)?.82:1,grime=ly<spring+1.2?.72:1;
       const v=(.16+.62*fade)*rib*grime;
       col.push(enc(v*.92),enc(v),enc(v*1.02)); // r10: cool bore, was flat warm brown
       uvA.push(ai/arcSeg*7.4,depth/3.6);}}
   for(let ri=0;ri<rings.length-1;ri++)for(let ai=0;ai<arcSeg;ai++){yield*ck();
     const a2=ri*(arcSeg+1)+ai,b2=a2+arcSeg+1;
     idx.push(a2,a2+1,b2,b2,a2+1,b2+1);} // winding faces inward
   const g=new THREE.BufferGeometry();
   g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
   g.setAttribute('color',new THREE.BufferAttribute(new Uint8Array(col),3,true));
   g.setAttribute('uv',new THREE.Float32BufferAttribute(uvA,2));
   g.setIndex(idx);g.computeVertexNormals();
   b.pushGeo(g,b.groundMat('rock'),-58,pz-10,false);
   for(const sd of[-1,1]){yield*ck();const wg=b.uvScale(new THREE.PlaneGeometry(27,spring+.6,6,1),7.5,1.05); // side walls
     wg.rotateY(sd>0?-Math.PI/2:Math.PI/2);
     const wp=wg.attributes.position as THREE.BufferAttribute;
     const wc=new Uint8Array(wp.count*3);
     for(let i=0;i<wp.count;i++){yield*ck();const depth=-(wp.getZ(i))+13.5;
       const v=(.14+.5*Math.max(.06,1-depth/24))*(wp.getY(i)<-.6?.66:1);
       wc[i*3]=enc(v*.92);wc[i*3+1]=enc(v);wc[i*3+2]=enc(v*1.02);}
     wg.setAttribute('color',new THREE.BufferAttribute(wc,3,true));
     wg.translate(-58+sd*R,gy+(spring+.6)/2-.3,pz-13.5);
     b.pushGeo(wg,b.groundMat('rock'),-58+sd*R,pz-13,false);}}
  // end cap + faint exit glow deep in the bore
  {const cap=new THREE.Shape();cap.moveTo(-R,-.5);cap.lineTo(-R,spring);
   cap.absarc(0,spring,R,Math.PI,0,true);cap.lineTo(R,-.5);cap.closePath();
   const cg=new THREE.ShapeGeometry(cap,16);cg.translate(-58,gy,pz-27);
   b.pushGeo(cg,b.mat('#0e141a',1),-58,pz-27,false);
   const glow=new THREE.Shape();glow.moveTo(-1.35,0);glow.lineTo(-1.35,1.25); // r10: smaller/dimmer exit, was white blob
   glow.absarc(0,1.25,1.35,Math.PI,0,true);glow.lineTo(1.35,0);glow.closePath();
   const gg=new THREE.ShapeGeometry(glow,14);gg.translate(-56.4,gy,pz-26.8);
   b.pushGeo(gg,b.mat('#7e939c',.4,0,.24),-56.4,pz-27,false);}
  // crown light fittings + warm pools on the bore floor
  for(let i=0;i<5;i++){yield*ck();const lz=pz-3.5-i*5.2;
    b.box(-58,gy+spring+R-.55,lz,1.7,.16,.5,b.mat('#2d3438',.5,.5),0,false);
    b.box(-58,gy+spring+R-.68,lz,1.45,.1,.36,b.mat('#ffd9a0',.3,0,.5),0,false); // r52a crown lamps were white dashes at noon
  }
  b.ribbon(-58,-243,-58,-278,11.5,b.groundMat('road'),.05,GROUND_TILE.road,undefined,true); // asphalt into the bore
  for(const sd of[-1,1]){yield*ck();b.ribbon(-58+sd*5.1,-244,-58+sd*5.1,-277,.14,b.mat('#a39a82',.85),.075,9);}
  b.collider(-58,-276.5,7.4,.6,gy+11); // bore back wall (was walk-through black box)
  for(const sd of[-1,1])b.collider(-58+sd*8.6,-264,1.2,13,gy+11); // bore side walls
  for(const sd of[-1,1]){yield*ck();b.texBox(-58+sd*17.5,gy+2.5,-249.5,9,8.6,1.4,'rock',sd*.62); // r10: wing walls sunk into slope, left one floated
    b.box(-58+sd*17.5,gy+6.95,-249.5,9.3,.35,1.7,b.mat('#74776b',.92),sd*.62,false); // coping
    b.colliderSegs(-58+sd*17.5,-249.5,Math.cos(sd*.62),-Math.sin(sd*.62),4.5,.8,gy+16);}
  for(const [dx,dy,r] of [[-16,4,6],[-13,11,5.2],[-7,16,4.6],[0,17.5,5.2],[8,16,4.6],[14,11,5.4],[16.5,4,6.2]] as [number,number,number][]){yield*ck();
    b.cluster(-58+dx,gy+dy,-255.5,r,b.groundMat('rock'),1.18,.84,.8);}
  for(const [dx,dy,r] of [[-14.5,1.2,2.6],[14.8,1.4,2.9],[-11,14.8,2.2],[11.5,15.2,2.4]] as [number,number,number][])
    b.cluster(-58+dx,gy+dy,-251.6,r,b.groundMat('rock'),1.15,.8,.75); // outcrops breaking the face edges
  for(let i=0;i<6;i++){yield*ck();b.leafCluster(-72+i*5.6,gy+15.6+((i*7)%3),-255,1.5,undefined,1.25,.55,1,'pine');}
  for(const dx of[-9.6,9.6])for(let i=0;i<5;i++)b.box(-58+dx,gy+.58+i*1.16,pz+.16,.72,1.16,.2,b.mat(i%2?'#2b2f33':'#9a7f4c',.62)); // r52a flush continuous muted hazard column: gapped mustard blocks floated proud of the headwall
  b.box(-58,gy+12.6,pz+.3,15,.85,.55,b.mat('#5d6158',.9));
  b.sign('HẦM HẢI VÂN',-58,gy+12.6,pz+.75,8.6,0,'#26384f');
  b.texBox(-40,gy+1.6,-246,5,3.2,4,'plaster');b.box(-40,gy+3.35,-246,5.6,.3,4.6,b.mat('#6b4632',.9));
  b.sign('TRẠM ĐIỆN',-40,gy+2.5,-243.9,3.2,0,'#26384f');b.collider(-40,-246,2.7,2.2,gy+3.6);}
 // rest-stop station: low stone/plaster house, tile roof, porch — NOT an urban block
 yield*ck();
 {const x=8,z=-205,gy=groundHeight(x,z);
  b.texBox(x,gy+.5,z,13.4,1,10.4,'stone');
  b.texBox(x,gy+2.7,z,12.6,3.6,9.6,'plaster');
  for(const sd of[-1,1]){yield*ck();const g=b.uvScale(new THREE.BoxGeometry(14.2,.18,6.4),14.2/3.4,6.4/3.4);
    b.addGeo(g,b.groundMat('rooftile'),x,gy+5.85,z+sd*2.55,sd*.52,0,0);}
  b.box(x,gy+7.15,z,14.3,.24,.62,b.mat('#64402e',.92));
  b.box(x+4.6,gy+6.6,z-1.8,.8,1.9,.8,b.mat('#8a6a58',.92)); // chimney
  b.box(x,gy+1.85,z+4.85,2.1,3.1,.22,b.mat('#4e3d2c',.85)); // door
  for(const sd of[-1,1])for(const dz of[-2.4,1.8]){ // side windows: gable walls were blank white slabs from the road
    b.box(x+sd*6.36,gy+2.95,z+dz,.18,1.5,1.35,b.mat('#2c3e48',.22,.25));
    b.box(x+sd*6.42,gy+2.95,z+dz,.06,1.5,.07,b.mat('#d8d2c0',.8));
    b.box(x+sd*6.42,gy+2.14,z+dz,.3,.1,1.55,b.mat('#9a9484',.88));}
  for(const dx of[-4.2,-1.9,2.6,4.7]){yield*ck();b.box(x+dx,gy+2.95,z+4.84,1.35,1.5,.18,b.mat('#2c3e48',.22,.25));
    b.box(x+dx,gy+2.95,z+4.95,.07,1.5,.06,b.mat('#d8d2c0',.8));
    for(const sd of[-1,1])b.box(x+dx+sd*.85,gy+2.95,z+4.82,.34,1.5,.1,b.mat('#4d6b5e',.85));}
  for(const dx of[-5.6,5.6]){yield*ck();b.cyl(x+dx,gy+1.7,z+6.9,.12,.14,3.4,b.mat('#5d4630',.9),7);}
  b.box(x,gy+3.55,z+6.1,13.2,.16,3.6,b.mat('#7a5a40',.9)); // porch roof
  b.texBox(x,gy+.28,z+6.2,12.6,.56,3.8,'stone');b.surfRect('rest-porch',x,z+6.2,6.3,1.9,gy+.56);
  b.sign('TRẠM DỪNG CHÂN ĐÈO',x,gy+2.9,z+7.95,7.2,0,'#26384f'); // hung under porch front edge: at gy+4.35/z+5.05 the main roof slope hid the whole board
  for(let i=0;i<5;i++)b.cyl(x-7.6,gy+.35+(i>2?.62:0),z+2.5+(i%3)*.72,.3,.3,2.6,b.mat('#6b4a32',.94),7,0,Math.PI/2); // log pile
  b.cyl(x+7.4,gy+1.05,z+3.4,.62,.7,2.1,b.mat('#7d6a52',.9),11); // water jar
  b.contact(x,z+3,8,.72);b.collider(x,z,6.6,5.1,gy+7.2);
  b.collider(x,z+6.2,6.35,1.95,gy+.54);for(const dx of[-5.6,5.6])b.colliderCircle(x+dx,z+6.9,.18,gy+3.4);
  b.colliderCircle(x-7.6,z+3.2,.85,gy+1.1);b.colliderCircle(x+7.4,z+3.4,.74,gy+2.1);}
 // rest-stop dressing: parking bays, picnic tables, parasol, bikes, crates
 yield*ck();
 b.groundPlane(6.8,-192,30,9,'road',0,.055); // asphalt pad under the bays, not paint on grass
 yield*ck();
 for(let i=0;i<5;i++){yield*ck();b.ribbon(-4+i*5.4,-195.25,-4+i*5.4,-188.75,.28,b.mat('#cfc8b2',.8),.085,9);} // r39b conforming bay lines: flat plane() lines floated/sank vs the sloped pad
 yield*ck();
 for(const [x,z] of [[16,-196],[20,-202]] as [number,number][]){yield*ck();const gy=groundHeight(x,z);
   b.box(x,gy+.78,z,2.6,.14,1.3,b.mat('#8a6a4e',.85));
   for(const dz of[-1,1]){yield*ck();b.box(x,gy+.48,z+dz,2.6,.1,.42,b.mat('#7a5638',.85));}
   for(const dx of[-1.05,1.05])b.box(x+dx,gy+.38,z,.16,.76,2.2,b.mat('#6b4a32',.88));
   b.collider(x,z,1.35,1.25,gy+.9);}
 yield*ck();
 b.umbrella(18,-199,groundHeight(18,-199),2.25,'#6b7a68',.05);
 yield*ck();
 b.bike(1,-198.5,.4,'#9a5a48');b.scooter(14.5,-193.5,-.2,'#ddd6c6');b.crateStack(2,-212.5,3,.3);b.barrel(15.5,-210,'#4a6274');
 yield*ck();
 for(let i=0;i<26;i++){yield*ck();const x=-24+rnd()*64,z=-272+rnd()*52;
   if(distToPass(x,z)<9||Math.hypot(x-28,z+248)<7||Math.hypot(x+8,z+262)<12)continue;
   b.grassTuft(x,z,.85+rnd()*.7,rnd()>.5);if(i%3===0)b.bush(x+1.6,z+1,.8+rnd()*.5,i%9===0);}
 // arrival-triangle ground cover so the pass foreground is not a flat lawn:
 // scrub mats, fern tufts, outcrops and framing pines clear of road/camp/viewpoint
 yield*ck();
 for(let i=0;i<80;i++){yield*ck();const x=-78+rnd()*118,z=-286+rnd()*104;
   if(distToPass(x,z)<8.5||Math.hypot(x-28,z+248)<9||Math.hypot(x+8,z+262)<13||Math.hypot(x-8,z+205)<11||Math.hypot(x-6,z+192)<16)continue; // + parking pad/veh-7 bay
   b.grassTuft(x,z,.9+rnd()*.8,rnd()>.55);
   if(i%3===0&&distToPass(x+1.4,z+1)>9.5)b.leafCluster(x+1.4,groundHeight(x+1.4,z+1)+.32,z+1,1.15+rnd()*1.3,undefined,1.35,.3,1.12,rnd()>.45?'pine':'leaf');
   if(i%7===0)b.rock(x-2,z+1.5,.5+rnd()*1.1);
   if(i%11===0&&distToPass(x+2.4,z-1.6)>9)b.bush(x+2.4,z-1.6,.85+rnd()*.5,i%22===0);}
 yield*ck();
 for(const [x,z,sc] of [[-46,-206,1.05],[-14,-224,.95],[14,-252,1.1],[-66,-258,1],[22,-228,.9],[-30,-186,.92]] as [number,number,number][])
   if(distToPass(x,z)>11)b.pine(x,z,sc);
 // delineator posts with reflectors on the cut side, opposite the guardrail
 yield*ck();
 for(let sgm=0;sgm<passRoad.length-1;sgm++){yield*ck();const [ax,az]=passRoad[sgm],[bx,bz]=passRoad[sgm+1];
   const len=Math.hypot(bx-ax,bz-az),steps=Math.floor(len/13),ang=Math.atan2(bx-ax,bz-az);
   const px=Math.cos(ang),pz=-Math.sin(ang);
   for(let i=0;i<=steps;i++){yield*ck();const t=i/steps,x=ax+(bx-ax)*t,z=az+(bz-az)*t;
     const hL=groundHeight(x+px*11,z+pz*11),hR=groundHeight(x-px*11,z-pz*11);
     const cutSide=hL<hR?-1:1,gx=x+px*cutSide*6.4,gz=z+pz*cutSide*6.4,gy=groundHeight(gx,gz);
     b.box(gx,gy+.42,gz,.14,.84,.14,b.mat('#d8d2c0',.8),ang,false);
     b.box(gx-px*cutSide*.09,gy+.68,gz-pz*cutSide*.09,.16,.14,.05,b.mat('#a85a4c',.5,0,.4),ang,false);}}
 yield*ck();
 b.interact('pass-view','Điểm ngắm cảnh đèo',-8,-262,'photo');b.interact('camp','Cắm trại bên suối',28,-245.2,'activity');
 // viewpoint terrace: stone parapet arc, coin binoculars, benches
 yield*ck();
 {const cx=-8,cz=-262,gy=groundHeight(cx,cz);
  for(let i=0;i<9;i++){yield*ck();const a=-.9+i*.225,x=cx+Math.sin(a)*10.5,z=cz-Math.cos(a)*10.5;
    b.texBox(x,groundHeight(x,z)+.55,z,2.7,1.1,.7,'stone',a);
    b.box(x,groundHeight(x,z)+1.22,z,2.85,.24,.9,b.mat('#8a8578',.92),a);
    b.colliderSegs(x,z,Math.cos(a),Math.sin(a),1.4,.48,groundHeight(x,z)+1.35);}
  b.cyl(cx+3.4,gy+.75,cz-6,.14,.2,1.5,b.mat('#4a5157',.5,.55),9);b.colliderCircle(cx+3.4,cz-6,.26,gy+2);
  b.box(cx+3.4,gy+1.72,cz-6,.95,.5,.62,b.mat('#4a6274',.45,.5));
  for(const dx of[-.24,.24]){yield*ck();b.cyl(cx+3.4+dx,gy+1.78,cz-6.45,.13,.15,.4,b.mat('#2d3438',.4,.6),9,Math.PI/2);}
  b.bench(cx-4,cz-5.5,.25);b.bench(cx+6.5,cz-3.5,-.3);
  b.sign('ĐIỂM NGẮM CẢNH HẢI VÂN',cx,gy+3.4,cz+7.5,9,0,'#26384f');
  for(const dx of[-4,4]){b.cyl(cx+dx,gy+1.6,cz+7.5,.12,.14,3.2,b.mat('#6b4a32',.88),7);b.colliderCircle(cx+dx,cz+7.5,.18,gy+3.2);}}
 // stream ribbon following terrain + waterfall over a rock cliff into a foam pool
 yield*ck();
 const waterMat=new THREE.MeshStandardMaterial({color:'#446e7a',roughness:.32,metalness:.02,envMapIntensity:.35,transparent:true,opacity:.9});
 yield*ck();
 b.ribbon(44,-282,38,-266,5.2,waterMat,.16,6);b.ribbon(38,-266,33,-250,4.6,waterMat,.16,6);
 yield*ck();
 b.ribbon(33,-250,30,-234,4.2,waterMat,.16,6);b.ribbon(30,-234,36,-216,4.6,waterMat,.16,6);
 yield*ck();
 for(let i=0;i<26;i++){yield*ck();const t=i/25,x=44-t*12+Math.sin(t*9)*3.4,z=-282+t*66;
   b.rock(x+(i%2?3.4:-3.4),z,.55+rnd()*1.1);}
 yield*ck();
 {const gy=groundHeight(48,-284);
  for(const [dx,dy,r] of [[-6,2,4.2],[-3.5,6,3.8],[0,9.5,4.2],[3.8,6.5,3.6],[6.5,2.5,4.4],[-7,7,3],[7.2,8,3.2]] as [number,number,number][]){yield*ck();
    b.cluster(48+dx,gy+dy,-288,r,b.mat('#5a5e58',.98),1.12,.9,.76);}
  for(let i=0;i<7;i++){yield*ck();b.leafCluster(43+rnd()*10,gy+1+rnd()*7,-285.5+rnd()*1.5,.7+rnd()*.9,b.mat('#4c5a50',.98),1.1,.8,.8);}
  const fallMat=new THREE.MeshStandardMaterial({color:'#b9d4dc',roughness:.08,transparent:true,opacity:.6,side:THREE.DoubleSide});
  for(let i=0;i<5;i++){yield*ck();const g=new THREE.PlaneGeometry(.82-i*.09,13.2,1,6);
    b.addGeo(g,fallMat,46.3+i*.92,gy+7.1,-284.4-i*.3,.12,0,0,1,1,1,false);}
  for(let i=0;i<12;i++){yield*ck();b.cluster(44.5+rnd()*6,gy+.5,-282.5+rnd()*2.4,.42+rnd()*.45,b.mat('#dde8e6',.55),1.3,.5,1);}
  b.addGeo(new THREE.CircleGeometry(5.6,16),waterMat,45,gy+.34,-280,-Math.PI/2,0,0,1,1,1,false);
  {const sy=groundHeight(35,-270); // was (40,-276): 1.4m from a scatter-tree trunk, canopy ate the sign; west-bank spot is tree-clear, own ground height
   b.sign('THÁC MÂY',35,sy+3.2,-270,4.6,.6,'#245b6b');
   b.cyl(35,sy+1.4,-270,.1,.12,2.8,b.mat('#6b4a32',.88),7);b.colliderCircle(35,-270,.16,sy+2.8);}
  b.collider(48,-288,7.6,2.6,gy+13);}
 // camp: tents, fire ring, log seats, lantern pole, packs, clothesline
 yield*ck();
 const tent=(x:number,z:number,ry:number,color:string)=>{const gy=groundHeight(x,z);
   b.plane(x,gy+.06,z,4.4,4.8,b.mat('#57503e',.97),ry);
   // ridge tent: two sloped fly sheets + end walls + ridge pole, not a pyramid
   const c=Math.cos(ry),sn=Math.sin(ry),L=(lx:number,ly:number,lz:number)=>[x+lx*c+lz*sn,gy+ly,z-lx*sn+lz*c] as const;
   for(const sd of[-1,1]){const p=L(sd*.82,1.02,0);
     const g=new THREE.BoxGeometry(2.15,.07,3.9);g.rotateZ(sd*.78);g.rotateY(ry);g.translate(p[0],p[1],p[2]);
     b.pushGeo(g,b.umbrellaMat(color),x,z,true);}
   for(const sd of[-1,1]){const p=L(0,.82,sd*1.92);
     const g=b.jitter(new THREE.ConeGeometry(1.62,1.72,4),.05,sd*3);
     b.addGeo(g,b.umbrellaMat(color),p[0],p[1],p[2],0,ry+Math.PI/4,0,1,1,.16,true);}
   const rp1=L(0,1.86,-2.15),rp2=L(0,1.86,2.15);
   b.tube(rp1[0],rp1[1],rp1[2],rp2[0],rp2[1],rp2[2],.045,b.mat('#54402e',.9),6);
   for(const sd of[-1,1])for(const lz of[-1.3,0,1.3]){ // fly seams ridge->eave
     const a1=L(sd*.08,1.8,lz),a2=L(sd*1.52,.34,lz);
     b.tube(a1[0],a1[1],a1[2],a2[0],a2[1],a2[2],.02,b.mat('#3e4638',.92),4);}
   for(const sd of[-1,1]){const e1=L(sd*1.55,.3,-1.95),e2=L(sd*1.55,.3,1.95); // eave hem
     b.tube(e1[0],e1[1],e1[2],e2[0],e2[1],e2[2],.028,b.mat('#3e4638',.92),4);}
   b.box(x+Math.sin(ry)*1.98,gy+.68,z+Math.cos(ry)*1.98,.95,1.3,.08,b.mat('#2d3438',.92),ry);
   b.contact(x,z,2.3,1.1,ry);
   for(const a of[.7,2.4,3.8,5.5])b.tube(x+Math.sin(a)*1.4,gy+1.15,z+Math.cos(a)*1.4,
     x+Math.sin(a)*2.7,gy+.05,z+Math.cos(a)*2.7,.018,b.mat('#d8d2c0',.8),4);
   b.collider(x,z,1.25,1.25,gy+2);};
 tent(19,-241,.7,'#7d5a44');tent(38,-256,-.5,'#55684c');tent(20,-259,2.2,'#6b7050');
 yield*ck();
 {const x=28,z=-248,gy=groundHeight(x,z);
  for(let i=0;i<9;i++){yield*ck();const a=i/9*Math.PI*2;b.rock(x+Math.cos(a)*1.05,z+Math.sin(a)*1.05,.34,gy);}
  for(let i=0;i<5;i++){yield*ck();const a=i*1.26;b.tube(x,gy+.22,z,x+Math.cos(a)*.85,gy+.3,z+Math.sin(a)*.85,.11,b.mat('#4c3826',.95),6);}
  b.cone(x,gy+.62,z,.42,.95,b.mat('#e8913a',.5,0,.85));b.cone(x+.18,gy+.5,z+.12,.26,.7,b.mat('#f2c14e',.5,0,.9));
  for(const [lx,lz,ry] of [[25.4,-246,.8],[30.6,-250,-.7],[28,-244.6,0]] as [number,number,number][]){yield*ck();
    b.tube(lx-Math.cos(ry)*1.3,groundHeight(lx,lz)+.34,lz+Math.sin(ry)*1.3,lx+Math.cos(ry)*1.3,groundHeight(lx,lz)+.34,lz-Math.sin(ry)*1.3,.3,b.mat('#6b4a32',.92),9);}
  b.cyl(31.5,gy+1.7,-245.5,.07,.09,3.4,b.mat('#6b4a32',.88),7);b.lantern(31.5,gy+3.35,-245.5,'#ffd9a0',1.15);
  b.colliderCircle(x,z,.75,gy+1.1);b.colliderCircle(31.5,-245.5,.14,gy+3.4);
  
  b.box(26.2,gy+.42,-250.6,.72,.85,.5,b.mat('#4a6274',.85),.4);b.box(29.8,gy+.38,-245.8,.66,.76,.48,b.mat('#a44a3a',.85),-.3);
  b.wire(22,gy+2.5,-240,30,gy+2.7,-239.4,.35,.018);
  for(let k=0;k<4;k++){yield*ck();const [lx,ly,lz]=b.wirePoint(22,gy+2.5,-240,30,gy+2.7,-239.4,.35,.16+k*.22);
    b.box(lx,ly-.45,lz,.72,.9,.05,b.mat(['#ddd6c6','#7fa8b8','#b98a92','#d3b26a'][k],.9),.15);}}
 yield 'Cảng Đông Thành';
 // --- Cảng Đông Thành ---
 yield*ck();
 const containerColors=['#8a6f5e','#4f7a6e','#52708a','#96604a','#5d7a5c','#778086','#8a5a52','#a8895a','#5a7086']; // r30b: r10 hues still rendered near-black/brown at noon Low (rib texture ~.55 mean multiplies tint); lifted/desaturated
 yield*ck();
 // r6: containers use the shared normal-mapped groundMat('container')
 // with the unit colour in vertex colours (sRGB components; pushGeo
 // encodes, shader decodes). The old per-colour MeshStandardMaterial
 // had no normal map, so ribs were printed flat. One shared bucket.
 const contTint=(g:THREE.BufferGeometry,col:string)=>{
   const c=new THREE.Color(col),cnt=g.attributes.position.count; // linear components:
   const arr=new Float32Array(cnt*3); // pushGeo encodes, shader pow(2.2) decodes back to linear
   // r36b x1.35: palette x rib texture still landed near-black at noon
   // (see container texture note); no channel reaches the encode clamp.
   for(let i=0;i<cnt;i++){arr[i*3]=c.r*1.52;arr[i*3+1]=c.g*1.52;arr[i*3+2]=c.b*1.52;} // r52a shade side still near-black at sunset Low; max linear channel ~.61, no clamp
   g.setAttribute('color',new THREE.BufferAttribute(arr,3));return g;};
 const contMat=(col:string)=>b.groundMat('container');
 yield*ck();
 // r39b: ry only rotated the body/roof boxes — door hardware, corner
 // posts and the collider stayed axis-aligned, and there was no yBase,
 // so the cargo ship's deck stacks were built at yard height INSIDE
 // the hull (invisible, overhanging the quay). Local (lx,lz) now maps
 // through ry for every part; yBase lifts a stack onto a deck.
 const container=(x:number,z:number,levels:number,seed:number,ry=0,yBase=0)=>{
   const cc=Math.cos(ry),cs=Math.sin(ry);
   const L=(lx:number,lz:number)=>[x+lx*cc+lz*cs,z-lx*cs+lz*cc] as const;
   for(let l=0;l<levels;l++){const col=containerColors[(seed*3+l*2+((seed*7)%3))%containerColors.length],y=yBase+1.35+l*2.75; // r10: neighbouring stacks/levels stop matching
     const body=b.uvScale(new THREE.BoxGeometry(12,2.65,5.2),3,1);
     {const uv=body.attributes.uv as THREE.BufferAttribute,off=((seed*37+l*13)%10)*.37;
      for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)+off,uv.getY(i));}
     b.addGeo(contTint(body,col),contMat(col),x,y,z,0,ry,0);
     b.box(x,y-1.24,z,12.06,.18,5.26,b.mat('#3a3f44',.62,.4),ry); // scuffed base rail
     for(const dx of[-5.9,5.9])for(const dz of[-2.5,2.5]){const [px2,pz2]=L(dx,dz);
       b.box(px2,y,pz2,.3,2.7,.3,b.mat('#3a3f44',.55,.45),ry);}
     {const top=b.uvScale(new THREE.BoxGeometry(12.15,.16,5.35),3,1); // ribbed roof, not a solid slab
      b.addGeo(contTint(top,col),contMat(col),x,y+1.38,z,0,ry,0);}
     // r30b: the .5m black band across the door end read as a slot/
     // letterbox. Full-height door leaves both ends (rods proud of the
     // +x leaves); +1 box/level, merged bucket, no new draw.
     for(const sd of[-1,1]){const [px2,pz2]=L(sd*6.04,0);
       b.addGeo(contTint(b.uvScale(new THREE.BoxGeometry(.1,2.45,4.6),1,1),col),contMat(col),px2,y,pz2,0,ry,0,1,1,1,false);}
     for(let i=0;i<4;i++){const [px2,pz2]=L(6.13,-1.8+i*1.2);
       b.cyl(px2,y,pz2,.045,.045,2.45,b.mat('#9aa0a3',.45,.6),6);}
     // r36b door hardware (planes, ~20 tri/level, merged buckets): the
     // door end was one ribbed slab + 4 white rods. Centre seam between
     // leaves, locking handles across each rod, edge hinges, and a worn
     // data plate on the +z side near the door end.
     {const [px2,pz2]=L(6.1,0);
      b.addGeo(new THREE.PlaneGeometry(1,1),b.mat('#24282c',.7,.4),px2,y,pz2,0,ry+Math.PI/2,0,.07,2.45,1,false);}
     for(let i=0;i<4;i++){const [px2,pz2]=L(6.19,-1.8+i*1.2);
       b.addGeo(new THREE.PlaneGeometry(1,1),b.mat('#3a4046',.5,.55),px2,y-.18,pz2,0,ry+Math.PI/2,0,.36,.07,1,false);}
     for(const hz of[-2.18,2.18])for(const hy of[-.85,.85]){const [px2,pz2]=L(6.1,hz);
       b.addGeo(new THREE.PlaneGeometry(1,1),b.mat('#2e3438',.55,.5),px2,y+hy,pz2,0,ry+Math.PI/2,0,.3,.18,1,false);}
     {const [px2,pz2]=L(5.05,2.62); // r43c blank beige rectangle -> dark data plate with a real unit code (sign atlas, same 2 tri)
      b.signPlane(['VLU 204817 · 30480KG','VLU 771204 · 2180KG','VLU 550913 · 30480KG','VLU 318660 · 2240KG'][((seed+l)%4+4)%4],'g:#343a40',px2,y+.82,pz2,1.15,.34,0,ry);}}
   b.contact(x,z,6.6,.5,ry,.058,yBase);
   const rot=Math.abs(Math.sin(ry))>.5;
   b.collider(x,z,rot?2.8:6.2,rot?6.2:2.8,yBase+1+levels*2.75,yBase);};
 yield*ck();
 for(let i=0;i<42;i++){yield*ck();const x=168+(i%7)*15,z=-128+Math.floor(i/7)*13;
   if(Math.abs(x-225)<9&&Math.abs(z+61)<8)continue; // arrival lane stays clear (audit 05)
   if(x===258&&z===-115)continue; // overlapped the open secret container at 262,-118
   if(x===228&&z===-76)continue; // veh-5 pickup bay (225,-78 sat inside this stack)
   container(x,z,1+(i%3),i);}
 // stencil codes on a few stacks + one open container with cargo visible
 yield*ck();
 for(const [x,z,code] of [[183,-115,'VLU 204817'],[213,-102,'VLU 771204'],[243,-89,'VLU 550913'],[198,-76,'VLU 318660']] as [number,number,string][])
   b.sign(code,x,2.2,z+2.78,4.6,0,'#2d3438');
 yield*ck();
 {const x=262,z=-118;b.box(x,1.35,z-2.55,12,2.65,.18,b.mat('#7d8288',.62,.32)); // open unit (secret point)
  b.box(x,2.72,z,12,.16,5.2,b.mat('#6e7378',.66,.3));b.box(x-5.95,1.35,z,.18,2.65,5.2,b.mat('#7d8288',.62,.32));
  b.box(x+6.4,1.35,z-3.4,.14,2.6,2.4,b.mat('#6e7378',.62,.32),.7); // swung door
  b.crateStack(x-2.5,z+.6,4,.2);b.barrel(x+2.8,z+.8,'#9a5548');b.barrel(x+3.7,z-.2,'#3d6b66');
  b.collider(x,z-2.6,6.2,.5,3);b.collider(x-6,z,.5,2.7,3);}
 // warehouses: corrugated steel, shallow gable roof, clerestory strip, detailed
 // roller doors on the yard (north) face — not urban facade blocks.
 yield*ck();
 const whLabels=['KHO HÀNG SỐ 1','XƯỞNG CƠ KHÍ','VẬN TẢI ĐÔNG THÀNH','KHO LẠNH BIỂN','ĐIỀU PHỐI CẢNG'];
 yield*ck();
 for(let i=0;i<5;i++){yield*ck();const x=178+i*24,h=9.5+(i%2)*1.8;
   b.texBox(x,.55,-38,19.5,1.1,15.5,'concrete'); // plinth
   b.texBox(x,h/2+.8,-38,19,h,15,'corrugated');
   for(const sd of[-1,1]){yield*ck();const g=b.uvScale(new THREE.BoxGeometry(20.2,.16,8.9),20.2/7.5,8.9/7.5);
     b.addGeo(g,b.groundMat('corrugated'),x,h+2.05,z0(sd),sd*.3,0,0);} // corrugated gable roof
   function z0(sd:number){return -38+sd*3.85;}
   b.box(x,h+3.28,-38,20.3,.22,.7,b.mat('#4c585f',.55,.42));
   b.box(x,h-.4,-45.56,17.5,1.05,.16,b.mat('#2e3e48',.2,.3)); // clerestory strip, yard face
   for(let k=0;k<9;k++){yield*ck();b.box(x-8+k*2,h-.4,-45.68,.12,1.05,.08,b.mat('#4c5357',.5,.45));}
   b.box(x,h-.4,-30.44,17.5,1.05,.16,b.mat('#2e3e48',.2,.3));
   b.sign(whLabels[i],x,h+1.15,-45.75,8.6,Math.PI,'#26384f');
   b.collider(x,-38,9.8,7.8,h+3.4);
   // loading dock
   b.texBox(x,.62,-47.6,17,1.24,4.6,'concrete');b.collider(x,-47.6,8.55,2.35,1.22);b.surfRect('loading-dock',x,-47.6,8.5,2.3,1.24);
   b.box(x,1.28,-49.85,17,.1,.28,b.mat('#a8945e',.72)); // worn dock edge stripe
   for(const dx of[-5.2,0,5.2]){yield*ck();
     b.box(x+dx,3.05,-45.52,4.7,4.9,.24,b.mat('#454c50',.6,.42)); // recess frame
     const door=new THREE.PlaneGeometry(4.3,4.55);
     {const uv=door.attributes.uv as THREE.BufferAttribute;
      for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i),.04+uv.getY(i)*.52);}
     b.addGeo(door,b.groundMat('roller'),x+dx,3.02,-45.68,0,Math.PI,0,1,1,1,false);
     for(const sd of[-1,1]){yield*ck();b.box(x+dx+sd*2.32,3.02,-45.66,.2,4.8,.2,b.mat('#5d6468',.5,.5)); // guide rails
       for(let k=0;k<4;k++)b.box(x+dx+sd*2.62,.75+k*.62,-45.6,.34,.44,.1,b.mat(k%2?'#3a3f44':'#b3924e',.62));} // hazard jamb
     b.box(x+dx,5.72,-45.66,4.9,.5,.34,b.mat('#4a5157',.55,.45)); // roller housing
     b.box(x+dx,6.28,-45.72,.5,.22,.3,b.mat('#2d3438',.5,.5)); // wall lamp
     b.sphere(x+dx,6.12,-45.82,.13,b.mat('#ffd9a0',.3,0,.7),1.4,.6,1,0);}
   b.sign('KHO '+(i+1),x,6.95,-45.78,2.6,Math.PI,'#7a3a2c');
   b.box(x,6.55,-47.4,17.6,.2,5.2,b.mat('#46586a',.58,.38)); // canopy
   b.box(x,6.32,-49.95,17.6,.42,.14,b.mat('#7a4a3a',.62,.3)); // canopy fascia stripe
   for(const dx of[-6,0,6])b.tube(x+dx,6.45,-49.8,x+dx,7.6,-45.7,.035,b.mat('#3a4248',.5,.55),5); // tie rods
   for(const dx of[-6.5,-2.2,2.2,6.5])b.plane(x+dx,1.26,-48.6,2.6,.22,b.mat('#a8945e',.8)); // dock bay paint
   for(const dx of[-8.2,8.2]){yield*ck();b.cyl(x+dx,3.25,-49.6,.1,.1,6.5,b.mat('#4a5157',.5,.55),7);b.colliderCircle(x+dx,-49.6,.16,6.5);}
   for(const dx of[-6,-2,2,6]){yield*ck();b.cyl(x+dx,h+2.6,-38,.42,.5,1.15,b.mat('#8b9094',.5,.5),10);
     b.cone(x+dx,h+3.4,-38,.62,.5,b.mat('#6e7378',.55,.45));} // roof vents
   for(const dx of[-7.8,7.8]){yield*ck();b.box(x+dx,h-2.2,-45.6,1.7,1.5,.16,b.mat('#3a454c',.62,.4));
     for(let k=0;k<4;k++)b.box(x+dx,h-2.75+k*.36,-45.7,1.7,.09,.06,b.mat('#6e7378',.55,.45));}
   for(const dx of[-9.2,9.2]){yield*ck();b.cyl(x+dx,h/2,-45.45,.09,.09,h,b.mat('#5d6468',.5,.5),7);}
   for(let k=0;k<3;k++){yield*ck();const top=.49+k*.42;b.texBox(x+10.1,.28+k*.42,-49.4+k*.55,2.2,.42,.62,'concrete');
     b.surfRect('dock-step',x+10.1,-49.4+k*.55,1.1,.31,top);b.collider(x+10.1,-49.4+k*.55,1.1,.31,top-.02);}
   b.crateStack(x-6.8,-50.6,3,i*.3);b.contact(x,-48,9.5,.42);
   b.aoPlane(x,.75,-49.95,17,1.5,Math.PI);}
 // yard markings: container lanes, pedestrian walkway, numbered bays, zebra to the gate
 yield*ck();
 for(let i=0;i<8;i++){yield*ck();b.plane(160.5+i*15,.075,-95,.22,74,b.mat('#9a8f6e',.88));} // r7 faded lane paint
 yield*ck();
 for(let i=0;i<6;i++){yield*ck();b.plane(210,.075,-134.5+i*13,118,.2,b.mat('#a8a294',.86));}
 yield*ck();
 for(let x=150;x<272;x+=6.1){yield*ck();if((x/6.1|0)%9===4)continue; // r7 walkway = textured concrete slabs, was solid grey mats
   b.groundPlane(x+3,-56.5,5.7,1.55,'concrete',0,.07);}
 yield*ck();
 for(let x=150;x<=270;x+=4){yield*ck();b.plane(x,.085,-56.5,1.9,.22,b.mat('#98917c',.88));}
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();b.signPlane('BÃI 0'+(i+1),'g:#8f8c81',168+i*15,.09,-68.5,4.6,1.1,-Math.PI/2,0);} // r7 ground-paint variant: concrete-matched worn text, was solid grey-green mat
 yield*ck();
 for(let i=0;i<6;i++){yield*ck();b.plane(205,.085,-44+i*2.1,5.5,.85,b.mat(i%2?'#948d7a':'#a29a86',.88));} // zebra, worn
 // forklifts (mast, forks, cage, counterweight, beacon) + pallet/barrel/tyre clusters
 yield*ck();
 const forklift=(x:number,z:number,ry:number,color:string)=>{const c=Math.cos(ry),sn=Math.sin(ry);
   const L=(lx:number,ly:number,lz:number)=>[x+lx*c+lz*sn,ly,z-lx*sn+lz*c] as const;
   let p=L(0,.78,-.35);b.box(p[0],p[1],p[2],1.35,1.05,2.5,b.mat(color,.5,.3),ry);
   p=L(0,.72,-1.75);b.sphere(p[0],p[1],p[2],.72,b.mat(color,.52,.3),.92,.85,.7,0); // counterweight
   for(const [lx,lz,r] of [[-.62,.72,.42],[.62,.72,.42],[-.58,-1.35,.34],[.58,-1.35,.34]] as [number,number,number][]){
     p=L(lx,r,lz);const g=new THREE.CylinderGeometry(r,r,.3,12);g.rotateZ(Math.PI/2);g.rotateY(ry);g.translate(p[0],p[1],p[2]);
     b.pushGeo(g,b.mat('#22262a',.78,.18),x,z,true);}
   for(const dx of[-.55,.55]){p=L(dx,1.95,1.05);b.box(p[0],p[1],p[2],.16,3.4,.2,b.mat('#2d3438',.5,.55),ry);}
   p=L(0,3.55,1.05);b.box(p[0],p[1],p[2],1.3,.18,.24,b.mat('#2d3438',.5,.55),ry);
   p=L(0,1.05,1.12);b.box(p[0],p[1],p[2],1.25,.85,.14,b.mat('#4a5157',.5,.55),ry); // carriage
   for(const dx of[-.42,.42]){p=L(dx,.14,1.95);b.box(p[0],p[1],p[2],.2,.09,1.7,b.mat('#9aa0a3',.42,.65),ry);} // forks
   p=L(0,.62,2.15);b.box(p[0],p[1],p[2],1.25,.14,1.25,b.mat('#a07a52',.88),ry); // pallet on forks
   p=L(0,1.25,2.15);b.box(p[0],p[1],p[2],1.05,1.1,1.05,b.mat('#8a6a4e',.88),ry+.15);
   for(const dx of[-.6,.6])for(const lz of[-1.25,.55]){p=L(dx,1.85,lz);b.cyl(p[0],p[1],p[2],.06,.06,1.75,b.mat('#2d3438',.5,.55),6);}
   p=L(0,2.78,-.35);b.box(p[0],p[1],p[2],1.4,.12,2.1,b.mat('#2d3438',.55,.5),ry); // overhead guard
   p=L(0,1.45,-.75);b.box(p[0],p[1],p[2],.72,.85,.22,b.mat('#22262a',.8),ry); // seat back
   p=L(0,2.98,-1.15);b.sphere(p[0],p[1],p[2],.13,b.mat('#e8913a',.4,0,.8),1,.8,1,0); // beacon
   b.colliderSegs(x,z,Math.sin(ry),Math.cos(ry),1.95,.78,3.4);};
 forklift(187,-65,.5,'#a8895a');forklift(246,-70,-.9,'#9a5548');forklift(176,-96,1.65,'#3d6b66');
 yield*ck();
 for(const [x,z] of [[186,-52],[232,-52],[258,-53.5],[162,-70],[266,-96]] as [number,number][]){yield*ck();
   b.collider(x,z,.82,.82,.95);for(let k=0;k<3;k++){yield*ck();b.box(x,.14+k*.3,z,1.5,.13,1.5,b.mat('#a07a52',.9),k*.18);}
   b.crateStack(x+2.2,z+.4,3,x*.1);}
 yield*ck();
 for(const [x,z] of [[170,-52],[252,-52],[190,-140],[238,-140]] as [number,number][]){yield*ck();
   b.barrel(x,z,'#4a6274');b.barrel(x+.85,z+.3,'#9a5548');b.barrel(x+.4,z+.95,'#3d6b66');}
 yield*ck();
 for(const [x,z] of [[158,-88],[272,-76],[222,-142]] as [number,number][]){yield*ck();
   b.colliderCircle(x,z,.8,1.5);for(let k=0;k<3;k++){yield*ck();b.addGeo(new THREE.TorusGeometry(.52,.24,5,10),b.mat('#22262a',.87,.08),x,.26+k*.47,z,Math.PI/2,0,0);}}
 yield*ck();
 for(let i=0;i<10;i++)b.trafficCone(159+i*13.5,-58.7); // lane between walkway and container row, clear of forklift
 yield*ck();
 for(let i=0;i<14;i++)b.groundPlane(158+rnd()*112,-138+rnd()*88,6+rnd()*9,4+rnd()*6,i%3?'concrete':'road',rnd()*3,.062); // asphalt repair + concrete wear patches break the pale yard field
 // floodlight towers
 yield*ck();
 for(const [x,z] of [[156,-140],[266,-140],[156,-50],[266,-50]] as [number,number][]){yield*ck();
   b.cyl(x,7,z,.16,.26,14,b.mat('#4a5157',.5,.55),9);b.box(x,14.3,z,2.6,.5,.4,b.mat('#2d3438',.55,.5));
   for(let i=0;i<4;i++){yield*ck();b.box(x-1.05+i*.7,14.05,z+.28,.52,.42,.14,b.mat('#ffe6b0',.3,0,.75));}
   b.collider(x,z,.4,.4,14);}
 // perimeter fence + gatehouse + fuel tanks + site office container
 yield*ck();
 b.fenceRun(150,-146,150,-88,'rail');b.fenceRun(150,-77,150,-44,'rail'); // gate gap at yard road z~-82.5; no south fence: warehouse row is the perimeter
 yield*ck();
 b.building(220,-23.5,7,6,4.4,5,'CỔNG CẢNG',false,0,true); // was (206,-40): inside warehouse #2 footprint, never visible
 yield*ck();
 // Port name sign flush-mounted, centred on warehouse #2's south face
 // (x=202, face z=-30.5, clerestory strip above at y=10.9). The old
 // gantry sat at (206,-29.6): sign floating 0.9m off the wall, offset
 // +4 from the warehouse centre, on a protruding shelf beam whose
 // support poles stood at z=-44 inside the warehouse footprint.
 for(const dx of[-3.8,3.8])b.tube(202+dx,7.6,-30.5,202+dx,7.6,-30.3,.04,b.mat('#3e4548',.45,.6),5); // wall brackets
 b.sign('CẢNG ĐÔNG THÀNH',202,7.6,-30.3,11,0,'#173f4f');
 yield*ck();
 for(const [x,z] of [[160,-34],[168,-34]] as [number,number][]){yield*ck();
   const g=new THREE.CylinderGeometry(2.1,2.1,9,12);g.rotateZ(Math.PI/2);g.translate(x,2.5,z);
   b.pushGeo(g,b.mat('#b9bcb8',.48,.5),x,z,true);
   for(const dx of[-3.2,3.2]){yield*ck();b.texBox(x+dx,.7,z,.7,1.4,3.4,'concrete');}
   b.contact(x,z,5.2,.55);
   b.cyl(x+2.8,4.9,z,.16,.16,.9,b.mat('#6e7378',.5,.5),8);b.collider(x,z,4.8,2.3,4.8);}
 container(258,-34,1,4);b.sign('VĂN PHÒNG HIỆN TRƯỜNG',258,2.3,-31.2,7.5,0,'#245b43');
 yield*ck();
 b.box(258,1.15,-30.4,3.4,.16,1.6,b.mat('#6b4a32',.85));
 b.surfRect('office-step',258,-30.4,1.7,.8,1.23);b.collider(258,-30.4,1.7,.8,1.21);
 b.surfSteps('office-steps',258,-28.8,0,-1,2,0,1.23,2);
 // gantry cranes with braced legs, truss boom, cab, spreader on four cables
 yield*ck();
 for(const cx of[190,238]){yield*ck();
   for(const dx of[-9,9]){yield*ck();b.box(cx+dx,15,-105,1.25,30,1.25,b.mat('#74634a',.62,.42));
     b.tube(cx+dx,2,-105,cx+dx,14,-99.5,.14,b.mat('#77643f',.54,.48),6);
     b.tube(cx+dx,14,-99.5,cx+dx,26,-105,.14,b.mat('#77643f',.54,.48),6);
     b.box(cx+dx,1.1,-105,2.6,2.2,3.4,b.mat('#2d3438',.6,.4));b.collider(cx+dx,-105,1.35,1.75,30);}
   b.box(cx,30.5,-105,31,1.5,1.7,b.mat('#74634a',.62,.42));
   for(let i=0;i<10;i++){yield*ck();b.tube(cx-14+i*3.1,31.3,-105,cx-12.5+i*3.1,33.1,-105,.09,b.mat('#77643f',.54,.48),5);}
   b.box(cx,33.2,-105,30,.35,.5,b.mat('#74634a',.62,.42));
   b.box(cx+7,28.9,-105,4.6,2.3,3,b.mat('#4a6274',.5,.4));
   b.box(cx+7,28.4,-103.4,3.6,1.2,.16,b.mat('#2c4a57',.18,.3));
   for(const [dx,dz] of [[-4.6,-1.9],[4.6,-1.9],[-4.6,1.9],[4.6,1.9]] as [number,number][]){yield*ck();
     b.tube(cx+7,27.8,-105,cx+7+dx,13.6,-105+dz,.045,b.mat('#2d3438',.55,.5),5);}
   b.addGeo(contTint(b.uvScale(new THREE.BoxGeometry(11,2.6,5),2.75,1),cx===190?'#4a5e56':'#7d6258'),contMat(''),cx+7,13.3,-105,0,0,0);
   b.sphere(cx-14.5,31.6,-105,.2,b.mat('#a85a4c',.4,0,.8),1,1,1,0);
   b.sphere(cx+14.5,31.6,-105,.2,b.mat('#a85a4c',.4,0,.8),1,1,1,0);}
 // quay edge + moored cargo ship (hull, superstructure, deck containers, mooring lines)
 yield*ck();
 b.texBox(281,.55,-95,7,1.1,120,'concrete');
 b.surfRect('quay',281,-95,3.5,60,1.1,true);
 // Quay body walls with a stair gap at z~-52.5 where the NPC perimeter
 // route and coast traffic lanes cross: both mount the steps, ride the
 // quay top and descend the east steps instead of clipping the body.
 for(const wx of[277.5,284.5]){b.collider(wx,-130.5,.25,24.5,1.08);b.collider(wx,-81.5,.25,24.5,1.08);b.collider(wx,-41.5,.25,6.5,1.08);} // split: one hd=49 wall has diag 49 > collider query cap 48, its ends were walk-through
 b.collider(281,-35,3.5,.25,1.08);b.collider(281,-155,3.5,.25,1.08);
 b.surfSteps('quay-steps',274.9,-52.5,1,0,9,0,1.1,2,1.3,true);
 b.surfSteps('quay-steps',287.1,-52.5,-1,0,9,0,1.1,2,1.3,true);
 b.surfSteps('quay-steps',274.9,-138,1,0,6,0,1.1,2,1.3,true);
 yield*ck();
 b.box(284.2,1.14,-95,.5,.12,120,b.mat('#c9a45e',.75));b.surfRect('quay-edge',284.2,-95,.25,60,1.2);
 yield*ck();
 for(let z=-148;z<=-44;z+=13){yield*ck();b.colliderCircle(283.6,z,.46,2.1);b.cyl(283.6,1.575,z,.34,.42,.95,b.mat('#2d3438',.55,.5),11);
   b.addGeo(new THREE.TorusGeometry(.62,.26,6,11),b.mat('#22262a',.88,.08),284.8,.4,z+6,0,Math.PI/2,0);}
 yield*ck();
 {const sx=297,sz=-95;b.collider(sx,sz,6.7,43.2,5.6);b.box(sx,2.6,sz,13,5.2,86,b.mat('#3d4a54',.6,.32));
  b.box(sx,.7,sz,13.15,1.3,86.2,b.mat('#6e4238',.68,.25)); // rusty waterline band
  b.box(sx,5.45,sz,13.4,.5,86.4,b.mat('#8a5a4e',.64,.28));
  const bow=new THREE.ConeGeometry(6.4,17,4);
  b.addGeo(bow,b.mat('#3d4a54',.6,.32),sx,2.6,sz+51,Math.PI/2,Math.PI/4,0,1,1,.42,true);
  b.box(sx,10.5,sz-33,11,10,13,b.mat('#d8d2c2',.7,.12));
  for(let f=0;f<4;f++)for(let i=0;i<5;i++)b.box(sx-4.4+i*2.2,7.6+f*2.3,sz-26.4,1.3,.95,.14,b.mat('#2c4a57',.2,.3));
  b.cyl(sx,17.6,sz-36,1.7,2,5,b.mat('#8a5a4e',.62,.28),11);b.cyl(sx,20.2,sz-36,1.75,1.75,.7,b.mat('#2d3438',.6,.3),11);
  for(let r=0;r<4;r++)for(let cix=0;cix<2;cix++)container(sx-3.1+cix*6.2,sz-14+r*13.5,2,r*2+cix+1,Math.PI/2,5.7); // r39b fore-aft on the deck (top 5.7): was buried in the hull, overhanging the quay
  b.sign('VỊNH DƯƠNG STAR',sx-6.7,4.2,sz+18,17,-Math.PI/2,'#26384f');
  for(const [z1,z2] of [[-140,-146],[-95,-95],[-52,-46]] as [number,number][])
    b.tube(290.5,5.6,z1,283.6,1.8,z2,.05,b.mat('#3a3f44',.7),5);}
 yield*ck();
 b.interact('port-job','Nhận việc vận chuyển cảng',205,-52,'job');b.interact('port-secret','Kho cũ ít người biết',262,-118,'secret');
 yield 'Ngoại Ô An Bình';
 // --- Ngoại Ô An Bình ---
 // rice paddies at mixed growth stages: flooded / young / ripe, bunds on all sides
 yield*ck();
 for(let i=0;i<16;i++){yield*ck();const x=-292+(i%4)*34,z=132+Math.floor(i/4)*30;
   if(Math.abs(x+225)<20&&Math.abs(z-185)<20)continue; // canal + bridge clearing
   const stage=i%3;
   if(stage===0){ // flooded paddy: dark algae water, seedling rows, mud patches
     b.groundPlane(x,z,29,24,'rice',0,.052);
     b.addGeo(new THREE.PlaneGeometry(29,24),
       new THREE.MeshStandardMaterial({color:'#2a4034',roughness:.34,metalness:0,envMapIntensity:.45,transparent:true,opacity:.78}), // r57b mirror sheen printed pale polka glints over paddy // r54c flooded paddy: sky-sheen water over visible seedling rows, not a flat teal slab
       x,.075,z,-Math.PI/2,0,0,1,1,1,false);
     for(let k=0;k<7;k++){yield*ck();b.plane(x-11+k*3.7,.085,z-8+((k*7)%15),2.6,1.5,b.mat('#3d332a',.62),k*.4);}
     for(let k=0;k<10;k++)b.leafCluster(x-12+k*2.7,.15,z-9+((k*5)%17),.85,undefined,1.5,.15,1); // algae mats
     for(let r2=0;r2<7;r2++)for(let c2=0;c2<13;c2++)b.grassTuft(x-12+c2*2+(rnd()-.5)*.9,z-9+r2*3+(rnd()-.5)*1.1,.58);}
   else b.groundPlane(x,z,29,24,stage===1?'rice':'ripe',((i*37)%5-2)*.09,.06);
   // earthen bunds with grass caps (not brown beams)
   for(const [bx,bz,bw,bd] of [[x,z-12.4,29.6,1.15],[x,z+12.4,29.6,1.15],[x-14.8,z,1.15,24.6],[x+14.8,z,1.15,24.6]] as [number,number,number,number][]){yield*ck();
     b.texBox(bx,.11,bz,bw,.22,bd,'dirt');
     b.groundPlane(bx,bz,bw,bd,'grass',0,.235);b.surfRect('bund',bx,bz,bw/2,bd/2,.235,true);}
   if(stage!==0)for(let k=0;k<11;k++)b.grassTuft(x-12.5+k*2.5,z-11+((k*7)%22),.72,stage===2);
   if(i%4===0)b.grassTuft(x-13,z-11,1);if(i%5===0)b.bush(x+13.5,z+11,.8);}
 // canal with grassed banks, moored boats, drying nets, footbridge with rails + lamps
 yield*ck();
 {const water=new THREE.MeshStandardMaterial({color:'#33565a',roughness:.3,metalness:.02,envMapIntensity:.55,transparent:true,opacity:.95}); // r52a flat teal slab -> darker canal water with sky sheen
  b.ribbon(-298,176,-152,194,7.5,water,.1,7);
  b.ribbon(-298,171.6,-152,189.6,1.6,b.groundMat('dirt'),.14,6,undefined,true);
  b.ribbon(-298,180.4,-152,198.4,1.6,b.groundMat('dirt'),.14,6,undefined,true);}
 yield*ck();
 for(let i=0;i<34;i++){yield*ck();const x=-296+i*4.4,z=172.5+(x+298)*.123+(i%2?8.6:0);b.grassTuft(x,z,.9+rnd()*.6);}
 yield*ck();
 b.boat(-258,182,1.45,'#6b4a32',.92,.06);b.boat(-196,190,1.62,'#4d6a5e',.88,.06);b.boat(-168,193,1.35,'#8a5a4c',.8,.06); // r52a mint/red toy hulls weathered
 yield*ck();
 for(const [x,z] of [[-246,176],[-182,184]] as [number,number][]){yield*ck();
   for(const dx of[-2.8,2.8]){yield*ck();b.cyl(x+dx,1.25,z,.07,.09,2.5,b.mat('#6b4a32',.9),7);}
   b.addGeo(b.uvScale(new THREE.PlaneGeometry(5.2,1.6),5,2),b.netMat('#7d8a72'),
     x,1.5,z,0,0,0,1,1,1,false);}
 yield*ck();
 for(let z=176;z<=194;z+=2.05){yield*ck();b.box(-225,1.18+Math.sin((z-176)/18*Math.PI)*.55,z,5,.24,2.18,b.mat((z/2|0)%2?'#7d6248':'#6e563e',.88));} // r57b bridge deck orange slab at sunset // r30b deck depth overlaps the 2.05 step: 1.9 left floating slab gaps over the canal
 for(const dx of[-2.3,2.3])for(let z=176;z<194;z+=4.5) // r30b arch stringers under deck slabs
   b.tube(-225+dx,.92+Math.sin((z-176)/18*Math.PI)*.55,z,-225+dx,.92+Math.sin((z+4.5-176)/18*Math.PI)*.55,z+4.5,.11,b.mat('#6b4a32',.9),5);
 b.surfArch('canal-bridge',-225,185,2.5,9.6,1.3,.55,176,18,true);
 b.surfSteps('canal-bridge-steps',-225,173.6,0,1,5,0,1.3,3,.8,true);
 b.surfSteps('canal-bridge-steps',-225,196.4,0,-1,5,0,1.3,3,.8,true);
 yield*ck();
 for(const dx of[-2.35,2.35]){yield*ck();b.tube(-225+dx,2.2,175,-225+dx,2.75,185,.06,b.mat('#6b4a32',.88),6);
   b.tube(-225+dx,2.75,185,-225+dx,2.2,195,.06,b.mat('#6b4a32',.88),6);
   for(let z=177;z<=193;z+=4)b.cyl(-225+dx,1.85+Math.sin((z-176)/18*Math.PI)*.55,z,.06,.06,1.15,b.mat('#6b4a32',.88),6);}
 yield*ck();
 b.lamp(-228.6,174.5);b.lamp(-221.4,196.5);
 yield*ck();
 b.signpost(-218,172,[['BẾN THUYỀN ↓','#245b6b'],['CHỢ QUÊ →','#7a3326']],.4);
 // village houses: one storey, weathered plaster, tile roof, porch, garden fence
 yield*ck();
 const ruralSigns=['CHỢ QUÊ AN BÌNH','VƯỜN TRÁI CÂY','NHÀ VƯỜN CÔ SÁU','BẾN THUYỀN AN BÌNH','QUÁN CƠM QUÊ','HỢP TÁC XÃ NÔNG NGHIỆP'];
 yield*ck();
 const villageHouse=(x:number,z:number,i:number)=>{
   const w=10+(i%3),d=8+(i%2),wallH=3.25+(i%3)*.22;
   const tile=['#6e4a38','#7a5240','#624233'][i%3],shutter=['#4d6b5e','#5d6e7a','#7a5a44'][i%3];
   b.texBox(x,.4,z,w+.4,.8,d+.4,'stone'); // stone plinth
   b.texBox(x,wallH/2+.55,z,w,wallH,d,'plaster',0,[.5,.53,.56]); // r57b warm plaster x sunset key = orange houses; cool tint
   for(const sd of[-1,1]){const g=b.uvScale(new THREE.BoxGeometry(w+1.7,.17,Math.hypot(d/2+1,2.1)),
       (w+1.7)/3.4,Math.hypot(d/2+1,2.1)/3.4);
     b.addGeo(g,b.groundMat('rooftile'),x,wallH+1.62,z+sd*(d/4+.32),sd*Math.atan2(2.1,d/2+1),0,0);}
   b.box(x,wallH+2.72,z,w+1.8,.22,.6,b.mat('#64402e',.92)); // ridge
   for(const sd of[-1,1])b.sphere(x+sd*(w/2-.05),wallH+1.15,z,d/2,b.mat('#b3a284',.92),.1,.42,1,0); // gable cheeks
   for(const sd of[-1,1]){b.box(x+sd*(w/2+.06),2.3,z,1.15,1.3,.14,b.mat('#2c3e48',.22,.25),Math.PI/2);
     b.box(x+sd*(w/2+.1),1.58,z,1.3,.1,.26,b.mat('#9a9484',.88),Math.PI/2);} // gable windows
   b.box(x-1.6,1.85,z+d/2+.1,1.7,3,.2,b.mat('#4e3d2c',.86)); // door
   b.box(x-1.6,3.55,z+d/2+.12,2.1,.3,.24,b.mat('#6b4a32',.88));
   for(const dx of[-w/2+1.7,.9,w/2-1.7]){b.box(x+dx,2.35,z+d/2+.09,1.3,1.45,.16,b.mat('#2c3e48',.22,.25));
     b.box(x+dx,2.35,z+d/2+.19,.07,1.45,.05,b.mat('#d8d2c0',.8));
     for(const sd of[-1,1])b.box(x+dx+sd*.84,2.35,z+d/2+.07,.34,1.45,.09,b.mat(shutter,.86));
     b.box(x+dx,1.56,z+d/2+.16,1.55,.1,.3,b.mat('#9a9484',.88)); // sill
     b.box(x+dx,1.52,z+d/2+.3,1.5,.3,.42,b.mat('#7a5a44',.9)); // flower box
     b.leafCluster(x+dx,1.82,z+d/2+.32,.34,undefined,1.5,.55,.7);}
   // porch: slab, timber posts, lean-to tile roof
   b.texBox(x,.3,z+d/2+1.9,w-1,.6,3.6,'stone');b.surfRect('village-porch',x,z+d/2+1.9,(w-1)/2,1.8,.6);
   for(const dx of[-w/2+1.2,w/2-1.2])b.cyl(x+dx,1.85,z+d/2+3.3,.11,.13,3.1,b.mat('#5d4630',.9),7);
   const pg=b.uvScale(new THREE.BoxGeometry(w+.6,.14,4.3),(w+.6)/3.4,4.3/3.4);
   pg.rotateX(.34);pg.translate(x,3.62,z+d/2+1.95);
   b.pushGeo(pg,b.groundMat('rooftile'),x,z,true);
   if(i%4===0)b.sign(ruralSigns[i%ruralSigns.length],x+1.8,2.42,z+d/2+4.08,4.6,0,'#5a4632'); // hung under porch front edge: at y3.05 the porch roof slope cut the board in half
   b.cyl(x+w/2+1.1,.95,z+d/2+2.6,.58,.66,1.9,b.mat('#7d6a52',.9),11); // water jar
   b.collider(x,z+d/2+1.9,(w-1)/2+.05,1.85,.58);
   for(const dx of[-w/2+1.2,w/2-1.2])b.colliderCircle(x+dx,z+d/2+3.3,.17,3.4);
   b.colliderCircle(x+w/2+1.1,z+d/2+2.6,.7,1.95);
   b.contact(x,z+d/2+1.5,w*.62,.62);
   b.collider(x,z,w/2+.25,d/2+.25,wallH+2.8);};
 yield*ck();
 for(let i=0;i<16;i++){yield*ck();const x=-278+(i%6)*21,z=104+Math.floor(i/6)*18;if(Math.abs(x+225)<14)continue;
   villageHouse(x,z,i);
   b.fenceRun(x-7.5,z+9.6,x-3.1,z+9.6,i%2?'bamboo':'wood');b.fenceRun(x+3.1,z+9.6,x+7.5,z+9.6,i%2?'bamboo':'wood'); // gate gap wide enough for the rural lane
   b.bush(x-5.6,z+8.4,.95,true);b.bush(x+5.6,z+8.4,.95,i%2===0);
   if(i%3===0)b.tree(x+8.6,z+3,false,.78); // fruit tree by the house
   if(i%3===1)b.bike(x+6.8,z+6.2,.3,['#4a6274','#9a5a48','#4d6b62'][i%3]);
   if(i%4===2)b.crateStack(x-6.9,z+5.8,3,i*.4);}
 // orchard: ordered rows, fruit-dotted canopies, irrigation ditch, scarecrow, haystacks
 yield*ck();
 for(let r2=0;r2<4;r2++)for(let c2=0;c2<6;c2++){const x=-300+c2*11+(r2%2)*3,z=228+r2*12;
   b.tree(x,z,false,.72);for(let f=0;f<7;f++){const a=f*2.4;
     b.sphere(x+Math.cos(a)*1.55,3.6+(f%3)*.55,z+Math.sin(a)*1.55,.17,b.mat(f%2?'#c98a4a':'#a85a4c',.7),1,1,1,0);}}
 yield*ck();
 b.ribbon(-306,222,-238,222,2.2,new THREE.MeshStandardMaterial({color:'#3d5c60',roughness:.26,envMapIntensity:.45,transparent:true,opacity:.92}),.09,6); // r52a ditch matches canal sheen
 yield*ck();
 b.fenceRun(-308,220,-236,220,'bamboo');
 yield*ck();
 {const x=-262,z=246;b.cyl(x,1.35,z,.07,.09,2.7,b.mat('#6b4a32',.9),7);
  b.box(x,2.15,z,1.9,.1,.1,b.mat('#6b4a32',.9));b.box(x,1.72,z,.78,1.05,.3,b.mat('#8a7a5e',.95));b.box(x,1.72,z+.17,.8,.16,.03,b.mat('#7a5a48',.95));
  b.cone(x,2.95,z,.52,.42,b.mat('#c9b18a',.95));b.sphere(x,2.62,z,.26,b.mat('#d8c9a8',.9),1,1,1,0);b.colliderCircle(x,z,.3,2.7);}
 yield*ck();
 for(const [x,z] of [[-238,238],[-226,252],[-288,262]] as [number,number][]){yield*ck();
   b.addGeo(b.hayGeo(1.9,3.2,x),b.mat('#9a7f52',.97),x,1.6,z,0,x,0,1,1,1,true); // r33b convex thatch profile + straw streaks; cone+disc skirt was a toy party hat
   b.haySpill(x,z,1.9);b.contact(x,z,2.5);b.colliderCircle(x,z,1.95,3.1);
   b.tube(x+.8,.1,z+.6,x+2.1,2,z+1.2,.05,b.mat('#6b4a32',.9),6);} // pitchfork lean
 // bamboo grove + banana clumps by the canal bend
 yield*ck();
 for(const [gx,gz] of [[-286,168],[-158,206]] as [number,number][]){yield*ck();
   for(let i=0;i<12;i++){yield*ck();const x=gx+(rnd()-.5)*7.5,z=gz+(rnd()-.5)*6.5,h=6+rnd()*3.2,
       leanA=rnd()*6.28,lean=.25+rnd()*.75,dx=Math.cos(leanA),dz=Math.sin(leanA);
     const culm=b.mat(i%3?'#667c56':'#7a8a5e',.92);
     b.taperedTube([[x,-.1,z],[x+dx*lean*.25,h*.38,z+dz*lean*.25],
       [x+dx*lean*.65,h*.72,z+dz*lean*.65],[x+dx*lean,h,z+dz*lean]],
       [.075,.062,.045,.024],culm,5);
     for(const t of[.24,.46,.68,.86]) // node rings
       b.cyl(x+dx*lean*t*t,h*t,z+dz*lean*t*t,.068-t*.03,.072-t*.03,.055,b.mat('#8a9a72',.9),6);
     b.leafCluster(x+dx*lean,h+.35,z+dz*lean,.68,undefined,.9,1.2,.88);
     b.leafCluster(x+dx*lean*.8+.35,h*.82,z+dz*lean*.8+.2,.5,undefined,1.05,.95,.9);
     if(i%3===0)b.leafCluster(x+dx*lean*.55-.3,h*.62,z+dz*lean*.55-.2,.42,undefined,1.1,.8,.95);}
   b.bush(gx-2.4,gz+2.2,1.05);b.bush(gx+2.6,gz-1.8,.9,true);
   for(let i=0;i<7;i++)b.grassTuft(gx+(rnd()-.5)*8,gz+(rnd()-.5)*7,1+rnd()*.5);}
 yield*ck();
 for(const [gx,gz] of [[-240,168],[-206,202],[-272,204]] as [number,number][])
   for(let i=0;i<4;i++){yield*ck();const x=gx+(rnd()-.5)*4,z=gz+(rnd()-.5)*4;
     // r33b: identical straight pale poles with palm-feather crowns read
     // as green slabs. Per-plant lean, sheath bands wrapping the
     // pseudostem, a pup shoot at the foot, broader droopier leaves.
     const la=rnd()*6.28,lean=.14+rnd()*.3,lx=Math.cos(la)*lean,lz=Math.sin(la)*lean;
     b.taperedTube([[x,-.1,z],[x+lx*.5,1.5,z+lz*.5],[x+lx,3.05,z+lz]],[.17,.13,.09],b.mat('#93a37c',.94),6); // r30b banana pseudostem .48m dia read as a green slab at reading distance
     for(let k=0;k<3;k++){const t=.22+k*.27; // leaf-sheath wraps: alternating tone rings proud of the stem
       b.cyl(x+lx*t*t,.35+k*.82,z+lz*t*t,.155-k*.022,.165-k*.022,.18,
         b.mat(k%2?'#869873':'#9aa888',.94),7);} // r52a sheath bands were barber-pole stripes
     b.taperedTube([[x+.42,-.05,z+.3],[x+.55,.75,z+.38]],[.07,.045],b.mat('#8ba176',.94),5); // pup shoot
     b.leafCluster(x+.58,1.05,z+.4,.42,undefined,1.15,.8,1);
     for(let k=0;k<8;k++){yield*ck();const a=k/8*Math.PI*2+rnd()*.4;
       b.frond(x+lx,3.12+((k%3)-1)*.16,z+lz,2.3,1.35,a,.62+rnd()*.3,k%2?.3:-.3); // r57b flat umbrella crown, all blades one height/plane
     } // r52a droopier blades: flat umbrella crown
     for(let k=0;k<6;k++)b.sphere(x+lx+.12,2.6-k*.13,z+lz+.12,.09,b.mat('#a8a468',.85),1,1.5,1,0);}
 // well, cart, chicken coop, drying yard, market stalls on the commons
 yield*ck();
 {const x=-232,z=140;b.cyl(x,.55,z,1.05,1.15,1.1,b.mat('#7d8078',.94),11);b.contact(x,z,1.7);
  for(const dx of[-1.25,1.25]){yield*ck();b.cyl(x+dx,1.5,z,.09,.1,3,b.mat('#6b4a32',.9),7);}
  b.box(x,3.15,z,3.4,.16,2.4,b.mat('#8a6248',.9));b.cyl(x,2.45,z,.3,.3,2.3,b.mat('#7a5a3c',.88),9,0,Math.PI/2);
  b.tube(x,2.45,z,x,.95,z,.025,b.mat('#3a3f44',.7),5);b.cyl(x,.72,z,.3,.24,.46,b.mat('#4a6274',.6,.3),10);
  b.collider(x,z,1.25,1.25,1.2);}
 yield*ck();
 {const x=-208,z=150,ry=.5; // was parked in the fence gap the rural lane usesb.box(x,1.02,z,1.9,.16,3.1,b.mat('#8a6a4e',.88),ry);
  for(const dx of[-1.05,1.05])b.addGeo(new THREE.TorusGeometry(.72,.09,6,12),b.mat('#65503a',.92),
    x+dx*Math.cos(ry),.72,z-dx*Math.sin(ry),0,ry+Math.PI/2,0);
  b.contact(x,z,2);
  b.tube(x-.6,.95,z+1.4,x-.9,.25,z+3.4,.06,b.mat('#6b4a32',.9),6);
  b.tube(x+.6,.95,z+1.4,x+.9,.25,z+3.4,.06,b.mat('#6b4a32',.9),6);
  b.cluster(x,1.5,z-.4,1.02,b.mat('#b39a64',.97),1,.7,1.25);b.crateStack(x+2.4,z-1,2,.4);
  b.colliderSegs(x,z,Math.sin(ry),Math.cos(ry),1.85,.72,1.8);}
 yield*ck();
 {const x=-252,z=128;b.collider(x,z,1.85,1.35,2.05);b.texBox(x,.95,z,3.6,1.5,2.6,'wood',0,.75);
  b.box(x,1.95,z,4.2,.18,3.2,b.mat('#8a6248',.9));b.box(x,1.1,z+1.36,1.1,1.15,.1,b.mat('#2d3438',.9));
  b.fenceRun(x-3.4,z+3.2,x+3.4,z+3.2,'bamboo');b.fenceRun(x-3.4,z+3.2,x-3.4,z-.6,'bamboo');
  b.fenceRun(x+3.4,z+3.2,x+3.4,z-.6,'bamboo');
  for(let i=0;i<5;i++)b.sphere(x-2.2+i*1.1,.42,z+2.1,.34,b.mat(i%2?'#d8cdb4':'#c9a06a',.9),1,.82,1.2,0);}
 yield*ck();
 b.stall(-238,122,'RAU VƯỜN','#4d6b45');b.stall(-228,120,'TRỨNG GÀ TA','#a8895a');b.stall(-218,122,'MẬT ONG RỪNG','#9a7c4e');
 yield*ck();
 for(let i=0;i<8;i++)b.groundPlane(-244+i*3.4,132,2.7,4.6,'woven',.06*(i%3-1),.07); // grain drying mats
 yield*ck();
 // r54c: scatter only dodged the canal — tufts/trees landed ON the rural
 // road + dock spur (grass spikes in the asphalt foreground, An Binh Low).
 // Relocate to the verge instead of skipping: builder rnd sequence and
 // tri census stay identical, nothing grows through the carriageway.
 const vergeClear=(x:number,z:number):[number,number]=>{
   for(const [ax,az,bx,bz] of [[-205,112,-225,185],[-225,196,-205,198],[-205,198,-198,202]] as const){
     const dx=bx-ax,dz=bz-az,L2=dx*dx+dz*dz;
     const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/L2));
     const px=ax+dx*t,pz=az+dz*t,dd=Math.hypot(x-px,z-pz);
     if(dd<7.5){const s=dd>.01?1/dd:1,nx=dd>.01?(x-px)*s:-dz/Math.sqrt(L2),nz=dd>.01?(z-pz)*s:dx/Math.sqrt(L2);
       x=px+nx*8.2;z=pz+nz*8.2;}}
   return [x,z];};
 for(let i=0;i<30;i++){yield*ck();let x=-305+rnd()*165,z=105+rnd()*165;
   if(Math.abs(z-(185+(x+225)*.123))<8||Math.hypot(x+225,z-185)<24)continue;
   [x,z]=vergeClear(x,z);
   if(i%3===0)b.bush(x,z,.9+rnd()*.5,i%6===0);else b.tree(x,z,false,.8+rnd()*.65);}
 // meadow cover: tufts, scrub mats and bushes so the commons is not an empty checker field
 yield*ck();
 for(let i=0;i<150;i++){yield*ck();let x=-305+rnd()*170,z=100+rnd()*175;[x,z]=vergeClear(x,z); // r54c no tufts in asphalt
   if(Math.abs(z-(185+(x+225)*.123))<7.5||Math.hypot(x+225,z-185)<15)continue;
   let inPaddy=false;for(let pi=0;pi<16;pi++){const px=-292+(pi%4)*34,pz=132+Math.floor(pi/4)*30;
     if(Math.abs(x-px)<16&&Math.abs(z-pz)<14){inPaddy=true;break;}}
   if(inPaddy)continue;
   b.grassTuft(x,z,.75+rnd()*.8,rnd()>.6);
   if(i%4===0)b.leafCluster(x+1.5,.32,z+1,1.1+rnd()*1.3,undefined,1.35,.3,1.1);
   if(i%9===0)b.bush(x-2,z+2,.85+rnd()*.45,i%18===0);}
 // giant banyan: buttress roots, hanging aerial roots, stone ring bench, votive ribbons
 yield*ck();
 b.taperedTube([[-205,-.4,222],[-204.7,3,222.2],[-205.3,6.2,221.8],[-205,9.2,222]],
   [2.6,1.9,1.45,1.0],b.barkMat(),8);
 yield*ck();
 for(let i=0;i<7;i++){yield*ck();const a=i/7*Math.PI*2;
   b.tube(-205+Math.cos(a)*.9,3.4,222+Math.sin(a)*.9,-205+Math.cos(a)*3.1,.15,222+Math.sin(a)*3.1,.34,b.mat('#52402e',1),7);
   b.tube(-205+Math.cos(a)*4.6,8.6,222+Math.sin(a)*4.6,-205+Math.cos(a)*4.9,i%3?2.3:.4,222+Math.sin(a)*4.9,.032,b.mat('#6b543e',1),4);} // aerial roots: at r=.07 to the ground they read as bare flag poles
 yield*ck();
 for(let i=0;i<20;i++){yield*ck();const a=i/20*Math.PI*2+rnd()*.3,rr=2.6+(i%4)*1.65;
   b.leafCluster(-205+Math.cos(a)*rr,9.9+(i%4)*.95+rnd()*.5,222+Math.sin(a)*rr,1.85-(i%4)*.22,
     b.mat(LEAF[i%LEAF.length],.97),1.18,.68,1.05);}
 yield*ck();
 b.leafCluster(-205,12.9,222,2.5,b.mat(LEAF[1],.97),1.15,.7,1.05);
 yield*ck();
 b.leafCluster(-203.4,12.2,223.6,1.9,b.mat(LEAF[2],.97),1.12,.68,1);
 yield*ck();
 b.contact(-205,222,8.5);
 yield*ck();
 for(let i=0;i<8;i++){yield*ck();const a=i/8*Math.PI*2;
   b.texBox(-205+Math.cos(a)*4.6,.42,222+Math.sin(a)*4.6,2.5,.84,.8,'stone',-a);
   b.surfRect('banyan-ring',-205+Math.cos(a)*4.6,222+Math.sin(a)*4.6,1.25,.4,.84,false,-a);}
 yield*ck();
 for(let i=0;i<6;i++){yield*ck();const a=i*1.13;b.box(-205+Math.cos(a)*2.3,2.6+(i%3)*.7,222+Math.sin(a)*2.3,.34,1.15,.06,
   b.mat(['#a85a4c','#d3b26a','#b98a92'][i%3],.85),a);}
 yield*ck();
 b.colliderCircle(-205,222,2.7,13);
 for(let i=0;i<8;i++){const a=i/8*Math.PI*2;
   b.colliderSegs(-205+Math.cos(a)*4.6,222+Math.sin(a)*4.6,-Math.sin(a),Math.cos(a),1.25,.46,.82);}
 // dock planks + posts + crates + moored boat
 yield*ck();
 for(let x=-200;x<=-180;x+=2.05){yield*ck();b.box(x,.82,205,2.0,.24,5,b.mat((x/2|0)%2?'#9a7a56':'#8a6a4e',.88));} // r30b plank gap .15->.05
 for(const dz of[-2.1,2.1])b.box(-190,.62,205+dz,21,.22,.3,b.mat('#6b4a32',.9),0,false); // r30b dock stringers: planks floated over water
 b.surfRect('rural-dock',-190,205,11,2.5,.94);b.collider(-190,205,11,2.5,.92);
 b.surfSteps('rural-dock-steps',-190,200.9,0,1,4,0,.94,2);
 b.surfSteps('rural-dock-steps',-202.6,205,1,0,3,0,.94,2);
 yield*ck();
 for(let x=-199;x<=-181;x+=6)for(const dz of[-2.2,2.2])b.cyl(x,.3,205+dz,.15,.18,1.5,b.mat('#5d4630',.92),7);
 yield*ck();
 b.crateStack(-183,203.4,3,.3);b.barrel(-197,206.8,'#3d6b66');b.boat(-202,218,.25,'#6b4a32',.95,.05); // clear of veh-8 boat at (-188,213): exact overlap z-fought
 yield*ck();
 b.interact('farm-job','Chăm sóc vườn An Bình',-248,150,'job');b.interact('dock','Thuê thuyền ở bến An Bình',-190,205,'boat');
 // power line along the inter-district road with real sagging spans
 yield*ck();
 {const pts:[number,number][]=[];
  for(let i=0;i<30;i++){yield*ck();const x=-262+i*16.5;
    // Reroute north around the plaza: the straight line put a pole at
    // (2,36) dead centre of the spawn/gate frame, inside the fountain ring.
    let z=30+Math.sin(i*1.7)*7-26*Math.exp(-((x/55)**2));
    if(x>-90&&x<120)continue; // road lamps already line the centre; poles here landed on the carriageway/plaza
    if(x>=-200&&x<=-90)z=(35+(x+185)*-13/90)+11; // south verge of the Phố Cũ road, never its centreline
    if(Math.abs(x)<12)continue; // no pole in the plaza sightline
    pts.push([b.clearSignX(x,z),z]);} // pole clear of any district sign face it passes
  for(let i=0;i<pts.length;i++){yield*ck();const [x,z]=pts[i];
   b.cyl(x,4.2,z,.12,.16,8.4,b.mat('#4c4238',.9),7);b.colliderCircle(x,z,.22,8.4);b.box(x,7.95,z,3.1,.15,.15,b.mat('#4c4238',.9));
   b.contact(x,z,.7);
   if(i<pts.length-1){const [nx,nz]=pts[i+1],sag=Math.hypot(nx-x,nz-z)*.07;
     b.wire(x-1.4,8.05,z,nx-1.4,8.05,nz,sag,.02);b.wire(x+1.4,8.05,z,nx+1.4,8.05,nz,sag,.02);}}}
 yield 'Outer expansion';
 // --- Outer expansion toward 2.4x2.4km bounding box (prompt 5) ---
 // Satellite neighborhoods, coastal/highway/pass/rural routes; streamed by chunk, not sprawl.
 yield*ck();
 b.path([[205,82],[330,40],[520,-20],[760,-90]],12,false); // coastal highway stays inland
 yield*ck();
 b.path([[225,-85],[420,-180],[650,-300],[880,-430]],12,false); // port highway
 yield*ck();
 b.path([[-35,-225],[-180,-420],[-330,-620],[-520,-820]],10,false); // mountain pass extension
 yield*ck();
 b.path([[-225,185],[-430,330],[-650,520],[-860,720]],10,false); // rural road
 yield*ck();
 b.path([[-185,35],[-420,-40],[-680,-120],[-920,-180]],10,false); // old town west road
 yield*ck();
 b.path([[0,12],[180,-260],[360,-520],[520,-800]],11); // north avenue
 yield*ck();
 const outerSigns=['KHU DÂN CƯ MỚI','CHỢ SÁNG','CÀ PHÊ VEN ĐƯỜNG','TRẠM XĂNG VỊNH DƯƠNG','NHÀ NGHỈ HOÀNG HÔN','QUÁN CƠM ĐƯỜNG DÀI','XƯỞNG GỖ','TRƯỜNG HỌC AN BÌNH'];
 yield*ck();
 for(let i=0;i<52;i++){yield*ck();const a=i/52*Math.PI*2;const r=430+((i*67)%430);const x=Math.cos(a)*r,z=Math.sin(a)*r*.92;
   if((z>170&&x>60)||x>340)continue; // keep sea open (south + east)
   b.building(x,z,11+(i%4)*2,10+(i%3)*2,7+((i*7)%20),i,outerSigns[i%outerSigns.length],false,0,true);
   if(i%3===0)b.tree(x+14,z+8,z>180,.95);if(i%5===0)b.stall(x-13,z+10,outerSigns[(i+3)%outerSigns.length],'#4d6b62');}
 yield*ck();
 for(let i=0;i<72;i++){yield*ck();const a=rnd()*Math.PI*2,r=380+rnd()*620,x=Math.cos(a)*r,z=Math.sin(a)*r*.92;if((z>170&&x>60)||x>340)continue;
   if(z<-260)b.pine(x,z,.9+rnd()*.7);else b.tree(x,z,z>160,.85+rnd()*.7);
   if(i%4===0)b.bush(x+3,z+2,.9+rnd()*.5,i%8===0);if(i%6===0)b.rock(x-3,z+3,.8+rnd()*1.6);}
 yield*ck();
 for(let i=0;i<18;i++){yield*ck();const x=-820+(i%6)*95,z=430+Math.floor(i/6)*105;b.groundPlane(x,z,78,62,i%3?'rice':'grass',0,.05);
   b.texBox(x,.14,z-31.4,78,.28,.8,'dirt');b.texBox(x,.14,z+31.4,78,.28,.8,'dirt');
   b.surfRect('bund',x,z-31.4,39,.4,.28,true);b.surfRect('bund',x,z+31.4,39,.4,.28,true);}
 yield*ck();
 b.sign('VỊNH DƯƠNG • 6 KHU VỰC',0,6.6,74,12,0,'#173f4f');
 yield*ck();
 for(const dx of[-5.2,5.2]){yield*ck();b.cyl(dx,3.1,74,.16,.18,6.2,b.mat('#4a5157',.5,.55),8);b.colliderCircle(dx,74,.24,6.2);}

 yield 'district identity';
 // --- district identity / ground-breakup layer (visual only: no new colliders,
 // spawn/waypoint/interact points untouched, everything merged buckets) ---
 yield*ck();
 { // plaza: large rotated stone inlays break the flat disc between rings
  for(const [ix,iz] of [[-15,10],[15,10]] as [number,number][])
    b.groundPlane(ix,iz,8.5,8.5,'stone',Math.PI/4,.052); // north inlays only; south read as dark mats
  for(let i=0;i<6;i++)b.plane(-30+i*12,.06,63,7.5,.32,b.mat('#6d7a64',.9)); // worn bike-lane ticks, south street
  // (worn-field overlay planes removed: they read as dark mats on the cobble)
 }
 yield*ck();
 { // old town: stone street strips, planter + scooter rows, potted shade trees
  b.groundPlane(-185,31,124,7.5,'stone',0,.05);
  b.groundPlane(-185,64,124,6,'stone',0,.05);
  for(let i=0;i<7;i++){yield*ck();const x=-226+i*13.7;if(Math.abs(x+185)<9)continue;b.planter(x,44.5,0,.9);}
  for(let i=0;i<5;i++){yield*ck();const x=-202+i*6.4;if(Math.abs(x+185)<7)continue;
    b.scooter(x,62.5,.06,['#8a5a4e','#ddd6c6','#4a6274','#5d6e62','#9a7d5a'][i]);}
  b.tree(-220,61,false,.66);b.tree(-150,61,false,.66);b.tree(-185,14,false,.6);
 }
 yield*ck();
 { // beach: promenade, dune fence + rope, wet-sand gradient, showers, shade sails
  b.groundPlane(210,115.5,152,7,'pavement',0,.04); // promenade paving, not pale concrete slab
  // promenade life: palm grove rhythm, pergola shade, planters, sea-facing
  // benches and bollards so the strip between road and boardwalk is inhabited
  for(let x=148;x<=272;x+=18){yield*ck();if(Math.abs(x-238)<8||(x>194&&x<226))continue; // road crossing
    b.tree(x+(rnd()-.5)*2.4,111.6+(rnd()-.5)*1.6,true,.8+rnd()*.26);
    if(((x/18)|0)%2===0)b.planter(x+8,117.8,0,.95);
    else b.bench(x+8,117.6,Math.PI);}
  for(const [x,z] of [[158,102],[176,106],[190,100]] as [number,number][])
    b.tree(x,z,true,.95+rnd()*.3); // west sand shade palms, clear of the road
  for(const x of[166,254]){yield*ck(); // timber pergolas with slatted shade + bench pairyield*ck();
    for(const dx of[-3.1,3.1])for(const dz of[-1.7,1.7]){
      b.cyl(x+dx,1.45,114.6+dz,.11,.13,2.9,b.mat('#6b4a32',.9),7);b.colliderCircle(x+dx,114.6+dz,.17,2.9);}
    for(let k=0;k<7;k++){yield*ck();b.box(x,3.02,112.5+k*.68,7.4,.09,.4,b.mat('#7a5638',.88),0,false);}
    for(const dz of[-1.9,1.9]){yield*ck();b.box(x,2.86,114.6+dz,7.4,.16,.18,b.mat('#5d4630',.9),0,false);}
    b.bench(x-1.7,115.4,Math.PI);b.bench(x+1.7,115.4,Math.PI);
    b.leafCluster(x-3.1,3.48,112.9,.85,undefined,1.25,.4,1);
    b.leafCluster(x+3.2,3.44,116.2,.74,undefined,1.2,.4,.95);
    b.contact(x,114.6,4.4,.62);}
  for(let x=152;x<=270;x+=11.8){yield*ck();if(Math.abs(x-238)<7||(x>198&&x<224))continue;b.bollard(x,120.6);}
  // mid-sand activity + dune grass band behind the boardwalk
  const extraTowels:[number,number,number][]=[[146,150,.5],[176,172,-.4],[196,148,.8],[224,174,.1],[248,146,-.7],[276,168,.4],[160,176,-.9],[264,178,.9]];
  extraTowels.forEach(([x,z,ry],i)=>{
    b.groundPlane(x,z,1.15,2.3,'woven',ry,.07);
    b.plane(x,.078,z,.85,2.05,b.mat(['#a87a6a','#6d8288','#c9b284','#6d8474'][i%4],.95),ry);
    if(i%2===0)b.umbrella(x+1.4,z-.7,0,2.05,CANVAS[(i+2)%CANVAS.length],.07);
    b.cooler(x-.95,z+.7,ry+.4,['#5d6e66','#9a5a48','#c9bda2','#6d7a72'][i%4]);
    b.contact(x,z,1.15,1.5,ry);});
  for(let i=0;i<64;i++){yield*ck();const x=140+rnd()*150,z=133.8+rnd()*4.6;
    if(Math.abs(x-238)<6.5)continue;
    b.grassTuft(x,z,.95+rnd()*.7,true);
    if(i%4===0)b.leafCluster(x+1.2,.34,z+.8,1+rnd()*.8,undefined,1.45,.3,1.12);}
  for(const [px2,pz2,pw,pd,ry2] of [[176,120,26,6,.06],[228,119,30,6.5,-.04],[262,121,20,5.5,.1],[196,139,24,7,-.08],[244,141,26,7,.05]] as [number,number,number,number,number][])
    b.groundPlane(px2,pz2,pw,pd,'sand',ry2,.042); // r41b trampled sand: 'dirt' tint printed hard brown rectangles on the beach
  // (no tuft strip here: z118-124 is road/promenade edge, tufts read as weeds in asphalt)
  for(let x=154;x<=268;x+=15.2){yield*ck();if(Math.abs(x-238)<8)continue;
    b.planter(x,132.3,0,.9); // off the deck edge (125.2-130.8), clear of dune fence 133.5
    if(((x/15.2)|0)%2===0)b.bike(x+5.4,123.4,.14,['#9a5a48','#4d6b62','#4a6274'][((x/15.2)|0)%3]);} // r39b z124.9 straddled the deck edge (125.2): rear wheel sunk through the planks; 123.4 parks both wheels on sand
  b.wetSand(210,.058,185.6,192,3.2,'z',.72,1,.18); // r43c stacked bands share one global gradient (was 3 hard-edged stripes)
  b.wetSand(210,.055,178.5,192,5.5,'z',0,.48,.34);
  b.wetSand(210,.062,182.6,192,2.6,'z',.485,.71,.26);
  let prevPost:[number,number]|null=null;
  for(let x=150;x<=270;x+=8){yield*ck();
    if((x>230&&x<248)||(x>154&&x<170)||(x>188&&x<204)||(x>254&&x<270)){prevPost=null;continue;} // hut/pier gaps
    b.cyl(x,.5,133.5,.07,.09,1.05,b.mat('#6b543e',.92),7);b.colliderCircle(x,133.5,.12,1.05);
    if(prevPost)b.tube(prevPost[0],.92,133.5,x,.92,133.5,.028,b.mat('#a89474',.95),4);
    prevPost=[x,133.5];}
  for(const x of[176,244]){yield*ck();b.colliderCircle(x,124.5,.14,2.3);b.cyl(x,1.15,124.5,.07,.09,2.3,b.mat('#7d8a8e',.45,.55),8);
    b.tube(x,2.28,124.5,x,2.28,125.3,.04,b.mat('#7d8a8e',.45,.55),6);
    b.cyl(x,.06,125.3,.85,.95,.1,b.mat('#8a8578',.9),12);
    b.sign('TẮM TRÁNG',x,1.72,124.4,1.7,Math.PI,'#245b6b');}
  for(const [x,z] of [[172,146],[232,144]] as [number,number][]){yield*ck();
    for(const [dx,dz] of [[-2.6,-1.8],[2.6,-1.8],[0,2.4]] as [number,number][]){yield*ck();
      b.cyl(x+dx,1.25,z+dz,.05,.06,2.5,b.mat('#6b4a32',.9),6);}
    b.addGeo(new THREE.CylinderGeometry(.2,3.2,1.15,3,1,true),b.umbrellaMat('#b8ac92'),x,2.9,z,0,.5,0);}
  for(const x of[158,262]){yield*ck();b.colliderCircle(x,119,.14,6.8);b.cyl(x,3.4,119,.06,.08,6.8,b.mat('#9aa0a3',.4,.6),7);
    b.box(x+1.05,6.35,119,2.1,.95,.05,b.mat(x<200?'#4d6b62':'#9a5a48',.85),.1);}
  // dune-end scrub + grass so the sand edges are not empty pale planes
  for(let i=0;i<46;i++){yield*ck();const x=i%2?132+rnd()*26:262+rnd()*30,z=104+rnd()*72;
    if(Math.abs(z-128)<5)continue;
    b.grassTuft(x,z,.9+rnd()*.7,true);
    if(i%3===0)b.bush(x+1.8,z+1.2,.8+rnd()*.5,i%9===0);
    if(i%5===0)b.leafCluster(x-1.6,.34,z-1,1+rnd()*.9,undefined,1.45,.3,1.12);}
 }
 yield*ck();
 { // pass: conforming stone terrace ribbon, framing pines, outcrops, scrub
  
  b.pine(-26,-194,1.12);b.pine(16,-234,1.05);b.pine(-34,-226,.95);
  for(const [x,z,r] of [[-20,-222,1.7],[4,-198,1.3],[-14,-238,2.1],[18,-216,1.5]] as [number,number,number][]){yield*ck();b.rock(x,z,r);}
  for(let i=0;i<26;i++){yield*ck();const x=-44+rnd()*72,z=-246+rnd()*56;
    if(Math.hypot(x+8,z+214)<13)continue;
    b.grassTuft(x,z,.85+rnd()*.7,rnd()>.45);
    if(i%3===0)b.leafCluster(x+1.6,groundHeight(x+1.6,z+1)+.3,z+1,1.05+rnd()*.9,undefined,1.3,.32,1.1,rnd()>.5?'pine':'leaf');}
  // foreground ground cover ring around the arrival viewpoint: fern/scrub
  // mats + tufts at reading distance, clear of the road and terrace
  const segD=(x:number,z:number,ax:number,az:number,bx:number,bz:number)=>{
    const dx=bx-ax,dz=bz-az,t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz)));
    return Math.hypot(x-(ax+dx*t),z-(az+dz*t));};
  for(let i=0;i<150;i++){yield*ck();const x=-56+rnd()*96,z=-256+rnd()*74;
    if(Math.hypot(x+8,z+214)<5.5||Math.hypot(x+8,z+262)<8||Math.hypot(x-6,z+192)<16)continue; // r8: veh-7 bay (bush landed on spawn after rnd shuffle)
    if(segD(x,z,-35,-178,-58,-238)<9||segD(x,z,-58,-238,-8,-282)<9)continue; // keep off asphalt
    b.grassTuft(x,z,1+rnd()*.9,rnd()>.5);
    if(i%2===0)b.leafCluster(x+1.4,groundHeight(x+1.4,z+1)+.32,z+1,1.15+rnd()*1.2,undefined,1.4,.34,1.15,rnd()>.45?'pine':'leaf');
    if(i%5===0)b.bush(x-1.8,z-1.2,.8+rnd()*.55,i%15===0);
    if(i%7===0)b.rock(x-2,z+1.5,.45+rnd()*.95);}
  // worn dirt/rock patches breaking the lawn read on the pass apron
  for(const [px2,pz2,pr] of [[-24,-206,9],[8,-220,8],[-16,-232,10],[14,-200,6.5],[-34,-218,7]] as [number,number,number][])
    b.groundDisc(px2,pz2,pr,'dirt',.04); // conforming discs: flat planes float on the slope
 }
 yield*ck();
 { // port: concrete slab patches over asphalt, lane arrows, warehouse trim band
  for(const [x,z,w2,d2] of [[192,-72,46,32],[242,-66,42,28],[214,-118,52,30]] as [number,number,number,number][]){yield*ck();
    b.groundPlane(x,z,w2,d2,'road',0,.055);} // r30b patches were the tan field left over the asphalt disc
  for(const [x,z,ry] of [[206,-62,0],[232,-80,Math.PI/2],[188,-96,-Math.PI/2]] as [number,number,number][]){yield*ck();
    b.plane(x,.085,z,.55,4.6,b.mat('#bdb5a2',.85),ry);
    b.plane(x+Math.sin(ry)*2.6,.085,z+Math.cos(ry)*2.6,1.9,1.5,b.mat('#bdb5a2',.85),ry+Math.PI/4);}
  for(let i=0;i<5;i++){yield*ck();const x=178+i*24;
    b.box(x,8.35,-45.62,19.2,.55,.2,b.mat('#46586a',.58,.38));
    b.box(x,1.62,-49.9,17,.34,.24,b.mat('#3a3f44',.7,.3));}
 }
 yield*ck();
 { // rural: dirt paths, tree line behind village, foreground ripe patch + bunds
  b.ribbon(-202,168,-225,186,2.2,b.groundMat('dirt'),.07,GROUND_TILE.dirt,undefined,true);
  b.ribbon(-202,168,-192,142,2,b.groundMat('dirt'),.07,GROUND_TILE.dirt,undefined,true);
  for(let x=-292;x<=-156;x+=13){yield*ck();if(Math.abs(x+225)<10)continue;
    b.tree(x+(rnd()-.5)*3,94+(rnd()-.5)*4,false,.85+rnd()*.35);
    if(((x/13)|0)%2===0)b.tree(x+6+(rnd()-.5)*3,80+(rnd()-.5)*5,false,1+rnd()*.4);}
  for(let i=0;i<16;i++){yield*ck();const x=-318+rnd()*190,z=i%2?262+rnd()*26:66+rnd()*20;
    b.leafCluster(x,3.4+rnd()*1.6,z,4.2+rnd()*2.4,undefined,1.5,.62,1.1);} // distant canopy, no blue slabs
  b.groundPlane(-240,156,34,22,'ripe',.05,.055);
  for(const [bx,bz,bw,bd] of [[-240,144.6,34.6,1.1],[-240,167.4,34.6,1.1],[-257.4,156,1.1,23.6],[-222.6,156,1.1,23.6]] as [number,number,number,number][]){yield*ck();
    b.texBox(bx,.11,bz,bw,.22,bd,'dirt');b.groundPlane(bx,bz,bw,bd,'grass',0,.235);b.surfRect('bund',bx,bz,bw/2,bd/2,.235,true);}
  b.fenceRun(-252,140,-238,140,'bamboo');
  for(let i=0;i<18;i++){yield*ck();const x=-282+i*7.4,z=176+(x+298)*.123+(i%2?7.6:-1.2);
    b.grassTuft(x,z,1+rnd()*.6,rnd()>.6);} // canal reeds
  // bund tree line + shrubs between paddies, path-edge grass and stepping
  // stones: the field foreground stops reading as empty scribble planes
  for(let x=-296;x<=-152;x+=24){yield*ck();if(Math.abs(x+225)<11)continue;
    b.tree(x+(rnd()-.5)*3,119.5+(rnd()-.5)*2,false,.8+rnd()*.4);
    if(((x/24)|0)%2===0)b.bush(x+9,149.5,.9+rnd()*.4,((x/24)|0)%4===0);
    else b.tree(x+9,209.5+(rnd()-.5)*2,false,.75+rnd()*.4);}
  for(let i=0;i<70;i++){yield*ck();let x=-302+rnd()*162,z=108+rnd()*158;[x,z]=vergeClear(x,z); // r54c
    if(Math.abs(z-(185+(x+225)*.123))<7.5||Math.hypot(x+225,z-185)<14)continue;
    let inPaddy=false;for(let pi=0;pi<16;pi++){const px=-292+(pi%4)*34,pz=132+Math.floor(pi/4)*30;
      if(Math.abs(x-px)<15.5&&Math.abs(z-pz)<13.5){inPaddy=true;break;}}
    if(inPaddy)continue;
    b.grassTuft(x,z,.85+rnd()*.7,rnd()>.65);
    if(i%5===0)b.leafCluster(x+1.3,.3,z+.9,1.05+rnd()*.9,undefined,1.35,.3,1.1);}
  for(let i=0;i<9;i++){yield*ck();const t=i/8,x=-202+(-225+202)*t,z=168+(186-168)*t;
    b.cyl(x,.09,z,.62,.7,.12,b.mat('#8a8578',.94),9,0,0,false);b.surfDisc('stepping-stone',x,z,.62,.15);} // stepping stones to the bridge
  for(let i=0;i<56;i++){yield*ck();let x=-264+rnd()*82,z=198+rnd()*38;[x,z]=vergeClear(x,z); // r54c spur asphalt
    if(Math.hypot(x+225,z-209)<7||Math.abs(x+225)<4.5)continue;
    b.grassTuft(x,z,.9+rnd()*.7,rnd()>.6);
    if(i%4===0)b.leafCluster(x+1.3,.3,z+.9,1+rnd()*.9,undefined,1.35,.3,1.1);
    if(i%9===0)b.bush(x-2,z+1.6,.85+rnd()*.4,i%18===0);}
  b.tree(-248,224,false,.95);b.tree(-202,228,false,.88);
  // canal-bank reeds + path-edge scrub in the arrival foreground
  for(let i=0;i<52;i++){yield*ck();let x=-262+rnd()*86,z=158+rnd()*30;[x,z]=vergeClear(x,z); // r54c
    if(Math.abs(z-(185+(x+225)*.123))<6.5||Math.hypot(x+225,z-185)<13)continue;
    b.grassTuft(x,z,.95+rnd()*.7,rnd()>.7);
    if(i%4===0)b.leafCluster(x+1.3,.32,z+.9,1+rnd()*.9,undefined,1.35,.3,1.1);
    if(i%9===0)b.bush(x-2,z+1.6,.85+rnd()*.4,i%18===0);}
 }
 yield*ck();
 { // foreground dressing at the six gate viewpoints (visual only, no colliders:
   // NPC anchors / walkways / spawns stay exactly as audited)
   // beach: plank crossing over the sand to the water, grass + towels flanking it
   b.deckBox(212,.16,150,3,.16,46,'wood',false,true);
   for(let z=130;z<=170;z+=8)for(const dx of[-1.7,1.7])b.cyl(212+dx,.32,z,.07,.09,.72,b.mat('#6b543e',.92),6);
   for(let i=0;i<26;i++){yield*ck();const x=196+rnd()*34,z=134+rnd()*38;
     if(Math.abs(x-212)<2.6)continue;b.grassTuft(x,z,.9+rnd()*.6,true);}
   for(const [x,z,ry] of [[202,142,.4],[222,158,-.5],[198,164,.9]] as [number,number,number][]){yield*ck();
     b.groundPlane(x,z,1.15,2.3,'woven',ry,.07);
     b.umbrella(x+1.5,z-.6,0,2,CANVAS[(x|0)%CANVAS.length],.06);
     b.cooler(x-1,z+.7,ry+.4,'#7a6a52');b.contact(x,z,1.2,1.5,ry);}
   // port: dock-edge bollards, pallet/barrel clusters, tyre scuffs on the apron
   for(let x=186;x<=264;x+=13){yield*ck();b.bollard(x,-51.2);}
   for(const [x,z] of [[198,-50.8],[246.5,-50.6],[262,-62]] as [number,number][]){yield*ck(); // r39b 244 sat inside the warehouse crateStack at (243.2,-50.6): pallet slabs sliced the crate
     for(let k=0;k<3;k++){yield*ck();b.texBox(x,.14+k*.17,z,1.5,.15,1.3,'wood',k*.12,.8);}
     b.surfRect('pallet-stack',x,z,.75,.65,.555);b.collider(x,z,.75,.65,.53);
     b.barrel(x+1.6,z+.4,'#5d6e62');b.barrel(x+2.3,z-.5,'#74544c');b.contact(x+1,z,1.9,.7);}
   for(let i=0;i<10;i++){yield*ck();b.plane(190+rnd()*66,.066,-64+rnd()*16,3.5+rnd()*5,.3,b.mat('#4c4f4a',.96),rnd()*.7-.35);} // r10: scuffs read as black dash decals
   // rural: haystacks, scarecrow, path fence + shrubs in the arrival foreground
   for(const [x,z] of [[-238,172],[-196,138],[-252,196]] as [number,number][]){yield*ck();
     // r33b: same hayGeo thatch profile as the orchard stacks; the
     // jittered cone + skirt cone still read as a toy hat here.
     b.addGeo(b.hayGeo(1.45,2.2,x),b.mat('#9a7f52',.97),x,1.1,z,0,x,0);
     b.haySpill(x,z,1.45);
     b.contact(x,z,1.7);b.colliderCircle(x,z,1.45,2.2);}
   {const x=-206,z=150;b.cyl(x,1.1,z,.05,.06,2.2,b.mat('#6b4a32',.9),6);
    b.tube(x-.85,1.72,z,x+.85,1.82,z,.04,b.mat('#6b4a32',.9),5);
    b.box(x,1.32,z,.62,.85,.3,b.mat('#7a6a52',.95),.15);
    b.sphere(x,2.02,z,.21,b.mat('#c9a86a',.95),1,1.05,1,0);
    b.cone(x,2.32,z,.42,.3,b.mat('#a98a52',.95),0,0,9);b.contact(x,z,.8);b.colliderCircle(x,z,.26,2.2);}
   b.fenceRun(-224,146,-218,145,'bamboo');b.fenceRun(-192,164,-178,172,'bamboo');
   for(const [x,z] of [[-218,140],[-200,176],[-232,158],[-188,150]] as [number,number][]){yield*ck();
     b.bush(x,z,1+rnd()*.35,rnd()>.5);}
   // old town: market stools, baskets and mats in front of the stall row
   for(let i=0;i<8;i++){yield*ck();const x=-212+i*7.6,z=47.6+(i%2)*1.6;
     b.cyl(x,.24,z,.21,.24,.48,b.mat(['#5d7d84','#9a5a48','#6d8474','#a8895a'][i%4],.8),8);
     b.cyl(x+.85,.3,z+.5,.34,.27,.6,b.mat('#a07a52',.92),8);
     b.leafCluster(x+.85,.68,z+.5,.3,undefined,1.1,.5,1);
     if(i%2===0)b.groundPlane(x+2.6,z+1.4,2.6,1.8,'woven',i*.2,.065);}
   // pass: viewpoint signpost, bench and framing pines clear of the road
   b.signpost(-13,-200,[['ĐÈO HẢI VÂN ↑','#245b43'],['VỊNH DƯƠNG ↓','#173f4f']],.5);
   b.bench(-2,-196,.4);b.pine(-20,-206,.9);b.pine(8,-214,.82);
   b.rock(-16,-192,.9);b.rock(6,-202,.7);
   // centre: potted shrubs flanking the south plaza entrance
   for(const dx of[-10.5,10.5]){yield*ck();b.colliderCircle(dx,52.6,.6,.95);b.cyl(dx,.3,52.6,.48,.58,.6,b.groundMat('stone'),11);
     b.leafCluster(dx,1.02,52.6,.56,undefined,.95,.92,0.92);b.contact(dx,52.6,.9);}
   // iteration-3 ground wear: fallen-leaf drifts under plaza trees, market
   // drain + worn aisle paint, beach trample path, rural dock path/fence.
   // Visual only, no colliders, walkways stay clear.
   for(let i=0;i<8;i++){yield*ck();const a2=(i+.5)/8*Math.PI*2;
     b.leafCluster(Math.cos(a2)*18.6,.1,24+Math.sin(a2)*18.6,1.15,undefined,1.45,.14,1.15);}
   for(const [x,z,ry] of [[-196,58.5,.04],[-176,59.2,-.03],[-162,57.8,.06]] as [number,number,number][])
     b.groundPlane(x,z,9,3.4,'dirt',ry,.058); // market aisle wear over stone
   b.ribbon(-222,61.8,-150,61.8,.42,b.mat('#3c3a34',.95),.062,4); // drain channel
   for(let x=-218;x<=-154;x+=8)b.box(x,.075,61.8,1.1,.04,.5,b.mat('#2e3236',.6,.5),0,false); // drain grates
   b.groundPlane(224,121.5,16,5.5,'sand',-.08,.05); // r41b trampled sand at sign/boardwalk entry (was dirt rectangle)
   b.groundPlane(204,118,14,5,'sand',.05,.05); // r41b same
   b.ribbon(-214,208,-196,198,2.4,b.groundMat('dirt'),.06,GROUND_TILE.dirt,undefined,true); // dock path
   b.fenceRun(-216,204,-206,198,'bamboo');
   for(let i=0;i<14;i++){yield*ck();let x=-214+rnd()*22,z=196+rnd()*14;[x,z]=vergeClear(x,z); // r54c dock spur
     if(Math.abs(z-205)<3.4)continue;b.grassTuft(x,z,.95+rnd()*.6,rnd()>.65);
     if(i%4===0)b.leafCluster(x+1.2,.3,z+.8,1+rnd()*.8,undefined,1.35,.3,1.1);}
   b.crateStack(-199,207.5,2,.4);b.barrel(-197.6,206.4,'#74544c');
 }
 yield 'finish';
 yield* b.finishSteps(); return b;
}
// Synchronous wrapper for tests/tools; the game drives buildCitySteps()
// across frames so menu/intro paint before the city build blocks.
export function buildCity(){const it=buildCitySteps();let r=it.next();while(!r.done)r=it.next();return r.value;}
