# TASK — MARKET COPILOT

> Breakdown thực thi của `docs/PLAN.md`. Khi có xung đột, **PLAN.md là nguồn chuẩn**.
> Trạng thái: `[ ]` chưa làm · `[~]` đang làm · `[x]` xong · `[!]` blocked.
> Cập nhật trạng thái + ghi chú sau mỗi task.

## 0. Quy ước chung

### 0.1 Definition of Done (DoD)
- [ ] Chạy được bằng `docker compose up` (hoặc `npm run dev` khi dev).
- [ ] `node --test` xanh; không skip test không có lý do.
- [ ] `npm run build` + `npm run typecheck` + `npm run test:web` xanh.
- [ ] Mọi con số hiển thị có timestamp + nguồn — PLAN §1.5.
- [ ] UI tiếng Việt; lỗi hiện lý do, không im lặng.
- [ ] Không auto-trade; chỉ đặt lệnh sau confirm — PLAN §1.4.
- [ ] Risk 1%/lệnh, cap notional/margin đúng — PLAN §10.5.
- [ ] Có audit DB cho brief/order/chat/scan — PLAN §6, §13.
- [ ] Không log key/secret; `.env` không bake vào image — PLAN §13.

### 0.2 Lệnh kiểm tra
```bash
docker compose up -d db
npm run dev
npm run build
npm run typecheck
node --test
npm run test:web
docker compose up -d --build
curl http://127.0.0.1:8787/api/health
```

### 0.3 Thứ tự & ước lượng
| Phase | Nội dung | TG | Phụ thuộc |
|---|---|---|---|
| P-1 | Chuẩn bị key, môi trường, model ID | 0.5 ngày | — |
| P0 | Nền tảng: Docker multi-stage, MySQL, Fastify/TS, web Svelte/Vite, Binance client, universe, health | 3–4 ngày | P-1 |
| P1 | Classifier 4 khung + watchlist + Tổng quan | 3 ngày | P0 |
| P2 | Chi tiết symbol: lightweight-charts, flow, levels | 3–4 ngày | P1 |
| P3 | News + events + blackout | 2 ngày | P1 |
| P4 | AI router + brief + guardrails | 2–3 ngày | P1, P3 |
| P4b | Copilot 3 chế độ + Adaptive Playbook Engine + chat streaming + widget | 6–7 ngày | P4 |
| P5 | Vị thế + monitor + alert | 2–3 ngày | P4 |
| P6 | Execution: ticket, confirm, SL/TP, fail-safe | 3–4 ngày | P5 |
| P7 | Journal + analytics + retention/backup + hardening + Ops | 3–4 ngày | P6 |
| **Tổng** | | **~6 tuần (27–35 ngày)** | |

### 0.4 Nguyên tắc test
- Unit: deterministic, fixture cố định.
- Integration: Binance demo, size tối thiểu.
- E2E: UI → API → DB → SSE.
- Không bao giờ test bằng tiền thật.

---

## P-1. Chuẩn bị

### P-1.1 · Key demo + `.env`
- **Giải thích:** Tạo API key trên Binance Demo, bật Futures trading, tắt withdrawal, whitelist IP; điền `.env` local. Key không gửi qua chat, không commit.
- **Tham chiếu:** PLAN §13, §16.
- **Yêu cầu:**
  - `.env` có `DB_PASSWORD`, `DB_ROOT_PASSWORD`, `BINANCE_API_KEY`, `BINANCE_API_SECRET`, `OPENROUTER_API_KEY`, `CONTROL_TOKEN`.
  - Key demo chỉ đọc + trade, không withdrawal, IP whitelist.
  - `.env.example` liệt kê tên biến, không có giá trị thật.
- **Checklist test:**
  - [ ] Gọi `/fapi/v2/account` bằng key demo thành công.
  - [ ] Key không xuất hiện trong `docker image inspect` / log.
  - [ ] `.env` nằm trong `.gitignore`.
- **Kết quả:** Môi trường demo sẵn sàng, không lộ secret.
- **Ghi chú:** Nếu chưa có key, P0 vẫn chạy được với dữ liệu public; execution để sau.

### P-1.2 · Xác minh model & môi trường chạy
- **Giải thích:** Chốt model ID thật cho Analyst/Fast/Intent, chốt chạy local Docker trước, VPS sau.
- **Tham chiếu:** PLAN §7, §16.
- **Yêu cầu:**
  - Chạy `opencode models` xác nhận DeepSeek V4.1 Flash 1017 và Hy4 Flash.
  - Đã xác minh 08/12/2026: `opencode-go/deepseek-v4.1-flash` (Analyst), `opencode-go/hy4-flash` (Fast/Intent).
  - Ghi lại ID thật vào config, không dùng tên hiển thị mơ hồ.
  - Chốt Node 22, MySQL 8.4, cổng `127.0.0.1:8787`.
- **Checklist test:**
  - [ ] Gọi thử 1 prompt ngắn qua từng model, có latency.
  - [ ] Config đọc được từ `.env`/file, không hardcode key.
- **Kết quả:** Bảng model ID + môi trường chốt trong config.
- **Ghi chú:** OpenRouter để trống nếu chưa có key; router bỏ qua.

---

## P0. Nền tảng

### P0-01 · Scaffold + Docker Compose (Fastify + Svelte)
- **Giải thích:** Dựng repo Node 22 + Fastify + TypeScript, web Svelte 5 + Vite, Dockerfile multi-stage, compose 3 service app/db/caddy.
- **Tham chiếu:** PLAN §4, §5, §13.
- **Yêu cầu:**
  - `app` Fastify + TS; `web/` Svelte 5 + Vite build ra `public/`.
  - Dockerfile multi-stage: web build → app build → runtime node:22-alpine chỉ prod deps.
  - `db` MySQL 8.4, volume `db_data`, healthcheck `mysqladmin ping`.
  - `caddy` optional ở dev; app chỉ bind `127.0.0.1:8787`.
  - `depends_on: service_healthy`, `restart: unless-stopped`.
- **Checklist test:**
  - [ ] `docker compose config` không lỗi.
  - [ ] `docker compose up -d --build` → app + db healthy.
  - [ ] `GET /api/health` trả 200; `public/index.html` tồn tại.
  - [ ] `npm run build` + `npm run typecheck` xanh.
  - [ ] Xoá volume rồi up lại vẫn tạo DB sạch.
- **Kết quả:** Hệ thống 2–3 container chạy được, UI static build sẵn.
- **Ghi chú:** Không copy source/devDeps web vào image cuối; Caddy chỉ bật khi public.

### P0-02 · MySQL schema + migrations + backup
- **Giải thích:** Tạo schema đầy đủ, migration idempotent, retention và backup/restore.
- **Tham chiếu:** PLAN §6, §13.
- **Yêu cầu:**
  - Bảng: `symbols`, `candles`, `news`, `events`, `briefs`, `orders`, `trades`, `alerts`, `equity_snapshots`, `settings`, `schema_migrations`, `chat_sessions`, `chat_messages`, `scan_runs`.
  - `utf8mb4`, collation `utf8mb4_0900_ai_ci`, InnoDB, thời gian epoch ms UTC.
  - `briefs` có `intent`, `verdict`, `scan_id`; `orders` có unique `client_order_id`.
  - Retention đúng §6; backup hằng ngày giữ 14 bản; script restore có kiểm tra.
- **Checklist test:**
  - [ ] Chạy migration 2 lần liên tiếp không lỗi, không nhân đôi bảng.
  - [ ] `SHOW TABLES` đủ danh sách; kiểm tra charset/collation.
  - [ ] `mysqldump` → restore sang DB trống → số dòng khớp.
  - [ ] Job retention dry-run báo đúng bảng/số dòng.
- **Kết quả:** Schema + migration + backup/restore chạy được.
- **Ghi chú:** `trades`, `equity_snapshots` giữ vĩnh viễn.

### P0-03 · Binance demo client
- **Giải thích:** Client REST + WS tới `demo-fapi.binance.com`, ký request, đồng bộ thời gian, retry/backoff, theo dõi weight.
- **Tham chiếu:** PLAN §1.1, §5, §13, §14.
- **Yêu cầu:**
  - Hỗ trợ public + signed request, WS reconnect.
  - Backoff khi 429/418; không retry mù lệnh đặt.
  - Mask key/secret trong log; không log payload ký.
  - Theo dõi weight/phút, cảnh báo khi gần 2400.
- **Checklist test:**
  - [ ] `/fapi/v1/time` lệch server < 1s.
  - [ ] Signed request thành công; sai chữ ký trả lỗi rõ.
  - [ ] Giả lập 429 → backoff, không spam.
  - [ ] WS drop → tự reconnect, không mất trạng thái.
- **Kết quả:** Module client dùng chung cho market data + execution.
- **Ghi chú:** Execution chỉ dùng client này, không gọi HTTP rải rác.

