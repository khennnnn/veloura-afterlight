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
import { readFile, realpath, stat } from 'node:fs/promises';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import {
  makeRoomCode, isRoomCode, sanitizeAppearance, sanitizeText, sanitizeSignalData, isFiniteNumber, isVec3,
  isWeatherKind, isClientSyncMessage, sanitizeHousingData, recordProgressKey, sanitizeRoomRestore,
  sanitizeRoomWorldSnapshot, mergeRoomWorldSnapshot, roomWorldSnapshotKey,
  mergeRoomRestoreData, isNewerRoomRecord, restoreSeatProof, normalizeYaw, clampTimestamp, MAX_ROOM_VERSION,
  clamp, MAX_PLAYERS, RECONNECT_GRACE_MS, WORLD_LIMIT, ROOM_BACKUP_VERSION, ROOM_RETENTION_MS,
  WORLD_HOURS_PER_SECOND, WEATHER_ROTATION,
  type ClientMessage, type PlayerState, type VehicleState, type MissionState, type RoomSnapshot, type RoomRestoreData,
  type RoomWorldSnapshotV1, type PersistenceMode,
} from '../shared/protocol.js';

type Client = {
  ws: WebSocket; playerId: string; code: string; token: string;
  lastSeen: number; joinedAt: number; lastMoveAt: number;
  msgWindowStart: number; msgCount: number;
  interactWindowStart: number; interactCount: number;
  housingWindowStart: number; housingCount: number;
  signalWindowStart: number; signalCount: number; signalBytes: number; lastSignalNoticeAt: number;
  lastLockAt: number; lastAppearanceSaveAt: number;
  moveCredit: number; creditAt: number;
  lastSeatNoticeAt: number;
  lastHousingNoticeAt: number;
  lastRoomSnapshotAt: number;
  // Progress keys changed since this client last received them (a tick
  // skipped for a slow consumer must not drop the update; the ~2s cadence
  // snapshot is the backstop, this makes it next-tick instead).
  needsProgress: boolean;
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
  // Housing revokes issued while the guest was offline, delivered on
  // their next join (guest pass lives 30 min, so queue that long). A
  // revoke dropped silently left the guest able to enter a home the
  // owner believed was closed to them.
  pendingRevokes: Map<string, { from: string; homeIndex: number; at: number }[]>;
  // Partner chop splits earned while the partner was disconnected (seat
  // held, still aboard): the §M notice is the payment, so dropping it
  // silently lost the partner's share. Queued and delivered once on join.
  pendingChopSplits: Map<string, { message: string; at: number }[]>;
  // Last successful chop sale per seat (server mirror of the client
  // 480s chop cooldown; also persisted via a `chop:<playerId>` progress
  // key so a restart/backup restore does not reset it).
  chopAt: Map<string, number>;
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
  // Seat that founded the room (creator, or host flag of the record the
  // room was restored from). Live host migrates to whoever is connected,
  // so the host flag alone cannot tell the founding host returning with a
  // newer backup from a guest who was merely promoted while alone.
  foundingHostId: string;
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
// PORT=0 = OS-assigned ephemeral port (test harnesses spawn many servers
// in parallel; a guessed random port can collide with a sibling server and
// its /health would answer for the wrong process). Unset/invalid -> 8787.
const PORT = process.env.PORT !== undefined && isFiniteNumber(Number(process.env.PORT)) && Number(process.env.PORT) >= 0 ? Number(process.env.PORT) : 8787;
const INTERACT_LOCK_MS = 2500;
const MAX_PROGRESS_KEYS = 512;
/** Signal relay byte budget per 10s window (count budget is 90): the count
 *  cap alone relayed 90 x 16KB SDP offers per window (~144KB/s) into the
 *  peer socket, and ws buffers without bound behind a slow/dead peer.
 *  Legit voice negotiation is a few KB of SDP + small ICE candidates. */
const MAX_SIGNAL_BYTES_PER_WINDOW = 256 * 1024;
/** A socket with this much unsent data is hopelessly behind (snapshots
 *  already skip at 256KB): terminate it so ws cannot buffer notices/
 *  signals unboundedly behind a peer that stopped reading. The seat is
 *  grace-held and the client reconnect path recovers the session. */
const MAX_SEND_BUFFERED = 1024 * 1024;
const SNAPSHOT_SKIP_BUFFERED = 262144; // slow consumer: skip a tick, next snapshot is fresher anyway
// Whole round (30s prep + 120s seek): masking only the prep phase
// handed the seeker the hider's exact position for the entire search.
const HIDE_SEEK_MS = 150000;
const HIDE_SEEK_REVEAL_M = 18; // close enough to spot/tag: reveal so the catch is playable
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
    if (init.body !== undefined) headers['content-type'] = 'application/json; charset=utf-8';
    if (init.prefer) headers.prefer = init.prefer;
    const res = await fetch(supa.baseUrl + path, {
      method: init.method || 'GET', headers, signal: controller.signal,
      // Never follow redirects: fetch strips Authorization cross-origin
      // but forwards custom headers, so a redirecting endpoint could
      // harvest the apikey secret header at a third-party origin.
      redirect: 'error',
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!res.ok) { supaFail(`http-${res.status}`); return null; }
    // Stream with a hard cap: res.text() buffered the whole body before
    // the size check, so a broken/hostile endpoint could balloon memory
    // inside the timeout window.
    let text = '';
    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 1024 * 1024) {
          await reader.cancel().catch(() => {});
          supaFail('response-too-large'); return null;
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }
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
/** Bounded LRU-ish cache: distinct-code join spam must not grow it forever. */
function setCloudFetchCache(code: string, result: CloudFetch) {
  cloudFetchCache.delete(code);
  cloudFetchCache.set(code, { at: Date.now(), result });
  while (cloudFetchCache.size > 512) {
    const oldest = cloudFetchCache.keys().next().value;
    if (oldest === undefined) break;
    cloudFetchCache.delete(oldest);
  }
}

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
    const version = isFiniteNumber(row.version) ? clamp(Math.floor(row.version), 0, MAX_ROOM_VERSION) : 0;
    const epoch = typeof row.epoch === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(row.epoch) ? row.epoch : '';
    if (row.deleted_at) return { kind: 'tombstone', version, epoch };
    // The payload is re-sanitized exactly like a client backup: a forged or
    // corrupted cloud row cannot mint money or place things out of world.
    const record = sanitizeRoomRestore(row.payload);
    if (!record || record.code !== code) { supaFail('bad-payload'); return { kind: 'unavailable' }; }
    record.version = Math.max(record.version, version);
    if (epoch) record.epoch = epoch;
    if (!record.savedAt && isFiniteNumber(row.saved_at_ms)) record.savedAt = clampTimestamp(row.saved_at_ms);
    if (record.savedAt && Date.now() - record.savedAt > ROOM_RETENTION_MS) return { kind: 'missing' };
    return { kind: 'live', record };
  })();
  if (!bypassCache) cloudFetchInflight.set(code, run);
  try {
    const result = await run;
    // Never cache failures: the next join should retry a recovered Supabase.
    if (result.kind !== 'unavailable') setCloudFetchCache(code, result);
    return result;
  } finally {
    // A bypassCache fetch never registered itself; it must not delete a
    // concurrent fetch's in-flight entry (coalescing would silently break).
    if (cloudFetchInflight.get(code) === run) cloudFetchInflight.delete(code);
  }
}

type CloudWrite = 'saved' | 'conflict' | 'tombstone' | 'unavailable' | 'too-large';
/** Atomic compare-and-swap upsert via RPC (see SQL): a stale instance can
 *  never overwrite a newer cloud version or a different incarnation. */
