import { $, esc, live, confetti, sound, keepAwake, audioContext } from './common.js';
import { playSfx } from './sfx.js';
import { wheelSvg } from './wheel.js';

const WIN_DURATION = 13000;
const queue = [];
let showing = false;
let lastState = null;

const GIFT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>';
const SPOT_MS = 9000;
let spotIdx = 0;
let spotTimer = null;

// Bild oder gestalteter Platzhalter (Geschenk-Symbol statt Buchstabe)
const visual = (p, cls) => p.image
  ? `<img class="${cls}" src="/uploads/${esc(p.image)}" alt="">`
  : `<div class="${cls} ph">${GIFT}</div>`;
const sponsorHtml = (p, cls) => (p.sponsor_name
  ? `<p class="${cls}">${p.sponsor_logo ? `<img src="/uploads/${esc(p.sponsor_logo)}" alt="">` : ''}<span>gesponsert von <b>${esc(p.sponsor_name)}</b></span></p>` : '');

function renderState(s) {
  lastState = s;
  $('#eventName').textContent = s.eventName;
  document.title = `${s.eventName} · Live`;
  $('#sRedeemed').textContent = `${s.totals.redeemed}/${s.totals.total}`;
  $('#sWins').textContent = s.totals.wins;
  $('#sBar').style.width = `${s.totals.total ? (s.totals.redeemed / s.totals.total) * 100 : 0}%`;
  renderTension(s.counts || []);
  if (s.rush) renderRush(s.rush);
  renderRecent(s.lastWins || []);

  const available = s.prizes.filter((p) => p.remaining > 0);
  $('#potCount').textContent = available.reduce((n, p) => n + p.remaining, 0) || '';
  const sorted = [...available, ...s.prizes.filter((p) => p.remaining <= 0)];
  $('#prizes').innerHTML = sorted.length ? sorted.map((p, i) => `
    <article class="pcard ${p.remaining <= 0 ? 'is-gone' : ''}" data-id="${p.id}" style="--i:${i}">
      ${visual(p, 'pcard__img')}
      <div class="pcard__body">
        <h3 class="pcard__title">${esc(p.title)}</h3>
        ${p.sponsor_name ? `<span class="pcard__sponsor">${p.sponsor_logo ? `<img src="/uploads/${esc(p.sponsor_logo)}" alt="">` : ''}${esc(p.sponsor_name)}</span>` : ''}
      </div>
      ${p.quantity > 1 && p.remaining > 0 ? `<span class="pcard__left">${p.remaining}×</span>` : ''}
    </article>`).join('')
    : '<p class="d-empty">Die Hauptpreise werden gleich vorgestellt …</p>';
  requestAnimationFrame(autoScroll);
  renderSpot(true);
  renderTicker(s);
  applyBeamer(s.beamer);
}

// Großer Hauptpreis im Rampenlicht – wechselt automatisch
function renderSpot(keep = false) {
  const el = $('#spot');
  const list = (lastState?.prizes || []).filter((p) => p.remaining > 0);
  if (!list.length) {
    el.innerHTML = lastState?.prizes?.length
      ? '<div class="spot__done"><b>Alle Hauptpreise sind vergeben!</b><span>Herzlichen Glückwunsch an alle Gewinner – und danke an unsere Sponsoren.</span></div>'
      : '<div class="spot__done"><b>Gleich geht\'s los!</b><span>Die Hauptpreise werden gleich vorgestellt.</span></div>';
    el.dataset.id = '';
    return;
  }
  spotIdx = ((keep ? spotIdx : spotIdx + 1) % list.length + list.length) % list.length;
  const p = list[spotIdx];
  if (keep && el.dataset.id === String(p.id) && el.dataset.left === String(p.remaining)) return;
  el.dataset.id = p.id; el.dataset.left = p.remaining;
  el.innerHTML = `
    <div class="spot__visual">${visual(p, 'spot__img')}</div>
    <div class="spot__text">
      <p class="spot__kicker">Hauptpreis · noch im Lostopf</p>
      <h2 class="spot__title">${esc(p.title)}</h2>
      ${p.description ? `<p class="spot__desc">${esc(p.description)}</p>` : ''}
      ${sponsorHtml(p, 'spot__sponsor')}
      ${p.remaining > 1 ? `<p class="spot__left mono">${p.remaining}× zu gewinnen</p>` : ''}
    </div>
    <div class="spot__dots" aria-hidden="true">${list.map((_, i) => `<i class="${i === spotIdx ? 'on' : ''}"></i>`).join('')}</div>`;
}

