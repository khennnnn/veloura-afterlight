// VELOURA life systems: clothing shop/wardrobe, health/hospital/respawn,
// wanted level, dirty money and the fictional co-op bank heist catalogue.
// Pure data + rules (no THREE, no DOM) so unit tests can verify economy,
// cooldowns and save migration without a browser. Everything here is an
// original fictional game system: no real-world crime instructions, no
// copied names/assets from any commercial game.
//
// Save compatibility: state rides in `save.life` (unknown field). The save
// system spreads unknown fields through store+migrate, and normalizeLife()
// validates field-by-field, so old saves (no `life`) and corrupt saves both
// load safely with defaults.

import { defaultAppearance, sanitizeAppearance, type Appearance } from '../../shared/protocol';

export interface BankDef {
  id: string; name: string; district: string; x: number; z: number;
  /** Fictional payout range in dirty xu before approach/integrity scaling. */
  payout: number; guards: number; vaultSteps: number; cooldownSec: number;
  escape: { x: number; z: number }[]; launder: { x: number; z: number; label: string };
  variant: string;
}

// Round-13 crime-economy rebalance (see tests/economy-round13-crime.test.ts
// for the before/after hourly model): legal repeat income is capped at
// ~4,200 xu/h (content.ts REPEAT_FARM_CAP_PER_HOUR), but the old bank
// rotation (6,500/9,000/13,000 dirty on 25/30/40-min cooldowns) converted
// to ~28-38k clean/h and bought the 98,000-xu villa in ~3h. Payouts and
// cooldowns below, plus the progressive launder fee, put perfect stealth
// at ~2.2x legal, perfect combined crime (heist+chop) at ~2.9x, and loud
// or sloppy play at/below legal. Theft stays available from chapter 1 and
// heists keep their existing unlock; only the money math changed.
// Round-33C redistribution: the easiest bank (1 guard, 3 vault steps)
// had the highest clean xu/hour on cooldown (stealth ghost 2,488/h vs
// 2,441 mid / 2,450 hardest; loud 1,588 vs 1,356 hardest), so risk was
// paid backwards. Cooldowns 2700->3000 (easy) and 4200->3900 (hard)
// keep the rotation dirty/hour within 1% of the round-13 model while
// stealth clean/hour now rises with guards/vault steps
// (~2,239 / 2,441 / 2,639) and loud no longer favours the easy bank.
export const BANKS: BankDef[] = [
  {
    id: 'bank-anh-duong', name: 'Ngân hàng Ánh Dương', district: 'Trung Tâm Ánh Dương',
    x: 34, z: 12, payout: 4800, guards: 2, vaultSteps: 4, cooldownSec: 3300,
    escape: [{ x: 62, z: 40 }, { x: 92, z: 58 }, { x: 48, z: 44 }],
    launder: { x: -185, z: 41, label: 'Tiệm cầm đồ hẻm Vĩnh An' },
    variant: 'Chi nhánh trung tâm: camera dày, đường thoát qua phố đi bộ đông người.',
  },
  {
    id: 'bank-vinh-an', name: 'Quỹ tín dụng Vĩnh An', district: 'Phố Cũ Vĩnh An',
    x: -185, z: 30, payout: 3600, guards: 1, vaultSteps: 3, cooldownSec: 3000,
    escape: [{ x: -196, z: 66 }, { x: -188, z: 52 }, { x: -170, z: 48 }],
    launder: { x: 212, z: -52, label: 'Kho cảng Đông Thành' },
    variant: 'Quỹ nhỏ trong phố cũ: ít bảo vệ nhưng hẻm hẹp, dễ bị chặn hai đầu.',
  },
  {
    id: 'bank-cang', name: 'Ngân hàng Cảng Đông Thành', district: 'Cảng Đông Thành',
    x: 225, z: -85, payout: 6800, guards: 3, vaultSteps: 5, cooldownSec: 3900,
    escape: [{ x: 205, z: -52 }, { x: 150, z: -20 }, { x: 92, z: 58 }],
    launder: { x: -220, z: 185, label: 'Nhà vườn An Bình' },
    variant: 'Két cảng lớn nhất thành phố: nhiều bảo vệ, đường thoát dài qua kho container.',
  },
];

export interface HospitalDef { id: string; name: string; x: number; z: number; }
export const HOSPITALS: HospitalDef[] = [
  { id: 'hospital-center', name: 'Bệnh viện Vịnh Dương', x: 62, z: 40 },
  { id: 'clinic-oldtown', name: 'Phòng khám Vĩnh An', x: -170, z: 48 },
];

export interface ClothingItem {
  id: string; name: string; slot: 'shirt' | 'pants' | 'shoes' | 'hat' | 'glasses' | 'backpack' | 'accessory';
  price: number; level: number;
  /** Appearance fields applied when worn (synced to partner via appearance). */
  patch: Record<string, string | number>;
  /** How much this item helps a disguise (heist stealth detection relief). */
  disguise: number; desc: string;
}

export const CLOTHING_SHOP = { id: 'shop-fashion', name: 'Thời trang Sông Lam', x: -14, z: 48 };

export const CLOTHING: ClothingItem[] = [
  { id: 'shirt-tee-white', name: 'Áo thun trắng', slot: 'shirt', price: 180, level: 1, patch: { shirt: '#f2efe8' }, disguise: 0, desc: 'Cơ bản, dễ phối.' },
  { id: 'shirt-hoodie-teal', name: 'Hoodie xanh ngọc', slot: 'shirt', price: 650, level: 1, patch: { shirt: '#2e7f7a' }, disguise: 1, desc: 'Áo nỉ xanh ngọc, kín đáo hơn áo thun.' },
  // Price/disguise ladder per slot must not strictly dominate: the
  // jacket at 1,200/disguise 2 was beaten on price, level and disguise
  // by the 900/3 uniform, and cargo pants at 780/1 by the 560/1 black
  // pants (round 42). Jacket now sits between hoodie (650/1) and
  // uniform (900/3); cargo reads as workwear, disguise 2. The suit and
  // watch stay prestige cosmetics — priced for the look, disguise is
  // not their selling point, and their desc must not promise a
  // mechanic (no venue gate reads the suit).
  { id: 'shirt-jacket-black', name: 'Áo khoác đen', slot: 'shirt', price: 780, level: 2, patch: { shirt: '#23262b' }, disguise: 2, desc: 'Phong cách phố đêm.' },
  { id: 'shirt-uniform', name: 'Đồng phục kỹ thuật', slot: 'shirt', price: 900, level: 2, patch: { shirt: '#5a6b7a' }, disguise: 3, desc: 'Trông như nhân viên bảo trì.' },
  { id: 'shirt-suit', name: 'Vest lịch lãm', slot: 'shirt', price: 2600, level: 3, patch: { shirt: '#3a3f5c' }, disguise: 2, desc: 'Vest cắt gọn cho dịp trang trọng.' },
  { id: 'pants-jeans', name: 'Quần jeans xanh', slot: 'pants', price: 320, level: 1, patch: { pants: '#2c4a73' }, disguise: 0, desc: 'Bền, chạy nhảy thoải mái.' },
  { id: 'pants-cargo', name: 'Quần túi hộp', slot: 'pants', price: 780, level: 2, patch: { pants: '#5c5a44' }, disguise: 2, desc: 'Quần túi hộp kiểu đồ nghề, trông như thợ đi làm.' },
  { id: 'pants-black', name: 'Quần đen ôm', slot: 'pants', price: 560, level: 1, patch: { pants: '#1d1f24' }, disguise: 1, desc: 'Ít nổi bật ban đêm.' },
  { id: 'shoes-sneaker', name: 'Giày sneaker trắng', slot: 'shoes', price: 420, level: 1, patch: { shoes: '#f5f5f5' }, disguise: 0, desc: 'Êm chân khi chạy bộ.' },
  { id: 'shoes-runner', name: 'Giày chạy đỏ', slot: 'shoes', price: 980, level: 2, patch: { shoes: '#c73e3a' }, disguise: 0, desc: 'Đỏ nổi bật, phong cách thể thao.' },
  { id: 'shoes-boots', name: 'Bốt da nâu', slot: 'shoes', price: 1100, level: 2, patch: { shoes: '#6b4a2f' }, disguise: 1, desc: 'Đi đèo, đi cảng đều ổn.' },
  { id: 'hat-cap', name: 'Mũ lưỡi trai', slot: 'hat', price: 240, level: 1, patch: { hat: 1 }, disguise: 1, desc: 'Che nắng, che mặt một phần.' },
  { id: 'hat-beanie', name: 'Mũ len', slot: 'hat', price: 300, level: 1, patch: { hat: 3 }, disguise: 2, desc: 'Ấm và kín đáo.' },
  { id: 'hat-helmet', name: 'Mũ bảo hiểm', slot: 'hat', price: 850, level: 2, patch: { hat: 4 }, disguise: 3, desc: 'An toàn khi lái xe, khó nhận diện.' },
  { id: 'glasses-sun', name: 'Kính râm', slot: 'glasses', price: 380, level: 1, patch: { glasses: 2 }, disguise: 2, desc: 'Ngầu và khó bị nhớ mặt.' },
  { id: 'glasses-clear', name: 'Kính cận tròn', slot: 'glasses', price: 260, level: 1, patch: { glasses: 1 }, disguise: 0, desc: 'Phong cách thư sinh.' },
  { id: 'backpack-city', name: 'Balo thành phố', slot: 'backpack', price: 700, level: 1, patch: { backpack: 1 }, disguise: 0, desc: 'Đựng đồ nghề hằng ngày.' },
  { id: 'backpack-duffel', name: 'Túi trống lớn', slot: 'backpack', price: 1400, level: 3, patch: { backpack: 2 }, disguise: 1, desc: 'Túi trống lớn, hợp phong cách đi xa.' },
  { id: 'accessory-watch', name: 'Đồng hồ dây da', slot: 'accessory', price: 1600, level: 3, patch: { accessory: 1 }, disguise: 0, desc: 'Điểm nhấn lịch lãm.' },
  { id: 'accessory-mask', name: 'Khẩu trang vải', slot: 'accessory', price: 150, level: 1, patch: { accessory: 2 }, disguise: 2, desc: 'Che nửa mặt, rất phổ biến ở chợ.' },
];

export type TheftVehicleKind = 'motorbike' | 'scooter' | 'sportbike' | 'dirtbike'
  | 'sedan' | 'hatchback' | 'suv' | 'pickup' | 'sportscar' | 'supercar'
  | 'truck' | 'delivery';
export interface StolenVehicleRecord {
  id: string; kind: TheftVehicleKind; source: 'parked' | 'traffic';
  sourceId: string; plate: string; color: string; ownerName: string;
  x: number; z: number; yaw: number; condition: number; heat: number;
  stolenAt: number; alarm: boolean; witnesses: number;
}
export interface ChopShopDef { id: string; name: string; x: number; z: number; district: string; }
export const CHOP_SHOPS: ChopShopDef[] = [
  { id: 'chop-port', name: 'Kho tháo xe cảng Đông Thành', x: 205, z: -52, district: 'Cảng Đông Thành' },
  { id: 'chop-oldtown', name: 'Xưởng kín hẻm Vĩnh An', x: -196, z: 66, district: 'Phố Cũ Vĩnh An' },
];
export const THEFT_VEHICLE_PRICES: Record<TheftVehicleKind, number> = {
  motorbike: 4200, scooter: 6800, sportbike: 28500, dirtbike: 16400,
  sedan: 38000, hatchback: 29500, suv: 62000, pickup: 54000,
  sportscar: 118000, supercar: 260000, truck: 47000, delivery: 34000,
};

export interface LifeState {
  health: number; injured: boolean;
  dirtyMoney: number; wanted: number; wantedAt: number;
  /** Last outfit-change wanted cooldown (anti spam-wear exploit). */
  wantedCoolAt: number;
  wardrobe: string[]; worn: string[];
  /** Outfit presets: worn item ids + full appearance snapshot (manual
   *  colours included). Snapshot is optional for pre-round-9 saves. */
  presets: { name: string; items: string[]; appearance?: Appearance }[];
  heistLastAt: Record<string, number>; heistDone: number; heistGhost: number;
  /** Recent heist attempt ids already paid/confiscated (anti-duplicate). */
  heistAttempts: string[];
  launderLastAt: number; deaths: number; revives: number; treated: number;
  title: string;
  /** Fictional vehicle-theft loop. Hot vehicles are never legal garage
   *  property: they keep their plate/heat until chopped, impounded or
   *  abandoned long enough to be recovered by the owner/police. */
  stolenVehicles: Record<string, StolenVehicleRecord>;
  vehicleLockouts: Record<string, number>;
  soldVehicles: Record<string, number>;
  theftDone: number; theftFailed: number; theftBusted: number; chopDone: number;
  theftLastAt: number; chopLastAt: number;
}

export const defaultLife = (): LifeState => ({
  health: 100, injured: false, dirtyMoney: 0, wanted: 0, wantedAt: 0, wantedCoolAt: 0,
  wardrobe: [], worn: [], presets: [], heistLastAt: {}, heistDone: 0, heistGhost: 0,
  heistAttempts: [],
  launderLastAt: 0, deaths: 0, revives: 0, treated: 0, title: '',
  stolenVehicles: {}, vehicleLockouts: {}, soldVehicles: {},
  theftDone: 0, theftFailed: 0, theftBusted: 0, chopDone: 0,
  theftLastAt: 0, chopLastAt: 0,
});

const num = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
// "Last at" timestamps from a corrupt save: a far-future value (1e20)
// locked heists/laundering/vehicles for geological time. These stamps
// are never legitimately in the future, so clamp to load time: the
// cooldown then counts down from here instead of a +1d-skewed stamp
// being re-clamped to `now` on every cooldownLeftSec call (full
// cooldown reported for a whole day) or wanted decay staying blocked.
const ts = (v: unknown) => num(v, 0, Date.now(), 0);
const knownClothing = new Set(CLOTHING.map(c => c.id));
const knownBanks = new Set(BANKS.map(b => b.id));
const knownTheftKinds = new Set(Object.keys(THEFT_VEHICLE_PRICES));
const cleanId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9-]{1,48}$/.test(v) ? v : '';
const cleanPlate = (v: unknown) => typeof v === 'string'
  ? v.replace(/[^A-Za-z0-9-]/g, '').slice(0, 12) || 'VD-2026' : 'VD-2026';
