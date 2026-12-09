// Testlauf-Simulator: spielt ein Schulfest im Zeitraffer nach, um vorher zu sehen,
// ob Server, Proxy und WLAN durchhalten.
//
// Simuliert:  N Besucher über M Minuten. Jeder kauft Lose an einer Handy-Kasse und
//             löst sie am Stand ein; Gewinne werden ausgegeben. Dazu laufen
//             Live-Verbindungen wie Beamer, Stände und Losraum.
// Misst:      Antwortzeiten (Median, 95 %, Max) je Aktion, Fehler, Durchsatz, ob die
//             Live-Verbindungen halten.
//
// ACHTUNG: schreibt echte Daten (Verkäufe, Einlösungen). Vorher im Admin ein DB-Backup
// ziehen und es danach über "Backup einspielen" zurückholen, oder gegen eine Testkopie laufen lassen.
//
//   node scripts/simulate.mjs --url http://localhost:4401 --pin 1357 --visitors 200 --minutes 10
//   Optionen: --live 6 (Live-Verbindungen)  --stations 3  --force (für nicht-lokale Adressen)
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : def; };
const BASE = String(arg('url', process.env.BASE || 'http://localhost:3001')).replace(/\/$/, '');
const PIN = arg('pin', process.env.STAND_PIN);
const VISITORS = Number(arg('visitors', 200));
const MINUTES = Number(arg('minutes', 10));
const LIVE = Number(arg('live', 6));
const STATIONS = Number(arg('stations', 3));
if (!PIN) { console.error('Bitte --pin <Stand-PIN> angeben.'); process.exit(1); }
const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|[\w-]+\.(localhost|test))(:\d+)?$/i.test(BASE);
if (!local && !process.argv.includes('--force')) {
  console.error(`${BASE} ist keine lokale Adresse. Der Simulator schreibt echte Daten.\nVorher ein DB-Backup ziehen, dann mit --force starten.`);
  process.exit(1);
}

const stats = new Map(); // Aktion -> { ms: [], errors: 0, codes: {} }
const rec = (name, ms, ok, code) => {
  const s = stats.get(name) || { ms: [], errors: 0, codes: {} };
  s.ms.push(ms); if (!ok) { s.errors += 1; s.codes[code] = (s.codes[code] || 0) + 1; }
  stats.set(name, s);
};
let cookie = '';
async function call(name, path, { method = 'GET', body, station } = {}) {
  const t = performance.now();
  try {
    const r = await fetch(BASE + path, {
      method, signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE, ...(station ? { 'X-Station': String(station) } : {}) },
      body: body && JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    rec(name, performance.now() - t, r.ok, r.status);
    return { ok: r.ok, status: r.status, data };
  } catch (e) {
    rec(name, performance.now() - t, false, e.name === 'TimeoutError' ? 'Timeout' : 'Netz');
    return { ok: false, status: 0, data: {} };
  }
}

// --- Anmelden + Daten holen ------------------------------------------------------------------
const lr = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ pin: PIN }) });
cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
if (lr.status !== 200 || !cookie) { console.error(`Anmeldung fehlgeschlagen (${lr.status}). PIN richtig?`); process.exit(1); }
const colors = (await call('Farben laden', '/api/colors')).data;
const pool = (Array.isArray(colors) ? colors : []).flatMap((c) => (c.min_number ? [{ id: c.id, min: c.min_number, max: c.max_number }] : []));
if (!pool.length) { console.error('Keine Lose angelegt, nichts zu simulieren.'); process.exit(1); }
const packages = (await call('Pakete laden', '/api/sales/config?device=simulator-0001')).data.packages || [];

// --- Live-Verbindungen (Beamer, Stände) ---------------------------------------------------------
const liveStats = { open: 0, drops: 0, events: 0 };
const ctrls = [];
async function openLive(i) {
  const ctl = new AbortController(); ctrls.push(ctl);
  const channel = i % 2 ? 'staff' : 'public';
  while (!ctl.signal.aborted) {
    try {
      const r = await fetch(`${BASE}/api/events?channel=${channel}`, { headers: { Cookie: cookie, Accept: 'text/event-stream' }, signal: ctl.signal });
      liveStats.open += 1;
      const dec = new TextDecoder();
      for await (const chunk of r.body) liveStats.events += (dec.decode(chunk).match(/^event:/gm) || []).length;
    } catch { if (ctl.signal.aborted) return; }
    if (!ctl.signal.aborted) { liveStats.drops += 1; await new Promise((ok) => setTimeout(ok, 3000)); }
  }
}
for (let i = 0; i < LIVE; i++) openLive(i);