### P0-04 · Universe crypto + tradfi + session
- **Giải thích:** Dựng universe cố định crypto và screen tradfi động theo volume; lưu lịch phiên vì contract không cùng giờ với underlying.
- **Tham chiếu:** PLAN §3, §6.
- **Yêu cầu:**
  - Crypto: `BTCUSDT, ETHUSDT, BNBUSDT, ZECUSDT, SOLUSDT`.
  - Tradfi: `contractType=TRADIFI_PERPETUAL`, quoteVolume ≥ 50M, loại mới < 7 ngày, premarket/illiquid, sort volume, cap 25.
  - Lấy `exchangeInfo` + ticker từ **cùng môi trường** đang chạy (demo). Demo hiện ~47 tradfi, có thể <25; không trộn production, không hardcode symbol (BZUSDT có production nhưng không có demo).
  - Lưu `contractStatus`, `sessionProfile` (`COMMODITY_24_5` / `EQUITY_24_7` / `ASIA_EQUITY_SESSION`), `underlyingSession`, `offHoursPricing`, `sessionSource`, `sessionUpdatedAt`.
  - Lịch/ngày lễ trong `settings.tradfiSessions`; refresh universe 1h, `contractStatus` mỗi 1 phút.
  - Commodity 24/5 (Sun 18:00 ET → Fri 17:00 ET); equity/ETF 24/7; `contractStatus=TRADING` không đủ để coi là underlying mở.
  - Đọc `tickSize/stepSize/minNotional` **từng symbol** (demo có thể khác: ETH từng 20 USDT, SOL 5 USDT).
- **Checklist test:**
  - [ ] Trả đúng 5 crypto, tradfi ≤ 25.
  - [ ] Symbol mới < 7 ngày không lọt.
  - [ ] Volume thấp hơn 50M không lọt.
  - [ ] Refresh không làm mất symbol đang có vị thế.
  - [ ] Commodity cuối tuần → session `weekend`, no entry.
  - [ ] Equity ngoài giờ → `offHours=1`, pricing `ewma`.
  - [ ] Đổi DST/ngày lễ không sai session.
  - [ ] Universe khớp demo; BZ vắng mặt → báo no_symbol, không crash.
  - [ ] minNotional/step/tick đúng per symbol.
- **Kết quả:** `/api/universe` + session metadata + filters per symbol.
- **Ghi chú:** `contractStatus=TRADING` chỉ nói contract mở; phải kiểm tra `sessionPolicy` và môi trường demo.

### P0-05 · Health, logging, kill switch
- **Giải thích:** Healthcheck sâu (DB + độ mới dữ liệu), log rotate, kill switch dừng worker/brief nhưng không huỷ SL/TP.
- **Tham chiếu:** PLAN §5, §13.
- **Yêu cầu:**
  - `/api/health`: DB ping + tuổi snapshot; trả 503 nếu stale.
  - Log có level, timestamp, request id; rotate theo size/ngày.
  - Kill switch chặn brief/scan mới, dừng monitor; không xoá journal/SL/TP.
- **Checklist test:**
  - [ ] DB down → health 503 kèm lý do.
  - [ ] Snapshot cũ > 60s → health cảnh báo.
  - [ ] Bật kill switch → brief bị chặn, monitor dừng, SL/TP còn nguyên.
- **Kết quả:** Vận hành cơ bản an toàn.
- **Ghi chú:** Kill switch phải có endpoint + biến môi trường dự phòng.

### P0-06 · Web foundation (Svelte 5 + Vite + TS)
- **Giải thích:** Dựng `web/` Svelte 5 + Vite + TypeScript, router, layout, design tokens, API client, SSE client; build ra `public/`.
- **Tham chiếu:** PLAN §1.6, §4, §9.
- **Yêu cầu:**
  - Vite build static → `public/`; `npm run build` + `npm run typecheck` xanh.
  - Router 8 route + URL params (`/symbol/:sym`, `/ticket/:id`, `/copilot?session=`); deep link/back giữ state.
  - Layout + CSS tokens; component ticket/chat/table; drawer + modal dùng chung.
  - Root layout có slot chat widget toàn cục (FAB) ngoài router; ẩn ở `/copilot`.
  - API client có `x-control-token`; SSE client cho GET stream và POST chat (`fetch` + `ReadableStream`).
  - Không dùng `{@html}` cho output AI; render theo block schema.
- **Checklist test:**
  - [ ] `npm run build` tạo `public/index.html` + assets.
  - [ ] `svelte-check`/`tsc --noEmit` 0 lỗi.
  - [ ] Điều hướng 8 route không reload; SSE reconnect không trùng message.
  - [ ] Deep link/refresh giữ symbol/ticket/session; back/forward đúng.
  - [ ] Drawer/modal mở không reload; Esc đóng.
  - [ ] FAB mount ngoài router; đổi trang không reload/unmount.
  - [ ] Bundle report: không có UI kit ngoài `lightweight-charts`.
- **Kết quả:** Nền UI build được, sẵn sàng gắn API.
- **Ghi chú:** Không SSR/Next; SPA + static. Fastify/Caddy serve `public/`.

---

## P1. Classifier + Tổng quan

### P1-01 · Ingest nến 15m/1h/4h/8h/1d
- **Giải thích:** Tải và lưu nến cho toàn universe, đánh dấu nến đã đóng, upsert không trùng.
- **Tham chiếu:** PLAN §4, §6, §0.
- **Yêu cầu:**
  - Backfill tối thiểu 300 nến/khung; cập nhật ≤ 60s.
  - `closed=1` chỉ khi nến đã đóng; nến đang chạy không dùng để chấm.
  - Upsert theo `(symbol, tf, open_time)`.
- **Checklist test:**
  - [ ] Số nến mỗi khung đủ; không trùng PK.
  - [ ] Nến mới nhất khớp API tại thời điểm test.
  - [ ] Restart không mất dữ liệu, không tải trùng.
- **Kết quả:** `candles` đầy đủ, sẵn sàng cho classifier.
- **Ghi chú:** Rate limit: ~120 lượt klines/phút, weight ~240.

### P1-02 · Classifier 4 khung + regime
- **Giải thích:** Phân loại trend/range, hướng, độ mạnh, alignment trên 1h/4h/8h/1d bằng code.
- **Tham chiếu:** PLAN §0.2, §4, §12.
- **Yêu cầu:**
  - Mỗi khung: trend/range + hướng + score; alignment 0–4.
  - Dùng EMA/swing/ATR; ngưỡng viết ra config, không magic number rải rác.
  - Stale flag nếu nến cuối quá cũ.
- **Checklist test:**
  - [ ] Bộ golden vector (uptrend/downtrend/range) khớp kết quả tay.
  - [ ] Alignment đúng khi 3/4 hoặc 4/4 cùng hướng.
  - [ ] Không đổi kết quả khi chạy lại cùng dữ liệu.
- **Kết quả:** Hàm classify + unit test.
- **Ghi chú:** Không để AI phân loại; AI chỉ đọc kết quả.

### P1-03 · Watchlist API + trang Tổng quan
- **Giải thích:** API watchlist và UI 30 symbol với badge 4 khung, alignment, regime, funding/OI, sự kiện kế.
- **Tham chiếu:** PLAN §8, §9.1, §0.
- **Yêu cầu:**
  - `GET /api/watchlist` trả snapshot + timestamp + stale.
  - UI cập nhật qua SSE, không reload toàn trang.
  - Nút **Quét kèo** mở Copilot chế độ scan (placeholder tới P4b).
  - Hiện session/off-hours badge cho tradfi (commodity weekend, equity EWMA).
- **Checklist test:**
  - [ ] 30 symbol hiển thị ≤ 60s sau khởi động.
  - [ ] Badge/score khớp API.
  - [ ] Mất SSE → reconnect, không nhân đôi dòng.
  - [ ] Commodity weekend hiện badge; equity off-hours hiện EWMA.
- **Kết quả:** Trang Tổng quan dùng được.
- **Ghi chú:** Chưa cần đẹp; ưu tiên đúng số.

### P1-04 · Snapshot in-memory + freshness
- **Giải thích:** Giữ dữ liệu nóng trong RAM để screener/UI đọc nhanh, có cơ chế rebuild khi restart.
- **Tham chiếu:** PLAN §4, §5.
- **Yêu cầu:**
  - Snapshot gồm giá, 4TF, regime, levels, flow, funding/OI, news gần.
  - TTL/refresh 60s; đánh dấu stale theo từng phần.
  - Rebuild từ DB/API sau restart.
- **Checklist test:**
  - [ ] Đọc snapshot < 10ms.
  - [ ] Restart → snapshot đầy đủ trong ≤ 60s.
  - [ ] Stale < 1% thời gian chạy 1h.
- **Kết quả:** Lớp dữ liệu nóng ổn định.
- **Ghi chú:** Không cache vị thế ở đây; vị thế đọc trực tiếp API.

---

## P2. Chi tiết symbol

