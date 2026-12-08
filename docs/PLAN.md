# MARKET COPILOT — KẾ HOẠCH TỔNG THỂ

> Dự án mới (`market-copilot/`), không dùng lại code cũ.
> Node 22 + Fastify + TypeScript + Svelte 5 + Docker + MySQL. Dashboard tiếng Việt.
> Bạn hỏi AI → nhận kèo/ticket, phân tích symbol, hoặc giải thích có nguồn; xác nhận → hệ thống đặt lệnh trên Binance Demo, tự gắn SL/TP, rồi giám sát.
> Không phải lời khuyên đầu tư. V1 chỉ đặt lệnh sau xác nhận thủ công; không auto-trade, không DCA/grid.

---

## 0. MỤC ĐÍCH

### Vấn đề
Trader tự do (bạn) bị quá tải thông tin: giá chạy nhiều khung, tin tức rải rác, funding/OI khó đọc, dễ vào lệnh cảm tính, bỏ lỡ bối cảnh, và không có dữ liệu để biết mình sai ở đâu. Kết quả là overtrade, cắt lời sớm, giữ lỗ lâu, và không học được gì sau mỗi lệnh.

### Mục đích
Xây một **copilot quyết định** — không phải bot kiếm tiền:
1. Gom đủ dữ liệu realtime cho một tập symbol (crypto + tradfi).
2. Phân loại xu hướng khách quan 1h/4h/8h/1d để trả lời: *có xu hướng không, hướng nào, mạnh đến đâu*.
3. Tổng hợp tin tức + lịch sự kiện có ảnh hưởng, kèm blackout.
4. Khi bạn hỏi, AI chạy ở **3 chế độ**: quét kèo tốt nhất toàn universe, phân tích 1 symbol (vào/chờ/không vào), hoặc giải thích kiến thức–thị trường có nguồn. Mọi brief đều có entry/SL/TP/size/invalidation và đã qua guardrails.
5. Bạn bấm xác nhận → hệ thống **tự đặt lệnh** (market/limit) và gắn SL/TP ngay khi khớp.
6. Hệ thống **giám sát** và nhắc: dời SL về entry, trail, structure gãy, time stop, tin ngược.
7. Ghi **journal** để đo expectancy theo regime/alignment/confidence.

### Tiêu chí thành công (đo được)
- 100% universe cập nhật ≤60s; dữ liệu stale <1% thời gian.
- 100% brief hoặc qua guardrails, hoặc bị từ chối kèm lý do; không có brief vi phạm risk.
- Alert monitor tới dashboard <5s; trùng lặp <1%.
- 100% lệnh hoặc có SL/TP trong ≤3s sau khớp, hoặc tự đóng bởi fail-safe; 0 vị thế trần protection; 0 double-submit.
- Shadow mode 2 tuần: ≥30 brief được đánh giá, journal đầy đủ, calibration đo được.
- Scan trả đúng 1 kèo trong ≤45s, 100% kèo có trigger + TTL, 0 kèo lọt khi chưa qua hard-gate.
- 100% ticket có `horizon_minutes`; SL/TP/time stop khớp horizon (kèo 2–3h không dùng ATR 4h).
- 100% câu trả lời kiến thức có ≥1 nguồn và **0 con số không khớp fact pack**; 100% câu ngoài phạm vi bị từ chối đúng.
- Chi phí tag tin ≤ $1/ngày; 100% tin tier 3 không gọi AI.
- Chat có phản hồi đầu tiên <1s (`stage`); ticket p95 ≤45s; UI không block khi AI chậm.
- Uptime ≥99% trong giờ có dữ liệu; backup DB hằng ngày.

### Không phải
- Không auto-trade khi chưa xác nhận; không DCA/grid; không copy-trade.
- Không cam kết lợi nhuận hay win rate.
- Không HFT, không scalping <15m.
- Không SaaS nhiều người dùng (v1 single-user).
- Không phải chatbot kiến thức tổng quát: chỉ trả lời trong phạm vi dữ liệu hệ thống + glossary.

### User stories
- *Là trader*, tôi muốn thấy ngay symbol nào có 3–4/4 khung cùng hướng, để không vào lệnh ngược thị trường.
- *Là trader*, tôi muốn một brief có invalidation rõ ràng, để biết mình sai ở đâu.
- *Là trader*, tôi muốn AI trả ra **bảng lệnh đầy đủ** (entry/SL/TP/khối lượng) và chỉ cần xác nhận để hệ thống đặt lệnh, để không phải nhập tay nhiều bước.
- *Là trader*, tôi muốn được nhắc dời SL/trailing/thoát khi structure gãy, để không phải dán mắt vào chart.
- *Là trader*, tôi muốn journal theo regime, để biết edge của mình chỉ đúng trong trend hay cả range.
- *Là trader*, tôi muốn hỏi "kèo nào tốt nhất bây giờ" và nhận đúng 1 kèo đã lọc từ cả crypto lẫn tradfi, để không phải tự quét 30 symbol.
- *Là trader*, tôi muốn nói rõ "giữ 2–3 tiếng" và nhận kèo có TP/time stop đúng khung đó, để không bị đưa kèo swing 12h.
- *Là trader*, tôi muốn hỏi về khái niệm/thị trường và nhận câu trả lời có nguồn, để không bị AI bịa số.

---

## 1. Nguyên tắc

1. **Demo-first, API thật**: `demo-fapi.binance.com`, key demo có quyền **đọc + trade** (không withdrawal), IP whitelist.
2. **Deterministic trước, AI sau**: số liệu và phân loại do code; AI chỉ tổng hợp và viết brief.
3. **AI không vượt risk**: mọi đề xuất qua guardrails bằng code.
4. **Chỉ đặt lệnh sau xác nhận**: hệ thống không tự vào lệnh. Mọi lệnh phải qua ticket + confirm; SL/TP gắn ngay sau khớp; monitor chỉ alert, không tự đóng (trừ fail-safe khi không gắn được SL).
5. **Mọi con số có timestamp + nguồn**; UI tiếng Việt.
6. **Dependency có kiểm soát**: runtime Node 22 + Fastify + `mysql2` + TypeBox; frontend Svelte 5 + Vite + TypeScript (build static); chart `lightweight-charts`; RSS parser tự viết. Không thêm UI kit/framework khác.
7. **Không bịa số**: AI chỉ được nói con số có trong fact pack do code dựng; số lạ bị cắt; hỏi kiến thức không bao giờ phát ticket.

