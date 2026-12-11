# API Contract (v0.1)

Base URL local: `http://127.0.0.1:8787`

## Auth

- Gửi `x-control-token: <CONTROL_TOKEN>` cho mọi `/api/*`, trừ `/api/health`.
- SSE có thể dùng `?token=<CONTROL_TOKEN>` nếu client không set được header.
- Nếu `CONTROL_TOKEN` rỗng (dev), API không chặn.
- Lỗi chuẩn: `{ "error": "unauthorized" }`.

## Health

```http
GET /api/health
```

`200`:

```json
{ "ok": true, "db": "ok", "env": "production", "ts": 1796744085423 }
```

`503` khi DB không kết nối được:

```json
{ "ok": false, "db": "down", "env": "production", "ts": 1796744085423 }
```

## Endpoints

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/api/universe` | crypto + tradfi đang active |
| GET | `/api/watchlist` | snapshot + timestamp + stale flag |
| GET | `/api/symbol/:sym` | chi tiết 1 symbol |
| GET | `/api/symbol/:sym/candles?tf=1h&limit=300` | nến |
| POST | `/api/brief` `{symbol, horizonMinutes?}` | AI brief + guardrails |
| GET | `/api/briefs` | audit |
| POST | `/api/chat` `{mode: "ask"\|"execute", message}` | JSON; `ask` read-only, `execute` draft + confirm |
| POST | `/api/chat/confirm` `{draftId}` | xác nhận draft EXECUTE (idempotent) |
| POST | `/api/chat/cancel` `{draftId}` | huỷ draft EXECUTE |
| GET | `/api/scan?hours=&limit=&rows=&refresh=1` | trả cache ngay; quét nền single-flight (không block) |
| GET | `/api/scan/status` | tiến độ quét realtime (scanned/total/rate/eta) |
| POST | `/api/order-ticket` `{briefId, qtyMode, qty?}` | tính qty/risk |
| POST | `/api/orders` `{ticketId, confirmToken}` | đặt lệnh + SL/TP |
| GET | `/api/orders` | lịch sử |
| POST | `/api/orders/:id/cancel` | huỷ entry chưa khớp |
| POST | `/api/orders/:id/close` | đóng vị thế |
| GET | `/api/positions` | đọc từ Binance demo |
| GET | `/api/alerts` | alert feed |
| POST | `/api/alerts/:id/ack` | xác nhận alert |
| GET/POST | `/api/settings` | cấu hình runtime |
| GET | `/api/ops/health` | health chi tiết |
| GET | `/api/ops/jobs` | trạng thái job |
| GET | `/api/ops/cost` | token/cost/latency |
| GET | `/api/ops/audit?type=&limit=` | audit |
| POST | `/api/ops/kill-switch` `{enabled, confirm}` | bật/tắt |
| GET | `/api/ops/backups` | trạng thái backup |
| SSE | `/api/stream` | snapshot watchlist/positions/alerts + event `scan` (tiến độ quét) |

## Chat (JSON, 2 mode)

`POST /api/chat` nhận:

```json
{ "mode": "ask", "message": "7 gate là gì?" }
```

- `mode` thiếu → `ask`; `mode` lạ → `400`.
- `ask` trả JSON, **không mutate**:
  ```json
  { "mode": "ask", "intent": "knowledge|data|external|refuse|clarify", "answer": "...", "citations": ["file:line"], "data": {} }
  ```
- `execute` trả JSON; hành động đóng/vào lệnh chỉ tạo draft:
  ```json
  { "mode": "execute", "action": "close|enter|plan", "draftId": "drf_...", "preview": { "symbol": "BNBUSDT" }, "reply": "..." }
  ```
- `POST /api/chat/confirm` `{draftId}` mới thực thi; gọi 2 lần không double.
- `POST /api/chat/cancel` `{draftId}` huỷ draft.
- ASK không có đường nào chạm executor; EXECUTE vẫn cần confirm.
- Chat **không** đặt lệnh trực tiếp. Không dùng SSE cho chat (contract cũ đã bỏ).

## Conditional orders (Binance USD-M)

STOP/TP của Binance Futures **không** đặt qua `/fapi/v1/order` (trả `-4120`). Dùng:

```text
POST /fapi/v1/algoOrder
algoType=CONDITIONAL
triggerPrice=<giá kích hoạt>   // KHÔNG dùng stopPrice
clientAlgoId=<id>
```

- **SL toàn vị thế:** `STOP_MARKET`, `closePosition=true`, không gửi `quantity`/`reduceOnly`.
- **TP từng phần:** `TAKE_PROFIT_MARKET`, `quantity`, `reduceOnly=true`; 2 TP = 2 lệnh riêng.
- **Trigger:** `STOP_MARKET BUY` khi giá ≥ trigger; `TAKE_PROFIT_MARKET BUY` khi giá ≤ trigger.
- **Danh sách mở:** `GET /fapi/v1/openAlgoOrders`.
- **Huỷ:** `DELETE /fapi/v1/algoOrder?symbol=&algoId=`.
- `workingType=MARK_PRICE`, `priceProtect=true`; giá trigger phải đúng `tickSize`.
- **Partial entry:** nếu LIMIT chỉ khớp một phần, huỷ phần còn lại và đặt SL/TP theo `filled_qty`.

**Demo universe:** lấy `exchangeInfo`/ticker từ cùng môi trường. Demo hiện ~47 `TRADIFI_PERPETUAL`, production 250+; symbol như BZUSDT có thể không tồn tại trên demo. Không hardcode symbol/filter; đọc `minNotional`, `stepSize`, `tickSize` từng symbol.

## Quy ước

- Thời gian: epoch ms UTC.
- Mọi số liệu có `ts` + `source` khi trả cho UI.
- `verdict`: `enter | wait | no_trade | info`.
- `intent`: `scan | analyze | explain`.
- Không trả secret/key trong bất kỳ response nào.
