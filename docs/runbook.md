# Runbook

## 0. Đặt 1 lệnh demo đúng luồng người dùng

Điều kiện bắt buộc trước khi lệnh có thể được duyệt:

| Điều kiện | Cách kiểm tra |
|---|---|
| `DATA_ENV=prod`, `EXEC_ENV=demo` | `GET /api/health` → `dataEnv/execEnv` |
| Fact pack tươi | `GET /api/fact/BTCUSDT` → `valid:true`, `missing:[]` |
| Có nguồn tin | `NEWS_RSS_URL` trỏ feed thật; `context.newsStatus='ok'` và `newsRisk=false` |
| AI chạy được | `GET /api/ops/ai-health` → `ok:true` (và `GET /api/ops/ai-metrics` có `count>0` khi có review); analyst và critic là **hai model khác nhau**, chỉ dùng model rẻ |
| Chế độ ghi | `EXEC_MODE=live` (vẫn gửi vào `EXEC_ENV=demo`) |
| Monitor bảo vệ | `MONITOR_ENABLED=true` (D-01 shadow: alert, chưa tự đóng) |

Luồng: mở UI → Copilot → ASK hỏi symbol → EXECUTE `/plan <SYMBOL> <giờ> <side>` → `/enter <planId>` → bấm **Xác nhận** → kiểm tra Vị thế.

Script mô phỏng đúng luồng này:

```powershell
$env:REAL_TOKEN = ...   # CONTROL_TOKEN, không log
$env:ORDER_SYMBOL = 'ADAUSDT'
node scripts/place-demo-order.mjs      # npm run order:demo
$env:POSITION_SYMBOL = 'ADAUSDT'
node scripts/verify-positions-ui.mjs   # npm run verify:position
```

Lưu ý vận hành:

