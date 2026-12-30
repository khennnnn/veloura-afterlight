import * as THREE from 'three';
export class FixedTimestep { accumulator=0; step:number; maxSteps:number;
 constructor(step=1/60,maxSteps=4){
  // A non-positive/NaN step made advance() fire maxSteps zero-dt steps
  // every frame forever; clamp both knobs to sane values once.
  this.step=Number.isFinite(step)&&step>0?step:1/60;
  this.maxSteps=Number.isFinite(maxSteps)?Math.min(16,Math.max(1,Math.floor(maxSteps))):4;}
 advance(frame:number,fn:(dt:number)=>void){ // NaN frame (bad rAF timestamp
  // diff) poisoned the accumulator forever: sim froze, alpha NaN.
  // step/maxSteps are public mutable (Game rewrites maxSteps every
  // frame): a NaN written after construction froze the sim the same
  // way (n<NaN never steps), so self-heal like the constructor.
  if(!Number.isFinite(this.step)||this.step<=0)this.step=1/60;
  if(!Number.isFinite(this.maxSteps))this.maxSteps=4;
  else this.maxSteps=Math.min(16,Math.max(1,Math.floor(this.maxSteps)));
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
  // Saturated: drop only whole-step backlog (spiral guard), keep the
  // sub-step remainder. Zeroing it threw away up to a full step of sim
  // phase on every hitch frame (80ms frame: 13.3ms remainder gone) and
  // snapped alpha/extrapolation lead back to 0, so the rendered player
  // visibly jumped backward exactly when recovering from the hitch.
  if(n===this.maxSteps&&this.accumulator>=this.step)
   this.accumulator%=this.step;
  return n;}
 /** Interpolation alpha in [0,1) toward the next fixed step. */
 get alpha(){return Number.isFinite(this.step)&&this.step>0
   &&Number.isFinite(this.accumulator)
   ?Math.min(1,Math.max(0,this.accumulator/this.step)):0;}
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
  // Infinity radius passed `radius>0` and pushed pos to Infinity/NaN;
  // NaN pos.y compared false against every y gate and collided anyway.
  if(!Number.isFinite(pos.x)||!Number.isFinite(pos.y)||!Number.isFinite(pos.z)
   ||!Number.isFinite(radius)||!(radius>0))return false;
  let hit=false;
  // Index loop (r32): for-of mints an array iterator per call, and
  // this runs several times per fixed step (player/vehicle/camera).
  for(let ci=0;ci<colliders.length;ci++){const c=colliders[ci];
   // y0 was ignored: walking UNDER an elevated collider (bridge deck,
   // housing floor slab) collided with it horizontally. Negated form
   // also skips NaN y0/y1 (plain >/< both read false and collided).
   if(!(pos.y<=c.y1)||!(pos.y>=c.y0))continue;
   const dx=pos.x-c.x,dz=pos.z-c.z,px=c.hw+radius-Math.abs(dx),pz=c.hd+radius-Math.abs(dz);
   // !(px>0) not px<=0: a NaN collider field (x/z/hw/hd) made px/pz
   // NaN, slipped both tests, and the corner push wrote NaN into pos
   // permanently (invisible player, poisoned save). Zero extra cost.
   if(!(px>0)||!(pz>0))continue;
   if(Math.abs(dx)<=c.hw&&Math.abs(dz)<=c.hd){
    // Centre inside: exit along the shallower axis.
    hit=true;if(px<pz)pos.x=c.x+Math.sign(dx||1)*(c.hw+radius);else pos.z=c.z+Math.sign(dz||1)*(c.hd+radius);
   }else{
    // Corner zone: the expanded-AABB test treated the circle as a
    // square, so a centre 0.57m from the corner (radius .5) was still
    // pushed out — an invisible square corner sealing diagonal gaps.
    // Push radially from the closest point on the box instead, and
    // only when the true distance is inside the radius.
    const ex=Math.max(0,Math.abs(dx)-c.hw),ez=Math.max(0,Math.abs(dz)-c.hd),d2=ex*ex+ez*ez;
    if(d2>=radius*radius)continue;
    const d=Math.sqrt(d2)||1e-6,k=(radius-d)/d;hit=true;
    pos.x+=Math.sign(dx)*ex*k;pos.z+=Math.sign(dz)*ez*k;
   }}return hit;}
 raycastDown(x:number,z:number,ground:(x:number,z:number)=>number){return ground(x,z);} }
