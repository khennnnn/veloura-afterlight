import * as THREE from 'three';
import { assetUrl } from '../core/assetVersion';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
export type LightPreset='dawn'|'noon'|'sunset'|'night'|'rain'|'rainNight';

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
 private farMats:THREE.MeshBasicMaterial[]=[];
 private farGroup=new THREE.Group();
 private moonGlow:THREE.Sprite;
 private birds:THREE.Points; private birdGeo:THREE.BufferGeometry;
 private birdSeed:{r:number,h:number,ph:number,sp:number,cx:number,cz:number}[]=[];
 // CC0 sunset HDRI (Poly Haven qwantani_sunset_puresky 1K, self-hosted;
 // provenance in public/assets/city/provenance.json). Image-based light only:
 // the shader sky stays preset-tinted for dawn/noon/night/rain.
 hdriTex:THREE.Texture|null=null;

 constructor(){
  this.scene.fog=new THREE.Fog(0xa8a58e,250,920);
  this.skyMat=new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,fog:false,
   uniforms:{top:{value:new THREE.Color('#46648a')},mid:{value:new THREE.Color('#8d8b8e')},
     bot:{value:new THREE.Color('#dcbd94')},sunDir:{value:new THREE.Vector3(0,1,0)},
     sunTint:{value:new THREE.Color('#f0c084')}},
   vertexShader:`varying vec3 v;void main(){v=normalize(position);
     gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`uniform vec3 top;uniform vec3 mid;uniform vec3 bot;uniform vec3 sunDir;uniform vec3 sunTint;
     varying vec3 v;
     float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
     void main(){float h=clamp(v.y,-.08,1.);
       vec3 c=mix(bot,mid,smoothstep(-.02,.11,h));
       c=mix(c,top,smoothstep(.08,.58,h));
       float d=max(dot(normalize(v),normalize(sunDir)),0.);
       float az=max(dot(normalize(vec3(v.x,0.,v.z)),normalize(vec3(sunDir.x,0.,sunDir.z))),0.);
       c+=sunTint*pow(d,340.)*1.05;          // small, soft sun disc
       c+=sunTint*pow(d,42.)*.2;             // inner corona
       c+=sunTint*pow(d,9.)*.09;             // warm glow around the sun
       c+=sunTint*pow(az,2.6)*smoothstep(.34,-.02,h)*.22; // golden horizon band, sun side only
       float band=sin(v.x*7.0+v.z*3.0+h*46.0)*sin(v.z*9.0-h*30.0);
       c+=vec3(.92,.94,.96)*smoothstep(.55,.95,band)*smoothstep(.5,.14,h)*smoothstep(.015,.09,h)*.07; // thin high cloud streaks
       c=mix(c,c*vec3(.84,.94,1.18),smoothstep(.26,.85,h)*.55); // cooler zenith = warm/cool contrast
       c=mix(c,c*vec3(1.04,.99,.92),smoothstep(.16,-.02,h)*.45); // warm ground haze near horizon
       c=mix(c,bot,smoothstep(.055,-.08,v.y)*.8); // haze seam at horizon
       c+=(hash(gl_FragCoord.xy)-.5)*.012;   // dither against banding
       gl_FragColor=vec4(c,1.);
       #include <tonemapping_fragment>
       #include <colorspace_fragment>
       }`});
  this.sky=new THREE.Mesh(new THREE.SphereGeometry(820,16,10),this.skyMat);
  this.sky.renderOrder=-10;this.scene.add(this.sky);
  // Image-based light from a painted equirect sky: glass/metal/paint get real
  // reflections and PBR surfaces stop reading flat. Low intensity = restrained.
  {const cv=document.createElement('canvas');cv.width=384;cv.height=192;
   const c=cv.getContext('2d')!;c.scale(.75,.75); // paint in 512-space, store smaller
   const g=c.createLinearGradient(0,0,0,256);
   g.addColorStop(0,'#54708e');g.addColorStop(.42,'#9fb2bc');g.addColorStop(.55,'#d2c2a4');
   g.addColorStop(.62,'#7a7a68');g.addColorStop(1,'#3e443c');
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
   this.scene.environment=envTex;(this.scene as any).environmentIntensity=.42;
   new RGBELoader().load(assetUrl(`${import.meta.env.BASE_URL}assets/city/sky_sunset_1k.hdr`),
     tex=>{tex.mapping=THREE.EquirectangularReflectionMapping;this.hdriTex=tex;},
     undefined,()=>{/* canvas IBL fallback stays */});}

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
  this.scene.add(new THREE.AmbientLight(0xdfe8f0,.055)); // whisper of fill; sun/hemi carry contrast

  // Water: deep muted teal, fine sparkle, soft alpha at grazing view angles baked in.
  this.waterMat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,fog:false,
   uniforms:{t:{value:0},deep:{value:new THREE.Color('#1d4252')},
     shallow:{value:new THREE.Color('#57828c')},sun:{value:new THREE.Color('#d9b98e')},
     fogColor:{value:new THREE.Color('#a8a58e')}},
   vertexShader:`uniform float t;varying vec2 vUv;varying float vW;varying float vDist;varying vec3 vWp;
     void main(){vUv=uv;vec3 p=position;
       p.z+=sin(p.x*.07+t*1.15)*.1+cos(p.y*.055+t*.85)*.09;vW=p.z;
       vec4 wp=modelMatrix*vec4(p,1.);vWp=wp.xyz;
       vec4 mv=viewMatrix*wp;vDist=-mv.z;
       gl_Position=projectionMatrix*mv;}`,
   fragmentShader:`uniform float t;uniform vec3 deep;uniform vec3 shallow;uniform vec3 sun;uniform vec3 fogColor;
     varying vec2 vUv;varying float vW;varying float vDist;varying vec3 vWp;
     void main(){float w=sin(vWp.x*.9+t*1.7)*sin(vWp.z*.82-t*1.35);
       float w2=sin(vWp.x*.21-t*.8+vWp.z*.16);
       float band=sin(vWp.z*.34-t*1.05+sin(vWp.x*.05)*2.2); // travelling swell bands
       vec3 c=mix(deep,shallow,.26+.22*w+.14*w2+vW*.85+.1*band);
       // fresnel sky reflection: grazing view mirrors the warm sky, steep view
       // stays deep teal — the flat teal slab was a big 'kid' tell at the beach.
       vec3 vd=normalize(cameraPosition-vWp);
       float fres=pow(1.-max(vd.y,0.),2.4);
       c=mix(c,mix(shallow*1.12,sun,.3),fres*.4);
       float glit=smoothstep(.84,1.,sin(vWp.x*2.6+t*2.3)*sin(vWp.z*2.2-t*1.9));
       c+=sun*(smoothstep(.95,1.,w)*.18+glit*.26); // sunset glitter path, capped
       c+=vec3(.9,.93,.9)*smoothstep(.96,1.,band)*.13; // foam crest flecks
       float shore=min(vWp.x>290.?vWp.x-292.:1e3,vWp.z>186.?vWp.z-188.:1e3);
       float lap=.5+.5*sin(shore*1.15-t*1.5+sin(vWp.x*.14+vWp.z*.11)*2.0);
       float foam=(1.-smoothstep(0.,8.5,shore))*smoothstep(.32,.92,lap);
       c=mix(c,vec3(.88,.9,.86),foam*.55);            // lapping shore foam, animated
       c=mix(c,shallow*1.12,(1.-smoothstep(0.,26.,shore))*.35); // shallow shelf tint
       float f=smoothstep(250.,920.,vDist);c=mix(c,fogColor,f*.82);
       gl_FragColor=vec4(c,.93);
       #include <tonemapping_fragment>
       #include <colorspace_fragment>
       }`});
  this.water=new THREE.Mesh(new THREE.PlaneGeometry(640,940,8,11),this.waterMat);
  this.water.rotation.x=-Math.PI/2;this.water.position.set(612,.02,80);this.water.renderOrder=1;this.scene.add(this.water);
  const seaSouth=new THREE.Mesh(new THREE.PlaneGeometry(940,540,11,7),this.waterMat);
  seaSouth.rotation.x=-Math.PI/2;seaSouth.position.set(40,.015,458);seaSouth.renderOrder=1;this.scene.add(seaSouth);

  const starGeo=new THREE.BufferGeometry();const pos:number[]=[];
  for(let i=0;i<600;i++){const a=Math.random()*Math.PI*2,e=Math.random()*Math.PI*.48,r=740;
    pos.push(Math.cos(a)*Math.cos(e)*r,Math.sin(e)*r+26,Math.sin(a)*Math.cos(e)*r);}
  starGeo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  this.stars=new THREE.Points(starGeo,new THREE.PointsMaterial({color:0xe8eef4,size:1.5,
    sizeAttenuation:false,transparent:true,opacity:0,fog:false}));
  this.scene.add(this.stars);
  this.moon=new THREE.Mesh(new THREE.SphereGeometry(17,12,9),
    new THREE.MeshBasicMaterial({color:0xe9e2d2,fog:false}));
  this.scene.add(this.moon);
  this.moonGlow=new THREE.Sprite(new THREE.SpriteMaterial({
    map:Environment.glowTexture(),color:0xcfd8e4,transparent:true,opacity:.5,depthWrite:false,fog:false}));
  this.moonGlow.scale.set(150,150,1);this.scene.add(this.moonGlow);

  const rainPos=new Float32Array(1600*3);
  for(let i=0;i<1600;i++){rainPos[i*3]=(Math.random()-.5)*90;rainPos[i*3+1]=Math.random()*45;
    rainPos[i*3+2]=(Math.random()-.5)*90;}
  this.rainGeo=new THREE.BufferGeometry();
  this.rainGeo.setAttribute('position',new THREE.BufferAttribute(rainPos,3));
  this.rain=new THREE.Points(this.rainGeo,new THREE.PointsMaterial({color:0xaec6d4,size:.13,
    transparent:true,opacity:.55}));
  this.rain.visible=false;this.scene.add(this.rain);

  // Wet-look puddles: one InstancedMesh (1 draw call), only when raining/wet.
  const puddleMat=new THREE.MeshStandardMaterial({color:'#2f3f47',roughness:.07,metalness:0,
    transparent:true,opacity:.5,envMapIntensity:1.1});
  this.puddles=new THREE.InstancedMesh(new THREE.CircleGeometry(1,10),puddleMat,40);
  {const m4=new THREE.Matrix4(),q=new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI/2,0,0));
   for(let i=0;i<40;i++){const r=.55+Math.random()*1.25;
     m4.compose(new THREE.Vector3((Math.random()-.5)*360,.068,(Math.random()-.5)*360),q,
       new THREE.Vector3(r,r*.55,1));
     this.puddles.setMatrixAt(i,m4);}}
  this.puddles.visible=false;this.scene.add(this.puddles);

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
    const mesh=new THREE.Mesh(g,mat);mesh.renderOrder=-8;this.farGroup.add(mesh);};
  ridge(1260,128,112,1.7,ridgeFarMat);
  ridge(1120,86,88,2.9,ridgeMidMat);
  ridge(990,52,66,4.2,ridgeNearMat);
  { // far city: merged boxes in one geometry, hazed silhouette only
   const geos:THREE.BufferGeometry[]=[];
   for(let i=0;i<42;i++){const a=i/42*Math.PI*2+((i*31)%10)*.01,r=980+((i*41)%130);
     if(Math.sin(a)>.4&&Math.cos(a)>.2)continue;
     const h=10+((i*47)%24),g=new THREE.BoxGeometry(18+((i*29)%26),h,16);
     g.rotateY(a);g.translate(Math.cos(a)*r,h/2-8,Math.sin(a)*r);geos.push(g);}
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
      const v=.58+.42*t;cc[i*3]=v;cc[i*3+1]=v;cc[i*3+2]=v;}
    geo.setAttribute('color',new THREE.BufferAttribute(cc,3));}
   for(const g of geos)g.dispose();
   const city=new THREE.Mesh(geo,cityMat);city.renderOrder=-7;this.farGroup.add(city);}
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
    g.addColorStop(0,'rgba(255,255,255,.20)');g.addColorStop(.65,'rgba(255,255,255,.10)');
    g.addColorStop(1,'rgba(255,255,255,0)');c.fillStyle=g;
    c.beginPath();c.ellipse(x,y,r,r*.52,0,0,7);c.fill();}
  const base=c.createLinearGradient(0,44,0,96);
  base.addColorStop(0,'rgba(190,198,208,0)');base.addColorStop(1,'rgba(190,198,208,.13)');
  c.fillStyle=base;c.fillRect(0,44,256,52);
  const t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;return t;}

 private presetKey='';
 setTimeWeather(time:number,weather:string){this.time=time;this.weather=weather;
  const rain=weather.includes('mưa')||weather.includes('bão');
  const preset:LightPreset=rain&&(time>=18.6||time<5)?'rainNight'
   :rain?'rain' // grey overcast day, never bright noon
   :time>=5&&time<8?'dawn'
   :time>=8&&time<16?'noon'
   :time>=16&&time<18.6?'sunset' // 17:21 = bright golden hour
   :'night';
  const wet=rain||weather.includes('ướt');
  // Game calls this every fixed step (60/s): re-applying the preset each
  // time re-parsed ~20 colour strings and rebuilt the conf object per
  // step — pure GC/CPU churn in the frame loop. Only real changes apply.
  const key=preset+'|'+(rain?1:0)+'|'+(wet?1:0);
  if(key===this.presetKey)return;
  this.presetKey=key;
  this.applyPreset(preset);
  this.rain.visible=rain;
  this.puddles.visible=wet;}

 applyPreset(p:LightPreset){this.preset=p;
  const conf={
   dawn:{top:'#466a96',mid:'#9c8f7e',bot:'#f2cd9c',sun:'#ffd09a',sunI:4.0,hemiSky:'#b4cadd',hemiGnd:'#625a4c',hemi:.5,fog:'#b2a28a',fogNear:245,fogFar:880,cloud:'#eed9b8',farFar:'#a89e8c',farMid:'#86999c',farNear:'#68808e',city:'#5a6e7c',env:.38,cloudOp:.95},
   noon:{top:'#2c5a8e',mid:'#7a9cb4',bot:'#c2cfba',sun:'#fff1d8',sunI:4.15,hemiSky:'#b8d0e4',hemiGnd:'#5d6650',hemi:.55,fog:'#a4b4ac',fogNear:340,fogFar:1080,cloud:'#f6f7f2',farFar:'#aebcb2',farMid:'#90a6ac',farNear:'#6f8a96',city:'#5f7884',env:.42,cloudOp:.9},
   // Sunset contrast: stronger key sun, weaker hemisphere/IBL fill. The old
   // hemi .72 + env .52 washed every surface to the same value (flat/kid);
   // shaded sides now actually fall off and raking light models relief.
   sunset:{top:'#35587e',mid:'#8a9aa8',bot:'#e3bd8d',sun:'#eac49c',sunI:3.68,hemiSky:'#a8c2d6',hemiGnd:'#555046',hemi:.54,fog:'#948b78',fogNear:205,fogFar:880,cloud:'#eac9a2',farFar:'#a29a88',farMid:'#7d8f8c',farNear:'#5a6e6a',city:'#5d6e72',env:.38,cloudOp:.9}, // hemi/env up a touch: shaded facades were near-black against blown orange sun faces
   rain:{top:'#5d6d7a',mid:'#85929a',bot:'#a8a89c',sun:'#c8cdd0',sunI:1.55,hemiSky:'#93a5b0',hemiGnd:'#4c5044',hemi:.66,fog:'#929c98',fogNear:60,fogFar:380,cloud:'#78858e',farFar:'#8b979c',farMid:'#75868c',farNear:'#5f727c',city:'#54666e',env:.18,cloudOp:1.5},
   night:{top:'#0c1a2c',mid:'#203850',bot:'#38506a',sun:'#b4cce8',sunI:1.08,hemiSky:'#46637e',hemiGnd:'#2a332c',hemi:.63,fog:'#1e3246',fogNear:95,fogFar:540,cloud:'#42586e',farFar:'#364e64',farMid:'#2c4258',farNear:'#243a4e',city:'#203446',env:.18,cloudOp:.5},
   rainNight:{top:'#070f1a',mid:'#142634',bot:'#223a4c',sun:'#93b2cf',sunI:.6,hemiSky:'#2e4456',hemiGnd:'#1e2622',hemi:.38,fog:'#12222f',fogNear:55,fogFar:340,cloud:'#2e4254',farFar:'#263c50',farMid:'#1e3244',farNear:'#1a2c3e',city:'#162636',env:.06,cloudOp:.7}}[p];
  (this.skyMat.uniforms.top.value as THREE.Color).set(conf.top);
  (this.skyMat.uniforms.mid.value as THREE.Color).set(conf.mid);
  (this.skyMat.uniforms.bot.value as THREE.Color).set(conf.bot);
  (this.skyMat.uniforms.sunTint.value as THREE.Color).set(conf.sun);
  this.sun.color.set(conf.sun);this.sun.intensity=conf.sunI;
  this.hemi.color.set(conf.hemiSky);this.hemi.groundColor.set(conf.hemiGnd);
  this.hemi.intensity=conf.hemi;
  const fog=this.scene.fog as THREE.Fog;
  fog.color.set(conf.fog);fog.near=conf.fogNear;fog.far=conf.fogFar;
  (this.waterMat.uniforms.fogColor.value as THREE.Color).set(conf.fog);
  (this.waterMat.uniforms.sun.value as THREE.Color).set(conf.sun);
  this.cloudMats.forEach((m,i)=>{m.color.set(conf.cloud);m.opacity=(.22-i*.045)*conf.cloudOp;});
  (this.scene as any).environmentIntensity=conf.env;
  if(this.hdriTex&&this.scene.environment&&this.scene.environment!==this.hdriTex)
    this.scene.environment=this.hdriTex;
  this.farMats[0]?.color.set(conf.farFar);
  this.farMats[1]?.color.set(conf.farMid);
  this.farMats[2]?.color.set(conf.farNear);
  this.farMats[3]?.color.set(conf.city);
  const starOp=p==='night'?.9:p==='rainNight'?.22:0;
  (this.stars.material as THREE.PointsMaterial).opacity=starOp;this.stars.visible=starOp>0;
  const night=p==='night'||p==='rainNight';
  this.moon.visible=night;this.moonGlow.visible=night;
  if(this.birds)this.birds.visible=!night&&p!=='rain';}

 private tmpDir=new THREE.Vector3(); private tmpMoon=new THREE.Vector3(-280,320,-440);
 private shadowCell=''; private shadowAge=1;
 private shadowFocusX=1e9; private shadowFocusZ=1e9; private shadowPreset='';
 update(dt:number,focus:THREE.Vector3,camera:THREE.Camera,freezeShadow=false){
  this.waterMat.uniforms.t.value+=dt;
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
  if(!freezeShadow&&this.sun.castShadow&&(this.preset!==this.shadowPreset
    ||jumpDist>32||(this.shadowAge>=interval&&(cell!==this.shadowCell||jumped)))){ // fast driving must not re-render shadow every 14m
    this.shadowCell=cell;this.shadowAge=0;this.shadowPreset=this.preset;
    this.shadowFocusX=fx;this.shadowFocusZ=fz;
    this.sun.shadow.needsUpdate=true;}
  (this.skyMat.uniforms.sunDir.value as THREE.Vector3).copy(dir);
  this.sky.position.copy(camera.position);
  this.farGroup.position.set(camera.position.x,0,camera.position.z);
  this.stars.position.copy(camera.position);
  this.moon.position.copy(camera.position).add(this.tmpMoon);
  this.moonGlow.position.copy(this.moon.position);
  for(const cl of this.clouds){cl.s.position.x+=dt*cl.speed;
    if(cl.s.position.x-camera.position.x>760)cl.s.position.x-=1520;
    if(cl.s.position.x-camera.position.x<-760)cl.s.position.x+=1520;}
  if(this.birds.visible){const a=this.birdGeo.attributes.position as THREE.BufferAttribute;
   const arr=a.array as Float32Array,t=performance.now()*.001;
   for(let i=0;i<this.birdSeed.length;i++){const b=this.birdSeed[i],ang=b.ph+t*b.sp;
     arr[i*3]=b.cx+Math.cos(ang)*b.r;
     arr[i*3+1]=b.h+Math.sin(t*.5+b.ph*3)*2.4;
     arr[i*3+2]=b.cz+Math.sin(ang)*b.r;}
   a.needsUpdate=true;}
  if(this.rain.visible){this.rain.position.set(focus.x,0,focus.z);
   const a=this.rainGeo.attributes.position as THREE.BufferAttribute;
   const arr=a.array as Float32Array;
   for(let i=0;i<arr.length;i+=3){arr[i+1]-=dt*34;arr[i]+=dt*3;
     if(arr[i+1]<0){arr[i+1]=45;arr[i]=(Math.random()-.5)*90;arr[i+2]=(Math.random()-.5)*90;}}
   a.needsUpdate=true;}}

 private shadowSizeApplied=0; private shadowDistApplied=-1;
 setShadow(size:number,dist:number){
  // applyQuality() calls this on every preset/resize/menu transition:
  // forcing needsUpdate each time re-rendered the whole shadow pass even
  // when size/frustum were identical (a hitch on every Auto step).
  if(size===this.shadowSizeApplied&&dist===this.shadowDistApplied)return;
  const sizeChanged=size!==this.shadowSizeApplied;
  this.shadowSizeApplied=size;this.shadowDistApplied=dist;
  if(this.sun.shadow.mapSize.x!==size){this.sun.shadow.mapSize.set(size,size);
    this.sun.shadow.map?.dispose();(this.sun.shadow as any).map=null;}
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
