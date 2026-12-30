// VELOURA: AFTERLIGHT — shared client/server protocol.
//
// Compatibility contract: message `type` strings and snapshot fields below are
// consumed by the shipped client (src/net/client.ts, src/game/Game.ts) and by
// saved data (localStorage reconnect token per room code). Only ADD optional
// fields; never rename/remove existing ones without a client migration.
//
// Voice / TURN: media is peer-to-peer WebRTC; this server only relays the
// `signal` messages (offer/answer/ICE/bye, plus the shared waypoint — see
// sanitizeSignalData below). STUN alone cannot traverse strict /
// symmetric NAT on two real networks. Production voice therefore needs a TURN
// relay configured at CLIENT BUILD time (Vite env, read in src/net/client.ts):
//   VITE_TURN_URL        e.g. turn:turn.example.com:3478?transport=udp
//                        (also add a turns:...:5349 entry for TLS-only networks)
//   VITE_TURN_USERNAME   TURN username
//   VITE_TURN_CREDENTIAL TURN credential
// Setting TURN_* on the game server alone does nothing: the browser never
// sees server env. Because VITE_* values are embedded in the public client
// bundle, do NOT use a long-lived static TURN password — issue short-lived
// ephemeral credentials (coturn `use-auth-secret` / REST API style) so a
// leaked bundle cannot be used as a free relay forever.

export type Vec3 = { x: number; y: number; z: number };
export type Appearance = { skin: string; hair: string; hairStyle: number; face: number; shirt: string; pants: string; shoes: string; hat: number; glasses: number; backpack: number; accessory: number };
export const defaultAppearance: Appearance = { skin:'#c98d64', hair:'#241a16', hairStyle:0, face:0, shirt:'#e8e3d8', pants:'#26384f', shoes:'#f2f2f2', hat:0, glasses:0, backpack:1, accessory:0 };
export type PlayerState = { id:string; name:string; avatar:string; appearance:Appearance; ready:boolean; mic:boolean; ping:number; connected:boolean; host:boolean; pos:Vec3; yaw:number; speed:number; anim:string; vehicleId:string|null; seat:number; seq:number; money:number; xp:number; level:number; hidden?:boolean;
  /** SHA-256 of the player's persistent room token (never the token itself).
   *  Lets either client build a complete room backup that can restore both
   *  seats after a server restart; the hash alone cannot authenticate. */
  tokenHash?:string;
  /** Seat owner explicitly left: the seat is claimable by a new partner.
   *  Carried in snapshots so a client backup preserves claimability after
   *  a restore (a merely disconnected seat stays held for its token). */
  left?:boolean };
export type VehicleState = { id:string; kind:string; pos:Vec3; yaw:number; speed:number; steer:number; driver:string|null; passenger:string|null; color:string; plate:string; health:number;
  /** Fictional stolen-vehicle state. Optional for old snapshots/backups.
   *  `soldUntil` hides a canonical parked vehicle until it respawns;
   *  dynamic traffic vehicles are removed instead of carrying it. */
  stolen?:boolean; stolenBy?:string; sourceId?:string; heat?:number;
  condition?:number; soldUntil?:number };
export type MissionState = { id:string; title:string; stage:number; objective:string; target:Vec3; progress:number; completed:string[]; reward:number; choice?:string };
export type RoomSnapshot = { type:'snapshot'; tick:number; serverTime:number; code:string; roomName:string; locked:boolean; players:PlayerState[]; vehicles:VehicleState[]; mission:MissionState; world:{time:number; weather:string; npcSeed:number}; events:string[];
  /** Persistent-room revision (monotonic per room) + last save time. Clients
   *  keep a local backup keyed by code and present it on join so the room
   *  can be recreated with the same code after a server restart. */
  version?:number; savedAt?:number; persistent?:boolean;
  /** Incarnation id of this room code. A code recreated after an explicit
   *  forget gets a NEW epoch, so a stale save/backup from the previous
   *  incarnation can never overwrite (or resurrect) the new one. */
  roomEpoch?:string;
  /** Co-op progress de-duplication keys, so a client backup preserves
   *  campaign/heist/story anti-duplicate state across a restore. */
  progressKeys?:string[];
  /** Real stamps for the server-reserved cooldown keys (chop:/heist-bank:)
   *  riding progressKeys. Key names alone forced the client backup to
   *  guess the stamp: Date.now() restarted the full cooldown on every
   *  restore, while preserving the first-seen stamp hid a later refresh
   *  of the same key (round 50). Optional: older servers omit it. */
  reservedProgressStamps?:{key:string; at:number}[];
  /** Seat that founded the room (round 47). Live host migrates to whoever
   *  is connected, so the host flag alone cannot identify the founding
   *  host after a promotion + restart — a promoted guest restored as
   *  "founding" gained vehicle-sync/host-field restore authority. The
   *  client backup carries it so a server-lost restore keeps it too. */
  foundingHostId?:string };
export type ClientMessage =
 | {type:'create'; name:string; avatar:string; appearance:Appearance; roomName:string; code?:string; persistent?:boolean}
 | {type:'join'; code:string; name:string; avatar:string; appearance:Appearance; reconnectToken?:string; restore?:RoomRestoreData}
 | {type:'ready'; ready:boolean} | {type:'lock'; locked:boolean} | {type:'mic'; mic:boolean}
 | {type:'input'; seq:number; pos:Vec3; yaw:number; speed:number; anim:string; vehicleId:string|null; seat:number; vehicle?:{pos:Vec3;yaw:number;speed:number;steer:number}}
 | {type:'interact'; target:string; action:string; data?:Record<string,unknown>}
 | {type:'housing'; data:HousingSyncData}
 | {type:'appearance'; appearance:Appearance}
 | {type:'ping'; t:number; lastPing?:number} | {type:'signal'; data:unknown}
 | {type:'room-snapshot'; snapshot:RoomWorldSnapshotV1}
 | {type:'leave'; forget?:boolean};
export type ServerMessage = RoomSnapshot
 | {type:'welcome'; playerId:string; code:string; reconnectToken:string; host:boolean; resumed?:boolean; restored?:boolean; roomVersion?:number; persistent?:boolean;
    /** Where the server persists this room: 'supabase' when the server-only
     *  Supabase env is configured, otherwise 'local' (server disk + client
     *  backup). Informational only — never carries a URL or any key. */
    persistence?:PersistenceMode}
 | {type:'error'; message:string; code?:string}
 | {type:'pong'; t:number; serverTime:number}
 | {type:'signal'; from:string; data:unknown}
 | {type:'housing'; from:string; data:HousingSyncData}
 | {type:'room-snapshot'; snapshot:RoomWorldSnapshotV1; conflicts?:string[]}
 | {type:'notice'; message:string};

export type PersistenceMode = 'supabase' | 'local';
export const MAX_PLAYERS = 2;
/** How long a disconnected player's seat (and vehicle seat) is held for reconnect. */
export const RECONNECT_GRACE_MS = 120_000;
/** Weather values the server will ever put in a snapshot (client UI + ambient rotation). */
export const WEATHER_KINDS = ['nắng nhẹ','nhiều mây','mưa nhẹ','mưa lớn','bão','hoàng hôn trong'] as const;
/** World clock rate shared by solo client and room server: game-hours per
 * real second (full day = 4000 s). Solo used 0.006 while the server used
 * 0.00055/0.066 = 0.00833, so a day online ran 39% faster than solo and
 * NPC schedules/traffic peaks drifted against the player's expectations. */
export const WORLD_HOURS_PER_SECOND = 0.006;
/** Natural weather rotation pool (weighted), shared solo/online. Storm
 * ('bão') is manual-only and always rotates out again; the server pool
 * used to lack 'mưa lớn' entirely and flipped weather every ~95 s. */
export const WEATHER_ROTATION = ['nắng nhẹ','nắng nhẹ','nhiều mây','mưa nhẹ','mưa nhẹ','mưa lớn'] as const;
/** World bounds shared by client movement clamping and server validation. */
export const WORLD_LIMIT = 1150;

export const ROOM_CODE_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeRoomCode(random:()=>number=Math.random){let s='';for(let i=0;i<6;i++){const r=random();const idx=isFiniteNumber(r)?clamp(Math.floor(r*ROOM_CODE_ALPHABET.length),0,ROOM_CODE_ALPHABET.length-1):0;s+=ROOM_CODE_ALPHABET[idx];}return s;}
/** Canonical room code from however the player typed/pasted it: fullwidth
 *  IME output (ＡＢＣ２３４), grouped forms (abc-234, ABC 234) and zero-width
 *  paste junk all mean the same code. Client join stripped separators
 *  while the server rejected them, and fullwidth was rejected by both —
 *  one shared normalizer keeps every entry point (create/join/restore/
 *  welcome) agreeing on the stored ASCII code. Other punctuation is NOT
 *  stripped: ABC!234 is a typo to surface, not a code to guess at. */
export function normalizeRoomCode(v:unknown):string{
  return typeof v==='string'
    ? v.normalize('NFKC').replace(/[\s\-_.\u200b-\u200d\ufeff]/g,'').toUpperCase()
    : '';
}
export function isRoomCode(v:unknown):v is string{return /^[A-HJ-NP-Z2-9]{6}$/.test(normalizeRoomCode(v));}
export function clamp(v:number,a:number,b:number){return Math.max(a,Math.min(b,v));}
export function lerp(a:number,b:number,t:number){return a+(b-a)*t;}
/** Monotonic milliseconds for in-process durations (rate windows,
 *  cooldowns, reconnect/flap windows, retry backoff). Wall-clock
 *  Date.now() steps (NTP correction, VM resume, manual clock change)
 *  must not stretch or collapse those: a step BACK left every rate
 *  window's start in the future, so the window never reset and the
 *  budget stayed exhausted for the whole step (join/create/msg locks,
 *  cloud retry paused, restore window extended); a step FORWARD
 *  expired the client's reconnect window instantly. Persisted /
 *  cross-process timestamps (retention, soldUntil, chop progress,
 *  savedAt) stay wall-clock — they must survive restarts. Values from
 *  this clock are only comparable within the same process/session. */
export function monotonicNowMs():number{
  return typeof performance!=='undefined'&&typeof performance.now==='function'
    ? performance.now() : Date.now();
}
/** Rate-budget identity for an IP address. IPv6 customers are normally
 *  delegated a whole /64 (a household, a VPS), so keying budgets by the
 *  full address let one machine rotate its low 64 bits and mint a
 *  fresh per-IP budget per socket — verified round 38: 35 room creates
 *  in a minute from one /64 against a 30/min/IP cap, and the per-IP
 *  socket cap rotated away the same way. IPv6 keys collapse to the
 *  /64 prefix; IPv4-mapped IPv6 collapses to the IPv4 address; plain
 *  IPv4 (household NAT) and unparseable values pass through trimmed. */
export function ipBudgetKey(ip:unknown):string{
  const raw=typeof ip==='string'?ip.trim().toLowerCase():'';
  if(!raw)return 'unknown';
  const noZone=raw.split('%')[0];
  if(!noZone.includes(':'))return noZone.slice(0,64);
  // IPv4-mapped/compatible tail (::ffff:1.2.3.4) is the IPv4 budget.
  const v4=noZone.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  let addr=noZone;
  if(v4){
    const parts=v4[1].split('.').map(Number);
    if(parts.every(p=>p>=0&&p<=255)){
      const head=noZone.slice(0,noZone.length-v4[1].length);
      if(head==='::ffff:'||head==='::')return v4[1];
      addr=head+((parts[0]<<8)|parts[1]).toString(16)+':'+((parts[2]<<8)|parts[3]).toString(16);
    }
  }
  const [left,right]=addr.split('::');
  const head=left?left.split(':').filter(Boolean):[];
  const tail=right!==undefined&&right?right.split(':').filter(Boolean):[];
  const groups=right!==undefined
    ? [...head,...Array(Math.max(0,8-head.length-tail.length)).fill('0'),...tail]
    : head;
  if(groups.length!==8||groups.some(g=>!/^[0-9a-f]{1,4}$/.test(g)))return noZone.slice(0,64);
  return groups.slice(0,4).map(g=>parseInt(g,16).toString(16)).join(':')+'::/64';
}
export function angleLerp(a:number,b:number,t:number){let d=(b-a)%(Math.PI*2);if(d>Math.PI)d-=Math.PI*2;if(d<-Math.PI)d+=Math.PI*2;return a+d*t;}

