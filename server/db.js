'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

// Backup einspielen: liegt ein geprüftes restore-pending.db bereit, wird es vor dem Öffnen
// eingesetzt. Der alte Stand bleibt als tombola-vor-restore-<Zeit>.db liegen.
const dbFile = path.join(config.dataDir, 'tombola.db');
const pending = path.join(config.dataDir, 'restore-pending.db');
if (fs.existsSync(pending)) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  if (fs.existsSync(dbFile)) fs.renameSync(dbFile, path.join(config.dataDir, `tombola-vor-restore-${stamp}.db`));
  for (const ext of ['-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true });
  fs.renameSync(pending, dbFile);
  console.log(`[db] Backup eingespielt, alter Stand: tombola-vor-restore-${stamp}.db`);
}

const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 3000');

db.exec(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));

// --- Seed defaults (nur bei leerer DB) ---------------------------------------
const seed = db.transaction(() => {
  if (db.prepare('SELECT COUNT(*) n FROM colors').get().n === 0) {
    const ins = db.prepare('INSERT INTO colors (name, hex, sort_order) VALUES (?,?,?)');
    [['Rot', '#E5383B'], ['Blau', '#2F6FED'], ['Grün', '#2BA84A'], ['Gelb', '#F5C518']]
      .forEach(([n, h], i) => ins.run(n, h, i));
  }
  if (db.prepare('SELECT COUNT(*) n FROM categories').get().n === 0) {
    const ins = db.prepare('INSERT INTO categories (name, rank, show_on_display) VALUES (?,?,?)');
    ins.run('Hauptpreis', 0, 1);
    ins.run('Mittelpreis', 1, 0);
    ins.run('Kleinpreis', 2, 0);
  }
  const defaults = {
    event_name: 'Schul-Tombola',
    consolation_enabled: '1',
    consolation_threshold: '5',
  };
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?,?)');
  for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
});
seed();
require('./migrations').migrate(db, config.dataDir);

const getSetting = (key, fallback = null) =>
  db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback;

const setSetting = (key, value) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));

// Wer handelt gerade? (pro Request gesetzt, siehe index.js) – für lückenlose Dokumentation
const { AsyncLocalStorage } = require('node:async_hooks');
const requestContext = new AsyncLocalStorage();
const currentActor = () => requestContext.getStore()?.actor || null;
// Text für Audit-Einträge: "<Rolle/Ort> · <Person>"
const withActor = (text) => { const a = currentActor(); return a ? `${text} · ${a}` : text; };

const log = (type, { role = null, ticketId = null, prizeId = null, details = null, station = null } = {}) =>
  db.prepare('INSERT INTO event_log (type, role, ticket_id, prize_id, details, station, actor) VALUES (?,?,?,?,?,?,?)')
    .run(type, role, ticketId, prizeId, details ? JSON.stringify(details) : null, station, currentActor());

const now = () => new Date().toISOString();

module.exports = { db, getSetting, setSetting, log, now, requestContext, currentActor, withActor };
