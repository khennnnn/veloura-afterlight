# Deployment

Trạng thái: **CHƯA deploy, CHƯA có repo/link live.** Repo đích dự kiến
`khennnnn/veloura-afterlight` (public, free hosting; không chứa secret) chỉ
tạo sau khi visual gate chốt và người dùng duyệt. Không ghi link nào là
"live" trước khi kiểm chứng thật ở mục Live verify bên dưới.

Production target: một Node Web Service free-tier (Render Singapore,
`render.yaml`) phục vụ cả frontend `dist/` và WebSocket `/ws`, HTTPS/WSS do
platform cấp, health check `/health`.
- Build: `npm ci && npm run build` (typecheck client + Vite + server tsc)
- Start: `node dist-server/server/index.js`
- Rollback: redeploy commit trước trên Render hoặc `git revert` rồi push;
  save cá nhân nằm localStorage, phòng persistent nằm Supabase/client
  backup nên không mất khi rollback server.

## Env trên Render (Environment)

| Biến | Bắt buộc | Ghi chú |
|---|---|---|
| `NODE_VERSION=24` | có (đã trong render.yaml) | |
| `PORT` | platform cấp | không tự đặt |
| `SUPABASE_URL=https://wqybqtwhjdkkrmvbzinl.supabase.co` | cho persistence đám mây | URL công khai, đã trong render.yaml |
| `SUPABASE_SECRET_KEY` | cho persistence đám mây | secret key `sb_secret_…`, chỉ env server, `sync: false` trong render.yaml (nhập ở dashboard, không vào repo). Thay thế: `SUPABASE_SERVICE_ROLE_KEY` (legacy JWT). **Không bao giờ** đặt tên `VITE_SUPABASE_*` |
| `VITE_TURN_URL` / `VITE_TURN_USERNAME` / `VITE_TURN_CREDENTIAL` | tùy chọn, voice qua NAT nghiêm ngặt | build-time và **công khai trong bundle client**: chỉ credential TURN ngắn hạn/ephemeral, không mật khẩu tĩnh dài hạn. Đổi TURN phải redeploy (build lại). Chưa có TURN thì để trống, voice chạy STUN-only |
| `VELOURA_DATA_FILE` | không | mặc định `data/rooms.json` (đĩa Render free ephemeral, chỉ là lớp bonus); `off` để tắt lớp đĩa |
| `SUPABASE_PERSISTENCE=off`, `SUPABASE_TIMEOUT_MS`, `SUPABASE_SAVE_MIN_INTERVAL_MS` | không | tắt/tinh chỉnh Supabase, xem `.env.example`, `docs/persistence.md` |
| `VITE_WS_URL`, `VITE_BASE` | không | chỉ khi WS/base path khác origin frontend |

Trước lần deploy đầu: chạy `docs/supabase-persistence.sql` một lần trong
Supabase SQL Editor (idempotent) và kiểm chứng RLS/grant theo comment cuối
file; chi tiết `docs/persistence.md`.

## Phòng persistent

3 lớp cùng định dạng — Supabase (project `veloura-afterlight`, Singapore,
ref `wqybqtwhjdkkrmvbzinl`), đĩa server `VELOURA_DATA_FILE` (ghi atomic,
giữ 30 ngày, tối đa 200 phòng), và backup phía client. Mã phòng dùng lại
hôm sau; ghế/tiến trình chung giữ theo token. Thiếu env Supabase hoặc
Supabase lỗi/pause thì tự fallback đĩa + client backup, `/health` báo
`persistence.supabase: degraded`.
Giới hạn free: service ngủ khi idle, lần vào đầu có thể chờ khởi động; đĩa
Render free ephemeral và project Supabase Free pause sau ~1 tuần ít hoạt
động (unpause trong dashboard). Khi cả Supabase lẫn đĩa đều mất, backup
phía client — mỗi trình duyệt tự giữ theo mã trong localStorage, trình khi
join để server tái tạo đúng mã/tiến trình, xuất/nhập được file JSON từ
menu/lobby/pause — là lớp cuối; cả hai máy mất backup + server mất đĩa +
không có Supabase thì không khôi phục được phòng.
`data/` nằm trong .gitignore: snapshot phòng local (chứa token hash +
tiến trình) không bao giờ commit.
Không tự đăng ký dịch vụ trả phí. Nếu dashboard yêu cầu đăng nhập/xác thực
chỉ người dùng làm được, đó là blocker duy nhất cần họ bấm.

