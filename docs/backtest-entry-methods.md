# Backtest ma trận entry methods (perp) — 2026-12-09

Báo cáo thực nghiệm cho câu hỏi: **cách vào lệnh perp nào thực sự hiệu quả sau phí?**
Toàn bộ số liệu sinh từ `research/backtest/` (có thể chạy lại), không phải ước lượng cảm tính.

## 0. TL;DR

- **180 ô** (5 playbook × 2 TF × 3 flow-gate × 3 horizon × 2 universe). **162 ô có n ≥ 150.**
- **0/162 ô có lãi ròng.** **0 ô** có CI95 dưới > 0.
- Gross edge (trước phí) tồn tại nhưng rất nhỏ: **+0.01 … +0.10R/lệnh**. Phí + slippage ăn **0.06–0.46R/lệnh** → net âm gần như toàn bộ.
- **Flow alignment** (taker buy/sell 3 nến) là modifier tốt nhất: **+0.05R** ở 15m và **+0.07…+0.12R** ở 1h trên `TREND_PULLBACK`, Welch t **2.2–2.9**.
- **TradFi 15m là bẫy phí:** trung bình **−0.65R/lệnh**; không nên trade.
- Ứng viên duy nhất net > 0: `LIQUIDATION_RECLAIM` 1h, **không** flow gate, TP rộng (2R/3R): **+0.03R**, OOS **+0.18R**, nhưng day-cluster t chỉ **0.4** → chưa đủ tin.
- **Kết luận:** chọn entry không phải đòn bẩy chính. Thứ tạo khác biệt là **giảm turnover, tăng R mỗi lệnh, và phí maker** — không phải thêm chỉ báo.

## 1. Thiết kế ma trận

| Chiều | Giá trị |
|---|---|
| Playbook | `TREND_PULLBACK`, `BREAKOUT_RETEST`, `MOMENTUM_BREAK`, `RANGE_REVERSION`, `LIQUIDATION_RECLAIM` |
| Timeframe tín hiệu | 15m, 1h (HTF trend lấy từ 4h) |
| Flow gate | `off`, `bar` (taker 1 nến), `avg3` (taker 3 nến) |
| Horizon (time stop) | 15m: 2h/4h/8h; 1h: 4h/8h/24h |
| Universe | 18 crypto (top volume, ≥400 ngày), 12 tradfi (≥150 ngày) |
| Exit | TP1 1R (50%) → BE; TP2 1.5R (50%); hết horizon đóng |

## 2. Dữ liệu và giả định

- Nguồn: Binance USDⓈ-M futures, nến **15m**, **240 ngày** (≈ 2026-04-12 → 2026-12-09), tổng hợp 1h/4h từ 15m.
- **Không look-ahead:** tín hiệu tính trên nến đã đóng; entry ở **giá mở cửa nến kế tiếp**.
- **Bảo thủ trong nến:** nếu một nến chạm cả SL và TP → tính **SL trước**.
- Phí: crypto **0.05%/side** + slip **0.02%**; tradfi **0.06%/side** + slip **0.06%**.
- Một vị thế/symbol tại một thời điểm; không tính funding, không có order-book depth lịch sử.
- IS/OOS: **70% đầu / 30% cuối** theo thời gian từng symbol.
- Ý nghĩa thống kê: bootstrap CI cho avgR + **t-stat theo ngày UTC** (cluster), vì trade giữa các symbol tương quan mạnh.

## 3. Kết quả chính

### 3.1 Theo playbook (crypto 1h, flow=avg3, horizon 4h)

| Playbook | N | Win | grossR | feeR | netR | OOS netR | PF | dayT | Stop width |
|---|---|---|---|---|---|---|---|---|---|
| TREND_PULLBACK | 755 | 48.3% | +0.030 | 0.08 | **−0.046** | −0.016 | 0.87 | −1.4 | 1.96% |
| BREAKOUT_RETEST | 1759 | 46.5% | −0.003 | 0.10 | −0.102 | +0.019 | 0.78 | −3.4 | 1.66% |
| MOMENTUM_BREAK | 1588 | 48.6% | +0.005 | 0.10 | −0.098 | +0.015 | 0.80 | −2.9 | 1.29% |
| RANGE_REVERSION | 156 | 45.5% | −0.054 | 0.11 | −0.162 | −0.216 | 0.66 | −2.1 | 1.25% |
| LIQUIDATION_RECLAIM | 12 | 41.7% | −0.038 | 0.05 | −0.092 | −0.016 | 0.78 | −0.4 | 2.10% |