- `POST /api/enter` với Binance trả `-4046 No need to change margin type.` là **thành công** (margin đã đúng); executor bỏ qua lỗi này, không chặn lệnh.
- `PlanStore.hydrate()` nạp lại plan đang mở từ bảng `plans` khi khởi động. Không có bước này, restart sẽ để vị thế trên sàn mà monitor coi là orphan và bỏ time-stop/checkpoint.
- Vị thế đóng thủ công (UI Binance hoặc tab Vị thế): tick monitor kế tiếp thấy `positionAmt=0` → hủy algo còn lại, đặt plan `CANCELLED`/`POSITION_CLOSED` và giải phóng risk. Đóng qua `/api/close` hoặc chat `đóng lệnh X` cũng đánh dấu plan ngay; không còn plan mồ côi.
- Mọi đường đóng đều ghi `trade_closed` với fill thật từ `/fapi/v1/userTrades` và funding từ `/fapi/v1/income`: `entry/exit/qty/r/pnlUsdt/feesUsdt/fundingUsdt/netPnlUsdt`, `source` (`monitor|manual|external|backfill`) và tối đa 50 `fills`. Nếu Binance chưa trả fill, record dùng giá mark và có thể backfill lại.
- **Nhãn lý do đóng (2026-12-13):** record có thêm `slAtClose`, `slOriginal`, `beMoved`, `tp1Filled`, `tp1FillQty`, `netR` (`net/riskUsdt`), `closedBy` (`algo|manual|unknown`). `inferCloseReason` so giá khớp với **SL hiện tại** (`managedSl`) nên đóng bởi SL đã dời là `TRAIL_SL` (nửa TP1 + trail = `TP1_TRAIL`), không còn bị gắn `EXTERNAL_CLOSE`/"Binance". Chỉ `closedBy=unknown` mới thực sự là đóng ngoài hệ thống; trang Vị thế hiển thị chip `SL/TP` cho `closedBy=algo`.
- **TP1 phải là fill, không phải chạm giá:** BE chỉ arm khi algo TP1 biến mất hoặc `userTrades` có fill ở/vượt TP1 (probe tối đa 1 lần/60s mỗi plan). Trail chỉ chạy khi `R >= 1` và buffer `0.5 ATR` (trước là 0.2) — LINK 13/12 bị chốt 0.42R vì BE arm khi TP1 chỉ chạm giá. `managedSl`/`beMoved`/`tp1Filled` được persist ngay khi đổi để restart không quên SL đã dời.
- Sau TP1, bộ bảo vệ đúng là **SL + TP2 (2 algo)**, không phải 3. Monitor nhận diện theo **role** (`sl`/`tp1`/`tp2`), chấp nhận SL hậu tố `-sl-v2`, `-sl-vN`; báo `SL_DUPLICATE` và hủy bớt nếu có 2 SL. Chỉ báo `SLTP_MISSING` khi thiếu role thật; alert cũ của symbol đã đóng được tự ack khi khởi động. Nút **Ack tất cả** ở trang Vị thế xoá alert chờ còn lại.
- **BE sau TP1**: TP1 khớp là xác nhận; monitor dời SL về hoà ngay ở tick kế tiếp (không chờ nến 15m đóng vượt TP1 — đó là lỗi làm SUI 12/12 mất phần lãi TP1). Sau đó trailing mới dùng closed bar/Donchian.
- **Dời SL an toàn**: trigger được round theo `tickSize` của **EXEC_ENV**; nếu giá mới đã ở phía kích hoạt, hoặc không đọc được tickSize, monitor **giữ SL cũ** và báo `SL_MOVE_SKIPPED` / `SL_MOVE_NO_FILTERS`. Sau một lần dời lỗi, nghỉ 5 phút trước khi thử lại (trước đây thử mỗi tick, cancel/restore liên tục và có lúc không còn SL). Nếu không đặt lại được SL cũ: alert `critical` `SL_RESTORE_FAILED`. Giá dời SL bị sàn từ chối vì precision (`-1111`, vd SOL 56.898 với tick 0.01) được **thử lại trên bước thô hơn** (×10, tối đa 2 lần), làm tròn **ra xa giá** để không bao giờ siết stop; alert `SL_PRECISION_RETRY`.
- **Hình học TP (2026-12-13):** `tp1 = min(1R, 0.7×P75)`, `tp2 = min(2R, P90)` qua `reachTargets()`; TP1 giữ **60%** khối lượng (`tp1Ratio 0.6`, trước là 40%) vì TP1 gần hơn và phải trả phần lớn R. Bucket `8-24h` tắt bằng `DISABLED_BUCKETS` (PF 0.17, avgR −0.29 trên 8 lệnh); horizon bị tắt không được `suggestHorizon` đề xuất.
- **SLTP_MISSING cần 2 tick liên tiếp** (30s) mới báo critical: demo `/openAlgoOrders` thỉnh thoảng trả danh sách thiếu, trước đây tạo 84 alert nhiễu trong 24h. Vẫn ack khi protection đủ.
- **Checkpoint D2-only**: 25% horizon (min 3h). Cắt khi nến 15m đã đóng vượt swing level ± buffer, hoặc `R < -CHECKPOINT_HARD_R` (mặc định 0.5). Thiếu bar/ATR/swing quá gần → **defer**, không cắt vì R; SL/time stop vẫn bảo vệ. Không còn `CHECKPOINT_MIN_R`.
- **Relaxed trader mode** (`RELAXED_TRADES=true`, local opt-in): ứng viên đạt `>= RELAXED_MIN_GATES` (mặc định 5/7) **luôn có ticket** dù hard gate/scenario fail; risk được floor `0.15%`, qty được bump lên minQty/minNotional, mọi gate fail vẫn nằm trong `reasons` và plan có `forced:true`. AI VETO/NO_TRADE chỉ là advisory khi tạo plan. Dùng `.env.local` (load trước `.env`, đã gitignore) để bật local; VPS giữ strict.
- **Format câu trả lời**: chat render Markdown an toàn (heading/bold/bullet/bảng/code); agent bắt buộc trả ticket dạng bảng + Vì sao + Rủi ro + Cách vào lệnh.
- **Cap exposure cùng phía**: `MAX_SAME_SIDE_POSITIONS` (mặc định 2; 0 = tắt). Chỉ đếm vị thế **LIVE**; lệnh LIVE thứ 3 cùng phía bị từ chối `SAME_SIDE_LIMIT`. Paper không tính. Lý do: 3 short mở trong 3 phút là **một** bet BTC-beta, không phải 3 lệnh độc lập.
- **Monitor backoff**: khi `getPositions`/`getOpenAlgos` lỗi (ban/timeout demo), monitor nghỉ 15s → 30s → 60s → 120s thay vì gọi mỗi 15s; SL/TP đặt trên sàn vẫn bảo vệ vị thế. Log `monitor_tick_failed` có `attempt` + `retryInMs`.
- Backfill lịch sử (7 ngày, bỏ qua symbol đang mở, chỉ ghi khi chưa có record đầy đủ): `npm run backfill:trades` (hoặc `npx tsx scripts/backfill-trades.mjs`). Analytics và export tự chọn record đầy đủ nhất theo `planId` nên không đếm trùng bản ghi tối thiểu cũ.
- `MONITOR_ENABLED=true` nhưng `actionsEnabled=false`: monitor cảnh báo, **không** tự đóng. SL/TP algo trên sàn vẫn bảo vệ vị thế.

