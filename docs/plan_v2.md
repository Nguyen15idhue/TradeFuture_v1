# Market Copilot v2 — Kế hoạch hệ thống (bản độc lập)

Phiên bản: 2.0 · Ngày: 2026-12-09 · Trạng thái: thiết kế đã calibrate, chưa code

---

## 0. Tóm tắt điều hành

Market Copilot v2 là hệ thống hỗ trợ quyết định và thực thi lệnh perpetual futures (crypto + TradFi) trên Binance, chạy demo trước, có xác nhận của người dùng trước mọi lệnh.

Khác biệt cốt lõi so với cách làm thông thường:

1. **Risk, SL, TP không phải hằng số.** Chúng là output của stop width, volatility, chất lượng kèo và horizon.
2. **Mục tiêu phải nằm trong biên độ thật của horizon.** Nếu 1R vượt P75 của biên độ di chuyển trong h horizon → không vào.
3. **Rule khác nhau theo loại tài sản × horizon**, không dùng một bộ luật cho mọi trường hợp.
4. **Code giữ toàn bộ con số và luật rủi ro.** Hai AI chỉ đọc dữ liệu, viết memo và phản biện; không được tạo số, không được tăng size.
5. **Edge đến từ việc từ chối.** Calibrate 240 ngày cho thấy không bộ rule nào tạo lợi nhuận ổn định; giá trị thật nằm ở lọc bớt kèo xấu và kiểm soát rủi ro.
6. **Mọi quyết định tái lập được**: cùng fact pack + cùng rule → cùng kết quả, có log để audit.

---

## 1. Nguyên tắc thiết kế (bất biến)

| # | Nguyên tắc | Hệ quả kỹ thuật |
|---|---|---|
| 1 | Thực tế > lý thuyết | Risk/SL/TP tính từ dữ liệu của chính symbol, không áp 1% cho mọi lệnh |
| 2 | Không có risk cố định | `riskPct` là hàm của stop width, gate pass, ATR, drawdown |
| 3 | Mục tiêu phải khả thi | Gate `reach`: TP1 ≤ 0.7×P75(h), TP2 ≤ P90(h), SL ≤ 1.5×P75(h) |
| 4 | Code giữ số | AI không được sinh số mới; numeric check bắt buộc |
| 5 | AI chỉ phản biện | Critic có quyền VETO, không có quyền APPROVE vượt gate |
| 6 | Từ chối là edge | Hệ thống mặc định NO_TRADE; chỉ vào khi đủ điều kiện |
| 7 | Tái lập & audit | Fact pack hash + rule version + 2 memo + order log |
| 8 | Demo-first | Không auto-trade; mọi lệnh cần `/enter` + confirm |
| 9 | Linh động theo tình huống | Vol thấp/cao, spread rộng, off-hours, gap, tin, drawdown đều có hành vi riêng |
| 10 | Tách môi trường | `DATA_ENV` (giá để phân tích) và `EXEC_ENV` (nơi đặt lệnh) độc lập; không trộn universe, filters, metrics |

---

## 2. Phạm vi

### 2.1 Trong phạm vi
- USDT-M perpetual futures: `PERPETUAL` và `TRADIFI_PERPETUAL`.
- Universe: quoteVolume 24h ≥ 30.000.000 USDT.
- Chức năng: quét, chấm gate, dựng plan, thực thi, monitor, journal, review, hiệu chỉnh rule.

### 2.2 Ngoài phạm vi (v2)
- Spot, options, coin-M, copy-trading, bot tự động không xác nhận.
- Multi-user, mobile app, backtest UI trực quan.
- Machine learning dự đoán giá.

---

## 3. Universe

### 3.1 Bộ lọc
```
contractType ∈ {PERPETUAL, TRADIFI_PERPETUAL}
quoteAsset = USDT
status = TRADING
onboardDate ≤ now − 30 ngày
quoteVolume24h ≥ 30.000.000 USDT
```

### 3.2 Quy tắc duy trì
- Refresh mỗi 15 phút.
- Symbol rơi dưới 20M trong 3 ngày liên tiếp → loại khỏi universe.
- Symbol mới đủ điều kiện → tự thêm, không cần deploy.
- Lưu metadata: `tickSize`, `stepSize`, `minQty`, `minNotional`, `maxLeverage`, `contractType`, `onboardDate`.

### 3.3 Thực tế đo được
- Ngày 2026-12-09: **479 symbol** đạt ≥30M.
- Trong một lần quét: 158 symbol có 4h và 1h cùng hướng.
- Universe này thay đổi theo ngày; không hardcode.

---

### 3.4 Môi trường demo vs live (bắt buộc tách)

**Vấn đề:** demo-fapi và live fapi có universe khác nhau (đo 2026-12-09, ngưỡng ≥30M: demo **30** TradFi / tổng 558, production **233** / tổng 755; danh sách thô còn lớn hơn). Có symbol chỉ tồn tại một bên. Filters, max leverage, minNotional, thanh khoản và độ sâu book cũng lệch. Dùng universe production để đặt lệnh demo sẽ tạo lệnh fail hoặc symbol không tồn tại.

