// Story arc layer for VELOURA: AFTERLIGHT — original fiction, no copied IP.
// The 36 campaign missions are one arc: "Tấm bản đồ mực xanh".
// Bà Sáu giữ bản đồ vẽ tay của Vịnh Dương; Tập đoàn Triều Dương muốn mua
// đứt Phố Cũ để xây khu phức hợp, chợ Vĩnh An mắc nợ Quỹ tín dụng, và cơn
// bão chương 5 là phép thử cho mọi lựa chọn trước đó. Heist gắn vào tuyến
// này: két ngân hàng giữ hồ sơ vay ép giá của Triều Dương, tiền bẩn có thể
// trả nợ chợ (hậu quả đạo đức) hoặc giữ riêng (hậu quả danh tiếng).
// Pure data/rules; Game applies beats, save.story is unknown-field compatible.

export type RelKey = 'baSau' | 'chiLan' | 'khai' | 'ongTu' | 'trieuDuong';
export const REL_NAMES: Record<RelKey, string> = {
  baSau: 'Bà Sáu (giữ bản đồ)', chiLan: 'Chị Lan (chợ Vĩnh An)',
  khai: 'Vy (đối thủ đua xe)', ongTu: 'Ông Tư (cảng Đông Thành)',
  trieuDuong: 'Tập đoàn Triều Dương',
};
export interface StoryState {
  rel: Record<RelKey, number>; clues: string[]; keepsakes: string[];
  debt: number; debtPaid: boolean; ending: string; epilogueDone: string[];
  beatsSeen: string[];
}
export const MARKET_DEBT = 15000;
export const defaultStory = (): StoryState => ({
  rel: { baSau: 0, chiLan: 0, khai: 0, ongTu: 0, trieuDuong: 0 },
  clues: [], keepsakes: [], debt: MARKET_DEBT, debtPaid: false,
  ending: '', epilogueDone: [], beatsSeen: [],
});
export function normalizeStory(raw: unknown): StoryState {
  const d = defaultStory();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const r = raw as Record<string, unknown>;
  const rel = (r.rel && typeof r.rel === 'object' && !Array.isArray(r.rel) ? r.rel : {}) as Record<string, unknown>;
  for (const k of Object.keys(d.rel) as RelKey[]) {
    const v = Number(rel[k]);
    d.rel[k] = Number.isFinite(v) ? Math.max(-10, Math.min(10, Math.round(v))) : 0;
  }
  const strs = (v: unknown, max = 40) => Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0)
        .map(x => x.slice(0, 120)).slice(0, max))]
    : [];
  // Clues/keepsakes are authored content ids-by-text: a corrupt save must
  // not invent manh mối/kỷ vật the player never earned (the vault clue
  // is the one non-beat clue, granted by the epi-vault heist).
  const knownClues = new Set([...Object.values(BEATS).flatMap(b => b.clue ? [b.clue] : []),
    'Hồ sơ vay ép lãi của Triều Dương']);
  const knownKeepsakes = new Set(Object.values(BEATS).flatMap(b => b.keepsake ? [b.keepsake] : []));
  // Legacy clue text from before the rival was unified as Vy (the
  // runtime racer/NPC): map old saves forward instead of dropping
  // earned clues. Internal rel key stays 'khai' for the same reason.
  const CLUE_ALIASES: Record<string, string> = {
    'Khải nợ tiền Triều Dương': 'Vy nợ tiền Triều Dương',
    'Khải chặn người Triều Dương trong đêm mất điện': 'Vy chặn người Triều Dương trong đêm mất điện',
    'Khải xé hợp đồng Triều Dương': 'Vy xé hợp đồng Triều Dương',
  };
  d.clues = [...new Set(strs(r.clues).map(c => CLUE_ALIASES[c] || c))]
    .filter(c => knownClues.has(c));
  d.keepsakes = strs(r.keepsakes, 12).filter(c => knownKeepsakes.has(c));
  // Beats/epilogue ids must be real content ids: a corrupt save listing
  // fake beats must not pre-complete story it never played.
  d.epilogueDone = strs(r.epilogueDone, 12)
    .filter(id => ['epi-debt', 'epi-vault', 'epi-festival'].includes(id));
  d.beatsSeen = strs(r.beatsSeen, 80)
    .filter(id => /^c[1-6]m[1-6]$/.test(id));
  const debt = Number(r.debt);
  d.debt = Number.isFinite(debt) ? Math.max(0, Math.min(MARKET_DEBT, Math.round(debt))) : MARKET_DEBT;
  d.debtPaid = r.debtPaid === true || d.debt === 0;
  if (d.debtPaid) d.debt = 0; // paid flag + outstanding amount cannot coexist
  if (!d.debtPaid) d.epilogueDone = d.epilogueDone.filter(id => id !== 'epi-debt');
  d.ending = typeof r.ending === 'string'
    && Object.values(ENDINGS).some(e => e.title === r.ending) ? r.ending : '';
  return d;
}

export interface Beat { before: string; after: string; clue?: string; keepsake?: string;
  rel?: Partial<Record<RelKey, number>>; }
