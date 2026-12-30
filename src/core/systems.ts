// Core engine systems: ECS, events, input, pooling, spatial partitioning,
// asset/resource lifecycle, save migration, quality and profiling.
// Save migration uses the real life/story/appearance normalizers (all pure,
// import-free modules) so an old/corrupt save can never reach gameplay with
// a null/missing sub-object: the live P0 was a persisted life.__norm marker
// making Game.life() trust a pre-theft save whose stolenVehicles was
// null/absent, crashing boot in Object.values(life.stolenVehicles).
import { normalizeLife, defaultLife } from '../game/life';
import { normalizeStory, defaultStory, sanitizeChoices } from '../game/story';
import { sanitizeAppearance, sanitizeText } from '../../shared/protocol';
export class EventBus<T extends Record<string, unknown> = Record<string, unknown>> {
  private map = new Map<string, Set<(v:any)=>void>>();
  // Sole-listener cache (r58): emit's size===1 fast path still minted
  // a Set iterator (values().next()) on every toast/dialogue emit.
  // on/off maintain the single listener per key; emit reads it
  // directly (bench 13.7->9.9ns, 0.72x). Multi-listener keys have no
  // entry and take the snapshot path unchanged.
  private sole = new Map<string,(v:any)=>void>();
  private scratch:((v:any)=>void)[][]=[]; private depth=0;
  // Teardown generation (r38): clear() only emptied the map, so an
  // in-flight multi-listener dispatch kept calling the snapshot after
  // teardown (dispose triggered from a listener, e.g. result->quit,
  // still toasted/dialogued into the dead UI). emit captures the
  // generation and stops when it moves.
  private gen=0;
  on<K extends keyof T>(k:K, fn:(v:T[K])=>void){ if(!this.map.has(k as string)) this.map.set(k as string,new Set()); const set=this.map.get(k as string)!; set.add(fn as any);
    if(set.size===1)this.sole.set(k as string,fn as any); else this.sole.delete(k as string);
    return ()=>this.off(k,fn); }
  off<K extends keyof T>(k:K, fn:(v:T[K])=>void){ const set=this.map.get(k as string);
    // Drop the emptied set too: on/off churn over distinct keys leaked
    // one Set+key per key forever (1000 keys -> map.size 1000, r38).
    if(set&&set.delete(fn as any)){
      if(!set.size){this.map.delete(k as string);this.sole.delete(k as string);}
      else if(set.size===1)this.sole.set(k as string,set.values().next().value as any);
      else this.sole.delete(k as string);} }
  emit<K extends keyof T>(k:K, v:T[K]){ const soleFn=this.sole.get(k as string);
    if(soleFn){ try{soleFn(v);}catch(err){console.error('[veloura] event listener',k,err);} return; }
    const set=this.map.get(k as string); if(!set?.size)return;
    // Snapshot into a reused per-depth scratch array: a listener may
    // unsubscribe (or subscribe, or emit re-entrantly) during dispatch,
    // and the old [...set] allocated on every toast/dialogue emit.
    // A throwing listener is isolated: it used to abort the remaining
    // listeners AND the fixed step that emitted (endFrame never ran,
    // so the same pressed key re-fired the emit next step until the
    // 30-error loop halt). The error is still surfaced to the console.
    const buf=this.scratch[this.depth]??(this.scratch[this.depth]=[]);
    buf.length=0; for(const fn of set)buf.push(fn);
    const gen=this.gen; this.depth++;
    try{ for(let i=0;i<buf.length;i++){
      // A listener unsubscribed before its turn (by an earlier
      // listener) no longer fires — the snapshot alone called it
      // anyway, so off() during dispatch was a no-op for this emit.
      // Subscribing during dispatch still waits for the next emit
      // (snapshot), and nested emits dispatch depth-first.
      if(this.gen!==gen||!set.has(buf[i]))continue;
      try{buf[i](v);}catch(err){console.error('[veloura] event listener',k,err);} } }
    finally{ this.depth--; buf.length=0; } }
  clear(){ this.map.clear(); this.sole.clear(); this.gen++; }
}
export type EntityId = number;
export class ECS {
  private next=1; private comps=new Map<string,Map<EntityId,any>>(); private alive=new Set<EntityId>();
  create(){ const id=this.next++; this.alive.add(id); return id; }
  destroy(id:EntityId){ this.alive.delete(id); this.comps.forEach(m=>m.delete(id)); }
  set<T>(id:EntityId,name:string,v:T){
    // Setting a component on a destroyed/never-created id resurrected
    // an orphan entry no query could see and only destroy() cleaned.
    if(!this.alive.has(id))return v;
    if(!this.comps.has(name))this.comps.set(name,new Map()); this.comps.get(name)!.set(id,v); return v; }
  get<T>(id:EntityId,name:string):T|undefined{ return this.comps.get(name)?.get(id); }
  has(id:EntityId,name:string){ return !!this.comps.get(name)?.has(id); }
  query(...names:string[]){ return this.queryNamesInto([],names); }
  /** Allocation-free query for hot loops: caller owns/reuses `out`
   *  and passes a stable names array (the rest-args form below
   *  allocates its arguments array on every call). */
  private queryScratch:(Map<EntityId,any>|undefined)[]=[];
  queryNamesInto(out:EntityId[],names:readonly string[]){ out.length=0;
    // Resolve component maps once into a reused scratch (no user code
    // runs during the query, so reentrancy cannot clobber it) instead
    // of a Map.get per entity per name.
    const maps=this.queryScratch; maps.length=names.length;
    for(let i=0;i<names.length;i++){ maps[i]=this.comps.get(names[i]);
      if(!maps[i])return out; }
    for(const id of this.alive){ let ok=true;
      for(let i=0;i<maps.length;i++)if(!maps[i]!.has(id)){ok=false;break;}
      if(ok)out.push(id); }
    return out; }
  queryInto(out:EntityId[],...names:string[]){ return this.queryNamesInto(out,names); }
  clear(){ this.alive.clear(); this.comps.clear(); }
  get size(){return this.alive.size;}
}
export type PoolOptions<T>={max?:number;dispose?:(v:T)=>void};
/**
 * Bounded object pool. `max` caps total live+free objects so a burst can
 * never grow GPU/CPU memory without limit: acquire() returns null when the
 * cap is hit (callers must handle it) instead of allocating forever.
 * release() is idempotent; disposeAll() runs the dispose hook exactly once
 * per object the pool ever created and still owns.
 */
export class ObjectPool<T> {
  private free:T[]=[]; private used=new Set<T>(); private created=0; private peakUsed=0; private dropped=0;
  private readonly max:number; private readonly disposeFn?:(v:T)=>void;
  constructor(private factory:()=>T, private reset:(v:T)=>void=()=>{}, prewarm=0, opts:PoolOptions<T>={}){
    // Cap sanitize (r38): max<=0/NaN read as UNBOUNDED (the exact
    // inversion of a computed budget going negative — 1000 acquires
    // sailed past max:-5), and max:0.5 floored to a dead pool.
    // Explicit undefined/Infinity stays unbounded; a finite cap is
    // honoured (0 = no objects, fractional rounds up to 1); NaN
    // garbage gets the smallest safe pool instead of no cap at all.
    this.max=opts.max===undefined||opts.max===Infinity?Infinity
      :Number.isFinite(opts.max)?Math.max(opts.max>0?1:0,Math.floor(opts.max)):1;
    this.disposeFn=opts.dispose;
    // prewarm=Infinity with no cap looped forever allocating; a
    // finite cap still prewarms to the cap, unbounded prewarm is
    // clamped to a sane burst (shipped pools prewarm 40/120).
    const want=Number.isFinite(prewarm)?Math.max(0,Math.floor(prewarm))
      :this.max===Infinity?4096:this.max;
    const n=Math.min(want,this.max);
    try{ for(let i=0;i<n;i++){ const v=factory();
      // Duplicate/null factory output in prewarm would hand the same
      // object to two acquirers (used is a Set, free was not checked).
      if(v==null||this.free.includes(v))throw new Error('ObjectPool factory returned a duplicate/null object');
      this.free.push(v);this.created++; } }
    catch(err){ // A factory throwing mid-prewarm (skid factory adds a
      // mesh to the scene per call) orphaned every object already
      // made: dispose them before the constructor propagates.
      for(const v of this.free){ try{this.disposeFn?.(v);}catch{} }
      this.free.length=0; this.created=0; throw err; }
  }
  acquire():T|null{ let v=this.free.pop();
    if(v===undefined){ if(this.created>=this.max){this.dropped++;return null;}
      v=this.factory();
      // Null/duplicate factory output (r38): null was counted in
      // created+used forever (release(null) is a no-op, so a capped
      // pool shrank permanently and the null looked like a cap hit
      // with dropped untouched); a duplicate of a live object was
      // handed to a second owner. Refuse without consuming a slot —
      // and never dispose the duplicate, its first owner still has it.
      if(v==null||this.used.has(v)){this.dropped++;return null;}
      this.created++; }
    this.used.add(v); if(this.used.size>this.peakUsed)this.peakUsed=this.used.size; return v; }
  release(v:T|null|undefined){ if(v==null||!this.used.delete(v))return false;
    // A throwing reset used to strand the object: removed from `used`,
    // never returned to `free`, still counted in `created` — with a
    // max cap the pool permanently shrank by one per throw. Dispose
    // it and hand the slot back instead; the throw still propagates.
    try{ this.reset(v); }catch(err){ this.created--;
      try{this.disposeFn?.(v);}catch{} throw err; }
    this.free.push(v); return true; }
  // Snapshot first: a reset hook that acquires (respawn-on-release)
  // added the new object to `used` mid-iteration, and the live Set
  // walk then released that brand-new live object too. A throwing
  // reset likewise stranded every object after it in `used`; release
  // the rest, then surface the first error. releaseAll is a teardown
  // path, never a per-frame one, so the copy is free.
  releaseAll(){ let err:unknown; let threw=false;
    for(const v of [...this.used]){ try{this.release(v);}
      catch(e){ if(!threw){threw=true;err=e;} } }
    if(threw)throw err; }
  /** Iterate live objects without allocating a copy (safe to release inside). */
  forEachUsed(fn:(v:T)=>void){ for(const v of this.used)fn(v); }
  get usedCount(){return this.used.size;}
  /** Drop free objects down to `keep`, disposing them (memory-pressure valve). */
  trim(keep=0){ // keep<0 looped forever: free.length (0) stays > -1
    // while pop() returns undefined and created counts down without
    // bound — a computed memory budget must never hang the tab.
    const floor=Number.isFinite(keep)?Math.max(0,Math.floor(keep)):0;
    let n=0; while(this.free.length>floor){ const v=this.free.pop()!; this.created--; n++; try{this.disposeFn?.(v);}catch{} } return n; }
  disposeAll(){ const all=[...this.used,...this.free]; this.used.clear(); this.free.length=0; this.created=0;
    for(const v of all){ try{this.disposeFn?.(v);}catch{} } return all.length; }
  stats(){return {free:this.free.length,used:this.used.size,created:this.created,peakUsed:this.peakUsed,dropped:this.dropped,max:this.max===Infinity?null:this.max};}
}
// Dense-grid window for SpatialHash (r55): cell coords in [-48,48)
// on both axes index a flat array instead of a Map. At the game's
// cell=28 that is ±1344m (world bounds ±1150; cell=24 still covers
// ±1152m), so every gameplay collider/query stays in the grid and
// the Map only holds out-of-window overflow. Measured on a 4000-
// collider field (dense centre): query r=48 687->443ns, r=20
// 182->119ns, sparse r=48 269->110ns — 16-25 Map.get probes per
// query were the dominant cost once candidates are few. The grid
// array is lazy (first in-window insert) and holey, so hashes that
// never see an in-window insert pay nothing. Query iteration order
// (cx,cz ascending, insertion order inside a cell) is unchanged;
// only the wide-radius fallback walks grid cells before overflow
// cells instead of overall cell-creation order.
const SPATIAL_GRID_R=48,SPATIAL_GRID_W=96;
export class SpatialHash<T extends {x:number;z:number}> {
  // Array cells, not Sets: queryInto walks 25 cells per collider query
  // at 60Hz and Set iteration allocates an iterator per cell. Insert
  // each value once (the collider registry does); remove() splices.
  private cells=new Map<number,T[]>(); // overflow outside the grid window
  private grid:(T[]|undefined)[]|null=null;
  private gridOccupied=new Set<number>();
  private cell:number;
  constructor(cell=24){this.cell=Number.isFinite(cell)&&cell>0?cell:24;}
  // Public-by-cast mutable knob, same self-heal as ChunkStreamer: a
  // negative/NaN cell made every query return empty (minCx>maxCx /
  // NaN comparisons) while insert still filed entries nobody could find.
  private sanitizeCell(){if(!Number.isFinite(this.cell)||this.cell<=0)this.cell=24;}
  // Numeric cell key: string keys allocated ~25 strings per collider query
  // at 60Hz sim (player+vehicle+camera) = steady GC pressure on weak CPUs.
  private keyCell(cx:number,cz:number){return (cx<<16)^(cz&0xffff);}
  insert(v:T){ // NaN/Infinity pos filed into cell (0,0) forever: never
    // returned (NaN distance) but walked by every wide-radius fallback.
    if(!Number.isFinite(v.x)||!Number.isFinite(v.z))return;
    this.sanitizeCell();
    const cx=Math.floor(v.x/this.cell),cz=Math.floor(v.z/this.cell);
    if(cx>=-SPATIAL_GRID_R&&cx<SPATIAL_GRID_R
      &&cz>=-SPATIAL_GRID_R&&cz<SPATIAL_GRID_R){
      const grid=this.grid??(this.grid=new Array(SPATIAL_GRID_W*SPATIAL_GRID_W));
      const idx=(cx+SPATIAL_GRID_R)*SPATIAL_GRID_W+cz+SPATIAL_GRID_R;
      let a=grid[idx]; if(!a){a=[];grid[idx]=a;this.gridOccupied.add(idx);}
      if(!a.includes(v))a.push(v); // duplicate insert returned the collider twice per query
      return; }
    const k=this.keyCell(cx,cz); let a=this.cells.get(k); if(!a){a=[];this.cells.set(k,a);}
    if(!a.includes(v))a.push(v); }
  remove(v:T){ if(!Number.isFinite(v.x)||!Number.isFinite(v.z))return;
    this.sanitizeCell();
    const cx=Math.floor(v.x/this.cell),cz=Math.floor(v.z/this.cell);
    if(cx>=-SPATIAL_GRID_R&&cx<SPATIAL_GRID_R
      &&cz>=-SPATIAL_GRID_R&&cz<SPATIAL_GRID_R){
      const grid=this.grid; if(!grid)return;
      const idx=(cx+SPATIAL_GRID_R)*SPATIAL_GRID_W+cz+SPATIAL_GRID_R;
      const a=grid[idx]; if(!a)return;
      const i=a.indexOf(v); if(i>=0)a.splice(i,1);
      if(!a.length){grid[idx]=undefined;this.gridOccupied.delete(idx);}
      return; }
    const k=this.keyCell(cx,cz); const a=this.cells.get(k); if(!a)return;
    const i=a.indexOf(v); if(i>=0)a.splice(i,1); if(!a.length)this.cells.delete(k); }
  query(x:number,z:number,r:number){ return this.queryInto([],x,z,r); }
  /** Allocation-free query for hot loops: caller owns/reuses `out`.
   *  Non-finite centre/radius returns empty (r=Infinity used to loop
   *  forever over cells); a radius spanning many cells walks the
   *  occupied cells directly instead of (2c+1)^2 mostly-empty Map
   *  probes. */
  queryInto(out:T[],x:number,z:number,r:number){ out.length=0;
    if(!Number.isFinite(x)||!Number.isFinite(z)||!Number.isFinite(r)||r<0)return out;
    this.sanitizeCell();
    const r2=r*r;
    // Exact cell range overlapped by the circle's bounding square, not
    // centre cell ± ceil(r/cell): the symmetric form always probed
    // (2c+1)^2 cells — 25 Map.get + corner-cell candidate checks for
    // the game's r=48/cell=28 collider query, 9 for r=6 — although the
    // square only overlaps 16-25 (r=48) or 1-4 (r=6) cells depending on
    // where the centre sits inside its cell. This is the hottest query
    // in the sim (player/vehicle/camera, several per fixed step, up to
    // ~7 extra overlap counts per pinned-vehicle substep), so the
    // wasted probes were steady weak-CPU cost. Same cells in the same
    // ascending order, same distance test: results are identical
    // (20k-case fuzz vs the symmetric form, 0 mismatches); measured
    // ~10-15% faster at r=48, ~55% at r=6 on this VM.
    const minCx=Math.floor((x-r)/this.cell),maxCx=Math.floor((x+r)/this.cell);
    const minCz=Math.floor((z-r)/this.cell),maxCz=Math.floor((z+r)/this.cell);
    if(maxCx-minCx>32||maxCz-minCz>32){
      const grid=this.grid;
      if(grid)for(const idx of this.gridOccupied){const s=grid[idx]!;
        for(let n=0;n<s.length;n++){const v=s[n];const dx=v.x-x,dz=v.z-z;
          if(dx*dx+dz*dz<=r2)out.push(v);}}
      for(const s of this.cells.values())
        for(let n=0;n<s.length;n++){const v=s[n];const dx=v.x-x,dz=v.z-z;
          if(dx*dx+dz*dz<=r2)out.push(v);}
      return out; }
    const grid=this.grid;
    if(grid&&minCx>=-SPATIAL_GRID_R&&maxCx<SPATIAL_GRID_R
      &&minCz>=-SPATIAL_GRID_R&&maxCz<SPATIAL_GRID_R){
      // Whole query inside the grid window (the gameplay shape):
      // flat-array probes, no Map, no per-cell branch.
      for(let cx=minCx;cx<=maxCx;cx++){
        const base=(cx+SPATIAL_GRID_R)*SPATIAL_GRID_W+SPATIAL_GRID_R;
        for(let cz=minCz;cz<=maxCz;cz++){const s=grid[base+cz];
          if(s)for(let n=0;n<s.length;n++){const v=s[n];const dx=v.x-x,dz=v.z-z;
            if(dx*dx+dz*dz<=r2)out.push(v);}}}
      return out; }
    const cells=this.cells;
    // Mixed window (query straddles the grid edge, or nothing was
    // ever filed in-window): route each cell to its store. Key
    // inlined (r15): same key bits as insert/remove.
    for(let cx=minCx;cx<=maxCx;cx++){const kx=cx<<16;
      const cxIn=cx>=-SPATIAL_GRID_R&&cx<SPATIAL_GRID_R;
      const base=(cx+SPATIAL_GRID_R)*SPATIAL_GRID_W+SPATIAL_GRID_R;
     for(let cz=minCz;cz<=maxCz;cz++){
       const s=cxIn&&grid&&cz>=-SPATIAL_GRID_R&&cz<SPATIAL_GRID_R
         ?grid[base+cz]:cells.get(kx^(cz&0xffff));
       if(s)for(let n=0;n<s.length;n++){const v=s[n];const dx=v.x-x,dz=v.z-z; if(dx*dx+dz*dz<=r2)out.push(v);}}} return out; }
  get cellCount(){return this.gridOccupied.size+this.cells.size;}
  clear(){this.cells.clear();this.grid=null;this.gridOccupied.clear();}
}
export class ResourceManager {
  private entries=new Map<string,{refs:number;dispose:()=>void;bytes:number}>();
  /** Ref-counted registration. Re-registering a live key only adds a ref;
   *  the first dispose hook/byte size wins so release stays symmetric. */
  register(key:string,dispose:()=>void,bytes=0){ const e=this.entries.get(key);
    if(e){e.refs++;return e.refs;} this.entries.set(key,{refs:1,dispose,bytes:Math.max(0,bytes||0)}); return 1; }
  release(key:string){ const e=this.entries.get(key); if(!e)return false;
    if(--e.refs<=0){ this.entries.delete(key); try{e.dispose();}catch{} } return true; }
  disposeAll(){ const all=[...this.entries.values()]; this.entries.clear();
    for(const e of all){ try{e.dispose();}catch{} } return all.length; }
  stats(){ let bytes=0,refs=0; this.entries.forEach(e=>{bytes+=e.bytes;refs+=e.refs;});
    return {resources:this.entries.size,refs,bytes}; }
}
export class AssetManager {
  private cache=new Map<string,Promise<unknown>>();
  resources=new ResourceManager();
  load<T>(key:string,loader:()=>Promise<T>,dispose:(v:T)=>void=()=>{},bytes=0){
    const hit=this.cache.get(key); if(hit)return hit as Promise<T>;
    const p:Promise<T>=loader().then(v=>{
      // Superseded while in flight (unloaded, or unloaded+reloaded so
      // the cache now holds a newer promise): dispose immediately
      // instead of registering a resource nobody owns. The old
      // cancelled-set version lost this race — reload cleared the
      // cancel flag, so the stale load registered a second ref that
      // one unload could never release.
      if(this.cache.get(key)!==p){ try{dispose(v);}catch{} }
      else this.resources.register(key,()=>dispose(v),bytes);
      return v;
    },err=>{ // Never cache a rejection forever: next load() may retry.
      if(this.cache.get(key)===p)this.cache.delete(key); throw err; });
    this.cache.set(key,p); return p; }
  unload(key:string){ if(this.cache.delete(key))this.resources.release(key); }
  stats(){return {cached:this.cache.size,...this.resources.stats()};}
}
// ---- Remappable main keys (accessibility round 5) ----
// Only the eight main actions remap. Translation happens HERE, at the
// physical->canonical boundary: the rest of the game keeps reading the
// canonical codes (KeyW/KeyE/Space/ShiftLeft…) so no gameplay, vehicle,
// minigame or HUD code changes, and a remap can never half-apply.
// Bindable keys are letters not already owned by another system
// (B horn, C free-look, G abandon, H HUD, M map, N mute, Q drop,
// R swap/rotate, T push-to-talk, V mic, X/Z furniture), Space and
// Shift. Arrows stay as the always-on movement alternative; Tab/Esc/F3,
// Ctrl-crouch and Digit1-4 (emotes/sequences) are never bindable.
export type KeybindAction='forward'|'back'|'left'|'right'|'interact'|'vehicle'|'jump'|'sprint';
export const KEYBIND_ACTIONS:KeybindAction[]=['forward','back','left','right','interact','vehicle','jump','sprint'];
export const KEYBIND_DEFAULTS:Record<KeybindAction,string>={
  forward:'KeyW',back:'KeyS',left:'KeyA',right:'KeyD',
  interact:'KeyE',vehicle:'KeyF',jump:'Space',sprint:'ShiftLeft'};
