import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * VELOURA vehicles — procedural, adult-proportioned models.
 *
 * Construction strategy (performance + looks):
 *  - Bodies are side-profile extrusions with bevels (real silhouettes: hood,
 *    beltline, trunk, wheel-arch cut-outs) instead of stacked boxes.
 *  - Every static part is merged by material bucket, so a finished vehicle is
 *    ~10–20 draw calls. All geometry is indexed; rounded boxes are reserved
 *    for parts large enough for the rounding to read (small/thin parts are
 *    plain boxes) and segment counts are capped by part size.
 *  - Primitive, wheel, body-extrusion and merged bucket geometries are
 *    cached and shared between vehicles of a kind — paint included: the
 *    paint buckets carry no vertex colours, so colour lives only in the
 *    per-vehicle paint materials and a recolour is a retint, not a rebuild.
 *  - Paint is a clearcoat physical material, glass is dark tinted and
 *    reflective, trim is matte plastic, brightwork is real metal.
 */
/** One plate normalizer for garage/save/mesh: uppercase, [A-Z0-9-] only,
 *  max 10 chars (the plate input maxlength). '' when nothing usable. */
export const normalizePlate=(v:unknown)=>typeof v==='string'
  ?v.toUpperCase().replace(/[^A-Z0-9-]/g,'').replace(/^-+|-+$/g,'').slice(0,10):'';
export type VehicleKind='bicycle'|'motorbike'|'scooter'|'sportbike'|'dirtbike'|'sedan'|'hatchback'|'suv'|'pickup'|'sportscar'|'supercar'|'truck'|'delivery'|'boat';
export type VehicleSpec={kind:VehicleKind;name:string;price:number;maxSpeed:number;accel:number;brake:number;grip:number;steer:number;mass:number;wheels:number;seats:number;length:number;width:number;height:number;color:string;engine:number};
// r40 balance: no kind may be strictly dominated by a cheaper one on
// every driving stat (maxSpeed/accel/brake/grip/steer). Scooter (6.800)
// was beaten by the motorbike (4.200) on all but steer; it is now the
// city CVT: quicker launch, stronger brakes, tighter turn, lower top
// speed. SUV (62.000) lost every driving stat to the sedan (38.000);
// it now wins launch + grip (AWD traction) and still loses top speed,
// braking and turning radius to the lighter sedan. Prices/kinds are
// mirrored in life.ts THEFT_VEHICLE_PRICES — keep them in sync.
// r45: the same audit inside the 4-wheel class found the truck
// (47.000) beaten on ALL five stats by the cheaper delivery van
// (34.000) and hatchback (29.500), and the pickup (54.000) beaten on
// all five by the cheaper sedan — with no cargo mechanic by kind,
// both were strictly worse purchases. Truck is now the cab-over
// workhorse: tightest turn + air-brake bite in its class, still the
// slowest/weakest launch. Pickup wins grip (all-terrain tyres) and
// braking/turn against the SUV, still loses launch/top/grip to it;
// its turn also beats the sedan, and the delivery van's brakes now
// beat the hatchback that dominated it. Residual: the sedan still
// beats the truck on all five (spec-ladder pins hold truck brake/
// grip/steer below sedan/SUV) — truck value is the cargo box.
// Seats also matched the modelled cabins (rear bench = 5, van/truck
// cab = 3); the garage card printed "2 chỗ" for a 5-seat sedan.
export const VEHICLES:Record<VehicleKind,VehicleSpec>={
 bicycle:{kind:'bicycle',name:'Xe đạp Sông Lam',price:450,maxSpeed:9,accel:4.5,brake:8,grip:.72,steer:1.15,mass:.35,wheels:2,seats:1,length:1.8,width:.55,height:1.05,color:'#35707f',engine:.25},
 motorbike:{kind:'motorbike',name:'Xe máy số Vĩnh An 110',price:4200,maxSpeed:27,accel:10.5,brake:15,grip:.9,steer:1.05,mass:.55,wheels:2,seats:2,length:2.05,width:.72,height:1.18,color:'#7e332a',engine:.75},
 scooter:{kind:'scooter',name:'Xe tay ga Luma City',price:6800,maxSpeed:25,accel:11.4,brake:16.5,grip:.93,steer:1.16,mass:.6,wheels:2,seats:2,length:1.95,width:.74,height:1.22,color:'#b3aa99',engine:.78},
 sportbike:{kind:'sportbike',name:'Sportbike Hải Vân R',price:28500,maxSpeed:48,accel:19,brake:22,grip:1.02,steer:.88,mass:.62,wheels:2,seats:2,length:2.15,width:.78,height:1.2,color:'#274b66',engine:1.25},
 dirtbike:{kind:'dirtbike',name:'Xe địa hình Đèo Xanh',price:16400,maxSpeed:34,accel:14,brake:17,grip:.82,steer:1,mass:.58,wheels:2,seats:2,length:2.2,width:.8,height:1.35,color:'#55663c',engine:1},
 sedan:{kind:'sedan',name:'Sedan Ánh Dương S',price:38000,maxSpeed:42,accel:12.5,brake:19,grip:.94,steer:.78,mass:1.35,wheels:4,seats:5,length:4.65,width:1.85,height:1.45,color:'#2e4a63',engine:1},
 hatchback:{kind:'hatchback',name:'Hatchback Phố Nhỏ',price:29500,maxSpeed:36,accel:11,brake:18,grip:.92,steer:.88,mass:1.15,wheels:4,seats:5,length:4.05,width:1.78,height:1.5,color:'#b9832f',engine:.9},
 suv:{kind:'suv',name:'SUV Vịnh Lam X',price:62000,maxSpeed:41,accel:13.4,brake:18,grip:1,steer:.72,mass:1.8,wheels:4,seats:5,length:4.8,width:1.98,height:1.78,color:'#3d5247',engine:1.12},
 pickup:{kind:'pickup',name:'Pickup Đông Thành',price:54000,maxSpeed:38,accel:10.5,brake:18.5,grip:.93,steer:.8,mass:1.9,wheels:4,seats:5,length:5.15,width:1.95,height:1.82,color:'#7d838a',engine:1.1},
 sportscar:{kind:'sportscar',name:'Coupe Afterlight GT',price:118000,maxSpeed:58,accel:20,brake:26,grip:1.08,steer:.82,mass:1.3,wheels:4,seats:2,length:4.55,width:1.92,height:1.28,color:'#8e3b31',engine:1.45},
 supercar:{kind:'supercar',name:'Siêu xe Veloura One',price:260000,maxSpeed:72,accel:27,brake:32,grip:1.16,steer:.76,mass:1.25,wheels:4,seats:2,length:4.7,width:2.02,height:1.16,color:'#c49a3f',engine:1.8},
 truck:{kind:'truck',name:'Xe tải nhỏ An Bình',price:47000,maxSpeed:31,accel:7.5,brake:18.2,grip:.87,steer:.7,mass:2.5,wheels:4,seats:3,length:5.6,width:2.05,height:2.25,color:'#dcd7ca',engine:1.15},
 delivery:{kind:'delivery',name:'Xe giao hàng LUMA Van',price:34000,maxSpeed:34,accel:9,brake:18.5,grip:.84,steer:.66,mass:1.75,wheels:4,seats:3,length:4.9,width:1.95,height:2.05,color:'#25655f',engine:1},
 boat:{kind:'boat',name:'Thuyền máy Vịnh Lam',price:72000,maxSpeed:24,accel:7,brake:5,grip:.62,steer:.62,mass:1.6,wheels:0,seats:2,length:6.2,width:2.3,height:1.7,color:'#e3ded2',engine:1.1}};

// ------------------------------------------------------------------ palette
const C={
  plastic:'#22262a', plastic2:'#2e3338', rubber:'#17191b', trimGrey:'#3a4046',
  chrome:'#d7dde2', steel:'#9aa2a9', alu:'#b9bfc4', gunmetal:'#4a5057', darkMetal:'#33383e',
  amber:'#c97a1e', redLens:'#7c1712', clearLens:'#cfdde2',
  leather:'#2c2c30', leather2:'#3d3a36', fabric:'#454a4f', dash:'#23272b', carpet:'#1d2023',
  wood:'#8a6b4a', woodDark:'#6d5439', white:'#e9e6dd', cream:'#ddd6c6',
} as const;

// ------------------------------------------------------- shared geometry cache
const geoCache=new Map<string,THREE.BufferGeometry>();
function cachedGeo(key:string,make:()=>THREE.BufferGeometry):THREE.BufferGeometry{
  let g=geoCache.get(key); if(!g){g=make(); geoCache.set(key,g);} return g;
}
const r3=(n:number)=>Math.round(n*1000)/1000;
// RoundedBox is 108 tri even at 1 segment (300 at 2): reserve it for parts
// large/thick enough for the rounding to read; small or thin parts are boxes.
const RB=(w:number,h:number,d:number,r=.03)=>{
  // Rounding on a <5cm-thick part is sub-pixel past arm's length: plain box.
  if(r<=.012||Math.max(w,h,d)<.26||Math.min(w,h,d)<.05)return BX(w,h,d);
  return cachedGeo(`rb${r3(w)},${r3(h)},${r3(d)},${r3(r)}`,
    ()=>mergeVertices(new RoundedBoxGeometry(w,h,d,Math.min(w,h,d)>.34?2:1,Math.min(r,Math.min(w,h,d)/2-.001))));
};
const BX=(w:number,h:number,d:number)=>cachedGeo(`bx${r3(w)},${r3(h)},${r3(d)}`,()=>new THREE.BoxGeometry(w,h,d));
const CY=(rt:number,rb:number,h:number,seg=12,open=false)=>{
  const capped=Math.min(seg,Math.max(rt,rb)<.03?8:Math.max(rt,rb)<.065?10:Math.max(rt,rb)<.14?14:20);
  return cachedGeo(`cy${r3(rt)},${r3(rb)},${r3(h)},${capped},${open?1:0}`,
    ()=>new THREE.CylinderGeometry(rt,rb,h,capped,1,open));
};
const SP=(r:number)=>cachedGeo(`sp${r3(r)}`,
  ()=>new THREE.SphereGeometry(r,r<.055?10:r<.11?12:16,r<.055?7:r<.11?9:11));
/** Unit ellipsoid: scale = full width/height/depth. 12x9 with smooth normals
 *  reads identical to 16x11 at mirror/lens size for 40% fewer triangles. */
const ELL=()=>cachedGeo('ell',()=>new THREE.SphereGeometry(.5,12,9));
const TO=(r:number,t:number,arc=Math.PI*2,seg=20)=>{
  const capped=Math.min(seg,t<.02?18:24), radial=t<.016?4:6; // thin rings: 4-sided tube is enough
  return cachedGeo(`to${r3(r)},${r3(t)},${r3(arc)},${capped},${radial}`,
    ()=>new THREE.TorusGeometry(r,t,radial,capped,arc));
};
const CI=(r:number,seg=18,a0=0,a1=Math.PI*2)=>cachedGeo(`ci${r3(r)},${seg},${r3(a0)},${r3(a1)}`,
  ()=>new THREE.CircleGeometry(r,Math.min(seg,20),a0,a1));
const PL=(w:number,h:number)=>cachedGeo(`pl${r3(w)},${r3(h)}`,()=>new THREE.PlaneGeometry(w,h));

/** Side-profile extrusion: points are [z (forward +), y], extruded across X. */
function profileGeo(pts:[number,number][],width:number,bevel=.04,corner=.07,taperTop=0):THREE.BufferGeometry{
  const key=`pf${width}|${bevel}|${corner}|${taperTop}|${pts.flat().map(r3).join(',')}`;
  return cachedGeo(key,()=>{
    const shape=roundedShape(pts,corner);
    const depth=Math.max(.02,width-bevel*2);
    const g=mergeVertices(new THREE.ExtrudeGeometry(shape,{depth,bevelEnabled:true,bevelThickness:bevel,bevelSize:bevel*.9,bevelSegments:1,curveSegments:5}));
    g.rotateY(-Math.PI/2); // shape X (longitudinal) -> world Z, extrusion -> world X
    g.computeBoundingBox();
    const bb=g.boundingBox!; g.translate(-(bb.min.x+bb.max.x)/2,0,0);
    if(taperTop){ // tumblehome: greenhouse/roof narrower at the top than
      // at the belt — a uniform-width extrusion is the slab/box read.
      // Vertex reshape only, triangle count unchanged.
      const ys=pts.map(q=>q[1]),y0=Math.min(...ys),y1=Math.max(...ys);
      const pos=g.attributes.position;
      for(let i=0;i<pos.count;i++){const t=Math.max(0,Math.min(1,(pos.getY(i)-y0)/Math.max(.01,y1-y0)));
        pos.setX(i,pos.getX(i)*(1-taperTop*Math.pow(t,1.35)));}
      g.computeVertexNormals();
    }
    return g;
  });
}
/** Rounded-corner polygon shape in (x,y). */
function roundedShape(pts:[number,number][],corner:number):THREE.Shape{
  const s=new THREE.Shape(); const n=pts.length;
  for(let i=0;i<n;i++){
    const p=pts[i], prev=pts[(i+n-1)%n], next=pts[(i+1)%n];
    const d1=Math.hypot(p[0]-prev[0],p[1]-prev[1]), d2=Math.hypot(next[0]-p[0],next[1]-p[1]);
    const r=Math.min(corner,d1/2,d2/2);
    const a:[number,number]=[p[0]+(prev[0]-p[0])/d1*r, p[1]+(prev[1]-p[1])/d1*r];
    const b:[number,number]=[p[0]+(next[0]-p[0])/d2*r, p[1]+(next[1]-p[1])/d2*r];
    if(i===0)s.moveTo(a[0],a[1]); else s.lineTo(a[0],a[1]);
    s.quadraticCurveTo(p[0],p[1],b[0],b[1]);
  }
  s.closePath(); return s;
}
/** Flat side panel (glass, decals) from [z,y] points, facing ±X. */
function sidePanelGeo(pts:[number,number][],side:number,corner=.03,slant=0):THREE.BufferGeometry{
  const key=`spn${side}|${corner}|${slant}|${pts.flat().map(r3).join(',')}`;
  return cachedGeo(key,()=>{
    const mapped=pts.map(([z,y]):[number,number]=>[side>0?-z:z,y]);
    const g=mergeVertices(new THREE.ShapeGeometry(roundedShape(mapped,corner),4));
    g.rotateY(side>0?Math.PI/2:-Math.PI/2);
    if(slant){const ys=pts.map(q=>q[1]),y0=Math.min(...ys),y1=Math.max(...ys);
      const pos=g.attributes.position;
      for(let i=0;i<pos.count;i++){const t=Math.max(0,Math.min(1,(pos.getY(i)-y0)/Math.max(.01,y1-y0)));
        pos.setX(i,pos.getX(i)-side*slant*Math.pow(t,1.35));}
      g.computeVertexNormals();}
    return g;
  });
}


/**
 * Lofted body volume: superellipse cross-sections swept along Z.
 * Section = [z, centreY, halfWidth, halfHeight, exponent?]
 * exponent <1 = boxier (seat, tail), 1 = ellipse (tank, cowl). This is what
 * gives panels real taper/crown instead of a uniform-width extruded slab.
 */
function loftGeo(sections:[number,number,number,number,number?][],radial=16):THREE.BufferGeometry{
  const key=`loft${radial}|${sections.flat().map(v=>r3(v??0)).join(',')}`;
  return cachedGeo(key,()=>{
    const pos:number[]=[],uv:number[]=[],idx:number[]=[];
    sections.forEach(([z,cy,hw,hh,e=.78],si)=>{
      for(let i=0;i<=radial;i++){
        const t=i/radial*Math.PI*2,c=Math.cos(t),sn=Math.sin(t);
        pos.push(hw*Math.sign(c)*Math.abs(c)**e,cy+hh*Math.sign(sn)*Math.abs(sn)**e,z);
        uv.push(i/radial,si/(sections.length-1));
      }
    });
    const ring=radial+1;
    for(let si=0;si<sections.length-1;si++)for(let i=0;i<radial;i++){
      const a=si*ring+i,b=a+ring; idx.push(a,b,a+1,b,b+1,a+1);
    }
    // end caps as fans to a centre point pulled slightly outward (domed ends)
    const cap=(si:number,dir:number)=>{
      const [z,cy]=sections[si]; const ci=pos.length/3;
      pos.push(0,cy,z+dir*.035); uv.push(.5,si/(sections.length-1));
      for(let i=0;i<radial;i++){const a=si*ring+i; if(dir>0)idx.push(ci,a,a+1); else idx.push(ci,a+1,a);}
    };
    cap(0,sections[0][0]>sections[1][0]?1:-1);
    cap(sections.length-1,sections[sections.length-1][0]>sections[sections.length-2][0]?1:-1);
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  });
}
/**
 * Curved mudguard shell centred on the wheel axle (origin), crowned across
 * its width with real thickness and rolled edges. Angles in radians from
 * vertical, positive toward the front (+Z).
 */
function fenderGeo(r:number,width:number,a0:number,a1:number,crown=.018):THREE.BufferGeometry{
  const key=`fnd${r3(r)},${r3(width)},${r3(a0)},${r3(a1)},${r3(crown)}`;
  return cachedGeo(key,()=>{
    const NA=14,NX=6,pos:number[]=[],uv:number[]=[],idx:number[]=[];
    const surf=(rad:number,flip:boolean)=>{
      const base=pos.length/3;
      for(let i=0;i<=NA;i++){
        const a=a0+(a1-a0)*i/NA;
        for(let j=0;j<=NX;j++){
          const fx=j/NX*2-1, rr=rad+crown*(1-fx*fx);
          pos.push(fx*width/2,Math.cos(a)*rr,Math.sin(a)*rr); uv.push(j/NX,i/NA);
        }
      }
      for(let i=0;i<NA;i++)for(let j=0;j<NX;j++){
        const a=base+i*(NX+1)+j,b=a+NX+1;
        if(flip)idx.push(a,a+1,b,b,a+1,b+1); else idx.push(a,b,a+1,b,b+1,a+1);
      }
      return base;
    };
    const top=surf(r,false), bot=surf(r-.02,true);
    // stitch the four edges (sides + both ends)
    for(let i=0;i<NA;i++){ // side walls
      const t0=top+i*(NX+1),b0=bot+i*(NX+1),t1=t0+NX+1,b1=b0+NX+1;
      idx.push(t0,b0,t1,b0,b1,t1);
      idx.push(t0+NX,t1+NX,b0+NX,b0+NX,t1+NX,b1+NX);
    }
    for(let j=0;j<NX;j++){ // end walls
      idx.push(top+j,top+j+1,bot+j,bot+j,top+j+1,bot+j+1);
      const t=top+NA*(NX+1)+j,b=bot+NA*(NX+1)+j;
      idx.push(t,b,t+1,b,b+1,t+1);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  });
}
/** Lathed part along Z (mufflers, reservoirs): profile = [radius, axialZ]. */
function latheGeo(profile:[number,number][],seg=20):THREE.BufferGeometry{
  const key=`lat${seg}|${profile.flat().map(r3).join(',')}`;
  return cachedGeo(key,()=>{
    const g=new THREE.LatheGeometry(profile.map(([r,z])=>new THREE.Vector2(Math.max(.001,r),z)),seg);
    g.rotateX(Math.PI/2); // lathe axis Y -> Z
    return g;
  });
}
/** Tapered cast wheel spoke: radial +Y, thickness across Z (rotate to axle). */
function spokeGeo(len:number,wHub:number,wRim:number,thick:number):THREE.BufferGeometry{
  const key=`spk${r3(len)},${r3(wHub)},${r3(wRim)},${r3(thick)}`;
  return cachedGeo(key,()=>{
    const sh=new THREE.Shape();
    sh.moveTo(-wHub/2,-.02); sh.quadraticCurveTo(-wHub/2,len*.45,-wRim/2,len);
    sh.lineTo(wRim/2,len); sh.quadraticCurveTo(wHub/2,len*.45,wHub/2,-.02); sh.closePath();
    const g=mergeVertices(new THREE.ExtrudeGeometry(sh,{depth:thick,bevelEnabled:true,
      bevelThickness:.008,bevelSize:.008,bevelSegments:1,curveSegments:4}));
    g.translate(0,0,-thick/2);
    return g;
  });
}

// ------------------------------------------------------------- part collector
type Bucket='paint'|'paintDark'|'plastic'|'metal'|'glass'|'interior'|'lensHead'|'lensBrake'|'lensAmberL'|'lensAmberR'|'lensReverse'|'lensNav'|'tire'|'rim';
const VERTEX_COLOR_BUCKETS=new Set<Bucket>(['plastic','metal','interior','tire','rim']);
const bucketGeoCache=new Map<string,Partial<Record<Bucket,THREE.BufferGeometry>>>();
const plateMatCache=new Map<string,THREE.Material>();
const _m=new THREE.Matrix4(), _q=new THREE.Quaternion(), _e=new THREE.Euler(),
      _p=new THREE.Vector3(), _s=new THREE.Vector3(), _col=new THREE.Color();

/** Collects transformed parts per material, then merges each bucket to 1 mesh. */
class Parts{
  private buckets=new Map<Bucket,THREE.BufferGeometry[]>();
  /** skip = merged geometry already cached: don't even collect the parts. */
  constructor(private skip=false){}
  private skipped(_bucket:Bucket){return this.skip;}
  add(bucket:Bucket,geo:THREE.BufferGeometry,x=0,y=0,z=0,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1,color?:string){
    if(this.skipped(bucket))return this;
    const g=geo.clone(); // all source geometries are indexed: merged result stays indexed (~1/3 the vertices)
    if(VERTEX_COLOR_BUCKETS.has(bucket)){
      _col.set(color??'#ffffff');
      const count=g.attributes.position.count, arr=new Float32Array(count*3);
      for(let i=0;i<count;i++){arr[i*3]=_col.r;arr[i*3+1]=_col.g;arr[i*3+2]=_col.b;}
      g.setAttribute('color',new THREE.BufferAttribute(arr,3));
    }
    _e.set(rx,ry,rz); _q.setFromEuler(_e); _p.set(x,y,z); _s.set(sx,sy,sz);
    _m.compose(_p,_q,_s); g.applyMatrix4(_m);
    const list=this.buckets.get(bucket); if(list)list.push(g); else this.buckets.set(bucket,[g]);
    return this;
  }
  /** Cylinder strut between two points (fork legs, frame tubes, rails…). */
  tube(bucket:Bucket,a:[number,number,number],b:[number,number,number],r:number,color?:string,seg=7){
    if(this.skipped(bucket))return this;
    const va=new THREE.Vector3(...a), vb=new THREE.Vector3(...b);
    const dir=vb.clone().sub(va), len=dir.length();
    const g=CY(r,r,len,seg).clone();
    if(VERTEX_COLOR_BUCKETS.has(bucket)){
      _col.set(color??'#ffffff');
      const count=g.attributes.position.count, arr=new Float32Array(count*3);
      for(let i=0;i<count;i++){arr[i*3]=_col.r;arr[i*3+1]=_col.g;arr[i*3+2]=_col.b;}
      g.setAttribute('color',new THREE.BufferAttribute(arr,3));
    }
    _q.setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize());
    _m.compose(va.add(vb).multiplyScalar(.5),_q,_s.set(1,1,1));
    g.applyMatrix4(_m);
    const list=this.buckets.get(bucket); if(list)list.push(g); else this.buckets.set(bucket,[g]);
    return this;
  }
  /** Smooth tube along a curve (exhaust headers, handlebars, grab rails…). */
  curve(bucket:Bucket,pts:[number,number,number][],r:number,color?:string,seg=14){
    if(this.skipped(bucket))return this;
    const curve=new THREE.CatmullRomCurve3(pts.map(p=>new THREE.Vector3(...p)));
    const geo=new THREE.TubeGeometry(curve,seg,r,6,false);
    return this.add(bucket,geo,0,0,0,0,0,0,1,1,1,color);
  }
  build(parent:THREE.Group,mats:Record<Bucket,THREE.Material>,owned:THREE.BufferGeometry[],cacheKey?:string,castDetail=true):Map<Bucket,THREE.Mesh>{
    const out=new Map<Bucket,THREE.Mesh>();
    // Every bucket — paint included — is identical for every vehicle of a
    // kind (paint has no vertex colours; the tint is material-only), so
    // merged geometry is built once and shared (menu fleet, respawns).
    // The old per-colour paint cache stored up to 64 duplicate copies of
    // the same shell and made each new colour re-merge it (~3.6ms sedan).
    const cached=cacheKey?bucketGeoCache.get(cacheKey):undefined;
    const store:Partial<Record<Bucket,THREE.BufferGeometry>>=cached??{};
    // buckets whose parts were skipped at collection time still need meshes
    const buckets=new Set<Bucket>(this.buckets.keys());
    if(cached)for(const b of Object.keys(cached)as Bucket[])buckets.add(b);
    for(const bucket of buckets){
      const list=this.buckets.get(bucket)??[];
      const shareable=!!cacheKey;
      let merged=shareable?store[bucket]:undefined;
      if(!merged){
        merged=list.length===1?list[0]:mergeGeometries(list,false)??undefined;
        if(shareable&&merged)store[bucket]=merged;
      }
      list.forEach(g=>{if(g!==merged)g.dispose();});
      if(!merged)continue;
      if(!shareable)owned.push(merged);
      const mesh=new THREE.Mesh(merged,mats[bucket]);
      // Interior/lens/glass casters only cost shadow-map draws (and acne).
      // On cars the paint shell + tyres already carry the shadow silhouette;
      // plastic/metal trim casting was 2 extra shadow draws + ~10k tri per car
      // for a sub-texel difference (the contact blob grounds it). Bikes keep
      // detail casters: their frame/engine IS the silhouette.
      mesh.castShadow=bucket==='paint'||bucket==='paintDark'||bucket==='tire'
        ||(castDetail&&(bucket==='plastic'||bucket==='metal'));
      mesh.receiveShadow=bucket==='paint'||bucket==='paintDark'||bucket==='plastic'||bucket==='interior';
      parent.add(mesh); out.set(bucket,mesh);
    }
    if(cacheKey&&!cached)bucketGeoCache.set(cacheKey,store);
    this.buckets.clear();
    return out;
  }
}

