# Backtest ma trận entry methods — báo cáo tự sinh

- Sinh lúc: 2026-12-09T09:31:16.591Z
- Dữ liệu: Binance USDⓈ-M futures, nến 15m, 240 ngày (tổng hợp 1h/4h từ 15m).
- Chi phí: crypto fee 0.05%/side + slip 0.02%; tradfi fee 0.06%/side + slip 0.06%.
- Exit cố định: TP1 = 1R (50%), TP2 = 1.5R (50%), SL-first khi 1 nến chạm cả hai, time stop theo horizon.
- Entry: giá mở cửa nến kế tiếp sau tín hiệu (không look-ahead). 1 vị thế/symbol.
- IS/OOS: 70% đầu / 30% cuối theo thời gian từng symbol.
- Universe: crypto 18 symbol, tradfi 12 symbol (top volume).

## 1. Bảng chính (n ≥ 150, sắp theo OOS avgR)

| Universe | TF | Playbook | Flow | Horizon | N | Win | grossR | avgR | OOS avgR | PF | dayT | Sym+ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| crypto | 1h | MOMENTUM_BREAK | avg3 | 1440 | 1553 | 50.7% | 0.016 | -0.087 | 0.055 | 0.84 | -2.3 | 5/18 |
| crypto | 1h | LIQUIDATION_RECLAIM | off | 480 | 603 | 50.1% | 0.037 | -0.023 | 0.047 | 0.95 | -0.4 | 10/18 |
| crypto | 1h | MOMENTUM_BREAK | avg3 | 480 | 1565 | 49.7% | 0.005 | -0.098 | 0.038 | 0.82 | -2.6 | 4/18 |
| crypto | 1h | LIQUIDATION_RECLAIM | off | 240 | 606 | 50.3% | 0.040 | -0.021 | 0.038 | 0.95 | -0.4 | 9/18 |
| crypto | 1h | MOMENTUM_BREAK | bar | 1440 | 2268 | 50.6% | 0.023 | -0.081 | 0.035 | 0.85 | -2.4 | 3/18 |
| crypto | 1h | BREAKOUT_RETEST | avg3 | 1440 | 1665 | 49.7% | 0.001 | -0.100 | 0.027 | 0.82 | -2.9 | 0/18 |
| crypto | 1h | BREAKOUT_RETEST | avg3 | 480 | 1732 | 48.2% | -0.006 | -0.106 | 0.025 | 0.79 | -3.3 | 0/18 |
| crypto | 1h | BREAKOUT_RETEST | avg3 | 240 | 1759 | 46.5% | -0.003 | -0.102 | 0.019 | 0.78 | -3.4 | 2/18 |
| crypto | 1h | MOMENTUM_BREAK | avg3 | 240 | 1588 | 48.6% | 0.005 | -0.098 | 0.015 | 0.80 | -2.9 | 4/18 |
| crypto | 1h | MOMENTUM_BREAK | bar | 480 | 2292 | 49.9% | 0.012 | -0.091 | 0.011 | 0.83 | -2.7 | 3/18 |
| crypto | 1h | MOMENTUM_BREAK | bar | 240 | 2339 | 48.1% | 0.000 | -0.103 | -0.009 | 0.80 | -3.2 | 2/18 |
| crypto | 1h | LIQUIDATION_RECLAIM | off | 1440 | 602 | 49.0% | 0.004 | -0.057 | -0.013 | 0.89 | -1.0 | 8/18 |
| crypto | 1h | TREND_PULLBACK | avg3 | 240 | 755 | 48.3% | 0.030 | -0.046 | -0.016 | 0.87 | -1.4 | 6/18 |
| crypto | 1h | MOMENTUM_BREAK | off | 1440 | 4072 | 49.5% | -0.001 | -0.096 | -0.031 | 0.83 | -3.8 | 1/18 |
| crypto | 1h | TREND_PULLBACK | avg3 | 480 | 733 | 49.4% | 0.043 | -0.034 | -0.033 | 0.92 | -0.8 | 6/18 |
| crypto | 1h | TREND_PULLBACK | avg3 | 1440 | 694 | 51.0% | 0.048 | -0.028 | -0.040 | 0.94 | -0.6 | 6/18 |
| crypto | 1h | BREAKOUT_RETEST | bar | 1440 | 2467 | 48.2% | -0.027 | -0.131 | -0.049 | 0.76 | -4.4 | 0/18 |
| crypto | 1h | MOMENTUM_BREAK | off | 480 | 4115 | 48.7% | -0.010 | -0.105 | -0.050 | 0.81 | -4.2 | 1/18 |
| crypto | 1h | TREND_PULLBACK | off | 1440 | 3057 | 48.1% | -0.025 | -0.099 | -0.051 | 0.81 | -3.8 | 2/18 |
| crypto | 1h | RANGE_REVERSION | off | 1440 | 2043 | 47.0% | -0.044 | -0.157 | -0.052 | 0.73 | -5.0 | 1/18 |
| crypto | 1h | BREAKOUT_RETEST | bar | 480 | 2566 | 46.8% | -0.037 | -0.140 | -0.053 | 0.73 | -5.0 | 0/18 |
| crypto | 1h | BREAKOUT_RETEST | off | 1440 | 4313 | 48.4% | -0.020 | -0.121 | -0.055 | 0.78 | -4.9 | 0/18 |
| crypto | 1h | MOMENTUM_BREAK | off | 240 | 4185 | 47.5% | -0.013 | -0.108 | -0.057 | 0.79 | -4.5 | 1/18 |
| crypto | 1h | BREAKOUT_RETEST | bar | 240 | 2629 | 45.2% | -0.044 | -0.147 | -0.058 | 0.70 | -5.5 | 0/18 |
| crypto | 1h | BREAKOUT_RETEST | off | 480 | 4499 | 47.1% | -0.026 | -0.127 | -0.069 | 0.76 | -5.5 | 0/18 |

