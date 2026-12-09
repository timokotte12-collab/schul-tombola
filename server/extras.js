'use strict';
// Geräte-Monitor, Verkaufs-Kasse, Glücksrad.
const crypto = require('node:crypto');
const { db, getSetting, setSetting, log, now, currentActor, withActor } = require('./db');
const events = require('./events');
const { AppError, changed } = require('./tombola');

const int = (v, name) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new AppError(`${name} muss eine ganze Zahl sein`);
  return n;
};
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

// Debounce pro Event-Name (max. 1×/s an alle Staff-Clients)
const timers = new Map();
function push(event, fn, channel = 'staff') {
  if (timers.has(event)) return;
  timers.set(event, setTimeout(() => { timers.delete(event); events.send(event, fn(), channel); }, 800));
}

// ============================================================================
// Geräte-Monitor (Heartbeat alle 15 s)
// ============================================================================
const MODES = ['ausgabe', 'verkauf', 'admin', 'display'];

function heartbeat(b, ua = '') {
  const id = clip(b.id, 64);
  if (!/^[\w-]{8,64}$/.test(id)) throw new AppError('Ungültige Geräte-ID');
  const mode = MODES.includes(b.mode) ? b.mode : 'ausgabe';
  const station = Number.isInteger(Number(b.station)) && b.station >= 1 && b.station <= 9 ? Number(b.station) : null;
  const battery = typeof b.battery === 'number' && b.battery >= 0 && b.battery <= 1 ? b.battery : null;
  const charging = typeof b.charging === 'boolean' ? (b.charging ? 1 : 0) : null;
  const note = battery === null && ['nohttps', 'unsupported', 'denied'].includes(b.batteryNote) ? b.batteryNote : null;
  const lastAction = b.lastAction ? new Date(b.lastAction) : null;
  db.prepare(`INSERT INTO devices (id, name, mode, station, battery, charging, battery_note, last_seen, last_action, user_agent)
    VALUES (@id, @name, @mode, @station, @battery, @charging, @note, @seen, @action, @ua)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, mode=excluded.mode, station=excluded.station, battery=excluded.battery,
      charging=excluded.charging, battery_note=excluded.battery_note, last_seen=excluded.last_seen,
      last_action=COALESCE(excluded.last_action, devices.last_action), user_agent=excluded.user_agent`)
    .run({ id, name: clip(b.name, 40), mode, station, battery, charging, note, seen: now(),
      action: lastAction && !Number.isNaN(+lastAction) ? lastAction.toISOString() : null, ua: clip(ua, 200) });
  push('devices', listDevices);
  return { ok: true, serverTime: now() };
}

// Geräte, die länger als 12 h still sind, nicht mehr anzeigen
const listDevices = () => ({
  serverTime: now(),
  devices: db.prepare("SELECT * FROM devices WHERE last_seen >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 hours') ORDER BY mode, station, name").all(),
});

const forgetDevice = (id) => { db.prepare('DELETE FROM devices WHERE id = ?').run(String(id)); push('devices', listDevices); };

// ============================================================================
// Verkaufs-Kasse
// ============================================================================
function getPackages() {
  try {
    const p = JSON.parse(getSetting('sale_packages', '[]'));
    return Array.isArray(p) ? p : [];
  } catch { return []; }
}

function setPackages(list) {
  if (!Array.isArray(list) || !list.length || list.length > 8) throw new AppError('1 bis 8 Pakete angeben');
  const clean = list.map((p) => {
    const count = int(p.count, 'Anzahl Lose'); const price = int(p.price_cents, 'Preis');
    if (count < 1 || count > 500) throw new AppError('Anzahl Lose: 1–500');
    if (price < 0 || price > 100000) throw new AppError('Preis: 0–1000 €');
    return { count, price_cents: price };
  }).sort((a, b) => a.count - b.count);
  setSetting('sale_packages', JSON.stringify(clean));
  events.send('sale_config', { packages: clean }, 'staff');
  return clean;
}

// Günstigste Paket-Kombination für genau n Lose (Schnellkasse). null = nicht darstellbar
function bestCombo(n, pk = getPackages()) {
  const best = [{ c: 0, k: 0, from: null }];
  for (let i = 1; i <= n; i++) {
    let b = null;
    for (const p of pk) {
      const prev = best[i - p.count];
      if (i < p.count || !prev) continue;
      const c = prev.c + p.price_cents; const k = prev.k + 1;
      if (!b || c < b.c || (c === b.c && k < b.k)) b = { c, k, from: p };
    }
    best[i] = b;
  }
  if (!best[n]) return null;
  const qty = new Map();
  for (let i = n; i > 0; i -= best[i].from.count) qty.set(best[i].from.count, (qty.get(best[i].from.count) || 0) + 1);
  return [...qty].map(([count, q]) => ({ count, qty: q }));
}