`LIQUIDATION_RECLAIM` trên 1h quá hiếm khi có flow thuận (n=12) → cột này không dùng để kết luận.

### 3.2 Phí theo timeframe/universe (fee drag, R/lệnh)

| Universe | 15m | 1h |
|---|---|---|
| crypto | 0.15–0.22 | 0.08–0.11 |
| tradfi | **0.38–0.46** | 0.24–0.31 |

Cùng một edge +0.05R: 15m crypto lỗ chắc chắn; tradfi 15m lỗ gấp nhiều lần.

### 3.3 Flow alignment: có xác nhận vs không (cùng tập tín hiệu)

| Universe | TF | Playbook | Horizon | avgR aligned | avgR non | Δ | Welch t |
|---|---|---|---|---|---|---|---|
| crypto | 15m | TREND_PULLBACK | 4h | −0.130 | −0.180 | **+0.050** | 2.20 |
| crypto | 15m | TREND_PULLBACK | 8h | −0.112 | −0.172 | **+0.060** | 2.42 |
| crypto | 1h | TREND_PULLBACK | 4h | −0.016 | −0.124 | **+0.107** | 2.88 |
| crypto | 1h | TREND_PULLBACK | 8h | −0.010 | −0.128 | **+0.118** | 2.60 |
| crypto | 1h | BREAKOUT_RETEST | 8h | −0.092 | −0.147 | +0.055 | 1.81 |
| crypto | 1h | MOMENTUM_BREAK | 8h | −0.092 | −0.112 | +0.020 | 0.60 |
| crypto | 15m | LIQUIDATION_RECLAIM | 4h | −0.378 | −0.212 | **−0.166** | — |
| tradfi | 1h | TREND_PULLBACK | 4h | −0.414 | −0.244 | **−0.169** | — |

Diễn giải: flow alignment **giúp rõ rệt** cho pullback/breakout crypto, **hại** cho liquidation-reclaim và tradfi. Không có "flow tốt cho mọi nơi".

### 3.4 Exit geometry (crypto 1h, 240 ngày)

| Playbook | Flow | Exit | N | grossR | feeR | netR | OOS netR |
|---|---|---|---|---|---|---|---|
| TREND_PULLBACK | avg3 | 1R/1.5R+BE | 733 | +0.043 | 0.08 | −0.034 | −0.033 |
| TREND_PULLBACK | avg3 | 2R/3R+BE | 726 | +0.049 | 0.08 | −0.027 | −0.009 |
| TREND_PULLBACK | avg3 | SL+time | 725 | +0.010 | 0.08 | −0.067 | −0.018 |
| BREAKOUT_RETEST | off | SL+time | 4002 | +0.045 | 0.10 | −0.059 | +0.034 |
| MOMENTUM_BREAK | off | SL+time | 3190 | +0.078 | 0.10 | −0.020 | −0.029 |
| LIQUIDATION_RECLAIM | off | 2R/3R+BE | 601 | +0.092 | 0.06 | **+0.031** | **+0.184** |
| LIQUIDATION_RECLAIM | off | SL+time | 600 | +0.104 | 0.06 | **+0.043** | **+0.210** |

TP ở 1R **cắt winner**: cùng tín hiệu, chuyển sang 2R/3R hoặc bỏ TP làm gross tăng 0.02–0.09R.

## 4. Sáu phát hiện

1. **Không có entry nào có lãi ròng.** 0/162 ô. Không phải "chọn sai cách vào", mà là **edge quá nhỏ so với chi phí**.
2. **Phí là biến quyết định.** 15m crypto cần edge > 0.15R mới hòa; tradfi 15m cần > 0.40R. Không phương pháp TA đơn giản nào tạo được mức đó.
3. **Flow alignment là modifier thật, nhưng nhỏ.** +0.05R (15m) đến +0.12R (1h), t 2.2–2.9, nhất quán qua các horizon → đáng đưa vào hệ thống như **bộ lọc**, không phải trigger.
4. **Exit quan trọng ngang entry.** TP 1R + BE làm mất phần đuôi phải; 2R/3R hoặc SL+time cải thiện gross đáng kể.
5. **15m và tradfi 15m không đáng trade.** Với fee drag 0.2–0.46R, mọi tín hiệu đều âm kỳ vọng.
6. **Liquidation reclaim có gross edge lớn nhất (+0.10R)** nhưng không significant (dayT 0.4–0.6) và **flow gate làm nó tệ hơn** — vì sau cú sweep, dòng taker thường đã đảo sang hướng ngược.

## 5. Ý nghĩa thống kê và multiple testing

