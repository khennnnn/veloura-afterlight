import * as THREE from 'three';
import { assetUrl } from '../core/assetVersion';
// RGBELoader is imported lazily where the HDRI loads (canvas IBL covers
// the gap), keeping it out of the menu-boot bundle.
export type LightPreset='dawn'|'noon'|'sunset'|'night'|'rain'|'rainNight';
// Module const: the inline literal allocated an array every rendered
// frame in Environment.update (round3 GC audit).
const LIGHT_KEYS=['sunI','hemi','fogNear','fogFar','env','shadowI'] as const;
/** Visual rain intensity 0..1. Mưa nhẹ / mưa lớn / bão used to render
 *  identically (one boolean): same drops, same fog, same light. */
export function rainIntensity(weather:string):number{
 const w=typeof weather==='string'?weather.toLowerCase():''; // r22: non-string save/server value crashed here
 if(w.includes('bão'))return 1;
 if(w.includes('mưa lớn')||w.includes('mưa to'))return .78;
 if(w.includes('mưa'))return .45;
 return 0;}
/** Street-lamp glow 0..1: dusk/dawn ramps, lamps also burn through
 *  daytime rain/storm gloom (they used to glow at full noon too). */
export function lampGlowFactor(time:number,weather:string):number{
 const t=((time%24)+24)%24;
 const ramp=(a:number,b:number)=>{const k=Math.min(1,Math.max(0,(t-a)/(b-a)));return k*k*(3-2*k);};
 let night=Number.isFinite(time)?1:0; // r22: NaN clock read as full night glow
 // r12 night/wet: lamps strike during golden hour (17:21 sunset shot
 // had pools at 0 = dead street) and burn near-full through rain gloom;
 // city pool opacity clamps at 1 over a .5-alpha texture, so reaching
 // full earlier is the only pool-strength lever environment owns.
 if(t>=5&&t<18.8)night=Math.max(ramp(16.9,18.2),1-ramp(5,6.1));
 const rain=rainIntensity(weather);
 const gloom=rain>=1?1:rain>=.7?.85:rain>0?.6:(typeof weather==='string'&&weather.toLowerCase().includes('nhiều mây'))?.3:0;
 return Math.min(1,Math.max(night,gloom));}

// Cinematic but gameplay-readable lighting: restrained palette, atmospheric depth
// from layered fog-tinted silhouettes and soft billboard clouds (no saturated
// orange sky, no low-poly cloud blobs, no toy-block skyline).
export class Environment {
 scene=new THREE.Scene(); sun=new THREE.DirectionalLight(0xffffff,3);
 hemi=new THREE.HemisphereLight(0xaec4d8,0x4c5040,.6);
 sky:THREE.Mesh; skyMat:THREE.ShaderMaterial; water:THREE.Mesh; waterMat:THREE.ShaderMaterial;
 rain:THREE.Points; stars:THREE.Points; moon:THREE.Mesh;
 time=17.35; weather='nắng nhẹ'; preset:LightPreset='sunset';
 private rainGeo:THREE.BufferGeometry;
 private clouds:{s:THREE.Sprite;speed:number}[]=[];
 private cloudMats:THREE.SpriteMaterial[]=[];
 private puddles:THREE.InstancedMesh;
 private splashes:THREE.InstancedMesh; // r4 rain ground-hit rings, 1 instanced draw, rain only
 private splashState:{x:number,y:number,z:number,ph:number}[]=[];
 private beam:THREE.Group; private beamMat:THREE.ShaderMaterial; // r4 Vịnh Lam lighthouse beam, night only
 private farMats:THREE.MeshBasicMaterial[]=[];
 private farGroup=new THREE.Group();
 private moonGlow:THREE.Sprite;
 private birds:THREE.Points; private birdGeo:THREE.BufferGeometry;
 private birdSeed:{r:number,h:number,ph:number,sp:number,cx:number,cz:number}[]=[];
 // CC0 sunset HDRI (Poly Haven qwantani_sunset_puresky 1K, self-hosted;
 // provenance in public/assets/city/provenance.json). Image-based light only:
 // the shader sky stays preset-tinted for dawn/noon/night/rain.
 hdriTex:THREE.Texture|null=null;
 hdriRequested=false; // read by Game warmup: wait only while a load is in flight
 /** Load the 1MB sunset HDRI only when a reflection preset actually
  *  wants it (Game.applyQuality). Low/potato/verylow never adopt it
  *  (canvas IBL), yet boot used to download + RGBE-decode it on every
  *  weak machine and compete with city/character streaming. Canvas
  *  env covers the gap exactly as before; adoption still waits for
  *  the warm-variant gate in Game. Idempotent. */
 ensureHdri(){if(this.hdriRequested||this.hdriTex)return;this.hdriRequested=true;
  import('three/addons/loaders/RGBELoader.js').then(({RGBELoader})=>
    new RGBELoader().load(assetUrl(`${import.meta.env.BASE_URL}assets/city/sky_sunset_1k.hdr`),
      tex=>{tex.mapping=THREE.EquirectangularReflectionMapping;this.hdriTex=tex;},
      undefined,()=>{this.hdriRequested=false;/* canvas IBL fallback stays, retry on next apply */}))
    .catch(()=>{this.hdriRequested=false;});}
 // Graded weather state (r12): intensity drives drops/wind/fog/light,
 // lightning flashes sync to thunder through onLightning.
 rainLevel=0; lightningFlash=0; onLightning:((distance:number)=>void)|null=null;
 groundHeightFn:((x:number,z:number)=>number)|null=null;
 private inside=false; private wantRain=false; private wantWet=false;
 private particleScale=1; private cloudSpeedMul=1;
 private puddleOffsets:{x:number,z:number,r:number,rot:number}[]=[];
 // r27: world-anchored puddle spots (seeded from puddleOffsets around
 // the focus, wrapped by the 150m field width) + post-rain drying.
 private puddleState:{x:number,z:number}[]=[];
 private puddleFocusX=1e9; private puddleFocusZ=1e9; private dryTimer=0;
 private puddleGlow=.35; // preset-graded puddle sky-reflection strength (r12)
 private puddleCell=''; private flashTimer=9; private flashT=-1; private flashCap=1;
 private cur={sunI:4.5,hemi:.40,fogNear:230,fogFar:820,env:.30,shadowI:1};
 private lastLerpT=0; // r54c wall-clock stamp for preset easing (see update)
 private tgt={...this.cur}; private snapLight=true;
 private colorLerps:{c:THREE.Color;t:THREE.Color}[]=[];
 // r59c: the preset ease is asymptotic — cur/colours never reach tgt,
 // so update() re-ran 6 scalar lerps + 19 colour lerps + applyLightValues
 // every rendered frame for the whole session, hours after the flip.
 // Once every delta is below an invisible epsilon the values snap exact
 // and the ease block is skipped until the next applyPreset (lightning
 // timer/flash still run: they are gated separately in update).
 private lightSettled=false;

