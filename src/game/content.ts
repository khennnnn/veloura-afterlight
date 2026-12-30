// VELOURA: AFTERLIGHT — nội dung gameplay (Vòng C).
// Mỗi mission / việc phụ / sự kiện / hoạt động đều có `play`: cơ chế riêng
// (mechanicType), các chặng (stages) có tọa độ thật, đồng hồ, thang điểm,
// điều kiện thua + chơi lại, yêu cầu co-op và khóa thưởng chống nhận trùng.
// ID cũ và các trường cũ (title/objective/x/z/reward/mechanic/npc/dialogue,
// condition/cooldown/rules...) giữ nguyên để save và runtime hiện tại không vỡ.
// LƯU Ý TRUNG THỰC: runtime hiện mới dùng waypoint + chạm điểm đích; `play`
// là đặc tả dữ liệu đầy đủ để runtime thi hành từng chặng, chưa tự chạy.

export type MechanicType =
  // cốt truyện / khám phá
  | 'meet' | 'dialogue-clue' | 'memory-revisit' | 'explore' | 'home-setup' | 'choice' | 'free-roam' | 'festival'
  // mang / giao
  | 'carry-timed' | 'carry-stack' | 'delivery-fragile' | 'delivery-multi' | 'delivery-versus'
  | 'flood-delivery' | 'blackout-delivery' | 'escort' | 'rescue-escort' | 'boat-rescue' | 'tow-rescue'
  // lái xe
  | 'drive-deliver' | 'checkpoint-race' | 'drift-checkpoint-race' | 'mountain-drive' | 'alley-route' | 'taxi-smooth'
  | 'cargo-load' | 'drift-score' | 'parking-precision' | 'precision-drive' | 'chase'
  // khéo tay / nhịp / thời điểm
  | 'repair-diagnose' | 'fishing-timing' | 'cooking-sequence' | 'rhythm' | 'camp-setup'
  | 'farm-harvest' | 'storm-prep' | 'cleanup' | 'photo-frame' | 'golden-hour-photo' | 'waterfall-photo'
  | 'rainbow-photo' | 'photo-guess'
  // lén / tìm / đố
  | 'stealth-search' | 'search-clues' | 'puzzle-clues' | 'citywide-clues' | 'puzzle-switches' | 'lost-and-found'
  | 'treasure-hunt' | 'find-object' | 'maze' | 'hide-seek' | 'search-pet'
  // co-op / đối kháng thể thao
  | 'coop-build' | 'coop-clear' | 'coop-sync' | 'coop-journey' | 'tour-guide' | 'job-shift'
  | 'parkour' | 'obstacle-course' | 'kite-flying' | 'basketball-shots' | 'football-1v1' | 'badminton-rally'
  | 'timed-arrival';

export type StageKind =
  | 'reach' | 'talk' | 'pickup' | 'carry' | 'deliver' | 'drive-through' | 'park'
  | 'photo' | 'interact' | 'hold' | 'sync-hold' | 'sequence' | 'timing' | 'collect'
  | 'escort' | 'choice' | 'wait' | 'score' | 'search' | 'stealth' | 'return';

export interface StageDef {
  id: string;            // duy nhất trong phạm vi nội dung, dạng s1..sN
  kind: StageKind;
  label: string;         // việc cụ thể người chơi phải làm ở chặng này
  x: number; z: number;  // tọa độ thế giới của chặng
  radius: number;        // bán kính hoàn thành (m)
  count?: number;        // số vật/nốt/checkpoint cần đạt trong chặng
  holdSec?: number;      // giữ nút / đứng yên bao lâu
  windowSec?: number;    // cửa sổ thời điểm (chụp ảnh, bấm đồng bộ, câu cá...)
  optional?: boolean;    // chặng thưởng thêm, bỏ qua không thua
}

export type CoopMode = 'solo-ok' | 'duo-recommended' | 'duo-required' | 'asymmetric' | 'versus';
export interface CoopDef {
  mode: CoopMode;
  roles?: [string, string];      // vai của người 1 / người 2 khi bất đối xứng
  bothAtTarget?: boolean;        // cả hai phải cùng có mặt ở điểm đích
  syncWindowSec?: number;        // bấm/giữ cùng lúc lệch tối đa bao nhiêu giây
  note: string;                  // cách chơi đôi viết cho người chơi đọc
}

export interface TimerDef {
  limitSec: number | null;       // null = không giới hạn cứng
  parSec: number;                // mốc điểm thời gian: nhanh hơn được cộng điểm
  overtime: 'fail' | 'score-decay' | 'none';
  warnAtSec: number;             // cảnh báo khi còn từng này giây
}

export interface ScoreDef {
  base: number;                  // điểm gốc khi hoàn thành
  timeBonusPerSec: number;       // cộng mỗi giây nhanh hơn parSec
  accuracyWeight: number;        // 0..1, trọng số độ chính xác (bố cục, lái êm, nhịp)
  damagePenalty: number;         // trừ mỗi lần va chạm/làm rơi/hỏng hàng
  combo: boolean;                // có chuỗi combo nhân điểm hay không
  grades: { grade: 'S' | 'A' | 'B' | 'C'; min: number }[];
}

export interface FailDef {
  condition: string;             // điều kiện thua viết rõ, kiểm chứng được
  retry: 'stage' | 'mission' | 'none';
  penaltyPct: number;            // % thưởng bị trừ khi chơi lại
  message: string;               // câu hiện cho người chơi khi thua
}

export interface RewardDef {
  key: string;                   // khóa chống nhận trùng: reward:<id>:first
  money: number;                 // bằng trường reward cũ
  xp: number;
  firstClearBonus: number;       // chỉ nhận lần đầu, theo key ở trên
  repeatPct: number;             // chơi lại nhận % này (0 = không nhận lại)
  claimOnce: boolean;
  cooldownSec?: number;          // nội dung lặp: chờ tối thiểu giữa 2 lần nhận thưởng
  dailyCap?: number;             // hoặc trần số lần nhận thưởng mỗi ngày
}

export interface PlayDef {
  mechanicType: MechanicType;
  difficulty: 1 | 2 | 3 | 4 | 5;
  stages: StageDef[];
  timer: TimerDef;
  score: ScoreDef;
  coop: CoopDef;
  fail: FailDef[];
  retry: { maxAttempts: number | null; checkpointStage: number; cost: number };
  reward: RewardDef;
  /** Tham số riêng của cơ chế: độ dễ vỡ, số checkpoint, bán kính phát hiện... */
  params: Record<string, number | string | boolean>;
  /** Tuyến điểm dừng có tên cho tour dẫn đoàn (side-tour-1/2/3):
   *  runtime escort phải đọc tuyến này thay vì tuyến quảng trường
   *  chung — neo content ở Phố Cũ/chợ/cầu tàu mà đoàn vẫn đi vòng
   *  Trung Tâm là lệch objective. Chặng escort nằm trên một điểm
   *  của tuyến, chặng cuối (photo) ở điểm cuối tuyến. */
  route?: { x: number; z: number; label: string }[];
}

// ---- Bộ dựng dùng chung -------------------------------------------------

type StageInput = [kind: StageKind, label: string, dx: number, dz: number, extra?: Partial<StageDef>];
type CoopInput = CoopMode | { mode: CoopMode; roles?: [string, string]; bothAtTarget?: boolean; syncWindowSec?: number; note: string };

const COOP_NOTE: Record<CoopMode, string> = {
  'solo-ok': 'Chơi một mình được; có bạn đồng hành thì chia việc cho nhanh.',
  'duo-recommended': 'Một mình vẫn qua, hai người phối hợp sẽ dễ và nhiều điểm hơn.',
  'duo-required': 'Cần cả hai người cùng tham gia mới hoàn thành được.',
  asymmetric: 'Hai người hai vai khác nhau, phải trao đổi liên tục.',
  versus: 'Hai người đấu nhau; thua thì đổi vai/đá lại ngay tại chỗ.',
};

function coopOf(input: CoopInput): CoopDef {
  const def = typeof input === 'string' ? { mode: input, note: COOP_NOTE[input] } : input;
  // Solo không bao giờ bị khóa cứng bởi spec đôi: mọi chế độ cần hai
  // người / hai vai / đối kháng đều phải ghi rõ đường chơi một mình
  // (runtime thay vai còn lại bằng NPC, khóa bệ hoặc mốc điểm).
  if (def.mode !== 'solo-ok' && def.mode !== 'duo-recommended' &&
    !def.note.toLowerCase().includes('một mình'))
    return { ...def, note: def.note + ' Chơi một mình vẫn qua được: vai còn lại do NPC, khóa bệ hoặc mốc điểm hỗ trợ, chậm hơn.' };
  return def;
}

/** Điều kiện thua mặc định theo họ cơ chế — cụ thể, không chung chung. */
function failOf(mechanic: MechanicType, custom?: FailDef[]): FailDef[] {
  if (custom) return custom;
  const F = (condition: string, message: string, retry: FailDef['retry'] = 'stage', penaltyPct = 10): FailDef =>
    ({ condition, message, retry, penaltyPct });
  switch (mechanic) {
    case 'carry-timed': case 'delivery-fragile': case 'flood-delivery': case 'blackout-delivery':
      return [F('Hàng hỏng quá 60% (va chạm mạnh, làm rơi, ngâm nước)', 'Hàng hỏng mất rồi, quay lại lấy kiện khác nhé.')];
    case 'carry-stack':
      return [F('Chồng hàng đổ 3 lần trong một lượt', 'Đổ hết rồi, xếp lại từ đầu thôi.', 'stage', 5)];
    case 'checkpoint-race': case 'drift-checkpoint-race': case 'mountain-drive': case 'alley-route':
      return [F('Bỏ sót một checkpoint', 'Thiếu một mốc rồi, quay lại qua mốc đó đã.'),
        F('Xe hỏng nặng (va chạm tích lũy quá ngưỡng)', 'Xe không chạy nổi nữa, gọi cứu hộ thôi.', 'mission', 15)];
    case 'chase': // mini-1 đuổi bắt chạy bộ, không phải đua xe
      return [F('Mất dấu kẻ trộm quá lâu (không còn thấy bóng hắn)', 'Mất dấu rồi, quay lại điểm xuất phát rình lại nhé.')];
    case 'drive-deliver': case 'taxi-smooth': case 'cargo-load': case 'precision-drive': case 'parking-precision':
      return [F('Va chạm mạnh làm khách/hàng bị ảnh hưởng quá ngưỡng', 'Lái ẩu quá, khách không dám ngồi nữa.', 'mission', 15)];
    case 'stealth-search':
      return [F('Bị phát hiện 3 lần', 'Động tĩnh lớn quá, bị phát hiện rồi.', 'stage', 5)];
    case 'search-pet':
      // Đối tượng có thể là chó/mèo lạc hoặc bé lạc đoàn (side-tour-4):
      // gọi chung "con vật" là sai người, sai cả giọng với trẻ con.
      return [F('Làm người/vật cần tìm hoảng chạy mất 3 lần', 'Động tĩnh lớn quá, đối tượng chạy mất rồi.', 'stage', 5)];
    case 'photo-frame': case 'golden-hour-photo': case 'waterfall-photo': case 'rainbow-photo': case 'photo-guess':
      return [F('Chụp lệch khung hoặc chủ thể bị che (không tính điểm, chụp lại)', 'Ảnh lệch khung rồi, căn lại chủ thể vào giữa khung nhé.', 'stage', 0)];
    case 'repair-diagnose':
      return [F('Thay sai phụ tùng 3 lần', 'Đoán mò tốn tiền khách, kiểm tra lại từ đầu.', 'stage', 10)];
    case 'fishing-timing':
      return [F('Giật cần sai nhịp làm đứt dây 3 lần', 'Đứt dây rồi, thay lưỡi câu khác nhé.', 'stage', 5)];
    case 'cooking-sequence': case 'camp-setup':
      return [F('Làm sai thứ tự bước 3 lần (món cháy / lửa tắt)', 'Cháy khét rồi, làm lại mẻ khác thôi.', 'stage', 10)];
    case 'rescue-escort': case 'escort': case 'boat-rescue': case 'tow-rescue':
      // Họ này gồm thay lốp/câu bình/kéo xe/đoàn xe/sân khấu lễ hội:
      // không phải lúc nào cũng có "người được cứu" với thanh sức khỏe.
      return [F('Người/xe/đoàn được hỗ trợ gặp nguy hiểm hoặc bị bỏ lại ngoài tầm kiểm soát',
        'Không kịp rồi, quay lại điểm an toàn đón lại nhé.', 'stage', 10)];
    case 'puzzle-clues': case 'citywide-clues': case 'puzzle-switches':
      return [F('Kích hoạt sai thứ tự 3 lần liên tiếp', 'Cơ chế khóa lại rồi, đọc lại manh mối đã.', 'stage', 0)];
    case 'maze': case 'treasure-hunt':
      // Săn kho báu/mê cung lần theo dấu vết, không kích hoạt cơ chế nào.
      return [F('Lần sai dấu vết/ngã rẽ 3 lần liên tiếp', 'Mất dấu rồi, đọc lại manh mối và chỉ dẫn đã.', 'stage', 0)];
    case 'coop-sync': case 'coop-build': case 'coop-clear':
      return [F('Hai người lệch nhịp quá cửa sổ đồng bộ 5 lần', 'Chưa ăn ý lắm, đếm lại cùng nhau nhé.', 'stage', 0)];
    case 'hide-seek':
      return [F('Người trốn bị tìm thấy trước khi hết giờ', 'Tìm thấy rồi! Đổi vai chơi lại nhé.', 'none', 0)];
    case 'rhythm':
      return [F('Trượt nhịp làm tụt thanh khán giả về 0', 'Khán giả nguội mất rồi, vào lại từ đoạn điệp khúc.', 'stage', 5)];
    case 'storm-prep':
      return [F('Rời khu vực cảng trước khi neo xong các điểm bắt buộc', 'Quay lại cảng neo nốt các điểm còn lại nhé.', 'stage', 0)];
    case 'kite-flying':
      return [F('Diều rơi xuống biển hoặc đứt dây 3 lần', 'Diều ướt mất rồi, hong khô rồi thả lại nhé.', 'stage', 5)];
    case 'timed-arrival':
      return [F('Chụp lệch khung khoảnh khắc đèn sáng (không tính điểm, chụp lại)', 'Lệch khung rồi, căn lại tháp vào giữa khung nhé.', 'stage', 0)];
    default:
      return [F('Rời khu vực nhiệm vụ quá xa và quá lâu', 'Quay lại khu vực nhiệm vụ để tiếp tục.', 'stage', 0)];
  }
}

interface PlayOpts {
  difficulty?: 1 | 2 | 3 | 4 | 5;
  limitSec?: number | null;
  parSec?: number;
  overtime?: TimerDef['overtime'];
  coop?: CoopInput;
  fail?: FailDef[];
  params?: Record<string, number | string | boolean>;
  accuracyWeight?: number;
  damagePenalty?: number;
  combo?: boolean;
  xp?: number;
  firstClearBonus?: number;
  repeatPct?: number;
  claimOnce?: boolean;
  maxAttempts?: number | null;
  checkpointStage?: number;
  retryCost?: number;
  route?: PlayDef['route'];
}

function playOf(id: string, mechanicType: MechanicType, anchorX: number, anchorZ: number,
  money: number, stages: StageInput[], opts: PlayOpts = {}): PlayDef {
  const parSec = opts.parSec ?? 240;
  const base = 800 + (opts.difficulty ?? 2) * 200;
  return {
    mechanicType,
    difficulty: opts.difficulty ?? 2,
    stages: stages.map(([kind, label, dx, dz, extra], i) => ({
      id: `s${i + 1}`, kind, label, x: anchorX + dx, z: anchorZ + dz, radius: 4, ...extra,
    })),
    timer: {
      limitSec: opts.limitSec === undefined ? null : opts.limitSec,
      parSec,
      overtime: 'score-decay', // never 'fail': no timer-based failure (user rule)
      warnAtSec: 30,
    },
    score: {
      base,
      timeBonusPerSec: 4,
      accuracyWeight: opts.accuracyWeight ?? 0.3,
      damagePenalty: opts.damagePenalty ?? 60,
      combo: opts.combo ?? false,
      // Hạng S phải đạt được thật: trần là điểm hoàn hảo (chính xác 1,
      // không va chạm) khi xong ở nửa parSec. Par ngắn (c2m1: 85s) với
      // mốc 1.6*base cũ cho S cao hơn cả điểm tối đa ở 0 giây.
      grades: [
        { grade: 'S', min: Math.max(Math.round(base * 1.3) + 1,
          Math.min(Math.round(base * 1.6),
            Math.round(base + parSec * 2 + base * (opts.accuracyWeight ?? 0.3)))) },
        { grade: 'A', min: Math.round(base * 1.3) },
        { grade: 'B', min: Math.round(base * 1.05) }, { grade: 'C', min: 0 },
      ],
    },
    coop: coopOf(opts.coop ?? 'solo-ok'),
    fail: failOf(mechanicType, opts.fail),
    retry: { maxAttempts: opts.maxAttempts ?? null, checkpointStage: opts.checkpointStage ?? 0, cost: opts.retryCost ?? 0 },
    reward: {
      key: `reward:${id}:first`, money, xp: opts.xp ?? 60,
      firstClearBonus: opts.firstClearBonus ?? Math.round(money * 0.25),
      repeatPct: opts.repeatPct ?? 40, claimOnce: opts.claimOnce ?? false,
    },
    params: opts.params ?? {},
    ...(opts.route ? { route: opts.route } : {}),
  };
}

/** Xếp hạng từ điểm — runtime dùng chung một công thức với dữ liệu. */
export function gradeForScore(play: PlayDef, score: number): 'S' | 'A' | 'B' | 'C' {
  // An infinite score (corrupt record) graded S and hid the defect.
  if (!Number.isFinite(score)) return 'C';
  return play.score.grades.find(g => score >= g.min)?.grade ?? 'C';
}

/** Điểm cuối = gốc + thưởng thời gian + chính xác − phạt va chạm (không âm). */
export function scoreFor(play: PlayDef, elapsedSec: number, accuracy01: number, damageEvents: number): number {
  // NaN inputs scored NaN (grade C, records poisoned); negative elapsed
  // minted an unbounded time bonus and negative damage a score bonus.
  const elapsed = Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : play.timer.parSec;
  const accuracy = Number.isFinite(accuracy01) ? accuracy01 : 0;
  const damage = Number.isFinite(damageEvents) ? Math.max(0, Math.floor(damageEvents)) : 0;
  const timeBonus = Math.max(0, play.timer.parSec - elapsed) * play.score.timeBonusPerSec;
  const acc = Math.min(1, Math.max(0, accuracy)) * play.score.base * play.score.accuracyWeight;
  return Math.max(0, Math.round(play.score.base + timeBonus + acc - damage * play.score.damagePenalty));
}

// ---- Chương cốt truyện: 36 mission / 6 chương --------------------------

export type MissionDef = {
  id: string; chapter: number; title: string; objective: string; x: number; z: number;
  reward: number; mechanic: string; npc: string; dialogue: string; play: PlayDef;
};
const M = (chapter: number, n: number, title: string, objective: string, x: number, z: number,
  mechanic: string, npc: string, dialogue: string,
  mechanicType: MechanicType, stages: StageInput[], opts: PlayOpts = {}): MissionDef => {
  const id = `c${chapter}m${n}`;
  const reward = 350 + chapter * 200 + n * 45; // 200/chương vs 45/bước: không trùng reward giữa các mission
  return {
    id, chapter, title, objective, x, z, reward, mechanic, npc, dialogue,
    play: playOf(id, mechanicType, x, z, reward, stages,
      { claimOnce: true, repeatPct: 0, xp: 80 + chapter * 20, ...opts }),
  };
};