// One beat per campaign mission id: gieo (before) -> trả (after/clue).
export const BEATS: Record<string, Beat> = {
  c1m1: { before: 'Bà Sáu: "Hai đứa mới tới thành phố này hả? Vịnh Dương không giữ người bằng tiền, nó giữ bằng người."', after: 'Bà Sáu dúi cho bạn một góc bản đồ vẽ tay, mực xanh đã phai: "Giữ lấy. Thành phố này sắp bị người ta vẽ lại."', clue: 'Góc bản đồ mực xanh', keepsake: 'Góc bản đồ mực xanh', rel: { baSau: 1 } },
  c1m2: { before: 'Chị Lan ở chợ: "Việc đầu tiên không phải để kiếm tiền, là để người ta nhớ mặt mình."', after: 'Chị Lan ghi tên bạn vào sổ chợ. Dòng cuối sổ: khoản vay của chợ sắp đáo hạn.', clue: 'Sổ chợ: khoản vay sắp đáo hạn', rel: { chiLan: 1 } },
  c1m3: { before: 'Chiếc xe cũ của ông Tư cảng: "Xe cũ nhưng chưa từng bỏ ai giữa đường."', after: 'Trong cốp xe có vé tàu cũ của bà Sáu, ngày tháng từ 30 năm trước — bà từng là người của cảng.', clue: 'Vé tàu cũ của bà Sáu', rel: { ongTu: 1 } },
  c1m4: { before: 'Phòng trọ nhỏ nhìn ra hẻm. Hàng xóm để lại tờ giấy: "Đừng bán phòng cho người mặc vest."', after: 'Tờ rơi của Triều Dương kẹp dưới cửa: thu mua nhà Phố Cũ, giá "thỏa thuận riêng".', clue: 'Tờ rơi thu mua của Triều Dương', rel: { trieuDuong: -1 } },
  c1m5: { before: 'Bà Sáu trải bản đồ: ba dấu X mực xanh — chợ, cảng, và một chỗ bà không nói tên.', after: '"Dấu X thứ ba là nơi thành phố bắt đầu. Khi nào bão tới, con sẽ hiểu."', clue: 'Ba dấu X: chợ, cảng, chỗ không tên', rel: { baSau: 1 } },
  c1m6: { before: 'Đêm đầu tiên, đèn chợ lên. Chị Lan: "Chụp đi, để sau này còn nhớ chợ từng sáng thế này."', after: 'Trong ảnh có người đàn ông mặc vest đứng đếm từng sạp chợ.', clue: 'Người vest đếm sạp trong ảnh', rel: { chiLan: 1 } },
  c2m1: { before: 'Hẻm tắt là đường của dân chợ. Vy chặn đầu hẻm: "Người mới mà rành hẻm dữ?"', after: 'Vy cười bỏ đi, nhưng để lại lời: "Triều Dương trả tiền cho ai chỉ đường hẻm đấy."', clue: 'Triều Dương mua đường hẻm', rel: { khai: 1 } },
  c2m2: { before: 'Chợ sáng đông nhất tuần. Chị Lan nhờ giữ sạp: "Hôm nay ngân hàng xuống kiểm tra."', after: 'Nhân viên Quỹ tín dụng Vĩnh An ghi chép rồi đi. Chị Lan thở dài: "Nợ chợ còn 15.000 xu."', clue: 'Nợ chợ: 15.000 xu ở Quỹ Vĩnh An', rel: { chiLan: 1 } },
  c2m3: { before: 'Nhà cổ cuối hẻm, nơi bà Sáu lớn lên. Tường còn vết mực xanh vẽ chiều cao từng năm.', after: 'Sau tủ gỗ: hộp thiếc đựng ảnh chợ xưa và giấy tờ đất mang tên cả hẻm, không phải một người.', clue: 'Giấy tờ đất mang tên cả hẻm', keepsake: 'Hộp thiếc ảnh chợ xưa', rel: { baSau: 1 } },
  c2m4: { before: 'Món nợ ân tình: ông Tư từng cứu chợ một mùa bão. Giờ tới lượt bạn chọn cách trả.', after: 'Quyết định của bạn lan khắp hẻm ngay trong ngày.', rel: {} },
  c2m5: { before: 'Bản đồ bí ẩn khớp với giấy tờ đất: ba dấu X là ba nơi giữ "quyền của hẻm".', after: 'Dấu X ở cảng chỉ vào kho cũ của ông Tư — nơi Triều Dương muốn thuê gấp.', clue: 'Ba dấu X giữ quyền của hẻm', rel: { baSau: 1, ongTu: 1 } },
  c2m6: { before: 'Lễ hội hẻm: lần đầu cả Phố Cũ cùng làm một việc không vì tiền.', after: 'Người vest quay lại, lần này mang theo hợp đồng. Bà Sáu xé tờ đầu tiên trước mặt cả hẻm.', clue: 'Bà Sáu xé hợp đồng Triều Dương', rel: { baSau: 1, chiLan: 1, trieuDuong: -2 } },
  c3m1: { before: 'Thành phố lên đèn, Trung Tâm rực rỡ. Vy: "Thấy chưa, tiền ở đây này."', after: 'Bảng quảng cáo Triều Dương sáng nhất phố: "Vịnh Dương mới — bắt đầu từ Phố Cũ."', clue: 'Quảng cáo "Vịnh Dương mới"', rel: { khai: 1 } },
  c3m2: { before: 'Đối thủ Vy thách đua: "Thắng mình, mình kể cho nghe ai thuê mình chặn hẻm hôm đó."', after: 'Vy thua nhưng giữ lời: người thuê là quản lý dự án Triều Dương. "Mình cũng nợ họ tiền sửa xe."', clue: 'Vy nợ tiền Triều Dương', rel: { khai: 2 } },
  c3m3: { before: 'Danh tiếng bắt đầu có giá: Triều Dương mời bạn làm "gương mặt cộng đồng" cho dự án.', after: 'Lời mời vẫn để ngỏ. Chị Lan nghe tin, chỉ hỏi: "Em định đứng bên nào?"', rel: { trieuDuong: 1 } },
  c3m4: { before: 'Địa điểm đặc biệt trên bản đồ: sân thượng nhìn thấy cả chợ lẫn cảng.', after: 'Từ đây thấy rõ: kho cảng, chợ, và dấu X thứ ba nằm dưới chân hải đăng cũ.', clue: 'Dấu X thứ ba dưới hải đăng cũ', keepsake: 'Ảnh toàn cảnh từ sân thượng' },
  c3m5: { before: 'Đêm nhạc ở quảng trường. Vy chơi guitar, lần đầu không đua với ai.', after: 'Vy nói nhỏ: "Hợp đồng của mình với Triều Dương có điều khoản mua cả đội xe hẻm."', clue: 'Điều khoản mua đội xe hẻm', rel: { khai: 1 } },
  c3m6: { before: 'Lời thách đấu cuối: thắng Vy trước mặt cả thành phố, hoặc nhường để giữ hòa khí với Triều Dương.', after: 'Kết quả cuộc đua thành tin tức đầu tiên về Phố Cũ không do Triều Dương viết.', rel: {} },
  c4m1: { before: 'Bên kia đèo là quê của ông Tư. Ông gửi bạn mang theo hộp thiếc của bà Sáu.', after: 'Người quê nhận hộp thiếc, khóc: "Sáu còn giữ à… hồi đó tụi tui hứa giữ hẻm cho nhau."', clue: 'Lời hứa giữ hẻm năm xưa', rel: { ongTu: 1, baSau: 1 } },
  c4m2: { before: 'Công trình cũ trên đèo: trạm quan trắc bão bỏ hoang, vẫn còn sổ ghi tay.', after: 'Sổ ghi: mùa bão lớn nhất từng nhấn chìm chợ — và ai là người cứu chợ năm đó: ông Tư.', clue: 'Ông Tư cứu chợ mùa bão lớn', keepsake: 'Sổ quan trắc bão cũ' },
  c4m3: { before: 'Manh mối cuối của bản đồ: mực xanh chỉ hiện rõ khi giấy ướt.', after: 'Nhúng nước: dòng chữ hiện ra — "Đất hẻm thuộc về người ở hẻm, ký: cả hẻm."', clue: 'Dòng chữ mực xanh khi giấy ướt', rel: { baSau: 2 } },
  c4m4: { before: 'Cứu hộ trên đèo: xe của đội Triều Dương gặp nạn. Cứu hay không, cả đèo đều thấy.', after: 'Quản lý dự án được cứu, lần đầu nói thật: "Hồ sơ vay của chợ bị ép lãi. Tôi chỉ làm theo chỉ thị."', clue: 'Hồ sơ vay chợ bị ép lãi', rel: { trieuDuong: 1 } },
  c4m5: { before: 'Thác nước — nơi bà Sáu và ông Tư từng hứa hẹn thời trẻ.', after: 'Khắc trên đá: hai cái tên và năm tháng. Bà Sáu không chỉ giữ bản đồ, bà giữ cả một đời người.', keepsake: 'Ảnh khắc tên trên đá thác', rel: { baSau: 1, ongTu: 1 } },
  c4m6: { before: 'Đêm cắm trại, radio báo: bão lớn đang hình thành ngoài khơi.', after: 'Bà Sáu gọi: "Bão tới rồi đó con. Dấu X thứ ba… là nơi trú bão của cả hẻm."', clue: 'Dấu X thứ ba là nơi trú bão', rel: { baSau: 1 } },
  c5m1: { before: 'Cơn bão đến. Triều Dương phát thông báo: "Hỗ trợ di dời Phố Cũ vĩnh viễn."', after: 'Chị Lan xé thông báo: "Di dời tạm thì được. Vĩnh viễn thì không."', rel: { chiLan: 1, trieuDuong: -1 } },
  c5m2: { before: 'Mất điện toàn Phố Cũ. Chỉ còn đèn dầu của bà Sáu sáng cuối hẻm.', after: 'Trong bóng tối, người của Triều Dương lẻn vào nhà cổ — bị Vy chặn lại.', clue: 'Vy chặn người Triều Dương trong đêm mất điện', rel: { khai: 2 } },
  c5m3: { before: 'Hỗ trợ dân trong mưa: chợ thành bếp ăn chung, kho cảng thành nơi trú.', after: 'Ông Tư mở kho cảng cho cả hẻm trú — đúng dấu X thứ hai trên bản đồ.', rel: { ongTu: 2, chiLan: 1 } },
  c5m4: { before: 'Khôi phục giao thông: đường hẻm là tuyến duy nhất xe cứu trợ vào được.', after: 'Vy dẫn đội xe hẻm chở hàng cứu trợ, xé hợp đồng với Triều Dương giữa đường.', clue: 'Vy xé hợp đồng Triều Dương', rel: { khai: 2, trieuDuong: -2 } },
  c5m5: { before: 'Người mắc kẹt ở chân hải đăng — dấu X thứ ba. Bà Sáu đã ở đó từ lúc nào.', after: 'Bà Sáu mở hầm trú bão cũ dưới hải đăng: đủ chỗ cho cả hẻm, như bản đồ đã vẽ.', clue: 'Hầm trú bão dưới hải đăng', keepsake: 'Chìa khóa hầm trú bão', rel: { baSau: 2 } },
  c5m6: { before: 'Sau cơn bão, chợ tan hoang nhưng người còn đủ. Chị Lan: "Chụp lại đi. Lần này là ảnh bắt đầu."', after: 'Triều Dương gửi thư: nếu nợ chợ không trả trong tháng, họ mua lại khoản nợ và siết đất.', clue: 'Triều Dương sẽ mua khoản nợ chợ', rel: { chiLan: 1 } },
  c6m1: { before: 'Ánh sáng sau cùng: cả thành phố quyên góp dựng lại chợ. Thiếu đúng một thứ: giấy tờ.', after: 'Giấy tờ đất mang tên cả hẻm + dòng mực xanh là đủ để kháng lại — nếu hồ sơ vay ép lãi lộ ra.', clue: 'Cần hồ sơ vay ép lãi để kháng' },
  c6m2: { before: 'Ba dấu X lần cuối: chợ, cảng, hải đăng. Hồi tưởng ùa về từng nơi đã qua.', after: 'Ba kỷ vật khớp nhau thành một tấm bản đồ hoàn chỉnh. Bà Sáu: "Giờ nó là của hai đứa."', keepsake: 'Tấm bản đồ mực xanh hoàn chỉnh', rel: { baSau: 2 } },
  c6m3: { before: 'Thử thách đôi: dựng lại cổng chợ bằng sức hai người, như lễ hội hẻm ngày trước.', after: 'Cổng chợ dựng xong. Vy treo biển mới: "Chợ Vĩnh An — của người Vĩnh An."', rel: { khai: 1, chiLan: 1 } },
  c6m4: { before: 'Lựa chọn cuối: giữ chợ cũ với nợ nần và kỷ niệm, hay xây khu mới với tiền và việc làm.', after: 'Cả hẻm chờ quyết định của người giữ bản đồ.', rel: {} },
  c6m5: { before: 'Lễ hội Vịnh Dương: lần đầu Phố Cũ được mời đứng giữa quảng trường Trung Tâm.', after: 'Bà Sáu trao bản đồ cho chị Lan trước mặt cả thành phố. Triều Dương rút dự án — hoặc chờ thời.', rel: { baSau: 1, chiLan: 1 } },
  c6m6: { before: 'Hậu truyện: thành phố vẫn sống, nợ vẫn còn đó, và két ngân hàng vẫn giữ hồ sơ ép lãi.', after: 'Câu chuyện của Vịnh Dương giờ do bạn viết tiếp: làm nghề, giữ nhà, hoặc mở két lấy lại công bằng theo cách của mình.', rel: {} },
};

