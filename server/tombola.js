'use strict';
// Fachlogik: Lose, Preise, Einlösung, Verteilung, Statistik.
const crypto = require('node:crypto');
const { db, getSetting, log, now } = require('./db');
const events = require('./events');

class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const int = (v, name) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new AppError(`${name} muss eine ganze Zahl sein`);
  return n;
};

// ============================================================================
// Farben
// ============================================================================
function listColors() {
  return db.prepare(`
    SELECT c.*,
      COUNT(t.id) AS total,
      SUM(t.status = 'open')   AS open,
      SUM(t.status = 'won')    AS won,
      SUM(t.status = 'issued') AS issued,
      SUM(t.status = 'blank')  AS blank,
      MIN(t.number) AS min_number, MAX(t.number) AS max_number
    FROM colors c LEFT JOIN tickets t ON t.color_id = c.id
    GROUP BY c.id ORDER BY c.sort_order, c.id`).all()
    .map((c) => ({ ...c, open: c.open || 0, won: c.won || 0, issued: c.issued || 0, blank: c.blank || 0 }));
}

function validateColor({ name, hex }) {
  name = String(name || '').trim();
  hex = String(hex || '').trim();
  if (!name || name.length > 30) throw new AppError('Name fehlt oder ist zu lang (max. 30 Zeichen)');
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new AppError('Farbcode muss im Format #RRGGBB sein');
  return { name, hex: hex.toUpperCase() };
}

function createColor(input) {
  const { name, hex } = validateColor(input);
  const order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 n FROM colors').get().n;
  try {
    return db.prepare('INSERT INTO colors (name, hex, sort_order) VALUES (?,?,?)').run(name, hex, order).lastInsertRowid;
  } catch (e) {
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new AppError('Diese Farbe gibt es schon');
    throw e;
  }
}

function updateColor(id, input) {
  const { name, hex } = validateColor(input);
  const sort = input.sort_order != null ? int(input.sort_order, 'Reihenfolge') : null;
  try {
    const r = db.prepare('UPDATE colors SET name = ?, hex = ?, sort_order = COALESCE(?, sort_order) WHERE id = ?').run(name, hex, sort, id);
    if (!r.changes) throw new AppError('Farbe nicht gefunden', 404);
  } catch (e) {
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new AppError('Diese Farbe gibt es schon');
    throw e;
  }
}

function deleteColor(id) {
  const used = db.prepare("SELECT COUNT(*) n FROM tickets WHERE color_id = ? AND status <> 'open'").get(id).n;
  if (used) throw new AppError(`Von dieser Farbe wurden schon ${used} Lose eingelöst – Löschen nicht möglich.`, 409);
  db.prepare('DELETE FROM colors WHERE id = ?').run(id);
}

// ============================================================================
// Lose
// ============================================================================
const MAX_BULK = 20000;

function bulkGenerate({ colorIds, from, to }) {
  from = int(from, 'Von'); to = int(to, 'Bis');
  if (from < 0 || to < from) throw new AppError('Ungültiger Zahlenbereich');
  if (!Array.isArray(colorIds) || !colorIds.length) throw new AppError('Mindestens eine Farbe wählen');
  if ((to - from + 1) * colorIds.length > MAX_BULK) throw new AppError(`Maximal ${MAX_BULK} Lose pro Durchgang`);
  const ins = db.prepare('INSERT OR IGNORE INTO tickets (color_id, number) VALUES (?, ?)');
  const exists = db.prepare('SELECT 1 FROM colors WHERE id = ?');
  let created = 0;
  db.transaction(() => {
    for (const cid of colorIds.map((c) => int(c, 'Farbe'))) {
      if (!exists.get(cid)) throw new AppError('Farbe nicht gefunden', 404);
      for (let n = from; n <= to; n++) created += ins.run(cid, n).changes;
    }
  })();
  log('admin_bulk_generate', { role: 'admin', details: { colorIds, from, to, created } });
  return { created, skipped: (to - from + 1) * colorIds.length - created };
}

