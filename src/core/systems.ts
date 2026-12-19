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
  on<K extends keyof T>(k:K, fn:(v:T[K])=>void){ if(!this.map.has(k as string)) this.map.set(k as string,new Set()); this.map.get(k as string)!.add(fn as any); return ()=>this.off(k,fn); }
  off<K extends keyof T>(k:K, fn:(v:T[K])=>void){ this.map.get(k as string)?.delete(fn as any); }
  emit<K extends keyof T>(k:K, v:T[K]){ const set=this.map.get(k as string); if(!set?.size)return;
    // Snapshot: a listener may unsubscribe (or subscribe) during dispatch.
    for(const fn of [...set])fn(v); }
  clear(){ this.map.clear(); }
}
export type EntityId = number;
export class ECS {
  private next=1; private comps=new Map<string,Map<EntityId,any>>(); private alive=new Set<EntityId>();
  create(){ const id=this.next++; this.alive.add(id); return id; }
  destroy(id:EntityId){ this.alive.delete(id); this.comps.forEach(m=>m.delete(id)); }
  set<T>(id:EntityId,name:string,v:T){ if(!this.comps.has(name))this.comps.set(name,new Map()); this.comps.get(name)!.set(id,v); return v; }
  get<T>(id:EntityId,name:string):T|undefined{ return this.comps.get(name)?.get(id); }
  has(id:EntityId,name:string){ return !!this.comps.get(name)?.has(id); }
  query(...names:string[]){ return this.queryInto([],...names); }
  /** Allocation-free query for hot loops: caller owns/reuses `out`. */
  queryInto(out:EntityId[],...names:string[]){ out.length=0;
    for(const id of this.alive){ let ok=true; for(const n of names)if(!this.has(id,n)){ok=false;break;} if(ok)out.push(id); }
    return out; }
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
    this.max=opts.max&&opts.max>0?Math.floor(opts.max):Infinity; this.disposeFn=opts.dispose;
    const n=Math.min(prewarm,this.max===Infinity?prewarm:this.max);
    for(let i=0;i<n;i++){this.free.push(factory());this.created++;}
  }
  acquire():T|null{ let v=this.free.pop();
    if(v===undefined){ if(this.created>=this.max){this.dropped++;return null;} v=this.factory(); this.created++; }
    this.used.add(v); if(this.used.size>this.peakUsed)this.peakUsed=this.used.size; return v; }
  release(v:T|null|undefined){ if(v==null||!this.used.delete(v))return false; this.reset(v); this.free.push(v); return true; }
  releaseAll(){ for(const v of [...this.used])this.release(v); }
  /** Iterate live objects without allocating a copy (safe to release inside). */
  forEachUsed(fn:(v:T)=>void){ for(const v of this.used)fn(v); }
  get usedCount(){return this.used.size;}
  /** Drop free objects down to `keep`, disposing them (memory-pressure valve). */
  trim(keep=0){ let n=0; while(this.free.length>keep){ const v=this.free.pop()!; this.created--; n++; try{this.disposeFn?.(v);}catch{} } return n; }
  disposeAll(){ const all=[...this.used,...this.free]; this.used.clear(); this.free.length=0; this.created=0;
    for(const v of all){ try{this.disposeFn?.(v);}catch{} } return all.length; }
  stats(){return {free:this.free.length,used:this.used.size,created:this.created,peakUsed:this.peakUsed,dropped:this.dropped,max:this.max===Infinity?null:this.max};}
}
export class SpatialHash<T extends {x:number;z:number}> {
  // Array cells, not Sets: queryInto walks 25 cells per collider query
  // at 60Hz and Set iteration allocates an iterator per cell. Insert
  // each value once (the collider registry does); remove() splices.
  private cells=new Map<number,T[]>();
  constructor(private cell=24){}
  // Numeric cell key: string keys allocated ~25 strings per collider query
  // at 60Hz sim (player+vehicle+camera) = steady GC pressure on weak CPUs.
  private key(x:number,z:number){return (Math.floor(x/this.cell)<<16)^(Math.floor(z/this.cell)&0xffff);}
  private keyCell(cx:number,cz:number){return (cx<<16)^(cz&0xffff);}
  insert(v:T){ const k=this.key(v.x,v.z); let a=this.cells.get(k); if(!a){a=[];this.cells.set(k,a);} a.push(v); }
  remove(v:T){ const k=this.key(v.x,v.z); const a=this.cells.get(k); if(!a)return;
    const i=a.indexOf(v); if(i>=0)a.splice(i,1); if(!a.length)this.cells.delete(k); }
  query(x:number,z:number,r:number){ return this.queryInto([],x,z,r); }
  /** Allocation-free query for hot loops: caller owns/reuses `out`. */
  queryInto(out:T[],x:number,z:number,r:number){ out.length=0; const c=Math.ceil(r/this.cell); const cx=Math.floor(x/this.cell),cz=Math.floor(z/this.cell); const r2=r*r;
    for(let i=-c;i<=c;i++)for(let j=-c;j<=c;j++){const s=this.cells.get(this.keyCell(cx+i,cz+j)); if(s)for(let n=0;n<s.length;n++){const v=s[n];const dx=v.x-x,dz=v.z-z; if(dx*dx+dz*dz<=r2)out.push(v);}} return out; }
  get cellCount(){return this.cells.size;}
  clear(){this.cells.clear();}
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
  private cache=new Map<string,Promise<unknown>>(); private cancelled=new Set<string>();
  resources=new ResourceManager();
  load<T>(key:string,loader:()=>Promise<T>,dispose:(v:T)=>void=()=>{},bytes=0){
    const hit=this.cache.get(key); if(hit)return hit as Promise<T>;
    this.cancelled.delete(key);
    const p:Promise<T>=loader().then(v=>{
      // Unloaded while in flight: dispose immediately instead of leaking a
      // resource nobody owns anymore.
      if(this.cancelled.has(key)){ this.cancelled.delete(key); try{dispose(v);}catch{} }
      else this.resources.register(key,()=>dispose(v),bytes);
      return v;
    },err=>{ // Never cache a rejection forever: next load() may retry.
      if(this.cache.get(key)===p)this.cache.delete(key); throw err; });
    this.cache.set(key,p); return p; }
  unload(key:string){ const had=this.cache.delete(key);
    if(had&&!this.resources.release(key))this.cancelled.add(key); }
  stats(){return {cached:this.cache.size,...this.resources.stats()};}
}
export class InputManager {
  keys=new Set<string>(); pressed=new Set<string>(); private disposers:(()=>void)[]=[];
  constructor(){ const down=(e:KeyboardEvent)=>{
     // Typing in a form field is not gameplay input: "E"/Space/digits in
     // the name/room-code/plate fields used to queue pressed actions
     // that fired (interact/jump/emote) on the first gameplay frame.
     const t=e.target as HTMLElement|null;
     if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.tagName==='SELECT'||t.isContentEditable)){
      this.keys.delete(e.code);return;}
     // Space/Enter on a focused button is button activation, not jump:
     // after clicking Mic/Pause the button kept focus and Space both
     // jumped and re-activated it. Keyboard users keep native activation.
     if(t?.tagName==='BUTTON'&&(e.code==='Space'||e.code==='Enter')){
      this.keys.delete(e.code);return;}
     // Browser/OS shortcuts are not gameplay: Ctrl+R/W/S, Cmd+…, Alt+…
     // used to also rotate/swap-driver/move. Control itself is crouch.
     if((e.ctrlKey||e.metaKey||e.altKey)&&e.code!=='ControlLeft'&&e.code!=='ControlRight'){
      this.keys.delete(e.code);return;}
     // Escape/Tab/F3 are UI-layer keys (main.ts), never gameplay hit():
     // queueing them in the menu left stale pressed entries behind.
     if(e.code==='Escape'||e.code==='Tab'||e.code==='F3')return;
     if(!e.repeat)this.pressed.add(e.code); this.keys.add(e.code); };
    const up=(e:KeyboardEvent)=>this.keys.delete(e.code);
    const blur=()=>{this.keys.clear();this.pressed.clear();};
    addEventListener('keydown',down); addEventListener('keyup',up); addEventListener('blur',blur);
    this.disposers=[()=>removeEventListener('keydown',down),()=>removeEventListener('keyup',up),()=>removeEventListener('blur',blur)]; }
  // No rest-args/.some: down/hit run ~20x per fixed step and the rest
  // array + closure were steady GC churn. Every caller passes <=2 codes.
  down(a:string,b?:string){return this.keys.has(a)||(b!==undefined&&this.keys.has(b));}
  hit(a:string,b?:string){return this.pressed.has(a)||(b!==undefined&&this.pressed.has(b));}
  axisInto(out:{x:number;z:number}){ const k=this.keys;
    out.x=((k.has('KeyD')||k.has('ArrowRight'))?1:0)-((k.has('KeyA')||k.has('ArrowLeft'))?1:0);
    out.z=((k.has('KeyS')||k.has('ArrowDown'))?1:0)-((k.has('KeyW')||k.has('ArrowUp'))?1:0);
    return out; }
  axis(){ return this.axisInto({x:0,z:0}); }
  endFrame(){this.pressed.clear();}
  dispose(){this.disposers.forEach(d=>d());this.disposers=[];this.keys.clear();this.pressed.clear();}
}
export type SaveData={version:number;name:string;avatar:string;appearance:any;money:number;xp:number;level:number;completed:string[];ownedVehicles:string[];vehicleConfig:Record<string,any>;home:any;settings:any;lastRoom:string;position:{x:number;y:number;z:number};campaign:any;jobs:any;collections:string[];life:any;story:any;records:Record<string,any>;checksum?:string};
export const defaultSave=():SaveData=>({version:3,name:'Minh',avatar:'🌆',appearance:sanitizeAppearance(null),money:850,xp:0,level:1,completed:[],ownedVehicles:['motorbike'],vehicleConfig:{},home:{owned:['phong-tro'],furniture:[]},settings:{quality:'auto',autoLevel:'medium',music:.45,sfx:.7,voice:.8,sensitivity:1,cameraShake:true,fpsCap:0,customQuality:{...QUALITY.high}},lastRoom:'',position:{x:0,y:0,z:40},campaign:{chapter:1,mission:0,choices:{}},jobs:{},collections:[],life:defaultLife(),story:defaultStory(),records:{}});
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
// Deep-clone plain JSON-like data so the migrated save never aliases raw
// (mutating the result must not mutate the caller's object, and vice versa).
// Depth-capped and proto-key-free: a corrupt/forged save nested 20k deep
// used to RangeError out of migrateSave (boot crash path), and a
// '__proto__' key assigned into the clone silently swapped its prototype.
const DANGEROUS_KEYS=new Set(['__proto__','constructor','prototype']);
function deepClone(v:any,depth=0):any{
  if(depth>32)return null;
  if(Array.isArray(v))return v.slice(0,4096).map(x=>deepClone(x,depth+1));
  if(isPlainObj(v)){const o:any={};for(const k of Object.keys(v).slice(0,4096)){
    if(DANGEROUS_KEYS.has(k))continue;o[k]=deepClone(v[k],depth+1);}return o;}
  return v;
}
const stringList=(v:any,max=512)=>Array.isArray(v)
  ?[...new Set(v.filter((x:any)=>typeof x==='string'&&x.length>0)
    .map((x:string)=>x.slice(0,80)))].slice(0,max):[];