// --- Validation helpers (server must never trust wire shapes) ---

export function isFiniteNumber(v:unknown):v is number{return typeof v==='number'&&Number.isFinite(v);}
export function isVec3(v:unknown):v is Vec3{
  if(!v||typeof v!=='object')return false;
  const p=v as Record<string,unknown>;
  return isFiniteNumber(p.x)&&isFiniteNumber(p.y)&&isFiniteNumber(p.z);
}
/** Strip control/bidi-override characters (name/notice spoofing) and cap
 *  length without splitting a surrogate pair; fallback when empty.
 *  NFC-normalize first: Vietnamese typed/pasted in decomposed form (some
 *  IMEs, macOS) renders identically but fails equality against the
 *  composed strings in saves/snapshots and inflates the length cap.
 *  Lone surrogates (crafted JSON \ud800) are dropped: they render as
 *  U+FFFD, make encodeURIComponent throw, and Postgres jsonb rejects
 *  them, which would poison a cloud room record. */
const graphemeSegmenter=typeof Intl!=='undefined'&&'Segmenter' in Intl
  ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;
export function sanitizeText(v:unknown,maxLength:number,fallback=''):string{
  if(typeof v!=='string')return fallback;
  const cleaned=v.normalize('NFC')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufeff]/g,'')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,'')
    .trim();
  if(cleaned.length<=maxLength)return cleaned||fallback;
  // Cut on a grapheme boundary within the same UTF-16 budget: a plain
  // slice split ZWJ emoji (a 4-person family became 1 person), flags and
  // keycaps mid-sequence, changing what the name actually says.
  let out='';
  if(graphemeSegmenter){
    for(const {segment} of graphemeSegmenter.segment(cleaned)){
      if(out.length+segment.length>maxLength)break;
      out+=segment;
    }
  }else{
    out=cleaned.slice(0,maxLength);
    if(/[\ud800-\udbff]$/.test(out))out=out.slice(0,-1);
  }
  return out.trimEnd()||fallback;
}
/** Display name (player / room) that can never become a §M|/§H| sync
 *  payload: server notices start with the player name (`<name> đã rời
 *  phòng.`, waypoint, host promotion), so a name like
 *  `§M|revive|hoi-suc|x` (fits the 24-char cap) was parsed by the
 *  partner's Game.handleMechSync as a real mechanic event — free revive
 *  skipping the hospital fee, fake hide-and-seek/caught. Strip the two
 *  sync metacharacters everywhere a name enters (wire, backup, snapshot)
 *  so no notice built from it can carry the prefix. */
export function sanitizeDisplayName(v:unknown,maxLength:number,fallback=''):string{
  return sanitizeText(v,maxLength,fallback)
    .replace(/[§|]/g,'').replace(/\s+/g,' ').trim()||fallback;
}
/** Yaw from the wire/save is any finite float (1e308 included): normalize
 *  into [-PI,PI] so rotation math / interpolation never sees absurd angles. */
export function normalizeYaw(v:unknown):number{
  if(!isFiniteNumber(v))return 0;
  const turn=Math.PI*2;
  return ((v+Math.PI)%turn+turn)%turn-Math.PI;
}
/** Timestamp from untrusted data: never beyond a day of clock skew. A
 *  far-future savedAt otherwise wins every merge forever, defeats room
 *  retention, and makes `new Date(savedAt+retention).toISOString()` throw
 *  RangeError in the cloud-save path (unhandled rejection = process exit). */
export function clampTimestamp(v:unknown):number{
  return isFiniteNumber(v)?clamp(Math.floor(v),0,Date.now()+86400000):0;
}
/** Room revision cap: version++ must always advance (at 1e20 float
 *  precision makes +1 a no-op and CAS/conflict logic spins forever). */
export const MAX_ROOM_VERSION=100_000_000;
const DANGEROUS_KEY=new Set(['__proto__','constructor','prototype']);
const HEX_COLOR=/^#[0-9a-fA-F]{6}$/;
function sanitizeColor(v:unknown,fallback:string):string{return typeof v==='string'&&HEX_COLOR.test(v)?v.toLowerCase():fallback;}
function sanitizeIndex(v:unknown,fallback:number,max:number):number{return isFiniteNumber(v)?clamp(Math.floor(v),0,max):fallback;}
/** Coerce arbitrary wire data into a safe Appearance, field by field.
 *  Index ranges are the renderer's real variants (character.ts):
 *  hairStyle 0-4, face 0-2, hat 0=none 1=cap 2=straw 3=beanie 4=helmet,
 *  glasses 0=none 1=clear 2=sunglasses, backpack 0=none 1=brown 2=slate,
 *  accessory 0=none 1=watch 2=mask. Clamping to a generic 32 let a corrupt
 *  save / modified peer ship hat:32 — invisible gear, a blank customize
 *  select, and a worn item whose visual silently vanished. */
export function sanitizeAppearance(v:unknown):Appearance{
  const a=(v&&typeof v==='object'?v:{}) as Record<string,unknown>;const d=defaultAppearance;
  return {
    skin:sanitizeColor(a.skin,d.skin), hair:sanitizeColor(a.hair,d.hair),
    hairStyle:sanitizeIndex(a.hairStyle,d.hairStyle,4), face:sanitizeIndex(a.face,d.face,2),
    shirt:sanitizeColor(a.shirt,d.shirt), pants:sanitizeColor(a.pants,d.pants), shoes:sanitizeColor(a.shoes,d.shoes),
    hat:sanitizeIndex(a.hat,d.hat,4), glasses:sanitizeIndex(a.glasses,d.glasses,2),
    backpack:sanitizeIndex(a.backpack,d.backpack,2), accessory:sanitizeIndex(a.accessory,d.accessory,2),
  };
}
export function isWeatherKind(v:unknown):v is string{return typeof v==='string'&&(WEATHER_KINDS as readonly string[]).includes(v);}

// --- Signal relay payloads (voice WebRTC + shared waypoint) ---
// The server relays `signal` only to the connected teammate, and only in the
// sanitized shape below: unknown kinds and extra fields are dropped, so a
// modified client cannot smuggle arbitrary payloads to the peer. Waypoint
// coordinates must be finite and inside the world bounds.
export type SignalData =
 | {kind:'offer'|'answer'; sdp:{type:'offer'|'answer'; sdp:string}; restart?:boolean}
 | {kind:'ice'; candidate:{candidate:string; sdpMid?:string|null; sdpMLineIndex?:number|null; usernameFragment?:string}}
 | {kind:'bye'}
 | {kind:'waypoint'; x:number; z:number; label:string}
 | {kind:'waypoint-clear'};

export function sanitizeSignalData(v:unknown):SignalData|null{
  if(!v||typeof v!=='object')return null;
  const d=v as Record<string,unknown>;
  switch(d.kind){
    case 'offer': case 'answer': {
      const sdp=(d.sdp&&typeof d.sdp==='object'?d.sdp:null) as Record<string,unknown>|null;
      if(!sdp||sdp.type!==d.kind||typeof sdp.sdp!=='string'||!sdp.sdp||sdp.sdp.length>16384)return null;
      const out:SignalData={kind:d.kind,sdp:{type:d.kind,sdp:sdp.sdp}};
      if(d.restart===true)out.restart=true;
      return out;
    }
    case 'ice': {
      const c=(d.candidate&&typeof d.candidate==='object'?d.candidate:null) as Record<string,unknown>|null;
      if(!c||typeof c.candidate!=='string'||c.candidate.length>2048)return null;
      const candidate:Extract<SignalData,{kind:'ice'}>['candidate']={candidate:c.candidate};
      if(typeof c.sdpMid==='string'&&c.sdpMid.length<=64)candidate.sdpMid=c.sdpMid;
      else if(c.sdpMid===null)candidate.sdpMid=null;
      if(isFiniteNumber(c.sdpMLineIndex))candidate.sdpMLineIndex=clamp(Math.floor(c.sdpMLineIndex),0,64);
      else if(c.sdpMLineIndex===null)candidate.sdpMLineIndex=null;
      if(typeof c.usernameFragment==='string'&&c.usernameFragment.length<=128)candidate.usernameFragment=c.usernameFragment;
      return {kind:'ice',candidate};
    }
    case 'bye': return {kind:'bye'};
    case 'waypoint': {
      if(!isFiniteNumber(d.x)||!isFiniteNumber(d.z))return null;
      if(Math.abs(d.x)>WORLD_LIMIT||Math.abs(d.z)>WORLD_LIMIT)return null;
      return {kind:'waypoint',x:d.x,z:d.z,label:sanitizeText(d.label,60,'Điểm đến của đồng đội')};
    }
    case 'waypoint-clear': return {kind:'waypoint-clear'};
    default: return null;
  }
}

// --- Housing guest entry / decor sync (typed channel) ---
// Replaces the legacy `§H|...` strings smuggled through interact/progress
// notices (still relayed by the server for the shipped client, but that path
// shares the progress de-duplication map and interact rate limit, so decor
// chunks could be silently dropped). The server only relays the sanitized
// shape below to the connected teammate; ownership/access decisions stay
// client-side because homes live in each player's local save — the server
// cannot verify who owns a home, only that the payload is well-formed and
// came from the room's other player (`from` is server-stamped).
export type HousingSyncData =
 | {kind:'invite'; homeIndex:number; instanceY:number; ownerUid:string; ownerName:string}
 | {kind:'decor'; homeIndex:number; chunk:number; chunks:number; items:string[]}
 | {kind:'accept'|'decline'|'leave'|'revoke'; homeIndex:number};

const HOUSING_ITEM=/^[0-9a-z]{8}$/; // Game.encodeItem: kind2+color1+x2+z2+rot1 base36
export function sanitizeHousingData(v:unknown):HousingSyncData|null{
  if(!v||typeof v!=='object')return null;
  const d=v as Record<string,unknown>;
  if(!isFiniteNumber(d.homeIndex))return null;
  const homeIndex=Math.floor(d.homeIndex);
  if(homeIndex<0||homeIndex>63)return null;
  switch(d.kind){
    case 'invite': {
      // instanceY is the owner's interior instance height (Game.instanceY: 40..79)
      if(!isFiniteNumber(d.instanceY)||d.instanceY<40||d.instanceY>79)return null;
      const ownerUid=sanitizeText(d.ownerUid,64);
      if(ownerUid.length<6||/[|§\s]/.test(ownerUid))return null;
      return {kind:'invite',homeIndex,instanceY:Math.round(d.instanceY*10)/10,ownerUid,
        ownerName:sanitizeText(d.ownerName,24,'Chủ nhà').replace(/[|§]/g,'')||'Chủ nhà'};
    }
    case 'decor': {
      if(!isFiniteNumber(d.chunk)||!isFiniteNumber(d.chunks))return null;
      const chunk=Math.floor(d.chunk),chunks=Math.floor(d.chunks);
      if(chunks<1||chunks>8||chunk<0||chunk>=chunks)return null;
      if(!Array.isArray(d.items)||d.items.length>10)return null;
      if(!d.items.every(i=>typeof i==='string'&&HOUSING_ITEM.test(i)))return null;
      return {kind:'decor',homeIndex,chunk,chunks,items:[...d.items]};
    }
    case 'accept': case 'decline': case 'leave': case 'revoke':
      return {kind:d.kind,homeIndex};
    default: return null;
  }
}

/** Legacy §H|/§M| sync strings (shipped client). Strict shape check so the
 *  server can relay them peer-only without progress de-duplication while a
 *  modified client still cannot inject arbitrary notice text to the peer. */
export function isLegacySyncMessage(v:unknown):v is string{
  // Owner names inside §H|inv| may be Vietnamese; forbid only control chars
  // and a second § (which could smuggle a nested sync prefix).
  return typeof v==='string'&&v.length<=120&&/^§[HM]\|[A-Za-z][A-Za-z0-9-]{0,15}\|/.test(v)
    &&!/[\u0000-\u001f\u007f§]/.test(v.slice(3));
}