// Zähler-Tafeln: "Noch X Hauptpreise & Y Mittelpreise im Lostopf!"
function renderTension(counts) {
  const el = $('#tension');
  const items = counts.filter((c) => c.name);
  const key = JSON.stringify(items);
  if (el.dataset.key === key) return;
  const prev = el.dataset.key ? JSON.parse(el.dataset.key) : null;
  el.dataset.key = key;
  el.setAttribute('aria-label', `Noch ${items.map((c) => `${c.remaining} ${plural(c.name, c.remaining)}`).join(' und ')} im Lostopf`);
  el.innerHTML = `<p class="counter__head">Noch im Lostopf</p>` + items.map((c, i) => `
    <div class="counter__tile ${i === 0 ? 'is-main' : ''} ${prev && prev[i]?.remaining !== c.remaining ? 'is-bump' : ''}">
      <b class="mono">${c.remaining}</b><span>${esc(plural(c.name, c.remaining))}</span>
    </div>`).join('');
}
const plural = (name, n) => (n === 1 ? name : /preis$/i.test(name) ? `${name}e` : name);

function renderRecent(wins) {
  $('#recent').innerHTML = wins.length ? wins.slice(0, 4).map((w) => `
    <li><span class="recent__tk" style="--c:${esc(w.ticket.hex)}"><small>${esc(w.ticket.color)}</small><b class="mono">${w.ticket.number}</b></span>
      <span class="recent__prize">${esc(w.prize.title)}</span></li>`).join('')
    : '<li class="recent__empty">Noch kein Hauptgewinn –<br>wer ist zuerst dran?</li>';
}

// Endspurt-Banner (per SSE ein-/ausgeschaltet)
function renderRush(r) {
  const el = $('#rush');
  const on = Boolean(r.enabled && r.text);
  document.body.classList.toggle('is-rush', on);
  el.hidden = !on;
  if (!on) return;
  const t = $('#rushText');
  const html = Array.from({ length: 4 }, () => `<span>${esc(r.text)}</span>`).join('<span class="sep">✦</span>');
  if (t.dataset.html !== html) { t.dataset.html = html; t.innerHTML = html + '<span class="sep">✦</span>' + html; }
}

// Bei zu vielen Hauptpreisen die Leiste langsam hin und her fahren
function autoScroll() {
  const grid = $('#prizes'); const vp = $('#viewport');
  const dist = grid.scrollWidth - vp.clientWidth;
  grid.classList.toggle('is-scrolling', dist > 10);
  grid.style.setProperty('--dist', `${-Math.max(0, dist)}px`);
  grid.style.setProperty('--dur', `${Math.max(20, dist / 25)}s`);
}

function renderTicker(s) {
  const wins = s.lastWins.map((w) => `<span><i class="sw" style="background:${esc(w.ticket.hex)}"></i>${esc(w.ticket.color)} <b>${w.ticket.number}</b> gewinnt ${esc(w.prize.title)}</span>`);
  const sponsors = s.sponsors.length ? [`<span><span class="sep">★</span> Danke an unsere Sponsoren: ${s.sponsors.map((x) => esc(x.name)).join(' · ')}</span>`] : [];
  const items = [...wins, ...sponsors];
  if (!items.length) items.push('<span>Viel Glück! Lose gibt es am Stand <span class="sep">★</span></span>');
  const track = $('#tickerTrack');
  const html = items.join('<span class="sep">◆</span>');
  if (track.dataset.html !== html) {
    track.dataset.html = html;
    track.innerHTML = html;
    track.style.setProperty('--tdur', `${Math.max(25, track.scrollWidth / 90)}s`);
  }
}