export const CAMPAIGN: MissionDef[] = [
  // Chương 1 — Mới đến Vịnh Dương
  M(1, 1, 'Hai người xa lạ', 'Đi một vòng quanh đài phun nước ở quảng trường Ánh Dương', 0, 30, 'di chuyển', 'Cô Ba',
    'Ăn sáng chưa? Quán cô ở góc quảng trường, ăn xong đi một vòng cho quen phố.', 'meet',
    [['reach', 'Đến đài phun nước quảng trường', 0, 0, { radius: 6 }],
     ['talk', 'Chào cô Ba ở quán ăn sáng', 6, 4],
     ['interact', 'Hai người đứng cạnh nhau chụp tấm đầu tiên ở thành phố', 0, 6, { holdSec: 3 }]],
    { difficulty: 1, parSec: 180, coop: { mode: 'duo-recommended', bothAtTarget: true, note: 'Cả hai cùng có mặt ở đài phun nước; chơi một mình thì NPC đồng hành đứng thay.' },
      params: { bothWithinM: 6 }, fail: [{ condition: 'Không có điều kiện thua; đi lạc chỉ tốn thời gian', message: 'Không sao, cứ theo điểm đánh dấu về quảng trường nhé.', retry: 'none', penaltyPct: 0 }] }),
  M(1, 2, 'Việc đầu tiên', 'Nhận kiện hàng ở quảng trường', 14, 28, 'mang hàng', 'Khoa',
    'Đơn đầu tiên thôi, đừng để khách chờ lâu.', 'carry-timed',
    [['pickup', 'Nhận kiện hàng ở quầy của Khoa', 0, 0],
     ['carry', 'Bưng kiện qua phố đi bộ, không chạy khi qua chỗ đông', -20, 14, { radius: 5 }],
     ['deliver', 'Giao cho khách ở ghế đá gần tháp', -34, 22]],
    { difficulty: 1, limitSec: 150, parSec: 100, params: { fragility: 0.4, carrySpeedPenalty: 0.25, dropOnSprint: true } }),
  M(1, 3, 'Chiếc xe cũ', 'Đưa xe tới tiệm sửa xe Vĩnh An', -196, 22, 'lái xe', 'Anh Hùng',
    'Xe này còn chạy được, chỉ cần chăm đúng cách.', 'drive-deliver',
    [['interact', 'Lên chiếc xe cũ ở bãi xe quảng trường', 196, 6, { radius: 5 }],
     ['drive-through', 'Qua cầu nhỏ hướng Phố Cũ, máy yếu nên giữ ga đều', 90, 4, { radius: 9 }],
     ['drive-through', 'Rẽ vào đường Vĩnh An, tránh xe đẩy hàng buổi sáng', 18, 10, { radius: 9 }],
     ['park', 'Đỗ gọn vào ô trước tiệm, không chắn cửa', 0, 0, { radius: 3 }]],
    { difficulty: 2, limitSec: 300, parSec: 210, params: { vehicle: 'xe-cu', engineStallBelowRpm: true, maxDamagePct: 40 } }),
  M(1, 4, 'Phòng nhỏ', 'Về phòng thuê gần quảng trường', -22, 48, 'khám phá', 'Cô Ba',
    'Phòng nhỏ nhưng nắng đẹp. Hai đứa tự trang trí nhé.', 'home-setup',
    [['reach', 'Về phòng thuê của cô Ba', 0, 0, { radius: 5 }],
     ['sequence', 'Kê giường, bàn, đèn theo thứ tự gợi ý trên tường', 2, 2, { count: 3 }],
     ['photo', 'Chụp góc phòng đầu tiên của hai đứa', -2, -2]],
    { difficulty: 1, parSec: 240, params: { furnitureSlots: 3 }, fail: [{ condition: 'Kê sai thứ tự chỉ phải kê lại món đó', message: 'Chỗ này kê vậy vướng cửa rồi.', retry: 'stage', penaltyPct: 0 }] }),
  M(1, 5, 'Người giữ bản đồ', 'Tìm bà Sáu ở Phố Cũ', -205, 30, 'hội thoại', 'Bà Sáu',
    'Bà giữ tấm bản đồ mực xanh, có một con đường không ai còn nhớ.', 'dialogue-clue',
    [['talk', 'Nghe bà Sáu kể về bản đồ mực xanh', 0, 0],
     ['collect', 'Tìm 3 dấu khắc trên tường quanh nhà cổ', 8, 6, { count: 3, radius: 12 }],
     ['return', 'Quay lại đối chiếu với bà Sáu', 0, 0]],
    { difficulty: 1, parSec: 300, params: { clues: 3, clueHintRadiusM: 18 } }),
  M(1, 6, 'Đêm đầu tiên', 'Ngắm thành phố từ phố đi bộ', 92, 58, 'chụp ảnh', 'Linh',
    'Đêm đầu tiên ở Vịnh Dương, phải chụp một tấm chứ.', 'photo-frame',
    [['reach', 'Ra phố đi bộ khi đèn vừa lên', 0, 0, { radius: 6 }],
     ['photo', 'Chụp tháp Ánh Dương cùng bạn đồng hành trong khung', -8, 2, { windowSec: 120 }],
     ['talk', 'Cho Linh xem tấm ảnh', 4, -4]],
    { difficulty: 1, parSec: 240, accuracyWeight: 0.6, coop: 'duo-recommended',
      params: { minCompositionScore: 0.55, subject: 'thap-anh-duong', partnerInFrameBonus: 0.2 } }),
  // Chương 2 — Phố Cũ
  M(2, 1, 'Những con hẻm', 'Đi tắt qua hẻm Vĩnh An', -185, 82, 'đường tắt', 'Chị Lan',
    'Hẻm này xe máy qua được, ô tô thì chịu.', 'alley-route',
    [['drive-through', 'Vào đầu hẻm, giảm tốc dưới 15 km/h', 6, -14, { radius: 5 }],
     ['drive-through', 'Luồn qua đoạn chợ họp hai bên', 0, 0, { radius: 4 }],
     ['drive-through', 'Qua khúc cua chữ Z cuối hẻm', -8, 12, { radius: 4 }],
     ['reach', 'Ra đường lớn phía sau chợ', -14, 22, { radius: 6 }]],
    { difficulty: 2, limitSec: 120, parSec: 85, params: { maxSpeedKmh: 15, vehicleClass: 'xe-may', scrapePenalty: true } }),
  M(2, 2, 'Chợ sáng', 'Phụ tiểu thương dọn hàng', -185, 48, 'mang hàng', 'Chị Lan',
    'Cảm ơn hai đứa, chợ sáng nay đông bất ngờ.', 'carry-stack',
    [['pickup', 'Chất 4 thùng rau lên tay, giữ thăng bằng', 0, 0, { count: 4 }],
     ['carry', 'Bưng qua lối chợ đông, né người đi ngược chiều', -10, 8, { radius: 5 }],
     ['deliver', 'Đặt thùng xuống sạp chị Lan, không làm dập rau', -11, 10]],
    { difficulty: 2, limitSec: 180, parSec: 130, coop: 'duo-recommended',
      params: { stackHeight: 4, balanceBar: true, maxDrops: 3 } }),
  M(2, 3, 'Nhà cổ', 'Khám phá căn nhà cổ Vĩnh An', -205, 30, 'bí mật', 'Ông Phát',
    'Tường này từng là cổng thành cũ.', 'stealth-search',
    [['search', 'Vào sân nhà cổ, bước nhẹ trên nền gạch cũ', 4, 4, { radius: 6 }],
     ['collect', 'Tìm 3 kỷ vật trong 3 gian nhà mà không gây tiếng động lớn', 0, 0, { count: 3, radius: 10 }],
     ['interact', 'Mở ngăn bí mật sau bức tường cổng thành', -4, -3, { holdSec: 4 }]],
    { difficulty: 2, parSec: 360, params: { noiseRadiusM: 7, creakyFloorZones: 5, maxDetections: 3 } }),
  M(2, 4, 'Món nợ ân tình', 'Giao cơm cho cụ bà trong hẻm', -214, 66, 'giao hàng', 'Cô Ba',
    'Đi nhẹ thôi, cụ đang nghỉ trưa.', 'delivery-fragile',
    [['pickup', 'Nhận mâm cơm còn nóng ở quán cô Ba', 20, -30],
     ['carry', 'Đi bộ vào hẻm, không chạy, giữ mâm thăng bằng', 6, -8, { radius: 5 }],
     ['deliver', 'Đặt mâm trước cửa, gõ nhẹ ba tiếng', 0, 0, { holdSec: 2 }]],
    { difficulty: 2, limitSec: 240, parSec: 170, params: { fragility: 0.8, warmthDecayPerSec: 0.4, noSprintRadiusM: 12,
      // Lựa chọn cốt truyện gắn ở nhiệm vụ này (story.ts
      // STORY_CHOICES/VALID_CHOICES) phải khai ngay trong content
      // như c6m4, nếu không audit content chỉ thấy 1/3 lựa chọn.
      choiceKey: 'debtFavor', options: 'help-market|take-money',
      consequence: 'help-market:cho-giam-gia-15pct|take-money:+1500-xu' } }),
  M(2, 5, 'Bản đồ bí ẩn', 'Đối chiếu bản đồ ở chợ Vĩnh An', -185, 52, 'giải đố', 'Ông Phát',
    'Ba dấu X không chỉ kho báu, mà chỉ nơi thành phố bắt đầu.', 'puzzle-clues',
    [['talk', 'Mở bản đồ cùng ông Phát ở sạp trà', 0, 0],
     ['sequence', 'Chạm 3 dấu X theo thứ tự năm xây dựng ghi trên bản đồ', 10, 6, { count: 3, radius: 14 }],
     ['interact', 'Đọc dòng chữ hiện ra dưới lớp giấy cũ', 0, 0, { holdSec: 3 }]],
    { difficulty: 2, parSec: 300, coop: { mode: 'asymmetric', roles: ['Người giữ bản đồ đọc gợi ý', 'Người đi chạm các dấu X'], note: 'Một người chỉ thấy gợi ý năm, người kia đi chạm dấu.' },
      params: { sequenceLength: 3, wrongOrderResets: true } }),
  M(2, 6, 'Lễ hội hẻm', 'Dựng gian hàng lễ hội phố cũ', -170, 66, 'co-op', 'Chị Lan',
    'Một người giữ khung, một người treo đèn nhé.', 'coop-build',
    [['hold', 'Một người giữ khung gian hàng cho vững', 0, 0, { holdSec: 20 }],
     ['interact', 'Người kia treo 6 chiếc đèn lồng lên khung', 2, 2, { count: 6, radius: 6 }],
     ['sync-hold', 'Cùng kéo tấm bạt lên và giữ 3 giây', 0, 4, { holdSec: 3 }]],
    { difficulty: 2, limitSec: 300, parSec: 220, coop: { mode: 'asymmetric', roles: ['Giữ khung, không buông tay', 'Treo đèn và kéo bạt'], syncWindowSec: 1.5, note: 'Buông khung giữa chừng đèn sẽ rơi; chơi một mình thì chị Lan giữ khung giúp, chậm hơn.' },
      params: { lanterns: 6, frameSway: true } }),
  // Chương 3 — Thành phố lên đèn
  M(3, 1, 'Thành phố lên đèn', 'Đến quảng trường khi trời tối', 0, 24, 'thời gian', 'Linh',
    'Khi đèn tháp sáng, cả thành phố đổi khác.', 'timed-arrival',
    [['reach', 'Có mặt ở quảng trường trước giờ tháp bật đèn', 0, 0, { radius: 8, windowSec: 180 }],
     ['photo', 'Chụp khoảnh khắc đèn tháp vừa sáng', -6, 4, { windowSec: 20 }]],
    { difficulty: 2, limitSec: 180, parSec: 120, accuracyWeight: 0.5, params: { eventHour: 18.5, photoWindowSec: 20 } }),
  M(3, 2, 'Đối thủ', 'Gặp tay đua ở đường ven biển', 205, 82, 'đua', 'Vy',
    'Đua công bằng trên đường đua, không lạng lách ngoài phố.', 'checkpoint-race',
    [['talk', 'Gặp Vy ở bãi đỗ ven biển, nhận lời đua thử', 0, 0],
     ['drive-through', 'Qua 8 checkpoint dọc đường ven biển', 14, 30, { count: 8, radius: 10 }],
     ['reach', 'Về đích ở cầu tàu, không cắt cua qua vỉa hè', 33, 68, { radius: 8 }]],
    { difficulty: 3, limitSec: 240, parSec: 180, coop: 'versus', params: { checkpoints: 8, opponent: 'vy-ai', offTrackSlowdown: true } }),
  M(3, 3, 'Danh tiếng', 'Hoàn thành việc ở trung tâm thương mại', 34, -16, 'nghề', 'Khoa',
    'Người ta bắt đầu nhớ tên hai bạn rồi đó.', 'job-shift',
    [['carry', 'Bưng thùng hàng lên tầng hai cho cửa hàng', 4, 4, { radius: 5 }],
     ['photo', 'Chụp ảnh khách ở sảnh theo yêu cầu', -6, 8],
     ['deliver', 'Giao gói quà cho quầy thông tin trước giờ hẹn', 8, -4]],
    { difficulty: 2, limitSec: 360, parSec: 270, combo: true, coop: 'duo-recommended', params: { tasks: 3, comboWindowSec: 90 } }),
  M(3, 4, 'Địa điểm đặc biệt', 'Lên cầu tàu Vịnh Lam', 238, 150, 'khám phá', 'Mai',
    'Góc này chụp hoàng hôn đẹp nhất thành phố.', 'golden-hour-photo',
    [['reach', 'Ra đầu cầu tàu trước hoàng hôn', 0, 0, { radius: 6 }],
     ['photo', 'Canh mặt trời chạm mặt biển, chụp trong cửa sổ vàng', 2, 6, { windowSec: 90 }]],
    { difficulty: 2, parSec: 300, accuracyWeight: 0.7, params: { minCompositionScore: 0.6, subject: 'hoang-hon-vinh-lam', goldenWindowSec: 90 } }),
  M(3, 5, 'Đêm nhạc', 'Nghe nhạc ở quảng trường', 0, 34, 'sự kiện', 'Linh',
    'Bài này viết về những người mới đến Vịnh Dương.', 'rhythm',
    [['reach', 'Đứng vào vòng khán giả trước sân khấu', 0, 0, { radius: 7 }],
     ['timing', 'Vỗ tay theo nhịp 16 nốt của điệp khúc', 0, 2, { count: 16 }],
     ['timing', 'Đoạn cuối hai người vỗ luân phiên, không trùng nhịp', 0, 2, { count: 16 }]],
    { difficulty: 2, parSec: 180, combo: true, accuracyWeight: 0.6, coop: 'duo-recommended', params: { notes: 32, perfectWindowMs: 90, audienceMeter: true } }),
  M(3, 6, 'Lời thách đấu', 'Đua checkpoint ven biển', 218, 145, 'đua checkpoint', 'Vy',
    'Thắng thua không quan trọng bằng về đích an toàn.', 'drift-checkpoint-race',
    [['drive-through', 'Xuất phát cùng Vy khi đèn xanh', 0, 0, { radius: 8 }],
     ['drive-through', 'Qua 10 checkpoint, đoạn cua biển có điểm drift thưởng', 16, -40, { count: 10, radius: 10 }],
     ['reach', 'Về đích; va chạm mạnh bị cộng thời gian phạt', -12, -62, { radius: 8 }]],
    { difficulty: 3, limitSec: 300, parSec: 225, coop: 'versus', params: { checkpoints: 10, opponent: 'vy-ai-hard', driftBonus: true, collisionTimePenaltySec: 5,
      choiceKey: 'raceFinal', options: 'race-hard|let-win',
      consequence: 'race-hard:vy-dung-ve-phia-hem|let-win:vy-mang-no-an-tinh' } }),
  // Chương 4 — Bên kia ngọn đèo
  M(4, 1, 'Bên kia ngọn đèo', 'Lái lên điểm ngắm cảnh Hải Vân', -8, -262, 'lái đèo', 'Đức',
    'Qua cua giảm tốc, cảnh đẹp không chạy mất đâu.', 'mountain-drive',
    [['drive-through', 'Vào chân đèo, qua 6 mốc cua tay áo', 20, 60, { count: 6, radius: 10 }],
     ['drive-through', 'Đoạn sương mù: giữ tốc độ dưới 40 km/h', 6, 24, { radius: 10 }],
     ['park', 'Đỗ vào bãi ngắm cảnh trên đỉnh', 0, 0, { radius: 4 }]],
    { difficulty: 3, limitSec: 420, parSec: 330, params: { hairpins: 6, fogSpeedLimitKmh: 40, brakeZones: true } }),
  M(4, 2, 'Công trình cũ', 'Tìm trạm dừng chân cũ', 8, -194, 'bí mật', 'Đức',
    'Trạm này đóng cửa từ trước khi hai bạn sinh ra.', 'search-clues',
    [['search', 'Tìm lối vào trạm cũ sau hàng thông', 0, 0, { radius: 8 }],
     ['collect', 'Thu thập 4 manh mối: biển hiệu, sổ khách, ảnh cũ, chìa khóa', 4, -4, { count: 4, radius: 12 }],
     ['interact', 'Mở cửa kho bằng chìa khóa vừa tìm', -3, 2, { holdSec: 3 }]],
    { difficulty: 2, parSec: 420, params: { clues: 4, hintAfterSec: 120 } }),
  M(4, 3, 'Manh mối', 'Đọc dấu vết ở hầm Hải Vân', -58, -238, 'giải đố', 'Ông Phát',
    'Dấu khắc này khớp với bản đồ.', 'puzzle-switches',
    [['search', 'Tìm 4 dấu khắc quanh miệng hầm', 6, 4, { count: 4, radius: 12 }],
     ['sequence', 'Kích hoạt dấu khắc theo thứ tự trên bản đồ', 0, 0, { count: 4, radius: 10 }],
     ['interact', 'Đọc tấm bia đá vừa lộ ra', -2, -2, { holdSec: 4 }]],
    { difficulty: 3, parSec: 420, coop: { mode: 'asymmetric', roles: ['Người đọc bản đồ chỉ thứ tự', 'Người chạm dấu khắc trong hầm'], note: 'Người chạm dấu không thấy thứ tự, phải nghe bạn chỉ.' },
      params: { switches: 4, wrongOrderResets: true, maxWrongStreak: 3 } }),
  M(4, 4, 'Cứu hộ', 'Đưa người mắc kẹt về trạm đèo', 28, -242, 'cứu hộ co-op', 'Đức',
    'Một người lái, một người giữ liên lạc nhé.', 'rescue-escort',
    [['search', 'Lần theo tín hiệu đèn pin của người mắc kẹt', -16, -10, { radius: 8 }],
     ['escort', 'Dìu người bị thương ra đường lớn, đi chậm theo sức họ', -6, -4, { radius: 5 }],
     ['deliver', 'Đưa về trạm đèo, giữ ấm suốt đường', 0, 0, { radius: 6 }]],
    { difficulty: 3, limitSec: 480, parSec: 380, coop: { mode: 'asymmetric', roles: ['Lái xe đón ở đường lớn', 'Đi bộ dìu người bị thương'], note: 'Một mình thì phải dìu bộ cả quãng, lâu và ít điểm hơn.' },
      params: { victimHealthDecayPerSec: 0.15, escortSpeedFactor: 0.55 } }),
  M(4, 5, 'Thác nước', 'Đến thác Hải Vân', 42, -276, 'khám phá', 'Mai',
    'Nước ở đây lạnh quanh năm.', 'waterfall-photo',
    [['reach', 'Đi bộ qua đá trơn tới chân thác, bước đúng nhịp khô', -8, 10, { radius: 5 }],
     ['photo', 'Chụp thác cùng cầu vồng hơi nước lúc nắng xiên', 0, 0, { windowSec: 150 }]],
    { difficulty: 3, parSec: 360, accuracyWeight: 0.6, params: { slipperySteps: 8, minCompositionScore: 0.55, subject: 'thac-hai-van' } }),
  M(4, 6, 'Đêm cắm trại', 'Cắm trại bên suối', 28, -248, 'sinh tồn', 'Đức',
    'Đêm trên đèo yên đến mức nghe được cả suối.', 'camp-setup',
    [['sequence', 'Dựng lều: cọc, khung, bạt, dây néo đúng thứ tự', 0, 0, { count: 4 }],
     ['timing', 'Nhóm lửa: quạt đúng nhịp khi than vừa bén', 3, 2, { count: 6 }],
     ['sequence', 'Nấu mì trứng: nước sôi, mì, trứng, hành theo thứ tự', 3, 2, { count: 4 }],
     ['wait', 'Ngồi bên lửa nghe suối, giữ lửa không tắt', 0, 3, { holdSec: 20 }]],
    { difficulty: 2, parSec: 480, coop: 'duo-recommended', params: { tentSteps: 4, fireTimingHits: 6, cookingSteps: 4 } }),
  // Chương 5 — Cơn bão
  M(5, 1, 'Cơn bão đến', 'Kiểm tra cảng trước bão', 205, -52, 'thời tiết', 'Ông Tư',
    'Neo chặt container, bão sắp vào.', 'storm-prep',
    [['hold', 'Neo 6 điểm container, giữ dây qua từng cơn gió giật', 0, 0, { count: 6, radius: 16, holdSec: 5 }],
     ['interact', 'Khóa cổng cảng và hạ cần cẩu', -10, 8, { holdSec: 4 }],
     ['reach', 'Rút vào nhà điều hành trước khi bão đổ bộ', -18, 14, { radius: 6 }]],
    { difficulty: 3, limitSec: 360, parSec: 280, coop: 'duo-recommended', params: { anchorPoints: 6, gustIntervalSec: 25, gustPushForce: 0.6 } }),
  M(5, 2, 'Mất điện', 'Đến Phố Cũ khi mất điện', -185, 48, 'đêm', 'Chị Lan',
    'Chợ tối om, hai đứa mang đèn tới giúp nhé.', 'blackout-delivery',
    [['pickup', 'Nhận 3 cây đèn bão ở đầu chợ', 10, -6],
     ['carry', 'Mang đèn qua chợ tối, pin đèn yếu dần theo thời gian', 0, 4, { radius: 6 }],
     ['deliver', 'Đặt đèn ở 3 sạp có người già chờ', -12, 10, { count: 3, radius: 12 }]],
    { difficulty: 3, limitSec: 300, parSec: 230, params: { lamps: 3, batterySec: 300, darkVisibilityM: 9 } }),
  M(5, 3, 'Hỗ trợ dân', 'Đưa nhu yếu phẩm tới An Bình', -225, 185, 'giao hàng mưa', 'Bà Sáu',
    'Đường ngập, đi chậm thôi con.', 'flood-delivery',
    [['pickup', 'Chất gạo, nước và thuốc lên xe, thuốc để trên cùng', 30, -40],
     ['drive-through', 'Qua đoạn đường ngập, giữ ga đều không chết máy', 12, -14, { radius: 9 }],
     ['deliver', 'Giao cho bà Sáu ở nhà văn hóa An Bình', 0, 0, { radius: 6 }]],
    { difficulty: 3, limitSec: 420, parSec: 340, params: { floodDepthFactor: 0.5, medicineFragility: 0.9, stallInDeepWater: true } }),
  M(5, 4, 'Khôi phục giao thông', 'Dọn chướng ngại ở cầu nhỏ', -225, 185, 'co-op', 'Bà Sáu',
    'Cầu thông rồi bà con mới qua được.', 'coop-clear',
    [['interact', 'Dọn 4 cành cây nhỏ chắn cầu', 6, -8, { count: 4, radius: 10 }],
     ['sync-hold', 'Hai người cùng kéo thân cây lớn, kéo đúng nhịp đếm', 0, -4, { holdSec: 12 }],
     ['reach', 'Dắt xe đầu tiên qua cầu an toàn', -6, 4, { radius: 6 }]],
    { difficulty: 3, limitSec: 360, parSec: 280, coop: { mode: 'duo-required', syncWindowSec: 1, note: 'Thân cây lớn một người kéo không nổi; chơi một mình thì dân làng phụ nhưng chậm gấp đôi.' },
      params: { smallDebris: 4, heavyLogSyncPulls: 6 } }),
  M(5, 5, 'Người mắc kẹt', 'Tìm thuyền ở bến An Bình', -190, 205, 'thuyền', 'Chú Tám',
    'Nước lên nhanh, phải đi ngay.', 'boat-rescue',
    [['interact', 'Tháo dây thuyền ở bến An Bình', 0, 0, { holdSec: 3 }],
     ['drive-through', 'Lái thuyền qua 4 mốc nước xiết tới nhà mắc kẹt', -14, -8, { count: 4, radius: 9 }],
     ['escort', 'Đón 2 người lên thuyền, giữ thăng bằng khi sóng đánh', -24, -14, { count: 2, radius: 6 }],
     ['deliver', 'Đưa mọi người về bến cao an toàn', 4, 6, { radius: 7 }]],
    { difficulty: 4, limitSec: 420, parSec: 330, coop: { mode: 'asymmetric', roles: ['Lái thuyền', 'Giữ thăng bằng và đỡ người lên'], note: 'Một mình lái được nhưng thuyền chòng chành hơn khi đón người.' },
      params: { passengers: 2, currentPush: 0.7, waterRisePerSec: 0.05 } }),
  M(5, 6, 'Sau cơn bão', 'Ngắm cầu vồng ở Vịnh Lam', 218, 168, 'chụp ảnh', 'Mai',
    'Sau bão, biển lại hiền như chưa có gì.', 'rainbow-photo',
    [['reach', 'Ra bờ biển Vịnh Lam khi mưa vừa tạnh', 0, 0, { radius: 7 }],
     ['photo', 'Chụp cầu vồng trước khi tan, lấy cả tháp ở góc khung', 4, -4, { windowSec: 100 }]],
    { difficulty: 2, parSec: 240, accuracyWeight: 0.65, params: { minCompositionScore: 0.6, subject: 'cau-vong-sau-bao', rainbowWindowSec: 100 } }),
  // Chương 6 — Ánh sáng sau cùng
  M(6, 1, 'Ánh sáng sau cùng', 'Quay lại Tháp Ánh Dương', 34, -16, 'hồi kết', 'Ông Phát',
    'Mọi con đường đều dẫn về nơi bắt đầu.', 'memory-revisit',
    [['reach', 'Lên chân tháp Ánh Dương', 0, 0, { radius: 6 }],
     ['collect', 'Nhìn lại 3 kỷ vật của hành trình đặt quanh tháp', 6, 6, { count: 3, radius: 12 }],
     ['talk', 'Nghe ông Phát nói nốt chuyện bản đồ', 0, 4]],
    { difficulty: 1, parSec: 300, params: { memories: 3 } }),
  M(6, 2, 'Ba dấu X', 'Đối chiếu ba địa điểm bí mật', 0, 24, 'giải đố', 'Ông Phát',
    'Kho báu của thành phố là ký ức của nó.', 'citywide-clues',
    // Ba dấu X theo story (c1m5/c2m5/c3m4/c6m2): chợ Vĩnh An, kho
    // cảng của ông Tư, chân hải đăng — bản cũ đưa người chơi tới
    // trạm đèo cũ và giữa cầu tàu, hai nơi chưa từng là dấu X.
    // Mọi điểm khô/ngoài collider ở cao độ mặt sàn (X3 trên sàn
    // cầu tàu cạnh hải đăng 238,188; điểm về ở mép nam quảng
    // trường thay tâm bồn đài phun nước).
    [['sequence', 'Đến dấu X thứ nhất ở chợ Vĩnh An theo gợi ý', -185, 34, { radius: 8 }],
     ['sequence', 'Đến dấu X thứ hai ở kho cảng của ông Tư', 205, -76, { radius: 8 }],
     ['sequence', 'Đến dấu X thứ ba ở chân hải đăng cũ', 236, 156, { radius: 8 }],
     ['return', 'Về quảng trường nối ba điểm trên bản đồ', 0, 12, { radius: 7 }]],
    { difficulty: 3, parSec: 900, coop: { mode: 'asymmetric', roles: ['Người giữ bản đồ đọc gợi ý từng chặng', 'Người lái xe theo gợi ý'], note: 'Gợi ý chỉ hiện cho người giữ bản đồ.' },
      params: { sequenceLength: 3, cityWide: true } }),
  M(6, 3, 'Thử thách đôi', 'Hai người cùng kích hoạt đài phun nước', 0, 24, 'co-op đồng bộ', 'Linh',
    'Đếm đến ba, cùng bấm nhé!', 'coop-sync',
    [['reach', 'Mỗi người đứng một phía đài phun nước', 0, 0, { radius: 9 }],
     ['sync-hold', 'Cùng bấm công tắc lệch nhau không quá nửa giây, 3 vòng nhanh dần', 0, 0, { count: 3, radius: 9 }]],
    { difficulty: 3, parSec: 180, coop: { mode: 'duo-required', bothAtTarget: true, syncWindowSec: 0.5, note: 'Chơi một mình thì Linh bấm phía còn lại nhưng cửa sổ hẹp hơn.' },
      params: { rounds: 3, windowShrinkPerRound: 0.1 } }),
  M(6, 4, 'Lựa chọn', 'Chọn tương lai cho khu phố cũ', -185, 48, 'lựa chọn', 'Chị Lan',
    'Giữ chợ cũ hay xây mới, hai bạn nghĩ sao?', 'choice',
    [['talk', 'Nghe ý kiến chị Lan, ông Phát và cô Ba', 0, 0, { count: 3, radius: 14 }],
     ['choice', 'Chọn: giữ chợ cũ sửa dần, hay xây khu mới có chỗ cho tiểu thương cũ', 0, 6],
     ['talk', 'Nói quyết định trước bà con chợ', 4, 4]],
    { difficulty: 1, parSec: 420, params: { choiceKey: 'oldTown', options: 'preserve-market|rebuild',
      consequence: 'preserve-market:cho-giam-gia-15pct|rebuild:nghe-+10pct-thuong' },
      fail: [{ condition: 'Không có lựa chọn sai; chưa nghe đủ 3 ý kiến thì chưa được chọn', message: 'Nghe bà con nói đã rồi hãy quyết.', retry: 'stage', penaltyPct: 0 }] }),
  M(6, 5, 'Lễ hội Vịnh Dương', 'Dự lễ hội ở quảng trường', 0, 30, 'sự kiện', 'Cô Ba',
    'Hai đứa giờ là người Vịnh Dương rồi.', 'festival',
    [['carry', 'Phụ treo đèn lễ hội quanh quảng trường', 8, 6, { count: 4, radius: 12 }],
     ['timing', 'Vỗ nhịp cùng ban nhạc lễ hội', 0, 4, { count: 16 }],
     ['photo', 'Chụp ảnh cả phố dưới pháo hoa giấy', -6, 8, { windowSec: 60 }]],
    { difficulty: 2, limitSec: 600, parSec: 480, combo: true, coop: 'duo-recommended', params: { activities: 3, comboWindowSec: 150 } }),
  M(6, 6, 'Hậu truyện', 'Về nhà và bắt đầu cuộc sống mới', -22, 48, 'free roam', 'Cô Ba',
    'Thành phố còn nhiều chuyện chờ hai đứa khám phá.', 'free-roam',
    [['reach', 'Về nhà của hai đứa', 0, 0, { radius: 5 }],
     ['interact', 'Đặt kỷ vật hành trình lên kệ', 2, 2, { holdSec: 3 }],
     ['photo', 'Chụp tấm ảnh treo tường đầu tiên', -2, -2, { optional: true }]],
    { difficulty: 1, parSec: 300, params: { unlocksFreeRoam: true },
      fail: [{ condition: 'Không có điều kiện thua', message: 'Cứ thong thả, nhà mình ở ngay điểm đánh dấu thôi.', retry: 'none', penaltyPct: 0 }] }),
];

