'use strict';
// Fachlogik: Lose, Preise, Einlösung, Verteilung, Statistik.
const crypto = require('node:crypto');
const { db, getSetting, setSetting, log, now, withActor } = require('./db');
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
         t.redeemed_station, t.issued_station, t.approved_at, t.approved_by,
         t.winner_name, t.winner_class, t.winner_consent, t.revealed_at,
         c.id AS color_id, c.name AS color_name, c.hex AS color_hex,
         p.title AS prize_title, p.description AS prize_description, p.location AS prize_location,
         p.image AS prize_image, p.sponsor_name, p.sponsor_logo, p.tag AS prize_tag, p.category_id,
         k.name AS category_name, k.rank AS category_rank, k.show_on_display, k.requires_check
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
// Hauptpreise in der Turnhalle: Am Stand erfährt niemand, WELCHER Hauptpreis es ist.
// Name + Klasse werden am Los gespeichert, verlesen wird später auf /forum (Admin).
// ============================================================================
const forumMode = () => getSetting('forum_mode', '1') === '1';
const isMain = (t) => Boolean(t?.prize_id && (t.requires_check || t.show_on_display));
const isSecret = (t) => forumMode() && isMain(t) && t.status !== 'issued' && !t.revealed_at;
// Gleiche Bedingung in SQL (t = tickets, k = categories)
const secretSql = () => (forumMode() ? "((k.requires_check = 1 OR k.show_on_display = 1) AND t.status = 'won' AND t.revealed_at IS NULL)" : '0');

// Für alles, was am Stand/Losraum ankommt: Preis unkenntlich machen
function mask(t) {
  if (!isSecret(t)) return t;
  return { ...t, secret: true, prize_id: null, prize_title: 'Hauptpreis', prize_description: '', prize_location: '', prize_image: null,
    sponsor_name: '', sponsor_logo: null, prize_tag: '' };
}

function setWinner(ticketId, { name, klass, consent } = {}, role, station = null) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (!isMain(t) || !['won', 'issued'].includes(t.status)) throw new AppError('Dieses Los hat keinen Hauptpreis gewonnen', 409);
  const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  name = clean(name); klass = clean(klass);
  if (name.length < 2 || name.length > 80) throw new AppError('Bitte Vor- und Nachnamen eintragen');
  if (!klass || klass.length > 40) throw new AppError('Bitte die Klasse eintragen (oder „Gast“)');
  db.prepare('UPDATE tickets SET winner_name = ?, winner_class = ?, winner_consent = ? WHERE id = ?').run(name, klass, consent ? 1 : 0, t.id);
  log('winner_saved', { role, station, ticketId: t.id });   // Name absichtlich nicht ins Protokoll
  changed();
  return getTicket(t.id);
}

function forumState() {
  const main = db.prepare(`${TICKET_SELECT} WHERE t.prize_id IS NOT NULL AND (k.requires_check = 1 OR k.show_on_display = 1)`).all();
  // Kleinste Tag-Nummer zuletzt: H-01 ist meist der größte Preis
  const order = (a, b) => (b.prize_tag || '').localeCompare(a.prize_tag || '', 'de', { numeric: true }) || (a.prize_title || '').localeCompare(b.prize_title || '', 'de');
  return {
    enabled: forumMode(),
    eventName: getSetting('event_name', 'Tombola'),
    winners: main.filter((t) => t.status !== 'open').sort(order),
    open: main.filter((t) => t.status === 'open').sort(order),
  };
}