async function upsertCloudRoom(record: RoomRestoreData): Promise<CloudWrite> {
  if (!supa) return 'unavailable';
  // Byte length, not char length: the SQL cap is octet_length, and
  // Vietnamese names/objectives are multi-byte — a record under the cap
  // in chars but over it in bytes raised in the RPC and retried forever
  // as 'unavailable' instead of landing in the too-large local fallback.
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > SUPA_MAX_PAYLOAD_BYTES) {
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
    setCloudFetchCache(record.code, { kind: 'live', record });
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
      setCloudFetchCache(code, { kind: 'tombstone', version, epoch });
    else cloudFetchCache.delete(code);
    return true;
  }
  supaFail('bad-rpc-shape');
  return false;
}
function queueCloudDelete(code: string, epoch: string, version: number) {
  if (!supa) return;
  pendingCloudDeletes.set(code, { epoch, version, retryAt: 0, failures: 0 });
  void flushCloudDeletes().catch(() => {});
}
async function flushCloudDeletes(force = false) {
  for (const [code, del] of [...pendingCloudDeletes.entries()]) {
    // Shutdown force must not skip a tombstone still in retry backoff:
    // exiting without it resurrects the forgotten room from cloud on
    // the next boot.
    if (!force && del.retryAt > Date.now()) continue;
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
/** Max partner share of a chop sale by kind: half of the best possible
 *  quote (price x 4.5%, capped at 1,800 dirty, so at most 900 — mirrors
 *  life.ts chopQuote/CHOP_MAX_DIRTY after the round-13 rebalance; the
 *  old 10.5% / 5,500 / 2,750 ceilings must not be claimable by a
 *  modified client). The seller's claimed partnerDirty is never
 *  trusted beyond this, and only counts when the partner is aboard. */
const THEFT_PRICES: Record<string, number> = {
  motorbike: 4200, scooter: 6800, sportbike: 28500, dirtbike: 16400,
  sedan: 38000, hatchback: 29500, suv: 62000, pickup: 54000,
  sportscar: 118000, supercar: 260000, truck: 47000, delivery: 34000,
};
const maxPartnerDirty = (kind: string) =>
  Math.floor(Math.min(1800, (THEFT_PRICES[kind] || 0) * 0.045) / 2);
/** Traffic that can actually be stopped/stolen in the client sim
 *  (npc.ts corridors). A theft-spawn claiming any other kind — supercar,
 *  truck, sportbike… — is a mint attempt: the server has no traffic sim,
 *  so the kind whitelist is the authority boundary. */
const TRAFFIC_THEFT_KINDS = new Set(['motorbike', 'scooter', 'sedan',
  'hatchback', 'suv', 'delivery']);
/** Heat derived server-side from the reported circumstances (mirrors
 *  life.ts theftWanted), never the client's claimed heat: claiming
 *  heat=1 after a witnessed alarm inflated the chop quote. */
function theftHeat(kind: string, source: 'parked' | 'traffic',
  alarm: unknown, witnesses: unknown): number {
  let heat = alarm === true ? 2 : 1;
  if (isFiniteNumber(witnesses) && witnesses >= 3) heat++;
  if (source === 'traffic' && alarm === true) heat++;
  if ((THEFT_PRICES[kind] || 0) >= 100000 && alarm === true) heat++;
  return Math.max(1, Math.min(5, heat));
}
/** Legit lockpick condition is 84–97; 100 (or repairing a damaged car by
 *  claiming) is clamped, and a claim can never raise condition above
 *  the vehicle's actual health / previously recorded condition. */
const theftCondition = (claimed: unknown, ceiling = 97) =>
  clamp(isFiniteNumber(claimed) ? Math.round(claimed) : 88, 5, Math.min(97, ceiling));
/** Chop payout ceiling from server-held kind/heat/condition (mirrors
 *  life.ts chopQuote, wanted/repeat unknown server-side = 0, so this is
 *  the best legit quote). Cap applies BEFORE the multipliers exactly as
 *  in chopQuote: capping after them would let a damaged/hot cap-class
 *  car claim up to the full 1,800 the client would never quote. */
function serverChopCap(v: VehicleState): number {
  const price = THEFT_PRICES[v.kind] || 0;
  const conditionMul = .35 + .65 * (clamp(v.condition ?? 88, 0, 100) / 100);
  const heatMul = 1 - Math.min(.38, Math.max(0, (v.heat || 1) - 1) * .07);
  return Math.round(Math.min(1800, price * .045) * conditionMul * heatMul);
}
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
    bothReadyNotified: false, pendingRevokes: new Map(), pendingChopSplits: new Map(), chopAt: new Map(),
    persistent, epoch: epoch || randomBytes(12).toString('base64url'),
    version: 0, updatedAt: Date.now(),
    tokenHashes: new Map(), leftPlayers: new Set(),
    restoredAt: 0, dirtySinceRestore: false, foundingHostId: '',
    lastSavedPayload: '', worldSnapshot: null,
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
        v.heat = saved.heat ? clamp(Math.round(saved.heat), 1, 5) : undefined;
        v.condition = saved.condition ? theftCondition(saved.condition) : undefined;
        v.soldUntil = saved.soldUntil; }
      else if (saved.stolen && /^stolen-traffic-\d{1,3}$/.test(saved.id)
          && TRAFFIC_THEFT_KINDS.has(saved.kind)
          && saved.sourceId === saved.id.slice('stolen-'.length)
          && room.vehicles.length < 16) {
        // Only a real stopped-traffic theft can restore as a dynamic
        // vehicle; a forged backup must not inject a supercar to chop.
        room.vehicles.push({ ...saved, pos: { ...saved.pos }, speed: 0, steer: 0,
          driver: null, passenger: null,
          heat: clamp(Math.round(saved.heat || 1), 1, 5),
          condition: theftCondition(saved.condition) });
      }
    }
    // A dynamic stolen vehicle absent from this (newer/trusted) record was
    // chopped/impounded on the other copy: keeping the local one would let
    // it be chopped a second time after the merge (duplicate payout).
    const savedIds = new Set(data.vehicles.map(v => v.id));
    room.vehicles = room.vehicles.filter(v =>
      !(/^stolen-traffic-\d{1,3}$/.test(v.id) && !savedIds.has(v.id)));
    reviveSoldVehicles(room);
  }
  room.world = { ...data.world };
  room.progress = new Map(data.progress.map(p => [p.key, { by: p.by, at: p.at }]));
  (room as any).progressDirty = true;
  // Player records come back disconnected with seats held for their token;
  // anyone currently connected keeps their live record untouched.
  // Reconciling onto a room already in RAM needs care: a newer record in
  // which a seat was replaced (old partner left/forgot, new partner claimed
  // it) must not union into 3+ players, and a client-carried backup must
  // never rewrite an existing seat's token hash (same playerId => same
  // token for the seat's whole life on a real server) or downgrade its
  // server money/xp — otherwise the backup holder could steal or grief
  // the partner's seat while "restoring" a newer version.
  if (data.players.length) {
    const savedIds = new Set(data.players.map(p => p.id));
    for (const existing of [...room.players.values()]) {
      if (!existing.connected && !savedIds.has(existing.id)) removePlayer(room, existing.id);
    }
  }
  for (const saved of data.players) {
    const existing = room.players.get(saved.id);
    if (existing?.connected) continue;
    if (!existing && room.players.size >= MAX_PLAYERS) continue;
    room.players.set(saved.id, {
      id: saved.id, name: saved.name, avatar: saved.avatar, appearance: { ...saved.appearance },
      ready: false, mic: false, ping: 0, connected: false, host: saved.host,
      pos: { ...saved.pos }, yaw: saved.yaw, speed: 0, anim: 'idle',
      vehicleId: null, seat: 0, seq: 0,
      money: existing ? Math.max(existing.money, saved.money) : saved.money,
      xp: existing ? Math.max(existing.xp, saved.xp) : saved.xp,
      level: existing ? Math.max(existing.level, saved.level) : saved.level,
    });
    if (!existing || !room.tokenHashes.has(saved.id))
      room.tokenHashes.set(saved.id, saved.tokenHash);
    if (saved.left) room.leftPlayers.add(saved.id); else room.leftPlayers.delete(saved.id);
  }
  // Fresh restore (or every old seat evicted by a trusted record): the
  // record's host seat founds the room for restore-authority purposes.
  // An existing founding seat is never rewritten by a backup's host flag.
  if (!room.foundingHostId)
    room.foundingHostId = data.players.find(p => p.host)?.id ?? data.players[0]?.id ?? '';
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
  saveTimer = setTimeout(() => { saveTimer = null;
    try { saveRooms(); } catch (err) {
      console.error('VELOURA: lỗi lưu snapshot phòng:', err instanceof Error ? err.message : err);
    } }, 400);
  saveTimer.unref?.();
}

/** Current record for a room, bumping its version iff shared state changed
 *  since the last prepared record. Version is the conflict currency for
 *  disk, client backups and Supabase CAS alike. */
function prepareRoomRecord(room: Room): RoomRestoreData {
  const record = roomRecord(room);
  const payload = recordPayloadKey(record);
  if (payload !== room.lastSavedPayload) {
    room.version++;
    room.updatedAt = Date.now();
    room.lastSavedPayload = payload;
    return roomRecord(room);
  }
  return record;
}
/** Change-detection identity. world.time is excluded: the server clock
 *  advances every tick while anyone is connected, so including it bumped
 *  the room version (and rewrote disk + queued a cloud CAS write + made
 *  every client rewrite its localStorage backup) every 5s save cycle
 *  even when nothing shared had changed — pure egress/disk churn, and it
 *  inflated the conflict currency so a minutes-old backup looked dozens
 *  of versions stale. Weather/npcSeed still count; the stored record
 *  still carries the current time whenever a real change saves. */
