import { $, $$, api, esc, toast, live, onColor, fmtTime, fmtDateTime, logout, ago } from './common.js';

const cache = { colors: [], categories: [], prizes: [], stats: null };
const isTouch = matchMedia('(pointer: coarse)').matches;

// iOS-Tastatur zähmen: Zahlenfelder mit Ziffernblock, keine Autokorrektur/Großschreibung bei Codes & Nummern
function tuneInputs(root = document) {
  for (const i of $$('input', root)) {
    if (i.dataset.tuned) continue;
    i.dataset.tuned = '1';
    if (i.type === 'number') { i.setAttribute('inputmode', 'numeric'); i.setAttribute('pattern', '[0-9]*'); }
    if (i.type === 'number' || i.classList.contains('mono') || i.hasAttribute('data-hex')) {
      i.setAttribute('autocapitalize', 'off'); i.setAttribute('autocorrect', 'off'); i.setAttribute('spellcheck', 'false'); i.setAttribute('autocomplete', 'off');
    }
    if (i.hasAttribute('data-hex')) i.setAttribute('inputmode', 'text');
  }
}
new MutationObserver(() => tuneInputs()).observe(document.body, { childList: true, subtree: true });
const pct = (x) => `${Math.round(x * 1000) / 10} %`.replace('.', ',');
const ticketTag = (t) => `<span class="tk"><span class="dot" style="background:${esc(t.color_hex)}"></span>${esc(t.color_name)} ${t.number}</span>`;
const STATUS = { open: ['Offen', ''], won: ['Gewinn – nicht abgeholt', 'chip--won'], issued: ['Ausgegeben', 'chip--issued'], blank: ['Niete', 'chip--blank'] };
const statusChip = (s) => `<span class="chip ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const colorChecks = (name, checkedAll = true) => cache.colors.map((c) => `
  <label class="color-check" style="--c:${esc(c.hex)};--on:${onColor(c.hex)}">
    <input type="checkbox" name="${name}" value="${c.id}" ${checkedAll ? 'checked' : ''}><span>${esc(c.name)}</span>
  </label>`).join('');
const checked = (form, name) => $$(`input[name="${name}"]:checked`, form).map((i) => Number(i.value));

// --- Bestätigungsdialog ------------------------------------------------------------
function confirmDlg(title, text, { word = false, pin = false, okLabel = 'Ja, ausführen' } = {}) {
  const dlg = $('#confirmDlg');
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmOk').textContent = okLabel;
  $('#confirmWordWrap').hidden = !word;
  $('#confirmWord').value = '';
  $('#confirmPinWrap').hidden = !pin;
  $('#confirmPin').value = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return resolve(false);
    if (pin) return resolve({ word: $('#confirmWord').value.trim(), pin: $('#confirmPin').value.trim() });
    resolve(word ? $('#confirmWord').value.trim() : true);
  }, { once: true }));
}

async function run(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg); return r; }
  catch (e) { toast(e.message, 'error', 5000); return null; }
}

// ============================================================================
// 01 Übersicht
// ============================================================================
const eur = (c) => `${(Number(c || 0) / 100).toFixed(2).replace('.', ',')} €`;
let devState = null; let devOffset = 0;
// Warum kein Akkustand? (Browser geben ihn nur über HTTPS, Safari/iOS nie)
const batNote = (d) => (/iPhone|iPad|Macintosh.*Safari/.test(d.user_agent || '') && !/Chrome|CriOS|Edg/.test(d.user_agent || '') ? 'iOS/Safari meldet keinen Akku'
  : d.battery_note === 'nohttps' ? 'nur über HTTPS'
  : d.battery_note === 'unsupported' ? 'Browser kann es nicht'
  : 'k. A.');
function renderDevices() {
  const el = $('#devices'); if (!el || !devState) return;
  const now = Date.now() + devOffset;
  const label = { ausgabe: 'Ausgabe', verkauf: 'Verkauf', admin: 'Admin', display: 'Beamer' };
  el.innerHTML = devState.devices.length ? devState.devices.map((d) => {
    const age = (now - new Date(d.last_seen)) / 1000;
    const on = age <= 30;
    const bat = d.battery === null ? null : Math.round(d.battery * 100);
    return `<article class="dev ${on ? 'is-on' : 'is-off'} ${bat !== null && bat < 20 && !d.charging ? 'is-low' : ''}">
      <header><i class="dev__dot"></i><b>${esc(d.name || label[d.mode] || 'Gerät')}</b><small>${label[d.mode] || esc(d.mode)}</small></header>
      <p class="dev__bat">${bat === null ? `<span class="muted" title="${esc(batNote(d))}">Akku: ${esc(batNote(d))}</span>` : `<span class="bat"><i style="width:${bat}%"></i></span><b class="mono">${bat} %</b>${d.charging ? ' ⚡' : ''}`}</p>
      <p class="dev__meta">${on ? 'online' : `offline seit ${ago(d.last_seen)}`}${d.last_action ? ` · Aktion ${ago(d.last_action)}` : ''}</p>
      ${on ? '' : `<button class="dev__x" data-forget="${esc(d.id)}" aria-label="Gerät ausblenden">×</button>`}
    </article>`;
  }).join('') : '<p class="muted dev-empty">Noch keine Geräte gemeldet. Ausgabe-iPads und Verkaufs-Handys erscheinen hier automatisch.</p>';
}
async function loadDevices() {
  devState = await api('/api/admin/devices');
  devOffset = new Date(devState.serverTime) - Date.now();
  renderDevices();
}
setInterval(renderDevices, 5000);

function renderSales(x) {
  const k = $('#kpiSales'); if (k) k.querySelector('b').textContent = eur(x.amount_cents);
  const c = $('#salesCard'); if (!c) return;
  c.innerHTML = `<h2>Los-Verkauf</h2><p class="muted">${x.sales} Verkäufe · ${x.tickets} Lose${x.voided.n ? ` · ${x.voided.n} storniert` : ''}</p>
    <p class="sales-total mono">${eur(x.amount_cents)}</p>
    <div class="table-wrap"><table><thead><tr><th>Gerät</th><th>Verkäufe</th><th>Lose</th><th>Umsatz</th></tr></thead><tbody>
    ${x.byDevice.map((d) => `<tr><td>${esc(d.name)}</td><td class="mono">${d.sales}</td><td class="mono">${d.tickets}</td><td class="mono">${eur(d.amount_cents)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Noch keine Verkäufe. Handys: /verkauf öffnen.</td></tr>'}
    </tbody></table></div>`;
}
const loadSales = async () => renderSales(await api('/api/admin/sales'));

// --- Verkaufsübersicht (eigener Bereich) ------------------------------------------------
let salesDevice = '';
async function renderSalesTab() {
  const q = new URLSearchParams({ limit: 300, ...(salesDevice ? { device: salesDevice } : {}) });
  const [o, cash] = await Promise.all([api(`/api/admin/sales/overview?${q}`), api('/api/admin/cash').catch(() => [])]);
  const t = o.totals;
  const maxH = Math.max(1, ...o.hours.map((h) => h.amount_cents));
  const devName = (id) => o.devices.find((d) => d.id === id)?.name || 'unbenannt';
  const items = (s) => s.items.map((i) => `${i.qty}× ${i.count}`).join(' + ') || '–';
  $('#tab-sales').innerHTML = `
    <header class="page-head">
      <div><p class="kicker"><span class="live is-on">Live</span></p><h1>Verkauf</h1><p class="muted">Alle Los-Verkäufe der Handy-Kassen, live aktualisiert.</p></div>
      <div class="actions"><a class="btn" href="/api/admin/export/sales">CSV Verkäufe</a></div>
    </header>
    <div class="kpis">
      <div class="kpi kpi--gold"><b>${eur(t.amount_cents)}</b><span>Umsatz</span></div>
      <div class="kpi"><b>${t.sales}</b><span>Verkäufe</span></div>
      <div class="kpi"><b>${t.tickets}</b><span>Lose verkauft</span></div>
      <div class="kpi"><b>${eur(t.avg_cents)}</b><span>Ø pro Verkauf</span></div>
      <div class="kpi ${t.voided ? 'kpi--warn' : ''}"><b>${t.voided}</b><span>Storniert (${eur(t.voided_cents)})</span></div>
    </div>
    <div class="grid grid--2">
      <section class="card">
        <h2>Pro Gerät</h2><p class="muted">Tippen filtert die Liste unten.</p>
        <div class="table-wrap"><table><thead><tr><th>Gerät</th><th class="num">Verk.</th><th class="num">Lose</th><th class="num">Umsatz</th><th class="num">Storno</th></tr></thead><tbody>
        ${o.devices.map((d) => `<tr class="sales-dev ${salesDevice === d.id ? 'is-on' : ''}" data-dev="${esc(d.id)}" tabindex="0"><td><b>${esc(d.name)}</b><br><small class="muted">${fmtTime(d.first)}–${fmtTime(d.last)}</small></td><td class="num">${d.sales}</td><td class="num">${d.tickets}</td><td class="num">${eur(d.amount_cents)}</td><td class="num">${d.voided || ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Noch keine Verkäufe.</td></tr>'}
        </tbody></table></div>
      </section>
      <section class="card">
        <h2>Pro Paket</h2><p class="muted">Welche Staffel wie oft verkauft wurde.</p>
        <div class="table-wrap"><table><thead><tr><th>Paket</th><th class="num">Anzahl</th><th class="num">Lose</th><th class="num">Umsatz</th></tr></thead><tbody>
        ${o.packages.map((p) => `<tr><td><b>${p.count} ${p.count === 1 ? 'Los' : 'Lose'}</b></td><td class="num">${p.qty}×</td><td class="num">${p.qty * p.count}</td><td class="num">${eur(p.amount_cents)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">–</td></tr>'}
        </tbody></table></div>
        <p class="muted" style="margin-top:12px">Bar gegeben ${eur(t.given_cents)} · Rückgeld ${eur(t.change_cents)}</p>
      </section>
      <section class="card" style="grid-column:1/-1">
        <h2>Wechselgeld-Kassen</h2><p class="muted">Startbestand + Verkäufe = Soll. Gezählt wird am Handy unter dem Kassen-Symbol.</p>
        <div class="table-wrap"><table><thead><tr><th>Gerät</th><th class="num">Start</th><th class="num">Verkäufe</th><th class="num">Soll</th><th class="num">Gezählt</th><th class="num">Differenz</th></tr></thead><tbody>
        ${cash.map((c) => `<tr><td><b>${esc(c.device_name || 'unbenannt')}</b>${c.counted_at ? `<br><small class="muted">gezählt ${fmtTime(c.counted_at)}</small>` : ''}</td><td class="num">${eur(c.float_cents)}</td><td class="num">${eur(c.mine.amount_cents)}</td><td class="num"><b>${eur(c.expected_cents)}</b></td><td class="num">${c.counted_cents === null ? '–' : eur(c.counted_cents)}</td><td class="num" style="color:${c.diff_cents === null ? 'inherit' : c.diff_cents === 0 ? 'var(--ok)' : 'var(--danger)'};font-weight:800">${c.diff_cents === null ? '–' : (c.diff_cents > 0 ? '+' : '') + eur(c.diff_cents)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Noch keine Kasse eingerichtet.</td></tr>'}
        </tbody></table></div>
      </section>
      <section class="card" style="grid-column:1/-1">
        <h2>Umsatz pro Stunde</h2>
        ${o.hours.length ? `<div class="hours sales-hours">${o.hours.map((h) => `<div title="${h.sales} Verkäufe · ${h.tickets} Lose · ${eur(h.amount_cents)}"><em class="mono">${Math.round(h.amount_cents / 100)} €</em><i style="height:${Math.max(2, h.amount_cents / maxH * 100)}%"></i><small>${String(h.hour).padStart(2, '0')}</small></div>`).join('')}</div>` : '<p class="muted">Noch keine Daten.</p>'}
      </section>
      <section class="card" style="grid-column:1/-1">
        <div class="sales-list-head"><h2>Letzte Verkäufe${salesDevice ? ` · ${esc(devName(salesDevice))}` : ''}</h2>${salesDevice ? '<button class="btn btn--sm" data-dev-clear>Filter aufheben</button>' : ''}</div>
        <div class="table-wrap sales-list"><table><thead><tr><th>Nr.</th><th>Zeit</th><th>Gerät</th><th>Pakete</th><th class="num">Lose</th><th class="num">Betrag</th><th class="num">Gegeben</th><th class="num">Rückgeld</th><th></th></tr></thead><tbody>
        ${o.list.map((s) => `<tr class="${s.voided_at ? 'is-void' : ''}"><td class="mono">#${s.id}</td><td class="mono">${fmtTime(s.ts)}</td><td>${esc(s.device_name || '–')}</td><td class="mono">${items(s)}</td><td class="num">${s.tickets}</td><td class="num"><b>${eur(s.amount_cents)}</b></td><td class="num">${s.given_cents === null ? '–' : eur(s.given_cents)}</td><td class="num">${s.change_cents === null ? '–' : eur(s.change_cents)}</td>
          <td>${s.voided_at ? `<span class="chip">storniert ${fmtTime(s.voided_at)}</span>` : `<button class="btn btn--sm btn--ghost" data-void="${s.id}">Storno</button>`}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">Keine Verkäufe.</td></tr>'}
        </tbody></table></div>
        ${o.list.length >= 300 ? '<p class="muted" style="margin-top:8px">Es werden die letzten 300 angezeigt – alle stehen im CSV.</p>' : ''}
      </section>
    </div>`;
  const tab = $('#tab-sales');
  const pickDev = (row) => { salesDevice = salesDevice === row.dataset.dev ? '' : row.dataset.dev; renderSalesTab(); };
  tab.onclick = async (e) => {
    const row = e.target.closest('[data-dev]'); if (row) return pickDev(row);
    if (e.target.closest('[data-dev-clear]')) { salesDevice = ''; return renderSalesTab(); }
    const v = e.target.closest('[data-void]');
    if (v && await confirmDlg('Verkauf stornieren?', `Verkauf #${v.dataset.void} wird storniert und aus dem Umsatz genommen. Das steht im Audit-Log.`, { okLabel: 'Stornieren' })) {
      if (await run(() => api(`/api/admin/sales/${v.dataset.void}/void`, { method: 'POST' }), 'Verkauf storniert')) renderSalesTab();
    }
  };
  tab.onkeydown = (e) => { const row = e.target.closest?.('[data-dev]'); if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pickDev(row); } };
}

async function renderDashboard() {
  const s = cache.stats = await api('/api/stats');
  if (!music) loadMusic();
  const t = s.tickets;
  const remaining = s.categories.reduce((n, c) => n + c.remaining, 0);
  const maxHour = Math.max(1, ...s.hourly.map((h) => h.n));
  const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  const firstHour = s.hourly.length ? Math.max(0, Number(s.hourly[0].hour) - 1) : 8;
  const visibleHours = hours.slice(Math.min(firstHour, 14), Math.min(24, Math.max(firstHour + 10, Number(s.hourly.at(-1)?.hour ?? 0) + 2)));
  const hourMap = Object.fromEntries(s.hourly.map((h) => [h.hour, h.n]));

  $('#tab-dashboard').innerHTML = `
    <header class="page-head">
      <div><p class="kicker"><span class="live is-on">Live</span></p><h1>Übersicht</h1></div>
      <div class="actions">
        <a class="btn btn--sm" href="/api/admin/export/tickets" download>CSV Lose</a>
        <a class="btn btn--sm" href="/admin/wins/print?print=1" target="_blank" rel="noopener">PDF Gewinnliste</a>
        <a class="btn btn--sm" href="/api/admin/export/prizes" download>CSV Preise</a>
        <a class="btn btn--sm" href="/api/admin/export/log" download>CSV Protokoll</a>
        <a class="btn btn--sm btn--gold" href="/admin/report?print=1" target="_blank" rel="noopener">Abschlussbericht erstellen (PDF)</a>
        <a class="btn btn--sm" href="/admin/qr-sign" target="_blank" rel="noopener">QR-Code-Schild drucken</a>
        <a class="btn btn--sm" href="/api/admin/backup" download>DB-Backup</a>
      </div>
    </header>
    <section class="devices" id="devices" aria-label="Geräte-Monitor"></section>
    <section class="card music" id="musicCard">${musicHtml()}</section>
    <section class="card soundboard">
      <div class="soundboard__head"><h2>Soundboard (Beamer)</h2><p class="muted">Spielt den Ton direkt am Beamer-PC. Dort einmal „Audio aktivieren" klicken.</p></div>
      <div class="soundboard__btns">
        <button class="sb" data-sound="drumroll"><span>🥁</span>Trommelwirbel</button>
        <button class="sb" data-sound="fanfare"><span>🎺</span>Applaus / Fanfare</button>
        <button class="sb" data-sound="gong"><span>🔔</span>Gong (Durchsage)</button>
        <button class="sb" data-sound="trombone"><span>😢</span>Sad Trombone</button>
      </div>
    </section>
    ${s.missingTotal > 0 ? `<p class="notice notice--danger" style="margin-bottom:20px"><b>${s.missingTotal} Preis-Exemplar(e) als fehlend / zu prüfen markiert</b> (nach Notfall-Tausch). <a href="#prizes">Bei den Preisen prüfen →</a></p>` : ''}
    ${s.unassignedUnits > 0 ? `<p class="notice" style="margin-bottom:20px">${s.unassignedUnits} Preis-Exemplar(e) sind noch keinem Los zugewiesen. <a href="#assign">Jetzt verteilen →</a></p>` : ''}
    <div class="kpis">
      <div class="kpi"><b>${t.total}</b><span>Lose angelegt</span></div>
      <div class="kpi kpi--ink"><b>${t.redeemed}</b><span>eingelöst (${t.total ? pct(t.redeemed / t.total) : '0 %'})</span></div>
      <div class="kpi kpi--gold"><b>${t.won + t.issued}</b><span>Gewinne gezogen</span></div>
      <div class="kpi"><b>${pct(s.blankRate)}</b><span>Nieten-Quote (geplant ${pct(s.plannedBlankRate)})</span></div>
      <div class="kpi ${t.won ? 'kpi--warn' : ''}"><b>${t.won}</b><span>Abholung offen</span></div>
      <div class="kpi"><b>${remaining}</b><span>Preise noch im Topf</span></div>
      <div class="kpi kpi--ok" id="kpiSales"><b>–</b><span>Umsatz Los-Verkauf</span></div>
    </div>
    <div class="grid grid--2">
      <section class="card rush-card ${s.rush.enabled ? 'is-on' : ''}" style="grid-column:1/-1">
        <div class="rush-card__head">
          <div><h2>Endspurt-Modus</h2><p class="muted">Zeigt ein animiertes Banner live auf dem Beamer. Platzhalter: <code>{hauptpreise}</code>, <code>{mittelpreise}</code>.</p></div>
          <label class="toggle"><input type="checkbox" id="rushOn" ${s.rush.enabled ? 'checked' : ''}><span></span><b>${s.rush.enabled ? 'AN' : 'AUS'}</b></label>
        </div>
        <form class="row" id="rushForm">
          <label class="field" style="flex:1"><span>Banner-Text</span><input class="input" name="text" maxlength="200" value="${esc(s.rush.template)}"></label>
          <button class="btn">Text speichern</button>
        </form>
        ${s.rush.enabled ? `<p class="rush-preview">${esc(s.rush.text)}</p>` : ''}
      </section>
      <section class="card announce-card" style="grid-column:1/-1">
        <h2>Durchsage auf dem Beamer</h2><p class="muted">Großer Text mit Gong, verschwindet nach der eingestellten Zeit.</p>
        <form class="row" id="announceForm">
          <label class="field" style="flex:1"><span>Text</span><input class="input" name="text" maxlength="120" required list="announcePresets" placeholder="z. B. Letzte Lose! Verkauf endet in 10 Minuten"></label>
          <label class="field" style="flex:0 0 110px"><span>Sekunden</span><input class="input" type="number" name="seconds" min="5" max="60" value="15"></label>
          <button class="btn btn--gold">Jetzt zeigen</button>
        </form>
        <datalist id="announcePresets">
          <option value="Letzte Lose! Der Verkauf endet in 10 Minuten.">
          <option value="Bitte nicht abgeholte Gewinne jetzt am Stand abholen!">
          <option value="Gleich geht es los: Alle in die Turnhalle!">
          <option value="Hauptpreis-Gewinner: Los und Zettel mitbringen!">
        </datalist>
        <div class="row announce-quick">${['Letzte Lose! Der Verkauf endet in 10 Minuten.', 'Bitte nicht abgeholte Gewinne jetzt am Stand abholen!', 'Gleich geht es los: Alle in die Turnhalle!']
    .map((t) => `<button type="button" class="btn btn--sm" data-announce="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      </section>
      <section class="card beamer-card" id="beamerCard" style="grid-column:1/-1"><h2>Beamer-Steuerung</h2><p class="muted">Lädt …</p></section>
      <section class="card" id="salesCard"><h2>Los-Verkauf</h2><p class="muted">Lädt …</p></section>
      <section class="card">
        <h2>Einlösungen pro Kasse</h2><p class="muted">Eingelöst · Gewinne · ausgegeben</p>
        <div class="table-wrap"><table><thead><tr><th>Kasse</th><th>Eingelöst</th><th>Gewinne</th><th>Nieten</th><th>Ausgegeben</th></tr></thead><tbody>
        ${s.stations.length ? s.stations.map((r) => `<tr><td>${r.station ? `Kasse ${r.station}` : 'ohne Kasse'}</td><td class="mono">${r.redeemed}</td><td class="mono">${r.wins}</td><td class="mono">${r.blanks}</td><td class="mono">${r.issued}</td></tr>`).join('') : '<tr><td colspan="5" class="muted">Noch keine Einlösungen.</td></tr>'}
        </tbody></table></div>
      </section>
      <section class="card">
        <h2>Gewinne nach Kategorie</h2><p class="muted">Ausgegeben · gezogen, nicht abgeholt · noch im Topf</p>
        <div class="bars">${s.categories.map((c) => `
          <div class="bar-row">
            <div class="bar-row__head"><span>${esc(c.name)}</span><span class="mono">${c.remaining} von ${c.units} übrig</span></div>
            <div class="meter"><i class="m-issued" style="width:${c.units ? (c.issued / c.units) * 100 : 0}%"></i><i class="m-won" style="width:${c.units ? ((c.won - c.issued) / c.units) * 100 : 0}%"></i></div>
          </div>`).join('') || '<p class="muted">Noch keine Preise.</p>'}
        </div>
        <p class="legend"><span><i style="background:var(--ink)"></i>ausgegeben</span><span><i style="background:var(--gold)"></i>nicht abgeholt</span><span><i style="background:var(--paper)"></i>im Topf</span></p>
      </section>
      <section class="card">
        <h2>Lose nach Farbe</h2><p class="muted">Ausgegeben · Gewinn offen · Niete · offen</p>
        <div class="bars">${s.colors.map((c) => `
          <div class="bar-row">
            <div class="bar-row__head"><span><span class="dot" style="background:${esc(c.hex)}"></span> ${esc(c.name)}</span><span class="mono">${c.total - c.open}/${c.total}</span></div>
            <div class="meter">${['issued', 'won', 'blank'].map((k) => `<i class="m-${k}" style="width:${c.total ? (c[k] / c.total) * 100 : 0}%"></i>`).join('')}</div>
          </div>`).join('') || '<p class="muted">Noch keine Farben.</p>'}
        </div>
        <p class="legend"><span><i style="background:var(--ink)"></i>ausgegeben</span><span><i style="background:var(--gold)"></i>Gewinn offen</span><span><i style="background:var(--blank)"></i>Niete</span></p>
      </section>
      <section class="card">
        <h2>Einlösungen pro Stunde</h2><p class="muted">Letzte 24 Stunden</p>
        <div class="hours">${visibleHours.map((h) => `<div title="${h} Uhr: ${hourMap[h] || 0}"><i style="height:${((hourMap[h] || 0) / maxHour) * 100}%"></i><small>${h}</small></div>`).join('')}</div>
      </section>
      <section class="card">
        <h2>Live-Protokoll</h2><p class="muted">Die letzten 25 Aktionen am Stand</p>
        <ul class="feed">${s.recent.map((r) => `
          <li>${r.color_name ? ticketTag(r) : ''}<span>${{ redeem_win: `<b>Gewinn</b> ${esc(r.prize_title || '')}`, redeem_blank: 'Niete', redeem_repeat: '<b>Doppelt vorgezeigt</b>', issue: `ausgegeben: ${esc(r.prize_title || '')}`, undo: 'zurückgenommen', swap: `<b>Preis getauscht</b> → ${esc(r.prize_title || '')}`, approve: `<b>freigegeben</b> ${esc(r.prize_title || '')}` }[r.type] || esc(r.type)}</span><time>${fmtTime(r.ts)}</time></li>`).join('') || '<li class="muted">Noch keine Aktivität.</li>'}
        </ul>
      </section>
    </div>`;
}

async function afterDashboard() { loadBeamerCard().catch(() => {}); renderDevices(); loadDevices().catch(() => {}); loadSales().catch(() => {}); }

$('#tab-dashboard').addEventListener('click', async (e) => {
  const sb = e.target.closest('[data-sound]');
  if (sb) {
    sb.classList.remove('is-hit'); void sb.offsetWidth; sb.classList.add('is-hit');
    const r = await run(() => api('/api/admin/sound', { method: 'POST', body: { name: sb.dataset.sound } }));
    if (r && r.listeners < 2) toast('Hinweis: Kein Beamer verbunden?', 'info');
    return;
  }
  const f = e.target.closest('[data-forget]');
  if (f) { await run(() => api(`/api/admin/devices/${encodeURIComponent(f.dataset.forget)}`, { method: 'DELETE' })); loadDevices(); }
});

// --- Musik für den Beamer ------------------------------------------------------------------
let music = null;
function musicHtml() {
  const m = music;
  const list = m?.tracks || [];
  return `<div class="music__head"><h2>Musik (Beamer)</h2><p class="muted">Läuft am Beamer-PC, gesteuert von hier, auch am Handy. Dort einmal „Audio aktivieren" klicken.</p></div>
    <div class="music__now"><span class="muted">${m?.playing ? 'Läuft' : 'Pausiert'}</span><b>${esc(m?.current?.title || 'Keine Musik hochgeladen')}</b></div>
    <div class="music__ctl">
      <button class="btn" data-music="prev" aria-label="Vorheriger Titel" ${list.length ? '' : 'disabled'}>⏮</button>
      <button class="btn btn--primary" data-music="toggle" ${list.length ? '' : 'disabled'}>${m?.playing ? '⏸ Pause' : '▶ Abspielen'}</button>
      <button class="btn" data-music="next" aria-label="Nächster Titel" ${list.length ? '' : 'disabled'}>⏭</button>
      <label class="music__vol"><span>Lautstärke</span><input type="range" min="0" max="100" step="5" value="${m?.volume ?? 60}" id="musicVol"></label>
    </div>
    ${list.length ? `<ol class="music__list">${list.map((t, i) => `<li class="${i === m.index ? 'is-on' : ''}"><button class="music__t" data-music-play="${i}">${esc(t.title)}</button><button class="btn btn--ghost btn--sm" data-music-del="${esc(t.file)}" aria-label="${esc(t.title)} löschen">✕</button></li>`).join('')}</ol>` : ''}
    <label class="btn btn--sm" for="musicFiles">Musik hochladen</label><input type="file" id="musicFiles" accept="audio/*" multiple hidden>`;
}
const renderMusic = () => { const c = $('#musicCard'); if (c) c.innerHTML = musicHtml(); };
async function loadMusic() { try { music = await api('/api/music'); renderMusic(); } catch { /* egal */ } }
const musicCmd = async (body) => { const r = await run(() => api('/api/admin/music/cmd', { method: 'POST', body })); if (r) { music = r; renderMusic(); } };
$('#tab-dashboard').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-music],[data-music-play],[data-music-del]');
  if (!b) return;
  if (b.dataset.music) return musicCmd({ action: b.dataset.music });
  if (b.dataset.musicPlay) return musicCmd({ action: 'play', index: Number(b.dataset.musicPlay) });
  if (b.dataset.musicDel && await confirmDlg('Titel löschen?', `„${b.dataset.musicDel}“ wird vom Server gelöscht.`, { okLabel: 'Löschen' })) {
    const r = await run(() => api(`/api/admin/music/${encodeURIComponent(b.dataset.musicDel)}`, { method: 'DELETE' }), 'Gelöscht');
    if (r) { music = r; renderMusic(); }
  }
});
$('#tab-dashboard').addEventListener('change', async (e) => {
  if (e.target.id === 'musicVol') return musicCmd({ action: 'volume', volume: Number(e.target.value) });
  if (e.target.id !== 'musicFiles' || !e.target.files.length) return;
  // Jede Datei einzeln, damit keine Anfrage über das Upload-Limit (Nginx/Cloudflare) kommt
  const files = [...e.target.files]; e.target.value = '';
  const big = files.filter((f) => f.size > 60 * 1048576);
  if (big.length) toast(`Zu groß (max. 60 MB): ${big.map((f) => f.name).join(', ')}`, 'error', 6000);
  let ok = 0;
  for (const [i, f] of files.filter((x) => x.size <= 60 * 1048576).entries()) {
    toast(`Lädt hoch ${i + 1}/${files.length - big.length}: ${f.name}`);
    const form = new FormData(); form.append('files', f);
    const r = await run(() => api('/api/admin/music', { method: 'POST', form }));
    if (r) { ok += 1; music = r; renderMusic(); }
  }
  if (ok) toast(`${ok} Titel hochgeladen`);
});

$('#tab-dashboard').addEventListener('change', async (e) => {
  if (e.target.id !== 'rushOn') return;
  const on = e.target.checked;
  if (await run(() => api('/api/admin/rush', { method: 'PUT', body: { enabled: on, text: $('#rushForm [name=text]').value } }), on ? 'Endspurt-Banner läuft auf dem Beamer' : 'Endspurt-Banner aus')) renderDashboard();
  else e.target.checked = !on;
});
$('#tab-dashboard').addEventListener('submit', async (e) => {
  if (e.target.id !== 'rushForm') return;
  e.preventDefault();
  if (await run(() => api('/api/admin/rush', { method: 'PUT', body: { text: e.target.text.value } }), 'Banner-Text gespeichert')) renderDashboard();
});

// --- Beamer-Steuerung ------------------------------------------------------------------
const BEAMER_PARTS = [['spot', 'Hauptpreis groß (Rampenlicht)'], ['counter', 'Zähler „Noch im Lostopf“'], ['recent', 'Zuletzt gewonnen'], ['strip', 'Leiste aller Hauptpreise'], ['ticker', 'Laufband unten']];
async function loadBeamerCard() {
  const b = await api('/api/admin/beamer');
  const el = $('#beamerCard'); if (!el) return;
  el.innerHTML = `<div class="rush-card__head"><div><h2>Beamer-Steuerung</h2><p class="muted">Was auf dem Beamer läuft. Änderungen wirken sofort.</p></div>
      <a class="btn btn--sm" href="/display" target="_blank" rel="noopener">Beamer öffnen</a> <a class="btn btn--sm" href="/gluecksrad" target="_blank" rel="noopener">Glücksrad-Seite</a></div>
    <form id="beamerForm" class="beamer-form">
      <fieldset class="beamer-mode"><legend>Anzeige</legend>
        <label><input type="radio" name="mode" value="normal" ${b.mode === 'normal' ? 'checked' : ''}> Normal (Hauptpreise, Glücksrad und Preistafel im Wechsel)</label>
        <label><input type="radio" name="mode" value="wheel" ${b.mode === 'wheel' ? 'checked' : ''}> Nur Glücksrad (dauerhaft)</label>
        <label><input type="radio" name="mode" value="prices" ${b.mode === 'prices' ? 'checked' : ''}> Nur Preistafel (dauerhaft)</label>
      </fieldset>
      <fieldset><legend>Zwischenseiten im Normal-Modus</legend>
        <label class="check"><input type="checkbox" name="promo" ${b.promo ? 'checked' : ''}> Glücksrad-Werbung</label>
        <label class="check"><input type="checkbox" name="prices" ${b.prices ? 'checked' : ''}> Preistafel (Los-Preise aus den Paketen)</label>
        <div class="row">
          <label class="field"><span>Alle … Sekunden</span><input class="input" type="number" name="every" min="15" max="600" value="${b.every}"></label>
          <label class="field"><span>Dauer (Sekunden)</span><input class="input" type="number" name="dur" min="4" max="60" value="${b.dur}"></label>
        </div>
        <label class="field"><span>Text unter „Nieten = Glücksrad“</span><input class="input" name="text" maxlength="160" value="${esc(b.text)}"></label>
      </fieldset>
      <fieldset><legend>Countdown oben auf dem Beamer</legend>
        <label class="check"><input type="checkbox" name="cdOn" ${b.cdOn ? 'checked' : ''}> Countdown anzeigen</label>
        <div class="row">
          <label class="field"><span>Uhrzeit (heute)</span><input class="input" type="time" name="cdAt" value="${esc(b.cdAt || '')}"></label>
          <label class="field" style="flex:1"><span>Text davor</span><input class="input" name="cdText" maxlength="80" value="${esc(b.cdText || '')}"></label>
        </div>
      </fieldset>
      <fieldset><legend>Sichtbare Bereiche</legend>
        ${BEAMER_PARTS.map(([k, l]) => `<label class="check"><input type="checkbox" name="show_${k}" ${b.show[k] ? 'checked' : ''}> ${l}</label>`).join('')}
      </fieldset>
      <div class="row"><button class="btn">Speichern</button><button type="button" class="btn btn--gold" data-beamer-page="wheel">🎡 Glücksrad jetzt zeigen</button><button type="button" class="btn btn--gold" data-beamer-page="prices">Preistafel jetzt zeigen</button></div>
    </form>`;
}
function beamerBody(f) {
  return { mode: f.mode.value, promo: f.promo.checked, prices: f.prices.checked, every: f.every.value, dur: f.dur.value, text: f.text.value,
    cdOn: f.cdOn.checked, cdAt: f.cdAt.value, cdText: f.cdText.value,
    show: Object.fromEntries(BEAMER_PARTS.map(([k]) => [k, f[`show_${k}`].checked])) };
}
$('#tab-dashboard').addEventListener('change', async (e) => {
  const f = e.target.closest('#beamerForm'); if (!f || ['number', 'time'].includes(e.target.type) || ['text', 'cdText'].includes(e.target.name)) return;
  await run(() => api('/api/admin/beamer', { method: 'PUT', body: beamerBody(f) }), 'Beamer aktualisiert');
});
$('#tab-dashboard').addEventListener('submit', async (e) => {
  if (e.target.id !== 'beamerForm') return;
  e.preventDefault();
  if (await run(() => api('/api/admin/beamer', { method: 'PUT', body: beamerBody(e.target) }), 'Beamer gespeichert')) loadBeamerCard();
});
async function sendAnnounce(text, seconds) {
  return run(() => api('/api/admin/announce', { method: 'POST', body: { text, seconds } }), 'Durchsage läuft auf dem Beamer');
}
$('#tab-dashboard').addEventListener('submit', async (e) => {
  if (e.target.id !== 'announceForm') return;
  e.preventDefault();
  if (await sendAnnounce(e.target.text.value, e.target.seconds.value)) e.target.text.value = '';
});
$('#tab-dashboard').addEventListener('click', (e) => {
  const b = e.target.closest('[data-announce]'); if (b) sendAnnounce(b.dataset.announce, $('#announceForm [name=seconds]').value);
});
$('#tab-dashboard').addEventListener('click', async (e) => {
  const page = e.target.closest('[data-beamer-page]')?.dataset.beamerPage; if (!page) return;
  await run(() => api('/api/admin/beamer/promo', { method: 'POST', body: { page } }), `${page === 'prices' ? 'Preistafel' : 'Glücksrad'} läuft jetzt auf dem Beamer`);
});

// ============================================================================
// 02 Preise
// ============================================================================
let prizeFilter = 'all';
async function renderPrizes() {
  [cache.prizes, cache.categories] = await Promise.all([api('/api/admin/prizes'), api('/api/admin/categories')]);
  const list = cache.prizes.filter((p) => prizeFilter === 'all' || p.category_id === prizeFilter);
  const units = cache.prizes.reduce((n, p) => n + p.quantity, 0);
  $('#tab-prizes').innerHTML = `
    <header class="page-head">
      <div><p class="kicker">${cache.prizes.length} Preise, ${units} Exemplare</p><h1>Preise &amp; Sponsoren</h1></div>
      <div class="actions"><button class="btn btn--primary" data-new-prize>+ Neuer Preis</button></div>
    </header>
    <div class="filters" role="group" aria-label="Nach Kategorie filtern">
      <button aria-pressed="${prizeFilter === 'all'}" data-filter="all">Alle</button>
      ${cache.categories.map((c) => `<button aria-pressed="${prizeFilter === c.id}" data-filter="${c.id}">${esc(c.name)} · ${c.prize_count}</button>`).join('')}
    </div>
    <div class="prizes">${list.map(prizeCard).join('') || '<p class="muted">Noch keine Preise in dieser Ansicht. Lege oben rechts den ersten an.</p>'}</div>`;
}

function prizeCard(p) {
  return `<article class="prize-card">
    ${p.image ? `<img class="prize-card__img" src="/uploads/${esc(p.image)}" alt="">` : `<div class="prize-card__img">${esc(p.title.slice(0, 1))}</div>`}
    <div>
      <span class="cat ${p.show_on_display ? 'is-main' : ''}">${esc(p.category_name)}</span>
      <h3>${esc(p.title)}</h3>
      <dl>
        <dt>Anzahl</dt><dd class="mono">${p.quantity} · ${p.assigned} zugewiesen · ${p.won} gezogen · ${p.issued} ausgegeben</dd>
        <dt>Zone</dt><dd>${esc(p.location) || '<span class="muted">–</span>'}${p.tag ? ` · <b class="mono">${esc(p.tag)}</b>` : ''}</dd>
        ${p.missing_count ? `<dt>Fehlend</dt><dd><span class="badge-missing">${p.missing_count}× fehlend / zu prüfen</span></dd>` : ''}
        ${p.sponsor_name ? `<dt>Sponsor</dt><dd>${esc(p.sponsor_name)}</dd>` : ''}
      </dl>
    </div>
    <div class="progress meter" title="ausgegeben / gezogen / zugewiesen">
      <i class="m-issued" style="width:${(p.issued / p.quantity) * 100}%"></i><i class="m-won" style="width:${((p.won - p.issued) / p.quantity) * 100}%"></i><i class="m-blank" style="width:${((p.assigned - p.won) / p.quantity) * 100}%"></i>
    </div>
    ${p.tickets.length ? `<div class="tickets">${p.tickets.map((t) => `
      <span class="tchip ${t.status !== 'open' ? 'is-done' : ''}" data-mode="${t.assign_mode}" title="${t.assign_mode === 'fixed' ? 'fest zugewiesen' : 'zufällig'} · ${STATUS[t.status][0]}">
        <span class="dot" style="background:${esc(t.color_hex)}"></span>${esc(t.color_name)} ${t.number}
        ${t.status === 'open' ? `<button data-unassign="${t.id}" aria-label="Zuweisung lösen">×</button>` : ''}
      </span>`).join('')}</div>` : ''}
    <div class="acts">
      <button class="btn btn--sm" data-edit="${p.id}">Bearbeiten</button>
      ${p.missing_count ? `<button class="btn btn--sm btn--gold" data-found="${p.id}">1× wiedergefunden</button>` : ''}
      ${p.unassigned > 0 ? `<a class="btn btn--sm btn--gold" href="#assign" data-assign="${p.id}">Los zuweisen (${p.unassigned} frei)</a>` : ''}
      <button class="btn btn--sm btn--ghost" data-delete="${p.id}">Löschen</button>
    </div>
  </article>`;
}

function openPrizeDlg(p = null) {
  const form = $('#prizeForm');
  form.reset();
  form.dataset.id = p?.id || '';
  $('#prizeDlgTitle').textContent = p ? 'Preis bearbeiten' : 'Neuer Preis';
  form.category_id.innerHTML = cache.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  if (p) for (const k of ['title', 'category_id', 'quantity', 'description', 'location', 'tag', 'sponsor_name']) form[k].value = p[k] ?? '';
  for (const box of $$('.upload', form)) {
    const field = box.dataset.field; const img = $('img', box);
    img.hidden = !p?.[field];
    img.src = p?.[field] ? `/uploads/${p[field]}` : '';
    $('.upload__remove', box).hidden = !p?.[field];
  }
  $('#prizeDlg').showModal();
  // Auf iPad/Touch nicht automatisch fokussieren – sonst springt sofort die Tastatur auf
  if (!isTouch) form.title.focus();
  else document.activeElement?.blur();
}

$('#prizeForm').addEventListener('change', (e) => {
  if (e.target.type !== 'file') return;
  const img = $('img', e.target.closest('.upload'));
  const f = e.target.files[0];
  if (f) { img.src = URL.createObjectURL(f); img.hidden = false; }
});

$('#prizeForm').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'save') return;
  e.preventDefault();
  const form = e.target;
  if (!form.reportValidity()) return;
  const fd = new FormData(form);
  for (const k of ['image', 'sponsor_logo']) { const f = fd.get(k); if (!f || !f.size) fd.delete(k); }
  const id = form.dataset.id;
  $('#prizeSave').disabled = true;
  const ok = await run(() => api(id ? `/api/admin/prizes/${id}` : '/api/admin/prizes', { method: id ? 'PUT' : 'POST', form: fd }), id ? 'Preis gespeichert' : 'Preis angelegt');
  $('#prizeSave').disabled = false;
  if (ok) { $('#prizeDlg').close(); renderPrizes(); }
});

$('#tab-prizes').addEventListener('click', async (e) => {
  const b = e.target.closest('button, a');
  if (!b) return;
  if (b.dataset.filter) { prizeFilter = b.dataset.filter === 'all' ? 'all' : Number(b.dataset.filter); return renderPrizes(); }
  if ('newPrize' in b.dataset) return openPrizeDlg();
  if (b.dataset.found) { if (await run(() => api(`/api/admin/prizes/${b.dataset.found}/found`, { method: 'POST' }), 'Als wiedergefunden verbucht')) renderPrizes(); return; }
  if (b.dataset.edit) return openPrizeDlg(cache.prizes.find((p) => p.id === Number(b.dataset.edit)));
  if (b.dataset.assign) { assignPreselect = Number(b.dataset.assign); return; }
  if (b.dataset.unassign) { if (await run(() => api(`/api/admin/tickets/${b.dataset.unassign}/unassign`, { method: 'POST' }), 'Zuweisung gelöst')) renderPrizes(); return; }
  if (b.dataset.delete) {
    const p = cache.prizes.find((x) => x.id === Number(b.dataset.delete));
    if (await confirmDlg('Preis löschen?', `„${p.title}" wird gelöscht. Zugewiesene, noch offene Lose werden zu Nieten.`, { okLabel: 'Löschen' })) {
      if (await run(() => api(`/api/admin/prizes/${p.id}`, { method: 'DELETE' }), 'Preis gelöscht')) renderPrizes();
    }
  }
});

// ============================================================================
// 03 Farben & Lose
// ============================================================================
const search = { colorId: '', number: '', status: '', assigned: '', page: 1 };

async function renderTickets() {
  cache.colors = await api('/api/colors');
  const total = cache.colors.reduce((n, c) => n + c.total, 0);
  $('#tab-tickets').innerHTML = `
    <header class="page-head"><div><p class="kicker">${cache.colors.length} Farben, ${total} Lose</p><h1>Farben &amp; Lose</h1></div></header>
    <div class="grid grid--2">
      <section class="card">
        <h2>Los-Farben</h2><p class="muted">Name und Farbe frei wählbar. Änderungen werden sofort gespeichert.</p>
        <div class="color-list">${cache.colors.map((c) => `
          <div class="color-item" data-color="${c.id}">
            <input type="color" value="${esc(c.hex.toLowerCase())}" aria-label="Farbcode ${esc(c.name)}">
            <input class="input" value="${esc(c.name)}" maxlength="30" aria-label="Name">
            <input class="input mono" value="${esc(c.hex)}" maxlength="7" aria-label="Hex-Code" data-hex>
            <button class="btn btn--sm btn--ghost" data-del-color="${c.id}" aria-label="Farbe ${esc(c.name)} löschen">Löschen</button>
            <span class="counts">${c.total} Lose${c.total ? ` (Nr. ${c.min_number}–${c.max_number}) · ${c.open} offen` : ''}</span>
          </div>`).join('')}
        </div>
        <form class="row" id="addColor" style="margin-top:14px">
          <label class="field"><span>Neue Farbe</span><input class="input" name="name" placeholder="z. B. Orange" required maxlength="30"></label>
          <input type="color" name="hex" value="#ff8c1a" aria-label="Farbcode" style="width:56px;height:48px;border:2px solid var(--ink);border-radius:10px">
          <button class="btn">Hinzufügen</button>
        </form>
      </section>

      <section class="card card--hard">
        <h2>Bulk-Generator</h2><p class="muted">Legt für jede gewählte Farbe alle Nummern im Bereich an. Bereits vorhandene werden übersprungen.</p>
        <form class="stack" id="bulk">
          <div class="color-checks">${colorChecks('colors')}</div>
          <div class="row">
            <label class="field"><span>Von</span><input class="input mono" name="from" type="number" min="0" value="1" required></label>
            <label class="field"><span>Bis</span><input class="input mono" name="to" type="number" min="0" value="200" required></label>
          </div>
          <p class="muted" id="bulkInfo"></p>
          <button class="btn btn--primary btn--xl">Lose anlegen</button>
        </form>
        <details style="margin-top:18px">
          <summary><b>Lose löschen</b> (nur noch nicht eingelöste)</summary>
          <form class="row" id="delRange" style="margin-top:12px">
            <label class="field"><span>Farbe</span><select class="input" name="colorId">${cache.colors.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
            <label class="field"><span>Von</span><input class="input mono" name="from" type="number" min="0" required></label>
            <label class="field"><span>Bis</span><input class="input mono" name="to" type="number" min="0" required></label>
            <button class="btn btn--danger">Löschen</button>
          </form>
        </details>
      </section>
    </div>

    <section class="card" style="margin-top:22px">
      <h2>Lose suchen</h2><p class="muted">Status prüfen, Fehleingaben zurücknehmen, Zuweisungen lösen.</p>
      <form class="row" id="search">
        <label class="field"><span>Farbe</span><select class="input" name="colorId"><option value="">Alle</option>${cache.colors.map((c) => `<option value="${c.id}" ${String(c.id) === search.colorId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Nummer</span><input class="input mono" name="number" type="number" min="0" value="${esc(search.number)}"></label>
        <label class="field"><span>Status</span><select class="input" name="status"><option value="">Alle</option>${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}" ${search.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field"><span>Preis</span><select class="input" name="assigned"><option value="">egal</option><option value="1" ${search.assigned === '1' ? 'selected' : ''}>mit Preis</option><option value="0" ${search.assigned === '0' ? 'selected' : ''}>ohne Preis</option></select></label>
        <button class="btn">Suchen</button>
      </form>
      <div id="results" style="margin-top:16px"></div>
    </section>`;
  updateBulkInfo();
  loadResults();
}

function updateBulkInfo() {
  const f = $('#bulk'); if (!f) return;
  const n = Math.max(0, Number(f.to.value) - Number(f.from.value) + 1) * checked(f, 'colors').length;
  $('#bulkInfo').textContent = `Ergibt bis zu ${n.toLocaleString('de-DE')} Lose.`;
}

async function loadResults() {
  const q = new URLSearchParams(Object.entries(search).filter(([, v]) => v !== ''));
  const r = await api(`/api/admin/tickets?${q}`);
  const pages = Math.max(1, Math.ceil(r.total / r.perPage));
  $('#results').innerHTML = r.rows.length ? `
    <div class="table-wrap"><table>
      <thead><tr><th>Los</th><th>Status</th><th>Preis</th><th>Eingelöst</th><th>Ausgegeben</th><th></th></tr></thead>
      <tbody>${r.rows.map((t) => `<tr>
        <td>${ticketTag(t)}</td><td>${statusChip(t.status)}</td>
        <td>${t.prize_title ? `${esc(t.prize_title)} <small class="muted">(${t.assign_mode === 'fixed' ? 'fest' : 'zufällig'})</small>` : '<span class="muted">–</span>'}</td>
        <td class="mono">${fmtDateTime(t.redeemed_at)}</td><td class="mono">${fmtDateTime(t.issued_at)}</td>
        <td style="text-align:right;white-space:nowrap">
          ${t.status !== 'open' ? `<button class="btn btn--sm" data-undo="${t.id}">Zurücksetzen</button>` : ''}
          ${t.prize_id && t.status === 'open' ? `<button class="btn btn--sm btn--ghost" data-unassign="${t.id}">Preis lösen</button>` : ''}
        </td></tr>`).join('')}
      </tbody></table></div>
    <div class="pager"><span class="muted">${r.total.toLocaleString('de-DE')} Treffer · Seite ${r.page}/${pages}</span>
      <button class="btn btn--sm" data-page="${r.page - 1}" ${r.page <= 1 ? 'disabled' : ''}>←</button>
      <button class="btn btn--sm" data-page="${r.page + 1}" ${r.page >= pages ? 'disabled' : ''}>→</button></div>`
    : '<p class="muted">Keine Lose gefunden.</p>';
}

const debounce = (fn, ms = 400) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const saveColor = debounce(async (item) => {
  const id = item.dataset.color;
  const [, name, hex] = $$('input', item);
  if (await run(() => api(`/api/admin/colors/${id}`, { method: 'PUT', body: { name: name.value, hex: hex.value } }), 'Farbe gespeichert')) {
    cache.colors = await api('/api/colors');
  }
});

$('#tab-tickets').addEventListener('input', (e) => {
  const item = e.target.closest('.color-item');
  if (item) {
    const [picker, , hex] = $$('input', item);
    if (e.target === picker) hex.value = picker.value.toUpperCase();
    if (e.target === hex && /^#[0-9a-f]{6}$/i.test(hex.value)) picker.value = hex.value.toLowerCase();
    if (/^#[0-9a-f]{6}$/i.test(hex.value)) saveColor(item);
  }
  if (e.target.closest('#bulk')) updateBulkInfo();
});

$('#tab-tickets').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'addColor') {
    if (await run(() => api('/api/admin/colors', { method: 'POST', body: { name: f.name.value, hex: f.hex.value } }), 'Farbe angelegt')) renderTickets();
  }
  if (f.id === 'bulk') {
    const body = { colorIds: checked(f, 'colors'), from: Number(f.from.value), to: Number(f.to.value) };
    if (await run(() => api('/api/admin/tickets/bulk', { method: 'POST', body }), (r) => `${r.created} Lose angelegt${r.skipped ? `, ${r.skipped} existierten schon` : ''}`)) renderTickets();
  }
  if (f.id === 'delRange') {
    const body = { colorId: Number(f.colorId.value), from: Number(f.from.value), to: Number(f.to.value) };
    if (await confirmDlg('Lose löschen?', `Offene Lose ${body.from}–${body.to} dieser Farbe werden gelöscht. Eingelöste bleiben erhalten.`, { okLabel: 'Löschen' })) {
      if (await run(() => api('/api/admin/tickets/delete-range', { method: 'POST', body }), (r) => `${r.deleted} Lose gelöscht`)) renderTickets();
    }
  }
  if (f.id === 'search') {
    Object.assign(search, { colorId: f.colorId.value, number: f.number.value, status: f.status.value, assigned: f.assigned.value, page: 1 });
    loadResults();
  }
});

$('#tab-tickets').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.page) { search.page = Number(b.dataset.page); return loadResults(); }
  if (b.dataset.undo && await confirmDlg('Los zurücksetzen?', 'Das Los wird wieder „offen" und kann erneut eingelöst werden.', { okLabel: 'Zurücksetzen' })) {
    if (await run(() => api(`/api/tickets/${b.dataset.undo}/undo`, { method: 'POST' }), 'Los zurückgesetzt')) loadResults();
  }
  if (b.dataset.unassign) { if (await run(() => api(`/api/admin/tickets/${b.dataset.unassign}/unassign`, { method: 'POST' }), 'Zuweisung gelöst')) loadResults(); }
  if (b.dataset.delColor) {
    const c = cache.colors.find((x) => x.id === Number(b.dataset.delColor));
    if (await confirmDlg(`Farbe „${c.name}" löschen?`, `Alle ${c.total} Lose dieser Farbe werden ebenfalls gelöscht.`, { okLabel: 'Löschen' })) {
      if (await run(() => api(`/api/admin/colors/${c.id}`, { method: 'DELETE' }), 'Farbe gelöscht')) renderTickets();
    }
  }
});

// ============================================================================
// 04 Verteilung
// ============================================================================
let assignPreselect = null;
async function renderAssign() {
  [cache.prizes, cache.colors] = await Promise.all([api('/api/admin/prizes'), api('/api/colors')]);
  const free = cache.prizes.filter((p) => p.unassigned > 0);
  const freeUnits = free.reduce((n, p) => n + p.unassigned, 0);
  const randomCount = cache.prizes.reduce((n, p) => n + p.tickets.filter((t) => t.assign_mode === 'random' && t.status === 'open').length, 0);
  $('#tab-assign').innerHTML = `
    <header class="page-head"><div><p class="kicker">${freeUnits} Exemplare noch frei</p><h1>Verteilung</h1></div></header>
    <div class="grid grid--2">
      <section class="card">
        <h2>Feste Zuweisung</h2><p class="muted">Ein bestimmter Preis auf ein bestimmtes Los – z. B. Hauptpreis auf „Grün 77".</p>
        <form class="stack" id="fixed">
          <label class="field"><span>Preis</span><select class="input" name="prizeId" required>
            ${free.map((p) => `<option value="${p.id}" ${p.id === assignPreselect ? 'selected' : ''}>${esc(p.title)} · ${esc(p.category_name)} (${p.unassigned} frei)</option>`).join('') || '<option value="">Alle Preise sind zugewiesen</option>'}
          </select></label>
          <div class="row">
            <label class="field"><span>Farbe</span><select class="input" name="colorId">${cache.colors.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
            <label class="field"><span>Nummer</span><input class="input mono" name="number" type="number" min="0" required></label>
          </div>
          <button class="btn btn--primary" ${free.length ? '' : 'disabled'}>Zuweisen</button>
        </form>
      </section>

      <section class="card card--hard">
        <h2>Zufallsverteilung</h2><p class="muted">Verteilt alle freien Preis-Exemplare zufällig auf offene Lose ohne Preis. Bei Knappheit haben höhere Kategorien Vorrang.</p>
        <form class="stack" id="random">
          <div class="color-checks">${colorChecks('colors')}</div>
          <label class="field"><span>Mindestens so viele Nieten übrig lassen</span>
            <input class="input mono" name="blanks" type="number" min="0" value="0"><small>0 = alle freien Preise verteilen, Rest wird automatisch Niete.</small></label>
          <div id="plan"></div>
          <div class="row">
            <button class="btn btn--primary btn--xl" style="flex:1">Zufällig verteilen</button>
          </div>
        </form>
        <hr style="border:0;border-top:1.5px dashed var(--paper-2);margin:18px 0">
        <div class="row" style="align-items:center;justify-content:space-between">
          <span class="muted">${randomCount} zufällige Zuweisungen auf noch offenen Losen</span>
          <button class="btn btn--sm" id="resetRandom" ${randomCount ? '' : 'disabled'}>Zufallsverteilung aufheben</button>
        </div>
      </section>
    </div>`;
  assignPreselect = null;
  updatePlan();
}

const updatePlan = debounce(async () => {
  const f = $('#random'); if (!f) return;
  const colorIds = checked(f, 'colors');
  if (!colorIds.length) { $('#plan').innerHTML = '<p class="notice">Mindestens eine Farbe wählen.</p>'; return; }
  try {
    const p = await api('/api/admin/random/preview', { method: 'POST', body: { colorIds, blanksRemain: Number(f.blanks.value) || 0 } });
    $('#plan').innerHTML = `
      <div class="plan">
        <div><b>${p.pool}</b><span>freie Lose</span></div>
        <div><b>${p.units}</b><span>freie Preise</span></div>
        <div class="hl"><b>${p.toAssign}</b><span>werden verteilt</span></div>
        <div><b>${p.blanksAfter}</b><span>Nieten danach</span></div>
      </div>
      ${p.leftoverUnits ? `<p class="notice">${p.leftoverUnits} Preis(e) bleiben unverteilt – zu wenige freie Lose für die gewünschte Nietenzahl.</p>` : ''}
      ${p.pool && p.toAssign ? `<p class="muted">Gewinnchance für diese Lose: <b>${pct(p.toAssign / p.pool)}</b></p>` : ''}
      ${!p.units ? '<p class="notice notice--ok">Alle Preise sind verteilt.</p>' : ''}`;
  } catch (e) { $('#plan').innerHTML = `<p class="notice">${esc(e.message)}</p>`; }
}, 250);

$('#tab-assign').addEventListener('input', (e) => { if (e.target.closest('#random')) updatePlan(); });
$('#tab-assign').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'fixed') {
    const body = { prizeId: Number(f.prizeId.value), colorId: Number(f.colorId.value), number: Number(f.number.value) };
    if (await run(() => api('/api/admin/assign', { method: 'POST', body }), 'Preis fest zugewiesen')) renderAssign();
  }
  if (f.id === 'random') {
    const body = { colorIds: checked(f, 'colors'), blanksRemain: Number(f.blanks.value) || 0 };
    if (await confirmDlg('Jetzt zufällig verteilen?', 'Die Zuweisung ist geheim und wird erst beim Einlösen am Stand sichtbar. Sie kann bis dahin wieder aufgehoben werden.', { okLabel: 'Verteilen' })) {
      if (await run(() => api('/api/admin/random/distribute', { method: 'POST', body }), (r) => `${r.toAssign} Preise verteilt · ${r.blanksAfter} Nieten`)) renderAssign();
    }
  }
});
$('#tab-assign').addEventListener('click', async (e) => {
  if (e.target.id !== 'resetRandom') return;
  if (await confirmDlg('Zufallsverteilung aufheben?', 'Alle zufällig zugewiesenen Preise auf noch offenen Losen werden wieder frei. Feste Zuweisungen bleiben.', { okLabel: 'Aufheben' })) {
    if (await run(() => api('/api/admin/random/reset', { method: 'POST' }), (r) => `${r.cleared} Zuweisungen aufgehoben`)) renderAssign();
  }
});