// ---- 10 nghề, mỗi nghề 6 việc phụ ---------------------------------------

export type JobDef = {
  id: string; name: string; desc: string; x: number; z: number;
  reward: number; skill: string; play: PlayDef;
};
export type SideMissionDef = {
  id: string; job: string; title: string; objective: string;
  x: number; z: number; reward: number; tier: number; play: PlayDef;
};

type TierRow = [title: string, objective: string, mechanic: MechanicType, item: string,
  limitSec: number | null, coop: CoopInput, params: Record<string, number | string | boolean>];

const JOB_BASE: Record<string, { mechanic: MechanicType;
  stages: (item: string, t: number, params?: Record<string, number | string | boolean>) => StageInput[] }> = {
  delivery: { mechanic: 'delivery-fragile', stages: (item, t) => [
    ['pickup', `Nhận ${item} ở điểm lấy hàng`, 0, 0],
    ['carry', `Giữ ${item} nguyên vẹn trên đường, tránh ổ gà và va chạm`, 16 + t * 4, 10, { radius: 6 }],
    ['deliver', 'Giao tận tay khách, kiểm tra tình trạng hàng cùng khách', 30 + t * 6, 18, { radius: 5 }]] },
  taxi: { mechanic: 'taxi-smooth', stages: (item, t) => [
    ['reach', `Đón ${item} đúng điểm hẹn`, 0, 0, { radius: 5 }],
    ['drive-through', 'Lái êm qua các mốc đường, phanh gấp và cua gắt bị trừ điểm êm', 24 + t * 6, -16, { count: 3 + t, radius: 9 }],
    ['park', 'Thả khách đúng lề, không chắn lối đi', 44 + t * 8, -30, { radius: 4 }]] },
  repair: { mechanic: 'repair-diagnose', stages: (item, t, params) => [
    // Tier đoàn phượt khai vehicles:3 — chặng kiểm tra phải mang số xe đó.
    ['search', `Nghe tiếng máy và kiểm tra ${item} để tìm đúng bệnh`, 0, 0,
      { radius: 5, ...(typeof params?.vehicles === 'number' && params.vehicles > 1
        ? { count: params.vehicles } : {}) }],
    ['sequence', 'Tháo, thay phụ tùng, lắp lại đúng thứ tự các bước', 3, 2, { count: 4 + t }],
    ['drive-through', 'Chạy thử một vòng quanh tiệm, nghe lại tiếng máy', 18, 12, { radius: 8 }]] },
  rescue: { mechanic: 'tow-rescue', stages: (item, t) => [
    ['reach', `Tới chỗ ${item} đang mắc kẹt`, 0, 0, { radius: 6 }],
    ['hold', 'Móc cáp / thay lốp / câu bình, giữ ổn định trong lúc làm', 2, 2, { holdSec: 6 + t * 2 }],
    ['escort', 'Kéo hoặc dẫn xe về điểm an toàn, tốc độ thấp', -22 - t * 4, 14, { radius: 7 }]] },
  photo: { mechanic: 'photo-frame', stages: (item, t, params) => [
    ['reach', `Tới điểm chụp ${item} trước khi ánh sáng đổi`, 0, 0, { radius: 6 }],
    // districts là số tấm phải chụp (tier 6: đủ 6 khu), không phải một
    // tấm duy nhất; subjects (cặp đôi trong khung) không phải số tấm.
    // goldenWindowSec là cửa sổ thật objective hứa (side-photo-2: 90s);
    // công thức 120-10*tier từng cho 110s, lệch params.
    ['photo', `Canh bố cục ${item}, đủ sáng và không dính người qua đường`, 5, 5,
      { windowSec: typeof params?.goldenWindowSec === 'number'
          ? params.goldenWindowSec : 120 - t * 10,
        ...(typeof params?.districts === 'number'
        ? { count: params.districts } : {}) }],
    ['deliver', 'Gửi ảnh cho khách và nhận xét bố cục', -6, -4]] },
  tour: { mechanic: 'tour-guide', stages: (item, t, params) => [
    // guests trong params là cỡ đoàn objective hứa; chặng đón đoàn
    // mang đúng số khách đó (count của chặng dẫn đoàn là số điểm dừng).
    ['talk', `Đón ${item} và giới thiệu lịch trình`, 0, 0,
      { radius: 6, ...(typeof params?.guests === 'number' ? { count: params.guests }
        : typeof params?.quizQuestions === 'number' ? { count: params.quizQuestions } : {}) }],
    // stops trong params là số điểm dừng objective hứa (tour-1: 3
    // điểm hẻm, tour-2: 4 món chợ, tour-3: 5 điểm ra cầu tàu);
    // công thức 3+tier chỉ trùng hợp đúng, khai stops thì phải theo.
    ['escort', `Dẫn ${item} qua các điểm dừng, không để ai tụt lại phía sau`, 18 + t * 5, 12,
      { count: typeof params?.stops === 'number' ? params.stops : 3 + t, radius: 8 }],
    // Nhãn nêu đúng đoàn: mẫu chung cũ làm 5 tier + nghề tour dùng
    // một nhãn chụp duy nhất, objective không nói chụp cho đoàn nào.
    ['photo', `Chụp ảnh kỷ niệm cho ${item} ở điểm cuối`, 34 + t * 7, 22, { radius: 6 }]] },
  fishing: { mechanic: 'fishing-timing', stages: (item, t) => [
    ['interact', `Chọn mồi hợp với ${item} và quăng câu đúng vùng nước`, 0, 0, { radius: 5 }],
    ['timing', 'Chờ cá cắn, giật cần đúng khoảnh khắc phao chìm', 2, 4, { count: Math.min(5, 3 + t), windowSec: 1.2 }],
    ['interact', 'Kéo cá lên nhẹ tay, cá lớn phải nhả dây theo nhịp vùng', 0, 2, { holdSec: 4 + t }]] },
  transport: { mechanic: 'cargo-load', stages: (item, t) => [
    ['sequence', `Xếp ${item} lên xe đúng thứ tự trọng lượng`, 0, 0, { count: 3 + t }],
    ['drive-through', 'Chở qua tuyến cảng, tránh giờ kẹt xe ở cổng', -26 - t * 5, 18, { count: 3, radius: 10 }],
    ['park', 'Đỗ vào bãi dỡ hàng, lùi xe thẳng hàng', -48 - t * 6, 34, { radius: 5 }]] },
  farm: { mechanic: 'farm-harvest', stages: (item, t, params) => {
    // Count là số món/phần thu hoạch, không phải số luống: tier 1
    // objective hứa 4 luống (params.rows) và runtime dựng 4 điểm,
    // count 8 là 8 phần rau trên 4 luống — nhãn phải nói rõ đơn vị,
    // nếu không đọc thành 8 luống. Nhãn cũng theo đúng đối tượng:
    // rau/lúa không có "quả dập", giống cây mới thì trồng + tưới
    // chứ không thu hoạch chín tới rồi đưa ra chợ.
    const count = 8 + t * 4;
    if (typeof params?.rows === 'number')
      return [['collect', `Cắt ${count} phần rau trên ${params.rows} luống lúc còn mát, đưa vào sọt không dập lá`, 0, 0, { count, radius: 12 }],
        ['carry', 'Đưa sọt rau lên xe, phần lá mềm để trên cùng', 10, 6, { radius: 5 }],
        // Chợ của vườn là chợ An Bình (điểm giao neo ở
        // SIDE_STAGE_TARGET); "chợ Vĩnh An" là tuyến farm-3.
        ['deliver', 'Đưa ra chợ An Bình trước khi nắng gắt', 40 + t * 6, -20, { radius: 6 }]];
    if (params?.wateringSchedule)
      return [['collect', `Trồng ${count} cây ${item} xuống luống thử nghiệm`, 0, 0, { count, radius: 12 }],
        ['timing', 'Tưới đúng lịch cho các luống mới trồng, không tưới dồn một lúc', 10, 6, { count: 6, radius: 8 }],
        ['interact', 'Kiểm tra cây giống sau khi tưới và ghi lại luống nào bén rễ', 16, 10, { radius: 8 }]];
    if (params?.rhythmWork)
      return [['collect', `Gặt và bó ${count} bó lúa chín, một người gặt một người bó giữ nhịp đều`, 0, 0, { count, radius: 12 }],
        ['carry', 'Chất các bó lúa lên xe, bó khô để dưới, bó mới gặt để trên', 10, 6, { radius: 5 }],
        ['deliver', 'Đưa lúa về điểm tập kết của vườn An Bình', 40 + t * 6, -20, { radius: 6 }]];
    return [['collect', `Hái ${count} quả xoài chín tới, quả xanh để lại trên cây, quả dập bỏ riêng`, 0, 0, { count, radius: 12 }],
      ['carry', 'Chất xoài lên xe, quả mềm để trên cùng', 10, 6, { radius: 5 }],
      ['deliver', 'Đưa ra chợ An Bình trước khi nắng gắt', 40 + t * 6, -20, { radius: 6 }]];
  } },
  lost: { mechanic: 'lost-and-found', stages: (item, t, params) => [
    // Tier khai witnesses trong params (tier 1: 2 người, tier 6: ba
    // người quen cũ) thì chặng hỏi phải đúng số đó; công thức 2+t
    // từng bắt hỏi 7 người ở tier 6 trái với objective. Nơi hỏi cũng
    // theo tier: máy ảnh ở cầu tàu (tier 3) và ví trên xe buýt
    // (tier 2) từng bị nhãn chung bắt hỏi "quanh chợ".
    ['talk', params?.beforeDark ? `Hỏi người quanh cầu tàu về ${item}`
      : params?.busRoute ? `Hỏi tài xế và hành khách tuyến xe buýt về ${item}`
      : params?.splitClues ? `Hỏi người ở hai đầu chợ về ${item}`
      : params?.emotional ? `Hỏi ba người quen cũ về ${item}`
      : `Hỏi người dân quanh chợ về ${item}`, 0, 0,
      { count: typeof params?.witnesses === 'number' ? params.witnesses : 2 + t, radius: 14 }],
    ['search', `Lần theo manh mối tới nơi ${item} bị để quên`, 14 + t * 4, 10, { radius: 7 }],
    ['return', `Trả ${item} cho chủ, xác nhận đúng người`, -8, -6, { radius: 5 }]] },
};

// Vòng 45: limitSec của tour-1/2 (600/720), fishing-1 (420) và
// photo-6 (1200) dài vô lý so với việc thật (tour runtime 3–4 điểm
// kể chuyện, câu 3 con, chụp 6 điểm) nên repeat/h sau bonus chồng
// 1,21 chỉ 1.936–2.207, dưới nửa trần farm 4.200. Hạ limit về
// 480/600/360/960 (par 360/450/270/720) đưa cả 4 lên 2.420–2.759/h
// mà không đổi reward/repeatPct; trần và thứ tự tiền lặp theo tier
// giữ nguyên. Event/minigame par dài nhất cũng hạ tương tự ở dưới.
const JOB_TIERS: Record<string, TierRow[]> = {
  delivery: [
    ['Hộp bánh đầu ngày', 'Giao hộp bánh kem qua hai con phố, kem không được xô lệch', 'delivery-fragile', 'hộp bánh kem', 180, 'solo-ok', { fragility: 0.7 }],
    ['Chậu cây cho quán cà phê', 'Chở chậu cây cảnh tới quán, đất không đổ ra đường', 'delivery-fragile', 'chậu cây cảnh', 240, 'solo-ok', { fragility: 0.6, spillOnBump: true }],
    ['Ba đơn một chuyến', 'Giao 3 gói hàng theo thứ tự khách hẹn, sai thứ tự mất điểm', 'delivery-multi', 'ba gói hàng', 420, 'duo-recommended', { stops: 3, orderMatters: true }],
    ['Tìm nhà trong hẻm', 'Địa chỉ chỉ ghi số nhà cũ, hỏi dân hẻm để tìm đúng cửa', 'delivery-fragile', 'gói thuốc', 360, 'duo-recommended', { addressClues: 3, alleyOnly: true }],
    ['Kiện hàng hai người khiêng', 'Tủ lạnh mini nặng, hai người khiêng lên cầu thang hẹp', 'carry-stack', 'tủ lạnh mini', 300, { mode: 'duo-required', syncWindowSec: 1, note: 'Hai người khiêng hai đầu, bước cùng nhịp qua cầu thang.' }, { heavy: true, stairs: true }],
    // Limit 360 (par 270), không phải 300 như tier 5: par bằng nhau
    // làm trần farm nghề (vòng 42, dưới) kẹp repeat tier 6 xuống
    // 213 < tier 5 216 — bậc khó nhất lặp lại ít tiền hơn bậc dưới.
    // Đường chính kẹt giờ cao điểm cũng dài hơn chuyến khiêng tủ lạnh.
    ['Đơn khẩn giờ cao điểm', 'Giao hồ sơ thầu trước giờ đóng thầu, đường chính đang kẹt', 'carry-timed', 'hồ sơ thầu', 360, 'duo-recommended', { rushHour: true, shortcutBonus: true }],
  ],
  taxi: [
    ['Khách đi chợ sáng', 'Đón bà cụ đi chợ, lái chậm và giúp xách giỏ', 'taxi-smooth', 'bà cụ đi chợ', 300, 'solo-ok', { smoothnessWeight: 0.8, maxSpeedKmh: 35 }],
    ['Đưa khách ra bến xe', 'Khách vội bắt chuyến, nhanh nhưng không được ẩu', 'taxi-smooth', 'khách ra bến xe', 270, 'solo-ok', { smoothnessWeight: 0.5 }],
    ['Khách say xe', 'Đường đèo nhiều cua, giữ tốc độ đều để khách không say thêm', 'taxi-smooth', 'khách say xe', 420, 'solo-ok', { motionSickness: true, lateralGMax: 0.25 }],
    ['Đoàn khách hai xe', 'Hai xe chở một đoàn, giữ khoảng cách để không lạc nhau', 'escort', 'đoàn khách du lịch', 480, { mode: 'asymmetric', roles: ['Xe dẫn đầu chọn đường', 'Xe sau giữ đoàn không bị cắt'], note: 'Mất dấu xe bạn quá 30 giây là đoàn hoảng.' }, { convoy: true, maxGapM: 60 }],
    ['Chuyến đêm mưa', 'Đón khách ở cảng lúc mưa lớn, đường ngập vài đoạn', 'taxi-smooth', 'khách ở cảng', 420, 'duo-recommended', { rain: true, floodedSegments: 3 }],
    ['Khách VIP khó tính', 'Doanh nhân chấm điểm từng cú phanh, đạt hạng A mới được thưởng lớn', 'taxi-smooth', 'khách VIP', 360, 'solo-ok', { smoothnessWeight: 1, minGrade: 'A' }],
  ],
  repair: [
    ['Xe không nổ máy', 'Kiểm tra bình, bugi, xăng — tìm đúng một bệnh trong ba khả năng', 'repair-diagnose', 'chiếc xe máy không nổ', 300, 'solo-ok', { possibleFaults: 3 }],
    ['Phanh kêu ken két', 'Má phanh mòn hay đĩa xước, đo trước khi thay', 'repair-diagnose', 'bộ phanh kêu', 360, 'solo-ok', { possibleFaults: 2, measureFirst: true }],
    ['Tìm phụ tùng hiếm', 'Xe cổ cần đúng loại chế hòa khí, lục 3 tiệm phụ tùng trong phố', 'lost-and-found', 'chế hòa khí xe cổ', 600, 'duo-recommended', { shops: 3 }],
    ['Máy nóng bất thường', 'Chạy thử, dừng kiểm tra két nước theo từng chặng', 'repair-diagnose', 'động cơ nóng máy', 480, 'solo-ok', { testStops: 3 }],
    ['Sửa xe cho đoàn phượt', 'Ba xe hỏng cùng lúc trước giờ xuất phát, chia việc hai người', 'repair-diagnose', 'ba xe của đoàn phượt', 540, { mode: 'asymmetric', roles: ['Chẩn đoán và tháo lắp', 'Lấy phụ tùng và chạy thử'], note: 'Chia ba xe theo độ khó, xe nào xong trước chạy thử trước.' }, { vehicles: 3 }],
    ['Hồi sinh xe cổ', 'Chiếc xe cổ của ông Phát, sửa đúng nguyên bản không độ chế', 'repair-diagnose', 'chiếc xe cổ nguyên bản', 900, 'duo-recommended', { originalPartsOnly: true, possibleFaults: 5 }],
  ],
  rescue: [
    ['Thay lốp bên đường', 'Xe xẹp lốp ở phố đi bộ, thay lốp dự phòng an toàn', 'tow-rescue', 'xe xẹp lốp', 300, 'solo-ok', { task: 'thay-lop' }],
    ['Câu bình ắc quy', 'Xe hết bình ở bãi đỗ, câu bình đúng cực', 'tow-rescue', 'xe hết bình', 240, 'solo-ok', { task: 'cau-binh', polarityMatters: true }],
    ['Kéo xe khỏi bãi cát', 'Xe lún cát ven biển, kéo thẳng không làm lật xe', 'tow-rescue', 'xe lún cát', 420, 'duo-recommended', { surface: 'cat', towAngleMaxDeg: 20 }],
    ['Xe hỏng trên đèo', 'Kéo xe xuống đèo, người sau giữ phanh theo nhịp người trước', 'tow-rescue', 'xe hỏng trên đèo', 600, { mode: 'asymmetric', roles: ['Xe kéo giữ tốc độ đều', 'Ngồi xe hỏng giữ phanh và lái theo'], note: 'Hai xe phải giữ dây căng vừa phải, chùng là giật.' }, { downhill: true }],
    ['Cứu hộ đêm bão', 'Hai xe mắc kẹt hai nơi, chia nhau đi cứu trước khi nước lên', 'rescue-escort', 'hai xe mắc kẹt', 600, { mode: 'duo-required', syncWindowSec: 120, note: 'Mỗi người một xe, hai xe phải được cứu trong cùng cửa sổ 2 phút trước khi nước lên; giữ liên lạc qua mic.' }, { vehicles: 2, risingWater: true }],
    ['Đoàn xe lễ hội', 'Dẫn đoàn xe cổ diễu hành, xe nào trục trặc xử lý ngay tại chỗ', 'escort', 'đoàn xe cổ', 720, 'duo-recommended', { convoy: true, randomBreakdowns: 2 }],
  ],
  photo: [
    ['Ảnh quán ăn sáng', 'Chụp quán cô Ba lúc đông khách, lấy được hơi khói và nụ cười', 'photo-frame', 'quán ăn sáng', 300, 'solo-ok', { minCompositionScore: 0.5 }],
    ['Hoàng hôn cầu tàu', 'Chụp hoàng hôn Vịnh Lam cho lịch du lịch thành phố', 'photo-frame', 'hoàng hôn cầu tàu', 240, 'solo-ok', { goldenWindowSec: 90, minCompositionScore: 0.6 }],
    ['Chợ đêm lên đèn', 'Chụp chợ đêm không flash, giữ máy thật vững', 'photo-frame', 'chợ đêm', 360, 'duo-recommended', { noFlash: true, steadyHoldSec: 2 }],
    ['Ảnh cưới ven biển', 'Cặp đôi muốn tháp và biển cùng trong khung, gió lớn khó giữ voan', 'photo-frame', 'cặp đôi ven biển', 420, 'duo-recommended', { subjects: 2, wind: true }],
    ['Săn bình minh trên đèo', 'Hai người hai góc máy, ghép thành ảnh toàn cảnh đèo', 'photo-frame', 'bình minh trên đèo', 300, { mode: 'asymmetric', roles: ['Chụp nửa trái toàn cảnh', 'Chụp nửa phải toàn cảnh'], note: 'Hai tấm phải cùng khoảnh khắc nắng lên mới ghép được.' }, { panorama: true, syncShutterSec: 2 }],
    ['Bộ ảnh thành phố', 'Chụp đủ 6 khu của Vịnh Dương trong một ngày, mỗi khu một tấm đạt chuẩn', 'photo-frame', 'sáu khu thành phố', 960, 'duo-recommended', { districts: 6, minCompositionScore: 0.65 }],
  ],
  tour: [
    ['Đi bộ Phố Cũ', 'Dẫn 4 khách qua hẻm Vĩnh An, kể chuyện cổng thành cũ', 'tour-guide', 'đoàn khách Phố Cũ', 480, 'solo-ok', { guests: 4, stops: 3 }],
    ['Tour ẩm thực chợ sáng', 'Dẫn khách ăn thử 4 món chợ, nhớ ai kiêng món gì', 'tour-guide', 'đoàn khách ẩm thực', 600, 'duo-recommended', { guests: 6, stops: 4, dietaryNotes: true }],
    ['Hoàng hôn Vịnh Lam', 'Đưa đoàn ra cầu tàu đúng giờ nắng đẹp, không ai bị bỏ lại', 'tour-guide', 'đoàn ngắm hoàng hôn', 540, 'solo-ok', { guests: 8, stops: 5, timedStop: true }],
    ['Khách nhí lạc đoàn', 'Một bé tách đoàn ở chợ, một người giữ đoàn một người đi tìm', 'search-pet', 'bé lạc đoàn', 420, { mode: 'asymmetric', roles: ['Giữ đoàn tại chỗ, điểm danh', 'Đi tìm bé theo mô tả áo'], note: 'Đoàn hoảng nếu bị bỏ một mình quá lâu.' }, { lostGuest: true }],
    ['Tour hai đầu thành phố', 'Chia đoàn làm hai, hẹn gặp nhau ở tháp Ánh Dương đúng giờ', 'tour-guide', 'đoàn khách chia hai', 900, { mode: 'duo-required', bothAtTarget: true, note: 'Hai hướng dẫn viên, hai nửa đoàn, cả hai phải có mặt ở tháp Ánh Dương đúng giờ hẹn.' }, { splitGroup: true }],
    ['Kể chuyện thành phố', 'Tour đặc biệt cho nhà báo, trả lời đúng các câu hỏi về lịch sử phố', 'tour-guide', 'đoàn nhà báo', 900, 'duo-recommended', { quizQuestions: 5 }],
  ],
  fishing: [
    ['Câu cá cầu tàu', 'Câu 3 con cá bất kỳ ở cầu tàu Vịnh Lam', 'fishing-timing', 'cá cầu tàu', 360, 'solo-ok', { targetCount: 3 }],
    ['Cá theo giờ nước', 'Cá chỉ ăn lúc nước lên, canh đúng khung giờ', 'fishing-timing', 'cá nước lên', 480, 'solo-ok', { tideWindow: true }],
    ['Thi câu với chú Tám', 'Ai câu được con nặng hơn trong 5 phút', 'fishing-timing', 'cá thi đấu', 300, 'versus', { opponent: 'chu-tam' }],
    ['Cá lớn cắn câu', 'Con cá lớn vùng mạnh, nhả và thu dây đúng nhịp', 'fishing-timing', 'cá lớn', 360, 'duo-recommended', { bigFish: true, reelRhythm: true }],
    ['Câu đêm hai người', 'Một người giữ đèn, một người câu cá đêm ở cầu tàu Vịnh Lam', 'fishing-timing', 'cá đêm', 600, { mode: 'asymmetric', roles: ['Giữ đèn dụ cá', 'Câu và vớt cá'], note: 'Đèn tắt là cá tản, giữ đèn ổn định.' }, { night: true }],
    ['Huyền thoại Vịnh Lam', 'Con cá mà ngư dân kể mãi, chỉ xuất hiện lúc bình minh sau mưa', 'fishing-timing', 'cá huyền thoại', 600, 'duo-recommended', { rare: true, afterRainDawn: true }],
  ],
  transport: [
    ['Chở hàng ra cảng', 'Chở 3 thùng hàng ra cảng, xếp nặng dưới nhẹ trên', 'cargo-load', 'ba thùng hàng', 420, 'solo-ok', { crates: 3 }],
    ['Container giờ tàu', 'Container phải tới bãi trước giờ tàu rời bến', 'cargo-load', 'container giờ tàu', 480, 'solo-ok', { deadline: 'tau-roi-ben' }],
    ['Hàng dễ vỡ ở cảng', 'Kiện kính chở chậm qua đoạn đường xấu', 'delivery-fragile', 'kiện kính', 540, 'duo-recommended', { fragility: 0.85 }],
    ['Tránh kẹt cổng cảng', 'Chọn tuyến vòng qua Phố Cũ hay chờ cổng chính mở', 'cargo-load', 'hàng qua cổng cảng', 540, 'duo-recommended', { routeChoice: true }],
    ['Hai xe một chuyến', 'Hai xe chở hai nửa kiện máy, tới nơi cùng lúc mới lắp được', 'cargo-load', 'hai nửa kiện máy', 720, { mode: 'duo-required', syncWindowSec: 120, note: 'Hai xe phải tới nơi lệch nhau không quá 2 phút mới lắp được kiện máy.' }, { syncArrivalSec: 120 }],
    ['Chuyến hàng lễ hội', 'Chở sân khấu lễ hội qua phố đông, có người đi bộ dẫn đường', 'escort', 'sân khấu lễ hội', 900, { mode: 'asymmetric', roles: ['Lái xe tải chậm', 'Đi bộ phía trước dẹp đường'], note: 'Người dẫn đường ra hiệu, xe chỉ đi khi đường trống.' }, { oversized: true }],
  ],
  farm: [
    ['Rau cắt buổi sáng', 'Cắt rau 4 luống lúc còn mát, đưa vào sọt không dập lá', 'farm-harvest', 'rau cắt buổi sáng', 360, 'solo-ok', { rows: 4 }],
    ['Thu hoạch xoài chín', 'Hái xoài chín tới, quả xanh để lại trên cây', 'farm-harvest', 'xoài chín', 480, 'solo-ok', { ripeOnly: true }],
    ['Rau ra chợ sớm', 'Đưa rau mới cắt ra chợ Vĩnh An lúc chợ vừa họp', 'delivery-fragile', 'rau mới cắt', 420, 'duo-recommended', { freshnessDecay: true }],
    ['Vườn sau mưa', 'Khơi rãnh thoát nước cho vườn An Bình sau trận mưa lớn', 'cleanup', 'rãnh thoát nước', 540, 'duo-recommended', { ditches: 5 }],
    ['Mùa gặt hai người', 'Một người gặt một người bó, giữ nhịp đều cả buổi', 'farm-harvest', 'lúa chín', 720, { mode: 'asymmetric', roles: ['Gặt lúa', 'Bó và chất lên xe'], note: 'Người bó chậm là lúa đổ đống, phải giữ nhịp nhau.' }, { rhythmWork: true }],
    ['Giống cây mới', 'Trồng thử giống cà chua mới, chăm đúng lịch tưới cả tuần', 'farm-harvest', 'giống cà chua mới', 900, 'duo-recommended', { wateringSchedule: true }],
  ],
  lost: [
    ['Chìa khóa ở chợ', 'Khách đánh rơi chìa khóa quanh sạp rau, hỏi 2 tiểu thương', 'lost-and-found', 'chùm chìa khóa', 360, 'solo-ok', { witnesses: 2 }],
    ['Ví tiền trên xe buýt', 'Lần theo tuyến xe buýt khách vừa đi để tìm ví', 'lost-and-found', 'ví tiền', 480, 'duo-recommended', { busRoute: true }],
    ['Máy ảnh ở cầu tàu', 'Máy ảnh để quên lúc hoàng hôn, quay lại trước khi trời tối hẳn', 'lost-and-found', 'máy ảnh', 420, 'solo-ok', { beforeDark: true }],
    ['Đồ chơi của bé', 'Bé khóc vì mất gấu bông ở lễ hội, tìm theo ảnh chụp', 'photo-guess', 'gấu bông', 480, 'duo-recommended', { photoClue: true }],
    ['Hai manh mối hai nơi', 'Manh mối chia hai đầu chợ, hai người hỏi cùng lúc rồi ghép lại', 'lost-and-found', 'hồ sơ thất lạc', 600, { mode: 'asymmetric', roles: ['Hỏi đầu chợ phía đông', 'Hỏi đầu chợ phía tây'], note: 'Ghép hai nửa manh mối mới ra địa điểm.' }, { splitClues: true }],
    ['Kỷ vật của ông Phát', 'Tấm ảnh cũ thất lạc từ thời trẻ, lần theo ba người quen cũ', 'lost-and-found', 'tấm ảnh cũ', 900, 'duo-recommended', { witnesses: 3, emotional: true }],
  ],
};