- 162 ô × kiểm định 5% → kỳ vọng **~8 dương tính giả**. Quan sát: **0** ô dương có ý nghĩa. Đây là bằng chứng mạnh cho "không có edge".
- Welch t của flow effect 2.2–2.9: **gợi ý**, chưa đạt ngưỡng Bonferroni (~3.5 cho 180 ô). Nhưng nhất quán qua 3 horizon × 2 TF → đáng tin hơn một ô đơn lẻ.
- Day-cluster t hầu hết |t| < 2 → không phân biệt được với 0 khi tính tương quan giữa symbol.
- Số trade lớn (hàng nghìn) **không** đồng nghĩa bằng chứng mạnh: các trade cùng ngày/symbol chồng lấn regime.

## 6. Điểm yếu của nghiên cứu

- Detector là rule cứng, không có context discretionary (tin, phiên, thanh khoản thời điểm).
- Chỉ có **taker flow từ klines**; không có CVD, depth imbalance, OI delta lịch sử → chưa test được nhóm phương pháp E/F đầy đủ.
- Không tính funding (ảnh hưởng nhỏ với hold 4–24h, nhưng không bằng 0).
- SL-first là bảo thủ **đồng đều**, không thiên vị playbook nào, nhưng làm mọi con số xấu hơn thực tế một chút.
- 240 ngày = một chế độ thị trường; chưa có walk-forward nhiều năm.
- Slippage mô hình tuyến tính; không mô phỏng gap như cú SOL 07:08 UTC.

## 7. Khuyến nghị hành động

**Bắt buộc (hard rules):**

1. **Bỏ 15m khỏi playbook mặc định.** Chỉ dùng 1h+ cho entry; 15m chỉ để xác nhận.
2. **Bỏ tradfi 15m hoàn toàn.** TradFi chỉ 1h+, trong giờ, LIMIT.
3. **Đổi exit mặc định:** TP1 2R (50%), TP2 3R (50%), hoặc SL+time cho horizon ≥8h. Không TP 1R.
4. **Gate chi phí:** nếu `expectedGrossEdge < 2 × feeR` → `NO_TRADE`. Công thức: `feeR = 2 × fee / stopWidthPct`.
5. **Turnover cap:** ≤ 2 lệnh/symbol/tuần; ≤ 5 lệnh/ngày toàn portfolio.

**Nên làm:**

6. **Flow gate chỉ cho trend/pullback**, không áp cho liquidation-reclaim. Điều kiện: taker 3 nến ≥55% cùng hướng.
7. **Ưu tiên maker:** entry LIMIT + TP LIMIT. Fee 0.02% thay vì 0.05% → fee drag giảm ~60%; ô tốt nhất từ −0.03R lên ~+0.02R.
8. **Forward-test riêng liquidation reclaim 1h** (no flow, 2R/3R) — chỉ theo dõi, chưa bật mặc định.
9. **Bổ sung dữ liệu** depth/CVD/OI để test nhóm order-flow đầy đủ trước khi tin.

**Không nên:**

10. Thêm chỉ báo để "cứu" 15m. Vấn đề là chi phí, không phải tín hiệu.
11. Tăng leverage để bù expectancy thấp. Đòn bẩy không đổi R, chỉ tăng DD.

## 8. Protocol forward test (4 tuần)

- Chạy shadow/paper, **≥100 lệnh**, ghi: playbook, flow3, stopWidth, feeR, exit reason, R.
- Tiêu chí đạt: net expectancy **> 0**, day-cluster t **> 2**, TP1 hit **> 35%**, **<20%** lệnh có feeR > 0.25R.
- Dừng sớm nếu sau 50 lệnh expectancy < −0.05R hoặc DD > 15R.
- So sánh với backtest cùng kỳ; lệch > 0.10R → kiểm tra slippage/fill.

## 9. Tái lập

```bash
# ma trận đầy đủ (cache 15m vào research/backtest/data)
node research/backtest/run.mjs --days=240 --limit=18 --universe=both

# kiểm định exit geometry
node research/backtest/exit-test.mjs
```

Kết quả: `research/backtest/out/matrix.csv`, `out/report.md`, `out/exit-test.md`.

## Phụ lục

- `research/backtest/out/matrix.csv` — 180 ô, đầy đủ cột (gross, net, IS/OOS, CI, dayT, aligned/non-aligned, feeR, stop width).
- `research/backtest/out/exit-test.md` — 3 exit scheme × 5 playbook × 2 flow × 2 horizon.
- Engine: `research/backtest/lib/engine.mjs` (data, indicator, detector, simulator, stats).