export interface StoryChoice { missionId: string; key: string; label: string;
  options: { label: string; desc: string; value: string;
    rel: Partial<Record<RelKey, number>>; toast: string }[]; }
export const STORY_CHOICES: StoryChoice[] = [
  { missionId: 'c2m4', key: 'debtFavor', label: 'Trả món nợ ân tình thế nào?',
    options: [
      { label: 'Giúp chợ không lấy tiền', desc: 'Chị Lan và cả hẻm nhớ ơn; Triều Dương chú ý bạn.', value: 'help-market',
        rel: { chiLan: 2, baSau: 1, trieuDuong: -1 }, toast: 'Cả hẻm nhớ ơn bạn. Chợ giảm giá đồ cho bạn từ nay.' },
      { label: 'Nhận tiền Triều Dương', desc: 'Có tiền ngay, nhưng hẻm sẽ biết.', value: 'take-money',
        rel: { chiLan: -2, trieuDuong: 2 }, toast: 'Triều Dương chuyển tiền. Chị Lan không nói gì, chỉ đóng sổ chợ lại.' }] },
  { missionId: 'c3m6', key: 'raceFinal', label: 'Cuộc đua cuối với Vy?',
    options: [
      { label: 'Đua hết mình', desc: 'Thắng thua rõ ràng, Vy nể bạn.', value: 'race-hard',
        rel: { khai: 2, trieuDuong: -1 }, toast: 'Vy thua tâm phục: "Từ nay mình đứng về phía hẻm."' },
      { label: 'Nhường Vy thắng', desc: 'Giữ hòa khí với Triều Dương, Vy mang nợ bạn.', value: 'let-win',
        rel: { khai: 1, trieuDuong: 1 }, toast: 'Vy biết bạn nhường. Món nợ này cô ấy sẽ trả lúc bão tới.' }] },
];