// --- Glücksrad-Werbung -----------------------------------------------------------------
// Glücksrad-Werbung über den ganzen Bildschirm – im Admin steuerbar (Beamer-Steuerung)
let beamer = { mode: null, show: {} }; // erster applyBeamer() startet den Takt
let nagTimer = null; let nagHide = null;
function nagHtml() {
  const w = lastState?.wheel || { blanksPerSpin: 10, segments: [] };
  return `<div class="nag__rays"></div><div class="nag__wheel" id="nagWheel"><div class="nag__rotor">${wheelSvg(w.segments, { uid: 'nag' })}</div></div>
    <div class="nag__copy"><p class="nag__big"><span class="mono">${w.blanksPerSpin}</span>&nbsp;Nieten<br>=&nbsp;1×&nbsp;Glücksrad</p>
    ${beamer.text ? `<p class="nag__small">${esc(beamer.text)}</p>` : ''}</div>`;
}
function showNag(ms) {
  if (showing) return;
  const el = $('#nag');
  clearTimeout(nagHide);
  el.innerHTML = nagHtml(); el.hidden = false; el.classList.remove('is-out');
  if (ms) nagHide = setTimeout(hideNag, ms);
}
function hideNag() {
  const el = $('#nag'); if (el.hidden) return;
  el.classList.add('is-out'); setTimeout(() => { if (el.classList.contains('is-out')) { el.hidden = true; el.innerHTML = ''; } }, 600);
}
function applyBeamer(b) {
  if (!b) return;
  const changedKey = JSON.stringify([b.promo, b.every, b.dur, b.mode]) !== JSON.stringify([beamer.promo, beamer.every, beamer.dur, beamer.mode]);
  beamer = b;
  for (const k of ['spot', 'counter', 'recent', 'strip', 'ticker']) document.body.classList.toggle(`hide-${k}`, b.show?.[k] === false);
  if (!changedKey && !$('#nag').hidden && b.mode === 'wheel') { $('#nag').innerHTML = nagHtml(); return; }
  if (!changedKey) return;
  clearInterval(nagTimer); clearTimeout(nagHide);
  if (b.mode === 'wheel') { showNag(0); return; }
  hideNag();
  if (b.promo) { nagTimer = setInterval(() => showNag(b.dur * 1000), b.every * 1000); setTimeout(() => showNag(b.dur * 1000), 4000); }
}

// Jemand hat am Stand gedreht -> kurz groß zeigen
function showSpin(r) {
  if (showing) return;
  const el = $('#spun');
  el.style.setProperty('--c', r.color || '#FFD23F');
  el.innerHTML = `<p class="spun__k">Glücksrad</p><p class="spun__t">${r.nothing ? 'Knapp daneben – nächstes Mal!' : esc(r.label)}</p>`;
  el.hidden = false; el.classList.remove('is-out');
  if (!r.nothing) { sound.play('win'); confetti({ colors: [r.color || '#FFD23F', '#FF4F8B', '#2FD3A7'], count: 140, origin: { x: 0.8, y: 0.5 } }); }
  clearTimeout(showSpin.t);
  showSpin.t = setTimeout(() => { el.classList.add('is-out'); setTimeout(() => { el.hidden = true; }, 500); }, 6000);
}

// --- Gewinn-Show --------------------------------------------------------------------
function enqueue(w) { queue.push(w); if (!showing) next(); }

function next() {
  const w = queue.shift();
  if (!w) { showing = false; return; }
  showing = true;
  const el = $('#win');
  el.classList.remove('is-out');
  el.style.setProperty('--c', w.ticket.hex);
  el.innerHTML = `
    <div class="win__burst"></div><div class="win__flash"></div>
    <div class="win__stage">
      <p class="win__label">Hauptgewinn für</p>
      <div class="win__ticket"><span class="win__band"></span><span class="win__tcolor">${esc(w.ticket.color)}</span><span class="win__tnum">${w.ticket.number}</span></div>
      <div class="win__prize">
        ${w.prize.image ? `<img src="/uploads/${esc(w.prize.image)}" alt="">` : ''}
        <div>
          <p class="win__cat">${esc(w.prize.category)}</p>
          <h2 class="win__title">${esc(w.prize.title)}</h2>
          ${w.prize.sponsor ? `<p class="win__sponsor">${w.prize.sponsorLogo ? `<img src="/uploads/${esc(w.prize.sponsorLogo)}" alt="">` : ''}gesponsert von ${esc(w.prize.sponsor)}</p>` : ''}
        </div>
      </div>
    </div>`;
  el.hidden = false;
  sound.play('main');
  const cols = [w.ticket.hex, '#FFC531', '#F6F0E2'];
  setTimeout(() => confetti({ colors: cols, count: 260, spread: 1.5, origin: { x: 0.5, y: 0.55 } }), 900);
  setTimeout(() => confetti({ colors: cols, count: 160, origin: { x: 0.12, y: 0.9 } }), 1800);
  setTimeout(() => confetti({ colors: cols, count: 160, origin: { x: 0.88, y: 0.9 } }), 2300);
  setTimeout(() => {
    el.classList.add('is-out');
    setTimeout(() => {
      el.hidden = true; el.innerHTML = '';
      if (lastState) renderState(lastState);
      next();
    }, 700);
  }, WIN_DURATION);
}

// --- Start ------------------------------------------------------------------------------
// Ton ist auf dem Beamer standardmäßig aus, bis einmal geklickt wurde (Autoplay-Sperre)
sound.key = 'tombola.sound.display';
sound.enabled = false;
$('#start').addEventListener('click', async () => {
  sound.enabled = true; sound.play('tap');
  try { await document.documentElement.requestFullscreen(); } catch { /* optional */ }
  $('#start').remove();
});
// Nach 30 s ausblenden (Maus drüber zeigt ihn wieder) – Ton bleibt so später noch aktivierbar
setTimeout(() => $('#start')?.classList.add('is-quiet'), 30000);
addEventListener('resize', () => requestAnimationFrame(autoScroll));

