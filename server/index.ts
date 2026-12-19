// VELOURA: AFTERLIGHT — authoritative 2-player room server.
//
// Authority model: the server owns room membership (max 2, seat held through
// reconnect grace), host role, vehicle seats, mission stage/reward, co-op
// progress de-duplication, world time/weather and hide-and-seek privacy.
// Clients only send intent (input/interact); every wire value is validated
// because a modified client must not be able to mint money, teleport, steal
// a seat, read the hider's position, or crash the process with bad shapes.
//
// Persistence: rooms survive restarts via (1) optional Supabase, env-gated
// and SERVER-only — the secret/service-role key lives only in this process's
// env, the browser never sees it and never talks to Supabase directly;
// (2) a local disk snapshot (VELOURA_DATA_FILE); (3) each client's
// localStorage backup presented on join. Missing/invalid Supabase env or an
// unreachable Supabase degrades to (2)+(3), never to a dead server. See
// docs/persistence.md for schema, RLS and the conflict rules.
//
// Voice: media is WebRTC peer-to-peer; this server only relays sanitized
// `signal` messages (voice offer/answer/ice/bye + shared waypoint, see
// sanitizeSignalData). Strict/symmetric NAT on two real networks needs a TURN relay
// configured at client build time — see the TURN note in shared/protocol.ts.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import {
  makeRoomCode, isRoomCode, sanitizeAppearance, sanitizeText, sanitizeSignalData, isFiniteNumber, isVec3,
  isWeatherKind, isLegacySyncMessage, sanitizeHousingData, recordProgressKey, sanitizeRoomRestore,
  sanitizeRoomWorldSnapshot, mergeRoomWorldSnapshot, roomWorldSnapshotKey,
  mergeRoomRestoreData, isNewerRoomRecord,
  clamp, MAX_PLAYERS, RECONNECT_GRACE_MS, WORLD_LIMIT, ROOM_BACKUP_VERSION, ROOM_RETENTION_MS,
  type ClientMessage, type PlayerState, type VehicleState, type MissionState, type RoomSnapshot, type RoomRestoreData,
  type RoomWorldSnapshotV1, type PersistenceMode,
} from '../shared/protocol.js';

type Client = {
  ws: WebSocket; playerId: string; code: string; token: string;
  lastSeen: number; joinedAt: number; lastMoveAt: number;
  msgWindowStart: number; msgCount: number;
  interactWindowStart: number; interactCount: number;
  housingWindowStart: number; housingCount: number;
  moveCredit: number; creditAt: number;
  lastSeatNoticeAt: number;
  lastHousingNoticeAt: number;
  lastRoomSnapshotAt: number;
};
type Room = {
  code: string; name: string; locked: boolean;
  players: Map<string, PlayerState>; clients: Map<string, Client>;
  disconnectedAt: Map<string, number>;
  vehicles: VehicleState[]; mission: MissionState; created: number;
  world: { time: number; weather: string; npcSeed: number };
  weatherHoldUntil: number;
  interactions: Map<string, { by: string; until: number }>;
  events: string[]; progress: Map<string, { by: string; at: number }>;
  hideSeek?: { seeker: string; hider: string; until: number };
  swapIntent?: { vehicleId: string; playerId: string; until: number };
  bothReadyNotified: boolean;
  // Persistent room (solo-first, second player optional, code reusable
  // the next day): shared-state revision + disk/client-backup restore.
  persistent: boolean;
  epoch: string;            // incarnation id; new after forget+recreate
  version: number;
  updatedAt: number;
  tokenHashes: Map<string, string>;
  leftPlayers: Set<string>; // explicit leave: seat claimable by a new partner
  restoredAt: number;       // when this room was recreated from a backup
  dirtySinceRestore: boolean;
  lastSavedPayload: string;
  // Shared RoomSnapshotV1 (campaign/story/housing/vehicles/world), stored
  // per room code on disk + in client backups, sent on join. Personal
  // money/xp/life/appearance are never part of it.
  worldSnapshot: RoomWorldSnapshotV1 | null;
  // Supabase save queue state (unused when Supabase env is absent).
  cloudDirty: boolean;
  cloudForce: boolean;
  cloudSaving: boolean;
  cloudVersion: number;     // last version known stored in Supabase
  cloudLastPayload: string;
  cloudLastSavedAt: number;
  cloudRetryAt: number;
  cloudFailures: number;
  cloudBlocked: string;     // '' or reason cloud writes stopped for this room
};

const rooms = new Map<string, Room>();
const PORT = isFiniteNumber(Number(process.env.PORT)) && Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 8787;
const INTERACT_LOCK_MS = 2500;
const MAX_PROGRESS_KEYS = 512;
const MAX_SIGNAL_BYTES = 32768;
const SNAPSHOT_SKIP_BUFFERED = 262144; // slow consumer: skip a tick, next snapshot is fresher anyway
const HIDE_SEEK_MS = 30000;
const WEATHER_HOLD_MS = 5 * 60_000; // host-chosen weather is not randomly overridden right away
// Persistent-room disk snapshot. Free-tier hosting has an ephemeral disk,
// so this is a bonus copy; the durable copy is each client's localStorage
// backup presented on join (see protocol.ts). VELOURA_DATA_FILE=off
// disables disk persistence (client backup restore still works).
const DATA_FILE = process.env.VELOURA_DATA_FILE === 'off'
  ? ''
  : (process.env.VELOURA_DATA_FILE || join(process.cwd(), 'data', 'rooms.json'));
const MAX_PERSISTED_ROOMS = 200;

// --- Optional Supabase persistence (env-gated, server-only) ---
// Configured ONLY when SUPABASE_URL + a secret key are present in the
// SERVER env. Accepted key envs, in order: SUPABASE_SECRET_KEY (new
// sb_secret_… keys, preferred) or SUPABASE_SERVICE_ROLE_KEY (legacy JWT).
// The key bypasses RLS by design, so it must never be a VITE_* variable,
// never ship in the client bundle, and never be logged or returned by any
// endpoint. A publishable/anon key is rejected as misconfiguration rather
// than silently failing RLS on every request: this server is the only
// Supabase caller and it needs the elevated role; the table itself denies
// anon/authenticated entirely (see docs/supabase-persistence.sql).
// SUPABASE_PERSISTENCE=off force-disables even when keys are present.
// Any missing/invalid/unreachable Supabase => local disk + client backup.
type SupabaseConfig = { baseUrl: string; key: string; legacyJwt: boolean; timeoutMs: number; saveMinIntervalMs: number };
function parseSupabaseConfig(env: NodeJS.ProcessEnv): { config: SupabaseConfig | null; reason: string } {
  const off = (env.SUPABASE_PERSISTENCE || '').trim().toLowerCase();
  if (['off', 'false', '0', 'no'].includes(off)) return { config: null, reason: 'disabled-by-env' };
  const urlRaw = (env.SUPABASE_URL || '').trim();
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!urlRaw && !key) return { config: null, reason: 'not-configured' };
  if (!urlRaw || !key) return { config: null, reason: 'incomplete-env' };
  let url: URL;
  try { url = new URL(urlRaw); } catch { return { config: null, reason: 'bad-url' }; }
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost))
    return { config: null, reason: 'url-must-be-https' };
  if (url.username || url.password || url.search || url.hash)
    return { config: null, reason: 'bad-url' };
  // Accept the project URL, tolerating a pasted /rest/v1 suffix.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  if (path) return { config: null, reason: 'bad-url-path' };
  if (key.length < 20 || /\s/.test(key)) return { config: null, reason: 'bad-key' };
  if (key.startsWith('sb_publishable_')) return { config: null, reason: 'publishable-key-not-allowed' };
  let legacyJwt = false;
  if (key.startsWith('sb_secret_')) {
    // New opaque secret key: apikey header only (not a JWT).
  } else if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
    legacyJwt = true;
    try {
      const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
      if (claims?.role && claims.role !== 'service_role')
        return { config: null, reason: 'key-role-not-service-role' };
    } catch { return { config: null, reason: 'bad-key' }; }
  } else return { config: null, reason: 'unknown-key-format' };
  const timeoutMs = clamp(Math.floor(Number(env.SUPABASE_TIMEOUT_MS)) || 3000, 500, 10000);
  const saveMinIntervalMs = clamp(Math.floor(Number(env.SUPABASE_SAVE_MIN_INTERVAL_MS)) || 10000, 1000, 60000);
  return { config: { baseUrl: url.origin, key, legacyJwt, timeoutMs, saveMinIntervalMs }, reason: 'configured' };
}
const supaParsed = parseSupabaseConfig(process.env);
const supa: SupabaseConfig | null = supaParsed.config;
const persistenceMode: PersistenceMode = supa ? 'supabase' : 'local';
let supaState: 'disabled' | 'configured' | 'ready' | 'degraded' = supa ? 'configured' : 'disabled';
let supaLastOkAt = 0;
let supaLastErrorAt = 0;
let supaLastError = '';
let supaLogAt = 0;
if (supa) console.log('VELOURA: Supabase persistence bật (server-only secret key, fallback local/client backup khi lỗi).');
else if (supaParsed.reason !== 'not-configured')
  console.error(`VELOURA: Supabase persistence tắt (${supaParsed.reason}); chạy local disk + client backup.`);
const SUPA_MAX_PAYLOAD_BYTES = 256 * 1024;

function supaOk() {
  supaState = 'ready'; supaLastOkAt = Date.now(); supaLastError = '';
}
function supaFail(code: string) {
  supaState = 'degraded'; supaLastErrorAt = Date.now(); supaLastError = code;
  // Throttled, and never includes the URL, key, or response body.
  if (Date.now() - supaLogAt > 60_000) {
    supaLogAt = Date.now();
    console.error(`VELOURA: Supabase persistence degraded (${code}); vẫn lưu local/client backup, sẽ tự thử lại.`);
  }
}

/** One PostgREST request. Returns null on any failure (network, timeout,
 *  HTTP error, oversized/invalid JSON) — callers always have a local
 *  fallback, so Supabase trouble must never fail a join or crash saves. */
async function supaRequest(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}):
  Promise<{ status: number; json: unknown } | null> {
  if (!supa) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), supa.timeoutMs);
  try {
    const headers: Record<string, string> = {
      apikey: supa.key,
      accept: 'application/json',
      'user-agent': 'veloura-server/1',
    };
    // Legacy service_role JWTs go in both headers; new sb_secret_ keys are
    // opaque (not JWTs) and belong in apikey alone.
    if (supa.legacyJwt) headers.authorization = `Bearer ${supa.key}`;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.prefer) headers.prefer = init.prefer;
    const res = await fetch(supa.baseUrl + path, {
      method: init.method || 'GET', headers, signal: controller.signal,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) { supaFail(`http-${res.status}`); return null; }
    if (text.length > 1024 * 1024) { supaFail('response-too-large'); return null; }
    let json: unknown = null;
    if (text) { try { json = JSON.parse(text); } catch { supaFail('bad-json'); return null; } }
    supaOk();
    return { status: res.status, json };
  } catch (err) {
    supaFail(err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network');
    return null;
  } finally { clearTimeout(timer); }
}

type CloudFetch =
  | { kind: 'live'; record: RoomRestoreData }
  | { kind: 'tombstone'; version: number; epoch: string }
  | { kind: 'missing' }
  | { kind: 'unavailable' };
const cloudFetchCache = new Map<string, { at: number; result: CloudFetch }>();
const cloudFetchInflight = new Map<string, Promise<CloudFetch>>();
const CLOUD_FETCH_CACHE_MS = 3000;

/** Lazy per-code cloud lookup on create/join (no boot preload: a restart
 *  must not re-download every room and burn free-tier egress). Short cache
 *  + in-flight coalescing bound the request rate from join spam. */