const cleanColor = (v: unknown) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
  ? v.toLowerCase() : '#8a8f94';
function normalizeStolenVehicles(raw: unknown): Record<string, StolenVehicleRecord> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, StolenVehicleRecord> = {};
  // Cap valid records at 16, not raw entries: slicing entries first let
  // junk rows in a corrupt save evict every real hot vehicle after them.
  // 16 matches the room vehicle cap and covers legit accumulation
  // (7 stealable parked vehicles plus traffic cars): the old cap of 8
  // silently dropped the 9th hot vehicle on reload, so a car stolen
  // in-session lost its record (and chop value) after restarting.
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 16) break;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const r = value as Record<string, unknown>;
    const id = cleanId(r.id) || cleanId(key);
    if (!id || out[id] || typeof r.kind !== 'string' || !knownTheftKinds.has(r.kind)) continue;
    // A record without real coordinates is corrupt, not a car at the
    // plaza fountain: defaulting x/z to 0,0 spawned a phantom hot
    // vehicle there that could be driven/chopped for dirty money.
    if (typeof r.x !== 'number' || !Number.isFinite(r.x)
      || typeof r.z !== 'number' || !Number.isFinite(r.z)) continue;
    if (id.startsWith('owned-')) continue; // owned vehicles can never become hot
    // Only real fleet/traffic identities can be hot; junk ids in a corrupt
    // save must not spawn a phantom driveable car at 0,0.
    if (!/^veh-\d$/.test(id) && !/^stolen-traffic-\d{1,3}$/.test(id)) continue;
    out[id] = {
      id, kind: r.kind as TheftVehicleKind,
      source: r.source === 'traffic' ? 'traffic' : 'parked',
      sourceId: cleanId(r.sourceId), plate: cleanPlate(r.plate), color: cleanColor(r.color),
      ownerName: typeof r.ownerName === 'string' ? r.ownerName.slice(0, 32) : 'Chủ xe',
      x: num(r.x, -1150, 1150, 0), z: num(r.z, -1150, 1150, 0),
      yaw: num(r.yaw, -Math.PI * 4, Math.PI * 4, 0),
      condition: Math.round(num(r.condition, 5, 100, 88)),
      heat: Math.round(num(r.heat, 1, 5, 1)),
      stolenAt: ts(r.stolenAt),
      alarm: r.alarm === true,
      witnesses: Math.floor(num(r.witnesses, 0, 24, 0)),
    };
  }
  return out;
}
function normalizeTimeMap(raw: unknown, cap = 24,
  maxFutureMs = 86400000,
  idOk: (id: string) => boolean = () => true): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const now = Date.now();
  const live = new Map<string, number>();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = cleanId(k);
    // Expiry stamps (lockout/respawn) are not cooldown starts: the generic
    // +1d clock-skew tolerance let a corrupt/skewed save lock a vehicle
    // for 24h (intended 60s) or hide a sold vehicle for 24h (intended
    // 20 min). Callers pass the real horizon for their map.
    if (!id || !idOk(id) || typeof v !== 'number' || !Number.isFinite(v) || v <= now) continue;
    // Expired entries must not consume the cap: the in-session maps are
    // never pruned, so 24 stale lockouts/sold stamps used to evict the
    // one still-active entry inserted after them on reload (lockout
    // gone, sold car respawning immediately). Keep the latest expiries.
    const until = Math.min(v, now + maxFutureMs);
    if (until > (live.get(id) ?? 0)) live.set(id, until);
  }
  return Object.fromEntries(
    [...live.entries()].sort((a, b) => b[1] - a[1]).slice(0, cap));
}

/** Validate arbitrary save.life into a safe LifeState (old/corrupt saves). */
export function normalizeLife(raw: unknown): LifeState {
  const d = defaultLife();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const r = raw as Record<string, unknown>;
  const wardrobe = Array.isArray(r.wardrobe)
    ? [...new Set(r.wardrobe.filter((x): x is string => typeof x === 'string' && knownClothing.has(x)))]
    : [];
  // One item per slot: a corrupt save wearing two shirts must not stack
  // disguise score or fight over the appearance patch. Last one wins,
  // matching wearClothing's replace-same-slot behaviour.
  const slotUnique = (ids: string[]) => {
    const bySlot = new Map<string, string>();
    for (const id of ids) {
      const item = CLOTHING.find(c => c.id === id);
      if (item) bySlot.set(item.slot, id);
    }
    return [...bySlot.values()];
  };
  const presetList = Array.isArray(r.presets)
    ? r.presets.flatMap(p => {
        if (!p || typeof p !== 'object') return [];
        const o = p as Record<string, unknown>;
        const items = Array.isArray(o.items)
          ? slotUnique(o.items.filter((x): x is string => typeof x === 'string' && knownClothing.has(x) && wardrobe.includes(x)))
          : [];
        if (typeof o.name !== 'string' || !o.name.trim()) return [];
        // Trim before dedupe: '  Đi chợ  ' and 'Đi chợ' are the same
        // preset to the player, but used to survive as two rows.
        const preset: LifeState['presets'][number] = { name: o.name.trim().slice(0, 24), items };
        // Appearance snapshot rides along so a preset restores manual
        // colours too; sanitized field-by-field like any wire appearance.
        if (o.appearance && typeof o.appearance === 'object' && !Array.isArray(o.appearance))
          preset.appearance = sanitizeAppearance(o.appearance);
        return [preset];
      })
    : [];
  // Duplicate names (corrupt save): applyOutfitPreset finds the first, so
  // the row the player tapped might not be the one applied. Last wins,
  // matching saveOutfitPreset's replace-same-name. Keep the NEWEST six,
  // also matching saveOutfitPreset's slice(-6) — slice(0,6) here used to
  // resurrect the oldest presets and drop the ones just saved.
  const presetsByName = new Map<string, LifeState['presets'][number]>();
  for (const preset of presetList) presetsByName.set(preset.name, preset);
  const presets = [...presetsByName.values()].slice(-6);
  const heistLastAt: Record<string, number> = {};
  if (r.heistLastAt && typeof r.heistLastAt === 'object' && !Array.isArray(r.heistLastAt)) {
    for (const [k, v] of Object.entries(r.heistLastAt as Record<string, unknown>))
      if (knownBanks.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) heistLastAt[k] = ts(v);
  }
  const wanted = Math.floor(num(r.wanted, 0, 5, 0));
  const wantedAt = ts(r.wantedAt);
  return {
    health: Math.round(num(r.health, 1, 100, 100)),
    injured: r.injured === true,
    dirtyMoney: Math.floor(num(r.dirtyMoney, 0, 10_000_000, 0)),
    wanted,
    // Wanted with no stamp (legacy/corrupt save) decayed to 0 on the
    // first tick after load: wantedAfterDecay saw wantedAt=0 as eons
    // ago. Decay starts at load instead of wiping the stars for free.
    wantedAt: wanted > 0 && !wantedAt ? Date.now() : wantedAt,
    wantedCoolAt: ts(r.wantedCoolAt),
    wardrobe,
    worn: Array.isArray(r.worn) ? slotUnique([...new Set(r.worn.filter((x): x is string => typeof x === 'string' && wardrobe.includes(x)))]) : [],
    presets, heistLastAt,
    heistDone: Math.floor(num(r.heistDone, 0, 100000, 0)),
    // Ghost runs are a subset of completed heists; a corrupt save with
    // ghost > done handed out the ghost title without a single heist.
    heistGhost: Math.min(Math.floor(num(r.heistDone, 0, 100000, 0)),
      Math.floor(num(r.heistGhost, 0, 100000, 0))),
    heistAttempts: Array.isArray(r.heistAttempts)
      ? [...new Set(r.heistAttempts.filter((x): x is string => typeof x === 'string' && x.length > 0).map(x => x.slice(0, 96)))].slice(-24)
      : [],
    launderLastAt: ts(r.launderLastAt),
    deaths: Math.floor(num(r.deaths, 0, 100000, 0)),
    revives: Math.floor(num(r.revives, 0, 100000, 0)),
    treated: Math.floor(num(r.treated, 0, 100000, 0)),
    title: typeof r.title === 'string' ? r.title.slice(0, 40) : '',
    stolenVehicles: normalizeStolenVehicles(r.stolenVehicles),
    // Horizons match THEFT_LOCKOUT_MS / STOLEN_RESPAWN_MS below.
    // Only real theft identities: a corrupt save could lock out the
    // player's own garage car (owned-*) or hide it as 'sold' for
    // 20 minutes. Sold also carries the traffic source id (traffic-N)
    // written alongside stolen-traffic-N on chop/bust.
    vehicleLockouts: normalizeTimeMap(r.vehicleLockouts, 24, 60_000,
      id => /^veh-\d$/.test(id) || /^stolen-traffic-\d{1,3}$/.test(id)),
    soldVehicles: normalizeTimeMap(r.soldVehicles, 24, 20 * 60_000,
      id => /^veh-\d$/.test(id) || /^(stolen-)?traffic-\d{1,3}$/.test(id)),
    theftDone: Math.floor(num(r.theftDone, 0, 100000, 0)),
    theftFailed: Math.floor(num(r.theftFailed, 0, 100000, 0)),
    theftBusted: Math.floor(num(r.theftBusted, 0, 100000, 0)),
    chopDone: Math.floor(num(r.chopDone, 0, 100000, 0)),
    theftLastAt: ts(r.theftLastAt),
    chopLastAt: ts(r.chopLastAt),
  };
}

export type HeistApproach = 'stealth' | 'loud';

/** Dirty payout: stealth keeps more (no dye packs triggered), damage and
 *  detection burn part of the take. Never negative, never clean money. */
const fin01 = (v: number) => Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
// Detection is the opposite polarity: fin01(NaN)=0 read a corrupt
// detection record as perfect stealth (full payout), and a negative
// detection granted the ghost title. An invalid detection is a
// fully-detected run, never a clean one.
const det01 = (v: number) =>
  Number.isFinite(v) && v >= 0 ? Math.min(1, v) : 1;
// NaN wanted poisoned every Math.max(life.wanted, floor) settlement
// (heist/theft/abandon all returned and stored NaN stars); >5 inflated
// custody fees. Same clamp applyPoliceBust already applied locally.
const cleanWanted = (v: number) => Number.isFinite(v)
  ? Math.max(0, Math.min(5, Math.floor(v))) : 0;
// NaN counters (heistDone/deaths/chopDone/...) stayed NaN through every
// apply* increment: titles never unlocked in-session and JSON saved
// them as null, so normalizeLife reset the record to 0 on reload.
const bump = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0) + 1;
export function heistPayout(bank: BankDef, approach: HeistApproach, integrity01: number, detection01: number): number {
  // Loud keeps only 72% (dye packs + dropped bags) and detection burns up
  // to 45%: a loud/sloppy run must land at or below legal hourly income,
  // so the premium is reserved for clean stealth (round-13 rebalance).
  const approachMul = approach === 'stealth' ? 1 : 0.72;
  const integrityMul = 0.45 + 0.55 * fin01(integrity01);
  const detectionMul = 1 - 0.45 * det01(detection01);
  const payout = Number.isFinite(bank.payout) ? Math.max(0, bank.payout) : 0;
  return Math.max(0, Math.round(payout * approachMul * integrityMul * detectionMul));
}

export function heistWanted(approach: HeistApproach, detection01: number, success: boolean): number {
  if (!success) return approach === 'loud' ? 3 : 2;
  if (approach === 'loud') return 3;
  return det01(detection01) < 0.25 ? 1 : 2;
}

/** Reward/activity cooldown remaining (seconds). Wall-clock elapsed —
 *  including time offline — counts (waiting out a heist/launder cooldown
 *  by closing the game is intended, not a farm), but a future stamp
 *  (clock moved back, skewed save) must never lock the activity for
 *  longer than its own cooldown, and a corrupt stamp must not produce
 *  NaN/Infinity waits. Clamping the stamp to `now` caps the wait at
 *  exactly one cooldown; normalizeLife also clamps persisted future
 *  stamps to load time, so after a reload the wait counts down from
 *  there instead of being re-clamped to a fresh full cooldown on
 *  every call for as long as the stamp stays ahead of the clock. */
export function cooldownLeftSec(lastAtMs: unknown, cooldownSec: number,
  nowMs: number): number {
  const cd = Number.isFinite(cooldownSec) ? Math.max(0, cooldownSec) : 0;
  if (!cd || !Number.isFinite(nowMs)) return 0;
  if (typeof lastAtMs !== 'number' || !Number.isFinite(lastAtMs)
    || lastAtMs <= 0) return 0;
  const last = Math.min(lastAtMs, nowMs);
  return Math.max(0, Math.min(cd, Math.ceil((last + cd * 1000 - nowMs) / 1000)));
}

/** Checkpoint reached: XZ inside the radius AND on the checkpoint's own
 *  level. XZ alone let a player under a bridge/pier (or on a roof above
 *  a street gate) score a gate they never physically passed. Tolerance
 *  covers jump apex (~1.1m), vehicle seat height and deck lips. */
export function checkpointReached(
  pos: { x: number; y: number; z: number },
  point: { x: number; z: number }, radius: number, pointY: number,
): boolean {
  if (![pos?.x, pos?.y, pos?.z, point?.x, point?.z, radius, pointY]
    .every(Number.isFinite)) return false;
  return Math.hypot(pos.x - point.x, pos.z - point.z) < radius
    && Math.abs(pos.y - pointY) <= 2.6;
}

/** Push a circle centre out of another person's body circle (mutates
 *  pos, returns true when it moved). Exact-overlap centres separate
 *  along +x instead of dividing by zero / staying merged forever. */
export function separateFromCircle(pos: { x: number; z: number },
  ox: number, oz: number, minDist: number): boolean {
  if (![pos?.x, pos?.z, ox, oz, minDist].every(Number.isFinite)
    || minDist <= 0) return false;
  let dx = pos.x - ox, dz = pos.z - oz;
  const d = Math.hypot(dx, dz);
  if (d >= minDist) return false;
  if (d < 1e-6) { dx = 1; dz = 0; }
  const push = minDist - d;
  pos.x += dx / (d || 1) * push;
  pos.z += dz / (d || 1) * push;
  return true;
}

/** Stamp written by the apply* rules below. A NaN/Infinity nowMs used
 *  to be stored verbatim: cooldownLeftSec then reported 0 forever
 *  (heist/launder/chop cooldown bypass) and wantedAt=NaN froze wanted
 *  decay. Fall back to the real clock instead of poisoning the save. */
