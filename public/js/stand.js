import { $, api, esc, toast, sound, confetti, live, onColor, colorShortcuts, fmtTime, ago, icon, logout, keepAwake, device, startHeartbeat } from './common.js';

const MAX_DIGITS = 6;
const state = {
  colors: [],
  keys: new Map(),          // colorId -> Taste
  colorId: Number(localStorage.getItem('tombola.color')) || null,
  number: '',
  result: null,             // aktuelles Ergebnis im Overlay
  busy: false,
  settings: { consolationEnabled: false, consolationThreshold: 5 },
  blanks: Number(sessionStorage.getItem('tombola.blanks')) || 0,
  history: JSON.parse(sessionStorage.getItem('tombola.history') || '[]'),
  station: Number(localStorage.getItem('tombola.station')) || null,
  modal: null,              // offenes Sheet (Kasse / PIN / Tausch)
  batch: null,              // Stapel-Modus: [{ colorId, number }] oder null
};

const els = {
  colors: $('#colors'), ticket: $('#ticket'), tColor: $('#tColor'), tNum: $('#tNum'),
  check: $('#checkBtn'), result: $('#result'), pickups: $('#pickups'), pickCount: $('#pickCount'),
  history: $('#history'), barStats: $('#barStats'), live: $('#live'), sound: $('#soundBtn'),
  station: $('#stationBtn'), sheet: $('#sheet'), undoBar: $('#undoBar'), wheel: $('#wheelBtn'),
  consol: $('#consol'), consolDots: $('#consolDots'), consolCount: $('#consolCount'),
};

const color = (id) => state.colors.find((c) => Number(c.id) === Number(id));
const ticketChip = (t) => `<span class="res__ticket" style="--c:${esc(t.color_hex)};--on:${onColor(t.color_hex)}">${esc(t.color_name)} <b>${t.number}</b></span>`;
const statusChip = { won: '<span class="chip chip--won">Gewinn</span>', issued: '<span class="chip chip--issued">Ausgegeben</span>', blank: '<span class="chip chip--blank">Niete</span>', open: '<span class="chip">Offen</span>' };

// --- Rendering ------------------------------------------------------------------
function renderColors() {
  state.keys = colorShortcuts(state.colors);
  if (!color(state.colorId)) state.colorId = state.colors[0] ? Number(state.colors[0].id) : null;
  els.colors.innerHTML = state.colors.map((c) => `
    <button class="color-btn" role="radio" aria-checked="${Number(c.id) === state.colorId}" data-id="${c.id}" aria-label="${esc(c.name)}${state.keys.get(c.id) ? ` (Taste ${state.keys.get(c.id).toUpperCase()})` : ''}"
      style="--c:${esc(c.hex)};--on:${onColor(c.hex)}">
      <span>${esc(c.name)}</span>${state.keys.get(c.id) ? `<kbd>${state.keys.get(c.id)}</kbd>` : ''}
    </button>`).join('') || '<p class="muted">Noch keine Farben angelegt – im Admin-Bereich einrichten.</p>';
  renderTicket();
}

function renderTicket() {
  const c = color(state.colorId);
  els.ticket.style.setProperty('--c', c?.hex || 'var(--paper-2)');
  els.tColor.textContent = c ? c.name : 'Farbe wählen';
  els.tNum.textContent = state.number || '—';
  els.tNum.classList.toggle('is-empty', !state.number);
  els.check.disabled = !state.number;   // ohne Farbe meldet check() den Grund, statt still grau zu bleiben
  for (const b of els.colors.querySelectorAll('.color-btn')) b.setAttribute('aria-checked', Number(b.dataset.id) === state.colorId);
}

function renderConsol() {
  const { consolationEnabled: on, consolationThreshold: max } = state.settings;
  els.consol.hidden = !on;
  if (!on) return;
  els.consolCount.textContent = `${state.blanks}/${max}`;
  els.consolDots.innerHTML = max <= 12 ? Array.from({ length: max }, (_, i) => `<i class="${i < state.blanks ? 'on' : ''}"></i>`).join('') : '';
}

function renderHistory() {
  const label = { win: 'Gewinn', blank: 'Niete', repeat: 'Schon eingelöst', not_found: 'Unbekannt', issued: 'Ausgegeben', undo: 'Zurückgenommen', swap: 'Getauscht' };
  els.history.innerHTML = state.history.length ? state.history.map((h) => `
    <li><span class="dot" style="background:${esc(h.hex)}"></span><span class="tk">${esc(h.color)} ${h.number}</span>
      <span class="meta"><span>${esc(label[h.kind] || h.kind)}${h.prize ? ` · ${esc(h.prize)}` : ''}</span><small>${fmtTime(h.at)}</small></span></li>`).join('')
    : '<li class="empty">Noch nichts geprüft.</li>';
}

function pushHistory(kind, t, extra = {}) {
  state.history.unshift({ kind, color: t.color_name, hex: t.color_hex, number: t.number, prize: t.prize_title, at: new Date().toISOString(), ...extra });
  state.history = state.history.slice(0, 30);
  sessionStorage.setItem('tombola.history', JSON.stringify(state.history));
  renderHistory();
}