function deleteTicketRange({ colorId, from, to }) {
  colorId = int(colorId, 'Farbe'); from = int(from, 'Von'); to = int(to, 'Bis');
  const r = db.prepare("DELETE FROM tickets WHERE color_id = ? AND number BETWEEN ? AND ? AND status = 'open'").run(colorId, from, to);
  log('admin_delete_tickets', { role: 'admin', details: { colorId, from, to, deleted: r.changes } });
  return { deleted: r.changes };
}

const TICKET_SELECT = `
  SELECT t.id, t.number, t.status, t.prize_id, t.assign_mode, t.redeemed_at, t.issued_at,
         c.id AS color_id, c.name AS color_name, c.hex AS color_hex,
         p.title AS prize_title, p.description AS prize_description, p.location AS prize_location,
         p.image AS prize_image, p.sponsor_name, p.sponsor_logo,
         k.name AS category_name, k.rank AS category_rank, k.show_on_display
  FROM tickets t
  JOIN colors c ON c.id = t.color_id
  LEFT JOIN prizes p ON p.id = t.prize_id
  LEFT JOIN categories k ON k.id = p.category_id`;

const getTicket = (id) => db.prepare(`${TICKET_SELECT} WHERE t.id = ?`).get(id);
const findTicket = (colorId, number) => db.prepare(`${TICKET_SELECT} WHERE t.color_id = ? AND t.number = ?`).get(colorId, number);

