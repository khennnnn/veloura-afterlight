import * as THREE from 'three';
export class FixedTimestep { accumulator=0; step:number; maxSteps:number;
 constructor(step=1/60,maxSteps=4){
  // A non-positive/NaN step made advance() fire maxSteps zero-dt steps
  // every frame forever; clamp both knobs to sane values once.
  this.step=Number.isFinite(step)&&step>0?step:1/60;
  this.maxSteps=Number.isFinite(maxSteps)?Math.min(16,Math.max(1,Math.floor(maxSteps))):4;}
 advance(frame:number,fn:(dt:number)=>void){ // NaN frame (bad rAF timestamp
  // diff) poisoned the accumulator forever: sim froze, alpha NaN.
  if(!Number.isFinite(frame))frame=0;
  if(!Number.isFinite(this.accumulator))this.accumulator=0;
  this.accumulator+=Math.min(Math.max(frame,0),.1);let n=0;
  // Epsilon: rAF timestamp diffs at 144Hz accumulate float error that
  // left accumulator a hair under one step (alpha pinned at 1.0), so
  // sim steps bunched irregularly instead of an even 5-per-12-frames.
  // Subtract BEFORE fn: a throwing step (listener cascade in fixedUpdate)
  // used to leave its time in the accumulator, so every later frame
  // retried the same poisoned step until the loop-error halt fired.
  while(this.accumulator>=this.step-1e-9&&n<this.maxSteps){
   this.accumulator=Math.max(0,this.accumulator-this.step);n++;fn(this.step);}
  if(n===this.maxSteps)this.accumulator=0;return n;}
 /** Interpolation alpha in [0,1) toward the next fixed step. */
 get alpha(){return Math.min(1,this.accumulator/this.step);}
 reset(){this.accumulator=0;} }
const LOD_RATES=[1,.5,.22,0];
export class LODManager { constructor(public distances=[55,130,260]){}
 level(distance:number,qualityScale=1,prevLevel?:number){
  const qs=Number.isFinite(qualityScale)?Math.max(.35,qualityScale):1;
  const d=(Number.isFinite(distance)?Math.abs(distance):Infinity)/qs;
  let lvl=d<this.distances[0]?0:d<this.distances[1]?1:d<this.distances[2]?2:3;
  // Hysteresis: hold the previous level inside an 8% band around a boundary
  // so an object hovering at the threshold does not flicker every frame.
  // Adjacent levels only: a teleport from culled (3) to 52m used to hold
  // level 3 inside the 55m band (pop-in delayed until 50.6m) because the
  // boundary was picked from min(prev,lvl) regardless of jump size.
  if(prevLevel!==undefined&&Math.abs(lvl-prevLevel)===1){
    const boundary=this.distances[Math.min(prevLevel,lvl)];
    if(boundary&&Math.abs(d-boundary)<boundary*.08)lvl=prevLevel;}
  return lvl;}
 shouldAnimate(distance:number,qualityScale=1){return this.level(distance,qualityScale)<3;}
 updateRate(distance:number,qualityScale=1){return LOD_RATES[this.level(distance,qualityScale)];} }
export type AABB={x:number;z:number;hw:number;hd:number;y0:number;y1:number};
export class PhysicsWorld { // deterministic capsule/AABB equivalent for browser open-world
 resolveCircle(pos:THREE.Vector3,radius:number,colliders:AABB[]){
  if(!Number.isFinite(pos.x)||!Number.isFinite(pos.z)||!(radius>0))return false;
  let hit=false;for(const c of colliders){
   // y0 was ignored: walking UNDER an elevated collider (bridge deck,
   // housing floor slab) collided with it horizontally.
   if(pos.y>c.y1||pos.y<c.y0)continue;
   const dx=pos.x-c.x,dz=pos.z-c.z,px=c.hw+radius-Math.abs(dx),pz=c.hd+radius-Math.abs(dz);
   if(px>0&&pz>0){hit=true;if(px<pz)pos.x=c.x+Math.sign(dx||1)*(c.hw+radius);else pos.z=c.z+Math.sign(dz||1)*(c.hd+radius);}}return hit;}
 raycastDown(x:number,z:number,ground:(x:number,z:number)=>number){return ground(x,z);} }
