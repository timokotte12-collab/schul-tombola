'use strict';
// Team-Konten: jede Person meldet sich mit Kürzel + 4-stelliger PIN an.
// PIN liegt als scrypt-Hash (Anmeldung) und AES-GCM-verschlüsselt (nur für Ausdruck im Admin) vor.
const crypto = require('node:crypto');
const { db, getSetting } = require('./db');
const { AppError } = require('./tombola');

const key = () => crypto.createHash('sha256').update(`${getSetting('session_secret')}|helper-pin`).digest();

function encrypt(pin) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(pin), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
function decrypt(s) {
  try {
    const [iv, tag, enc] = String(s).split('.').map((x) => Buffer.from(x, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv); d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch { return null; }
}

const hashPin = (pin) => {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(String(pin), salt, 32).toString('hex')}`;
};
const verify = (pin, stored) => {
  const [s, h] = String(stored).split(':');
  const x = crypto.scryptSync(String(pin), Buffer.from(s, 'hex'), 32);
  return crypto.timingSafeEqual(x, Buffer.from(h, 'hex'));
};

// Leicht merkbare PIN: keine 4 gleichen Ziffern, keine einfache Reihe, nicht doppelt im Team
const WEAK = /^(\d)\1{3}$|^(0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210)$/;
function newPin(taken) {
  for (;;) {
    const p = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    if (!WEAK.test(p) && !taken.has(p)) return p;
  }
}

const norm = (s) => String(s ?? '').normalize('NFC').trim();
const toInitials = (name) => norm(name).replace(/[^A-Za-zÄÖÜäöüß]/g, '').slice(0, 3).toUpperCase().replace('ß', 'SS');

// Eindeutiges Kürzel: erste 3 Buchstaben, bei Kollision 1. Buchstabe + spätere Buchstaben, sonst Ziffer anhängen
function uniqueInitials(name, used) {
  const letters = norm(name).replace(/[^A-Za-zÄÖÜäöü]/g, '').toUpperCase();
  const cands = [toInitials(name)];
  for (let i = 1; i < letters.length; i++) for (let j = i + 1; j < letters.length; j++) cands.push(letters[0] + letters[i] + letters[j]);
  for (const c of cands) if (c.length >= 2 && !used.has(c)) return c;
  for (let n = 2; ; n++) if (!used.has(`${cands[0].slice(0, 2)}${n}`)) return `${cands[0].slice(0, 2)}${n}`;
}

const pub = (h, withPin = false) => ({
  id: h.id, name: h.name, initials: h.initials, is_admin: !!h.is_admin, active: !!h.active, created_at: h.created_at, last_login: h.last_login,
  ...(withPin ? { pin: decrypt(h.pin_enc) } : {}),
});

const list = (withPin = false) => db.prepare('SELECT * FROM helpers ORDER BY name COLLATE NOCASE').all().map((h) => pub(h, withPin));
const get = (id) => db.prepare('SELECT * FROM helpers WHERE id = ?').get(id);
const byInitials = (ini) => db.prepare('SELECT * FROM helpers WHERE initials = ? COLLATE NOCASE').get(norm(ini));

// Mehrere Personen auf einmal: eine pro Zeile oder durch Komma getrennt.
// Optional "Name;Kürzel;PIN" um feste Werte zu übernehmen.
function createMany(text) {
  const entries = String(text || '').split(/[\n,]+/).map((l) => l.split(';').map(norm)).filter(([n]) => n);
  if (!entries.length) throw new AppError('Bitte mindestens einen Namen angeben');
  if (entries.length > 100) throw new AppError('Höchstens 100 Personen auf einmal');
  return db.transaction(() => {
    const used = new Set(db.prepare('SELECT initials FROM helpers').all().map((h) => h.initials.toUpperCase()));
    const pins = new Set(list(true).map((h) => h.pin).filter(Boolean));
    const created = [];
    for (const [name, ini, pin] of entries) {
      if (name.length > 40) throw new AppError(`Name zu lang: ${name}`);
      let initials = ini ? ini.toUpperCase() : uniqueInitials(name, used);
      if (!/^[A-ZÄÖÜ0-9]{2,5}$/.test(initials)) throw new AppError(`Kürzel ungültig (2–5 Buchstaben/Ziffern): ${initials}`);
      if (used.has(initials)) throw new AppError(`Kürzel ${initials} ist schon vergeben`);
      if (pin && !/^\d{4}$/.test(pin)) throw new AppError(`PIN für ${name} muss 4 Ziffern haben`);
      const p = pin || newPin(pins);
      used.add(initials); pins.add(p);
      const id = db.prepare('INSERT INTO helpers (name, initials, pin_hash, pin_enc) VALUES (?,?,?,?)').run(name, initials, hashPin(p), encrypt(p)).lastInsertRowid;
      created.push({ id, name, initials, pin: p });
    }
    return created;
  })();
}

function update(id, b) {
  const h = get(id); if (!h) throw new AppError('Person nicht gefunden', 404);
  const name = b.name !== undefined ? norm(b.name).slice(0, 40) : h.name;
  if (!name) throw new AppError('Name fehlt');
  let initials = h.initials;
  if (b.initials !== undefined && norm(b.initials).toUpperCase() !== h.initials.toUpperCase()) {
    initials = norm(b.initials).toUpperCase();
    if (!/^[A-ZÄÖÜ0-9]{2,5}$/.test(initials)) throw new AppError('Kürzel: 2–5 Buchstaben/Ziffern');
    if (byInitials(initials)) throw new AppError(`Kürzel ${initials} ist schon vergeben`);
  }
  const active = b.active === undefined ? h.active : (b.active ? 1 : 0);
  const isAdmin = b.is_admin === undefined ? h.is_admin : (b.is_admin ? 1 : 0);
  db.prepare('UPDATE helpers SET name=?, initials=?, active=?, is_admin=? WHERE id=?').run(name, initials, active, isAdmin, id);
  return pub(get(id));
}

// Neue PIN vergeben -> alte Anmeldungen dieser Person werden ungültig (Token prüft Hash-Präfix)
function resetPin(id, pin) {
  const h = get(id); if (!h) throw new AppError('Person nicht gefunden', 404);
  if (pin && !/^\d{4}$/.test(pin)) throw new AppError('PIN muss 4 Ziffern haben');
  const p = pin || newPin(new Set(list(true).map((x) => x.pin).filter(Boolean)));
  db.prepare('UPDATE helpers SET pin_hash=?, pin_enc=? WHERE id=?').run(hashPin(p), encrypt(p), id);
  return { ...pub(get(id)), pin: p };
}

const remove = (id) => db.prepare('DELETE FROM helpers WHERE id = ?').run(id);

// Anmeldung: liefert die Person oder null
function authenticate(initials, pin) {
  const h = byInitials(initials);
  if (!h || !h.active || !verify(pin, h.pin_hash)) return null;
  db.prepare('UPDATE helpers SET last_login = ? WHERE id = ?').run(new Date().toISOString(), h.id);
  return h;
}

// Was hat wer gemacht? (für Admin-Übersicht)
function activity() {
  const ev = db.prepare(`SELECT actor, SUM(type IN ('redeem_win','redeem_blank')) redeemed, SUM(type = 'issue') issued, SUM(type = 'undo') undos, MAX(ts) last
    FROM event_log WHERE actor IS NOT NULL GROUP BY actor`).all();
  const sales = db.prepare('SELECT actor, COUNT(*) sales, SUM(amount_cents) amount_cents FROM sales_logs WHERE actor IS NOT NULL AND voided_at IS NULL GROUP BY actor').all();
  const m = new Map();
  for (const r of ev) m.set(r.actor, { ...r, sales: 0, amount_cents: 0 });
  for (const s of sales) m.set(s.actor, { redeemed: 0, issued: 0, undos: 0, last: null, ...m.get(s.actor), actor: s.actor, sales: s.sales, amount_cents: s.amount_cents });
  return [...m.values()];
}

module.exports = { list, get, createMany, update, resetPin, remove, authenticate, activity };