const KEYBIND_RESERVED=new Set(['KeyB','KeyC','KeyG','KeyH','KeyM','KeyN',
  'KeyQ','KeyR','KeyT','KeyV','KeyX','KeyZ']);
export function isBindableKey(code:unknown):code is string{
  return typeof code==='string'&&(code==='Space'||code==='ShiftLeft'
    ||code==='ShiftRight'||(/^Key[A-Z]$/.test(code)&&!KEYBIND_RESERVED.has(code)));}
const KEYBIND_FALLBACK=['KeyW','KeyS','KeyA','KeyD','KeyE','KeyF','Space',
  'ShiftLeft','KeyI','KeyJ','KeyK','KeyL','KeyO','KeyP','KeyU','KeyY'];
/** Closed-shape keybinds: every action ends with a unique bindable key.
 *  Garbage/duplicates/reserved keys fall back (default first, then the
 *  first free fallback) so a corrupt or hand-edited save can never
 *  strand the player without movement/interact. */
export function sanitizeKeybinds(raw:any):Record<KeybindAction,string>{
  const src=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
  const out={} as Record<KeybindAction,string>;const taken=new Set<string>();
  // Pass 1: honour valid custom binds in action order.
  for(const a of KEYBIND_ACTIONS){const c=src[a];
    if(isBindableKey(c)&&!taken.has(c)){out[a]=c;taken.add(c);}}
  // Pass 2: defaults for the rest, first free fallback if a custom
  // bind claimed another action's default (e.g. forward=KeyE).
  for(const a of KEYBIND_ACTIONS){if(out[a])continue;
    const pick=[KEYBIND_DEFAULTS[a],...KEYBIND_FALLBACK].find(c=>!taken.has(c))!;
    out[a]=pick;taken.add(pick);}
  return out;}
export function keyLabel(code:string):string{
  if(code==='Space')return 'Space';
  if(code==='ShiftLeft')return 'Shift trái';
  if(code==='ShiftRight')return 'Shift phải';
  return /^Key[A-Z]$/.test(code)?code.slice(3):code;}
/** Rewrite canonical key names in objective/HUD text to the player's
 *  remapped keys. Authored labels say "bấm E", "giữ Space", "WASD lái"
 *  (canonical); after a remap those instructions pointed at dead keys.
 *  Only standalone key tokens are replaced — Vietnamese words that
 *  merely contain the letter are untouched. */
// Single-entry label cache (r52): HUD/objective text re-renders on the
// 240ms UI tick with fresh numbers, so Game's exact-text cache misses
// and every call paid sanitizeKeybinds (Set + 8 regex-validated binds,
// measured ~1.8us contended) plus TEN regex replace passes over the
// string (~5.3us/call contended, 3.3us even with no key token at all).
// Binds change only in Settings, so cache the derived labels keyed by
// the eight bind VALUES (mutation of the binds object is still seen;
// identity caching would go stale). The key is only built when all
// eight values are strings — garbage shapes (array/object binds whose
// join could collide with a real key) bypass the cache and sanitize
// directly, exactly as before. One alternation pass replaces the
// placeholder dance: String.replace never rescans its own output, so
// an E/F swap cannot double-replace.
let remapCacheKey='';let remapCacheLabels:Record<string,string>|null=null;
const REMAP_TOKEN_RE=/\b(WASD|Space|Shift|E|F)\b/g;
function remapToken(token:string){return remapCacheLabels![token];}
export function remapKeyText(text:string,rawBinds:any):string{
  if(!text)return text;
  const r=isPlainObj(rawBinds)?rawBinds:null;
  const key=r&&typeof r.forward==='string'&&typeof r.back==='string'
    &&typeof r.left==='string'&&typeof r.right==='string'
    &&typeof r.interact==='string'&&typeof r.vehicle==='string'
    &&typeof r.jump==='string'&&typeof r.sprint==='string'
    ?r.forward+'|'+r.back+'|'+r.left+'|'+r.right+'|'+r.interact+'|'
      +r.vehicle+'|'+r.jump+'|'+r.sprint:null;
  if(key===null||key!==remapCacheKey||!remapCacheLabels){
    const b=sanitizeKeybinds(rawBinds);
    remapCacheLabels={
      WASD:[b.forward,b.left,b.back,b.right].map(keyLabel).join(''),
      Space:keyLabel(b.jump),Shift:keyLabel(b.sprint),
      E:keyLabel(b.interact),F:keyLabel(b.vehicle)};
    remapCacheKey=key??'';}
  return text.replace(REMAP_TOKEN_RE,remapToken);}
/** A pressed edge older than this is stale and must not fire. Fixed
 *  steps (and their endFrame) do not run in the menu/boot backdrop,
 *  so an E/Space tapped there used to sit in `pressed` for seconds
 *  and fire interact/jump on the first gameplay step of whichever
 *  entry path forgot to endFrame() first. 500ms still covers a press
 *  during a long hitch at low fps, where the step that consumes it
 *  legitimately runs late. */
export const PRESSED_STALE_MS=500;
export class InputManager {
  keys=new Set<string>(); pressed=new Set<string>(); private disposers:(()=>void)[]=[];
  // Axis bitmask (r58): axisInto runs per fixed step and paid 8
  // Set.has string probes (30.0ns) for 8 codes whose state only
  // changes on key events. Handlers maintain the mask; axisInto is
  // 4 bit tests (6.3ns, 0.21x). axisSyncSize catches direct external
  // keys.add/delete (tests/QA hooks) by size change and recomputes;
  // same-size swaps through the real handlers stay exact because
  // they update the mask themselves.
  private axisMask=0; private axisSyncSize=0;
  private static axisBit(code:string){ return code==='KeyW'?1:code==='ArrowUp'?2
    :code==='KeyD'?4:code==='ArrowRight'?8:code==='KeyA'?16:code==='ArrowLeft'?32
    :code==='KeyS'?64:code==='ArrowDown'?128:0; }
  private syncAxisBit(code:string){ const b=InputManager.axisBit(code);
    if(b)this.axisMask=this.keys.has(code)?this.axisMask|b:this.axisMask&~b;
    this.axisSyncSize=this.keys.size; }
  private pressedAt=new Map<string,number>();
  private bindMap=new Map<string,string>(); private swallowed=new Set<string>();
  /** Apply remapped main keys. Returns the sanitized binds actually in
   *  force. Held keys are cleared so a key held across the remap cannot
   *  stick in its old canonical form. */
  setKeybinds(raw:any):Record<KeybindAction,string>{
    const binds=sanitizeKeybinds(raw);
    this.bindMap.clear();this.swallowed.clear();
    for(const a of KEYBIND_ACTIONS){const phys=binds[a],canon=KEYBIND_DEFAULTS[a];
      if(phys!==canon){this.bindMap.set(phys,canon);this.swallowed.add(canon);}}
    // ShiftRight is the alt-sprint only while sprint stays on Shift:
    // once sprint moves elsewhere both Shifts must stop sprinting.
    if(binds.sprint!=='ShiftLeft'&&binds.sprint!=='ShiftRight')
      this.swallowed.add('ShiftRight');
    this.keys.clear();this.pressed.clear();this.pressedAt.clear();
    this.axisMask=0;this.axisSyncSize=0;
    return binds;}
  // Physical -> canonical. A canonical default whose action moved to
  // another key is swallowed (old W must not still walk forward);
  // a physical key bound to an action wins over the swallow set, so
  // swaps like interact=F / vehicle=E work.
  private translate(code:string):string|null{
    // Default binds (the common case): bindMap and swallowed are both
    // empty — swallowed only gains entries alongside a bindMap entry
    // in setKeybinds — so skip the Map.get + Set.has on every key
    // event, including the ~30/s repeat stream of a held movement key.
    if(!this.bindMap.size)return code;
    const mapped=this.bindMap.get(code);
    if(mapped)return mapped;
    return this.swallowed.has(code)?null:code;}
  // Drop a held key whose keydown is being ignored (form field /
  // button activation / browser shortcut). A method, not a per-event
  // closure: the old handler allocated `drop` on EVERY keydown,
  // repeat events included, although most never called it (r52).
  private dropKey(code:string){const c=this.translate(code);
    if(c){this.keys.delete(c);this.syncAxisBit(c);}}
  constructor(){ const down=(e:KeyboardEvent)=>{
     // Typing in a form field is not gameplay input: "E"/Space/digits in
     // the name/room-code/plate fields used to queue pressed actions
     // that fired (interact/jump/emote) on the first gameplay frame.
     const t=e.target as HTMLElement|null;
     if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.tagName==='SELECT'||t.isContentEditable)){
      this.dropKey(e.code);return;}
     // Space/Enter on a focused button is button activation, not jump:
     // after clicking Mic/Pause the button kept focus and Space both
     // jumped and re-activated it. Keyboard users keep native activation.
     if(t?.tagName==='BUTTON'&&(e.code==='Space'||e.code==='Enter')){
      this.dropKey(e.code);return;}
     // Browser/OS shortcuts are not gameplay: Ctrl+R/W/S, Cmd+…, Alt+…
     // used to also rotate/swap-driver/move. Control itself is crouch.
     if((e.ctrlKey||e.metaKey||e.altKey)&&e.code!=='ControlLeft'&&e.code!=='ControlRight'){
      this.dropKey(e.code);return;}
     // Escape/Tab/F3 are UI-layer keys (main.ts), never gameplay hit():
     // queueing them in the menu left stale pressed entries behind.
     if(e.code==='Escape'||e.code==='Tab'||e.code==='F3')return;
     const code=this.translate(e.code); if(!code)return;
     if(!e.repeat){this.pressed.add(code);
       this.pressedAt.set(code,performance.now());}
     this.keys.add(code); this.syncAxisBit(code); };
    const up=(e:KeyboardEvent)=>{const c=this.translate(e.code);
      if(c)this.keys.delete(c); this.keys.delete(e.code);
      if(c)this.syncAxisBit(c); this.syncAxisBit(e.code);};
    const blur=()=>{this.keys.clear();this.pressed.clear();this.pressedAt.clear();
      this.axisMask=0;this.axisSyncSize=0;};
    addEventListener('keydown',down); addEventListener('keyup',up); addEventListener('blur',blur);
    this.disposers=[()=>removeEventListener('keydown',down),()=>removeEventListener('keyup',up),()=>removeEventListener('blur',blur)]; }
  // No rest-args/.some: down/hit run ~20x per fixed step and the rest
  // array + closure were steady GC churn. Every caller passes <=2 codes.
  down(a:string,b?:string){return this.keys.has(a)||(b!==undefined&&this.keys.has(b));}
  private fresh(code:string,now:number){
    if(!this.pressed.has(code))return false;
    const at=this.pressedAt.get(code);
    // No timestamp = injected directly into `pressed` (tests/QA hooks):
    // treat as fresh rather than silently dropping it.
    if(at===undefined||now-at<=PRESSED_STALE_MS)return true;
    this.pressed.delete(code);this.pressedAt.delete(code);return false;}
  hit(a:string,b?:string){
    // Membership before the clock (r55): hit() runs ~20x per fixed
    // step, and on the one step a key is pressed the old shape read
    // performance.now() on EVERY query although ~19 of them query
    // codes that are not pressed at all (measured 1.17us for the
    // 20-query step vs 0.15us membership-first on this VM — the
    // clock read is the whole cost). Staleness is judged at the
    // same instant as before for codes that are pressed.
    if(!this.pressed.size)return false; // empty step: one size read
    const pa=this.pressed.has(a);
    const pb=b!==undefined&&this.pressed.has(b);
    if(!pa&&!pb)return false;
    const now=performance.now();
    return (pa&&this.fresh(a,now))||(pb&&this.fresh(b!,now));}
  axisInto(out:{x:number;z:number}){
    if(this.keys.size!==this.axisSyncSize){ // external keys mutation
      const k=this.keys; this.axisMask=(k.has('KeyW')?1:0)|(k.has('ArrowUp')?2:0)
        |(k.has('KeyD')?4:0)|(k.has('ArrowRight')?8:0)|(k.has('KeyA')?16:0)
        |(k.has('ArrowLeft')?32:0)|(k.has('KeyS')?64:0)|(k.has('ArrowDown')?128:0);
      this.axisSyncSize=k.size; }
    const m=this.axisMask;
    out.x=((m&12)?1:0)-((m&48)?1:0);
    out.z=((m&192)?1:0)-((m&3)?1:0);
    return out; }
  axis(){ return this.axisInto({x:0,z:0}); }
  endFrame(){this.pressed.clear();this.pressedAt.clear();}
  dispose(){this.disposers.forEach(d=>d());this.disposers=[];this.keys.clear();this.pressed.clear();this.pressedAt.clear();this.axisMask=0;this.axisSyncSize=0;}
}
export type SaveData={version:number;name:string;avatar:string;appearance:any;money:number;xp:number;level:number;completed:string[];ownedVehicles:string[];vehicleConfig:Record<string,any>;home:any;settings:any;lastRoom:string;position:{x:number;y:number;z:number};campaign:any;jobs:any;collections:string[];life:any;story:any;records:Record<string,any>;checksum?:string};
export const defaultSave=():SaveData=>({version:3,name:'Minh',avatar:'🌆',appearance:sanitizeAppearance(null),money:850,xp:0,level:1,completed:[],ownedVehicles:['motorbike'],vehicleConfig:{},home:{owned:['phong-tro'],furniture:[]},settings:{quality:'auto',autoLevel:'medium',music:.45,sfx:.7,voice:.8,sensitivity:1,cameraShake:true,slowTiming:false,invertY:false,fov:58,subtitleScale:1,colorblindObjective:false,keybinds:{...KEYBIND_DEFAULTS},fpsCap:0,customQuality:{...QUALITY.high}},lastRoom:'',position:{x:0,y:0,z:40},campaign:{chapter:1,mission:0,choices:{}},jobs:{},collections:[],life:defaultLife(),story:defaultStory(),records:{}});
function checksum(s:string){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(16);}
// Catalog ids mirrored from game/content.ts (HOMES/FURNITURE) so core save
// migration can reject unknown homes/furniture without importing the whole
// content module into core. Game.normalizeHousing re-validates against the
// real catalog, so keep these two lists in sync when the catalog grows.
const KNOWN_HOME_IDS=new Set(['phong-tro','can-ho','nha-pho','nha-vuon','nha-bien','biet-thu']);
const KNOWN_FURNITURE:Record<string,string>={sofa:'Sofa',bed:'Giường',table:'Bàn',chair:'Ghế',lamp:'Đèn',painting:'Tranh',plant:'Cây cảnh',shelf:'Kệ trưng bày',pc:'Máy tính',wardrobe:'Tủ quần áo',rug:'Thảm',tv:'Tivi',piano:'Đàn piano',aquarium:'Bể cá',bookshelf:'Tủ sách',cushion:'Ghế lười'};
const KNOWN_FURNITURE_NAMES=new Set(Object.values(KNOWN_FURNITURE));
const isPlainObj=(v:any)=>!!v&&typeof v==='object'&&!Array.isArray(v);
const finiteNum=(v:any)=>typeof v==='number'&&Number.isFinite(v);
const DANGEROUS_KEYS=new Set(['__proto__','constructor','prototype']);
// First `max` unique non-empty strings, each capped at 80 chars.
// Early exit at the cap (r52): the filter/map/Set/spread chain scanned
// the WHOLE raw array first, so a forged save with 50k completed
// entries paid a full scan + three throwaway arrays at boot although
// only the first 512 uniques can ever survive. Same result, bounded
// work once the cap is reached.
const stringList=(v:any,max=512):string[]=>{
  if(!Array.isArray(v)||max<=0)return [];
  const seen=new Set<string>();const out:string[]=[];
  for(let i=0;i<v.length;i++){const x=v[i];
    if(typeof x!=='string'||!x.length)continue;
    const s=x.length>80?x.slice(0,80):x;
    if(seen.has(s))continue;
    seen.add(s);out.push(s);
    if(out.length>=max)break;}
  return out;};