// Preise werden IMMER serverseitig aus den Paketen berechnet (Client schickt nur Mengen)
function createSale({ items, tickets: wanted, given_cents: given, deviceId, deviceName }) {
  if (wanted !== undefined && wanted !== null && !items) {
    const n = int(wanted, 'Anzahl Lose');
    if (n < 1 || n > 500) throw new AppError('Anzahl Lose: 1–500');
    items = bestCombo(n);
    if (!items) throw new AppError(`${n} Lose lassen sich mit den Paketen nicht zusammenstellen`);
  }
  if (!Array.isArray(items) || !items.length) throw new AppError('Warenkorb ist leer');
  const pk = getPackages();
  let tickets = 0; let amount = 0; const lines = [];
  for (const it of items) {
    const p = pk.find((x) => x.count === Number(it.count));
    const qty = int(it.qty, 'Menge');
    if (!p) throw new AppError('Paket existiert nicht mehr – Seite neu laden');
    if (qty < 1 || qty > 100) throw new AppError('Menge: 1–100');
    tickets += p.count * qty; amount += p.price_cents * qty;
    lines.push({ count: p.count, price_cents: p.price_cents, qty });
  }
  let change = null;
  if (given !== undefined && given !== null && given !== '') {
    given = int(given, 'Gegeben');
    if (given < amount) throw new AppError('Gegebener Betrag reicht nicht');
    change = given - amount;
  } else given = null;
  const id = db.prepare(`INSERT INTO sales_logs (device_id, device_name, tickets, amount_cents, given_cents, change_cents, items, actor)
    VALUES (?,?,?,?,?,?,?,?)`).run(clip(deviceId, 64) || null, clip(deviceName, 40), tickets, amount, given, change, JSON.stringify(lines), currentActor()).lastInsertRowid;
  push('sales', salesSummary);
  return db.prepare('SELECT * FROM sales_logs WHERE id = ?').get(id);
}

// Storno: am Gerät nur der eigene Verkauf innerhalb von 60 s; Admin jederzeit
function voidSale(id, deviceId, role) {
  const s = db.prepare('SELECT * FROM sales_logs WHERE id = ?').get(int(id, 'Verkauf'));
  if (!s) throw new AppError('Verkauf nicht gefunden', 404);
  if (s.voided_at) throw new AppError('Verkauf ist bereits storniert', 409);
  if (role !== 'admin') {
    if (s.device_id !== deviceId) throw new AppError('Nur am eigenen Gerät stornierbar', 403);
    if (Date.now() - new Date(s.ts) > 60e3) throw new AppError('Storno nur bis 60 Sekunden nach dem Verkauf – bitte Standleitung', 403);
  }
  db.prepare('UPDATE sales_logs SET voided_at = ? WHERE id = ?').run(now(), s.id);
  db.prepare(`INSERT INTO audit_logs (action, actor, note) VALUES ('sale_void', ?, ?)`)
    .run(withActor(s.device_name || 'Kasse'), `Verkauf #${s.id}: ${s.tickets} Lose, ${(s.amount_cents / 100).toFixed(2)} € storniert`);
  push('sales', salesSummary);
  return { ok: true };
}

function deviceTotal(deviceId) {
  const r = db.prepare(`SELECT COUNT(*) sales, COALESCE(SUM(tickets),0) tickets, COALESCE(SUM(amount_cents),0) amount_cents
    FROM sales_logs WHERE device_id = ? AND voided_at IS NULL`).get(String(deviceId || ''));
  return r;
}