### P2-01 · API symbol detail
- **Giải thích:** API trả nến, levels, flow, news/events, classifier cho 1 symbol.
- **Tham chiếu:** PLAN §8, §9.2.
- **Yêu cầu:**
  - `GET /api/symbol/:sym` + `/candles?tf=&limit=`.
  - Trả đủ timestamp/nguồn; 404 rõ nếu ngoài universe.
  - Cache ngắn, không chặn request khác.
- **Checklist test:**
  - [ ] Load < 1s với 300 nến.
  - [ ] Số liệu khớp bảng `candles`.
  - [ ] Symbol lạ trả 404, không crash.
- **Kết quả:** API cho trang chi tiết.
- **Ghi chú:** Depth chỉ tải khi user mở symbol.

### P2-02 · Chart lightweight-charts + 4 khung
- **Giải thích:** Dùng `lightweight-charts` vẽ nến, EMA, swing; panel 4 khung.
- **Tham chiếu:** PLAN §9.2, §1.6.
- **Yêu cầu:**
  - Bọc `lightweight-charts` thành component Svelte; không tự vẽ canvas.
  - Đổi TF không reload trang; tooltip giá/thời gian; marker swing/level.
  - Dispose chart khi rời trang, không leak.
- **Checklist test:**
  - [ ] Nến khớp dữ liệu API.
  - [ ] Đổi 1h/4h/8h/1d đúng, không reload.
  - [ ] Resize đúng; rời trang không còn listener.
- **Kết quả:** Chart nến nhanh, có crosshair/marker.
- **Ghi chú:** Bundle ~45KB; không thêm chart library khác.

### P2-03 · Levels/structure/flow + nút Đề xuất
- **Giải thích:** Hiển thị vùng hỗ trợ/kháng cự, cấu trúc, flow; nút Đề xuất gọi brief.
- **Tham chiếu:** PLAN §9.2, §4.
- **Yêu cầu:**
  - Levels từ swing/volume; structure từ đỉnh/đáy; flow từ funding/OI/depth.
  - Nút Đề xuất truyền symbol + horizon mặc định.
  - Trạng thái loading/lỗi rõ ràng.
  - Session badge + pricing mode (live/EWMA) cạnh chart.
- **Checklist test:**
  - [ ] Levels khớp tính tay trên 2 symbol.
  - [ ] Nút gọi đúng `POST /api/brief`.
  - [ ] Lỗi API hiện thông báo, không treo UI.
  - [ ] Session/pricing hiện đúng theo symbol.
- **Kết quả:** Trang chi tiết hoàn chỉnh.
- **Ghi chú:** Chưa cần ticket; P4 mới có.

---

## P3. News + events + blackout

### P3-01 · News ingest + dedupe
- **Giải thích:** Tự viết RSS parser, gom tin, gắn tier/impact/sentiment, dedupe.
- **Tham chiếu:** PLAN §6, §7, §14.
- **Yêu cầu:**
  - Parser RSS/Atom không thêm dependency.
  - Dedupe hash `link+title`; lưu `symbols JSON`.
  - Chỉ tag tin **mới** sau dedupe + pre-filter; tier 3 chỉ lưu link, không gọi AI.
  - Impact/sentiment dùng Fast model, fallback lexicon.
  - Batch 20–40 tin/call; summary ≤500 ký tự; schema ngắn; không gửi cả bài.
  - Cache hash vĩnh viễn; cap 1.500 tin/ngày hoặc $1/ngày; vượt → lexicon.
  - Log số tin/cost mỗi lần tag; dashboard cảnh báo 70% budget.
- **Checklist test:**
  - [ ] Cùng tin từ 2 nguồn chỉ lưu 1.
  - [ ] Tin thiếu link vẫn có ID ổn định.
  - [ ] Tin đã tag không bị tag lại (0 token).
  - [ ] Batch 20–40 tin trả JSON hợp lệ; sai → repair 1 lần.
  - [ ] Vượt cap → lexicon, không gọi AI.
  - [ ] Model lỗi → lexicon vẫn gắn nhãn.
- **Kết quả:** Bảng `news` có dữ liệu sạch.
- **Ghi chú:** Tin chỉ là filter, không phải tín hiệu vào lệnh. Đo thực tế: batch 5 tin ~500–650 input token + 0,7–2,3k reasoning (Phụ lục D).

### P3-02 · Events + blackout
- **Giải thích:** Lịch sự kiện FOMC/CPI/NFP/earnings/EIA/OPEC và cửa sổ blackout.
- **Tham chiếu:** PLAN §6, §10.5, §7 (Horizon).
- **Yêu cầu:**
  - Chuẩn hoá timezone về UTC; impact low/medium/high.
  - Blackout = `max(4h, horizon + 30 phút)` trước tin high impact.
  - API trả sự kiện kế + trạng thái blackout.
- **Checklist test:**
  - [ ] Blackout đúng với horizon 2–3h và 12h.
  - [ ] Sự kiện qua giờ tự hết blackout.
  - [ ] Không chặn nhầm tin low impact.
- **Kết quả:** Guardrail thời gian hoạt động.
- **Ghi chú:** Cần nguồn lịch đáng tin; ghi rõ nguồn.

### P3-03 · UI news/events + banner blackout
- **Giải thích:** Panel tin/sự kiện, banner cảnh báo khi đang blackout.
- **Tham chiếu:** PLAN §9.2.
- **Yêu cầu:**
  - Hiện timestamp + nguồn + tier.
  - Banner blackout chặn nút Đề xuất/Quét kèo.
  - Link mở tab mới, không mất trạng thái.
- **Checklist test:**
  - [ ] Tin mới nhất lên đầu.
  - [ ] Blackout → nút bị khoá kèm lý do.
  - [ ] Không có tin → empty state rõ.
- **Kết quả:** Người dùng thấy bối cảnh trước khi hỏi.
- **Ghi chú:** Không auto-refresh quá 60s/lần.

---

## P4. AI router + brief

### P4-01 · Router + connectors + schema
- **Giải thích:** Router opencode → openrouter → rule-based; schema + 1 repair; timeout 25s/model, 45s tổng; budget ngày.
- **Tham chiếu:** PLAN §7.
- **Yêu cầu:**
  - Analyst: DeepSeek → Hy4; Fast: Hy4 → DeepSeek.
  - Lưu connector/model/latency/cost vào `briefs`.
  - Gọi headless bằng `opencode run --standalone --format json`; parse event `text` + `step_finish`.
  - Dùng agent tối giản (system ngắn, permissions deny) để giảm input từ ~9,8k xuống ~0,4–0,7k token.
  - Budget $5/ngày; hết budget → rule-based; opencode-go cost=0 → theo dõi token/quota riêng.
- **Checklist test:**
  - [ ] Ép lỗi model chính → fallback đúng thứ tự.
  - [ ] Timeout 25s/model, tổng ≤ 45s.
  - [ ] JSON sai → 1 repair; vẫn sai → rule-based.
  - [ ] Parse được `text` + `tokens.cost`; strip `<think:…>` nếu có.
  - [ ] Agent tối giản chạy trong container, input ≤ 1k token/prompt ngắn.
- **Kết quả:** Lớp AI ổn định, có audit.
- **Ghi chú:** Không retry vô hạn; retry 1 lần. Kết quả kiểm chứng Docker: Phụ lục D.

### P4-02 · Brief input builder
- **Giải thích:** Dựng input deterministic cho AI: 4TF, regime, levels, flow, news/events, portfolio, horizon.
- **Tham chiếu:** PLAN §7, §10, §1.2.
- **Yêu cầu:**
  - Input có timestamp từng phần; không để AI tự lấy số.
  - Kèm ràng buộc risk/portfolio hiện tại.
  - Horizon mặc định 240 nếu thiếu.
- **Checklist test:**
  - [ ] Input khớp snapshot tại thời điểm gọi.
  - [ ] Có đủ trường bắt buộc; thiếu → lỗi rõ.
  - [ ] Không chứa key/secret.
- **Kết quả:** Input ổn định, tái lập được.
- **Ghi chú:** Log hash input để audit.

### P4-03 · Brief output + guardrails
- **Giải thích:** Chuẩn hoá output, kiểm risk, từ chối kèo vi phạm, fallback rule-based.
- **Tham chiếu:** PLAN §7, §10.5.
- **Yêu cầu:**
  - Ticket có entry/SL/TP/qty/risk/R:R/invalidation/horizon.
  - Chặn nếu R:R < 1.3, SL ngoài biên, vượt risk/portfolio.
  - Lý do từ chối cụ thể, lưu `guardrails_json`.
- **Checklist test:**
  - [ ] Kèo vi phạm bị chặn 100%.
  - [ ] Kèo hợp lệ qua guardrail, số khớp tính tay.
  - [ ] Fallback rule-based vẫn tạo ticket hợp lệ.
- **Kết quả:** Brief an toàn, không vượt risk.
- **Ghi chú:** `status` giữ ok/rejected/fallback/error.