// ------------------------------------------------------------------ materials
let noiseTex:THREE.Texture|null|undefined;
function wearTexture():THREE.Texture|null{
  if(noiseTex!==undefined)return noiseTex;
  if(typeof document==='undefined'){noiseTex=null;return null;}
  const cv=document.createElement('canvas'); cv.width=cv.height=256;
  const c=cv.getContext('2d')!; c.fillStyle='#e8e8e8'; c.fillRect(0,0,256,256);
  // light road grime / micro-scratches so paint & plastic are not showroom-flat
  for(let i=0;i<2600;i++){
    const v=205+Math.random()*50|0;
    c.fillStyle=`rgb(${v},${v},${v})`;
    c.fillRect(Math.random()*256,Math.random()*256,1+Math.random()*3,1+Math.random()*2);
  }
  for(let i=0;i<70;i++){
    c.strokeStyle=`rgba(190,190,190,${.12+Math.random()*.2})`; c.lineWidth=1;
    const x=Math.random()*256,y=Math.random()*256;
    c.beginPath(); c.moveTo(x,y); c.lineTo(x+(Math.random()-.5)*46,y+(Math.random()-.5)*10); c.stroke();
  }
  noiseTex=new THREE.CanvasTexture(cv);
  noiseTex.wrapS=noiseTex.wrapT=THREE.RepeatWrapping; noiseTex.repeat.set(3,3);
  return noiseTex;
}
function muted(hex:string):THREE.Color{
  const c=new THREE.Color(hex), grey=new THREE.Color('#6b6f72');
  const lum=.2126*c.r+.7152*c.g+.0722*c.b;
  return c.lerp(grey,lum>.62?.3:.13).multiplyScalar(lum>.62?.9:.97); // slightly desaturated street paint, still saturated enough to read as lacquer
}
let sharedMats:Pick<Record<Bucket,THREE.Material>,'plastic'|'metal'|'glass'|'interior'|'tire'|'rim'>|null=null;
function makeMaterials(color:string,own:THREE.Material[]):Record<Bucket,THREE.Material>{
  const wear=wearTexture()??undefined;
  const paintCol=muted(color);
  const M=<T extends THREE.Material>(m:T)=>{own.push(m);return m;};
  if(!sharedMats)sharedMats={ // identical for the whole fleet: build once, never disposed per vehicle
    plastic:new THREE.MeshStandardMaterial({vertexColors:true,roughness:.68,metalness:.04,...(wear?{roughnessMap:wear}:{}),envMapIntensity:.55}),
    metal:new THREE.MeshStandardMaterial({vertexColors:true,roughness:.3,metalness:.72,envMapIntensity:1.3}),
    glass:new THREE.MeshPhysicalMaterial({color:'#0b141b',roughness:.07,metalness:.05,transparent:true,opacity:.9,
      clearcoat:.85,clearcoatRoughness:.08,envMapIntensity:1.05,side:THREE.DoubleSide}),
    interior:new THREE.MeshStandardMaterial({vertexColors:true,roughness:.86,metalness:.02,...(wear?{roughnessMap:wear}:{}),envMapIntensity:.38}),
    tire:new THREE.MeshStandardMaterial({vertexColors:true,roughness:.9,metalness:0,...(wear?{roughnessMap:wear}:{}),envMapIntensity:.32}),
    rim:new THREE.MeshStandardMaterial({vertexColors:true,roughness:.42,metalness:.6,envMapIntensity:.9}),
  };
  return {
    ...sharedMats,
    paint:M(new THREE.MeshPhysicalMaterial({color:paintCol,roughness:.54,metalness:.03,
      clearcoat:.18,clearcoatRoughness:.55,...(wear?{roughnessMap:wear}:{}),envMapIntensity:.22})), // r7: roof/trunk/hood tops still pale vs flanks; peak specular cut, not colour
    paintDark:M(new THREE.MeshPhysicalMaterial({color:paintCol.clone().multiplyScalar(.55),roughness:.44,metalness:.05,
      clearcoat:.22,clearcoatRoughness:.5,...(wear?{roughnessMap:wear}:{}),envMapIntensity:.32})),
    // emissive intensity is mutated per vehicle in updateVisual: keep private
    lensHead:M(new THREE.MeshStandardMaterial({color:'#8fa5ad',roughness:.12,metalness:.2,emissive:'#ffe2ae',emissiveIntensity:.08,envMapIntensity:1.1})),
    lensBrake:M(new THREE.MeshStandardMaterial({color:'#3d0d0a',roughness:.3,metalness:.1,emissive:'#d81f14',emissiveIntensity:.06,envMapIntensity:.55})), // r7 deep red, not candy
    // r34 indicators split L/R + reverse lamps split from lensHead: the
    // shared amber material glowed both sides at .45 forever and reverse
    // lamps were indistinguishable from headlamps. Per-vehicle materials
    // (emissive mutated in updateVisual); draw offset in build() below.
    lensAmberL:M(new THREE.MeshStandardMaterial({color:C.amber,roughness:.25,metalness:.15,emissive:'#ff8c1a',emissiveIntensity:.16})),
    lensAmberR:M(new THREE.MeshStandardMaterial({color:C.amber,roughness:.25,metalness:.15,emissive:'#ff8c1a',emissiveIntensity:.16})),
    lensReverse:M(new THREE.MeshStandardMaterial({color:'#cfd8da',roughness:.2,metalness:.1,emissive:'#f4fbff',emissiveIntensity:.05,envMapIntensity:.8})),
    // r37 starboard nav lamp (boat only; replaces the lensAmberR bucket
    // there, so boat draw is unchanged). Port reuses lensBrake red.
    lensNav:M(new THREE.MeshStandardMaterial({color:'#0d3d24',roughness:.25,metalness:.1,emissive:'#18e07a',emissiveIntensity:.12})),
  };
}

// --------------------------------------------------------------------- wheels
type WheelStyle='car'|'sport'|'offroad'|'bike'|'spoke';
const wheelGeoCache=new Map<string,{tire:THREE.BufferGeometry;rim:THREE.BufferGeometry;rimLow:THREE.BufferGeometry}>();
const dummyMats=makeMaterials('#888888',[]);
function wheelGeometries(r:number,w:number,style:WheelStyle,disc:boolean,rimColor:string){
  const key=`${r3(r)}|${r3(w)}|${style}|${disc?1:0}|${rimColor}`;
  const hit=wheelGeoCache.get(key); if(hit)return hit;
  const p=new Parts();
  const bike=style==='bike'||style==='spoke';
  const rimR=r*(bike?.64:.6);
  // tyre carcass: lathed profile, bulged sidewalls, rounded shoulders, flat tread
  const prof:[number,number][]=[[rimR,-w*.3],[r*.74,-w*.46],[r*.87,-w*.52],[r*.955,-w*.48],
    [r*.992,-w*.34],[r,-w*.16],[r,w*.16],[r*.992,w*.34],[r*.955,w*.48],[r*.87,w*.52],[r*.74,w*.46],[rimR,w*.3]];
  const tyreGeo=new THREE.LatheGeometry(prof.map(([a,b])=>new THREE.Vector2(a,b)),style==='spoke'?24:30);
  tyreGeo.rotateZ(Math.PI/2);
  p.add('tire',tyreGeo,0,0,0,0,0,0,1,1,1,'#191b1d');
  // tread: chevron pairs with a centre groove (knobs off-road), merged in.
  // Blocks are longer/fewer than a real tyre's pitch — at gameplay distance
  // the chevron rhythm reads the same; sipe slits were sub-pixel and are gone.
  const knobby=style==='offroad';
  const blocks=style==='spoke'?0:knobby?16:Math.round(r*60); // r9: pitch +7%, funds arch/mirror fixes
  // Block centres sunk so the yawed block corners top out AT the carcass
  // radius: at r-.004 the chevron corners reached r+5mm and the 3cm knobs
  // r+11mm, so every tyre sat visibly sunk into the road at close range.
  const blockR=r-(knobby?.016:.009);
  for(let i=0;i<blocks;i++){
    const a=i/blocks*Math.PI*2, y=Math.cos(a)*blockR, z=Math.sin(a)*blockR;
    if(knobby){
      for(const dx of[-w*.32,0,w*.32])
        p.add('tire',BX(w*.26,.03,r*.26),dx,y,z,a,(i%2?.34:-.34),0,1,1,1,'#222426');
    }else{
      for(const sd of[-1,1])
        p.add('tire',BX(w*.38,.01,r*.21),sd*w*.22,y,z,a,sd*.42,0,1,1,1,'#212325');
    }
  }
  // sidewall detail: raised ring + bead protector (the third ring never read)
  for(const sd of[-1,1]){
    p.add('tire',TO(r*.82,.008,Math.PI*2,26),sd*w*.5,0,0,0,Math.PI/2,0,1,1,1,'#282a2d');
    p.add('tire',TO(rimR+.018,.011,Math.PI*2,24),sd*w*.4,0,0,0,Math.PI/2,0,1,1,1,'#1e2022');
  }
  // rim barrel (dark inside) + polished outer lip + inner lip
  p.add('rim',CY(rimR,rimR,w*.78,26,true),0,0,0,0,0,Math.PI/2,1,1,1,'#33383e');
  p.add('rim',TO(rimR-.004,bike?.013:.019,Math.PI*2,32),w*.39,0,0,0,Math.PI/2,0,1,1,1,rimColor);
  p.add('rim',TO(rimR-.004,.012,Math.PI*2,28),-w*.39,0,0,0,Math.PI/2,0,1,1,1,'#454b52');
  // valve stem
  p.tube('rim',[w*.3,rimR*.92,0],[w*.36,rimR*1.02,0],.007,C.rubber,6);
  if(style==='spoke'){
    p.add('rim',CY(.03,.03,w*1.6,14),0,0,0,0,0,Math.PI/2,1,1,1,rimColor);
    for(const sd of[-1,1])p.add('rim',CY(.052,.052,.012,18),sd*w*.62,0,0,0,0,Math.PI/2,1,1,1,rimColor);
    for(let i=0;i<20;i++){
      const a=i/20*Math.PI*2, flange=(i%2?1:-1)*w*.6;
      p.tube('rim',[flange,Math.cos(a+.55)*.045,Math.sin(a+.55)*.045],
        [(i%2?1:-1)*w*.18,Math.cos(a)*rimR,Math.sin(a)*rimR],.0024,C.steel,4);
    }
  }else{
    // cast spokes: tapered extrusions, twin-split (car/bike) or single (sport)
    const spokes=style==='sport'?5:knobby?6:5, twin=style==='car'||style==='bike';
    const thick=w*(bike?.34:.3);
    for(let i=0;i<spokes;i++){
      const a=i/spokes*Math.PI*2;
      for(const off of twin?[-.145,.145]:[0]){
        p.add('rim',spokeGeo(rimR*.97,bike?.052:.085,bike?.034:.05,thick),
          w*.17,0,0,a+off,Math.PI/2,0,1,1,1,rimColor);
      }
    }
    const hubR=Math.max(.042,rimR*.3);
    p.add('rim',CY(hubR,hubR,w*.6,20),w*.1,0,0,0,0,Math.PI/2,1,1,1,rimColor);
    p.add('rim',CY(hubR*.62,hubR*.62,.022,18),w*.42,0,0,0,0,Math.PI/2,1,1,1,C.gunmetal);
    p.add('rim',CY(hubR*.3,hubR*.3,.026,14),w*.435,0,0,0,0,Math.PI/2,1,1,1,C.chrome);
    if(style!=='bike')for(let i=0;i<5;i++){ // lug nuts
      const a=i/5*Math.PI*2+.3;
      p.add('rim',CY(.0135,.0135,.028,6),w*.42,Math.cos(a)*hubR*.72,Math.sin(a)*hubR*.72,0,0,Math.PI/2,1,1,1,C.darkMetal);
    }else{ // axle nut + cotter detail
      p.add('rim',CY(.026,.026,.03,6),w*.44,0,0,0,0,Math.PI/2,1,1,1,C.steel);
      p.add('rim',CY(.026,.026,.03,6),-w*.44,0,0,0,0,Math.PI/2,1,1,1,C.steel);
    }
    if(knobby)for(let i=0;i<10;i++){ // beadlock ring bolts
      const a=i/10*Math.PI*2;
      p.add('rim',CY(.011,.011,.022,6),w*.43,Math.cos(a)*(rimR-.022),Math.sin(a)*(rimR-.022),0,0,Math.PI/2,1,1,1,C.steel);
    }
  }
  if(disc){
    const discR=rimR*(bike?.88:.84), dx=bike?-w*.66:w*.0;
    p.add('rim',CY(discR,discR,.02,30),dx,0,0,0,0,Math.PI/2,1,1,1,'#aeb5bb');
    p.add('rim',TO(discR*.86,.007,Math.PI*2,30),dx+(bike?-.012:w*.012),0,0,0,Math.PI/2,0,1,1,1,'#7d848b'); // swept ring
    p.add('rim',CY(discR*.44,discR*.44,.032,20),dx,0,0,0,0,Math.PI/2,1,1,1,C.gunmetal); // carrier
    // carrier buttons + drilled holes sat behind the spokes: sub-pixel past 2m, removed
    // caliper straddling the disc behind the axle, with pad pins
    const calX=bike?dx:w*.05;
    p.add('rim',RB(.075,discR*.66,discR*.42,.022),calX,discR*.16,-discR*.74,.5,0,0,1,1,1,'#7e2d24');
    p.add('rim',RB(.082,discR*.4,discR*.2,.018),calX,discR*.3,-discR*.8,.5,0,0,1,1,1,'#93392b');
    for(const dy of[-.12,.12])p.add('rim',CY(.009,.009,.09,8),calX,discR*(.16+dy),-discR*.74,0,0,Math.PI/2,1,1,1,C.steel);
  }
  const holder=new THREE.Group(), sink:THREE.BufferGeometry[]=[];
  const built=p.build(holder,dummyMats,sink);
  // Far rim LOD: a dark disc + hub (~90 tri vs ~1.7k). Past ~30m a 0.68m wheel
  // is ~13px — spokes/disc detail is gone, only the dark wheel centre reads.
  const low=new Parts();
  low.add('rim',CY(rimR*.97,rimR*.97,w*.44,18),w*.08,0,0,0,0,Math.PI/2,1,1,1,'#2c3136');
  low.add('rim',CY(rimR*.34,rimR*.34,w*.56,12),w*.1,0,0,0,0,Math.PI/2,1,1,1,rimColor);
  const lowBuilt=low.build(new THREE.Group(),dummyMats,[]);
  const out={tire:built.get('tire')!.geometry,rim:built.get('rim')!.geometry,
    rimLow:lowBuilt.get('rim')!.geometry};
  wheelGeoCache.set(key,out);
  return out;
}


// -------------------------------------------------------------------- vehicle
export class Vehicle {
  group=new THREE.Group(); spec:VehicleSpec; wheels:THREE.Mesh[]=[]; frontWheels:THREE.Group[]=[];
  brakeLights:THREE.Mesh[]=[]; headlights:THREE.SpotLight[]=[];
  speed=0; steer=0; gear=1; rpm=.18; color:string; plate='VD-2026';
  indicator=0; reversing=false; // r34: -1 right / +1 left blinking, reverse lamps lit
  floorY?:number; // physics floor (step-up ref); group.position.y is smoothed visual + bounce
  upgrades={engine:0,brake:0,tire:0,suspension:0}; wheelStyle=0;
  private body=new THREE.Group();
  private mats!:Record<Bucket,THREE.Material>;
  private ownMats:THREE.Material[]=[]; private ownGeos:THREE.BufferGeometry[]=[]; private ownTex:THREE.Texture[]=[];
  private wheelRadius=.34; private prevSpeed=0; private clock=0;
  // Distance LOD (hooked on a paint mesh's onBeforeRender, like Character):
  // interior + plates hide past ~17m (through tinted glass they are unreadable
  // there anyway), rims swap to a dark disc past ~30m. Silhouette never changes.
  private detailMeshes:THREE.Mesh[]=[]; private plateMeshes:THREE.Mesh[]=[];
  // Steering wheel on its own pivot (was merged into the static
  // interior bucket: front wheels turned at full lock while the
  // wheel visible through the glass never moved). +1 detail-tier
  // draw, offset by merging the two plate frames into one mesh;
  // same triangles, hidden past ~17 m.
  private steerWheel:THREE.Group|null=null;
  private static steerWheelAxis=new THREE.Vector3(0,Math.sin(1.15),Math.cos(1.15));
  private rimPairs:{hi:THREE.Mesh;lo:THREE.Mesh}[]=[];
  private detailOn=true; private rimFar=false;
  // Caster tiers (bench: shadow pass drew MORE than the colour pass;
  // a sedan's 4 tyre casters alone were 57% of its shadow triangles and
  // a motorbike's plastic/metal detail casters 61%): near = every caster,
  // mid (>~18m camera, r5: tread/sidewall detail is sub-texel in a
  // 640px/30m-half-span Low shadow map long before 30m, and the paint
  // shell + contact blob already carry the grounding read) = paint
  // shell only, far (>~58m, past Low shadowDist) = no casters. Cars also drop the
  // plastic/metal trim buckets past ~68m (grille/mirrors/exhaust are
  // sub-pixel there; paint+glass+lens+wheels keep the silhouette).
  private shellCasters:THREE.Mesh[]=[]; private detailCasters:THREE.Mesh[]=[];
  private trimMeshes:THREE.Mesh[]=[]; private castTier=1; private trimOn=true;