// ============================================================================
// 05 Einstellungen
// ============================================================================
async function renderSettings() {
  const [s, cats] = await Promise.all([api('/api/admin/settings'), api('/api/admin/categories')]);
  cache.categories = cats;
  $('#tab-settings').innerHTML = `
    <header class="page-head"><div><p class="kicker">Veranstaltung, Team, Beamer</p><h1>Einstellungen</h1></div></header>
    <div class="grid grid--2" style="grid-auto-flow:dense">
      <section class="card">
        <h2>Veranstaltung</h2><p class="muted">Name erscheint auf Stand, Beamer und im Bericht.</p>
        <form class="stack" id="general">
          <label class="field"><span>Name</span><input class="input" name="event_name" value="${esc(s.event_name)}" maxlength="80" required></label>
          <label class="check"><input type="checkbox" name="consolation_enabled" ${s.consolation_enabled ? 'checked' : ''}> Nieten-Zähler für Trostpreise am Stand</label>
          <label class="field"><span>Trostpreis nach wie vielen Nieten?</span><input class="input mono" name="consolation_threshold" type="number" min="2" max="100" value="${s.consolation_threshold}"></label>
          <button class="btn btn--primary">Speichern</button>
        </form>
      </section>

      <section class="card" style="grid-column:1/-1">
        <h2>Kategorien</h2><p class="muted">Rang 0 = wertvollste. „Beamer" = auf dem Display zeigen + Gewinn-Animation. „4-Augen" = Übergabe erst nach Freigabe mit Admin-PIN.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Name</th><th>Rang</th><th>Beamer</th><th>4-Augen</th><th></th></tr></thead>
          <tbody>${cats.map((c) => `<tr data-cat="${c.id}">
            <td><input class="input" name="name" value="${esc(c.name)}" maxlength="40" style="min-width:9rem"></td>
            <td><input class="input mono" name="rank" type="number" value="${c.rank}" style="width:4.5rem"></td>
            <td><input type="checkbox" name="show_on_display" ${c.show_on_display ? 'checked' : ''} aria-label="Auf Beamer zeigen" style="width:22px;height:22px;accent-color:var(--ink)"></td>
            <td><input type="checkbox" name="requires_check" ${c.requires_check ? 'checked' : ''} aria-label="Vier-Augen-Check" style="width:22px;height:22px;accent-color:var(--ink)"></td>
            <td style="white-space:nowrap"><button class="btn btn--sm" data-save-cat="${c.id}">Speichern</button> ${c.prize_count ? '' : `<button class="btn btn--sm btn--ghost" data-del-cat="${c.id}">Löschen</button>`}</td>
          </tr>`).join('')}
          <tr data-cat="">
            <td><input class="input" name="name" placeholder="Neue Kategorie" maxlength="40" style="min-width:9rem"></td>
            <td><input class="input mono" name="rank" type="number" value="${cats.length}" style="width:4.5rem"></td>
            <td><input type="checkbox" name="show_on_display" aria-label="Auf Beamer zeigen" style="width:22px;height:22px;accent-color:var(--ink)"></td>
            <td><input type="checkbox" name="requires_check" aria-label="Vier-Augen-Check" style="width:22px;height:22px;accent-color:var(--ink)"></td>
            <td><button class="btn btn--sm btn--gold" data-save-cat="">Anlegen</button></td>
          </tr></tbody></table></div>
      </section>

      <section class="card" id="teamCard" style="grid-column:1/-1"><h2>Team &amp; Zugänge</h2><p class="muted">Lädt …</p></section>
      <section class="card" id="packCard"><h2>Los-Verkauf: Pakete</h2><p class="muted">Lädt …</p></section>
      <section class="card" id="wheelCard" style="grid-column:1/-1"><h2>Nieten-Glücksrad</h2><p class="muted">Lädt …</p></section>
      <section class="card">
        <h2>PINs ändern</h2><p class="muted">4–12 Ziffern. Angemeldete Geräte der jeweiligen Rolle werden abgemeldet.</p>
        <form class="stack" id="pins">
          <div class="row">
            <label class="field"><span>Rolle</span><select class="input" name="role"><option value="stand">Stand (Ausgabe)</option><option value="admin">Admin</option></select></label>
            <label class="field"><span>Neue PIN</span><input class="input mono" name="pin" inputmode="numeric" pattern="\\d{4,12}" required autocomplete="new-password"></label>
            <label class="field"><span>Wiederholen</span><input class="input mono" name="pin2" inputmode="numeric" pattern="\\d{4,12}" required autocomplete="new-password"></label>
          </div>
          <button class="btn">PIN setzen</button>
        </form>
      </section>

      <section class="card update-card" id="updateCard">
        <h2>Update</h2><p class="muted">Version wird geprüft …</p>
      </section>

      <section class="card card--danger">
        <h2>Gefahrenzone</h2><p class="muted">Für Testläufe vor der Veranstaltung. Vorher ein DB-Backup ziehen (Übersicht).</p>
        <div class="stack">
          <button class="btn" data-reset="testrun">Testdaten zurücksetzen</button>
          <p class="muted" style="margin:-4px 0 6px">Alle Lose wieder offen, Preis-Tausche rückgängig, Protokolle geleert. Preise, Farben, Zonen und Zuweisungen bleiben.</p>
          <label class="btn" for="restoreFile">Backup einspielen (.db)</label>
          <input type="file" id="restoreFile" accept=".db,application/octet-stream" hidden>
          <p class="muted" style="margin:-4px 0 6px">Ersetzt alle Daten durch die Backup-Datei. Der jetzige Stand wird vorher auf dem Server gesichert. Die App startet kurz neu.</p>
          <button class="btn" data-reset="demo">Demo-Daten laden</button>
          <button class="btn btn--danger" data-reset="all">Alles löschen: Lose, Preise, Protokoll</button>
        </div>
      </section>
    </div>`;
  loadUpdate();
  loadTeamCard();
  loadPackCard();
  loadWheelCard();
}