const stampMs = (nowMs: number) => Number.isFinite(nowMs) ? nowMs : Date.now();

export function heistCooldownLeft(life: LifeState, bank: BankDef, nowMs: number): number {
  return cooldownLeftSec(life.heistLastAt?.[bank.id] || 0, bank.cooldownSec, nowMs);
}

/** Phone convenience radii: LUMA can plan/launder/buy, but the transaction
 *  happens at the place, not by teleport-logic from across the map. The
 *  radii are generous (across the street / same block) so the phone stays
 *  convenient once you are actually there; Game adds inside/height checks
 *  and turns a far tap into a waypoint instead of a silent remote action. */
export const HEIST_PLAN_RADIUS = 45;
export const LAUNDER_RADIUS = 18;
export const CLOTHING_SHOP_RADIUS = 18;
export function nearPlacePoint(pos: { x: number; z: number },
  point: { x: number; z: number }, radius: number): boolean {
  return Number.isFinite(pos?.x) && Number.isFinite(pos?.z)
    && Number.isFinite(point?.x) && Number.isFinite(point?.z)
    && Number.isFinite(radius) && radius >= 0
    && Math.hypot(pos.x - point.x, pos.z - point.z) <= radius;
}
export function nearestLaunderPoint(pos: { x: number; z: number }):
  { bank: BankDef; x: number; z: number; label: string; distance: number } {
  let best: { bank: BankDef; x: number; z: number; label: string; distance: number } | null = null;
  for (const bank of BANKS) {
    const rawDist = Math.hypot(pos?.x - bank.launder.x, pos?.z - bank.launder.z);
    const distance = Number.isFinite(rawDist) ? rawDist : Infinity;
    if (!best || distance < best.distance)
      best = { bank, x: bank.launder.x, z: bank.launder.z, label: bank.launder.label, distance };
  }
  return best!;
}

/** Abandoning a heist is only a clean walk-away while it is still pure
 *  scouting (stealth, stage < 3: scan/choice/disguise). Once guards/cameras
 *  have been engaged (stealth stage >= 3), the vault is open, or the alarm
 *  is already loud, abandoning locks the bank for its full cooldown and
 *  leaves a wanted floor — no free reset/retry loop after being seen. */
export function applyHeistAbandon(life: LifeState, args: {
  bank: BankDef; approach: HeistApproach; stageIdx: number; nowMs: number;
}): { consequence: boolean; wanted: number; cooldownLeft: number } {
  const stageIdx = Number.isFinite(args.stageIdx) ? Math.floor(args.stageIdx) : 0;
  // The clean walk-away path returned (and kept) a raw NaN wanted:
  // cleanWanted must repair it here too, not only on consequence paths.
  life.wanted = cleanWanted(life.wanted);
  if (args.approach !== 'loud' && stageIdx < 3)
    return { consequence: false, wanted: life.wanted, cooldownLeft: 0 };
  const nowMs = stampMs(args.nowMs);
  life.heistLastAt[args.bank.id] = nowMs;
  const floor = args.approach === 'loud' ? 3 : stageIdx >= 6 ? 2 : 1;
  life.wanted = Math.max(cleanWanted(life.wanted), floor);
  if (life.wanted > 0) life.wantedAt = nowMs;
  return { consequence: true, wanted: life.wanted,
    cooldownLeft: heistCooldownLeft(life, args.bank, nowMs) };
}

/** Laundering fee grows with wanted level and with volume: converting
 *  more than LAUNDER_VOLUME_THRESHOLD dirty in one visit pays a
 *  progressive surcharge (marginal fee +30pts above the threshold), so
 *  the contact is the shared bottleneck for heist + chop income — dirty
 *  money can be stockpiled, but clean conversion is rate-limited by the
 *  10-minute cooldown unless the player accepts the volume fee. One
 *  visit converts the whole stockpile (round-2 decision: no chunking),
 *  so stockpiling past the threshold pays the surcharge. At
 *  wanted>=4 contacts refuse outright. */
export const LAUNDER_VOLUME_THRESHOLD = 2500;
export const LAUNDER_VOLUME_FEE_PCT = 0.3;
export function launderQuote(dirtyMoney: number, wanted: number): { ok: boolean; clean: number; fee: number; reason: string } {
  // Floor before the emptiness check: a fractional stockpile in (0,1)
  // used to pass `> 0`, floor to 0, then divide by zero in the volume
  // surcharge and quote ok:true with NaN clean/fee.
  dirtyMoney = Number.isFinite(dirtyMoney) ? Math.floor(dirtyMoney) : 0;
  if (dirtyMoney <= 0) return { ok: false, clean: 0, fee: 0, reason: 'Chưa có tiền bẩn để rửa.' };
  wanted = Number.isFinite(wanted) ? Math.max(0, Math.min(5, Math.floor(wanted))) : 0;
  if (wanted >= 4) return { ok: false, clean: 0, fee: 0, reason: 'Truy nã quá cao, đầu mối không dám nhận. Giảm truy nã trước.' };
  const volumePct = LAUNDER_VOLUME_FEE_PCT
    * Math.max(0, dirtyMoney - LAUNDER_VOLUME_THRESHOLD) / dirtyMoney;
  const feePct = Math.min(0.8, 0.32 + wanted * 0.07 + volumePct);
  const fee = Math.round(dirtyMoney * feePct);
  return { ok: true, clean: dirtyMoney - fee, fee, reason: '' };
}

export const LAUNDER_COOLDOWN_SEC = 600;
export function launderCooldownLeft(life: LifeState, nowMs: number): number {
  return cooldownLeftSec(life.launderLastAt, LAUNDER_COOLDOWN_SEC, nowMs);
}

/** Hospital fee parts: HP itself, the flat injury examination fee, and
 *  the severity surcharge per missing HP. applyTreatment's installment
 *  rate is built from the same parts so paying in pieces can never
 *  undercut the quote (round 42: HP-only installments healed to 100
 *  and cleared the injury for 720 vs the 950 quote at 0 HP, -24%). */
export const TREATMENT_HP_COST = 6;
export const INJURY_BASE_FEE = 120;
export const INJURY_SEVERITY_PER_HP = 2.3;

/** Hospital treatment fee by missing health + prorated injury surcharge. */
export function treatmentCost(health: number, injured: boolean): number {
  // NaN health made the whole fee NaN, which then NaN'd the wallet in
  // applyTreatment (money >= NaN is false, healed/paid became NaN).
  const hp = Number.isFinite(health) ? Math.min(100, Math.max(0, health)) : 100;
  const missing = 100 - hp;
  // Injury surcharge is prorated by severity: a 120-xu base examination
  // fee plus up to 230 scaled by missing health (350 total at 0 HP, so
  // the downed-respawn fee is unchanged). The old flat 350 charged a
  // 99-HP injury the same as a 0-HP one. The base fee also means healing
  // to 100 HP in partial visits never makes clearing `injured` free.
  const surcharge = injured
    ? INJURY_BASE_FEE + Math.round(INJURY_SEVERITY_PER_HP * missing) : 0;
  return Math.round(missing * TREATMENT_HP_COST + surcharge);
}

/** Wanted decays one star per interval while not committing new offences;
 *  changing outfit (disguise) shaves extra time. Pure: caller stamps. */
export function wantedAfterDecay(wanted: number, wantedAtMs: number, nowMs: number): number {
  const stars = cleanWanted(wanted);
  if (!stars) return 0;
  if (!Number.isFinite(wantedAtMs) || !Number.isFinite(nowMs)) return stars;
  // Stamp far in the future (clock moved back mid-session; normalizeLife
  // clamps persisted stamps at load) blocked decay: the pure function cannot
  // repair the stamp, so decay one star and let the caller restamp to now.
  if (wantedAtMs - nowMs > 240_000) return stars - 1;
  const steps = Math.floor((nowMs - wantedAtMs) / 240_000); // 4 min/star
  return Math.max(0, stars - Math.max(0, steps));
}

export function disguiseScore(wardrobe: string[], wornIds: string[]): number {
  // One item per slot, last wins — the same invariant normalizeLife and
  // wearClothing enforce. Summing every worn id let a duplicate-slot
  // list (two shirts) stack disguise past the slot-unique maximum.
  const bySlot = new Map<string, number>();
  const owned = Array.isArray(wardrobe) ? wardrobe : [];
  for (const id of Array.isArray(wornIds) ? wornIds : []) {
    const item = CLOTHING.find(c => c.id === id);
    if (item && owned.includes(id)) bySlot.set(item.slot, item.disguise);
  }
  return [...bySlot.values()].reduce((sum, v) => sum + v, 0);
}

/** Titles/achievements derived from real records — replayability hooks. */
export function lifeTitles(life: LifeState, completedCount: number, collections: number): string[] {
  const titles: string[] = [];
  // Same invariants normalizeLife enforces, applied at read time too:
  // ghost runs are a subset of done heists, and eight copies of one
  // cap (or junk ids) are not an eight-item wardrobe.
  const done = Number.isFinite(life.heistDone) ? Math.max(0, Math.floor(life.heistDone)) : 0;
  const ghost = Math.min(done,
    Number.isFinite(life.heistGhost) ? Math.max(0, Math.floor(life.heistGhost)) : 0);
  if (ghost >= 1) titles.push('Bóng ma Vịnh Dương');
  if (done >= 3) titles.push('Kẻ liều của thành phố');
  const wardrobeSize = new Set((Array.isArray(life.wardrobe) ? life.wardrobe : [])
    .filter(id => knownClothing.has(id))).size;
  if (wardrobeSize >= 8) titles.push('Biểu tượng thời trang');
  // Every counter gets the same finite-integer treatment: raw reads
  // let a corrupt in-memory state grant titles with revives=Infinity
  // or chopDone='3' (string >= 3 is true), and Infinity
  // completed/collections granted the two top titles outright.
  const counter = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
  if (counter(life.revives) >= 3) titles.push('Người đồng đội đáng tin');
  if (counter(life.chopDone) >= 3) titles.push('Tay tháo xe Vịnh Dương');
  if (counter(life.deaths) >= 1 && counter(life.treated) >= 1) titles.push('Kẻ sống sót');
  const completed = counter(completedCount);
  const collected = counter(collections);
  if (completed >= 36) titles.push('Huyền thoại Vịnh Dương');
  else if (completed >= 18) titles.push('Người của thành phố');
  if (collected >= 6) titles.push('Nhà sưu tầm bí mật');
  return titles;
}

// ---- Applied life rules (mutate LifeState, return a report) ----
// Game.ts owns toasts/appearance/sync; these own the economy/state math so
// deterministic tests exercise the exact code the game runs, including
// anti-duplicate guards that a double finishRun / double click must hit.

export interface HeistResult {
  dirty: number; confiscated: number; wanted: number; ghost: boolean;
}
/** Pay (or confiscate) one heist attempt exactly once. Returns null when
 *  this attemptId was already settled — duplicate finish paths (police
 *  capture + downed respawn, result-modal retry races) must not re-pay. */
export function applyHeistResult(life: LifeState, args: {
  attemptId: string; bank: BankDef; approach: HeistApproach; success: boolean;
  integrity01: number; detection01: number; nowMs: number;
}): HeistResult | null {
  const attemptId = String(args.attemptId || '').slice(0, 96);
  // No id = no exactly-once guarantee: an empty id used to skip the
  // dedupe entirely, so a duplicate finish path paid the heist twice.
  // The runtime always mints an attemptId per run; refuse to settle
  // without one instead of paying unguarded.
  if (!attemptId || life.heistAttempts.includes(attemptId)) return null;
  const nowMs = stampMs(args.nowMs);
  life.heistAttempts = [...life.heistAttempts, attemptId].slice(-24);
  life.heistLastAt[args.bank.id] = nowMs;
  if (!Number.isFinite(life.dirtyMoney) || life.dirtyMoney < 0) life.dirtyMoney = 0;
  let dirty = 0, confiscated = 0, ghost = false;
  if (args.success) {
    dirty = heistPayout(args.bank, args.approach, args.integrity01, args.detection01);
    life.dirtyMoney = Math.min(10_000_000, life.dirtyMoney + dirty);
    life.heistDone = bump(life.heistDone);
    ghost = args.approach === 'stealth' && det01(args.detection01) < 0.25;
    if (ghost) life.heistGhost = bump(life.heistGhost);
  } else {
    // NaN payout confiscated NaN (dirty became NaN); a negative payout
    // confiscated a negative amount, i.e. failure minted dirty money.
    const payout = Number.isFinite(args.bank.payout) ? Math.max(0, args.bank.payout) : 0;
    // Whole xu only: a fractional stockpile confiscated a fractional
    // amount (100.9) and reported it as money taken.
    confiscated = Math.min(Math.floor(life.dirtyMoney), Math.round(payout * 0.3));
    life.dirtyMoney -= confiscated;
  }
  life.wanted = Math.max(cleanWanted(life.wanted),
    heistWanted(args.approach, args.success ? args.detection01 : 1, args.success));
  if (life.wanted > 0) life.wantedAt = nowMs;
  return { dirty, confiscated, wanted: life.wanted, ghost };
}

/** Police capture pressure (per second) during a heist escape: standing
 *  still near the bank is caught fast; moving fast away sheds the tail.
 *  Loud approaches keep extra pressure the whole escape. */
export function policeCaptureDelta(args: {
  speed: number; distBank: number; approach: HeistApproach; dt: number;
}): number {
  const dt = Number.isFinite(args.dt) ? Math.max(0, args.dt) : 0;
  const dist = Number.isFinite(args.distBank) ? Math.max(0, args.distBank) : 999;
  const speed = Number.isFinite(args.speed) ? Math.abs(args.speed) : 0;
  // Well clear of the bank the tail is lost: standing still 200m away
  // used to keep gaining capture (+7.5/s loud) with nobody in sight.
  if (dist > 140) return -8 * dt;
  const pressure = (speed < 2.5 ? 9 : speed < 7 ? 3.5 : -6)
    + (dist < 30 ? 5 : dist > 90 ? -6 : 0)
    + (args.approach === 'loud' ? 2.5 : 0);
  return pressure * dt;
}