/** Events a *client* may originate over the §M| relay (Game.syncMech).
 *  Server-authoritative theft events (theft-ack/reject/chop-ack/chop-reject/
 *  stolen/chopped/impounded) are deliberately absent: relaying a forged
 *  §M|theft-chopped|...|<amount>| let a modified client mint arbitrary
 *  dirty money on the partner (the receiver trusted the amount field).
 *  §H| housing kinds are likewise allowlisted. The trailing §M field must
 *  be the sender's own player id (syncMech appends it), so a client cannot
 *  impersonate the partner/server in the `from` slot either. */
export const CLIENT_MECH_EVENTS = new Set([
  'abandon', 'caught', 'choice', 'cp', 'done', 'downed', 'drop', 'fail',
  'fish', 'health', 'heist-done', 'heist-fail', 'heist-start', 'hideseek', 'hideseek-busy',
  'photo', 'revive', 'stage', 'start', 'story-debt', 'story-ending',
  'story-epilogue', 'survived', 'swap-req', 'switch', 'theft-alarm',
  'theft-bust', 'theft-escape', 'theft-fail', 'theft-pursuit',
]);
export const CLIENT_HOUSING_EVENTS = new Set(['inv', 'd', 'acc', 'dec', 'lv', 'rev']);
export function isClientSyncMessage(v: unknown, senderId?: string): v is string {
  if (!isLegacySyncMessage(v)) return false;
  const parts = v.split('|');
  if (v.startsWith('§M|')) {
    if (!CLIENT_MECH_EVENTS.has(parts[1])) return false;
    if (senderId !== undefined && parts[parts.length - 1] !== senderId) return false;
    return true;
  }
  return CLIENT_HOUSING_EVENTS.has(parts[1]);
}

// --- TURN configuration validation (client build-time env) ---
// A malformed VITE_TURN_URL (missing turn:/turns: scheme, no host) makes
// `new RTCPeerConnection` throw and, worse, used to count as "TURN
// configured" in diagnostics. Only syntactically usable URLs count.
/** Strict IPv6 literal check: 'turn:[:::]:3478' / '[12345::1]' passed the
 *  old [0-9A-Fa-f:]+ shape, counted as TURN configured, then made
 *  RTCPeerConnection throw. Groups are 1-4 hex digits, '::' at most once,
 *  an embedded IPv4 tail counts as two groups. */
function isValidIpv6(host:string):boolean{
  if(!host||host.includes(':::'))return false;
  const halves=host.split('::');
  if(halves.length>2)return false;
  const groups=(part:string):number[]|null=>{
    if(!part)return [];
    const out:number[]=[];
    const pieces=part.split(':');
    for(let i=0;i<pieces.length;i++){
      const p=pieces[i];
      if(p.includes('.')){
        if(i!==pieces.length-1)return null;
        const octets=p.split('.');
        if(octets.length!==4||!octets.every(o=>/^\d{1,3}$/.test(o)&&Number(o)<=255))return null;
        out.push(0,0);
      }else if(/^[0-9A-Fa-f]{1,4}$/.test(p))out.push(0);
      else return null;
    }
    return out;
  };
  const left=groups(halves[0]);
  if(!left)return false;
  if(halves.length===1)return left.length===8;
  const right=groups(halves[1]);
  return !!right&&left.length+right.length<8;
}
export function parseTurnUrls(raw:unknown):{urls:string[];invalid:string[]}{
  const urls:string[]=[];const invalid:string[]=[];
  for(const part of String(raw??'').split(',')){
    const u=part.trim();if(!u)continue;
    // turn(s):host[:port][?transport=udp|tcp] — no userinfo (credentials
    // belong in VITE_TURN_USERNAME/CREDENTIAL), port must be usable, and a
    // bogus transport makes RTCPeerConnection throw, so it must not count
    // as "TURN configured" in diagnostics either. transport=tls is NOT a
    // thing: libwebrtc's ICE parser only accepts udp/tcp here (TLS comes
    // from the turns: scheme) and throws SyntaxError on tls, which used
    // to kill voice entirely instead of falling back to STUN.
    const m=/^turns?:([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i.exec(u);
    // Host must be a usable hostname (labels of alphanumerics/hyphens, no
    // leading/trailing hyphen or empty label) or a valid IPv4/IPv6 literal:
    // 'turn:...' or 'turn:999.999.999.999' otherwise counted as configured
    // and then made RTCPeerConnection throw, killing voice instead of
    // falling back to STUN.
    const hostOk=!!m&&(m[1].startsWith('[')
      ? isValidIpv6(m[1].slice(1,-1))
      :(/^[0-9.]+$/.test(m[1])
        ? m[1].split('.').length===4&&m[1].split('.').every(o=>/^\d{1,3}$/.test(o)&&Number(o)<=255)
        : m[1].split('.').every(l=>/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(l))));
    if(m&&hostOk&&(!m[2]||(Number(m[2])>=1&&Number(m[2])<=65535)))urls.push(u);
    else invalid.push(u);
  }
  return {urls,invalid};
}

// --- Co-op progress de-duplication (server) ---
// Records a progress key once; returns false for a duplicate so the caller
// neither re-notifies nor re-rewards. The map is capped, but a full map must
// not silently kill every future progress notice for the rest of the room
// (a griefing client could fill it at the interact rate limit, after which
// campaign/heist/story completion notices from BOTH players vanished).
// Oldest keys are evicted FIFO instead: an evicted key replayed much later
// can at most re-send its notice text — money/xp are never client-supplied
// (server ignores `reward`) and the co-op mission reward is guarded by
// mission.completed, so eviction cannot mint a duplicate reward.
// Exception (round 44): server-reserved cooldown records share this map —
// `chop:<seat>` (480s chop cooldown) and `heist-bank:<id>` (bank split
// cooldown) are the ONLY copy that survives a restart/restore (the RAM
// mirrors do not), so FIFO-evicting them with 512 junk keys erased both
// cooldowns across the next restart. They are bounded by construction
// (2 seats + 3 banks) and are never eviction victims while any ordinary
// key remains; `heist-split:<attempt>` stays evictable (replaying an
// attempt still needs a fresh start + the bank cooldown above).
export function isReservedProgressKey(key: string): boolean {
  return key.startsWith('chop:') || key.startsWith('heist-bank:');
}
export function recordProgressKey(
  progress: Map<string, { by: string; at: number }>,
  key: string, by: string, now: number, cap: number,
): boolean {
  if (progress.has(key)) return false;
  while (progress.size >= cap) {
    let victim: string | undefined;
    for (const k of progress.keys())
      if (!isReservedProgressKey(k)) { victim = k; break; }
    victim ??= progress.keys().next().value; // all-reserved map: bound wins
    if (victim === undefined) break;
    progress.delete(victim);
  }
  progress.set(key, { by, at: now });
  return true;
}
/** Cap a progress entry list keeping reserved cooldown records first,
 *  then the newest ordinary keys (future stamps clamped to now so a
 *  skewed clock cannot pin its keys forever); result sorted by `at`.
 *  The plain newest-first slice dropped an old chop/heist-bank record
 *  whenever a merge carried 512 fresh junk keys (round 44). */
export function capProgressEntries<T extends { key: string; at: number }>(
  entries: T[], cap: number,
): T[] {
  const now = Date.now();
  return [...entries]
    .sort((x, y) =>
      Number(isReservedProgressKey(y.key)) - Number(isReservedProgressKey(x.key))
      || Math.min(y.at, now) - Math.min(x.at, now))
    .slice(0, cap)
    .sort((x, y) => x.at - y.at);
}

// --- Shared room world snapshot (RoomSnapshotV1 transport shape) ---
// Mirrors RoomSnapshotV1 in src/game/story.ts (the client-side shape Game
// produces/consumes). It lives here too because the server (tsconfig.server:
// server+shared only) must sanitize, merge and persist it per room code
// without importing client code. Keep the two shapes in sync.
// This is SHARED progress only: campaign/story/jobs/collections/housing/
// vehicles/world. Personal money/xp/life/appearance/name/position are
// deliberately absent and must never be added — applying a room snapshot
// must not overwrite a player's personal save.
export type RoomWorldStory = {
  rel: Record<string, number>; clues: string[]; keepsakes: string[];
  debt: number; debtPaid: boolean; ending: string;
  epilogueDone: string[]; beatsSeen: string[];
};
export type RoomWorldHousing = {
  owned: string[]; rented: Record<string, number>; uid: string;
  furniture: { uid: string; kind: string; name: string; home: string;
    x: number; z: number; rot: number; color: number; owner: string }[];
};
export type RoomWorldSnapshotV1 = {
  version: 1; savedAt: number; roomCode: string;
  campaign: { chapter: number; mission: number; choices: Record<string, string> };
  completed: string[]; collections: string[];
  jobs: Record<string, { level: number; xp: number; done: number }>;
  story: RoomWorldStory;
  housing: RoomWorldHousing | null;
  vehicles: { owned: string[]; config: Record<string, unknown>;
    states: { id: string; x: number; z: number; yaw: number; color?: string }[] };
  world: { time: number; weather: string };
};

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function snapStrList(v: unknown, max = 200): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0)
    .map(x => sanitizeText(x, 80)).filter(Boolean))].slice(0, max);
}
function snapNum(v: unknown, lo: number, hi: number, fallback: number): number {
  return isFiniteNumber(v) ? clamp(v, lo, hi) : fallback;
}

/** Housing sub-shape: known fields only, capped counts. Game.normalizeHousing
 *  re-validates home/furniture ids against the real catalog on apply. */
export function sanitizeRoomHousing(v: unknown): RoomWorldHousing | null {
  if (!isPlainObj(v)) return null;
  const rented: Record<string, number> = {};
  if (isPlainObj(v.rented)) {
    for (const [k, val] of Object.entries(v.rented).slice(0, 256)) {
      if (Object.keys(rented).length >= 16 && !(k in rented)) continue;
      if (/^[a-z0-9-]{1,40}$/.test(k) && isFiniteNumber(val) && val > 0)
        rented[k] = Math.min(val, Date.now() + 366 * 86400000);
    }
  }
  const furniture: RoomWorldHousing['furniture'] = [];
  if (Array.isArray(v.furniture)) {
    // Cap matches the save migration (systems.ts): the six homes hold
    // 162 slots, so the old 160 cap silently dropped the last 2 items
    // from every shared snapshot sync/restore of a full house.
    for (const raw of v.furniture.slice(0, 1024)) {
      if (!isPlainObj(raw)) continue;
      const kind = sanitizeText(raw.kind, 40);
      const home = sanitizeText(raw.home, 40);
      if (!/^[a-z0-9-]{1,40}$/.test(kind) || !/^[a-z0-9-]{1,40}$/.test(home)) continue;
      // Duplicate uid: last copy wins (like vehicle states below). Keeping
      // both duplicated the item on apply (Game.normalizeHousing suffixes
      // the second uid into a real second item), then the three-way merge
      // keyed by uid collapsed it back to one — furniture multiplied and
      // vanished across syncs (round 47).
      const uid = sanitizeText(raw.uid, 40) || `f${furniture.length}`;
      const dup = furniture.findIndex(f => f.uid === uid);
      if (dup >= 0) furniture.splice(dup, 1);
      else if (furniture.length >= 192) continue;
      furniture.push({
        uid,
        kind, name: sanitizeText(raw.name, 60), home,
        x: snapNum(raw.x, -30, 30, 0), z: snapNum(raw.z, -30, 30, 0),
        rot: snapNum(raw.rot, -Math.PI * 2, Math.PI * 2, 0),
        color: Math.floor(snapNum(raw.color, 0, 32, 0)),
        owner: sanitizeText(raw.owner, 24),
      });
    }
  }
  return {
    owned: snapStrList(v.owned, 16).filter(id => /^[a-z0-9-]{1,40}$/.test(id)),
    rented,
    uid: sanitizeText(v.uid, 64).replace(/[|§\s]/g, ''),
    furniture,
  };
}

/** Coerce an untrusted RoomSnapshotV1 (wire / disk / imported backup) into a
 *  safe shape, or null for a foreign/future version. Every number is
 *  clamped; unknown fields (incl. any smuggled money/xp/life/appearance)
 *  are dropped, never carried through. */