async function fetchCloudRoom(code: string, bypassCache = false): Promise<CloudFetch> {
  if (!supa) return { kind: 'unavailable' };
  if (!bypassCache) {
    const cached = cloudFetchCache.get(code);
    if (cached && Date.now() - cached.at < CLOUD_FETCH_CACHE_MS) return cached.result;
    const inflight = cloudFetchInflight.get(code);
    if (inflight) return inflight;
  }
  const run = (async (): Promise<CloudFetch> => {
    const q = `/rest/v1/veloura_rooms?code=eq.${encodeURIComponent(code)}`
      + '&select=code,epoch,version,payload,saved_at_ms,expires_at,deleted_at&limit=1';
    const res = await supaRequest(q);
    if (!res) return { kind: 'unavailable' };
    const rows = Array.isArray(res.json) ? res.json : null;
    if (!rows) { supaFail('bad-shape'); return { kind: 'unavailable' }; }
    if (!rows.length) return { kind: 'missing' };
    const row = rows[0] as Record<string, unknown>;
    if (row.code !== code) { supaFail('bad-shape'); return { kind: 'unavailable' }; }
    const expiresAt = typeof row.expires_at === 'string' ? Date.parse(row.expires_at) : NaN;
    if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) return { kind: 'missing' };
    const version = isFiniteNumber(row.version) ? Math.max(0, Math.floor(row.version)) : 0;
    const epoch = typeof row.epoch === 'string' ? row.epoch : '';
    if (row.deleted_at) return { kind: 'tombstone', version, epoch };
    // The payload is re-sanitized exactly like a client backup: a forged or
    // corrupted cloud row cannot mint money or place things out of world.
    const record = sanitizeRoomRestore(row.payload);
    if (!record || record.code !== code) { supaFail('bad-payload'); return { kind: 'unavailable' }; }
    record.version = Math.max(record.version, version);
    if (epoch) record.epoch = epoch;
    if (!record.savedAt && isFiniteNumber(row.saved_at_ms)) record.savedAt = Math.floor(row.saved_at_ms);
    if (record.savedAt && Date.now() - record.savedAt > ROOM_RETENTION_MS) return { kind: 'missing' };
    return { kind: 'live', record };
  })();
  if (!bypassCache) cloudFetchInflight.set(code, run);
  try {
    const result = await run;
    // Never cache failures: the next join should retry a recovered Supabase.
    if (result.kind !== 'unavailable') cloudFetchCache.set(code, { at: Date.now(), result });
    return result;
  } finally { cloudFetchInflight.delete(code); }
}

type CloudWrite = 'saved' | 'conflict' | 'tombstone' | 'unavailable' | 'too-large';
/** Atomic compare-and-swap upsert via RPC (see SQL): a stale instance can
 *  never overwrite a newer cloud version or a different incarnation. */
async function upsertCloudRoom(record: RoomRestoreData): Promise<CloudWrite> {
  if (!supa) return 'unavailable';
  if (JSON.stringify(record).length > SUPA_MAX_PAYLOAD_BYTES) {
    console.error(`VELOURA: phòng ${record.code} vượt giới hạn payload Supabase, chỉ lưu local/client backup.`);
    return 'too-large';
  }
  const res = await supaRequest('/rest/v1/rpc/veloura_upsert_room', {
    method: 'POST',
    body: {
      p_code: record.code, p_epoch: record.epoch || '', p_version: record.version,
      p_saved_at_ms: record.savedAt || Date.now(), p_payload: record,
      p_expires_at: new Date((record.savedAt || Date.now()) + ROOM_RETENTION_MS).toISOString(),
    },
  });
  if (!res) return 'unavailable';
  const row = (Array.isArray(res.json) ? res.json[0] : res.json) as Record<string, unknown> | null;
  const status = typeof row?.status === 'string' ? row.status : '';
  if (status === 'inserted' || status === 'updated' || status === 'replaced') {
    cloudFetchCache.set(record.code, { at: Date.now(), result: { kind: 'live', record } });
    return 'saved';
  }
  if (status === 'conflict') return 'conflict';
  if (status === 'tombstone') return 'tombstone';
  supaFail('bad-rpc-shape');
  return 'unavailable';
}

const pendingCloudDeletes = new Map<string, { epoch: string; version: number; retryAt: number; failures: number }>();
/** Forget = tombstone, not a hard delete: a pending/stale save from the
 *  same incarnation must not resurrect the room, while recreating the
 *  code (new epoch) stays allowed. Epoch-guarded in SQL so a late delete
 *  can never kill a room recreated in the meantime. */
async function deleteCloudRoom(code: string, epoch: string, version: number): Promise<boolean> {
  if (!supa) return true;
  const res = await supaRequest('/rest/v1/rpc/veloura_delete_room', {
    method: 'POST', body: { p_code: code, p_epoch: epoch, p_version: version },
  });
  if (!res) return false;
  const row = (Array.isArray(res.json) ? res.json[0] : res.json) as Record<string, unknown> | null;
  const status = typeof row?.status === 'string' ? row.status : '';
  if (status === 'deleted' || status === 'already-deleted' || status === 'epoch-mismatch') {
    if (status !== 'epoch-mismatch')
      cloudFetchCache.set(code, { at: Date.now(), result: { kind: 'tombstone', version, epoch } });
    else cloudFetchCache.delete(code);
    return true;
  }
  supaFail('bad-rpc-shape');
  return false;
}
function queueCloudDelete(code: string, epoch: string, version: number) {
  if (!supa) return;
  pendingCloudDeletes.set(code, { epoch, version, retryAt: 0, failures: 0 });
  void flushCloudDeletes();
}
async function flushCloudDeletes() {
  for (const [code, del] of [...pendingCloudDeletes.entries()]) {
    if (del.retryAt > Date.now()) continue;
    if (await deleteCloudRoom(code, del.epoch, del.version)) pendingCloudDeletes.delete(code);
    else {
      del.failures++;
      del.retryAt = Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(del.failures, 4));
    }
  }
}

/** Drop expired rows/tombstones so the free-tier table stays tiny. */
async function cleanupCloudRooms() {
  if (!supa) return;
  await supaRequest(`/rest/v1/veloura_rooms?expires_at=lt.${encodeURIComponent(new Date().toISOString())}`,
    { method: 'DELETE', prefer: 'return=minimal' });
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const CANONICAL_VEHICLES = [
  { x: 8, z: 34, k: 'motorbike' }, { x: -10, z: 36, k: 'sedan' }, { x: -176, z: 44, k: 'scooter' },
  { x: 196, z: 76, k: 'suv' }, { x: 238, z: 132, k: 'boat' }, { x: 205, z: -58, k: 'pickup' },
  { x: 24, z: 48, k: 'hatchback' }, { x: -28, z: -196, k: 'sportscar' },
];
const CANONICAL_COLORS = ['#b64f3d', '#315d7d', '#e8e3d8', '#3f5a4a', '#e8e3d8', '#8a8f94', '#d29a3a', '#b64f3d'];
const THEFT_KINDS = new Set(['motorbike', 'scooter', 'sportbike', 'dirtbike',
  'sedan', 'hatchback', 'suv', 'pickup', 'sportscar', 'supercar', 'truck', 'delivery']);
const CHOP_SHOPS = [{ x: 205, z: -52 }, { x: -196, z: 66 }];
function vehicles(): VehicleState[] {
  return CANONICAL_VEHICLES.map((s, i) => ({
    id: 'veh-' + i, kind: s.k, pos: { x: s.x, y: 0, z: s.z }, yaw: i * .7, speed: 0, steer: 0,
    driver: null, passenger: null,
    color: CANONICAL_COLORS[i],
    plate: 'VD-' + (2026 + i), health: 100,
  }));
}
/** A chopped/impounded canonical vehicle respawns at its authored spot
 *  after the cooldown. Dynamic traffic vehicles are removed outright. */
function reviveSoldVehicles(room: Room, now = Date.now()) {
  for (const v of room.vehicles) {
    if (!v.soldUntil || v.soldUntil > now) continue;
    const idx = /^veh-(\d)$/.exec(v.id);
    if (!idx) continue;
    const i = Number(idx[1]), spot = CANONICAL_VEHICLES[i];
    if (!spot) continue;
    v.kind = spot.k; v.pos = { x: spot.x, y: 0, z: spot.z }; v.yaw = i * .7;
    v.speed = 0; v.steer = 0; v.driver = null; v.passenger = null;
    v.color = CANONICAL_COLORS[i]; v.plate = 'VD-' + (2026 + i); v.health = 100;
    delete v.stolen; delete v.stolenBy; delete v.sourceId;
    delete v.heat; delete v.condition; delete v.soldUntil;
    room.updatedAt = now;
  }
}
function mission(): MissionState {
  return { id: 'coop-delivery-1', title: 'Chuyến hàng đầu tiên', stage: 0, objective: 'Đến điểm nhận hàng ở quảng trường Ánh Dương (đồng đội có thể vào sau)', target: { x: 14, y: 0, z: 28 }, progress: 0, completed: [], reward: 650 };
}
function makeRoom(name: string, chosenCode?: string, persistent = true, epoch?: string): Room {
  let code = chosenCode && isRoomCode(chosenCode) ? chosenCode.trim().toUpperCase() : makeRoomCode();
  while (rooms.has(code)) code = makeRoomCode();
  const room: Room = {
    code, name: sanitizeText(name, 36, 'Căn cứ Ánh Dương'), locked: false,
    players: new Map(), clients: new Map(), disconnectedAt: new Map(),
    vehicles: vehicles(), mission: mission(), created: Date.now(),
    world: { time: 17.35, weather: 'nắng nhẹ', npcSeed: Math.floor(Math.random() * 1e9) },
    weatherHoldUntil: 0, interactions: new Map(), events: [], progress: new Map(),
    bothReadyNotified: false,
    persistent, epoch: epoch || randomBytes(12).toString('base64url'),
    version: 0, updatedAt: Date.now(),
    tokenHashes: new Map(), leftPlayers: new Set(),
    restoredAt: 0, dirtySinceRestore: false, lastSavedPayload: '', worldSnapshot: null,
    cloudDirty: false, cloudForce: false, cloudSaving: false, cloudVersion: 0,
    cloudLastPayload: '', cloudLastSavedAt: 0, cloudRetryAt: 0, cloudFailures: 0,
    cloudBlocked: '',
  };
  rooms.set(code, room);
  return room;
}

/** Shared-state record for disk + client backup (personal client saves are
 *  never part of this and never overwritten by a restore). */
function roomRecord(room: Room): RoomRestoreData {
  return {
    v: ROOM_BACKUP_VERSION, code: room.code, epoch: room.epoch,
    version: room.version, savedAt: room.updatedAt,
    roomName: room.name, locked: room.locked,
    mission: { ...room.mission, target: { ...room.mission.target }, completed: [...room.mission.completed] },
    vehicles: room.vehicles.map(v => ({ ...v, pos: { ...v.pos }, speed: 0, steer: 0, driver: null, passenger: null })),
    world: { ...room.world },
    progress: [...room.progress.entries()].map(([key, p]) => ({ key, by: p.by, at: p.at })),
    players: [...room.players.values()]
      .filter(p => room.tokenHashes.has(p.id))
      .map(p => ({
        id: p.id, name: p.name, avatar: p.avatar, appearance: { ...p.appearance },
        host: p.host, pos: { ...p.pos }, yaw: p.yaw,
        money: p.money, xp: p.xp, level: p.level,
        tokenHash: room.tokenHashes.get(p.id)!,
        ...(room.leftPlayers.has(p.id) ? { left: true } : {}),
      })),
    ...(room.worldSnapshot ? { worldSnapshot: room.worldSnapshot } : {}),
  };
}

/** Recreate a room (same code) from a sanitized backup: server disk on
 *  boot, or a client's localStorage backup after the server lost the room.
 *  Whoever enters first (host or guest) restores; the other joins after. */
function restoreRoom(data: RoomRestoreData): Room {
  const room = makeRoom(data.roomName, data.code, true, data.epoch);
  applyRestore(room, data);
  room.restoredAt = Date.now();
  room.dirtySinceRestore = false;
  return room;
}

function applyRestore(room: Room, data: RoomRestoreData) {
  room.name = data.roomName;
  room.locked = data.locked;
  room.mission = { ...data.mission, target: { ...data.mission.target }, completed: [...data.mission.completed] };
  if (data.vehicles.length) {
    // Keep the canonical fleet; overlay saved position/color/health by id.
    for (const saved of data.vehicles) {
      const v = room.vehicles.find(x => x.id === saved.id);
      if (v) { v.pos = { ...saved.pos }; v.yaw = saved.yaw; v.color = saved.color; v.health = saved.health; v.speed = 0; v.steer = 0; v.driver = null; v.passenger = null;
        v.stolen = saved.stolen; v.stolenBy = saved.stolenBy; v.sourceId = saved.sourceId;
        v.heat = saved.heat; v.condition = saved.condition; v.soldUntil = saved.soldUntil; }
      else if (saved.stolen && THEFT_KINDS.has(saved.kind) && room.vehicles.length < 16) {
        room.vehicles.push({ ...saved, pos: { ...saved.pos }, speed: 0, steer: 0,
          driver: null, passenger: null });
      }
    }
    reviveSoldVehicles(room);
  }
  room.world = { ...data.world };
  room.progress = new Map(data.progress.map(p => [p.key, { by: p.by, at: p.at }]));
  (room as any).progressDirty = true;
  // Player records come back disconnected with seats held for their token;
  // anyone currently connected keeps their live record untouched.
  for (const saved of data.players) {
    if (room.players.get(saved.id)?.connected) continue;
    room.players.set(saved.id, {
      id: saved.id, name: saved.name, avatar: saved.avatar, appearance: { ...saved.appearance },
      ready: false, mic: false, ping: 0, connected: false, host: saved.host,
      pos: { ...saved.pos }, yaw: saved.yaw, speed: 0, anim: 'idle',
      vehicleId: null, seat: 0, seq: 0, money: saved.money, xp: saved.xp, level: saved.level,
    });
    room.tokenHashes.set(saved.id, saved.tokenHash);
    if (saved.left) room.leftPlayers.add(saved.id); else room.leftPlayers.delete(saved.id);
  }
  if (data.worldSnapshot) {
    // Shared progress from a backup merges conflict-safe into whatever the
    // room already has; housing only moves when the backup is at least as
    // new as the stored snapshot (an older guest backup must not roll the
    // home back). Personal saves are untouched either way.
    const allowHousing = !room.worldSnapshot
      || data.worldSnapshot.savedAt >= room.worldSnapshot.savedAt;
    room.worldSnapshot = mergeRoomWorldSnapshot(
      room.worldSnapshot, { ...data.worldSnapshot, roomCode: room.code }, { allowHousing }).snapshot;
  }
  room.version = Math.max(room.version, data.version);
  room.updatedAt = Date.now();
  room.lastSavedPayload = '';
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave() {
  // Runs even with disk persistence off: the version bump below is what
  // client backups and the Supabase CAS compare against.
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveRooms(); }, 400);
  saveTimer.unref?.();
}