## 0b. Chat agent (ASK/EXECUTE)

- `POST /api/chat` và `POST /api/chat/stream` dùng **agent tool-calling**: model tự chọn tool, code thực thi, lặp tối đa `AGENT_MAX_STEPS` (mặc định 10). Không còn rule-router theo keyword.
- Tool đọc: `scan`, `rank_plans`, `factpack`, `evaluate_plan`, `review_plan`, `knowledge_search`, `external_search`, `positions`, `risk`, `journal`.
- Tool ghi chỉ có ở EXECUTE: `create_plan`, `create_close_draft`, `create_enter_draft`. Không có tool confirm.
- Lịch sử: `GET /api/chat/sessions`, `GET /api/chat/sessions/:id`; summary dài hạn lưu trong `chat_sessions.meta.summary`.
- Khi hard gate fail, agent trả `ADVISORY_TICKET` (entry/SL/TP tham chiếu) kèm cảnh báo; **không** có planId, không thể vào lệnh.
- `rank_plans` quét universe **data env** (tín hiệu), áp env guard + spread/depth, loại symbol đang có vị thế, và chấm sâu tới 40 ứng viên nếu 24 đầu chưa có kèo usable. `create_plan` từ chối symbol đã có plan mở (`POSITION_EXISTS`).
- Bộ regression 100 câu (model thật, không mock):

```powershell
$env:CONTROL_TOKEN = ...       # token của app đang chạy
npm run test:chat100            # ghi out/chat-100.json; CHAT100_IDS=... để chạy lại case fail
```

### 0b.1 AI backend (chat + analyst/critic)

- App chỉ gọi `POST {AI_BASE_URL}/chat/completions`. Không có AI backend thì chat trả `AI_UNAVAILABLE`; plan bị chặn (`AI_NOT_APPROVED`) hoặc chỉ còn gate khi `AI_REVIEW_ENABLED=false`.
- Bridge dev/test có sẵn trong repo: `npm run ai:shim` (spawn `opencode run`, cần `opencode` trong PATH và đã `opencode auth login`).
  - Mặc định bind `127.0.0.1:8791`.
  - App chạy Docker trên Linux: `SHIM_HOST=0.0.0.0 SHIM_PORT=8791 node scripts/ai-shim.mjs` + firewall chỉ mở cho docker bridge, hoặc bind IP bridge (ví dụ `SHIM_HOST=172.17.0.1`).
  - `AI_BASE_URL=http://host.docker.internal:8791/v1`, `AI_API_KEY=local-shim` (giá trị bất kỳ; shim bỏ qua key trừ khi đặt `SHIM_TOKEN`).