const JOB_ROWS: [id: string, name: string, desc: string, x: number, z: number, reward: number, skill: string][] = [
  ['delivery', 'Giao hàng', 'Hàng dễ vỡ, đổi điểm nhận, tối ưu nhiều đơn, tìm nhà trong hẻm', 14, 28, 420, 'Định hướng'],
  ['taxi', 'Taxi', 'Đón khách, lái êm, đúng giờ, khách yêu cầu đặc biệt', 24, 48, 480, 'Lái êm'],
  ['repair', 'Sửa xe', 'Chẩn đoán, tìm phụ tùng, sửa mô phỏng, chạy thử', -196, 22, 520, 'Cơ khí'],
  ['rescue', 'Cứu hộ phương tiện', 'Kéo xe hỏng, thay lốp, cấp cứu ắc quy', -28, -196, 560, 'Cứu hộ'],
  ['photo', 'Nhiếp ảnh', 'Chụp địa điểm theo ánh sáng/thời tiết', 218, 168, 440, 'Bố cục'],
  ['tour', 'Hướng dẫn du lịch', 'Dẫn khách qua 6 khu, kể chuyện thành phố', 0, 30, 500, 'Thuyết minh'],
  ['fishing', 'Câu cá', 'Câu ở cầu tàu, cá theo giờ/thời tiết', 238, 176, 390, 'Kiên nhẫn'],
  ['transport', 'Vận chuyển cảng', 'Chở container, xếp hàng, tránh kẹt xe', 205, -52, 620, 'Điều phối'],
  ['farm', 'Chăm sóc nông trại', 'Tưới vườn, thu hoạch, đưa nông sản ra chợ', -248, 150, 430, 'Nông nghiệp'],
  ['lost', 'Tìm đồ thất lạc', 'Lần theo manh mối, hỏi NPC, trả đồ', -185, 48, 460, 'Quan sát'],
];

export const JOBS: JobDef[] = JOB_ROWS.map(([id, name, desc, x, z, reward, skill]) => {
  const base = JOB_BASE[id];
  const first = JOB_TIERS[id][0];
  return {
    id, name, desc, x, z, reward, skill,
    // Mục lục nghề trùng nội dung tier 1 (cùng stages/thưởng) nên
    // difficulty/parSec phải là của tier 1, không chốt cứng 2/300:
    // par 300 thổi phồng khiến trần farm lặp tính theo par này cho
    // delivery repeatPct 40 = 4.480 xu/giờ ở par thật 135s, vượt
    // trần 4.200 mà vòng lặp chống farm bên dưới tưởng đã kẹp.
    play: playOf(id, base.mechanic, x, z, reward, base.stages(first[3], 0, first[6]),
      { difficulty: 1, parSec: first[4] ? Math.round(first[4] * 0.75) : 420,
        params: { skill, tiers: 6 } }),
  };
});

const TIER_DIFFICULTY = [1, 2, 2, 3, 3, 4] as const;
// Công thức offset quanh điểm nghề đặt các tier câu cá lệch khỏi cầu tàu
// Vịnh Lam (x 233–243, z 114–188): tier 4 rơi hẳn xuống biển phía nam
// (247,192) và tier 2/3/5 nằm ngoài mép đông cầu tàu, trong khi runtime
// câu cá neo ở cầu tàu (238,176). Neo cả 6 tier dọc cầu tàu, tier cao
// ra xa đầu cầu hơn.
const SIDE_ANCHOR_OVERRIDE: Record<string, [number, number]> = {
  'side-fishing-1': [238, 152], 'side-fishing-2': [238, 160],
  'side-fishing-3': [238, 168], 'side-fishing-4': [238, 176],
  'side-fishing-5': [238, 164], 'side-fishing-6': [238, 180],
  // Neo nghề nhiếp ảnh ở bãi biển (218,168) + offset đặt mọi tier
  // quanh Vịnh Lam: tier chợ đêm neo cách chợ ~430m, tier bình minh
  // đèo cách đèo ~475m, trong khi objective nêu đúng các nơi đó.
  // Neo từng tier về địa điểm của nó (quán cô Ba cạnh quảng trường,
  // cầu tàu, chợ Vĩnh An, bãi biển, đèo Hải Vân, quảng trường).
  'side-photo-1': [6, 34], 'side-photo-2': [238, 160],
  'side-photo-3': [-185, 48], 'side-photo-4': [218, 150],
  'side-photo-5': [-8, -262], 'side-photo-6': [0, 30],
  // Vòng 45: offset quanh điểm nghề cũng đặt tour/lost/taxi/rescue
  // lệch khu objective nêu (tour Phố Cũ/chợ/cầu tàu neo Trung Tâm
  // cách 174–229m, máy ảnh cầu tàu neo Phố Cũ cách 422m, khách cảng
  // đón ở Trung Tâm cách cảng 193m, xe lún cát neo trên đèo cách
  // bãi biển 405m). Neo về đúng nơi; tour-3/lost-3/taxi-5 chừa chỗ
  // cho offset chặng (+36/+14/+48) để chặng cuối rơi đúng cầu
  // tàu/cảng thay vì xuống biển phía đông.
  'side-tour-1': [-185, 66], 'side-tour-2': [-185, 48],
  'side-tour-3': [188, 126], 'side-tour-4': [-185, 48],
  'side-lost-3': [224, 150], 'side-taxi-5': [160, -30],
  'side-rescue-3': [218, 150],
  // Vòng 53: neo nghề cứu hộ ở đèo (-28,-196) + offset công thức
  // giữ rescue-1/2/6 trên đèo trong khi objective ở phố đi bộ/
  // bãi đỗ/đoàn diễu hành lễ hội (rescue-1 cách phố đi bộ ~340m,
  // chặng talk rescue-6 còn nằm trong collider). Neo về đúng nơi
  // objective nêu; mọi chặng khô/ngoài collider (registry thật ở
  // tests/content-life-r53). Runtime rescue vẫn dựng chặng đèo
  // chung cho mọi tier — việc của vòng Game, như tuyến tour r48.
  // farm-1 neo công thức (-268,130) cách vườn 28m, chặng carry
  // trong collider: neo về điểm vườn (-248,150).
  'side-rescue-1': [92, 58], 'side-rescue-2': [24, 48],
  'side-rescue-6': [0, 36], 'side-farm-1': [-248, 150],
};
// Vòng 48: tuyến dẫn đoàn thật cho tour-1/2/3. Offset chặng chung
// (+18..+28/+34..+48 về đông nam) đặt điểm cuối tour-1 ở (-151,88)
// ngoài Phố Cũ, tâm escort tour-2 (-162,60) và tour-3 (216,138)
// trong collider, trong khi runtime escort lại đi tuyến quảng
// trường Trung Tâm cho cả ba. Content khai tuyến có tên ở đúng khu
// objective nêu (mọi điểm khô, ngoài collider ở cao độ mặt sàn —
// kiểm chứng bằng registry thật trong tests/content-life-r48);
// runtime đọc play.route thay tuyến chung là việc của vòng Game.
const SIDE_ROUTE: Record<string, NonNullable<PlayDef['route']>> = {
  'side-tour-1': [
    { x: -196, z: 66, label: 'Đầu hẻm Vĩnh An' },
    { x: -188, z: 52, label: 'Khúc hẻm chợ họp' },
    { x: -205, z: 40, label: 'Tường cổng thành cũ' }],
  'side-tour-2': [
    { x: -185, z: 58, label: 'Sạp ăn sáng đầu chợ' },
    { x: -176, z: 64, label: 'Sạp bánh cuối lối chợ' },
    { x: -194, z: 58, label: 'Quầy chè giữa chợ' },
    { x: -185, z: 40, label: 'Sạp rau cuối chợ' }],
  'side-tour-3': [
    { x: 205, z: 132, label: 'Đường ven biển Vịnh Lam' },
    { x: 218, z: 150, label: 'Bãi biển Vịnh Lam' },
    { x: 224, z: 150, label: 'Đầu cầu tàu' },
    { x: 233, z: 148, label: 'Chân cầu tàu' },
    { x: 236, z: 148, label: 'Sàn cầu tàu ngắm hoàng hôn' }],
};
// Điểm chặng tuyệt đối cho việc mà offset chung đặt sai mặt sàn:
// lost-3 search từng ở (246,160) — ngoài mép đông cầu tàu
// (x 233–243), trong collider ở cao độ mặt sàn; máy ảnh phải nằm
// trên sàn cầu tàu (236,156, mặt sàn y≈1,18, ngoài collider ở cao
// độ đó), chặng trả về đúng neo đầu cầu tàu như runtime returnTo.
const SIDE_STAGE_TARGET: Record<string, Record<number, [number, number]>> = {
  'side-lost-3': { 1: [236, 156], 2: [224, 150] },
  // Vòng 50: phân loại 38 chặng side tâm trong collider (r0,5) theo
  // bán kính chặng — không chặng nào kẹt hẳn (vòng đất trống gần
  // nhất đều trong radius), nhưng escort transport-6 (224,-41,
  // r6, đất trống cách 5,5m) và search/sequence repair-5 trong
  // nhà tiệm (r5/r4, đất trống cách 4,5/3,5m) chỉ còn vành
  // 0,5m để đứng. Neo về sân cảng/tiệm khô, ngoài collider.
  'side-transport-6': { 1: [212, -52] },
  'side-repair-5': { 0: [-196, 22], 1: [-190, 22] },
  // Vòng 53: chặng giao farm-1/2 ghi "chợ Vĩnh An" mà offset đặt
  // cách chợ 90/74m giữa đồng An Bình; chợ của vườn là chợ An
  // Bình (-205,190, đúng điểm runtime farm mang sọt tới; riêng
  // farm-3 objective nêu Vĩnh An nên giữ tuyến đó). Nhãn sửa ở
  // JOB_BASE.farm, điểm giao neo tuyệt đối về chợ An Bình.
  'side-farm-1': { 2: [-200, 193] }, // (-205,190) nằm trên kênh theo isWater
  'side-farm-2': { 2: [-200, 193] },
};
export const SIDE_MISSIONS: SideMissionDef[] = JOBS.flatMap(job =>
  JOB_TIERS[job.id].map(([title, objective, mechanic, item, limitSec, coop, params], i) => {
    const id = `side-${job.id}-${i + 1}`;
    const [x, z] = SIDE_ANCHOR_OVERRIDE[id] ?? [
      job.x + ((i * 37) % 41) - 20,
      job.z + ((i * 53) % 41) - 20];
    const reward = job.reward + i * 140;
    const route = SIDE_ROUTE[id];
    const stageInputs = mechanic !== JOB_BASE[job.id].mechanic
      ? eventStages(mechanic, item, params) : JOB_BASE[job.id].stages(item, i, params);
    // Neo chặng vào điểm tuyệt đối/tuyến đã khai thay offset chung:
    // escort ở điểm giữa tuyến, photo ở điểm cuối tuyến.
    const targets: Record<number, [number, number]> = { ...SIDE_STAGE_TARGET[id] };
    if (route) {
      const mid = route[Math.floor(route.length / 2)];
      const last = route[route.length - 1];
      targets[1] = [mid.x, mid.z];
      targets[2] = [last.x, last.z];
    }
    for (const [idx, [tx, tz]] of Object.entries(targets)) {
      const st = stageInputs[Number(idx)];
      if (st) { st[2] = tx - x; st[3] = tz - z; }
    }
    return {
      id, job: job.id, title, objective, x, z, reward, tier: i + 1,
      play: playOf(id, mechanic, x, z, reward, stageInputs, {
        difficulty: TIER_DIFFICULTY[i], limitSec, parSec: limitSec ? Math.round(limitSec * 0.75) : 420,
        coop, params: { ...params, tier: i + 1, item }, route,
        // Tier 6 không giảm repeatPct xuống 25: bậc khó nhất, par
        // dài nhất ở 8/10 nghề mà chơi lại ít tiền hơn tier 5 thì
        // farm tier 5 thắng tier 6. Trần farm theo par ở dưới vẫn
        // kẹp các tier par ngắn (delivery/taxi 6).
        xp: 50 + i * 25, repeatPct: 40, checkpointStage: 1,
      }),
    };
  }));

// ---- 50 sự kiện thế giới ------------------------------------------------

export type EventCondition = 'mưa' | 'đêm' | 'sáng' | 'bình minh' | 'mọi lúc';
export type WorldEventDef = {
  id: string; title: string; objective: string; x: number; z: number;
  reward: number; condition: EventCondition; cooldown: number; play: PlayDef;
};

type EventRow = [title: string, mechanic: MechanicType, objective: string, noun: string,
  condition: EventCondition, coop: CoopInput, limitSec: number | null,
  params: Record<string, number | string | boolean>];

/** Chặng mẫu theo họ cơ chế; noun làm cho từng sự kiện cụ thể, không chung chung. */
function eventStages(mechanic: MechanicType, noun: string,
  params: Record<string, number | string | boolean> = {}): StageInput[] {
  const num = (key: string, fallback: number) =>
    typeof params[key] === 'number' ? params[key] as number : fallback;
  switch (mechanic) {
    case 'tow-rescue': case 'rescue-escort': case 'boat-rescue': {
      // vehicles/passengers là số xe/người phải cứu (side-rescue-5: 2 xe,
      // event-28: 8 hành khách) — chặng đưa về mang đúng số đó.
      const units = num('vehicles', num('passengers', 0));
      return [['reach', `Tới chỗ ${noun}`, 0, 0, { radius: 6 }],
        ['hold', 'Ổn định tình hình: móc cáp, sơ cứu hoặc giữ thăng bằng', 2, 2, { holdSec: 6 }],
        ['escort', 'Đưa về điểm an toàn gần nhất', -16, 10,
          { radius: 7, ...(units > 0 ? { count: units } : {}) }]];
    }
    case 'escort': {
      const people = num('guests', num('children', 0));
      // Sân khấu lễ hội (side-transport-6, oversized) là hàng quá khổ
      // cần người dẫn đường, không phải người để hỏi điểm đến rồi
      // "xác nhận đã an toàn"; đoàn xe (convoy) cũng tập kết theo
      // lộ trình chứ không hỏi từng xe đi đâu.
      if (params.oversized)
        return [['talk', `Kiểm tra ${noun} và chốt lộ trình qua phố đông với người dẫn đường`, 0, 0],
          ['escort', 'Chở sân khấu đi chậm sau người dẫn đường, chỉ đi khi đường trống', 18, 12, { radius: 6 }],
          ['deliver', 'Đưa sân khấu tới điểm dựng, kiểm tra không xô lệch khung', 32, 22, { radius: 5 }]];
      if (params.convoy)
        return [['talk', `Tập kết cùng ${noun} và chốt lộ trình, thứ tự xe`, 0, 0],
          ['escort', 'Dẫn đoàn đi, giữ khoảng cách không để lạc nhau', 18, 12,
            { radius: 6, ...(people > 0 ? { count: people } : {}) }],
          ['deliver', 'Đưa đoàn tới nơi, điểm danh đủ xe', 32, 22, { radius: 5 }]];
      return [['talk', `Gặp ${noun} và hỏi điểm đến`, 0, 0],
        ['escort', 'Dẫn đi, giữ khoảng cách không để lạc nhau', 18, 12,
          { radius: 6, ...(people > 0 ? { count: people } : {}) }],
        ['deliver', 'Đưa tới nơi, xác nhận đã an toàn', 32, 22, { radius: 5 }]];
    }
    case 'search-pet': case 'lost-and-found': case 'find-object': case 'treasure-hunt': case 'search-clues':
      // Số người hỏi theo params: clues/shops/witnesses khai 3 thì
      // chặng hỏi không được chốt cứng 2 (event-17/44, side-repair-3).
      return [['talk', `Hỏi người quanh đó về ${noun}`, 0, 0,
        { count: num('witnesses', num('clues', num('shops', 2))), radius: 14 }],
        ['search', 'Lần theo dấu vết/manh mối trong khu vực khoanh tròn', 12, 8, { radius: 9 }],
        // Bé lạc đoàn, lối tắt, kho báu, chế hòa khí không có "chủ"
        // để trả về như chó/mèo lạc: về điểm tập kết hoặc trao lại
        // đúng người đang chờ, tùy đối tượng.
        ['return', 'Đưa về điểm tập kết hoặc trao lại đúng người đang chờ', -6, -4, { radius: 5 }]];
    case 'carry-stack':
      return [['pickup', `Hai người cùng nâng ${noun}, giữ thăng bằng hai đầu`, 0, 0],
        ['carry', 'Khiêng bộ qua đoạn hẹp, bước cùng nhịp, không dùng xe', 16, 10, { radius: 6 }],
        ['deliver', 'Đặt xuống nhẹ nhàng, kiểm tra không trầy xước', 30, 18, { radius: 5 }]];
    case 'delivery-multi':
      return [['pickup', `Nhận ${noun} và xếp theo thứ tự khách hẹn`, 0, 0,
        { count: num('stops', 3) }],
        ['carry', 'Giao điểm đầu tiên đúng thứ tự', 16, 10, { radius: 6 }],
        ['carry', 'Giao điểm thứ hai, không xáo thứ tự còn lại', 30, 18, { radius: 6 }],
        ['deliver', 'Giao điểm cuối và đối chiếu danh sách', 44, 26, { radius: 5 }]];
    case 'delivery-fragile': case 'carry-timed': case 'flood-delivery': case 'blackout-delivery': {
      // lamps/sandbags là số điểm giao (event-10: 3 đèn, event-36: 6
      // bao cát) — chặng giao phải mang count đó như c5m2 tự khai.
      const drops = num('lamps', num('sandbags', 0));
      return [['pickup', `Nhận ${noun}`, 0, 0],
        ['carry', 'Mang đi cẩn thận, tránh va chạm và chỗ ngập sâu', 18, 12, { radius: 6 }],
        ['deliver', 'Giao tận tay người nhận', 32, 20,
          { radius: 5, ...(drops > 0 ? { count: drops } : {}) }]];
    }
    case 'photo-frame': {
      // photos là số tấm objective hứa (event-4: 3 xe cổ); subjects là
      // số người/xe trong một khung (cặp đôi cưới), không phải số tấm.
      const photos = num('photos', 0);
      // Cửa sổ vàng/cầu vồng trong params là hạn thật (event-13: 100s,
      // event-49: 60s); chốt cứng 90s từng lệch cả hai.
      const windowSec = num('goldenWindowSec', num('rainbowWindowSec', 90));
      return [['reach', `Tới góc chụp ${noun} trước khi khoảnh khắc qua đi`, 0, 0, { radius: 6 }],
        // Nhãn nêu chủ thể: mẫu chung cũ làm 7 sự kiện chụp dùng một
        // nhãn, chặng chụp không nói chụp cái gì.
        ['photo', `Chụp ${noun} đạt điểm bố cục tối thiểu`, 4, 4,
          { windowSec, ...(photos > 0 ? { count: photos } : {}) }]];
    }
    case 'photo-guess':
      // rounds là số vòng đoán-chụp objective hứa (event-45: 3 vòng),
      // không phải một tấm duy nhất như photo-frame.
      return [['search', `Xem ảnh cũ, khoanh vùng đoán ${noun}`, 0, 0, { radius: 8 }],
        ['photo', `Tới nơi đoán, chụp lại ${noun} cùng góc với ảnh mẫu`, 4, 4,
          { windowSec: 90, count: num('rounds', 1) }]];
    case 'kite-flying':
      return [['interact', `Đón gió nâng ${noun} lên`, 0, 0, { radius: 6 }],
        ['timing', 'Thả và thu dây theo từng cơn gió giật, giữ diều không chao đảo', 4, 4, { count: 8 }]];
    case 'rhythm':
      return [['reach', `Vào khu vực ${noun}`, 0, 0, { radius: 7 }],
        ['timing', 'Bắt nhịp cùng đám đông, giữ combo không đứt', 0, 2, { count: num('notes', 16) }]];
    case 'festival': {
      // Chợ đêm (event-21) hứa treo đèn + dọn lối: lanterns phải thành
      // chặng treo đèn thật, không chỉ còn chặng vỗ nhịp.
      const lanterns = num('lanterns', 0);
      if (lanterns > 0)
        return [['interact', `Treo đèn cho ${noun} và dọn lối đi cho khách`, 0, 0,
            { count: lanterns, radius: 12 }],
           ['timing', 'Bắt nhịp cùng đám đông, giữ combo không đứt', 0, 2, { count: num('notes', 16) }]];
      // activities>=2 hứa hai việc thật (event-6: dựng gian hàng +
      // múa tập thể); bản cũ chỉ có reach+timing, mất việc dựng gian.
      if (num('activities', 0) >= 2)
        return [['interact', `Phụ dựng gian hàng cho ${noun}`, 0, 0, { radius: 12 }],
           ['timing', 'Bắt nhịp múa tập thể cùng đám đông, giữ combo không đứt', 0, 2, { count: num('notes', 16) }]];
      return [['reach', `Vào khu vực ${noun}`, 0, 0, { radius: 7 }],
           ['timing', 'Bắt nhịp cùng đám đông, giữ combo không đứt', 0, 2, { count: num('notes', 16) }]];
    }
    case 'checkpoint-race': case 'alley-route': case 'chase':
      return [['drive-through', `Xuất phát tuyến ${noun}`, 0, 0, { radius: 7 }],
        ['drive-through', 'Qua các checkpoint theo thứ tự, không cắt tắt qua vỉa hè', 22, 16, { count: num('checkpoints', 6), radius: 9 }],
        ['reach', 'Về đích an toàn', 40, 28, { radius: 7 }]];
    case 'cleanup': case 'coop-clear': case 'coop-build': case 'storm-prep':
      // Số điểm xử lý theo params (lanterns 8, trees 6, ditches 5,
      // zones 4) thay vì chốt cứng 4 cho mọi sự kiện.
      return [['interact', `Bắt đầu xử lý ${noun} ở điểm đầu tiên`, 0, 0,
        { count: num('lanterns', num('trees', num('ditches', num('zones', num('muralHalves', 4))))), radius: 12 }],
        ['sync-hold', 'Phần nặng nhất cần hai người cùng làm đúng nhịp', 6, 6, { holdSec: 8 }],
        ['interact', 'Kiểm tra lại toàn khu trước khi bàn giao', -4, 8, { radius: 8 }]];
    case 'fishing-timing':
      return [['interact', `Chọn mồi và quăng câu chỗ ${noun}`, 0, 0, { radius: 5 }],
        ['timing', 'Giật cần đúng lúc phao chìm, đủ số cá yêu cầu', 2, 4, { count: num('targetCount', 3), windowSec: 1.2 }]];
    case 'cooking-sequence':
      return [['sequence', `Chuẩn bị nguyên liệu cho ${noun} đúng thứ tự`, 0, 0, { count: 4 }],
        ['timing', 'Canh lửa và đảo chảo đúng nhịp, không để cháy', 2, 2, { count: 6 }]];
    case 'repair-diagnose':
      return [['search', `Kiểm tra ${noun} tìm đúng chỗ hỏng`, 0, 0, { radius: 5 }],
        ['sequence', 'Tháo, thay, lắp lại đúng thứ tự', 2, 2, { count: 4 }],
        ['interact', 'Bật thử và xác nhận đã hoạt động', 0, 4, { holdSec: 3 }]];
    case 'badminton-rally':
      return [['score', `Giữ chuỗi đỡ cầu ${num('targetPoints', 10)} nhịp liên tục`, 0, 0, { count: num('targetPoints', 10), radius: 10 }]];
    case 'football-1v1': case 'basketball-shots':
      return [['score', `Thi đấu ${noun}, ai tới điểm đích trước thắng`, 0, 0, { count: 5, radius: 10 }]];
    case 'parking-precision': case 'precision-drive':
      return [['park', `Đỗ ${noun} vào ô hẹp, không chạm vạch`, 0, 0, { radius: 3 }]];
    case 'farm-harvest':
      return [['collect', `Thu hoạch ${noun}, quả dập bỏ riêng`, 0, 0, { count: 10, radius: 12 }],
        ['deliver', 'Đưa về điểm tập kết của vườn', 12, 8, { radius: 5 }]];
    case 'dialogue-clue':
      // event-15: nghe và ghi lại đúng số chi tiết khai trong clues,
      // không rơi xuống chặng mặc định reach+interact không số lượng.
      return [['talk', `Nghe ${noun} kể chuyện, ghi lại từng chi tiết`, 0, 0,
          { count: num('clues', 3), radius: 6 }],
        ['interact', 'Đối chiếu các chi tiết vừa ghi với bản đồ thành phố', 3, 3, { holdSec: 3 }]];
    case 'coop-journey': case 'job-shift': case 'tour-guide':
      // booths/stalls là số gian phải phụ (event-38: 4 gian, event-7:
      // 3 sạp), không chốt cứng 3 việc cho mọi ca trực.
      return [['reach', `Tập kết tại ${noun}`, 0, 0, { radius: 6 }],
        ['interact', 'Hoàn thành các việc nhỏ được giao trong khu', 14, 10,
          { count: num('booths', num('stalls', num('landmarks', 3))), radius: 12 }],
        ['return', 'Báo cáo lại cho người phụ trách', 0, 0, { radius: 5 }]];
    default:
      return [['reach', `Tới ${noun}`, 0, 0, { radius: 6 }],
        ['interact', 'Tương tác để hoàn thành sự kiện', 3, 3, { holdSec: 3 }]];
  }
}

