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
  $('#potCount').textContent = s.forum ? '' : available.reduce((n, p) => n + p.remaining, 0) || '';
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

// Hauptpreise fürs Rampenlicht. Sind alle vergeben, bleiben die gewonnenen stehen (klar gekennzeichnet)
function spotList() {
  const all = lastState?.prizes || [];
  const open = all.filter((p) => p.remaining > 0);
  return open.length ? { list: open, gone: false } : { list: all, gone: true };
}

// Großer Hauptpreis im Rampenlicht – wechselt automatisch
function renderSpot(keep = false) {
  const el = $('#spot');
  const { list, gone } = spotList();
  if (!list.length) {
    el.innerHTML = '<div class="spot__done"><b>Gleich geht\'s los!</b><span>Die Hauptpreise werden gleich vorgestellt.</span></div>';
    el.dataset.id = '';
    renderKeep();
    return;
  }
  spotIdx = ((keep ? spotIdx : spotIdx + 1) % list.length + list.length) % list.length;
  const p = list[spotIdx];
  renderKeep();
  if (keep && el.dataset.id === String(p.id) && el.dataset.left === String(p.remaining)) return;
  el.dataset.id = p.id; el.dataset.left = p.remaining;
  el.innerHTML = `
    <div class="spot__visual">${visual(p, 'spot__img')}</div>
    <div class="spot__text">
      <p class="spot__kicker">${gone ? 'Alle Hauptpreise sind vergeben' : lastState.forum ? 'Hauptpreis · wird in der Turnhalle vorgelesen' : 'Hauptpreis · noch im Lostopf'}</p>
      <h2 class="spot__title">${esc(p.title)}</h2>
      ${p.description ? `<p class="spot__desc">${esc(p.description)}</p>` : ''}
      ${sponsorHtml(p, 'spot__sponsor')}
      ${gone ? '<p class="spot__left">Schon gewonnen</p>' : ''}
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
  // Gleiches, ruhiges Tempo für kurze und lange Texte: 6 % der Bildschirmbreite pro Sekunde
  t.style.setProperty('--rdur', `${Math.max(30, Math.round(t.scrollWidth / 2 / (innerWidth * 0.06)))}s`);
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
  const late = s.forgotten?.length ? [`<span class="tk-late">Bitte am Stand abholen: ${s.forgotten.map((t) => `<i class="sw" style="background:${esc(t.hex)}"></i>${esc(t.color)} <b>${t.number}</b>`).join(' · ')}</span>`] : [];
  const wins = s.lastWins.map((w) => `<span><i class="sw" style="background:${esc(w.ticket.hex)}"></i>${esc(w.ticket.color)} <b>${w.ticket.number}</b> gewinnt ${w.secret ? 'einen Hauptpreis' : esc(w.prize.title)}</span>`);
  const sponsors = s.sponsors.length ? [`<span><span class="sep">★</span> Danke an unsere Sponsoren: ${s.sponsors.map((x) => esc(x.name)).join(' · ')}</span>`] : [];
  const items = [...late, ...wins, ...sponsors];
  if (!items.length) items.push('<span>Viel Glück! Lose gibt es am Stand <span class="sep">★</span></span>');
  const track = $('#tickerTrack');
  const html = items.join('<span class="sep">◆</span>');
  if (track.dataset.html !== html) {
    track.dataset.html = html;
    track.innerHTML = html;
    track.style.setProperty('--tdur', `${Math.max(25, track.scrollWidth / 90)}s`);
  }
}

// --- Zwischenseiten: Glücksrad und Preistafel --------------------------------------------
// Liegen über dem ganzen Bildschirm, unten bleibt immer ein Hauptpreis stehen.
// Im Admin steuerbar (Beamer-Steuerung)
let beamer = { mode: null, show: {} }; // erster applyBeamer() startet den Takt
let nagTimer = null; let nagHide = null; let nagStart = null;
let nagPage = null; let nagTurn = 0;
const packs = () => lastState?.packages || [];
const euro = (c) => `${(c / 100).toFixed(c % 100 ? 2 : 0).replace('.', ',')}\u00a0€`;

function wheelHtml() {
  const w = lastState?.wheel || { blanksPerSpin: 10, segments: [] };
  return `<div class="nag__wheel" id="nagWheel"><div class="nag__rotor">${wheelSvg(w.segments, { uid: 'nag' })}</div></div>
    <div class="nag__copy"><p class="nag__big"><span class="mono">${w.blanksPerSpin}</span>&nbsp;Nieten<br>=&nbsp;1×&nbsp;Glücksrad</p>
    ${beamer.text ? `<p class="nag__small">${esc(beamer.text)}</p>` : ''}</div>`;
}
// Preistafel: genau die Pakete der Verkaufs-Kasse. Ersparnis nur, wenn es ein Einzellos zum Vergleichen gibt
function pricesHtml() {
  const list = packs();
  const single = list.find((p) => p.count === 1)?.price_cents;
  const saving = (p) => (single ? Math.max(0, single * p.count - p.price_cents) : 0);
  const anySaving = list.some((p) => saving(p) > 0);
  const per = (p) => p.price_cents / p.count;
  const best = anySaving ? Math.min(...list.map(per)) : -1;
  return `<h2 class="tariff__title">So viel kosten die Lose</h2>
    <table class="tariff" style="--n:${list.length}">
      <thead><tr><th>Anzahl</th><th>Preis</th>${anySaving ? '<th>Du sparst</th>' : ''}</tr></thead>
      <tbody>${list.map((p) => `<tr class="${per(p) === best ? 'is-best' : ''}">
        <td><b class="mono">${p.count}</b> ${p.count === 1 ? 'Los' : 'Lose'}</td><td class="tariff__price">${euro(p.price_cents)}</td>
        ${anySaving ? `<td>${saving(p) ? euro(saving(p)) : ''}</td>` : ''}</tr>`).join('')}</tbody>
    </table>`;
}
// Der Hauptpreis, der gerade im Rampenlicht steht, bleibt auch auf den Zwischenseiten sichtbar
function renderKeep() {
  const el = $('#nagKeep'); if (!el) return;
  const { list, gone } = spotList();
  const p = list[spotIdx % (list.length || 1)];
  el.hidden = !p;
  if (!p || el.dataset.key === `${p.id}-${gone}`) return;
  el.dataset.key = `${p.id}-${gone}`;
  el.innerHTML = `${visual(p, 'keep__img')}<div class="keep__txt"><p>${gone ? 'Hauptpreis, schon gewonnen' : lastState.forum ? 'Hauptpreis, wird in der Turnhalle vorgelesen' : 'Hauptpreis, noch im Lostopf'}</p><b>${esc(p.title)}</b></div>`;
}
function fillNag() {
  const el = $('#nag');
  el.classList.toggle('is-prices', nagPage === 'prices');
  el.innerHTML = `<div class="nag__page">${nagPage === 'prices' ? pricesHtml() : wheelHtml()}</div><div class="keep" id="nagKeep"></div>`;
  el.dataset.key = nagKey();
  renderKeep();
}
const nagKey = () => JSON.stringify(nagPage === 'prices' ? packs() : [beamer.text, lastState?.wheel?.blanksPerSpin, lastState?.wheel?.segments]);
function showNag(page, ms) {
  if (showing) return;
  if (page === 'prices' && !packs().length) return;
  const el = $('#nag');
  clearTimeout(nagHide);
  nagPage = page; fillNag(); el.hidden = false; el.classList.remove('is-out');
  if (ms) nagHide = setTimeout(hideNag, ms);
}
function hideNag() {
  const el = $('#nag'); if (el.hidden) return;
  if (beamer.mode === 'wheel' || (beamer.mode === 'prices' && packs().length)) { if (nagPage !== beamer.mode) showNag(beamer.mode, 0); return; }
  el.classList.add('is-out'); setTimeout(() => { if (el.classList.contains('is-out')) { el.hidden = true; el.innerHTML = ''; } }, 600);
}
// Hauptseite -> Glücksrad -> Hauptseite -> Preistafel -> …
function nextNag() {
  const pages = [beamer.promo && 'wheel', beamer.prices && packs().length && 'prices'].filter(Boolean);
  if (pages.length) showNag(pages[nagTurn++ % pages.length], beamer.dur * 1000);
}
function applyBeamer(b) {
  cd = b.cdOn && b.cdAt ? { at: b.cdAt, text: b.cdText || '' } : null; tickCountdown();
  if (!b) return;
  const key = (x) => JSON.stringify([x.promo, x.prices, x.every, x.dur, x.mode]);
  const changedKey = key(b) !== key(beamer);
  beamer = b;
  for (const k of ['spot', 'counter', 'recent', 'strip', 'ticker']) document.body.classList.toggle(`hide-${k}`, b.show?.[k] === false);
  const open = !$('#nag').hidden;
  if (!changedKey) {
    if (open && nagPage === 'prices' && !packs().length) hideNag();
    else if (open && $('#nag').dataset.key !== nagKey()) fillNag();
    else if (!open && b.mode !== 'normal') showNag(b.mode, 0);
    return;
  }
  clearInterval(nagTimer); clearTimeout(nagHide); clearTimeout(nagStart);
  if (b.mode !== 'normal') { hideNag(); showNag(b.mode, 0); return; }
  hideNag();
  if (b.promo || b.prices) { nagTimer = setInterval(nextNag, b.every * 1000); nagStart = setTimeout(nextNag, 4000); }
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
  el.classList.toggle('is-reveal', Boolean(w.reveal));
  el.style.setProperty('--c', w.ticket.hex);
  el.innerHTML = `
    <div class="win__burst"></div><div class="win__flash"></div>
    <div class="win__stage">
      <p class="win__label">${w.reveal ? 'Und der Hauptpreis für' : 'Hauptgewinn für'}</p>
      <div class="win__ticket"><span class="win__band"></span><span class="win__tcolor">${esc(w.ticket.color)}</span><span class="win__tnum">${w.ticket.number}</span></div>
      ${w.reveal ? '<div class="win__wait"><span></span><span></span><span></span></div>' : prizeHtml(w)}
    </div>`;
  el.hidden = false;
  // Auflösung in der Turnhalle: erst 3 s Trommelwirbel, dann Preis mit Blitz und Konfetti
  const suspense = w.reveal ? REVEAL_WAIT : 0;
  if (w.reveal) {
    el.classList.add('is-suspense');
    playBoard({ name: 'drumroll' });
    setTimeout(() => {
      el.classList.remove('is-suspense');
      el.querySelector('.win__wait').outerHTML = prizeHtml(w);
      el.insertAdjacentHTML('afterbegin', '<div class="win__flash"></div>');
    }, suspense);
  }
  setTimeout(() => sound.play('main'), suspense);
  const cols = [w.ticket.hex, '#FFC531', '#F6F0E2'];
  const at = (ms) => suspense + (w.reveal ? ms - 800 : ms);
  setTimeout(() => confetti({ colors: cols, count: 260, spread: 1.5, origin: { x: 0.5, y: 0.55 } }), at(900));
  setTimeout(() => confetti({ colors: cols, count: 160, origin: { x: 0.12, y: 0.9 } }), at(1800));
  setTimeout(() => confetti({ colors: cols, count: 160, origin: { x: 0.88, y: 0.9 } }), at(2300));
  setTimeout(() => {
    el.classList.add('is-out');
    setTimeout(() => {
      el.hidden = true; el.innerHTML = '';
      if (lastState) renderState(lastState);
      next();
    }, 700);
  }, WIN_DURATION + suspense);
}
const REVEAL_WAIT = 3200;
function prizeHtml(w) {
  return `<div class="win__prize">
        ${w.prize.image ? `<img src="/uploads/${esc(w.prize.image)}" alt="">` : ''}
        <div>
          <p class="win__cat">${esc(w.prize.category)}</p>
          <h2 class="win__title">${w.secret ? 'Welcher? Das erfährst du in der Turnhalle!' : esc(w.prize.title)}</h2>
          ${w.prize.sponsor ? `<p class="win__sponsor">${w.prize.sponsorLogo ? `<img src="/uploads/${esc(w.prize.sponsorLogo)}" alt="">` : ''}gesponsert von ${esc(w.prize.sponsor)}</p>` : ''}
        </div>
      </div>`;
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
// „Bitte abholen“ wächst mit der Zeit, ohne dass am Stand etwas passiert: einmal pro Minute nachladen
setInterval(() => fetch('/api/display').then((r) => r.json()).then((s) => { if (!showing) renderState(s); else lastState = s; }).catch(() => {}), 60000);

// --- Countdown (Uhrzeit von heute, Uhr des Beamer-PCs) ----------------------------------
let cd = null;
function tickCountdown() {
  const el = $('#countdown');
  if (!cd) { el.hidden = true; return; }
  const [h, m] = cd.at.split(':').map(Number);
  const target = new Date(); target.setHours(h, m, 0, 0);
  const left = Math.round((target - Date.now()) / 1000);
  if (left < -20 * 60) { el.hidden = true; return; }         // 20 Min. nach Beginn verschwindet er
  el.hidden = false;
  el.classList.toggle('is-now', left <= 0);
  el.classList.toggle('is-soon', left > 0 && left <= 300);
  $('#cdText').textContent = left <= 0 ? 'Jetzt geht es los:' : cd.text;
  const pad = (n) => String(n).padStart(2, '0');
  $('#cdTime').textContent = left <= 0 ? 'in die Turnhalle!'
    : left >= 3600 ? `${Math.floor(left / 3600)}:${pad(Math.floor(left / 60) % 60)}:${pad(left % 60)}` : `${pad(Math.floor(left / 60))}:${pad(left % 60)}`;
}
setInterval(tickCountdown, 1000);

// --- Durchsage --------------------------------------------------------------------------
const annQueue = [];
let annBusy = false;
function announceShow(a) {
  if (a) annQueue.push(a);
  if (annBusy || showing || !annQueue.length) { if (showing && annQueue.length) setTimeout(() => announceShow(), 1000); return; }
  const { text, seconds } = annQueue.shift();
  annBusy = true;
  const el = $('#announce');
  $('#announceText').textContent = text;
  el.style.setProperty('--adur', `${seconds}s`);
  el.classList.remove('is-out'); el.hidden = false;
  void el.offsetWidth; el.classList.add('is-run');
  playBoard({ name: 'gong' });
  setTimeout(() => {
    el.classList.add('is-out');
    setTimeout(() => { el.hidden = true; el.classList.remove('is-run', 'is-out'); annBusy = false; announceShow(); }, 400);
  }, seconds * 1000);
}
sound.unlockOnTouch();
fetch('/api/display').then((r) => r.json()).then(renderState);
live('public', {
  display_state: (s) => { if (!showing) renderState(s); else lastState = s; },
  main_win: enqueue,
  sound: playBoard,
  music: applyMusic,
  rush: renderRush,
  beamer: applyBeamer,
  announce: announceShow,
  promo_now: (e) => showNag(e?.page === 'prices' ? 'prices' : 'wheel', (beamer.dur || 12) * 1000),
  wheel_spin: (r) => setTimeout(() => showSpin(r), 4200),
}, $('#live'));
