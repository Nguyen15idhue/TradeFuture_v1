# Market Copilot v2 — kiến trúc quyết định theo lệnh + rule đã calibrate

Trạng thái: **đề xuất, chưa code**. Tài liệu này thay thế cách làm "quét → chấm score → vào" ở v1.
Số liệu calibrate: `research/backtest/out/rule-calibration.json` (30 symbol, 240 ngày, 21.976 trade-level rows).

## 0. Nguyên tắc gốc

1. **Code giữ số và luật rủi ro. AI không được tạo số, không được tăng size.**
2. **AI chỉ được phản biện và veto**, không phải người quyết.
3. **Edge của hệ thống là từ chối**, không phải dự đoán. Calibrate cho thấy mọi bộ rule chỉ đưa expectancy về quanh 0, không tạo lãi.
4. **Rule khác nhau theo horizon và loại tài sản**, không dùng một bộ 8 rule cho tất cả.
5. **Mọi quyết định phải tái lập được**: cùng fact pack + cùng rule → cùng kết quả.

## 1. Universe và dữ liệu

### 1.1 Universe
- Toàn bộ `PERPETUAL` + `TRADIFI_PERPETUAL`, quote `USDT`, status `TRADING`.
- Điều kiện: **quoteVolume 24h ≥ 30M USDT**, onboard ≥ 30 ngày.
- Refresh mỗi 15 phút; cache `exchangeInfo` + ticker.
- Không hardcode symbol. Symbol rơi dưới 20M trong 3 ngày → loại khỏi universe.

### 1.2 Fact pack (bắt buộc đủ trước khi chấm)

| Nhóm | Trường |
|---|---|
| Giá | 1m/15m/1h/4h/1d OHLCV, taker buy base/quote, số trade, mark/index/last, basis |
| Cấu trúc | EMA20/50/200, ATR14, ADX14, Donchian20/55, swing high/low 6/20, vị trí trong range, VWAP phiên |
| Dòng tiền | taker ratio 1/3/15 nến, CVD từ aggTrades, delta divergence, absorption |
| Phái sinh | funding hiện tại + 3 kỳ gần, next funding time, OI hiện tại + delta 5m/1h/24h, long/short ratio, top trader ratio |
| Thanh khoản | spread, depth top 20/50 (bid/ask USD), imbalance |
| Bối cảnh | BTC/ETH beta 1h/4h, sector, phiên (Asia/EU/US), tin có timestamp, lịch sự kiện |
| Hợp đồng | tick, step, minNotional, leverage max, contractType, onboardDate |
| Tài khoản | balance, available, positions, margin, open orders, algo orders, fees, realized PnL |

Thiếu bất kỳ trường bắt buộc nào → `NO_TRADE` (không suy đoán).

## 2. Command thay cho hỏi tự do

| Command | Việc | Có đặt lệnh? |
|---|---|---|
| `/allsymbol` | Quét toàn universe ≥30M, trả bảng xếp hạng gate pass/fail | Không |
| `/onesymbol <SYM>` | Fact pack đầy đủ + 2-AI memo cho 1 symbol | Không |
| `/plan <SYM> <horizon>` | Dựng plan entry/SL/TP/size theo horizon | Không |
| `/enter <planId>` | Thực thi plan đã duyệt (cần confirm) | **Có** |
| `/ask <câu hỏi>` | Hỏi trên fact pack mới nhất, bị chặn nếu hỏi ngoài dữ liệu | Không |
| `/status` | Vị thế, lệnh treo, risk đang dùng | Không |
| `/close <SYM>` | Đóng vị thế + dọn algo orders | Có |
| `/risk` | Hạn mức còn lại hôm nay | Không |

Chat tự do **không** được kích hoạt đặt lệnh. Mọi lệnh phải qua `/plan` → `/enter`.

## 3. Rule engine — calibrate theo horizon × class

### 3.1 Gate dùng chung (mọi horizon)

| Gate | Điều kiện | Vì sao |
|---|---|---|
| `cost` | crypto feeR < 0.10; tradfi < 0.12 | Hiệu ứng dương lớn nhất: crypto +0.15R, tradfi +0.35R |
| `rr` | stop 0.4–2.0% (≤4h), 0.6–2.5% (4–8h), 0.8–3.0% (8–48h) | Stop quá hẹp = phí giết; quá rộng = không kịp horizon |
| `risk` | Risk **động**: `min(1.0%, 2.0×stopPct) × q × v × d`, sàn 0.15%; ≤4 lệnh; lỗ ngày 3% | Notional cap 200% + chất lượng kèo quyết định size, **không cố định 1%** |
| `reach` | TP1 ≤ 0.7×P75(h); TP2 ≤ P90(h); SL ≤ 1.5×P75(h) | Mục tiêu phải nằm trong biên độ thật của horizon |
| `data` | Fact pack đủ trường | Không suy đoán |

