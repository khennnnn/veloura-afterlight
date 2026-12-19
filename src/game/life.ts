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
    launder: { x: -185, z: 48, label: 'Tiệm cầm đồ hẻm Vĩnh An' },
    variant: 'Chi nhánh trung tâm: camera dày, đường thoát qua phố đi bộ đông người.',
  },
  {
    id: 'bank-vinh-an', name: 'Quỹ tín dụng Vĩnh An', district: 'Phố Cũ Vĩnh An',
    x: -185, z: 30, payout: 6500, guards: 1, vaultSteps: 3, cooldownSec: 1500,
    escape: [{ x: -196, z: 66 }, { x: -188, z: 52 }, { x: -170, z: 52 }],
    launder: { x: 205, z: -52, label: 'Kho cảng Đông Thành' },
    variant: 'Quỹ nhỏ trong phố cũ: ít bảo vệ nhưng hẻm hẹp, dễ bị chặn hai đầu.',
  },
  {
    id: 'bank-cang', name: 'Ngân hàng Cảng Đông Thành', district: 'Cảng Đông Thành',
    x: 225, z: -85, payout: 13000, guards: 3, vaultSteps: 5, cooldownSec: 2400,
    escape: [{ x: 205, z: -52 }, { x: 150, z: -20 }, { x: 92, z: 58 }],
    launder: { x: -225, z: 185, label: 'Nhà vườn An Bình' },
    variant: 'Két cảng lớn nhất thành phố: nhiều bảo vệ, đường thoát dài qua kho container.',
  },
];

export interface HospitalDef { id: string; name: string; x: number; z: number; }
export const HOSPITALS: HospitalDef[] = [
  { id: 'hospital-center', name: 'Bệnh viện Vịnh Dương', x: 62, z: 40 },
  { id: 'clinic-oldtown', name: 'Phòng khám Vĩnh An', x: -170, z: 52 },
];

export interface ClothingItem {
  id: string; name: string; slot: 'shirt' | 'pants' | 'shoes' | 'hat' | 'glasses' | 'backpack' | 'accessory';
  price: number; level: number;
  /** Appearance fields applied when worn (synced to partner via appearance). */
  patch: Record<string, string | number>;
  /** How much this item helps a disguise (heist stealth detection relief). */
  disguise: number; desc: string;
}

export const CLOTHING_SHOP = { id: 'shop-fashion', name: 'Thời trang Sông Lam', x: -22, z: 48 };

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
  { id: 'hat-beanie', name: 'Mũ len', slot: 'hat', price: 300, level: 1, patch: { hat: 2 }, disguise: 2, desc: 'Ấm và kín đáo.' },
  { id: 'hat-helmet', name: 'Mũ bảo hiểm', slot: 'hat', price: 850, level: 2, patch: { hat: 3 }, disguise: 3, desc: 'An toàn khi lái xe, khó nhận diện.' },
  { id: 'glasses-sun', name: 'Kính râm', slot: 'glasses', price: 380, level: 1, patch: { glasses: 1 }, disguise: 2, desc: 'Ngầu và khó bị nhớ mặt.' },
  { id: 'glasses-clear', name: 'Kính cận tròn', slot: 'glasses', price: 260, level: 1, patch: { glasses: 2 }, disguise: 0, desc: 'Phong cách thư sinh.' },
  { id: 'backpack-city', name: 'Balo thành phố', slot: 'backpack', price: 700, level: 1, patch: { backpack: 1 }, disguise: 0, desc: 'Đựng đồ nghề hằng ngày.' },
  { id: 'backpack-duffel', name: 'Túi trống lớn', slot: 'backpack', price: 1400, level: 3, patch: { backpack: 2 }, disguise: 1, desc: 'Chứa được nhiều đồ hơn khi tẩu thoát.' },
  { id: 'accessory-watch', name: 'Đồng hồ dây da', slot: 'accessory', price: 1600, level: 3, patch: { accessory: 1 }, disguise: 0, desc: 'Điểm nhấn lịch lãm.' },
  { id: 'accessory-mask', name: 'Khẩu trang vải', slot: 'accessory', price: 150, level: 1, patch: { accessory: 2 }, disguise: 2, desc: 'Che nửa mặt, rất phổ biến ở chợ.' },
];

