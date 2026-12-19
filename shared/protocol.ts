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
  tokenHash?:string };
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
  progressKeys?:string[] };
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
/** World bounds shared by client movement clamping and server validation. */
export const WORLD_LIMIT = 1150;

export const ROOM_CODE_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeRoomCode(random:()=>number=Math.random){let s='';for(let i=0;i<6;i++)s+=ROOM_CODE_ALPHABET[Math.floor(random()*ROOM_CODE_ALPHABET.length)];return s;}
export function isRoomCode(v:unknown):v is string{return typeof v==='string'&&/^[A-HJ-NP-Z2-9]{6}$/.test(v.trim().toUpperCase());}
export function clamp(v:number,a:number,b:number){return Math.max(a,Math.min(b,v));}
export function lerp(a:number,b:number,t:number){return a+(b-a)*t;}
export function angleLerp(a:number,b:number,t:number){let d=(b-a)%(Math.PI*2);if(d>Math.PI)d-=Math.PI*2;if(d<-Math.PI)d+=Math.PI*2;return a+d*t;}

// --- Validation helpers (server must never trust wire shapes) ---

export function isFiniteNumber(v:unknown):v is number{return typeof v==='number'&&Number.isFinite(v);}
export function isVec3(v:unknown):v is Vec3{
  if(!v||typeof v!=='object')return false;
  const p=v as Record<string,unknown>;
  return isFiniteNumber(p.x)&&isFiniteNumber(p.y)&&isFiniteNumber(p.z);
}
/** Strip control characters and cap length; returns fallback when empty/non-string. */
export function sanitizeText(v:unknown,maxLength:number,fallback=''):string{
  if(typeof v!=='string')return fallback;
  const cleaned=v.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,maxLength);
  return cleaned||fallback;
}
const HEX_COLOR=/^#[0-9a-fA-F]{6}$/;
function sanitizeColor(v:unknown,fallback:string):string{return typeof v==='string'&&HEX_COLOR.test(v)?v.toLowerCase():fallback;}
function sanitizeIndex(v:unknown,fallback:number):number{return isFiniteNumber(v)?clamp(Math.floor(v),0,32):fallback;}
/** Coerce arbitrary wire data into a safe Appearance, field by field. */
export function sanitizeAppearance(v:unknown):Appearance{
  const a=(v&&typeof v==='object'?v:{}) as Record<string,unknown>;const d=defaultAppearance;
  return {
    skin:sanitizeColor(a.skin,d.skin), hair:sanitizeColor(a.hair,d.hair),
    hairStyle:sanitizeIndex(a.hairStyle,d.hairStyle), face:sanitizeIndex(a.face,d.face),
    shirt:sanitizeColor(a.shirt,d.shirt), pants:sanitizeColor(a.pants,d.pants), shoes:sanitizeColor(a.shoes,d.shoes),
    hat:sanitizeIndex(a.hat,d.hat), glasses:sanitizeIndex(a.glasses,d.glasses),
    backpack:sanitizeIndex(a.backpack,d.backpack), accessory:sanitizeIndex(a.accessory,d.accessory),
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

// --- TURN configuration validation (client build-time env) ---
// A malformed VITE_TURN_URL (missing turn:/turns: scheme, no host) makes
// `new RTCPeerConnection` throw and, worse, used to count as "TURN
// configured" in diagnostics. Only syntactically usable URLs count.
export function parseTurnUrls(raw:unknown):{urls:string[];invalid:string[]}{
  const urls:string[]=[];const invalid:string[]=[];
  for(const part of String(raw??'').split(',')){
    const u=part.trim();if(!u)continue;
    // turn(s):host[:port][?transport=udp|tcp|tls] — no userinfo (credentials
    // belong in VITE_TURN_USERNAME/CREDENTIAL), port must be usable, and a
    // bogus transport makes RTCPeerConnection throw, so it must not count
    // as "TURN configured" in diagnostics either.
    const m=/^turns?:([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?(?:\?transport=(udp|tcp|tls))?$/i.exec(u);
    if(m&&(!m[2]||(Number(m[2])>=1&&Number(m[2])<=65535)))urls.push(u);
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
export function recordProgressKey(
  progress: Map<string, { by: string; at: number }>,
  key: string, by: string, now: number, cap: number,
): boolean {
  if (progress.has(key)) return false;
  while (progress.size >= cap) {
    const oldest = progress.keys().next().value;
    if (oldest === undefined) break;
    progress.delete(oldest);
  }
  progress.set(key, { by, at: now });
  return true;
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
    for (const [k, val] of Object.entries(v.rented).slice(0, 16)) {
      if (/^[a-z0-9-]{1,40}$/.test(k) && isFiniteNumber(val) && val > 0)
        rented[k] = Math.min(val, Date.now() + 366 * 86400000);
    }
  }
  const furniture: RoomWorldHousing['furniture'] = [];
  if (Array.isArray(v.furniture)) {
    for (const raw of v.furniture.slice(0, 160)) {
      if (!isPlainObj(raw)) continue;
      const kind = sanitizeText(raw.kind, 40);
      const home = sanitizeText(raw.home, 40);
      if (!/^[a-z0-9-]{1,40}$/.test(kind) || !/^[a-z0-9-]{1,40}$/.test(home)) continue;
      furniture.push({
        uid: sanitizeText(raw.uid, 40) || `f${furniture.length}`,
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
    for (const [k, val] of Object.entries(campaign.choices).slice(0, 64))
      if (typeof val === 'string' && k.length <= 40) choices[k] = sanitizeText(val, 60);
  }
  const jobs: RoomWorldSnapshotV1['jobs'] = {};
  if (isPlainObj(v.jobs)) {
    for (const [k, val] of Object.entries(v.jobs).slice(0, 32)) {
      if (!isPlainObj(val)) continue;
      jobs[sanitizeText(k, 40)] = {
        level: Math.floor(snapNum(val.level, 1, 99, 1)),
        xp: Math.floor(snapNum(val.xp, 0, 1_000_000, 0)),
        done: Math.floor(snapNum(val.done, 0, 100000, 0)),
      };
    }
  }
  const storyRaw = isPlainObj(v.story) ? v.story : {};
  const rel: Record<string, number> = {};
  if (isPlainObj(storyRaw.rel)) {
    for (const [k, val] of Object.entries(storyRaw.rel).slice(0, 16))
      rel[sanitizeText(k, 40)] = Math.round(snapNum(val, -10, 10, 0));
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
      if (text.length <= 8192) config = JSON.parse(text) as Record<string, unknown>;
    } catch { config = {}; }
  }
  const states: RoomWorldSnapshotV1['vehicles']['states'] = [];
  if (Array.isArray(vehiclesRaw.states)) {
    for (const raw of vehiclesRaw.states.slice(0, 32)) {
      if (!isPlainObj(raw) || typeof raw.id !== 'string') continue;
      states.push({
        id: sanitizeText(raw.id, 40),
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
    savedAt: Math.floor(snapNum(v.savedAt, 0, Number.MAX_SAFE_INTEGER, 0)),
    roomCode: isRoomCode(v.roomCode) ? String(v.roomCode).trim().toUpperCase() : '',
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
  const choices = { ...incoming.campaign.choices };
  for (const [k, val] of Object.entries(stored.campaign.choices)) {
    if (choices[k] && choices[k] !== val) conflicts.push(`choice:${k}`);
    choices[k] = val; // already-recorded choice wins, never silently rewritten
  }
  const jobs = { ...incoming.jobs };
  for (const [k, val] of Object.entries(stored.jobs)) {
    const r = jobs[k];
    if (!r || val.done > r.done || (val.done === r.done && val.xp > r.xp)) jobs[k] = val;
  }
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  const debtPaid = stored.story.debtPaid || incoming.story.debtPaid;
  const story: RoomWorldStory = {
    rel: { ...further.story.rel },
    clues: union(stored.story.clues, incoming.story.clues),
    keepsakes: union(stored.story.keepsakes, incoming.story.keepsakes),
    debt: debtPaid ? 0 : Math.min(stored.story.debt, incoming.story.debt),
    debtPaid,
    ending: further.story.ending || stored.story.ending || incoming.story.ending,
    epilogueDone: union(stored.story.epilogueDone, incoming.story.epilogueDone),
    beatsSeen: union(stored.story.beatsSeen, incoming.story.beatsSeen),
  };
  const newer = incoming.savedAt >= stored.savedAt ? incoming : stored;
  let housing = stored.housing;
  let housingAccepted = false;
  if (JSON.stringify(incoming.housing) !== JSON.stringify(stored.housing)) {
    if (opts.allowHousing) { housing = incoming.housing; housingAccepted = true; }
    else conflicts.push('housing:not-host');
  } else housingAccepted = true;
  return {
    conflicts, housingAccepted,
    snapshot: {
      version: 1,
      savedAt: Math.max(stored.savedAt, incoming.savedAt),
      roomCode: stored.roomCode || incoming.roomCode,
      campaign: {
        chapter: further.campaign.chapter,
        mission: Math.max(stored.campaign.mission, incoming.campaign.mission),
        choices,
      },
      completed: union(stored.completed, incoming.completed),
      collections: union(stored.collections, incoming.collections),
      jobs, story, housing,
      vehicles: {
        owned: union(stored.vehicles.owned, incoming.vehicles.owned),
        config: { ...stored.vehicles.config, ...incoming.vehicles.config },
        states: newer.vehicles.states.length ? newer.vehicles.states : stored.vehicles.states,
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
export type RoomRestoreData = {
  v: typeof ROOM_BACKUP_VERSION; code: string; version: number; savedAt: number;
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
function clampVec(v: unknown, fallback: Vec3): Vec3 {
  if (!isVec3(v)) return { ...fallback };
  return { x: clamp(v.x, -WORLD_LIMIT, WORLD_LIMIT), y: clamp(v.y, 0, 80), z: clamp(v.z, -WORLD_LIMIT, WORLD_LIMIT) };
}

/** Coerce an untrusted backup (client localStorage / imported file / disk)
 *  into a safe RoomRestoreData, or null when it is not a usable backup.
 *  Every numeric field is clamped so a forged backup cannot mint unbounded
 *  server money/xp or place vehicles outside the world. */
export function sanitizeRoomRestore(v: unknown): RoomRestoreData | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  if (d.v !== ROOM_BACKUP_VERSION || !isRoomCode(d.code)) return null;
  const code = String(d.code).trim().toUpperCase();
  const m = (d.mission && typeof d.mission === 'object' ? d.mission : {}) as Record<string, unknown>;
  const mission: MissionState = {
    id: sanitizeText(m.id, 64, 'coop-delivery-1'),
    title: sanitizeText(m.title, 80, 'Chuyến hàng đầu tiên'),
    stage: isFiniteNumber(m.stage) ? clamp(Math.floor(m.stage), 0, 3) : 0,
    objective: sanitizeText(m.objective, 160, 'Đến điểm nhận hàng ở quảng trường Ánh Dương'),
    target: clampVec(m.target, { x: 14, y: 0, z: 28 }),
    progress: isFiniteNumber(m.progress) ? clamp(Math.round(m.progress), 0, 100) : 0,
    completed: Array.isArray(m.completed)
      ? [...new Set(m.completed.filter((c): c is string => typeof c === 'string' && PROGRESS_KEY.test(c)))].slice(0, 32)
      : [],
    reward: isFiniteNumber(m.reward) ? clamp(Math.round(m.reward), 0, 5000) : 650,
  };
  if (typeof m.choice === 'string') mission.choice = sanitizeText(m.choice, 64);
  const vehicles: VehicleState[] = [];
  if (Array.isArray(d.vehicles)) {
    for (const raw of d.vehicles.slice(0, 16)) {
      if (!raw || typeof raw !== 'object') continue;
      const veh = raw as Record<string, unknown>;
      const id = sanitizeText(veh.id, 32);
      if (!/^[A-Za-z0-9-]{1,32}$/.test(id) || vehicles.some(x => x.id === id)) continue;
      vehicles.push({
        id, kind: sanitizeText(veh.kind, 24, 'sedan'),
        pos: clampVec(veh.pos, { x: 0, y: 0, z: 34 }),
        yaw: isFiniteNumber(veh.yaw) ? veh.yaw : 0,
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
          ? { soldUntil: Math.floor(veh.soldUntil) } : {}),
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
    for (const raw of d.progress.slice(0, 512)) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      if (typeof p.key !== 'string' || !PROGRESS_KEY.test(p.key) || seen.has(p.key)) continue;
      seen.add(p.key);
      progress.push({
        key: p.key,
        by: sanitizeText(p.by, 32),
        at: isFiniteNumber(p.at) ? Math.max(0, Math.floor(p.at)) : 0,
      });
    }
  }
  const players: PersistedPlayer[] = [];
  if (Array.isArray(d.players)) {
    for (const raw of d.players.slice(0, MAX_PLAYERS)) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      const id = sanitizeText(p.id, 32);
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || players.some(x => x.id === id)) continue;
      if (typeof p.tokenHash !== 'string' || !TOKEN_HASH.test(p.tokenHash)) continue;
      players.push({
        id,
        name: sanitizeText(p.name, 24, 'Người chơi'),
        avatar: sanitizeText(p.avatar, 16, '🌆'),
        appearance: sanitizeAppearance(p.appearance),
        host: p.host === true,
        pos: clampVec(p.pos, { x: 0, y: 0, z: 18 }),
        yaw: isFiniteNumber(p.yaw) ? p.yaw : 0,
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
  return {
    v: ROOM_BACKUP_VERSION, code,
    ...(epoch ? { epoch } : {}),
    version: isFiniteNumber(d.version) ? Math.max(0, Math.floor(d.version)) : 0,
    savedAt: isFiniteNumber(d.savedAt) ? Math.max(0, Math.floor(d.savedAt)) : 0,
    roomName: sanitizeText(d.roomName, 36, 'Căn cứ Ánh Dương'),
    locked: d.locked === true,
    mission, vehicles, world, progress, players,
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
 *  records union by player id — for the same seat (same token hash) the
 *  newer record's position/appearance wins while server money/xp/level
 *  take the max (the server only ever increases them, so max cannot mint
 *  beyond a reward one side already granted). A seat whose token hash
 *  changed was replaced: the newer record wins wholesale, money is never
 *  merged across identities. Room name/lock/world/vehicles come from the
 *  newer record (vehicles union by id). Returns null when the records are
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
    completed: [...new Set([...older.mission.completed, ...newer.mission.completed])],
  };
  const vehiclesById = new Map<string, VehicleState>();
  for (const v of [...older.vehicles, ...newer.vehicles])
    vehiclesById.set(v.id, { ...v, pos: { ...v.pos } });

  const playersById = new Map<string, PersistedPlayer>();
  // Newer record's seats first so the 2-seat cap keeps them when the older
  // record still carries a seat that was since replaced/forgotten.
  for (const p of newer.players) playersById.set(p.id, { ...p, pos: { ...p.pos }, appearance: { ...p.appearance } });
  for (const p of older.players) {
    const cur = playersById.get(p.id);
    if (!cur) {
      if (playersById.size < MAX_PLAYERS)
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

  return {
    v: ROOM_BACKUP_VERSION, code: a.code,
    ...(newer.epoch || older.epoch ? { epoch: newer.epoch || older.epoch } : {}),
    version: Math.max(a.version, b.version),
    savedAt: Math.max(a.savedAt, b.savedAt),
    roomName: newer.roomName, locked: newer.locked,
    mission, vehicles: [...vehiclesById.values()],
    world: { ...newer.world },
    progress: [...progressByKey.values()].slice(0, 512),
    players,
    ...(worldSnapshot ? { worldSnapshot } : {}),
  };
}