// --- Verkaufs-Pakete ------------------------------------------------------------------
// --- Team-Konten -----------------------------------------------------------------------
async function loadTeamCard() {
  const { people, teamOnly, activity } = await api('/api/admin/team');
  const act = Object.fromEntries(activity.map((a) => [a.actor, a]));
  const printUrl = (kind, ids) => `/admin/team/print?kind=${kind}&print=1${ids ? `&ids=${ids}` : ''}`;
  $('#teamCard').innerHTML = `<h2>Team &amp; Zugänge</h2>
    <p class="muted">Jede Person meldet sich mit eigenem Kürzel + 4-stelliger PIN an. Jede Einlösung, Ausgabe, Korrektur und jeder Verkauf wird mit der Person gespeichert (Protokoll-CSV, Verkaufs-CSV, Abschlussbericht).</p>
    <div class="row team-actions">
      <a class="btn btn--primary" href="${printUrl('list')}" target="_blank" rel="noopener">Alle Zugänge (PDF)</a>
      <a class="btn" href="${printUrl('slips')}" target="_blank" rel="noopener">✂ Ausschneide-Zettel (PDF)</a>
      <label class="toggle" title="Gemeinsame Stand-PIN abschalten – Anmeldung nur noch mit Kürzel (Admin-PIN geht weiter)"><input type="checkbox" id="teamOnly" ${teamOnly ? 'checked' : ''}><span></span><b>${teamOnly ? 'Nur persönliche Anmeldung' : 'Gemeinsame Stand-PIN erlaubt'}</b></label>
    </div>
    <div class="table-wrap"><table class="team-table"><thead><tr><th>Name</th><th>Kürzel</th><th>Rolle</th><th>Zuletzt angemeldet</th><th class="num">Einlös.</th><th class="num">Ausgeg.</th><th class="num">Verkäufe</th><th></th></tr></thead><tbody>
    ${people.map((p) => { const a = act[`${p.initials} (${p.name})`] || {}; return `<tr class="${p.active ? '' : 'is-off'}" data-id="${p.id}">
      <td><b>${esc(p.name)}</b></td><td class="mono"><b>${esc(p.initials)}</b></td>
      <td><label class="check"><input type="checkbox" data-admin ${p.is_admin ? 'checked' : ''}> Admin</label></td>
      <td>${p.last_login ? esc(fmtDateTime(p.last_login)) : '<span class="muted">noch nie</span>'}</td>
      <td class="num">${a.redeemed || 0}</td><td class="num">${a.issued || 0}</td><td class="num">${a.sales || 0}${a.amount_cents ? ` · ${eur(a.amount_cents)}` : ''}</td>
      <td class="team-row-acts"><a class="btn btn--sm" href="${printUrl('slips', p.id)}" target="_blank" rel="noopener" title="Zettel nur für ${esc(p.name)}">✂</a>
        <button class="btn btn--sm" data-pin>Neue PIN</button>
        <button class="btn btn--sm" data-active>${p.active ? 'Sperren' : 'Entsperren'}</button>
        <button class="btn btn--sm btn--ghost" data-del aria-label="${esc(p.name)} löschen">×</button></td></tr>`; }).join('') || '<tr><td colspan="8" class="muted">Noch keine Personen – unten Namen eintragen.</td></tr>'}
    </tbody></table></div>
    <form class="stack team-add" id="teamForm">
      <label class="field"><span>Personen hinzufügen</span><textarea class="input" name="text" rows="3" placeholder="Timo, Henrik, Saskia … (eine pro Zeile oder mit Komma)&#10;Optional mit festen Werten: Name;Kürzel;PIN"></textarea>
      <small>Kürzel (erste 3 Buchstaben) und PIN werden automatisch erzeugt.</small></label>
      <div class="row"><button class="btn btn--primary">Anlegen</button></div>
    </form>`;
  $('#teamOnly').onchange = async (e) => { await run(() => api('/api/admin/team/settings', { method: 'PUT', body: { teamOnly: e.target.checked } }), 'Gespeichert'); loadTeamCard(); };
  $('#teamForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await run(() => api('/api/admin/team', { method: 'POST', body: { text: e.target.text.value } }));
    if (r) { toast(`${r.created.length} angelegt: ${r.created.map((c) => `${c.name} ${c.initials}`).join(', ')}`); loadTeamCard(); }
  };
  $('#teamCard tbody').onclick = async (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const pid = tr.dataset.id; const name = tr.querySelector('b').textContent;
    if (e.target.closest('[data-pin]') && await confirmDlg(`Neue PIN für ${name}?`, 'Die alte PIN gilt sofort nicht mehr, das Gerät wird abgemeldet. Danach den neuen Zettel drucken.', { okLabel: 'Neue PIN' })) {
      const r = await run(() => api(`/api/admin/team/${pid}/pin`, { method: 'POST' }));
      if (r) { toast(`Neue PIN für ${r.name}: ${r.pin}`); loadTeamCard(); }
    }
    if (e.target.closest('[data-active]')) { if (await run(() => api(`/api/admin/team/${pid}`, { method: 'PUT', body: { active: tr.classList.contains('is-off') } }), 'Gespeichert')) loadTeamCard(); }
    if (e.target.closest('[data-del]') && await confirmDlg(`${name} löschen?`, 'Das Konto wird entfernt. Bereits protokollierte Aktionen bleiben mit dem Namen erhalten.', { okLabel: 'Löschen' })) {
      if (await run(() => api(`/api/admin/team/${pid}`, { method: 'DELETE' }), 'Gelöscht')) loadTeamCard();
    }
  };
  $('#teamCard tbody').onchange = async (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (e.target.matches('[data-admin]')) await run(() => api(`/api/admin/team/${tr.dataset.id}`, { method: 'PUT', body: { is_admin: e.target.checked } }), 'Rolle gespeichert');
  };
}