**Tách 3 biến cấu hình:**

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `DATA_ENV` | `prod` | Nguồn klines để tính tín hiệu và backtest (giá thật) |
| `EXEC_ENV` | `demo` | Nơi đặt lệnh và đọc filters/leverage |
| `UNIVERSE_MODE` | `exec` | `exec` chỉ trade symbol có ở EXEC_ENV; `intersection` chỉ symbol có cả hai; `data` chỉ để nghiên cứu |

**Tam giác điều kiện:**

| Điều kiện | Định nghĩa | Hệ quả |
|---|---|---|
| Tradeable | Có trong `EXEC_ENV`, status TRADING, qv24h ≥30M **trên EXEC_ENV** | Được phép đặt lệnh |
| Researchable | Có trong `DATA_ENV`, đủ lịch sử ≥240 ngày | Được backtest/calibrate |
| Calibrated | Có trong cả hai, đủ mẫu | Được trade full size |

Quy tắc:
- Chỉ trade khi **Tradeable ∧ Calibrated**.
- `Tradeable ∧ !Calibrated` → probe 0.25% hoặc `NO_TRADE` (policy mặc định: probe).
- `!Tradeable` → không hiện trong `/allsymbol` của env; `/plan` trả `SYMBOL_NOT_TRADEABLE`.
- `Researchable ∧ !Tradeable` → vẫn backtest được, nhưng gắn nhãn `prod_only` và không đưa vào plan demo.

**Filters và leverage:**
- Luôn đọc từ `EXEC_ENV` tại thời điểm đặt lệnh; cache ≤15 phút.
- Không dùng filter của `DATA_ENV` để đặt lệnh.
- Nếu filter khác giữa hai env → log `filter_env_mismatch`, dùng exec env.

**Provenance:**
- Mọi bảng có cột `env` + `source`; composite key `(env, symbol, ts)`.
- Backtest ghi `data_env`, `exec_env`, `universe_hash`.
- Không trộn metrics giữa hai env; slippage demo không dùng để ước lượng live.

**Diff job hằng ngày:**

| Check | Hành vi |
|---|---|
| `missing_in_exec` | Symbol có trong data nhưng không có ở exec → loại khỏi plan demo |
| `missing_in_data` | Symbol có ở exec nhưng thiếu lịch sử → đánh dấu `uncalibrated` |
| `filter_changed` | tick/step/minNotional đổi → refresh cache, chặn plan cũ |
| `contract_type_changed` | PERPETUAL ↔ TRADIFI_PERPETUAL → loại khỏi universe đến khi review |

Alert nếu symbol đang có plan/vị thế mà biến mất khỏi `EXEC_ENV`.

**Ví dụ thực tế:**
- Đo 2026-12-09 với ngưỡng ≥30M: demo **30** TradFi (tổng 558), production **233** (tổng 755). `/allsymbol` trên demo chỉ trả 558; backtest vẫn dùng production 755.
- BZUSDT chỉ có trên production → backtest được, nhưng `/plan BZUSDT` trên demo trả `SYMBOL_NOT_TRADEABLE` kèm gợi ý symbol tương đương.
- Symbol mới list trên demo trước production → `demo_only`, không trade live cho đến khi có lịch sử production.

**Khi chuyển sang live:**
1. Đổi `EXEC_ENV=live`, giữ `DATA_ENV=prod`.
2. Universe tự mở rộng; chạy lại calibration trên fills live.
3. Không mang slippage/fill demo sang live.
4. Shadow 2 tuần trên live trước khi bật full size.

## 4. Dữ liệu — Fact Pack

Mỗi symbol có một fact pack JSON. Thiếu trường bắt buộc → `NO_TRADE`.

| Nhóm | Trường | Nguồn | Tần suất |
|---|---|---|---|
| Giá | 1m/15m/1h/4h/1d OHLCV, taker buy base/quote, số trade | `/fapi/v1/klines` | 15s–1m |
| Giá đánh dấu | mark, index, last, basis | `/fapi/v1/premiumIndex`, ticker | 5s |
| Cấu trúc | EMA20/50/200, ATR14, ADX14, Donchian20/55, swing 6/20, vị trí range, VWAP phiên | Tính từ klines | Mỗi nến đóng |
| Dòng tiền | taker ratio 1/3/15 nến, CVD từ aggTrades, delta divergence, absorption | klines + aggTrades | 15s |
| Phái sinh | funding hiện tại, 3 kỳ gần, next funding, OI hiện tại + Δ5m/1h/24h, long/short ratio, top trader ratio | `/fapi/v1/fundingRate`, `/futures/data/*` | 1m |
| Thanh khoản | spread, depth top 20/50 (bid/ask USD), imbalance | `/fapi/v1/depth`, bookTicker | 5s |
| Bối cảnh | BTC/ETH beta 1h/4h, sector, phiên (Asia/EU/US), tin có timestamp, lịch sự kiện | ticker + news | 1m–5m |
| Hợp đồng | tick, step, minNotional, leverage max, contractType, onboardDate | exchangeInfo | 15m |
| Tài khoản | balance, available, positions, margin, open orders, algo orders, fees, realized PnL | private API | 5s |