## Checkpoint sạch (commit plan)

Include: source (`src/`, `server/`, `shared/`, `index.html`, config,
`package*.json`, `render.yaml`, `.env.example`, `.github/`), `tests/`
(gồm `*.manual.ts` E2E chạy tay, không nằm trong `npm test`), `docs/`,
asset ship `public/assets/**` (GLB + texture/HDRI + LICENSE/provenance/
recipe), pipeline `tools/character/*.{py,mjs}` + README, docs gốc `*.md`.
Exclude (đã .gitignore): `node_modules/`, `dist/`, `dist-server/`, `.env*`
(trừ `.env.example`), `data/`, `tools/character/work/` (candidate/iteration
GLB + render, ~296MB), `__pycache__`/`*.pyc`/`*.bak`, harness tạm
`character-gate-harness.*`, và screenshot PNG mới (`screenshots/**/*.png`,
bằng chứng gate ~122MB, tái tạo bằng script; chỉ `git add -f` bộ ảnh cuối
đã chọn lọc nếu muốn lưu). Screenshot đã tracked từ checkpoint trước vẫn
tracked tới khi chủ động `git rm` — quyết định giữ/xóa ở checkpoint cuối,
không để binary churn lọt vào commit deploy.
Trước commit: cập nhật SHA-256 trong `public/assets/character/LICENSE.md`
khớp GLB cuối (hash lệch trong lúc còn iterate), secret scan sạch (chỉ
placeholder/fake key trong test), `npm run typecheck && npm test &&
npm run build` xanh trên cây sạch.
`tests/perf-benchmark.mjs` là script benchmark hiệu năng chạy tay.

## ZIP / source release

Sau commit checkpoint: `git archive --format=zip -o
veloura-afterlight-<commit>.zip HEAD` — ZIP lấy đúng cây đã commit nên tự
động không chứa scratch/data/secret/node_modules/dist. Kiểm tra
`unzip -l` không có `data/`, `.env` (chỉ `.env.example`),
`tools/character/work/`, `screenshots/**/*.png` ngoài bộ đã chọn. Ghi kèm
SHA-256 của ZIP và commit hash khi bàn giao. Không zip thẳng thư mục làm
việc (chứa 400MB+ scratch và `data/rooms.json`).

## Live verify checklist (sau khi có link thật)

1. `GET /` 200, menu hiện, console 0 error; asset GLB/texture/HDRI 200
   đúng content-type (`model/gltf-binary`, `image/webp`), không 404.
2. `GET /health` → `ok:true`, `persistence.mode:"supabase"`,
   `supabase:"ready"` (nếu đã đặt env + chạy SQL); không lộ URL/key.
3. Hai trình duyệt/máy khác mạng: tạo phòng mã 6 ký tự, máy kia vào bằng
   mã + invite link, thấy nhau di chuyển/lái xe, mission đồng bộ.
4. Voice: bật mic hai phía nghe được; nếu có TURN, diagnostics thấy relay
   candidate; ghi rõ STUN-only nếu chưa cấu hình TURN.
5. Persistence: chơi một đoạn, đóng cả hai, chờ service ngủ/restart, vào
   lại đúng mã từ trình duyệt đã xóa localStorage → ghế + tiến trình còn.
6. Export/import backup JSON khôi phục được phòng khi server mất dữ liệu.
7. FPS/quality trên GPU thật của người dùng (Low/Medium/Auto), nhạc/SFX
   nghe bằng tai, pointer lock/Esc/settings đúng luồng.
8. Chỉ sau 1–7 mới ghi link live vào README/PROGRESS/HANDOFF.