/** Current record for a room, bumping its version iff shared state changed
 *  since the last prepared record. Version is the conflict currency for
 *  disk, client backups and Supabase CAS alike. */
function prepareRoomRecord(room: Room): RoomRestoreData {
  const record = roomRecord(room);
  const payload = JSON.stringify({ ...record, version: 0, savedAt: 0 });
  if (payload !== room.lastSavedPayload) {
    room.version++;
    room.updatedAt = Date.now();
    room.lastSavedPayload = payload;
    return roomRecord(room);
  }
  return record;
}
function recordPayloadKey(record: RoomRestoreData): string {
  return JSON.stringify({ ...record, version: 0, savedAt: 0 });
}

/** Persist every persistent room: disk snapshot (atomic, bounded, expired
 *  dropped) plus a queued Supabase CAS save for rooms whose state changed
 *  since the last cloud write. Cloud writes are coalesced (min interval,
 *  see flushCloudSaves) so position/world drift cannot burn free-tier
 *  egress with a write every few seconds. */
function saveRooms() {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (room.persistent && now - room.updatedAt > ROOM_RETENTION_MS
      && ![...room.players.values()].some(p => p.connected)) {
      rooms.delete(room.code);
    }
  }
  const persistent = [...rooms.values()]
    .filter(r => r.persistent)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_PERSISTED_ROOMS);
  const records: RoomRestoreData[] = [];
  for (const room of persistent) {
    const record = prepareRoomRecord(room);
    records.push(record);
    if (supa && !room.cloudBlocked
      && (recordPayloadKey(record) !== room.cloudLastPayload || record.version > room.cloudVersion))
      queueCloudSave(room);
  }
  if (!DATA_FILE) return;
  try {
    mkdirSync(dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    writeFileSync(tmp, JSON.stringify({ v: ROOM_BACKUP_VERSION, savedAt: now, rooms: records }));
    renameSync(tmp, DATA_FILE);
  } catch (err) {
    console.error('VELOURA: không lưu được snapshot phòng:', err instanceof Error ? err.message : err);
  }
}

function queueCloudSave(room: Room, force = false) {
  if (!supa || !room.persistent || room.cloudBlocked) return;
  room.cloudDirty = true;
  if (force) room.cloudForce = true;
}

/** Merge a newer cloud/shared record into a live room without disturbing
 *  connected players: progress keys + shared snapshot + mission progress
 *  union, missing seats are added (disconnected), disconnected seats take
 *  the merged record, connected seats only ever gain money/xp (server
 *  rewards are monotonic). Full applyRestore is used when nobody is
 *  connected. Caller guarantees same code + epoch. */
function applyMergedRecord(room: Room, merged: RoomRestoreData) {
  const anyoneConnected = [...room.players.values()].some(p => p.connected);
  if (!anyoneConnected) { applyRestore(room, merged); return; }
  for (const p of merged.progress)
    if (!room.progress.has(p.key)) room.progress.set(p.key, { by: p.by, at: p.at });
  (room as any).progressDirty = true;
  if (merged.worldSnapshot) {
    room.worldSnapshot = mergeRoomWorldSnapshot(
      room.worldSnapshot, { ...merged.worldSnapshot, roomCode: room.code },
      { allowHousing: !room.worldSnapshot
        || merged.worldSnapshot.savedAt >= room.worldSnapshot.savedAt }).snapshot;
  }
  if (merged.mission.stage > room.mission.stage) {
    room.mission = { ...merged.mission, target: { ...merged.mission.target },
      completed: [...new Set([...room.mission.completed, ...merged.mission.completed])] };
  } else {
    room.mission.completed = [...new Set([...room.mission.completed, ...merged.mission.completed])];
  }
  for (const saved of merged.players) {
    const live = room.players.get(saved.id);
    if (!live) {
      if (room.players.size >= MAX_PLAYERS) continue;
      room.players.set(saved.id, {
        id: saved.id, name: saved.name, avatar: saved.avatar,
        appearance: { ...saved.appearance }, ready: false, mic: false, ping: 0,
        connected: false, host: false, pos: { ...saved.pos }, yaw: saved.yaw,
        speed: 0, anim: 'idle', vehicleId: null, seat: 0, seq: 0,
        money: saved.money, xp: saved.xp, level: saved.level,
      });
      room.tokenHashes.set(saved.id, saved.tokenHash);
      if (saved.left) room.leftPlayers.add(saved.id);
    } else if (room.tokenHashes.get(saved.id) === saved.tokenHash) {
      live.money = Math.max(live.money, saved.money);
      live.xp = Math.max(live.xp, saved.xp);
      live.level = Math.max(live.level, saved.level);
      if (!live.connected) {
        live.pos = { ...saved.pos }; live.yaw = saved.yaw;
        live.appearance = { ...saved.appearance };
        if (saved.left) room.leftPlayers.add(saved.id); else room.leftPlayers.delete(saved.id);
      }
    }
  }
  room.version = Math.max(room.version, merged.version);
  room.updatedAt = Date.now();
  room.lastSavedPayload = '';
}

async function saveCloudRoom(room: Room): Promise<void> {
  if (!supa || room.cloudSaving || room.cloudBlocked || !room.persistent) return;
  room.cloudSaving = true;
  try {
    let record = prepareRoomRecord(room);
    if (recordPayloadKey(record) === room.cloudLastPayload && record.version <= room.cloudVersion) {
      room.cloudDirty = false; room.cloudForce = false; return;
    }
    let result = await upsertCloudRoom(record);
    if (result === 'conflict') {
      // The cloud row advanced past us (another instance, or this room was
      // restored from an older backup). Fetch, merge progress-safe, retry
      // once at a version above the cloud row — never blind-overwrite.
      const cloud = await fetchCloudRoom(room.code, true);
      if (cloud.kind === 'live') {
        const merged = mergeRoomRestoreData(cloud.record, record);
        if (!merged) {
          room.cloudBlocked = 'epoch-conflict';
          console.error(`VELOURA: phòng ${room.code} trùng mã với một phòng khác trên Supabase; ngừng ghi cloud cho phòng này, vẫn lưu local/client backup.`);
        } else {
          applyMergedRecord(room, merged);
          room.cloudVersion = Math.max(room.cloudVersion, cloud.record.version);
          room.version = Math.max(room.version, cloud.record.version);
          room.lastSavedPayload = '';
          record = prepareRoomRecord(room);
          result = await upsertCloudRoom(record);
          if (result === 'conflict') result = 'unavailable'; // retry later, no loop
        }
      } else if (cloud.kind === 'tombstone') result = 'tombstone';
      else result = 'unavailable';
    }
    if (result === 'saved') {
      room.cloudDirty = false; room.cloudForce = false; room.cloudFailures = 0;
      room.cloudVersion = record.version;
      room.cloudLastPayload = recordPayloadKey(record);
      room.cloudLastSavedAt = Date.now();
    } else if (result === 'tombstone') {
      // Forgotten elsewhere: respect it, do not resurrect from this instance.
      room.cloudBlocked = 'deleted-elsewhere';
      room.cloudDirty = false; room.cloudForce = false;
      console.error(`VELOURA: phòng ${room.code} đã bị xóa (forget) ở nơi khác; ngừng ghi cloud, vẫn lưu local/client backup.`);
    } else if (result === 'too-large') {
      room.cloudBlocked = 'payload-too-large';
      room.cloudDirty = false; room.cloudForce = false;
    } else {
      room.cloudFailures++;
      room.cloudRetryAt = Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(room.cloudFailures, 4));
    }
  } finally { room.cloudSaving = false; }
}

let cloudFlushPromise: Promise<void> | null = null;
/** Flush due cloud saves sequentially. Non-forced saves respect the min
 *  interval per room (default 10s); forced saves (join/leave/disconnect/
 *  shutdown) go immediately. Failures stay dirty and retry with backoff. */
function flushCloudSaves(forceAll = false): Promise<void> {
  if (!supa) return Promise.resolve();
  if (cloudFlushPromise) return cloudFlushPromise;
  cloudFlushPromise = (async () => {
    const now = Date.now();
    const due = [...rooms.values()].filter(room =>
      room.persistent && room.cloudDirty && !room.cloudBlocked && !room.cloudSaving
      && room.cloudRetryAt <= now
      && (forceAll || room.cloudForce || now - room.cloudLastSavedAt >= supa.saveMinIntervalMs));
    for (const room of due.slice(0, 50)) await saveCloudRoom(room);
    await flushCloudDeletes();
  })().finally(() => { cloudFlushPromise = null; });
  return cloudFlushPromise;
}

function persistenceStatus() {
  return {
    mode: persistenceMode,
    supabase: supaState,
    ...(supaLastOkAt ? { lastOkAt: supaLastOkAt } : {}),
    ...(supaLastError ? { lastError: supaLastError, lastErrorAt: supaLastErrorAt } : {}),
    pendingSaves: [...rooms.values()].filter(r => r.cloudDirty).length,
    pendingDeletes: pendingCloudDeletes.size,
    cloudBlockedRooms: [...rooms.values()].filter(r => r.cloudBlocked).length,
  };
}

function loadRooms() {
  if (!DATA_FILE || !existsSync(DATA_FILE)) return;
  try {
    const parsed = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
    const list = Array.isArray(parsed?.rooms) ? parsed.rooms : [];
    const now = Date.now();
    let loaded = 0;
    for (const raw of list.slice(0, MAX_PERSISTED_ROOMS)) {
      const data = sanitizeRoomRestore(raw);
      if (!data || rooms.has(data.code)) continue;
      if (data.savedAt && now - data.savedAt > ROOM_RETENTION_MS) continue; // expired
      const room = restoreRoom(data);
      room.updatedAt = data.savedAt || now;
      room.lastSavedPayload = JSON.stringify({ ...roomRecord(room), version: 0, savedAt: 0 });
      loaded++;
    }
    if (loaded) console.log(`VELOURA: khôi phục ${loaded} phòng persistent từ ${DATA_FILE}`);
  } catch (err) {
    console.error('VELOURA: không đọc được snapshot phòng (bắt đầu trống, client backup vẫn khôi phục được):',
      err instanceof Error ? err.message : err);
  }
}
loadRooms();

