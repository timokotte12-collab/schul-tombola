// Losraum-Dashboard: zeigt, welche Gewinne gerade abgeholt werden wollen.
import { $, api, esc, live, keepAwake, onColor, fmtTime, sound } from './common.js';

const SOUND_KEY = 'tombola.sound.losraum';
const LATE_MIN = 5;                     // ab hier wird die Wartezeit rot
const state = { known: null, pickups: [] };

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
    const cls = ['lr-item', t.requires_check ? 'is-main' : '', m >= LATE_MIN ? 'is-late' : '', t.isNew ? 'is-new' : ''].join(' ');
    return `<li class="${cls}">
      <span class="lr-item__tk" style="--c:${esc(t.color_hex)};--on:${onColor(t.color_hex)}"><small>${esc(t.color_name)}</small><b>${t.number}</b></span>
      <span class="lr-item__what">
        <span class="lr-item__title">${t.prize_tag ? `<span class="lr-item__tag">${esc(t.prize_tag)}</span>` : ''}${esc(t.prize_title)}</span>
        <span class="lr-item__where" style="display:block">${t.prize_location ? `Lagerplatz <b>${esc(t.prize_location)}</b>` : 'kein Lagerplatz eingetragen'}</span>
      </span>
      <span class="lr-item__age"><b>${m < 1 ? 'neu' : m < 60 ? `${m} Min.` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} Std.`}</b>wartet</span>
    </li>`;
  }).join('') : '<li class="lr-empty">Alles abgeholt. Nichts zu tun.</li>';
  for (const t of list) t.isNew = false;
}

async function loadPickups() {
  const list = await api('/api/pickups');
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
  live('staff', {
    stats: async (s) => { await loadPickups(); renderStats(s); },
    settings: (s) => { $('#eventName').textContent = s.eventName; },
  }, $('#live'));
  setInterval(renderQueue, 30000);                  // Wartezeiten aktuell halten
  setInterval(() => loadPickups().catch(() => {}), 60000); // Rückfall, falls ein Event verloren geht
})();