const FORGOT_MIN = 30;   // ab hier gilt ein Gewinn als vergessen (Beamer zeigt ihn im Laufband)
async function loadPickups() {
  const list = await api('/api/pickups');
  // Hauptpreise fürs Forum: hier nur, solange der Name noch fehlt
  state.pickups = list.filter((t) => !t.secret || !t.winner_name);
  const shown = state.pickups;
  els.pickCount.textContent = shown.length;
  const late = (t) => Date.now() - new Date(t.redeemed_at) >= FORGOT_MIN * 60e3;
  const nLate = shown.filter((t) => !t.secret && late(t)).length;
  els.pickCount.classList.toggle('is-late', nLate > 0);
  els.pickCount.title = nLate ? `${nLate} seit über ${FORGOT_MIN} Min. nicht abgeholt` : '';
  els.pickups.innerHTML = shown.length ? shown.map((t) => (t.secret ? `
    <li><span class="dot" style="background:${esc(t.color_hex)}"></span><span class="tk">${esc(t.color_name)} ${t.number}</span>
      <span class="meta"><span><span class="chip chip--main">Hauptpreis</span></span><small>Name fehlt noch · ${ago(t.redeemed_at)}</small></span>
      <button class="btn btn--sm btn--gold" data-winner="${t.id}">Name</button></li>` : `
    <li class="${late(t) ? 'is-late' : ''}"><span class="dot" style="background:${esc(t.color_hex)}"></span><span class="tk">${esc(t.color_name)} ${t.number}</span>
      <span class="meta"><span>${t.prize_tag ? `<b class="tag">${esc(t.prize_tag)}</b> ` : ''}${esc(t.prize_title)}${needsCheck(t) ? ' <span class="chip chip--main">Hauptpreis</span>' : ''}</span><small>${late(t) ? '<b class="late">Vergessen?</b> ' : ''}${esc(t.prize_location || 'kein Lagerplatz')} · ${ago(t.redeemed_at)}</small></span>
      <button class="btn btn--sm" data-issue="${t.id}" aria-label="Als ausgegeben markieren">${icon.check}</button></li>`)).join('')
    : '<li class="empty">Alles abgeholt.</li>';
}

function renderStats(s) {
  els.barStats.innerHTML = `
    <span class="chip">Eingelöst ${s.tickets.redeemed}/${s.tickets.total}</span>
    <span class="chip chip--won">Gewinne ${s.tickets.won + s.tickets.issued}</span>
    <span class="chip chip--blank">Nieten ${Math.round(s.blankRate * 100)} %</span>`;
}

// --- Eingabe ------------------------------------------------------------------------
function selectColor(id) {
  if (state.result) closeResult();
  state.colorId = Number(id);
  localStorage.setItem('tombola.color', id);
  sound.play('tap');
  renderTicket();
}

function press(k) {
  if (state.result && /^\d$/.test(k)) closeResult();
  if (k === 'clear') state.number = '';
  else if (k === 'del') state.number = state.number.slice(0, -1);
  else if (/^\d$/.test(k) && state.number.length < MAX_DIGITS) state.number = (state.number + k).replace(/^0+(?=\d)/, '');
  renderTicket();
  els.ticket.classList.remove('is-bump'); void els.ticket.offsetWidth; els.ticket.classList.add('is-bump');
}

async function check() {
  if (state.busy || !state.number) return;
  if (!color(state.colorId)) { sound.play('error'); toast('Bitte zuerst die Losfarbe antippen.', 'error'); return; }
  if (state.batch) return addToBatch();
  state.busy = true;
  try {
    const r = await api('/api/redeem', { method: 'POST', body: { colorId: state.colorId, number: Number(state.number) } });
    device.mark();
    state.number = '';
    renderTicket();
    showResult(r);
  } catch (e) {
    sound.play('error');
    toast(e.message, 'error');
  } finally { state.busy = false; }
}