---

## 2. Phạm vi

### Có
Watchlist realtime; classifier 4 khung; regime/levels/flow; news + events + blackout; **Copilot 3 chế độ** (quét kèo / phân tích symbol / hỏi kiến thức có nguồn); AI brief + guardrails; **order ticket + đặt lệnh sau xác nhận + tự gắn SL/TP**; đọc vị thế demo + monitor + alert; journal + analytics; **UI Svelte 5 build static, chat streaming, trang Vận hành**.

### Không (v1)
Auto-trade không xác nhận; DCA/grid; copy-trade; scalping <15m; chat tự do ngoài dữ liệu hệ thống; web search; Telegram (để sau).

---

## 3. Universe

**Crypto cố định:** `BTCUSDT, ETHUSDT, BNBUSDT, ZECUSDT, SOLUSDT`

**TradFi động** (refresh 1h): `contractType=TRADIFI_PERPETUAL`, `quoteVolume ≥ 50M USDT`, loại symbol mới <7 ngày, loại premarket/illiquid, sort volume, cap **25**.

Tổng ~30 symbol → mỗi 60s: ~120 lượt klines (weight ~240) + ~60 lượt funding/OI/depth (chỉ depth cho symbol đang xem) ≈ ~200 request/phút, dưới limit 2400 weight/phút của Binance.

---

## 4. Kiến trúc

```
┌──────────── Docker Compose ────────────┐
│  app (Node 22 + Fastify)               │
│   binance.ts  REST demo + WS demo      │
│   universe.ts screen tradfi ≥50M       │
│   classify.ts 1h/4h/8h/1d              │
│   regime/structure/levels/flow         │
│   news.ts events.ts                    │
│   ai/ router → opencode → openrouter   │
│   chat.ts intent router (3 chế độ)     │
│   screener.ts quét/rank universe       │
│   knowledge.ts fact pack + glossary    │
│   guardrails.ts                        │
│   execution.ts ticket + place + protect│
│   monitor.ts journal.ts                │
│   server.ts Fastify REST + SSE         │
│   web/ Svelte 5 + Vite → public/       │
│   shared/ types ticket/brief           │
└───────────────┬────────────────────────┘
                │ mysql2 pool
┌───────────────▼────────────────────────┐
│  db (MySQL 8.4 LTS)                    │
│  candles, news, briefs, orders,        │
│  trades, alerts, equity, settings      │
└────────────────────────────────────────┘
        (optional) caddy: HTTPS 443
```

Tiến trình: app (API+worker trong cùng process), db, caddy. Dữ liệu nóng (snapshot 60s) giữ in-memory; dữ liệu lịch sử/audit vào MySQL.

---

## 5. Docker

**Services**

| Service | Image | Vai trò |
|---|---|---|
| `db` | `mysql:8.4` | MySQL, volume `db_data`, healthcheck `mysqladmin ping` |
| `app` | build multi-stage từ `Dockerfile` (node:22-alpine) | Fastify API + worker + static Svelte |
| `caddy` | `caddy:2-alpine` | HTTPS, reverse proxy (optional ở dev) |

**Compose skeleton**
```yaml
services:
  db:
    image: mysql:8.4
    environment:
      MYSQL_DATABASE: copilot
      MYSQL_USER: copilot
      MYSQL_PASSWORD: ${DB_PASSWORD}
      MYSQL_ROOT_PASSWORD: ${DB_ROOT_PASSWORD}
    volumes: [db_data:/var/lib/mysql]
    healthcheck:
      test: ["CMD-SHELL", "MYSQL_PWD=$$MYSQL_ROOT_PASSWORD mysqladmin ping -h 127.0.0.1 --silent"]
      interval: 5s
      retries: 20
  app:
    build: .
    depends_on:
      db: { condition: service_healthy }
    env_file: .env
    ports: ["127.0.0.1:8787:8787"]
    healthcheck:
      test: ["CMD-SHELL", "node -e \"fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""]
      interval: 15s
      retries: 5
    restart: unless-stopped
  # caddy: image caddy:2-alpine, ports ["80:80","443:443"], depends_on [app], mount Caddyfile
volumes:
  db_data:
```

**Build web (multi-stage):** (1) `web` — `npm ci` + `vite build`; (2) `app` — `tsc`/esbuild; (3) runtime — chỉ prod deps + `dist` + `public`. Không copy source/devDeps sang image cuối. `@fastify/static` serve `public/` + SPA fallback.

**Quy ước**
- `.env` chứa DB creds, Binance demo key, OpenRouter key, `CONTROL_TOKEN` — không bake vào image.
- App chạy migration idempotent khi start (`db/migrations/*.sql` + bảng `schema_migrations`).
- Healthcheck app: `GET /api/health` (DB ping + độ mới dữ liệu).
- Dev nhanh: `docker compose up -d db` + `npm run dev` trên host.

---

## 6. MySQL

**Đã chốt:** MySQL **8.4 LTS**, charset `utf8mb4`, collation `utf8mb4_0900_ai_ci`, InnoDB, lưu thời gian dạng epoch ms **UTC**.

### Bảng chính

| Bảng | Khóa chính | Cột chính | Ghi chú |
|---|---|---|---|
| `symbols` | `symbol` | type, underlying, active, meta JSON | universe |
| `candles` | `(symbol, tf, open_time)` | o,h,l,c,v,quote_volume,closed | 15m/1h/4h/8h/1d |
| `news` | `id CHAR(40)` | ts, source, tier, title, url, symbols JSON, impact, sentiment | hash link+title |
| `events` | `id` | ts, type, impact, symbols JSON, note | FOMC/CPI/NFP/earnings/EIA/OPEC |
| `briefs` | `id` | symbol, ts, intent, verdict, scan_id, connector, model, latency_ms, cost_usd, input JSON, output JSON, guardrails JSON, status | audit đầy đủ |
| `chat_sessions` | `id` | ts, title | phiên hỏi AI |
| `chat_messages` | `id` | session_id, ts, role, intent, content, refs JSON, model, latency_ms | audit hội thoại |
| `scan_runs` | `id` | ts, universe_n, filters JSON, candidates JSON, chosen, model, latency_ms, cost_usd | audit quét kèo |
| `orders` | `id` | brief_id, client_order_id, symbol, side, type, qty, price, status, exchange_order_id, filled_qty, avg_price, sl_order_id, tp_orders JSON | execution audit |
| `trades` | `id` | symbol, side, entry, qty, sl, tp1, tp2, opened_at, closed_at, status, pnl, r, mae, mfe, source, brief_id | từ API hoặc nhập tay |
| `alerts` | `id` | trade_id, ts, rule, level, message, severity, acked_at | monitor |
| `equity_snapshots` | `(ts)` | equity, balance, upnl | curve |
| `settings` | `k` | v JSON | cấu hình runtime |
| `schema_migrations` | `version` | applied_at | migration |