export function sanitizeRoomWorldSnapshot(v: unknown): RoomWorldSnapshotV1 | null {
  if (!isPlainObj(v) || v.version !== 1) return null;
  const campaign = isPlainObj(v.campaign) ? v.campaign : {};
  const choices: Record<string, string> = {};
  if (isPlainObj(campaign.choices)) {
    for (const [k, val] of Object.entries(campaign.choices).slice(0, 256))
      if (typeof val === 'string' && k.length <= 40 && !DANGEROUS_KEY.has(k)
        && (k in choices || Object.keys(choices).length < 64)) choices[k] = sanitizeText(val, 60);
  }
  const jobs: RoomWorldSnapshotV1['jobs'] = {};
  if (isPlainObj(v.jobs)) {
    for (const [k, val] of Object.entries(v.jobs).slice(0, 256)) {
      if (!isPlainObj(val)) continue;
      const jobId = sanitizeText(k, 40);
      if (!jobId || DANGEROUS_KEY.has(jobId)) continue;
      if (!(jobId in jobs) && Object.keys(jobs).length >= 32) continue;
      jobs[jobId] = {
        level: Math.floor(snapNum(val.level, 1, 99, 1)),
        xp: Math.floor(snapNum(val.xp, 0, 1_000_000, 0)),
        done: Math.floor(snapNum(val.done, 0, 100000, 0)),
      };
    }
  }
  const storyRaw = isPlainObj(v.story) ? v.story : {};
  const rel: Record<string, number> = {};
  if (isPlainObj(storyRaw.rel)) {
    for (const [k, val] of Object.entries(storyRaw.rel).slice(0, 256)) {
      const relId = sanitizeText(k, 40);
      if (relId && !DANGEROUS_KEY.has(relId)
        && (relId in rel || Object.keys(rel).length < 16)) rel[relId] = Math.round(snapNum(val, -10, 10, 0));
    }
  }
  const debt = Math.round(snapNum(storyRaw.debt, 0, 1_000_000, 15000));
  const story: RoomWorldStory = {
    rel,
    clues: snapStrList(storyRaw.clues, 40),
    keepsakes: snapStrList(storyRaw.keepsakes, 12),
    debt: storyRaw.debtPaid === true ? 0 : debt,
    debtPaid: storyRaw.debtPaid === true || debt === 0,
    ending: sanitizeText(storyRaw.ending, 60),
    epilogueDone: snapStrList(storyRaw.epilogueDone, 12)
      .filter(id => ['epi-debt', 'epi-vault', 'epi-festival'].includes(id)),
    beatsSeen: snapStrList(storyRaw.beatsSeen, 80).filter(id => /^c[1-6]m[1-6]$/.test(id)),
  };
  const vehiclesRaw = isPlainObj(v.vehicles) ? v.vehicles : {};
  // Vehicle config is free-form client data: keep only a small plain object
  // so a forged snapshot cannot bloat the room record / disk file.
  let config: Record<string, unknown> = {};
  if (isPlainObj(vehiclesRaw.config)) {
    try {
      const text = JSON.stringify(vehiclesRaw.config);
      if (text.length <= 8192) {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        for (const [k, val] of Object.entries(parsed))
          if (!DANGEROUS_KEY.has(k)) config[k] = val;
      }
    } catch { config = {}; }
  }
  const states: RoomWorldSnapshotV1['vehicles']['states'] = [];
  if (Array.isArray(vehiclesRaw.states)) {
    for (const raw of vehiclesRaw.states.slice(0, 256)) {
      if (!isPlainObj(raw) || typeof raw.id !== 'string') continue;
      const stateId = sanitizeText(raw.id, 40);
      if (!stateId) continue;
      const dup = states.findIndex(x => x.id === stateId);
      if (dup >= 0) states.splice(dup, 1); // duplicate id: last copy wins
      else if (states.length >= 32) continue;
      states.push({
        id: stateId,
        x: snapNum(raw.x, -WORLD_LIMIT, WORLD_LIMIT, 0),
        z: snapNum(raw.z, -WORLD_LIMIT, WORLD_LIMIT, 0),
        yaw: snapNum(raw.yaw, -Math.PI * 2, Math.PI * 2, 0),
        ...(typeof raw.color === 'string' && HEX_COLOR.test(raw.color)
          ? { color: raw.color.toLowerCase() } : {}),
      });
    }
  }
  const worldRaw = isPlainObj(v.world) ? v.world : {};
  return {
    version: 1,
    savedAt: clampTimestamp(v.savedAt),
    roomCode: isRoomCode(v.roomCode) ? normalizeRoomCode(v.roomCode) : '',
    campaign: {
      chapter: Math.floor(snapNum(campaign.chapter, 1, 6, 1)),
      mission: Math.floor(snapNum(campaign.mission, 0, 35, 0)),
      choices,
    },
    completed: snapStrList(v.completed),
    collections: snapStrList(v.collections),
    jobs, story,
    housing: sanitizeRoomHousing(v.housing),
    vehicles: { owned: snapStrList(vehiclesRaw.owned, 32), config, states },
    world: {
      time: snapNum(worldRaw.time, 0, 24, 17.35),
      weather: isWeatherKind(worldRaw.weather) ? worldRaw.weather : 'nắng nhẹ',
    },
  };
}

/** Conflict-safe merge of an incoming snapshot into the stored one.
 *  Progress never regresses: completed/collections/clues/beats union,
 *  campaign takes the further mission, jobs take the better record, a paid
 *  debt never resurrects, and a choice already stored is never rewritten
 *  by a later/conflicting copy (reported in `conflicts` instead).
 *  Housing is the one gated field: it is only replaced when
 *  `allowHousing` (sender is host, or the homeowner whose uid matches the
 *  stored housing) — a guest's snapshot can advance shared progress but
 *  cannot overwrite the room's home. */
/** Three-way housing merge for concurrent edits (round 41). Wholesale
 *  last-arrival-wins lost the first sender's furniture whenever both
 *  clients edited from the same base and their snapshots crossed: the
 *  later snapshot simply did not contain the partner's new item yet.
 *  `base` is the last housing the server knows this sender composed
 *  from (their previous send, or the stored housing sent on join);
 *  only the sender's diff base->incoming (added / changed / removed
 *  furniture uids, owned homes, rent expiries) is applied onto
 *  `stored`, so concurrent additions from the partner survive.
 *  Returns null when the three sides are not the same home (uid
 *  mismatch / missing side) — caller falls back to the gated
 *  wholesale rule. A deletion whose base never contained the item is
 *  not a deletion diff, so an item added concurrently is never
 *  removed by a snapshot composed before it existed; conversely a
 *  delete issued before the deleter's next snapshot re-includes the
 *  item can resurrect it once (bounded, next delete sticks). */
export function mergeHousingThreeWay(
  base: RoomWorldHousing | null,
  stored: RoomWorldHousing | null,
  incoming: RoomWorldHousing | null,
): RoomWorldHousing | null {
  if (!base || !stored || !incoming) return null;
  if (!base.uid || base.uid !== stored.uid || base.uid !== incoming.uid)
    return null;
  const byUid = (h: RoomWorldHousing) =>
    new Map(h.furniture.map(f => [f.uid, f]));
  const baseByUid = byUid(base), incomingByUid = byUid(incoming);
  const furniture = new Map(byUid(stored));
  for (const [uid, item] of incomingByUid) {
    const before = baseByUid.get(uid);
    // Added by sender, or changed by sender vs their base: apply.
    // Unchanged vs base: keep stored (partner may have moved it).
    if (!before || JSON.stringify(before) !== JSON.stringify(item))
      furniture.set(uid, item);
  }
  for (const uid of baseByUid.keys())
    if (!incomingByUid.has(uid)) furniture.delete(uid); // sender removed it
  const owned = new Set(stored.owned);
  for (const id of incoming.owned) if (!base.owned.includes(id)) owned.add(id);
  for (const id of base.owned) if (!incoming.owned.includes(id)) owned.delete(id);
  const rented: Record<string, number> = { ...stored.rented };
  for (const [k, v] of Object.entries(incoming.rented))
    if (base.rented[k] !== v) rented[k] = v;
  for (const k of Object.keys(base.rented))
    if (!(k in incoming.rented) && rented[k] === base.rented[k]) delete rented[k];
  // Cap admission on overflow (round 65): stored-first slice dropped
  // exactly the sender's concurrent addition at the tail when the
  // partner had already filled the cap (owned 16 / furniture 192),
  // and rented had no cap at all — the merged record persisted over
  // the sanitize limit, so the next sanitize kept the stored junk
  // head and cut the sender's real rent. The sender's diff is the
  // newest state, so it is admitted first; under the cap nothing
  // is reordered.
  const ownedAll = [...owned];
  // Both sides' additions vs base outrank base entries: the partner's
  // concurrent purchase is as new as the sender's.
  const ownedAdded = [...incoming.owned, ...stored.owned].filter((id, i, a) =>
    !base.owned.includes(id) && owned.has(id) && a.indexOf(id) === i);
  const rentedKeys = Object.keys(rented);
  const rentedDiff = [...Object.keys(incoming.rented),
    ...Object.keys(stored.rented)].filter((k, i, a) =>
    k in rented && a.indexOf(k) === i
    && (base.rented[k] !== incoming.rented[k]
      || base.rented[k] !== stored.rented[k]));
  const furnitureAll = [...furniture.values()];
  const furnitureDiff = furnitureAll.filter(f => {
    const before = baseByUid.get(f.uid);
    return !before || JSON.stringify(before) !== JSON.stringify(f);
  });
  return {
    owned: ownedAll.length <= 16 ? ownedAll
      : [...ownedAdded, ...ownedAll.filter(id => !ownedAdded.includes(id))]
        .slice(0, 16),
    rented: rentedKeys.length <= 16 ? rented
      : Object.fromEntries([...rentedDiff,
          ...rentedKeys.filter(k => !rentedDiff.includes(k))]
        .slice(0, 16).map(k => [k, rented[k]])),
    uid: stored.uid,
    furniture: furnitureAll.length <= 192 ? furnitureAll
      : [...furnitureDiff,
          ...furnitureAll.filter(f => !furnitureDiff.includes(f))]
        .slice(0, 192),
  };
}

/** Config merge bounded at the sanitize size cap; on overflow the stored
 *  config wins wholesale rather than growing past the cap merge by merge. */