// Frozen: the shared empty load/unload arrays are handed to every
// cached-path caller; one caller pushing into it polluted every
// later cached result.
const EMPTY_KEYS:string[]=Object.freeze([] as string[]) as unknown as string[];
// Chunk key-string cache (r55): a chunk change rebuilds the desired
// set — (2r+1)^2 template strings (25 at radius 2) — although the
// same few hundred keys recur for the whole session (world ±1150m
// at 90m chunks is a 26x26 key space). Interning by packed cell
// coords measured desired() 3.61->2.04us (0.57x) on this VM; the
// string allocs were the streaming hitch, not the Set. Packed key
// is unique only for coords in [-32768,32767], so absurd coords
// bypass the cache; the cap keeps a forged-coord caller from
// growing it without bound (clearing is safe: keys are values).
const CHUNK_KEY_CACHE=new Map<number,string>();
function chunkKey(cx:number,cz:number){
  if(cx<-32768||cx>32767||cz<-32768||cz>32767)return `${cx},${cz}`;
  const k=(cx<<16)^(cz&0xffff);
  let s=CHUNK_KEY_CACHE.get(k);
  if(s===undefined){
    if(CHUNK_KEY_CACHE.size>=8192)CHUNK_KEY_CACHE.clear();
    s=`${cx},${cz}`;CHUNK_KEY_CACHE.set(k,s);}
  return s;}