/** Convert dirty money at the contact. One visit converts the whole
 *  stockpile (round-2 decision: no threshold chunking) at the quote's
 *  fee — including the volume surcharge above LAUNDER_VOLUME_THRESHOLD —
 *  then stamps the 10-minute cooldown. Refusals (cooldown, wanted>=4,
 *  nothing to convert) leave dirty money and the stamp untouched. */
export function applyLaunder(life: LifeState, nowMs: number):
  { ok: boolean; clean: number; fee: number; reason: string; cooldownLeft: number } {
  nowMs = stampMs(nowMs);
  const left = launderCooldownLeft(life, nowMs);
  if (left > 0) return { ok: false, clean: 0, fee: 0, cooldownLeft: left,
    reason: `Đầu mối đang nghỉ, rửa tiền lại sau ${Math.ceil(left / 60)} phút.` };
  const dirty = Number.isFinite(life.dirtyMoney)
    ? Math.max(0, Math.floor(life.dirtyMoney)) : 0;
  // Quote treated NaN wanted as 0 but the stored value stayed NaN
  // (HUD/save poisoned) — repair it like every other apply* path.
  // Conversion stays FULL: the whole stockpile in one visit.
  life.wanted = cleanWanted(life.wanted);
  const q = launderQuote(dirty, life.wanted);
  if (!q.ok) return { ...q, cooldownLeft: 0 };
  // Full-convert every whole xu in one visit; a fractional remainder
  // (<1 xu, corrupt/legacy state) is kept, not silently destroyed.
  life.dirtyMoney = Number.isFinite(life.dirtyMoney)
    ? Math.max(0, life.dirtyMoney - dirty) : 0;
  life.launderLastAt = nowMs;
  return { ok: true, clean: q.clean, fee: q.fee, reason: '', cooldownLeft: 0 };
}

export function purchaseClothing(life: LifeState, money: number, level: number,
  id: string, discount01 = 0):
  { ok: boolean; money: number; price: number; alreadyOwned: boolean; reason: string } {
  const item = CLOTHING.find(c => c.id === id);
  // Wallet is whole xu: fractional cash used to ride through every
  // purchase/treatment/bust and back into the save.
  money = Number.isFinite(money) ? Math.max(0, Math.floor(money)) : 0;
  if (!item) return { ok: false, money, price: 0, alreadyOwned: false, reason: 'Không có món này trong cửa hàng.' };
  if (life.wardrobe.includes(id))
    return { ok: true, money, price: 0, alreadyOwned: true, reason: '' };
  // NaN level slipped past `level < item.level` (false) and NaN discount
  // made price/money NaN, poisoning the wallet on a "successful" buy.
  if (!(Number.isFinite(level) && level >= item.level))
    return { ok: false, money, price: item.price, alreadyOwned: false, reason: `Cần cấp ${item.level} để mua ${item.name}.` };
  const discount = Number.isFinite(discount01)
    ? Math.min(0.9, Math.max(0, discount01)) : 0;
  const price = Math.round(item.price * (1 - discount));
  if (money < price)
    return { ok: false, money, price, alreadyOwned: false, reason: `Chưa đủ tiền: ${item.name} giá ${price.toLocaleString('vi-VN')} xu.` };
  life.wardrobe.push(id);
  return { ok: true, money: money - price, price, alreadyOwned: false, reason: '' };
}

export const WANTED_COOL_COOLDOWN_MS = 180_000;
/** Wear an owned item (slot-unique). Changing into a disguise cools one
 *  wanted star at most once per cooldown — re-wearing the same item or
 *  alternating two disguises must not erase wanted by spam-clicking. */
export function wearClothing(life: LifeState, id: string, nowMs: number,
  opts: { coolWanted?: boolean } = {}):
  { ok: boolean; changed: boolean; wantedCooled: boolean; reason: string } {
  // NaN/fractional/negative wanted survived wearing (cooling compared
  // against NaN and subtracted from 2.7); a NaN cool stamp blocked
  // disguise cooling forever. Repair both before any early return.
  life.wanted = cleanWanted(life.wanted);
  if (!Number.isFinite(life.wantedCoolAt) || life.wantedCoolAt < 0)
    life.wantedCoolAt = 0;
  const item = CLOTHING.find(c => c.id === id);
  if (!item || !life.wardrobe.includes(id))
    return { ok: false, changed: false, wantedCooled: false,
      reason: 'Chưa sở hữu món này. Mua ở Thời trang Sông Lam hoặc app Thời trang.' };
  // NaN nowMs never repaired a future cool stamp and never cooled:
  // same stampMs fallback every other apply* rule uses.
  nowMs = stampMs(nowMs);
  const changed = !life.worn.includes(id);
  // Junk/unowned worn ids (corrupt state) survived every wear forever
  // and rode into saved presets; keep only owned known items.
  life.worn = life.worn.filter(w => {
    const wornItem = CLOTHING.find(c => c.id === w);
    return !!wornItem && life.wardrobe.includes(w) && wornItem.slot !== item.slot;
  });
  life.worn.push(id);
  let wantedCooled = false;
  // Future cool stamp (clock moved back mid-session) blocked disguise
  // cooling. Far-future is a corrupt stamp: treat as expired
  // (same rule pickWorldEvent applies); slight skew repairs to now.
  if (Number.isFinite(nowMs) && life.wantedCoolAt > nowMs)
    life.wantedCoolAt = life.wantedCoolAt - nowMs > WANTED_COOL_COOLDOWN_MS
      ? nowMs - WANTED_COOL_COOLDOWN_MS : nowMs;
  if (changed && opts.coolWanted !== false && life.wanted > 0 && item.disguise >= 2
      && nowMs - life.wantedCoolAt >= WANTED_COOL_COOLDOWN_MS) {
    life.wanted = Math.max(0, life.wanted - 1);
    life.wantedAt = nowMs;
    life.wantedCoolAt = nowMs;
    wantedCooled = true;
  }
  return { ok: true, changed, wantedCooled, reason: '' };
}

/** Manual customize-panel edit: a worn item whose slot was just changed
 *  to a value that no longer matches its patch is no longer worn. Without
 *  this, removing the helmet in the panel kept `worn` (and its disguise
 *  score) while the partner saw a bare head — and saving a preset then
 *  captured an outfit the player was not wearing. Picking the exact
 *  patch value keeps the item; skin/hair/face edits never touch it. */
export function wornAfterManualCustomize(worn: string[], appearance: Appearance,
  changed: readonly string[]): string[] {
  const list = Array.isArray(worn) ? worn : [];
  // Junk worn ids are dropped here too (same rule wearClothing
  // applies): they used to survive every customize edit forever.
  const known = list.filter(id => CLOTHING.some(c => c.id === id));
  if (!changed?.length) return known;
  const slots = new Set(changed);
  return known.filter(id => {
    const item = CLOTHING.find(c => c.id === id);
    if (!item || !slots.has(item.slot)) return true;
    return (appearance as unknown as Record<string, unknown>)[item.slot] === item.patch[item.slot];
  });
}

/** Appearance a preset restores. Snapshot presets restore the saved look
 *  (manual colours included) with owned item patches re-applied on top,
 *  so a snapshot taken before an index remap migrates instead of
 *  resurrecting the old variant. Legacy items-only presets reset every
 *  clothing field outside the preset to the default look — starting from
 *  the current appearance leaked the previous outfit's hat/glasses/mask
 *  on screen while `worn` (and disguise) claimed they were off. */
export function outfitPresetAppearance(current: Appearance,
  preset: { items: string[]; appearance?: Appearance }, wardrobe: string[]): Appearance {
  const d = defaultAppearance;
  const base: Appearance = preset.appearance
    ? sanitizeAppearance(preset.appearance)
    : { ...current, shirt: d.shirt, pants: d.pants, shoes: d.shoes,
        hat: d.hat, glasses: d.glasses, backpack: d.backpack, accessory: d.accessory };
  const owned = Array.isArray(wardrobe) ? wardrobe : [];
  for (const id of Array.isArray(preset.items) ? preset.items : []) {
    const item = CLOTHING.find(c => c.id === id);
    if (item && owned.includes(id)) Object.assign(base, item.patch);
  }
  return sanitizeAppearance(base);
}

/** Boot migration: worn items are the source of truth for their slot.
 *  Saves from before the hat/glasses index remap stored beanie as straw
 *  (hat:2) and sunglasses as clear lenses (glasses:1); re-applying the
 *  worn patches fixes the visual without touching manual colours in
 *  slots with nothing worn. */
export function reconcileWornAppearance(appearance: Appearance, life: LifeState): Appearance {
  const out = { ...appearance };
  const owned = Array.isArray(life.wardrobe) ? life.wardrobe : [];
  for (const id of Array.isArray(life.worn) ? life.worn : []) {
    const item = CLOTHING.find(c => c.id === id);
    if (item && owned.includes(id)) Object.assign(out, item.patch);
  }
  return sanitizeAppearance(out);
}

/** Full treatment when affordable; otherwise installment healing that
 *  only charges for health actually restored (never takes the last
 *  coins for zero HP, never clears `injured` on a partial payment).
 *  The installment rate carries the injury severity surcharge per HP
 *  (6 + 2.3 = 8.3 xu/HP injured, 6 uninjured), so healing to 100 in
 *  pieces plus the 120 base fee to clear `injured` totals the quote
 *  plus at most a few xu of per-visit rounding — never less. Before
 *  round 42 installments charged HP only and the severity surcharge
 *  evaporated as health rose: 720 total vs the 950 quote at 0 HP
 *  (-24%), 480 vs 618 at 40 HP. No debt is recorded and partial
 *  healing is never refused for poverty, so a broke player can always
 *  buy some HP, earn, and return; nothing softlocks. */
export function applyTreatment(life: LifeState, money: number):
  { ok: boolean; money: number; paid: number; healed: number; reason: string } {
  money = Number.isFinite(money) ? Math.max(0, Math.floor(money)) : 0;
  // Health above 100 (corrupt state) made partial healing negative:
  // healed=-20, paid=-120, i.e. the hospital minted money.
  // Health is whole HP too: 50.5 HP healed a fractional 49.5.
  life.health = Number.isFinite(life.health)
    ? Math.min(100, Math.max(0, Math.floor(life.health))) : 100;
  const cost = treatmentCost(life.health, life.injured);
  if (cost <= 0) return { ok: true, money, paid: 0, healed: 0, reason: 'Bạn đang khỏe mạnh, không cần điều trị.' };
  if (money >= cost) {
    const healed = 100 - life.health;
    life.health = 100; life.injured = false; life.treated = bump(life.treated);
    return { ok: true, money: money - cost, paid: cost, healed, reason: '' };
  }
  const rate = TREATMENT_HP_COST + (life.injured ? INJURY_SEVERITY_PER_HP : 0);
  const healed = Math.min(100 - life.health, Math.floor(money / rate));
  // Whole xu, rounded up per visit: the rounding is the only
  // installment premium, and paid never exceeds the wallet
  // (healed * rate <= money, money is whole xu).
  const paid = Math.ceil(healed * rate);
  life.health += healed;
  return { ok: false, money: money - paid, paid, healed,
    reason: `Viện phí ${cost.toLocaleString('vi-VN')} xu, bạn chưa đủ tiền.` };
}

/** Wake up at hospital after downed timeout: fee, 70% health, injury kept.
 *  Wanted>=3 means custody: dirty money confiscated and wanted cleared —
 *  unless the run that downed you already confiscated (skipConfiscate),
 *  so one capture never bills the same dirty money twice. */
export function applyRespawn(life: LifeState, money: number, nowMs: number,
  opts: { skipConfiscate?: boolean } = {}):
  { money: number; fee: number; paid: number; confiscated: number; custody: boolean } {
  nowMs = stampMs(nowMs);
  // Store the cleaned value: non-custody respawn used to keep a raw
  // NaN/fractional/negative/Infinity wanted in the save forever
  // (custody overwrote it with 0, hiding the leak on that path).
  const wanted = cleanWanted(life.wanted);
  life.wanted = wanted;
  const custody = wanted >= 3;
  let fee = treatmentCost(0, true) + 300;
  let confiscated = 0;
  // NaN dirty made confiscated NaN; negative dirty made it negative,
  // i.e. custody minted dirty money (same guard as bust/heist/launder).
  if (!Number.isFinite(life.dirtyMoney) || life.dirtyMoney < 0) life.dirtyMoney = 0;
  if (custody) {
    if (!opts.skipConfiscate) {
      confiscated = Math.round(life.dirtyMoney * 0.6);
      life.dirtyMoney -= confiscated;
    }
    fee += Math.round(wanted * 400);
  }
  const cash = Number.isFinite(money) ? Math.max(0, Math.floor(money)) : 0;
  const paid = Math.min(cash, fee);
  life.health = 70; life.injured = true; life.deaths = bump(life.deaths); life.treated = bump(life.treated);
  if (custody) { life.wanted = 0; life.wantedAt = nowMs; }
  return { money: cash - paid, fee, paid, confiscated, custody };
}


// ---- Fictional vehicle theft / chop shop / pursuit rules ----
// Abstract game rules only: a timed hold, alarm/witness risk and economy.
// No real-world lock or vehicle-security detail is modelled or described.
export const THEFT_LOCKOUT_MS = 60_000;
export const CHOP_COOLDOWN_SEC = 480;
export const STOLEN_RESPAWN_MS = 20 * 60_000;

export function isTheftVehicleKind(kind: string): kind is TheftVehicleKind {
  return Object.prototype.hasOwnProperty.call(THEFT_VEHICLE_PRICES, kind);
}
export function isOwnedVehicleId(id: string): boolean { return id.startsWith('owned-'); }
/** A hot vehicle must never be written into the legal garage/config. */
export function canUseLegalGarage(life: LifeState, vehicleId: string, kind: string,
  ownedKinds: readonly string[]): boolean {
  // The id must name THIS kind: 'owned-sedan' presented as a
  // 'supercar' passed the old owned-prefix + owned-kind checks.
  return vehicleId === 'owned-' + kind && ownedKinds.includes(kind)
    && !life.stolenVehicles[vehicleId];
}
export function vehicleLockoutLeft(life: LifeState, vehicleId: string, nowMs: number): number {
  // Never longer than the lockout itself, whatever stamp is stored
  // (same rule cooldownLeftSec applies to cooldown starts).
  const until = life.vehicleLockouts[vehicleId];
  if (!Number.isFinite(until) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, Math.min(THEFT_LOCKOUT_MS / 1000,
    Math.ceil((until - nowMs) / 1000)));
}
export function chopCooldownLeft(life: LifeState, nowMs: number): number {
  return cooldownLeftSec(life.chopLastAt, CHOP_COOLDOWN_SEC, nowMs);
}