  constructor(kind:VehicleKind,color?:string,plate?:string){this.spec=VEHICLES[kind];this.color=color||this.spec.color;
    // Plate must be set BEFORE build(): plateMesh bakes the text at build
    // time, so assigning v.plate afterwards left the mesh showing VD-2026.
    this.plate=normalizePlate(plate)||this.plate;this.build();}

  // ------------------------------------------------------------ common helpers
  private newParts(assembly:'body'|'steer'){
    return new Parts(bucketGeoCache.has(`${this.spec.kind}:${assembly}`));
  }
  private finish(parts:Parts,parent:THREE.Group=this.body){
    // r34 draw offset for the L/R indicator + reverse buckets: plate
    // frames (own detail mesh since r31) merge into the body plastic
    // bucket — same 12-tri frames, one fewer draw on every kind.
    if(parent===this.body)for(const [x,y,z,w] of this.plateFrames)
      parts.add('plastic',RB(w+.035,w*.28+.035,.018,.012),x,y,z,0,0,0,1,1,1,'#22262b');
    const key=`${this.spec.kind}:${parent===this.body?'body':'steer'}`;
    const built=parts.build(parent,this.mats,this.ownGeos,key,
      this.spec.wheels===2);
    const brake=built.get('lensBrake'); if(brake)this.brakeLights.push(brake);
    const interior=built.get('interior'); if(interior)this.detailMeshes.push(interior);
    for(const b of['paint','paintDark']as Bucket[]){const m=built.get(b);if(m)this.shellCasters.push(m);}
    for(const b of['plastic','metal','tire']as Bucket[]){const m=built.get(b);if(!m)continue;
      if(m.castShadow)this.detailCasters.push(m);
      if(this.spec.wheels===4&&(b==='plastic'||b==='metal'))this.trimMeshes.push(m);}
    return built;
  }
  private addWheel(x:number,y:number,z:number,r:number,w:number,style:WheelStyle,disc:boolean,rimColor:string,front=false,flip=false){
    const pivot=new THREE.Group(); pivot.position.set(x,y,z);
    pivot.rotation.y=flip?Math.PI:0; pivot.userData.baseYaw=pivot.rotation.y;
    // Bike steering axis rake (rad from vertical, top toward the rider),
    // matched to each fork's built slope. Steering around a vertical axis
    // through the front axle swung the triple clamp/bars ~11cm sideways
    // off the head tube at full lock; around the raked fork axis the
    // clamp stays on the head tube like a real front end.
    if(front&&this.spec.wheels===2)pivot.userData.rake=
      {bicycle:.14,motorbike:.32,scooter:.29,sportbike:.34,dirtbike:.32}[this.spec.kind as string]??0;
    const geo=wheelGeometries(r,w,style,disc,rimColor);
    const spin=new THREE.Mesh(geo.tire,this.mats.tire);
    spin.castShadow=true; spin.userData.spin=flip?-1:1; this.detailCasters.push(spin);
    const rim=new THREE.Mesh(geo.rim,this.mats.rim); // tyre alone casts the wheel shadow
    const rimLow=new THREE.Mesh(geo.rimLow,this.mats.rim); rimLow.visible=false;
    spin.add(rim,rimLow); pivot.add(spin); this.group.add(pivot);
    this.rimPairs.push({hi:rim,lo:rimLow});
    this.wheels.push(spin); if(front)this.frontWheels.push(pivot);
    return pivot;
  }
  private spot(x:number,y:number,z:number){
    const s=new THREE.SpotLight(0xffd9a3,0,48,.47,.8,1.3);
    s.visible=false; // off headlights must not join the shader light loop at all
    s.position.set(x,y,z); s.target.position.set(x*1.4,y-.55,z+20);
    this.group.add(s,s.target); this.headlights.push(s);
  }
  private plateMaterial(plate:string){
    let mat=plateMatCache.get(plate);
    if(!mat){
      if(typeof document!=='undefined'){
        const cv=document.createElement('canvas'); cv.width=256; cv.height=72;
        const c=cv.getContext('2d')!;
        c.fillStyle='#f4f1e8'; c.fillRect(0,0,256,72);
        c.fillStyle='#1d4e89'; c.fillRect(0,0,34,72); // registration band
        c.fillStyle='#f4f1e8'; c.font='800 17px Arial'; c.textAlign='center';
        c.fillText('VD',17,32); c.font='700 11px Arial'; c.fillText('2026',17,50);
        c.strokeStyle='#26384f'; c.lineWidth=5; c.strokeRect(4,4,248,64);
        c.fillStyle='#141c26'; c.font=`800 ${plate.length>7?30:39}px Arial`;
        c.fillText(plate,146,50,196); // r9: 10-char plate must not overflow the blank
        c.fillStyle='#8b9299';
        for(const [x,y] of [[44,12],[244,12],[44,60],[244,60]]){c.beginPath();c.arc(x,y,4,0,7);c.fill();}
        const tex=new THREE.CanvasTexture(cv); tex.anisotropy=4;
        mat=new THREE.MeshStandardMaterial({map:tex,roughness:.45,metalness:.05});
      }else mat=new THREE.MeshStandardMaterial({color:'#f2efe6',roughness:.45});
      // LRU evict+dispose: clear() orphaned every cached plate material
      // AND its canvas texture on the GPU (never disposed anywhere —
      // plate mats are shared, so Vehicle.teardown must not touch them).
      while(plateMatCache.size>=16){const k=plateMatCache.keys().next().value!;
        const old=plateMatCache.get(k) as THREE.MeshStandardMaterial;
        old.map?.dispose();old.dispose();plateMatCache.delete(k);}
      plateMatCache.set(plate,mat);
    }
    return mat;
  }
  private plateFrames:[number,number,number,number][]=[];
  private plateSpots:[number,number,number,boolean,number][]=[];
  private plateMesh(x:number,y:number,z:number,rear:boolean,w=.54){
    // r34: plates collected and merged into ONE mesh in build() (front
    // + rear were 2 draws with the same material) — second draw offset
    // for the indicator/reverse bucket split on cars.
    this.plateFrames.push([x,y,z+(rear?.012:-.012),w]);
    this.plateSpots.push([x,y,z,rear,w]);
  }
  private shadowBlob(len:number,wid:number,opacity=.2){
    const m=new THREE.Mesh(CI(1,28),new THREE.MeshBasicMaterial({color:0x000000,transparent:true,opacity,depthWrite:false}));
    this.ownMats.push(m.material as THREE.Material);
    m.rotation.x=-Math.PI/2; m.scale.set(wid*.56,len*.54,1); m.position.y=.02;
    this.group.add(m);
    // Trim tier (>68m): the blob is a transparent draw per vehicle and
    // sub-pixel there; it was the one mesh no LOD tier ever hid, so a
    // street of far parked bikes/boats paid a blended draw each.
    this.trimMeshes.push(m);
  }
  /** One car seat (cushion, bolsters, back, headrest) into the interior bucket. */
  private seatUnit(p:Parts,x:number,z:number,cushionY:number,color:string=C.leather,scale=1){
    p.add('interior',RB(.54*scale,.14,.52*scale,.05),x,cushionY,z,0,0,0,1,1,1,color);
    for(const s of[-1,1])p.add('interior',RB(.11,.17,.46*scale,.05),x+s*.25*scale,cushionY+.03,z,0,0,s*.18,1,1,1,color);
    p.add('interior',RB(.54*scale,.66*scale,.14,.06),x,cushionY+.36*scale,z-.3*scale,-.17,0,0,1,1,1,color);
    p.add('interior',RB(.27,.17,.11,.05),x,cushionY+.78*scale,z-.37*scale,-.17,0,0,1,1,1,color);
    for(const s of[-1,1])p.tube('metal',[x+s*.09,cushionY+.62*scale,z-.35*scale],[x+s*.09,cushionY+.72*scale,z-.37*scale],.012,C.steel,6);
    // stitched seams + centre panel + lumbar roll (reads through the glass)
    for(const s of[-1,1]){
      p.curve('interior',[[x+s*.17*scale,cushionY+.075,z+.22*scale],[x+s*.18*scale,cushionY+.08,z-.05],[x+s*.17*scale,cushionY+.1,z-.24*scale]],.006,'#5a5348',8);
      p.curve('interior',[[x+s*.17*scale,cushionY+.12,z-.2*scale],[x+s*.18*scale,cushionY+.38*scale,z-.26*scale],[x+s*.16*scale,cushionY+.6*scale,z-.31*scale]],.006,'#5a5348',8);
    }
    p.add('interior',RB(.3*scale,.1,.4*scale,.045),x,cushionY+.045,z+.02,0,0,0,1,1,1,'#35322e');
    p.add('interior',RB(.34*scale,.2,.07,.03),x,cushionY+.24*scale,z-.2*scale,-.17,0,0,1,1,1,'#35322e');
  }

  private build(){
    this.ownMats=[]; this.ownGeos=[]; this.ownTex=[];
    this.detailMeshes=[]; this.plateMeshes=[]; this.rimPairs=[]; this.detailOn=true; this.rimFar=false;
    this.steerWheel=null; this.plateFrames=[]; this.plateSpots=[];
    this.shellCasters=[]; this.detailCasters=[]; this.trimMeshes=[]; this.castTier=1; this.trimOn=true;
    this.mats=makeMaterials(this.color,this.ownMats);
    this.body=new THREE.Group(); this.group.add(this.body);
    const k=this.spec.kind;
    if(this.spec.wheels===2)this.buildBike();
    else if(k==='boat')this.buildBoat();
    else this.buildCar();
    if(this.plateSpots.length){
      const spots=this.plateSpots;
      const geo=cachedGeo(`${k}:plates`,()=>mergeGeometries(spots.map(([x,y,z,rear,w])=>{
        const g=PL(w,w*.28).clone();
        _e.set(0,rear?Math.PI:0,0); _q.setFromEuler(_e); _p.set(x,y,z); _s.set(1,1,1);
        _m.compose(_p,_q,_s); g.applyMatrix4(_m); return g;
      }),false)!);
      const plateMesh=new THREE.Mesh(geo,this.plateMaterial(this.plate));
      this.body.add(plateMesh);
      this.detailMeshes.push(plateMesh); this.plateMeshes.push(plateMesh); // plate text unreadable past ~17m
    }
    this.bindLOD();
    // Start at caster tier 1 (shell only): the tier hook only fires when
    // the paint mesh passes the colour frustum, so a vehicle behind the
    // camera kept its initial tier-0 tyre/detail casters in every shadow
    // refresh (bench centre: parked cars behind the camera paid full
    // tyre shadow tri). The hook upgrades to tier 0 on the first frame
    // the camera is actually near.
    for(const m of this.detailCasters)m.castShadow=false;
  }
  /** Camera-distance LOD via an always-drawn paint mesh (shadow pass uses an
   *  ortho camera and is ignored; state from the last colour pass stands). */
  private bindLOD(){
    if(!this.detailMeshes.length&&!this.rimPairs.length&&!this.shellCasters.length)return;
    let hook:THREE.Mesh|null=null;
    this.body.traverse(o=>{const m=o as THREE.Mesh;
      if(!hook&&m.isMesh&&m.castShadow)hook=m;});
    const target=hook as THREE.Mesh|null;
    if(!target)return;
    target.onBeforeRender=(_r:THREE.WebGLRenderer,_s:THREE.Scene,camera:THREE.Camera)=>{
      if(!(camera as THREE.PerspectiveCamera).isPerspectiveCamera)return;
      // Squared distance from the already-updated matrixWorld (r17):
      // getWorldPosition re-walked the parent chain with
      // updateWorldMatrix and distanceTo took a sqrt, per vehicle per
      // colour pass (SSAO/normal passes fire this again), only to
      // compare against fixed thresholds — compare squares instead.
      const e=this.group.matrixWorld.elements;
      const dx=camera.position.x-e[12],dy=camera.position.y-e[13],
        dz=camera.position.z-e[14],d2=dx*dx+dy*dy+dz*dz;
      if(this.detailOn&&d2>289){this.detailOn=false; // 17m
        for(const m of this.detailMeshes)m.visible=false;}
      else if(!this.detailOn&&d2<196){this.detailOn=true; // 14m
        for(const m of this.detailMeshes)m.visible=true;}
      if(!this.rimFar&&d2>900){this.rimFar=true; // 30m
        for(const p of this.rimPairs){p.hi.visible=false;p.lo.visible=true;}}
      else if(this.rimFar&&d2<676){this.rimFar=false; // 26m
        for(const p of this.rimPairs){p.hi.visible=true;p.lo.visible=false;}}
      // Caster tiers with hysteresis (see field comment). The hook mesh is
      // a shell caster but stays visible, so this keeps firing when far.
      // Order matters: the old chain tested d>18 before the tier-2
      // hold, so tier 2 dropped to 1 at 57m and the 50m hysteresis
      // band never existed (casters flapped at the 58m boundary).
      const tier=d2>3364?2:this.castTier===2&&d2>2500?2:d2>324?1:d2<196?0
        :this.castTier===2?1:this.castTier; // 58/50/18/14m
      if(tier!==this.castTier){this.castTier=tier;
        for(const m of this.detailCasters)m.castShadow=tier===0;
        for(const m of this.shellCasters)m.castShadow=tier<2;}
      if(this.trimOn&&d2>4624){this.trimOn=false; // 68m
        for(const m of this.trimMeshes)m.visible=false;}
      else if(!this.trimOn&&d2<3600){this.trimOn=true; // 60m
        for(const m of this.trimMeshes)m.visible=true;}
    };
  }

