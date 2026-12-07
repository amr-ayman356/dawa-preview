-- D1 schema for the دليل الدوا worker: price reports queue + anonymous counters.
-- Apply with:  wrangler d1 execute dawa --file=schema.sql --remote

CREATE TABLE IF NOT EXISTS price_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  drug        INTEGER NOT NULL,            -- row index in drugs.json; the name is looked up from the data
  shown       REAL    NOT NULL DEFAULT 0,  -- price the app was showing
  price       REAL    NOT NULL,            -- price the user says is right
  pharmacy    TEXT    NOT NULL DEFAULT '', -- optional, free text, no names asked for
  ip_hash     TEXT    NOT NULL DEFAULT '', -- sha256(ip + salt), for abuse limits only
  created_at  TEXT    NOT NULL,            -- ISO 8601 UTC
  status      TEXT    NOT NULL DEFAULT 'new'  -- new | confirmed | rejected
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON price_reports(status, created_at);

-- Counters: one row per (day, event). No user ids, no cookies.
CREATE TABLE IF NOT EXISTS counters (
  day     TEXT NOT NULL,   -- YYYY-MM-DD UTC
  event   TEXT NOT NULL,   -- session | search | result_click | alt_click | share | fav | report
  n       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event)
);