export interface LockpickProfile {
  durationSec: number; alarmChance: number; alarmAt: number; security: number;
}
/** Timed fictional lockpick. Witnesses/daylight/value raise alarm risk;
 *  disguise and level shorten the hold. `roll` is injected for tests and
 *  for a stable per-attempt alarm point (never re-rolled every frame). */
export function lockpickProfile(kind: TheftVehicleKind, args: {
  source: 'parked' | 'traffic'; witnesses?: number; disguise?: number;
  level?: number; night?: boolean; wanted?: number; roll?: number;
}): LockpickProfile {
  const price = THEFT_VEHICLE_PRICES[kind];
  const security = price >= 100000 ? 5 : price >= 50000 ? 4 : price >= 25000 ? 3
    : price >= 10000 ? 2 : 1;
  const witnesses = Math.max(0, Math.min(12, args.witnesses || 0));
  const disguise = Math.max(0, Math.min(10, args.disguise || 0));
  const level = Math.max(1, Math.min(20, args.level || 1));
  const base = [0, 2.3, 3.1, 4.1, 5.0, 6.2][security];
  const durationSec = Math.max(1.6, base
    * (args.source === 'traffic' ? 1.18 : 1)
    * (1 - Math.min(.22, disguise * .025 + Math.max(0, level - 1) * .008)));
  const alarmChance = Math.min(.92, Math.max(.04,
    .10 + security * .075 + witnesses * .045
    + (args.source === 'traffic' ? .16 : 0)
    + (args.night ? -.07 : .04)
    + Math.max(0, Number.isFinite(args.wanted) ? args.wanted! : 0) * .025
    - disguise * .022));
  // NaN roll made alarmAt NaN: progress >= NaN is never true, so the
  // alarm could never fire for that attempt.
  const roll = Math.min(.999, Math.max(0,
    Number.isFinite(args.roll) ? args.roll! : .5));
  return { durationSec, alarmChance, security,
    alarmAt: roll < alarmChance ? .32 + (roll / Math.max(.01, alarmChance)) * .48 : 2 };
}
export function theftWanted(kind: TheftVehicleKind, args: {
  source: 'parked' | 'traffic'; alarm: boolean; witnesses?: number;
}): number {
  const price = THEFT_VEHICLE_PRICES[kind];
  let wanted = args.alarm ? 2 : 1;
  if ((args.witnesses || 0) >= 3) wanted++;
  if (args.source === 'traffic' && args.alarm) wanted++;
  if (price >= 100000 && args.alarm) wanted++;
  return Math.max(1, Math.min(5, wanted));
}

/** Dirty chop payout. Deliberately a small fraction of legal price,
 *  reduced by damage, heat and rapid repeat sales; capped below the
 *  smallest bank heist (3,600) so stealing the same class of car cannot
 *  replace the campaign. Round-13: at the old 5,500 cap / 10.5% fraction a
 *  cap-class car paid ~32k clean/h on the 8-minute chop cooldown; 1,800 /
 *  4.5% with a 30% repeat-sale penalty puts perfect chop at ~1.3x legal. */
export const CHOP_MAX_DIRTY = 1800;
export function chopQuote(record: Pick<StolenVehicleRecord, 'kind' | 'condition' | 'heat'>,
  args: { wanted?: number; recentSales?: number } = {}):
  { ok: boolean; dirty: number; reason: string } {
  const price = THEFT_VEHICLE_PRICES[record.kind];
  if (!price) return { ok: false, dirty: 0, reason: 'Xưởng không nhận loại xe này.' };
  if ((args.wanted || 0) >= 5)
    return { ok: false, dirty: 0, reason: 'Truy nã quá cao, xưởng đóng cửa. Cắt đuôi cảnh sát trước.' };
  const conditionMul = .35 + .65 * fin01((Number.isFinite(record.condition) ? record.condition : 0) / 100);
  // NaN heat/wanted/recentSales propagated into a NaN payout.
  const heat = Number.isFinite(record.heat) ? record.heat : 1;
  const heatMul = 1 - Math.min(.38, Math.max(0, heat - 1) * .07
    + Math.max(0, Number.isFinite(args.wanted) ? args.wanted! : 0) * .035);
  const repeatMul = 1 - Math.min(.55,
    Math.max(0, Number.isFinite(args.recentSales) ? args.recentSales! : 0) * .3);
  // Cap the base BEFORE damage/heat/repeat multipliers: capping after
  // them let a cap-class car ignore every penalty (5,310 base x 0.68
  // still hit the 1,800 cap), so repeat sales of sportscars paid full.
  // Round-39: the cap is security-tiered, not flat. Every kind priced
  // >= 40,000 hit the same 1,800, so a security-3 truck (47,000,
  // 4.1s lockpick, 25% alarm) paid exactly a security-5 supercar
  // (260,000, 6.2s, 40%) — the riskiest thefts were strictly worse
  // than the easiest cap-class one. Caps 1,200/1,350/1,500/1,650/
  // 1,800 by security tier (same thresholds as lockpickProfile)
  // restore a risk premium; CHOP_MAX_DIRTY stays the security-5 cap,
  // so the round-13 hourly model (sportscar-based) is unchanged.
  const security = price >= 100000 ? 5 : price >= 50000 ? 4 : price >= 25000 ? 3
    : price >= 10000 ? 2 : 1;
  const cap = 1050 + security * 150;
  const dirty = Math.max(120, Math.round(
    Math.min(cap, price * .045) * conditionMul * heatMul * repeatMul));
  return { ok: true, dirty, reason: '' };
}

export function applyTheftSuccess(life: LifeState, record: StolenVehicleRecord,
  nowMs: number): { wanted: number; duplicate: boolean } {
  // Only real fleet/traffic identities can become hot (same rule as
  // normalizeStolenVehicles): a junk id/kind record used to be accepted
  // here and then sold at the chop shop, minting dirty money from a
  // vehicle that never existed.
  // Junk/duplicate early returns also repair a corrupt NaN wanted
  // instead of reporting it back into the HUD/save.
  life.wanted = cleanWanted(life.wanted);
  if (isOwnedVehicleId(record.id) || !isTheftVehicleKind(record.kind)
    || (!/^veh-\d$/.test(record.id) && !/^stolen-traffic-\d{1,3}$/.test(record.id)))
    return { wanted: life.wanted, duplicate: true };
  // Duplicate ack/retry is a no-op: it used to overwrite the hot record
  // with the retry's fresh condition/heat/alarm, so re-applying success
  // on a damaged, high-heat car restored its chop value (~3x in repro)
  // without counting as a new theft.
  if (life.stolenVehicles[record.id])
    return { wanted: life.wanted, duplicate: true };
  // Store the same sanitized shape normalizeLife would produce on
  // reload: a raw record with NaN position/condition or heat 999 used
  // to live in-session (chop quote/UI/state) and only get clamped
  // after a restart, so the same car changed value across sessions.
  const clean = normalizeStolenVehicles({ [record.id]: record })[record.id];
  if (!clean) return { wanted: life.wanted, duplicate: true };
  nowMs = stampMs(nowMs);
  // Active sold/lockout stamps are hard gates, not paperwork to
  // delete: success used to erase them, so a just-chopped car could
  // be re-stolen inside its 20-minute respawn window (and a failed
  // lockpick's 60s lockout could be acked straight through). The
  // traffic source stamp counts too — chop/bust stamp both ids.
  const active = (until: number | undefined) =>
    typeof until === 'number' && Number.isFinite(until) && until > nowMs;
  if (active(life.soldVehicles[record.id])
    || (clean.sourceId && active(life.soldVehicles[clean.sourceId]))
    || active(life.vehicleLockouts[record.id]))
    return { wanted: life.wanted, duplicate: true };
  life.stolenVehicles[record.id] = { ...clean, stolenAt: nowMs };
  delete life.vehicleLockouts[record.id];
  delete life.soldVehicles[record.id];
  if (clean.sourceId) delete life.soldVehicles[clean.sourceId];
  life.theftDone = bump(life.theftDone);
  life.theftLastAt = nowMs;
  life.wanted = Math.max(cleanWanted(life.wanted), theftWanted(clean.kind, clean));
  life.wantedAt = nowMs;
  return { wanted: life.wanted, duplicate: false };
}
export function applyTheftFailure(life: LifeState, args: {
  vehicleId: string; kind: TheftVehicleKind; source: 'parked' | 'traffic';
  alarm: boolean; witnesses?: number; nowMs: number;
}): { wanted: number; lockoutSec: number } {
  const nowMs = stampMs(args.nowMs);
  life.theftFailed = bump(life.theftFailed);
  life.wanted = cleanWanted(life.wanted);
  // Only real fleet/traffic identities get a lockout stamp (same rule
  // as applyTheftSuccess): a junk/owned id polluted the persisted map
  // and could lock the player's own garage car out of theft checks.
  if (/^veh-\d$/.test(args.vehicleId)
    || /^stolen-traffic-\d{1,3}$/.test(args.vehicleId))
    life.vehicleLockouts[args.vehicleId] = nowMs + THEFT_LOCKOUT_MS;
  if (args.alarm || (args.witnesses || 0) > 0) {
    life.wanted = Math.max(cleanWanted(life.wanted), Math.min(5,
      theftWanted(args.kind, args) + (args.alarm ? 0 : -1)));
    if (life.wanted > 0) life.wantedAt = nowMs;
  }
  return { wanted: life.wanted, lockoutSec: THEFT_LOCKOUT_MS / 1000 };
}
/** Sell exactly once. The record is removed before payout is reported;
 *  a second click/partner race finds no record and receives nothing. */
export function applyChopSale(life: LifeState, vehicleId: string, nowMs: number,
  opts: { splitWithPartner?: boolean } = {}):
  { ok: boolean; dirty: number; partnerDirty: number; reason: string; cooldownLeft: number } {
  // Quote guarded NaN wanted for pricing but the stored value stayed
  // NaN/fractional through the sale (same leak as respawn).
  life.wanted = cleanWanted(life.wanted);
  const record = life.stolenVehicles[vehicleId];
  if (!record) return { ok: false, dirty: 0, partnerDirty: 0,
    reason: 'Xe này không phải xe bẩn của bạn, xưởng không nhận.', cooldownLeft: 0 };
  nowMs = stampMs(nowMs);
  const left = chopCooldownLeft(life, nowMs);
  if (left > 0) return { ok: false, dirty: 0, partnerDirty: 0, cooldownLeft: left,
    reason: `Xưởng đang tản hàng, quay lại sau ${Math.ceil(left / 60)} phút.` };
  // A future chop stamp (clock skew) made the elapsed time negative,
  // which still counted as a sale within the hour and taxed this one
  // with the repeat-sale penalty.
  const sinceChop = nowMs - life.chopLastAt;
  const recentSales = life.chopLastAt && sinceChop >= 0 && sinceChop < 3600_000 ? 1 : 0;
  const quote = chopQuote(record, { wanted: life.wanted, recentSales });
  if (!quote.ok) return { ok: false, dirty: 0, partnerDirty: 0,
    reason: quote.reason, cooldownLeft: 0 };
  delete life.stolenVehicles[vehicleId];
  life.soldVehicles[vehicleId] = nowMs + STOLEN_RESPAWN_MS;
  if (record.sourceId) life.soldVehicles[record.sourceId] = nowMs + STOLEN_RESPAWN_MS;
  life.chopDone = bump(life.chopDone);
  life.chopLastAt = nowMs;
  const partnerDirty = opts.splitWithPartner ? Math.floor(quote.dirty / 2) : 0;
  const dirty = quote.dirty - partnerDirty;
  if (!Number.isFinite(life.dirtyMoney) || life.dirtyMoney < 0) life.dirtyMoney = 0;
  life.dirtyMoney = Math.min(10_000_000, life.dirtyMoney + dirty);
  return { ok: true, dirty, partnerDirty, reason: '', cooldownLeft: CHOP_COOLDOWN_SEC };
}
/** Capture meter for a real police pursuit. Close + slow is dangerous;
 *  speed, distance and breaking line-of-sight shed pressure. */
export function policePursuitDelta(args: {
  wanted: number; speed: number; nearestPoliceDist: number;
  hotVehicle: boolean; hidden?: boolean; dt: number;
}): number {
  const dt = Number.isFinite(args.dt) ? Math.max(0, args.dt) : 0;
  if (!(args.wanted > 0)) return -12 * dt;
  // No visible unit (Infinity/NaN) or a unit far away cannot arrest
  // anyone: pressure only ever decays there. The old formula added the
  // slow/wanted/hot bonuses at ANY distance, so standing still with
  // the nearest patrol 100m+ away still filled the meter to a bust.
  const dist = Number.isFinite(args.nearestPoliceDist)
    ? Math.max(0, args.nearestPoliceDist) : Infinity;
  if (dist > 55) return (args.hidden ? -10 : dist > 115 ? -7 : -3.5) * dt;
  const speed = Number.isFinite(args.speed) ? Math.abs(args.speed) : 0;
  let pressure = dist < 7 ? 17 : dist < 14 ? 10 : dist < 28 ? 4.5 : .8;
  // Slow/stopped only matters when a unit is actually close enough to
  // box the player in; at 40m a stopped player is not yet caught.
  if (dist < 28)
    pressure += speed < 2.5 ? 7 : speed < 7 ? 2.5 : speed > 22 ? -6 : speed > 14 ? -2.5 : 0;
  else if (speed > 14) pressure -= 2.5;
  pressure += Math.max(0, Math.min(5, args.wanted) - 1) * 1.35;
  if (args.hotVehicle) pressure += 1.6;
  if (args.hidden) pressure -= 8;
  return pressure * dt;
}
export function applyPoliceBust(life: LifeState, money: number, nowMs: number,
  vehicleId?: string): { money: number; fine: number; paid: number; confiscated: number } {
  nowMs = stampMs(nowMs);
  // Negative wanted made the fine negative and paid<0 minted cash;
  // fractional wanted (2.71) made a fractional fine/wallet. Stars are
  // integers everywhere else (cleanWanted).
  const wanted = cleanWanted(life.wanted);
  const fine = 500 + wanted * 450;
  const cash = Number.isFinite(money) ? Math.max(0, Math.floor(money)) : 0;
  const paid = Math.min(cash, fine);
  if (!Number.isFinite(life.dirtyMoney) || life.dirtyMoney < 0) life.dirtyMoney = 0;
  const confiscated = Math.round(life.dirtyMoney * .45);
  life.dirtyMoney -= confiscated;
  life.wanted = 0; life.wantedAt = nowMs; life.theftBusted = bump(life.theftBusted);
  if (vehicleId && life.stolenVehicles[vehicleId]) {
    const sourceId = life.stolenVehicles[vehicleId].sourceId;
    delete life.stolenVehicles[vehicleId];
    life.soldVehicles[vehicleId] = nowMs + STOLEN_RESPAWN_MS;
    if (sourceId) life.soldVehicles[sourceId] = nowMs + STOLEN_RESPAWN_MS;
  }
  return { money: cash - paid, fine, paid, confiscated };
}