function searchTickets({ colorId, number, status, assigned, page = 1, perPage = 100 }) {
  const where = []; const args = [];
  if (colorId) { where.push('t.color_id = ?'); args.push(int(colorId, 'Farbe')); }
  if (number !== undefined && number !== '') { where.push('t.number = ?'); args.push(int(number, 'Nummer')); }
  if (status) { where.push('t.status = ?'); args.push(String(status)); }
  if (assigned === '1') where.push('t.prize_id IS NOT NULL');
  if (assigned === '0') where.push('t.prize_id IS NULL');
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM tickets t ${w}`).get(...args).n;
  perPage = Math.min(500, Math.max(10, int(perPage, 'perPage')));
  page = Math.max(1, int(page, 'page'));
  const rows = db.prepare(`${TICKET_SELECT} ${w} ORDER BY c.sort_order, t.number LIMIT ? OFFSET ?`)
    .all(...args, perPage, (page - 1) * perPage);
  return { total, page, perPage, rows };
}

// ============================================================================
// Einlösung am Stand
// ============================================================================
function redeem({ colorId, number }, role) {
  colorId = int(colorId, 'Farbe'); number = int(number, 'Nummer');
  const result = db.transaction(() => {
    const t = findTicket(colorId, number);
    if (!t) {
      const color = db.prepare('SELECT id, name, hex FROM colors WHERE id = ?').get(colorId);
      return { result: 'not_found', color, number };
    }
    if (t.status !== 'open') {
      log('redeem_repeat', { role, ticketId: t.id, prizeId: t.prize_id });
      return { result: 'repeat', ticket: t };
    }
    const ts = now();
    if (t.prize_id) {
      db.prepare("UPDATE tickets SET status = 'won', redeemed_at = ? WHERE id = ?").run(ts, t.id);
      log('redeem_win', { role, ticketId: t.id, prizeId: t.prize_id });
      return { result: 'win', ticket: getTicket(t.id) };
    }
    db.prepare("UPDATE tickets SET status = 'blank', redeemed_at = ? WHERE id = ?").run(ts, t.id);
    log('redeem_blank', { role, ticketId: t.id });
    return { result: 'blank', ticket: getTicket(t.id) };
  })();

  if (result.result === 'win' && result.ticket.show_on_display) {
    events.send('main_win', publicWin(result.ticket));
  }
  if (['win', 'blank'].includes(result.result)) changed();
  return result;
}

function issue(ticketId, role) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status === 'issued') throw new AppError(`Preis wurde bereits ${fmtTime(t.issued_at)} ausgegeben`, 409);
  if (t.status !== 'won') throw new AppError('Dieses Los hat keinen offenen Gewinn', 409);
  db.prepare("UPDATE tickets SET status = 'issued', issued_at = ? WHERE id = ?").run(now(), t.id);
  log('issue', { role, ticketId: t.id, prizeId: t.prize_id });
  changed();
  return getTicket(t.id);
}

// Einlösung zurücknehmen (Fehleingabe am Stand)
function undo(ticketId, role) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status === 'open') throw new AppError('Los ist bereits offen', 409);
  db.prepare("UPDATE tickets SET status = 'open', redeemed_at = NULL, issued_at = NULL WHERE id = ?").run(t.id);
  log('undo', { role, ticketId: t.id, prizeId: t.prize_id, details: { previous: t.status } });
  changed();
  return getTicket(t.id);
}

function pendingPickups() {
  return db.prepare(`${TICKET_SELECT} WHERE t.status = 'won' ORDER BY t.redeemed_at`).all();
}

const fmtTime = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ || 'Europe/Berlin' }) + ' Uhr';

// ============================================================================
// Kategorien
// ============================================================================
const listCategories = () => db.prepare(`
  SELECT k.*, COUNT(p.id) AS prize_count FROM categories k
  LEFT JOIN prizes p ON p.category_id = k.id GROUP BY k.id ORDER BY k.rank, k.id`).all();

function saveCategory(id, { name, rank, show_on_display }) {
  name = String(name || '').trim();
  if (!name || name.length > 40) throw new AppError('Name fehlt oder ist zu lang');
  const r = int(rank ?? 0, 'Rang'); const s = show_on_display ? 1 : 0;
  try {
    if (id) db.prepare('UPDATE categories SET name = ?, rank = ?, show_on_display = ? WHERE id = ?').run(name, r, s, id);
    else return db.prepare('INSERT INTO categories (name, rank, show_on_display) VALUES (?,?,?)').run(name, r, s).lastInsertRowid;
  } catch (e) {
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new AppError('Kategorie existiert bereits');
    throw e;
  }
  changed();
}

function deleteCategory(id) {
  if (db.prepare('SELECT COUNT(*) n FROM prizes WHERE category_id = ?').get(id).n) throw new AppError('Kategorie enthält noch Preise', 409);
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
}

// ============================================================================
// Preise
// ============================================================================
function listPrizes() {
  const prizes = db.prepare(`
    SELECT p.*, k.name AS category_name, k.rank AS category_rank, k.show_on_display,
      COUNT(t.id) AS assigned,
      COALESCE(SUM(t.status IN ('won','issued')), 0) AS won,
      COALESCE(SUM(t.status = 'issued'), 0) AS issued
    FROM prizes p JOIN categories k ON k.id = p.category_id
    LEFT JOIN tickets t ON t.prize_id = p.id
    GROUP BY p.id ORDER BY k.rank, p.title COLLATE NOCASE`).all();
  const tickets = db.prepare(`
    SELECT t.id, t.prize_id, t.number, t.status, t.assign_mode, c.name AS color_name, c.hex AS color_hex
    FROM tickets t JOIN colors c ON c.id = t.color_id WHERE t.prize_id IS NOT NULL
    ORDER BY c.sort_order, t.number`).all();
  const byPrize = new Map();
  for (const t of tickets) (byPrize.get(t.prize_id) || byPrize.set(t.prize_id, []).get(t.prize_id)).push(t);
  return prizes.map((p) => ({ ...p, unassigned: p.quantity - p.assigned, tickets: byPrize.get(p.id) || [] }));
}

function validatePrize(input) {
  const title = String(input.title || '').trim();
  if (!title || title.length > 120) throw new AppError('Titel fehlt oder ist zu lang (max. 120 Zeichen)');
  const categoryId = int(input.category_id, 'Kategorie');
  if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(categoryId)) throw new AppError('Kategorie nicht gefunden');
  const quantity = int(input.quantity || 1, 'Anzahl');
  if (quantity < 1 || quantity > 10000) throw new AppError('Anzahl muss zwischen 1 und 10000 liegen');
  const clip = (v, n) => String(v || '').trim().slice(0, n);
  return {
    title, category_id: categoryId, quantity,
    description: clip(input.description, 1000),
    location: clip(input.location, 120),
    sponsor_name: clip(input.sponsor_name, 120),
  };
}

function createPrize(input, files) {
  const p = validatePrize(input);
  const id = db.prepare(`INSERT INTO prizes (title, description, category_id, quantity, location, sponsor_name, image, sponsor_logo)
    VALUES (@title, @description, @category_id, @quantity, @location, @sponsor_name, @image, @sponsor_logo)`)
    .run({ ...p, image: files.image || null, sponsor_logo: files.sponsor_logo || null }).lastInsertRowid;
  log('admin_prize_create', { role: 'admin', prizeId: id, details: { title: p.title } });
  changed();
  return id;
}

// Liefert die Dateinamen zurück, die nach dem Update gelöscht werden können
function updatePrize(id, input, files) {
  const old = db.prepare('SELECT * FROM prizes WHERE id = ?').get(id);
  if (!old) throw new AppError('Preis nicht gefunden', 404);
  const p = validatePrize(input);
  const assigned = db.prepare('SELECT COUNT(*) n FROM tickets WHERE prize_id = ?').get(id).n;
  if (p.quantity < assigned) throw new AppError(`Es sind bereits ${assigned} Lose zugewiesen – Anzahl kann nicht kleiner sein`, 409);
  const obsolete = [];
  const pick = (field, removeFlag) => {
    if (files[field]) { if (old[field]) obsolete.push(old[field]); return files[field]; }
    if (removeFlag === '1' || removeFlag === true) { if (old[field]) obsolete.push(old[field]); return null; }
    return old[field];
  };
  const image = pick('image', input.remove_image);
  const logo = pick('sponsor_logo', input.remove_sponsor_logo);
  db.prepare(`UPDATE prizes SET title=@title, description=@description, category_id=@category_id, quantity=@quantity,
    location=@location, sponsor_name=@sponsor_name, image=@image, sponsor_logo=@sponsor_logo,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=@id`)
    .run({ ...p, image, sponsor_logo: logo, id });
  changed();
  return obsolete;
}

function deletePrize(id) {
  const old = db.prepare('SELECT * FROM prizes WHERE id = ?').get(id);
  if (!old) throw new AppError('Preis nicht gefunden', 404);
  const won = db.prepare("SELECT COUNT(*) n FROM tickets WHERE prize_id = ? AND status IN ('won','issued')").get(id).n;
  if (won) throw new AppError('Preis wurde bereits gewonnen – Löschen nicht möglich', 409);
  db.transaction(() => {
    db.prepare('UPDATE tickets SET prize_id = NULL, assign_mode = NULL WHERE prize_id = ?').run(id);
    db.prepare('DELETE FROM prizes WHERE id = ?').run(id);
  })();
  log('admin_prize_delete', { role: 'admin', details: { title: old.title } });
  changed();
  return [old.image, old.sponsor_logo].filter(Boolean);
}

// ============================================================================
// Zuweisung
// ============================================================================
function assignFixed({ prizeId, colorId, number }) {
  prizeId = int(prizeId, 'Preis'); colorId = int(colorId, 'Farbe'); number = int(number, 'Nummer');
  db.transaction(() => {
    const prize = db.prepare('SELECT p.*, (SELECT COUNT(*) FROM tickets WHERE prize_id = p.id) assigned FROM prizes p WHERE id = ?').get(prizeId);
    if (!prize) throw new AppError('Preis nicht gefunden', 404);
    if (prize.assigned >= prize.quantity) throw new AppError('Alle Exemplare dieses Preises sind bereits zugewiesen', 409);
    const t = findTicket(colorId, number);
    if (!t) throw new AppError('Dieses Los existiert nicht – erst im Bulk-Generator anlegen', 404);
    if (t.status !== 'open') throw new AppError('Los wurde bereits eingelöst', 409);
    if (t.prize_id) throw new AppError(`Los hat bereits einen Preis: ${t.prize_title}`, 409);
    db.prepare("UPDATE tickets SET prize_id = ?, assign_mode = 'fixed' WHERE id = ?").run(prizeId, t.id);
    log('admin_assign_fixed', { role: 'admin', ticketId: t.id, prizeId });
  })();
  changed();
}

function unassign(ticketId) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status !== 'open') throw new AppError('Los wurde bereits eingelöst – Zuweisung bleibt bestehen', 409);
  db.prepare('UPDATE tickets SET prize_id = NULL, assign_mode = NULL WHERE id = ?').run(t.id);
  log('admin_unassign', { role: 'admin', ticketId: t.id, prizeId: t.prize_id });
  changed();
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Plan für die Zufallsverteilung (auch als Vorschau nutzbar)
function planRandom({ colorIds, blanksRemain }) {
  if (!Array.isArray(colorIds) || !colorIds.length) throw new AppError('Mindestens eine Farbe wählen');
  const ids = colorIds.map((c) => int(c, 'Farbe'));
  const blanks = Math.max(0, int(blanksRemain ?? 0, 'Nieten'));
  const pool = db.prepare(`SELECT id FROM tickets WHERE status = 'open' AND prize_id IS NULL
    AND color_id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => r.id);
  const units = [];
  for (const p of db.prepare(`SELECT p.id, p.quantity - (SELECT COUNT(*) FROM tickets t WHERE t.prize_id = p.id) AS free
      FROM prizes p JOIN categories k ON k.id = p.category_id ORDER BY k.rank, p.id`).all()) {
    for (let i = 0; i < p.free; i++) units.push(p.id);
  }
  const slots = Math.max(0, pool.length - blanks);
  const toAssign = Math.min(units.length, slots);
  return {
    pool: pool.length, units: units.length, slots, toAssign,
    blanksAfter: pool.length - toAssign,
    leftoverUnits: units.length - toAssign,
    _pool: pool, _units: units,
  };
}