### 3.2 Rule set theo horizon × class

Bảng dưới là **các gate có hiệu ứng dương ổn định** trên 240 ngày (univariate, all-sample). Chưa phải combo đã validate joint — xem §3.4. Mọi plan còn phải qua gate `reach` (§3.5): 1R không được vượt TP1 max của horizon.

| Class | Horizon | Rule set | Bằng chứng (Δ avgR) |
|---|---|---|---|
| crypto | 1–4h | `trend4` + `flow3` + `cost` + `sess` | flow3 +0.12; cost +0.15; sess +0.02 |
| crypto | 4–8h | `trend4` + `flow3` + `cost` | flow3 +0.12; cost +0.16 |
| crypto | 8–24h | `trend4` + `flow3` + `cost` + `sess` | flow3 +0.10; sess +0.03 |
| crypto | 24–48h | `trend4` + `flow3` + `cost` | flow3 +0.12; cost +0.15 |
| tradfi | 1–4h | `trend4` + `cost` + `vol` + `mag03` | cost +0.35; vol +0.24; mag03 +0.10 |
| tradfi | 4–8h | `trend4` + `cost` + `vol` + `mag0` | cost +0.36; vol +0.23; mag0 +0.10 |
| tradfi | 8–24h | `trend4` + `cost` + `vol` + `mag0` | cost +0.37; vol +0.25; mag0 +0.11 |
| tradfi | 24–48h | `trend4` + `cost` + `vol` + `mag03` | cost +0.34; vol +0.26; mag03 +0.11 |

Định nghĩa gate:
- `trend4`: 4h và 1h cùng hướng (EMA20/50 + giá).
- `flow3`: taker 3 nến ≥55% cùng hướng.
- `sess`: crypto 07–16 UTC; tradfi 14:30–21:00 UTC (giờ Mỹ).
- `vol`: ATR1h 0.4–2.5% (tradfi); crypto không cần.
- `mag0` / `mag03`: stop nằm **ngoài** EMA20 4h (bản 0.3 ATR là chặt hơn). Chỉ áp cho tradfi; với crypto, gate này làm stop quá rộng và giết horizon ngắn.

### 3.3 Horizon 2h

Dữ liệu: P(chạm TP1 trong 2h) ≈ **18%**; trung vị chạm TP1 = 2–4h.
→ **2h không có rule set mặc định.** Chỉ dùng probe 0.25% risk, ghi rõ là thử nghiệm, tối đa 1 lệnh/ngày.

### 3.4 Sự thật từ calibrate (phải đọc)

- 50 cell (class × playbook × horizon). Chỉ **12 cell OOS dương**, **7 cell có oosN ≥ 100**.
- **Không cell nào có đồng thời IS dương + OOS dương + n đủ lớn.** Các cell OOS dương đều có IS âm → nhiều khả năng là may mắn, không phải edge.
- Bộ 8-gate cứng v1 gần như không bao giờ pass: chỉ **4/21.976** trade thỏa tất cả.
- Kết luận: rule set là **bộ lọc phòng thủ**, kỳ vọng thực tế quanh 0. Không được quảng cáo là "có lãi".

### 3.5 Risk động và mục tiêu khả thi (bắt buộc)

**Risk không cố định 1%.** Công thức:

```
riskPct = clamp( min(1.0, 2.0 × stopPct) × q × v × d , 0.15 , 1.0 )
```

- `2.0 × stopPct` là trần cứng: notional = risk/stopPct ≤ 200% equity.
  - stop 0.3% → risk tối đa **0.6%**
  - stop 0.5% → risk tối đa **1.0%**
  - stop 1.0% → risk tối đa **1.0%** (chạm trần 1%)
- `q = 0.5 + 0.5 × gatePass/8`: kèo 8/8 → 1.0; 4/8 → 0.75.
- `v = clamp(1.2 / (ATR1h% / 1.0), 0.5, 1.0)`: ATR cao → size nhỏ.
- `d = 1.0`; `0.5` nếu drawdown tuần >5%; `0` nếu >10%.

**Mục tiêu phải nằm trong biên độ thật.** Đo 240 ngày (30 symbol):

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

**Ví dụ vì sao rule cũ sai:**

- Crypto 2h: TP1 max **0,81%**. Nếu stop 1% thì 1R = 1% > 0,81% → **không thể chạm trong 2h**. Đây chính là lý do lệnh 2h hay fail.
- Crypto 4h: TP1 max **1,16%** → stop 1% pass.
- TradFi 4h: TP1 max **0,89%** → stop 1% fail; phải kéo lên 8h (1,35%) mới pass.
- TradFi 2h: TP1 max **0,60%** → gần như không có kèo nào đủ R:R.