const EMPTY_KEYS:string[]=[];
export class ChunkStreamer { loaded=new Set<string>();
 private lastCx=NaN; private lastCz=NaN; private lastRadius=-1;
 constructor(public chunkSize=90,public radius=2){}
 key(x:number,z:number){return `${Math.floor(x/this.chunkSize)},${Math.floor(z/this.chunkSize)}`;}
 desired(x:number,z:number){const cx=Math.floor(x/this.chunkSize),cz=Math.floor(z/this.chunkSize),out=new Set<string>();
  for(let i=-this.radius;i<=this.radius;i++)for(let j=-this.radius;j<=this.radius;j++)out.add(`${cx+i},${cz+j}`);return out;}
 /** Called every frame by the game loop: when the player is still inside
  *  the same chunk (the overwhelmingly common case) this returns without
  *  allocating a Set, key strings or empty arrays — cell coords compare
  *  numerically and the empty load/unload arrays are shared. A NaN
  *  position (one bad physics frame) used to unload every chunk and
  *  load 'NaN,*' keys; it now leaves the loaded set untouched. */
 update(x:number,z:number){
  if(!Number.isFinite(x)||!Number.isFinite(z))
    return {load:EMPTY_KEYS,unload:EMPTY_KEYS,loaded:this.loaded.size,cached:true};
  const cx=Math.floor(x/this.chunkSize),cz=Math.floor(z/this.chunkSize);
  if(cx===this.lastCx&&cz===this.lastCz&&this.radius===this.lastRadius)
    return {load:EMPTY_KEYS,unload:EMPTY_KEYS,loaded:this.loaded.size,cached:true};
  this.lastCx=cx;this.lastCz=cz;this.lastRadius=this.radius;
  const want=this.desired(x,z);const load=[...want].filter(k=>!this.loaded.has(k));const unload=[...this.loaded].filter(k=>!want.has(k));
  load.forEach(k=>this.loaded.add(k));unload.forEach(k=>this.loaded.delete(k));
  return {load,unload,loaded:this.loaded.size,cached:false};}
 reset(){this.loaded.clear();this.lastCx=NaN;this.lastCz=NaN;this.lastRadius=-1;} }
/**
 * FPS-cap pacer driven by requestAnimationFrame timestamps.
 * The naive check `if(frame < 1/cap) return` after updating `last=now`
 * starves rendering forever whenever the display refresh is faster than
 * the cap (e.g. cap 30 on a 60Hz screen: every 16.7ms frame is "too
 * early", so nothing ever renders). This pacer instead keeps an absolute
 * deadline: frames before the deadline are skipped without moving it,
 * and the deadline advances by exactly one interval per rendered frame
 * (clamped so a long stall cannot cause a catch-up burst).
 */
export class FramePacer {
  private deadline=0; private cap=0;
  reset(){this.deadline=0;}
  /** True when this rAF tick should render. cap<=0 means unlimited. */
  shouldRender(nowMs:number,cap:number){
    if(!Number.isFinite(nowMs)){this.deadline=0;return true;} // NaN deadline disabled the cap forever
    if(!cap||cap<=0){this.cap=0;this.deadline=0;return true;}
    if(cap!==this.cap){this.cap=cap;this.deadline=0;}
    const interval=1000/cap;
    // Tolerance: a vsync tick landing a hair before the deadline (float
    // rounding, timestamp jitter) must render NOW. Without it the frame
    // slips a whole vsync and intervals alternate 50/17ms at cap 30 on a
    // 60Hz screen — the menu-background judder. Rendering up to ~4ms
    // early keeps the absolute phase, so pacing stays even.
    if(nowMs<this.deadline-Math.min(4,interval*.2))return false;
    this.deadline=this.deadline?this.deadline+interval:nowMs+interval;
    // Fell more than one interval behind (tab switch, hitch): re-anchor
    // instead of rendering back-to-back frames to "catch up".
    if(this.deadline<nowMs)this.deadline=nowMs+interval;
    return true;
  }
}
/**
 * Render cap actually applied this frame. Gameplay uses the user's cap
 * as-is; a paused/lobby/intro scene (sim frozen, overlay owns input)
 * renders at most 30fps — full-rate rendering behind pause/settings/
 * phone burned the weak GPU the preset exists to protect, and the
 * static scene's inflated fps fed Auto quality upgrade evidence it
 * had not earned in gameplay. A lower user cap still wins.
 */