async function loadPackCard() {
  const { packages } = await api('/api/admin/sales');
  const row = (p = { count: '', price_cents: '' }) => `<div class="row pack-row">
    <label class="field"><span>Lose</span><input class="input mono" name="count" type="number" min="1" max="500" value="${p.count}" required></label>
    <label class="field"><span>Preis (€)</span><input class="input mono" name="price" inputmode="decimal" value="${p.price_cents === '' ? '' : (p.price_cents / 100).toFixed(2).replace('.', ',')}" required></label>
    <button type="button" class="btn btn--sm btn--ghost" data-del-pack aria-label="Paket entfernen">×</button></div>`;
  $('#packCard').innerHTML = `<h2>Los-Verkauf: Pakete</h2><p class="muted">Staffelpreise für die Smartphone-Kasse <code>/verkauf</code> (max. 8).</p>
    <form class="stack" id="packForm"><div id="packRows">${packages.map(row).join('')}</div>
    <div class="row"><button type="button" class="btn btn--sm" data-add-pack>+ Paket</button><button class="btn btn--primary">Pakete speichern</button></div></form>`;
  $('#packCard').onclick = (e) => {
    if (e.target.closest('[data-add-pack]')) $('#packRows').insertAdjacentHTML('beforeend', row());
    if (e.target.closest('[data-del-pack]')) e.target.closest('.pack-row').remove();
  };
  $('#packForm').onsubmit = async (e) => {
    e.preventDefault();
    const packages = $$('.pack-row', e.target).map((r) => ({ count: Number($('[name=count]', r).value), price_cents: Math.round(parseFloat($('[name=price]', r).value.replace(',', '.')) * 100) }));
    if (await run(() => api('/api/admin/sales/packages', { method: 'PUT', body: { packages } }), 'Pakete gespeichert')) loadPackCard();
  };
}