 constructor(){
  this.scene.fog=new THREE.Fog(0xa8a58e,250,920);
  this.skyMat=new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,fog:false,
   uniforms:{top:{value:new THREE.Color('#46648a')},mid:{value:new THREE.Color('#8d8b8e')},
     bot:{value:new THREE.Color('#dcbd94')},sunDir:{value:new THREE.Vector3(0,1,0)},
     sunTint:{value:new THREE.Color('#f0c084')},sunDisc:{value:1},flash:{value:0},cityGlow:{value:0}},
   vertexShader:`varying vec3 v;void main(){v=normalize(position);
     gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`uniform vec3 top;uniform vec3 mid;uniform vec3 bot;uniform vec3 sunDir;uniform vec3 sunTint;uniform float sunDisc;uniform float flash;uniform float cityGlow;
     varying vec3 v;
     float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
     void main(){float h=clamp(v.y,-.08,1.);
       vec3 c=mix(bot,mid,smoothstep(-.02,.11,h));
       c=mix(c,top,smoothstep(.08,.58,h));
       // r63c: every sun term below is *sunDisc and sunDisc=0 at night/
       // rain, yet normalize+dot+10-mul chain+2 normalize+pow(az) ran on
       // every sky fragment there; by day the golden band is also dead
       // for h>=.34 (its smoothstep factor is 0). Gate both: output is
       // identical (skipped terms are exactly 0), branches are uniform/
       // vertically coherent. No FPS claim.
       if(sunDisc>0.){
       float d=max(dot(normalize(v),sunDir),0.); // r62c: sunDir is copied from a normalised dir (update) / unit init — per-fragment re-normalising it was dead work on every visible sky pixel
       // sunDisc=0 at night/rain: sunDir then points along the moon/overcast
       // key light, and the disc read as a second moon beside the real one.
       // r62c: d^340/d^42/d^9 via pow = 3 SFU log2/exp2 pairs per sky fragment.
       // Integer powers factor into a shared squaring chain (10 mul):
       // 340=256+64+16+4, 42=32+8+2, 9=8+1. Exact algebra, float err
       // ~1e-14 (JS replica bench 58.3->20.0ns, 0.34x; GPU direction
       // only, no FPS claim). Same coefficients, same disc/corona/glow.
       float d2=d*d;float d4=d2*d2;float d8=d4*d4;float d16=d8*d8;
       float d32=d16*d16;float d64=d32*d32;float d128=d64*d64;float d256=d128*d128;
       c+=sunTint*(d256*d64*d16*d4)*1.05*sunDisc;  // small, soft sun disc
       c+=sunTint*(d32*d8*d2)*.28*sunDisc;    // inner corona
       c+=sunTint*(d8*d)*.16*sunDisc;     // warm glow around the sun
       if(h<.34){float az=max(dot(normalize(vec3(v.x,0.,v.z)),normalize(vec3(sunDir.x,0.,sunDir.z))),0.);
       c+=sunTint*pow(az,2.6)*smoothstep(.34,-.02,h)*.38*sunDisc;} // golden horizon band, sun side only (r12: .22 read grey-blue at Medium)
       }
       // r12 city light dome: sodium/LED spill hugging the horizon at
       // night — flat deep-blue sky was half the 'dead night' read.
       // All-azimuth (city surrounds the bay), strongest at h~0.
       c+=vec3(1.,.6,.3)*cityGlow*smoothstep(.17,-.02,h)*.085; // r57b mauve horizon at rain-night (beach shot): sodium x blue bot // r19: dome hugged too high/wide — 21:30 Low shot sky read pale mauve dusk, not night; sodium now only near horizon
       c+=vec3(.55,.62,.78)*cityGlow*smoothstep(.34,.03,h)*.02; // r19 cool LED wash narrowed with the sodium dome
       // r63c: cirrus band = 4 sin/fragment, but streak is exactly 0 for
       // h>=.5, h<=.02 or sunDisc=0 (night/rain/upper sky = most sky
       // pixels) — gate it, pixel-identical.
       if(sunDisc>0.&&h>.02&&h<.5){
       float band=sin(v.x*5.0+v.z*2.0+h*92.0+sin(v.x*13.0-v.z*7.0)*2.2)*sin(v.z*6.0+v.x*3.0-h*18.0);
       float streak=smoothstep(.70,.98,band)*smoothstep(.5,.16,h)*smoothstep(.02,.1,h);
       c=mix(c,vec3(.97,.95,.93),streak*.055*sunDisc);} // r61c: r17 whisper (.015, narrow .88-.995 gate) was invisible — noon sky read as flat saturated blue card (visual-r61c/before). Wider softer gate + .055 veil = broken cirrus haze, still no hard stripe edge; *sunDisc kills it at night/rain
       c=mix(c,c*vec3(.84,.94,1.18),smoothstep(.26,.85,h)*.55); // cooler zenith = warm/cool contrast
       c=mix(c,c*vec3(1.04,.99,.92),smoothstep(.16,-.02,h)*.45*(.1+.9*sunDisc)); // r57b night warm haze creamed horizon mauve // r19 warm haze is a daylight effect; at night it creamed the horizon (sunDisc=0)
       c=mix(c,bot,smoothstep(.055,-.08,v.y)*.8); // haze seam at horizon
       c+=vec3(.72,.8,1.)*flash*(1.-h*.55); // lightning sheet flash, brightest low
       c+=(hash(gl_FragCoord.xy)-.5)*.012;   // dither against banding
       gl_FragColor=vec4(c,1.);
       #include <tonemapping_fragment>
       #include <colorspace_fragment>
       }`});
  // Sky drawn AFTER opaque geometry (renderOrder 2, radius beyond the
  // far ridges at 1260 m): its pow-heavy gradient shader used to shade
  // the full screen first, then the city overdrew most of it — pure
  // fill cost on weak iGPUs. With depth test on and depthWrite off,
  // early-z now rejects sky fragments wherever buildings/terrain/
  // ridges already cover the pixel; visible sky is pixel-identical
  // (shader only uses direction). Transparent pass (water, clouds,
  // glass) still renders after, over the sky.
  this.sky=new THREE.Mesh(new THREE.SphereGeometry(1400,16,10),this.skyMat);
  this.sky.renderOrder=2;this.scene.add(this.sky);
  // Image-based light from a painted equirect sky: glass/metal/paint get real
  // reflections and PBR surfaces stop reading flat. Low intensity = restrained.
  {const cv=document.createElement('canvas');cv.width=384;cv.height=192;
   const c=cv.getContext('2d')!;c.scale(.75,.75); // paint in 512-space, store smaller
   const g=c.createLinearGradient(0,0,0,256);
   g.addColorStop(0,'#54708e');g.addColorStop(.42,'#a7b6be');g.addColorStop(.55,'#d8c29e');
   g.addColorStop(.62,'#7d7a66');g.addColorStop(1,'#454b42');
   c.fillStyle=g;c.fillRect(0,0,512,256);
   c.fillStyle='rgba(52,62,70,.55)'; // distant blocks + treeline for glass reflections
   let bx=0;while(bx<512){const bw=14+((bx*37)%30),bh=18+((bx*53)%44);
     c.fillRect(bx,158-bh,bw,bh);bx+=bw+3;}
   c.fillStyle='rgba(44,58,48,.6)';
   for(let i=0;i<90;i++){const tx=(i*61)%512;c.beginPath();
     c.ellipse(tx,160+((i*29)%8),10+((i*17)%16),7+((i*13)%9),0,0,7);c.fill();}
   const sun=c.createRadialGradient(360,118,2,360,118,90);
   sun.addColorStop(0,'rgba(255,226,180,.95)');sun.addColorStop(.25,'rgba(240,196,140,.45)');
   sun.addColorStop(1,'rgba(240,196,140,0)');c.fillStyle=sun;c.fillRect(0,0,512,256);
   const envTex=new THREE.CanvasTexture(cv);
   envTex.mapping=THREE.EquirectangularReflectionMapping;envTex.colorSpace=THREE.SRGBColorSpace;
   this.scene.environment=envTex;(this.scene as any).environmentIntensity=.34;
   // HDRI loads lazily via ensureHdri() (reflection presets only).
  }

  this.sun.castShadow=true;
  // Shadow map re-renders on a budget, not every frame: the shadow pass is
  // a second full scene draw, and refreshing it every 100ms while moving
  // made every ~6th frame spike (the reported rhythmic stutter). Between
  // refreshes the shadow matrix stays world-locked, so a longer interval
  // only lags frustum coverage by the distance travelled (at 8m/s and
  // 300ms that is 2.4m against a >=30m half-span frustum) — refresh when
  // the snapped focus cell changes AND the interval for the map size has
  // elapsed (small Low map: 300ms, 1024px: 350ms, 2048px+: 450ms), or
  // immediately after a teleport-sized jump (>14m) / preset change. The
  // shadow pass measured +172 draw / +157k tri at Low centre; at the old
  // 140ms Low interval that spike landed ~7x/second (rhythmic stutter).
  this.sun.shadow.autoUpdate=false;this.sun.shadow.needsUpdate=true;
  this.sun.shadow.mapSize.set(2048,2048);
  const sc=this.sun.shadow.camera;
  sc.left=-95;sc.right=95;sc.top=95;sc.bottom=-95;sc.near=1;sc.far=460;
  this.sun.shadow.bias=-0.00003;this.sun.shadow.normalBias=.012;this.sun.shadow.radius=.38; // tighter penumbra: .9 read as soft-focus contact shadows
  this.scene.add(this.sun,this.sun.target,this.hemi);
  this.scene.add(new THREE.AmbientLight(0xe8ddcb,.025)); // whisper of fill; sun/hemi carry contrast (was .055: lifted every shadow floor)

  // Water: deep muted teal, fine sparkle, fresnel baked in. OPAQUE
  // (qa8h-r4): alpha was a constant .93, so the two huge sea planes
  // paid transparent-pass fill + blending over the sky and wrote no
  // depth, letting the sky shader shade every pixel behind them too.
  // Opaque + depthWrite lets early-z reject sky/terrain behind water;
  // shore foam/shelf tint are baked into colour, so the read is the
  // same minus a 7% sky wash at the horizon (fog mix already .82).
  this.waterMat=new THREE.ShaderMaterial({transparent:false,depthWrite:true,fog:false,
   uniforms:{t:{value:0},deep:{value:new THREE.Color('#1d4252')},
     shallow:{value:new THREE.Color('#57828c')},sun:{value:new THREE.Color('#d9b98e')},
     fogColor:{value:new THREE.Color('#a8a58e')},fogNear:{value:230},fogFar:{value:820},storm:{value:0}},
   vertexShader:`uniform float t;uniform float storm;varying vec2 vUv;varying float vW;varying float vDist;varying vec3 vWp;
     void main(){vUv=uv;vec3 p=position;
       p.z+=(sin(p.x*.07+t*1.15)*.1+cos(p.y*.055+t*.85)*.09)*(1.+storm*2.2);vW=p.z;
       vec4 wp=modelMatrix*vec4(p,1.);vWp=wp.xyz;
       vec4 mv=viewMatrix*wp;vDist=-mv.z;
       gl_Position=projectionMatrix*mv;}`,
   fragmentShader:`uniform float t;uniform float storm;uniform vec3 deep;uniform vec3 shallow;uniform vec3 sun;uniform vec3 fogColor;uniform float fogNear;uniform float fogFar;
     varying vec2 vUv;varying float vW;varying float vDist;varying vec3 vWp;
     void main(){float w=sin(vWp.x*.9+t*1.7)*sin(vWp.z*.82-t*1.35);
       float w2=sin(vWp.x*.21-t*.8+vWp.z*.16);
       float band=sin(vWp.z*.34-t*1.05+sin(vWp.x*.05)*2.2+sin(vWp.x*.23+vWp.z*.11)*1.5); // r57b ruler-straight bright stripes across night sea // travelling swell bands
       vec3 c=mix(deep,shallow,.26+.22*w+.14*w2+vW*.85+.1*band);
       // fresnel sky reflection: grazing view mirrors the warm sky, steep view
       // stays deep teal — the flat teal slab was a big 'kid' tell at the beach.
       vec3 vd=normalize(cameraPosition-vWp);
       // r63c: pow(x,2.4) SFU log2/exp2 per sea fragment -> deg-5 poly
       // (least-squares fit on [0,1], max err 4e-4; x.3 mix => colour
       // err <=1.2e-4, far under 1/255. JS replica 17.0->9.0ns 0.53x,
       // GPU direction only, no FPS claim.)
       float fx=1.-max(vd.y,0.);float fres=fx*fx*(.3253+fx*(1.1712+fx*(-.7320+fx*.2359)));
       c=mix(c,mix(shallow*1.12,sun,.3),fres*.3);
       float glit=smoothstep(.96,1.,sin(vWp.x*2.6+t*2.3+sin(vWp.z*.7)*2.)*sin(vWp.z*2.2-t*1.9+sin(vWp.x*.6)*2.)); // r57b regular 2.4m polka-dot glitter grid (An Binh foreground) // r43c glitter dots were polka-dot discs at Low
       c+=sun*(smoothstep(.95,1.,w)*.1+glit*.07); // sunset glitter path, capped
       c+=vec3(.9,.93,.9)*smoothstep(.96-storm*.1,1.,band)*(.06+storm*.3); // foam crest flecks, storm-whipped
       float shore=min(vWp.x>290.?vWp.x-292.:1e3,vWp.z>186.?vWp.z-188.:1e3);
       // r62c: lap/lace/foam = 15 sin() per sea fragment, yet both mixes
       // are identically zero once shore>=26 (foam arg >=24.7>7 even at
       // lace=0; shelf smoothstep saturated) — most of the sea plane is
       // open water. Gate the whole shore block: pixel-identical output,
       // branch is spatially coherent (only shoreline tiles diverge).
       if(shore<26.){
       float lap=.5+.5*sin(shore*1.15-t*1.5+sin(vWp.x*.14+vWp.z*.11)*2.0+sin(vWp.x*1.35+sin(vWp.z*2.9)*1.7)*.9+sin(vWp.z*1.6+sin(vWp.x*2.2)*1.4)*.7); // r43c lap front fingers along shore, not one straight scallop row
       // r41b: one smooth lap band printed a solid white paper stripe
       // along the whole shoreline. A two-axis lace field scallops the
       // band edge and breaks it into foam fingers; mix eased so the
       // wet sand shows through between them.
       float lace=.55+.45*sin(vWp.x*1.7+sin(vWp.z*2.3)*3.1)*sin(vWp.z*1.9-t*.7+sin(vWp.x*1.3)*2.7);
       lace=clamp(lace*(.7+.3*sin(vWp.x*.043+sin(vWp.z*.031)*2.1)*sin(vWp.z*.037+1.7))*(.82+.18*sin((vWp.x+vWp.z)*.11)),0.,1.); // r46c long-period amplitude: foam scallops faded in/out along the shore instead of one uniform detached row
       float foam=(1.-smoothstep(0.,7.,shore+lace*2.6-1.3))*smoothstep(.45,.95,lap*(0.55+0.65*lace));
       c=mix(c,vec3(.88,.9,.86),foam*.42);            // lapping shore foam, animated
       c=mix(c,shallow*1.12,(1.-smoothstep(0.,26.,shore))*.35); // shallow shelf tint
       }
       // Fog range tracks the eased preset (applyLightValues): the old
       // fixed 250-920m left the sea ~4% fogged at 340m in a storm/
       // rain-night where the city is 100% fogged — a bright teal slab
       // shining through weather that hides everything else. The .82
       // cap stays: horizon sea keeps a whisper of colour vs the sky.
       float f=smoothstep(fogNear,fogFar,vDist);c=mix(c,fogColor,f*.82);
       gl_FragColor=vec4(c,1.);
       #include <tonemapping_fragment>
       #include <colorspace_fragment>
       }`});
  this.water=new THREE.Mesh(new THREE.PlaneGeometry(640,940,8,11),this.waterMat);
  this.water.rotation.x=-Math.PI/2;this.water.position.set(612,.02,80);this.water.renderOrder=1;this.scene.add(this.water);
  // r39b: south plane used to run x[-430,510], overlapping the east
  // plane (x>=292) over a 218x362m SE corner: two wave-displaced
  // sheets 5mm apart intersecting/z-fighting in view of the beach.
  // It now ends where the east plane begins; same tri/draw.
  const seaSouth=new THREE.Mesh(new THREE.PlaneGeometry(232,540,3,7),this.waterMat); // r57b ran x[-430,292]: pale polka sea flooded An Binh orchard/rice south of z188
  seaSouth.rotation.x=-Math.PI/2;seaSouth.position.set(176,.015,458); // x[60,292], meets east plane
  seaSouth.renderOrder=1;this.scene.add(seaSouth);

  const starGeo=new THREE.BufferGeometry();const pos:number[]=[];
  for(let i=0;i<600;i++){const a=Math.random()*Math.PI*2,e=Math.random()*Math.PI*.48,r=740;
    pos.push(Math.cos(a)*Math.cos(e)*r,Math.sin(e)*r+26,Math.sin(a)*Math.cos(e)*r);}
  starGeo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  this.stars=new THREE.Points(starGeo,new THREE.PointsMaterial({color:0xe8eef4,size:1.5,
    sizeAttenuation:false,transparent:true,opacity:0,fog:false}));
  this.scene.add(this.stars);
  {const cv=document.createElement('canvas');cv.width=256;cv.height=128;
   const c=cv.getContext('2d')!;c.fillStyle='#e9e2d2';c.fillRect(0,0,256,128);
   let seed=41;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
   for(let i=0;i<26;i++){c.fillStyle=`rgba(158,156,146,${.16+rnd()*.22})`; // maria blotches, not a flat disc (r4)
     c.beginPath();c.ellipse(rnd()*256,18+rnd()*92,10+rnd()*30,7+rnd()*18,rnd()*3,0,7);c.fill();}
   for(let i=0;i<40;i++){c.fillStyle=`rgba(120,118,110,${.12+rnd()*.16})`;
     c.beginPath();c.arc(rnd()*256,rnd()*128,1.5+rnd()*4,0,7);c.fill();}
   const tex=new THREE.CanvasTexture(cv);tex.colorSpace=THREE.SRGBColorSpace;
   this.moon=new THREE.Mesh(new THREE.SphereGeometry(17,16,12),
     new THREE.MeshBasicMaterial({map:tex,color:0xf2ead8,fog:false}));}
  this.scene.add(this.moon);
  this.moonGlow=new THREE.Sprite(new THREE.SpriteMaterial({
    map:Environment.glowTexture(),color:0xcfd8e4,transparent:true,opacity:.5,depthWrite:false,fog:false}));
  this.moonGlow.scale.set(150,150,1);this.scene.add(this.moonGlow);

  const rainPos=new Float32Array(1600*3);
  for(let i=0;i<1600;i++){rainPos[i*3]=(Math.random()-.5)*90;rainPos[i*3+1]=Math.random()*45;
    rainPos[i*3+2]=(Math.random()-.5)*90;}
  this.rainGeo=new THREE.BufferGeometry();
  this.rainGeo.setAttribute('position',new THREE.BufferAttribute(rainPos,3));
  // Streak sprite, not round dots: a thin vertical gradient reads as a
  // falling drop at speed; the old .13 dots read as snow/dust in stills.
  const streakCv=document.createElement('canvas');streakCv.width=16;streakCv.height=64;
  {const c=streakCv.getContext('2d')!;const g=c.createLinearGradient(0,0,0,64);
   g.addColorStop(0,'rgba(255,255,255,0)');g.addColorStop(.55,'rgba(255,255,255,.5)');
   g.addColorStop(1,'rgba(255,255,255,.8)');c.fillStyle=g;
   c.fillRect(7,0,2,64);} // r33b: 4px full-alpha core read as white bars in the foreground; 2px softer core, near-camera drops excluded in update()
  // Additive: streaks catch lamp/sky light instead of alpha-blending
  // toward invisibility on dark ground (r12 dry-rain read). Same 1 draw.
  this.rain=new THREE.Points(this.rainGeo,new THREE.PointsMaterial({color:0xd9e9f4,size:.8,
    map:new THREE.CanvasTexture(streakCv),transparent:true,opacity:.7,depthWrite:false,
    blending:THREE.AdditiveBlending}));
  this.rain.frustumCulled=false;
  this.rain.visible=false;this.scene.add(this.rain);

  // Wet-look puddles: one InstancedMesh (1 draw call), only when raining/wet.
  // r12 wet read: env intensity at rainNight is ~.085, so a pure-PBR
  // puddle reflected nothing and read as dry dark ground. Emissive
  // sky-blue = baked sky reflection; intensity is graded per preset
  // (puddleGlow) and shimmered in update(). Still 1 instanced draw.
  // r33b: uniform-emissive 10-gon with .76-1.16 lobe radius read at
  // night as a white kite streak with a hard rim. Radial alpha fade
  // (soft shoreline) + gentler multi-lobe outline: the
  // reflection now dies out at the edge like real standing water.
  const fadeCv=document.createElement('canvas');fadeCv.width=fadeCv.height=128;
  {const c=fadeCv.getContext('2d')!;const g=c.createRadialGradient(64,64,4,64,64,64);
   g.addColorStop(0,'#ffffff');g.addColorStop(.5,'#d8d8d8');
   g.addColorStop(.82,'#595959');g.addColorStop(1,'#000000');
   c.fillStyle=g;c.fillRect(0,0,128,128);}
  const puddleMat=new THREE.MeshStandardMaterial({color:'#2c4453',roughness:.03,metalness:.08,
    emissive:'#4a7592',emissiveIntensity:.6,alphaMap:new THREE.CanvasTexture(fadeCv),
    transparent:true,opacity:.65,envMapIntensity:2.4,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});
  this.puddles=new THREE.InstancedMesh(new THREE.CircleGeometry(1,10),puddleMat,40);
  {const pp=this.puddles.geometry.attributes.position as THREE.BufferAttribute;
   for(let i=1;i<pp.count;i++){const px=pp.getX(i),py=pp.getY(i),a=Math.atan2(py,px);
     const f=.9+.06*Math.sin(a*3+1.3)+.035*Math.sin(a*5-.7); // irregular shoreline, no kite lobes
     pp.setXY(i,px*f,py*f);}}
  // Offsets only: world Y is resolved per snap-cell in update() through
  // groundHeightFn. Fixed y=.068 put every puddle under the pass road
  // (~13 m up) and floating over dips elsewhere.
  for(let i=0;i<40;i++)this.puddleOffsets.push({x:(Math.random()-.5)*150,
    z:(Math.random()-.5)*150, // r12: 260m spread = ~1 puddle in frame; 150m puts wet read around the player
    r:.85+Math.random()*1.7,rot:Math.random()*Math.PI}); // r12: .55-1.8m discs were sub-pixel at street distance
  this.puddles.visible=false;this.scene.add(this.puddles);
  {const rg=new THREE.RingGeometry(.455,.5,14);rg.rotateX(-Math.PI/2);
   this.splashes=new THREE.InstancedMesh(rg,new THREE.MeshBasicMaterial({color:0xcfe0ea,
     transparent:true,opacity:.08,depthWrite:false,blending:THREE.AdditiveBlending}),44); // r54c rings stamped white circles on sand/deck // r30b/r33b: thick bright rings read as white circles stamped on the plaza; thin+faint ripple only
   const m4=new THREE.Matrix4(),col=new THREE.Color(0,0,0);
   for(let i=0;i<44;i++){this.splashState.push({x:0,y:-10,z:0,ph:Math.random()});
     m4.makeScale(.001,.001,.001);this.splashes.setMatrixAt(i,m4);this.splashes.setColorAt(i,col);}
   this.splashes.visible=false;this.splashes.frustumCulled=false;this.scene.add(this.splashes);}
  {this.beamMat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,
     blending:THREE.AdditiveBlending,side:THREE.DoubleSide,fog:false,
     uniforms:{op:{value:0}},
     vertexShader:`varying vec2 vUv;varying vec3 vN;varying vec3 vW;
       void main(){vUv=uv;vN=normalize(mat3(modelMatrix)*normal);
         vec4 wp=modelMatrix*vec4(position,1.);vW=wp.xyz;
         gl_Position=projectionMatrix*viewMatrix*wp;}`,
     fragmentShader:`uniform float op;varying vec2 vUv;varying vec3 vN;varying vec3 vW;
       void main(){vec3 vd=normalize(cameraPosition-vW);
         float edge=pow(abs(dot(normalize(vN),vd)),2.1); // r54c softer silhouette: 1.4 read as a solid white wedge across the dusk sky
         float a=op*pow(vUv.y,1.7)*edge;
         gl_FragColor=vec4(vec3(1.,.86,.62)*a,a);
         #include <tonemapping_fragment>
         #include <colorspace_fragment>
       }`});
   this.beam=new THREE.Group();this.beam.position.set(238,19.1,188); // lamp room (city.ts)
   for(const ry of[0,Math.PI]){const cg=new THREE.ConeGeometry(7.5,95,20,1,true);
     cg.rotateZ(Math.PI/2);cg.translate(47.5,0,0); // apex at lamp, widening outward
     const cone=new THREE.Mesh(cg,this.beamMat);cone.rotation.y=ry;
     cone.frustumCulled=false;this.beam.add(cone);}
   this.beam.visible=false;this.scene.add(this.beam);}

  // Atmospheric depth: layered ridge silhouettes + far city, fog:false with preset
  // haze colours (scene fog would bleach them into white pyramids). The whole group
  // follows the camera so the horizon never collapses; sea sector stays open.
  const mkFar=(color:string)=>{const m=new THREE.MeshBasicMaterial({color,fog:false,vertexColors:true});this.farMats.push(m);return m;};
  const ridgeFarMat=mkFar('#a8a094'),ridgeMidMat=mkFar('#7e8f9a'),ridgeNearMat=mkFar('#66727a'),cityMat=mkFar('#8a94a0');
  const ridge=(radius:number,base:number,amp:number,seed:number,mat:THREE.Material)=>{
    const seg=96,pos:number[]=[],idx:number[]=[],col:number[]=[];
    const hAt=(a:number)=>base+amp*(.55+.45*Math.sin(a*3+seed))*(.6+.4*Math.sin(a*7+seed*2.3))
      +amp*.34*Math.sin(a*13+seed*4.1)+amp*.16*Math.sin(a*29+seed)+amp*.07*Math.sin(a*53+seed*7.7);
    for(let i=0;i<=seg;i++){const a=i/seg*Math.PI*2,x=Math.cos(a)*radius,z=Math.sin(a)*radius;
      pos.push(x,-24,z,x,Math.max(14,hAt(a)),z);
      // gully shading: darker where the crest dips, brighter on spur faces
      const g=.86+.14*Math.sin(a*13+seed*4.1)+.06*Math.sin(a*29+seed);
      col.push(.46*g,.5*g,.52*g, g,g,g);} // base falls into shadow, crest catches haze
    for(let i=0;i<seg;i++){const a=(i+.5)/seg*Math.PI*2;
      if(Math.sin(a)>.42&&Math.cos(a)>.25)continue; // open sea horizon (east/south-east)
      const b=i*2;idx.push(b,b+1,b+2,b+1,b+3,b+2);}
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));g.setIndex(idx);
    const mesh=new THREE.Mesh(g,mat);mesh.renderOrder=1;this.farGroup.add(mesh);}; // after opaque city: early-z rejects ridge fragments behind buildings
  ridge(1260,128,112,1.7,ridgeFarMat);
  ridge(1120,86,88,2.9,ridgeMidMat);
  ridge(990,52,66,4.2,ridgeNearMat);
  { // far city: merged boxes in one geometry, hazed silhouette only
   const geos:THREE.BufferGeometry[]=[];
   for(let i=0;i<42;i++){const a=i/42*Math.PI*2+((i*31)%10)*.01,r=980+((i*41)%130);
     if(Math.sin(a)>.4&&Math.cos(a)>.2)continue;
     const h=7+((i*47)%15),g=new THREE.BoxGeometry(30+((i*29)%38),h,16); // r52a low wide sunk skyline: tall narrow boxes stamped teal slabs on the horizon
     g.rotateY(a);g.translate(Math.cos(a)*r,h/2-10,Math.sin(a)*r);geos.push(g);}
   // manual merge (positions only needed for basic material)
   let total=0;for(const g of geos)total+=(g.index?g.toNonIndexed():g).attributes.position.count;
   const pos=new Float32Array(total*3);let off=0;
   for(const g0 of geos){const g=g0.index?g0.toNonIndexed():g0;
     pos.set(g.attributes.position.array as Float32Array,off*3);
     off+=g.attributes.position.count;}
   const geo=new THREE.BufferGeometry();
   geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
   {const cc=new Float32Array(total*3); // vertical gradient on far towers too
    for(let i=0;i<total;i++){const t=Math.min(1,Math.max(0,(pos[i*3+1]+8)/64));
      const v=.72+.28*t;cc[i*3]=v;cc[i*3+1]=v;cc[i*3+2]=v;} // r52a hazier base: dark foot made each slab read solid
    geo.setAttribute('color',new THREE.BufferAttribute(cc,3));}
   for(const g of geos)g.dispose();
   const city=new THREE.Mesh(geo,cityMat);city.renderOrder=1;this.farGroup.add(city);}
  // Ridge/far-city children are static inside the camera-following
  // group: freeze their local matrices.
  for(const c of this.farGroup.children){c.matrixAutoUpdate=false;c.updateMatrix();}
  this.scene.add(this.farGroup);

  // Soft layered clouds: elongated gradient billboards at three altitudes (12 sprites).
  const cloudTex=Environment.cloudTexture();
  for(let layer=0;layer<3;layer++){
    const mat=new THREE.SpriteMaterial({map:cloudTex,color:0xffffff,transparent:true,
      opacity:.22-layer*.045,depthWrite:false,fog:false});
    this.cloudMats.push(mat);
    const n=5-layer;
    for(let i=0;i<n;i++){const s=new THREE.Sprite(mat);
      const w=160+Math.random()*190-layer*30;
      s.scale.set(w,w*(.16+Math.random()*.09),1);
      s.position.set((Math.random()-.5)*1250,168+layer*52+Math.random()*38,(Math.random()-.5)*1250);
      this.clouds.push({s,speed:1.1+layer*.8+Math.random()*.7});this.scene.add(s);}}
  // Distant birds: one Points draw, chevron sprites circling two thermals
  // (sea + pass). Cheap life in the sky; hidden at night/rain via preset.
  {const cv=document.createElement('canvas');cv.width=cv.height=64;
   const c=cv.getContext('2d')!;c.strokeStyle='rgba(30,34,38,.92)';c.lineWidth=5;
   c.lineCap='round';c.beginPath();
   c.moveTo(6,40);c.quadraticCurveTo(20,26,32,38);c.quadraticCurveTo(44,26,58,40);c.stroke();
   const tex=new THREE.CanvasTexture(cv);
   const N=22,pos=new Float32Array(N*3);
   for(let i=0;i<N;i++){const sea=i<13;
     this.birdSeed.push({r:26+Math.random()*46,h:52+Math.random()*30,
       ph:Math.random()*Math.PI*2,sp:(.05+Math.random()*.05)*(Math.random()>.5?1:-1),
       cx:sea?238:-30,cz:sea?176:-238});}
   this.birdGeo=new THREE.BufferGeometry();
   this.birdGeo.setAttribute('position',new THREE.BufferAttribute(pos,3));
   this.birds=new THREE.Points(this.birdGeo,new THREE.PointsMaterial({map:tex,
     size:2.6,sizeAttenuation:true,transparent:true,opacity:.75,depthWrite:false}));
   this.birds.frustumCulled=false;this.scene.add(this.birds);}
  this.applyPreset('sunset');
 }

 private static glowTexture(){const cv=document.createElement('canvas');cv.width=cv.height=128;
  const c=cv.getContext('2d')!;const g=c.createRadialGradient(64,64,2,64,64,64);
  g.addColorStop(0,'rgba(255,255,255,.9)');g.addColorStop(.35,'rgba(255,255,255,.32)');
  g.addColorStop(1,'rgba(255,255,255,0)');c.fillStyle=g;c.fillRect(0,0,128,128);
  const t=new THREE.CanvasTexture(cv);return t;}
 private static cloudTexture(){const cv=document.createElement('canvas');cv.width=256;cv.height=96;
  const c=cv.getContext('2d')!;
  // overlapping soft puffs with a flatter base and brighter top = cumulus-ish billboard
  let seed=7;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
  for(let i=0;i<30;i++){const x=26+rnd()*204,y=30+rnd()*36,r=13+rnd()*27;
    const g=c.createRadialGradient(x,y-r*.35,1,x,y,r);
    g.addColorStop(0,'rgba(255,255,255,.26)');g.addColorStop(.65,'rgba(255,255,255,.11)'); // r14 brighter cumulus tops
    g.addColorStop(1,'rgba(255,255,255,0)');c.fillStyle=g;
    c.beginPath();c.ellipse(x,y,r,r*.52,0,0,7);c.fill();}
  const base=c.createLinearGradient(0,44,0,96);
  base.addColorStop(0,'rgba(168,176,190,0)');base.addColorStop(1,'rgba(168,176,190,.20)'); // r14 shaded cloud base = form, not white smear
  c.fillStyle=base;c.fillRect(0,44,256,52);
  const t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;return t;}

 private presetApplied=''; private weatherApplied=''; private wetApplied:boolean|null=null;
 setTimeWeather(time:number,weather:string){
  // r22: normalise here, not only in Game — 25.5 used to fall through
  // to 'night' with a wrong sun angle, NaN poisoned the clock, and a
  // capitalised 'Mưa Lớn' graded rainLevel (rainIntensity lowercases)
  // yet never showed rain. Invalid values keep the previous state.
  weather=typeof weather==='string'?weather:this.weather;
  const t=Number.isFinite(time)?((time%24)+24)%24:this.time;
  this.time=t;this.weather=weather;
  const wl=weather.toLowerCase();
  const rain=wl.includes('mưa')||wl.includes('bão');
  const preset:LightPreset=rain&&(t>=18.6||t<5)?'rainNight'
   :rain?'rain' // grey overcast day, never bright noon
   :t>=5&&t<8?'dawn'
   :t>=8&&t<16?'noon'
   :t>=16&&t<18.6?'sunset' // 17:21 = bright golden hour
   :'night';
  const wet=rain||wl.includes('ướt');
  // Game calls this every fixed step (60/s): re-applying the preset each
  // time re-parsed ~20 colour strings and rebuilt the conf object per
  // step — pure GC/CPU churn in the frame loop. Only real changes apply.
  // Weather itself is part of the key: mưa nhẹ -> bão shares the 'rain'
  // preset but must still re-grade fog/light/drop count.
  if(preset===this.presetApplied&&weather===this.weatherApplied&&wet===this.wetApplied)return;
  // r27: puddles vanished the same frame rain stopped (the count-26
  // wet-after-rain grade was unreachable: wantWet went false with the
  // weather). Ground now dries over ~75s; update() counts it down.
  // Only a wet->dry edge arms it, so dry->dry changes never extend it.
  if(wet)this.dryTimer=0;
  else if(this.wetApplied===true)this.dryTimer=75;
  this.presetApplied=preset;this.weatherApplied=weather;this.wetApplied=wet;
  this.rainLevel=rainIntensity(weather);
  this.wantRain=rain;this.wantWet=wet||this.dryTimer>0;
  this.applyPreset(preset);
  this.refreshRainVisibility();}
 /** Interior: no rain column through the roof, no puddles on the floor. */
 setInside(v:boolean){if(v!==this.inside){this.inside=v;this.refreshRainVisibility();}}
 private refreshRainVisibility(){
  this.rain.visible=this.wantRain&&!this.inside;
  this.splashes.visible=this.wantRain&&!this.inside;
  this.puddles.visible=this.wantWet&&!this.inside;}
 /** Quality particles scale the drop count (Low was paying full 1600). */
 setParticleScale(v:number){
  // r24: v||1 turned the custom-quality slider's 0 (Hạt hiệu ứng tắt)
  // into FULL rain, and a NaN scale reset a weak machine's .15 to 1.
  // 0 now means off; invalid keeps the previous scale.
  if(!Number.isFinite(v))return;
  this.particleScale=Math.min(1.25,Math.max(0,v));
  this.applyRainCount();}
 private applyRainCount(){
  const lvl=this.rainLevel;
  const scaleF=.45+.55*Math.min(1,this.particleScale);
  const count=lvl>0&&this.particleScale>0?Math.round(1600*(.45+.55*lvl)*scaleF):0; // r12: light rain was 51% of buffer, read as drizzle dust; r24 scale 0 = no drops
  this.rainGeo.setDrawRange(0,Math.min(1600,count));
  const m=this.rain.material as THREE.PointsMaterial;
  m.opacity=.34+.16*lvl;m.size=.38+.12*lvl; // r30b/r33b: additive streaks were white rectangles/bars; thinner+fainter, still visible vs facades
  this.puddles.count=lvl>=.7?40:lvl>0?32:26; // wet-after-rain keeps 26
  this.splashes.count=this.particleScale>0?(lvl>=.7?44:28):0; // r24: particles off = no splash rings either (puddles stay: wet ground, not particles)
  (this.puddles.material as THREE.MeshStandardMaterial).opacity=.34+.18*Math.max(lvl,.35);} // r54c fainter + r30b: puddle discs read as white-rimmed stickers at night
 /** QA/debug + scheduler entry: one sheet-lightning strike now. */
 forceLightning(distance=.35){this.flashT=0;
  this.flashCap=typeof matchMedia!=='undefined'
    &&matchMedia('(prefers-reduced-motion: reduce)').matches?.45:1;
  // r22: NaN distance reached the thunder callback as NaN gain/delay.
  this.onLightning?.(Math.min(1,Math.max(0,Number.isFinite(distance)?distance:.35)));}

 applyPreset(p:LightPreset){
  const conf={
   // Round9 grade: pastel-flat was a key/fill problem, not exposure. The
   // shadowed plaza read as one blue-grey field because hemi-sky blue +
   // pale canvas IBL + cool ambient lifted every shaded surface to the
   // same value. Now: warmer/deeper sun key up, hemisphere + IBL fill
   // down, hemi ground = warm bounce (shade sides + verticals pick up
   // ground colour instead of sky blue), hemi sky desaturated so
   // up-facing shadowed ground stops reading blue-grey. Total light
   // rises on dawn/noon/sunset (sun gain > fill cut) so Low (no bloom/
   // AO, canvas IBL) is never darker than High; contrast ratio rises.
   // shadowI = sun.shadow.intensity (uniform): full modelling shadow
   // in sun, soft/faint under overcast + moonlight where a hard black
   // shadow patch is physically wrong and read as flat dark slabs.
   dawn:{deep:'#21485a',shallow:'#5d8a90',top:'#42648c',mid:'#97897a',bot:'#eec48e',sun:'#ffc98c',sunI:4.45,hemiSky:'#b3c6d6',hemiGnd:'#77644a',hemi:.48,fog:'#a8987e',fogNear:245,fogFar:860,cloud:'#eed9b8',farFar:'#a89e8c',farMid:'#7d968c',farNear:'#5d7a6e',city:'#72848c',env:.36,cloudOp:.95,shadowI:.95},
   noon:{deep:'#1d4a5e',shallow:'#5f9298',top:'#24507e',mid:'#6d92ac',bot:'#c2cdb4',sun:'#ffedd0',sunI:4.6,hemiSky:'#b8d0e2',hemiGnd:'#7c8663',hemi:.52,fog:'#9dab9f',fogNear:340,fogFar:1080,cloud:'#f6f7f2',farFar:'#aebcb2',farMid:'#86a89c',farNear:'#5f8478',city:'#7d929a',env:.40,cloudOp:.9,shadowI:1},
   sunset:{deep:'#1a3e50',shallow:'#54808a',top:'#2c4a74',mid:'#87766a',bot:'#f2b26a',sun:'#ffb066',sunI:4.5,hemiSky:'#b4aca0',hemiGnd:'#6e5236',hemi:.38,fog:'#8a7358',fogNear:230,fogFar:820,cloud:'#f0c9a0',farFar:'#9c9280',farMid:'#75806e',farNear:'#4f6056',city:'#6a7268',env:.30,cloudOp:.95,shadowI:1}, // r14: deeper blue zenith + near-neutral fill — r12 warm fill x warm palettes made the whole frame brown; warm key/horizon kept, shade now separates cool
   rain:{deep:'#263f49',shallow:'#4d666e',top:'#4e5c66',mid:'#75858d',bot:'#9a9c8e',sun:'#c8cbc2',sunI:.62,hemiSky:'#869aa4',hemiGnd:'#55503e',hemi:.78,fog:'#93988c',fogNear:60,fogFar:380,cloud:'#78858e',farFar:'#8b979c',farMid:'#75868c',farNear:'#5f727c',city:'#6d7d84',env:.22,cloudOp:1.5,shadowI:.5}, // r12 env .17->.22: wet sheen on standard materials
   night:{deep:'#0e2636',shallow:'#2e4e5e',top:'#0e1e36',mid:'#1d324c',bot:'#2b3e54',sun:'#c4dcf2',sunI:.85,hemiSky:'#38526c',hemiGnd:'#4a3a28',hemi:.52,fog:'#1a2c3c',fogNear:85,fogFar:500,cloud:'#3a5066',farFar:'#344a5e',farMid:'#2a4054',farNear:'#23384a',city:'#2a3f56',env:.10,cloudOp:.5,shadowI:.75}, // r12: sodium ground bounce + stronger moon key; pools/warm windows pop against cooler sky
   rainNight:{deep:'#0b1f2e',shallow:'#274455',top:'#071222',mid:'#101f30',bot:'#1a2a3c',sun:'#b4cfe4',sunI:.44,hemiSky:'#2e4256',hemiGnd:'#3d3226',hemi:.5,fog:'#101e2c',fogNear:55,fogFar:340,cloud:'#22344a',farFar:'#1e3044',farMid:'#1a2a3c',farNear:'#162636',city:'#1e3044',env:.085,cloudOp:.7,shadowI:.3}}[p]; // r30b: 21:00 rain sky read pale grey dusk + hard moon-shadow band; darker sky/fog, fainter overcast shadow // r12: env/hemi up = wet sheen, warm bounce under lamps
  if(!conf)return; // r22: invalid preset used to crash on conf.sunI after stomping this.preset
  this.preset=p;
  // r27: a direct applyPreset() left presetApplied stale, so the next
  // setTimeWeather() with the pre-existing time/weather hit the cache
  // early-return and the direct preset stuck (noon clock, night sky).
  this.presetApplied=p;
  // Grade by intensity/cover: bão darker + closer fog than mưa lớn,
  // mưa nhẹ stays readable; nhiều mây dims noon, hoàng hôn trong clears.
  const lvl=this.rainLevel,w=(this.weather||'').toLowerCase(); // r22: match setTimeWeather/rainIntensity casing
  const sunMul=lvl>=1?.5:lvl>=.7?.78:lvl>0?1.18:w.includes('nhiều mây')?.8:1;
  const fogMul=lvl>=1?.6:lvl>=.7?.85:lvl>0?1.22:1;
  const cloudMul=lvl>=1?1.35:w.includes('nhiều mây')?1.9
    :w.includes('hoàng hôn trong')?.35:1;
  this.tgt={sunI:conf.sunI*sunMul,hemi:conf.hemi*(lvl>=1?.85:1),
    fogNear:conf.fogNear*(lvl>=1?.7:1),fogFar:conf.fogFar*fogMul,env:conf.env,shadowI:conf.shadowI};
  this.cloudSpeedMul=1+lvl*2.4;
  (this.waterMat.uniforms.storm.value as number)=lvl>=1?1:lvl>=.7?.45:0;
  // Colours/intensities ease in update() (~1.5 s): weather used to pop
  // the whole sky/fog/light in one frame when the cycle flipped.
  const L=(c:THREE.Color,hex:string)=>{this.colorLerps.push({c,t:new THREE.Color(hex)});};
  this.colorLerps.length=0;
  L(this.skyMat.uniforms.top.value as THREE.Color,conf.top);
  L(this.skyMat.uniforms.mid.value as THREE.Color,conf.mid);
  L(this.skyMat.uniforms.bot.value as THREE.Color,conf.bot);
  L(this.skyMat.uniforms.sunTint.value as THREE.Color,conf.sun);
  L(this.sun.color,conf.sun);
  L(this.hemi.color,conf.hemiSky);L(this.hemi.groundColor,conf.hemiGnd);
  const fog=this.scene.fog as THREE.Fog;
  L(fog.color,conf.fog);
  L(this.waterMat.uniforms.fogColor.value as THREE.Color,conf.fog);
  L(this.waterMat.uniforms.sun.value as THREE.Color,conf.sun);
  L(this.waterMat.uniforms.deep.value as THREE.Color,conf.deep); // r4: sea was sunset-teal at midnight
  L(this.waterMat.uniforms.shallow.value as THREE.Color,conf.shallow);
  this.cloudMats.forEach((m,i)=>{L(m.color,conf.cloud);
    m.opacity=(.22-i*.045)*conf.cloudOp*cloudMul;});
  if(this.farMats[0])L(this.farMats[0].color,conf.farFar);
  if(this.farMats[1])L(this.farMats[1].color,conf.farMid);
  if(this.farMats[2])L(this.farMats[2].color,conf.farNear);
  if(this.farMats[3])L(this.farMats[3].color,conf.city);
  // NOTE: do NOT adopt hdriTex here. Game.applyQuality owns
  // scene.environment per preset (Low = cheap canvas env, Medium+ =
  // HDRI); stomping it on every weather preset flipped Low to the
  // HDRI CubeUV variant mid-entry and recompiled every standard/
  // physical program (38 new programs measured at Low entry) plus
  // raised IBL fragment cost on the weak preset. Game's loop adopts
  // the HDRI for reflection presets when it lands.
  this.lightSettled=false;this.lastLerpT=0; // r59c: ease (re)starts next update; stale wall stamp would jump it
  if(this.snapLight){this.cur={...this.tgt};this.snapLight=false;
    for(const e of this.colorLerps)e.c.copy(e.t);this.applyLightValues(0);
    this.lightSettled=true;}
  // Overcast hides the sky: stars/moon used to shine through a storm.
  const starOp=p==='night'?.9:p==='rainNight'&&lvl<.7?.12:0;
  (this.stars.material as THREE.PointsMaterial).opacity=starOp;this.stars.visible=starOp>0;
  const night=p==='night'||p==='rainNight';
  // Heavy rain/storm: the overcast sky shader + fog carry the read;
  // 12 huge transparent cloud sprites (160-350m) were pure fill
  // overdraw behind rain/fog (qa8h-r4 night-rain census). Light
  // rain keeps them.
  for(const cl of this.clouds)cl.s.visible=lvl<.7;
  const moonVis=night&&lvl<.7;
  this.moon.visible=moonVis;this.moonGlow.visible=moonVis;
  (this.moonGlow.material as THREE.SpriteMaterial).opacity=.68*(1-lvl); // r12: moon halo was a faint dot
  (this.skyMat.uniforms.sunDisc.value as number)=night?0:p==='rain'?.12:1;
  (this.skyMat.uniforms.cityGlow.value as number)=
    p==='night'?.8:p==='rainNight'?.55:p==='sunset'?.3:p==='dawn'?.18:0; // r57b rain scatters city dome, not amplify it
  this.puddleGlow=night?.58:p==='rain'?.48:.34; // r54c cyan glow disc on the boardwalk at rain-night // r33b: full-strength emissive at night outshone the wet street around it
  this.beam.visible=night;
  this.beamMat.uniforms.op.value=p==='rainNight'?.2:.16; // r54c rain scatter, but .3 was a solid searchlight bar in stills
  if(this.birds)this.birds.visible=!night&&p!=='rain';
  this.applyRainCount();}
 private applyLightValues(flash:number){
  this.sun.intensity=this.cur.sunI+flash*2.4;
  this.sun.shadow.intensity=this.cur.shadowI; // uniform only: no program variant
  this.hemi.intensity=this.cur.hemi+flash*.85;
  const fog=this.scene.fog as THREE.Fog;
  fog.near=this.cur.fogNear;fog.far=this.cur.fogFar;
  this.waterMat.uniforms.fogNear.value=this.cur.fogNear;
  this.waterMat.uniforms.fogFar.value=this.cur.fogFar;
  (this.scene as any).environmentIntensity=this.cur.env;
  (this.skyMat.uniforms.flash.value as number)=flash*.5;}

 private tmpDir=new THREE.Vector3(); private tmpMoon=new THREE.Vector3(-280,320,-440);
 private splashM4=new THREE.Matrix4(); private splashCol=new THREE.Color();
 private shadowCell=''; private shadowAge=1;
 private shadowFocusX=1e9; private shadowFocusZ=1e9; private shadowPreset='';
 update(dt:number,focus:THREE.Vector3,camera:THREE.Camera,freezeShadow=false){
  // r22: NaN dt poisoned water time/light lerp/rain for the session,
  // NaN focus teleported the sun/sky to NaN, and a huge dt wrapped
  // clouds/rain past their recycle bounds. Game already caps frame
  // dt at .1, so the cap is a no-op on the shipped path.
  if(!focus||!camera||!Number.isFinite(focus.x)||!Number.isFinite(focus.y)
    ||!Number.isFinite(focus.z)||!Number.isFinite(camera.position.x)
    ||!Number.isFinite(camera.position.y)||!Number.isFinite(camera.position.z))return;
  dt=Number.isFinite(dt)?Math.min(.1,Math.max(0,dt)):0;
  this.waterMat.uniforms.t.value+=dt;
  if(this.dryTimer>0){this.dryTimer-=dt; // r27 post-rain drying (see setTimeWeather)
    if(this.dryTimer<=0){this.dryTimer=0;this.wantWet=false;this.refreshRainVisibility();}}
  // Ease light/fog/colours toward the preset target; lightning rides on
  // top. Sheet lightning only in mưa lớn/bão (thunder audio syncs via
  // onLightning — the two used to run independent random timers).
  {const rainTimer=this.rainLevel>=.7&&!freezeShadow;
   // r59c settled fast path: base light already exact at tgt, no flash
   // in flight and no lightning timer to tick — nothing in this block
   // can change, so skip the lerps/apply (and the performance.now).
   if(!this.lightSettled||this.flashT>=0||rainTimer){
   const nowMs=performance.now();
   // r54c: dt is capped at .1 above, so on a weak machine at 2-5fps the
   // preset ease ran 2-5x slower than real time — 21:30 rain still read
   // as mauve sunset ~9s after the flip (beach shot, sunI 3.56 vs target
   // .34). Ease on wall-clock elapsed (clamped .5s so a hidden tab does
   // not pop the whole sky in one frame); gameplay dt stays capped.
   const realDt=this.lastLerpT?Math.min(.5,Math.max(0,(nowMs-this.lastLerpT)/1000)):dt;
   this.lastLerpT=nowMs;
   if(!this.lightSettled){
     const k=1-Math.exp(-Math.max(dt,realDt)*2.2);
     // Epsilon snap: fog metres / intensity units / colour channels all
     // far below one visible step (colour 1/4096 << 1/255).
     let settled=true;
     for(const key of LIGHT_KEYS){
       this.cur[key]+=(this.tgt[key]-this.cur[key])*k;
       const eps=key==='fogNear'||key==='fogFar'?.05:2e-4;
       if(Math.abs(this.tgt[key]-this.cur[key])>eps)settled=false;}
     for(const e of this.colorLerps){e.c.lerp(e.t,k);
       if(Math.abs(e.t.r-e.c.r)>1/4096||Math.abs(e.t.g-e.c.g)>1/4096
         ||Math.abs(e.t.b-e.c.b)>1/4096)settled=false;}
     if(settled){for(const key of LIGHT_KEYS)this.cur[key]=this.tgt[key];
       for(const e of this.colorLerps)e.c.copy(e.t);
       this.lightSettled=true;}}
   if(rainTimer){this.flashTimer-=dt;
     if(this.flashTimer<=0){this.flashTimer=this.rainLevel>=1
       ?6+Math.random()*11:16+Math.random()*22;
       this.forceLightning(.2+Math.random()*.75);}}
   let flash=0;
   if(this.flashT>=0){this.flashT+=dt;const t=this.flashT;
     // double-strike envelope: main pulse, dip, restrike, decay
     flash=Math.exp(-t*16)+.65*Math.exp(-Math.abs(t-.14)*22)
       +.4*Math.exp(-Math.abs(t-.3)*14);
     if(t>.8){this.flashT=-1;flash=0;}}
   this.lightningFlash=Math.min(1,flash)*this.flashCap;
   this.applyLightValues(this.lightningFlash);}
   else this.lightningFlash=0;}
  const ang=((this.time-6)/12)*Math.PI,elev=Math.sin(ang);
  // 17:21 must read as bright golden hour (sun ~21 deg up, long clear shadows),
  // not dusk: floor the elevation instead of letting it sink to the horizon.
  const dir=this.tmpDir.set(Math.cos(ang)*.72,.2+Math.max(0,elev)*.85,.40).normalize();
  if(this.preset==='rain')dir.set(-.3,.85,.25).normalize(); // overcast: soft top light
  if(this.preset==='night'||this.preset==='rainNight')dir.set(-.45,.72,-.35).normalize();
  const snap=4,fx=Math.round(focus.x/snap)*snap,fz=Math.round(focus.z/snap)*snap;
  this.sun.position.set(fx+dir.x*200,focus.y+dir.y*200,fz+dir.z*200);
  this.sun.target.position.set(fx,focus.y,fz);
  if(!freezeShadow)this.shadowAge+=dt;
  const cell=fx+','+fz+','+this.preset;
  const mapPx=this.sun.shadow.mapSize.x;
  const interval=mapPx>=2048?.45:mapPx>=1024?.55:.85; // Low shadow frame is the p99 spike; contact shadows carry between // shadow frame is the p99 spike: refresh rarer, contact shadows carry between
  const jumpDist=Math.hypot(fx-this.shadowFocusX,fz-this.shadowFocusZ);
  const jumped=jumpDist>14;
  // freezeShadow (menu backdrop): the scene is static, so after the first
  // shadow render (needsUpdate from construction/setShadow) the map is
  // never redrawn — a per-frame shadow pass in the menu was pure judder.
  // r35 spike spreading: an interval refresh that lands on an
  // already-slow frame (streaming upload / compile / GC, dt>34ms)
  // stacks the whole shadow pass onto the worst frame. Defer it to
  // a calmer frame, bounded so shadows never go stale beyond
  // interval+0.9s. Teleport jumps and weather-preset changes still
  // refresh immediately (stale frustum/preset would read wrong).
  const slowFrame=dt>.034&&this.shadowAge<interval+.9;
  // Rain/rain-night shadow freeze (qa8h-r4): overcast sun is diffuse
  // (sunI .62 day rain / .38 rain-night vs 3.95 sunset), so a fresh
  // directional shadow map is nearly invisible — yet the refresh
  // frame measured +59 draw/+48k tri (Low centre night-rain) and
  // +69/+82k (Medium), the p99 spike of the whole scene, landing
  // every .55-.85s. Refresh ONCE on entering the rain preset (sun
  // direction is then correct), then freeze: driving out of the
  // stale frustum just fades directional shadow out, which is what
  // overcast does; contact shadows + lamp pools keep grounding.
  // Teleport-scale jumps (>110m, frustum empty) and leaving rain
  // (preset change) refresh immediately. castShadow stays true, so
  // no program-variant recompile either way.
  const rainPreset=this.preset==='rain'||this.preset==='rainNight';
  const rainFrozen=rainPreset&&this.preset===this.shadowPreset&&jumpDist<=110;
  if(!freezeShadow&&!rainFrozen&&this.sun.castShadow&&(this.preset!==this.shadowPreset
    ||jumpDist>32||(!slowFrame&&this.shadowAge>=interval&&(cell!==this.shadowCell||jumped)))){ // fast driving must not re-render shadow every 14m
    this.shadowCell=cell;this.shadowAge=0;this.shadowPreset=this.preset;
    this.shadowFocusX=fx;this.shadowFocusZ=fz;
    this.sun.shadow.needsUpdate=true;}
  (this.skyMat.uniforms.sunDir.value as THREE.Vector3).copy(dir);
  this.sky.position.copy(camera.position);
  this.farGroup.position.set(camera.position.x,0,camera.position.z);
  this.stars.position.copy(camera.position);
  this.moon.position.copy(camera.position).add(this.tmpMoon);
  this.moonGlow.position.copy(this.moon.position);
  for(const cl of this.clouds){cl.s.position.x+=dt*cl.speed*this.cloudSpeedMul;
    if(cl.s.position.x-camera.position.x>760)cl.s.position.x-=1520;
    if(cl.s.position.x-camera.position.x<-760)cl.s.position.x+=1520;
    // Wrap z too: clouds only recycled on x, so travelling to the pass or
    // the rural south left the whole cloud layer behind at the origin.
    if(cl.s.position.z-camera.position.z>760)cl.s.position.z-=1520;
    if(cl.s.position.z-camera.position.z<-760)cl.s.position.z+=1520;}
  if(this.birds.visible){const a=this.birdGeo.attributes.position as THREE.BufferAttribute;
   const arr=a.array as Float32Array,t=performance.now()*.001;
   for(let i=0;i<this.birdSeed.length;i++){const b=this.birdSeed[i],ang=b.ph+t*b.sp;
     arr[i*3]=b.cx+Math.cos(ang)*b.r;
     arr[i*3+1]=b.h+Math.sin(t*.5+b.ph*3)*2.4;
     arr[i*3+2]=b.cz+Math.sin(ang)*b.r;}
   a.needsUpdate=true;}
  if(this.puddles.visible){ // r12 sparkle: rain-ripple shimmer on the
   // baked sky reflection; single uniform write, no extra draw.
   const pm=this.puddles.material as THREE.MeshStandardMaterial;
   const tt=performance.now()*.001;
   pm.emissiveIntensity=this.puddleGlow*(.85+.22*Math.sin(tt*2.7)+.13*Math.sin(tt*6.3+1.7));}
  if(this.beam.visible)this.beam.rotation.y+=dt*.22;
  if(this.splashes.visible){const m4=this.splashM4,col=this.splashCol; // hoisted: was 2 allocs/frame all rain
   const n=this.splashes.count;
   for(let i=0;i<n;i++){const st=this.splashState[i];st.ph+=dt*1.7;
     // r24: initial state sits at y=-10 (underground at origin) and
     // only recycled on phase wrap, so the first ~0.6s of rain had
     // no ground splashes; rings also resumed at the pre-interior
     // spot after leaving a building elsewhere. Recycle at once.
     if(st.ph>=1||st.y<-5||(st.x-focus.x)**2+(st.z-focus.z)**2>1600){
       // Forced recycle keeps a random phase: resetting all 44 to 0
       // would pulse every ring in sync for the rest of the rain.
       st.ph=st.ph>=1?0:Math.random()*.9;
       st.x=focus.x+(Math.random()-.5)*52;st.z=focus.z+(Math.random()-.5)*52;
       st.y=(this.groundHeightFn?this.groundHeightFn(st.x,st.z):0)+.09;}
     const sc=.2+st.ph*.6; // r54c ring max dia .8m: 1.02m hoops read as painted circles
     m4.makeScale(sc,1,sc);m4.setPosition(st.x,st.y,st.z);
     this.splashes.setMatrixAt(i,m4);
     const f=(1-st.ph)*.4;col.setRGB(f*.92,f,f*1.05);this.splashes.setColorAt(i,col);} // r54c cooler+fainter ripple
   this.splashes.instanceMatrix.needsUpdate=true;
   if(this.splashes.instanceColor)this.splashes.instanceColor.needsUpdate=true;}
  if(this.puddles.visible){
   // r27: puddles used to ride a 60m snap grid — crossing a cell edge
   // by 2m teleported ALL 40 puddles 60m in one frame, including
   // ones beside the player. Spots are now world-anchored: seeded
   // around the focus, each wraps by the 150m field width only when
   // it falls >75m behind, and a teleport-sized jump reseeds. The
   // 60m snap survives only for the district reflection tint.
   // Per-instance Y from the real ground so puddles sit on the pass
   // road / rural lanes, not under them.
   const px=Math.round(focus.x/60)*60,pz=Math.round(focus.z/60)*60;
   const cellKey=px+','+pz;
   if(cellKey!==this.puddleCell){this.puddleCell=cellKey;
     const dc:[number,number,string][]=[[0,0,'#5a7d94'],[-185,35,'#8a6238'],[205,95,'#4a7d8a'],
       [-35,-225,'#4c6a86'],[225,-85,'#8a5c34'],[-225,185,'#6d6242']];
     let best=dc[0],bd=1e18;for(const d of dc){const dd=(px-d[0])**2+(pz-d[1])**2;if(dd<bd){bd=dd;best=d;}}
     (this.puddles.material as THREE.MeshStandardMaterial).emissive.set(best[2]);} // r4: sodium old-town vs LED centre reflection
   const jumped=Math.hypot(focus.x-this.puddleFocusX,focus.z-this.puddleFocusZ)>150;
   this.puddleFocusX=focus.x;this.puddleFocusZ=focus.z;
   let changed:number[]|null=null; // null = reseed (all), else wrapped indices only
   if(jumped||this.puddleState.length!==this.puddleOffsets.length){
     this.puddleState=this.puddleOffsets.map(o=>({x:focus.x+o.x,z:focus.z+o.z}));}
   else{changed=[];
     for(let i=0;i<this.puddleState.length;i++){const st=this.puddleState[i];let moved=false;
       if(st.x-focus.x>75){st.x-=150;moved=true;}
       else if(st.x-focus.x<-75){st.x+=150;moved=true;}
       if(st.z-focus.z>75){st.z-=150;moved=true;}
       else if(st.z-focus.z<-75){st.z+=150;moved=true;}
       if(moved)changed.push(i);}}
   if(!changed||changed.length){
     const m4=new THREE.Matrix4(),q=new THREE.Quaternion(),e=new THREE.Euler();
     const v=new THREE.Vector3(),sc=new THREE.Vector3();
     for(const i of changed??this.puddleOffsets.keys()){
       const o=this.puddleOffsets[i];
       const wx=this.puddleState[i].x,wz=this.puddleState[i].z;
       const gy=this.groundHeightFn?this.groundHeightFn(wx,wz):0;
       e.set(-Math.PI/2,0,o.rot);q.setFromEuler(e);
       m4.compose(v.set(wx,gy+.06,wz),q,
         sc.set(o.r,o.r*.58,1)); // r33b: .42 squash turned the disc into a kite streak; .58 keeps a wet sheen shape
       this.puddles.setMatrixAt(i,m4);}
     this.puddles.instanceMatrix.needsUpdate=true;}}
  if(this.rain.visible){this.rain.position.set(focus.x,focus.y-1,focus.z); // column anchored at the player's feet, not sea level (pass ground is ~13 m up)
   const a=this.rainGeo.attributes.position as THREE.BufferAttribute;
   const arr=a.array as Float32Array,lvl=this.rainLevel;
   const fall=dt*(25+lvl*17);
   // Wind slant grows with intensity + gusts; drops wrap inside the
   // column instead of drifting out of it downwind.
   const gust=1+.45*Math.sin(performance.now()*.0007)+.25*Math.sin(performance.now()*.0023);
   const driftX=dt*(1.5+lvl*10)*gust,driftZ=dt*lvl*3.5*gust;
   const n=this.rainGeo.drawRange.count;
   // r33b: world-attenuated point size makes a drop 0.5m from the lens
   // a thick white bar across the foreground. Keep a 2.4m exclusion
   // bubble around the camera (local coords): drops slide around it
   // instead of crossing the near plane as bars.
   const cx=camera.position.x-this.rain.position.x,
     cy=camera.position.y-this.rain.position.y,
     cz=camera.position.z-this.rain.position.z;
   for(let i=0;i<n*3;i+=3){arr[i+1]-=fall;arr[i]+=driftX;arr[i+2]+=driftZ;
     if(arr[i]>45)arr[i]-=90;if(arr[i+2]>45)arr[i+2]-=90;
     if(arr[i+1]<0){arr[i+1]=45;arr[i]=(Math.random()-.5)*90;arr[i+2]=(Math.random()-.5)*90;}
     const dx=arr[i]-cx,dy=arr[i+1]-cy,dz=arr[i+2]-cz,d2=dx*dx+dy*dy+dz*dz;
     if(d2<5.76){const d=Math.sqrt(d2)||.001,s=2.4/d;
       arr[i]=cx+dx*s;arr[i+1]=cy+dy*s;arr[i+2]=cz+dz*s;}}
   // Upload only the drawn drops: needsUpdate alone re-uploads the
   // full 1600-drop buffer even when quality/intensity draws ~500.
   a.clearUpdateRanges();a.addUpdateRange(0,n*3);a.needsUpdate=true;}}

 private shadowSizeApplied=0; private shadowDistApplied=-1;
 /** One shadow refresh on the next render (r10: after the budgeted
  *  streaming queue drains post-teleport, casters that flipped on
  *  after the teleport-frame shadow pass would otherwise cast nothing
  *  until the player crossed a shadow cell). */
 forceShadowRefresh(){
  // In rain the periodic freeze above owns the map; a forced pass
  // after stream drain would re-add the spike for a shadow nobody
  // can see. Teleports >110m still refresh via update()'s jump gate.
  if(this.preset==='rain'||this.preset==='rainNight')return;
  if(this.sun.castShadow){this.sun.shadow.needsUpdate=true;this.shadowAge=0;}}
 setShadow(size:number,dist:number){
  // r22: NaN/negative size/dist poisoned mapSize + shadow frustum.
  if(!Number.isFinite(size)||!Number.isFinite(dist)||size<=0||dist<=0)return;
  // r24: no ceiling — a garbage size (100000) went straight into
  // mapSize and the next shadow pass tried to allocate it. 4096 is
  // the cinematic preset, the largest shipped value.
  size=Math.min(4096,Math.max(128,Math.round(size)));
  // applyQuality() calls this on every preset/resize/menu transition:
  // forcing needsUpdate each time re-rendered the whole shadow pass even
  // when size/frustum were identical (a hitch on every Auto step).
  if(size===this.shadowSizeApplied&&dist===this.shadowDistApplied)return;
  const sizeChanged=size!==this.shadowSizeApplied;
  this.shadowSizeApplied=size;this.shadowDistApplied=dist;
  if(this.sun.shadow.mapSize.x!==size){this.sun.shadow.mapSize.set(size,size);
    // Free BOTH shadow RTs (mapPass exists under VSM; null under
    // PCF/PCFSoft today) and null them so the renderer reallocates
    // at the new size instead of sampling the disposed target.
    this.sun.shadow.map?.dispose();(this.sun.shadow as any).map=null;
    (this.sun.shadow as any).mapPass?.dispose?.();
    (this.sun.shadow as any).mapPass=null;}
  // Only a map-size change (realloc, empty map) forces an immediate shadow
  // pass. A distance-only change (Auto budgetTrim steps shadowDist every
  // trim) just updates the frustum below; the shadow matrix is only
  // recomputed on refresh, so the old map stays consistent until the next
  // scheduled refresh picks the new frustum up — no hitch per trim step.
  if(sizeChanged){this.sun.shadow.needsUpdate=true;this.shadowAge=0;this.shadowFocusX=1e9;}
  // Cap the frustum: at medium (1536px) a 220 m span was 14 cm/texel mush with
  // normalBias washing contact away. 84 m half-span keeps street shadows crisp;
  // beyond it fog + baked contact shadows carry the read.
  // Texel budget: half-span scales with map size so texel density is roughly
  // constant (~8cm) instead of medium 1536px stretching over the same 168m
  // as ultra 3072px. Distant shadows beyond the frustum are carried by fog +
  // baked contact shadows; near contact shadows stay crisp.
  const d=Math.min(dist,Math.max(30,size*.039)); // Low 640px: 30m half-span (~9.4cm texel), Medium 1024px: 40m (~7.8cm); tighter = sharper contact + fewer casters in frustum
  const c=this.sun.shadow.camera;
  c.left=-d;c.right=d;c.top=d;c.bottom=-d;c.near=55;c.far=360;c.updateProjectionMatrix();}
}
