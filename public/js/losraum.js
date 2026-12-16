// Losraum-Dashboard: zeigt, welche Gewinne gerade abgeholt werden wollen.
import { $, api, esc, live, keepAwake, onColor, fmtTime, sound } from './common.js';

const SOUND_KEY = 'tombola.sound.losraum';
const LATE_MIN = 5;                     // ab hier wird die Wartezeit rot
const FORGOT_MIN = 30;                  // ab hier gilt der Gewinn als vergessen
const state = { known: null, pickups: [], stats: null, overview: null, view: 'queue', timer: null };
const ROTATE_KEY = 'tombola.losraum.rotate';

const soundOn = () => localStorage.getItem(SOUND_KEY) === '1';
function renderSound() {
  const b = $('#soundBtn');
  b.setAttribute('aria-pressed', soundOn());
  b.textContent = soundOn() ? 'Ton an' : 'Ton aus';
}
$('#soundBtn').addEventListener('click', () => { localStorage.setItem(SOUND_KEY, soundOn() ? '0' : '1'); renderSound(); });

const minutes = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));

function renderQueue() {
  const list = state.pickups;
  $('#qCount').textContent = list.length;
  $('#queue').innerHTML = list.length ? list.map((t) => {
    const m = minutes(t.redeemed_at);
    const cls = ['lr-item', t.requires_check ? 'is-main' : '', m >= LATE_MIN ? 'is-late' : '', m >= FORGOT_MIN ? 'is-forgot' : '', t.isNew ? 'is-new' : ''].join(' ');
    return `<li class="${cls}">
      <span class="lr-item__tk" style="--c:${esc(t.color_hex)};--on:${onColor(t.color_hex)}"><small>${esc(t.color_name)}</small><b>${t.number}</b></span>
      <span class="lr-item__what">
        <span class="lr-item__title">${t.prize_tag ? `<span class="lr-item__tag">${esc(t.prize_tag)}</span>` : ''}${esc(t.prize_title)}</span>
        <span class="lr-item__where" style="display:block">${t.prize_location ? `Lagerplatz <b>${esc(t.prize_location)}</b>` : 'kein Lagerplatz eingetragen'}</span>
      </span>
      <span class="lr-item__age">${m >= FORGOT_MIN ? '<em>vergessen?</em>' : ''}<b>${m < 1 ? 'neu' : m < 60 ? `${m} Min.` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} Std.`}</b>wartet</span>
    </li>`;
  }).join('') : '<li class="lr-empty">Alles abgeholt. Nichts zu tun.</li>';
  for (const t of list) t.isNew = false;
}

async function loadPickups() {
  const list = (await api('/api/pickups')).filter((t) => !t.secret);   // Hauptpreise bleiben bis zur Verlesung in der Turnhalle liegen
  const ids = new Set(list.map((t) => t.id));
  const fresh = state.known ? list.filter((t) => !state.known.has(t.id)) : [];
  for (const t of list) t.isNew = fresh.some((f) => f.id === t.id);
  state.known = ids;
  state.pickups = list;
  renderQueue();
  if (fresh.length && soundOn()) {
    const wasOn = sound.enabled; sound.enabled = true;
    sound.play(fresh.some((t) => t.requires_check) ? 'main' : 'win');
    sound.enabled = wasOn;
  }
}

const FEED = { redeem_win: 'Gewinn', redeem_blank: 'Niete', redeem_repeat: 'Doppelt', issue: 'Ausgegeben', undo: 'Rückgängig' };
function renderStats(s) {
  state.stats = s;
  if (state.view === 'stats') renderOverview();
  const t = s.tickets;
  $('#kpis').innerHTML = `
    <div class="is-hot"><dt>Zu holen</dt><dd>${state.pickups.length}</dd></div>
    <div><dt>Ausgegeben</dt><dd>${t.issued}</dd></div>
    <div><dt>Eingelöst</dt><dd>${t.redeemed}</dd></div>
    <div><dt>Noch offen</dt><dd>${t.open}</dd></div>`;
  $('#stock').innerHTML = s.categories.map((c) => `<li><span>${esc(c.name)}</span><b>${c.remaining}</b></li>`).join('');
  $('#feed').innerHTML = s.recent.slice(0, 12).map((e) => `
    <li class="${e.type === 'redeem_win' ? 'is-win' : ''}"><span class="dot" style="background:${esc(e.color_hex || '#999')}"></span>
      <span>${esc(e.color_name || '')} ${e.number ?? ''} · ${FEED[e.type] || e.type}${e.prize_title && e.type !== 'redeem_blank' ? `: ${esc(e.prize_title)}` : ''}</span>
      <small>${fmtTime(e.ts).slice(0, 5)}</small></li>`).join('');
}

// --- Übersicht ---------------------------------------------------------------------------
const eur = (c) => (c / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
function renderOverview() {
  const s = state.stats, o = state.overview;
  if (!s) return;
  const t = s.tickets;
  const tile = (label, value, note = '', cls = '', meter = null) => `<dl class="lr-tile ${cls}"><dt>${label}</dt><dd>${value}</dd>${note ? `<small>${note}</small>` : ''}${meter === null ? '' : `<div class="lr-meter"><i style="width:${meter}%"></i></div>`}</dl>`;
  $('#tiles').innerHTML = [
    o ? tile('Lose verkauft', o.sales.tickets, `${eur(o.sales.amount_cents)} Umsatz`, 'lr-tile--board') : '',
    tile('Lose eingelöst', t.redeemed, `von ${t.total} · ${pct(t.redeemed, t.total)} %`, '', pct(t.redeemed, t.total)),
    tile('Gewinne', t.won + t.issued, `${pct(t.won + t.issued, t.redeemed)} % der eingelösten`, 'lr-tile--gold'),
    tile('Nieten', t.blank, `${Math.round(s.blankRate * 100)} % · geplant ${Math.round(s.plannedBlankRate * 100)} %`),
    tile('Preise ausgegeben', t.issued, `von ${t.won + t.issued} Gewinnen`, '', pct(t.issued, t.won + t.issued)),
    tile('Wartet auf Abholung', state.pickups.length, state.pickups.length ? 'siehe „Jetzt holen“' : 'alles abgeholt'),
    o ? tile('Glücksrad-Drehs', o.spins) : '',
  ].join('');
  const byHour = new Map(s.hourly.map((h) => [Number(h.hour), h.n]));
  const now = new Date().getHours();
  const hours = Array.from({ length: 8 }, (_, i) => (now - 7 + i + 24) % 24);
  const max = Math.max(1, ...hours.map((h) => byHour.get(h) || 0));
  $('#hours').innerHTML = hours.map((h) => { const n = byHour.get(h) || 0; return `<div><span>${n || ''}</span><i style="height:${(n / max) * 100}%"></i><small>${String(h).padStart(2, '0')}</small></div>`; }).join('');
  $('#cats').innerHTML = s.categories.map((c) => `<div><b>${c.remaining}</b><span>${esc(c.name)}</span></div>`).join('');
}
async function loadOverview() { state.overview = await api('/api/overview'); renderOverview(); }

// --- Ansicht wechseln ----------------------------------------------------------------------
function showView(v) {
  state.view = v;
  $('#viewQueue').hidden = v !== 'queue';
  $('#viewStats').hidden = v !== 'stats';
  $('#tabQueue').setAttribute('aria-selected', v === 'queue');
  $('#tabStats').setAttribute('aria-selected', v === 'stats');
  if (v === 'stats') renderOverview();
}
function startRotation() {
  clearInterval(state.timer);
  const sec = Number(localStorage.getItem(ROTATE_KEY) ?? 60);
  $('#rotate').value = String(sec);
  if (sec > 0) state.timer = setInterval(() => showView(state.view === 'queue' ? 'stats' : 'queue'), sec * 1000);
}
for (const b of document.querySelectorAll('.lr-views button')) b.addEventListener('click', () => { showView(b.dataset.view); startRotation(); });
$('#rotate').addEventListener('change', (e) => { localStorage.setItem(ROTATE_KEY, e.target.value); startRotation(); });

function tickClock() {
  $('#clock').textContent = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

(async function init() {
  renderSound();
  sound.unlockOnTouch();
  keepAwake();
  tickClock();
  setInterval(tickClock, 10000);
  const [settings, stats] = await Promise.all([api('/api/settings'), api('/api/stats')]);
  $('#eventName').textContent = settings.eventName;
  document.title = `Losraum · ${settings.eventName}`;
  await loadPickups();
  renderStats(stats);
  await loadOverview().catch(() => {});
  startRotation();
  live('staff', {
    stats: async (s) => { await loadPickups(); renderStats(s); loadOverview().catch(() => {}); },
    settings: (s) => { $('#eventName').textContent = s.eventName; },
  }, $('#live'));
  setInterval(renderQueue, 30000);                  // Wartezeiten aktuell halten
  setInterval(() => loadPickups().catch(() => {}), 60000); // Rückfall, falls ein Event verloren geht
})();