const clampTs=(v:any)=>finiteNum(v)?Math.min(Math.max(0,Math.floor(v)),Date.now()+86400000):0;
function sanitizeHome(rawHome:any):any{
  if(!isPlainObj(rawHome))return {owned:['phong-tro'],furniture:[]};
  const owned=Array.isArray(rawHome.owned)
    ?[...new Set(rawHome.owned.filter((id:any)=>typeof id==='string'&&KNOWN_HOME_IDS.has(id)))]
    :[];
  // Capped/clamped like the room-snapshot housing shape: 5000 furniture
  // entries at x=1e9 with 5KB uids used to ride through migration into
  // render + every persist stringify. Cap must stay above the legit
  // maximum: the six homes hold 14+22+26+30+30+40=162 slots, so the
  // old 160 cap silently deleted 2 items from a full collection on
  // every load. 192 keeps forged saves bounded with headroom.
  const furniture=(Array.isArray(rawHome.furniture)?rawHome.furniture.slice(0,192):[]).flatMap((it:any)=>{
    if(!isPlainObj(it)||!finiteNum(it.x)||!finiteNum(it.z))return [];
    const kind=typeof it.kind==='string'&&KNOWN_FURNITURE[it.kind]?it.kind:undefined;
    const name=typeof it.name==='string'&&KNOWN_FURNITURE_NAMES.has(it.name)?it.name:(kind?KNOWN_FURNITURE[kind]:undefined);
    if(!name)return [];
    // Entries with a home carry LOCAL room coords (tight clamp).
    // Legacy entries without one carry WORLD coords that
    // Game.normalizeHousing converts to the nearest home — clamping
    // those to +/-30 first destroyed the conversion (a sofa at
    // (-205,28) landed in the wrong home at a clamped edge), so they
    // only clamp to the world bounds.
    const hasHome=typeof it.home==='string'&&KNOWN_HOME_IDS.has(it.home);
    const lim=hasHome?30:1150;
    const clampLim=(n:number)=>Math.min(lim,Math.max(-lim,n));
    const out:any={name,x:clampLim(it.x),z:clampLim(it.z),
      rot:finiteNum(it.rot)?Math.min(Math.PI*2,Math.max(-Math.PI*2,it.rot)):0,
      owner:typeof it.owner==='string'?it.owner.slice(0,24):''};
    if(kind)out.kind=kind;
    if(typeof it.uid==='string'&&it.uid)out.uid=it.uid.slice(0,64);
    if(typeof it.home==='string'&&KNOWN_HOME_IDS.has(it.home))out.home=it.home;
    if(finiteNum(it.color))out.color=Math.min(32,Math.max(0,Math.floor(it.color)));
    return [out];
  });
  const home:any={owned:owned.length?owned:['phong-tro'],furniture};
  if(isPlainObj(rawHome.rented)){
    const rented:any={};
    for(const [k,val] of Object.entries(rawHome.rented))
      if(KNOWN_HOME_IDS.has(k)&&finiteNum(val)&&(val as number)>0)
        rented[k]=Math.min(val as number,Date.now()+366*86400000);
    if(Object.keys(rented).length)home.rented=rented;
  }
  if(typeof rawHome.uid==='string'&&rawHome.uid)
    home.uid=rawHome.uid.replace(/[|§\s]/g,'').slice(0,64);
  return home;
}
const HEX_COLOR=/^#[0-9a-fA-F]{6}$/;
/** Garage config per vehicle kind: {color,plate,upgrades{...}}. A null
 *  entry / null upgrades (old save, forged room snapshot) must not reach
 *  customizeVehicle/summonVehicle, which dereference cfg.upgrades[...].
 *  Exported so Game can re-sanitize config arriving via a room snapshot,
 *  which bypasses save migration. */
export function sanitizeVehicleConfig(raw:any):Record<string,any>{
  if(!isPlainObj(raw))return {};
  const out:Record<string,any>={};
  for(const [kind,cfg] of Object.entries(raw).slice(0,32) as [string,any][]){
    if(!isPlainObj(cfg)||!kind||kind.length>40||DANGEROUS_KEYS.has(kind))continue;
    const up=isPlainObj(cfg.upgrades)?cfg.upgrades:{};
    const upgrades:any={};
    for(const f of['engine','brake','tire','suspension'])
      // Cap 5 = the garage cap: a forged/merged level-20 config used to
      // reach physics at +140% top speed (suspension alone was clamped).
      upgrades[f]=finiteNum(up[f])?Math.min(5,Math.max(0,Math.floor(up[f]))):0;
    const entry:any={upgrades};
    if(typeof cfg.color==='string'&&HEX_COLOR.test(cfg.color))entry.color=cfg.color.toLowerCase();
    // Same normalization as Vehicle.normalizePlate (kept regex-local so
    // save migration does not pull three.js in via entities/vehicle).
    if(typeof cfg.plate==='string'){const p=cfg.plate.toUpperCase()
      .replace(/[^A-Z0-9-]/g,'').replace(/^-+|-+$/g,'').slice(0,10);
      if(p)entry.plate=p;}
    out[kind]=entry;
  }
  return out;
}
/** Per-activity records: plain objects ({best,completions,count,lastAt,
 *  rank,at}) plus finite-number claim timestamps (awardOnce). Null/array/
 *  string entries are dropped; numeric fields never resurrect NaN/null. */
function sanitizeRecords(raw:any):Record<string,any>{
  if(!isPlainObj(raw))return {};
  const entries:[string,any][]=[];
  for(const [k,r] of Object.entries(raw) as [string,any][]){
    if(!k||k.length>120||DANGEROUS_KEYS.has(k))continue;
    if(finiteNum(r)){entries.push([k,clampTs(r)]);continue;}
    if(!isPlainObj(r))continue;
    const entry:any={};
    // lastAt/at are timestamps: the old 1e12 cap let a corrupt far-future
    // lastAt lock that activity's cooldown for millennia. Counts/scores
    // are integers; fractional completions broke first-clear checks.
    for(const f of['best','completions','count','lastProgress'])
      if(r[f]!==undefined)entry[f]=finiteNum(r[f])
        ?Math.min(Math.max(0,Math.floor(r[f])),1e12):0;
    for(const f of['lastAt','at'])
      if(r[f]!==undefined)entry[f]=clampTs(r[f]);
    if(typeof r.rank==='string')entry.rank=r.rank.slice(0,8);
    entries.push([k,entry]);
  }
  // Cap retention: daily place keys accumulate forever, and keeping the
  // FIRST 512 dropped the newest records (and paid equip:/claim: flags
  // inserted late) on reload. Paid/claimed flags win, then most recent.
  // Decorate once (r52): the comparator ran the keep-regex + stamp
  // math on both sides of every comparison — O(n log n) regex tests
  // at boot for a long-lived save's records. Precompute per entry;
  // sort order (stable, keep desc, stamp desc) is unchanged.
  const decorated=entries.map(([k,v]):[string,any,number,number]=>
    [k,v,/^(equip|claim|epi-festival):/.test(k)?1:0,
     typeof v==='number'?v:Math.max(v.lastAt||0,v.at||0)]);
  decorated.sort((a,b)=>b[2]-a[2]||b[3]-a[3]);
  const out:Record<string,any>={};
  const n=Math.min(512,decorated.length);
  for(let i=0;i<n;i++)out[decorated[i][0]]=decorated[i][1];
  return out;
}
// Hoisted (r43): migrateSave rebuilt this 21-entry Set on every call.
const SAVE_KEYS=new Set(['version','name','avatar','appearance','money',
  'xp','level','completed','ownedVehicles','vehicleConfig','home',
  'settings','lastRoom','position','campaign','jobs','collections',
  'life','story','records','housingGuest']);
export function migrateSave(raw:any):SaveData{ const d=defaultSave(); if(!raw||typeof raw!=='object'||Array.isArray(raw))return d;
  // Shallow spread, NOT a deep clone (r52): every nested field of the
  // result is rebuilt fresh below from raw (appearance/life/story/home/
  // records/vehicleConfig via their sanitizers, settings/campaign/jobs/
  // housingGuest/position closed-shape, lists via stringList), and the
  // nested raw objects are only ever READ here — settings is spread
  // into a new object before any field write. The old deepClone(raw)
  // recursively copied the whole save (life/story/records included)
  // purely to throw the copy away: at a 19.7KB progressed save it was
  // ~90% of migrateSave's cost (448us contended, JSON-clone proxy
  // 400us), paid on the boot path. Spread also cannot RangeError on a
  // forged 20k-deep unknown field (deleted by the closed-shape pass
  // below) and defines '__proto__' as an own property, which that
  // same pass deletes — the prototype is never swapped. Aliasing is
  // unchanged: no nested object in the result references raw.
  const v:any={...d,...raw};
  delete v.checksum; delete v.__norm;
  if((raw.version??1)<2){v.campaign={...d.campaign,choices:{}};v.jobs={};}
  v.version=3;
  v.name=sanitizeText(v.name,40,d.name);
  v.avatar=sanitizeText(v.avatar,16,d.avatar);
  // Full appearance, field by field: a partial/null-field appearance from
  // an old save must not reach Character/customize with undefined colors.
  v.appearance=sanitizeAppearance(raw.appearance);
  // Money/xp/level: finite, non-negative, integer money; level is derived
  // from xp (1 + floor(xp/300), same formula as Game/server). A save with a
  // level but no xp field keeps its level by back-filling xp.
  v.money=finiteNum(v.money)?Math.min(100_000_000,Math.max(0,Math.floor(v.money))):0;
  if(typeof raw.xp==='number'){
    v.xp=finiteNum(raw.xp)?Math.min(100_000_000,Math.max(0,Math.floor(raw.xp))):0;
  }else if(finiteNum(v.level)&&v.level>1){
    v.xp=Math.min(100_000_000,(Math.floor(v.level)-1)*300);
  }else v.xp=0;
  v.level=1+Math.floor(v.xp/300);
  v.completed=stringList(v.completed,512);
  // 'motorbike-old' was the starter grant but never a VEHICLES kind, so it
  // could not be summoned/driven and driving missions forced theft/buying.
  v.ownedVehicles=[...new Set(stringList(v.ownedVehicles,64)
    .map(k=>k==='motorbike-old'?'motorbike':k))];
  if(!v.ownedVehicles.length)v.ownedVehicles=[...d.ownedVehicles];
  v.collections=stringList(v.collections,512);
  v.vehicleConfig=sanitizeVehicleConfig(raw.vehicleConfig);
  v.settings=isPlainObj(v.settings)?{...d.settings,...v.settings}:{...d.settings};
  v.settings.quality=isQualityName(v.settings.quality)?v.settings.quality:'auto';
  // Learned Auto level from the last session (where Auto settled). Only a
  // real preset at or below High may seed the next start; anything else
  // (garbage, ultra/cinematic) falls back to the Medium start.
  v.settings.autoLevel=(typeof v.settings.autoLevel==='string'
    &&(QUALITY_ORDER as string[]).includes(v.settings.autoLevel)
    &&QUALITY_ORDER.indexOf(v.settings.autoLevel as PresetName)<=QUALITY_ORDER.indexOf('high'))
    ?v.settings.autoLevel:'medium';
  v.settings.fpsCap=finiteNum(v.settings.fpsCap)?Math.min(240,Math.max(0,Math.round(v.settings.fpsCap))):0;
  // Unconditional: missing/null/garbage customQuality becomes a safe preset,
  // never a null object for Object.* / quality application downstream.
  v.settings.customQuality=sanitizeQualitySettings(
    isPlainObj(v.settings.customQuality)?v.settings.customQuality:undefined);
  v.settings.voiceMode=v.settings.voiceMode==='proximity'?'proximity':'party';
  v.settings.voicePtt=v.settings.voicePtt===true;
  v.settings.audioMuted=v.settings.audioMuted===true;
  v.lastRoom=typeof v.lastRoom==='string'&&/^[A-HJ-NP-Z2-9]{6}$/.test(v.lastRoom.trim().toUpperCase())?v.lastRoom.trim().toUpperCase():'';
  // World bounds are ±1150 (Game clamps movement there): a corrupt
  // position far outside spawned the player in open sea at the clamp
  // corner instead of anywhere reachable.
  const clampWorld=(n:number)=>Math.min(1150,Math.max(-1150,n));
  v.position=isPlainObj(v.position)&&finiteNum(v.position.x)&&finiteNum(v.position.z)
    ?{x:clampWorld(v.position.x),
      y:finiteNum(v.position.y)?Math.min(80,Math.max(0,v.position.y)):0,
      z:clampWorld(v.position.z)}
    :{...d.position};
  v.campaign=isPlainObj(v.campaign)?v.campaign:{...d.campaign,choices:{}};
  // NaN/null-proof numeric state: an old save written while a run was
  // in a broken state (JSON turns NaN into null) must not resurrect
  // NaN scores/progress/settings on load.
  const clamp01=(x:any,fb:number)=>finiteNum(x)?Math.min(1,Math.max(0,x)):fb;
  v.settings.music=clamp01(v.settings.music,d.settings.music);
  v.settings.sfx=clamp01(v.settings.sfx,d.settings.sfx);
  if(v.settings.voice!==undefined)v.settings.voice=clamp01(v.settings.voice,.8);
  if(v.settings.ambientVolume!==undefined)v.settings.ambientVolume=clamp01(v.settings.ambientVolume,.7);
  if(v.settings.masterVolume!==undefined)v.settings.masterVolume=clamp01(v.settings.masterVolume,1);
  v.settings.sensitivity=finiteNum(v.settings.sensitivity)
    ?Math.min(1.8,Math.max(.4,v.settings.sensitivity)):1;
  v.settings.cameraShake=typeof v.settings.cameraShake==='boolean'?v.settings.cameraShake:true;
  // Settings rebuilt closed-shape: unknown/null nested blobs from an old
  // save are dropped instead of riding through to Object.* consumers.
  v.settings={quality:v.settings.quality,autoLevel:v.settings.autoLevel,
    music:v.settings.music,sfx:v.settings.sfx,
    voice:clamp01(v.settings.voice,.8),
    ambientVolume:clamp01(v.settings.ambientVolume,.7),
    masterVolume:clamp01(v.settings.masterVolume,1),
    audioMuted:v.settings.audioMuted,sensitivity:v.settings.sensitivity,
    cameraShake:v.settings.cameraShake,
    slowTiming:v.settings.slowTiming===true,
    // Accessibility (round 5): old saves lack these fields entirely —
    // every one falls back to the pre-existing behaviour (no invert,
    // 58° FOV, 100% subtitles, brass objective, WASD/E/F/Space/Shift),
    // and garbage/clamped values can never reach camera or input.
    invertY:v.settings.invertY===true,
    fov:finiteNum(v.settings.fov)?Math.min(90,Math.max(50,v.settings.fov)):58,
    subtitleScale:finiteNum(v.settings.subtitleScale)
      ?Math.min(1.6,Math.max(.8,v.settings.subtitleScale)):1,
    colorblindObjective:v.settings.colorblindObjective===true,
    keybinds:sanitizeKeybinds(v.settings.keybinds),
    fpsCap:v.settings.fpsCap,
    customQuality:v.settings.customQuality,
    voiceMode:v.settings.voiceMode,voicePtt:v.settings.voicePtt};
  // Campaign rebuilt closed-shape: choices is a string->string map only,
  // so Object.entries(choices) can never meet null/non-string values.
  // Only real story choices with legal values survive: a corrupt value
  // (e.g. debtFavor:'hack') would lock the choice stage out forever.
  const choices=sanitizeChoices(v.campaign.choices);
  v.campaign={
    chapter:finiteNum(v.campaign.chapter)
      ?Math.min(6,Math.max(1,Math.floor(v.campaign.chapter))):1,
    mission:finiteNum(v.campaign.mission)
      ?Math.min(35,Math.max(0,Math.floor(v.campaign.mission))):0,
    choices};
  const jobs:Record<string,any>={};
  if(isPlainObj(v.jobs))
    for(const [k,j] of Object.entries(v.jobs).slice(0,64) as [string,any][]){
      if(!isPlainObj(j)||!k||k.length>40||DANGEROUS_KEYS.has(k))continue;
      jobs[k]={
        level:finiteNum(j.level)?Math.min(99,Math.max(1,Math.floor(j.level))):1,
        xp:finiteNum(j.xp)?Math.min(1_000_000,Math.max(0,Math.floor(j.xp))):0,
        done:finiteNum(j.done)?Math.min(100000,Math.max(0,Math.floor(j.done))):0};}
  v.jobs=jobs;
  v.records=sanitizeRecords(raw.records);
  // Life/story always through their real normalizers, whatever the save
  // claims: a persisted __norm marker from an older build must never make
  // a missing/null sub-object (stolenVehicles, soldVehicles,
  // vehicleLockouts, heistLastAt, presets, story.rel/clues/...) reach
  // Object.keys/entries/values in boot or HUD. Valid progress is kept;
  // only corrupt/missing fields fall back to defaults. The normalizers
  // return fresh objects without __norm, so the marker cannot persist.
  v.life=normalizeLife(raw.life);
  v.story=normalizeStory(raw.story);
  v.home=sanitizeHome(raw.home);
  // Housing-guest restore blob rebuilt closed-shape (same fields
  // Game.syncHousingGuestSave writes): an arbitrary nested blob used to
  // ride through every persist, and a far-future expires kept a forged
  // guest pass valid forever.
  if(v.housingGuest!==undefined){
    if(!isPlainObj(v.housingGuest))delete v.housingGuest;
    else{
      const hg=v.housingGuest;
      const gp=isPlainObj(hg.guestPass)&&KNOWN_HOME_IDS.has(hg.guestPass.homeId)
        &&typeof hg.guestPass.ownerUid==='string'&&hg.guestPass.ownerUid.length>=6?{
          homeId:hg.guestPass.homeId,
          ownerUid:hg.guestPass.ownerUid.replace(/[|§\s]/g,'').slice(0,64),
          ownerName:typeof hg.guestPass.ownerName==='string'?hg.guestPass.ownerName.slice(0,24):'Chủ nhà',
          y:finiteNum(hg.guestPass.y)?Math.min(79,Math.max(40,hg.guestPass.y)):40,
          fromId:typeof hg.guestPass.fromId==='string'?hg.guestPass.fromId.slice(0,32):'',
          expires:clampTs(hg.guestPass.expires),
          decor:(Array.isArray(hg.guestPass.decor)?hg.guestPass.decor.slice(0,80):[])
            .flatMap((it:any)=>isPlainObj(it)&&typeof it.kind==='string'&&KNOWN_FURNITURE[it.kind]
              &&finiteNum(it.x)&&finiteNum(it.z)?[{
                uid:typeof it.uid==='string'&&it.uid?it.uid.slice(0,24):'g'+it.kind,
                kind:it.kind,name:KNOWN_FURNITURE[it.kind],
                home:typeof it.home==='string'&&KNOWN_HOME_IDS.has(it.home)?it.home:hg.guestPass.homeId,
                x:Math.min(30,Math.max(-30,it.x)),z:Math.min(30,Math.max(-30,it.z)),
                rot:finiteNum(it.rot)?Math.min(Math.PI*2,Math.max(-Math.PI*2,it.rot)):0,
                color:finiteNum(it.color)?Math.min(32,Math.max(0,Math.floor(it.color))):0,
                owner:''}]:[]),
        }:null;
      const ig=isPlainObj(hg.invitedGuest)&&KNOWN_HOME_IDS.has(hg.invitedGuest.homeId)
        ?{homeId:hg.invitedGuest.homeId,at:clampTs(hg.invitedGuest.at)}:null;
      if(gp||ig)v.housingGuest={
        roomCode:typeof hg.roomCode==='string'&&/^[A-HJ-NP-Z2-9]{6}$/.test(hg.roomCode.trim().toUpperCase())
          ?hg.roomCode.trim().toUpperCase():'',
        guestPass:gp,invitedGuest:ig};
      else delete v.housingGuest;
    }
  }
  // Closed top-level shape: an unknown field (corrupt write, another tool,
  // a forged import) used to ride through migration and be re-persisted on
  // every store forever — a 1.9MB junk string under an unknown key made
  // every persist stringify/write megabytes and could quota-block the
  // real save. Only fields Game actually reads/writes survive.
  for(const k of Object.keys(v))if(!SAVE_KEYS.has(k))delete v[k];
  return v as SaveData; }
