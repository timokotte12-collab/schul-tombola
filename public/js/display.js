import { $, esc, live, confetti, sound, keepAwake } from './common.js';

const WIN_DURATION = 13000;
const queue = [];
let showing = false;
let lastState = null;

function renderState(s) {
  lastState = s;
  $('#eventName').textContent = s.eventName;
  document.title = `${s.eventName} · Live`;
  $('#sRedeemed').textContent = `${s.totals.redeemed}/${s.totals.total}`;
  $('#sWins').textContent = s.totals.wins;
  renderTension(s.counts || []);
  if (s.rush) renderRush(s.rush);

  const available = s.prizes.filter((p) => p.remaining > 0);
  $('#potCount').textContent = available.reduce((n, p) => n + p.remaining, 0) || '';
  // Verfügbare zuerst, gewonnene ausgegraut am Ende
  const sorted = [...available, ...s.prizes.filter((p) => p.remaining <= 0)];
  $('#prizes').innerHTML = sorted.length ? sorted.map((p, i) => `
    <article class="pcard ${p.remaining <= 0 ? 'is-gone' : ''}" data-id="${p.id}" style="--i:${i}">
      <div class="pcard__img">${p.image ? `<img src="/uploads/${esc(p.image)}" alt="">` : `<div class="ph">${esc(p.title.slice(0, 1))}</div>`}</div>
      <div class="pcard__body">
        <span class="pcard__cat">${esc(p.category)}</span>
        <h3 class="pcard__title">${esc(p.title)}</h3>
        ${p.sponsor_name ? `<span class="pcard__sponsor">${p.sponsor_logo ? `<img src="/uploads/${esc(p.sponsor_logo)}" alt="">` : ''}von ${esc(p.sponsor_name)}</span>` : ''}
      </div>
      ${p.quantity > 1 && p.remaining > 0 ? `<span class="pcard__left">${p.remaining}× übrig</span>` : ''}
    </article>`).join('')
    : '<p class="d-empty">Die Hauptpreise werden gleich vorgestellt …</p>';
  requestAnimationFrame(autoScroll);
  renderTicker(s);
}

// Spannungs-Zähler: "Noch X Hauptpreise & Y Mittelpreise im Lostopf!"
function renderTension(counts) {
  const el = $('#tension');
  const parts = counts.filter((c) => c.name).map((c) => `<b class="mono" data-n="${c.remaining}">${c.remaining}</b> ${esc(plural(c.name, c.remaining))}`);
  const html = parts.length ? `Noch ${parts.join(' &amp; ')} im Lostopf!` : '';
  if (el.dataset.html === html) return;
  const bump = el.dataset.html !== undefined;
  el.dataset.html = html; el.innerHTML = html;
  if (bump) { el.classList.remove('is-bump'); void el.offsetWidth; el.classList.add('is-bump'); }
}
const plural = (name, n) => (n === 1 ? name : /preis$/i.test(name) ? `${name}e` : name);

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

// Bei zu vielen Preisen langsam hoch/runter scrollen
function autoScroll() {
  const grid = $('#prizes'); const vp = $('#viewport');
  const dist = grid.scrollHeight - vp.clientHeight;
  grid.classList.toggle('is-scrolling', dist > 10);
  grid.style.setProperty('--dist', `${-Math.max(0, dist)}px`);
  grid.style.setProperty('--dur', `${Math.max(20, dist / 18)}s`);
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
setTimeout(() => $('#start')?.remove(), 30000);
addEventListener('resize', () => requestAnimationFrame(autoScroll));

keepAwake();
sound.unlockOnTouch();
fetch('/api/display').then((r) => r.json()).then(renderState);
live('public', {
  display_state: (s) => { if (!showing) renderState(s); else lastState = s; },
  main_win: enqueue,
  rush: renderRush,
}, $('#live'));