function distributeRandom(input) {
  const plan = planRandom(input);
  if (!plan.toAssign) throw new AppError('Nichts zu verteilen: keine freien Preise oder keine freien Lose', 409);
  const tickets = shuffle(plan._pool).slice(0, plan.toAssign);
  // Bei Knappheit gewinnen höhere Kategorien (units sind nach Rang sortiert)
  const units = shuffle(plan._units.slice(0, plan.toAssign));
  const upd = db.prepare("UPDATE tickets SET prize_id = ?, assign_mode = 'random' WHERE id = ? AND prize_id IS NULL AND status = 'open'");
  db.transaction(() => { tickets.forEach((tid, i) => upd.run(units[i], tid)); })();
  const { _pool, _units, ...summary } = plan;
  log('admin_assign_random', { role: 'admin', details: { ...summary, colorIds: input.colorIds } });
  changed();
  return summary;
}

function resetRandom() {
  const r = db.prepare("UPDATE tickets SET prize_id = NULL, assign_mode = NULL WHERE assign_mode = 'random' AND status = 'open'").run();
  log('admin_reset_random', { role: 'admin', details: { cleared: r.changes } });
  changed();
  return { cleared: r.changes };
}

// ============================================================================
// Statistik & Display
// ============================================================================
function stats() {
  const t = db.prepare(`SELECT COUNT(*) total, SUM(status='open') open, SUM(status='won') won,
    SUM(status='issued') issued, SUM(status='blank') blank, SUM(prize_id IS NOT NULL) with_prize FROM tickets`).get();
  for (const k of Object.keys(t)) t[k] = t[k] || 0;
  const redeemed = t.won + t.issued + t.blank;
  const categories = db.prepare(`
    SELECT k.id, k.name, k.rank, k.show_on_display,
      COALESCE((SELECT SUM(quantity) FROM prizes WHERE category_id = k.id), 0) AS units,
      (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id) AS assigned,
      (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id AND t.status IN ('won','issued')) AS won,
      (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id AND t.status = 'issued') AS issued
    FROM categories k ORDER BY k.rank`).all()
    .map((c) => ({ ...c, remaining: c.units - c.won }));
  const units = categories.reduce((s, c) => s + c.units, 0);
  const hourly = db.prepare(`SELECT strftime('%H', ts, 'localtime') AS hour, COUNT(*) n FROM event_log
    WHERE type IN ('redeem_win','redeem_blank') AND ts >= datetime('now','-24 hours') GROUP BY hour ORDER BY hour`).all();
  const recent = db.prepare(`SELECT l.id, l.ts, l.type, l.role, c.name color_name, c.hex color_hex, t.number, p.title prize_title
    FROM event_log l LEFT JOIN tickets t ON t.id = l.ticket_id LEFT JOIN colors c ON c.id = t.color_id
    LEFT JOIN prizes p ON p.id = l.prize_id
    WHERE l.type IN ('redeem_win','redeem_blank','redeem_repeat','issue','undo') ORDER BY l.id DESC LIMIT 25`).all();
  return {
    tickets: { ...t, redeemed },
    blankRate: redeemed ? t.blank / redeemed : 0,
    plannedBlankRate: t.total ? (t.total - t.with_prize) / t.total : 0,
    prizeUnits: units,
    unassignedUnits: units - t.with_prize,
    categories, colors: listColors(), hourly, recent,
  };
}