export interface LifeState {
  health: number; injured: boolean;
  dirtyMoney: number; wanted: number; wantedAt: number;
  /** Last outfit-change wanted cooldown (anti spam-wear exploit). */
  wantedCoolAt: number;
  wardrobe: string[]; worn: string[]; presets: { name: string; items: string[] }[];
  heistLastAt: Record<string, number>; heistDone: number; heistGhost: number;
  /** Recent heist attempt ids already paid/confiscated (anti-duplicate). */
  heistAttempts: string[];
  launderLastAt: number; deaths: number; revives: number; treated: number;
  title: string;
}

export const defaultLife = (): LifeState => ({
  health: 100, injured: false, dirtyMoney: 0, wanted: 0, wantedAt: 0, wantedCoolAt: 0,
  wardrobe: [], worn: [], presets: [], heistLastAt: {}, heistDone: 0, heistGhost: 0,
  heistAttempts: [],
  launderLastAt: 0, deaths: 0, revives: 0, treated: 0, title: '',
});

const num = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const knownClothing = new Set(CLOTHING.map(c => c.id));
const knownBanks = new Set(BANKS.map(b => b.id));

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
  const presets = Array.isArray(r.presets)
    ? r.presets.flatMap(p => {
        if (!p || typeof p !== 'object') return [];
        const o = p as Record<string, unknown>;
        const items = Array.isArray(o.items)
          ? slotUnique(o.items.filter((x): x is string => typeof x === 'string' && knownClothing.has(x) && wardrobe.includes(x)))
          : [];
        return typeof o.name === 'string' && o.name ? [{ name: o.name.slice(0, 24), items }] : [];
      }).slice(0, 6)
    : [];
  const heistLastAt: Record<string, number> = {};
  if (r.heistLastAt && typeof r.heistLastAt === 'object' && !Array.isArray(r.heistLastAt)) {
    for (const [k, v] of Object.entries(r.heistLastAt as Record<string, unknown>))
      if (knownBanks.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) heistLastAt[k] = v;
  }
  return {
    health: Math.round(num(r.health, 1, 100, 100)),
    injured: r.injured === true,
    dirtyMoney: Math.floor(num(r.dirtyMoney, 0, 10_000_000, 0)),
    wanted: Math.floor(num(r.wanted, 0, 5, 0)),
    wantedAt: num(r.wantedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    wantedCoolAt: num(r.wantedCoolAt, 0, Number.MAX_SAFE_INTEGER, 0),
    wardrobe,
    worn: Array.isArray(r.worn) ? slotUnique([...new Set(r.worn.filter((x): x is string => typeof x === 'string' && wardrobe.includes(x)))]) : [],
    presets, heistLastAt,
    heistDone: Math.floor(num(r.heistDone, 0, 100000, 0)),
    heistGhost: Math.floor(num(r.heistGhost, 0, 100000, 0)),
    heistAttempts: Array.isArray(r.heistAttempts)
      ? [...new Set(r.heistAttempts.filter((x): x is string => typeof x === 'string' && x.length > 0).map(x => x.slice(0, 96)))].slice(-24)
      : [],
    launderLastAt: num(r.launderLastAt, 0, Number.MAX_SAFE_INTEGER, 0),
    deaths: Math.floor(num(r.deaths, 0, 100000, 0)),
    revives: Math.floor(num(r.revives, 0, 100000, 0)),
    treated: Math.floor(num(r.treated, 0, 100000, 0)),
    title: typeof r.title === 'string' ? r.title.slice(0, 40) : '',
  };
}

export type HeistApproach = 'stealth' | 'loud';

/** Dirty payout: stealth keeps more (no dye packs triggered), damage and
 *  detection burn part of the take. Never negative, never clean money. */
export function heistPayout(bank: BankDef, approach: HeistApproach, integrity01: number, detection01: number): number {
  const approachMul = approach === 'stealth' ? 1 : 0.82;
  const integrityMul = 0.45 + 0.55 * Math.min(1, Math.max(0, integrity01));
  const detectionMul = 1 - 0.35 * Math.min(1, Math.max(0, detection01));
  return Math.max(0, Math.round(bank.payout * approachMul * integrityMul * detectionMul));
}

export function heistWanted(approach: HeistApproach, detection01: number, success: boolean): number {
  if (!success) return approach === 'loud' ? 3 : 2;
  if (approach === 'loud') return 3;
  return detection01 < 0.25 ? 1 : 2;
}

