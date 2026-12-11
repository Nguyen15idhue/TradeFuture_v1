# API Contract (v0.1)

Base URL local: `http://127.0.0.1:8787`

## Auth

- Browser: đăng nhập bằng tài khoản duy nhất trong `auth_users`; server set cookie `copilot_session` (HttpOnly, SameSite=Lax).
- Lần đầu chưa có tài khoản: `GET /api/auth/me` trả `setup:false`; gọi `POST /api/auth/setup` một lần để tạo tài khoản (lưu hash scrypt trong DB). Sau đó setup bị khoá.
- Script/API: vẫn có thể dùng `x-control-token: <CONTROL_TOKEN>` hoặc `?token=` cho SSE.
- Public: `/api/health`, `/api/auth/*`. Mọi `/api/*` khác cần session cookie hoặc token.
- Lỗi chuẩn: `{ "error": "unauthorized" }` (401).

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
| GET | `/api/auth/me` | `{setup, authenticated, tokenValid, user}` |
| POST | `/api/auth/setup` `{username,password}` | tạo tài khoản duy nhất (chỉ khi chưa có) |
| POST | `/api/auth/login` `{username,password}` | đăng nhập, set cookie session |
| POST | `/api/auth/logout` | xoá session cookie |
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
| POST | `/api/alerts/ack-all` | ack mọi alert chưa xác nhận |
| GET | `/api/orders` | lệnh chờ trên sàn + plan chờ vào + plan inactive |
| GET | `/api/trades?period=day\|week\|month\|3m\|6m\|1y&symbol=&limit=` | lịch sử vị thế đã đóng (fill thật) |
| GET | `/api/reports?period=&symbol=` | metrics + equity curve + PnL ngày + theo symbol/lý do |
| GET | `/api/logs?limit=&level=&q=&since=` | log ứng dụng trong bộ nhớ (2.000 dòng gần nhất) |
| GET/POST | `/api/settings` | cấu hình runtime |
| GET | `/api/ops/health` | health chi tiết |
| GET | `/api/ops/jobs` | trạng thái job |
| GET | `/api/ops/cost` | token/cost/latency |
| GET | `/api/ops/audit?type=&limit=` | audit |
| POST | `/api/ops/kill-switch` `{enabled, confirm}` | bật/tắt |
| GET | `/api/ops/backups` | trạng thái backup |
| SSE | `/api/stream` | snapshot watchlist/positions/alerts + event `scan` (tiến độ quét) |

## Chat (agent + tool-calling, 2 mode)

`POST /api/chat` nhận:

```json
{ "mode": "ask", "message": "quét 8h chọn kèo tốt nhất", "sessionId": "chat_abc123" }
```

- `mode` thiếu → `ask`; `mode` lạ → `400`.
- `sessionId` (tuỳ chọn) lưu lịch sử + summary dài hạn; thiếu → `default`.
- **Không còn rule-router**: model tự chọn tool theo schema; code thực thi tool và lặp đến khi model trả lời.
- `ask` chỉ nhận tool đọc: `scan`, `rank_plans`, `factpack`, `evaluate_plan`, `review_plan`, `knowledge_search`, `external_search`, `positions`, `risk`, `journal`.
- `execute` nhận thêm tool ghi: `create_plan`, `create_close_draft`, `create_enter_draft`. Không có tool confirm.
- `ask` trả JSON, **không mutate**:
  ```json
  { "mode": "ask", "intent": "agent", "answer": "...", "citations": ["file:line"], "tools": ["rank_plans"], "data": {}, "sessionId": "chat_abc123" }
  ```
- `execute` trả JSON; plan/draft:
  ```json
  { "mode": "execute", "action": "plan|close|enter", "draftId": "drf_...", "preview": { "symbol": "BNBUSDT" }, "reply": "...", "tools": ["create_close_draft"] }
  ```
- `POST /api/chat/confirm` `{draftId}` mới thực thi; gọi 2 lần không double.
- `POST /api/chat/cancel` `{draftId}` huỷ draft.
- ASK không có tool ghi trong danh sách nên không thể chạm executor, kể cả prompt injection; EXECUTE vẫn cần confirm.

`POST /api/chat/stream` (SSE) cùng body; phát timeline thật:

```text
event: open        { sessionId, mode }
event: stage       { phase: "thinking" }
event: reasoning   { text }
event: tool_call   { name, args }
event: tool_result { name, ok, summary, ms }
event: stage       { phase: "answering" }
event: delta       { text }
event: done        { response: ChatResponse }
event: error       { message }
```

`GET /api/chat/sessions` → danh sách phiên (title, messages, updatedAt).
`GET /api/chat/sessions/:id` → messages + summary.

Chat **không** đặt lệnh trực tiếp; confirm luôn do người dùng bấm.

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
