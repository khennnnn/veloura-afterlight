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

export const BANKS: BankDef[] = [
  {
    id: 'bank-anh-duong', name: 'Ngân hàng Ánh Dương', district: 'Trung Tâm Ánh Dương',
    x: 34, z: 12, payout: 9000, guards: 2, vaultSteps: 4, cooldownSec: 1800,
    escape: [{ x: 62, z: 40 }, { x: 92, z: 58 }, { x: 48, z: 44 }],
    launder: { x: -185, z: 41, label: 'Tiệm cầm đồ hẻm Vĩnh An' },
    variant: 'Chi nhánh trung tâm: camera dày, đường thoát qua phố đi bộ đông người.',
  },
  {
    id: 'bank-vinh-an', name: 'Quỹ tín dụng Vĩnh An', district: 'Phố Cũ Vĩnh An',
    x: -185, z: 30, payout: 6500, guards: 1, vaultSteps: 3, cooldownSec: 1500,
    escape: [{ x: -196, z: 66 }, { x: -188, z: 52 }, { x: -170, z: 48 }],
    launder: { x: 212, z: -52, label: 'Kho cảng Đông Thành' },
    variant: 'Quỹ nhỏ trong phố cũ: ít bảo vệ nhưng hẻm hẹp, dễ bị chặn hai đầu.',
  },
  {
    id: 'bank-cang', name: 'Ngân hàng Cảng Đông Thành', district: 'Cảng Đông Thành',
    x: 225, z: -85, payout: 13000, guards: 3, vaultSteps: 5, cooldownSec: 2400,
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
  { id: 'shirt-hoodie-teal', name: 'Hoodie xanh ngọc', slot: 'shirt', price: 650, level: 1, patch: { shirt: '#2e7f7a' }, disguise: 1, desc: 'Mũ trùm che mặt khi cần kín đáo.' },
  { id: 'shirt-jacket-black', name: 'Áo khoác đen', slot: 'shirt', price: 1200, level: 2, patch: { shirt: '#23262b' }, disguise: 2, desc: 'Phong cách phố đêm.' },
  { id: 'shirt-uniform', name: 'Đồng phục kỹ thuật', slot: 'shirt', price: 900, level: 2, patch: { shirt: '#5a6b7a' }, disguise: 3, desc: 'Trông như nhân viên bảo trì.' },
  { id: 'shirt-suit', name: 'Vest lịch lãm', slot: 'shirt', price: 2600, level: 3, patch: { shirt: '#3a3f5c' }, disguise: 2, desc: 'Vào nơi sang trọng không bị hỏi.' },
  { id: 'pants-jeans', name: 'Quần jeans xanh', slot: 'pants', price: 320, level: 1, patch: { pants: '#2c4a73' }, disguise: 0, desc: 'Bền, chạy nhảy thoải mái.' },
  { id: 'pants-cargo', name: 'Quần túi hộp', slot: 'pants', price: 780, level: 2, patch: { pants: '#5c5a44' }, disguise: 1, desc: 'Nhiều túi đựng đồ nghề.' },
  { id: 'pants-black', name: 'Quần đen ôm', slot: 'pants', price: 560, level: 1, patch: { pants: '#1d1f24' }, disguise: 1, desc: 'Ít nổi bật ban đêm.' },
  { id: 'shoes-sneaker', name: 'Giày sneaker trắng', slot: 'shoes', price: 420, level: 1, patch: { shoes: '#f5f5f5' }, disguise: 0, desc: 'Êm chân khi chạy bộ.' },
  { id: 'shoes-runner', name: 'Giày chạy đỏ', slot: 'shoes', price: 980, level: 2, patch: { shoes: '#c73e3a' }, disguise: 0, desc: 'Nổi bật, hợp đua checkpoint.' },
  { id: 'shoes-boots', name: 'Bốt da nâu', slot: 'shoes', price: 1100, level: 2, patch: { shoes: '#6b4a2f' }, disguise: 1, desc: 'Đi đèo, đi cảng đều ổn.' },
  { id: 'hat-cap', name: 'Mũ lưỡi trai', slot: 'hat', price: 240, level: 1, patch: { hat: 1 }, disguise: 1, desc: 'Che nắng, che mặt một phần.' },
  { id: 'hat-beanie', name: 'Mũ len', slot: 'hat', price: 300, level: 1, patch: { hat: 3 }, disguise: 2, desc: 'Ấm và kín đáo.' },
  { id: 'hat-helmet', name: 'Mũ bảo hiểm', slot: 'hat', price: 850, level: 2, patch: { hat: 4 }, disguise: 3, desc: 'An toàn khi lái xe, khó nhận diện.' },
  { id: 'glasses-sun', name: 'Kính râm', slot: 'glasses', price: 380, level: 1, patch: { glasses: 2 }, disguise: 2, desc: 'Ngầu và khó bị nhớ mặt.' },
  { id: 'glasses-clear', name: 'Kính cận tròn', slot: 'glasses', price: 260, level: 1, patch: { glasses: 1 }, disguise: 0, desc: 'Phong cách thư sinh.' },
  { id: 'backpack-city', name: 'Balo thành phố', slot: 'backpack', price: 700, level: 1, patch: { backpack: 1 }, disguise: 0, desc: 'Đựng đồ nghề hằng ngày.' },
  { id: 'backpack-duffel', name: 'Túi trống lớn', slot: 'backpack', price: 1400, level: 3, patch: { backpack: 2 }, disguise: 1, desc: 'Chứa được nhiều đồ hơn khi tẩu thoát.' },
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
// Cooldown/lockout timestamps from a corrupt save: a far-future value
// (1e20) locked heists/laundering/vehicles for geological time. Legit
// stamps are Date.now(); allow a day of clock skew.
const ts = (v: unknown) => num(v, 0, Date.now() + 86400000, 0);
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
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 8)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const r = value as Record<string, unknown>;
    const id = cleanId(r.id) || cleanId(key);
    if (!id || out[id] || typeof r.kind !== 'string' || !knownTheftKinds.has(r.kind)) continue;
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
function normalizeTimeMap(raw: unknown, cap = 24): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = cleanId(k);
    if (id && typeof v === 'number' && Number.isFinite(v) && v > 0) out[id] = ts(v);
    if (Object.keys(out).length >= cap) break;
  }
  return out;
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
        if (typeof o.name !== 'string' || !o.name) return [];
        const preset: LifeState['presets'][number] = { name: o.name.slice(0, 24), items };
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
  return {
    health: Math.round(num(r.health, 1, 100, 100)),
    injured: r.injured === true,
    dirtyMoney: Math.floor(num(r.dirtyMoney, 0, 10_000_000, 0)),
    wanted: Math.floor(num(r.wanted, 0, 5, 0)),
    wantedAt: ts(r.wantedAt),
    wantedCoolAt: ts(r.wantedCoolAt),
    wardrobe,
    worn: Array.isArray(r.worn) ? slotUnique([...new Set(r.worn.filter((x): x is string => typeof x === 'string' && wardrobe.includes(x)))]) : [],
    presets, heistLastAt,
    heistDone: Math.floor(num(r.heistDone, 0, 100000, 0)),
    heistGhost: Math.floor(num(r.heistGhost, 0, 100000, 0)),
    heistAttempts: Array.isArray(r.heistAttempts)
      ? [...new Set(r.heistAttempts.filter((x): x is string => typeof x === 'string' && x.length > 0).map(x => x.slice(0, 96)))].slice(-24)
      : [],
    launderLastAt: ts(r.launderLastAt),
    deaths: Math.floor(num(r.deaths, 0, 100000, 0)),
    revives: Math.floor(num(r.revives, 0, 100000, 0)),
    treated: Math.floor(num(r.treated, 0, 100000, 0)),
    title: typeof r.title === 'string' ? r.title.slice(0, 40) : '',
    stolenVehicles: normalizeStolenVehicles(r.stolenVehicles),
    vehicleLockouts: normalizeTimeMap(r.vehicleLockouts),
    soldVehicles: normalizeTimeMap(r.soldVehicles),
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
export function heistPayout(bank: BankDef, approach: HeistApproach, integrity01: number, detection01: number): number {
  const approachMul = approach === 'stealth' ? 1 : 0.82;
  const integrityMul = 0.45 + 0.55 * fin01(integrity01);
  const detectionMul = 1 - 0.35 * fin01(detection01);
  return Math.max(0, Math.round(bank.payout * approachMul * integrityMul * detectionMul));
}

export function heistWanted(approach: HeistApproach, detection01: number, success: boolean): number {
  if (!success) return approach === 'loud' ? 3 : 2;
  if (approach === 'loud') return 3;
  return detection01 < 0.25 ? 1 : 2;
}

export function heistCooldownLeft(life: LifeState, bank: BankDef, nowMs: number): number {
  const last = life.heistLastAt?.[bank.id] || 0;
  return Math.max(0, Math.ceil((last + bank.cooldownSec * 1000 - nowMs) / 1000));
}

/** Laundering fee grows with wanted level; at wanted>=4 contacts refuse. */
export function launderQuote(dirtyMoney: number, wanted: number): { ok: boolean; clean: number; fee: number; reason: string } {
  if (!Number.isFinite(dirtyMoney) || dirtyMoney <= 0) return { ok: false, clean: 0, fee: 0, reason: 'Chưa có tiền bẩn để rửa.' };
  dirtyMoney = Math.floor(dirtyMoney);
  wanted = Number.isFinite(wanted) ? Math.max(0, Math.min(5, Math.floor(wanted))) : 0;
  if (wanted >= 4) return { ok: false, clean: 0, fee: 0, reason: 'Truy nã quá cao, đầu mối không dám nhận. Giảm truy nã trước.' };
  const feePct = 0.22 + wanted * 0.06;
  const fee = Math.round(dirtyMoney * feePct);
  return { ok: true, clean: dirtyMoney - fee, fee, reason: '' };
}

export const LAUNDER_COOLDOWN_SEC = 600;
export function launderCooldownLeft(life: LifeState, nowMs: number): number {
  return Math.max(0, Math.ceil((life.launderLastAt + LAUNDER_COOLDOWN_SEC * 1000 - nowMs) / 1000));
}

/** Hospital treatment fee by missing health + injury surcharge. */
export function treatmentCost(health: number, injured: boolean): number {
  // NaN health made the whole fee NaN, which then NaN'd the wallet in
  // applyTreatment (money >= NaN is false, healed/paid became NaN).
  const hp = Number.isFinite(health) ? Math.min(100, Math.max(0, health)) : 100;
  const missing = 100 - hp;
  return Math.round(missing * 6 + (injured ? 350 : 0));
}

/** Wanted decays one star per interval while not committing new offences;
 *  changing outfit (disguise) shaves extra time. Pure: caller stamps. */
export function wantedAfterDecay(wanted: number, wantedAtMs: number, nowMs: number): number {
  if (!Number.isFinite(wanted) || wanted <= 0) return 0;
  if (!Number.isFinite(wantedAtMs) || !Number.isFinite(nowMs)) return wanted;
  const steps = Math.floor((nowMs - wantedAtMs) / 240_000); // 4 min/star
  return Math.max(0, wanted - Math.max(0, steps));
}

export function disguiseScore(wardrobe: string[], wornIds: string[]): number {
  return [...new Set(wornIds)].reduce((sum, id) => {
    const item = CLOTHING.find(c => c.id === id);
    return sum + (item && wardrobe.includes(id) ? item.disguise : 0);
  }, 0);
}

/** Titles/achievements derived from real records — replayability hooks. */
export function lifeTitles(life: LifeState, completedCount: number, collections: number): string[] {
  const titles: string[] = [];
  if (life.heistGhost >= 1) titles.push('Bóng ma Vịnh Dương');
  if (life.heistDone >= 3) titles.push('Kẻ liều của thành phố');
  if (life.wardrobe.length >= 8) titles.push('Biểu tượng thời trang');
  if (life.revives >= 3) titles.push('Người đồng đội đáng tin');
  if (life.chopDone >= 3) titles.push('Tay tháo xe Vịnh Dương');
  if (life.deaths >= 1 && life.treated >= 1) titles.push('Kẻ sống sót');
  if (completedCount >= 36) titles.push('Huyền thoại Vịnh Dương');
  else if (completedCount >= 18) titles.push('Người của thành phố');
  if (collections >= 6) titles.push('Nhà sưu tầm bí mật');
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
  if (attemptId && life.heistAttempts.includes(attemptId)) return null;
  if (attemptId) life.heistAttempts = [...life.heistAttempts, attemptId].slice(-24);
  life.heistLastAt[args.bank.id] = args.nowMs;
  let dirty = 0, confiscated = 0, ghost = false;
  if (args.success) {
    dirty = heistPayout(args.bank, args.approach, args.integrity01, args.detection01);
    life.dirtyMoney = Math.min(10_000_000, Math.max(0, life.dirtyMoney) + dirty);
    life.heistDone++;
    ghost = args.approach === 'stealth' && args.detection01 < 0.25;
    if (ghost) life.heistGhost++;
  } else {
    confiscated = Math.min(life.dirtyMoney, Math.round(args.bank.payout * 0.3));
    life.dirtyMoney -= confiscated;
  }
  life.wanted = Math.max(life.wanted,
    heistWanted(args.approach, args.success ? args.detection01 : 1, args.success));
  if (life.wanted > 0) life.wantedAt = args.nowMs;
  return { dirty, confiscated, wanted: life.wanted, ghost };
}

/** Police capture pressure (per second) during a heist escape: standing
 *  still near the bank is caught fast; moving fast away sheds the tail.
 *  Loud approaches keep extra pressure the whole escape. */
export function policeCaptureDelta(args: {
  speed: number; distBank: number; approach: HeistApproach; dt: number;
}): number {
  const pressure = (args.speed < 2.5 ? 9 : args.speed < 7 ? 3.5 : -6)
    + (args.distBank < 30 ? 5 : args.distBank > 90 ? -4 : 0)
    + (args.approach === 'loud' ? 2.5 : 0);
  return pressure * Math.max(0, args.dt);
}

export function applyLaunder(life: LifeState, nowMs: number):
  { ok: boolean; clean: number; fee: number; reason: string; cooldownLeft: number } {
  const left = launderCooldownLeft(life, nowMs);
  if (left > 0) return { ok: false, clean: 0, fee: 0, cooldownLeft: left,
    reason: `Đầu mối đang nghỉ, rửa tiền lại sau ${Math.ceil(left / 60)} phút.` };
  const q = launderQuote(life.dirtyMoney, life.wanted);
  if (!q.ok) return { ...q, cooldownLeft: 0 };
  life.dirtyMoney = 0;
  life.launderLastAt = nowMs;
  return { ok: true, clean: q.clean, fee: q.fee, reason: '', cooldownLeft: 0 };
}

export function purchaseClothing(life: LifeState, money: number, level: number,
  id: string, discount01 = 0):
  { ok: boolean; money: number; price: number; alreadyOwned: boolean; reason: string } {
  const item = CLOTHING.find(c => c.id === id);
  if (!Number.isFinite(money)) money = 0;
  if (!item) return { ok: false, money, price: 0, alreadyOwned: false, reason: 'Không có món này trong cửa hàng.' };
  if (life.wardrobe.includes(id))
    return { ok: true, money, price: 0, alreadyOwned: true, reason: '' };
  if (level < item.level)
    return { ok: false, money, price: item.price, alreadyOwned: false, reason: `Cần cấp ${item.level} để mua ${item.name}.` };
  const price = Math.round(item.price * (1 - Math.min(0.9, Math.max(0, discount01))));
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
  const item = CLOTHING.find(c => c.id === id);
  if (!item || !life.wardrobe.includes(id))
    return { ok: false, changed: false, wantedCooled: false,
      reason: 'Chưa sở hữu món này. Mua ở Thời trang Sông Lam hoặc app Thời trang.' };
  const changed = !life.worn.includes(id);
  life.worn = life.worn.filter(w => CLOTHING.find(c => c.id === w)?.slot !== item.slot);
  life.worn.push(id);
  let wantedCooled = false;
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
  if (!changed.length) return [...worn];
  const slots = new Set(changed);
  return worn.filter(id => {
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
  for (const id of preset.items) {
    const item = CLOTHING.find(c => c.id === id);
    if (item && wardrobe.includes(id)) Object.assign(base, item.patch);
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
  for (const id of life.worn) {
    const item = CLOTHING.find(c => c.id === id);
    if (item && life.wardrobe.includes(id)) Object.assign(out, item.patch);
  }
  return sanitizeAppearance(out);
}

/** Full treatment when affordable; otherwise partial healing that only
 *  charges for health actually restored (never takes the last coins for
 *  zero HP, never clears `injured` on a partial payment). */
export function applyTreatment(life: LifeState, money: number):
  { ok: boolean; money: number; paid: number; healed: number; reason: string } {
  if (!Number.isFinite(money)) money = 0;
  if (!Number.isFinite(life.health)) life.health = 100;
  const cost = treatmentCost(life.health, life.injured);
  if (cost <= 0) return { ok: true, money, paid: 0, healed: 0, reason: 'Bạn đang khỏe mạnh, không cần điều trị.' };
  if (money >= cost) {
    const healed = 100 - life.health;
    life.health = 100; life.injured = false; life.treated++;
    return { ok: true, money: money - cost, paid: cost, healed, reason: '' };
  }
  const healed = Math.min(100 - life.health, Math.floor(Math.max(0, money) / 6));
  const paid = healed * 6;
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
  const custody = life.wanted >= 3;
  let fee = treatmentCost(0, true) + 300;
  let confiscated = 0;
  if (custody) {
    if (!opts.skipConfiscate) {
      confiscated = Math.round(life.dirtyMoney * 0.6);
      life.dirtyMoney -= confiscated;
    }
    fee += Math.round(life.wanted * 400);
  }
  const cash = Number.isFinite(money) ? money : 0;
  const paid = Math.min(Math.max(0, cash), fee);
  life.health = 70; life.injured = true; life.deaths++; life.treated++;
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
  return isOwnedVehicleId(vehicleId) && ownedKinds.includes(kind)
    && !life.stolenVehicles[vehicleId];
}
export function vehicleLockoutLeft(life: LifeState, vehicleId: string, nowMs: number): number {
  return Math.max(0, Math.ceil(((life.vehicleLockouts[vehicleId] || 0) - nowMs) / 1000));
}
export function chopCooldownLeft(life: LifeState, nowMs: number): number {
  return Math.max(0, Math.ceil((life.chopLastAt + CHOP_COOLDOWN_SEC * 1000 - nowMs) / 1000));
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
 *  smallest bank heist (6,500) so stealing the same class of car cannot
 *  replace the campaign. At the old 9,000 cap a parked sportscar paid a
 *  mid-bank heist every chop cooldown — by far the best income in game. */
export const CHOP_MAX_DIRTY = 5500;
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
  const repeatMul = 1 - Math.min(.45,
    Math.max(0, Number.isFinite(args.recentSales) ? args.recentSales! : 0) * .15);
  const dirty = Math.max(120, Math.min(CHOP_MAX_DIRTY,
    Math.round(price * .105 * conditionMul * heatMul * repeatMul)));
  return { ok: true, dirty, reason: '' };
}

export function applyTheftSuccess(life: LifeState, record: StolenVehicleRecord,
  nowMs: number): { wanted: number; duplicate: boolean } {
  if (isOwnedVehicleId(record.id)) return { wanted: life.wanted, duplicate: true };
  const duplicate = !!life.stolenVehicles[record.id];
  life.stolenVehicles[record.id] = { ...record, stolenAt: nowMs };
  delete life.vehicleLockouts[record.id];
  delete life.soldVehicles[record.id];
  if (!duplicate) {
    life.theftDone++;
    life.theftLastAt = nowMs;
    life.wanted = Math.max(life.wanted, theftWanted(record.kind, record));
    life.wantedAt = nowMs;
  }
  return { wanted: life.wanted, duplicate };
}
export function applyTheftFailure(life: LifeState, args: {
  vehicleId: string; kind: TheftVehicleKind; source: 'parked' | 'traffic';
  alarm: boolean; witnesses?: number; nowMs: number;
}): { wanted: number; lockoutSec: number } {
  life.theftFailed++;
  life.vehicleLockouts[args.vehicleId] = args.nowMs + THEFT_LOCKOUT_MS;
  if (args.alarm || (args.witnesses || 0) > 0) {
    life.wanted = Math.max(life.wanted, Math.min(5,
      theftWanted(args.kind, args) + (args.alarm ? 0 : -1)));
    if (life.wanted > 0) life.wantedAt = args.nowMs;
  }
  return { wanted: life.wanted, lockoutSec: THEFT_LOCKOUT_MS / 1000 };
}
/** Sell exactly once. The record is removed before payout is reported;
 *  a second click/partner race finds no record and receives nothing. */
export function applyChopSale(life: LifeState, vehicleId: string, nowMs: number,
  opts: { splitWithPartner?: boolean } = {}):
  { ok: boolean; dirty: number; partnerDirty: number; reason: string; cooldownLeft: number } {
  const record = life.stolenVehicles[vehicleId];
  if (!record) return { ok: false, dirty: 0, partnerDirty: 0,
    reason: 'Xe này không phải xe bẩn của bạn, xưởng không nhận.', cooldownLeft: 0 };
  const left = chopCooldownLeft(life, nowMs);
  if (left > 0) return { ok: false, dirty: 0, partnerDirty: 0, cooldownLeft: left,
    reason: `Xưởng đang tản hàng, quay lại sau ${Math.ceil(left / 60)} phút.` };
  const recentSales = life.chopLastAt && nowMs - life.chopLastAt < 3600_000 ? 1 : 0;
  const quote = chopQuote(record, { wanted: life.wanted, recentSales });
  if (!quote.ok) return { ok: false, dirty: 0, partnerDirty: 0,
    reason: quote.reason, cooldownLeft: 0 };
  delete life.stolenVehicles[vehicleId];
  life.soldVehicles[vehicleId] = nowMs + STOLEN_RESPAWN_MS;
  if (record.sourceId) life.soldVehicles[record.sourceId] = nowMs + STOLEN_RESPAWN_MS;
  life.chopDone++;
  life.chopLastAt = nowMs;
  const partnerDirty = opts.splitWithPartner ? Math.floor(quote.dirty / 2) : 0;
  const dirty = quote.dirty - partnerDirty;
  life.dirtyMoney = Math.min(10_000_000, Math.max(0, life.dirtyMoney) + dirty);
  return { ok: true, dirty, partnerDirty, reason: '', cooldownLeft: CHOP_COOLDOWN_SEC };
}
/** Capture meter for a real police pursuit. Close + slow is dangerous;
 *  speed, distance and breaking line-of-sight shed pressure. */
export function policePursuitDelta(args: {
  wanted: number; speed: number; nearestPoliceDist: number;
  hotVehicle: boolean; hidden?: boolean; dt: number;
}): number {
  if (args.wanted <= 0) return -12 * Math.max(0, args.dt);
  const dist = Math.max(0, args.nearestPoliceDist);
  const speed = Math.abs(args.speed);
  let pressure = dist < 7 ? 17 : dist < 14 ? 10 : dist < 28 ? 4.5
    : dist < 55 ? .8 : dist > 115 ? -7 : -2.5;
  pressure += speed < 2.5 ? 7 : speed < 7 ? 2.5 : speed > 22 ? -6 : speed > 14 ? -2.5 : 0;
  pressure += Math.max(0, args.wanted - 1) * 1.35;
  if (args.hotVehicle) pressure += 1.6;
  if (args.hidden) pressure -= 8;
  return pressure * Math.max(0, args.dt);
}
export function applyPoliceBust(life: LifeState, money: number, nowMs: number,
  vehicleId?: string): { money: number; fine: number; paid: number; confiscated: number } {
  const fine = 500 + (Number.isFinite(life.wanted) ? life.wanted : 0) * 450;
  const cash = Number.isFinite(money) ? money : 0;
  const paid = Math.min(Math.max(0, cash), fine);
  const confiscated = Math.round(life.dirtyMoney * .45);
  life.dirtyMoney -= confiscated;
  life.wanted = 0; life.wantedAt = nowMs; life.theftBusted++;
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
export interface AabbLike { x: number; z: number; hw: number; hd: number; y0?: number; y1?: number; r?: number; obb?: ObbLike; }
const COLLIDER_EPS = 1e-4;
function obbLocal(c: AabbLike, x: number, z: number): [number, number] {
  const dx = x - c.x, dz = z - c.z, o = c.obb!;
  return [dx * o.ux + dz * o.uz, -dx * o.uz + dz * o.ux];
}
export function insideAnyCollider(x: number, z: number, radius: number,
  colliders: AabbLike[], y = 0): boolean {
  // Plain loop, no .some closure / obbLocal tuple: this scans the whole
  // 48m candidate list (~250 centre) every fixed step for the player,
  // twice per vehicle step, and per near NPC.
  const headY = y + 1.7;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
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
export function cameraSegmentHitT(
  fx: number, fy: number, fz: number,
  tx: number, ty: number, tz: number,
  colliders: AabbLike[], radius = 0.32): number {
  const dx = tx - fx, dy = ty - fy, dz = tz - fz;
  const segMinX = Math.min(fx, tx) - radius, segMaxX = Math.max(fx, tx) + radius;
  const segMinZ = Math.min(fz, tz) - radius, segMaxZ = Math.max(fz, tz) + radius;
  let best = 1;
  for (const c of colliders) {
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
    } else if (c.obb !== undefined) {
      const o = c.obb, fdx = fx - c.x, fdz = fz - c.z, tdx = tx - c.x, tdz = tz - c.z;
      const fu = fdx * o.ux + fdz * o.uz, fv = -fdx * o.uz + fdz * o.ux;
      const tu = tdx * o.ux + tdz * o.uz, tv = -tdx * o.uz + tdz * o.ux;
      if (!slabT(fu, tu - fu, -o.hl - radius, o.hl + radius, iv)) continue;
      if (!slabT(fv, tv - fv, -o.hw - radius, o.hw + radius, iv)) continue;
    } else {
      if (!slabT(fx, dx, c.x - c.hw - radius, c.x + c.hw + radius, iv)) continue;
      if (!slabT(fz, dz, c.z - c.hd - radius, c.z + c.hd + radius, iv)) continue;
    }
    // Vertical span along the same t interval (expanded by the margin):
    // a deck overhead or a low planter under the ray must not block.
    if (!slabT(fy, dy, (c.y0 ?? 0) - radius, (c.y1 ?? Infinity) + radius, iv)) continue;
    if (iv[0] < best) best = iv[0];
    if (best <= 0) break;
  }
  return best;
}
export function resolveColliderPocket(pos: { x: number; z: number }, radius: number,
  colliders: AabbLike[], y = 0): boolean {
  // Clear case first (the overwhelmingly common one: 2x per vehicle
  // step, per near NPC, per player step): insideAnyCollider applies
  // the same y-span filter internally, so building the `relevant`
  // copy up front was a ~250-entry array allocation per call for
  // nothing. Only an actually-embedded body pays for the copy.
  if (!insideAnyCollider(pos.x, pos.z, radius, colliders, y)) return false;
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
  if (length < 2.6) return [{ offset: 0, radius: Math.max(width / 2, length * 0.34) }];
  const radius = width * 0.58;
  const offset = Math.max(0, length / 2 - radius);
  return [{ offset, radius }, { offset: -offset, radius }];
}
export function resolveVehicleColliders(
  pos: { x: number; z: number }, yaw: number, length: number, width: number,
  colliders: AabbLike[], y = 0): boolean {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  // Same circles as vehicleCircles(), computed inline: the array +
  // per-circle probe objects were allocated every vehicle step
  // (player, coasting, police, rival) even when nothing was touched.
  const single = length < 2.6;
  const radius = single ? Math.max(width / 2, length * 0.34) : width * 0.58;
  const offset = single ? 0 : Math.max(0, length / 2 - radius);
  const probe = { x: 0, z: 0 };
  let hit = false;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (let ci = 0; ci < (single ? 1 : 2); ci++) {
      const off = ci === 0 ? offset : -offset;
      probe.x = pos.x + fx * off; probe.z = pos.z + fz * off;
      if (resolveColliderPocket(probe, radius, colliders, y)) {
        pos.x += probe.x - (pos.x + fx * off);
        pos.z += probe.z - (pos.z + fz * off);
        hit = true; moved = true;
      }
    }
    if (!moved) break;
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
  return headingDot > 0.75 ? 0.4 : headingDot > 0.4 ? 0.65
    : headingDot > 0.1 ? 0.85 : 0.95;
}

/** Speed retained after hitting a static collider, by penetration
 *  resolved relative to the step travelled: head-on resolves ~the
 *  whole step, a wall scrape only a sliver. */
export function crashSpeedFactor(pushDist: number, stepDist: number): number {
  const ratio = Math.min(1, Math.max(0, pushDist) / Math.max(0.01, stepDist));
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
): number {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const ofx = Math.sin(oyaw), ofz = Math.cos(oyaw);
  const dx = pos.x - ox, dz = pos.z - oz;
  let bestOverlap = Infinity, bestAx = fx, bestAz = fz, bestSign = 1;
  for (let ai = 0; ai < 4; ai++) {
    const ax = ai === 0 ? fx : ai === 1 ? -fz : ai === 2 ? ofx : -ofz;
    const az = ai === 0 ? fz : ai === 1 ? fx : ai === 2 ? ofz : ofx;
    const ra = (length / 2) * Math.abs(ax * fx + az * fz)
      + (width / 2) * Math.abs(ax * -fz + az * fx);
    const rb = (olength / 2) * Math.abs(ax * ofx + az * ofz)
      + (owidth / 2) * Math.abs(ax * -ofz + az * ofx);
    const dist = dx * ax + dz * az;
    const overlap = ra + rb - Math.abs(dist);
    if (overlap <= 0) return 0;
    if (overlap < bestOverlap) {
      bestOverlap = overlap; bestAx = ax; bestAz = az;
      bestSign = dist >= 0 ? 1 : -1;
    }
  }
  pos.x += bestAx * bestSign * bestOverlap;
  pos.z += bestAz * bestSign * bestOverlap;
  return bestOverlap;
}

/** Police cruise speed for a pursuit unit. Close in, match the
 *  target and settle at a standoff instead of driving through a
 *  stopped player and orbiting them forever. */
export function policeWantSpeed(args: {
  dist: number; targetSpeed: number; wanted: number; index: number;
}): number {
  const maxSpeed = 23 + args.wanted * 3.2 + args.index * 1.2;
  if (args.dist < 8)
    return Math.max(0, Math.min(maxSpeed,
      args.targetSpeed + (args.dist - 5.5) * 1.1));
  return args.dist > 95 ? maxSpeed + 7 : maxSpeed;
}

/** Rival Vy's target speed: ease off for heading error and for the
 *  checkpoint approach. Flat speed + a 1.6 rad/s turn cap made her
 *  orbit a checkpoint inside her own turning radius forever. */
export function rivalTargetSpeed(base: number, headingErr: number, dist: number): number {
  const turn = Math.max(0.3, 1 - Math.abs(headingErr) * 0.5);
  const near = dist < 12 ? Math.max(0.35, dist / 12) : 1;
  return base * turn * near;
}
