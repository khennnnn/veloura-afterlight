import { isRoomCode, normalizeRoomCode, monotonicNowMs, parseTurnUrls, sanitizeRoomRestore, sanitizeRoomWorldSnapshot, sanitizeRoomSnapshot, sanitizeSignalData, sanitizeHousingData, sanitizeText, sanitizeDisplayName, mergeRoomRestoreData, ROOM_BACKUP_VERSION, isServerSplitNotice, type ClientMessage, type ServerMessage, type RoomSnapshot, type Appearance, type HousingSyncData, type RoomRestoreData, type RoomWorldSnapshotV1, type PersistenceMode } from '../../shared/protocol';

// ---------------------------------------------------------------------------
// NetClient — WebSocket room client.
//
// Hardening notes (Vòng B):
// - Every socket gets a generation number; events from a stale socket (the one
//   we closed to reconnect / create a new room / leave) are ignored, so an old
//   onclose can never schedule a reconnect that hijacks the new session.
// - Reconnect uses exponential backoff with jitter and stops after the
//   server's 2-minute seat grace (+margin) instead of retrying forever into a
//   room that no longer exists. A join rejection (full / locked / not found)
//   is terminal for that attempt and surfaces as status 'error'.
// - The reconnect token is stored with a timestamp and dropped once it is
//   older than the seat grace, so a stale token cannot bypass a locked room
//   as a brand-new player.
// - Non-input messages sent while the socket is down are queued (latest value
//   wins per type) and flushed after the join payload; inputs are dropped
//   because a fresher one follows 15×/s.
// - Artificial latency / packet-loss simulation applies to outbound inputs
//   and inbound snapshots/pongs, with monotonic scheduling so simulated
//   delay can never reorder packets.
// ---------------------------------------------------------------------------

export type NetStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';
type JoinMessage = Extract<ClientMessage, { type: 'create' } | { type: 'join' }>;

const SEAT_GRACE_MS = 120_000; // server keeps a disconnected seat this long
const TOKEN_TTL_MS = 115_000; // stop presenting the token just before grace ends
const RECONNECT_WINDOW_MS = 150_000; // non-persistent seat grace + margin
const PERSISTENT_RECONNECT_WINDOW_MS = 30 * 60_000; // persistent seat is held indefinitely; keep retrying through a long outage/server sleep
const WATCHDOG_MS = 20_000; // snapshots ~15×/s; 20s tolerates a weak-GPU main thread starving timers without masking a dead socket past the seat grace
const WELCOME_TIMEOUT_MS = 35_000; // generous: a busy main thread on weak GPUs delays socket events (observed >20s under software rendering)

function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* private mode: reconnect just won't survive refresh */ }
}
function storageRemove(key: string) {
  try { localStorage.removeItem(key); } catch { /* private mode */ }
}

export class NetClient {
  ws: WebSocket | null = null;
  playerId = '';
  code = '';
  reconnectToken = '';
  snapshot: RoomSnapshot | null = null;
  ping = 0;
  jitter = 0;
  connected = false;
  status: NetStatus = 'idle';
  lastError = '';
  reconnectAttempt = 0;
  lastMessageAt = 0;
  bytesIn = 0;
  bytesOut = 0;
  messages = 0;
  droppedSim = 0;
  artificialLatency = 0; // ms, one-way, applied in both directions
  artificialJitter = 0; // ms, uniform ± variation on the simulated delay (order preserved)
  packetLoss = 0; // 0..1, outbound inputs + inbound snapshots
  onSnapshot: (s: RoomSnapshot) => void = () => {};
  onNotice: (m: string) => void = () => {};
  onError: (m: string) => void = () => {};
  onSignal: (from: string, data: any) => void = () => {};
  onHousing: (from: string, data: HousingSyncData) => void = () => {};
  /** Shared RoomSnapshotV1 from the server (on join + peer updates). */
  onRoomSnapshot: (s: RoomWorldSnapshotV1, conflicts: string[]) => void = () => {};
  /** Fired after a dropped session resumes the same seat (not first join). */
  onReconnect: () => void = () => {};
  /** Fired when the connected teammate disconnects, leaves, or their seat
   *  changes hands (prev peer id, next peer id or ''). VoiceChat uses it
   *  to drop the stale peer connection so a returning/new teammate gets a
   *  fresh negotiation instead of media to a gone/replaced peer. */
  onPeerGone: (prevPeerId: string, nextPeerId: string) => void = () => {};
  private connectedPeerId = '';
  /** Incarnation of the current room (from snapshots); guards the
   *  per-code world-snapshot storage against a recreated room. */
  private roomEpoch = '';
  onStatus: (status: NetStatus, detail: string) => void = () => {};

  private generation = 0;
  private welcomed = false;
  private everWelcomed = false;
  private lastJoin: JoinMessage | null = null;
  private outbox: ClientMessage[] = [];
  private pingTimer = 0;
  private reconnectTimer = 0;
  private watchdogTimer = 0;
  private welcomeTimer = 0;
  private dropStartedAt = 0;
  /** Flap guard: a welcome resets reconnectAttempt, so a server that
   *  accepts then drops every few seconds (free-tier restart loop) was
   *  retried at the minimum 900ms forever — each retry a join + cloud
   *  fetch/save + partner notice. Short-lived connections escalate the
   *  backoff until one survives 20s. */
  private welcomedAt = 0;
  private flapStreak = 0;
  private tokenSavedAt = 0;
  private backupSavedAt = 0;
  private lastProgressKeys: string[] = [];
  private lastReservedStamps = new Map<string, number>();
  private backupVersion = -1;
  /** Join payload of a scheduled reconnect, so an 'online' event can fire
   *  it immediately instead of waiting out the backoff timer. */
  private pendingReconnectJoin: JoinMessage | null = null;
  /** Consecutive closes while the browser itself was offline: drives
   *  backoff only, never the pre-welcome retry budget. */
  private offlineStreak = 0;
  /** Classified pre-welcome failure hint from the /health probe below;
   *  a WebSocket error/1006 close alone cannot tell a captive portal
   *  (upgrade answered with an HTML login page) from DNS/TLS failure
   *  or a proxy that strips the upgrade. */
  private failureHint = '';
  private probeSeq = 0;
  /** room-not-found retries for a first join (round 41): the guest can
   *  legitimately arrive before the host pressed create (code agreed in
   *  advance, guest faster), and the server's room-not-found was
   *  terminal with no retry. Bounded backoff (~22s total) covers the
   *  host finishing create; a typo code still errors, just later. */
  private roomNotFoundRetries = 0;