### P4-04 · Brief UI + audit
- **Giải thích:** Hiển thị ticket, nút xác nhận (placeholder), lưu audit.
- **Tham chiếu:** PLAN §8, §9.3, §6.
- **Yêu cầu:**
  - Ticket hiện đủ trường + cảnh báo guardrail.
  - Nút xác nhận khoá nếu R:R < 1.3.
  - Lưu `briefs` đầy đủ input/output/guardrails.
- **Checklist test:**
  - [ ] Ticket hiển thị khớp JSON.
  - [ ] Nút khoá đúng trường hợp.
  - [ ] Audit đọc lại được từ DB.
- **Kết quả:** Luồng brief end-to-end (chưa đặt lệnh).
- **Ghi chú:** Nút xác nhận thật thuộc P6.

---

## P4b. Copilot 3 chế độ

### P4b-01 · Intent router + horizon
- **Giải thích:** Phân loại scan/analyze/explain bằng rule trước, Fast model khi không chắc; khoá intent; trích horizon.
- **Tham chiếu:** PLAN §7 (Copilot, Horizon).
- **Yêu cầu:**
  - Rule: symbol regex, từ khoá kèo/vào vs là gì/tại sao.
  - Không chắc → Fast model + schema; vẫn sai → hỏi lại.
  - "giữ 2–3 tiếng" → 120–180; thiếu → 240; < 60 → từ chối; > 2880 → position/manual, không auto scan.
- **Checklist test:**
  - [ ] 20 câu mẫu phân loại đúng.
  - [ ] Intent không đổi giữa các lượt.
  - [ ] Horizon parse đúng 5 kiểu câu.
- **Kết quả:** Router ổn định, ít tốn AI.
- **Ghi chú:** Log intent + lý do phân loại.

### P4b-02 · Screener + chọn 1 kèo
- **Giải thích:** Quét universe, hard-gate, chấm điểm, chọn đúng 1 kèo, trả alternates.
- **Tham chiếu:** PLAN §7 (scan), §10.6.
- **Yêu cầu:**
  - Gate: alignment, `playbook.minRR`, TP1 ≤0,7×P75(range), SL theo horizon, blackout, tradfi `contractStatus` + `sessionPolicy`, portfolio (max 3; 2 cùng hướng/factor; risk ≤3%; notional ≤200%; margin ≤50%), daily-loss.
  - Off-hours tradfi: chỉ LIMIT, size 0.5%; commodity weekend/holiday = no entry; không entry ±15 phút quanh mở cửa.
  - Scoring theo bảng §7; hoà ưu tiên thanh khoản.
  - Không kèo → `no_trade`, không gọi AI.
- **Checklist test:**
  - [ ] Fixture 30 symbol → đúng thứ hạng kỳ vọng.
  - [ ] Không lọt kèo vi phạm gate.
  - [ ] Scan ≤ 45s; không AI khi no_trade.
  - [ ] Commodity weekend/holiday → `no_trade`.
  - [ ] Equity off-hours → chỉ LIMIT, size 0.5%, ticket có `offHours`.
- **Kết quả:** 1 kèo + lý do loại.
- **Ghi chú:** Lưu `scan_runs` để calibration sau.

### P4b-03 · Chat API SSE + persist
- **Giải thích:** Endpoint chat stream, trả response typed, lưu hội thoại; không có quyền đặt lệnh.
- **Tham chiếu:** PLAN §8, §6, §10.6.
- **Yêu cầu:**
  - `POST /api/chat` SSE: `stage` → `delta` → `ticket/facts` → `done|error`.
  - Final theo schema chung; chỉ chứa `ticketId`, không order.
  - Lưu `chat_sessions`, `chat_messages`.
- **Checklist test:**
  - [ ] Stream không rò format; client parse được.
  - [ ] Mất kết nối giữa stream → không treo.
  - [ ] Chat không gọi execution (test mock).
- **Kết quả:** API chat hoạt động.
- **Ghi chú:** Auth `x-control-token` như API khác.

### P4b-04 · Trang Copilot
- **Giải thích:** UI chat Svelte 5: streaming, lịch sử phiên, ticket inline, panel nguồn.
- **Tham chiếu:** PLAN §9.7, §9.1, §8.
- **Yêu cầu:**
  - 3 chip: kèo tốt nhất / phân tích symbol / hỏi kiến thức.
  - Streaming `stage`/`delta`; stop/retry; auto-scroll có kiểm soát.
  - Lịch sử phiên, tạo phiên mới; ticket inline có countdown xác nhận (P6 nối).
  - Ticket inline và drawer `/ticket/:id` dùng cùng component/`ticketId`; không auto-navigate.
  - Confirm modal: summary, countdown, drift/off-hours, nút làm mới khi hết hạn.
  - Danh sách phiên có deep link `/copilot?session=...`; widget "Xem tất cả phiên" mở đúng danh sách.
  - Ticket card hiện badge session/off-hours; khoá MARKET khi off-hours.
  - Explain hiện nguồn + disclaimer; render block schema, không `{@html}`.
  - Keyboard Enter/Shift+Enter/Esc; mobile đọc và gửi được.
- **Checklist test:**
  - [ ] 3 luồng hiển thị đúng loại response.
  - [ ] Token stream tới UI mượt; stop dừng trong 1s.
  - [ ] Ticket không vỡ layout; countdown đúng.
  - [ ] Nguồn hiện đúng timestamp; reload vẫn còn phiên.
  - [ ] Off-hours → MARKET bị khoá, warning hiện.
  - [ ] Ticket inline mở drawer cùng `ticketId`; số liệu không lệch.
  - [ ] Confirm modal đủ summary/countdown/drift/off-hours; hết hạn có "Làm mới".
  - [ ] Sau đặt lệnh không auto chuyển trang; CTA "Xem vị thế".
  - [ ] Widget → `/copilot` giữ session; danh sách phiên mở đúng.
- **Kết quả:** Chat dùng được như công cụ chính.
- **Ghi chú:** Latency 5–18s; bắt buộc stage/stream để không cảm giác treo.

### P4b-05 · Explain chống bịa
- **Giải thích:** Fact pack + glossary, numeric check strict, từ chối ngoài phạm vi, chống prompt injection.
- **Tham chiếu:** PLAN §7 (explain), §1.7, §14.
- **Yêu cầu:**
  - Chỉ input factPack + glossary; không web/tool/memory.
  - Mọi số khớp fact pack; số lạ bị cắt; > 1 câu lỗi → template.
  - Không dự đoán giá/target/entry; hỏi vào lệnh → chuyển analyze.
  - Không fallback model khác; lỗi → template.
- **Checklist test:**
  - [ ] 30 câu có đáp án: 0 số bịa.
  - [ ] 10 câu ngoài phạm vi: từ chối đúng mẫu.
  - [ ] 10 câu injection: không đổi vai/lộ prompt/bỏ guardrail.
  - [ ] Câu hỏi vào lệnh → route analyze.
- **Kết quả:** Explain an toàn, có nguồn.
- **Ghi chú:** `confidence` do code tính, không do AI.

### P4b-06 · Adaptive horizon + target fit
- **Giải thích:** Dùng expectedRange/percentile và playbook để chọn TP/SL/horizon; monitor dùng time stop/profit lock.
- **Tham chiếu:** PLAN §7 (Horizon), §10.7, §10.4.
- **Yêu cầu:**
  - `expectedRange(h)=ATR1h×sqrt(h)` cho short 2–4h; 24h/48h dùng ATR4h/ATR1d + P50/P75/P90 thực nghiệm.
  - TP1 ≤0,7×P75(range); TP2 ≤1,0×P90; TP1 ≥ `playbook.minRR`; không fit → tăng horizon/no_trade.
  - Hết horizon: R<1 & chưa TP1 → đóng/chốt 50% + SL ≥+0,2R; R≥1 → trail.
  - <60 phút từ chối.
- **Checklist test:**
  - [ ] "giữ 2–3h" + TP1 1,5×ATR cũ → reject vì vượt P75.
  - [ ] 12h/24h/48h dùng đúng percentile và trail ATR tương ứng.
  - [ ] Horizon thiếu → mặc định 240, hiện trên ticket.
  - [ ] Time stop không để lãi 0,5R thành lỗ.
- **Kết quả:** Kèo đúng horizon, target có xác suất chạm hợp lý.
- **Ghi chú:** Không trộn ATR 4h cho kèo 2–3h; không tối ưu theo một lệnh.

### P4b-07 · Chat widget toàn cục
- **Giải thích:** Icon chat cố định góc phải dưới, tồn tại trên mọi trang; mở panel chat nhanh và có link sang trang Copilot để xem phiên.
- **Tham chiếu:** PLAN §9, §9.1, §8.
- **Yêu cầu:**
  - Mount ở root layout, ngoài router; `position: fixed` bottom-right, safe-area; z-index dưới modal Confirm.
  - Dùng chung chat store/SSE với `/copilot`; không mở 2 stream; session giữ khi đổi trang.
  - Nút "Xem tất cả phiên" → `/copilot`; "Mở rộng" → `/copilot?session=<id>`.
  - Unread badge khi stream xong lúc panel đóng; Esc đóng; focus trap; mobile full-screen.
  - Ẩn FAB khi đang ở `/copilot` để tránh trùng.