export const CHAPTER_INTROS: Record<number, string> = {
  1: 'Chương 1 — Người mới: tấm bản đồ mực xanh đổi chủ.',
  2: 'Chương 2 — Phố Cũ: chợ, nợ và những con hẻm.',
  3: 'Chương 3 — Danh tiếng: Trung Tâm sáng đèn, Triều Dương ngỏ lời.',
  4: 'Chương 4 — Bên kia đèo: manh mối cũ và lời hứa xưa.',
  5: 'Chương 5 — Cơn bão: phép thử cho mọi lựa chọn.',
  6: 'Chương 6 — Sau bão: lựa chọn cuối và lễ hội Vịnh Dương.',
};

export interface EndingInput { choices: Record<string, string>; rel: Record<RelKey, number>;
  debtPaid: boolean; heistDone: number; heistGhost: number; wanted: number; }
export const ENDINGS: Record<string, { id: string; title: string; text: string }> = {
  shadow: { id: 'shadow', title: 'Kết thúc: Bóng ma Vịnh Dương',
    text: 'Vịnh Dương vẫn đứng đó, nhưng người giữ bản đồ giờ là cái tên cảnh sát nhắc mỗi đêm. Bà Sáu chỉ nói: "Thành phố này nhớ ơn, nhưng luật thì không."' },
  soul: { id: 'soul', title: 'Kết thúc: Giữ hồn phố',
    text: 'Nợ chợ đã trả, giấy tờ đất mang tên cả hẻm được công nhận. Chợ Vĩnh An sáng đèn như đêm đầu tiên bạn chụp ảnh.' },
  newcity: { id: 'newcity', title: 'Kết thúc: Thành phố mới',
    text: 'Khu phức hợp mọc lên, việc làm nhiều, hẻm cũ thành phố đi bộ. Bà Sáu chuyển về quê ông Tư, mang theo tấm bản đồ mực xanh.' },
  keeper: { id: 'keeper', title: 'Kết thúc: Người giữ hẻm',
    text: 'Chợ còn đó, hẻm còn đó. Cả hẻm đứng cùng nhau, và tấm bản đồ mực xanh đã có chủ mới.' },
  mediator: { id: 'mediator', title: 'Kết thúc: Người trung gian',
    text: 'Không bên nào thắng hẳn. Phố Cũ đổi thay từng phần, và bạn là người duy nhất cả hai phía còn nghe.' },
};
export function computeEnding(e: EndingInput): { id: string; title: string; text: string } {
  const choices = e.choices && typeof e.choices === 'object' ? e.choices : {};
  const rel = e.rel && typeof e.rel === 'object' ? e.rel : defaultStory().rel;
  const preserve = choices.oldTown === 'preserve-market';
  const rebuild = choices.oldTown === 'rebuild';
  const num = (v: number) => Number.isFinite(v) ? v : 0;
  if (num(e.heistDone) >= 2 && num(e.wanted) >= 3) return ENDINGS.shadow;
  if (preserve && e.debtPaid && num(rel.chiLan) >= 4) return ENDINGS.soul;
  if (rebuild && num(rel.trieuDuong) >= 2) return ENDINGS.newcity;
  if (preserve) return ENDINGS.keeper;
  return ENDINGS.mediator;
}
/** Stored ending title -> its own text (title/text must never diverge). */
export function endingByTitle(title: string) {
  return Object.values(ENDINGS).find(e => e.title === title) || null;
}