// --- Stapel-Modus: viele Lose sammeln, dann in einem Rutsch prüfen ------------------------
const BATCH_MAX = 60;
function renderBatch() {
  const bar = $('#batchBar');
  $('#batchBtn').setAttribute('aria-pressed', Boolean(state.batch));
  els.check.innerHTML = state.batch ? 'Zum Stapel <kbd>⏎</kbd>' : 'Los prüfen <kbd>⏎</kbd>';
  bar.hidden = !state.batch;
  if (!state.batch) return;
  const n = state.batch.length;
  bar.innerHTML = `<div class="batch-bar__head"><b>Stapel: ${n} ${n === 1 ? 'Los' : 'Lose'}</b>
      <button class="btn btn--sm btn--ghost" data-batch="cancel">Abbrechen</button>
      <button class="btn btn--sm btn--primary" data-batch="run" ${n ? '' : 'disabled'}>Alle prüfen</button></div>
    <div class="batch-bar__list">${n ? state.batch.map((b, i) => { const c = color(b.colorId); return `<button class="batch-chip" data-batch-del="${i}" style="--c:${esc(c?.hex || '#999')}" aria-label="${esc(c?.name || '')} ${b.number} entfernen"><i></i>${esc(c?.name || '?')} ${b.number} ×</button>`; }).join('') : '<span class="muted">Farbe wählen, Nummer tippen, Enter. Jedes Los landet hier.</span>'}</div>`;
}
function toggleBatch() {
  if (state.batch?.length && !confirm(`Stapel mit ${state.batch.length} Losen verwerfen?`)) return;
  state.batch = state.batch ? null : [];
  renderBatch();
}
function addToBatch() {
  const entry = { colorId: state.colorId, number: Number(state.number) };
  if (state.batch.some((b) => b.colorId === entry.colorId && b.number === entry.number)) { sound.play('repeat'); toast('Dieses Los ist schon im Stapel', 'error'); }
  else if (state.batch.length >= BATCH_MAX) { sound.play('error'); toast(`Höchstens ${BATCH_MAX} Lose pro Stapel`, 'error'); }
  else { state.batch.push(entry); sound.play('tap'); }
  state.number = ''; renderTicket(); renderBatch();
}
async function runBatch() {
  if (state.busy || !state.batch?.length) return;
  state.busy = true;
  const list = state.batch; const out = [];
  const bar = $('#batchBar');
  for (const [i, b] of list.entries()) {
    bar.querySelector('b').textContent = `Prüfe ${i + 1} von ${list.length} …`;
    try { out.push({ ...b, r: await api('/api/redeem', { method: 'POST', body: b }) }); }
    catch (e) { out.push({ ...b, error: e.message }); }
  }
  device.mark();
  state.busy = false; state.batch = null; renderBatch();
  const wins = out.filter((o) => o.r?.result === 'win');
  const blanks = out.filter((o) => o.r?.result === 'blank');
  const rest = out.filter((o) => !['win', 'blank'].includes(o.r?.result));
  for (const o of out) if (o.r?.ticket) pushHistory(o.r.result === 'win' ? 'win' : o.r.result === 'blank' ? 'blank' : 'repeat', o.r.ticket);
  if (state.settings.consolationEnabled && blanks.length) { state.blanks += blanks.length; sessionStorage.setItem('tombola.blanks', state.blanks); renderConsol(); }
  sound.play(wins.length ? (wins.some((o) => o.r.ticket.requires_check) ? 'main' : 'win') : 'blank');
  if (wins.length) confetti({ count: 80 });
  loadPickups();
  const name = (o) => `${esc(color(o.colorId)?.name || '')} ${o.number}`;
  openSheet(`<h2>Stapel geprüft: ${out.length} Lose</h2>
    <div class="batch-sum"><span class="batch-sum__win"><b>${wins.length}</b> ${wins.length === 1 ? 'Gewinn' : 'Gewinne'}</span><span><b>${blanks.length}</b> ${blanks.length === 1 ? 'Niete' : 'Nieten'}</span>${rest.length ? `<span class="batch-sum__warn"><b>${rest.length}</b> Hinweise</span>` : ''}</div>
    ${wins.length ? `<h3>Gewinne holen</h3><ul class="batch-list">${wins.map((o) => { const t = o.r.ticket; return `<li><span class="dot" style="background:${esc(t.color_hex)}"></span><b>${name(o)}</b><span>${t.prize_tag ? `<b class="tag">${esc(t.prize_tag)}</b> ` : ''}${esc(t.prize_title)}${t.secret ? '' : t.requires_check ? ' <span class="chip chip--main">Hauptpreis: Freigabe nötig</span>' : ''}</span>${t.secret ? `<button class="btn btn--sm btn--gold" data-winner="${t.id}">Name eintragen</button>` : `<small>${esc(t.prize_location || 'kein Lagerplatz')}</small>`}</li>`; }).join('')}</ul>` : ''}
    ${rest.length ? `<h3>Hinweise</h3><ul class="batch-list">${rest.map((o) => `<li><b>${name(o)}</b><span>${o.error ? esc(o.error) : o.r.result === 'repeat' ? 'schon eingelöst' : o.r.result === 'not_found' ? 'gibt es nicht' : esc(o.r.result)}</span></li>`).join('')}</ul>` : ''}
    ${blanks.length ? `<p class="muted">Nieten: ${blanks.map(name).join(', ')}</p>` : ''}
    <p class="muted">Gewinne stehen jetzt unter „Abholung offen“ und werden dort wie gewohnt abgehakt.${wins.some((o) => o.r.ticket.secret) ? ' Lose mit Hauptpreis zurückgeben: Sie müssen mit in die Turnhalle.' : ''}</p>
    <button class="btn btn--primary btn--xl" data-close style="width:100%">Fertig</button>`,
    (e) => {
      if (e.target.closest('[data-close]')) return closeSheet();
      const b = e.target.closest('[data-winner]'); if (!b) return;
      const t = wins.find((o) => o.r.ticket.id === Number(b.dataset.winner)).r.ticket;
      const html = els.sheet.querySelector('.sheet__card').innerHTML; const { onClick } = state.modal;
      // Nach dem Eintragen zurück zur Stapel-Liste, dort mit Namen statt Knopf
      askWinner(t).then((nt) => {
        openSheet(html, onClick);
        if (!nt) return;
        Object.assign(t, nt);
        els.sheet.querySelector(`[data-winner="${t.id}"]`).outerHTML = `<small>✓ ${esc(nt.winner_name)}, ${esc(nt.winner_class)}</small>`;
      });
    });
}
$('#batchBtn').addEventListener('click', toggleBatch);
$('#batchBar').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.batch === 'run') runBatch();
  else if (b.dataset.batch === 'cancel') toggleBatch();
  else if (b.dataset.batchDel !== undefined) { state.batch.splice(Number(b.dataset.batchDel), 1); renderBatch(); }
});