const EVENT_ROWS: EventRow[] = [
  ['Xe NPC hỏng', 'tow-rescue', 'Xe của người dân chết máy giữa đường, giúp đẩy vào lề hoặc câu bình', 'chiếc xe chết máy', 'mọi lúc', 'duo-recommended', 300, { task: 'day-xe-hoac-cau-binh' }],
  ['Chó lạc', 'search-pet', 'Chó con lạc chủ ở quảng trường, lại gần nhẹ nhàng đừng làm nó chạy', 'chó con lạc', 'mọi lúc', 'duo-recommended', 360, { approachSlowly: true, maxSpooks: 3 }],
  ['Khách du lịch lạc', 'escort', 'Khách nước ngoài lạc đường, dẫn về khách sạn gần tháp', 'khách du lịch lạc', 'mọi lúc', 'solo-ok', 420, { guests: 2 }],
  ['Gói hàng giao nhầm', 'delivery-fragile', 'Gói hàng giao nhầm địa chỉ, mang trả đúng nhà cách hai phố', 'gói hàng giao nhầm', 'mọi lúc', 'solo-ok', 300, { fragility: 0.5 }],
  ['Triển lãm xe', 'photo-frame', 'Chụp 3 chiếc xe cổ đẹp nhất triển lãm cho ban tổ chức', 'xe cổ triển lãm', 'sáng', 'solo-ok', 600, { subjects: 3, photos: 3, minCompositionScore: 0.55 }],
  ['Thi ảnh', 'photo-frame', 'Thi chụp ảnh đường phố với các nhiếp ảnh gia khác, chấm bố cục', 'góc phố dự thi', 'mọi lúc', 'versus', 480, { minCompositionScore: 0.65, judged: true }],
  ['Lễ hội phố', 'festival', 'Phụ dựng gian hàng và bắt nhịp múa tập thể ở lễ hội phố', 'lễ hội phố', 'mọi lúc', 'duo-recommended', 600, { activities: 2 }],
  ['Chợ đặc biệt', 'job-shift', 'Chợ phiên cuối tuần thiếu người, phụ 3 sạp hàng lúc đông nhất', 'chợ phiên', 'sáng', 'duo-recommended', 540, { stalls: 3 }],
  ['Cầu đóng tạm', 'alley-route', 'Cầu nhỏ đóng sửa: đi thử tuyến vòng qua hẻm Phố Cũ để đánh dấu đường an toàn cho đoàn xe', 'tuyến đường vòng', 'mọi lúc', 'duo-recommended', 480, { convoy: 3 }],
  ['Thuyền cần hỗ trợ', 'boat-rescue', 'Thuyền cá mắc cạn gần bờ, kéo ra vùng nước sâu trước khi thủy triều rút', 'thuyền mắc cạn', 'mọi lúc', 'duo-recommended', 420, { tideFalling: true }],
  ['Mất điện khu phố', 'blackout-delivery', 'Cả khu mất điện, mang đèn bão tới các nhà có người già', 'đèn bão', 'đêm', 'duo-recommended', 420, { lamps: 3, batterySec: 420 }],
  ['Biểu diễn nhạc', 'rhythm', 'Ban nhạc đường phố mời khán giả vỗ nhịp theo điệp khúc', 'buổi biểu diễn', 'mọi lúc', 'duo-recommended', 240, { notes: 16 }],
  ['Thi câu cá', 'fishing-timing', 'Thi câu cá buổi sáng ở cầu tàu, tính tổng cân nặng', 'bãi câu thi', 'sáng', 'versus', 360, { targetCount: 3 }],
  ['Cầu vồng sau mưa', 'photo-frame', 'Mưa rào đang ngớt, nắng xuyên mây làm cầu vồng hiện trên vịnh trong ít phút', 'cầu vồng sau mưa', 'mưa', 'solo-ok', 180, { rainbowWindowSec: 100, minCompositionScore: 0.6 }],
  ['Mưa sao băng', 'photo-frame', 'Đêm mưa sao băng, chụp vệt sao trên tháp Ánh Dương', 'mưa sao băng', 'đêm', 'duo-recommended', 300, { longExposureSec: 8, minCompositionScore: 0.6 }],
  ['NPC bí ẩn ban đêm', 'dialogue-clue', 'Ông lão chỉ xuất hiện ban đêm kể chuyện thành phố xưa, nghe và ghi lại 3 chi tiết', 'ông lão ban đêm', 'đêm', 'solo-ok', 480, { clues: 3 }],
  ['Xe cổ xuất hiện', 'photo-frame', 'Chiếc xe cổ hiếm chạy qua phố, chụp kịp trước khi nó rẽ mất', 'chiếc xe cổ', 'mọi lúc', 'duo-recommended', 240, { movingSubject: true }],
  ['Tuyến bí mật', 'search-clues', 'Dân địa phương chỉ một lối tắt chưa có trên bản đồ, đi thử và đánh dấu', 'lối tắt bí mật', 'mọi lúc', 'duo-recommended', 480, { clues: 3 }],
  ['Lời mời thử thách', 'checkpoint-race', 'Tay đua lạ thách đua qua các cổng ngắn ven biển', 'tuyến đua thử thách', 'mọi lúc', 'versus', 300, { checkpoints: 4 }],
  ['Quán ăn đông khách', 'cooking-sequence', 'Quán cô Ba đông bất ngờ, phụ bếp ra món đúng thứ tự gọi', 'bếp quán ăn', 'mọi lúc', 'duo-recommended', 420, { orders: 6 }],
  ['Đua vòng phố đi bộ', 'checkpoint-race', 'Đua xe qua các cổng quanh phố đi bộ theo thứ tự, giữ xe nguyên vẹn', 'tuyến đua phố đi bộ', 'sáng', 'versus', 360, { checkpoints: 4 }],
  ['Chợ đêm', 'festival', 'Chợ đêm mở, phụ treo đèn và dọn lối đi cho khách', 'chợ đêm', 'đêm', 'duo-recommended', 420, { lanterns: 6 }],
  ['Thả diều ven biển', 'kite-flying', 'Gió biển lên đúng lúc, giữ diều bay ổn định qua các cơn gió giật', 'con diều ven biển', 'mọi lúc', 'duo-recommended', 360, { gustIntervalSec: 20 }],
  ['Dọn rác bãi biển', 'cleanup', 'Sau lễ hội bãi biển đầy rác, dọn sạch 4 khu vực trước giờ tắm biển', 'bãi biển', 'sáng', 'duo-recommended', 600, { zones: 4 }],
  ['Sửa đèn đường', 'repair-diagnose', 'Đèn đường khu phố chập chờn, sửa xong trước khi trời tối', 'đèn đường hỏng', 'mọi lúc', 'duo-recommended', 480, { beforeDark: true }],
  ['Tìm mèo lạc', 'search-pet', 'Mèo nhà chị Lan trốn trên mái hiên, gọi nhẹ và dụ bằng thức ăn', 'mèo lạc trên mái', 'mọi lúc', 'solo-ok', 420, { lureWithFood: true, maxSpooks: 3 }],
  ['Giao hoa bất ngờ', 'delivery-fragile', 'Bó hoa tặng sinh nhật, giao trước giờ tiệc và hoa không dập', 'bó hoa sinh nhật', 'mọi lúc', 'solo-ok', 270, { fragility: 0.8 }],
  ['Học sinh qua đường', 'escort', 'Giờ tan học, dẫn nhóm học sinh qua ngã tư đông xe', 'nhóm học sinh', 'mọi lúc', 'duo-recommended', 300, { children: 6, traffic: true }],
  ['Xe buýt hỏng', 'tow-rescue', 'Xe buýt hỏng giữa tuyến, đưa hành khách sang xe thay thế', 'xe buýt hỏng', 'mọi lúc', 'duo-recommended', 480, { passengers: 8 }],
  ['Ngư dân cần phụ', 'fishing-timing', 'Ngư dân kéo lưới sáng sớm, phụ gỡ cá và phân loại', 'mẻ lưới sáng', 'bình minh', 'duo-recommended', 480, { sortFish: true }],
  ['Vườn trái cây chín', 'farm-harvest', 'Vườn An Bình chín rộ, hái phụ trước khi chim ăn hết', 'trái cây chín', 'sáng', 'duo-recommended', 600, { ripeOnly: true }],
  ['Lễ hội đèn', 'coop-build', 'Treo đèn lồng khắp hẻm cho lễ hội đèn, một người giữ thang một người treo', 'đèn lồng lễ hội', 'đêm', { mode: 'asymmetric', roles: ['Giữ thang và đưa đèn lồng lên', 'Đứng trên thang treo đèn vào dây'], note: 'Người giữ thang không buông tay; người treo đèn báo khi cần đèn tiếp theo.' }, 600, { lanterns: 8 }],
  ['Thi nấu ăn', 'cooking-sequence', 'Thi nấu món cá kho với đầu bếp chợ, chấm vị và trình bày', 'món cá kho dự thi', 'mọi lúc', 'versus', 540, { judged: true }],
  ['Chụp ảnh cưới', 'photo-frame', 'Cặp đôi nhờ chụp ảnh cưới ở phố đi bộ lúc nắng đẹp', 'cặp đôi chụp cưới', 'sáng', 'duo-recommended', 420, { subjects: 2, minCompositionScore: 0.6 }],
  ['Đoàn quay phim', 'job-shift', 'Đoàn quay phim cần người giữ đường và giữ yên lặng lúc bấm máy', 'trường quay ngoài phố', 'mọi lúc', 'duo-recommended', 600, { quietOnSet: true }],
  ['Cứu hộ đèo', 'rescue-escort', 'Người đi phượt ngã xe trên đèo, sơ cứu và đưa xuống trạm', 'người phượt bị ngã', 'mọi lúc', { mode: 'asymmetric', roles: ['Sơ cứu và giữ người bị nạn ổn định tại chỗ', 'Lái xe đón và giữ liên lạc với trạm đèo'], note: 'Người sơ cứu không rời nạn nhân; người lái báo vị trí liên tục.' }, 420, { victimHealthDecayPerSec: 0.12 }],
  ['Suối dâng cao', 'flood-delivery', 'Suối An Bình dâng sau mưa, mang bao cát chắn nước cho nhà ven suối', 'bao cát chắn nước', 'mưa', 'duo-recommended', 540, { sandbags: 6 }],
  ['Cá vào bờ', 'fishing-timing', 'Đàn cá vào gần bờ lúc sáng sớm, câu nhanh trước khi cá tản', 'đàn cá vào bờ', 'bình minh', 'versus', 300, { targetCount: 4 }],
  ['Hội chợ việc làm', 'job-shift', 'Phụ ban tổ chức hướng dẫn người tìm việc tới đúng gian hàng', 'hội chợ việc làm', 'sáng', 'duo-recommended', 600, { booths: 4 }],
  ['Trồng cây', 'coop-build', 'Trồng hàng cây mới ven biển, đào hố, đặt cây, tưới nước đúng thứ tự', 'hàng cây ven biển', 'sáng', 'duo-recommended', 540, { trees: 6 }],
  ['Sơn lại tường hẻm', 'coop-build', 'Sơn bức tường hẻm theo mẫu tranh, hai người sơn hai nửa khớp màu ở giữa', 'bức tường hẻm', 'mọi lúc', { mode: 'asymmetric', roles: ['Sơn nửa trái bức tường theo mẫu', 'Sơn nửa phải, khớp màu ở đường giữa'], note: 'Hai nửa phải khớp màu và nét ở giữa tường.' }, 540, { muralHalves: 2 }],
  ['Đêm nhạc mộc', 'rhythm', 'Quán cà phê tổ chức đêm nhạc mộc, đệm nhịp cùng nghệ sĩ', 'đêm nhạc mộc', 'đêm', 'duo-recommended', 360, { notes: 24 }],
  ['Bóng đá bãi biển', 'football-1v1', 'Đá bóng bãi biển 1v1, cát lún làm bóng đi chậm hơn', 'trận bóng bãi biển', 'mọi lúc', 'versus', 360, { surface: 'cat', targetGoals: 5 }],
  ['Cầu lông công viên', 'badminton-rally', 'Đánh cầu lông ở công viên, gió nhẹ làm cầu lệch hướng', 'trận cầu lông', 'mọi lúc', 'versus', 360, { wind: true, targetPoints: 10 }],
  ['Săn kho báu nhỏ', 'treasure-hunt', 'Bản đồ kho báu của bọn trẻ trong phố, lần theo 3 dấu phấn', 'kho báu của bọn trẻ', 'mọi lúc', 'duo-recommended', 600, { clues: 3 }],
  ['Đoán địa điểm qua ảnh', 'photo-guess', 'Xem ảnh cũ, đoán đúng địa điểm hiện tại rồi tới đó chụp lại cùng góc', 'địa điểm trong ảnh cũ', 'mọi lúc', 'versus', 600, { rounds: 3 }],
  ['Giao hàng khẩn', 'carry-timed', 'Thuốc cần giao gấp cho trạm y tế, đường tắt qua hẻm nhanh hơn', 'gói thuốc khẩn', 'mọi lúc', 'solo-ok', 240, { fragility: 0.6, shortcutBonus: true }],
  ['Đỗ xe thử thách', 'parking-precision', 'Ô đỗ hẹp giữa hai xe, đỗ gọn trong ít lần tiến lùi nhất', 'ô đỗ hẹp', 'mọi lúc', 'versus', 180, { maxManeuvers: 3 }],
  ['Hành trình khám phá', 'coop-journey', 'Hai người đi bộ khám phá tuyến ven sông, chụp 3 điểm mốc', 'tuyến ven sông', 'mọi lúc', 'duo-recommended', 600, { landmarks: 3 }],
  ['Bình minh đặc biệt', 'photo-frame', 'Bình minh hiếm khi mặt trời mọc thẳng sau tháp, chụp đúng khoảnh khắc', 'bình minh sau tháp', 'bình minh', 'solo-ok', 300, { goldenWindowSec: 60, minCompositionScore: 0.65 }],
];

// Công thức tọa độ đặt event-17/47 giữa kênh An Bình; dời về biển chỉ đường
// ven đường (-218,172 trong city.ts) và đường dẫn lên cầu nhỏ (-220,166).
// Các event gắn với địa điểm cụ thể cũng phải neo đúng nơi của chúng, không
// theo vòng district của công thức: thuyền/câu cá ở bến-cầu tàu, cứu hộ đèo
// trên đèo, bóng đá/dọn rác ở bãi biển Vịnh Lam, học sinh/chợ đêm/chụp cưới
// ở khu dân cư-chợ (công thức từng đặt chúng trên đèo/Phố Cũ sai ngữ cảnh).
const EVENT_ANCHOR_OVERRIDE: Record<number, [number, number]> = {
  9: [-190, 205], 12: [238, 176], 17: [-218, 174], 21: [-185, 48],
  23: [218, 150], 33: [92, 58], 35: [28, -242],
  // Vòng 56: học sinh qua ngã tư từng neo trùng điểm khách sạn
  // của event-2 (34,12); ngã tư thật là nút ba tuyến (0,12) nơi
  // đường chính gặp nhánh lên cảng/đèo.
  27: [0, 12],
  37: [238, 176], 42: [218, 168], 47: [-220, 166],
  8: [-185, 82], 18: [205, 82], 20: [92, 58],
  // Objective tự nêu địa điểm mà công thức đặt sai khu: thi ảnh/biểu diễn
  // đường phố, sao băng trên tháp, diều/cây ven biển, mèo của chị Lan và
  // thi nấu với đầu bếp chợ (Phố Cũ), ngư dân/vườn/suối An Bình, đèn lồng
  // và tường hẻm, kho báu trong phố, thuốc giao trạm y tế (điểm giao cũ
  // ở cảng cộng offset runtime rơi xuống biển phía đông).
  3: [14, 28], 5: [0, 30], 10: [34, 12], 11: [92, 58],
  16: [92, 58], 22: [218, 150], 25: [-185, 48], 29: [-190, 205],
  30: [-248, 150], 31: [-185, 66], 32: [-185, 48], 36: [-225, 185],
  39: [218, 168], 40: [-198, 66], 41: [92, 58], 44: [-185, 48],
  // Vòng 50: neo còn sót lệch khu/trong collider — khách lạc dẫn
  // về khách sạn gần tháp mà neo ven biển (196,122), hội chợ việc
  // làm neo bãi biển, phụ bếp quán cô Ba neo cách quán ~29m; xe
  // chết máy/lễ hội phố neo trong nhà (chặng hold/timing tâm
  // trong collider, đất trống xa hơn bán kính chặng = kẹt thật);
  // sao băng/gói thuốc neo tâm bồn đài phun nước (0,24).
  0: [-204, 22], 2: [34, 12], 6: [-208, 52], 14: [0, 34],
  19: [6, 34], 38: [34, 12], 46: [0, 36],
  // Vòng 53: ba event công thức còn sót lệch khu objective nêu —
  // chợ phiên neo quảng trường (13,29) thay chợ Vĩnh An, cầu
  // vồng trên vịnh neo trong phố (15,17) thay bãi biển Vịnh Lam,
  // tuyến ven sông neo hẻm Phố Cũ (-199,31) thay kênh/bến An
  // Bình. Mọi chặng khô/ngoài collider ở điểm neo mới.
  7: [-185, 58], 13: [218, 168], 48: [-225, 185],
};

// Vòng 56 (residual r54a): chặng rescue/escort của event từng là
// offset công thức quanh neo (-16/+10, +18/+12, +32/+22) nên
// escort event-0 (-220,32) và event-28 (229,-100) tâm trong
// collider, event-2/27 dùng chung bộ chặng kết thúc (66,34) xa
// khách sạn/ngã tư objective nêu, event-35 bắt đầu ở trạm đèo
// rồi dẫn đi nơi khác, thuyền event-9 bị "kéo" lên bờ tây thay
// vì ra nước sâu trước bến. Khai điểm tuyệt đối + nhãn đúng nơi
// cho cả 6 event họ này (mọi điểm khô/ngoài collider, kiểm chứng
// registry thật ở tests/content-life-r56); hướng đi theo runtime
// cũ ở nơi runtime đúng objective (khách lạc (60,30)->khách sạn
// (34,12), người phượt (54,-224)->trạm đèo (28,-242)).
// Runtime Game vòng sau cần đọc các điểm này thay offset chung:
// escort/rescue-escort from=chặng đầu, to=chặng cuối (event-27
// hiện spawn (26,30)->(0,12) không qua ngã tư); tow-rescue điểm
// cuối = chặng escort (event-0 hiện (-186,32) giữa đường,
// event-28 hiện (263,-100) trong collider); boat-rescue thêm
// chặng cuối ở điểm kéo thuyền (-182,207) sau seq ở neo.
const EVENT_STAGE_OVERRIDE: Record<number,
  Record<number, { x: number; z: number; label: string; radius?: number }>> = {
  0: {
    0: { x: -204, z: 22, label: 'Tới chỗ chiếc xe chết máy giữa đường Phố Cũ' },
    1: { x: -202, z: 24, label: 'Câu bình đúng cực, hoặc chèn bánh chuẩn bị đẩy xe' },
    2: { x: -186, z: 42, label: 'Đẩy xe vào lề an toàn phía chợ Vĩnh An, tránh dòng xe qua lại' },
  },
  2: {
    0: { x: 60, z: 30, label: 'Gặp khách du lịch lạc bên đường, hỏi khách sạn họ ở' },
    1: { x: 47, z: 21, label: 'Dẫn khách về phía tháp Ánh Dương, giữ khoảng cách không để lạc nhau' },
    2: { x: 34, z: 12, label: 'Đưa khách tới sảnh khách sạn gần tháp, xác nhận đã an toàn' },
  },
  9: {
    0: { x: -190, z: 205, label: 'Tới bến An Bình, chỗ thuyền cá mắc cạn gần bờ' },
    1: { x: -188, z: 207, label: 'Buộc dây kéo, kiểm tra đáy thuyền trước khi kéo' },
    2: { x: -182, z: 207, radius: 5,
      label: 'Kéo thuyền ra vùng nước sâu trước bến, thả neo khi thuyền nổi hẳn' },
  },
  27: {
    0: { x: -20, z: 28, label: 'Tập hợp nhóm học sinh ở vỉa hè phía quảng trường, chờ đèn xanh' },
    1: { x: 0, z: 12, label: 'Dẫn học sinh qua ngã tư đông xe, giữ hàng không để ai tụt lại' },
    2: { x: 16, z: 2, label: 'Đưa cả nhóm sang vỉa hè bên kia ngã tư, điểm danh đủ 6 em' },
  },
  28: {
    0: { x: 245, z: -110, label: 'Tới xe buýt hỏng giữa làn đường cảng' },
    1: { x: 247, z: -108, label: 'Ổn định hành khách, mở cửa và kiểm tra an toàn trước khi chuyển xe' },
    2: { x: 229, z: -110, label: 'Đưa hành khách sang xe thay thế đỗ cùng làn đường cảng' },
  },
  35: {
    0: { x: 54, z: -224, label: 'Tới chỗ người phượt ngã xe trên đèo, kiểm tra chấn thương' },
    1: { x: 52, z: -222, label: 'Sơ cứu tại chỗ, giữ người bị nạn ổn định chờ xe đón' },
    2: { x: 28, z: -242, label: 'Đưa người bị nạn về trạm đèo, đi chậm theo sức họ' },
  },
};