### Tệ nhất (n ≥ 150)

| Universe | TF | Playbook | Flow | Horizon | N | Win | grossR | avgR | OOS avgR | PF | dayT | Sym+ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| tradfi | 15m | MOMENTUM_BREAK | avg3 | 120 | 5026 | 31.3% | -0.263 | -0.729 | -0.698 | 0.23 | -17.8 | 0/12 |
| tradfi | 15m | MOMENTUM_BREAK | avg3 | 240 | 4969 | 33.1% | -0.256 | -0.717 | -0.686 | 0.25 | -17.7 | 0/12 |
| tradfi | 15m | MOMENTUM_BREAK | avg3 | 480 | 4938 | 33.8% | -0.253 | -0.712 | -0.680 | 0.25 | -17.7 | 0/12 |
| tradfi | 15m | BREAKOUT_RETEST | avg3 | 120 | 5405 | 31.8% | -0.229 | -0.658 | -0.638 | 0.25 | -18.5 | 0/12 |
| tradfi | 15m | BREAKOUT_RETEST | avg3 | 240 | 5287 | 34.2% | -0.222 | -0.647 | -0.627 | 0.27 | -18.1 | 0/12 |
| tradfi | 15m | BREAKOUT_RETEST | avg3 | 480 | 5178 | 35.0% | -0.224 | -0.649 | -0.621 | 0.28 | -18.1 | 0/12 |
| tradfi | 15m | RANGE_REVERSION | avg3 | 120 | 1956 | 28.4% | -0.207 | -0.661 | -0.620 | 0.21 | -16.2 | 0/12 |
| tradfi | 15m | RANGE_REVERSION | avg3 | 480 | 1863 | 34.8% | -0.203 | -0.647 | -0.607 | 0.27 | -16.1 | 0/12 |
| tradfi | 15m | RANGE_REVERSION | avg3 | 240 | 1902 | 32.4% | -0.202 | -0.652 | -0.604 | 0.25 | -16.0 | 0/12 |
| tradfi | 15m | MOMENTUM_BREAK | bar | 120 | 6202 | 33.4% | -0.231 | -0.662 | -0.598 | 0.27 | -19.4 | 0/12 |

## 2. Tác động của flow gate (off vs avg3)