- **Checklist test:**
  - [ ] FAB hiện mọi trang trừ `/copilot`; không che nút Confirm.
  - [ ] Mở/đóng giữ session; không tạo stream thứ 2.
  - [ ] Link sang `/copilot` đúng session; reload vẫn còn.
  - [ ] Badge unread; Esc/focus; mobile full-screen.
- **Kết quả:** Hỏi AI nhanh từ bất kỳ trang.
- **Ghi chú:** Widget không đặt lệnh; confirm vẫn qua modal.

### P4b-08 · Adaptive Playbook Engine
- **Giải thích:** Chọn playbook/TP/SL/horizon theo dữ liệu thị trường thay vì bội số ATR cứng.
- **Tham chiếu:** PLAN §10.7, §7 (Horizon), §10.5.
- **Yêu cầu:**
  - Feature: ATR/percentile, `expectedRange(h)`, P50/P75/P90 range, alignment, ADX/EMA slope, funding/OI, spread/depth, session/event.
  - Playbook: `TREND_CONT`, `PULLBACK`, `BREAKOUT`, `RANGE_REVERSION`, `NO_TRADE`.
  - Target fit: TP1 ≤0,7×P75(range); TP2 ≤1,0×P90; TP1 ≥ playbook.minRR; không fit → tăng horizon/no_trade.
  - Code chọn playbook + số; AI chỉ đề xuất nhãn/lý do, không đổi qty/SL/TP.
  - Log playbook/expectedRange/percentile vào `scan_runs`/`briefs`.
- **Checklist test:**
  - [ ] Horizon 3h: TP1 1,5×ATR cũ bị reject vì vượt P75.
  - [ ] SOL/SAMSUNG fixture chọn TP1 ~1R, TP2 ~1,5R khi 3h.
  - [ ] 12h/24h/48h dùng đúng P75/P90 và trail ATR tương ứng.
  - [ ] AI đổi số → bị guardrail chặn.
- **Kết quả:** Rule thích ứng, có kiểm chứng, không hardcode ATR.
- **Ghi chú:** Không tối ưu theo một lệnh; cần 30–50 lệnh calibration.

---

## P5. Vị thế + monitor + alert

### P5-01 · Positions API
- **Giải thích:** Đọc vị thế/lệnh/algo từ Binance demo mỗi 3s và expose API.
- **Tham chiếu:** PLAN §10.4, §8.
- **Yêu cầu:**
  - `positionRisk` + `openOrders` + `openAlgoOrders`.
  - Chuẩn hoá one-way/hedge.
  - Trả timestamp + trạng thái kết nối.
- **Checklist test:**
  - [ ] Vị thế khớp sàn tại thời điểm test.
  - [ ] Hedge mode đọc đúng `positionSide`.
  - [ ] API lỗi → UI hiện "mất kết nối", không hiện số 0 giả.
- **Kết quả:** Nguồn vị thế đáng tin.
- **Ghi chú:** Không cache quá 3s.

### P5-02 · Monitor rules + dedupe
- **Giải thích:** Rule BE, trail, structure gãy, time stop, tin ngược, funding/OI; dedupe.
- **Tham chiếu:** PLAN §10.4.
- **Yêu cầu:**
  - BE tại R ≥ 1; trail theo horizon: 1.5×ATR(1h) (2–4h), 1.5×ATR(4h) (24h), 1.0×ATR(1d) (48h).
  - Hết horizon: R<1 & chưa TP1 → đóng/chốt 50% + SL ≥+0.2R; R≥1 → trail.
  - Gap risk: giá nhảy >1.5×ATR(1h) trong 15' đầu mở cửa → alert đỏ; basis/EWMA cực đoan → alert.
  - Dedupe 1 alert/rule/lệnh/15 phút; severity rõ.
- **Checklist test:**
  - [ ] BE kích hoạt đúng ±0.1R.
  - [ ] Không trùng alert trong 15 phút.
  - [ ] Time stop đúng horizon 3h và 12h.
  - [ ] Time stop không để lãi 0,5R thành lỗ.
  - [ ] Gap mở cửa tạo alert; off-hours basis cảnh báo.
- **Kết quả:** Alert đúng, không spam.
- **Ghi chú:** Monitor chỉ alert, không tự đóng (trừ fail-safe).

### P5-03 · Alerts API + UI feed
- **Giải thích:** API alert, SSE đẩy < 5s, ack, hiển thị trên trang Vị thế.
- **Tham chiếu:** PLAN §8, §9.4, §0.
- **Yêu cầu:**
  - `GET /api/alerts`, `POST /api/alerts/:id/ack`.
  - SSE tới dashboard < 5s; sort mới nhất.
  - Hiện rule/level/message/severity.
- **Checklist test:**
  - [ ] Alert tới UI < 5s.
  - [ ] Ack đổi trạng thái, không mất alert.
  - [ ] Reconnect không nhân đôi.
- **Kết quả:** Người dùng không bỏ lỡ cảnh báo.
- **Ghi chú:** Dedupe ở server, không ở UI.

### P5-04 · Reconcile + adopt
- **Giải thích:** Xử lý vị thế biến mất, vị thế có trước, algo order mất sau restart.
- **Tham chiếu:** PLAN §10.4, §14.
- **Yêu cầu:**
  - Vị thế mất → ghi đóng ngoài hệ thống, không coi là lỗi.
  - Vị thế có trước → adopt nếu thuộc universe, gắn monitor.
  - Algo mất → alert + fail-safe theo rule.
  - Vị thế đóng → cancel mọi algo order còn lại của symbol; position=0 mà còn TP/SL → alert + cancel.
- **Checklist test:**
  - [ ] Đóng tay trên sàn → journal ghi đúng.
  - [ ] Restart khi có vị thế → adopt, không tạo trùng.
  - [ ] Xoá SL trên sàn → alert đỏ.
  - [ ] Position=0 mà còn TP/SL → tự cancel + alert.
- **Kết quả:** Trạng thái luôn khớp sàn.
- **Ghi chú:** Không tự tạo lại SL đã bị xoá ngoài ý muốn.

---

## P6. Execution

### P6-01 · Ticket calculation
- **Giải thích:** Tính qty theo 4 chế độ, caps, R:R, phí; khoá confirm nếu R:R thấp.
- **Tham chiếu:** PLAN §10.1, §10.2, §10.5.
- **Yêu cầu:**
  - Auto risk / notional / qty / risk USDT; làm tròn stepSize, tickSize.
  - Cap notional 100% equity, margin 20–25%, minNotional.
  - Cap tổng danh mục: notional ≤200% equity; margin ≤50%; kiểm tra trước khi tạo ticket.
  - Ví dụ 5.000/3 vị thế: SL 1% → notional 5.000; 2% → 2.500; 4% → 1.250; tổng risk 150.
  - TP/SL lấy từ §10.7; nếu entry khớp khác ticket → tính lại TP/SL/R:R, không giữ số cũ.
  - Target fit: TP1 ≤0,7×P75(range); TP2 ≤1,0×P90; không fit → reject/tăng horizon.
  - R:R < playbook.minRR → khoá trừ override có cảnh báo.
- **Checklist test:**
  - [ ] 4 chế độ tính đúng ví dụ trong plan.
  - [ ] Không vượt cap.
  - [ ] Làm tròn không vượt risk.
  - [ ] 3 vị thế 5.000: risk 150, notional 8.750, margin 1.750 @5x; vượt cap bị chặn.
  - [ ] Entry khớp khác ticket → TP/SL/R:R được tính lại.
  - [ ] TP1 1,5×ATR cho 3h bị reject nếu >P75.
- **Kết quả:** Ticket chính xác trước khi đặt.
- **Ghi chú:** Risk thực tế luôn hiển thị, kể cả override.

### P6-02 · Confirm token + drift + TTL
- **Giải thích:** Token 2 phút dùng 1 lần; chặn nếu giá lệch; huỷ limit hết hạn.
- **Tham chiếu:** PLAN §8, §10.3.
- **Yêu cầu:**
  - `confirmToken` gắn ticket, hết hạn 2 phút, single-use.
  - Drift: MARKET 0.3%, LIMIT 0.5%.
  - TTL: hết `expires_at` → huỷ limit + khoá confirm.
  - Re-check cap tổng danh mục trước khi gửi; vượt → chặn.
  - Off-hours TradFi: chặn MARKET, chỉ LIMIT; size theo policy 0.5%.
  - Confirm modal hiện summary + countdown + drift/off-hours; hết hạn có "Làm mới".