// --- Glücksrad ----------------------------------------------------------------------
async function loadWheelCard() {
  const w = await api('/api/admin/wheel');
  const total = w.segments.filter((g) => g.active && g.weight > 0 && (g.stock === null || g.stock > 0)).reduce((n, g) => n + g.weight, 0) || 1;
  const seg = (g) => `<tr data-seg="${g?.id ?? ''}">
    <td><input class="input" name="label" maxlength="30" value="${esc(g?.label ?? '')}" placeholder="Neues Segment" style="min-width:9rem"></td>
    <td><input class="input mono" name="weight" type="number" min="0" max="1000" value="${g?.weight ?? 1}" style="width:5rem"></td>
    <td class="mono">${g && g.active && (g.stock === null || g.stock > 0) ? Math.round((g.weight / total) * 100) + ' %' : '–'}</td>
    <td><input class="input mono" name="stock" type="number" min="0" value="${g?.stock ?? ''}" placeholder="∞" style="width:5rem"></td>
    <td><input type="color" name="color" value="${esc(g?.color ?? '#FFC531')}" style="width:42px;height:36px;border:2px solid var(--ink);border-radius:8px;padding:0"></td>
    <td><input type="checkbox" name="active" ${g?.active === 0 ? '' : 'checked'} style="width:22px;height:22px;accent-color:var(--ink)" aria-label="aktiv"></td>
    <td style="white-space:nowrap"><button class="btn btn--sm ${g ? '' : 'btn--gold'}" data-save-seg>${g ? 'Speichern' : 'Anlegen'}</button> ${g ? `<button class="btn btn--sm btn--ghost" data-del-seg>×</button>` : ''}</td></tr>`;
  $('#wheelCard').innerHTML = `<h2>Nieten-Glücksrad</h2>
    <p class="muted">Ausgabe-iPads: Knopf „Nieten-Glücksrad". Ziehung erfolgt gewichtet auf dem Server, Bestand wird automatisch reduziert. Leerer Bestand = Segment fällt raus. Bisher <b>${w.stats.spins}</b> Drehs${w.stats.byLabel.length ? `: ${w.stats.byLabel.map((x) => `${esc(x.label)} ${x.n}×`).join(', ')}` : ''}.</p>
    <form class="row" id="wheelSet" style="align-items:flex-end;margin-bottom:14px">
      <label class="field"><span>Nieten pro Dreh</span><input class="input mono" name="n" type="number" min="1" max="100" value="${w.blanksPerSpin}" style="width:6rem"></label>
      <button class="btn">Speichern</button></form>
    <div class="table-wrap"><table><thead><tr><th>Segment</th><th>Gewichtung</th><th>Chance</th><th>Bestand</th><th>Farbe</th><th>Aktiv</th><th></th></tr></thead>
    <tbody>${w.segments.map(seg).join('')}${seg(null)}</tbody></table></div>`;
  $('#wheelSet').onsubmit = async (e) => { e.preventDefault(); await run(() => api('/api/admin/wheel/settings', { method: 'PUT', body: { blanksPerSpin: Number(e.target.n.value) } }), 'Gespeichert'); };
  $('#wheelCard').onclick = async (e) => {
    const tr = e.target.closest('tr[data-seg]'); if (!tr) return;
    const sid = tr.dataset.seg;
    if (e.target.closest('[data-del-seg]')) {
      if (await confirmDlg('Segment löschen?', 'Das Segment verschwindet vom Glücksrad. Bisherige Drehs bleiben in der Statistik.', { okLabel: 'Löschen' })
        && await run(() => api(`/api/admin/wheel/segments/${sid}`, { method: 'DELETE' }), 'Gelöscht')) loadWheelCard();
      return;
    }
    if (!e.target.closest('[data-save-seg]')) return;
    const body = { label: $('[name=label]', tr).value, weight: Number($('[name=weight]', tr).value), stock: $('[name=stock]', tr).value, color: $('[name=color]', tr).value, active: $('[name=active]', tr).checked };
    if (await run(() => api(sid ? `/api/admin/wheel/segments/${sid}` : '/api/admin/wheel/segments', { method: sid ? 'PUT' : 'POST', body }), 'Segment gespeichert')) loadWheelCard();
  };
}