// ---- Collider pocket resolution ----
// Single-pass AABB push-out (PhysicsWorld) can leave a circle embedded
// when colliders overlap into a pocket: pushed out of A into B, then out
// of B back into A, oscillating every frame ("kẹt vật"). Iterate the
// push-out, and if still embedded, search outward rings for the nearest
// free spot so the player/vehicle always ends outside every collider.
// hw/hd are always the axis-aligned extents (camera/LOS/spatial-hash
// consumers rely on that). Round solids (fountain, tower, lighthouse,
// banyan) also carry `r`: the exact test is then circle-vs-circle, so
// the square corners of hw=hd=r do not become invisible blockers.
// Rotated long props (bench/planter/fence/bike...) carry `obb`: unit
// long axis (ux,uz) + exact half-length/half-width. The old chain of
// square AABB segments inflated a bench by ~0.2m past each end, so
// visually passable bench-planter gaps were sealed by invisible
// corners; circle-vs-OBB tracks the visual footprint at any angle.
// Player capsule radius: 0.48 made a ~0.96m-wide invisible body
// (shoulders ~0.44m) and sealed every sub-metre gap in the plaza.
// 0.36 keeps ~0.14m padding over the shoulder line, NPCs use 0.34.
export const PLAYER_RADIUS = 0.36;
export interface ObbLike { ux: number; uz: number; hl: number; hw: number; }
export interface AabbLike { x: number; z: number; hw: number; hd: number; y0?: number; y1?: number; r?: number; obb?: ObbLike; rad?: number; }
const COLLIDER_EPS = 1e-4;
/** A collider with corrupt fields (NaN centre/extents, negative
 *  extents, NaN radius/OBB axis) is an unknown solid: every NaN
 *  comparison answered 'clear', so bodies/cameras passed through it
 *  and vehicle resolution pushed the car to NaN/Infinity. Same
 *  conservative rule as an invalid body/footprint: it blocks. */
function validCollider(c: AabbLike): boolean {
  if (!c || !Number.isFinite(c.x + c.z + c.hw + c.hd) || c.hw < 0 || c.hd < 0)
    return false;
  if (c.y0 !== undefined && !Number.isFinite(c.y0)) return false;
  if (c.y1 !== undefined && !Number.isFinite(c.y1)) return false;
  if (c.r !== undefined && !(Number.isFinite(c.r) && c.r >= 0)) return false;
  if (c.rad !== undefined && !(Number.isFinite(c.rad) && c.rad >= 0)) return false;
  if (c.obb !== undefined) {
    const o = c.obb;
    if (!o || !Number.isFinite(o.ux + o.uz + o.hl + o.hw) || o.hl < 0 || o.hw < 0
      || o.ux * o.ux + o.uz * o.uz < 1e-9) return false;
  }
  return true;
}
function obbLocal(c: AabbLike, x: number, z: number): [number, number] {
  const dx = x - c.x, dz = z - c.z, o = c.obb!;
  return [dx * o.ux + dz * o.uz, -dx * o.uz + dz * o.ux];
}
export function insideAnyCollider(x: number, z: number, radius: number,
  colliders: AabbLike[], y = 0): boolean {
  // Invalid body (NaN pos/radius/y, negative radius) answered "clear"
  // everywhere: every comparison against NaN is false, so a NaN NPC/
  // player position read as open ground and pocket resolution skipped
  // it. Same conservative rule as vehicleOverlapsColliders.
  if (![x, z, radius, y].every(Number.isFinite) || radius < 0) return true;
  // Plain loop, no .some closure / obbLocal tuple: this scans the whole
  // 48m candidate list (~250 centre) every fixed step for the player,
  // twice per vehicle step, and per near NPC.
  const headY = y + 1.7;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (!validCollider(c)) return true;
    if (y > (c.y1 ?? Infinity)) continue;
    // Elevated solids (bridge deck/rails, stair treads) carry y0: a body
    // whose head (~1.7m over feet y) passes underneath is not blocked.
    if (headY <= (c.y0 ?? 0)) continue;
    const dx = x - c.x, dz = z - c.z;
    // Exact extent reject for every kind (hw/hd bound circle and OBB
    // footprints too): most of the 48m candidate list dies here.
    if (Math.abs(dx) >= c.hw + radius || Math.abs(dz) >= c.hd + radius) continue;
    if (c.r !== undefined) {
      const rr = c.r + radius - COLLIDER_EPS;
      if (dx * dx + dz * dz < rr * rr) return true;
      continue;
    }
    if (c.obb !== undefined) {
      const o = c.obb;
      const u = dx * o.ux + dz * o.uz, v = -dx * o.uz + dz * o.ux;
      const du = u - Math.max(-o.hl, Math.min(o.hl, u));
      const dv = v - Math.max(-o.hw, Math.min(o.hw, v));
      const rr = radius - COLLIDER_EPS;
      if (du * du + dv * dv < rr * rr) return true;
      continue;
    }
    if (Math.abs(dx) < c.hw + radius - COLLIDER_EPS
      && Math.abs(dz) < c.hd + radius - COLLIDER_EPS) return true;
  }
  return false;
}
// ---- TPS camera collision (segment, not endpoint) ----
// The old camera check only tested whether the DESIRED point sat inside
// an AABB, then lerped 55% toward the focus once: a wall between player
// and camera (endpoint already past it) never pulled the camera in, a
// deep-inside endpoint stayed inside after one 55% lerp, round/rotated
// solids blocked their square corners, elevated solids (y0: bridge
// decks/arches) blocked the air underneath, and the smoothing lerp then
// dragged the camera through the wall over several frames anyway.
// cameraSegmentHitT returns the earliest t in [0,1] where the
// focus->desired segment enters a collider expanded by `radius`
// (near-plane margin), honouring exact circle/OBB footprints and the
// y0..y1 span along the segment. 1 = clear all the way.
function slabT(p: number, d: number, lo: number, hi: number,
  cur: [number, number]): boolean {
  if (Math.abs(d) < 1e-9) return p >= lo && p <= hi;
  let a = (lo - p) / d, b = (hi - p) / d;
  if (a > b) { const t = a; a = b; b = t; }
  if (a > cur[0]) cur[0] = a;
  if (b < cur[1]) cur[1] = b;
  return cur[0] <= cur[1];
}
const CAM_IV: [number, number] = [0, 1]; // scratch, cameraSegmentHitT is not reentrant
const CAM_PIECE: [number, number] = [0, 1];
/** Exact t-interval where a 2D segment is within `radius` of a rect
 *  (half extents a,b) in local space: the rounded-corner expansion
 *  insideAnyCollider tests. Expanding both slabs by radius instead
 *  (the old camera code) squares the corners: a boom grazing a bench
 *  corner 0.358m clear of the core (> the 0.32 margin) still reported
 *  a hit at t=0.79 and slammed the camera to the player's head, and
 *  the same square corners blocked eye-level LOS. The rounded rect is
 *  the union of the two face slabs and the four corner circles; the
 *  shape is convex, so the union of piece intervals is one interval.
 *  Writes [enter,exit] into `iv`, false when the segment stays clear. */
function roundedRectInterval(pu: number, pv: number, du: number, dv: number,
  a: number, b: number, radius: number, iv: [number, number]): boolean {
  const r = Math.max(0, radius);
  let enter = Infinity, exit = -Infinity;
  for (let piece = 0; piece < 2; piece++) {
    const p = CAM_PIECE; p[0] = 0; p[1] = 1;
    if (slabT(pu, du, -(piece ? a : a + r), piece ? a : a + r, p)
      && slabT(pv, dv, -(piece ? b + r : b), piece ? b + r : b, p)) {
      if (p[0] < enter) enter = p[0];
      if (p[1] > exit) exit = p[1];
    }
  }
  const aa = du * du + dv * dv;
  if (aa < 1e-9) {
    const cu = pu - Math.max(-a, Math.min(a, pu));
    const cv = pv - Math.max(-b, Math.min(b, pv));
    if (cu * cu + cv * cv <= r * r) { enter = 0; exit = 1; }
  } else {
    for (let corner = 0; corner < 4; corner++) {
      const px = pu - (corner & 1 ? a : -a), pz = pv - (corner & 2 ? b : -b);
      const bb = 2 * (px * du + pz * dv), cc = px * px + pz * pz - r * r;
      const disc = bb * bb - 4 * aa * cc;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      const lo = Math.max(0, (-bb - sq) / (2 * aa));
      const hi = Math.min(1, (-bb + sq) / (2 * aa));
      if (lo > hi) continue;
      if (lo < enter) enter = lo;
      if (hi > exit) exit = hi;
    }
  }
  if (enter > exit) return false;
  iv[0] = enter; iv[1] = exit;
  return true;
}
export function cameraSegmentHitT(
  fx: number, fy: number, fz: number,
  tx: number, ty: number, tz: number,
  colliders: AabbLike[], radius = 0.32): number {
  // NaN radius made every slab comparison false and reported the boom
  // clear through walls; non-finite endpoints are blocked at the focus.
  if (![fx, fy, fz, tx, ty, tz].every(Number.isFinite)) return 0;
  radius = Number.isFinite(radius) ? Math.max(0, radius) : 0.32;
  const dx = tx - fx, dy = ty - fy, dz = tz - fz;
  const segMinX = Math.min(fx, tx) - radius, segMaxX = Math.max(fx, tx) + radius;
  const segMinZ = Math.min(fz, tz) - radius, segMaxZ = Math.max(fz, tz) + radius;
  let best = 1;
  for (const c of colliders) {
    if (!validCollider(c)) return 0;
    // Exact reject: hw/hd are the axis-aligned extents of every
    // footprint kind (circle r and OBB both fit inside), so a collider
    // whose AABB misses the segment bbox cannot be entered. This runs
    // per render frame over the ~250-candidate centre list; the old
    // code also allocated an interval tuple per candidate.
    if (c.x + c.hw < segMinX || c.x - c.hw > segMaxX
      || c.z + c.hd < segMinZ || c.z - c.hd > segMaxZ) continue;
    const iv = CAM_IV; iv[0] = 0; iv[1] = 1;
    if (c.r !== undefined) {
      const rr = c.r + radius, px = fx - c.x, pz = fz - c.z;
      const a = dx * dx + dz * dz;
      if (a < 1e-9) { if (px * px + pz * pz >= rr * rr) continue; }
      else {
        const b = 2 * (px * dx + pz * dz), cc = px * px + pz * pz - rr * rr;
        const disc = b * b - 4 * a * cc;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        iv[0] = Math.max(0, (-b - sq) / (2 * a));
        iv[1] = Math.min(1, (-b + sq) / (2 * a));
        if (iv[0] > iv[1]) continue;
      }
    } else {
      // Rect footprint (AABB or OBB) in local space. The square-slab
      // interval is exact unless an endpoint lies in a corner square
      // (|u|>a and |v|>b): face entry/exit points are inside the
      // rounded shape and convexity keeps the whole interval inside,
      // so only corner-grazing segments pay for the exact interval.
      let pu: number, pv: number, du: number, dv: number, a: number, b: number;
      if (c.obb !== undefined) {
        const o = c.obb, fdx = fx - c.x, fdz = fz - c.z, tdx = tx - c.x, tdz = tz - c.z;
        pu = fdx * o.ux + fdz * o.uz; pv = -fdx * o.uz + fdz * o.ux;
        du = (tdx * o.ux + tdz * o.uz) - pu; dv = (-tdx * o.uz + tdz * o.ux) - pv;
        a = o.hl; b = o.hw;
      } else {
        pu = fx - c.x; pv = fz - c.z; du = dx; dv = dz; a = c.hw; b = c.hd;
      }
      if (!slabT(pu, du, -a - radius, a + radius, iv)) continue;
      if (!slabT(pv, dv, -b - radius, b + radius, iv)) continue;
      if (((Math.abs(pu + du * iv[0]) > a && Math.abs(pv + dv * iv[0]) > b)
        || (Math.abs(pu + du * iv[1]) > a && Math.abs(pv + dv * iv[1]) > b))
        && !roundedRectInterval(pu, pv, du, dv, a, b, radius, iv)) continue;
    }
    // Vertical span along the same t interval (expanded by the margin):
    // a deck overhead or a low planter under the ray must not block.
    if (!slabT(fy, dy, (c.y0 ?? 0) - radius, (c.y1 ?? Infinity) + radius, iv)) continue;
    if (iv[0] < best) best = iv[0];
    if (best <= 0) break;
  }
  return best;
}
/** Eye-level line of sight between two ground points: a tall solid
 *  (building/wall) between them blocks, a low planter/kerb the eye
 *  passes over does not. Used so a theft prompt never offers a car
 *  on the far side of a wall the player cannot reach or see. */
export function lineOfSightClear(
  x0: number, z0: number, x1: number, z1: number,
  colliders: AabbLike[], y = 0,
): boolean {
  return cameraSegmentHitT(x0, y + 1.25, z0, x1, y + 1.25, z1,
    colliders, 0.04) >= 0.985;
}
/** May a pocket settle move the centre from (ox,oz) to (cx,cz) without
 *  jumping through a wall? The straight path may START embedded (that
 *  is the pocket) and slide out, but once it is outside the expanded
 *  footprint it may never re-enter, it may never enter a solid core it
 *  started outside of, and exiting a core it started inside must be a
 *  short nearest-face exit landing just past that face — traversing a
 *  wall core and landing metres beyond it is exactly the old
 *  settle-through-the-building teleport. `inside` is the body-expanded
 *  test, `core` the unexpanded/shrunk solid test. */