// ============================================================================
// Wechselgeld-Kasse: Startbestand + Verkäufe = Soll; gezählter Ist-Bestand -> Differenz
// ============================================================================
function cashState(deviceId) {
  const id = clip(deviceId, 64);
  const d = db.prepare('SELECT * FROM cash_drawers WHERE device_id = ?').get(id) || { device_id: id, float_cents: 0, counted_cents: null, counted_at: null };
  const mine = deviceTotal(id);
  const expected = d.float_cents + mine.amount_cents;
  return { ...d, mine, expected_cents: expected, diff_cents: d.counted_cents === null ? null : d.counted_cents - expected };
}
function saveCash({ deviceId, deviceName, float_cents: fl, counted_cents: ct }) {
  const id = clip(deviceId, 64);
  if (!/^[\w-]{8,64}$/.test(id)) throw new AppError('Ungültige Geräte-ID');
  const cents = (v, label) => { const n = int(v, label); if (n < 0 || n > 10000000) throw new AppError(`${label}: 0–100.000 €`); return n; };
  db.prepare('INSERT INTO cash_drawers (device_id, device_name) VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET device_name = excluded.device_name').run(id, clip(deviceName, 40));
  if (fl !== undefined && fl !== null) db.prepare('UPDATE cash_drawers SET float_cents = ?, updated_at = ? WHERE device_id = ?').run(cents(fl, 'Startbestand'), now(), id);
  if (ct !== undefined) {
    if (ct === null) db.prepare('UPDATE cash_drawers SET counted_cents = NULL, counted_at = NULL, counted_by = NULL WHERE device_id = ?').run(id);
    else db.prepare('UPDATE cash_drawers SET counted_cents = ?, counted_at = ?, counted_by = ? WHERE device_id = ?').run(cents(ct, 'Gezählter Betrag'), now(), currentActor?.() || null, id);
  }
  const s = cashState(id);
  log('cash_update', { details: { device: id, float: s.float_cents, counted: s.counted_cents, diff: s.diff_cents } });
  push('cash', listCash);
  return s;
}
const listCash = () => db.prepare('SELECT device_id FROM cash_drawers ORDER BY device_name').all().map((r) => cashState(r.device_id));

function salesSummary() {
  const total = db.prepare(`SELECT COUNT(*) sales, COALESCE(SUM(tickets),0) tickets, COALESCE(SUM(amount_cents),0) amount_cents
    FROM sales_logs WHERE voided_at IS NULL`).get();
  const voided = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount_cents),0) amount_cents FROM sales_logs WHERE voided_at IS NOT NULL').get();
  const byDevice = db.prepare(`SELECT COALESCE(NULLIF(device_name,''), 'unbenannt') name, COUNT(*) sales, SUM(tickets) tickets, SUM(amount_cents) amount_cents
    FROM sales_logs WHERE voided_at IS NULL GROUP BY device_id ORDER BY name`).all();
  return { ...total, voided, byDevice };
}

// Ausführliche Verkaufsübersicht: Geräte, Pakete, Stunden, letzte Verkäufe
const TZ = process.env.TZ || 'Europe/Berlin';
const hourOf = (iso) => Number(new Date(iso).toLocaleString('de-DE', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }));

function salesOverview({ limit = 200, device = '' } = {}) {
  const all = db.prepare('SELECT * FROM sales_logs ORDER BY id DESC').all();
  const valid = all.filter((s) => !s.voided_at);
  const sum = (arr, k) => arr.reduce((n, s) => n + (s[k] || 0), 0);
  const amount = sum(valid, 'amount_cents');

  const devices = new Map();
  for (const s of all) {
    const key = s.device_id || 'unbekannt';
    const d = devices.get(key) || { id: key, name: s.device_name || 'unbenannt', sales: 0, tickets: 0, amount_cents: 0, voided: 0, first: s.ts, last: s.ts };
    if (s.voided_at) d.voided++; else { d.sales++; d.tickets += s.tickets; d.amount_cents += s.amount_cents; }
    if (s.ts < d.first) d.first = s.ts; if (s.ts > d.last) d.last = s.ts;
    devices.set(key, d);
  }

  const packs = new Map();
  for (const s of valid) {
    let items = []; try { items = JSON.parse(s.items || '[]'); } catch { /* alt */ }
    for (const it of items) {
      const p = packs.get(it.count) || { count: it.count, qty: 0, amount_cents: 0 };
      p.qty += it.qty; p.amount_cents += it.price_cents * it.qty; packs.set(it.count, p);
    }
  }

  const hours = new Map();
  for (const s of valid) {
    const h = hourOf(s.ts); const x = hours.get(h) || { hour: h, sales: 0, tickets: 0, amount_cents: 0 };
    x.sales++; x.tickets += s.tickets; x.amount_cents += s.amount_cents; hours.set(h, x);
  }

  const cashGiven = valid.filter((s) => s.given_cents !== null);
  const list = (device ? all.filter((s) => (s.device_id || 'unbekannt') === device) : all).slice(0, Math.min(Number(limit) || 200, 2000));
  return {
    totals: {
      sales: valid.length, tickets: sum(valid, 'tickets'), amount_cents: amount,
      avg_cents: valid.length ? Math.round(amount / valid.length) : 0,
      voided: all.length - valid.length, voided_cents: sum(all.filter((s) => s.voided_at), 'amount_cents'),
      change_cents: sum(cashGiven, 'change_cents'), given_cents: sum(cashGiven, 'given_cents'),
    },
    devices: [...devices.values()].sort((a, b) => b.amount_cents - a.amount_cents),
    packages: [...packs.values()].sort((a, b) => a.count - b.count),
    hours: [...hours.values()].sort((a, b) => a.hour - b.hour),
    list: list.map((s) => ({ ...s, items: (() => { try { return JSON.parse(s.items || '[]'); } catch { return []; } })() })),
  };
}

