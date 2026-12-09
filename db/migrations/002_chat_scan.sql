-- 002_chat_scan.sql — scan details, chat, runtime settings
CREATE TABLE IF NOT EXISTS scan_items (
  id BIGINT NOT NULL AUTO_INCREMENT,
  scan_id VARCHAR(64) NOT NULL,
  symbol VARCHAR(32) NOT NULL,
  side VARCHAR(8) NULL,
  horizon VARCHAR(16) NULL,
  gates JSON NULL,
  pass_count INT NOT NULL DEFAULT 0,
  full_pass TINYINT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_scan_items_scan (scan_id, pass_count)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS chat_sessions (
  id VARCHAR(64) NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  meta JSON NULL,
  PRIMARY KEY (id),
  KEY idx_chat_sessions_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGINT NOT NULL AUTO_INCREMENT,
  session_id VARCHAR(64) NOT NULL,
  ts BIGINT NOT NULL,
  role VARCHAR(16) NOT NULL,
  content TEXT NOT NULL,
  meta JSON NULL,
  PRIMARY KEY (id),
  KEY idx_chat_messages_session (session_id, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS settings (
  `key` VARCHAR(64) NOT NULL,
  `value` JSON NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