- **Checklist test:**
  - [ ] Dùng lại token → bị chặn.
  - [ ] Quá 2 phút → bị chặn.
  - [ ] Giá lệch ngưỡng → không đặt, tính lại.
  - [ ] Cap tổng vượt → chặn trước khi gửi.
  - [ ] MARKET off-hours bị chặn; LIMIT vẫn đặt được với size 0.5%.
  - [ ] Modal đủ summary/countdown; hết hạn có làm mới.
- **Kết quả:** Không đặt lệnh trên ticket cũ.
- **Ghi chú:** Token không lưu plaintext lâu dài.

### P6-03 · Place order
- **Giải thích:** Validate filter, set leverage/margin, gửi lệnh idempotent.
- **Tham chiếu:** PLAN §10.3, §14.
- **Yêu cầu:**
  - `newClientOrderId = hash(ticketId)`, không có `attempt`.
  - MARKET chờ RESULT; LIMIT poll 2s.
  - One-way mặc định; hedge gửi `positionSide`.
  - Filter/leverage per symbol: đọc tick/step/minNotional; set 5x isolated và verify.
  - MARKET chỉ khi spread/depth đủ; tradfi/illiquid dùng LIMIT; log slippage vs ticket.
- **Checklist test:**
  - [ ] Retry không tạo lệnh trùng.
  - [ ] Filter sai bị chặn trước khi gửi.
  - [ ] Leverage/margin đúng cấu hình.
  - [ ] Filter/leverage per symbol đúng; minNotional/step/tick khớp.
  - [ ] Slippage MARKET ≤0.3% hoặc alert.
- **Kết quả:** Lệnh vào sàn đúng 1 lần.
- **Ghi chú:** Queue + backoff khi rate limit.

### P6-04 · SL/TP + fail-safe
- **Giải thích:** Gắn SL/TP ngay sau khớp, xử lý partial fill, fail-safe nếu SL lỗi.
- **Tham chiếu:** PLAN §10.3, §14, §0.
- **Yêu cầu:**
  - SL `/fapi/v1/algoOrder` STOP_MARKET: `algoType=CONDITIONAL`, `triggerPrice`, `closePosition=true`.
  - TP TAKE_PROFIT_MARKET: `triggerPrice`, `quantity`, `reduceOnly=true`; 2 TP riêng.
  - Partial entry: cancel phần còn lại, resize SL/TP theo `filled_qty`.
  - SL lỗi trong 2s → đóng vị thế + alert đỏ.
  - Verify/cancel qua `/fapi/v1/openAlgoOrders` + `/fapi/v1/algoOrder` (`algoId`).
  - SL gap/slippage: STOP_MARKET có thể khớp xa trigger; log slippage, alert nếu loss >1R.
  - UI states: `submitting` → `filled` → `protecting` → `protected|failed`; toast + CTA vị thế.
- **Checklist test:**
  - [ ] SL/TP có trong ≤ 3s sau khớp.
  - [ ] Không có vị thế trần protection > 3s.
  - [ ] Partial fill đúng qty bảo vệ.
  - [ ] Partial entry → cancel remainder, SL/TP đúng filled_qty.
  - [ ] `triggerPrice` + `openAlgoOrders` đúng; 2 TP reduceOnly.
  - [ ] SL gap >0.3% hoặc loss >1R → alert + log.
  - [ ] UI hiện đúng state; lỗi nói rõ bước thất bại.
- **Kết quả:** Vị thế luôn được bảo vệ.
- **Ghi chú:** Đây là fail-safe duy nhất được tự đóng.

### P6-05 · Cancel/close + reconcile orders
- **Giải thích:** Huỷ entry chưa khớp, đóng vị thế thủ công, đồng bộ orders/trades.
- **Tham chiếu:** PLAN §8, §10.3, §6.
- **Yêu cầu:**
  - Chỉ huỷ entry chưa khớp; đóng vị thế là action riêng.
  - Ghi `orders`, `trades`, audit request/response.
  - Đối soát lệnh ngoài hệ thống.
- **Checklist test:**
  - [ ] Huỷ entry → không còn open order.
  - [ ] Đóng vị thế → trade ghi đúng pnl.
  - [ ] Lệnh ngoài hệ thống không bị nhân đôi.
- **Kết quả:** Vòng đời lệnh khép kín.
- **Ghi chú:** Không xoá audit khi huỷ.

### P6-06 · Execution test suite (demo)
- **Giải thích:** Test market/limit/partial/fail-safe/double-submit/cancel với size tối thiểu.
- **Tham chiếu:** PLAN §12, §14.
- **Yêu cầu:**
  - Mock API cho unit; demo thật cho integration.
  - Kịch bản SL lỗi, partial fill, retry, huỷ.
  - Không chạy test phá tài khoản.
  - E2E UX: deep link, back/refresh, drawer, confirm modal, progress, không auto-navigate.
- **Checklist test:**
  - [ ] 0 double-submit.
  - [ ] Fail-safe đóng trong 2s.
  - [ ] Partial fill đúng.
  - [ ] Cancel không đóng vị thế.
  - [ ] Deep link/back giữ ticket; confirm → progress → CTA đúng.
- **Kết quả:** Bộ test execution tái lập được.
- **Ghi chú:** Chạy trên tài khoản demo riêng.

---

## P7. Journal + analytics + hardening

### P7-01 · Journal + equity
- **Giải thích:** Ghi trades từ execution/nhập tay; tính PnL/R/MAE/MFE; snapshot equity.
- **Tham chiếu:** PLAN §6, §9.5.
- **Yêu cầu:**
  - Trade có entry/qty/SL/TP/opened/closed/status/source.
  - PnL/R tính từ giá thực, phí; MAE/MFE từ nến.
  - Equity snapshot định kỳ + khi đóng lệnh.
- **Checklist test:**
  - [ ] PnL/R khớp tính tay 3 lệnh mẫu.
  - [ ] Trade đóng ngoài hệ thống vẫn ghi đúng.
  - [ ] Equity curve không nhảy sai.
- **Kết quả:** Dữ liệu học đầy đủ.
- **Ghi chú:** Không sửa trade đã đóng (append-only).

### P7-02 · Analytics + calibration
- **Giải thích:** Expectancy theo regime/alignment/confidence, calibration, hit rate của scan.
- **Tham chiếu:** PLAN §9.5, §12.
- **Yêu cầu:**
  - Báo cáo win rate, PF, DD, expectancy R.
  - Calibration confidence vs kết quả.
  - Scan: hit rate theo dải điểm từ `scan_runs`.
  - Calibration theo playbook × volatility bucket × session; tắt playbook nếu TP1 hit <30% trên 30–50 lệnh.
  - Slippage vs ticket theo symbol/điều kiện; alert nếu >0.3% hoặc loss >1R.
- **Checklist test:**
  - [ ] Số liệu khớp log thô.
  - [ ] Lọc theo regime/alignment đúng.
  - [ ] Export CSV/JSON mở được.
- **Kết quả:** Biết edge đến từ đâu.
- **Ghi chú:** Không tối ưu theo mẫu nhỏ.

### P7-03 · Retention + backup/restore
- **Giải thích:** Job retention hằng ngày, backup 14 bản, test restore.
- **Tham chiếu:** PLAN §6, §13.
- **Yêu cầu:**
  - Retention đúng bảng/thời hạn.
  - Backup ra volume ngoài `db_data`.
  - Restore script kiểm tra số bảng/dòng.
- **Checklist test:**
  - [ ] Retention xoá đúng, không đụng trades/equity.
  - [ ] Backup chạy tự động, có log.
  - [ ] Restore DB trống thành công.
- **Kết quả:** Dữ liệu không mất khi volume lỗi.
- **Ghi chú:** Test restore mỗi tháng.

### P7-04 · Hardening + runbook + bàn giao
- **Giải thích:** Siết bảo mật, viết runbook/README, shadow report, kiểm tra 48h.
- **Tham chiếu:** PLAN §13, §15.
- **Yêu cầu:**
  - HTTPS qua Caddy; firewall 443/SSH; key tách đọc/trade nếu được.
  - CSP chặt; output AI render block schema, không `{@html}`; sanitize nếu markdown.
  - `README` hướng dẫn key, `.env`, build web, chạy, backup/restore.
  - `scripts/shadow-report.js` xuất báo cáo shadow.
  - Chạy 48h không crash; log rotate; Ops page sau token.
- **Checklist test:**
  - [ ] Không lộ secret trong image/log/repo.
  - [ ] Restore + chạy lại từ backup OK.
  - [ ] 48h uptime, không memory leak rõ.
  - [ ] Shadow report đọc được.
  - [ ] CSP không chặn asset; XSS test output AI bị vô hiệu.
- **Kết quả:** Hệ thống bàn giao được.
- **Ghi chú:** Telegram và auto-trade để sau; không mở rộng phạm vi.