// Checksum gate shared by load/backup/rotation. Fast path (r43): our
// writer appends ,"checksum":"hex"} as the last field, so validity is
// FNV-1a over the raw prefix + '}' — the old check re-spread the parsed
// object, re-stringified tens of KB and checksummed that (measured
// verify 150->129us at a 10.8KB payload, plus the spread/stringify
// allocations on the idle-persist path). The tail check only ever
// fast-ACCEPTS when the tail value is exactly the parsed checksum
// field; every other shape (legacy no-checksum, checksum not last,
// pattern inside a string value, tampered tail) falls through to the
// parsed check, so acceptance is identical to before.
function parseVerifiedSave(raw:string|null):any{
  // Legit saves are tens of KB; a multi-MB blob under our key (corrupt
  // write / other tool) must not be JSON.parsed at boot.
  if(!raw||raw.length>2_000_000)return null;
  let parsed:any; try{parsed=JSON.parse(raw);}catch{return null;}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null;
  if(!parsed.checksum)return parsed; // legacy save, accepted as before
  const idx=raw.lastIndexOf(',"checksum":"');
  if(idx>0&&raw.endsWith('"}')){
    const tail=raw.slice(idx+13,-2);
    if(tail===parsed.checksum){
      let h=2166136261;
      for(let i=0;i<idx;i++){h^=raw.charCodeAt(i);h=Math.imul(h,16777619);}
      h^=125;h=Math.imul(h,16777619); // the closing '}' of the body
      if(tail===(h>>>0).toString(16))return parsed;
    }
  }
  const {checksum:c,...rest}=parsed;
  return c===checksum(JSON.stringify(rest))?parsed:null;
}
export class SaveSystem {
  private lastPayload='';
  // Body string that produced lastPayload (r43, see store()).
  private lastBody='';
  // Exact backup string this instance last wrote or checksum-validated
  // (r35): the dedupe path re-parsed + re-stringified + re-checksummed
  // the whole backup on EVERY identical store to decide whether it
  // needed repair — measured 373us vs 145us for a changed store at a
  // 22KB payload, i.e. the "nothing to write" idle persist was the
  // most expensive store of all, landing on the idle-timeout frame
  // weak machines hit. The stored backup is still read and compared
  // every time, so external corruption (b !== cache) still validates
  // and repairs exactly as before; only the re-validation of a
  // byte-identical known-good string is skipped.
  private backupCache='';
  constructor(private key='veloura-save'){}
  load():SaveData{
    // Main AND backup get the same checksum gate: a torn/tampered backup
    // that still parses as JSON was migrated and trusted even though the
    // identical corruption in the main key correctly fell back. Legacy
    // saves without a checksum stay accepted on both keys.
    try{ const raw=localStorage.getItem(this.key);
      // Main key missing (cleared/corrupt-removed) but backup present:
      // the backup is the whole point of keeping it — do not reset.
      if(!raw){ const b=parseVerifiedSave(localStorage.getItem(this.key+'-backup'));
        if(b)return migrateSave(b); return defaultSave(); }
      const parsed=parseVerifiedSave(raw);
      if(!parsed)throw new Error('save-corrupt');
      return migrateSave(parsed); }catch{ try{const b=parseVerifiedSave(localStorage.getItem(this.key+'-backup')); if(b)return migrateSave(b);}catch{} return defaultSave(); } }
  store(data:SaveData){
    // One stringify (the old store stringified 3x per persist) and identical
    // payloads write nothing. Game.persist() coalesces/defers calls to idle
    // time, so the backup rotation write stays off the gameplay frame while
    // checksum-corruption recovery always has the previous save.
    // __norm is an in-memory "already normalized" marker only: persisting
    // it made the next load trust a stale life/story shape (live P0).
    // A null/array/garbage caller value spread to {"version":3} and
    // overwrote the real save with an empty shell; refuse and keep the
    // previous save instead.
    if(!isPlainObj(data))return;
    const clean:any={...data,version:3};
    // A caller object carrying a checksum (SaveData.checksum, e.g. a
    // parsed payload handed back to store) used to poison the write:
    // the old checksum stayed inside the checksummed body AND a second
    // checksum key was appended, so load's verify (rest without any
    // checksum) never matched and the save fell back to backup/default.
    delete clean.checksum;
    for(const k of['life','story'])
      if(isPlainObj(clean[k])&&'__norm' in clean[k]){
        clean[k]={...clean[k]};delete clean[k].__norm;}
    const body=JSON.stringify(clean);
    // Identical-body fast path (r43): an idle persist with nothing
    // changed still paid the per-char checksum loop + slice + concat
    // over the whole payload just to discover it was identical
    // (measured identical store 63us vs stringify+compare 46us at a
    // 10.8KB payload; the gap grows with save size and lands on the
    // idle-timeout frame weak machines hit). String equality is a
    // memcmp. lastBody/lastPayload only update together once a payload
    // is confirmed stored (below), so a quota-thrown store cannot
    // poison the pair into skipping a write that never landed.
    const payload=body===this.lastBody&&this.lastPayload?this.lastPayload
      :body.slice(0,-1)+',"checksum":"'+checksum(body)+'"}';
    // Dedupe against what is actually stored, not only lastPayload:
    // if the key was cleared/corrupted externally (another tab, quota
    // eviction) after our last write, payload===lastPayload returned
    // without rewriting and the save was simply gone (main.ts carried
    // a saveNow-only workaround; flushPersist still lost it). One
    // getItem on the idle-deferred store path buys the guarantee.
    // Blocked storage (cookies/site-data off) throws on getItem too:
    // treat prev as unknown and still attempt the write — the write's
    // own error is the one callers already handle.
    let prev:string|null=null;
    try{ prev=localStorage.getItem(this.key); }catch{ prev=null; }
    if(prev===payload){
      // Dedupe must not leave a corrupt/missing backup unrepaired
      // forever: identical payloads are the common idle persist, so
      // this was the one chance to heal the recovery copy before the
      // main key itself corrupts. A valid older backup is kept.
      try{ const b=localStorage.getItem(this.key+'-backup');
        // Byte-identical to a string already known valid (our cache,
        // the payload just checksummed, or the previous payload this
        // instance wrote): no parse/stringify/checksum needed.
        let valid=!!b&&(b===this.backupCache||b===payload
          ||b===this.lastPayload);
        if(!valid&&b)valid=parseVerifiedSave(b)!==null;
        if(valid)this.backupCache=b!;
        else{ localStorage.setItem(this.key+'-backup',payload);
          this.backupCache=payload; }
      }catch{}
      this.lastPayload=payload; this.lastBody=body; return; }
    // Quota-safe rotation. The old order (backup write, then main write,
    // unguarded) meant a full localStorage threw on the BACKUP write and
    // the current save never landed at all; and a corrupt main key was
    // rotated over the last good backup. Now: only a parseable,
    // checksum-valid previous save rotates, its failure never blocks the
    // main write, and if the main write itself hits quota the backup is
    // sacrificed and the write retried — the current progress outranks
    // the previous copy.
    if(prev&&prev.length<=2_000_000){
      // prev===lastPayload is the payload this instance wrote and
      // checksummed itself — re-parsing, re-stringifying and
      // re-checksumming tens of KB to re-validate it on every store
      // was pure hitch on the idle-timeout path weak machines hit.
      // Anything else (first store, external writer) still validates.
      let valid=prev===this.lastPayload;
      if(!valid)valid=parseVerifiedSave(prev)!==null;
      if(valid){ try{localStorage.setItem(this.key+'-backup',prev);
        this.backupCache=prev;}catch{} }
    }
    try{ localStorage.setItem(this.key,payload); }
    catch(err){
      // Sacrificing the backup only pays if the retry lands. When it
      // also fails (payload bigger than main+backup combined), the
      // old code left main=previous save and NO backup at all — the
      // recovery copy destroyed for zero gain. Restore it best-effort
      // (the space it occupied was just freed, so it normally fits).
      let sacrificed:string|null=null;
      const cacheBefore=this.backupCache;
      try{ sacrificed=localStorage.getItem(this.key+'-backup'); }catch{}
      try{ localStorage.removeItem(this.key+'-backup');
        this.backupCache='';
        localStorage.setItem(this.key,payload); }
      catch{ if(sacrificed)try{localStorage.setItem(this.key+'-backup',sacrificed);
          // Restored byte-identical: only trust it if it was the
          // string already validated before the sacrifice (or the
          // prev payload rotation just validated).
          this.backupCache=sacrificed===cacheBefore||sacrificed===prev
            ?sacrificed:'';
        }catch{ this.backupCache=''; }
        throw err; }
    }
    this.lastPayload=payload; this.lastBody=body;
  }
}
export type QualityName='potato'|'verylow'|'low'|'medium'|'high'|'ultra'|'cinematic'|'auto'|'custom';
export type PresetName=Exclude<QualityName,'auto'|'custom'>;
export interface QualitySettings{
  /** Render scale relative to CSS pixels (multiplied by devicePixelRatio). */
  scale:number;
  /** Hard cap on effective pixel ratio so a 2x/3x display cannot explode fill cost. */
  maxPixelRatio:number;
  /** Shadow map size in px; 0 disables shadow casting entirely. */
  shadow:number; shadowDist:number;
  /** World streaming / LOD visibility distance in metres. */
  lod:number;
  /** Particle spawn multiplier. */
  particles:number;
  /** Post chain (bloom + output). Off = direct render, cheapest path. */
  post:boolean; bloom:number;
  /** Bloom spread / luminance threshold. Wide-radius bloom is a soft-focus
   *  filter over the whole frame, so radius stays tight and threshold high:
   *  only true highlights (sun, lamps, lit glass) glow. */
  bloomRadius:number; bloomThreshold:number;
  /** MSAA samples for the composer render target (WebGL2). The default
   *  composer target has samples=0, which silently disables the renderer's
   *  antialias:true in post and leaves SMAA alone to smear foliage/signs.
   *  4x MSAA + SMAA off is both sharper and cheaper than SMAA alone. */
  msaa:number;
  /** Screen-space AO (only with post). */
  ao:boolean;
  /** Image-based reflections (scene environment). */
  reflection:boolean;
  /** Vegetation/NPC density multiplier passed to the world systems. */
  vegetation:number;
  /** SMAA in the post chain (renderer MSAA cannot change after creation). */
  aa:boolean;
}
export const QUALITY_ORDER:PresetName[]=['potato','verylow','low','medium','high','ultra','cinematic'];
// Index record (r58): QualityManager.update runs per rendered frame
// and scanned QUALITY_ORDER twice (level + the constant 'ultra')
// with string compares; a record lookup + literal measured the
// update head 15.9->10.5ns (0.66x). Cold paths keep indexOf.
const QUALITY_IDX:Record<PresetName,number>={potato:0,verylow:1,low:2,medium:3,high:4,ultra:5,cinematic:6};
export const QUALITY:Record<PresetName,QualitySettings>={
 // Scale = fraction of CSS pixels x DPR, capped by maxPixelRatio. Medium and
 // up render at NATIVE resolution on a 1x display (scale>=1): the old medium
 // .90 was a permanent 10% downscale + upscale blur on every default install,
 // which read as 'mờ/soft' no matter how sharp the textures were. Supersampling
 // (>1) is reserved for ultra/cinematic where the user explicitly pays for it.
 potato:   {scale:.55,maxPixelRatio:.75,shadow:512, shadowDist:45, lod:90, particles:.15,post:false,bloom:0,   bloomRadius:.3,bloomThreshold:.95,msaa:0,ao:false,reflection:false,vegetation:.25,aa:false},
 verylow:  {scale:.68,maxPixelRatio:1.00,shadow:576, shadowDist:52, lod:105,particles:.30,post:false,bloom:0,   bloomRadius:.3,bloomThreshold:.95,msaa:0,ao:false,reflection:false,vegetation:.40,aa:false},
 // Low/Medium are the weak/mid-machine presets, so they buy smoothness with
 // post/shadow/LOD/particles — never with a blurry downscale. Both render at
 // native CSS resolution on a 1x display (sharp, no downscale blur);
 // maxPixelRatio caps both at 1.0 so a retina/125%-scaled display cannot
 // supersample Medium (Auto's starting level) into fill cost a weak iGPU
 // cannot afford — smoothness first, supersampling starts at High.
 // Low: direct render (renderer MSAA), no composer/bloom/SMAA at all.
 // Medium: composer + tight-threshold bloom + 2x MSAA target, no SSAO.
 // 2x (not 4x) halves the HalfFloat resolve fill on weak iGPUs — edges stay
 // clean at native resolution, nothing is downscaled or smeared.
 low:      {scale:1.0,maxPixelRatio:1.0,shadow:640, shadowDist:52, lod:112,particles:.35,post:false,bloom:0,   bloomRadius:.3,bloomThreshold:.95,msaa:0,ao:false,reflection:false,vegetation:.50,aa:false},
 medium:   {scale:1.0,maxPixelRatio:1.0,shadow:1024,shadowDist:82, lod:168,particles:.65,post:true, bloom:.10,bloomRadius:.32,bloomThreshold:.92,msaa:2,ao:false,reflection:true, vegetation:.80,aa:false},
 high:     {scale:1.0,maxPixelRatio:1.50,shadow:2048,shadowDist:150,lod:300,particles:1.0,post:true, bloom:.20,bloomRadius:.34,bloomThreshold:.90,msaa:4,ao:true, reflection:true, vegetation:1.0,aa:false},
 ultra:    {scale:1.15,maxPixelRatio:2.00,shadow:3072,shadowDist:190,lod:380,particles:1.25,post:true,bloom:.24,bloomRadius:.36,bloomThreshold:.88,msaa:4,ao:true, reflection:true, vegetation:1.15,aa:false},
 cinematic:{scale:1.35,maxPixelRatio:2.50,shadow:4096,shadowDist:230,lod:460,particles:1.50,post:true,bloom:.28,bloomRadius:.38,bloomThreshold:.86,msaa:8,ao:true, reflection:true, vegetation:1.30,aa:false}};
for(const k of QUALITY_ORDER)Object.freeze(QUALITY[k]);
/**
 * Hard per-preset performance budgets (1080p reference). These are ceilings
 * Auto enforces BEFORE frame rate collapses: sustained draw/triangle load
 * over budget trims LOD/particles/vegetation/shadow distance (never render
 * scale on Low/Medium — sharpness is not the currency), and frame-time
 * overruns step the preset down on sub-second evidence instead of waiting
 * for a multi-second FPS average to admit defeat. Fixed presets are the
 * user's explicit choice and are never overridden; budgets still report
 * in the profiler/benchmark so an over-budget scene is visible, not silent.
 */
