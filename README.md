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

## Lưu ý demo

- Universe/filters phải lấy từ `demo-fapi.binance.com` khi chạy demo; demo hiện có ~47 tradfi, production nhiều hơn. Không hardcode symbol.
- STOP/TP dùng `/fapi/v1/algoOrder` với `triggerPrice`; xem `docs/api-contract.md`.

## Backtest entry methods

Kết quả 240 ngày (18 crypto + 12 tradfi, có phí/slippage, IS/OOS, cluster theo ngày):
**0/162 ô có lãi ròng**; gross edge +0.01…+0.10R bị phí 0.06–0.46R ăn hết. Flow alignment
(taker buy/sell) chỉ là modifier +0.05…+0.12R trên trend pullback; 15m và tradfi 15m bị loại.
Chi tiết: `docs/backtest-entry-methods.md`.

```bash
npm run backtest        # -> research/backtest/out/matrix.csv + report.md
npm run backtest:exit   # -> research/backtest/out/exit-test.md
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
| `npm run backtest` | Backtest ma trận entry methods (240 ngày, 18 crypto + 12 tradfi) |
| `npm run backtest:exit` | Kiểm định exit geometry (1R/1.5R vs 2R/3R vs SL+time) |

## Cấu trúc

```text
src/              API, worker, classifier, screener, execution, monitor
shared/           Type dùng chung server <-> web
web/              Svelte 5 + Vite
db/migrations/    SQL migration
scripts/          backup, restore, shadow report
docs/             plan_v2.md, task_v2.md, API contract, runbook
```

## Bảo mật

- Không commit `.env`; chỉ commit `.env.example`.
- Key Binance demo: bật Futures trading, tắt withdrawal, IP whitelist.
- Public: bật Caddy HTTPS + basic auth/2FA; đặt `CONTROL_TOKEN` mạnh.
- Không log API key/secret.

## Tài liệu

- `docs/plan_v2.md` — kế hoạch hiện hành (risk động, reachability, rule theo horizon)
- `docs/task_v2.md` — breakdown task/phase hiện hành (P0–P9)
- `docs/system-v2.md` — tóm tắt kiến trúc v2
- `docs/api-contract.md` — hợp đồng API
- `docs/runbook.md` — vận hành
- `docs/PLAN.md`, `docs/task.md` — bản cũ, chỉ để tham khảo lịch sử