- Provider thật (khuyến nghị cho VPS, không cần cài `opencode`): OpenRouter
  `AI_BASE_URL=https://openrouter.ai/api/v1`, `AI_API_KEY=<OPENROUTER_API_KEY>`;
  model OpenRouter, ví dụ `AI_MODEL_AGENT`/`AI_MODEL_ANALYST` = `deepseek/deepseek-v4.1-flash`, `AI_MODEL_CRITIC` = `tencent/hy4-flash`.
  Đổi model phải đặt trong `.env` vì `docker-compose.yml` nội suy các biến `AI_*`.
- Kiểm tra theo thứ tự:

```bash
# 1. bridge sống?
curl -sS http://127.0.0.1:8791/v1/models
# 2. container thấy bridge?
docker compose exec app node -e "fetch('http://host.docker.internal:8791/v1/models').then(r=>r.text()).then(console.log).catch(e=>console.error(e.cause||e))"
# 3. app thấy bridge?
curl -sS -H "x-control-token: $CONTROL_TOKEN" http://127.0.0.1:8787/api/ops/ai-health
# 4. health công khai có ai.configured
curl -sS http://127.0.0.1:8787/api/health
```

- Mã lỗi AI: `AI_UNREACHABLE` (DNS/refused/TLS — bridge chết hoặc sai địa chỉ), `AI_HTTP` (sai key/model; message kèm HTTP status), `AI_TIMEOUT`, `AI_EMPTY`, `AI_BAD_RESPONSE`. `AI_UNAVAILABLE` ở chat là lớp bọc cuối và giữ nguyên message gốc.
- `AI_REVIEW_ENABLED=false`: plan tạo không có `aiVerdict`, journal ghi `aiReviewEnabled:false`, reply chat có `GATE-ONLY (AI review tắt)`. Chỉ dùng khi không có AI; bật lại ngay khi `/api/ops/ai-health` ok.
- systemd (VPS, ví dụ):

```ini
[Unit]
Description=Market Copilot AI shim
After=network-online.target

[Service]
WorkingDirectory=/root/market-copilot
Environment=SHIM_HOST=0.0.0.0
Environment=SHIM_PORT=8791
Environment=OPENCODE_BIN=/usr/local/bin/opencode
ExecStart=/usr/bin/node scripts/ai-shim.mjs
Restart=always
RestartSec=5
User=root

[Install]
WantedBy=multi-user.target
```

## 0c. UI vị thế / log / báo cáo

- Trang `/journal` đã bỏ; dữ liệu trade vẫn nằm trong journal và API `/api/trades`, `/api/reports`.
- `/positions` có 4 tab: vị thế đang mở, giao dịch chờ khớp (lệnh limit + plan NEW), lịch sử vị thế (24h/7 ngày/30 ngày), lịch sử giao dịch (fill vào/ra). Mỗi bảng phân trang 10/20/50; checkbox **Hiện plan inactive** hoặc `Ctrl+A`.
- `/logs`: log ứng dụng trong bộ nhớ (2.000 dòng), lọc level/từ khoá, tự làm mới 3s.
- `/api/status` và `/api/orders` dùng cache stale-while-revalidate: trả snapshot cũ ngay, refresh Binance ở nền. Binance demo từ VPS thỉnh thoảng timeout 10–15s nhưng không còn chặn UI; cache bị xoá sau enter/close/confirm.
- `/reports`: cửa sổ 24h/7 ngày/30 ngày/3 tháng/6 tháng/1 năm; net PnL, ROI, win/loss, profit factor, Sharpe, MDD, TP1/SL rate, equity curve và PnL theo ngày.
- Quét thị trường lấy universe từ `SCAN_ENV` (mặc định `prod`/DATA_ENV), **không** dùng `EXEC_ENV`: tín hiệu không nên đốt rate-limit của demo. Env guard vẫn chặn symbol không tradeable ở exec env khi tạo plan/enter.

## 0d. Đăng nhập (một tài khoản)