export function effectiveRenderCap(userCap:number,active:boolean){
  if(active)return userCap;
  return userCap>0?Math.min(userCap,30):30;
}
/**
 * Per-event mouse-look delta limit, scaled by the time since the last
 * event so the cap is a constant pointer VELOCITY (~8,500px/s), not a
 * constant per event. The old flat 140px/event cap silently truncated
 * fast flicks exactly on weak machines: browsers coalesce mousemove
 * to frame rate, so at 20fps a 3,000px/s flick arrives as 150px
 * events and lost rotation every frame (look felt capped/laggy).
 * A long gap (>250ms: alt-tab/refocus spike, movement in the
 * thousands) keeps the tight 140px limit.
 */
export function mouseDeltaLimit(dtMs:number){
  if(!Number.isFinite(dtMs)||dtMs<0||dtMs>250)return 140;
  return Math.min(560,140+Math.max(0,dtMs-8)*6.5);
}
/**
 * Render-side extrapolation lead: sim state is `accSec` old at render
 * time (fixed 60Hz steps under a 90-240Hz display leave half the
 * rendered frames with a frozen player/camera focus — visible judder
 * while mouse-look stays smooth). Offsetting only the rendered mesh +
 * camera focus by vel*acc (never the sim position) restores
 * continuous motion with zero added input latency. Magnitude-clamped
 * so a crash/stop next step cannot snap back more than maxLead.
 */
export function extrapolationLead(vx:number,vy:number,vz:number,accSec:number,
  maxLead:number,out:{x:number;y:number;z:number}){
  const acc=Math.min(Math.max(Number.isFinite(accSec)?accSec:0,0),1/60);
  // A NaN velocity component used to pass straight through (NaN>maxLead
  // is false) and poison the rendered mesh/camera position for good.
  const f=(v:number)=>Number.isFinite(v)?v:0;
  out.x=f(vx)*acc;out.y=f(vy)*acc;out.z=f(vz)*acc;
  const m=Math.hypot(out.x,out.y,out.z);
  const cap=Number.isFinite(maxLead)&&maxLead>0?maxLead:0;
  if(m>cap&&m>0){const k=cap/m;out.x*=k;out.y*=k;out.z*=k;}
  return out;
}
/**
 * Rotate a camera boom offset by the yaw/pitch delta the player just
 * applied, preserving its length. Mouse-look updates camYaw instantly,
 * but the camera position then lerped toward the new desired spot at
 * 9/s: at a 2.5rad/s flick the view trailed the hand by ~14 degrees
 * and the boom chord-shrank 8.5m -> 8.2m, then re-expanded — the
 * floaty/swingy TPS feel. Rotating the existing offset by the same
 * delta removes the angular lag stage entirely; the position lerp
 * afterwards only smooths focus translation, zoom and collision
 * push-out, which is what it is for. Pitch is clamped to the same
 * range the input allows so a saturated pitch cannot wind the boom
 * past vertical.
 */