export interface PerformanceBudget{
  targetFps:number; frameMs:number; p95Ms:number; p99Ms:number;
  drawCalls:number; triangles:number; simMs:number; renderMs:number;
}
export const PERFORMANCE_BUDGETS:Record<PresetName,PerformanceBudget>={
  potato:   {targetFps:30,frameMs:33.3,p95Ms:40,p99Ms:55,drawCalls:350, triangles:300_000,  simMs:6,renderMs:4},
  verylow:  {targetFps:45,frameMs:22.2,p95Ms:28,p99Ms:40,drawCalls:450, triangles:450_000,  simMs:5,renderMs:3.5},
  low:      {targetFps:60,frameMs:16.7,p95Ms:22,p99Ms:33,drawCalls:600, triangles:600_000,  simMs:4,renderMs:3},
  medium:   {targetFps:60,frameMs:16.7,p95Ms:20,p99Ms:30,drawCalls:850, triangles:900_000,  simMs:4,renderMs:3},
  high:     {targetFps:60,frameMs:16.7,p95Ms:18.5,p99Ms:28,drawCalls:1200,triangles:1_400_000,simMs:4.5,renderMs:3.5},
  ultra:    {targetFps:60,frameMs:16.7,p95Ms:18,p99Ms:26,drawCalls:1600,triangles:2_000_000,simMs:5,renderMs:4},
  cinematic:{targetFps:60,frameMs:16.7,p95Ms:20,p99Ms:32,drawCalls:2200,triangles:3_000_000,simMs:6,renderMs:5},
};
for(const k of QUALITY_ORDER)Object.freeze(PERFORMANCE_BUDGETS[k]);
export interface FrameLoad{drawCalls?:number;triangles?:number;p95FrameMs?:number;simMs?:number;renderMs?:number;}
// Shared read-only default: update() runs per rendered frame and the
// old `load={}` default allocated whenever a caller omitted it.
const EMPTY_FRAME_LOAD:FrameLoad=Object.freeze({});
export function budgetStatus(level:PresetName,load:FrameLoad){
  const b=PERFORMANCE_BUDGETS[level];
  // Inlined checks (r57): budgetStatus runs inside Game.state() on
  // the 240ms UI tick, and the `over` closure defeated escape
  // analysis for the whole call (512->127ns varying-input A/B).
  // Violation strings/order are byte-identical.
  const violations:string[]=[];
  if(load.drawCalls!==undefined&&Number.isFinite(load.drawCalls)&&load.drawCalls>b.drawCalls)violations.push(`draw ${Math.round(load.drawCalls)}>${b.drawCalls}`);
  if(load.triangles!==undefined&&Number.isFinite(load.triangles)&&load.triangles>b.triangles)violations.push(`tri ${Math.round(load.triangles)}>${b.triangles}`);
  if(load.p95FrameMs!==undefined&&Number.isFinite(load.p95FrameMs)&&load.p95FrameMs>b.p95Ms)violations.push(`p95 ${load.p95FrameMs.toFixed(1)}ms>${b.p95Ms}ms`);
  if(load.simMs!==undefined&&Number.isFinite(load.simMs)&&load.simMs>b.simMs)violations.push(`sim ${load.simMs.toFixed(1)}ms>${b.simMs}ms`);
  if(load.renderMs!==undefined&&Number.isFinite(load.renderMs)&&load.renderMs>b.renderMs)violations.push(`render-submit ${load.renderMs.toFixed(1)}ms>${b.renderMs}ms`);
  return {budget:b,violations,overBudget:violations.length>0};
}
/** FPS caps offered by the UI. 0 = unlimited (display refresh bound). */
export const FPS_CAPS=[0,30,45,60,75,90,120,144];
/**
 * Auto's frame-rate target for an FPS cap (qa8h-r10). Smoothness is
 * priority #1, so the target follows the cap the user chose — a stable
 * 70fps under a 90/144 cap is NOT "above target", it is a machine that
 * cannot reach its cap, and the old fixed 60 target upgraded it
 * Medium->High->Ultra, trading the smoothness the cap asked for.
 * The sensible ceiling is 90: past that, extra fps is worth less than
 * the graphics a downgrade would sacrifice chasing a 120/144 cap, so
 * cap 120/144 target 90 (fps 85 settles in the dead band, fps 70
 * still rescues). Unlimited keeps the classic 60 target (vsync-bound
 * 60fps may hide headroom; the upgrade probe + ceiling fence handle
 * that). Garbage caps (NaN/negative/Infinity) read as unlimited.
 */
export const AUTO_TARGET_MAX=90;
export function autoTargetFps(fpsCap:number){
  return Number.isFinite(fpsCap)&&fpsCap>0?Math.min(fpsCap,AUTO_TARGET_MAX):60;
}
export const isQualityName=(v:unknown):v is QualityName=>
  v==='auto'||v==='custom'||(typeof v==='string'&&(QUALITY_ORDER as string[]).includes(v));
const clampNum=(v:unknown,lo:number,hi:number,fallback:number)=>{
  // Only a real number counts. Number(null)/Number('')/Number([]) are
  // all 0, so a custom preset whose fields went null in JSON (NaN
  // serializes to null) clamped to the MINIMUM of every range —
  // scale .35, shadows off, LOD 60, no particles/vegetation — instead
  // of falling back field-by-field as documented. Booleans/strings
  // are likewise garbage here, not 1/2048.
  return typeof v==='number'&&Number.isFinite(v)
    ?Math.min(hi,Math.max(lo,v)):fallback; };
const SHADOW_STEPS=[0,512,768,1024,1536,2048,3072,4096];
/** Validate/clamp a user Custom preset. Unknown/garbage fields fall back to
 *  the Medium preset field-by-field; the result is always safe to apply. */
export function sanitizeQualitySettings(raw:any,base:QualitySettings=QUALITY.high):QualitySettings{
  const r=isPlainObj(raw)?raw:{};
  const shadowRaw=clampNum(r.shadow,0,4096,base.shadow);
  const shadow=SHADOW_STEPS.reduce((best,step)=>Math.abs(step-shadowRaw)<Math.abs(best-shadowRaw)?step:best,SHADOW_STEPS[0]);
  const bool=(v:any,f:boolean)=>typeof v==='boolean'?v:f;
  return {
    scale:+clampNum(r.scale,.35,1.5,base.scale).toFixed(3),
    // 2.5 = the Cinematic ceiling (r35): the old 3.0 let a hand-edited
    // save combine scale 1.5 + maxPR 3 + MSAA 8 into an effective PR
    // of 3 on a 2x display — 18.7Mpx at 1080p CSS, ~1.1GiB for the
    // HalfFloat MSAA colour buffer alone, beyond every shipped
    // preset's envelope and a context-loss risk on a weak iGPU.
    // The settings UI never exposes maxPixelRatio (inherited <=2.5
    // from the seed preset), so no UI-reachable custom changes.
    maxPixelRatio:+clampNum(r.maxPixelRatio,.5,2.5,base.maxPixelRatio).toFixed(3),
    shadow, shadowDist:Math.round(clampNum(r.shadowDist,20,300,base.shadowDist)),
    lod:Math.round(clampNum(r.lod,60,600,base.lod)),
    particles:+clampNum(r.particles,0,2,base.particles).toFixed(3),
    post:bool(r.post,base.post),
    bloom:+clampNum(r.bloom,0,1,base.bloom).toFixed(3),
    bloomRadius:+clampNum(r.bloomRadius,0,1,base.bloomRadius).toFixed(3),
    bloomThreshold:+clampNum(r.bloomThreshold,0,1,base.bloomThreshold).toFixed(3),
    msaa:[0,2,4,8].reduce((best,step)=>Math.abs(step-clampNum(r.msaa,0,8,base.msaa))<Math.abs(best-clampNum(r.msaa,0,8,base.msaa))?step:best,0),
    ao:bool(r.ao,base.ao), reflection:bool(r.reflection,base.reflection),
    vegetation:+clampNum(r.vegetation,0,1.5,base.vegetation).toFixed(3),
    aa:bool(r.aa,base.aa)};
}
/** Effective pixel ratio for a preset on this display. */
export function effectivePixelRatio(q:QualitySettings,devicePixelRatio=1){
  const dpr=Number.isFinite(devicePixelRatio)&&devicePixelRatio>0?devicePixelRatio:1;
  // A NaN scale/cap (mutated custom object, future preset typo) used
  // to return NaN straight into renderer.setPixelRatio — canvas
  // backing store NaN, black/blank frame with no error. Fall back to
  // native 1x, the weak-machine-safe value.
  const scale=Number.isFinite(q?.scale)&&q.scale>0?q.scale:1;
  const cap=Number.isFinite(q?.maxPixelRatio)&&q.maxPixelRatio>0?q.maxPixelRatio:1;
  return Math.min(cap,Math.max(.3,scale*dpr));
}
/**
 * Tone-mapping exposure by time of day (ACES). A single fixed exposure made
 * noon wash out and night crush to black (trees/foreground unreadable in
 * the 21:00 Low gate shot, where there is no bloom to lift highlights).
 * Keyframes are smoothly interpolated (wrapping past midnight); rain adds
 * a small lift because the overcast preset has no direct sun. The result
 * is clamped so no time/weather combination can blow out or go black.
 */
const EXPOSURE_KEYS:[number,number][]=[
  [0,1.34],[5,1.27],[6.2,1.16],[9,1.05],[12,1.00],[15.5,1.03],
  [17.35,1.12],[18.6,1.19],[19.8,1.28],[21,1.34],[23,1.36],[24,1.34]];
// Weather-lift single-entry cache (r57): exposureForTime runs on
// main's 240ms UI tick (and Game's per-minute applyExposure) with
// the same weather string for minutes, but paid up to four regex
// scans + a toFixed string alloc per call (125->20ns A/B). The lift
// depends only on the weather value, so cache it by value; the
// regexes still decide every new string exactly as before.
let exposureLiftFor:unknown=null;let exposureLift=0;
export function exposureForTime(time:number,weather=''){
  const t=Number.isFinite(time)?((time%24)+24)%24:17.35;
  let a=EXPOSURE_KEYS[0],b=EXPOSURE_KEYS[EXPOSURE_KEYS.length-1];
  for(let i=1;i<EXPOSURE_KEYS.length;i++){
    if(t<=EXPOSURE_KEYS[i][0]){a=EXPOSURE_KEYS[i-1];b=EXPOSURE_KEYS[i];break;}
  }
  const span=b[0]-a[0],k=span>0?(t-a[0])/span:0;
  const smooth=k*k*(3-2*k);
  let v=a[1]+(b[1]-a[1])*smooth;
  if(weather!==exposureLiftFor){
    exposureLiftFor=weather;
    // Graded: light rain lifts a touch, a storm stays gloomy (it used
    // to get the same +.06 lift as drizzle and read brighter than sky).
    exposureLift=/bão/i.test(weather)?-.05
      :/mưa lớn|mưa to/i.test(weather)?.02
      :/mưa/i.test(weather)?.06
      :/nhiều mây/i.test(weather)?-.02:0;
  }
  v+=exposureLift;
  // Math.round, not +toFixed(3) (string alloc + parse per call);
  // identical except a theoretical exact-tie last digit (<=.001
  // exposure, invisible; fuzz over the time/weather grid: 0 diffs).
  return Math.round(Math.min(1.42,Math.max(.92,v))*1000)/1000;
}
/**
 * Per-preset exposure parity (qa8h-r13). Round9 measured the same sunset
 * frame at mean 47 on Low vs 74 on Medium: Low has no bloom/post and the
 * cheap canvas env instead of HDRI, so the golden-hour sky/lamp lift that
 * Medium gets for free never arrives and sunset reads as dusk. The fix is
 * an exposure multiplier on the no-post presets, NOT the raw 74/47=1.57
 * ratio: ACES is compressive in the shoulder and the sRGB toe is roughly
 * sqrt, so 1.57x exposure would blow the sky to white while still not
 * matching the mean. Calibrated 1.34x at sunset for Low (1.37 VeryLow,
 * 1.40 Potato — same missing lift, weaker env/shadow fill), weighted by
 * time of day: full at golden hour, ~0.3 at noon (bloom threshold 0.92
 * adds almost nothing at noon, so Low/Medium already match there and a
 * full lift would wash Low out), ~0.78 at night (no lamp bloom on Low).
 * Medium+ (post+reflection) is exactly 1 — its grade is the reference.
 * Custom presets derive from their post/reflection flags.
 */
const EXPOSURE_PARITY_KEYS:[number,number][]=[
  [0,.78],[5,.82],[6.2,.92],[9,.45],[12,.3],[15.5,.55],
  [17.35,1],[18.6,1],[19.8,.9],[21,.78],[24,.78]];
export function qualityExposureScale(level:string,post:boolean,
    reflection:boolean,time:number){
  if(post&&reflection)return 1;
  const base=level==='potato'?1.40:level==='verylow'?1.37
    :level==='low'?1.34:!post&&!reflection?1.34:!post?1.22:1.12;
  const t=Number.isFinite(time)?((time%24)+24)%24:17.35;
  let a=EXPOSURE_PARITY_KEYS[0],b=EXPOSURE_PARITY_KEYS[EXPOSURE_PARITY_KEYS.length-1];
  for(let i=1;i<EXPOSURE_PARITY_KEYS.length;i++){
    if(t<=EXPOSURE_PARITY_KEYS[i][0]){a=EXPOSURE_PARITY_KEYS[i-1];b=EXPOSURE_PARITY_KEYS[i];break;}
  }
  const span=b[0]-a[0],k=span>0?(t-a[0])/span:0;
  const w=a[1]+(b[1]-a[1])*(k*k*(3-2*k));
  // Round, not +toFixed(3) string round-trip (r57, see exposureForTime).
  return Math.round((1+(base-1)*w)*1000)/1000;
}
/**
 * Fixed-step budget per rendered frame (qa8h-r13). 4 steps/frame at 60Hz
 * sim keeps real time only down to 15fps; below that the accumulator
 * discard in FixedTimestep made the whole sim run in slow motion on
 * exactly the weak machines Auto had already rescued to Potato. Raising
 * maxSteps blindly risks spiral-of-death when the CPU is the bottleneck
 * (more sim per frame -> longer frame -> more sim owed), so the raise is
 * gated on measured per-step cost: GPU-bound (cheap steps, long frames)
 * may run 5 steps (real time to 12fps) or 6 (to the 100ms frame clamp,
 * 10fps); CPU-bound (expensive steps) stays at 4 and accepts slow-mo
 * rather than feeding the spiral. Debt can never grow unbounded either
 * way: frame time is clamped to 100ms and FixedTimestep discards any
 * remainder past maxSteps.
 */
export function simStepBudget(frameMs:number,stepMs:number){
  if(!Number.isFinite(frameMs)||frameMs<=50)return 4; // >=20fps needs <=3
  // Ceiling with headroom, not the exact step count: FixedTimestep
  // discards the accumulator remainder whenever n hits maxSteps, so a
  // budget of exactly 5 at 14fps (4.28 steps/frame avg) still leaked
  // sim time on every 5-step catch-up frame. 6 lets the remainder carry.
  const want=frameMs>58?6:5;
  // Unknown step cost (NaN/Infinity EMA) must not read as "cheap":
  // raising maxSteps on unmeasured cost is exactly the spiral feed
  // this gate exists to prevent. No evidence -> conservative 4.
  if(!Number.isFinite(stepMs))return 4;
  if(stepMs<=6)return want;
  return stepMs<=9?Math.min(want,5):4;
}
/**
 * Quality state machine.
 * - Fixed presets Potato..Cinematic and a validated Custom preset.
 * - Auto starts at Medium — or at the level it settled on last session
 *   (persisted autoLevel, capped at High) — never at High on a cold start:
 *   High carries SSAO + 2048px shadows + 300m LOD, and a weak machine
 *   (the reported "only Low is smooth" case) spent its first seconds of
 *   menu/gameplay stuttering through High->Medium->Low. Medium has no AO,
 *   1024px shadows and a 1.0 pixel-ratio cap, so the first frame is
 *   already close to smooth, and a strong machine earns High back after
 *   ~10s of stable frame rate. A 0.35s warmup covers shader compile /
 *   texture stream-in (Game pre-compiles during the menu and freezes Auto
 *   there, so menu frames never poison the evidence). Lag must be fixed
 *   before it becomes the experience, so evidence windows are sub-second:
 *   fps below 82% of target for 0.9s steps down; below 58% after 0.5s
 *   (severe); below 40% after 0.35s (critical) drops TWO levels at once.
 *   Stutter counts too: a p95 frame over 2.2x the target frame time is
 *   severe evidence even when the average fps looks fine (avg 55 with
 *   40ms p95 is exactly the reported "giật giật"). Sustained
 *   draw/triangle load over the preset's hard budget trims LOD/particles/
 *   vegetation/shadow distance first (budgetTrim, floor .55) even while
 *   vsync still hides the cost — that headroom is what absorbs the next
 *   crowd/rain/heist spike instead of stuttering through it. The ceiling still only
 *   records the level that actually failed, so the skipped level may be
 *   re-entered once fps is stable; only the failed level is fenced 90s.
 *   Stepping up needs 10s above 95% of target (and a clean p95) and a 10s cooldown, and Auto
 *   never enters Cinematic on its own (explicit user choice). Flap guard:
 *   the level Auto just failed at becomes a ceiling it will not re-enter
 *   for 90s, so a borderline machine settles instead of oscillating
 *   Medium<->High (each swap reallocates shadow/composer targets).
 * - Target is cap-aware (autoTargetFps): min(cap, 90), unlimited 60.
 *   A stable capped 30fps never triggers a downgrade spiral, and a
 *   stable 70fps under a 90/144 cap now rescues toward the cap instead
 *   of upgrading to Ultra (qa8h-r10). Upgrades need headroom proof,
 *   not just fps over 95% of target: cap-bound fps (>=97% of a >=60
 *   cap, or ~60 uncapped where vsync may hide headroom) may probe up
 *   under the ceiling fence, and fps >=130% of target is proven
 *   headroom; in between (70fps uncapped, 100fps under cap 144) the
 *   headroom is known to be thin, so Auto holds instead of spending
 *   smoothness on graphics. Caps under 60 never upgrade (the user
 *   capped for battery/heat; a capped rate proves no headroom).
 *   Rescue stays far faster than upgrade at every cap: 0.25-0.6s of
 *   evidence down vs 4-10s up plus cooldown.
 * - At Potato with fps still low, Auto trims render scale in 15% steps
 *   (dynamic resolution, floor 60%) before giving up; recovery restores the
 *   trim before stepping back up. Hidden tab / frame spikes reset timers.
 * - CPU-bound overshoot guard (qa8h-r12): a preset step only buys fps
 *   when the GPU is the bottleneck. A stable CPU-bound 70fps under a
 *   144 cap (target 90) used to walk Medium->Potato+scale-trim chasing
 *   a target no preset could reach, destroying quality for zero gain;
 *   oscillating 49/61fps drifted down the same way. Every fps-driven
 *   downgrade is now a probe: after the post-step grace, the trough
 *   fps (0.5s block minimum, so oscillation phases compare like for
 *   like) is measured against the fps that triggered the step. A step
 *   that reaches the dead band, or gains >=max(3fps,5%) cumulatively,
 *   is responsive and rescue continues exactly as before. Two steps
 *   with no material gain prove the bottleneck is elsewhere: Auto
 *   restores the level/trim it started from (same fps, best quality)
 *   and fences further fps downgrades until fps worsens materially
 *   (one-step re-probe), recovers sustained, or 180s pass. Sustained
 *   recovery must include the stutter evidence: at 58fps with p95
 *   45ms the fps alone read "recovered" (>=95% of target), so the
 *   fence released every 30s and Auto re-ran the whole
 *   downgrade/probe/restore cycle forever (57 applyQuality reallocs
 *   per 600s sim, vòng10 trace) although the p95 that triggered the
 *   chain never changed. While stutter persists at or below the
 *   fenced p95 only the 180s expiry re-probes (one step); a p95
 *   materially worse than the fenced one is changed conditions and
 *   releases like a recovery. Below
 *   30fps the guard never applies — that is a genuine emergency and
 *   rescue to Potato+trim proceeds unconditionally.
 * - Budget-floor escape (vòng8): fixed draw/triangle load over the
 *   Potato budget (untrimmable core geometry) pinned recovery forever
 *   at Potato+budgetTrim x0.55 — loadClear is judged against the
 *   CURRENT preset, so highTime never accumulated even at a sustained
 *   60fps, although the same load fits VeryLow/Low/Medium budgets.
 *   Restoring trim at Potato first would just re-trim (load still
 *   >115% of Potato) and fence, cycling. Instead, sustained headroom
 *   at the trim floor steps the PRESET up one level at a time keeping
 *   the trim (10s evidence + 6s cooldown per level, ceiling fence
 *   still blocks re-entering a failed level), until the load fits the
 *   current budget and normal trim restore takes over. The chain only
 *   starts at Potato (a Medium pinned over budget still settles
 *   trimmed, per the hysteresis design) and any fps downgrade, budget
 *   re-trim or load-clear ends it, so a level that genuinely cannot
 *   hold fps settles instead of oscillating. The same gate covers
 *   Potato load inside the 100-115% band with trim untouched, which
 *   likewise could never step up. Load over even the Ultra budget
 *   settles at Ultra+trim rather than restoring trim into re-trim.
 */