export const WORLD_EVENTS: WorldEventDef[] = EVENT_ROWS.map(
  ([title, mechanic, objective, noun, condition, coop, limitSec, params], i) => {
    const id = 'event-' + i;
    const [x, z] = EVENT_ANCHOR_OVERRIDE[i] ?? [
      [-185, 0, 205, -35, 225, -225][i % 6] + ((i * 41) % 61) - 30,
      [35, 12, 95, -225, -85, 185][i % 6] + ((i * 59) % 61) - 30];
    const reward = 220 + (i % 7) * 55;
    const stageInputs = eventStages(mechanic, noun, params);
    for (const [idx, target] of Object.entries(EVENT_STAGE_OVERRIDE[i] ?? {})) {
      const st = stageInputs[Number(idx)];
      if (st) {
        st[1] = target.label; st[2] = target.x - x; st[3] = target.z - z;
        if (target.radius !== undefined) st[4] = { ...st[4], radius: target.radius };
      }
    }
    return {
      id, title, objective, x, z, reward, condition, cooldown: 180 + i * 7,
      play: playOf(id, mechanic, x, z, reward, stageInputs, {
        difficulty: (i % 3 + 2) as 2 | 3 | 4, limitSec,
        parSec: limitSec ? Math.round(limitSec * 0.75) : 420,
        coop, params: { ...params, noun }, xp: 40, repeatPct: 50, checkpointStage: 0,
      }),
    };
  });

/** Một lần sự kiện đã xảy ra. Chuỗi trần = không rõ thời điểm: coi như vừa
 *  xảy ra (chưa hết cooldown) thay vì đoán là đã hết. Runtime truyền `at`
 *  (giây) + `nowSec` để cooldown hết hạn thật theo thời gian. */
export type EventHistoryEntry = string | { id: string; at: number };

export function pickWorldEvent(seed: number, history: EventHistoryEntry[], weather: string,
  time: number, nowSec: number = Date.now() / 1000) {
  // NaN nowSec made every cooldown comparison false (history events
  // locked out, bare-string entries read as long-expired).
  if (!Number.isFinite(nowSec)) nowSec = Date.now() / 1000;
  const lastAt = new Map<string, number>();
  const entries = (Array.isArray(history) ? history : [])
    .filter(entry => typeof entry === 'string'
      || (!!entry && typeof entry === 'object' && typeof entry.id === 'string'));
  for (const entry of entries) {
    const id = typeof entry === 'string' ? entry : entry.id;
    // Stamp NaN là bản ghi hỏng: bỏ qua thay vì khóa event vĩnh viễn.
    // Trùng id trong history thì giữ mốc mới nhất, không để bản ghi cũ
    // ghi đè làm cooldown hết sớm.
    const raw = typeof entry === 'string' ? nowSec : entry.at;
    const at = Number.isFinite(raw) ? raw : -Infinity;
    lastAt.set(id, Math.max(lastAt.get(id) ?? -Infinity, at));
  }
  const recent = entries.slice(-8).map(entry => typeof entry === 'string' ? entry : entry.id);
  // Hour outside 0..24 (clock drift/corrupt state) matched night at
  // both 24.5 and -1; wrap to a real hour, NaN stays conditionless.
  const hour = Number.isFinite(time) ? ((time % 24) + 24) % 24 : NaN;
  const w = (typeof weather === 'string' ? weather : '').toLowerCase();
  const raining = w.includes('mưa') || w.includes('bão'); // bão cũng là mưa
  // Cửa sổ điều kiện phải chứa trọn par theo đồng hồ thế giới
  // (0,006 giờ game/giây thật, mirror WORLD_HOURS_PER_SECOND): par
  // 450s là 2,7 giờ game, nên event 'sáng' bắt đầu 10:59 sẽ xong
  // giữa trưa và chợ đêm bắt đầu 04:59 sẽ xong lúc bình minh.
  // 'bình minh' là preset dawn 5–8h của environment; 'sáng' xong
  // trước 11h; 'đêm' xong trước 05h hôm sau. Mưa không có mốc hết
  // cố định (rotation ngẫu nhiên) nên không kẹp theo giờ.
  const conditionFits = (e: WorldEventDef) => {
    const parHours = e.play.timer.parSec * 0.006;
    switch (e.condition) {
      case 'mọi lúc': return true;
      case 'mưa': return raining;
      case 'bình minh': return hour >= 5 && hour + parHours <= 8;
      case 'sáng': return hour >= 5 && hour + parHours <= 11;
      case 'đêm': return (hour > 18 && hour + parHours <= 29)
        || (hour < 5 && hour + parHours <= 5);
    }
  };
  // Stamp ở tương lai xa hơn một cooldown là lệch đồng hồ/hỏng: coi như
  // đã hết hạn, nếu không mỗi lần gọi lại kẹp về hiện tại và khóa mãi.
  const eligible = WORLD_EVENTS.filter(e => !recent.includes(e.id) &&
    (lastAt.get(e.id) === undefined || nowSec - lastAt.get(e.id)! >= e.cooldown ||
      lastAt.get(e.id)! - nowSec > e.cooldown) &&
    conditionFits(e));
  if (!eligible.length) return null;
  // Xoay lựa chọn theo nhịp retry 45 giây của runtime: seed chỉ tiến khi
  // một event thật sự bắt đầu, nên event được chọn mà ở quá xa người chơi
  // sẽ bị chọn lại y hệt ở mọi lần retry và chặn mọi event khác trong khu
  // vực. Trong cùng cửa sổ 45 giây kết quả vẫn deterministic theo seed.
  const bucket = Math.floor(nowSec / 45);
  let h = (seed ^ Math.imul(bucket, 2654435761)) >>> 0;
  h = Math.imul(h ^ h >>> 15, 2246822519); h ^= h >>> 13;
  return eligible[(h >>> 0) % eligible.length];
}

// ---- 20 hoạt động đôi ---------------------------------------------------

export type MinigameDef = {
  id: string; name: string; x: number; z: number; reward: number;
  rules: string; play: PlayDef;
};

type ActivityRow = [name: string, mechanic: MechanicType, rules: string, coop: CoopInput,
  limitSec: number | null, params: Record<string, number | string | boolean>, stages: StageInput[]];

const ACTIVITY_ROWS: ActivityRow[] = [
  ['Trốn tìm thành phố', 'hide-seek',
    'Người trốn có 30 giây chuẩn bị; người tìm không nhận vị trí người trốn từ máy chủ, chỉ thấy khi tới gần. Bắt được trong 120 giây tìm thì người tìm thắng, hết giờ người trốn thắng. Xong đổi vai. Chơi một mình: tìm 3 NPC quanh quảng trường, mốc điểm 180 giây, quá mốc vẫn tìm tiếp.',
    'versus', 270, { prepSec: 30, seekSec: 120, hiderPositionHidden: true },
    [['wait', 'Người trốn tản ra tìm chỗ nấp, người tìm đứng yên ở đài phun nước', 0, 0, { holdSec: 30 }],
     ['search', 'Người tìm lần theo tiếng động và dấu vết trong bán kính quy định (một mình: tìm 3 NPC)', 20, 14, { radius: 30 }],
     ['interact', 'Chạm được người trốn là thắng; hết giờ thì đổi vai', 0, 0, { radius: 3 }]]],
  ['Đuổi bắt kẻ trộm', 'chase',
    'Kẻ trộm chạy trốn quanh khu vực; chạy bộ đuổi theo và chạm vào để bắt. Hắn chạy càng lâu càng mệt, đừng để mất dấu sau góc phố.',
    'versus', 300, { catchDistanceM: 5, catchHoldSec: 3, arenaRadiusM: 220 },
    [['wait', 'Kẻ trộm xuất phát trước, người đuổi đứng yên ở điểm hẹn', 0, 0, { holdSec: 5, radius: 7 }],
     ['search', 'Chạy bộ đuổi theo kẻ trộm quanh khu vực, đừng để mất dấu sau góc phố', 30, 20, { radius: 12 }],
     ['hold', 'Chạm vào kẻ trộm và giữ khoảng cách bắt trong 3 giây liên tục', 0, 0, { holdSec: 3, radius: 5 }]]],
  ['Đua checkpoint', 'checkpoint-race',
    'Đua qua 5 cổng ven biển theo thứ tự rồi vòng về điểm xuất phát, về đích trước đối thủ Vy; bỏ sót cổng phải quay lại.',
    'versus', 300, { checkpoints: 5, collisionTimePenaltySec: 5 },
    [['drive-through', 'Xuất phát cùng lúc khi đèn xanh', 0, 0, { radius: 8 }],
     ['drive-through', 'Qua 5 cổng ven biển theo thứ tự', 16, -40, { count: 5, radius: 10 }],
     ['reach', 'Về đích ở bãi đỗ cầu tàu', -12, -62, { radius: 8 }]]],
  ['Đua đèo', 'mountain-drive',
    'Đua qua 5 cổng trên đèo Hải Vân, về đích trước Vy; cua gắt nên giữ xe nguyên vẹn để ăn điểm cao.',
    'versus', 360, { hairpins: 5, fogSpeedLimitKmh: 40, cleanRunBonus: true },
    [['drive-through', 'Vào chân đèo, qua 5 cua tay áo', 28, -40, { count: 5, radius: 10 }],
     ['drive-through', 'Đoạn sương mù giữ tốc độ dưới giới hạn', 14, -14, { radius: 10 }],
     ['park', 'Đỗ gọn ở bãi ngắm cảnh trên đỉnh', 0, 0, { radius: 4 }]]],
  ['Drift', 'drift-score',
    'Drift qua các cổng quanh bãi đỗ: giữ Space + đánh lái ở tốc độ cao; chuỗi drift liên tục càng dài điểm càng cao, chạm chướng ngại hoặc lái thẳng quá 4 giây là đứt chuỗi.',
    'versus', 180, { comboWindowSec: 4, minDriftAngleDeg: 25, gates: 4 },
    [['score', 'Drift qua 4 cổng điểm quanh bãi đỗ', 0, 0, { count: 4, radius: 14 }],
     ['score', 'Vòng cuối nhân đôi điểm nếu combo chưa đứt', 6, 6, { radius: 12 }]]],
  ['Đỗ xe', 'parking-precision',
    'Đỗ xe vào ô hẹp giữa hai xe khác; tính điểm theo độ thẳng, khoảng cách hai bên và số lần tiến lùi.',
    'versus', 180, { maxManeuvers: 4, alignmentScored: true },
    [['reach', 'Lấy xe ở đầu bãi đỗ', -12, 0, { radius: 5 }],
     ['park', 'Đỗ vào ô hẹp, không chạm vạch và xe bên cạnh', 0, 0, { radius: 3 }]]],
  ['Parkour', 'parkour',
    'Chạy qua các cổng hẻm Phố Cũ và nhảy qua từng cổng bằng Space; chạy bộ qua cổng không tính.',
    'versus', 300, { checkpoints: 5, jumpGate: true },
    [['reach', 'Xuất phát ở đầu hẻm Phố Cũ', 0, 0, { radius: 4 }],
     ['reach', 'Nhảy qua 5 cổng hẻm bằng Space', 18, 12, { count: 5, radius: 4 }],
     ['reach', 'Về đích ở phía chợ', 34, 22, { radius: 5 }]]],
  ['Câu cá', 'fishing-timing',
    'Câu 3 con cá ở cầu tàu; giật cần đúng lúc phao chìm rồi giữ lực căng trong vùng xanh. Cá hiếm nhân đôi điểm, cá thoát 3 lần là thua.',
    'versus', 300, { rareFishDouble: true, biteWindowSec: 1.2, targetCount: 3 },
    [['interact', 'Chọn mồi và quăng câu', 0, 0, { radius: 5 }],
     ['timing', 'Giật cần đúng nhịp phao chìm, câu đủ 3 con', 2, 4, { windowSec: 1.2, count: 3 }]]],
  ['Bóng rổ', 'basketball-shots',
    '5 lượt ném rổ: mỗi lượt bấm E canh lực rồi bấm E canh góc; vào rổ đẹp được điểm cao.',
    'versus', 240, { spots: 5, shots: 5, streakBonus: true },
    [['score', '5 lượt ném: canh lực rồi canh góc', 0, 0, { count: 5, radius: 10 }]]],
  ['Bóng đá 1v1', 'football-1v1',
    'Rê bóng qua 4 cọc trên sân rồi sút 3 lượt: mỗi lượt canh lực và góc bằng phím E.',
    'versus', 420, { targetGoals: 3, cones: 4, foulPenalty: true },
    [['reach', 'Rê bóng qua 4 cọc trên sân', 0, 0, { count: 4, radius: 14 }],
     ['score', 'Sút 3 lượt: canh lực và góc bằng phím E', 6, 6, { count: 3, radius: 14 }]]],
  ['Cầu lông', 'badminton-rally',
    'Đỡ cầu đúng nhịp trong vùng xanh để giữ chuỗi 10 nhịp liên tục; trượt là đứt chuỗi.',
    'versus', 420, { targetPoints: 10, windShifts: true },
    [['score', 'Giữ chuỗi đỡ cầu 10 nhịp', 0, 0, { count: 10, radius: 10 }]]],
  ['Săn kho báu', 'treasure-hunt',
    'Hai vai: một người hỏi NPC xin manh mối và đọc máy đo nóng/lạnh chỉ hướng, người kia đào khi đủ gần (giữ E) rồi mang kho báu về điểm hẹn. Chơi một mình vẫn qua được: tự làm cả hai vai lần lượt theo cùng các chặng đó.',
    { mode: 'asymmetric', roles: ['Hỏi NPC xin manh mối, đọc máy đo nóng/lạnh chỉ hướng', 'Đào kho báu khi đủ gần và mang về điểm hẹn'], note: 'Người chỉ hướng đọc máy đo nóng/lạnh, người còn lại đào và mang về; chơi một mình thì tự làm cả hai vai lần lượt, không bị khóa.' },
    600, { items: 1, hotColdHints: true },
    [['talk', 'Hỏi NPC quanh Phố Cũ xin manh mối', 0, 0, { radius: 9 }],
     ['search', 'Lần theo máy đo nóng/lạnh tới chỗ giấu kho báu', 14, -6, { count: 1, radius: 9 }],
     // Đào tại chỗ giấu (điểm search), không phải quay về điểm
     // hỏi NPC rồi đào/mang về cùng một chỗ như bản cũ.
     ['interact', 'Đào khi đủ gần (giữ E)', 14, -6, { holdSec: 6 }],
     ['return', 'Mang kho báu về điểm hẹn', 0, 0, { radius: 5 }]]],
  ['Đoán địa điểm qua ảnh', 'photo-guess',
    'Một góc ảnh bí ẩn ở Vịnh Lam: tới đúng nơi trong ảnh và chụp lại góc đó, càng đúng khung càng nhiều điểm.',
    'versus', 600, { rounds: 1, distanceScored: true },
    [['search', 'Xem ảnh và khoanh vùng đoán trên bản đồ', 0, 0, { radius: 8 }],
     ['photo', 'Tới góc ảnh bí ẩn ở Vịnh Lam, chụp lại cùng góc với ảnh mẫu', 20, 14, { count: 1, radius: 8 }]]],
  ['Thi chụp ảnh', 'photo-frame',
    'Chụp 2 góc đẹp nhất thành phố; điểm theo bố cục, ánh sáng, khoảng cách và đồng đội trong khung. Chủ thể bị che, lệch khung hoặc chụp lúc đang nhảy sẽ không tính.',
    'versus', 300, { judged: true, minCompositionScore: 0.6 },
    [['reach', 'Nhận chủ đề chụp ở quảng trường', 0, 0, { radius: 6 }],
     ['photo', 'Chụp 2 tấm ưng ý nhất trong thời gian quy định', 14, 10, { count: 2, windowSec: 300 }]]],
  ['Vượt chướng ngại vật', 'obstacle-course',
    'Chạy bộ qua 4 cổng chướng ngại trong Phố Cũ theo thứ tự, càng nhanh càng nhiều điểm.',
    'versus', 240, { obstacles: 4, touchPenaltySec: 3 },
    [['reach', 'Xuất phát ở cổng sân chợ', 0, 0, { radius: 4 }],
     ['reach', 'Qua 4 cổng chướng ngại theo thứ tự', 16, 10, { count: 4, radius: 4 }],
     ['reach', 'Về đích và bấm chuông', 30, 18, { radius: 4 }]]],
  ['Giao hàng đối kháng', 'delivery-versus',
    'Nhận hàng rồi giao tới 2 điểm theo thứ tự; hàng dễ vỡ nên lái êm, giao nhanh mà nguyên vẹn mới điểm cao.',
    'versus', 480, { stops: 2, damagePenaltyHeavy: true },
    [['pickup', 'Nhận 2 gói hàng cùng lúc ở điểm phát', 0, 0, { count: 2 }],
     ['deliver', 'Giao 2 đơn theo thứ tự, giữ hàng nguyên vẹn', 26, 18, { count: 2, radius: 10 }]]],
  ['Lái xe chính xác', 'precision-drive',
    'Lái qua 4 cổng trong phố mà không va chạm; xe càng nguyên vẹn điểm càng cao.',
    'versus', 300, { gates: 4, gatePenaltySec: 5 },
    [['drive-through', 'Vào tuyến phố, giữ tốc độ vừa phải', 0, 0, { radius: 6 }],
     ['drive-through', 'Lái qua 4 cổng trong phố mà không va chạm', 22, 14, { count: 4, radius: 5 }],
     ['park', 'Dừng đúng vạch đích', 38, 22, { radius: 3 }]]],
  ['Mê cung Phố Cũ', 'maze',
    'Luồn qua mê cung hẻm Phố Cũ: qua 5 cổng hẻm theo thứ tự để ra phía chợ.',
    { mode: 'asymmetric', roles: ['Người trong mê cung', 'Người ngoài giữ bản đồ chỉ đường'], note: 'Người trong mê cung không thấy bản đồ.' },
    600, { navigatorHasMap: true },
    [['reach', 'Vào đầu hẻm mê cung', 0, 0, { radius: 4 }],
     ['search', 'Đi theo chỉ dẫn, qua 4 ngã rẽ đúng', 12, 10, { count: 4, radius: 6 }],
     ['reach', 'Qua cổng hẻm cuối, ra khỏi mê cung ở phía chợ', 24, 20, { radius: 5 }]]],
  ['Tìm đồ vật', 'find-object',
    'Một món đồ bị giấu quanh chợ: lần theo máy đo nóng/lạnh, đào khi đủ gần (giữ E) rồi mang về điểm hẹn.',
    'versus', 420, { items: 1, hotColdHints: true },
    [['search', 'Tìm món đồ bị giấu theo gợi ý nóng/lạnh, đào khi đủ gần (giữ E)', 16, 12, { count: 1, radius: 16 }],
     ['return', 'Mang món đồ về điểm hẹn', 0, 0, { radius: 5 }]]],
  ['Hành trình khám phá phối hợp', 'coop-journey',
    'Kích hoạt hai bệ ở hai đầu quảng trường (một mình: khóa bệ đầu rồi chạy sang bệ kia trước khi hết khóa), sau đó cùng về đích ở phố đi bộ.',
    { mode: 'asymmetric', roles: ['Kích hoạt bệ phía tây quảng trường', 'Kích hoạt bệ phía đông quảng trường'], note: 'Hai người đứng hai bệ cùng lúc; chơi một mình thì khóa bệ đầu rồi chạy sang bệ kia trước khi hết khóa.' },
    720, { pads: 2, checkpoints: 2, latchSec: 16 },
    // Neo ở quảng trường, đích ở phố đi bộ như rules/runtime —
    // bản cũ neo ngay phố đi bộ rồi bắt về đích ở (-30,22).
    [['sync-hold', 'Kích hoạt hai bệ ở hai đầu quảng trường', 0, -6, { count: 2, holdSec: 3, radius: 6 }],
     ['reach', 'Cùng về đích ở phố đi bộ qua 2 mốc', 92, 22, { count: 2, radius: 9 }]]],
];

// Vòng 50: cầu lông ở công viên (25,18) thay tâm bồn đài phun
// nước (0,24); thi chụp ảnh nhận chủ đề ở mép nam quảng trường
// (0,36, chặng reach r6 từng kẹt trong bồn); hành trình phối hợp
// neo quảng trường (0,36) như rules, không neo ở đích phố đi bộ.
const ACTIVITY_X = [0, 95, 218, -8, 34, 24, -185, 238, 62, 78, 25, -205, 218, 0, -185, 14, 24, -198, -185, 0];
const ACTIVITY_Z = [30, 38, 145, -262, -20, 48, 82, 176, 58, 58, 18, 30, 168, 36, 66, 28, 48, 66, 48, 36];

export const MINIGAMES: MinigameDef[] = ACTIVITY_ROWS.map(
  ([name, mechanic, rules, coop, limitSec, params, stages], i) => {
    const id = 'mini-' + i;
    const x = ACTIVITY_X[i]; const z = ACTIVITY_Z[i];
    const reward = 300 + i * 35;
    return {
      id, name, x, z, reward, rules,
      play: playOf(id, mechanic, x, z, reward, stages, {
        difficulty: (i % 3 + 2) as 2 | 3 | 4, limitSec,
        parSec: limitSec ? Math.round(limitSec * 0.75) : 420,
        // repeatPct 40 như việc phụ/nghề: 60 cũ chỉ bị trần par kẹp
        // ở minigame ngắn, minigame par dài giữ nguyên 60 nên chơi
        // lại trả 48% tổng first-clear (mini-11/12/19), lệch hẳn
        // mặt bằng 32% của job/side và 40% của event.
        coop, params, xp: 45, repeatPct: 40, combo: mechanic === 'drift-score' || mechanic === 'rhythm',
      }),
    };
  });