export function rotateBoomOffset(ox:number,oy:number,oz:number,
  dYaw:number,dPitch:number,out:{x:number;y:number;z:number}){
  const len=Math.hypot(ox,oy,oz);
  if(!(len>1e-6)||!Number.isFinite(dYaw)||!Number.isFinite(dPitch)
    ||(!dYaw&&!dPitch)){out.x=ox;out.y=oy;out.z=oz;return out;}
  const yaw=Math.atan2(ox,oz)+dYaw;
  const pitch=Math.min(1.05,Math.max(-.18,
    Math.asin(Math.min(1,Math.max(-1,oy/len)))+dPitch));
  const cp=Math.cos(pitch);
  out.x=Math.sin(yaw)*cp*len;out.y=Math.sin(pitch)*len;
  out.z=Math.cos(yaw)*cp*len;return out;
}
/**
 * NPC/traffic sim-rate governor. Medium+ simulates at the full fixed
 * 60Hz; Potato/VeryLow/Low at 30Hz (their render budgets assume it).
 * The old inline check `profiler.fps<52` had three defects: fps reads
 * 0 before the first samples and after every profiler reset (resume,
 * Auto quality step), so Medium dropped to 30Hz exactly when the
 * player resumed; a machine hovering at 50-54fps flip-flopped the
 * rate, alternating NPC step sizes 16/33ms (visible judder against a
 * ~52fps render); and a user FPS cap of 45 read as "struggling" even
 * when perfectly cap-bound. Hysteresis (enter half-rate <48fps, leave
 * >56fps), cap-aware thresholds, and fps<=0 = no evidence (keep the
 * current rate, which starts at full) fix all three. A cap <=30 keeps
 * half-rate: it matches the render rate, so nothing judders and the
 * CPU saving is real.
 */
export class NpcRateGovernor {
  half=false; private forced=false;
  reset(){this.half=false;this.forced=false;}
  /** Sim step to accumulate toward: dt (full 60Hz) or 1/30. */
  step(level:string,fps:number,fpsCap:number,dt:number){
    if(level==='potato'||level==='verylow'||level==='low'
      ||(fpsCap>0&&fpsCap<=30)){this.half=true;this.forced=true;return 1/30;}
    if(fps>0){
      const enter=fpsCap>0?Math.min(48,fpsCap*.9):48;
      const leave=fpsCap>0?Math.min(56,fpsCap*.97):56;
      // Half-rate forced by the old preset/cap must not stick after the
      // user raises quality: at a stable 52fps on Medium the leave
      // threshold (56) was never crossed, so NPCs stayed 30Hz forever
      // against a 52fps render. Releasing the force re-evaluates from
      // the enter threshold; fps-driven half-rate keeps hysteresis.
      if(this.forced){this.forced=false;if(fps>=enter)this.half=false;}
      if(!this.half&&fps<enter)this.half=true;
      else if(this.half&&fps>leave)this.half=false;
    }
    return this.half?1/30:dt;
  }
}
/**
 * Pointer lock with raw input (unadjustedMovement: no OS pointer
 * acceleration curve between hand and camera — consistent turn rate
 * and one less smoothing stage of input latency). Falls back to a
 * plain lock when the option is unsupported; a rejection of the
 * fallback (e.g. Chrome's ~1.3s Esc-exit cooldown) propagates so
 * callers can schedule their retry exactly as before.
 */
export function lockPointer(el:HTMLElement):Promise<void>|undefined{
  const req=(el as any).requestPointerLock as
    ((opts?:any)=>Promise<void>|undefined)|undefined;
  if(!req)return undefined;
  try{
    const r=req.call(el,{unadjustedMovement:true});
    if(r&&typeof r.catch==='function')
      return r.catch(()=>req.call(el));
    return r;
  }catch{
    return req.call(el);
  }
}
export interface BenchmarkSample{
  frameSec:number;drawCalls?:number;triangles?:number;
  simMs?:number;renderMs?:number;memoryMB?:number|null;networkBytes?:number;}