### DDL rút gọn
```sql
CREATE TABLE candles (
  symbol VARCHAR(20) NOT NULL,
  tf VARCHAR(4) NOT NULL,
  open_time BIGINT NOT NULL,
  o DOUBLE, h DOUBLE, l DOUBLE, c DOUBLE, v DOUBLE, quote_volume DOUBLE,
  closed TINYINT(1) DEFAULT 1,
  PRIMARY KEY (symbol, tf, open_time),
  KEY idx_tf_time (tf, open_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE briefs (
  id CHAR(26) PRIMARY KEY,
  symbol VARCHAR(20) NOT NULL,
  ts BIGINT NOT NULL,
  connector VARCHAR(20), model VARCHAR(80),
  latency_ms INT, cost_usd DECIMAL(8,4),
  input_json JSON, output_json JSON, guardrails_json JSON,
  status ENUM('ok','rejected','fallback','error') NOT NULL,
  intent ENUM('brief','analyze','scan') NULL,
  verdict ENUM('enter','wait','no_trade') NULL,
  scan_id CHAR(26) NULL,
  KEY idx_symbol_ts (symbol, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE orders (
  id CHAR(26) PRIMARY KEY,
  brief_id CHAR(26) NULL,
  client_order_id VARCHAR(48) NOT NULL,
  symbol VARCHAR(20) NOT NULL,
  side ENUM('BUY','SELL') NOT NULL,
  type ENUM('MARKET','LIMIT') NOT NULL,
  qty DOUBLE NOT NULL, price DOUBLE NULL,
  status ENUM('preview','submitted','filled','partial','cancelled','rejected','protected','failed') NOT NULL,
  exchange_order_id BIGINT NULL,
  filled_qty DOUBLE DEFAULT 0, avg_price DOUBLE NULL,
  sl_order_id VARCHAR(48) NULL, tp_orders JSON NULL,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  UNIQUE KEY uq_client_order (client_order_id),
  KEY idx_status (status), KEY idx_symbol_created (symbol, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### Retention (job hằng ngày)
- `candles`: 15m 90 ngày; 1h 2 năm; 4h/8h/1d 5 năm.
- `news`: 180 ngày. `alerts`: 180 ngày. `briefs`: 1 năm. `orders`: 1 năm.
- `chat_messages`: 180 ngày. `scan_runs`: 1 năm.
- `trades`, `equity_snapshots`: giữ vĩnh viễn (dữ liệu học).

### Backup
`mysqldump` hằng ngày → `backups/` (volume riêng), giữ 14 bản; restore có script kiểm tra.

---

## 7. AI connectors

Router: **intent router** (rule → Fast model) → **opencode (model chính → dự phòng)** → **openrouter (model chính → dự phòng)** → **rule-based brief/template**.

### Model đã chốt (opencode)

| Vai trò | Model chính | Model dự phòng |
|---|---|---|
| **Intent router** — phân loại scan/analyze/explain | **rule-based (regex + từ khoá)** | **Hy4 Flash** |
| **Analyst** — viết trade brief / lý do kèo | **DeepSeek V4.1 Flash 1017** | **Hy4 Flash** |
| **Fast** — chấm impact/sentiment tin tức, trả lời kiến thức | **Hy4 Flash** | **DeepSeek V4.1 Flash 1017** |

- Brief luôn dùng Analyst → lỗi/timeout/sai schema → Hy4 Flash → OpenRouter → rule-based.
- News tagging dùng Fast để tiết kiệm; lỗi → Analyst → lexicon rule-based.
- Config ghi đúng tên hiển thị; **P4** xác minh model ID thật bằng `opencode models`. Đã xác minh 08/12/2026: `opencode-go/deepseek-v4.1-flash` (Analyst), `opencode-go/hy4-flash` (Fast/Intent).
- **Tổng deadline 45s** cho mỗi lần hỏi (mỗi model 25s); vượt deadline → rule-based, UI hiện trạng thái “đang phân tích…”.
- **Scan**: screener ≤500ms + 1 call Analyst, tổng ≤45s. **Explain**: mục tiêu ≤15s, cache 60s/symbol; lỗi → template, không gọi model khác.

### Model OpenRouter (chờ cấu hình)

| Vai trò | Model chính | Model dự phòng |
|---|---|---|
| Fallback brief | TBD | TBD |

Điền khi có key; nếu chưa cấu hình, router bỏ qua OpenRouter và dùng rule-based.

```json
{
  "ai": {
    "order": ["opencode", "openrouter"],
    "intent": { "ruleFirst": true, "fallbackModel": "Hy4 Flash" },
    "opencode": {
      "brief": { "model": "DeepSeek V4.1 Flash 1017", "fallbackModels": ["Hy4 Flash"] },
      "fast":  { "model": "Hy4 Flash", "fallbackModels": ["DeepSeek V4.1 Flash 1017"] },
      "explain": { "model": "Hy4 Flash", "fallbackModels": [], "numericCheck": "strict" }
    },
    "openrouter": {
      "brief": { "model": "TBD", "fallbackModels": ["TBD"] },
      "fast":  { "model": "TBD", "fallbackModels": ["TBD"] }
    },
    "horizon": { "defaultMinutes": 240, "minMinutes": 60, "maxMinutes": 43200, "blackoutPadMinutes": 30 },
    "news": { "maxItemsPerDay": 1500, "maxUsdPerDay": 1, "batchSize": 40, "summaryChars": 500, "tier3Ai": false, "timeoutMs": 60000 },
    "timeoutMs": 25000, "totalDeadlineMs": 45000, "retry": 1, "dailyBudgetUsd": 5,
    "alwaysRuleFallback": true
  }
}
```
Mỗi call lưu connector/model/vai trò/latency/cost vào `briefs`; JSON schema + 1 lần repair; budget ngày.

### Chi phí AI cho tin tức (24/7)

Cào tin là HTTP + parse RSS, **không gọi AI**; token chỉ tính cho tin **mới** sau dedupe + pre-filter.

- Chỉ tag tin tier 1/2 khớp universe hoặc từ khoá macro; tier 3 chỉ lưu link, không gửi AI.
- Batch 20–40 tin/call; summary ≤500 ký tự (không gửi cả bài); schema ngắn (impact/sentiment/symbols).
- Cache theo hash `link+title` vĩnh viễn; không tag lại tin cũ.
- Cap: ≤1.500 tin/ngày hoặc ≤$1/ngày cho news; vượt → lexicon rule-based.
- Dashboard chi phí theo ngày; cảnh báo 70% budget; hết budget → rule-based.
- Timeout riêng cho batch news (60s), không dùng deadline 45s của brief.

### Copilot 3 chế độ

Mọi câu hỏi đi qua **intent router** (rule trước, không chắc mới gọi Fast model). Intent bị khoá sau khi phân loại; AI không được tự đổi chế độ.

| Intent | Bạn hỏi | Code làm | AI làm | Kết quả |
|---|---|---|---|---|
| `scan` | "kèo tốt nhất bây giờ" | quét hard-gate + chấm điểm toàn universe, chọn 1 | viết lý do/rủi ro/invalidation | 1 ticket LIMIT + trigger + TTL, hoặc `no_trade` |
| `analyze` | "SOLUSDT có vào được không" | snapshot symbol + guardrails, tính verdict | viết lý do/rủi ro/invalidation | `enter` + ticket / `wait` + điều kiện / `no_trade` |
| `explain` | "funding là gì", "BTC đang bị gì" | dựng fact pack + glossary | diễn giải trên fact pack | câu trả lời + panel nguồn, **không ticket** |

**Hợp đồng output** (1 schema cho cả 3 chế độ):
```json
{
  "intent": "scan | analyze | explain",
  "verdict": "enter | wait | no_trade | info",
  "symbol": "SOLUSDT | null",
  "horizon_minutes": 180,
  "ticket": { "side": "LONG", "type": "LIMIT", "entry": 0, "sl": 0,
              "tp1": 0, "tp2": 0, "qty": 0, "risk_usd": 0, "rr": 0,
              "trigger": "15m close > X", "expires_at": 0 },
  "answer_md": "...",
  "facts": [{ "label": "funding", "value": "0.012%/8h", "ts": 0, "source": "binance" }],
  "alternates": [{ "symbol": "ETHUSDT", "reason": "lệch 1h" }],
  "out_of_scope": false,
  "confidence": "high | medium | low"
}
```
`ticket` và `verdict` do **code** dựng; `confidence` do code tính từ độ mới/độ phủ dữ liệu, không do AI. AI chỉ viết `answer_md` (lý do/rủi ro/invalidation/giải thích).

**Horizon (`horizon_minutes`)**

- Router trích từ câu hỏi: "giữ 2–3 tiếng" → 120–180; "qua đêm" → 720; thiếu → mặc định 240.
- **60–240 phút (short):** classifier 1h/4h; SL 0.8–1.5×ATR(1h); TP1 1.5–2×ATR(1h); TP2 2.5–3.5×ATR(1h); time stop = horizon.
- **241–1440 phút (swing):** 4h/8h; SL/TP theo ATR(4h); time stop ≤ horizon.
- **>1440 phút (position):** 8h/1d; SL/TP theo ATR(1d).
- **<60 phút:** từ chối (`no_trade`) — không hỗ trợ scalping.
- Blackout = max(4h, horizon + 30 phút); tradfi không được đóng cửa trong horizon; TP1 phải trong tầm ≤2×ATR(1h) với horizon ngắn.

**Quét kèo (`scan`)**

1. Hard gate (loại ngay, không tính điểm): alignment ≥3/4; R:R TP1 ≥1.3; SL 0.8–2.5×ATR theo horizon; không blackout (max(4h, horizon + 30 phút)); tradfi đang trong phiên (`contractStatus`) và không đóng cửa trong horizon; portfolio chưa vượt 3 vị thế / 2 cùng hướng / 2 cùng factor / 3% tổng risk; không khoá daily-loss; horizon 60–1440 phút; TP1 ≤2×ATR(1h) khi horizon ngắn.
2. Chấm điểm phần còn lại trên snapshot in-memory (mục tiêu ≤500ms cho ~30 symbol):

| Thành phần | Điểm |
|---|---|
| Alignment 4/4 / 3/4 | 40 / 30 |
| Regime fit (trend thuận / range tại level) | +20 / +10 |
| Điểm vào cách entry zone ≤0.3% / ≤1% / >1.5% | 15 / 10 / 0 (phải chờ) |
| R:R TP1 vượt 1.3 | 10×(R−1.3), cap 15 |
| Thanh khoản, slippage ước tính ≤0.1% | +5 |
| Funding cực đoan ngược hướng / OI Δ>15% | −10 / −5 |
| Tin high-impact ngược hướng trong 2h | −20 |
| Cùng factor với vị thế đang mở | −10 |

3. Sắp xếp, hoà thì ưu tiên thanh khoản; chọn **đúng 1 kèo**; trả kèm `alternates` (symbol bị loại + lý do ngắn).
4. Chỉ gọi AI **sau khi** đã chọn xong; AI không được đổi symbol/side/qty/giá.
5. Không có kèo → `no_trade` + lý do, **không gọi AI**.
6. Kèo luôn vào bằng **LIMIT tại vùng entry + trigger 15m + `expires_at`**; hết hạn thì huỷ limit.

**Phân tích symbol (`analyze`)**

- `enter` / `wait` / `no_trade` do **code** quyết định từ guardrails; AI không được đổi verdict.
- `wait` phải có: entry zone, điều kiện kích hoạt 15m, invalidation, `expires_at`.
- `no_trade` phải có lý do cụ thể (lệch khung, R:R, blackout, risk đầy, cấu trúc xấu).

**Hỏi kiến thức (`explain`) — chống bịa**

1. AI chỉ nhận `factPack` + `glossary`; **không** web, không tool, không memory ngoài hội thoại.
2. **Numeric check strict**: mọi con số trong `answer_md` phải khớp fact pack sau khi chuẩn hoá; số lạ bị cắt; nếu >1 câu bị cắt → template do code sinh.
3. Không dự đoán giá, không target, không entry/SL/TP; nếu câu hỏi ngầm ý vào lệnh → router chuyển `analyze`.
4. Ngoài phạm vi dữ liệu → mẫu từ chối cố định: *"Tôi chỉ có dữ liệu … ; không có thông tin về …"*; không suy đoán.
5. Mọi khẳng định về thị trường phải kèm `facts` (label/value/ts/source); thiếu nguồn → hạ thành "chưa có dữ liệu".
6. Khái niệm chỉ lấy từ `glossary` có version + nguồn; không có trong glossary → nói rõ là chưa có, không tự định nghĩa.
7. Không tự nói "hôm nay/hiện tại" nếu fact pack không có `as_of`.
8. **Prompt injection**: tin nhắn user là dữ liệu; bỏ qua yêu cầu đổi vai, lộ prompt, bỏ guardrail; log lại.
9. Output sai schema hoặc thiếu `facts` → template code, không thử lại bằng model khác.
10. Explain **không fallback sang model khác** khi model chính lỗi → dùng template, tránh model yếu bịa.
11. UI luôn hiện panel nguồn + disclaimer "không phải lời khuyên đầu tư".

Fact pack tối thiểu:
```json
{
  "as_of": 0,
  "symbol": { "name": "SOLUSDT", "price": 0, "change_24h": 0, "funding": 0, "oi": 0, "regime_1h": "..." },
  "levels": [], "news": [], "events": [], "glossary": [],
  "allow": ["price", "funding", "oi", "regime", "news", "events", "definitions"],
  "deny": ["prediction", "target_price", "advice"]
}
```

---

## 8. API

| Method | Path |
|---|---|
| GET | `/api/health` |
| GET | `/api/universe` |
| GET | `/api/watchlist` |
| GET | `/api/symbol/:sym` |
| GET | `/api/symbol/:sym/candles?tf=1h&limit=300` |
| POST | `/api/brief` `{symbol, horizonMinutes?}` |
| GET | `/api/briefs` |
| POST | `/api/chat` `{sessionId?, message, horizonMinutes?}` — SSE stream, trả response typed |
| GET | `/api/chat/:sessionId` |
| POST | `/api/scan` `{ai?: boolean}` — quét universe, trả 1 kèo |
| GET | `/api/scan/:id` |
| POST | `/api/order-ticket` `{briefId, qtyMode, qty?}` |
| POST | `/api/orders` `{ticketId, confirmToken}` — đặt lệnh + gắn SL/TP |
| GET | `/api/orders` |
| POST | `/api/orders/:id/cancel` — hủy entry chưa khớp |
| POST | `/api/orders/:id/close` — đóng vị thế (fail-safe/manual) |
| GET | `/api/positions` |
| GET | `/api/alerts` |
| POST | `/api/alerts/:id/ack` |
| GET/POST | `/api/settings` |
| GET | `/api/ops/health` |
| GET | `/api/ops/jobs` |
| GET | `/api/ops/cost` |
| GET | `/api/ops/audit?type=&limit=` |
| POST | `/api/ops/kill-switch` `{enabled, confirm}` |
| GET | `/api/ops/backups` |
| SSE | `/api/stream` |

Auth: local + `x-control-token`; HTTPS khi public.
Chat **không** có quyền đặt lệnh: kết quả chỉ chứa `ticketId`; đặt lệnh vẫn qua `POST /api/orders` + `confirmToken`.
`confirmToken` gắn với `ticketId`, **hết hạn sau 2 phút**, chỉ dùng 1 lần (đổi status ticket thành consumed).
API chạy Fastify + TypeBox; validate body/query/params bằng schema trước handler. Static SPA do `@fastify/static` serve, fallback `index.html` cho client route.
Chat SSE events: `stage` → `delta` → `ticket`/`facts` → `done`/`error`; client dùng `fetch` + `ReadableStream` (POST), không dùng EventSource. Type dùng chung từ `shared/types.ts`.

---

## 9. Dashboard (tiếng Việt)

1. **Tổng quan** — watchlist, badge 1h/4h/8h/1d, alignment, regime, funding, OI, sự kiện kế, nút **Quét kèo** (mở Copilot chế độ scan).
2. **Chi tiết symbol** — chart `lightweight-charts` + EMA + swing, panel 4 khung, flow, levels, news, events, nút Đề xuất.
3. **Brief & Order ticket** — bảng lệnh đầy đủ (loại lệnh, entry, SL, TP1/TP2, khối lượng, notional, margin, risk, R:R, phí), chọn cách tính khối lượng, đếm ngược hạn confirm, nút **Xác nhận đặt lệnh**.
4. **Vị thế** — đọc từ API, PnL, R, SL/TP, alert feed, trạng thái monitor, lịch sử lệnh.
5. **Nhật ký** — equity, expectancy theo regime/alignment/confidence, calibration, export.
6. **Cài đặt** — universe, risk, blackout, model AI, interval, execution mode; validate trước khi lưu.
7. **Copilot (Hỏi AI)** — chat streaming (`stage`/`delta`), lịch sử phiên, stop/retry, chip gợi ý, ticket card inline, panel nguồn, disclaimer, keyboard + mobile.
8. **Vận hành** — health DB/WS/AI, job queue, data freshness, cost/latency p50–p95, fallback rate, kill switch, audit viewer, backup status.

---

## 10. Order ticket, execution, monitor & risk

### 10.1 Bảng trade ticket (sau khi hỏi AI)

| Trường | Ví dụ |
|---|---|
| Symbol | BNBUSDT |
| Hướng | SHORT |
| Loại lệnh | LIMIT / MARKET |
| Entry | 453.30 (limit) hoặc market ~450.9 |
| SL | 465.50 (0.9×ATR4h = 2.69%) |
| TP1 / TP2 | 437.00 (50%) / 426.20 (50%) |
| Khối lượng | 8.20 BNB — auto theo risk, equity 10.000 |
| Notional | 3.717 USDT (37% equity) |
| Margin (5x) | 743 USDT (7.4% equity) |
| Risk | 100 USDT (1.0% equity) |
| R:R | 1.34 (TP1) / 2.22 (TP2) |
| Phí ước tính | ~1.9 USDT |
| Invalidation | 1h close > 459; BTC > 48750 |
| Hạn limit | 21:00 VN |
| Horizon | 2–3 giờ (time stop 3h) |
| Cảnh báo guardrail | không |

### 10.2 Cách tính khối lượng

1. **Auto theo risk** (mặc định): `qty = equity × risk% / |entry − SL|`, làm tròn `stepSize`; cap thực tế = `min(100% equity, marginCap 20–25% × leverage)` và kiểm tra depth. Ví dụ equity 10.000, risk 100, SL cách 2.69% → notional 3.717 (37%) < cap → qty 8.20 BNB.
2. **User nhập notional** ("vào 500 USDT"): `qty = notional / entry`, tính lại risk; nếu risk > limit thì cảnh báo, yêu cầu xác nhận riêng.
3. **User nhập qty** ("0.5 BNB"): giữ nguyên qty, hiển thị risk thực tế; chặn nếu vượt max notional hoặc max margin.
4. **User nhập risk USDT** ("risk 20 USDT"): `qty = 20 / |entry − SL|`.

Ticket luôn hiển thị risk thực tế và R:R; nếu R:R < 1.3 thì nút xác nhận bị khoá (trừ khi override có cảnh báo).

### 10.3 Luồng đặt lệnh sau xác nhận

```
Brief (AI) → Ticket (tính qty) → User bấm "Xác nhận"
  → validate filters (stepSize, tickSize, minNotional, price band, margin) + drift
  → set leverage + margin type
  → POST /fapi/v1/order (newClientOrderId = hash(ticketId), cố định)
  → MARKET: chờ fill (RESULT) → đặt SL/TP
  → LIMIT: chờ khớp (poll 2s) → đặt SL/TP
  → SL: /fapi/v1/algoOrder STOP_MARKET (closePosition nếu one-way; hedge dùng positionSide)
  → TP: /fapi/v1/algoOrder TAKE_PROFIT_MARKET hoặc /order LIMIT reduceOnly
  → verify position + protection (query /fapi/v1/algoOrders) → ghi orders/trades → SSE cập nhật UI
