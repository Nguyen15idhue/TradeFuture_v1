-- 001_init.sql — core domain tables (idempotent)
CREATE TABLE IF NOT EXISTS symbols (
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  contract_type VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL,
  base_asset VARCHAR(32) NOT NULL,
  quote_asset VARCHAR(16) NOT NULL,
  onboard_date BIGINT NOT NULL DEFAULT 0,
  tick_size DECIMAL(30,12) NOT NULL DEFAULT 0,
  step_size DECIMAL(30,12) NOT NULL DEFAULT 0,
  min_qty DECIMAL(30,12) NOT NULL DEFAULT 0,
  min_notional DECIMAL(30,12) NOT NULL DEFAULT 0,
  max_leverage INT NULL,
  filters_hash CHAR(64) NOT NULL DEFAULT '',
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  PRIMARY KEY (env, symbol),
  KEY idx_symbols_seen (env, last_seen)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS symbol_presence (
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  contract_type VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL,
  qv24h DECIMAL(30,8) NOT NULL DEFAULT 0,
  filters_hash CHAR(64) NOT NULL DEFAULT '',
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  PRIMARY KEY (env, symbol),
  KEY idx_presence_seen (env, last_seen)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS candles (
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  tf VARCHAR(8) NOT NULL,
  open_time BIGINT NOT NULL,
  close_time BIGINT NOT NULL,
  open DECIMAL(30,12) NOT NULL,
  high DECIMAL(30,12) NOT NULL,
  low DECIMAL(30,12) NOT NULL,
  close DECIMAL(30,12) NOT NULL,
  volume DECIMAL(30,12) NOT NULL,
  quote_volume DECIMAL(30,12) NOT NULL,
  trades INT NOT NULL DEFAULT 0,
  taker_buy_base DECIMAL(30,12) NOT NULL DEFAULT 0,
  taker_buy_quote DECIMAL(30,12) NOT NULL DEFAULT 0,
  PRIMARY KEY (env, symbol, tf, open_time),
  KEY idx_candles_lookup (symbol, tf, open_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS derivatives_snapshots (
  id BIGINT NOT NULL AUTO_INCREMENT,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  ts BIGINT NOT NULL,
  funding_rate DECIMAL(20,12) NULL,
  next_funding_time BIGINT NULL,
  open_interest DECIMAL(30,8) NULL,
  open_interest_usd DECIMAL(30,8) NULL,
  long_short_ratio DECIMAL(20,8) NULL,
  top_long_short_ratio DECIMAL(20,8) NULL,
  basis DECIMAL(20,12) NULL,
  payload JSON NULL,
  PRIMARY KEY (id),
  KEY idx_deriv_symbol_ts (env, symbol, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS fact_packs (
  id BIGINT NOT NULL AUTO_INCREMENT,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  ts BIGINT NOT NULL,
  hash CHAR(64) NOT NULL,
  valid TINYINT NOT NULL DEFAULT 1,
  payload JSON NOT NULL,
  PRIMARY KEY (id),
  KEY idx_fact_symbol_ts (env, symbol, ts),
  KEY idx_fact_hash (hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS scans (
  id VARCHAR(64) NOT NULL,
  env VARCHAR(8) NOT NULL,
  ts BIGINT NOT NULL,
  universe_hash CHAR(64) NOT NULL DEFAULT '',
  config_hash CHAR(64) NOT NULL DEFAULT '',
  result JSON NULL,
  PRIMARY KEY (id),
  KEY idx_scans_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS plans (
  id VARCHAR(64) NOT NULL,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  side VARCHAR(8) NOT NULL,
  horizon VARCHAR(16) NOT NULL,
  entry DECIMAL(30,12) NOT NULL,
  sl DECIMAL(30,12) NOT NULL,
  tp1 DECIMAL(30,12) NOT NULL,
  tp2 DECIMAL(30,12) NULL,
  qty DECIMAL(30,12) NOT NULL,
  risk_pct DECIMAL(10,6) NOT NULL,
  fee_r DECIMAL(10,6) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  payload JSON NULL,
  PRIMARY KEY (id),
  KEY idx_plans_symbol (env, symbol, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS orders (
  id VARCHAR(64) NOT NULL,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  plan_id VARCHAR(64) NULL,
  client_order_id VARCHAR(64) NOT NULL,
  side VARCHAR(8) NOT NULL,
  type VARCHAR(16) NOT NULL,
  qty DECIMAL(30,12) NOT NULL,
  price DECIMAL(30,12) NULL,
  status VARCHAR(16) NOT NULL,
  binance_order_id VARCHAR(64) NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  raw JSON NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_client (env, symbol, client_order_id),
  KEY idx_orders_symbol (env, symbol, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS fills (
  id VARCHAR(64) NOT NULL,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  order_id VARCHAR(64) NOT NULL,
  trade_id VARCHAR(64) NULL,
  price DECIMAL(30,12) NOT NULL,
  qty DECIMAL(30,12) NOT NULL,
  fee DECIMAL(30,12) NOT NULL DEFAULT 0,
  fee_asset VARCHAR(16) NOT NULL DEFAULT 'USDT',
  realized_pnl DECIMAL(30,12) NOT NULL DEFAULT 0,
  ts BIGINT NOT NULL,
  raw JSON NULL,
  PRIMARY KEY (id),
  KEY idx_fills_symbol (env, symbol, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS positions (
  id VARCHAR(64) NOT NULL,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  side VARCHAR(8) NOT NULL,
  qty DECIMAL(30,12) NOT NULL,
  entry DECIMAL(30,12) NOT NULL,
  mark DECIMAL(30,12) NOT NULL DEFAULT 0,
  upnl DECIMAL(30,12) NOT NULL DEFAULT 0,
  leverage INT NOT NULL DEFAULT 5,
  margin_type VARCHAR(16) NOT NULL DEFAULT 'isolated',
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (id),
  KEY idx_positions_symbol (env, symbol)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS algos (
  id VARCHAR(64) NOT NULL,
  env VARCHAR(8) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  algo_id VARCHAR(64) NOT NULL,
  type VARCHAR(32) NOT NULL,
  trigger_price DECIMAL(30,12) NOT NULL,
  qty DECIMAL(30,12) NOT NULL DEFAULT 0,
  close_position TINYINT NOT NULL DEFAULT 0,
  reduce_only TINYINT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (id),
  KEY idx_algos_symbol (env, symbol, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS alerts (
  id BIGINT NOT NULL AUTO_INCREMENT,
  env VARCHAR(8) NOT NULL,
  ts BIGINT NOT NULL,
  severity VARCHAR(16) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  symbol VARCHAR(32) NULL,
  message VARCHAR(512) NOT NULL,
  payload JSON NULL,
  ack_at BIGINT NULL,
  PRIMARY KEY (id),
  KEY idx_alerts_ts (ts),
  KEY idx_alerts_ack (ack_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS journal (
  id BIGINT NOT NULL AUTO_INCREMENT,
  ts BIGINT NOT NULL,
  env VARCHAR(8) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  ref_id VARCHAR(64) NULL,
  payload JSON NULL,
  PRIMARY KEY (id),
  KEY idx_journal_kind (kind, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS calibrations (
  id BIGINT NOT NULL AUTO_INCREMENT,
  ts BIGINT NOT NULL,
  class VARCHAR(16) NOT NULL,
  playbook VARCHAR(32) NOT NULL,
  horizon VARCHAR(16) NOT NULL,
  n INT NOT NULL,
  metrics JSON NULL,
  rule_version VARCHAR(32) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_cal_cell (class, playbook, horizon, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS audit (
  id BIGINT NOT NULL AUTO_INCREMENT,
  ts BIGINT NOT NULL,
  event VARCHAR(64) NOT NULL,
  payload JSON NULL,
  PRIMARY KEY (id),
  KEY idx_audit_event (event, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS news_items (
  id VARCHAR(64) NOT NULL,
  ts BIGINT NOT NULL,
  source VARCHAR(64) NOT NULL,
  title VARCHAR(512) NOT NULL,
  url VARCHAR(1024) NULL,
  payload JSON NULL,
  PRIMARY KEY (id),
  KEY idx_news_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