// --- Update-Knopf -------------------------------------------------------------------
const shortSha = (s) => (s ? s.slice(0, 7) : '–');
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
let updatePoll = null;

async function loadUpdate() {
  const card = $('#updateCard'); if (!card) return;
  let u;
  try { u = await api('/api/admin/update'); } catch (e) { card.innerHTML = `<h2>Update</h2><p class="notice">${esc(e.message)}</p>`; return; }
  const running = u.pending || u.state === 'running';
  const latestInfo = u.latest?.error ? `<span class="muted">GitHub nicht erreichbar (${esc(u.latest.error)})</span>`
    : u.latest ? `<span class="mono">${shortSha(u.latest.sha)}</span> · ${fmtDate(u.latest.date)}<br><small class="muted">${esc(u.latest.message)}</small>` : '<span class="muted">kein Repo hinterlegt</span>';
  card.innerHTML = `
    <h2>Update</h2>
    <p class="muted">Holt die neueste Version von GitHub${u.repo ? ` (<span class="mono">${esc(u.repo)}</span>)` : ''} und startet die App neu. Daten und PINs bleiben erhalten. Dauert ca. 1–2 Minuten.</p>
    <dl class="update-info">
      <dt>Installiert</dt><dd><span class="mono">${shortSha(u.current.sha)}</span> · ${fmtDate(u.current.date)}</dd>
      <dt>Auf GitHub</dt><dd>${latestInfo}</dd>
    </dl>
    ${running ? '<p class="notice">Update läuft … die Seite lädt danach automatisch neu.</p>'
      : u.state === 'failed' ? '<p class="notice" style="background:#F9D5D9">Letztes Update ist fehlgeschlagen – Protokoll unten prüfen.</p>'
      : u.available ? '<p class="notice">Eine neue Version ist verfügbar.</p>'
      : u.latest?.sha ? '<p class="notice notice--ok">Du bist auf dem neuesten Stand.</p>' : ''}
    ${!u.supported ? '<p class="notice">Auf diesem Server noch nicht eingerichtet: einmal in der Container-Konsole <span class="mono">cd /root/schul-tombola && git pull && bash deploy/install.sh</span> ausführen.</p>' : ''}
    <div class="row" style="margin-top:14px">
      <button class="btn ${u.available ? 'btn--primary' : ''}" data-update ${!u.supported || running ? 'disabled' : ''}>${running ? 'Update läuft …' : u.available ? 'Jetzt aktualisieren' : 'Trotzdem neu installieren'}</button>
      <button class="btn btn--ghost btn--sm" data-update-refresh>Erneut prüfen</button>
    </div>
    ${u.log ? `<details style="margin-top:14px"${u.state === 'failed' ? ' open' : ''}><summary><b>Protokoll</b></summary><pre class="update-log">${esc(u.log)}</pre></details>` : ''}`;
  if (running && !updatePoll) watchUpdate(u.current.sha);
}