function forumTicket(ticketId) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (!isMain(t) || t.status === 'open') throw new AppError('Dieses Los hat keinen gezogenen Hauptpreis', 409);
  return t;
}
// Verlesen: ab jetzt ist der Preis öffentlich. Mit beamer=true zusätzlich groß anzeigen (ohne Namen)
function forumReveal(ticketId, { revealed = true, beamer = false } = {}) {
  const t = forumTicket(ticketId);
  if (!revealed && t.status === 'issued') throw new AppError('Der Preis ist schon übergeben', 409);
  db.prepare('UPDATE tickets SET revealed_at = ? WHERE id = ?').run(revealed ? (t.revealed_at || now()) : null, t.id);
  if (revealed && beamer) events.send('main_win', { ...publicWin(getTicket(t.id)), reveal: true }, 'public');
  if (Boolean(t.revealed_at) !== Boolean(revealed)) log(revealed ? 'forum_reveal' : 'forum_hide', { role: 'admin', ticketId: t.id, prizeId: t.prize_id });
  changed();
  return forumState();
}
function forumHand(ticketId, handed) {
  const t = forumTicket(ticketId);
  if (handed && t.status === 'won') {
    db.prepare("UPDATE tickets SET revealed_at = COALESCE(revealed_at, ?), approved_at = COALESCE(approved_at, ?), approved_by = COALESCE(approved_by, 'Turnhalle') WHERE id = ?").run(now(), now(), t.id);
    issue(t.id, 'admin');
  } else if (!handed && t.status === 'issued') {
    db.prepare("UPDATE tickets SET status = 'won', issued_at = NULL, issued_station = NULL WHERE id = ?").run(t.id);
    log('forum_unhand', { role: 'admin', ticketId: t.id, prizeId: t.prize_id });
    changed();
  }
  return forumState();
}
function setForumMode(on) {
  setSetting('forum_mode', on ? '1' : '0');
  log('admin_forum_mode', { role: 'admin', details: { enabled: !!on } });
  changed();
  return forumState();
}
function clearWinners() {
  const r = db.prepare('UPDATE tickets SET winner_name = NULL, winner_class = NULL, winner_consent = 0 WHERE winner_name IS NOT NULL OR winner_class IS NOT NULL').run();
  log('winners_cleared', { role: 'admin', details: { count: r.changes } });
  return forumState();
}

// ============================================================================
// Einlösung am Stand
// ============================================================================
function redeem({ colorId, number }, role, station = null) {
  colorId = int(colorId, 'Farbe'); number = int(number, 'Nummer');
  const result = db.transaction(() => {
    const t = findTicket(colorId, number);
    if (!t) {
      const color = db.prepare('SELECT id, name, hex FROM colors WHERE id = ?').get(colorId);
      return { result: 'not_found', color, number };
    }
    if (t.status !== 'open') {
      log('redeem_repeat', { role, station, ticketId: t.id, prizeId: t.prize_id });
      return { result: 'repeat', ticket: t };
    }
    const ts = now();
    if (t.prize_id) {
      db.prepare("UPDATE tickets SET status = 'won', redeemed_at = ?, redeemed_station = ? WHERE id = ?").run(ts, station, t.id);
      log('redeem_win', { role, station, ticketId: t.id, prizeId: t.prize_id });
      return { result: 'win', ticket: getTicket(t.id) };
    }
    db.prepare("UPDATE tickets SET status = 'blank', redeemed_at = ?, redeemed_station = ? WHERE id = ?").run(ts, station, t.id);
    log('redeem_blank', { role, station, ticketId: t.id });
    return { result: 'blank', ticket: getTicket(t.id) };
  })();

  if (result.result === 'win' && result.ticket.show_on_display) {
    events.send('main_win', publicWin(result.ticket));
  }
  if (['win', 'blank'].includes(result.result)) changed();
  return result;
}

function issue(ticketId, role, station = null) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status === 'issued') throw new AppError(`Preis wurde bereits ${fmtTime(t.issued_at)} ausgegeben`, 409);
  if (t.status !== 'won') throw new AppError('Dieses Los hat keinen offenen Gewinn', 409);
  if (isSecret(t)) throw new AppError('Hauptpreise bleiben hier und werden in der Turnhalle übergeben', 409);
  // Vier-Augen-Check: Hauptpreise erst nach Freigabe durch die Standleitung
  if (t.requires_check && !t.approved_at) {
    const e = new AppError('HAUPTPREIS: erst von der Standleitung freigeben lassen', 423);
    e.code = 'NEEDS_APPROVAL'; throw e;
  }
  db.prepare("UPDATE tickets SET status = 'issued', issued_at = ?, issued_station = ? WHERE id = ?").run(now(), station, t.id);
  log('issue', { role, station, ticketId: t.id, prizeId: t.prize_id, details: t.approved_at ? { approved_by: t.approved_by, approved_at: t.approved_at } : null });
  changed();
  return getTicket(t.id);
}