export const EPILOGUE = [
  { id: 'epi-debt', title: 'Hậu truyện: Trả nợ chợ', desc: 'Trả hết 15.000 xu nợ chợ bằng tiền sạch hoặc tiền bẩn (app Phi vụ) để mở kết thúc Giữ hồn phố.' },
  { id: 'epi-vault', title: 'Hậu truyện: Hồ sơ trong két', desc: 'Mở két Quỹ tín dụng Vĩnh An lấy hồ sơ vay ép lãi — Triều Dương mất đòn bẩy ép giá chợ.' },
  { id: 'epi-festival', title: 'Hậu truyện: Chợ sáng đèn', desc: 'Sau khi hoàn thành cốt truyện chính: hoàn thành một hoạt động ở khu chợ Vĩnh An và chụp một tấm ảnh ở chợ (có đồng đội trong khung càng đẹp, một mình vẫn hoàn thành được).' },
];

// ---- Applied story rules (mutate StoryState, idempotent) ----
// Game.ts owns dialogue/toast/sync; these own relationship/clue/debt math
// so a full 36-mission playthrough can be simulated deterministically in
// tests through the exact code the game runs. Re-applying a beat, choice
// or debt payment is a no-op: replaying a mission must never farm rel,
// clues or Triều Dương's money a second time.

export function applyRelDelta(st: StoryState, rel?: Partial<Record<RelKey, number>>) {
  if (!rel || typeof rel !== 'object' || Array.isArray(rel)) return;
  if (!st.rel || typeof st.rel !== 'object') st.rel = defaultStory().rel;
  for (const k of Object.keys(rel) as RelKey[]) {
    if (!(k in REL_NAMES) || !Number.isFinite(rel[k])) continue;
    st.rel[k] = Math.max(-10, Math.min(10, (st.rel[k] || 0) + (rel[k] || 0)));
  }
}