  // ------------------------------------------------------------------- bikes
  private buildBike(){
    const k=this.spec.kind, p=this.newParts('body'), fp=this.newParts('steer'); // fp = steering assembly
    this.shadowBlob(this.spec.length+.15,.8,.22);
    const spring=(parts:Parts,a:[number,number,number],b:[number,number,number],r=.042)=>{
      const va=new THREE.Vector3(...a), vb=new THREE.Vector3(...b), axis=vb.clone().sub(va);
      const side=new THREE.Vector3(1,0,0), up=new THREE.Vector3().crossVectors(axis.clone().normalize(),side).normalize();
      const pts:[number,number,number][]=[];
      for(let i=0;i<=28;i++){const t=i/28, ang=t*Math.PI*8;
        const c=va.clone().addScaledVector(axis,t)
          .addScaledVector(side,Math.cos(ang)*r).addScaledVector(up,Math.sin(ang)*r);
        pts.push([c.x,c.y,c.z]);}
      parts.curve('metal',pts,.0075,C.chrome,36);
      parts.tube('metal',a,b,.02,C.darkMetal,10);
    };
    const signals=(parts:Parts,y:number,z:number,spread:number)=>{
      for(const sd of[-1,1]){
        parts.tube('plastic',[sd*(spread-.11),y,z],[sd*(spread-.01),y,z],.012,C.plastic,8);
        parts.add('plastic',ELL(),sd*(spread+.035),y,z,0,-sd*.25,0,.1,.062,.055,C.plastic);
        parts.add(sd<0?'lensAmberL':'lensAmberR',ELL(),sd*(spread+.045),y,z+.012,0,-sd*.25,0,.082,.048,.04);
        parts.add('metal',TO(.026,.005,Math.PI*2,14),sd*(spread+.045),y,z+.03,0,-sd*.25,0,1.35,.85,1,C.chrome);
      }
    };
    const mirrors=(parts:Parts,y:number,z:number,spread:number,baseY:number,baseZ:number)=>{
      for(const sd of[-1,1]){
        // curved stem, sculpted housing, bright chrome mirror face (not dark glass)
        parts.curve('metal',[[sd*(spread-.1),baseY,baseZ],[sd*(spread-.045),baseY+.07,baseZ-.01],[sd*spread,y-.045,z]],.0075,C.darkMetal,8);
        parts.add('metal',CY(.014,.016,.025,10),sd*(spread-.1),baseY,baseZ,0,0,0,1,1,1,C.gunmetal); // pivot nut
        parts.add('paint',ELL(),sd*(spread+.02),y,z,-.06,-sd*.3,sd*.06,.135,.09,.038); // r9: was red oval paddle
        parts.add('metal',ELL(),sd*(spread+.02)-Math.sin(sd*.3)*.018,y,z-.018,-.06,-sd*.3,sd*.06,.115,.074,.016,C.chrome);
      }
    };
    const bars=(parts:Parts,y:number,z:number,half:number,rise=.02)=>{
      parts.curve('metal',[[-half,y,z-.07],[-half+.05,y+rise,z-.01],[-.15,y+rise,z+.015],[0,y,z+.02],
        [.15,y+rise,z+.015],[half-.05,y+rise,z-.01],[half,y,z-.07]],.0135,C.chrome,18);
      parts.add('metal',RB(.09,.045,.06,.015),0,y+.005,z+.02,0,0,0,1,1,1,C.alu); // clamp
      for(const sd of[-1,1]){
        // ribbed rubber grip + flange + bar-end weight
        parts.add('plastic',CY(.022,.0235,.135,14),sd*(half+.018),y,z-.075,0,0,Math.PI/2,1,1,1,C.rubber);
        for(let i=0;i<5;i++)parts.add('plastic',TO(.0235,.0035,Math.PI*2,14),sd*(half-.028+i*.024),y,z-.075,0,Math.PI/2,0,1,1,1,'#26282b');
        parts.add('plastic',CY(.033,.033,.01,14),sd*(half-.045),y,z-.075,0,0,Math.PI/2,1,1,1,C.rubber);
        parts.add('metal',CY(.024,.02,.03,12),sd*(half+.1),y,z-.075,0,0,Math.PI/2,1,1,1,C.gunmetal);
        // switch cube with coloured buttons + lever perch + curved lever blade
        parts.add('plastic',RB(.075,.06,.065,.018),sd*(half-.085),y+.014,z-.02,0,0,0,1,1,1,C.plastic);
        parts.add('plastic',BX(.02,.01,.02),sd*(half-.085),y+.048,z-.02,0,0,0,1,1,1,sd<0?'#e8a33d':'#c22a1e'); // r34 switch buttons painted, not lens buckets
        parts.add('plastic',RB(.05,.045,.07,.012),sd*(half-.045),y+.03,z+.015,0,0,0,1,1,1,C.plastic2); // master cylinder
        parts.add('glass',CY(.016,.016,.014,12),sd*(half-.045),y+.056,z+.015);
        parts.curve('metal',[[sd*(half-.06),y-.01,z+.03],[sd*(half-.02),y-.035,z+.075],[sd*(half+.045),y-.03,z+.085]],.007,C.alu,8);
      }
    };
    const dash=(parts:Parts,y:number,z:number,w=.2)=>{
      parts.add('plastic',ELL(),0,y,z,-.5,0,0,w+.03,.07,.14,C.plastic);
      parts.add('glass',ELL(),0,y+.028,z-.014,-.5,0,0,w*.86,.03,.1);
      for(const sd of[-1,1]){
        parts.add('metal',TO(.032,.006,Math.PI*2,18),sd*w*.27,y+.032,z-.02,-.5,0,0,1,1,1,C.chrome);
        parts.add('plastic',CY(.03,.03,.01,18),sd*w*.27,y+.03,z-.018,-.5,0,0,1,1,1,'#16222c');
        parts.add('plastic',BX(.004,.006,.026),sd*w*.27,y+.038,z-.024,-.5,sd*.7,0,1,1,1,'#e8a33d'); // needle (painted: must not blink with indicators)
      }
      parts.add('plastic',BX(.015,.008,.015),0,y+.036,z-.048,-.5,0,0,1,1,1,'#e8a33d');
      parts.add('plastic',BX(.015,.008,.015),-.035,y+.034,z-.04,-.5,0,0,1,1,1,'#d81f14'); // r34 painted telltale frees the steer lensBrake draw
      parts.add('metal',CY(.011,.011,.02,10),.045,y+.01,z+.045,-.5,0,0,1,1,1,C.steel); // ignition barrel
    };
    const pegs=(y:number,z:number,spread=.27)=>{
      for(const sd of[-1,1]){
        p.tube('metal',[sd*.12,y-.06,z-.04],[sd*(spread-.05),y,z],.014,C.gunmetal,8);
        p.add('plastic',CY(.023,.023,.13,12),sd*spread,y,z,0,0,Math.PI/2,1,1,1,C.rubber);
        for(let i=0;i<4;i++)p.add('plastic',TO(.024,.0035,Math.PI*2,12),sd*(spread-.045+i*.03),y,z,0,Math.PI/2,0,1,1,1,'#2a2c2f');
        p.add('metal',CY(.025,.025,.014,12),sd*(spread+.07),y,z,0,0,Math.PI/2,1,1,1,C.alu);
      }
    };
    const tailLight=(y:number,z:number,w=.19)=>{
      p.add('plastic',ELL(),0,y,z,.28,0,0,w+.05,.11,.09,C.plastic);
      for(let i=-1;i<=1;i++)p.add('lensBrake',ELL(),i*w*.32,y+.004,z-.04,.28,0,0,w*.3,.062,.04);
      p.add('metal',BX(w*.9,.012,.012),0,y+.038,z-.045,.28,0,0,1,1,1,C.chrome);
      p.add('lensHead',BX(w*.34,.02,.014),0,y-.042,z-.04,.28,0,0); // plate light
    };
    /** Sculpted two-tier bike seat (loft, not a slab) + stitch seams. */
    const bikeSeat=(z0:number,z1:number,y0:number,y1:number,hw:number)=>{
      const zm=(z0+z1)/2;
      p.add('interior',loftGeo([[z0+.05,y0-.015,hw*.62,.038,.62],[z0,y0,hw,.046,.6],
        [zm+.09,y0+.012,hw*1.02,.048,.6],[zm,y1-.028,hw*1.04,.05,.6],
        [z1+.14,y1,hw,.048,.6],[z1,y1-.012,hw*.78,.042,.62],[z1-.05,y1-.03,hw*.4,.032,.65]],16),
        0,0,0,0,0,0,1,1,1,'#242428');
      for(const sd of[-1,1])
        p.curve('interior',[[sd*hw*.82,y0+.038,z0-.02],[sd*hw*.86,y0+.045,zm+.08],[sd*hw*.86,y1+.02,zm-.06],[sd*hw*.7,y1+.03,z1+.05]],.0045,'#6b6055',12);
      p.curve('interior',[[0,y0+.047,z0-.03],[0,y0+.055,zm+.07],[0,y1+.018,zm-.05],[0,y1+.04,z1+.06]],.0038,'#4c463f',12);
    };
    /** Panel-gap seam: thin dark curve hugging a body edge. */
    const seam=(parts:Parts,pts:[number,number,number][],r=.0042)=>{
      parts.curve('plastic',pts,r,'#101214',14);
    };

    if(k==='motorbike'){
      const R=.315; this.wheelRadius=R;
      // ---- underbone body: lofted volumes with real taper/crown (no slabs)
      // main spine + side body, narrowing to a pointed tail
      p.add('paint',loftGeo([[.6,.64,.075,.17,.7],[.42,.6,.125,.225,.72],[.12,.57,.145,.235,.74],
        [-.2,.59,.155,.21,.74],[-.5,.65,.16,.175,.72],[-.78,.72,.14,.135,.7],[-.95,.775,.08,.085,.68],[-1.0,.79,.03,.045,.7]],18));
      // leg shield: curved apron (ellipsoid front) + side wings + inner panel
      p.add('paint',profileGeo([[.64,.95],[.68,.66],[.65,.4],[.55,.27],[.45,.31],[.47,.62],[.49,.92]],.32,.045,.07));
      p.add('paint',ELL(),0,.63,.59,-.1,0,0,.3,.54,.09); // r9 flatter apron, was balloon shield
      p.add('paintDark',ELL(),0,.66,.655,-.1,0,0,.13,.46,.055); // centre spine panel
      p.add('metal',BX(.016,.32,.012),0,.68,.685,-.1,0,0,1,1,1,C.chrome); // shield chrome spine
      for(const sd of[-1,1]){
        p.add('paint',ELL(),sd*.15,.6,.53,-.08,sd*.22,sd*.05,.07,.46,.2); // shield wings
        p.add('plastic',ELL(),sd*.115,.62,.44,-.08,sd*.3,0,.05,.4,.14,C.plastic2); // inner leg panel
        seam(p,[[sd*.185,.88,.5],[sd*.2,.62,.56],[sd*.185,.38,.52]]);
        // footboard with rubber ribs (step-through floor)
        p.add('plastic',RB(.17,.035,.42,.015),sd*.2,.315,.18,0,0,sd*.04,1,1,1,C.plastic);
        for(let i=0;i<5;i++)p.add('plastic',BX(.15,.012,.03),sd*.2,.338,.02+i*.085,0,0,0,1,1,1,C.rubber);
      }
      // centre tunnel / spine cover between shield and seat
      p.add('paint',loftGeo([[.5,.6,.1,.16,.7],[.28,.63,.125,.15,.7],[.02,.66,.13,.125,.7],[-.14,.69,.115,.1,.7]],16));
      p.add('plastic',ELL(),0,.755,.3,-.35,0,0,.13,.05,.2,C.plastic); // tunnel top pad
      p.add('metal',CY(.042,.042,.018,18),0,.79,.18,-.5,0,0,1,1,1,C.alu); // fuel cap
      p.add('plastic',TO(.045,.007,Math.PI*2,16),0,.785,.18,-.5+Math.PI/2,0,0,1,1,1,C.plastic);
      p.tube('metal',[0,.68,.42],[0,.62,.47],.011,C.steel,8); // bag hook
      // side covers: sculpted ellipsoids + dark lower + tapered stripe + seams
      for(const sd of[-1,1]){
        p.add('paint',ELL(),sd*.148,.685,-.46,.06,0,sd*.04,.075,.24,.82);
        p.add('paintDark',ELL(),sd*.15,.585,-.42,.04,0,sd*.04,.07,.15,.7);
        p.add('plastic',sidePanelGeo([[-.08,.73],[-.5,.768],[-.84,.792],[-.85,.77],[-.5,.742],[-.1,.706]],sd,.012),sd*.188,0,0,0,0,0,1,1,1,'#848b91');
        p.add('plastic',sidePanelGeo([[-.14,.69],[-.52,.725],[-.8,.745],[-.8,.725],[-.52,.7],[-.16,.668]],sd,.012),sd*.19,0,0,0,0,0,1,1,1,'#2b2f34');
        seam(p,[[sd*.17,.8,-.12],[sd*.185,.83,-.5],[sd*.16,.845,-.86]]);
        seam(p,[[sd*.185,.56,-.14],[sd*.19,.6,-.5],[sd*.165,.68,-.84]]);
        p.add('metal',BX(.012,.03,.14),sd*.192,.79,-.3,0,0,0,1,1,1,C.chrome); // badge
      }
      // tail cowl + seat + grab rail
      p.add('paint',loftGeo([[-.55,.74,.145,.11,.7],[-.8,.79,.125,.095,.7],[-.97,.815,.07,.06,.68],[-1.02,.82,.025,.035,.7]],16));
      bikeSeat(.1,-.88,.79,.855,.14);
      p.curve('metal',[[-.155,.845,-.74],[-.17,.885,-.93],[0,.9,-1.0],[.17,.885,-.93],[.155,.845,-.74]],.013,C.chrome,16);
      for(const sd of[-1,1])p.add('metal',CY(.02,.02,.03,10),sd*.155,.84,-.74,0,0,0,1,1,1,C.gunmetal);
      tailLight(.8,-.985,.2); signals(p,.735,-.95,.215);
      p.add('plastic',fenderGeo(.365,.19,-1.15,-.15,.02),0,R,-.7,0,0,0,1,1,1,C.plastic); // rear inner mudguard (tip -L/2-2.7cm, was -5.1: clipped first reversing)
      p.add('plastic',ELL(),0,.52,-.97,.35,0,0,.2,.3,.07,C.plastic); // plate bracket
      this.plateMesh(0,.5,-1.01,true,.3);
      // ---- engine: crankcase, cylinder fins, covers, bolts
      p.add('metal',ELL(),0,.35,.02,0,0,0,.36,.32,.5,C.alu);
      for(const sd of[-1,1]){
        p.add('metal',CY(.115,.115,.05,22),sd*.165,.35,.02,0,0,Math.PI/2,1,1,1,C.alu);
        p.add('metal',CY(.055,.055,.06,16),sd*.175,.35,.02,0,0,Math.PI/2,1,1,1,C.gunmetal);
        for(let i=0;i<6;i++){const a=i/6*Math.PI*2;
          p.add('metal',CY(.009,.009,.02,6),sd*.195,.35+Math.cos(a)*.088,.02+Math.sin(a)*.088,0,0,Math.PI/2,1,1,1,C.steel);}
      }
      p.add('metal',RB(.22,.34,.24,.05),0,.54,.2,-.5,0,0,1,1,1,C.darkMetal); // cylinder
      for(let i=0;i<5;i++)p.add('metal',BX(.245,.013,.27),0,.445+i*.062,.255-i*.034,-.5,0,0,1,1,1,C.gunmetal);
      p.add('metal',ELL(),0,.685,.12,-.5,0,0,.26,.1,.28,C.alu); // head cover
      p.add('plastic',RB(.3,.055,.58,.025),0,.19,.03,.03,0,0,1,1,1,C.plastic); // under cowl
      p.add('metal',CY(.035,.035,.05,12),.13,.26,.3,.8,0,.5,1,1,1,C.gunmetal); // oil filler
      // ---- exhaust: header curve + lathed tapered muffler + heat shield
      p.curve('metal',[[.07,.6,.34],[.16,.44,.44],[.225,.3,.32],[.25,.27,.02],[.26,.3,-.26]],.03,'#8f979e',16);
      p.add('metal',latheGeo([[.018,-.36],[.052,-.345],[.068,-.24],[.075,-.05],[.072,.16],[.058,.3],[.04,.37]],22),.26,.345,-.57,0,0,0,1,1,1,C.alu); // r9 brushed, chrome muffler = toy
      p.add('metal',CY(.055,.062,.05,20),.26,.345,-.925,Math.PI/2,0,0,1,1,1,C.darkMetal); // end cap
      p.add('plastic',CY(.028,.028,.04,16),.26,.345,-.955,Math.PI/2,0,0,1,1,1,'#0c0d0e'); // outlet
      p.add('metal',ELL(),.326,.365,-.55,0,0,0,.026,.09,.46,C.alu); // heat shield
      for(let i=0;i<4;i++)p.add('plastic',CY(.011,.011,.02,10),.345,.36,-.72+i*.12,0,0,Math.PI/2,1,1,1,'#14161a');
      p.tube('metal',[.24,.42,-.78],[.17,.62,-.72],.011,C.steel,8); // muffler strap mount
      // ---- swingarm, chain + sprocket, shocks, pegs, levers, stands
      for(const sd of[-1,1]){
        p.tube('metal',[sd*.1,.36,-.08],[sd*.095,R,-.7],.032,C.gunmetal,10);
        p.add('metal',RB(.045,.085,.62,.02),sd*.105,.33,-.4,0,0,0,1,1,1,C.gunmetal);
        spring(p,[sd*.175,.38,-.66],[sd*.16,.76,-.5]);
        p.add('metal',CY(.024,.024,.09,12),sd*.175,.6,-.55,.45,0,0,1,1,1,C.gunmetal); // shock reservoir
      }
      p.add('metal',CY(.085,.085,.016,22),-.115,R,-.7,0,0,Math.PI/2,1,1,1,C.steel); // rear sprocket
      p.add('plastic',ELL(),-.155,.375,-.42,0,0,0,.05,.15,.66,C.plastic); // chain cover
      p.tube('metal',[-.12,.42,-.12],[-.12,.395,-.66],.008,C.darkMetal,6);
      p.tube('metal',[-.12,.27,-.12],[-.12,.245,-.66],.008,C.darkMetal,6);
      pegs(.44,.36,.26); pegs(.54,-.34,.255);
      p.tube('metal',[.15,.37,.28],[.26,.41,.44],.011,C.steel,8); // brake pedal
      p.add('plastic',RB(.1,.02,.065,.008),.27,.415,.47,0,0,0,1,1,1,C.rubber);
      p.tube('metal',[-.14,.38,.24],[-.24,.42,.38],.01,C.steel,8); // gear lever
      p.add('plastic',CY(.016,.016,.07,10),-.25,.425,.4,0,0,Math.PI/2,1,1,1,C.rubber);
      p.tube('metal',[.16,.4,-.02],[.24,.34,-.22],.011,C.steel,8); // kick starter
      p.add('plastic',CY(.018,.018,.09,10),.25,.335,-.25,0,0,Math.PI/2,1,1,1,C.rubber);
      p.tube('metal',[-.14,.32,.02],[-.2,.24,-.3],.015,C.gunmetal,8); // side stand (tucked)
      for(const sd of[-1,1])p.tube('metal',[sd*.12,.28,-.22],[sd*.155,.19,-.48],.013,C.gunmetal,8); // centre stand
      // ---- steering assembly: fork, fender, headlight, bars, mirrors, dash
      for(const sd of[-1,1]){
        fp.tube('metal',[sd*.075,R,.7],[sd*.075,.66,.575],.037,C.gunmetal,14); // fork lower
        fp.tube('metal',[sd*.075,.64,.582],[sd*.075,1.0,.472],.021,C.chrome,14); // stanchion
        fp.add('plastic',CY(.042,.045,.05,14),sd*.075,.65,.578,-.32,0,0,1,1,1,C.rubber); // dust seal
        fp.tube('metal',[sd*.075,.42,.67],[sd*.105,.62,.76],.0075,C.steel,6); // fender stay
        fp.add('paint',ELL(),sd*.085,.52,.64,-.32,0,0,.055,.34,.1); // fork shroud
      }
      fp.add('metal',CY(.02,.02,.2,10),0,R,.7,0,0,Math.PI/2,1,1,1,C.steel); // front axle
      fp.add('metal',RB(.25,.05,.14,.02),0,1.0,.47,-.32,0,0,1,1,1,C.alu); // triple clamp
      fp.add('metal',RB(.2,.04,.11,.015),0,.86,.515,-.32,0,0,1,1,1,C.gunmetal);
      fp.add('paint',fenderGeo(.368,.185,-1.02,1.1,.022),0,R,.7); // tip L/2+2.2cm (was +4.6, nose extremum)
      fp.add('paintDark',fenderGeo(.372,.19,.98,1.12,.02),0,R,.7); // fender tip accent
      // headlight: sculpted cowl loft, reflector, twin projectors, DRL, glass
      fp.add('paint',loftGeo([[.74,.93,.055,.06,.7],[.66,.95,.125,.095,.72],[.54,.97,.145,.105,.72],[.43,.985,.11,.09,.7],[.38,.99,.06,.06,.7]],18));
      fp.add('plastic',ELL(),0,.945,.665,-.22,0,0,.26,.165,.07,C.plastic);
      fp.add('metal',ELL(),0,.945,.69,-.22,0,0,.24,.15,.06,'#232a31'); // r9 smoked reflector, chrome bowl = toy eye
      for(const sd of[-1,1]){
        fp.add('metal',TO(.042,.01,Math.PI*2,18),sd*.068,.94,.725,-.22,0,0,1,1,1,C.chrome);
        fp.add('lensHead',CY(.034,.038,.035,16),sd*.068,.94,.72,Math.PI/2-.22,0,0);
        fp.add('lensHead',SP(.016),sd*.068,.94,.74,0,0,0,1,1,.6);
      }
      fp.curve('lensHead',[[-.11,1.005,.7],[-.05,1.025,.725],[0,1.03,.73],[.05,1.025,.725],[.11,1.005,.7]],.0085,undefined,12); // DRL blade
      fp.add('glass',ELL(),0,1.075,.545,-.55,0,0,.27,.16,.02); // flyscreen
      fp.add('plastic',ELL(),0,1.015,.53,-.55,0,0,.28,.045,.05,C.plastic);
      signals(fp,.9,.63,.27); bars(fp,1.07,.4,.31); mirrors(fp,1.24,.39,.33,1.09,.42); dash(fp,1.065,.5,.21);
      for(const sd of[-1,1])fp.tube('metal',[sd*.06,1.0,.47],[sd*.06,1.07,.425],.016,C.gunmetal,8);
      fp.curve('plastic',[[.23,1.05,.45],[.17,.9,.55],[.1,.62,.65],[.085,.4,.69]],.007,C.rubber,12); // brake hose
      fp.curve('plastic',[[-.2,1.05,.44],[-.13,.88,.53],[-.07,.6,.62]],.006,C.rubber,10); // speedo cable
      const pivot=this.addWheel(0,R,.7,R,.095,'bike',true,'#4c535a',true);
      this.addWheel(0,R,-.7,R,.12,'bike',false,'#4c535a');
      const sub=new THREE.Group(); sub.position.set(0,-R,-.7); pivot.add(sub); this.finish(fp,sub);
      this.spot(0,.95,.8);
    }
    else if(k==='scooter'){
      const R=.27; this.wheelRadius=R;
      p.add('paint',loftGeo([[.55,.66,.13,.2,.72],[.35,.6,.185,.26,.74],[0,.58,.2,.26,.74],[-.4,.62,.205,.23,.74],[-.72,.7,.18,.17,.72],[-.92,.76,.1,.1,.7],[-.97,.78,.04,.05,.7]],18));
      p.add('paint',profileGeo([[.61,.97],[.67,.68],[.63,.42],[.53,.28],[.42,.32],[.44,.62],[.46,.93]],.41,.055,.08,.12)); // leg shield, r9 taperTop
      p.add('paintDark',profileGeo([[.64,.92],[.69,.67],[.655,.46],[.6,.36],[.56,.43],[.565,.68],[.57,.9]],.15,.025,.05));
      p.add('plastic',profileGeo([[.56,.95],[.61,.66],[.57,.42],[.48,.3],[.37,.34],[.38,.64],[.4,.92]],.35,.045,.08,.1),0,0,0,0,0,0,1,1,1,C.plastic2);
      p.add('plastic',RB(.44,.055,.58,.025),0,.315,.16,0,0,0,1,1,1,C.plastic); // floorboard
      for(let i=0;i<4;i++)p.add('plastic',BX(.38,.012,.035),0,.348,-.02+i*.13,0,0,0,1,1,1,C.rubber);
      p.add('paintDark',profileGeo([[-.05,.7],[-.5,.78],[-.86,.8],[-.9,.69],[-.72,.54],[-.25,.46],[0,.54]],.395,.045,.08));
      bikeSeat(.16,-.86,.795,.86,.165);
      for(const sd of[-1,1]){
        p.add('paint',ELL(),sd*.19,.68,-.48,.05,0,sd*.04,.055,.19,.72); // rear side covers
        seam(p,[[sd*.21,.79,-.1],[sd*.22,.82,-.5],[sd*.19,.83,-.84]]);
        p.add('metal',BX(.012,.028,.16),sd*.222,.75,-.32,0,0,0,1,1,1,C.chrome);
      }
      p.add('paint',ELL(),0,.65,.58,-.1,0,0,.33,.56,.09); // r9 flatter leg-shield apron
      p.add('metal',BX(.018,.34,.012),0,.7,.66,-.1,0,0,1,1,1,C.chrome);
      p.curve('metal',[[-.17,.83,-.74],[-.19,.88,-.9],[0,.9,-.955],[.19,.88,-.9],[.17,.83,-.74]],.015,C.chrome,14); // rail tip inside L/2 (was -L/2-3.9cm, tail extremum)
      tailLight(.76,-.92,.24); signals(p,.7,-.9,.23);
      p.add('plastic',profileGeo([[-.5,.55],[-.85,.6],[-.97,.45],[-.97,.32],[-.86,.3],[-.68,.44]],.28,.04,.06),0,0,0,0,0,0,1,1,1,C.plastic);
      this.plateMesh(0,.45,-.975,true,.3);
      p.add('metal',RB(.3,.26,.5,.09),0,.32,-.18,0,0,0,1,1,1,C.alu); // engine/CVT
      p.add('metal',RB(.07,.2,.62,.05),-.2,.33,-.42,0,0,0,1,1,1,C.gunmetal); // CVT case
      p.curve('metal',[[.1,.42,.05],[.22,.3,-.1],[.25,.3,-.35]],.03,C.steel,12);
      p.add('metal',latheGeo([[.02,-.3],[.055,-.29],[.072,-.18],[.078,0],[.07,.18],[.05,.29]],22),.26,.34,-.6,0,0,0,1,1,1,C.alu); // r9 brushed muffler
      p.add('metal',CY(.058,.065,.045,20),.26,.34,-.9,Math.PI/2,0,0,1,1,1,C.darkMetal);
      p.add('plastic',CY(.029,.029,.04,16),.26,.34,-.93,Math.PI/2,0,0,1,1,1,'#0c0d0e');
      p.add('metal',ELL(),.33,.36,-.58,0,0,0,.024,.085,.4,C.alu);
      for(const s of[-1,1])spring(p,[s*.18,.34,-.6],[s*.17,.72,-.48],.04);
      pegs(.52,-.34,.27);
      p.tube('metal',[-.15,.3,0],[-.2,.22,-.3],.015,C.gunmetal,8);
      for(const s of[-1,1]){
        fp.tube('paint',[s*.08,R,.66],[s*.08,.78,.52],.042);
        fp.tube('metal',[s*.08,.76,.525],[s*.08,1.02,.44],.02,C.chrome,12);
      }
      fp.add('paint',fenderGeo(.322,.19,-1.0,1.15,.022),0,R,.66);
      fp.add('paint',loftGeo([[.66,.97,.07,.07,.7],[.58,1.0,.155,.115,.72],[.46,1.03,.165,.12,.72],[.36,1.05,.11,.09,.7]],18)); // handlebar cowl
      fp.add('plastic',ELL(),0,1.0,.6,-.3,0,0,.3,.17,.09,C.plastic);
      fp.add('metal',ELL(),0,1.0,.615,-.3,0,0,.28,.155,.07,'#232a31'); // r9 smoked reflector
      for(const sd of[-1,1]){
        fp.add('metal',TO(.044,.01,Math.PI*2,18),sd*.075,.995,.645,-.3,0,0,1,1,1,C.chrome);
        fp.add('lensHead',CY(.036,.04,.035,16),sd*.075,.995,.64,Math.PI/2-.3,0,0);
      }
      fp.curve('lensHead',[[-.12,1.06,.615],[0,1.085,.64],[.12,1.06,.615]],.008,undefined,10);
      signals(fp,.92,.56,.28); bars(fp,1.09,.38,.31); mirrors(fp,1.25,.37,.33,1.11,.4); dash(fp,1.1,.47,.22);
      const pivot=this.addWheel(0,R,.66,R,.11,'bike',true,'#7d858d',true);
      this.addWheel(0,R,-.66,R,.12,'bike',false,'#8b9299');
      const sub=new THREE.Group(); sub.position.set(0,-R,-.66); pivot.add(sub); this.finish(fp,sub);
      this.spot(0,1.0,.7);
    }
    else if(k==='sportbike'){
      const R=.32; this.wheelRadius=R;
      p.add('paint',profileGeo([[1.0,.6],[.96,.82],[.68,.98],[.32,.94],[.05,.82],[-.3,.8],[-.7,.88],[-.98,1.0],[-1.02,.9],[-.75,.72],[-.3,.58],[.25,.5],[.72,.52],[.96,.52]],.4,.06,.07,.16)); // fairing+tail, r9 taperTop anti-slab
      p.add('paintDark',profileGeo([[.75,.55],[.3,.46],[-.3,.5],[-.6,.62],[-.3,.68],[.35,.64],[.7,.64]],.4,.05,.06)); // belly pan
      p.add('plastic',profileGeo([[.9,.86],[.6,.98],[.35,.9],[.55,.78],[.82,.76]],.44,.03,.05),0,0,0,0,0,0,1,1,1,C.plastic); // intake panel
      p.add('paint',loftGeo([[.62,.86,.14,.13,.72],[.35,.9,.19,.15,.74],[.05,.88,.185,.14,.74],[-.25,.86,.15,.12,.72]],18)); // fuel tank
      p.add('metal',CY(.05,.05,.02,18),0,1.035,.28,-.25,0,0,1,1,1,C.alu); // filler cap
      bikeSeat(-.02,-.82,.875,.94,.135);
      for(const sd of[-1,1]){
        p.add('plastic',ELL(),sd*.18,.79,.16,-.1,sd*.15,0,.04,.13,.36,C.plastic2); // knee grips follow taper
        seam(p,[[sd*.19,.92,.55],[sd*.21,.82,.1],[sd*.19,.78,-.35]]);
      }
      p.add('metal',RB(.36,.34,.55,.08),0,.42,.05,0,0,0,1,1,1,C.gunmetal); // engine
      p.add('plastic',RB(.4,.42,.08,.03),0,.58,.52,.25,0,0,1,1,1,'#14161a'); // radiator
      for(const s of[-1,1]){
        p.tube('metal',[s*.16,.88,.42],[s*.17,.55,-.1],.035,C.alu,10); // frame spar
        p.add('metal',RB(.06,.11,.66,.02),s*.12,.35,-.42,0,0,0,1,1,1,C.darkMetal); // swingarm
        p.add('plastic',profileGeo([[.5,.78],[.18,.85],[-.15,.8],[.12,.7],[.44,.67]],.025,.01,.04),s*.185,0,0,0,0,0,1,1,1,'#8d99a2'); // side decal follows taper
      }
      spring(p,[0,.42,-.3],[0,.72,-.18],.05); // monoshock
      p.curve('metal',[[.1,.5,.3],[.2,.34,.25],[.24,.3,-.1],[.25,.36,-.45]],.034,C.steel,14);
      p.add('metal',latheGeo([[.016,-.27],[.045,-.26],[.06,-.15],[.066,0],[.058,.16],[.04,.27]],22),.26,.43,-.68,.1,0,0,1,1,1,C.alu);
      p.add('plastic',CY(.027,.027,.04,16),.26,.403,-.955,Math.PI/2+.1,0,0,1,1,1,'#0c0d0e');
      p.add('plastic',fenderGeo(.378,.21,-1.25,-.1,.02),0,.325,-.7,0,0,0,1,1,1,C.plastic); // rear hugger
      tailLight(.94,-1.0,.16); signals(p,.86,-.96,.2);
      this.plateMesh(0,.66,-1.02,true,.28);
      pegs(.47,.02,.26);
      for(const s of[-1,1]){
        fp.tube('metal',[s*.085,R,.72],[s*.085,.95,.5],.03,'#b08d4f',12); // USD fork outer
        fp.tube('metal',[s*.085,.62,.615],[s*.085,R,.72],.024,C.chrome,12);
        fp.add('plastic',ELL(),s*.125,.8,.95,-.4,s*.35,0,.19,.09,.09,C.plastic);
        fp.add('metal',ELL(),s*.125,.8,.97,-.4,s*.35,0,.17,.075,.06,'#232a31'); // r9 smoked reflector
        fp.add('lensHead',CY(.032,.036,.04,16),s*.11,.8,.995,Math.PI/2-.4,s*.35,0);
        fp.add(s<0?'lensAmberL':'lensAmberR',ELL(),s*.225,.74,.9,-.35,s*.45,0,.1,.035,.05);
      }
      fp.add('glass',profileGeo([[.74,1.1],[.6,.96],[.5,.93],[.58,1.03],[.68,1.12]],.3,.012,.04)); // windscreen
      fp.add('paint',fenderGeo(.372,.2,-.95,1.1,.02),0,R,.72);
      bars(fp,.99,.4,.29,-.015); mirrors(fp,1.13,.52,.34,1.02,.6); dash(fp,1.0,.47,.18);
      const pivot=this.addWheel(0,R,.72,R,.12,'sport',true,'#3a3f45',true);
      this.addWheel(0,R,-.7,.325,.17,'sport',true,'#3a3f45');
      const sub=new THREE.Group(); sub.position.set(0,-R,-.72); pivot.add(sub); this.finish(fp,sub);
      this.spot(0,.86,1.0);
    }
    else if(k==='dirtbike'){
      const R=.35; this.wheelRadius=R;
      p.add('paint',profileGeo([[.55,1.0],[.35,.88],[.05,.84],[-.35,.88],[-.8,.98],[-1.0,.94],[-.85,.8],[-.4,.68],[.1,.62],[.45,.72]],.34,.06,.08,.14)); // tank/shrouds, r9 taperTop
      p.add('plastic',profileGeo([[-.25,.82],[-.75,.92],[-.98,.9],[-.9,.74],[-.45,.64],[-.2,.7]],.38,.03,.05,.1),0,0,0,0,0,0,1,1,1,C.white); // side panels taper
      bikeSeat(.32,-.84,.905,.955,.125);
      p.add('paint',loftGeo([[.58,.92,.1,.11,.72],[.38,.95,.16,.13,.74],[.12,.93,.155,.12,.74],[-.08,.9,.12,.1,.72]],16)); // tank
      p.add('metal',RB(.34,.36,.5,.07),0,.45,.02,0,0,0,1,1,1,C.alu);
      p.add('metal',RB(.36,.05,.55,.02),0,.24,.05,.12,0,0,1,1,1,C.alu); // skid plate
      for(const s of[-1,1]){
        p.tube('metal',[s*.13,.95,.42],[s*.14,.6,-.05],.03,C.alu,10);
        p.add('metal',RB(.05,.1,.7,.02),s*.11,.37,-.4,0,0,0,1,1,1,C.alu);
        p.add('plastic',RB(.03,.3,.42,.04),s*.2,.72,.28,-.2,0,s*.12,1,1,1,C.white); // radiator shroud
      }
      spring(p,[0,.45,-.32],[0,.8,-.2],.052);
      p.curve('metal',[[.1,.55,.3],[.2,.42,.2],[.23,.5,-.2],[.24,.66,-.55]],.032,C.steel,14);
      p.add('metal',latheGeo([[.015,-.25],[.042,-.24],[.056,-.12],[.06,.02],[.052,.16],[.038,.25]],20),.24,.75,-.76,-.16,0,0,1,1,1,C.alu);
      p.add('plastic',CY(.025,.025,.035,14),.24,.79,-1.005,Math.PI/2-.16,0,0,1,1,1,'#0c0d0e');
      p.add('paint',fenderGeo(.4,.24,-1.5,-.35,.025),0,.33,-.72); // long rear fender
      tailLight(.9,-1.02,.13); this.plateMesh(0,.68,-1.04,true,.27);
      pegs(.48,.05,.28);
      for(const s of[-1,1]){
        fp.tube('metal',[s*.08,R,.74],[s*.08,1.08,.5],.028,C.chrome,12);
        fp.tube('plastic',[s*.08,.62,.635],[s*.08,.95,.535],.042,C.white,12); // fork guards
        fp.add('plastic',RB(.2,.13,.03,.04),s*.36,1.13,.42,0,-s*.35,s*.1,1,1,1,C.plastic); // hand guards
      }
      fp.add('paint',fenderGeo(.43,.25,-.55,1.02,.028),0,R,.74); // high front fender (crown tip L/2+3cm, was +7.5: clipped first head-on)
      fp.add('plastic',RB(.27,.34,.025,.04),0,1.02,.6,-.32,0,0,1,1,1,C.white); // number plate
      fp.add('metal',ELL(),0,.95,.625,-.32,0,0,.19,.105,.05,'#232a31'); // r9 smoked reflector
      fp.add('lensHead',CY(.04,.044,.04,16),0,.95,.645,Math.PI/2-.32,0,0);
      bars(fp,1.14,.42,.36,.03); mirrors(fp,1.28,.4,.36,1.16,.4); dash(fp,1.13,.5,.16);
      const pivot=this.addWheel(0,R,.74,R,.09,'offroad',true,'#565d64',true);
      this.addWheel(0,.33,-.72,.33,.115,'offroad',true,'#565d64');
      const sub=new THREE.Group(); sub.position.set(0,-R,-.74); pivot.add(sub); this.finish(fp,sub);
      this.spot(0,.95,.72);
    }
    else{ // bicycle
      const R=.35; this.wheelRadius=R;
      const head:[number,number,number]=[0,.94,.47], bb:[number,number,number]=[0,.31,-.03], seatTop:[number,number,number]=[0,.9,-.31];
      p.tube('paint',[0,.9,.49],bb,.026); p.tube('paint',[0,.96,.45],[0,.92,-.29],.024);
      p.tube('paint',bb,seatTop,.024); p.tube('paint',head,[0,.86,.52],.028);
      for(const s of[-1,1]){
        p.tube('paint',[s*.035,.88,-.3],[s*.035,R,-.5],.013);
        p.tube('paint',[s*.04,.31,-.03],[s*.04,R,-.5],.013);
        fp.tube('paint',[s*.04,.9,.5],[s*.04,R,.55],.015);
      }
      p.add('metal',CY(.105,.105,.018,24),.045,.31,-.03,0,0,Math.PI/2,1,1,1,C.gunmetal); // chainring
      p.add('metal',CY(.05,.05,.016,16),.045,R,-.5,0,0,Math.PI/2,1,1,1,C.steel);
      p.tube('metal',[.05,.41,-.03],[.05,.4,-.5],.006,C.darkMetal,6);
      p.tube('metal',[.05,.21,-.03],[.05,.3,-.5],.006,C.darkMetal,6);
      p.add('metal',RB(.03,.17,.035,.01),.09,.38,.03,.7,0,0,1,1,1,C.alu);
      p.add('metal',RB(.03,.17,.035,.01),-.09,.24,-.09,.7,0,0,1,1,1,C.alu);
      p.add('plastic',RB(.16,.025,.09,.01),.13,.45,.08,0,0,0,1,1,1,C.rubber);
      p.add('plastic',RB(.16,.025,.09,.01),-.13,.17,-.14,0,0,0,1,1,1,C.rubber);
      p.tube('metal',seatTop,[0,1.0,-.34],.016,C.alu,8);
      p.add('interior',loftGeo([[-.14,.985,.028,.026,.65],[-.26,1.0,.075,.034,.62],[-.4,1.005,.095,.036,.62],[-.47,.99,.06,.03,.65]],14),
        0,0,0,0,0,0,1,1,1,'#3a2f28'); // saddle
      for(const sd of[-1,1])p.tube('metal',[sd*.05,.94,-.42],[sd*.05,.9,-.34],.006,C.steel,6); // saddle springs
      for(const s of[-1,1])p.tube('metal',[s*.09,.72,-.42],[s*.09,.76,-.72],.009,C.steel,6);
      p.add('metal',RB(.24,.018,.34,.008),0,.765,-.58,0,0,0,1,1,1,C.gunmetal); // rear rack
      p.add('paint',fenderGeo(.382,.085,-1.25,.55,.012),0,R,-.5);
      tailLight(.72,-.76,.09);
      p.tube('metal',[-.05,.3,-.1],[-.22,.03,-.3],.011,C.gunmetal,8); // kickstand
      fp.tube('metal',[0,.94,.47],[0,1.03,.44],.018,C.alu,8);
      bars(fp,1.04,.43,.27,.01);
      fp.add('paint',fenderGeo(.382,.085,-.6,1.05,.012),0,R,.55);
      fp.add('plastic',RB(.09,.09,.07,.03),0,.88,.58,0,0,0,1,1,1,C.plastic);
      fp.add('metal',TO(.034,.008,Math.PI*2,16),0,.88,.62,0,0,0,1,1,1,C.chrome);
      fp.add('lensHead',CY(.03,.033,.03,16),0,.88,.615,Math.PI/2,0,0);
      fp.add('glass',ELL(),0,.88,.635,0,0,0,.062,.062,.025);
      fp.add('metal',SP(.026),.14,1.06,.42,0,0,0,1,.7,1,C.chrome); // bell
      fp.curve('plastic',[[.16,1.03,.42],[.1,.92,.5],[.05,.7,.55]],.005,C.rubber,8); // brake cable
      fp.curve('plastic',[[-.16,1.03,.42],[-.08,.94,.48],[0,.85,.3],[0,.8,-.2]],.005,C.rubber,10);
      fp.add('lensAmberR',RB(.05,.035,.015,.008),0,.56,.88); // front reflector on fender tip (was floating 18cm above it)
      p.add('lensBrake',RB(.06,.04,.015,.008),0,.7,-.77); // under rear rack edge, was floating aft
      p.add('plastic',ELL(),.075,.36,-.28,0,0,0,.03,.13,.55,C.plastic2); // chain guard
      const pivot=this.addWheel(0,R,.55,R,.05,'spoke',false,'#9aa2a9',true);
      this.addWheel(0,R,-.5,R,.055,'spoke',false,'#9aa2a9');
      const sub=new THREE.Group(); sub.position.set(0,-R,-.55); pivot.add(sub); this.finish(fp,sub);
      this.spot(0,.88,.68);
    }
    this.finish(p);
  }