// Vier-Augen-Check: Standleitung bestätigt per Admin-PIN (PIN wird in der Route geprüft)
function approve(ticketId, role, station = null) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status !== 'won') throw new AppError('Dieses Los hat keinen offenen Gewinn', 409);
  const by = `Standleitung (Admin-PIN)${station ? ` an Kasse ${station}` : ''}`;
  db.prepare('UPDATE tickets SET approved_at = ?, approved_by = ? WHERE id = ?').run(now(), by, t.id);
  log('approve', { role: 'supervisor', station, ticketId: t.id, prizeId: t.prize_id, details: { approved_by: by } });
  return getTicket(t.id);
}

// Einlösung zurücknehmen (Fehleingabe am Stand)
function undo(ticketId, role, station = null) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status === 'open') throw new AppError('Los ist bereits offen', 409);
  db.prepare(`UPDATE tickets SET status = 'open', redeemed_at = NULL, issued_at = NULL, redeemed_station = NULL,
    issued_station = NULL, approved_at = NULL, approved_by = NULL, winner_name = NULL, winner_class = NULL, winner_consent = 0, revealed_at = NULL WHERE id = ?`).run(t.id);
  log('undo', { role, station, ticketId: t.id, prizeId: t.prize_id, details: { previous: t.status } });
  db.prepare(`INSERT INTO audit_logs (action, station, ticket_id, ticket_label, old_prize_id, old_title, actor, note)
    VALUES ('undo', ?, ?, ?, ?, ?, ?, ?)`).run(station, t.id, `${t.color_name} ${t.number}`, t.prize_id, t.prize_title,
    withActor(role === 'admin' ? 'Admin' : `Ausgabe${station ? ` Kasse ${station}` : ''}`),
    `Buchung zurückgenommen (vorher: ${{ won: 'Gewinn', issued: 'ausgegeben', blank: 'Niete' }[t.status] || t.status}) – Los wieder offen`);
  changed();
  return getTicket(t.id);
}

// ============================================================================
// Preis tauschen (Notfall): Preis unauffindbar / falsch beklebt
// ============================================================================
const FREE_UNITS_SQL = `p.quantity - p.missing_count - (SELECT COUNT(*) FROM tickets x WHERE x.prize_id = p.id)`;

function swapOptions(ticketId, all = false) {
  const t = getTicket(int(ticketId, 'Los'));
  if (!t) throw new AppError('Los nicht gefunden', 404);
  if (t.status !== 'won') throw new AppError('Tauschen geht nur bei einem Gewinn, der noch nicht übergeben wurde', 409);
  if (isSecret(t)) throw new AppError('Dieser Hauptpreis ist bis zur Verlesung in der Turnhalle geheim', 409);
  const rows = db.prepare(`
    SELECT p.id, p.title, p.tag, p.location, p.image, p.sponsor_name, k.name AS category_name, k.rank,
      ${FREE_UNITS_SQL} AS free
    FROM prizes p JOIN categories k ON k.id = p.category_id
    WHERE p.id <> ? ${all ? '' : 'AND p.category_id = ?'}
    ORDER BY (p.category_id = ?) DESC, k.rank, p.title COLLATE NOCASE`)
    .all(...(all ? [t.prize_id, t.category_id] : [t.prize_id, t.category_id, t.category_id]))
    .filter((p) => p.free > 0);
  return { ticket: t, options: rows };
}