function mergedVehicleConfig(
  stored: Record<string, unknown>, incoming: Record<string, unknown>,
  incomingNewer = true,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  // The newer snapshot's config wins per vehicle; the older side only
  // fills vehicles it alone knows. A stale copy rejoining later used
  // to resurrect its old paint/upgrades over the room's newer ones.
  for (const src of incomingNewer ? [stored, incoming] : [incoming, stored])
    for (const [k, val] of Object.entries(src))
      if (!DANGEROUS_KEY.has(k)) merged[k] = val;
  try {
    if (JSON.stringify(merged).length <= 8192) return merged;
  } catch { /* fall through to stored */ }
  const kept: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(stored))
    if (!DANGEROUS_KEY.has(k)) kept[k] = val;
  return kept;
}
export function mergeRoomWorldSnapshot(
  stored: RoomWorldSnapshotV1 | null,
  incoming: RoomWorldSnapshotV1,
  opts: { allowHousing: boolean },
): { snapshot: RoomWorldSnapshotV1; conflicts: string[]; housingAccepted: boolean } {
  if (!stored) {
    const housingAccepted = opts.allowHousing || !incoming.housing;
    return {
      snapshot: { ...incoming, housing: opts.allowHousing ? incoming.housing : null },
      conflicts: housingAccepted ? [] : ['housing:not-host'],
      housingAccepted,
    };
  }
  const conflicts: string[] = [];
  const further = incoming.campaign.mission > stored.campaign.mission ? incoming
    : stored.campaign.mission > incoming.campaign.mission ? stored
    : incoming.story.beatsSeen.length > stored.story.beatsSeen.length ? incoming : stored;
  // Every merged collection is re-capped at its sanitize limit: repeated
  // merges of individually-valid snapshots otherwise grew completed/
  // collections/config without bound (each merge is a fresh 200 ids /
  // 8KB of config), bloating the room record, disk and every broadcast.
  const choices: Record<string, string> = {};
  for (const [k, val] of Object.entries(stored.campaign.choices).slice(0, 64))
    if (!DANGEROUS_KEY.has(k)) choices[k] = val; // recorded choice wins
  for (const [k, val] of Object.entries(incoming.campaign.choices)) {
    if (DANGEROUS_KEY.has(k)) continue;
    if (choices[k] && choices[k] !== val) conflicts.push(`choice:${k}`);
    else if (!choices[k] && Object.keys(choices).length < 64) choices[k] = val;
  }
  // Cap admission follows savedAt currency (round 50, like vehicle
  // states in round 47): stored-first union/jobs meant a stored side
  // already full of junk ids sliced every real completed/collection/
  // clue/job/owned entry of the newer snapshot off at the cap, forever.
  // The newer side is admitted first; older-only entries fill the rest.
  const newer = incoming.savedAt >= stored.savedAt ? incoming : stored;
  const older = newer === incoming ? stored : incoming;
  const jobs: RoomWorldSnapshotV1['jobs'] = {};
  for (const [k, val] of Object.entries(newer.jobs).slice(0, 32))
    if (!DANGEROUS_KEY.has(k)) jobs[k] = val;
  for (const [k, val] of Object.entries(older.jobs)) {
    if (DANGEROUS_KEY.has(k)) continue;
    const r = jobs[k];
    if (!r) { if (Object.keys(jobs).length < 32) jobs[k] = val; }
    else {
      // xp is the remainder toward level*180: comparing it (or done)
      // alone regressed level 3/xp 5 to level 2/xp 170. Cumulative xp
      // decides level/xp; done keeps the max. Nothing regresses.
      const total = (j: { level: number; xp: number }) =>
        90 * j.level * (j.level - 1) + j.xp;
      const better = total(val) > total(r) ? val : r;
      jobs[k] = { level: better.level, xp: better.xp,
        done: Math.max(val.done, r.done) };
    }
  }
  const union = (a: string[], b: string[], cap: number) =>
    [...new Set([...a, ...b])].slice(0, cap);
  const debtPaid = stored.story.debtPaid || incoming.story.debtPaid;
  const otherSide = further === stored ? incoming : stored;
  // Rel cap admission (round 65): the uncapped other-first union
  // persisted past the sanitize limit (16), so the next sanitize
  // kept the other side's junk head and cut every real rel key the
  // further side had earned. Further side admitted first on
  // overflow, like the newer-first unions below (round 50).
  const relUnion = { ...otherSide.story.rel, ...further.story.rel };
  const story: RoomWorldStory = {
    // Further side authoritative; keys only the other side earned fill in.
    rel: Object.keys(relUnion).length <= 16 ? relUnion
      : Object.fromEntries([...Object.entries(further.story.rel),
          ...Object.entries(otherSide.story.rel)
            .filter(([k]) => !(k in further.story.rel))].slice(0, 16)),
    clues: union(newer.story.clues, older.story.clues, 40),
    keepsakes: union(newer.story.keepsakes, older.story.keepsakes, 12),
    debt: debtPaid ? 0 : Math.min(stored.story.debt, incoming.story.debt),
    debtPaid,
    ending: further.story.ending || stored.story.ending || incoming.story.ending,
    epilogueDone: union(newer.story.epilogueDone, older.story.epilogueDone, 12),
    beatsSeen: union(newer.story.beatsSeen, older.story.beatsSeen, 80),
  };
  // Vehicle states merge per id (newer wins per vehicle, older-only
  // vehicles are kept): wholesale newer-states dropped every parked
  // car the newer sender had not spawned/seen yet.
  const stateById = new Map<string, RoomWorldSnapshotV1['vehicles']['states'][number]>();
  // Newer states first so the 32 cap keeps them: older-first insertion
  // sliced a brand-new vehicle state off whenever the older side already
  // held 32 states (round 47). Older-only states fill the remaining room.
  for (const st of newer.vehicles.states) stateById.set(st.id, st);
  for (const st of older.vehicles.states)
    if (!stateById.has(st.id)) stateById.set(st.id, st);
  const vehicleStates = [...stateById.values()].slice(0, 32);
  let housing = stored.housing;
  let housingAccepted = false;
  if (JSON.stringify(incoming.housing) !== JSON.stringify(stored.housing)) {
    // Housing follows the same savedAt currency as vehicle states: an
    // older snapshot must not roll the home back even when the sender
    // is allowed to write housing (host/homeowner) — e.g. a record
    // whose version jumped for progress while its worldSnapshot (and
    // housing) predates the partner's furniture edit (round 32). The
    // live direct path is server-stamped on receipt, so a legit fresh
    // edit is never stale there; this gates backup/restore merges.
    if (opts.allowHousing && incoming.savedAt >= stored.savedAt) {
      housing = incoming.housing; housingAccepted = true;
    } else conflicts.push(opts.allowHousing ? 'housing:stale' : 'housing:not-host');
  } else housingAccepted = true;
  return {
    conflicts, housingAccepted,
    snapshot: {
      version: 1,
      savedAt: Math.max(stored.savedAt, incoming.savedAt),
      roomCode: stored.roomCode || incoming.roomCode,
      campaign: {
        // Chapter derived from the merged mission (6/chapter): a stale
        // stored chapter could disagree with the furthest mission.
        chapter: Math.min(6, Math.floor(
          Math.max(stored.campaign.mission, incoming.campaign.mission) / 6) + 1),
        mission: Math.max(stored.campaign.mission, incoming.campaign.mission),
        choices,
      },
      completed: union(newer.completed, older.completed, 200),
      collections: union(newer.collections, older.collections, 200),
      jobs, story, housing,
      vehicles: {
        owned: union(newer.vehicles.owned, older.vehicles.owned, 32),
        config: mergedVehicleConfig(stored.vehicles.config,
          incoming.vehicles.config, incoming.savedAt >= stored.savedAt),
        states: vehicleStates,
      },
      world: { ...newer.world },
    },
  };
}

/** Content identity ignoring savedAt/world drift, for change detection
 *  (broadcast / re-send loops must not spin on timestamps alone). */
export function roomWorldSnapshotKey(s: RoomWorldSnapshotV1): string {
  return JSON.stringify({ ...s, savedAt: 0, world: { time: 0, weather: '' } });
}

// --- Persistent room backup / restore ---
// A room code is reusable the next day. Three copies of the same sanitized
// RoomRestoreData exist, in descending durability:
//   1. Supabase (optional, env-gated, SERVER-only secret key — see
//      docs/persistence.md). This is the durable copy when configured:
//      either player can rejoin the same code from a fresh browser.
//   2. Server disk snapshot (VELOURA_DATA_FILE). Free-tier hosting
//      (Render) has an ephemeral disk, so this only covers same-disk
//      restarts.
//   3. Each client's localStorage backup, presented on join. This is the
//      fallback that keeps rooms alive with no Supabase env at all, and
//      the last resort if Supabase is unreachable/paused.
// This payload is only SHARED room state (incl. the shared RoomSnapshotV1
// in `worldSnapshot`) plus the two seat records (server money/xp/pos and
// token HASHES — never raw tokens); personal life/appearance/inventory
// stay in each player's own client save and are never overwritten by a
// restore. The browser never talks to Supabase directly and never sees
// any Supabase key: all cloud reads/writes go through the game server,
// which is also the only place seat-token authorization is checked.
// Housing guest passes live in the guest/owner client saves, not here:
// decor re-syncs from the owner's save on re-invite after reconnect.
export const ROOM_BACKUP_VERSION = 1;
/** Rooms inactive longer than this are dropped from disk/RAM. */
export const ROOM_RETENTION_MS = 30 * 24 * 3600_000;

export type PersistedPlayer = {
  id: string; name: string; avatar: string; appearance: Appearance;
  host: boolean; pos: Vec3; yaw: number;
  money: number; xp: number; level: number; tokenHash: string; left?: boolean;
};
/** Partner split payment queued while the partner seat was offline
 *  (heist share / chop partnerDirty). The §M notice IS the payment and
 *  the runner was already deducted, so the queue must persist with the
 *  room record (round 47): RAM-only queues vanished on restart while
 *  the persisted attempt-dedupe key blocked any re-claim. Server-record
 *  only — client backups never carry it (it is not in snapshots), and
 *  the server strips candidate copies over a known room, so a forged
 *  backup cannot mint a split through this field. */
export type PendingPartnerSplit = { to: string; message: string; at: number };
/** Housing revoke queued for an offline guest (round 52): persisted like
 *  pending splits and redelivered on join until the guest acks or the
 *  30-minute guest-pass window expires. RAM-only + delete-on-send lost
 *  it on restart / a socket drop during join, leaving a revoked guest
 *  pass usable. Server-record only, same trust rules as pendingSplits. */
export type PendingHousingRevoke = { to: string; from: string; homeIndex: number; at: number };
export type RoomRestoreData = {
  v: typeof ROOM_BACKUP_VERSION; code: string; version: number; savedAt: number;
  /** Founding seat (see RoomSnapshot.foundingHostId). Optional: records
   *  written before round 47 fall back to the record's host flag. */
  foundingHostId?: string;
  pendingSplits?: PendingPartnerSplit[];
  pendingRevokes?: PendingHousingRevoke[];
  /** Incarnation id (see RoomSnapshot.roomEpoch). Optional: backups written
   *  before epochs existed simply have none and are treated as the oldest
   *  incarnation. */
  epoch?: string;
  roomName: string; locked: boolean;
  mission: MissionState; vehicles: VehicleState[];
  world: { time: number; weather: string; npcSeed: number };
  progress: { key: string; by: string; at: number }[];
  players: PersistedPlayer[];
  /** Shared RoomSnapshotV1 (campaign/story/housing/…), so a client-carried
   *  backup also restores shared progress after the server lost its disk.
   *  Optional: backups written by older builds simply have none. */
  worldSnapshot?: RoomWorldSnapshotV1;
};

const PROGRESS_KEY = /^[A-Za-z0-9._:-]{1,96}$/;
const TOKEN_HASH = /^[0-9a-f]{64}$/;
function clampVec(v: unknown, fallback: Vec3, maxY = 80): Vec3 {
  if (!isVec3(v)) return { ...fallback };
  return { x: clamp(v.x, -WORLD_LIMIT, WORLD_LIMIT), y: clamp(v.y, 0, maxY), z: clamp(v.z, -WORLD_LIMIT, WORLD_LIMIT) };
}

const SEAT_ID = /^[A-Za-z0-9_-]{1,32}$/;
/** Only the exact server-emitted split shapes may persist as a queued
 *  payment, with amounts inside the server caps (heist share <= half the
 *  richest bank payout 6800/2; chop partnerDirty <= 900): anything else
 *  in a backup/disk/cloud record is dropped, never delivered. */