export class QualityManager {
  mode:QualityName='auto'; level:PresetName='medium';
  // Level Auto itself last settled at (seed / earned in-session).
  // Returning to Auto restores THIS, not the manual preset just left:
  // Medium settled -> manual Potato (compare) -> Auto used to stay
  // Potato for ~1min of 10s-evidence steps and Game persisted
  // autoLevel='potato' for the next launch; Low settled on a weak
  // machine -> manual High -> Auto ran High. Capped at High when
  // seeded from outside; an Ultra earned by Auto in-session is kept.
  private autoLevel:PresetName='medium';
  private custom:QualitySettings={...QUALITY.high};
  private warmup=.35;
  private lowTime=0; private severeTime=0; private highTime=0; private cooldown=0;
  private budgetTime=0; private budgetTrim=1;
  private scaleTrim=1; private cached:QualitySettings|null=null;
  private ceilingIdx=Infinity; private ceilingAge=Infinity;
  // Trim fences (qa8h-r8 sim): restoring budgetTrim/scaleTrim into a
  // scene whose load scales with the trim re-failed within seconds,
  // forever — 27 budget-trim and 50 scale-trim applyQuality cycles
  // per 180s, each reallocating render/shadow targets (a periodic
  // hitch on exactly the weak machine Auto protects). Like the level
  // ceiling, a restore that re-fails within 20s fences that trim at
  // its pre-restore value for 90s; a restore that survives is free.
  private clock=0;
  private budgetFence=1; private budgetFenceAge=Infinity;
  private scaleFence=1; private scaleFenceAge=Infinity;
  private pendingBudget:{from:number,at:number}|null=null;
  private pendingScale:{from:number,at:number}|null=null;
  // Budget-floor escape chain (vòng8, see class doc): set by the
  // Potato->VeryLow escape step, cleared by load-clear, any fps
  // downgrade, a budget re-trim, restoreChain or a mode change.
  private budgetEscape=false;
  // CPU-bound overshoot guard (qa8h-r12, see class doc). `chain` is a
  // downgrade sequence being probed for responsiveness; `probe` is the
  // post-step measurement window of its latest step; `cpuFence` blocks
  // fps downgrades after a chain proved non-responsive. `reprobeOnce`
  // makes the first chain after a fence release a single-step probe
  // (two steps already proved the point at a higher fps).
  private chain:{originIdx:number,originTrim:number,originFps:number,
    steps:number,maxSteps:number,idleTime:number}|null=null;
  private probe:{baselineFps:number,baselineP95:number,wait:number,at:number,
    sampleTime:number,fpsSum:number,p95Sum:number,p95Time:number,
    blockTime:number,blockSum:number,trough:number,worsenedTime:number}|null=null;
  private cpuFence:{fps:number,p95:number,age:number,belowTime:number,aboveTime:number}|null=null;
  private reprobeOnce=false;
  lastChange=''; changes=0;
  private targetFps=60; // last autoTargetFps(fpsCap) seen, for state()
  constructor(mode:unknown='auto',custom?:unknown,savedLevel?:unknown){
    if(custom!==undefined)this.custom=sanitizeQualitySettings(custom);
    // Seed Auto from last session's settled level (validated, <= High).
    if(typeof savedLevel==='string'&&(QUALITY_ORDER as string[]).includes(savedLevel)
      &&QUALITY_ORDER.indexOf(savedLevel as PresetName)<=QUALITY_ORDER.indexOf('high'))
      this.level=savedLevel as PresetName;
    const m=isQualityName(mode)?mode:'auto';
    // No saved Auto level: a fixed preset at/below High is the level
    // Auto inherits (settled last session), Ultra/Cinematic clamp to
    // High, Auto/Custom keep the seed/Medium.
    this.autoLevel=QUALITY_ORDER.indexOf(this.level)<=QUALITY_ORDER.indexOf('high')
      &&(m==='auto'||m==='custom'||typeof savedLevel==='string')
      ?this.level
      :(m!=='auto'&&m!=='custom'
        &&QUALITY_ORDER.indexOf(m)<=QUALITY_ORDER.indexOf('high')?m:'high');
    this.setMode(m);
  }
  /** Scene transition (menu<->gameplay): evidence from the other scene
   *  must not downgrade/upgrade this one. Short warmup re-arms. */
  resetEvidence(){ this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0;
    this.cooldown=0; this.warmup=this.mode==='auto'?.35:0;
    this.pendingBudget=this.pendingScale=null;
    // A probe interrupted by pause/scene change restarts its window;
    // the chain and CPU fence survive (same machine, same bottleneck).
    if(this.probe){ this.probe.at=this.clock; this.probe.sampleTime=0;
      this.probe.fpsSum=0; this.probe.p95Sum=0; this.probe.p95Time=0;
      this.probe.blockTime=0; this.probe.blockSum=0;
      this.probe.trough=Infinity; this.probe.worsenedTime=0; } }
  get settings():QualitySettings{
    if(this.mode==='custom')return this.custom;
    if(this.scaleTrim===1&&this.budgetTrim===1)return QUALITY[this.level];
    if(!this.cached){const q=QUALITY[this.level],t=this.budgetTrim;
      this.cached={...q,scale:+(q.scale*this.scaleTrim).toFixed(3),
        lod:Math.max(60,Math.round(q.lod*t)),
        shadowDist:Math.max(30,Math.round(q.shadowDist*t)),
        particles:+(q.particles*t).toFixed(3),
        vegetation:+(q.vegetation*t).toFixed(3)};}
    return this.cached;
  }
  get budget(){return PERFORMANCE_BUDGETS[this.level];}
  get trimBudget(){return this.budgetTrim;}
  get customSettings(){return {...this.custom};}
  get trim(){return this.scaleTrim;}
  setMode(m:unknown){ const mode=isQualityName(m)?m:'auto'; this.mode=mode;
    if(mode!=='auto'&&mode!=='custom')this.level=mode;
    // Auto resumes at the level Auto itself settled at, never the
    // manual preset just left (see autoLevel): Cinematic -> Auto ran
    // AT Cinematic, Potato -> Auto stayed Potato, High -> Auto ran
    // High on a machine Auto had settled at Low.
    if(mode==='auto')this.level=this.autoLevel;
    if(mode!=='auto'){this.scaleTrim=1;this.budgetTrim=1;this.cached=null;}
    this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; this.cooldown=0; this.warmup=mode==='auto'?.35:0;
    this.ceilingIdx=Infinity; this.ceilingAge=Infinity;
    this.budgetFence=this.scaleFence=1; this.budgetFenceAge=this.scaleFenceAge=Infinity;
    this.pendingBudget=this.pendingScale=null;
    this.chain=this.probe=this.cpuFence=null; this.reprobeOnce=false;
    this.budgetEscape=false; }
  /** Switch to Custom with a validated partial/full settings object. */
  setCustom(partial:any){ this.custom=sanitizeQualitySettings({...this.custom,...(isPlainObj(partial)?partial:{})},this.custom);
    this.mode='custom'; this.scaleTrim=1; this.budgetTrim=1; this.cached=null;
    this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; this.cooldown=0; this.warmup=0;
    this.ceilingIdx=Infinity; this.ceilingAge=Infinity;
    this.budgetFence=this.scaleFence=1; this.budgetFenceAge=this.scaleFenceAge=Infinity;
    this.pendingBudget=this.pendingScale=null;
    this.chain=this.probe=this.cpuFence=null; this.reprobeOnce=false;
    this.budgetEscape=false;
    return this.customSettings; }
  /** Seed Custom from a preset (UI "start from High, then tweak"). */
  customFromPreset(name:PresetName){ return this.setCustom({...QUALITY[name]}); }
  // `levelFirst` (budget-floor escape): step the preset up KEEPING
  // both trims, skipping the usual trim-restore-first order — at
  // Potato with fixed over-budget load, restoring budgetTrim first
  // re-trims within the cooldown and fences, so recovery never
  // reaches the preset whose budget actually fits the load.
  private step(dir:1|-1,reason:string,steps=1,cooldown=dir<0?1.4:10,levelFirst=false){
    if(dir<0)this.budgetEscape=false; // fps failure ends the escape
    const startIdx=QUALITY_ORDER.indexOf(this.level);
    let moved=false;
    for(let s=0;s<steps;s++){
      if(dir<0&&this.level==='potato'&&this.scaleTrim>.76){
        if(this.pendingScale&&this.clock-this.pendingScale.at<20){
          this.scaleFence=this.pendingScale.from; this.scaleFenceAge=0; }
        this.pendingScale=null;
        this.scaleTrim=Math.max(.75,+(this.scaleTrim*.9).toFixed(3)); this.cached=null; moved=true; // sharpness floor
      }else if(dir>0&&!levelFirst&&this.budgetTrim<1&&this.budgetTrim<this.budgetFence-1e-9){
        const from=this.budgetTrim;
        this.budgetTrim=Math.min(1,this.budgetFence,+(this.budgetTrim/.85).toFixed(3));
        this.pendingBudget={from,at:this.clock}; this.cached=null; moved=true;
      }else if(dir>0&&!levelFirst&&this.scaleTrim<1&&this.scaleTrim<this.scaleFence-1e-9){
        const from=this.scaleTrim;
        this.scaleTrim=Math.min(1,this.scaleFence,+(this.scaleTrim/.85).toFixed(3));
        this.pendingScale={from,at:this.clock}; this.cached=null; moved=true;
      }else if(dir>0&&!levelFirst&&(this.budgetTrim<1||this.scaleTrim<1)){
        break; // trim restore is fenced: do not step the level up either
      }else{
        const idx=QUALITY_ORDER.indexOf(this.level); const next=QUALITY_ORDER[idx+dir];
        if(!next)break;
        if(dir<0){ // level failure right after a trim restore fences it
          if(this.pendingBudget&&this.clock-this.pendingBudget.at<20){
            this.budgetFence=this.pendingBudget.from; this.budgetFenceAge=0; }
          this.pendingBudget=this.pendingScale=null; }
        this.level=next; this.cached=null; moved=true;
      }
    }
    if(!moved)return false;
    // Ceiling only when a level actually failed. A scale-trim step at
    // Potato stays at Potato; fencing Potato itself blocked the
    // Potato->VeryLow recovery for the whole 90s ceiling window.
    if(dir<0&&QUALITY_ORDER.indexOf(this.level)<startIdx){
      // Fence only the FIRST (highest) level that failed in a collapse
      // sequence. Math.min stacked the ceiling down to VeryLow during
      // a Medium->Low->VeryLow->Potato collapse, which then blocked
      // even Potato->VeryLow recovery for the full 90s (qa8h-r4 sim:
      // clean 60fps, still Potato at 84s). A later, separate failure
      // (ceiling aged >5s) re-fences at its own level.
      this.ceilingIdx=(this.ceilingIdx!==Infinity&&this.ceilingAge<5)
        ?Math.max(this.ceilingIdx,startIdx):startIdx;
      this.ceilingAge=0;
    }
    this.lowTime=this.severeTime=this.highTime=0;
    // Post-step grace: applying a preset reallocates shadow/composer
    // targets and recompiles program variants, so the next frame(s)
    // hitch BY CONSTRUCTION. Game also resets the profiler on a step,
    // so that single hitch frame reads as ~5fps on a near-empty window
    // and the critical bypass dropped two more levels (measured:
    // Medium->Low, one 200ms hitch, ->Potato). Ignore evidence for
    // 0.45s after any step; a genuine collapse still rescues right
    // after (grace + 0.25s severe), just not on our own hitch.
    this.warmup=Math.max(this.warmup,.45);
    this.cooldown=cooldown; this.changes++;
    if(this.mode==='auto')this.autoLevel=this.level;
    this.lastChange=`${reason} -> ${this.level}${this.scaleTrim<1?' x'+this.scaleTrim:''}${this.budgetTrim<1?' budget x'+this.budgetTrim:''}`;
    return true;
  }
  /** Restore the level/trim a non-responsive chain started from and
   *  fence fps downgrades at the measured fps (qa8h-r12). The ceiling
   *  fence stays: the restored level is held, not upgraded past. */
  private restoreChain(postFps:number,postP95=0){
    const chain=this.chain!;
    this.level=QUALITY_ORDER[chain.originIdx];
    this.scaleTrim=chain.originTrim; this.cached=null;
    this.pendingScale=null;
    this.autoLevel=this.level;
    this.cpuFence={fps:postFps,p95:postP95,age:0,belowTime:0,aboveTime:0};
    this.chain=this.probe=null; this.budgetEscape=false;
    this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0;
    this.warmup=Math.max(this.warmup,.45); this.cooldown=2; this.changes++;
    this.lastChange=`downgrade non-responsive (${Math.round(chain.originFps)}->${Math.round(postFps)}fps, CPU-bound) -> restored ${this.level}${this.scaleTrim<1?' x'+this.scaleTrim:''}`;
    return true;
  }
  /** One fps-driven downgrade, probed for responsiveness. `wait` is
   *  the measurement window: severe/critical keep the 1s rescue pace,
   *  low-only steps wait 2.4s so an oscillating trace's trough is
   *  sampled like-for-like instead of phase luck deciding. Below
   *  the emergency rate is no-probe/no-fence rescue. That rate is
   *  target-relative (r32): the old absolute 30fps meant a cap-30
   *  machine at 28fps (93% of its cap, p95 stutter) bypassed the
   *  CPU-bound probe on every step and walked Medium->Potato+scale
   *  trim at unchanged fps, while cap 45 fenced correctly. 58% of
   *  target capped at 30 keeps target>=52 behaviour identical. */
  private emergencyFps(target:number){return Math.min(30,target*.58);}
  private rescueStep(reason:string,steps:number,cooldown:number,
                     fps:number,p95:number,wait:number,target:number){
    if(fps<this.emergencyFps(target)){ this.chain=this.probe=this.cpuFence=null; this.reprobeOnce=false;
      return this.step(-1,reason,steps,cooldown); }
    if(this.cpuFence){ this.lowTime=this.severeTime=0; return false; }
    // A chain left over from an earlier episode whose fps has since
    // dropped materially is stale evidence: re-origin at this level.
    if(this.chain&&fps<=this.chain.originFps-Math.max(6,this.chain.originFps*.12))
      this.chain=null;
    if(!this.chain)this.chain={originIdx:QUALITY_ORDER.indexOf(this.level),
      originTrim:this.scaleTrim,originFps:fps,steps:0,
      maxSteps:this.reprobeOnce?1:2,idleTime:0};
    this.reprobeOnce=false;
    if(!this.step(-1,reason,steps,cooldown)){
      // Nowhere left to step (Potato at trim floor) after a probed
      // step bought nothing: that is non-responsive too.
      return this.chain.steps>0?this.restoreChain(fps,p95)
        :(this.chain=null,false);
    }
    this.chain.steps+=steps; this.chain.idleTime=0;
    this.probe={baselineFps:fps,baselineP95:p95,wait,at:this.clock,
      sampleTime:0,fpsSum:0,p95Sum:0,p95Time:0,blockTime:0,blockSum:0,
      trough:Infinity,worsenedTime:0};
    return true;
  }
  /** Evaluate a finished probe window. Returns true only when it
   *  restored the chain origin (settings changed); false means the
   *  caller continues with normal decisions this frame. */
  private evaluateProbe(target:number){
    const probe=this.probe!,chain=this.chain!;
    const avg=probe.sampleTime>0?probe.fpsSum/probe.sampleTime:probe.baselineFps;
    let trough=probe.trough;
    if(probe.blockTime>=.25)trough=Math.min(trough,probe.blockSum/probe.blockTime);
    if(!Number.isFinite(trough))trough=avg;
    const postP95=probe.p95Time>0?probe.p95Sum/probe.p95Time:0;
    this.cooldown=0;
    // Settled in the dead band (trough, not phase-lucky average) or
    // the stutter that triggered the step is gone: rescue worked. A
    // stutter-triggered step does not succeed on fps alone — avg fps
    // was already in the dead band while p95 kept firing severe.
    // p95Resolved requires a stutter baseline: a healthy p95 that was
    // never stutter (steady CPU-bound 45fps, p95 22ms) used to count
    // as "resolved" on every probe, clearing the chain each step so
    // the two-step restore never fired and Auto walked Medium->Potato
    // +scale-trim at unchanged fps in production, where Game always
    // feeds profiler.p95 (the r12 tests fed no p95, so they passed).
    const stutterTrigger=probe.baselineP95>(1000/target)*2.2;
    const p95Resolved=stutterTrigger&&postP95>0
      &&(postP95<=(1000/target)*2.2||postP95<=probe.baselineP95*.8);
    // A step triggered from INSIDE the dead band (budget-floor
    // rescue at fps 94% of a cap-30 target, r32) cannot succeed by
    // merely staying in that band: trough>=82% was already true
    // before the step, so the chain cleared every time and Auto
    // walked Medium->Potato at unchanged fps under fixed draw load.
    // It must clear its own trigger (>=95% of target) or gain
    // materially below; fps-triggered steps keep the dead-band bar.
    const fpsSuccess=!stutterTrigger&&(probe.baselineFps>=target*.82
      ?trough>=target*.95:trough>=target*.82);
    if(fpsSuccess||p95Resolved){
      this.chain=this.probe=null; return false; }
    // Conditions worsened under the step (heavier scene, not a
    // non-responsive preset): keep rescuing from here, fresh chain.
    if(avg<=chain.originFps-Math.max(6,chain.originFps*.12)
      &&avg<probe.baselineFps-2){ this.chain=this.probe=null; return false; }
    // Responsive but still below the dead band: re-origin the chain
    // here so the next step is judged on its own gain.
    if(trough-chain.originFps>=Math.max(3,chain.originFps*.05)
      ||(probe.baselineP95>0&&postP95>0&&postP95<=probe.baselineP95*.85)){
      this.chain={originIdx:QUALITY_ORDER.indexOf(this.level),
        originTrim:this.scaleTrim,originFps:trough,steps:0,maxSteps:2,idleTime:0};
      this.probe=null; return false;
    }
    if(chain.steps>=chain.maxSteps)return this.restoreChain(trough,postP95);
    this.probe=null; // one more probe step allowed
    return false;
  }
  /**
   * Feed one rendered frame. Returns true when settings changed and the
   * caller must re-apply them. `fps` should be a smoothed rate (Profiler),
   * `fpsCap` the active cap (0 = unlimited).
   */
  update(dt:number,fps:number,visible=true,fpsCap=0,load:FrameLoad=EMPTY_FRAME_LOAD){
    if(this.mode!=='auto')return false;
    // A null/garbage load (JS caller, future wiring) threw on the
    // first load.* read and killed the frame loop's quality step;
    // no load evidence is the safe reading, same as omitted.
    if(!load||typeof load!=='object')load=EMPTY_FRAME_LOAD;
    // Discontinuity, not evidence: a single frame over 2.5s is a
    // hidden tab / OS sleep / debugger pause (rAF simply did not run;
    // Game resets its own timestamp on visibilitychange, but sleep
    // and long stalls reach here raw). Counting it as .25s at the
    // stale pre-gap fps downgraded on the return frame alone
    // (lowTime .55 + gap = step + 90s ceiling fence; fps<24 in that
    // one frame = critical two-level drop), and pre-gap highTime
    // upgraded into a realloc hitch right after tab return. Evidence
    // restarts with warmup, like a scene transition. Sustained
    // sub-1fps gameplay (dt~1s/frame) still counts capped evidence
    // below — only the multi-second absence is excluded.
    if(Number.isFinite(dt)&&dt>2.5){ this.resetEvidence(); return false; }
    if(!visible){ this.resetEvidence(); return false; }
    if(!Number.isFinite(fps)||fps<=0){
      this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; return false; }
    // One bad timestamp must not wipe accumulated evidence; a frame
    // over 1s (machine under 1fps in a heavy area) must still count
    // as capped evidence — the old dt>1 reset meant Auto NEVER
    // rescued exactly the weakest machines, warmup included.
    if(!Number.isFinite(dt)||dt<=0)return false;
    dt=Math.min(dt,.25);
    this.clock+=dt;
    this.ceilingAge+=dt;
    if(this.ceilingAge>90){ this.ceilingIdx=Infinity; this.ceilingAge=Infinity; }
    this.budgetFenceAge+=dt; this.scaleFenceAge+=dt;
    if(this.budgetFenceAge>90){ this.budgetFence=1; this.budgetFenceAge=Infinity; }
    if(this.scaleFenceAge>90){ this.scaleFence=1; this.scaleFenceAge=Infinity; }
    if(this.warmup>0){ this.warmup-=dt; this.cooldown=Math.max(0,this.cooldown-dt);
      this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; return false; }
    const target=autoTargetFps(fpsCap); this.targetFps=target;
    // Stutter evidence: p95 frame time far over the target frame budget
    // is severe even at a healthy average (uneven pacing reads as lag).
    const stutter=load.p95FrameMs!==undefined&&Number.isFinite(load.p95FrameMs)
      &&load.p95FrameMs>(1000/target)*2.2;
    // Stutter-only evidence (avg fps already back in/above the dead
    // band) accumulates at 1/5 rate (r46 burst trace): p95 reads a
    // 150-frame window, so after a transient burst ends the slow
    // frames stay in the window ~1.5s while fps has already
    // recovered (25fps/3s burst: fps 53 and rising, p95 still the
    // burst's 40ms) — full-rate severe fired a scale-trim on that
    // stale window, and the trim then cost a 4s-evidence restore
    // rung on the recovery ladder. Pacing-only rescue can afford
    // ~1.75s of sustained stutter to prove it is current, not
    // residue; fps below the dead band (avg suffering too) keeps
    // the full-rate 0.35s severe, and lowTime is fps evidence only
    // — stutter alone used to fill it and fire the 0.6s low step
    // at fps 53, defeating any severe-rate distinction.
    if(fps<target*.58){ this.severeTime+=dt; this.lowTime+=dt; }
    else if(stutter){
      this.severeTime+=dt*(fps>=target*.82?.2:1);
      if(fps<target*.82)this.lowTime+=dt; else this.lowTime=0; }
    else if(fps<target*.82){ this.lowTime+=dt; this.severeTime=0; }
    else { this.lowTime=0; this.severeTime=0; }
    // Hard-budget load: draw/triangle ceilings are leading indicators —
    // trim streaming/particles before the frame rate pays for them.
    const b=this.budget;
    const overLoad=(Number.isFinite(load.drawCalls)&&load.drawCalls!>b.drawCalls*1.15)
      ||(Number.isFinite(load.triangles)&&load.triangles!>b.triangles*1.15);
    if(overLoad)this.budgetTime+=dt; else this.budgetTime=0;
    // Upgrade evidence needs load hysteresis too: trim engages above
    // 115% of budget, so restoring trim / stepping up requires load
    // back at <=100%. Without the band, a scene pinned over budget at
    // a vsync-hidden 60fps oscillated trim .55<->.647 every ~11s
    // forever (measured 19 changes/90s: LOD pop + applyQuality churn).
    // Non-finite load = no evidence, not "over budget forever"
    // (NaN<=budget is false, which silently blocked every upgrade).
    const loadClear=(load.drawCalls===undefined||!Number.isFinite(load.drawCalls)||load.drawCalls<=b.drawCalls)
      &&(load.triangles===undefined||!Number.isFinite(load.triangles)||load.triangles<=b.triangles);
    // Budget-floor escape (vòng8, see class doc). Eligibility is
    // recomputed from the live load every frame; the chain flag only
    // remembers that this climb started at Potato, so intermediate
    // presets whose budget the fixed load still exceeds keep
    // climbing on sustained fps instead of re-sticking at trim floor,
    // while a Medium that was never Potato still settles trimmed.
    // Load-clear hands recovery back to the normal trim restore and
    // ends the chain, so a later over-budget scene at a higher preset
    // cannot resume a stale escape. The ceiling fence still blocks
    // stepping into a level that recently failed fps.
    if(loadClear||this.budgetTrim>=1)this.budgetEscape=false;
    const levelIdx=QUALITY_IDX[this.level]??-1; // garbage level = indexOf's -1
    const ultraIdx=5;
    const nextBudget=levelIdx<ultraIdx
      ?PERFORMANCE_BUDGETS[QUALITY_ORDER[levelIdx+1]]:null;
    const loadFitsNext=!!nextBudget
      &&(load.drawCalls===undefined||!Number.isFinite(load.drawCalls)||load.drawCalls<=nextBudget.drawCalls)
      &&(load.triangles===undefined||!Number.isFinite(load.triangles)||load.triangles<=nextBudget.triangles);
    const escapeStep=!loadClear&&levelIdx<ultraIdx
      &&levelIdx+1<this.ceilingIdx&&this.budgetTrim<=.56
      &&(this.level==='potato'||this.budgetEscape);
    // Potato load pinned in the 100-115% hysteresis band (trim never
    // engaged, loadClear never true) could likewise never step up,
    // although it fits the next preset's budget outright. Trim state
    // no longer gates the band step (r46): a burst that already
    // scale/budget-trimmed Potato (x0.9 / x0.85) was excluded, so
    // recovery had to trim budget all the way to the .55 floor,
    // escape, then restore every rung — 15 changes/~53s to Low
    // after a 3s burst at a sustained 60fps. The step keeps both
    // trims (levelFirst) and restores them at VeryLow, where the
    // load is inside budget; the ceiling fence still blocks
    // re-entering a level that recently failed fps, and a band
    // probe that fails re-fences VeryLow for 90s, so a
    // Potato-only machine probes at most once per fence window.
    const bandStep=!loadClear&&loadFitsNext&&this.level==='potato'
      &&levelIdx+1<this.ceilingIdx;
    // While Potato holds target fps and the load fits the next
    // preset's budget, budget-trimming Potato is pure churn (r46):
    // it only manufactures the trim ladder the escape/band step
    // then has to restore rung by rung. The Potato budget is
    // simply the wrong scale for this scene; fps at target is the
    // headroom proof, and if fps falls the trim evidence restarts
    // from zero (budgetTime does not accumulate while suppressed,
    // so a one-frame dip below 95% cannot fire a pre-loaded trim).
    // Stutter keeps the trim armed: pacing is already suffering.
    const bandHold=this.level==='potato'&&loadFitsNext
      &&fps>target*.95&&!stutter;
    if(bandHold)this.budgetTime=0;
    // Headroom proof for upgrades (qa8h-r10 sim): fps merely over 95%
    // of target spent smoothness the machine had not proven it could
    // spare — stable 70fps (cap 90/144/unlimited) and 100fps under
    // cap 144 both walked Medium->Ultra. Now upgrade evidence needs
    // one of: cap-bound fps (>=97% of a >=60 cap: headroom may hide
    // behind the cap, probe under the ceiling fence), uncapped fps
    // within 5% of the 60 target (vsync may hide headroom, same
    // probe), or fps >=130% of target (proven headroom that survives
    // a preset step's cost). Between 105% and 130% uncapped / below
    // the cap, headroom is measured and thin: hold. Caps under 60
    // never upgrade. Trim restores share the gate: they cost the
    // same smoothness a preset step does.
    const capValid=Number.isFinite(fpsCap)&&fpsCap>0;
    const headroom=capValid
      ?fpsCap>=60&&(fps>=fpsCap*.97||fps>=target*1.3)
      :fps<=target*1.05||fps>=target*1.3;
    // Trim restore at a low cap (r32): caps under 60 never step the
    // PRESET up (battery/heat choice, cap-bound fps proves no
    // headroom), but budget/scale trim shared that gate, so a cap
    // 30/45 player who crossed one heavy district kept LOD/
    // particles/vegetation trimmed x0.55 forever — 120s of light
    // cap-bound frames restored nothing, where cap 60 recovered in
    // ~11s. Restoring trim only returns to the preset the user is
    // already running, and cap-bound fps (>95% of target; pacer
    // quantization puts cap 30 on 144Hz at ~28.8fps) with load back
    // inside budget is proof enough for that. The step-up branch
    // below still refuses a preset step at a low cap.
    const lowCap=capValid&&fpsCap<60;
    const trimRestore=lowCap&&loadClear
      &&(this.budgetTrim<1||this.scaleTrim<1);
    if(!stutter&&fps>target*.95
      &&(trimRestore||(headroom&&(loadClear||escapeStep||bandStep))))
      this.highTime+=dt; else this.highTime=0;
    const p95=load.p95FrameMs!==undefined&&Number.isFinite(load.p95FrameMs)
      ?load.p95FrameMs:0;
    // CPU fence release (qa8h-r12): emergency fps, sustained recovery
    // (conditions changed), material worsening or 180s expiry (both
    // re-probe with a single step). While fenced, rescueStep refuses
    // fps downgrades; budget trim and headroom upgrades still run.
    // Recovery is fps AND frame pacing (vòng10): fps>=95% of target
    // with the same stutter p95 that fenced is not recovery — it
    // released every 30s into another downgrade/restore cycle. A p95
    // >25% worse than the fenced one is changed conditions, so the
    // recovery clock runs and the new condition gets its own probe.
    if(this.cpuFence){
      const fence=this.cpuFence; fence.age+=dt;
      if(fps<this.emergencyFps(target)){ this.cpuFence=this.chain=this.probe=null; this.reprobeOnce=false; }
      else{
        const pacingRecovered=!stutter
          ||(fence.p95>0&&p95>fence.p95*1.25);
        fence.aboveTime=fps>=target*.95&&pacingRecovered
          ?fence.aboveTime+dt:0;
        fence.belowTime=fps<fence.fps-Math.max(6,fence.fps*.12)
          ?fence.belowTime+dt:0;
        if(fence.aboveTime>=30){ this.cpuFence=null; this.reprobeOnce=false; }
        else if(fence.belowTime>=.6||fence.age>180){
          this.cpuFence=null; this.reprobeOnce=true; }
      }
    }
    // A probed chain that settled in the dead band for 20s is done;
    // shorter excursions (oscillation high phases) keep the chain so
    // the next trough is judged against the same origin.
    if(this.chain&&!this.probe){
      this.chain.idleTime=fps>=target*.82?this.chain.idleTime+dt:0;
      if(this.chain.idleTime>=20)this.chain=null;
    }
    // Probe window: sample post-grace fps/p95, suppress further
    // downgrades until evaluated (emergency fps excepted). Evidence
    // timers above keep accumulating, so a responsive verdict steps
    // again immediately and a restore verdict fences instead.
    if(this.probe){
      if(fps<this.emergencyFps(target)){ this.probe=this.chain=this.cpuFence=null; this.reprobeOnce=false; }
      else{
        const probe=this.probe;
        probe.sampleTime+=dt; probe.fpsSum+=fps*dt;
        probe.blockTime+=dt; probe.blockSum+=fps*dt;
        if(probe.blockTime>=.5){
          probe.trough=Math.min(probe.trough,probe.blockSum/probe.blockTime);
          probe.blockTime=0; probe.blockSum=0;
        }
        if(p95>0){ probe.p95Sum+=p95*dt; probe.p95Time+=dt; }
        probe.worsenedTime=fps<=probe.baselineFps
          -Math.max(10,probe.baselineFps*.2)?probe.worsenedTime+dt:0;
        if(this.clock-probe.at>=probe.wait||probe.worsenedTime>=.35){
          if(this.evaluateProbe(target))return true;
        }else{
          this.cooldown=Math.max(0,this.cooldown-dt);
          return false;
        }
      }
    }
    if(this.cooldown>0){
      this.cooldown-=dt;
      // Cooldown prevents flapping, not rescue: critical fps still drops.
      if(fps<target*.4&&this.severeTime>=.25)
        return this.rescueStep(`fps ${Math.round(fps)} < ${Math.round(target*.4)} critical`,2,1.0,fps,p95,1.0,target);
      return false;
    }
    if(fps<target*.4&&this.severeTime>=.25)
      return this.rescueStep(`fps ${Math.round(fps)} < ${Math.round(target*.4)} critical`,2,1.0,fps,p95,1.0,target);
    if(this.severeTime>=.35)return this.rescueStep(stutter&&fps>=target*.58
      ?`p95 ${load.p95FrameMs!.toFixed(0)}ms stutter at ${Math.round(fps)}fps severe`
      :`fps ${Math.round(fps)} < ${Math.round(target*.58)} severe`,1,1.0,fps,p95,1.0,target);
    if(this.lowTime>=.6)return this.rescueStep(`fps ${Math.round(fps)} < ${Math.round(target*.82)} for 0.6s`,1,1.4,fps,p95,2.4,target);
    // Potato + load-fits-next budget trim needs 1.8s, not 0.6s
    // (r46): during a burst recovery ramp fps crosses the dead
    // band at ~53fps with budgetTime already full from the burst
    // itself, so one trim rung fired at fps 54 — seconds before
    // bandHold (fps>95%) would have suppressed it — and that rung
    // then cost a restore step on the ladder. Sustained low fps
    // at Potato still trims, just on evidence that outlasts a
    // recovery ramp; other presets keep the 0.6s leading trim.
    if(this.budgetTime>=(this.level==='potato'&&loadFitsNext?1.8:.6)
      &&this.budgetTrim>.56){
      if(this.pendingBudget&&this.clock-this.pendingBudget.at<20){
        this.budgetFence=this.pendingBudget.from; this.budgetFenceAge=0; }
      this.pendingBudget=null; this.budgetEscape=false;
      this.budgetTrim=Math.max(.55,+(this.budgetTrim*.85).toFixed(3));
      this.cached=null; this.budgetTime=0; this.cooldown=1.0; this.changes++;
      this.warmup=Math.max(this.warmup,.45); // same post-apply hitch grace as step()
      this.lastChange=`over budget draw ${Math.round(load.drawCalls||0)}/${b.drawCalls} tri ${Math.round(load.triangles||0)}/${b.triangles} -> ${this.level} budget x${this.budgetTrim}`;
      return true;
    }
    if(this.budgetTime>=.6&&this.budgetTrim<=.56&&fps<target*.95)
      return this.rescueStep(`over budget at trim floor, fps ${Math.round(fps)}`,
        1,1.4,fps,p95,fps<target*.58?1.0:2.4,target);
    const idx=QUALITY_IDX[this.level]??-1;
    const blockedByCeiling=this.scaleTrim>=1&&this.budgetTrim>=1&&idx+1>=this.ceilingIdx;
    // Recovery hysteresis (qa8h-r4 sim): down-steps land in 0.6-1.4s
    // but every up-step cost 10s evidence + 10s cooldown, so leaving
    // a heavy district left the game at Potato/blurry scale for
    // 60-110s of clean 60fps. Restoring sharpness (scaleTrim) is
    // fps-guarded (>95% target) and realloc-only, so 4s evidence is
    // enough; budgetTrim (LOD pop risk if load re-crosses 115%)
    // keeps 7s; a preset step-up (shadow/composer realloc, ceiling
    // flap risk) keeps the full 10s. Down thresholds unchanged:
    // 49.2fps down / 57fps up dead band at 60 target.
    const upEvidence=this.scaleTrim<1?4:this.budgetTrim<1?7:10;
    // An escape/band step moves the preset itself, so it pays the
    // full preset evidence (10s) and cooldown (6s), not the cheaper
    // trim-restore rates — each level is a fresh fps probe.
    const evidenceNeeded=(escapeStep||bandStep)?Math.max(upEvidence,10):upEvidence;
    if(this.highTime>=evidenceNeeded&&!blockedByCeiling
      &&(!lowCap||(loadClear&&(this.budgetTrim<1||this.scaleTrim<1)))
      &&(this.budgetTrim<1||this.scaleTrim<1||idx<5)){
      // levelFirst for band too (r46): with a trim engaged, the
      // plain step would restore one trim rung at Potato instead
      // of stepping to the preset whose budget fits the load.
      const moved=this.step(1,`fps ${Math.round(fps)} stable ${evidenceNeeded}s (target ${target})${escapeStep&&!lowCap?' budget-floor escape':bandStep&&!lowCap?' budget-band recovery':''}`,1,(escapeStep||bandStep)&&!lowCap?6:this.scaleTrim<1?4:6,(escapeStep||bandStep)&&!lowCap);
      // Headroom proof changed the conditions the CPU fence measured.
      if(moved){ this.cpuFence=this.chain=null; this.reprobeOnce=false;
        if(escapeStep)this.budgetEscape=true; }
      return moved;
    }
    return false;
  }
  state(){return {mode:this.mode,level:this.level,targetFps:this.targetFps,scaleTrim:this.scaleTrim,budgetTrim:this.budgetTrim,budget:{...this.budget},changes:this.changes,
    // Display rounding via Math.round (r57): state() runs on the
    // 240ms UI tick and five +toFixed(1) string round-trips were
    // ~1us of it; values differ from toFixed only on exact ties.
    lastChange:this.lastChange,cooldown:Math.round(Math.max(0,this.cooldown)*10)/10,
    lowTime:Math.round(this.lowTime*10)/10,highTime:Math.round(this.highTime*10)/10,
    warmup:Math.round(Math.max(0,this.warmup)*10)/10,
    ceiling:this.ceilingIdx===Infinity?null:QUALITY_ORDER[this.ceilingIdx],
    ceilingAgeSec:this.ceilingAge===Infinity?null:Math.round(this.ceilingAge*10)/10,
    budgetFence:this.budgetFence<1?this.budgetFence:null,
    scaleFence:this.scaleFence<1?this.scaleFence:null,
    budgetEscape:this.budgetEscape,
    cpuBound:this.cpuFence?{fps:Math.round(this.cpuFence.fps),
      p95Ms:this.cpuFence.p95?Math.round(this.cpuFence.p95):null,
      ageSec:Math.round(this.cpuFence.age*10)/10}:null,
    probing:!!this.probe};}
}
/**
 * Frame profiler: fixed-size ring buffer (no per-frame allocation, no
 * Array.shift), EMA sim/render times, GPU resource counts fed by the
 * renderer, JS heap (Chromium performance.memory; null elsewhere) and
 * network throughput computed from cumulative counters over >=0.5s windows.
 * Percentiles are a top-k selection over the ring (no allocation, no
 * sort), cached for 200ms; p95 is read per frame by Auto quality.
 */