function publicWin(t) {
  return {
    ticket: { color: t.color_name, hex: t.color_hex, number: t.number },
    prize: { title: t.prize_title, description: t.prize_description, image: t.prize_image, sponsor: t.sponsor_name, sponsorLogo: t.sponsor_logo, category: t.category_name },
    at: t.redeemed_at,
  };
}

function displayState() {
  const prizes = db.prepare(`
    SELECT p.id, p.title, p.description, p.image, p.sponsor_name, p.sponsor_logo, p.quantity, k.name AS category,
      COALESCE((SELECT COUNT(*) FROM tickets t WHERE t.prize_id = p.id AND t.status IN ('won','issued')), 0) AS won
    FROM prizes p JOIN categories k ON k.id = p.category_id
    WHERE k.show_on_display = 1 ORDER BY k.rank, p.title COLLATE NOCASE`).all()
    .map((p) => ({ ...p, remaining: p.quantity - p.won }));
  const s = db.prepare(`SELECT COUNT(*) total, SUM(status <> 'open') redeemed, SUM(status IN ('won','issued')) wins FROM tickets`).get();
  const lastWins = db.prepare(`${TICKET_SELECT} WHERE t.status IN ('won','issued') AND k.show_on_display = 1 ORDER BY t.redeemed_at DESC LIMIT 6`).all().map(publicWin);
  const sponsors = db.prepare("SELECT DISTINCT sponsor_name AS name, sponsor_logo AS logo FROM prizes WHERE sponsor_name <> '' ORDER BY sponsor_name COLLATE NOCASE").all();
  return {
    eventName: getSetting('event_name', 'Tombola'),
    prizes, lastWins, sponsors,
    totals: { total: s.total || 0, redeemed: s.redeemed || 0, wins: s.wins || 0 },
  };
}