function swapPrize(ticketId, newPrizeId, station = null) {
  ticketId = int(ticketId, 'Los'); newPrizeId = int(newPrizeId, 'Ersatzpreis');
  const result = db.transaction(() => {
    const t = getTicket(ticketId);
    if (!t) throw new AppError('Los nicht gefunden', 404);
    if (t.status !== 'won') throw new AppError('Tauschen geht nur bei einem Gewinn, der noch nicht übergeben wurde', 409);
  if (isSecret(t)) throw new AppError('Dieser Hauptpreis ist bis zur Verlesung in der Turnhalle geheim', 409);
    if (t.prize_id === newPrizeId) throw new AppError('Das ist derselbe Preis');
    const np = db.prepare(`SELECT p.*, ${FREE_UNITS_SQL} AS free FROM prizes p WHERE p.id = ?`).get(newPrizeId);
    if (!np) throw new AppError('Ersatzpreis nicht gefunden', 404);
    if (np.free <= 0) throw new AppError('Von diesem Ersatzpreis ist kein freies Exemplar mehr da', 409);

    // alter Preis: ein Exemplar als "fehlend / zu prüfen" markieren
    db.prepare('UPDATE prizes SET missing_count = MIN(quantity, missing_count + 1) WHERE id = ?').run(t.prize_id);
    // Los umbuchen; der Tausch selbst war PIN-geschützt -> gilt als von der Standleitung freigegeben
    const by = `Standleitung (Preis-Tausch)${station ? ` an Kasse ${station}` : ''}`;
    db.prepare("UPDATE tickets SET prize_id = ?, assign_mode = 'fixed', approved_at = ?, approved_by = ? WHERE id = ?").run(newPrizeId, now(), by, t.id);
    db.prepare(`INSERT INTO audit_logs (action, station, ticket_id, ticket_label, old_prize_id, old_title, new_prize_id, new_title, actor, note)
      VALUES ('swap', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(station, t.id, `${t.color_name} ${t.number}`, t.prize_id, t.prize_title, np.id, np.title, withActor(by), 'Alter Preis als fehlend / zu prüfen markiert');
    log('swap', { role: 'supervisor', station, ticketId: t.id, prizeId: np.id,
      details: { from: t.prize_title, to: np.title, fromPrizeId: t.prize_id, fromMode: t.assign_mode } });
    return getTicket(t.id);
  })();
  changed();
  return result;
}

// Fehlendes Exemplar wiedergefunden (Admin)
function markFound(prizeId) {
  const p = db.prepare('SELECT * FROM prizes WHERE id = ?').get(int(prizeId, 'Preis'));
  if (!p) throw new AppError('Preis nicht gefunden', 404);
  if (p.missing_count <= 0) throw new AppError('Kein fehlendes Exemplar vermerkt', 409);
  db.prepare('UPDATE prizes SET missing_count = missing_count - 1 WHERE id = ?').run(p.id);
  db.prepare("INSERT INTO audit_logs (action, old_prize_id, old_title, actor, note) VALUES ('missing_found', ?, ?, ?, 'Fehlendes Exemplar wiedergefunden')").run(p.id, p.title, withActor('Admin'));
  changed();
}

const auditLog = () => db.prepare('SELECT * FROM audit_logs ORDER BY id DESC').all();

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

function saveCategory(id, { name, rank, show_on_display, requires_check }) {
  name = String(name || '').trim();
  if (!name || name.length > 40) throw new AppError('Name fehlt oder ist zu lang');
  const r = int(rank ?? 0, 'Rang'); const s = show_on_display ? 1 : 0; const c = requires_check ? 1 : 0;
  try {
    if (id) db.prepare('UPDATE categories SET name = ?, rank = ?, show_on_display = ?, requires_check = ? WHERE id = ?').run(name, r, s, c, id);
    else return db.prepare('INSERT INTO categories (name, rank, show_on_display, requires_check) VALUES (?,?,?,?)').run(name, r, s, c).lastInsertRowid;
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
  return prizes.map((p) => ({ ...p, unassigned: p.quantity - p.missing_count - p.assigned, tickets: byPrize.get(p.id) || [] }));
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
    tag: clip(input.tag, 40),
  };
}

function createPrize(input, files) {
  const p = validatePrize(input);
  const id = db.prepare(`INSERT INTO prizes (title, description, category_id, quantity, location, sponsor_name, tag, image, sponsor_logo)
    VALUES (@title, @description, @category_id, @quantity, @location, @sponsor_name, @tag, @image, @sponsor_logo)`)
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
  if (p.quantity < assigned + old.missing_count) throw new AppError(`Es sind bereits ${assigned} Lose zugewiesen${old.missing_count ? ` und ${old.missing_count} fehlend` : ''} – Anzahl kann nicht kleiner sein`, 409);
  const obsolete = [];
  const pick = (field, removeFlag) => {
    if (files[field]) { if (old[field]) obsolete.push(old[field]); return files[field]; }
    if (removeFlag === '1' || removeFlag === true) { if (old[field]) obsolete.push(old[field]); return null; }
    return old[field];
  };
  const image = pick('image', input.remove_image);
  const logo = pick('sponsor_logo', input.remove_sponsor_logo);
  db.prepare(`UPDATE prizes SET title=@title, description=@description, category_id=@category_id, quantity=@quantity,
    location=@location, sponsor_name=@sponsor_name, tag=@tag, image=@image, sponsor_logo=@sponsor_logo,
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
    if (prize.assigned >= prize.quantity - prize.missing_count) throw new AppError('Alle Exemplare dieses Preises sind bereits zugewiesen', 409);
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
  for (const p of db.prepare(`SELECT p.id, p.quantity - p.missing_count - (SELECT COUNT(*) FROM tickets t WHERE t.prize_id = p.id) AS free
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
    SELECT k.id, k.name, k.rank, k.show_on_display, k.requires_check,
      COALESCE((SELECT SUM(quantity) FROM prizes WHERE category_id = k.id), 0) AS units,
      COALESCE((SELECT SUM(missing_count) FROM prizes WHERE category_id = k.id), 0) AS missing,
      (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id) AS assigned,
      (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id AND t.status IN ('won','issued')) AS won,
      (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id AND t.status = 'issued') AS issued
    FROM categories k ORDER BY k.rank`).all()
    .map((c) => ({ ...c, remaining: Math.max(0, c.units - c.missing - c.won) }));
  const stations = db.prepare(`SELECT redeemed_station AS station, COUNT(*) redeemed,
      SUM(status IN ('won','issued')) wins, SUM(status = 'blank') blanks
    FROM tickets WHERE status <> 'open' GROUP BY redeemed_station ORDER BY redeemed_station`).all();
  const issuedBy = Object.fromEntries(db.prepare(`SELECT issued_station s, COUNT(*) n FROM tickets
    WHERE status = 'issued' GROUP BY issued_station`).all().map((r) => [r.s ?? 'null', r.n]));
  for (const s of stations) s.issued = issuedBy[s.station ?? 'null'] || 0;
  const units = categories.reduce((s, c) => s + c.units, 0);
  const hourly = db.prepare(`SELECT strftime('%H', ts, 'localtime') AS hour, COUNT(*) n FROM event_log
    WHERE type IN ('redeem_win','redeem_blank') AND ts >= datetime('now','-24 hours') GROUP BY hour ORDER BY hour`).all();
  const recent = db.prepare(`SELECT l.id, l.ts, l.type, l.role, c.name color_name, c.hex color_hex, t.number,
      CASE WHEN l.prize_id IS NOT NULL AND t.status <> 'issued' AND t.revealed_at IS NULL AND (k.requires_check = 1 OR k.show_on_display = 1) AND ${forumMode() ? 1 : 0} THEN 'Hauptpreis' ELSE p.title END prize_title
    FROM event_log l LEFT JOIN tickets t ON t.id = l.ticket_id LEFT JOIN colors c ON c.id = t.color_id
    LEFT JOIN prizes p ON p.id = l.prize_id LEFT JOIN categories k ON k.id = p.category_id
    WHERE l.type IN ('redeem_win','redeem_blank','redeem_repeat','issue','undo') ORDER BY l.id DESC LIMIT 25`).all();
  return {
    tickets: { ...t, redeemed },
    blankRate: redeemed ? t.blank / redeemed : 0,
    plannedBlankRate: t.total ? (t.total - t.with_prize) / t.total : 0,
    prizeUnits: units,
    unassignedUnits: units - t.with_prize,
    categories, colors: listColors(), hourly, recent, stations,
    missingTotal: categories.reduce((s, c) => s + c.missing, 0),
    rush: rushState(),
  };
}

// ============================================================================
// Endspurt-Modus
// ============================================================================
// Restbestand der zwei wertvollsten Kategorien (für Zähler + Banner-Platzhalter)
function topCounts() {
  const cats = db.prepare(`SELECT k.id, k.name, k.rank,
      COALESCE((SELECT SUM(quantity - missing_count) FROM prizes WHERE category_id = k.id), 0)
      - (SELECT COUNT(*) FROM tickets t JOIN prizes p ON p.id = t.prize_id WHERE p.category_id = k.id AND t.status IN ('won','issued')) AS remaining
    FROM categories k ORDER BY k.rank, k.id LIMIT 2`).all();
  return cats.map((c) => ({ name: c.name, remaining: Math.max(0, c.remaining) }));
}

function rushState() {
  const counts = topCounts();
  const text = getSetting('rush_text', '')
    .replace(/\{hauptpreise\}/gi, String(counts[0]?.remaining ?? 0))
    .replace(/\{mittelpreise\}/gi, String(counts[1]?.remaining ?? 0));
  return { enabled: getSetting('rush_enabled', '0') === '1', text, template: getSetting('rush_text', '') };
}

// Los-Pakete (Verkaufs-Kasse + Preistafel auf dem Beamer)
function getPackages() {
  try {
    const p = JSON.parse(getSetting('sale_packages', '[]'));
    return Array.isArray(p) ? p : [];
  } catch { return []; }
}

// Beamer-Steuerung (Admin): Zwischenseiten (Glücksrad, Preistafel) + sichtbare Bereiche
const BEAMER_DEFAULT = { promo: true, prices: true, every: 35, dur: 12, text: 'Wirf deine Nieten nicht weg! Sammeln, am Stand abgeben, drehen, gewinnen.', mode: 'normal', cdOn: false, cdAt: '', cdText: 'Hauptpreise in der Turnhalle in', show: { spot: true, counter: true, recent: true, strip: true, ticker: true } };
function beamerState() {
  let b = {}; try { b = JSON.parse(getSetting('beamer', '{}')) || {}; } catch { /* default */ }
  return { ...BEAMER_DEFAULT, ...b, show: { ...BEAMER_DEFAULT.show, ...(b.show || {}) } };
}
function setBeamer(body = {}) {
  const cur = beamerState();
  const num = (v, min, max, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d; };
  const next = {
    promo: body.promo !== undefined ? !!body.promo : cur.promo,
    prices: body.prices !== undefined ? !!body.prices : cur.prices,
    every: body.every !== undefined ? num(body.every, 15, 600, cur.every) : cur.every,
    dur: body.dur !== undefined ? num(body.dur, 4, 60, cur.dur) : cur.dur,
    text: body.text !== undefined ? String(body.text).trim().slice(0, 160) : cur.text,
    mode: ['normal', 'wheel', 'prices'].includes(body.mode) ? body.mode : cur.mode,
    cdOn: body.cdOn !== undefined ? !!body.cdOn : cur.cdOn,
    cdAt: body.cdAt !== undefined ? (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.cdAt)) ? String(body.cdAt) : '') : cur.cdAt,
    cdText: body.cdText !== undefined ? String(body.cdText).trim().slice(0, 80) : cur.cdText,
    show: Object.fromEntries(Object.keys(BEAMER_DEFAULT.show).map((k) => [k, body.show?.[k] !== undefined ? !!body.show[k] : cur.show[k]])),
  };
  if (next.cdOn && !next.cdAt) throw new AppError('Für den Countdown bitte eine Uhrzeit eintragen');
  setSetting('beamer', JSON.stringify(next));
  events.send('beamer', next, 'public');
  return next;
}
function beamerPromoNow(page) {
  if (page === 'prices' && !getPackages().length) throw new AppError('Es sind noch keine Los-Pakete angelegt');
  events.send('promo_now', { at: Date.now(), page: page === 'prices' ? 'prices' : 'wheel' }, 'public');
  return { ok: true };
}

// Durchsage: großer Text auf dem Beamer mit Gong, verschwindet nach ein paar Sekunden
function announce({ text, seconds } = {}) {
  text = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw new AppError('Bitte einen Text für die Durchsage eingeben');
  if (text.length > 120) throw new AppError('Durchsage ist zu lang (max. 120 Zeichen)');
  const secs = Math.min(60, Math.max(5, Math.round(Number(seconds) || 15)));
  events.send('announce', { text, seconds: secs, at: Date.now() }, 'public');
  log('admin_announce', { role: 'admin', details: { text } });
  return { ok: true };
}

// Gewinne, die seit FORGOT_MIN Minuten nicht abgeholt wurden (Beamer: „Bitte abholen“)
const FORGOT_MIN = 30;
function forgottenPickups() {
  const cutoff = new Date(Date.now() - FORGOT_MIN * 60e3).toISOString();
  return db.prepare(`${TICKET_SELECT} WHERE t.status = 'won' AND t.redeemed_at < ? ORDER BY t.redeemed_at LIMIT 20`).all(cutoff)
    .filter((t) => !isSecret(t)).map((t) => ({ color: t.color_name, hex: t.color_hex, number: t.number }));
}

function setRush({ enabled, text }) {
  if (text !== undefined) {
    const t = String(text).trim();
    if (t.length > 200) throw new AppError('Banner-Text ist zu lang (max. 200 Zeichen)');
    setSetting('rush_text', t);
  }
  if (enabled !== undefined) setSetting('rush_enabled', enabled ? '1' : '0');
  log('admin_rush', { role: 'admin', details: { enabled: !!enabled } });
  const state = rushState();
  events.send('rush', state, 'public');
  events.send('rush', state, 'staff');
  changed();
  return state;
}

function publicWin(t) {
  const secret = isSecret(t);
  t = mask(t);
  return {
    secret,
    ticket: { color: t.color_name, hex: t.color_hex, number: t.number },
    prize: { title: t.prize_title, description: t.prize_description, image: t.prize_image, sponsor: t.sponsor_name, sponsorLogo: t.sponsor_logo, category: t.category_name },
    at: t.redeemed_at,
  };
}

function displayState() {
  const prizes = db.prepare(`
    SELECT p.id, p.title, p.description, p.image, p.sponsor_name, p.sponsor_logo, p.quantity, p.missing_count, k.name AS category,
      COALESCE((SELECT COUNT(*) FROM tickets t WHERE t.prize_id = p.id AND t.status IN ('won','issued') AND NOT ${secretSql()}), 0) AS won
    FROM prizes p JOIN categories k ON k.id = p.category_id
    WHERE k.show_on_display = 1 ORDER BY k.rank, p.title COLLATE NOCASE`).all()
    .map((p) => ({ ...p, remaining: Math.max(0, p.quantity - p.missing_count - p.won) }));
  const s = db.prepare(`SELECT COUNT(*) total, SUM(status <> 'open') redeemed, SUM(status IN ('won','issued')) wins FROM tickets`).get();
  const lastWins = db.prepare(`${TICKET_SELECT} WHERE t.status IN ('won','issued') AND k.show_on_display = 1 ORDER BY t.redeemed_at DESC LIMIT 6`).all().map(publicWin);
  const sponsors = db.prepare("SELECT DISTINCT sponsor_name AS name, sponsor_logo AS logo FROM prizes WHERE sponsor_name <> '' ORDER BY sponsor_name COLLATE NOCASE").all();
  return {
    eventName: getSetting('event_name', 'Tombola'),
    prizes, lastWins, sponsors, forum: forumMode(),
    forgotten: forgottenPickups(), forgotMin: FORGOT_MIN,
    counts: topCounts(), rush: rushState(), beamer: beamerState(), packages: getPackages(),
    wheel: {
      blanksPerSpin: Number(getSetting('wheel_blanks_per_spin', 10)),
      segments: db.prepare('SELECT id, label, color FROM wheel_segments WHERE active = 1 AND weight > 0 AND (stock IS NULL OR stock > 0) ORDER BY sort_order, id').all(),
      recent: db.prepare('SELECT s.label, s.ts, g.color FROM wheel_spins s LEFT JOIN wheel_segments g ON g.id = s.segment_id ORDER BY s.id DESC LIMIT 8').all(),
      spins: db.prepare('SELECT COUNT(*) n FROM wheel_spins').get().n,
    },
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
// Testlauf zurücksetzen: alle Lose wieder offen, Preis-Tausche rückgängig, Protokolle leeren.
// Preise, Farben, Kategorien, Zonen und Zuweisungen bleiben erhalten.
function resetTestRun() {
  return db.transaction(() => {
    // Tausche in umgekehrter Reihenfolge zurückdrehen (ursprüngliche Zuweisung wiederherstellen)
    const swaps = db.prepare("SELECT ticket_id, details FROM event_log WHERE type = 'swap' ORDER BY id DESC").all();
    const back = db.prepare('UPDATE tickets SET prize_id = ?, assign_mode = ? WHERE id = ? AND EXISTS (SELECT 1 FROM prizes WHERE id = ?)');
    let reverted = 0;
    for (const s of swaps) {
      try {
        const d = JSON.parse(s.details || '{}');
        if (s.ticket_id && d.fromPrizeId) reverted += back.run(d.fromPrizeId, d.fromMode || 'fixed', s.ticket_id, d.fromPrizeId).changes;
      } catch { /* kaputter Eintrag: überspringen */ }
    }
    const r = db.prepare(`UPDATE tickets SET status = 'open', redeemed_at = NULL, issued_at = NULL, redeemed_station = NULL,
      issued_station = NULL, approved_at = NULL, approved_by = NULL, winner_name = NULL, winner_class = NULL, winner_consent = 0, revealed_at = NULL`).run();
    db.prepare('UPDATE prizes SET missing_count = 0').run();
    db.prepare('DELETE FROM audit_logs').run();
    db.prepare('DELETE FROM event_log').run();
    setSetting('rush_enabled', '0');
    log('admin_reset_testrun', { role: 'admin', details: { tickets: r.changes, swapsReverted: reverted } });
    return { reset: r.changes, swapsReverted: reverted };
  })();
}

function resetRedemptions() {
  const res = resetTestRun();
  events.send('rush', rushState(), 'public');
  changed();
  return res;
}

function wipeAll() {
  const files = db.prepare('SELECT image, sponsor_logo FROM prizes').all().flatMap((p) => [p.image, p.sponsor_logo]).filter(Boolean);
  db.transaction(() => {
    db.prepare('DELETE FROM tickets').run();
    db.prepare('DELETE FROM prizes').run();
    db.prepare('DELETE FROM event_log').run();
    db.prepare('DELETE FROM audit_logs').run();
  })();
  log('admin_wipe', { role: 'admin' });
  changed();
  return files;
}

module.exports = {
  mask, forumMode, setWinner, forumState, forumReveal, forumHand, setForumMode, clearWinners,
  getPackages, beamerState, setBeamer, beamerPromoNow,
  AppError, listColors, createColor, updateColor, deleteColor,
  bulkGenerate, deleteTicketRange, searchTickets, getTicket,
  redeem, issue, undo, pendingPickups, approve, swapOptions, swapPrize, markFound, auditLog,
  rushState, setRush, topCounts, announce, FORGOT_MIN,
  listCategories, saveCategory, deleteCategory,
  listPrizes, createPrize, updatePrize, deletePrize,
  assignFixed, unassign, planRandom, distributeRandom, resetRandom,
  stats, displayState, publicWin, changed, resetRedemptions, wipeAll,
};
