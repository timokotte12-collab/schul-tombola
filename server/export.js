'use strict';
// CSV-Export (Excel-kompatibel: UTF-8 mit BOM, Semikolon) + druckbarer Abschlussbericht (PDF via Browser)
const { db, getSetting } = require('./db');
const T = require('./tombola');
const E = require('./extras');
const eur = (c) => `${(Number(c || 0) / 100).toFixed(2).replace('.', ',')} €`;

const TZ = process.env.TZ || 'Europe/Berlin';
const STATUS = { open: 'Offen', won: 'Gewonnen (nicht abgeholt)', issued: 'Ausgegeben', blank: 'Niete' };
const dt = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { timeZone: TZ }) : '');
const tm = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : '');
const kasse = (n) => (n ? `Kasse ${n}` : '–');

const cell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV-Injection verhindern
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (header, rows) => '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');

function ticketsCsv() {
  const rows = db.prepare(`
    SELECT c.name color, t.number, t.status, p.title, p.tag, k.name category, p.sponsor_name, p.location, t.assign_mode,
      t.redeemed_at, t.redeemed_station, t.issued_at, t.issued_station, t.approved_by
    FROM tickets t JOIN colors c ON c.id = t.color_id LEFT JOIN prizes p ON p.id = t.prize_id LEFT JOIN categories k ON k.id = p.category_id
    ORDER BY c.sort_order, t.number`).all();
  return toCsv(
    ['Farbe', 'Nummer', 'Status', 'Preis', 'Preis-Tag', 'Kategorie', 'Sponsor', 'Sortier-Zone', 'Zuweisung', 'Eingelöst', 'Kasse (Einlösung)', 'Ausgegeben', 'Kasse (Ausgabe)', 'Freigabe'],
    rows.map((r) => [r.color, r.number, STATUS[r.status], r.title, r.tag, r.category, r.sponsor_name, r.location,
      r.assign_mode === 'fixed' ? 'fest' : r.assign_mode === 'random' ? 'zufällig' : '',
      dt(r.redeemed_at), r.redeemed_station, dt(r.issued_at), r.issued_station, r.approved_by]),
  );
}

function prizesCsv() {
  return toCsv(
    ['Preis', 'Preis-Tag', 'Kategorie', 'Beschreibung', 'Sponsor', 'Sortier-Zone', 'Anzahl', 'Zugewiesen', 'Gewonnen', 'Ausgegeben', 'Fehlend', 'Noch im Topf'],
    T.listPrizes().map((p) => [p.title, p.tag, p.category_name, p.description, p.sponsor_name, p.location, p.quantity,
      p.assigned, p.won, p.issued, p.missing_count, Math.max(0, p.quantity - p.missing_count - p.won)]),
  );
}

function salesCsv() {
  const rows = db.prepare('SELECT * FROM sales_logs ORDER BY id').all();
  const items = (s) => { try { return JSON.parse(s.items || '[]').map((i) => `${i.qty}× ${i.count} Lose`).join(', '); } catch { return ''; } };
  return toCsv(['Nr.', 'Zeit', 'Gerät', 'Person', 'Pakete', 'Lose', 'Betrag (€)', 'Gegeben (€)', 'Rückgeld (€)', 'Storniert'],
    rows.map((s) => [s.id, dt(s.ts), s.device_name, s.actor, items(s), s.tickets, (s.amount_cents / 100).toFixed(2).replace('.', ','),
      s.given_cents === null ? '' : (s.given_cents / 100).toFixed(2).replace('.', ','),
      s.change_cents === null ? '' : (s.change_cents / 100).toFixed(2).replace('.', ','), s.voided_at ? dt(s.voided_at) : '']));
}

