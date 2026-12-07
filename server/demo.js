'use strict';
// Demo-Daten: realistische Beispiel-Tombola zum Ausprobieren und Vorführen.
// Löscht vorhandene Lose, Preise und Protokolle – Farben/Kategorien werden auf Standard gesetzt.
const { db, setSetting } = require('./db');
const T = require('./tombola');

const COLORS = [['Rot', '#E5383B'], ['Blau', '#2F6FED'], ['Grün', '#2BA84A'], ['Gelb', '#F5C518']];
const CATS = [['Hauptpreis', 0, 1, 1], ['Mittelpreis', 1, 0, 0], ['Kleinpreis', 2, 0, 0]];

// [Titel, Kategorie, Anzahl, Zone, Tag, Sponsor, Beschreibung]
const PRIZES = [
  ['E-Bike City 28"', 'Hauptpreis', 1, 'Zone A · Bühne', 'H-01', 'Zweirad Hilbers', 'Damen/Herren, 7-Gang, Akku 500 Wh'],
  ['Tablet 11"', 'Hauptpreis', 1, 'Zone A · Kiste 1', 'H-02', 'Elektro Brinkmann', '128 GB, inkl. Hülle'],
  ['Wochenende Nordsee für 2', 'Hauptpreis', 1, 'Zone A · Umschlag', 'H-03', 'Reisebüro Emsland', '2 Nächte inkl. Frühstück'],
  ['Familien-Ticket Freizeitpark', 'Hauptpreis', 2, 'Zone A · Umschlag', 'H-04', 'Sparkasse', '2 Erw. + 2 Kinder'],
  ['Bluetooth-Lautsprecher', 'Mittelpreis', 3, 'Zone B · Kiste 2', 'M-01', 'Elektro Brinkmann', ''],
  ['Kinogutschein (2 Pers.)', 'Mittelpreis', 6, 'Zone B · Umschlag', 'M-02', 'Kino am Markt', ''],
  ['Pizza-Gutschein 25 €', 'Mittelpreis', 5, 'Zone B · Umschlag', 'M-03', 'Pizzeria Da Gino', ''],
  ['Fußball (Größe 5)', 'Mittelpreis', 4, 'Zone B · Netz', 'M-04', 'SV Blau-Weiß', ''],
  ['Gesellschaftsspiel', 'Mittelpreis', 5, 'Zone B · Regal', 'M-05', 'Spielwaren Kuhl', ''],
  ['Eis-Gutschein', 'Kleinpreis', 25, 'Zone C · Kiste 4', 'K-01', 'Eiscafé Venezia', ''],
  ['Schlüsselanhänger', 'Kleinpreis', 30, 'Zone C · Kiste 5', 'K-02', '', ''],
  ['Malbuch + Stifte', 'Kleinpreis', 20, 'Zone C · Kiste 6', 'K-03', 'Buchhandlung Lesezeit', ''],
  ['Brezel-Gutschein', 'Kleinpreis', 30, 'Zone C · Kiste 4', 'K-04', 'Bäckerei Többen', ''],
];

const TICKETS_PER_COLOR = 100;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function loadDemo(opts) {
  const r = db.transaction(() => build(opts))();
  T.changed();
  return r;
}

function build({ simulate = true } = {}) {
  db.transaction(() => {
    for (const t of ['audit_logs', 'event_log', 'sales_logs', 'wheel_spins', 'devices', 'tickets', 'prizes', 'colors', 'categories']) db.prepare(`DELETE FROM ${t}`).run();
    const ic = db.prepare('INSERT INTO colors (name, hex, sort_order) VALUES (?,?,?)');
    COLORS.forEach(([n, h], i) => ic.run(n, h, i));
    const ik = db.prepare('INSERT INTO categories (name, rank, show_on_display, requires_check) VALUES (?,?,?,?)');
    CATS.forEach((c) => ik.run(...c));
    setSetting('event_name', 'Demo-Schulfest');
    setSetting('consolation_enabled', '1');
    setSetting('consolation_threshold', '5');
    setSetting('rush_enabled', '0');
    setSetting('rush_text', 'ENDSPURT! Nur noch {hauptpreise} Hauptpreise & {mittelpreise} Mittelpreise im Topf – jetzt Lose sichern!');
  })();

  const cat = Object.fromEntries(db.prepare('SELECT name, id FROM categories').all().map((c) => [c.name, c.id]));
  const colorIds = db.prepare('SELECT id FROM colors ORDER BY sort_order').all().map((c) => c.id);
  const ids = {};
  for (const [title, k, quantity, location, tag, sponsor_name, description] of PRIZES) {
    ids[title] = T.createPrize({ title, category_id: cat[k], quantity, location, tag, sponsor_name, description }, {});
  }
  T.bulkGenerate({ colorIds, from: 1, to: TICKETS_PER_COLOR });
  // Ein Hauptpreis fest auf ein "Glückslos" (zeigt die feste Zuweisung), Rest zufällig
  T.assignFixed({ prizeId: ids['E-Bike City 28"'], colorId: colorIds[0], number: 77 });
  T.distributeRandom({ colorIds, blanksRemain: 0 });

  if (simulate) simulateActivity(colorIds);
  db.prepare('DELETE FROM event_log WHERE type LIKE ?').run('admin_%');
  return { prizes: PRIZES.length, tickets: colorIds.length * TICKETS_PER_COLOR };
}

// Etwas Betrieb vortäuschen, damit Übersicht, Beamer und Bericht nicht leer sind
function simulateActivity(colorIds) {
  const open = db.prepare("SELECT t.id, t.color_id, t.number, t.prize_id, k.requires_check FROM tickets t LEFT JOIN prizes p ON p.id = t.prize_id LEFT JOIN categories k ON k.id = p.category_id WHERE t.status = 'open'").all();
  // keine Hauptpreise vorwegnehmen – die sollen in der Demo noch gezogen werden können
  const pool = open.filter((t) => !t.requires_check).sort(() => Math.random() - 0.5).slice(0, 60);
  const startMs = Date.now() - 90 * 60e3;
  pool.forEach((t, i) => {
    const station = pick([1, 2, 3, 4, 5]);
    const ts = new Date(startMs + i * 80e3).toISOString();
    T.redeem({ colorId: t.color_id, number: t.number }, 'stand', station);
    db.prepare('UPDATE tickets SET redeemed_at = ? WHERE id = ?').run(ts, t.id);
    if (t.prize_id && Math.random() < 0.8) {
      T.issue(t.id, 'stand', station);
      db.prepare('UPDATE tickets SET issued_at = ? WHERE id = ?').run(new Date(startMs + i * 80e3 + 60e3).toISOString(), t.id);
    }
  });
  db.prepare("UPDATE event_log SET ts = COALESCE((SELECT CASE WHEN event_log.type = 'issue' THEN issued_at ELSE redeemed_at END FROM tickets WHERE id = event_log.ticket_id), ts) WHERE type IN ('redeem_win','redeem_blank','issue')").run();
}

module.exports = { loadDemo };