- Lần đầu mở web, trang hiện **Tạo tài khoản quản trị**; tài khoản lưu trong `auth_users` với hash scrypt + salt, không lưu plaintext.
- Session nằm trong cookie `copilot_session` (HttpOnly, SameSite=Lax, mặc định 7 ngày). Đặt `AUTH_COOKIE_SECURE=true` khi chạy sau HTTPS.
- Script/API vẫn dùng `CONTROL_TOKEN` (`x-control-token` hoặc `?token=`) như cũ.
- Quên mật khẩu: xoá dòng trong `auth_users` (và `auth_sessions`) rồi mở lại web để tạo tài khoản mới; setup chỉ mở khi bảng rỗng.

## 1. Chuẩn bị

- Node >= 22.12, npm >= 10
- Docker Desktop / Docker Engine + Compose
- File `.env` (copy từ `.env.example`, không commit)

```bash
cp .env.example .env
npm install
```

## 2. Chạy local

```bash
docker compose up -d db
npm run migrate
npm run dev
```

UI dev:

```bash
npm run dev:web
```

- API: `http://127.0.0.1:8787`
- UI: `http://127.0.0.1:5173`
- Health: `GET /api/health`

## 3. Chạy Docker

```bash
docker compose up -d --build
docker compose logs -f app
```

Public (Caddy HTTPS):

```bash
docker compose --profile public up -d --build
```

Sửa `Caddyfile` từ `:80` sang domain thật trước khi public.

## 3b. SearXNG (G-06)

- Chạy cùng `docker compose up -d --build`; service `searxng` chỉ mở trong Docker network (`expose: 8080`), không publish ra ngoài.
- Cấu hình: `searxng/settings.yml` — `limiter: false`, `formats: [html, json]`, `public_instance: false`.
- Tài nguyên: 1 worker, không Redis, `mem_limit: 384m`, `cpus: "0.5"`.
- Kiểm tra:

```bash
docker compose logs -f searxng
docker compose exec app node -e "fetch('http://searxng:8080/search?q=bitcoin&format=json').then(r=>r.json()).then(j=>console.log(j.results?.length))"
```

- Nếu trả `SEARCH_NOT_CONFIGURED`: kiểm tra `SEARCH_PROVIDER=searxng` và `SEARCH_URL`.
- Nếu trả `SEARCH_UNAVAILABLE`: SearXNG chưa lên hoặc upstream chặn; xem log container.
- Không đặt key vào `searxng/settings.yml`; dùng `SEARXNG_SECRET` trong `.env`.

## 4. Migration

- App tự chạy migration khi start (`src/migrate.ts`).
- Chạy tay:

```bash
npm run migrate
```

- Migration idempotent; file đã áp dụng ghi vào `schema_migrations`.
- File `.sql` rỗng bị bỏ qua, không đánh dấu đã chạy.

## 5. Backup / restore

```bash
scripts/backup.sh
scripts/restore.sh backups/copilot-YYYYmmdd-HHMMSS.sql.gz
```

- Backup dùng `mysqldump` trong container `db`.
- Giữ 14 bản mới nhất trong `backups/`.
- Test restore mỗi tháng.

## 6. Kill switch

- Ưu tiên UI **Vận hành** (P7-05).
- API: `POST /api/ops/kill-switch` `{enabled, confirm}`.
- Kill switch dừng worker/monitor, chặn brief/scan mới.
- **Không** huỷ SL/TP đã đặt trên sàn, không xoá journal.

## 7. AI / OpenCode

- Model: `opencode-go/deepseek-v4.1-flash`, `opencode-go/hy4-flash`.
- Auth trên host/VPS:

```bash
opencode auth list
opencode models | grep opencode-go
```

- Container: import auth bằng `opencode auth export` / `auth import`; không bake key vào image.
- Timeout: 25s/model, 45s tổng; lỗi → rule-based.
- Không log prompt chứa secret; log token/cost/latency.

## 8. Troubleshooting