/** Per-recipient snapshot. Hide-and-seek: the seeker must not learn the
 *  hider's position through player state OR through the vehicle they sit in. */
function snapshot(room: Room, forPlayerId = '', includeProgress = true): RoomSnapshot {
  reviveSoldVehicles(room);
  const hs = room.hideSeek;
  const hideActive = !!hs && Date.now() < hs.until && forPlayerId === hs.seeker;
  const dummy = { x: 0, y: 0, z: 40 };
  return {
    type: 'snapshot', tick: Math.floor(Date.now() / 66), serverTime: Date.now(),
    code: room.code, roomName: room.name, locked: room.locked,
    players: [...room.players.values()].map(p => {
      const copy: PlayerState = { ...p, pos: { ...p.pos }, appearance: { ...p.appearance }, tokenHash: room.tokenHashes.get(p.id) };
      if (hideActive && p.id === hs!.hider) {
        copy.pos = { ...dummy }; copy.yaw = 0; copy.speed = 0; copy.anim = 'idle';
        copy.vehicleId = null; copy.seat = 0; copy.hidden = true;
      }
      return copy;
    }),
    vehicles: room.vehicles.map(v => {
      const copy: VehicleState = { ...v, pos: { ...v.pos } };
      const hiderAboard = hideActive && (v.driver === hs!.hider || v.passenger === hs!.hider);
      const seekerAboard = v.driver === forPlayerId || v.passenger === forPlayerId;
      if (hiderAboard && !seekerAboard) {
        copy.pos = { ...dummy }; copy.yaw = 0; copy.speed = 0; copy.steer = 0;
        if (copy.driver === hs!.hider) copy.driver = null;
        if (copy.passenger === hs!.hider) copy.passenger = null;
      }
      return copy;
    }),
    mission: { ...room.mission, target: { ...room.mission.target }, completed: [...room.mission.completed] },
    world: { ...room.world },
    events: [...room.events], // copy, never splice: every recipient gets the same events
    version: room.version, savedAt: room.updatedAt, persistent: room.persistent,
    roomEpoch: room.epoch,
    // progressKeys can hold 512 strings: sending a large set in every 66ms
    // snapshot was pure bandwidth + client JSON-parse/GC churn. Small sets
    // (<=64) ride every snapshot; large sets ride join, progress changes
    // and a ~2s cadence tick, and clients retain the last set received.
    ...(includeProgress ? { progressKeys: [...room.progress.keys()] } : {}),
  };
}