// Chống farm: việc phụ/hoạt động lặp lại có cooldown nhận thưởng thật
// (Game.startJob/startMinigame kiểm tra records.lastAt theo các số này),
// và repeatPct bị chặn trần theo thời lượng chuẩn: món lặp lời nhất cũng
// không quá ~4.200 xu/giờ lý thuyết (nhà trả tiền đầu tiên 18.000 xu),
// nên mua nhà bằng chơi nội dung mới vẫn nhanh hơn farm một món ngắn.
// Game.finishRun trả đúng repeatPct này khi chơi lại (không tự nhân 60%).
SIDE_MISSIONS.forEach(m => { m.play.reward.cooldownSec = 600; });
MINIGAMES.forEach(m => { m.play.reward.cooldownSec = 300; });
// Event cũng lặp lại được: cooldown nhận thưởng phải nằm ngay trong
// reward def (bằng cooldown chọn event), không chỉ ở trường ngoài.
WORLD_EVENTS.forEach(m => { m.play.reward.cooldownSec = m.cooldown; });
// Job là mục lục nghề nhưng play def vẫn khai repeatPct: cùng cooldown và
// trần farm như việc phụ, tránh một đường nhận thưởng lặp không giới hạn
// trùng nội dung tier 1.
JOBS.forEach(m => { m.play.reward.cooldownSec = 600; });
const REPEAT_FARM_CAP_PER_HOUR = 4200;
// Việc nghề còn nhân hai bonus chồng nhau ở Game.finishRun: oldTown
// rebuild +10% (consequence c6m4 khai ở trên) và cấp nghề +2%/cấp,
// trần +10% (vòng 42A). Trần par 4.200 chưa tính bonus cho farm xoay
// tier nghề ~4.185/h ở par, chồng 1,21 thành ~5.064/h — qua cả mốc
// 4.480 vòng 39 từng bắt. Cooldown 600s từng món không cứu được vì
// xoay tier khác nhau trong lúc chờ. Nên trần repeat của nghề là
// 4.200/1,21: farm nghề tối đa vẫn đúng 4.200/h khi đủ cả hai bonus,
// thưởng lần đầu vẫn hưởng trọn bonus. Event/minigame không có hai
// bonus này, giữ trần 4.200.
const JOB_REPEAT_BONUS_STACK = 1.1 * 1.1;
for (const m of [...JOBS, ...SIDE_MISSIONS]) {
  const capPct = Math.floor(REPEAT_FARM_CAP_PER_HOUR / JOB_REPEAT_BONUS_STACK
    * m.play.timer.parSec / (36 * m.reward));
  m.play.reward.repeatPct = Math.max(5, Math.min(m.play.reward.repeatPct, capPct));
}
for (const m of [...WORLD_EVENTS, ...MINIGAMES]) {
  const capPct = Math.floor(REPEAT_FARM_CAP_PER_HOUR * m.play.timer.parSec / (36 * m.reward));
  m.play.reward.repeatPct = Math.max(5, Math.min(m.play.reward.repeatPct, capPct));
}

// ---- Nhà ở (vòng D) -------------------------------------------------------
// x/z là điểm cửa nhà trong thế giới (sát mặt tiền công trình sẵn có;
// nhiệm vụ campaign dùng target riêng nên không vỡ). Nội thất là instance riêng phía trên điểm cửa (cùng x/z, khác độ
// cao theo chủ nhà) nên hai người vào cùng một nhà vẫn thấy nhau qua snapshot
// vị trí hiện có, còn nhà của hai chủ khác nhau không chồng decor.
// Kinh tế: mua đứt hoặc thuê 7 ngày thật; nội thất mua một lần, bán lại 40%
// (không farm được), nhà ở không cho XP/tiền.

export type HomeDef = {
  id: string; name: string; price: number; rent: number; level: number;
  x: number; z: number; district: string; desc: string;
  w: number; d: number; slots: number; style: string;
  levelReq: number; furnitureSlots: number;
  palette: { wall: string; wallLow: string; floor: string; accent: string; door: string; trim: string };
};
export const RENT_DAYS = 7;
const HOME_ROWS: Omit<HomeDef, 'levelReq' | 'furnitureSlots'>[] = [
  { id: 'phong-tro', name: 'Phòng thuê nhỏ', price: 0, rent: 0, level: 1, x: -22, z: 56,
    district: 'Trung Tâm Ánh Dương', desc: 'Phòng nhỏ trên quán cà phê của cô Ba, nắng sớm và mùi bánh mới nướng.',
    w: 8, d: 7, slots: 14, style: 'studio',
    palette: { wall: '#e6dcc8', wallLow: '#b7a582', floor: '#8a6a4e', accent: '#4d6b62', door: '#5d4630', trim: '#c2a06d' } },
  { id: 'can-ho', name: 'Căn hộ Ánh Dương', price: 18000, rent: 1800, level: 2, x: 34, z: -20,
    district: 'Trung Tâm Ánh Dương', desc: 'Căn hộ cạnh tháp Ánh Dương, cửa kính lớn nhìn xuống quảng trường.',
    w: 11, d: 9, slots: 22, style: 'apartment',
    palette: { wall: '#dfe3e0', wallLow: '#9db3ad', floor: '#6e5138', accent: '#315d7d', door: '#2d3438', trim: '#b98f56' } },
  { id: 'nha-pho', name: 'Nhà phố Vĩnh An', price: 34000, rent: 3400, level: 3, x: -205, z: 26,
    district: 'Phố Cũ Vĩnh An', desc: 'Nhà ống phố cũ cạnh nhà cổ, tường gạch, đèn lồng và tiếng chợ buổi sáng.',
    w: 10, d: 11, slots: 26, style: 'oldtown',
    palette: { wall: '#e8d9bd', wallLow: '#a87a62', floor: '#7a5638', accent: '#8a4632', door: '#6b3428', trim: '#d3b26a' } },
  { id: 'nha-vuon', name: 'Nhà vườn An Bình', price: 46000, rent: 4600, level: 4, x: -238, z: 158,
    district: 'Ngoại Ô An Bình', desc: 'Nhà vườn giữa đồng lúa và kênh nhỏ, hiên rộng để hai đứa uống trà chiều.',
    w: 12, d: 10, slots: 30, style: 'garden',
    palette: { wall: '#f0e8d2', wallLow: '#7d9a5e', floor: '#8a6a4e', accent: '#4d6b45', door: '#4a5d3a', trim: '#b98f56' } },
  // 58.000 (không phải 68.000): cùng diện tích 120m² và 30 slot với
  // nhà vườn 46.000, giá cũ cho 567 xu/m² — đắt hơn cả biệt thự
  // 544 xu/m² (180m²/40 slot) và 2.267 xu/slot sát biệt thự 2.450,
  // tức trả gần giá biệt thự cho nhà không hơn nhà vườn chút chức
  // năng nào. 58.000 = 483 xu/m², 1.933 xu/slot: phụ phí vị trí
  // biển +26% so với nhà vườn, đơn điệu giữa nhà vườn và biệt thự.
  { id: 'nha-bien', name: 'Nhà ven biển Vịnh Lam', price: 58000, rent: 5800, level: 5, x: 190, z: 102,
    district: 'Vịnh Lam', desc: 'Nhà gỗ trắng xanh cách bãi tắm vài bước, nghe sóng vỗ suốt đêm.',
    w: 12, d: 10, slots: 30, style: 'beach',
    palette: { wall: '#eef0e6', wallLow: '#7fa8a0', floor: '#a8895a', accent: '#2e6b7a', door: '#245b6b', trim: '#e8c98a' } },
  { id: 'biet-thu', name: 'Biệt thự hoàng hôn', price: 98000, rent: 9800, level: 6, x: 210, z: 145,
    district: 'Vịnh Lam', desc: 'Biệt thự cuối đường ven biển, phòng khách rộng đón trọn hoàng hôn Vịnh Lam.',
    w: 15, d: 12, slots: 40, style: 'villa',
    palette: { wall: '#ece5d8', wallLow: '#8a7a68', floor: '#5d4630', accent: '#7a4a3a', door: '#3e2c22', trim: '#c2a06d' } },
];


export type FurnitureDef = {
  id: string; name: string; price: number; level: number;
  w: number; d: number; cat: string; desc: string;
  levelReq: number; category: string; size: { w: number; d: number };
  colors: { name: string; hex: string }[]; wall?: boolean; flat?: boolean; solid?: boolean;
  /** Footprint centre offset along local +z (pc chair / piano stool
   *  sit in front of the body; centred footprint let them clip walls
   *  and the player walk through them). d covers body+seat. */
  oz?: number;
};
// Tên hiển thị giữ đúng 10 món cũ (save cũ lưu theo tên) + 6 món mới.
const FURNITURE_ROWS: Omit<FurnitureDef, 'levelReq' | 'category' | 'size'>[] = [
  { id: 'sofa', name: 'Sofa', price: 2400, level: 1, w: 2.3, d: 1.0, cat: 'Phòng khách', desc: 'Sofa ba chỗ vải bố, gối ôm tháo được.', solid: true,
    colors: [{ name: 'Xanh rêu', hex: '#4d6b62' }, { name: 'Đất nung', hex: '#a85a4c' }, { name: 'Cát', hex: '#c2b498' }] },
  { id: 'bed', name: 'Giường', price: 3200, level: 1, w: 1.7, d: 2.3, cat: 'Phòng ngủ', desc: 'Giường gỗ sồi, chăn gấp gọn và hai gối.', solid: true,
    colors: [{ name: 'Trắng kem', hex: '#e8e3d8' }, { name: 'Xanh biển', hex: '#315d7d' }, { name: 'Hồng phấn', hex: '#c9a0a8' }] },
  { id: 'table', name: 'Bàn', price: 1100, level: 1, w: 1.5, d: 0.9, cat: 'Phòng khách', desc: 'Bàn gỗ mặt dày, chân tiện tròn.', solid: true,
    colors: [{ name: 'Gỗ sáng', hex: '#a87a52' }, { name: 'Gỗ tối', hex: '#5d4630' }, { name: 'Trắng', hex: '#e6e2d8' }] },
  { id: 'chair', name: 'Ghế', price: 450, level: 1, w: 0.55, d: 0.55, cat: 'Phòng khách', desc: 'Ghế tựa cong, đệm ngồi êm.', solid: true,
    colors: [{ name: 'Vàng mù tạt', hex: '#d3b26a' }, { name: 'Xanh ngọc', hex: '#3a8ea5' }, { name: 'Đỏ gạch', hex: '#9a5a48' }] },
  { id: 'lamp', name: 'Đèn', price: 650, level: 1, w: 0.45, d: 0.45, cat: 'Trang trí', desc: 'Đèn cây chụp vải, sáng ấm buổi tối.', solid: true,
    colors: [{ name: 'Vải kem', hex: '#e8c98a' }, { name: 'Xanh lá', hex: '#5d7d5a' }, { name: 'Cam đào', hex: '#e0a878' }] },
  { id: 'painting', name: 'Tranh', price: 900, level: 2, w: 1.3, d: 0.12, cat: 'Trang trí', desc: 'Tranh phong cảnh Vịnh Dương, treo sát tường.', wall: true,
    colors: [{ name: 'Hoàng hôn', hex: '#d98a5a' }, { name: 'Biển xanh', hex: '#3a7a8c' }, { name: 'Đồng lúa', hex: '#8aa85e' }] },
  { id: 'plant', name: 'Cây cảnh', price: 550, level: 1, w: 0.6, d: 0.6, cat: 'Trang trí', desc: 'Chậu cây lá xanh, tưới ít vẫn sống khỏe.', solid: true,
    colors: [{ name: 'Chậu đất', hex: '#9a5a44' }, { name: 'Chậu trắng', hex: '#e6e2d8' }, { name: 'Chậu xanh', hex: '#3f5a4a' }] },
  { id: 'shelf', name: 'Kệ trưng bày', price: 1500, level: 2, w: 1.4, d: 0.45, cat: 'Lưu trữ', desc: 'Kệ ba tầng để sách, cúp và kỷ vật.', solid: true,
    colors: [{ name: 'Gỗ sáng', hex: '#a87a52' }, { name: 'Đen mờ', hex: '#2d3438' }, { name: 'Trắng', hex: '#e6e2d8' }] },
  { id: 'pc', name: 'Máy tính', price: 6500, level: 3, w: 1.5, d: 1.7, oz: 0.45, cat: 'Làm việc', desc: 'Bàn máy tính hai màn hình, ghế gaming và đèn LED.', solid: true,
    colors: [{ name: 'Đen LED', hex: '#2d3438' }, { name: 'Trắng LED', hex: '#e6e2d8' }, { name: 'Xanh LED', hex: '#26384f' }] },
  { id: 'wardrobe', name: 'Tủ quần áo', price: 2800, level: 2, w: 1.6, d: 0.65, cat: 'Phòng ngủ', desc: 'Tủ hai cánh có gương và ngăn kéo dưới.', solid: true,
    colors: [{ name: 'Gỗ sáng', hex: '#b98f68' }, { name: 'Gỗ tối', hex: '#5d4630' }, { name: 'Xanh xám', hex: '#5a6b72' }] },
  { id: 'rug', name: 'Thảm', price: 800, level: 1, w: 2.6, d: 1.8, cat: 'Trang trí', desc: 'Thảm dệt hoa văn, đặt dưới sofa/bàn được.', flat: true,
    colors: [{ name: 'Đỏ hoa văn', hex: '#8a4632' }, { name: 'Xanh hoa văn', hex: '#315d6b' }, { name: 'Kem hoa văn', hex: '#c2b498' }] },
  { id: 'tv', name: 'Tivi', price: 5200, level: 3, w: 1.7, d: 0.5, cat: 'Phòng khách', desc: 'Tivi màn hình lớn trên kệ thấp, loa soundbar.', solid: true,
    colors: [{ name: 'Kệ đen', hex: '#2d3438' }, { name: 'Kệ gỗ', hex: '#7a5638' }, { name: 'Kệ trắng', hex: '#e6e2d8' }] },
  { id: 'piano', name: 'Đàn piano', price: 12000, level: 5, w: 1.5, d: 2.1, oz: 0.35, cat: 'Trang trí', desc: 'Piano cơ bóng loáng kèm ghế đệm tròn.', solid: true,
    colors: [{ name: 'Đen bóng', hex: '#1c1e20' }, { name: 'Trắng bóng', hex: '#f0ece2' }, { name: 'Nâu bóng', hex: '#4a3226' }] },
  { id: 'aquarium', name: 'Bể cá', price: 4200, level: 4, w: 1.4, d: 0.55, cat: 'Trang trí', desc: 'Bể cá thủy sinh có đèn, san hô và cá bơi thật.', solid: true,
    colors: [{ name: 'Chân đen', hex: '#2d3438' }, { name: 'Chân gỗ', hex: '#7a5638' }, { name: 'Chân trắng', hex: '#e6e2d8' }] },
  { id: 'bookshelf', name: 'Tủ sách', price: 1900, level: 2, w: 1.2, d: 0.4, cat: 'Lưu trữ', desc: 'Tủ sách cao đầy truyện và sách nấu ăn.', solid: true,
    colors: [{ name: 'Gỗ sáng', hex: '#a87a52' }, { name: 'Gỗ tối', hex: '#5d4630' }, { name: 'Xanh rêu', hex: '#4d6b62' }] },
  { id: 'cushion', name: 'Ghế lười', price: 700, level: 1, w: 0.95, d: 0.95, cat: 'Phòng khách', desc: 'Ghế lười hạt xốp, ngồi xuống là không muốn dậy.', solid: true,
    colors: [{ name: 'Cam', hex: '#d98a5a' }, { name: 'Tím', hex: '#7a6284' }, { name: 'Xanh mint', hex: '#8fc0a8' }] },
];
// Catalog công khai xếp theo giá tăng dần; levelReq/furnitureSlots (nhà) và
// levelReq/category/size (nội thất) là trường bắt buộc, suy ra một lần từ
// level/slots/cat/w/d để UI, Game và test đọc cùng một quy ước.
export const HOMES: HomeDef[] = HOME_ROWS.map(h => ({ ...h, levelReq: h.level, furnitureSlots: h.slots }));
export const FURNITURE: FurnitureDef[] = FURNITURE_ROWS.map(f => ({
  ...f, levelReq: f.level, category: f.cat, size: { w: f.w, d: f.d },
}));

// ---- Tự kiểm tra dữ liệu --------------------------------------------------

export const CONTENT_STATS = {
  campaign: CAMPAIGN.length,
  chapters: new Set(CAMPAIGN.map(m => m.chapter)).size,
  jobs: JOBS.length,
  sideMissions: SIDE_MISSIONS.length,
  worldEvents: WORLD_EVENTS.length,
  activities: MINIGAMES.length,
};