export class Profiler {
  private static CAP=360;
  private ring=new Float32Array(Profiler.CAP); private head=0; private count=0; private sum=0;
  private recentSum=0; private recentCount=0; private spikeCount=0;
  drawCalls=0; triangles=0; private drawEma=0; private triEma=0;
  networkBytes=0; networkMessages=0; networkInBytes=0; networkOutBytes=0;
  private netRateKBps=0; private netWindow:{at:number|null,bytes:number}={at:null,bytes:0};
  simMs=0; renderMs=0; private simEma=0; private renderEma=0;
  geometries=0; textures=0; programs=0;
  private pctCache:{low1:number;low01:number;p95:number;p99:number;worst:number}|null=null;
  // Frame-age gate (r58): percentiles() is read per rendered frame
  // (p95 for Auto) and its 200ms cache check paid a performance.now()
  // (~60ns, the whole cache-hit cost) every frame. Accumulated
  // capped frame time is the same 200ms cadence while rendering;
  // paused reads return the cache, whose values a wall-clock
  // recompute would reproduce identically from the unchanged ring.
  private pctAge=0; private fpsCache=0;
  private pctTop=new Float32Array(8); // top-k scratch, see percentiles()
  frame(dt:number){ if(!Number.isFinite(dt)||dt<=0)return;
    // Multi-second gap = tab hidden / sleep / debugger, not a frame:
    // recording it (capped 100ms) plus keeping the pre-gap ring made
    // fps/p95 on tab return describe the scene BEFORE the absence,
    // and Auto judged fresh frames against that stale window. Reset
    // so the rate rebuilds from post-gap samples only (fps reads 0 =
    // no evidence until then). Sustained slow frames (dt<=2.5s)
    // still record capped, as before.
    if(dt>2.5){ this.reset(); return; }
    // Cap the recorded frame at 100ms (the fixed-timestep clamp).
    // The old 500ms cap still poisoned the 90-frame fps window: ONE
    // 600ms hitch (GC/shader compile) held fps at ~45 for ~1.5s of
    // clean 60fps frames, and Auto downgraded Medium->Low and fenced
    // Medium for 90s over a single transient (qa8h-r8 sim). At 100ms
    // one hitch reads ~57fps — no evidence — while a sustained
    // sub-10fps device still reads <=10fps, deep in severe territory.
    // (Benchmark keeps raw frame times; this window is HUD + Auto.)
    dt=Math.min(dt,.1);
    if(dt>.033)this.spikeCount++;
    if(this.count===Profiler.CAP){
      const evicted=this.ring[this.head];
      this.sum-=evicted; if(evicted>.033)this.spikeCount--;
    } else this.count++;
    // Rolling last-90 sum maintained incrementally: fps is read every
    // frame by Auto quality, so it must be O(1), not a 90-loop. 90 frames
    // (~1.5s at 60fps) reacts fast enough for sub-second downgrades while
    // still smoothing single-frame noise; Game also resets the profiler
    // on every Auto step so stale slow frames cannot overshoot the drop.
    if(this.recentCount===90)
      // Conditional wrap instead of %CAP (r46): frame() runs every
      // rendered frame; head-90 is in [-90,CAP) so one add suffices.
      this.recentSum-=this.ring[this.head>=90?this.head-90:this.head+Profiler.CAP-90];
    else this.recentCount++;
    this.ring[this.head]=dt; this.sum+=dt; this.recentSum+=dt;
    this.pctAge+=dt;
    // fps cached here (r58): the getter divided on every read
    // (Auto + HUD + state tick); recentCount/recentSum only move in
    // frame()/reset(), so the cached value is identical.
    this.fpsCache=this.recentCount&&this.recentSum>0
      ?this.recentCount/this.recentSum:0;
    this.head=(this.head+1)%Profiler.CAP; }
  reset(){ this.head=0;this.count=0;this.sum=0;this.recentSum=0;this.recentCount=0;this.spikeCount=0;this.pctCache=null;this.pctAge=0;this.fpsCache=0;
    // Draw/tri/timing evidence from the previous scene/preset must
    // not feed Auto's budget check or the HUD after a reset.
    this.drawCalls=0;this.triangles=0;this.drawEma=0;this.triEma=0;
    this.simMs=0;this.renderMs=0;this.simEma=0;this.renderEma=0;
    // Same stale-evidence rule for the GPU counts the HUD/benchmark
    // report read, and for the network rate window: a window left
    // open across a pause/entry diluted the next rate over the whole
    // paused span. Cumulative byte counters are session totals and
    // stay; only the rate re-arms.
    this.geometries=0;this.textures=0;this.programs=0;
    this.netRateKBps=0;this.netWindow.at=null;this.netWindow.bytes=this.networkBytes; }
  /** Recent rate: last <=90 frames (~1.5s at 60fps). The full 360-frame ring
   *  still feeds the 1%/0.1% lows, but as an Auto/HUD rate it lagged a whole
   *  quality step behind reality (old slow frames held the average down
   *  through the post-downgrade cooldown, causing overshoot to Potato). */
  get fps(){ return this.fpsCache; }
  get frameMs(){ return this.fps?1000/this.fps:0; }
  private percentiles(){
    if(this.pctCache&&this.pctAge<.2)return this.pctCache;
    const cache=this.pctCache??(this.pctCache=
      {low1:0,low01:0,p95:0,p99:0,worst:0});
    this.pctAge=0;
    if(!this.count){ cache.low1=cache.low01=cache.p95=cache.p99=cache.worst=0;
      return cache; }
    // Top-k selection, not two full sorts: the only order statistics
    // read are the slowest <=3 of 360 (1% low; 0.1% low and worst are
    // the single slowest) and the slowest <=8 of the recent window
    // (p95 index floor(150*.05)=7, p99 index 1). The old version
    // allocated two arrays and sorted 510 numbers every 200ms inside
    // the gameplay frame that reads p95 for Auto (~100-225us on this
    // VM, several x that on a weak CPU — a periodic spike paid by the
    // machine the profiler exists to protect). Values are identical
    // to the sorted version; frame() only stores dt>0, so 0 is a safe
    // sentinel for empty top slots. p95/p99 read the last ~150 frames
    // only: over the full 360 ring a finished transient burst kept
    // p95 at 50ms for ~5s of clean frames and downgraded for old
    // news. 1%/0.1% lows and worst keep the long window.
    let t0=0,t1=0,t2=0;
    for(let i=0;i<this.count;i++){ const v=this.ring[i];
      if(v>t0){t2=t1;t1=t0;t0=v;} else if(v>t1){t2=t1;t1=v;}
      else if(v>t2)t2=v; }
    const k1=Math.max(1,Math.floor(this.count*.01));
    const sum1=t0+(k1>1?t1:0)+(k1>2?t2:0);
    const rn=Math.min(this.count,150);
    const start=(this.head-rn+Profiler.CAP)%Profiler.CAP;
    const need=Math.min(rn,Math.floor(rn*.05)+1);
    const top=this.pctTop; top.fill(0);
    // Two physical segments instead of (start+i)%CAP per element
    // (r43): the modulo ran 150x per recompute inside the frame that
    // reads p95 for Auto; same elements, same order, same values
    // (single-pass variant measured 0.79x the forced recompute).
    const firstEnd=Math.min(Profiler.CAP,start+rn);
    for(let seg=0;seg<2;seg++){
      const from=seg===0?start:0;
      const to=seg===0?firstEnd:start+rn-Profiler.CAP;
      for(let i=from;i<to;i++){ const v=this.ring[i];
        if(v>top[need-1]){ let j=need-1;
          while(j>0&&top[j-1]<v){top[j]=top[j-1];j--;} top[j]=v; } }
      if(firstEnd===start+rn)break;
    }
    cache.low1=sum1>0?k1/sum1:0; cache.low01=t0>0?1/t0:0;
    cache.p95=top[Math.min(rn-1,Math.floor(rn*.05))]*1000;
    cache.p99=top[Math.min(rn-1,Math.floor(rn*.01))]*1000;
    cache.worst=t0*1000;
    return cache;
  }
  /** p95/p99 frame ms for Auto stutter evidence (0 until 30 samples so
   *  startup/shader-compile frames cannot trigger a downgrade). Percentiles
   *  are cached 200ms inside percentiles(), so reading per frame is cheap. */
  get p95(){ return this.count<30?0:this.percentiles().p95; }
  get p99(){ return this.count<30?0:this.percentiles().p99; }
  get low1(){ return this.count<20?this.fps:this.percentiles().low1; }
  get low01(){ return this.count<20?this.fps:this.percentiles().low01; }
  /** Record one rendered frame's CPU/GPU split (EMA, alpha .08). */
  setTimings(simMs:number,renderMs:number){
    if(!Number.isFinite(simMs)||simMs<0)simMs=0;
    if(!Number.isFinite(renderMs)||renderMs<0)renderMs=0;
    this.simMs=simMs; this.renderMs=renderMs;
    // EMA with fast recovery: the first render includes shader compiles
    // (seconds), and a plain .08 EMA would report that for minutes.
    // Inlined (r15): the ema closure allocated on every rendered frame.
    this.simEma=!this.simEma?simMs:this.simEma+(simMs-this.simEma)*(simMs<this.simEma/4?.5:.08);
    this.renderEma=!this.renderEma?renderMs:this.renderEma+(renderMs-this.renderEma)*(renderMs<this.renderEma/4?.5:.08); }
  setRenderStats(drawCalls:number,triangles:number,geometries=0,textures=0,programs=0){
    if(!Number.isFinite(drawCalls)||drawCalls<0)drawCalls=0;
    if(!Number.isFinite(triangles)||triangles<0)triangles=0;
    if(!Number.isFinite(geometries)||geometries<0)geometries=0;
    if(!Number.isFinite(textures)||textures<0)textures=0;
    if(!Number.isFinite(programs)||programs<0)programs=0;
    this.drawCalls=drawCalls; this.triangles=triangles;
    this.geometries=geometries; this.textures=textures; this.programs=programs;
    this.drawEma=this.drawEma?this.drawEma+(drawCalls-this.drawEma)*.08:drawCalls;
    this.triEma=this.triEma?this.triEma+(triangles-this.triEma)*.08:triangles; }
  /** Cumulative network counters in; throughput (KB/s) out. */
  setNetwork(inBytes:number,outBytes:number,messages:number,now=performance.now()){
    // One NaN counter poisoned every later rate/snapshot (the window
    // math never recovers from NaN bytes); ignore a garbage sample
    // and keep the last good counters.
    if(!Number.isFinite(inBytes)||!Number.isFinite(outBytes)
      ||!Number.isFinite(messages)||!Number.isFinite(now))return;
    this.networkInBytes=Math.max(0,inBytes); this.networkOutBytes=Math.max(0,outBytes);
    messages=Math.max(0,messages);
    // Total from the CLAMPED counters: raw sum let a negative counter
    // drive networkBytes/snapshot KB negative while in/out read 0.
    this.networkBytes=this.networkInBytes+this.networkOutBytes;
    this.networkMessages=messages;
    // at=null is the unarmed sentinel: at=0 doubled as a real timestamp,
    // so a first sample at t=0 re-armed on the next sample and the first
    // window's rate read 0. A backwards clock (now<at) likewise re-arms
    // instead of freezing the rate until time catches up.
    // Mutate the window in place: setNetwork runs per rendered frame
    // and the re-arm/rollover object literals were steady GC churn.
    if(this.netWindow.at===null||now<this.netWindow.at){
      this.netWindow.at=now;this.netWindow.bytes=this.networkBytes; return; }
    const dt=(now-this.netWindow.at)/1000;
    if(dt>=.5){ this.netRateKBps=Math.max(0,(this.networkBytes-this.netWindow.bytes)/1024/dt);
      this.netWindow.at=now;this.netWindow.bytes=this.networkBytes; } }
  net(bytes:number){ this.setNetwork(this.networkInBytes+bytes,this.networkOutBytes,this.networkMessages+1); }
  snapshot(){ const pct=this.percentiles(); const mem=(performance as any).memory;
    // One percentiles() + Math.round display rounding (r57):
    // snapshot runs inside Game.state() on the 240ms UI tick; the
    // old shape re-entered percentiles() twice more via low1/low01
    // (a performance.now() each) and paid eight +toFixed string
    // round-trips (~0.74us of the ~1.2-3us snapshot A/B). low1/low01
    // inline their getters' exact rule; rounding differs from
    // toFixed only on exact ties (<=.01 display units).
    const fps=this.fps;
    const r2=(v:number)=>Math.round(v*100)/100;
    return {fps:Math.round(fps),frameMs:r2(fps?1000/fps:0),frameSamples:this.count,
      low1:Math.round(this.count<20?fps:pct.low1),
      low01:Math.round(this.count<20?fps:pct.low01),
      p95FrameMs:r2(pct.p95),p99FrameMs:r2(pct.p99),worstFrameMs:r2(pct.worst),
      spikes33:this.spikeCount,
      drawCalls:this.drawCalls,avgDrawCalls:Math.round(this.drawEma),
      triangles:this.triangles,avgTriangles:Math.round(this.triEma),
      simMs:r2(this.simEma),renderMs:r2(this.renderEma),
      lastSimMs:r2(this.simMs),lastRenderMs:r2(this.renderMs),
      geometries:this.geometries,textures:this.textures,programs:this.programs,
      networkKB:Math.round(this.networkBytes/1024*10)/10,
      networkInKB:Math.round(this.networkInBytes/1024*10)/10,
      networkOutKB:Math.round(this.networkOutBytes/1024*10)/10,
      networkKBps:r2(this.netRateKBps),networkMessages:this.networkMessages,
      // Non-finite heap counters (partial performance.memory shim)
      // read as null, not NaN in the HUD/benchmark history.
      memoryMB:mem&&Number.isFinite(mem.usedJSHeapSize)
        ?Math.round(mem.usedJSHeapSize/1048576):null,
      heapLimitMB:mem&&Number.isFinite(mem.jsHeapSizeLimit)
        ?Math.round(mem.jsHeapSizeLimit/1048576):null}; }
}
export class AnimationStateMachine {
  state='idle'; time=0; private blend=0; previous='idle';
  set(next:string){ if(next!==this.state){this.previous=this.state;this.state=next;this.time=0;this.blend=0;} }
  /** Advance without the snapshot object (Character.update ignores it). */
  tick(dt:number){ if(!Number.isFinite(dt)||dt<0)dt=0;
    this.time+=dt;this.blend=Math.min(1,this.blend+dt*7);}
  update(dt:number){this.tick(dt);return {state:this.state,previous:this.previous,blend:this.blend,time:this.time};}
}
export function seededRandom(seed:number){ let a=seed>>>0; return ()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;}; }