/** The only campaign choices that exist, with their legal values. A save
 *  or room snapshot carrying any other key/value is corrupt: keeping it
 *  would lock the real choice stage out forever (stage is omitted once
 *  a value is present) with no rel/money ever applied. */
export const VALID_CHOICES: Record<string, string[]> = {
  debtFavor: ['help-market', 'take-money'],
  raceFinal: ['race-hard', 'let-win'],
  oldTown: ['preserve-market', 'rebuild'],
};
export function sanitizeChoices(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>))
    if (typeof v === 'string' && VALID_CHOICES[k]?.includes(v)) out[k] = v;
  return out;
}

export function applyStoryBeat(st: StoryState, missionId: string):
  { applied: boolean; clue?: string; keepsake?: string; after?: string } {
  const beat = BEATS[missionId];
  if (!beat || st.beatsSeen.includes(missionId)) return { applied: false };
  st.beatsSeen.push(missionId);
  applyRelDelta(st, beat.rel);
  if (beat.clue && !st.clues.includes(beat.clue)) st.clues.push(beat.clue);
  if (beat.keepsake && !st.keepsakes.includes(beat.keepsake)) st.keepsakes.push(beat.keepsake);
  return { applied: true, clue: beat.clue, keepsake: beat.keepsake, after: beat.after };
}

/** Record a campaign choice and apply its consequence exactly once.
 *  Story choices (debtFavor/raceFinal) lock after the first pick; the
 *  oldTown rebuild/preserve pick may be changed by replaying c6m4 before
 *  the finale, but carries no rel/money to farm either way. */
const OLD_TOWN_REL: Record<string, Partial<Record<RelKey, number>>> = {
  'preserve-market': { chiLan: 1, baSau: 1, trieuDuong: -1 },
  'rebuild': { chiLan: -2, baSau: -2, trieuDuong: 3 },
};
const choiceRel = (key: string, value?: string): Partial<Record<RelKey, number>> =>
  !value ? {} : key === 'oldTown' ? (OLD_TOWN_REL[value] || {})
    : (STORY_CHOICES.find(c => c.key === key)?.options.find(o => o.value === value)?.rel || {});

export function applyStoryChoice(st: StoryState, choices: Record<string, string>,
  key: string, value: string):
  { applied: boolean; moneyDelta: number; toast: string } {
  const sc = STORY_CHOICES.find(c => c.key === key);
  if (sc) {
    // A valid pick locks; a corrupt value is not a pick and must not
    // block the real choice (or its rel/money) forever.
    if (choices[key] && VALID_CHOICES[key]?.includes(choices[key]))
      return { applied: false, moneyDelta: 0, toast: '' };
    const opt = sc.options.find(o => o.value === value);
    if (!opt) return { applied: false, moneyDelta: 0, toast: '' };
    choices[key] = value;
    applyRelDelta(st, opt.rel);
    return { applied: true, toast: opt.toast,
      moneyDelta: key === 'debtFavor' && value === 'take-money' ? 1500 : 0 };
  }
  if (key === 'oldTown') {
    // The finale choice itself moves factions — without this the
    // newcity ending was unreachable (beat rels cap Triều Dương below
    // its threshold no matter how the player sided). Changing your mind
    // by replaying c6m4 reverses the old delta instead of stacking.
    const next = OLD_TOWN_REL[value];
    if (!next) return { applied: false, moneyDelta: 0, toast: '' };
    const prev = choices[key] ? OLD_TOWN_REL[choices[key]] : undefined;
    if (choices[key] === value) return { applied: false, moneyDelta: 0, toast: '' };
    const delta: Partial<Record<RelKey, number>> = {};
    for (const k of Object.keys(next) as RelKey[])
      delta[k] = (next[k] || 0) - (prev?.[k] || 0);
    applyRelDelta(st, delta);
    choices[key] = value;
    return { applied: true, moneyDelta: 0, toast: value === 'rebuild'
      ? 'Triều Dương mở tiệc mừng. Chị Lan lặng lẽ thu dọn sạp chợ.'
      : 'Cả hẻm vỡ òa. Triều Dương rút lui trong im lặng.' };
  }
  return { applied: false, moneyDelta: 0, toast: '' }; // unknown choice key: never stored
}

/** Pay the market debt once, with clean or dirty money. Dirty payment is
 *  morally cheaper in cash but costs reputation with Bà Sáu/Chị Lan
 *  compared to clean payment; both break Triều Dương's leverage. */