function recordPayloadKey(record: RoomRestoreData): string {
  return JSON.stringify({
    ...record, version: 0, savedAt: 0,
    world: { ...record.world, time: 0 },
  });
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
    // One room's serialization failure must not lose every other room's
    // snapshot (or crash the scheduleSave timer / shutdown path).
    let record: RoomRestoreData;
    try { record = prepareRoomRecord(room); }
    catch (err) {
      console.error('VELOURA: lỗi chuẩn bị snapshot phòng', room.code, err instanceof Error ? err.message : err);
      continue;
    }
    records.push(record);
    if (supa && !room.cloudBlocked
      && (recordPayloadKey(record) !== room.cloudLastPayload || record.version > room.cloudVersion))
      queueCloudSave(room);
  }
  if (!DATA_FILE) return;
  // Skip the disk write when no record changed: saveRooms runs every 5s
  // and after every scheduleSave, and rewriting the whole snapshot
  // (200 rooms) each time was pure disk churn on the free tier. The
  // identity excludes savedAt/world.time drift, same as version bumps.
  // savedAt is part of the disk identity (unlike the version payload
  // key): a rejoin touches updatedAt without changing shared state, and
  // that activity timestamp is what retention/expiry read after a
  // restart — skipping the write would expire a room that was played
  // yesterday by its last-progress-change date instead.
  const diskKey = records.map(r => `${r.version}:${r.savedAt}:${recordPayloadKey(r)}`).join('\n');
  if (diskKey === lastDiskKey && existsSync(DATA_FILE)) return;
  try {
    mkdirSync(dirname(DATA_FILE), { recursive: true, mode: 0o700 });
    const tmp = DATA_FILE + '.tmp';
    // 0600: the snapshot carries every room's seat token hashes; the
    // default umask left it group/world-readable on shared hosts.
    writeFileSync(tmp, JSON.stringify({ v: ROOM_BACKUP_VERSION, savedAt: now, rooms: records }), { mode: 0o600 });
    renameSync(tmp, DATA_FILE);
    lastDiskKey = diskKey;
    // Keep a same-generation .bak: atomic rename protects against torn
    // writes, but a later corrupt/truncated DATA_FILE (disk fault, bad
    // manual edit) used to lose every room on restart even though the
    // previous write was fine. loadRooms falls back to .bak/.tmp.
    try { copyFileSync(DATA_FILE, DATA_FILE + '.bak'); chmodSync(DATA_FILE + '.bak', 0o600); } catch { /* bonus copy */ }
  } catch (err) {
    console.error('VELOURA: không lưu được snapshot phòng:', err instanceof Error ? err.message : err);
  }
}
let lastDiskKey = '';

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
    recordProgressKey(room.progress, p.key, p.by, p.at, MAX_PROGRESS_KEYS);
  (room as any).progressDirty = true;
  if (merged.worldSnapshot) {
    room.worldSnapshot = mergeRoomWorldSnapshot(
      room.worldSnapshot, { ...merged.worldSnapshot, roomCode: room.code },
      { allowHousing: !room.worldSnapshot
        || merged.worldSnapshot.savedAt >= room.worldSnapshot.savedAt }).snapshot;
  }
  if (merged.mission.stage > room.mission.stage) {
    room.mission = { ...merged.mission, target: { ...merged.mission.target },
      completed: [...new Set([...room.mission.completed, ...merged.mission.completed])].slice(0, 32) };
  } else {
    room.mission.completed = [...new Set([...room.mission.completed, ...merged.mission.completed])].slice(0, 32);
  }
  // Vehicles: the merged record is newer, so unoccupied vehicles take its
  // state (position/health/stolen/soldUntil) and dynamic stolen vehicles
  // absent from it were sold/impounded there — keeping them would allow a
  // second chop payout. A vehicle with anyone seated (connected or seat-
  // held) is left alone: the live session owns it until they get out.
  if (merged.vehicles.length) {
    const mergedIds = new Set(merged.vehicles.map(v => v.id));
    for (const live of [...room.vehicles]) {
      if (/^stolen-traffic-\d{1,3}$/.test(live.id) && !mergedIds.has(live.id)
          && !live.driver && !live.passenger)
        room.vehicles = room.vehicles.filter(v => v.id !== live.id);
    }
    for (const saved of merged.vehicles) {
      const live = room.vehicles.find(v => v.id === saved.id);
      if (live) {
        if (live.driver || live.passenger) continue;
        live.pos = { ...saved.pos }; live.yaw = saved.yaw; live.color = saved.color;
        live.health = saved.health; live.speed = 0; live.steer = 0;
        live.stolen = saved.stolen; live.stolenBy = saved.stolenBy; live.sourceId = saved.sourceId;
        live.heat = saved.heat ? clamp(Math.round(saved.heat), 1, 5) : undefined;
        live.condition = saved.condition ? theftCondition(saved.condition) : undefined;
        live.soldUntil = saved.soldUntil;
      } else if (saved.stolen && /^stolen-traffic-\d{1,3}$/.test(saved.id)
          && TRAFFIC_THEFT_KINDS.has(saved.kind)
          && saved.sourceId === saved.id.slice('stolen-'.length)
          && room.vehicles.length < 16) {
        room.vehicles.push({ ...saved, pos: { ...saved.pos }, speed: 0, steer: 0,
          driver: null, passenger: null,
          heat: clamp(Math.round(saved.heat || 1), 1, 5),
          condition: theftCondition(saved.condition) });
      }
    }
    reviveSoldVehicles(room);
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

/** A seat-proven client backup is still client-authored: seat proof only
 *  shows the presenter holds a seat, not that the backup's contents are
 *  honest. A guest can read both seat ids + token hashes from snapshots
 *  and forge a high-version backup that (verified round 11) minted server
 *  money to the 1M sanitize cap — the connected host's client credits the
 *  snapshot delta to its local wallet — overwrote the host's housing
 *  (bypassing the room-snapshot housing gate), crowned itself host,
 *  locked the room, marked the host left, erased progress/mission
 *  completion for a duplicate reward, and, with both players offline,
 *  omitted the host seat so applyRestore evicted it. When the server
 *  already knows the room (RAM or cloud row), the known record therefore
 *  stays authoritative for membership, host/left flags, lock/name/world
 *  (host-only fields), mission reward, and the server economy: the only
 *  server money/xp that exists is the 850 start + one 650/120 mission
 *  reward, so a backup may at most bring a seat to known + that reward
 *  when it newly completes the mission. Shared progress still unions
 *  (never regresses), housing moves only for the host or the homeowner
 *  uid (same gate as room-snapshot), and a vehicle cannot become
 *  stolen/sold or appear as a dynamic theft car via backup alone.
 *  Restoring a room the server does not know at all remains
 *  backup-trusted by design (no copy exists to check against).
 *
 *  Two narrow exceptions, computed by the caller from server-known
 *  context (never from backup contents alone), keep legitimate newer
 *  backups working — the blanket guard broke both:
 *  - allowHostFields: founding host arrives with a strictly newer backup
 *    covering every known seat while the room is still in its
 *    just-restored, not-yet-played window (guest restored an older copy
 *    first and was promoted live host, so the returning founding host
 *    looks like a guest in the known record). Its world/name/lock win;
 *    host/left flags and economy stay known/capped.
 *  - allowSeatReplacement: founding host (RAM) or record host (cloud)
 *    presents a strictly newer FULL record while nobody is connected,
 *    retaining only their own known seat plus one new seat. The omitted
 *    partner seat is dropped and the new seat enters economy-capped.
 *    An omit-only record, a guest presenter, or anyone connected keeps
 *    known membership — the round-11 eviction stays blocked. */
function guardClientRestoreOverKnown(
  candidate: RoomRestoreData, known: RoomRestoreData, presenterHash: string,
  opts: { allowHostFields?: boolean; allowSeatReplacement?: boolean } = {},
): RoomRestoreData {
  const presenter = known.players.find(p => p.tokenHash === presenterHash);
  const presenterIsHost = !!presenter?.host;
  const missionNewlyDone = candidate.mission.completed.includes(known.mission.id)
    && !known.mission.completed.includes(known.mission.id);
  const players = known.players.map(kp => {
    const cp = candidate.players.find(p => p.id === kp.id && p.tokenHash === kp.tokenHash);
    const own = kp.tokenHash === presenterHash;
    const moneyCap = kp.money > 1500 ? kp.money
      : Math.min(1500, kp.money + (missionNewlyDone ? known.mission.reward : 0));
    const xpCap = kp.xp > 120 ? kp.xp
      : Math.min(120, kp.xp + (missionNewlyDone ? 120 : 0));
    const money = Math.min(Math.max(kp.money, cp?.money ?? kp.money), moneyCap);
    const xp = Math.min(Math.max(kp.xp, cp?.xp ?? kp.xp), xpCap);
    const out = {
      ...kp,
      ...(cp && own ? {
        name: cp.name, avatar: cp.avatar, appearance: cp.appearance,
        pos: cp.pos, yaw: cp.yaw,
      } : {}),
      host: kp.host, money, xp,
      level: Math.min(Math.max(kp.level, cp?.level ?? kp.level),
        Math.max(kp.level, 1 + Math.floor(xp / 300))),
    };
    if (!kp.left) delete out.left; else out.left = true;
    return out;
  });
  // Seat replacement (see header): exactly one known seat omitted, the
  // presenter's own seat retained by id+hash, exactly one new seat id.
  // A same-id/different-hash seat is NOT a replacement — it is the
  // token-steal shape, and the known seat above already survived it.
  let replacementApplied = false;
  if (opts.allowSeatReplacement && candidate.players.length === MAX_PLAYERS) {
    const omitted = known.players.filter(kp =>
      !candidate.players.some(cp => cp.id === kp.id));
    const retained = players.filter(p =>
      candidate.players.some(cp => cp.id === p.id && cp.tokenHash === p.tokenHash));
    const fresh = candidate.players.filter(cp =>
      !known.players.some(kp => kp.id === cp.id));
    if (omitted.length === 1 && retained.length === 1 && fresh.length === 1
      && retained[0].tokenHash === presenterHash) {
      const cp = fresh[0];
      // New seat cannot mint beyond the server economy (850 + 650/120),
      // nor beyond what the seat it replaces already held.
      const money = Math.min(cp.money, Math.max(1500, omitted[0].money));
      const xp = Math.min(cp.xp, Math.max(120, omitted[0].xp));
      const seat = {
        ...cp, host: false, money, xp,
        level: Math.min(cp.level, Math.max(omitted[0].level, 1 + Math.floor(xp / 300))),
      };
      if (!cp.left) delete seat.left; else seat.left = true;
      players.splice(0, players.length, retained[0], seat);
      replacementApplied = true;
    }
  }
  const hostFieldsAllowed = presenterIsHost || !!opts.allowHostFields || replacementApplied;
  const progressByKey = new Map<string, RoomRestoreData['progress'][number]>();
  // Known keys first (incl. chop:<id> cooldowns): a forged backup must
  // not evict them from the 512 cap with invented keys.
  for (const p of [...known.progress, ...candidate.progress])
    if (!progressByKey.has(p.key)) progressByKey.set(p.key, p);
  const knownVehicles = new Map(known.vehicles.map(v => [v.id, v]));
  const vehicles = candidate.vehicles.flatMap(v => {
    const kv = knownVehicles.get(v.id);
    if (!kv) return []; // no new/dynamic vehicle identities via backup
    if (kv.stolen) return [v];
    const { stolen, stolenBy, heat, condition, soldUntil, ...rest } = v;
    return [rest];
  });
  let worldSnapshot = candidate.worldSnapshot;
  if (worldSnapshot) {
    const knownHousing = known.worldSnapshot?.housing ?? null;
    const allowHousing = hostFieldsAllowed
      || (!!knownHousing?.uid && worldSnapshot.housing?.uid === knownHousing.uid);
    worldSnapshot = {
      ...worldSnapshot,
      savedAt: Math.min(worldSnapshot.savedAt, Date.now()),
      ...(allowHousing ? {} : { housing: knownHousing }),
    };
  }
  return {
    ...candidate,
    // A forged version/savedAt must not lock out every later legit backup.
    version: Math.min(candidate.version, known.version + 1000),
    savedAt: Math.min(candidate.savedAt, Date.now()),
    ...(hostFieldsAllowed ? {} : {
      roomName: known.roomName, locked: known.locked, world: { ...known.world },
    }),
    mission: {
      ...candidate.mission, reward: known.mission.reward,
      completed: [...new Set([...known.mission.completed,
        ...candidate.mission.completed])].slice(0, 32),
    },
    vehicles,
    progress: [...progressByKey.values()].slice(0, MAX_PROGRESS_KEYS),
    players,
    ...(worldSnapshot ? { worldSnapshot } : {}),
  };
}

async function saveCloudRoom(room: Room): Promise<void> {
  if (!supa || room.cloudSaving || room.cloudBlocked || !room.persistent) return;
  room.cloudSaving = true;
  try {
    let record = prepareRoomRecord(room);
    // A forced save (join/leave/disconnect/shutdown) must still attempt
    // the CAS write even when our payload is unchanged: that attempt is
    // how a cloud row advanced by another instance is discovered and
    // merged. This used to happen by accident via world-clock version
    // churn; with drift excluded from the payload key, force has to mean
    // force. Non-forced saves still skip no-change writes.
    if (!room.cloudForce
      && recordPayloadKey(record) === room.cloudLastPayload && record.version <= room.cloudVersion) {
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
  } catch (err) {
    // Any unexpected failure (serialization, merge) retries with backoff;
    // an unhandled rejection here would exit the whole game server.
    room.cloudFailures++;
    room.cloudRetryAt = Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(room.cloudFailures, 4));
    console.error('VELOURA: lỗi lưu cloud phòng', room.code, err instanceof Error ? err.message : err);
  } finally { room.cloudSaving = false; }
}

let cloudFlushPromise: Promise<void> | null = null;
/** Flush due cloud saves sequentially. Non-forced saves respect the min
 *  interval per room (default 10s); forced saves (join/leave/disconnect/
 *  shutdown) go immediately. Failures stay dirty and retry with backoff. */
function flushCloudSaves(forceAll = false): Promise<void> {
  if (!supa) return Promise.resolve();
  if (cloudFlushPromise) {
    // A forced (shutdown) flush must not just join a non-forced pass
    // already in flight: that pass filtered out min-interval/retry-
    // backoff rooms, so joining it exited with those rooms unsaved.
    // Chain a forced pass after it instead.
    return forceAll
      ? cloudFlushPromise.then(() => flushCloudSaves(true))
      : cloudFlushPromise;
  }
  cloudFlushPromise = (async () => {
    const now = Date.now();
    const due = [...rooms.values()].filter(room =>
      room.persistent && room.cloudDirty && !room.cloudBlocked && !room.cloudSaving
      && (forceAll || room.cloudRetryAt <= now)
      && (forceAll || room.cloudForce || now - room.cloudLastSavedAt >= supa.saveMinIntervalMs));
    for (const room of due.slice(0, 50)) await saveCloudRoom(room);
    await flushCloudDeletes(forceAll);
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
  if (!DATA_FILE) return;
  // First parseable copy wins: main, then the .bak of the same
  // generation, then a .tmp left by a crash between write and rename
  // (a torn .tmp simply fails to parse and is skipped).
  let parsed: any = null;
  let source = '';
  for (const candidate of [DATA_FILE, DATA_FILE + '.bak', DATA_FILE + '.tmp']) {
    try {
      if (!existsSync(candidate)) continue;
      if (statSync(candidate).size > 64 * 1024 * 1024) continue;
      const p = JSON.parse(readFileSync(candidate, 'utf8').replace(/^\uFEFF/, ''));
      if (p && Array.isArray(p.rooms)) { parsed = p; source = candidate; break; }
    } catch { /* try the next copy */ }
  }
  if (!parsed) {
    if (existsSync(DATA_FILE))
      console.error('VELOURA: không đọc được snapshot phòng (bắt đầu trống, client backup vẫn khôi phục được)');
    return;
  }
  try {
    const list = parsed.rooms;
    const now = Date.now();
    let loaded = 0;
    for (const raw of list.slice(0, MAX_PERSISTED_ROOMS)) {
      const data = sanitizeRoomRestore(raw);
      if (!data || rooms.has(data.code)) continue;
      if (data.savedAt && now - data.savedAt > ROOM_RETENTION_MS) continue; // expired
      const room = restoreRoom(data);
      room.updatedAt = data.savedAt || now;
      room.lastSavedPayload = recordPayloadKey(roomRecord(room));
      loaded++;
    }
    if (loaded) console.log(`VELOURA: khôi phục ${loaded} phòng persistent từ ${source}`);
  } catch (err) {
    console.error('VELOURA: không đọc được snapshot phòng (bắt đầu trống, client backup vẫn khôi phục được):',
      err instanceof Error ? err.message : err);
  }
}
loadRooms();

// Wire float rounding: clients send full-double positions and the snapshot
// echoed ~17 significant digits per float (~90 floats/snapshot at 15Hz).
// Millimetre / 1e-4 rad precision is far below interpolation error; room
// state itself is never mutated, only the wire copy (backups built from a
// snapshot restore positions to the millimetre, which is exact enough).
const r3 = (n: number) => { const v = Math.round(n * 1000) / 1000; return v === 0 ? 0 : v; };
const r4 = (n: number) => { const v = Math.round(n * 10000) / 10000; return v === 0 ? 0 : v; };
const rVec = (p: { x: number; y: number; z: number }) => ({ x: r3(p.x), y: r3(p.y), z: r3(p.z) });

/** Per-recipient snapshot. Hide-and-seek: the seeker must not learn the
 *  hider's position through player state OR through the vehicle they sit in.
 *  Copies for different recipients are byte-identical unless hide-and-seek
 *  masking applies to the seeker — the tick relies on that to build and
 *  stringify once per room. `now`/`skipRevive` let the tick share one clock
 *  reading and one revive pass across recipients. */
function snapshot(room: Room, forPlayerId = '', includeProgress = true,
  opts?: { now?: number; skipRevive?: boolean }): RoomSnapshot {
  const now = opts?.now ?? Date.now();
  if (!opts?.skipRevive) reviveSoldVehicles(room, now);
  const hs = room.hideSeek;
  const seekerP = hs ? room.players.get(hs.seeker) : undefined;
  const hiderP = hs ? room.players.get(hs.hider) : undefined;
  const hsDist = seekerP && hiderP ? Math.hypot(seekerP.pos.x - hiderP.pos.x,
    seekerP.pos.y - hiderP.pos.y, seekerP.pos.z - hiderP.pos.z) : Infinity;
  const hideActive = !!hs && now < hs.until && forPlayerId === hs.seeker
    && hsDist > HIDE_SEEK_REVEAL_M;
  const dummy = { x: 0, y: 0, z: 40 };
  return {
    type: 'snapshot', tick: Math.floor(now / 66), serverTime: now,
    code: room.code, roomName: room.name, locked: room.locked,
    players: [...room.players.values()].map(p => {
      const copy: PlayerState = { ...p, pos: rVec(p.pos), yaw: r4(p.yaw), speed: r3(p.speed),
        appearance: { ...p.appearance }, tokenHash: room.tokenHashes.get(p.id),
        ...(room.leftPlayers.has(p.id) ? { left: true } : {}) };
      if (hideActive && p.id === hs!.hider) {
        copy.pos = { ...dummy }; copy.yaw = 0; copy.speed = 0; copy.anim = 'idle';
        copy.vehicleId = null; copy.seat = 0; copy.hidden = true;
      }
      return copy;
    }),
    vehicles: room.vehicles.map(v => {
      const copy: VehicleState = { ...v, pos: rVec(v.pos), yaw: r4(v.yaw), speed: r3(v.speed), steer: r3(v.steer) };
      const hiderAboard = hideActive && (v.driver === hs!.hider || v.passenger === hs!.hider);
      const seekerAboard = v.driver === forPlayerId || v.passenger === forPlayerId;
      if (hiderAboard && !seekerAboard) {
        copy.pos = { ...dummy }; copy.yaw = 0; copy.speed = 0; copy.steer = 0;
        if (copy.driver === hs!.hider) copy.driver = null;
        if (copy.passenger === hs!.hider) copy.passenger = null;
      }
      return copy;
    }),
    mission: { ...room.mission, target: rVec(room.mission.target), completed: [...room.mission.completed] },
    // 5dp: the clock advances ~0.0004h per tick, so coarser rounding would
    // make consecutive snapshots repeat the same time.
    world: { ...room.world, time: Math.round(room.world.time * 100000) / 100000 },
    events: [...room.events], // copy, never splice: every recipient gets the same events
    version: room.version, savedAt: room.updatedAt, persistent: room.persistent,
    roomEpoch: room.epoch,
    // progressKeys can hold 512 strings: sending the set in every 66ms
    // snapshot was pure bandwidth + client JSON-parse/GC churn (even a
    // 30-key set roughly doubled the frame). Keys ride join, progress
    // changes (needsProgress) and a ~2s cadence tick; clients retain the
    // last set received, so omitting it from other ticks loses nothing.
    ...(includeProgress ? { progressKeys: [...room.progress.keys()] } : {}),
  };
}

/** RoomSnapshotV1 as a given recipient may see it. Hide-and-seek masking
 *  must cover this channel too: the hider's periodic room-snapshot carries
 *  vehicle states, so relaying it verbatim handed the seeker the exact
 *  position of the vehicle the hider is sitting in, bypassing the
 *  snapshot mask. Only that one state is dropped; shared progress and
 *  other vehicle states sync normally, and the stored snapshot is intact
 *  for after the round. */
function maskedWorldSnapshot(room: Room, forPlayerId: string,
  snap: RoomWorldSnapshotV1): RoomWorldSnapshotV1 {
  const hs = room.hideSeek;
  if (!hs || Date.now() >= hs.until || forPlayerId !== hs.seeker) return snap;
  const seeker = room.players.get(hs.seeker);
  const hider = room.players.get(hs.hider);
  if (!seeker || !hider) return snap;
  if (Math.hypot(seeker.pos.x - hider.pos.x, seeker.pos.y - hider.pos.y,
    seeker.pos.z - hider.pos.z) <= HIDE_SEEK_REVEAL_M) return snap;
  const aboard = room.vehicles.find(v => v.driver === hs.hider || v.passenger === hs.hider);
  if (!aboard || !snap.vehicles.states.some(s => s.id === aboard.id)) return snap;
  return {
    ...snap,
    vehicles: {
      ...snap.vehicles,
      states: snap.vehicles.states.filter(s => s.id !== aboard.id),
    },
  };
}

function send(c: Client | WebSocket, data: unknown) {
  const ws = (c as Client).ws ?? (c as WebSocket);
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > MAX_SEND_BUFFERED) { ws.terminate(); return; }
  ws.send(JSON.stringify(data));
}
/** Pre-stringified frame shared by every recipient (tick snapshot, room
 *  broadcast): stringify once instead of once per player. */
function sendRaw(c: Client, frame: string) {
  if (c.ws.readyState !== WebSocket.OPEN) return;
  if (c.ws.bufferedAmount > MAX_SEND_BUFFERED) { c.ws.terminate(); return; }
  c.ws.send(frame);
}
function broadcast(room: Room, data: unknown) {
  const frame = JSON.stringify(data);
  for (const c of room.clients.values())
    if (room.players.get(c.playerId)?.connected) sendRaw(c, frame);
}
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
  if (room.foundingHostId === playerId) {
    // Founding seat gone for good (leave-claim / forget / trusted-record
    // eviction): succession passes to the remaining seat, so a later
    // partner replacement by that seat is not blocked forever.
    const remaining = [...room.players.values()];
    room.foundingHostId = remaining.find(p => p.host)?.id ?? remaining[0]?.id ?? '';
  }
  room.clients.delete(playerId);
  room.disconnectedAt.delete(playerId);
  room.tokenHashes.delete(playerId);
  room.leftPlayers.delete(playerId);
  room.pendingRevokes.delete(playerId);
  room.pendingChopSplits.delete(playerId);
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
  // A (re)joining session starts with voice off. On a takeover/refresh the
  // old socket may never have run disconnectPlayer, so without this the
  // teammate keeps seeing mic=true for a player who cannot speak yet; the
  // client re-publishes its real mic state when voice is (re)enabled.
  player.mic = false;
  player.seq = 0; // client seq restarts after a page refresh
  if (!room.foundingHostId) room.foundingHostId = player.id; // creator / first seat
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
    signalWindowStart: Date.now(), signalCount: 0, signalBytes: 0, lastSignalNoticeAt: 0,
    lastLockAt: 0, lastAppearanceSaveAt: 0,
    moveCredit: CREDIT_CAP_FOOT, creditAt: Date.now(), lastSeatNoticeAt: 0, lastHousingNoticeAt: 0,
    lastRoomSnapshotAt: 0, needsProgress: false,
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
  if (room.worldSnapshot) send(client, { type: 'room-snapshot', snapshot: maskedWorldSnapshot(room, player.id, room.worldSnapshot) });
  // Housing revokes queued while this player was offline (30-min guest
  // pass window): deliver before they can act on the stale pass.
  const queuedRevokes = room.pendingRevokes.get(player.id);
  if (queuedRevokes?.length) {
    room.pendingRevokes.delete(player.id);
    for (const r of queuedRevokes) {
      if (Date.now() - r.at <= 30 * 60_000) {
        send(client, { type: 'housing', from: r.from, data: { kind: 'revoke', homeIndex: r.homeIndex } });
      }
    }
  }
  const queuedSplits = room.pendingChopSplits.get(player.id);
  if (queuedSplits?.length) {
    room.pendingChopSplits.delete(player.id); // exactly-once: receiver adds dirty per notice, no dedupe
    for (const q of queuedSplits) send(client, { type: 'notice', message: q.message });
  }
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
            if (isFiniteNumber(msg.vehicle.yaw)) v.yaw = normalizeYaw(msg.vehicle.yaw);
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
  if (isFiniteNumber(msg.yaw)) player.yaw = normalizeYaw(msg.yaw);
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

/** Queue a housing revoke for the offline teammate's next join. Returns
 *  false when there is no other seat to deliver to. Latest revoke per
 *  home wins; the queue is bounded by the home catalogue size. */
function queueHousingRevoke(room: Room, fromId: string, homeIndex: number): boolean {
  const target = [...room.players.values()].find(p => p.id !== fromId);
  if (!target) return false;
  const list = (room.pendingRevokes.get(target.id) || [])
    .filter(r => r.homeIndex !== homeIndex && Date.now() - r.at <= 30 * 60_000);
  list.push({ from: fromId, homeIndex, at: Date.now() });
  room.pendingRevokes.set(target.id, list.slice(-8));
  return true;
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
  if (action === 'progress' && isClientSyncMessage(data.message, player.id)) {
    if (!housingRateOk(client, now)) { housingRateNotice(client, now); return; }
    const peer = connectedPeer(room, player.id);
    if (!peer) {
      if (data.message.startsWith('§H|inv|')) {
        send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa gửi được lời mời vào nhà.' });
      } else if (data.message.startsWith('§H|rev|')) {
        const homeIndex = Number(data.message.split('|')[2]);
        if (Number.isInteger(homeIndex) && homeIndex >= 0 && homeIndex <= 63
          && queueHousingRevoke(room, player.id, homeIndex)) {
          send(client, { type: 'notice', message: 'Đồng đội đang mất kết nối — thu hồi sẽ gửi ngay khi bạn ấy nối lại.' });
        }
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
  if (!target || !['mission', 'weather', 'time', 'progress', 'hide-seek', 'hide-seek-end', 'waypoint',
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
      // Change-only save: repeating the same weather/time at the
      // interact cap used to schedule a disk/cloud write per message.
      let worldChanged = false;
      if (action === 'weather') {
        if (isWeatherKind(data.weather)) {
          worldChanged = room.world.weather !== data.weather;
          room.world.weather = data.weather; room.weatherHoldUntil = now + WEATHER_HOLD_MS;
        }
      } else if (isFiniteNumber(data.time)) {
        const nextTime = ((data.time % 24) + 24) % 24;
        worldChanged = Math.abs(nextTime - room.world.time) > 0.01;
        room.world.time = nextTime;
      }
      if (worldChanged) {
        room.dirtySinceRestore = true;
        room.updatedAt = now;
        scheduleSave();
      }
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
      notice(room, 'Trốn tìm: người trốn có 30 giây chuẩn bị. Người tìm không nhận vị trí người trốn.');
      break;
    }
    case 'hide-seek-end':
      // Round ended early (caught/survived/abandoned): unmask at once and
      // free the next round instead of hiding the hider for the full 150s.
      if (room.hideSeek && (room.hideSeek.seeker === player.id || room.hideSeek.hider === player.id))
        room.hideSeek = undefined;
      break;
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
      // Claimed heat is ignored (derived per-kind below); claimed
      // condition is clamped to the legit lockpick range.
      const claimedCondition = theftCondition(data.condition);
      const ack = (event: string, v: VehicleState, extra = '') =>
        send(client, { type: 'notice',
          message: `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}${extra}|server` });
      const peerNotice = (event: string, v: VehicleState, extra = '', queueSplit = false) => {
        const peer = connectedPeer(room, player.id);
        if (!peer && queueSplit) {
          const target = [...room.players.values()].find(p => p.id !== player.id);
          if (target) {
            const list = room.pendingChopSplits.get(target.id) || [];
            list.push({ message: `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}${extra}|${player.id}`, at: now });
            room.pendingChopSplits.set(target.id, list.slice(-4));
          }
          return;
        }
        // Same field layout as ack (incl. stolenBy slot) so the receiver's
        // partnerDirty index lines up — without it the split amount sat
        // one slot early and the partner was never actually paid.
        if (peer) send(peer, { type: 'notice',
          message: `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}${extra}|${player.id}` });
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
        if (!TRAFFIC_THEFT_KINDS.has(kind) || !sourceId || !Number.isFinite(x) || !Number.isFinite(z)
            || !near(x, z, 18)) { reject('theft-reject', id || 'traffic', 'invalid'); break; }
        let v = room.vehicles.find(v => v.id === id);
        if (v && v.stolen && !v.soldUntil) {
          ack('theft-ack', v, '|' + theftCondition(v.condition)); break; } // idempotent retry, server kind/heat/condition
        if (v) { reject('theft-reject', id, 'cap'); break; } // never a duplicate id
        if (room.vehicles.length >= 16
            || room.vehicles.filter(v => v.stolen && !v.soldUntil).length >= 6) {
          reject('theft-reject', id, 'cap'); break;
        }
        const color = typeof data.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(data.color)
          ? data.color.toLowerCase() : '#8a8f94';
        const condition = claimedCondition;
        v = { id, kind, pos: { x, y: 0, z },
          yaw: normalizeYaw(data.yaw), speed: 0, steer: 0,
          driver: null, passenger: null, color,
          plate: sanitizeText(data.plate, 12, 'VD-2026'), health: condition,
          stolen: true, stolenBy: player.id, sourceId,
          heat: theftHeat(kind, 'traffic', data.alarm, data.witnesses), condition };
        room.vehicles.push(v);
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-ack', v, '|' + condition); peerNotice('theft-stolen', v, '|' + condition);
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
        v.heat = Math.max(v.heat || 0,
          theftHeat(v.kind, 'parked', data.alarm, data.witnesses));
        // Condition cannot exceed actual health, nor repair an already
        // recorded hot vehicle by re-claiming it.
        v.condition = theftCondition(data.condition,
          Math.min(v.health || 97, v.condition ?? 97));
        v.health = Math.min(v.health || v.condition, v.condition);
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-ack', v, '|' + v.condition);
        if (!already) peerNotice('theft-stolen', v, '|' + v.condition);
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
        // Server mirror of the client chop cooldown (life.ts
        // CHOP_COOLDOWN_SEC=480). Without it a modified client standing
        // at a chop shop could theft-spawn a fresh traffic car and chop
        // it every second (verified: 4 sales in 1.2s), minting dirty
        // money for itself and — with the partner aboard — partnerDirty
        // on the honest partner. The in-RAM map survives progress-key
        // FIFO eviction; the persisted progress key survives restarts.
        const lastChop = Math.max(room.chopAt.get(player.id) || 0,
          room.progress.get('chop:' + player.id)?.at || 0);
        if (now - lastChop < 480_000) {
          reject('theft-chop-reject', v.id, 'cooldown'); break;
        }
        const partnerAboard = [v.driver, v.passenger]
          .some(id => id && id !== player.id);
        const partnerDirty = partnerAboard && isFiniteNumber(data.partnerDirty)
          ? clamp(Math.round(data.partnerDirty), 0,
              Math.min(maxPartnerDirty(v.kind), Math.floor(serverChopCap(v) / 2))) : 0;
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
        room.chopAt.set(player.id, now);
        if (room.progress.has('chop:' + player.id) || room.progress.size < MAX_PROGRESS_KEYS)
          room.progress.set('chop:' + player.id, { by: player.id, at: now });
        (room as any).progressDirty = true;
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-chop-ack', sold, '|' + partnerDirty + '|' + theftCondition(sold.condition));
        peerNotice('theft-chopped', sold, '|' + partnerDirty + '|' + theftCondition(sold.condition), partnerDirty > 0);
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
  room.updatedAt = disconnectedAt; // activity touch for retention/expiry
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

// Static compression: the bundle (~1.76MB), character GLBs (~2.4MB each)
// and HDRI (~1.06MB) used to ship raw — brotli cuts them 48-72%, gzip
// 43-69%, which is the single biggest first-load win on a slow link.
// Preferred source is the build-time precompressed sibling
// (scripts/precompress-dist.mjs, brotli q10 — ~5-9% smaller than the
// runtime q6 below, zero first-request CPU after a spin-down); the
// runtime path remains as fallback when no fresh sibling exists.
// Compressed bodies are cached per file version (path+size+mtime), so the
// ~30-60ms brotli-6 cost is paid once per deploy, not per player; the
// cache is byte-capped so a spray of distinct files cannot grow it
// without bound. Already-compressed formats (webp/png/jpg/woff2) and
// tiny files are served as-is.
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.md', '.glb', '.hdr']);
const compressedCache = new Map<string, Promise<Buffer>>();
let compressedCacheBytes = 0;
const COMPRESSED_CACHE_MAX_BYTES = 96 * 1024 * 1024;
function pickEncoding(header: string | string[] | undefined): 'br' | 'gzip' | null {
  if (!header) return null;
  const accepted = new Map<string, number>();
  for (const part of (Array.isArray(header) ? header.join(',') : header).split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    let q = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/);
      if (m) q = Number(m[1]) || 0;
    }
    if (name) accepted.set(name, q);
  }
  const star = accepted.get('*') ?? 0;
  if ((accepted.get('br') ?? star) > 0) return 'br';
  if ((accepted.get('gzip') ?? star) > 0) return 'gzip';
  return null;
}
async function compressedBody(
  file: string, size: number, mtimeMs: number, encoding: 'br' | 'gzip', raw: Buffer,
): Promise<Buffer> {
  const key = `${file}|${size}|${Math.round(mtimeMs)}|${encoding}`;
  let hit = compressedCache.get(key);
  if (hit) {
    // Refresh recency so hot bundles survive eviction.
    compressedCache.delete(key);
    compressedCache.set(key, hit);
    return hit;
  }
  hit = (encoding === 'br'
    ? brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } })
    : gzipAsync(raw, { level: 9 })
  ).then(body => {
    compressedCacheBytes += body.length;
    while (compressedCacheBytes > COMPRESSED_CACHE_MAX_BYTES && compressedCache.size > 1) {
      const oldest = compressedCache.keys().next().value as string;
      const evicted = compressedCache.get(oldest)!;
      compressedCache.delete(oldest);
      evicted.then(b => { compressedCacheBytes -= b.length; }, () => {});
    }
    return body;
  }, err => { compressedCache.delete(key); throw err; });
  compressedCache.set(key, hit);
  return hit;
}

// Baseline response hardening on every route: no MIME sniffing of served
// assets, invite-link room codes must not leak via Referer to third
// parties, and only this origin may use the mic (voice chat). CSP keeps
// any injected markup from loading/exfiltrating to third parties: the
// game is fully self-hosted (no CDN/font/hotlink), so everything is
// 'self' except the inline boot watchdog + inline styles in index.html
// ('unsafe-inline'), data:/blob: images+media (favicon, photo export),
// ws:/wss: (VITE_WS_URL may point at a separate game server; TURN/STUN
// are not fetch-governed), and 'wasm-unsafe-eval' for the meshopt GLB
// decoder. frame-ancestors/X-Frame-Options stop clickjacking embeds.
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
  'x-frame-options': 'SAMEORIGIN',
  // Assets (GLB/HDRI/bundle) are not embeddable cross-origin: stops
  // hotlink bandwidth theft; the game has no popup/opener flow, so COOP
  // same-origin costs nothing and isolates the browsing context.
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    // blob: — GLTFLoader fetches embedded GLB textures via blob: URLs;
    // without it CSP silently stripped every character atlas (r14 gate:
    // 96 blocked fetches, skin map fell back to 1x1 white). Same-origin
    // blobs only, no exfiltration surface beyond 'self'.
    "connect-src 'self' ws: wss: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '),
};
/** Per-request headers: HSTS only when the platform proxy says the
 *  public leg was HTTPS (Render terminates TLS; a spoofed
 *  X-Forwarded-Proto on a direct deployment only pins the spoofer's own
 *  browser). Never send it on plain-http local dev. */
function securityHeaders(req: { headers: Record<string, string | string[] | undefined> }): Record<string, string> {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https'
    ? { ...SECURITY_HEADERS, 'strict-transport-security': 'max-age=31536000; includeSubDomains' }
    : SECURITY_HEADERS;
}
const http = createServer(async (req, res) => {
  const secHeaders = securityHeaders(req);
  let url: URL;
  try { url = new URL(req.url || '/', 'http://localhost'); }
  catch { res.writeHead(400, { ...secHeaders, 'cache-control': 'no-store' }); res.end(); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...secHeaders, allow: 'GET, HEAD', 'cache-control': 'no-store' }); res.end(); return;
  }
  if (url.pathname === '/health') {
    res.writeHead(200, { ...secHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    // Persistence status is mode/state only — never the Supabase URL/key.
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, rooms: rooms.size, persistentRooms: [...rooms.values()].filter(r => r.persistent).length, worldSnapshots: [...rooms.values()].filter(r => r.worldSnapshot).length, players: [...rooms.values()].reduce((a, r) => a + r.players.size, 0), persistence: persistenceStatus(), uptime: process.uptime() }));
    return;
  }
  // Serve production client when dist exists (single-service deployment).
  try {
    let pathname = '/index.html';
    try { pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); } catch { /* keep default */ }
    if (pathname.includes('\0')) throw new Error('bad path');
    const distDir = resolve(process.cwd(), 'dist');
    const file = resolve(join(distDir, '.' + pathname));
    if (file !== distDir && !file.startsWith(distDir + sep)) throw new Error('outside dist');
    // Symlink containment too: a link inside dist must not serve files
    // outside it, and directories are not files.
    const [realDist, realFile] = await Promise.all([realpath(distDir), realpath(file)]);
    if (realFile !== realDist && !realFile.startsWith(realDist + sep)) throw new Error('outside dist');
    const info = await stat(realFile);
    if (!info.isFile()) throw new Error('not a file');
    const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.hdr': 'image/vnd.radiance', '.md': 'text/markdown; charset=utf-8', '.woff2': 'font/woff2' };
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
    const ext = extname(realFile);
    const compressible = COMPRESSIBLE.has(ext) && info.size >= 1024;
    const encoding = compressible ? pickEncoding(req.headers['accept-encoding']) : null;
    // Weak validator per representation: index.html revalidates on every
    // visit (no-cache) and now answers 304 instead of resending the page;
    // encoding is part of the tag so a br body never validates a gzip one.
    const etag = `W/"${info.size}-${Math.round(info.mtimeMs)}-${encoding ?? 'id'}"`;
    const headers: Record<string, string> = {
      ...secHeaders,
      'content-type': types[ext] || 'application/octet-stream',
      'cache-control': cache, etag,
      ...(compressible ? { vary: 'Accept-Encoding' } : {}),
    };
    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch && ifNoneMatch.split(',').some(t => t.trim() === etag || t.trim() === '*')) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const raw = await readFile(realFile);
    let body: Buffer = raw;
    if (encoding) {
      try {
        // Build-time sibling first: must be at least as new as the source
        // (a hand-edited dist file must never serve stale compressed
        // bytes) and actually smaller; anything else falls through to
        // runtime compression of the bytes just read.
        let packed: Buffer | null = null;
        try {
          const sibling = realFile + (encoding === 'br' ? '.br' : '.gz');
          const sibInfo = await stat(sibling);
          if (sibInfo.isFile() && sibInfo.mtimeMs >= info.mtimeMs
            && sibInfo.size < raw.length) packed = await readFile(sibling);
        } catch { /* no sibling: runtime compression below */ }
        packed ??= await compressedBody(realFile, info.size, info.mtimeMs, encoding, raw);
        // Never ship a "compressed" body that is not actually smaller.
        if (packed.length < raw.length) {
          body = packed;
          headers['content-encoding'] = encoding;
        }
      } catch { /* compression is an optimisation; identity still serves */ }
    }
    headers['content-length'] = String(body.length);
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    if (!res.headersSent) res.writeHead(404, { ...secHeaders, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : 'VELOURA đang chạy. Hãy dựng bản client hoặc dùng Vite dev.');
  }
});
http.headersTimeout = 10_000;
http.requestTimeout = 30_000;
// Bound simultaneous TCP connections (HTTP + upgraded WS): without it a
// slowloris/socket flood exhausts FDs long before the WS budgets apply.
http.maxConnections = clamp(Math.floor(Number(process.env.VELOURA_MAX_HTTP_CONNECTIONS)) || 2048, 64, 100000);

