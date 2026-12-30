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
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import {
  makeRoomCode, isRoomCode, normalizeRoomCode, sanitizeAppearance, sanitizeText, sanitizeSignalData, isFiniteNumber, isVec3,
  isWeatherKind, isClientSyncMessage, sanitizeHousingData, recordProgressKey, capProgressEntries,
  sanitizeDisplayName, sanitizeRoomRestore,
  sanitizeRoomWorldSnapshot, mergeRoomWorldSnapshot, mergeHousingThreeWay, roomWorldSnapshotKey,
  mergeRoomRestoreData, mergeMissionCompleted, isNewerRoomRecord, restoreSeatProof, normalizeYaw, clampTimestamp, MAX_ROOM_VERSION,
  clamp, monotonicNowMs, ipBudgetKey, MAX_PLAYERS, RECONNECT_GRACE_MS, WORLD_LIMIT, ROOM_BACKUP_VERSION, ROOM_RETENTION_MS,
  WORLD_HOURS_PER_SECOND, WEATHER_ROTATION,
  type ClientMessage, type PlayerState, type VehicleState, type MissionState, type RoomSnapshot, type RoomRestoreData,
  type RoomWorldSnapshotV1, type RoomWorldHousing, type PersistenceMode,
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
  vehicleYCredit: number; vehicleYAt: number;
  footYCredit: number; footYAt: number;
  lastSeatNoticeAt: number;
  lastHousingNoticeAt: number;
  lastRoomSnapshotAt: number;
  // Progress keys changed since this client last received them (a tick
  // skipped for a slow consumer must not drop the update; the ~2s cadence
  // snapshot is the backstop, this makes it next-tick instead).
  needsProgress: boolean;
};
// RAM-only ack-delivery tracking (round 55): how many distinct
// sessions an entry was delivered to, and when the latest delivery
// happened. Never persisted — a restart redelivers once more (Game
// dedupes) and the count restarts, which only delays retirement.
type DeliveryMark = { deliveredSessions?: number; deliveredAtMono?: number; deliveredClient?: Client };
type PendingSplitEntry = { message: string; at: number } & DeliveryMark;
type PendingRevokeEntry = { from: string; homeIndex: number; at: number } & DeliveryMark;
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
  pendingRevokes: Map<string, PendingRevokeEntry[]>;
  // Queued ack-based payments: partner chop/heist splits, (round 60)
  // the seller's own chop ack and (round 61) the heist runner's ack.
  // The §M notice is the payment/deduction, so dropping it silently
  // lost or minted the money. Queued, redelivered on join, retired on
  // the recipient's split-ack.
  pendingChopSplits: Map<string, PendingSplitEntry[]>;
  // Last successful chop sale per seat (server mirror of the client
  // 480s chop cooldown; also persisted via a `chop:<playerId>` progress
  // key so a restart/backup restore does not reset it).
  chopAt: Map<string, number>;
  // Heist split mirror (round 41): server-recorded heist starts per seat
  // (bank + monotonic stamp, only when the starter stood near the bank)
  // and last split per bank (wall clock; also persisted via reserved
  // `heist-bank:<id>` / `heist-split:<attempt>` progress keys).
  heistStarts: Map<string, { bankId: string; atMono: number }>;
  heistSplitAt: Map<string, number>;
  // Last housing each seat composed a snapshot from (their previous
  // send, or the stored housing delivered on join): the base for the
  // three-way concurrent-edit merge. Broadcasts deliberately do NOT
  // advance the peer's base — their next snapshot may have been
  // composed before the broadcast was applied.
  housingBase: Map<string, RoomWorldHousing | null>;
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
// Shutdown drain state (round 38): SIGTERM used to saveRooms() + race the
// cloud flush + exit immediately — messages already received but still
// queued on a socket's chain (behind a cloud-checked join) were dropped
// unprocessed, new joins were still accepted during the flush window,
// and connected sockets got an abnormal 1006 drop instead of a 1001
// restart close the client can reconnect from at once.
let shuttingDown = false;
let inflightMessages = 0;
const inflightWaiters: (() => void)[] = [];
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
/** Hard RAM room cap. At the cap the oldest EMPTY persistent room is
 *  evicted from RAM (see ensureRoomSpace) instead of refusing every new
 *  room: persistent rooms otherwise only leave RAM after the 30-day
 *  retention, so filling the cap once (botnet / IPv6 rotation before
 *  round 38) locked out all new rooms for a month. */