export function payMarketDebt(st: StoryState, life: { dirtyMoney: number },
  money: number, useDirty: boolean):
  { ok: boolean; money: number; alreadyPaid: boolean; reason: string } {
  if (st.debtPaid || st.debt <= 0)
    return { ok: true, money, alreadyPaid: true, reason: 'Nợ chợ đã trả xong. Chị Lan giữ sổ chợ như kỷ vật.' };
  const funds = useDirty ? life.dirtyMoney : money;
  if (!Number.isFinite(funds) || !Number.isFinite(st.debt) || st.debt < 0)
    return { ok: false, money, alreadyPaid: false, reason: 'Số dư không hợp lệ, chưa thể trả nợ chợ.' };
  if (funds < st.debt)
    return { ok: false, money, alreadyPaid: false,
      reason: `Chưa đủ ${useDirty ? 'tiền bẩn' : 'xu sạch'} trả nợ chợ: cần ${st.debt.toLocaleString('vi-VN')}, có ${funds.toLocaleString('vi-VN')}.` };
  if (useDirty) {
    life.dirtyMoney -= st.debt;
    applyRelDelta(st, { chiLan: 2, baSau: 1, trieuDuong: -2 });
  } else {
    money -= st.debt;
    applyRelDelta(st, { chiLan: 3, baSau: 2, trieuDuong: -2 });
  }
  st.debt = 0;
  st.debtPaid = true;
  if (!st.epilogueDone.includes('epi-debt')) st.epilogueDone.push('epi-debt');
  return { ok: true, money, alreadyPaid: false, reason: '' };
}

// ---- Persistent room/world snapshot (shared progress) ----
// A room code re-entered tomorrow must restore the SHARED world —
// campaign/story progress, housing, vehicles, time/weather — without
// touching the personal save (money/xp/life/appearance/name/position
// are deliberately absent from this shape). Transport/storage is the
// protocol layer's job; this module owns the versioned shape, strict
// validation and conflict-safe merge so any transport can carry it:
//   server: store RoomSnapshotV1 per room code (persist across restarts),
//           send it on join, accept updates from the host (or either
//           player with savedAt last-write-wins per merge rules below).
// Merge never regresses progress: completed/beats/clues union, campaign
// takes the further mission, a paid debt never resurrects, and personal
// choices already made locally win over a stale room copy.
export interface RoomSnapshotV1 {
  version: 1; savedAt: number; roomCode: string;
  campaign: { chapter: number; mission: number; choices: Record<string, string> };
  completed: string[]; collections: string[];
  jobs: Record<string, { level: number; xp: number; done: number }>;
  story: StoryState;
  housing: unknown; // save.home shape; Game.normalizeHousing re-validates
  vehicles: { owned: string[]; config: Record<string, unknown>;
    states: { id: string; x: number; z: number; yaw: number; color?: string }[] };
  world: { time: number; weather: string };
}
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown, max = 200) => Array.isArray(v)
  ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0)
      .map(x => x.slice(0, 80)))].slice(0, max)
  : [];
