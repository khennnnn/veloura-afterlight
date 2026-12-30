import * as THREE from 'three';
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import type { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { buildCitySteps, CityBuilder, districtAt, groundHeight, surfaceHeight, stepVisualY, MAX_STEP_UP, VEHICLE_STEP_UP, DISTRICTS } from '../world/city';
import { Environment, rainIntensity, lampGlowFactor } from '../world/environment';
import { NPCSystem } from '../world/npc';
import { Character } from '../entities/character';
import { Vehicle, VEHICLES, normalizePlate, type VehicleKind } from '../entities/vehicle';
import { InputManager, SaveSystem, QualityManager, Profiler, SpatialHash, ECS, EventBus, ObjectPool, AssetManager, effectivePixelRatio, budgetStatus, sanitizeVehicleConfig, QUALITY, remapKeyText, exposureForTime, qualityExposureScale, simStepBudget, type SaveData } from '../core/systems';
import { AudioManager } from '../core/audio';
import { NetClient, VoiceChat, voiceRecallDue } from '../net/client';
import { FixedTimestep, PhysicsWorld, ChunkStreamer, Benchmark, FramePacer, disposeObject, effectiveRenderCap, mouseDeltaLimit, extrapolationLead, lockPointer, rotateBoomOffset, NpcRateGovernor } from '../core/foundation';
import { CAMPAIGN, JOBS, SIDE_MISSIONS, pickWorldEvent, MINIGAMES, HOMES, FURNITURE, RENT_DAYS } from './content';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { defaultAppearance, sanitizeAppearance, roomWorldSnapshotKey, remoteVelocity, WORLD_HOURS_PER_SECOND, WEATHER_ROTATION, type Appearance, type RoomSnapshot, type RoomWorldSnapshotV1 } from '../../shared/protocol';
import { BEATS, STORY_CHOICES, CHAPTER_INTROS, EPILOGUE, REL_NAMES, ENDINGS, VALID_CHOICES,
  normalizeStory, computeEnding, applyRelDelta,
  endingByTitle, applyStoryBeat, applyStoryChoice, payMarketDebt as payMarketDebtRule,
  normalizeRoomSnapshot, mergeRoomSnapshot, type RoomSnapshotV1 } from './story';
import { BANKS, HOSPITALS, CLOTHING, CLOTHING_SHOP, CHOP_SHOPS, normalizeLife,
  heistCooldownLeft, launderCooldownLeft, wantedAfterDecay, applyHeistAbandon,
  HEIST_PLAN_RADIUS, LAUNDER_RADIUS, CLOTHING_SHOP_RADIUS, nearPlacePoint, nearestLaunderPoint,
  disguiseScore, lifeTitles, applyHeistResult, applyLaunder, purchaseClothing,
  wearClothing as wearClothingRule, wornAfterManualCustomize, outfitPresetAppearance,
  WANTED_COOL_COOLDOWN_MS,
  reconcileWornAppearance, applyTreatment, applyRespawn, policeCaptureDelta,
  resolveColliderPocket, insideAnyCollider, resolveVehicleColliders, PLAYER_RADIUS,
  cameraSegmentHitT,
  isTheftVehicleKind, isOwnedVehicleId, canUseLegalGarage, vehicleLockoutLeft,
  chopCooldownLeft, CHOP_MAX_DIRTY, lockpickProfile, theftWanted, chopQuote, applyTheftSuccess,
  applyTheftFailure, applyChopSale, policePursuitDelta, applyPoliceBust,
  vehicleTurnRateRaw, vehicleImpactFactor, crashSpeedFactor, resolveVehiclePair, resolveVehiclePairRaw,
  vehicleOverlapsColliders, vehiclePairOverlaps, lineOfSightClear,
  clampYawToOverlap, cooldownLeftSec, checkpointReached, separateFromCircle,
  policeWantSpeed, rivalTargetSpeed,
  type LifeState, type BankDef, type StolenVehicleRecord } from './life';

export type GameEvents={toast:string;dialogue:{name:string;text:string;kind?:'npc'|'mission';x?:number;z?:number};state:any;result:any;choice:any;openApp:string};
const CAMPAIGN_IDS=new Set(CAMPAIGN.map(m=>m.id));
/** Titles at 18/36 are half/full campaign (36 missions), but save.completed
 *  also collects job/side/minigame/event ids — feeding its raw length to
 *  lifeTitles unlocked 'Huyền thoại Vịnh Dương' for any 36 completions.
 *  Count unique campaign ids only. */
const campaignCompletedCount=(completed:unknown)=>{
 if(!Array.isArray(completed))return 0;
 const seen=new Set<string>();
 for(const id of completed)if(typeof id==='string'&&CAMPAIGN_IDS.has(id))seen.add(id);
 return seen.size;};
const QUALITY_LABEL:Record<string,string>={potato:'Potato',verylow:'Very Low',low:'Low',medium:'Medium',high:'High',ultra:'Ultra',cinematic:'Cinematic',custom:'Tùy chỉnh'};
// Stage kinds that cannot begin from a vehicle (beginBlocker runs
// 1-2x per fixed step; the inline array literal allocated per call).
const ON_FOOT_STAGE_KINDS=['sequence','fishing','photo','scan','stealth','coop','hunt','chase','escort','hide-seek'];
const V3=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z);
/** Wrap an angle to [-PI,PI] (head-look relative yaw). */
export const wrapAngle=(a:number)=>{let r=a%(Math.PI*2);
 if(r>Math.PI)r-=Math.PI*2;else if(r<-Math.PI)r+=Math.PI*2;return r;};
/** Head-look target toward a world point: yaw relative to body facing
 * (character clamps/smooths), pitch + = down. Pure for tests. */
export function headLookToward(bodyYaw:number,dx:number,dz:number,dy=0){
 const dist=Math.hypot(dx,dz);
 return {yaw:wrapAngle(Math.atan2(dx,dz)-bodyYaw),
  pitch:dist>.01?Math.atan2(dy,dist):0};}
/**
 * Boat collision footprint vs mesh (qa8h-r13). Spec says 6.2x2.3x1.7 but
 * the built mesh measures ~7.04 long (bow roller +3.20, outboard prop
 * -3.87, so the footprint centre sits 0.34m aft of the group origin),
 * ~2.44 wide (hull+bevel/rub rail) and 2.05 tall (windshield top rail).
 * Colliding on spec dims let the prop clip 0.77m into piers/other boats
 * and the windshield pass through decks between 1.7-2.05m. All Game
 * contact paths use these dims + centre offset; yLift raises the static
 * collider height gate (life.ts assumes a 1.7m vehicle top) to the real
 * 2.05m top. Spec itself is vehicle.ts (visual/seat tuning), untouched.
 */
export const BOAT_COLLISION={length:7.08,width:2.44,height:2.05,center:-0.34,yLift:0.35};
export function collisionDims(spec:{kind:string;length:number;width:number;height:number}){
 return spec.kind==='boat'?BOAT_COLLISION
  :{length:spec.length,width:spec.width,height:spec.height,center:0,yLift:0};}
const UP=V3(0,1,0);
export class Game {
 renderer:THREE.WebGLRenderer; camera:THREE.PerspectiveCamera; env:Environment; city:CityBuilder; npcs:NPCSystem; worldReady=false; bootStage='menu'; bootMs:Record<string,number>={}; bootSliceMaxMs=0; bootSlices=0; bootProgress=0; bootStageLabel='Đang mở Vịnh Dương'; bootError=''; private bootBudgetMs=8; private entryBoost=false; private frameEmaMs=16; private bootHoldUntil=0; private menuCamT=0; private menuCamFrom=V3(0,8,34); private worldReadyResolve!:()=>void; private worldReadyReject!:(e:Error)=>void; private worldReadyPromise=new Promise<void>((r,j)=>{this.worldReadyResolve=r;this.worldReadyReject=j;}); whenWorldReady(){return this.worldReadyPromise;}
 // (handled branch: a boot failure must not surface as unhandledrejection
 // before the entry flow attaches its own await)
 private bootPromiseGuard=this.worldReadyPromise.catch(()=>{});
 input=new InputManager(); saveSys=new SaveSystem(); save:SaveData; quality:QualityManager; profiler=new Profiler(); audio=new AudioManager();
 net=new NetClient(); voice:VoiceChat; events=new EventBus<GameEvents>(); ecs=new ECS(); assets=new AssetManager();
 player!:Character; appearance:Appearance; pos=V3(0,0,40); vel=V3(); private visualY=0; yaw=Math.PI; private displayYaw=Math.PI; camYaw=0; camPitch=.32; camDist=8.5; grounded=true; anim='idle'; private animSpeed=0; emote=''; emoteTimer=0;
 private jumpBuf=0; private coyoteT=0; // jump input buffer + coyote window (s)
 vehicles=new Map<string,Vehicle>(); vehicleState=new Map<string,any>(); currentVehicle:string|null=null; seat=0;
 remote=new Map<string,{char:Character;target:THREE.Vector3;vel:THREE.Vector3;lastAt:number;lastServerAt:number;yaw:number;anim:string;speed:number;animLabel?:string;vehicleId:string|null;seat:number;name:string;hidden:boolean;connected:boolean}>();
 vehicleTargets=new Map<string,{pos:THREE.Vector3;yaw:number;speed:number;steer:number;at:number}>();
 coopMission:{title:string;objective:string;target:THREE.Vector3;stage:number;progress:number}|null=null;
 campaignMission={title:'',objective:'',target:V3(14,0,28),stage:0,progress:0};
 // Abandoning/failing a campaign mission while standing on its target
 // must not auto-restart it next tick: auto-start stays suppressed for
 // that mission until the player leaves the radius (E still restarts).
 private campaignAutoSuppressId='';
 waypointLabel=''; waypointSource:'manual'|'shared'|'run'|null=null;
 private displacedWaypoint:{x:number;z:number;label:string;source:'manual'|'shared';shared?:boolean}|null=null;
 // Only a manual pin actually broadcast to the partner may broadcast its
 // clear: internal navigation pins (launder/hospital/home/...) are also
 // source 'manual' but were never shared, and their arrival clear used
 // to wipe the partner's real shared pin (r45).
 private waypointShared=false;
 netError=''; reconCorrections=0;
 private pendingSeat:{vehicleId:string|null;seat:number;seq:number;until:number}|null=null;
 // Online driver/passenger swap is a two-sided handshake: pressing R only
 // *requests* the other seat (inputs keep claiming it until the server
 // swaps or the request expires). Flipping this.seat locally first made
 // applySnapshot see the un-swapped server seat as a rejection and revert
 // before the teammate could press R, so the swap could never complete.
 pendingSwap:{vehicleId:string;seat:number;until:number}|null=null;
 private npcVel=V3();
 private lastServerMoney:number|null=null; private lastServerXp:number|null=null;
 private knownTitles:Set<string>|null=null; // null = baseline not taken yet
 private lastHost:boolean|null=null; private voiceCalledFor=''; private voiceCallAt=0; private proximityTimer=0;
 // Shared RoomSnapshotV1 sync: last applied/sent savedAt+content key break
 // apply->persist->send loops; periodic + milestone sends are throttled.
 private roomSnapSavedAt=0; private roomSnapHash=''; private roomSnapSentAt=0;
 private roomSnapDirty=false; private roomSnapTimer=0; private roomSnapSeedAt=0;
 private housingRestoredFor=''; private reinvitedFor='';
 private tmpV1=V3(); private tmpV2=V3(); private tmpV3=V3(); private tmpDir=V3(); private tmpBefore=V3();
 // Fixed-update scratch (round12 allocation profile): these were fresh
 // objects every step / NPC update / audio tick. Consumers either read
 // them synchronously or copy (audio setters spread), so reuse is safe.
 private axisScratch={x:0,z:0}; private seatScratch=V3();
 private navScratch:{x:number;z:number;label:string;source:'manual'|'shared'|'run'|'mission'}={x:0,z:0,label:'',source:'mission'};
 private npcProgScratch:{completed:string[];campaignMission:number;level:number}={completed:[],campaignMission:0,level:1};
 private npcCtxScratch:any={playerVelocity:null,playerInVehicle:false,partnerPos:undefined,progress:null,vehicleObstacles:[]};
 private npcVehicleObstacles:any[]=[];
 private audioEnvScratch:any={inside:false,playerPos:null};
 private audioMusicScratch:any={};
 private audioVehScratch:any={};
 private trafficEmitScratch:any[]=[];
 // keyText single-entry cache (r44): updateRun rewrites the activity
 // objective through keyText every fixed step; remapKeyText pays
 // sanitizeKeybinds (object + Set) + 10 regex passes per call
 // (measured 2.57us) for a string that changes per metre at most.
 // Keybinds are only ever replaced wholesale (constructor, main.ts
 // remap/reset via input.setKeybinds), never mutated in place, so
 // object identity is an exact invalidation key.
 private keyTextCache:{binds:any;text:string;out:string}|null=null;
 private lifeCache:LifeState|null=null; private storyCache:any=null;
 private streamAt=0; private streamX=1e9; private streamZ=1e9; private streamLod=-1; private streamWasPending=false;
 private visibleChunks=0; private npcAcc=0; private npcGovernor=new NpcRateGovernor();
 // Hot-loop scratch (round3 GC): bound fixed-step fn, Auto-quality load
 // object and lamp-glow cache were a closure + object literal + string
 // scan allocated on every rendered frame.
 private fixedStepFn=(dt:number)=>this.fixedUpdate(dt);
 // qa8h-r13: per-preset exposure parity scale (applyQuality sets it,
 // loopFrame re-applies pre-render so main's 240ms exposure smoothing
 // cannot undo it) + measured fixed-step cost EMA for simStepBudget.
 private exposureScale=1; private exposureValue=1.05; private simStepMsEma=2;
 // r33: exposure/lamp caches compare primitives, not a string key built
 // every rendered frame (qa8h-r32 note); bench sample reuses one scratch
 // object (Benchmark copies fields into typed arrays, never retains it).
 private expLevel=''; private expPost=false; private expRefl=false;
 private expWeather=''; private expMinute=-1;
 private benchScratch={frameSec:0,drawCalls:0,triangles:0,simMs:0,
  renderMs:0,memoryMB:null as number|null,networkBytes:0};
 private collScratch={x:0,z:0};
 private qualityLoadScratch={drawCalls:0,triangles:0,p95FrameMs:0};
 private lampWeather=''; private lampBucket=-1;
 private heistObjStage:any=null; private heistObjCapture=-1;
 // Camera boom angular-snap state (rotateBoomOffset): previous
 // yaw/pitch/focus the rendered camera was solved against.
 private camBoomInit=false; private camPrevYaw=0; private camPrevPitch=0;
 private camPrevFocus=V3(); private camBoomTmp=V3();
 private persistTimer=0; private stateCache:{at:number;housing:any;life:any;story:any;crowd:any;audio:any;assets:any}|null=null;
 colliders=new SpatialHash<any>(28); private colliderScratch:any[]=[]; private colliderQueryR=48; private audioCtxTimer=0; mode:'menu'|'solo'|'online'='menu'; playing=false; paused=false; snapshot:RoomSnapshot|null=null;
 mission={title:'Chuyến hàng đầu tiên',objective:'Đến điểm nhận hàng ở quảng trường Ánh Dương',target:V3(14,0,28),stage:0,progress:0};
 marker:THREE.Group; waypoint:THREE.Vector3|null=null; time=17.35; weather='nắng nhẹ'; money=850; xp=0; level=1;
 private last=performance.now(); private acc=0; private seq=0; private sendTimer=0; private saveTimer=0; private composer:EffectComposer|null=null; private bloom:UnrealBloomPass|null=null;
 private pacer=new FramePacer(); private rafId=0; private disposed=false;
 // Error containment: GPU context loss (driver reset / GPU hang) and
 // consecutive frame exceptions. Neither may freeze the game silently:
 // context loss pauses sim+render until restore, a throwing frame is
 // caught, reported once, and only halts after sustained failure.
 contextLost=false; loopErrors=0; loopHalted=false; private loopErrorToasted=false;
 private wasPaused=false; private renderLead=V3(); private leadVehicle:Vehicle|null=null;
 framesRendered=0; // main.ts intro waits for this: never start (or mark seen) before a real frame
 private composerKey=''; private composerLoading=false; private composerGen=0; postReady=false; private playerShadowTrimmed=false; private appearanceSendTimer=0;
 private envTex:THREE.Texture|null=null; private appliedPixelRatio=0; private appliedW=0; private appliedH=0;
 private skidLife=new Map<any,number>(); private skidGeo:THREE.PlaneGeometry|null=null; private skidMat:THREE.MeshBasicMaterial|null=null;
 private particleTmp=V3(); private resizeTimer=0; private lastResizeApply=0;
 private dprQuery:MediaQueryList|null=null;
 private onResize=()=>{ // Leading edge + trailing coalesce: a lone resize
   // (fullscreen toggle, window snap, orientation, DPR change) applies
   // immediately instead of sitting stretched/letterboxed for 120ms;
   // a drag burst still coalesces — reallocating the drawing buffer +
   // composer targets on every event is pure GPU churn.
   if(!this.resizeTimer&&performance.now()-this.lastResizeApply>250){this.resize();return;}
   if(this.resizeTimer)return; this.resizeTimer=window.setTimeout(()=>{this.resizeTimer=0;this.resize();},120); };
 // Moving the window to a monitor with different scaling (or browser
 // zoom at the same CSS size) changes devicePixelRatio without a
 // resize event in some browsers: appliedPixelRatio then stayed stale
 // (blurry on the sharper display, fill-heavy on the weaker one).
 // A resolution matchMedia fires exactly on DPR change; re-arm it for
 // the new value each time.
 private onDprChange=()=>{this.watchDpr();this.onResize();};
 private watchDpr(){try{this.dprQuery?.removeEventListener?.('change',this.onDprChange);
   this.dprQuery=matchMedia(`(resolution: ${devicePixelRatio||1}dppx)`);
   this.dprQuery.addEventListener?.('change',this.onDprChange);}catch{/* old engine: resize event still covers most cases */}}
 private onVisibility=()=>{ this.pacer.reset(); this.last=performance.now();
   if(document.hidden){ if(this.benchmarkUntil)this.finishBenchmark(true);
     // Hidden tab may be killed without beforeunload ever firing (mobile
     // browsers, OS tab discard): the deferred idle persist would die
     // with it. Flush now, and push any dirty shared room snapshot —
     // sendRoomSnapshot also stores it locally first, so even if the
     // socket frame never lands the next join-restore carries it.
     this.flushPersist();
     if(this.roomSnapDirty)this.maybeSendRoomSnapshot(true); } };
 private onPageHide=()=>{ this.flushPersist();
   if(this.roomSnapDirty)this.maybeSendRoomSnapshot(true); };
 private particles:THREE.Points; private particlePool:ObjectPool<{pos:THREE.Vector3;vel:THREE.Vector3;life:number}>;
 private skidPool:ObjectPool<any>; private skidTimer=0; private crashAt=0; private waterToastAt=0; private stepTimer=0; private benchmarkUntil=0; fpsCap=0; debug=false; debugTimeScale=1;
 activity:any=null; eventHistory:{id:string;at:number}[]=[]; eventTimer=45; private eventCount=0;
 private weatherTimer=200; private weatherHoldUntil=0; private interactCooldown=0;
 // --- Mechanic engine (vòng C): one real gameplay run at a time, composed of
 // stages (race/carry/sequence/fishing/photo/stealth/escort/coop/hunt/...).
 // `activity` stays as the HUD-facing summary of `run` for compatibility.
 run:any=null; partnerRun:any=null; crouch=false;
 photoFlash=0; // shutter flash 1->0; st.flash was set but never rendered
 // Life systems (clothing/health/wanted/heist): persisted in save.life.
 downed=false; private downedT=0; partnerLife:{health:number;downed:boolean}|null=null;
 private downedConfiscated=false; // run already confiscated dirty money this down
 private lifeTick=0; private regenTick=0; private healthSyncAt=0; private mechGroup=new THREE.Group();
 // Fictional vehicle theft: timed hold (movement stays free), alarm/owner,
 // hot vehicle, police pursuit and chop shop. Police models are pooled and
 // only created once a pursuit actually starts (Low/menu pay nothing).
 private lockpick:any=null; private pendingTheft:any=null; private pendingChop:any=null;
 private policeUnits:{veh:Vehicle;lights:THREE.Mesh[];speed:number;phase:number}[]=[];
 private policeCapture=0; private policeEscapeT=0; private pursuitActive=false;
 private sirenTimer=0; private alarmTimer=0; private theftTick=0; private theftSeq=0;
 private ringPool:THREE.Group[]=[]; private crate:THREE.Group|null=null; private padMeshes:THREE.Group[]=[];
 private guardMeshes:THREE.Group[]=[]; private escortChar:Character|null=null; private runnerMesh:THREE.Group|null=null;
 private lastRunDef:any=null; private syncSeq=0; fixed=new FixedTimestep(1/60,4); physics=new PhysicsWorld(); streamer=new ChunkStreamer(90,3); bench=new Benchmark(); benchmarkReport:any=null;
 constructor(private container:HTMLElement,prebuilt?:{env?:Environment;city?:CityBuilder;npcs?:NPCSystem;renderer?:THREE.WebGLRenderer}){
  // Round7: main.ts constructs env/city/npcs/renderer in separate
  // yielded tasks (field initializers + WebGL context creation were
  // one 1.2s longtask at 4x throttle); defaults keep `new Game(el)`
  // working exactly as before for tests/tools.
  this.env=prebuilt?.env??new Environment();
  this.city=prebuilt?.city??new CityBuilder();
  this.npcs=prebuilt?.npcs??new NPCSystem(undefined,true);
  performance.mark('veloura:game-fields-done');this.save=this.saveSys.load();this.normalizeHousing();
  // Remapped main keys apply from the first frame (InputManager
  // translates physical->canonical; see core/systems keybinds).
  this.save.settings.keybinds=this.input.setKeybinds(this.save.settings.keybinds);
  if(this.save.position.y>30){const hd=[...HOMES].sort((a,b)=>Math.hypot(a.x-this.save.position.x,a.z-this.save.position.z)-Math.hypot(b.x-this.save.position.x,b.z-this.save.position.z))[0];this.save.position={x:hd.x,y:0,z:hd.z+2.4};}this.appearance=reconcileWornAppearance(sanitizeAppearance(this.save.appearance),this.life());this.save.appearance={...this.appearance};
  this.money=this.save.money;this.xp=this.save.xp;this.level=this.save.level;this.pos.set(this.save.position.x,this.save.position.y,this.save.position.z);
  this.restoreDowned();
  this.quality=new QualityManager(this.save.settings.quality||'auto',this.save.settings.customQuality,this.save.settings.autoLevel);this.fpsCap=Math.min(240,Math.max(0,Math.round(this.save.settings.fpsCap||0)));this.audio.configure({music:this.save.settings.music,sfx:this.save.settings.sfx,ambient:this.save.settings.ambientVolume,master:this.save.settings.masterVolume,muted:this.save.settings.audioMuted},false);this.audio.onSettingsChanged=a=>{this.save.settings.music=a.music;this.save.settings.sfx=a.sfx;this.save.settings.ambientVolume=a.ambient;this.save.settings.masterVolume=a.master;this.save.settings.audioMuted=a.muted;this.persist();};
  this.renderer=prebuilt?.renderer??new THREE.WebGLRenderer({antialias:true,stencil:false,powerPreference:'high-performance'});this.renderer.domElement.className='game';
  this.renderer.shadowMap.enabled=true;this.renderer.shadowMap.type=THREE.PCFSoftShadowMap;this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.05;
  this.renderer.outputColorSpace=THREE.SRGBColorSpace;container.appendChild(this.renderer.domElement);performance.mark('veloura:game-renderer');
  // WebGL context loss (GPU driver reset, GPU hang, too many contexts):
  // without this the canvas froze black while the sim kept running —
  // online, the player kept moving server-side, blind. preventDefault
  // allows the browser to restore the context; three re-inits its GL
  // state on restore, and the loop gates on contextLost meanwhile.
  this.renderer.domElement.addEventListener('webglcontextlost',e=>{
   e.preventDefault();this.contextLost=true;
   this.toast('Đồ họa bị gián đoạn (GPU). Đang chờ khôi phục — nếu lâu, hãy tải lại trang.');});
  this.renderer.domElement.addEventListener('webglcontextrestored',()=>{
   this.contextLost=false;this.last=performance.now();
   // Composer render targets hold dead GL objects after a restore:
   // drop the chain (direct render meanwhile) and let applyQuality
   // rebuild it; force a shadow refresh on the fresh context.
   this.disposeComposer();this.appliedW=0;this.applyQuality(true);
   this.env.forceShadowRefresh();
   this.toast('Đồ họa đã khôi phục.');});
  // Accumulate draw calls/triangles across shadow + every post pass.
  // With autoReset on, info.render only describes the LAST pass (the
  // fullscreen OutputPass quad: 1 call / 1 triangle) — a lying profiler.
  this.renderer.info.autoReset=false;
  // Production: shader error diagnostics (getProgramInfoLog /
  // getShaderInfoLog / LINK_STATUS on first use of every program)
  // synchronously wait for link completion — measured as multi-second
  // main-thread stalls on weak GPUs / SwiftShader during entry.
  this.renderer.debug.checkShaderErrors=false;
  this.camera=new THREE.PerspectiveCamera(58,innerWidth/innerHeight,.1,1600);this.camera.position.set(0,8,34);
  // IBL is owned by environment.ts: a painted-canvas fallback now, the CC0
  // sunset HDRI once it loads (env.hdriTex). Game must NOT overwrite it with
  // RoomEnvironment (indoor studio light on an outdoor sunset city, and it
  // disposed the fallback + fought applyQuality/preset swaps). envTex only
  // remembers the fallback so applyQuality can restore it when reflection
  // is toggled back on before the HDRI arrives.
  this.envTex=this.env.scene.environment;
  // Weather wiring (r12): puddles sit on real ground, thunder follows
  // the visual lightning flash instead of its own random timer.
  this.env.groundHeightFn=(x,z)=>surfaceHeight(x,z);
  this.env.onLightning=d=>{if(this.playing)this.audio.thunder(d);};
  this.audio.setExternalThunder(true);
  // Deferred world build: constructor returns after renderer/menu/intro can
  // paint. City districts, NPCs, player and vehicles are built in budgeted
  // slices from scheduleWorldBuild(); gameplay entry waits for worldReady.
  this.env.scene.add(this.city.group);this.env.scene.add(this.npcs.group);
  this.marker=this.createMarker();this.env.scene.add(this.marker);this.applyObjectiveColors();
  const pGeo=new THREE.BufferGeometry();const pAttr=new THREE.Float32BufferAttribute(new Float32Array(300*3),3);pAttr.setUsage(THREE.DynamicDrawUsage);pGeo.setAttribute('position',pAttr);pGeo.setDrawRange(0,0);
  this.particles=new THREE.Points(pGeo,new THREE.PointsMaterial({color:0xffffff,size:.16,transparent:true,opacity:.75}));this.env.scene.add(this.particles);
  this.particlePool=new ObjectPool(()=>({pos:V3(),vel:V3(),life:0}),p=>{p.life=0;},120,{max:300});
  { // One shared geometry+material for every skid mark (opacity was set
  // to the same constant per mark, so per-mark materials bought nothing).
  this.skidGeo=new THREE.PlaneGeometry(.28,1.4);
  this.skidMat=new THREE.MeshBasicMaterial({color:0x111111,transparent:true,opacity:.32,depthWrite:false});
  const geo=this.skidGeo,mat=this.skidMat;
  this.skidPool=new ObjectPool(()=>{const m=new THREE.Mesh(geo,mat);m.rotation.x=-Math.PI/2;m.visible=false;this.env.scene.add(m);return m;},
    m=>{m.visible=false;},40,{max:80,dispose:m=>{this.env.scene.remove(m);}});}
  this.loadCampaignMission();this.voice=new VoiceChat(this.net,m=>this.toast(m));
  this.env.scene.add(this.mechGroup);this.env.scene.add(this.housingGroup);
  this.net.onSnapshot=s=>this.applySnapshot(s);this.net.onNotice=m=>this.handleNotice(m);this.net.onError=m=>{this.netError=m;this.toast(m);};this.net.onStatus=st=>{if(st==='connected')this.netError='';};this.net.onSignal=(from,data)=>this.handleSignal(from,data);this.net.onHousing=(from,data)=>this.handleHousingData(from,data);this.net.onRoomSnapshot=(snap,conflicts)=>this.onRoomSnapshot(snap,conflicts);
  this.bindPointer();
  // Menu interaction (clicks/keys while boot slices run) briefly holds
  // the world build so UI response never queues behind a build slice.
  const bootHold=()=>{if(this.inMenu&&!this.worldReady)this.bootHoldUntil=performance.now()+700;};
  addEventListener('pointerdown',bootHold);addEventListener('keydown',bootHold);
  this.resize();addEventListener('resize',this.onResize);this.watchDpr();document.addEventListener('visibilitychange',this.onVisibility);this.applyQuality();this.last=performance.now();this.loop();this.scheduleWorldBuild();this.precompileShaders();addEventListener('beforeunload',()=>this.flushPersist());addEventListener('pagehide',this.onPageHide);
 }
 /** Boot slice budget per macrotask. Never downgrades an entry boost:
  *  hideIntro used to call setBootBudget(8) and silently cancel the
  *  entry click's boostBoot, trickling boot at ~9.6ms slices. */
 setBootBudget(ms:number){if(this.entryBoost&&!this.worldReady)return;
  this.bootBudgetMs=Math.max(1,Math.min(16,ms));}
 /** Entry click: stop holding boot for menu interaction and build at
  *  full throughput behind the intro/entryWait (both are compositor
  *  CSS, so long JS slices do not judder them), so a weak machine
  *  reaches worldReady as fast as possible instead of trickling. */
 boostBoot(){this.bootHoldUntil=0;this.entryBoost=true;this.bootBudgetMs=16;}
 private scheduleWorldBuild(){
  const t0=performance.now();
  // One cooperative work generator for the whole boot: city chunks, NPCs,
  // hero prewarm, player, vehicles (one per slice), props. Every stage
  // yields on a ~6ms time budget, and the driver below spends at most
  // ~8ms per frame, so menu/intro keep animating instead of freezing on
  // district-sized blocks (measured 100ms-2s per slice before).
  const self=this;
  function* work():Generator<string,void,void>{
   const city=yield* buildCitySteps();
   self.city=city;self.env.scene.add(city.group);
   city.colliders.forEach(c=>self.colliders.insert(c));self.npcs.setColliders(city.colliders);self.streamLod=-1;
   // Query radius from the largest collider diagonal (+vehicle reach):
   // the old fixed 48m scanned 25 hash cells + hundreds of candidates
   // per fixed step for a 0.35m player capsule.
   self.colliderQueryR=Math.min(48,Math.max(14,...city.colliders.map(c=>Math.hypot(c.hw,c.hd)))+6);
   yield 'npcs';
   yield* self.npcs.buildSteps();
   self.polishNpcPlates();
   yield 'hero-prewarm';
   self.npcs.prewarmHeroes(); // GLB loads async during menu, not gameplay
   yield 'player';
   self.player=new Character(self.appearance,self.save.name,{lod:['potato','verylow','low'].includes(self.quality.level)}); // weak preset: load decimated GLB first, no full->LOD double load
   self.player.group.position.copy(self.pos);
   self.env.scene.add(self.player.group);self.player.nameTag.visible=false;self.player.group.visible=!self.inMenu;
   yield* self.createLocalVehiclesSteps();
   yield 'props';
   self.buildMechProps();
   yield 'props';
   self.buildHomeDoors();
   yield 'shaders';
   yield* self.warmupVisibleSteps();
  }
  const it=work();
  // Real progress for the entryWait bar: stage floors from measured
  // stage shares (textures ~7%, city ~55%, finish ~8%, npcs ~13%,
  // player/vehicles/props the rest) blended with slice count, always
  // monotonic so the bar never runs backwards.
  const stageFloor=(s:string)=>s==='textures'?.02:s==='terrain'?.08
   :s==='Trung Tâm Ánh Dương'?.16:s==='plaza material'||s==='plaza south'?.24
   :s==='Phố Cũ Vĩnh An'?.32:s==='Vịnh Lam'||s==='beach life layer'?.4
   :s==='Đèo Hải Vân'||s==='ridge'?.48:s==='Cảng Đông Thành'?.54
   :s==='Ngoại Ô An Bình'?.58:s==='Outer expansion'||s==='district identity'?.62
   :s==='finish'?.66:s==='npcs'?.76:s==='hero-prewarm'?.86:s==='player'?.89
   :s==='vehicles'?.92:s==='props'?.95:s==='shaders'?.97:.1;
  const stageLabel=(s:string)=>s==='textures'?'Đang tải chất liệu thành phố'
   :s==='terrain'?'Đang dựng địa hình Vịnh Dương'
   :s==='finish'?'Đang ghép các khu phố'
   :s==='npcs'?'Đang gọi cư dân Vịnh Dương'
   :s==='hero-prewarm'||s==='player'?'Đang chuẩn bị nhân vật'
   :s==='vehicles'?'Đang đưa xe ra phố'
   :s==='props'?'Đang hoàn thiện điểm đến'
   :s==='shaders'?'Đang làm nóng đồ họa'
   :s==='chunk'||s==='ridge'?'Đang dựng thành phố'
   :'Đang dựng '+s;
  // MessageChannel macrotasks avoid the 4ms nested-setTimeout clamp
  // that capped boot duty cycle at ~70% (9.6ms work / 4ms idle).
  const channel=typeof MessageChannel!=='undefined'?new MessageChannel():null;
  const scheduleTick=()=>{if(channel)channel.port2.postMessage(0);
   else setTimeout(tick,0);};
  const tick=()=>{
   if(this.disposed||this.bootError)return;
   if(performance.now()<this.bootHoldUntil){setTimeout(tick,50);return;}
   const frameStart=performance.now();
   // Entry (intro/entryWait on screen, both compositor CSS): spend
   // 24ms slices. The old 42ms budget + one overshooting generator
   // slice (a single compile/collect step) crossed the 50ms longtask
   // line and starved input/paint between macrotasks; MessageChannel
   // scheduling already removed the timer clamp that motivated 42,
   // so 24 keeps near-full duty cycle without longtask-sized tasks.
   // Menu idle: adaptive, keep interaction smooth.
   const budget=this.entryBoost?24
     :this.bootBudgetMs<=2?this.bootBudgetMs
     :Math.max(this.bootBudgetMs,Math.min(16,this.frameEmaMs*.6));
   let done=false;
   try{
    while(performance.now()-frameStart<budget){
     const s0=performance.now();const r=it.next();
     const ms=performance.now()-s0;
     this.bootSlices++;
     if(ms>this.bootSliceMaxMs)this.bootSliceMaxMs=Math.round(ms);
     if(r.done){done=true;break;}
     this.bootStage=String(r.value);
     // bootMs[stage] = worst slice of that stage, not the last one.
     if(ms>(this.bootMs[this.bootStage]??0))this.bootMs[this.bootStage]=Math.round(ms);
     const p=Math.max(stageFloor(this.bootStage),
       Math.min(.97,this.bootSlices/480));
     if(p>this.bootProgress)this.bootProgress=p;
     this.bootStageLabel=stageLabel(this.bootStage);
    }
   }catch(e:any){
    // A throwing boot slice used to kill the tick silently and entry
    // waited forever on 'Đang vào Vịnh Dương'. Surface it instead:
    // entryWait shows the error with a retry (reload) button.
    this.bootError=String(e?.message||e||'lỗi dựng thế giới');
    this.bootStage='error';this.bootStageLabel='Dựng thế giới gặp lỗi';
    console.error('[veloura] boot failed at stage',this.bootStage,e);
    this.worldReadyReject(new Error('boot-failed: '+this.bootError));
    return;
   }
   if(!done){scheduleTick();return;}
   this.bootStage='ready';this.bootProgress=1;
   this.bootStageLabel='Vịnh Dương đã sẵn sàng';
   this.bootMs.total=Math.round(performance.now()-t0);
   this.bootMs.sliceMax=this.bootSliceMaxMs;this.bootMs.slices=this.bootSlices;
   this.city.evictEnabled=true; // far-geometry GPU eviction only once playing
   this.worldReady=true;this.worldReadyResolve();
  };
  if(channel)channel.port1.onmessage=()=>tick();
  // Let the first menu/intro frame paint before any heavy slice.
  requestAnimationFrame(()=>requestAnimationFrame(tick));
 }
 shaderWarmup={done:0,total:0}; private warmDepthMats:THREE.Material[]=[];
 // r35 variant coverage: warm items retained so adjacent-preset /
 // late-HDRI program variants can compile sliced in the background
 // instead of as one preset-change / HDRI-adoption frame hitch.
 private warmItems:any[]=[]; private warmQueue:Generator<string,void,void>[]=[];
 private hdriWarmDone=false; private hdriWarmQueued=false; private hdriWaitSince=0;
 private warmPumpAt=0; // menu warm-queue pump throttle (see loopFrame)
 private pendingShadowRefresh=0;
 /** Sliced shader/texture warmup for the materials visible at the
  *  menu plaza + save spawn, run as the last boot stage so entry
  *  progress covers it. NEVER whole-scene compileAsync: compile()
  *  synchronously creates every program (423 unique materials) and
  *  measured as a single 10-14s main-thread longtask during entry
  *  on SwiftShader/weak GPUs — the 'intro xong kẹt Đang vào Vịnh
  *  Dương' freeze. First-frame visible materials only (~dozens);
  *  the rest compile spread out as districts stream in. */
 private *warmupVisibleSteps():Generator<string,void,void>{
  // r14: compile EXACT program variants. The old warmup compiled every
  // material on a plain PlaneGeometry Mesh, but three's program cache
  // key also depends on the OBJECT/geometry: skinning (GLB player/hero),
  // instancing (puddles/particles), vertexAlphas (RGBA colour attr),
  // vertexTangents, morphs, pointsUvs. Those variants were therefore
  // NOT warmed and compiled on the first gameplay frames instead
  // (measured: 68 programs warmed, 128 by centre entry; click->HUD
  // blocked ~12-20s on SwiftShader). Shadow-depth programs were never
  // compiled either (compile() only prepares colour materials), and
  // weather-hidden env objects (rain/stars/puddles/moon) compiled at
  // the first weather/night change. Now: representative real objects,
  // deduped by variant key, compiled through same-kind proxies sharing
  // the real geometry/material (compile never renders, so no upload),
  // plus mirrored depth materials for casters under a render target
  // (shadow maps render to an RT: no tone-mapping define).
  type WarmItem={mat:THREE.Material;geo:THREE.BufferGeometry|null;
   kind:'mesh'|'skinned'|'instanced'|'points'|'sprite'|'line';
   cast:boolean;customDepth?:THREE.Material;
   skeleton?:THREE.Skeleton;bindMatrix?:THREE.Matrix4};
  const items=new Map<string,WarmItem>();
  const addObject=(o:THREE.Object3D)=>{
   const mesh=o as THREE.Mesh;
   const isPoints=!!(o as any).isPoints,isSprite=!!(o as any).isSprite;
   if(!mesh.isMesh&&!isPoints&&!isSprite&&!(o as any).isLine)return;
   const geo=(mesh.geometry as THREE.BufferGeometry|undefined)??null;
   const kind:WarmItem['kind']=isSprite?'sprite':isPoints?'points'
    :(o as any).isLine?'line':(mesh as any).isSkinnedMesh?'skinned'
    :(mesh as any).isInstancedMesh?'instanced':'mesh';
   const colorAttr=geo?.attributes?.color;
   const variant=kind+'|'+(colorAttr&&colorAttr.itemSize===4?'va':'')
    +((mesh as any).instanceColor?'|ic':'')
    +(geo?.attributes?.tangent?'|tg':'')
    +(geo?.morphAttributes?.position?'|mo':'')
    +(geo?.attributes?.uv?'|uv':'');
   const mats=Array.isArray(mesh.material)?mesh.material:[mesh.material];
   for(const mat of mats){
    if(!mat)continue;
    // Dedupe by program-relevant signature, not material identity:
    // hundreds of standard materials differ only in colour/texture
    // instance and share one program; compiling each (colour + depth
    // + spot variant) stretched boot from ~8s to ~27s on SwiftShader
    // for 8 extra unique programs. Signature mirrors the material
    // inputs of three's getParameters; a too-coarse bucket only risks
    // one material compiling at first sight, never wrong rendering.
    const mm=mat as any;
    const has=(k:string)=>mm[k]?'1':'0';
    const sig=mat.type+'|'+(mm.customProgramCacheKey?.()??'')
     +'|'+['map','alphaMap','lightMap','aoMap','emissiveMap','bumpMap',
       'normalMap','displacementMap','roughnessMap','metalnessMap',
       'envMap','gradientMap','clearcoatMap','clearcoatNormalMap',
       'clearcoatRoughnessMap','iridescenceMap','sheenColorMap',
       'sheenRoughnessMap','specularMap','specularColorMap',
       'specularIntensityMap','transmissionMap','thicknessMap',
       'anisotropyMap'].map(has).join('')
     +'|'+(mm.alphaTest>0?'at':'')+(mm.vertexColors?'vc':'')
     +(mm.clearcoat>0?'cc':'')+(mm.iridescence>0?'ir':'')
     +(mm.sheen>0?'sh':'')+(mm.anisotropy>0?'an':'')
     +(mm.transmission>0?'tm':'')+(mm.dispersion>0?'dp':'')
     +(mm.alphaHash?'ah':'')+(mm.normalMapType===1?'nmo':'')
     +(mm.flatShading?'fs':'')+(mm.transparent?'tr':'')
     +(mm.fog===false?'nf':'')+(mm.toneMapped===false?'nt':'')
     +(mm.wireframe?'wf':'')+(mm.dithering?'di':'')
     +'|'+mat.side+'|'+mat.blending+'|'+(mm.combine??'')
     +'|'+(mm.map?.channel??'')+'|'+(mm.normalMap?.channel??'')
     +'|'+(mm.defines?JSON.stringify(mm.defines):'')
     +(mm.isShaderMaterial?'|'+mm.vertexShader.length+':'+mm.fragmentShader.length:'');
    const key=sig+'|'+variant;
    const prev=items.get(key);
    if(prev){prev.cast=prev.cast||!!mesh.castShadow;
     if(!prev.customDepth&&mesh.customDepthMaterial)
      prev.customDepth=mesh.customDepthMaterial as THREE.Material;
     continue;}
    items.set(key,{mat,geo,kind,cast:!!mesh.castShadow,
     customDepth:mesh.customDepthMaterial as THREE.Material|undefined,
     skeleton:(mesh as THREE.SkinnedMesh).skeleton,
     bindMatrix:(mesh as THREE.SkinnedMesh).bindMatrix});}};
  // Collect only QUEUES object refs here; the signature building in
  // addObject (per-mesh string keys over thousands of city/NPC meshes)
  // ran as one unyielded block inside the first warmup slice —
  // measured 549ms worst 'shaders' slice on SwiftShader (the boot
  // longtask). Queueing is a cheap traverse; signatures are built
  // sliced below, before any compile.
  const pending:THREE.Object3D[]=[];
  const collect=()=>{this.env.scene.traverse(o=>{
   if((o as THREE.Mesh).visible)pending.push(o);});};
  try{
   // instant=true: the budgeted flip-on queue would otherwise leave
   // most plaza/spawn cells invisible-flagged at collect time, and
   // their programs compiled on the first gameplay frames instead.
   this.city.updateStreaming(0,40,118,0,0,true);collect();
   if(Math.hypot(this.pos.x,this.pos.z-40)>30){
    this.city.updateStreaming(this.pos.x,this.pos.z,118,0,0,true);collect();
    this.city.updateStreaming(0,40,118,0,0,true);}
   // Player/near vehicles are hidden in the menu but visible at entry.
   const extra=(root:THREE.Object3D|undefined)=>root?.traverse(o=>pending.push(o));
   extra(this.player?.group);
   // NPC/traffic group is hidden in the menu, so visible-only collect
   // missed every crowd material: they compiled at entry (boot
   // preset) and again on the first preset switch (+39 programs
   // measured Low->Medium). Signature dedupe keeps this cheap.
   extra(this.npcs.group);
   for(const v of this.vehicles.values())
    if(Math.hypot(v.group.position.x-this.pos.x,v.group.position.z-this.pos.z)<60)
     extra(v.group);
   // Env/weather roots regardless of visible flag: rain, stars, moon,
   // puddles, clouds, birds, far ridges, marker, doors, props. Their
   // first visible frame is a weather/night transition or entry, and
   // a program compile there reads as a hitch. City/NPC subtrees stay
   // visible-only above (far districts compile as they stream in).
   const skip=new Set<THREE.Object3D>([this.city.group,this.npcs.group]);
   if(this.player)skip.add(this.player.group);
   for(const v of this.vehicles.values())skip.add(v.group);
   for(const child of this.env.scene.children)
    if(!skip.has(child))child.traverse(o=>pending.push(o));
  }catch{/* warmup is an optimisation, never a blocker */}
  // Sliced signature pass: yield BEFORE the next object once the
  // slice budget is spent, so no slice contains budget+overshoot.
  let sliceT=performance.now();
  for(const o of pending){
   if(performance.now()-sliceT>4){yield 'shaders';sliceT=performance.now();}
   try{addObject(o);}catch{/* one bad object must not kill warmup */}}
  pending.length=0;
  const list=[...items.values()];this.shaderWarmup={done:0,total:list.length};
  this.warmItems=list;
  this.bootMs.warmItems=list.length;
  const tmp=new THREE.Scene();
  tmp.fog=this.env.scene.fog;
  const sun=new THREE.DirectionalLight(0xffffff,3);sun.castShadow=true;
  tmp.add(sun,sun.target,new THREE.HemisphereLight(0xaec4d8,0x4c5040,.6),
    new THREE.AmbientLight(0xdfe8f0,.055));
  const spots:THREE.SpotLight[]=[];
  for(const sx of[-1,1]){const spot=new THREE.SpotLight(0xffe2ae,0,48,.47,.55,1.15);
   spot.position.set(sx,2,0);spot.target.position.set(sx*1.4,1,20);
   spot.visible=false;spots.push(spot);tmp.add(spot,spot.target);}
  // Program-variant config: the cache key includes render-target
  // presence (tone mapping / output colour space), environment
  // CubeUV height, shadow-map type and light counts. A preset change
  // flips several at once (Low direct+canvas+PCF -> Medium
  // RT+HDRI+PCF -> High RT+HDRI+PCFSoft), so warming only the boot
  // preset left +36 programs to compile inside the first frame after
  // a Low->Medium switch (measured). Warm the boot preset AND its
  // neighbours (Auto steps one level at a time; the settings UI
  // switch is usually adjacent too), sliced like everything else.
  // Compile under the environment gameplay will actually use:
  // reflection presets get the HDRI, Low keeps the canvas env.
  type WarmCfg={rt:boolean;env:THREE.Texture|null;shadowType:THREE.ShadowMapType;spots:boolean};
  const cfgFor=(q:{post:boolean;reflection:boolean;shadow:number}):WarmCfg=>({
   rt:q.post,spots:false,
   env:q.reflection?(this.env.hdriTex||this.envTex||this.env.scene.environment)
     :(this.envTex||this.env.scene.environment),
   shadowType:q.shadow>1024?THREE.PCFSoftShadowMap:THREE.PCFShadowMap});
  const dummyRT=new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType});
  const liveShadowType=this.quality.settings.shadow>1024
   ?THREE.PCFSoftShadowMap:THREE.PCFShadowMap;
  let curCfg:WarmCfg=cfgFor(this.quality.settings);
  const applyCfg=()=>{tmp.environment=curCfg.env;
   for(const s of spots)s.visible=curCfg.spots;
   this.renderer.shadowMap.type=curCfg.shadowType;
   this.renderer.setRenderTarget(curCfg.rt?dummyRT:null);};
  // NEVER yield with a variant config applied: menu/gameplay frames
  // render between boot slices and must see the live render target
  // (null) and live shadow type, or a frame renders into the 4x4
  // dummy RT / compiles materials under the wrong shadow variant.
  const restoreCfg=()=>{for(const s of spots)s.visible=false;
   this.renderer.shadowMap.type=liveShadowType;
   this.renderer.setRenderTarget(null);};
  const checkpoint=function*(){if(performance.now()-sliceT>4){
   restoreCfg();yield 'shaders';sliceT=performance.now();applyCfg();}};
  applyCfg();
  const programs=new Set<any>();
  const noteProgram=(mat:THREE.Material)=>{try{
   const prog=(this.renderer as any).properties?.get(mat)?.currentProgram;
   if(prog)programs.add(prog);}catch{/* diagnostics only */}};
  const proxyFor=(it:WarmItem,mat:THREE.Material):THREE.Object3D=>{
   const geo=it.geo??new THREE.PlaneGeometry(1,1);
   switch(it.kind){
    case 'skinned':return new THREE.SkinnedMesh(geo,mat);
    case 'instanced':return new THREE.InstancedMesh(geo,mat,1);
    case 'points':return new THREE.Points(geo,mat as THREE.PointsMaterial);
    case 'sprite':return new THREE.Sprite(mat as THREE.SpriteMaterial);
    case 'line':return new THREE.Line(geo,mat);
    default:return new THREE.Mesh(geo,mat);}};
  const compileItem=(it:WarmItem,mat:THREE.Material,scene=tmp)=>{
   const proxy=proxyFor(it,mat);scene.add(proxy);
   const c0=performance.now();
   try{this.renderer.compile(scene,this.camera);noteProgram(mat);
    const cms=performance.now()-c0;
    if(cms>(this.bootMs.warmSlowMs??0)){this.bootMs.warmSlowMs=Math.round(cms);
     (this.bootMs as any).warmSlow=it.kind+'/'+mat.type;}}
   finally{scene.remove(proxy);
    if((proxy as THREE.InstancedMesh).isInstancedMesh)
     (proxy as THREE.InstancedMesh).dispose();}};
  const isLit=(m:any)=>!!(m.isMeshStandardMaterial||m.isMeshPhongMaterial
   ||m.isMeshLambertMaterial||m.isMeshToonMaterial);
  // One variant pass over the deduped list, sliced yield-before-item.
  const compilePass=function*(cfg:WarmCfg,litOnly=false){
   curCfg=cfg;applyCfg();sliceT=performance.now();
   for(const it of list){
    if(litOnly&&!isLit(it.mat))continue;
    yield* checkpoint();
    try{compileItem(it,it.mat);}catch{/* one bad material must not kill warmup */}}
   restoreCfg();};
  for(let i=0;i<list.length;i++){
   const it=list[i];
   yield* checkpoint();
   try{
    compileItem(it,it.mat);
    const sm=it.mat as THREE.MeshStandardMaterial;
    for(const tex of[sm.map,sm.normalMap,sm.roughnessMap,sm.emissiveMap])
     if(tex)this.renderer.initTexture(tex);
   }catch{/* one bad material must not kill warmup */}
   this.shaderWarmup.done=i+1;
  }
  restoreCfg();
  // Shadow-depth variants for casters, mirrored the way
  // WebGLShadowMap.getDepthMaterial builds them (RGBA packing, flipped
  // side, alphaMap/alphaTest/map copied; customDepthMaterial as-is).
  // Depth renders into the shadow-map RT, so compile under an RT even
  // on direct presets or the tone-mapping define mismatches.
  try{
   curCfg={...cfgFor(this.quality.settings),rt:true,spots:false};
   applyCfg();sliceT=performance.now();
   // Shadow pass runs BEFORE setupLights in renderer.render, so
   // depth programs are keyed with zero lights; compiling them in
   // the lit tmp scene warmed a variant the shadow pass never uses.
   const depthTmp=new THREE.Scene();depthTmp.fog=this.env.scene.fog;
   const depthSun=new THREE.DirectionalLight(0xffffff,1);
   depthSun.castShadow=true;depthSun.position.set(0,50,0);
   depthTmp.add(depthSun,depthSun.target);
   const seenDepth=new Set<string>();
   for(const it of list){
    if(!it.cast||it.kind==='points'||it.kind==='sprite'||it.kind==='line')
     continue;
    const src=it.mat as THREE.MeshStandardMaterial;
    const custom=it.customDepth;
    const key=custom?custom.uuid+'|'+it.kind+'|'+(it.geo?.morphAttributes?.position?'mo':'')
     :[it.kind,src.side,src.alphaTest>0?'at':'',src.map?'map':'',
       src.alphaMap?'am':'',src.displacementMap?'dm':'',
       it.geo?.morphAttributes?.position?'mo':''].join('|');
    if(seenDepth.has(key))continue;seenDepth.add(key);
    yield* checkpoint();
    try{
     const depthMat=custom??new THREE.MeshDepthMaterial({
      depthPacking:THREE.RGBADepthPacking,
      side:src.shadowSide??(src.side===THREE.DoubleSide?THREE.DoubleSide
       :src.side===THREE.BackSide?THREE.FrontSide:THREE.BackSide),
      alphaMap:src.alphaMap??null,alphaTest:src.alphaTest||0,
      map:src.map??null,displacementMap:src.displacementMap??null,
      displacementScale:src.displacementScale??1,
      displacementBias:src.displacementBias??0});
     // Render (not compile) the proxy into the 4x4 RT: the shadow
     // pass keys depth programs with zero lights but
     // shadowMapEnabled=true, a state compile() cannot reproduce
     // (its shadows list comes from scene lights). One tiny render
     // per depth variant runs the real shadow pass sliced at boot.
     // Small stand-in geometry: the depth program key only depends
     // on kind/morph/displacement/alpha inputs, not the real merged
     // cell — rendering that (up to ~32k tri + first buffer upload)
     // was the worst remaining warmup slice. Morph attributes are
     // copied so morph variants still key correctly.
     let smallGeo:THREE.BufferGeometry=new THREE.PlaneGeometry(1,1);
     if(it.geo?.morphAttributes?.position){
      smallGeo.morphAttributes=it.geo.morphAttributes;
      smallGeo.morphTargetsRelative=it.geo.morphTargetsRelative;}
     const proxy=proxyFor({...it,geo:smallGeo},depthMat);
     proxy.castShadow=true;proxy.frustumCulled=false;
     if(it.kind==='skinned'&&it.skeleton)
      (proxy as THREE.SkinnedMesh).bind(it.skeleton,it.bindMatrix);
     depthTmp.add(proxy);
     try{this.renderer.render(depthTmp,this.camera);noteProgram(depthMat);}
     finally{depthTmp.remove(proxy);
      if((proxy as THREE.InstancedMesh).isInstancedMesh)
       (proxy as THREE.InstancedMesh).dispose();}
     // Retain, never dispose: disposing the sole holder of a depth
     // program variant releases the program, and the first shadow
     // pass would recompile exactly what warmup just paid for.
     if(!custom)this.warmDepthMats.push(depthMat);
    }catch{/* one bad caster must not kill warmup */}
   }
   // The depth renders allocated depthSun's shadow-map RT; the light
   // is warmup-local, so free it (programs stay via warmDepthMats).
   try{depthSun.shadow.dispose();(depthSun.shadow as any).map=null;
    (depthSun.shadow as any).mapPass=null;}catch{/* warmup only */}
   restoreCfg();
  }catch{restoreCfg();/* warmup is an optimisation, never a blocker */}
  // Night-driving variant: light COUNT is part of every lit material's
  // program cache key, so the first time headlights switch on (own car
  // = 2 SpotLights) every visible material swapped to an uncompiled
  // variant in one frame — the night-entry hitch. Compile that variant
  // here, sliced, for lit materials only (basic/sprite/points/shader
  // materials have no light loop and gain nothing).
  try{
   yield* compilePass({...cfgFor(this.quality.settings),spots:true},true);
  }catch{restoreCfg();/* warmup is an optimisation, never a blocker */}
  // Other-preset variants (r35): only three distinct program cfgs
  // exist across all presets — direct+canvas+PCF (potato..low),
  // RT+HDRI+PCF (medium), RT+HDRI+PCFSoft (high..cinematic) — so
  // warm the two the boot preset is not, sliced behind menu/intro.
  // Any preset switch (Auto step or settings jump) then lands on
  // cached programs. Background queue, in priority order: the
  // direct+HDRI transition variants (menu backdrop and the frames
  // while the composer chunk loads after a switch to post — bench
  // showed +33 programs compiling there), then other presets'
  // night-spot variants.
  try{
   const cur=cfgFor(this.quality.settings);
   const canonical=(['low','medium','high'] as const)
    .map(l=>QUALITY[l])
    .filter(q=>{const c=cfgFor(q);
     return c.rt!==cur.rt||c.env!==cur.env||c.shadowType!==cur.shadowType;});
   this.bootMs.warmNeighbours=canonical.length;
   for(const q of canonical){
    // Reflection variant without the HDRI yet would compile the
    // canvas-env variant gameplay never uses; queueHdriWarm below
    // compiles the real one when the HDRI lands.
    if(q.reflection&&!this.env.hdriTex)continue;
    yield* compilePass(cfgFor(q));}
   if(this.env.hdriTex)this.hdriWarmDone=true;
   // qa8h-r4: HDRI is lazy (reflection presets only). Queueing the
   // HDRI warm on Low burned background slices waiting 30s for a
   // texture that now never loads, then set hdriWarmDone so a later
   // Medium switch adopted the HDRI unwarmed (recompile hitch).
   // The loop queues it when the texture actually lands.
   else if(this.quality.settings.reflection)this.queueHdriWarm();
   for(const shadow of[1024,2048])
    this.warmQueue.push(this.backgroundWarmPass(
     {rt:false,reflection:true,shadow,spots:false}));
   for(const q of canonical)
    this.warmQueue.push(this.backgroundWarmPass(
     {rt:q.post,reflection:q.reflection,shadow:q.shadow,spots:true},true));
  }catch{restoreCfg();/* warmup is an optimisation, never a blocker */}
  // Upload every city texture now (sliced), not on first sight of its
  // district: a 1024px canvas/CC0 texture + mipmap generation landing
  // mid-drive is a visible hitch, and these textures stay resident for
  // the whole session anyway. CC0 files still in flight (no image yet)
  // upload when they arrive; nothing to do for them here.
  try{
   const texes=new Set<THREE.Texture>();
   const cityMeshes:THREE.Object3D[]=[];
   this.city.group.traverse(o=>cityMeshes.push(o));
   sliceT=performance.now();
   for(const o of cityMeshes){
    if(performance.now()-sliceT>4){yield 'shaders';sliceT=performance.now();}
    const m=(o as THREE.Mesh).material;
    for(const x of(Array.isArray(m)?m:m?[m]:[])){const sm=x as any;
     for(const k of['map','normalMap','roughnessMap','metalnessMap',
       'emissiveMap','aoMap','bumpMap','alphaMap'])
      if(sm[k]?.image?.width>0)texes.add(sm[k]);}}
   sliceT=performance.now();
   for(const tex of texes){
    if(performance.now()-sliceT>4){yield 'shaders';sliceT=performance.now();}
    try{this.renderer.initTexture(tex);}catch{/* never a blocker */}
   }
   this.bootMs.cityTextures=texes.size;
  }catch{/* warmup is an optimisation, never a blocker */}
  restoreCfg();dummyRT.dispose();
  // compile() only creates programs; the link/first-use wait is what
  // froze the first frame for seconds (getProgramParameter inside
  // getUniforms). With KHR_parallel_shader_compile the driver links
  // on worker threads — poll isReady() in boot slices (progress bar
  // keeps moving) instead of paying the wait inside frame one.
  // Capped: a driver without real parallel compile must not hang entry.
  try{
   const progList=[...programs];
   const waitStart=performance.now();
   let readyCount=0;
   while(performance.now()-waitStart<20000){
    readyCount=0;
    for(const p of progList)if(p.isReady())readyCount++;
    this.shaderWarmup.done=list.length;
    if(readyCount>=progList.length)break;
    yield 'shaders';
   }
   this.bootMs.shaderWait=Math.round(performance.now()-waitStart);
   this.bootMs.programsReady=readyCount;
   this.bootMs.programsTotal=progList.length;
  }catch{/* isReady is an optimisation, never a blocker */}
 }
 /** Background variant pass (r35): same deduped warm items, compiled
  *  sliced by pumpWarmQueue during menu/pause/headroom frames.
  *  Resolves the HDRI at run time (waiting bounded for it) so a pass
  *  queued before the HDRI landed still compiles the real variant.
  *  Restores live render target/shadow type before every yield. */
 private *backgroundWarmPass(req:{rt:boolean;reflection:boolean;shadow:number;spots:boolean},
   litOnly=false):Generator<string,void,void>{
  const list=this.warmItems;if(!list.length)return;
  const wait0=performance.now();
  while(req.reflection&&!this.env.hdriTex&&this.env.hdriRequested
   &&performance.now()-wait0<30000)
   yield 'wait'; // sentinel: pump must not spin its budget re-asking
  const tmp=new THREE.Scene();tmp.fog=this.env.scene.fog;
  tmp.environment=req.reflection
   ?(this.env.hdriTex||this.envTex||this.env.scene.environment)
   :(this.envTex||this.env.scene.environment);
  const sun=new THREE.DirectionalLight(0xffffff,3);sun.castShadow=true;
  tmp.add(sun,sun.target,new THREE.HemisphereLight(0xaec4d8,0x4c5040,.6),
   new THREE.AmbientLight(0xdfe8f0,.055));
  if(req.spots)for(const sx of[-1,1]){
   const spot=new THREE.SpotLight(0xffe2ae,0,48,.47,.55,1.15);
   spot.position.set(sx,2,0);spot.target.position.set(sx*1.4,1,20);
   tmp.add(spot,spot.target);}
  const dummyRT=req.rt
   ?new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType}):null;
  const wantType=req.shadow>1024?THREE.PCFSoftShadowMap:THREE.PCFShadowMap;
  const apply=()=>{this.renderer.shadowMap.type=wantType;
   this.renderer.setRenderTarget(dummyRT);};
  const restore=()=>{this.renderer.shadowMap.type=
    this.quality.settings.shadow>1024?THREE.PCFSoftShadowMap:THREE.PCFShadowMap;
   this.renderer.setRenderTarget(null);};
  let sliceT=performance.now();apply();
  try{
   for(const it of list){
    const m=it.mat as any;
    if(litOnly&&!m.isMeshStandardMaterial&&!m.isMeshPhongMaterial
      &&!m.isMeshLambertMaterial&&!m.isMeshToonMaterial)continue;
    if(performance.now()-sliceT>4){
     restore();yield 'shaders';sliceT=performance.now();apply();}
    const geo=it.geo??new THREE.PlaneGeometry(1,1);
    const proxy=it.kind==='skinned'?new THREE.SkinnedMesh(geo,it.mat)
     :it.kind==='instanced'?new THREE.InstancedMesh(geo,it.mat,1)
     :it.kind==='points'?new THREE.Points(geo,it.mat)
     :it.kind==='sprite'?new THREE.Sprite(it.mat)
     :it.kind==='line'?new THREE.Line(geo,it.mat)
     :new THREE.Mesh(geo,it.mat);
    tmp.add(proxy);
    try{this.renderer.compile(tmp,this.camera);}
    catch{/* one bad material must not kill warmup */}
    finally{tmp.remove(proxy);
     if((proxy as THREE.InstancedMesh).isInstancedMesh)
      (proxy as THREE.InstancedMesh).dispose();}}
  }finally{restore();dummyRT?.dispose();}
 }
 /** HDRI landed after boot warmup compiled the canvas-env variant:
  *  queue the HDRI variants (current + neighbours, colour + night
  *  spots for current) and only adopt the HDRI once they are cached,
  *  instead of recompiling every lit program in the adoption frame. */
 private queueHdriWarm(){
  if(this.hdriWarmDone||this.hdriWarmQueued)return;
  this.hdriWarmQueued=true;
  // Canonical reflection cfgs: RT+direct x PCF/PCFSoft, plus the
  // current preset's night-spot variant.
  for(const shadow of[1024,2048])for(const rt of[true,false])
   this.warmQueue.push(this.backgroundWarmPass(
    {rt,reflection:true,shadow,spots:false}));
  const q=this.quality.settings;
  if(q.reflection)this.warmQueue.push(this.backgroundWarmPass(
   {rt:q.post,reflection:true,shadow:q.shadow,spots:true},true));
  const self=this;
  this.warmQueue.push((function*(){self.hdriWarmDone=true;yield 'shaders';})());
 }
 /** Advance background warmup one slice per frame, only with real
  *  headroom (menu/pause always; gameplay only when frames are
  *  already fast, so warmup never becomes the hitch it prevents). */
 private pumpWarmQueue(){
  if(!this.warmQueue.length||this.contextLost)return;
  if(!this.inMenu&&!this.paused&&this.frameEmaMs>=20)return;
  // Menu/pause: spend up to ~10ms of slices per frame so the queue
  // (transition + night variants) drains in ~1-2s of menu/settings
  // time instead of one slice per 30fps menu frame. Gameplay with
  // headroom: one slice only.
  const budget=(this.inMenu||this.paused)?10:0;
  const t0=performance.now();
  try{do{const r=this.warmQueue[0].next();
    if(r.done)this.warmQueue.shift();
    // Head pass is waiting on the HDRI download: each next() returns
    // instantly, so without this break the do-while spun ~26k times
    // burning the whole budget every pump (measured) doing nothing.
    else if(r.value==='wait')break;}
   while(this.warmQueue.length&&performance.now()-t0<budget);}
  catch{this.warmQueue.shift();/* warmup is never a blocker */}}
 private precompileShaders(delayMs=5000){
  const idle=(window as any).requestIdleCallback as any;
  // Preload (not install) the post chain chunk while the menu is light,
  // so entering the game at Medium+ does not pay import/parse then.
  const preload=()=>{if(!this.quality.settings.post)return;
   import('three/addons/postprocessing/EffectComposer.js').catch(()=>{});
   import('three/addons/postprocessing/RenderPass.js').catch(()=>{});
   import('three/addons/postprocessing/UnrealBloomPass.js').catch(()=>{});
   import('three/addons/postprocessing/SMAAPass.js').catch(()=>{});
   import('three/addons/postprocessing/OutputPass.js').catch(()=>{});
   import('three/addons/postprocessing/SSAOPass.js').catch(()=>{});};
  if(typeof idle==='function')idle(preload,{timeout:4000});else setTimeout(preload,1500);}
 private *createLocalVehiclesSteps():Generator<string,void,void>{yield 'vehicles';const defs:[string,VehicleKind,number,number,number,string][]=[['veh-0','motorbike',14,62,Math.PI/2,'#b64f3d'],['veh-1','sedan',-14,62,Math.PI/2,'#315d7d'],['veh-2','scooter',-176,44,.6,'#e8e3d8'],['veh-3','suv',196,72,Math.PI/2,'#3f5a4a'],['veh-4','boat',238,197,Math.PI/2,'#e8e3d8'],['veh-5','pickup',225,-76,Math.PI/2,'#8a8f94'],['veh-6','hatchback',30,62,Math.PI/2,'#d29a3a'],['veh-7','sportscar',-1,-192,.6,'#b64f3d'],['veh-8','boat',-188,213,.6,'#d8e2e8']] /* parked parallel at the curb/bay, never in a traffic lane or pedestrian plaza/cafe (z=58 was the Ánh Dương lane itself: traffic overlapped these cars) */;
  for(const [id,kind,x,z,yaw,color] of defs){const v=new Vehicle(kind,color);v.group.position.set(x,surfaceHeight(x,z,undefined,VEHICLE_STEP_UP,true),z);v.floorY=v.group.position.y;v.group.rotation.y=yaw;v.group.visible=!this.inMenu;this.env.scene.add(v.group);this.vehicles.set(id,v);
   this.vehicleState.set(id,{id,kind,pos:{x,y:0,z},yaw,speed:0,steer:0,driver:null,passenger:null,color,plate:v.plate});
   yield 'vehicles';}
  this.restoreStolenVehicles();}
 private createMarker(){const g=new THREE.Group();const ring=new THREE.Mesh(new THREE.TorusGeometry(1.55,.032,8,48),new THREE.MeshBasicMaterial({color:0xd8c49c,transparent:true,opacity:.85}));
  ring.rotation.x=Math.PI/2;ring.position.y=.14;g.add(ring);const beam=new THREE.Mesh(new THREE.CylinderGeometry(.16,.3,9,14,1,true),new THREE.MeshBasicMaterial({color:0xd8c49c,transparent:true,opacity:.07,side:THREE.DoubleSide,depthWrite:false}));
  beam.position.y=4.5;g.add(beam);const pin=new THREE.Mesh(new THREE.ConeGeometry(.3,.68,14),new THREE.MeshBasicMaterial({color:0xe3cd9f,transparent:true,opacity:.92}));pin.rotation.x=Math.PI;pin.position.y=2.55;g.add(pin);return g;}
 /** Colorblind-safe objective colors (accessibility round 5): the
  *  brass objective marker sits close to the green partner/checkpoint
  *  hues under red-green colour vision deficiency. The safe palette
  *  (Okabe-Ito sky blue #56B4E9) separates objective from partner
  *  green and from grey upcoming checkpoints by hue AND lightness;
  *  shape coding (diamond objective / circle partner on the minimap,
  *  pin+ring in 3D) already differs. Mech rings read the same setting
  *  in updateMechProps; the minimap mirrors it in main.ts. */
 applyObjectiveColors(){const cb=!!this.save.settings.colorblindObjective;
  const main=cb?0x56b4e9:0xd8c49c,pin=cb?0x56b4e9:0xe3cd9f;
  const kids=this.marker?.children||[];
  if(kids[0])((kids[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(main);
  if(kids[1])((kids[1] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(main);
  if(kids[2])((kids[2] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(pin);}
 // Nameplates: character/npc modules bake a wide dark pill (1.45m) that reads
 // mobile-game/kid at plaza distance. Redraw here as bare editorial type —
 // small caps-weight name, hairline + brass diamond, no box — sized to the
 // text so short names stay short. Own plate is hidden (third-person HUD
 // already shows the name); remote/NPC plates stay for identification.
 private nameplateTexture(name:string,accent:string){
  const label=name.trim().slice(0,24);
  const probe=document.createElement('canvas').getContext('2d')!;
  probe.font='600 46px Inter,"Be Vietnam Pro",system-ui,sans-serif';
  try{(probe as any).letterSpacing='3px';}catch{/* older canvas */}
  const tw=probe.measureText(label).width;
  // Canvas is cropped to the text so glyphs keep natural proportions at any
  // name length; the sprite is then sized from the canvas aspect.
  const cv=document.createElement('canvas');
  cv.width=Math.max(150,Math.min(560,Math.ceil(tw+84)));cv.height=96;
  const c=cv.getContext('2d')!;const cx=cv.width/2;
  c.font=probe.font;try{(c as any).letterSpacing='3px';}catch{/* older canvas */}
  c.textAlign='center';c.textBaseline='middle';
  c.shadowColor='rgba(5,8,7,.85)';c.shadowBlur=9;c.shadowOffsetY=2;
  c.fillStyle='rgba(244,240,228,.96)';c.fillText(label,cx,37);
  c.shadowBlur=0;c.shadowOffsetY=0;
  const lineW=Math.max(52,Math.min(cv.width-24,tw*.66));
  c.strokeStyle='rgba(236,233,224,.42)';c.lineWidth=2;
  c.beginPath();c.moveTo(cx-lineW/2,71);c.lineTo(cx-13,71);
  c.moveTo(cx+13,71);c.lineTo(cx+lineW/2,71);c.stroke();
  c.save();c.translate(cx,71);c.rotate(Math.PI/4);c.fillStyle=accent;
  c.fillRect(-4.5,-4.5,9,9);c.restore();
  const tex=new THREE.CanvasTexture(cv);tex.colorSpace=THREE.SRGBColorSpace;tex.anisotropy=8;
  return {tex,aspect:cv.width/cv.height};}
 private polishNameplate(sprite:THREE.Sprite|undefined,name:string,accent='#c2a06d'){
  if(!sprite||!name.trim())return;
  const {tex,aspect}=this.nameplateTexture(name,accent);
  const mat=sprite.material as THREE.SpriteMaterial;
  mat.map?.dispose();mat.map=tex;mat.transparent=true;mat.depthWrite=false;
  mat.opacity=1;mat.needsUpdate=true;
  // ~0.21m tall plate (text ~0.085m) vs the baked 1.45x0.32m pill; very
  // long names shrink to fit a 0.78m ceiling instead of stretching across
  // the head. User still read the 0.27m plate as oversized/mobile-like.
  let h=.21,w=h*aspect;if(w>.78){w=.78;h=w/aspect;}
  sprite.scale.set(w,h,1);sprite.position.y=1.94;}
 private polishCharacterPlate(char:Character,name:string,accent='#c2a06d'){
  this.polishNameplate(char.nameTag,name,accent);}
 private polishNpcPlates(){
  for(const a of this.npcs.agents as any[]){
   if(a.ambient)continue;
   const sprite=a.char?.group?.children?.find((o:any)=>o.isSprite) as THREE.Sprite|undefined;
   this.polishNameplate(sprite,a.def.name,'#9db894');}}
 toast(m:string){this.events.emit('toast',m);}
 private onSceneTransition(){ // menu<->gameplay: fresh evidence + real preset
  this.renderLead.set(0,0,0);this.leadVehicle=null;
  this.profiler.reset();this.quality.resetEvidence();this.pacer.reset();
  this.last=performance.now();this.applyQuality(true);}
 /** Leaving a home instance for menu/entry: land on the doorstep at
  *  ground level. Clearing `inside` alone kept pos.y at the instance
  *  height (48-76m), so re-entering solo/online fell from the sky and
  *  took lethal fall damage / went downed. */
 private leaveInteriorToDoorstep(){if(!this.inside)return;
  const hd=this.homeDef(this.inside.homeId);
  this.cancelPlacement();this.inside=null;this.clearInterior();
  if(hd){const ds=this.doorstep(hd);
   this.pos.set(ds.x,surfaceHeight(ds.x,ds.z),ds.z);}
  else this.pos.y=surfaceHeight(this.pos.x,this.pos.z);
  this.visualY=this.pos.y;this.vel.set(0,0,0);this.grounded=true;}
 /** Controls toast for genuinely new players only (solo entry and the
  *  lobby's Vào thành phố): veterans got it every solo entry, online
  *  newcomers never got it at all, and mouse-look was never mentioned. */
 onboardingToast(){if(this.save.completed.includes('c1m1'))return;
  this.toast('Vịnh Dương mở cửa. WASD di chuyển · chuột nhìn quanh · E tương tác · F lên/xuống xe · Tab mở LUMA. Theo điểm sáng làm nhiệm vụ đầu, hoặc xe đậu ven đường bẻ khóa được ngay từ chương 1 (đứng cạnh, giữ E) — coi chừng còi và cảnh sát.');}
 startSolo(){this.resetSessionState();this.resetWaypoint();this.lockpick=null;this.pendingTheft=null;this.pendingChop=null;this.stopPursuit(false);this.leaveInteriorToDoorstep();this.pendingInvite=null;this.guestPass=null;this.invitedGuest=null;this.resetRoomSnapSync();this.mode='solo';this.playing=true;this.restoreChopHold();this.clearRemote();this.snapshot=null;this.coopMission=null;this.mission=this.campaignMission;this.audio.resume();this.onSceneTransition();this.onboardingToast();if(this.downed)this.toast('Bạn vẫn đang ngất — xe cấp cứu sắp đưa bạn tới bệnh viện.');}
 startOnline(){this.resetSessionState();this.resetWaypoint();this.lockpick=null;this.pendingTheft=null;this.pendingChop=null;this.stopPursuit(false);this.leaveInteriorToDoorstep();this.pendingInvite=null;this.guestPass=null;this.invitedGuest=null;this.resetRoomSnapSync();this.mode='online';this.playing=true;this.restoreChopHold();this.netError='';this.lastServerMoney=null;this.lastServerXp=null;this.lastHost=null;this.pendingSeat=null;this.pendingSwap=null;this.voiceCalledFor='';this.audio.resume();this.onSceneTransition();if(this.downed)this.toast('Bạn vẫn đang ngất! Đồng đội tới gần bấm E để hồi sức, hoặc cấp cứu đưa tới bệnh viện.');}
 stopToMenu(forget=false){this.flushPersist();this.cancelPlacement();
  // Flush shared progress + housing guest state before leaving; forget
  // (rời hẳn/xóa phòng) drops the persisted guest state with the room —
  // but only when the forget actually reached the server. Offline, the
  // seat still exists server-side, so local guest state/token/backup
  // must survive for a later retry and the caller must not claim the
  // seat was deleted. Returns that delivery truth.
  if(this.mode==='online'&&!forget)this.maybeSendRoomSnapshot(true);
  this.voice.disable();
  const delivered=this.mode==='online'?this.net.leave(forget):true;
  if(forget&&delivered){delete (this.save as any).housingGuest;try{this.saveSys.store(this.save);}catch{}}
  this.leaveInteriorToDoorstep();this.pendingInvite=null;this.guestPass=null;this.invitedGuest=null;this.housingQueue=[];this.clearRun(false);this.playing=false;this.mode='menu';this.netError='';this.resetRoomSnapSync();this.clearRemote();this.snapshot=null;this.coopMission=null;this.mission=this.campaignMission;this.currentVehicle=null;this.lockpick=null;this.pendingTheft=null;this.pendingChop=null;this.stopPursuit(false);this.resetSessionState();this.resetWaypoint();this.audio.setEngine(false);this.audio.setVoiceActive(false,false);this.audio.setMusicContext({mode:'menu',playing:false});document.exitPointerLock?.();this.onSceneTransition();return delivered;}
 /** Room-session state dies with the room on every menu/solo/online
  *  transition: seat claims left in vehicleState made a locked car
  *  enterable as a ghost passenger in solo (and un-lockpickable),
  *  partnerRun blocked world events for a partner who no longer
  *  exists, and stale vehicleTargets dragged veh-* to the old
  *  room's positions before the new room's first snapshot. A real
  *  rejoin re-seats/re-targets from that snapshot. */
 private resetSessionState(){this.partnerRun=null;this.partnerLife=null;
  this.vehicleTargets.clear();this.seat=0;this.pendingSeat=null;this.pendingSwap=null;
  for(const st of this.vehicleState.values())if(st){st.driver=null;st.passenger=null;}}
 private clearRemote(){for(const r of this.remote.values()){this.env.scene.remove(r.char.group);r.char.dispose();}this.remote.clear();}
 private resetWaypoint(){this.waypoint=null;this.waypointLabel='';this.waypointSource=null;this.displacedWaypoint=null;this.waypointShared=false;}
 private handleSignal(from:string,data:any){
  if(data?.kind==='waypoint'){const x=Number(data.x),z=Number(data.z);
   if(Number.isFinite(x)&&Number.isFinite(z)){
    const label=String(data.label||'Điểm đến của đồng đội').slice(0,60);
    const cx=THREE.MathUtils.clamp(x,-1150,1150),cz=THREE.MathUtils.clamp(z,-1150,1150);
    // A shared pin must not hijack the objective marker mid-run: park it as
    // the displaced waypoint and restore it when the run ends. A manual
    // detour pin active mid-run is still the run's marker slot — the
    // shared pin used to replace it and overwrite the pre-run displaced
    // pin, losing both.
    if(this.run){
     this.displacedWaypoint={x:cx,z:cz,label,source:'shared'};
     this.toast('Đồng đội đã chia sẻ điểm đến: '+label+' (sẽ hiện sau việc đang làm)');}
    else{if(this.waypoint&&this.waypointSource==='manual')
      this.displacedWaypoint={x:this.waypoint.x,z:this.waypoint.z,label:this.waypointLabel,source:'manual',shared:this.waypointShared};
     this.waypoint=V3(cx,0,cz);this.waypointLabel=label;this.waypointSource='shared';this.waypointShared=false;
     this.toast('Đồng đội đã chia sẻ điểm đến: '+label);}}}
  else if(data?.kind==='waypoint-clear'){
   // Only a shared pin is the partner's to clear: clearing must never wipe
   // a run objective or a pin the local player set themselves.
   if(this.waypointSource==='shared'){this.clearWaypoint(false);
    this.toast('Đồng đội đã xóa điểm đến chung.');}
   else if(this.displacedWaypoint?.source==='shared'){this.displacedWaypoint=null;
    this.toast('Đồng đội đã xóa điểm đến chung.');}}
  else this.voice.handleSignal(data,from);}
 setWaypoint(x:number,z:number,label='',share=true,source:'manual'|'shared'|'run'='manual'){
  if(!Number.isFinite(x)||!Number.isFinite(z))return;
  x=THREE.MathUtils.clamp(x,-1150,1150);z=THREE.MathUtils.clamp(z,-1150,1150);label=String(label||'').slice(0,60);
  // A run objective displaces (never destroys) a manual/shared pin; the
  // newest displaced pin wins so it can be restored after the run.
  if(source==='run'&&this.waypoint&&this.waypointSource&&this.waypointSource!=='run')
   this.displacedWaypoint={x:this.waypoint.x,z:this.waypoint.z,label:this.waypointLabel,source:this.waypointSource,shared:this.waypointShared};
  this.waypoint=V3(x,0,z);this.waypointLabel=label;this.waypointSource=source;
  this.waypointShared=!!(share&&source==='manual'&&this.mode==='online');
  if(this.waypointShared)
   this.net.send({type:'signal',data:{kind:'waypoint',x,z,label}});}
 /** Collect-in-person pin (deferred theft/chop ack): never hijack the
  *  run objective marker (updateRun only re-pins on target change)
  *  and never broadcast it as a shared pin — park it as the displaced
  *  waypoint mid-run, exactly like acceptInvite's doorstep. */
 private parkCollectWaypoint(x:number,z:number,label:string){
  if(this.run&&this.waypointSource==='run')
   this.displacedWaypoint={x,z,label,source:'manual'};
  else this.setWaypoint(x,z,label,false);}
 /** Manual/shared pin arrival: XZ within 6m AND on the pin's own level.
  *  XZ-only cleared the pin while crossing the 3.6m bridge deck above
  *  it (or under a pass pin) without ever reaching the place. Level =
  *  surface at the pin (deck pins stay deck pins, pass pins read the
  *  terrain); 2.6 tolerance matches stage/checkpoint Y gates and the
  *  pass slope inside 6m is under 1m. Run objectives never auto-clear. */
 private waypointArrived(){return !!this.waypoint&&!!this.waypointSource
   &&this.waypointSource!=='run'&&!this.inside
   &&Math.hypot(this.pos.x-this.waypoint.x,this.pos.z-this.waypoint.z)<6
   &&Math.abs(this.pos.y-surfaceHeight(this.waypoint.x,this.waypoint.z))<=2.6;}
 clearWaypoint(share=true){
  const wasSource=this.waypointSource,wasShared=this.waypointShared;
  this.waypoint=null;this.waypointLabel='';this.waypointSource=null;this.waypointShared=false;
  // A pin displaced by a shared pin (outside a run) comes back once the
  // shared pin is cleared/arrived at, instead of being silently lost.
  if(!this.run&&this.displacedWaypoint){const back=this.displacedWaypoint;this.displacedWaypoint=null;
   this.waypoint=V3(back.x,0,back.z);this.waypointLabel=back.label;this.waypointSource=back.source;
   this.waypointShared=!!back.shared;}
  // Clearing a manual/shared detour mid-run must bring the stage objective
  // back on the next updateRun instead of falling back to the mission pin.
  if(this.run)this.run.wpKey='';
  if(share&&wasSource==='manual'&&wasShared&&this.mode==='online')
   this.net.send({type:'signal',data:{kind:'waypoint-clear'}});}
 /** The one navigation target every surface (3D marker, minimap, HUD chip)
  * agrees on. Null when the primary mission is already complete, so a
  * finished coop/campaign objective stops pointing at itself forever. */
 navTarget(out?:{x:number;z:number;label:string;source:'manual'|'shared'|'run'|'mission'}):{x:number;z:number;label:string;source:'manual'|'shared'|'run'|'mission'}|null{
  // `out` is the fixed-step marker path (60Hz); UI callers get a fresh
  // object they may hold across frames.
  const o=out??{x:0,z:0,label:'',source:'mission' as const};
  if(this.waypoint&&this.waypointSource){o.x=this.waypoint.x;o.z=this.waypoint.z;o.label=this.waypointLabel;o.source=this.waypointSource;return o;}
  if(this.run&&this.activity?.target){o.x=this.activity.target.x;o.z=this.activity.target.z;o.label=this.run.title;o.source='run';return o;}
  if((this.mission.progress??0)>=100)return null;
  o.x=this.mission.target.x;o.z=this.mission.target.z;o.label=this.mission.title;o.source='mission';return o;}
 /** Remote pins the minimap may show: never a hidden (crouched/inside) or
  * other-instance partner — the 3D view hides them, the map must not leak
  * their position. Disconnected partners keep their last pin (greyed by UI
  * via connected flag) so a reconnecting teammate can still be found. */
 minimapRemotes(){const out:{x:number;z:number;connected:boolean}[]=[];
  for(const r of this.remote.values()){
   if(r.hidden||!this.sameInstance(r.target.y,r.target.x,r.target.z))continue;
   out.push({x:r.char.group.position.x,z:r.char.group.position.z,connected:r.connected});}
  return out;}
 setAppearance(a:Appearance){
  // Sanitize + copy at the funnel: callers used to hand over partial /
  // out-of-range objects and the save aliased the caller's object, so a
  // later mutation in the customize panel rewrote save.appearance
  // without a persist/sync. setName() here also rebuilt the name-tag
  // canvas texture on every colour-picker tick for a tag that is hidden.
  const clean=sanitizeAppearance(a);
  this.appearance=clean;this.playerShadowTrimmed=false;
  if(this.player){this.player.setAppearance(clean);this.player.nameTag.visible=false;}
  this.save.appearance={...clean};this.persist();
  if(this.mode==='online'){
   // Coalesce colour-picker drags: 'input' can fire 60+/s, and each
   // frame cost a server save + snapshot; 90 msg/s is the server cap
   // shared with 15/s movement inputs. Trailing send keeps the final
   // look; discrete changes (wear/preset) land within 150ms.
   if(!this.appearanceSendTimer){
    this.appearanceSendTimer=setTimeout(()=>{this.appearanceSendTimer=0;
     if(this.mode==='online')this.net.send({type:'appearance',appearance:{...this.appearance}});},150) as any;
   }
  }
 }
 /** Customize-panel edit: keep `worn` honest about what is on screen. */
 customizeAppearance(a:Appearance,changed:readonly string[]){
  // Pause-menu customize (incl. its full outfit preset row) bypassed
  // applyOutfitPreset's guard: instant full disguise swap mid-pursuit /
  // mid-heist / while downed. Menu/lobby customize stays free.
  if(this.playing&&(this.downed||this.pursuitActive||this.run?.source==='heist')){
   this.toast('Đang ngất/bị cảnh sát bám/đang phi vụ — cắt đuôi và tỉnh lại rồi mới thay đổi ngoại hình được.');return;}
  const clean=sanitizeAppearance(a);const l=this.life();
  l.worn=wornAfterManualCustomize(l.worn,clean,changed);
  this.setAppearance(clean);
 }
 setNameAvatar(name:string,avatar:string){this.save.name=name;this.save.avatar=avatar;if(this.player){this.player.setName(name);this.player.nameTag.visible=false;}this.persist();}
 /** Downed state rides in records (numeric timestamps survive save
  *  migration and the claim: prefix wins records-cap retention; a top-level field would be stripped by its closed
  *  shape). Without it, reloading the tab during the 45s downed
  *  window woke the player at 1hp in place — normalizeLife clamps
  *  health 0->1 — skipping the hospital fee, dirty-money
  *  confiscation, wanted fine and death count entirely. Synced at
  *  the persist funnel so every downedConfiscated mutation site
  *  (heist capture / police bust) is covered without touching them. */
 private syncDownedSave(){const rec=this.records();
  if(this.downed){if(!Number.isFinite(rec['claim:downed:at']))rec['claim:downed:at']=Date.now();
   if(this.downedConfiscated)rec['claim:downed:confiscated']=rec['claim:downed:at'];
   else delete rec['claim:downed:confiscated'];}
  else{delete rec['claim:downed:at'];delete rec['claim:downed:confiscated'];}}
 private restoreDowned(){const rec=this.records();const at=Number(rec['claim:downed:at']);
  if(!Number.isFinite(at)||at<=0)return;
  const l=this.life();
  // A stale/forged marker on a healthy save must never trap the
  // player: a real downed save always has health 0 (clamped to 1).
  if(l.health>1){delete rec['claim:downed:at'];delete rec['claim:downed:confiscated'];return;}
  this.downed=true;this.anim='fall';l.health=0;l.injured=true;
  this.downedConfiscated=!!rec['claim:downed:confiscated'];
  // Time away counts: coming back tomorrow means the ambulance
  // outcome lands right after entry, not a fresh 45s to be revived.
  this.downedT=Math.max(.5,Math.min(45,45-(Date.now()-at)/1000));}
 private syncSaveFields(){this.stateCache=null;this.syncStolenPositions();this.syncHousingGuestSave();this.syncDownedSave();this.save.money=this.money;this.save.xp=this.xp;this.save.level=this.level;this.save.position=this.safeSavePosition();this.save.appearance=this.appearance;}
 /** Reload spawn must be survivable: the raw position mid-sea (swimming
  *  or on a boat that will not be there), or mid-plummet, overwrote the
  *  last safe spot every periodic persist — reload woke the player
  *  swimming far from shore or falling into the damage they had not
  *  taken yet. Unsafe spots keep the previous dry position (the dock
  *  you sailed from); only a save with no dry spot at all ring-searches
  *  to the nearest dry ground. Inside a home still saves the doorstep,
  *  never the instance height. */
 private safeSavePosition(){
  if(this.inside){const hd=this.homeDef(this.inside.homeId);
   if(hd)return {x:hd.x,y:0,z:hd.z+2.4};}
  const wet=(x:number,z:number,y:number)=>
   this.isWater(x,z)&&surfaceHeight(x,z,y)<.3;
  // NaN/Infinity pos (a physics NaN) passed wet() — every NaN
  // comparison is false — and was written straight into the save:
  // reload spawned at NaN forever, and each periodic persist kept
  // re-saving it. Non-finite pos is unsafe exactly like mid-sea.
  const finitePos=Number.isFinite(this.pos.x)&&Number.isFinite(this.pos.y)
   &&Number.isFinite(this.pos.z);
  if(finitePos&&!this.fallingFast()&&!wet(this.pos.x,this.pos.z,this.pos.y))
   return {x:this.pos.x,y:Math.min(Math.max(this.pos.y,0),25),z:this.pos.z};
  const prev=this.save.position;
  if(prev&&Number.isFinite(prev.x)&&Number.isFinite(prev.y)
   &&Number.isFinite(prev.z)&&prev.y>=0&&prev.y<=30&&!wet(prev.x,prev.z,prev.y))
   return {x:prev.x,y:prev.y,z:prev.z};
  // dryPoint(NaN) ring-searches NaN candidates and returns NaN: seed
  // the search from the plaza when pos itself is not finite.
  const dry=this.dryPoint(finitePos?this.pos:{x:0,z:36});
  return {x:dry.x,y:surfaceHeight(dry.x,dry.z),z:dry.z};}
 persist(){this.syncSaveFields();
  // Achievement feedback: titles are derived, so diff them at the one
  // funnel every earning path (heist/wardrobe/revive/chop/photo/merge)
  // already passes through. First persist only takes the baseline.
  try{const titles=lifeTitles(this.life(),campaignCompletedCount(this.save.completed),this.save.collections.length);
   if(this.knownTitles===null)this.knownTitles=new Set(titles);
   else for(const t of titles)if(!this.knownTitles.has(t)){
     this.knownTitles.add(t);this.toast('Danh hiệu mới: '+t+'! Xem ở app Thành tích.');}
  }catch{}
  if(!this.persistTimer){
   const write=()=>{this.persistTimer=0;try{this.saveSys.store(this.save);}catch{}};
   const idle=(window as any).requestIdleCallback as any;
   this.persistTimer=(typeof idle==='function'?idle(write,{timeout:800}):setTimeout(write,120)) as any;
  }
  // Milestone sync: persist() is the funnel for campaign/story/housing/
  // job progress, so shared snapshot follows it (throttled + hash-gated).
  this.maybeSendRoomSnapshot();}
 flushPersist(){
  if(this.persistTimer){const cancel=(window as any).cancelIdleCallback as any;
   if(typeof cancel==='function')cancel(this.persistTimer);
   clearTimeout(this.persistTimer);this.persistTimer=0;}
  // Sync live fields first: the old flush stored whatever the last
  // persist() had copied, so closing the tab up to 8s after the last
  // periodic persist (or after a server money/xp delta) resurrected a
  // stale position/economy on next boot.
  try{this.syncSaveFields();}catch{}
  try{this.saveSys.store(this.save);}catch{}}
 private resetRoomSnapSync(){this.roomSnapSavedAt=0;this.roomSnapHash='';this.roomSnapSentAt=0;
  this.roomSnapDirty=false;this.roomSnapSeedAt=0;this.housingRestoredFor='';this.reinvitedFor='';}
 /** Send Game.roomSnapshot(code) when online: periodic (force, ~20s),
  *  after milestones via persist() (hash-gated, min 8s apart), and once
  *  on join if the server had no stored snapshot to send us. */
 maybeSendRoomSnapshot(force=false){
  if(this.mode!=='online'||!this.playing||!this.net.connected||!this.net.code)return false;
  const now=performance.now();
  if(!force&&now-this.roomSnapSentAt<8000){this.roomSnapDirty=true;return false;}
  const snap=this.roomSnapshot(this.net.code);
  const key=roomWorldSnapshotKey(snap as unknown as RoomWorldSnapshotV1);
  if(!force&&key===this.roomSnapHash){this.roomSnapDirty=false;return false;}
  if(!this.net.sendRoomSnapshot(snap as unknown as RoomWorldSnapshotV1))return false;
  this.roomSnapHash=key;this.roomSnapSentAt=now;this.roomSnapSavedAt=snap.savedAt;
  this.roomSnapDirty=false;return true;}
 private onRoomSnapshot(snap:RoomWorldSnapshotV1,conflicts:string[]){
  if(this.mode!=='online')return;
  if(snap.roomCode&&this.net.code&&snap.roomCode!==this.net.code)return;
  const res=this.applyRoomSnapshot(snap);
  const all=[...new Set([...conflicts,...res.conflicts])];
  if(res.applied&&all.length)
   this.toast('Tiến trình phòng đã đồng bộ. Một phần lựa chọn/nhà ở giữ bản đã ghi trước để tránh ghi đè lẫn nhau.');}
 applySnapshot(s:RoomSnapshot){this.snapshot=s;this.time=s.world.time;this.weather=s.world.weather;
  // Resolve a heist-split hold whose ack/reject was lost (throttled
  // inside; this gate just keeps the records read off the hot path).
  {const nowMs=Date.now();
   if(nowMs-(this.heistSplitCheckAt||0)>5000){this.heistSplitCheckAt=nowMs;
    this.resendHeistSplitClaims(nowMs);}}
  if(Number.isFinite(s.world.npcSeed))this.npcs.setSeed(s.world.npcSeed);
  // Coop mission (server authority) is tracked separately from the local
  // campaign so a snapshot can never clobber campaign progress/target.
  this.coopMission={title:s.mission.title,objective:s.mission.objective,target:V3(s.mission.target.x,0,s.mission.target.z),stage:s.mission.stage,progress:s.mission.progress};
  if(this.mode==='online')this.mission=this.coopMission;
  if(s.code&&this.housingRestoredFor!==s.code){
   this.restoreHousingGuest(s.code);
   // If the server sends no stored RoomSnapshotV1 shortly after join,
   // seed it with ours (host seeds housing; guest progress still merges).
   if(!this.roomSnapSeedAt)this.roomSnapSeedAt=performance.now()+2500;}
  // Re-invite after reconnect / next day: a persisted invitedGuest whose
  // partner just (re)connected gets a fresh invite + decor automatically.
  const partner=s.players.find(p=>p.id!==this.net.playerId&&p.connected);
  if(!partner)this.reinvitedFor='';
  else if(this.invitedGuest&&this.net.connected
   &&this.reinvitedFor!==partner.id+':'+this.invitedGuest.homeId){
   this.reinvitedFor=partner.id+':'+this.invitedGuest.homeId;
   this.invitePartner(this.invitedGuest.homeId);}
  const me=s.players.find(p=>p.id===this.net.playerId);
  if(me){
   // Economy: apply server *deltas* to the local save instead of overwriting
   // it — joining a room must not reset saved money/xp to server defaults,
   // and local awards must not be erased by the next snapshot.
   if(this.lastServerMoney===null){this.lastServerMoney=me.money;this.lastServerXp=me.xp;}
   else{const dm=me.money-this.lastServerMoney,dx=me.xp-(this.lastServerXp??me.xp);
    if(dm!==0)this.money=Math.min(100_000_000,Math.max(0,this.money+dm));
    if(dx!==0){const prevLevel=this.level;
     this.xp=Math.min(100_000_000,Math.max(0,this.xp+dx));this.level=1+Math.floor(this.xp/300);
     if(this.level>prevLevel)this.toast('Lên cấp '+this.level+'!');}
    this.lastServerMoney=me.money;this.lastServerXp=me.xp;}
   if(this.lastHost!==null&&me.host&&!this.lastHost)this.toast('Bạn trở thành chủ phòng (khóa/mở khóa phòng, thời gian, thời tiết).');
   this.lastHost=me.host;
   // Seat sync with pending-ack: snapshots generated before the server saw
   // our enter/exit/swap input must not eject or re-seat us. The server
   // echoes the last processed input seq, which is our acknowledgement.
   if(this.pendingSeat){
     const acked=me.seq>=this.pendingSeat.seq,expired=performance.now()>this.pendingSeat.until;
     if(acked||expired){
       if(me.vehicleId!==this.pendingSeat.vehicleId||(me.vehicleId&&me.seat!==this.pendingSeat.seat)){
         if(this.pendingSeat.vehicleId)this.toast('Ghế đó vừa có người ngồi trước. Máy chủ đã xếp lại chỗ cho bạn.');
         this.currentVehicle=me.vehicleId;this.seat=me.seat;
       }
       this.pendingSeat=null;
     }
   }else if(me.vehicleId!==this.currentVehicle||(me.vehicleId&&me.seat!==this.seat)){
     this.currentVehicle=me.vehicleId;this.seat=me.seat;
     if(this.pendingSwap&&me.vehicleId===this.pendingSwap.vehicleId&&me.seat===this.pendingSwap.seat){
       this.pendingSwap=null;
       this.toast(me.seat===0?'Đã đổi ghế: bạn cầm lái.':'Đã đổi ghế: bạn ngồi ghế phụ.');}
   }
   if(this.pendingSwap&&me.vehicleId!==this.pendingSwap.vehicleId)this.pendingSwap=null;
   // Soft reconciliation: only when the server has caught up with our input
   // stream and divergence exceeds what latency alone can explain.
   if(!this.currentVehicle&&me.seq>=this.seq-12){
     const serverPos=V3(me.pos.x,me.pos.y,me.pos.z),dist=serverPos.distanceTo(this.pos);
     const speed=Math.hypot(this.vel.x,this.vel.z);
     const threshold=Math.max(7,speed*(this.net.ping/1000)*2+3);
     if(dist>threshold){this.reconCorrections++;if(dist>25)this.pos.copy(serverPos);else this.pos.lerp(serverPos,.8);}
   }
  }
  const seen=new Set<string>();const now=performance.now();
  for(const p of s.players){if(p.id===this.net.playerId)continue;seen.add(p.id);let r=this.remote.get(p.id);
   if(!r){const char=new Character(p.appearance,p.name);char.group.position.set(p.pos.x,p.pos.y,p.pos.z);this.env.scene.add(char.group);
    r={char,target:V3(p.pos.x,p.pos.y,p.pos.z),vel:V3(),lastAt:now,lastServerAt:s.serverTime,yaw:p.yaw,anim:p.anim,speed:p.speed,vehicleId:p.vehicleId,seat:p.seat,name:p.name,hidden:!!p.hidden,connected:p.connected};(r as any).appKey=JSON.stringify(p.appearance);this.remote.set(p.id,r);this.polishCharacterPlate(char,p.name,'#a9c79f');}
   else{// Velocity from server snapshot times, not arrival times: jitter
    // bunches arrivals 5ms apart over a 66ms position delta, which read
    // as 32 m/s and extrapolated the partner ~4m past their real spot.
    // Hide-and-seek dummy positions must not feed the estimate either.
    if(p.hidden||r.hidden)r.vel.set(0,0,0);
    else{const rv=remoteVelocity(r.target,p.pos,r.lastServerAt,s.serverTime,r.vel);r.vel.set(rv.x,rv.y,rv.z);}
    r.lastAt=now;r.lastServerAt=s.serverTime;
    r.target.set(p.pos.x,p.pos.y,p.pos.z);r.yaw=p.yaw;r.anim=p.anim;r.speed=p.speed;r.vehicleId=p.vehicleId;r.seat=p.seat;r.hidden=!!p.hidden;r.connected=p.connected;
    if(r.name!==p.name){r.name=p.name;r.char.setName(p.name);this.polishCharacterPlate(r.char,p.name,'#a9c79f');}
    const appKey=JSON.stringify(p.appearance);
    if((r as any).appKey!==appKey){(r as any).appKey=appKey;r.char.setAppearance(p.appearance);this.polishCharacterPlate(r.char,r.name,'#a9c79f');}}
   r.char.group.visible=!r.hidden&&this.sameInstance(p.pos.y,p.pos.x,p.pos.z);
   // Deterministic voice initiator (lower player id) once mic is on and a
   // connected teammate exists; perfect negotiation covers manual calls.
   if(!p.connected&&this.voiceCalledFor===p.id)this.voiceCalledFor='';
   // Negotiation timed out back to 'ready' (slow device/answer): forget the
   // earlier call so the initiator recalls instead of staying dead.
   if(p.connected&&this.voice.enabled
     &&voiceRecallDue(this.voice.state,this.voiceCalledFor,p.id,this.voiceCallAt,now))
     this.voiceCalledFor='';
   if(p.connected&&this.voice.enabled&&this.voice.state==='ready'&&this.net.playerId&&this.net.playerId<p.id&&this.voiceCalledFor!==p.id){
     this.voiceCalledFor=p.id;this.voiceCallAt=now;
     this.voice.call().catch(()=>{this.voiceCalledFor='';});
   }
   if(this.voice.state==='failed'||this.voice.state==='error')this.voiceCalledFor='';
  }
  for(const [id,r] of this.remote)if(!seen.has(id)){this.env.scene.remove(r.char.group);r.char.dispose();this.remote.delete(id);
   if(this.voiceCalledFor===id){this.voiceCalledFor='';this.voice.resetPeer(false);}}
  const snapshotVehicleIds=new Set(s.vehicles.map(v=>v.id));
  for(const vs of s.vehicles){this.vehicleState.set(vs.id,vs);
   const vt=this.vehicleTargets.get(vs.id);
   const vy=vs.pos.y>0?vs.pos.y:surfaceHeight(vs.pos.x,vs.pos.z,undefined,VEHICLE_STEP_UP,true);
   if(vt){vt.pos.set(vs.pos.x,vy,vs.pos.z);vt.yaw=vs.yaw;vt.speed=vs.speed;vt.steer=vs.steer;vt.at=now;}
   else this.vehicleTargets.set(vs.id,{pos:V3(vs.pos.x,vy,vs.pos.z),yaw:vs.yaw,speed:vs.speed,steer:vs.steer,at:now});
   let v=this.vehicles.get(vs.id);
   if(!v&&VEHICLES[vs.kind as VehicleKind]){
    v=new Vehicle(vs.kind as VehicleKind,vs.color,vs.plate);
    v.group.position.set(vs.pos.x,vs.pos.y>0?vs.pos.y:surfaceHeight(vs.pos.x,vs.pos.z,undefined,VEHICLE_STEP_UP,true),vs.pos.z);v.floorY=v.group.position.y;
    v.group.rotation.y=vs.yaw;this.env.scene.add(v.group);this.vehicles.set(vs.id,v);
    this.resolveVehicleContacts(v,false,true);}
   if(!v)continue;
   v.group.visible=!this.inMenu&&!(vs.soldUntil&&vs.soldUntil>Date.now());
   if(vs.sourceId&&vs.stolen)this.npcs.claimTraffic(vs.sourceId,1200);
   v.setAppearance(vs.color,vs.plate);}
  // Dynamic traffic cars sold/impounded on the server disappear for both
  // players; canonical veh-* and local owned-* vehicles are never removed.
  for(const [id,v] of [...this.vehicles]){
   if(id.startsWith('stolen-traffic-')&&!snapshotVehicleIds.has(id)){
    // Bare null reseated us next snapshot (server still claimed the
    // seat) into a disposed vehicle: use the pendingSeat handshake.
    if(this.currentVehicle===id)this.forcedExitVehicle();
    this.env.scene.remove(v.group);v.dispose();this.vehicles.delete(id);
    this.vehicleState.delete(id);this.vehicleTargets.delete(id);}}
 }
 private bindPointer(){let dragging=false,lx=0,ly=0,lastMouseT=0;const el=this.renderer.domElement;
  // A cursor UI layer (lobby/phone/modal/menu) owns the mouse: clicking
  // the canvas beside the lobby panel used to pointer-lock the cursor
  // away from the room buttons, and drag-look rotated the camera
  // behind the phone/pause overlays (paused was not checked).
  const uiOwnsMouse=()=>this.paused||!!document.querySelector('.modal.open,#phone.open,#lobby:not(.hidden),#menu:not(.hidden)');
  // Right-drag is the natural TPS look/aim gesture, but with no
  // contextmenu guard it popped the browser menu on release (and the
  // middle button started a drag-look fighting autoscroll). Only
  // left/right drag; suppress the menu on the canvas while playing.
  el.addEventListener('contextmenu',e=>{if(this.playing)e.preventDefault();});
  el.addEventListener('mousedown',e=>{if(!this.playing||uiOwnsMouse())return;
   if(e.button!==0&&e.button!==2)return;
   dragging=true;lx=e.clientX;ly=e.clientY;
   if(e.button===0&&document.pointerLockElement!==el){
    try{const r=lockPointer(el);
     if(r&&typeof r.catch==='function')r.catch(()=>{});}catch{/* drag-look still works */}}});
  addEventListener('mouseup',()=>dragging=false);
  addEventListener('blur',()=>dragging=false); // mouseup outside the window never fires
  addEventListener('mousemove',e=>{const sens=this.save.settings.sensitivity||1;
   // Invert Y (accessibility): flips pitch only, both pointer-lock
   // and drag-look, never yaw. Default off = mouse down looks down.
   const yDir=this.save.settings.invertY?-1:1;
   if(!this.playing||this.paused||(dragging&&uiOwnsMouse())){dragging=false;return;} // stale lx/ly jumped the camera on resume
   if(document.pointerLockElement===el){
    // Velocity clamp (mouseDeltaLimit): alt-tab/refocus spikes still
    // cap at 140px, but a fast flick coalesced into one event at low
    // fps keeps its full rotation instead of truncating per event.
    const lim=mouseDeltaLimit(lastMouseT?e.timeStamp-lastMouseT:NaN);
    lastMouseT=e.timeStamp;
    const mx=THREE.MathUtils.clamp(e.movementX,-lim,lim),my=THREE.MathUtils.clamp(e.movementY,-lim,lim);
    this.camYaw-=mx*.0026*sens;this.camPitch=THREE.MathUtils.clamp(this.camPitch+my*.0022*sens*yDir,-.18,1.05);}
   else if(dragging){this.camYaw-=(e.clientX-lx)*.006*sens;
    this.camPitch=THREE.MathUtils.clamp(this.camPitch+(e.clientY-ly)*.005*sens*yDir,-.18,1.05);
    lx=e.clientX;ly=e.clientY;}});
  el.addEventListener('wheel',e=>{if(!this.playing||uiOwnsMouse())return;
   // Magnitude-aware: sign-only made trackpads (many tiny deltas) zoom
   // at full notch speed and line-mode wheels (deltaMode=1) crawl.
   const px=e.deltaMode===1?e.deltaY*33:e.deltaMode===2?e.deltaY*400:e.deltaY;
   this.camDist=THREE.MathUtils.clamp(this.camDist+THREE.MathUtils.clamp(px,-120,120)*.009,2.6,15);},{passive:true});
  document.addEventListener('pointerlockchange',()=>{lastMouseT=0; // first event after (re)lock is a refocus spike candidate
   if(!document.pointerLockElement&&this.playing)this.events.emit('state',{pointerUnlocked:true});});
 }
 /** Vertical FOV for the current aspect. The player's FOV setting
  *  (50–90°, default 58°) is the value at 16:9 and wider (ultrawide
  *  gains horizontal view); narrower windows (4:3, split screen,
  *  portrait PC window) raise vertical FOV toward the same horizontal
  *  instead of tunnel vision, capped 17° above the setting (the old
  *  fixed 58°→75° behaviour). Vehicle speed adds up to +10° on top. */
 baseFov(){const raw=this.save.settings.fov;
  const base=typeof raw==='number'&&Number.isFinite(raw)
   ?Math.min(90,Math.max(50,raw)):58;
  const aspect=Math.max(.4,Math.min(4,this.camera.aspect||16/9));
  if(aspect>=16/9)return base;
  const vfov=2*Math.atan(Math.tan(base*Math.PI/360)*(16/9)/aspect)*180/Math.PI;
  return Math.min(base+17,vfov);}
 resize(){const w=Math.max(1,innerWidth),h=Math.max(1,innerHeight);
  this.lastResizeApply=performance.now();
  // A benchmark measures ONE resolution/preset: resizing (or a DPR
  // change at the same CSS size) mid-run mixes two render loads into
  // one report labelled with the final size. Close it as interrupted
  // before the new size applies, same as tab-hide already does.
  if(this.benchmarkUntil&&(w!==this.appliedW||h!==this.appliedH
   ||Math.abs(effectivePixelRatio(this.renderSettings(),devicePixelRatio||1)-this.appliedPixelRatio)>.001))
   this.finishBenchmark(true);
  this.camera.aspect=w/h;this.camera.updateProjectionMatrix();this.applyQuality(true);}
 /**
  * Apply the active quality settings. Cheap to call repeatedly: pixel
  * ratio / size / shadow only touch the GPU when they actually change.
  * The post chain is code-split (dynamic import) and built lazily the
  * first time a preset with post=true is active; until it arrives the
  * game renders direct, then swaps in seamlessly. Turning post off
  * disposes the composer render targets instead of leaking them.
  */
 /** Menu backdrop profile: the menu used to render the FULL gameplay
  *  pipeline (Auto/High: SSAO + bloom + MSAA composer, 2048px shadows,
  *  300m LOD, pixel ratio up to 2, uncapped fps, frozen NPC/traffic still
  *  drawn) behind a slow camera arc — that was the "vào menu cũng lag"
  *  defect. The backdrop now renders direct (renderer MSAA, no composer),
  *  native resolution (pixel ratio capped at 1: sharp, never downscaled),
  *  shadows <=1024px, LOD <=150m, NPC/traffic group hidden (they are not
  *  simulated in menu, so they were frozen statues anyway), and the loop
  *  caps menu at 30fps. Entering the game restores the real preset. */
 private get inMenu(){return this.mode==='menu'&&!this.playing;}
 private menuSettingsCache:{src:any;q:any}|null=null;
 private renderSettings(){const q=this.quality.settings;
  if(!this.inMenu)return q;
  // Cache by settings-object identity, not mode/level/trim: a Custom
  // preset edited from the menu settings keeps mode='custom', the
  // same level and trims 1/1, so the old key never changed and the
  // backdrop kept rendering at the previous scale/shadow/LOD (and
  // applyQuality read the stale reflection/bloom) until the user
  // switched preset. Every real change replaces the settings object
  // (frozen preset, fresh trim cache, fresh custom), so identity is
  // exact and allocation-free.
  if(this.menuSettingsCache?.src===q)return this.menuSettingsCache.q;
  // Backdrop cost is capped at roughly the Low preset whatever the game
  // preset is: on a weak machine (smooth only on Low) a Medium/High menu
  // backdrop missed the 30fps cap and the camera arc juddered. 0.92 scale
  // is a small fill saving behind the menu UI; 0.8 read visibly soft at
  // 1920x1080 (signage/facade detail), so it is not used.
  const mq={...q,post:false,ao:false,msaa:0,aa:false,
   shadow:Math.min(q.shadow,512),
   shadowDist:Math.min(q.shadowDist,40),lod:Math.min(q.lod,76),
   scale:Math.min(q.scale,.92),maxPixelRatio:Math.min(q.maxPixelRatio,1)};
  this.menuSettingsCache={src:q,q:mq};return mq;}
 /** Tone-mapping exposure = time-of-day grade x preset parity scale,
  * capped so night Low (1.34 x ~1.27) cannot blow out. Called from
  * applyQuality and every loopFrame pre-render: main.ts also smooths
  * exposure on a 240ms UI tick toward the unscaled grade, so a one-off
  * write in applyQuality would be undone within a quarter second. */
 private applyExposure(){
  // Cached per game-minute/preset/weather: called every rendered frame,
  // so the cache check itself must not allocate (r33: primitive fields
  // instead of a concatenated string key per frame).
  const minute=Math.round(this.time*60);
  if(minute!==this.expMinute||this.weather!==this.expWeather
   ||this.quality.level!==this.expLevel
   ||this.quality.settings.post!==this.expPost
   ||this.quality.settings.reflection!==this.expRefl){
   this.expMinute=minute;this.expWeather=this.weather;
   this.expLevel=this.quality.level;this.expPost=this.quality.settings.post;
   this.expRefl=this.quality.settings.reflection;
   this.exposureScale=qualityExposureScale(this.quality.level,
    this.quality.settings.post,this.quality.settings.reflection,this.time);
   this.exposureValue=Math.min(1.6,
    exposureForTime(this.time,this.weather)*this.exposureScale);}
  // Always write: main's 240ms smoothing may have overwritten it.
  this.renderer.toneMappingExposure=this.exposureValue;}
 applyQuality(resizeOnly=false){const q=this.renderSettings();
  this.npcs.group.visible=!this.inMenu;
  // Frozen player statue + mission marker are pure draw/shadow cost in
  // the menu backdrop (NPCs already hidden for the same reason).
  if(this.player)this.player.group.visible=!this.inMenu;
  if(this.marker)this.marker.visible=!this.inMenu;
  for(const r of this.remote.values())r.char.group.visible=!this.inMenu&&!r.hidden;
  for(const v of this.vehicles.values())v.group.visible=!this.inMenu;
  const pr=effectivePixelRatio(q,devicePixelRatio||1);
  const w=Math.max(1,innerWidth),h=Math.max(1,innerHeight);
  if(Math.abs(pr-this.appliedPixelRatio)>.001){this.renderer.setPixelRatio(pr);this.appliedPixelRatio=pr;this.appliedW=0;}
  if(w!==this.appliedW||h!==this.appliedH){this.renderer.setSize(w,h);this.appliedW=w;this.appliedH=h;
   if(this.composer){this.composer.setPixelRatio(pr);this.composer.setSize(w,h);}}
  this.env.sun.castShadow=q.shadow>0;
  this.env.setParticleScale(this.quality.settings.particles); // rain drops scale with quality (Low paid full 1600)
  if(q.shadow>0)this.env.setShadow(q.shadow,q.shadowDist);
  // PCF (not PCFSoft) at <=1024px maps: soft radius sampling is a large
  // fragment cost on weak iGPUs and contact shadows carry the grounding.
  // Type change needs material program refresh — only on actual change.
  // Shadow TYPE follows the gameplay preset, not the menu-capped
  // renderSettings: menu shadow <=512 used to force PCF, then entry at
  // High+ flipped to PCFSoft and marked every material needsUpdate —
  // a full program-variant recompile on the first gameplay frame, and
  // the boot warmup had compiled the wrong (menu) variant all along.
  const wantShadowType=this.quality.settings.shadow>1024?THREE.PCFSoftShadowMap:THREE.PCFShadowMap;
  if(this.renderer.shadowMap.type!==wantShadowType){
   this.renderer.shadowMap.type=wantShadowType;
   // Only lit materials sample the shadow map; marking basic/sprite/
   // points/shader materials too forced hundreds of pointless
   // program re-acquisitions in the preset-change frame. Dedupe
   // shared materials (city buckets share a handful). Neighbour
   // variants are prewarmed at boot, so re-acquisition is a cache
   // hit, not a compile.
   const seen=new Set<THREE.Material>();
   this.env.scene.traverse(o=>{const m=(o as THREE.Mesh).material as THREE.Material|THREE.Material[]|undefined;
    for(const x of(Array.isArray(m)?m:m?[m]:[])){
     const mm=x as any;
     if(seen.has(x)||(!mm.isMeshStandardMaterial&&!mm.isMeshPhongMaterial
       &&!mm.isMeshLambertMaterial&&!mm.isMeshToonMaterial))continue;
     seen.add(x);x.needsUpdate=true;}});}
  const forceLod=['potato','verylow','low'].includes(this.quality.level);
  this.player?.setForcedLod(forceLod);
  for(const r of this.remote.values())r.char.setForcedLod(forceLod);
  this.escortChar?.setForcedLod(forceLod);
  // Low presets disable the HDRI reflection upgrade, not image-based fill
  // itself: dropping scene.environment entirely made Low read like night at
  // sunset. The cheap canvas env keeps exposure parity across presets.
  // HDRI only once its variants are warm (see queueHdriWarm); until
  // then the canvas env keeps the frame compile-free.
  if(q.reflection)this.env.ensureHdri(); // lazy 1MB HDRI: Low never pays it
  this.env.scene.environment=q.reflection
   ?((this.hdriWarmDone?this.env.hdriTex:null)||this.envTex):this.envTex;
  const wantKey=q.post?`post:${q.aa&&!(q.msaa>0)?'smaa':'noaa'}:${q.ao?'ao':'noao'}:msaa${q.msaa||0}`:'';
  // Keep the composer cached when post turns off (menu backdrop, Auto
  // step to Low): disposing it meant every return to Medium+ paid RT
  // realloc + pass shader recompiles as a hitch. The render loop gates
  // on postReady (post on AND chain shape matches), so a cached
  // composer costs only its RT memory.
  // A different chain shape (MSAA/AO/SMAA key) still rebuilds.
  if(q.post&&this.composer&&this.composerKey!==wantKey){this.disposeComposer();this.loadComposer(wantKey);}
  else if(q.post&&!this.composer&&!this.composerLoading)this.loadComposer(wantKey);
  // In the menu the backdrop renders direct, but the gameplay chain is
  // built + warmed now (loadComposer renders one off-screen frame) so
  // entry at Medium+ does not pay chunk import + RT alloc + bloom/SSAO
  // program compiles as a swap-in hitch on the first gameplay frames.
  else if(this.inMenu&&this.quality.settings.post&&!this.composer&&!this.composerLoading){
   const gq=this.quality.settings;
   this.loadComposer(`post:${gq.aa&&!(gq.msaa>0)?'smaa':'noaa'}:${gq.ao?'ao':'noao'}:msaa${gq.msaa||0}`);}
  this.postReady=!!this.composer&&q.post&&this.composerKey===wantKey;
  if(this.bloom){this.bloom.strength=q.bloom;this.bloom.radius=q.bloomRadius;this.bloom.threshold=q.bloomThreshold;}
  // Exposure parity (qa8h-r13): Low sunset measured mean 47 vs Medium 74
  // (no bloom/HDRI lift). Scale follows the GAMEPLAY preset, not the
  // menu-capped renderSettings (menu post=false would lift Medium too).
  this.applyExposure();
  if(!resizeOnly)this.toast(`Đồ họa: ${this.quality.mode==='auto'?'Tự động ('+(QUALITY_LABEL[this.quality.level]||this.quality.level)+(this.quality.trim<1?' · tỉ lệ ×'+String(this.quality.trim).replace('.',','):'')+')':QUALITY_LABEL[this.quality.mode]||this.quality.mode}`);}
 private loadComposer(key:string){
  this.composerLoading=true;const gen=++this.composerGen;
  Promise.all([
   import('three/addons/postprocessing/EffectComposer.js'),
   import('three/addons/postprocessing/RenderPass.js'),
   import('three/addons/postprocessing/UnrealBloomPass.js'),
   import('three/addons/postprocessing/SMAAPass.js'),
   import('three/addons/postprocessing/OutputPass.js'),
   import('three/addons/postprocessing/SSAOPass.js'),
  ]).then(([ec,rp,ub,smaa,op,ssao])=>{
   // Quality changed (or game disposed) while the chunk was in flight:
   // never install a stale chain. A superseded load must not clear
   // composerLoading either: disposeComposer already reset it and a
   // newer load may be in flight — clearing it here let applyQuality
   // start a duplicate load that invalidated the newer one.
   if(gen!==this.composerGen)return;
   this.composerLoading=false;
   if(this.disposed||gen!==this.composerGen)return;
   // Chain shape follows the gameplay preset even when prebuilt from
   // the menu (renderSettings there is the capped backdrop profile).
   const q=this.quality.settings;if(!q.post)return;
   // MSAA render target: the default composer target has samples=0, which
   // silently drops the renderer's antialias:true the moment post turns on
   // (medium+ default) — aliased edges then get smeared by SMAA/bloom and
   // the whole frame reads soft. HalfFloat keeps bloom/ACES headroom.
   const rt=new THREE.WebGLRenderTarget(innerWidth,innerHeight,
    {type:THREE.HalfFloatType,samples:q.msaa||0});
   const composer=new ec.EffectComposer(this.renderer,rt);
   composer.setPixelRatio(this.appliedPixelRatio||effectivePixelRatio(q,devicePixelRatio||1));
   composer.addPass(new rp.RenderPass(this.env.scene,this.camera));
   if(q.ao){const ao=new ssao.SSAOPass(this.env.scene,this.camera,innerWidth,innerHeight);
    ao.kernelRadius=6;(ao as any).minDistance=.002;(ao as any).maxDistance=.08;composer.addPass(ao);}
   this.bloom=new ub.UnrealBloomPass(new THREE.Vector2(innerWidth/2,innerHeight/2),q.bloom,q.bloomRadius,q.bloomThreshold); // half-res bloom chain: fill saving, threshold-tight glow unchanged
   composer.addPass(this.bloom);
   // SMAA only when MSAA is off: stacking both is a second full-frame
   // edge filter that softens signs/foliage for no extra aliasing win.
   if(q.aa&&!(q.msaa>0))composer.addPass(new smaa.SMAAPass());
   composer.addPass(new op.OutputPass());
   composer.setSize(innerWidth,innerHeight);
   this.composer=composer;
   // The chain was built from the CURRENT preset (q above), which may
   // differ from the preset that started the load (user/Auto switched
   // Medium->High while the chunk was in flight; applyQuality cannot
   // restart a load already running). Labelling it with the requested
   // key made the next applyQuality dispose + rebuild a chain that
   // was already the right shape — a needless realloc hitch — and
   // postReady claimed ready without checking the key at all.
   this.composerKey=`post:${q.aa&&!(q.msaa>0)?'smaa':'noaa'}:${q.ao?'ao':'noao'}:msaa${q.msaa||0}`;
   // Warm every pass program + RT now, off-screen, BEFORE postReady
   // flips — in the menu AND on a mid-gameplay preset change. The
   // old menu-only warm left bloom/SSAO/output compiles + RT alloc
   // inside the first gameplay frame after switching to Medium+.
   // This runs in the import promise task (settings/pause or menu),
   // and the scene RT variant is already boot-warmed, so the warm
   // render itself is pass compiles only. Direct rendering covers
   // the frames until postReady flips below.
   try{composer.renderToScreen=false;composer.render();
    composer.renderToScreen=true;}catch{/* first gameplay frame warms instead */}
   const rq=this.renderSettings();
   this.postReady=rq.post&&this.composerKey===`post:${rq.aa&&!(rq.msaa>0)?'smaa':'noaa'}:${rq.ao?'ao':'noao'}:msaa${rq.msaa||0}`;
   this.precompileShaders(1200);
  }).catch(err=>{if(gen!==this.composerGen)return; // superseded: newer load owns the flag
   this.composerLoading=false;this.postReady=false;
   console.warn('[veloura] post chain failed to load, rendering direct',err);});
 }
 private disposeComposer(){
  this.composerGen++; // invalidate any in-flight load
  // Reset the loading flag too: a context restore (or preset key
  // change) landing while the post chunk was still importing left
  // composerLoading=true, applyQuality skipped starting a fresh
  // load, the stale promise returned on the gen check — and post
  // stayed off (direct render) until the next resize/quality
  // change, however long that took. The gen-guarded flag clear in
  // loadComposer keeps the stale promise from clobbering a newer
  // load started after this reset.
  this.composerLoading=false;
  if(this.composer){
   for(const pass of this.composer.passes){try{(pass as any).dispose?.();}catch{}
    // qa8h-final: SSAOPass.dispose() frees its RTs/materials but NOT
    // its noise DataTexture — one orphaned GPU texture per chain
    // rebuild (preset key change). Dispose pass-owned textures the
    // upstream dispose misses (SMAA area/search are covered upstream,
    // listed here so a three bump cannot silently re-leak them;
    // double-dispose of a texture is a no-op in the renderer).
    // r44 audit (three 0.180, dispose-event count over the whole
    // chain graph): SSAOPass.dispose() also misses ssaoMaterial and
    // UnrealBloomPass.dispose() misses materialHighPassFilter. An
    // undisposed material never fires onMaterialDispose, so its
    // program refcount in the renderer cache only ever grows — one
    // leaked ref per chain rebuild (context restore / preset key
    // change), pinning both programs for the session. RT-owned
    // textures need no entry here: RT.dispose() makes the renderer
    // deallocate the RT, its colour texture and depth texture.
    const p=pass as any;
    for(const t of[p.noiseTexture,p._areaTexture,p._searchTexture])
     try{t?.dispose?.();}catch{}
    for(const m of[p.ssaoMaterial,p.materialHighPassFilter])
     try{m?.dispose?.();}catch{}}
   try{this.composer.dispose();}catch{}
   this.composer=null;
  }
  // Unconditional: bloom/key/postReady must not outlive the chain
  // even if dispose ran with no composer installed.
  this.bloom=null;this.composerKey='';this.postReady=false;
 }
 setQuality(mode:any){if(this.benchmarkUntil)this.finishBenchmark(true); // one preset per benchmark report
  this.quality.setMode(mode);this.save.settings.quality=this.quality.mode;
  if(this.quality.mode==='auto')this.save.settings.autoLevel=this.quality.level;
  this.profiler.reset();this.applyQuality();this.persist();}
 /** Custom preset: validated/clamped in QualityManager, persisted, applied now. */
 setCustomQuality(partial:any){if(this.benchmarkUntil)this.finishBenchmark(true);
  const applied=this.quality.setCustom(partial);
  this.save.settings.quality='custom';this.save.settings.customQuality=applied;
  this.profiler.reset();this.applyQuality();this.persist();return applied;}
 setFpsCap(v:number){if(this.benchmarkUntil)this.finishBenchmark(true);
  const cap=Number.isFinite(v)?Math.min(240,Math.max(0,Math.round(v))):0;
  this.fpsCap=cap;this.save.settings.fpsCap=cap;this.pacer.reset();this.profiler.reset();this.persist();}
 /** Snap camera south of the player (camYaw=0, default pitch) at the
  *  exact boom updateCamera lerps toward. exitHome/respawnHospital used
  *  to place the camera at z+7 without resetting camYaw, so the lerp
  *  swept it in an arc through the house/player to the opposite side;
  *  goHome teleported without touching the camera at all (city-wide
  *  swoop through culled districts, same class as teleport r10). */
 private snapCameraSouth(){this.camYaw=0;this.camPitch=.32;this.camBoomInit=false;
  if(!this.camera)return; // headless fixtures reach goHome before camera exists
  const cp=Math.cos(this.camPitch);
  this.camera.position.set(this.pos.x,
   Math.max(this.pos.y+1.65+Math.sin(this.camPitch)*this.camDist,this.pos.y+1.1),
   this.pos.z+cp*this.camDist);
  this.camera.lookAt(this.pos.x,this.pos.y+1.65,this.pos.z);}
 teleport(x:number,z:number){if(this.inside)this.exitHome(true);
  // Seat release via the pendingSeat handshake, not a bare null: a
  // stale snapshot reseated the player in the car left behind and
  // the engine loop kept running at the teleport destination.
  this.forcedExitVehicle();this.lockpick=null;this.pendingTheft=null;this.pos.set(x,surfaceHeight(x,z),z);this.visualY=this.pos.y;this.vel.set(0,0,0);
  // Snap the camera with the player (r10): updateCamera lerps toward
  // the new focus, so the camera used to swoop across the map through
  // districts streaming had already culled — a void/floating-geometry
  // flyover on every district teleport. Same offset updateCamera uses.
  const cp=Math.cos(this.camPitch);
  this.camera.position.set(this.pos.x+Math.sin(this.camYaw)*cp*this.camDist,
   Math.max(this.pos.y+1.65+Math.sin(this.camPitch)*this.camDist,this.pos.y+1.1),
   this.pos.z+Math.cos(this.camYaw)*cp*this.camDist);
  this.camera.lookAt(this.pos.x,this.pos.y+1.65,this.pos.z);
  this.toast(this.mode==='online'?'Dịch chuyển gỡ lỗi: máy chủ chống dịch chuyển gian lận sẽ kéo bạn về vị trí cũ.':`Đã dịch chuyển đến ${districtAt(x,z).name}`);}
 /** Headlights: night OR any rain/storm. 'bão' does not contain 'mưa',
  *  so storm daytime used to drive with lights off (police/rival too). */
 private lightsOn(){return this.time>18.2||this.time<5.4||rainIntensity(this.weather)>0;}
 setTimeWeather(time:number,weather:string):boolean{
  // Online the host owns time/weather: a guest mutating locally first only
  // flickered the sky until the next snapshot overwrote it, while the UI
  // still toasted success. Refuse up front instead.
  if(this.mode==='online'&&this.snapshot&&!this.snapshot.players.find(p=>p.id===this.net.playerId)?.host){
   this.toast('Chỉ chủ phòng mới đổi được thời gian/thời tiết của phòng.');return false;}
  // r33: NaN/Infinity time poisoned this.time forever (fixedUpdate
  // adds dt to NaN; sky/lamps/exposure stuck) and an empty weather
  // string silently cleared rain state. Refuse, keep the old sky.
  if(!Number.isFinite(time)||typeof weather!=='string'||!weather.trim())
   return false;
  // One sky per benchmark report, like setQuality/setFpsCap: rain
  // starting (or night falling by hand) mid-measurement changes
  // particles/lighting/draw calls inside the sampled window.
  if(this.benchmarkUntil)this.finishBenchmark(true);
  this.time=((time%24)+24)%24;this.weather=weather;this.weatherHoldUntil=performance.now()+5*60_000; // manual choice is not overridden by the solo weather cycle right away
  this.env.setTimeWeather(this.time,this.weather); // apply now: in menu/pause fixedUpdate does not run and the sky lagged the setting
  if(this.mode==='online')this.net.send({type:'interact',target:'world',action:'time',data:{time:this.time}}),this.net.send({type:'interact',target:'world',action:'weather',data:{weather}});
  return true;}
 private npcProgress(){const p=this.npcProgScratch;p.completed=this.save.completed;p.campaignMission=this.save.campaign?.mission||0;p.level=this.level;return p;}
 nearestInteract(){
  // Inside a home instance only housing prompts exist: city
  // interactables are XZ-distance checked and leaked through the
  // floor (place/job prompts inside the house). Downed likewise
  // only shows the downed/revive prompt, never a run action E
  // cannot actually perform.
  if(this.downed)return {kind:'life',action:'none',
   label:'Bạn đang ngất — chờ đồng đội hoặc cấp cứu…'};
  if(this.inside)return this.housingPrompt();
  // Revive outranks the run prompt: a partner downed beside the
  // fishing pier / basketball hoop could not be revived at all — E
  // kept hooking fish / timing shots until the activity was abandoned.
  const lp0=this.lifePrompt();if(lp0?.action==='revive')return lp0;
  // Run/life prompts own E first: a locked car parked beside a job
  // pickup, hospital door or revive target used to steal the E press
  // and start a lockpick instead of the action the player aimed at.
  // Theft (available from chapter 1, no chapter/level lock) is next.
  const rp=this.runPrompt();if(rp)return rp;
  // After abandoning/failing the campaign mission on its target, E is
  // the explicit restart the toast promises: it must win over nearby
  // NPC/place/theft AND housing/life prompts (c2m3 target sits 4m from
  // the Nhà phố Vĩnh An door, whose prompt ate every restart press).
  if(this.campaignAutoSuppressId&&!this.run&&!this.currentVehicle
   &&this.pos.distanceTo(this.campaignMission.target)<8)
   return {kind:'mission',label:'Làm lại nhiệm vụ'};
  if(lp0)return lp0;
  const hp=this.housingPrompt();if(hp)return hp;
  const tp=this.theftPrompt();if(tp&&(this.lockpick||tp.kind==='chop'
   ||(tp.candidate?.distance??99)<4.4))return tp;
  const npc=this.npcs.nearest(this.pos,4.2);if(npc)return {kind:'npc',label:`Nói chuyện với ${npc.def.name}`,npc};
  let best:any=null,bd=5.2;for(const it of this.city.interactables){const d=Math.hypot(it.x-this.pos.x,it.z-this.pos.z);
   // XZ-only leaked through roofs/decks above the point (life/housing/
   // theft prompts already Y-gate): require the point's own level.
   if(d<bd&&Math.abs(this.pos.y-surfaceHeight(it.x,it.z))<2.6){bd=d;best={kind:'place',label:it.label,it};}}
  if(!this.currentVehicle)for(const [id,v] of this.vehicles){
   if(this.isVehicleSold(id))continue;
   const locked=isTheftVehicleKind(v.spec.kind)&&!this.isOwnedVehicle(id)&&!this.isHotVehicle(id)
    &&!this.vehicleState.get(id)?.driver;
   if(locked)continue;
   const d=v.group.position.distanceTo(this.pos);
   if(d<4.6&&d<bd+1)best={kind:'vehicle',
    label:`Lên ${v.spec.name}${this.isHotVehicle(id)?' (xe bẩn)':''}`,id};}
  if(this.currentVehicle)best={kind:'exit',label:'Xuống phương tiện'};
  // 'exit' excluded too: E in a car near the campaign target started
  // the mission instead of getting out (F still worked, E lied).
  if(best?.kind!=='vehicle'&&best?.kind!=='theft'&&best?.kind!=='chop'&&best?.kind!=='exit'
   &&(this.pos.distanceTo(this.mission.target)<6||this.pos.distanceTo(this.campaignMission.target)<8))best={kind:'mission',label:'Thực hiện mục tiêu nhiệm vụ'};
  return best;}
 interact(){if(this.downed)return false;const n=this.nearestInteract();if(!n)return false;this.audio.resume();this.audio.pickup();
  if(n.kind==='run'){this.runInteract(n.action);return true;}
  if(n.kind==='life'){this.lifeInteract(n.action);return true;}
  if(n.kind==='housing'){this.housingInteract(n.action,n.homeId);return true;}
  if(n.kind==='theft'){if(!this.lockpick&&n.candidate)this.beginLockpick(n.candidate);return true;}
  if(n.kind==='chop'){this.sellStolenVehicle();return true;}
  if(n.kind==='npc'){const hint=this.runNpcHint(n.npc);
   if(hint){// A hint is still a conversation: record it in talk memory.
    const rec=this.records();const talkKey='npc-talk:'+n.npc.def.id;
    const prior=rec[talkKey]||rec['npc-talk:'+n.npc.def.name]||{};
    const talks=(prior.count||0)+1;
    this.npcs.seedMemory(n.npc,talks,prior.lastProgress);
    rec[talkKey]={count:talks,lastAt:Date.now(),lastProgress:n.npc.memory.lastProgress};
    this.persist();
    this.events.emit('dialogue',{name:`${n.npc.def.name} • ${n.npc.def.job}`,text:hint,kind:'npc',x:n.npc.char.group.position.x,z:n.npc.char.group.position.z});return true;}
   // Persistent talk memory is keyed by NPC id (names collide: crowd
   // 'Bà Sáu Nhỏ'/'Chị Lan Anh' are not Bà Sáu/Chị Lan) and seeded back
   // into the NPC so its line matches the save-side count after reload.
   const rec=this.records();const talkKey='npc-talk:'+n.npc.def.id;
   const prior=rec[talkKey]||rec['npc-talk:'+n.npc.def.name]||{};
   this.npcs.seedMemory(n.npc,prior.count||0,prior.lastProgress);
   const text=this.npcs.talk(n.npc,{progress:this.npcProgress()});
   const talks=Math.max((prior.count||0)+1,n.npc.memory.talks);
   rec[talkKey]={count:talks,lastAt:Date.now(),lastProgress:n.npc.memory.lastProgress};
   this.persist();
   const memory=talks>1?` (Đã gặp nhau ${talks} lần — ${n.npc.def.name} nhớ bạn.)`:'';
   const choice=this.save.campaign?.choices?.oldTown;
   // The decision is only real once c6m4 completes: choosing then
   // abandoning the coop stage must not already rebuild/preserve phố.
   const decided=this.save.completed.includes('c6m4');
   const consequence=!decided?'':choice==='preserve-market'?' Chợ cũ vẫn đông vui nhờ quyết định của bạn.'
    :choice==='rebuild'?' Khu mới đang mọc lên, nhiều việc làm hơn nhưng hẻm cũ đã khác.':'';
   const relMap:any={'Bà Sáu':'baSau','Chị Lan':'chiLan','Vy':'khai','Ông Tư':'ongTu'};
   const rk=Object.keys(relMap).find(k=>n.npc.def.name===k);
   const relVal=rk?this.story().rel[relMap[rk]]:0;
   const relLine=relVal>=4?' (Rất quý bạn — người của hẻm.)':relVal<=-3?' (Đang giận bạn vì chuyện cũ.)':'';
   const warn=relLine+(this.life().wanted>=3?' (Người này liếc nhìn bạn lo lắng: "Dạo này cảnh sát hỏi thăm nhiều lắm đấy…")':'');
   this.events.emit('dialogue',{name:`${n.npc.def.name} • ${n.npc.def.job}`,text:text+memory+consequence+warn,kind:'npc',x:n.npc.char.group.position.x,z:n.npc.char.group.position.z});}
  else if(n.kind==='vehicle')this.enterVehicle(n.id);
  else if(n.kind==='exit')this.exitVehicle();
  else if(n.kind==='mission')this.advanceLocalMission(true);
  else if(n.kind==='place')this.startPlaceRun(n.it);
  return true;}
 private placeText(kind:string,label:string){return ({photo:'Góc này rất đẹp. Hai người đứng gần nhau sẽ có một tấm ảnh đáng nhớ.',shop:'Không gian ấm, mùi cà phê và bánh mới nướng. Đây là điểm hẹn quen của người Vịnh Dương.',job:'Công việc đã sẵn sàng. Hoàn thành cẩn thận sẽ nhận tiền và kinh nghiệm.',secret:'Một nơi ít người biết, lưu giữ dấu vết cũ của thành phố.',activity:'Hoạt động đang mở. Rủ đồng đội cùng tham gia để vui hơn.',boat:'Thuyền đã sẵn sàng ở bến. Lên thuyền bằng phím F khi đứng gần.'} as any)[kind]||label;}
 award(money:number,xp:number,msg:string){money=Number.isFinite(money)?Math.round(money):0;xp=Number.isFinite(xp)?Math.round(xp):0;
  // Caps match save migration (100M): uncapped xp/money silently
  // shrank back on reload. Level-up was silent; announce it.
  const prevLevel=this.level;
  this.money=Math.min(100_000_000,Math.max(0,this.money+money));
  this.xp=Math.min(100_000_000,Math.max(0,this.xp+xp));
  this.level=1+Math.floor(this.xp/300);
  this.audio.success();if(msg)this.toast(msg);
  if(this.level>prevLevel)this.toast('Lên cấp '+this.level+'! Mở thêm nhà, nội thất và trang phục theo cấp.'); // VEHICLES has no level field: cars are price-gated only, never promise them here
  this.persist();}
 // Persistent per-activity records (best score / completions / claimed keys)
 // ride inside the save object; SaveSystem spreads unknown fields through
 // store+migrate, so no schema change is needed and old saves keep working.
 records():Record<string,any>{const s=this.save as any;if(!s.records||typeof s.records!=='object'||Array.isArray(s.records))s.records={};return s.records;}
 awardOnce(key:string,money:number,xp:number,msg:string){const r=this.records();if(r['claim:'+key])return false;
  r['claim:'+key]=Date.now();this.award(money,xp,msg);return true;}
 // ---- Life systems: wardrobe / health / hospital / wanted / heist ----
 // __norm is an in-memory-only marker (non-enumerable, so JSON persist
 // never writes it): a marker read back from disk is never trusted, since
 // an older build's life/story may lack fields added since (live P0:
 // persisted __norm + null stolenVehicles crashed boot Object.values).
 private markNorm<T extends object>(o:T):T{
  Object.defineProperty(o,'__norm',{value:1,enumerable:false,configurable:true});
  return o;}
 life():LifeState{const sv=this.save as any;
  // Identity cache: life() runs ~25x per fixed step (updateLife,
  // isVehicleSold per vehicle, injured check...) and the descriptor
  // probe allocated every call. A replaced save.life misses the cache
  // and re-normalizes exactly as before.
  if(this.lifeCache&&sv.life===this.lifeCache)return this.lifeCache;
  if(!sv.life||typeof sv.life!=='object'||Array.isArray(sv.life)
    ||Object.getOwnPropertyDescriptor(sv.life,'__norm')?.enumerable!==false){
   sv.life=this.markNorm(normalizeLife(sv.life));}
  this.lifeCache=sv.life as LifeState;return this.lifeCache;}
story(){const raw=(this.save as any).story;
  if(this.storyCache&&raw===this.storyCache)return this.storyCache;
  if(!raw||typeof raw!=='object'||Array.isArray(raw)
    ||Object.getOwnPropertyDescriptor(raw,'__norm')?.enumerable!==false){
   (this.save as any).story=this.markNorm(normalizeStory(raw));}
  this.storyCache=(this.save as any).story;return this.storyCache;}
 storyState(){const st=this.story();const l=this.life();
  // After the finale the ending stays live through the epilogue: paying
  // the market debt or running hot heists afterwards can still move it
  // (epi-debt promises exactly that), and title/text always come from
  // the same ending record.
  const ending=computeEnding({choices:this.save.campaign?.choices||{},rel:st.rel,
   debtPaid:st.debtPaid,heistDone:l.heistDone,heistGhost:l.heistGhost,wanted:l.wanted});
  const finaleDone=this.save.completed.includes('c6m6');
  if(finaleDone)st.ending=ending.title;
  const shown=endingByTitle(st.ending)||ending;
  return {rel:st.rel,relNames:REL_NAMES,clues:st.clues,keepsakes:st.keepsakes,
   debt:st.debt,debtPaid:st.debtPaid,
   // No ending exists before the finale: showing the computed title/text
   // in the phone app from minute one spoiled (and misstated) it.
   ending:finaleDone?shown.title:'',endingText:finaleDone?shown.text:'',finaleDone,
   epilogue:EPILOGUE.map(e=>({...e,done:st.epilogueDone.includes(e.id)})),
   chapterIntro:CHAPTER_INTROS[CAMPAIGN[Math.max(0,Math.min(Math.floor(this.save.campaign?.mission||0),CAMPAIGN.length-1))].chapter]};}
 private applyRel(rel:any){applyRelDelta(this.story(),rel);}
 payMarketDebt(useDirty:boolean){const st=this.story();const l=this.life();
  // Same escape-hatch rule as launderMoney: paying the debt with dirty
  // money mid-pursuit / mid-heist-escape / while downed converted the
  // confiscatable take into a settled story beat before the bust or
  // hospital custody could seize it.
  if(this.downed||this.pursuitActive||this.run?.source==='heist'){
   this.toast('Đang ngất/bị cảnh sát bám/đang phi vụ — cắt đuôi và tỉnh lại rồi mới trả nợ chợ được.');return false;}
  const r=payMarketDebtRule(st,l,this.money,useDirty);
  if(r.alreadyPaid){this.toast(r.reason);return true;}
  if(!r.ok){this.toast(r.reason);return false;}
  this.money=r.money;
  this.toast(useDirty
   ?'Nợ chợ đã trả bằng tiền bẩn. Chị Lan không hỏi nguồn tiền — nhưng bà Sáu nhìn bạn rất lâu.'
   :'Nợ chợ đã trả bằng tiền sạch! Cả hẻm ăn mừng, Triều Dương mất đòn bẩy siết đất.');
  this.audio.success();this.persist();this.syncMech('story-debt',useDirty?'dirty':'clean');return true;}
 // ---- Persistent room/world snapshot (shared progress) ----
 // Protocol/storage layer: persist this per room code and hand it back on
 // join (see RoomSnapshotV1 in story.ts). Personal money/xp/life/
 // appearance/position are never part of it and never overwritten here.
 roomSnapshot(roomCode=''):RoomSnapshotV1{
  const clone=(v:any)=>JSON.parse(JSON.stringify(v??null));
  return {version:1,savedAt:Date.now(),roomCode:roomCode||this.net.code||'',
   campaign:clone(this.save.campaign||{chapter:1,mission:0,choices:{}}),
   completed:[...this.save.completed],collections:[...this.save.collections],
   jobs:clone(this.save.jobs||{}),story:clone(this.story()),
   housing:clone((this.save as any).home),
   vehicles:{owned:[...this.save.ownedVehicles],config:clone(this.save.vehicleConfig||{}),
    states:[...this.vehicles.entries()]
     // Never snapshot a borrowed rival car (its race position would
     // become its parked spot) or a vehicle the partner is driving
     // (local interpolation is stale; applying it back yanks their car).
     .filter(([id])=>!this.isHotVehicle(id)&&!this.isVehicleSold(id)
      &&!id.startsWith('stolen-')&&id!==this.run?.stage?.rivalVeh
      &&!(this.vehicleState.get(id)?.driver
        &&this.vehicleState.get(id).driver!==this.net.playerId)
      &&!(this.vehicleState.get(id)?.passenger
        &&this.vehicleState.get(id).passenger!==this.net.playerId))
     .map(([id,v])=>({id,
     x:Math.round(v.group.position.x*10)/10,z:Math.round(v.group.position.z*10)/10,
     yaw:Math.round(v.group.rotation.y*1000)/1000,color:v.color}))},
   world:{time:this.time,weather:this.weather}};}
 applyRoomSnapshot(raw:unknown):{applied:boolean;reason:string;conflicts:string[];mission:number}{
  const remote=normalizeRoomSnapshot(raw);
  if(!remote)return{applied:false,reason:'Bản lưu phòng không hợp lệ hoặc sai phiên bản.',
   conflicts:[],mission:this.save.campaign?.mission||0};
  const local=this.roomSnapshot(remote.roomCode);
  // Local savedAt must be the last synced snapshot time, not "now":
  // roomSnapshot() stamps Date.now(), which would make local housing/
  // world always win the merge and silently defeat room restore.
  local.savedAt=this.roomSnapSavedAt;
  const {snapshot:s,conflicts}=mergeRoomSnapshot(local,remote);
  // First join into someone else's room must not erase a real personal
  // home: adopt the room housing only when it is ours (same uid), our
  // save is still pristine, or we already synced this room before.
  const ownHome=(this.save as any).home;
  if(s.housing&&(s.housing as any).uid!==ownHome?.uid){
   s.housing=local.housing;conflicts.push('housing:local-kept');}
  // Standing inside our own home, we are the housing authority: a
  // partner broadcast composed before our just-placed furniture
  // reached the server carries a newer savedAt, so wholesale adoption
  // deleted the paid item from the save (inside.decor still showed
  // it). Keep local housing until we step out; the next snapshot
  // after exit adopts the room copy as usual.
  else if(s.housing&&this.inside&&!this.inside.guest){
   s.housing=local.housing;conflicts.push('housing:local-kept');}
  this.save.campaign=s.campaign;
  this.save.completed=s.completed;
  this.save.collections=s.collections;
  this.save.jobs=s.jobs;
  (this.save as any).story=this.markNorm(normalizeStory(s.story));
  if(s.housing){(this.save as any).home=s.housing;this.normalizeHousing();}
  this.save.ownedVehicles=s.vehicles.owned.length?s.vehicles.owned:this.save.ownedVehicles;
  // Room config is free-form JSON on the wire: same sanitize as migration.
  this.save.vehicleConfig=sanitizeVehicleConfig(s.vehicles.config);
  for(const vs of s.vehicles.states){const v=this.vehicles.get(vs.id);if(!v)continue;
   if(this.currentVehicle===vs.id||this.isHotVehicle(vs.id)||this.isVehicleSold(vs.id))continue;
   // Occupied or rolling vehicles keep their live pose: a room
   // snapshot must never teleport the partner's car (or a coasting
   // one) to a stored parking spot mid-drive.
   const vst=this.vehicleState.get(vs.id);
   if(vst?.driver||vst?.passenger||Math.abs(v.speed)>1)continue;
   const bx=v.group.position.x,bz=v.group.position.z,by=v.group.position.y;
   const byaw=v.group.rotation.y,bfloor=v.floorY;
   v.group.position.set(vs.x,surfaceHeight(vs.x,vs.z,undefined,VEHICLE_STEP_UP,true),vs.z);v.floorY=v.group.position.y;v.group.rotation.y=vs.yaw;v.speed=0;
   // Stored spot may now be inside a building/another car (world or
   // fleet moved since): resolve, and revert rather than embed.
   if(this.resolveVehicleContacts(v).overlap){
    v.group.position.set(bx,by,bz);v.floorY=bfloor;v.group.rotation.y=byaw;continue;}
   if(vs.color)v.setColor(vs.color);
   const st=this.vehicleState.get(vs.id);
   if(st){st.pos={x:v.group.position.x,y:0,z:v.group.position.z};
    st.yaw=v.group.rotation.y;st.speed=0;}}
  this.time=s.world.time;this.weather=s.world.weather;
  this.roomSnapSavedAt=Math.max(this.roomSnapSavedAt,remote.savedAt);
  // Partner advancing campaign progress must not swap the mission
  // target under a campaign run already in progress locally.
  if(this.run?.source!=='campaign')this.loadCampaignMission();
  // Record merged content before persist() so its milestone hook does not
  // bounce the same snapshot straight back to the server.
  this.roomSnapHash=roomWorldSnapshotKey(
   this.roomSnapshot(remote.roomCode) as unknown as RoomWorldSnapshotV1);
  this.persist();
  return{applied:true,reason:'',conflicts,mission:s.campaign.mission};}
 lifeState(){const l=this.life();const now=Date.now();
  return {health:Math.round(l.health),injured:l.injured,downed:this.downed,
   downedLeft:this.downed?Math.ceil(this.downedT):0,dirtyMoney:l.dirtyMoney,
   wanted:l.wanted,wardrobe:[...l.wardrobe],worn:[...l.worn],presets:l.presets,
   disguise:disguiseScore(l.wardrobe,l.worn),heistDone:l.heistDone,heistGhost:l.heistGhost,
   deaths:l.deaths,revives:l.revives,treated:l.treated,
   titles:lifeTitles(l,campaignCompletedCount(this.save.completed),this.save.collections.length),
   banks:BANKS.map(b=>({id:b.id,name:b.name,district:b.district,x:b.x,z:b.z,payout:b.payout,
     guards:b.guards,variant:b.variant,cooldownLeft:heistCooldownLeft(l,b,now)})),
   hospitals:HOSPITALS,shop:CLOTHING_SHOP,
   launderCooldownLeft:launderCooldownLeft(l,now),partnerLife:this.partnerLife,
   equipment:this.jobEquipment(),
   jobBonus:Object.fromEntries(JOBS.map(j=>[j.id,this.jobLevelBonusPct(j.id)])),
   choice:this.save.campaign?.choices||{},theft:this.theftState()};}
 private setWanted(n:number){const l=this.life();l.wanted=Math.max(0,Math.min(5,Math.round(n)));
  l.wantedAt=Date.now();this.persist();
  if(l.wanted>0)this.toast('Mức truy nã: '+'★'.repeat(l.wanted)+' — tránh xa ngân hàng/cảnh sát, đổi trang phục và chờ nguội.');}
 // ---- Fictional vehicle theft / hot vehicle / chop shop / pursuit ----
 private subtitle(name:string,text:string,x=this.pos.x,z=this.pos.z){
  this.events.emit('dialogue',{name,text,kind:'npc',x,z});}
 private isOwnedVehicle(id:string){return isOwnedVehicleId(id)
  &&this.save.ownedVehicles.includes(id.slice(6));}
 private vehicleSoldUntil(id:string){return Math.max(
  this.life().soldVehicles[id]||0,this.vehicleState.get(id)?.soldUntil||0);}
 private isVehicleSold(id:string,now=Date.now()){return this.vehicleSoldUntil(id)>now;}
 private isHotVehicle(id:string){return !!this.life().stolenVehicles[id]
  ||!!this.vehicleState.get(id)?.stolen;}
 private theftRecord(id:string):StolenVehicleRecord|null{
  const life=this.life();const existing=life.stolenVehicles[id];if(existing)return existing;
  const st=this.vehicleState.get(id),v=this.vehicles.get(id);
  if(!st?.stolen||!v||!isTheftVehicleKind(v.spec.kind))return null;
  const rec:StolenVehicleRecord={id,kind:v.spec.kind,
   source:st.sourceId?'traffic':'parked',sourceId:st.sourceId||'',
   plate:st.plate||v.plate,color:st.color||v.color,ownerName:'Chủ xe',
   x:v.group.position.x,z:v.group.position.z,yaw:v.group.rotation.y,
   condition:Math.round(st.condition??st.health??88),heat:st.heat||1,
   stolenAt:Date.now(),alarm:false,witnesses:0};
  life.stolenVehicles[id]=rec;return rec;}
 private ensureStolenVehicle(rec:StolenVehicleRecord){
  let v=this.vehicles.get(rec.id);
  if(!v){v=new Vehicle(rec.kind,rec.color,rec.plate);
   this.env.scene.add(v.group);this.vehicles.set(rec.id,v);}
  v.group.position.set(rec.x,surfaceHeight(rec.x,rec.z,undefined,VEHICLE_STEP_UP,true),rec.z);v.floorY=v.group.position.y;
  v.group.rotation.y=rec.yaw;v.speed=0;v.group.visible=!this.inMenu;
  v.setAppearance(rec.color,rec.plate);
  this.vehicleState.set(rec.id,{...(this.vehicleState.get(rec.id)||{}),id:rec.id,
   kind:rec.kind,pos:{x:rec.x,y:0,z:rec.z},yaw:rec.yaw,speed:0,steer:0,
   driver:null,passenger:null,color:rec.color,plate:rec.plate,
   health:rec.condition,stolen:true,sourceId:rec.sourceId,heat:rec.heat,
   condition:rec.condition});
  this.resolveVehicleContacts(v);
  rec.x=v.group.position.x;rec.z=v.group.position.z;rec.yaw=v.group.rotation.y;
  return v;}
 private restoreStolenVehicles(){
  const life=this.life();const now=Date.now();
  for(const rec of Object.values(life.stolenVehicles)){
   if(rec.sourceId)this.npcs.claimTraffic(rec.sourceId,1200);
   this.ensureStolenVehicle(rec);}
  for(const [id,until] of Object.entries(life.soldVehicles)){
   if(until<=now){delete life.soldVehicles[id];continue;}
   const v=this.vehicles.get(id);if(v)v.group.visible=false;}}
 private syncStolenPositions(){
  const life=this.life();
  for(const rec of Object.values(life.stolenVehicles)){
   const v=this.vehicles.get(rec.id);if(!v)continue;
   rec.x=Math.round(v.group.position.x*10)/10;
   rec.z=Math.round(v.group.position.z*10)/10;
   rec.yaw=Math.round(v.group.rotation.y*1000)/1000;
   rec.color=v.color;rec.plate=v.plate;}}
 private witnessesNear(x:number,z:number,radius=26){
  let n=0;for(const a of this.npcs.agents as any[]){
   if(a.homeHidden||a.activity==='sleep')continue;
   const p=a.char.group.position;
   if(Math.hypot(p.x-x,p.z-z)<=radius)n++;}
  return n;}
 private theftCandidates(){
  const out:any[]=[];
  if(this.currentVehicle||this.inside||this.downed)return out;
  for(const [id,v] of this.vehicles){
   if(this.isOwnedVehicle(id)||!isTheftVehicleKind(v.spec.kind))continue;
   if(this.isVehicleSold(id)||this.isHotVehicle(id))continue;
   if(Math.abs(v.speed)>1.15||id===this.run?.stage?.rivalVeh)continue; // rolling/rival car is not a parked target
   const st=this.vehicleState.get(id);
   if(st?.driver||st?.passenger)continue;
   if(Math.abs(v.group.position.y-this.pos.y)>2.2)continue; // deck above/below is not reachable
   const d=v.group.position.distanceTo(this.pos);
   if(d<5.4)out.push({id,source:'parked',sourceId:'',kind:v.spec.kind,
    x:v.group.position.x,z:v.group.position.z,y:v.group.position.y,yaw:v.group.rotation.y,
    color:v.color,plate:v.plate,name:v.spec.name,distance:d});}
  for(const t of this.npcs.stoppedTrafficNear(this.pos,5.4,1.15)){
   const id='stolen-'+t.id;
   if(this.isVehicleSold(id)||this.isVehicleSold(t.id)||this.isHotVehicle(id))continue;
   if(Math.abs(t.y-this.pos.y)>2.2)continue;
   out.push({id,source:'traffic',sourceId:t.id,kind:t.kind,x:t.x,z:t.z,y:t.y,yaw:t.yaw,
    color:t.color,plate:'VD-'+(3100+Number(t.id.split('-')[1]||0)),
    name:VEHICLES[t.kind].name,distance:t.distance});}
  if(!out.length)return out;
  // Line of sight: XZ distance alone offered lockpicks through
  // building walls/fences (car on the far side, prompt on this side).
  const cols=this.colliders.queryInto(this.colliderScratch,
   this.pos.x,this.pos.z,this.colliderQueryR);
  return out.filter(c=>lineOfSightClear(this.pos.x,this.pos.z,c.x,c.z,
   cols,this.pos.y)).sort((a,b)=>a.distance-b.distance);}
 private theftPrompt(){
  if(this.lockpick){const lp=this.lockpick;
   const pct=Math.min(100,Math.round(lp.progress*100));
   return {kind:'theft',action:'lockpick',id:lp.id,
    label:this.pendingTheft?.acked?`Xe đã mở khóa — quay lại ${lp.name} để nhận xe`
     :this.pendingTheft?`Đang nổ máy ${lp.name} · chờ đồng bộ…`
     :lp.alarm?`Còi báo động! Giữ E bẻ khóa ${lp.name} · ${pct}%`
     :`Giữ E bẻ khóa ${lp.name} · ${pct}%`};}
  if(this.currentVehicle){
   const id=this.currentVehicle,v=this.vehicles.get(id);
   if(v&&this.isHotVehicle(id)){
    const shop=CHOP_SHOPS.map(s=>({s,d:Math.hypot(s.x-v.group.position.x,s.z-v.group.position.z)}))
     .sort((a,b)=>a.d-b.d)[0];
    if(shop&&shop.d<15&&this.atStageLevel(shop.s.x,shop.s.z,v.group.position.y)){
     const rec=this.theftRecord(id);const left=chopCooldownLeft(this.life(),Date.now());
     const quote=rec?chopQuote(rec,{wanted:this.life().wanted}):null;
     return {kind:'chop',action:'chop',id,shopId:shop.s.id,
      label:this.pursuitActive||this.run?.source==='heist'
       ?'Cảnh sát đang bám/đang phi vụ — cắt đuôi xong xưởng mới nhận xe'
       :Math.abs(v.speed)>2.5?`Dừng xe để bán tháo tại ${shop.s.name}`
       :left>0?`Xưởng đang tản hàng · chờ ${Math.ceil(left/60)} phút`
       :quote&&!quote.ok?quote.reason
       :`Bán tháo xe bẩn · ~${quote?.dirty.toLocaleString('vi-VN')} xu bẩn (E)`};}}}
  const c=this.theftCandidates()[0];
  if(!c)return null;
  const left=vehicleLockoutLeft(this.life(),c.id,Date.now());
  return {kind:'theft',action:'lockpick',id:c.id,candidate:c,
   label:left>0?`${c.name} đang khóa chặt · chờ ${left} giây`
    :`Giữ E bẻ khóa ${c.name}${c.source==='traffic'?' đang dừng':''} · rủi ro còi/chủ xe`};}
 private beginLockpick(candidate:any){
  if(this.lockpick||this.pendingTheft||this.currentVehicle||this.downed)return false;
  // Frozen stage (sequence/fishing/photo/choice/blind/countdown) owns
  // E and movement: E-hold lockpicked the car beside it while the
  // stage's own E action scored at the same time. Theft during a
  // non-frozen run stays legal sandbox.
  if(this.runFrozen()){this.toast('Đang tập trung làm việc — xong công đoạn này rồi mới bẻ khóa được.');return false;}
  const left=vehicleLockoutLeft(this.life(),candidate.id,Date.now());
  if(left>0){this.toast(`Khóa xe vừa bị kích hoạt, chờ ${left} giây rồi thử lại.`);return false;}
  const witnesses=this.witnessesNear(candidate.x,candidate.z,26);
  const profile=lockpickProfile(candidate.kind,{source:candidate.source,witnesses,
   disguise:disguiseScore(this.life().wardrobe,this.life().worn),level:this.level,
   night:this.time>19||this.time<5,wanted:this.life().wanted,roll:Math.random()});
  this.lockpick={...candidate,progress:0,duration:profile.durationSec,
   alarmAt:profile.alarmAt,alarm:false,witnesses,ownerName:'Chủ xe',
   releaseT:0,attemptId:'theft-'+Date.now().toString(36)+'-'+(++this.theftSeq)};
  this.audio.pickup();
  this.subtitle('Xe của người dân',witnesses>2
   ?'Phố đang đông người. Bẻ khóa lúc này rất dễ bị nhìn thấy.'
   :'Giữ E để bẻ khóa. Thả E hoặc đi xa là dừng, còi có thể kêu bất cứ lúc nào.',
   candidate.x,candidate.z);
  return true;}
 private triggerTheftAlarm(lp:any){
  if(lp.alarm)return;lp.alarm=true;
  const at=V3(lp.x,0,lp.z);
  this.audio.vehicleAlarm(at,3.2);this.alarmTimer=3.2;
  this.npcs.notifyHorn(at,38);
  const crime=this.npcs.notifyCrime(at,38);
  lp.ownerName=crime.ownerName;lp.witnesses=Math.max(lp.witnesses,crime.witnesses);
  const wanted=theftWanted(lp.kind,{source:lp.source,alarm:true,witnesses:lp.witnesses});
  this.setWanted(Math.max(this.life().wanted,wanted));
  this.subtitle(crime.ownerName,lp.source==='traffic'
   ?'Ê! Xe tôi đang dừng mà! Bỏ tay ra, tôi gọi cảnh sát rồi!'
   :'Trời ơi, xe của tôi! Ai đó giữ người này lại, báo cảnh sát đi!',lp.x,lp.z);
  this.syncMech('theft-alarm',lp.name);
  this.startPursuit('alarm');}
 private failLockpick(reason:string,penalize=true){
  const lp=this.lockpick;if(!lp)return;
  this.lockpick=null;this.pendingTheft=null;
  if(penalize){
   const r=applyTheftFailure(this.life(),{vehicleId:lp.id,kind:lp.kind,
    source:lp.source,alarm:lp.alarm,witnesses:lp.witnesses,nowMs:Date.now()});
   this.toast(reason+` Xe khóa chặt 60 giây${r.wanted?`, truy nã ${r.wanted}★`:''}.`);
   this.syncMech('theft-fail',lp.name);
  }else this.toast(reason);
  this.persist();}
 private completeLockpick(){
  const lp=this.lockpick;if(!lp||this.pendingTheft)return;
  if(lp.source==='parked'){const pv=this.vehicles.get(lp.id);
   if(!pv||Math.abs(pv.speed)>1.15||Math.hypot(pv.group.position.x-lp.x,pv.group.position.z-lp.z)>2.5){
    this.failLockpick('Chiếc xe đã di chuyển trước khi mở được khóa.',lp.alarm);return;}}
  const rec:StolenVehicleRecord={id:lp.id,kind:lp.kind,source:lp.source,
   sourceId:lp.sourceId,plate:lp.plate,color:lp.color,ownerName:lp.ownerName,
   x:lp.x,z:lp.z,yaw:lp.yaw,condition:Math.round(84+Math.random()*13),
   heat:theftWanted(lp.kind,{source:lp.source,alarm:lp.alarm,witnesses:lp.witnesses}),
   stolenAt:Date.now(),alarm:lp.alarm,witnesses:lp.witnesses};
  if(this.mode==='online'){
   this.pendingTheft={record:rec,until:performance.now()+7000};
   if(lp.source==='traffic')this.net.send({type:'interact',target:lp.sourceId,
    action:'theft-spawn',data:{kind:lp.kind,sourceId:lp.sourceId,x:lp.x,z:lp.z,
     yaw:lp.yaw,color:lp.color,plate:lp.plate,heat:rec.heat,condition:rec.condition,
     alarm:lp.alarm,witnesses:lp.witnesses}});
   else this.net.send({type:'interact',target:lp.id,action:'theft-claim',
    data:{heat:rec.heat,condition:rec.condition,alarm:lp.alarm,witnesses:lp.witnesses}});
   return;}
  this.finalizeTheft(rec,this.net.playerId||'solo');}
 private finalizeTheft(rec:StolenVehicleRecord,stolenBy:string){
  const lp=this.lockpick;this.lockpick=null;this.pendingTheft=null;
  if(rec.sourceId)this.npcs.claimTraffic(rec.sourceId,1200);
  const mine=!stolenBy||stolenBy===this.net.playerId||this.mode!=='online';
  if(mine)applyTheftSuccess(this.life(),rec,Date.now());
  else{this.life().stolenVehicles[rec.id]=rec;
   this.setWanted(Math.max(this.life().wanted,2));}
  this.ensureStolenVehicle(rec);
  this.subtitle(rec.ownerName,rec.source==='traffic'
   ?'Tài xế hoảng hốt bỏ chạy! Xe này giờ là xe bẩn, cảnh sát sẽ để ý biển số.'
   :'Xe đã nổ máy. Đây là xe bẩn — gara hợp pháp không nhận, chỉ xưởng tháo xe mới mua.',
   rec.x,rec.z);
  this.toast(`Đã lấy ${VEHICLES[rec.kind].name} · truy nã ${this.life().wanted}★ · bán tháo ở cảng Đông Thành hoặc hẻm Vĩnh An.`);
  if(!mine)this.toast('Đồng đội đã lấy xe trước; bạn là đồng phạm nếu ngồi cùng.');
  this.startPursuit('theft');this.persist();
  this.enterVehicle(rec.id);}
 /** Ack recheck: the server confirming late must not teleport the player
  *  into a car they walked away from, or pay chop money across town.
  *  A confirmed-but-not-ready ack is deferred (waypoint + collect in
  *  person), never dropped — the server already stole/sold the vehicle. */
 private theftAckReady(rec:any){
  // XZ-only collected (and auto-seated into) the car from the deck
  // above it; the ack recheck must be on the car's own level.
  const vy=this.vehicles.get(rec.id)?.group.position.y??groundHeight(rec.x,rec.z);
  return !this.downed&&!this.inside&&!this.currentVehicle
   &&Math.hypot(this.pos.x-rec.x,this.pos.z-rec.z)<=12
   &&Math.abs(this.pos.y-vy)<=2.6;}
 private chopAckReady(pending:any){
  const v=this.vehicles.get(pending.id);
  if(this.downed||this.inside)return false;
  // Deferred collection is still a chop transaction: the conditions
  // sellStolenVehicle refuses (pursuit alongside / mid-heist) must
  // defer the payout, not pay dirty money through them — and a
  // wanted-5 / cooldown refusal inside applyChopSale at collect time
  // cleared the pending while the shop already owned the car, losing
  // the money for good. Acked pendings have no expiry: wait it out.
  if(this.pursuitActive||this.run?.source==='heist')return false;
  if(this.life().wanted>=5||chopCooldownLeft(this.life(),Date.now())>0)
   return false;
  if(Math.hypot(this.pos.x-pending.shop.x,this.pos.z-pending.shop.z)>18)return false;
  if(!this.atStageLevel(pending.shop.x,pending.shop.z))return false; // no collecting chop money from the deck above the shop
  if(this.currentVehicle===pending.id)
   return !!v&&Math.abs(v.speed)<=4
    &&Math.hypot(v.group.position.x-pending.shop.x,v.group.position.z-pending.shop.z)<=20;
  return true;} // on foot at the shop: collect the money in person
 private updateTheft(dt:number){
  if(this.pendingTheft?.acked){
   const rec=this.pendingTheft.record;
   if(this.theftAckReady(rec)){this.finalizeTheft(rec,this.pendingTheft.stolenBy);return;}
   if(performance.now()>this.pendingTheft.until){
    // Confirmed stolen but never collected: release it server-side so
    // the room does not keep an orphan hot vehicle forever.
    if(this.mode==='online')this.net.send({type:'interact',target:rec.id,action:'theft-impound',data:{}});
    this.failLockpick('Bạn không quay lại nhận xe, chủ xe/cảnh sát đã thu hồi chiếc xe.',false);return;}}
  else if(this.pendingTheft&&performance.now()>this.pendingTheft.until){
   this.failLockpick('Máy chủ chưa xác nhận chiếc xe, vụ trộm bị hủy để tránh lệch đồng bộ.');return;}
  if(this.pendingChop?.acked){
   if(this.chopAckReady(this.pendingChop)){
    const pending=this.pendingChop;this.pendingChop=null;
    this.finalizeChop(pending.id,pending.shop,pending.partnerDirty);}}
  else if(this.pendingChop&&performance.now()>this.pendingChop.until)
   this.resolveChopTimeout();
  const lp=this.lockpick;if(!lp||this.pendingTheft)return;
  if(lp.source==='traffic'){
   const t=this.npcs.stoppedTrafficNear(V3(lp.x,0,lp.z),7,3)
    .find(x=>x.id===lp.sourceId);
   if(!t){this.failLockpick('Xe đang dừng đã chạy mất trước khi mở được khóa.',lp.alarm);return;}
   lp.x=t.x;lp.z=t.z;lp.y=t.y;lp.yaw=t.yaw;}
  const dist=Math.hypot(this.pos.x-lp.x,this.pos.z-lp.z);
  // XZ-only kept the lockpick running from the deck above the car
  // (candidate search Y-gates, the hold itself did not).
  if(this.downed||this.currentVehicle||dist>6
   ||Math.abs(this.pos.y-(lp.y??this.pos.y))>2.6){
   this.failLockpick(lp.alarm?'Bạn bỏ chạy khi còi đang kêu.':'Bạn rời khỏi xe, bẻ khóa bị hủy.',lp.alarm);
   return;}
  if(lp.alarm&&this.npcs.crimeOwnerDistance(this.pos)<2.25){
   this.damageHealth(6,'Chủ xe kéo bạn ra khỏi xe');
   this.failLockpick(`${lp.ownerName} đã chặn được bạn trước khi xe nổ máy.`);
   return;}
  if(this.input.down('KeyE')){
   lp.releaseT=0;lp.progress=Math.min(1,lp.progress+dt/lp.duration);
   if(!lp.alarm&&lp.progress>=lp.alarmAt)this.triggerTheftAlarm(lp);
   if(lp.progress>=1)this.completeLockpick();
  }else{
   lp.releaseT+=dt;
   if(lp.alarm&&lp.releaseT>.8){
    this.failLockpick('Bạn thả tay khi còi báo động đang kêu.');return;}
   lp.progress=Math.max(0,lp.progress-dt*.32);
   if(lp.progress<=0&&lp.releaseT>1.2)this.lockpick=null;}}
 /** Chop-hold (r59): the server sells the car + records the cooldown
  *  BEFORE acking the seller, and that ack is a direct send with no
  *  queue (unlike the partner split, ack-queued since r52). A lost ack
  *  or a reload while collection was deferred used to drop the RAM-only
  *  pendingChop — car gone, partner paid, seller paid nothing. Persist
  *  the claim in records (sanitizer-safe fields, claim: retention) and
  *  flush BEFORE the claim leaves, like the heist-split hold (r42):
  *  best=partnerDirty, count=shop index+1, completions=acked,
  *  at=claim sent, lastAt=last resend, rank=room code. */
 private writeChopHold(pending:any){
  const shopIdx=CHOP_SHOPS.findIndex(s=>s.id===pending.shop?.id);
  this.records()['claim:chop-hold:'+pending.id]={
   best:Math.max(0,Math.floor(pending.partnerDirty)||0),
   count:shopIdx+1,completions:pending.acked?1:0,
   at:pending.sentAt||Date.now(),lastAt:pending.resentAt||0,
   rank:String(pending.room||'').slice(0,8)};}
 private clearChopHold(id:string){
  delete this.records()['claim:chop-hold:'+id];}
 /** Late-ack marker (r61, residual r60B): hold hết hạn 25 phút
  *  (solo/mất mạng) phải thôi chặn bán tháo, nhưng server đã bán +
  *  queue ack giao lại khi vào phòng (r60) — xóa sạch hold thì ack
  *  giao lại không khớp pending nào, Game bỏ qua mà NetClient vẫn
  *  split-ack retire phía server, tiền mất vĩnh viễn. Marker cùng
  *  shape hold nhưng KHÔNG khôi phục thành pending chặn bán; chỉ
  *  ack tới muộn (hoặc marker đã acked) mới dựng lại pending thu
  *  tiền. completions=acked như hold. */
 private writeChopLate(pending:any,acked=false){
  const shopIdx=CHOP_SHOPS.findIndex(s=>s.id===pending.shop?.id);
  if(shopIdx<0)return;
  this.records()['claim:chop-late:'+pending.id]={
   best:Math.max(0,Math.floor(pending.partnerDirty)||0),
   count:shopIdx+1,completions:acked?1:0,
   at:pending.sentAt||Date.now(),lastAt:pending.resentAt||0,
   rank:String(pending.room||'').slice(0,8)};}
 private clearChopLate(id:string){
  delete this.records()['claim:chop-late:'+id];}
 /** Hold/marker còn lưu cho một xe: nguồn dựng lại pending khi ack
  *  tới lúc không có pendingChop (hết hạn solo, ack ở menu...). */
 private chopClaimRecord(id:string){
  const rec=this.records();
  for(const prefix of ['claim:chop-hold:','claim:chop-late:']){
   const v=rec[prefix+id];
   if(!v||typeof v!=='object')continue;
   const shop=CHOP_SHOPS[Math.floor(v.count)-1];
   if(!shop||!/^(veh-\d|stolen-traffic-\d{1,3})$/.test(id))continue;
   return {shop,late:prefix.includes('late'),
    partnerDirty:Math.min(Math.floor(CHOP_MAX_DIRTY/2),
     Math.max(0,Math.floor(v.best)||0)),
    acked:!!v.completions,
    sentAt:Number.isFinite(v.at)?v.at:Date.now(),
    resentAt:Number.isFinite(v.lastAt)?v.lastAt:0,
    room:typeof v.rank==='string'?v.rank:''};}
  return null;}
 /** Re-entry (solo or online): an acked hold is money already owed —
  *  collect in person at the shop; an unacked hold re-arms the timeout
  *  resolution instead of letting the same car be sold twice. */
 private restoreChopHold(){
  if(this.pendingChop)return;
  for(const [k,v] of Object.entries(this.records())){
   if(!k.startsWith('claim:chop-hold:')||!v||typeof v!=='object')continue;
   const id=k.slice('claim:chop-hold:'.length);
   const shop=CHOP_SHOPS[Math.floor(v.count)-1];
   if(!shop||!/^(veh-\d|stolen-traffic-\d{1,3})$/.test(id)
    ||!this.life().stolenVehicles[id]){
    delete this.records()[k];continue;} // stale: already paid/impounded
   this.pendingChop={id,shop,
    partnerDirty:Math.min(Math.floor(CHOP_MAX_DIRTY/2),
     Math.max(0,Math.floor(v.best)||0)),
    acked:!!v.completions,
    sentAt:Number.isFinite(v.at)?v.at:Date.now(),
    resentAt:Number.isFinite(v.lastAt)?v.lastAt:0,
    room:typeof v.rank==='string'?v.rank:'',
    until:performance.now()+7000};
   if(this.pendingChop.acked){
    this.parkCollectWaypoint(shop.x,shop.z,shop.name);
    this.toast(`Xưởng ${shop.name} đang giữ tiền bán tháo của bạn — quay lại để nhận.`);}
   return;}
  // Marker ack muộn đã xác nhận (ack tới lúc đang bán xe khác, r61):
  // tiền đã owed, khôi phục pending acked thu tại xưởng. Marker chưa
  // ack giữ nguyên chờ ack giao lại, không chặn bán tháo; marker của
  // xe không còn record (đã thu solo/tịch thu) là stale, xóa để ack
  // replay không dựng lại giao dịch đã xong.
  for(const [k,v] of Object.entries(this.records())){
   if(!k.startsWith('claim:chop-late:')||!v||typeof v!=='object')continue;
   const id=k.slice('claim:chop-late:'.length);
   const claim=this.chopClaimRecord(id);
   if(!claim||!this.life().stolenVehicles[id]){
    delete this.records()[k];continue;}
   if(!claim.acked)continue;
   this.clearChopLate(id);
   this.pendingChop={id,shop:claim.shop,
    partnerDirty:claim.partnerDirty,acked:true,
    sentAt:claim.sentAt,resentAt:claim.resentAt,room:claim.room,
    until:performance.now()+7000};
   this.writeChopHold(this.pendingChop);
   this.parkCollectWaypoint(claim.shop.x,claim.shop.z,claim.shop.name);
   this.toast(`Xưởng ${claim.shop.name} đang giữ tiền bán tháo của bạn — quay lại để nhận.`);
   return;}}
 /** Confirmed sale, collect in person: step out of / hide the sold car
  *  and pin the shop (shared by the ack path and lost-ack recovery). */
 private deferChopCollect(pending:any){
  const id=pending.id;
  if(this.currentVehicle===id){const v=this.vehicles.get(id);
   if(v){const side=new THREE.Vector3(1.8,0,0).applyAxisAngle(UP,v.group.rotation.y);
    this.pos.copy(v.group.position).add(side);
    this.pos.y=surfaceHeight(this.pos.x,this.pos.z,this.pos.y);this.visualY=this.pos.y;
    v.speed=0;v.group.visible=false;}
   this.forcedExitVehicle();}
  else{const v=this.vehicles.get(id);
   // Deferred while downed/on foot (goDown already forced the seat
   // release): the sold car stayed visible and driveable until
   // collection. The shop owns it — hide it whoever sat in it.
   if(v){v.speed=0;v.group.visible=false;}}
  this.parkCollectWaypoint(pending.shop.x,pending.shop.z,pending.shop.name);
  this.toast(`Xưởng đã nhận xe — quay lại ${pending.shop.name} để nhận tiền bán tháo.`);}
 /** No ack within the wait window. Never drop the pending on a guess:
  *  (1) snapshot soldUntil ~ claim time + 20min proves the sale went
  *  through and only the ack was lost — defer-collect like an ack;
  *  (2) otherwise re-send the claim in the SAME room, throttled — a
  *  claim that never arrived acks/rejects for real, one that already
  *  sold answers theft-reject missing (ignored here, no double mint);
  *  (3) after 25min with neither, expire so selling is not blocked
  *  forever (evidence window is gone by then either way). */
 private resolveChopTimeout(){
  const pending=this.pendingChop;if(!pending)return;
  const now=Date.now();
  const soldUntil=this.vehicleState.get(pending.id)?.soldUntil||0;
  if(soldUntil&&Math.abs(soldUntil-((pending.sentAt||0)+20*60_000))<=180_000){
   pending.acked=true;this.writeChopHold(pending);
   this.deferChopCollect(pending);return;}
  if(now-(pending.sentAt||now)>25*60_000){
   // Hết hạn chặn bán, nhưng để lại marker ack muộn (r61): server có
   // thể đã bán + queue ack giao lại khi vào phòng (r60), ack đó
   // phải dựng lại được giao dịch thay vì bị bỏ qua rồi retire mất.
   this.writeChopLate(pending);
   this.pendingChop=null;this.clearChopHold(pending.id);
   this.toast('Xưởng chưa xác nhận giao dịch bán tháo cũ — nếu xác nhận tới muộn, tiền vẫn được giữ tại xưởng cho bạn.');
   this.persist();return;}
  if(this.mode==='online'&&this.net.connected
   &&(pending.room||'')===(this.net.code||'')
   &&(!pending.resentAt||now-pending.resentAt>=60_000)){
   pending.resentAt=now;this.writeChopHold(pending);
   this.net.send({type:'interact',target:pending.id,action:'theft-chop',
    data:{partnerDirty:pending.partnerDirty}});}
  pending.until=performance.now()+5000;}
 private sellStolenVehicle(){
  const id=this.currentVehicle;if(!id||this.pendingChop)return false;
  // Same escape-hatch rule as launder/hospital/clothes: the shop took
  // the hot car (and paid dirty money) with patrol units alongside or
  // mid-heist-escape — chopQuote only refused at wanted>=5, so a
  // wanted-4 chase ended by selling the evidence in front of police.
  if(this.pursuitActive||this.run?.source==='heist'){
   this.toast('Cảnh sát đang bám/đang phi vụ — cắt đuôi xong xưởng mới nhận xe.');return false;}
  const v=this.vehicles.get(id),rec=this.theftRecord(id);
  if(!v||!rec){this.toast('Xe sở hữu hợp pháp không bán tháo được.');return false;}
  if(Math.abs(v.speed)>2.5){this.toast('Dừng hẳn xe trong sân xưởng rồi bấm E bán tháo.');return false;}
  const shop=CHOP_SHOPS.find(s=>Math.hypot(s.x-v.group.position.x,s.z-v.group.position.z)<15&&this.atStageLevel(s.x,s.z,v.group.position.y));
  if(!shop){this.toast('Đưa xe bẩn tới kho cảng Đông Thành hoặc xưởng hẻm Vĩnh An.');return false;}
  const left=chopCooldownLeft(this.life(),Date.now());
  if(left>0){this.toast(`Xưởng đang tản hàng, quay lại sau ${Math.ceil(left/60)} phút.`);return false;}
  const quote=chopQuote(rec,{wanted:this.life().wanted,
   recentSales:this.life().chopLastAt&&Date.now()-this.life().chopLastAt<3600_000?1:0});
  if(!quote.ok){this.toast(quote.reason);return false;}
  const st=this.vehicleState.get(id);
  // Split only with a partner who can actually receive it: a disconnected
  // teammate's seat claim survives for reconnect, but the peerNotice
  // carrying their half only reaches connected players — splitting with
  // the ghost seat halved the seller's payout into the void.
  const partnerAboard=!!st&&[st.driver,st.passenger]
   .some(p=>p&&p!==this.net.playerId&&this.remote.get(p)?.connected);
  const partnerDirty=partnerAboard?Math.floor(quote.dirty/2):0;
  if(this.mode==='online'){
   this.pendingChop={id,shop,partnerDirty,until:performance.now()+7000,
    sentAt:Date.now(),room:this.net.code||''};
   // Hold + synchronous flush BEFORE the claim leaves: a disconnect or
   // reload in the ack window must not lose a sale the server records.
   this.writeChopHold(this.pendingChop);this.flushPersist();
   this.net.send({type:'interact',target:id,action:'theft-chop',data:{partnerDirty}});
   this.subtitle(shop.name,'Đợi xưởng kiểm tra biển số và đồng bộ với đồng đội…',
    shop.x,shop.z);
   return true;}
  return this.finalizeChop(id,shop,partnerDirty);}
 private finalizeChop(id:string,shop:any,partnerDirty=0){
  const v=this.vehicles.get(id);const rec=this.theftRecord(id);
  const r=applyChopSale(this.life(),id,Date.now(),{splitWithPartner:partnerDirty>0});
  this.pendingChop=null;
  if(!r.ok){this.toast(r.reason);return false;}
  this.clearChopHold(id);this.clearChopLate(id);
  if(this.currentVehicle===id){
   if(v){const spot=this.vehicleExitSpot(v);this.pos.set(spot.x,spot.y,spot.z);}
   this.pos.y=surfaceHeight(this.pos.x,this.pos.z,this.pos.y);this.visualY=this.pos.y;
   // Handshake, not a bare null + hand-rolled pendingSeat: the manual
   // release never cleared vehicleState driver/passenger, so the sold
   // car kept claiming our seat in every later snapshot merge.
   this.forcedExitVehicle();}
  if(v){v.speed=0;v.group.visible=false;
   if(id.startsWith('stolen-traffic-')&&this.mode!=='online'){
    this.env.scene.remove(v.group);v.dispose();this.vehicles.delete(id);
    this.vehicleState.delete(id);this.vehicleTargets.delete(id);}}
  this.subtitle(shop?.name||'Xưởng tháo xe',
   `Xe ${rec?.plate||''} đã tháo xong. Nhận ${r.dirty.toLocaleString('vi-VN')} xu bẩn${r.partnerDirty?`, đồng đội nhận ${r.partnerDirty.toLocaleString('vi-VN')}`:''}. Tiền này phải rửa mới tiêu được.`,
   shop?.x??this.pos.x,shop?.z??this.pos.z);
  this.toast(`Bán tháo xong: +${r.dirty.toLocaleString('vi-VN')} xu bẩn · xưởng nghỉ ${Math.ceil(r.cooldownLeft/60)} phút.`);
  this.audio.success();this.persist();
  // Ack muộn đã xác nhận của xe khác (r61) nổi lên ngay khi giao
  // dịch này xong, không phải chờ vào lại game mới thu được.
  this.restoreChopHold();return true;}
 private impoundStolenVehicle(id:string,notifyServer=true){
  const rec=this.theftRecord(id);const v=this.vehicles.get(id);
  if(this.currentVehicle===id)this.forcedExitVehicle();
  if(v){v.speed=0;v.group.visible=false;
   if(id.startsWith('stolen-traffic-')&&this.mode!=='online'){
    this.env.scene.remove(v.group);v.dispose();this.vehicles.delete(id);}}
  if(notifyServer&&this.mode==='online')
   this.net.send({type:'interact',target:id,action:'theft-impound',data:{}});
  return rec;}
 private desiredPoliceCount(){
  const wanted=this.life().wanted;if(wanted<=0)return 0;
  const cap=(this.quality.level==='potato'||this.quality.level==='verylow'
   ||this.quality.level==='low')?2:3;
  return Math.min(cap,wanted>=3?3:wanted);}
 private ensurePoliceUnit(i:number){
  let unit=this.policeUnits[i];
  if(!unit){
   const veh=new Vehicle('sedan','#20344d');veh.plate='VD-CS';
   const bar=new THREE.Group();
   const mk=(x:number,color:number)=>{const m=new THREE.Mesh(
    new THREE.BoxGeometry(.42,.13,.3),
    new THREE.MeshStandardMaterial({color,emissive:color,emissiveIntensity:2}));
    m.position.set(x,1.58,-.15);bar.add(m);return m;};
   const lights=[mk(-.28,0xff2a1e),mk(.28,0x2477ff)];
   veh.group.add(bar);this.env.scene.add(veh.group);
   unit={veh,lights,speed:0,phase:i*1.7};this.policeUnits[i]=unit;}
  return unit;}
 private spawnPoliceUnit(unit:any,i:number){
  // Search bearings/distances for dry land. Final yaw first, exact
  // footprint clear of buildings/vehicles/water:
  // the old spawn resolved statics with the stale yaw, then rotated
  // into whatever was beside it, and never checked other vehicles.
  for(let t=0;t<24;t++){
   const ang=this.yaw+Math.PI+(i-1)*.55+t*.7;
   const dist=58+i*13+(t%3)*14;
   const x=this.pos.x+Math.sin(ang)*dist,z=this.pos.z+Math.cos(ang)*dist;
   const yaw=Math.atan2(this.pos.x-x,this.pos.z-z);
   if(!this.vehicleSpotClear(x,z,yaw,unit.veh.spec,unit.veh))continue;
   unit.veh.group.position.set(x,surfaceHeight(x,z,undefined,VEHICLE_STEP_UP,true),z);
   unit.veh.floorY=unit.veh.group.position.y;
   unit.veh.group.rotation.y=yaw;
   unit.speed=12;unit.veh.speed=12;unit.veh.group.visible=true;return;}
  unit.speed=0;unit.veh.speed=0;unit.veh.group.visible=false;}
 private startPursuit(reason='theft'){
  if(this.life().wanted<=0||this.mode==='menu'||this.inside)return;
  const was=this.pursuitActive;this.pursuitActive=true;
  this.policeCapture=Math.max(this.policeCapture,reason==='alarm'?34:24);
  this.policeEscapeT=0;
  const count=this.desiredPoliceCount();
  for(let i=0;i<count;i++){const unit=this.ensurePoliceUnit(i);
   if(!was||!unit.veh.group.visible)this.spawnPoliceUnit(unit,i);}
  if(!was)this.subtitle('Cảnh sát Vịnh Dương',reason==='heist'
   ?'Xe tuần tra đã khóa đuôi bạn sau phi vụ. Qua hết điểm cắt đuôi, đừng dừng lại!'
   :'Xe tuần tra đang bám theo. Giữ tốc độ, cắt đuôi hoặc trốn kín để giảm nguy cơ bị bắt.');
  // Heist pursuit is announced by heist-start/done/fail; theft-pursuit
  // would tell the partner a car was stolen when none was.
  if(reason!=='heist')this.syncMech('theft-pursuit',String(this.life().wanted));}
 private stopPursuit(escaped:boolean){
  this.pursuitActive=false;this.policeCapture=0;this.policeEscapeT=0;
  for(const unit of this.policeUnits)unit.veh.group.visible=false;
  if(escaped){
   const l=this.life();l.wanted=Math.max(0,l.wanted-1);l.wantedAt=Date.now();
   this.subtitle('Cảnh sát Vịnh Dương','Mất dấu rồi. Truy nã giảm còn '+l.wanted+'★, nhưng biển số xe bẩn vẫn bị để ý.');
   this.toast('Đã cắt đuôi cảnh sát. Truy nã còn '+l.wanted+'★.');
   this.syncMech('theft-escape',String(l.wanted));this.persist();}}
 private policeBust(){
  // Only the hot vehicle actually being driven is impounded. The old
  // fallback seized the first stolen record in the save — a car parked
  // across the map, possibly with the partner in it — when the player
  // was caught on foot.
  const id=this.currentVehicle&&this.isHotVehicle(this.currentVehicle)
   ?this.currentVehicle:undefined;
  const cur=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  if(cur){ // step out beside whatever vehicle we are in (hot or legal):
   // clearing currentVehicle alone left the player standing inside
   // the legal car's footprint.
   const side=new THREE.Vector3(1.8,0,0).applyAxisAngle(UP,cur.group.rotation.y);
   this.pos.copy(cur.group.position).add(side);this.pos.y=surfaceHeight(this.pos.x,this.pos.z,this.pos.y);this.visualY=this.pos.y;
   this.collide(this.pos,PLAYER_RADIUS);}
  const r=applyPoliceBust(this.life(),this.money,Date.now(),id);
  this.money=r.money;
  // Release the seat (pendingSeat handshake) BEFORE impound clears
  // currentVehicle, or a stale snapshot reseats us in the seized car.
  this.forcedExitVehicle();
  if(id)this.impoundStolenVehicle(id,true);
  this.stopPursuit(false);
  this.subtitle('Cảnh sát Vịnh Dương',
   `Bị chặn bắt.${id?' Xe bẩn bị tịch thu,':''} phạt ${r.paid.toLocaleString('vi-VN')} xu và tịch thu ${r.confiscated.toLocaleString('vi-VN')} xu bẩn.`);
  this.toast(`Bị cảnh sát bắt: phạt ${r.paid.toLocaleString('vi-VN')} xu, mất ${r.confiscated.toLocaleString('vi-VN')} xu bẩn.`);
  this.syncMech('theft-bust',id||'foot');
  // Arrest is a fine/confiscation, not an injury: the old extra health
  // damage could down a low-health player straight into hospital.
  this.persist();}
 private updatePursuit(dt:number){
  const l=this.life();
  if(!this.pursuitActive){
   if(l.wanted>0&&this.currentVehicle&&this.isHotVehicle(this.currentVehicle)
      &&Math.abs(this.vehicles.get(this.currentVehicle)?.speed||0)>3)
    this.startPursuit('hot');
   else return;}
  if(l.wanted<=0){this.stopPursuit(false);return;}
  const count=this.desiredPoliceCount();let nearest=Infinity;let nearestPos:any=null;
  const targetSpeed=this.currentVehicle
   ?Math.abs(this.vehicles.get(this.currentVehicle)?.speed||0)
   :Math.hypot(this.vel.x,this.vel.z);
  for(let i=0;i<this.policeUnits.length;i++){
   const unit=this.policeUnits[i];
   if(i>=count){unit.veh.group.visible=false;continue;}
   if(!unit.veh.group.visible){
    // Spawn failed (no clear spot): an invisible unit must not drive,
    // count as 'nearest' or fill the capture meter from nowhere.
    // Retry throttled — the spot search is 24 footprint checks.
    const nowMs=performance.now();
    if(nowMs-((unit as any).spawnRetryAt||0)>1500){
     (unit as any).spawnRetryAt=nowMs;this.spawnPoliceUnit(unit,i);}
    if(!unit.veh.group.visible)continue;}
   const p=unit.veh.group.position;
   const lead=this.currentVehicle?Math.min(18,targetSpeed*.55):2;
   const tx=this.pos.x+Math.sin(this.yaw)*lead,tz=this.pos.z+Math.cos(this.yaw)*lead;
   const desiredYaw=Math.atan2(tx-p.x,tz-p.z);
   let dy=desiredYaw-unit.veh.group.rotation.y;
   while(dy>Math.PI)dy-=Math.PI*2;while(dy<-Math.PI)dy+=Math.PI*2;
   const yawBefore=unit.veh.group.rotation.y;
   unit.veh.group.rotation.y+=THREE.MathUtils.clamp(dy,-dt*1.25,dt*1.25);
   unit.veh.steer=THREE.MathUtils.clamp(dy*1.6,-1,1);
   // XZ-only nearest arrested through floors: standing on a deck/roof
   // metres above the patrol car filled the capture meter like
   // standing beside it. A different level is not alongside — count
   // it as far (pressure decays, escape can complete) until the
   // player comes back down to the unit's level.
   const xzDist=Math.hypot(this.pos.x-p.x,this.pos.z-p.z);
   const dist=Math.abs(this.pos.y-p.y)>3.2?Math.max(xzDist,60):xzDist;
   nearest=Math.min(nearest,dist);if(dist===nearest)nearestPos=p;
   const want=policeWantSpeed({dist,targetSpeed,wanted:l.wanted,index:i});
   unit.speed+=THREE.MathUtils.clamp(want-unit.speed,-dt*13,dt*8.5);
   unit.speed=Math.max(0,unit.speed);
   // Patrol cars hold at the shoreline instead of chasing a boat
   // across the sea. Substepped exact contacts vs buildings, parked/traffic/police
   // vehicles and the player: patrol cars used to drive through all
   // of them except the player's own car.
   {const n=Math.min(4,Math.max(1,Math.ceil(unit.speed*dt/.28)));
    for(let k=0;k<n;k++){const sdt=dt/n;
     const bx=p.x,bz=p.z,wasDeep=this.deepWater(bx,bz,unit.veh.floorY);
     const nx=bx+Math.sin(unit.veh.group.rotation.y)*unit.speed*sdt;
     const nz=bz+Math.cos(unit.veh.group.rotation.y)*unit.speed*sdt;
     if(!wasDeep&&this.vehicleDeepAt(nx,nz,unit.veh.group.rotation.y,
      unit.speed,unit.veh.spec,unit.veh.floorY))
      unit.speed=Math.min(unit.speed,1.5);
     else{p.x=nx;p.z=nz;}
     p.x=THREE.MathUtils.clamp(p.x,-1150,1150);p.z=THREE.MathUtils.clamp(p.z,-1150,1150);
     unit.veh.floorY=surfaceHeight(p.x,p.z,unit.veh.floorY,VEHICLE_STEP_UP,true);
     const contact=this.resolveVehicleContacts(unit.veh);
     if(contact.staticHit||contact.pairHit)unit.speed*=.55;
     if(contact.overlap||(!wasDeep&&this.vehicleDeepAt(p.x,p.z,
      unit.veh.group.rotation.y,unit.speed,unit.veh.spec,unit.veh.floorY))){
      p.x=bx;p.z=bz;unit.speed*=.4;
      this.clampVehicleYaw(unit.veh,yawBefore,unit.veh.group.rotation.y);
      break;}}
    p.y=stepVisualY(p.y,unit.veh.floorY??p.y,dt);}
   unit.veh.speed=unit.speed;
   unit.veh.updateVisual(dt,dist<16,this.lightsOn(),1); // police: 1 real beam/unit
   unit.phase+=dt*9;
   const flash=Math.sin(unit.phase)>0;
   (unit.lights[0].material as THREE.MeshStandardMaterial).emissiveIntensity=flash?3.2:.25;
   (unit.lights[1].material as THREE.MeshStandardMaterial).emissiveIntensity=flash?.25:3.2;
   if(dist>230)this.spawnPoliceUnit(unit,i); // lost unit rejoins far behind, never teleports into view
  }
  this.sirenTimer-=dt;
  if(this.sirenTimer<=0){this.sirenTimer=2.8;
   if(nearestPos)this.audio.policeSiren(nearestPos,Math.min(1,l.wanted/4));}
  const hidden=!!this.inside||(this.crouch&&nearest>34);
  this.policeCapture=THREE.MathUtils.clamp(this.policeCapture+policePursuitDelta({
   wanted:l.wanted,speed:targetSpeed,nearestPoliceDist:nearest,
   hotVehicle:!!this.currentVehicle&&this.isHotVehicle(this.currentVehicle),
   hidden,dt}),0,100);
  const heistEscape=this.run?.source==='heist'&&this.run.stage?.police
   &&this.run.state==='active';
  if(nearest>118||(this.policeCapture<=0&&nearest>55))this.policeEscapeT+=dt; // not 'escaped' with a unit alongside
  else this.policeEscapeT=Math.max(0,this.policeEscapeT-dt*1.5);
  if(this.policeCapture>=100){
   if(heistEscape){ // real units caught you: heist fails once, dirty take confiscated by settlement
    this.stopPursuit(false); // caught: settlement confiscates, no injury damage
    if(this.downed)this.downedConfiscated=true;
    this.finishRun(false,'Cảnh sát đã chặn được bạn. Tiền bẩn bị tịch thu, bạn bị đưa đi điều trị/giam giữ.');}
   else this.policeBust();
   return;}
  // During the heist escape the checkpoints are the escape condition:
  // units falling behind must not end the pursuit (and shave wanted)
  // before the route is actually completed.
  if(this.policeEscapeT>11&&!heistEscape)this.stopPursuit(true);}
 private theftState(){
  const l=this.life();const now=Date.now();
  return {stolen:Object.values(l.stolenVehicles).map(r=>({...r,
    quote:chopQuote(r,{wanted:l.wanted}).dirty})),
   lockpick:this.lockpick?{id:this.lockpick.id,name:this.lockpick.name,
    progress:Math.round(this.lockpick.progress*100),alarm:this.lockpick.alarm}:null,
   pending:!!this.pendingTheft||!!this.pendingChop,
   pursuit:{active:this.pursuitActive,capture:Math.round(this.policeCapture),
    units:this.pursuitActive?this.desiredPoliceCount():0},
   chopShops:CHOP_SHOPS,chopCooldownLeft:chopCooldownLeft(l,now),
   theftDone:l.theftDone,theftFailed:l.theftFailed,theftBusted:l.theftBusted,
   chopDone:l.chopDone};}
 damageHealth(n:number,why=''){if(!Number.isFinite(n)||n<=0||this.downed||!this.playing)return; /* NaN slipped past n<=0, poisoning health/save */ const l=this.life();
  l.health=Math.max(0,Math.round(l.health-n));
  if(l.health<45)l.injured=true;
  if(why)this.toast(why+' (máu '+l.health+'%)');
  this.audio.crash(.35);this.persist();this.syncHealth();
  if(l.health<=0)this.goDown();}
 private syncHealth(){if(this.mode!=='online')return;const now=performance.now();
  if(now-this.healthSyncAt<1500)return;this.healthSyncAt=now;
  this.syncMech('health',String(Math.round(this.life().health))+(this.downed?':down':''));}
 /** Forced seat release (downed / police bust / hospital wake): the
  *  exitVehicle pendingSeat handshake, not a bare currentVehicle=null.
  *  Without it, a snapshot generated before the server processed a
  *  null-vehicle input (66ms snapshots vs 33ms inputs + ping) reseated
  *  the player via applySnapshot's else-branch, later inputs then kept
  *  claiming the seat — a downed driver kept throttle for 45s, a busted
  *  driver drove the impounded car, and respawnHospital's wake pos was
  *  overwritten by updateVehicleStep's pos.copy(vehicle)+seat. */
 private forcedExitVehicle(){if(!this.currentVehicle)return;
  const state=this.vehicleState.get(this.currentVehicle);
  if(state){if(state.driver===this.net.playerId)state.driver=null;
   if(state.passenger===this.net.playerId)state.passenger=null;}
  this.currentVehicle=null;this.pendingSwap=null;this.audio.setEngine(false);
  if(this.mode==='online')this.pendingSeat={vehicleId:null,seat:0,
   seq:this.sendInput(true),
   until:performance.now()+Math.max(6000,this.net.ping*4+2500)};}
 private goDown(){if(this.downed)return;this.downed=true;this.downedT=45;this.vel.set(0,0,0);
  // A lockpick already sent to the server (pendingTheft) and a chop
  // awaiting its ack are confirmed transactions, not attempts: wiping
  // them here dropped the ack when it landed during the downed
  // window (handler found no pending), losing the car/money and
  // leaving the stolen record stale. theftAckReady/chopAckReady
  // already defer collection while downed; keep the pendings (and
  // the lockpick fail/finalize need) alive for them.
  if(!this.pendingTheft)this.lockpick=null;
  this.stopPursuit(false);
  this.downedConfiscated=false;
  this.forcedExitVehicle();this.anim='fall';
  this.toast(this.mode==='online'?'Bạn đã ngất! Đồng đội tới gần bấm E để hồi sức trong 45 giây.'
   :'Bạn đã ngất! Xe cấp cứu sẽ đưa bạn tới bệnh viện.');
  this.syncMech('downed','ngat');this.audio.crash(.6);this.persist();}
 respawnHospital(){const l=this.life();const h=HOSPITALS
   .map(x=>({x,d:Math.hypot(x.x-this.pos.x,x.z-this.pos.z)})).sort((a,b)=>a.d-b.d)[0].x;
  // Waking in hospital ends any active run: the ambulance ride must not
  // double as a free teleport closer to the objective (heist escape
  // checkpoint 1 IS the hospital). Partner revive is the way to keep a
  // run alive; timeout respawn fails it. Heist failure already
  // confiscates, so custody below must not bill the same money twice.
  let skipConfiscate=this.downedConfiscated;
  if(this.run){const wasHeist=this.run.source==='heist';
   this.finishRun(false,'Bạn đã ngất và được đưa tới bệnh viện. Việc đang làm bị hủy.');
   if(wasHeist)skipConfiscate=true;}
  const r=applyRespawn(l,this.money,Date.now(),{skipConfiscate});
  this.money=r.money;
  if(r.custody)this.toast(`Bị giữ tại bệnh viện: tịch thu ${r.confiscated.toLocaleString('vi-VN')} xu bẩn, phạt truy nã.`);
  const paid=r.paid;
  // Wake on foot even if a seat somehow survived the downed window
  // (expired pendingSeat while disconnected): otherwise the first
  // updateVehicleStep teleports the patient back into the car.
  this.forcedExitVehicle();
  // Placement ghost belongs to the home instance being left: without
  // cancelling, housingPrompt offered 'Đặt … tại đây' on the street
  // after waking and E was swallowed by a confirm that cannot run.
  this.cancelPlacement();
  this.downed=false;this.downedT=0;this.downedConfiscated=false;this.inside=null;this.clearInterior();
  const spot=this.dryPoint(h); // never wake inside the building collider
  this.pos.set(spot.x,surfaceHeight(spot.x,spot.z),spot.z);this.visualY=this.pos.y;this.vel.set(0,0,0);this.grounded=true;
  this.snapCameraSouth();
  this.toast(`Tỉnh dậy tại ${h.name}. Viện phí ${paid.toLocaleString('vi-VN')} xu. Máu 70%, còn chấn thương — điều trị tiếp để hồi hẳn.`);
  this.syncMech('revive','benh-vien');this.persist();this.syncHealth();}
 revivePartner(){const pp=this.partnerPos();
  // XZ-only reach revived through floors: inside a home instance
  // (same street x/z, y 48-76) or seated in a car alongside, the
  // partner outside/below was revived without ever reaching them.
  // Same Y gate tagHideSeek/nearPlace already use.
  if(this.downed||this.inside||this.currentVehicle||!this.partnerLife?.downed||!pp
   ||Math.hypot(pp.x-this.pos.x,pp.z-this.pos.z)>4.5
   ||Math.abs(pp.y-this.pos.y)>3){
   this.toast('Đồng đội chưa ngất hoặc chưa đủ gần để hồi sức.');return false;}
  this.partnerLife={health:45,downed:false};this.life().revives++;
  this.syncMech('revive','hoi-suc');this.toast('Đã hồi sức cho đồng đội!');this.persist();return true;}
 private onRevived(){if(!this.downed)return;const l=this.life();
  this.downed=false;this.downedT=0;l.health=Math.max(45,l.health);l.injured=true;
  this.toast('Đồng đội đã hồi sức cho bạn. Máu 45%, còn chấn thương.');this.persist();}
 treatAtHospital(){const l=this.life();
  if(this.downed){this.toast('Bạn đang ngất — chờ đồng đội hồi sức hoặc cấp cứu đưa tới bệnh viện.');return false;}
  // Same escape-hatch rule as launder/payMarketDebt: a full heal at the
  // hospital door mid-pursuit / mid-heist-escape (runPrompt returns null
  // on checkpoint stages, so E fell through to this) erased the chase's
  // injury pressure without ever cutting the tail.
  if(this.pursuitActive||this.run?.source==='heist'){
   this.toast('Đang bị cảnh sát bám/đang phi vụ — cắt đuôi xong mới điều trị được.');return false;}
  // Treatment happens at a hospital (the E prompt's 5m, widened to a
  // generous forecourt radius like the other place transactions):
  // the method itself healed to 100% from anywhere — mid-pursuit,
  // mid-heist, inside a home instance sharing the street x/z.
  const hosp=[...HOSPITALS].sort((a,b)=>Math.hypot(a.x-this.pos.x,a.z-this.pos.z)-Math.hypot(b.x-this.pos.x,b.z-this.pos.z))[0];
  if(!hosp||!this.nearPlace(hosp.x,hosp.z,18)){
   if(hosp){this.setWaypoint(hosp.x,hosp.z,hosp.name,false);
    this.toast(`Điều trị trực tiếp tại ${hosp.name} (cách ${Math.round(Math.hypot(hosp.x-this.pos.x,hosp.z-this.pos.z))} m, đã đặt điểm đến).`);}
   return false;}
  const r=applyTreatment(l,this.money);this.money=r.money;
  if(r.ok&&r.paid===0){this.toast(r.reason);return true;}
  if(!r.ok){this.toast(r.reason+(r.healed>0
    ?` Điều trị một phần: +${r.healed}% máu (-${r.paid.toLocaleString('vi-VN')} xu), chấn thương vẫn còn.`
    :' Chưa đủ tiền cho bất kỳ phần điều trị nào, không bị trừ tiền.'));
   this.persist();this.syncHealth();return false;}
  this.toast(`Đã điều trị xong tại bệnh viện (-${r.paid.toLocaleString('vi-VN')} xu). Máu 100%.`);
  this.audio.success();this.persist();this.syncHealth();return true;}
 /** Phone transactions happen at the place: generous local radius, but
  *  not from across the map / inside a home instance (which shares the
  *  street x/z) / a deck above the point. Far taps set a waypoint. */
 private nearPlace(x:number,z:number,radius:number){
  return !this.inside&&nearPlacePoint(this.pos,{x,z},radius)
   &&(!Number.isFinite(this.pos.y)||Math.abs(this.pos.y-surfaceHeight(x,z))<3);}
 buyClothing(id:string){const item=CLOTHING.find(c=>c.id===id);const l=this.life();
  if(!item)return false;
  // Owned clothes can be worn anywhere (wardrobe convenience); buying a
  // new item is a shop transaction — no instant disguise delivery to a
  // pursuit/heist across town. Far tap = waypoint to the shop.
  if(!l.wardrobe.includes(id)){
   if(this.downed||this.pursuitActive||this.run?.source==='heist'){
    this.toast('Đang ngất/bị cảnh sát bám/đang phi vụ — không mua đồ mới được lúc này.');return false;}
   if(!this.nearPlace(CLOTHING_SHOP.x,CLOTHING_SHOP.z,CLOTHING_SHOP_RADIUS)){
    this.setWaypoint(CLOTHING_SHOP.x,CLOTHING_SHOP.z,CLOTHING_SHOP.name,false);
    this.toast(`Mua đồ mới tại ${CLOTHING_SHOP.name} (cách ${Math.round(Math.hypot(CLOTHING_SHOP.x-this.pos.x,CLOTHING_SHOP.z-this.pos.z))} m, đã đặt điểm đến). Đồ đã có thì mặc ở đâu cũng được.`);return false;}}
  // debtFavor help-market promises 'Chợ giảm giá đồ cho bạn từ nay' —
  // that discount must exist; the preserve-market discount likewise
  // only once the c6m4 decision has actually been carried through.
  const discount=(this.save.campaign?.choices?.debtFavor==='help-market'
   ||(this.save.campaign?.choices?.oldTown==='preserve-market'
     &&this.save.completed.includes('c6m4')))?.15:0;
  const r=purchaseClothing(l,this.money,this.level,id,discount);
  if(!r.ok){this.toast(r.reason);return false;}
  if(r.alreadyOwned)return this.wearClothing(id);
  this.money=r.money;this.persist();
  this.toast(`Đã mua ${item.name}. Đang mặc thử ngay.`);return this.wearClothing(id);}
 wearClothing(id:string){const item=CLOTHING.find(c=>c.id===id);const l=this.life();
  // Single-item wear was the odd path out: preset + customize already
  // refuse downed/pursuit/heist, but the wardrobe list still swapped
  // the outfit instantly in all three (unconscious included).
  if(this.playing&&(this.downed||this.pursuitActive||this.run?.source==='heist')){
   this.toast('Đang ngất/bị cảnh sát bám/đang phi vụ — cắt đuôi và tỉnh lại rồi mới thay đồ được.');return false;}
  const r=wearClothingRule(l,id,Date.now(),{coolWanted:!this.pursuitActive&&!this.downed});
  if(!r.ok||!item){this.toast(r.reason);return false;}
  this.setAppearance({...this.appearance,...item.patch} as Appearance);
  if(r.wantedCooled)this.toast(`Đổi trang phục kín đáo: truy nã giảm còn ${l.wanted}★.`);
  this.persist();return true;}
 saveOutfitPreset(name:string){const l=this.life();
  const clean=String(name||'').trim().slice(0,24)||('Bộ '+(l.presets.length+1));
  l.presets=l.presets.filter(p=>p.name!==clean);
  // Snapshot the full look (manual colours included), not just worn ids:
  // an items-only preset could not restore a custom shirt colour and
  // leaked the previous outfit's slots on apply.
  l.presets.push({name:clean,items:[...l.worn],appearance:{...this.appearance}});
  l.presets=l.presets.slice(-6);
  this.toast('Đã lưu bộ trang phục: '+clean);this.persist();return true;}
 applyOutfitPreset(name:string){
  // A preset swaps every slot at once: mid-pursuit / mid-heist /
  // while downed it was an instant full disguise change from the
  // phone, stronger than the single-item wearClothing path whose
  // wanted-cooling is already denied under pursuit.
  if(this.downed||this.pursuitActive||this.run?.source==='heist'){
   this.toast('Đang ngất/bị cảnh sát bám/đang phi vụ — cắt đuôi và tỉnh lại rồi mới thay cả bộ trang phục được.');return false;}
  const l=this.life();const preset=l.presets.find(p=>p.name===name);
  if(!preset){this.toast('Không có bộ trang phục này.');return false;}
  const wornBefore=new Set(l.worn);
  l.worn=preset.items.filter(id=>l.wardrobe.includes(id));
  this.setAppearance(outfitPresetAppearance(this.appearance,preset,l.wardrobe));
  this.toast('Đã mặc bộ trang phục: '+name);
  // Same disguise cooling as wearing one item (wearClothingRule):
  // swapping the whole outfit for a newly-worn disguise>=2 piece kept
  // wanted untouched and never stamped the cooldown, so the preset
  // path silently denied the benefit the item desc promises. Guard
  // above already excludes downed/pursuit/heist, matching coolWanted.
  const nowMs=Date.now();
  if(!Number.isFinite(l.wantedCoolAt)||l.wantedCoolAt<0)l.wantedCoolAt=0;
  if(l.wantedCoolAt>nowMs)l.wantedCoolAt=l.wantedCoolAt-nowMs>WANTED_COOL_COOLDOWN_MS
   ?nowMs-WANTED_COOL_COOLDOWN_MS:nowMs;
  const changedDisguise=l.worn.some(id=>!wornBefore.has(id)
   &&(CLOTHING.find(c=>c.id===id)?.disguise??0)>=2);
  if(changedDisguise&&Number.isFinite(l.wanted)&&l.wanted>0
   &&nowMs-l.wantedCoolAt>=WANTED_COOL_COOLDOWN_MS){
   l.wanted=Math.max(0,Math.round(l.wanted)-1);l.wantedAt=nowMs;l.wantedCoolAt=nowMs;
   this.toast(`Đổi trang phục kín đáo: truy nã giảm còn ${l.wanted}★.`);}
  this.persist();return true;}
 buyJobEquipment(jobId:string){const job=JOBS.find(j=>j.id===jobId);if(!job)return false;
  // Buying the 40%-damage-reduction kit mid-run of that same job (or
  // while unconscious) applied it to the cargo already in hand.
  if(this.downed||this.pursuitActive||this.run?.source==='heist'||this.run?.jobId===jobId){
   this.toast(this.downed?'Bạn đang ngất — tỉnh lại rồi mới mua trang bị được.'
    :this.pursuitActive||this.run?.source==='heist'?'Đang bị cảnh sát bám/đang phi vụ — cắt đuôi xong mới mua trang bị được.'
    :'Đang làm nghề này — xong chuyến rồi mua trang bị cho chuyến sau.');return false;}
  const rec=this.records();const key='equip:'+jobId;
  // Benefit text must match the mechanic that actually reads the kit:
  // damageIntegrity only ever fires on fragile/taxi/transport/speedCap/
  // carrying stages, so photo/tour/fishing/lost/repair kits were 1.200 xu
  // for nothing while the toast promised 40% less damage. Those five now
  // get the same 40% inside their own mechanic (see jobEquipped uses).
  const benefit=({
   repair:'vùng xanh sửa xe rộng hơn 40%',
   photo:'góc căn khung dễ đạt hơn 40%',
   tour:'điểm kể chuyện xong nhanh hơn, khách chịu đựng tốt hơn 40%',
   fishing:'cá cắn chờ lâu hơn 40%, dây đứt chậm hơn 40%',
   lost:'vùng tìm rộng hơn 40%, đào/tìm nhanh hơn',
  } as Record<string,string>)[jobId]||'hư hại hàng/khách giảm 40%';
  if(rec[key]){this.toast('Đã có trang bị nghề '+job.name+' ('+benefit+').');return true;}
  const cost=1200;if(this.money<cost){this.toast(`Trang bị nghề ${job.name} giá ${cost.toLocaleString('vi-VN')} xu.`);return false;}
  this.money-=cost;rec[key]={at:Date.now()};
  this.toast(`Đã mua trang bị nghề ${job.name}: ${benefit}.`);this.persist();return true;}
 jobEquipment(){return JOBS.filter(j=>this.records()['equip:'+j.id]).map(j=>j.id);}
 /** Kit applies only to its own job's run — never to minigame/campaign
  *  stages that reuse the same mechanic (photo/fishing/sequence/hunt). */
 private jobEquipped(jobId:string){
  return this.run?.jobId===jobId&&!!this.records()['equip:'+jobId];}
 /** Job level finally read somewhere (r40C noted nothing consumed
  *  save.jobs.level): +2% job reward per level above 1, capped +10%
  *  at level 6. Measured against the r39 repeat-farm cap: the best
  *  repeat tier (side-rescue-6) pays 3.024 xu/h at its 600s cooldown,
  *  so +10% here stacked with the +10% oldTown rebuild bonus is
  *  3.659/h — still under the 4.200/h cap. Money only, so it never
  *  stacks with the equipment kit's 40% mechanic tolerance. */
 jobLevelBonusPct(jobId:string){
  const raw=this.save.jobs?.[jobId]?.level;
  const level=Number.isFinite(raw)?Math.max(1,Math.min(99,Math.floor(raw))):1;
  return Math.min(10,(level-1)*2);}
 // ---- Heist partner split, client side (server mirror round 41) ----
 // The server emits §M|heist-split|bank|share|attempt|server to the
 // partner (queued for a held offline seat) and §M|heist-split-ack to
 // the runner, whose settle already credited the FULL dirty take —
 // crediting the partner without deducting the runner would mint
 // +50%. So an online runner with a partner seat holds the share back
 // at settle (pending record persisted + flushed synchronously before
 // the claim is sent, so a reload in between cannot resurrect the full
 // take while the partner still gets paid), the ack confirms the hold,
 // and a reject refunds it — except 'duplicate', which means the
 // server already split that attempt (ack lost) and the partner has
 // the money, so the hold must stay deducted. Reject notices carry no
 // attempt/share (server format), so they resolve the oldest pending
 // hold for that bank. Solo/offline and online-alone keep full payout.
 // Storage shapes must survive sanitizeRecords on reload (systems.ts):
 // array entries and unknown object fields are dropped there, which
 // would erase the pending hold (ack after reload deducts twice) and
 // the credit marker. So: seen = 'claim:heist-split:<attempt>'
 // timestamp numbers (claim: keys are retention-prioritized), pending
 // = one plain object per attempt using only fields the sanitizer
 // keeps — best=share held, count=total dirty claimed,
 // completions=bank index+1, at=held since, lastAt=last claim resend,
 // rank=room code (<=8 chars).
 private heistSplitSeen(attempt:string){
  return !!this.records()['claim:heist-split:'+attempt];}
 private markHeistSplitSeen(attempt:string){
  const rec=this.records();
  rec['claim:heist-split:'+attempt]=Date.now();
  const keys=Object.keys(rec)
   .filter(k=>k.startsWith('claim:heist-split:'))
   .sort((a,b)=>(rec[a]||0)-(rec[b]||0));
  for(const k of keys.slice(0,Math.max(0,keys.length-64)))delete rec[k];}
 private heistSplitPending():any[]{
  const out:any[]=[];
  for(const [k,v] of Object.entries(this.records())){
   if(!k.startsWith('heist-split-hold:')||!v||typeof v!=='object')continue;
   const attempt=k.slice('heist-split-hold:'.length);
   const bank=BANKS[Math.floor(v.completions)-1]
    ||BANKS.find(b=>attempt.startsWith('heist-'+b.id+'-'));
   if(!bank||!/^[A-Za-z0-9-]{1,80}$/.test(attempt))continue;
   const share=Math.floor(v.best),dirtyClaim=Math.floor(v.count);
   if(!(share>0)||!(dirtyClaim>0))continue;
   out.push({attempt,bankId:bank.id,share,dirty:dirtyClaim,
    room:typeof v.rank==='string'?v.rank:'',
    at:Number.isFinite(v.at)?v.at:0,
    resentAt:Number.isFinite(v.lastAt)?v.lastAt:0});}
  return out.sort((a,b)=>a.at-b.at).slice(-8);}
 private setHeistSplitPending(list:any[]){
  const rec=this.records();
  for(const k of Object.keys(rec))
   if(k.startsWith('heist-split-hold:'))delete rec[k];
  for(const p of list.slice(-8))
   rec['heist-split-hold:'+p.attempt]={best:p.share,count:p.dirty,
    completions:BANKS.findIndex(b=>b.id===p.bankId)+1,
    at:p.at||Date.now(),lastAt:p.resentAt||0,
    rank:String(p.room||'').slice(0,8)};}
 /** A partner seat exists server-side (connected or held offline —
  *  the split queues for the seat either way, unlike the chop relay). */
 private partnerSeatPresent(){return this.mode==='online'
  &&(!!this.snapshot?.players?.some(p=>p.id!==this.net.playerId)
   ||this.remote.size>0);}
 /** Hold the partner share back at heist settle; returns xu held. */
 private holdHeistSplit(bank:BankDef,attemptId:string,dirty:number){
  if(!this.partnerSeatPresent())return 0;
  const attempt=String(attemptId||'');
  if(!/^[A-Za-z0-9-]{1,80}$/.test(attempt)
   ||this.heistSplitSeen(attempt))return 0;
  // Same formula the server settles: floor(min(dirty,payout)/2).
  const share=Math.floor(Math.min(dirty,bank.payout)/2);
  if(share<=0)return 0;
  const l=this.life();
  const held=Math.min(share,Math.max(0,Math.floor(l.dirtyMoney)||0));
  if(held<=0)return 0;
  l.dirtyMoney-=held;
  const pending=this.heistSplitPending()
   .filter(p=>p.attempt!==attempt);
  pending.push({attempt,bankId:bank.id,share:held,dirty,
   room:this.net.code||'',at:Date.now()});
  this.setHeistSplitPending(pending);
  // Synchronous flush BEFORE the heist-done claim leaves: the deferred
  // persist would let a fast reload restore the full take from disk
  // while the server still pays the partner (mint).
  this.flushPersist();
  return held;}
 private handleHeistSplitNotice(event:string,parts:string[]){
  const bank=BANKS.find(b=>b.id===parts[2]);
  if(!bank)return;
  const l=this.life();
  if(event==='heist-split-reject'){
   const why=parts[3]||'';
   const pending=this.heistSplitPending();
   const idx=pending.findIndex(p=>p.bankId===bank.id);
   if(idx<0)return; // nothing held for this bank: nothing to resolve
   const [hold]=pending.splice(idx,1);
   this.setHeistSplitPending(pending);
   if(why==='duplicate'){
    // Already split server-side; partner has the money. Keep the
    // deduction and mark resolved so a late ack cannot deduct again.
    this.markHeistSplitSeen(hold.attempt);
    this.toast(`Đã chia cho đồng đội ${hold.share.toLocaleString('vi-VN')} xu bẩn từ phi vụ ${bank.name}.`);
   }else{
    l.dirtyMoney=Math.min(10_000_000,Math.max(0,l.dirtyMoney)+hold.share);
    const reason=why==='no-partner'?'không có đồng đội trong phòng'
     :why==='cooldown'?'ngân hàng đang tăng cường an ninh sau vụ trước'
     :'máy chủ không xác nhận được phi vụ';
    this.toast(`Chưa chia được tiền phi vụ (${reason}) — phần giữ lại ${hold.share.toLocaleString('vi-VN')} xu bẩn đã hoàn vào ví của bạn.`);
    // Not marked seen: if an ack for this attempt still arrives, the
    // partner really was paid and the ack path deducts then.
   }
   this.flushPersist();return;}
  const shareRaw=Number(parts[3]);
  const attempt=parts[4]||'';
  if(!Number.isInteger(shareRaw)||shareRaw<=0
   ||!/^[A-Za-z0-9-]{1,80}$/.test(attempt))return;
  // Mirror the server cap; a larger claim can only be forged/corrupt.
  const share=Math.min(shareRaw,Math.floor(bank.payout/2));
  if(this.heistSplitSeen(attempt))return; // exactly once
  if(event==='heist-split'){
   // We are the runner for this attempt, never its partner.
   if(this.heistSplitPending().some(p=>p.attempt===attempt))return;
   l.dirtyMoney=Math.min(10_000_000,Math.max(0,l.dirtyMoney)+share);
   this.markHeistSplitSeen(attempt);
   this.flushPersist();
   this.toast(`Đồng đội chia phi vụ ${bank.name}: +${share.toLocaleString('vi-VN')} xu bẩn là phần của bạn. Rửa tiền ở đầu mối mới tiêu được.`);
   return;}
  // heist-split-ack: reconcile what the server split against what we
  // held at settle (normally identical). No hold (partner seat was
  // unknown at settle) deducts now, clamped so the dirty wallet never
  // goes negative.
  const pending=this.heistSplitPending();
  const idx=pending.findIndex(p=>p.attempt===attempt);
  const held=idx>=0?pending[idx].share:0;
  if(idx>=0){pending.splice(idx,1);this.setHeistSplitPending(pending);}
  const diff=share-held;
  if(diff>0)l.dirtyMoney=Math.max(0,l.dirtyMoney-diff);
  else if(diff<0)l.dirtyMoney=Math.min(10_000_000,
   Math.max(0,l.dirtyMoney)-diff);
  this.markHeistSplitSeen(attempt);
  this.flushPersist();
  this.toast(`Đã chia cho đồng đội ${share.toLocaleString('vi-VN')} xu bẩn từ phi vụ ${bank.name} — phần của bạn giữ nguyên số còn lại.`);}
 /** A pending hold with no ack/reject for 20s+ means the claim or the
  *  ack was lost (disconnect/reload): re-send the structured claim so
  *  the server resolves it (ack = split now, duplicate = split
  *  already, other reject = refund). Only in the SAME room — claiming
  *  in a new room would reject no-start and refund while the original
  *  partner may already have been paid. Throttled per hold. */
 resendHeistSplitClaims(now=Date.now()){
  if(this.mode!=='online'||!this.net.connected||!this.net.playerId)return;
  const pending=this.heistSplitPending();let changed=false;
  for(const hold of pending){
   if((hold.room||'')!==(this.net.code||''))continue;
   if(now-(hold.at||0)<20_000)continue;
   if(hold.resentAt&&now-hold.resentAt<60_000)continue;
   hold.resentAt=now;changed=true;
   this.net.send({type:'interact',target:hold.bankId,
    action:'heist-claim',data:{attemptId:hold.attempt,dirty:hold.dirty}});}
  if(changed){this.setHeistSplitPending(pending);this.persist();}}
 private heistSplitCheckAt=0;
 launderMoney(){const l=this.life();
  // Phone laundering is a convenience, not an escape hatch: converting
  // dirty money mid-pursuit / mid-heist-escape dodged confiscation.
  if(this.pursuitActive||this.run?.source==='heist'||this.downed){
   this.toast('Đang bị cảnh sát bám / đang phi vụ — cắt đuôi xong mới rửa tiền được.');return false;}
  // The contact launders in person: phone tap from afar only routes you
  // to the nearest contact, it does not convert dirty money remotely.
  const contact=nearestLaunderPoint(this.pos);
  if(!this.nearPlace(contact.x,contact.z,LAUNDER_RADIUS)){
   this.setWaypoint(contact.x,contact.z,contact.label,false);
   this.toast(`Rửa tiền trực tiếp tại ${contact.label} (cách ${Math.round(contact.distance)} m, đã đặt điểm đến).`);return false;}
  const q=applyLaunder(l,Date.now());
  if(!q.ok){this.toast(q.reason);return false;}
  this.money=Math.min(100_000_000,this.money+q.clean); // same cap as award()
  this.toast(`Đã rửa tiền: nhận ${q.clean.toLocaleString('vi-VN')} xu sạch (phí ${q.fee.toLocaleString('vi-VN')} xu).`);
  this.audio.success();this.persist();return true;}
 private lifePrompt(){if(this.inside||this.currentVehicle)return null;
  if(this.downed)return {kind:'life',action:'none',label:'Bạn đang ngất — chờ đồng đội hoặc cấp cứu…'};
  const pp=this.partnerPos();
  if(this.partnerLife?.downed&&pp&&Math.hypot(pp.x-this.pos.x,pp.z-this.pos.z)<4.5
   &&Math.abs(pp.y-this.pos.y)<3)
   return {kind:'life',action:'revive',label:'Hồi sức cho đồng đội (E)'};
  // XZ-only checks leaked through roofs/floors (treat/plan from the
  // podium above the point): require roughly the point's own level.
  const near=(x:number,z:number,r:number)=>Math.hypot(x-this.pos.x,z-this.pos.z)<r
   &&Math.abs(this.pos.y-surfaceHeight(x,z))<2.6;
  // Full health + no injury: treatment is a no-op toast, yet the
  // prompt outranked NPC/place prompts and ate every E press near
  // the hospital door (r37C report). Only offer it when it can act.
  const l0=this.life();
  if(!this.pursuitActive&&this.run?.source!=='heist')
   for(const h of HOSPITALS)if(near(h.x,h.z,5)&&(l0.health<100||l0.injured))
    return {kind:'life',action:'hospital',label:`Điều trị tại ${h.name} (E)`};
  if(near(CLOTHING_SHOP.x,CLOTHING_SHOP.z,5))
   return {kind:'life',action:'shop',label:`${CLOTHING_SHOP.name} — E: mở app Thời trang trên LUMA`};
  // No prompt for an action E would refuse outright: planning a heist
  // mid-run, or laundering mid-pursuit/heist (launderMoney blocks it).
  if(!this.run)for(const b of BANKS)if(near(b.x,b.z,6)){
   const left=heistCooldownLeft(this.life(),b,Date.now());
   return {kind:'life',action:'heist:'+b.id,label:left>0
    ?`${b.name} đang tăng cường an ninh — thử lại sau ${Math.ceil(left/60)} phút`
    :`Lên kế hoạch phi vụ: ${b.name} (E)`};}
  if(!this.pursuitActive&&this.run?.source!=='heist')
   for(const b of BANKS)if(near(b.launder.x,b.launder.z,5)&&this.life().dirtyMoney>0)
    return {kind:'life',action:'launder',label:`Rửa tiền tại ${b.launder.label} (E)`};
  return null;}
 private lifeInteract(action:string){
  if(action==='revive')this.revivePartner();
  else if(action==='hospital')this.treatAtHospital();
  else if(action==='launder')this.launderMoney();
  else if(action==='shop')this.events.emit('openApp','Thời trang'); // prompt hứa 'E: mở app' — mở thật, không chỉ toast bảo tự mở
  else if(action.startsWith('heist:'))this.startHeist(action.slice(6));}
 startHeist(bankId:string){const bank=BANKS.find(b=>b.id===bankId);const l=this.life();
  if(!bank)return false;
  if(this.run){this.toast('Đang làm việc khác — phím G để bỏ trước.');return false;}
  if((this.save.campaign?.mission||0)<6&&this.level<2){
   this.toast('Phi vụ mở khi bạn đã quen thành phố (hoàn thành vài nhiệm vụ đầu hoặc đạt cấp 2).');return false;}
  const left=heistCooldownLeft(l,bank,Date.now());
  if(left>0){this.toast(`${bank.name} đang tăng cường an ninh sau vụ trước. Thử lại sau ${Math.ceil(left/60)} phút hoặc chọn ngân hàng khác.`);return false;}
  if(this.downed){this.toast('Bạn đang ngất, không đi phi vụ được.');return false;}
  if(this.pursuitActive){this.toast('Cảnh sát đang bám — cắt đuôi trước khi lên kế hoạch phi vụ.');return false;}
  // Planning happens near the bank (scouting radius), not from the phone
  // across the map: a far tap only routes you there.
  if(!this.nearPlace(bank.x,bank.z,HEIST_PLAN_RADIUS)){
   this.setWaypoint(bank.x,bank.z,bank.name,false);
   this.toast(`Tới gần ${bank.name} để lên kế hoạch phi vụ (cách ${Math.round(Math.hypot(bank.x-this.pos.x,bank.z-this.pos.z))} m, đã đặt điểm đến).`);return false;}
  if(this.currentVehicle){const v=this.vehicles.get(this.currentVehicle);
   if(v&&Math.abs(v.speed)>7){this.toast('Giảm tốc và xuống xe trước khi lên kế hoạch phi vụ.');return false;}
   this.exitVehicle();}
  const role=this.mode==='online'
   ?(this.snapshot?.players.find(p=>p.id===this.net.playerId)?.host?'Bạn: người vào trong (camera/két) — đồng đội canh chừng + lái xe thoát'
     :'Bạn: người canh chừng/lái xe thoát — đồng đội vào trong mở két')
   :'Một mình kiêm hai vai: vào trong + tự tẩu thoát (khó hơn, thưởng như cũ).';
  const disguise=disguiseScore(l.wardrobe,l.worn);
  const stages:any[]=[
   {kind:'scan',label:'Trinh sát: khảo sát 3 điểm quanh ngân hàng (camera, lối thoát, vị trí bảo vệ)',
    points:[{x:bank.x+14,z:bank.z+10},{x:bank.x-14,z:bank.z+8},{x:bank.x+6,z:bank.z-14}],timeLimit:300},
   {kind:'choice',label:'Chọn cách tiếp cận',x:bank.x,z:bank.z,frozen:true,options:[
     {label:'Lén lút',desc:'Cải trang, vô hiệu camera, ít truy nã, giữ được nhiều tiền hơn. Bị phát hiện là hỏng.',key:'heistApproach',value:'stealth'},
     {label:'Ồn ào',desc:'Xông thẳng, nhanh nhưng báo động + truy nã cao, tiền bị nhuộm một phần.',key:'heistApproach',value:'loud'}]},
   this.seqStage('Cải trang: thay đồ, đeo phụ kiện che mặt đúng thứ tự','needle',
     ['Thay áo','Đeo mũ/kính','Kiểm tra gương'],CLOTHING_SHOP.x,CLOTHING_SHOP.z,{speed:.85}),
   {kind:'stealth',label:'Vô hiệu camera/báo động: lẻn qua bảo vệ tới 2 hộp điều khiển rồi rút ra',
    entry:{x:bank.x+18,z:bank.z+14},points:[{x:bank.x,z:bank.z},{x:bank.x-10,z:bank.z+8}],
    exit:{x:bank.x+20,z:bank.z+16},timeLimit:360,disguise,
    guards:Array.from({length:bank.guards},(_,i)=>({x:bank.x+6-i*10,z:bank.z+4+i*5,yaw:2.6-i,
      patrol:[{x:bank.x+12-i*8,z:bank.z-6},{x:bank.x-10+i*6,z:bank.z+10}]}))},
   {kind:'coop',label:'Hai người cùng khóa hệ thống báo động (hai bệ hai phía ngân hàng)',
    pads:[{x:bank.x-9,z:bank.z+12},{x:bank.x+9,z:bank.z+12}],holdTime:3,latchTime:18,timeLimit:240},
   this.seqStage('Mở két: ghi nhớ và nhập lại mã vòng xoay','memory',['Vòng xoay két'],bank.x,bank.z,
     {memLen:bank.vaultSteps}),
   this.carryStage('Lấy tiền: mang túi tiền tới xe/điểm tập kết — đừng làm rơi, đừng chạy khi đông người',
     {x:bank.x,z:bank.z},[{x:bank.escape[0].x,z:bank.escape[0].z}],{fragile:true,vehicleOk:true}),
   {...this.cpStage('Tẩu thoát: qua các điểm cắt đuôi, giữ tốc độ để cảnh sát mất dấu',
     bank.escape,'vehicle',{precision:false}),police:true},
  ];
  const def={id:'heist-'+bank.id,source:'heist',title:'Phi vụ: '+bank.name,
   objective:bank.variant+' '+role,reward:0,xp:120,parScore:1100,parTime:900,stages,
   bestKey:'heist:'+bank.id,cooldownSec:bank.cooldownSec,bankId:bank.id,role};
  const ok=this.startRun(def);
  if(ok){this.run.approach='stealth';this.run.bankId=bank.id;this.run.capture=0;
   this.toast(role);this.syncMech('heist-start',bank.name);}
  return ok;}
 private updateLife(dt:number){if(!this.playing)return;const l=this.life();
  this.lifeTick-=dt;
  if(this.lifeTick<=0){this.lifeTick=1;
   if(l.wanted>=3&&this.mode!=='menu')this.npcs.notifyHorn(this.pos,26);
   const decayed=wantedAfterDecay(l.wanted,l.wantedAt,Date.now());
   if(decayed!==l.wanted&&!(this.run?.source==='heist')&&!this.pursuitActive){l.wanted=decayed;l.wantedAt=Date.now();
    this.toast(decayed===0?'Truy nã đã nguội hẳn.':'Truy nã giảm còn '+decayed+'★.');this.persist();}
   // Slow natural recovery when uninjured: 1hp/6s. At 1hp/s any damage
   // above the injury line healed free in under a minute and the
   // hospital/treatment economy never applied.
   this.regenTick=(this.regenTick||0)+1;
   if(!this.downed&&l.health>0&&l.health<100&&!l.injured&&!this.run&&this.regenTick%6===0){
    l.health=Math.min(100,l.health+1);}
  }
  this.updateTheft(dt);this.updatePursuit(dt);
  this.theftTick-=dt;
  if(this.theftTick<=0){this.theftTick=5;const now=Date.now();let changed=false;
   for(const [id,until] of Object.entries(l.soldVehicles)){
    if(until<=now){delete l.soldVehicles[id];changed=true;
     const v=this.vehicles.get(id);if(v&&/^veh-\d$/.test(id)){v.group.visible=!this.inMenu;}}}
   for(const [id,until] of Object.entries(l.vehicleLockouts))
    if(until<=now){delete l.vehicleLockouts[id];changed=true;}
   if(l.wanted===0&&!this.pursuitActive)for(const rec of Object.values(l.stolenVehicles))
    if(rec.heat>1&&now-rec.stolenAt>8*60_000){rec.heat--;rec.stolenAt=now;changed=true;}
   if(changed)this.persist();}
  if(this.alarmTimer>0){this.alarmTimer-=dt;
   const lp=this.lockpick;if(lp&&lp.alarm&&this.alarmTimer<=0){
    this.audio.vehicleAlarm(V3(lp.x,0,lp.z),2.4);this.alarmTimer=2.6;}}
  if(this.downed){this.downedT-=dt;this.anim='fall';this.vel.set(0,0,0);
   if(this.downedT<=0)this.respawnHospital();return;}
  // Police pursuit during heist escape: capture meter rises when slow or
  // lingering near the bank, falls when moving fast away from it.
  const run=this.run,st=run?.stage;
  if(run?.source==='heist'&&st?.police&&run.state==='active'){
   // Real pursuit: patrol units spawn and chase (updatePursuit), and the
   // capture meter is their actual pressure — not a free-floating timer.
   // Wanted floor by approach/detection so even a clean stealth escape
   // has a tail to shake; loud already raised wanted at the alarm.
   const floor=run.approach==='loud'?3:(run.maxDetection||0)>=50?2:1;
   if(l.wanted<floor){l.wanted=floor;l.wantedAt=Date.now();this.persist();}
   if(!this.pursuitActive)this.startPursuit('heist');
   if(this.pursuitActive)run.capture=this.policeCapture;
   else{ // pursuit could not start (e.g. inside): keep meter pressure as fallback
    const bank=BANKS.find(b=>b.id===run.bankId);
    const speed=this.currentVehicle?Math.abs(this.vehicles.get(this.currentVehicle)?.speed||0)
      :Math.hypot(this.vel.x,this.vel.z);
    const distBank=bank?Math.hypot(this.pos.x-bank.x,this.pos.z-bank.z):999;
    run.capture=Math.max(0,Math.min(100,(run.capture||0)+policeCaptureDelta(
      {speed,distBank,approach:run.approach||'stealth',dt})));
    if(run.capture>=100){ // caught: settlement confiscates, no injury damage
     if(this.downed)this.downedConfiscated=true;
     this.finishRun(false,'Cảnh sát đã chặn được bạn. Tiền bẩn bị tịch thu, bạn bị đưa đi điều trị/giam giữ.');
     return;}}
   // Objective text only changes when the rounded % does; rebuilding
   // the template string 60x/s through the whole escape was GC churn.
   {const capPct=Math.round(run.capture||0);
    if(this.heistObjStage!==st||capPct!==this.heistObjCapture){
     this.heistObjStage=st;this.heistObjCapture=capPct;
     st.objective=`Tẩu thoát — cảnh sát đang bám theo (nguy cơ bị bắt ${capPct}%). Giữ tốc độ, tránh dừng gần ngân hàng!`;}}}
 }
 // Mechanic sync over the existing server channel: `progress` interacts are
 // de-duplicated by key server-side and broadcast as a notice to both players.
 // Payload rides in the notice text with a §M| prefix the client intercepts
 // (never shown raw). Keys are unique per attempt+event so retries re-sync.
 syncMech(event:string,detail=''){if(this.mode!=='online')return;
  const key=`mech-${this.run?.attemptId||'x'}-${event}-${++this.syncSeq}`.slice(0,96);
  const msg=`§M|${event}|${String(detail).replace(/\|/g,'/').slice(0,80)}|${this.net.playerId||''}`;
  this.net.send({type:'interact',target:'mechanic',action:'progress',data:{key,reward:0,message:msg.slice(0,120)}});}
 handleNotice(m:string){if(typeof m==='string'&&m.startsWith('§M|')){this.handleMechSync(m);return;}if(typeof m==='string'&&m.startsWith('§H|')){this.handleHousingSync(m);return;}this.toast(m);}
 /** F is the dedicated vehicle key: find the nearest enterable vehicle
  * directly. Routing F through nearestInteract let a nearby NPC/place
  * prompt swallow it, so standing on your own summoned bike at the
  * plaza and pressing F did nothing. */
 enterNearestVehicle(){let bestId='',bd=4.6;
  for(const [id,v] of this.vehicles){
   if(this.isVehicleSold(id))continue;
   const locked=isTheftVehicleKind(v.spec.kind)&&!this.isOwnedVehicle(id)
    &&!this.isHotVehicle(id)&&!this.vehicleState.get(id)?.driver;
   if(locked)continue;
   const d=v.group.position.distanceTo(this.pos);
   if(d<bd){bd=d;bestId=id;}}
  if(bestId){this.enterVehicle(bestId);return true;}
  if(this.theftCandidates().length)
   this.toast('Xe đang khóa — giữ E để bẻ khóa, F chỉ lên xe đã mở/sở hữu.');
  return false;}
 enterVehicle(id:string){const v=this.vehicles.get(id);if(!v)return;
  // Seat entry is a state transition, not just an F-key action: while
  // downed / inside a home instance / already seated it left the old
  // vehicle's driver claim stale online and dragged the interior
  // instance out to the street car. Callers (F/interact/theft-ack)
  // already gate these; the transition itself must too.
  if(this.downed||this.inside||this.currentVehicle)return;
  // vehicleOk is a rule, not just par-time math: a foot-delivery / hunt
  // carry (vehicleOk falsy) cannot be driven; vehicleOk cargo can.
  if(this.run?.carrying&&this.run.stage?.vehicleOk!==true){
   this.toast('Hàng này phải mang đi bộ — đặt xuống (Q) nếu muốn lên xe.');return;}
  if(Math.abs(v.speed)>8){this.toast('Xe đang lăn quá nhanh, đợi xe chậm lại rồi lên.');return;}const state=this.vehicleState.get(id);let seat=0;
  if(this.isVehicleSold(id)){this.toast('Xe này đã bị bán tháo/tịch thu, đang chờ chủ mới đưa xe khác tới.');return;}
  if(isTheftVehicleKind(v.spec.kind)&&!this.isOwnedVehicle(id)&&!this.isHotVehicle(id)
     &&!state?.driver){
   this.toast(`Xe của người dân đang khóa. Đứng cạnh xe và giữ E để bẻ khóa — còi/chủ xe/cảnh sát là rủi ro thật.`);
   return;}
  const driverOther=state?.driver&&state.driver!==this.net.playerId,passOther=state?.passenger&&state.passenger!==this.net.playerId;
  if(driverOther&&passOther){this.toast('Phương tiện đã đủ 2 người.');return;}
  if(driverOther){if(v.spec.seats<2){this.toast(`${v.spec.name} chỉ có 1 chỗ ngồi.`);return;}seat=1;}
  // Hot-vehicle consequences only once a seat is actually taken: trying
  // to board a full / 1-seat hot bike the partner was riding raised
  // wanted + started a pursuit for a ride that never happened.
  if(this.isHotVehicle(id)){this.theftRecord(id);
   if(driverOther)this.setWanted(Math.max(this.life().wanted,2));
   this.startPursuit('hot');}
  this.currentVehicle=id;this.seat=seat;this.audio.door(true);
  if(state&&this.mode==='online'){if(seat===0)state.driver=this.net.playerId;else state.passenger=this.net.playerId;}
  this.toast(seat===0?`Bạn lái ${v.spec.name}. WASD lái, Space phanh tay, F xuống xe.`:`Bạn ngồi ghế phụ trên ${v.spec.name}.`);
  if(this.mode==='online')this.pendingSeat={vehicleId:id,seat,seq:this.sendInput(true),until:performance.now()+Math.max(6000,this.net.ping*4+2500)};}
 /** Where stepping out lands: the default +x side unless that side is a
  *  wall, deep water or a drop off the deck/pier edge — parking tight
  *  against a building or on a bridge used to place the player inside
  *  the collider or off the edge while the other side was clear. Boat
  *  exits prefer a dry pier side but may still swim. */
 private vehicleExitSpot(v:Vehicle){
  const yaw=v.group.rotation.y,base=v.group.position;
  const len=collisionDims(v.spec).length;
  const offsets=[[1.6,0],[-1.6,0],[0,len/2+.8],[0,-len/2-.8]];
  let best:{x:number;y:number;z:number}|null=null,bestScore=Infinity;
  for(const [ox,oz] of offsets){
   const off=new THREE.Vector3(ox,0,oz).applyAxisAngle(UP,yaw);
   const x=base.x+off.x,z=base.z+off.z;
   const y=surfaceHeight(x,z,base.y);
   let score=0;
   if(insideAnyCollider(x,z,.42,this.colliders.query(x,z,6),y))score+=4;
   if(v.spec.kind==='boat'){if(this.isWater(x,z)&&y<.3)score+=1;}
   else if(this.deepWater(x,z,base.y))score+=4;
   if(base.y-y>2.6)score+=4;else if(base.y-y>1)score+=1;
   if(score<bestScore){bestScore=score;best={x,y,z};if(!score)break;}}
  return best!;}
 exitVehicle(){if(!this.currentVehicle)return;const v=this.vehicles.get(this.currentVehicle);if(!v){this.currentVehicle=null;return;}if(Math.abs(v.speed)>7){this.toast('Hãy giảm tốc trước khi xuống xe.');return;}
  this.syncStolenPositions();
  const spot=this.vehicleExitSpot(v);this.pos.set(spot.x,spot.y,spot.z);this.visualY=this.pos.y;
  const state=this.vehicleState.get(this.currentVehicle);
  if(state){if(state.driver===this.net.playerId)state.driver=null;if(state.passenger===this.net.playerId)state.passenger=null;}
  v.updateVisual(0,false,false); // parked car must not keep 2 SpotLights in every shader
  this.currentVehicle=null;this.pendingSwap=null;this.audio.setEngine(false);this.audio.door(false);
  if(this.mode==='online')this.pendingSeat={vehicleId:null,seat:0,seq:this.sendInput(true),until:performance.now()+Math.max(6000,this.net.ping*4+2500)};}
 swapDriver(){if(!this.currentVehicle)return;const v=this.vehicles.get(this.currentVehicle);if(!v)return;if(Math.abs(v.speed)>.5){this.toast('Chỉ đổi người lái khi xe đã dừng.');return;}
  if(v.spec.seats<2){this.toast(`${v.spec.name} chỉ có 1 chỗ ngồi.`);return;}
  const state=this.vehicleState.get(this.currentVehicle);
  const otherOccupant=this.seat===0?state?.passenger:state?.driver;
  if(this.mode==='online'&&otherOccupant&&otherOccupant!==this.net.playerId){
   // Teammate holds the other seat: request the swap and keep claiming the
   // desired seat in inputs (sendInput override) until the server confirms
   // both sides pressed R — or, if the driver dropped, hands over at once.
   // Local seat stays put so driving/passenger controls never desync.
   if(this.pendingSwap?.vehicleId===this.currentVehicle){this.toast('Đã gửi yêu cầu đổi ghế — đợi đồng đội cùng bấm R.');return;}
   this.pendingSwap={vehicleId:this.currentVehicle,seat:this.seat===0?1:0,
    until:performance.now()+12000};
   this.sendInput(true);
   this.toast('Đã gửi yêu cầu đổi ghế. Đồng đội cùng bấm R trong 12 giây để đổi người lái.');
   return;}
  this.seat=this.seat===0?1:0;
  if(state&&this.mode==='online'){state.driver=this.seat===0?this.net.playerId:null;state.passenger=this.seat===1?this.net.playerId:null;}
  this.toast(this.seat===0?'Bạn đã cầm lái.':'Bạn chuyển sang ghế phụ.');
  if(this.mode==='online')this.pendingSeat={vehicleId:this.currentVehicle,seat:this.seat,seq:this.sendInput(true),until:performance.now()+Math.max(6000,this.net.ping*4+2500)};}
 /** Why a summon would fail right now (null = it can proceed). Shared by
  *  buyVehicle so a purchase is never charged for a delivery that then
  *  fails (inside a house / downed / pursuit / heist), and an owned-car
  *  summon that fails no longer reports success and closes the garage. */
 /** Plummeting (not a hop): phone teleport/delivery must not erase
  *  a fall — open LUMA mid-plummet, teleport home or have a car
  *  delivered below, and fall damage never lands. */
 private fallingFast(){return !this.grounded&&this.vel.y<-5;}
 private summonBlocker(kind:VehicleKind):string|null{
  if(!VEHICLES[kind])return 'Loại xe không hợp lệ.';
  if(this.inside)return 'Ra ngoài nhà trước khi triệu hồi xe.';
  if(this.currentVehicle)return 'Xuống phương tiện hiện tại trước khi mua/triệu hồi xe khác.';
  if(this.fallingFast())return 'Đang rơi — tiếp đất rồi mới mua/triệu hồi xe được.';
  if(this.downed||this.pursuitActive||this.run?.source==='heist')
   return 'Đang ngất/bị cảnh sát bám/đang phi vụ — không triệu hồi xe thoát thân được.';
  // Mid-run summon is a teleporting escape/vehicle: only stages that
  // explicitly allow a vehicle (carry vehicleOk, vehicle/boat
  // checkpoints, park, taxi) may summon, and never while carrying —
  // hands full means Q-drop first, the car does not come to the cargo.
  if(this.run?.carrying)
   return 'Đang mang hàng — đặt xuống (Q) trước khi triệu hồi xe.';
  if(this.run){const st=this.run.stage;
   const vehicleStage=st?.vehicleOk===true||st?.kind==='park'||st?.kind==='taxi'
    ||(st?.kind==='checkpoints'&&(st.mode==='vehicle'||st.mode==='boat'));
   if(!vehicleStage)
    return 'Đang làm việc chặng đi bộ — không triệu hồi xe giữa chừng được (xong hoặc bỏ G).';
   if(st?.kind==='checkpoints'&&st.mode==='boat'&&kind!=='boat')
    return 'Chặng này cần thuyền — triệu hồi thuyền máy thay vì xe.';
   if(st?.kind==='checkpoints'&&st.mode==='vehicle'&&kind==='boat')
    return 'Chặng lái xe trên đường — thuyền không dùng được ở đây.';}
  const st=this.vehicleState.get('owned-'+kind);
  if(st&&(st.driver||st.passenger))return 'Xe này đang có người ngồi — không triệu hồi được.';
  if(kind==='boat'&&!this.boatSummonSpot())
   return 'Thuyền chỉ giao/triệu hồi được gần mặt nước — tới bến thuyền hoặc bãi biển.';
  return null;}
 buyVehicle(kind:VehicleKind){const spec=VEHICLES[kind];
  if(!spec){this.toast('Loại xe không hợp lệ.');return false;}
  const blocked=this.summonBlocker(kind);
  if(blocked){this.toast(blocked);return false;}
  if(this.save.ownedVehicles.includes(kind))return !!this.summonVehicle(kind);
  if(this.money<spec.price){this.toast(`Chưa đủ tiền. ${spec.name} giá ${spec.price.toLocaleString('vi-VN')} xu.`);return false;}
  this.money-=spec.price;this.save.ownedVehicles.push(kind);this.persist();
  if(!this.summonVehicle(kind)){this.money+=spec.price;
   this.save.ownedVehicles=this.save.ownedVehicles.filter(k=>k!==kind);this.persist();
   this.toast('Chưa giao được xe nên đã hoàn tiền. Ra chỗ trống rồi mua lại nhé.');return false;}
  this.toast(`Đã mua ${spec.name}. Xe đang được đưa tới gần bạn.`);return true;}
 private boatSummonSpot(){for(let r=8;r<=64;r+=8)for(let k=0;k<24;k++){const a=k/24*Math.PI*2;
   const q={x:this.pos.x+Math.sin(a)*r,z:this.pos.z+Math.cos(a)*r};
   if(!this.isWater(q.x,q.z)||!this.isWater(q.x+Math.sin(a)*5,q.z+Math.cos(a)*5))continue;
   const yaw=Math.atan2(q.x-this.pos.x,q.z-this.pos.z);
   if(this.vehicleSpotClear(q.x,q.z,yaw,VEHICLES.boat,this.vehicles.get('owned-boat')))
    return {...q,yaw};}return null;}
 /** Land summon spot with room for the whole footprint: dryPoint only
  *  guarantees a player-radius centre, so a 5.6m truck could spawn with
  *  its nose/tail inside a wall, planter or another car. Prefer a clear
  *  candidate near the player; fall back to the old dryPoint so summon
  *  never becomes impossible in a tight alley. */
 private vehicleSummonSpot(kind:VehicleKind){
  const spec=VEHICLES[kind];
  const existing=this.vehicles.get('owned-'+kind);
  const clear=(x:number,z:number,yaw:number)=>{
   if(Math.hypot(x-this.pos.x,z-this.pos.z)<spec.length/2+1.2)return false;
   if(!this.vehicleSpotClear(x,z,yaw,spec,existing))return false;
   for(const a of this.npcs.agents as any[]){if(a.homeHidden)continue;
    const ap=a.char.group.position;
    if(Math.hypot(ap.x-x,ap.z-z)<spec.length/2+.6)return false;}
   return true;};
  for(const r of [7,9,11,14,18,24])for(const off of [0,.5,-.5,1,-1,1.6,-1.6,2.4,-2.4,Math.PI]){
   const a=this.yaw+off,x=this.pos.x+Math.sin(a)*r,z=this.pos.z+Math.cos(a)*r;
   if(clear(x,z,this.yaw))return {x,z};}
  return null;} // never drop the footprint inside a wall/car to force success
 summonVehicle(kind:VehicleKind){
  const blocked=this.summonBlocker(kind);
  if(blocked){this.toast(blocked);return '';}
  if(!this.save.ownedVehicles.includes(kind)){this.toast('Bạn chưa sở hữu xe này. Xe đậu/xe của NPC không phải xe gara của bạn.');return '';}
  // Resolve the spot BEFORE creating the vehicle: a failed boat summon
  // used to leave a brand-new boat sitting at the world origin.
  const boatSpot=kind==='boat'?this.boatSummonSpot():null;
  if(kind==='boat'&&!boatSpot){this.toast('Thuyền chỉ triệu hồi được gần mặt nước — tới bến thuyền hoặc bãi biển.');return '';}
  const spot=boatSpot??this.vehicleSummonSpot(kind);
  if(!spot){this.toast('Chỗ này quá chật để đưa xe tới — ra đường trống rồi triệu hồi lại.');return '';}
  const cfg=sanitizeVehicleConfig(this.save.vehicleConfig)[kind];
  // Legal garage vehicles have their own identity: summoning must never
  // teleport a parked/NPC/stolen car of the same kind into ownership.
  let v=this.vehicles.get('owned-'+kind);
  if(!v){v=new Vehicle(kind,cfg?.color,cfg?.plate);this.env.scene.add(v.group);this.vehicles.set('owned-'+kind,v);}
  const id='owned-'+kind;
  v.group.position.set(spot.x,0,spot.z);
  v.group.position.y=kind==='boat'?.12:surfaceHeight(v.group.position.x,v.group.position.z,undefined,VEHICLE_STEP_UP,true);v.floorY=v.group.position.y;
  v.group.rotation.y=boatSpot?boatSpot.yaw:this.yaw;v.speed=0;v.steer=0;
  if(cfg){v.setAppearance(cfg.color,cfg.plate);v.upgrades={...cfg.upgrades};}
  this.toast(this.mode==='online'?`${v.spec.name} chưa đồng bộ với phòng (máy chủ chưa có xe này), đồng đội sẽ không thấy xe.`:`${v.spec.name} đã sẵn sàng gần bạn.`);return id;}
 /** Upgrade price by vehicle price tier (was a flat 900+700/level: a
  *  450-xu bicycle cost 11.500 per category to max, a 260.000 supercar
  *  the same). The 25-50k tier keeps the old flat price as the economy
  *  anchor (sedan/hatchback/truck unchanged); full 0->5 per category:
  *  bicycle 1.400, motorbike 4.750, dirtbike 7.750, sedan 11.500,
  *  SUV/boat 17.000, sportscar 27.000, supercar 41.000. Public so the
  *  garage UI can label the same number customizeVehicle charges. */
 vehicleUpgradeCost(kind:VehicleKind,cur:number):number{
  const price=VEHICLES[kind]?.price||0;
  const [base,step]=price<1000?[120,80]:price<10000?[350,250]
   :price<25000?[650,450]:price<50000?[900,700]:price<100000?[1400,1000]
   :price<200000?[2200,1600]:[3400,2400];
  return base+step*Math.max(0,Math.min(4,Math.floor(cur)||0));}
 customizeVehicle(kind:VehicleKind,color:string,plate:string,upgrade?:string):boolean{
  // Garage is reachable anywhere, so it needs the summon guards: an
  // engine/brake/tire upgrade bought mid-pursuit, mid-heist-escape or
  // mid-race applied to the live vehicle instantly (entry.upgrades
  // below) — a faster escape car / race car from a paused modal.
  // Same fallingFast pattern as summon/goHome: a suspension upgrade
  // bought mid-plummet applies to the live vehicle instantly and cuts
  // the landing crash damage (8%/level) before touchdown.
  if(this.fallingFast()){this.toast('Đang rơi — tiếp đất rồi mới vào gara độ xe được.');return false;}
  if(this.downed||this.pursuitActive||this.run?.source==='heist'
   ||(upgrade&&this.run)){
   this.toast(upgrade&&this.run&&!this.downed&&!this.pursuitActive
    ?'Đang làm việc — xong hoặc bỏ (G) rồi mới nâng cấp xe được.'
    :'Đang ngất/bị cảnh sát bám/đang phi vụ — cắt đuôi xong mới vào gara được.');return false;}
  if(!VEHICLES[kind]||!canUseLegalGarage(this.life(),'owned-'+kind,kind,this.save.ownedVehicles)){
   this.toast('Gara hợp pháp chỉ nhận xe bạn sở hữu. Xe bẩn không lưu, không độ, không đổi biển tại gara.');
   return false;}
  const UP_NAME:Record<string,string>={engine:'động cơ',brake:'phanh',tire:'lốp',suspension:'giảm xóc'};
  this.save.vehicleConfig=sanitizeVehicleConfig(this.save.vehicleConfig);
  const cfg=this.save.vehicleConfig[kind]||{upgrades:{engine:0,brake:0,tire:0,suspension:0}};
  // Validate the upgrade BEFORE touching cfg: a rejected upgrade (max /
  // not enough money) used to leave the typed colour/plate mutated in
  // the in-memory save, to be persisted by the next unrelated save.
  let cost=0;
  if(upgrade){
   if(!UP_NAME[upgrade]){this.toast('Hạng mục nâng cấp không hợp lệ.');return false;}
   // A boat has no tires and the boat branch of vehicleTurnRateRaw
   // ignores grip entirely: a tire level here was money for nothing.
   if(kind==='boat'&&upgrade==='tire'){
    this.toast('Thuyền không có lốp để nâng — nâng động cơ, phanh hoặc giảm xóc thay vào đó.');return false;}
   const cur=cfg.upgrades[upgrade]||0;
   if(cur>=5){this.toast(`Nâng cấp ${UP_NAME[upgrade]} đã tối đa cấp 5.`);return false;}
   cost=this.vehicleUpgradeCost(kind,cur);
   if(this.money<cost){this.toast(`Chưa đủ tiền nâng cấp ${UP_NAME[upgrade]} (cần ${cost.toLocaleString('vi-VN')} xu).`);return false;}}
  cfg.color=/^#[0-9a-fA-F]{6}$/.test(color||'')?color.toLowerCase():(cfg.color||VEHICLES[kind].color);
  cfg.plate=normalizePlate(plate)||cfg.plate||'VD-2026';
  if(upgrade){this.money-=cost;cfg.upgrades[upgrade]=(cfg.upgrades[upgrade]||0)+1;
   this.toast(`Đã nâng cấp ${UP_NAME[upgrade]} lên cấp ${cfg.upgrades[upgrade]}/5.`);}
  else this.toast(`Đã áp dụng màu và biển số ${cfg.plate} cho ${VEHICLES[kind].name}.`);
  this.save.vehicleConfig[kind]=cfg;this.persist();
  const entry=this.vehicles.get('owned-'+kind);
  if(entry){entry.setAppearance(cfg.color,cfg.plate);entry.upgrades={...cfg.upgrades};}
  return true;}
 loadCampaignMission(){const idx=Math.max(0,Math.min(Math.floor(this.save.campaign?.mission||0),CAMPAIGN.length-1));const m=CAMPAIGN[idx];
  const finaleDone=idx>=CAMPAIGN.length-1&&this.save.completed.includes(m.id);
  this.campaignMission=finaleDone
   ?{title:'Vịnh Dương — hậu truyện',objective:'Đã hoàn thành cốt truyện. Làm hậu truyện trong app Nhiệm vụ, hoặc đặt điểm đến trong app Bản đồ.',target:V3(m.x,0,m.z),stage:idx,progress:100}
   :{title:`Chương ${m.chapter}: ${m.title}`,objective:m.objective,target:V3(m.x,0,m.z),stage:idx,progress:Math.round(idx/CAMPAIGN.length*100)};
  if(this.mode!=='online'||!this.coopMission)this.mission=this.campaignMission;}
 // Reaching the campaign target now *starts* the mission's real mechanic;
 // the chapter only advances when the run is completed (completeCampaign).
 private advanceLocalMission(manual=false){
  // Auto-start polls every frame on the target: while downed there,
  // startRun's guard rejected the run but this still emitted the
  // mission dialogue (re-queued after each subtitle expiry), the
  // downed toast, and an online mission interact per frame for the
  // whole 45s. Unconscious = no mission start attempt at all; the
  // ambulance/revive path resumes normal auto-start afterwards.
  if(this.downed)return;
  // Same auto-poll hazard while lockpicking on the campaign target:
  // startRun now refuses, but the dialogue + online interact would
  // re-fire every frame until the lockpick ends.
  if(this.lockpick||this.pendingTheft)return;
  // Auto-start is an invitation, not a hijack (same rule as world
  // events' eventFree): driving through the target as a passenger, or
  // fleeing a pursuit across it, must not seize the objective and
  // open mission dialogue mid-chase. Manual E stays the player's call.
  if(!manual&&(this.pursuitActive||this.currentVehicle))return;
  if(this.mode==='online'){this.net.send({type:'interact',target:'mission',action:'mission'});}
  const idx=Math.max(0,Math.min(Math.floor(this.save.campaign?.mission||0),CAMPAIGN.length-1));const m=CAMPAIGN[idx];if(!m)return;
  if(this.run){if(manual)this.toast('Đang làm: '+this.run.title+' — xong hoặc bỏ (phím G) rồi quay lại.');return;}
  // Auto-start must not re-fire a completed mission the player is still
  // standing on (the finale target stays put after c6m6, so finishing it
  // used to immediately restart it). Manual interact may replay.
  if(!manual&&this.save.completed.includes(m.id))return;
  // Online, standing on the coop objective must not start the campaign:
  // only the campaign target counts for campaign progress.
  if(Math.hypot(this.pos.x-this.campaignMission.target.x,this.pos.z-this.campaignMission.target.z)>10)return; // XZ: mountain targets sit at y=0, player altitude must not block start
  const beat=BEATS[m.id];
  // Beat text is narration/other speakers (Bà Sáu, Vy, Triều Dương…),
  // not the mission NPC: attribute each part to its actual speaker.
  this.events.emit('dialogue',{name:'Vịnh Dương',
   text:(beat?beat.before+'\n\n':'')+m.npc+': "'+m.dialogue+'"',kind:'mission'});
  this.startRun(this.campaignRunDef(m,idx));}
 private completeCampaign(m:any,idx:number){const first=!this.save.completed.includes(m.id);
  if(first)this.save.completed.push(m.id);
  // Beat applies exactly once (applyStoryBeat dedupes by beatsSeen),
  // independent of first-clear: a save/snapshot that already lists the
  // mission completed without its beat seen (pre-story save, merged
  // completed) lost the clue/keepsake/rel forever — replaying paid 0
  // and still never applied it. Reward stays first-clear only.
  {const st=this.story();
   const beat=applyStoryBeat(st,m.id);
   const isFinale=idx>=CAMPAIGN.length-1;
   if(beat.applied){
    if(beat.clue)this.toast('Manh mối mới: '+beat.clue);
    if(beat.keepsake)this.toast('Kỷ vật: '+beat.keepsake);
    // Finale: beat.after is merged into the ending dialogue below
    // instead of being overwritten by it in the same modal.
    if(!isFinale)this.events.emit('dialogue',{name:'Vịnh Dương',text:beat.after||''});}
   const next=CAMPAIGN[idx+1];
   if(first&&next&&next.chapter!==m.chapter)this.toast(CHAPTER_INTROS[next.chapter]);
   if(isFinale&&(first||beat.applied)){const l=this.life();
    const ending=computeEnding({choices:this.save.campaign?.choices||{},rel:st.rel,
     debtPaid:st.debtPaid,heistDone:l.heistDone,heistGhost:l.heistGhost,wanted:l.wanted});
    st.ending=ending.title;
    this.events.emit('dialogue',{name:ending.title,text:(beat.applied&&beat.after?beat.after+'\n\n':'')+ending.text+
     '\n\nHậu truyện mở trong app Nhiệm vụ: trả nợ chợ, hồ sơ trong két, chợ sáng đèn.'});
    this.syncMech('story-ending',ending.id);}}
  const nextIdx=Math.max(Math.floor(this.save.campaign?.mission||0),Math.min(idx+1,CAMPAIGN.length-1));
  this.save.campaign={chapter:(CAMPAIGN[nextIdx]?.chapter??m.chapter),mission:nextIdx,choices:this.save.campaign?.choices||{}}; // chapter tracks the NEXT mission; replaying an earlier mission never regresses progress
  this.persist();this.loadCampaignMission();
  if(this.mode==='online')this.net.send({type:'interact',target:m.id,action:'progress',data:{key:'campaign-'+m.id,reward:0,message:'Đồng đội đã hoàn thành '+m.title}});
  return first;}
 private collide(pos:THREE.Vector3,radius:number){
  // Pocket-proof: iterate push-out + nearest-free-spot search, then
  // re-query at the resolved spot (escape may land near colliders whose
  // centres were outside the first query) until truly outside all.
  let hit=false;
  for(let i=0;i<3;i++){
   const cols=this.colliders.queryInto(this.colliderScratch,pos.x,pos.z,this.colliderQueryR);
   if(!insideAnyCollider(pos.x,pos.z,radius,cols,pos.y))break;
   hit=resolveColliderPocket(pos,radius,cols,pos.y)||hit;}
  return hit;}
 private isWater(x:number,z:number){
  // Sàn/đất trên mặt nước: cầu tàu Vịnh Lam, mỏm hải đăng, cầu nhỏ An Bình, bến thuyền.
  if(x>233&&x<243&&z>114&&z<188)return false;
  if(Math.hypot(x-238,z-188)<8)return false;
  if(x>-228&&x<-222&&z>175&&z<195)return false;
  if(x>-200&&x<-180&&z>202&&z<208)return false;
  // Kênh An Bình (ribbon chéo -298,176 -> -152,194) + mương tưới vườn (z=222).
  if(x>-300&&x<-150&&Math.abs(z-(185+(x+225)*.123))<3.8)return true;
  if(x>-307&&x<-237&&Math.abs(z-222)<1.2)return true;
  // Vũng nước trước bến thuyền An Bình (thuyền neo -188,213; tuyến thuyền c5m5).
  if(x>-198&&x<-105&&z>202&&z<240)return true;
  // Hai mặt biển thật (environment.ts): nam z>=188, đông x>=292; nhưng đất
  // xây dựng An Bình (đĩa cỏ r104 quanh -225,185: làng, ruộng, vườn) là đất.
  if(z>=188&&x>-430&&x<510&&Math.hypot(x+225,z-185)>=104)return true;
  if(x>=292&&z>-390&&z<550)return true;
  return false;}
 private fixedUpdate(dt:number){
  // Pressed keys must not queue up behind pause/phone/modal and fire on resume.
  if(!this.worldReady||!this.playing||this.paused){this.input.endFrame();return;}
  const t0=performance.now();
  if(this.mode==='solo'){this.time=(this.time+dt*WORLD_HOURS_PER_SECOND)%24;
   // Solo weather must actually change or rain-conditioned world events
   // (cầu vồng/suối dâng/giao hàng mưa) can never occur outside the
   // settings panel; online the server is the weather authority.
   // r33: hold the rotation while a benchmark samples (rain starting
   // mid-measure mixes two skies in one report); the timer is not
   // consumed, so the change lands right after the measurement.
   if(!this.benchmarkUntil)this.weatherTimer-=dt;
   if(this.weatherTimer<=0){this.weatherTimer=200+Math.random()*160;
    // No 'bão' exemption: a manually chosen storm used to block the cycle
    // forever solo (the pool never contains it, so it could never rotate
    // out). The 5-minute hold still protects the manual choice first.
    if(performance.now()>=this.weatherHoldUntil){
     const next=WEATHER_ROTATION[Math.floor(Math.random()*WEATHER_ROTATION.length)];
     if(next!==this.weather){this.weather=next;
      this.toast(next.includes('mưa')?'Trời bắt đầu '+next+'.':'Trời chuyển '+next+'.');}}}}
  this.env.setTimeWeather(this.time,this.weather);
  this.env.setInside(!!this.inside);
  // Lamp glow is solved once per rendered frame in loopFrame (cached);
  // solving it here too paid the weather string scan another 60x/s.
  this.audioCtxTimer-=dt;
  if(this.audioCtxTimer<=0){this.audioCtxTimer=.1; // 10Hz: mood/env context, not per-sample audio
   const dist=districtAt(this.pos.x,this.pos.z);const envScratch=this.audioEnvScratch;envScratch.inside=!!this.inside;envScratch.playerPos=this.pos;this.audio.setEnvironment(this.weather,dist.ambient,this.time,envScratch);const veh=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;const mc=this.audioMusicScratch;mc.mode=this.mode;mc.playing=this.playing;mc.paused=this.paused;mc.inside=!!this.inside;mc.runSource=this.run?.source;mc.runState=this.run?.state;mc.stageKind=this.run?.stage?.kind;mc.timerRatio=this.run?.stage?.timeLimit?Math.max(0,this.run.stage.timer/this.run.stage.timeLimit):undefined;mc.combo=this.run?.combo||0;mc.speed=veh?Math.abs(veh.speed):Math.hypot(this.vel.x,this.vel.z);mc.inVehicle=!!veh;mc.wanted=this.life().wanted;mc.pursuit=this.pursuitActive;this.audio.setMusicContext(mc);this.audio.setVoiceActive(this.voice.speaking,this.voice.remoteSpeaking);}
  if(this.input.hit('KeyN'))this.toast(this.audio.toggleMute()?'Đã tắt tiếng (N để bật lại).':'Đã bật tiếng.');
  if(this.emoteTimer>0)this.emoteTimer-=dt;
  let eActed=false;
  if(this.placement){this.updateGhost();
   if(this.input.hit('KeyR'))this.rotatePlacement();
   else if(this.input.hit('KeyE'))this.confirmPlacement();
   else if(this.input.hit('KeyQ')){this.cancelPlacement();this.toast('Đã hủy đặt nội thất (chưa trừ tiền).');}}
  else if(this.inside&&!this.inside.guest){
   if(this.input.hit('KeyR'))this.rotateFurniture();
   else if(this.input.hit('KeyZ'))this.moveFurniture();
   else if(this.input.hit('KeyX'))this.deleteFurniture();
   else if(this.input.hit('KeyE'))this.interact();}
  else if(this.input.hit('KeyE'))eActed=this.interact();
  // E+F (or E+R) in one tick both fired: E exited the car and F
  // immediately re-entered it, E entered and F/R undid it — the
  // chord cancelled itself. An acted E owns this tick's vehicle
  // keys; F/R still work when E had no prompt.
  if(!eActed&&this.input.hit('KeyF')&&!this.inside&&!this.downed){if(this.currentVehicle)this.exitVehicle();else this.enterNearestVehicle();}
  if(!eActed&&this.input.hit('KeyR')&&this.currentVehicle)this.swapDriver();if(this.input.hit('KeyB')&&this.currentVehicle){const hv=this.vehicles.get(this.currentVehicle);this.audio.horn(hv?.spec.kind,hv?.group.position);this.npcs.notifyHorn(this.vehicles.get(this.currentVehicle)?.group.position??this.pos);}
  if(this.inside)this.updateHousingAnim(performance.now()/1000);
  if(performance.now()>this.rentCheckAt){this.rentCheckAt=performance.now()+5000;this.refreshDoorGlow();
   this.checkInsideAccess();}
  const seqKeys=this.run?.stage?.kind==='sequence';
  if(!seqKeys&&this.input.hit('Digit1')){this.emote='wave';this.emoteTimer=2;}if(!seqKeys&&this.input.hit('Digit2')){this.emote='dance';this.emoteTimer=3;}
  if(!seqKeys&&this.input.hit('Digit3')){this.emote='photo';this.emoteTimer=2.4;}if(!seqKeys&&this.input.hit('Digit4')){this.emote='highfive';this.emoteTimer=1.6;}
  this.crouch=this.input.down('ControlLeft','ControlRight')&&!this.currentVehicle;
  if(this.input.hit('KeyG')&&this.run)this.abandonRun();
  if(this.currentVehicle)this.updateVehicle(dt);else this.updatePlayer(dt);
  this.updateCoastingVehicles(dt);
  this.updateLife(dt);
  this.updateRun(dt);
  {const veh=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
   if(veh)this.npcVel.set(Math.sin(veh.group.rotation.y)*veh.speed,0,Math.cos(veh.group.rotation.y)*veh.speed);
   else this.npcVel.set(this.vel.x,0,this.vel.z);
   let partner:any=null;for(const r of this.remote.values())if(r.connected){partner=r;break;}
   this.npcAcc+=dt;
   // Governor (foundation): Medium+ stays at full 60Hz through the
   // 48-56fps hysteresis band instead of flip-flopping at 52, fps=0
   // (profiler just reset) is no evidence, and a 45fps cap is not
   // "struggling". Remainder is kept, not zeroed: discarding it lost
   // up to a step of NPC sim time on every rate flip (slow-mo hiccup).
   const npcStep=this.npcGovernor.step(this.quality.level,
     this.profiler.fps,this.fpsCap,dt);
   if(this.npcAcc>=npcStep){const ndt=Math.min(this.npcAcc,.1);
    this.npcAcc=Math.max(0,this.npcAcc-ndt);
    const ctx=this.npcCtxScratch;ctx.playerVelocity=this.npcVel;ctx.playerInVehicle=!!veh;ctx.partnerPos=partner?.target;ctx.progress=this.npcProgress();
    // Traffic sees every real vehicle OBB (parked/player/police/rival),
    // not just the player point: stepping out of a car in the lane used
    // to make it invisible to traffic, which then drove through it.
    {const obs=this.npcVehicleObstacles;let oi=0;const nowMs=Date.now();
     const put=(x:number,y:number,z:number,yaw:number,length:number,width:number)=>{
      const o=obs[oi]??(obs[oi]={x:0,y:0,z:0,yaw:0,length:0,width:0});
      o.x=x;o.y=y;o.z=z;o.yaw=yaw;o.length=length;o.width=width;oi++;};
     for(const [id,v] of this.vehicles){if(this.isVehicleSold(id,nowMs)||!v.group.visible)continue;
      const vd=collisionDims(v.spec),vyaw=v.group.rotation.y;
      put(v.group.position.x+Math.sin(vyaw)*vd.center,v.group.position.y,
       v.group.position.z+Math.cos(vyaw)*vd.center,vyaw,vd.length,vd.width);}
     for(const u of this.policeUnits){if(!u.veh.group.visible)continue;
      put(u.veh.group.position.x,u.veh.group.position.y,u.veh.group.position.z,u.veh.group.rotation.y,u.veh.spec.length,u.veh.spec.width);}
     obs.length=oi;ctx.vehicleObstacles=obs;}
    this.npcs.update(ndt,this.time,this.weather,this.pos,this.quality.settings.vegetation,ctx);
   }}
  // Tick only while free: going negative during runs fired an event the instant one ended.
  // No random world event hijacking the objective before the first
  // campaign mission is done: a newcomer learning the controls for
  // 45s used to get an event run instead of the fountain tutorial.
  const firstMissionDone=this.save.completed.includes('c1m1');
  // An auto event is an invitation, not a hijack: it may only take the
  // objective when the player is genuinely free — on foot, not downed /
  // lockpicking / placing furniture / being chased, no manual or shared
  // pin to displace, partner not mid-run — and the event is in this
  // neighbourhood, not across the map. Otherwise the timer simply
  // retries later; the event is not consumed and nothing is toasted.
  const eventFree=!this.run&&!this.inside&&!this.downed&&!this.currentVehicle
   &&!this.lockpick&&!this.placement&&!this.pursuitActive
   &&!this.waypoint&&this.partnerRun?.state!=='đang làm'
   &&!this.isWater(this.pos.x,this.pos.z);
  if(eventFree&&firstMissionDone)this.eventTimer-=dt;
  if(this.eventTimer<=0&&eventFree&&firstMissionDone){
   const nowSec=performance.now()/1000;const ev=pickWorldEvent((this.snapshot?.world.npcSeed||20261217)+this.eventCount*1013904223,this.eventHistory,this.weather,this.time,nowSec); // seed advances per event: a fixed solo seed replayed the same event sequence every session
   const near=ev&&Math.hypot(ev.x-this.pos.x,ev.z-this.pos.z)<=150;
   if(ev&&near&&this.startRun(this.eventRunDef(ev))){
    this.eventTimer=150+Math.random()*120;this.eventCount++;
    this.eventHistory.push({id:ev.id,at:nowSec});if(this.eventHistory.length>32)this.eventHistory.splice(0,this.eventHistory.length-32);
    this.toast('Sự kiện mới gần đây: '+ev.title+' — đến điểm đánh dấu để tham gia, phím G để bỏ qua.');}
   else this.eventTimer=45;} // far / on reward cooldown / none eligible: retry, never force it
  // Vehicle interpolation: per-frame smoothing toward the latest snapshot
  // target with capped extrapolation along heading (passenger rides this).
  if(this.mode==='online'){const nowMs=performance.now();
   for(const [id,t] of this.vehicleTargets){if(this.currentVehicle===id&&this.seat===0)continue;
    const v=this.vehicles.get(id);if(!v)continue;
    const age=Math.min(.15,(nowMs-t.at)/1000);
    const px=t.pos.x+Math.sin(t.yaw)*t.speed*age,pz=t.pos.z+Math.cos(t.yaw)*t.speed*age;
    const dist=Math.hypot(px-v.group.position.x,pz-v.group.position.z);
    const bx=v.group.position.x,bz=v.group.position.z,byaw=v.group.rotation.y;
    if(dist>16){v.group.position.set(px,t.pos.y,pz);v.floorY=t.pos.y;v.group.rotation.y=t.yaw;}
    else{const k=1-Math.exp(-dt*10);v.group.position.x+=(px-v.group.position.x)*k;
     v.group.position.z+=(pz-v.group.position.z)*k;v.group.position.y+=(t.pos.y-v.group.position.y)*k;
     v.group.rotation.y+=(((t.yaw-v.group.rotation.y+Math.PI*3)%(Math.PI*2))-Math.PI)*k;}
    // Remote vehicles are solid locally too: interpolation must not
    // drag a partner's car through a building or another car on this
    // screen. Still overlapped after resolve: hold the last clear pose.
    v.floorY=v.spec.kind==='boat'?.12:surfaceHeight(v.group.position.x,v.group.position.z,v.floorY,VEHICLE_STEP_UP,true);
    if(this.resolveVehicleContacts(v,false,true).overlap){
     v.group.position.x=bx;v.group.position.z=bz;v.group.rotation.y=byaw;}
    v.speed+=(t.speed-v.speed)*(1-Math.exp(-dt*8));v.steer+=(t.steer-v.steer)*(1-Math.exp(-dt*8));}}
  // Remote player interpolation + capped extrapolation from snapshot velocity.
  {const nowMs=performance.now();
  for(const r of this.remote.values()){r.char.group.visible=!r.hidden&&this.sameInstance(r.target.y,r.target.x,r.target.z);if(r.hidden)continue;const v=r.vehicleId?this.vehicles.get(r.vehicleId):null;
   if(v){const seat=v.seatPosition(r.seat,this.seatScratch).applyAxisAngle(UP,v.group.rotation.y);r.char.group.position.copy(v.group.position).add(seat);r.char.group.rotation.y=v.group.rotation.y;}
   else{const age=r.connected?Math.min(.18,(nowMs-r.lastAt)/1000):0;
    const px=r.target.x+r.vel.x*age,py=r.target.y+r.vel.y*age,pz=r.target.z+r.vel.z*age;
    const dist=Math.hypot(px-r.char.group.position.x,py-r.char.group.position.y,pz-r.char.group.position.z);
    if(dist>14)r.char.group.position.set(px,py,pz);
    else{const k=1-Math.exp(-dt*12);r.char.group.position.x+=(px-r.char.group.position.x)*k;
     r.char.group.position.y+=(py-r.char.group.position.y)*k;r.char.group.position.z+=(pz-r.char.group.position.z)*k;}
    r.char.group.rotation.y+=(((r.yaw-r.char.group.rotation.y+Math.PI*3)%(Math.PI*2))-Math.PI)*(1-Math.exp(-dt*12));}
   const rAnim=v&&v.spec.wheels===2&&(r.anim==='drive'||r.anim==='passenger')?'ride':r.anim;
   r.animLabel=r.connected?rAnim:'idle';}}
  this.proximityTimer-=dt;
  if(this.proximityTimer<=0){this.proximityTimer=.25;
   const first=this.remote.values().next().value;
   this.voice.setProximity(first&&!first.hidden?this.pos.distanceTo(first.char.group.position):null);
   // Nearest-4 traffic emitters without the filter/map/sort/slice/map
   // chain (5 arrays + ~43 wrapper objects 4x/s). Insertion keeps the
   // old stable-sort order, including equal-distance tie order.
   const emit=this.trafficEmitScratch;let emitN=0;
   for(const t of this.npcs.traffic as any[]){if(t.active===false)continue;
    const d=t.veh.group.position.distanceTo(this.pos);if(d>=95)continue;
    let at=emitN;while(at>0&&emit[at-1].d>d)at--;
    if(at>=4)continue;
    const last=Math.min(emitN,3);
    for(let i=last;i>at;i--){const dst=emit[i]??(emit[i]={});const src=emit[i-1];dst.t=src.t;dst.d=src.d;}
    const slot=emit[at]??(emit[at]={});slot.t=t;slot.d=d;
    if(emitN<4)emitN++;}
   emit.length=emitN;
   for(let i=0;i<emitN;i++){const o=emit[i],t=o.t;
    o.id='traffic-'+(t.priority??t.routeId??i);o.pos=t.veh.group.position;
    o.speed=t.veh.speed??t.speed??6;o.kind=t.veh.spec?.kind;}
   this.audio.setTrafficEmitters(emit);if(first&&!first.hidden&&Math.abs(first.speed)>.6&&!first.vehicleId)this.audio.step(Math.abs(first.speed)>5.5,'concrete',.55,first.char.group.position);}
  // Arrival clears a manual/shared GPS pin so the objective marker comes
  // back instead of
  // 'Đã tới nơi' sticking forever. Run objectives are never auto-cleared.
  if(this.waypointArrived()){
   const arrivedLabel=this.waypointLabel;this.clearWaypoint(true); // manual: partner drops their shared copy; shared: local only
   if(arrivedLabel)this.toast('Đã tới điểm đến: '+arrivedLabel);}
  {const nav=this.navTarget(this.navScratch);
   this.marker.visible=!!nav&&!this.inside&&!this.inMenu;
   if(nav){this.marker.position.set(nav.x,0,nav.z);
    // Bob stays above the surface: the old +-0.18 swing sank the ring
    // under the ground for half of every cycle.
    this.marker.position.y=surfaceHeight(nav.x,nav.z)+.05+Math.sin(performance.now()*.004)*.035;
    this.marker.rotation.y+=dt*1.4;}}
  {const campDist=Math.hypot(this.pos.x-this.campaignMission.target.x,this.pos.z-this.campaignMission.target.z);
   const campId=CAMPAIGN[Math.max(0,Math.min(Math.floor(this.save.campaign?.mission||0),CAMPAIGN.length-1))]?.id;
   if(this.campaignAutoSuppressId&&(campDist>=12||this.campaignAutoSuppressId!==campId))this.campaignAutoSuppressId='';
   if(!this.run&&!this.inside&&campDist<8&&!this.campaignAutoSuppressId)this.advanceLocalMission();} // 8m: fountain/tower landmark targets sit inside their own collider
  // 30Hz input (was 15Hz): the partner's view of a direction change /
  // jump / seat claim is up to 33ms fresher for ~3KB/s of extra
  // traffic on a 2-player room; server credit refill is time-based,
  // so the higher rate cannot bank extra movement allowance.
  this.sendTimer-=dt;if(this.mode==='online'&&this.sendTimer<=0){this.sendTimer=.033;this.sendInput();}
  this.saveTimer-=dt;if(this.saveTimer<=0){this.saveTimer=8;this.persist();}
  this.roomSnapTimer-=dt;
  if(this.roomSnapTimer<=0){this.roomSnapTimer=5;
   if(this.mode==='online'&&this.net.connected&&this.net.code){
    if(this.roomSnapDirty)this.maybeSendRoomSnapshot();
    else if(this.roomSnapSeedAt&&performance.now()>=this.roomSnapSeedAt
     &&this.roomSnapSavedAt===0){this.roomSnapSeedAt=0;this.maybeSendRoomSnapshot(true);}
    else if(performance.now()-this.roomSnapSentAt>20000)this.maybeSendRoomSnapshot(true);}}
  this.profiler.simMs+=performance.now()-t0;this.input.endFrame();}
 private updatePlayer(dt:number){const frozen=this.runFrozen();const axis=this.axisScratch;if(frozen){axis.x=0;axis.z=0;}else this.input.axisInto(axis);
  const carrying=!!this.run?.carrying;const sprint=this.input.down('ShiftLeft','ShiftRight')&&!carrying&&!this.crouch;const moving=axis.x!==0||axis.z!==0;
  const water=!this.inside&&this.isWater(this.pos.x,this.pos.z)&&surfaceHeight(this.pos.x,this.pos.z,this.pos.y)<.3;let speed=water?2.2:sprint?8.2:4.6; // bridge deck over the canal is not water
  if(this.downed)speed=0;else if(this.life().injured)speed=Math.min(speed,3.4);
  if(carrying)speed=Math.min(speed,this.run.stage?.fragile?3.6:4.2);if(this.crouch)speed=Math.min(speed,2.1);
  if(this.run?.stage?.kind==='photo'&&this.run.state==='active')speed=Math.min(speed,2.3);
  if(carrying&&this.input.down('ShiftLeft','ShiftRight')&&moving)this.damageIntegrity(dt*2.2,'Đừng chạy khi đang mang hàng dễ vỡ');
  if(moving){ // Camera-relative: camera sits at focus+(sin(camYaw),cos(camYaw))*dist
    // and looks back at the focus, so screen-forward is -(sin,cos) and
    // screen-right is (cos,-sin) in xz. axis.x>0 is D (right), axis.z>0 is
    // S (back). At camYaw=0 (camera at +z): D -> +x, A -> -x, W -> -z.
    const s=Math.sin(this.camYaw),c=Math.cos(this.camYaw);
    const dir=this.tmpDir.set(c*axis.x+s*axis.z,0,-s*axis.x+c*axis.z).normalize();this.yaw=Math.atan2(dir.x,dir.z);
    this.vel.x=THREE.MathUtils.lerp(this.vel.x,dir.x*speed,1-Math.exp(-dt*10));this.vel.z=THREE.MathUtils.lerp(this.vel.z,dir.z*speed,1-Math.exp(-dt*10));
    this.stepTimer-=dt;if(this.stepTimer<=0&&this.grounded){this.stepTimer=sprint?.27:.38;const amb=districtAt(this.pos.x,this.pos.z).ambient;this.audio.step(sprint,water?'water':this.inside?'indoor':amb==='sea'?'sand':amb==='rural'||amb==='mountain'?'grass':amb==='market'?'wood':'concrete',this.crouch?.45:1);}}
  else{this.vel.x*=Math.exp(-dt*9);this.vel.z*=Math.exp(-dt*9);}
  // Jump buffer + coyote time: pressing Space a frame before landing
  // or just after running off an edge used to eat the jump entirely.
  if(this.input.hit('Space'))this.jumpBuf=.12;else this.jumpBuf=Math.max(0,this.jumpBuf-dt);
  if(this.grounded)this.coyoteT=.1;else this.coyoteT=Math.max(0,this.coyoteT-dt);
  if(this.jumpBuf>0&&(this.grounded||this.coyoteT>0)&&!water&&!frozen&&!this.downed&&!this.run?.carrying){this.vel.y=6.4;this.grounded=false;this.jumpBuf=0;this.coyoteT=0;}
  const prevY=this.pos.y;
  this.vel.y-=18*dt;this.pos.addScaledVector(this.vel,dt);
  // Floor = highest registered surface reachable by one step from prevY
  // (platform/deck/pier/bridge tops included; overhead decks excluded).
  const floor=this.inside?this.inside.y:water?.05:surfaceHeight(this.pos.x,this.pos.z,prevY);
  if(this.pos.y<=floor&&(this.grounded||this.vel.y<=0)){ // land / step up (never snap up mid-jump into a deck side)
   if(!this.grounded&&this.vel.y<-5){this.audio.land(Math.min(1,Math.abs(this.vel.y)/12),water?'water':this.inside?'indoor':'concrete');if(this.run?.carrying)this.damageIntegrity(6,'Tiếp đất mạnh làm hàng xô lệch');if(this.vel.y<-9&&!water)this.damageHealth(Math.round((-this.vel.y-8)*4),'Ngã đau');}
   this.pos.y=floor;this.vel.y=0;this.grounded=true;}
  else if(this.grounded&&this.pos.y-floor<=MAX_STEP_UP){this.pos.y=floor;this.vel.y=0;} // step down
  else this.grounded=false; // walked/jumped off a high edge: real fall
  this.visualY=this.grounded?stepVisualY(this.visualY,this.pos.y,dt):this.pos.y;
  if(Math.abs(this.visualY-this.pos.y)>1.2)this.visualY=this.pos.y;
  this.pos.x=THREE.MathUtils.clamp(this.pos.x,-1150,1150);this.pos.z=THREE.MathUtils.clamp(this.pos.z,-1150,1150);
  if(this.inside)this.collideInterior();else{const bx=this.pos.x,bz=this.pos.z;
   if(this.collide(this.pos,PLAYER_RADIUS)){ // slide: kill velocity into the face hit
    if(Math.abs(this.pos.x-bx)>Math.abs(this.pos.z-bz))this.vel.x=0;else this.vel.z=0;}
   // Vehicles are solid on foot too (parked/traffic/police): push the
   // capsule out of each exact footprint, then re-resolve statics.
   {const nowMs=Date.now();let pushed=false;
    const pushOut=(ox:number,oz:number,oy:number,oyaw:number,olen:number,owid:number,oheight=1.6)=>{
     // Real tops: standing on a 1.8m pier beside a boat (top 2.17) is
     // inside its windshield footprint; above 2.05+ it is clear.
     if(oy+oheight<=this.pos.y||this.pos.y+1.7<=oy)return;
     if(Math.hypot(ox-this.pos.x,oz-this.pos.z)>(olen/2+1.4))return;
     if(resolveVehiclePairRaw(this.pos,this.yaw,.72,.72,ox,oz,oyaw,olen,owid,.01)>0)pushed=true;};
    for(const [id,o] of this.vehicles){if(this.isVehicleSold(id,nowMs))continue;
     const od=collisionDims(o.spec),oyaw=o.group.rotation.y;
     pushOut(o.group.position.x+Math.sin(oyaw)*od.center,
      o.group.position.z+Math.cos(oyaw)*od.center,o.group.position.y,oyaw,
      od.length,od.width,Math.max(1.6,od.height));}
    for(const t of this.npcs.traffic){if(!t.active)continue;const ts=VEHICLES[t.veh.kind];
     pushOut(t.veh.group.position.x,t.veh.group.position.z,t.veh.group.position.y,t.veh.group.rotation.y,ts.length,ts.width,Math.max(1.6,ts.height));}
    for(const u of this.policeUnits){if(!u.veh.group.visible)continue;
     pushOut(u.veh.group.position.x,u.veh.group.position.z,u.veh.group.position.y,u.veh.group.rotation.y,u.veh.spec.length,u.veh.spec.width,Math.max(1.6,u.veh.spec.height));}
    if(pushed)this.collide(this.pos,PLAYER_RADIUS);}
   // People are solid on foot too: walking merged straight through
   // pedestrians, the partner and mission actors. Separate, then
   // re-resolve statics so a push never embeds the player in a wall.
   {let sep=false;const person=(x:number,y:number,z:number)=>{
     if(Math.abs(y-this.pos.y)>1.6)return;
     if(separateFromCircle(this.pos,x,z,.78))sep=true;};
    for(const a of this.npcs.agents as any[]){
     if(a.homeHidden||a.activity==='sleep')continue;
     const ap=a.char.group.position;
     if(Math.abs(ap.x-this.pos.x)<1&&Math.abs(ap.z-this.pos.z)<1)
      person(ap.x,ap.y,ap.z);}
    for(const r of this.remote.values()){
     if(!r.connected||r.hidden||r.vehicleId)continue;
     const rp=r.char.group.position;person(rp.x,rp.y,rp.z);}
    if(this.escortChar){const ep=this.escortChar.group.position;person(ep.x,ep.y,ep.z);}
    for(const g of this.guardMeshes)if(g.visible)person(g.position.x,g.position.y,g.position.z);
    if(this.runnerMesh)person(this.runnerMesh.position.x,
     this.runnerMesh.position.y,this.runnerMesh.position.z);
    if(sep)this.collide(this.pos,PLAYER_RADIUS);}}
  const spd=Math.hypot(this.vel.x,this.vel.z);this.anim=this.run?.carrying?'carry':this.emoteTimer>0?this.emote:water?'swim':!this.grounded?(this.vel.y>1?'jump':'fall'):this.crouch&&spd<=.4?'crouch':spd>6?'sprint':spd>3?'run':spd>.4?'walk':'idle';
  // Crouch idle uses the real crouch clip; crouch-walk has no clip,
  // so a milder squash (0.86, was 0.8 full-body squash incl. head).
  this.player.group.scale.y=this.crouch&&spd>.4?.86:1;
  {let dy=this.yaw-this.displayYaw;while(dy>Math.PI)dy-=Math.PI*2;while(dy<-Math.PI)dy+=Math.PI*2;
  this.displayYaw+=dy*(1-Math.exp(-dt*11));} // finite turn rate: no 180 snap/foot skate
  this.player.group.position.set(this.pos.x,this.visualY,this.pos.z);this.player.group.rotation.y=this.displayYaw;this.animSpeed=spd;this.audio.setEngine(false);}
 /** Water a land vehicle cannot enter: isWater zone whose reachable
  *  floor is at/below the waterline. A bridge deck over the canal
  *  (floor above .3 from the vehicle's own height) stays driveable. */
 private deepWater(x:number,z:number,refY?:number){
  return this.isWater(x,z)&&surfaceHeight(x,z,refY,VEHICLE_STEP_UP,true)<.3;}
 /** Centre + leading end (r33): centre-only checking let half a sedan
  *  (nose 2.3m ahead) sink into the sea/canal while the centre was
  *  still dry, then blocked only once the cabin was over water. The
  *  leading point follows travel direction, so reversing away from a
  *  nose-over-water park stays legal; a flooded centre (wasDeep at
  *  the call sites) still crawls out. Bridge decks stay driveable:
  *  deepWater reads the deck surface from the vehicle's floorY. */
 private vehicleDeepAt(x:number,z:number,yaw:number,speed:number,
  spec:{kind:string;length:number;width:number;height:number},floorY?:number){
  if(this.deepWater(x,z,floorY))return true;
  const lead=collisionDims(spec).length/2-.3;
  if(lead<=0)return false;
  const sgn=speed<-.1?-1:1;
  return this.deepWater(x+Math.sin(yaw)*lead*sgn,
   z+Math.cos(yaw)*lead*sgn,floorY);}
 /** Boat hull vs shore: the leading end (bow forward, stern in
  *  reverse) including its corners must stay on water. Centre-only
  *  checking let half the 6.2 m hull beach onto the pier. A boat
  *  already beached (centre dry) may crawl back to water. */
 private boatBlocked(v:Vehicle){
  const p=v.group.position;if(!this.isWater(p.x,p.z))return false;
  const yaw=v.group.rotation.y,sgn=v.speed<-.1?-1:1;
  const fx=Math.sin(yaw)*sgn,fz=Math.cos(yaw)*sgn;
  // Mesh extents, not spec: bow roller +3.20, outboard prop -3.87
  // (qa8h-r13) — reversing on the old 2.8m lead beached the prop.
  const lead=(sgn>0?3.2:3.87)-.3,side=BOAT_COLLISION.width/2*.8;
  for(const s of[-side,0,side])
   if(!this.isWater(p.x+fx*lead-fz*s,p.z+fz*lead+fx*s))return true;
  return false;}
 /** One crash consequence per impact, not per fixed step spent
  *  grinding along the obstacle: sound/damage/particles and the
  *  speed cut are gated together (slow pushes always cut). */
 private registerCrash(v:Vehicle,factor:number){
  const sp=Math.abs(v.speed),now=performance.now();
  if(sp>3&&now-this.crashAt<300)return;
  this.crashAt=now;
  if(sp>3){this.audio.crash(Math.min(1,sp/22),v.group.position,'vehicle');
   this.onVehicleCrash(sp);this.spawnParticles(v.group.position,0xffcc88,10);}
  v.speed*=factor;}
 /** Vehicle-vs-vehicle contact: parked/owned/stolen/rival cars,
  *  route-locked traffic and police units are solid. Previously the
  *  player ghosted through every one of them. */
 private pairWorst=-1;
 private testVehiclePair(v:Vehicle,ox:number,oz:number,oy:number,oyaw:number,olen:number,owid:number,oheight=1.6){
  const p=v.group.position;const dims=collisionDims(v.spec);
  // Height gate by real tops (boat 2.05, qa8h-r13): a deck/car between
  // 1.6-2.05m over a boat still hits its windshield; a bridge well
  // above any roof still passes. Floor 1.6 keeps rider headroom.
  if(oy>=p.y+Math.max(1.6,dims.height)||p.y>=oy+oheight)return false;
  if(Math.hypot(ox-p.x,oz-p.z)>(dims.length+olen)/2+2.4)return false;
  const yaw=v.group.rotation.y;
  const c=this.collScratch;
  c.x=p.x+Math.sin(yaw)*dims.center;c.z=p.z+Math.cos(yaw)*dims.center;
  const bx=c.x,bz=c.z;
  const push=resolveVehiclePairRaw(c,yaw,dims.length,dims.width,
   ox,oz,oyaw,olen,owid,0.004);
  if(push>.001){p.x+=c.x-bx;p.z+=c.z-bz;}
  if(push<=.001)return false;
  const dx=ox-p.x,dz=oz-p.z,d=Math.hypot(dx,dz)||1;
  const dot=(Math.sin(v.group.rotation.y)*dx+Math.cos(v.group.rotation.y)*dz)/d
   *Math.sign(v.speed||1);
  if(dot>this.pairWorst)this.pairWorst=dot;
  return true;}
 /** Pair contact for ANY mover (player/coasting/police/rival/remote):
  *  fleet + traffic + police + on-foot player are all solid. Only the
  *  player-driven mover registers a crash consequence. */
 private collideVehiclePairs(v:Vehicle,register=false,syncedOnly=false){
  let hit=false;this.pairWorst=-1;const now=Date.now();
  for(const [id,o] of this.vehicles){
   if(o===v||this.isVehicleSold(id,now))continue;
   if(syncedOnly&&!this.vehicleState.has(id))continue; // owned-* exists only on this client
   const od=collisionDims(o.spec),oyaw=o.group.rotation.y;
   if(this.testVehiclePair(v,o.group.position.x+Math.sin(oyaw)*od.center,
    o.group.position.z+Math.cos(oyaw)*od.center,o.group.position.y,
    oyaw,od.length,od.width,Math.max(1.6,od.height)))hit=true;}
  // syncedOnly (remote interpolation-owned vehicle): traffic/police/
  // people are simulated locally and differ per client, so resolving a
  // partner's car against them fights the snapshot interpolation —
  // push-out vs lerp-back every frame (giật), or a frozen hold-pose
  // while the server target drives on. The driver's own client already
  // resolved against their copy of the world; here only statics and
  // the synced fleet may push a remote car.
  if(!syncedOnly){
  for(const t of this.npcs.traffic){if(!t.active)continue;
   const spec=VEHICLES[t.veh.kind];
   if(this.testVehiclePair(v,t.veh.group.position.x,t.veh.group.position.z,t.veh.group.position.y,
    t.veh.group.rotation.y,spec.length,spec.width,Math.max(1.6,spec.height)))hit=true;}
  for(const u of this.policeUnits){if(u.veh===v||!u.veh.group.visible)continue;
   if(this.testVehiclePair(v,u.veh.group.position.x,u.veh.group.position.z,u.veh.group.position.y,
    u.veh.group.rotation.y,u.veh.spec.length,u.veh.spec.width,Math.max(1.6,u.veh.spec.height)))hit=true;}
  // On-foot player is solid to coasting/police/rival movers (the
  // player-driven vehicle obviously does not collide with its driver).
  if(!this.currentVehicle&&!this.inside
   &&this.testVehiclePair(v,this.pos.x,this.pos.z,this.pos.y,this.yaw,.8,.72,1.7))hit=true;
  // People are solid to every mover too: pedestrians, the partner on
  // foot and mission actors (escort/guards/runner/passenger) used to be
  // ghosted straight through by the player's car, police and rival —
  // NPC dodging alone never covered a fast or reversing vehicle. The
  // car is pushed out / stopped, the person is never run over.
  {const p=v.group.position,reach=collisionDims(v.spec).length/2+1.6;
   const person=(x:number,y:number,z:number)=>{
    if(Math.abs(x-p.x)>reach||Math.abs(z-p.z)>reach)return;
    if(this.testVehiclePair(v,x,z,y,0,.8,.72,1.7))hit=true;};
   for(const a of this.npcs.agents as any[]){
    if(a.homeHidden||a.activity==='sleep')continue;
    const ap=a.char.group.position;person(ap.x,ap.y,ap.z);}
   for(const r of this.remote.values()){
    if(!r.connected||r.hidden||r.vehicleId)continue;
    const rp=r.char.group.position;person(rp.x,rp.y,rp.z);}
   if(this.escortChar){const ep=this.escortChar.group.position;person(ep.x,ep.y,ep.z);}
   for(const g of this.guardMeshes)if(g.visible)person(g.position.x,g.position.y,g.position.z);
   if(this.runnerMesh)person(this.runnerMesh.position.x,
    this.runnerMesh.position.y,this.runnerMesh.position.z);}}
  if(hit&&register)this.registerCrash(v,vehicleImpactFactor(this.pairWorst));
  return hit;}
 /** Exact footprint overlap vs statics + every vehicle (no mutation). */
 /** Overlap count at an explicit yaw (statics count once, each pair
  *  once), early-out past `limit`. Yaw-clamp checks compare counts so
  *  a rotation that only reduces an existing overlap stays legal. */
 private vehicleOverlapCount(v:Vehicle,yaw:number,limit=Infinity,syncedOnly=false){
  const p=v.group.position;let n=0;const dims=collisionDims(v.spec);
  const cx=p.x+Math.sin(yaw)*dims.center,cz=p.z+Math.cos(yaw)*dims.center;
  const yBase=v.spec.kind==='boat'?.12:(v.floorY??p.y);
  if(vehicleOverlapsColliders(cx,cz,yaw,dims.length,dims.width,
   this.colliders.queryInto(this.colliderScratch,cx,cz,this.colliderQueryR),
   yBase+dims.yLift,0)&&++n>limit)return n;
  const now=Date.now();
  const yClear=(oy:number,oheight:number)=>
   oy>=p.y+Math.max(1.6,dims.height)||p.y>=oy+oheight;
  for(const [id,o] of this.vehicles){if(o===v||this.isVehicleSold(id,now))continue;
   if(syncedOnly&&!this.vehicleState.has(id))continue;
   const od=collisionDims(o.spec),oyaw=o.group.rotation.y;
   if(yClear(o.group.position.y,Math.max(1.6,od.height)))continue;
   if(vehiclePairOverlaps(cx,cz,yaw,dims.length,dims.width,
    o.group.position.x+Math.sin(oyaw)*od.center,
    o.group.position.z+Math.cos(oyaw)*od.center,oyaw,od.length,od.width,0)
    &&++n>limit)return n;}
  if(syncedOnly)return n;
  for(const t of this.npcs.traffic){if(!t.active)continue;const spec=VEHICLES[t.veh.kind];
   if(yClear(t.veh.group.position.y,Math.max(1.6,spec.height)))continue;
   if(vehiclePairOverlaps(cx,cz,yaw,dims.length,dims.width,
    t.veh.group.position.x,t.veh.group.position.z,t.veh.group.rotation.y,spec.length,spec.width,0)
    &&++n>limit)return n;}
  for(const u of this.policeUnits){if(u.veh===v||!u.veh.group.visible)continue;
   if(yClear(u.veh.group.position.y,Math.max(1.6,u.veh.spec.height)))continue;
   if(vehiclePairOverlaps(cx,cz,yaw,dims.length,dims.width,
    u.veh.group.position.x,u.veh.group.position.z,u.veh.group.rotation.y,u.veh.spec.length,u.veh.spec.width,0)
    &&++n>limit)return n;}
  return n;}
 private vehicleOverlapsAnything(v:Vehicle,syncedOnly=false){
  return this.vehicleOverlapCount(v,v.group.rotation.y,0,syncedOnly)>0;}
 /** Clamp a yaw change at the (already reverted) position to the
  *  largest fraction that does not increase overlap vs yawBefore.
  *  Reverting translation alone let a car pinned in a pocket keep
  *  rotating in place, corners sweeping through the wall/other car
  *  a fraction of a radian per substep (player, police and rival). */
 private clampVehicleYaw(v:Vehicle,yawBefore:number,yawAfter:number){
  v.group.rotation.y=clampYawToOverlap(yawBefore,yawAfter,
   yaw=>this.vehicleOverlapCount(v,yaw));}
 /** Iterate static -> pairs -> static: a pair push must never leave
  *  the mover inside a building, and a static push must never leave
  *  it inside another car (the old single static-then-pairs pass did
  *  both). Returns contact flags; caller reverts if still overlapped. */
 private resolveVehicleContacts(v:Vehicle,register=false,syncedOnly=false){
  const p=v.group.position;let staticHit=false,pairHit=false;
  const dims=collisionDims(v.spec);
  // Statics resolve at the collision centre (boat centre is 0.34m aft
  // of the group origin); the push delta translates back to the group.
  const resolveStatics=()=>{
   const yaw=v.group.rotation.y,c=this.collScratch;
   c.x=p.x+Math.sin(yaw)*dims.center;c.z=p.z+Math.cos(yaw)*dims.center;
   const bx=c.x,bz=c.z;
   const hit=resolveVehicleColliders(c,yaw,dims.length,dims.width,
    this.colliders.queryInto(this.colliderScratch,c.x,c.z,this.colliderQueryR),
    (v.spec.kind==='boat'?.12:(v.floorY??p.y))+dims.yLift);
   p.x+=c.x-bx;p.z+=c.z-bz;return hit;};
  for(let i=0;i<3;i++){
   const sx=p.x,sz=p.z;
   if(resolveStatics())staticHit=true;
   if(this.collideVehiclePairs(v,false,syncedOnly))pairHit=true;
   if(Math.hypot(p.x-sx,p.z-sz)<.002)break;}
  if(resolveStatics())staticHit=true;
  if(register&&(staticHit||pairHit))
   this.registerCrash(v,pairHit?vehicleImpactFactor(this.pairWorst):.55);
  return {staticHit,pairHit,overlap:this.vehicleOverlapsAnything(v,syncedOnly)};}
 /** Is this exact footprint clear of statics/vehicles/water (land)? */
 private vehicleSpotClear(x:number,z:number,yaw:number,spec:{length:number;width:number;height?:number;kind?:string},exclude?:Vehicle){
  const y=spec.kind==='boat'?.12:surfaceHeight(x,z,undefined,VEHICLE_STEP_UP,true);
  // Centre-only deepWater let a summoned/spawned car park with its nose
  // (or tail) hanging over the sea/canal while the centre was dry —
  // same leading-end check as driving (vehicleDeepAt r33), both ends
  // because a parked car has no travel direction. Bridge decks stay
  // legal: deepWater reads the deck surface from the centre height.
  if(spec.kind!=='boat'){const vs={kind:spec.kind||'',length:spec.length,
    width:spec.width,height:spec.height??1.6};
   if(this.vehicleDeepAt(x,z,yaw,1,vs,y)
    ||this.vehicleDeepAt(x,z,yaw,-1,vs,y))return false;}
  const dims=collisionDims({kind:spec.kind||'',length:spec.length,
   width:spec.width,height:spec.height??1.6});
  const cx=x+Math.sin(yaw)*dims.center,cz=z+Math.cos(yaw)*dims.center;
  if(vehicleOverlapsColliders(cx,cz,yaw,dims.length,dims.width,
   this.colliders.query(cx,cz,this.colliderQueryR),y+dims.yLift,.05))return false;
  const now=Date.now();
  const yClear=(oy:number,oheight:number)=>
   oy>=y+Math.max(1.6,dims.height)||y>=oy+oheight;
  for(const [id,o] of this.vehicles){if(o===exclude||this.isVehicleSold(id,now))continue;
   const od=collisionDims(o.spec),oyaw=o.group.rotation.y;
   if(yClear(o.group.position.y,Math.max(1.6,od.height)))continue;
   if(vehiclePairOverlaps(cx,cz,yaw,dims.length,dims.width,
    o.group.position.x+Math.sin(oyaw)*od.center,
    o.group.position.z+Math.cos(oyaw)*od.center,oyaw,od.length,od.width,.05))return false;}
  for(const t of this.npcs.traffic){if(!t.active)continue;const ts=VEHICLES[t.veh.kind];
   if(yClear(t.veh.group.position.y,Math.max(1.6,ts.height)))continue;
   if(vehiclePairOverlaps(cx,cz,yaw,dims.length,dims.width,
    t.veh.group.position.x,t.veh.group.position.z,t.veh.group.rotation.y,ts.length,ts.width,.05))return false;}
  for(const u of this.policeUnits){if(u.veh===exclude||!u.veh.group.visible)continue;
   if(yClear(u.veh.group.position.y,Math.max(1.6,u.veh.spec.height)))continue;
   if(vehiclePairOverlaps(cx,cz,yaw,dims.length,dims.width,
    u.veh.group.position.x,u.veh.group.position.z,u.veh.group.rotation.y,u.veh.spec.length,u.veh.spec.width,.05))return false;}
  return true;}
 /** Roll an unoccupied vehicle to a stop. Exiting at 7 m/s used to
  *  freeze the car mid-road with its speed stored, ready to launch
  *  again on re-entry. Remote-driven vehicles stay interpolation-owned. */
 private coastOne(v:Vehicle,dt:number){
  // Substep fast coasts (teleport/abandon at speed): <=0.28m per
  // contact step so thin props/corners cannot be tunneled through.
  const n=Math.min(6,Math.max(1,Math.ceil(Math.abs(v.speed)*dt/.28)));
  for(let i=0;i<n;i++)this.coastOneStep(v,dt/n);}
 private coastOneStep(v:Vehicle,dt:number){
  const spec=v.spec,p=v.group.position;
  const dir=this.tmpDir.set(Math.sin(v.group.rotation.y),0,Math.cos(v.group.rotation.y));
  const before=this.tmpBefore.copy(p);const wasDeep=this.deepWater(p.x,p.z,v.floorY);
  const bx=before.x,bz=before.z;
  p.addScaledVector(dir,v.speed*dt);
  if(spec.kind==='boat'){if(this.boatBlocked(v)){p.copy(before);v.speed*=.35;}}
  else if(!wasDeep&&this.vehicleDeepAt(p.x,p.z,v.group.rotation.y,
   v.speed,spec,v.floorY)){p.copy(before);v.speed*=.3;}
  else v.floorY=surfaceHeight(p.x,p.z,v.floorY,VEHICLE_STEP_UP,true);
  // Statics AND vehicles: a coasting car used to roll through parked
  // cars/traffic/police and the on-foot player.
  const contact=this.resolveVehicleContacts(v);
  if(contact.staticHit||contact.pairHit)v.speed*=.4;
  if(contact.overlap||(spec.kind!=='boat'&&!wasDeep
   &&this.vehicleDeepAt(p.x,p.z,v.group.rotation.y,v.speed,spec,v.floorY))){
   p.x=bx;p.z=bz;v.speed*=.3;}
  p.x=THREE.MathUtils.clamp(p.x,-1150,1150);p.z=THREE.MathUtils.clamp(p.z,-1150,1150);
  v.speed*=Math.exp(-dt*(spec.kind==='boat'?.5:1.15));
  if(Math.abs(v.speed)<.04)v.speed=0;
  p.y=spec.kind==='boat'?.12+Math.sin(performance.now()*.0016)*.08
   :stepVisualY(p.y,v.floorY??p.y,dt);
  if(Math.hypot(p.x-this.pos.x,p.z-this.pos.z)<130)
   v.updateVisual(dt,true,this.lightsOn(),1);}
 private updateCoastingVehicles(dt:number){
  const rivalId=this.run?.stage?.rivalVeh;const now=Date.now();
  for(const [id,v] of this.vehicles){
   if(id===this.currentVehicle||id===rivalId||this.isVehicleSold(id,now))continue;
   if(!v.speed)continue;
   const st=this.vehicleState.get(id);
   if((st?.driver&&st.driver!==this.net.playerId)
     ||(st?.passenger&&st.passenger!==this.net.playerId))continue;
   this.coastOne(v,dt);}}
 private updateVehicle(dt:number){
  const cur=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  // Substep at speed: a supercar step is 1.2-1.75m at 60Hz, enough to
  // tunnel past bollards/fence ends and flip pair impacts sideways.
  const n=cur&&this.seat===0?Math.min(6,Math.max(1,Math.ceil(Math.abs(cur.speed)*dt/.28))):1;
  for(let i=0;i<n;i++)this.updateVehicleStep(dt/n);}
 private updateVehicleStep(dt:number){const v=this.vehicles.get(this.currentVehicle!);if(!v){this.currentVehicle=null;this.updatePlayer(dt);return;}const spec=v.spec;
  if(this.seat===0){const frozen=this.runFrozen();const throttle=frozen?0:(this.input.down('KeyW','ArrowUp')?1:0)-(this.input.down('KeyS','ArrowDown')?1:0);
   // Steering sign (verified, NOT inverted like on-foot A/D was): vehicle
   // forward is (sin(yaw),cos(yaw)); facing +z, screen-right is -x, so D must
   // decrease yaw. A=+1 / D=-1 with rotation.y += steer*... does exactly that,
   // and the front-wheel visual (rotation.y += steer*angle) matches.
   const steerIn=(this.input.down('KeyA','ArrowLeft')?1:0)-(this.input.down('KeyD','ArrowRight')?1:0);
   // Graded wet road: drizzle / downpour / storm are different drives
   // (one binary .72 grip used to cover all three).
   const wet=rainIntensity(this.weather);
   const gripF=wet>=1?.58:wet>=.7?.7:wet>0?.83:1;
   const accelF=wet>=1?.8:wet>=.7?.88:wet>0?.95:1;
   const brakeF=wet>=1?.64:wet>=.7?.76:wet>0?.88:1;
   const upTire=Math.min(5,Math.max(0,v.upgrades.tire||0)),upEngine=Math.min(5,Math.max(0,v.upgrades.engine||0)),upBrake=Math.min(5,Math.max(0,v.upgrades.brake||0));
   const grip=spec.grip*gripF*(1+upTire*.04);
   const max=spec.maxSpeed*(1+upEngine*.07)
     *(spec.kind==='boat'&&wet>=1?.72:spec.kind==='boat'&&wet>=.7?.86:1); // storm sea caps the boat
   v.steer=THREE.MathUtils.lerp(v.steer,steerIn,1-Math.exp(-dt*7));
   const gearCount=spec.wheels===2?5:6;v.gear=1+Math.min(gearCount-1,Math.floor(Math.abs(v.speed)/Math.max(1,max)*gearCount));
   v.rpm=.18+((Math.abs(v.speed)/Math.max(1,max)*gearCount)%1)*.72;
   // Rain costs braking/launch grip too, not just steering.
   if(throttle>0)v.speed+=spec.accel*accelF*(1-Math.max(0,v.speed)/max)*(1+upEngine*.08)*dt;
   else if(throttle<0){if(v.speed>1)v.speed-=spec.brake*brakeF*(1+upBrake*.08)*dt;else v.speed=Math.max(spec.kind==='boat'?-4:(spec.wheels===2?-3.5:-6),v.speed-spec.accel*.55*dt);}
   else v.speed*=Math.exp(-dt*(frozen?3.2:spec.kind==='boat'?.35:.55)); // countdown: no rolling head start
   const handbrake=this.input.down('Space');
   if(handbrake){v.speed*=Math.exp(-dt*1.7);if(Math.abs(v.speed)>7&&Math.random()<dt*60)this.spawnParticles(v.group.position,0xdddddd,3);}
   const yawBefore=v.group.rotation.y;
   v.group.rotation.y+=vehicleTurnRateRaw(v.steer,v.speed,
    spec.steer,grip,spec.wheels,spec.kind==='boat',handbrake)*dt;
   const dir=this.tmpDir.set(Math.sin(v.group.rotation.y),0,Math.cos(v.group.rotation.y));
   const before=this.tmpBefore.copy(v.group.position);
   const wasDeep=this.deepWater(before.x,before.z,v.floorY);
   const stepDist=Math.abs(v.speed)*dt;
   v.group.position.addScaledVector(dir,v.speed*dt);
   if(spec.kind==='boat'){
    if(this.boatBlocked(v)){v.group.position.copy(before);this.registerCrash(v,.35);
     if(performance.now()-this.waterToastAt>2500){this.waterToastAt=performance.now();
      this.toast('Mũi thuyền chạm bờ/cầu tàu — lùi ra mặt nước trống.');}}
    else if(!this.isWater(v.group.position.x,v.group.position.z))
     v.speed=THREE.MathUtils.clamp(v.speed,-2.5,2.5); // beached: crawl back to water
   }else if(!wasDeep&&this.vehicleDeepAt(v.group.position.x,
    v.group.position.z,v.group.rotation.y,v.speed,spec,v.floorY)){
    // Land vehicles used to drive across the sea/canal on the flat
    // waterline floor. The shoreline is a crash, not a road.
    v.group.position.copy(before);this.registerCrash(v,.3);
    if(performance.now()-this.waterToastAt>2500){this.waterToastAt=performance.now();
     this.toast('Xe không đi được dưới nước — bờ nước chặn đường.');}
   }else{
    if(wasDeep)v.speed=THREE.MathUtils.clamp(v.speed,-3,3); // flooded: crawl out
    const floorBefore=v.floorY;
    v.floorY=surfaceHeight(v.group.position.x,v.group.position.z,v.floorY,VEHICLE_STEP_UP,true);
    // Slope resistance: the pass/mountain roads cost speed uphill
    // and give it back downhill (capped), instead of flat-road pace
    // everywhere. Curb-sized floor jumps are not a grade.
    if(floorBefore!==undefined&&stepDist>.2){
     const rise=v.floorY-floorBefore;
     if(Math.abs(rise)<.35)v.speed=THREE.MathUtils.clamp(
      v.speed-(rise/stepDist)*6.5*dt,-6,max*1.08);}
   }
   // Exact OBB contacts, iterated static<->pairs: pair pushes can no
   // longer shove the car into a building (or the sea), and corners
   // no longer sink into walls. Still overlapped in a pocket narrower
   // than the body: revert this substep instead of clipping through.
   const contact=this.resolveVehicleContacts(v,true);
   if(contact.overlap||(spec.kind!=='boat'&&!wasDeep
     &&this.vehicleDeepAt(v.group.position.x,v.group.position.z,
      v.group.rotation.y,v.speed,spec,v.floorY))){
    v.group.position.x=before.x;v.group.position.z=before.z;
    // Yaw reverts/clamps with the position: keeping the new yaw let
    // a pocketed car rotate in place through the wall/other vehicle.
    this.clampVehicleYaw(v,yawBefore,v.group.rotation.y);
    v.floorY=surfaceHeight(before.x,before.z,v.floorY,VEHICLE_STEP_UP,true);
    this.registerCrash(v,.3);}
   v.group.position.x=THREE.MathUtils.clamp(v.group.position.x,-1150,1150);v.group.position.z=THREE.MathUtils.clamp(v.group.position.z,-1150,1150);
   v.group.position.y=spec.kind==='boat'?.12+Math.sin(performance.now()*.0016)*(.08+wet*.22):stepVisualY(v.group.position.y,(v.floorY??surfaceHeight(v.group.position.x,v.group.position.z,undefined,VEHICLE_STEP_UP,true))+Math.abs(Math.sin(performance.now()*.02))*Math.min(.05,Math.abs(v.speed)*.0012),dt);
   {const av=this.audioVehScratch;av.on=true;av.kind=spec.kind;av.rpm=v.rpm;av.speed=v.speed;av.throttle=throttle;av.gear=v.gear;av.skid=Math.abs(v.speed)>10&&Math.abs(v.steer)>.65?Math.min(1,Math.abs(v.steer)):0;av.pos=v.group.position;this.audio.setVehicle(av);}
   if(Math.abs(v.speed)>10&&Math.abs(v.steer)>.65){this.skidTimer-=dt;if(this.skidTimer<=0){this.skidTimer=.07;const s=this.skidPool.acquire();if(s){s.visible=true;s.position.copy(v.group.position);s.position.y+=.06;s.rotation.z=-v.group.rotation.y;this.skidLife.set(s,performance.now()+4500);}}}
  }
  if(this.seat!==0&&this.mode!=='online'&&v.speed)this.coastOne(v,dt); // no driver: roll to a stop
  const seat=v.seatPosition(this.seat,this.seatScratch).applyAxisAngle(UP,v.group.rotation.y);this.pos.copy(v.group.position).add(seat);this.yaw=v.group.rotation.y;
  // Two-wheelers use the motorcycle ride clip for BOTH seats (pillion
  // included); the car drive/passenger clips on a bike read as a stiff
  // invisible-car pose — the 'nhân vật cứng' complaint.
  this.anim=v.spec.wheels===2?'ride':this.seat===0?'drive':'passenger';{let dy=this.yaw-this.displayYaw;while(dy>Math.PI)dy-=Math.PI*2;while(dy<-Math.PI)dy+=Math.PI*2;
  this.displayYaw+=dy*(1-Math.exp(-dt*11));} // finite turn rate: no 180 snap/foot skate
  this.player.group.position.copy(this.pos);this.player.group.rotation.y=this.displayYaw;this.animSpeed=Math.abs(v.speed);
  if(this.seat!==0){const av=this.audioVehScratch;av.on=true;av.kind=v.spec.kind;av.rpm=Math.max(.2,v.rpm);av.speed=v.speed;av.throttle=.35;av.gear=v.gear;delete av.skid;av.pos=v.group.position;this.audio.setVehicle(av);}}
 private spawnParticles(at:THREE.Vector3,color:number,n:number){(this.particles.material as THREE.PointsMaterial).color.set(color);
  const count=Math.round(n*this.quality.settings.particles);
  for(let i=0;i<count;i++){const p=this.particlePool.acquire();if(!p)break;
   p.pos.copy(at);p.pos.x+=(Math.random()-.5)*1.4;p.pos.y+=.5+Math.random();p.pos.z+=(Math.random()-.5)*1.4;
   p.vel.set((Math.random()-.5)*3,1+Math.random()*2.5,(Math.random()-.5)*3);p.life=.7+Math.random()*.5;}}
 private updateParticles(dt:number){
  const attr=this.particles.geometry.attributes.position as THREE.BufferAttribute;
  const arr=attr.array as Float32Array;let idx=0;
  // No [...used] copy per frame; dead particles are released during the
  // same pass and live ones compacted to the front of the buffer.
  this.particlePool.forEachUsed(p=>{p.life-=dt;
   if(p.life<=0){this.particlePool.release(p);return;}
   p.vel.y-=5*dt;p.pos.addScaledVector(p.vel,dt);
   arr[idx++]=p.pos.x;arr[idx++]=p.pos.y;arr[idx++]=p.pos.z;});
  this.particles.geometry.setDrawRange(0,idx/3);
  if(idx>0){attr.clearUpdateRanges?.();attr.addUpdateRange?.(0,idx);attr.needsUpdate=true;}
  // Expire skid marks here instead of one setTimeout closure per mark.
  if(this.skidLife.size){const now=performance.now();
   for(const [mesh,until] of this.skidLife)if(now>=until){this.skidLife.delete(mesh);this.skidPool.release(mesh);}}}
 private sendInput(force=false):number{if(this.mode!=='online')return this.seq;const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  // While a swap request is pending, inputs claim the desired seat (that is
  // the handshake the server waits for) while local controls keep the real
  // seat. Expired requests stop claiming and tell the player honestly.
  if(this.pendingSwap&&performance.now()>this.pendingSwap.until){
   this.pendingSwap=null;this.toast('Đồng đội chưa bấm R nên chưa đổi ghế. Bấm R lại khi cả hai sẵn sàng.');}
  const wireSeat=this.pendingSwap&&this.pendingSwap.vehicleId===this.currentVehicle
   ?this.pendingSwap.seat:this.seat;
  this.net.send({type:'input',seq:++this.seq,pos:{x:this.pos.x,y:this.pos.y,z:this.pos.z},yaw:this.yaw,speed:v?v.speed:Math.hypot(this.vel.x,this.vel.z),anim:this.anim,vehicleId:this.currentVehicle,seat:wireSeat,
   vehicle:v&&this.seat===0?{pos:{x:v.group.position.x,y:v.group.position.y,z:v.group.position.z},yaw:v.group.rotation.y,speed:v.speed,steer:v.steer}:undefined});return this.seq;}
 /** Head-look wiring (qa8h-r13): Character.lookYaw/lookPitch existed
  * since round8 but nothing ever set them — heads were locked forward.
  * Player: gaze follows camera aim (partial, body catches up via
  * displayYaw), overridden by a nearby person (NPC/escort/partner
  * within 4.5m while slow on foot) so conversations read face-to-face.
  * Remote partner and escort look back at the player when close.
  * Character clamps (+-0.65/+-0.38) and smooths, so targets may snap. */
 private updateHeadLook(){
  if(!this.player)return;
  const onFoot=!this.currentVehicle&&!this.inside;
  const spd=Math.hypot(this.vel.x,this.vel.z);
  let tx=0,tz=0,ty=0,found=false;
  if(onFoot&&spd<2.6){
   let best=4.5*4.5;
   const consider=(x:number,y:number,z:number)=>{
    const dx=x-this.pos.x,dz=z-this.pos.z,d2=dx*dx+dz*dz;
    if(d2<best&&Math.abs(y-this.pos.y)<2.2){best=d2;tx=x;ty=y;tz=z;found=true;}};
   for(const a of this.npcs.agents as any[]){
    if(a.homeHidden||a.activity==='sleep')continue;
    const ap=a.char.group.position;consider(ap.x,ap.y,ap.z);}
   if(this.escortChar){const ep=this.escortChar.group.position;
    consider(ep.x,ep.y,ep.z);}
   for(const r of this.remote.values()){
    if(!r.connected||r.hidden||r.vehicleId)continue;
    consider(r.char.group.position.x,r.char.group.position.y,r.char.group.position.z);}}
  if(found){
   const look=headLookToward(this.displayYaw,tx-this.pos.x,tz-this.pos.z,
    (this.pos.y+1.6)-(ty+1.55));
   this.player.lookYaw=look.yaw;this.player.lookPitch=look.pitch;
  }else if(onFoot){
   // Camera aim yaw is camYaw+PI (camera sits behind focus); head turns
   // partway toward it while the body lags, pitch follows camera tilt
   // around its 0.32 rest angle.
   this.player.lookYaw=wrapAngle(this.camYaw+Math.PI-this.displayYaw)*.55;
   this.player.lookPitch=(this.camPitch-.32)*.5;
  }else{this.player.lookYaw=0;this.player.lookPitch=0;}
  for(const r of this.remote.values()){
   if(r.hidden||r.vehicleId){r.char.lookYaw=0;r.char.lookPitch=0;continue;}
   const rp=r.char.group.position;
   const d=Math.hypot(this.pos.x-rp.x,this.pos.z-rp.z);
   if(d<7){const look=headLookToward(r.char.group.rotation.y,
     this.pos.x-rp.x,this.pos.z-rp.z,(rp.y+1.6)-(this.pos.y+1.55));
    r.char.lookYaw=look.yaw;r.char.lookPitch=look.pitch;}
   else{r.char.lookYaw=0;r.char.lookPitch=0;}}}
 private updateCamera(dt:number){const focus=this.tmpV1.copy(this.currentVehicle?this.vehicles.get(this.currentVehicle)!.group.position:this.pos);
  // On foot the focus carries the same extrapolation lead as the
  // player mesh (in a vehicle the group itself is already offset),
  // so camera translation is continuous between 60Hz sim steps.
  if(!this.currentVehicle){focus.add(this.renderLead);focus.y=this.visualY+this.renderLead.y;}
  focus.y+=this.currentVehicle?1.5:1.65;
  if(this.mode==='menu'){
   // Single owner of the menu camera. Previously main.ts ran its own
   // uncapped RAF camera (FOV 38, low arc) while this loop rendered at
   // 30fps with a different arc/FOV: whichever callback ran last before
   // a render won, so the backdrop alternated between two framings —
   // the reported menu judder. The cinematic framing now lives here,
   // as a direct function of wall time (no dt lerp sampling jitter),
   // drifting very slowly; blend in over ~1.4s when returning from
   // gameplay so there is no snap.
   const t=performance.now()/1000;
   const ang=.24+Math.sin(t*.032)*.045;
   const r=58+Math.sin(t*.021)*2.5;
   const target=this.tmpV2.set(Math.sin(ang)*r,15+Math.sin(t*.038)*.7,24+Math.cos(ang)*r);
   if(this.menuCamT<=0)this.menuCamFrom.copy(this.camera.position);
   this.menuCamT=Math.min(1,this.menuCamT+dt*.7);
   const k=this.menuCamT*this.menuCamT*(3-2*this.menuCamT);
   this.camera.position.lerpVectors(this.menuCamFrom,target,k);
   const look=this.tmpV3.set(-4,10,-6);
   if(k<1)look.lerpVectors(focus,look,k);
   this.camera.lookAt(look);
   const base=this.baseFov(),menuFov=Math.min(55,base*38/58);
   const fov=base+(menuFov-base)*k;
   if(Math.abs(this.camera.fov-fov)>.01){this.camera.fov=fov;this.camera.updateProjectionMatrix();}
   this.camBoomInit=false; // menu arc owns the camera; no stale boom delta on entry
   return;}
  this.menuCamT=0;
  if(this.photoFlash>0)this.photoFlash=Math.max(0,this.photoFlash-dt*3.2);
  if(this.currentVehicle&&!this.input.down('KeyC')){const v=this.vehicles.get(this.currentVehicle)!;const desired=v.group.rotation.y+Math.PI;let d=desired-this.camYaw;while(d>Math.PI)d-=Math.PI*2;while(d<-Math.PI)d+=Math.PI*2;
   // Free-look (hold C) aside, auto-align must keep up at speed: the
   // fixed dt*.55 rate left the camera side-on through fast turns and
   // its step varied with frame rate. Exponential, speed-scaled.
   // r33: the .55 floor also fought the mouse while PARKED — looking
   // around a stopped car (no C held) was dragged back behind it in
   // ~2s. Scale the whole rate by speed: parked/creeping keeps the
   // player's angle, driving aligns exactly as before.
   const rate=(.55+Math.min(1.7,Math.abs(v.speed)*.07))
    *Math.min(1,Math.abs(v.speed)/4);
   this.camYaw+=d*(1-Math.exp(-dt*rate));}
  const dist=this.currentVehicle?this.camDist+3.5:this.inside?Math.min(this.camDist,6.2):this.camDist;const offset=this.tmpV2.set(Math.sin(this.camYaw)*Math.cos(this.camPitch),Math.sin(this.camPitch),Math.cos(this.camYaw)*Math.cos(this.camPitch)).multiplyScalar(dist);
  const desired=this.tmpV3.copy(focus).add(offset);desired.y=Math.max(desired.y,surfaceHeight(desired.x,desired.z,focus.y-1.65,2.5)+1.1);
  // Segment collision focus->desired (life.cameraSegmentHitT): walls
  // between player and camera now pull in, exact circle/OBB footprints
  // and y0/y1 spans honoured. Skipped indoors: the home clamp below is
  // the wall there, and the house shell collider would pin the camera
  // at minimum distance for the whole interior.
  let allowed=dist;
  if(!this.inside){
   const cols=this.colliders.queryInto(this.colliderScratch,
    (focus.x+desired.x)/2,(focus.z+desired.z)/2,dist/2+this.colliderQueryR);
   const hitT=cameraSegmentHitT(focus.x,focus.y,focus.z,desired.x,desired.y,desired.z,cols);
   if(hitT<1){ // Minimum boom only needs head radius + near plane
    // (~0.23m). The old 0.85m floor overrode the collision distance
    // whenever a wall/prop was closer than that behind the player,
    // pushing the camera inside the geometry (r14 port gate: full
    // black slab). Trust hitT; 0.3m keeps the near plane out of the head.
    const segLen=Math.max(1e-6,desired.distanceTo(focus));
    allowed=Math.max(.3,hitT*segLen);
    desired.lerpVectors(focus,desired,Math.min(1,allowed/segLen));}}
  if(this.inside){const hd=this.homeDef(this.inside.homeId)!;
   desired.x=THREE.MathUtils.clamp(desired.x,hd.x-hd.w/2+.35,hd.x+hd.w/2-.35);
   desired.z=THREE.MathUtils.clamp(desired.z,hd.z-hd.d/2+.35,hd.z+hd.d/2-.35);
   desired.y=THREE.MathUtils.clamp(desired.y,this.inside.y+.55,this.inside.y+3.25);}
  // Angular snap, translational smooth: rotate the existing boom by
  // the yaw/pitch delta applied since last frame (mouse + vehicle
  // auto-align) around last frame's focus, so look direction tracks
  // the hand with no 9/s lerp lag (~14deg at a fast flick) and the
  // boom cannot chord-shrink mid-turn. The lerp below then only
  // smooths focus translation, zoom and collision push-out. Skipped
  // on focus teleports / programmatic yaw snaps (enter home, respawn):
  // those keep the old glide instead of swinging around a stale focus.
  if(this.camBoomInit){
   let dYaw=this.camYaw-this.camPrevYaw;
   while(dYaw>Math.PI)dYaw-=Math.PI*2;while(dYaw<-Math.PI)dYaw+=Math.PI*2;
   const dPitch=this.camPitch-this.camPrevPitch;
   if((dYaw||dPitch)&&Math.abs(dYaw)<1.2
     &&focus.distanceToSquared(this.camPrevFocus)<16){
    const pf=this.camPrevFocus,cp=this.camera.position;
    rotateBoomOffset(cp.x-pf.x,cp.y-pf.y,cp.z-pf.z,dYaw,dPitch,this.camBoomTmp);
    cp.set(pf.x+this.camBoomTmp.x,pf.y+this.camBoomTmp.y,pf.z+this.camBoomTmp.z);}}
  this.camPrevYaw=this.camYaw;this.camPrevPitch=this.camPitch;
  this.camPrevFocus.copy(focus);this.camBoomInit=true;
  this.camera.position.lerp(desired,1-Math.exp(-dt*9));
  // Snap IN, smooth OUT: if collision shortened the boom, the lerp must
  // not spend several frames travelling through the wall to get there.
  if(allowed<dist){const ox=this.camera.position.x-focus.x,oy=this.camera.position.y-focus.y,oz=this.camera.position.z-focus.z;
   const cur=Math.hypot(ox,oy,oz);
   if(cur>allowed&&cur>1e-6)this.camera.position.set(focus.x+ox*allowed/cur,focus.y+oy*allowed/cur,focus.z+oz*allowed/cur);}
  if(!this.inside){ // final terrain guard on the smoothed position:
   // desired.y was clamped, but the lerp path can dip under a slope
   const gy=surfaceHeight(this.camera.position.x,this.camera.position.z,focus.y-1.65,2.5)+.35;
   if(this.camera.position.y<gy)this.camera.position.y=gy;}
  const shake=this.save.settings.cameraShake&&this.currentVehicle?Math.min(.05,Math.abs(this.vehicles.get(this.currentVehicle)!.speed)*.0007):0;
  this.camera.lookAt(focus.x+(Math.random()-.5)*shake,focus.y+(Math.random()-.5)*shake,focus.z);
  const baseFov=this.baseFov();
  const targetFov=this.currentVehicle?baseFov+Math.min(10,Math.abs(this.vehicles.get(this.currentVehicle)!.speed)*.18):baseFov;
  // Exponential, like every other camera rate: dt*4 made the FOV
  // time-constant frame-rate dependent (and overshot at dt>.25).
  const nf=THREE.MathUtils.lerp(this.camera.fov,targetFov,1-Math.exp(-dt*4));
  if(Math.abs(nf-this.camera.fov)>.005){this.camera.fov=nf;this.camera.updateProjectionMatrix();}} // settled FOV: no per-frame projection rebuild
 private loop=(ts?:number)=>{
  if(this.disposed)return;
  this.rafId=requestAnimationFrame(this.loop);
  // GPU context gone / sustained frame failure: hold sim+render (the
  // menu backdrop / last frame stays up) instead of simulating blind
  // or throwing every frame into a frozen canvas with no message.
  if(this.contextLost||this.loopHalted){this.last=ts??performance.now();return;}
  try{this.loopFrame(ts);this.loopErrors=0;}
  catch(err){
   // Restore the render-only vehicle lead a mid-frame throw stranded,
   // or the offset would accumulate into the sim position next frame.
   if(this.leadVehicle){this.leadVehicle.group.position.sub(this.renderLead);
    this.leadVehicle=null;}
   this.loopErrors++;
   if(this.loopErrors===1||this.loopErrors%60===0)
    console.error('[veloura] frame error',this.loopErrors,err);
   if(!this.loopErrorToasted){this.loopErrorToasted=true;
    this.toast('Game gặp lỗi hiển thị. Đang thử tiếp tục…');}
   if(this.loopErrors>=30){this.loopHalted=true;this.paused=true;
    this.toast('Game gặp lỗi không tự khôi phục được. Hãy tải lại trang — tiến trình đã lưu vẫn còn.');}
  }};
 private loopFrame=(ts?:number)=>{
  if(this.disposed)return;
  // A benchmark measures live gameplay only. Pausing (Esc/phone/
  // result modal) froze the sim while `active` stayed true via
  // benchmarkUntil, so the remaining seconds sampled a static scene
  // at the full user cap and reported it as gameplay; leaving to the
  // menu stranded benchmarkUntil behind the menu early-return, and
  // the first gameplay frame after entry finished a 1-frame report.
  // Interrupt like visibility/resize/quality changes already do.
  if(this.benchmarkUntil&&(this.paused||!this.playing))
   this.finishBenchmark(true);
  // RAF timestamp (vsync time), not performance.now() inside the callback:
  // callback queue delay (boot slice, GC) must not jitter the pacer phase.
  const now=ts??performance.now();
  // FPS cap: skip this tick without moving the frame clock (FramePacer
  // holds an absolute deadline; updating `last` on skipped ticks would
  // starve rendering whenever refresh > cap).
  // Menu backdrop: 30fps is plenty for the slow arc and halves GPU load
  // (a lower user cap still wins). Gameplay uses the user's cap as-is.
  // While the world builds, the opaque cinematic backdrop covers the
  // canvas: skip 3D rendering entirely so boot slices get the main
  // thread and no half-built city/floating blocks can show or judder.
  // Also after an entry click: startOnline flips mode/playing before
  // the world is ready, and rendering the half-built city behind the
  // opaque intro/entry overlay only starves the boot slices.
  if(!this.worldReady){
   // Keep the frame EMA alive during boot (it used to freeze at
   // 16ms, so the adaptive boot budget never adapted on slow
   // machines); rendering itself stays skipped under the backdrop.
   const gap=now-this.last;this.last=now;
   if(gap>0&&gap<1000)this.frameEmaMs=this.frameEmaMs*.85+gap*.15;
   return;}
  // Menu is a static cinematic backdrop (no crossfade to 3D): skip
  // sim/render/streaming entirely so weak machines idle at ~0 GPU in
  // the menu and boot/entry get the whole main thread. Entry flips
  // playing/mode first, so gameplay rendering resumes immediately;
  // shader warmup already ran as a boot slice under the backdrop.
  if(this.inMenu){const gap=now-this.last;this.last=now;
   if(gap>0&&gap<1000)this.frameEmaMs=this.frameEmaMs*.85+gap*.15;
   // Drain the background shader-variant queue here: pumpWarmQueue's
   // menu budget existed but this early return made it dead code, and
   // the gameplay gate (frameEma>=20) blocks pumping exactly on the
   // weak machines the warmup protects — so neighbour/night/HDRI
   // variants never compiled and landed as a preset-switch / HDRI-
   // adoption recompile hitch instead. Menu renders nothing, so the
   // slices are free; throttle to ~30Hz so the 10ms budget is spent
   // per menu frame, not per display-refresh RAF. Queue the HDRI
   // warm here too when the texture lands during menu idle, instead
   // of starting it on the first gameplay frame.
   if(now-this.warmPumpAt>=33){this.warmPumpAt=now;
    if(this.env.hdriTex&&!this.hdriWarmDone&&!this.hdriWarmQueued)
     this.queueHdriWarm();
    this.pumpWarmQueue();}
   return;}
  // Paused/lobby/intro: sim frozen behind an overlay, so render at
  // most 30fps (effectiveRenderCap) instead of burning the weak GPU
  // at the gameplay cap/unlimited behind pause/settings/phone. A
  // benchmark always measures at the user's real cap.
  const active=(this.playing&&!this.paused)||!!this.benchmarkUntil;
  const cap=effectiveRenderCap(this.fpsCap,active);
  if(!this.pacer.shouldRender(now,cap))return;
  // Resume edge: paused frames (30fps cap, static scene) must not
  // poison the profiler/Auto evidence, and the first gameplay frame
  // renders immediately instead of waiting out the pacer phase.
  if(this.wasPaused&&!this.paused&&this.playing){
   this.profiler.reset();this.quality.resetEvidence();this.pacer.reset();}
  this.wasPaused=this.paused;
  let frame=(now-this.last)/1000;this.last=now;
  if(!(frame>0))frame=1/60;
  const rawFrame=frame;frame=Math.min(frame,.1);
  this.frameEmaMs=this.frameEmaMs*.8+Math.min(rawFrame*1000,500)*.2;
  this.profiler.frame(rawFrame);this.profiler.simMs=0;const cpuT0=performance.now();
  // Auto quality runs on gameplay evidence only: frozen in the menu
  // (30fps-capped backdrop must not downgrade the game) and during a
  // benchmark (measurement of one fixed preset). Cap-aware, p95-aware.
  // On a step: reset the profiler so stale slow frames from the old
  // preset cannot overshoot into another downgrade, and persist the
  // settled level so the next launch starts there instead of re-lagging.
  // !paused: a frozen scene behind settings/pause reads an inflated
  // fps (and now renders at the 30fps overlay cap) — either way it is
  // not gameplay evidence and must not step Auto up or down.
  {const ql=this.qualityLoadScratch;ql.drawCalls=this.profiler.drawCalls;
   ql.triangles=this.profiler.triangles;ql.p95FrameMs=this.profiler.p95;}
  if(this.playing&&!this.paused&&!this.benchmarkUntil&&this.quality.update(rawFrame,this.profiler.fps,!document.hidden,this.fpsCap,this.qualityLoadScratch)){
   this.profiler.reset();this.save.settings.autoLevel=this.quality.level;
   this.persist();this.applyQuality(true);}
  this.pumpHousingQueue();
  // QA fast-forward (console only, never persisted/UI): simulation
  // steps run at the same fixed dt with the same real input, just
  // more steps per rendered frame — playthrough automation on a
  // software renderer otherwise runs ~35x slower than real time.
  {const ts=Math.min(20,Math.max(1,this.debugTimeScale||1));
   // Sim slow-mo guard (qa8h-r13): below 15fps 4 steps/frame cannot keep
   // real time. Raise to 5-6 only when measured step cost proves the
   // frame is GPU-bound; CPU-bound stays at 4 (spiral guard, see
   // simStepBudget). Step cost EMA from last frame's simMs/steps.
   this.fixed.maxSteps=simStepBudget(this.frameEmaMs,this.simStepMsEma);
   let stepsRun=0;
   for(let i=0;i<ts;i++)stepsRun+=this.fixed.advance(frame,this.fixedStepFn);
   if(ts===1&&stepsRun>0&&this.playing&&!this.paused){
    const per=this.profiler.simMs/stepsRun;
    if(Number.isFinite(per))this.simStepMsEma=this.simStepMsEma*.85+per*.15;}
   this.applyRenderLead(ts===1&&active);
   // Animation on the render frame, not the 60Hz fixed step (round7):
   // at 90-240Hz half+ of rendered frames previously reused the last
   // pose while camera/render-lead moved (visible judder), and below
   // 60fps the mixer/blend math ran once per fixed step (up to 4x,
   // plus per vehicle substep) for one visible pose. Character.update
   // is dt-exponential throughout, so frame dt (8.3ms at 120Hz) is
   // safe; total pose time per second is unchanged. Gated on `active`
   // so pause/intro/lobby keep the pose frozen with the sim, exactly
   // as when fixedUpdate early-returned. debugTimeScale scales pose
   // time with sim time (capped: one huge mixer step pops blends).
   if(active&&this.player){
    const animDt=Math.min(frame*ts,.5);
    this.updateHeadLook();
    this.player.update(animDt,this.anim,this.animSpeed);
    for(const r of this.remote.values())
     if(!r.hidden)r.char.update(animDt,r.animLabel||'idle',Math.min(9,Math.abs(r.speed)));
    const veh=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
    if(veh)veh.updateVisual(animDt,this.input.down('KeyS','Space'),this.lightsOn());
    this.npcs.animateHeroes(animDt);}}
  this.updateCamera(frame);
  // Lamp glow changes over game-minutes, not frames: re-solve only
  // when weather or the 30-game-second bucket changes (the factor
  // itself string-scans the weather; setLampGlow also thresholds).
  {const lb=Math.round(this.time*120);
   if(lb!==this.lampBucket||this.weather!==this.lampWeather){
    this.lampBucket=lb;this.lampWeather=this.weather;
    this.city.setLampGlow(lampGlowFactor(this.time,this.weather));}}this.env.update(frame,this.inMenu?this.tmpV3.set(0,0,24):this.pos,this.camera,this.inMenu);{const fwd=this.tmpV1.set(0,0,-1).applyQuaternion(this.camera.quaternion);const up=this.tmpV2.set(0,1,0).applyQuaternion(this.camera.quaternion);this.audio.setListener(this.camera.position,fwd,up);}this.audio.update(rawFrame);this.updateParticles(frame);
  const lodNow=this.renderSettings().lod;
  // Menu backdrop looks at the plaza: stream/shadow around it, not around
  // wherever the save position happens to be.
  const focusX=this.inMenu?0:this.pos.x,focusZ=this.inMenu?24:this.pos.z;
  // r10: sweep every frame while the upload-budget queue drains or
  // driving fast (the old >5m gate batched flip-ons into one frame
  // every ~3 frames at speed, and a stationary post-teleport player
  // would never drain the queue at all). Velocity feeds the city's
  // predicted prefetch point; sweep itself is ~0.1ms (cheap rejects).
  const driveVeh=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  const svx=driveVeh?Math.sin(driveVeh.group.rotation.y)*driveVeh.speed:this.vel.x;
  const svz=driveVeh?Math.cos(driveVeh.group.rotation.y)*driveVeh.speed:this.vel.z;
  if(lodNow!==this.streamLod||this.city.streamPending>0||this.city.evictDue()
   ||Math.hypot(focusX-this.streamX,focusZ-this.streamZ)>(Math.hypot(svx,svz)>14?1.2:5)){
   this.streamAt=now;this.streamX=focusX;this.streamZ=focusZ;this.streamLod=lodNow;
   this.visibleChunks=this.city.updateStreaming(focusX,focusZ,lodNow,svx,svz);
   if(this.city.streamPending>0)this.streamWasPending=true;
   else if(this.streamWasPending){this.streamWasPending=false;
    // Delay the forced shadow pass a few frames: the drain frame
    // already paid the last geometry uploads, stacking the full
    // shadow pass on it was the teleport p99 spike. Casters flipped
    // on during the drain cast 3 frames later — invisible.
    this.pendingShadowRefresh=3;}
   this.streamer.update(focusX,focusZ);
   // Distance-cull whole subtrees the frustum test would reject anyway:
   // 6 home-door groups (~35 meshes each, all casters) and every parked
   // local vehicle (~19 meshes each) stayed visible-flagged across the
   // whole map, so every render + shadow pass traversed/projected
   // ~380 extra meshes and updateMatrixWorld composed them per frame.
   // Range = LOD + margin, so nothing pops inside view distance; the
   // player's own vehicle is never culled.
   const cullR=lodNow+45;
   for(const d of this.doorGroups)
    d.g.visible=Math.hypot(d.x-focusX,d.z-focusZ)<cullR;
   for(const [id,v] of this.vehicles){
    if(id===this.currentVehicle){v.group.visible=!this.inMenu;continue;}
    const p=v.group.position;
    const sold=(this.vehicleState.get(id)?.soldUntil||0)>Date.now();
    v.group.visible=!this.inMenu&&!sold&&Math.hypot(p.x-focusX,p.z-focusZ)<cullR;}}
  const visibleChunks=this.visibleChunks;
  if(this.pendingShadowRefresh>0&&--this.pendingShadowRefresh===0
   &&this.city.streamPending===0)this.env.forceShadowRefresh();
  // Background variant warmup (neighbour night / late HDRI), one
  // slice per frame with headroom only.
  this.pumpWarmQueue();
  // HDRI arrives async: adopt it once its program variants are
  // cached (queueHdriWarm), not the frame it lands — immediate
  // adoption recompiled every lit program in one frame. Bounded
  // wait: a stalled warm queue must not block reflections forever —
  // but the forced adoption is itself that recompile hitch, so on a
  // slow gameplay frame (where the pump gate also blocks draining)
  // it waits for pause/headroom instead of spiking mid-drive; the
  // canvas env keeps reflections meanwhile. Menu/pause pumping
  // normally finishes the warm long before this matters.
  if(this.env.hdriTex&&!this.hdriWarmDone&&!this.hdriWarmQueued)
   this.queueHdriWarm();
  if(this.renderSettings().reflection&&this.env.hdriTex
   &&this.env.scene.environment!==this.env.hdriTex){
   if(!this.hdriWaitSince)this.hdriWaitSince=now;
   if(this.hdriWarmDone
    ||((this.paused||this.frameEmaMs<20)&&now-this.hdriWaitSince>15000))
    this.env.scene.environment=this.env.hdriTex;}
  // Trim small GLB casters once the player/remote assets land (accessory
  // rebuilds on appearance change reset the flag via setAppearance).
  if(this.player?.assetReady&&!this.playerShadowTrimmed){
   this.playerShadowTrimmed=true;this.player.trimShadowCasters(4000);}
  for(const r of this.remote.values())
   if(r.char.assetReady&&!(r as any).shadowTrimmed){
    (r as any).shadowTrimmed=true;r.char.trimShadowCasters(4000);}
  const cpuMs=performance.now()-cpuT0; // sim+camera+env+streaming CPU (callback start, not vsync ts)
  this.renderer.info.reset();
  this.applyExposure(); // pre-render: parity scale survives main's UI tick
  const r0=performance.now();if(this.composer&&this.postReady)this.composer.render();else this.renderer.render(this.env.scene,this.camera);
  const renderMs=performance.now()-r0;this.framesRendered++;
  this.profiler.setTimings(cpuMs,renderMs);
  const info=this.renderer.info;
  this.profiler.setRenderStats(info.render.calls,info.render.triangles,
   info.memory.geometries,info.memory.textures,info.programs?.length??0);
  this.profiler.setNetwork(this.net.bytesIn,this.net.bytesOut,this.net.messages,now);
  (this as any)._visibleChunks=visibleChunks;
  if(this.benchmarkUntil){
   const mem=(performance as any).memory;
   // Reused scratch (r33): a fresh sample object per frame allocated
   // inside the measurement it must not perturb; sampleRaw copies the
   // fields into preallocated typed arrays and retains nothing.
   const bs=this.benchScratch;
   bs.frameSec=rawFrame;bs.drawCalls=info.render.calls;
   bs.triangles=info.render.triangles;bs.simMs=cpuMs;bs.renderMs=renderMs;
   bs.memoryMB=mem?Math.round(mem.usedJSHeapSize/1048576):null;
   bs.networkBytes=this.net.bytesIn+this.net.bytesOut;
   this.bench.sampleRaw(bs);
   if(now>=this.benchmarkUntil)this.finishBenchmark(false);
  }
  // The extrapolated vehicle offset is render-only: restore the sim
  // position before any fixed step / snapshot can read it.
  if(this.leadVehicle){this.leadVehicle.group.position.sub(this.renderLead);
   this.leadVehicle=null;}};
 private applyRenderLead(enabled:boolean){
  this.renderLead.set(0,0,0);this.leadVehicle=null;
  if(!this.player)return;
  const veh=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  if(enabled&&this.playing&&!this.paused){
   if(veh){const yaw=veh.group.rotation.y;
    extrapolationLead(Math.sin(yaw)*veh.speed,0,Math.cos(yaw)*veh.speed,
     this.fixed.accumulator,.55,this.renderLead);
    veh.group.position.add(this.renderLead);this.leadVehicle=veh;}
   else extrapolationLead(this.vel.x,this.grounded?0:this.vel.y,this.vel.z,
     this.fixed.accumulator,.16,this.renderLead);
  }
  // Player mesh always re-seated from sim state + lead, so pausing or
  // exiting a vehicle can never leave a stale extrapolated offset.
  if(veh)this.player.group.position.copy(this.pos).add(this.renderLead);
  else this.player.group.position.set(this.pos.x+this.renderLead.x,
   this.visualY+this.renderLead.y,this.pos.z+this.renderLead.z);
 }
 private finishBenchmark(interrupted:boolean){
  if(!this.benchmarkUntil)return this.benchmarkReport; // already finished: no duplicate toast/history entry
  this.benchmarkUntil=0;
  const report=this.bench.report();
  this.benchmarkReport=report?{...report,interrupted,
   anim:this.anim,render:{cssW:innerWidth,cssH:innerHeight,
    canvasW:this.renderer.domElement.width,canvasH:this.renderer.domElement.height,
    devicePixelRatio:devicePixelRatio||1,pixelRatio:+this.appliedPixelRatio.toFixed(3),
    post:this.postReady,msaa:this.quality.settings.msaa||0,
    smaa:!!(this.quality.settings.post&&this.quality.settings.aa&&!(this.quality.settings.msaa>0)),
    bloom:{strength:this.quality.settings.bloom,radius:this.quality.settings.bloomRadius,threshold:this.quality.settings.bloomThreshold},
    hdriLoaded:!!this.env.hdriTex,hdriActive:!!this.env.hdriTex&&this.env.scene.environment===this.env.hdriTex,
    envIntensity:this.env.scene.environmentIntensity},
   quality:this.quality.mode,qualityLevel:this.quality.level,scaleTrim:this.quality.trim,
   budgetTrim:this.quality.trimBudget,
   budget:budgetStatus(this.quality.level,{drawCalls:report.avgDrawCalls,
    triangles:report.avgTriangles,p95FrameMs:report.p95FrameMs,
    simMs:report.avgSimMs,renderMs:report.avgRenderMs}),
   fpsCap:this.fpsCap,pixelRatio:+this.appliedPixelRatio.toFixed(3),
   resolution:`${Math.round(innerWidth*this.appliedPixelRatio)}x${Math.round(innerHeight*this.appliedPixelRatio)}`,
   post:this.postReady,geometries:this.profiler.geometries,textures:this.profiler.textures,
   programs:this.profiler.programs}:null;
  if(report){const bs=budgetStatus(this.quality.level,{drawCalls:report.avgDrawCalls,triangles:report.avgTriangles,p95FrameMs:report.p95FrameMs,simMs:report.avgSimMs,renderMs:report.avgRenderMs});this.toast(`Đo hiệu năng${interrupted?' (gián đoạn)':''}: TB ${report.avgFps} FPS · 1% thấp nhất ${report.low1Fps} · p95 ${String(report.p95FrameMs).replace('.',',')} ms · p99 ${String(report.p99FrameMs).replace('.',',')} ms · ${report.avgDrawCalls} lệnh vẽ · ${report.avgTriangles.toLocaleString('vi-VN')} tam giác · ${bs.overBudget?'VƯỢT ngân sách '+(QUALITY_LABEL[this.quality.level]||this.quality.level)+': '+bs.violations.map(v=>v.replace(/^draw /,'lệnh vẽ ').replace(/^tri /,'tam giác ').replace(/^sim /,'mô phỏng ').replace(/^render-submit /,'gửi vẽ ')).join(', '):'trong ngân sách '+(QUALITY_LABEL[this.quality.level]||this.quality.level)}`);}
  return this.benchmarkReport;}
 state(){const district=districtAt(this.pos.x,this.pos.z);const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  // Expensive slices (housing/life/story/crowd/audio/assets) cached 400ms:
  // main.ts polls state() every 240ms for HUD; rebuilding all of them each
  // poll was a periodic CPU/GC spike competing with the frame.
  const nowMs=performance.now();
  if(!this.stateCache||nowMs-this.stateCache.at>400){
   this.stateCache={at:nowMs,housing:this.housingState(),life:this.lifeState(),
    story:this.storyState(),
    crowd:{...this.npcs.stats(),qualityVegetation:this.quality.settings.vegetation,
     district:district.name,alert:!!(this.run?.source==='heist'&&(this.run.approach==='loud'||this.life().wanted>=3))},
    audio:this.audio.snapshot(),assets:this.assets.stats()};
  }
  const sc=this.stateCache;const prof=this.profiler.snapshot();
  const near=this.playing?this.nearestInteract():null;
  return {mode:this.mode,playing:this.playing,district:district.name,desc:district.desc,mission:this.mission,money:this.money,xp:this.xp,level:this.level,
   speed:v?Math.round(Math.abs(v.speed)*3.6):Math.round(Math.hypot(this.vel.x,this.vel.z)*3.6),gear:v?v.gear:0,vehicle:v?v.spec.name:null,vehicleId:this.currentVehicle,seat:this.currentVehicle?this.seat:null,pendingSwap:this.pendingSwap?{vehicleId:this.pendingSwap.vehicleId,seat:this.pendingSwap.seat}:null,
   // Prompt key from the interact KIND, not the label text: "Lên kế
   // hoạch phi vụ" starts with Lên but is E, and the HUD used to show
   // F (which enters a vehicle instead). Downed has no key at all.
   interact:near?.label??null,
   interactKey:!near?'':near.kind==='vehicle'||near.kind==='exit'?'F':near.action==='none'?'':'E',
   time:this.time,weather:this.weather,ping:this.net.ping,code:this.net.code,
   players:this.snapshot?.players||[],locked:this.snapshot?.locked||false,roomName:this.snapshot?.roomName||'',profiler:prof,netStatus:this.net.status,netError:this.netError,connected:this.net.connected,persistent:this.net.persistentRoom,restored:this.net.restoredRoom,roomVersion:this.snapshot?.version??null,hasRoomBackup:this.net.code?this.net.hasRoomBackup(this.net.code):false,reconnectAttempt:this.net.reconnectAttempt,jitter:this.net.jitter,isHost:!!this.snapshot?.players.find(p=>p.id===this.net.playerId)?.host,playerId:this.net.playerId,waypoint:this.waypoint?{x:Math.round(this.waypoint.x),z:Math.round(this.waypoint.z),label:this.waypointLabel,source:this.waypointSource}:null,coopMission:this.coopMission,campaignMission:this.campaignMission,voice:this.voice.stateInfo(),sim:{latency:this.net.artificialLatency,jitter:this.net.artificialJitter,loss:this.net.packetLoss,dropped:this.net.droppedSim},reconCorrections:this.reconCorrections,remoteCount:this.remote.size,
   quality:this.quality.mode,qualityLevel:this.quality.level,qualitySettings:{...this.quality.settings},customQuality:this.quality.customSettings,autoQuality:this.quality.state(),fpsCap:this.fpsCap,postReady:this.postReady,pools:{particles:this.particlePool.stats(),skids:this.skidPool.stats()},housing:sc.housing,life:sc.life,story:sc.story,run:this.runView(),partnerRun:this.partnerRun,records:this.records(),pos:{x:Math.round(this.pos.x),z:Math.round(this.pos.z)},chunks:(this as any)._visibleChunks||0,
   npcCount:this.npcs.agents.length,traffic:this.npcs.traffic.length,
   vehicles:[...this.vehicles.entries()].map(([id,v])=>({id,kind:v.spec.kind,
    x:Math.round(v.group.position.x),z:Math.round(v.group.position.z),
    yaw:+v.group.rotation.y.toFixed(2),speed:+v.speed.toFixed(1),
    mine:this.currentVehicle===id,owned:this.isOwnedVehicle(id),
    stolen:this.isHotVehicle(id),sold:this.isVehicleSold(id),
    condition:this.life().stolenVehicles[id]?.condition??null})),
   currentVehicle:this.currentVehicle,paused:this.paused,crowd:sc.crowd,audio:sc.audio,activity:this.activity,streamedChunks:this.streamer.loaded.size,benchmark:this.benchmarkReport,assets:sc.assets,ecs:this.ecs.size,perfBudget:budgetStatus(this.quality.level,{drawCalls:this.profiler.drawCalls,triangles:this.profiler.triangles,p95FrameMs:prof.p95FrameMs,simMs:this.profiler.simMs,renderMs:this.profiler.renderMs}),renderProfile:this.inMenu?'menu-static':'game',framesRendered:this.framesRendered,worldReady:this.worldReady,bootStage:this.bootStage,bootMs:this.bootMs,bootProgress:this.bootProgress,bootStageLabel:this.bootStageLabel,bootError:this.bootError,shaderWarmup:this.shaderWarmup,warmQueue:this.warmQueue.length,hdriWarmDone:this.hdriWarmDone,gpuEvict:this.city.evictStats,contextLost:this.contextLost,loopErrors:this.loopErrors,loopHalted:this.loopHalted};}
 private cooldownLeft(bestKey:string,cooldownSec:number){
  // Shared rule: offline elapsed counts, a future/skewed stamp never
  // locks longer than the cooldown itself (see life.cooldownLeftSec).
  return cooldownLeftSec(this.records()[bestKey]?.lastAt,cooldownSec,Date.now());}
 startJob(jobId:string){const job=JOBS.find(j=>j.id===jobId);if(!job)return false;
  if(this.run){this.toast('Đang làm “'+this.run.title+'” — phím G để bỏ trước khi nhận việc mới.');return false;}
  const tiers=SIDE_MISSIONS.filter(m=>m.job===jobId);
  const ready=tiers.filter(m=>this.cooldownLeft('job:'+m.id,m.play.reward.cooldownSec||0)<=0);
  if(!ready.length){const wait=Math.min(...tiers.map(m=>this.cooldownLeft('job:'+m.id,m.play.reward.cooldownSec||0)));
   this.toast(`Nghề ${job.name} đang nghỉ nhận thưởng, thử lại sau ${Math.ceil(wait/60)} phút hoặc làm nghề khác.`);return false;}
  // Progression first (lowest incomplete tier); once every tier is done,
   // rotate to the least-recently-rewarded ready tier instead of farming
   // tier 1 forever while tiers 2-6 never repeat.
   const side=ready.find(m=>!this.save.completed.includes(m.id))
    ||[...ready].sort((a,b)=>(this.records()['job:'+a.id]?.lastAt||0)-(this.records()['job:'+b.id]?.lastAt||0))[0];
  return this.startRun(this.jobRunDef(job,side));}
 startMinigame(id:string){const m=MINIGAMES.find(x=>x.id===id);if(!m)return false;
  if(this.run){this.toast('Đang làm “'+this.run.title+'” — phím G để bỏ trước khi nhận việc mới.');return false;}
  const wait=this.cooldownLeft('mini:'+m.id,m.play.reward.cooldownSec||0);
  if(wait>0){this.toast(`Hoạt động ${m.name} đang nghỉ nhận thưởng, thử lại sau ${Math.ceil(wait/60)} phút.`);return false;}
  // Hide-and-seek vs a person is optional: online with a connected
  // partner plays the 1v1 version; alone (or partner left) falls back
  // to the NPC version so the activity never blocks solo progress.
  if(id==='mini-0'&&this.mode==='online'&&this.partnerPos())return this.startHideSeekOnline();
  if(id==='mini-0')this.toast('Trốn tìm một mình với NPC — có đồng đội vào phòng thì chơi 1v1 tùy chọn.');
  return this.startRun(this.minigameRunDef(m));}
 // ============================ HOUSING (vòng D) ============================
 // Nhà = cửa thật trong thế giới + nội thất instance phía trên điểm cửa
 // (cùng x/z, độ cao riêng theo chủ nhà). Server chỉ validate bước đi theo
 // x/z và kẹp y trong [0,80] nên vào/ra nhà không cần protocol mới và không
 // phải dịch chuyển ngang; khách được mời đi tới cửa rồi vào cùng độ cao với
 // chủ nên snapshot vị trí hiện có đã cho hai người thấy nhau trong nhà.
 // Decor/mời nhà đi qua kênh progress/notice sẵn có (như mechanic §M|):
 // thông điệp §H|... tối đa 120 ký tự, decor chia chunk 10 món/chunk, hàng
 // đợi gửi cách nhau 550ms để không chạm giới hạn interact của server.
 // Quyền: chủ nhà (mua/thuê còn hạn) sửa decor; khách chỉ xem. Nhà ở không
 // cho tiền/XP, bán lại nội thất 40% nên không farm kinh tế được.
 housingGroup=new THREE.Group(); private interiorGroup:THREE.Group|null=null;
 private ghostGroup:THREE.Group|null=null; private doorGlow=new Map<string,THREE.MeshStandardMaterial>();
 private doorGroups:{g:THREE.Group,x:number,z:number}[]=[];
 private matCache=new Map<string,THREE.MeshStandardMaterial>();
 inside:{homeId:string;ownerUid:string;ownerName:string;y:number;guest:boolean;decor:any[]}|null=null;
 placement:{kind:string;color:number;rot:number;uid:string|null;valid:boolean;x:number;z:number}|null=null;
 pendingInvite:any=null; guestPass:any=null; invitedGuest:any=null;
 private housingQueue:string[]=[]; private housingSendAt=0; private decorSyncAt=0;
 private deleteArm={uid:'',until:0}; private housingAnim:{o:THREE.Object3D;kind:string;phase:number;base:number}[]=[];
 private rentCheckAt=0;
 private homeDef(id:string){return HOMES.find(h=>h.id===id);}
 private furnDef(kind:string){return FURNITURE.find(f=>f.id===kind);}
 private hashStr(s:string){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}
 private newUid(p:string){return p+Math.random().toString(36).slice(2,9)+Date.now().toString(36).slice(-3);}
 // Chuẩn hóa save.home tại chỗ: save cũ {owned,furniture:[{name,x,z,rot,owner}]}
 // (tọa độ thế giới, đặt tự do) được chuyển thành món trong nhà gần nhất với
 // tọa độ cục bộ trong phòng; trường mới (uid/kind/home/color/rented) bổ sung
 // dần, không xóa món nào hợp lệ.
 normalizeHousing(){const s=this.save as any;
  if(!s.home||typeof s.home!=='object'||Array.isArray(s.home))s.home={owned:['phong-tro'],furniture:[]};
  const home=s.home;
  home.owned=Array.isArray(home.owned)?[...new Set(home.owned.filter((id:any)=>this.homeDef(String(id))))]:[];
  if(!home.owned.includes('phong-tro'))home.owned.push('phong-tro');
  if(!home.rented||typeof home.rented!=='object'||Array.isArray(home.rented))home.rented={};
  for(const k of Object.keys(home.rented)){if(!this.homeDef(k)||!Number.isFinite(home.rented[k]))delete home.rented[k];else home.rented[k]=Math.min(home.rented[k],Date.now()+366*86400000);} // corrupt far-future rent != free house forever
  if(typeof home.uid!=='string'||home.uid.length<6)home.uid=this.newUid('u');
  const raw=Array.isArray(home.furniture)?home.furniture:[];
  const seenUid=new Set<string>();
  home.furniture=raw.map((it:any,i:number)=>{
   const def=this.furnDef(String(it?.kind||''))||FURNITURE.find(f=>f.name===it?.name);
   if(!def)return null;
   let hd=this.homeDef(String(it?.home||''));
   let lx=Number(it?.x),lz=Number(it?.z);
   if(!hd){ // save cũ: x/z là tọa độ thế giới -> nhà gần nhất, đổi sang cục bộ
    hd=[...HOMES].sort((a,b)=>Math.hypot(a.x-lx,a.z-lz)-Math.hypot(b.x-lx,b.z-lz))[0];
    lx=lx-hd.x;lz=lz-hd.z;}
   if(!Number.isFinite(lx))lx=0;if(!Number.isFinite(lz))lz=0;
   // Footprint-aware clamp (same bounds placementValid enforces):
   // the old flat 0.7m centre clamp pulled paintings 0.56m off the
   // wall (floating mid-room after every reload) while a sofa centre
   // at the bound still poked 0.45m through the wall. Wall items
   // keep their snap offset: the thin axis gets the small margin.
   const rot=Number.isFinite(it.rot)?it.rot:0;
   const fp=this.footprint(def,rot);
   const mx=def.wall&&fp.hw<.2?.02:.15,mz=def.wall&&fp.hd<.2?.02:.15;
   const bx=Math.max(0,hd.w/2-mx-fp.hw),bz=Math.max(0,hd.d/2-mz-fp.hd);
   lx=THREE.MathUtils.clamp(lx,-bx-fp.ox,bx-fp.ox);
   lz=THREE.MathUtils.clamp(lz,-bz-fp.oz,bz-fp.oz);
   let uid=typeof it.uid==='string'&&it.uid?it.uid:'f'+this.hashStr(def.id+hd.id+i).toString(36);
   // Suffix can itself collide (a-2, a, a -> a-2 twice): loop until free.
   while(seenUid.has(uid))uid=uid+'-'+i;seenUid.add(uid);
   return {uid,
    kind:def.id,name:def.name,home:hd.id,x:Math.round(lx*100)/100,z:Math.round(lz*100)/100,
    rot,
    color:THREE.MathUtils.clamp(Math.floor(Number(it.color)||0),0,def.colors.length-1),
    owner:String(it.owner||this.save.name||'')};}).filter(Boolean);
  return home;}
 homeAccess(id:string){const hd=this.homeDef(id);if(!hd)return{owned:false,rentedUntil:0,access:false,label:'Không rõ'};
  const home=this.save.home;const owned=home.owned.includes(id);
  const rentedUntil=Number(home.rented?.[id]||0);const rented=rentedUntil>Date.now();
  return {owned,rentedUntil,access:owned||rented,
   label:owned?'Đã sở hữu':rented?`Đang thuê · còn ${Math.max(1,Math.ceil((rentedUntil-Date.now())/86400000))} ngày`
    :rentedUntil?'Thuê đã hết hạn':'Chưa sở hữu'};}
 ownItems(homeId:string){return (this.save.home.furniture as any[]).filter(i=>i.home===homeId);}
 private instanceY(ownerUid:string){return 48+(this.hashStr(ownerUid)%280)/10;}
 private doorstep(hd:any){return {x:hd.x,z:hd.z+2.4};}
 buyHome(id:string){const hd=this.homeDef(id);if(!hd)return false;
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới mua nhà được.');return false;}
  const acc=this.homeAccess(id);
  if(acc.owned){this.goHome(id);return true;}
  // Same escape-hatch rule as every other LUMA transaction: buying a
  // house mid-pursuit/mid-heist deducted up to 98.000 xu and then
  // goHome only set a waypoint — the one big purchase with no guard.
  if(this.pursuitActive||this.run?.source==='heist'){
   this.toast('Đang bị cảnh sát bám/đang phi vụ — cắt đuôi xong mới mua nhà được.');return false;}
  if(this.level<hd.level){this.toast(`Cần cấp ${hd.level} để mua ${hd.name} (bạn đang cấp ${this.level}). Làm việc/nhiệm vụ để lên cấp.`);return false;}
  if(this.money<hd.price){this.toast(`Chưa đủ tiền mua ${hd.name}: ${hd.price.toLocaleString('vi-VN')} xu (bạn có ${this.money.toLocaleString('vi-VN')}). Có thể thuê ${RENT_DAYS} ngày với ${hd.rent.toLocaleString('vi-VN')} xu.`);return false;}
  this.money-=hd.price;this.save.home.owned.push(id);this.persist();this.refreshDoorGlow();
  this.audio.success();this.toast(`Đã sở hữu ${hd.name}. Tới cửa nhà và bấm E để vào trang trí.`);
  this.goHome(id);return true;}
 rentHome(id:string){const hd=this.homeDef(id);if(!hd||!hd.rent)return false;
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới thuê nhà được.');return false;}
  const acc=this.homeAccess(id);
  if(acc.owned){this.toast('Bạn đã sở hữu nhà này, không cần thuê.');return false;}
  if(this.pursuitActive||this.run?.source==='heist'){
   this.toast('Đang bị cảnh sát bám/đang phi vụ — cắt đuôi xong mới thuê nhà được.');return false;}
  if(this.level<hd.level){this.toast(`Cần cấp ${hd.level} để thuê ${hd.name} (bạn đang cấp ${this.level}).`);return false;}
  if(this.money<hd.rent){this.toast(`Chưa đủ tiền thuê ${hd.name}: ${hd.rent.toLocaleString('vi-VN')} xu/${RENT_DAYS} ngày.`);return false;}
  this.money-=hd.rent;
  const from=Math.max(Date.now(),acc.rentedUntil);
  this.save.home.rented[id]=from+RENT_DAYS*86400000;this.persist();this.refreshDoorGlow();
  this.audio.success();
  this.toast(`Đã thuê ${hd.name} đến ${new Date(this.save.home.rented[id]).toLocaleDateString('vi-VN')}. Nội thất giữ nguyên khi gia hạn/mua đứt.`);
  this.goHome(id);return true;}
 goHome(id:string){const hd=this.homeDef(id);if(!hd)return false;
  const ds=this.doorstep(hd);
  // Solo goHome is a teleport: during a run (job/heist escape/race) it
  // was a free escape hatch bought from the LUMA housing app. While a
  // run is active it only sets the waypoint, exactly like online.
  // Same escape-hatch logic for pursuit/downed/lockpick/moving vehicle:
  // teleporting home (or out of a moving car) must not end a chase.
  const blocked=this.run?`Đang làm việc — đã đặt điểm đến ${hd.name}, không dịch chuyển tức thời được. Xong hoặc bỏ (G) rồi về nhà.`
   :this.downed?`Bạn đang ngất — đã đặt điểm đến ${hd.name}. Tỉnh lại rồi về nhà.`
   :this.pursuitActive||this.life().wanted>=3?`Cảnh sát đang bám/truy nã cao — đã đặt điểm đến ${hd.name}, không dịch chuyển trốn được. Cắt đuôi trước.`
   :this.lockpick?`Đang bẻ khóa xe — đã đặt điểm đến ${hd.name}.`
   :this.currentVehicle&&Math.abs(this.vehicles.get(this.currentVehicle)?.speed||0)>3?`Xe đang chạy — đã đặt điểm đến ${hd.name}. Dừng và xuống xe rồi về nhà.`
   :this.fallingFast()?`Đang rơi — đã đặt điểm đến ${hd.name}. Tiếp đất rồi về nhà.`
   :this.mode==='online'?`Đã đặt điểm đến ${hd.name} (khi chơi cùng phòng không dịch chuyển tức thời được — lái/đi bộ tới cửa rồi bấm E).`:'';
  // Blocked = waypoint only. In particular the player is NOT kicked out
  // of the home they are currently inside just for tapping another home
  // while a run/pursuit blocks the teleport.
  if(blocked){this.setWaypoint(ds.x,ds.z,hd.name,false);this.toast(blocked);return false;}
  if(this.inside)this.exitHome(true);
  if(this.currentVehicle)this.exitVehicle();this.pos.set(ds.x,surfaceHeight(ds.x,ds.z),ds.z);this.visualY=this.pos.y;this.vel.set(0,0,0);
  this.yaw=Math.PI;this.snapCameraSouth();
  this.toast('Đã về trước cửa '+hd.name+'. Bấm E để vào nhà.');return true;}
 enterHome(id:string){const hd=this.homeDef(id);if(!hd||this.inside)return false;
  if(this.downed){this.toast('Bạn đang ngất — chờ hồi sức/cấp cứu, không tự vào nhà được.');return false;}
  // A home is not a pursuit escape hatch: entering despawned the chase
  // (hidden decay) even with units alongside. Cut the tail first.
  if(this.pursuitActive){this.toast('Cảnh sát đang bám — cắt đuôi trước khi vào nhà, họ sẽ chặn ngay cửa.');return false;}
  if(this.lockpick||this.pendingTheft){this.toast('Đang bẻ khóa xe — xong hoặc bỏ rồi vào nhà.');return false;}
  if(this.currentVehicle){this.toast('Xuống phương tiện trước khi vào nhà.');return false;}
  if(this.run){this.toast('Đang làm việc/hoạt động — xong hoặc bỏ (G) rồi vào nhà.');return false;}
  const ds=this.doorstep(hd);
  if(Math.hypot(this.pos.x-ds.x,this.pos.z-ds.z)>3.4
   ||Math.abs(this.pos.y-surfaceHeight(ds.x,ds.z))>=2.6){
   this.setWaypoint(ds.x,ds.z,hd.name,false);
   this.toast(`Hãy tới cửa ${hd.name} rồi bấm E để vào (đã đặt điểm đến).`);return false;}
  const acc=this.homeAccess(id);
  // Guest pass wins over own access: everyone owns the starter room, so
  // checking own access first sent an invited guest into *their own*
  // instance (own decor, canEdit) instead of the host's home — the two
  // players never met inside and decor sync looked broken. A pass from
  // another owner means "enter their instance"; revoke/expiry restores
  // entering your own.
  const asGuest=this.guestPass&&this.guestPass.homeId===id
   &&this.guestPass.expires>Date.now()&&this.guestPass.ownerUid!==this.save.home.uid;
  if(asGuest){
   this.inside={homeId:id,ownerUid:this.guestPass.ownerUid,ownerName:this.guestPass.ownerName,
    y:this.guestPass.y,guest:true,decor:this.guestPass.decor||[]};
  }else if(acc.access){
   this.inside={homeId:id,ownerUid:this.save.home.uid,ownerName:this.save.name,
    y:this.instanceY(this.save.home.uid),guest:false,decor:this.ownItems(id)};
  }else if(this.guestPass&&this.guestPass.homeId===id&&this.guestPass.ownerUid!==this.save.home.uid){
   this.toast(`Lời mời vào ${hd.name} của ${this.guestPass.ownerName} đã hết hạn. Chủ nhà vào phòng sẽ tự mời lại, hoặc nhờ bạn ấy mời lại trong app Nhà đất.`);
   return false;
  }else{
   this.toast(acc.rentedUntil?`Thuê ${hd.name} đã hết hạn. Gia hạn trong app Nhà đất để vào lại (nội thất vẫn được giữ).`
    :`${hd.name} đang khóa. Mua (${hd.price.toLocaleString('vi-VN')} xu) hoặc thuê (${hd.rent.toLocaleString('vi-VN')} xu/${RENT_DAYS} ngày) trong app Nhà đất, hoặc chờ chủ nhà mời.`);
   return false;}
  // Chỉ đổi độ cao, giữ nguyên x/z (kẹp trong phòng): bước đi hợp lệ với
  // server online, không cần dịch chuyển ngang.
  this.pos.x=THREE.MathUtils.clamp(this.pos.x,hd.x-hd.w/2+.7,hd.x+hd.w/2-.7);
  this.pos.z=THREE.MathUtils.clamp(this.pos.z,hd.z-hd.d/2+.7,hd.z+hd.d/2-.7);
  this.pos.y=this.inside.y;this.vel.set(0,0,0);this.grounded=true;
  this.buildInterior();this.audio.resume();this.audio.pickup();
  this.camYaw=this.yaw+Math.PI;this.camPitch=.32;
  this.camera.position.set(
   THREE.MathUtils.clamp(this.pos.x+Math.sin(this.camYaw)*4.5,hd.x-hd.w/2+.4,hd.x+hd.w/2-.4),
   this.inside.y+2.4,
   THREE.MathUtils.clamp(this.pos.z+Math.cos(this.camYaw)*4.5,hd.z-hd.d/2+.4,hd.z+hd.d/2-.4));
  this.toast(this.inside.guest
   ?`Bạn là khách trong ${hd.name} của ${this.inside.ownerName}. Khách chỉ xem, chủ nhà mới sửa được nội thất. Ra cửa bấm E để ra ngoài.`
   :`Chào mừng về ${hd.name}. Mở app Nhà đất (Tab) để đặt nội thất, R xoay, Z di chuyển, X bán lại món gần nhất.`);
  return true;}
 exitHome(force=false){if(!this.inside)return false;
  if(!force){const hd0=this.homeDef(this.inside.homeId)!;const lp=this.localPos();
   if(!(Math.abs(lp.x)<2.6&&lp.z>hd0.d/2-2.3)){
    this.toast('Đi tới cửa ra vào phía nam rồi bấm E để ra ngoài.');return false;}}
  this.cancelPlacement();
  const hd=this.homeDef(this.inside.homeId)!;const wasGuest=this.inside.guest;
  this.inside=null;this.clearInterior();
  // Force exits (rent expiry / goHome / revoke) also land on the
  // doorstep: ground level at the interior x/z is inside the building
  // footprint, where colliders then shove the player unpredictably.
  {const ds=this.doorstep(hd);this.pos.set(ds.x,surfaceHeight(ds.x,ds.z),ds.z);this.visualY=this.pos.y;}
  this.vel.set(0,0,0);this.grounded=true;
  this.snapCameraSouth();
  if(wasGuest&&this.mode==='online')this.net.sendHousing({kind:'leave',homeIndex:HOMES.indexOf(hd)});
  this.toast('Đã ra ngoài '+hd.name+'.');return true;}
 /** Periodic inside-access gate (5s rent check): an expired rental
  *  already evicted its owner, but a guest whose 30-minute pass
  *  expired while standing inside stayed forever — revoke evicted,
  *  expiry did not. A pass from the same owner (accepted for their
  *  next home while still inside this one) still counts as valid. */
 private checkInsideAccess(){if(!this.inside)return;
  if(this.inside.guest){
   const pass=this.guestPass;
   if(!pass||pass.ownerUid!==this.inside.ownerUid||!(pass.expires>Date.now())){
    this.toast('Lời mời vào nhà đã hết hạn. Chủ nhà mời lại thì bạn vào tiếp được.');
    this.exitHome(true);}
   return;}
  if(!this.homeAccess(this.inside.homeId).access){
   this.toast('Thuê nhà đã hết hạn. Nội thất được giữ nguyên, gia hạn trong app Nhà đất để vào lại.');
   this.exitHome(true);}}
 // ---- Mời bạn + đồng bộ decor qua progress/notice ----
 private pumpHousingQueue(){const now=performance.now();
  if(this.decorSyncAt&&now>=this.decorSyncAt){this.decorSyncAt=0;
   if(this.invitedGuest)this.sendDecorChunks(this.invitedGuest.homeId);}}
 private encodeItem(it:any){const ki=FURNITURE.findIndex(f=>f.id===it.kind);
  const b36=(n:number,l:number)=>Math.max(0,Math.round(n)).toString(36).padStart(l,'0').slice(-l);
  const rotStep=((Math.round(it.rot/(Math.PI/12))%24)+24)%24;
  return b36(ki,2)+b36(it.color,1)+b36((it.x+15)*10,2)+b36((it.z+15)*10,2)+b36(rotStep,1);}
 private decodeItem(s:string,hd:any){if(!/^[0-9a-z]{8}$/.test(s))return null;
  const def=FURNITURE[parseInt(s.slice(0,2),36)];if(!def)return null;
  const x=parseInt(s.slice(3,5),36)/10-15,z=parseInt(s.slice(5,7),36)/10-15;
  if(Math.abs(x)>hd.w/2||Math.abs(z)>hd.d/2)return null;
  return {uid:'g'+s,kind:def.id,name:def.name,home:hd.id,x,z,
   rot:parseInt(s.slice(7,8),36)*(Math.PI/12),
   color:Math.min(parseInt(s[2],36)||0,def.colors.length-1),owner:''};}
 private sendDecorChunks(homeId:string){const hd=this.homeDef(homeId);if(!hd)return;
  const items=this.ownItems(homeId).slice(0,hd.slots);
  const chunks:string[][]=[];for(let i=0;i<items.length;i+=10)chunks.push(items.slice(i,i+10).map((it:any)=>this.encodeItem(it)));
  if(!chunks.length)chunks.push([]);
  if(this.mode!=='online')return;
  chunks.forEach((items,chunk)=>this.net.sendHousing({kind:'decor',homeIndex:HOMES.indexOf(hd),chunk,chunks:chunks.length,items}));}
 // ---- Persist housing guest state across reconnect / next day ----
 // guestPass (guest side) + invitedGuest (owner side) live in the personal
 // save keyed by room code. Solo/menu clears only the in-memory copy; the
 // persisted copy is restored on rejoin and the owner auto re-invites when
 // the partner reconnects (see applySnapshot). Revoke/decline clears it.
 private syncHousingGuestSave(){
  if(this.mode!=='online')return; // solo/menu must not wipe the stored copy
  const stripPass=(g:any)=>g?{homeId:g.homeId,ownerUid:g.ownerUid,
   ownerName:g.ownerName,y:g.y,fromId:g.fromId||'',expires:g.expires||0,
   decor:Array.isArray(g.decor)?g.decor.slice(0,80):[]}:null;
  const data={roomCode:this.net.code||(this.save as any).housingGuest?.roomCode||'',
   guestPass:stripPass(this.guestPass),
   invitedGuest:this.invitedGuest?{homeId:this.invitedGuest.homeId,
    at:this.invitedGuest.at||Date.now()}:null};
  if(data.guestPass||data.invitedGuest)(this.save as any).housingGuest=data;
  else delete (this.save as any).housingGuest;}
 private restoreHousingGuest(code:string){
  this.housingRestoredFor=code;
  const data=(this.save as any).housingGuest;
  if(!data||data.roomCode!==code)return;
  const gp=data.guestPass;
  if(gp&&this.homeDef(gp.homeId)&&typeof gp.ownerUid==='string'&&gp.ownerUid.length>=6
   &&gp.ownerUid!==this.save.home.uid){
   // Persisted guest decor is untrusted save data: an unknown kind or
   // non-numeric color crashed LUMA housing render (FURNITURE.find()!)
   // and buildFurnitureMesh (colors[NaN].hex) on entering as guest.
   // Re-validate exactly like decodeItem/normalizeHousing do.
   const hd=this.homeDef(gp.homeId)!;
   const decor=(Array.isArray(gp.decor)?gp.decor:[]).flatMap((it:any)=>{
    const def=it&&typeof it==='object'?this.furnDef(String(it.kind||'')):undefined;
    if(!def||!Number.isFinite(it.x)||!Number.isFinite(it.z))return [];
    return [{uid:typeof it.uid==='string'&&it.uid?it.uid.slice(0,24):'g'+def.id,
     kind:def.id,name:def.name,home:hd.id,
     x:THREE.MathUtils.clamp(it.x,-hd.w/2,hd.w/2),
     z:THREE.MathUtils.clamp(it.z,-hd.d/2,hd.d/2),
     rot:Number.isFinite(it.rot)?it.rot:0,
     color:THREE.MathUtils.clamp(Math.floor(Number(it.color)||0),0,def.colors.length-1),
     owner:''}];}).slice(0,hd.slots);
   const ownerName=typeof gp.ownerName==='string'&&gp.ownerName?gp.ownerName.slice(0,24):'Chủ nhà';
   const expires=Number.isFinite(gp.expires)?gp.expires:0;
   const y=Number.isFinite(gp.y)&&gp.y>=40&&gp.y<=79?gp.y:this.instanceY(gp.ownerUid);
   this.guestPass={homeId:hd.id,ownerUid:gp.ownerUid,ownerName,y,
    fromId:typeof gp.fromId==='string'?gp.fromId:'',expires,decor,chunks:{}};
   if(expires>Date.now())
    this.toast(`Quyền vào ${hd.name} của ${ownerName} vẫn còn — tới cửa bấm E để vào.`);
   else this.toast(`Lời mời vào ${hd.name} đã hết hạn. Chủ nhà vào phòng sẽ tự mời lại.`);}
  const ig=data.invitedGuest;
  if(ig&&this.homeDef(ig.homeId)){
   if(this.homeAccess(ig.homeId).access)this.invitedGuest={homeId:ig.homeId,at:ig.at||Date.now()};
   else{this.toast(`Quyền với ${this.homeDef(ig.homeId)!.name} đã hết hạn nên lời mời khách cũ bị hủy.`);
    delete (this.save as any).housingGuest;this.persist();}}}
 invitePartner(homeId:string){const hd=this.homeDef(homeId);if(!hd)return false;
  if(this.mode!=='online'){this.toast('Mời bạn vào nhà cần chơi cùng phòng với đồng đội.');return false;}
  if(!this.homeAccess(homeId).access){this.toast('Bạn chưa có quyền với nhà này nên không mời khách được.');return false;}
  const partner=this.snapshot?.players.find(p=>p.id!==this.net.playerId&&p.connected);
  if(!partner){this.toast('Đồng đội chưa kết nối trong phòng. Gửi link mời phòng trước nhé.');return false;}
  if(!this.net.connected){this.toast('Bạn đang mất kết nối máy chủ — lời mời chưa gửi được. Đợi nối lại rồi mời lại.');return false;}
  // Moving the invitation to another home revokes the old one first:
  // the guest kept a valid pass (and could stay inside) at the old
  // home while decor sync already followed the new home, and a later
  // revoke of the new home no longer evicted them from the old one.
  if(this.invitedGuest&&this.invitedGuest.homeId!==homeId){
   const old=this.homeDef(this.invitedGuest.homeId);
   if(old&&!this.net.sendHousing({kind:'revoke',homeIndex:HOMES.indexOf(old)})){
    this.toast('Chưa thu hồi được lời mời nhà cũ vì kết nối vừa rớt — đợi nối lại rồi mời sang nhà mới nhé.');
    return false;}}
  this.invitedGuest={homeId,at:Date.now()};
  const name=String(this.save.name||'Chủ nhà').replace(/[|§]/g,'').slice(0,18);
  this.reinvitedFor=partner.id+':'+homeId;
  const sent=this.net.sendHousing({kind:'invite',homeIndex:HOMES.indexOf(hd),instanceY:this.instanceY(this.save.home.uid),ownerUid:this.save.home.uid,ownerName:name});
  if(!sent){ // socket died between the connected check and the send:
   // never claim the invite went out. Keep invitedGuest so the
   // reconnect re-invite (applySnapshot) delivers it for real.
   this.reinvitedFor='';this.persist();
   this.toast('Lời mời chưa gửi được vì kết nối vừa rớt. Nối lại xong game sẽ tự mời lại.');
   return false;}
  this.sendDecorChunks(homeId);this.persist();
  this.toast(`Đã mời ${partner.name} vào ${hd.name} kèm bố cục nội thất hiện tại. Bạn ấy cần tới cửa nhà rồi bấm E.`);
  return true;}
 revokeInvite(){if(!this.invitedGuest)return;
  const hd=this.homeDef(this.invitedGuest.homeId)!;
  if(this.mode==='online'){
   // A revoke that never reaches the guest must not read as done: the
   // guest pass stays valid until expiry. Keep invitedGuest (so the
   // owner can revoke again once reconnected) and suppress the
   // auto re-invite for this partner so reconnecting does not refresh
   // the very pass being revoked.
   if(!this.net.connected||!this.net.sendHousing({kind:'revoke',homeIndex:HOMES.indexOf(hd)})){
    const partner=this.snapshot?.players.find(p=>p.id!==this.net.playerId);
    if(partner)this.reinvitedFor=partner.id+':'+hd.id;
    this.toast('Chưa thu hồi được vì đang mất kết nối — khách vẫn vào được tới khi lời mời hết hạn. Nối lại rồi thu hồi lại nhé.');
    return;}}
  this.invitedGuest=null;this.reinvitedFor='';this.persist();this.toast('Đã thu hồi lời mời vào '+hd.name+'.');}
 acceptInvite(){const inv=this.pendingInvite;if(!inv)return false;
  // pendingInvite.at was never checked: accepting hours later minted
  // a fresh 30-minute guest pass from stale decor / possibly-expired
  // rent. Same 30-minute window the pass itself gets.
  if(!Number.isFinite(inv.at)||Date.now()-inv.at>30*60000){
   this.pendingInvite=null;this.persist();
   this.toast('Lời mời vào nhà đã hết hạn — nhờ chủ nhà mời lại nhé.');return false;}
  const hd=this.homeDef(inv.homeId)!;
  this.guestPass={...inv,expires:Date.now()+30*60000,decor:inv.decor||[]};
  this.pendingInvite=null;
  if(this.mode==='online')this.net.sendHousing({kind:'accept',homeIndex:HOMES.indexOf(hd)});
  this.persist();
  const ds=this.doorstep(hd);
  // A manual pin mid-run hijacked the objective marker (updateRun only
  // re-pins when the target changes): park the doorstep as the displaced
  // pin, restored when the run ends, like a shared partner pin.
  if(this.run&&this.waypointSource==='run'){
   this.displacedWaypoint={x:ds.x,z:ds.z,label:hd.name+' của '+inv.ownerName,source:'manual'};
   this.toast(`Đã nhận lời mời vào ${hd.name} của ${inv.ownerName}. Điểm đến cửa nhà sẽ hiện sau việc đang làm.`);}
  else{this.setWaypoint(ds.x,ds.z,hd.name+' của '+inv.ownerName,false);
   this.toast(`Đã nhận lời mời. Tới cửa ${hd.name} (đã đặt điểm đến) rồi bấm E để vào nhà của ${inv.ownerName}.`);}
  return true;}
 declineInvite(){const inv=this.pendingInvite;if(!inv)return;
  this.pendingInvite=null;this.persist();
  const homeIndex=HOMES.findIndex(h=>h.id===inv.homeId);
  if(this.mode==='online'&&homeIndex>=0)this.net.sendHousing({kind:'decline',homeIndex});
  this.toast('Đã từ chối lời mời vào nhà.');}
 private handleHousingData(fromId:string,data:any){
  const hd=HOMES[Number(data?.homeIndex)];if(!hd||!fromId||fromId===this.net.playerId)return;
  if(data.kind==='invite')this.handleHousingSync(`§H|inv|${data.homeIndex}|${Math.round(data.instanceY*10)}|${data.ownerUid}|${fromId}|${String(data.ownerName||'Chủ nhà').replace(/[|§]/g,'')}`);
  else if(data.kind==='decor')this.handleHousingSync(`§H|d|${data.homeIndex}|${data.chunk}|${data.chunks}|${fromId}|${(data.items||[]).join(',')}`);
  else if(data.kind==='accept')this.handleHousingSync(`§H|acc|${data.homeIndex}|${fromId}`);
  else if(data.kind==='decline')this.handleHousingSync(`§H|dec|${data.homeIndex}|${fromId}`);
  else if(data.kind==='leave')this.handleHousingSync(`§H|lv|${data.homeIndex}|${fromId}`);
  else if(data.kind==='revoke')this.handleHousingSync(`§H|rev|${data.homeIndex}|${fromId}`);}
 private handleHousingSync(m:string){const parts=m.split('|');
  const kind=parts[1];const hd=HOMES[Number(parts[2])];if(!hd)return;
  if(kind==='inv'){const y=Number(parts[3])/10,ownerUid=parts[4]||'',fromId=parts[5]||'';
   const ownerName=(parts[6]||'Chủ nhà').slice(0,24);
   if(!fromId||fromId===this.net.playerId||!(y>=40&&y<=79)||ownerUid.length<6)return;
   if(!this.snapshot?.players.some(p=>p.id===fromId))return;
   // Re-invite for a pass we already hold (reconnect/next day): refresh
   // expiry + decor instead of forcing another accept modal.
   if(this.guestPass&&this.guestPass.homeId===hd.id&&this.guestPass.ownerUid===ownerUid){
    this.guestPass={...this.guestPass,ownerName,y,fromId,
     expires:Date.now()+30*60000,chunks:{}};
    this.pendingInvite=null;this.persist();
    this.net.sendHousing({kind:'accept',homeIndex:HOMES.indexOf(hd)});
    this.toast(`Chủ nhà đã mời lại: quyền vào ${hd.name} của ${ownerName} được gia hạn. Tới cửa bấm E để vào.`);
    return;}
   this.pendingInvite={homeId:hd.id,ownerUid,ownerName,y,fromId,at:Date.now(),decor:[],chunks:{}};
   this.toast(`${ownerName} mời bạn vào ${hd.name}. Mở thông báo để nhận/từ chối.`);return;}
  if(kind==='d'){const idx=Number(parts[3]),total=Number(parts[4]),fromId=parts[5]||'';
   if(!fromId||fromId===this.net.playerId||!(total>=1&&total<=8)||!(idx>=0&&idx<total))return;
   const target=(this.pendingInvite&&this.pendingInvite.fromId===fromId&&this.pendingInvite.homeId===hd.id)?this.pendingInvite
    :(this.guestPass&&this.guestPass.fromId===fromId&&this.guestPass.homeId===hd.id)?this.guestPass:null;
   if(!target)return; // chỉ nhận decor từ đúng chủ nhà đã mời mình
   const items=(parts[6]||'').split(',').filter(Boolean)
    .map(s=>this.decodeItem(s,hd)).filter(Boolean).slice(0,10);
   target.chunks=target.chunks||{};target.chunks[idx]=items;
   // Only assemble a set received in one burst: chunks retained from an
   // earlier decor layout must not mix with a newer partial set when a
   // chunk is dropped (rate limit / packet loss) — the guest would see
   // a layout that never existed. The old 15s freshness window still
   // mixed bursts seconds apart (owner decorating while the guest
   // watches: edit, chunk dropped, next edit). The sender emits chunk
   // 0 first in every burst over the ordered socket, so chunk 0 opens
   // a new burst generation and only chunks tagged with it assemble;
   // a stray later chunk whose chunk 0 was dropped belongs to a burst
   // that can never complete and is ignored. A dropped chunk keeps
   // the old decor whole until the next invite/edit re-sends the set.
   if(idx===0){target.burst=(target.burst||0)+1;target.chunkBurst={};}
   else if(target.assembledBurst===(target.burst||0))return;
   target.chunkBurst=target.chunkBurst||{};
   target.chunkBurst[idx]=target.burst||0;
   if(Array.from({length:total},(_,i)=>target.chunkBurst[i])
     .every(b=>b===(target.burst||0))){
    target.assembledBurst=target.burst||0;
    target.decor=Array.from({length:total},(_,i)=>target.chunks[i]||[]).flat().slice(0,hd.slots);
    if(this.inside?.guest&&this.inside.homeId===hd.id){
     this.inside.decor=target.decor;this.buildInterior();}
    if(target===this.guestPass)this.persist();}
   return;}
  if(kind==='acc'||kind==='dec'||kind==='lv'){
   const fromId=parts[3]||'';if(!fromId||fromId===this.net.playerId)return;
   if(!this.invitedGuest||this.invitedGuest.homeId!==hd.id)return;
   const partner=this.snapshot?.players.find(p=>p.id===fromId);
   if(kind==='acc'){this.toast(`${partner?.name||'Đồng đội'} đã nhận lời mời vào ${hd.name}, đang tới cửa nhà.`);
    this.sendDecorChunks(hd.id);}
   else if(kind==='dec'){this.invitedGuest=null;this.reinvitedFor='';this.persist();this.toast(`${partner?.name||'Đồng đội'} đã từ chối lời mời vào ${hd.name}.`);}
   else this.toast(`${partner?.name||'Đồng đội'} đã rời ${hd.name}.`);
   return;}
  if(kind==='rev'){const fromId=parts[3]||'';
   if(this.guestPass&&this.guestPass.fromId===fromId&&this.guestPass.homeId===hd.id){
    // The pass may already point at the owner's NEXT home (accepted
    // while still inside the previous one): a revoke from that owner
    // must still put the guest out of whichever of their homes they
    // are standing in, not only the pass's current homeId.
    const wasInside=this.inside?.guest&&(this.inside.homeId===hd.id
     ||this.inside.ownerUid===this.guestPass.ownerUid);
    this.guestPass=null;
    if(wasInside){this.exitHome(true);} // exitHome lands on the doorstep + snaps camera
    this.persist();this.toast('Chủ nhà đã thu hồi lời mời vào '+hd.name+'.');}
   if(this.pendingInvite&&this.pendingInvite.fromId===fromId)this.pendingInvite=null;
   return;}}
 housingState(){const hd=this.inside?this.homeDef(this.inside.homeId):null;
  const near=this.nearestFurniture();
  return {inside:!!this.inside,homeId:this.inside?.homeId||null,homeName:hd?.name||'',
   guest:!!this.inside?.guest,ownerName:this.inside?.ownerName||'',
   canEdit:!!this.inside&&!this.inside.guest,
   slotsUsed:this.inside?this.inside.decor.length:0,slotsMax:hd?.slots||0,
   placement:this.placement?{kind:this.placement.kind,
    name:this.furnDef(this.placement.kind)?.name||'',valid:this.placement.valid,
    moving:!!this.placement.uid}:null,
   nearest:near?{uid:near.uid,name:near.name}:null,
   pendingInvite:this.pendingInvite?{homeId:this.pendingInvite.homeId,
    homeName:this.homeDef(this.pendingInvite.homeId)?.name||'',
    ownerName:this.pendingInvite.ownerName}:null,
   guestPass:this.guestPass&&this.guestPass.expires>Date.now()
    ?{homeId:this.guestPass.homeId,homeName:this.homeDef(this.guestPass.homeId)?.name||'',
      ownerName:this.guestPass.ownerName}:null,
   invitedGuest:this.invitedGuest?{homeId:this.invitedGuest.homeId,
    homeName:this.homeDef(this.invitedGuest.homeId)?.name||''}:null,
   decor:this.inside?this.inside.decor.map((i:any)=>({uid:i.uid,kind:i.kind,name:i.name,color:i.color})):[]};}

 // ---- Đặt / xoay / di chuyển / bán lại nội thất ----
 private localPos(){const hd=this.homeDef(this.inside!.homeId)!;
  return {x:this.pos.x-hd.x,z:this.pos.z-hd.z};}
 private footprint(def:any,rot:number){const c=Math.abs(Math.cos(rot)),s=Math.abs(Math.sin(rot));
  const oz=def.oz||0; // seat in front of body: centre shifts along facing
  return {hw:(c*def.w+s*def.d)/2,hd:(s*def.w+c*def.d)/2,
   ox:Math.sin(rot)*oz,oz:Math.cos(rot)*oz};}
 private placementValid(kind:string,x:number,z:number,rot:number,ignoreUid:string|null){
  if(!this.inside||this.inside.guest)return false;
  const hd=this.homeDef(this.inside.homeId)!;const def=this.furnDef(kind);if(!def)return false;
  const fp=this.footprint(def,rot);const cx=x+fp.ox,cz=z+fp.oz;
  // Wall items snap 0.14m off the wall with a 0.06m half-depth, so
  // the flat 0.15m margin on every axis made EVERY wall invalid and
  // paintings could never be placed. The thin (wall-normal) axis
  // gets a small margin; the along-wall axis keeps 0.15m.
  const mx=def.wall&&fp.hw<.2?.02:.15,mz=def.wall&&fp.hd<.2?.02:.15;
  if(Math.abs(cx)+fp.hw>hd.w/2-mx||Math.abs(cz)+fp.hd>hd.d/2-mz)return false;
  // vùng cấm: cửa ra vào (nam) + bếp góc tây-bắc
  const zones=[{x0:-1.1,x1:1.1,z0:hd.d/2-1.5,z1:hd.d/2},
   {x0:-hd.w/2,x1:-hd.w/2+1.05,z0:-hd.d/2,z1:Math.min(hd.d/2,-hd.d/2+4.35)}];
  if(def.wall){ // tranh không che cửa ra vào / tường bếp
   if(z>hd.d/2-.3&&Math.abs(x)<1.25)return false;
   if(x<-hd.w/2+.3&&z<-hd.d/2+4.3)return false;
   // No stacking on another wall item (coplanar z-fight at the same
   // snap height); side-by-side on the same wall stays legal.
   for(const it of this.ownItems(hd.id)){if(it.uid===ignoreUid)continue;
    const od=this.furnDef(it.kind);if(!od?.wall)continue;
    const ofp=this.footprint(od,it.rot);
    if(Math.abs(cx-(it.x+ofp.ox))<fp.hw+ofp.hw-.07
     &&Math.abs(cz-(it.z+ofp.oz))<fp.hd+ofp.hd-.07)return false;}
   return true;}
  if(def.flat){ // thảm không chiếm lối đi, nhưng không chồng thảm khác (z-fight cùng cao độ)
   for(const it of this.ownItems(hd.id)){if(it.uid===ignoreUid)continue;
    const od=this.furnDef(it.kind);if(!od?.flat)continue;
    const ofp=this.footprint(od,it.rot);
    if(Math.abs(cx-(it.x+ofp.ox))<fp.hw+ofp.hw-.07
     &&Math.abs(cz-(it.z+ofp.oz))<fp.hd+ofp.hd-.07)return false;}
   return true;}
  if(zones.some(zn=>cx+fp.hw>zn.x0&&cx-fp.hw<zn.x1&&cz+fp.hd>zn.z0&&cz-fp.hd<zn.z1))return false;
  for(const it of this.ownItems(hd.id)){if(it.uid===ignoreUid)continue;
   const od=this.furnDef(it.kind);if(!od||od.flat||od.wall)continue;
   const ofp=this.footprint(od,it.rot);
   if(Math.abs(cx-(it.x+ofp.ox))<fp.hw+ofp.hw-.07
    &&Math.abs(cz-(it.z+ofp.oz))<fp.hd+ofp.hd-.07)return false;}
  return true;}
 private snapPainting(x:number,z:number){const hd=this.homeDef(this.inside!.homeId)!;
  const dists=[{d:Math.abs(z+hd.d/2),x,z:-hd.d/2+.14,rot:0},
   {d:Math.abs(z-hd.d/2),x,z:hd.d/2-.14,rot:Math.PI},
   {d:Math.abs(x+hd.w/2),x:-hd.w/2+.14,z,rot:Math.PI/2},
   {d:Math.abs(x-hd.w/2),x:hd.w/2-.14,z,rot:-Math.PI/2}];
  dists.sort((a,b)=>a.d-b.d);const s=dists[0];
  s.x=THREE.MathUtils.clamp(s.x,-hd.w/2+.8,hd.w/2-.8);
  s.z=THREE.MathUtils.clamp(s.z,-hd.d/2+.8,hd.d/2-.8);return s;}
 startPlacement(kind:string,color=0,uid:string|null=null){
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới trang trí nhà được.');return false;}
  if(!this.inside){this.toast('Vào nhà của bạn trước rồi mới đặt nội thất.');return false;}
  if(this.inside.guest){this.toast('Bạn là khách — chỉ chủ nhà mới sửa được nội thất.');return false;}
  const def=this.furnDef(kind);if(!def)return false;
  const hd=this.homeDef(this.inside.homeId)!;
  if(!uid){
   if(this.level<def.level){this.toast(`Cần cấp ${def.level} để mua ${def.name}.`);return false;}
   if(this.money<def.price){this.toast(`Chưa đủ tiền mua ${def.name}: ${def.price.toLocaleString('vi-VN')} xu.`);return false;}
   if(this.ownItems(hd.id).length>=hd.slots){
    this.toast(`${hd.name} đã đầy ${hd.slots} món. Bán lại món cũ (X) hoặc chuyển nhà lớn hơn.`);return false;}}
  const existing=uid?this.ownItems(hd.id).find((i:any)=>i.uid===uid):null;
  // A move (uid) skips price/slot checks, so it must name a real item
  // of this kind in this home — a stale/phantom uid confirmed as a
  // free "move" of nothing (or of a different item).
  if(uid&&(!existing||existing.kind!==kind)){
   this.toast('Món nội thất này không còn trong nhà.');return false;}
  this.cancelPlacement();
  this.placement={kind,color:existing?existing.color:THREE.MathUtils.clamp(Number.isFinite(color)?Math.floor(color):0,0,def.colors.length-1), // NaN/1.5 colour crashed confirm on def.colors[color].name
   rot:existing?existing.rot:this.yaw,uid,valid:false,
   x:existing?existing.x:0,z:existing?existing.z:0};
  this.buildGhost();this.updateGhost();
  this.toast(uid?`Đang di chuyển ${def.name}: đi tới vị trí mới, R xoay, E đặt xuống, Q hủy.`
   :`Đang đặt ${def.name} (${def.price.toLocaleString('vi-VN')} xu, trừ tiền khi đặt): đi tới vị trí, R xoay, E đặt, Q hủy.`);
  return true;}
 addFurniture(name:string){const def=FURNITURE.find(f=>f.name===name||f.id===name);
  if(!def){this.toast('Không có món nội thất này.');return false;}
  return this.startPlacement(def.id);}
 private buildGhost(){this.clearGhost();if(!this.placement||!this.inside)return;
  const def=this.furnDef(this.placement.kind)!;
  const mesh=this.buildFurnitureMesh(def,this.placement.color);
  mesh.traverse(o=>{const m=o as THREE.Mesh;
   if(m.isMesh){m.castShadow=false;m.receiveShadow=false;
    // Own materials (painting/TV/rug canvas textures) are discarded by
    // the ghost tint swap: dispose them here or every placement of a
    // textured item orphans its texture+material on the GPU. Shared
    // HM-cache materials stay alive for the real interior.
    const prev=m.material as any;
    if(prev?.userData?.own){if(!prev.map?.userData?.shared)prev.map?.dispose?.();if(prev.emissiveMap&&prev.emissiveMap!==prev.map&&!prev.emissiveMap.userData?.shared)prev.emissiveMap.dispose?.();prev.dispose?.();}
    m.material=new THREE.MeshStandardMaterial({color:0x9fd8a8,transparent:true,opacity:.55,depthWrite:false});
    m.material.userData.own=true;}}); // own: clearInterior disposes it if the room rebuilds mid-placement
  const ring=new THREE.Mesh(new THREE.TorusGeometry(Math.max(def.w,def.d)*.62,.035,8,36),
   new THREE.MeshBasicMaterial({color:0x9fd8a8,transparent:true,opacity:.9}));
  (ring.material as THREE.Material).userData.own=true;
  ring.rotation.x=Math.PI/2;ring.position.y=.05;ring.name='ghost-ring';mesh.add(ring);
  this.ghostGroup=mesh;this.interiorGroup?.add(mesh);}
 private clearGhost(){if(this.ghostGroup){this.ghostGroup.parent?.remove(this.ghostGroup);
   // Geometry AND the per-mesh ghost materials (+ring): disposing only
   // geometry leaked one material per furniture part per placement.
   const mats=new Set<any>();
   this.ghostGroup.traverse(o=>{const m=o as THREE.Mesh;m.geometry?.dispose?.();
    if(m.isMesh&&m.material)mats.add(m.material);});
   for(const m of mats){m.map?.dispose?.();m.dispose?.();}
   this.ghostGroup=null;}}
 private updateGhost(){if(!this.placement||!this.inside)return;
  const def=this.furnDef(this.placement.kind)!;const lp=this.localPos();
  let x=lp.x+Math.sin(this.yaw)*2.1,z=lp.z+Math.cos(this.yaw)*2.1,rot=this.placement.rot;
  if(def.wall){const s=this.snapPainting(x,z);x=s.x;z=s.z;rot=s.rot;this.placement.rot=rot;}
  this.placement.x=Math.round(x*20)/20;this.placement.z=Math.round(z*20)/20;
  this.placement.valid=this.placementValid(def.id,this.placement.x,this.placement.z,rot,this.placement.uid);
  if(this.ghostGroup){this.ghostGroup.position.set(this.placement.x,def.wall?1.65:0,this.placement.z);
   this.ghostGroup.rotation.y=rot;
   const col=this.placement.valid?0x9fd8a8:0xe08a7a;
   this.ghostGroup.traverse(o=>{const m=o as THREE.Mesh;
    if(m.isMesh)(m.material as THREE.MeshStandardMaterial).color?.setHex(col);});}}
 rotatePlacement(){if(!this.placement)return;
  this.placement.rot=(this.placement.rot+Math.PI/4)%(Math.PI*2);this.updateGhost();}
 confirmPlacement(){if(!this.placement||!this.inside)return false;
  // Re-validate at confirm, not only at startPlacement: going downed
  // mid-placement (E still routed here), a guest flip, or a room-save
  // merge filling the slots meanwhile must not buy/place anyway.
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới đặt nội thất được.');return false;}
  if(this.inside.guest){this.cancelPlacement();
   this.toast('Bạn là khách — chỉ chủ nhà mới sửa được nội thất.');return false;}
  if(!this.placement.uid
   &&this.ownItems(this.inside.homeId).length>=this.homeDef(this.inside.homeId)!.slots){
   this.cancelPlacement();
   this.toast('Nhà đã đầy chỗ đặt nội thất. Bán lại món cũ (X) rồi đặt tiếp.');return false;}
  this.updateGhost();const p=this.placement;const def=this.furnDef(p.kind)!;
  const hd=this.homeDef(this.inside.homeId)!;
  if(!p.valid){this.toast('Vị trí này vướng cửa/bếp/món khác hoặc sát tường quá. Đi chỗ khác rồi đặt.');return false;}
  if(p.uid){const it=this.ownItems(hd.id).find((i:any)=>i.uid===p.uid);
   if(!it||it.kind!==p.kind){this.cancelPlacement();
    this.toast('Món nội thất này không còn trong nhà.');return false;}
   it.x=p.x;it.z=p.z;it.rot=p.rot;
   this.toast(`Đã di chuyển ${def.name}. Bố cục đã lưu.`);}
  else{if(this.money<def.price){this.toast('Chưa đủ tiền mua '+def.name+'.');return false;}
   this.money-=def.price;
   this.save.home.furniture.push({uid:this.newUid('f'),kind:def.id,name:def.name,home:hd.id,
    x:p.x,z:p.z,rot:p.rot,color:p.color,owner:this.save.name});
   this.toast(`Đã đặt ${def.name} (${def.colors[p.color].name}). Còn ${this.money.toLocaleString('vi-VN')} xu.`);}
  this.placement=null;this.clearGhost();this.persist();
  this.inside.decor=this.ownItems(hd.id);this.buildInterior();
  if(this.invitedGuest?.homeId===hd.id)this.decorSyncAt=performance.now()+900;
  this.audio.pickup();return true;}
 cancelPlacement(){if(!this.placement)return;this.placement=null;this.clearGhost();}
 nearestFurniture(){if(!this.inside)return null;const lp=this.localPos();
  let best:any=null,bd=2.9;
  for(const it of this.inside.decor){const d=Math.hypot(it.x-lp.x,it.z-lp.z);
   if(d<bd){bd=d;best=it;}}
  return best;}
 rotateFurniture(uid?:string){
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới xoay nội thất được.');return false;}
  if(!this.inside||this.inside.guest){
   if(this.inside?.guest)this.toast('Khách không sửa được nội thất của chủ nhà.');return false;}
  const hd=this.homeDef(this.inside.homeId)!;
  const it=uid?this.ownItems(hd.id).find((i:any)=>i.uid===uid):this.nearestFurniture();
  if(!it){this.toast('Đứng gần một món nội thất rồi bấm R để xoay.');return false;}
  const def=this.furnDef(it.kind)!;
  if(def.wall){this.toast('Tranh treo tường: bấm Z để tháo xuống treo chỗ khác.');return false;}
  const old=it.rot;it.rot=(it.rot+Math.PI/4)%(Math.PI*2);
  if(!this.placementValid(it.kind,it.x,it.z,it.rot,it.uid)){
   it.rot=old;this.toast(`Xoay ${def.name} ở đây sẽ vướng. Di chuyển (Z) ra chỗ thoáng hơn.`);return false;}
  this.persist();this.inside.decor=this.ownItems(hd.id);this.buildInterior();
  if(this.invitedGuest?.homeId===hd.id)this.decorSyncAt=performance.now()+900;
  this.toast(`Đã xoay ${def.name}.`);return true;}
 moveFurniture(uid?:string){if(!this.inside||this.inside.guest){
   if(this.inside?.guest)this.toast('Khách không sửa được nội thất của chủ nhà.');return false;}
  const it=uid?this.ownItems(this.inside.homeId).find((i:any)=>i.uid===uid):this.nearestFurniture();
  if(!it){this.toast('Đứng gần một món nội thất rồi bấm Z để di chuyển.');return false;}
  return this.startPlacement(it.kind,it.color,it.uid);}
 deleteFurniture(uid?:string){
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới bán nội thất được.');return false;}
  if(!this.inside||this.inside.guest){
   if(this.inside?.guest)this.toast('Khách không sửa được nội thất của chủ nhà.');return false;}
  const hd=this.homeDef(this.inside.homeId)!;
  const it=uid?this.ownItems(hd.id).find((i:any)=>i.uid===uid):this.nearestFurniture();
  if(!it){this.toast('Đứng gần một món nội thất rồi bấm X để bán lại.');return false;}
  const def=this.furnDef(it.kind)!;const refund=Math.floor(def.price*.4);
  if(this.deleteArm.uid!==it.uid||performance.now()>this.deleteArm.until){
   this.deleteArm={uid:it.uid,until:performance.now()+3500};
   this.toast(`Bấm X lần nữa để bán lại ${def.name} lấy ${refund.toLocaleString('vi-VN')} xu (40% giá mua).`);
   return false;}
  this.deleteArm={uid:'',until:0};
  // Remove exactly the sold item: duplicate uids (corrupt/merged save)
  // made one 40% refund delete every item sharing the uid. A stale
  // decor entry no longer in the save (room-snapshot housing adopted
  // under us) must not pay the 40% refund for an item that is gone.
  const soldIdx=this.save.home.furniture.findIndex((i:any)=>i.uid===it.uid
   &&i.home===hd.id);
  if(soldIdx<0){this.inside.decor=this.ownItems(hd.id);this.buildInterior();
   this.toast('Món nội thất này không còn trong nhà.');return false;}
  this.save.home.furniture.splice(soldIdx,1);
  this.money=Math.min(100_000_000,this.money+refund);this.persist();this.inside.decor=this.ownItems(hd.id);this.buildInterior();
  if(this.invitedGuest?.homeId===hd.id)this.decorSyncAt=performance.now()+900;
  this.toast(`Đã bán lại ${def.name}, nhận ${refund.toLocaleString('vi-VN')} xu.`);return true;}
 // ---- Vật liệu / khối dựng hình dùng chung ----
 private HM(hex:string,rough=.82,metal=0,emissive=0){const key=hex+rough+metal+emissive;
  let m=this.matCache.get(key);
  if(!m){m=new THREE.MeshStandardMaterial({color:hex,roughness:rough,metalness:metal});
   if(emissive){m.emissive=new THREE.Color(hex);m.emissiveIntensity=emissive;}
   this.matCache.set(key,m);}
  return m;}
 private mesh(geo:THREE.BufferGeometry,mat:THREE.Material,x=0,y=0,z=0,ry=0,rx=0,rz=0){
  const m=new THREE.Mesh(geo,mat);m.position.set(x,y,z);m.rotation.set(rx,ry,rz);
  m.castShadow=true;m.receiveShadow=true;return m;}
 private RB(w:number,h:number,d:number,r:number,mat:THREE.Material,x=0,y=0,z=0,ry=0,rx=0,rz=0){
  return this.mesh(new RoundedBoxGeometry(w,h,d,3,Math.min(r,Math.min(w,h,d)/2.01)),mat,x,y,z,ry,rx,rz);}
 private BX(w:number,h:number,d:number,mat:THREE.Material,x=0,y=0,z=0,ry=0,rx=0,rz=0){
  return this.mesh(new THREE.BoxGeometry(w,h,d),mat,x,y,z,ry,rx,rz);}
 private CY(rt:number,rb:number,h:number,mat:THREE.Material,x=0,y=0,z=0,seg=14,rx=0,rz=0){
  return this.mesh(new THREE.CylinderGeometry(rt,rb,h,seg),mat,x,y,z,0,rx,rz);}
 private SP(r:number,mat:THREE.Material,x=0,y=0,z=0,sx=1,sy=1,sz=1){
  const m=this.mesh(new THREE.SphereGeometry(r,18,14),mat,x,y,z);m.scale.set(sx,sy,sz);return m;}
 // Interior/sign canvas textures are pure functions of a small key
 // (palette/colour/style): cache them so buildInterior — which runs
 // on every furniture rotate/confirm/delete — stops redrawing and
 // re-uploading the floor/sky/painting/rug/TV/PC/sign textures each
 // time on weak machines. Cached textures are tagged shared so the
 // interior/ghost dispose paths never free them under the cache.
 private texCache=new Map<string,THREE.Texture>();
 private canvasTex(w:number,h:number,draw:(c:CanvasRenderingContext2D)=>void,key?:string){
  if(key){const hit=this.texCache.get(key);if(hit)return hit;}
  const cv=document.createElement('canvas');cv.width=w;cv.height=h;
  draw(cv.getContext('2d')!);
  const t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;
  if(key){t.userData.shared=true;this.texCache.set(key,t);}
  return t;}
 private signTex(text:string,bg:string,fg='#f2e8d5'){return this.canvasTex(512,112,c=>{
   c.fillStyle=bg;c.fillRect(0,0,512,112);
   c.strokeStyle='rgba(242,232,213,.55)';c.lineWidth=4;c.strokeRect(9,9,494,94);
   c.fillStyle=fg;c.textAlign='center';c.textBaseline='middle';
   // Measured shrink, never maxWidth squeeze: long house names
   // ("NHÀ VEN BIỂN VỊNH LAM") used to be horizontally crushed, tone
   // marks and all. Same fit rule as city drawSign.
   const label=text.toUpperCase();let size=44;
   c.font=`700 ${size}px system-ui,sans-serif`;
   while(size>20&&c.measureText(label).width>462){size-=2;
    c.font=`700 ${size}px system-ui,sans-serif`;}
   c.fillText(label,256,58);},'sign|'+text+'|'+bg+'|'+fg);}
 // Cửa nhà ngoài thế giới: hiên, cột, cửa gỗ, mái che, biển tên, đèn lồng,
 // chậu cây — mỗi nhà một palette. Đèn trên cửa sáng khi bạn có quyền vào
 // hoặc đang được mời.
 buildHomeDoors(){for(const hd of HOMES){const g=new THREE.Group();
   const gy=groundHeight(hd.x,hd.z);g.position.set(hd.x,gy,hd.z);
   const P=hd.palette;
   const step=this.BX(3.4,.22,1.7,this.HM('#8a8578',.92),0,.11,1.15);g.add(step);
   g.add(this.BX(3.0,.2,1.3,this.HM('#9a9484',.92),0,.3,.95));
   g.add(this.BX(3.6,3.5,.28,this.HM(P.wall,.9),0,1.95,-.1));
   for(const sx of[-1,1])g.add(this.BX(.26,3.5,1.9,this.HM(P.wall,.92),sx*1.72,1.95,-1.0));
   g.add(this.BX(3.7,.24,2.1,this.HM(P.accent,.75),0,3.78,-.95));
   g.add(this.BX(3.85,.32,.4,this.HM(P.trim,.8),0,3.82,-.1));
   for(const sx of[-1,1]){g.add(this.CY(.13,.16,3.3,this.HM(P.trim,.75),sx*1.62,1.85,.55,10));
    g.add(this.BX(.42,.3,.42,this.HM(P.trim,.8),sx*1.62,.32,.55));
    g.add(this.BX(.42,.26,.42,this.HM(P.trim,.8),sx*1.62,3.42,.55));}
   const roof=this.BX(4.1,.14,1.9,this.HM(P.accent,.7),0,3.62,.55,0,.32);g.add(roof);
   g.add(this.BX(4.1,.3,.08,this.HM(P.accent,.7),0,3.32,1.42));
   // khung + cánh cửa có ô kính và tay nắm
   g.add(this.BX(1.34,2.62,.16,this.HM(P.trim,.75),0,1.62,.08));
   g.add(this.RB(1.14,2.44,.12,.03,this.HM(P.door,.62),0,1.56,.16));
   for(const py of[.75,1.35])g.add(this.BX(.86,.5,.04,this.HM(P.door,.55),0,py,.23));
   const glass=this.BX(.7,.62,.04,this.HM('#ffd9a0',.25,0,.55),0,2.18,.23);g.add(glass);
   g.add(this.BX(.74,.06,.05,this.HM(P.trim,.6,.3),0,2.18,.25));
   g.add(this.BX(.06,.66,.05,this.HM(P.trim,.6,.3),0,2.18,.25));
   g.add(this.SP(.055,this.HM('#c9a45e',.35,.8),.42,1.5,.27));
   g.add(this.CY(.025,.025,.22,this.HM('#c9a45e',.35,.8),.42,1.5,.2,8,Math.PI/2));
   const sign=new THREE.Mesh(new THREE.PlaneGeometry(2.5,.55),
    new THREE.MeshStandardMaterial({map:this.signTex(hd.name,P.accent),roughness:.7}));
   sign.position.set(0,3.02,.3);g.add(sign);
   const glowMat=new THREE.MeshStandardMaterial({color:'#ffd9a0',emissive:new THREE.Color('#ffb35c'),
    emissiveIntensity:.25,roughness:.4});
   this.doorGlow.set(hd.id,glowMat);
   for(const sx of[-1,1]){
    g.add(this.CY(.02,.02,.4,this.HM('#3a3a3a',.6,.5),sx*1.62,3.15,1.05,6));
    const lamp=this.SP(.15,glowMat,sx*1.62,2.88,1.05,1,1.18,1);lamp.castShadow=false;g.add(lamp);
    g.add(this.mesh(new THREE.ConeGeometry(.2,.16,10),this.HM(P.accent,.6),sx*1.62,3.08,1.05));
    // chậu cây hai bên hiên
    g.add(this.CY(.3,.22,.5,this.HM('#9a5a44',.9),sx*1.85,.55,1.15,12));
    g.add(this.SP(.42,this.HM('#4d6b45',.95),sx*1.85,1.1,1.15,1,.82,1));
    g.add(this.SP(.3,this.HM('#5a7d50',.95),sx*1.7,1.32,1.02,1,.8,1));}
   const mat1=this.BX(1.5,.04,.8,this.HM(P.accent,.95),0,.42,1.05);mat1.castShadow=false;g.add(mat1);
   // Shadow trim (r5): mesh() defaults every porch prop to caster, so a
   // door inside the shadow frustum paid ~35 shadow draws (caps, door
   // panels, handle, pots) for sub-texel shadows at Low map resolution.
   // Wall/roof/columns/door leaf carry the silhouette shadow.
   g.traverse(o=>{const m=o as THREE.Mesh;if(!m.isMesh||!m.castShadow)return;
    m.geometry.computeBoundingBox();const bb=m.geometry.boundingBox!;
    const md=Math.max(bb.max.x-bb.min.x,bb.max.y-bb.min.y,bb.max.z-bb.min.z)
      *Math.max(m.scale.x,m.scale.y,m.scale.z);
    if(md<.9)m.castShadow=false;});
   // Static porch: freeze matrices so updateMatrixWorld skips ~35
   // composes per door per frame (glow is material-only animation).
   g.traverse(o=>{o.matrixAutoUpdate=false;o.updateMatrix();});
   this.doorGroups.push({g,x:hd.x,z:hd.z});this.housingGroup.add(g);}
  this.refreshDoorGlow();}
 refreshDoorGlow(){for(const hd of HOMES){const m=this.doorGlow.get(hd.id);if(!m)continue;
   const invited=this.guestPass?.homeId===hd.id&&this.guestPass.expires>Date.now();
   m.emissiveIntensity=this.homeAccess(hd.id).access?1.15:invited?1.5:.22;}}
 private clearInterior(){if(this.interiorGroup){
   this.interiorGroup.traverse(o=>{const m=o as THREE.Mesh;
    m.geometry?.dispose?.();
    const mat=m.material as any;
    if(mat?.userData?.own){if(!mat.map?.userData?.shared)mat.map?.dispose?.();if(mat.emissiveMap&&mat.emissiveMap!==mat.map&&!mat.emissiveMap.userData?.shared)mat.emissiveMap.dispose?.();mat.dispose?.();}});
   this.housingGroup.remove(this.interiorGroup);this.interiorGroup=null;}
  this.ghostGroup=null;this.housingAnim=[];}

 // Nội thất instance: sàn gỗ, tường ốp chân, cửa sổ kính sáng + rèm, bếp
 // góc, cửa ra vào, đèn trần. Tường/sàn/trần là mặt phẳng một phía hướng vào
 // trong nên từ ngoài trời không thấy hộp nhà lơ lửng; group chỉ hiện khi
 // người chơi đang ở trong nhà đó.
 buildInterior(){this.clearInterior();if(!this.inside)return;
  const hd=this.homeDef(this.inside.homeId)!;const P=hd.palette;
  const g=new THREE.Group();g.position.set(hd.x,this.inside.y,hd.z);
  const W=hd.w,D=hd.d,H=3.5;
  const own=(mat:THREE.Material)=>{mat.userData.own=true;return mat;};
  const plane=(w:number,h:number,mat:THREE.Material,x:number,y:number,z:number,ry=0,rx=0)=>{
   const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),mat);
   m.position.set(x,y,z);m.rotation.set(rx,ry,0);m.receiveShadow=true;g.add(m);return m;};
  // sàn gỗ ván
  const floorTex=this.canvasTex(512,512,c=>{c.fillStyle=P.floor;c.fillRect(0,0,512,512);
   for(let i=0;i<8;i++){const y=i*64;
    c.fillStyle=i%2?'rgba(255,240,210,.07)':'rgba(40,25,15,.09)';c.fillRect(0,y,512,64);
    c.fillStyle='rgba(30,20,12,.5)';c.fillRect(0,y,512,3);
    c.fillRect(((i*197)%512),y,3,64);
    for(let k=0;k<26;k++){c.fillStyle=`rgba(60,40,22,${.05+((k*37)%10)/90})`;
     c.fillRect((k*83+i*31)%512,y+8+((k*53)%48),38,2);}}},'floor|'+P.floor);
  floorTex.wrapS=floorTex.wrapT=THREE.RepeatWrapping;floorTex.repeat.set(W/3.2,D/3.2);
  plane(W,D,own(new THREE.MeshStandardMaterial({map:floorTex,roughness:.72})),0,0,0,0,-Math.PI/2);
  plane(W,D,this.HM('#e8e0d0',.95),0,H,0,0,Math.PI/2);
  for(let i=-1;i<=1;i++)g.add(this.BX(W,.18,.24,this.HM(P.floor,.8),0,H-.1,i*D/3.4));
  const wallMat=this.HM(P.wall,.94),lowMat=this.HM(P.wallLow,.9);
  const wall=(w:number,x:number,z:number,ry:number)=>{
   plane(w,H,wallMat,x,H/2,z,ry);
   const low=plane(w,1.05,lowMat,x,.525,z,ry);
   low.position.x+=Math.sin(ry)*.02;low.position.z+=Math.cos(ry)*.02;
   const rail=this.BX(w,.07,.05,this.HM(P.trim,.75),x,1.08,z,ry);
   rail.position.x+=Math.sin(ry)*.04;rail.position.z+=Math.cos(ry)*.04;g.add(rail);
   const base=this.BX(w,.14,.05,this.HM(P.trim,.8),x,.07,z,ry);
   base.position.x+=Math.sin(ry)*.04;base.position.z+=Math.cos(ry)*.04;g.add(base);};
  wall(W,0,-D/2,0);wall(W,0,D/2,Math.PI);
  wall(D,-W/2,0,Math.PI/2);wall(D,W/2,0,-Math.PI/2);
  // cửa sổ: khung, kính sáng theo phong cách nhà, song, bệ, rèm hai bên
  const skyTex=this.canvasTex(256,256,c=>{
   const grad=c.createLinearGradient(0,0,0,256);
   const stops=hd.style==='beach'||hd.style==='villa'
    ?['#7fb6c9','#cfe4e2','#f2d8a8']:hd.style==='garden'
    ?['#9fc4a8','#e4ecc8','#f2e2b0']:hd.style==='oldtown'
    ?['#c9a878','#ecd9b8','#e8b888']:['#8fb4c9','#d8e4e8','#f2dcae'];
   grad.addColorStop(0,stops[0]);grad.addColorStop(.62,stops[1]);grad.addColorStop(1,stops[2]);
   c.fillStyle=grad;c.fillRect(0,0,256,256);
   c.fillStyle='rgba(255,244,200,.95)';c.beginPath();c.arc(186,66,26,0,7);c.fill();
   c.fillStyle='rgba(90,110,100,.55)';
   c.beginPath();c.moveTo(0,256);c.lineTo(70,168);c.lineTo(150,226);c.lineTo(210,182);c.lineTo(256,220);c.lineTo(256,256);c.fill();
   if(hd.style==='beach'||hd.style==='villa'){c.fillStyle='rgba(46,107,122,.65)';c.fillRect(0,206,256,50);
    c.strokeStyle='rgba(255,255,255,.7)';c.lineWidth=3;
    for(let i=0;i<4;i++){c.beginPath();c.moveTo(8,218+i*10);c.lineTo(248,214+i*10);c.stroke();}}},'sky|'+hd.style);
  const windowUnit=(x:number,z:number,ry:number,w=1.7)=>{
   const u=new THREE.Group();u.position.set(x,0,z);u.rotation.y=ry;
   const frame=this.HM(P.trim,.7);
   u.add(this.BX(w+.16,.12,.1,frame,0,2.78,.05));
   u.add(this.BX(w+.24,.1,.2,frame,0,.98,.08));
   for(const sx of[-1,1])u.add(this.BX(.12,1.86,.1,frame,sx*(w/2+.02),1.88,.05));
   const pane=new THREE.Mesh(new THREE.PlaneGeometry(w,1.72),
    own(new THREE.MeshStandardMaterial({map:skyTex,emissive:new THREE.Color('#ffffff'),
     emissiveMap:skyTex,emissiveIntensity:.55,roughness:.4})));
   pane.position.set(0,1.88,.03);u.add(pane);
   u.add(this.BX(.05,1.72,.06,frame,0,1.88,.07));
   u.add(this.BX(w,.05,.06,frame,0,1.88,.07));
   const rod=this.CY(.025,.025,w+.7,this.HM('#8a7a5a',.4,.6),0,2.94,.16,8,0,Math.PI/2);u.add(rod);
   for(const sx of[-1,1]){
    for(let i=0;i<4;i++)u.add(this.CY(.075,.09,1.95,this.HM(P.accent,.95),
     sx*(w/2+.16)+ (i-1.5)*.09,1.92,.15,8));
    u.add(this.SP(.05,this.HM('#c9a45e',.35,.8),sx*(w/2+.38),2.94,.16));}
   g.add(u);};
  const nWin=W>=12?3:2;
  for(let i=0;i<nWin;i++)windowUnit((i-(nWin-1)/2)*(W/(nWin+.4)),-D/2,0,W>=13?2.1:1.7);
  windowUnit(W/2,0,-Math.PI/2,1.5);
  if(W>=11)windowUnit(-W/2,D/4,Math.PI/2,1.4);
  // bếp góc tây-bắc: tủ dưới, mặt đá, bồn rửa + vòi, bếp từ, tủ lạnh, kệ gia vị
  const kitchen=new THREE.Group();kitchen.position.set(-W/2+.48,0,-D/2+2.55);kitchen.rotation.y=Math.PI/2;
  const cab=this.HM(P.accent,.72),counter=this.HM('#d8d2c4',.35);
  kitchen.add(this.RB(3.4,.86,.88,.03,cab,0,.45,0));
  kitchen.add(this.BX(3.55,.07,.96,counter,0,.92,0));
  for(let i=0;i<4;i++){kitchen.add(this.BX(.72,.62,.03,this.HM(P.accent,.6),-1.28+i*.85,.44,.46));
   kitchen.add(this.CY(.018,.018,.3,this.HM('#c9a45e',.35,.8),-1.28+i*.85,.68,.5,6,0,Math.PI/2));}
  kitchen.add(this.BX(.78,.05,.52,this.HM('#6f7578',.35,.7),-.85,.95,.02));
  kitchen.add(this.BX(.66,.16,.42,this.HM('#4a5157',.4,.6),-.85,.9,.02));
  kitchen.add(this.CY(.03,.035,.34,this.HM('#b9c0c4',.3,.85),-.85,1.12,-.3,8));
  kitchen.add(this.mesh(new THREE.TorusGeometry(.17,.028,8,16,Math.PI),this.HM('#b9c0c4',.3,.85),-.85,1.28,-.14,0,0,0));
  kitchen.add(this.BX(.72,.03,.56,this.HM('#22262a',.3,.3),.75,.96,0));
  for(const [dx,dz,r] of [[-.17,-.13,.13],[.18,-.13,.1],[-.17,.15,.1],[.18,.15,.14]] as const)
   kitchen.add(this.CY(r,r,.015,this.HM('#3a4046',.4,.4),.75+dx,.98,dz,18));
  kitchen.add(this.CY(.11,.14,.2,this.HM('#9aa0a3',.3,.85),.58,1.08,-.13,14));
  kitchen.add(this.BX(2.6,.06,.34,this.HM(P.floor,.75),-.2,2.05,-.24));
  for(let i=0;i<6;i++)kitchen.add(this.CY(.055,.055,.16+((i*29)%3)*.05,
   this.HM(['#c9a45e','#a85a4c','#5d7d5a','#e8e3d8','#7a5638','#315d7d'][i],.55),-1.3+i*.42,2.18,-.24,10));
  kitchen.add(this.RB(.92,1.9,.8,.05,this.HM('#cfd6d8',.35,.45),2.05,.95,-.02));
  kitchen.add(this.BX(.03,.7,.04,this.HM('#8a9296',.35,.8),1.66,1.25,.4));
  kitchen.add(this.BX(.86,.03,.03,this.HM('#8a9296',.4,.7),2.05,1.32,.39));
  g.add(kitchen);
  // cửa ra vào phía nam + thảm chùi chân + móc treo + kệ giày
  const door=new THREE.Group();door.position.set(0,0,D/2);door.rotation.y=Math.PI;
  door.add(this.BX(1.34,2.62,.14,this.HM(P.trim,.75),0,1.34,.05));
  door.add(this.RB(1.14,2.44,.1,.03,this.HM(P.door,.62),0,1.26,.12));
  door.add(this.BX(.8,.9,.04,this.HM(P.door,.55),0,1.78,.18));
  door.add(this.BX(.8,.7,.04,this.HM(P.door,.55),0,.62,.18));
  door.add(this.SP(.055,this.HM('#c9a45e',.35,.8),.42,1.25,.22));
  const exitSign=new THREE.Mesh(new THREE.PlaneGeometry(1.5,.34),
   own(new THREE.MeshStandardMaterial({map:this.signTex('Ra ngoài · E',P.accent),roughness:.7})));
  exitSign.position.set(0,2.86,.14);door.add(exitSign);g.add(door);
  const mat2=this.BX(1.6,.035,.9,this.HM(P.accent,.97),0,.02,D/2-.75);mat2.castShadow=false;g.add(mat2);
  for(let i=0;i<4;i++){g.add(this.SP(.045,this.HM('#c9a45e',.35,.8),1.5+i*.34,1.72,D/2-.1));
   if(i<2)g.add(this.RB(.3,.62,.12,.05,this.HM(['#a85a4c','#315d7d'][i],.9),1.5+i*.68,1.32,D/2-.16));}
  const shoeRack=new THREE.Group();shoeRack.position.set(-1.85,0,D/2-.32);
  for(const sy of[.16,.48])shoeRack.add(this.BX(1.1,.05,.34,this.HM(P.floor,.8),0,sy,0));
  for(const sx of[-.5,.5])shoeRack.add(this.BX(.05,.62,.34,this.HM(P.floor,.8),sx,.31,0));
  for(let i=0;i<3;i++)for(const sx of[-.09,.09])
   shoeRack.add(this.RB(.15,.1,.3,.04,this.HM(['#e8e3d8','#a85a4c','#2d3438'][i],.7),-.34+i*.34,.24+(i%2)*.32,sx*.4));
  g.add(shoeRack);
  // đèn trần + ánh sáng ấm trong nhà
  for(const lx of[-W/4,W/4]){
   g.add(this.CY(.02,.02,.62,this.HM('#3a3a3a',.6,.5),lx,H-.31,0,6));
   const shade=this.mesh(new THREE.ConeGeometry(.42,.36,18,1,true),
    new THREE.MeshStandardMaterial({color:P.accent,roughness:.6,side:THREE.DoubleSide}),lx,H-.72,0);
   shade.material.userData.own=true;g.add(shade);
   const bulb=this.SP(.09,this.HM('#ffd9a0',.3,0,1.4),lx,H-.86,0);bulb.castShadow=false;g.add(bulb);
   const light=new THREE.PointLight(0xffd9a8,14,13,1.7);light.position.set(lx,H-.95,0);g.add(light);}
  const kitchenLight=new THREE.PointLight(0xffe2b8,6,7,1.8);
  kitchenLight.position.set(-W/2+1.4,2.5,-D/2+2);g.add(kitchenLight);
  // nội thất đã đặt (của chủ hoặc decor khách được đồng bộ)
  const items=this.placement?.uid
   ?this.inside.decor.filter((i:any)=>i.uid!==this.placement!.uid):this.inside.decor;
  for(const it of items.slice(0,80)){const def=this.furnDef(it.kind);if(!def)continue;
   const mesh=this.buildFurnitureMesh(def,it.color);
   mesh.position.set(it.x,def.wall?1.65:0,it.z);mesh.rotation.y=it.rot;
   g.add(mesh);}
  this.interiorGroup=g;this.housingGroup.add(g);
  if(this.placement)this.buildGhost();}

 // Mesh từng món nội thất: dựng procedural nhiều chi tiết (bo góc, chân tiện,
 // gối, sách, cá bơi...) theo màu variant đã chọn. Mặt trước hướng +z.
 buildFurnitureMesh(def:any,colorIdx:number){const g=new THREE.Group();
  const main=def.colors[THREE.MathUtils.clamp(colorIdx,0,def.colors.length-1)].hex;
  const M=(hex:string,r=.85,m=0,e=0)=>this.HM(hex,r,m,e);
  const wood=M('#7a5638',.72),darkWood=M('#4c3826',.75),metal=M('#8a9296',.35,.8);
  const bookCols=['#a85a4c','#315d7d','#5d7d5a','#d3b26a','#7a6284','#e8e3d8','#8a4632'];
  const books=(x:number,y:number,z:number,n:number,ry=0)=>{let cx=x;
   for(let i=0;i<n;i++){const bw=.045+((i*37)%3)*.014,bh=.24+((i*53)%4)*.035;
    g.add(this.BX(bw,bh,.17,M(bookCols[(i+((x*10)|0))%bookCols.length],.8),cx+bw/2,y+bh/2,z,ry,i===n-1?.12:0));
    cx+=bw+.006;}};
  switch(def.id){
  case 'sofa':{const fab=M(main,.96),fab2=M(main,.92);
   g.add(this.RB(2.3,.42,1.0,.09,fab,0,.42,0));
   g.add(this.RB(2.3,.72,.26,.1,fab,0,.86,-.4,0,-.1));
   for(const sx of[-1,1])g.add(this.RB(.3,.34,1.02,.11,fab,sx*1.02,.72,0));
   for(const sx of[-.48,.48]){g.add(this.RB(.88,.2,.72,.08,fab2,sx,.66,.08));
    g.add(this.RB(.84,.5,.18,.09,fab2,sx,.92,-.24,0,-.16));}
   g.add(this.RB(.42,.42,.14,.09,M('#e8c98a',.95),-.72,.82,.18,.3,-.15));
   g.add(this.RB(.42,.42,.14,.09,M('#a85a4c',.95),.74,.82,.18,-.25,-.15));
   g.add(this.RB(.55,.06,.85,.03,M('#e8e3d8',.97),1.02,.92,.05,0,0,.06));
   for(const sx of[-1,1])for(const sz of[-1,1])
    g.add(this.CY(.03,.045,.22,darkWood,sx*1.0,.11,sz*.4,8));
   break;}
  case 'bed':{const cloth=M(main,.96);
   g.add(this.RB(1.7,.3,2.3,.05,wood,0,.28,0));
   g.add(this.RB(1.7,1.05,.14,.05,wood,0,.82,-1.1));
   for(const sx of[-1,1]){g.add(this.CY(.05,.05,1.25,darkWood,sx*.8,.62,-1.1,10));
    g.add(this.SP(.075,darkWood,sx*.8,1.3,-1.1));}
   g.add(this.RB(1.58,.26,2.14,.09,M('#f2eee4',.97),0,.55,.02));
   g.add(this.RB(1.62,.14,1.35,.07,cloth,0,.66,.42));
   g.add(this.RB(1.62,.07,.34,.03,M('#ffffff',.97),0,.72,-.18));
   for(const sx of[-.4,.4])g.add(this.RB(.62,.16,.4,.08,M('#ffffff',.97),sx,.72,-.82,0,-.18));
   g.add(this.RB(.5,.12,.34,.06,M('#e8c98a',.95),0,.74,-.45,.15));
   for(const sx of[-1,1])for(const sz of[-1,1])
    g.add(this.CY(.035,.05,.16,darkWood,sx*.76,.08,sz*1.05,8));
   break;}
  case 'table':{const top=M(main,.6);
   g.add(this.RB(1.5,.09,.9,.03,top,0,.74,0));
   g.add(this.BX(1.3,.1,.7,darkWood,0,.64,0));
   for(const sx of[-1,1])for(const sz of[-1,1]){
    g.add(this.CY(.035,.055,.7,darkWood,sx*.64,.35,sz*.34,10));
    g.add(this.SP(.055,darkWood,sx*.64,.42,sz*.34));}
   g.add(this.CY(.07,.1,.24,M('#7fa8b8',.35),-.3,.91,0,12));
   for(let i=0;i<5;i++){const a=i/5*Math.PI*2;
    g.add(this.CY(.012,.012,.3,M('#4d6b45',.9),-.3+Math.cos(a)*.06,1.12,Math.sin(a)*.06,5,Math.sin(a)*.5,Math.cos(a)*.5));
    g.add(this.SP(.055,M(['#d98a9a','#e8c98a','#c96a5a'][i%3],.85),-.3+Math.cos(a)*.13,1.28,Math.sin(a)*.13));}
   g.add(this.BX(.34,.045,.25,M('#315d7d',.8),.34,.81,.08,.3));
   g.add(this.BX(.3,.04,.22,M('#e8e3d8',.85),.34,.85,.08,.18));
   g.add(this.CY(.05,.04,.09,M('#a85a4c',.6),.55,.83,-.22,12));
   break;}
  case 'chair':{const fab=M(main,.94);
   g.add(this.RB(.55,.1,.52,.05,fab,0,.47,0));
   g.add(this.RB(.52,.62,.1,.06,fab,0,.88,-.24,0,-.1));
   g.add(this.RB(.4,.3,.06,.05,M('#f2eee4',.95),0,.86,-.18,0,-.1));
   for(const sx of[-1,1])for(const sz of[-1,1])
    g.add(this.CY(.024,.034,.47,darkWood,sx*.22,.235,sz*.2,8,sz*.06,sx*.06));
   break;}
  case 'lamp':{
   g.add(this.CY(.17,.2,.05,M('#3a3f44',.45,.6),0,.025,0,16));
   g.add(this.CY(.022,.022,1.42,M('#3a3f44',.4,.65),0,.76,0,8));
   const shade=this.mesh(new THREE.CylinderGeometry(.17,.25,.36,18,1,true),
    new THREE.MeshStandardMaterial({color:main,roughness:.85,side:THREE.DoubleSide,
     emissive:new THREE.Color(main),emissiveIntensity:.38}),0,1.58,0);
   shade.material.userData.own=true;g.add(shade);
   const bulb=this.SP(.06,M('#ffd9a0',.3,0,1.5),0,1.5,0);bulb.castShadow=false;g.add(bulb);
   g.add(this.CY(.012,.012,.2,metal,.14,1.32,0,6));
   g.add(this.SP(.028,M('#c9a45e',.35,.8),.14,1.2,0));
   break;}
  case 'painting':{const tex=this.canvasTex(384,256,c=>{
     const grad=c.createLinearGradient(0,0,0,256);
     grad.addColorStop(0,'#f2e2c4');grad.addColorStop(.55,main);grad.addColorStop(1,'#3a4a42');
     c.fillStyle=grad;c.fillRect(0,0,384,256);
     c.fillStyle='rgba(255,240,200,.95)';c.beginPath();c.arc(292,64,30,0,7);c.fill();
     c.fillStyle='rgba(58,74,66,.8)';
     c.beginPath();c.moveTo(0,256);c.lineTo(90,130);c.lineTo(180,205);c.lineTo(260,140);c.lineTo(384,215);c.lineTo(384,256);c.fill();
     c.fillStyle='rgba(38,52,46,.9)';
     c.beginPath();c.moveTo(0,256);c.lineTo(130,185);c.lineTo(250,235);c.lineTo(384,190);c.lineTo(384,256);c.fill();
     c.strokeStyle='rgba(40,40,40,.75)';c.lineWidth=3;
     for(const [bx,by] of [[70,58],[112,44],[150,66]] as const){
      c.beginPath();c.arc(bx-11,by,11,3.4,5.9);c.stroke();
      c.beginPath();c.arc(bx+11,by,11,3.4,5.9);c.stroke();}},'painting|'+main);
   const frame=M('#5d4630',.6);
   g.add(this.BX(1.34,.07,.07,frame,0,.46,0));g.add(this.BX(1.34,.07,.07,frame,0,-.46,0));
   for(const sx of[-1,1])g.add(this.BX(.07,.98,.07,frame,sx*.635,0,0));
   g.add(this.BX(1.22,.86,.03,M('#f2eee4',.9),0,0,-.01));
   const art=new THREE.Mesh(new THREE.PlaneGeometry(1.1,.74),
    new THREE.MeshStandardMaterial({map:tex,roughness:.85}));
   art.material.userData.own=true;art.position.z=.012;g.add(art);
   break;}
  case 'plant':{
   g.add(this.CY(.27,.2,.46,M(main,.85),0,.23,0,16));
   g.add(this.mesh(new THREE.TorusGeometry(.27,.035,8,20),M(main,.8),0,.47,0,0,Math.PI/2));
   g.add(this.CY(.24,.24,.05,M('#3a2c20',.98),0,.46,0,16));
   g.add(this.CY(.03,.05,.55,M('#5d4630',.9),0,.72,0,8,0,.08));
   const greens=['#4d6b45','#5a7d50','#3f5d3c','#6b8a58'];
   const leaf=(x:number,y:number,z:number,s:number,i:number)=>{
    const m=this.SP(.3,M(greens[i%4],.96),x,y,z,s,s*.78,s);g.add(m);
    this.housingAnim.push({o:m,kind:'sway',phase:i*1.3,base:x});};
   leaf(0,1.18,0,1.15,0);leaf(-.26,1.0,.1,.8,1);leaf(.27,1.04,-.06,.85,2);
   leaf(.08,1.42,.12,.75,3);leaf(-.12,1.36,-.16,.7,4);
   for(let i=0;i<6;i++){const a=i/6*Math.PI*2;
    g.add(this.mesh(new THREE.ConeGeometry(.07,.42,7),M(greens[i%4],.95),
     Math.cos(a)*.3,1.02,Math.sin(a)*.3,0,Math.cos(a)*.7,Math.sin(a)*.7));}
   break;}
  case 'shelf':{const body=M(main,.72);
   for(const sx of[-1,1])g.add(this.BX(.06,1.5,.42,body,sx*.67,.75,0));
   for(const sy of[.05,.55,1.05,1.52])g.add(this.BX(1.4,.06,.44,body,0,sy,0));
   g.add(this.BX(1.34,1.46,.03,M(main,.85),0,.78,-.2));
   books(-.6,.08,.02,7);books(-.58,.58,.02,5);
   g.add(this.CY(.09,.12,.26,M('#7fa8b8',.35),.42,.71,0,12));
   g.add(this.SP(.13,M('#5a7d50',.95),.42,.95,0,1,.85,1));
   g.add(this.CY(.07,.05,.16,M('#c9a45e',.3,.85),-.38,1.16,0,12));
   g.add(this.mesh(new THREE.TorusGeometry(.07,.016,6,14,Math.PI),M('#c9a45e',.3,.85),-.38,1.26,0,0,0,Math.PI));
   g.add(this.RB(.34,.24,.26,.03,M('#a85a4c',.85),.34,1.2,0,.12));
   g.add(this.CY(.11,.11,.05,M('#e8e3d8',.6),.42,1.6,0,16));
   g.add(this.SP(.09,M('#4d6b45',.95),.42,1.72,0,1,.9,1));
   break;}
  case 'pc':{const body=M(main,.55,.25);
   g.add(this.RB(1.5,.07,.8,.02,body,0,.74,0));
   for(const sx of[-1,1])g.add(this.BX(.07,.72,.7,body,sx*.68,.37,0));
   g.add(this.BX(.5,.55,.62,body,-.42,.42,0));
   for(let i=0;i<3;i++)g.add(this.BX(.42,.03,.03,metal,-.42,.28+i*.17,.33));
   const screenTex=this.canvasTex(256,160,c=>{c.fillStyle='#141c26';c.fillRect(0,0,256,160);
    const cols=['#7ee2a8','#d8c49c','#7fa8c9','#e08a7a','#c9c4b6'];
    for(let r=0;r<11;r++){let x=12+((r*29)%3)*16;
     for(let k=0;k<4;k++){const w=22+((r*41+k*67)%52);
      c.fillStyle=cols[(r+k)%5];c.fillRect(x,14+r*13,w,5);x+=w+9;if(x>230)break;}}},'pc-screen');
   for(const sx of[-.34,.34]){const mon=new THREE.Group();
    mon.position.set(sx,1.08,-.18);mon.rotation.y=sx<0?.22:-.22;
    mon.add(this.RB(.62,.4,.04,.015,M('#1c1e20',.4,.3),0,0,0));
    const scr=new THREE.Mesh(new THREE.PlaneGeometry(.56,.34),
     new THREE.MeshStandardMaterial({map:screenTex,emissive:new THREE.Color('#ffffff'),
      emissiveMap:screenTex,emissiveIntensity:.7,roughness:.4}));
    scr.material.userData.own=true;scr.position.z=.025;mon.add(scr);
    mon.add(this.BX(.06,.3,.05,M('#1c1e20',.4,.3),0,-.32,-.04));
    mon.add(this.BX(.3,.03,.2,M('#1c1e20',.4,.3),0,-.47,0));
    g.add(mon);}
   g.add(this.RB(.72,.035,.26,.015,M('#22262a',.5,.3),0,.79,.18));
   for(let r=0;r<3;r++)for(let k=0;k<11;k++)
    g.add(this.BX(.045,.012,.045,M(r===0?'#7ee2a8':'#3a4046',.5,.2,r===0?.5:0),
     -.3+k*.06,.815,.11+r*.07));
   g.add(this.SP(.045,M('#22262a',.4,.3),.5,.8,.2,1,.55,1.5));
   g.add(this.RB(.24,.52,.5,.03,M('#1c1e20',.35,.4),.58,1.04,-.1));
   const led=this.BX(.03,.42,.03,M('#7ee2a8',.3,0,1.2),.47,1.04,.16);led.castShadow=false;g.add(led);
   this.housingAnim.push({o:led,kind:'pulse',phase:0,base:1});
   // ghế gaming phía trước bàn
   const chairM=M('#2d3438',.8);
   g.add(this.RB(.52,.1,.5,.05,chairM,0,.5,.78));
   g.add(this.RB(.5,.78,.11,.07,chairM,0,1.0,1.02,0,.1));
   g.add(this.RB(.34,.3,.06,.05,M('#a85a4c',.9),0,.92,.95,0,.1));
   for(const sx of[-1,1]){g.add(this.BX(.07,.3,.07,chairM,sx*.3,.68,.8));
    g.add(this.RB(.09,.05,.34,.02,chairM,sx*.3,.85,.78));}
   g.add(this.CY(.035,.035,.42,metal,0,.27,.78,10));
   for(let i=0;i<5;i++){const a=i/5*Math.PI*2;
    g.add(this.BX(.34,.04,.06,chairM,Math.cos(a)*.17,.07,.78+Math.sin(a)*.17,-a));
    g.add(this.SP(.045,M('#1c1e20',.5),Math.cos(a)*.34,.045,.78+Math.sin(a)*.34));}
   break;}
  case 'wardrobe':{const body=M(main,.68);
   g.add(this.RB(1.6,2.15,.65,.04,body,0,1.1,0));
   g.add(this.BX(1.68,.09,.72,darkWood,0,2.22,0));
   for(const sx of[-.4,.4]){g.add(this.BX(.72,1.5,.035,M(main,.6),sx,1.38,.335));
    g.add(this.BX(.58,1.34,.02,M(main,.75),sx,1.38,.35));}
   const mirror=this.BX(.5,1.2,.015,M('#b9cdd4',.12,.85),.4,1.42,.365);mirror.castShadow=false;g.add(mirror);
   for(const sx of[-.07,.07])g.add(this.CY(.018,.018,.42,M('#c9a45e',.35,.8),sx,1.35,.38,8));
   for(let i=0;i<2;i++){g.add(this.BX(1.44,.26,.035,M(main,.62),0,.42-i*.3,.335));
    g.add(this.CY(.016,.016,.4,M('#c9a45e',.35,.8),0,.42-i*.3,.37,6,0,Math.PI/2));}
   g.add(this.RB(.5,.28,.4,.03,M('#a85a4c',.85),-.42,2.4,0,.1));
   g.add(this.RB(.42,.22,.36,.03,M('#315d7d',.85),.3,2.37,0,-.08));
   break;}
  case 'rug':{const tex=this.canvasTex(384,256,c=>{
     c.fillStyle=main;c.fillRect(0,0,384,256);
     c.strokeStyle='rgba(242,232,213,.85)';c.lineWidth=8;c.strokeRect(16,16,352,224);
     c.lineWidth=3;c.strokeRect(36,36,312,184);
     c.fillStyle='rgba(242,232,213,.5)';
     for(let i=0;i<5;i++)for(let j=0;j<3;j++){const x=72+i*60,y=64+j*64;
      c.beginPath();c.moveTo(x,y-22);c.lineTo(x+22,y);c.lineTo(x,y+22);c.lineTo(x-22,y);c.fill();}
     for(let k=0;k<900;k++){c.fillStyle=`rgba(0,0,0,${.03+((k*37)%7)/120})`;
      c.fillRect((k*97)%384,(k*61)%256,3,2);}},'rug|'+main);
   const rug=new THREE.Mesh(new RoundedBoxGeometry(2.6,.035,1.8,2,.015),
    new THREE.MeshStandardMaterial({map:tex,roughness:.98}));
   rug.material.userData.own=true;rug.position.y=.02;rug.receiveShadow=true;g.add(rug);
   for(const sx of[-1,1])for(let i=0;i<9;i++)
    g.add(this.BX(.09,.012,.035,M('#e8e3d8',.95),sx*1.35,.012,-.8+i*.2));
   break;}
  case 'tv':{const body=M(main,.65);
   g.add(this.RB(1.7,.42,.48,.03,body,0,.28,0));
   for(const sx of[-.42,.42]){g.add(this.BX(.76,.3,.03,M(main,.55),sx,.28,.25));
    g.add(this.CY(.014,.014,.3,M('#c9a45e',.35,.8),sx,.28,.28,6,0,Math.PI/2));}
   for(const sx of[-1,1])for(const sz of[-1,1])
    g.add(this.CY(.025,.035,.09,darkWood,sx*.76,.045,sz*.17,8));
   const tex=this.canvasTex(384,216,c=>{
     const grad=c.createLinearGradient(0,0,0,216);
     grad.addColorStop(0,'#2e5a6b');grad.addColorStop(.6,'#d98a5a');grad.addColorStop(1,'#f2d8a8');
     c.fillStyle=grad;c.fillRect(0,0,384,216);
     c.fillStyle='rgba(255,240,200,.95)';c.beginPath();c.arc(192,128,34,0,7);c.fill();
     c.fillStyle='rgba(30,46,54,.9)';
     c.beginPath();c.moveTo(0,216);c.lineTo(110,140);c.lineTo(210,190);c.lineTo(300,150);c.lineTo(384,195);c.lineTo(384,216);c.fill();
     c.fillStyle='rgba(255,255,255,.85)';c.font='700 25px system-ui';c.textAlign='center';
     c.fillText('VỊNH DƯƠNG',192,42);},'tv-screen');
   g.add(this.RB(1.56,.92,.06,.02,M('#14161a',.35,.4),0,1.12,-.05));
   const scr=new THREE.Mesh(new THREE.PlaneGeometry(1.46,.82),
    new THREE.MeshStandardMaterial({map:tex,emissive:new THREE.Color('#ffffff'),
     emissiveMap:tex,emissiveIntensity:.75,roughness:.35}));
   scr.material.userData.own=true;scr.position.set(0,1.12,-.015);g.add(scr);
   this.housingAnim.push({o:scr,kind:'tv',phase:0,base:.75});
   g.add(this.BX(.12,.16,.3,M('#14161a',.4,.4),0,.58,-.08));
   g.add(this.CY(.045,.045,.95,M('#22262a',.5,.3),0,.55,.16,12,0,Math.PI/2));
   break;}
  case 'piano':{const body=M(main,.22,.15);
   const shape=new THREE.Shape();
   shape.moveTo(-.75,-.7);shape.lineTo(.75,-.7);shape.lineTo(.75,.1);
   shape.bezierCurveTo(.75,.62,.25,.78,-.2,.7);
   shape.bezierCurveTo(-.62,.62,-.75,.35,-.75,-.7);
   const bodyGeo=new THREE.ExtrudeGeometry(shape,{depth:.3,bevelEnabled:true,bevelThickness:.03,bevelSize:.03,bevelSegments:2});
   bodyGeo.rotateX(Math.PI/2);
   const pianoBody=this.mesh(bodyGeo,body,0,1.02,0);g.add(pianoBody);
   const lidGeo=new THREE.ExtrudeGeometry(shape,{depth:.045,bevelEnabled:false});
   lidGeo.rotateX(Math.PI/2);
   const lid=this.mesh(lidGeo,body,-.72,1.06,0);lid.rotation.z=.62;
   lid.position.x=-.72;g.add(lid);
   g.add(this.CY(.02,.02,.72,darkWood,.42,1.28,.28,6,0,-.5));
   g.add(this.BX(1.34,.09,.34,body,0,.72,.62));
   g.add(this.BX(1.22,.035,.2,M('#f6f2e8',.35),0,.78,.66));
   for(let i=0;i<18;i++)g.add(this.BX(.035,.03,.12,M('#14161a',.35),-.56+i*.066,.8,.6));
   g.add(this.BX(.5,.36,.02,M('#f6f2e8',.9),0,1.06,.42,0,-.32));
   for(const [lx,lz] of [[-.62,.55],[.62,.55],[.1,-.55]] as const){
    g.add(this.CY(.05,.07,.72,body,lx,.36,lz,10));
    g.add(this.SP(.055,M('#c9a45e',.35,.8),lx,.05,lz));}
   for(let i=0;i<3;i++)g.add(this.BX(.07,.03,.16,M('#c9a45e',.35,.8),-.12+i*.12,.09,.5));
   g.add(this.CY(.3,.3,.09,M('#7a3a34',.9),0,.52,1.05,18));
   g.add(this.CY(.04,.04,.48,darkWood,0,.25,1.05,10));
   for(let i=0;i<3;i++){const a=i/3*Math.PI*2;
    g.add(this.BX(.3,.04,.06,darkWood,Math.cos(a)*.15,.04,1.05+Math.sin(a)*.15,-a));}
   break;}
  case 'aquarium':{const body=M(main,.65);
   g.add(this.RB(1.4,.62,.55,.03,body,0,.34,0));
   for(const sx of[-.34,.34])g.add(this.BX(.6,.44,.03,M(main,.55),sx,.34,.285));
   const water=new THREE.Mesh(new THREE.BoxGeometry(1.3,.62,.46),
    new THREE.MeshStandardMaterial({color:'#3a8ea5',transparent:true,opacity:.42,roughness:.15}));
   water.material.userData.own=true;water.position.y=1.0;g.add(water);
   const glass=new THREE.Mesh(new THREE.BoxGeometry(1.36,.68,.52),
    new THREE.MeshStandardMaterial({color:'#cfe4e8',transparent:true,opacity:.16,roughness:.08,metalness:.1}));
   glass.material.userData.own=true;glass.position.y=1.0;g.add(glass);
   g.add(this.BX(1.3,.07,.46,M('#c9b896',.95),0,.72,0));
   for(let i=0;i<7;i++)g.add(this.SP(.05+((i*31)%3)*.02,M('#8a8578',.95),
    -.55+i*.18,.76,((i*47)%3-1)*.12,1,.65,1));
   for(let i=0;i<5;i++){const px=-.55+i*.27;
    g.add(this.mesh(new THREE.ConeGeometry(.055,.42,7),M(i%2?'#4d8a5a':'#6ba86b',.9),px,.95,-.14,0,0,(i-2)*.12));}
   for(let i=0;i<4;i++)g.add(this.CY(.018,.03,.3,M('#d98a7a',.85),.42,.88,.12,6,(i-1.5)*.35,(i-1.5)*.3));
   const fishCols=['#e88a4a','#f2d06b','#5aa8c9','#e87a9a','#8ac96b'];
   for(let i=0;i<6;i++){const fish=new THREE.Group();
    const fm=M(fishCols[i%5],.55,0,.25);
    fish.add(this.SP(.075,fm,0,0,0,1.5,.75,.45));
    const tail=this.mesh(new THREE.ConeGeometry(.055,.1,8),fm,-.13,0,0,0,0,Math.PI/2);
    tail.scale.z=.35;fish.add(tail);
    fish.add(this.SP(.014,M('#14161a',.4),.085,.02,.03));
    fish.position.set(-.45+i*.17,.92+((i*37)%3)*.13,((i*53)%3-1)*.1);
    g.add(fish);
    this.housingAnim.push({o:fish,kind:'fish',phase:i*1.15,base:fish.position.x});}
   g.add(this.BX(1.42,.07,.58,M('#22262a',.45,.3),0,1.38,0));
   const strip=this.BX(1.1,.025,.1,M('#cfe8ff',.3,0,1.1),0,1.34,0);strip.castShadow=false;g.add(strip);
   break;}
  case 'bookshelf':{const body=M(main,.7);
   for(const sx of[-1,1])g.add(this.BX(.06,2.0,.4,body,sx*.57,1.0,0));
   g.add(this.BX(1.2,2.0,.03,M(main,.85),0,1.0,-.19));
   for(const sy of[.04,.52,1.0,1.48,1.98])g.add(this.BX(1.2,.06,.42,body,0,sy,0));
   books(-.52,.07,.0,9);books(-.52,.55,.0,7);books(-.52,1.03,.0,10);books(-.52,1.51,.0,6);
   g.add(this.CY(.13,.13,.04,M('#e8e3d8',.6),.36,1.68,.05,18,Math.PI/2));
   g.add(this.BX(.02,.09,.02,M('#2d3438',.5),.36,1.72,.08,0,0,.6));
   g.add(this.BX(.02,.07,.02,M('#2d3438',.5),.39,1.68,.08,0,0,-1.2));
   g.add(this.CY(.09,.11,.16,M('#9a5a44',.9),-.34,2.09,0,12));
   g.add(this.SP(.16,M('#5a7d50',.95),-.34,2.3,0,1,.85,1));
   break;}
  case 'cushion':{const fab=M(main,.97);
   const base=this.SP(.52,fab,0,.34,0,1,.72,1);g.add(base);
   g.add(this.SP(.4,fab,0,.58,-.08,1,.62,1));
   g.add(this.mesh(new THREE.TorusGeometry(.34,.025,8,24),M(main,.9),0,.66,-.05,0,Math.PI/2));
   g.add(this.SP(.05,M('#f2eee4',.9),0,.72,-.05,1,.5,1));
   g.add(this.RB(.4,.34,.12,.08,M('#f2eee4',.96),.18,.62,.28,.4,-.3));
   break;}
  default:{g.add(this.RB(def.w,.8,def.d,.06,M(main,.85),0,.4,0));break;}
  }
  return g;}
 // Cập nhật hoạt ảnh nhỏ trong nhà: cá bơi, lá đung đưa, LED/TV nhấp nháy nhẹ.
 updateHousingAnim(t:number){for(const a of this.housingAnim){
   if(a.kind==='fish'){a.o.position.x=a.base+Math.sin(t*.9+a.phase)*.22;
    a.o.position.y+=Math.sin(t*2.2+a.phase)*.0006;
    a.o.rotation.y=Math.cos(t*.9+a.phase)>0?0:Math.PI;
    a.o.rotation.z=Math.sin(t*6+a.phase)*.08;}
   else if(a.kind==='sway')a.o.position.x=a.base+Math.sin(t*1.4+a.phase)*.015;
   else if(a.kind==='pulse')a.o.scale.y=1+Math.sin(t*3+a.phase)*.06;
   else if(a.kind==='tv'){const m=(a.o as THREE.Mesh).material as THREE.MeshStandardMaterial;
    if(m)m.emissiveIntensity=a.base+Math.sin(t*1.7)*.07;}}}

 // Prompt tương tác nhà: cửa vào/ra, món nội thất gần nhất, chế độ đặt đồ.
 housingPrompt(){
  if(this.placement){const def=this.furnDef(this.placement.kind)!;
   return {kind:'housing',action:'place',
    label:`Đặt ${def.name} tại đây${this.placement.valid?'':' (vị trí vướng)'} · R xoay · Q hủy`};}
  if(this.inside){const hd=this.homeDef(this.inside.homeId)!;const lp=this.localPos();
   if(Math.abs(lp.x)<2.6&&lp.z>hd.d/2-2.3)
    return {kind:'housing',action:'exit',homeId:hd.id,label:'Ra ngoài '+hd.name};
   const near=this.nearestFurniture();
   if(near)return {kind:'housing',action:'info',homeId:hd.id,
    label:this.inside.guest?`${near.name} của ${this.inside.ownerName} (khách chỉ xem)`
     :`${near.name} · R xoay · Z di chuyển · X bán lại`};
   return null;}
  if(this.currentVehicle)return null;
  for(const hd of HOMES){const ds=this.doorstep(hd);
   if(Math.hypot(this.pos.x-ds.x,this.pos.z-ds.z)<3.4
    &&Math.abs(this.pos.y-surfaceHeight(ds.x,ds.z))<2.6){
    const acc=this.homeAccess(hd.id);
    const invited=this.guestPass?.homeId===hd.id&&this.guestPass.expires>Date.now()
     &&this.guestPass.ownerUid!==this.save.home.uid;
    return {kind:'housing',action:'enter',homeId:hd.id,
     label:invited?`Vào ${hd.name} nhà của ${this.guestPass.ownerName} (khách)`
      :acc.access?`Vào ${hd.name} (${acc.label})`
      :`${hd.name} đang khóa — xem mua/thuê trong app Nhà đất`};}}
  return null;}
 housingInteract(action:string,homeId?:string){
  if(action==='enter'&&homeId)this.enterHome(homeId);
  else if(action==='exit')this.exitHome();
  else if(action==='place')this.confirmPlacement();
  else if(action==='info'){const near=this.nearestFurniture();
   if(near)this.toast(this.inside?.guest
    ?`${near.name} thuộc về ${this.inside.ownerName}. Khách chỉ xem, không sửa được.`
    :`${near.name}: R xoay 45°, Z di chuyển, X bán lại 40% giá mua.`);}}
 private sameInstance(y:number,x:number,z:number){
  if(this.inside){if(y<30)return false;
   const hd=this.homeDef(this.inside.homeId)!;
   return Math.abs(y-this.inside.y)<2&&Math.hypot(x-hd.x,z-hd.z)<Math.max(hd.w,hd.d);}
  return y<30;}
 private collideInterior(){const hd=this.homeDef(this.inside!.homeId)!;
  const lp=this.localPos();
  // Furniture + walls as one AABB set resolved pocket-proof: pushing out
  // of a sofa against a wall used to clamp back inside it every frame.
  const cols:{x:number;z:number;hw:number;hd:number}[]=[];
  for(const it of this.inside!.decor){const def=this.furnDef(it.kind);
   if(!def||def.flat||def.wall||it.uid===this.placement?.uid)continue;
   const fp=this.footprint(def,it.rot);
   cols.push({x:it.x+fp.ox,z:it.z+fp.oz,hw:fp.hw,hd:fp.hd});}
  // bếp góc tây-bắc là vật cố định
  cols.push({x:-hd.w/2+.48,z:-hd.d/2+2.15,hw:.48,hd:2.15});
  const clampRoom=()=>{lp.x=THREE.MathUtils.clamp(lp.x,-hd.w/2+.48,hd.w/2-.48);
   lp.z=THREE.MathUtils.clamp(lp.z,-hd.d/2+.48,hd.d/2-.48);};
  clampRoom();
  resolveColliderPocket(lp,.42,cols);
  clampRoom();
  if(insideAnyCollider(lp.x,lp.z,.42,cols)){
   // Gap between furniture and wall narrower than the player: nearest
   // free grid spot inside the room instead of oscillating in the gap.
   let best:{x:number;z:number;d:number}|null=null;
   for(let gx=-hd.w/2+.5;gx<=hd.w/2-.5;gx+=.4)
    for(let gz=-hd.d/2+.5;gz<=hd.d/2-.5;gz+=.4){
     if(insideAnyCollider(gx,gz,.42,cols))continue;
     const d=Math.hypot(gx-lp.x,gz-lp.z);
     if(!best||d<best.d)best={x:gx,z:gz,d};}
   if(best){lp.x=best.x;lp.z=best.z;}}
  this.pos.x=hd.x+lp.x;this.pos.z=hd.z+lp.z;}
 setNetworkSim(latency:number,loss:number,jitter=0){this.net.artificialLatency=Math.max(0,Math.min(2000,latency));this.net.packetLoss=Math.max(0,Math.min(.9,loss));this.net.artificialJitter=Math.max(0,Math.min(1000,jitter));this.toast(`Mô phỏng mạng: trễ +${this.net.artificialLatency}ms mỗi chiều, jitter ±${this.net.artificialJitter}ms, mất gói ${Math.round(this.net.packetLoss*100)}%`);}
 // ================= Mechanic engine (vòng C) =================
 // A run is composed of stages; every campaign mission / job / minigame /
 // world event / place interactable maps onto real stage mechanics below
 // (timer+checkpoints, carry/fragile, timing sequences, fishing, photo
 // framing, stealth detection, escort/rescue, co-op switches, hunt,
 // hide-and-seek) with score, fail, retry and anti-duplicate rewards.
 private buildMechProps(){
  for(let i=0;i<8;i++){const g=new THREE.Group();
   const ring=new THREE.Mesh(new THREE.TorusGeometry(2.4,.1,10,40),new THREE.MeshBasicMaterial({color:0xd8c49c,transparent:true,opacity:.95}));
   ring.rotation.x=Math.PI/2;ring.position.y=.2;g.add(ring);
   const beam=new THREE.Mesh(new THREE.CylinderGeometry(.3,.7,11,16,1,true),new THREE.MeshBasicMaterial({color:0xd8c49c,transparent:true,opacity:.16,side:THREE.DoubleSide,depthWrite:false}));
   beam.position.y=5.5;g.add(beam);g.visible=false;this.mechGroup.add(g);this.ringPool.push(g);}
  for(let i=0;i<2;i++){const g=new THREE.Group();
   const disc=new THREE.Mesh(new THREE.CylinderGeometry(1.7,1.9,.18,28),new THREE.MeshStandardMaterial({color:0x3a4148,roughness:.5,metalness:.35}));
   disc.position.y=.09;g.add(disc);
   const ring=new THREE.Mesh(new THREE.TorusGeometry(1.55,.07,10,36),new THREE.MeshBasicMaterial({color:0x9db894}));
   ring.rotation.x=Math.PI/2;ring.position.y=.22;g.add(ring);g.visible=false;this.mechGroup.add(g);this.padMeshes.push(g);}
  const crate=new THREE.Group();
  const box=new THREE.Mesh(new THREE.BoxGeometry(.66,.52,.66),new THREE.MeshStandardMaterial({color:0xb98a56,roughness:.85}));
  box.castShadow=true;crate.add(box);
  const tape=new THREE.Mesh(new THREE.BoxGeometry(.68,.54,.16),new THREE.MeshStandardMaterial({color:0xe7e1d3,roughness:.6}));crate.add(tape);
  const tape2=new THREE.Mesh(new THREE.BoxGeometry(.16,.54,.68),new THREE.MeshStandardMaterial({color:0xc2a06d,roughness:.6}));crate.add(tape2);
  crate.visible=false;this.mechGroup.add(crate);this.crate=crate;}
 private disposeFigure(root:THREE.Object3D){
  const geos=new Set<any>(),mats=new Set<any>();
  root.traverse(o=>{const m=o as THREE.Mesh;if(!m.isMesh)return;
   if(m.geometry)geos.add(m.geometry);
   const mat=m.material as any;
   if(Array.isArray(mat))for(const x of mat)mats.add(x);else if(mat)mats.add(mat);});
  for(const g of geos)g.dispose();
  for(const m of mats){m.map?.dispose?.();m.dispose?.();}}
 private figure(shirt:number,pants:number,cap=false){const g=new THREE.Group();const body=new THREE.Group();g.add(body);
  const mat=(c:number)=>new THREE.MeshStandardMaterial({color:c,roughness:.8});
  const torso=new THREE.Mesh(new THREE.BoxGeometry(.46,.62,.26),mat(shirt));torso.position.y=1.12;torso.castShadow=true;body.add(torso);
  const head=new THREE.Mesh(new THREE.SphereGeometry(.17,14,12),mat(0xc98d64));head.position.y=1.66;head.castShadow=true;body.add(head);
  if(cap){const c=new THREE.Mesh(new THREE.CylinderGeometry(.19,.2,.1,14),mat(0x22262b));c.position.y=1.8;body.add(c);
   const brim=new THREE.Mesh(new THREE.BoxGeometry(.3,.04,.22),mat(0x22262b));brim.position.set(0,1.76,.24);body.add(brim);}
  const mkLimb=(x:number,y:number,len:number,c:number)=>{const pivot=new THREE.Group();pivot.position.set(x,y,0);
   const m=new THREE.Mesh(new THREE.BoxGeometry(.15,len,.17),mat(c));m.position.y=-len/2;m.castShadow=true;pivot.add(m);body.add(pivot);return pivot;};
  const legL=mkLimb(-.13,.82,.8,pants),legR=mkLimb(.13,.82,.8,pants);
  const armL=mkLimb(-.32,1.38,.62,shirt),armR=mkLimb(.32,1.38,.62,shirt);
  g.userData={legL,legR,armL,armR,body,phase:Math.random()*6};return g;}
 private animateFigure(g:THREE.Group,dt:number,speed:number){const u=g.userData;
  // Foot-lock cadence from leg geometry (separation 1.6*sin(sw)):
  // the old fixed rate skated guards at ~43% and the runner at ~60%
  // of ground speed, legs scissoring 74° with feet 18 cm off ground.
  const sw=speed<=0?0:Math.min(.6,.25+speed*.08);
  u.phase+=dt*(speed<=0?2:Math.min(13,Math.max(4,speed/(.51*sw))));
  u.legL.rotation.x=Math.sin(u.phase)*sw;u.legR.rotation.x=-Math.sin(u.phase)*sw;
  u.armL.rotation.x=-Math.sin(u.phase)*sw*.8;u.armR.rotation.x=Math.sin(u.phase)*sw*.8;
  // Pelvis drop at double support + forward lean with speed, so the
  // straight legs reach the ground instead of hovering at split.
  if(u.body){u.body.position.y=-(1-Math.cos(sw))*.36*Math.abs(Math.sin(u.phase));
   u.body.rotation.x=Math.min(.16,speed*.024);}}
 private visionCone(range=16,halfAngle=.62){const pts:number[]=[0,.06,0];const idx:number[]=[];const N=18;
  for(let i=0;i<=N;i++){const a=-halfAngle+2*halfAngle*i/N;pts.push(Math.sin(a)*range,.06,Math.cos(a)*range);}
  for(let i=1;i<=N;i++)idx.push(0,i,i+1);
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));geo.setIndex(idx);
  const m=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:0xe8c98a,transparent:true,opacity:.14,side:THREE.DoubleSide,depthWrite:false}));
  return m;}
 private ptsAround(x:number,z:number,n:number,r:number,seed=1){const out:{x:number;z:number}[]=[];
  for(let i=0;i<n;i++){const a=seed+i*(Math.PI*2/n)+((i*37)%10)*.05;const rr=r*(0.75+((i*53)%40)/100);
   out.push({x:Math.round(x+Math.cos(a)*rr),z:Math.round(z+Math.sin(a)*rr)});}return out;}
 private routeDist(pts:{x:number;z:number}[],from=this.pos){let d=0,px=from.x,pz=from.z;
  for(const p of pts){d+=Math.hypot(p.x-px,p.z-pz);px=p.x;pz=p.z;}return d;}
 private parFor(pts:{x:number;z:number}[],mode:'foot'|'vehicle'|'boat'){const sp=mode==='vehicle'?16:mode==='boat'?11:6.2;
  // Route only, from the first point: the stage timer starts at begin
  // (near point 0), so including player->start travel inflated par,
  // time bonus and slowed rival Vy when a job/event was accepted far away.
  return Math.max(25,Math.round(this.routeDist(pts,pts[0] as any)/sp*1.35));}
 /** Objective text with the player's remapped keys (authored labels
  *  use canonical E/F/Space/WASD). */
 keyText(t:string){const text=t||'',binds=this.save.settings.keybinds;
  const c=this.keyTextCache;
  if(c&&c.binds===binds&&c.text===text)return c.out;
  const out=remapKeyText(text,binds);
  this.keyTextCache={binds,text,out};return out;}
 startRun(def:any){if(!def)return false;
  // No run may start while unconscious: campaign auto-start fired
  // under a downed player standing on the target (and LUMA job/
  // minigame taps did too), then the ambulance respawn instantly
  // failed a run the player never chose to begin.
  if(this.downed){this.toast('Bạn đang ngất — tỉnh lại rồi mới nhận việc được.');return false;}
  // A run accepted from LUMA mid-lockpick (or while the theft ack is
  // pending) ran both systems at once: the alarm/wanted/pursuit landed
  // inside a job/heist stage, and finalizeTheft then tried to seat the
  // player mid-run. Finish or abandon the lockpick first (walk away).
  if(this.lockpick||this.pendingTheft){
   this.toast('Đang bẻ khóa xe — xong hoặc bỏ đi rồi mới nhận việc được.');return false;}
  if(def.source==='campaign')this.campaignAutoSuppressId='';
  if(this.run&&this.run.state!=='done'){this.toast('Đang làm “'+this.run.title+'” — phím G để bỏ trước khi nhận việc mới.');return false;}
  // One reward-cooldown gate for EVERY entry path. Job/minigame/place
  // callers checked before calling, but auto world events did not (and
  // their in-memory history resets on reload), so re-rolling/reloading
  // farmed event repeat rewards inside the authored cooldown.
  // Campaign (replay pays 0) and heist (bank cooldown in startHeist)
  // keep their own rules; hide-seek callers already gate mini-0.
  if(def.bestKey&&def.source!=='campaign'&&def.source!=='heist'){
   const cd=def.cooldownSec??(def.source==='job'?600
    :def.source==='event'?240:300);
   const wait=cd>0?this.cooldownLeft(def.bestKey,cd):0;
   if(wait>0){if(def.source!=='event')this.toast('Vừa nhận thưởng việc này — thử lại sau '+Math.ceil(wait/60)+' phút nữa. Làm việc khác trong lúc chờ nhé.');return false;}}
  if(def.id==='c5m5')this.ensureDockBoat();
  this.lastRunDef=def;
  const run={...def,stageIdx:0,stage:null,state:'travel',score:0,combo:0,maxCombo:0,integrity:100,
   carrying:false,elapsed:0,countdown:0,attemptId:def.id.replace(/[^A-Za-z0-9-]/g,'')+'-'+Date.now().toString(36)+Math.floor(Math.random()*999),
   objective:def.objective,best:(()=>{const b=this.records()[def.bestKey]?.best;
    return Number.isFinite(b)?Math.max(0,b):0;})()};
  this.run=run;this.setupStage(0);
  // Heist sends its own heist-start (startHeist) — the generic start on
  // top made the partner toast twice for one event.
  if(def.source!=='heist')this.syncMech('start',def.title);
  return true;}
 /** c5m5 needs a boat at the An Bình dock (-188,213). The moored
  *  veh-8 may have been driven/stolen/sold away earlier, which left
  *  the mission's boat gates with no boat reachable and no pointer
  *  to one. If no unoccupied boat is near the dock, return the
  *  nearest unoccupied boat (never the player's/partner's current
  *  vehicle, never a sold one) to the mooring. */
 ensureDockBoat(){const dock={x:-188,z:213};
  const boats=[...this.vehicles.entries()].filter(([id,v])=>
   v.spec.kind==='boat'&&!this.isVehicleSold(id));
  const near=boats.some(([,v])=>Math.hypot(v.group.position.x-dock.x,
   v.group.position.z-dock.z)<45);
  if(near)return true;
  const free=boats.filter(([id])=>id!==this.currentVehicle
   &&![...this.remote.values()].some(r=>r.vehicleId===id))
   .sort((a,b)=>Math.hypot(a[1].group.position.x-dock.x,a[1].group.position.z-dock.z)
    -Math.hypot(b[1].group.position.x-dock.x,b[1].group.position.z-dock.z))[0];
  if(!free)return false;
  const v=free[1];v.group.position.set(dock.x,.12,dock.z);
  v.floorY=.12;v.group.rotation.y=.6;v.speed=0;v.steer=0;
  const st=this.vehicleState.get(free[0]);
  if(st){st.pos={x:dock.x,y:0,z:dock.z};st.yaw=.6;st.speed=0;}
  this.toast('Chú Tám đã đưa thuyền về bến An Bình — lên thuyền bằng phím F.');
  return true;}
 /** Snap a gameplay point out of any collider pocket to the nearest
   *  free spot: authored offsets around a bank/building can land deep
   *  inside a solid, where the hold radius is unreachable (kẹt vật). */
 /** Feet height a snapped point stands at: the walkable surface top
   *  (pier deck 1.18, quay, rural dock, loading dock), not y=0 — the
   *  pier body collider (y1=1.16) made every deck point read as
   *  buried, so dryPoint shoved (236,156)/(236,148) to the deck edge.
   *  A top more than the 2.6m stage-level tolerance above terrain
   *  (bridge deck 3.6) stays a ground point under the deck, exactly
   *  as before: atStageLevel would reject progression up there. */
 private pointFeetY(x:number,z:number){const gy=groundHeight(x,z);
  const sy=surfaceHeight(x,z);return sy-gy<=2.6?sy:gy;}
 private freePoint(p:{x:number;z:number}){const q={x:p.x,z:p.z};
  // Demand 0.3m clearance beyond the player radius: a checkpoint centre
  // merely outside a collider but hugging a tree/planter still reads as
  // unreachable and snags steering on the way in.
  // Colliders are tested at the point's own floor height
  // (pointFeetY), re-read after each push-out step off a deck.
  for(let i=0;i<6;i++){const cols=this.colliders.queryInto(this.colliderScratch,q.x,q.z,this.colliderQueryR);
   const y=this.pointFeetY(q.x,q.z);
   if(!insideAnyCollider(q.x,q.z,.78,cols,y))break;
   resolveColliderPocket(q,.78,cols,y);}
  // Pocket oscillation (pass checkpoint between two rocks): push-out
  // ping-ponged and still ended inside a collider. Ring-search with a
  // fresh query per candidate for a genuinely free centre.
  if(insideAnyCollider(q.x,q.z,.5,this.colliders.query(q.x,q.z,6),this.pointFeetY(q.x,q.z))){
   for(let r=2;r<=32;r+=2)for(let k=0;k<16;k++){const a=k/16*Math.PI*2;
    const c={x:p.x+Math.cos(a)*r,z:p.z+Math.sin(a)*r};
    if(!insideAnyCollider(c.x,c.z,.5,this.colliders.query(c.x,c.z,6),this.pointFeetY(c.x,c.z)))return c;}}
  return q;}
 /** Nearest dry, collider-free spot: authored/generated offsets can land
  *  in the sea/canal (giao hàng khẩn drop at x=303, coop pads in the An
  *  Bình canal, escort spawn in the boat-dock pool) where the hold/drop
  *  radius is unreachable or the escort NPC drowns. Ring-search outward
  *  deterministically; boat checkpoints are exempt (they belong on water). */
 private dryPoint(p:{x:number;z:number}){
  // freePoint alone can push a shore point INTO the water (boat-rescue
  // escort target at the dock), so dryness is re-checked after resolving.
  if(!this.isWater(p.x,p.z)){const q=this.freePoint(p);if(!this.isWater(q.x,q.z))return q;}
  for(let r=4;r<=72;r+=4)for(let k=0;k<16;k++){const a=k/16*Math.PI*2;
   const q={x:Math.round(p.x+Math.cos(a)*r),z:Math.round(p.z+Math.sin(a)*r)};
   if(this.isWater(q.x,q.z))continue;const f=this.freePoint(q);
   if(!this.isWater(f.x,f.z))return f;}
  return this.freePoint(p);}
 private setupStage(i:number){const run=this.run;if(!run)return;run.stageIdx=i;
  const def=run.stages[i];if(!def){this.finishRun(true);return;}
  const st={...def,cp:0,elapsed:0,timer:def.timeLimit||0,phase:def.phase||'',hold:0,misses:0,
   detection:0,objective:def.label,frozen:!!def.frozen,started:false};
  // Pre-initialise mini-game counters at setup (not only beginStage):
  // runView/HUD must never see step/t/center/caught as undefined
  // (that rendered '(NaN/3)' with a live sequence bar during travel).
  // beginStage re-inits, so gameplay randomness/timing is unchanged.
  if(st.kind==='sequence')this.initSequence(st);
  if(st.kind==='fishing'){st.phase='wait';st.waitT=2;st.caught=0;st.escapes=0;st.tension=.5;st.reel=0;}
  // Every spatial stage target is snapped to dry, collider-free ground —
  // not just scan/carry/coop: a hunt item or park bay buried inside a
  // building, or a taxi drop in the sea, is an uncompletable run.
  if(st.kind!=='checkpoints'||st.mode!=='boat'){
   if(st.points)st.points=st.points.map((p:any)=>({...p,...this.dryPoint(p)}));
   if(st.pads)st.pads=st.pads.map((p:any)=>this.dryPoint(p));
   if(st.entry)st.entry=this.dryPoint(st.entry);
   if(st.exit)st.exit=this.dryPoint(st.exit);
   if(st.pickup)st.pickup=this.dryPoint(st.pickup);
   if(st.drop)st.drop=this.dryPoint(st.drop);
   if(st.drops)st.drops=st.drops.map((p:any)=>this.dryPoint(p));
   if(st.item)st.item=this.dryPoint(st.item);
   if(st.returnTo)st.returnTo=this.dryPoint(st.returnTo);
   if(st.from)st.from=this.dryPoint(st.from);
   if(st.to)st.to=this.dryPoint(st.to);
   // Spread like st.points: bare dryPoint dropped the stop label,
   // so the objective could never name the authored tour stop.
   if(st.stops)st.stops=st.stops.map((p:any)=>({...p,...this.dryPoint(p)}));
   if(st.route)st.route=st.route.map((p:any)=>({...p,...this.dryPoint(p)}));
   if(st.guards)st.guards=st.guards.map((g:any)=>({...g,...this.dryPoint(g),
    patrol:(g.patrol||[]).map((p:any)=>this.dryPoint(p))})); // guards spawned/patrolled inside buildings
   if((st.kind==='park'||st.kind==='fishing'||st.kind==='sequence')
    &&Number.isFinite(st.x)&&Number.isFinite(st.z)){
    const q=this.dryPoint(st);st.x=q.x;st.z=q.z;}}
  run.stage=st;run.state='travel';run.countdown=0;
  const start=this.stageStart(st);
  this.setWaypoint(start.x,start.z,run.title,false,'run');
  this.activity={kind:run.source,id:run.id,title:run.title,objective:this.keyText(st.label),target:{x:start.x,z:start.z},reward:run.reward,job:run.jobId};
  this.toast(run.title+' — '+this.keyText(st.label));}
 private stageStart(st:any){if(st.kind==='carry')return st.pickup;if(st.kind==='escort')return st.from;
  if(st.kind==='taxi')return st.pickup;if(st.kind==='coop')return st.pads[0];
  if(st.kind==='checkpoints'||st.kind==='scan'||st.kind==='photo')return st.points[Math.min(st.cp||0,st.points.length-1)];
  if(st.kind==='stealth')return st.entry;if(st.kind==='hunt')return st.returnTo;
  if(st.kind==='chase')return st.from;return {x:st.x??this.pos.x,z:st.z??this.pos.z};}
 private beginStage(){const run=this.run,st=run?.stage;if(!run||!st||st.started)return;
  st.started=true;run.state=st.countdown?'countdown':'active';run.countdown=st.countdown||0;
  if(st.kind==='photo')st.frozen=false;
  if(st.kind==='sequence')this.initSequence(st);
  if(st.kind==='fishing'){st.phase='wait';st.waitT=2+Math.random()*4;st.caught=0;st.escapes=0;st.tension=.5;st.reel=0;}
  if(st.kind==='stealth')this.spawnGuards(st);
  if(st.kind==='escort')this.spawnEscort(st);
  if(st.kind==='chase')this.spawnRunner(st);
  if(st.kind==='checkpoints'&&st.rival&&this.mode==='solo')this.spawnRival(st);
  // Gate 1 is the start line on race/parkour routes: beginning inside
  // it counts as already crossed (no free score/combo), not as a gate
  // scored the frame the countdown ends while Vy drives to reach it.
  if(st.kind==='checkpoints'&&st.cp===0&&st.points.length>1){
   const p0=st.points[0];
   if(checkpointReached(this.pos,p0,st.radius||5,this.checkpointY(st,p0)))st.cp=1;}
  if(st.kind==='hide-seek')this.initHideSeek(st);
  this.audio.pickup();this.syncMech('stage',(run.stageIdx+1)+'/'+run.stages.length+' '+st.label);}
 private stageDone(bonus=0){const run=this.run;if(!run)return;
  if(bonus)this.addScore(bonus);this.audio.success();
  this.cleanupStageProps();
  if(run.stageIdx+1<run.stages.length){this.toast('Xong bước '+(run.stageIdx+1)+'/'+run.stages.length+'. Tiếp theo: '+this.keyText(run.stages[run.stageIdx+1].label));
   this.setupStage(run.stageIdx+1);}
  else this.finishRun(true);}
 private cleanupStageProps(){const st=this.run?.stage;const rv=st?.rivalVeh;
  if(rv){const v=this.vehicles.get(rv);
   if(v){v.speed=0;
    // Vy borrowed a parked vehicle: put it back where it was instead
    // of abandoning it at the finish line for the rest of the session.
    if(st.rivalHome&&this.currentVehicle!==rv&&!this.isHotVehicle(rv)&&!this.isVehicleSold(rv)){
     v.group.position.set(st.rivalHome.x,st.rivalHome.y,st.rivalHome.z);
     v.floorY=st.rivalHome.y;v.group.rotation.y=st.rivalHome.yaw;}}}
  // figure()/visionCone() allocate fresh geometry+material per guard,
  // passenger and runner: removing from the group without dispose
  // orphaned their GL buffers/programs every stealth/taxi/chase stage.
  for(const g of this.guardMeshes){this.mechGroup.remove(g);this.disposeFigure(g);}this.guardMeshes=[];
  if(this.escortChar){this.env.scene.remove(this.escortChar.group);this.escortChar.dispose();this.escortChar=null;}
  if(this.runnerMesh){this.mechGroup.remove(this.runnerMesh);this.disposeFigure(this.runnerMesh);this.runnerMesh=null;}
  for(const r of this.ringPool)r.visible=false;for(const p of this.padMeshes)p.visible=false;
  if(this.crate)this.crate.visible=false;}
 clearRun(notify=true){if(this.run&&notify)this.syncMech('abandon',this.run.title);
  this.cleanupStageProps();this.run=null;this.activity=null;this.crouch=false;
  if(this.waypointSource==='run'||!this.waypointSource){
   const back=this.displacedWaypoint;this.displacedWaypoint=null;
   if(back){this.waypoint=V3(back.x,0,back.z);this.waypointLabel=back.label;this.waypointSource=back.source;
    this.waypointShared=!!back.shared;}
   else{this.waypoint=null;this.waypointLabel='';this.waypointSource=null;this.waypointShared=false;}}
  // A manual/shared detour pin still active at run end keeps the pre-run
  // displaced pin parked under it: clearWaypoint restores it once the
  // detour is arrived at/cleared. Nulling it here silently destroyed it.
  }
 abandonRun(){if(!this.run)return false;
  // Unconscious abandon (G / pause / phone all reachable while downed)
  // cleared a heist run with only the walk-away consequence — wanted
  // floor 1-2, no applyHeistResult failure confiscation — and the
  // ambulance respawn then found no run to fail, so custody (wanted>=3)
  // never triggered either. The downed outcome must settle the run:
  // partner revive keeps it, hospital timeout fails it (respawnHospital).
  if(this.downed){this.toast('Bạn đang ngất — không bỏ việc được lúc này. Đồng đội hồi sức thì làm tiếp, cấp cứu tới bệnh viện thì việc bị hủy.');return false;}
  const run=this.run;const t=run.title;
  // Abandoning a heist is only clean while scouting (stealth stage<3).
  // From the stealth/camera stage on — or any time after a loud alarm —
  // the bank locks down for its full cooldown and a wanted floor stays:
  // no free reset after guards/cameras have seen you. An active escape
  // pursuit keeps chasing after the abandon (wanted is real).
  if(run.source==='heist'){
   const bank=BANKS.find(b=>b.id===run.bankId);
   if(bank){const r=applyHeistAbandon(this.life(),{bank,
     approach:run.approach||'stealth',stageIdx:run.stageIdx,nowMs:Date.now()});
    if(r.consequence){this.persist();
     this.toast(`${bank.name} đã tăng cường an ninh — phi vụ tạm khóa ${Math.ceil(r.cooldownLeft/60)} phút, truy nã ${r.wanted}★.`);}}}
  if(run.source==='campaign')this.campaignAutoSuppressId=run.id;
  if(run.stage?.kind==='hide-seek'&&run.stage.role)this.endHideSeekServer();
  this.clearRun(true);this.toast('Đã bỏ: '+t+'. Không nhận thưởng.'+
   (run.source==='campaign'?' Tới điểm đánh dấu bấm E khi muốn làm lại.':''));return true;}
 retryRun(){if(!this.lastRunDef)return false;const def=this.lastRunDef;
  // Retry is a result-modal action (run already finished/cleared).
  // A stale modal over a NEW active run — or a tap while downed —
  // clearRun()ed that run first and only then hit startHeist/startRun
  // guards, deleting a live heist with no abandon consequence and no
  // failure settlement at all. Refuse before touching the live run.
  if(this.run||this.downed){
   this.toast(this.downed?'Bạn đang ngất — tỉnh lại rồi mới chơi lại được.'
    :'Đang làm việc khác — xong hoặc bỏ (G) rồi mới chơi lại được.');
   return false;}
  // Heist retry must go through startHeist: replaying the raw def
  // bypassed the bank cooldown after a failure (records.lastAt only
  // stamps success), the downed/level gates, and reused stage objects
  // the loud approach had already mutated in place.
  if(def.source==='heist'&&def.bankId){this.clearRun(false);return this.startHeist(def.bankId);}
  // Retry after a *success* must respect the same reward cooldown as
  // starting fresh (startJob/startMinigame): the result modal's "Chơi lại"
  // otherwise farms repeatPct in a loop and defeats the anti-farm design.
  // Retry after a failure stays free (records.lastAt only stamps success).
  const cooldown=def.cooldownSec??(def.source==='job'?600:def.source==='minigame'||def.source==='place'?300:def.source==='event'?240:0); // event/place retry was a free repeatPct farm loop
  if(cooldown>0){const left=this.cooldownLeft(def.bestKey,cooldown);
   if(left>0){this.toast(`Vừa nhận thưởng việc này — chơi lại nhận thưởng sau ${Math.ceil(left/60)} phút nữa. Làm việc khác trong lúc chờ nhé.`);return false;}}
  this.clearRun(false);return this.startRun(def);}
 runFrozen(){const r=this.run;if(!r)return false;
  // 'travel' NEVER freezes: a frozen stage (sequence/fishing/photo)
  // only locks movement once it has actually begun at its point.
  // World events auto-start wherever the player stands — freezing in
  // travel meant the player could never reach the event point and
  // was stuck for good (user report: 'Mất điện khu phố' NaN/3).
  if(r.state==='travel')return false;
  return r.state==='countdown'||(r.state==='active'&&!!r.stage?.started&&!!r.stage?.frozen)
   ||(r.blind||0)>0||!!r.waitChoice;}
 private addScore(n:number){const r=this.run;if(!r||!Number.isFinite(n))return;
  r.score=Math.max(0,Math.round((Number.isFinite(r.score)?r.score:0)+n));}
 damageIntegrity(n:number,why=''){const r=this.run;if(!r||!Number.isFinite(n)||n<=0)return; /* NaN integrity never failed the run */
  const st=r.stage;if(!st||!(st.fragile||st.kind==='taxi'||st.kind==='transport'||st.speedCap||r.carrying))return;
  if(r.jobId&&this.jobEquipped(r.jobId))n*=.6;
  r.integrity=Math.max(0,r.integrity-n);
  const now=performance.now();if(why&&now-(r.lastDmgToast||0)>3500){r.lastDmgToast=now;this.toast(why+' (nguyên vẹn '+Math.round(r.integrity)+'%)');}
  if(r.integrity<=0)this.finishRun(false,st.kind==='taxi'?'Khách quá hoảng vì lái ẩu, chuyến xe bị hủy.':st.speedCap?'Đoàn xe bị cắt đuôi vì lái quá nhanh.':'Hàng đã vỡ/hỏng hoàn toàn.');}
 onVehicleCrash(speed:number){
  if(this.currentVehicle&&speed>4){const rec=this.life().stolenVehicles[this.currentVehicle];
   if(rec){rec.condition=Math.max(5,Math.round(rec.condition-speed*1.15));
    const st=this.vehicleState.get(this.currentVehicle);
    if(st){st.condition=rec.condition;st.health=rec.condition;}}}
  if(speed>9){const susp=this.currentVehicle?Math.min(5,this.vehicles.get(this.currentVehicle)?.upgrades.suspension||0):0;this.damageHealth(Math.round((speed-8)*1.6*(1-susp*.08)),'Va chạm xe mạnh');}
  const r=this.run;if(!r)return;const st=r.stage;
  if(st?.kind==='checkpoints'&&st.precision&&speed>4){this.addScore(-60);r.combo=0;this.toast('Va chạm! Mất điểm chính xác.');}
  // Authored race rule (content): a hard crash costs 5 seconds. It was
  // never applied, so wall-riding a checkpoint race was free.
  if(st?.kind==='checkpoints'&&st.rival&&speed>5&&st.timeLimit){
   st.timer=(st.timer||0)-5;r.combo=0;
   const now=performance.now();if(now-(r.lastCrashToast||0)>4000){r.lastCrashToast=now;
    this.toast('Va chạm mạnh! Cộng 5 giây phạt.');}}
  // Drift combo breaks on contact (authored rule); banked drift stays.
  if(st?.kind==='checkpoints'&&st.drift&&(r.driftCombo||0)>0){r.driftCombo=0;
   this.toast('Chạm chướng ngại — đứt chuỗi drift!');}
  if(speed>5)this.damageIntegrity(speed*1.1,'Va chạm mạnh làm hàng hư hại');}
 /** epi-festival needs two post-finale deeds at the market: one finished
  *  activity anchored in the market area and one market photo. Flags ride
  *  in records so either order works; solo counts (partner in frame is a
  *  bonus, never a gate). Previously nothing ever marked it done. */
 private epilogueFestivalDeed(kind:'activity'|'photo'){if(!this.save.completed.includes('c6m6'))return;
  const st=this.story();if(st.epilogueDone.includes('epi-festival'))return;
  const rec=this.records();rec['epi-festival:'+kind]=Date.now();
  if(rec['epi-festival:activity']&&rec['epi-festival:photo']){
   st.epilogueDone.push('epi-festival');this.applyRel({chiLan:2,baSau:1});
   this.events.emit('dialogue',{name:'Hậu truyện: Chợ sáng đèn',
    text:'Chợ Vĩnh An sáng đèn trở lại. Chị Lan treo tấm ảnh của bạn giữa sạp: "Chợ này là của người Vĩnh An — và bạn là người Vĩnh An rồi."'});
   this.syncMech('story-epilogue','epi-festival');}
  else this.toast(kind==='activity'
   ?'Hậu truyện Chợ sáng đèn: còn chụp một tấm ảnh ở khu chợ nữa.'
   :'Hậu truyện Chợ sáng đèn: còn hoàn thành một hoạt động ở khu chợ nữa.');
  this.persist();}
 private finishRun(success:boolean,reason=''){const run=this.run;if(!run||run.state==='done')return;
  run.state='done';const def=this.lastRunDef;
  // Closing the fail modal while standing on the campaign target used
  // to auto-restart the mission instantly; require leaving/E instead.
  if(!success&&run.source==='campaign')this.campaignAutoSuppressId=run.id;
  let nextMission='';
  const timeBonus=success&&run.parTime?Math.min(400,Math.max(0,Math.round((run.parTime-run.elapsed)*4))):0;
  if(success)this.addScore(timeBonus+Math.round(run.integrity*1.5));
  const ratio=run.parScore?run.score/run.parScore:1;
  const rank=!success?'—':ratio>=1.15?'S':ratio>=.9?'A':ratio>=.65?'B':'C';
  const rec=this.records();
  // A numeric/corrupt entry under a bestKey (claim-style value in an old
  // or forged save) made prev.best undefined -> best/completions NaN.
  const rawPrev=rec[run.bestKey];
  const prev=(rawPrev&&typeof rawPrev==='object'&&!Array.isArray(rawPrev))
   ?{best:Number.isFinite(rawPrev.best)?Math.max(0,rawPrev.best):0,
     completions:Number.isFinite(rawPrev.completions)?Math.max(0,Math.floor(rawPrev.completions)):0,
     rank:typeof rawPrev.rank==='string'?rawPrev.rank:''}
   :{best:0,completions:0,rank:''};
  const isNewBest=success&&run.score>prev.best;
  let reward=0,xp=0;
  if(success){const quality=.55+.45*Math.min(1,ratio);
   const repeat=run.source==='campaign'?1:prev.completions===0?1:Number.isFinite(run.repeatPct)?run.repeatPct/100:isNewBest?.6:.3;
   reward=Math.round(run.reward*quality*repeat
    *(run.source==='job'&&this.save.campaign?.choices?.oldTown==='rebuild'
      &&this.save.completed.includes('c6m4')?1.1:1)
    // Job-level bonus (pre-run level; this run's xp lands below) on
    // the base reward only — the first-clear bonus stays flat.
    *(run.jobId?1+this.jobLevelBonusPct(run.jobId)/100:1))
    // Content defs promise a first-clear bonus (25% of reward, keyed
    // reward:<id>:first); it was declared but never paid. Campaign
    // replays are zeroed by completeCampaign below, so no double-pay.
    +(prev.completions===0&&Number.isFinite(run.firstClearBonus)?run.firstClearBonus:0);
   xp=Math.round((run.xp||60)*quality*(prev.completions===0?1:.5));
   // Stored rank belongs to the best score, not the latest replay.
   rec[run.bestKey]={best:Math.max(prev.best,run.score),completions:prev.completions+1,lastAt:Date.now(),rank:isNewBest?rank:(prev.rank||rank)};}
  if(success&&run.campaign){const first=this.completeCampaign(run.campaign.m,run.campaign.idx);
   if(!first){reward=0;xp=0;}
   else{const nx=CAMPAIGN[run.campaign.idx+1];
    if(nx)nextMission=`Chương ${nx.chapter}: ${nx.title} — ${nx.objective}`;}}
  if(success&&run.jobId){const j=this.save.jobs[run.jobId]||{level:1,xp:0,done:0};
   j.done++;const prevJobLevel=j.level;
   j.xp+=Math.round(40+Math.min(1.5,ratio)*50);
   // Cap 99 matches save/room sanitizers (level 100+ shrank on reload);
   // one toast for the final level, not one per level crossed.
   while(j.level<99&&j.xp>=j.level*180){j.xp-=j.level*180;j.level++;}
   if(j.level>=99)j.xp=Math.min(j.xp,99*180-1);
   if(j.level>prevJobLevel)this.toast('Nghề lên cấp '+j.level
    +'! Thưởng nghề này +'+this.jobLevelBonusPct(run.jobId)
    +'% từ chuyến sau (tối đa +10%).');
   this.save.jobs[run.jobId]=j;if(!this.save.completed.includes(run.id))this.save.completed.push(run.id);}
  if(success&&run.source!=='campaign'&&!this.save.completed.includes(run.id))this.save.completed.push(run.id);
  if(success&&run.source==='minigame'&&Number.isFinite(run.x)&&Math.hypot(run.x-(-185),run.z-48)<70)
   this.epilogueFestivalDeed('activity');
  if(run.source==='heist'){if(run.stage?.police)this.stopPursuit(false); // escape route done/failed: units stand down, wanted stays as settled
   const bank=BANKS.find(b=>b.id===run.bankId);const l=this.life();
   if(bank){const detection01=Math.min(1,(run.maxDetection||0)/100);
    // Exactly-once settlement per attemptId: a duplicate finish path
    // returns null and pays/confiscates nothing a second time.
    const settled=applyHeistResult(l,{attemptId:run.attemptId,bank,
     approach:run.approach||'stealth',success,integrity01:run.integrity/100,
     detection01,nowMs:Date.now()});
    if(!settled){reward=0;xp=0;}
    else if(success){
     reward=0;xp=prev.completions===0?120:60;
     if(settled.wanted>0)this.toast('Mức truy nã: '+'★'.repeat(settled.wanted)+' — tránh xa ngân hàng/cảnh sát, đổi trang phục và chờ nguội.');
     // Online with a partner seat: hold the partner share back NOW,
     // before the heist-done claim below lets the server pay them —
     // otherwise both wallets keep the full take (+50% mint).
     const heldSplit=this.holdHeistSplit(bank,run.attemptId,settled.dirty);
     this.toast(heldSplit>0
      ?`Phi vụ xong: +${settled.dirty.toLocaleString('vi-VN')} xu BẨN — giữ lại ${heldSplit.toLocaleString('vi-VN')} xu để chia đồng đội, chờ máy chủ xác nhận. Phần còn lại rửa ở đầu mối mới tiêu được.`
      :`Phi vụ xong: +${settled.dirty.toLocaleString('vi-VN')} xu BẨN. Rửa tiền ở đầu mối (phí theo mức truy nã) mới tiêu được.`);
     const st=this.story();this.applyRel({trieuDuong:-1});
     if(bank.id==='bank-vinh-an'&&!st.epilogueDone.includes('epi-vault')){
      st.epilogueDone.push('epi-vault');
      if(!st.clues.includes('Hồ sơ vay ép lãi của Triều Dương'))st.clues.push('Hồ sơ vay ép lãi của Triều Dương');
      this.events.emit('dialogue',{name:this.save.completed.includes('c6m6')?'Hậu truyện':'Tuyến truyện',text:'Trong két Quỹ Vĩnh An có hồ sơ vay ép lãi của Triều Dương — đúng thứ cần để kháng siết đất chợ. Chị Lan: "Giờ thì họ không mua được hẻm nữa."'});
      this.applyRel({chiLan:2,baSau:1});}
     this.syncMech('heist-done',bank.name+' • '+settled.dirty+' xu bẩn');}
    else{
     if(settled.wanted>0)this.toast('Mức truy nã: '+'★'.repeat(settled.wanted)+' — tránh xa ngân hàng/cảnh sát, đổi trang phục và chờ nguội.');
     this.syncMech('heist-fail',bank.name);}}
   this.persist();}
  if(reward||xp)this.award(reward,xp,'');else this.persist();
  // Heist already synced heist-done/heist-fail above; the generic
  // done/fail duplicated the partner toast.
  if(run.source!=='heist')this.syncMech(success?'done':'fail',success?`${run.title} • ${run.score} điểm • hạng ${rank}`:`${run.title} • ${reason}`);
  const result={title:run.title,success,reason,score:run.score,best:success?Math.max(prev.best,run.score):prev.best,isNewBest,
   rank,reward,xp,time:Math.round(run.elapsed),maxCombo:run.maxCombo,integrity:Math.round(run.integrity),
   source:run.source,canRetry:true,swapRoles:!!run.swapRoles,role:run.stage?.role||'',parScore:run.parScore||0,nextMission};
  this.clearRun(false);this.lastRunDef=def;
  this.events.emit('result',result);
  if(success)this.audio.success();}
 chooseOption(i:number){const run=this.run,st=run?.stage;if(!run||!st||st.kind!=='choice')return;
  // Exactly once per asked choice: a stale/double click after the
  // modal closed re-entered here and, when the next stage was also a
  // choice, silently picked its option (score + story consequence)
  // before upd_choice had even asked it.
  if(!st.asked||!run.waitChoice)return;
  // The choice modal stays clickable while downed (updateRun pauses,
  // the DOM button does not): picking then advanced the stage and
  // paid story money for a player lying unconscious.
  if(this.downed)return;
  const opt=st.options[i];if(!opt)return;run.waitChoice=false;st.asked=false;
  this.addScore(120);this.toast('Đã chọn: '+opt.label);this.syncMech('choice',opt.label);
  if(run.campaign){this.save.campaign=this.save.campaign||{chapter:1,mission:0,choices:{}};
   this.save.campaign.choices=this.save.campaign.choices||{};
   // Consequence applies exactly once per story choice (rel + money).
   const applied=applyStoryChoice(this.story(),this.save.campaign.choices,opt.key,opt.value);
   if(applied.applied&&applied.toast)this.toast(applied.toast);
   if(applied.moneyDelta>0)this.award(applied.moneyDelta,0,'Triều Dương chuyển tiền');
   this.persist();}
  if(run.source==='heist'&&opt.key==='heistApproach'){run.approach=opt.value;
   if(opt.value==='loud'){const bank=BANKS.find(b=>b.id===run.bankId);
    // Loud: no sneaking past guards — alarm starts now, vault is faster to
    // force but police pressure in the escape is higher (updateLife).
    const stealthIdx=run.stages.findIndex((s:any)=>s.kind==='stealth');
    if(stealthIdx>=0&&bank)run.stages[stealthIdx]={kind:'coop',
     label:'Báo động đã kêu! Hai người cùng giữ hai hộp điện để cắt còi (một mình: khóa từng bệ)',
     pads:[{x:bank.x-9,z:bank.z+12},{x:bank.x+9,z:bank.z+12}],holdTime:2,latchTime:18,timeLimit:180};
    this.setWanted(Math.max(this.life().wanted,3));
    if(bank)this.npcs.notifyHorn(new THREE.Vector3(bank.x,0,bank.z),48);
    this.toast('Báo động ngân hàng đã kêu! Dân quanh phố tản ra, bảo vệ và cảnh sát đang tới — làm nhanh lên!');}
   else this.toast('Tiếp cận lén lút: cải trang tốt sẽ giảm khả năng bị bảo vệ nhận diện.');}
  this.stageDone();}
 // ---- content -> mechanic mapping ----
 private seqStage(label:string,variant:string,steps:string[],x:number,z:number,extra:any={}){
  return {kind:'sequence',label,variant,steps,x,z,frozen:true,speed:extra.speed||.85,zoneW:extra.zoneW||.16,...extra};}
 private cpStage(label:string,points:{x:number;z:number}[],mode:'foot'|'vehicle'|'boat',extra:any={}){
  const par=this.parFor(points,mode);
  return {kind:'checkpoints',label,points,mode,par,timeLimit:extra.timeLimit??Math.round(par*1.7),
   countdown:extra.countdown??(mode==='vehicle'?3:0),radius:mode==='vehicle'?7:4.5,...extra};}
 private carryStage(label:string,pickup:any,drops:any[],extra:any={}){
  const pts=[pickup,...drops];const par=this.parFor(pts,extra.vehicleOk?'vehicle':'foot');
  return {kind:'carry',label,pickup,drops,par,phase:'pickup',timeLimit:extra.timeLimit??Math.round(par*1.8),...extra};}
 campaignRunDef(m:any,idx:number){const x=m.x,z=m.z;const mech=m.mechanic;let stages:any[]=[];let parScore=600;
  const plaza=[{x:0,z:30},{x:14,z:28},{x:34,z:12},{x:0,z:24}];
  switch(true){
   case mech==='mang hàng'||mech==='giao hàng'||mech==='giao hàng mưa':{
    // Authored pickup/deliver points from play.stages: the old x+46/z+34
    // offset put c5m3's drop in the boat-dock pool and c2m4's pickup at
    // the delivery door (backwards). First stage = pickup, last = deliver.
    const ps=m.play.stages;const pickup=ps[0],deliver=ps[ps.length-1];
    stages=[this.carryStage('Nhận hàng tại điểm đánh dấu, mang tới nơi giao — đừng làm vỡ',
     {x:pickup.x,z:pickup.z},[{x:deliver.x,z:deliver.z}],{fragile:true,vehicleOk:mech!=='giao hàng'})];
    // 1-drop carry max score is ~530 (drop 280 + integrity 150 + time
    // bonus <=100 at parTime 25): par 520 made S (598) unreachable.
    parScore=440;break;}
   case mech==='lái xe'||mech==='lái đèo':
    stages=[this.cpStage(mech==='lái đèo'?'Lái qua các checkpoint trên đèo, giữ xe nguyên vẹn':'Lái xe qua các checkpoint tới tiệm',
      mech==='lái đèo'?[{x:-35,z:-205},{x:-20,z:-232},{x:-8,z:-262},{x:18,z:-252}]:[{x:-120,z:24},{x:-170,z:26},{x,z}],
      'vehicle',{precision:true}),{kind:'park',label:'Đỗ xe gọn trong ô đánh dấu, đúng hướng',x:x+6,z,yaw:.6,timeLimit:60}];parScore=750;break; // park bay at z (z+8 was inside the repair-shop building)
   case mech==='đua'||mech==='đua checkpoint':{
    const pts=[{x:205,z:82},{x:218,z:118},{x:230,z:150},{x:222,z:172},{x:210,z:105},{x:205,z:82}]; // return leg on coastal road, not through beach huts/boardwalk
    stages=[this.cpStage(m.play.mechanicType==='drift-checkpoint-race'?'Đua checkpoint ven biển: drift qua cua (Space + đánh lái), về trước Vy':'Đua checkpoint ven biển — về đích trước đối thủ Vy',pts,'vehicle',{rival:true,precision:false,drift:m.play.mechanicType==='drift-checkpoint-race'})];
    parScore=900;break;}
   case mech==='chụp ảnh':
    stages=[{kind:'photo',label:'Đứng đúng góc, căn khung hình rồi bấm E để chụp',frozen:true,
     points:[{x,z,label:m.title}],timeLimit:180}];parScore=420;break;
   case mech==='khám phá'||mech==='bí mật'||mech==='sinh tồn':{
    // Depth by authored mechanicType, not one generic scan for all:
    // photo missions shoot, home-setup furnishes, stealth-search sneaks
    // past guards, search-clues hunts, camp cooks after the survey.
    const mt=m.play.mechanicType;
    if(mt==='golden-hour-photo'||mt==='waterfall-photo')stages=[{kind:'photo',
     label:mt==='waterfall-photo'?'Chụp thác Hải Vân cùng cầu vồng hơi nước':'Canh hoàng hôn Vịnh Lam, căn khung rồi bấm E chụp',
     frozen:true,points:[{x,z,label:m.title}],timeLimit:240}];
    else if(mt==='home-setup')stages=[this.seqStage('Kê giường, bàn, đèn cho phòng nhỏ (E đúng vùng xanh)','needle',
      ['Kê giường','Kê bàn','Treo đèn'],x,z,{speed:.8}),
     {kind:'photo',label:'Chụp góc phòng đầu tiên của hai đứa',frozen:true,
      points:[{x:x-2,z:z-2,label:'Phòng nhỏ'}],timeLimit:180}];
    else if(mt==='stealth-search')stages=[{kind:'stealth',
     label:'Lẻn khảo sát kỷ vật trong nhà cổ — tránh tầm nhìn bảo vệ (Ctrl ngồi xổm)',
     entry:{x:x+18,z:z+14},points:[{x:x+4,z:z+4},{x,z}],exit:{x:x+22,z:z+18},timeLimit:300,
     guards:[{x:x+6,z:z+4,yaw:2.6,patrol:[{x:x+10,z:z-6},{x:x-8,z:z+8}]},
             {x:x-14,z:z+16,yaw:.4,patrol:[{x:x-18,z:z+4},{x,z:z+18}]}]}];
    else if(mt==='search-clues')stages=[{kind:'hunt',
     label:'Lần theo manh mối ở trạm dừng chân cũ: hỏi NPC (E), máy đo nóng/lạnh dẫn tới chìa khóa kho',
     item:{x:x+4,z:z-4},returnTo:{x,z},timeLimit:360}];
    else stages=[{kind:'scan',label:'Khảo sát 3 dấu vết quanh khu vực (đứng trong vòng sáng)',
      points:this.ptsAround(x,z,3,9,idx),timeLimit:240}];
    if(mech==='sinh tồn')stages.push(this.seqStage('Nấu bữa tối cắm trại: giữ nhiệt trong vùng xanh','cook',
      ['Nhóm lửa','Nấu canh','Nướng cá'],x,z,{duration:16}));
    parScore=560;break;}
   case mech==='hội thoại':
    stages=[{kind:'escort',mode:'lead',label:'Đi cùng '+m.npc+', đừng để tụt lại phía sau',npcName:m.npc,
      from:{x,z},to:{x:x+24,z:z+18},route:[{x:x+10,z:z+6},{x:x+22,z:z+2},{x:x+24,z:z+18}],timeLimit:180}];parScore=480;break;
   case mech==='giải đố':
    if(m.play.mechanicType==='citywide-clues')stages=m.play.stages.slice(0,3).map((sp:any,i:number)=>
     this.seqStage('Manh mối '+(i+1)+'/3 khắp thành phố: ghi nhớ dấu khắc rồi nhập lại (1–4)','memory',
      ['Đọc dấu khắc '+(i+1)],sp.x,sp.z,{memLen:5}));
    else stages=[this.seqStage('Ghi nhớ thứ tự dấu khắc rồi nhập lại bằng phím 1–4','memory',
      ['Đọc dấu khắc'],x,z,{memLen:4+Math.min(3,m.chapter-1)})];parScore=500;break;
   case mech==='co-op'||mech==='co-op đồng bộ'||mech==='cứu hộ co-op':
    if(mech==='cứu hộ co-op')stages=[{kind:'escort',mode:'rescue',label:'Tìm người mắc kẹt và đưa về trạm an toàn',
      npcName:'Người mắc kẹt',from:{x:32,z:-242},to:{x,z},timeLimit:300}];
    else stages=[{kind:'coop',label:'Hai người cùng đứng lên hai bệ kích hoạt (một mình: giữ bệ đầu để khóa)',
      pads:[{x:x-7,z},{x:x+7,z}],holdTime:2.5,latchTime:14,timeLimit:240}];
    parScore=650;break;
   case mech==='lựa chọn':
    stages=[{kind:'choice',label:'Quyết định tương lai khu phố cũ',x,z,frozen:true,options:[
      {label:'Giữ chợ cũ',desc:'Bảo tồn hẻm và tiểu thương, thành phố giữ hồn cũ.',key:'oldTown',value:'preserve-market'},
      {label:'Xây khu mới',desc:'Hiện đại hóa, nhiều việc làm nhưng mất một phần ký ức.',key:'oldTown',value:'rebuild'}]},
     {kind:'coop',label:'Cùng kích hoạt đài phun nước để khánh thành quyết định',
      pads:[{x:-7,z:44},{x:7,z:44}],holdTime:2.5,latchTime:14,timeLimit:240}];parScore=700;break;
   case mech==='thuyền':
    stages=[this.cpStage('Lên thuyền ở bến An Bình (phím F) rồi lái qua các phao trên vịnh, đón người mắc kẹt',[{x:-190,z:220},{x:-160,z:225},{x:-120,z:220},{x:-190,z:220}],'boat',{radius:9,timeLimit:240})];
    parScore=640;break; // max ~760: par 700 put S (805) out of reach
   case mech==='nghề':
    stages=[this.seqStage('Ca làm việc: bấm E đúng vùng xanh cho từng công đoạn','needle',
      ['Nhận đơn','Kiểm hàng','Đóng gói','Bàn giao'],x,z,{speed:.95})];parScore=560;break;
   case mech==='sự kiện':
    stages=[this.seqStage('Bắt nhịp lễ hội: bấm E đúng nhịp đèn','rally',['Bắt nhịp'],x,z,{target:8,speed:1.05})];parScore=640;break;
   case mech==='thời tiết'||mech==='đêm'||mech==='thời gian':{
    const mt=m.play.mechanicType;
    if(mt==='timed-arrival')stages=[{kind:'photo',
     label:'Chụp khoảnh khắc đèn tháp Ánh Dương vừa sáng',frozen:true,
     points:[{x,z,label:'Tháp lên đèn'}],timeLimit:240}];
    else if(mt==='blackout-delivery')stages=[this.carryStage(
     'Nhận đèn bão, mang tới 3 sạp có người già chờ trong chợ tối',
     {x:x+10,z:z-6},[{x:x-12,z:z+10},{x,z:z+14},{x:x+15,z:z+18}],{fragile:true})];
    else stages=[{kind:'scan',label:'Neo container và kiểm tra 3 điểm trọng yếu ở cảng trước bão',
      points:m.play.stages.map((s:any)=>({x:s.x,z:s.z})),timeLimit:300}];
    parScore=520;break;}
   case mech==='đường tắt':
    stages=[this.cpStage('Chạy tắt qua hẻm Vĩnh An qua các cổng sáng',
      [{x:-185,z:82},{x:-196,z:66},{x:-188,z:52},{x:-185,z:40}],'foot')];parScore=580;break;
   default: // di chuyển / hồi kết / free roam: tour checkpoint thật có tính giờ
    if(m.id==='c1m1'){
     // First mission must not fail on the clock (authored design: meet
     // at the plaza, no fail condition, par 180s). The generic
     // ptsAround tour put checkpoint 0 inside a tree/cafe cluster and
     // routed through the planter ring, so new players snagged on
     // props until the 43s timer ran out. Hand-place the tour through
     // the cardinal gaps of the planter ring, no time limit, and a
     // 3s countdown grace after the opening dialogue. The south point
     // (0,36) is LAST: first, it sat inside its own radius at the
     // auto-start trigger (z<38) and completed free after countdown.
     stages=[this.cpStage('Đi một vòng quanh đài phun nước, qua các điểm sáng',
      [{x:-16,z:24},{x:0,z:12},{x:16,z:24},{x:0,z:36}],'foot',
      {timeLimit:0,countdown:3,radius:5})];parScore=520;break;}
    stages=[this.cpStage(m.objective,mech==='free roam'?plaza:this.ptsAround(x,z,3,18,idx+1),'foot')];parScore=500;}
  const parTime=stages.reduce((a,s)=>a+(s.par||90),0);
  const sc=STORY_CHOICES.find(c=>c.missionId===m.id);
  if(sc&&!VALID_CHOICES[sc.key]?.includes(this.save.campaign?.choices?.[sc.key]||''))
   stages.push({kind:'choice',label:sc.label,options:sc.options.map(o=>
    ({label:o.label,desc:o.desc,key:sc.key,value:o.value}))});
  return {id:m.id,source:'campaign',title:`Chương ${m.chapter}: ${m.title}`,objective:m.objective,
   reward:m.reward,xp:m.play.reward.xp,firstClearBonus:m.play.reward.firstClearBonus,parScore,parTime,stages,bestKey:'campaign:'+m.id,campaign:{m,idx}};}
 jobRunDef(job:any,side:any){const lvl=Number(side.id.split('-').pop())||1;const x=side.x,z=side.z;
  const tight=1-(lvl-1)*.07;let stages:any[]=[];let parScore=650;
  // Side tiers whose authored mechanic differs from the job base must
  // PLAY that mechanic: the job-only switch made "tủ lạnh hai người
  // khiêng" a vehicle delivery, "bé lạc đoàn" a tour escort, "khơi
  // rãnh thoát nước" a harvest and "đoàn khách hai xe" a solo taxi.
  const mt=side.play?.mechanicType||'';const item=side.play?.params?.item||side.title;
  // Content anchors some tiers at the place their objective names
  // (SIDE_ANCHOR_OVERRIDE: rescue-1 phố đi bộ, rescue-2 bãi đỗ,
  // rescue-3 bãi cát, rescue-6 quảng trường, farm-1 vườn) and
  // retargets single stages (farm-1/2 deliver -> chợ An Bình).
  // The runtime used to ignore all of it: every rescue tier drove
  // to the pass (-28,-196) and every farm tier harvested a 26m
  // ring around the garden centre. An anchor off the formula grid
  // is authored; formula tiers (rescue-4/5 on the pass) keep the
  // old route. Corrupt/missing content stages fall back the same
  // way the tour route does (r49) — never a NaN waypoint.
  const authoredAnchor=x!==job.x+(((lvl-1)*37)%41)-20
   ||z!==job.z+(((lvl-1)*53)%41)-20;
  const cStages=(Array.isArray(side.play?.stages)?side.play.stages:[])
   .filter((s:any)=>s&&Number.isFinite(s.x)&&Number.isFinite(s.z));
  const cStage=(kind:string)=>cStages.find((s:any)=>s.kind===kind);
  if(side.id==='side-delivery-4')stages=[{kind:'hunt',label:'Địa chỉ chỉ ghi số nhà cũ: hỏi dân hẻm (E), máy đo nóng/lạnh dẫn tới đúng cửa giao gói thuốc',
     item:{x:x+24,z:z+18},returnTo:{x,z},timeLimit:360}];
  else if(side.id==='side-farm-6')stages=[{kind:'scan',label:'Trồng giống cà chua mới: xử lý 5 luống, tưới đúng lịch (đứng trong vòng sáng)',
     points:this.ptsAround(x,z,5,13,lvl),timeLimit:360}];
  // Tier 3 objective is a delivery (rau mới cắt -> chợ Vĩnh An lúc chợ
  // vừa họp), not another harvest: the generic farm case built 7 harvest
  // rows then carried the basket to chợ An Bình, the wrong market.
  else if(side.id==='side-farm-3')stages=[this.carryStage(
     'Nhận rau mới cắt tại vườn, đưa ra chợ Vĩnh An lúc chợ vừa họp — giữ rau tươi, đừng dập lá',
     {x:-248,z:150},[{x:-185,z:58}],{fragile:true,vehicleOk:true,timeLimit:300})];
  else if(side.id==='side-tour-6')stages=[
     {kind:'escort',mode:'follow',label:'Dẫn đoàn nhà báo qua các điểm kể chuyện',npcName:'Đoàn nhà báo',
      from:{x:0,z:30},to:{x:62,z:40},stops:[{x:14,z:28},{x:34,z:12},{x:62,z:40}],timeLimit:420},
     this.seqStage('Trả lời câu hỏi lịch sử phố: ghi nhớ rồi nhập lại (1–4)','memory',['Nghe câu hỏi'],62,40,{memLen:4})];
  else if(side.id==='side-tour-5')stages=[{kind:'coop',label:'Chia đoàn làm hai: hai bệ hẹn ở tháp Ánh Dương (một mình: khóa bệ đầu rồi sang bệ kia)',
     pads:[{x:-7,z:24},{x:7,z:24}],holdTime:2.5,latchTime:14,timeLimit:360},
    this.cpStage('Cả đoàn hội quân ở tháp Ánh Dương',[{x:34,z:-16}],'foot')];
  else if(side.id==='side-transport-5')stages=[
     this.seqStage('Xếp nửa kiện máy lên xe: canh đúng vùng xanh','needle',['Cẩu hàng','Chằng dây','Kiểm tra tải'],205,-52,{speed:.85}),
     this.carryStage('Chở nửa kiện máy tới nơi lắp — hẹn xe bạn tới cùng lúc, lái chậm tránh va chạm',{x:205,z:-52},[{x:60,z:10}],{fragile:true,vehicleOk:true,transport:true})];
  else if(side.id==='side-repair-5')stages=[
     this.seqStage('Sửa ba xe đoàn phượt: chẩn đoán từng xe rồi sửa đúng công đoạn','diagnose',['Xe 1','Xe 2','Xe 3'],-196,22,{speed:.9}),
     this.cpStage('Chạy thử xe sau sửa qua các checkpoint',[{x:-196,z:22},{x:-170,z:44},{x:-196,z:22}],'vehicle',{precision:true})];
  else   if(mt==='carry-stack')stages=[this.carryStage('Khiêng bộ '+item+' tới nơi — không dùng xe, giữ thăng bằng, tránh va chạm',
    {x,z},this.ptsAround(x,z,1,34,lvl),{fragile:true,vehicleOk:false})];
  else if(mt==='carry-timed')stages=[this.carryStage('Giao '+item+' qua đường tắt, hàng nguyên vẹn (nhanh được điểm thưởng)',
    {x:14,z:28},this.ptsAround(x,z,1,55,lvl),{fragile:true,vehicleOk:true})];
  else if(mt==='search-pet'||mt==='lost-and-found'&&job.id==='repair')
   // tour-4: bé tách đoàn Ở CHỢ (anchor r45C -185,48) — công thức
   // offset đặt bé ở (-172,22), 29m phía bắc chợ; neo quanh chợ
   // đúng điểm search của content (-173,56), khô/ngoài collider.
   stages=[{kind:'hunt',label:'Lần theo manh mối tìm '+item+': hỏi NPC (E), máy đo nóng/lạnh dẫn đường',
     item:side.id==='side-tour-4'?{x:-173,z:56}
      :{x:x+((lvl*47)%70)-35,z:z+((lvl*31)%60)-30},returnTo:{x,z},timeLimit:360}];
  // Cleanup count comes from params (farm tier 4 authors ditches:5) and
  // the points ring the farm itself, not the side-mission anchor offset
  // toward the canal/dock pool. (Tier 4 already scanned; it never built
  // the 8 harvest rows — the count/anchor were the mismatch.)
  else if(mt==='cleanup'){const ditches=Number(side.play?.params?.ditches);
   const n=Number.isFinite(ditches)&&ditches>0?Math.floor(ditches):5;
   stages=[{kind:'scan',label:'Khơi thông '+item+': xử lý '+n+' rãnh thoát nước quanh vườn (đứng trong vòng sáng)',
     // 13m ring: at 16m the west ditch points landed in the canal
     // and setupStage's dry snap displaced them ~6m off the rows.
     points:this.ptsAround(job.id==='farm'?-248:x,job.id==='farm'?150:z,n,13,lvl),timeLimit:360}];}
  // rescue-6's parade is anchored at the festival plaza with
  // authored talk/escort/deliver points east along the phố; the
  // generic 42m ring around the anchor looped the convoy through
  // (-42,40)/(-11,-11) across the plaza blocks. Drive the
  // authored points in order, slow. Other escort tiers (taxi-4,
  // transport-6) sit on the formula grid and keep the ring.
  else if(mt==='escort'&&job.id==='rescue'&&authoredAnchor&&cStages.length>=2)
   stages=[this.cpStage('Tập kết cùng '+item+' rồi dẫn đoàn diễu hành, xe trục trặc xử lý tại chỗ, lái chậm giữ đoàn không bị cắt',
     cStages.map((s:any)=>({x:s.x,z:s.z})),'vehicle',{precision:true,speedCap:14})];
  else if(mt==='escort')stages=[this.cpStage('Dẫn '+item+' qua các mốc, lái chậm giữ đoàn không bị cắt',
     this.ptsAround(x,z,4,42,lvl),'vehicle',{precision:true,speedCap:16})];
  else if(mt==='rescue-escort')stages=[
     this.cpStage('Tới xe mắc kẹt thứ nhất',[{x:-28,z:-196}],'vehicle'),
     this.seqStage('Cứu xe thứ nhất: bấm E đúng vùng xanh','needle',['Kích điện','Thay lốp','Nổ máy thử'],-28,-196,{speed:.9}),
     this.cpStage('Sang xe mắc kẹt thứ hai rồi dẫn cả hai về trạm, lái chậm',[ {x:-8,z:-240},{x:-20,z:-215}],'vehicle',{precision:true,speedCap:14})];
  else if(mt==='photo-guess')stages=[{kind:'hunt',label:'Tìm '+item+' theo ảnh chụp: hỏi NPC (E), máy đo nóng/lạnh dẫn đường',
     item:{x:x+((lvl*47)%70)-35,z:z+((lvl*31)%60)-30},returnTo:{x,z},timeLimit:360}];
  if(stages.length){parScore=stages.length===1?(stages[0].kind==='carry'?440:640):720; // single-stage authored (rescue-6 parade max ~790): par 720 put S out of reach
   if(!stages[0].label.includes(side.title))stages[0].label=side.title+' — '+stages[0].label;
   return {id:side.id,source:'job',title:side.title,objective:side.objective,reward:side.reward,xp:side.play.reward.xp,firstClearBonus:side.play.reward.firstClearBonus,x,z,
    parScore,parTime:stages.reduce((a,st)=>a+(st.par||120),0),stages,bestKey:'job:'+side.id,jobId:job.id,repeatPct:side.play.reward.repeatPct};}
  switch(job.id){
   case 'delivery':stages=[this.carryStage('Nhận kiện hàng dễ vỡ, giao qua '+Math.min(3,lvl)+' điểm dừng',
     {x:14,z:28},this.ptsAround(x,z,Math.min(3,lvl),55,lvl),{fragile:true,vehicleOk:true})];
    // Par by drop count: tier 1 (1 drop, max ~530) at the shared 650
    // could not reach even A (585); 3-drop tiers keep a real par.
    parScore=440+(Math.min(3,lvl)-1)*160;break;
   case 'taxi':{const drops=[{x:92,z:58},{x:205,z:82},{x:-8,z:-120},{x:-185,z:48},{x:218,z:150},{x:34,z:-16}];
    // taxi-5 'Đón khách ở cảng': anchor content (160,-30) neo lùi cho
    // offset chặng content, runtime pickup=anchor đón khách cách cảng
    // (205,-52) 50m giữa đường. Đón đúng bến cảng (điểm transport).
    stages=[{kind:'taxi',label:'Đón khách rồi lái êm tới điểm đến — phanh gấp, va chạm làm khách hoảng',
     pickup:lvl===5?{x:205,z:-52}:{x,z},drop:drops[lvl-1],timeLimit:Math.round((240+lvl*35)*tight)}];parScore=700;break;}
   case 'repair':stages=[this.seqStage('Chẩn đoán bệnh xe rồi sửa đúng công đoạn','diagnose',['Siết bu-lông','Căn chỉnh','Kiểm tra lại'],-196,22,{speed:.8+lvl*.06}),
     this.cpStage('Chạy thử xe sau sửa qua các checkpoint',[{x:-196,z:22},{x:-170,z:44},{x:-196,z:22}],'vehicle',{precision:true})];parScore=820;break;
   case 'rescue':{
    // Authored-anchor tow tiers work where the objective says:
    // reach the stranded vehicle, do the job on foot beside it,
    // then lead it to the content safe point — labels and points
    // straight from play.stages (reach/hold/escort). rescue-4 is
    // the pass tier (formula anchor) and keeps the pass route.
    const reach=cStage('reach'),hold=cStage('hold'),safe=cStage('escort');
    if(authoredAnchor&&reach&&hold&&safe){
     const task=side.play?.params?.task;
     const steps=task==='thay-lop'?['Kích xe','Tháo lốp xẹp','Lắp lốp dự phòng','Siết ốc']
      :task==='cau-binh'?['Kẹp cực dương','Kẹp cực âm','Nổ máy thử']
      :side.play?.params?.surface==='cat'?['Móc cáp kéo','Kéo thẳng, giữ góc','Đưa xe lên mặt cứng']
      :['Kích điện','Thay lốp','Nổ máy thử'];
     stages=[this.cpStage(reach.label,[{x:reach.x,z:reach.z}],'vehicle'),
      this.seqStage(hold.label+': bấm E đúng vùng xanh','needle',steps,hold.x,hold.z,{speed:.9}),
      this.cpStage(safe.label,[{x:safe.x,z:safe.z}],'vehicle',{precision:true,speedCap:14})];}
    else stages=[this.cpStage('Tới hiện trường xe hỏng trên đèo',[{x:-28,z:-196}],'vehicle'),
     this.seqStage('Kích ắc quy / thay lốp: bấm E đúng vùng xanh','needle',['Kích điện','Thay lốp','Nổ máy thử'],-28,-196,{speed:.9}),
     this.cpStage('Dẫn xe về trạm, lái chậm và giữ khoảng cách',[{x:-20,z:-215},{x:-8,z:-240}],'vehicle',{precision:true,speedCap:14})];
    parScore=850;break;}
   case 'photo':{const spots=[{x:218,z:168,label:'Hoàng hôn Vịnh Lam'},{x:0,z:33,label:'Quảng trường Ánh Dương'},
     {x:-185,z:58,label:'Chợ Vĩnh An'},{x:238,z:150,label:'Cầu tàu Vịnh Lam'},
     {x:-225,z:185,label:'Đồng lúa An Bình'},{x:-8,z:-262,label:'Đèo Hải Vân'}];
    // Single-subject tiers are anchored at their subject (quán
    // cô Ba, cầu tàu, chợ đêm, bãi biển, đèo) with one authored
    // photo stage; the cumulative spot list made tier 1 shoot
    // the beach + plaza instead of the breakfast quán. Only
    // tier 6 (params.districts:6) shoots the six-district set.
    const shot=cStage('photo');
    const districts=Number(side.play?.params?.districts);
    if(authoredAnchor&&shot&&!(districts>1)){
     stages=[{kind:'photo',label:'Chụp '+item+' — ánh sáng đẹp cho điểm cao',frozen:true,
      timeLimit:270,points:[{x:shot.x,z:shot.z,label:item}]}];parScore=580;}
    else{const n=Number.isFinite(districts)&&districts>1
      ?Math.min(6,Math.floor(districts)):Math.min(6,lvl+1);
     stages=[{kind:'photo',label:'Chụp '+n+' góc theo yêu cầu — ánh sáng đẹp cho điểm cao',frozen:true,timeLimit:180+n*90,
      points:spots.slice(0,n)}];parScore=420+n*160;}
    break;}
   case 'tour':{
    // tour-1/2/3 author play.route (named stops in the objective's
    // district, count=params.stops): walk that route in order,
    // meeting the group at the content anchor (talk stage), instead
    // of the generic plaza loop every tier used to share. A missing
    // or corrupt route falls back to the generic loop, never to a
    // zero-stop escort softlock.
    const authored=(Array.isArray(side.play?.route)?side.play.route:[])
     .filter((p:any)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.z));
    if(authored.length>=2){
     const stops=authored.map((p:any)=>({x:p.x,z:p.z,label:String(p.label||'')}));
     stages=[{kind:'escort',mode:'follow',routeStops:true,count:stops.length,
      label:'Dẫn khách qua '+stops.length+' điểm kể chuyện, đừng bỏ khách lại',
      npcName:'Khách du lịch',from:{x,z},to:{x:stops[stops.length-1].x,z:stops[stops.length-1].z},
      stops,timeLimit:300+lvl*60}];}
    else{const route=[{x:14,z:28},{x:34,z:12},{x:62,z:40},{x:92,z:58},{x:150,z:66},{x:205,z:95}];
     const stops=route.slice(0,Math.min(6,lvl+2));
     stages=[{kind:'escort',mode:'follow',label:'Dẫn khách qua '+stops.length+' điểm kể chuyện, đừng bỏ khách lại',
      npcName:'Khách du lịch',from:{x:0,z:30},to:stops[stops.length-1],stops,timeLimit:300+lvl*60}];}
    parScore=560+lvl*90;break;}
   case 'fishing':stages=[{kind:'fishing',label:'Câu đủ '+Math.min(5,2+lvl)+' con cá ở cầu tàu',x:238,z:176,frozen:true,
     catches:Math.min(5,2+lvl),timeLimit:300}];parScore=700;break;
   case 'transport':stages=[this.seqStage('Xếp container lên xe: canh đúng vùng xanh','needle',['Cẩu hàng','Chằng dây','Kiểm tra tải'],205,-52,{speed:.85}),
     this.carryStage('Chở container tới kho — hàng nặng, lái chậm, tránh va chạm',{x:205,z:-52},lvl>=4?[{x:150,z:-20},{x:60,z:10},{x:-60,z:20}]:[{x:150,z:-20},{x:60,z:10}],{fragile:true,vehicleOk:true,transport:true})];parScore=880;break;
   case 'farm':{ // Tier 1 authors rows:4 / objective 'Cắt rau 4 luống' —
     // the flat 4+lvl built 5 harvest points against that objective.
     // Remaining harvest tiers label by their own crop: tier 2 hái xoài
     // and tier 5 gặt lúa both read 'thu hoạch N luống rau' before.
     const rows=Number(side.play?.params?.rows);
     const n=Number.isFinite(rows)&&rows>0?Math.floor(rows):4+lvl;
     const label=Number.isFinite(rows)&&rows>0?'Cắt rau '+n+' luống theo thứ tự'
      :side.play?.params?.rhythmWork?'Gặt và bó lúa chín qua '+n+' điểm, giữ nhịp đều cả buổi'
      :side.play?.params?.ripeOnly?'Hái xoài chín tới qua '+n+' điểm, quả xanh để lại trên cây'
      :'Thu hoạch '+item+' qua '+n+' điểm theo thứ tự';
     // Harvest where the tier's collect stage sits (farm-1 vườn
     // (-248,150), farm-2 xoài (-231,142), farm-5 lúa (-243,137)),
     // inside its authored radius — the old 26m ring around the
     // garden centre put points in the canal for every tier.
     // Carry pickup is the content carry point; the drop reads
     // the content deliver point only when that stage names chợ
     // An Bình (farm-1/2, retargeted r53) — farm-5's formula
     // deliver (-179,117) sits in the canal, so it keeps the
     // market drop. Missing/corrupt stages keep the garden route.
     const collect=cStage('collect'),carry=cStage('carry'),deliver=cStage('deliver');
     const cx=collect?collect.x:-248,cz=collect?collect.z:150;
     // ptsAround spreads 0.75–1.14x the ring (plus rounding), so
     // 0.8x keeps every harvest point inside the collect radius.
     const ring=collect&&Number.isFinite(collect.radius)&&collect.radius>0
      ?collect.radius*.8:26;
     const pickup=carry?{x:carry.x,z:carry.z}:{x:-248,z:150};
     const drop=deliver&&String(deliver.label||'').includes('chợ An Bình')
      ?{x:deliver.x,z:deliver.z}:{x:-200,z:193};
     stages=[this.cpStage(label,this.ptsAround(cx,cz,n,ring,lvl),'foot'),
      this.carryStage('Mang sọt nông sản ra chợ An Bình',pickup,[drop],{fragile:false})];
     parScore=720;break;}
   case 'lost':stages=[{kind:'hunt',label:'Lần theo manh mối: hỏi NPC (E), máy đo nóng/lạnh dẫn tới đồ thất lạc',
     // lost-3 'Máy ảnh ở cầu tàu': công thức offset đặt máy ảnh ở
     // (190,153), 43m trong đất liền; đặt trên sàn cầu tàu (233,156)
     // — dryPoint giữ nguyên (tâm cầu 238 bị đẩy ra mép 242,8).
     item:lvl===3?{x:233,z:156}
      :{x:x+((lvl*47)%70)-35,z:z+((lvl*31)%60)-30},returnTo:{x,z},timeLimit:300}];parScore=680;break;
   default:stages=[this.cpStage(side.objective,this.ptsAround(x,z,3,30,lvl),'foot')];}
  if(stages[0]&&!stages[0].label.includes(side.title))stages[0].label=side.title+' — '+stages[0].label;
  return {id:side.id,source:'job',title:side.title,objective:side.objective,reward:side.reward,xp:side.play.reward.xp,firstClearBonus:side.play.reward.firstClearBonus,x,z,
   parScore,parTime:stages.reduce((a,s)=>a+(s.par||120),0),stages,bestKey:'job:'+side.id,jobId:job.id,repeatPct:side.play.reward.repeatPct};}
 minigameRunDef(m:any){const i=Number(m.id.split('-')[1])||0;const x=m.x,z=m.z;let stages:any[]=[];let parScore=650;
  switch(i){
   case 0:stages=[{kind:'hide-seek',label:'Tìm 3 NPC đang trốn quanh quảng trường (tới gần rồi bấm E)',x,z,timeLimit:180,soloSeek:true}];break;
   case 1:stages=[{kind:'chase',label:'Đuổi bắt kẻ trộm chạy trốn — chạm vào để bắt',from:{x,z},speed:5.6,timeLimit:90}];parScore=700;break;
   case 2:stages=[this.cpStage('Đua checkpoint ven biển — về đích trước đối thủ Vy',[{x:205,z:82},{x:218,z:118},{x:230,z:150},{x:222,z:172},{x:205,z:82}],'vehicle',{rival:true})];parScore=850;break;
   case 3:stages=[this.cpStage('Đua đèo Hải Vân — cua gắt, giữ xe nguyên vẹn, về trước Vy',[{x:-35,z:-205},{x:-20,z:-232},{x:-8,z:-262},{x:18,z:-252},{x:28,z:-248}],'vehicle',{precision:true,rival:true})];parScore=900;break;
   case 4:stages=[this.cpStage('Drift qua các cổng: giữ Space + đánh lái để tích điểm drift',[{x:34,z:-20},{x:62,z:8},{x:34,z:36},{x:0,z:24}],'vehicle',{drift:true,timeLimit:150})];parScore=800;break;
   case 5:stages=[{kind:'park',label:'Đỗ xe vào ô hẹp đúng hướng, không chạm vạch',x,z,yaw:.6,timeLimit:75}];parScore=500;break;
   case 6:stages=[this.cpStage('Parkour phố cũ: chạy và nhảy qua các cổng hẻm (Space nhảy qua cổng)',[{x:-185,z:82},{x:-196,z:66},{x:-188,z:52},{x:-205,z:40},{x:-185,z:30}],'foot',{parkour:true})];parScore=780;break; // max ~930: S at 850 was 978, unreachable
   case 7:stages=[{kind:'fishing',label:'Thi câu cá: câu 3 con, cá to điểm cao',x:238,z:176,frozen:true,catches:3,timeLimit:240}];break;
   case 8:stages=[this.seqStage('Ném bóng rổ: canh lực rồi canh góc (E hai lần)','shot',['Canh lực','Canh góc'],x,z,{shots:5})];parScore=750;break;
   case 9:stages=[this.cpStage('Rê bóng qua các cọc',this.ptsAround(x,z,4,14,3),'foot'),
     this.seqStage('Sút bóng: canh lực và góc','shot',['Canh lực','Canh góc'],x,z,{shots:3})];parScore=800;break;
   case 10:stages=[this.seqStage('Cầu lông: đỡ cầu đúng nhịp, giữ chuỗi dài nhất','rally',['Đỡ cầu'],x,z,{target:10,speed:1.1})];parScore=800;break;
   case 11:stages=[{kind:'hunt',label:'Săn kho báu: máy đo nóng/lạnh + đào khi đủ gần (giữ E)',item:{x:-228,z:58},returnTo:{x,z},timeLimit:300}];break;
   case 12:stages=[{kind:'photo',label:'Ảnh bí ẩn chụp ở Vịnh Lam — tới đúng nơi và chụp lại góc đó',frozen:true,timeLimit:300,
     points:[{x:218,z:168,label:'Góc ảnh bí ẩn'}]}];parScore=450;break;
   case 13:stages=[{kind:'photo',label:'Thi chụp ảnh: 2 góc đẹp nhất thành phố',frozen:true,timeLimit:300,
     points:[{x:0,z:33,label:'Quảng trường'},{x:218,z:168,label:'Vịnh Lam'}]}];parScore=700;break;
   case 14:stages=[this.cpStage('Vượt chướng ngại vật phố cũ',[{x:-185,z:66},{x:-196,z:52},{x:-185,z:40},{x:-170,z:52}],'foot')];parScore=600;break;
   case 15:stages=[this.carryStage('Giao hàng đối kháng: giao nhanh hơn, hàng nguyên vẹn hơn',{x:14,z:28},[{x:92,z:58},{x:0,z:24}],{fragile:true,vehicleOk:true})];parScore=680;break; // 2-drop max ~810: S at 800 was 920
   case 16:stages=[this.cpStage('Lái chính xác: qua cổng, không va chạm',[{x:24,z:48},{x:48,z:30},{x:24,z:8},{x:0,z:24}],'vehicle',{precision:true})];parScore=760;break;
   case 17:stages=[this.cpStage('Mê cung Phố Cũ: qua các cổng hẻm theo thứ tự',[{x:-198,z:66},{x:-214,z:52},{x:-196,z:36},{x:-180,z:48},{x:-185,z:66}],'foot')];break;
   case 18:stages=[{kind:'hunt',label:'Tìm đồ vật bị giấu quanh chợ',item:{x:-168,z:74},returnTo:{x,z},timeLimit:240}];break;
   case 19:stages=[{kind:'coop',label:'Hành trình phối hợp: hai bệ kích hoạt hai đầu quảng trường',
      pads:[{x:-14,z:30},{x:14,z:30}],holdTime:3,latchTime:16,timeLimit:240},
     this.cpStage('Cùng về đích ở phố đi bộ',[{x:48,z:44},{x:92,z:58}],'foot',{dual:true})];parScore=850;break;
   default:stages=[this.cpStage(m.rules,this.ptsAround(x,z,3,24,i),'foot')];}
  return {id:m.id,source:'minigame',title:m.name,objective:m.rules,reward:m.reward,xp:m.play.reward.xp,firstClearBonus:m.play.reward.firstClearBonus,x,z,
   parScore,parTime:stages.reduce((a,s)=>a+(s.par||120),0),stages,bestKey:'mini:'+m.id,repeatPct:m.play.reward.repeatPct};}
 eventRunDef(ev:any){const t=ev.title;const x=ev.x,z=ev.z;let stages:any[]=[];let parScore=520;
  // Map by the authored mechanicType, not title substrings: substring
  // matching sent 'Cầu đóng tạm' to a repair needle, 'Học sinh qua đường'
  // to a generic scan, 'Ngư dân cần phụ' to an escort and 'Đỗ xe thử
  // thách' to foot checkpoints instead of parking.
  const mt=ev.play?.mechanicType||'';const noun=ev.play?.params?.noun||t;
  // Rescue/escort events whose content stages were pinned to the
  // real place (r56: event-0/2/9/27/28/35) must play those points:
  // the shared offsets spawned event-27's students east of the
  // junction and ended at the junction itself, pushed event-28's
  // bus passengers to (263,-100) inside a collider, and finished
  // event-9's boat pull at the dock anchor instead of the pull
  // point. Stages still on the formula grid (escort talk/escort/
  // deliver at 0/+18/+32, rescue reach/hold/escort at 0/+2/-16)
  // are not authored places and keep the old offsets, as does any
  // corrupt stage set (wrong kind, NaN, empty label) — never a
  // NaN waypoint or a softlock on a missing stage.
  const cKinds=mt==='escort'?['talk','escort','deliver']
   :['rescue-escort','tow-rescue','boat-rescue'].includes(mt)
    ?['reach','hold','escort']:null;
  const cFormula=mt==='escort'?[[0,0],[18,12],[32,22]]:[[0,0],[2,2],[-16,10]];
  const cRaw=Array.isArray(ev.play?.stages)?ev.play.stages:[];
  const cStages=cKinds&&cRaw.length===3&&cRaw.every((s:any,i:number)=>
    s&&s.kind===cKinds[i]&&Number.isFinite(s.x)&&Number.isFinite(s.z)
    &&typeof s.label==='string'&&s.label.trim().length>0)
   &&cRaw.some((s:any,i:number)=>s.x!==x+cFormula[i][0]||s.z!==z+cFormula[i][1])
   &&Math.hypot(cRaw[2].x-cRaw[1].x,cRaw[2].z-cRaw[1].z)>2
   ?cRaw:null;
  const cRadius=(s:any)=>Number.isFinite(s?.radius)&&s.radius>0?s.radius:4.5;
  if(mt==='fishing-timing'){const catches=Math.max(1,Math.min(5,Number(ev.play?.params?.targetCount)||2));
   stages=[{kind:'fishing',label:t+': câu '+catches+' con cá tại điểm đánh dấu',x,z,frozen:true,catches,timeLimit:180+catches*45}];}
  else if(mt==='job-shift')stages=[this.seqStage(t+': phụ việc đúng công đoạn (E đúng vùng xanh)','needle',['Nhận việc','Làm đúng nhịp','Bàn giao'],x,z,{speed:.9})];
  else if(mt==='dialogue-clue')stages=[this.seqStage(t+': ghi nhớ 3 chi tiết rồi nhắc lại bằng phím 1–4','memory',['Nghe kể chuyện'],x,z,{memLen:3})];
  else if(mt==='cleanup')stages=[{kind:'scan',label:t+': dọn sạch 4 khu vực (đứng trong vòng sáng)',points:this.ptsAround(x,z,4,14,7),timeLimit:300}];
  else if(mt==='farm-harvest')stages=[this.cpStage(t+': thu hoạch các luống chín theo thứ tự',this.ptsAround(x,z,5,16,ev.id.length),'foot'),
   this.carryStage(t+': mang nông sản về điểm tập kết',{x,z},[{x:x+18,z:z+12}],{fragile:false})];
  else if(mt==='coop-journey')stages=[{kind:'coop',label:t+': hai bệ mốc hai đầu tuyến (một mình: khóa bệ đầu rồi chạy sang bệ kia)',
     pads:[{x:x-7,z},{x:x+7,z}],holdTime:2.5,latchTime:14,timeLimit:240},
    this.cpStage(t+': đi hết tuyến khám phá tới điểm cuối',[{x:x+24,z:z+16},{x:x+44,z:z+28}],'foot')];
  else if(mt.startsWith('photo'))stages=[{kind:'photo',label:t+': căn khung và chụp đúng khoảnh khắc',frozen:true,timeLimit:240,points:[{x,z,label:t}]}];
  else if(mt==='repair-diagnose')stages=[this.seqStage(t+': sửa chữa đúng công đoạn (E đúng vùng xanh)','needle',['Kiểm tra','Thay thế','Chạy thử'],x,z,{})];
  else if(mt==='cooking-sequence')stages=[this.seqStage(t+': giữ nhiệt trong vùng xanh, đừng để cháy','cook',['Chuẩn bị','Nấu','Trình bày'],x,z,{duration:16})];
  else if(mt==='rhythm'||mt==='festival'||mt==='kite-flying')stages=[this.seqStage(t+': bắt nhịp (E đúng vùng xanh)','rally',['Bắt nhịp'],x,z,{target:7,speed:1})];
  else if(mt==='football-1v1'||mt==='basketball-shots')stages=[this.seqStage(t+': canh lực rồi canh góc (E hai lần)','shot',['Canh lực','Canh góc'],x,z,{shots:5})];
  else if(mt==='badminton-rally')stages=[this.seqStage(t+': đỡ cầu đúng nhịp, giữ chuỗi dài nhất','rally',['Đỡ cầu'],x,z,{target:10,speed:1.1})];
  else if(mt==='parking-precision')stages=[{kind:'park',label:t+': đỗ gọn vào ô hẹp đúng hướng, không chạm vạch',x,z,yaw:.6,timeLimit:120}];
  // Only people get the human escort figure: tow/boat/search-pet used
  // to spawn a walking Character named "chiếc xe chết máy" / "thuyền
  // mắc cạn" / "chó con lạc" and escort it home on foot.
  else if(mt==='escort'||mt==='rescue-escort')
   // Authored: meet at the first content stage, pass the middle
   // stage together (event-27 crosses the junction (0,12)), and
   // finish at the last stage — labels straight from content.
   stages=cStages?[{kind:'escort',mode:'rescue',
     label:cStages[0].label+' — '+cStages[2].label,
     npcName:String(noun).replace(/^nhóm /,'Nhóm '),
     from:{x:cStages[0].x,z:cStages[0].z},
     to:{x:cStages[2].x,z:cStages[2].z},
     stops:[{x:cStages[1].x,z:cStages[1].z,label:cStages[1].label}],
     contentStops:true,fromLabel:cStages[0].label,toLabel:cStages[2].label,
     timeLimit:300}]
    :[{kind:'escort',mode:'rescue',label:t+': tìm và đưa về điểm an toàn',
     npcName:String(noun).replace(/^nhóm /,'Nhóm '),
     from:{x:x+26,z:z+18},to:{x,z},timeLimit:300}];
  else if(mt==='tow-rescue')stages=cStages?[
   // Work beside the stranded vehicle at the hold stage, then
   // push/lead to the authored safe point (chợ curb / replacement
   // bus), not the x+18/z+10 offset inside the port containers.
   this.seqStage(cStages[1].label+': bấm E đúng vùng xanh','needle',
     ev.id==='event-28'
      ?['Ổn định hành khách','Mở cửa an toàn','Kiểm tra trước khi chuyển xe']
      :ev.id==='event-0'
       ?['Kiểm tra cực bình','Câu bình đúng cực','Chèn bánh / nổ máy thử']
       :['Kiểm tra','Câu bình / thay lốp','Nổ máy thử'],
     cStages[1].x,cStages[1].z,{speed:.9}),
   this.cpStage(cStages[2].label,[{x:cStages[2].x,z:cStages[2].z}],'foot',
     {radius:cRadius(cStages[2])})]
   :[this.seqStage(t+': kiểm tra '+noun+', câu bình / thay lốp đúng công đoạn (E đúng vùng xanh)','needle',
     ['Kiểm tra','Câu bình / thay lốp','Nổ máy thử'],x,z,{speed:.9}),
   this.cpStage(t+': đẩy / dẫn xe vào lề an toàn',[{x:x+18,z:z+10}],'foot')];
  else if(mt==='boat-rescue')stages=cStages?[
   {kind:'scan',label:cStages[0].label+': gỡ neo và kiểm tra '+noun+' ở 3 điểm (đứng trong vòng sáng)',
     points:this.ptsAround(x,z,3,12,7),timeLimit:300},
   this.seqStage(cStages[1].label+': kéo đều tay đúng nhịp (E đúng vùng xanh)','needle',
     ['Buộc dây kéo','Kéo đều tay','Thả neo nước sâu'],
     cStages[1].x,cStages[1].z,{speed:.85}),
   // The pull only counts at the authored deep-water point in
   // front of the dock; the old run ended at the anchor.
   this.cpStage(cStages[2].label,[{x:cStages[2].x,z:cStages[2].z}],'foot',
     {radius:cRadius(cStages[2])})]
   :[{kind:'scan',label:t+': gỡ neo và kiểm tra '+noun+' ở 3 điểm (đứng trong vòng sáng)',
     points:this.ptsAround(x,z,3,12,7),timeLimit:300},
   this.seqStage(t+': kéo thuyền ra vùng nước sâu đúng nhịp (E đúng vùng xanh)','needle',
     ['Buộc dây kéo','Kéo đều tay','Thả neo nước sâu'],x,z,{speed:.85})];
  else if(mt==='search-pet')stages=[{kind:'hunt',
   label:t+': lại gần nhẹ nhàng, hỏi người quanh đó (E), máy đo nóng/lạnh dẫn tới '+noun,
   item:{x:x+24,z:z-16},returnTo:{x,z},timeLimit:360}];
  else if(mt.includes('delivery')||mt==='carry-timed'){parScore=440; // 1-drop carry max ~530: par 520 put S out of reach
   stages=[this.carryStage(t+': mang hàng tới nơi, đừng làm vỡ',{x,z},[{x:x+52,z:z+30}],{fragile:true,vehicleOk:true})];}
  else if(mt==='checkpoint-race') // a race event is driven, not run:
   // foot gates made "Đua vòng phố đi bộ" a jogging exercise
   stages=[this.cpStage(t+': lái qua các cổng theo thứ tự, nhanh nhất có thể',this.ptsAround(x,z,4,34,ev.id.length),'vehicle')];
  else if(['alley-route','chase'].includes(mt))
   stages=[this.cpStage(t+': qua các cổng theo thứ tự, nhanh nhất có thể',this.ptsAround(x,z,4,34,ev.id.length),'foot')];
  else if(['treasure-hunt','search-clues','photo-guess','lost-and-found','find-object'].includes(mt))
   stages=[{kind:'hunt',label:t+': lần theo nóng/lạnh, đào khi đủ gần',item:{x:x+30,z:z-22},returnTo:{x,z},timeLimit:300}];
  else if(mt==='coop-build')stages=[{kind:'coop',label:t+': hai bệ kích hoạt hai đầu khu vực (một mình: khóa bệ đầu rồi chạy sang bệ kia)',
     pads:[{x:x-7,z},{x:x+7,z}],holdTime:2.5,latchTime:14,timeLimit:240}];
  else stages=[{kind:'scan',label:t+': xử lý 3 điểm quanh khu vực',points:this.ptsAround(x,z,3,15,5),timeLimit:240}];
  return {id:ev.id,source:'event',title:'Sự kiện: '+t,objective:ev.objective,
   reward:ev.reward,xp:ev.play.reward.xp,firstClearBonus:ev.play.reward.firstClearBonus,parScore,parTime:180,stages,bestKey:'event:'+ev.id,repeatPct:ev.play.reward.repeatPct,cooldownSec:ev.cooldown,x,z};}
 startPlaceRun(it:any){if(this.run){this.toast('Đang làm “'+this.run.title+'” — phím G để bỏ.');return;}
  const day=new Date().toISOString().slice(0,10);let def:any=null;
  if(it.kind==='photo')def={id:'place-'+it.id,source:'place',title:it.label,objective:'Căn khung hình và chụp (E). Điểm theo bố cục, ánh sáng và đồng đội trong khung.',
    reward:160,xp:30,parScore:380,parTime:120,bestKey:'place:'+it.id+':'+day,
    stages:[{kind:'photo',label:it.label,frozen:true,timeLimit:180,points:[{x:it.x,z:it.z,label:it.label}]}]};
  else if(it.kind==='secret')def={id:'place-'+it.id,source:'place',title:it.label,objective:'Khảo sát dấu vết cũ — tránh bị bảo vệ phát hiện (Ctrl ngồi xổm).',
    reward:260,xp:50,parScore:560,parTime:240,bestKey:'place:'+it.id,
    stages:[{kind:'stealth',label:'Lẻn khảo sát 2 dấu vết rồi rút ra điểm hẹn',entry:{x:it.x+18,z:it.z+14},
     points:[{x:it.x,z:it.z},{x:it.x-12,z:it.z+10}],exit:{x:it.x+22,z:it.z+18},timeLimit:300,
     guards:[{x:it.x+6,z:it.z+4,yaw:2.6,patrol:[{x:it.x+10,z:it.z-6},{x:it.x-8,z:it.z+8}]},
             {x:it.x-14,z:it.z+16,yaw:.4,patrol:[{x:it.x-18,z:it.z+4},{x:it.x,z:it.z+18}]}]}]};
  else if(it.id==='pier-fish')def={id:'place-pier-fish',source:'place',title:'Câu cá ở cầu tàu',objective:'Chờ cá cắn, giật cần đúng lúc, giữ lực căng trong vùng xanh.',
    reward:200,xp:40,parScore:650,parTime:240,bestKey:'place:pier-fish:'+day,
    stages:[{kind:'fishing',label:'Câu 3 con cá ở cầu tàu',x:238,z:176,frozen:true,catches:3,timeLimit:300}]};
  else if(it.id==='camp')def={id:'place-camp',source:'place',title:'Cắm trại bên suối',objective:'Nấu bữa tối: giữ nhiệt trong vùng xanh, đừng để cháy.',
    reward:180,xp:35,parScore:520,parTime:120,bestKey:'place:camp:'+day,
    stages:[this.seqStage('Nấu ăn cắm trại','cook',['Nhóm lửa','Nấu canh','Nướng cá'],it.x,it.z,{duration:16})]};
  else if(it.kind==='shop')def={id:'place-'+it.id,source:'place',title:it.label,objective:'Phụ pha chế giờ cao điểm: bấm E đúng vùng xanh từng công đoạn.',
    reward:150,xp:30,parScore:520,parTime:120,bestKey:'place:'+it.id+':'+day,
    stages:[this.seqStage('Pha chế cà phê','needle',['Xay hạt','Chiết xuất','Đánh sữa','Trang trí'],it.x,it.z,{speed:.9})]};
  else if(it.kind==='job'){const jobId=it.id==='port-job'?'transport':it.id==='farm-job'?'farm':'delivery';
   this.startJob(jobId);return;}
  else if(it.kind==='boat'){const boat=[...this.vehicles.entries()].find(([,v])=>v.spec.kind==='boat');
   if(boat){this.setWaypoint(boat[1].group.position.x,boat[1].group.position.z,'Thuyền máy Vịnh Lam',false);
    this.toast('Thuyền ở điểm đánh dấu. Tới gần rồi bấm F để lên thuyền.');}
   else this.toast('Chưa có thuyền khả dụng ở bến.');return;}
  else if(it.kind==='activity'){this.startMinigame('mini-7');return;}
  // Fresh start must respect the same 300s reward cooldown as retryRun:
  // re-tapping E at a photo/camp/shop point farmed repeat reward in a
  // loop (photo point: full run in seconds) with no gate at all.
  if(def){const wait=this.cooldownLeft(def.bestKey,300);
   if(wait>0){this.toast(`Vừa nhận thưởng ở ${def.title} — thử lại sau ${Math.ceil(wait/60)} phút nữa. Làm việc khác trong lúc chờ nhé.`);return;}
   this.startRun(def);}}
 // ---- run update ----
 private partnerPos(){for(const r of this.remote.values())
   // A partner inside a home instance shares the street x/z at y 48-76:
   // XZ consumers (coop pads, photo duo, dual checkpoint) counted them
   // as standing on the pad / in frame / at the gate through the floor.
   if(r.connected&&!r.hidden&&this.sameInstance(r.target.y,r.target.x,r.target.z))
    return r.char.group.position;return null;}
 /** Partner actually standing on foot: a downed partner lying on a
  *  coop pad / dual gate, or one seated in a vehicle driving over
  *  it, counted as "standing" — the heist alarm pads activated off
  *  an unconscious body and the duo bonus paid for a passenger. */
 private partnerStandingPos(){
  if(this.partnerLife?.downed)return null;
  for(const r of this.remote.values())
   if(r.connected&&r.vehicleId)return null;
  return this.partnerPos();}
 private stageTarget(st:any){const run=this.run;
  switch(st.kind){
   case 'checkpoints':case 'scan':case 'photo':return st.points[Math.min(st.cp,st.points.length-1)];
   case 'carry':return st.phase==='pickup'?st.pickup:st.phase==='dropped'?st.cratePos:st.drops[st.dropIdx||0];
   case 'stealth':return st.cp<st.points.length?st.points[st.cp]:st.exit;
   case 'escort':return st.phase==='reach'?st.from
    :st.mode==='lead'&&st.route?st.route[Math.min(st.stopIdx||0,st.route.length-1)]
    :st.stops&&st.stopIdx<(st.stops.length)?st.stops[st.stopIdx]:st.to;
   case 'coop':{const l=st.latch||[0,0];return st.pads[l[0]>0&&l[1]<=0?1:l[1]>0&&l[0]<=0?0:(st.myPad>=0?st.myPad:0)];}
   case 'hunt':return st.found?st.returnTo:{x:Math.round(st.item.x/40)*40,z:Math.round(st.item.z/40)*40};
   case 'taxi':return st.phase==='pickup'?st.pickup:st.drop;
   case 'chase':return st.runnerPos||st.from;
   // Never the partner's position: stageTarget feeds the waypoint,
   // 3D marker, activity target and HUD distance — pointing it at the
   // hider guided the seeker straight to them after the prep phase.
   case 'hide-seek':return {x:st.x,z:st.z};
   default:return {x:st.x??this.pos.x,z:st.z??this.pos.z};}}
 private beginRadius(st:any){return st.kind==='photo'?36:st.kind==='park'?55:st.kind==='taxi'?34:
  st.kind==='chase'?16:st.kind==='checkpoints'?(st.mode==='foot'?6:10):st.kind==='fishing'?4.5:st.kind==='sequence'?7:9;}
 /** Frozen point stages (fishing / sequence incl. basketball shots)
  *  only exist at their point. Movement freezes once begun, but a
  *  partner can drive you away as passenger (or a vehicle shoves you
  *  out of the spot): without a distance gate the stage kept scoring
  *  from across the map after stepping out, and its clock/bite window
  *  expired while you were gone. Slack past the begin radius absorbs
  *  push-outs; stages without a point are unaffected. */
 private atFrozenPoint(st:any){
  if(!st||(st.kind!=='fishing'&&st.kind!=='sequence')
   ||!Number.isFinite(st.x)||!Number.isFinite(st.z))return true;
  return Math.hypot(this.pos.x-st.x,this.pos.z-st.z)<=this.beginRadius(st)+3.5
   &&this.atStageLevel(st.x,st.z);}
 private beginBlocker(st:any){const inVeh=!!this.currentVehicle;
  if(st.kind==='checkpoints'){if(st.mode==='vehicle'&&!inVeh)return 'Cần lên phương tiện để bắt đầu chặng lái';
   if(st.mode==='boat'&&this.vehicles.get(this.currentVehicle||'')?.spec.kind!=='boat')return 'Cần lái thuyền (bến thuyền ở điểm đánh dấu)';
   if(st.mode==='foot'&&inVeh)return 'Xuống xe để bắt đầu chặng chạy bộ';}
  if(ON_FOOT_STAGE_KINDS.includes(st.kind)&&inVeh)
   return 'Xuống phương tiện để thực hiện';
  if(st.kind==='park'&&!inVeh)return 'Cần ngồi trên xe để đỗ';
  if(st.kind==='taxi'){
   if(st.phase!=='drop'&&!inVeh)return 'Cần lái xe tới đón khách';
   // Any-vehicle taxi boarded the passenger onto a 1-seat bicycle /
   // a boat, and a mid-trip swap to a bicycle still completed the
   // drop. The passenger needs a real spare seat on a land vehicle:
   // a partner already in the passenger seat of a 2-seat bike leaves
   // no seat for the guest either.
   if(inVeh){const v=this.vehicles.get(this.currentVehicle!);
    if(v&&(v.spec.kind==='boat'||v.spec.seats<2))
     return 'Khách cần xe có ghế phụ (không phải xe đạp/thuyền) — đổi xe rồi đón/trả khách';
    const vs=this.vehicleState?.get(this.currentVehicle!);
    const otherAboard=[vs?.driver,vs?.passenger]
     .some(p=>p&&p!==this.net.playerId);
    if(otherAboard&&v&&v.spec.seats<3)
     return 'Xe đã đủ chỗ (đồng đội đang ngồi ghế phụ) — cần xe rộng hơn cho khách';}}
  return '';}
 updateRun(dt:number){const run=this.run;if(!run)return;const st=run.stage;if(!st)return;
  // Downed pauses the run clock/stages: scan/coop holds must not progress
  // while unconscious, and a partner revive resumes the same run.
  if(this.downed)return;
  if(run.blind>0)run.blind=Math.max(0,run.blind-dt);
  // Travel waypoint is the stage START (begin point), not the stage
  // target: stealth entry vs first clue point sent players to the clue
  // while begin required the entry 20m away — a waypoint softlock.
  const target=run.state==='travel'?this.stageStart(st):this.stageTarget(st);
  // Primitive-field compare instead of a concatenated string key per
  // fixed step (r44: 34ns + string alloc -> ~5ns, no alloc). run.wpKey
  // stays as the force-refresh flag: clearWaypoint / photo stageDone
  // reset it to '' to bring the stage pin back next step.
  const wpX=Math.round(target.x),wpZ=Math.round(target.z),wpCp=st.cp||0,wpPhase=st.phase||'';
  const wpStop=st.stopIdx||0;
  if(!run.wpKey||run.wpStage!==run.stageIdx||run.wpState!==run.state
   ||run.wpX!==wpX||run.wpZ!==wpZ||run.wpCp!==wpCp||run.wpPhase!==wpPhase
   ||run.wpStop!==wpStop){
   run.wpKey='1';run.wpStage=run.stageIdx;run.wpState=run.state;
   run.wpX=wpX;run.wpZ=wpZ;run.wpCp=wpCp;run.wpPhase=wpPhase;run.wpStop=wpStop;
   // Authored tour stop: the pin names the current stop, not just
   // the job title, so map/HUD agree with the objective text.
   const stopLabel=run.state!=='travel'&&st.kind==='escort'
    ?st.stops?.[wpStop]?.label:'';
   this.setWaypoint(target.x,target.z,
    stopLabel?run.title+' — '+stopLabel:run.title,false,'run');}
  if(this.activity){this.activity.objective=this.keyText(st.objective);const at=this.activity.target??(this.activity.target={x:0,z:0});at.x=target.x;at.z=target.z;}
  this.updateMechProps(dt,st);
  if(run.state==='travel'){const start=this.stageStart(st);
   const d=Math.hypot(this.pos.x-start.x,this.pos.z-start.z);
   // Travel distance is XZ-only, but a home instance shares its x/z
   // with the street below: a run accepted from LUMA inside a home
   // must not begin its stage inside the instance.
   st.objective=this.inside
    ?st.label+' — ra khỏi nhà trước, rồi tới điểm đánh dấu • G: bỏ qua'
    :st.label+' — tới điểm đánh dấu ('+Math.round(d)+' m) • G: bỏ qua';
   // Multi-point photo: travel between subjects is part of the timed
   // stage (shootPhoto arms this) — pausing the clock in travel let
   // players idle/drive untimed and wait out the golden hour free.
   // No time-limit failure (user rule): the clock only displays and
   // feeds the par-time speed bonus. Overtime keeps counting up.
   if(st.timerInTravel&&st.timeLimit)st.timer-=dt;
   if(!this.inside&&d<this.beginRadius(st)&&(this.lockpick||this.pendingTheft))
    st.objective=st.label+' — xong hoặc bỏ bẻ khóa xe trước, rồi stage mới bắt đầu • G: bỏ qua';
   else if(!this.inside&&d<this.beginRadius(st)){const block=this.beginBlocker(st);
    if(block){const now=performance.now();if(now-(run.lastBlockToast||0)>4000){run.lastBlockToast=now;this.toast(block+'.');}}
    else if(!this.atBeginLevel(st,start))
     st.objective=st.label+' — xuống cùng tầng với điểm đánh dấu để bắt đầu • G: bỏ qua';
    else this.beginStage();}
   return;}
  run.elapsed+=dt;st.elapsed+=dt;
  if(run.state==='countdown'){const before=Math.ceil(run.countdown);run.countdown-=dt;
   const after=Math.ceil(run.countdown);
   if(after<before&&after>0)this.audio.ui();
   if(run.countdown<=0){run.state='active';this.audio.success();this.toast('Đi!');}
   return;}
  // Away from a frozen stage's point the stage pauses whole (clock,
  // bite window, needle): it neither scores nor expires while the
  // player is being driven/shoved elsewhere.
  if(!this.atFrozenPoint(st)){
   st.objective='Quay lại điểm đánh dấu để tiếp tục — hoạt động tạm dừng khi bạn ở xa';
   return;}
  // Clock runs into overtime instead of failing the run (only online
  // 1v1 hide-seek keeps a win-condition clock; solo hide-seek overtimes).
  if(st.timeLimit&&st.kind!=='hide-seek')st.timer-=dt;
  if(this.input.hit('KeyQ')&&run.carrying&&st.kind==='carry'&&!this.currentVehicle){
   run.carrying=false;st.phase='dropped';st.cratePos={x:this.pos.x,z:this.pos.z};
   this.damageIntegrity(3,'Đặt hàng xuống hơi mạnh');this.toast('Đã đặt hàng xuống. Bấm E để nhặt lại.');}
  if(this.input.hit('Space')&&st.kind==='sequence')this.seqHit();
  const fn=(this as any)['upd_'+st.kind.replace('-','_')];
  const modeBlock=this.beginBlocker(st);
  // Hide-seek clock never pauses for a vehicle: freezing phaseT left
  // the hider unable to ever win (and the seeker unable to lose).
  // Rival Vy likewise keeps racing while the player is out of the car —
  // exiting used to freeze her while the player repositioned on foot.
  if(modeBlock&&st.kind==='hide-seek'&&fn)fn.call(this,dt,st);
  else if(modeBlock){st.objective=modeBlock+' — tiến trình tạm dừng';
   if(st.kind==='checkpoints'&&st.rivalVeh)this.updateRival(dt,st);}
  else if(fn)fn.call(this,dt,st);
}
 private updateMechProps(dt:number,st:any){const run=this.run;if(!run)return;
  let ringIdx=0;const showRing=(x:number,z:number,color:number,scale=1)=>{
   if(ringIdx>=this.ringPool.length)return;const r=this.ringPool[ringIdx++];
   r.visible=true;r.position.set(x,surfaceHeight(x,z),z);r.scale.setScalar(scale);
   r.rotation.y+=dt*1.2;(r.children[0] as THREE.Mesh).material=(r.children[0] as THREE.Mesh).material;
   ((r.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(color);
   ((r.children[1] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(color);};
  if(run.state!=='travel'&&!this.inside){
   // Colorblind-safe objective palette (see applyObjectiveColors):
   // next/active objective becomes sky blue, upcoming stays grey,
   // exit becomes bluish-green — never orange-vs-green alone.
   const cb=!!this.save.settings.colorblindObjective;
   const objHot=cb?0x56b4e9:0xffb35c,objSoft=cb?0x009e73:0x9db894;
   if(st.kind==='checkpoints')st.points.forEach((p:any,i:number)=>{if(i>=st.cp)showRing(p.x,p.z,i===st.cp?objHot:0x8a97a3,i===st.cp?1.25:.8);});
   else if(st.kind==='scan'||st.kind==='stealth')st.points.forEach((p:any,i:number)=>{if(i>=st.cp)showRing(p.x,p.z,i===st.cp?objSoft:0x8a97a3,1);});
   else if(st.kind==='carry'){const t=this.stageTarget(st);showRing(t.x,t.z,run.carrying?objHot:objSoft,1.1);}
   else if(st.kind==='park')showRing(st.x,st.z,objHot,1.6);
   else if(st.kind==='escort'&&st.stops&&st.stopIdx<st.stops.length)showRing(st.stops[st.stopIdx].x,st.stops[st.stopIdx].z,cb?0x56b4e9:0xd8c49c,1.2);
   else if(st.kind==='taxi'){const t=this.stageTarget(st);showRing(t.x,t.z,objHot,1.3);}
   if(st.kind==='stealth'&&st.cp>=st.points.length)showRing(st.exit.x,st.exit.z,cb?0x009e73:0x7ee2a8,1.3);
   if(st.kind==='coop')st.pads.forEach((p:any,i:number)=>{const pad=this.padMeshes[i];pad.visible=true;
     pad.position.set(p.x,surfaceHeight(p.x,p.z),p.z);
     const active=(st.myPad===i)||(st.partnerPad===i)||st.latch?.[i]>0;
     ((pad.children[1] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(active?objHot:cb?0x8a97a3:0x9db894);});
  }
  for(let i=ringIdx;i<this.ringPool.length;i++)this.ringPool[i].visible=false;
  if(st.kind!=='coop')for(const p of this.padMeshes)p.visible=false;
  if(this.crate){const show=run.carrying||(st.phase==='dropped'&&!this.inside);
   this.crate.visible=show;
   if(show&&st.phase==='dropped'&&st.cratePos)this.crate.position.set(st.cratePos.x,surfaceHeight(st.cratePos.x,st.cratePos.z)+.3,st.cratePos.z);
   else if(show&&this.currentVehicle){const v=this.vehicles.get(this.currentVehicle)!;
    this.crate.position.copy(v.group.position).add(V3(0,1.15,0));this.crate.rotation.y=v.group.rotation.y;}
   else if(show){const f=V3(Math.sin(this.yaw),0,Math.cos(this.yaw));
    this.crate.position.copy(this.pos).addScaledVector(f,.48);this.crate.position.y=this.pos.y+1.02;
    this.crate.rotation.y=this.yaw;}}}
 /** The level a checkpoint gate physically sits on (where its ring is
  *  drawn): boat gates on the water, vehicle gates on the driveable
  *  deck, foot gates on the highest walkable top. */
 /** Stage points sit on the terrain (dryPoint-snapped XZ): progression
  *  was XZ-only, so scan/coop/hunt/carry/park/taxi/stealth/escort
  *  holds completed from a bridge deck / roof / podium above the point
  *  (checkpoints and prompts already Y-gate). Tolerance matches
  *  checkpointReached: jump apex + seat height + low podium count,
  *  a 3.6m deck overhead does not. */
 private atStageLevel(x:number,z:number,y=this.pos.y){
  return Math.abs(y-groundHeight(x,z))<=2.6;}
 /** Travel begin was XZ-only: a frozen sequence/fishing/choice stage
  *  began (and completed) from the bridge deck / roof above its point,
  *  and scan/coop/escort stages started their clocks up there even
  *  though progression itself Y-gates. Photo (36m begin radius, the
  *  subject's level is not the photographer's) and hide-seek (starts
  *  at the player's own spot, blind clock already ticking) exempt. */
 private atBeginLevel(st:any,start:{x:number;z:number}){
  if(st.kind==='photo'||st.kind==='hide-seek')return true;
  if(st.kind==='checkpoints')
   return Math.abs(this.pos.y-this.checkpointY(st,start))<=2.6;
  const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  return this.atStageLevel(start.x,start.z,v?v.group.position.y:this.pos.y);}
 private checkpointY(st:any,p:{x:number;z:number}){
  return st.mode==='boat'?.12
   :surfaceHeight(p.x,p.z,undefined,VEHICLE_STEP_UP,st.mode==='vehicle');}
 private upd_checkpoints(dt:number,st:any){const run=this.run;const p=st.points[st.cp];if(!p)return;
  const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  // Forward only (reversing in circles farmed drift), combo grows the
  // rate and breaks on contact (onVehicleCrash) or after 4s straight.
  const drifting=!!(st.drift&&v&&v.speed>10&&Math.abs(v.steer)>.5&&this.input.down('Space'));
  if(drifting){run.driftCombo=(run.driftCombo||0)+dt;run.driftGap=0;
   run.drift=(run.drift||0)+dt*Math.min(1.6,v.speed/20)*(1+Math.min(1,run.driftCombo/4));}
  else if(st.drift&&(run.driftCombo||0)>0){run.driftGap=(run.driftGap||0)+dt;
   if(run.driftGap>4)run.driftCombo=0;} // scored once at finish (capped)
  if(st.speedCap&&v&&Math.abs(v.speed)>st.speedCap+6)this.damageIntegrity(dt*3,'Lái quá nhanh khi dẫn xe');
  if(st.rivalVeh){this.updateRival(dt,st);
   if(!this.run||this.run.state==='done')return;} // Vy finished: no post-fail scoring
  const d=Math.hypot(this.pos.x-p.x,this.pos.z-p.z);
  st.objective=`Checkpoint ${st.cp+1}/${st.points.length} — còn ${Math.round(d)} m`+
   (st.rivalVeh?` • Vy: ${Math.round((st.rivalProgress||0)*100)}%`:'')+
   (st.drift?` • drift ${Math.min(420,Math.round((run.drift||0)*25))} điểm${drifting?' (đang drift!)':''}`:'')+
   (st.parkour?' • nhảy qua cổng (Space)':'');
  const pointY=this.checkpointY(st,p);
  if(checkpointReached(this.pos,p,st.radius||5,pointY)){
   if(st.parkour&&this.grounded){st.objective='Nhảy qua cổng parkour (Space) — chạy bộ qua không tính!';return;}
   // Dual checkpoint is a duo bonus, never a progression gate: solo (or
   // partner left mid-stage) passes immediately; a present-but-far
   // partner gets a grace wait, then solo completion proceeds anyway.
   if(st.dual){const pp=st.mode==='foot'?this.partnerStandingPos():this.partnerPos();
    if(pp&&(Math.hypot(pp.x-p.x,pp.z-p.z)>14||Math.abs(pp.y-pointY)>2.6)){
     st.dualWait=(st.dualWait||0)+dt;
     if(st.dualWait<20){st.objective=`Chờ đồng đội cùng tới checkpoint… (một mình qua sau ${Math.ceil(20-st.dualWait)} giây)`;return;}
     if(!st.dualSoloToast){st.dualSoloToast=true;this.toast('Đồng đội chưa tới — bạn qua checkpoint một mình, không mất tiến trình.');}}
    else if(pp)this.addScore(60); // both together: duo bonus
    st.dualWait=0;}
   st.cp++;run.combo++;run.maxCombo=Math.max(run.maxCombo,run.combo);
   this.addScore(110+Math.min(60,run.combo*8));this.audio.pickup();
   this.spawnParticles(V3(p.x,groundHeight(p.x,p.z)+1,p.z),0xffd58a,14);
   this.syncMech('cp',`${run.title} • cổng ${st.cp}/${st.points.length}`);
   if(st.cp>=st.points.length){
    if(st.rivalVeh&&st.rivalProgress<1)this.addScore(Math.round((1-st.rivalProgress)*350));
    if(st.precision)this.addScore(Math.round(run.integrity*2));
    if(st.drift)this.addScore(Math.min(420,Math.round((run.drift||0)*25)));
    this.stageDone();}}}
 private spawnRival(st:any){const start=st.points[0];
  const pool=[...this.vehicles.entries()].filter(([id,v])=>id!==this.currentVehicle&&
   !id.startsWith('owned-')&&!this.isHotVehicle(id)&&!this.isVehicleSold(id)&&
   !this.vehicleState.get(id)?.driver&&!this.vehicleState.get(id)?.passenger&&
   v.spec.kind!=='boat'&&Math.abs(v.speed)<=1); // never teleport away the player's owned/stolen/rolling vehicle as Vy's car
  const entry=pool.find(([,v])=>v.spec.wheels===4)??pool[0]; // a car race, not Vy on a borrowed motorbike
  if(!entry)return;const [id,v]=entry;st.rivalVeh=id;st.rivalCp=0;st.rivalProgress=0;
  st.rivalHome={x:v.group.position.x,y:v.group.position.y,z:v.group.position.z,yaw:v.group.rotation.y};
  st.rivalSpeed=Math.min(v.spec.maxSpeed*.82,Math.max(6,
   this.routeDist(st.points,V3(start.x-14,0,start.z))/Math.max(20,st.par)*.65)); // beatable after one crash
  // First dry, collider-free offset around the start, not blindly
  // start.x-14 (which could be a wall or the sea on coastal routes).
  {let placed=false;
   for(const [ox,oz] of [[-14,0],[14,0],[0,-14],[0,14],[-24,0],[24,0],[0,-24],[0,24],[-34,0],[34,0]]){
    const x=start.x+ox,z=start.z+oz;
    const yaw=Math.atan2(start.x-x,start.z-z);
    if(!this.vehicleSpotClear(x,z,yaw,v.spec,v))continue;
    v.group.position.set(x,surfaceHeight(x,z,undefined,VEHICLE_STEP_UP,true),z);
    v.floorY=v.group.position.y;v.group.rotation.y=yaw;placed=true;break;}
   if(!placed){st.rivalVeh=null;return;}}
  v.speed=0;
  st.rivalSegLen=Math.max(10,Math.hypot(start.x-v.group.position.x,start.z-v.group.position.z));}
 private updateRival(dt:number,st:any){const v=this.vehicles.get(st.rivalVeh);if(!v)return;
  const p=st.points[st.rivalCp];if(!p)return;
  const dx=p.x-v.group.position.x,dz=p.z-v.group.position.z;const d=Math.hypot(dx,dz);
  const total=st.points.length;
  st.rivalProgress=(st.rivalCp+(1-Math.min(1,d/(st.rivalSegLen||90))))/total;
  if(checkpointReached(v.group.position,p,6,this.checkpointY(st,p))){st.rivalCp++;
   if(st.rivalCp>=total){this.finishRun(false,'Vy đã về đích trước bạn. Đua lại nhé!');return;}
   const q=st.points[st.rivalCp];
   st.rivalSegLen=Math.max(10,Math.hypot(q.x-p.x,q.z-p.z));}
  const targetYaw=Math.atan2(dx,dz);let dy=targetYaw-v.group.rotation.y;
  while(dy>Math.PI)dy-=Math.PI*2;while(dy<-Math.PI)dy+=Math.PI*2;
  const yawBefore=v.group.rotation.y;
  v.group.rotation.y+=THREE.MathUtils.clamp(dy,-dt*1.6,dt*1.6);
  // Ease for the turn and the checkpoint approach, accelerate/brake
  // at finite rates: flat speed orbited checkpoints inside the
  // turning radius and snapped 0->full speed at the start.
  const want=rivalTargetSpeed(st.rivalSpeed,dy,d);
  v.speed+=THREE.MathUtils.clamp(want-v.speed,-dt*10,dt*6);
  {const n=Math.min(4,Math.max(1,Math.ceil(Math.abs(v.speed)*dt/.28)));
   for(let k=0;k<n;k++){const sdt=dt/n;
    const bx=v.group.position.x,bz=v.group.position.z;
    const wasDeep=this.deepWater(bx,bz,v.floorY);
    v.group.position.x+=Math.sin(v.group.rotation.y)*v.speed*sdt;
    v.group.position.z+=Math.cos(v.group.rotation.y)*v.speed*sdt;
    if(!wasDeep&&this.vehicleDeepAt(v.group.position.x,v.group.position.z,
     v.group.rotation.y,v.speed,v.spec,v.floorY)){
     v.group.position.x=bx;v.group.position.z=bz;v.speed*=.4;break;}
    v.floorY=surfaceHeight(v.group.position.x,v.group.position.z,v.floorY,VEHICLE_STEP_UP,true);
    // Walls AND vehicles are solid for Vy too (walls are solid for Vy too).
    const contact=this.resolveVehicleContacts(v);
    if(contact.staticHit||contact.pairHit)v.speed*=.5;
    if(contact.overlap){v.group.position.x=bx;v.group.position.z=bz;v.speed*=.4;
     this.clampVehicleYaw(v,yawBefore,v.group.rotation.y);break;}}}
  v.group.position.y=stepVisualY(v.group.position.y,v.floorY??v.group.position.y,dt);
  // Straight-line steering can pin Vy on a building for the whole race
  // (no pressure, free win). Barely moved for 4s while far from the
  // gate: recover her to a dry point partway toward it, speed kept low.
  st.rivalStuckT=(st.rivalStuckT||0)+dt;
  if(st.rivalStuckT>=4){const moved=st.rivalLastPos
    ?Math.hypot(v.group.position.x-st.rivalLastPos.x,v.group.position.z-st.rivalLastPos.z):99;
   st.rivalStuckT=0;st.rivalLastPos={x:v.group.position.x,z:v.group.position.z};
   if(moved<2&&d>12){const cx=v.group.position.x+dx*.45,cz=v.group.position.z+dz*.45;
    let done=false;
    for(let r=0;r<=16&&!done;r+=4)for(let k=0;k<8&&!done;k++){
     const a=k/8*Math.PI*2,qx=cx+Math.sin(a)*r,qz=cz+Math.cos(a)*r;
     if(!this.vehicleSpotClear(qx,qz,v.group.rotation.y,v.spec,v))continue;
     v.group.position.set(qx,surfaceHeight(qx,qz,undefined,VEHICLE_STEP_UP,true),qz);
     v.floorY=v.group.position.y;v.speed=Math.min(v.speed,3);
     st.rivalLastPos={x:qx,z:qz};done=true;}}}
  v.updateVisual(dt,false,this.lightsOn(),1);} // rival: 1 real beam
 private upd_carry(dt:number,st:any){const run=this.run;st.dropIdx=st.dropIdx||0;
  const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  if(run.carrying&&v&&Math.abs(v.speed)>24)this.damageIntegrity(dt*2.4,'Chở hàng dễ vỡ quá nhanh');
  if(st.phase==='pickup'||st.phase==='dropped'){
   const at=st.phase==='pickup'?st.pickup:st.cratePos;
   const d=Math.hypot(this.pos.x-at.x,this.pos.z-at.z);
   st.objective=(st.phase==='pickup'?'Nhận hàng':'Nhặt lại hàng')+` — còn ${Math.round(d)} m`+
    (st.transport?' (dừng xe trong vòng để chất hàng)':v?' (xuống xe rồi bấm E khi tới gần)':' (bấm E khi tới gần)');
   if(st.transport&&v&&d<9&&Math.abs(v.speed)<2&&this.atStageLevel(at.x,at.z,v.group.position.y))this.pickupCargo(st);
   return;}
  const drop=st.drops[st.dropIdx];if(!drop){this.stageDone();return;}
  const d=Math.hypot(this.pos.x-drop.x,this.pos.z-drop.z);
  st.objective=`Giao hàng ${st.dropIdx+1}/${st.drops.length} — còn ${Math.round(d)} m • nguyên vẹn ${Math.round(run.integrity)}%`+(v&&d<8&&Math.abs(v.speed)>=2.5?' • dừng xe trong vòng để giao':'');
  if(d<(v?8:5)&&(!v||Math.abs(v.speed)<2.5)&&this.atStageLevel(drop.x,drop.z,v?v.group.position.y:this.pos.y)){st.hold+=dt;if(st.hold>.8){st.hold=0;st.dropIdx++; // no drive-through delivery at speed
    this.addScore(180+Math.round(run.integrity));this.audio.success();
    this.syncMech('drop',`${run.title} • đã giao ${st.dropIdx}/${st.drops.length}`);
    if(st.dropIdx>=st.drops.length){run.carrying=false;this.stageDone();}
    else this.toast('Đã giao một điểm. Còn '+(st.drops.length-st.dropIdx)+' điểm nữa.');}}
  else st.hold=0;}
 private pickupCargo(st:any){const run=this.run;
  if(this.downed||this.inside)return; // transport pickup in a vehicle stays legal
  const at=st.phase==='dropped'?st.cratePos:st.pickup;
  if(at&&!this.atStageLevel(at.x,at.z))return; // prompt XZ-only picked cargo up through a deck
  run.carrying=true;st.phase='deliver';st.hold=0;
  this.audio.pickup();this.toast(st.fragile?'Đã nhận hàng dễ vỡ. Đi nhẹ, tránh va chạm, Q để đặt xuống.':'Đã nhận hàng.');}
 private upd_scan(dt:number,st:any){const p=st.points[st.cp];if(!p){this.stageDone();return;}
  const d=Math.hypot(this.pos.x-p.x,this.pos.z-p.z);const spd=Math.hypot(this.vel.x,this.vel.z);
  st.objective=`Khảo sát điểm ${st.cp+1}/${st.points.length}`+(d<4.5?(spd<1.2?' — đang quét…':' — đứng yên để quét'):` — còn ${Math.round(d)} m`);
  if(d<4.5&&spd<1.2&&this.atStageLevel(p.x,p.z)){st.hold+=dt/2.2;if(st.hold>=1){st.hold=0;st.cp++;this.addScore(150);
    this.audio.pickup();this.spawnParticles(V3(p.x,groundHeight(p.x,p.z)+1.2,p.z),0x9db894,12);
    if(st.cp>=st.points.length)this.stageDone();}}
  else st.hold=Math.max(0,st.hold-dt*.5);}
 private upd_park(dt:number,st:any){const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  if(!v){st.objective='Lên xe rồi đỗ vào ô đánh dấu';return;}
  const d=Math.hypot(v.group.position.x-st.x,v.group.position.z-st.z);
  let dy=Math.abs(((v.group.rotation.y-st.yaw)%(Math.PI*2)+Math.PI*3)%(Math.PI*2)-Math.PI);
  dy=Math.min(dy,Math.abs(dy-Math.PI));
  const ok=d<4.6&&Math.abs(v.speed)<.6&&dy<.55&&this.atStageLevel(st.x,st.z,v.group.position.y);
  st.objective=d>=4.6?`Đưa xe vào ô đỗ — còn ${Math.round(d)} m`:
   Math.abs(v.speed)>=.6?'Dừng hẳn trong ô đỗ':dy>=.55?'Chỉnh hướng xe song song vạch đỗ':'Giữ nguyên… sắp xong';
  if(ok){st.hold+=dt;if(st.hold>=1.5){this.addScore(Math.round(260-d*22-dy*140));this.stageDone();}}
  else st.hold=0;}
 private upd_coop(dt:number,st:any){const run=this.run;st.latch=st.latch||[0,0];
  const pp=this.partnerStandingPos();
  st.myPad=st.pads.findIndex((p:any)=>Math.hypot(this.pos.x-p.x,this.pos.z-p.z)<2.4&&this.atStageLevel(p.x,p.z));
  st.partnerPad=pp?st.pads.findIndex((p:any)=>Math.hypot(pp.x-p.x,pp.z-p.z)<2.4&&this.atStageLevel(p.x,p.z,pp.y)):-1;
  for(let i=0;i<2;i++)st.latch[i]=Math.max(0,st.latch[i]-dt);
  if(st.myPad>=0&&st.latch[st.myPad]<=0){st.latch[st.myPad]=st.latchTime||14;
   this.audio.pickup();this.syncMech('switch',run.title+' • bệ '+(st.myPad+1)+' đã khóa');
   this.toast('Bệ '+(st.myPad+1)+' đã khóa '+(st.latchTime||14)+' giây. '+
    (pp?'Đồng đội đứng bệ còn lại (nhanh hơn)!':'Chạy sang bệ còn lại ngay — một mình vẫn qua được!'));}
  const bothLatched=st.latch[0]>0&&st.latch[1]>0;
  const bothStanding=st.myPad>=0&&st.partnerPad>=0&&st.myPad!==st.partnerPad;
  // Latches alone do not activate: both players could latch a pad
  // each, walk off, and the stage completed itself behind them
  // (heist alarm pads included). Someone must still stand on a pad;
  // the solo path (stand on pad 2 while pad 1 stays latched) counts.
  const activating=bothStanding
   ||(bothLatched&&(st.myPad>=0||st.partnerPad>=0));
  st.objective=activating?'Giữ nguyên vị trí… đang kích hoạt':
   bothLatched?'Cả hai bệ đã khóa — quay lại đứng lên một bệ để kích hoạt':
   st.latch.some((l:number)=>l>0)?`Một bệ đã khóa (${Math.ceil(Math.max(...st.latch))} giây) — cần bệ còn lại`:
   'Hai người đứng lên hai bệ sáng (một mình: khóa bệ đầu rồi chạy sang bệ kia)';
  if(activating){st.hold+=dt;if(st.hold>=(st.holdTime||2.5)){this.addScore(320);this.stageDone();}}
  else st.hold=Math.max(0,st.hold-dt);}
 private upd_hunt(dt:number,st:any){const run=this.run;
  if(!st.found){const d=Math.hypot(this.pos.x-st.item.x,this.pos.z-st.item.z);st.hotCold=d;
   // Lost kit: 40% wider search radius and 40% faster dig/find hold.
   const kit=this.jobEquipped('lost')?1.4:1;const findR=4.2*kit;
   st.objective=d<findR?'Đúng chỗ này! Giữ E để đào/tìm':d<12?'Rất nóng! Đang ở rất gần':
    d<30?'Nóng dần…':d<70?'Ấm… hỏi NPC để xin manh mối (E)':'Lạnh. Hỏi NPC quanh đây để xin manh mối (E)';
   if(d<findR&&this.atStageLevel(st.item.x,st.item.z)&&this.input.down('KeyE')){st.hold+=dt/2*kit;
    if(st.hold>=1){st.found=true;run.carrying=true;this.addScore(220);this.audio.success();
     this.toast('Đã tìm thấy! Mang về điểm hẹn.');}}
   else st.hold=Math.max(0,st.hold-dt*.6);return;}
  const d=Math.hypot(this.pos.x-st.returnTo.x,this.pos.z-st.returnTo.z);
  st.objective='Mang đồ về điểm hẹn — còn '+Math.round(d)+' m';
  if(d<5&&this.atStageLevel(st.returnTo.x,st.returnTo.z)){run.carrying=false;this.addScore(160);this.stageDone();}}
 /** Accessibility: "Hỗ trợ nhịp chậm" (Settings) eases every reflex
  * window — needle speed, green-zone width, memory show time, fishing
  * bite/reel — with NO score or reward penalty. */
 private slowTiming(){return !!this.save.settings?.slowTiming;}
 private seqZoneW(st:any,step:number){const base=Math.max(.07,(st.zoneW||.16)-step*.012-(st.variant==='rally'?(st.streak||0)*.006:0));
  // Repair kit: 40% wider green zone (HUD reads this too, so the bar
  // the player sees is the zone that judges). Same .34 cap as slowTiming.
  const kit=this.jobEquipped('repair')?1.4:1;
  return Math.min(.34,base*kit*(this.slowTiming()?1.45:1));}
 private initSequence(st:any){st.step=0;st.t=0;st.center=.3+Math.random()*.4;st.streak=0;
  st.heat=.3;st.cookProgress=0;st.shot=0;st.power=null;st.feedback='';st.feedbackT=0;
  if(st.variant==='memory'){st.memSeq=Array.from({length:st.memLen||4},()=>1+Math.floor(Math.random()*4));
   st.memPhase='show';st.memT=this.slowTiming()?4.4:2.6;st.memIdx=0;}
  if(st.variant==='diagnose'){const cases=[
   {symptom:'Xe đề yếu, đèn mờ dần khi bật pha',options:['Ắc quy yếu','Lốp non hơi','Hết nước rửa kính'],correct:0},
   {symptom:'Phanh kêu rít, đạp phanh thấy rung chân',options:['Gương chiếu hậu lệch','Má phanh mòn','Đèn hậu cháy'],correct:1},
   {symptom:'Máy nóng nhanh, quạt két nước không quay',options:['Còi hỏng','Radio nhiễu','Quạt làm mát hỏng'],correct:2}];
   st.diag=cases[Math.floor(Math.random()*cases.length)];st.diagPhase='choose';}}
 private seqNeedle(st:any){const step=Number.isFinite(st.step)?st.step:0;
  const t=Number.isFinite(st.t)?st.t:0;
  const speed=(Number.isFinite(st.speed)&&st.speed>0?st.speed:.85)*(1+step*.09);
  const ph=(t*speed)%2;return ph<1?ph:2-ph;}
 private upd_sequence(dt:number,st:any){const run=this.run;
  if(!Number.isFinite(st.step)||!Number.isFinite(st.t)||!Number.isFinite(st.center))this.initSequence(st);
  st.t+=dt*(this.slowTiming()?.62:1); // needle clock, not stage timer
  if(st.feedbackT>0)st.feedbackT-=dt;
  if(st.variant==='memory'){
   if(st.memPhase==='show'){st.memT-=dt;st.objective='Ghi nhớ thứ tự dấu khắc…';
    if(st.memT<=0){st.memPhase='input';st.memIdx=0;}}
   else{st.objective=`Nhập lại dấu khắc ${st.memIdx+1}/${st.memSeq.length} bằng phím 1–4`;
    // One digit per frame: two digits pressed together both read as
    // hit() in the same tick, and the second was judged against the
    // NEXT symbol — or, after the final symbol's stageDone, against
    // memSeq[memIdx]===undefined on the stale stage, counting a miss
    // (and at 3 misses finishRun) against the stage just advanced to.
    for(let k=1;k<=4;k++)if(this.input.hit('Digit'+k)){
     if(k===st.memSeq[st.memIdx]){st.memIdx++;this.audio.pickup();this.addScore(70);
      if(st.memIdx>=st.memSeq.length){this.addScore(180);this.stageDone();}}
     else{st.misses++;run.combo=0;this.addScore(-50);this.audio.crash(.4);
      if(st.misses>=3){this.finishRun(false,'Nhập sai dấu khắc quá 3 lần.');return;}
      st.memPhase='show';st.memT=this.slowTiming()?3.8:2.2;this.toast('Sai thứ tự! Xem lại dấu khắc.');}
     break;}}
   return;}
  if(st.variant==='diagnose'&&st.diagPhase==='choose'){
   st.objective='Chẩn đoán: '+st.diag.symptom+' (phím 1–3)';
   // One digit per frame (same stale-stage hazard as memory above):
   // correct+wrong pressed together scored +160, flipped to 'fix',
   // then still counted the wrong digit as a miss — up to finishRun.
   for(let k=1;k<=3;k++)if(this.input.hit('Digit'+k)){
    if(k-1===st.diag.correct){this.addScore(160);st.diagPhase='fix';this.toast('Chẩn đoán đúng! Giờ sửa xe.');}
    else{st.misses++;this.addScore(-60);this.audio.crash(.4);
     if(st.misses>=3){this.finishRun(false,'Chẩn đoán sai quá nhiều lần.');return;}
     this.toast('Chưa đúng bệnh. Nghe lại tiếng máy…');}
    break;}
   return;}
  if(st.variant==='cook'){st.heat=Math.max(0,st.heat-dt*.16*(this.slowTiming()?.65:1));
   const inZone=st.heat>=.45&&st.heat<=.72;
   if(inZone)st.cookProgress+=dt/(st.duration||16);
   if(st.heat>.94){st.heat=.5;st.misses++;this.addScore(-60);this.toast('Cháy khét! Hạ lửa xuống.');
    if(st.misses>=3){this.finishRun(false,'Món ăn cháy quá nhiều lần.');return;}}
   st.objective=`Giữ nhiệt trong vùng xanh (bấm E để thêm lửa) — chín ${Math.round(st.cookProgress*100)}%`;
   if(st.cookProgress>=1){this.addScore(320);this.stageDone();}
   return;}
  st.objective=st.variant==='rally'?`Chuỗi nhịp ${st.streak}/${st.target} — bấm E trong vùng xanh`:
   st.variant==='shot'?`Lượt ${st.shot+1}/${st.shots} — ${st.power===null?'canh lực':'canh góc'} (E)`:
   `${st.steps[st.step]} (${st.step+1}/${st.steps.length}) — bấm E trong vùng xanh`;}
 seqHit(){const run=this.run,st=run?.stage;if(!run||!st||st.kind!=='sequence'||run.state!=='active')return;
  // Space reaches seqHit even when beginBlocker pauses the stage
  // (updateRun checks Space before the mode block): entering a car
  // mid-sequence and driving off still scored every step from the
  // driver's seat. Downed/inside likewise never score.
  if(this.downed||this.inside||this.beginBlocker(st)||!this.atFrozenPoint(st))return;
  // E (interact) and Space (updateRun) in one tick both reach seqHit:
  // the second press was judged against the freshly re-rolled centre
  // (a free step or an unearned miss — same stale-stage hazard the
  // memory/diagnose digit guards close). One judgement per press.
  const nowMs=performance.now();
  if(nowMs-(st.lastSeqHitAt??-1e9)<150)return;
  st.lastSeqHitAt=nowMs;
  if(st.variant==='cook'){st.heat=Math.min(1,st.heat+.17);this.audio.ui();return;}
  if(st.variant==='memory'||(st.variant==='diagnose'&&st.diagPhase==='choose'))return;
  const pos=this.seqNeedle(st);const zoneW=this.seqZoneW(st,st.step);
  const diff=Math.abs(pos-st.center);
  if(st.variant==='shot'){
   if(st.power===null){st.power=pos;st.center=.5;this.audio.ui();return;}
   const score=Math.max(0,Math.round(220*(1-Math.abs(st.power-.72)*1.6)*(1-diff*2.2)));
   this.addScore(score);st.feedback=score>150?'Vào! Tuyệt vời':score>70?'Trúng rổ/vào lưới':'Trượt rồi';
   st.feedbackT=1.2;st.power=null;st.center=.3+Math.random()*.4;st.shot++;
   if(score>70){run.combo++;run.maxCombo=Math.max(run.maxCombo,run.combo);this.audio.success();}
   else{run.combo=0;this.audio.crash(.3);}
   if(st.shot>=st.shots)this.stageDone();return;}
  const perfect=diff<=.035,good=diff<=zoneW/2;
  if(perfect||good){run.combo++;run.maxCombo=Math.max(run.maxCombo,run.combo);
   this.addScore(perfect?150:80);st.feedback=perfect?'Hoàn hảo!':'Tốt';st.feedbackT=1;this.audio.pickup();}
  else{run.combo=0;st.misses++;this.addScore(-40);st.feedback='Trượt!';st.feedbackT=1;this.audio.crash(.35);}
  if(st.variant==='rally'){st.streak=perfect||good?st.streak+1:0;
   st.center=.25+Math.random()*.5;
   if(st.streak>=st.target){this.addScore(200);this.stageDone();}
   else if(st.misses>=6)this.finishRun(false,'Đứt nhịp quá nhiều lần.');
   return;}
  if(!perfect&&!good){if(st.misses>=3)this.finishRun(false,'Sai công đoạn quá 3 lần.');return;}
  st.step++;st.center=.25+Math.random()*.5;
  if(st.step>=st.steps.length)this.stageDone();}
 private upd_fishing(dt:number,st:any){const run=this.run;
  if(st.phase==='wait'){st.waitT-=dt;
   st.objective=`Chờ cá cắn… (đã câu ${st.caught}/${st.catches})`;
   if(!st.nibbled&&st.waitT<1.2&&Math.random()<dt*.5){st.nibbled=true;st.phase='nibble';st.nibbleT=.6;
    this.toast('Phao động nhẹ… chưa phải cá cắn thật!');}
   if(st.waitT<=0){st.phase='bite';st.biteT=this.slowTiming()?2.1:1.2;if(this.jobEquipped('fishing'))st.biteT*=1.4;this.audio.pickup();this.toast('Cá cắn câu! Bấm E giật cần!');}}
  else if(st.phase==='nibble'){st.nibbleT-=dt;st.objective='Cá rỉa mồi… chờ phao chìm hẳn';
   if(st.nibbleT<=0){st.phase='wait';st.waitT=1.5+Math.random()*3;st.nibbled=false;}} // nibble may recur: bite is not guaranteed next
  else if(st.phase==='bite'){st.biteT-=dt;st.objective='CÁ CẮN! Bấm E ngay!';
   if(st.biteT<=0){st.escapes++;this.toast('Cá thoát mất rồi…');
    if(st.escapes>=3){this.finishRun(false,'Cá thoát quá 3 lần.');return;}
    st.phase='wait';st.waitT=2+Math.random()*4;st.nibbled=false;}}
  else if(st.phase==='reel'){const hold=this.input.down('KeyE');
   st.tension+=((hold?.5:-.42)+Math.sin(st.elapsed*3.1)*.22+(Math.random()-.5)*.3)*dt*(this.slowTiming()?.72:1);
   st.tension=THREE.MathUtils.clamp(st.tension,0,1);
   const inZone=st.tension>=.3&&st.tension<=.76;
   if(inZone){st.reel+=dt/(3.2+st.fishSize);
    st.strain=Math.max(0,(st.strain||0)-dt*.35);} // strain decays in-zone: cumulative-only made big fish near-impossible
   else st.strain=(st.strain||0)+dt*(st.tension>.9||st.tension<.12?1.6:.8)*(this.jobEquipped('fishing')?.6:1); // fishing kit: stronger line, strain builds 40% slower
   st.objective=inZone?'Giữ lực căng trong vùng xanh… kéo cá vào!':
    st.tension>.76?'Dây quá căng — nhả E ra!':'Dây chùng — giữ E kéo lên!';
   if(st.strain>1.4){st.escapes++;this.toast('Đứt dây! Cá thoát mất.');
    if(st.escapes>=3){this.finishRun(false,'Cá thoát quá 3 lần.');return;}
    st.phase='wait';st.waitT=2+Math.random()*3;st.nibbled=false;st.strain=0;}
   else if(st.reel>=1){st.caught++;const species=this.fishSpecies();
    const rare=st.fishSize>1.32; // authored: cá hiếm nhân đôi điểm
    const score=Math.round((130+st.fishSize*90)*(rare?2:1));this.addScore(score);
    run.combo++;run.maxCombo=Math.max(run.maxCombo,run.combo);this.audio.success();
    this.toast(`Câu được ${species}${rare?' HIẾM':''} ${(st.fishSize*2.4).toFixed(1).replace('.',',')} kg! +${score} điểm`);
    this.syncMech('fish',`${run.title} • ${species} ${(st.fishSize*2.4).toFixed(1).replace('.',',')} kg`);
    if(st.caught>=st.catches)this.stageDone();
    else{st.phase='wait';st.waitT=2+Math.random()*4;st.nibbled=false;}}}}
 private fishSpecies(){const night=this.time>18||this.time<5;const rain=rainIntensity(this.weather)>0;
  const pool=night?['cá mú','cá hồng','mực lá']:rain?['cá trê','cá lóc','cá rô']:['cá thu','cá nục','cá chim','cá bớp'];
  return pool[Math.floor(Math.random()*pool.length)];}
 private hookFish(){const st=this.run?.stage;if(!st||st.kind!=='fishing')return;
  if(this.downed||this.inside||this.currentVehicle)return;
  if(!this.atFrozenPoint(st))return; // giật cần từ xa điểm câu không dính cá
  if(st.phase==='bite'){st.phase='reel';st.tension=.52;st.reel=0;st.strain=0;
   st.fishSize=.4+Math.random()*(rainIntensity(this.weather)>0?1.3:1);this.audio.pickup();}
  else if(st.phase==='nibble'||st.phase==='wait'){
   const wasNibble=st.phase==='nibble';
   this.toast(wasNibble?'Giật lúc cá rỉa mồi — cá sợ chạy mất!':'Giật sớm quá, cá sợ chạy mất!');
   st.phase='wait';st.waitT=2.5+Math.random()*3;st.nibbled=false;this.addScore(-30);
   if(wasNibble){st.escapes++; // nibble trap must cost like a lost fish, not free spam
    if(st.escapes>=3)this.finishRun(false,'Cá thoát quá 3 lần.');}}}
 private photoScore(st:any){const p=st.points[st.cp];if(!p)return null;
  const dx=p.x-this.pos.x,dz=p.z-this.pos.z;const dist=Math.hypot(dx,dz);
  const bearing=Math.atan2(dx,dz);const forward=this.camYaw+Math.PI;
  let diff=Math.abs(((bearing-forward)%(Math.PI*2)+Math.PI*3)%(Math.PI*2)-Math.PI);
  // Photo kit: 40% wider framing tolerance (better glass / tripod).
  const align=THREE.MathUtils.clamp(1-diff/(.55*(this.jobEquipped('photo')?1.4:1)),0,1);
  const pitch=THREE.MathUtils.clamp(1-Math.abs(this.camPitch-.3)/.5,0,1);
  const distScore=THREE.MathUtils.clamp(1-Math.abs(dist-17)/22,0,1);
  const golden=(this.time>5.8&&this.time<7.6)||(this.time>16.8&&this.time<18.9);
  const light=golden?1:(this.time>18.9||this.time<5.8)?.58:.82;
  const pp=this.partnerPos();
  // Duo bonus only when the partner is actually inside the frame:
  // near the subject but behind the camera / outside the cone paid too.
  let duo=0;
  if(pp&&Math.abs(pp.y-this.pos.y)<=3&&Math.hypot(pp.x-p.x,pp.z-p.z)<8){
   const pb=Math.atan2(pp.x-this.pos.x,pp.z-this.pos.z);
   const pd=Math.abs(((pb-forward)%(Math.PI*2)+Math.PI*3)%(Math.PI*2)-Math.PI);
   if(pd<.45&&Math.hypot(pp.x-this.pos.x,pp.z-this.pos.z)<dist+6)duo=1;}
  // Full sight line, not 65% of it and not only past 8m: a wall just in
  // front of the subject (or between a close photographer and subject)
  // read as clear and paid full score through it. The subject's own
  // collider (fountain/pedestal) is excluded inside losBlocked.
  const blocked=this.losBlocked(this.pos.x,this.pos.z,p.x,p.z,.875,true);
  return {align,pitch,dist,distScore,light,duo,golden,blocked,
   total:Math.round(320*(.42*align+.18*pitch+.18*light+.22*distScore))+duo*70};}
 private upd_photo(dt:number,st:any){const p=st.points[st.cp];if(!p){this.stageDone();return;}
  const s=this.photoScore(st)!;st.photo=s;
  st.objective=`${p.label} — ${Math.round(s.dist)} m • bố cục ${Math.round(s.align*100)}%`+
   (s.blocked?' • chủ thể bị che!':'')+(s.golden?' • giờ vàng!':'')+(s.duo?' • đồng đội trong khung!':'')+' • bấm E chụp';}
 private shootPhoto(){const run=this.run,st=run?.stage;if(!run||!st||st.kind!=='photo')return;
  if(this.downed||this.inside||this.currentVehicle)return;
  const s=this.photoScore(st);if(!s)return;
  if(st.elapsed-(st.lastShotAt??-9)<.7)return; // shutter cooldown: E-spam farmed penalties/flash
  st.lastShotAt=st.elapsed;
  if(s.dist>42){this.toast('Chủ thể quá xa ('+Math.round(s.dist)+' m) — tới gần hơn rồi chụp.');return;}
  if(!this.grounded){this.toast('Đang nhảy — ảnh sẽ mờ. Đứng vững rồi chụp.');return;}
  if(s.blocked){this.toast('Chủ thể bị vật cản che — đổi góc chụp.');return;}
  this.emote='photo';this.emoteTimer=2.2;
  if(s.align<.35){this.addScore(-30);this.audio.crash(.3);
   this.toast('Ảnh mờ/lệch khung! Xoay chuột căn chủ thể vào giữa khung.');return;}
  this.addScore(s.total);run.combo++;run.maxCombo=Math.max(run.maxCombo,run.combo);
  this.audio.success();this.photoFlash=1; // rendered by main.ts overlay (st.flash was dead)
  if(!this.save.collections.includes('photo:'+st.points[st.cp].label))
   this.save.collections.push('photo:'+st.points[st.cp].label);
  if(Math.hypot(st.points[st.cp].x-(-185),st.points[st.cp].z-48)<70)
   this.epilogueFestivalDeed('photo'); // duo in frame is a bonus, not a market substitute
  this.toast(`Ảnh ${s.total} điểm${s.duo?' (có đồng đội trong khung)':''}${s.golden?' — giờ vàng!':''}`);
  this.syncMech('photo',`${run.title} • ảnh ${s.total} điểm`);
  st.cp++;if(st.cp>=st.points.length)this.stageDone();
  else{run.state='travel';st.started=false;st.photo=null;run.wpKey='';st.timerInTravel=true;
   this.toast('Tiếp theo: '+st.points[st.cp].label);}}
 private spawnGuards(st:any){st.guardState=(st.guards||[]).map((g:any)=>{
   const fig=this.figure(0x2b3138,0x1c2026,true);const cone=this.visionCone();
   fig.add(cone);fig.position.set(g.x,surfaceHeight(g.x,g.z),g.z);fig.rotation.y=g.yaw||0;
   this.mechGroup.add(fig);this.guardMeshes.push(fig);
   return {...g,fig,wp:0,pause:0,yaw:g.yaw||0,speed:2.1};});}
 private losBlocked(x1:number,z1:number,x2:number,z2:number,tMax=.875,excludeEndpoint=false){
  for(let i=1;i<8;i++){const t=i/8;if(t>tMax)break;const x=x1+(x2-x1)*t,z=z1+(z2-z1)*t;
   for(const c of this.colliders.queryInto(this.colliderScratch,x,z,6)){
    // Photo subject standing in/on its own landmark collider must not
    // self-block every shot; a wall the subject is NOT inside still does.
    if(excludeEndpoint&&Math.abs(x2-c.x)<c.hw&&Math.abs(z2-c.z)<c.hd)continue;
    if(Math.abs(x-c.x)<c.hw&&Math.abs(z-c.z)<c.hd&&(c.y1??3)>1.4)return true;}}
  return false;}
 /** Move a mission actor (guard/escort/runner) one step with real
  *  collision: statics, every vehicle footprint and people. They used
  *  to integrate straight through buildings, parked/traffic cars and
  *  the player. Returns the distance actually moved so callers can
  *  re-route when pinned. Substepped so a fast runner cannot tunnel
  *  through a thin fence/prop between frames. */
 private moveActor(pos:THREE.Vector3,dx:number,dz:number,dt:number){
  const total=Math.hypot(dx,dz);if(!total||!dt)return 0;
  const n=Math.min(4,Math.max(1,Math.ceil(total/.22)));
  const sx=dx/n,sz=dz/n;let moved=0;
  for(let i=0;i<n;i++){
   const bx=pos.x,bz=pos.z;pos.x+=sx;pos.z+=sz;
   this.collide(pos,.38);
   const nowMs=Date.now();
   const veh=(ox:number,oz:number,oy:number,oyaw:number,olen:number,owid:number,oheight=1.6)=>{
    if(oy+oheight<=pos.y||pos.y+1.7<=oy)return;
    if(Math.hypot(ox-pos.x,oz-pos.z)>(olen/2+1.2))return;
    resolveVehiclePairRaw(pos,0,.76,.76,ox,oz,oyaw,olen,owid,.01);};
   for(const [id,o] of this.vehicles){if(this.isVehicleSold(id,nowMs))continue;
    const od=collisionDims(o.spec),oyaw=o.group.rotation.y;
    veh(o.group.position.x+Math.sin(oyaw)*od.center,
     o.group.position.z+Math.cos(oyaw)*od.center,o.group.position.y,
     oyaw,od.length,od.width,Math.max(1.6,od.height));}
   for(const t of this.npcs.traffic){if(!t.active)continue;const ts=VEHICLES[t.veh.kind];
    veh(t.veh.group.position.x,t.veh.group.position.z,t.veh.group.position.y,
     t.veh.group.rotation.y,ts.length,ts.width,Math.max(1.6,ts.height));}
   for(const u of this.policeUnits){if(!u.veh.group.visible)continue;
    veh(u.veh.group.position.x,u.veh.group.position.z,u.veh.group.position.y,
     u.veh.group.rotation.y,u.veh.spec.length,u.veh.spec.width,Math.max(1.6,u.veh.spec.height));}
   if(!this.currentVehicle&&!this.inside)
    separateFromCircle(pos,this.pos.x,this.pos.z,.78);
   for(const r of this.remote.values()){
    if(!r.connected||r.hidden||r.vehicleId)continue;
    const rp=r.char.group.position;
    if(Math.abs(rp.y-pos.y)<=1.6)separateFromCircle(pos,rp.x,rp.z,.78);}
   this.collide(pos,.38);
   moved+=Math.hypot(pos.x-bx,pos.z-bz);}
  pos.y=stepVisualY(pos.y,surfaceHeight(pos.x,pos.z,pos.y),dt);
  return moved;}
 private upd_stealth(dt:number,st:any){const run=this.run;let seen=0;
  const spd=Math.hypot(this.vel.x,this.vel.z);const sprinting=spd>6;
  for(const g of st.guardState||[]){
   const patrol=g.patrol||[];const target=patrol[g.wp%Math.max(1,patrol.length)];
   if(target&&g.pause<=0){const dx=target.x-g.fig.position.x,dz=target.z-g.fig.position.z;
    const d=Math.hypot(dx,dz);
    if(d<1.2){g.wp++;g.pause=1.6;}
    else{g.yaw=Math.atan2(dx,dz);
     const want=g.speed*dt;
     const moved=this.moveActor(g.fig.position,
      Math.sin(g.yaw)*want,Math.cos(g.yaw)*want,dt);
     // Pinned against a wall/car on the way to a patrol point: give
     // up on that point instead of grinding through it forever.
     if(moved<want*.25){g.stuckT=(g.stuckT||0)+dt;
      if(g.stuckT>1.2){g.stuckT=0;g.wp++;g.pause=.8;}}
     else g.stuckT=0;}}
   else if(g.pause>0){g.pause-=dt;g.yaw+=Math.sin(st.elapsed*1.4+g.x)*dt*.9;}
   g.fig.position.y=stepVisualY(g.fig.position.y,surfaceHeight(g.fig.position.x,g.fig.position.z,g.fig.position.y),dt);
   g.fig.rotation.y=g.yaw;this.animateFigure(g.fig,dt,g.pause>0?0:g.speed);
   const dx=this.pos.x-g.fig.position.x,dz=this.pos.z-g.fig.position.z;
   const dist=Math.hypot(dx,dz);
   let ang=Math.abs(((Math.atan2(dx,dz)-g.yaw)%(Math.PI*2)+Math.PI*3)%(Math.PI*2)-Math.PI);
   const inCone=dist<16&&ang<.62&&Math.abs(this.pos.y-g.fig.position.y)<=2.6;
   const noise=sprinting&&dist<10&&Math.abs(this.pos.y-g.fig.position.y)<=3.5;
   if((inCone&&!this.losBlocked(g.fig.position.x,g.fig.position.z,this.pos.x,this.pos.z))||noise){
    let rate=(1.5-dist/16)*(this.crouch?.42:1)*(this.currentVehicle?1.8:1)*(noise?1.3:1);
    seen=Math.max(seen,rate);}}
   const disguiseRelief=1-Math.min(.55,(st.disguise||0)*.09);
   if(seen>0)st.detection=Math.min(100,st.detection+seen*38*disguiseRelief*dt);
   else st.detection=Math.max(0,st.detection-16*dt); // decay when unseen (was bound to if(this.run): never decayed)
   if(this.run)this.run.maxDetection=Math.max(this.run.maxDetection||0,st.detection);
  const coneColor=this.save.settings.colorblindObjective
   ?(st.detection>65?0xd55e00:st.detection>30?0xe69f00:0x56b4e9)
   :(st.detection>65?0xe86a5a:st.detection>30?0xe8c98a:0x9db894);
  for(const g of st.guardState||[]){
   const cone=g.fig.children[g.fig.children.length-1] as THREE.Mesh;
   (cone.material as THREE.MeshBasicMaterial).color.set(coneColor);
   (cone.material as THREE.MeshBasicMaterial).opacity=.1+st.detection/100*.16;}
  if(st.detection>=100){this.finishRun(false,'Bị bảo vệ phát hiện và mời ra ngoài.');return;}
  if(st.cp<st.points.length){const p=st.points[st.cp];
   const d=Math.hypot(this.pos.x-p.x,this.pos.z-p.z);
   st.objective=`Khảo sát dấu vết ${st.cp+1}/${st.points.length}`+
    (d<4?(spd<1.2?' — đang ghi chép…':' — đứng yên để ghi chép'):` — còn ${Math.round(d)} m`)+
    ' • Ctrl ngồi xổm, đừng chạy gần bảo vệ';
   if(d<4&&spd<1.2&&!this.currentVehicle&&this.atStageLevel(p.x,p.z)){st.hold+=dt/2;
    if(st.hold>=1){st.hold=0;st.cp++;this.addScore(200);this.audio.pickup();}}
   else st.hold=Math.max(0,st.hold-dt*.5);}
  else{const d=Math.hypot(this.pos.x-st.exit.x,this.pos.z-st.exit.z);
   st.objective='Rút ra điểm hẹn — còn '+Math.round(d)+' m';
   if(d<4.5&&this.atStageLevel(st.exit.x,st.exit.z)){this.addScore(st.detection<30?260:120);this.stageDone();}}}
 private spawnEscort(st:any){const shirts=['#d95d4e','#315d7d','#3f7d3a','#a44a7a','#d29a3a'];
  const appearance={...defaultAppearance,shirt:shirts[Math.floor(Math.random()*shirts.length)],
   hairStyle:Math.floor(Math.random()*3)};
  this.escortChar=new Character(appearance,st.npcName||'Khách');this.polishCharacterPlate(this.escortChar,st.npcName||'Khách',this.save.settings.colorblindObjective?'#56b4e9':'#9db894');
  this.escortChar.group.position.set(st.from.x,surfaceHeight(st.from.x,st.from.z),st.from.z);
  this.env.scene.add(this.escortChar.group);
  st.phase=st.mode==='rescue'?'reach':'follow';st.health=100;st.stopIdx=0;st.warnT=0;st.closeness=0;st.closenessN=0;}
 private upd_escort(dt:number,st:any){const run=this.run;const npc=this.escortChar;if(!npc)return;
  const np=npc.group.position;const distMe=Math.hypot(this.pos.x-np.x,this.pos.z-np.z);
  let moveTo:any=null,speed=0;
  if(st.phase==='reach'){st.objective=st.fromLabel
    ?`${st.fromLabel} — còn ${Math.round(distMe)} m`
    :`Tìm ${st.npcName} — còn ${Math.round(distMe)} m`;
   if(distMe<4&&Math.abs(this.pos.y-np.y)<=2.6){st.phase='follow';this.addScore(150);this.toast(st.toLabel?'Đã gặp! '+st.toLabel+', đừng đi quá xa.':'Đã tìm thấy! Đưa về điểm an toàn, đừng đi quá xa.');}
   npc.update(dt,'idle',0);return;}
  if(st.mode==='lead'){const route=st.route||[st.to];const target=route[st.stopIdx||0];
   if(target){const d=Math.hypot(target.x-np.x,target.z-np.z);
    if(d<2){st.stopIdx=(st.stopIdx||0)+1;this.addScore(90);}
    // No abandon-timer fail: the leader waits when the player lags
    // behind, but keeps walking if the player ran ahead to the
    // destination (waiting then deadlocked against the waypoint).
    else if(distMe<=18
      ||Math.hypot(this.pos.x-target.x,this.pos.z-target.z)<d){moveTo=target;speed=3.1;}}
   if((st.stopIdx||0)>=route.length){this.addScore(120+Math.round(220*(st.closenessN?st.closeness/st.closenessN:0)));this.stageDone();return;}
   st.closeness+=distMe<9?dt:0;st.closenessN+=dt; // dt-weighted: frame-count skewed the bonus by fps
   // Label must match motion (qa8h-r13): player ran ahead -> leader is
   // proceeding to the target, not "đang chờ bạn"; only a truly stopped
   // leader (player lagging behind) is waiting.
   st.objective=moveTo&&distMe>18
    ?`${st.npcName} đang đi tới điểm hẹn — bạn đang đi trước (${Math.round(distMe)} m), chờ họ ở điểm đến`
    :distMe>18?`${st.npcName} đang chờ bạn (${Math.round(distMe)} m) — tới gần để đi tiếp`
    :`Đi cùng ${st.npcName}, nghe kể chuyện thành phố`;}
  else{ // follow / rescue / tour
   const stops=st.stops||[];const stop=stops[st.stopIdx];
   if(stop){const dMe=Math.hypot(this.pos.x-stop.x,this.pos.z-stop.z);
    const dNpc=Math.hypot(np.x-stop.x,np.z-stop.z);
    // Content rescue stops name the authored middle stage (qua
    // ngã tư, sơ cứu tại chỗ); only tour stops are story points.
    st.objective=st.contentStops
     ?`${stop.label||st.label} — cả hai cùng vào vòng sáng`
     :`Điểm kể chuyện ${st.stopIdx+1}/${stops.length}`+
      (stop.label?` — ${stop.label}`:'')+` — cả hai cùng vào vòng sáng`;
    // Guest XZ alone counted a guest on the sand below the pier
    // deck as inside the deck ring: feet must be on the stop's own
    // floor (pointFeetY), within a step/promenade tolerance.
    if(dMe<5&&dNpc<7&&this.atStageLevel(stop.x,stop.z)
     &&Math.abs(np.y-this.pointFeetY(stop.x,stop.z))<=1){st.hold+=dt*(this.jobEquipped('tour')?1.4:1);if(st.hold>2.4){st.hold=0;st.stopIdx++;this.addScore(140);
      this.toast(st.contentStops?'Xong chặng này, đi tiếp cùng '+st.npcName+'.':'Khách rất thích câu chuyện ở điểm này.');
      // Authored route: the last stop IS the destination (to), so
      // finishing it finishes the stage — the generic fall-through
      // made the group re-arrive at the same point under a nameless
      // "đưa tới nơi" objective. Generic/tour-6 stops keep that leg.
      if(st.routeStops&&st.stopIdx>=stops.length){
       this.addScore(Math.round(220+st.health*1.6));this.stageDone();return;}}}
    else st.hold=0;}
   else{const d=Math.hypot(this.pos.x-st.to.x,this.pos.z-st.to.z);
    st.objective=st.toLabel
     ?`${st.toLabel} — còn ${Math.round(d)} m • sức khỏe ${Math.round(st.health)}%`
     :`Đưa ${st.npcName} tới nơi — còn ${Math.round(d)} m • sức khỏe ${Math.round(st.health)}%`;
    if(d<6&&distMe<11&&this.atStageLevel(st.to.x,st.to.z)
     &&Math.abs(np.y-this.pointFeetY(st.to.x,st.to.z))<=1){this.addScore(Math.round(220+st.health*1.6));this.stageDone();return;}}
   if(distMe>4.2){moveTo={x:this.pos.x,z:this.pos.z};speed=Math.min(7.6,2.4+distMe*.32);}
   // No abandon-timer fail: the escort keeps following and waits;
   // only health hazards can fail this stage. Label matches motion:
   // at >30m they are chasing you, not waiting for you to come back.
   if(distMe>30)st.objective=moveTo
    ?`${st.npcName} đang đuổi theo bạn (${Math.round(distMe)} m) — chậm lại để họ bắt kịp`
    :`${st.npcName} đang chờ bạn quay lại (${Math.round(distMe)} m)`;
   // hazards: traffic + storm/water drain escort health
   const hazardK=this.jobEquipped('tour')?.6:1; // tour kit: guests endure hazards 40% better
   for(const t of this.npcs.traffic){const tp=t.veh.group.position;
    if(Math.hypot(tp.x-np.x,tp.z-np.z)<3.6){st.health-=dt*7*hazardK;
     const now=performance.now();if(now-(st.hazardToast||0)>5000){st.hazardToast=now;
      this.toast('Cẩn thận xe cộ gần '+st.npcName+'!');}break;}}
   if(this.weather.includes('bão'))st.health-=dt*1.1*hazardK;
   // Feet at the waterline, not XZ alone (r33): deck edges outside
   // the isWater exceptions (rural dock top .94, strip x[-180,-179])
   // drained escort health like swimming — the deck-over-water case
   // updatePlayer already gates by surface height.
   if(this.isWater(np.x,np.z)&&np.y<.3)st.health-=dt*4*hazardK;
   if(st.health<=0){this.finishRun(false,st.npcName+' không chịu nổi hành trình nữa.');return;}}
  if(moveTo){const dx=moveTo.x-np.x,dz=moveTo.z-np.z;const d=Math.hypot(dx,dz)||1;
   const want=speed*dt;
   const moved=this.moveActor(np,dx/d*want,dz/d*want,dt);
   // Escort NPCs walk straight lines between authored points: pinned on
   // a building corner / parked car they ground forever (lead mode is a
   // hard softlock — the player cannot pull the leader, and the warn
   // timer only fires when the PLAYER walks away). Same recovery as
   // rival Vy: barely moved for 2.5s while far from the target, step
   // them to dry ground partway there. Player must be nearby, so this
   // never teleports an abandoned escort across the map for free.
   if(moved<want*.25&&d>6&&distMe<28){st.stuckT=(st.stuckT||0)+dt;
    if(st.stuckT>2.5){st.stuckT=0;
     const q=this.dryPoint({x:np.x+dx*.45,z:np.z+dz*.45});
     np.set(q.x,surfaceHeight(q.x,q.z),q.z);}}
   else st.stuckT=0;
   npc.group.rotation.y=Math.atan2(dx,dz);npc.update(dt,speed>4.6?'run':'walk',speed);}
  else{st.stuckT=0;npc.update(dt,'idle',0);}
  // Escort looks back at the player when close/waiting (head-look r13);
  // while leading far ahead the gaze stays on the route.
  if(distMe<9){const look=headLookToward(npc.group.rotation.y,
    this.pos.x-np.x,this.pos.z-np.z,(np.y+1.6)-(this.pos.y+1.55));
   npc.lookYaw=look.yaw;npc.lookPitch=look.pitch;}
  else{npc.lookYaw=0;npc.lookPitch=0;}}
 private upd_taxi(dt:number,st:any){const run=this.run;
  // Same vehicle gate as beginBlocker, enforced in the update itself:
  // swapping to a bicycle/boat mid-trip must not board or drop the
  // passenger even if a caller ticks the stage directly.
  const block=this.beginBlocker(st);
  if(block){st.objective=block;return;}
  const v=this.currentVehicle?this.vehicles.get(this.currentVehicle):null;
  if(!st.passengerFigure){st.passengerFigure=this.figure(0xa44a7a,0x26384f);
   st.passengerFigure.position.set(st.pickup.x,surfaceHeight(st.pickup.x,st.pickup.z),st.pickup.z);
   this.mechGroup.add(st.passengerFigure);this.guardMeshes.push(st.passengerFigure);}
  if(st.phase!=='drop'){st.phase='pickup';
   const d=Math.hypot(this.pos.x-st.pickup.x,this.pos.z-st.pickup.z);
   st.objective=`Đón khách — còn ${Math.round(d)} m (dừng xe cạnh khách)`;
   this.animateFigure(st.passengerFigure,dt,0);
   if(v&&d<8&&Math.abs(v.speed)<1.2&&this.atStageLevel(st.pickup.x,st.pickup.z,v.group.position.y)){st.phase='drop';st.passengerFigure.visible=false;
    run.integrity=100;this.addScore(140);this.toast('Khách đã lên xe. Lái êm nhé!');}
   return;}
  if(!v){st.objective='Khách đang chờ trên xe — quay lại xe!';return;}
  const accel=Math.abs(v.speed-(st.lastSpeed??v.speed))/Math.max(dt,.001);st.lastSpeed=v.speed;
  if(accel>10)this.damageIntegrity(dt*4,'Phanh/tăng tốc gấp làm khách hoảng');
  if(Math.abs(v.speed)>27)this.damageIntegrity(dt*2.6,'Chạy quá nhanh, khách bám chặt tay vịn');
  const d=Math.hypot(v.group.position.x-st.drop.x,v.group.position.z-st.drop.z);
  st.objective=`Chở khách tới nơi — còn ${Math.round(d)} m • độ êm ${Math.round(run.integrity)}%`;
  if(d<7&&Math.abs(v.speed)<1.2&&this.atStageLevel(st.drop.x,st.drop.z,v.group.position.y)){this.addScore(Math.round(220+run.integrity*2.2));this.stageDone();}}
 private spawnRunner(st:any){this.runnerMesh=this.figure(0x8a3324,0x22262b,true);
  this.runnerMesh.position.set(st.from.x,surfaceHeight(st.from.x,st.from.z),st.from.z);
  this.mechGroup.add(this.runnerMesh);st.runnerPos={x:st.from.x,z:st.from.z};st.jukeT=0;st.jukeA=0;}
 private upd_chase(dt:number,st:any){const run=this.run;const r=this.runnerMesh;if(!r)return;
  const rp=r.position;const dx=rp.x-this.pos.x,dz=rp.z-this.pos.z;const dist=Math.hypot(dx,dz);
  st.jukeT-=dt;if(st.jukeT<=0){st.jukeT=1.4+Math.random()*1.6;st.jukeA=(Math.random()-.5)*1.5;}
  // Fatigue keeps deepening past the injured-player speed cap (3.4):
  // at .78 the runner held 4.37 m/s forever, so an injured player
  // could chase endlessly without ever closing (no timer fail by
  // design). By ~65s he is slower than a limping player.
  const stamina=st.elapsed>65?.55:st.elapsed>45?.62:st.elapsed>28?.78:st.elapsed>16?.9:1;
  const sp=(st.speed||5.6)*stamina*(this.currentVehicle?1.12:1);
  let ang=Math.atan2(dx,dz)+st.jukeA;
  // steer away from water / world edge
  const nx=rp.x+Math.sin(ang)*14,nz=rp.z+Math.cos(ang)*14;
  if(this.isWater(nx,nz)||Math.abs(nx)>420||Math.abs(nz)>420)ang+=2.2;
  {const want=sp*dt;
   const moved=this.moveActor(rp,Math.sin(ang)*want,Math.cos(ang)*want,dt);
   // Blocked by a wall/car: juke to a new heading next tick instead
   // of running in place inside the obstacle.
   if(moved<want*.3){st.jukeT=0;st.jukeA=(Math.random()-.5)*2.4;}}
  r.rotation.y=ang;this.animateFigure(r,dt,sp);
  st.runnerPos={x:rp.x,z:rp.z};
  st.objective=this.currentVehicle?'Xuống xe mới bắt được kẻ trộm!':
   `Đuổi bắt — còn ${Math.round(dist)} m${this.life().injured?' • bạn đang bị thương, hắn sắp mệt hẳn':st.elapsed>16?' • hắn đang mệt dần':''}`;
  if(dist<2.9&&!this.currentVehicle&&Math.abs(this.pos.y-rp.y)<=2.6){this.addScore(Math.round(300+Math.max(0,(st.timeLimit-st.elapsed))*4));
   this.toast('Bắt được rồi!');this.stageDone();}}
 private upd_choice(dt:number,st:any){if(!st.asked){st.asked=true;this.run.waitChoice=true;
   document.exitPointerLock?.();this.events.emit('choice',{title:this.run.title,options:st.options});}
  st.objective=st.label;}
 // ---- hide & seek (online roles via server privacy + client seek phase) ----
 private endHideSeekServer(){if(this.mode==='online')
  this.net.send({type:'interact',target:'hide-seek',action:'hide-seek-end'});}
 startHideSeekOnline(){const partner=[...this.remote.values()].find(r=>r.connected);
  if(this.mode!=='online'||!partner){this.toast('Trốn tìm cần đồng đội đang kết nối trong phòng.');return false;}
  // Swap-roles rematch calls this directly, bypassing startMinigame's
  // cooldown: a colluding pair could tag instantly every ~31s round
  // and farm repeat reward far above the anti-farm cap.
  const hsWait=this.cooldownLeft('mini:mini-0',MINIGAMES[0].play.reward.cooldownSec||300);
  if(hsWait>0){this.toast(`Trốn tìm đang nghỉ nhận thưởng, thử lại sau ${Math.ceil(hsWait/60)} phút.`);return false;}
  if(this.run){this.toast('Đang làm “'+this.run.title+'” — phím G để bỏ trước.');return false;}
  // Beginning blocked (vehicle/home) desynced the clocks: blind ticked
  // down in travel while the hider's phase had not even started.
  if(this.currentVehicle||this.inside||this.downed||this.lockpick||this.pendingTheft){
   this.toast('Xuống xe / ra khỏi nhà rồi mới bắt đầu trốn tìm.');return false;}
  this.net.send({type:'interact',target:'hide-seek',action:'hide-seek'});
  const def={id:'mini-0',source:'minigame',title:'Trốn tìm thành phố',objective:'Bạn là người tìm.',
   reward:MINIGAMES[0].reward,xp:70,parScore:600,parTime:150,bestKey:'mini:mini-0',swapRoles:true,repeatPct:MINIGAMES[0].play.reward.repeatPct,
   stages:[{kind:'hide-seek',label:'Trốn tìm: bạn là người tìm',x:this.pos.x,z:this.pos.z,role:'seeker',timeLimit:150}]};
  if(this.startRun(def)){this.run.blind=30;this.syncMech('hideseek','seeker');return true;}return false;}
 private startHideSeekHider(){
  // Never hijack the partner's current run (campaign/heist was silently
  // cleared): refuse and tell the seeker, who ends their round cleanly.
  // In a vehicle counts as busy too (the seeker side already refuses):
  // beginBlocker kept the hider's stage in travel while the seeker's
  // 30+120s clock ran out, then the hider began a fresh full clock
  // after the seeker had already lost — both sides could "win".
  if(this.run||this.inside||this.downed||this.currentVehicle
   ||this.lockpick||this.pendingTheft
   ||this.cooldownLeft('mini:mini-0',MINIGAMES[0].play.reward.cooldownSec||300)>0){
   this.endHideSeekServer();
   this.syncMech('hideseek-busy',this.run?this.run.title:'chưa sẵn sàng');
   this.toast('Đồng đội bắt đầu trốn tìm nhưng bạn đang bận/nghỉ nhận thưởng — lượt này đã hủy.');return;}
  const def={id:'mini-0',source:'minigame',title:'Trốn tìm thành phố',objective:'Bạn là người trốn.',
   reward:MINIGAMES[0].reward,xp:70,parScore:600,parTime:150,bestKey:'mini:mini-0',swapRoles:true,repeatPct:MINIGAMES[0].play.reward.repeatPct,
   stages:[{kind:'hide-seek',label:'Trốn tìm: bạn là người trốn',x:this.pos.x,z:this.pos.z,role:'hider',timeLimit:150}]};
  this.startRun(def);this.toast('Đồng đội là người tìm. Bạn có 30 giây trốn, sống sót thêm 120 giây để thắng!');}
 private initHideSeek(st:any){st.phase='hide';st.phaseT=30;st.seekT=120;
  if(st.soloSeek){ // nearest 3 to the plaza: slice(0,3) hid named NPCs
   // across the whole city (old town/port) with only hot/cold in 180s.
   const valid=(a:any)=>!a.homeHidden&&a.activity!=='sleep'&&a.activity!=='home';
   const near=[...this.npcs.agents]
    .sort((a,b)=>Math.hypot(a.char.group.position.x-st.x,a.char.group.position.z-st.z)
      -Math.hypot(b.char.group.position.x-st.x,b.char.group.position.z-st.z));
   // Sleeping/home-hidden NPCs are invisible inside a house: picking
   // them made an unfindable target whose XZ tag worked through walls.
   const pool=near.filter(valid);
   st.targets=(pool.length>=3?pool:near).slice(0,3).map(a=>({agent:a,found:false}));
   st.phase='seek';st.phaseT=st.timeLimit||180;}}
 private upd_hide_seek(dt:number,st:any){const run=this.run;
  if(st.soloSeek){st.phaseT-=dt; // par marker only: overtime, never a timer fail
   for(const t of st.targets){if(t.found)continue;
    if(t.agent.homeHidden||t.agent.activity==='sleep'||t.agent.activity==='home'){
     const taken=new Set(st.targets.map((x:any)=>x.agent));
     const repl=[...this.npcs.agents].filter((a:any)=>!taken.has(a)&&!a.homeHidden
       &&a.activity!=='sleep'&&a.activity!=='home')
      .sort((a,b)=>Math.hypot(a.char.group.position.x-this.pos.x,a.char.group.position.z-this.pos.z)
        -Math.hypot(b.char.group.position.x-this.pos.x,b.char.group.position.z-this.pos.z))[0];
     if(repl){t.agent=repl;this.toast('Một người trốn đã về nhà — đổi mục tiêu: '+repl.def.name);}}}
   const left=st.targets.filter((t:any)=>!t.found);
   if(!left.length){this.stageDone();return;}
   let nearest=1e9;for(const t of left){const p=t.agent.char.group.position;
    nearest=Math.min(nearest,Math.hypot(this.pos.x-p.x,this.pos.z-p.z));}
   st.hotCold=nearest;
   st.objective=`Tìm ${left.map((t:any)=>t.agent.def.name).join(', ')}: còn ${left.length}/3 • ${st.phaseT>0?'còn '+Math.ceil(st.phaseT)+' giây tới mốc điểm':'quá mốc điểm +'+Math.ceil(-st.phaseT)+' giây, cứ tìm tiếp'} • người gần nhất ~${Math.round(nearest)} m ${nearest<10?'— rất nóng!':nearest<30?'— nóng dần':''} (tới gần bấm E)`;
   return;}
  if(st.phase==='hide'){st.phaseT-=dt;
   st.objective=st.role==='seeker'?`Nhắm mắt đếm… còn ${Math.ceil(st.phaseT)} giây (không di chuyển được)`:
    `Trốn đi! Còn ${Math.ceil(st.phaseT)} giây chuẩn bị`;
   if(st.phaseT<=0){st.phase='seek';st.phaseT=st.seekT;
    this.toast(st.role==='seeker'?'Hết giờ trốn! Đi tìm đồng đội (bản đồ nhỏ không hiện vị trí).':'Người tìm bắt đầu đi tìm!');}
   return;}
  // Partner gone: end after a reconnect grace instead of a hollow
  // timeout win/loss against nobody.
  const partner=[...this.remote.values()].find(r=>r.connected);
  if(!partner){st.partnerGoneT=(st.partnerGoneT||0)+dt;
   st.objective='Đồng đội mất kết nối — chờ nối lại…';
   if(st.partnerGoneT>15){this.endHideSeekServer();this.clearRun(false);
    this.toast('Đồng đội mất kết nối quá lâu — hủy lượt trốn tìm, không tính thưởng.');}
   return;}
  st.partnerGoneT=0;st.phaseT-=dt;
  // Visibility is server-driven (hidden flag + proximity reveal); the
  // old visible=false here was overwritten by remote interpolation
  // later in the same frame, so the hider model showed anyway.
  if(st.role==='seeker'){
   st.objective=`Tìm đồng đội — còn ${Math.ceil(st.phaseT)} giây (tới gần bấm E để bắt)`;
   if(st.phaseT<=0){this.endHideSeekServer();
    this.finishRun(false,'Hết giờ! Người trốn thắng lượt này.');}}
  else{st.objective=`Sống sót thêm ${Math.ceil(st.phaseT)} giây nữa để thắng!`;
   if(st.phaseT<=0){this.endHideSeekServer();this.syncMech('survived','hider');
    // Hider wins by running the full clock, so time bonus is always 0:
    // at 420 the max total was 570 < parScore 600 (S/A unreachable,
    // unlike the seeker). 560 makes a clean survival an S.
    this.addScore(560);this.finishRun(true);}}}
 private tagHideSeek(){const run=this.run,st=run?.stage;if(!run||!st||st.kind!=='hide-seek')return;
  if(this.downed||this.inside||this.currentVehicle)return;
  if(st.soloSeek){for(const t of st.targets){if(t.found)continue;
    const p=t.agent.char.group.position;
    if(Math.hypot(this.pos.x-p.x,this.pos.z-p.z)<4&&Math.abs(this.pos.y-p.y)<3){t.found=true;this.addScore(220);
     this.audio.success();this.toast('Tìm thấy '+t.agent.def.name+'!');
     if(st.targets.every((x:any)=>x.found))this.stageDone();return;}}
   this.toast('Chưa thấy ai ở đây…');return;}
  if(st.role!=='seeker'||st.phase!=='seek')return;
  const pp=[...this.remote.values()].find(r=>r.connected);
  if(pp&&Math.hypot(this.pos.x-pp.char.group.position.x,this.pos.z-pp.char.group.position.z)<4.2
   &&Math.abs(this.pos.y-pp.char.group.position.y)<3){
   this.endHideSeekServer();
   this.syncMech('caught','seeker');this.addScore(420);this.finishRun(true);}
  else this.toast('Chưa bắt được ai ở đây…');}
 // ---- prompts / interact / hints / sync / view ----
 runPrompt(){const run=this.run;if(!run||run.state==='travel'||run.state==='countdown')return null;
  const st=run.stage;if(!st||this.beginBlocker(st)||!this.atFrozenPoint(st))return null;
  switch(st.kind){
   // Digit-judged phases (memory 1-4, diagnose-choose 1-3) must not
   // promise E: seqHit returns early there, so the E prompt was a dead
   // keypress teaching the wrong input (memory had no prompt at all
   // and E fell through to NPC/place). Teach the real keys, action
   // 'none' like hunt-hold/fishing-reel; needle/cook/fix keep E.
   case 'sequence':return st.variant==='memory'
     ?{kind:'run',action:'none',label:st.memPhase==='input'?'Nhập lại dấu khắc bằng phím 1–4':'Ghi nhớ dấu khắc — sắp nhập bằng phím 1–4'}
     :st.variant==='diagnose'&&st.diagPhase==='choose'
     ?{kind:'run',action:'none',label:'Chẩn đoán bằng phím 1–3'}
     // Shot is judged on power (~0.72) then angle (centre), not the
     // needle green zone the generic label promised (r64).
     :st.variant==='shot'
     ?{kind:'run',action:'seq',label:st.power==null?'Canh lực ném (E)':'Canh góc ném (E)'}
     :{kind:'run',action:'seq',label:st.variant==='cook'?'Thêm lửa (E)':'Bấm đúng vùng xanh (E)'};
   case 'fishing':return st.phase==='reel'?{kind:'run',action:'none',label:'Giữ E kéo cá, nhả E khi dây căng'}:
    {kind:'run',action:'hook',label:st.phase==='bite'?'Giật cần ngay! (E)':'Chờ cá cắn… (đừng giật sớm)'};
   case 'photo':return {kind:'run',action:'photo',label:'Chụp ảnh (E)'};
   case 'carry':if((st.phase==='pickup'||st.phase==='dropped')&&!st.transport){
     const at=st.phase==='pickup'?st.pickup:st.cratePos;
     if(Math.hypot(this.pos.x-at.x,this.pos.z-at.z)<5&&!this.currentVehicle&&this.atStageLevel(at.x,at.z))
      return {kind:'run',action:'pickup',label:st.phase==='pickup'?'Nhận hàng (E)':'Nhặt hàng (E)'};}
    return run.carrying?{kind:'run',action:'none',label:'Đang mang hàng — Q đặt xuống'}:null;
   // Same dig radius upd_hunt judges (lost kit widens 4.2 -> 5.88):
   // a fixed 4.2 prompt left the kit's outer ring promptless.
   case 'hunt':return !st.found&&Math.hypot(this.pos.x-st.item.x,this.pos.z-st.item.z)<4.2*(this.jobEquipped('lost')?1.4:1)&&this.atStageLevel(st.item.x,st.item.z)?
    {kind:'run',action:'none',label:'Giữ E để đào/tìm'}:null;
   case 'hide-seek':{ // prompt only when a tag can actually land —
    // a permanent "Bắt! (E)" from 80m away teaches a dead keypress
    if(st.soloSeek){const near=(st.targets||[]).some((t:any)=>{if(t.found)return false;
      const p=t.agent.char.group.position;
      return Math.hypot(this.pos.x-p.x,this.pos.z-p.z)<4&&Math.abs(this.pos.y-p.y)<3;});
     return near?{kind:'run',action:'tag',label:'Bắt! (E)'}:null;}
    if(st.role==='seeker'&&st.phase==='seek'){const pp=this.partnerPos();
     const near=!!pp&&Math.hypot(this.pos.x-pp.x,this.pos.z-pp.z)<4.2&&
      Math.abs(this.pos.y-pp.y)<3;
     return near?{kind:'run',action:'tag',label:'Bắt! (E)'}:null;}
    return null;}
   case 'chase':return {kind:'run',action:'none',label:'Chạm vào kẻ trộm để bắt'};
   default:return null;}}
 runInteract(action:string){const st=this.run?.stage;if(!st)return;
  if(action==='seq')this.seqHit();
  else if(action==='hook')this.hookFish();
  else if(action==='photo')this.shootPhoto();
  else if(action==='pickup')this.pickupCargo(st);
  else if(action==='tag')this.tagHideSeek();}
 runNpcHint(npc:any){const run=this.run,st=run?.stage;
  if(!run||!st||st.kind!=='hunt'||st.found)return '';
  const dx=st.item.x-npc.char.group.position.x,dz=st.item.z-npc.char.group.position.z;
  const d=Math.hypot(dx,dz);const dirs=['phía bắc','phía đông bắc','phía đông','phía đông nam','phía nam','phía tây nam','phía tây','phía tây bắc'];
  const dir=dirs[Math.round(((Math.atan2(dx,-dz)*180/Math.PI)+360)%360/45)%8];
  // Hint bonus is per distinct NPC asked: re-talking to the same person
  // three times farmed +120 score for one repeated line.
  st.hintNpcs=st.hintNpcs||new Set();
  if(!st.hintNpcs.has(npc.def.id)){st.hintNpcs.add(npc.def.id);
   st.hints=(st.hints||0)+1;if(st.hints<=3)this.addScore(40);}
  return `Mình có thấy món đồ đó… hình như ở ${dir}, cách đây khoảng ${d<40?'vài chục mét':d<90?'chưa tới trăm mét':'khá xa'} gần khu ${districtAt(st.item.x,st.item.z).name}. Máy đo nóng/lạnh của bạn sẽ dẫn nốt đoạn cuối.`;}
 handleMechSync(m:string){const parts=m.split('|');const event=parts[1]||'';
  const from=parts[parts.length-1];if(from===this.net.playerId)return;
  const detail=parts.slice(2,-1).join('|');
  // Heist split notices are server-only money events (a client relay
  // carrying one is blocked server-side and must never credit here).
  if(event==='heist-split'||event==='heist-split-ack'
   ||event==='heist-split-reject'){
   if(from==='server')this.handleHeistSplitNotice(event,parts);
   return;}
  if(event.startsWith('theft-')){
   const id=parts[2]||'',kind=parts[3]||'',sourceId=parts[4]||'';
   const heat=Math.max(1,Math.min(5,parseInt(parts[5])||1));
   if(event==='theft-ack'&&from==='server'){
    const rec=this.pendingTheft?.record;
    if(!rec||rec.id!==id)return; // stale/duplicate ack for another attempt
    // Server-validated kind/heat/condition win over the local claim.
    if(isTheftVehicleKind(kind))rec.kind=kind;
    rec.heat=heat;
    const cond=parseInt(parts[7]);if(Number.isFinite(cond))rec.condition=Math.max(5,Math.min(97,cond));
    const stolenBy=parts[6]||this.net.playerId;
    if(this.theftAckReady(rec))this.finalizeTheft(rec,stolenBy);
    else{this.pendingTheft.acked=true;this.pendingTheft.stolenBy=stolenBy;
     this.pendingTheft.until=performance.now()+90000;
     this.parkCollectWaypoint(rec.x,rec.z,VEHICLES[rec.kind as VehicleKind].name);
     this.toast('Xe đã mở khóa nhưng bạn đã rời khỏi xe — quay lại điểm đánh dấu để nhận xe.');}
    return;}
   if(event==='theft-reject'&&from==='server'){
    if(this.pendingTheft&&this.pendingTheft.record.id===id)this.failLockpick(
     kind==='occupied'?'Đồng đội/chủ xe đang ngồi trong xe, không lấy được.'
     :kind==='cap'?'Phòng đã có quá nhiều xe bẩn đang lưu hành.'
     :'Máy chủ từ chối vụ trộm để giữ đồng bộ hai máy.');
    return;}
   if(event==='theft-chop-ack'&&from==='server'){
    let pending=this.pendingChop;
    if(!pending||pending.id!==id){
     // Ack giao lại không khớp pending (r61, residual r60B): hold đã
     // hết hạn solo/marker ack muộn, hoặc ack tới ở menu. NetClient
     // split-ack retire ack này ngay sau handler, nên bỏ qua là mất
     // tiền vĩnh viễn — dựng lại pending từ hold/marker còn lưu.
     // Không marker/record = đã thu xong, ack replay bỏ qua như cũ
     // (applyChopSale xóa record nên không trả đôi được).
     const claim=this.chopClaimRecord(id);
     if(!claim||!this.life().stolenVehicles[id])return;
     if(pending){
      // Đang bán xe khác: ghi marker acked, tiền nổi lên sau khi
      // giao dịch hiện tại xong (restoreChopHold), không đè pending.
      this.writeChopLate({id,shop:claim.shop,
       partnerDirty:Math.min(Math.floor(CHOP_MAX_DIRTY/2),
        Math.max(0,parseInt(parts[7])||0)),sentAt:claim.sentAt,
       resentAt:claim.resentAt,room:claim.room},true);
      this.clearChopHold(id);this.flushPersist();return;}
     pending={id,shop:claim.shop,partnerDirty:claim.partnerDirty,
      acked:false,sentAt:claim.sentAt,resentAt:claim.resentAt,
      room:claim.room,until:performance.now()+7000};
     this.pendingChop=pending;
     this.clearChopLate(id);}
    // Server-validated kind/heat/condition + partner share win over the
    // local record/claim, so the payout quote cannot be minted locally.
    const rec=this.life().stolenVehicles[id];
    if(rec){if(isTheftVehicleKind(kind))rec.kind=kind;rec.heat=heat;
     const cond=parseInt(parts[8]);if(Number.isFinite(cond))rec.condition=Math.max(5,Math.min(97,cond));}
    pending.partnerDirty=Math.min(Math.floor(CHOP_MAX_DIRTY/2),Math.max(0,parseInt(parts[7])||0)); // half the current 1,800 cap, not the old 5,500/2,750
    if(this.chopAckReady(pending)){this.pendingChop=null;
     this.finalizeChop(id,pending.shop,pending.partnerDirty);}
    else{pending.acked=true;
     // Persist the confirmed-but-uncollected sale before deferring:
     // a reload here used to lose the money for good (r59).
     this.writeChopHold(pending);this.flushPersist();
     this.deferChopCollect(pending);}
    return;}
   if(event==='theft-chop-reject'&&from==='server'){
    if(this.pendingChop&&this.pendingChop.id===id&&!this.pendingChop.acked){
     this.pendingChop=null;this.clearChopHold(id);
     this.toast(kind==='shop'?'Xe chưa vào đúng sân xưởng tháo xe.':'Xưởng từ chối: xe/đồng đội chưa đồng bộ.');}
    return;}
   // theft-stolen/chopped/impounded are server-emitted peerNotices
   // (server validated the claim/chop/impound) but stamped with the
   // actor's playerId, not 'server' like the acks above — requiring
   // from==='server' would kill the legit path (r44C residual). The
   // server already refuses client relays of these events; defense in
   // depth here validates sender + payload instead of trusting them:
   // a forged/replayed packet used to mint partnerDirty per call for
   // any id, delete/hide any vehicle, or mark any car stolen.
   const partnerSender=!!from&&from!==this.net.playerId
    &&!!this.snapshot?.players?.some((pl:any)=>pl.id===from);
   const serverVehicleId=/^veh-\d$/.test(id)||/^stolen-traffic-\d{1,3}$/.test(id);
   if(event==='theft-stolen'){
    const st=this.vehicleState.get(id);
    if(!partnerSender||!serverVehicleId||!isTheftVehicleKind(kind)
     ||!st||this.isVehicleSold(id)||parts[6]!==from
     ||(st.kind&&st.kind!==kind))return;
    if(sourceId)this.npcs.claimTraffic(sourceId,1200);
    if(st){st.stolen=true;st.sourceId=sourceId;st.heat=heat;
     const cond=parseInt(parts[7]);
     if(Number.isFinite(cond))st.condition=Math.max(5,Math.min(97,cond));
     const rec=this.theftRecord(id);
     if(rec){if(isTheftVehicleKind(kind))rec.kind=kind;rec.heat=heat;
      if(Number.isFinite(cond))rec.condition=st.condition;}}
    const aboard=this.currentVehicle===id;
    if(aboard)this.setWanted(Math.max(this.life().wanted,2));
    this.subtitle('Chủ xe','Đồng đội vừa lấy chiếc '+(VEHICLES[kind as VehicleKind]?.name||'xe')
     +' của người dân. Đó là xe bẩn — gara hợp pháp không nhận.');
    if(aboard)this.startPursuit('accomplice');
    return;}
   if(event==='theft-chopped'||event==='theft-impounded'){
    // Exactly-once: our own soldVehicles marker (set below) blocks a
    // replay; the snapshot's soldUntil must NOT block, because a queued
    // chop split is delivered after the join snapshot that already
    // shows the car sold. Hot/aboard proves this client actually had
    // the stolen vehicle the money/state change refers to.
    if(!partnerSender||!serverVehicleId||!isTheftVehicleKind(kind)
     ||(!this.isHotVehicle(id)&&this.currentVehicle!==id)
     ||(this.life().soldVehicles[id]||0)>Date.now())return;
    const partnerDirty=event==='theft-chopped'?Math.min(Math.floor(CHOP_MAX_DIRTY/2),Math.max(0,parseInt(parts[7])||0)):0; // half of CHOP_MAX_DIRTY (900); server caps by kind too
    const l=this.life();delete l.stolenVehicles[id];
    l.soldVehicles[id]=Date.now()+20*60_000;
    if(partnerDirty>0){l.dirtyMoney=Math.min(10_000_000,Math.max(0,l.dirtyMoney)+partnerDirty);
     this.toast(`Đồng đội bán tháo xe bẩn, phần của bạn +${partnerDirty.toLocaleString('vi-VN')} xu bẩn.`);}
    else this.toast(event==='theft-chopped'
     ?'Đồng đội đã bán tháo chiếc xe bẩn.':'Chiếc xe bẩn đã bị cảnh sát tịch thu.');
    if(this.currentVehicle===id){const v0=this.vehicles.get(id);
     // Step out beside the sold/seized car + pendingSeat handshake:
     // bare null left us standing in its footprint and a stale
     // snapshot reseated us in the hidden vehicle.
     if(v0){const side=new THREE.Vector3(1.8,0,0).applyAxisAngle(UP,v0.group.rotation.y);
      this.pos.copy(v0.group.position).add(side);
      this.pos.y=surfaceHeight(this.pos.x,this.pos.z,this.pos.y);this.visualY=this.pos.y;}
     this.forcedExitVehicle();}
    const v=this.vehicles.get(id);if(v)v.group.visible=false;
    this.persist();return;}
   if(event==='theft-alarm'){
    this.subtitle('Chủ xe','Còi báo động kêu rồi! Đồng đội đang bị chủ xe và người đi đường nhìn thấy.');
    return;}
   if(event==='theft-fail'){this.toast('Đồng đội bẻ khóa thất bại: '+detail);return;}
   if(event==='theft-pursuit'){
    if(this.currentVehicle&&this.isHotVehicle(this.currentVehicle)){
     this.setWanted(Math.max(this.life().wanted,parseInt(detail)||2));
     this.startPursuit('accomplice');}
    else this.toast('Cảnh sát đang đuổi đồng đội vì xe bẩn.');
    return;}
   if(event==='theft-escape'){this.toast('Đồng đội đã cắt đuôi cảnh sát.');return;}
   if(event==='theft-bust'){this.toast('Đồng đội bị cảnh sát chặn bắt, xe bẩn bị tịch thu.');return;}
   return;}
  if(event==='hideseek'){this.startHideSeekHider();return;}
  if(event==='caught'){if(this.run?.stage?.kind==='hide-seek'&&this.run.stage.role==='hider')
    this.finishRun(false,'Bị đồng đội bắt được!');return;}
  if(event==='survived'){if(this.run?.stage?.kind==='hide-seek'&&this.run.stage.role==='seeker')
    this.finishRun(false,'Hết giờ! Người trốn thắng lượt này.');return;}
  if(event==='swap-req'){
   if(this.run||this.inside||this.downed){this.syncMech('hideseek-busy',this.run?this.run.title:'chưa sẵn sàng');
    this.toast('Đồng đội muốn đổi vai trốn tìm nhưng bạn đang bận.');return;}
   this.toast('Đồng đội muốn đổi vai trốn tìm. Bạn là người tìm lượt này!');
   setTimeout(()=>this.startHideSeekOnline(),1200);return;}
  if(event==='switch'){const st=this.run?.stage;
   if(st?.kind==='coop'){st.latch=st.latch||[0,0];
    // Receiver-side pad check (sender latches at 2.4m; 6m absorbs
    // interpolation lag): a relayed/forged switch used to latch either
    // pad from across the map, and any detail without 'bệ 1' silently
    // meant pad 2. upd_coop still sees a partner standing on a pad by
    // position, so a dropped switch never softlocks the stage.
    const m=/bệ ([12])\b/.exec(detail);const idx=m?Number(m[1])-1:-1;
    const pad=idx>=0?st.pads?.[idx]:null;const pp=this.partnerStandingPos();
    if(pad&&pp&&Math.hypot(pp.x-pad.x,pp.z-pad.z)<=6
     &&this.atStageLevel(pad.x,pad.z,pp.y)){
     st.latch[idx]=st.latchTime||14;
     this.toast('Đồng đội đã khóa bệ '+(idx+1)+'. Bạn đứng bệ còn lại!');}}
   return;}
  if(event==='downed'){this.partnerLife={health:0,downed:true};
   this.toast('Đồng đội đã ngất! Tới gần bấm E để hồi sức.');return;}
  if(event==='revive'){
   // Only a partner-applied revive ('hoi-suc') wakes us: the partner's
   // own hospital wake ('benh-vien') also sends 'revive', and when both
   // players were downed it revived us in place at 45hp — skipping the
   // ambulance fee, custody confiscation and death count entirely.
   // Receiver-side reach check (sender gates at 4.5m/|dy| 3; slack
   // absorbs interpolation): a relayed revive from across the map or
   // through a home-instance floor woke us at 45hp, skipping the
   // ambulance fee/confiscation exactly like the benh-vien case above.
   const pp=detail==='hoi-suc'?this.partnerPos():null;
   if(detail==='hoi-suc'&&this.downed&&pp
    &&Math.hypot(pp.x-this.pos.x,pp.z-this.pos.z)<=7
    &&Math.abs(pp.y-this.pos.y)<=3.5)this.onRevived();
   else if(detail!=='hoi-suc'||!this.downed)
    this.partnerLife={health:detail==='benh-vien'?70:45,downed:false};
   return;}
  if(event==='health'){const h=Math.max(0,Math.min(100,parseInt(detail)||0));
   this.partnerLife={health:h,downed:detail.endsWith(':down')};return;}
  if(event==='heist-start'){this.partnerRun={title:'Phi vụ: '+detail,state:'đang làm',objective:''};
   this.toast('Đồng đội bắt đầu phi vụ: '+detail);return;}
  if(event==='heist-done'){this.partnerRun={title:'Phi vụ: '+detail,state:'hoàn thành',objective:''};
   this.toast('Đồng đội hoàn thành phi vụ: '+detail);return;}
  if(event==='heist-fail'){this.partnerRun={title:'Phi vụ: '+detail,state:'thất bại',objective:''};
   this.toast('Phi vụ của đồng đội thất bại: '+detail);return;}
  if(event==='start'){this.partnerRun={title:detail,state:'đang làm',objective:''};
   this.toast('Đồng đội bắt đầu: '+detail);return;}
  if(event==='stage'){if(this.partnerRun)this.partnerRun.objective=detail;return;}
  if(event==='done'){this.partnerRun={title:detail,state:'hoàn thành',objective:''};
   this.toast('Đồng đội hoàn thành: '+detail);return;}
  if(event==='fail'){this.partnerRun={title:detail,state:'thất bại',objective:''};
   this.toast('Đồng đội chưa qua: '+detail);return;}
  if(event==='hideseek-busy'){if(this.run?.stage?.kind==='hide-seek'&&this.run.stage.role==='seeker'){
    this.clearRun(false);this.toast('Đồng đội đang bận ('+detail+') — hủy lượt trốn tìm.');}return;}
  if(event==='abandon'){this.partnerRun=null;
   if(this.run?.stage?.kind==='hide-seek'&&this.run.stage.role){
    this.clearRun(false);this.toast('Đồng đội đã bỏ trốn tìm — hủy lượt, không tính thưởng.');return;}
   this.toast('Đồng đội đã bỏ: '+detail);return;}
  if(event==='story-debt'){this.toast(detail==='dirty'
   ?'Đồng đội đã trả nợ chợ bằng tiền bẩn. Triều Dương mất đòn bẩy siết đất.'
   :'Đồng đội đã trả nợ chợ bằng tiền sạch! Cả hẻm ăn mừng.');return;}
  if(event==='story-ending'){const e=(ENDINGS as any)[detail];
   this.toast('Đồng đội đã hoàn thành cốt truyện'+(e?': '+e.title:''));return;}
  if(event==='story-epilogue'){this.toast('Đồng đội hoàn thành hậu truyện: '
   +(EPILOGUE.find(e=>e.id===detail)?.title||detail));return;}
  if(event==='cp'||event==='drop'||event==='fish'||event==='photo'||event==='choice')
   this.toast('Đồng đội: '+detail);}
 requestSwapRoles(){if(this.mode==='online')this.syncMech('swap-req','doi-vai');
  else this.toast('Đổi vai cần chơi cùng phòng hai người.');}
 runView(){const run=this.run;if(!run)return null;const st=run.stage;
  const target=st?this.stageTarget(st):null;
  const fin=(v:any,d=0)=>Number.isFinite(v)?v:d;
  const view:any={title:run.title,source:run.source,state:run.state,objective:this.keyText(st?.objective||run.objective),
   // Design: main content is always solo-completable; a second player is
   // optional (faster/bonus/roles). Only 1v1 hide-seek vs a person needs
   // a partner, and it has an NPC fallback (startMinigame mini-0).
   soloOptional:true,partnerPresent:!!this.partnerPos(),
   score:fin(run.score),best:fin(run.best),combo:fin(run.combo),integrity:Math.round(fin(run.integrity,100)),
   carrying:run.carrying,elapsed:Math.round(fin(run.elapsed)),countdown:Math.ceil(fin(run.countdown)),
   blind:Math.ceil(fin(run.blind)),stageIdx:fin(run.stageIdx),stageCount:run.stages.length,
   kind:st?.kind||'',timer:st?.kind==='hide-seek'&&st.started&&!(st.soloSeek&&fin(st.phaseT)<=0)
    ?Math.max(0,Math.ceil(fin(st.phaseT)))
    :st?.timeLimit&&st.kind!=='hide-seek'&&run.state!=='travel'?Math.max(0,Math.ceil(fin(st.timer))):null,
   overtime:st?.kind==='hide-seek'&&st.soloSeek&&st.started
    ?Math.max(0,Math.floor(-fin(st.phaseT)))
    :st?.timeLimit&&st.kind!=='hide-seek'&&run.state!=='travel'
    ?Math.max(0,Math.floor(-fin(st.timer))):0,
   dist:st?.kind==='hide-seek'&&st.role==='seeker'?null
    :target&&Number.isFinite(target.x)&&Number.isFinite(target.z)
    ?Math.round(Math.hypot(this.pos.x-target.x,this.pos.z-target.z)):null,
   hideRemote:st?.kind==='hide-seek'&&st.role==='seeker',
   checkpoints:st?.kind==='checkpoints'?st.points.map((p:any,i:number)=>({x:p.x,z:p.z,done:i<st.cp,next:i===st.cp})):null};
  // Mini-game overlays only once the stage has begun at its point:
  // during travel the HUD shows the objective/distance, never a
  // sequence/fishing panel for a stage that has not started.
  if(st?.kind==='sequence'&&st.started){const step=Math.min(fin(st.step),Math.max(0,(st.steps?.length||1)-1));
   view.seq={variant:st.variant,step,steps:st.steps?.length||1,
    label:st.steps?.[step]||'',pos:this.seqNeedle(st),center:fin(st.center,.5),
    zoneW:this.seqZoneW(st,step),
    feedback:st.feedbackT>0?st.feedback:'',misses:fin(st.misses),
    heat:st.variant==='cook'?fin(st.heat,.3):null,cook:st.variant==='cook'?fin(st.cookProgress):null,
    streak:st.variant==='rally'?fin(st.streak):null,target:st.target||null,
    mem:st.variant==='memory'?{phase:st.memPhase||'show',seq:st.memPhase==='show'?(st.memSeq||[]):[],idx:fin(st.memIdx),len:st.memSeq?.length||0}:null,
    diag:st.variant==='diagnose'&&st.diagPhase==='choose'?st.diag:null,
    shot:st.variant==='shot'?{n:fin(st.shot),total:fin(st.shots,1),power:Number.isFinite(st.power)?st.power:null}:null};}
  if(st?.kind==='fishing'&&st.started)view.fish={phase:st.phase||'wait',tension:fin(st.tension,.5),reel:fin(st.reel),
   caught:fin(st.caught),target:fin(st.catches,1),escapes:fin(st.escapes)};
  if(st?.kind==='photo')view.photo=st.photo||null;
  if(st?.kind==='stealth')view.detection=Math.round(st.detection||0);
  if(run.source==='heist')view.heist={bankId:run.bankId,approach:run.approach||'stealth',
   capture:Math.round(run.capture||0),role:run.role||''};
  if(st?.kind==='hunt'||st?.kind==='hide-seek')view.hotCold=st.hotCold!=null?Math.round(st.hotCold):null;
  if(st?.kind==='escort')view.escort={health:Math.round(st.health??100),name:st.npcName};
  if(st?.kind==='coop')view.coop={latch:(st.latch||[0,0]).map((l:number)=>Math.ceil(l)),
   myPad:st.myPad??-1,partnerPad:st.partnerPad??-1,hold:st.hold||0,holdTime:st.holdTime||2.5};
  if(st?.kind==='checkpoints')view.cp={i:st.cp,n:st.points.length,rival:st.rivalProgress!=null?Math.round(st.rivalProgress*100):null};
  if(st?.kind==='hide-seek')view.hideSeek={role:st.soloSeek?'solo-seek':st.role,phase:st.phase,
   phaseT:Math.ceil(st.phaseT||0)};
  return view;}
 benchmark(seconds=5){
  if(this.benchmarkUntil)return this.profiler.snapshot();
  // F3 debug panel is reachable from the menu, where the loop never
  // samples: the run sat armed until entry and finished on one
  // frame. Same for a paused scene. Refuse instead of arming.
  if(!this.playing||this.paused){
   this.toast('Hãy vào thành phố và bỏ tạm dừng trước khi đo hiệu năng.');
   return this.profiler.snapshot();}
  const secs=Math.min(20,Math.max(3,Number.isFinite(seconds)?seconds:5));
  this.bench.start();this.benchmarkUntil=performance.now()+secs*1000;
  this.toast(`Đang đo hiệu năng ${secs} giây: hãy di chuyển/lái xe quanh khu vực. Chất lượng tự động tạm đóng băng trong lúc đo.`);
  return this.profiler.snapshot();}
 /**
  * Full teardown: stop the loop, remove listeners, dispose the post
  * chain, pools, scene GPU resources, environment texture, audio and
  * the renderer itself. Idempotent; the game must not be reused after.
  */
 dispose(){
  if(this.disposed)return;this.disposed=true;
  cancelAnimationFrame(this.rafId);
  if(this.resizeTimer){clearTimeout(this.resizeTimer);this.resizeTimer=0;}
  removeEventListener('resize',this.onResize);
  try{this.dprQuery?.removeEventListener?.('change',this.onDprChange);}catch{} this.dprQuery=null;
  document.removeEventListener('visibilitychange',this.onVisibility);
  removeEventListener('pagehide',this.onPageHide);
  this.benchmarkUntil=0;
  try{this.voice.disable();}catch{}
  try{this.net.leave();}catch{}
  try{(this.audio as any).dispose?.();}catch{}
  this.input.dispose();
  this.disposeComposer();
  this.skidLife.clear();this.skidPool.disposeAll();
  this.skidGeo?.dispose();this.skidMat?.dispose();this.skidGeo=null;this.skidMat=null;
  this.particlePool.disposeAll();
  this.clearRemote();
  disposeObject(this.env.scene);
  if(this.envTex){this.envTex.dispose();this.envTex=null;}
  if(this.env.hdriTex){this.env.hdriTex.dispose();this.env.hdriTex=null;}
  try{this.env.sun.shadow.dispose();(this.env.sun.shadow as any).map=null;
   (this.env.sun.shadow as any).mapPass=null;}catch{/* teardown */}
  this.assets.resources.disposeAll();
  this.events.clear();this.ecs.clear();
  this.renderer.dispose();
  this.renderer.domElement.remove();
 }
}