// Änderungen gebündelt an alle Clients melden (max. 2×/s)
let pending = null;
function changed() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    events.send('display_state', displayState(), 'public');
    events.send('stats', stats(), 'staff');
  }, 400);
}

// ============================================================================
// Wartung
// ============================================================================
function resetRedemptions() {
  const r = db.prepare("UPDATE tickets SET status = 'open', redeemed_at = NULL, issued_at = NULL WHERE status <> 'open'").run();
  log('admin_reset_redemptions', { role: 'admin', details: { reset: r.changes } });
  changed();
  return { reset: r.changes };
}

function wipeAll() {
  const files = db.prepare('SELECT image, sponsor_logo FROM prizes').all().flatMap((p) => [p.image, p.sponsor_logo]).filter(Boolean);
  db.transaction(() => {
    db.prepare('DELETE FROM tickets').run();
    db.prepare('DELETE FROM prizes').run();
    db.prepare('DELETE FROM event_log').run();
  })();
  log('admin_wipe', { role: 'admin' });
  changed();
  return files;
}

module.exports = {
  AppError, listColors, createColor, updateColor, deleteColor,
  bulkGenerate, deleteTicketRange, searchTickets, getTicket,
  redeem, issue, undo, pendingPickups,
  listCategories, saveCategory, deleteCategory,
  listPrizes, createPrize, updatePrize, deletePrize,
  assignFixed, unassign, planRandom, distributeRandom, resetRandom,
  stats, displayState, publicWin, changed, resetRedemptions, wipeAll,
};