### 4.1 Chất lượng dữ liệu
- Giá cũ hơn 60s → `NO_TRADE`.
- Thiếu depth/funding/OI → `NO_TRADE`.
- Timestamp lệch server > 2s → cảnh báo, không giao dịch.
- Fact pack có `hash` (sha256) lưu vào journal.

### 4.2 Lưu trữ
- `fact_packs`: JSON + hash + symbol + created_at, giữ 30 ngày.
- `candles`: nến 1m/1h/4h/1d, giữ 400 ngày.
- `derivatives_snapshots`: funding/OI/LS ratio, giữ 90 ngày.

---

## 5. Kiến trúc hệ thống

### 5.1 Thành phần

```
┌────────────────────┐
│ Collector          │  exchangeInfo, ticker, klines, depth, funding, OI, news
└─────────┬──────────┘
          │
┌─────────▼──────────┐
│ Feature Engine     │  EMA/ATR/ADX/Donchian/VWAP, range pos, flow, CVD, beta
└─────────┬──────────┘
          │
┌─────────▼──────────┐
│ Fact Pack Builder  │  JSON chuẩn + hash + quality checks
└─────────┬──────────┘
          │
┌─────────▼──────────┐
│ Rule Engine        │  gates, risk động, reachability, rule theo class×horizon
└─────────┬──────────┘
          │
┌─────────▼──────────┐     ┌──────────────┐
│ Analyst AI         │────▶│ Critic AI    │
└─────────┬──────────┘     └──────┬───────┘
          │                       │
          └──────────┬────────────┘
                     ▼
            ┌─────────────────┐
            │ Decision Gate   │  code: gates + analyst + critic + human
            └────────┬────────┘
                     ▼
            ┌─────────────────┐
            │ Execution       │  LIMIT/marketable, SL/TP algo, idempotent
            └────────┬────────┘
                     ▼
            ┌─────────────────┐
            │ Monitor         │  SL/TP presence, orphan cleanup, time stop
            └────────┬────────┘
                     ▼
            ┌─────────────────┐
            │ Journal         │  audit + metrics + calibration
            └─────────────────┘
```

### 5.2 Tech stack
- Node 22 + Fastify + TypeBox (backend).
- Svelte 5 + Vite + TypeScript (frontend).
- MySQL 8.4 (state, journal).
- `lightweight-charts` (chart).
- Docker Compose (app + db + Caddy tùy chọn).
- Không phụ thuộc dịch vụ ngoài ngoài Binance API (trừ news/AI provider).

### 5.3 Nguyên tắc module
- Collector không quyết định gì; chỉ ghi dữ liệu.
- Feature Engine thuần tính toán, không I/O.
- Rule Engine là hàm thuần: `(factPack, config) → gateResult + plan`.
- AI layer chỉ nhận fact pack + gateResult, trả JSON.
- Execution là module duy nhất được gọi API đặt lệnh.

---

## 6. Command interface

Chat tự do **không** đặt lệnh. Chỉ command.

| Command | Cú pháp | Việc | Đặt lệnh |
|---|---|---|---|
| `/allsymbol` | `/allsymbol [--minQv=30M]` | Quét toàn universe, xếp hạng gate | Không |
| `/onesymbol` | `/onesymbol BNBUSDT` | Fact pack đầy đủ + 2-AI memo | Không |
| `/plan` | `/plan BNBUSDT 4-8h short` | Dựng entry/SL/TP/size | Không |
| `/enter` | `/enter <planId>` | Thực thi plan đã duyệt | **Có** |
| `/ask` | `/ask vì sao ETH bị VETO?` | Hỏi trên fact pack mới nhất | Không |
| `/status` | `/status` | Vị thế, lệnh treo, risk | Không |
| `/close` | `/close BNBUSDT` | Đóng vị thế + dọn algo | **Có** |
| `/risk` | `/risk` | Hạn mức còn lại | Không |
| `/help` | `/help` | Danh sách command | Không |

### 6.1 Ví dụ `/allsymbol`
```
/allsymbol --minQv=30M

# 479 symbol | 158 trend-aligned | 0 pass 8/8
SYMBOL      DIR    HORIZON  GATE  FAIL
BNBUSDT     SHORT  4-8h     6/8   reach, cost
ETHUSDT     LONG   8-24h    7/8   mag03
...
```

### 6.2 Ví dụ `/plan`
```
/plan BNBUSDT 4-8h short

Entry 447.66 (limit)
SL    452.22  (1.02%)
TP1   443.10  (1R, 40%)
TP2   438.55  (2R, 60%)
Risk  0.52% (24.3 USDT)  feeR 0.098
Reach TP1 max 1.66% → PASS
```

---

## 7. Rule Engine

### 7.1 Gate chung (mọi horizon)

| Gate | Điều kiện | Nếu fail |
|---|---|---|
| `data` | Fact pack đủ trường, tươi <60s | NO_TRADE |
| `cost` | feeR = 2×fee/stopPct < 0.10 (crypto), < 0.12 (tradfi) | Reject |
| `reach` | TP1 ≤ 0.7×P75(h); TP2 ≤ P90(h); SL ≤ 1.5×P75(h) | Reject hoặc tăng horizon |
| `rr` | Stop 0.4–2.0% (≤4h); 0.6–2.5% (4–8h); 0.8–3.0% (8–48h) | Reject |
| `risk` | riskPct ∈ [0.15, 1.0]; tổng risk ≤3%; ≤4 lệnh | Reject |