const clampTs=(v:any)=>finiteNum(v)?Math.min(Math.max(0,Math.floor(v)),Date.now()+86400000):0;
function sanitizeHome(rawHome:any):any{
  if(!isPlainObj(rawHome))return {owned:['phong-tro'],furniture:[]};
  const owned=Array.isArray(rawHome.owned)
    ?[...new Set(rawHome.owned.filter((id:any)=>typeof id==='string'&&KNOWN_HOME_IDS.has(id)))]
    :[];
  // Capped/clamped like the room-snapshot housing shape: 5000 furniture
  // entries at x=1e9 with 5KB uids used to ride through migration into
  // render + every persist stringify.
  const furniture=(Array.isArray(rawHome.furniture)?rawHome.furniture.slice(0,160):[]).flatMap((it:any)=>{
    if(!isPlainObj(it)||!finiteNum(it.x)||!finiteNum(it.z))return [];
    const kind=typeof it.kind==='string'&&KNOWN_FURNITURE[it.kind]?it.kind:undefined;
    const name=typeof it.name==='string'&&KNOWN_FURNITURE_NAMES.has(it.name)?it.name:(kind?KNOWN_FURNITURE[kind]:undefined);
    if(!name)return [];
    const clamp30=(n:number)=>Math.min(30,Math.max(-30,n));
    const out:any={name,x:clamp30(it.x),z:clamp30(it.z),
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
  const stamp=(e:[string,any])=>typeof e[1]==='number'?e[1]
    :Math.max(e[1].lastAt||0,e[1].at||0);
  const keep=(e:[string,any])=>/^(equip|claim|epi-festival):/.test(e[0])?1:0;
  entries.sort((a,b)=>keep(b)-keep(a)||stamp(b)-stamp(a));
  const out:Record<string,any>={};
  for(const [k,v] of entries.slice(0,512))out[k]=v;
  return out;
}
export function migrateSave(raw:any):SaveData{ const d=defaultSave(); if(!raw||typeof raw!=='object'||Array.isArray(raw))return d;
  const v:any={...d,...deepClone(raw)};
  delete v.checksum; delete v.__norm;
  if((raw.version??1)<2){v.campaign=deepClone(d.campaign);v.jobs={};}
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
  v.settings=isPlainObj(v.settings)?{...d.settings,...v.settings}:deepClone(d.settings);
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
  v.campaign=isPlainObj(v.campaign)?v.campaign:deepClone(d.campaign);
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
    cameraShake:v.settings.cameraShake,fpsCap:v.settings.fpsCap,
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
  const SAVE_KEYS=new Set(['version','name','avatar','appearance','money',
    'xp','level','completed','ownedVehicles','vehicleConfig','home',
    'settings','lastRoom','position','campaign','jobs','collections',
    'life','story','records','housingGuest']);
  for(const k of Object.keys(v))if(!SAVE_KEYS.has(k))delete v[k];
  return v as SaveData; }
export class SaveSystem {
  private lastPayload='';
  constructor(private key='veloura-save'){}
  load():SaveData{ // Legit saves are tens of KB; a multi-MB blob under our
    // key (corrupt write / other tool) must not be JSON.parsed at boot.
    const parse=(raw:string|null)=>raw&&raw.length<=2_000_000?JSON.parse(raw):null;
    // Main AND backup get the same checksum gate: a torn/tampered backup
    // that still parses as JSON was migrated and trusted even though the
    // identical corruption in the main key correctly fell back. Legacy
    // saves without a checksum stay accepted on both keys.
    const verified=(parsed:any)=>{
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null;
      if(parsed.checksum){ const {checksum:c,...rest}=parsed;
        if(c!==checksum(JSON.stringify(rest)))return null; }
      return parsed; };
    try{ const raw=localStorage.getItem(this.key);
      // Main key missing (cleared/corrupt-removed) but backup present:
      // the backup is the whole point of keeping it — do not reset.
      if(!raw){ const b=verified(parse(localStorage.getItem(this.key+'-backup')));
        if(b)return migrateSave(b); return defaultSave(); }
      const parsed=verified(parse(raw));
      if(!parsed)throw new Error('save-corrupt');
      return migrateSave(parsed); }catch{ try{const b=verified(parse(localStorage.getItem(this.key+'-backup'))); if(b)return migrateSave(b);}catch{} return defaultSave(); } }
  store(data:SaveData){
    // One stringify (the old store stringified 3x per persist) and identical
    // payloads write nothing. Game.persist() coalesces/defers calls to idle
    // time, so the backup rotation write stays off the gameplay frame while
    // checksum-corruption recovery always has the previous save.
    // __norm is an in-memory "already normalized" marker only: persisting
    // it made the next load trust a stale life/story shape (live P0).
    const clean:any={...data,version:3};
    for(const k of['life','story'])
      if(isPlainObj(clean[k])&&'__norm' in clean[k]){
        clean[k]={...clean[k]};delete clean[k].__norm;}
    const body=JSON.stringify(clean);
    const payload=body.slice(0,-1)+',"checksum":"'+checksum(body)+'"}';
    if(payload===this.lastPayload)return;
    // Quota-safe rotation. The old order (backup write, then main write,
    // unguarded) meant a full localStorage threw on the BACKUP write and
    // the current save never landed at all; and a corrupt main key was
    // rotated over the last good backup. Now: only a parseable,
    // checksum-valid previous save rotates, its failure never blocks the
    // main write, and if the main write itself hits quota the backup is
    // sacrificed and the write retried — the current progress outranks
    // the previous copy.
    const prev=localStorage.getItem(this.key);
    if(prev&&prev!==payload&&prev.length<=2_000_000){
      let valid=false;
      try{ const p=JSON.parse(prev);
        valid=!!p&&typeof p==='object'&&!Array.isArray(p)
          &&(!p.checksum||(()=>{const {checksum:c,...rest}=p;
            return c===checksum(JSON.stringify(rest));})());
      }catch{ valid=false; }
      if(valid){ try{localStorage.setItem(this.key+'-backup',prev);}catch{} }
    }
    try{ localStorage.setItem(this.key,payload); }
    catch(err){
      try{ localStorage.removeItem(this.key+'-backup');
        localStorage.setItem(this.key,payload); }
      catch{ throw err; }
    }
    this.lastPayload=payload;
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
export function budgetStatus(level:PresetName,load:FrameLoad){
  const b=PERFORMANCE_BUDGETS[level];
  const over=(v:number|undefined,cap:number)=>v!==undefined&&Number.isFinite(v)&&v>cap;
  const violations:string[]=[];
  if(over(load.drawCalls,b.drawCalls))violations.push(`draw ${Math.round(load.drawCalls!)}>${b.drawCalls}`);
  if(over(load.triangles,b.triangles))violations.push(`tri ${Math.round(load.triangles!)}>${b.triangles}`);
  if(over(load.p95FrameMs,b.p95Ms))violations.push(`p95 ${load.p95FrameMs!.toFixed(1)}ms>${b.p95Ms}ms`);
  if(over(load.simMs,b.simMs))violations.push(`sim ${load.simMs!.toFixed(1)}ms>${b.simMs}ms`);
  if(over(load.renderMs,b.renderMs))violations.push(`render-submit ${load.renderMs!.toFixed(1)}ms>${b.renderMs}ms`);
  return {budget:b,violations,overBudget:violations.length>0};
}
/** FPS caps offered by the UI. 0 = unlimited (display refresh bound). */
export const FPS_CAPS=[0,30,45,60,75,90,120,144];
export const isQualityName=(v:unknown):v is QualityName=>
  v==='auto'||v==='custom'||(typeof v==='string'&&(QUALITY_ORDER as string[]).includes(v));
const clampNum=(v:unknown,lo:number,hi:number,fallback:number)=>{
  const n=typeof v==='number'?v:Number(v); return Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):fallback; };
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
    maxPixelRatio:+clampNum(r.maxPixelRatio,.5,3,base.maxPixelRatio).toFixed(3),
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
  return Math.min(q.maxPixelRatio,Math.max(.3,q.scale*dpr));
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
export function exposureForTime(time:number,weather=''){
  const t=Number.isFinite(time)?((time%24)+24)%24:17.35;
  let a=EXPOSURE_KEYS[0],b=EXPOSURE_KEYS[EXPOSURE_KEYS.length-1];
  for(let i=1;i<EXPOSURE_KEYS.length;i++){
    if(t<=EXPOSURE_KEYS[i][0]){a=EXPOSURE_KEYS[i-1];b=EXPOSURE_KEYS[i];break;}
  }
  const span=b[0]-a[0],k=span>0?(t-a[0])/span:0;
  const smooth=k*k*(3-2*k);
  let v=a[1]+(b[1]-a[1])*smooth;
  // Graded: light rain lifts a touch, a storm stays gloomy (it used to
  // get the same +.06 lift as drizzle and read brighter than the sky).
  if(/bão/i.test(weather))v-=.05;
  else if(/mưa lớn|mưa to/i.test(weather))v+=.02;
  else if(/mưa/i.test(weather))v+=.06;
  else if(/nhiều mây/i.test(weather))v-=.02;
  return +Math.min(1.42,Math.max(.92,v)).toFixed(3);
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
 * - Target is cap-aware: with an FPS cap under 60 the cap *is* the target,
 *   so a stable capped 30fps never triggers a downgrade spiral, and Auto
 *   never upgrades while capped (a capped frame rate proves no headroom).
 * - At Potato with fps still low, Auto trims render scale in 15% steps
 *   (dynamic resolution, floor 60%) before giving up; recovery restores the
 *   trim before stepping back up. Hidden tab / frame spikes reset timers.
 */
export class QualityManager {
  mode:QualityName='auto'; level:PresetName='medium';
  private custom:QualitySettings={...QUALITY.high};
  private warmup=.35;
  private lowTime=0; private severeTime=0; private highTime=0; private cooldown=0;
  private budgetTime=0; private budgetTrim=1;
  private scaleTrim=1; private cached:QualitySettings|null=null;
  private ceilingIdx=Infinity; private ceilingAge=Infinity;
  lastChange=''; changes=0;
  constructor(mode:unknown='auto',custom?:unknown,savedLevel?:unknown){
    if(custom!==undefined)this.custom=sanitizeQualitySettings(custom);
    // Seed Auto from last session's settled level (validated, <= High).
    if(typeof savedLevel==='string'&&(QUALITY_ORDER as string[]).includes(savedLevel)
      &&QUALITY_ORDER.indexOf(savedLevel as PresetName)<=QUALITY_ORDER.indexOf('high'))
      this.level=savedLevel as PresetName;
    this.setMode(isQualityName(mode)?mode:'auto');
  }
  /** Scene transition (menu<->gameplay): evidence from the other scene
   *  must not downgrade/upgrade this one. Short warmup re-arms. */
  resetEvidence(){ this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0;
    this.cooldown=0; this.warmup=this.mode==='auto'?.35:0; }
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
    if(mode!=='auto'){this.scaleTrim=1;this.budgetTrim=1;this.cached=null;}
    this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; this.cooldown=0; this.warmup=mode==='auto'?.35:0;
    this.ceilingIdx=Infinity; this.ceilingAge=Infinity; }
  /** Switch to Custom with a validated partial/full settings object. */
  setCustom(partial:any){ this.custom=sanitizeQualitySettings({...this.custom,...(isPlainObj(partial)?partial:{})},this.custom);
    this.mode='custom'; this.scaleTrim=1; this.budgetTrim=1; this.cached=null;
    this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; this.cooldown=0; this.warmup=0;
    this.ceilingIdx=Infinity; this.ceilingAge=Infinity; return this.customSettings; }
  /** Seed Custom from a preset (UI "start from High, then tweak"). */
  customFromPreset(name:PresetName){ return this.setCustom({...QUALITY[name]}); }
  private step(dir:1|-1,reason:string,steps=1,cooldown=dir<0?1.4:10){
    const startIdx=QUALITY_ORDER.indexOf(this.level);
    let moved=false;
    for(let s=0;s<steps;s++){
      if(dir<0&&this.level==='potato'&&this.scaleTrim>.76){
        this.scaleTrim=Math.max(.75,+(this.scaleTrim*.9).toFixed(3)); this.cached=null; moved=true; // sharpness floor
      }else if(dir>0&&this.budgetTrim<1){
        this.budgetTrim=Math.min(1,+(this.budgetTrim/.85).toFixed(3)); this.cached=null; moved=true;
      }else if(dir>0&&this.scaleTrim<1){
        this.scaleTrim=Math.min(1,+(this.scaleTrim/.85).toFixed(3)); this.cached=null; moved=true;
      }else{
        const idx=QUALITY_ORDER.indexOf(this.level); const next=QUALITY_ORDER[idx+dir];
        if(!next)break; this.level=next; this.cached=null; moved=true;
      }
    }
    if(!moved)return false;
    // Ceiling only when a level actually failed. A scale-trim step at
    // Potato stays at Potato; fencing Potato itself blocked the
    // Potato->VeryLow recovery for the whole 90s ceiling window.
    if(dir<0&&QUALITY_ORDER.indexOf(this.level)<startIdx){
      this.ceilingIdx=Math.min(this.ceilingIdx,startIdx);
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
    this.lastChange=`${reason} -> ${this.level}${this.scaleTrim<1?' x'+this.scaleTrim:''}${this.budgetTrim<1?' budget x'+this.budgetTrim:''}`;
    return true;
  }
  /**
   * Feed one rendered frame. Returns true when settings changed and the
   * caller must re-apply them. `fps` should be a smoothed rate (Profiler),
   * `fpsCap` the active cap (0 = unlimited).
   */
  update(dt:number,fps:number,visible=true,fpsCap=0,load:FrameLoad={}){
    if(this.mode!=='auto')return false;
    if(!visible||!Number.isFinite(dt)||dt<=0||dt>1||!Number.isFinite(fps)||fps<=0){
      this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; return false; }
    dt=Math.min(dt,.25);
    this.ceilingAge+=dt;
    if(this.ceilingAge>90){ this.ceilingIdx=Infinity; this.ceilingAge=Infinity; }
    if(this.warmup>0){ this.warmup-=dt; this.cooldown=Math.max(0,this.cooldown-dt);
      this.lowTime=this.severeTime=this.highTime=0; this.budgetTime=0; return false; }
    const capped=fpsCap>0&&fpsCap<60;
    const target=capped?fpsCap:60;
    // Stutter evidence: p95 frame time far over the target frame budget
    // is severe even at a healthy average (uneven pacing reads as lag).
    const stutter=load.p95FrameMs!==undefined&&Number.isFinite(load.p95FrameMs)
      &&load.p95FrameMs>(1000/target)*2.2;
    if(fps<target*.58||stutter){ this.severeTime+=dt; this.lowTime+=dt; }
    else if(fps<target*.82){ this.lowTime+=dt; this.severeTime=0; }
    else { this.lowTime=0; this.severeTime=0; }
    // Hard-budget load: draw/triangle ceilings are leading indicators —
    // trim streaming/particles before the frame rate pays for them.
    const b=this.budget;
    const overLoad=(load.drawCalls!==undefined&&load.drawCalls>b.drawCalls*1.15)
      ||(load.triangles!==undefined&&load.triangles>b.triangles*1.15);
    if(overLoad)this.budgetTime+=dt; else this.budgetTime=0;
    // Upgrade evidence needs load hysteresis too: trim engages above
    // 115% of budget, so restoring trim / stepping up requires load
    // back at <=100%. Without the band, a scene pinned over budget at
    // a vsync-hidden 60fps oscillated trim .55<->.647 every ~11s
    // forever (measured 19 changes/90s: LOD pop + applyQuality churn).
    const loadClear=(load.drawCalls===undefined||load.drawCalls<=b.drawCalls)
      &&(load.triangles===undefined||load.triangles<=b.triangles);
    if(!capped&&!stutter&&loadClear&&fps>target*.95)this.highTime+=dt; else this.highTime=0;
    if(this.cooldown>0){
      this.cooldown-=dt;
      // Cooldown prevents flapping, not rescue: critical fps still drops.
      if(fps<target*.4&&this.severeTime>=.25)
        return this.step(-1,`fps ${Math.round(fps)} < ${Math.round(target*.4)} critical`,2,1.0);
      return false;
    }
    if(fps<target*.4&&this.severeTime>=.25)
      return this.step(-1,`fps ${Math.round(fps)} < ${Math.round(target*.4)} critical`,2,1.0);
    if(this.severeTime>=.35)return this.step(-1,stutter&&fps>=target*.58
      ?`p95 ${load.p95FrameMs!.toFixed(0)}ms stutter at ${Math.round(fps)}fps severe`
      :`fps ${Math.round(fps)} < ${Math.round(target*.58)} severe`,1,1.0);
    if(this.lowTime>=.6)return this.step(-1,`fps ${Math.round(fps)} < ${Math.round(target*.82)} for 0.6s`);
    if(this.budgetTime>=.6&&this.budgetTrim>.56){
      this.budgetTrim=Math.max(.55,+(this.budgetTrim*.85).toFixed(3));
      this.cached=null; this.budgetTime=0; this.cooldown=1.0; this.changes++;
      this.warmup=Math.max(this.warmup,.45); // same post-apply hitch grace as step()
      this.lastChange=`over budget draw ${Math.round(load.drawCalls||0)}/${b.drawCalls} tri ${Math.round(load.triangles||0)}/${b.triangles} -> ${this.level} budget x${this.budgetTrim}`;
      return true;
    }
    if(this.budgetTime>=.6&&this.budgetTrim<=.56&&fps<target*.95)
      return this.step(-1,`over budget at trim floor, fps ${Math.round(fps)}`);
    const idx=QUALITY_ORDER.indexOf(this.level);
    const blockedByCeiling=this.scaleTrim>=1&&this.budgetTrim>=1&&idx+1>=this.ceilingIdx;
    if(this.highTime>=10&&!blockedByCeiling&&(this.budgetTrim<1||this.scaleTrim<1||idx<QUALITY_ORDER.indexOf('ultra')))
      return this.step(1,`fps ${Math.round(fps)} stable 10s`);
    return false;
  }
  state(){return {mode:this.mode,level:this.level,scaleTrim:this.scaleTrim,budgetTrim:this.budgetTrim,budget:{...this.budget},changes:this.changes,
    lastChange:this.lastChange,cooldown:+Math.max(0,this.cooldown).toFixed(1),
    lowTime:+this.lowTime.toFixed(1),highTime:+this.highTime.toFixed(1),
    warmup:+Math.max(0,this.warmup).toFixed(1),
    ceiling:this.ceilingIdx===Infinity?null:QUALITY_ORDER[this.ceilingIdx],
    ceilingAgeSec:this.ceilingAge===Infinity?null:+this.ceilingAge.toFixed(1)};}
}
/**
 * Frame profiler: fixed-size ring buffer (no per-frame allocation, no
 * Array.shift), EMA sim/render times, GPU resource counts fed by the
 * renderer, JS heap (Chromium performance.memory; null elsewhere) and
 * network throughput computed from cumulative counters over >=0.5s windows.
 * Percentiles sort a copy, but only inside snapshot() (HUD-rate, not
 * per-frame) and are cached for 200ms.
 */
export class Profiler {
  private static CAP=360;
  private ring=new Float32Array(Profiler.CAP); private head=0; private count=0; private sum=0;
  private recentSum=0; private recentCount=0; private spikeCount=0;
  drawCalls=0; triangles=0; private drawEma=0; private triEma=0;
  networkBytes=0; networkMessages=0; networkInBytes=0; networkOutBytes=0;
  private netRateKBps=0; private netWindow={at:0,bytes:0};
  simMs=0; renderMs=0; private simEma=0; private renderEma=0;
  geometries=0; textures=0; programs=0;
  private pctCache:{at:number;low1:number;low01:number;p95:number;p99:number;worst:number}|null=null;
  frame(dt:number){ if(!Number.isFinite(dt)||dt<=0)return;
    // Cap the recorded frame at 500ms: a tab-switch / shader-compile gap
    // must not poison the FPS window for the next 360 frames, while a
    // genuinely struggling device still reads near its real rate.
    // (Benchmark keeps raw frame times; this window is HUD + Auto.)
    dt=Math.min(dt,.5);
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
      this.recentSum-=this.ring[(this.head-90+Profiler.CAP)%Profiler.CAP];
    else this.recentCount++;
    this.ring[this.head]=dt; this.sum+=dt; this.recentSum+=dt;
    this.head=(this.head+1)%Profiler.CAP; }
  reset(){ this.head=0;this.count=0;this.sum=0;this.recentSum=0;this.recentCount=0;this.spikeCount=0;this.pctCache=null; }
  /** Recent rate: last <=90 frames (~1.5s at 60fps). The full 360-frame ring
   *  still feeds the 1%/0.1% lows, but as an Auto/HUD rate it lagged a whole
   *  quality step behind reality (old slow frames held the average down
   *  through the post-downgrade cooldown, causing overshoot to Potato). */
  get fps(){ return this.recentCount&&this.recentSum>0
    ? this.recentCount/this.recentSum : 0; }
  get frameMs(){ return this.fps?1000/this.fps:0; }
  private percentiles(){
    const now=performance.now();
    if(this.pctCache&&now-this.pctCache.at<200)return this.pctCache;
    if(!this.count){ this.pctCache={at:now,low1:0,low01:0,p95:0,p99:0,worst:0}; return this.pctCache; }
    const s=Array.from(this.ring.subarray(0,this.count)).sort((a,b)=>b-a); // slowest first
    const lowFps=(frac:number)=>{ const n=Math.max(1,Math.floor(s.length*frac));
      let t=0; for(let i=0;i<n;i++)t+=s[i]; return t>0?n/t:0; };
    this.pctCache={at:now,low1:lowFps(.01),low01:lowFps(.001),
      p95:s[Math.min(s.length-1,Math.floor(s.length*.05))]*1000,
      p99:s[Math.min(s.length-1,Math.floor(s.length*.01))]*1000,worst:s[0]*1000};
    return this.pctCache;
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
    this.simMs=simMs; this.renderMs=renderMs;
    // EMA with fast recovery: the first render includes shader compiles
    // (seconds), and a plain .08 EMA would report that for minutes.
    const ema=(cur:number,v:number)=>!cur?v:cur+(v-cur)*(v<cur/4?.5:.08);
    this.simEma=ema(this.simEma,simMs); this.renderEma=ema(this.renderEma,renderMs); }
  setRenderStats(drawCalls:number,triangles:number,geometries=0,textures=0,programs=0){
    this.drawCalls=drawCalls; this.triangles=triangles;
    this.geometries=geometries; this.textures=textures; this.programs=programs;
    this.drawEma=this.drawEma?this.drawEma+(drawCalls-this.drawEma)*.08:drawCalls;
    this.triEma=this.triEma?this.triEma+(triangles-this.triEma)*.08:triangles; }
  /** Cumulative network counters in; throughput (KB/s) out. */
  setNetwork(inBytes:number,outBytes:number,messages:number,now=performance.now()){
    this.networkInBytes=inBytes; this.networkOutBytes=outBytes;
    this.networkBytes=inBytes+outBytes; this.networkMessages=messages;
    if(!this.netWindow.at){ this.netWindow={at:now,bytes:this.networkBytes}; return; }
    const dt=(now-this.netWindow.at)/1000;
    if(dt>=.5){ this.netRateKBps=Math.max(0,(this.networkBytes-this.netWindow.bytes)/1024/dt);
      this.netWindow={at:now,bytes:this.networkBytes}; } }
  net(bytes:number){ this.setNetwork(this.networkInBytes+bytes,this.networkOutBytes,this.networkMessages+1); }
  snapshot(){ const pct=this.percentiles(); const mem=(performance as any).memory;
    return {fps:Math.round(this.fps),frameMs:+this.frameMs.toFixed(2),frameSamples:this.count,
      low1:Math.round(this.low1),low01:Math.round(this.low01),
      p95FrameMs:+pct.p95.toFixed(2),p99FrameMs:+pct.p99.toFixed(2),worstFrameMs:+pct.worst.toFixed(2),
      spikes33:this.spikeCount,
      drawCalls:this.drawCalls,avgDrawCalls:Math.round(this.drawEma),
      triangles:this.triangles,avgTriangles:Math.round(this.triEma),
      simMs:+this.simEma.toFixed(2),renderMs:+this.renderEma.toFixed(2),
      lastSimMs:+this.simMs.toFixed(2),lastRenderMs:+this.renderMs.toFixed(2),
      geometries:this.geometries,textures:this.textures,programs:this.programs,
      networkKB:+(this.networkBytes/1024).toFixed(1),
      networkInKB:+(this.networkInBytes/1024).toFixed(1),
      networkOutKB:+(this.networkOutBytes/1024).toFixed(1),
      networkKBps:+this.netRateKBps.toFixed(2),networkMessages:this.networkMessages,
      memoryMB:mem?Math.round(mem.usedJSHeapSize/1048576):null,
      heapLimitMB:mem?Math.round(mem.jsHeapSizeLimit/1048576):null}; }
}
export class AnimationStateMachine {
  state='idle'; time=0; private blend=0; previous='idle';
  set(next:string){ if(next!==this.state){this.previous=this.state;this.state=next;this.time=0;this.blend=0;} }
  /** Advance without the snapshot object (Character.update ignores it). */
  tick(dt:number){this.time+=dt;this.blend=Math.min(1,this.blend+dt*7);}
  update(dt:number){this.tick(dt);return {state:this.state,previous:this.previous,blend:this.blend,time:this.time};}
}
export function seededRandom(seed:number){ let a=seed>>>0; return ()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;}; }