| Universe | TF | Playbook | Horizon | avgR off | avgR avg3 | Δ | OOS off | OOS avg3 |
|---|---|---|---|---|---|---|---|---|
| crypto | 15m | TREND_PULLBACK | 120 | -0.172 | -0.144 | +0.028 | -0.132 | -0.076 |
| crypto | 15m | TREND_PULLBACK | 240 | -0.168 | -0.134 | +0.034 | -0.127 | -0.074 |
| crypto | 15m | TREND_PULLBACK | 480 | -0.157 | -0.122 | +0.035 | -0.114 | -0.079 |
| crypto | 15m | BREAKOUT_RETEST | 120 | -0.272 | -0.268 | +0.003 | -0.202 | -0.181 |
| crypto | 15m | BREAKOUT_RETEST | 240 | -0.272 | -0.273 | -0.001 | -0.205 | -0.190 |
| crypto | 15m | BREAKOUT_RETEST | 480 | -0.272 | -0.274 | -0.002 | -0.202 | -0.189 |
| crypto | 15m | MOMENTUM_BREAK | 120 | -0.250 | -0.262 | -0.012 | -0.197 | -0.192 |
| crypto | 15m | MOMENTUM_BREAK | 240 | -0.251 | -0.264 | -0.013 | -0.199 | -0.196 |
| crypto | 15m | MOMENTUM_BREAK | 480 | -0.252 | -0.264 | -0.012 | -0.200 | -0.196 |
| crypto | 15m | RANGE_REVERSION | 120 | -0.239 | -0.178 | +0.061 | -0.236 | -0.170 |
| crypto | 15m | RANGE_REVERSION | 240 | -0.242 | -0.177 | +0.066 | -0.241 | -0.159 |
| crypto | 15m | RANGE_REVERSION | 480 | -0.238 | -0.177 | +0.061 | -0.238 | -0.161 |
| crypto | 15m | LIQUIDATION_RECLAIM | 120 | -0.222 | -0.404 | -0.182 | -0.214 | -0.087 |
| crypto | 15m | LIQUIDATION_RECLAIM | 240 | -0.218 | -0.393 | -0.175 | -0.228 | -0.091 |
| crypto | 15m | LIQUIDATION_RECLAIM | 480 | -0.217 | -0.371 | -0.154 | -0.204 | -0.025 |
| crypto | 1h | TREND_PULLBACK | 240 | -0.111 | -0.046 | +0.065 | -0.092 | -0.016 |
| crypto | 1h | TREND_PULLBACK | 480 | -0.114 | -0.034 | +0.081 | -0.080 | -0.033 |
| crypto | 1h | TREND_PULLBACK | 1440 | -0.099 | -0.028 | +0.070 | -0.051 | -0.040 |
| crypto | 1h | BREAKOUT_RETEST | 240 | -0.135 | -0.102 | +0.033 | -0.077 | 0.019 |
| crypto | 1h | BREAKOUT_RETEST | 480 | -0.127 | -0.106 | +0.022 | -0.069 | 0.025 |
| crypto | 1h | BREAKOUT_RETEST | 1440 | -0.121 | -0.100 | +0.022 | -0.055 | 0.027 |
| crypto | 1h | MOMENTUM_BREAK | 240 | -0.108 | -0.098 | +0.010 | -0.057 | 0.015 |
| crypto | 1h | MOMENTUM_BREAK | 480 | -0.105 | -0.098 | +0.007 | -0.050 | 0.038 |
| crypto | 1h | MOMENTUM_BREAK | 1440 | -0.096 | -0.087 | +0.009 | -0.031 | 0.055 |
| crypto | 1h | RANGE_REVERSION | 240 | -0.164 | -0.162 | +0.002 | -0.106 | -0.216 |
| crypto | 1h | RANGE_REVERSION | 480 | -0.173 | -0.160 | +0.013 | -0.077 | -0.223 |
| crypto | 1h | RANGE_REVERSION | 1440 | -0.157 | -0.099 | +0.058 | -0.052 | -0.215 |
| tradfi | 15m | TREND_PULLBACK | 120 | -0.447 | -0.546 | -0.099 | -0.345 | -0.469 |
| tradfi | 15m | TREND_PULLBACK | 240 | -0.415 | -0.520 | -0.104 | -0.312 | -0.460 |
| tradfi | 15m | TREND_PULLBACK | 480 | -0.386 | -0.484 | -0.097 | -0.278 | -0.398 |
| tradfi | 15m | BREAKOUT_RETEST | 120 | -0.561 | -0.658 | -0.097 | -0.513 | -0.638 |
| tradfi | 15m | BREAKOUT_RETEST | 240 | -0.558 | -0.647 | -0.090 | -0.516 | -0.627 |
| tradfi | 15m | BREAKOUT_RETEST | 480 | -0.553 | -0.649 | -0.096 | -0.510 | -0.621 |
| tradfi | 15m | MOMENTUM_BREAK | 120 | -0.582 | -0.729 | -0.147 | -0.515 | -0.698 |
| tradfi | 15m | MOMENTUM_BREAK | 240 | -0.576 | -0.717 | -0.141 | -0.511 | -0.686 |
| tradfi | 15m | MOMENTUM_BREAK | 480 | -0.572 | -0.712 | -0.139 | -0.506 | -0.680 |
| tradfi | 15m | RANGE_REVERSION | 120 | -0.592 | -0.661 | -0.069 | -0.547 | -0.620 |
| tradfi | 15m | RANGE_REVERSION | 240 | -0.578 | -0.652 | -0.073 | -0.535 | -0.604 |
| tradfi | 15m | RANGE_REVERSION | 480 | -0.563 | -0.647 | -0.084 | -0.530 | -0.607 |
| tradfi | 15m | LIQUIDATION_RECLAIM | 120 | -0.461 | -0.679 | -0.218 | -0.458 | -0.587 |
| tradfi | 15m | LIQUIDATION_RECLAIM | 240 | -0.481 | -0.676 | -0.195 | -0.473 | -0.623 |
| tradfi | 15m | LIQUIDATION_RECLAIM | 480 | -0.475 | -0.748 | -0.273 | -0.465 | -0.737 |
| tradfi | 1h | TREND_PULLBACK | 240 | -0.265 | -0.392 | -0.127 | -0.247 | -0.382 |
| tradfi | 1h | TREND_PULLBACK | 480 | -0.245 | -0.363 | -0.118 | -0.234 | -0.404 |
| tradfi | 1h | TREND_PULLBACK | 1440 | -0.234 | -0.342 | -0.108 | -0.253 | -0.452 |
| tradfi | 1h | BREAKOUT_RETEST | 240 | -0.279 | -0.338 | -0.059 | -0.228 | -0.303 |
| tradfi | 1h | BREAKOUT_RETEST | 480 | -0.273 | -0.342 | -0.068 | -0.220 | -0.312 |
| tradfi | 1h | BREAKOUT_RETEST | 1440 | -0.260 | -0.355 | -0.095 | -0.204 | -0.340 |
| tradfi | 1h | MOMENTUM_BREAK | 240 | -0.301 | -0.367 | -0.066 | -0.242 | -0.274 |
| tradfi | 1h | MOMENTUM_BREAK | 480 | -0.286 | -0.351 | -0.065 | -0.232 | -0.274 |
| tradfi | 1h | MOMENTUM_BREAK | 1440 | -0.281 | -0.349 | -0.068 | -0.238 | -0.286 |
| tradfi | 1h | RANGE_REVERSION | 240 | -0.393 | -0.467 | -0.074 | -0.374 | -0.393 |
| tradfi | 1h | RANGE_REVERSION | 480 | -0.396 | -0.512 | -0.116 | -0.380 | -0.447 |
| tradfi | 1h | RANGE_REVERSION | 1440 | -0.385 | -0.487 | -0.102 | -0.376 | -0.376 |