**Hệ quả thiết kế:**
1. Nếu `1R > TP1 max` → **reject** hoặc tăng horizon, không được giữ TP xa.
2. Nếu `SL > 1.5×P75` → stop quá xa so với biên độ horizon → reject hoặc tăng horizon.
3. Nếu stop quá hẹp (<0.4%) → feeR tăng vượt gate cost → reject.
4. Không có "risk 1% cho mọi lệnh". Size là output của stop width × chất lượng × vol × drawdown.

## 4. Hai AI: Analyst + Critic

### 4.1 Analyst
- Input: fact pack + rule set của (class, horizon).
- Output JSON: `thesis`, `why_now`, `why_not_wait`, `risks[3]`, `invalidation`, `confidence` (0–100), `citations` (ID trường dữ liệu).
- Không được tạo số mới; mọi số phải trích từ fact pack. Vi phạm → reject.

### 4.2 Critic
- Input: fact pack + memo của Analyst + kết quả gate check.
- Output JSON: `counter[3]` (3 lý do mạnh nhất **không** nên vào), `gate_conflicts`, `verdict` = `PASS` | `VETO`.
- **VETO nếu**: có gate fail; memo dùng số không khớp fact pack; rủi ro chính trùng với điều kiện thị trường hiện tại (ví dụ "range rotation" khi giá ở đáy range); correlation ngược.

### 4.3 Luật cuối
```
ENTER chỉ khi:
  gate_check = 100% pass
  AND analyst.confidence >= 70
  AND critic.verdict = PASS
  AND human confirm (/enter)
```
Critic không được nâng size, không được đổi SL/TP. Analyst không được bỏ gate.

## 5. Luồng quyết định

```
/allsymbol
  → lọc universe ≥30M
  → tính fact pack rút gọn + gate sơ bộ
  → trả bảng: symbol, hướng, horizon phù hợp, gate fail, lý do
/onesymbol SYM
  → fact pack đầy đủ
  → gate check (code)
  → Analyst memo
  → Critic veto
  → kết luận: ENTER / WAIT / NO_TRADE + điều kiện cụ thể
/plan SYM horizon
  → entry/SL/TP1/TP2/size/time stop theo rule set
  → hiển thị feeR, R:R, risk
/enter planId
  → kiểm tra drift/TTL
  → đặt LIMIT (maker) hoặc marketable limit
  → gắn SL closePosition + 2 TP reduceOnly
  → monitor + journal
```

## 6. Execution & monitor

- Entry: LIMIT ưu tiên maker; partial fill → cancel phần còn lại, resize SL/TP theo filled.
- SL: `STOP_MARKET` `closePosition=true`, `workingType=MARK_PRICE`.
- TP: 2 lệnh `TAKE_PROFIT_MARKET` `reduceOnly`.
- **Position = 0 → cancel toàn bộ algo của symbol** (lỗi đã gặp 2 lần).
- Time stop theo horizon; check 3h nếu lệnh âm.
- Journal: fact pack hash, gate results, 2 memo, order/fill, slippage, kết quả.

## 7. Hạn chế của calibrate

- 30 symbol, 240 ngày; chưa phủ 479 symbol ≥30M.
- Không có depth/CVD/OI/funding lịch sử trong backtest (chỉ có trong live fact pack).
- Không mô phỏng tin tức, phiên TradFi nghỉ lễ.
- Greedy selection trên IS có thể overfit; OOS là chốt chặn nhưng nhiều cell OOS dương lại IS âm.
- Chưa có chi phí funding.

## 8. Lộ trình

| ID | Việc | Kết quả |
|---|---|---|
| P8-01 | Universe ≥30M + metadata cache | Danh sách symbol tự động, không hardcode |
| P8-02 | Fact pack builder đầy đủ | 1 JSON chuẩn cho mọi symbol |
| P8-03 | Rule engine config theo class×horizon | `rules.v2.json` + validator |
| P8-04 | Analyst/Critic protocol + schema + numeric check | 2 memo, có veto |
| P8-05 | Command router `/allsymbol /onesymbol /plan /enter /ask` | Không còn hỏi tự do để đặt lệnh |
| P8-06 | Execution gate + journal | Audit đầy đủ |
| P8-07 | Forward test 4 tuần | ≥100 lệnh, so expectancy/DD |
| P8-08 | Recalibrate hằng tháng | Rule drift alert |

## 9. Tiêu chí thành công

- 0 lệnh vào khi gate fail.
- 0 lệnh có `1R > TP1 max` của horizon (mục tiêu bất khả thi).
- 0 lệnh dùng risk cố định khi stop width không cho phép.
- 100% lệnh có SL/TP trước khi khớp.
- 0 algo order mồ côi sau khi position=0.
- Forward test: PF > 1.2, DD < 10R, không tháng nào âm quá 5R.
- Nếu sau 50 lệnh expectancy < −0.05R → tắt playbook đó.