// --- Ergebnis ------------------------------------------------------------------------
function showResult(r) {
  state.result = r;
  const t = r.ticket;
  let html = '';

  if (r.result === 'win') {
    const isMain = Boolean(t.show_on_display || t.requires_check);
    html = winHtml(t);
    sound.play(isMain ? 'main' : 'win');
    confetti({ colors: [t.color_hex, '#FFC531', '#16130E', '#FFFFFF'], count: isMain ? 260 : 150, spread: isMain ? 1.4 : 1 });
    if (isMain) setTimeout(() => confetti({ colors: [t.color_hex, '#FFC531', '#16130E'], count: 140, origin: { x: 0.2, y: 0.6 } }), 450);
    pushHistory('win', t);
  }

  if (r.result === 'blank') {
    const { consolationEnabled: on, consolationThreshold: max } = state.settings;
    let consolHtml = '';
    if (on) {
      state.blanks += 1;
      const hit = state.blanks >= max;
      consolHtml = hit
        ? `<div class="consolbox consolbox--hit">${icon.gift}<div><strong>Trostpreis fällig!</strong><span>${max} Nieten gesammelt – Zähler startet neu.</span></div></div>`
        : `<div class="consolbox"><span class="consol__dots">${Array.from({ length: Math.min(max, 12) }, (_, i) => `<i class="${i < state.blanks ? 'on' : ''}"></i>`).join('')}</span>
           <div><strong>${state.blanks} von ${max} Nieten</strong><span>Noch ${max - state.blanks} bis zum Trostpreis.</span></div></div>`;
      if (hit) { state.blanks = 0; setTimeout(() => confetti({ count: 90, colors: ['#FFC531', '#16130E'] }), 150); }
      sessionStorage.setItem('tombola.blanks', state.blanks);
      renderConsol();
    }
    html = `<div class="res res--blank">
      <div class="res__head"><h2 class="res__title"><span>Leider</span> <span>eine</span> <span>Niete.</span></h2>${ticketChip(t)}</div>
      ${consolHtml}
      <div class="res__actions">
        <button class="btn btn--primary btn--xl" data-act="close">Weiter <kbd>⏎</kbd></button>
        <button class="btn btn--ghost" data-act="undo">${icon.undo} Rückgängig</button>
      </div>
    </div>`;
    sound.play('blank');
    pushHistory('blank', t);
    offerUndo(t, 'blank');
  }

  if (r.result === 'repeat') {
    const info = {
      won: t.secret ? `<b>Hauptpreis.</b> Er bleibt hier und wird in der Turnhalle vorgelesen. ${t.winner_name ? `Eingetragen: <b>${esc(t.winner_name)}, ${esc(t.winner_class)}</b>` : '<b>Der Name fehlt noch.</b>'}` : `Gewinn <b>${esc(t.prize_title)}</b> wurde noch <b>nicht abgeholt</b>. Lagerplatz: ${esc(t.prize_location || '–')}`,
      issued: `Preis <b>${esc(t.prize_title)}</b> wurde um <b class="mono">${fmtTime(t.issued_at)}</b> ausgegeben.`,
      blank: 'Das Los war eine Niete.',
    }[t.status];
    html = `<div class="res res--repeat res--shake">
      <div class="res__head">${icon.warn.replace('<svg', '<svg class="icon-warn"')}<h2 class="res__title">Schon eingelöst!</h2>${ticketChip(t)}</div>
      <p class="when">Eingelöst um <b>${fmtTime(t.redeemed_at)}</b> <span class="muted">(${ago(t.redeemed_at)})</span></p>
      <p class="repeat-info">${statusChip[t.status]} ${info}</p>
      <div class="res__actions">
        ${t.secret ? `<button class="btn btn--xl ${t.winner_name ? '' : 'btn--gold'}" data-act="winner">${t.winner_name ? 'Name ändern' : 'Name und Klasse eintragen'}</button>` : t.status === 'won' ? `<button class="btn btn--primary btn--xl" data-act="issue">${icon.check} Jetzt ausgeben</button>` : ''}
        <button class="btn btn--xl ${t.status === 'won' && !t.secret ? '' : 'btn--primary'}" data-act="close">Verstanden <kbd>⏎</kbd></button>
      </div>
    </div>`;
    sound.play('repeat');
    pushHistory('repeat', t);
  }

  if (r.result === 'not_found') {
    html = `<div class="res res--missing res--shake">
      <div class="res__head"><h2 class="res__title">Los unbekannt</h2></div>
      <p class="when">${esc(r.color?.name || '?')} <b>${r.number}</b> gibt es in dieser Tombola nicht.</p>
      <p class="repeat-info">Farbe und Nummer prüfen – oder das Los wurde nicht im Generator angelegt.</p>
      <div class="res__actions"><button class="btn btn--primary btn--xl" data-act="close">Nochmal eingeben <kbd>⏎</kbd></button></div>
    </div>`;
    sound.play('error');
  }

  els.result.innerHTML = html;
  els.result.hidden = false;
  els.result.querySelector('[data-act]')?.focus({ preventScroll: true });
}

const needsCheck = (t) => Boolean(t.requires_check) && !t.approved_at && t.status === 'won';

// Hauptpreis fürs Forum: nur „Hauptpreis“ zeigen, Name + Klasse aufnehmen, Los zurückgeben
function secretHtml(t) {
  const saved = Boolean(t.winner_name);
  return `<div class="res res--win res--main res--secret">
      <div class="res__head"><h2 class="res__title">Hauptpreis!</h2>${ticketChip(t)}</div>
      ${saved ? `<div class="secret-ok">${icon.check}<div><strong>${esc(t.winner_name)}, ${esc(t.winner_class)}</strong><span>${t.winner_consent ? 'Name wird in der Turnhalle vorgelesen.' : 'Name wird nicht vorgelesen, nur die Losnummer.'}</span></div></div>
        <p class="secret-say"><b>Gib Los und Gewinner-Zettel mit.</b> Beides muss mit in die Turnhalle.</p>`
    : '<p class="secret-say">Welcher Hauptpreis es ist, wird erst <b>in der Turnhalle vorgelesen</b>. Trage jetzt Name und Klasse ein.</p>'}
      <div class="res__actions">
        ${saved ? `<button class="btn btn--primary btn--xl" data-act="close">Fertig <kbd>⏎</kbd></button><a class="btn" href="/slip?id=${t.id}&print=1" target="_blank" rel="noopener">Zettel drucken</a><button class="btn" data-act="winner">Name ändern</button>`
    : '<button class="btn btn--primary btn--xl" data-act="winner">Name und Klasse eintragen</button>'}
        <button class="btn btn--ghost" data-act="undo">${icon.undo} Rückgängig</button>
      </div>
      ${saved ? '' : '<p class="res__hint">Ohne Namen bleibt das Los rechts unter „Abholung offen“ stehen.</p>'}
    </div>`;
}

// Formular für Name + Klasse. Promise liefert das gespeicherte Los oder null
function askWinner(t) {
  return new Promise((resolve) => {
    let saved = null;
    openSheet(`<form class="winner-form" autocomplete="off">
        <h2>Wer hat gewonnen?</h2><p class="muted">${esc(t.color_name)} ${t.number} · Frag, ob der Name vorgelesen werden darf.</p>
        <label class="field"><span>Vor- und Nachname</span><input class="input" name="name" maxlength="80" required minlength="2" autocapitalize="words" autocorrect="off" spellcheck="false" value="${esc(t.winner_name || '')}"></label>
        <label class="field"><span>Klasse</span><input class="input" name="klass" maxlength="40" required autocorrect="off" spellcheck="false" placeholder="z. B. 7b" value="${esc(t.winner_class || '')}"><small>Kein Schüler? „Gast“ eintragen, am besten mit Bezug: „Gast, Mutter von Tim 7b“.</small></label>
        <label class="check consent"><input type="checkbox" name="consent" ${t.winner_consent ? 'checked' : ''}> <span><b>Name darf in der Turnhalle vorgelesen werden.</b> Ohne Haken wird nur die Losnummer aufgerufen.</span></label>
        <div class="sheet__actions"><button type="button" class="btn btn--ghost btn--xl" data-close>Abbrechen</button><button class="btn btn--primary btn--xl">Speichern</button></div>
      </form>`, (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
    state.modal.onClose = () => resolve(saved);
    const f = els.sheet.querySelector('form');
    f.elements.name.focus();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const b = f.querySelector('.btn--primary'); if (b.disabled) return; b.disabled = true;
      try {
        saved = await api(`/api/tickets/${t.id}/winner`, { method: 'PUT', body: { name: f.elements.name.value, klass: f.elements.klass.value, consent: f.elements.consent.checked } });
        sound.play('tap'); toast(`${saved.winner_name} ist für die Turnhalle eingetragen`); loadPickups(); closeSheet();
      } catch (ex) { b.disabled = false; sound.play('error'); toast(ex.message, 'error'); }
    });
  });
}

