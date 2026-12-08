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
| `npm run dev` không đọc `.env` | `src/config.ts` tự load `.env` nếu có; kiểm tra file tồn tại. |
| TypeScript lỗi sau update | `npm run typecheck`; kiểm tra version Node >= 22.12. |

## 9. Bảo mật

- Không commit `.env`, key, token.
- Key Binance demo: Futures trading, không withdrawal, IP whitelist.
- Public: HTTPS + basic auth/2FA, `CONTROL_TOKEN` mạnh.
- Kiểm tra `docker image inspect` không chứa secret.