function logCsv() {
  const rows = db.prepare(`SELECT l.ts, l.type, l.role, l.station, l.actor, c.name color, t.number, p.title, l.details FROM event_log l
    LEFT JOIN tickets t ON t.id = l.ticket_id LEFT JOIN colors c ON c.id = t.color_id LEFT JOIN prizes p ON p.id = l.prize_id ORDER BY l.id`).all();
  return toCsv(['Zeit', 'Ereignis', 'Rolle', 'Kasse', 'Person', 'Farbe', 'Nummer', 'Preis', 'Details'],
    rows.map((r) => [dt(r.ts), r.type, r.role, r.station, r.actor, r.color, r.number, r.title, r.details]));
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => `${(x * 100).toFixed(1).replace('.', ',')} %`;
const dot = (hex) => `<i style="background:${esc(hex)}"></i>`;

function reportHtml() {
  const s = T.stats();
  const prizes = T.listPrizes();
  const pending = T.pendingPickups();
  const audit = T.auditLog().reverse();
  const sales = E.salesSummary();
  const wheel = E.wheelStats();
  const name = getSetting('event_name', 'Tombola');
  const sponsors = [...new Set(prizes.map((p) => p.sponsor_name).filter(Boolean))];

  const issued = db.prepare(`
    SELECT t.number, t.issued_at, t.issued_station, t.approved_by, c.name color_name, c.hex color_hex,
      p.title, p.tag, p.sponsor_name, k.name category
    FROM tickets t JOIN colors c ON c.id = t.color_id JOIN prizes p ON p.id = t.prize_id JOIN categories k ON k.id = p.category_id
    WHERE t.status = 'issued' ORDER BY k.rank, t.issued_at`).all();

  // Kasse 1–5 immer zeigen (auch ohne Einlösungen), plus "ohne Kasse" falls vorhanden
  const byStation = new Map(s.stations.map((r) => [r.station, r]));
  const stationRows = [1, 2, 3, 4, 5].map((n) => byStation.get(n) || { station: n, redeemed: 0, wins: 0, blanks: 0, issued: 0 });
  if (byStation.has(null)) stationRows.push(byStation.get(null));

  const stock = prizes.map((p) => ({ ...p, left: Math.max(0, p.quantity - p.missing_count - p.won) }))
    .filter((p) => p.left > 0 || p.missing_count > 0)
    .sort((a, b) => String(a.location).localeCompare(String(b.location), 'de') || a.category_rank - b.category_rank);
  const missing = prizes.filter((p) => p.missing_count > 0);

  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Abschlussbericht – ${esc(name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/report.css"></head><body>
<header><div><p class="kicker">Abschlussbericht</p><h1>${esc(name)}</h1></div>
<p class="meta">Erstellt am ${esc(dt(new Date().toISOString()))}<br><button id="printBtn" class="noprint">Drucken / Als PDF speichern</button></p></header>
<script src="/js/report.js"></script>

<h2>1. Gesamtstatistik</h2>
<section class="kpis">
  <div><b>${s.tickets.total}</b><span>Lose angelegt</span></div>
  <div><b>${s.tickets.redeemed}</b><span>Lose eingelöst</span></div>
  <div><b>${s.tickets.won + s.tickets.issued}</b><span>Gewinne</span></div>
  <div><b>${s.tickets.blank}</b><span>Nieten (${pct(s.blankRate)})</span></div>
  <div><b>${s.tickets.issued}</b><span>Preise ausgegeben</span></div>
  <div><b>${s.tickets.won}</b><span>noch nicht abgeholt</span></div>
</section>
<h3>Los-Verkauf (Umsatz)</h3>
<section class="kpis">
  <div><b>${eur(sales.amount_cents)}</b><span>Gesamtumsatz</span></div>
  <div><b>${sales.tickets}</b><span>Lose verkauft</span></div>
  <div><b>${sales.sales}</b><span>Verkäufe${sales.voided.n ? ` (${sales.voided.n} storniert)` : ''}</span></div>
</section>
${sales.byDevice.length ? `<table><thead><tr><th>Verkaufs-Gerät</th><th>Verkäufe</th><th>Lose</th><th>Umsatz</th></tr></thead><tbody>
${sales.byDevice.map((d) => `<tr><td>${esc(d.name)}</td><td>${d.sales}</td><td>${d.tickets}</td><td>${eur(d.amount_cents)}</td></tr>`).join('')}</tbody></table>` : ''}
${wheel.spins ? `<h3>Nieten-Glücksrad (${wheel.spins} Drehs)</h3><table><thead><tr><th>Ergebnis</th><th>Anzahl</th></tr></thead><tbody>
${wheel.byLabel.map((w) => `<tr><td>${esc(w.label)}</td><td>${w.n}</td></tr>`).join('')}</tbody></table>` : ''}
<h3>Aufschlüsselung nach Kasse</h3>
<table><thead><tr><th>Kasse</th><th>Eingelöst</th><th>Gewinne</th><th>Nieten</th><th>Preise ausgegeben</th></tr></thead><tbody>
${stationRows.map((r) => `<tr><td>${r.station ? `Kasse ${r.station}` : 'ohne Kasse'}</td><td>${r.redeemed}</td><td>${r.wins}</td><td>${r.blanks}</td><td>${r.issued}</td></tr>`).join('')}
</tbody></table>
<h3>Lose nach Farbe</h3>
<table><thead><tr><th>Farbe</th><th>Angelegt</th><th>Offen</th><th>Gewinn</th><th>Ausgegeben</th><th>Niete</th></tr></thead><tbody>
${s.colors.map((c) => `<tr><td>${dot(c.hex)}${esc(c.name)}</td><td>${c.total}</td><td>${c.open}</td><td>${c.won}</td><td>${c.issued}</td><td>${c.blank}</td></tr>`).join('')}
</tbody></table>
<h3>Preise nach Kategorie</h3>
<table><thead><tr><th>Kategorie</th><th>Exemplare</th><th>Gewonnen</th><th>Ausgegeben</th><th>Fehlend</th><th>Übrig</th></tr></thead><tbody>
${s.categories.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.units}</td><td>${c.won}</td><td>${c.issued}</td><td>${c.missing}</td><td>${c.remaining}</td></tr>`).join('')}
</tbody></table>

<h2>2. Ausgegebene Preise (${issued.length})</h2>
${issued.length ? `<table><thead><tr><th>Preis-Tag</th><th>Preis</th><th>Kategorie</th><th>Sponsor</th><th>Los</th><th>Uhrzeit</th><th>Kasse</th></tr></thead><tbody>
${issued.map((r) => `<tr><td><b>${esc(r.tag || '–')}</b></td><td>${esc(r.title)}${r.approved_by ? '<br><small>✓ freigegeben</small>' : ''}</td><td>${esc(r.category)}</td><td>${esc(r.sponsor_name)}</td><td>${dot(r.color_hex)}${esc(r.color_name)} ${r.number}</td><td>${esc(tm(r.issued_at))}</td><td>${esc(kasse(r.issued_station))}</td></tr>`).join('')}
</tbody></table>` : '<p class="empty">Noch keine Preise ausgegeben.</p>'}
${pending.length ? `<h3>Gewonnen, aber nicht abgeholt (${pending.length})</h3><table><thead><tr><th>Los</th><th>Preis-Tag</th><th>Preis</th><th>Sortier-Zone</th><th>Eingelöst</th></tr></thead><tbody>
${pending.map((t) => `<tr><td>${dot(t.color_hex)}${esc(t.color_name)} ${t.number}</td><td>${esc(t.prize_tag || '–')}</td><td>${esc(t.prize_title)}</td><td>${esc(t.prize_location)}</td><td>${esc(dt(t.redeemed_at))} · ${esc(kasse(t.redeemed_station))}</td></tr>`).join('')}</tbody></table>` : ''}

<h2>3. Restbestand nach Sortier-Zone</h2>
${stock.length ? `<table><thead><tr><th>Sortier-Zone</th><th>Preis-Tag</th><th>Preis</th><th>Kategorie</th><th>Sponsor</th><th>Übrig</th><th>Fehlend</th></tr></thead><tbody>
${stock.map((p) => `<tr><td>${esc(p.location || '–')}</td><td>${esc(p.tag || '–')}</td><td>${esc(p.title)}</td><td>${esc(p.category_name)}</td><td>${esc(p.sponsor_name)}</td><td>${p.left}</td><td>${p.missing_count || ''}</td></tr>`).join('')}
</tbody></table>` : '<p class="empty">Alle Preise sind vergeben.</p>'}

<h2>4. Protokoll: Tausche, Korrekturen &amp; Fehlbestände</h2>
${missing.length ? `<h3>Als fehlend / zu prüfen markiert</h3><table><thead><tr><th>Preis-Tag</th><th>Preis</th><th>Sortier-Zone</th><th>Fehlend</th></tr></thead><tbody>
${missing.map((p) => `<tr><td>${esc(p.tag || '–')}</td><td>${esc(p.title)}</td><td>${esc(p.location)}</td><td>${p.missing_count}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">Keine fehlenden Preise.</p>'}
${audit.length ? `<h3>Audit-Log</h3><table><thead><tr><th>Zeit</th><th>Aktion</th><th>Kasse</th><th>Los</th><th>Alter Preis</th><th>Neuer Preis</th><th>Durch</th></tr></thead><tbody>
${audit.map((a) => `<tr><td>${esc(dt(a.ts))}</td><td>${({ swap: 'Preis-Tausch', missing_found: 'Wiedergefunden', undo: 'Korrektur (Rückgängig)', sale_void: 'Verkauf storniert' })[a.action] || esc(a.action)}${a.note && a.action !== 'swap' ? `<br><small>${esc(a.note)}</small>` : ''}</td><td>${esc(kasse(a.station))}</td><td>${esc(a.ticket_label || '')}</td><td>${esc(a.old_title)}</td><td>${esc(a.new_title || '')}</td><td>${esc(a.actor)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">Keine Preis-Tausche.</p>'}

${sponsors.length ? `<h2>Herzlichen Dank an unsere Sponsoren</h2><p class="sponsors">${sponsors.map(esc).join(' · ')}</p>` : ''}
</body></html>`;
}

// A4-Aufsteller mit QR-Code auf /live
function qrSignHtml(url, svg) {
  const name = getSetting('event_name', 'Tombola');
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>QR-Schild – ${esc(name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/qr-sign.css"></head><body>
<button id="printBtn" class="noprint">Drucken</button>
<main class="sign">
  <p class="sign__kicker">${esc(name)}</p>
  <h1>Live-Check:<br>Welche Hauptpreise sind noch im Topf?</h1>
  <div class="sign__qr">${svg}</div>
  <p class="sign__cta">Jetzt scannen!</p>
  <p class="sign__url">${esc(url)}</p>
</main>
<script src="/js/report.js"></script>
</body></html>`;
}

// Team-Zugänge: Übersicht (A4-Liste) oder Ausschneide-Zettel (3 × 4 pro Seite)
function teamPrintHtml(kind, people, url, qrSvg) {
  const name = getSetting('event_name', 'Tombola');
  const today = new Date().toLocaleDateString('de-DE', { timeZone: TZ });
  const head = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${kind === 'slips' ? 'Zugangs-Zettel' : 'Team-Zugänge'} – ${esc(name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/team-print.css"></head><body class="tp tp--${kind}">
<button id="printBtn" class="noprint">Drucken / Als PDF speichern</button>`;
  const foot = '<script src="/js/report.js"></script></body></html>';
  if (!people.length) return `${head}<p class="tp__empty">Noch keine Team-Konten angelegt.</p>${foot}`;
  if (kind === 'slips') {
    return `${head}<main class="slips">${people.map((p) => `
  <article class="slip">
    <header><span>${esc(name)}</span><span>Team-Zugang</span></header>
    <h2>${esc(p.name)}</h2>
    <dl><div><dt>Kürzel</dt><dd>${esc(p.initials)}</dd></div><div><dt>PIN</dt><dd>${esc(p.pin || '????')}</dd></div></dl>
    <div class="slip__foot"><div class="slip__qr">${qrSvg}</div><p>Anmelden unter<br><b>${esc(url.replace(/^https?:\/\//, ''))}</b><br>Kürzel + PIN eingeben.<br><em>Nicht weitergeben – jede Aktion wird mit deinem Namen gespeichert.</em></p></div>
  </article>`).join('')}</main>${foot}`;
  }
  return `${head}<main class="sheet">
  <header class="sheet__head"><div><p class="kicker">${esc(name)} · Stand ${esc(today)}</p><h1>Team-Zugänge</h1>
  <p>Anmeldung unter <b>${esc(url)}</b> mit Kürzel + 4-stelliger PIN. Vertraulich – nach der Veranstaltung vernichten.</p></div>
  <div class="sheet__qr">${qrSvg}</div></header>
  <table><thead><tr><th>#</th><th>Name</th><th>Kürzel</th><th>PIN</th><th>Rolle</th><th>Erhalten (Unterschrift)</th></tr></thead><tbody>
  ${people.map((p, i) => `<tr class="${p.active ? '' : 'is-off'}"><td>${i + 1}</td><td>${esc(p.name)}</td><td class="mono">${esc(p.initials)}</td><td class="mono">${esc(p.pin || '????')}</td><td>${p.is_admin ? 'Admin' : 'Stand/Verkauf'}${p.active ? '' : ' (gesperrt)'}</td><td class="sig"></td></tr>`).join('')}
  </tbody></table>
  <p class="sheet__note">${people.length} Personen. Neue PIN oder Sperre: Admin → Einstellungen → Team.</p>
</main>${foot}`;
}


// Papier-Notfallliste: jedes Gewinn-Los mit Preis und Kästchen zum Abhaken
function winListHtml() {
  const name = getSetting('event_name', 'Tombola');
  const now = new Date().toLocaleString('de-DE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
  const rows = db.prepare(`
    SELECT c.name color, c.hex, t.number, t.status, p.title, p.tag, p.location, k.requires_check is_main
    FROM tickets t JOIN colors c ON c.id = t.color_id JOIN prizes p ON p.id = t.prize_id LEFT JOIN categories k ON k.id = p.category_id
    ORDER BY c.sort_order, t.number`).all();
  const counts = db.prepare(`SELECT COUNT(*) n, SUM(prize_id IS NULL) blank FROM tickets`).get();
  const st = (r) => (r.status === 'issued' ? 'ausgegeben' : r.status === 'redeemed' ? 'eingelöst' : '');
  const groups = new Map();
  for (const r of rows) { if (!groups.has(r.color)) groups.set(r.color, { hex: r.hex, rows: [] }); groups.get(r.color).rows.push(r); }
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Gewinnliste – ${esc(name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/team-print.css"></head><body class="tp tp--wins">
<button id="printBtn" class="noprint">Drucken / Als PDF speichern</button>
<main class="sheet">
  <header class="sheet__head"><div><p class="kicker">${esc(name)} · Stand ${esc(now)}</p><h1>Gewinnliste</h1>
  <p>Notfall-Liste, falls das System ausfällt: Los suchen, Preis ausgeben, Kästchen abhaken. Alle Lose, die hier <b>nicht</b> stehen, sind Nieten.</p></div>
  <p class="wins__sum"><b class="mono">${rows.length}</b> Gewinn-Lose<br><b class="mono">${counts.blank || 0}</b> Nieten<br>${rows.filter((r) => r.status !== 'open').length} schon eingelöst</p></header>
  ${rows.length ? '' : '<p class="tp__empty">Noch keine Preise fest zugewiesen (Verteilung im Admin).</p>'}
  ${[...groups].map(([color, g]) => `<section class="wins__group"><h2><i style="background:${esc(g.hex || '#ccc')}"></i>${esc(color)} <small>${g.rows.length} Gewinne</small></h2>
  <table class="wins"><thead><tr><th class="ck">✓</th><th>Los</th><th>Preis</th><th>Tag</th><th>Zone</th><th>Status</th></tr></thead><tbody>
  ${g.rows.map((r) => `<tr class="${r.status !== 'open' ? 'is-done' : ''}${r.is_main ? ' is-main' : ''}"><td class="ck"><span class="box">${r.status === 'issued' ? '✓' : ''}</span></td><td class="mono">${esc(r.number)}</td><td>${esc(r.title)}${r.is_main ? ' <b class="main">HAUPTPREIS</b>' : ''}</td><td class="mono">${esc(r.tag || '')}</td><td>${esc(r.location || '')}</td><td>${st(r)}</td></tr>`).join('')}
  </tbody></table></section>`).join('')}
</main><script src="/js/report.js"></script></body></html>`;
}

// Vorlese-Liste fürs Forum (Papier-Reserve)
function forumListHtml() {
  const f = T.forumState();
  const row = (t, i) => `<tr><td class="ck"><span class="box">${t.status === 'issued' ? '✓' : ''}</span></td><td>${i + 1}</td><td><b>${esc(t.winner_name || '')}</b></td><td>${esc(t.winner_class || '')}</td><td>${t.winner_name ? (t.winner_consent ? 'Name' : '<b>nur Los</b>') : ''}</td><td class="mono">${esc(t.color_name)} ${t.number}</td><td>${esc(t.prize_title)}${t.sponsor_name ? `<br><small>von ${esc(t.sponsor_name)}</small>` : ''}</td><td class="mono">${esc(t.prize_tag || '')}</td><td>${esc(t.prize_location || '')}</td></tr>`;
  const table = (rows) => `<table class="wins"><thead><tr><th class="ck">✓</th><th>#</th><th>Name</th><th>Klasse</th><th>Vorlesen</th><th>Los</th><th>Hauptpreis</th><th>Tag</th><th>Lagerplatz</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table>`;
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Hauptpreise in der Turnhalle – ${esc(f.eventName)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/team-print.css"></head><body class="tp tp--wins">
<button id="printBtn" class="noprint">Drucken / Als PDF speichern</button>
<main class="sheet">
  <header class="sheet__head"><div><p class="kicker">${esc(f.eventName)} · Stand ${esc(dt(new Date().toISOString()))}</p><h1>Hauptpreise in der Turnhalle</h1>
  <p>Bis zum Vorlesen geheim halten. Die Liste enthält Namen: nach der Übergabe vernichten.</p></div></header>
  ${f.winners.length ? table(f.winners) : '<p class="tp__empty">Noch kein Hauptpreis gezogen.</p>'}
  ${f.open.length ? `<h2>Noch nicht eingelöst</h2><p>Diese Lose gewinnen einen Hauptpreis, wurden aber nie geprüft. In der Turnhalle fragen, wer sie hat.</p>${table(f.open)}` : ''}
</main><script src="/js/report.js"></script></body></html>`;
}

// Gewinner-Zettel: mit ?id= einer ausgefüllt (am iPad gedruckt), sonst 8 leere zum Vorab-Drucken. Nie mit Preis.
function slipHtml(ticketId) {
  const ev = getSetting('event_name', 'Tombola');
  let list = Array(8).fill(null);
  if (ticketId) {
    const t = T.getTicket(Number(ticketId));
    if (!t || !t.prize_id || !(t.requires_check || t.show_on_display)) throw new T.AppError('Dieses Los hat keinen Hauptpreis', 404);
    list = [t];
  }
  const line = (label, v) => `<div class="ws__f"><span>${label}</span><b>${v ? esc(v) : ''}</b></div>`;
  const one = (t) => `<article class="ws">
    <header><span>${esc(ev)}</span><span>Gewinner-Zettel</span></header>
    <h2>Hauptpreis!</h2>
    <div class="ws__tk">${t ? `<i style="background:${esc(t.color_hex)}"></i><b>${esc(t.color_name)} ${t.number}</b>` : '<span>Los</span><b></b>'}</div>
    ${line('Name', t?.winner_name)}${line('Klasse', t?.winner_class)}
    <p><b>Bring diesen Zettel und dein Los in die Turnhalle.</b> Dort wird vorgelesen, welcher Hauptpreis es ist.</p>
  </article>`;
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Gewinner-Zettel – ${esc(ev)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/team-print.css"></head><body class="tp">
<button id="printBtn" class="noprint">Drucken</button>
<main class="wslips${ticketId ? ' wslips--one' : ''}">${list.map(one).join('')}</main><script src="/js/report.js"></script></body></html>`;
}

module.exports = { slipHtml, forumListHtml, winListHtml, qrSignHtml, teamPrintHtml, ticketsCsv, prizesCsv, logCsv, salesCsv, reportHtml };
