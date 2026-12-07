-- Schul-Tombola · SQLite schema (Basis, Version 0)
-- Idempotent: wird bei jedem Start ausgeführt (CREATE ... IF NOT EXISTS).
-- Spätere Erweiterungen (Kassen, Vier-Augen-Check, Preis-Tag, audit_logs, Endspurt)
-- kommen als versionierte Migrationen aus server/migrations.js (PRAGMA user_version).

PRAGMA foreign_keys = ON;

-- Los-Farben (frei konfigurierbar)
CREATE TABLE IF NOT EXISTS colors (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  hex         TEXT    NOT NULL CHECK (hex GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Preis-Kategorien (Hauptpreis, Mittelpreis, Kleinpreis, ...)
CREATE TABLE IF NOT EXISTS categories (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  rank             INTEGER NOT NULL DEFAULT 0,           -- 0 = wertvollste Kategorie
  show_on_display  INTEGER NOT NULL DEFAULT 0 CHECK (show_on_display IN (0,1))  -- auf Beamer zeigen + Animation
);

-- Preise. quantity > 1 = mehrere identische Exemplare (z. B. 30x Kinogutschein)
CREATE TABLE IF NOT EXISTS prizes (
  id            INTEGER PRIMARY KEY,
  title         TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  category_id   INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  quantity      INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  location      TEXT    NOT NULL DEFAULT '',             -- Lagerplatz: "Kiste 2", "Tisch hinten rechts"
  image         TEXT,                                    -- Dateiname in uploads/
  sponsor_name  TEXT    NOT NULL DEFAULT '',
  sponsor_logo  TEXT,                                    -- Dateiname in uploads/
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Lose. Ein Los = Farbe + Nummer.
-- status:  open   = noch nicht am Stand vorgezeigt
--          won    = Gewinn, Preis noch nicht abgeholt
--          issued = Preis ausgegeben
--          blank  = Niete
CREATE TABLE IF NOT EXISTS tickets (
  id           INTEGER PRIMARY KEY,
  color_id     INTEGER NOT NULL REFERENCES colors(id) ON DELETE CASCADE,
  number       INTEGER NOT NULL CHECK (number >= 0),
  status       TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','issued','blank')),
  prize_id     INTEGER REFERENCES prizes(id) ON DELETE SET NULL,
  assign_mode  TEXT    CHECK (assign_mode IN ('fixed','random')),  -- wie der Preis zugewiesen wurde
  redeemed_at  TEXT,                                     -- Zeitpunkt der Einlösung am Stand
  issued_at    TEXT,                                     -- Zeitpunkt der Preisausgabe
  UNIQUE (color_id, number),
  CHECK ((prize_id IS NULL) = (assign_mode IS NULL)),
  CHECK (status = 'open' OR redeemed_at IS NOT NULL),
  CHECK (status <> 'issued' OR issued_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_prize  ON tickets(prize_id);

-- Ereignis-Protokoll (Einlösungen, Ausgaben, Admin-Aktionen)
CREATE TABLE IF NOT EXISTS event_log (
  id          INTEGER PRIMARY KEY,
  ts          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  type        TEXT    NOT NULL,      -- redeem_win | redeem_blank | redeem_repeat | issue | undo | admin_*
  role        TEXT,                  -- admin | stand
  ticket_id   INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  prize_id    INTEGER REFERENCES prizes(id)  ON DELETE SET NULL,
  details     TEXT                   -- JSON
);

CREATE INDEX IF NOT EXISTS idx_log_ts   ON event_log(ts);
CREATE INDEX IF NOT EXISTS idx_log_type ON event_log(type);

-- Key/Value-Einstellungen (PIN-Hashes, Event-Name, Trostpreis-Schwelle, ...)
CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