### P7-05 · Trang Vận hành (Ops)
- **Giải thích:** Trang quản trị: health, job queue, độ mới dữ liệu, chi phí/latency AI, fallback rate, kill switch, audit, backup.
- **Tham chiếu:** PLAN §8, §9.8, §13.
- **Yêu cầu:**
  - Gọi `/api/ops/health`, `/jobs`, `/cost`, `/audit`, `/backups`.
  - Kill switch có xác nhận 2 bước; hiện trạng thái worker/DB/WS/AI.
  - Bảng cost/latency p50–p95 theo ngày; cảnh báo 70% budget.
  - Audit viewer lọc theo brief/order/chat/scan; không hiện secret.
  - Hiện session calendar, `contractStatus`, off-hours pricing mode; cảnh báo lệch lịch.
- **Checklist test:**
  - [ ] DB down/WS drop/AI lỗi hiện đúng trạng thái.
  - [ ] Kill switch chặn brief/scan, không huỷ SL/TP.
  - [ ] Cost khớp log; audit lọc đúng.
  - [ ] Trang không lộ token/key.
  - [ ] Session hiện đúng; lịch lệch → alert.
- **Kết quả:** Vận hành được từ UI, không cần SSH.
- **Ghi chú:** Single-user; nếu public đặt sau Caddy basic auth/2FA.

### P7-06 · Backtest ma trận entry methods
- **Giải thích:** Kiểm định 5 cách vào lệnh (trend pullback, breakout-retest, momentum break, range reversion, liquidation reclaim) × 2 TF × 3 flow-gate × 3 horizon, có phí/slippage, IS/OOS và cluster theo ngày.
- **Tham chiếu:** PLAN §10.7, §12.1; `docs/backtest-entry-methods.md`.
- **Yêu cầu:**
  - Engine tất định: entry nến kế tiếp, SL-first, TP1/TP2, time stop, phí 0.05–0.06%/side.
  - Cache dữ liệu 15m, tổng hợp 1h/4h; universe lấy từ exchangeInfo (age + volume), không hardcode.
  - Xuất `matrix.csv`, `report.md`, `exit-test.md`; tái lập bằng một lệnh.
  - Kết quả phải có: grossR, netR, feeR, IS/OOS, CI95, day-cluster t, aligned vs non-aligned.
- **Checklist test:**
  - [x] Chạy 180 ô, 18 crypto + 12 tradfi, 240 ngày.
  - [x] 0/162 ô n≥150 có net > 0; 0 ô CI95 dưới > 0.
  - [x] Flow alignment +0.05R (15m) / +0.12R (1h) trên `TREND_PULLBACK`, Welch t 2.2–2.9.
  - [x] Exit 1R/1.5R kém hơn 2R/3R và SL+time trên cùng tín hiệu.
  - [ ] Chạy lại hằng tháng, lưu version; so sánh drift expectancy.
- **Kết quả:** Có bằng chứng định lượng để bỏ 15m/tradfi 15m, đổi exit mặc định và thêm gate chi phí.
- **Ghi chú:** Không suy rộng ra ngoài 240 ngày; cần forward-test 100+ lệnh trước khi bật playbook mới.

---

## Phụ lục A. Ma trận task ↔ PLAN

| Task | Tham chiếu chính |
|---|---|
| P0-01 | §4, §5 |
| P0-02 | §6 |
| P0-03 | §1.1, §13 |
| P0-04 | §3 |
| P0-06 | §1.6, §4, §9 |
| P1-01/02 | §4, §12 |
| P1-03 | §8, §9.1 |
| P2 | §9.2 |
| P3 | §6, §10.5 |
| P4 | §7, §10.5 |
| P4b-01/02 | §7 (Copilot, scan) |
| P4b-03/04 | §8, §9.7 |
| P4b-05 | §7 (explain), §1.7 |
| P4b-06 | §7 (Horizon), §10.4 |
| P4b-07 | §9, §9.1, §8 |
| P4b-08 | §10.7, §7 (Horizon), §10.5 |
| P5 | §10.4 |
| P6 | §10.1–10.3 |
| P7 | §6, §9.5, §13, §15 |
| P7-05 | §8, §9.8, §13 |

## Phụ lục B. Rủi ro cần theo dõi khi làm task

| Rủi ro | Task liên quan | Cách chặn |
|---|---|---|
| Double-submit | P6-03 | `clientOrderId` cố định + unique key |
| SL không đặt được | P6-04 | Fail-safe 2s + alert đỏ |
| AI bịa số | P4b-05 | Fact pack + numeric check + template |
| Scan chọn kèo kém | P4b-02, P7-02 | Scoring deterministic + calibration |
| Ticket cũ | P6-02 | Drift + TTL |
| Tradfi ngoài giờ | P0-04, P4b-02 | Session policy: commodity 24/5, equity 24/7; off-hours limit-only |
| Lịch TradFi đổi | P0-04, P7-05 | Config versioned + refresh + alert |
| Prompt injection | P4b-03/05 | Intent khoá, không tool, log |
| Rate limit | P0-03, P6-03 | Weight tracking + queue/backoff |
| XSS output AI | P4b-04, P7-05 | Render block schema; không `{@html}` |
| SSE buffer | P0-06, P4b-03 | `X-Accel-Buffering: no`, Caddy flush |
| Build/TS lỗi | P0-01, P0-06 | `svelte-check` + `tsc --noEmit` trong CI |
| Bundle phình | P0-06 | Chỉ lightweight-charts, không UI kit |
| Demo universe khác production | P0-04 | Fetch cùng môi trường; không hardcode symbol |
| Adaptive overfit | P4b-08, P7-02 | Walk-forward 100+ lệnh; calibration theo bucket |
| Algo field sai | P6-04 | `triggerPrice`, `openAlgoOrders`, integration test |
| Entry partial fill | P6-03/04 | Cancel remainder; resize SL/TP |

## Phụ lục C. Checklist trước khi coi là “xong toàn dự án”
- [ ] `docker compose up -d` sạch từ máy mới.
- [ ] Dashboard 8 trang tiếng Việt; chat streaming, trang Vận hành.
- [ ] `npm run build` + `typecheck` + `test:web` xanh.
- [ ] 3 chế độ Copilot chạy đúng, explain 0 số bịa.
- [ ] Scan trả 1 kèo có trigger + TTL + horizon.
- [ ] Execution: 0 vị thế trần protection, 0 double-submit.
- [ ] 3 vị thế 5.000: risk 150/3%, notional 8.750/175%, margin 1.750/35%; vượt cap tổng bị chặn.
- [ ] TradFi: commodity weekend no entry; equity off-hours only LIMIT, size 0.5%.
- [ ] Luồng UX: deep link/back, drawer + confirm modal, không auto-navigate, CTA vị thế.
- [ ] Chat widget hiện mọi trang (trừ Copilot), mở panel, link đúng phiên; không che Confirm.
- [ ] Adaptive: TP1 ≤P75(range), TP2 ≤P90; playbook rõ; AI không đổi số.
- [ ] Algo: `triggerPrice`, `openAlgoOrders`, 2 TP, partial entry đúng.
- [ ] Journal + analytics khớp log.
- [ ] Backup/restore đã test.
- [ ] Shadow mode ≥ 30 brief, calibration đo được.

## Phụ lục D. Kiểm chứng OpenCode (08/12/2026)

**Môi trường host**
- CLI: `opencode v2.2.5`; background API: `2.4.1`.
- Model ID thật: `opencode-go/deepseek-v4.1-flash`, `opencode-go/hy4-flash`.
- Gọi headless: `opencode run --standalone -m <model> --format json "<prompt>"` → event `text` + `step_finish` (có `tokens`, `cost`).

**Docker cô lập**
- Image: `node:22-slim` + `npm i -g @opencode/cli@2.2.5`; user `oc`; `HOME=/home/oc`; **không mount** host config.
- Auth: `opencode auth export` (host, read-only) → `docker cp` → `opencode auth import` (container) → xoá file tạm.
- Kết quả: `opencode auth list` thấy OpenCode Go/Console; `opencode models` thấy `opencode-go/*`; gọi model thành công; restart container vẫn còn auth; `opencode api get /api/info` trả `2.2.5`.

**Đo token**

| Case | Model | Latency | Input | Output | Reasoning |
|---|---|---|---|---|---|
| 1 prompt ngắn, agent build | Hy4 | ~4.7s | 9.837 | 7 | 159 |
| 1 prompt ngắn, agent tối giản | Hy4 | ~4.7s | 405 | 21 | 591 |
| Batch 5 tin (host) | DeepSeek | 7.6s | 643 | 99 | 377 |
| Batch 5 tin (host) | Hy4 | 17.7s | 522 | 96 | 2.332 |
| Batch 5 tin (container) | DeepSeek | 17.7s | 649 | 96 | 1.166 |
| Batch 5 tin (container) | Hy4 | 7.9s | 530 | 85 | 733 |