export function settlePathClear(
  ox: number, oz: number, cx: number, cz: number,
  inside: (x: number, z: number) => boolean,
  core: (x: number, z: number) => boolean,
): boolean {
  if (![ox, oz, cx, cz].every(Number.isFinite)) return false;
  const dx = cx - ox, dz = cz - oz;
  const dist = Math.hypot(dx, dz);
  const steps = Math.max(1, Math.ceil(dist / 0.05));
  let outside = false, coreOutside = false, wasCore = false, coreExit = -1;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps, x = ox + dx * f, z = oz + dz * f;
    if (inside(x, z)) { if (outside) return false; }
    else outside = true;
    if (core(x, z)) {
      if (coreOutside) return false; // entered a solid it started outside
      wasCore = true;
    } else {
      if (wasCore && coreExit < 0) coreExit = dist * f;
      coreOutside = true;
    }
  }
  if (coreExit >= 0 && (coreExit > 0.85 || dist - coreExit > 0.95))
    return false;
  return true;
}
export function resolveColliderPocket(pos: { x: number; z: number }, radius: number,
  colliders: AabbLike[], y = 0): boolean {
  // Unmeasurable body: never move it (ring search on NaN coordinates
  // would "settle" it to a NaN candidate and report success).
  if (![pos?.x, pos?.z, radius, y].every(Number.isFinite) || radius < 0)
    return false;
  // Clear case first (the overwhelmingly common one: 2x per vehicle
  // step, per near NPC, per player step): insideAnyCollider applies
  // the same y-span filter internally, so building the `relevant`
  // copy up front was a ~250-entry array allocation per call for
  // nothing. Only an actually-embedded body pays for the copy.
  if (!insideAnyCollider(pos.x, pos.z, radius, colliders, y)) return false;
  // Embedded only by an unmeasurable solid: never ring-search/push
  // against NaN geometry (that settled the body to NaN coordinates).
  // Plain loop, no .some closure (r12 hot-path rule, as insideAnyCollider).
  for (let i = 0; i < colliders.length; i++)
    if (!validCollider(colliders[i])) return false;
  const relevant = colliders.filter(c => !(y > (c.y1 ?? Infinity)) && !(y + 1.7 <= (c.y0 ?? 0)));
  const ox = pos.x, oz = pos.z;
  for (let pass = 0; pass < 8; pass++) {
    for (const c of relevant) {
      const dx = pos.x - c.x, dz = pos.z - c.z;
      if (c.r !== undefined) { // radial push-out for round solids
        const rr = c.r + radius, d = Math.hypot(dx, dz);
        if (d < rr - COLLIDER_EPS) {
          const s = (rr + 0.001) / (d || 1);
          pos.x = c.x + (d ? dx : 1) * s; pos.z = c.z + dz * s;
        }
        continue;
      }
      if (c.obb !== undefined) { // circle-vs-OBB push-out along closest point
        const o = c.obb;
        const [u, v] = obbLocal(c, pos.x, pos.z);
        const cu = Math.max(-o.hl, Math.min(o.hl, u));
        const cv = Math.max(-o.hw, Math.min(o.hw, v));
        const du = u - cu, dv = v - cv, d = Math.hypot(du, dv);
        if (d > 1e-6) {
          if (d < radius - COLLIDER_EPS) {
            const nu = cu + du / d * (radius + 0.001);
            const nv = cv + dv / d * (radius + 0.001);
            pos.x = c.x + nu * o.ux - nv * o.uz;
            pos.z = c.z + nu * o.uz + nv * o.ux;
          }
        } else { // centre inside the box: exit through the nearest face
          const pu = o.hl + radius - Math.abs(u), pv = o.hw + radius - Math.abs(v);
          let nu = u, nv = v;
          if (pu < pv) nu = Math.sign(u || 1) * (o.hl + radius + 0.001);
          else nv = Math.sign(v || 1) * (o.hw + radius + 0.001);
          pos.x = c.x + nu * o.ux - nv * o.uz;
          pos.z = c.z + nu * o.uz + nv * o.ux;
        }
        continue;
      }
      const px = c.hw + radius - Math.abs(dx), pz = c.hd + radius - Math.abs(dz);
      if (px > COLLIDER_EPS && pz > COLLIDER_EPS) {
        // Land a hair outside the expanded AABB: landing exactly on the
        // boundary used to re-trigger insideAnyCollider on float error
        // (penetration ~1e-15), fall through to the ring search and
        // teleport the player ~0.5-1m sideways ("kẹt vật"/giật).
        if (px < pz) pos.x = c.x + Math.sign(dx || 1) * (c.hw + radius + 0.001);
        else pos.z = c.z + Math.sign(dz || 1) * (c.hd + radius + 0.001);
      }
    }
    if (!insideAnyCollider(pos.x, pos.z, radius, relevant, y)) return true;
  }
  // Pocket: nearest free ring candidate around the original position.
  // Fine rings first (a 0.5m first ring overshot shallow embeds), and
  // among free candidates on a ring pick the one closest to where the
  // push-out passes left us, not the first angle scanned (east bias).
  const px0 = pos.x, pz0 = pos.z;
  // Prefer a same-side settle: a ring candidate reachable without
  // crossing a wall beats a nearer candidate on the wall's far side
  // (the old search happily teleported through a thin wall/building
  // corner). Only if no path-clear spot exists nearby (deep embed in
  // a big solid, authored-point recovery) fall back to the plain
  // nearest-free search below.
  for (let ring = 0.1; ring <= 3.2; ring += 0.1) {
    const steps = Math.max(16, Math.round(ring * 12));
    let best: { x: number; z: number } | null = null, bestD = Infinity;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const cx = ox + Math.cos(a) * ring, cz = oz + Math.sin(a) * ring;
      if (insideAnyCollider(cx, cz, radius, relevant, y)) continue;
      if (!settlePathClear(ox, oz, cx, cz,
        (x, z) => insideAnyCollider(x, z, radius, relevant, y),
        (x, z) => insideAnyCollider(x, z, 0, relevant, y))) continue;
      const d = (cx - px0) ** 2 + (cz - pz0) ** 2;
      if (d < bestD) { bestD = d; best = { x: cx, z: cz }; }
    }
    if (best) { pos.x = best.x; pos.z = best.z; return true; }
  }
  // Plain nearest-free fallback is deep-embed recovery only (centre
  // inside a solid core: authored point/spawn inside a building).
  // A pocket centre outside every core must NOT jump through the
  // thin wall beside it; it stays put and movement/push-out (or the
  // caller's own fallback) resolves it on the same side.
  if (!insideAnyCollider(ox, oz, 0, relevant, y)) return true;
  for (let ring = 0.1; ring <= 24; ring += ring < 2 ? 0.1 : 0.25) {
    const steps = Math.max(16, Math.round(ring * 12));
    let best: { x: number; z: number } | null = null, bestD = Infinity;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const cx = ox + Math.cos(a) * ring, cz = oz + Math.sin(a) * ring;
      if (insideAnyCollider(cx, cz, radius, relevant, y)) continue;
      const d = (cx - px0) ** 2 + (cz - pz0) ** 2;
      if (d < bestD) { bestD = d; best = { x: cx, z: cz }; }
    }
    if (best) { pos.x = best.x; pos.z = best.z; return true; }
  }
  return true; // still embedded in a >24m solid: caller re-queries wider
}

// ---- Vehicle footprint ----
// A single centre circle of radius max(width, length*.32) (the old
// Game.updateVehicle call) is wrong both ways for a car: sedan r=1.85
// blocks ~0.93m of empty air on each flank yet lets the nose/tail
// (half-length 2.33) sink ~0.48m into walls. Two circles on the
// centreline (front/rear quarters) match the body: flank clearance
// ~width/2, nose reach ~length/2. Returns true if any push happened;
// the caller translates the whole vehicle by the resolved centre.
// Game wiring (1 line, replacing the collide() call in updateVehicle):
//   resolveVehicleColliders(v.group.position, v.group.rotation.y,
//     spec.length, spec.width, this.colliders.query(pos.x,pos.z,48), pos.y)
export function vehicleCircles(length: number, width: number):
  { offset: number; radius: number }[] {
  // NaN dims produced NaN circles that silently disabled contact.
  if (!Number.isFinite(length) || length <= 0) length = 4.6;
  if (!Number.isFinite(width) || width <= 0) width = 1.85;
  if (length < 2.6) return [{ offset: 0, radius: Math.max(width / 2, length * 0.34) }];
  const radius = width * 0.58;
  const offset = Math.max(0, length / 2 - radius);
  return [{ offset, radius }, { offset: -offset, radius }];
}
/** Exact vehicle OBB vs one static collider. Returns penetration depth
 *  (<=0 clear) and writes the minimum push-out axis (pointing from the
 *  collider toward the vehicle) into `axis`. The old two-circle
 *  footprint let all four body corners sink into walls/planters while
 *  turning or parking at an angle — the visible "xe xuyên nhà" defect.
 *  Circle colliders use closest-point OBB/circle; AABB/OBB colliders
 *  use SAT on both shapes' axes. */
const VEH_AXIS = { x: 0, z: 0 };
function vehicleColliderPenetration(
  x: number, z: number, fx: number, fz: number,
  hl: number, hw: number, vehRad: number,
  c: AabbLike, y: number,
): number {
  if (y > (c.y1 ?? Infinity) || y + 1.7 <= (c.y0 ?? 0)) return -1;
  const dx = x - c.x, dz = z - c.z;
  const reach = vehRad + (c.rad ?? Math.hypot(c.hw, c.hd));
  if (dx * dx + dz * dz > reach * reach) return -1;
  if (c.r !== undefined) {
    // Circle centre in vehicle local space (u forward, v side).
    const cu = -(dx * fx + dz * fz); // collider centre: forward coord
    const cv = dx * fz - dz * fx; // collider centre: side coord
    const pu = Math.max(-hl, Math.min(hl, cu));
    const pv = Math.max(-hw, Math.min(hw, cv));
    const du = cu - pu, dv = cv - pv;
    const d2 = du * du + dv * dv;
    if (d2 > 1e-9) {
      const d = Math.sqrt(d2), pen = c.r - d;
      if (pen <= 0) return pen;
      // Push vehicle away from the closest point on its own body.
      VEH_AXIS.x = -(fx * (du / d) + -fz * (dv / d));
      VEH_AXIS.z = -(fz * (du / d) + fx * (dv / d));
      return pen;
    }
    // Circle centre inside the body: exit through the nearest face.
    const puPen = hl + c.r - Math.abs(cu), pvPen = hw + c.r - Math.abs(cv);
    if (puPen < pvPen) {
      const sign = cu >= 0 ? -1 : 1; // move opposite the centre offset
      VEH_AXIS.x = fx * sign; VEH_AXIS.z = fz * sign;
      return puPen;
    }
    const sign = cv >= 0 ? -1 : 1;
    VEH_AXIS.x = -fz * sign; VEH_AXIS.z = fx * sign;
    return pvPen;
  }
  // Collider axes + half extents.
  let cux: number, cuz: number, chl: number, chw: number;
  if (c.obb !== undefined) {
    cux = c.obb.ux; cuz = c.obb.uz; chl = c.obb.hl; chw = c.obb.hw;
  } else {
    cux = 1; cuz = 0; chl = c.hw; chw = c.hd;
  }
  let best = Infinity, bestAx = fx, bestAz = fz, bestSign = 1;
  for (let ai = 0; ai < 4; ai++) {
    const ax = ai === 0 ? fx : ai === 1 ? -fz : ai === 2 ? cux : -cuz;
    const az = ai === 0 ? fz : ai === 1 ? fx : ai === 2 ? cuz : cux;
    const ra = hl * Math.abs(ax * fx + az * fz)
      + hw * Math.abs(ax * -fz + az * fx);
    const rb = chl * Math.abs(ax * cux + az * cuz)
      + chw * Math.abs(ax * -cuz + az * cux);
    const dist = dx * ax + dz * az;
    const overlap = ra + rb - Math.abs(dist);
    if (overlap <= 0) return overlap;
    if (overlap < best) {
      best = overlap; bestAx = ax; bestAz = az;
      bestSign = dist >= 0 ? 1 : -1;
    }
  }
  VEH_AXIS.x = bestAx * bestSign; VEH_AXIS.z = bestAz * bestSign;
  return best;
}
/** True when the exact vehicle footprint overlaps any static collider
 *  (plus `margin` clearance). Used to hard-stop route-locked traffic
 *  and to validate spawns/summons before they become visible. */