function winHtml(t) {
  if (t.secret) return secretHtml(t);
  const locked = needsCheck(t);
  return `<div class="res res--win ${t.requires_check ? 'res--main' : ''}">
      ${t.requires_check ? `<div class="mainbanner ${locked ? '' : 'is-ok'}" role="alert">${icon.warn}<div>
        <strong>HAUPTPREIS! Bitte von der Standleitung gegenprüfen lassen</strong>
        <span>${locked ? 'Übergabe ist gesperrt, bis die Standleitung mit der Admin-PIN freigibt.' : `✓ Freigegeben – ${esc(t.approved_by || 'Standleitung')}, ${fmtTime(t.approved_at)}`}</span></div></div>` : ''}
      <div class="res__head"><h2 class="res__title">Gewinn!</h2>${ticketChip(t)}</div>
      <div class="prize ${t.prize_image ? 'prize--img' : ''}">
        ${t.prize_image ? `<img class="prize__img" src="/uploads/${esc(t.prize_image)}" alt="">` : ''}
        <div>
          <span class="prize__cat">${esc(t.category_name)}</span>
          <h3 class="prize__title">${esc(t.prize_title)}</h3>
          ${t.prize_description ? `<p class="prize__desc">${esc(t.prize_description)}</p>` : ''}
          <div class="where-row">
            <div class="where">${icon.pin}<div><small>Lagerplatz / Zone</small><strong>${esc(t.prize_location || 'nicht hinterlegt')}</strong></div></div>
            ${t.prize_tag ? `<div class="where where--tag"><div><small>Preis-Tag</small><strong class="mono">${esc(t.prize_tag)}</strong></div></div>` : ''}
          </div>
          ${t.sponsor_name ? `<div class="sponsor">${t.sponsor_logo ? `<img src="/uploads/${esc(t.sponsor_logo)}" alt="">` : ''}<span>gesponsert von ${esc(t.sponsor_name)}</span></div>` : ''}
        </div>
      </div>
      <div class="res__actions">
        ${locked ? `<button class="btn btn--danger btn--xl" data-act="approve">${icon.check} Standleitung freigeben</button>` : ''}
        <button class="btn btn--primary btn--xl" data-act="issue" ${locked ? 'disabled aria-disabled="true"' : ''}>${icon.check} Preis übergeben (Abhaken)</button>
        <button class="btn btn--xl" data-act="later">Später abholen</button>
        <button class="btn btn--ghost" data-act="undo">${icon.undo} Rückgängig</button>
        <button class="btn btn--ghost btn--danger-ghost" data-act="swap">Preis tauschen (Notfall)</button>
      </div>
      <p class="res__hint">Neue Ziffer tippen = nächstes Los (Gewinn bleibt in „Abholung offen“).</p>
    </div>`;
}

function rerenderWin(t) {
  state.result = { result: 'win', ticket: t };
  els.result.innerHTML = winHtml(t);
  els.result.querySelector('[data-act]:not([disabled])')?.focus({ preventScroll: true });
}

// --- Sheets: Kasse, PIN-Pad (ohne Systemtastatur), Preis-Tausch -----------------------
function openSheet(html, onClick) {
  els.sheet.innerHTML = `<div class="sheet__card">${html}</div>`;
  els.sheet.hidden = false;
  state.modal = { onClick };
}
function closeSheet() {
  els.sheet.hidden = true; els.sheet.innerHTML = '';
  const m = state.modal; state.modal = null;
  m?.onClose?.();
}

function renderStation() {
  els.station.textContent = state.station ? `Kasse ${state.station}` : 'Kasse wählen';
  els.station.classList.toggle('is-unset', !state.station);
}

function pickStation() {
  openSheet(`<div class="mode-pick"><button class="is-on" disabled>🎁 Preis-Ausgabe</button><button data-mode="verkauf">💶 Los-Verkauf</button></div>
    <h2>An welcher Kasse steht dieses iPad?</h2>
    <p class="muted">Wird im Abschlussbericht pro Kasse ausgewertet.</p>
    <div class="station-grid">${[1, 2, 3, 4, 5].map((n) => `<button class="station-pick ${n === state.station ? 'is-on' : ''}" data-st="${n}">${n}</button>`).join('')}</div>
    ${state.station ? '<button class="btn btn--ghost" data-close>Abbrechen</button>' : ''}`, (e) => {
    if (e.target.closest('[data-mode]')) { localStorage.setItem('tombola.mode', 'verkauf'); location.href = '/verkauf'; return; }
    const n = Number(e.target.closest('[data-st]')?.dataset.st);
    if (n) { state.station = n; localStorage.setItem('tombola.station', n); renderStation(); closeSheet(); toast(`Dieses iPad ist jetzt Kasse ${n}`); }
    else if (e.target.closest('[data-close]')) closeSheet();
  });
}

