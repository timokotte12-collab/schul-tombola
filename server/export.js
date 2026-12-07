'use strict';
// CSV-Export (Excel-kompatibel: UTF-8 mit BOM, Semikolon) + druckbarer Abschlussbericht (PDF via Browser)
const { db, getSetting } = require('./db');
const T = require('./tombola');

const TZ = process.env.TZ || 'Europe/Berlin';
const STATUS = { open: 'Offen', won: 'Gewonnen (nicht abgeholt)', issued: 'Ausgegeben', blank: 'Niete' };
const dt = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { timeZone: TZ }) : '');

const cell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV-Injection verhindern
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (header, rows) => '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');

function ticketsCsv() {
  const rows = db.prepare(`
    SELECT c.name color, t.number, t.status, p.title, k.name category, p.sponsor_name, p.location, t.assign_mode, t.redeemed_at, t.issued_at
    FROM tickets t JOIN colors c ON c.id = t.color_id LEFT JOIN prizes p ON p.id = t.prize_id LEFT JOIN categories k ON k.id = p.category_id
    ORDER BY c.sort_order, t.number`).all();
  return toCsv(
    ['Farbe', 'Nummer', 'Status', 'Preis', 'Kategorie', 'Sponsor', 'Lagerplatz', 'Zuweisung', 'Eingelöst', 'Ausgegeben'],
    rows.map((r) => [r.color, r.number, STATUS[r.status], r.title, r.category, r.sponsor_name, r.location,
      r.assign_mode === 'fixed' ? 'fest' : r.assign_mode === 'random' ? 'zufällig' : '', dt(r.redeemed_at), dt(r.issued_at)]),
  );
}

function prizesCsv() {
  return toCsv(
    ['Preis', 'Kategorie', 'Beschreibung', 'Sponsor', 'Lagerplatz', 'Anzahl', 'Zugewiesen', 'Gewonnen', 'Ausgegeben', 'Noch im Topf'],
    T.listPrizes().map((p) => [p.title, p.category_name, p.description, p.sponsor_name, p.location, p.quantity, p.assigned, p.won, p.issued, p.quantity - p.won]),
  );
}

function logCsv() {
  const rows = db.prepare(`SELECT l.ts, l.type, l.role, c.name color, t.number, p.title, l.details FROM event_log l
    LEFT JOIN tickets t ON t.id = l.ticket_id LEFT JOIN colors c ON c.id = t.color_id LEFT JOIN prizes p ON p.id = l.prize_id ORDER BY l.id`).all();
  return toCsv(['Zeit', 'Ereignis', 'Rolle', 'Farbe', 'Nummer', 'Preis', 'Details'],
    rows.map((r) => [dt(r.ts), r.type, r.role, r.color, r.number, r.title, r.details]));
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => `${(x * 100).toFixed(1).replace('.', ',')} %`;

function reportHtml() {
  const s = T.stats();
  const prizes = T.listPrizes();
  const pending = T.pendingPickups();
  const name = getSetting('event_name', 'Tombola');
  const sponsors = [...new Set(prizes.map((p) => p.sponsor_name).filter(Boolean))];
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Abschlussbericht – ${esc(name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/report.css"></head><body>
<header><div><p class="kicker">Abschlussbericht</p><h1>${esc(name)}</h1></div>
<p class="meta">Erstellt am ${esc(dt(new Date().toISOString()))}<br><button id="printBtn" class="noprint">Drucken / Als PDF speichern</button></p></header>
<script src="/js/report.js"></script>
<section class="kpis">
  <div><b>${s.tickets.total}</b><span>Lose angelegt</span></div>
  <div><b>${s.tickets.redeemed}</b><span>Lose eingelöst</span></div>
  <div><b>${s.tickets.won + s.tickets.issued}</b><span>Gewinne</span></div>
  <div><b>${s.tickets.blank}</b><span>Nieten (${pct(s.blankRate)})</span></div>
  <div><b>${s.tickets.issued}</b><span>Preise ausgegeben</span></div>
  <div><b>${s.tickets.won}</b><span>noch nicht abgeholt</span></div>
</section>
<h2>Lose nach Farbe</h2>
<table><thead><tr><th>Farbe</th><th>Angelegt</th><th>Offen</th><th>Gewinn</th><th>Ausgegeben</th><th>Niete</th></tr></thead><tbody>
${s.colors.map((c) => `<tr><td><i style="background:${esc(c.hex)}"></i>${esc(c.name)}</td><td>${c.total}</td><td>${c.open}</td><td>${c.won}</td><td>${c.issued}</td><td>${c.blank}</td></tr>`).join('')}
</tbody></table>
<h2>Preise nach Kategorie</h2>
<table><thead><tr><th>Kategorie</th><th>Exemplare</th><th>Gewonnen</th><th>Ausgegeben</th><th>Übrig</th></tr></thead><tbody>
${s.categories.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.units}</td><td>${c.won}</td><td>${c.issued}</td><td>${c.remaining}</td></tr>`).join('')}
</tbody></table>
<h2>Alle Preise</h2>
<table><thead><tr><th>Preis</th><th>Kategorie</th><th>Sponsor</th><th>Anzahl</th><th>Gewonnen</th><th>Ausgegeben</th><th>Übrig</th></tr></thead><tbody>
${prizes.map((p) => `<tr><td>${esc(p.title)}</td><td>${esc(p.category_name)}</td><td>${esc(p.sponsor_name)}</td><td>${p.quantity}</td><td>${p.won}</td><td>${p.issued}</td><td>${p.quantity - p.won}</td></tr>`).join('')}
</tbody></table>
${pending.length ? `<h2>Gewonnen, aber nicht abgeholt</h2><table><thead><tr><th>Los</th><th>Preis</th><th>Eingelöst</th></tr></thead><tbody>
${pending.map((t) => `<tr><td><i style="background:${esc(t.color_hex)}"></i>${esc(t.color_name)} ${t.number}</td><td>${esc(t.prize_title)}</td><td>${esc(dt(t.redeemed_at))}</td></tr>`).join('')}</tbody></table>` : ''}
${sponsors.length ? `<h2>Herzlichen Dank an unsere Sponsoren</h2><p class="sponsors">${sponsors.map(esc).join(' · ')}</p>` : ''}
</body></html>`;
}

module.exports = { ticketsCsv, prizesCsv, logCsv, reportHtml };