export function heistCooldownLeft(life: LifeState, bank: BankDef, nowMs: number): number {
  const last = life.heistLastAt[bank.id] || 0;
  return Math.max(0, Math.ceil((last + bank.cooldownSec * 1000 - nowMs) / 1000));
}

/** Laundering fee grows with wanted level; at wanted>=4 contacts refuse. */
export function launderQuote(dirtyMoney: number, wanted: number): { ok: boolean; clean: number; fee: number; reason: string } {
  if (dirtyMoney <= 0) return { ok: false, clean: 0, fee: 0, reason: 'Chưa có tiền bẩn để rửa.' };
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
  const missing = Math.max(0, 100 - Math.min(100, health));
  return Math.round(missing * 6 + (injured ? 350 : 0));
}

/** Wanted decays one star per interval while not committing new offences;
 *  changing outfit (disguise) shaves extra time. Pure: caller stamps. */
export function wantedAfterDecay(wanted: number, wantedAtMs: number, nowMs: number): number {
  if (wanted <= 0) return 0;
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
    life.dirtyMoney += dirty;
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
export function wearClothing(life: LifeState, id: string, nowMs: number):
  { ok: boolean; changed: boolean; wantedCooled: boolean; reason: string } {
  const item = CLOTHING.find(c => c.id === id);
  if (!item || !life.wardrobe.includes(id))
    return { ok: false, changed: false, wantedCooled: false,
      reason: 'Chưa sở hữu món này. Mua ở Thời trang Sông Lam hoặc app Thời trang.' };
  const changed = !life.worn.includes(id);
  life.worn = life.worn.filter(w => CLOTHING.find(c => c.id === w)?.slot !== item.slot);
  life.worn.push(id);
  let wantedCooled = false;
  if (changed && life.wanted > 0 && item.disguise >= 2
      && nowMs - life.wantedCoolAt >= WANTED_COOL_COOLDOWN_MS) {
    life.wanted = Math.max(0, life.wanted - 1);
    life.wantedAt = nowMs;
    life.wantedCoolAt = nowMs;
    wantedCooled = true;
  }
  return { ok: true, changed, wantedCooled, reason: '' };
}

/** Full treatment when affordable; otherwise partial healing that only
 *  charges for health actually restored (never takes the last coins for
 *  zero HP, never clears `injured` on a partial payment). */
export function applyTreatment(life: LifeState, money: number):
  { ok: boolean; money: number; paid: number; healed: number; reason: string } {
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
  const paid = Math.min(Math.max(0, money), fee);
  life.health = 70; life.injured = true; life.deaths++; life.treated++;
  if (custody) { life.wanted = 0; life.wantedAt = nowMs; }
  return { money: money - paid, fee, paid, confiscated, custody };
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
export interface AabbLike { x: number; z: number; hw: number; hd: number; y0?: number; y1?: number; r?: number; }
const COLLIDER_EPS = 1e-4;
export function insideAnyCollider(x: number, z: number, radius: number,
  colliders: AabbLike[], y = 0): boolean {
  return colliders.some(c => {
    if (y > (c.y1 ?? Infinity)) return false;
    if (c.r !== undefined) {
      const rr = c.r + radius - COLLIDER_EPS;
      return (x - c.x) ** 2 + (z - c.z) ** 2 < rr * rr;
    }
    return Math.abs(x - c.x) < c.hw + radius - COLLIDER_EPS
      && Math.abs(z - c.z) < c.hd + radius - COLLIDER_EPS;
  });
}
export function resolveColliderPocket(pos: { x: number; z: number }, radius: number,
  colliders: AabbLike[], y = 0): boolean {
  const relevant = colliders.filter(c => !(y > (c.y1 ?? Infinity)));
  if (!insideAnyCollider(pos.x, pos.z, radius, relevant, y)) return false;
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
  let hit = false;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const c of vehicleCircles(length, width)) {
      const probe = { x: pos.x + fx * c.offset, z: pos.z + fz * c.offset };
      if (resolveColliderPocket(probe, c.radius, colliders, y)) {
        pos.x += probe.x - (pos.x + fx * c.offset);
        pos.z += probe.z - (pos.z + fz * c.offset);
        hit = true; moved = true;
      }
    }
    if (!moved) break;
  }
  return hit;
}