  // -------------------------------------------------------------------- cars
  private buildCar(){
    const s=this.spec, k=s.kind, L=s.length, W=s.width, H=s.height, p=this.newParts('body');
    this.shadowBlob(L+.2,W+.25,.24);
    const low=k==='sportscar'||k==='supercar', tall=k==='suv'||k==='pickup', van=k==='truck'||k==='delivery';
    const wheelR=low?.35:k==='pickup'?.4:k==='suv'?.39:van?.385:k==='hatchback'?.325:.345; // r9 per-class tyre diameter
    const wheelW=low?.27:tall||van?.26:.235;
    this.wheelRadius=wheelR;
    const fz=L/2-(low?1.02:van?.95:.92), rz=-L/2+(low?1.0:van?.95:.92);
    const belt=low?.86:tall?1.16:van?1.05:.97;
    const sill=low?.16:tall?.26:van?.3:.2;
    const rimColor=this.wheelStyle?'#b08d4f':low?'#3c4147':tall?'#5d646b':'#7e868d';
    const wheelStyle:WheelStyle=low?'sport':k==='pickup'?'offroad':'car';

    // ---- lower body: side-profile extrusion with real wheel-arch cut-outs
    const archR=wheelR+(tall?.095:.075); // r9 arch gap 13/10.5cm -> 9.5/7.5cm, stance not toy
    const hoodY=low?.76:tall?1.1:van?1.02:.86;
    const noseY=low?.52:tall?.88:van?.72:.66;
    const rearY=k==='hatchback'?.92:low?.84:tall?1.14:van?1.0:.94;
    const bodyGeo=cachedGeo(`carbody${k}`,()=>{
    const shape=new THREE.Shape();
    const arch=(cz:number)=>{
      const dy=sill-wheelR, dz=Math.sqrt(Math.max(.01,archR*archR-dy*dy));
      shape.lineTo(cz-dz,sill);
      shape.absarc(cz,wheelR,archR,Math.atan2(dy,-dz),Math.atan2(dy,dz),true);
    };
    // outline: nose -> hood -> beltline -> tail -> underside (rear arch, front arch)
    shape.moveTo(L/2-.06,sill+.1);
    shape.quadraticCurveTo(L/2+.02,noseY-.12,L/2-.04,noseY);
    shape.quadraticCurveTo(L/2-.3,hoodY-.02,L/2-.85,hoodY+.04);
    shape.lineTo(fz-.55,belt-.02);
    shape.lineTo(rz+.4,belt);
    shape.quadraticCurveTo(-L/2+.25,rearY,-L/2+.03,rearY-.06);
    shape.quadraticCurveTo(-L/2-.02,rearY-.3,-L/2+.02,sill+.22);
    shape.lineTo(-L/2+.1,sill);
    arch(rz); arch(fz);
    shape.lineTo(L/2-.14,sill); shape.closePath();
    const g=mergeVertices(new THREE.ExtrudeGeometry(shape,{depth:W-.14,bevelEnabled:true,bevelThickness:.07,bevelSize:.055,bevelSegments:1,curveSegments:10}));
    g.rotateY(-Math.PI/2); g.computeBoundingBox();
    const bb=g.boundingBox!; g.translate(-(bb.min.x+bb.max.x)/2,0,0);
    { // r6 anti-box reshape (vertex-only, same tri): the raw extrusion is
      // a uniform-width slab — vertical sides, square plan corners.
      // Shoulder rolls in above belt-.22, sill tucks under, nose/tail
      // taper in plan view. Door zone (mid height, between arches)
      // stays put so seams/handles still sit on the surface.
      const pos=g.attributes.position, ss=(a:number,b:number,x:number)=>{
        const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
      for(let i=0;i<pos.count;i++){
        const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
        let f=1-.085*ss(belt-.22,belt+.02,y)      // r9 shoulder roll (was .055, slab side)
               -.065*(1-ss(sill,sill+.2,y));       // sill tuck
        const ez=Math.abs(z)/(L/2);
        f*=1-(z>0?.14:.14)*ss(.62,1,ez);           // r51 tail taper .11->.14: rear face was a full-width slab
        pos.setX(i,x*f);
      }
      g.computeVertexNormals();
    }
    return g; });
    p.add('paint',bodyGeo);
    // underbody + inner wheel-well walls (dark, so arches read as openings)
    p.add('plastic',RB(W-.5,.3,L-.7,.06),0,.24,0,0,0,0,1,1,1,'#141619');
    for(const sx of[-1,1])for(const az of[fz,rz]){
      const wellR=archR-.015, wellA=Math.asin(Math.max(-.9,Math.min(.9,(sill-wheelR)/wellR)));
      p.add('plastic',CI(wellR,20,wellA,Math.PI-2*wellA),sx*(W/2-.3),wheelR,az,0,sx>0?Math.PI/2:-Math.PI/2,0,1,1,1,'#101214'); // r9 clipped at sill, full disc hung 9-11cm under road
      // arch lip / flare
      p.add(tall?'plastic':'paint',TO(archR+.01,tall?.038:.022,Math.PI,26),sx*(W/2-.015),wheelR,az,0,Math.PI/2,0,1,1,1,tall?C.plastic:undefined); // r9 slimmer lip, was donut ring
    }
    // rocker / side skirt + chrome side trim + door seams & handles
    for(const sx of[-1,1]){
      p.add('plastic',RB(.05,.09,Math.abs(fz-rz)-archR*1.7,.03),sx*(W/2-.02),sill+.04,(fz+rz)/2,0,0,0,1,1,1,C.plastic); // r9 slimmer rocker band
      const doorZ=van?[fz-.15]:k==='pickup'?[.95,.1]:[.62,-.32];
      for(const dz of doorZ){
        // Two-segment shut-line following the reshaped flank (shoulder rolls
        // in at top, sill tucks under at bottom, door zone flat between):
        // the old single leaned bar fixed the top float but left its lower
        // end ~5cm off the tucked sill surface, a floating dark strip.
        const seamH=(belt-sill-.18)/2+.02, seamMid=(belt+sill)/2;
        p.add('plastic',BX(.012,seamH,.016),sx*(W/2-.02),(belt-.09+seamMid)/2,dz,0,0,sx*.13,1,1,1,'#15181b');
        p.add('plastic',BX(.012,seamH,.016),sx*(W/2-.011),(seamMid+sill+.12)/2,dz,0,0,-sx*.08,1,1,1,'#15181b');
        p.add('plastic',BX(.012,.014,.82),sx*(W/2+.004),sill+.17,dz-.41,0,0,0,1,1,1,'#15181b'); // door bottom shut-line
        p.add('plastic',RB(.02,.055,.24,.02),sx*(W/2-.04),belt-.13,dz-.28,0,0,0,1,1,1,'#1a1e22'); // handle recess follows shoulder
        p.add('paint',RB(.03,.024,.14,.011),sx*(W/2-.03),belt-.125,dz-.28); // r9 body-colour handle, chrome dash = toy (outer face ~13mm proud, was 25)
        p.add('metal',CY(.011,.011,.02,10),sx*(W/2-.026),belt-.125,dz-.17,0,0,Math.PI/2,1,1,1,C.gunmetal); // keyhole
      }
      // pressed character line + lower door crease (curves, not straight trim);
      // x tucked to the rolled shoulder surface (was floating ~5mm off it)
      p.curve('plastic',[[sx*(W/2-.024),belt-.2,fz+.32],[sx*(W/2-.02),belt-.16,fz-.5],[sx*(W/2-.02),belt-.15,-.2],[sx*(W/2-.022),belt-.18,rz-.35]],.004,'#1d2126',16);
      p.add(sx<0?'lensAmberL':'lensAmberR',RB(.014,.02,.13,.008),sx*(W/2-.004),belt-.24,fz-.42); // r51 side repeater flush strip (was a proud orange dot, outer face W/2+1cm)
      if(sx>0&&!van){ // fuel filler door on the rear haunch
        p.add('plastic',TO(.07,.004,Math.PI*2,20),W/2+.002,belt-.24,rz+.58,0,Math.PI/2,0,1,1,1,'#15181b');
        p.add('paint',CI(.067,20),W/2,belt-.24,rz+.58,0,Math.PI/2,0);
      }
    }
    // hood creases
    for(const sx of[-1,1])if(!van)
      p.add('paintDark',BX(.02,.012,1.05),sx*W*.3,hoodY+.045,fz-.15,-.045,0,0);
    // ---- sculpted volumes over the slab extrusion: haunches, hood crown,
    // rounded nose/tail, trunk deck — this is what kills the toy-box read
    for(const sx of[-1,1]){
      p.add('paint',ELL(),sx*(W/2-.07),belt-.28,fz,0,0,sx*.04,.16,.3,.95); // r9 front haunch, barely proud (sausage bulge in shot)
      p.add('paint',ELL(),sx*(W/2-.075),belt-.26,rz,0,0,sx*.04,.17,.32,1.0); // r9 rear haunch, barely proud
      p.add('paint',ELL(),sx*(W/2-.085),sill+.27,(fz+rz)/2,0,0,0,.15,.15,Math.abs(fz-rz)-.8); // door lower swell, flush
    }
    if(!van)p.add('paint',ELL(),0,hoodY-.09,fz-.18,-.035,0,0,W*.58,.07,1.5); // hood crown (r7 flatter: plateau caught sky)
    p.add('paint',ELL(),0,noseY-.05,L/2-.28,-.08,0,0,W*.78,.4,.32); // rounded nose (fascia sits proud of it)
    if(k==='sedan'||low)p.add('paint',ELL(),0,rearY-.06,-L/2+.42,.05,0,0,W*.62,.15,.8); // trunk deck (r7: flat top read white slab); r54 crown top rearY+.015 (r51 ellipsoid top rearY-.05 stayed buried under the extrusion, deck read flat slab)
    if(!van&&k!=='pickup')p.add('paint',ELL(),0,rearY-.3,-L/2+.26,.06,0,0,W*.8,.46,.3); // rounded tail
    // cowl panel + washer jets at the windshield base
    if(!van){p.add('plastic',RB(W*.72,.035,.22,.015),0,belt-.015,(low?.72:k==='suv'?1.05:.95)+.06,-.18,0,0,1,1,1,C.plastic);
      for(const sx of[-1,1])p.add('plastic',RB(.05,.025,.04,.01),sx*W*.22,belt+.005,(low?.72:k==='suv'?1.05:.95)+.08,0,0,0,1,1,1,C.plastic);}

    // ---- greenhouse / cab / cargo per body style
    const cabW=W*(low?.8:.84);
    if(k==='pickup'){
      // cab with glasshouse, open bed behind
      p.add('paint',profileGeo([[1.62,1.12],[1.28,1.72],[.95,1.82],[.05,1.82],[-.12,1.7],[-.14,1.12]],cabW,.06,.1,.1)); // r9 cab taperTop
      p.add('glass',profileGeo([[1.56,1.2],[1.26,1.66],[.98,1.74],[.12,1.74],[-.05,1.64],[-.06,1.2]],cabW+.015,.03,.08,.08)); // r9 glass taperTop
      p.add('paint',profileGeo([[1.32,1.66],[1.05,1.8],[.1,1.82],[-.1,1.72],[.05,1.66],[1.0,1.64]],cabW*.9,.03,.06,.06));
      for(const sx of[-1,1]){
        p.add('paint',BX(.05,.62,.09),sx*(cabW/2-.015),1.44,1.34,-.62,0,sx*.12); // A-pillar leans with taper
        p.add('plastic',BX(.04,.56,.07),sx*(cabW/2-.01),1.46,.52,0,0,sx*.12,1,1,1,C.plastic); // B-pillar
        p.add('paint',BX(.05,.62,.1),sx*(cabW/2-.015),1.44,-.08,0,0,sx*.12);
      }
      // bed: walls, floor ribs, tailgate, wheel boxes
      const bedZ=-1.42, bedL=2.2;
      p.add('plastic',RB(W-.3,.05,bedL,.02),0,1.175,bedZ,0,0,0,1,1,1,'#191c1f'); // r9 dark bed floor
      for(let i=0;i<5;i++)p.add('plastic',BX(.07,.022,bedL-.3),-.72+i*.36,1.205,bedZ,0,0,0,1,1,1,'#22262b'); // r9 longitudinal bed ribs, cross bars read as planks
      for(const sx of[-1,1]){
        p.add('paint',RB(.09,.42,bedL,.03),sx*(W/2-.07),1.06,bedZ); // r9 bed wall flush with flank
        p.add('plastic',RB(.13,.05,bedL,.02),sx*(W/2-.07),1.29,bedZ,0,0,0,1,1,1,C.plastic); // bed rail cap
      }
      p.add('paint',RB(W-.16,.44,.08,.03),0,1.06,bedZ-bedL/2+.02);
      p.add('plastic',RB(.3,.05,.03,.015),0,1.18,bedZ-bedL/2-.03,0,0,0,1,1,1,C.plastic); // tailgate handle
      p.add('metal',RB(W*.7,.05,.16,.02),0,.52,-L/2+.02,0,0,0,1,1,1,C.alu); // rear step bumper (rear face -L/2-6cm, was -10)
      this.carInterior(p,W,belt,1.0,.62);
    }else if(van){
      const cabFront=L/2-.12, cargoRear=-L/2+.06, cargoFront=k==='truck'?1.15:1.5;
      // cab
      p.add('paint',profileGeo([[cabFront,.62],[cabFront-.06,1.18],[cabFront-.62,H-.12],[cargoFront+.25,H-.08],[cargoFront+.1,.95],[cargoFront+.35,.62]],W*.94,.06,.1,.07)); // r9 cab taperTop
      p.add('glass',profileGeo([[cabFront+.015,1.2],[cabFront-.5,H-.16],[cargoFront+.32,H-.15],[cargoFront+.2,1.2]],W*.955,.03,.07,.07)); // r9 glass taperTop
      for(const sx of[-1,1])p.add('plastic',BX(.04,H-1.25,.07),sx*(W*.44),(H+1.15)/2,cargoFront+.42,0,0,sx*.07,1,1,1,C.plastic); // pillar leans with taper
      // cargo box with panel ribs, roof, rear doors
      const cargoL=cargoFront-cargoRear, cargoZ=(cargoFront+cargoRear)/2, cargoTop=H-.04;
      p.add('paint',RB(W-.06,cargoTop-.78,cargoL,.045),0,(cargoTop+.78)/2,cargoZ);
      p.add('plastic',RB(W-.02,.09,cargoL,.03),0,cargoTop+.01,cargoZ,0,0,0,1,1,1,C.trimGrey);
      for(const sx of[-1,1]){
        for(let i=0;i<4;i++)p.add('paintDark',BX(.02,cargoTop-.95,.05),sx*(W/2-.015),(cargoTop+.8)/2,cargoRear+.4+i*(cargoL-.8)/3);
        p.add('plastic',BX(.018,.3,cargoL-.3),sx*(W/2-.01),.98,cargoZ,0,0,0,1,1,1,C.plastic); // rub strip
        p.add(sx<0?'lensAmberL':'lensAmberR',RB(.03,.07,.16,.015),sx*(W/2+.005),.78,cargoRear+.25);
      }
      p.add('paintDark',BX(.03,cargoTop-.9,.03),0,(cargoTop+.8)/2,cargoRear-.015); // rear door seam
      for(const sx of[-1,1]){
        p.add('metal',RB(.05,.3,.04,.015),sx*.14,1.25,cargoRear-.04,0,0,0,1,1,1,C.steel);
        p.add('plastic',RB(.34,.42,.04,.02),sx*(W/2-.28),.42,rz-.52,0,0,0,1,1,1,C.rubber); // mudflap
      }
      if(k==='delivery'){ // r45 rear-door wiper, parked vertical on the right door
        p.tube('plastic',[.34,.92,cargoRear-.035],[.34,1.30,cargoRear-.035],.008,C.plastic,6);
        p.tube('plastic',[.34,1.02,cargoRear-.045],[.34,1.52,cargoRear-.045],.012,C.rubber,6);
      }
      if(k==='delivery'){ // sliding-door outline + side graphic band
        for(const sx of[-1,1]){
          p.add('plastic',BX(.014,1.05,.018),sx*(W/2+.002),1.32,.55,0,0,0,1,1,1,'#15181b');
          p.add('plastic',BX(.014,.018,1.15),sx*(W/2+.002),1.86,-.02,0,0,0,1,1,1,'#15181b');
          p.add('plastic',BX(.014,1.05,.018),sx*(W/2+.002),1.32,-.59,0,0,0,1,1,1,'#15181b'); // r9 sliding-door rear edge
          p.add('plastic',BX(.014,.018,1.15),sx*(W/2+.002),.8,-.02,0,0,0,1,1,1,'#15181b'); // r9 sliding-door sill edge
          p.add('metal',RB(.03,.03,.2,.012),sx*(W/2+.012),1.28,.42,0,0,0,1,1,1,C.chrome);
        }
      }else{ // truck: fuel tank, side guards, steps
        p.add('metal',CY(.21,.21,.95,18),W/2-.24,.48,.35,Math.PI/2,0,0,1,1,1,C.alu);
        for(const sx of[-1,1]){
          p.tube('metal',[sx*(W/2-.02),.55,.9],[sx*(W/2-.02),.55,-.9],.028,C.steel,10);
          p.add('metal',RB(.3,.05,.42,.015),sx*(W/2-.16),.42,cabFront-.55,0,0,0,1,1,1,C.alu);
        }
      }
      this.carInterior(p,W,belt,cabFront-.95,1.02);
    }else{
      // sedan / hatch / SUV / coupe / supercar greenhouse
      const roofY=H-.04;
      const wsBase=low?.72:k==='suv'?1.05:.95;              // windshield base z
      const roofFront=low?.12:k==='suv'?.55:.3;
      const roofRear=k==='hatchback'?-1.05:k==='suv'?-1.55:low?-.62:-.85;
      const glassRear=k==='hatchback'?-1.78:k==='suv'?-1.95:low?-1.35:-1.62;
      p.add('glass',profileGeo([[wsBase,belt-.04],[roofFront+.18,roofY-.05],[roofRear,roofY-.03],[glassRear,belt+.02],[glassRear+.25,belt-.1],[wsBase-.3,belt-.1]],cabW,.055,.12,.15)); // tumblehome
      // roof panel following the arc (3 segments) + shark-fin antenna
      p.add(k==='supercar'?'plastic':'paint',
        profileGeo([[roofFront+.18,roofY-.09],[roofFront+.02,roofY+.005],[(roofFront+roofRear)/2,roofY+.02],[roofRear,roofY],[roofRear-.18,roofY-.08],[roofRear+.08,roofY-.11],[roofFront,roofY-.1]],cabW*.86,.03,.06,.1),
        0,0,0,0,0,0,1,1,1,C.plastic);
      p.add('paint',profileGeo([[roofRear+.26,roofY+.015],[roofRear+.06,roofY+.05],[roofRear-.1,roofY+.015]],.055,.02,.025)); // fin tip ~H+3cm, was H+6.5 (deck-clearance clip)
      // pillars + window chrome + side glass division
      for(const sx of[-1,1]){
        const gx=sx*(cabW/2+.012);
        p.add('paint',sidePanelGeo([[wsBase-.02,belt-.02],[roofFront+.12,roofY-.01],[roofFront+.3,roofY-.02],[wsBase+.16,belt-.02]],sx,.02,cabW*.075),gx,0,0);
        p.add('plastic',BX(.035,roofY-belt,.065),gx-sx*cabW*.037,(roofY+belt)/2,-.18,0,0,sx*.15,1,1,1,C.plastic); // B-pillar leans with tumblehome
        p.add('paint',sidePanelGeo([[roofRear+.02,roofY-.01],[glassRear+.08,belt-.01],[glassRear+.48,belt-.01],[roofRear+.38,roofY-.03]],sx,.02,cabW*.075),gx,0,0); // C-pillar
        if(k==='suv'){ // roof rails + side steps
          p.curve('metal',[[sx*cabW*.42,roofY+.055,.62],[sx*cabW*.42,roofY+.07,-.5],[sx*cabW*.42,roofY+.055,-1.6]],.024,C.alu,10);
          for(const rz2 of[.55,-.5,-1.55])p.add('plastic',BX(.045,.06,.09),sx*cabW*.42,roofY+.03,rz2,0,0,0,1,1,1,C.plastic); // r9 rail feet, rail floated
          p.add('plastic',RB(.16,.05,1.9,.02),sx*(W/2-.02),.34,0,0,0,0,1,1,1,C.plastic); // step tip W/2+6cm, was +10
        }
      }
      // rear spoiler / lip
      if(k==='sportscar')p.add('plastic',RB(W*.82,.045,.3,.02),0,1.0,-L/2+.28,-.1,0,0,1,1,1,C.plastic);
      if(k==='supercar'){
        for(const sx of[-1,1])p.add('plastic',RB(.06,.22,.3,.03),sx*W*.34,.95,-L/2+.42,.25,0,0,1,1,1,C.plastic); // r9 lower wing pylons
        p.add('plastic',RB(W*.88,.045,.4,.02),0,1.08,-L/2+.4,-.12,0,0,1,1,1,C.plastic); // r9 wing below roofline
        for(const sx of[-1,1])p.add('plastic',profileGeo([[.28,.7],[-.18,.74],[-.42,.6],[.02,.54]],.05,.02,.05),sx*(W/2-.01),0,0,0,0,0,1,1,1,'#1a1d20'); // r9 smaller side intake, was black door slab
      }
      if(k==='hatchback')p.add('paint',RB(cabW*.85,.05,.34,.02),0,roofY+.02,roofRear-.12,.22,0,0);
      p.add(k==='supercar'?'plastic':'paint',ELL(),0,roofY-.055,(roofFront+roofRear)/2,0,0,0,cabW*.78,.09,Math.abs(roofFront-roofRear)+.3,
        k==='supercar'?C.plastic:undefined); // crowned roof (r7 scale .15->.09 below)
      for(const sx of[-1,1]){
        const gx=sx*(cabW/2+.018);
        // chrome window surround following the glasshouse curve
        p.curve('metal',[[gx,belt+.03,wsBase-.05],[gx-sx*cabW*.07,roofY-.06,roofFront+.1],[gx-sx*cabW*.075,roofY-.04,(roofFront+roofRear)/2],[gx-sx*cabW*.07,roofY-.07,roofRear+.05],[gx,belt+.03,glassRear+.15]],.011,C.chrome,18);
        // wiper arm + blade parked at the cowl
        p.tube('plastic',[sx*.3,belt+.01,wsBase+.02],[sx*.52,belt+.055,wsBase-.05],.009,C.plastic,6); // r9 wiper parked at cowl
        p.tube('plastic',[sx*.24,belt+.075,wsBase-.09],[sx*.66,belt+.095,wsBase-.13],.013,C.rubber,6); // blade near-horizontal
      }
      // r45 rear wiper (hatch/SUV): the big rear glass was a bare black
      // slab. Arm+blade parked low on the glass slope, washer jet above.
      if(k==='hatchback'||k==='suv'){
        const gy=belt+.10, gz=glassRear+.10;
        p.tube('plastic',[0,gy-.05,gz-.04],[.30,gy+.03,gz+.10],.008,C.plastic,6);
        p.tube('plastic',[-.02,gy+.01,gz+.02],[.42,gy+.10,gz+.17],.012,C.rubber,6);
        p.add('plastic',RB(.05,.02,.03,.008),0,roofY-.06,roofRear-.06,-.4,0,0,1,1,1,C.plastic);
      }
      // rear-window defroster lines
      for(let i=0;i<4;i++){const t=.18+i*.2;
        p.add('metal',BX(cabW*.54,.004,.006),0,belt+.06+(roofY-belt-.12)*t,glassRear+.1+(roofRear-glassRear)*t,0,0,0,1,1,1,'#1c2228');} // r7 defroster inside glass tone, was 3 black vents
      this.carInterior(p,W,belt,wsBase-.28,k==='supercar'?.32:k==='sportscar'?.36:k==='sedan'?.52:k==='hatchback'?.56:k==='suv'?.64:.58,low?.86:k==='sedan'||k==='hatchback'?.92:1); // r9 headrests under roofline
    }

    // ---- front fascia: grille mesh, swept lamps, bumper, intake
    const lampY=van?.98:low?.6:tall?.92:.68, lampX=W*.335, grilleY=van?lampY-.13:lampY-.02;
    if(!low){
      p.add('metal',RB(W*.44,.21,.07,.06),0,grilleY,L/2-.03,0,0,0,1,1,1,C.gunmetal); // grille surround (r7: chrome frame = toy fascia)
      p.add('plastic',RB(W*.39,.17,.08,.05),0,grilleY,L/2-.01,0,0,0,1,1,1,'#101317'); // mesh backing, recessed
      for(let i=0;i<3;i++)p.add('metal',BX(W*.34,.014,.02),0,grilleY-.055+i*.055,L/2+.025,0,0,0,1,1,1,C.gunmetal); // r9 dark horizontal bars, vertical alu teeth = toy radiator
      p.add('metal',TO(.046,.009,Math.PI*2,20),0,grilleY,L/2+.025,0,0,0,1,1,1,C.alu); // emblem ring
      p.add('paintDark',CY(.038,.038,.02,20),0,grilleY,L/2+.02,Math.PI/2,0,0);
      p.add('metal',BX(.014,.07,.014),0,grilleY,L/2+.03,0,0,.5,1,1,1,C.chrome);
      p.add('metal',BX(.014,.07,.014),0,grilleY,L/2+.03,0,0,-.5,1,1,1,C.chrome);
    }else{
      p.add('plastic',ELL(),0,lampY-.2,L/2-.04,0,0,0,W*.66,.17,.14,'#111317'); // low intake mouth, r9 plain dark (fins = teeth)
      p.add('metal',BX(W*.5,.014,.02),0,lampY-.13,L/2+.02,0,0,0,1,1,1,C.gunmetal);
    }
    for(const sx of[-1,1]){
      // r51 swept headlamp: the ellipsoid housing (W*.27 x .17) sat
      // proud of the plan-tapered nose as a black slug at each corner,
      // the DRL tube floated in front of the grille as a white rod
      // (front extremum +3.5cm) and the amber wrap was an orange ball
      // outside the body corner. Housing/reflector are now tapered
      // lofts seated into the nose (outer end smaller + swept back),
      // projectors sit on the reflector face, the DRL follows its top
      // edge, and the amber is a flush corner strip. Lofts also cut
      // ~384 tri/car vs the two ellipsoids per lamp.
      const lampW=W*.215, lampRy=sx*(Math.PI/2+.18), lw=lampW/2-.035; // r54 outer tip .877 vs paint .806: black horn past the tapered corner, shortened flush // loft end caps pull out 35mm; sweep .18 (at .30 the inner corner was the +6.8cm nose extremum)
      // r56 housing/reflector read as small black pods (1920 sedan-front:
      // 13cm tall, reflector #232a31, 7cm projectors lost in the nose).
      // Taller loft sections + lighter smoked reflector + bigger
      // projectors/DRL, same width/tip/front extremum, 0 tri/draw.
      const lampK=low||van?1.14:1.30;
      p.add('plastic',loftGeo([[lw,-.012,.040,.040*lampK,.62],[lw*.44,-.002,.064,.058*lampK,.62],[-lw*.36,.004,.075,.066*lampK,.62],[-lw,0,.050,.058*lampK,.62]],12), // sections descend z (loft winding); lamp scaled to body, was black slug wing
        sx*lampX,lampY,L/2-.05,0,lampRy,0,1,1,1,'#31383f'); // r56 housing grey-black, not a black pod; mid face proud of the nose paint (raycast gate), inner corner +4.1cm
      const reflW=W*.19, rw=reflW/2-.035; // r54 reflector tip inside the housing tip
      p.add('metal',loftGeo([[rw,-.009,.032,.030*lampK*1.05,.62],[rw*.44,-.002,.052,.042*lampK*1.05,.62],[-rw*.36,.003,.060,.048*lampK*1.05,.62],[-rw,0,.042,.042*lampK*1.05,.62]],12),
        sx*lampX,lampY,L/2-.035,0,lampRy,0,1,1,1,'#46525c'); // r56 lighter smoked reflector (was #232a31 black pod); chrome oval = protruding toy eye
      for(const off of[-.105,.06]){
        const px=sx*lampX+sx*off, pz=L/2+(off<0?.005:-.02); // swept face: outer projector sits back
        const pr=low?.043:.048; // r56 projector 7cm -> 9.6cm lens, front extremum held (pz+.02+.5pr <= +4.4cm)
        p.add('metal',TO(pr+.002,.008,Math.PI*2,18),px,lampY-.012,pz+.018,-.05,-sx*.2,0,1,1,1,C.gunmetal);
        p.add('lensHead',CY(pr-.005,pr,.04,16),px,lampY-.012,pz,Math.PI/2-.05,-sx*.2,0);
        p.add('lensHead',SP(.021),px,lampY-.012,pz+.02,0,0,0,1,1,.5);
      }
      p.curve('lensHead',[[sx*(lampX-W*.095),lampY+.062,L/2+.01],[sx*lampX,lampY+.068,L/2-.005],[sx*(lampX+W*.09),lampY+.048,L/2-.07]],.008,undefined,10); // r56 DRL thicker on the taller reflector top edge
      p.add(sx<0?'lensAmberL':'lensAmberR',ELL(),sx*(W/2-.135),lampY-.005,L/2-.15,0,-sx*.45,0,.032,.042,.12); // r54 amber tip .877 was a beak 7cm past paint; seated as a flush wrap sliver (was .10x.075 ball past the corner)
      // fog lamp in its own housing with chrome ring + lower intake mesh
      p.add('plastic',ELL(),sx*W*.36,sill+.22,L/2-.05,0,-sx*.2,0,.2,.11,.11,C.plastic);
      p.add('metal',TO(.046,.008,Math.PI*2,18),sx*W*.36,sill+.22,L/2+.005,0,-sx*.15,0,1,1,1,C.gunmetal); // r51 fog ring seated on its housing
      p.add('lensHead',CY(.042,.046,.04,16),sx*W*.36,sill+.22,L/2-.01,Math.PI/2,-sx*.15,0);
      p.add('glass',ELL(),sx*W*.36,sill+.22,L/2-.025,0,-sx*.15,0,.1,.1,.03); // r51 fog lens front +1cm (was +3.5, proud of the bumper face)
    }
    // lower intake mesh + splitter + chrome lip
    p.add('plastic',RB(W*.6,.13,.07,.035),0,sill+.1,L/2-.01,0,0,0,1,1,1,'#111317'); // r9 plain dark intake, vertical teeth removed
    p.add('plastic',RB(W*.86,low?.1:.12,.14,.05),0,sill+.035,L/2-.06,0,0,0,1,1,1,C.plastic); // splitter / valance, no shelf lip
    p.add('metal',BX(W*.7,.013,.03),0,sill+.1,L/2+.02,0,0,0,1,1,1,C.alu); // splitter lip alu
    if(tall)p.add('metal',RB(W*.55,.16,.06,.03),0,sill+.12,L/2-.01,.25,0,0,1,1,1,C.alu); // skid plate
    p.add('plastic',CY(.035,.035,.015,14),W*.28,sill+.3,L/2+.02,Math.PI/2,0,0,1,1,1,C.plastic2); // tow-eye cover
    this.plateMesh(0,van?.62:low?.32:.44,L/2+.035,false,.5); // r45 tried +2cm: plate sank into the bevelled nose slab, reverted
    // ---- rear fascia
    if(van||k==='pickup'){
      for(const sx of[-1,1]){
        p.add('plastic',RB(.13,.5,.07,.03),sx*(W/2-.14),1.02,-L/2-.01,0,0,0,1,1,1,C.plastic); // r9 rectangular lamp stack, was oval dots
        p.add('lensBrake',RB(.09,.3,.05,.02),sx*(W/2-.14),1.1,-L/2-.025);
        p.add(sx<0?'lensAmberL':'lensAmberR',RB(.09,.09,.05,.02),sx*(W/2-.14),.88,-L/2-.025);
        p.add('lensReverse',RB(.09,.07,.05,.02),sx*(W/2-.14),.76,-L/2-.025); // reverse
      }
    }else{
      // full-width lamp bar: segmented cells proud of the housing face
      // (r28: segments sat 21mm behind it, bar read as a brown stripe),
      // chrome divider, reverse + amber
      p.add('plastic',RB(W*.80,.125,.1,.05),0,rearY-.17,-L/2-.005,0,0,0,1,1,1,C.plastic); // r56 housing slimmer (was a full-width black plate behind the segments, sedan-rear); r51 rear face flush with segments
      // r48 segments sat as three detached red blocks: outer cell edge
      // at .465W hung past the .42W housing AND the plan-tapered paint
      // corner (~.445W), with 13mm black gaps, a 14mm y-stair and
      // .20 rad corner yaw. Cells now pitch .118W at .114W wide (7mm
      // divider lines), outer edge .404W inside the housing, stair
      // halved, corner yaw .12 — one lamp bar with segment lines.
      // Centre cell z unchanged (r46: SUV centre must stay proud).
      for(const sx of[-1,1])for(let i=0;i<3;i++)
        p.add('lensBrake',RB(W*.114,.098,.045,.028),sx*(W*.11+i*W*.118),rearY-.17-i*.003,-L/2-.034+i*.006-(i===1?.001:0),0,sx*(.04+i*.04),0); // r56 segments fill the slimmer housing (checkerboard gaps read at 1920); rear corner -6.07cm with yaw
      p.add('metal',BX(W*.74,.011,.02),0,rearY-.12,-L/2-.052,0,0,0,1,1,1,C.alu); // r56 chrome strip inside the housing top edge
      for(const sx of[-1,1]){
        p.add(sx<0?'lensAmberL':'lensAmberR',RB(.04,.075,.1,.018),sx*W*.395,rearY-.17,-L/2+.005,0,sx*.5,0); // r56 amber wrap strip seated on the corner (was an orange egg proud of the tail face)
        p.add('lensReverse',ELL(),sx*W*.045,rearY-.215,-L/2-.035,0,0,0,.06,.03,.03); // r48 reverse lens below the inner cell (poked through it)
        p.add('lensBrake',RB(.22,.04,.03,.015),sx*W*.36,sill+.26,-L/2-.032); // r45 bumper reflector was tail extremum -6.5cm
      }
      p.add('plastic',BX(.035,.11,.04),0,rearY-.17,-L/2-.03,0,0,0,1,1,1,C.plastic); // r45 divider face -7.2cm -> -5cm
      p.add('metal',TO(.032,.007,Math.PI*2,18),0,rearY-.068,-L/2-.028,0,0,0,1,1,1,C.chrome); // r48 emblem on the rear face (r=.045 at rearY-.02 silhouetted above the deck as a handle)
      for(let i=0;i<4;i++)p.add('metal',BX(.035,.028,.012),-W*.3+i*.055,rearY-.3,-L/2-.05,0,0,0,1,1,1,C.chrome); // model badge
    }
    if(!van&&k!=='pickup'){
      if(low)p.add('paint',ELL(),0,rearY+.004,-L/2+.16,-.12,0,0,W*.54,.038,.19); // r56 ducktail lip ellipsoid with rounded ends (was a flat plate slab on the deck)
      if(k==='sedan'||k==='hatchback')p.add('paint',ELL(),0,rearY+.004,-L/2+.16,-.12,0,0,W*.52,.034,.18); // r56 ducktail lip crowned into the deck (was a 2cm plate floating over it, sedan-rear)
      // r45 trunk shut-line across the deck edge (bare slab read toy)
      p.curve('plastic',[[-W*.34,rearY+.004,-L/2+.19],[0,rearY+.02,-L/2+.135],[W*.34,rearY+.004,-L/2+.19]],.005,'#15181b',12); // r54 shut-line rides the deck crown (was buried at centre)
      p.add('paintDark',ELL(),0,rearY-.46,-L/2+.03,0,0,0,W*.56,.34,.1); // plate recess panel
      p.add('lensHead',BX(.2,.018,.02),0,rearY-.27,-L/2-.035); // r45 plate light was tail extremum -6.5cm
    }
    p.add('plastic',RB(W*.86,low?.14:.16,.16,.05),0,sill+.08,-L/2+.03,0,0,0,1,1,1,C.plastic); // rear valance slimmer
    if(low||k==='sedan')for(let i=0;i<5;i++)p.add('plastic',BX(.028,.14,.2),-W*.24+i*W*.12,sill+.07,-L/2+.05,.15,0,0,1,1,1,'#111317'); // diffuser fins (rear corner -L/2-5.9cm, was -9.9)
    // muffler box + oval chrome tips (dual on sedan/SUV/sport, single van/pickup)
    p.add('metal',ELL(),0,sill+.14,-L/2+.28,0,0,0,W*.5,.2,.42,C.gunmetal);
    const exhaustXs=low||k==='suv'||k==='sedan'||k==='hatchback'?[-W*.34,W*.34]:[-W*.32];
    for(const ex of exhaustXs){
      p.add('metal',CY(.038,.044,.15,18),ex,sill+.15,-L/2+.025,Math.PI/2,0,0,1.25,1,1,C.alu); // r9 brushed tip, seated in valance (was tail extremum -L/2-12.2cm, now -5.3)
      p.add('plastic',CY(.03,.03,.025,16),ex,sill+.15,-L/2-.04,Math.PI/2,0,0,1.25,1,1,'#0b0c0d');
      p.add('metal',TO(.04,.006,Math.PI*2,18),ex,sill+.15,-L/2-.04,0,0,0,1.25,1,1,C.alu);
    }
    this.plateMesh(0,van?.66:rearY-.42,-L/2-.065,true,.5); // r45 tried -4.5cm: plate sank into the bevelled tail slab (rear face ~-6cm), reverted
    // mirrors: sculpted housing, bright chrome face, indicator strip
    const mirrorZ=van?L/2-.75:k==='pickup'?1.42:low?.62:.88, mirrorY=van?1.62:belt+(low?.16:.2); // r9 at A-pillar
    const mirrorX=W/2-.03; // r56 housing 2cm inboard: tip +6.1cm/side cap (was mirror tip +8.5cm/side), inner edge ~1cm off the A-pillar (was +8.1cm tip, far mirror floated detached at 1920)
    for(const sx of[-1,1]){
      // r48 housing was a near-sphere (15x13.5cm) on a 13cm thin stalk
      // with the amber strip floating under it — a lollipop, worst on
      // the far side where stalk+strip detached from the A-pillar.
      // Housing is now wide/flat (19x10.5cm, same tip), inner edge
      // reaches W/2-10.5cm over a thicker stalk, and a plastic sail
      // fills the door->mirror triangle like a real mirror mount.
      p.curve('plastic',[[sx*(van?W/2-.07:cabW/2+.02),mirrorY-.10,mirrorZ+.04],[sx*(W/2-.03),mirrorY-.05,mirrorZ+.01],[sx*(mirrorX-.04),mirrorY-.02,mirrorZ]],van?.026:.03,C.plastic,8);
      p.add('plastic',ELL(),sx*(W/2-.13),mirrorY-.09,mirrorZ+.03,0,0,sx*.45,.045,van?.15:.09,.065,C.plastic); // r56 mirror sail mount stands in the A-pillar triangle down to the belt (was a horizontal black tongue under the housing, sedan-mirror)
      // r51 housing was a symmetric ellipsoid pill and the amber strip
      // protruded 2.1cm in front of its curved lower face (orange
      // tongue). Tapered loft housing (outer end narrower/shorter),
      // glass/plastic shells recessed, strip seated flush.
      const mirHH=van?.13:low?.042:.045; // r54 housing height .104->.09: egg pill read at 1920
      p.add('paint',loftGeo([[.058,-.004,.038,mirHH*.78,.85],[.026,0,.054,mirHH*.96,.85],[-.02,0,.058,mirHH,.85],[-.058,0,.047,mirHH*.92,.85]],14), // caps reach +-.093: tip stays +8.2cm; r54 slimmer depth, wide-flat housing
        sx*mirrorX,mirrorY,mirrorZ,0,sx*(Math.PI/2+.18),0);
      p.add('plastic',ELL(),sx*mirrorX,mirrorY-.006,mirrorZ-.04,0,-sx*.18,0,.17,van?.24:.07,.04,C.plastic); // r54 shell wider/flatter than the paint cap
      p.add('metal',ELL(),sx*mirrorX,mirrorY,mirrorZ-.056,0,-sx*.18,0,.155,van?.21:.058,.018,C.chrome); // r54 glass wide-flat, not an oval egg
      p.add(sx<0?'lensAmberL':'lensAmberR',BX(van?.11:.085,.013,.014),sx*(mirrorX+.005),mirrorY-(van?.11:.028),mirrorZ+.038,0,-sx*.18,0); // r56 indicator seated on the housing face (was an orange tongue past its front curve)
      p.add('lensHead',CY(.014,.014,.012,10),sx*mirrorX,mirrorY-(van?.14:.055),mirrorZ,0,0,0); // puddle light
    }
    // wheels (left side flipped so rim face points outboard)
    for(const sx of[-1,1])for(const az of[fz,rz]){
      const rear=az<0, ww=wheelW*(rear&&low?1.14:1);
      this.addWheel(sx*(W/2-ww/2),wheelR,az,wheelR,ww, // tyre face flush with arch lip (was +2cm proud of body side, first to clip)
        wheelStyle,true,rimColor,!rear,sx<0);
    }
    this.spot(-lampX,lampY,L/2+.08); this.spot(lampX,lampY,L/2+.08);
    this.finish(p);
  }

  /** Cabin interior visible through the tinted glass. */
  private carInterior(p:Parts,W:number,belt:number,dashZ:number,cushionY:number,seatScale=1){
    const seatZ=dashZ-.58;
    this.seatUnit(p,-.42,seatZ,cushionY,C.leather,seatScale); // r9 scaled seat: headrest was through low roof
    this.seatUnit(p,.42,seatZ,cushionY,C.leather,seatScale);
    // dashboard, screen, vents, steering wheel, console
    p.add('interior',RB(W*.8,.2,.36,.07),0,belt-.02,dashZ+.08,-.12,0,0,1,1,1,C.dash);
    p.add('plastic',RB(.34,.2,.025,.015),.02,belt+.1,dashZ-.02,-.28,0,0,1,1,1,'#10161c');
    p.add('glass',RB(.31,.17,.012,.01),.02,belt+.105,dashZ-.035,-.28,0,0);
    for(const sx of[-1,1])p.add('plastic',RB(.17,.05,.03,.015),sx*W*.3,belt+.02,dashZ-.1,-.2,0,0,1,1,1,'#14171a');
    p.tube('plastic',[-.42,belt-.08,dashZ+.02],[-.42,cushionY+.4,dashZ-.3],.028,C.dash,8);
    // Steering wheel (rim/hub/spokes/badge) on a pivot at its centre,
    // rotated about the column axis in updateVisual.
    {const key=`${this.spec.kind}:steerwheel`;
     const wp=new Parts(bucketGeoCache.has(key));
     wp.add('interior',TO(.185,.024,Math.PI*2,26),0,0,0,-1.15,0,0,1,1,1,'#1f2124');
     wp.add('interior',RB(.3,.09,.05,.02),0,0,.005,-1.15,0,0,1,1,1,C.dash);
     for(const a of[-.5,.5,Math.PI])wp.add('interior',RB(.035,.17,.03,.012),
       Math.sin(a)*.085,Math.cos(a)*.085,0,-1.15,0,-a,1,1,1,C.dash);
     wp.add('interior',CY(.032,.032,.02,14),0,0,-.015,-1.15+Math.PI/2,0,0,1,1,1,C.chrome); // badge in interior bucket: one draw for the wheel
     const pivot=new THREE.Group();
     pivot.position.set(-.42,cushionY+.42,dashZ-.33);
     this.body.add(pivot); this.steerWheel=pivot;
     const built=wp.build(pivot,this.mats,this.ownGeos,key,false);
     for(const m of built.values())this.detailMeshes.push(m);}
    p.add('interior',RB(.3,.22,.85,.05),0,cushionY-.02,seatZ+.18,0,0,0,1,1,1,C.dash);
    p.add('metal',CY(.035,.035,.03,12),0,cushionY+.12,seatZ+.42,0,0,0,1,1,1,C.chrome); // shifter knob base
    p.add('interior',RB(W*.72,.09,.3,.03),0,belt-.06,dashZ-.02,0,0,0,1,1,1,C.carpet); // dash top shadow gap filler
    // rear bench (sedan/hatch/SUV) or cab rear panel
    if(this.spec.kind!=='pickup'&&this.spec.kind!=='truck'&&this.spec.kind!=='delivery'&&this.spec.kind!=='sportscar'&&this.spec.kind!=='supercar'){
      p.add('interior',RB(1.25,.15,.5,.06),0,cushionY+.02,seatZ-.95,0,0,0,1,1,1,C.leather2);
      p.add('interior',RB(1.25,.52,.15,.06),0,cushionY+.32,seatZ-1.24,-.18,0,0,1,1,1,C.leather2);
      for(const hx of[-.42,0,.42])p.add('interior',RB(.25,.14,.1,.05),hx,cushionY+.64,seatZ-1.3,-.18,0,0,1,1,1,C.leather2);
    }
    // door cards + headliner hint
    for(const sx of[-1,1])p.add('interior',RB(.05,.5,1.5,.03),sx*(W/2-.14),belt-.32,seatZ-.1,0,0,0,1,1,1,C.fabric);
    // dash stitch line, infotainment UI bars, climate dials
    p.curve('interior',[[-W*.34,belt+.03,dashZ-.06],[0,belt+.05,dashZ-.09],[W*.34,belt+.03,dashZ-.06]],.005,'#7a6a55',10);
    for(let i=0;i<3;i++)p.add('plastic',BX(.24-i*.05,.022,.008),.02,belt+.14-i*.055,dashZ-.048,-.28,0,0,1,1,1,['#2e6f8e','#3f8e5a','#8e6a2e'][i]);
    for(const sx of[-1,1])p.add('metal',CY(.032,.032,.025,16),sx*.22,belt-.12,dashZ-.12,-1.2,0,0,1,1,1,C.alu);
    // seatbelts over the front seats + buckles
    for(const sx of[-1,1]){
      p.curve('plastic',[[sx*.62,cushionY+.62,seatZ-.34],[sx*.44,cushionY+.38,seatZ-.22],[sx*.3,cushionY+.1,seatZ-.05]],.016,'#1c1e20',10);
      p.add('plastic',RB(.05,.07,.03,.01),sx*.28,cushionY+.08,seatZ-.02,0,0,0,1,1,1,'#7e2d24');
    }
    // console cupholders + armrest + door armrests/handles
    for(const dz of[.32,.52])p.add('plastic',TO(.042,.01,Math.PI*2,16),0,cushionY+.1,seatZ+dz,Math.PI/2,0,0,1,1,1,C.plastic);
    p.add('interior',RB(.3,.09,.42,.04),0,cushionY+.12,seatZ-.28,0,0,0,1,1,1,C.leather);
    for(const sx of[-1,1]){
      p.add('interior',RB(.07,.07,.62,.03),sx*(W/2-.17),belt-.34,seatZ+.05,0,0,0,1,1,1,C.leather2);
      p.add('metal',RB(.025,.025,.2,.01),sx*(W/2-.16),belt-.22,seatZ+.3,0,0,0,1,1,1,C.chrome);
    }
  }

  // -------------------------------------------------------------------- boat
  private buildBoat(){
    const s=this.spec, L=s.length, W=s.width, p=this.newParts('body');
    this.wheelRadius=.4;
    this.shadowBlob(L,W+.3,.18);
    // hull from a plan-view (top) extrusion: pointed bow, wide stern, bevelled chines
    const plan=(halfW:number,len:number):[number,number][]=>[
      [-halfW,-len/2],[halfW,-len/2],[halfW*.98,-len*.18],[halfW*.82,len*.22],[halfW*.42,len*.42],[0,len/2],
      [-halfW*.42,len*.42],[-halfW*.82,len*.22],[-halfW*.98,-len*.18]];
    const planGeo=(halfW:number,len:number,depth:number,bevel:number)=>
      cachedGeo(`plan${r3(halfW)},${r3(len)},${r3(depth)},${r3(bevel)}`,()=>{
        const shape=roundedShape(plan(halfW,len),.12);
        const g=mergeVertices(new THREE.ExtrudeGeometry(shape,{depth,bevelEnabled:true,bevelThickness:bevel,bevelSize:bevel*.85,bevelSegments:1,curveSegments:6}));
        g.rotateX(Math.PI/2); // shape XY (x=beam, y=length) -> XZ plan, extrusion -> -Y
        return g;
      });
    p.add('paint',planGeo(W/2-.08,L-.15,.52,.14),0,.72,0);
    p.add('paintDark',planGeo(W/2-.16,L-.3,.3,.12),0,.34,0); // lower hull / waterline band
    p.add('plastic',planGeo(W/2-.2,L-.55,.05,.05),0,.84,0,0,0,0,1,1,1,C.white); // deck cap
    // wood deck planks aft (caulked seams, close tones — alternating
    // wood/woodDark read as toy stripes) + bow planks stepped to the taper
    // (the old 1.1x1.5 bow slab poked its corners out past the hull in air)
    for(let i=0;i<5;i++)p.add('interior',BX(.34,.025,2.6),-.72+i*.36,.9,-1.55,0,0,0,1,1,1,i%2?'#7d6244':'#755a3e');
    p.add('interior',BX(.34,.025,1.5),0,.9,1.8,0,0,0,1,1,1,'#7d6244');
    for(const sx of[-1,1])p.add('interior',BX(.3,.025,1.05),sx*.33,.9,1.6,0,0,0,1,1,1,'#755a3e');
    // Sheer-following tube points, subdivided along each plan edge: feeding
    // CatmullRom the raw plan corners overshot +14cm outboard at the stern
    // quarter (rail to x1.166, rub rail to x1.299 — past the 2.44m boat
    // collision width, one side only) and 18cm aft of the transom.
    const sheerPts=(halfW:number,len:number,y:number):[number,number,number][]=>{
      const pp=plan(halfW,len),out:[number,number,number][]=[];
      for(let i=0;i<pp.length;i++){const a=pp[i],b=pp[(i+1)%pp.length];
        out.push([a[0],y,a[1]]);
        for(const t of[.15,.5,.85])out.push([a[0]+(b[0]-a[0])*t,y,a[1]+(b[1]-a[1])*t]);}
      out.push(out[0]); return out;
    };
    // gunwale rail (tube following the sheer) + stanchions
    p.curve('metal',sheerPts(W/2-.14,L-.35,1.06),.022,C.chrome,32);
    for(const [x,z] of plan(W/2-.14,L-.35))p.tube('metal',[x,.87,z],[x,1.06,z],.013,C.steel,6);
    // console with windshield, wheel, gauges, throttle
    p.add('plastic',RB(1.05,.78,.62,.09),0,1.28,.55,-.1,0,0,1,1,1,'#c9c4b8');
    p.add('plastic',RB(1.0,.16,.5,.05),0,1.66,.48,-.35,0,0,1,1,1,C.dash);
    p.add('glass',RB(1.08,.4,.025,.06),0,1.82,.7,-.48,0,0); // r9 lower windshield sail
    p.add('metal',RB(1.16,.045,.05,.015),0,2.02,.63,-.42,0,0,1,1,1,C.chrome);
    p.add('interior',TO(.21,.026,Math.PI*2,26),-.32,1.62,.18,-1.05,0,0,1,1,1,'#23262a');
    p.tube('plastic',[-.32,1.5,.38],[-.32,1.6,.2],.03,C.dash,8);
    for(const gx of[.08,.3])p.add('plastic',CY(.055,.055,.025,16),gx,1.7,.4,-.9,0,0,1,1,1,'#16222a');
    p.add('plastic',RB(.09,.2,.3,.03),.58,1.45,.3,0,0,0,1,1,1,C.plastic);
    p.tube('metal',[.58,1.55,.3],[.58,1.72,.22],.014,C.chrome,8);
    p.add('plastic',SP(.035),.58,1.74,.21,0,0,0,1,1,1,C.rubber);
    // helm seats on pedestals + stern bench
    for(const sx of[-.42,.42]){
      p.add('metal',CY(.07,.09,.3,14),sx,.88,-.55,0,0,0,1,1,1,C.alu);
      this.seatUnit(p,sx,-.55,1.02,'#37474e',.92); // r9 helm seat not a teal throne (headrest was 2.09m)
    }
    p.add('interior',RB(1.7,.16,.55,.06),0,1.02,-2.35,0,0,0,1,1,1,'#37474e');
    p.add('interior',RB(1.7,.55,.14,.06),0,1.32,-2.62,-.15,0,0,1,1,1,'#37474e');
    // outboard motor: cowling, shaft, fin, propeller
    p.add('plastic',RB(.52,.72,.66,.16),0,1.12,-L/2-.28,0,0,0,1,1,1,'#22262b');
    p.add('paint',RB(.54,.16,.6,.06),0,1.38,-L/2-.28);
    p.add('plastic',RB(.16,.85,.3,.05),0,.42,-L/2-.3,.08,0,0,1,1,1,'#2c3137');
    p.add('metal',RB(.04,.3,.55,.02),0,.06,-L/2-.42,.1,0,0,1,1,1,C.gunmetal);
    for(let i=0;i<3;i++){
      const a=i/3*Math.PI*2;
      p.add('metal',RB(.02,.3,.13,.03),Math.cos(a)*.13,.16+Math.sin(a)*.13,-L/2-.62,0,.5,a,1,1,1,C.alu);
    }
    p.add('metal',CY(.05,.05,.12,12),0,.16,-L/2-.6,Math.PI/2,0,0,1,1,1,C.gunmetal);
    // cleats, nav lights, anchor roller
    for(const sx of[-1,1]){
      p.add('metal',RB(.2,.04,.05,.015),sx*(W/2-.3),.92,-2.6,0,0,0,1,1,1,C.chrome); // seated on deck, was floating 8cm
      // nav light on the bow rail line (was x±.93/z2.2: 46cm outboard of
      // the tapered bow, floating in air beside the hull)
      p.add(sx<0?'lensBrake':'lensNav',RB(.07,.06,.12,.02),sx*.86,1.0,1.2); // r37 port red / starboard green (was amber, blinking with the indicator)
    }
    p.add('metal',RB(.12,.06,.5,.02),0,.9,L/2-.22,0,0,0,1,1,1,C.steel); // anchor roller seated on bow deck
    // rub rail on the hull's upper chamfer (y.78: chamfer surface sits at
    // plan+.06 there; at the old y.62 the tube hovered 7-13cm off the slab
    // side) + hanging fenders + windshield frame + swim ladder
    p.curve('paintDark',sheerPts(W/2-.02,L-.25,.78),.028,undefined,36);
    for(const sx of[-1,1])for(const fz2 of[-1.6,.2]){
      p.tube('plastic',[sx*(W/2-.12),1.04,fz2],[sx*(W/2-.01),.78,fz2],.008,C.rubber,6);
      // fender outer face x±1.215, inside the 2.44m collision width
      // (was ±1.285: 6.5cm/side of fender clipped through piers)
      p.add('plastic',ELL(),sx*(W/2-.01),.58,fz2,0,0,0,.15,.42,.17,'#274b66');
    }
    for(const sx of[-1,1])p.tube('metal',[sx*.53,1.68,.82],[sx*.53,2.0,.64],.018,C.chrome,8);
    p.add('plastic',RB(.5,.06,.3,.02),0,1.5,-L/2-.28,0,0,0,1,1,1,C.plastic); // outboard top vent
    for(let i=0;i<3;i++)p.add('plastic',BX(.4,.015,.04),0,1.53,-L/2-.38+i*.1,0,0,0,1,1,1,'#101214');
    for(const sx of[-1,1])p.tube('metal',[sx*.18,.75,-L/2-.05],[sx*.18,.15,-L/2-.18],.014,C.steel,8);
    for(let i=0;i<3;i++)p.tube('metal',[-.18,.62-i*.2,-L/2-.09-i*.04],[.18,.62-i*.2,-L/2-.09-i*.04],.012,C.steel,8);
    this.plateMesh(-.62,.72,-L/2-.06,true,.5); // offset on transom: centred plate sat inside the outboard cowling, invisible
    this.spot(0,1.5,1.2);
    this.finish(p);
  }

  // --------------------------------------------------------------------- API
  /** Retint the two paint materials in place. Colour never reaches the
   *  geometry (paint buckets have no vertex colours), so the old full
   *  rebuild per recolour — re-merge paint shell, recreate every mesh/
   *  material/wheel/plate, re-upload to GPU, ~3.6ms for a sedan on this
   *  VM and more on the weak target machine — bought nothing. It also
   *  reset dynamic visual state, which r23 then had to save/restore
   *  around the rebuild; a retint cannot blink by construction. */
  private retint(color:string){
    this.color=color;
    const c=muted(color);
    (this.mats.paint as THREE.MeshPhysicalMaterial).color.copy(c);
    (this.mats.paintDark as THREE.MeshPhysicalMaterial).color.copy(c).multiplyScalar(.55);
  }
  setColor(color:string,force=false){
    if(!force){ if(color!==this.color)this.retint(color); return; }
    // force = explicit full rebuild (e.g. wheelStyle changed): state
    // save/restore below keeps it from blinking (r23).
    this.color=color;
    const pos=this.group.position.clone(), rotY=this.group.rotation.y, rotZ=this.group.rotation.z;
    // Rebuild used to reset all dynamic visual state: wheels snapped
    // to angle 0, steered front wheels straightened, body pitch/roll
    // zeroed and lit headlights/brake lenses went dark until the next
    // updateVisual — a remote appearance sync on a moving car at night
    // visibly blinked. LOD state reset too, so a far car regained its
    // interior/trim/hi-rims for the frames before the hook refired.
    // Same kind rebuilds the same counts, so index restore is exact.
    const wheelRot=this.wheels.map(w=>w.rotation.x);
    const frontQuat=this.frontWheels.map(f=>f.quaternion.clone());
    const steerWheelQuat=this.steerWheel?.quaternion.clone();
    const bodyRotX=this.body.rotation.x, bodyRotZ=this.body.rotation.z,
      bodyY=this.body.position.y;
    const lightState=this.headlights.map(l=>({visible:l.visible,
      intensity:l.intensity,angle:l.angle}));
    const brakeGlow=(this.mats.lensBrake as THREE.MeshStandardMaterial).emissiveIntensity;
    const headGlow=(this.mats.lensHead as THREE.MeshStandardMaterial).emissiveIntensity;
    const amberGlow=[(this.mats.lensAmberL as THREE.MeshStandardMaterial).emissiveIntensity,
      (this.mats.lensAmberR as THREE.MeshStandardMaterial).emissiveIntensity];
    const reverseGlow=(this.mats.lensReverse as THREE.MeshStandardMaterial).emissiveIntensity;
    const lod={detailOn:this.detailOn,rimFar:this.rimFar,
      castTier:this.castTier,trimOn:this.trimOn};
    this.teardown(); this.group.clear();
    this.wheels=[]; this.frontWheels=[]; this.brakeLights=[]; this.headlights=[];
    this.build();
    this.group.position.copy(pos); this.group.rotation.y=rotY; this.group.rotation.z=rotZ;
    this.wheels.forEach((w,i)=>{if(wheelRot[i]!==undefined)w.rotation.x=wheelRot[i];});
    this.frontWheels.forEach((f,i)=>{if(frontQuat[i])f.quaternion.copy(frontQuat[i]);});
    if(this.steerWheel&&steerWheelQuat)this.steerWheel.quaternion.copy(steerWheelQuat);
    this.body.rotation.x=bodyRotX; this.body.rotation.z=bodyRotZ;
    this.body.position.y=bodyY;
    this.headlights.forEach((l,i)=>{const s=lightState[i]; if(!s)return;
      l.visible=s.visible; l.intensity=s.intensity; l.angle=s.angle;});
    (this.mats.lensBrake as THREE.MeshStandardMaterial).emissiveIntensity=brakeGlow;
    (this.mats.lensHead as THREE.MeshStandardMaterial).emissiveIntensity=headGlow;
    (this.mats.lensAmberL as THREE.MeshStandardMaterial).emissiveIntensity=amberGlow[0];
    (this.mats.lensAmberR as THREE.MeshStandardMaterial).emissiveIntensity=amberGlow[1];
    (this.mats.lensReverse as THREE.MeshStandardMaterial).emissiveIntensity=reverseGlow;
    this.detailOn=lod.detailOn; this.rimFar=lod.rimFar;
    this.castTier=lod.castTier; this.trimOn=lod.trimOn;
    for(const m of this.detailMeshes)m.visible=lod.detailOn;
    for(const p of this.rimPairs){p.hi.visible=!lod.rimFar;p.lo.visible=lod.rimFar;}
    for(const m of this.trimMeshes)m.visible=lod.trimOn;
    for(const m of this.detailCasters)m.castShadow=lod.castTier===0;
    for(const m of this.shellCasters)m.castShadow=lod.castTier<2;
  }
  setPlate(plate:string){const p=normalizePlate(plate)||'VD-2026';
    if(p===this.plate)return;this.plate=p;
    // Swap the shared plate material on the existing plate meshes —
    // a plate change used to force the same full rebuild as a recolour.
    const mat=this.plateMaterial(p);
    for(const m of this.plateMeshes)m.material=mat;}
  /** Colour+plate applied in place (retint + plate-material swap);
   *  nothing at all when neither changed. */
  setAppearance(color?:string,plate?:string){
    const c=color||this.color,p=plate===undefined?this.plate:(normalizePlate(plate)||'VD-2026');
    if(c!==this.color)this.retint(c);
    if(p!==this.plate)this.setPlate(p);}
  /** realLights caps how many headlamps are actual SpotLights (the rest
   *  stay emissive lenses only). Every visible SpotLight joins the
   *  fragment loop of EVERY standard material in the scene, so a night
   *  pursuit (player 2 + police 2/unit + rival 2) taxed the whole frame
   *  and each count change swapped every program variant. The player's
   *  own car keeps both beams; AI cars get one wider, brighter beam —
   *  indistinguishable past a few metres, half the light-loop cost. */
  updateVisual(dt:number,braking:boolean,lightsOn:boolean,realLights=2){
    // One NaN dt/speed/steer (bad rAF diff, physics hiccup) poisoned
    // clock + wheel/body rotation permanently: every later += kept
    // NaN and the vehicle rendered with a NaN matrix (invisible).
    if(!Number.isFinite(dt)||dt<0)dt=0;
    // Bound the finite-but-absurd too: one huge dt (tab-resume diff
    // reaching a caller that forgot its cap) spun wheels/clock to
    // Infinity, and sin(Infinity) then NaN-poisoned body.position.y
    // for good. 0.5s is the largest animDt any caller legitimately
    // passes (Game's cap), so real motion is untouched.
    dt=Math.min(dt,.5);
    // Steer is normalized [-1,1] at every input path, but a garbage
    // remote/traffic value of 3 leaned a bike 82 degrees (near flip)
    // and yawed car front wheels 245 degrees. Speed likewise: visual
    // spin/roll only ever need a margin over the spec top speed
    // (upgrades/downhill), not an unbounded network number.
    const speedCap=this.spec.maxSpeed*1.6+5;
    const speed=Number.isFinite(this.speed)
      ?THREE.MathUtils.clamp(this.speed,-speedCap,speedCap):0;
    const steer=Number.isFinite(this.steer)
      ?THREE.MathUtils.clamp(this.steer,-1,1):0;
    realLights=Number.isFinite(realLights)
      ?Math.max(0,Math.floor(realLights)):2;
    this.clock+=dt;
    const spin=speed*dt/Math.max(.12,this.wheelRadius);
    // Wrap the angle: unbounded rotation.x grows ~100rad/s at speed, so
    // a long session carried a huge float into every wheel matrix.
    for(const w of this.wheels)
      w.rotation.x=(w.rotation.x+spin*(w.userData.spin??1))%(Math.PI*2);
    // Car lock .38 (was .42): with the tyre face now flush with the arch
    // lip, the steered front corner still swings ~11cm past the body side
    // (mirror plane) — .42 put it 13cm+ out, clipping walls/other cars
    // the spec-width collision said were clear while parking at full lock.
    const steerAngle=this.spec.wheels===2?.5:.38;
    for(const f of this.frontWheels){
      const rake=f.userData.rake??0, yaw=(f.userData.baseYaw??0)+steer*steerAngle;
      if(rake){ // rotate about the raked fork axis (0,cos,-sin), not vertical
        _q.setFromAxisAngle(_p.set(0,Math.cos(rake),-Math.sin(rake)),yaw);
        f.quaternion.copy(_q);
      }else f.rotation.y=yaw;
    }
    // Steering wheel follows the same steer input (~2.3 rad at full
    // lock, clockwise for a right turn as seen by the driver).
    if(this.steerWheel)this.steerWheel.quaternion
      .setFromAxisAngle(Vehicle.steerWheelAxis,steer*2.3);
    const boat=this.spec.kind==='boat';
    const brakeMat=this.mats.lensBrake as THREE.MeshStandardMaterial;
    // r37 boat: lensBrake is the port nav lamp — steady with the lights,
    // not a brake lamp (braking lit it, cruising left it at .1).
    brakeMat.emissiveIntensity=boat?(lightsOn?2.2:.12):braking?2.4:.1;
    (this.mats.lensNav as THREE.MeshStandardMaterial).emissiveIntensity=
      boat&&lightsOn?2.2:.12;
    const headMat=this.mats.lensHead as THREE.MeshStandardMaterial;
    headMat.emissiveIntensity=lightsOn?2.1:.08;
    // r34 indicators: blink the turning side only (steer>0 = left, the
    // A-key convention; driver seat x<0). Rolling turns and lane changes
    // trigger at |steer|>.32, a held full lock at a junction also blinks
    // standing still. 0.9s period, ~55% duty like a real flasher relay.
    this.indicator=!boat&&((Math.abs(steer)>.32&&Math.abs(speed)>.4)||Math.abs(steer)>.62)
      ?Math.sign(steer):0; // boats have no indicators: nav lamps stay steady
    const blinkOn=(this.clock%.9)<.5;
    (this.mats.lensAmberL as THREE.MeshStandardMaterial).emissiveIntensity=
      this.indicator>0&&blinkOn?2.8:.16;
    (this.mats.lensAmberR as THREE.MeshStandardMaterial).emissiveIntensity=
      this.indicator<0&&blinkOn?2.8:.16;
    this.reversing=speed<-.25;
    (this.mats.lensReverse as THREE.MeshStandardMaterial).emissiveIntensity=
      this.reversing?2.4:.05;
    for(let i=0;i<this.headlights.length;i++){const l=this.headlights[i];
      const on=lightsOn&&i<realLights;
      // Single-beam mode compensates with a wider cone + more intensity
      // so the road pool keeps its size/brightness.
      const single=realLights===1&&this.headlights.length>1;
      l.intensity=on?(single?50:36):0;
      l.angle=single?.58:.47;
      l.visible=on;}
    // suspension: pitch under accel/brake, roll in corners, small road bob
    const accel=dt>0?THREE.MathUtils.clamp((speed-this.prevSpeed)/dt,-16,16):0;
    this.prevSpeed=speed;
    const bike=this.spec.wheels===2;
    // r37 bike brake dive: forks compress far more than car suspension
    // (shared .04 cap read as a rigid plank under hard braking).
    const targetPitch=boat?0
      :THREE.MathUtils.clamp(-accel*(bike?.0052:.0032),bike?-.07:-.04,bike?.07:.04);
    const targetRoll=bike||boat?0:steer*THREE.MathUtils.clamp(speed/22,-1,1)*.032;
    const ease=1-Math.exp(-dt*6);
    if(boat){
      // r37 wave field: a moored boat sat dead still (heave/pitch/roll
      // all 0 at rest, 13mm road-bob at cruise). Spatial phase so a
      // row of moored boats does not bob in sync; amplitude fades as
      // the hull planes, bow rises with speed, heel in a turn.
      const ph=this.clock*1.05+this.group.position.x*.16+this.group.position.z*.11;
      const k=THREE.MathUtils.clamp(Math.abs(speed)/14,0,1);
      const pitchT=Math.cos(ph)*.016*(1-.5*k)
        -(speed>0?.03*k:-.012*k)-accel*.0012;
      const rollT=Math.sin(ph*.83+2.1)*.022*(1-.45*k)+steer*k*.07;
      this.body.rotation.x+=(pitchT-this.body.rotation.x)*ease;
      this.body.rotation.z+=(rollT-this.body.rotation.z)*ease;
      this.body.position.y=Math.sin(ph)*.042*(1-.55*k)
        +Math.sin(ph*2.7+1.3)*.008*(.4+k); // chop on the swell
    }else{
      this.body.rotation.x+=(targetPitch-this.body.rotation.x)*ease;
      this.body.rotation.z+=(targetRoll-this.body.rotation.z)*ease;
      const road=Math.sin(this.clock*(7+Math.abs(speed)*1.1))*Math.min(.011,Math.abs(speed)*.00055);
      const idle=bike&&Math.abs(speed)<.6?Math.sin(this.clock*43)*.0016:0;
      this.body.position.y=road+idle;
    }
    this.group.rotation.z=bike
      // signed speed: reversing leans a touch the other way, not into
      // the steer like forward cornering (r37)
      ?THREE.MathUtils.lerp(this.group.rotation.z,-steer*THREE.MathUtils.clamp(speed/18,-.3,1)*.48,Math.min(1,dt*5)) // dt up to .5 (animDt cap): factor 2.5 overshot lean past target to the other side
      :0;
  }
  /**
   * Seat anchor for the 1.86 m character in its 'drive'/'passenger' pose
   * (hips sit ~0.47 m above the group origin, pelvis underside ~0.33 m).
   * Values place the pelvis on the cushion while keeping the crown
   * (origin + 1.39 m) under each roofline.
   */
  /** Pass `out` on per-step paths (player/remote seat sync at 60Hz). */
  seatPosition(seat:number,out=new THREE.Vector3()){
    const driver=seat===0;
    switch(this.spec.kind){
      case 'bicycle': out.set(0,.61,-.3); break;
      case 'motorbike': out.set(0,driver?.485:.555,driver?-.08:-.62); break;
      case 'scooter': out.set(0,driver?.44:.51,driver?-.05:-.6); break;
      case 'sportbike': out.set(0,driver?.52:.6,driver?-.18:-.68); break;
      case 'dirtbike': out.set(0,driver?.59:.65,driver?-.12:-.62); break;
      case 'boat': out.set(driver?-.42:.42,.9,-.55); break;
      case 'sedan': out.set(driver?-.42:.42,.0,.02); break;
      case 'hatchback': out.set(driver?-.42:.42,.05,.02); break;
      case 'suv': out.set(driver?-.44:.44,.26,.19); break;
      case 'pickup': out.set(driver?-.44:.44,.3,.42); break;
      case 'sportscar': out.set(driver?-.42:.42,-.12,-.14); break;
      case 'supercar': out.set(driver?-.42:.42,-.2,-.14); break;
      case 'truck': out.set(driver?-.46:.46,.68,1.15); break;
      case 'delivery': out.set(driver?-.46:.46,.58,.64); break;
      default: out.set(0,0,0);
    }
    // r37: the rider anchor must ride the visual body. A leaning bike
    // left the pelvis up to 25 cm sideways off the saddle (seat offset
    // was yaw-only while the group rolls); a bobbing boat heaved the
    // cushion through the sitter. Rotate/offset the anchor with the
    // same lean/heave the meshes get. At rest both are 0: unchanged.
    if(this.spec.wheels===2&&this.group.rotation.z){
      const lz=this.group.rotation.z,c=Math.cos(lz),sn=Math.sin(lz);
      const x=out.x*c-out.y*sn; out.y=out.x*sn+out.y*c; out.x=x;
    }else if(this.spec.kind==='boat'){
      out.y+=this.body.position.y
        +Math.sin(this.body.rotation.z)*out.x
        -Math.sin(this.body.rotation.x)*out.z;
    }
    return out;
  }
  private teardown(){
    this.ownGeos.forEach(g=>g.dispose()); this.ownGeos=[];
    this.ownMats.forEach(m=>m.dispose()); this.ownMats=[];
    this.ownTex.forEach(t=>t.dispose()); this.ownTex=[];
  }
  dispose(){this.teardown();}
}