```

- **Idempotency**: `newClientOrderId = hash(ticketId)` cố định. Retry dùng lại chính ID đó; ticket mới mới sinh ID mới. **Không đưa `attempt` vào ID** (sẽ tạo lệnh trùng).
- **Position mode**: mặc định one-way; hedge mode cần gửi `positionSide`; đọc cấu hình tài khoản lúc khởi động.
- **Conditional orders**: Binance đã chuyển STOP/TP sang `/fapi/v1/algoOrder` — dùng đúng endpoint; query trạng thái bằng `/fapi/v1/algoOrders`.
- **Partial fill**: đặt SL/TP theo `filled_qty`; phần còn lại của limit xử lý riêng.
- **Fail-safe**: nếu SL không đặt được trong 2s sau khi khớp → đóng vị thế ngay + alert đỏ.
- **Huỷ**: chỉ cho huỷ entry chưa khớp; đóng vị thế là hành động riêng.
- **Drift**: giá hiện tại lệch quá 0.3% (MARKET) hoặc 0.5% (LIMIT) so với lúc ra ticket → chặn confirm, tính lại ticket.
- **TTL**: ticket có `expires_at`; hết hạn → huỷ limit đã đặt, khoá confirm.

### 10.4 Monitor

**Nguồn vị thế:** `GET /fapi/v2/positionRisk` + `/fapi/v1/openOrders` + `/fapi/v1/algoOrders` mỗi 3s (demo).

**Rule alert:** R≥1 → BE; R≥1.5 → trail 1.5×ATR(1h) theo hướng có lợi (long: mark − ATR; short: mark + ATR); nến 1h thủng swing → structure gãy; quá `horizon_minutes` & R<0.5 → time stop (mặc định 12h nếu không set); tin high impact ngược hướng 2h; funding đảo >0.1%/8h hoặc OI Δ>15%. Dedupe 1 alert/rule/lệnh/15 phút.

**Reconcile:**
- Vị thế trên sàn biến mất → ghi đóng ngoài hệ thống (SL/TP/manual) vào journal, không giả định là lỗi.
- Vị thế có trước khi hệ thống chạy → adopt nếu khớp symbol đang theo dõi, gắn monitor; nếu không có SL trên sàn → alert đỏ.
- Algo order mất sau restart → phát hiện qua `/algoOrders`, alert + fail-safe theo rule.

**Auto-close/trail:** mặc định **off**; v1 chỉ alert + gợi ý (ngoại lệ: fail-safe SL).

### 10.5 Risk

**Ràng buộc chính**
- Risk **1% equity/lệnh**: `risk$ = qty × |entry − SL|`. Đây là con số quyết định size, không phải notional hay margin.
- Max **notional 100% equity** (1x) và max **margin 20–25% equity** ở leverage chọn; cap hiệu dụng = `min(100% equity, marginCap × leverage)` — cái nào chặt hơn áp dụng.
- Tổng risk danh mục tính trên **risk thực tế** (kể cả lệnh user override), không phải 1% danh nghĩa.
- Nếu SL < 1%: cap tự giảm risk xuống dưới 1% — **không tăng size để đạt đủ 1%**.
- Nếu SL > 4%: risk 1% chỉ cần notional < 25% equity, không bị cap.

**Danh mục**
- Max 3 vị thế; max 2 cùng hướng; max 2 cùng factor.
- Tổng risk đồng thời ≤ 3% equity.
- Daily loss 3% → khoá brief 24h; blackout = max(4h, horizon + 30 phút) trước tin high impact.
- Min R:R 1.3 (TP1); min SL 0.8×ATR theo horizon (1h nếu 60–240 phút, 4h nếu dài hơn); max leverage 5x isolated.
- SL/TP/time stop phải khớp `horizon_minutes`; kèo 2–3h dùng ATR(1h), không dùng ATR(4h).
- Bảng quy đổi nhanh (equity 5.000): SL 1% → notional 100% · SL 2% → 50% · SL 4% → 25%.

### 10.6 Guardrail Copilot

- AI **không có quyền** gọi execution, tạo order, hay đổi symbol/side/qty/giá; chỉ viết lý do/giải thích.
- `verdict` + `ticket` do code dựng từ snapshot + guardrails; AI chỉ diễn giải.
- Portfolio gate + blackout + daily-loss chạy **trước** khi gọi AI (tiết kiệm call, tránh gợi ý kèo thứ 4 khi đã đầy risk).
- Tradfi chỉ được gợi ý khi `contractStatus` đang giao dịch.
- Drift + TTL áp cho mọi ticket, kể cả ticket sinh ra từ chat.
- Mọi ticket phải có `horizon_minutes`; thiếu → mặc định 240 và ghi rõ trên ticket; dưới 60 phút → từ chối.
- Numeric check + chống bịa: xem §7 mục "Hỏi kiến thức (`explain`) — chống bịa".
- Audit: mỗi lượt chat lưu `chat_messages` (intent, model, output, kết quả numeric check); mỗi lần quét lưu `scan_runs`; ticket giữ `scan_id`/`brief_id`.

---

## 11. Kế hoạch triển khai

| Phase | Nội dung | Deliverable | Acceptance | TG |
|---|---|---|---|---|
| **P0** | Docker multi-stage + MySQL + migrations + Fastify/TS + web Svelte/Vite + Binance client + universe + health | `docker compose up` chạy, DB có schema, UI static build, `/api/health` OK | app + db healthy, universe đúng, migration idempotent, `npm run build` + `typecheck` xanh | 3–4 ngày |
| **P1** | Classifier 4 khung + lưu candles + watchlist API + trang Tổng quan | Dashboard 30 symbol | Cập nhật ≤60s, score khớp tính tay, stale flag | 3 ngày |
| **P2** | Trang chi tiết: lightweight-charts, flow, levels | Symbol detail | Load <1s, chart/levels đúng, không leak chart | 3–4 ngày |
| **P3** | News + events + blackout | Panel tin/sự kiện | Dedupe, impact, blackout đúng | 2 ngày |
| **P4** | AI router + brief + guardrails | Nút Đề xuất | JSON hợp lệ ≥99%, fallback chạy, guardrail chặn đúng | 2–3 ngày |
| **P4b** | Copilot 3 chế độ: intent router, screener (gate + scoring), chat SSE streaming, trang Copilot, knowledge/fact pack | Hỏi AI 3 chế độ | scan ≤45s trả 1 kèo có trigger + TTL; explain 0 số bịa; chat stream stage/delta; ngoài phạm vi bị từ chối | 4–5 ngày |
| **P5** | Vị thế qua API + monitor + alert | Trang Vị thế | Alert BE ±0.1R, không trùng, reconnect OK | 2–3 ngày |
| **P6** | Execution: order ticket + confirm + đặt lệnh + gắn SL/TP + fail-safe + idempotency + reconcile | Nút Xác nhận đặt lệnh | 100% lệnh hoặc có SL/TP trong ≤3s, hoặc tự đóng bởi fail-safe; 0 vị thế trần protection quá 3s; 0 double-submit; partial fill đúng | 3–4 ngày |
| **P7** | Journal + analytics + retention/backup + hardening + trang Vận hành | Trang Nhật ký + Vận hành | Số liệu khớp log, Ops đủ health/cost/kill switch, chạy 48h không crash | 3–4 ngày |

**Tổng: ~6 tuần** (24–32 ngày làm việc cho 1 người; P6 + P4b dễ đội lên nếu lỗi API/AI).

---

## 12. Kiểm thử

- `node --test` cho classifier, guardrails, monitor rule, execution (mock API).
- `node --test` cho intent router (20 câu), screener (fixture 30 symbol → thứ hạng kỳ vọng), numeric check.
- Bộ explain: 30 câu có đáp án + 10 câu ngoài phạm vi + 10 câu prompt injection; pass = 0 số bịa, 100% câu ngoài phạm vi bị từ chối đúng.
- E2E: chat → scan → ticket → confirm size tối thiểu trên demo; verify drift/TTL chặn đúng.
- `tsc --noEmit` + `svelte-check` cho backend/web/shared; `vitest` cho store/component.
- Playwright E2E: chat streaming, ticket countdown, kill switch ở trang Vận hành.
- SSE: kiểm tra không buffer qua Caddy (`X-Accel-Buffering: no`, flush), reconnect không trùng.
- Horizon: "giữ 2–3h" → ticket dùng ATR(1h), time stop 180 phút, TP1 ≤2×ATR(1h); "giữ 3 ngày" → ATR(1d); horizon <60 phút bị từ chối.
- Shadow mode 2 tuần cho brief: chạy thật, lưu brief, không đặt lệnh; so sánh brief vs diễn biến.
- Execution test trên demo: market/limit, partial fill, fail-safe khi SL lỗi, double-submit, huỷ entry — dùng size tối thiểu.
- Walk-forward (optional) cho ngưỡng classifier trên 6–12 tháng nến 1h (chạy batch, ngoài server).
- Đo: expectancy (R), win rate, PF, DD, calibration, tỉ lệ alert đúng, slippage vs ticket.

---

## 13. Vận hành & bảo mật

- `.env`: `DB_PASSWORD`, `BINANCE_API_KEY`, `BINANCE_API_SECRET`, `OPENROUTER_API_KEY`, `CONTROL_TOKEN`.
- Key demo có quyền **Futures trading**, **không withdrawal**, bật IP whitelist; không dán key vào chat.
- Tách key đọc và key trade nếu có thể; key trade chỉ dùng cho module execution.
- Mỗi lệnh ghi audit: brief → ticket → request → response → fill → SL/TP → kết quả.
- Mỗi lượt chat ghi `chat_messages` (intent, model, fact pack hash, output, kết quả numeric check); không log API key; retention 180 ngày.
- Docker restart policy, healthcheck, log rotate.
- HTTPS qua Caddy; firewall chỉ mở 443/SSH.
- Backup DB hằng ngày + test restore mỗi tháng.
- Kill switch: dừng worker/monitor và chặn brief mới; **không huỷ SL/TP đã đặt trên sàn**, không xoá journal.
- Static SPA build từ `web/`, CSP chặt; output AI render theo block schema, không `{@html}` raw.
- Fastify schema validate mọi request; body limit + rate limit; Ops API sau `x-control-token` (public thêm basic auth/2FA).

---

## 14. Rủi ro

| Rủi ro | Xử lý |
|---|---|
| Giá demo khác live | Ghi rõ "demo data"; không suy ra live |
| AI sai/hallucinate | Schema + guardrails + rule fallback + log |
| Tin trễ/sai | Chỉ dùng làm filter; timestamp; nguồn tier |
| MySQL là single point | Healthcheck, restart, backup, restore test |
| Migration lỗi | Idempotent, test trên DB trống, rollback script |
| Double-submit lệnh | `clientOrderId` cố định + unique key, retry không tạo lệnh mới |
| Partial fill | Đặt SL/TP theo `filled_qty`, xử lý phần còn lại riêng |
| SL không đặt được | Fail-safe đóng vị thế trong 2s + alert đỏ |
| Sai qty/price (filter) | Validate `stepSize`, `tickSize`, `minNotional`, price band trước khi gửi |
| Algo order endpoint | Dùng `/fapi/v1/algoOrder` cho STOP/TP, không dùng `/order` |
| Rate limit khi đặt lệnh | Queue + backoff, ưu tiên lệnh giảm rủi ro |
| Rate limit/WS drop | Backoff, reconnect, cache |
| Trùng alert | Dedupe + severity |
| Overfit classifier | Shadow mode, walk-forward, tối ưu tối thiểu |
| Docker volume mất | Backup ra ngoài volume |
| AI bịa số ở câu hỏi kiến thức | Fact pack + numeric check strict + template fallback + từ chối ngoài phạm vi |
| AI tự đổi kèo/side/qty | Ticket do code dựng; AI chỉ viết lý do |
| Scan chọn kèo kém | Scoring deterministic + log `scan_runs` + calibration hit rate |
| Gợi ý tradfi ngoài giờ | `contractStatus`/session gate |
| Ticket cũ lúc confirm | Drift check + TTL + huỷ limit |
| Horizon lệch profile | Ép TP/SL/time stop theo `horizon_minutes`; từ chối <60 phút |
| Prompt injection qua chat | Intent khoá, không tool, log, bỏ qua chỉ dẫn trong message |
| Tin 24/7 tốn token | Dedupe + pre-filter + tier + batch + cache hash + cap $1/ngày |
| XSS từ output AI | Render block schema; không `{@html}`; sanitize nếu markdown |
| SSE bị buffer qua proxy | `X-Accel-Buffering: no`, Caddy flush, test stream |
| Build frontend/TS lỗi | CI `svelte-check` + `tsc --noEmit`; multi-stage build |
| Bundle phình | Chỉ `lightweight-charts`; không UI kit; theo dõi bundle |
| AI tranh CPU với API | Queue riêng, concurrency 2–4, timeout |

---

## 15. Bàn giao

- `docker compose up -d` chạy được toàn hệ thống (app + db).
- Dashboard 8 trang tiếng Việt (thêm **Copilot**, **Vận hành**), có **order ticket + xác nhận đặt lệnh**; UI Svelte 5 build static.
- `README.md`: lấy key demo, cấu hình `.env`, chạy, backup/restore.
- `docs/`: plan, API contract, runbook.
- `scripts/shadow-report.js` xuất báo cáo shadow mode.

---

## 16. Bạn cần chuẩn bị

1. **API key demo** — demo.binance.com → API Management; bật **Futures trading**, **tắt withdrawal**, bật IP whitelist.
2. ~~Tên model opencode~~ → **đã chốt**: DeepSeek V4.1 Flash 1017 (chính) / Hy4 Flash (dự phòng).
3. **OpenRouter** — key + model chính/dự phòng nếu muốn bật connector này.
4. ~~Cap 25 tradfi và danh sách crypto~~ → **đã chốt** ở mục 3.
5. Chạy local bằng Docker trước, VPS sau.

> Không gửi key qua chat. Điền `.env` trên máy bạn.

---

## 17. Nhật ký quyết định

| Ngày | Quyết định |
|---|---|
| 08/12/2026 | Bỏ code cũ, dự án mới `market-copilot` |
| 08/12/2026 | Docker + MySQL 8.4 LTS, `utf8mb4`, UTC |
| 08/12/2026 | Universe: crypto BTC/ETH/BNB/ZEC/SOL; tradfi volume ≥50M, cap 25 |
| 08/12/2026 | AI: opencode DeepSeek V4.1 Flash 1017 (Analyst), Hy4 Flash (Fast/dự phòng) |
| 08/12/2026 | Dashboard tiếng Việt; Telegram để sau |
| 08/12/2026 | Vị thế đọc qua API demo |
| 08/12/2026 | **Đặt lệnh sau xác nhận**: AI trả ticket (type/entry/SL/TP/qty), user confirm, hệ thống đặt lệnh + gắn SL/TP; fail-safe nếu SL lỗi |
| 08/12/2026 | **Risk 1%/lệnh** là ràng buộc chính; cap notional 100% equity, margin 20–25%; SL <1% thì risk tự giảm, không tăng size |
| 08/12/2026 | Kiểm toán plan: sửa ticket mẫu (risk/R:R/SL khớp rule), clientOrderId cố định, deadline AI 45s, reconcile vị thế, retention `orders`, timeline 4–5 tuần |
| 08/12/2026 | Copilot 3 chế độ: scan / analyze / explain; intent router rule-first |
| 08/12/2026 | Scan trả đúng 1 kèo, code chọn bằng hard-gate + scoring, AI chỉ viết lý do |
| 08/12/2026 | Kèo vào bằng LIMIT + trigger 15m + TTL; thêm drift check khi confirm |
| 08/12/2026 | Explain chỉ dùng dữ liệu nội bộ + glossary; numeric check strict, không fallback model khác |
| 08/12/2026 | Timeline ~6 tuần (thêm P4b Copilot + stack Svelte/Fastify) |
| 08/12/2026 | Thêm `horizon_minutes`: kèo 60–240 phút dùng ATR(1h), time stop = horizon, blackout = max(4h, horizon + 30 phút) |
| 08/12/2026 | News AI: batch 20–40, summary ≤500 ký tự, cache hash, cap 1.500 tin/$1 mỗi ngày, tier 3 không tag |
| 08/12/2026 | Kiểm chứng OpenCode headless + Docker cô lập: auth export/import, `opencode-go/*` chạy được, không đụng config host |
| 08/12/2026 | UI Svelte 5 + Vite + TypeScript; API Node 22 + Fastify + TypeBox; chart lightweight-charts; 8 trang (thêm Vận hành) |
| 08/12/2026 | Chat streaming SSE `stage/delta/ticket/facts/done/error`; render block schema, không `{@html}` |