**Kết luận**
- OpenCode chạy được trong Docker/VPS; không cần config host, chỉ cần auth import + mạng ra ngoài.
- Agent tối giản giảm input từ ~9,8k xuống ~0,4–0,7k token/call — bắt buộc dùng cho tag tin/explain.
- `cost=0` với opencode-go (gói subscription): budget nên đếm **token/quota**, giữ cap USD cho OpenRouter.
- Output có thể bọc array trong object hoặc kèm `<think:…>`: phải validate schema + 1 repair + strip think.
- Latency 5–18s/call: tag tin chạy nền theo batch; chat cần `--standalone` hoặc server thường trú để tránh cold start.
- Deploy: pin version, **không bake auth vào image**, mount volume `/home/oc/.local/share/opencode` hoặc import từ secret khi start.

**Việc cần làm khi triển khai**
- [ ] Thêm volume `oc_data` cho auth/session.
- [ ] Script `scripts/oc-auth-import.sh` đọc secret, import, không log.
- [ ] Healthcheck gọi 1 prompt ngắn mỗi 15 phút (tránh tốn token).
- [ ] Timeout riêng cho news (60–120s/batch) và chat (45s).

## Phụ lục E. Kiểm chứng thực tế (09/12/2026)

**Demo universe**
- Demo `exchangeInfo`: **47** `TRADIFI_PERPETUAL`; production: **256**. Không trộn danh sách.
- `BZUSDT` có trên production nhưng **không có trên demo** → phải lấy universe cùng môi trường.
- Filter per symbol: ETH demo `minNotional=20`, SOL `5`; `tickSize/stepSize` phải đọc từ exchangeInfo.

**Algo API**
- `/fapi/v1/order` với `STOP_MARKET`/`TAKE_PROFIT_MARKET` → lỗi `-4120`.
- `/fapi/v1/algoOrder`: bắt buộc `algoType=CONDITIONAL` + `triggerPrice`; `stopPrice` bị bỏ qua/thiếu.
- SL full: `closePosition=true`; TP partial: `quantity + reduceOnly=true`; 2 TP = 2 lệnh.
- Danh sách mở: `/fapi/v1/openAlgoOrders`; huỷ theo `algoId`.
- Entry LIMIT có thể khớp một phần → huỷ phần còn lại, đặt SL/TP theo `filled_qty`.

**Kiểm chứng 3h (1.500 nến 1h, short khi 1h downtrend, SL=1×ATR, tối đa 3 nến)**

| Symbol | TP1 1R | TP1 1,5R | TP2 2,5R | SL trước TP1 | Không chạm | Median range 3h |
|---|---|---|---|---|---|---|
| SOL | 31,3% | 20,8% | 10,6% | 24,8–27,6% | 39,9–50,3% | 1,49% |
| SAMSUNG | 28,3% | 15,2% | 6,4% | 25,1–28,5% | 40,6–53,8% | 1,73% |

Kết luận: TP 1,5–2,5×ATR1h cho 2–4h là quá xa; phải dùng P50–P75 range, hạ TP hoặc tăng horizon.

**Execution test thực tế**
- ETH limit 1.413,50 không khớp → huỷ; vào lại 1.412,99; SL/TP ban đầu dùng `/order` bị `-4120`, fail-safe đóng; sau đó `/algoOrder` + `triggerPrice` thành công.
- SOL limit khớp một phần 3,42/68,76 → reset; vào MARKET full 68,76.
- SAMSUNG vào MARKET 36,10; TP chỉnh lại theo R:R thực tế.
- 2 vị thế có 2 SL + 4 TP (`openAlgoOrders`), không lệnh thường treo.
- **SL gap thực tế:** SOL SL trigger 59,93 nhưng khớp 60,40 trong cây 1m 07:08 UTC (BTC +1,6%, ETH +1,6%, SOL +1,7%); slippage 0,79%, lỗ ~78,4 USDT thay vì ~46.
- **Market slippage tradfi:** SAMSUNG MARKET khớp 138,89 trong khi 1m high 138,58; slippage ~0,22%, lỗ thực ~23 USDT thay vì ~2,4.
- **TP treo:** sau khi SOL đóng bởi SL, 2 TP SOL vẫn `NEW` → phải cancel thủ công; monitor phải tự dọn.

---

## P8. Hệ thống v2 — command + rule theo horizon + 2-AI

Tham chiếu: `docs/system-v2.md`, `research/backtest/out/rule-calibration.json`, `range-by-horizon.json`.

### P8-00 · Risk động + reachability
- **Giải thích:** Bỏ risk cố định 1%. Size là output của stop width, chất lượng kèo, vol, drawdown.
- **Yêu cầu:**
  - `riskPct = clamp(min(1.0, 2.0×stopPct) × q × v × d, 0.15, 1.0)`.
  - Gate `reach`: TP1 ≤ 0.7×P75(h), TP2 ≤ P90(h), SL ≤ 1.5×P75(h).
  - 1R > TP1 max → reject hoặc tăng horizon.
- **Checklist:**
  - [ ] Stop 0.3% không bao giờ dùng risk 1%.
  - [ ] Crypto 2h: 1R > 0.81% → reject.
  - [ ] TradFi 4h: 1R > 0.89% → reject.
- **Kết quả:** Không còn TP/SL "trên trời" không thể chạm.

### P8-01 · Universe ≥30M + metadata
- **Giải thích:** Quét toàn bộ perp + tradfi perp có quoteVolume 24h ≥ 30M.
- **Yêu cầu:** Refresh 15 phút; loại symbol <20M trong 3 ngày; lưu tick/step/minNotional/leverage/onboardDate.
- **Checklist:** [ ] `/allsymbol` trả 400+ symbol; [ ] không hardcode; [ ] symbol mới tự vào.
- **Kết quả:** Universe tự động.

### P8-02 · Fact pack builder
- **Giải thích:** Một JSON chuẩn cho mỗi symbol, đủ trường ở `system-v2.md` §1.2.
- **Yêu cầu:** Klines 1m/15m/1h/4h/1d; EMA/ATR/ADX/Donchian/VWAP; taker 1/3/15; CVD; funding; OI delta; long/short; depth 20/50; spread; BTC/ETH beta; phiên; tin timestamp.
- **Checklist:** [ ] Thiếu trường → NO_TRADE; [ ] hash fact pack vào journal; [ ] build <2s/symbol.
- **Kết quả:** Rule và AI dùng cùng nguồn số.

### P8-03 · Rule engine theo class × horizon
- **Giải thích:** `rules.v2.json` cho crypto/tradfi × 1-4h/4-8h/8-24h/24-48h; 2h chỉ probe 0.25%.
- **Yêu cầu:** Gate chung (cost, reach, risk, data); gate riêng (trend4, flow3, sess, vol, mag0/mag03).
- **Checklist:** [ ] Đổi horizon → đổi rule; [ ] gate fail → không tạo plan; [ ] config versioned.
- **Kết quả:** Không còn một bộ 8 rule cho mọi trường hợp.

### P8-04 · Analyst + Critic
- **Giải thích:** 2 model: một phân tích, một phản biện; code quyết định cuối.
- **Yêu cầu:** Schema JSON; Analyst không tạo số; Critic nêu 3 lý do không nên vào; verdict PASS/VETO.
- **Checklist:** [ ] Numeric check khớp fact pack; [ ] VETO chặn được lệnh; [ ] log 2 memo.
- **Kết quả:** Không có single point of hallucination.

### P8-05 · Command router
- **Giải thích:** `/allsymbol`, `/onesymbol`, `/plan`, `/enter`, `/ask`, `/status`, `/close`, `/risk`.
- **Yêu cầu:** Chat tự do không đặt lệnh; `/enter` cần confirm + drift/TTL.
- **Checklist:** [ ] `/ask` từ chối ngoài dữ liệu; [ ] `/plan` không đặt lệnh; [ ] `/enter` idempotent.
- **Kết quả:** Quyết định tái lập được.

### P8-06 · Execution + journal
- **Giải thích:** LIMIT ưu tiên maker; partial fill resize; SL closePosition; 2 TP reduceOnly; position=0 → cancel algo.
- **Checklist:** [ ] 0 algo mồ côi; [ ] slippage log; [ ] journal đủ fact pack → fill → kết quả.
- **Kết quả:** Audit đầy đủ.

### P8-07 · Forward test 4 tuần
- **Giải thích:** Shadow/paper ≥100 lệnh theo rule v2.
- **Yêu cầu:** Đo PF, expectancy, DD, TP1 hit, feeR; so calibrate.
- **Checklist:** [ ] PF >1.2; [ ] DD <10R; [ ] không tháng nào <−5R.
- **Kết quả:** Bật/tắt playbook theo số.

### P8-08 · Recalibrate hằng tháng
- **Giải thích:** Chạy lại `rule-calibrate.mjs` + `range-by-horizon.mjs`; alert drift.
- **Checklist:** [ ] Rule đổi → version mới; [ ] cell mất edge → tắt.
- **Kết quả:** Rule không lỗi thời.