### 7.2 Risk động

```
riskPct = clamp( min(1.0, 2.0 × stopPct) × q × v × d , 0.15 , 1.0 )

q = 0.5 + 0.5 × gatePass/8
v = clamp(1.2 / ATR1h%, 0.5, 1.0)
d = 1.0                    nếu DD tuần ≤5%
    0.5                    nếu DD tuần 5–10%
    0                      nếu DD tuần >10%
```

- `2.0 × stopPct` là trần do notional ≤200% equity.
- Stop 0.3% → risk tối đa 0.6%.
- Stop 0.5% → risk tối đa 1.0%.
- Không bao giờ dùng 1% khi stop quá hẹp.

### 7.3 Reachability — biên độ thật theo horizon

Đo 240 ngày, 30 symbol:

| Class | h | P50 | P75 | P90 | TP1 max (0.7×P75) | TP2 max (P90) |
|---|---|---|---|---|---|---|
| crypto | 2h | 0.56% | 1.16% | 2.10% | **0.81%** | 2.10% |
| crypto | 4h | 0.80% | 1.66% | 3.02% | **1.16%** | 3.02% |
| crypto | 8h | 1.17% | 2.38% | 4.24% | **1.66%** | 4.24% |
| crypto | 24h | 2.14% | 4.27% | 7.48% | **2.99%** | 7.48% |
| crypto | 48h | 3.05% | 6.11% | 10.76% | **4.28%** | 10.76% |
| tradfi | 2h | 0.33% | 0.85% | 1.85% | **0.60%** | 1.85% |
| tradfi | 4h | 0.50% | 1.27% | 2.74% | **0.89%** | 2.74% |
| tradfi | 8h | 0.76% | 1.93% | 4.03% | **1.35%** | 4.03% |
| tradfi | 24h | 1.59% | 3.78% | 7.47% | **2.65%** | 7.47% |
| tradfi | 48h | 2.56% | 5.67% | 10.78% | **3.97%** | 10.78% |

Quy tắc:
- `1R > TP1 max` → reject hoặc tăng horizon.
- `SL > 1.5×P75` → stop quá xa so với horizon → reject.
- `P75 < 0.5%` → không đủ biên độ để trade → skip.

### 7.4 Rule set theo class × horizon

| Class | Horizon | Gate set |
|---|---|---|
| crypto | 1–4h | `trend4` + `flow3` + `cost` + `sess` |
| crypto | 4–8h | `trend4` + `flow3` + `cost` |
| crypto | 8–24h | `trend4` + `flow3` + `cost` + `sess` |
| crypto | 24–48h | `trend4` + `flow3` + `cost` |
| tradfi | 1–4h | `trend4` + `cost` + `vol` + `mag03` |
| tradfi | 4–8h | `trend4` + `cost` + `vol` + `mag0` |
| tradfi | 8–24h | `trend4` + `cost` + `vol` + `mag0` |
| tradfi | 24–48h | `trend4` + `cost` + `vol` + `mag03` |

Định nghĩa:
- `trend4`: 4h và 1h cùng hướng (EMA20/50 + giá).
- `flow3`: taker 3 nến ≥55% cùng hướng.
- `sess`: crypto 07–16 UTC; tradfi 14:30–21:00 UTC.
- `vol`: ATR1h 0.4–2.5%.
- `mag0`/`mag03`: SL nằm ngoài EMA20 4h (0.3 ATR là chặt hơn). Chỉ áp tradfi.

### 7.5 Horizon 2h
- P(chạm TP1 trong 2h) ≈ 18%.
- Không có rule set mặc định.
- Chỉ probe 0.25% risk, tối đa 1 lệnh/ngày, ghi rõ là thử nghiệm.

**Thử nghiệm 2026-12-09 (`research/backtest/short-horizon-fees.mjs`, 30 symbol / 240 ngày):**
- Biên độ thực đo khớp bảng reach: crypto 2h P75 = 1.19% (bảng 1.16%), tradfi 2h P75 = 0.85% (bảng 0.85%).
- Phí maker-maker (0.02%/chiều) + BNB −10% (0.018%) đưa ngưỡng stop tối thiểu của cost gate xuống **0.36% crypto / 0.30% tradfi** → cửa sổ 0.36–0.81% (crypto) và 0.30–0.60% (tradfi) **tồn tại về mặt toán học**. Phí taker-taker hiện tại (1.0%) thì không.
- Tuy nhiên nếu tính cả slippage 0.02%/chiều, cửa sổ crypto chỉ còn **0.76–0.81% (0.05 điểm phần trăm)** và tradfi **đóng hoàn toàn** (cần ≥1.30% trong khi reach cho ≤0.60%) → spread/trượt giá không được giải quyết bởi giảm phí.
- Mô phỏng 21.604 lệnh thỏa gate (~3 lệnh/symbol/ngày, ~90 lệnh/ngày toàn universe): expectancy **−0.15R**, PF **0.71–0.73**, OOS (−0.09R, PF 0.81). Lọc chặt trend+phiên+vol+cost-slip: OOS chỉ 93 lệnh, expectancy ~0.00…+0.04R, CI 95% băng qua 0 → **không có edge có ý nghĩa thống kê**.
- Kết luận: 1h/2h **có thể tồn tại về mặt cơ chế** với phí maker + BNB, nhưng **không nên bật** vì kỳ vọng âm. Giới hạn 1 lệnh/ngày trong thiết kế probe là kiểm soát rủi ro, không phải giới hạn của dữ liệu; nếu sau này calibrate tìm được cell dương thì dùng giới hạn số vị thế đồng thời (≤4) + tổng risk (≤3%) thay vì cố định 1 lệnh/ngày.