## 3. Flow alignment: có xác nhận vs không (trên cùng tập tín hiệu, flow=off)

Cùng một tín hiệu, tách theo việc taker buy/sell 3 nến có thuận hướng hay không. Đây là phép so sánh sạch nhất cho câu hỏi "volume có cho biết sức mua/bán không".

| Universe | TF | Playbook | Horizon | N aligned | avgR aligned | N non | avgR non | Δ | Welch t |
|---|---|---|---|---|---|---|---|---|---|
| crypto | 15m | TREND_PULLBACK | 120 | 2743 | -0.132 | 8710 | -0.184 | +0.052 | 2.65 |
| crypto | 15m | TREND_PULLBACK | 240 | 2450 | -0.130 | 7622 | -0.180 | +0.050 | 2.20 |
| crypto | 15m | TREND_PULLBACK | 480 | 2206 | -0.112 | 6986 | -0.172 | +0.060 | 2.42 |
| crypto | 15m | BREAKOUT_RETEST | 120 | 11119 | -0.275 | 7028 | -0.266 | -0.009 | -0.58 |
| crypto | 15m | BREAKOUT_RETEST | 240 | 10917 | -0.279 | 6937 | -0.261 | -0.018 | -1.16 |
| crypto | 15m | BREAKOUT_RETEST | 480 | 10692 | -0.279 | 6830 | -0.260 | -0.019 | -1.17 |
| crypto | 15m | MOMENTUM_BREAK | 120 | 10287 | -0.263 | 6303 | -0.229 | -0.034 | -2.05 |
| crypto | 15m | MOMENTUM_BREAK | 240 | 10235 | -0.265 | 6275 | -0.228 | -0.037 | -2.24 |
| crypto | 15m | MOMENTUM_BREAK | 480 | 10218 | -0.265 | 6268 | -0.230 | -0.034 | -2.07 |
| crypto | 15m | RANGE_REVERSION | 120 | 1811 | -0.184 | 15575 | -0.245 | +0.061 | 2.54 |
| crypto | 15m | RANGE_REVERSION | 240 | 1725 | -0.189 | 14894 | -0.249 | +0.060 | 2.30 |
| crypto | 15m | RANGE_REVERSION | 480 | 1646 | -0.197 | 14380 | -0.243 | +0.046 | 1.71 |
| crypto | 15m | LIQUIDATION_RECLAIM | 120 | 99 | -0.389 | 2677 | -0.216 | -0.173 | -1.75 |
| crypto | 15m | LIQUIDATION_RECLAIM | 240 | 99 | -0.378 | 2668 | -0.212 | -0.166 | -1.62 |
| crypto | 15m | LIQUIDATION_RECLAIM | 480 | 98 | -0.371 | 2647 | -0.212 | -0.160 | -1.51 |
| crypto | 1h | TREND_PULLBACK | 240 | 490 | -0.016 | 3804 | -0.124 | +0.107 | 2.88 |
| crypto | 1h | TREND_PULLBACK | 480 | 441 | -0.010 | 3288 | -0.128 | +0.118 | 2.60 |
| crypto | 1h | TREND_PULLBACK | 1440 | 363 | 0.003 | 2694 | -0.113 | +0.116 | 2.06 |
| crypto | 1h | BREAKOUT_RETEST | 240 | 1612 | -0.092 | 3010 | -0.158 | +0.066 | 2.30 |
| crypto | 1h | BREAKOUT_RETEST | 480 | 1574 | -0.092 | 2925 | -0.147 | +0.055 | 1.81 |
| crypto | 1h | BREAKOUT_RETEST | 1440 | 1482 | -0.090 | 2831 | -0.138 | +0.048 | 1.45 |
| crypto | 1h | MOMENTUM_BREAK | 240 | 1461 | -0.093 | 2724 | -0.116 | +0.023 | 0.74 |
| crypto | 1h | MOMENTUM_BREAK | 480 | 1426 | -0.092 | 2689 | -0.112 | +0.020 | 0.60 |
| crypto | 1h | MOMENTUM_BREAK | 1440 | 1400 | -0.074 | 2672 | -0.107 | +0.033 | 0.96 |
| crypto | 1h | RANGE_REVERSION | 240 | 117 | -0.188 | 2158 | -0.163 | -0.025 | -0.31 |
| crypto | 1h | RANGE_REVERSION | 480 | 114 | -0.173 | 2062 | -0.173 | -0.000 | -0.00 |
| crypto | 1h | RANGE_REVERSION | 1440 | 107 | -0.160 | 1936 | -0.157 | -0.003 | -0.03 |
| tradfi | 15m | TREND_PULLBACK | 120 | 1554 | -0.552 | 4924 | -0.414 | -0.138 | -5.10 |
| tradfi | 15m | TREND_PULLBACK | 240 | 1325 | -0.537 | 4175 | -0.377 | -0.161 | -5.10 |
| tradfi | 15m | TREND_PULLBACK | 480 | 1119 | -0.513 | 3664 | -0.348 | -0.165 | -4.57 |
| tradfi | 15m | BREAKOUT_RETEST | 120 | 4867 | -0.671 | 6047 | -0.472 | -0.199 | -9.95 |
| tradfi | 15m | BREAKOUT_RETEST | 240 | 4730 | -0.663 | 5930 | -0.474 | -0.189 | -9.07 |
| tradfi | 15m | BREAKOUT_RETEST | 480 | 4579 | -0.661 | 5793 | -0.468 | -0.193 | -9.01 |
| tradfi | 15m | MOMENTUM_BREAK | 120 | 4591 | -0.743 | 5699 | -0.451 | -0.292 | -13.90 |
| tradfi | 15m | MOMENTUM_BREAK | 240 | 4513 | -0.737 | 5654 | -0.448 | -0.289 | -13.38 |
| tradfi | 15m | MOMENTUM_BREAK | 480 | 4459 | -0.729 | 5629 | -0.448 | -0.282 | -12.93 |
| tradfi | 15m | RANGE_REVERSION | 120 | 1479 | -0.648 | 10238 | -0.583 | -0.064 | -2.44 |
| tradfi | 15m | RANGE_REVERSION | 240 | 1344 | -0.637 | 9637 | -0.570 | -0.066 | -2.24 |
| tradfi | 15m | RANGE_REVERSION | 480 | 1236 | -0.611 | 9028 | -0.556 | -0.054 | -1.69 |
| tradfi | 15m | LIQUIDATION_RECLAIM | 120 | 88 | -0.717 | 1623 | -0.448 | -0.269 | -2.49 |
| tradfi | 15m | LIQUIDATION_RECLAIM | 240 | 88 | -0.714 | 1620 | -0.468 | -0.246 | -2.24 |
| tradfi | 15m | LIQUIDATION_RECLAIM | 480 | 88 | -0.786 | 1607 | -0.458 | -0.328 | -2.93 |
| tradfi | 1h | TREND_PULLBACK | 240 | 279 | -0.414 | 2054 | -0.244 | -0.169 | -3.46 |
| tradfi | 1h | TREND_PULLBACK | 480 | 241 | -0.318 | 1815 | -0.235 | -0.083 | -1.31 |
| tradfi | 1h | TREND_PULLBACK | 1440 | 188 | -0.300 | 1487 | -0.226 | -0.074 | -0.92 |
| tradfi | 1h | BREAKOUT_RETEST | 240 | 613 | -0.345 | 2317 | -0.261 | -0.084 | -1.89 |
| tradfi | 1h | BREAKOUT_RETEST | 480 | 589 | -0.363 | 2247 | -0.250 | -0.113 | -2.37 |
| tradfi | 1h | BREAKOUT_RETEST | 1440 | 559 | -0.348 | 2140 | -0.237 | -0.110 | -2.14 |
| tradfi | 1h | MOMENTUM_BREAK | 240 | 590 | -0.393 | 2191 | -0.277 | -0.116 | -2.45 |
| tradfi | 1h | MOMENTUM_BREAK | 480 | 575 | -0.389 | 2155 | -0.258 | -0.130 | -2.61 |
| tradfi | 1h | MOMENTUM_BREAK | 1440 | 566 | -0.374 | 2137 | -0.257 | -0.118 | -2.29 |
| tradfi | 1h | RANGE_REVERSION | 240 | 169 | -0.483 | 1862 | -0.385 | -0.099 | -1.36 |
| tradfi | 1h | RANGE_REVERSION | 480 | 154 | -0.492 | 1773 | -0.388 | -0.104 | -1.28 |
| tradfi | 1h | RANGE_REVERSION | 1440 | 136 | -0.468 | 1632 | -0.378 | -0.090 | -0.93 |