  constructor() {
    // Browser offline/online: a dropped network otherwise leaves a
    // half-open socket that only the 20s watchdog notices, reconnect
    // attempts burn the pre-welcome retry budget while offline (terminal
    // error for a tunnel/elevator), and recovery waits out the backoff.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('offline', () => this.handleOffline());
      window.addEventListener('online', () => this.handleOnline());
    }
  }

  private browserOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  private handleOffline() {
    if (!this.lastJoin) return;
    this.lastError = 'Bạn đang ngoại tuyến. Kiểm tra kết nối mạng, game sẽ tự nối lại khi có mạng.';
    if (this.welcomed || this.connected) {
      // handleClose's first-attempt notice carries the offline wording.
      // Force the socket through the normal reconnect path now instead of
      // sitting half-open until the watchdog fires.
      const gen = this.generation;
      if (this.ws) this.ws.onclose = null; // we drive handleClose ourselves
      try { this.ws?.close(); } catch { /* noop */ }
      this.handleClose(gen);
    }
  }

  private handleOnline() {
    if (!this.lastJoin || !this.pendingReconnectJoin) return;
    const join = this.pendingReconnectJoin;
    this.pendingReconnectJoin = null;
    clearTimeout(this.reconnectTimer);
    // The offline stretch must not count against the seat-grace window:
    // the first post-online failure gets the normal retry budget
    // (handleClose does not increment reconnectAttempt while offline).
    this.dropStartedAt = monotonicNowMs();
    this.offlineStreak = 0;
    this.open(join);
  }

  /** Room was recreated from a backup on the last welcome. */
  restoredRoom = false;
  /** Current room is persistent (code reusable tomorrow). */
  persistentRoom = false;
  /** Server persistence backend for the current room, from welcome:
   *  'supabase' (durable cloud copy, rejoin from any browser) or 'local'
   *  (server disk + this browser's backup). 'unknown' before welcome or
   *  against an older server. UI may surface this; it never contains a
   *  Supabase URL/key — the browser holds no Supabase credential at all. */
  persistenceMode: PersistenceMode | 'unknown' = 'unknown';
  /** Latest shared RoomSnapshotV1 seen/sent for the current room. */
  lastRoomSnapshot: RoomWorldSnapshotV1 | null = null;
  private lastOutAt = 0; // monotonic schedule for simulated outbound delay
  private lastInAt = 0; // monotonic schedule for simulated inbound delay
  private encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  private setStatus(status: NetStatus, detail = '') {
    this.status = status;
    this.onStatus(status, detail);
  }

  private url(): string {
    const configured = String((import.meta as any).env?.VITE_WS_URL || '').trim();
    if (configured) {
      if (configured.startsWith('http://')) return 'ws://' + configured.slice(7);
      if (configured.startsWith('https://')) return 'wss://' + configured.slice(8);
      return configured;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws`;
  }

  connect(join: JoinMessage) {
    // Copy: the caller hands over its live appearance object, and a
    // later mutation must not silently rewrite the reconnect payload.
    this.lastJoin = { ...join, appearance: { ...join.appearance } };
    this.code = '';
    this.playerId = '';
    this.snapshot = null;
    this.welcomed = false;
    this.everWelcomed = false;
    this.reconnectAttempt = 0;
    this.offlineStreak = 0;
    this.dropStartedAt = 0;
    this.welcomedAt = 0;
    this.flapStreak = 0;
    this.lastError = '';
    this.restoredRoom = false;
    this.persistentRoom = false;
    this.persistenceMode = 'unknown';
    this.lastRoomSnapshot = null;
    this.outbox = [];
    // A reconnect scheduled for the PREVIOUS session must not survive
    // into this one: open() clears its timer, but pendingReconnectJoin
    // stayed set, so a later browser 'online' event reopened the old
    // room's join and hijacked the new session. Ping/sim schedules are
    // per-session too (stale ping skewed reconciliation thresholds, a
    // future lastInAt delayed the new room's first snapshots).
    this.pendingReconnectJoin = null;
    this.failureHint = '';
    this.roomNotFoundRetries = 0;
    this.probeSeq++;
    this.ping = 0;
    this.jitter = 0;
    this.lastInAt = 0;
    this.lastOutAt = 0;
    // Backup bookkeeping is per-room: carrying the previous room's version
    // could suppress the new room's first backup (equal version + throttle
    // window), and its progress keys would pollute the new room's backup.
    this.backupVersion = -1;
    this.backupSavedAt = 0;
    this.lastProgressKeys = [];
    this.lastReservedStamps = new Map();
    this.connectedPeerId = '';
    this.roomEpoch = '';
    this.setStatus('connecting');
    this.open(join);
  }

  /** Manual retry after a terminal error (room full/locked/gone, grace expired). */
  retry(): boolean {
    if (!this.lastJoin) return false;
    const join = this.code
      ? { type: 'join' as const, code: this.code, name: this.lastJoin.name, avatar: this.lastJoin.avatar, appearance: this.lastJoin.appearance }
      : this.lastJoin;
    this.connect(join);
    return true;
  }

  private open(join: JoinMessage) {
    const gen = ++this.generation;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.welcomeTimer);
    const old = this.ws;
    this.ws = null;
    try { old?.close(); } catch { /* already closed */ }
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url());
    } catch {
      this.failTerminal('Địa chỉ máy chủ phòng chơi không hợp lệ (VITE_WS_URL).');
      return;
    }
    this.ws = ws;
    this.welcomeTimer = setTimeout(() => {
      if (gen !== this.generation || this.welcomed) return;
      // Socket opened (or not) but the server never welcomed us: treat as a
      // dead connection so the normal reconnect / error path takes over.
      try { ws.close(); } catch { /* noop */ }
      this.handleClose(gen);
    }, WELCOME_TIMEOUT_MS) as any;

    ws.onopen = () => {
      if (gen !== this.generation) return;
      this.connected = true;
      this.lastMessageAt = performance.now();
      // Persistent room: present the long-lived seat token (no TTL — the
      // code must work tomorrow) and the local shared-state backup, so a
      // server that lost the room recreates it with the same code/state.
      const payload = join.type === 'join'
        ? {
            ...join,
            reconnectToken: this.reconnectToken || this.loadPersistentToken(join.code) || undefined,
            restore: join.restore || this.loadRoomBackup(join.code) || undefined,
          }
        : join;
      this.rawSend(payload);
      // Flush queued state messages (ready/lock/mic/appearance/interact/signal)
      // after the join payload so the server knows who we are first.
      const queued = this.outbox;
      this.outbox = [];
      for (const msg of queued) this.rawSend(msg);
      this.startPing(gen);
      this.startWatchdog(gen);
    };
    ws.onmessage = (ev) => {
      if (gen !== this.generation) return;
      this.lastMessageAt = performance.now();
      const text = String(ev.data);
      this.bytesIn += this.encoder ? this.encoder.encode(text).length : text.length;
      this.messages++;
      // Largest legit server frame is a room-snapshot/backup-class payload
      // (server caps its own at 384KB); anything bigger is not our server.
      if (text.length > 512 * 1024) return;
      let msg: ServerMessage;
      try { msg = JSON.parse(text) as ServerMessage; } catch { return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)
        || typeof (msg as { type?: unknown }).type !== 'string') return;
      // Simulated inbound network: delay snapshots/pongs, drop snapshots.
      // Welcome/error/notice/signal stay immediate so session state is sane.
      if ((msg.type === 'snapshot' || msg.type === 'pong') && (this.artificialLatency > 0 || this.artificialJitter > 0 || this.packetLoss > 0)) {
        if (msg.type === 'snapshot' && this.packetLoss > 0 && Math.random() < this.packetLoss) {
          this.droppedSim++;
          return;
        }
        if (this.artificialLatency > 0 || this.artificialJitter > 0) {
          const now = performance.now();
          // Jitter varies each packet's delay; the monotonic floor keeps
          // order while arrivals bunch and gap like a real jittery link.
          const delay = Math.max(0, this.artificialLatency + (Math.random() * 2 - 1) * this.artificialJitter);
          const at = Math.max(now + delay, this.lastInAt + 1);
          this.lastInAt = at;
          setTimeout(() => { if (gen === this.generation) this.deliver(msg); }, at - now);
          return;
        }
      }
      this.deliver(msg);
    };
    ws.onclose = (ev) => this.handleClose(gen, ev?.code);
    ws.onerror = () => {
      // onclose follows and drives reconnect; only report here if we have
      // never connected so the player is not left staring at a spinner.
      if (gen === this.generation && !this.everWelcomed && !this.code) {
        this.lastError = this.browserOffline()
          ? 'Bạn đang ngoại tuyến. Kiểm tra kết nối mạng, game sẽ tự nối lại khi có mạng.'
          : 'Không kết nối được máy chủ phòng chơi. Kiểm tra mạng rồi thử lại.';
      }
    };
  }

  private deliver(msg: ServerMessage) {
    if (msg.type === 'welcome') {
      // A welcome with a non-code code / oversized token would poison
      // localStorage keys and every later join; only accept server shape.
      if (!isRoomCode(msg.code) || typeof msg.playerId !== 'string'
        || !/^[A-Za-z0-9_-]{1,32}$/.test(msg.playerId)
        || typeof msg.reconnectToken !== 'string'
        || msg.reconnectToken.length < 1 || msg.reconnectToken.length > 128) return;
      msg = { ...msg, code: normalizeRoomCode(msg.code) };
      const wasReconnect = this.everWelcomed && this.code === msg.code;
      this.playerId = msg.playerId;
      this.code = msg.code;
      this.reconnectToken = msg.reconnectToken;
      this.welcomed = true;
      this.everWelcomed = true;
      this.roomNotFoundRetries = 0;
      this.welcomedAt = monotonicNowMs();
      this.reconnectAttempt = 0;
      this.offlineStreak = 0;
      this.dropStartedAt = 0;
      this.lastError = '';
      clearTimeout(this.welcomeTimer);
      this.saveToken();
      storageSet('veloura-last-room', msg.code);
      this.restoredRoom = msg.restored === true;
      this.persistentRoom = msg.persistent === true;
      this.persistenceMode = msg.persistence === 'supabase' || msg.persistence === 'local' ? msg.persistence : 'unknown';
      if (this.restoredRoom) {
        this.onNotice(`Phòng ${msg.code} đã được khôi phục từ bản lưu. Tiến trình chung vẫn còn nguyên.`);
      }
      this.setStatus('connected');
      if (wasReconnect) {
        // The server says whether the seat was actually resumed. After the
        // grace expires the same room code rejoins as a NEW player (new id,
        // fresh money/seat) — claiming "ghế vẫn được giữ" then would be a
        // lie, and voice must reset either way (old pc died with the drop).
        if (msg.resumed === false) {
          this.onNotice(`Đã vào lại phòng ${msg.code}, nhưng ghế cũ đã hết thời gian giữ nên bạn vào như người chơi mới.`);
        } else {
          this.onNotice(`Đã nối lại phòng ${msg.code}. Ghế của bạn vẫn được giữ.`);
        }
        this.onReconnect();
      }
    } else if (msg.type === 'snapshot') {
      const snap = sanitizeRoomSnapshot(msg);
      if (!snap || (this.code && snap.code !== this.code)) return;
      msg = snap;
      this.snapshot = msg;
      if (msg.roomEpoch) this.roomEpoch = msg.roomEpoch;
      if (msg.progressKeys) this.lastProgressKeys = msg.progressKeys;
      if (msg.reservedProgressStamps)
        this.lastReservedStamps = new Map(msg.reservedProgressStamps.map(s => [s.key, s.at]));
      // Keep the stored token fresh while connected so a refresh late in a
      // long session still reconnects inside the seat grace.
      if (performance.now() - this.tokenSavedAt > 20_000) this.saveToken();
      this.saveRoomBackup(msg);
      // Peer presence transition (disconnect / leave / seat claimed by a
      // new player between snapshots): notify before onSnapshot so voice
      // is back to 'ready' when Game's auto-call check runs for a new peer.
      const peerId = msg.players.find(p => p.id !== this.playerId && p.connected)?.id || '';
      if (peerId !== this.connectedPeerId) {
        const prevPeerId = this.connectedPeerId;
        this.connectedPeerId = peerId;
        if (prevPeerId) this.onPeerGone(prevPeerId, peerId);
      }
      this.onSnapshot(msg);
    } else if (msg.type === 'notice') {
      if (typeof msg.message === 'string') {
        const message = sanitizeText(msg.message, 500);
        // A throwing Game handler must not break the receive loop
        // (round 55): the exception used to escape ws.onmessage.
        // No ack either — credit is unconfirmed, so the server
        // redelivers the split on rejoin and Game dedupes.
        try { this.onNotice(message); } catch { return; }
        // Ack partner-split payments only AFTER the Game handler has
        // credited + persisted them (round 52): the server keeps the
        // split queued and redelivers it on rejoin until this ack, so
        // a drop/crash in between no longer loses the share. Game
        // dedupes redeliveries per attempt / sold vehicle.
        if (isServerSplitNotice(message))
          this.send({ type: 'interact', target: 'split-ack', action: 'split-ack',
            data: { message } });
      }
    } else if (msg.type === 'error') {
      if (typeof msg.message !== 'string') return;
      msg = { ...msg, message: sanitizeText(msg.message, 500, 'Máy chủ báo lỗi không rõ.') };
      if (!this.welcomed) {
        // Guest-before-host-create (round 41): a first join answered
        // room-not-found may simply predate the host's create. Retry
        // the same join a bounded number of times before going
        // terminal; every other rejection (full/locked/bad code) and
        // any post-welcome room loss stays terminal as before.
        if (!this.everWelcomed && this.lastJoin?.type === 'join'
          && msg.code === 'room-not-found' && this.roomNotFoundRetries < 5) {
          const delays = [1500, 2500, 4000, 6000, 8000];
          const delay = delays[this.roomNotFoundRetries++];
          if (this.roomNotFoundRetries === 1)
            this.onNotice('Chưa thấy phòng — có thể chủ phòng chưa tạo xong. Đang tự thử lại…');
          this.lastError = msg.message;
          this.connected = false;
          this.generation++; // invalidate the rejected socket
          clearTimeout(this.welcomeTimer);
          clearInterval(this.pingTimer);
          clearInterval(this.watchdogTimer);
          const ws = this.ws;
          this.ws = null;
          try { ws?.close(); } catch { /* noop */ }
          const join = this.lastJoin;
          this.pendingReconnectJoin = join;
          this.setStatus('connecting', 'Đang chờ chủ phòng tạo phòng…');
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            if (this.lastJoin !== join || this.welcomed) return;
            this.pendingReconnectJoin = null;
            this.open(join);
          }, delay) as any;
          return;
        }
        // Join/create rejected (full, locked, unknown code): terminal for
        // this attempt — do not auto-reconnect into the same rejection.
        this.failTerminal(msg.message);
      } else {
        this.onError(msg.message);
      }
    } else if (msg.type === 'pong') {
      if (typeof msg.t !== 'number' || !Number.isFinite(msg.t)) return;
      const rtt = Math.min(10000, Math.max(1, Math.round(performance.now() - msg.t)));
      this.jitter = Math.round(this.jitter * 0.8 + Math.abs(rtt - (this.ping || rtt)) * 0.2);
      this.ping = this.ping ? Math.round(this.ping * 0.65 + rtt * 0.35) : rtt;
    } else if (msg.type === 'signal') {
      const data = sanitizeSignalData(msg.data);
      if (data && typeof msg.from === 'string') this.onSignal(msg.from.slice(0, 32), data);
    } else if (msg.type === 'housing') {
      const data = sanitizeHousingData(msg.data);
      if (data && typeof msg.from === 'string') {
        try { this.onHousing(msg.from.slice(0, 32), data); } catch { return; }
        // Same ack-based retention as splits (round 52): a queued
        // revoke redelivers on join until acked or expired.
        if (data.kind === 'revoke')
          this.send({ type: 'interact', target: 'revoke-ack', action: 'revoke-ack',
            data: { homeIndex: data.homeIndex } });
      }
    } else if (msg.type === 'room-snapshot') {
      const snap = sanitizeRoomWorldSnapshot(msg.snapshot);
      if (snap && (!snap.roomCode || snap.roomCode === this.code)) {
        snap.roomCode = this.code;
        this.lastRoomSnapshot = snap;
        this.storeRoomWorld(this.code, snap, this.roomEpoch);
        this.onRoomSnapshot(snap, Array.isArray(msg.conflicts)
          ? msg.conflicts.filter((c): c is string => typeof c === 'string').slice(0, 16) : []);
      }
    }
  }

  private saveToken() {
    if (!this.code || !this.reconnectToken) return;
    this.tokenSavedAt = performance.now();
    storageSet('veloura-reconnect-' + this.code, JSON.stringify({ token: this.reconnectToken, at: Date.now() }));
    // Persistent seat token: no TTL, so the same code resumes the same
    // seat tomorrow. It is a bearer secret for this room only.
    storageSet('veloura-room-token-' + this.code, this.reconnectToken);
  }

  private loadPersistentToken(code: string): string {
    const token = storageGet('veloura-room-token-' + code) || '';
    return token.length <= 128 ? token : '';
  }

  /** Shared-state backup from a snapshot, kept per room code. Throttled:
   *  written on version change (the server bumps it on any shared-state
   *  change) or every 60s as a savedAt refresh. The old 10s same-version
   *  rewrite re-serialized ~100KB into localStorage forever while idle,
   *  for a backup whose only change was a fabricated savedAt. */
  private saveRoomBackup(s: RoomSnapshot) {
    if (!s.persistent || !s.code) return;
    // Hide-and-seek snapshots carry a dummy position for the hider (and
    // their vehicle): writing one would overwrite the real backup with
    // fake positions that a later restore would resurrect.
    if (s.players.some(p => p.hidden)) return;
    const now = performance.now();
    if (s.version === this.backupVersion && now - this.backupSavedAt < 60_000) return;
    this.backupVersion = s.version ?? -1;
    this.backupSavedAt = now;
    // Progress stamps must survive backup rewrites (round 50): the
    // snapshot only carries key NAMES, so stamping every key with
    // Date.now() made chop:/heist-bank: cooldown records in the backup
    // always look fresh — a restore from this backup restarted the
    // full cooldown from the restore moment. Reuse the stored backup's
    // stamp (same incarnation only); a key first seen now is stamped now.
    const prevBackup = this.loadRoomBackup(s.code);
    // World snapshot is stored per CODE but belongs to one incarnation
    // (round 52): a room recreated under the same code (new epoch) must
    // not embed the forgotten incarnation's shared progress into its
    // backup, or a later restore resurrects it. A prev backup from a
    // different epoch proves the stored world is stale even when it
    // predates epoch stamping.
    const incarnationChanged = !!(prevBackup?.epoch && s.roomEpoch
      && prevBackup.epoch !== s.roomEpoch);
    if (incarnationChanged) {
      storageRemove('veloura-room-world-' + s.code);
      storageRemove('veloura-room-world-epoch-' + s.code);
      if (this.lastRoomSnapshot?.roomCode === s.code) this.lastRoomSnapshot = null;
    }
    const world = incarnationChanged ? null : this.loadRoomWorld(s.code, s.roomEpoch);
    const prevProgress = new Map<string, { by: string; at: number }>();
    if (prevBackup && (!prevBackup.epoch || !s.roomEpoch || prevBackup.epoch === s.roomEpoch))
      for (const p of prevBackup.progress) prevProgress.set(p.key, { by: p.by, at: p.at });
    const backup: RoomRestoreData = {
      v: ROOM_BACKUP_VERSION, code: s.code, version: s.version ?? 0,
      ...(s.roomEpoch ? { epoch: s.roomEpoch } : {}),
      // Founding seat (round 47): live host flag migrates on promotion,
      // so without this a server-lost restore re-founded the room on
      // whoever happened to be host in the last snapshot. Pending
      // partner splits are deliberately absent: server-record only.
      ...(s.foundingHostId ? { foundingHostId: s.foundingHostId } : {}),
      savedAt: Date.now(), roomName: s.roomName, locked: s.locked,
      mission: s.mission,
      vehicles: s.vehicles.map(v => ({ ...v, speed: 0, steer: 0, driver: null, passenger: null })),
      world: s.world,
      // mech-* keys are per-attempt mechanic-sync dedupe ids: unique per
      // attempt, useless after a restore, and hundreds of them bloat the
      // backup toward the WebSocket payload cap. Real progress keys stay.
      progress: this.lastProgressKeys.filter(key => !key.startsWith('mech-'))
        .map(key => {
          const prev = prevProgress.get(key);
          // Server stamp wins for reserved cooldown keys: it is the
          // only source that sees a same-key refresh (second chop).
          const stamp = this.lastReservedStamps.get(key);
          return { key, by: prev?.by ?? '', at: stamp ?? prev?.at ?? Date.now() };
        }),
      players: s.players.filter(p => p.tokenHash).map(p => ({
        id: p.id, name: p.name, avatar: p.avatar, appearance: p.appearance,
        host: p.host, pos: p.pos, yaw: p.yaw, money: p.money, xp: p.xp,
        level: p.level, tokenHash: p.tokenHash!,
        ...(p.left ? { left: true } : {}),
      })),
      // Shared progress rides the same backup so export/import and the
      // join-restore path carry campaign/story/housing, not just seats.
      ...(world ? { worldSnapshot: world } : {}),
    };
    storageSet('veloura-room-backup-' + s.code, JSON.stringify(backup));
  }

  loadRoomBackup(code: string): RoomRestoreData | null {
    const raw = storageGet('veloura-room-backup-' + code);
    if (!raw || raw.length > 512 * 1024) return null;
    try {
      const data = sanitizeRoomRestore(JSON.parse(raw));
      if (!data || data.code !== code) return null;
      // The separately stored world snapshot can be newer than the one
      // embedded in the backup (milestone stored locally, crash before
      // the server merged it and bumped the room version). Export already
      // merged it; the join-restore path did not, so that milestone was
      // lost exactly in the server-lost-everything case the backup is for.
      const world = this.loadRoomWorld(code, data.epoch);
      if (world && (!data.worldSnapshot || world.savedAt > data.worldSnapshot.savedAt))
        data.worldSnapshot = world;
      return data;
    } catch { return null; }
  }

  /** Persist the shared world snapshot with its incarnation stamp
   *  (round 52). Unstamped legacy entries stay adoptable; a stamp that
   *  disagrees with the room/backup epoch marks the world as belonging
   *  to a forgotten incarnation of the same code. */
  private storeRoomWorld(code: string, snap: RoomWorldSnapshotV1, epoch: string) {
    storageSet('veloura-room-world-' + code, JSON.stringify(snap));
    if (epoch) storageSet('veloura-room-world-epoch-' + code, epoch);
    else storageRemove('veloura-room-world-epoch-' + code);
  }

  /** Latest locally stored shared RoomSnapshotV1 for a code, if any. */
  loadRoomWorld(code: string, epoch?: string): RoomWorldSnapshotV1 | null {
    const stamp = storageGet('veloura-room-world-epoch-' + code) || '';
    const expected = epoch || (code === this.code ? this.roomEpoch : '');
    if (stamp && expected && stamp !== expected) return null;
    if (this.lastRoomSnapshot && this.lastRoomSnapshot.roomCode === code
      && (!stamp || !expected || stamp === expected))
      return this.lastRoomSnapshot;
    const raw = storageGet('veloura-room-world-' + code);
    if (!raw || raw.length > 512 * 1024) return null;
    try {
      const snap = sanitizeRoomWorldSnapshot(JSON.parse(raw));
      return snap && (!snap.roomCode || snap.roomCode === code)
        ? { ...snap, roomCode: code } : null;
    } catch { return null; }
  }

  hasRoomBackup(code: string): boolean {
    return !!code && !!this.loadRoomBackup(code);
  }

  lastRoomCode(): string {
    const code = normalizeRoomCode(storageGet('veloura-last-room') || '');
    return isRoomCode(code) ? code : '';
  }

  /** Send the shared RoomSnapshotV1 (Game.roomSnapshot). Stored locally
   *  first so the next backup export/join-restore carries it even if the
   *  socket drops before the server merges it. */
  sendRoomSnapshot(snapshot: RoomWorldSnapshotV1): boolean {
    const snap = sanitizeRoomWorldSnapshot(snapshot);
    if (!snap || !this.code) return false;
    snap.roomCode = this.code;
    this.lastRoomSnapshot = snap;
    this.storeRoomWorld(this.code, snap, this.roomEpoch);
    return this.send({ type: 'room-snapshot', snapshot: snap });
  }

  /** Export the room backup as JSON text (share with the partner or keep
   *  as a file). Contains token HASHES only, never raw seat tokens — but
   *  treat it as private: it carries the full shared room state. */
  exportRoomBackup(code = this.code): string | null {
    const backup = code ? this.loadRoomBackup(code) : null;
    if (!backup) return null;
    const world = this.loadRoomWorld(backup.code);
    if (world && (!backup.worldSnapshot || world.savedAt > backup.worldSnapshot.savedAt))
      backup.worldSnapshot = world;
    return JSON.stringify(backup, null, 2);
  }

  /** Import a previously exported backup. Stores it locally; joining the
   *  returned code then restores the room if the server lost it. A newer
   *  local backup for the same code is never overwritten by an older one. */
  importRoomBackup(json: string): { ok: true; code: string; version: number } | { ok: false; error: string } {
    // Exported backups are <256KB by construction (cloud payload cap);
    // refuse oversized input before JSON.parse instead of after.
    if (typeof json !== 'string' || json.length > 512 * 1024)
      return { ok: false, error: 'File sao lưu quá lớn, không phải bản sao lưu phòng VELOURA.' };
    let data: RoomRestoreData | null = null;
    try { data = sanitizeRoomRestore(JSON.parse(json.replace(/^\uFEFF/, ''))); } catch { /* invalid JSON */ }
    if (!data) return { ok: false, error: 'File sao lưu phòng không hợp lệ.' };
    const existing = this.loadRoomBackup(data.code);
    if (existing?.epoch && data.epoch && existing.epoch !== data.epoch
      && existing.savedAt > data.savedAt) {
      return { ok: false, error: 'Bản sao lưu này thuộc một phòng cũ cùng mã (phòng đã được tạo lại), không ghi đè bản hiện tại.' };
    }
    // Version is only comparable within one incarnation: a room recreated
    // after forget (new epoch) restarts its version counter, so its newer
    // backup legitimately has a lower version than the old room's.
    const sameEpoch = !existing?.epoch || !data.epoch || existing.epoch === data.epoch;
    if (existing && sameEpoch && existing.version > data.version) {
      return { ok: false, error: `Bản sao lưu trong máy đã mới hơn (v${existing.version} > v${data.version}), không ghi đè.` };
    }
    // Same incarnation: merge instead of overwrite. An equal-version (or
    // newer-but-diverged) import used to silently drop progress keys /
    // shared milestones that only the local copy had — the exact data
    // the backup exists to preserve. Merge is progress-safe and keeps
    // the newer record's seats/housing.
    const stored = existing && sameEpoch
      ? (mergeRoomRestoreData(existing, data) || data) : data;
    storageSet('veloura-room-backup-' + data.code, JSON.stringify(stored));
    if (stored.worldSnapshot) {
      const existingWorld = this.loadRoomWorld(data.code, stored.epoch);
      if (!existingWorld || stored.worldSnapshot.savedAt >= existingWorld.savedAt)
        this.storeRoomWorld(data.code, stored.worldSnapshot, stored.epoch || '');
    }
    storageSet('veloura-last-room', data.code);
    return { ok: true, code: data.code, version: stored.version };
  }

  private loadToken(code: string): string {
    const raw = storageGet('veloura-reconnect-' + code);
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.token === 'string' && parsed.token.length <= 128) {
        // Older than the seat grace: the seat is gone, and presenting the
        // token would only bypass a locked room as a new player. Drop it.
        return Date.now() - Number(parsed.at || 0) <= TOKEN_TTL_MS ? parsed.token : '';
      }
    } catch { /* legacy plain-string token from an older build: accept once, rewritten on welcome */ }
    return raw.length <= 128 ? raw : '';
  }

  private failTerminal(message: string) {
    this.pendingReconnectJoin = null;
    this.lastError = message;
    this.connected = false;
    this.generation++; // invalidate the socket we are about to close
    clearTimeout(this.welcomeTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.watchdogTimer);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch { /* noop */ }
    this.setStatus('error', message);
    this.onError(message);
  }

  /** Classify a pre-welcome connection failure via the server's HTTP
   *  /health sibling of the WS URL. The browser WebSocket API exposes
   *  no failure detail (error + close 1006 for DNS, TLS, captive
   *  portal and proxy-stripped upgrades alike), so the player used to
   *  get one generic "kiểm tra mạng" for every cause. Outcomes:
   *  - /health answers our JSON ok, WS still fails: something between
   *    browser and server blocks the WebSocket upgrade (proxy /
   *    firewall / Wi-Fi filtering).
   *  - /health answers HTML or a redirect: captive portal / intercepting
   *    proxy is answering instead of the game server — log in to the
   *    Wi-Fi first.
   *  - /health 503 shuttingDown: server is restarting; retry shortly.
   *  - fetch itself throws: DNS / TLS / server unreachable (the browser
   *    cannot distinguish those three; a wrong device clock breaks TLS
   *    certificate validation, hence the hint). A cross-origin WS URL
   *    can also fail fetch on CORS alone, so an opaque no-cors retry
   *    separates "host reachable, upgrade/CORS blocked" from dead. */
  private async classifyConnectionFailure(): Promise<string> {
    if (this.browserOffline())
      return 'Bạn đang ngoại tuyến. Kiểm tra kết nối mạng, game sẽ tự nối lại khi có mạng.';
    if (typeof fetch !== 'function') return '';
    let health: URL;
    try {
      const wsUrl = new URL(this.url());
      health = new URL(wsUrl.toString());
      health.protocol = wsUrl.protocol === 'wss:' ? 'https:' : 'http:';
      health.pathname = /\/ws\/?$/.test(wsUrl.pathname)
        ? wsUrl.pathname.replace(/\/ws\/?$/, '/health') : '/health';
      health.search = ''; health.hash = '';
    } catch { return ''; }
    const probe = async (mode?: RequestMode): Promise<Response> => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 3000) : 0;
      try {
        return await fetch(health.toString(), {
          cache: 'no-store', ...(mode ? { mode } : {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
      } finally { if (timer) clearTimeout(timer); }
    };
    try {
      const res = await probe();
      const type = (res.headers?.get?.('content-type') || '').toLowerCase();
      if (type.includes('text/html') || res.redirected) {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        return 'Mạng Wi-Fi có thể đang chặn kết nối bằng trang đăng nhập (captive portal) hoặc proxy. Hãy mở trình duyệt đăng nhập Wi-Fi, hoặc đổi mạng, rồi bấm Thử lại.';
      }
      if (type.includes('json')) {
        const text = (await res.text()).slice(0, 4096);
        let body: any = null;
        try { body = JSON.parse(text); } catch { /* fall through */ }
        if (body?.shuttingDown)
          return 'Máy chủ phòng chơi đang khởi động lại. Đợi ít giây rồi bấm Thử lại.';
        if (res.ok && body?.ok === true)
          return 'Máy chủ phòng chơi vẫn phản hồi nhưng kết nối WebSocket bị chặn (proxy/tường lửa/Wi-Fi lọc kết nối). Hãy đổi mạng hoặc tắt VPN/proxy rồi bấm Thử lại.';
      } else {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
      }
      return `Máy chủ phòng chơi phản hồi lỗi HTTP ${res.status}. Đợi ít phút rồi bấm Thử lại.`;
    } catch {
      // CORS can fail a cross-origin probe against a healthy server;
      // an opaque no-cors response at least proves TCP/TLS/HTTP reach.
      const crossOrigin = typeof location !== 'undefined' && health.host !== location.host;
      if (crossOrigin) {
        try {
          await probe('no-cors');
          return 'Máy chủ phòng chơi có phản hồi nhưng kết nối WebSocket bị chặn (proxy/tường lửa/Wi-Fi lọc kết nối). Hãy đổi mạng hoặc tắt VPN/proxy rồi bấm Thử lại.';
        } catch { /* genuinely unreachable */ }
      }
      return 'Không kết nối được máy chủ phòng chơi (không phân giải được tên miền, lỗi chứng chỉ TLS, hoặc máy chủ đang tắt). Kiểm tra mạng và giờ hệ thống trên máy rồi bấm Thử lại.';
    }
  }

  private handleClose(gen: number, closeCode?: number) {
    if (gen !== this.generation) return; // stale socket, a newer session owns us
    // Server close 4001: a newer socket (second tab/device) took over
    // this seat. Auto-reconnecting would steal it back and the two
    // tabs would war forever (each welcome resets the backoff window).
    // Terminal here; the manual retry button can still reclaim the
    // seat at this tab if that is what the player actually wants.
    if (closeCode === 4001 && this.everWelcomed) {
      this.failTerminal('Phòng đã được mở ở tab hoặc máy khác nên phiên này đã dừng. Bấm Thử lại nếu muốn lấy lại ghế ở đây.');
      return;
    }
    // Idempotent per socket: the watchdog / welcome-timeout paths call
    // handleClose themselves after ws.close(), and the real onclose
    // event then fired it a second time for the same generation —
    // double-counting reconnectAttempt/flapStreak (burning the
    // pre-welcome retry budget twice as fast). Bumping the generation
    // also invalidates simulated-latency frames still in flight from
    // the dead socket, which otherwise delivered a stale snapshot
    // into the reconnecting session.
    this.generation++;
    this.connected = false;
    this.welcomed = false;
    clearInterval(this.pingTimer);
    clearInterval(this.watchdogTimer);
    clearTimeout(this.welcomeTimer);
    if (!this.lastJoin) { this.setStatus('idle'); return; }
    // While the browser itself is offline every attempt fails instantly;
    // that must not burn the retry budget or the seat-grace window into a
    // terminal error. Keep retrying (capped backoff) and let 'online'
    // fire the pending join at once.
    const offline = this.browserOffline();
    if (!offline && !this.code && !this.everWelcomed) {
      // Dropped before the first welcome (server down / wrong URL): retry a
      // few times with backoff, then surface a terminal error with retry UI.
      if (this.reconnectAttempt >= 4) {
        this.failTerminal(this.failureHint || this.lastError || 'Không kết nối được máy chủ phòng chơi. Kiểm tra mạng rồi bấm Thử lại.');
        return;
      }
    }
    if (!this.dropStartedAt) this.dropStartedAt = monotonicNowMs();
    // Persistent rooms hold the seat indefinitely (same code tomorrow), so
    // giving up after the 2-minute non-persistent grace — and claiming the
    // seat expired — is wrong there: keep retrying through a long outage
    // or a sleeping free-tier server waking up.
    const reconnectWindow = this.persistentRoom ? PERSISTENT_RECONNECT_WINDOW_MS : RECONNECT_WINDOW_MS;
    if (!offline && monotonicNowMs() - this.dropStartedAt > reconnectWindow) {
      this.failTerminal(this.persistentRoom
        ? 'Mất kết nối quá lâu. Bấm Thử lại để vào lại phòng, ghế của bạn vẫn được lưu.'
        : 'Mất kết nối quá lâu, ghế trong phòng đã hết thời gian giữ. Bấm Thử lại để vào lại phòng.');
      return;
    }
    if (this.welcomedAt) {
      const stableMs = monotonicNowMs() - this.welcomedAt;
      this.flapStreak = stableMs >= 20_000 ? 0 : Math.min(6, this.flapStreak + 1);
      this.welcomedAt = 0;
    }
    // Offline closes must not burn the pre-welcome retry budget: only
    // the terminal check was skipped before, so attempt kept growing
    // in a tunnel and the first transient failure after 'online' was
    // instantly terminal instead of getting the normal budget. (Not
    // resetting on 'online' either: a flapping network firing online
    // repeatedly against a dead server must still reach terminal.)
    if (offline) this.offlineStreak++;
    else this.reconnectAttempt++;
    this.setStatus('reconnecting');
    if (!offline && !this.code && !this.everWelcomed
      && this.reconnectAttempt === 2 && !this.failureHint) {
      const seq = ++this.probeSeq;
      void this.classifyConnectionFailure().then(msg => {
        if (seq === this.probeSeq && !this.everWelcomed && msg) {
          this.failureHint = msg;
          this.lastError = msg;
        }
      }).catch(() => { /* generic message stays */ });
    }
    if (offline ? this.offlineStreak === 1 : this.reconnectAttempt === 1) {
      this.onNotice(offline
        ? 'Mất mạng. Game sẽ tự nối lại phòng khi có mạng.'
        : this.code
          ? this.persistentRoom
            ? 'Mất kết nối máy chủ. Đang thử nối lại, ghế của bạn vẫn được lưu trong phòng.'
            : 'Mất kết nối máy chủ. Đang thử nối lại, ghế của bạn được giữ trong 2 phút.'
          : 'Chưa nối được máy chủ. Đang thử lại…');
    }
    const baseDelay = Math.min(8_000,
      900 * Math.pow(1.6, Math.max(0, this.reconnectAttempt - 1 + this.flapStreak + this.offlineStreak)));
    // Proportional jitter: both players drop together on a server restart,
    // and a flat <=250ms jitter kept their retries synchronized (join +
    // cloud-fetch thundering herd every backoff step).
    const delay = baseDelay + Math.random() * Math.min(1_000, baseDelay * 0.25);
    const join: JoinMessage = this.code
      ? { type: 'join', code: this.code, name: this.lastJoin.name, avatar: this.lastJoin.avatar, appearance: this.lastJoin.appearance }
      : this.lastJoin;
    // Drop stale queued signals/inputs from before the drop; state messages
    // (ready/lock/mic/appearance) are re-applied after the rejoin. Housing
    // invites/decor and mechanic progress are ephemeral too: replaying an
    // invite queued minutes ago (or a revoke overtaken by a newer invite)
    // after reconnect would surprise both players.
    this.outbox = this.outbox.filter((m) => m.type !== 'signal' && m.type !== 'input'
      && m.type !== 'housing' && m.type !== 'interact' && m.type !== 'room-snapshot');
    this.pendingReconnectJoin = join;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.pendingReconnectJoin = null;
      if (this.lastJoin) this.open(join);
    }, delay) as any;
  }

  private startPing(gen: number) {
    clearInterval(this.pingTimer);
    const tick = () => {
      if (gen === this.generation) this.send({ type: 'ping', t: performance.now(), lastPing: this.ping });
    };
    tick();
    this.pingTimer = setInterval(tick, 2000) as any;
  }

  private startWatchdog(gen: number) {
    clearInterval(this.watchdogTimer);
    // Two strikes: on a weak GPU the boot/shader slices can starve the
    // main thread past WATCHDOG_MS while snapshots queue up unprocessed
    // in the browser — closing on the first stale check then kills a
    // healthy socket (observed: host dropped to 'reconnecting' in the
    // lobby during boot, ready queued for over a minute). First stale
    // check only pings; queued messages get a full interval to land and
    // refresh lastMessageAt before we declare the socket half-open.
    let strikeAt = 0;
    this.watchdogTimer = setInterval(() => {
      if (gen !== this.generation || !this.connected) return;
      const now = performance.now();
      if (now - this.lastMessageAt <= WATCHDOG_MS) { strikeAt = 0; return; }
      if (!strikeAt) {
        strikeAt = now;
        this.send({ type: 'ping', t: now, lastPing: this.ping });
        return;
      }
      if (now - strikeAt < 4000) return; // let queued frames/pong land
      // Half-open socket (NAT timeout, sleep/wake): force the reconnect path.
      try { this.ws?.close(); } catch { /* noop */ }
      this.handleClose(gen);
    }, 2000) as any;
  }

  private rawSend(msg: ClientMessage) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    const s = JSON.stringify(msg);
    this.bytesOut += this.encoder ? this.encoder.encode(s).length : s.length;
    this.messages++;
    try { this.ws.send(s); return true; } catch { return false; }
  }

  send(msg: ClientMessage): boolean {
    // Keep the reconnect join payload current: a change that reached the
    // server before a drop was otherwise reverted on rejoin, because the
    // join carried the appearance from the original create/join and the
    // outbox only holds changes made while disconnected.
    if (msg.type === 'appearance' && this.lastJoin)
      this.lastJoin = { ...this.lastJoin, appearance: { ...msg.appearance } };
    if (msg.type === 'input' && this.packetLoss > 0 && Math.random() < this.packetLoss) {
      this.droppedSim++;
      return false;
    }
    // Inputs before welcome are useless and harmful: during a slow join
    // (Supabase lookup, pending create) the game streams 30Hz inputs that
    // queue on the server's per-socket chain behind the join, then burst
    // through its flood guard (dropped at >90/s, terminated at >300) and
    // apply stale pre-join positions. A fresher input follows 33ms after
    // welcome; seq gaps are fine (server accepts the first seq it sees).
    if (msg.type === 'input' && !this.welcomed) return false;
    // Ephemeral peer relay (voice signal / housing invite+decor) and
    // interact issued while a joined session is down would be replayed
    // stale after the reconnect — an old offer/ICE, a minutes-old
    // invite, or a theft-chop judged against the pre-drop server
    // position. This must hold while the reconnect socket is OPEN but
    // pre-welcome too: the server chain orders such frames behind the
    // join, so they still executed after the rejoin (the offline-only
    // check let exactly that window through). Before the first welcome
    // they may still queue (call/invite issued while the socket is
    // connecting flushes right after the join).
    if ((msg.type === 'signal' || msg.type === 'housing' || msg.type === 'interact')
      && this.everWelcomed && !this.welcomed)
      return false;
    if (this.ws?.readyState !== WebSocket.OPEN) {
      if (msg.type === 'input' || msg.type === 'ping') return false; // fresher one follows
      // Latest value wins for state-like messages.
      if (msg.type === 'ready' || msg.type === 'lock' || msg.type === 'mic' || msg.type === 'appearance' || msg.type === 'room-snapshot') {
        this.outbox = this.outbox.filter((m) => m.type !== msg.type);
      }
      if (this.outbox.length < 32) this.outbox.push(msg);
      return false;
    }
    if ((this.artificialLatency > 0 || this.artificialJitter > 0) && msg.type !== 'leave') {
      const now = performance.now();
      const delay = Math.max(0, this.artificialLatency + (Math.random() * 2 - 1) * this.artificialJitter);
      const at = Math.max(now + delay, this.lastOutAt + 1);
      this.lastOutAt = at;
      const gen = this.generation;
      setTimeout(() => { if (gen === this.generation) this.rawSend(msg); }, at - now);
      return true;
    }
    return this.rawSend(msg);
  }

  /** Typed housing guest-entry/decor sync; server relays peer-only. */
  sendHousing(data: HousingSyncData): boolean {
    return this.send({ type: 'housing', data });
  }

  create(name: string, avatar: string, appearance: Appearance, roomName: string) {
    this.reconnectToken = '';
    this.connect({ type: 'create', name, avatar, appearance, roomName: sanitizeDisplayName(roomName, 36, 'Căn cứ Ánh Dương') });
  }

  join(code: string, name: string, avatar: string, appearance: Appearance): boolean {
    const clean = normalizeRoomCode(code);
    if (!isRoomCode(clean)) {
      this.lastError = 'Mã phòng gồm 6 ký tự dễ đọc (không chứa 0, O, 1, I).';
      this.setStatus('error', this.lastError);
      this.onError(this.lastError);
      return false;
    }
    this.reconnectToken = this.loadToken(clean);
    this.connect({ type: 'join', code: clean, name, avatar, appearance });
    return true;
  }

  /** Leave the room. The persistent room + seat record stay saved for
   *  tomorrow unless forget=true (remove my record; last forget deletes
   *  the room). forget=true also clears this browser's token/backup/world
   *  copy for the code, so "rời hẳn" cannot resurrect it on next join.
   *  Returns whether the leave actually reached the socket: forget while
   *  disconnected/reconnecting used to clear the local token+backup and
   *  report success while the server kept the seat held forever (the
   *  token needed to ever delete it was gone). An undelivered forget
   *  keeps the local copy so the player can rejoin and forget for real,
   *  and the caller must not claim the seat was deleted. */
  leave(forget = false): boolean {
    const leavingCode = this.code;
    const wasOpen = this.ws?.readyState === WebSocket.OPEN;
    // Open socket: the leave frame is ordered after any in-flight join
    // on the server's per-socket chain, so it still lands. Connecting /
    // reconnecting / down: nothing reaches the server.
    const delivered = wasOpen;
    this.probeSeq++;
    this.failureHint = '';
    this.lastJoin = null;
    this.pendingReconnectJoin = null;
    this.generation++; // the close below must not schedule a reconnect
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.welcomeTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.watchdogTimer);
    if (wasOpen) this.rawSend({ type: 'leave', forget });
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch { /* noop */ }
    this.connected = false;
    this.welcomed = false;
    this.everWelcomed = false;
    this.code = '';
    this.playerId = '';
    this.snapshot = null;
    this.outbox = [];
    this.reconnectAttempt = 0;
    this.offlineStreak = 0;
    this.dropStartedAt = 0;
    this.restoredRoom = false;
    this.persistentRoom = false;
    this.persistenceMode = 'unknown';
    this.lastRoomSnapshot = null;
    this.backupVersion = -1;
    this.backupSavedAt = 0;
    this.lastProgressKeys = [];
    this.lastReservedStamps = new Map();
    this.connectedPeerId = '';
    this.roomEpoch = '';
    if (forget && leavingCode && delivered) {
      storageRemove('veloura-reconnect-' + leavingCode);
      storageRemove('veloura-room-token-' + leavingCode);
      storageRemove('veloura-room-backup-' + leavingCode);
      storageRemove('veloura-room-world-' + leavingCode);
      storageRemove('veloura-room-world-epoch-' + leavingCode);
      if (this.lastRoomCode() === leavingCode) storageRemove('veloura-last-room');
      this.reconnectToken = '';
    }
    this.setStatus('idle');
    // Without forget (or an undelivered forget), reconnectToken +
    // last-room stay in storage: "Phòng gần nhất" can rejoin tomorrow
    // with the same code/seat — and retry the forget while connected.
    return delivered;
  }
}

// ---------------------------------------------------------------------------
// VoiceChat — 1:1 WebRTC voice over the room signaling channel.
//
// - Mic is OFF by default; getUserMedia is only called from enable(), which
//   the UI only invokes on an explicit mic-button press.
// - Perfect negotiation (polite peer rolls back on offer collision), ICE
//   candidates queued until the remote description lands, ICE restart with
//   bounded retries on disconnected/failed.
// - Mute / deafen / volume / push-to-talk / proximity volume are independent
//   states; the server-visible mic flag always reflects the real track state.
// - TURN via VITE_TURN_URL (or VITE_TURN_URLS, comma-separated) +
//   VITE_TURN_USERNAME / VITE_TURN_CREDENTIAL. Note: anything in a VITE_ env
//   var ships to every browser — production TURN should use short-lived
//   credentials minted by a server, which this client cannot do alone.
// ---------------------------------------------------------------------------

export type VoiceState = 'off' | 'requesting' | 'ready' | 'connecting' | 'connected' | 'failed' | 'error';

/** Auto-call recall gate: the deterministic initiator calls once per peer,
 *  but a negotiation that times out (answer/ICE slower than the 15s window
 *  on a struggling device) drops VoiceChat back to 'ready' while the
 *  initiator still remembers having called — voice then stayed dead until
 *  a mic toggle/reconnect even though both mics were on. Recall is due
 *  when we are back in 'ready' for the same peer well past the negotiation
 *  window; Game clears its called-for marker so the next snapshot recalls. */
export function voiceRecallDue(state: VoiceState, calledFor: string, peerId: string,
  callAtMs: number, nowMs: number): boolean {
  return state === 'ready' && !!peerId && calledFor === peerId
    && callAtMs > 0 && nowMs - callAtMs > 20_000;
}

export class VoiceChat {
  pc: RTCPeerConnection | null = null;
  stream: MediaStream | null = null;
  remoteAudio: HTMLAudioElement | null = null;
  enabled = false;
  muted = false;
  deafened = false;
  speaking = false;
  remoteSpeaking = false;
  mode: 'party' | 'proximity' = 'party';
  ptt = false; // push-to-talk mode enabled (hold T); off = open mic
  volume = 0.85;
  state: VoiceState = 'off';
  lastError = '';
  turnConfigured = false;
  turnInvalid: string[] = []; // VITE_TURN_URL entries dropped as malformed
  negotiationTimeoutMs = 15_000; // offer/ICE must resolve within this
  icePairType = ''; // selected candidate pair type once connected (host/srflx/relay)
  relayCandidateSeen = false; // a TURN relay candidate was actually gathered
  deviceId = '';
  onSpeaking: (speaking: boolean, remoteSpeaking: boolean) => void = () => {};

  private pttActive = false;
  private proximityScale = 1;
  private enablePromise: Promise<boolean> | null = null;
  private enablePromiseGen = -1;
  // Bumped by disable(): an in-flight getUserMedia (enable/device switch)
  // that resolves after the player left must stop its fresh tracks
  // instead of resurrecting a live mic in the menu.
  private lifecycleGen = 0;
  private deviceGen = 0;
  private makingOffer = false;
  private ignoreOffer = false;
  // A remote offer is being answered right now: our own in-flight call
  // must yield to it instead of colliding / reporting 'error'.
  private answeringOffer = false;
  private answeredOfferAt = 0;
  private pendingIce: RTCIceCandidateInit[] = [];
  private pendingOffer: any = null;
  private restartAttempts = 0;
  private turnAuthError = false; // 401/403 seen: generic 701 must not overwrite it
  private restartTimer = 0;
  private negotiationTimer = 0;
  private lastRestartAt = Number.NEGATIVE_INFINITY;
  private statsTimer = 0;
  private lastMicSent: boolean | null = null;
  private audioCtx: AudioContext | null = null;
  private levelTimer = 0;
  private localAnalyser: AnalyserNode | null = null;
  private localAnalyserStream: MediaStream | null = null;
  private localAnalyserSource: MediaStreamAudioSourceNode | null = null;
  private remoteAnalyser: AnalyserNode | null = null;
  private remoteAnalyserStream: MediaStream | null = null;
  private remoteAnalyserSource: MediaStreamAudioSourceNode | null = null;

  constructor(private net: NetClient, private onState: (m: string) => void) {
    const parsed = parseTurnUrls(this.turnRaw());
    this.turnConfigured = parsed.urls.length > 0;
    this.turnInvalid = parsed.invalid;
    // A resumed seat means the old peer connection (if any) died with the
    // socket and the server reset our mic flag on disconnect. Drop the stale
    // pc so negotiation restarts cleanly and re-publish the real mic state;
    // otherwise voice stayed 'connected'/'failed' forever after a reconnect
    // and the teammate saw mic=false while we were talking.
    this.net.onReconnect = () => {
      // Even with the mic off, a queued offer/ICE from before the drop
      // belongs to a dead session: answering/flushing it after the
      // reconnect negotiated against a stale SDP (round 32).
      this.resetPeer(false);
      if (this.enabled) this.applyTrackState(true);
    };
    // Teammate disconnected / left / seat changed hands: our pc is media
    // to a gone or replaced peer. Without a reset it sat in
    // connected/connecting/failed, Game's auto-call only fires from
    // 'ready', and voice stayed dead when the teammate returned (or a
    // new partner claimed the seat) until a manual mic press.
    this.net.onPeerGone = (prevPeerId, nextPeerId) => {
      // Unconditional: with the mic off there is no pc to tear down,
      // but a queued pendingOffer/pendingIce from the departed peer
      // survived and was answered/flushed into the NEXT peer's
      // negotiation when the player later pressed Mic (round 32).
      // Exception: the new peer's offer can arrive before the snapshot
      // that announces the seat change — preserve that one (and its
      // queued ICE) across the reset instead of eating the call.
      const keepOffer = nextPeerId && this.pendingOffer?.from === nextPeerId
        ? this.pendingOffer : null;
      const keepIce = keepOffer ? this.pendingIce : [];
      this.resetPeer(false);
      if (keepOffer) { this.pendingOffer = keepOffer; this.pendingIce = keepIce; }
    };
  }

  get micLive(): boolean {
    return this.enabled && !this.muted && (!this.ptt || this.pttActive);
  }

  stateInfo() {
    return {
      state: this.state, enabled: this.enabled, micLive: this.micLive,
      muted: this.muted, deafened: this.deafened, volume: this.volume,
      mode: this.mode, ptt: this.ptt, speaking: this.speaking,
      remoteSpeaking: this.remoteSpeaking, turnConfigured: this.turnConfigured,
      turnCredentialsConfigured: !!(String(((import.meta as any).env || {}).VITE_TURN_USERNAME || '').trim()
        && String(((import.meta as any).env || {}).VITE_TURN_CREDENTIAL || '').trim()),
      turnInvalid: this.turnInvalid, icePairType: this.icePairType,
      relayCandidateSeen: this.relayCandidateSeen,
      ice: this.pc?.iceConnectionState || 'closed',
      signaling: this.pc?.signalingState || 'closed',
      lastError: this.lastError,
    };
  }

  private turnRaw(): string {
    const env = (import.meta as any).env || {};
    return String(env.VITE_TURN_URLS || env.VITE_TURN_URL || '');
  }

  private turnUrls(): string[] {
    // Malformed entries are dropped, never handed to RTCPeerConnection
    // (which throws on them) and never counted as TURN being configured.
    return parseTurnUrls(this.turnRaw()).urls;
  }

  private iceServers(): RTCIceServer[] {
    const env = (import.meta as any).env || {};
    const servers: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
    const turn = this.turnUrls();
    if (turn.length) {
      // Env values copied from a dashboard often carry stray whitespace; a
      // padded username/credential fails TURN auth (401) with no hint why.
      const username = String(env.VITE_TURN_USERNAME || '').trim();
      const credential = String(env.VITE_TURN_CREDENTIAL || '').trim();
      // A turn: URL without username+credential makes the RTCPeerConnection
      // constructor throw (measured in Chromium), killing voice entirely
      // instead of falling back to STUN. Omit the unusable TURN entry; the
      // missing-credential warning in enable() tells the operator why.
      if (username && credential) servers.push({ urls: turn, username, credential });
    }
    return servers;
  }

  async enable(): Promise<boolean> {
    if (this.enabled && this.state !== 'error') return true;
    // enabled=true but setupPeer failed (bad ICE config): pressing Mic again
    // must retry peer setup instead of reporting success with no pc, which
    // left voice dead until reload.
    if (this.enabled && this.state === 'error') {
      if (!this.setupPeer()) return false;
      this.state = 'ready';
      this.applyTrackState(true);
      return true;
    }
    if (this.enablePromise) {
      // disable() bumped the lifecycle while a permission prompt was
      // still pending, then the player pressed Mic again: returning
      // the doomed promise swallowed that press (mic stayed off).
      // Chain a fresh enable once the stale attempt settles, unless
      // another disable() lands first.
      if (this.enablePromiseGen !== this.lifecycleGen) {
        const gen = this.lifecycleGen;
        return this.enablePromise.then(() =>
          gen === this.lifecycleGen ? this.enable() : false);
      }
      return this.enablePromise;
    }
    this.enablePromiseGen = this.lifecycleGen;
    this.enablePromise = this.enableInner().finally(() => { this.enablePromise = null; });
    return this.enablePromise;
  }

  private async enableInner(): Promise<boolean> {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      this.state = 'error';
      this.lastError = 'Trò chuyện thoại cần kết nối HTTPS (hoặc localhost) để dùng mic.';
      this.onState(this.lastError + ' Game vẫn chơi bình thường.');
      return false;
    }
    this.state = 'requesting';
    const gen = this.lifecycleGen;
    let stream: MediaStream;
    try {
      stream = await this.acquireStream();
    } catch (err: any) {
      if (gen !== this.lifecycleGen) return false; // disabled while asking
      this.state = 'error';
      this.lastError = this.describeMicError(err);
      this.onState(this.lastError);
      return false;
    }
    if (gen !== this.lifecycleGen) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    this.stream = stream;
    this.enabled = true;
    this.state = 'ready';
    this.lastError = '';
    this.watchTrack();
    // A fresh track defaults to enabled=true: if setupPeer() fails
    // (bad ICE config) applyTrackState() never ran and a muted/PTT
    // mic stayed physically live behind an error message.
    stream.getAudioTracks().forEach((t) => { t.enabled = this.micLive; });
    if (!this.setupPeer()) return false;
    this.applyTrackState(true);
    this.startLevelMeter();
    this.onState(this.ptt
      ? 'Mic đã bật ở chế độ giữ phím T để nói.'
      : this.muted ? 'Mic đã cấp quyền nhưng đang tắt tiếng. Bấm Mic để nói.' : 'Mic đã bật. Đồng đội có thể nghe bạn.');
    if (this.turnInvalid.length) {
      this.lastError = `VITE_TURN_URL không hợp lệ (${this.turnInvalid.join(', ')}) nên đã bị bỏ qua; cần dạng turn:host:3478. Trò chuyện thoại chỉ dùng STUN, mạng NAT nghiêm ngặt có thể không nối được.`;
      this.onState(this.lastError);
    } else if (!this.turnConfigured) {
      // Not an error by itself; only matters on strict NAT. Surfaced in debug.
      this.lastError = 'Chưa cấu hình TURN (VITE_TURN_URL); mạng NAT nghiêm ngặt có thể không nối được trò chuyện thoại.';
    } else {
      const env = (import.meta as any).env || {};
      if (!String(env.VITE_TURN_USERNAME || '').trim() || !String(env.VITE_TURN_CREDENTIAL || '').trim()) {
        this.lastError = 'Đã cấu hình TURN nhưng thiếu VITE_TURN_USERNAME/VITE_TURN_CREDENTIAL; hầu hết máy chủ TURN sẽ từ chối cấp kết nối chuyển tiếp.';
        this.onState(this.lastError);
      }
    }
    return true;
  }

  private async acquireStream(): Promise<MediaStream> {
    const base: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (this.deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: this.deviceId } } });
      } catch (err: any) {
        if (err?.name !== 'OverconstrainedError' && err?.name !== 'NotFoundError') throw err;
        this.deviceId = ''; // chosen device vanished; fall back to default
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio: base });
  }

  private describeMicError(err: any): string {
    switch (err?.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Bạn đã từ chối quyền mic. Hãy cho phép mic trong cài đặt trình duyệt rồi bấm Mic lại. Game vẫn chơi bình thường.';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'Không tìm thấy micro trên máy này. Game vẫn chơi bình thường.';
      case 'NotReadableError':
      case 'AbortError':
        return 'Micro đang bận bởi ứng dụng khác. Đóng ứng dụng đó rồi bấm Mic lại.';
      default:
        return 'Không truy cập được mic. Game vẫn chơi bình thường, hãy kiểm tra quyền trình duyệt.';
    }
  }

  private watchTrack() {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    track.onended = () => {
      if (!this.enabled || this.stream?.getAudioTracks()[0] !== track) return;
      this.enabled = false;
      this.state = 'error';
      this.lastError = 'Micro đã bị ngắt (thiết bị rời máy). Bấm Mic để bật lại.';
      this.stream = null;
      if (this.speaking) { this.speaking = false; this.onSpeaking(false, this.remoteSpeaking); }
      // The level meter must not keep reading the dead stream after the
      // player re-enables the mic with a fresh one.
      this.detachLocalAnalyser();
      this.sendMic(false);
      this.onState(this.lastError);
    };
  }

  private setupPeer(): boolean {
    if (this.pc) {
      // Re-attach a fresh stream (device switch / re-enable) if needed.
      const track = this.stream?.getAudioTracks()[0];
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'audio');
      if (track && sender && sender.track !== track) sender.replaceTrack(track).catch(() => {});
      else if (track && !sender && this.stream) this.pc.addTrack(track, this.stream);
      return true;
    }
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: this.iceServers() });
    } catch {
      this.state = 'error';
      this.lastError = 'Không tạo được kết nối thoại (cấu hình ICE/TURN không hợp lệ). Kiểm tra VITE_TURN_URL rồi bấm Mic lại.';
      this.onState(this.lastError);
      return false;
    }
    this.pc = pc;
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream!));
    pc.onicecandidate = (e) => {
      if (this.pc !== pc) return; // stale pc: its ICE belongs to a dead session
      if (e.candidate) {
        if (e.candidate.type === 'relay') this.relayCandidateSeen = true;
        this.net.send({ type: 'signal', data: { kind: 'ice', candidate: e.candidate.toJSON() } });
      }
    };
    pc.onicecandidateerror = (e: any) => {
      // TURN auth/quota failures surface here (e.g. 401/403) long before ICE
      // gives up; record them so 'failed' is diagnosable, not mysterious.
      // Once media is connected, a stray STUN 701 from a server that was
      // never needed must not overwrite diagnostics with a fake problem.
      // A TURN auth failure (401/403) is the actionable diagnosis; a later
      // generic STUN 701 must not bury it (measured in two-context E2E).
      if (this.pc === pc && e?.errorCode && this.state !== 'connected') {
        if (e.errorCode === 401 || e.errorCode === 403) this.turnAuthError = true;
        if (!this.turnAuthError || e.errorCode === 401 || e.errorCode === 403) {
          this.lastError = `ICE/TURN lỗi ${e.errorCode}${e.url ? ` (${e.url})` : ''}: ${e.errorText || 'không cấp được candidate'}.`;
        }
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.iceConnectionState === 'failed') this.restartIce();
      else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        clearTimeout(this.negotiationTimer);
        this.pollIcePair(pc);
        // ICE restart on a live connection: connectionState may never leave
        // 'connected', so onconnectionstatechange never fires and state
        // would stick at 'connecting' (measured in two-context E2E).
        if (pc.connectionState === 'connected' && this.enabled) this.state = 'connected';
      }
    };
    pc.ontrack = (e) => {
      if (this.pc !== pc) return; // stale pc must not resurrect remote audio
      const stream = e.streams?.[0] || new MediaStream([e.track]);
      if (!this.remoteAudio) {
        this.remoteAudio = document.createElement('audio');
        this.remoteAudio.autoplay = true;
        (this.remoteAudio as any).playsInline = true;
        document.body.appendChild(this.remoteAudio);
      }
      this.remoteAudio.srcObject = stream;
      this.applyVolume();
      this.attachRemoteAnalyser(stream);
      this.remoteAudio.play().catch(() => {
        this.onState('Trình duyệt chặn tự phát tiếng đồng đội. Bấm vào game một lần để nghe đồng đội.');
      });
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        this.state = 'connected';
        this.restartAttempts = 0;
        clearTimeout(this.restartTimer);
        clearTimeout(this.negotiationTimer);
        this.pollIcePair(pc);
        this.onState('Trò chuyện thoại đã kết nối.');
      } else if (s === 'disconnected') {
        this.state = 'connecting';
        this.onState('Kết nối thoại đang chập chờn, đang thử nối lại…');
        clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (this.pc === pc && pc.connectionState !== 'connected') this.restartIce();
        }, 3000) as any;
      } else if (s === 'failed') {
        this.restartIce();
      } else if (s === 'closed') {
        this.state = this.enabled ? 'ready' : 'off';
      }
    };
    return true;
  }

  /** Selected candidate-pair type (relay proves TURN actually carried media). */
  private pollIcePair(pc: RTCPeerConnection) {
    const read = async () => {
      try {
        const stats: any = await pc.getStats();
        let pair: any = null;
        stats.forEach((r: any) => { if (r.type === 'candidate-pair' && (r.selected || r.nominated) && r.state === 'succeeded') pair = r; });
        if (pair) {
          const local = stats.get(pair.localCandidateId);
          if (local?.candidateType) this.icePairType = local.candidateType;
        }
      } catch { /* stats are diagnostics only */ }
    };
    void read();
    clearInterval(this.statsTimer);
    this.statsTimer = setInterval(() => {
      if (this.pc !== pc || pc.connectionState !== 'connected') { clearInterval(this.statsTimer); return; }
      void read();
    }, 5000) as any;
  }

  /** Offer sent / answer sent but ICE never resolves: do not sit in
   *  'connecting' forever (strict NAT without TURN, or peer never enables
   *  mic). Awaiting-answer times out back to 'ready' so a later call can
   *  retry; ICE-checking timeout goes through bounded ICE restart to an
   *  honest 'failed'. Never reports 'connected' without the real event. */
  private armNegotiationTimeout(pc: RTCPeerConnection) {
    clearTimeout(this.negotiationTimer);
    this.negotiationTimer = setTimeout(() => {
      if (this.pc !== pc || !this.enabled || this.state === 'connected') return;
      // Media never dropped (ICE restart on a live connection): the timer
      // must not trigger a spurious extra restart against a working pair.
      if (pc.connectionState === 'connected') { this.state = 'connected'; return; }
      // ICE-restart budget already exhausted: 'failed' is terminal until the
      // player presses Mic again. The timer armed by the last restart offer
      // must not flip it back to 'ready' with a misleading "peer hasn't
      // answered" message (and auto-recall would loop against strict NAT).
      if (this.state === 'failed') return;
      if (pc.signalingState === 'have-local-offer') {
        this.resetPeer(false);
        this.state = 'ready';
        this.lastError = 'Đồng đội chưa bật mic hoặc chưa trả lời cuộc gọi thoại. Bấm Mic để gọi lại khi đồng đội sẵn sàng.';
        this.onState(this.lastError);
      } else {
        this.restartIce();
      }
    }, this.negotiationTimeoutMs) as any;
  }

  private restartIce() {
    if (!this.pc || !this.enabled) return;
    // iceConnectionState and connectionState both report failure; one
    // restart per window so a single failure cannot burn the whole budget.
    if (monotonicNowMs() - this.lastRestartAt < 2000) return;
    this.lastRestartAt = monotonicNowMs();
    if (this.restartAttempts >= 3) {
      this.state = 'failed';
      // Chromium does not reliably surface TURN 401s via
      // onicecandidateerror (measured): "TURN configured but no relay
      // candidate ever gathered" is the actionable wrong-credential /
      // unreachable-TURN diagnosis.
      this.lastError = !this.turnConfigured
        ? 'Kết nối thoại chưa qua được NAT của mạng này. Cần cấu hình TURN (VITE_TURN_URL) cho bản phát hành.'
        : !this.relayCandidateSeen
          ? 'Kết nối thoại không nối được và không nhận được kết nối chuyển tiếp từ TURN. Kiểm tra VITE_TURN_USERNAME/VITE_TURN_CREDENTIAL và máy chủ TURN.'
          : 'Kết nối thoại không nối được dù đã thử lại. Kiểm tra mạng/tường lửa của hai máy.';
      this.onState(this.lastError);
      return;
    }
    this.restartAttempts++;
    this.state = 'connecting';
    this.call(true).catch(() => {});
  }

  /** Start (or restart) negotiation. Answers a queued remote offer first. */
  async call(iceRestart = false): Promise<boolean> {
    if (!this.enabled) {
      const ok = await this.enable();
      if (!ok) return false;
    }
    if (this.pendingOffer && !iceRestart) {
      const offer = this.pendingOffer;
      this.pendingOffer = null;
      if (monotonicNowMs() - (offer.at || 0) <= 45_000) {
        await this.handleOffer(offer.data, offer.from);
        return true;
      }
      // Stale offer: fall through and place a fresh call instead.
    }
    if (!this.setupPeer()) return false;
    const pc = this.pc!;
    // Manual re-call after 'failed'/'error' can find the last ICE-restart
    // offer still unanswered (have-local-offer). Returning false here left
    // voice dead: the mic button reported success, auto-call only fires
    // from 'ready', and every later press hit the same wall. Roll the stale
    // offer back below and place a fresh call. An offer genuinely in flight
    // ('connecting') still returns false instead of colliding with itself.
    const recallAfterFailure = !iceRestart
      && (this.state === 'failed' || this.state === 'error')
      && pc.signalingState === 'have-local-offer';
    if (pc.signalingState !== 'stable' && !iceRestart && !recallAfterFailure) return false;
    // A manual re-call after 'failed' gets a fresh ICE-restart budget;
    // otherwise the first new failure would re-fail instantly.
    if (!iceRestart) { this.restartAttempts = 0; this.lastRestartAt = Number.NEGATIVE_INFINITY; this.turnAuthError = false; }
    const callStartedAt = monotonicNowMs();
    try {
      this.makingOffer = true;
      this.state = 'connecting';
      if ((iceRestart || recallAfterFailure) && pc.signalingState === 'have-local-offer') {
        // setLocalDescription(offer) throws in have-local-offer; the old code
        // landed in terminal 'error' and voice never retried. Roll back first.
        await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
      } else if (iceRestart && pc.signalingState !== 'stable') {
        return false; // have-remote-offer: answering it is the way forward
      }
      const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      // A peer offer arrived while createOffer was in flight and is being
      // answered (polite peer): yield instead of colliding with it, or
      // sending a redundant second offer right after our answer.
      if (this.answeringOffer || this.answeredOfferAt >= callStartedAt
        || pc.signalingState !== 'stable') return false;
      await pc.setLocalDescription(offer);
      this.net.send({ type: 'signal', data: { kind: 'offer', sdp: pc.localDescription, restart: iceRestart } });
      // ICE restart while media is live: connectionState stays 'connected'
      // and no state-change event will restore us from 'connecting'.
      if (pc.connectionState === 'connected') this.state = 'connected';
      this.armNegotiationTimeout(pc);
      return true;
    } catch {
      // Peer gone / mic disabled mid-negotiation (resetPeer closed this
      // pc while a rollback/createOffer was in flight, so it rejected):
      // the reset already put us in 'ready'/'off'. Overwriting that
      // with 'error' killed auto-call when the teammate returned —
      // Game only auto-calls from 'ready'. Same when our offer lost the
      // perfect-negotiation collision and the peer's offer is being
      // answered instead: that is progress, not an error.
      if (pc !== this.pc || this.answeringOffer
        || pc.signalingState === 'have-remote-offer') return false;
      this.state = 'error';
      this.lastError = 'Không tạo được kết nối thoại. Bấm Mic để thử lại.';
      this.onState(this.lastError);
      return false;
    } finally {
      // A stale call must not clear a newer call's makingOffer flag
      // (perfect-negotiation collision detection reads it).
      if (pc === this.pc) this.makingOffer = false;
    }
  }

  async handleSignal(data: any, from = '') {
    if (!data || typeof data !== 'object') return;
    try {
      if (data.kind === 'offer') {
        if (!this.enabled) {
          // Never grab the mic uninvited: queue the offer, the player opts in
          // with the mic button, which answers it via call(). The offer
          // expires: if the peer dropped without a bye, answering a stale
          // SDP minutes later only burns ICE restarts into 'failed'.
          this.pendingOffer = { data, from, at: monotonicNowMs() };
          this.onState('Đồng đội mời trò chuyện thoại. Bấm nút Mic để tham gia.');
          return;
        }
        await this.handleOffer(data, from);
      } else if (data.kind === 'answer') {
        const pc = this.pc;
        if (pc && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(data.sdp);
          // Reset + a fresh pc during the await: flushing the old
          // session's ICE into it / arming its negotiation timer
          // would sabotage the new negotiation.
          if (pc !== this.pc) return;
          await this.flushIce();
          if (pc === this.pc) this.armNegotiationTimeout(pc); // now waiting on ICE, not answer
        }
        // Stale/duplicate answers are ignored, not fatal.
      } else if (data.kind === 'ice' && data.candidate) {
        if (this.pc?.remoteDescription) {
          try { await this.pc.addIceCandidate(data.candidate); }
          catch { if (!this.ignoreOffer) { /* candidate for a dead m-line */ } }
        } else if (this.pendingIce.length < 64) {
          this.pendingIce.push(data.candidate);
        }
      } else if (data.kind === 'bye') {
        this.resetPeer(false);
        this.onState('Đồng đội đã tắt trò chuyện thoại.');
      }
    } catch {
      // A malformed/stale signal must never break the game loop.
      this.lastError = 'Nhận tín hiệu thoại không hợp lệ, đã bỏ qua.';
    }
  }

  private async handleOffer(data: any, from: string) {
    if (!this.setupPeer()) return;
    const pc = this.pc!;
    // Perfect negotiation: deterministic polite peer by player id.
    const polite = !from || !this.net.playerId || this.net.playerId < from;
    const collision = this.makingOffer || pc.signalingState !== 'stable';
    this.ignoreOffer = collision && !polite;
    if (this.ignoreOffer) return; // our offer wins; peer will answer it
    this.answeringOffer = true;
    try {
      // Rollback is only legal outside 'stable': when the collision is
      // just our createOffer still in flight (makingOffer, still stable)
      // rolling back threw InvalidStateError, the peer offer was dropped
      // as "invalid", and both sides then ignored each other's offers
      // until the negotiation timeout. Accept the remote offer directly;
      // the in-flight call yields via answeringOffer.
      if (collision && pc.signalingState !== 'stable')
        await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
      if (pc !== this.pc) return; // reset mid-negotiation: pc is closed/stale
      try {
        await pc.setRemoteDescription(data.sdp);
      } catch (err) {
        // Our own offer landed between the check above and this call:
        // roll it back and accept the peer's offer (polite peer).
        if (pc !== this.pc) return;
        if (pc.signalingState !== 'have-local-offer') throw err;
        await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
        if (pc !== this.pc) return;
        await pc.setRemoteDescription(data.sdp);
      }
      if (pc !== this.pc) return;
      await this.flushIce();
      if (pc !== this.pc) return;
      const answer = await pc.createAnswer();
      if (pc !== this.pc) return;
      await pc.setLocalDescription(answer);
      if (pc !== this.pc) return;
      // Answering an ICE-restart offer on a live connection: media never
      // dropped, so do not regress to 'connecting' waiting for an event
      // that will never fire.
      this.state = pc.connectionState === 'connected' ? 'connected' : 'connecting';
      this.answeredOfferAt = monotonicNowMs();
      this.net.send({ type: 'signal', data: { kind: 'answer', sdp: pc.localDescription } });
      this.armNegotiationTimeout(pc);
    } finally {
      if (pc === this.pc) this.answeringOffer = false;
    }
  }

  private async flushIce() {
    const pc = this.pc;
    if (!pc?.remoteDescription) return;
    const queued = this.pendingIce;
    this.pendingIce = [];
    for (const candidate of queued) {
      // Reset + fresh pc mid-flush: the rest of this queue belongs to
      // the dead session, not the new negotiation.
      if (pc !== this.pc) return;
      try { await pc.addIceCandidate(candidate); } catch { /* stale candidate */ }
    }
  }

  /** Tear down the peer connection but keep the mic (peer left / said bye). */
  resetPeer(sendBye = true) {
    clearTimeout(this.restartTimer);
    clearTimeout(this.negotiationTimer);
    clearInterval(this.statsTimer);
    this.icePairType = '';
    this.relayCandidateSeen = false;
    if (sendBye && this.pc) this.net.send({ type: 'signal', data: { kind: 'bye' } });
    try { this.pc?.close(); } catch { /* noop */ }
    this.pc = null;
    this.pendingIce = [];
    this.pendingOffer = null;
    this.makingOffer = false;
    this.ignoreOffer = false;
    this.answeringOffer = false;
    this.restartAttempts = 0;
    // The remote analyser kept the dead peer's stream alive and the
    // level meter kept reading it (ducking could stick on a ghost).
    try { this.remoteAnalyserSource?.disconnect(); } catch { /* noop */ }
    this.remoteAnalyser = null;
    this.remoteAnalyserStream = null;
    this.remoteAnalyserSource = null;
    if (this.remoteSpeaking) { this.remoteSpeaking = false; this.onSpeaking(this.speaking, false); }
    if (this.remoteAudio) this.remoteAudio.srcObject = null;
    this.state = this.enabled ? 'ready' : 'off';
  }

  private sendMic(live: boolean) {
    if (this.lastMicSent === live) return;
    this.lastMicSent = live;
    this.net.send({ type: 'mic', mic: live });
  }

  private applyTrackState(force = false) {
    const live = this.micLive;
    this.stream?.getAudioTracks().forEach((t) => { t.enabled = live; });
    // Notify, not just clear: the level meter compares against the
    // already-cleared flag and would never fire onSpeaking, leaving
    // the speaking indicator (and duck consumers) stuck on.
    if (!live && this.speaking) {
      this.speaking = false;
      this.onSpeaking(false, this.remoteSpeaking);
    }
    if (force) this.lastMicSent = null;
    this.sendMic(live);
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.applyTrackState();
  }

  setDeafened(d: boolean) {
    this.deafened = d;
    if (d && this.remoteSpeaking) {
      this.remoteSpeaking = false;
      this.onSpeaking(this.speaking, false);
    }
    this.applyVolume();
    this.onState(d ? 'Đã tắt tiếng đồng đội.' : 'Đã bật lại tiếng đồng đội.');
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.85));
    this.applyVolume();
  }

  setMode(mode: 'party' | 'proximity') {
    this.mode = mode;
    if (mode === 'party') this.proximityScale = 1;
    this.applyVolume();
  }

  /** Distance to the teammate in metres; only used in proximity mode. */
  setProximity(distance: number | null) {
    if (this.mode !== 'proximity') return;
    this.proximityScale = distance === null || !Number.isFinite(distance)
      ? 1
      : Math.max(0, Math.min(1, 1.15 - distance / 45));
    this.applyVolume();
  }

  private applyVolume() {
    if (!this.remoteAudio) return;
    const v = this.deafened ? 0 : Math.max(0, Math.min(1, this.volume * this.proximityScale));
    this.remoteAudio.volume = v;
    this.remoteAudio.muted = this.deafened;
  }

  setPttMode(on: boolean) {
    this.ptt = on;
    this.pttActive = false;
    this.applyTrackState();
    if (this.enabled) this.onState(on ? 'Giữ phím T để nói.' : 'Mic mở liên tục (khi không tắt tiếng).');
  }

  setPtt(active: boolean) {
    if (!this.ptt || this.pttActive === active) return;
    this.pttActive = active;
    this.applyTrackState();
  }

  async listDevices(): Promise<{ deviceId: string; label: string }[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Micro ${i + 1}` }));
    } catch {
      return [];
    }
  }

  async setDevice(deviceId: string): Promise<boolean> {
    this.deviceId = deviceId;
    if (!this.enabled) return true; // applied on next enable()
    const gen = this.lifecycleGen;
    const devGen = ++this.deviceGen;
    try {
      const fresh = await this.acquireStream();
      if (gen !== this.lifecycleGen || devGen !== this.deviceGen || !this.enabled) {
        fresh.getTracks().forEach((t) => t.stop());
        return false;
      }
      // Fresh tracks default to enabled=true: a muted/PTT mic went
      // live for the whole replaceTrack() await (and stayed live if
      // it rejected, since applyTrackState sat after the await).
      fresh.getAudioTracks().forEach((t) => { t.enabled = this.micLive; });
      const old = this.stream;
      this.stream = fresh;
      this.watchTrack();
      const track = fresh.getAudioTracks()[0];
      const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'audio');
      try {
        if (sender && track) await sender.replaceTrack(track);
      } catch (err) {
        // A newer device switch already assigned its stream: rolling
        // back to `old` would clobber it. Just drop this stale stream.
        if (devGen !== this.deviceGen && this.stream !== fresh) {
          fresh.getTracks().forEach((t) => t.stop());
          return false;
        }
        // Roll back: sender still carries the old track, so keep that
        // stream (and its mute state) instead of leaking it live.
        if (gen === this.lifecycleGen && this.enabled) {
          this.stream = old;
          this.watchTrack();
          fresh.getTracks().forEach((t) => t.stop());
          this.applyTrackState(true);
        } else {
          fresh.getTracks().forEach((t) => t.stop());
          old?.getTracks().forEach((t) => t.stop());
        }
        throw err;
      }
      if (gen !== this.lifecycleGen || !this.enabled) {
        // Disabled during replaceTrack: disable() stopped the fresh
        // stream it saw; the old one must not leak live either.
        old?.getTracks().forEach((t) => t.stop());
        return false;
      }
      if (devGen !== this.deviceGen && this.stream !== fresh) {
        // A newer switch superseded this one while replaceTrack was in
        // flight, but this stale track just landed on the sender (and
        // the newer switch may already have stopped it as its `old`):
        // point the sender back at the current stream's track or the
        // mic goes silent behind a successful "Đã đổi micro".
        const current = this.stream?.getAudioTracks()[0];
        if (sender && current && sender.track !== current)
          await sender.replaceTrack(current).catch(() => {});
        fresh.getTracks().forEach((t) => t.stop());
        return false;
      }
      old?.getTracks().forEach((t) => t.stop());
      this.applyTrackState(true);
      this.startLevelMeter();
      this.onState('Đã đổi micro.');
      return true;
    } catch (err: any) {
      this.lastError = this.describeMicError(err);
      this.onState(this.lastError);
      return false;
    }
  }

  private ensureAudioCtx(): AudioContext | null {
    try {
      if (!this.audioCtx) {
        const Ctor = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctor) return null;
        this.audioCtx = new Ctor();
      }
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  private analyserFor(stream: MediaStream):
    { analyser: AnalyserNode; source: MediaStreamAudioSourceNode } | null {
    const ctx = this.ensureAudioCtx();
    if (!ctx) return null;
    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      return { analyser, source };
    } catch {
      return null;
    }
  }

  private detachLocalAnalyser() {
    try { this.localAnalyserSource?.disconnect(); } catch { /* noop */ }
    this.localAnalyser = null;
    this.localAnalyserStream = null;
    this.localAnalyserSource = null;
  }

  private attachRemoteAnalyser(stream: MediaStream) {
    if (this.remoteAnalyserStream !== stream) {
      try { this.remoteAnalyserSource?.disconnect(); } catch { /* noop */ }
      const attached = this.analyserFor(stream);
      this.remoteAnalyser = attached?.analyser ?? null;
      this.remoteAnalyserSource = attached?.source ?? null;
      this.remoteAnalyserStream = attached ? stream : null;
    }
    this.startLevelMeter();
  }

  private startLevelMeter() {
    // (Re)attach whenever the mic stream changed — device switch or
    // re-enable after the track ended — even if the meter timer is already
    // running; otherwise speaking detection reads a stopped stream forever.
    if (this.stream && this.localAnalyserStream !== this.stream) {
      this.detachLocalAnalyser();
      const attached = this.analyserFor(this.stream);
      this.localAnalyser = attached?.analyser ?? null;
      this.localAnalyserSource = attached?.source ?? null;
      this.localAnalyserStream = attached ? this.stream : null;
    }
    if (this.levelTimer) return;
    const buf = new Uint8Array(256);
    const level = (analyser: AnalyserNode | null) => {
      if (!analyser) return 0;
      analyser.getByteTimeDomainData(buf as any);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      return Math.sqrt(sum / buf.length);
    };
    this.levelTimer = setInterval(() => {
      const speaking = this.micLive && level(this.localAnalyser) > 0.03;
      const remoteSpeaking = !this.deafened && level(this.remoteAnalyser) > 0.03;
      if (speaking !== this.speaking || remoteSpeaking !== this.remoteSpeaking) {
        this.speaking = speaking;
        this.remoteSpeaking = remoteSpeaking;
        this.onSpeaking(speaking, remoteSpeaking);
      }
    }, 160) as any;
  }

  disable() {
    this.lifecycleGen++;
    // Notify while the socket is still up; Game calls this before net.leave().
    if (this.pc) this.net.send({ type: 'signal', data: { kind: 'bye' } });
    this.sendMic(false);
    this.lastMicSent = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.enabled = false;
    this.pttActive = false;
    if (this.speaking || this.remoteSpeaking) {
      this.speaking = false;
      this.remoteSpeaking = false;
      this.onSpeaking(false, false);
    }
    this.detachLocalAnalyser();
    try { this.remoteAnalyserSource?.disconnect(); } catch { /* noop */ }
    this.remoteAnalyser = null;
    this.remoteAnalyserStream = null;
    this.remoteAnalyserSource = null;
    clearInterval(this.levelTimer);
    this.levelTimer = 0;
    if (this.audioCtx) { this.audioCtx.close().catch(() => {}); this.audioCtx = null; }
    this.resetPeer(false);
    this.state = 'off';
  }
}