### 7.6 Ma trận tình huống

| Tình huống | Phát hiện | Hành vi |
|---|---|---|
| Vol thấp | ATR1h < 0.4% | Kéo horizon; nếu TP1max < 0.5% → skip |
| Vol cao | ATR1h > 2.5% | `v` giảm size; stop ngoài noise; TP theo P75 |
| Spread rộng | spread > 0.05% | Limit only; size ×0.6; hoặc skip |
| Depth mỏng | top20 < 2M USD | Limit only; size ×0.5; hoặc skip |
| TradFi ngoài giờ | ngoài 14:30–21:00 UTC | Không vào |
| Gap/spike | 1m move > 2×ATR1h | Không đuổi; chờ 15m đóng |
| Tin lớn | trong ±15 phút | Không entry mới |
| Funding sát giờ | <10 phút tới funding | Không entry mới |
| Thiếu dữ liệu | fact pack thiếu/cũ | NO_TRADE |
| 2 lỗ liên tiếp | journal | Risk ×0.5 cho 2 lệnh sau |
| DD tuần >5% | equity | Risk ×0.5 |
| DD tuần >10% | equity | Dừng giao dịch |

### 7.7 Bằng chứng calibrate

- 21.976 trade-level rows, 50 cell (class × playbook × horizon).
- 12 cell OOS dương; 7 cell có oosN ≥100.
- **0 cell** đồng thời IS dương + OOS dương + n đủ lớn.
- Bộ 8-gate cứng pass 4/21.976 trade.
- Hiệu ứng đơn biến ổn định:
  - crypto: `cost` +0.15R, `flow3` +0.12R, `sess` +0.02R.
  - tradfi: `cost` +0.35R, `vol` +0.24R, `mag0/03` +0.10R.
- Kết luận: rule là bộ lọc phòng thủ; kỳ vọng thực tế quanh 0.

---

## 8. Lớp AI — Analyst + Critic

### 8.1 Analyst
Input: fact pack + gateResult + rule set của horizon.
Output JSON:

```json
{
  "symbol": "BNBUSDT",
  "horizon": "4-8h",
  "side": "SHORT",
  "thesis": "4h down, 1h hồi EMA20, flow bán 3 nến 74%",
  "why_now": "giá tại EMA20 1h, stop ngoài đỉnh 24h",
  "why_not_wait": "nếu chờ phá đáy, R:R giảm",
  "risks": ["range rotation lên 451.75", "BTC/ETH tăng", "funding sát giờ"],
  "invalidation": "1h close > 452.22",
  "confidence": 72,
  "citations": ["price.last", "ema20_1h", "flow.taker3", "range.pos"]
}
```

Ràng buộc:
- Không sinh số mới; mọi số phải có trong fact pack.
- `confidence` 0–100, không được dùng để vượt gate.
- Vi phạm numeric check → reject memo.

### 8.2 Critic
Input: fact pack + gateResult + Analyst memo.
Output JSON:

```json
{
  "verdict": "VETO",
  "counter": [
    "giá ở đáy range, stop nằm trong nam châm EMA20 4h",
    "BTC/ETH cùng tăng >1% trong 1h",
    "flow 1 nến đã đảo sang mua"
  ],
  "gate_conflicts": ["reach", "mag03"],
  "numeric_issues": [],
  "notes": "chờ pullback về 451.5 hoặc phá 447.6 rồi retest"
}
```

Ràng buộc:
- Bắt buộc nêu 3 lý do phản biện.
- VETO nếu bất kỳ gate fail, numeric issue, hoặc correlation ngược.
- Không được nâng size/đổi SL/TP.

### 8.3 Quyết định cuối
```
ENTER khi và chỉ khi:
  gatePass = 8/8
  AND analyst.confidence ≥ 70
  AND critic.verdict = PASS
  AND numericCheck = OK
  AND human confirm /enter
```

### 8.4 Model routing
- Analyst: model mạnh về suy luận, temperature thấp.
- Critic: model khác nhà hoặc khác prompt hệ thống, temperature thấp.
- Timeout 20s; fallback: nếu 1 model lỗi → NO_TRADE (không dùng 1 model duy nhất).
- Log: prompt hash, model, latency, token cost, output.

---

## 9. Luồng quyết định