export class ChunkStreamer { loaded=new Set<string>();
 private lastCx=NaN; private lastCz=NaN; private lastRadius=-1;
 private lastChunkSize=NaN;
 // Reused cached-path result (r15): update() runs per rendered frame and
 // the same-chunk path allocated a fresh object every call. Callers read
 // fields immediately (Game ignores the result); load/unload stay the
 // shared EMPTY_KEYS. The chunk-change path still returns fresh arrays.
 private cachedResult={load:EMPTY_KEYS,unload:EMPTY_KEYS,loaded:0,cached:true};
 constructor(public chunkSize=90,public radius=2){this.sanitize();}
 // Public mutable knobs: a NaN radius unloaded every chunk (desired
 // loop never ran, unload = all), chunkSize 0 minted 'Infinity,*'
 // keys, and a huge radius made desired() build (2r+1)^2 key strings
 // on a chunk change — a self-inflicted hitch. Self-heal to the
 // shipped defaults/clamps instead of trusting the assignment.
 private sanitize(){
  if(!Number.isFinite(this.chunkSize)||this.chunkSize<=0)this.chunkSize=90;
  this.radius=Number.isFinite(this.radius)
   ?Math.min(8,Math.max(0,Math.floor(this.radius))):2;}
 key(x:number,z:number){this.sanitize();
  return chunkKey(Math.floor(x/this.chunkSize),Math.floor(z/this.chunkSize));}
 desired(x:number,z:number){this.sanitize();
  // Same non-finite/absurd guard as update(): desired(NaN,NaN) minted
  // (2r+1)^2 'NaN,*' keys a caller could load as real chunks.
  if(!Number.isFinite(x)||!Number.isFinite(z)
   ||Math.abs(x)>1e7||Math.abs(z)>1e7)return new Set<string>();
  const cx=Math.floor(x/this.chunkSize),cz=Math.floor(z/this.chunkSize),out=new Set<string>();
  for(let i=-this.radius;i<=this.radius;i++)for(let j=-this.radius;j<=this.radius;j++)out.add(chunkKey(cx+i,cz+j));return out;}
 /** Called every frame by the game loop: when the player is still inside
  *  the same chunk (the overwhelmingly common case) this returns without
  *  allocating a Set, key strings or empty arrays — cell coords compare
  *  numerically and the empty load/unload arrays are shared. A NaN
  *  position (one bad physics frame) used to unload every chunk and
  *  load 'NaN,*' keys; it now leaves the loaded set untouched. */
 update(x:number,z:number){
  this.sanitize();
  // Absurd position (corrupt physics, 1e308) minted '1.11e+306,*'
  // keys and loaded 7 of 49 chunks (cx+i lost in float precision).
  // World bounds are ±1150; far beyond any teleport, treat like NaN:
  // leave the loaded set untouched.
  if(!Number.isFinite(x)||!Number.isFinite(z)
   ||Math.abs(x)>1e7||Math.abs(z)>1e7){
    this.cachedResult.loaded=this.loaded.size;return this.cachedResult;}
  const cx=Math.floor(x/this.chunkSize),cz=Math.floor(z/this.chunkSize);
  if(cx===this.lastCx&&cz===this.lastCz&&this.radius===this.lastRadius
   &&this.chunkSize===this.lastChunkSize){
    this.cachedResult.loaded=this.loaded.size;return this.cachedResult;}
  // chunkSize changed under a live loaded set: keys are grid-relative,
  // so '1,0' on the 90m grid and '1,0' on the 45m grid are different
  // chunks with the same name — the plain diff reported load/unload
  // empty and the caller kept the old grid's chunks forever. Full
  // unload of the old grid + load of the new one.
  const sizeChanged=this.chunkSize!==this.lastChunkSize&&this.loaded.size>0;
  this.lastCx=cx;this.lastCz=cz;this.lastRadius=this.radius;
  this.lastChunkSize=this.chunkSize;
  const want=this.desired(x,z);
  if(sizeChanged){const unload=[...this.loaded];const load=[...want];
   this.loaded.clear();load.forEach(k=>this.loaded.add(k));
   return {load,unload,loaded:this.loaded.size,cached:false};}
  const load=[...want].filter(k=>!this.loaded.has(k));const unload=[...this.loaded].filter(k=>!want.has(k));
  load.forEach(k=>this.loaded.add(k));unload.forEach(k=>this.loaded.delete(k));
  return {load,unload,loaded:this.loaded.size,cached:false};}
 reset(){this.loaded.clear();this.lastCx=NaN;this.lastCz=NaN;this.lastRadius=-1;this.lastChunkSize=NaN;} }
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
  private lastTick=0; private tickMs=0;
  // Full reset (r15): cap/tick estimate survived reset(), so after a
  // pause/resume or display switch the first capped frames judged
  // lateness against the old display's tick period and could re-anchor
  // (or burst) once before the EMA caught up.
  reset(){this.deadline=0;this.cap=0;this.lastTick=0;this.tickMs=0;}
  /** True when this rAF tick should render. cap<=0 means unlimited. */
  shouldRender(nowMs:number,cap:number){
    if(!Number.isFinite(nowMs)){this.deadline=0;this.lastTick=0;return true;} // NaN deadline disabled the cap forever
    // Track the display tick period (every rAF tick reaches here, even
    // skipped ones) so a hitch-late tick can be told apart from the
    // legitimate lateness of a cap that does not divide the refresh
    // rate (cap 45 on 60Hz renders up to ~11ms past its deadline every
    // cycle and must keep phase, or it collapses to 30fps). Gaps over
    // 40ms are stalls, not tick periods, and never enter the estimate.
    const gap=this.lastTick?nowMs-this.lastTick:0;this.lastTick=nowMs;
    if(gap>2&&gap<40)this.tickMs=this.tickMs?this.tickMs*.75+gap*.25:gap;
    if(!cap||cap<=0){this.cap=0;this.deadline=0;return true;}
    if(cap!==this.cap){this.cap=cap;this.deadline=0;}
    const interval=1000/cap;
    // Tolerance: a vsync tick landing a hair before the deadline (float
    // rounding, timestamp jitter) must render NOW. Without it the frame
    // slips a whole vsync and intervals alternate 50/17ms at cap 30 on a
    // 60Hz screen — the menu-background judder. Rendering up to ~4ms
    // early keeps the absolute phase, so pacing stays even.
    const tol=Math.min(4,interval*.2);
    if(nowMs<this.deadline-tol)return false;
    const late=this.deadline?nowMs-this.deadline:0;
    // Late by more than one tick period (main-thread hitch): the old
    // phase advance left the next deadline in the past, so the very
    // next vsync rendered again — a 61ms/7ms burst pair at cap 30 on
    // 144Hz, one wasted GPU frame and a visible double-step. Re-anchor
    // to now; legitimate sub-tick lateness keeps the absolute phase.
    this.deadline=!this.deadline||late>this.tickMs+tol
      ?nowMs+interval:this.deadline+interval;
    // Fell more than one interval behind (tab switch): re-anchor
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
  // Garbage cap (NaN/negative/Infinity from a corrupted setting) is
  // unlimited, matching autoTargetFps — not a NaN deadline downstream.
  const cap=Number.isFinite(userCap)&&userCap>0?userCap:0;
  if(active)return cap;
  return cap>0?Math.min(cap,30):30;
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
 * The 840px ceiling (r35, was 560) keeps the ~8,500px/s velocity
 * honest down to a 100ms coalesced event: the old cap silently
 * became a 5,600px/s limit at 10fps and 3,733px/s at 150ms, so a
 * 6,000px/s flick during exactly the hitch a weak machine suffers
 * lost 7-35% of its rotation. 840 still bounds a single glitch
 * event inside the 250ms window to ~2.2rad of yaw.
 */
export function mouseDeltaLimit(dtMs:number){
  if(!Number.isFinite(dtMs)||dtMs<0||dtMs>250)return 140;
  return Math.min(840,140+Math.max(0,dtMs-8)*6.5);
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
  // Inlined (r32): the `f` closure allocated on every rendered frame,
  // and Math.hypot is several x a plain sqrt at these magnitudes
  // (vel*acc <= ~1m, no overflow concern hypot exists for).
  out.x=(Number.isFinite(vx)?vx:0)*acc;
  out.y=(Number.isFinite(vy)?vy:0)*acc;
  out.z=(Number.isFinite(vz)?vz:0)*acc;
  const m=Math.sqrt(out.x*out.x+out.y*out.y+out.z*out.z);
  // maxLead=Infinity means "no clamp", not zero lead (r38: it read
  // as cap 0 and silently froze the render lead); NaN/<=0 stays 0.
  const cap=maxLead===Infinity?Infinity
    :Number.isFinite(maxLead)&&maxLead>0?maxLead:0;
  if(m>cap&&m>0){
    if(Number.isFinite(m)){const k=cap/m;out.x*=k;out.y*=k;out.z*=k;}
    else{ // Finite-but-huge velocity (~1e306 lead): m overflowed to
      // Infinity, k=cap/Inf=0 zeroed the lead instead of clamping it
      // to cap along the same direction. Normalize by the largest
      // component first (this branch never runs at game velocities).
      const s=Math.max(Math.abs(out.x),Math.abs(out.y),Math.abs(out.z));
      const nx=out.x/s,ny=out.y/s,nz=out.z/s;
      const k=cap/Math.sqrt(nx*nx+ny*ny+nz*nz);
      out.x=nx*k;out.y=ny*k;out.z=nz*k; } }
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
 * push-out, which is what it is for. Pitch cannot wind past the
 * input range, but a boom already outside it (collision/terrain)
 * is preserved, not snapped back into it.
 */
export function rotateBoomOffset(ox:number,oy:number,oz:number,
  dYaw:number,dPitch:number,out:{x:number;y:number;z:number}){
  // Plain sqrt, not Math.hypot (r52): this runs per rendered frame
  // while the mouse moves and hypot's overflow-safe scaling measured
  // ~2x a sqrt at boom magnitudes (~8m, squares nowhere near overflow).
  // Absurd components (>1e150, squares would overflow to Infinity and
  // zero the boom below) still take the hypot path, so the result is
  // identical for every finite input; NaN/Inf components read as a
  // non-finite len either way and hit the same zero-offset guard.
  const len=Math.max(Math.abs(ox),Math.abs(oy),Math.abs(oz))>1e150
    ?Math.hypot(ox,oy,oz):Math.sqrt(ox*ox+oy*oy+oz*oz);
  // Non-finite offset (r38): NaN copied straight through and Inf
  // length produced Inf/NaN components — either poisoned the camera
  // position permanently. Zero offset seats the camera on the focus
  // for one frame and the position lerp re-extends the boom.
  if(!Number.isFinite(len)){out.x=0;out.y=0;out.z=0;return out;}
  if(!(len>1e-6)||!Number.isFinite(dYaw)||!Number.isFinite(dPitch)
    ||(!dYaw&&!dPitch)){out.x=ox;out.y=oy;out.z=oz;return out;}
  const yaw=Math.atan2(ox,oz)+dYaw;
  // Clamp bounds expand to include the boom's CURRENT pitch: collision
  // push-in, terrain lift and indoor clamps routinely leave the actual
  // boom outside the input pitch range (oy=3 over 1m horizontal = 1.25
  // rad), and the old absolute clamp snapped it back to 1.05 on the
  // first mouse tick — a 26cm camera jump for a 0.001rad yaw, over a
  // metre when the boom hung below the focus. dPitch is the already
  // input-clamped camPitch delta, so saturation cannot wind the boom
  // further out; it can only hold or move back toward the range.
  const cur=Math.asin(Math.min(1,Math.max(-1,oy/len)));
  const pitch=Math.min(Math.max(1.05,cur),
    Math.max(Math.min(-.18,cur),cur+dPitch));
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
    // NaN dt returned as the sim step: accumulator comparisons against
    // NaN are all false, so NPC/traffic sim froze for good.
    if(!Number.isFinite(dt)||dt<=0)dt=1/60;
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
  // Lazy storage (r43): five Float64Array(7200) = 288KB of external
  // (off-heap) memory allocated at construction, and Game constructs
  // one at field init — every session paid it although most never run
  // a benchmark (measured 280KB external/instance, heapUsed ~1KB, so
  // heap snapshots hid it). Allocated on first start()/sample instead:
  // the alloc hitch lands on the benchmark click, never on gameplay,
  // and sampling after that is still allocation-free.
  private frames:Float64Array|null=null;
  private draws:Float64Array|null=null;
  private tris:Float64Array|null=null;
  private sims:Float64Array|null=null;
  private renders:Float64Array|null=null;
  private n=0; private started=0; private truncated=false;
  private memStart:number|null=null; private memEnd:number|null=null;
  private netStart:number|null=null; private netEnd:number|null=null;
  running=false;
  private ensure(){
    if(this.frames)return;
    this.frames=new Float64Array(Benchmark.CAP);
    this.draws=new Float64Array(Benchmark.CAP);
    this.tris=new Float64Array(Benchmark.CAP);
    this.sims=new Float64Array(Benchmark.CAP);
    this.renders=new Float64Array(Benchmark.CAP); }
  start(now=performance.now()){this.ensure();
    this.n=0;this.truncated=false;this.started=Number.isFinite(now)?now:0;
    this.running=true;
    this.memStart=this.memEnd=null;this.netStart=this.netEnd=null;}
  sampleRaw(s:BenchmarkSample){
    // Non-finite counters poisoned the whole report (one NaN draw
    // count -> avgDrawCalls NaN, NaN memory -> memoryDeltaMB NaN in
    // the persisted history). Sanitize per field; frame time itself
    // stays raw/honest.
    // Counters inlined below (r32): the old `fin` closure allocated
    // per sampled frame, inside the measurement it must not perturb.
    // Negative counters are garbage, not data: a -50MB start made the
    // report claim +30MB growth from two impossible samples.
    if(s.memoryMB!==undefined&&s.memoryMB!==null&&Number.isFinite(s.memoryMB)&&s.memoryMB>=0){if(this.memStart===null)this.memStart=s.memoryMB;this.memEnd=s.memoryMB;}
    if(s.networkBytes!==undefined&&Number.isFinite(s.networkBytes)&&s.networkBytes>=0){if(this.netStart===null)this.netStart=s.networkBytes;this.netEnd=s.networkBytes;}
    if(!Number.isFinite(s.frameSec)||s.frameSec<=0)return;
    if(this.n>=Benchmark.CAP){this.truncated=true;return;}
    this.ensure();
    const i=this.n++;
    this.frames![i]=s.frameSec;
    this.draws![i]=s.drawCalls!==undefined&&Number.isFinite(s.drawCalls)&&s.drawCalls>0?s.drawCalls:0;
    this.tris![i]=s.triangles!==undefined&&Number.isFinite(s.triangles)&&s.triangles>0?s.triangles:0;
    this.sims![i]=s.simMs!==undefined&&Number.isFinite(s.simMs)&&s.simMs>0?s.simMs:0;
    this.renders![i]=s.renderMs!==undefined&&Number.isFinite(s.renderMs)&&s.renderMs>0?s.renderMs:0;
  }
  /** Legacy shape kept for older callers: converts to a raw frame sample. */
  sample(s:{fps:number;frameMs:number;drawCalls:number;triangles:number}){
    this.sampleRaw({frameSec:s.frameMs>0?s.frameMs/1000:(s.fps>0?1/s.fps:0),
      drawCalls:s.drawCalls,triangles:s.triangles});}
  get sampleCount(){return this.n;}
  report(now=performance.now()):BenchmarkReport|null{
    this.running=false;
    if(!this.n||!this.frames)return null;
    const frames=this.frames,draws=this.draws!,tris=this.tris!,
      sims=this.sims!,renders=this.renders!;
    let total=0,drawSum=0,triSum=0,simSum=0,renderSum=0,maxDraw=0,maxTri=0;
    for(let i=0;i<this.n;i++){total+=frames[i];drawSum+=draws[i];triSum+=tris[i];
      simSum+=sims[i];renderSum+=renders[i];
      if(draws[i]>maxDraw)maxDraw=draws[i];
      if(tris[i]>maxTri)maxTri=tris[i];}
    // In-place typed-array sort (r32): report() runs inside the
    // gameplay frame that ends the benchmark, and Array.from +
    // comparator sort of up to 7200 frames was a ~1-3ms hitch on
    // this VM (several x on a weak CPU) plus a throwaway array.
    // The native numeric sort needs no comparator and no copy;
    // sample order is not needed after the report (start() resets
    // n, and a second report re-sorts to identical values).
    const sorted=frames.subarray(0,this.n).sort(); // fastest first
    const lowFps=(frac:number)=>{const k=Math.max(1,Math.floor(this.n*frac));
      let t=0;for(let i=0;i<k;i++)t+=sorted[this.n-1-i];return t>0?k/t:0;};
    const pctMs=(p:number)=>sorted[this.n-1-Math.min(this.n-1,Math.floor(this.n*(1-p)))]*1000;
    // NaN now (bad clock) made seconds NaN via Math.max(0,NaN) when the
    // frame total was somehow 0; the report is persisted, keep it finite.
    const seconds=total>0?total
      :Number.isFinite(now)?Math.max(0,(now-this.started)/1000):0;
    const netKB=this.netStart!==null&&this.netEnd!==null?Math.max(0,(this.netEnd-this.netStart)/1024):0;
    const r2=(v:number)=>+v.toFixed(2);
    return {seconds:r2(seconds),frames:this.n,
      avgFps:total>0?r2(this.n/total):0,avgFrameMs:r2(total/this.n*1000),
      low1Fps:r2(lowFps(.01)),low01Fps:r2(lowFps(.001)),
      p95FrameMs:r2(pctMs(.95)),p99FrameMs:r2(pctMs(.99)),worstFrameMs:r2(sorted[this.n-1]*1000),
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
  // anisotropyMap/iridescenceThicknessMap were missing: a physical
  // material using either leaked its GPU texture on every teardown.
  'anisotropyMap','iridescenceMap','iridescenceThicknessMap',
  'sheenColorMap','sheenRoughnessMap','specularColorMap',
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
