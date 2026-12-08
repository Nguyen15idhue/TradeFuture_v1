# Market Copilot

Copilot quyết định cho trader: gom dữ liệu realtime, phân loại xu hướng 4 khung, tổng hợp tin/sự kiện, và khi bạn hỏi sẽ trả **trade ticket** đã qua guardrails. Bạn xác nhận thì hệ thống mới đặt lệnh trên Binance Demo và tự gắn SL/TP.

> Dữ liệu demo. Không phải lời khuyên đầu tư. Không auto-trade, không DCA/grid.

## Stack

- Node 22 + Fastify + TypeScript
- MySQL 8.4 + `mysql2`
- Svelte 5 + Vite + TypeScript (build static)
- `lightweight-charts` cho nến
- OpenCode (DeepSeek V4.1 Flash 1017 / Hy4 Flash)

## Quick start (local)

```bash
cp .env.example .env          # Windows: Copy-Item .env.example .env
npm install
docker compose up -d db
npm run migrate
```

Chạy API:

```bash
npm run dev                   # http://127.0.0.1:8787
```

Chạy UI (terminal khác):

```bash
npm run dev:web               # http://127.0.0.1:5173 (proxy /api)
```

## Build & Docker

```bash
npm run build                 # build web -> public/, server -> dist/
docker compose up -d --build
```

Mở `http://127.0.0.1:8787`. Caddy chỉ bật khi public:

```bash
docker compose --profile public up -d --build
```

## Scripts

| Lệnh | Việc |
|---|---|
| `npm run dev` | API + worker, watch mode |
| `npm run dev:web` | Vite dev server |
| `npm run build` | Build web + server |
| `npm run typecheck` | `tsc` + `svelte-check` |
| `npm run migrate` | Chạy migration (idempotent) |
| `npm test` | Test backend |
| `npm run test:web` | Test frontend |

## Cấu trúc

```text
src/              API, worker, classifier, screener, execution, monitor
shared/           Type dùng chung server <-> web
web/              Svelte 5 + Vite
db/migrations/    SQL migration
scripts/          backup, restore, shadow report
docs/             PLAN.md, task.md, API contract, runbook
```

## Bảo mật

- Không commit `.env`; chỉ commit `.env.example`.
- Key Binance demo: bật Futures trading, tắt withdrawal, IP whitelist.
- Public: bật Caddy HTTPS + basic auth/2FA; đặt `CONTROL_TOKEN` mạnh.
- Không log API key/secret.

## Tài liệu

- `docs/PLAN.md` — kế hoạch tổng thể
- `docs/task.md` — breakdown task/phase
- `docs/api-contract.md` — hợp đồng API
- `docs/runbook.md` — vận hành