const MAX_ROOMS = clamp(Math.floor(Number(process.env.VELOURA_MAX_ROOMS)) || 5000, 8, 5000);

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
let supaLogAt = Number.NEGATIVE_INFINITY; // monotonic throttle stamp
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
  if (monotonicNowMs() - supaLogAt > 60_000) {
    supaLogAt = monotonicNowMs();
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
  cloudFetchCache.set(code, { at: monotonicNowMs(), result });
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
    if (cached && monotonicNowMs() - cached.at < CLOUD_FETCH_CACHE_MS) return cached.result;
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
    if (!force && del.retryAt > monotonicNowMs()) continue;
    if (await deleteCloudRoom(code, del.epoch, del.version)) pendingCloudDeletes.delete(code);
    else {
      del.failures++;
      del.retryAt = monotonicNowMs() + Math.min(60_000, 5000 * 2 ** Math.min(del.failures, 4));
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
// Round-39: cap is security-tiered in life.ts (1,200..1,800); mirror it
// or a forged claim on a tier-4 SUV grants more than any legit quote.
const chopCapFor = (price: number) =>
  1050 + (price >= 100000 ? 5 : price >= 50000 ? 4 : price >= 25000 ? 3
    : price >= 10000 ? 2 : 1) * 150;
const maxPartnerDirty = (kind: string) =>
  Math.floor(Math.min(chopCapFor(THEFT_PRICES[kind] || 0),
    (THEFT_PRICES[kind] || 0) * 0.045) / 2);
/** Heist catalogue mirror (life.ts BANKS: payout/cooldown/escape points).
 *  The partner split is server-authoritative like chop partnerDirty
 *  (round 41): a client-originated §M|heist-split| relay would mint
 *  dirty money on the partner, so only the server emits it, after a
 *  claim that passes every gate in handleHeistClaim. The server has no
 *  heist sim, so the gates are plausibility + bounds, not proof: a
 *  recorded heist-start near the bank, a minimum run duration, the
 *  claimant near an escape point, share capped at half the bank
 *  payout, one split per attemptId, and the bank cooldown per room.
 *  GAME WIRING STILL NEEDED (Game.ts, next round): credit dirty on
 *  §M|heist-split|bank|share|attempt|server (exactly once per attempt)
 *  AND deduct the same share on §M|heist-split-ack|...|server — the
 *  runner currently keeps the full payout, so crediting the partner
 *  without the deduction would mint +50%. Until then both notices are
 *  inert in the shipped client (unknown §M event). */
const HEIST_BANKS: Record<string, {
  name: string; x: number; z: number; payout: number; cooldownSec: number;
  escape: { x: number; z: number }[];
}> = {
  'bank-anh-duong': { name: 'Ngân hàng Ánh Dương', x: 34, z: 12, payout: 4800,
    cooldownSec: 3300, escape: [{ x: 62, z: 40 }, { x: 92, z: 58 }, { x: 48, z: 44 }] },
  'bank-vinh-an': { name: 'Quỹ tín dụng Vĩnh An', x: -185, z: 30, payout: 3600,
    cooldownSec: 3000, escape: [{ x: -196, z: 66 }, { x: -188, z: 52 }, { x: -170, z: 48 }] },
  'bank-cang': { name: 'Ngân hàng Cảng Đông Thành', x: 225, z: -85, payout: 6800,
    cooldownSec: 3900, escape: [{ x: 205, z: -52 }, { x: 150, z: -20 }, { x: 92, z: 58 }] },
};
const HEIST_BANK_BY_NAME = new Map(
  Object.entries(HEIST_BANKS).map(([id, b]) => [b.name, id]));
/** Minimum plausible heist duration (8 stages incl. clothing-shop seq
 *  and vehicle escape). Env override exists for tests, like MAX_ROOMS. */
const HEIST_MIN_MS = clamp(
  process.env.VELOURA_HEIST_MIN_MS !== undefined
    && Number.isFinite(Number(process.env.VELOURA_HEIST_MIN_MS))
    ? Math.floor(Number(process.env.VELOURA_HEIST_MIN_MS)) : 90_000,
  0, 900_000);
/** Legacy-ack retirement window (round 55): a queued split/revoke
 *  delivered in >=2 distinct sessions, with the latest session still
 *  connected this long after delivery and no ack, is retired as
 *  applied. A current client acks within milliseconds of crediting;
 *  a pre-r52 client never acks at all, so without retirement its
 *  queue filled to 32 and every later split was rejected queue-full
 *  forever. The 2-session rule keeps the r52 crash window: dropping
 *  right after the first delivery still redelivers on rejoin.
 *  Env override exists for tests, like HEIST_MIN_MS. */
const ACK_RETIRE_MS = clamp(
  process.env.VELOURA_ACK_RETIRE_MS !== undefined
    && Number.isFinite(Number(process.env.VELOURA_ACK_RETIRE_MS))
    ? Math.floor(Number(process.env.VELOURA_ACK_RETIRE_MS)) : 20_000,
  50, 3_600_000);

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
/** First-claim condition: the legit client rolls 84–97, so a claim below
 *  84 is not a lockpick result — it is a modified client wrecking the
 *  vehicle's health/condition (verified: condition 5 on a healthy car
 *  set health 90 -> 5). A vehicle already damaged below 84 keeps its
 *  actual health as both floor and ceiling. Restored/recorded condition
 *  may legitimately be 5 after crashes, so this floor applies only to
 *  the claim itself, never to theftCondition above. */
const theftClaimCondition = (claimed: unknown, ceiling = 97) => {
  const cap = Math.min(97, ceiling);
  return clamp(isFiniteNumber(claimed) ? Math.round(claimed) : 88,
    Math.min(84, cap), cap);
};
/** Chop payout ceiling from server-held kind/heat/condition (mirrors
 *  life.ts chopQuote, wanted/repeat unknown server-side = 0, so this is
 *  the best legit quote). Cap applies BEFORE the multipliers exactly as
 *  in chopQuote: capping after them would let a damaged/hot cap-class
 *  car claim up to the full 1,800 the client would never quote. */
function serverChopCap(v: VehicleState): number {
  const price = THEFT_PRICES[v.kind] || 0;
  const conditionMul = .35 + .65 * (clamp(v.condition ?? 88, 0, 100) / 100);
  const heatMul = 1 - Math.min(.38, Math.max(0, (v.heat || 1) - 1) * .07);
  return Math.round(Math.min(chopCapFor(price), price * .045) * conditionMul * heatMul);
}
/** Terrain height, mirroring city.ts groundHeight (pass peaks ~14.2 m,
 *  flat city 0). Round 24 used it as the foot ground-band ceiling base;
 *  round 26 also floors foot/vehicle Y at it: veh-7 parks on the pass
 *  (terrain ~11.9 m) but spawned/revived/theft-spawned at y=0, so the
 *  r22 seat dy gate rejected every legit claim beside it, and a
 *  modified client could bury itself/its car under the pass. No legit
 *  surface is below terrain (surfaceHeight only adds decks above
 *  groundHeight; swim floor 0.05 and boat bobbing sit above 0). */
function terrainY(x: number, z: number): number {
  const qx = (x + 35) / 150, qz = (z + 225) / 130;
  if (qx * qx + qz * qz > 25) return 0;
  const pass = Math.exp(-(((x + 35) / 95) ** 2 + ((z + 225) / 80) ** 2));
  const hill = Math.sin(x * .018) * Math.cos(z * .015) * 1.2
    * Math.exp(-(qx * qx + qz * qz));
  return pass * 13 + hill;
}
/** Vehicle pos from an untrusted/stale record, floored at the terrain. */
const flooredVehiclePos = (pos: { x: number; y: number; z: number }) =>
  ({ ...pos, y: Math.max(pos.y, terrainY(pos.x, pos.z)) });
/** Player pos from a record: ground-band Y clamped into the band
 *  (terrain-0.75 .. terrain+5); instance-band Y left to handleInput. */
const restoredPlayerPos = (pos: { x: number; y: number; z: number }) =>
  pos.y >= 40 ? { ...pos }
    : { ...pos, y: clamp(pos.y, terrainY(pos.x, pos.z) - 0.75,
        terrainY(pos.x, pos.z) + 5) };
function vehicles(): VehicleState[] {
  return CANONICAL_VEHICLES.map((s, i) => ({
    id: 'veh-' + i, kind: s.k, pos: { x: s.x, y: terrainY(s.x, s.z), z: s.z }, yaw: i * .7, speed: 0, steer: 0,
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
    v.kind = spot.k; v.pos = { x: spot.x, y: terrainY(spot.x, spot.z), z: spot.z }; v.yaw = i * .7;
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
  let code = chosenCode && isRoomCode(chosenCode) ? normalizeRoomCode(chosenCode) : makeRoomCode();
  while (rooms.has(code)) code = makeRoomCode();
  const room: Room = {
    code, name: sanitizeDisplayName(name, 36, 'Căn cứ Ánh Dương'), locked: false,
    players: new Map(), clients: new Map(), disconnectedAt: new Map(),
    vehicles: vehicles(), mission: mission(), created: monotonicNowMs(), // in-process age only (non-persistent expiry)
    world: { time: 17.35, weather: 'nắng nhẹ', npcSeed: Math.floor(Math.random() * 1e9) },
    // First rotation pick waits ~200 s, same as solo's weatherTimer:
    // with hold 0 the mean-280 s Poisson pick could flip weather
    // seconds after creation/restore, churning room version + disk
    // snapshot for a clock-only change nobody made.
    weatherHoldUntil: monotonicNowMs() + 200_000,
    interactions: new Map(), events: [], progress: new Map(),
    bothReadyNotified: false, pendingRevokes: new Map(), pendingChopSplits: new Map(), chopAt: new Map(),
    heistStarts: new Map(), heistSplitAt: new Map(), housingBase: new Map(),
    persistent, epoch: epoch || randomBytes(12).toString('base64url'),
    version: 0, updatedAt: Date.now(),
    tokenHashes: new Map(), leftPlayers: new Set(),
    restoredAt: 0, dirtySinceRestore: false, foundingHostId: '',
    lastSavedPayload: '', worldSnapshot: null,
    cloudDirty: false, cloudForce: false, cloudSaving: false, cloudVersion: 0,
    cloudLastPayload: '', cloudLastSavedAt: Number.NEGATIVE_INFINITY, cloudRetryAt: 0, cloudFailures: 0,
    cloudBlocked: '',
  };
  rooms.set(code, room);
  return room;
}

/** Shared-state record for disk + client backup (personal client saves are
 *  never part of this and never overwritten by a restore). */
function roomRecord(room: Room): RoomRestoreData {
  // Queued partner splits persist with the record (round 47): RAM-only
  // queues vanished on restart while the attempt-dedupe progress key
  // survived, so the deducted runner could not re-claim and the partner
  // was never paid. Founding seat likewise: the live host flag moves
  // on promotion and must not re-found the room after a restart.
  const pendingSplits = [...room.pendingChopSplits.entries()]
    .flatMap(([to, list]) => list.map(q => ({ to, message: q.message, at: q.at })));
  // Queued housing revokes persist too (round 52): RAM-only queues lost
  // the revoke on restart inside the 30-minute guest-pass window.
  const pendingRevokes = [...room.pendingRevokes.entries()]
    .flatMap(([to, list]) => list
      .filter(r => Date.now() - r.at <= 30 * 60_000)
      .map(r => ({ to, from: r.from, homeIndex: r.homeIndex, at: r.at })));
  return {
    v: ROOM_BACKUP_VERSION, code: room.code, epoch: room.epoch,
    version: room.version, savedAt: room.updatedAt,
    ...(room.foundingHostId ? { foundingHostId: room.foundingHostId } : {}),
    ...(pendingSplits.length ? { pendingSplits } : {}),
    ...(pendingRevokes.length ? { pendingRevokes } : {}),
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

/** Union persisted pending splits into the live queue (dedupe by
 *  seat+message, seats must exist so an orphan queue cannot block room
 *  eviction forever). Existing RAM entries are undelivered by
 *  construction — delivery deletes them — so union cannot re-pay. */
function mergePendingSplits(room: Room, splits: RoomRestoreData['pendingSplits']) {
  for (const s of splits ?? []) {
    if (!room.players.has(s.to)) continue;
    const list = room.pendingChopSplits.get(s.to) || [];
    // Cap keeps the entries already queued (round 52): slice(-32)
    // silently dropped the oldest unpaid split to admit a newer one.
    if (!list.some(q => q.message === s.message) && list.length < 32)
      list.push({ message: s.message, at: s.at });
    room.pendingChopSplits.set(s.to, list);
  }
}

/** Union persisted housing revokes into the live queue (round 52),
 *  dedupe per home keeping the latest stamp, expired entries dropped. */
function mergePendingRevokes(room: Room, revokes: RoomRestoreData['pendingRevokes']) {
  for (const r of revokes ?? []) {
    if (!room.players.has(r.to) || Date.now() - r.at > 30 * 60_000) continue;
    const list = (room.pendingRevokes.get(r.to) || [])
      .filter(x => x.homeIndex !== r.homeIndex && Date.now() - x.at <= 30 * 60_000);
    list.push({ from: r.from, homeIndex: r.homeIndex, at: r.at });
    room.pendingRevokes.set(r.to, list.slice(-8));
  }
}

/** Recreate a room (same code) from a sanitized backup: server disk on
 *  boot, or a client's localStorage backup after the server lost the room.
 *  Whoever enters first (host or guest) restores; the other joins after. */
function restoreRoom(data: RoomRestoreData): Room {
  const room = makeRoom(data.roomName, data.code, true, data.epoch);
  applyRestore(room, data);
  room.restoredAt = monotonicNowMs();
  room.dirtySinceRestore = false;
  return room;
}

function applyRestore(room: Room, data: RoomRestoreData) {
  const wasFresh = !room.foundingHostId;
  // A room already in RAM may hold progress the incoming record predates
  // (key recorded after the cloud row was written, version not yet
  // bumped): wholesale replacement erased dedupe/cooldown keys and
  // mission completion, so a duplicate reward / repeat chop reopened
  // (round 50). Progress and completion are union-monotonic like in
  // applyMergedRecord; the mission stage only advances and its reward
  // is the known room's, never the record's. A fresh restoreRoom has
  // none of this state, so backup-trusted restore is unchanged.
  const hadState = room.players.size > 0 || room.progress.size > 0 || room.version > 0;
  const prevMission = room.mission;
  const prevProgress = room.progress;
  room.housingBase.clear(); // stored housing may move under old bases
  room.name = data.roomName;
  room.locked = data.locked;
  room.mission = { ...data.mission, target: { ...data.mission.target },
    completed: mergeMissionCompleted(data.mission.id, data.mission.completed, prevMission.completed) };
  if (hadState && prevMission.id === data.mission.id) {
    room.mission.reward = prevMission.reward;
    if (prevMission.stage > data.mission.stage) {
      room.mission.stage = prevMission.stage;
      room.mission.objective = prevMission.objective;
      room.mission.target = { ...prevMission.target };
      room.mission.progress = prevMission.progress;
    }
  }
  if (data.vehicles.length) {
    // Keep the canonical fleet; overlay saved position/color/health by id.
    for (const saved of data.vehicles) {
      const v = room.vehicles.find(x => x.id === saved.id);
      // Terrain floor (round 26): a pre-fix/forged record with y=0 on
      // the pass restores buried and unseatable (seat dy gate).
      if (v) { v.pos = flooredVehiclePos(saved.pos); v.yaw = saved.yaw; v.color = saved.color; v.health = saved.health; v.speed = 0; v.steer = 0; v.driver = null; v.passenger = null;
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
        room.vehicles.push({ ...saved, pos: flooredVehiclePos(saved.pos), speed: 0, steer: 0,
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
  // Union the RAM-only keys back in (newer stamp wins per key), capped
  // with reserved cooldown records kept (see capProgressEntries).
  for (const [key, p] of prevProgress) {
    const cur = room.progress.get(key);
    if (!cur || p.at > cur.at) room.progress.set(key, p);
  }
  if (room.progress.size > MAX_PROGRESS_KEYS) {
    const capped = capProgressEntries(
      [...room.progress.entries()].map(([key, p]) => ({ key, ...p })), MAX_PROGRESS_KEYS);
    room.progress = new Map(capped.map(p => [p.key, { by: p.by, at: p.at }]));
  }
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
      pos: restoredPlayerPos(saved.pos), yaw: saved.yaw, speed: 0, anim: 'idle',
      vehicleId: null, seat: 0, seq: 0,
      money: existing ? Math.max(existing.money, saved.money) : saved.money,
      xp: existing ? Math.max(existing.xp, saved.xp) : saved.xp,
      level: existing ? Math.max(existing.level, saved.level) : saved.level,
    });
    if (!existing || !room.tokenHashes.has(saved.id))
      room.tokenHashes.set(saved.id, saved.tokenHash);
    if (saved.left) room.leftPlayers.add(saved.id); else room.leftPlayers.delete(saved.id);
  }
  // Fresh restore: the persisted founding seat wins over the record's
  // (possibly promoted) host flag (round 47); pre-r47 records without
  // foundingHostId fall back to the host flag as before. An existing
  // founding seat is never rewritten by a backup.
  if (wasFresh && data.foundingHostId && room.players.has(data.foundingHostId))
    room.foundingHostId = data.foundingHostId;
  else if (!room.foundingHostId)
    room.foundingHostId = data.players.find(p => p.host)?.id ?? data.players[0]?.id ?? '';
  mergePendingSplits(room, data.pendingSplits);
  mergePendingRevokes(room, data.pendingRevokes);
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
 *  still carries the current time whenever a real change saves.
 *  worldSnapshot.savedAt is excluded for the same reason (round 50):
 *  the room-snapshot handler stamps receipt time on every periodic
 *  re-send, so an unchanged snapshot still bumped the version and
 *  queued a disk/cloud write at the next 5s save cycle. Its content
 *  (incl. world time/weather inside it) still counts. */
function recordPayloadKey(record: RoomRestoreData): string {
  return JSON.stringify({
    ...record, version: 0, savedAt: 0,
    world: { ...record.world, time: 0 },
    ...(record.worldSnapshot
      ? { worldSnapshot: { ...record.worldSnapshot, savedAt: 0 } } : {}),
  });
}

let saveTmpSeq = 0;
/** Atomic 0600 write via a unique O_EXCL tmp + fsync + rename. The old
 *  fixed `rooms.json.tmp` path was a trap: a pre-planted symlink there
 *  was written THROUGH (the snapshot, seat token hashes included, landed
 *  in the symlink target and rooms.json itself became that symlink),
 *  a pre-existing 0644 tmp silently made rooms.json world-readable
 *  (writeFileSync's mode only applies at creation), and two processes
 *  sharing one DATA_FILE truncated/wrote the same tmp into a torn file
 *  that then renamed over the good snapshot. Unique names also mean a
 *  disk-full partial write is unlinked instead of left as the .tmp
 *  fallback; loadRooms still scans `rooms.json.tmp-*` for the crash-
 *  between-write-and-rename copy. Cross-process room state itself is
 *  still last-rename-wins (single-instance deployment), but the file
 *  on disk is always one whole generation, never a torn mix. */
function writeFileAtomic0600(target: string, body: string) {
  const tmp = `${target}.tmp-${process.pid}-${saveTmpSeq++}-${randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, body);
    fsyncSync(fd);
    closeSync(fd); fd = null;
    renameSync(tmp, target);
  } catch (err) {
    if (fd !== null) { try { closeSync(fd); } catch { /* already closed */ } }
    try { unlinkSync(tmp); } catch { /* never created / already renamed */ }
    throw err;
  }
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
    // 0600: the snapshot carries every room's seat token hashes; the
    // default umask left it group/world-readable on shared hosts.
    const body = JSON.stringify({ v: ROOM_BACKUP_VERSION, savedAt: now, rooms: records });
    writeFileAtomic0600(DATA_FILE, body);
    lastDiskKey = diskKey;
    // Keep a same-generation .bak: atomic rename protects against torn
    // writes, but a later corrupt/truncated DATA_FILE (disk fault, bad
    // manual edit) used to lose every room on restart even though the
    // previous write was fine. loadRooms falls back to .bak/tmp copies.
    // Same atomic path as main: a crash mid-copy straight onto .bak
    // left a torn backup, so a later corrupt main had no good copy.
    try { writeFileAtomic0600(DATA_FILE + '.bak', body); }
    catch { /* bonus copy */ }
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
    room.housingBase.clear(); // stored housing may move under old bases
    room.worldSnapshot = mergeRoomWorldSnapshot(
      room.worldSnapshot, { ...merged.worldSnapshot, roomCode: room.code },
      { allowHousing: !room.worldSnapshot
        || merged.worldSnapshot.savedAt >= room.worldSnapshot.savedAt }).snapshot;
  }
  if (merged.mission.stage > room.mission.stage) {
    room.mission = { ...merged.mission, target: { ...merged.mission.target },
      completed: mergeMissionCompleted(merged.mission.id, merged.mission.completed, room.mission.completed) };
  } else {
    room.mission.completed = mergeMissionCompleted(room.mission.id, merged.mission.completed, room.mission.completed);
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
        live.pos = flooredVehiclePos(saved.pos); live.yaw = saved.yaw; live.color = saved.color;
        live.health = saved.health; live.speed = 0; live.steer = 0;
        live.stolen = saved.stolen; live.stolenBy = saved.stolenBy; live.sourceId = saved.sourceId;
        live.heat = saved.heat ? clamp(Math.round(saved.heat), 1, 5) : undefined;
        live.condition = saved.condition ? theftCondition(saved.condition) : undefined;
        live.soldUntil = saved.soldUntil;
      } else if (saved.stolen && /^stolen-traffic-\d{1,3}$/.test(saved.id)
          && TRAFFIC_THEFT_KINDS.has(saved.kind)
          && saved.sourceId === saved.id.slice('stolen-'.length)
          && room.vehicles.length < 16) {
        room.vehicles.push({ ...saved, pos: flooredVehiclePos(saved.pos), speed: 0, steer: 0,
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
        connected: false, host: false, pos: restoredPlayerPos(saved.pos), yaw: saved.yaw,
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
        live.pos = restoredPlayerPos(saved.pos); live.yaw = saved.yaw;
        live.appearance = { ...saved.appearance };
        if (saved.left) room.leftPlayers.add(saved.id); else room.leftPlayers.delete(saved.id);
      }
    }
  }
  if (!room.foundingHostId && merged.foundingHostId
    && room.players.has(merged.foundingHostId))
    room.foundingHostId = merged.foundingHostId;
  mergePendingSplits(room, merged.pendingSplits);
  mergePendingRevokes(room, merged.pendingRevokes);
  room.version = Math.max(room.version, merged.version);
  room.updatedAt = Date.now();
  room.lastSavedPayload = '';
}

/** Equal-version divergent records (round 55): two copies written
 *  from the same base version (cloud row vs client backup, or a
 *  second instance) can each carry progress the other lacks, but
 *  the join gate only applied strictly-newer candidates, so the
 *  equal copy's progress keys / mission completions / queued
 *  splits were silently dropped. Union only the monotonic parts —
 *  progress, completions, pending queues, shared world snapshot —
 *  never name/lock/vehicles/seats, which a stale equal copy must
 *  not regress. Returns true when anything changed. */
function applyEqualVersionUnion(room: Room, candidate: RoomRestoreData): boolean {
  let changed = false;
  for (const p of candidate.progress) {
    const cur = room.progress.get(p.key);
    if (!cur || p.at > cur.at) changed = true;
    recordProgressKey(room.progress, p.key, p.by, p.at, MAX_PROGRESS_KEYS);
  }
  if (changed) (room as any).progressDirty = true;
  const completed = mergeMissionCompleted(room.mission.id,
    candidate.mission.completed, room.mission.completed);
  // Content compare, not length: at a full cap the real id can swap in
  // for a junk id at the same length (round 63).
  if (completed.length !== room.mission.completed.length
    || completed.some(id => !room.mission.completed.includes(id))) {
    room.mission.completed = completed;
    changed = true;
  }
  const queueSize = () =>
    [...room.pendingChopSplits.values()].reduce((n, l) => n + l.length, 0)
    + [...room.pendingRevokes.values()].reduce((n, l) => n + l.length, 0);
  const beforeQueues = queueSize();
  mergePendingSplits(room, candidate.pendingSplits);
  mergePendingRevokes(room, candidate.pendingRevokes);
  if (queueSize() !== beforeQueues) changed = true;
  if (candidate.worldSnapshot) {
    const beforeKey = room.worldSnapshot
      ? roomWorldSnapshotKey(room.worldSnapshot) : '';
    const merged = mergeRoomWorldSnapshot(
      room.worldSnapshot, { ...candidate.worldSnapshot, roomCode: room.code },
      { allowHousing: !room.worldSnapshot
        || candidate.worldSnapshot.savedAt >= room.worldSnapshot.savedAt }).snapshot;
    if (roomWorldSnapshotKey(merged) !== beforeKey) {
      room.worldSnapshot = merged;
      room.housingBase.clear();
      changed = true;
    }
  }
  if (changed) { room.updatedAt = Date.now(); room.lastSavedPayload = ''; }
  return changed;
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
 *    known membership — the round-11 eviction stays blocked.
 *  - allowVehicleSync: founding/record host presenter may sync vehicle
 *    pose/health/paint from a newer backup (round 8 legit merge);
 *    an admitted guest may not — candidate pos teleported cars to the
 *    chop shop (round 41). Kind and theft state stay known either way. */
function guardClientRestoreOverKnown(
  candidate: RoomRestoreData, known: RoomRestoreData, presenterHash: string,
  opts: { allowHostFields?: boolean; allowSeatReplacement?: boolean;
    allowVehicleSync?: boolean; maxVersion?: number } = {},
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
  // Only the founding-host restore-window / seat-replacement exceptions
  // (computed from server-known context) may move mission stage or theft
  // state. A merely-promoted guest host, or any admitted guest, presenting
  // a forged backup otherwise froze neither: verified round 3, a guest
  // backup set soldUntil +23h on the host's stolen car (hidden a day),
  // condition 60->97 and stolenBy to itself at the chop shop, and jumped
  // the co-op mission stage/target so the reward stage was one interact
  // away. Vehicle position/health/kind are known-authoritative too
  // (round 41): candidate pos still teleported an admitted guest's
  // target car — stolen or not — straight to the chop shop (verified),
  // and candidate health/kind rewrote the car itself. A legit newer
  // guest backup after a server loss reverts vehicle poses to the
  // known record; the founding-host exception keeps full sync.
  const trustedHostRestore = !!opts.allowHostFields || replacementApplied;
  const progressByKey = new Map<string, RoomRestoreData['progress'][number]>();
  // Known keys first (incl. chop:<id> cooldowns): a forged backup must
  // not evict them from the 512 cap with invented keys.
  for (const p of known.progress)
    if (!progressByKey.has(p.key)) progressByKey.set(p.key, p);
  for (const p of candidate.progress) {
    if (progressByKey.has(p.key)) continue;
    // chop:<id> is a server-reserved cooldown key, not shared progress:
    // a backup carrying chop:<partner> with at = now+23h (the sanitizer
    // allows a day of clock skew) blocked the partner's chop sales for
    // a day. Only the presenter's own cooldown may ride their backup,
    // and candidate timestamps never come from the future.
    if (p.key.startsWith('chop:') && p.key !== 'chop:' + (presenter?.id ?? '')) continue;
    // Heist split dedupe/cooldown keys are server-reserved too: a
    // candidate copy could block the partner's split for a bank
    // cooldown (at=now) or pre-claim an attempt id. Known keys above
    // already carry the real records.
    if (p.key.startsWith('heist-split:') || p.key.startsWith('heist-bank:')) continue;
    progressByKey.set(p.key, { ...p, at: Math.min(p.at, Date.now()) });
  }
  const knownVehicles = new Map(known.vehicles.map(v => [v.id, v]));
  const vehicles = candidate.vehicles.flatMap(v => {
    const kv = knownVehicles.get(v.id);
    if (!kv) return []; // no new/dynamic vehicle identities via backup
    if (trustedHostRestore) return [v];
    // Kind and theft state are known-authoritative for everyone: a
    // backup cannot make a vehicle stolen/sold/impounded, un-steal it,
    // or rewrite who stole it / heat / chop condition / kind. Pose,
    // health and paint sync only for the founding/record host
    // (allowVehicleSync); an admitted guest's candidate pos teleported
    // cars straight to the chop shop (round 41).
    if (opts.allowVehicleSync) return [{
      ...kv, pos: { ...v.pos }, yaw: v.yaw, health: v.health,
      color: v.color, plate: v.plate,
    }];
    return [{ ...kv, pos: { ...kv.pos } }];
  });
  if (!trustedHostRestore) {
    // Omitting a known vehicle from the backup must not delete it either:
    // applyRestore drops dynamic stolen vehicles absent from the record,
    // so a forged omission silently impounded the partner's hot car.
    const candidateIds = new Set(candidate.vehicles.map(v => v.id));
    for (const kv of known.vehicles)
      if (!candidateIds.has(kv.id)) vehicles.push({ ...kv, pos: { ...kv.pos } });
  }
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
  const guarded: RoomRestoreData = {
    ...candidate,
    // Founding seat + queued partner splits are server-known state
    // (round 47): a candidate claiming foundingHostId=self would crown
    // itself for the next restore, and a candidate pendingSplits entry
    // is a forged payment notice delivered on the partner's join.
    // Client backups never legitimately carry pending splits (not in
    // snapshots); the known record's queue is the only real one.
    foundingHostId: known.foundingHostId,
    pendingSplits: known.pendingSplits?.map(s => ({ ...s })),
    pendingRevokes: known.pendingRevokes?.map(r => ({ ...r })),
    // A forged version/savedAt must not lock out every later legit backup:
    // +1 is enough to apply this merge (the next legit backup, however
    // many saves ahead it really is, still compares newer). The old +1000
    // cap let repeated forged joins inflate the version by 1000 each time
    // until every real backup looked stale. Callers may raise the cap to
    // a server-trusted cloud version already folded into the candidate.
    // The founding-host exceptions keep the backup's real version: the
    // room must not end up older than the newer copy it just adopted, or
    // that same copy (and the cloud CAS) would win/lose against itself.
    version: trustedHostRestore ? candidate.version
      : Math.min(candidate.version, opts.maxVersion ?? known.version + 1),
    savedAt: Math.min(candidate.savedAt, Date.now()),
    ...(hostFieldsAllowed ? {} : {
      roomName: known.roomName, locked: known.locked, world: { ...known.world },
    }),
    mission: {
      // Stage/objective/target are known-authoritative (see above); only
      // completion unions, so a backup that really finished the mission
      // still credits it (money cap above) without skipping stages.
      ...(trustedHostRestore ? candidate.mission : known.mission),
      target: { ...(trustedHostRestore ? candidate.mission : known.mission).target },
      reward: known.mission.reward,
      completed: mergeMissionCompleted(known.mission.id,
        candidate.mission.completed, known.mission.completed),
    },
    vehicles,
    // Cap keeps reserved cooldown records + the NEWEST keys (known-first
    // insertion + slice dropped fresh progress at a full cap; plain
    // newest-first dropped old chop/heist-bank records — round 44).
    progress: capProgressEntries([...progressByKey.values()], MAX_PROGRESS_KEYS),
    players,
    ...(worldSnapshot ? { worldSnapshot } : {}),
  };
  if (!guarded.foundingHostId) delete guarded.foundingHostId;
  if (!guarded.pendingSplits?.length) delete guarded.pendingSplits;
  if (!guarded.pendingRevokes?.length) delete guarded.pendingRevokes;
  return guarded;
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
      room.cloudLastSavedAt = monotonicNowMs();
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
      room.cloudRetryAt = monotonicNowMs() + Math.min(60_000, 5000 * 2 ** Math.min(room.cloudFailures, 4));
    }
  } catch (err) {
    // Any unexpected failure (serialization, merge) retries with backoff;
    // an unhandled rejection here would exit the whole game server.
    room.cloudFailures++;
    room.cloudRetryAt = monotonicNowMs() + Math.min(60_000, 5000 * 2 ** Math.min(room.cloudFailures, 4));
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
    const now = monotonicNowMs();
    const due = [...rooms.values()].filter(room =>
      room.persistent && room.cloudDirty && !room.cloudBlocked && !room.cloudSaving
      && (forceAll || room.cloudRetryAt <= now)
      && (forceAll || room.cloudForce || now - room.cloudLastSavedAt >= supa.saveMinIntervalMs));
    if (forceAll) {
      // Shutdown has no next 1s tick: the 50-per-pass pacing slice below
      // silently dropped every dirty room past the 50th (verified: 55
      // dirty rooms, SIGTERM, only 50 reached Supabase). Save them all,
      // in small parallel batches so real RTTs still fit the bounded
      // shutdown window; per-room cloudSaving guards keep each room's
      // CAS single-flight.
      for (let i = 0; i < due.length; i += 8)
        await Promise.all(due.slice(i, i + 8).map(room => saveCloudRoom(room)));
    } else {
      for (const room of due.slice(0, 50)) await saveCloudRoom(room);
    }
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
  // generation, then a tmp left by a crash between write and rename
  // (a torn tmp simply fails to parse and is skipped). Unique-tmp
  // writes (writeFileAtomic0600) leave `rooms.json.tmp-<pid>-…`
  // orphans, so scan for the newest few alongside the legacy .tmp.
  const candidates = [DATA_FILE, DATA_FILE + '.bak', DATA_FILE + '.tmp'];
  try {
    const prefix = basename(DATA_FILE) + '.tmp-';
    const orphans = readdirSync(dirname(DATA_FILE))
      .filter(name => name.startsWith(prefix))
      .map(name => join(dirname(DATA_FILE), name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
      .slice(0, 3);
    candidates.push(...orphans);
  } catch { /* data dir may not exist yet */ }
  let parsed: any = null;
  let source = '';
  for (const candidate of candidates) {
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
    for (const raw of list.slice(0, Math.min(MAX_PERSISTED_ROOMS, MAX_ROOMS))) { // saved newest-first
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
  const hideActive = !!hs && monotonicNowMs() < hs.until && forPlayerId === hs.seeker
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
    ...(includeProgress ? { progressKeys: [...room.progress.keys()],
      // Real cooldown stamps for the client backup (round 50): key
      // names alone made the backup guess, restarting or hiding the
      // chop/heist-bank cooldown across a restore.
      reservedProgressStamps: [...room.progress.entries()]
        .filter(([key]) => key.startsWith('chop:') || key.startsWith('heist-bank:'))
        .map(([key, p]) => ({ key, at: p.at }))
        .sort((x, y) => y.at - x.at).slice(0, 64) } : {}),
    ...(room.foundingHostId ? { foundingHostId: room.foundingHostId } : {}),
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
  if (!hs || monotonicNowMs() >= hs.until || forPlayerId !== hs.seeker) return snap;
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
  room.heistStarts.delete(playerId);
  room.housingBase.delete(playerId);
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
  const name = sanitizeDisplayName(rawName, 24, 'Người chơi');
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
  // Rate budgets belong to the seat, not the socket: a resumed/taken-over
  // session inherits the previous client record's windows, or rejoining
  // (same socket, or a fresh one with the seat token) minted a fresh
  // signal/housing/interact/msg budget and room-snapshot throttle inside
  // the same window — verified round 8: 90 signals relayed, 91st blocked,
  // rejoin, 10 more relayed, repeatable up to the join cap. Stale windows
  // from a long-ago disconnect auto-reset on their next check, so a legit
  // next-day reconnect is unaffected. A brand-new seat starts fresh.
  const client: Client = {
    // All window/throttle/credit stamps are monotonic (round 38): a
    // wall-clock step back left window starts in the future and the
    // budget never reset. last*NoticeAt start at -Infinity ("never"),
    // not 0 — monotonic time near boot is small, so 0 read as "just
    // notified" and suppressed the first notice/throttle pass.
    ws, playerId: player.id, code: room.code, token, lastSeen: monotonicNowMs(),
    joinedAt: monotonicNowMs(), lastMoveAt: previous?.lastMoveAt ?? 0,
    msgWindowStart: previous?.msgWindowStart ?? monotonicNowMs(), msgCount: previous?.msgCount ?? 0,
    interactWindowStart: previous?.interactWindowStart ?? monotonicNowMs(),
    interactCount: previous?.interactCount ?? 0,
    housingWindowStart: previous?.housingWindowStart ?? monotonicNowMs(),
    housingCount: previous?.housingCount ?? 0,
    signalWindowStart: previous?.signalWindowStart ?? monotonicNowMs(),
    signalCount: previous?.signalCount ?? 0, signalBytes: previous?.signalBytes ?? 0,
    lastSignalNoticeAt: previous?.lastSignalNoticeAt ?? Number.NEGATIVE_INFINITY,
    lastLockAt: previous?.lastLockAt ?? Number.NEGATIVE_INFINITY,
    lastAppearanceSaveAt: previous?.lastAppearanceSaveAt ?? Number.NEGATIVE_INFINITY,
    moveCredit: previous?.moveCredit ?? CREDIT_CAP_FOOT,
    creditAt: previous?.creditAt ?? monotonicNowMs(),
    vehicleYCredit: previous?.vehicleYCredit ?? VEHICLE_Y_BURST,
    vehicleYAt: previous?.vehicleYAt ?? monotonicNowMs(),
    footYCredit: previous?.footYCredit ?? FOOT_Y_BURST,
    footYAt: previous?.footYAt ?? monotonicNowMs(),
    lastSeatNoticeAt: previous?.lastSeatNoticeAt ?? Number.NEGATIVE_INFINITY,
    lastHousingNoticeAt: previous?.lastHousingNoticeAt ?? Number.NEGATIVE_INFINITY,
    lastRoomSnapshotAt: previous?.lastRoomSnapshotAt ?? Number.NEGATIVE_INFINITY, needsProgress: false,
  };
  room.clients.set(player.id, client);
  if (previous && previous.ws !== ws && previous.ws.readyState !== WebSocket.CLOSED) {
    // Close code 4001 = seat taken over by a newer socket (second tab /
    // device). A plain terminate read as a network drop, so the kicked
    // tab auto-reconnected and stole the seat back — two tabs warred
    // forever, each welcome resetting the backoff window. The client
    // treats 4001 as terminal (manual retry can still reclaim). The
    // delayed terminate bounds cleanup when the old peer is half-open
    // and never answers the close handshake.
    try { previous.ws.close(4001, 'seat-taken'); } catch { /* already gone */ }
    const stale = previous.ws;
    setTimeout(() => { try { stale.terminate(); } catch { /* already gone */ } }, 1000).unref?.();
  }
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
  // Housing three-way base (round 41): the stored housing just sent is
  // what this seat composes from until their own next send replaces it.
  room.housingBase.set(player.id, room.worldSnapshot?.housing
    ? JSON.parse(JSON.stringify(room.worldSnapshot.housing)) : null);
  // Housing revokes queued while this player was offline (30-min guest
  // pass window): deliver before they can act on the stale pass.
  // Ack-based retention (round 52): queued revokes/splits are NOT
  // deleted on send. A socket drop or client crash between this send
  // and Game applying + persisting the credit/revoke used to lose the
  // payment (dedupe keys still blocked any re-claim) or resurrect the
  // revoked guest pass. Entries retire on the recipient's ack
  // (split-ack / revoke-ack, sent by NetClient after the Game handler
  // ran) and are redelivered on the next join meanwhile — Game dedupes
  // heist splits per attempt and chop splits per soldVehicles marker,
  // and a repeated revoke is idempotent.
  const queuedRevokes = (room.pendingRevokes.get(player.id) || [])
    .filter(r => Date.now() - r.at <= 30 * 60_000);
  if (queuedRevokes.length) room.pendingRevokes.set(player.id, queuedRevokes);
  else room.pendingRevokes.delete(player.id);
  for (const r of queuedRevokes) {
    markDelivered(r, client);
    send(client, { type: 'housing', from: r.from, data: { kind: 'revoke', homeIndex: r.homeIndex } });
  }
  const queuedSplits = room.pendingChopSplits.get(player.id);
  if (queuedSplits?.length)
    for (const q of queuedSplits) {
      markDelivered(q, client);
      send(client, { type: 'notice', message: q.message });
    }
  if (promoted && promoted.id !== player.id) notice(room, `${promoted.name} trở thành chủ phòng.`);
  scheduleSave();
  queueCloudSave(room, true);
  return { client, resumed };
}

function advanceMission(room: Room, player: PlayerState): boolean {
  const m = room.mission;
  // Y gate (round 22): proximity was XZ-only, so the housing instance
  // (same XZ as the home, y 48-76) leaked through the floor — the
  // starter home phong-tro (-22,56) is 8 m in XZ from the stage-2 cafe
  // target (-22,48), inside bothNear(14): a partner sitting at home
  // counted as at the cafe and the delivery paid out. Targets are
  // ground level; jump/deck height is dy <= ~4.
  const nearTarget = (p: PlayerState, radius: number) =>
    Math.hypot(p.pos.x - m.target.x, p.pos.z - m.target.z) <= radius
    && Math.abs(p.pos.y - m.target.y) <= 4;
  if (!nearTarget(player, 7)) return false;
  const connected = [...room.players.values()].filter(p => p.connected);
  // Solo-first: người thứ hai là tùy chọn. Một mình trong phòng vẫn qua
  // được mọi stage (bothNear tính trên người ĐANG kết nối: 1 người thì
  // người đó tới nơi là đủ); khi đồng đội đang có mặt thì cả hai cùng phải
  // tới nơi như co-op thật. Đồng đội vào/ra giữa nhiệm vụ không khóa stage
  // và không mất tiến trình. Chỉ mode đối kháng (trốn tìm) mới bắt buộc
  // 2 người, và nó không chặn campaign/mission này.
  if (!connected.length) return false;
  const bothNear = (radius: number) =>
    connected.every(p => nearTarget(p, radius));
  if (m.stage === 0) {
    if (!bothNear(10)) return false;
    m.stage = 1; m.objective = 'Chuẩn bị một chiếc xe ở gần quảng trường để chở kiện hàng';
    m.target = { x: 8, y: 0, z: 34 }; m.progress = 33;
  } else if (m.stage === 1) {
    const vehicleReady = connected.some(p => {
      if (!p.vehicleId) return false;
      const v = room.vehicles.find(v => v.id === p.vehicleId);
      return !!v && Math.hypot(v.pos.x - m.target.x, v.pos.z - m.target.z) < 30
        && Math.abs(v.pos.y - m.target.y) <= 6;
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
// Vehicle Y authority (round 20): XZ credit alone left Y free — clamp was
// 0..80 (the housing-instance range), so a driver lifted a stationary
// vehicle to y=80 in one input and exited from the sky. No drivable
// surface is near that: pass ground peaks ~14.2 m, decks/quays ~1-4 m,
// boat bobbing ~0.3 m. Cap Y at 16 and rate-limit vertical movement with
// its own small token bucket (slope climb at speed is ~10 m/s vertical;
// curb/step-up snaps are <=0.5 m), charged 3D against movement credit.
const VEHICLE_MAX_Y = 16;
const VEHICLE_Y_RATE = 14; // m/s sustained vertical
const VEHICLE_Y_BURST = 1.2; // m banked for step-up snaps
// On-foot Y authority (round 24): vehicle Y was bucketed in r20 and
// proximity checks Y-gated in r22, but on-foot Y itself stayed free
// (clamp 0..80, XZ credit only) — claim y=60 anywhere, stream XZ
// across the city in the sky, drop at the destination. Two bands are
// legitimate: the ground band, terrain (pass peaks ~14.2 m, formula
// mirrors city.ts groundHeight) + deck/jump allowance (highest deck
// 3.69 m + jump 1.14 m), with upward movement bucket/slope-limited
// like vehicle Y; and the housing-instance band (y 40..80), which is
// only legitimate inside a home footprint (mirrors content.ts HOMES,
// like CHOP_SHOPS above) with XZ confined to that footprint. The
// mid band between them has no surface at all. Hovering at the very
// top of the ground band remains indistinguishable from standing on
// a deck without the client's surface registry — accepted, as XZ
// colliders were always client-side; sky flight and instance
// impersonation outside a home are what this closes.
const FOOT_DECK_ALLOWANCE = 5;
const FOOT_Y_RATE = 6; // m/s sustained climb (stairs at sprint ~7 m/s vertical, burst covers the flight)
const FOOT_Y_BURST = 1.4; // m banked for jump (1.14 m) / step-up snaps
const INSTANCE_MIN_Y = 40;
const HOME_FOOTPRINTS = [ // content.ts HOMES: x, z, w, d
  { x: -22, z: 56, w: 8, d: 7 }, { x: 34, z: -20, w: 11, d: 9 },
  { x: -205, z: 26, w: 10, d: 11 }, { x: -238, z: 158, w: 12, d: 10 },
  { x: 190, z: 102, w: 12, d: 10 }, { x: 210, z: 145, w: 15, d: 12 },
];
const homeAt = (x: number, z: number, margin: number) =>
  HOME_FOOTPRINTS.find(h => Math.abs(x - h.x) <= h.w / 2 + margin
    && Math.abs(z - h.z) <= h.d / 2 + margin);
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
  // A seq outside the plausible counter range must not be consumed:
  // seq=1e308 poisoned player.seq so every later legit input read as
  // stale and movement froze until rejoin; negative seq applied too.
  if (seq < 0 || seq > 2147483647) return;
  if (player.seq > 0 && seq <= player.seq) return; // stale/duplicate (loss + retry, reordered timers)
  player.seq = seq;
  const now = Date.now(); // wall: soldUntil/updatedAt (persisted)
  const mono = monotonicNowMs(); // durations: credit/Y buckets, swap window, notice throttle
  const wasVehicleId = player.vehicleId;
  const target = {
    x: clamp(msg.pos.x, -WORLD_LIMIT, WORLD_LIMIT),
    z: clamp(msg.pos.z, -WORLD_LIMIT, WORLD_LIMIT),
  };
  // Speed class from the seat held BEFORE this input: a seat claim must not
  // refill at vehicle rate/cap, or claiming from 30m away would look
  // movement-plausible. Once seated, following inputs refill at vehicle rate.
  const maxSpeed = player.vehicleId ? VEHICLE_MAX_SPEED : FOOT_MAX_SPEED;
  refillCredit(client, maxSpeed, mono);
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
      // Y gate (round 22): XZ-only proximity let a player inside the
      // housing instance (y 48-76 over the street) or claiming y=80
      // seat themselves and anchor down to the car — entering through
      // the floor. Client entry is <=4.6 m 3D; server-pos Y lag on a
      // slope/deck is a few metres, so dy <= 8 keeps legit claims
      // (incl. the theft-ack claim) while the instance band is >=40.
      const nearVehicle = Math.abs(player.pos.y - v.pos.y) <= 8
        && (Math.hypot(player.pos.x - v.pos.x, player.pos.z - v.pos.z) <= 12
          || (inputPlausible && Math.hypot(target.x - v.pos.x, target.z - v.pos.z) <= 12));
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
          if (intent && intent.vehicleId === v.id && intent.playerId === occupant && intent.until > mono) {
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
            room.swapIntent = { vehicleId: v.id, playerId: player.id, until: mono + 10000 };
            if (mono - client.lastSeatNoticeAt > 2000) {
              client.lastSeatNoticeAt = mono;
              send(client, { type: 'notice', message: 'Đã gửi yêu cầu đổi ghế. Đợi đồng đội cùng bấm R để đổi người lái.' });
            }
          }
        } else {
          // Seat conflict: first claim wins, loser is not attached to the vehicle.
          if (player.vehicleId === v.id) player.vehicleId = null;
          if (mono - client.lastSeatNoticeAt > 2000) {
            client.lastSeatNoticeAt = mono;
            const held = !room.players.get(occupant)?.connected;
            send(client, { type: 'notice', message: held
              ? 'Ghế này đang được giữ cho đồng đội mất kết nối quay lại.'
              : 'Ghế này vừa có người ngồi. Hãy chọn ghế còn lại.' });
          }
        }
      } else if (!alreadySeatedHere && !nearVehicle) {
        if (mono - client.lastSeatNoticeAt > 2000) {
          client.lastSeatNoticeAt = mono;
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
          // Vertical step is bucket-limited and partially applied: a
          // legit slope/step-up catches up over the next inputs, a
          // one-input lift to the sky does not happen.
          const yElapsed = clamp((mono - client.vehicleYAt) / 1000, 0, 1);
          client.vehicleYCredit = Math.min(VEHICLE_Y_BURST,
            client.vehicleYCredit + VEHICLE_Y_RATE * yElapsed);
          client.vehicleYAt = mono;
          const wantDy = clamp(msg.vehicle.pos.y, 0, VEHICLE_MAX_Y) - v.pos.y;
          // Slope bound too: real grades are ~0.12 (pass) plus <=0.5 m
          // step-up snaps, so vertical gain must mostly be earned by
          // horizontal travel — a stationary vehicle cannot climb.
          const xzDist = Math.hypot(vTarget.x - v.pos.x, vTarget.z - v.pos.z);
          const dyCap = Math.min(client.vehicleYCredit, 0.6 + 0.25 * xzDist);
          const dy = clamp(wantDy, -dyCap, dyCap);
          const dist = Math.hypot(vTarget.x - v.pos.x, dy, vTarget.z - v.pos.z);
          if (dist <= client.moveCredit) { // else vehicle teleport/speed abuse: keep server position
            client.moveCredit -= dist;
            client.vehicleYCredit -= Math.abs(dy);
            // Terrain floor (round 26): claiming y=0 while stationary
            // on the pass buried the car under the terrain, after
            // which the seat dy gate locked everyone out. The floor
            // only heals a below-terrain Y; decks/boat bobbing above
            // it and drops off an edge (floor falls with the target
            // XZ) are unaffected.
            v.pos = { x: vTarget.x,
              y: Math.max(v.pos.y + dy, terrainY(vTarget.x, vTarget.z)),
              z: vTarget.z };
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
  // A seated player's position is derived from the vehicle (legit seat
  // offset < 1 m), never independent movement: anchor it to the vehicle
  // instead of charging it against credit. Charging it let a seated
  // driver/passenger stream positions away from a stationary vehicle at
  // the 84 m/s vehicle credit class (verified round 18: pos 60 m from
  // the parked vehicle, then exit there) — foot authority and every
  // player.pos proximity check bypassed. Round 20: the original 8 m
  // anchor radius was itself a teleport disc (stream to the east edge
  // of a stationary vehicle, exit on the west edge = 16 m jump, no
  // credit charged). Real seat offsets are <=1.24 m and a legit exit
  // lands 1.6 m beside the vehicle, so the seated radius is 2.5 m
  // (clamping toward the vehicle still heals a lagging passenger) and
  // every anchor step is displacement-capped: continuing seated steps
  // scale with elapsed time at vehicle pace, claim/exit transitions
  // cap at 4.5 m (beside-the-car step + lag), healing over next inputs.
  // Vehicle movement itself was already charged in seat resolution.
  const seatedVehicle = player.vehicleId
    ? room.vehicles.find(v => v.id === player.vehicleId) : undefined;
  const exitedVehicle = wasVehicleId && !player.vehicleId
    ? room.vehicles.find(v => v.id === wasVehicleId) : undefined;
  const anchorTo = (v: VehicleState, radius: number, maxStep: number) => {
    const dx = target.x - v.pos.x, dz = target.z - v.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > radius) { target.x = v.pos.x + dx / d * radius; target.z = v.pos.z + dz / d * radius; }
    const sx = target.x - player.pos.x, sz = target.z - player.pos.z;
    const step = Math.hypot(sx, sz);
    if (step > maxStep) {
      target.x = player.pos.x + sx / step * maxStep;
      target.z = player.pos.z + sz / step * maxStep;
    }
    player.pos = { x: target.x, z: target.z,
      y: clamp(msg.pos.y, Math.max(0, v.pos.y - 0.5), v.pos.y + 2) };
    client.lastMoveAt = mono;
  };
  if (seatedVehicle) {
    const continuing = wasVehicleId === player.vehicleId;
    const elapsed = client.lastMoveAt
      ? clamp((mono - client.lastMoveAt) / 1000, 0, 1) : 1;
    anchorTo(seatedVehicle, 2.5,
      continuing ? Math.min(12, 2.7 + VEHICLE_MAX_SPEED * elapsed) : 4.5);
  } else if (exitedVehicle) {
    // Stepping out: the client reports a spot beside the vehicle, which
    // may be far from the last on-foot position. Clamp to that spot's
    // radius instead of falling through to the credit branch — banked
    // vehicle credit (cap ~32 m) otherwise accepted an exit teleport
    // tens of metres from the vehicle in one input.
    anchorTo(exitedVehicle, 5, 4.5);
  } else if (inputStep <= client.moveCredit) {
    // On-foot Y bands (round 24, see FOOT_DECK_ALLOWANCE): the claimed
    // Y is partially applied toward the nearest legitimate band, never
    // taken raw. Instance height is accepted only inside a home
    // footprint (entry from beside the door, XZ confined inside,
    // exit to the doorstep); everywhere else Y caps at terrain +
    // deck/jump allowance with bucket/slope-limited climb, so a sky
    // claim heals down to the ground band instead of flying.
    const claimedY = clamp(msg.pos.y, 0, 80);
    const groundCap = terrainY(target.x, target.z) + FOOT_DECK_ALLOWANCE;
    const inInstance = player.pos.y >= INSTANCE_MIN_Y;
    const currentHome = inInstance ? homeAt(player.pos.x, player.pos.z, 1) : undefined;
    let nextY: number;
    if (claimedY >= INSTANCE_MIN_Y) {
      const targetHome = homeAt(target.x, target.z, 1);
      // Entry: target inside the footprint, current pos beside it
      // (doorstep is inside the rect; margin covers server-pos lag).
      // Continuing: already inside that same home.
      const entering = !!targetHome && !inInstance
        && !!homeAt(player.pos.x, player.pos.z, 6)
        && homeAt(player.pos.x, player.pos.z, 6) === targetHome;
      const continuing = !!targetHome && currentHome === targetHome;
      if (entering || continuing) {
        // Confine XZ to the footprint itself (interior clamp in the
        // client is w/2-0.7; the rect is already generous).
        target.x = clamp(target.x, targetHome.x - targetHome.w / 2, targetHome.x + targetHome.w / 2);
        target.z = clamp(target.z, targetHome.z - targetHome.d / 2, targetHome.z + targetHome.d / 2);
        nextY = claimedY;
      } else if (inInstance) {
        // Instance claim outside any home (or in a different one):
        // stay at instance height but XZ does not leave the current
        // footprint — no streaming across the city up there. A
        // restored instance pos outside every footprint (forged
        // backup) keeps XZ movement so the player can still exit.
        if (currentHome) {
          target.x = clamp(target.x, currentHome.x - currentHome.w / 2, currentHome.x + currentHome.w / 2);
          target.z = clamp(target.z, currentHome.z - currentHome.d / 2, currentHome.z + currentHome.d / 2);
        }
        nextY = player.pos.y;
      } else {
        nextY = Math.min(claimedY, groundCap);
      }
    } else if (inInstance && claimedY > groundCap) {
      // Mid-band claim from inside a home: no surface there, hold
      // instance height (exit claims ground level at the doorstep).
      if (currentHome) {
        target.x = clamp(target.x, currentHome.x - currentHome.w / 2, currentHome.x + currentHome.w / 2);
        target.z = clamp(target.z, currentHome.z - currentHome.d / 2, currentHome.z + currentHome.d / 2);
      }
      nextY = player.pos.y;
    } else if (inInstance && currentHome
      && homeAt(target.x, target.z, 4) !== currentHome) {
      // Ground claim far from the home being exited: not a doorstep
      // exit (hospital respawn XZ is credit-rejected anyway). Hold
      // instance height and confine XZ until a real exit.
      target.x = clamp(target.x, currentHome.x - currentHome.w / 2, currentHome.x + currentHome.w / 2);
      target.z = clamp(target.z, currentHome.z - currentHome.d / 2, currentHome.z + currentHome.d / 2);
      nextY = player.pos.y;
    } else {
      nextY = Math.min(claimedY, groundCap);
    }
    // Terrain floor (round 26): ground-band Y never goes below the
    // terrain at the target XZ (0.75 step-down allowance), so claiming
    // y=0 on the pass cannot bury the player under it. Instance-band
    // nextY (>=40) is untouched; falling onto lower terrain still
    // lands because the floor falls with the target XZ.
    if (nextY < INSTANCE_MIN_Y)
      nextY = Math.max(nextY, terrainY(target.x, target.z) - 0.75);
    // Climb limiting applies to ground-band rises only (instance
    // entry/exit are band transitions at a door, not climbs): upward
    // dy is bucket-capped and slope-coupled, partially applied so a
    // legit jump/stair flight catches up over the next inputs.
    // Falling is unlimited (bridge/pass edge, deck drop).
    const yElapsed = clamp((mono - client.footYAt) / 1000, 0, 1);
    client.footYCredit = Math.min(FOOT_Y_BURST,
      client.footYCredit + FOOT_Y_RATE * yElapsed);
    client.footYAt = mono;
    if (!inInstance && nextY < INSTANCE_MIN_Y && nextY > player.pos.y) {
      const dyCap = Math.min(client.footYCredit, 0.75 + inputStep);
      const dy = Math.min(nextY - player.pos.y, dyCap);
      client.footYCredit -= dy;
      nextY = player.pos.y + dy;
    }
    client.moveCredit -= inputStep;
    player.pos = { x: target.x, y: nextY, z: target.z };
    client.lastMoveAt = mono;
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

/** Stamp a queued split/revoke as delivered to this session (round
 *  55 legacy-ack retirement). One stamp per distinct Client record:
 *  re-sending inside the same session must not inflate the count. */
function markDelivered(entry: DeliveryMark, client: Client) {
  if (entry.deliveredClient === client) return;
  entry.deliveredClient = client;
  entry.deliveredSessions = (entry.deliveredSessions || 0) + 1;
  entry.deliveredAtMono = monotonicNowMs();
}

/** Retire queued splits/revokes a legacy (pre-ack) client has
 *  demonstrably received: delivered in >=2 sessions and the latest
 *  session stayed connected ACK_RETIRE_MS past delivery without an
 *  ack. Current clients ack in ms, so this only drains queues that
 *  would otherwise sit at the 32 cap rejecting new splits forever.
 *  Runs on the tick; returns true when anything retired. */
function retireStaleDeliveries(room: Room, mono: number): boolean {
  let changed = false;
  const stale = (to: string, e: DeliveryMark) =>
    (e.deliveredSessions || 0) >= 2
    && e.deliveredAtMono !== undefined
    && mono - e.deliveredAtMono >= ACK_RETIRE_MS
    && room.clients.get(to) === e.deliveredClient
    && !!room.players.get(to)?.connected;
  for (const [to, list] of room.pendingChopSplits) {
    const next = list.filter(e => !stale(to, e));
    if (next.length !== list.length) {
      changed = true;
      if (next.length) room.pendingChopSplits.set(to, next);
      else room.pendingChopSplits.delete(to);
    }
  }
  for (const [to, list] of room.pendingRevokes) {
    const next = list.filter(e => !stale(to, e));
    if (next.length !== list.length) {
      changed = true;
      if (next.length) room.pendingRevokes.set(to, next);
      else room.pendingRevokes.delete(to);
    }
  }
  if (changed) { room.updatedAt = Date.now(); scheduleSave(); queueCloudSave(room, true); }
  return changed;
}

/** Queue a housing revoke for the teammate (live or offline, round
 *  55: live relay alone lost the revoke when the guest dropped
 *  before Game applied it). Returns the queued entry, or null when
 *  there is no other seat. Latest revoke per home wins; the queue
 *  is bounded by the home catalogue size. */
function queueHousingRevoke(room: Room, fromId: string, homeIndex: number): PendingRevokeEntry | null {
  const target = [...room.players.values()].find(p => p.id !== fromId);
  if (!target) return null;
  // Wall-clock stamp: the queue persists in the room record (round 52),
  // so its 30-minute expiry must survive a restart like the guest pass.
  const list = (room.pendingRevokes.get(target.id) || [])
    .filter(r => r.homeIndex !== homeIndex && Date.now() - r.at <= 30 * 60_000);
  const entry: PendingRevokeEntry = { from: fromId, homeIndex, at: Date.now() };
  list.push(entry);
  room.pendingRevokes.set(target.id, list.slice(-8));
  return entry;
}

/** Housing sync rate budget, separate from interact: an invite is 1 message
 *  plus up to 8 decor chunks, re-sent on accept and on every decor edit, so
 *  it legitimately bursts past the 12/5s interact limit that used to drop
 *  chunks silently (guest then never assembled the decor / never entered). */
/** Drop a queued revoke the guest has superseded by ACCEPTING a fresh
 *  invite for the same home (round 58). Clearing on invite relay was
 *  too early: a guest who dropped before accepting (revoke still
 *  unacked) rejoined with the revoked pass resurrected and no revoke
 *  left to redeliver. Accept is the guest-side proof the new pass
 *  replaced the old one; it clears even when the host is offline. */
function clearQueuedRevoke(room: Room, guestId: string, homeIndex: number) {
  if (!Number.isInteger(homeIndex) || homeIndex < 0 || homeIndex > 63) return;
  const list = (room.pendingRevokes.get(guestId) || [])
    .filter(r => r.homeIndex !== homeIndex);
  if (list.length === (room.pendingRevokes.get(guestId)?.length || 0)) return;
  if (list.length) room.pendingRevokes.set(guestId, list);
  else room.pendingRevokes.delete(guestId);
  room.updatedAt = Date.now(); scheduleSave(); queueCloudSave(room, true);
}

function housingRateOk(client: Client): boolean {
  const now = monotonicNowMs();
  if (now - client.housingWindowStart > 5000) { client.housingWindowStart = now; client.housingCount = 0; }
  return ++client.housingCount <= 40;
}

/** A rate-limited housing/mechanic sync must never vanish silently (guest
 *  decor would stay stale with no explanation), but a burst of dropped
 *  chunks must not become a burst of toasts either: one notice per window. */
function housingRateNotice(client: Client) {
  const now = monotonicNowMs();
  if (now - client.lastHousingNoticeAt <= 5000) return;
  client.lastHousingNoticeAt = now;
  send(client, { type: 'notice', message: 'Đồng bộ nhà ở quá nhanh, một phần chưa gửi được. Hãy đợi vài giây rồi thử lại.' });
}

/** Write a server-reserved progress record (chop cooldown, heist bank
 *  cooldown / attempt dedupe), refreshing its stamp if present. At a
 *  full 512-key map the old `size < cap` guard silently skipped the
 *  write (round 47): 512 junk keys erased both cooldowns and the
 *  attempt dedupe across the next restart. recordProgressKey evicts
 *  an ordinary key to make room and never evicts reserved records. */
function recordServerProgress(room: Room, key: string, by: string, now: number) {
  if (room.progress.has(key)) room.progress.set(key, { by, at: now });
  else recordProgressKey(room.progress, key, by, now, MAX_PROGRESS_KEYS);
}

/** Queue a partner split payment for ack-based delivery (round 52).
 *  Returns false when the seat's queue is full (32 unpaid splits): the
 *  caller must reject the claim/sale instead of dropping the oldest
 *  unpaid split, whose runner was already deducted. An identical
 *  message already queued counts as queued (idempotent re-emit). */
function queuePartnerSplit(room: Room, to: string, message: string, now: number): PendingSplitEntry | null {
  const list = room.pendingChopSplits.get(to) || [];
  const existing = list.find(q => q.message === message);
  if (existing) return existing;
  if (list.length >= 32) return null;
  const entry: PendingSplitEntry = { message, at: now };
  list.push(entry);
  room.pendingChopSplits.set(to, list);
  return entry;
}
function splitQueueFull(room: Room, to: string, message: string): boolean {
  const list = room.pendingChopSplits.get(to) || [];
  return list.length >= 32 && !list.some(q => q.message === message);
}

/** Record a heist start for the split mirror. Only a starter standing
 *  near the bank counts (planning radius is 45 m in the client; 60 m
 *  here tolerates position-sync lag): a forged start from across the
 *  map must not arm a split claim. */
function recordHeistStart(room: Room, player: PlayerState, bankId: string): boolean {
  const bank = HEIST_BANKS[bankId];
  if (!bank || player.pos.y >= 40
    || Math.hypot(player.pos.x - bank.x, player.pos.z - bank.z) > 60) return false;
  room.heistStarts.set(player.id, { bankId, atMono: monotonicNowMs() });
  return true;
}

/** Server-authoritative heist partner split (see HEIST_BANKS). Emits
 *  §M|heist-split|bank|share|attempt|server to the partner and
 *  §M|heist-split-ack|bank|share|attempt|server to the runner, whose
 *  client must deduct the share it already credited itself in full.
 *  Both are queued ack-based (partner round 52, runner round 61): a
 *  lost partner split lost the share, a lost runner ack minted it. */
function handleHeistClaim(room: Room, client: Client, player: PlayerState,
  bankId: string, attemptId: unknown, claimedDirty: unknown) {
  const reject = (why: string) => send(client, { type: 'notice',
    message: `§M|heist-split-reject|${bankId}|${why}|server` });
  const bank = HEIST_BANKS[bankId];
  if (!bank || typeof attemptId !== 'string'
    || !/^[A-Za-z0-9-]{1,80}$/.test(attemptId)) { reject('invalid'); return; }
  // Duplicate wins over every partner-state gate (round 58): the split
  // already queued for the partner seat, so a resend after the partner
  // left must still read 'duplicate' — 'no-partner' made the runner
  // client refund its hold while the queued split still paid out on
  // the partner's rejoin (minted half the payout).
  if (room.progress.has('heist-split:' + attemptId)) { reject('duplicate'); return; }
  const partner = [...room.players.values()]
    .find(p => p.id !== player.id && !room.leftPlayers.has(p.id));
  if (!partner) { reject('no-partner'); return; } // solo: runner keeps all
  const start = room.heistStarts.get(player.id);
  if (!start || start.bankId !== bankId) { reject('no-start'); return; }
  if (monotonicNowMs() - start.atMono < HEIST_MIN_MS) { reject('too-fast'); return; }
  // Finish is the last escape checkpoint (radius 7 m); 70 m from any
  // escape point tolerates stopping late / position lag without
  // letting a claim fire from the bank door or across the map.
  const nearEscape = player.pos.y < 40 && bank.escape.some(e =>
    Math.hypot(player.pos.x - e.x, player.pos.z - e.z) <= 70);
  if (!nearEscape) { reject('far'); return; }
  const now = Date.now();
  const lastSplit = Math.max(room.heistSplitAt.get(bankId) || 0,
    room.progress.get('heist-bank:' + bankId)?.at || 0);
  if (now - lastSplit < bank.cooldownSec * 1000) { reject('cooldown'); return; }
  const dirty = isFiniteNumber(claimedDirty)
    ? clamp(Math.round(claimedDirty), 0, bank.payout) : 0;
  const share = Math.floor(dirty / 2);
  if (share <= 0) { reject('invalid'); return; }
  const message = `§M|heist-split|${bankId}|${share}|${attemptId}|server`;
  const ackMessage = `§M|heist-split-ack|${bankId}|${share}|${attemptId}|server`;
  // Full unpaid queue on EITHER seat: reject BEFORE recording
  // dedupe/cooldown or consuming the start, so the runner is refunded
  // and can retry once the backlog is acked (round 52; runner queue
  // round 61 — paying the partner while the runner ack cannot queue
  // would mint the share if that ack then dropped).
  if (splitQueueFull(room, partner.id, message)
    || splitQueueFull(room, player.id, ackMessage)) {
    reject('queue-full'); return;
  }
  room.heistStarts.delete(player.id); // one start arms exactly one claim
  room.heistSplitAt.set(bankId, now);
  for (const key of ['heist-split:' + attemptId, 'heist-bank:' + bankId])
    recordServerProgress(room, key, player.id, now);
  (room as any).progressDirty = true;
  room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
  // Queue first, then send if live: the entry retires on the partner's
  // ack, so a drop between send and Game credit redelivers on rejoin
  // instead of losing the share (round 52).
  const queued = queuePartnerSplit(room, partner.id, message, now);
  const peer = connectedPeer(room, player.id);
  if (peer) {
    if (queued) markDelivered(queued, peer);
    send(peer, { type: 'notice', message });
  }
  // Runner ack queued the same way (round 61, residual r60B): it used
  // to be sent once, so a drop/crash before Game deducted left the
  // runner with the full take while the partner kept the share — the
  // hold/resend path only rescued runners who had held the share.
  // Game dedupes the ack per attempt, so redelivery cannot deduct
  // twice; a pre-r61 client never acks and legacy-retires (round 55).
  const queuedAck = queuePartnerSplit(room, player.id, ackMessage, now);
  if (queuedAck) markDelivered(queuedAck, client);
  send(client, { type: 'notice', message: ackMessage });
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
    if (!housingRateOk(client)) { housingRateNotice(client); return; }
    // Heist split mirror rides the shipped client's existing syncMech
    // notices: heist-start arms the claim, heist-done
    // (`<bank name> • <dirty> xu bẩn`, attempt id in the progress key)
    // settles it server-side. Runs even when the partner is offline —
    // the split queues for their seat instead of vanishing with the
    // relay. A structured 'heist-claim' interact is also accepted;
    // attempt dedupe makes sending both harmless.
    if (data.message.startsWith('§M|heist-start|')) {
      const bankId = HEIST_BANK_BY_NAME.get(data.message.split('|')[2] || '');
      if (bankId) recordHeistStart(room, player, bankId);
    } else if (data.message.startsWith('§M|heist-done|')) {
      const detail = data.message.split('|')[2] || '';
      const bankId = HEIST_BANK_BY_NAME.get(detail.split(' • ')[0] || '');
      const attempt = /^mech-(.+)-heist-done-\d+$/
        .exec(typeof data.key === 'string' ? data.key : '')?.[1];
      const dirty = Number((detail.split(' • ')[1] || '').replace(/[^\d]/g, ''));
      if (bankId && attempt) handleHeistClaim(room, client, player, bankId, attempt, dirty);
    }
    // Guest accept supersedes a queued revoke for that home even when
    // the host is offline (round 58, see clearQueuedRevoke).
    if (data.message.startsWith('§H|acc|'))
      clearQueuedRevoke(room, player.id, Number(data.message.split('|')[2]));
    const peer = connectedPeer(room, player.id);
    if (!peer) {
      if (data.message.startsWith('§H|inv|')) {
        send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa gửi được lời mời vào nhà.' });
      } else if (data.message.startsWith('§H|rev|')) {
        const homeIndex = Number(data.message.split('|')[2]);
        if (Number.isInteger(homeIndex) && homeIndex >= 0 && homeIndex <= 63
          && queueHousingRevoke(room, player.id, homeIndex)) {
          room.updatedAt = now; scheduleSave(); queueCloudSave(room, true);
          send(client, { type: 'notice', message: 'Đồng đội đang mất kết nối — thu hồi sẽ gửi ngay khi bạn ấy nối lại.' });
        }
      }
      return;
    }
    if (data.message.startsWith('§H|rev|')) {
      // Queue before relay even when live (round 55): a drop/crash
      // before Game applied the relayed revoke lost it and the
      // revoked guest pass stayed usable. Redelivery on join is the
      // typed housing revoke, which the client acks; a repeated
      // revoke is idempotent.
      const homeIndex = Number(data.message.split('|')[2]);
      if (Number.isInteger(homeIndex) && homeIndex >= 0 && homeIndex <= 63) {
        const queued = queueHousingRevoke(room, player.id, homeIndex);
        if (queued) {
          markDelivered(queued, peer);
          room.updatedAt = now; scheduleSave(); queueCloudSave(room, true);
        }
      }
    }
    send(peer, { type: 'notice', message: data.message });
    return;
  }
  if (action === 'progress' && typeof data.message === 'string'
    && sanitizeText(data.message, 120).startsWith('§')) {
    // Sync-prefixed but malformed: drop it instead of falling through to the
    // progress broadcast, which would deliver raw § payloads to both clients.
    // The check runs on the SANITIZED text (round 44): the raw-prefix check
    // was bypassed by a leading space/control/NBSP — sanitizeText trims and
    // strips those in the broadcast below, so ` §M|heist-split|...|server`
    // arrived at both Games as an exact server money notice and credited
    // dirty money per progress key, marker and all.
    send(client, { type: 'notice', message: 'Dữ liệu đồng bộ không hợp lệ, đã bị chặn.' });
    return;
  }
  // Ack retirement (round 52) is exempt from the interact rate limit:
  // a partner returning to a 32-split backlog acks them all at once,
  // and dropping acks past 12/5s left 20 splits queued for redelivery.
  // Acks are idempotent exact-match removals from the sender's own
  // queue, so exempting them opens no spam/amplification path.
  if (action === 'split-ack') {
    // Retire a queued partner split only on the recipient seat's ack
    // of the exact message (round 52). NetClient acks after Game has
    // credited + persisted; until then the split redelivers on join.
    const message = typeof data.message === 'string' ? data.message : '';
    const list = room.pendingChopSplits.get(player.id) || [];
    const next = list.filter(q => q.message !== message);
    if (next.length !== list.length) {
      if (next.length) room.pendingChopSplits.set(player.id, next);
      else room.pendingChopSplits.delete(player.id);
      room.updatedAt = now; scheduleSave(); queueCloudSave(room, true);
    }
    return;
  }
  if (action === 'revoke-ack') {
    const homeIndex = isFiniteNumber(data.homeIndex) ? Math.floor(data.homeIndex) : -1;
    const list = room.pendingRevokes.get(player.id) || [];
    const next = list.filter(r => r.homeIndex !== homeIndex);
    if (next.length !== list.length) {
      if (next.length) room.pendingRevokes.set(player.id, next);
      else room.pendingRevokes.delete(player.id);
      room.updatedAt = now; scheduleSave(); queueCloudSave(room, true);
    }
    return;
  }
  const mono = monotonicNowMs();
  if (mono - client.interactWindowStart > 5000) { client.interactWindowStart = mono; client.interactCount = 0; }
  if (++client.interactCount > 12) return; // legit bursts are 1-2; this only stops spam/griefing
  if (!target || !['mission', 'weather', 'time', 'progress', 'hide-seek', 'hide-seek-end', 'waypoint',
    'theft-claim', 'theft-spawn', 'theft-chop', 'theft-impound',
    'heist-start', 'heist-claim', 'split-ack', 'revoke-ack'].includes(action)) return;

  // Physical interaction conflict: one player at a time per target. World
  // settings and progress are exempt — they have their own authority rules
  // (host-only / de-duplication) and must not be grief-locked by a teammate.
  if (action === 'mission' || action === 'hide-seek' || action === 'waypoint') {
    const existing = room.interactions.get(target);
    if (existing && existing.by !== player.id && existing.until > mono) {
      send(client, { type: 'notice', message: 'Đồng đội đang tương tác với vật này.' });
      return;
    }
    if (room.interactions.size > 128) { // prune so distinct-target spam cannot grow memory
      for (const [k, lock] of room.interactions) if (lock.until <= mono) room.interactions.delete(k);
    }
    room.interactions.set(target, { by: player.id, until: mono + INTERACT_LOCK_MS });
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
          room.world.weather = data.weather; room.weatherHoldUntil = mono + WEATHER_HOLD_MS;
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
      // chop:<id> is the server's own chop-cooldown record (see
      // theft-chop): claiming it as progress for the partner pre-poisoned
      // their cooldown, blocking their first sale for 480s. Same for the
      // heist split dedupe/cooldown records (round 41).
      if (key.startsWith('chop:') || key.startsWith('heist-split:')
        || key.startsWith('heist-bank:')) break;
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
      if (room.hideSeek && room.hideSeek.until > mono) {
        send(client, { type: 'notice', message: 'Trốn tìm đang diễn ra, chưa bắt đầu lượt mới được.' });
        break;
      }
      room.hideSeek = { seeker: player.id, hider: other.id, until: mono + HIDE_SEEK_MS };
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
    case 'heist-start':
      recordHeistStart(room, player, target);
      break;
    case 'heist-claim':
      handleHeistClaim(room, client, player, target, data.attemptId, data.dirty);
      break;
    case 'theft-claim': case 'theft-spawn': case 'theft-chop': case 'theft-impound': {
      // Server authority for the fictional stolen-vehicle loop. The client
      // owns lockpick timing/wanted/payout rules; the server owns whether
      // this room vehicle exists, is hot, is sold/impounded, and who took
      // it — so a partner race cannot chop (pay out) the same car twice.
      // Y gate (round 22): XZ-only proximity let theft claim/spawn/
      // chop/impound run from inside the housing instance (y 48-76) or
      // claimed sky height, through the floor. Tolerance is wide
      // (dy <= 20) because a traffic theft on the pass has the player
      // at y ~14.2 while the server vehicle record may still sit at
      // y=0; the instance band starts at y=40, vehicle y caps at 16,
      // so dy >= 24 there and stays blocked.
      const near = (x: number, z: number, r: number, y: number) =>
        Math.hypot(player.pos.x - x, player.pos.z - z) <= r
        && Math.abs(player.pos.y - y) <= 20;
      // Claimed heat is ignored (derived per-kind below); claimed
      // condition is clamped. A low spawn condition only damages the
      // claimant's own new vehicle, so no lockpick floor here.
      const claimedCondition = theftCondition(data.condition);
      const ack = (event: string, v: VehicleState, extra = '') =>
        send(client, { type: 'notice',
          message: `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}${extra}|server` });
      const peerNotice = (event: string, v: VehicleState, extra = '', queueSplit = false) => {
        const peer = connectedPeer(room, player.id);
        if (queueSplit) {
          // Ack-based delivery like heist splits (round 52): queue the
          // payment for the partner seat first (live or offline), send
          // if connected, retire on their split-ack. Queue-full was
          // already rejected before the sale below, so this cannot drop.
          const target = [...room.players.values()].find(p => p.id !== player.id);
          if (target) {
            const queued = queuePartnerSplit(room, target.id,
              `§M|${event}|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}${extra}|${player.id}`, now);
            if (queued && peer && peer.playerId === target.id)
              markDelivered(queued, peer);
          }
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
            || !near(x, z, 18, terrainY(x, z))) { reject('theft-reject', id || 'traffic', 'invalid'); break; }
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
        // Spawn on the terrain (round 26): y=0 on the pass buried the
        // stolen car and the seat dy gate then rejected its thief.
        v = { id, kind, pos: { x, y: terrainY(x, z), z },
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
        if (!near(v.pos.x, v.pos.z, 16, v.pos.y) || occupiedByOther) {
          reject('theft-reject', v.id, occupiedByOther ? 'occupied' : 'far'); break;
        }
        if (v.stolen) {
          // Idempotent retry / partner claim on an already-hot vehicle:
          // ack the server record untouched. Re-claiming used to let the
          // partner raise heat (alarm + witnesses) and wreck condition/
          // health to 5 on a car they did not steal (verified: heat
          // 1 -> 3, condition/health 90 -> 5), shrinking its chop quote.
          ack('theft-ack', v, '|' + theftCondition(v.condition));
          break;
        }
        v.stolen = true; v.stolenBy = player.id;
        v.heat = theftHeat(v.kind, 'parked', data.alarm, data.witnesses);
        // Condition cannot exceed actual health, and a first claim
        // cannot wreck a healthy vehicle below the lockpick range.
        v.condition = theftClaimCondition(data.condition,
          Math.min(v.health || 97, 97));
        v.health = Math.min(v.health || v.condition, v.condition);
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        ack('theft-ack', v, '|' + v.condition);
        peerNotice('theft-stolen', v, '|' + v.condition);
        break;
      }
      if (!v.stolen) { reject('theft-reject', v.id, 'not-stolen'); break; }
      const aboard = v.driver === player.id || v.passenger === player.id;
      if (action === 'theft-chop') {
        // Occupied gate (round 59): the shipped client only sends
        // theft-chop from inside the vehicle (sellStolenVehicle needs
        // currentVehicle === id), but the near-on-foot fallback below
        // also let a bystander sell the car out from under the
        // teammate sitting in it at the shop — ack + payout to the
        // bystander, driver seat cleared, seller cooldown burned.
        // On-foot chop stays allowed only when nobody is aboard
        // (seat-sync lag on an empty car).
        if (!aboard && (v.driver || v.passenger)) {
          reject('theft-chop-reject', v.id, 'occupied'); break;
        }
        const atShop = CHOP_SHOPS.some(shop =>
          Math.hypot(v.pos.x - shop.x, v.pos.z - shop.z) <= 20);
        if (!atShop || (!aboard && !near(v.pos.x, v.pos.z, 18, v.pos.y)) || Math.abs(v.speed) > 4) {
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
        // Seller ack queue (round 60, residual r59A): the ack IS the
        // seller's payment trigger, but it used to be sent once — a
        // socket drop/crash before Game processed it lost the money
        // for good (traffic cars vanish server-side; the r59 client
        // hold only recovers via soldUntil within 25 min). Queue it
        // for the seller seat exactly like the partner split: persist
        // in pendingSplits, redeliver on join, retire on split-ack.
        // A fresh sale first prunes the seller's older queued acks:
        // the legit client cannot sell again while a chop is pending
        // (pendingChop blocks sellStolenVehicle), so an older ack is
        // already collected/expired — and pruning keeps a pre-r60
        // client that never acks from filling its queue sale by sale.
        const ackMsg = `§M|theft-chop-ack|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}|${partnerDirty}|${theftCondition(v.condition)}|server`;
        const sellerQueue = (room.pendingChopSplits.get(player.id) || [])
          .filter(q => !q.message.startsWith('§M|theft-chop-ack|'));
        if (sellerQueue.length) room.pendingChopSplits.set(player.id, sellerQueue);
        else room.pendingChopSplits.delete(player.id);
        // Queue full of unpaid splits: refuse the sale (car + cooldown
        // untouched) instead of dropping the oldest unpaid payment,
        // whose runner/seller was already deducted (round 52).
        if (splitQueueFull(room, player.id, ackMsg)) {
          reject('theft-chop-reject', v.id, 'queue-full'); break;
        }
        if (partnerDirty > 0) {
          const partnerId = [v.driver, v.passenger].find(id => id && id !== player.id)!;
          const splitMsg = `§M|theft-chopped|${v.id}|${v.kind}|${v.sourceId || ''}|${v.heat || 1}|${v.stolenBy || ''}|${partnerDirty}|${theftCondition(v.condition)}|${player.id}`;
          if (splitQueueFull(room, partnerId, splitMsg)) {
            reject('theft-chop-reject', v.id, 'queue-full'); break;
          }
        }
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
        recordServerProgress(room, 'chop:' + player.id, player.id, now);
        (room as any).progressDirty = true;
        room.dirtySinceRestore = true; room.updatedAt = now; scheduleSave();
        // Queue first, then send (round 60): the entry retires on the
        // seller's split-ack, so a drop between send and Game credit
        // redelivers on rejoin instead of losing the payout. Game
        // matches pendingChop (restored from the r59 hold before join
        // notices arrive) and ignores a redelivery after collection.
        const queuedAck = queuePartnerSplit(room, player.id, ackMsg, now);
        if (queuedAck) markDelivered(queuedAck, client);
        send(client, { type: 'notice', message: ackMsg });
        peerNotice('theft-chopped', sold, '|' + partnerDirty + '|' + theftCondition(sold.condition), partnerDirty > 0);
        break;
      }
      // theft-impound (police bust / owner recovery)
      // Same occupied gate, driver-only (round 59): a bystander must
      // not impound the car a teammate is driving, but the bust path
      // force-exits the driver before sending while the passenger may
      // still be aboard — that legit impound has other=passenger, and
      // the pending-theft expiry impounds an empty car.
      if (!aboard && v.driver && v.driver !== player.id) {
        reject('theft-reject', v.id, 'occupied'); break;
      }
      if (!aboard && !near(v.pos.x, v.pos.z, 24, v.pos.y)) {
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
  notice(room, room.persistent
    ? `${p.name} đã mất kết nối. Ghế vẫn được lưu trong phòng để quay lại.`
    : `${p.name} đã mất kết nối. Ghế được giữ ${Math.round(RECONNECT_GRACE_MS / 1000)} giây để quay lại.`);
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
    // 503 while draining so platform routing/probes stop sending new
    // players to a process that is about to exit.
    res.writeHead(shuttingDown ? 503 : 200, { ...secHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    // Persistence status is mode/state only — never the Supabase URL/key.
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: !shuttingDown, ...(shuttingDown ? { shuttingDown: true } : {}), rooms: rooms.size, persistentRooms: [...rooms.values()].filter(r => r.persistent).length, worldSnapshots: [...rooms.values()].filter(r => r.worldSnapshot).length, players: [...rooms.values()].reduce((a, r) => a + r.players.size, 0), persistence: persistenceStatus(), uptime: process.uptime() }));
    return;
  }
  if (shuttingDown) {
    res.writeHead(503, { ...secHeaders, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
    res.end(req.method === 'HEAD' ? undefined : 'VELOURA đang khởi động lại. Hãy thử lại sau ít giây.');
    return;
  }
  // Serve production client when dist exists (single-service deployment).
  try {
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); }
    catch {
      // Malformed percent-encoding (/%zz) used to fall through to
      // index.html with a 200, masking broken links/probes as the game
      // page while every other unknown path 404s.
      res.writeHead(400, { ...secHeaders, 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : 'Bad Request');
      return;
    }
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
    // The build hash is exactly 10 hex chars; accepting ANY ?v= value
    // (`?v=`, `?v=1` from a hand-shared link) pinned that stable URL in
    // the browser for a year across deploys.
    const versioned = url.searchParams.has('v')
      && /^[0-9a-f]{10}$/.test(url.searchParams.get('v') || '');
    const cache = pathname === '/index.html' ? 'no-cache,must-revalidate'
      : hashedBundle || versioned ? 'public,max-age=31536000,immutable'
      : 'public,max-age=300,must-revalidate';
    const ext = extname(realFile);
    const compressible = COMPRESSIBLE.has(ext) && info.size >= 1024;
    // Single-range support (large GLB/HDRI/backdrop resume on a flaky
    // link): Range used to be ignored, so an interrupted 2.4MB download
    // restarted from byte 0. Multi-range/invalid headers are ignored
    // (200 full body, RFC 9110 allows it); a range is served from the
    // identity representation, never a slice of brotli bytes.
    let range: { start: number; end: number } | null = null;
    let rangeUnsatisfiable = false;
    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && !rangeHeader.includes(',')) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (m && (m[1] || m[2])) {
        if (!m[1]) { // suffix: last N bytes
          const suffix = Number(m[2]);
          if (suffix > 0 && info.size > 0)
            range = { start: Math.max(0, info.size - suffix), end: info.size - 1 };
          else rangeUnsatisfiable = true;
        } else {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), info.size - 1) : info.size - 1;
          if (start >= info.size || end < start) rangeUnsatisfiable = true;
          else range = { start, end };
        }
      }
    }
    const encoding = range || rangeUnsatisfiable ? null
      : compressible ? pickEncoding(req.headers['accept-encoding']) : null;
    // Weak validator per representation: index.html revalidates on every
    // visit (no-cache) and now answers 304 instead of resending the page;
    // encoding is part of the tag so a br body never validates a gzip one.
    const etag = `W/"${info.size}-${Math.round(info.mtimeMs)}-${encoding ?? 'id'}"`;
    const weakTag = (t: string) => t.trim().replace(/^W\//, '');
    // If-Range: only honour the range against the exact representation
    // the client already holds; a stale validator gets the full 200
    // instead of a slice of a different generation spliced onto it.
    if (range && typeof req.headers['if-range'] === 'string') {
      const ifRange = req.headers['if-range'].trim();
      const matches = ifRange.startsWith('"') || ifRange.startsWith('W/')
        ? weakTag(ifRange) === weakTag(etag)
        : Math.floor(info.mtimeMs / 1000) <= Math.floor(Date.parse(ifRange) / 1000);
      if (!matches) range = null;
    }
    const headers: Record<string, string> = {
      ...secHeaders,
      'content-type': types[ext] || 'application/octet-stream',
      'cache-control': cache, etag, 'accept-ranges': 'bytes',
      ...(compressible ? { vary: range ? 'Accept-Encoding, Range' : 'Accept-Encoding' } : {}),
    };
    const ifNoneMatch = req.headers['if-none-match'];
    // If-None-Match uses WEAK comparison (RFC 9110 §13.1.2): the strong
    // form of the same opaque tag must also 304, not resend the body.
    if (ifNoneMatch && ifNoneMatch.split(',').some(t => t.trim() === '*' || weakTag(t) === weakTag(etag))) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    if (rangeUnsatisfiable) {
      headers['content-range'] = `bytes */${info.size}`;
      headers['content-length'] = '0';
      res.writeHead(416, headers);
      res.end();
      return;
    }
    const raw = await readFile(realFile);
    if (range) {
      const end = Math.min(range.end, raw.length - 1);
      if (range.start > end) { // file shrank between stat and read
        headers['content-range'] = `bytes */${raw.length}`;
        headers['content-length'] = '0';
        res.writeHead(416, headers);
        res.end();
        return;
      }
      const slice = raw.subarray(range.start, end + 1);
      headers['content-range'] = `bytes ${range.start}-${end}/${raw.length}`;
      headers['content-length'] = String(slice.length);
      res.writeHead(206, headers);
      res.end(req.method === 'HEAD' ? undefined : slice);
      return;
    }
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
/** Oldest empty persistent room that may leave RAM to make space. Its
 *  record stays on disk (persisted slice), in Supabase when configured,
 *  and in the owners' client backups — a later join restores it from
 *  cloud/backup exactly like after a restart. Only the code-only join
 *  from a fresh browser degrades, and only under cap pressure, where
 *  the alternative was server-full for everyone. Connected rooms and
 *  non-persistent rooms (seat grace) are never evicted. */
function evictableRoom(): Room | null {
  let oldest: Room | null = null;
  for (const room of rooms.values()) {
    if (!room.persistent) continue;
    if ([...room.players.values()].some(pl => pl.connected)) continue;
    // A room holding a queued partner split (chop/heist money already
    // deducted from the runner, notice is the payment) or a fresh housing
    // revoke is not evictable (round 44): the split queue persists with
    // the record since round 47, but the disk slice keeps only the 200
    // newest rooms and cloud may be absent, so evicting the oldest room
    // could still strand the payment. Server-full for the new room is
    // the honest degradation; other empty rooms still evict, and the
    // queue drains on the partner's next join.
    if ([...room.pendingChopSplits.values()].some(list => list.length)) continue;
    if ([...room.pendingRevokes.values()]
      .some(list => list.some(r => Date.now() - r.at <= 30 * 60_000))) continue;
    if (!oldest || room.updatedAt < oldest.updatedAt
      || (room.updatedAt === oldest.updatedAt && room.created < oldest.created)) oldest = room; // tie: flush stamps same-ms, oldest-created wins
  }
  return oldest;
}
function roomSpaceAvailable(): boolean {
  return rooms.size < MAX_ROOMS || evictableRoom() !== null;
}
function ensureRoomSpace(): boolean {
  if (rooms.size < MAX_ROOMS) return true;
  // Flush pending activity stamps before choosing the victim: a room
  // whose join/progress payload was never prepared (scheduleSave
  // debounce) still carries its creation-time updatedAt and looks
  // older than rooms created before it whose stamps were bumped by an
  // earlier save cycle — eviction then dropped a younger room while
  // the true oldest survived (round 48 checkpoint).
  for (const room of rooms.values()) {
    if (!room.persistent) continue;
    if ([...room.players.values()].some(pl => pl.connected)) continue;
    try { prepareRoomRecord(room); } catch { /* victim pick proceeds */ }
  }
  const victim = evictableRoom();
  if (!victim) return false;
  // Persist first (disk slice + cloud queue), then drop from RAM; a
  // forced cloud save for the victim is fired while its record object
  // is still reachable — flushCloudSaves only walks rooms in the map.
  try { saveRooms(); } catch { /* disk is a bonus copy; cloud/backup remain */ }
  if (supa && !victim.cloudBlocked) {
    queueCloudSave(victim, true);
    void saveCloudRoom(victim).catch(() => {});
  }
  rooms.delete(victim.code);
  console.log(`VELOURA: trần ${MAX_ROOMS} phòng — đưa phòng trống cũ nhất ${victim.code} ra khỏi RAM (bản lưu đĩa/cloud/backup vẫn khôi phục được).`);
  return true;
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
    if (shuttingDown) { done(false, 503, 'Server restarting'); return; }
    if (!originAllowed(info.req)) { done(false, 403, 'Origin not allowed'); return; }
    if (wss.clients.size >= MAX_WS_CONNECTIONS) { done(false, 503, 'Server busy'); return; }
    // Budget identity collapses IPv6 to its /64 (ipBudgetKey): rotating
    // the low 64 bits minted a fresh per-IP budget per socket.
    if ((wsPerIp.get(ipBudgetKey(clientIp(info.req))) || 0) >= MAX_WS_PER_IP) { done(false, 429, 'Too many connections'); return; }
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
  const ip = ipBudgetKey(clientIp(req)); // /64-collapsed budget identity (see verifyClient)
  wsPerIp.set(ip, (wsPerIp.get(ip) || 0) + 1);
  ws.on('close', () => {
    const n = (wsPerIp.get(ip) || 1) - 1;
    if (n <= 0) wsPerIp.delete(ip); else wsPerIp.set(ip, n);
  });
  alive.set(ws, true);
  ws.on('pong', () => alive.set(ws, true));
  let client: Client | null = null;
  let joinAttempts = 0, joinWindowStart = monotonicNowMs();

  // Messages on one socket are processed strictly in order: create/join may
  // await a Supabase lookup, and the client's queued follow-up messages
  // (ready/interact/room-snapshot) must not overtake the join. The pending
  // cap keeps a flooding socket from growing the chain without bound.
  let chain: Promise<void> = Promise.resolve();
  let pendingMessages = 0;
  let recvWindowStart = monotonicNowMs(), recvCount = 0, recvBytes = 0;
  ws.on('message', raw => {
    if (shuttingDown) return; // draining: queued work finishes, new work is refused
    const nowRecv = monotonicNowMs();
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
    inflightMessages++;
    chain = chain.then(async () => {
      try { await handleMessage(raw); }
      catch (err) {
        console.error('VELOURA: lỗi xử lý message:', err instanceof Error ? err.message : err);
      } finally {
        pendingMessages--;
        if (--inflightMessages <= 0) {
          inflightMessages = 0;
          for (const wake of inflightWaiters.splice(0)) wake();
        }
      }
    });
  });

  async function handleMessage(raw: unknown) {
    let msg: ClientMessage;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') return;

    // Flood guard (legit peak: ~15 inputs/s + ping + a few actions).
    if (client) {
      const now = monotonicNowMs();
      if (now - client.msgWindowStart > 1000) { client.msgWindowStart = now; client.msgCount = 0; }
      if (++client.msgCount > 90) { if (client.msgCount > 300) ws.terminate(); return; }
      client.lastSeen = now;
    }

    if (msg.type === 'create' || msg.type === 'join') {
      const nowMs = monotonicNowMs(); // join/create budget windows (round 38)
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
        if (!roomSpaceAvailable()) { sendError(ws, 'server-full', 'Máy chủ đang quá tải phòng. Hãy thử lại sau ít phút.'); return; }
        const chosen = typeof msg.code === 'string' && msg.code.trim()
          ? normalizeRoomCode(msg.code) : undefined;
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
        if (!ensureRoomSpace()) { sendError(ws, 'server-full', 'Máy chủ đang quá tải phòng. Hãy thử lại sau ít phút.'); return; }
        leaveCurrentRoom();
        const room = makeRoom(typeof msg.roomName === 'string' ? msg.roomName : '',
          code, msg.persistent !== false);
        const result = addPlayer(room, ws, msg.name, msg.avatar, msg.appearance);
        if ('client' in result) client = result.client;
        else { rooms.delete(room.code); sendError(ws, result.error, result.message); }
        return;
      }
      const code = normalizeRoomCode(msg.code);
      if (!isRoomCode(code)) { sendError(ws, 'bad-code', 'Mã phòng phải gồm 6 ký tự dễ đọc.'); return; }
      // A create for this code may still be awaiting its cloud check.
      // Wait for it explicitly, scaled to the configured Supabase
      // timeout (up to 10s): the old fixed 5s cap expired mid-check
      // when SUPABASE_TIMEOUT_MS>5s and only promise-adoption ordering
      // kept the guest from reading room-not-found before the create
      // landed. The guest must pend, never terminally fail, while the
      // room it was invited to is still being created.
      const waitPendingCreate = async () => {
        const deadline = monotonicNowMs() + (supa ? supa.timeoutMs + 2500 : 5000);
        while (pendingCreates.has(code) && !rooms.has(code) && monotonicNowMs() < deadline)
          await new Promise<void>(r => setTimeout(r, 50));
      };
      await waitPendingCreate();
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
      // A create for this code may have STARTED while our cloud lookup
      // was in flight (host slower to press create than the guest was
      // to join): pend for it instead of declaring the code unknown.
      if (!room && !cloudRecord && pendingCreates.has(code)) {
        await waitPendingCreate();
        room = rooms.get(code) || room;
      }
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
              allowVehicleSync: restore.version > cloudRecord.version
                && cloudRecord.players.some(p => p.host && p.tokenHash === presenterHash),
            });
          // Seat proof is not admission: restoreSeatProof also passes for
          // a non-member whose invented seat rides next to one real seat
          // copied from an exported backup. Applying their merge before
          // the lock/full checks below let a rejected joiner mutate the
          // room (mission/progress/version) and queue the poisoned record
          // back to Supabase. A presenter who will not be admitted gets
          // the trusted cloud record alone.
          const admitted = candidate.players.some(p => p.tokenHash === presenterHash)
            || (!candidate.locked && (candidate.players.length < MAX_PLAYERS
              || candidate.players.some(p => p.left)));
          if (!admitted) candidate = cloudRecord;
        } else candidate = cloudRecord || restore;
        if (!candidate) {
          sendError(ws, 'room-not-found', 'Không tìm thấy phòng. Kiểm tra lại mã, hoặc vào bằng máy/trình duyệt đã từng chơi phòng này để khôi phục.');
          return;
        }
        // Same room cap as create: forged backups for distinct codes must
        // not grow RAM/tick load without bound through the restore path.
        // Restoring an unknown room is room creation (disk + cloud row),
        // so it draws from the same per-IP creation budget.
        if (!createBudgetOk(ip, monotonicNowMs())) { sendError(ws, 'rate-limited', 'Tạo/khôi phục phòng quá nhiều lần. Hãy đợi một phút rồi thử lại.'); return; }
        if (!ensureRoomSpace()) { sendError(ws, 'server-full', 'Máy chủ đang quá tải phòng. Hãy thử lại sau ít phút.'); return; }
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
            && monotonicNowMs() - room.restoredAt < 10 * 60_000 && !room.dirtySinceRestore;
          candidate = guardClientRestoreOverKnown(
            mergeRoomRestoreData(knownRecord, candidate) || candidate,
            knownRecord, presenterHash, {
              allowHostFields: presenterIsFounding && backupNewer
                && restoreWindow && coversKnownSeats,
              allowSeatReplacement: presenterIsFounding && backupNewer
                && !anyoneConnected,
              allowVehicleSync: presenterIsFounding && backupNewer,
              // A trusted cloud row folded into the candidate may already
              // carry a version far above RAM; do not cap below it.
              maxVersion: Math.max(room.version + 1, usableCloud?.version ?? 0),
            });
          // Seat proof is not admission (see the cloud branch): a
          // non-member presenting one copied real seat + an invented seat
          // passes restoreSeatProof, and applying the merge before the
          // lock/full checks let a joiner who is about to be rejected
          // mutate mission/progress/vehicles and inflate the version.
          // Only a presenter who will actually enter (resuming seat, or
          // a free/claimable seat in an unlocked room) may merge a
          // client backup; otherwise only the trusted cloud row applies.
          const admitted = !!findByToken(ramRoom, msg.reconnectToken)
            || (!ramRoom.locked && (ramRoom.players.size < MAX_PLAYERS
              || [...ramRoom.players.values()].some(p => !p.connected && ramRoom.leftPlayers.has(p.id))));
          if (!admitted) candidate = usableCloud || null;
        }
        if (usableCloud) room.cloudVersion = Math.max(room.cloudVersion, usableCloud.version);
        if (candidate && candidate.version > room.version) {
          const trusted = !!usableCloud || restoreProven;
          if (trusted && (!anyoneConnected
            || (room.restoredAt && monotonicNowMs() - room.restoredAt < 10 * 60_000 && !room.dirtySinceRestore))) {
            applyRestore(room, candidate);
            restored = true;
          } else if (trusted) {
            applyMergedRecord(room, candidate);
          }
          if (trusted) { scheduleSave(); queueCloudSave(room, true); }
        } else if (candidate && candidate.version === room.version
          && (!!usableCloud || restoreProven)) {
          // Divergent equal-version copy (round 55): union the
          // monotonic parts instead of dropping its progress.
          if (applyEqualVersionUnion(room, candidate)) {
            scheduleSave(); queueCloudSave(room, true);
          }
        } else if (supa && !usableCloud && cloud.kind !== 'tombstone') {
          // Local-only room (pre-Supabase or cloud was down): migrate it up.
          queueCloudSave(room, true);
        }
      }
      // A lock is bypassed only by the token of a player already holding a
      // seat — never by merely presenting any non-empty token string.
      // Exception: this socket is already seated in this very room, which
      // proves the seat better than a token. Rejoining the same room on
      // the same socket without a token used to mint a second seat and
      // leave the first as a disconnected ghost holding the partner
      // slot forever.
      const effectiveToken = client && client.code === code
        ? client.token : msg.reconnectToken;
      const resuming = findByToken(room, effectiveToken);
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
      const result = addPlayer(room, ws, msg.name, msg.avatar, msg.appearance, effectiveToken, restored);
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
            if (monotonicNowMs() - client.lastLockAt >= 1000) {
              client.lastLockAt = monotonicNowMs();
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
          if (monotonicNowMs() - client.lastAppearanceSaveAt >= 2000) {
            client.lastAppearanceSaveAt = monotonicNowMs();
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
        const nowSignal = monotonicNowMs();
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
        // UTF-8 bytes, not UTF-16 chars: a 16k-char multi-byte SDP is
        // ~48KB on the wire and relayed ~3x the byte budget (round 32).
        client.signalBytes += Buffer.byteLength(JSON.stringify(data), 'utf8');
        if (client.signalBytes > MAX_SIGNAL_BYTES_PER_WINDOW) { signalLimited(); break; }
        const peer = [...room.clients.values()].find(c => c.playerId !== client!.playerId && room.players.get(c.playerId)?.connected);
        if (!peer) {
          // Never fake success: the sender must know it went nowhere. A bye
          // during teardown is the one silent case (peer already gone).
          // One notice per window, not one per ICE candidate: a peer
          // dropping mid-negotiation turned the candidate burst into a
          // toast burst (round 32). Shares the signal-notice throttle.
          if (data.kind !== 'bye' && nowSignal - client.lastSignalNoticeAt > 10000) {
            client.lastSignalNoticeAt = nowSignal;
            send(client, { type: 'notice', message: data.kind === 'waypoint' || data.kind === 'waypoint-clear'
              ? 'Đồng đội chưa kết nối nên chưa chia sẻ được điểm đến.'
              : 'Đồng đội chưa kết nối nên chưa gọi thoại được. Hãy đợi đồng đội vào phòng rồi thử lại.' });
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
        if (!housingRateOk(client)) {
          housingRateNotice(client);
          break;
        }
        // Guest accept supersedes a queued revoke for that home even
        // when the host is offline (round 58, see clearQueuedRevoke).
        if (data.kind === 'accept')
          clearQueuedRevoke(room, client.playerId, data.homeIndex);
        const peer = connectedPeer(room, client.playerId);
        if (!peer) {
          if (data.kind === 'invite') send(client, { type: 'notice', message: 'Đồng đội chưa kết nối nên chưa gửi được lời mời vào nhà.' });
          else if (data.kind === 'revoke' && queueHousingRevoke(room, client.playerId, data.homeIndex)) {
            room.updatedAt = Date.now(); scheduleSave(); queueCloudSave(room, true);
            send(client, { type: 'notice', message: 'Đồng đội đang mất kết nối — thu hồi sẽ gửi ngay khi bạn ấy nối lại.' });
          }
          break;
        }
        // Invite relay alone no longer clears a queued revoke (round
        // 58): only the guest's accept supersedes it, or a drop before
        // accepting resurrects the revoked pass. An unacked revoke
        // redelivering over a still-pending invite just forces a
        // re-invite — safe side of the trade.
        if (data.kind === 'revoke') {
          // Queue before relay even when live (round 55, see legacy
          // §H|rev|): retire on the guest's revoke-ack, redeliver on
          // rejoin meanwhile instead of losing the revoke to a drop.
          const queued = queueHousingRevoke(room, client.playerId, data.homeIndex);
          if (queued) {
            markDelivered(queued, peer);
            room.updatedAt = Date.now(); scheduleSave(); queueCloudSave(room, true);
          }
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
        const nowSnap = Date.now(); // wall: savedAt merge currency below
        if (monotonicNowMs() - client.lastRoomSnapshotAt < 1500) break; // client throttles to ~4s/20s
        // Stamp the throttle BEFORE sanitizing: invalid snapshots used
        // to skip the stamp, so a client could force a full 384KB
        // sanitize+merge attempt at the 90 msg/s flood cap.
        client.lastRoomSnapshotAt = monotonicNowMs();
        const incoming = sanitizeRoomWorldSnapshot(msg.snapshot);
        if (!incoming || (incoming.roomCode && incoming.roomCode !== room.code)) {
          send(client, { type: 'notice', message: 'Bản lưu tiến trình phòng không hợp lệ, đã bị chặn.' });
          break;
        }
        incoming.roomCode = room.code;
        // savedAt is merge currency (newer side wins vehicle states/config/
        // world/housing), and client clocks skew both ways: +23h won every
        // merge for a day (round 8), while a clock BEHIND the partner's
        // lost every merge forever — the partner's periodic snapshots kept
        // refreshing the stored stamp, so the skewed player's vehicle/
        // world/config edits never landed (round 32). The direct path is
        // a live seated client sending freshly generated state (stale
        // queued snapshots are dropped on reconnect), so server receipt
        // time is the honest currency: arrival order decides, skew-free.
        // Backup/restore merges keep their recorded savedAt (protocol
        // merge still refuses housing from an older snapshot). A stored
        // stamp already in the future (poisoned before this, or restored
        // from disk/cloud) is clamped so the room heals on this snapshot.
        incoming.savedAt = nowSnap;
        if (room.worldSnapshot && room.worldSnapshot.savedAt > nowSnap)
          room.worldSnapshot = { ...room.worldSnapshot, savedAt: nowSnap };
        const storedUid = room.worldSnapshot?.housing?.uid || '';
        const allowHousing = player.host
          || (!!storedUid && incoming.housing?.uid === storedUid);
        // Concurrent housing edits (round 41): wholesale arrival-wins
        // erased the partner's just-added furniture when this snapshot
        // was composed from the pre-edit base. Apply only this sender's
        // diff from their base onto the stored housing; the gated
        // wholesale merge below then carries the result. The sender's
        // base advances to what they actually sent (their local state),
        // never to the merged result they may not have applied yet.
        const sentHousing = incoming.housing
          ? JSON.parse(JSON.stringify(incoming.housing)) : null;
        if (allowHousing && room.worldSnapshot?.housing && incoming.housing) {
          const threeWay = mergeHousingThreeWay(
            room.housingBase.get(client.playerId) ?? null,
            room.worldSnapshot.housing, incoming.housing);
          if (threeWay) incoming.housing = threeWay;
        }
        room.housingBase.set(client.playerId, sentHousing);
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
          if (peer) {
            send(peer, { type: 'room-snapshot', snapshot: maskedWorldSnapshot(room, peer.playerId, merged) });
            // Seed a never-sent peer's base from the first housing they
            // are shown; later broadcasts must not advance it, or a
            // snapshot they composed before applying the broadcast
            // reads as deleting the partner's new furniture.
            if (!room.housingBase.get(peer.playerId) && merged.housing)
              room.housingBase.set(peer.playerId,
                JSON.parse(JSON.stringify(merged.housing)));
          }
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

let lastTick = monotonicNowMs();
let tickCount = 0;
setInterval(() => {
  tickCount++;
  const now = Date.now(); // wall: snapshot serverTime + soldUntil revive
  const mono = monotonicNowMs(); // durations: dt, weather hold, hide-seek, room age
  const dtSec = clamp((mono - lastTick) / 1000, 0, 1);
  lastTick = mono;
  // Map iteration tolerates deleting the current room mid-loop, so no
  // per-tick spread of every room (up to 200 persisted) is needed.
  for (const room of rooms.values()) {
   // One room's bad state must not crash the tick (and the process,
   // dropping every other room): isolate failures per room.
   try {
    let anyoneConnected = false;
    for (const p of room.players.values()) if (p.connected) { anyoneConnected = true; break; }
    if (anyoneConnected) retireStaleDeliveries(room, mono);
    if (anyoneConnected) {
      // Server is the world clock/weather authority; advance by real elapsed
      // time so interval drift does not change the day length. An empty
      // persistent room's world is frozen: tomorrow resumes where it left.
      room.world.time = (room.world.time + dtSec * WORLD_HOURS_PER_SECOND) % 24;
      // Same rotation pool/cadence as solo (mean ~280 s between picks):
      // the old 95 s pool flipped rain on/off every minute or two online
      // and could never produce 'mưa lớn' naturally.
      if (mono >= room.weatherHoldUntil && Math.random() < 1 - Math.exp(-dtSec / 280)) {
        room.world.weather = WEATHER_ROTATION[Math.floor(Math.random() * WEATHER_ROTATION.length)];
      }
    }
    if (room.hideSeek && mono >= room.hideSeek.until) room.hideSeek = undefined;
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
      if (hs && seeker && mono < hs.until) {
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
    if (!room.persistent && mono - room.created > 6 * 3600_000 && !anyoneConnected) rooms.delete(room.code);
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
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    // Second signal = operator/platform escalation: exit now instead of
    // being SIGKILLed mid-flush with no say in the matter.
    if (shuttingDown) { process.exit(0); }
    shuttingDown = true;
    void (async () => {
      // 1) Stop accepting: HTTP listener + WS upgrades refuse new work
      //    (verifyClient/health answer 503), existing keep-alive
      //    connections are closed once idle.
      try { http.close(); } catch { /* already closed */ }
      try { http.closeIdleConnections?.(); } catch { /* older runtime */ }
      try { wss.close(); } catch { /* already closed */ }
      // 2) Drain messages already received (queued behind a cloud-
      //    checked join on a socket chain) so a leave/progress/chop the
      //    server already accepted is not dropped unprocessed. Bounded:
      //    a message stuck in a 10s cloud lookup must not hang shutdown.
      if (inflightMessages > 0) {
        await Promise.race([
          new Promise<void>(resolve => inflightWaiters.push(resolve)),
          new Promise<void>(resolve => setTimeout(resolve, 2000)),
        ]);
      }
      // 3) Close sockets with 1001 (going away / restart) so clients
      //    reconnect immediately instead of detecting a dead TCP via
      //    watchdog; disconnect handlers queue their forced saves.
      for (const ws of wss.clients) {
        try { ws.close(1001, 'server-restart'); } catch { /* already gone */ }
      }
      const closeDeadline = monotonicNowMs() + 500;
      while (wss.clients.size > 0 && monotonicNowMs() < closeDeadline)
        await new Promise<void>(resolve => setTimeout(resolve, 25));
      for (const ws of wss.clients) { try { ws.terminate(); } catch { /* already gone */ } }
      // 4) Final persist + bounded cloud flush. A hung Supabase must
      //    not hang shutdown past the platform grace period; local
      //    disk + client backups already hold the state.
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      try { saveRooms(); } catch (err) {
        console.error('VELOURA: lỗi lưu snapshot phòng khi tắt:', err instanceof Error ? err.message : err);
      }
      await Promise.race([
        flushCloudSaves(true),
        new Promise<void>(resolve => setTimeout(resolve, 2000)),
      ]);
      process.exit(0);
    })().catch(() => process.exit(0));
  });
}

http.listen(PORT, () => {
  const addr = http.address();
  const bound = addr && typeof addr === 'object' ? addr.port : PORT;
  console.log(`VELOURA server http://localhost:${bound} ws://localhost:${bound}/ws`);
});
export { rooms, makeRoom, snapshot, persistenceStatus };