## 4. Theo playbook (flow=avg3, horizon 240m)

| Universe | TF | Playbook | N | Win | grossR | avgR | OOS avgR | PF | dayT | Fee drag (R) | Stop width |
|---|---|---|---|---|---|---|---|---|---|---|---|
| crypto | 15m | TREND_PULLBACK | 3910 | 48.7% | 0.012 | -0.134 | -0.074 | 0.74 | -5.6 | 0.15 | 1.09% |
| crypto | 15m | BREAKOUT_RETEST | 11775 | 45.7% | -0.057 | -0.273 | -0.190 | 0.57 | -16.1 | 0.22 | 0.78% |
| crypto | 15m | MOMENTUM_BREAK | 10994 | 46.7% | -0.051 | -0.264 | -0.196 | 0.59 | -15.1 | 0.21 | 0.65% |
| crypto | 15m | RANGE_REVERSION | 2382 | 49.4% | 0.012 | -0.177 | -0.159 | 0.69 | -7.5 | 0.19 | 0.74% |
| crypto | 15m | LIQUIDATION_RECLAIM | 101 | 36.6% | -0.221 | -0.393 | -0.091 | 0.44 | -3.7 | 0.17 | 0.86% |
| crypto | 1h | TREND_PULLBACK | 755 | 48.3% | 0.030 | -0.046 | -0.016 | 0.87 | -1.4 | 0.08 | 1.96% |
| crypto | 1h | BREAKOUT_RETEST | 1759 | 46.5% | -0.003 | -0.102 | 0.019 | 0.78 | -3.4 | 0.10 | 1.66% |
| crypto | 1h | MOMENTUM_BREAK | 1588 | 48.6% | 0.005 | -0.098 | 0.015 | 0.80 | -2.9 | 0.10 | 1.29% |
| crypto | 1h | RANGE_REVERSION | 156 | 45.5% | -0.054 | -0.162 | -0.216 | 0.66 | -2.1 | 0.11 | 1.25% |
| crypto | 1h | LIQUIDATION_RECLAIM | 12 | 41.7% | -0.038 | -0.092 | -0.016 | 0.78 | -0.4 | 0.05 | 2.10% |
| tradfi | 15m | TREND_PULLBACK | 2135 | 34.9% | -0.143 | -0.520 | -0.460 | 0.32 | -11.2 | 0.38 | 0.68% |
| tradfi | 15m | BREAKOUT_RETEST | 5287 | 34.2% | -0.222 | -0.647 | -0.627 | 0.27 | -18.1 | 0.43 | 0.62% |
| tradfi | 15m | MOMENTUM_BREAK | 4969 | 33.1% | -0.256 | -0.717 | -0.686 | 0.25 | -17.7 | 0.46 | 0.46% |
| tradfi | 15m | RANGE_REVERSION | 1902 | 32.4% | -0.202 | -0.652 | -0.604 | 0.25 | -16.0 | 0.45 | 0.42% |
| tradfi | 15m | LIQUIDATION_RECLAIM | 95 | 30.5% | -0.236 | -0.676 | -0.623 | 0.24 | -5.7 | 0.44 | 0.43% |
| tradfi | 1h | TREND_PULLBACK | 393 | 30.8% | -0.151 | -0.392 | -0.382 | 0.31 | -6.5 | 0.24 | 1.13% |
| tradfi | 1h | BREAKOUT_RETEST | 701 | 38.5% | -0.069 | -0.338 | -0.303 | 0.46 | -5.8 | 0.27 | 1.11% |
| tradfi | 1h | MOMENTUM_BREAK | 650 | 40.0% | -0.071 | -0.367 | -0.274 | 0.46 | -5.9 | 0.30 | 0.77% |
| tradfi | 1h | RANGE_REVERSION | 210 | 32.4% | -0.158 | -0.467 | -0.393 | 0.31 | -6.4 | 0.31 | 0.58% |
| tradfi | 1h | LIQUIDATION_RECLAIM | 9 | 11.1% | -0.634 | -0.939 | -1.178 | 0.12 | -2.7 | 0.30 | 0.68% |

## 5. Kiểm định độ bền

- Ô có n ≥ 150: **162**.
- Ô có grossR > 0 (trước phí): **20**.
- Ô có avgR > 0 (sau phí, full sample): **0**.
- Trong số đó, OOS vẫn > 0: **0** (0.0%).
- Ô có CI95 dưới > 0: **0**.
- Ô qua cả 4 cổng (avgR>0, OOS>0, dayT>2, ≥60% symbol dương): **0**.