```
IDLE
 └─ /allsymbol → SCAN
      └─ candidate list → CANDIDATE
           └─ /onesymbol → FACT_PACK
                └─ GATE_CHECK (code)
                     ├─ fail → NO_TRADE (kèm lý do)
                     └─ pass → ANALYST
                          └─ CRITIC
                               ├─ VETO → NO_TRADE
                               └─ PASS → /plan
                                    └─ HUMAN_CONFIRM
                                         └─ /enter → EXECUTE
                                              └─ MONITOR
                                                   ├─ TP/SL → CLOSED
                                                   ├─ time stop → CLOSED
                                                   └─ invalidate → CLOSE
                                                        └─ JOURNAL → REVIEW
```

---

## 10. Execution

### 10.1 Entry
- Ưu tiên LIMIT maker tại bid/ask.
- Nếu sau 12s chưa khớp → huỷ, gửi marketable limit tại bid/ask đối diện (taker một lần).
- Partial fill: huỷ phần còn lại; SL/TP tính theo `filled_qty`.

### 10.2 SL/TP
- SL: `/fapi/v1/algoOrder`, `type=STOP_MARKET`, `triggerPrice`, `closePosition=true`, `workingType=MARK_PRICE`, `priceProtect=true`.
- TP1/TP2: `TAKE_PROFIT_MARKET`, `triggerPrice`, `quantity`, `reduceOnly=true`.
- Không dùng `/fapi/v1/order` cho STOP/TP.

### 10.3 An toàn
- `clientOrderId` cố định; retry không tạo lệnh trùng.
- Drift check: giá lệch >0.3% so với plan → huỷ.
- TTL: plan hết hạn sau 5 phút.
- Slippage log; alert nếu >0.3%.
- Position = 0 → cancel toàn bộ algo của symbol.
- Kill switch: dừng worker/monitor, không huỷ SL/TP đã đặt.

---

## 11. Quản trị rủi ro

| Cấp | Giới hạn |
|---|---|
| Mỗi lệnh | 0.15–1.0% equity (động) |
| Số lệnh song song | ≤4 |
| Tổng risk | ≤3% equity |
| Notional | ≤200% equity |
| Margin | ≤50% equity (5x isolated) |
| Lỗ ngày | 3% → dừng |
| DD tuần | >5% → risk ×0.5; >10% → dừng |
| Chuỗi lỗ | 2 lệnh → risk ×0.5 |
| Leverage | 5x isolated (có thể giảm, không tăng) |

Ví dụ sizing:

| Stop | Risk tối đa | Notional | Margin 5x |
|---|---|---|---|
| 0.3% | 0.6% | 200% | 40% |
| 0.5% | 1.0% | 200% | 40% |
| 1.0% | 1.0% | 100% | 20% |
| 2.0% | 1.0% | 50% | 10% |

---

## 12. Monitor

Chu kỳ 15s:
- Kiểm tra SL/TP còn tồn tại (theo role `sl`/`tp1`/`tp2`, chấp nhận `-sl-v2`/`-sl-vN`).
- Position = 0 → cancel algo còn lại + alert.
- Time stop theo horizon.
- Checkpoint D2-only: 25% horizon (min 3h) — đóng khi nến 15m đóng vượt swing ± buffer, hoặc `R < -0.5`; thiếu bar/ATR → defer.
- Funding sắp tới <10 phút → alert.
- Tin lớn trong ±15 phút → alert, chặn entry mới.
- Drift giá >0.5% so với plan → alert.

---

## 13. Journal & analytics

### 13.1 Bảng
`symbols`, `fact_packs`, `scans`, `plans`, `orders`, `fills`, `positions`, `algos`, `alerts`, `journal`, `chat_messages`, `calibrations`, `audit`.

### 13.2 Chỉ số
- Expectancy (R), win rate, PF, max DD, TP1 hit, SL rate, time-stop rate.
- Slippage vs plan.
- Calibration theo class × playbook × horizon × vol bucket.
- Scan hit rate theo dải điểm gate.

### 13.3 Recalibrate
- Hàng tháng: chạy lại calibrate 240 ngày + range theo horizon.
- Rule đổi → version mới; cell mất edge → tắt.

---

## 14. API

| Method | Path | Việc |
|---|---|---|
| GET | `/api/universe` | Danh sách symbol đủ điều kiện |
| GET | `/api/scan` | Quét gate toàn universe |
| GET | `/api/fact/:symbol` | Fact pack |
| POST | `/api/plan` | Dựng plan |
| POST | `/api/enter` | Thực thi plan |
| POST | `/api/close` | Đóng vị thế |
| GET | `/api/positions` | Vị thế + algo |
| GET | `/api/alerts` | Alert |
| POST | `/api/alerts/:id/ack` | Ack |
| GET | `/api/journal` | Journal |
| GET | `/api/analytics` | Metrics theo class/horizon/playbook |
| GET | `/api/calibration` | Cell calibration + tắt cell mất edge |
| GET | `/api/export?format=csv\|json` | Xuất journal thô |
| GET | `/api/ops/health` | Health |
| POST | `/api/chat` | Command router |

---

## 15. UI