function watchUpdate(fromSha) {
  const started = Date.now();
  updatePoll = setInterval(async () => {
    if (Date.now() - started > 15 * 60e3) { clearInterval(updatePoll); updatePoll = null; return; }
    try {
      const u = await api('/api/admin/update');
      if (u.state === 'ok' && !u.pending && u.current.sha !== fromSha) {
        clearInterval(updatePoll); updatePoll = null;
        toast('Update installiert – Seite lädt neu');
        setTimeout(() => location.reload(), 1500);
      } else if (u.state === 'failed' && !u.pending) {
        clearInterval(updatePoll); updatePoll = null;
        toast('Update fehlgeschlagen', 'error', 6000);
        if (current === 'settings') loadUpdate();
      }
    } catch { /* Server startet gerade neu */ }
  }, 3000);
}

$('#tab-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'general') {
    const body = { event_name: f.event_name.value, consolation_enabled: f.consolation_enabled.checked, consolation_threshold: Number(f.consolation_threshold.value) };
    if (await run(() => api('/api/admin/settings', { method: 'PUT', body }), 'Gespeichert')) $('#eventName').textContent = body.event_name;
  }
  if (f.id === 'pins') {
    if (f.pin.value !== f.pin2.value) return toast('PINs stimmen nicht überein', 'error');
    const role = f.role.value;
    if (await run(() => api(`/api/admin/pins/${role}`, { method: 'PUT', body: { pin: f.pin.value } }), 'PIN geändert')) {
      if (role === 'admin') location.href = '/login';
      f.reset();
    }
  }
});