| Hiện tượng | Xử lý |
|---|---|
| `caching_sha2_password` / `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` | Đã bật `allowPublicKeyRetrieval` cho DB trong mạng Docker. Nếu DB ở ngoài, dùng TLS. |
| App restart liên tục | `docker compose logs app`; thường do DB chưa healthy hoặc sai `DB_*`. |
| UI trả `ui_not_built` | `npm run build:web` hoặc build lại image. |
| Port 3306 bận | Đổi port trong `docker-compose.yml` hoặc tắt MySQL local. |
| SSE bị buffer | Giữ `flush_interval -1` trong Caddy; header `X-Accel-Buffering: no`. |
| `-4120` khi đặt STOP/TP | Dùng `/fapi/v1/algoOrder` + `triggerPrice`, không dùng `/fapi/v1/order` + `stopPrice`. |
| `-1102` thiếu `triggerPrice` | Algo conditional bắt buộc có `triggerPrice`; kiểm tra payload trước khi gửi, không retry mù. |
| Gap TradFi ngoài giờ | Chỉ LIMIT, không mở entry mới ngoài US session 14:30–21:00 UTC; giữ SL/TP đã đặt, đóng tay nếu cần. |
| Không thấy TP/SL | Ưu tiên `/fapi/v1/openAlgoOrders`; UI TP/SL có thể chỉ hiện 1 TP. |
| `Invalid symbol` (BZ…) | Symbol không có trên demo; lấy universe từ `demo-fapi`, không hardcode. |
| `minNotional`/step lỗi | Đọc filter từng symbol; demo có thể khác production (ETH từng 20, SOL 5). |
| Entry limit khớp một phần | Huỷ phần còn lại; đặt SL/TP theo `filled_qty` hoặc đóng phần nhỏ. |
| Position=0 nhưng còn TP/SL | Cancel toàn bộ algo orders của symbol; alert nếu lặp lại. |
| MARKET trượt giá tradfi | Dùng LIMIT; kiểm tra depth/spread; log slippage vs ticket. |
| `npm run dev` không đọc `.env` | `src/config.ts` tự load `.env` nếu có; kiểm tra file tồn tại. |
| SearXNG `SEARCH_UNAVAILABLE` | `docker compose ps searxng`; kiểm tra `SEARCH_URL=http://searxng:8080/search?q={query}&format=json`; xem log container. |
| SearXNG không trả JSON | `searxng/settings.yml` phải có `search.formats: [html, json]`; restart container sau khi sửa. |
| TypeScript lỗi sau update | `npm run typecheck`; kiểm tra version Node >= 22.12. |

## 9. Binance rate limit (418) và cache nến

- Mọi request REST (public + signed) đi qua `BinanceLimiter`: bucket **1200 weight/phút** mỗi host
  (`BINANCE_WEIGHT_PER_MINUTE`), trần **10 request/giây** (`BINANCE_MAX_RPS`), ưu tiên
  `high` (đặt/huỷ lệnh) > `normal` (factpack/plan) > `low` (scan).
- Gặp **418**: không retry, scan dừng ngay, ban được lưu vào bảng `rate_limits` và chặn mọi
  request đến hết hạn — kể cả sau khi restart. Kiểm tra `GET /api/ops/monitor` → `rate.prod|demo`.
- Nến 1h được lưu trong bảng `candles`; scan đọc DB, chỉ tải đuôi khi có nến mới đóng
  (`limit=2` → weight 1). Lần đầu vẫn backfill ~240 nến/symbol, sau đó gần như 0 request.
- Giá live lấy qua WebSocket (`STREAM_WS_ENABLED=true`), positions poll mỗi 3s
  (`POSITIONS_POLL_MS`); REST chỉ là fallback có giãn cách.
- Nếu bị ban: **không xoá** dòng `rate_limits`; chờ hết hạn hoặc đổi IP. Xoá dòng đó sẽ khiến
  app thử lại ngay và có thể kéo dài ban.

## 10. Bảo mật

- Không commit `.env`, key, token.
- Key Binance demo: Futures trading, không withdrawal, IP whitelist.
- Public: HTTPS + basic auth/2FA, `CONTROL_TOKEN` mạnh.
- Kiểm tra `docker image inspect` không chứa secret.