function sanitizePendingSplits(v: unknown, seatIds?: Set<string>): PendingPartnerSplit[] {
  if (!Array.isArray(v)) return [];
  const out: PendingPartnerSplit[] = [];
  const seen = new Set<string>();
  const perSeat = new Map<string, number>();
  // Cap by VALID output per seat (round 55, same lesson as r52
  // progress/players): slicing the input first let 512 junk entries
  // eat the scan, and a flat 64 cap let one seat's 40+ splits starve
  // the other seat's real payment at the tail. The live queue holds
  // 32 per seat, so sanitize keeps 32 per seat / 64 total.
  for (const raw of v.slice(0, 8192)) {
    if (out.length >= 64) break;
    if (!isPlainObj(raw) || typeof raw.to !== 'string' || !SEAT_ID.test(raw.to)
      || (seatIds && !seatIds.has(raw.to))
      || typeof raw.message !== 'string') continue;
    const heist = /^§M\|heist-split\|(bank-anh-duong|bank-vinh-an|bank-cang)\|(\d{1,5})\|[A-Za-z0-9-]{1,80}\|server$/
      .exec(raw.message);
    // Runner heist ack queued like the partner split (round 61): the
    // ack is the runner's deduction trigger, so losing it after the
    // partner was paid minted the share. Same share cap as the split.
    const heistAck = /^§M\|heist-split-ack\|(bank-anh-duong|bank-vinh-an|bank-cang)\|(\d{1,5})\|[A-Za-z0-9-]{1,80}\|server$/
      .exec(raw.message);
    const chop = /^§M\|theft-chopped\|(veh-\d|stolen-traffic-\d{1,3})\|[a-z]{3,12}\|[A-Za-z0-9-]{0,48}\|[1-5]\|[A-Za-z0-9_-]{0,32}\|(\d{1,4})\|(\d{1,3})\|[A-Za-z0-9_-]{1,32}$/
      .exec(raw.message);
    // Seller chop ack queued like a split (round 60): partnerDirty may
    // be 0 (solo sale — exactly the case no partner split covered), so
    // the floor is 0 here, unlike the partner payment above.
    const chopAck = /^§M\|theft-chop-ack\|(veh-\d|stolen-traffic-\d{1,3})\|[a-z]{3,12}\|[A-Za-z0-9-]{0,48}\|[1-5]\|[A-Za-z0-9_-]{0,32}\|(\d{1,4})\|(\d{1,3})\|server$/
      .exec(raw.message);
    const amountOk = heist ? Number(heist[2]) >= 1 && Number(heist[2]) <= 3400
      : heistAck ? Number(heistAck[2]) >= 1 && Number(heistAck[2]) <= 3400
      : chop ? Number(chop[2]) >= 1 && Number(chop[2]) <= 900
        && Number(chop[3]) >= 5 && Number(chop[3]) <= 97
      : chopAck ? Number(chopAck[2]) <= 900
        && Number(chopAck[3]) >= 5 && Number(chopAck[3]) <= 97
      : false;
    if (!amountOk) continue;
    const key = raw.to + '\n' + raw.message;
    if (seen.has(key)) continue;
    if ((perSeat.get(raw.to) || 0) >= 32) continue;
    seen.add(key);
    perSeat.set(raw.to, (perSeat.get(raw.to) || 0) + 1);
    out.push({ to: raw.to, message: raw.message, at: clampTimestamp(raw.at) });
  }
  return out;
}

/** Queued housing revokes from a record: seat-shaped ids, catalogue
 *  home index, dedupe per (seat, home) keeping the latest stamp. */
function sanitizePendingRevokes(v: unknown, seatIds?: Set<string>): PendingHousingRevoke[] {
  if (!Array.isArray(v)) return [];
  const byKey = new Map<string, PendingHousingRevoke>();
  // Same cap-by-valid-output rule as splits (round 55): junk at the
  // head must not eat the scan before a real revoke at the tail.
  for (const raw of v.slice(0, 8192)) {
    if (!isPlainObj(raw) || typeof raw.to !== 'string' || !SEAT_ID.test(raw.to)
      || (seatIds && !seatIds.has(raw.to))
      || typeof raw.from !== 'string' || !SEAT_ID.test(raw.from)
      || !isFiniteNumber(raw.homeIndex)) continue;
    const homeIndex = Math.floor(raw.homeIndex);
    if (homeIndex < 0 || homeIndex > 63) continue;
    const entry = { to: raw.to, from: raw.from, homeIndex, at: clampTimestamp(raw.at) };
    const key = entry.to + '\n' + homeIndex;
    const prev = byKey.get(key);
    if (!prev || entry.at >= prev.at) byKey.set(key, entry);
  }
  // 8 per seat (live queue bound) / 16 total, latest stamps kept: a
  // flat slice let one seat's revokes starve the other seat's.
  const all = [...byKey.values()];
  const keep = new Set<PendingHousingRevoke>();
  const perSeat = new Map<string, number>();
  for (const r of [...all].sort((x, y) => y.at - x.at)) {
    if (keep.size >= 16 || (perSeat.get(r.to) || 0) >= 8) continue;
    keep.add(r);
    perSeat.set(r.to, (perSeat.get(r.to) || 0) + 1);
  }
  return all.filter(r => keep.has(r));
}

/** Exact server-emitted queued-payment notice shapes (heist share /
 *  runner heist ack round 61 / chop partnerDirty / seller chop ack
 *  round 60). The client acks these after Game credits/deducts them
 *  so the server can retire the queued payment (round 52); anything
 *  else is never acked and never retires a queue entry. A pre-r60/r61
 *  client does not ack the seller/runner ack — the server
 *  legacy-retires it like other splits (round 55). */
export function isServerSplitNotice(message: unknown): message is string {
  return typeof message === 'string' && (
    /^§M\|heist-split\|(bank-anh-duong|bank-vinh-an|bank-cang)\|\d{1,5}\|[A-Za-z0-9-]{1,80}\|server$/.test(message)
    || /^§M\|heist-split-ack\|(bank-anh-duong|bank-vinh-an|bank-cang)\|\d{1,5}\|[A-Za-z0-9-]{1,80}\|server$/.test(message)
    || /^§M\|theft-chopped\|(veh-\d|stolen-traffic-\d{1,3})\|[a-z]{3,12}\|[A-Za-z0-9-]{0,48}\|[1-5]\|[A-Za-z0-9_-]{0,32}\|\d{1,4}\|\d{1,3}\|[A-Za-z0-9_-]{1,32}$/.test(message)
    || /^§M\|theft-chop-ack\|(veh-\d|stolen-traffic-\d{1,3})\|[a-z]{3,12}\|[A-Za-z0-9-]{0,48}\|[1-5]\|[A-Za-z0-9_-]{0,32}\|\d{1,4}\|\d{1,3}\|server$/.test(message));
}

/** Coerce an untrusted backup (client localStorage / imported file / disk)
 *  into a safe RoomRestoreData, or null when it is not a usable backup.
 *  Every numeric field is clamped so a forged backup cannot mint unbounded
 *  server money/xp or place vehicles outside the world. */
/** Union mission-completion ids under the 32 cap, current mission first
 *  (round 63): order-first slicing let 32 junk ids from an old/forged
 *  backup cut the real 'coop-delivery-1' completion out of the merged
 *  record, and the server keys exactly-once reward / newly-done credit
 *  on completed.includes(mission.id). Lists after the id keep caller
 *  order (pass newer first); nothing is invented when the id is absent. */
export function mergeMissionCompleted(
  missionId: string, ...lists: string[][]
): string[] {
  const all = lists.flat();
  const ordered = all.includes(missionId) ? [missionId, ...all] : all;
  return [...new Set(ordered)].slice(0, 32);
}

export function sanitizeRoomRestore(v: unknown): RoomRestoreData | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  if (d.v !== ROOM_BACKUP_VERSION || !isRoomCode(d.code)) return null;
  const code = normalizeRoomCode(d.code);
  const m = (d.mission && typeof d.mission === 'object' ? d.mission : {}) as Record<string, unknown>;
  const mission: MissionState = {
    id: sanitizeText(m.id, 64, 'coop-delivery-1'),
    title: sanitizeText(m.title, 80, 'Chuyến hàng đầu tiên'),
    stage: isFiniteNumber(m.stage) ? clamp(Math.floor(m.stage), 0, 3) : 0,
    objective: sanitizeText(m.objective, 160, 'Đến điểm nhận hàng ở quảng trường Ánh Dương'),
    target: clampVec(m.target, { x: 14, y: 0, z: 28 }),
    progress: isFiniteNumber(m.progress) ? clamp(Math.round(m.progress), 0, 100) : 0,
    completed: Array.isArray(m.completed)
      ? mergeMissionCompleted(sanitizeText(m.id, 64, 'coop-delivery-1'),
          m.completed.filter((c): c is string => typeof c === 'string' && PROGRESS_KEY.test(c)))
      : [],
    reward: isFiniteNumber(m.reward) ? clamp(Math.round(m.reward), 0, 5000) : 650,
  };
  if (typeof m.choice === 'string') mission.choice = sanitizeText(m.choice, 64);
  const vehicles: VehicleState[] = [];
  if (Array.isArray(d.vehicles)) {
    // Admission by fleet shape, not array order (round 64): the real
    // room fleet is canonical veh-N plus stolen-traffic-N (applyRestore
    // ignores every other id), so 16 foreign ids at the head of an old/
    // edited backup filled the cap and cut the real cars at the tail.
    // Canonical first, then stolen-traffic, then anything else; the
    // scan bound matches progress/pending (cap by valid output).
    const rawVehicles = d.vehicles.slice(0, 8192);
    const rank = (raw: unknown) => {
      const id = raw && typeof raw === 'object'
        ? sanitizeText((raw as Record<string, unknown>).id, 32) : '';
      return /^veh-\d$/.test(id) ? 0
        : /^stolen-traffic-\d{1,3}$/.test(id) ? 1 : 2;
    };
    for (const pass of [0, 1, 2]) for (const raw of rawVehicles) {
      if (vehicles.length >= 16) break;
      if (!raw || typeof raw !== 'object' || rank(raw) !== pass) continue;
      const veh = raw as Record<string, unknown>;
      const id = sanitizeText(veh.id, 32);
      if (!/^[A-Za-z0-9-]{1,32}$/.test(id) || vehicles.some(x => x.id === id)) continue;
      vehicles.push({
        id, kind: sanitizeText(veh.kind, 24, 'sedan'),
        pos: clampVec(veh.pos, { x: 0, y: 0, z: 34 }, 16),
        yaw: normalizeYaw(veh.yaw),
        speed: 0, steer: 0, driver: null, passenger: null, // seats never restore occupied
        color: sanitizeColor(veh.color, '#e8e3d8'),
        plate: sanitizeText(veh.plate, 16, 'VD-2026'),
        health: isFiniteNumber(veh.health) ? clamp(veh.health, 0, 100) : 100,
        ...(veh.stolen === true ? { stolen: true } : {}),
        ...(typeof veh.stolenBy === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(veh.stolenBy)
          ? { stolenBy: veh.stolenBy } : {}),
        ...(typeof veh.sourceId === 'string' && /^[A-Za-z0-9-]{1,48}$/.test(veh.sourceId)
          ? { sourceId: veh.sourceId } : {}),
        ...(isFiniteNumber(veh.heat) ? { heat: clamp(Math.round(veh.heat), 1, 5) } : {}),
        ...(isFiniteNumber(veh.condition) ? { condition: clamp(veh.condition, 0, 100) } : {}),
        ...(isFiniteNumber(veh.soldUntil) && veh.soldUntil > 0
          ? { soldUntil: Math.min(Math.floor(veh.soldUntil), Date.now() + 86400000) } : {}),
      });
    }
  }
  const w = (d.world && typeof d.world === 'object' ? d.world : {}) as Record<string, unknown>;
  const world = {
    time: isFiniteNumber(w.time) ? ((w.time % 24) + 24) % 24 : 17.35,
    weather: isWeatherKind(w.weather) ? w.weather : 'nắng nhẹ',
    npcSeed: isFiniteNumber(w.npcSeed) ? Math.floor(Math.abs(w.npcSeed)) % 1_000_000_000 : 1,
  };
  const progress: RoomRestoreData['progress'] = [];
  if (Array.isArray(d.progress)) {
    const seen = new Set<string>();
    for (const raw of d.progress.slice(0, 8192)) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      if (typeof p.key !== 'string' || !PROGRESS_KEY.test(p.key) || seen.has(p.key)) continue;
      seen.add(p.key);
      progress.push({
        key: p.key,
        by: sanitizeText(p.by, 32),
        at: clampTimestamp(p.at),
      });
    }
  }
  const players: PersistedPlayer[] = [];
  if (Array.isArray(d.players)) {
    // Scan bound like progress/pending (round 64): slice(0, 64) let 64
    // junk entries (no tokenHash) at the head cut both real seats at
    // the tail of an old/edited backup; the 2-seat cap below already
    // bounds valid output.
    for (const raw of d.players.slice(0, 8192)) {
      if (players.length >= MAX_PLAYERS) break;
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      const id = sanitizeText(p.id, 32);
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || players.some(x => x.id === id)) continue;
      if (typeof p.tokenHash !== 'string' || !TOKEN_HASH.test(p.tokenHash)) continue;
      players.push({
        id,
        name: sanitizeDisplayName(p.name, 24, 'Người chơi'),
        avatar: sanitizeText(p.avatar, 16, '🌆'),
        appearance: sanitizeAppearance(p.appearance),
        host: p.host === true,
        pos: clampVec(p.pos, { x: 0, y: 0, z: 18 }),
        yaw: normalizeYaw(p.yaw),
        money: isFiniteNumber(p.money) ? clamp(Math.round(p.money), 0, 1_000_000) : 850,
        xp: isFiniteNumber(p.xp) ? clamp(Math.round(p.xp), 0, 1_000_000) : 0,
        level: isFiniteNumber(p.level) ? clamp(Math.floor(p.level), 1, 999) : 1,
        tokenHash: p.tokenHash,
        ...(p.left === true ? { left: true } : {}),
      });
    }
  }
  const sharedWorld = sanitizeRoomWorldSnapshot(d.worldSnapshot);
  const epoch = typeof d.epoch === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(d.epoch)
    ? d.epoch : undefined;
  const foundingHostId = typeof d.foundingHostId === 'string'
    && SEAT_ID.test(d.foundingHostId)
    && players.some(p => p.id === d.foundingHostId)
    ? d.foundingHostId : undefined;
  // Seat filter INSIDE the cap (round 55): filtering after let
  // valid-shaped splits for invented seats fill the 64 cap, then get
  // filtered out, taking the real seats' payments with them.
  const seatIds = new Set(players.map(p => p.id));
  const pendingSplits = sanitizePendingSplits(d.pendingSplits, seatIds);
  const pendingRevokes = sanitizePendingRevokes(d.pendingRevokes, seatIds);
  return {
    v: ROOM_BACKUP_VERSION, code,
    ...(epoch ? { epoch } : {}),
    ...(foundingHostId ? { foundingHostId } : {}),
    ...(pendingSplits.length ? { pendingSplits } : {}),
    ...(pendingRevokes.length ? { pendingRevokes } : {}),
    version: isFiniteNumber(d.version) ? clamp(Math.floor(d.version), 0, MAX_ROOM_VERSION) : 0,
    savedAt: clampTimestamp(d.savedAt),
    roomName: sanitizeDisplayName(d.roomName, 36, 'Căn cứ Ánh Dương'),
    locked: d.locked === true,
    mission, vehicles, world,
    // Cap AFTER validation (round 52): slicing the raw array at 512 let
    // junk/duplicate entries eat every slot and cut the reserved
    // chop/heist-bank cooldown records at the tail. Reserved + newest
    // survive, same rule as every other progress merge.
    progress: capProgressEntries(progress, 512), players,
    // A world snapshot for a different room is never adopted.
    ...(sharedWorld && (!sharedWorld.roomCode || sharedWorld.roomCode === code)
      ? { worldSnapshot: { ...sharedWorld, roomCode: code } } : {}),
  };
}