// PIN über Bildschirm-Ziffernblock – Promise liefert PIN oder null
function askPin(title, hint) {
  return new Promise((resolve) => {
    let pin = '';
    const draw = () => { const o = els.sheet.querySelector('.pin-dots'); if (o) o.innerHTML = pin ? '•'.repeat(pin.length) : '<span class="muted">Admin-PIN</span>'; };
    openSheet(`<h2>${esc(title)}</h2><p class="muted">${esc(hint)}</p>
      <div class="pin-dots mono" aria-live="polite"></div>
      <div class="numpad numpad--pin">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-p="${n}">${n}</button>`).join('')}
        <button data-p="clear" class="numpad__fn">C</button><button data-p="0">0</button><button data-p="del" class="numpad__fn" aria-label="Löschen">${icon.del}</button></div>
      <div class="sheet__actions"><button class="btn btn--ghost btn--xl" data-close>Abbrechen</button><button class="btn btn--primary btn--xl" data-ok>Bestätigen</button></div>`,
    (e) => {
      const k = e.target.closest('[data-p]')?.dataset.p;
      if (k) state.modal.key(k);
      else if (e.target.closest('[data-ok]')) state.modal.key('ok');
      else if (e.target.closest('[data-close]')) closeSheet();
    });
    let done = false;
    state.modal.key = (k) => {
      if (k === 'ok') { if (pin.length >= 4) { done = true; closeSheet(); resolve(pin); } return; }
      if (k === 'clear') pin = ''; else if (k === 'del') pin = pin.slice(0, -1); else if (/^\d$/.test(k) && pin.length < 12) pin += k;
      draw();
    };
    state.modal.onClose = () => { if (!done) resolve(null); };
    draw();
  });
}

async function approveTicket(t) {
  for (;;) {
    const pin = await askPin('Vier-Augen-Check', `Standleitung: ${t.prize_title} (${t.color_name} ${t.number}) mit Admin-PIN freigeben.`);
    if (!pin) return null;
    try {
      const nt = await api(`/api/tickets/${t.id}/approve`, { method: 'POST', body: { pin } });
      sound.play('tap'); toast('Hauptpreis freigegeben – jetzt übergeben');
      return nt;
    } catch (e) { sound.play('error'); toast(e.message, 'error'); if (!/PIN/.test(e.message)) return null; }
  }
}

async function swapFlow(t) {
  let pin, all = false, data;
  for (;;) {
    pin = await askPin('Preis tauschen (Notfall)', 'Nur für die Standleitung: Admin-PIN eingeben.');
    if (!pin) return;
    try { data = await api(`/api/tickets/${t.id}/swap-options`, { method: 'POST', body: { pin, all } }); break; }
    catch (e) { sound.play('error'); toast(e.message, 'error'); if (!/PIN/.test(e.message)) return; }
  }
  const draw = () => openSheet(`<h2>Ersatzpreis wählen</h2>
    <p class="muted">„${esc(t.prize_title)}“ wird als <b>fehlend / zu prüfen</b> markiert. Los ${esc(t.color_name)} ${t.number} bekommt den gewählten Preis.</p>
    <label class="switch-row"><input type="checkbox" data-all ${all ? 'checked' : ''}> Alle Kategorien anzeigen</label>
    <ul class="swap-list">${data.options.length ? data.options.map((p) => `<li><button data-pid="${p.id}">
        <span><b>${esc(p.title)}</b><small>${esc(p.category_name)}${p.sponsor_name ? ` · ${esc(p.sponsor_name)}` : ''}</small></span>
        <span class="swap-where"><small>${esc(p.location || 'kein Lagerplatz')}</small>${p.tag ? `<b class="tag">${esc(p.tag)}</b>` : ''}<em>${p.free} frei</em></span></button></li>`).join('')
      : '<li class="empty">Keine freien Preise${all ? "" : " in dieser Kategorie – „Alle Kategorien“ probieren"}.</li>'}</ul>
    <div class="sheet__actions"><button class="btn btn--ghost btn--xl" data-close>Abbrechen</button></div>`, async (e) => {
    if (e.target.closest('[data-all]')) {
      all = e.target.checked;
      try { data = await api(`/api/tickets/${t.id}/swap-options`, { method: 'POST', body: { pin, all } }); draw(); } catch (ex) { toast(ex.message, 'error'); }
      return;
    }
    if (e.target.closest('[data-close]')) return closeSheet();
    const pid = Number(e.target.closest('[data-pid]')?.dataset.pid);
    if (!pid) return;
    try {
      const nt = await api(`/api/tickets/${t.id}/swap`, { method: 'POST', body: { pin, newPrizeId: pid } });
      closeSheet();
      sound.play('win');
      toast(`Getauscht: ${nt.prize_title} – ${nt.prize_location || 'kein Lagerplatz'}${nt.prize_tag ? ` · Tag ${nt.prize_tag}` : ''}`, 'ok', 6000);
      pushHistory('swap', nt);
      rerenderWin(nt); els.result.hidden = false;
      loadPickups();
    } catch (ex) { sound.play('error'); toast(ex.message, 'error'); }
  });
  draw();
}

// --- 30-Sekunden-Undo ("Letzte Buchung korrigieren") ------------------------------
const UNDO_MS = 30000;
let undoTimer = null;
function offerUndo(t, kind) {
  clearInterval(undoTimer);
  const until = Date.now() + UNDO_MS;
  const draw = () => {
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    if (!left) return hideUndo();
    els.undoBar.innerHTML = `<button class="undo-bar__btn" data-undo>${icon.undo}<span><b>Letzte Buchung rückgängig machen</b>
      <small>${kind === 'blank' ? 'Niete' : 'Ausgegeben'}: <i style="background:${esc(t.color_hex)}"></i>${esc(t.color_name)} ${t.number}${t.prize_title && kind !== 'blank' ? ` · ${esc(t.prize_title)}` : ''}</small></span>
      <em class="mono">${left}s</em></button><i class="undo-bar__time" style="width:${((until - Date.now()) / UNDO_MS) * 100}%"></i>`;
  };
  els.undoBar.hidden = false;
  els.undoBar.dataset.id = t.id; els.undoBar.dataset.kind = kind;
  els.undoBar._ticket = t;
  draw();
  undoTimer = setInterval(draw, 250);
}
function hideUndo() { clearInterval(undoTimer); els.undoBar.hidden = true; els.undoBar.innerHTML = ''; }
els.undoBar.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-undo]')) return;
  const t = els.undoBar._ticket; const kind = els.undoBar.dataset.kind;
  try {
    await api(`/api/tickets/${t.id}/undo`, { method: 'POST' });
    device.mark();
    if (kind === 'blank' && state.settings.consolationEnabled && state.blanks > 0) {
      state.blanks -= 1; sessionStorage.setItem('tombola.blanks', state.blanks); renderConsol();
    }
    if (state.result?.ticket?.id === t.id) closeResult();
    hideUndo();
    sound.play('tap');
    toast(`${t.color_name} ${t.number} korrigiert – Los ist wieder offen`);
    pushHistory('undo', t);
    loadPickups();
  } catch (ex) { sound.play('error'); toast(ex.message, 'error'); }
});

// --- Nieten-Glücksrad ---------------------------------------------------------------
let wheelCfg = { blanksPerSpin: 10, segments: [] };
function wheelSvg(segs) {
  const n = segs.length; const a = 360 / n; const R = 100;
  const pt = (deg) => [R + R * Math.sin((deg * Math.PI) / 180), R - R * Math.cos((deg * Math.PI) / 180)];
  return `<svg viewBox="0 0 200 200" class="wheel__svg">${segs.map((sg, i) => {
    const [x1, y1] = pt(i * a); const [x2, y2] = pt((i + 1) * a);
    const mid = i * a + a / 2;
    const dark = onColor(sg.color) === '#fff';
    return `<path d="M100 100 L${x1} ${y1} A100 100 0 ${a > 180 ? 1 : 0} 1 ${x2} ${y2} Z" fill="${esc(sg.color)}" stroke="#16130E" stroke-width="1.2"/>
      <text x="100" y="24" transform="rotate(${mid} 100 100)" text-anchor="middle" font-size="${n > 8 ? 7 : 9}" font-weight="800" fill="${dark ? '#fff' : '#16130E'}">${esc(sg.label.length > 16 ? sg.label.slice(0, 15) + '…' : sg.label)}</text>`;
  }).join('')}<circle cx="100" cy="100" r="13" fill="#16130E"/><circle cx="100" cy="100" r="6" fill="#FFC531"/></svg>`;
}
let wheelRot = 0;
async function openWheel() {
  try { wheelCfg = await api('/api/wheel'); } catch (e) { return toast(e.message, 'error'); }
  const segs = wheelCfg.segments.filter((sg) => sg.weight > 0 && (sg.stock === null || sg.stock > 0));
  if (!segs.length) return toast('Glücksrad ist leer – Bestand im Admin auffüllen', 'error');
  const have = state.settings.consolationEnabled ? state.blanks : null;
  openSheet(`<div class="wheel">
      <h2>Nieten-Glücksrad</h2>
      <p class="muted"><b>${wheelCfg.blanksPerSpin} Nieten = 1 Dreh.</b> Nieten-Lose einsammeln, dann drehen.${have !== null ? ` Zähler an diesem iPad: <b>${have}</b>` : ''}</p>
      <div class="wheel__stage"><div class="wheel__pointer"></div><div class="wheel__rotor" style="transform:rotate(${wheelRot}deg)">${wheelSvg(segs)}</div></div>
      <div class="wheel__result" aria-live="assertive"></div>
      <div class="sheet__actions"><button class="btn btn--ghost btn--xl" data-close>Schließen</button><button class="btn btn--primary btn--xl" data-spin>Drehen!</button></div>
    </div>`, async (e) => {
    if (e.target.closest('[data-close]')) return closeSheet();
    const b = e.target.closest('[data-spin]');
    if (!b || b.disabled) return;
    b.disabled = true;
    try {
      const res = await api('/api/wheel/spin', { method: 'POST', body: { deviceName: deviceName() } });
      device.mark();
      const idx = Math.max(0, segs.findIndex((sg) => sg.id === res.segmentId));
      const a = 360 / segs.length;
      const jitter = (Math.random() - 0.5) * a * 0.6;
      const target = 360 - (idx * a + a / 2) + jitter;
      wheelRot += 360 * 6 + ((target - (wheelRot % 360)) + 360) % 360;
      const rotor = $('.wheel__rotor', els.sheet);
      rotor.style.transform = `rotate(${wheelRot}deg)`;
      tick(4600);
      setTimeout(() => {
        const out = $('.wheel__result', els.sheet); if (!out) return;
        out.innerHTML = `<b class="${res.nothing ? 'is-nothing' : ''}">${esc(res.label)}</b>`;
        if (res.nothing) sound.play('blank');
        else { sound.play('win'); confetti({ count: 140, colors: ['#FFC531', '#16130E', '#2BA84A'] }); }
        if (state.settings.consolationEnabled && state.blanks >= wheelCfg.blanksPerSpin) {
          state.blanks -= wheelCfg.blanksPerSpin; sessionStorage.setItem('tombola.blanks', state.blanks); renderConsol();
        }
        b.disabled = false; b.textContent = 'Nochmal drehen';
      }, 4700);
    } catch (ex) { sound.play('error'); toast(ex.message, 'error'); b.disabled = false; }
  });
}
// Klick-Geräusch während das Rad läuft (wird langsamer)
function tick(total) {
  let t = 0; let gap = 40;
  const step = () => { if (t > total - 300) return; sound.play('tap'); t += gap; gap *= 1.09; setTimeout(step, gap); };
  step();
}
const deviceName = () => (state.station ? `Ausgabe Kasse ${state.station}` : 'Ausgabe');

function closeResult() {
  state.result = null;
  els.result.hidden = true;
  els.result.innerHTML = '';
}

async function resultAction(act) {
  const t = state.result?.ticket;
  try {
    if (act === 'approve') {
      const nt = await approveTicket(t);
      if (nt) rerenderWin(nt);
      return;
    }
    if (act === 'winner') { const nt = await askWinner(t); if (nt && state.result?.ticket?.id === t.id) rerenderWin(nt); return; }
    if (act === 'swap') return swapFlow(t);
    if (act === 'issue') {
      if (needsCheck(t)) { const nt = await approveTicket(t); if (nt) rerenderWin(nt); return; }
      const it = await api(`/api/tickets/${t.id}/issue`, { method: 'POST' });
      device.mark(); offerUndo(it, 'issued');
      toast(`${t.color_name} ${t.number}: ${t.prize_title} ausgegeben`);
      pushHistory('issued', t);
      loadPickups();
    }
    if (act === 'undo') {
      await api(`/api/tickets/${t.id}/undo`, { method: 'POST' });
      if (state.result.result === 'blank' && state.settings.consolationEnabled && state.blanks > 0) {
        state.blanks -= 1; sessionStorage.setItem('tombola.blanks', state.blanks); renderConsol();
      }
      if (els.undoBar.dataset.id === String(t.id)) hideUndo();
      toast(`${t.color_name} ${t.number} zurückgenommen – wieder offen`);
      pushHistory('undo', t);
    }
    closeResult();
  } catch (e) { toast(e.message, 'error'); }
}

// --- Events --------------------------------------------------------------------------
els.colors.addEventListener('click', (e) => {
  const b = e.target.closest('.color-btn');
  if (b) selectColor(Number(b.dataset.id));
});
$('#numpad').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) press(b.dataset.k);
});
els.check.addEventListener('click', check);
els.result.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act) resultAction(act === 'later' ? 'close' : act);
  else if (e.target === els.result) closeResult();
});
els.pickups.addEventListener('click', async (e) => {
  const wid = Number(e.target.closest('[data-winner]')?.dataset.winner);
  if (wid) { askWinner(state.pickups.find((p) => p.id === wid)); return; }
  const id = e.target.closest('[data-issue]')?.dataset.issue;
  if (!id) return;
  try {
    const cur = state.pickups.find((p) => p.id === Number(id));
    if (cur && needsCheck(cur) && !(await approveTicket(cur))) return;
    const t = await api(`/api/tickets/${id}/issue`, { method: 'POST' }); device.mark(); offerUndo(t, 'issued'); toast(`${t.prize_title} ausgegeben`); pushHistory('issued', t); loadPickups();
  }
  catch (ex) { toast(ex.message, 'error'); }
});
$('#consolReset').addEventListener('click', () => { state.blanks = 0; sessionStorage.setItem('tombola.blanks', 0); renderConsol(); toast('Nieten-Zähler zurückgesetzt'); });
$('#logoutBtn').addEventListener('click', logout);
els.station.addEventListener('click', pickStation);
els.wheel.addEventListener('click', openWheel);
els.sheet.addEventListener('click', (e) => {
  if (e.target === els.sheet) return closeSheet();
  state.modal?.onClick?.(e);
});

const renderSound = () => { els.sound.innerHTML = sound.enabled ? icon.sound : icon.mute; els.sound.setAttribute('aria-pressed', sound.enabled); };
els.sound.addEventListener('click', () => { sound.enabled = !sound.enabled; renderSound(); if (sound.enabled) sound.play('tap'); });

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (state.modal) {
    if (e.key === 'Escape') closeSheet();
    else if (state.modal.key) {
      const k = /^\d$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'del' : e.key === 'Enter' ? 'ok' : null;
      if (k) { state.modal.key(k); e.preventDefault(); }
    }
    return;
  }
  const key = e.key.toLowerCase();
  if (/^\d$/.test(e.key)) { press(e.key); flash(e.key); e.preventDefault(); return; }
  if (e.key === 'Backspace') { press('del'); flash('del'); e.preventDefault(); return; }
  if (e.key === 'Escape') { state.result ? closeResult() : press('clear'); return; }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (state.result && !state.number) {
      const focused = document.activeElement?.closest?.('[data-act]');
      return focused ? resultAction(focused.dataset.act === 'later' ? 'close' : focused.dataset.act) : closeResult();
    }
    return check();
  }
  for (const [id, k] of state.keys) if (k === key) { selectColor(id); e.preventDefault(); return; }
});

function flash(k) {
  const b = document.querySelector(`#numpad [data-k="${k}"]`);
  if (!b) return;
  b.classList.add('is-hit'); setTimeout(() => b.classList.remove('is-hit'), 110);
}

// --- Start -----------------------------------------------------------------------------
(async function init() {
  $('#numpad [data-k="del"]').innerHTML = icon.del;
  $('#logoutBtn').innerHTML = icon.logout;
  if (localStorage.getItem('tombola.mode') === 'verkauf') { location.replace('/verkauf'); return; }
  renderSound();
  sound.unlockOnTouch();
  startHeartbeat(() => ({ name: deviceName(), mode: 'ausgabe', station: state.station }));
  keepAwake();
  const [settings, colors, me, stats] = await Promise.all([api('/api/settings'), api('/api/colors'), api('/api/me'), api('/api/stats')]);
  state.settings = settings;
  state.colors = colors;
  $('#eventName').textContent = settings.eventName;
  document.title = `Ausgabe · ${settings.eventName}`;
  // Admin-Knopf immer sichtbar; mit Stand-PIN angemeldet -> erst Admin-PIN abfragen
  if (me.role !== 'admin') $('#adminLink').href = '/login?next=%2Fadmin&admin=1';
  // Angemeldete Person sichtbar machen (Kürzel-Chip neben dem Logout)
  if (me.user) {
    const chip = Object.assign(document.createElement('span'), { className: 'chip mono who-chip', textContent: me.user.initials, title: `Angemeldet: ${me.user.name}` });
    $('#logoutBtn').before(chip);
  }
  renderColors(); renderConsol(); renderHistory(); renderStats(stats); renderStation();
  if (!state.station) pickStation();
  loadPickups();
  live('staff', {
    settings: (s) => {
      state.settings = s;
      $('#eventName').textContent = s.eventName;
      renderConsol();
    },
    stats: (s) => {
      renderStats(s);
      loadPickups();
      // Farbänderungen aus dem Admin übernehmen
      if (JSON.stringify(s.colors.map((c) => [c.id, c.name, c.hex])) !== JSON.stringify(state.colors.map((c) => [c.id, c.name, c.hex]))) {
        state.colors = s.colors; renderColors();
      }
    },
  }, els.live);
  setInterval(loadPickups, 60000); // "vor X Min." aktuell halten
})().catch((e) => toast(e.message, 'error', 6000));