| Trang | Nội dung |
|---|---|
| Dashboard | Equity, risk đang dùng, vị thế, alert |
| Scan | `/allsymbol`, bảng gate pass/fail |
| Symbol | Chart, fact pack, 2-AI memo |
| Plan | Entry/SL/TP/size, reach check, confirm |
| Positions | Vị thế, SL/TP, PnL, time stop |
| Journal | Lịch sử lệnh, slippage, kết quả |
| Ops | Health, cost AI, kill switch, backup |
| Chat | Command + `/ask` |

---

## 16. Backtest & calibrate

### 16.1 Phương pháp
- Nến 15m, 240 ngày, chỉ dùng nến đã đóng.
- Entry giá mở cửa nến kế tiếp; SL-first khi 1 nến chạm cả SL/TP.
- Phí 0.05%/side + slippage 0.02% (crypto); 0.06% + 0.06% (tradfi).
- IS/OOS 70/30; bootstrap CI; cluster theo ngày.

### 16.2 Kết quả
- 180 ô entry-method: 0/162 ô lãi ròng.
- Gross edge +0.01…+0.10R; fee drag 0.06–0.46R.
- Flow alignment: +0.05R (15m), +0.12R (1h) trên trend pullback.
- Exit 1R/1.5R kém hơn 2R/3R hoặc SL+time.
- 50 cell rule calibration: 0 cell robust dương.

### 16.3 Hạn chế
- 30 symbol, 240 ngày; chưa phủ 479 symbol.
- Không có depth/CVD/OI/funding lịch sử trong backtest.
- Chưa mô phỏng tin tức, nghỉ lễ TradFi.
- Kết quả calibrate là phòng thủ, không phải lợi nhuận.

**Thử nghiệm phí VIP0 tối thiểu 2026-12-09 (`research/backtest/horizon-profitability.mjs`, 30 symbol / 240 ngày, split IS/OOS 70/30):** thử 4h/8h/12h/24h/48h với phí maker 0.02% (±BNB −10%), taker 0.045–0.05%, và maker-in/taker-out 0.0315–0.035%. Kết quả OOS: 4h **−0.062R / PF 0.88**, 8h **−0.025R / PF 0.95**, 12–48h chỉ **+0.007R / PF 1.01** trong kịch bản maker-maker lý tưởng — nhưng CI 95% băng qua 0. Khi mô phỏng thực tế hơn (SL market → phí maker-in/taker-out), 12–24h lại âm **−0.016…−0.022R / PF 0.96–0.97**. Toàn bộ sample IS+OOS âm ở mọi horizon; TradFi âm ở mọi horizon. **Kết luận: không có khung giờ nào có edge lợi nhuận đáng tin cậy ngay cả khi tối thiểu hoá phí VIP0.**

**Tìm kiếm bán tự động 2026-12-09 (`human-loop-search.mjs`, `regime-check.mjs`, `validate-multitimeframe.mjs`):** universe thực đo hôm nay chỉ **101 symbol** ≥30M. Sàng 1h trên 275 ô (5 playbook × 7 horizon × 4 phí × 3 mô hình người), walk-forward 60/20/20: 16 ô được chọn bằng dữ liệu trước test đều dương trên test (BREAKOUT_RETEST + lọc trend/phiên/vol, 8–48h, **+0.33…+0.39R, PF 2.0–2.3, 59–67 symbol**). Tuy nhiên (1) chia 5 cửa sổ thì 3 cửa sổ đầu âm, edge chỉ có ở 2 cửa sổ cuối → phụ thuộc regime; (2) validate lại bằng dữ liệu **đa khung thật 15m+1h+4h** của 30 symbol thì edge **biến mất** (8h −0.054R/PF 0.90, 12h −0.013R/PF 0.97, 24h +0.002R/PF 1.00, 48h +0.008R/PF 1.02, CI đều băng qua 0). **Kết luận: ô dương ở bước sàng 1h là artefact của khung thô + regime gần đây; không đủ cơ sở để bật.**

**Portfolio đa chiến thuật (`portfolio-multistrategy.mjs`):** gộp đồng thời 5 playbook × 7 horizon, mỗi ngày chọn 4 ý tưởng tốt nhất toàn universe, giới hạn 4 vị thế / 3% risk, phí maker+BNB. Kết quả 101 symbol (1h): **−0.077R / PF 0.85 / DD 57.8%**; 30 symbol (đa khung 15m+1h+4h): **−0.163R / PF 0.70 / DD 78.9%**. Mọi cửa sổ thời gian âm trừ cửa sổ cuối của chế độ 1h. **Gộp chiến thuật không tạo lợi nhuận — nó chỉ gộp các expectancy âm lại với nhau.** Lưu ý thêm: production hiện chưa có lớp playbook (P3 chỉ có rule set class×horizon); 5 playbook ở đây nằm trong research engine, muốn chạy đa chiến thuật thật phải hiện thực hoá lớp chọn playbook.

---

## 17. Kiểm thử

| Loại | Nội dung | Tiêu chí |
|---|---|---|
| Unit | Gate, risk formula, reach, plan builder | 100% case biên |
| Integration | Execution mock, algo orders, partial fill | Không tạo lệnh trùng |
| E2E | Demo: scan → plan → enter → monitor → close | 0 lỗi orphan |
| Numeric | Memo AI khớp fact pack | 0 số bịa |
| Shadow | 4 tuần, ≥100 lệnh | PF >1.2, DD <10R |
| Chaos | API lỗi, WS drop, DB down | Không mất trạng thái |

