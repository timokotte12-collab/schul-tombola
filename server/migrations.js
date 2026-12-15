'use strict';
// Versionierte DB-Migrationen (PRAGMA user_version).
// Jede Migration läuft genau einmal, in einer Transaktion, und ändert nur Struktur
// bzw. ergänzt Daten – vorhandene Lose, Preise und Farben bleiben unangetastet.
// Vor einer Migration wird automatisch eine Sicherung der DB angelegt.
const path = require('node:path');

const MIGRATIONS = [
  {
    version: 1,
    name: 'Kassen, Vier-Augen-Check, Preis-Tag, Preis-Tausch, Endspurt',
    up(db) {
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      const add = (table, col, def) => { if (!cols(table).includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };

      // Preise: Etikett/Preis-Tag + Zähler für fehlende (physisch unauffindbare) Exemplare
      add('prizes', 'tag', "TEXT NOT NULL DEFAULT ''");
      add('prizes', 'missing_count', 'INTEGER NOT NULL DEFAULT 0');

      // Kategorien: Vier-Augen-Check nötig? (Hauptpreis standardmäßig ja)
      add('categories', 'requires_check', 'INTEGER NOT NULL DEFAULT 0');
      db.exec("UPDATE categories SET requires_check = 1 WHERE show_on_display = 1 OR name = 'Hauptpreis' COLLATE NOCASE");

      // Lose: an welcher Kasse eingelöst/ausgegeben, Freigabe durch Standleitung
      add('tickets', 'redeemed_station', 'INTEGER');
      add('tickets', 'issued_station', 'INTEGER');
      add('tickets', 'approved_at', 'TEXT');
      add('tickets', 'approved_by', 'TEXT');

      // Protokoll: Kasse
      add('event_log', 'station', 'INTEGER');

      // Audit-Log für Preis-Tausch und Fehlbestände
      db.exec(`CREATE TABLE IF NOT EXISTS audit_logs (
        id            INTEGER PRIMARY KEY,
        ts            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        action        TEXT NOT NULL,          -- swap | missing_found
        station       INTEGER,
        ticket_id     INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
        ticket_label  TEXT,                   -- "Grün 77" (bleibt lesbar, auch wenn Los gelöscht wird)
        old_prize_id  INTEGER REFERENCES prizes(id) ON DELETE SET NULL,
        old_title     TEXT,
        new_prize_id  INTEGER REFERENCES prizes(id) ON DELETE SET NULL,
        new_title     TEXT,
        actor         TEXT,
        note          TEXT
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts)');

      // Endspurt-Modus
      const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?,?)');
      ins.run('rush_enabled', '0');
      ins.run('rush_text', 'ENDSPURT! Jetzt noch die letzten Lose sichern – noch {hauptpreise} Hauptpreise im Topf!');
    },
  },
  {
    version: 2,
    name: 'Geräte-Monitor, Verkaufs-Kasse, Glücksrad',
    up(db) {
      // Geräte-Telemetrie (Heartbeat alle 15 s)
      db.exec(`CREATE TABLE IF NOT EXISTS devices (
        id           TEXT PRIMARY KEY,               -- zufällige Geräte-ID aus localStorage
        name         TEXT NOT NULL DEFAULT '',
        mode         TEXT NOT NULL DEFAULT 'ausgabe', -- ausgabe | verkauf | admin | display
        station      INTEGER,
        battery      REAL,                           -- 0..1, NULL = Browser liefert nichts
        charging     INTEGER,
        last_seen    TEXT NOT NULL,
        last_action  TEXT,
        user_agent   TEXT
      )`);

      // Verkaufs-Kasse
      db.exec(`CREATE TABLE IF NOT EXISTS sales_logs (
        id            INTEGER PRIMARY KEY,
        ts            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        device_id     TEXT,
        device_name   TEXT,
        tickets       INTEGER NOT NULL CHECK (tickets > 0),
        amount_cents  INTEGER NOT NULL CHECK (amount_cents >= 0),
        given_cents   INTEGER,
        change_cents  INTEGER,
        items         TEXT,                          -- JSON [{count, price_cents, qty}]
        voided_at     TEXT
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_device ON sales_logs(device_id)');

      // Glücksrad
      db.exec(`CREATE TABLE IF NOT EXISTS wheel_segments (
        id          INTEGER PRIMARY KEY,
        label       TEXT NOT NULL,
        weight      INTEGER NOT NULL DEFAULT 1 CHECK (weight >= 0),
        stock       INTEGER,                         -- NULL = unbegrenzt
        color       TEXT NOT NULL DEFAULT '#FFC531',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS wheel_spins (
        id          INTEGER PRIMARY KEY,
        ts          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        station     INTEGER,
        device_name TEXT,
        segment_id  INTEGER REFERENCES wheel_segments(id) ON DELETE SET NULL,
        label       TEXT NOT NULL
      )`);
      if (!db.prepare('SELECT COUNT(*) n FROM wheel_segments').get().n) {
        const ins = db.prepare('INSERT INTO wheel_segments (label, weight, stock, color, sort_order) VALUES (?,?,?,?,?)');
        [['Süßigkeit', 4, 100, '#FFC531'], ['Gratis-Los', 1, 30, '#2BA84A'], ['Getränkegutschein', 2, 40, '#2F6FED'], ['Leider nichts', 3, null, '#8C836F']]
          .forEach(([l, w, st, c], i) => ins.run(l, w, st, c, i));
      }

      const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?,?)');
      ins.run('wheel_blanks_per_spin', '10');
      ins.run('sale_packages', JSON.stringify([{ count: 1, price_cents: 100 }, { count: 6, price_cents: 500 }, { count: 15, price_cents: 1000 }]));
    },
  },
  {
    version: 3,
    name: 'Geräte: Grund für fehlenden Akkustand',
    up(db) {
      if (!db.prepare('PRAGMA table_info(devices)').all().some((c) => c.name === 'battery_note')) db.exec('ALTER TABLE devices ADD COLUMN battery_note TEXT');
    },
  },
  {
    version: 4,
    name: 'Team-Konten (Kürzel + PIN) und Protokoll pro Person',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS helpers (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        initials   TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pin_hash   TEXT NOT NULL,
        pin_enc    TEXT,
        is_admin   INTEGER NOT NULL DEFAULT 0,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_login TEXT
      )`);
      const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
      if (!has('event_log', 'actor')) db.exec('ALTER TABLE event_log ADD COLUMN actor TEXT');
      if (!has('sales_logs', 'actor')) db.exec('ALTER TABLE sales_logs ADD COLUMN actor TEXT');
    },
  },
  {
    version: 5,
    name: 'Wechselgeld-Kasse pro Verkaufsgerät',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS cash_drawers (
        device_id     TEXT PRIMARY KEY,
        device_name   TEXT,
        float_cents   INTEGER NOT NULL DEFAULT 0,   -- Wechselgeld-Startbestand
        counted_cents INTEGER,                      -- zuletzt gezählter Ist-Bestand
        counted_at    TEXT,
        counted_by    TEXT,
        updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`);
    },
  },
  {
    version: 6,
    name: 'Hauptpreise in der Turnhalle: Name und Klasse am Los',
    up(db) {
      const has = (c) => db.prepare('PRAGMA table_info(tickets)').all().some((x) => x.name === c);
      for (const c of ['winner_name', 'winner_class', 'revealed_at']) if (!has(c)) db.exec(`ALTER TABLE tickets ADD COLUMN ${c} TEXT`);
    },
  },
  {
    version: 7,
    name: 'Einwilligung zum Vorlesen des Namens',
    up(db) {
      if (!db.prepare('PRAGMA table_info(tickets)').all().some((x) => x.name === 'winner_consent')) {
        db.exec('ALTER TABLE tickets ADD COLUMN winner_consent INTEGER NOT NULL DEFAULT 0');
      }
    },
  },
];

function migrate(db, dataDir) {
  const current = db.pragma('user_version', { simple: true });
  const pending = MIGRATIONS.filter((m) => m.version > current);
  if (!pending.length) return;

  // Sicherung vor der Migration (nur wenn schon Daten existieren)
  const hasData = db.prepare('SELECT COUNT(*) n FROM tickets').get().n + db.prepare('SELECT COUNT(*) n FROM prizes').get().n > 0;
  if (hasData) {
    const file = path.join(dataDir, `pre-migration-v${current}-${Date.now()}.db`);
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    console.log(`[db] Sicherung vor Migration: ${file}`);
  }

  for (const m of pending) {
    db.transaction(() => {
      m.up(db);
      db.pragma(`user_version = ${m.version}`);
    })();
    console.log(`[db] Migration ${m.version} angewendet: ${m.name}`);
  }
}

module.exports = { migrate, LATEST: MIGRATIONS.at(-1).version };