export function vehicleOverlapsColliders(
  x: number, z: number, yaw: number, length: number, width: number,
  colliders: AabbLike[], y = 0, margin = 0,
): boolean {
  // Invalid footprint (NaN yaw/pos/margin, non-positive dims) used to
  // answer inconsistently (clear far away, overlapping near a wall,
  // NaN margin overlapping everywhere). Conservative: treat as
  // overlapping so spawn/summon/traffic checks never green-light it.
  // Negative margin stays legal: the settle core test shrinks by 0.25.
  if (![x, z, yaw, length, width, y, margin].every(Number.isFinite)
    || length <= 0 || width <= 0) return true;
  // Forward/half-extents/radius once per query, not per collider:
  // traffic overlap checks run this over grid cells many times per
  // step, and the per-collider sin/cos/hypot dominated the cost.
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const hl = length / 2 + margin, hw = width / 2 + margin;
  const vehRad = Math.hypot(hl, hw);
  for (let i = 0; i < colliders.length; i++) {
    if (!validCollider(colliders[i])) return true;
    if (vehicleColliderPenetration(x, z, fx, fz, hl, hw, vehRad,
      colliders[i], y) > 0) return true;
  }
  return false;
}
export function resolveVehicleColliders(
  pos: { x: number; z: number }, yaw: number, length: number, width: number,
  colliders: AabbLike[], y = 0, margin = 0.004,
): boolean {
  // NaN yaw/pos resolved to a NaN/Infinity position (penetration
  // Infinity along a NaN axis). Never move a body we cannot measure.
  if (![pos?.x, pos?.z, yaw, length, width, y, margin].every(Number.isFinite)
    || length <= 0 || width <= 0) return false;
  // Corrupt collider geometry resolved to a NaN/Infinity position
  // (penetration Infinity along a NaN axis). Never move the car.
  // Plain loop, no .some closure (r12 hot-path rule, as insideAnyCollider).
  for (let i = 0; i < colliders.length; i++)
    if (!validCollider(colliders[i])) return false;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const hl = length / 2 + margin, hw = width / 2 + margin;
  const vehRad = Math.hypot(hl, hw);
  let hit = false;
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (let i = 0; i < colliders.length; i++) {
      const pen = vehicleColliderPenetration(pos.x, pos.z, fx, fz,
        hl, hw, vehRad, colliders[i], y);
      if (pen > 0) {
        pos.x += VEH_AXIS.x * (pen + 0.002);
        pos.z += VEH_AXIS.z * (pen + 0.002);
        hit = true; moved = true;
      }
    }
    if (!moved) break;
  }
  if (hit && vehicleOverlapsColliders(pos.x, pos.z, yaw, length, width,
    colliders, y, 0)) {
    // Corner pocket narrower than the body (two solids fighting):
    // settle at the nearest genuinely clear centre instead of leaving
    // a corner buried in a building. Small radius only — this is a
    // contact settle, never a teleport across the map, and never
    // through a wall: the candidate must be reachable along a path
    // that exits the pocket without crossing a solid (settlePathClear).
    // No such candidate: stay overlapped and let the caller revert
    // the substep instead of clipping to the wall's far side.
    const ox = pos.x, oz = pos.z;
    outer: for (let ring = 0.1; ring <= 3.2; ring += 0.1) {
      const steps = Math.max(16, Math.round(ring * 14));
      let bestX = 0, bestZ = 0, bestD = Infinity;
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const cx = ox + Math.cos(a) * ring, cz = oz + Math.sin(a) * ring;
        if (vehicleOverlapsColliders(cx, cz, yaw, length, width,
          colliders, y, 0)) continue;
        if (!settlePathClear(ox, oz, cx, cz,
          (x, z) => vehicleOverlapsColliders(x, z, yaw, length, width,
            colliders, y, 0),
          (x, z) => vehicleOverlapsColliders(x, z, yaw, length, width,
            colliders, y, -0.25))) continue;
        const d = (cx - ox) ** 2 + (cz - oz) ** 2;
        if (d < bestD) { bestD = d; bestX = cx; bestZ = cz; }
      }
      if (bestD < Infinity) { pos.x = bestX; pos.z = bestZ; break outer; }
    }
  }
  return hit;
}

// ---- Driving physics helpers (QA round 6) ----
// Pure so handling/pursuit/rival behaviour is unit-testable without a
// renderer. Game.ts owns positions; these own the numbers.

/** Yaw rate (rad/s) for a steered vehicle. The old inline formula
 *  (steer*spec*grip*clamp(speed/7)) gave a sedan a ~13 m turning
 *  radius at parking speed and a boat ~140 m at full speed, while
 *  Space "drift" only braked and never sharpened the turn the drift
 *  stages advertise. Low speed now ramps in by 3.4 m/s, high speed
 *  falls off, handbrake at speed genuinely rotates the car. */
export function vehicleTurnRate(args: {
  steer: number; speed: number; steerSpec: number; grip: number;
  wheels: number; boat?: boolean; handbrake?: boolean;
}): number {
  return vehicleTurnRateRaw(args.steer, args.speed, args.steerSpec,
    args.grip, args.wheels, !!args.boat, !!args.handbrake);
}
/** Allocation-free twin for the per-step driving call (no args object). */
export function vehicleTurnRateRaw(steer: number, speed: number,
  steerSpec: number, grip: number, wheels: number,
  boat: boolean, handbrake: boolean): number {
  // NaN speed/spec/grip returned NaN yaw rate, rotating the vehicle
  // to a NaN heading it could never recover from.
  if (![steer, speed, steerSpec, grip].every(Number.isFinite)) return 0;
  // Out-of-spec inputs (steer 100, negative spec) spun the vehicle at
  // thousands of rad/s or steered it backwards. Real specs: steer
  // -1..1, steerSpec/grip <= ~1.2.
  steer = Math.max(-1, Math.min(1, steer));
  steerSpec = Math.max(0, Math.min(2, steerSpec));
  grip = Math.max(0, Math.min(2, grip));
  const av = Math.abs(speed);
  if (av < 0.05 || !steer) return 0;
  const dir = Math.sign(speed);
  if (boat) {
    const rudder = 0.3 + 0.7 * Math.min(1, av / 8);
    const fall = 1 / (1 + Math.max(0, av - 13) / 26);
    return steer * dir * Math.min(0.46, steerSpec * rudder * fall * 1.15);
  }
  const base = steerSpec * grip * (wheels === 2 ? 1.18 : 0.98);
  const ramp = Math.min(1, av / 3.4);
  const fall = 1 / (1 + Math.max(0, av - 14) / 30);
  const drift = handbrake && av > 7 ? 1.45 : 1;
  return steer * dir * base * ramp * fall * drift;
}

/** Speed retained after a vehicle-vehicle impact, by how head-on the
 *  heading is toward the other vehicle's centre (1 = dead ahead).
 *  A side scrape must not stop the car like a head-on crash. */
export function vehicleImpactFactor(headingDot: number): number {
  // NaN dot fell through to the side-scrape factor, keeping 95% speed
  // through a measured vehicle contact. Unmeasurable = head-on.
  if (Number.isNaN(headingDot)) return 0.4;
  return headingDot > 0.75 ? 0.4 : headingDot > 0.4 ? 0.65
    : headingDot > 0.1 ? 0.85 : 0.95;
}

/** Speed retained after hitting a static collider, by penetration
 *  resolved relative to the step travelled: head-on resolves ~the
 *  whole step, a wall scrape only a sliver. */
export function crashSpeedFactor(pushDist: number, stepDist: number): number {
  // NaN/Infinity inputs made the factor NaN, poisoning vehicle speed.
  const step = Number.isFinite(stepDist) ? Math.max(0.01, stepDist) : 0.01;
  const push = Number.isFinite(pushDist) ? Math.max(0, pushDist)
    : pushDist === Infinity ? step : 0;
  const ratio = Math.min(1, push / step);
  return 1 - 0.65 * ratio;
}

/** Push `pos` out of another vehicle's footprint (OBB vs OBB via
 *  SAT on both vehicles' axes, exact half-width so side-by-side cars
 *  keep only their real clearance). Circle-pair resolution pushed
 *  the wrong way once centres crossed in a deep overlap. Returns
 *  push distance; 0 = no touch. The other vehicle is immovable
 *  (parked/route-locked); callers decide the speed consequence. */
export function resolveVehiclePair(
  pos: { x: number; z: number }, yaw: number, length: number, width: number,
  other: { x: number; z: number; yaw: number; length: number; width: number },
): number {
  return resolveVehiclePairRaw(pos, yaw, length, width,
    other.x, other.z, other.yaw, other.length, other.width);
}
/** Allocation-free twin for per-step vehicle contact (no other-object,
 *  no axes tuple array). Identical SAT math and axis order. */
export function resolveVehiclePairRaw(
  pos: { x: number; z: number }, yaw: number, length: number, width: number,
  ox: number, oz: number, oyaw: number, olength: number, owidth: number,
  margin = 0,
): number {
  // A negative margin would licence real body overlap (the traffic
  // turnaround graze allowance did exactly that: bodies sank 0.65m
  // into each other before contact counted). Pair clearance may
  // only ever add separation, never subtract it.
  if (margin < 0) margin = 0;
  // NaN yaw/dims or an infinite margin pushed pos to NaN/Infinity with
  // an Infinity push distance. Unmeasurable pair: no push, no mutation.
  if (![pos?.x, pos?.z, yaw, length, width, ox, oz, oyaw, olength, owidth]
    .every(Number.isFinite) || length <= 0 || width <= 0
    || olength <= 0 || owidth <= 0) return 0;
  if (!Number.isFinite(margin)) margin = 0;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const ofx = Math.sin(oyaw), ofz = Math.cos(oyaw);
  const overlap = pairSatOverlap(pos.x, pos.z, fx, fz, length, width,
    ox, oz, ofx, ofz, olength, owidth, margin);
  if (overlap <= 0) return 0;
  pos.x += PAIR_AXIS.x * overlap;
  pos.z += PAIR_AXIS.z * overlap;
  return overlap;
}
/** SAT overlap depth (<=0 clear) with precomputed forwards; writes
 *  the minimum push axis into PAIR_AXIS. Shared by resolve (push)
 *  and overlap tests so the test path allocates no probe object and
 *  callers scanning many pairs compute their own trig once. */
const PAIR_AXIS = { x: 0, z: 0 };
function pairSatOverlap(
  x: number, z: number, fx: number, fz: number,
  length: number, width: number,
  ox: number, oz: number, ofx: number, ofz: number,
  olength: number, owidth: number, margin: number,
): number {
  const dx = x - ox, dz = z - oz;
  let bestOverlap = Infinity, bestAx = fx, bestAz = fz, bestSign = 1;
  for (let ai = 0; ai < 4; ai++) {
    const ax = ai === 0 ? fx : ai === 1 ? -fz : ai === 2 ? ofx : -ofz;
    const az = ai === 0 ? fz : ai === 1 ? fx : ai === 2 ? ofz : ofx;
    const ra = (length / 2) * Math.abs(ax * fx + az * fz)
      + (width / 2) * Math.abs(ax * -fz + az * fx);
    const rb = (olength / 2) * Math.abs(ax * ofx + az * ofz)
      + (owidth / 2) * Math.abs(ax * -ofz + az * ofx);
    const dist = dx * ax + dz * az;
    const overlap = ra + rb + margin - Math.abs(dist);
    if (overlap <= 0) return overlap;
    if (overlap < bestOverlap) {
      bestOverlap = overlap; bestAx = ax; bestAz = az;
      bestSign = dist >= 0 ? 1 : -1;
    }
  }
  PAIR_AXIS.x = bestAx * bestSign;
  PAIR_AXIS.z = bestAz * bestSign;
  return bestOverlap;
}
/** Exact OBB-vs-OBB overlap test (no mutation), optional clearance. */
export function vehiclePairOverlaps(
  x: number, z: number, yaw: number, length: number, width: number,
  ox: number, oz: number, oyaw: number, olength: number, owidth: number,
  margin = 0,
): boolean {
  return vehiclePairOverlapsFwd(x, z, Math.sin(yaw), Math.cos(yaw),
    length, width, ox, oz, oyaw, olength, owidth, margin);
}
/** Twin with the caller's forward precomputed (pair scans). */
export function vehiclePairOverlapsFwd(
  x: number, z: number, fx: number, fz: number,
  length: number, width: number,
  ox: number, oz: number, oyaw: number, olength: number, owidth: number,
  margin = 0,
): boolean {
  if (margin < 0) margin = 0;
  // Same conservative rule as vehicleOverlapsColliders: an invalid
  // footprint never reads as clear space. NaN margin means no margin.
  if (![x, z, fx, fz, length, width, ox, oz, oyaw, olength, owidth]
    .every(Number.isFinite) || length <= 0 || width <= 0
    || olength <= 0 || owidth <= 0) return true;
  if (!Number.isFinite(margin)) margin = 0;
  return pairSatOverlap(x, z, fx, fz, length, width,
    ox, oz, Math.sin(oyaw), Math.cos(oyaw), olength, owidth, margin) > 0;
}

/** Largest yaw between yawBefore and yawAfter whose overlap count
 *  does not exceed the count at yawBefore. Reverting translation
 *  alone let a pocketed vehicle keep rotating in place, corners
 *  sweeping through walls/other vehicles a fraction of a radian per
 *  substep; clamping the yaw stops the sweep at contact while still
 *  allowing rotation that reduces an existing overlap (escape). */
export function clampYawToOverlap(
  yawBefore: number, yawAfter: number,
  overlapCount: (yaw: number) => number,
): number {
  // A NaN yawAfter (NaN turn rate upstream) must not become the
  // vehicle's permanent heading; hold the last finite yaw.
  if (!Number.isFinite(yawAfter))
    return Number.isFinite(yawBefore) ? yawBefore : 0;
  if (!Number.isFinite(yawBefore)) return yawAfter;
  if (yawAfter === yawBefore) return yawAfter;
  const base = overlapCount(yawBefore);
  if (overlapCount(yawAfter) <= base) return yawAfter;
  let lo = 0, hi = 1;
  for (let i = 0; i < 5; i++) {
    const mid = (lo + hi) / 2;
    if (overlapCount(yawBefore + (yawAfter - yawBefore) * mid) <= base)
      lo = mid;
    else hi = mid;
  }
  return yawBefore + (yawAfter - yawBefore) * lo;
}

/** Police cruise speed for a pursuit unit. Close in, match the
 *  target and settle at a standoff instead of driving through a
 *  stopped player and orbiting them forever. */
export function policeWantSpeed(args: {
  dist: number; targetSpeed: number; wanted: number; index: number;
}): number {
  // NaN wanted/index/targetSpeed made the pursuit unit's want-speed
  // NaN and froze (or NaN'd) the unit for the rest of the chase.
  const wanted = Number.isFinite(args.wanted)
    ? Math.max(0, Math.min(5, args.wanted)) : 0;
  const index = Number.isFinite(args.index) ? Math.max(0, Math.min(8, args.index)) : 0;
  const dist = Number.isFinite(args.dist) ? Math.max(0, args.dist) : Infinity;
  const targetSpeed = Number.isFinite(args.targetSpeed)
    ? Math.max(0, args.targetSpeed) : 0;
  const maxSpeed = 23 + wanted * 3.2 + index * 1.2;
  if (dist < 8)
    return Math.max(0, Math.min(maxSpeed,
      targetSpeed + (dist - 5.5) * 1.1));
  return dist > 95 ? maxSpeed + 7 : maxSpeed;
}

/** Rival Vy's target speed: ease off for heading error and for the
 *  checkpoint approach. Flat speed + a 1.6 rad/s turn cap made her
 *  orbit a checkpoint inside her own turning radius forever. */
export function rivalTargetSpeed(base: number, headingErr: number, dist: number): number {
  // NaN base/heading made Vy's target speed NaN (rival frozen forever).
  const b = Number.isFinite(base) ? Math.max(0, base) : 0;
  const err = Number.isFinite(headingErr) ? Math.abs(headingErr) : Math.PI;
  const d = Number.isFinite(dist) ? Math.max(0, dist) : Infinity;
  const turn = Math.max(0.3, 1 - err * 0.5);
  const near = d < 12 ? Math.max(0.35, d / 12) : 1;
  return b * turn * near;
}