/** Trả về danh sách lỗi dữ liệu; mảng rỗng nghĩa là nội dung nhất quán. */
export function validateContent(): string[] {
  const issues: string[] = [];
  const all: { id: string; reward: number; play: PlayDef }[] = [
    ...CAMPAIGN, ...JOBS, ...SIDE_MISSIONS, ...WORLD_EVENTS, ...MINIGAMES,
  ];
  const ids = new Set<string>(); const keys = new Set<string>();
  for (const item of all) {
    if (ids.has(item.id)) issues.push(`trùng id: ${item.id}`);
    ids.add(item.id);
    if (keys.has(item.play.reward.key)) issues.push(`trùng khóa thưởng: ${item.play.reward.key}`);
    keys.add(item.play.reward.key);
    if (item.play.reward.key !== `reward:${item.id}:first`) issues.push(`khóa thưởng sai quy ước: ${item.id}`);
    if (item.play.reward.money !== item.reward) issues.push(`thưởng lệch trường cũ: ${item.id}`);
    if (!Number.isInteger(item.reward) || item.reward <= 0) issues.push(`thưởng không dương: ${item.id}`);
    if (!(item.play.reward.xp > 0)) issues.push(`XP không dương: ${item.id}`);
    if (item.play.reward.firstClearBonus !== Math.round(item.reward * 0.25))
      issues.push(`thưởng lần đầu lệch 25%: ${item.id}`);
    if (item.play.reward.repeatPct < 0 || item.play.reward.repeatPct > 100)
      issues.push(`repeatPct ngoài 0..100: ${item.id}`);
    if (item.play.reward.claimOnce && item.play.reward.repeatPct !== 0)
      issues.push(`claimOnce mà chơi lại vẫn có thưởng: ${item.id}`);
    if (item.play.reward.repeatPct > 0 && !(item.play.reward.cooldownSec! > 0))
      issues.push(`thưởng lặp lại mà không có cooldown: ${item.id}`);
    if (item.play.timer.overtime === 'fail')
      issues.push(`hết giờ là thua (cấm timer-fail): ${item.id}`);
    if (item.play.coop.mode !== 'solo-ok' && item.play.coop.mode !== 'duo-recommended' &&
      !item.play.coop.note.toLowerCase().includes('một mình'))
      issues.push(`chế độ đôi thiếu đường chơi một mình: ${item.id}`);
    if (item.play.difficulty < 1 || item.play.difficulty > 5)
      issues.push(`độ khó ngoài 1..5: ${item.id}`);
    const grades = item.play.score.grades;
    if (grades.length !== 4 || !(grades[0].min > grades[1].min && grades[1].min > grades[2].min
      && grades[2].min > grades[3].min && grades[3].min === 0))
      issues.push(`thang hạng không giảm dần S>A>B>C=0: ${item.id}`);
    else {
      // Hạng phải đạt được theo chính scoreFor: S ở nửa par hoàn hảo,
      // A ở đúng par hoàn hảo — mốc cao hơn là hạng không bao giờ tới.
      if (grades[0].min > scoreFor(item.play, item.play.timer.parSec / 2, 1, 0))
        issues.push(`hạng S không đạt được: ${item.id}`);
      if (grades[1].min > scoreFor(item.play, item.play.timer.parSec, 1, 0))
        issues.push(`hạng A không đạt được: ${item.id}`);
    }
    if (item.play.fail.some(f => f.penaltyPct < 0 || f.penaltyPct > 100))
      issues.push(`phạt thua ngoài 0..100%: ${item.id}`);
    if (!item.play.stages.length) issues.push(`không có chặng: ${item.id}`);
    if (!item.play.fail.length) issues.push(`không có điều kiện thua: ${item.id}`);
    if (item.play.fail.some(f => !f.message.trim())) issues.push(`điều kiện thua thiếu thông báo: ${item.id}`);
    if (item.play.coop.mode === 'asymmetric' &&
      (!item.play.coop.roles || item.play.coop.roles.length !== 2 || item.play.coop.roles.some(r => !r.trim())))
      issues.push(`chế độ hai vai khác nhau thiếu 2 vai: ${item.id}`);
    if (item.play.coop.mode === 'duo-required' && !item.play.coop.bothAtTarget && !item.play.coop.syncWindowSec)
      issues.push(`chế độ bắt buộc hai người thiếu cổng ép 2 người: ${item.id}`);
    const stageIds = new Set(item.play.stages.map(s => s.id));
    if (stageIds.size !== item.play.stages.length) issues.push(`trùng id chặng: ${item.id}`);
    for (const s of item.play.stages) {
      if (!Number.isFinite(s.x) || !Number.isFinite(s.z)) issues.push(`tọa độ chặng lỗi: ${item.id}/${s.id}`);
      if (!s.label.trim()) issues.push(`chặng không nhãn: ${item.id}/${s.id}`);
      if (!(s.radius > 0)) issues.push(`bán kính chặng không dương: ${item.id}/${s.id}`);
      if (s.count !== undefined && (!Number.isInteger(s.count) || s.count < 1))
        issues.push(`số lượng chặng không hợp lệ: ${item.id}/${s.id}`);
      if (s.holdSec !== undefined && !(s.holdSec > 0)) issues.push(`holdSec không dương: ${item.id}/${s.id}`);
      if (s.windowSec !== undefined && !(s.windowSec > 0)) issues.push(`windowSec không dương: ${item.id}/${s.id}`);
    }
    if (!(item.play.timer.parSec > 0)) issues.push(`parSec không dương: ${item.id}`);
    if (item.play.timer.warnAtSec > item.play.timer.parSec)
      issues.push(`cảnh báo giờ muộn hơn mốc par: ${item.id}`);
    if (item.play.timer.limitSec !== null &&
      (item.play.timer.limitSec <= 0 || item.play.timer.limitSec < item.play.timer.parSec))
      issues.push(`giới hạn giờ không hợp lệ: ${item.id}`);
    if (item.play.timer.limitSec !== null && item.play.timer.warnAtSec >= item.play.timer.limitSec)
      issues.push(`cảnh báo giờ không trước giới hạn giờ: ${item.id}`);
    if (item.play.retry.checkpointStage < 0 ||
      item.play.retry.checkpointStage >= item.play.stages.length)
      issues.push(`checkpoint vượt số chặng: ${item.id}`);
    // Vòng 26: cửa sổ chụp trong params phải là windowSec của chặng
    // photo (side-photo-2 90 vs 110, event-13 100 vs 90, event-49
    // 60 vs 90 từng lệch), và festival khai activities thì phải có
    // đúng số chặng việc thật đó (event-6 từng thiếu dựng gian).
    const photoWindow = ['goldenWindowSec', 'rainbowWindowSec', 'photoWindowSec']
      .map(k => item.play.params[k]).find(v => typeof v === 'number') as number | undefined;
    if (photoWindow !== undefined &&
      item.play.stages.find(st => st.kind === 'photo')?.windowSec !== photoWindow)
      issues.push(`cửa sổ chụp lệch params: ${item.id}`);
    if (item.play.mechanicType === 'festival' &&
      typeof item.play.params.activities === 'number' &&
      item.play.stages.length !== item.play.params.activities)
      issues.push(`số chặng lễ hội lệch activities: ${item.id}`);
    // Vòng 33: farm khai rows thì nhãn chặng đầu phải nói rõ count
    // là số phần trên từng ấy luống (count 8 / 4 luống từng đọc
    // thành 8 luống), và tiền chơi lại không vượt ~40% tổng
    // first-clear (minigame par dài từng giữ repeatPct 60 = 48%).
    if (typeof item.play.params.rows === 'number' &&
      !item.play.stages[0].label.includes(`${item.play.params.rows} luống`))
      issues.push(`nhãn farm lệch số luống trong params: ${item.id}`);
    const firstTotal = item.reward + item.play.reward.firstClearBonus;
    if (item.reward * item.play.reward.repeatPct / 100 / firstTotal > 0.405)
      issues.push(`thưởng lặp vượt 40% first-clear: ${item.id}`);
  }
  // Vòng 42: trần farm lặp phải giữ cả khi bonus chồng nhau — par
  // thổi phồng (vòng 39: 4.480/h) hay bonus mới nhân vào repeat đều
  // phá trần mà không cổng nào bắt. Nghề nhân oldTown rebuild +10%
  // và cấp nghề trần +10% ở finishRun nên tính cả 1,21; event/
  // minigame không có hai bonus đó. Đo ở par (xoay món trong lúc
  // cooldown từng món), đúng mô hình vòng 13/39.
  for (const m of [...JOBS, ...SIDE_MISSIONS]) {
    const perHour = m.reward * m.play.reward.repeatPct / 100
      * JOB_REPEAT_BONUS_STACK * 3600 / m.play.timer.parSec;
    if (perHour > REPEAT_FARM_CAP_PER_HOUR + 1)
      issues.push(`farm lặp nghề vượt trần sau bonus: ${m.id} ${Math.round(perHour)}/h`);
  }
  for (const m of [...WORLD_EVENTS, ...MINIGAMES]) {
    const perHour = m.reward * m.play.reward.repeatPct / 100
      * 3600 / m.play.timer.parSec;
    if (perHour > REPEAT_FARM_CAP_PER_HOUR + 1)
      issues.push(`farm lặp vượt trần: ${m.id} ${Math.round(perHour)}/h`);
  }
  // Vòng 45: sàn repeat/h cho nội dung farm theo ý được (việc phụ +
  // minigame, xoay món trong cooldown) — par thổi phồng từng đẩy
  // tour-1 xuống 1.936/h sau bonus, mini-11 xuống 1.461/h, tức dưới
  // nửa trần 4.200 trong khi việc thật ngắn hơn nhiều. Event không
  // vào cổng này: spawn ngẫu nhiên 150–270s/lần, không farm theo ý
  // được và reward theo vòng nên sàn của chúng thấp hơn theo thiết kế.
  for (const m of SIDE_MISSIONS) {
    const perHour = m.reward * m.play.reward.repeatPct / 100
      * JOB_REPEAT_BONUS_STACK * 3600 / m.play.timer.parSec;
    if (perHour < REPEAT_FARM_CAP_PER_HOUR / 2)
      issues.push(`farm lặp nghề dưới nửa trần sau bonus: ${m.id} ${Math.round(perHour)}/h`);
  }
  for (const m of MINIGAMES) {
    const perHour = m.reward * m.play.reward.repeatPct / 100
      * 3600 / m.play.timer.parSec;
    if (perHour < REPEAT_FARM_CAP_PER_HOUR / 2)
      issues.push(`farm lặp minigame dưới nửa trần: ${m.id} ${Math.round(perHour)}/h`);
  }
  // Vòng 45: việc phụ nêu địa điểm cụ thể trong objective phải neo
  // gần nơi đó (công thức offset từng đặt chúng lệch 174–422m).
  // tour-3/lost-3/taxi-5 neo lùi để offset chặng đưa chặng cuối về
  // đúng cầu tàu/cảng nên dung sai rộng hơn.
  const SIDE_PLACE: Record<string, [number, number, number]> = {
    'side-tour-1': [-185, 66, 5], 'side-tour-2': [-185, 48, 5],
    'side-tour-3': [238, 150, 60], 'side-tour-4': [-185, 48, 5],
    'side-lost-3': [238, 150, 25], 'side-taxi-5': [205, -52, 60],
    'side-rescue-3': [218, 150, 5],
    // Vòng 53: cứu hộ phố đi bộ/bãi đỗ/lễ hội và luống rau farm-1
    // không được trôi về neo nghề đèo/offset công thức.
    'side-rescue-1': [92, 58, 5], 'side-rescue-2': [24, 48, 5],
    'side-rescue-6': [0, 36, 10], 'side-farm-1': [-248, 150, 5],
  };
  for (const [id, [px, pz, maxDist]] of Object.entries(SIDE_PLACE)) {
    const m = SIDE_MISSIONS.find(s => s.id === id);
    if (!m || Math.hypot(m.x - px, m.z - pz) > maxDist)
      issues.push(`neo việc phụ lệch địa điểm objective: ${id}`);
  }
  if (CAMPAIGN.length !== 36) issues.push(`cốt truyện chính phải 36 nhiệm vụ, đang ${CAMPAIGN.length}`);
  // Vòng 39: mọi lựa chọn cốt truyện phải khai trong content
  // (choiceKey duy nhất, đúng 2 options, consequence nêu cả hai
  // nhánh) — debtFavor/raceFinal từng chỉ tồn tại ở story.ts nên
  // content audit thấy 1/3 lựa chọn và hậu quả c6m4 không có số.
  const choiceKeys = new Set<string>();
  for (const m of CAMPAIGN) {
    const key = m.play.params.choiceKey;
    if (key === undefined) continue;
    if (typeof key !== 'string' || choiceKeys.has(key))
      issues.push(`choiceKey trùng/lỗi: ${m.id}`);
    choiceKeys.add(String(key));
    const options = String(m.play.params.options || '').split('|');
    if (options.length !== 2 || options.some(o => !o.trim()) || options[0] === options[1])
      issues.push(`options lựa chọn phải đúng 2 nhánh khác nhau: ${m.id}`);
    const consequence = String(m.play.params.consequence || '');
    if (options.some(o => !consequence.includes(o)))
      issues.push(`consequence thiếu nhánh lựa chọn: ${m.id}`);
  }
  if (choiceKeys.size !== 3)
    issues.push(`cốt truyện phải khai đủ 3 lựa chọn, đang ${choiceKeys.size}`);
  if (SIDE_MISSIONS.length !== 60) issues.push(`việc phụ phải 60, đang ${SIDE_MISSIONS.length}`);
  if (WORLD_EVENTS.length !== 50) issues.push(`sự kiện phải 50, đang ${WORLD_EVENTS.length}`);
  if (MINIGAMES.length !== 20) issues.push(`hoạt động phải 20, đang ${MINIGAMES.length}`);
  // Việc câu cá phải neo trên cầu tàu Vịnh Lam (mặt sàn trên nước duy
  // nhất ở khu vực đó), không rơi xuống biển theo công thức offset.
  for (const s of SIDE_MISSIONS.filter(m => m.job === 'fishing')) {
    const onPier = (x: number, z: number) => x > 233 && x < 243 && z > 114 && z < 188;
    if (!onPier(s.x, s.z) || s.play.stages.some(st => !onPier(st.x, st.z)))
      issues.push(`việc câu cá ngoài cầu tàu: ${s.id}`);
  }
  // Vòng 48: cổng anchor/collider khả thi trong content mà không
  // import city (three) vào menu bundle — dùng hình học khai sẵn:
  // mặt sàn cầu tàu là hình chữ nhật x 233–243, z 114–188 như cổng
  // câu cá trên. Máy ảnh lost-3 (chặng search) và điểm chụp cuối
  // tour-3 phải nằm trên sàn đó; search từng ở (246,160) ngoài mép
  // đông, trong collider. Collider thật kiểm ở test r48 bằng
  // registry của city, validateContent chỉ giữ cổng dữ liệu này.
  const onPierDeck = (x: number, z: number) => x > 233 && x < 243 && z > 114 && z < 188;
  const lost3 = SIDE_MISSIONS.find(s => s.id === 'side-lost-3');
  const lost3Search = lost3?.play.stages.find(st => st.kind === 'search');
  if (!lost3Search || !onPierDeck(lost3Search.x, lost3Search.z))
    issues.push('chặng tìm máy ảnh lost-3 ngoài sàn cầu tàu: side-lost-3');
  if (!lost3?.play.stages[0].label.includes('cầu tàu'))
    issues.push('nhãn hỏi lost-3 không nêu cầu tàu: side-lost-3');
  // Tuyến tour khai trong content phải tự nhất quán và đủ cho
  // tour-1/2/3: số điểm = stops = count escort, điểm phân biệt có
  // tên, chặng escort nằm trên tuyến, chặng cuối ở điểm cuối
  // tuyến (tour-3 điểm cuối còn phải trên sàn cầu tàu).
  for (const id of ['side-tour-1', 'side-tour-2', 'side-tour-3']) {
    const m = SIDE_MISSIONS.find(s => s.id === id);
    if (!m?.play.route) issues.push(`tour thiếu tuyến điểm dừng: ${id}`);
  }
  for (const m of SIDE_MISSIONS) {
    const route = m.play.route;
    if (!route) continue;
    const escort = m.play.stages.find(st => st.kind === 'escort');
    const lastStage = m.play.stages[m.play.stages.length - 1];
    const lastPoint = route[route.length - 1];
    if (route.length < 2 || route.some(p => !Number.isFinite(p.x)
      || !Number.isFinite(p.z) || !p.label.trim()))
      issues.push(`tuyến tour lỗi điểm/nhãn: ${m.id}`);
    if (new Set(route.map(p => `${p.x},${p.z}`)).size !== route.length)
      issues.push(`tuyến tour trùng điểm dừng: ${m.id}`);
    if (escort?.count !== route.length
      || (typeof m.play.params.stops === 'number'
        && m.play.params.stops !== route.length))
      issues.push(`tuyến tour lệch số điểm dừng: ${m.id}`);
    if (!escort || !route.some(p => p.x === escort.x && p.z === escort.z))
      issues.push(`chặng escort không nằm trên tuyến tour: ${m.id}`);
    if (!lastPoint || lastStage.x !== lastPoint.x || lastStage.z !== lastPoint.z)
      issues.push(`chặng cuối tour không ở điểm cuối tuyến: ${m.id}`);
    if (m.id === 'side-tour-3' && lastPoint && !onPierDeck(lastPoint.x, lastPoint.z))
      issues.push('điểm cuối tour-3 ngoài sàn cầu tàu: side-tour-3');
  }
  // Params khai số lượng thì chặng tương ứng phải mang đúng số đó:
  // witnesses/clues/shops (chặng hỏi), lanterns/trees/ditches/zones
  // (chặng xử lý đầu), lamps/sandbags (chặng giao), clues của
  // dialogue-clue. Lệch nhau là objective hứa một đằng, spec một nẻo.
  for (const item of [...SIDE_MISSIONS, ...WORLD_EVENTS]) {
    const p = item.play.params;
    const numParam = (...keys: string[]) => {
      for (const k of keys) if (typeof p[k] === 'number') return p[k] as number;
      return undefined;
    };
    const mech = item.play.mechanicType;
    const first = item.play.stages[0];
    const last = item.play.stages[item.play.stages.length - 1];
    if (['search-pet', 'lost-and-found', 'find-object', 'treasure-hunt', 'search-clues'].includes(mech)) {
      const want = numParam('witnesses', 'clues', 'shops');
      if (want !== undefined && first.count !== want)
        issues.push(`chặng hỏi lệch số người trong params: ${item.id}`);
    }
    if (['cleanup', 'coop-clear', 'coop-build', 'storm-prep'].includes(mech)) {
      const want = numParam('lanterns', 'trees', 'ditches', 'zones');
      if (want !== undefined && first.count !== want)
        issues.push(`chặng xử lý lệch số điểm trong params: ${item.id}`);
    }
    if (['delivery-fragile', 'carry-timed', 'flood-delivery', 'blackout-delivery'].includes(mech)) {
      const want = numParam('lamps', 'sandbags');
      if (want !== undefined && last.count !== want)
        issues.push(`chặng giao lệch số điểm giao trong params: ${item.id}`);
    }
    if (mech === 'dialogue-clue') {
      const want = numParam('clues');
      if (want !== undefined && first.count !== want)
        issues.push(`chặng nghe chuyện lệch số chi tiết trong params: ${item.id}`);
    }
    // Vòng 18: các params số lượng còn lại cũng phải khớp chặng của
    // chúng (festival lanterns, photo-guess rounds, rescue
    // vehicles/passengers, escort guests/children, delivery stops,
    // job-shift booths/stalls, tour guests, repair vehicles).
    const stageCount = (kind: string) =>
      item.play.stages.find(s => s.kind === kind)?.count;
    if (mech === 'festival') {
      const want = numParam('lanterns');
      if (want !== undefined && stageCount('interact') !== want)
        issues.push(`chặng treo đèn lệch số đèn trong params: ${item.id}`);
    }
    if (mech === 'photo-guess') {
      const want = numParam('rounds');
      if (want !== undefined && stageCount('photo') !== want)
        issues.push(`chặng chụp lệch số vòng đoán trong params: ${item.id}`);
    }
    if (['tow-rescue', 'rescue-escort', 'boat-rescue'].includes(mech)) {
      const want = numParam('vehicles', 'passengers');
      if (want !== undefined && stageCount('escort') !== want)
        issues.push(`chặng cứu hộ lệch số xe/người trong params: ${item.id}`);
    }
    if (mech === 'escort') {
      const want = numParam('guests', 'children');
      if (want !== undefined && stageCount('escort') !== want)
        issues.push(`chặng dẫn đoàn lệch số người trong params: ${item.id}`);
    }
    if (mech === 'delivery-multi') {
      const want = numParam('stops');
      if (want !== undefined && stageCount('pickup') !== want)
        issues.push(`chặng nhận hàng lệch số điểm giao trong params: ${item.id}`);
    }
    if (mech === 'job-shift') {
      const want = numParam('booths', 'stalls');
      if (want !== undefined && stageCount('interact') !== want)
        issues.push(`chặng ca trực lệch số gian/sạp trong params: ${item.id}`);
    }
    if (mech === 'tour-guide') {
      const want = numParam('guests');
      if (want !== undefined && stageCount('talk') !== want)
        issues.push(`chặng đón đoàn lệch số khách trong params: ${item.id}`);
      // stops (tour-1: 3, tour-2: 4 món, tour-3: 5) là số điểm
      // dừng của chặng escort; trước vòng 48 không cổng nào khóa
      // nên objective hứa 4 món mà spec chỉ trùng hợp đúng.
      const stops = numParam('stops');
      if (stops !== undefined && stageCount('escort') !== stops)
        issues.push(`chặng dẫn đoàn lệch số điểm dừng trong params: ${item.id}`);
    }
    if (mech === 'repair-diagnose') {
      const want = numParam('vehicles');
      if (want !== undefined && want > 1 && stageCount('search') !== want)
        issues.push(`chặng kiểm tra lệch số xe trong params: ${item.id}`);
    }
    // Vòng 21: muralHalves (event-40 sơn 2 nửa tường, từng chốt 4),
    // photos/districts (số tấm chụp), quizQuestions (side-tour-6).
    if (['cleanup', 'coop-clear', 'coop-build', 'storm-prep'].includes(mech)) {
      const want = numParam('muralHalves');
      if (want !== undefined && stageCount('interact') !== want)
        issues.push(`chặng sơn tường lệch số nửa trong params: ${item.id}`);
    }
    if (mech === 'photo-frame') {
      const want = numParam('photos', 'districts');
      if (want !== undefined && stageCount('photo') !== want)
        issues.push(`chặng chụp lệch số tấm trong params: ${item.id}`);
    }
    if (mech === 'tour-guide' && numParam('guests') === undefined) {
      const want = numParam('quizQuestions');
      if (want !== undefined && stageCount('talk') !== want)
        issues.push(`chặng đón đoàn lệch số câu hỏi trong params: ${item.id}`);
    }
  }
  // Vòng 23: params đếm được của minigame phải xuất hiện thành count
  // của một chặng (drift gates 8, precision cones 12, treasure clues 3,
  // find-object items 3, coop landmarks 4 từng lệch rules/runtime).
  for (const item of MINIGAMES) {
    const counts = item.play.stages.map(s => s.count);
    for (const key of ['gates', 'checkpoints', 'obstacles', 'items', 'cones',
      'pads', 'rounds', 'targetCount', 'shots', 'targetGoals', 'targetPoints',
      'hairpins']) {
      const want = item.play.params[key];
      if (typeof want === 'number' && !counts.includes(want))
        issues.push(`params ${key} lệch count chặng minigame: ${item.id}`);
    }
  }
  for (const job of JOBS) {
    const tiers = SIDE_MISSIONS.filter(s => s.job === job.id)
      .sort((a, b) => a.tier - b.tier);
    if (tiers.length !== 6) issues.push(`nghề ${job.id} phải có 6 việc, đang ${tiers.length}`);
    tiers.forEach((t, i) => {
      if (t.tier !== i + 1) issues.push(`tier nghề ${job.id} không liên tục: ${t.id}`);
      if (i > 0 && t.reward <= tiers[i - 1].reward)
        issues.push(`thưởng tier không tăng: ${t.id}`);
      if (i > 0 && t.play.reward.xp <= tiers[i - 1].play.reward.xp)
        issues.push(`XP tier không tăng: ${t.id}`);
      if (i > 0 && t.play.difficulty < tiers[i - 1].play.difficulty)
        issues.push(`độ khó tier giảm: ${t.id}`);
    });
    if (tiers.length && job.reward !== tiers[0].reward)
      issues.push(`thưởng nghề lệch tier 1: ${job.id}`);
  }
  // Vòng 50: bồn đài phun nước quảng trường là đĩa đặc tâm
  // (0,24) bán kính ~5,9m — chặng tâm trong bồn chỉ hoàn thành
  // được nếu bán kính chặng với tới vòng đất trống quanh bồn
  // (~6,3m từ tâm). c1m1 interact/event-14/event-46/mini-13
  // từng kẹt thật theo phép đo này; cổng dữ liệu, không cần city.
  for (const item of all) {
    for (const st of item.play.stages) {
      const dFountain = Math.hypot(st.x, st.z - 24);
      if (dFountain < 6.3 && st.radius + dFountain <= 6.6)
        issues.push(`chặng tâm trong bồn đài phun nước ngoài tầm với: ${item.id}/${st.id}`);
    }
  }
  // Vòng 50: ba dấu X c6m2 phải là chợ/cảng/hải đăng của story,
  // không phải trạm đèo/cầu tàu; nhãn và tọa độ cùng khóa.
  const c6m2 = CAMPAIGN.find(m => m.id === 'c6m2');
  const X_PLACES: [number, number, string][] = [
    [-185, 52, 'chợ'], [205, -52, 'cảng'], [238, 188, 'hải đăng']];
  X_PLACES.forEach(([px, pz, word], i) => {
    const st = c6m2?.play.stages[i];
    if (!st || Math.hypot(st.x - px, st.z - pz) > 15
      || !st.label.includes(word))
      issues.push(`dấu X c6m2 lệch địa điểm story: chặng ${i + 1}`);
  });
  // Vòng 50: event/minigame nêu địa điểm cụ thể phải neo đúng
  // khu (khách sạn gần tháp, quán cô Ba, hội chợ ở Trung Tâm,
  // hành trình phối hợp xuất phát quảng trường về phố đi bộ).
  const PLACE_ANCHOR: Record<string, [number, number, number]> = {
    'event-2': [34, -16, 40], 'event-19': [6, 34, 5],
    'event-38': [34, -16, 40], 'mini-19': [0, 30, 10],
    // Vòng 53: chợ phiên ở chợ Vĩnh An, cầu vồng trên vịnh ở bãi
    // biển Vịnh Lam, tuyến ven sông ở kênh/bến An Bình.
    'event-7': [-185, 48, 15], 'event-13': [218, 168, 15],
    'event-48': [-225, 185, 15],
  };
  for (const [id, [px, pz, maxDist]] of Object.entries(PLACE_ANCHOR)) {
    const m = [...WORLD_EVENTS, ...MINIGAMES].find(e => e.id === id);
    if (!m || Math.hypot(m.x - px, m.z - pz) > maxDist)
      issues.push(`neo nội dung lệch địa điểm objective: ${id}`);
  }
  const mini19 = MINIGAMES.find(m => m.id === 'mini-19');
  const mini19Last = mini19?.play.stages[mini19.play.stages.length - 1];
  if (!mini19Last || Math.hypot(mini19Last.x - 92, mini19Last.z - 58) > 10)
    issues.push('đích hành trình phối hợp không ở phố đi bộ: mini-19');
  // Vòng 53: săn kho báu đào tại chỗ giấu (chặng search) rồi mang
  // về điểm hẹn khác chỗ đào — mini-11 từng đào và "mang về"
  // cùng điểm hỏi NPC. Giao farm-1/2 phải tới chợ An Bình như
  // nhãn, không dừng giữa đồng cách chợ được nêu 74–90m.
  for (const m of MINIGAMES.filter(g => g.play.mechanicType === 'treasure-hunt')) {
    const search = m.play.stages.find(s => s.kind === 'search');
    const dig = m.play.stages.find(s => s.kind === 'interact');
    const back = m.play.stages.find(s => s.kind === 'return');
    if (!search || !dig || dig.x !== search.x || dig.z !== search.z)
      issues.push(`chặng đào kho báu không ở chỗ giấu: ${m.id}`);
    if (!dig || !back || (back.x === dig.x && back.z === dig.z))
      issues.push(`chặng mang kho báu về trùng chỗ đào: ${m.id}`);
  }
  for (const id of ['side-farm-1', 'side-farm-2']) {
    const m = SIDE_MISSIONS.find(s => s.id === id);
    const deliver = m?.play.stages[m.play.stages.length - 1];
    if (!deliver || Math.hypot(deliver.x + 205, deliver.z - 190) > 10
      || !deliver.label.includes('chợ An Bình'))
      issues.push(`chặng giao nông sản lệch chợ An Bình: ${id}`);
  }
  // Vòng 56: 6 event rescue/escort phải giữ điểm + nhãn đúng nơi
  // objective nêu (lề chợ/khách sạn gần tháp/bến An Bình/ngã tư/
  // làn cảng/trạm đèo) — offset công thức từng đặt escort trong
  // collider và đích xa nơi được nêu. Cổng dữ liệu, collider thật
  // kiểm ở tests/content-life-r56 bằng registry của city.
  const EVENT_RESCUE_PLACE: Record<string, {
    anchor: [number, number];
    stages: [number, number, string][];
  }> = {
    'event-0': { anchor: [-204, 22], stages: [
      [-204, 22, 'xe chết máy'], [-202, 24, 'Câu bình'], [-186, 42, 'lề']] },
    'event-2': { anchor: [34, 12], stages: [
      [60, 30, 'khách du lịch lạc'], [47, 21, 'tháp'], [34, 12, 'khách sạn']] },
    'event-9': { anchor: [-190, 205], stages: [
      [-190, 205, 'bến An Bình'], [-188, 207, 'dây kéo'], [-182, 207, 'nước sâu']] },
    'event-27': { anchor: [0, 12], stages: [
      [-20, 28, 'học sinh'], [0, 12, 'ngã tư'], [16, 2, 'bên kia']] },
    'event-28': { anchor: [245, -110], stages: [
      [245, -110, 'xe buýt hỏng'], [247, -108, 'hành khách'],
      [229, -110, 'xe thay thế']] },
    'event-35': { anchor: [28, -242], stages: [
      [54, -224, 'người phượt'], [52, -222, 'Sơ cứu'], [28, -242, 'trạm đèo']] },
  };
  for (const [id, place] of Object.entries(EVENT_RESCUE_PLACE)) {
    const m = WORLD_EVENTS.find(e => e.id === id);
    if (!m || Math.hypot(m.x - place.anchor[0], m.z - place.anchor[1]) > 5)
      issues.push(`neo sự kiện cứu hộ/dẫn đoàn lệch địa điểm: ${id}`);
    place.stages.forEach(([px, pz, word], i) => {
      const st = m?.play.stages[i];
      if (!st || Math.hypot(st.x - px, st.z - pz) > 5)
        issues.push(`chặng cứu hộ/dẫn đoàn lệch địa điểm objective: ${id}`);
      else if (!st.label.includes(word))
        issues.push(`nhãn chặng cứu hộ/dẫn đoàn không nêu địa điểm: ${id}`);
    });
  }
  // Nhà ở / nội thất: giá, thuê, cấp mở khóa và trường alias phải khớp nhau.
  const homeIds = new Set<string>();
  for (const h of HOMES) {
    if (homeIds.has(h.id)) issues.push(`trùng id nhà: ${h.id}`);
    homeIds.add(h.id);
    if (h.price < 0 || h.rent < 0 || (h.price > 0 && h.rent !== Math.round(h.price * 0.1)))
      issues.push(`giá/thuê nhà không hợp lệ: ${h.id}`);
    if (h.level < 1 || h.levelReq !== h.level || h.furnitureSlots !== h.slots || h.slots < 1)
      issues.push(`cấp/slot nhà lệch: ${h.id}`);
    if (!(h.w > 0 && h.d > 0)) issues.push(`kích thước nhà không dương: ${h.id}`);
    for (const hex of Object.values(h.palette))
      if (!/^#[0-9a-f]{6}$/i.test(hex)) issues.push(`màu nhà lỗi: ${h.id}`);
  }
  // Vòng 42: thang nhà phải đơn điệu — nhà đắt hơn không được ít
  // slot nội thất hơn hay mở ở cấp thấp hơn nhà rẻ (nhà biển vòng 39
  // từng giá biệt thự cho chức năng nhà vườn). Diện tích được phép
  // bằng nhau (phụ phí vị trí), slot/cấp thì không tụt.
  const homesByPrice = [...HOMES].sort((a, b) => a.price - b.price);
  for (let i = 1; i < homesByPrice.length; i++) {
    if (homesByPrice[i].slots < homesByPrice[i - 1].slots)
      issues.push(`nhà đắt hơn ít slot hơn: ${homesByPrice[i].id}`);
    if (homesByPrice[i].level < homesByPrice[i - 1].level)
      issues.push(`nhà đắt hơn mở cấp thấp hơn: ${homesByPrice[i].id}`);
  }
  const furnitureIds = new Set<string>();
  for (const f of FURNITURE) {
    if (furnitureIds.has(f.id)) issues.push(`trùng id nội thất: ${f.id}`);
    furnitureIds.add(f.id);
    if (!(f.price > 0) || f.level < 1 || f.levelReq !== f.level
      || f.category !== f.cat || f.size.w !== f.w || f.size.d !== f.d)
      issues.push(`giá/cấp/alias nội thất lệch: ${f.id}`);
    if (!(f.w > 0 && f.d > 0)) issues.push(`kích thước nội thất không dương: ${f.id}`);
    if ([f.wall, f.flat, f.solid].filter(Boolean).length !== 1)
      issues.push(`nội thất phải đúng một loại wall/flat/solid: ${f.id}`);
    if (f.oz !== undefined && Math.abs(f.oz) >= f.d / 2)
      issues.push(`oz nội thất ngoài footprint: ${f.id}`);
    for (const c of f.colors)
      if (!/^#[0-9a-f]{6}$/i.test(c.hex)) issues.push(`màu nội thất lỗi: ${f.id}`);
  }
  return issues;
}