/** Which of two records for the same room is newer: version first (the
 *  monotonic per-room revision), savedAt only as the tie-breaker. */
export function isNewerRoomRecord(a: RoomRestoreData, b: RoomRestoreData): boolean {
  return a.version !== b.version ? a.version > b.version : a.savedAt > b.savedAt;
}

/** Conflict-safe merge of two records for the SAME room code + epoch
 *  (Supabase row vs client backup, or a stale server instance vs the cloud
 *  row that advanced past it). Shared progress never regresses:
 *  progress keys and mission completions union, mission stage takes the
 *  further record, the shared RoomSnapshotV1 merges via
 *  mergeRoomWorldSnapshot (housing from the newer record), and seat
 *  membership from the strictly newer record (a forgotten/replaced seat
 *  must not resurrect from a stale copy; equal versions union) — for the
 *  same seat (same token hash) the
 *  newer record's position/appearance wins while server money/xp/level
 *  take the max (the server only ever increases them, so max cannot mint
 *  beyond a reward one side already granted). A seat whose token hash
 *  changed was replaced: the newer record wins wholesale, money is never
 *  merged across identities. Room name/lock/world/vehicles come from the
 *  newer record (vehicles union by id, except a dynamic stolen-traffic
 *  vehicle absent from the strictly newer record — sold/impounded there).
 *  Returns null when the records are
 *  for different codes or different epochs — different incarnations of a
 *  code must never merge; the caller decides which incarnation lives. */
export function mergeRoomRestoreData(
  a: RoomRestoreData, b: RoomRestoreData,
): RoomRestoreData | null {
  if (a.code !== b.code) return null;
  if (a.epoch && b.epoch && a.epoch !== b.epoch) return null;
  const newer = isNewerRoomRecord(b, a) ? b : a;
  const older = newer === a ? b : a;

  const progressByKey = new Map<string, RoomRestoreData['progress'][number]>();
  for (const p of [...older.progress, ...newer.progress]) {
    const prev = progressByKey.get(p.key);
    if (!prev || p.at >= prev.at) progressByKey.set(p.key, p);
  }
  const missionBase = newer.mission.stage >= older.mission.stage ? newer.mission : older.mission;
  const mission: MissionState = {
    ...missionBase, target: { ...missionBase.target },
    completed: mergeMissionCompleted(missionBase.id,
      newer.mission.completed, older.mission.completed),
  };
  // Newer fleet first so the 16-vehicle cap (sanitize limit) keeps it;
  // union of two valid fleets otherwise produced a 32-vehicle record the
  // next sanitize silently truncated.
  const vehiclesById = new Map<string, VehicleState>();
  for (const v of newer.vehicles) vehiclesById.set(v.id, { ...v, pos: { ...v.pos } });
  for (const v of older.vehicles) {
    // A dynamic stolen-traffic vehicle absent from the strictly newer
    // record was chopped/impounded there (the server deletes it from
    // the fleet; canonical veh-N only gain a soldUntil tombstone).
    // Unioning it back resurrected the sold car for a second chop —
    // the same strictly-newer-wins rule seats/pending splits already
    // follow. Equal-version divergence still unions: a theft spawned
    // on one side must not vanish because the other side diverged.
    if (a.version !== b.version && /^stolen-traffic-\d{1,3}$/.test(v.id)) continue;
    if (!vehiclesById.has(v.id) && vehiclesById.size < 16)
      vehiclesById.set(v.id, { ...v, pos: { ...v.pos } });
  }

  const playersById = new Map<string, PersistedPlayer>();
  // Newer record's seats first so the 2-seat cap keeps them when the older
  // record still carries a seat that was since replaced/forgotten.
  for (const p of newer.players) playersById.set(p.id, { ...p, pos: { ...p.pos }, appearance: { ...p.appearance } });
  // Membership: when one record is strictly newer, a seat absent from it
  // was removed on purpose (forget / seat replacement) — unioning it back
  // resurrected a forgotten guest holding the seat forever, so the partner
  // could never invite anyone new. Only equal-version records (concurrent
  // divergence, neither authoritative) union their seats.
  const unionSeats = a.version === b.version;
  for (const p of older.players) {
    const cur = playersById.get(p.id);
    if (!cur) {
      if (unionSeats && playersById.size < MAX_PLAYERS)
        playersById.set(p.id, { ...p, pos: { ...p.pos }, appearance: { ...p.appearance } });
    } else if (cur.tokenHash === p.tokenHash) {
      cur.money = Math.max(cur.money, p.money);
      cur.xp = Math.max(cur.xp, p.xp);
      cur.level = Math.max(cur.level, p.level);
    }
    // Different token hash: seat was replaced — newer record already won.
  }
  // Exactly one host flag survives: the newer record's host if present.
  const players = [...playersById.values()].slice(0, MAX_PLAYERS);
  const hostId = newer.players.find(p => p.host)?.id;
  if (hostId && players.some(p => p.id === hostId))
    players.forEach(p => { p.host = p.id === hostId; });

  let worldSnapshot: RoomWorldSnapshotV1 | undefined;
  if (older.worldSnapshot && newer.worldSnapshot) {
    worldSnapshot = mergeRoomWorldSnapshot(
      { ...older.worldSnapshot, roomCode: a.code },
      { ...newer.worldSnapshot, roomCode: a.code },
      { allowHousing: true }, // incoming here IS the newer record
    ).snapshot;
  } else {
    const only = newer.worldSnapshot || older.worldSnapshot;
    if (only) worldSnapshot = { ...only, roomCode: a.code };
  }

  // Pending splits are NOT union-monotonic: delivery removes them, so
  // unioning an older record back in would resurrect (and re-pay) a
  // split the newer record already delivered. Strictly newer record
  // wins wholesale (like seat membership); equal versions union deduped.
  const pendingByKey = new Map<string, PendingPartnerSplit>();
  const pendingSources = a.version === b.version
    ? [...(older.pendingSplits ?? []), ...(newer.pendingSplits ?? [])]
    : [...(newer.pendingSplits ?? [])];
  for (const s of pendingSources)
    if (players.some(p => p.id === s.to))
      pendingByKey.set(s.to + '\n' + s.message, s);
  // Cap per seat keeping the NEWEST stamps (round 55): slice(0, 64)
  // over older-first union dropped the newer record's payments when
  // the union exceeded the cap, keeping only stale entries.
  const pendingKeep = new Set<PendingPartnerSplit>();
  const pendingPerSeat = new Map<string, number>();
  for (const s of [...pendingByKey.values()].sort((x, y) => y.at - x.at)) {
    if (pendingKeep.size >= 64 || (pendingPerSeat.get(s.to) || 0) >= 32) continue;
    pendingKeep.add(s);
    pendingPerSeat.set(s.to, (pendingPerSeat.get(s.to) || 0) + 1);
  }
  const pendingSplits = [...pendingByKey.values()]
    .filter(s => pendingKeep.has(s));
  // Revokes follow the same rule as splits: delivery/ack removes them,
  // so only the strictly newer record's queue is authoritative; equal
  // versions union deduped per (seat, home), latest stamp wins.
  const revokeByKey = new Map<string, PendingHousingRevoke>();
  const revokeSources = a.version === b.version
    ? [...(older.pendingRevokes ?? []), ...(newer.pendingRevokes ?? [])]
    : [...(newer.pendingRevokes ?? [])];
  for (const r of revokeSources) {
    if (!players.some(p => p.id === r.to)) continue;
    const key = r.to + '\n' + r.homeIndex;
    const prev = revokeByKey.get(key);
    if (!prev || r.at >= prev.at) revokeByKey.set(key, r);
  }
  // Per-seat cap, latest kept (round 55, same as splits above).
  const revokeKeep = new Set<PendingHousingRevoke>();
  const revokePerSeat = new Map<string, number>();
  for (const r of [...revokeByKey.values()].sort((x, y) => y.at - x.at)) {
    if (revokeKeep.size >= 16 || (revokePerSeat.get(r.to) || 0) >= 8) continue;
    revokeKeep.add(r);
    revokePerSeat.set(r.to, (revokePerSeat.get(r.to) || 0) + 1);
  }
  const pendingRevokes = [...revokeByKey.values()]
    .filter(r => revokeKeep.has(r));
  const foundingHostId = [newer.foundingHostId, older.foundingHostId]
    .find(id => id && players.some(p => p.id === id));

  return {
    v: ROOM_BACKUP_VERSION, code: a.code,
    ...(newer.epoch || older.epoch ? { epoch: newer.epoch || older.epoch } : {}),
    ...(foundingHostId ? { foundingHostId } : {}),
    ...(pendingSplits.length ? { pendingSplits } : {}),
    ...(pendingRevokes.length ? { pendingRevokes } : {}),
    version: Math.max(a.version, b.version),
    savedAt: Math.max(a.savedAt, b.savedAt),
    roomName: newer.roomName, locked: newer.locked,
    mission, vehicles: [...vehiclesById.values()],
    world: { ...newer.world },
    // Cap keeps reserved cooldown records + the NEWEST keys (round
    // 32/44, see capProgressEntries).
    progress: capProgressEntries([...progressByKey.values()], 512),
    players,
    ...(worldSnapshot ? { worldSnapshot } : {}),
  };
}

/** Proof that a client-carried backup really came from a room the server
 *  already knows (RAM seats or the Supabase row): the presenter's token
 *  hash must match a seat in the backup, AND the backup must share at
 *  least one seat (id + token hash) with the known room. A backup whose
 *  seats are all invented proves nothing — its token hashes are
 *  self-asserted, so "my token is in my backup" alone must never let a
 *  forged high-version backup merge over (and evict) the real seats.
 *  A legitimate newer backup always passes: it carries both seats, so
 *  the partner's seat matches the known room even when the presenter's
 *  own seat is newer than the known copy. */