const clampNum = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export function normalizeRoomSnapshot(raw: unknown): RoomSnapshotV1 | null {
  if (!isObj(raw)) return null;
  if (raw.version !== 1) return null; // future/foreign shape: refuse, never guess
  const campaign = isObj(raw.campaign) ? raw.campaign : {};
  const choices = sanitizeChoices(campaign.choices);
  const jobs: RoomSnapshotV1['jobs'] = {};
  if (isObj(raw.jobs))
    for (const [k, v] of Object.entries(raw.jobs))
      if (isObj(v)) jobs[k.slice(0, 40)] = {
        level: Math.floor(clampNum(v.level, 1, 99, 1)),
        xp: Math.floor(clampNum(v.xp, 0, 1_000_000, 0)),
        done: Math.floor(clampNum(v.done, 0, 100000, 0)),
      };
  const vehicles = isObj(raw.vehicles) ? raw.vehicles : {};
  const world = isObj(raw.world) ? raw.world : {};
  return {
    version: 1,
    savedAt: clampNum(raw.savedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    roomCode: typeof raw.roomCode === 'string' ? raw.roomCode.slice(0, 32) : '',
    campaign: {
      chapter: Math.floor(clampNum(campaign.chapter, 1, 6, 1)),
      mission: Math.floor(clampNum(campaign.mission, 0, 35, 0)),
      choices,
    },
    completed: strList(raw.completed),
    collections: strList(raw.collections),
    jobs,
    story: normalizeStory(raw.story),
    housing: isObj(raw.housing) ? raw.housing : null,
    vehicles: {
      owned: strList(vehicles.owned, 32),
      config: isObj(vehicles.config) ? vehicles.config : {},
      states: Array.isArray(vehicles.states)
        ? vehicles.states.flatMap(s => isObj(s) && typeof s.id === 'string'
            && Number.isFinite(s.x) && Number.isFinite(s.z)
            ? [{ id: s.id.slice(0, 40), x: clampNum(s.x, -1150, 1150, 0),
                 z: clampNum(s.z, -1150, 1150, 0), yaw: clampNum(s.yaw, -Math.PI * 2, Math.PI * 2, 0),
                 ...(typeof s.color === 'string' ? { color: s.color.slice(0, 16) } : {}) }]
            : []).slice(0, 32)
        : [],
    },
    world: {
      time: clampNum(world.time, 0, 24, 17.35),
      weather: typeof world.weather === 'string' ? world.weather.slice(0, 40) : 'nắng nhẹ',
    },
  };
}

export function mergeRoomSnapshot(local: RoomSnapshotV1, remote: RoomSnapshotV1):
  { snapshot: RoomSnapshotV1; conflicts: string[] } {
  const conflicts: string[] = [];
  const further = remote.campaign.mission > local.campaign.mission ? remote
    : local.campaign.mission > remote.campaign.mission ? local
    : remote.story.beatsSeen.length > local.story.beatsSeen.length ? remote : local;
  const choices = sanitizeChoices(remote.campaign.choices);
  for (const [k, v] of Object.entries(sanitizeChoices(local.campaign.choices))) {
    if (choices[k] && choices[k] !== v) conflicts.push(`choice:${k}`);
    choices[k] = v; // a choice already made locally is never rewritten
  }
  // Job xp is the remainder toward level*180, so comparing remainder xp
  // (or done) alone regressed a level-3 job (xp 5) to level 2 (xp 170).
  // Merge by cumulative xp and keep the higher done: no field regresses.
  const jobTotal = (j: { level: number; xp: number }) =>
    90 * j.level * (j.level - 1) + j.xp;
  const jobs: RoomSnapshotV1['jobs'] = { ...remote.jobs };
  for (const [k, v] of Object.entries(local.jobs)) {
    const r = jobs[k];
    if (!r) jobs[k] = v;
    else {
      const better = jobTotal(v) > jobTotal(r) ? v : r;
      jobs[k] = { level: better.level, xp: better.xp,
        done: Math.max(v.done, r.done) };
    }
  }
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  // Rel must match the merged beats/choices/epilogue/debt, not just the
  // further side: beatsSeen unions below, so the other side's beat rel
  // would otherwise be lost forever (applyStoryBeat never re-fires for
  // a unioned beat), and a local choice winning over the further side's
  // choice must carry its own rel delta, not the loser's.
  const other = further === local ? remote : local;
  const relState: StoryState = { ...defaultStory(), rel: { ...further.story.rel } };
  for (const id of other.story.beatsSeen)
    if (!further.story.beatsSeen.includes(id)) applyRelDelta(relState, BEATS[id]?.rel);
  for (const id of other.story.epilogueDone)
    if (!further.story.epilogueDone.includes(id)
      && (id === 'epi-vault' || id === 'epi-festival'))
      applyRelDelta(relState, { chiLan: 2, baSau: 1 });
  if (other.story.debtPaid && !further.story.debtPaid)
    // Clean vs dirty payment is not recorded; credit the smaller
    // (dirty) delta both payments guarantee, never invent the bonus.
    applyRelDelta(relState, { chiLan: 2, baSau: 1, trieuDuong: -2 });
  for (const k of Object.keys(VALID_CHOICES)) {
    const next = choiceRel(k, choices[k]), prev = choiceRel(k, further.campaign.choices[k]);
    const delta: Partial<Record<RelKey, number>> = {};
    for (const rk of Object.keys(REL_NAMES) as RelKey[])
      if ((next[rk] || 0) !== (prev[rk] || 0)) delta[rk] = (next[rk] || 0) - (prev[rk] || 0);
    applyRelDelta(relState, delta);
  }
  const story: StoryState = {
    rel: relState.rel,
    clues: union(local.story.clues, remote.story.clues),
    keepsakes: union(local.story.keepsakes, remote.story.keepsakes),
    debt: Math.min(local.story.debt, remote.story.debt),
    debtPaid: local.story.debtPaid || remote.story.debtPaid,
    ending: further.story.ending || local.story.ending || remote.story.ending,
    epilogueDone: union(local.story.epilogueDone, remote.story.epilogueDone),
    beatsSeen: union(local.story.beatsSeen, remote.story.beatsSeen),
  };
  if (story.debtPaid) story.debt = 0;
  const newer = remote.savedAt > local.savedAt ? remote : local;
  if (JSON.stringify(local.housing) !== JSON.stringify(remote.housing))
    conflicts.push('housing:newer-wins');
  // Newer snapshot's config wins per vehicle; older only fills gaps.
  // Local always winning resurrected stale paint/upgrades over the
  // room's newer config on every rejoin (local savedAt is the last
  // synced time, usually older than the room copy).
  const olderSide = newer === remote ? local : remote;
  const vehicleConfig = { ...olderSide.vehicles.config, ...newer.vehicles.config };
  // States merge per id: wholesale newer-states dropped parked cars
  // the newer sender had not spawned/seen yet.
  const stateById = new Map<string, RoomSnapshotV1['vehicles']['states'][number]>();
  for (const st of olderSide.vehicles.states) stateById.set(st.id, st);
  for (const st of newer.vehicles.states) stateById.set(st.id, st);
  return {
    conflicts,
    snapshot: {
      version: 1,
      savedAt: Math.max(local.savedAt, remote.savedAt),
      roomCode: local.roomCode || remote.roomCode,
      // Chapter is derived from the merged mission (6 missions/chapter):
      // either side's stored chapter can disagree with the max mission.
      campaign: { chapter: Math.min(6,
          Math.floor(Math.max(local.campaign.mission, remote.campaign.mission) / 6) + 1),
        mission: Math.max(local.campaign.mission, remote.campaign.mission), choices },
      completed: union(local.completed, remote.completed),
      collections: union(local.collections, remote.collections),
      jobs, story,
      housing: newer.housing,
      vehicles: {
        owned: union(local.vehicles.owned, remote.vehicles.owned),
        config: vehicleConfig,
        states: [...stateById.values()].slice(0, 32),
      },
      world: { ...newer.world },
    },
  };
}