export interface BenchmarkReport{
  seconds:number;frames:number;avgFps:number;avgFrameMs:number;
  low1Fps:number;low01Fps:number;p95FrameMs:number;p99FrameMs:number;worstFrameMs:number;
  avgDrawCalls:number;maxDrawCalls:number;avgTriangles:number;maxTriangles:number;
  avgSimMs:number;avgRenderMs:number;
  memoryStartMB:number|null;memoryEndMB:number|null;memoryDeltaMB:number|null;
  networkKB:number;networkKBps:number;truncated:boolean;}
/**
 * Raw-frame benchmark. Every rendered frame contributes its real duration
 * (not a rolling FPS average re-averaged, which double-smooths and hides
 * hitches), so avg / 1% low / 0.1% low / p95 / p99 are honest. Storage is
 * preallocated typed arrays: sampling itself allocates nothing and cannot
 * perturb the measurement with GC. Capacity covers 30s at 240fps.
 */
export class Benchmark {
  private static CAP=7200;
  private frames=new Float64Array(Benchmark.CAP);
  private draws=new Float64Array(Benchmark.CAP);
  private tris=new Float64Array(Benchmark.CAP);
  private sims=new Float64Array(Benchmark.CAP);
  private renders=new Float64Array(Benchmark.CAP);
  private n=0; private started=0; private truncated=false;
  private memStart:number|null=null; private memEnd:number|null=null;
  private netStart:number|null=null; private netEnd:number|null=null;
  running=false;
  start(now=performance.now()){this.n=0;this.truncated=false;this.started=now;this.running=true;
    this.memStart=this.memEnd=null;this.netStart=this.netEnd=null;}
  sampleRaw(s:BenchmarkSample){
    if(s.memoryMB!==undefined&&s.memoryMB!==null){if(this.memStart===null)this.memStart=s.memoryMB;this.memEnd=s.memoryMB;}
    if(s.networkBytes!==undefined){if(this.netStart===null)this.netStart=s.networkBytes;this.netEnd=s.networkBytes;}
    if(!Number.isFinite(s.frameSec)||s.frameSec<=0)return;
    if(this.n>=Benchmark.CAP){this.truncated=true;return;}
    const i=this.n++;
    this.frames[i]=s.frameSec;this.draws[i]=s.drawCalls??0;this.tris[i]=s.triangles??0;
    this.sims[i]=s.simMs??0;this.renders[i]=s.renderMs??0;
  }
  /** Legacy shape kept for older callers: converts to a raw frame sample. */
  sample(s:{fps:number;frameMs:number;drawCalls:number;triangles:number}){
    this.sampleRaw({frameSec:s.frameMs>0?s.frameMs/1000:(s.fps>0?1/s.fps:0),
      drawCalls:s.drawCalls,triangles:s.triangles});}
  get sampleCount(){return this.n;}
  report(now=performance.now()):BenchmarkReport|null{
    this.running=false;
    if(!this.n)return null;
    let total=0,drawSum=0,triSum=0,simSum=0,renderSum=0,maxDraw=0,maxTri=0;
    for(let i=0;i<this.n;i++){total+=this.frames[i];drawSum+=this.draws[i];triSum+=this.tris[i];
      simSum+=this.sims[i];renderSum+=this.renders[i];
      if(this.draws[i]>maxDraw)maxDraw=this.draws[i];
      if(this.tris[i]>maxTri)maxTri=this.tris[i];}
    const sorted=Array.from(this.frames.subarray(0,this.n)).sort((a,b)=>b-a); // slowest first
    const lowFps=(frac:number)=>{const k=Math.max(1,Math.floor(this.n*frac));
      let t=0;for(let i=0;i<k;i++)t+=sorted[i];return t>0?k/t:0;};
    const pctMs=(p:number)=>sorted[Math.min(this.n-1,Math.floor(this.n*(1-p)))]*1000;
    const seconds=total>0?total:Math.max(0,(now-this.started)/1000);
    const netKB=this.netStart!==null&&this.netEnd!==null?Math.max(0,(this.netEnd-this.netStart)/1024):0;
    const r2=(v:number)=>+v.toFixed(2);
    return {seconds:r2(seconds),frames:this.n,
      avgFps:total>0?r2(this.n/total):0,avgFrameMs:r2(total/this.n*1000),
      low1Fps:r2(lowFps(.01)),low01Fps:r2(lowFps(.001)),
      p95FrameMs:r2(pctMs(.95)),p99FrameMs:r2(pctMs(.99)),worstFrameMs:r2(sorted[0]*1000),
      avgDrawCalls:Math.round(drawSum/this.n),maxDrawCalls:Math.round(maxDraw),
      avgTriangles:Math.round(triSum/this.n),maxTriangles:Math.round(maxTri),
      avgSimMs:r2(simSum/this.n),avgRenderMs:r2(renderSum/this.n),
      memoryStartMB:this.memStart,memoryEndMB:this.memEnd,
      memoryDeltaMB:this.memStart!==null&&this.memEnd!==null?this.memEnd-this.memStart:null,
      networkKB:r2(netKB),networkKBps:seconds>0?r2(netKB/seconds):0,
      truncated:this.truncated};
  }
}
const TEXTURE_SLOTS=['map','alphaMap','aoMap','bumpMap','displacementMap','emissiveMap',
  'envMap','lightMap','metalnessMap','normalMap','roughnessMap','specularMap',
  'gradientMap','clearcoatMap','clearcoatNormalMap','clearcoatRoughnessMap',
  'iridescenceMap','sheenColorMap','sheenRoughnessMap','specularColorMap',
  'specularIntensityMap','thicknessMap','transmissionMap'];