function send(c: Client | WebSocket, data: unknown) {
  const ws = (c as Client).ws ?? (c as WebSocket);
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(room: Room, data: unknown) { room.clients.forEach(c => { if (room.players.get(c.playerId)?.connected) send(c, data); }); }
function notice(room: Room, message: string) { broadcast(room, { type: 'notice', message }); }
function sendError(ws: WebSocket, code: string, message: string) { send(ws, { type: 'error', code, message }); }

/** Exactly one connected host whenever someone is connected. Returns the
 *  newly promoted player (for a notice) or null. A reconnecting former host
 *  does not steal the role back from the player who kept the room alive. */
function ensureHost(room: Room): PlayerState | null {
  const players = [...room.players.values()];
  const connected = players.filter(p => p.connected);
  if (!connected.length) return null;
  if (connected.some(p => p.host)) {
    players.forEach(p => { if (!p.connected) p.host = false; });
    return null;
  }
  const promoted = connected[0];
  players.forEach(p => { p.host = p.id === promoted.id; });
  return promoted;
}

function clearVehicleSeats(room: Room, playerId: string, exceptVehicleId?: string, exceptSeat?: number) {
  for (const v of room.vehicles) {
    if (v.driver === playerId && !(v.id === exceptVehicleId && exceptSeat === 0)) { v.driver = null; v.speed = 0; }
    if (v.passenger === playerId && !(v.id === exceptVehicleId && exceptSeat === 1)) v.passenger = null;
  }
}

/** Remove a player record for good (seat replacement, forget, expiry).
 *  Persistent rooms themselves survive empty: the code stays reusable. */
function removePlayer(room: Room, playerId: string): PlayerState | null {
  const p = room.players.get(playerId);
  if (!p) return null;
  clearVehicleSeats(room, playerId);
  for (const [target, lock] of room.interactions) if (lock.by === playerId) room.interactions.delete(target);
  if (room.hideSeek && (room.hideSeek.seeker === playerId || room.hideSeek.hider === playerId)) room.hideSeek = undefined;
  if (room.swapIntent?.playerId === playerId) room.swapIntent = undefined;
  room.players.delete(playerId);
  room.clients.delete(playerId);
  room.disconnectedAt.delete(playerId);
  room.tokenHashes.delete(playerId);
  room.leftPlayers.delete(playerId);
  room.bothReadyNotified = false;
  if (room.players.size === 0 && !room.persistent) { rooms.delete(room.code); return null; }
  scheduleSave();
  return ensureHost(room);
}

function findByToken(room: Room, token: unknown): PlayerState | undefined {
  if (typeof token !== 'string' || !token || token.length > 128) return undefined;
  const hash = tokenHash(token);
  for (const p of room.players.values()) {
    if (room.clients.get(p.id)?.token === token || room.tokenHashes.get(p.id) === hash) return p;
  }
  return undefined;
}

type JoinResult = { client: Client; resumed: boolean } | { error: string; message: string };
function addPlayer(room: Room, ws: WebSocket, rawName: unknown, rawAvatar: unknown, rawAppearance: unknown, reconnectToken?: unknown, restored = false): JoinResult {
  const name = sanitizeText(rawName, 24, 'Người chơi');
  const avatar = sanitizeText(rawAvatar, 16, '🌆');
  let player = findByToken(room, reconnectToken);
  const resumed = !!player;
  if (!player) {
    if (room.players.size >= MAX_PLAYERS) {
      // A seat whose owner explicitly left can be claimed by a new partner;
      // a merely disconnected seat stays held for its token (next day too).
      const claimable = [...room.players.values()]
        .find(p => !p.connected && room.leftPlayers.has(p.id));
      if (claimable) {
        removePlayer(room, claimable.id);
        notice(room, `${claimable.name} đã rời hẳn, ghế được chuyển cho người chơi mới.`);
      } else {
        const held = [...room.players.values()].some(p => !p.connected);
        return {
          error: 'room-full',
          message: held
            ? 'Phòng đã đủ 2 người (một ghế đang được giữ để người kia nối lại). VELOURA không ghép người thứ ba.'
            : 'Phòng đã đủ 2 người. VELOURA không ghép người thứ ba.',
        };
      }
    }
    const id = 'p-' + randomBytes(6).toString('base64url');
    player = {
      id, name, avatar, appearance: sanitizeAppearance(rawAppearance), ready: false, mic: false,
      ping: 0, connected: true, host: room.players.size === 0,
      pos: { x: room.players.size ? 4 : -4, y: 0, z: 18 }, yaw: 0, speed: 0, anim: 'idle',
      vehicleId: null, seat: 0, seq: 0, money: 850, xp: 0, level: 1,
    };
    room.players.set(id, player);
  }
  // Refresh/reconnect race: the old socket may still be open (or its close
  // event may arrive after this join). Replace the client record first, then
  // terminate the stale socket; its close handler checks identity and will
  // not mark the resumed session disconnected or schedule its removal.
  const previous = room.clients.get(player.id);
  const token = resumed && typeof reconnectToken === 'string' ? reconnectToken : randomBytes(24).toString('base64url');
  player.connected = true;
  player.name = name;
  player.avatar = avatar;
  if (rawAppearance !== undefined) player.appearance = sanitizeAppearance(rawAppearance);
  player.ready = false;
  player.seq = 0; // client seq restarts after a page refresh
  room.disconnectedAt.delete(player.id);
  room.leftPlayers.delete(player.id);
  room.tokenHashes.set(player.id, tokenHash(token));
  room.updatedAt = Date.now();
  const client: Client = {
    ws, playerId: player.id, code: room.code, token, lastSeen: Date.now(),
    joinedAt: Date.now(), lastMoveAt: 0,
    msgWindowStart: Date.now(), msgCount: 0,
    interactWindowStart: Date.now(), interactCount: 0,
    housingWindowStart: Date.now(), housingCount: 0,
    moveCredit: CREDIT_CAP_FOOT, creditAt: Date.now(), lastSeatNoticeAt: 0, lastHousingNoticeAt: 0,
    lastRoomSnapshotAt: 0,
  };
  room.clients.set(player.id, client);
  if (previous && previous.ws !== ws && previous.ws.readyState !== WebSocket.CLOSED) previous.ws.terminate();
  const promoted = ensureHost(room);
  send(client, {
    type: 'welcome', playerId: player.id, code: room.code, reconnectToken: token,
    host: player.host, resumed, restored,
    roomVersion: room.version, persistent: room.persistent,
    persistence: room.persistent ? persistenceMode : 'local',
  });
  send(client, snapshot(room, player.id));
  // Shared progress for Game.applyRoomSnapshot (merge is conflict-safe and
  // never touches personal money/xp/life/appearance).
  if (room.worldSnapshot) send(client, { type: 'room-snapshot', snapshot: room.worldSnapshot });
  if (promoted && promoted.id !== player.id) notice(room, `${promoted.name} trở thành chủ phòng.`);
  scheduleSave();
  queueCloudSave(room, true);
  return { client, resumed };
}

function advanceMission(room: Room, player: PlayerState): boolean {
  const m = room.mission;
  if (Math.hypot(player.pos.x - m.target.x, player.pos.z - m.target.z) > 7) return false;
  const connected = [...room.players.values()].filter(p => p.connected);
  // Solo-first: người thứ hai là tùy chọn. Một mình trong phòng vẫn qua
  // được mọi stage (bothNear tính trên người ĐANG kết nối: 1 người thì
  // người đó tới nơi là đủ); khi đồng đội đang có mặt thì cả hai cùng phải
  // tới nơi như co-op thật. Đồng đội vào/ra giữa nhiệm vụ không khóa stage
  // và không mất tiến trình. Chỉ mode đối kháng (trốn tìm) mới bắt buộc
  // 2 người, và nó không chặn campaign/mission này.
  if (!connected.length) return false;
  const bothNear = (radius: number) =>
    connected.every(p => Math.hypot(p.pos.x - m.target.x, p.pos.z - m.target.z) < radius);
  if (m.stage === 0) {
    if (!bothNear(10)) return false;
    m.stage = 1; m.objective = 'Chuẩn bị một chiếc xe ở gần quảng trường để chở kiện hàng';
    m.target = { x: 8, y: 0, z: 34 }; m.progress = 33;
  } else if (m.stage === 1) {
    const vehicleReady = connected.some(p => {
      if (!p.vehicleId) return false;
      const v = room.vehicles.find(v => v.id === p.vehicleId);
      return !!v && Math.hypot(v.pos.x - m.target.x, v.pos.z - m.target.z) < 30;
    });
    if (!vehicleReady) return false;
    m.stage = 2; m.objective = 'Chở kiện hàng đến quán Cà phê Sông Lam';
    m.target = { x: -22, y: 0, z: 48 }; m.progress = 66;
  } else if (m.stage === 2) {
    if (!bothNear(14)) return false;
    m.stage = 3; m.objective = 'Hoàn thành! Chuyến hàng đầu tiên đã được giao'; m.progress = 100;
    if (!m.completed.includes(m.id)) { // reward exactly once per room, even under input spam
      m.completed.push(m.id);
      room.players.forEach(p => { p.money += m.reward; p.xp += 120; p.level = 1 + Math.floor(p.xp / 300); });
    }
  } else return false;
  notice(room, 'Nhiệm vụ: ' + m.objective);
  return true;
}

/**
 * Movement authority. A step is accepted whole or rejected whole (never
 * partially applied), with a distance budget that grows with real elapsed
 * time since the last applied movement: a latency/packet-loss gap therefore
 * legitimately covers more ground, while an instant teleport is refused and
 * the client's soft reconciliation pulls it back to the server position.
 * Credit is a token bucket (see refillCredit): it refills at max speed and
 * caps at a short burst allowance, so latency-bunched inputs are accepted
 * from banked credit while sustained speed can never exceed the cap rate.
 */
const FOOT_MAX_SPEED = 17; // sprint 8.2; headroom for jitter
const VEHICLE_MAX_SPEED = 84; // sportscar+upgrades ~70
// Movement credit (token bucket), replacing the old per-input step budget.
// The old budget re-granted its slack (+2.7m foot / +10m vehicle) on every
// accepted input, so inputs spaced just past the 8ms throttle could move far
// faster than max speed, while a latency-bunched burst had its later inputs
// dropped by the throttle and then rejected for distance — rubber-banding
// exactly when latency was high. Credit refills at max speed, is capped at a
// short burst allowance (so a stall cannot bank a teleport), and is charged
// once per input for max(playerDist, vehicleDist).
const CREDIT_CAP_FOOT = FOOT_MAX_SPEED * 0.35 + 2.7;
const CREDIT_CAP_VEHICLE = VEHICLE_MAX_SPEED * 0.35 + 2.7;
function refillCredit(client: Client, maxSpeed: number, now: number): number {
  const cap = maxSpeed === VEHICLE_MAX_SPEED ? CREDIT_CAP_VEHICLE : CREDIT_CAP_FOOT;
  const elapsed = clamp((now - client.creditAt) / 1000, 0, 1);
  client.moveCredit = Math.min(cap, client.moveCredit + maxSpeed * elapsed);
  client.creditAt = now;
  return client.moveCredit;
}

function handleInput(room: Room, client: Client, player: PlayerState, msg: Extract<ClientMessage, { type: 'input' }>) {
  reviveSoldVehicles(room);
  if (!isVec3(msg.pos) || !isFiniteNumber(msg.seq)) return;
  const seq = Math.floor(msg.seq);
  if (player.seq > 0 && seq <= player.seq) return; // stale/duplicate (loss + retry, reordered timers)
  player.seq = seq;
  const now = Date.now();
  const wasVehicleId = player.vehicleId;
  const target = {
    x: clamp(msg.pos.x, -WORLD_LIMIT, WORLD_LIMIT),
    z: clamp(msg.pos.z, -WORLD_LIMIT, WORLD_LIMIT),
  };
  // Speed class from the seat held BEFORE this input: a seat claim must not
  // refill at vehicle rate/cap, or claiming from 30m away would look
  // movement-plausible. Once seated, following inputs refill at vehicle rate.
  const maxSpeed = player.vehicleId ? VEHICLE_MAX_SPEED : FOOT_MAX_SPEED;
  let chargedVehicleDist = 0;
  refillCredit(client, maxSpeed, now);
  const inputStep = Math.hypot(target.x - player.pos.x, target.z - player.pos.z);
  const inputPlausible = inputStep <= client.moveCredit;

  // --- vehicle seat authority (resolve before movement speed class) ---
  const seat = msg.seat === 0 || msg.seat === 1 ? msg.seat : null;
  if (typeof msg.vehicleId === 'string' && msg.vehicleId) {
    const v = room.vehicles.find(v => v.id === msg.vehicleId);
    if (!v || seat === null || (v.soldUntil && v.soldUntil > now)) {
      clearVehicleSeats(room, player.id);
      player.vehicleId = null;
    } else {
      const seatKey = seat === 0 ? 'driver' : 'passenger';
      const occupant = v[seatKey];
      const alreadySeatedHere = v.driver === player.id || v.passenger === player.id;
      // Under latency the server position lags the client's real position by
      // seconds of sprinting; judging "near the vehicle" only from the stale
      // server pos rejected legitimate seat claims (client seated locally,
      // server ejected it after the pending-seat ack). The input's own pos
      // counts when it is movement-plausible (within banked credit), which a
      // teleport claim from across the map is not.
      const nearVehicle = Math.hypot(player.pos.x - v.pos.x, player.pos.z - v.pos.z) <= 12
        || (inputPlausible && Math.hypot(target.x - v.pos.x, target.z - v.pos.z) <= 12);
      if (occupant && occupant !== player.id) {
        // Driver/passenger swap (client R key): only when BOTH seated
        // players ask for each other's seat within a short window. A lone
        // request is remembered, never executed unilaterally, so the two
        // clients cannot oscillate seats.
        const otherSeatKey = seat === 0 ? 'passenger' : 'driver';
        if (alreadySeatedHere && v[otherSeatKey] === player.id && !room.players.get(occupant)?.connected) {
          // Driver dropped mid-ride: seated passenger takes the wheel now
          // instead of waiting for a swap intent that can never arrive.
          const other = room.players.get(occupant);
          v[seatKey] = player.id;
          v[otherSeatKey] = occupant;
          player.seat = seat;
          if (other) other.seat = seat === 0 ? 1 : 0;
          room.swapIntent = undefined;
          notice(room, 'Tài xế mất kết nối nên đồng đội đã cầm lái thay.');
        } else if (alreadySeatedHere && v[otherSeatKey] === player.id) {
          const intent = room.swapIntent;
          if (intent && intent.vehicleId === v.id && intent.playerId === occupant && intent.until > now) {
            const other = room.players.get(occupant);
            v[seatKey] = player.id;
            v[otherSeatKey] = occupant;
            player.seat = seat;
            if (other) other.seat = seat === 0 ? 1 : 0;
            room.swapIntent = undefined;
            notice(room, 'Hai bạn đã đổi ghế lái.');
          } else {
            // 10s window: the requesting client keeps claiming the desired
            // seat in its inputs, but packet loss / a slow teammate reaching
            // for R must not expire the handshake after 1.5s.
            room.swapIntent = { vehicleId: v.id, playerId: player.id, until: now + 10000 };
            if (now - client.lastSeatNoticeAt > 2000) {
              client.lastSeatNoticeAt = now;
              send(client, { type: 'notice', message: 'Đã gửi yêu cầu đổi ghế. Đợi đồng đội cùng bấm R để đổi người lái.' });
            }
          }
        } else {
          // Seat conflict: first claim wins, loser is not attached to the vehicle.
          if (player.vehicleId === v.id) player.vehicleId = null;
          if (now - client.lastSeatNoticeAt > 2000) {
            client.lastSeatNoticeAt = now;
            const held = !room.players.get(occupant)?.connected;
            send(client, { type: 'notice', message: held
              ? 'Ghế này đang được giữ cho đồng đội mất kết nối quay lại.'
              : 'Ghế này vừa có người ngồi. Hãy chọn ghế còn lại.' });
          }
        }
      } else if (!alreadySeatedHere && !nearVehicle) {
        if (now - client.lastSeatNoticeAt > 2000) {
          client.lastSeatNoticeAt = now;
          send(client, { type: 'notice', message: 'Bạn cần đứng gần phương tiện mới lên được.' });
        }
        if (player.vehicleId === v.id) player.vehicleId = null;
      } else {
        clearVehicleSeats(room, player.id, v.id, seat); // leave old vehicle / other seat: never occupy two seats
        v[seatKey] = player.id;
        player.vehicleId = v.id;
        player.seat = seat;
        if (seat === 0 && msg.vehicle && isVec3(msg.vehicle.pos)) {
          const vTarget = {
            x: clamp(msg.vehicle.pos.x, -WORLD_LIMIT, WORLD_LIMIT),
            z: clamp(msg.vehicle.pos.z, -WORLD_LIMIT, WORLD_LIMIT),
          };
          const dist = Math.hypot(vTarget.x - v.pos.x, vTarget.z - v.pos.z);
          if (dist <= client.moveCredit) { // else vehicle teleport/speed abuse: keep server position
            client.moveCredit -= dist;
            chargedVehicleDist = dist;
            v.pos = { x: vTarget.x, y: clamp(msg.vehicle.pos.y, 0, 80), z: vTarget.z };
            if (isFiniteNumber(msg.vehicle.yaw)) v.yaw = msg.vehicle.yaw;
            if (isFiniteNumber(msg.vehicle.speed)) v.speed = clamp(msg.vehicle.speed, -30, 85);
            if (isFiniteNumber(msg.vehicle.steer)) v.steer = clamp(msg.vehicle.steer, -1.2, 1.2);
          }
        }
      }
    }
  } else {
    if (player.vehicleId) clearVehicleSeats(room, player.id);
    player.vehicleId = null;
    if (room.swapIntent?.playerId === player.id) room.swapIntent = undefined;
  }

  // --- player movement validation ---
  // Stepping out of a vehicle: the client reports a spot beside the vehicle,
  // which may be far from the last on-foot position (passengers do not stream
  // positions while riding). Accept it when it is plausibly beside the vehicle.
  const exitedVehicle = wasVehicleId && !player.vehicleId
    ? room.vehicles.find(v => v.id === wasVehicleId) : undefined;
  if (exitedVehicle && Math.hypot(target.x - exitedVehicle.pos.x, target.z - exitedVehicle.pos.z) <= 8) {
    player.pos = { x: target.x, y: clamp(msg.pos.y, 0, 80), z: target.z };
    client.lastMoveAt = now;
  } else if (player.vehicleId && seat === 0 && msg.vehicle) {
    // Driver: vehicle credit already charged above; the player pos rides
    // along with the vehicle, so only movement beyond the vehicle's own
    // step is charged. If the vehicle step was rejected as a teleport, a
    // far-away player pos in the same input is rejected with it.
    if (inputStep <= client.moveCredit + chargedVehicleDist) {
      client.moveCredit -= Math.max(0, inputStep - chargedVehicleDist);
      player.pos = { x: target.x, y: clamp(msg.pos.y, 0, 80), z: target.z };
      client.lastMoveAt = now;
    }
  } else if (inputStep <= client.moveCredit) {
    client.moveCredit -= inputStep;
    player.pos = { x: target.x, y: clamp(msg.pos.y, 0, 80), z: target.z };
    client.lastMoveAt = now;
  } // else teleport/speed abuse: server position stands, client reconciles.
    // Credit is NOT reset on rejection, so a latency burst that overshoots
    // once can still move as credit refills instead of rubber-banding.
  if (isFiniteNumber(msg.yaw)) player.yaw = msg.yaw;
  if (isFiniteNumber(msg.speed)) player.speed = clamp(msg.speed, -30, 85);
  if (typeof msg.anim === 'string' && /^[a-z-]{1,16}$/.test(msg.anim)) player.anim = msg.anim;
  room.dirtySinceRestore = true; // real play: newer-backup overwrite window closes
  room.updatedAt = now;
  if (advanceMission(room, player)) scheduleSave();
}

/** The other connected player in the room, if any. */
function connectedPeer(room: Room, playerId: string): Client | undefined {
  return [...room.clients.values()].find(c => c.playerId !== playerId && room.players.get(c.playerId)?.connected);
}

/** Housing sync rate budget, separate from interact: an invite is 1 message
 *  plus up to 8 decor chunks, re-sent on accept and on every decor edit, so
 *  it legitimately bursts past the 12/5s interact limit that used to drop
 *  chunks silently (guest then never assembled the decor / never entered). */
function housingRateOk(client: Client, now: number): boolean {
  if (now - client.housingWindowStart > 5000) { client.housingWindowStart = now; client.housingCount = 0; }
  return ++client.housingCount <= 40;
}

/** A rate-limited housing/mechanic sync must never vanish silently (guest
 *  decor would stay stale with no explanation), but a burst of dropped
 *  chunks must not become a burst of toasts either: one notice per window. */
function housingRateNotice(client: Client, now: number) {
  if (now - client.lastHousingNoticeAt <= 5000) return;
  client.lastHousingNoticeAt = now;
  send(client, { type: 'notice', message: 'Đồng bộ nhà ở quá nhanh, một phần chưa gửi được. Hãy đợi vài giây rồi thử lại.' });
}

function handleInteract(room: Room, client: Client, player: PlayerState, msg: Extract<ClientMessage, { type: 'interact' }>) {
  const now = Date.now();
  reviveSoldVehicles(room, now);
  const target = sanitizeText(msg.target, 64);
  const action = typeof msg.action === 'string' ? msg.action : '';
  const data = (msg.data && typeof msg.data === 'object' ? msg.data : {}) as Record<string, unknown>;
  // Legacy housing/mechanic sync (§H|/§M|) rides interact/progress in the
  // shipped client. It is ephemeral peer relay, not progress: it must not
  // consume the 512-key progress de-duplication map (after which housing
  // silently stopped working for the rest of the room), must not be dropped
  // by the interact rate limit mid-decor-transfer, and is relayed only to
  // the teammate instead of echoed back to the sender. Shape is strictly
  // validated so it cannot become an arbitrary-notice injection channel.
  if (action === 'progress' && isLegacySyncMessage(data.message)) {
    if (!housingRateOk(client, now)) { housingRateNotice(client, now); return; }
    const peer = connectedPeer(room, player.id);
    if (!peer) {
      if (data.message.startsWith('§H|inv|')) {
        send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa gửi được lời mời vào nhà.' });
      }
      return;
    }
    send(peer, { type: 'notice', message: data.message });
    return;
  }
  if (action === 'progress' && typeof data.message === 'string' && data.message.startsWith('§')) {
    // Sync-prefixed but malformed: drop it instead of falling through to the
    // progress broadcast, which would deliver raw § payloads to both clients.
    send(client, { type: 'notice', message: 'Dữ liệu đồng bộ không hợp lệ, đã bị chặn.' });
    return;
  }
  if (now - client.interactWindowStart > 5000) { client.interactWindowStart = now; client.interactCount = 0; }
  if (++client.interactCount > 12) return; // legit bursts are 1-2; this only stops spam/griefing
  if (!target || !['mission', 'weather', 'time', 'progress', 'hide-seek', 'waypoint',
    'theft-claim', 'theft-spawn', 'theft-chop', 'theft-impound'].includes(action)) return;

  // Physical interaction conflict: one player at a time per target. World
  // settings and progress are exempt — they have their own authority rules
  // (host-only / de-duplication) and must not be grief-locked by a teammate.
  if (action === 'mission' || action === 'hide-seek' || action === 'waypoint') {
    const existing = room.interactions.get(target);
    if (existing && existing.by !== player.id && existing.until > now) {
      send(client, { type: 'notice', message: 'Đồng đội đang tương tác với vật này.' });
      return;
    }
    if (room.interactions.size > 128) { // prune so distinct-target spam cannot grow memory
      for (const [k, lock] of room.interactions) if (lock.until <= now) room.interactions.delete(k);
    }
    room.interactions.set(target, { by: player.id, until: now + INTERACT_LOCK_MS });
  }

  switch (action) {
    case 'mission':
      room.dirtySinceRestore = true;
      if (advanceMission(room, player)) scheduleSave();
      break;
    case 'weather':
    case 'time': {
      if (!player.host) { send(client, { type: 'notice', message: 'Chỉ chủ phòng mới đổi được thời gian/thời tiết của phòng.' }); break; }
      if (action === 'weather') {
        if (isWeatherKind(data.weather)) { room.world.weather = data.weather; room.weatherHoldUntil = now + WEATHER_HOLD_MS; }
      } else if (isFiniteNumber(data.time)) {
        room.world.time = ((data.time % 24) + 24) % 24;
      }
      room.dirtySinceRestore = true;
      room.updatedAt = now;
      scheduleSave();
      break;
    }
    case 'progress': {
      const key = typeof data.key === 'string' ? data.key : '';
      if (!/^[A-Za-z0-9._:-]{1,96}$/.test(key)) break;
      // Idempotent: retries/double-fire (incl. both players reporting the
      // same campaign/heist/story completion) never re-reward or re-notify.
      // FIFO eviction at the cap keeps later progress alive in long rooms
      // instead of silently dropping it forever (see protocol.ts).
      if (!recordProgressKey(room.progress, key, player.id, now, MAX_PROGRESS_KEYS)) break;
      (room as any).progressDirty = true;
      room.dirtySinceRestore = true;
      room.updatedAt = now;
      scheduleSave();
      // Client-supplied `reward` is deliberately ignored: the shipped client
      // always sends 0 and money/xp are server-authoritative (mission reward
      // above). Trusting it would let any client mint up to the cap per key.
      notice(room, sanitizeText(data.message, 120, 'Tiến trình hợp tác đã được lưu.'));
      break;
    }
    case 'hide-seek': {
      const other = [...room.players.values()].find(p => p.id !== player.id && p.connected);
      if (!other) { send(client, { type: 'notice', message: 'Cần đồng đội đang kết nối để chơi trốn tìm.' }); break; }
      if (room.hideSeek && room.hideSeek.until > now) {
        send(client, { type: 'notice', message: 'Trốn tìm đang diễn ra, chưa bắt đầu lượt mới được.' });
        break;
      }
      room.hideSeek = { seeker: player.id, hider: other.id, until: now + HIDE_SEEK_MS };
      notice(room, 'Trốn tìm: người trốn có 30 giây chuẩn bị. Seeker không nhận vị trí hider.');
      break;
    }
    case 'waypoint':
      notice(room, `${player.name} đã chia sẻ một điểm đến.`);
      break;
    case 'theft-claim': case 'theft-spawn': case 'theft-chop': case 'theft-impound': {
      // Server authority for the fictional stolen-vehicle loop. The client
      // owns lockpick timing/wanted/payout rules; the server owns whether
      // this room vehicle exists, is hot, is sold/impounded, and who took
      // it — so a partner race cannot chop (pay out) the same car twice.
      const near = (x: number, z: number, r: number) =>
        Math.hypot(player.pos.x - x, player.pos.z - z) <= r;
      const heat = isFiniteNumber(data.heat) ? clamp(Math.round(data.heat), 1, 5) : 1;
      const condition = isFiniteNumber(data.condition) ? clamp(data.condition, 5, 100) : 88;
      const ack = (event: string, v: VehicleState, extra = '') =>
        send(client, { type: 'notice',
          message: `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || heat}|${v.stolenBy || ''}${extra}|server` });
      const peerNotice = (event: string, v: VehicleState, extra = '') => {
        const peer = connectedPeer(room, player.id);
        if (peer) send(peer, { type: 'notice',
          message: `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || heat}${extra}|${player.id}` });
      };
      const reject = (event: string, id: string, why: string) =>
        send(client, { type: 'notice', message: `§M|${event}|${id}|${why}|server` });
      if (action === 'theft-spawn') {
        const kind = typeof data.kind === 'string' ? data.kind : '';
        const sourceId = typeof data.sourceId === 'string' && /^traffic-\d{1,3}$/.test(data.sourceId)
          ? data.sourceId : '';
        const x = isFiniteNumber(data.x) ? clamp(data.x, -WORLD_LIMIT, WORLD_LIMIT) : NaN;
        const z = isFiniteNumber(data.z) ? clamp(data.z, -WORLD_LIMIT, WORLD_LIMIT) : NaN;
        const id = sourceId ? 'stolen-' + sourceId : '';
        if (!THEFT_KINDS.has(kind) || !sourceId || !Number.isFinite(x) || !Number.isFinite(z)
            || !near(x, z, 18)) { reject('theft-reject', id || 'traffic', 'invalid'); break; }
        let v = room.vehicles.find(v => v.id === id);
        if (v && v.stolen && !v.soldUntil) { ack('theft-ack', v); break; } // idempotent retry
        if (room.vehicles.length >= 16
            || room.vehicles.filter(v => v.stolen && !v.soldUntil).length >= 6) {
          reject('theft-reject', id, 'cap'); break;
        }
        const color = typeof data.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(data.color)
          ? data.color.toLowerCase() : '#8a8f94';
        v = { id, kind, pos: { x, y: 0, z },
          yaw: isFiniteNumber(data.yaw) ? data.yaw : 0, speed: 0, steer: 0,
          driver: null, passenger: null, color,
          plate: sanitizeText(data.plate, 12, 'VD-2026'), health: condition,
          stolen: true, stolenBy: player.id, sourceId, heat, condition };
        room.vehicles.push(v);
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-ack', v); peerNotice('theft-stolen', v);
        break;
      }
      const v = room.vehicles.find(v => v.id === target);
      if (!v || !THEFT_KINDS.has(v.kind) || (v.soldUntil && v.soldUntil > now)) {
        reject('theft-reject', target, 'missing'); break;
      }
      if (action === 'theft-claim') {
        const occupiedByOther = [v.driver, v.passenger]
          .some(id => id && id !== player.id);
        if (!near(v.pos.x, v.pos.z, 16) || occupiedByOther) {
          reject('theft-reject', v.id, occupiedByOther ? 'occupied' : 'far'); break;
        }
        const already = !!v.stolen;
        v.stolen = true; v.stolenBy = v.stolenBy || player.id;
        v.heat = Math.max(v.heat || 0, heat); v.condition = condition;
        v.health = condition;
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-ack', v);
        if (!already) peerNotice('theft-stolen', v);
        break;
      }
      if (!v.stolen) { reject('theft-reject', v.id, 'not-stolen'); break; }
      const aboard = v.driver === player.id || v.passenger === player.id;
      if (action === 'theft-chop') {
        const atShop = CHOP_SHOPS.some(shop =>
          Math.hypot(v.pos.x - shop.x, v.pos.z - shop.z) <= 20);
        if (!atShop || (!aboard && !near(v.pos.x, v.pos.z, 18)) || Math.abs(v.speed) > 4) {
          reject('theft-chop-reject', v.id, !atShop ? 'shop' : 'far'); break;
        }
        const partnerDirty = isFiniteNumber(data.partnerDirty)
          ? clamp(Math.round(data.partnerDirty), 0, 10000) : 0;
        const sold = { ...v, pos: { ...v.pos } };
        if (/^veh-\d$/.test(v.id)) {
          v.soldUntil = now + 20 * 60_000; v.speed = 0; v.steer = 0;
          v.driver = null; v.passenger = null;
          for (const p of room.players.values())
            if (p.vehicleId === v.id) p.vehicleId = null;
        } else {
          room.vehicles = room.vehicles.filter(x => x.id !== v.id);
          for (const p of room.players.values())
            if (p.vehicleId === v.id) p.vehicleId = null;
        }
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-chop-ack', sold, '|' + partnerDirty);
        peerNotice('theft-chopped', sold, '|' + partnerDirty);
        break;
      }
      // theft-impound (police bust / owner recovery)
      if (!aboard && !near(v.pos.x, v.pos.z, 24)) {
        reject('theft-reject', v.id, 'far'); break;
      }
      const impounded = { ...v, pos: { ...v.pos } };
      if (/^veh-\d$/.test(v.id)) {
        v.soldUntil = now + 20 * 60_000; v.speed = 0; v.steer = 0;
        v.driver = null; v.passenger = null;
      } else room.vehicles = room.vehicles.filter(x => x.id !== v.id);
      for (const p of room.players.values())
        if (p.vehicleId === v.id) p.vehicleId = null;
      room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
      ack('theft-impound-ack', impounded);
      peerNotice('theft-impounded', impounded);
      break;
    }

  }
}

/** Mark a player disconnected and hold their seat for the reconnect grace
 *  period. Used for dropped sockets and for a socket switching rooms, so a
 *  room switch never leaves a connected ghost behind. Identity-checked: a
 *  stale socket replaced by a reconnect must not disconnect the new session. */
function disconnectPlayer(room: Room, client: Client) {
  if (room.clients.get(client.playerId) !== client) return;
  const p = room.players.get(client.playerId);
  if (!p || !p.connected) return;
  const disconnectedAt = Date.now();
  p.connected = false;
  p.ready = false;
  p.mic = false;
  room.bothReadyNotified = false;
  if (room.swapIntent?.playerId === p.id) room.swapIntent = undefined;
  room.disconnectedAt.set(p.id, disconnectedAt);
  for (const v of room.vehicles) if (v.driver === p.id) v.speed = 0; // seat kept, vehicle parked
  const promoted = ensureHost(room);
  notice(room, `${p.name} đã mất kết nối. Ghế được giữ ${Math.round(RECONNECT_GRACE_MS / 1000)} giây để quay lại.`);
  if (promoted) notice(room, `${promoted.name} trở thành chủ phòng.`);
  const code = client.code, playerId = client.playerId;
  scheduleSave();
  queueCloudSave(room, true);
  setTimeout(() => {
    const r = rooms.get(code);
    if (!r) return;
    const pp = r.players.get(playerId);
    // Only expire the disconnect that scheduled this timer; a later
    // disconnect/reconnect cycle has a newer stamp and its own timer.
    if (pp && !pp.connected && r.disconnectedAt.get(playerId) === disconnectedAt) {
      if (r.persistent) {
        // Seat + progress stay reserved for the token holder (tomorrow
        // included); only the vehicle seat is released so the partner is
        // not blocked from driving while waiting.
        clearVehicleSeats(r, playerId);
        pp.vehicleId = null;
        r.updatedAt = Date.now();
        scheduleSave();
      } else {
        const next = removePlayer(r, playerId);
        if (next) notice(r, `${next.name} trở thành chủ phòng.`);
      }
    }
  }, RECONNECT_GRACE_MS).unref?.();
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    // Persistence status is mode/state only — never the Supabase URL/key.
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, persistentRooms: [...rooms.values()].filter(r => r.persistent).length, worldSnapshots: [...rooms.values()].filter(r => r.worldSnapshot).length, players: [...rooms.values()].reduce((a, r) => a + r.players.size, 0), persistence: persistenceStatus(), uptime: process.uptime() }));
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  // Serve production client when dist exists (single-service deployment).
  try {
    let pathname = '/index.html';
    try { pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); } catch { /* keep default */ }
    const distDir = resolve(process.cwd(), 'dist');
    const file = resolve(join(distDir, '.' + pathname));
    if (file !== distDir && !file.startsWith(distDir + sep)) throw new Error('outside dist');
    const data = await readFile(file);
    const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.hdr': 'image/vnd.radiance', '.md': 'text/markdown; charset=utf-8', '.woff2': 'font/woff2' };
    // Only Vite content-hashed bundles (/assets/name-HASH.js|css) may be
    // immutable. Public assets (character GLB, city textures/HDRI) keep a
    // stable URL across deploys, so a 1-year immutable cache would pin
    // returning players to the old character/textures after an update.
    const hashedBundle = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(pathname);
    // Versioned public assets (?v=<content-hash>, see vite.config.ts) are
    // immutable-safe: new art ships under a new URL. Unversioned stable
    // URLs stay short-lived so a stray old reference revalidates quickly.
    const versioned = url.searchParams.has('v');
    const cache = pathname === '/index.html' ? 'no-cache,must-revalidate'
      : hashedBundle || versioned ? 'public,max-age=31536000,immutable'
      : 'public,max-age=300,must-revalidate';
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': cache });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('VELOURA server đang chạy. Hãy build client hoặc dùng Vite dev.');
  }
});

