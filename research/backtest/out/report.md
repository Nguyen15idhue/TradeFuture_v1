# Backtest ma trận entry methods — báo cáo tự sinh

- Sinh lúc: 2026-12-09T12:27:55.499Z
- Dữ liệu: Binance USDⓈ-M futures, nến 15m, 240 ngày (tổng hợp 1h/4h từ 15m).
- Chi phí: crypto fee 0.05%/side + slip 0.02%; tradfi fee 0.06%/side + slip 0.06%.
- Exit cố định: TP1 = 1R (50%), TP2 = 1.5R (50%), SL-first khi 1 nến chạm cả hai, time stop theo horizon.
- Entry: giá mở cửa nến kế tiếp sau tín hiệu (không look-ahead). 1 vị thế/symbol.
- IS/OOS: 70% đầu / 30% cuối theo thời gian từng symbol.
- Universe: crypto 18 symbol, tradfi 12 symbol (top volume).

## 1. Bảng chính (n ≥ 150, sắp theo OOS avgR)

| Universe | TF | Playbook | Flow | Horizon | N | Win | grossR | avgR | OOS avgR | PF | dayT | Sym+ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| crypto | 1h | LIQUIDATION_RECLAIM | off | 480 | 619 | 49.9% | 0.045 | -0.016 | 0.078 | 0.96 | -0.3 | 11/18 |
| crypto | 1h | MOMENTUM_BREAK | avg3 | 1440 | 1571 | 50.9% | 0.022 | -0.079 | 0.065 | 0.85 | -2.1 | 5/18 |
| crypto | 1h | LIQUIDATION_RECLAIM | off | 240 | 621 | 50.2% | 0.041 | -0.019 | 0.052 | 0.95 | -0.4 | 10/18 |
| crypto | 1h | MOMENTUM_BREAK | avg3 | 480 | 1585 | 49.8% | 0.008 | -0.094 | 0.051 | 0.82 | -2.5 | 4/18 |
| crypto | 1h | BREAKOUT_RETEST | avg3 | 1440 | 1680 | 50.2% | 0.010 | -0.089 | 0.045 | 0.83 | -2.6 | 0/18 |
| crypto | 1h | BREAKOUT_RETEST | avg3 | 480 | 1748 | 48.6% | 0.001 | -0.097 | 0.039 | 0.80 | -3.1 | 0/18 |
| crypto | 1h | MOMENTUM_BREAK | bar | 1440 | 2282 | 50.6% | 0.021 | -0.081 | 0.038 | 0.85 | -2.3 | 3/18 |
| crypto | 1h | BREAKOUT_RETEST | avg3 | 240 | 1777 | 46.8% | 0.001 | -0.097 | 0.035 | 0.79 | -3.3 | 2/18 |
| crypto | 1h | MOMENTUM_BREAK | avg3 | 240 | 1610 | 48.6% | 0.004 | -0.097 | 0.024 | 0.81 | -2.8 | 4/18 |
| crypto | 1h | MOMENTUM_BREAK | bar | 480 | 2307 | 49.8% | 0.009 | -0.093 | 0.017 | 0.83 | -2.7 | 3/18 |
| crypto | 1h | LIQUIDATION_RECLAIM | off | 1440 | 618 | 49.0% | 0.011 | -0.049 | 0.014 | 0.90 | -0.9 | 8/18 |
| crypto | 1h | MOMENTUM_BREAK | bar | 240 | 2357 | 47.9% | -0.004 | -0.106 | -0.006 | 0.79 | -3.3 | 2/18 |
| crypto | 1h | MOMENTUM_BREAK | off | 1440 | 4073 | 49.5% | -0.002 | -0.096 | -0.029 | 0.83 | -3.9 | 1/18 |
| crypto | 1h | TREND_PULLBACK | avg3 | 240 | 779 | 47.0% | 0.015 | -0.059 | -0.040 | 0.84 | -1.8 | 5/18 |
| crypto | 1h | BREAKOUT_RETEST | bar | 1440 | 2470 | 48.4% | -0.024 | -0.127 | -0.045 | 0.77 | -4.2 | 0/18 |
| crypto | 1h | MOMENTUM_BREAK | off | 480 | 4117 | 48.7% | -0.011 | -0.105 | -0.045 | 0.81 | -4.2 | 1/18 |
| crypto | 1h | BREAKOUT_RETEST | bar | 480 | 2571 | 47.1% | -0.034 | -0.136 | -0.050 | 0.74 | -4.8 | 0/18 |
| crypto | 1h | TREND_PULLBACK | off | 1440 | 3048 | 48.3% | -0.021 | -0.094 | -0.051 | 0.82 | -3.5 | 3/18 |
| crypto | 1h | MOMENTUM_BREAK | off | 240 | 4187 | 47.4% | -0.015 | -0.109 | -0.054 | 0.79 | -4.6 | 1/18 |
| crypto | 1h | BREAKOUT_RETEST | bar | 240 | 2638 | 45.2% | -0.045 | -0.146 | -0.055 | 0.71 | -5.4 | 0/18 |
| crypto | 1h | TREND_PULLBACK | avg3 | 1440 | 707 | 51.5% | 0.047 | -0.026 | -0.055 | 0.95 | -0.5 | 7/18 |
| crypto | 1h | BREAKOUT_RETEST | off | 1440 | 4306 | 48.4% | -0.020 | -0.121 | -0.058 | 0.78 | -5.0 | 0/18 |
| crypto | 1h | RANGE_REVERSION | off | 1440 | 1980 | 46.6% | -0.050 | -0.163 | -0.059 | 0.72 | -5.1 | 1/18 |
| crypto | 1h | TREND_PULLBACK | avg3 | 480 | 752 | 48.8% | 0.031 | -0.043 | -0.059 | 0.90 | -1.1 | 5/18 |
| crypto | 15m | TREND_PULLBACK | avg3 | 240 | 3965 | 49.6% | 0.028 | -0.114 | -0.060 | 0.78 | -4.8 | 2/18 |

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
| crypto | 15m | TREND_PULLBACK | 120 | -0.161 | -0.127 | +0.035 | -0.129 | -0.062 |
| crypto | 15m | TREND_PULLBACK | 240 | -0.155 | -0.114 | +0.041 | -0.124 | -0.060 |
| crypto | 15m | TREND_PULLBACK | 480 | -0.142 | -0.102 | +0.040 | -0.110 | -0.069 |
| crypto | 15m | BREAKOUT_RETEST | 120 | -0.272 | -0.270 | +0.002 | -0.199 | -0.178 |
| crypto | 15m | BREAKOUT_RETEST | 240 | -0.272 | -0.274 | -0.002 | -0.199 | -0.187 |
| crypto | 15m | BREAKOUT_RETEST | 480 | -0.272 | -0.275 | -0.003 | -0.198 | -0.188 |
| crypto | 15m | MOMENTUM_BREAK | 120 | -0.248 | -0.260 | -0.012 | -0.197 | -0.192 |
| crypto | 15m | MOMENTUM_BREAK | 240 | -0.250 | -0.264 | -0.014 | -0.200 | -0.198 |
| crypto | 15m | MOMENTUM_BREAK | 480 | -0.251 | -0.263 | -0.013 | -0.201 | -0.198 |
| crypto | 15m | RANGE_REVERSION | 120 | -0.239 | -0.164 | +0.075 | -0.235 | -0.136 |
| crypto | 15m | RANGE_REVERSION | 240 | -0.242 | -0.162 | +0.080 | -0.239 | -0.122 |
| crypto | 15m | RANGE_REVERSION | 480 | -0.239 | -0.167 | +0.072 | -0.238 | -0.132 |
| crypto | 15m | LIQUIDATION_RECLAIM | 120 | -0.227 | -0.390 | -0.163 | -0.213 | -0.097 |
| crypto | 15m | LIQUIDATION_RECLAIM | 240 | -0.227 | -0.382 | -0.155 | -0.235 | -0.119 |
| crypto | 15m | LIQUIDATION_RECLAIM | 480 | -0.224 | -0.378 | -0.154 | -0.207 | -0.119 |
| crypto | 1h | TREND_PULLBACK | 240 | -0.109 | -0.059 | +0.050 | -0.094 | -0.040 |
| crypto | 1h | TREND_PULLBACK | 480 | -0.111 | -0.043 | +0.068 | -0.091 | -0.059 |
| crypto | 1h | TREND_PULLBACK | 1440 | -0.094 | -0.026 | +0.068 | -0.051 | -0.055 |
| crypto | 1h | BREAKOUT_RETEST | 240 | -0.136 | -0.097 | +0.040 | -0.081 | 0.035 |
| crypto | 1h | BREAKOUT_RETEST | 480 | -0.126 | -0.097 | +0.029 | -0.072 | 0.039 |
| crypto | 1h | BREAKOUT_RETEST | 1440 | -0.121 | -0.089 | +0.032 | -0.058 | 0.045 |
| crypto | 1h | MOMENTUM_BREAK | 240 | -0.109 | -0.097 | +0.012 | -0.054 | 0.024 |
| crypto | 1h | MOMENTUM_BREAK | 480 | -0.105 | -0.094 | +0.011 | -0.045 | 0.051 |
| crypto | 1h | MOMENTUM_BREAK | 1440 | -0.096 | -0.079 | +0.016 | -0.029 | 0.065 |
| crypto | 1h | RANGE_REVERSION | 240 | -0.169 | -0.179 | -0.010 | -0.105 | -0.330 |
| crypto | 1h | RANGE_REVERSION | 480 | -0.178 | -0.165 | +0.014 | -0.082 | -0.286 |
| crypto | 1h | RANGE_REVERSION | 1440 | -0.163 | -0.121 | +0.042 | -0.059 | -0.293 |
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
| crypto | 15m | TREND_PULLBACK | 120 | 2804 | -0.112 | 8707 | -0.177 | +0.065 | 3.32 |
| crypto | 15m | TREND_PULLBACK | 240 | 2508 | -0.111 | 7618 | -0.169 | +0.058 | 2.57 |
| crypto | 15m | TREND_PULLBACK | 480 | 2265 | -0.091 | 6992 | -0.159 | +0.067 | 2.74 |
| crypto | 15m | BREAKOUT_RETEST | 120 | 11207 | -0.276 | 6902 | -0.265 | -0.011 | -0.72 |
| crypto | 15m | BREAKOUT_RETEST | 240 | 10997 | -0.280 | 6819 | -0.259 | -0.021 | -1.34 |
| crypto | 15m | BREAKOUT_RETEST | 480 | 10768 | -0.280 | 6708 | -0.259 | -0.022 | -1.34 |
| crypto | 15m | MOMENTUM_BREAK | 120 | 10370 | -0.261 | 6196 | -0.227 | -0.034 | -2.07 |
| crypto | 15m | MOMENTUM_BREAK | 240 | 10314 | -0.264 | 6169 | -0.226 | -0.038 | -2.29 |
| crypto | 15m | MOMENTUM_BREAK | 480 | 10297 | -0.264 | 6162 | -0.228 | -0.036 | -2.13 |
| crypto | 15m | RANGE_REVERSION | 120 | 1817 | -0.169 | 15468 | -0.247 | +0.078 | 3.27 |
| crypto | 15m | RANGE_REVERSION | 240 | 1724 | -0.170 | 14797 | -0.250 | +0.081 | 3.10 |
| crypto | 15m | RANGE_REVERSION | 480 | 1647 | -0.183 | 14306 | -0.246 | +0.063 | 2.32 |
| crypto | 15m | LIQUIDATION_RECLAIM | 120 | 91 | -0.366 | 2692 | -0.222 | -0.144 | -1.43 |
| crypto | 15m | LIQUIDATION_RECLAIM | 240 | 91 | -0.357 | 2683 | -0.223 | -0.135 | -1.28 |
| crypto | 15m | LIQUIDATION_RECLAIM | 480 | 90 | -0.370 | 2662 | -0.219 | -0.151 | -1.41 |
| crypto | 1h | TREND_PULLBACK | 240 | 512 | -0.037 | 3772 | -0.119 | +0.082 | 2.28 |
| crypto | 1h | TREND_PULLBACK | 480 | 456 | -0.023 | 3266 | -0.123 | +0.100 | 2.26 |
| crypto | 1h | TREND_PULLBACK | 1440 | 377 | -0.016 | 2671 | -0.105 | +0.088 | 1.60 |
| crypto | 1h | BREAKOUT_RETEST | 240 | 1635 | -0.084 | 2982 | -0.165 | +0.080 | 2.82 |
| crypto | 1h | BREAKOUT_RETEST | 480 | 1594 | -0.080 | 2900 | -0.152 | +0.073 | 2.39 |
| crypto | 1h | BREAKOUT_RETEST | 1440 | 1503 | -0.077 | 2803 | -0.144 | +0.067 | 2.05 |
| crypto | 1h | MOMENTUM_BREAK | 240 | 1488 | -0.089 | 2699 | -0.120 | +0.032 | 1.01 |
| crypto | 1h | MOMENTUM_BREAK | 480 | 1451 | -0.083 | 2666 | -0.117 | +0.033 | 1.01 |
| crypto | 1h | MOMENTUM_BREAK | 1440 | 1423 | -0.063 | 2650 | -0.113 | +0.050 | 1.47 |
| crypto | 1h | RANGE_REVERSION | 240 | 109 | -0.189 | 2086 | -0.168 | -0.021 | -0.25 |
| crypto | 1h | RANGE_REVERSION | 480 | 106 | -0.142 | 1996 | -0.180 | +0.038 | 0.41 |
| crypto | 1h | RANGE_REVERSION | 1440 | 99 | -0.154 | 1881 | -0.163 | +0.009 | 0.09 |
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
| crypto | 15m | TREND_PULLBACK | 3965 | 49.6% | 0.028 | -0.114 | -0.060 | 0.78 | -4.8 | 0.14 | 1.11% |
| crypto | 15m | BREAKOUT_RETEST | 11844 | 45.5% | -0.060 | -0.274 | -0.187 | 0.57 | -16.0 | 0.21 | 0.79% |
| crypto | 15m | MOMENTUM_BREAK | 11068 | 46.6% | -0.052 | -0.264 | -0.198 | 0.59 | -14.9 | 0.21 | 0.66% |
| crypto | 15m | RANGE_REVERSION | 2385 | 49.7% | 0.022 | -0.162 | -0.122 | 0.72 | -7.0 | 0.18 | 0.75% |
| crypto | 15m | LIQUIDATION_RECLAIM | 94 | 38.3% | -0.217 | -0.382 | -0.119 | 0.44 | -3.7 | 0.16 | 0.91% |
| crypto | 1h | TREND_PULLBACK | 779 | 47.0% | 0.015 | -0.059 | -0.040 | 0.84 | -1.8 | 0.07 | 2.03% |
| crypto | 1h | BREAKOUT_RETEST | 1777 | 46.8% | 0.001 | -0.097 | 0.035 | 0.79 | -3.3 | 0.10 | 1.69% |
| crypto | 1h | MOMENTUM_BREAK | 1610 | 48.6% | 0.004 | -0.097 | 0.024 | 0.81 | -2.8 | 0.10 | 1.31% |
| crypto | 1h | RANGE_REVERSION | 144 | 45.1% | -0.077 | -0.179 | -0.330 | 0.62 | -2.4 | 0.10 | 1.37% |
| crypto | 1h | LIQUIDATION_RECLAIM | 16 | 43.8% | -0.082 | -0.130 | -0.083 | 0.67 | -0.7 | 0.05 | 2.32% |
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

- Ô có n ≥ 150: **159**.
- Ô có grossR > 0 (trước phí): **22**.
- Ô có avgR > 0 (sau phí, full sample): **0**.
- Trong số đó, OOS vẫn > 0: **0** (0.0%).
- Ô có CI95 dưới > 0: **0**.
- Ô qua cả 4 cổng (avgR>0, OOS>0, dayT>2, ≥60% symbol dương): **0**.

