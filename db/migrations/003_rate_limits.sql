-- 003_rate_limits.sql — persist Binance IP bans so restarts do not probe during a ban
CREATE TABLE IF NOT EXISTS rate_limits (
  env VARCHAR(8) NOT NULL,
  name VARCHAR(32) NOT NULL,
  banned_until BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (env, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