const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 64 * 1024 });
// Protocol-level heartbeat: browsers answer ping frames even in a background
// tab, so this detects half-open/dead sockets without kicking alt-tabbed
// players whose app timers are throttled.
const alive = new WeakMap<WebSocket, boolean>();
setInterval(() => {
  wss.clients.forEach(ws => {
    if (alive.get(ws) === false) { ws.terminate(); return; }
    alive.set(ws, false);
    ws.ping();
  });
}, 30000).unref?.();

const pendingCreates = new Set<string>(); // codes mid cloud-check in create
wss.on('connection', ws => {
  alive.set(ws, true);
  ws.on('pong', () => alive.set(ws, true));
  let client: Client | null = null;
  let joinAttempts = 0, joinWindowStart = Date.now();

  // Messages on one socket are processed strictly in order: create/join may
  // await a Supabase lookup, and the client's queued follow-up messages
  // (ready/interact/room-snapshot) must not overtake the join. The pending
  // cap keeps a flooding socket from growing the chain without bound.
  let chain: Promise<void> = Promise.resolve();
  let pendingMessages = 0;
  ws.on('message', raw => {
    if (++pendingMessages > 256) { ws.terminate(); return; }
    chain = chain.then(async () => {
      try { await handleMessage(raw); }
      catch (err) {
        console.error('VELOURA: lỗi xử lý message:', err instanceof Error ? err.message : err);
      } finally { pendingMessages--; }
    });
  });

  async function handleMessage(raw: unknown) {
    let msg: ClientMessage;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') return;

    // Flood guard (legit peak: ~15 inputs/s + ping + a few actions).
    if (client) {
      const now = Date.now();
      if (now - client.msgWindowStart > 1000) { client.msgWindowStart = now; client.msgCount = 0; }
      if (++client.msgCount > 90) { if (client.msgCount > 300) ws.terminate(); return; }
      client.lastSeen = now;
    }

    if (msg.type === 'create' || msg.type === 'join') {
      const nowMs = Date.now();
      if (nowMs - joinWindowStart > 60000) { joinWindowStart = nowMs; joinAttempts = 0; }
      if (++joinAttempts > 20) { sendError(ws, 'rate-limited', 'Thử vào phòng quá nhiều lần. Hãy đợi một phút rồi thử lại.'); return; }
      // Switching rooms on the same socket is allowed, but only after the
      // target is validated: a failed join must not evict the current seat,
      // and a successful switch disconnects the old seat (grace-held, host
      // migrated) instead of leaving a connected ghost in the old room.
      const leaveCurrentRoom = () => {
        if (!client) return;
        const oldRoom = rooms.get(client.code);
        if (oldRoom) disconnectPlayer(oldRoom, client);
        client = null;
      };
      if (msg.type === 'create') {
        if (rooms.size >= 5000) { sendError(ws, 'server-full', 'Máy chủ đang quá tải phòng. Hãy thử lại sau ít phút.'); return; }
        const chosen = typeof msg.code === 'string' && msg.code.trim()
          ? msg.code.trim().toUpperCase() : undefined;
        if (chosen && !isRoomCode(chosen)) { sendError(ws, 'bad-code', 'Mã phòng phải gồm 6 ký tự dễ đọc.'); return; }
        if (chosen && (rooms.has(chosen) || pendingCreates.has(chosen))) {
          sendError(ws, 'code-taken', 'Mã phòng này đã tồn tại. Hãy vào phòng bằng mã đó thay vì tạo mới.');
          return;
        }
        // A persistent code that only exists in Supabase (server restarted,
        // ephemeral disk) is still taken: creating over it would fork the
        // room. Tombstone/expired codes may be recreated (new epoch).
        // Supabase unreachable => proceed local; the CAS upsert still
        // refuses to overwrite a newer cloud row when it comes back.
        let code = chosen;
        if (supa) {
          for (let attempt = 0; attempt < 5; attempt++) {
            code = chosen || makeRoomCode();
            if (rooms.has(code) || pendingCreates.has(code)) { if (chosen) break; continue; }
            pendingCreates.add(code);
            try {
              const cloud = await fetchCloudRoom(code);
              if (cloud.kind === 'live') {
                if (chosen) {
                  sendError(ws, 'code-taken', 'Mã phòng này đã tồn tại. Hãy vào phòng bằng mã đó thay vì tạo mới.');
                  return;
                }
                continue; // random collision with a cloud room: re-roll
              }
              break;
            } finally { pendingCreates.delete(code); }
          }
          if (code && (rooms.has(code) || pendingCreates.has(code))) {
            sendError(ws, 'code-taken', 'Mã phòng này đã tồn tại. Hãy vào phòng bằng mã đó thay vì tạo mới.');
            return;
          }
        }
        if (ws.readyState !== WebSocket.OPEN) return; // dropped during cloud check
        leaveCurrentRoom();
        const room = makeRoom(typeof msg.roomName === 'string' ? msg.roomName : '',
          code, msg.persistent !== false);
        const result = addPlayer(room, ws, msg.name, msg.avatar, msg.appearance);
        if ('client' in result) client = result.client;
        else { rooms.delete(room.code); sendError(ws, result.error, result.message); }
        return;
      }
      const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
      if (!isRoomCode(code)) { sendError(ws, 'bad-code', 'Mã phòng phải gồm 6 ký tự dễ đọc.'); return; }
      // A create for this code may still be awaiting its cloud check.
      for (let i = 0; i < 100 && pendingCreates.has(code) && !rooms.has(code); i++)
        await new Promise<void>(r => setTimeout(r, 50));
      let room = rooms.get(code);
      let restored = false;
      const restoreRaw = msg.restore ? sanitizeRoomRestore(msg.restore) : null;
      const restore = restoreRaw && restoreRaw.code === code ? restoreRaw : null;
      // Cloud lookup (lazy, per code). Skipped for a live non-persistent
      // room; any failure falls back to RAM/disk/client backup below.
      const cloud: CloudFetch = supa && (!room || room.persistent)
        ? await fetchCloudRoom(code) : { kind: 'unavailable' };
      room = rooms.get(code) || room; // another join may have restored it meanwhile
      const cloudRecord = cloud.kind === 'live' ? cloud.record : null;
      if (!room) {
        // Persistent room not in RAM (restart / ephemeral disk / fresh
        // browser): recreate it with the SAME code from the Supabase row
        // and/or the client's backup, merged progress-safe. Neither copy
        // alone can steal a seat — joining still needs the seat's token,
        // a left seat, or a free seat. With neither copy the code stays
        // unknown, so a typo cannot squat/create a room by accident.
        if (cloud.kind === 'tombstone' && !cloudRecord) {
          // Forgotten room: a stale backup from the same incarnation must
          // not resurrect it. A backup from a different (newer) incarnation
          // or a legacy backup newer than the tombstone still may.
          const resurrects = restore && (
            (restore.epoch && restore.epoch !== cloud.epoch)
            || (!restore.epoch && restore.version > cloud.version));
          if (!resurrects) {
            sendError(ws, 'room-not-found', 'Không tìm thấy phòng. Kiểm tra lại mã, hoặc vào bằng máy/trình duyệt đã từng chơi phòng này để khôi phục.');
            return;
          }
        }
        let candidate: RoomRestoreData | null = null;
        if (cloudRecord && restore) {
          candidate = mergeRoomRestoreData(cloudRecord, restore) || cloudRecord;
        } else candidate = cloudRecord || restore;
        if (!candidate) {
          sendError(ws, 'room-not-found', 'Không tìm thấy phòng. Kiểm tra lại mã, hoặc vào bằng máy/trình duyệt đã từng chơi phòng này để khôi phục.');
          return;
        }
        room = restoreRoom(candidate);
        restored = true;
        if (cloudRecord) {
          room.cloudVersion = cloudRecord.version;
          room.cloudLastPayload = recordPayloadKey(cloudRecord);
        }
        // Upload a client-backup-only restore to the cloud (migration), or
        // a merged candidate that is newer than the cloud row.
        if (supa && (!cloudRecord || isNewerRoomRecord(candidate, cloudRecord)))
          queueCloudSave(room, true);
      } else if (room.persistent) {
        // Room already in RAM: fold in a newer cloud row and/or a newer
        // client backup (guest restored an older copy first, host arrives
        // with a newer one; or disk copy is older than the cloud row).
        // A backup from a different incarnation of the code is ignored.
        const usableRestore = restore && (!restore.epoch || restore.epoch === room.epoch)
          ? restore : null;
        const usableCloud = cloudRecord && (!cloudRecord.epoch || cloudRecord.epoch === room.epoch)
          ? cloudRecord : null;
        let candidate: RoomRestoreData | null = null;
        if (usableCloud && usableRestore)
          candidate = mergeRoomRestoreData(usableCloud, usableRestore) || usableCloud;
        else candidate = usableCloud || usableRestore;
        if (usableCloud) room.cloudVersion = Math.max(room.cloudVersion, usableCloud.version);
        if (candidate && candidate.version > room.version) {
          const tokenInCandidate = typeof msg.reconnectToken === 'string'
            && candidate.players.some(p => p.tokenHash === tokenHash(msg.reconnectToken as string));
          // Cloud rows are server-trusted; a client backup needs seat proof.
          const trusted = !!usableCloud || !!findByToken(room, msg.reconnectToken) || tokenInCandidate;
          const anyoneConnected = [...room.players.values()].some(p => p.connected);
          if (trusted && (!anyoneConnected
            || (room.restoredAt && Date.now() - room.restoredAt < 10 * 60_000 && !room.dirtySinceRestore))) {
            applyRestore(room, candidate);
            restored = true;
          } else if (trusted) {
            applyMergedRecord(room, candidate);
          }
          if (trusted) { scheduleSave(); queueCloudSave(room, true); }
        } else if (supa && !usableCloud && cloud.kind !== 'tombstone') {
          // Local-only room (pre-Supabase or cloud was down): migrate it up.
          queueCloudSave(room, true);
        }
      }
      // A lock is bypassed only by the token of a player already holding a
      // seat — never by merely presenting any non-empty token string.
      const resuming = findByToken(room, msg.reconnectToken);
      if (room.locked && !resuming) { sendError(ws, 'room-locked', 'Phòng đang khóa. Chủ phòng cần mở khóa trước.'); return; }
      if (!resuming && room.players.size >= MAX_PLAYERS
        && ![...room.players.values()].some(p => !p.connected && room.leftPlayers.has(p.id))) {
        const held = [...room.players.values()].some(p => !p.connected);
        sendError(ws, 'room-full', held
          ? 'Phòng đã đủ 2 người (một ghế đang được giữ để người kia nối lại). VELOURA không ghép người thứ ba.'
          : 'Phòng đã đủ 2 người. VELOURA không ghép người thứ ba.');
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return; // dropped during cloud lookup
      if (!(client && client.code === code && resuming && resuming.id === client.playerId)) leaveCurrentRoom();
      const result = addPlayer(room, ws, msg.name, msg.avatar, msg.appearance, msg.reconnectToken, restored);
      if (!('client' in result)) { sendError(ws, result.error, result.message); return; }
      client = result.client;
      const joined = room.players.get(client.playerId);
      notice(room, restored
        ? `Phòng ${code} đã được khôi phục từ bản lưu. ${joined?.name} đã vào phòng.`
        : result.resumed ? `${joined?.name} đã nối lại phòng.` : `${joined?.name} đã vào phòng.`);
      return;
    }

    if (!client) return;
    const room = rooms.get(client.code);
    if (!room || room.clients.get(client.playerId) !== client) return; // stale socket after takeover
    const player = room.players.get(client.playerId);
    if (!player) return;

    switch (msg.type) {
      case 'ready': {
        player.ready = msg.ready === true;
        const connected = [...room.players.values()].filter(p => p.connected);
        const bothReady = connected.length === MAX_PLAYERS && connected.every(p => p.ready);
        if (bothReady && !room.bothReadyNotified) {
          room.bothReadyNotified = true;
          notice(room, 'Mọi người đã sẵn sàng. Vịnh Dương đang chờ.');
        } else if (!bothReady) room.bothReadyNotified = false;
        break;
      }
      case 'lock':
        if (player.host) {
          room.locked = msg.locked === true;
          room.updatedAt = Date.now();
          scheduleSave();
          notice(room, room.locked ? 'Chủ phòng đã khóa phòng.' : 'Chủ phòng đã mở khóa phòng.');
        } else send(client, { type: 'notice', message: 'Chỉ chủ phòng mới khóa/mở khóa phòng được.' });
        break;
      case 'mic': player.mic = msg.mic === true; break;
      case 'appearance':
        player.appearance = sanitizeAppearance(msg.appearance);
        room.updatedAt = Date.now();
        scheduleSave();
        break;
      case 'ping':
        if (isFiniteNumber(msg.lastPing)) player.ping = clamp(Math.round(msg.lastPing), 0, 2000);
        if (isFiniteNumber(msg.t)) send(client, { type: 'pong', t: msg.t, serverTime: Date.now() });
        break;
      case 'signal': {
        // Voice (offer/answer/ice/bye) and the shared waypoint travel on the
        // same relay. Only the sanitized shape is forwarded — unknown kinds,
        // extra fields, non-finite/out-of-world waypoint coordinates and
        // oversized SDP/ICE are rejected instead of reaching the teammate.
        if (JSON.stringify(msg.data ?? null).length > MAX_SIGNAL_BYTES) {
          send(client, { type: 'notice', message: 'Tín hiệu quá lớn, đã bị chặn.' });
          break;
        }
        const data = sanitizeSignalData(msg.data);
        if (!data) {
          send(client, { type: 'notice', message: 'Tín hiệu không hợp lệ, đã bị chặn.' });
          break;
        }
        const peer = [...room.clients.values()].find(c => c.playerId !== client!.playerId && room.players.get(c.playerId)?.connected);
        if (!peer) {
          // Never fake success: the sender must know it went nowhere. A bye
          // during teardown is the one silent case (peer already gone).
          if (data.kind === 'waypoint' || data.kind === 'waypoint-clear') {
            send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa chia sẻ được điểm đến.' });
          } else if (data.kind !== 'bye') {
            send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên voice chưa gọi được. Hãy đợi đồng đội vào phòng rồi thử lại.' });
          }
          break;
        }
        send(peer, { type: 'signal', from: client.playerId, data });
        break;
      }
      case 'housing': {
        // Typed housing guest-entry/decor channel (see protocol.ts). Relay
        // sanitized payload peer-only with server-stamped `from`; never fake
        // delivery when the teammate is offline.
        const data = sanitizeHousingData(msg.data);
        if (!data) { send(client, { type: 'notice', message: 'Dữ liệu nhà ở không hợp lệ, đã bị chặn.' }); break; }
        if (!housingRateOk(client, Date.now())) {
          housingRateNotice(client, Date.now());
          break;
        }
        const peer = connectedPeer(room, client.playerId);
        if (!peer) {
          if (data.kind === 'invite') send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa gửi được lời mời vào nhà.' });
          break;
        }
        send(peer, { type: 'housing', from: client.playerId, data });
        break;
      }
      case 'input': handleInput(room, client, player, msg); break;
      case 'interact': handleInteract(room, client, player, msg); break;
      case 'room-snapshot': {
        // Shared RoomSnapshotV1 update (periodic + after milestones).
        // Sanitized + merged conflict-safe; housing is gated to the host
        // or the homeowner (uid matches the stored home) so a guest can
        // advance shared progress without overwriting the room's home.
        const nowSnap = Date.now();
        if (nowSnap - client.lastRoomSnapshotAt < 1500) break; // client throttles to ~4s/20s
        const incoming = sanitizeRoomWorldSnapshot(msg.snapshot);
        if (!incoming || (incoming.roomCode && incoming.roomCode !== room.code)) {
          send(client, { type: 'notice', message: 'Snapshot tiến trình phòng không hợp lệ, đã bị chặn.' });
          break;
        }
        client.lastRoomSnapshotAt = nowSnap;
        incoming.roomCode = room.code;
        const storedUid = room.worldSnapshot?.housing?.uid || '';
        const allowHousing = player.host
          || (!!storedUid && incoming.housing?.uid === storedUid);
        const beforeKey = room.worldSnapshot ? roomWorldSnapshotKey(room.worldSnapshot) : '';
        const { snapshot: merged, conflicts } = mergeRoomWorldSnapshot(
          room.worldSnapshot, incoming, { allowHousing });
        room.worldSnapshot = merged;
        room.updatedAt = nowSnap;
        room.dirtySinceRestore = true;
        scheduleSave();
        const afterKey = roomWorldSnapshotKey(merged);
        if (afterKey !== beforeKey) {
          const peer = connectedPeer(room, client.playerId);
          if (peer) send(peer, { type: 'room-snapshot', snapshot: merged });
        }
        // Sender only gets a reply when the merge changed what it sent
        // (conflict / housing gated): echoing every periodic update back
        // would make clients re-apply and re-send in a loop.
        if (conflicts.length || afterKey !== roomWorldSnapshotKey(incoming)) {
          send(client, { type: 'room-snapshot', snapshot: merged, conflicts });
        }
        break;
      }
      case 'leave': {
        // Explicit leave: the seat becomes claimable by a new partner, but
        // the record (progress/money/token) survives in the persistent
        // room so the same player can still resume tomorrow if nobody
        // claimed the seat. forget:true removes the record for good; the
        // last forget in an empty room deletes the room + its snapshot.
        const leaving = client;
        client = null;
        if (msg.forget === true) {
          const promoted = removePlayer(room, leaving.playerId);
          notice(room, `${player.name} đã rời phòng.`);
          if (promoted) notice(room, `${promoted.name} trở thành chủ phòng.`);
          if (room.players.size === 0) {
            // Last forget deletes the room everywhere: cancel any pending
            // cloud save first so it cannot resurrect the room, then
            // tombstone the cloud row (epoch-guarded, retried on failure).
            room.cloudBlocked = 'forgotten';
            room.cloudDirty = false; room.cloudForce = false;
            rooms.delete(room.code);
            saveRooms();
            queueCloudDelete(room.code, room.epoch, room.version);
          } else {
            scheduleSave();
            queueCloudSave(room, true);
          }
        } else {
          player.connected = false;
          player.ready = false;
          player.mic = false;
          clearVehicleSeats(room, player.id);
          player.vehicleId = null;
          room.leftPlayers.add(player.id);
          room.bothReadyNotified = false;
          room.updatedAt = Date.now();
          const promoted = ensureHost(room);
          notice(room, `${player.name} đã rời phòng. Phòng vẫn được lưu, nhập lại mã ${room.code} để chơi tiếp.`);
          if (promoted) notice(room, `${promoted.name} trở thành chủ phòng.`);
          scheduleSave();
          queueCloudSave(room, true);
        }
        ws.close();
        break;
      }
    }
  }

  ws.on('close', () => {
    if (!client) return;
    const room = rooms.get(client.code);
    if (room) disconnectPlayer(room, client);
  });
  ws.on('error', () => { /* close handler owns cleanup */ });
});

let lastTick = Date.now();
let tickCount = 0;
setInterval(() => {
  tickCount++;
  const now = Date.now();
  const dtSec = clamp((now - lastTick) / 1000, 0, 1);
  lastTick = now;
  for (const room of [...rooms.values()]) {
    const anyoneConnected = [...room.players.values()].some(p => p.connected);
    if (anyoneConnected) {
      // Server is the world clock/weather authority; advance by real elapsed
      // time so interval drift does not change the day length. An empty
      // persistent room's world is frozen: tomorrow resumes where it left.
      room.world.time = (room.world.time + dtSec * (0.00055 / 0.066)) % 24;
      if (now >= room.weatherHoldUntil && Math.random() < 1 - Math.exp(-dtSec / 95)) {
        room.world.weather = ['nắng nhẹ', 'nhiều mây', 'mưa nhẹ', 'hoàng hôn trong'][Math.floor(Math.random() * 4)];
      }
    }
    if (room.hideSeek && now >= room.hideSeek.until) room.hideSeek = undefined;
    room.clients.forEach(c => {
      if (!room.players.get(c.playerId)?.connected) return;
      if (c.ws.readyState !== WebSocket.OPEN) return;
      if (c.ws.bufferedAmount > SNAPSHOT_SKIP_BUFFERED) return; // loss-tolerant: next tick carries full state
      send(c, snapshot(room, c.playerId, tickCount % 30 === 0 || (room as any).progressDirty || room.progress.size <= 64));
    });
    room.events.length = 0;
    (room as any).progressDirty = false;
    if (!room.persistent && now - room.created > 6 * 3600_000 && !anyoneConnected) rooms.delete(room.code);
  }
}, 66).unref?.();

// Periodic persistent snapshot (vehicle positions/world drift), coalesced
// Supabase flush, and a final bounded flush on shutdown so a restart
// resumes the same rooms/codes even with an ephemeral disk.
setInterval(() => saveRooms(), 5000).unref?.();
setInterval(() => { void flushCloudSaves(); }, 1000).unref?.();
if (supa) {
  setTimeout(() => { void cleanupCloudRooms(); }, 15_000).unref?.();
  setInterval(() => { void cleanupCloudRooms(); }, 6 * 3600_000).unref?.();
}
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    saveRooms();
    // Bounded: a hung Supabase must not hang shutdown past the platform's
    // grace period; local disk + client backups already hold the state.
    void Promise.race([
      flushCloudSaves(true),
      new Promise<void>(resolve => setTimeout(resolve, 4000)),
    ]).finally(() => process.exit(0));
  });
}

http.listen(PORT, () => console.log(`VELOURA server http://localhost:${PORT} ws://localhost:${PORT}/ws`));
export { rooms, makeRoom, snapshot, persistenceStatus };
