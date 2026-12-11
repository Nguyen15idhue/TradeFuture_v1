# Runbook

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