// --- Ein Besucher --------------------------------------------------------------------------------
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let redeemed = 0, wins = 0, issued = 0, repeats = 0, sold = 0;
async function visitor(i) {
  const station = 1 + (i % STATIONS);
  const n = [1, 1, 3, 6, 6, 10, 15][rnd(0, 6)];
  if (packages.length) {
    const r = await call('Los-Verkauf', '/api/sales', { method: 'POST', body: { tickets: n, deviceId: `simulator-${String(1 + (i % 3)).padStart(4, '0')}`, deviceName: `Simulator ${1 + (i % 3)}` } });
    if (r.ok) sold += r.data.sale?.tickets || 0;
  }
  await sleep(rnd(500, 4000));           // Weg zum Stand
  for (let k = 0; k < Math.min(n, 6); k++) {
    const c = pool[rnd(0, pool.length - 1)];
    const r = await call('Los prüfen', '/api/redeem', { method: 'POST', body: { colorId: c.id, number: rnd(c.min, c.max) }, station });
    if (r.data.result === 'win' || r.data.result === 'blank') redeemed += 1;
    if (r.data.result === 'repeat') repeats += 1;
    if (r.data.result === 'win') {
      wins += 1;
      if (!r.data.ticket.requires_check) {
        await sleep(rnd(300, 1500));
        const x = await call('Preis ausgeben', `/api/tickets/${r.data.ticket.id}/issue`, { method: 'POST', station });
        if (x.ok) issued += 1;
      }
    }
    await sleep(rnd(200, 900));          // Tippen am Tablet
  }
  if (Math.random() < 0.3) await call('Abholliste', '/api/pickups');
}

// --- Ablauf -----------------------------------------------------------------------------------------
console.log(`Simuliere ${VISITORS} Besucher in ${MINUTES} Min. gegen ${BASE} (${STATIONS} Stände, ${LIVE} Live-Verbindungen) …`);
const t0 = Date.now(); const span = MINUTES * 60e3; const running = [];
const ticker = setInterval(() => {
  const p = Math.min(100, Math.round(((Date.now() - t0) / span) * 100));
  process.stdout.write(`\r${p} % · eingelöst ${redeemed} · Gewinne ${wins} · verkauft ${sold} · Live ${liveStats.open - liveStats.drops}/${LIVE}   `);
}, 1000);
for (let i = 0; i < VISITORS; i++) {
  // Ankünfte mit Ansturm in der Mitte (Glockenkurve)
  const u = (Math.random() + Math.random() + Math.random()) / 3;
  running.push(sleep(u * span).then(() => visitor(i)));
}
await Promise.all(running);
clearInterval(ticker);
for (const c of ctrls) c.abort();
const secs = (Date.now() - t0) / 1000;

// --- Ergebnis -----------------------------------------------------------------------------------------
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
console.log('\n\nAktion              Anzahl   Median   95 %     Max      Fehler');
let total = 0, errs = 0;
for (const [name, s] of stats) {
  total += s.ms.length; errs += s.errors;
  console.log(`${name.padEnd(20)}${String(s.ms.length).padStart(6)}${`${Math.round(q(s.ms, 0.5))} ms`.padStart(9)}${`${Math.round(q(s.ms, 0.95))} ms`.padStart(9)}${`${Math.round(Math.max(...s.ms))} ms`.padStart(9)}   ${s.errors ? `${s.errors} ${JSON.stringify(s.codes)}` : '0'}`);
}
const slow = [...stats.values()].some((s) => q(s.ms, 0.95) > 1000);
console.log(`\n${total} Anfragen in ${Math.round(secs)} s (${(total / secs).toFixed(1)}/s) · ${redeemed} eingelöst · ${wins} Gewinne · ${issued} ausgegeben · ${repeats} Doppel-Versuche · ${sold} Lose verkauft`);
console.log(`Live-Verbindungen: ${LIVE} geöffnet, ${liveStats.drops} Abbrüche, ${liveStats.events} Events empfangen`);
console.log(errs ? `\n✘ ${errs} Fehler. Siehe Tabelle oben und /status.` : slow ? '\n⚠ Keine Fehler, aber manche Antworten über 1 s. WLAN/Server beobachten.' : '\n✔ Alles flüssig: keine Fehler, 95 % der Antworten unter 1 s.');
console.log('Danach: im Admin das vorher gezogene Backup wieder einspielen.');
process.exit(errs ? 1 : 0);