keepAwake();
// --- Soundboard (vom Admin ausgelöst) -------------------------------------------------
const vol = $('#vol'); const muteBtn = $('#muteBtn');
vol.value = localStorage.getItem('tombola.display.vol') ?? 80;
let muted = localStorage.getItem('tombola.display.mute') === '1';
const renderMute = () => { muteBtn.textContent = muted ? '🔇' : '🔊'; muteBtn.setAttribute('aria-pressed', muted); };
renderMute();
vol.addEventListener('input', () => localStorage.setItem('tombola.display.vol', vol.value));
muteBtn.addEventListener('click', () => { muted = !muted; localStorage.setItem('tombola.display.mute', muted ? '1' : '0'); renderMute(); });
function playBoard({ name }) {
  if (muted || !sound.enabled) return;
  try { playSfx(audioContext(), name, Number(vol.value) / 100); } catch { /* Audio noch nicht freigeschaltet */ }
  const el = $('#sfxFlash');
  if (el) { el.textContent = { drumroll: '🥁', fanfare: '🎺👏', gong: '🔔', trombone: '🎺😢' }[name] || ''; el.classList.remove('is-on'); void el.offsetWidth; el.classList.add('is-on'); }
}
// --- Musik (vom Admin gesteuert) ---------------------------------------------------------
const audio = new Audio(); audio.preload = 'auto';
let musicState = null;
function applyMusic(s) {
  if (!s) return;
  musicState = s;
  const cur = s.current;
  if (!cur) { audio.pause(); return; }
  if (audio.src !== new URL(cur.url, location.href).href) audio.src = cur.url;
  audio.volume = muted ? 0 : (s.volume / 100) * (Number(vol.value) / 100);
  if (s.playing && sound.enabled) audio.play().catch(() => { /* Autoplay-Sperre: erst „Audio aktivieren“ */ });
  else audio.pause();
  renderNowPlaying();
}
// Mini-Player unten rechts: zeigt nur an, was am Beamer wirklich zu hören ist
const np = $('#np'); const npTitle = $('#npTitle'); const npLabel = $('#npLabel');
let npSwap = 0;
function renderNowPlaying() {
  const title = musicState?.current?.title || '';
  const wantsPlay = Boolean(musicState?.playing && title);
  const audible = wantsPlay && !audio.paused && !muted;
  const blocked = wantsPlay && audio.paused && !sound.enabled;      // Autoplay-Sperre
  np.classList.toggle('is-on', audible || blocked);
  np.classList.toggle('is-playing', audible);
  npLabel.textContent = blocked ? 'Musik bereit · Audio aktivieren' : 'Läuft gerade';
  if (npTitle.textContent === title) return;
  if (!np.classList.contains('is-on') || !npTitle.textContent) { npTitle.textContent = title; return; }
  // Titelwechsel: kurz weich ausblenden, Text tauschen, wieder einblenden
  clearTimeout(npSwap);
  np.classList.add('is-swap');
  npSwap = setTimeout(() => { npTitle.textContent = title; np.classList.remove('is-swap'); }, 160);
}
for (const ev of ['playing', 'pause', 'emptied']) audio.addEventListener(ev, renderNowPlaying);

audio.addEventListener('ended', () => {   // Playlist läuft am Beamer selbst weiter
  if (!musicState?.tracks.length) return;
  musicState.index = (musicState.index + 1) % musicState.tracks.length;
  musicState.current = musicState.tracks[musicState.index];
  applyMusic(musicState);
});
$('#start')?.addEventListener('click', () => setTimeout(() => applyMusic(musicState), 50));
muteBtn.addEventListener('click', () => applyMusic(musicState));
vol.addEventListener('input', () => applyMusic(musicState));
fetch('/api/music').then((r) => r.json()).then(applyMusic).catch(() => {});

spotTimer = setInterval(() => { if (!showing) renderSpot(false); }, SPOT_MS);
sound.unlockOnTouch();
fetch('/api/display').then((r) => r.json()).then(renderState);
live('public', {
  display_state: (s) => { if (!showing) renderState(s); else lastState = s; },
  main_win: enqueue,
  sound: playBoard,
  music: applyMusic,
  rush: renderRush,
  beamer: applyBeamer,
  promo_now: () => showNag((beamer.dur || 12) * 1000),
  wheel_spin: (r) => setTimeout(() => showSpin(r), 4200),
}, $('#live'));
