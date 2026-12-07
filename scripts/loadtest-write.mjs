// Last- und Konsistenztest für Buchungen (Einlösen/Ausgeben) und Los-Verkäufe.
// ACHTUNG: schreibt echte Daten. Nur gegen Demo/Testlauf verwenden, danach "Testdaten zurücksetzen".
//   $env:BASE='http://localhost:3001'; $env:STAND_PIN='1357'; node scripts/loadtest-write.mjs
const BASE = process.env.BASE || 'http://localhost:3001';
const PIN = process.env.STAND_PIN;
if (!PIN) { console.error('STAND_PIN fehlt'); process.exit(1); }

const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);
let cookie = '';
async function call(path, { method = 'GET', body, station } = {}) {
  const t = performance.now();
  const r = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE, ...(station ? { 'X-Station': String(station) } : {}) },
    body: body && JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, ms: performance.now() - t };
}

// Anmelden
const lr = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ pin: PIN }) });
cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
if (lr.status !== 200 || !cookie) { console.error('Login fehlgeschlagen', lr.status); process.exit(1); }
const colors = (await call('/api/colors')).data;
const colorIds = (Array.isArray(colors) ? colors : colors.colors || []).map((c) => c.id);
const pk = (await call('/api/sales/config?device=loadtest')).data.packages;
console.log(`Ziel ${BASE} · Farben ${colorIds.length} · Pakete ${pk.length}`);

// --- 1) Race: 30× dasselbe Los gleichzeitig einlösen, dann 30× gleichzeitig ausgeben ---------
async function race() {
  for (let tries = 0; tries < 200; tries++) {
    const colorId = colorIds[tries % colorIds.length]; const number = 1 + Math.floor(Math.random() * 100);
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => call('/api/redeem', { method: 'POST', body: { colorId, number }, station: 1 + (i % 5) })));
    const kinds = rs.map((r) => r.data.result);
    const firsts = kinds.filter((k) => k === 'win' || k === 'blank').length;
    if (firsts === 0) continue; // Los war schon eingelöst – nächstes probieren
    const win = rs.find((r) => r.data.result === 'win');
    console.log(`Race Einlösen: ${firsts} Erst-Einlösung(en), ${kinds.filter((k) => k === 'repeat').length} als "bereits eingelöst" erkannt ${firsts === 1 ? '✔' : '✘ DOPPELT!'}`);
    if (!win || win.data.ticket.requires_check) continue;
    const is = await Promise.all(Array.from({ length: 30 }, () => call(`/api/tickets/${win.data.ticket.id}/issue`, { method: 'POST', station: 2 })));
    const ok = is.filter((r) => r.status === 200).length;
    console.log(`Race Ausgeben: ${ok}× erfolgreich, ${is.filter((r) => r.status === 409).length}× abgelehnt ${ok === 1 ? '✔' : '✘ DOPPELT!'}`);
    return;
  }
}
await race();

// --- 2) Durchsatz: Kassen lösen ein + geben aus, Handys verkaufen -------------------------
async function stage(kassen, verkauf, secs) {
  const lat = { redeem: [], issue: [], sale: [] }; const codes = {}; let errs = 0; let sold = 0; let soldCents = 0;
  const end = Date.now() + secs * 1000;
  const kasse = async (w) => {
    while (Date.now() < end) {
      try {
        const colorId = colorIds[Math.floor(Math.random() * colorIds.length)]; const number = 1 + Math.floor(Math.random() * 100);
        const r = await call('/api/redeem', { method: 'POST', body: { colorId, number }, station: 1 + (w % 5) });
        codes[r.status] = (codes[r.status] || 0) + 1; lat.redeem.push(r.ms);
        if (r.data.result === 'win' && !r.data.ticket.requires_check) {
          const i = await call(`/api/tickets/${r.data.ticket.id}/issue`, { method: 'POST', station: 1 + (w % 5) });
          codes[i.status] = (codes[i.status] || 0) + 1; lat.issue.push(i.ms);
        }
      } catch { errs++; }
    }
  };
  const handy = async (w) => {
    while (Date.now() < end) {
      try {
        const p = pk[Math.floor(Math.random() * pk.length)]; const qty = 1 + Math.floor(Math.random() * 3);
        const r = await call('/api/sales', { method: 'POST', body: { items: [{ count: p.count, qty }], given_cents: p.price_cents * qty + 500, deviceId: `loadtest-${w}`, deviceName: `Last ${w}` } });
        codes[r.status] = (codes[r.status] || 0) + 1; lat.sale.push(r.ms);
        if (r.status === 200) { sold++; soldCents += r.data.sale.amount_cents; }
      } catch { errs++; }
    }
  };
  await Promise.all([...Array.from({ length: kassen }, (_, i) => kasse(i)), ...Array.from({ length: verkauf }, (_, i) => handy(i))]);
  const f = (a) => { a.sort((x, y) => x - y); return `${a.length} (p50 ${pct(a, .5).toFixed(0)} / p95 ${pct(a, .95).toFixed(0)} ms)`; };
  const total = lat.redeem.length + lat.issue.length + lat.sale.length;
  console.log(`Kassen ${String(kassen).padStart(2)} + Handys ${String(verkauf).padStart(2)}: ${(total / secs).toFixed(0)} Buchungen/s · Einlösen ${f(lat.redeem)} · Ausgeben ${f(lat.issue)} · Verkauf ${f(lat.sale)} · Codes ${JSON.stringify(codes)} · Fehler ${errs}`);
  return { sold, soldCents };
}

let sold = 0; let soldCents = 0;
for (const [k, v, s] of [[5, 3, 20], [20, 10, 20], [50, 25, 20]]) {
  const r = await stage(k, v, s); sold += r.sold; soldCents += r.soldCents;
}

// --- 3) Konsistenz der Verkäufe -----------------------------------------------------------
const mine = await Promise.all(Array.from({ length: 25 }, (_, w) => call(`/api/sales/config?device=loadtest-${w}`)));
const serverCents = mine.reduce((n, r) => n + r.data.mine.amount_cents, 0);
const serverSales = mine.reduce((n, r) => n + r.data.mine.sales, 0);
console.log(`Verkäufe: Client ${sold} / ${(soldCents / 100).toFixed(2)} € · Server ${serverSales} / ${(serverCents / 100).toFixed(2)} € ${sold === serverSales && soldCents === serverCents ? '✔' : '✘ ABWEICHUNG'}`);
