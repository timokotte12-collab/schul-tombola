import { $, api, esc, toast, sound, confetti, live, onColor, colorShortcuts, fmtTime, ago, icon, logout, keepAwake } from './common.js';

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
};

const els = {
  colors: $('#colors'), ticket: $('#ticket'), tColor: $('#tColor'), tNum: $('#tNum'),
  check: $('#checkBtn'), result: $('#result'), pickups: $('#pickups'), pickCount: $('#pickCount'),
  history: $('#history'), barStats: $('#barStats'), live: $('#live'), sound: $('#soundBtn'),
  consol: $('#consol'), consolDots: $('#consolDots'), consolCount: $('#consolCount'),
};

const color = (id) => state.colors.find((c) => c.id === id);
const ticketChip = (t) => `<span class="res__ticket" style="--c:${esc(t.color_hex)};--on:${onColor(t.color_hex)}">${esc(t.color_name)} <b>${t.number}</b></span>`;
const statusChip = { won: '<span class="chip chip--won">Gewinn</span>', issued: '<span class="chip chip--issued">Ausgegeben</span>', blank: '<span class="chip chip--blank">Niete</span>', open: '<span class="chip">Offen</span>' };

// --- Rendering ------------------------------------------------------------------
function renderColors() {
  state.keys = colorShortcuts(state.colors);
  if (!color(state.colorId)) state.colorId = state.colors[0]?.id ?? null;
  els.colors.innerHTML = state.colors.map((c) => `
    <button class="color-btn" role="radio" aria-checked="${c.id === state.colorId}" data-id="${c.id}" aria-label="${esc(c.name)}${state.keys.get(c.id) ? ` (Taste ${state.keys.get(c.id).toUpperCase()})` : ''}"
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
  els.check.disabled = !c || !state.number;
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
  const label = { win: 'Gewinn', blank: 'Niete', repeat: 'Schon eingelöst', not_found: 'Unbekannt', issued: 'Ausgegeben', undo: 'Zurückgenommen' };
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

async function loadPickups() {
  const list = await api('/api/pickups');
  els.pickCount.textContent = list.length;
  els.pickups.innerHTML = list.length ? list.map((t) => `
    <li><span class="dot" style="background:${esc(t.color_hex)}"></span><span class="tk">${esc(t.color_name)} ${t.number}</span>
      <span class="meta"><span>${esc(t.prize_title)}</span><small>${esc(t.prize_location || 'kein Lagerplatz')} · ${ago(t.redeemed_at)}</small></span>
      <button class="btn btn--sm" data-issue="${t.id}" aria-label="Als ausgegeben markieren">${icon.check}</button></li>`).join('')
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
  state.colorId = id;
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
  if (state.busy || !state.colorId || !state.number) return;
  state.busy = true;
  try {
    const r = await api('/api/redeem', { method: 'POST', body: { colorId: state.colorId, number: Number(state.number) } });
    state.number = '';
    renderTicket();
    showResult(r);
  } catch (e) {
    sound.play('error');
    toast(e.message, 'error');
  } finally { state.busy = false; }
}

// --- Ergebnis ------------------------------------------------------------------------
function showResult(r) {
  state.result = r;
  const t = r.ticket;
  let html = '';

  if (r.result === 'win') {
    const isMain = Boolean(t.show_on_display);
    html = `<div class="res res--win">
      <div class="res__head"><h2 class="res__title">Gewinn!</h2>${ticketChip(t)}</div>
      <div class="prize ${t.prize_image ? 'prize--img' : ''}">
        ${t.prize_image ? `<img class="prize__img" src="/uploads/${esc(t.prize_image)}" alt="">` : ''}
        <div>
          <span class="prize__cat">${esc(t.category_name)}</span>
          <h3 class="prize__title">${esc(t.prize_title)}</h3>
          ${t.prize_description ? `<p class="prize__desc">${esc(t.prize_description)}</p>` : ''}
          <div class="where">${icon.pin}<div><small>Lagerplatz</small><strong>${esc(t.prize_location || 'nicht hinterlegt')}</strong></div></div>
          ${t.sponsor_name ? `<div class="sponsor">${t.sponsor_logo ? `<img src="/uploads/${esc(t.sponsor_logo)}" alt="">` : ''}<span>gesponsert von ${esc(t.sponsor_name)}</span></div>` : ''}
        </div>
      </div>
      <div class="res__actions">
        <button class="btn btn--primary btn--xl" data-act="issue">${icon.check} Preis ausgegeben</button>
        <button class="btn btn--xl" data-act="later">Später abholen</button>
        <button class="btn btn--ghost" data-act="undo">${icon.undo} Rückgängig</button>
      </div>
      <p class="res__hint">Neue Ziffer tippen = nächstes Los (Gewinn bleibt in „Abholung offen“).</p>
    </div>`;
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
  }

  if (r.result === 'repeat') {
    const info = {
      won: `Gewinn <b>${esc(t.prize_title)}</b> wurde noch <b>nicht abgeholt</b>. Lagerplatz: ${esc(t.prize_location || '–')}`,
      issued: `Preis <b>${esc(t.prize_title)}</b> wurde um <b class="mono">${fmtTime(t.issued_at)}</b> ausgegeben.`,
      blank: 'Das Los war eine Niete.',
    }[t.status];
    html = `<div class="res res--repeat res--shake">
      <div class="res__head">${icon.warn.replace('<svg', '<svg class="icon-warn"')}<h2 class="res__title">Schon eingelöst!</h2>${ticketChip(t)}</div>
      <p class="when">Eingelöst um <b>${fmtTime(t.redeemed_at)}</b> <span class="muted">(${ago(t.redeemed_at)})</span></p>
      <p class="repeat-info">${statusChip[t.status]} ${info}</p>
      <div class="res__actions">
        ${t.status === 'won' ? `<button class="btn btn--primary btn--xl" data-act="issue">${icon.check} Jetzt ausgeben</button>` : ''}
        <button class="btn btn--xl ${t.status === 'won' ? '' : 'btn--primary'}" data-act="close">Verstanden <kbd>⏎</kbd></button>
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

function closeResult() {
  state.result = null;
  els.result.hidden = true;
  els.result.innerHTML = '';
}

async function resultAction(act) {
  const t = state.result?.ticket;
  try {
    if (act === 'issue') {
      await api(`/api/tickets/${t.id}/issue`, { method: 'POST' });
      toast(`${t.color_name} ${t.number}: ${t.prize_title} ausgegeben`);
      pushHistory('issued', t);
      loadPickups();
    }
    if (act === 'undo') {
      await api(`/api/tickets/${t.id}/undo`, { method: 'POST' });
      if (state.result.result === 'blank' && state.settings.consolationEnabled && state.blanks > 0) {
        state.blanks -= 1; sessionStorage.setItem('tombola.blanks', state.blanks); renderConsol();
      }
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
  const id = e.target.closest('[data-issue]')?.dataset.issue;
  if (!id) return;
  try { const t = await api(`/api/tickets/${id}/issue`, { method: 'POST' }); toast(`${t.prize_title} ausgegeben`); pushHistory('issued', t); loadPickups(); }
  catch (ex) { toast(ex.message, 'error'); }
});
$('#consolReset').addEventListener('click', () => { state.blanks = 0; sessionStorage.setItem('tombola.blanks', 0); renderConsol(); toast('Nieten-Zähler zurückgesetzt'); });
$('#logoutBtn').addEventListener('click', logout);

const renderSound = () => { els.sound.innerHTML = sound.enabled ? icon.sound : icon.mute; els.sound.setAttribute('aria-pressed', sound.enabled); };
els.sound.addEventListener('click', () => { sound.enabled = !sound.enabled; renderSound(); if (sound.enabled) sound.play('tap'); });

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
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
  renderSound();
  sound.unlockOnTouch();
  keepAwake();
  const [settings, colors, me, stats] = await Promise.all([api('/api/settings'), api('/api/colors'), api('/api/me'), api('/api/stats')]);
  state.settings = settings;
  state.colors = colors;
  $('#eventName').textContent = settings.eventName;
  document.title = `Ausgabe · ${settings.eventName}`;
  // Admin-Knopf immer sichtbar; mit Stand-PIN angemeldet -> erst Admin-PIN abfragen
  if (me.role !== 'admin') $('#adminLink').href = '/login?next=%2Fadmin&admin=1';
  renderColors(); renderConsol(); renderHistory(); renderStats(stats);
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