$('#tab-settings').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if ('saveCat' in b.dataset) {
    const row = b.closest('tr'); const id = row.dataset.cat;
    const body = { name: $('[name=name]', row).value, rank: Number($('[name=rank]', row).value), show_on_display: $('[name=show_on_display]', row).checked, requires_check: $('[name=requires_check]', row).checked };
    if (await run(() => api(id ? `/api/admin/categories/${id}` : '/api/admin/categories', { method: id ? 'PUT' : 'POST', body }), 'Kategorie gespeichert')) renderSettings();
  }
  if ('updateRefresh' in b.dataset) return loadUpdate();
  if ('update' in b.dataset) {
    if (!(await confirmDlg('Jetzt aktualisieren?', 'Die App startet dabei neu und ist ca. 1–2 Minuten nicht erreichbar. Nicht während des laufenden Verkaufs am Stand ausführen.', { okLabel: 'Aktualisieren' }))) return;
    const before = (await api('/api/admin/update')).current.sha;
    if (await run(() => api('/api/admin/update', { method: 'POST' }), 'Update gestartet')) { loadUpdate(); watchUpdate(before); }
    return;
  }
  if (b.dataset.delCat) { if (await run(() => api(`/api/admin/categories/${b.dataset.delCat}`, { method: 'DELETE' }), 'Kategorie gelöscht')) renderSettings(); }
  if (b.dataset.reset === 'demo') {
    const r = await confirmDlg('Demo-Daten laden?', 'ALLE Lose, Preise, Farben, Kategorien und Protokolle werden durch eine Beispiel-Tombola ersetzt (400 Lose, 13 Preise, etwas simulierter Betrieb). Nur für Vorführungen!', { word: true, pin: true, okLabel: 'Demo laden' });
    if (r && await run(() => api('/api/admin/reset', { method: 'POST', body: { mode: 'demo', confirm: r.word, pin: r.pin } }), 'Demo-Daten geladen')) location.reload();
    return;
  }
  if (b.dataset.reset === 'testrun') {
    if (!(await confirmDlg('Testdaten zurücksetzen?', 'Alle Lose werden wieder „offen", Preis-Tausche werden rückgängig gemacht, fehlende Exemplare zurückgesetzt und alle Protokolle (Ereignisse, Audit-Log, Verkäufe, Glücksrad-Drehs, Geräteliste) gelöscht. Preise, Farben, Sortier-Zonen und Zuweisungen bleiben. Nicht während der Veranstaltung!', { okLabel: 'Weiter' }))) return;
    const r = await confirmDlg('Zweite Bestätigung', 'Das kann nicht rückgängig gemacht werden. Vorher am besten ein DB-Backup ziehen.', { word: true, pin: true, okLabel: 'Endgültig zurücksetzen' });
    if (r) await run(() => api('/api/admin/reset', { method: 'POST', body: { mode: 'testrun', confirm: r.word, pin: r.pin } }), (x) => `Zurückgesetzt: ${x.reset} Lose, ${x.swapsReverted} Tausch(e) rückgängig`);
    return;
  }
  if (b.dataset.reset) {
    const all = b.dataset.reset === 'all';
    const word = await confirmDlg(all ? 'Wirklich alles löschen?' : 'Einlösungen zurücksetzen?',
      all ? 'Alle Lose, Preise (inkl. Bilder) und das Protokoll werden unwiderruflich gelöscht. Farben, Kategorien und Einstellungen bleiben.'
        : 'Alle Lose werden wieder „offen". Preis-Zuweisungen bleiben erhalten.', { word: true, okLabel: all ? 'Endgültig löschen' : 'Zurücksetzen' });
    if (word) await run(() => api('/api/admin/reset', { method: 'POST', body: { mode: b.dataset.reset, confirm: word } }), 'Erledigt');
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.id !== 'restoreFile') return;
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const r = await confirmDlg('Backup einspielen?', `Alle aktuellen Daten werden durch „${file.name}“ ersetzt. Der jetzige Stand wird vorher auf dem Server gesichert. Die App ist danach ein paar Sekunden nicht erreichbar.`, { pin: true, okLabel: 'Backup einspielen' });
  if (!r) return;
  const form = new FormData();
  form.append('pin', r.pin);
  form.append('file', file);
  if (await run(() => api('/api/admin/restore', { method: 'POST', form }), 'Backup wird eingespielt, App startet neu …')) {
    const t0 = Date.now();
    await new Promise((ok) => setTimeout(ok, 2500));
    while (Date.now() - t0 < 60000) {
      try { if ((await fetch('/api/settings')).ok) return location.reload(); } catch {}
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    toast('Server antwortet nicht. Läuft der Dienst neu an?', 'error');
  }
});

// ============================================================================
// Router & Live
// ============================================================================
const tabs = { dashboard: async () => { await renderDashboard(); afterDashboard(); }, prizes: renderPrizes, tickets: renderTickets, assign: renderAssign, sales: renderSalesTab, settings: renderSettings };
let current = null;

async function route() {
  const name = tabs[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard';
  current = name;
  for (const a of $$('.nav__tabs a')) a.setAttribute('aria-selected', a.dataset.tab === name);
  for (const s of $$('.tab')) s.hidden = s.id !== `tab-${name}`;
  try { await tabs[name](); } catch (e) { toast(e.message, 'error'); }
  $('.main').scrollTo?.(0, 0);
}

addEventListener('hashchange', route);
$('#logoutBtn').addEventListener('click', logout);

(async () => {
  const s = await api('/api/settings');
  $('#eventName').textContent = s.eventName;
  cache.colors = await api('/api/colors');
  route();
  live('staff', {
    devices: (d) => { devState = d; devOffset = new Date(d.serverTime) - Date.now(); renderDevices(); },
    sales: (x) => { renderSales(x); if (current === 'sales' && !$('#confirmDlg').open) renderSalesTab(); },
    stats: () => {
      // Nur passive Ansichten automatisch neu zeichnen (keine offenen Formulare überschreiben)
      if (current === 'dashboard' && !document.activeElement?.closest?.('#rushForm, #beamerForm, #announceForm')) renderDashboard().then(afterDashboard);
      if (current === 'prizes' && !$('#prizeDlg').open) renderPrizes();
    },
  }, $('#live'));
})().catch((e) => toast(e.message, 'error'));
