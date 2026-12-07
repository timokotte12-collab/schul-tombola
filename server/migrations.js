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