---

## 18. Vận hành & bảo mật

- `.env`: DB, Binance key/secret, AI keys, control token.
- Key demo: futures trade, không withdrawal, IP whitelist.
- Không log secret; audit mọi lệnh.
- Docker restart policy, healthcheck, log rotate.
- HTTPS qua Caddy; firewall 443/SSH.
- Backup DB hằng ngày; test restore hằng tháng.
- Kill switch 2 bước.

---

## 19. Lộ trình

| Phase | Nội dung | Thời gian | Exit criteria |
|---|---|---|---|
| P0 | Foundation: repo, config, DB, docker | 1 tuần | Chạy được healthcheck |
| P1 | Universe + collectors | 1 tuần | 400+ symbol, dữ liệu tươi |
| P2 | Feature + fact pack | 1 tuần | Fact pack đủ trường, <2s |
| P3 | Rule engine + risk + reach | 1 tuần | Gate/plan đúng golden cases |
| P4 | Analyst + Critic | 1 tuần | 0 số bịa, VETO hoạt động |
| P5 | Command + API + UI | 2 tuần | 8 command chạy |
| P6 | Execution + monitor | 1 tuần | 0 orphan, SL/TP đúng |
| P7 | Journal + calibration | 1 tuần | Metrics khớp log |
| P8 | Forward test | 4 tuần | PF >1.2, DD <10R |
| P9 | Hardening + bàn giao | 1 tuần | Runbook, backup, E2E |

---

## 20. Rủi ro

| Rủi ro | Giảm thiểu |
|---|---|
| AI bịa số | Numeric check + template fallback + từ chối |
| AI tự đổi size | Code dựng ticket; AI chỉ veto |
| Rule overfit | IS/OOS + recalibrate tháng + tắt cell mất edge |
| TP không chạm | Gate reach theo P75/P90 |
| Risk quá lớn | Risk động + notional cap + DD stop |
| SL gap | Size nhỏ cho illiquid; log slippage; alert |
| Orphan algo | Position=0 → cancel toàn bộ |
| Rate limit | Queue + backoff |
| Dữ liệu cũ | Staleness check → NO_TRADE |
| Tin lớn | Chặn entry ±15 phút |
| Key lộ | Env, không log, IP whitelist |

---

## 21. Thuật ngữ

| Thuật ngữ | Nghĩa |
|---|---|
| Fact pack | Bộ dữ liệu chuẩn của một symbol tại một thời điểm |
| Gate | Điều kiện cứng, fail là không vào |
| Reach | Kiểm tra TP có nằm trong biên độ di chuyển của horizon |
| feeR | Phí quy đổi ra R: `2×fee/stopPct` |
| P50/P75/P90 | Phân vị biên độ di chuyển trong h giờ |
| R | Số tiền mạo hiểm của một lệnh |
| VETO | Critic từ chối lệnh |
| Orphan algo | SL/TP còn treo khi position = 0 |

---

## Phụ lục A — Fact pack schema (rút gọn)

```json
{
  "symbol": "BNBUSDT",
  "ts": 1796800000000,
  "class": "crypto",
  "price": { "last": 447.66, "mark": 447.7, "index": 447.6, "bid": 447.65, "ask": 447.67, "spreadPct": 0.004 },
  "candles": { "1m": "...", "15m": "...", "1h": "...", "4h": "...", "1d": "..." },
  "structure": { "ema20_1h": 447.28, "ema50_1h": 448.74, "ema20_4h": 453.04, "atr1hPct": 0.68, "posRange": 0.45, "swingLow6": 447.2, "swingHigh6": 448.1 },
  "flow": { "taker1": 0.41, "taker3": 0.255, "cvd15m": -328000, "deltaSlope": 0.2 },
  "derivatives": { "funding": 0.0001, "nextFundingMs": 1796822400000, "oiUsd": 120000000, "oiDelta1hPct": 1.2, "lsRatio": 1.1 },
  "liquidity": { "depth20BidUsd": 5000000, "depth20AskUsd": 5200000, "imbalance": 49 },
  "context": { "btcChg1h": 0.8, "ethChg1h": 0.9, "session": "EU", "newsRisk": false },
  "contract": { "tick": 0.01, "step": 0.01, "minNotional": 5, "maxLeverage": 75 },
  "hash": "sha256:..."
}
```

## Phụ lục B — Plan schema

```json
{
  "planId": "pln_...",
  "symbol": "BNBUSDT",
  "class": "crypto",
  "side": "SHORT",
  "horizon": "4-8h",
  "entry": 447.66,
  "sl": 452.22,
  "tp1": 443.1,
  "tp2": 438.55,
  "qty": 5.33,
  "riskPct": 0.52,
  "riskUsdt": 24.3,
  "feeR": 0.098,
  "reach": { "tp1MaxPct": 1.66, "tp2MaxPct": 4.24, "pass": true },
  "timeStopMs": 1796824800000,
  "expiresAt": 1796800300000
}
```