// Payload cap must cover the largest legitimate client message: a join
// carrying a full room backup (512 progress keys + shared world snapshot,
// cloud records alone may be 256KB) or a room-snapshot update. At 64KB a
// long-lived room's backup crossed the cap and the join socket was killed
// (1009) before the server ever saw it — the room became unrestorable
// from that client. Sanitizers cap every field, so 384KB bounds abuse.
// Connection budgets: rooms are 2-player, so a healthy deployment needs
// tens of sockets, not thousands. Without a cap, unauthenticated socket
// spam (each with a 256-message queue of up to 384KB frames) is a trivial
// memory/FD exhaustion path, and per-socket join limits are bypassed by
// simply opening more sockets. Per-IP identity comes from
// X-Forwarded-For (Render-style proxy: the socket peer is the proxy for
// everyone, so peer-only counting would cap the whole player base at
// one IP's budget) — but the FIRST hop is attacker-controlled: a client
// sending its own XFF header keeps it as hop 1 while the proxy appends
// the real address after it, so first-hop counting let one machine
// mint unlimited per-IP budgets (verified: 7 sockets under a cap of 4
// with rotating spoofed first hops). The trustworthy entry is the one
// appended by our own proxy: VELOURA_TRUSTED_PROXY_HOPS entries from
// the right (default 1 = Render edge; 0 = ignore XFF entirely on a
// direct deployment; 2 = e.g. Cloudflare in front of Render). The
// entry must parse as an IP or the socket peer is used instead.
const MAX_WS_CONNECTIONS = clamp(Math.floor(Number(process.env.VELOURA_MAX_WS_CONNECTIONS)) || 512, 16, 100000);
const MAX_WS_PER_IP = clamp(Math.floor(Number(process.env.VELOURA_MAX_WS_PER_IP)) || 32, 4, 10000);
const TRUSTED_PROXY_HOPS = (() => {
  const n = Number(process.env.VELOURA_TRUSTED_PROXY_HOPS);
  return process.env.VELOURA_TRUSTED_PROXY_HOPS === undefined || !Number.isFinite(n)
    ? 1 : clamp(Math.floor(n), 0, 5);
})();
const wsPerIp = new Map<string, number>();
const joinPerIp = new Map<string, { windowStart: number; count: number }>();
const createPerIp = new Map<string, { windowStart: number; count: number }>();
function clientIp(req: { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string } }): string {
  const peer = req.socket.remoteAddress || 'unknown';
  if (!TRUSTED_PROXY_HOPS) return peer.slice(0, 64);
  const xff = req.headers['x-forwarded-for'];
  const hops = (Array.isArray(xff) ? xff.join(',') : xff || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const candidate = hops[hops.length - TRUSTED_PROXY_HOPS] || '';
  return (isIP(candidate) ? candidate : peer).slice(0, 64);
}
/** Cross-site WebSocket hijacking guard: browsers always send Origin
 *  on WS upgrades, so a page on another site must not be able to open
 *  game sockets from a visitor's browser (room spam / code guessing
 *  under the visitor's IP). Same-host origins pass (the shipped
 *  single-service deployment), loopback origins pass for Vite dev
 *  (5173 -> 8787), split deployments list their frontend origin in
 *  VELOURA_ALLOWED_ORIGINS (comma-separated exact origins). Requests
 *  with no Origin (non-browser clients, tests) are not a browser
 *  drive-by and pass; the per-IP/global budgets still bound them. */
const ALLOWED_ORIGINS = new Set((process.env.VELOURA_ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean));
function originAllowed(req: { headers: Record<string, string | string[] | undefined> }): boolean {
  const origin = req.headers.origin;
  if (!origin || Array.isArray(origin)) return !origin;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (ALLOWED_ORIGINS.has(url.origin)) return true;
  const host = String(req.headers.host || '').toLowerCase();
  if (host && url.host.toLowerCase() === host) return true;
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
}
/** Room-creation budget per IP (create + restore-of-unknown-room):
 *  persistent rooms write disk + Supabase rows with 30-day retention,
 *  so unauthenticated creation is a storage-exhaustion / disk-eviction
 *  vector (the persisted slice keeps only the 200 newest). 30/min is
 *  far above any household's real create rate. */
function createBudgetOk(ip: string, nowMs: number): boolean {
  let entry = createPerIp.get(ip);
  if (!entry || nowMs - entry.windowStart > 60000) {
    entry = { windowStart: nowMs, count: 0 };
    createPerIp.set(ip, entry);
    if (createPerIp.size > 4096) {
      for (const [k, v] of createPerIp) if (nowMs - v.windowStart > 60000) createPerIp.delete(k);
      while (createPerIp.size > 4096) createPerIp.delete(createPerIp.keys().next().value!);
    }
  }
  return ++entry.count <= 30;
}
const wss = new WebSocketServer({
  server: http, path: '/ws', maxPayload: 384 * 1024,
  // Snapshots are ~5KB of highly repetitive JSON at 15Hz per player;
  // permessage-deflate level 1 cuts that ~70% for ~50us (async, off the
  // tick) and browsers negotiate it natively — a proxy/client that does
  // not offer it simply gets plain frames. No context takeover bounds
  // per-connection zlib memory at 512-connection scale; the 1KB threshold
  // leaves notices/signals/pongs uncompressed. VELOURA_WS_DEFLATE=off is
  // the kill switch if a deployment proxy mishandles the extension.
  perMessageDeflate: process.env.VELOURA_WS_DEFLATE === 'off' ? false : {
    threshold: 1024,
    serverNoContextTakeover: true,
    clientNoContextTakeover: true,
    zlibDeflateOptions: { level: 1 },
  },
  verifyClient: (info, done) => {
    if (!originAllowed(info.req)) { done(false, 403, 'Origin not allowed'); return; }
    if (wss.clients.size >= MAX_WS_CONNECTIONS) { done(false, 503, 'Server busy'); return; }
    if ((wsPerIp.get(clientIp(info.req)) || 0) >= MAX_WS_PER_IP) { done(false, 429, 'Too many connections'); return; }
    done(true);
  },
});
// Protocol-level heartbeat: browsers answer ping frames even in a background
// tab, so this detects half-open/dead sockets without kicking alt-tabbed
// players whose app timers are throttled.
const alive = new WeakMap<WebSocket, boolean>();
setInterval(() => {
  wss.clients.forEach(ws => {
    try {
      if (alive.get(ws) === false) { ws.terminate(); return; }
      alive.set(ws, false);
      ws.ping();
    } catch { try { ws.terminate(); } catch { /* already gone */ } }
  });
}, 30000).unref?.();
// An unhandled 'error' event on the server would crash the process and
// drop every room; log and keep serving (per-socket errors already have
// their own handler, HTTP errors surface per-request).
wss.on('error', err => {
  console.error('VELOURA: lỗi WebSocket server:', err instanceof Error ? err.message : err);
});

const pendingCreates = new Set<string>(); // codes mid cloud-check in create
wss.on('connection', (ws, req) => {
  const ip = clientIp(req);
  wsPerIp.set(ip, (wsPerIp.get(ip) || 0) + 1);
  ws.on('close', () => {
    const n = (wsPerIp.get(ip) || 1) - 1;
    if (n <= 0) wsPerIp.delete(ip); else wsPerIp.set(ip, n);
  });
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
  let recvWindowStart = Date.now(), recvCount = 0, recvBytes = 0;
  ws.on('message', raw => {
    const nowRecv = Date.now();
    if (nowRecv - recvWindowStart > 1000) { recvWindowStart = nowRecv; recvCount = 0; recvBytes = 0; }
    recvCount++;
    recvBytes += (raw as Buffer).length || 0;
    // Legit peak is ~15 inputs/s of a few hundred bytes, one join frame up
    // to 384KB, and a room-snapshot every few seconds. Beyond this budget
    // frames are dropped unparsed; gross abuse terminates the socket.
    if (recvCount > 240 || recvBytes > 2 * 1024 * 1024) {
      if (recvCount > 1000 || recvBytes > 8 * 1024 * 1024) ws.terminate();
      return;
    }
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
      // Per-IP budget too: room-code guessing / room-creation spam must not
      // scale by opening more sockets. Generous for a household NAT with
      // several players reconnecting through an outage.
      let ipJoin = joinPerIp.get(ip);
      if (!ipJoin || nowMs - ipJoin.windowStart > 60000) {
        ipJoin = { windowStart: nowMs, count: 0 };
        joinPerIp.set(ip, ipJoin);
        if (joinPerIp.size > 4096) {
          for (const [k, v] of joinPerIp) if (nowMs - v.windowStart > 60000) joinPerIp.delete(k);
          while (joinPerIp.size > 4096) joinPerIp.delete(joinPerIp.keys().next().value!);
        }
      }
      if (++ipJoin.count > 120) { sendError(ws, 'rate-limited', 'Thử vào phòng quá nhiều lần. Hãy đợi một phút rồi thử lại.'); return; }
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
        if (!createBudgetOk(ip, nowMs)) { sendError(ws, 'rate-limited', 'Tạo phòng quá nhiều lần. Hãy đợi một phút rồi thử lại.'); return; }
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
          let codeCleared = false;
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
              codeCleared = true;
              break;
            } finally { pendingCreates.delete(code); }
          }
          // Re-rolls exhausted (every candidate collided with a live cloud
          // room): the last `code` is still a taken cloud code, and falling
          // through would fork that room locally. Refuse instead.
          if (!codeCleared || (code && (rooms.has(code) || pendingCreates.has(code)))) {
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
        // The cloud row is a server-trusted copy: a client backup may only
        // merge over it with seat proof (see restoreSeatProof). Without
        // proof, a forged high-version backup merged here evicted both
        // real seats and locked the owners out of their own room; the
        // cloud copy alone still restores it for the token holders.
        const presenterHash = typeof msg.reconnectToken === 'string' && msg.reconnectToken
          ? tokenHash(msg.reconnectToken) : '';
        if (cloudRecord && restore
          && restoreSeatProof(restore, cloudRecord.players, presenterHash)) {
          candidate = guardClientRestoreOverKnown(
            mergeRoomRestoreData(cloudRecord, restore) || cloudRecord,
            cloudRecord, presenterHash, {
              // Nobody is connected to a room that is not in RAM; the
              // cloud record's host seat may carry a newer full record
              // in which the partner seat was replaced.
              allowSeatReplacement: restore.version > cloudRecord.version
                && cloudRecord.players.some(p => p.host && p.tokenHash === presenterHash),
            });
        } else candidate = cloudRecord || restore;
        if (!candidate) {
          sendError(ws, 'room-not-found', 'Không tìm thấy phòng. Kiểm tra lại mã, hoặc vào bằng máy/trình duyệt đã từng chơi phòng này để khôi phục.');
          return;
        }
        // Same room cap as create: forged backups for distinct codes must
        // not grow RAM/tick load without bound through the restore path.
        // Restoring an unknown room is room creation (disk + cloud row),
        // so it draws from the same per-IP creation budget.
        if (!createBudgetOk(ip, Date.now())) { sendError(ws, 'rate-limited', 'Tạo/khôi phục phòng quá nhiều lần. Hãy đợi một phút rồi thử lại.'); return; }
        if (rooms.size >= 5000) { sendError(ws, 'server-full', 'Máy chủ đang quá tải phòng. Hãy thử lại sau ít phút.'); return; }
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
        // A client backup merges over a room the server already knows
        // only with seat proof against the known seats (RAM and/or
        // cloud). "My token hash is in my backup" is self-asserted and
        // proved nothing: a forged high-version backup evicted the real
        // disconnected seats. Cloud rows alone stay server-trusted.
        const presenterHash = typeof msg.reconnectToken === 'string' && msg.reconnectToken
          ? tokenHash(msg.reconnectToken) : '';
        const ramRoom = room;
        const knownSeats = [
          ...[...ramRoom.players.values()]
            .filter(p => ramRoom.tokenHashes.has(p.id))
            .map(p => ({ id: p.id, tokenHash: ramRoom.tokenHashes.get(p.id)! })),
          ...(usableCloud ? usableCloud.players : []),
        ];
        const restoreProven = !!usableRestore
          && restoreSeatProof(usableRestore, knownSeats, presenterHash);
        let candidate: RoomRestoreData | null = null;
        if (usableCloud && usableRestore && restoreProven)
          candidate = mergeRoomRestoreData(usableCloud, usableRestore) || usableCloud;
        else candidate = usableCloud || (restoreProven ? usableRestore : null);
        const anyoneConnected = [...room.players.values()].some(p => p.connected);
        if (candidate && restoreProven && usableRestore) {
          // Client backup contributed: union it with the RAM record first
          // (progress/mission never regress), then guard it against the
          // known room — seat proof is not content honesty (see
          // guardClientRestoreOverKnown).
          const knownRecord = roomRecord(room);
          const presenterSeat = knownRecord.players.find(p => p.tokenHash === presenterHash);
          const presenterIsFounding = !!presenterSeat
            && presenterSeat.id === room.foundingHostId;
          const backupNewer = usableRestore.version > room.version;
          const coversKnownSeats = knownRecord.players.every(kp =>
            usableRestore.players.some(p => p.id === kp.id && p.tokenHash === kp.tokenHash));
          const restoreWindow = !!room.restoredAt
            && Date.now() - room.restoredAt < 10 * 60_000 && !room.dirtySinceRestore;
          candidate = guardClientRestoreOverKnown(
            mergeRoomRestoreData(knownRecord, candidate) || candidate,
            knownRecord, presenterHash, {
              allowHostFields: presenterIsFounding && backupNewer
                && restoreWindow && coversKnownSeats,
              allowSeatReplacement: presenterIsFounding && backupNewer
                && !anyoneConnected,
            });
        }
        if (usableCloud) room.cloudVersion = Math.max(room.cloudVersion, usableCloud.version);
        if (candidate && candidate.version > room.version) {
          const trusted = !!usableCloud || restoreProven;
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
          // State always applies (a dropped unlock would strand the
          // partner outside a room the host believes is open); only the
          // notice + persistence write are throttled, since alternating
          // lock at the flood cap broadcast + saved per message. The
          // periodic 5s save persists the final state regardless.
          if (room.locked !== (msg.locked === true)) {
            room.locked = msg.locked === true;
            room.updatedAt = Date.now();
            if (Date.now() - client.lastLockAt >= 1000) {
              client.lastLockAt = Date.now();
              scheduleSave();
              notice(room, room.locked ? 'Chủ phòng đã khóa phòng.' : 'Chủ phòng đã mở khóa phòng.');
            }
          }
        } else send(client, { type: 'notice', message: 'Chỉ chủ phòng mới khóa/mở khóa phòng được.' });
        break;
      case 'mic': player.mic = msg.mic === true; break;
      case 'appearance': {
        const next = sanitizeAppearance(msg.appearance);
        if (JSON.stringify(next) !== JSON.stringify(player.appearance)) {
          player.appearance = next;
          // Alternating two appearances at the flood cap scheduled a
          // disk/cloud save per message; the look applies instantly, the
          // persistence write coalesces to one per 2s per client.
          if (Date.now() - client.lastAppearanceSaveAt >= 2000) {
            client.lastAppearanceSaveAt = Date.now();
            room.updatedAt = Date.now();
            scheduleSave();
          }
        }
        break;
      }
      case 'ping':
        if (isFiniteNumber(msg.lastPing)) player.ping = clamp(Math.round(msg.lastPing), 0, 2000);
        if (isFiniteNumber(msg.t)) send(client, { type: 'pong', t: msg.t, serverTime: Date.now() });
        break;
      case 'signal': {
        // Signal budget: voice negotiation bursts a few dozen ICE/offer/
        // answer frames, but the global 90/s flood cap alone let a modified
        // client relay up to ~90x32KB/s of SDP-shaped junk at the partner.
        const nowSignal = Date.now();
        if (nowSignal - client.signalWindowStart > 10000) {
          client.signalWindowStart = nowSignal; client.signalCount = 0; client.signalBytes = 0;
        }
        const signalClient = client;
        const signalLimited = () => {
          if (nowSignal - signalClient.lastSignalNoticeAt > 10000) {
            signalClient.lastSignalNoticeAt = nowSignal;
            send(signalClient, { type: 'notice', message: 'Tín hiệu thoại/điểm đến quá nhanh, một phần đã bị chặn. Hãy đợi vài giây rồi thử lại.' });
          }
        };
        if (++client.signalCount > 90) { signalLimited(); break; }
        // Voice (offer/answer/ice/bye) and the shared waypoint travel on the
        // same relay. Only the sanitized shape is forwarded — unknown kinds,
        // extra fields, non-finite/out-of-world waypoint coordinates and
        // oversized SDP/ICE are rejected instead of reaching the teammate.
        // Sanitize BEFORE any size accounting: stringifying the raw payload
        // first threw RangeError (stack overflow, error-log spam) on
        // deep-nested JSON within the frame cap; the sanitizer only reads
        // shallow fields, and its output is bounded by construction.
        const data = sanitizeSignalData(msg.data);
        if (!data) {
          send(client, { type: 'notice', message: 'Tín hiệu không hợp lệ, đã bị chặn.' });
          break;
        }
        // Byte budget on the sanitized relay payload (safe to stringify:
        // shallow, SDP/ICE already capped by the sanitizer).
        client.signalBytes += JSON.stringify(data).length;
        if (client.signalBytes > MAX_SIGNAL_BYTES_PER_WINDOW) { signalLimited(); break; }
        const peer = [...room.clients.values()].find(c => c.playerId !== client!.playerId && room.players.get(c.playerId)?.connected);
        if (!peer) {
          // Never fake success: the sender must know it went nowhere. A bye
          // during teardown is the one silent case (peer already gone).
          if (data.kind === 'waypoint' || data.kind === 'waypoint-clear') {
            send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa chia sẻ được điểm đến.' });
          } else if (data.kind !== 'bye') {
            send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa gọi thoại được. Hãy đợi đồng đội vào phòng rồi thử lại.' });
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
          else if (data.kind === 'revoke' && queueHousingRevoke(room, client.playerId, data.homeIndex)) {
            send(client, { type: 'notice', message: 'Đồng đội đang mất kết nối — thu hồi sẽ gửi ngay khi bạn ấy nối lại.' });
          }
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
        // Stamp the throttle BEFORE sanitizing: invalid snapshots used
        // to skip the stamp, so a client could force a full 384KB
        // sanitize+merge attempt at the 90 msg/s flood cap.
        client.lastRoomSnapshotAt = nowSnap;
        const incoming = sanitizeRoomWorldSnapshot(msg.snapshot);
        if (!incoming || (incoming.roomCode && incoming.roomCode !== room.code)) {
          send(client, { type: 'notice', message: 'Bản lưu tiến trình phòng không hợp lệ, đã bị chặn.' });
          break;
        }
        incoming.roomCode = room.code;
        const storedUid = room.worldSnapshot?.housing?.uid || '';
        const allowHousing = player.host
          || (!!storedUid && incoming.housing?.uid === storedUid);
        const beforeKey = room.worldSnapshot ? roomWorldSnapshotKey(room.worldSnapshot) : '';
        const { snapshot: merged, conflicts } = mergeRoomWorldSnapshot(
          room.worldSnapshot, incoming, { allowHousing });
        room.worldSnapshot = merged;
        const afterKey = roomWorldSnapshotKey(merged);
        // An unchanged periodic snapshot must not touch updatedAt / dirty /
        // disk+cloud saves: clients re-send every few seconds forever, and
        // each one used to schedule a persistence write (and refresh the
        // retention clock) despite zero shared-state change.
        if (afterKey !== beforeKey) {
          room.updatedAt = nowSnap;
          room.dirtySinceRestore = true;
          scheduleSave();
        }
        if (afterKey !== beforeKey) {
          const peer = connectedPeer(room, client.playerId);
          if (peer) send(peer, { type: 'room-snapshot', snapshot: maskedWorldSnapshot(room, peer.playerId, merged) });
        }
        // Sender only gets a reply when the merge changed what it sent
        // (conflict / housing gated): echoing every periodic update back
        // would make clients re-apply and re-send in a loop.
        if (conflicts.length || afterKey !== roomWorldSnapshotKey(incoming)) {
          send(client, { type: 'room-snapshot', snapshot: maskedWorldSnapshot(room, client.playerId, merged), conflicts });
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
          // Same teardown as disconnect/remove: a stale swap intent or
          // hide-and-seek round involving the leaver otherwise masked
          // the (claimable) seat and blocked a new round until expiry.
          if (room.swapIntent?.playerId === player.id) room.swapIntent = undefined;
          if (room.hideSeek && (room.hideSeek.seeker === player.id || room.hideSeek.hider === player.id))
            room.hideSeek = undefined;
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
  // Map iteration tolerates deleting the current room mid-loop, so no
  // per-tick spread of every room (up to 200 persisted) is needed.
  for (const room of rooms.values()) {
   // One room's bad state must not crash the tick (and the process,
   // dropping every other room): isolate failures per room.
   try {
    let anyoneConnected = false;
    for (const p of room.players.values()) if (p.connected) { anyoneConnected = true; break; }
    if (anyoneConnected) {
      // Server is the world clock/weather authority; advance by real elapsed
      // time so interval drift does not change the day length. An empty
      // persistent room's world is frozen: tomorrow resumes where it left.
      room.world.time = (room.world.time + dtSec * WORLD_HOURS_PER_SECOND) % 24;
      // Same rotation pool/cadence as solo (mean ~280 s between picks):
      // the old 95 s pool flipped rain on/off every minute or two online
      // and could never produce 'mưa lớn' naturally.
      if (now >= room.weatherHoldUntil && Math.random() < 1 - Math.exp(-dtSec / 280)) {
        room.world.weather = WEATHER_ROTATION[Math.floor(Math.random() * WEATHER_ROTATION.length)];
      }
    }
    if (room.hideSeek && now >= room.hideSeek.until) room.hideSeek = undefined;
    // A progress change is owed to each connected client individually: a
    // client skipped below (slow consumer) keeps its flag and gets the
    // keys on the next tick it can take, instead of waiting for the ~2s
    // cadence snapshot. Join/reconnect snapshots always carry them.
    if ((room as any).progressDirty) {
      (room as any).progressDirty = false;
      for (const c of room.clients.values())
        if (room.players.get(c.playerId)?.connected) c.needsProgress = true;
    }
    const recipients: Client[] = [];
    let skippedConnected = false;
    for (const c of room.clients.values()) {
      if (!room.players.get(c.playerId)?.connected) continue;
      if (c.ws.readyState !== WebSocket.OPEN) { skippedConnected = true; continue; }
      // Loss-tolerant for state (next tick carries full state), but the
      // skip is remembered so one-shot events/progress are not dropped.
      if (c.ws.bufferedAmount > SNAPSHOT_SKIP_BUFFERED) { skippedConnected = true; continue; }
      recipients.push(c);
    }
    if (recipients.length) {
      reviveSoldVehicles(room, now);
      // Small key sets (early room, <=256B serialized) still ride every
      // tick so a client's latest snapshot is self-contained; larger sets
      // are the bandwidth problem and go cadence/change-only above.
      let progressBytes = 0;
      for (const k of room.progress.keys()) progressBytes += k.length + 3;
      const includeProgress = tickCount % 30 === 0 || progressBytes <= 256
        || recipients.some(c => c.needsProgress);
      // Recipient copies differ only when hide-and-seek masking applies to
      // the seeker; everyone else shares one build + one stringify.
      const hs = room.hideSeek;
      const seeker = hs ? recipients.find(c => c.playerId === hs.seeker) : undefined;
      let maskedSeeker: Client | undefined;
      if (hs && seeker && now < hs.until) {
        const sp = room.players.get(hs.seeker), hp = room.players.get(hs.hider);
        if (sp && hp && Math.hypot(sp.pos.x - hp.pos.x, sp.pos.y - hp.pos.y, sp.pos.z - hp.pos.z) > HIDE_SEEK_REVEAL_M)
          maskedSeeker = seeker;
      }
      const shared = recipients.filter(c => c !== maskedSeeker);
      if (shared.length) {
        const frame = JSON.stringify(snapshot(room, '', includeProgress, { now, skipRevive: true }));
        for (const c of shared) sendRaw(c, frame);
      }
      if (maskedSeeker)
        send(maskedSeeker, snapshot(room, maskedSeeker.playerId, includeProgress, { now, skipRevive: true }));
      if (includeProgress) for (const c of recipients) c.needsProgress = false;
    }
    // One-shot events clear only once every connected client got a
    // snapshot carrying them (or nobody is connected to deliver to);
    // bounded so a permanently-stuck consumer cannot grow the queue.
    if (!anyoneConnected || (recipients.length && !skippedConnected)) room.events.length = 0;
    else if (room.events.length > 16) room.events.splice(0, room.events.length - 16);
    if (!room.persistent && now - room.created > 6 * 3600_000 && !anyoneConnected) rooms.delete(room.code);
   } catch (err) {
    console.error('VELOURA: lỗi tick phòng', room.code, err instanceof Error ? err.message : err);
   }
  }
}, 66).unref?.();

// Periodic persistent snapshot (vehicle positions/world drift), coalesced
// Supabase flush, and a final bounded flush on shutdown so a restart
// resumes the same rooms/codes even with an ephemeral disk.
setInterval(() => { try { saveRooms(); } catch (err) { console.error('VELOURA: lỗi lưu snapshot phòng:', err instanceof Error ? err.message : err); } }, 5000).unref?.();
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

http.listen(PORT, () => {
  const addr = http.address();
  const bound = addr && typeof addr === 'object' ? addr.port : PORT;
  console.log(`VELOURA server http://localhost:${bound} ws://localhost:${bound}/ws`);
});
export { rooms, makeRoom, snapshot, persistenceStatus };
