-- D1 建表（epd-dashboard-db）
-- 执行：wrangler d1 execute epd-dashboard-db --file=schema.sql（云端/有 wrangler 的环境）

CREATE TABLE IF NOT EXISTS devices (
  alias         TEXT PRIMARY KEY,              -- 别名，URL 安全：[a-z0-9_-]{1,32}
  name          TEXT NOT NULL,                 -- 显示名
  adv_name      TEXT,                          -- 广播名 NRF_EPD_XXXX（浏览器可得）
  mac           TEXT,                          -- 完整 MAC（esp32c3 扫描补充，可空）
  model_id      INTEGER NOT NULL DEFAULT 16,   -- 0x10 = 648×480 三色；0x11 = 648×480 黑白
  width         INTEGER NOT NULL DEFAULT 648,
  height        INTEGER NOT NULL DEFAULT 480,
  color         INTEGER NOT NULL DEFAULT 2,    -- 2 = 三色
  template      TEXT NOT NULL DEFAULT 'weather',
  location_name TEXT,
  location_lon  REAL,
  location_lat  REAL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_adv ON devices(adv_name) WHERE adv_name IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_devices_enabled ON devices(enabled, sort_order, alias);