export interface DisposeOptions{geometries?:boolean;materials?:boolean;textures?:boolean;removeFromParent?:boolean;}
/**
 * Dispose a subtree's GPU resources exactly once each. Shared geometries /
 * materials / textures referenced by many meshes are deduplicated (the old
 * version disposed them once per mesh and missed shader-uniform textures,
 * InstancedMesh buffers, skeletons and shadow maps). Pass
 * {textures:false} or {materials:false} when resources are shared with
 * objects that stay alive. Returns what was actually released.
 */
export function disposeObject(root:THREE.Object3D,opts:DisposeOptions={}){
  const geos=new Set<any>(),mats=new Set<any>(),texs=new Set<any>();
  root.traverse((o:any)=>{
    if(o.geometry)geos.add(o.geometry);
    const mat=o.material;
    if(Array.isArray(mat))mat.forEach((m:any)=>m&&mats.add(m));
    else if(mat)mats.add(mat);
    if(o.isInstancedMesh&&typeof o.dispose==='function')o.dispose();
    if(o.isSkinnedMesh&&o.skeleton&&typeof o.skeleton.dispose==='function')o.skeleton.dispose();
    if(o.isLight&&o.shadow?.map){o.shadow.map.dispose();o.shadow.map=null;}
  });
  if(opts.textures!==false){
    for(const m of mats){
      for(const slot of TEXTURE_SLOTS)if(m[slot]?.isTexture)texs.add(m[slot]);
      const uniforms=m.uniforms;
      if(uniforms)for(const u of Object.values<any>(uniforms)){
        if(u?.value?.isTexture)texs.add(u.value);
        else if(Array.isArray(u?.value))for(const v of u.value)if(v?.isTexture)texs.add(v);
      }
    }
    texs.forEach(t=>t.dispose());
  }
  if(opts.materials!==false)mats.forEach(m=>m.dispose());
  if(opts.geometries!==false)geos.forEach(g=>g.dispose());
  if(opts.removeFromParent)root.removeFromParent();
  return {geometries:opts.geometries===false?0:geos.size,
    materials:opts.materials===false?0:mats.size,
    textures:opts.textures===false?0:texs.size};
}