// ============================================================================
// Glücksrad
// ============================================================================
const listSegments = (all = false) => db.prepare(`SELECT * FROM wheel_segments ${all ? '' : 'WHERE active = 1'} ORDER BY sort_order, id`).all();

function wheelConfig() {
  return { blanksPerSpin: Number(getSetting('wheel_blanks_per_spin', 10)), segments: listSegments() };
}

function saveSegment(id, b) {
  const label = clip(b.label, 30);
  if (!label) throw new AppError('Bezeichnung fehlt');
  const weight = int(b.weight ?? 1, 'Gewichtung');
  if (weight < 0 || weight > 1000) throw new AppError('Gewichtung: 0–1000');
  const stock = b.stock === '' || b.stock === null || b.stock === undefined ? null : int(b.stock, 'Bestand');
  if (stock !== null && stock < 0) throw new AppError('Bestand darf nicht negativ sein');
  const color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#FFC531';
  const active = b.active === false || b.active === 0 ? 0 : 1;
  if (id) db.prepare('UPDATE wheel_segments SET label=?, weight=?, stock=?, color=?, active=? WHERE id=?').run(label, weight, stock, color, active, id);
  else id = db.prepare('INSERT INTO wheel_segments (label, weight, stock, color, sort_order, active) VALUES (?,?,?,?,(SELECT COALESCE(MAX(sort_order),0)+1 FROM wheel_segments),?)').run(label, weight, stock, color, active).lastInsertRowid;
  events.send('wheel_config', wheelConfig(), 'staff');
  return id;
}

function deleteSegment(id) {
  db.prepare('DELETE FROM wheel_segments WHERE id = ?').run(int(id, 'Segment'));
  events.send('wheel_config', wheelConfig(), 'staff');
}

function setBlanksPerSpin(n) {
  n = int(n, 'Nieten pro Dreh');
  if (n < 1 || n > 100) throw new AppError('Nieten pro Dreh: 1–100');
  setSetting('wheel_blanks_per_spin', n);
  events.send('wheel_config', wheelConfig(), 'staff');
}

// Gewichtete Ziehung serverseitig (fälschungssicher), Bestand atomar reduzieren
function spin(station, deviceName) {
  return db.transaction(() => {
    const segs = listSegments();
    const pool = segs.filter((s) => s.weight > 0 && (s.stock === null || s.stock > 0));
    if (!pool.length) throw new AppError('Glücksrad ist leer – im Admin Bestand auffüllen', 409);
    const sum = pool.reduce((n, s) => n + s.weight, 0);
    let r = crypto.randomInt(0, sum);
    const hit = pool.find((s) => (r -= s.weight) < 0);
    if (hit.stock !== null) db.prepare('UPDATE wheel_segments SET stock = stock - 1 WHERE id = ? AND stock > 0').run(hit.id);
    db.prepare('INSERT INTO wheel_spins (station, device_name, segment_id, label) VALUES (?,?,?,?)').run(station, clip(deviceName, 40), hit.id, hit.label);
    log('wheel_spin', { role: 'stand', station, details: { label: hit.label } });
    push('wheel_config', wheelConfig);
    setTimeout(changed, 6500); // öffentliche Seiten erst nach der Rad-Animation aktualisieren
    events.send('wheel_spin', { id: hit.id, label: hit.label, color: hit.color, nothing: /nichts|niete/i.test(hit.label), at: Date.now() }, 'public');
    return { segmentId: hit.id, label: hit.label, segments: segs, nothing: /nichts|niete/i.test(hit.label) };
  })();
}

function wheelStats() {
  return {
    spins: db.prepare('SELECT COUNT(*) n FROM wheel_spins').get().n,
    byLabel: db.prepare('SELECT label, COUNT(*) n FROM wheel_spins GROUP BY label ORDER BY n DESC').all(),
  };
}

// Testdaten-Reset: Verkäufe, Drehs, Geräte leeren (Segmente bleiben)
function resetExtras() {
  db.prepare('DELETE FROM sales_logs').run();
  db.prepare('DELETE FROM wheel_spins').run();
  db.prepare('DELETE FROM devices').run();
}

module.exports = {
  heartbeat, listDevices, forgetDevice,
  getPackages, setPackages, createSale, voidSale, deviceTotal, salesSummary, salesOverview, cashState, saveCash, listCash,
  listSegments, wheelConfig, saveSegment, deleteSegment, setBlanksPerSpin, spin, wheelStats,
  resetExtras,
};