export function restoreSeatProof(
  restore: RoomRestoreData,
  knownSeats: { id: string; tokenHash: string }[],
  presenterTokenHash: string,
): boolean {
  if (!presenterTokenHash || !knownSeats.length) return false;
  if (!restore.players.some(p => p.tokenHash === presenterTokenHash)) return false;
  return restore.players.some(p =>
    knownSeats.some(k => k.id === p.id && k.tokenHash === p.tokenHash));
}

// --- Inbound room snapshot (client side) ---
// The server sanitizes everything a peer sends, but the client must not
// trust the wire either (compromised/misconfigured server, ws:// MITM on a
// dev deployment): Game.applySnapshot dereferences players/vehicles/
// mission/world and applies money/xp deltas, so a malformed snapshot used
// to crash the frame or NaN the economy. Coerce into the exact closed
// shape, or null when it is not a snapshot at all.
export function sanitizeRoomSnapshot(v: unknown): RoomSnapshot | null {
  if (!isPlainObj(v) || v.type !== 'snapshot' || !isRoomCode(v.code)) return null;
  const code = normalizeRoomCode(v.code);
  const players: PlayerState[] = [];
  if (Array.isArray(v.players)) {
    for (const raw of v.players.slice(0, 8)) {
      if (players.length >= MAX_PLAYERS) break;
      if (!isPlainObj(raw)) continue;
      const id = sanitizeText(raw.id, 32);
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || players.some(p => p.id === id)) continue;
      players.push({
        id,
        name: sanitizeDisplayName(raw.name, 24, 'Người chơi'),
        avatar: sanitizeText(raw.avatar, 16, '🌆'),
        appearance: sanitizeAppearance(raw.appearance),
        ready: raw.ready === true, mic: raw.mic === true,
        ping: isFiniteNumber(raw.ping) ? clamp(Math.round(raw.ping), 0, 2000) : 0,
        connected: raw.connected === true, host: raw.host === true,
        pos: clampVec(raw.pos, { x: 0, y: 0, z: 18 }),
        yaw: normalizeYaw(raw.yaw),
        speed: isFiniteNumber(raw.speed) ? clamp(raw.speed, -30, 85) : 0,
        anim: typeof raw.anim === 'string' && /^[a-z-]{1,16}$/.test(raw.anim) ? raw.anim : 'idle',
        vehicleId: typeof raw.vehicleId === 'string' && /^[A-Za-z0-9-]{1,32}$/.test(raw.vehicleId)
          ? raw.vehicleId : null,
        seat: raw.seat === 1 ? 1 : 0,
        seq: isFiniteNumber(raw.seq) ? clamp(Math.floor(raw.seq), 0, MAX_ROOM_VERSION) : 0,
        money: isFiniteNumber(raw.money) ? clamp(Math.round(raw.money), 0, 100_000_000) : 0,
        xp: isFiniteNumber(raw.xp) ? clamp(Math.round(raw.xp), 0, 100_000_000) : 0,
        level: isFiniteNumber(raw.level) ? clamp(Math.floor(raw.level), 1, 999) : 1,
        ...(raw.hidden === true ? { hidden: true } : {}),
        ...(typeof raw.tokenHash === 'string' && TOKEN_HASH.test(raw.tokenHash)
          ? { tokenHash: raw.tokenHash } : {}),
        ...(raw.left === true ? { left: true } : {}),
      });
    }
  }
  const vehicles: VehicleState[] = [];
  if (Array.isArray(v.vehicles)) {
    for (const raw of v.vehicles.slice(0, 16)) {
      if (!isPlainObj(raw)) continue;
      const id = sanitizeText(raw.id, 32);
      if (!/^[A-Za-z0-9-]{1,32}$/.test(id) || vehicles.some(x => x.id === id)) continue;
      const seatId = (x: unknown) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(x) ? x : null;
      vehicles.push({
        id, kind: sanitizeText(raw.kind, 24, 'sedan'),
        pos: clampVec(raw.pos, { x: 0, y: 0, z: 34 }),
        yaw: normalizeYaw(raw.yaw),
        speed: isFiniteNumber(raw.speed) ? clamp(raw.speed, -30, 85) : 0,
        steer: isFiniteNumber(raw.steer) ? clamp(raw.steer, -1.2, 1.2) : 0,
        driver: seatId(raw.driver), passenger: seatId(raw.passenger),
        color: sanitizeColor(raw.color, '#e8e3d8'),
        plate: sanitizeText(raw.plate, 16, 'VD-2026'),
        health: isFiniteNumber(raw.health) ? clamp(raw.health, 0, 100) : 100,
        ...(raw.stolen === true ? { stolen: true } : {}),
        ...(typeof raw.stolenBy === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(raw.stolenBy)
          ? { stolenBy: raw.stolenBy } : {}),
        ...(typeof raw.sourceId === 'string' && /^[A-Za-z0-9-]{1,48}$/.test(raw.sourceId)
          ? { sourceId: raw.sourceId } : {}),
        ...(isFiniteNumber(raw.heat) ? { heat: clamp(Math.round(raw.heat), 1, 5) } : {}),
        ...(isFiniteNumber(raw.condition) ? { condition: clamp(raw.condition, 0, 100) } : {}),
        ...(isFiniteNumber(raw.soldUntil) && raw.soldUntil > 0
          ? { soldUntil: Math.min(Math.floor(raw.soldUntil), Date.now() + 86400000) } : {}),
      });
    }
  }
  const m = isPlainObj(v.mission) ? v.mission : {};
  const mission: MissionState = {
    id: sanitizeText(m.id, 64, 'coop-delivery-1'),
    title: sanitizeText(m.title, 80, 'Chuyến hàng đầu tiên'),
    stage: isFiniteNumber(m.stage) ? clamp(Math.floor(m.stage), 0, 3) : 0,
    objective: sanitizeText(m.objective, 160, ''),
    target: clampVec(m.target, { x: 14, y: 0, z: 28 }),
    progress: isFiniteNumber(m.progress) ? clamp(Math.round(m.progress), 0, 100) : 0,
    completed: Array.isArray(m.completed)
      ? mergeMissionCompleted(sanitizeText(m.id, 64, 'coop-delivery-1'),
          m.completed.filter((c): c is string => typeof c === 'string' && PROGRESS_KEY.test(c)))
      : [],
    reward: isFiniteNumber(m.reward) ? clamp(Math.round(m.reward), 0, 5000) : 0,
    ...(typeof m.choice === 'string' ? { choice: sanitizeText(m.choice, 64) } : {}),
  };
  const w = isPlainObj(v.world) ? v.world : {};
  return {
    type: 'snapshot',
    tick: isFiniteNumber(v.tick) ? Math.max(0, Math.floor(v.tick)) : 0,
    serverTime: clampTimestamp(v.serverTime),
    code, roomName: sanitizeDisplayName(v.roomName, 36, 'Căn cứ Ánh Dương'),
    locked: v.locked === true, players, vehicles, mission,
    world: {
      time: isFiniteNumber(w.time) ? ((w.time % 24) + 24) % 24 : 17.35,
      weather: isWeatherKind(w.weather) ? w.weather : 'nắng nhẹ',
      npcSeed: isFiniteNumber(w.npcSeed) ? Math.floor(Math.abs(w.npcSeed)) % 1_000_000_000 : 1,
    },
    events: Array.isArray(v.events)
      ? v.events.filter((e): e is string => typeof e === 'string').slice(0, 16)
        .map(e => sanitizeText(e, 160)).filter(Boolean)
      : [],
    ...(isFiniteNumber(v.version)
      ? { version: clamp(Math.floor(v.version), 0, MAX_ROOM_VERSION) } : {}),
    ...(isFiniteNumber(v.savedAt) ? { savedAt: clampTimestamp(v.savedAt) } : {}),
    ...(typeof v.persistent === 'boolean' ? { persistent: v.persistent } : {}),
    ...(typeof v.roomEpoch === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v.roomEpoch)
      ? { roomEpoch: v.roomEpoch } : {}),
    ...(Array.isArray(v.progressKeys)
      ? { progressKeys: [...new Set(v.progressKeys
          .filter((k): k is string => typeof k === 'string' && PROGRESS_KEY.test(k)))].slice(0, 512) }
      : {}),
    ...(Array.isArray(v.reservedProgressStamps)
      ? { reservedProgressStamps: [...new Map(v.reservedProgressStamps
          .filter((s): s is { key: string; at: number } => isPlainObj(s)
            && typeof s.key === 'string' && PROGRESS_KEY.test(s.key)
            && (s.key.startsWith('chop:') || s.key.startsWith('heist-bank:'))
            && isFiniteNumber(s.at))
          .map(s => [s.key, { key: s.key, at: clampTimestamp(s.at) }] as const))
          .values()].slice(0, 64) }
      : {}),
    ...(typeof v.foundingHostId === 'string' && SEAT_ID.test(v.foundingHostId)
      && players.some(p => p.id === v.foundingHostId)
      ? { foundingHostId: v.foundingHostId } : {}),
  };
}

/** Remote-player velocity for extrapolation, from SERVER snapshot times.
 *  Arrival-time deltas lie under jitter: snapshots bunch up (5ms apart
 *  after a stall) while the position delta still covers a full 66ms
 *  server tick, so delta/arrivalDt capped at 32 m/s and extrapolation
 *  overshot a sprinting partner by ~4m, then rubber-banded back on the
 *  next snapshot. Server-time deltas stay true through bunching and
 *  packet loss (a dropped snapshot just widens both delta and dt).
 *  Horizontal speed is capped near sprint (8.2) + margin — a seated
 *  remote rides the vehicle interpolation, never this velocity — and
 *  the estimate is smoothed against the previous one so a single
 *  quantization step cannot flip the extrapolation direction. */
export function remoteVelocity(
  prev: Vec3, pos: Vec3, prevServerMs: number, serverMs: number,
  prevVel?: Vec3,
): Vec3 {
  // A non-finite component must never enter the estimate: smoothing
  // against a NaN prevVel would keep the extrapolated position NaN
  // (invisible partner) for the rest of the session.
  const clean = (v?: Vec3): Vec3 => ({
    x: v && Number.isFinite(v.x) ? v.x : 0,
    y: v && Number.isFinite(v.y) ? v.y : 0,
    z: v && Number.isFinite(v.z) ? v.z : 0,
  });
  const fallback = clean(prevVel);
  if (!Number.isFinite(prevServerMs) || !Number.isFinite(serverMs)) return fallback;
  if (![prev.x, prev.y, prev.z, pos.x, pos.y, pos.z].every(Number.isFinite))
    return { x: 0, y: 0, z: 0 };
  const dt = (serverMs - prevServerMs) / 1000;
  if (dt < 0.02 || dt > 1) return fallback; // duplicate/stale or long stall: keep last estimate
  // Teleport/respawn/interior jump: displacement no on-foot speed can
  // cover in dt is a discontinuity, not motion. Reading it as capped
  // 11 m/s velocity extrapolated the partner ~2m past their landing
  // spot, then rubber-banded back. Zero the estimate; the next
  // snapshot rebuilds it from real movement. (Seated remotes render
  // from the vehicle, so fast-car displacement zeroing is harmless.)
  if (Math.hypot(pos.x - prev.x, pos.z - prev.z) > Math.max(3, 16 * dt)
    || Math.abs(pos.y - prev.y) > Math.max(3, 18 * dt))
    return { x: 0, y: 0, z: 0 };
  let vx = (pos.x - prev.x) / dt;
  let vz = (pos.z - prev.z) / dt;
  const vy = Math.max(-14, Math.min(14, (pos.y - prev.y) / dt));
  const h = Math.hypot(vx, vz);
  if (h > 11) { vx *= 11 / h; vz *= 11 / h; }
  if (prevVel) {
    const a = 0.55;
    vx = fallback.x + (vx - fallback.x) * a;
    vz = fallback.z + (vz - fallback.z) * a;
    return { x: vx, y: fallback.y + (vy - fallback.y) * a, z: vz };
  }
  return { x: vx, y: vy, z: vz };
}
