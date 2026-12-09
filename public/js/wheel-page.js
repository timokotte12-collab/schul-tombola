import { $, esc, live, confetti, sound, keepAwake } from './common.js';
import { wheelSvg, bulbRing } from './wheel.js';

const IDLE_DEG_PER_S = 4;          // langsames Leerlauf-Drehen
const SPIN_MS = 5600;              // Dauer bis das Rad steht
const RESULT_MS = 6500;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

let segs = [];          // aktuell gezeichnete Segmente
let pendingState = null; // Zustand, der während eines Drehs ankam
let rot = 0;            // aktueller Winkel des Rotors (Grad, im Uhrzeigersinn)
let spinning = false;
let lastTick = -1;
const rotor = $('#rotor');
const pointer = $('#pointer');

const sameSegs = (a, b) => a.length === b.length && a.every((s, i) => s.id === b[i].id && s.label === b[i].label && s.color === b[i].color);

function render(s) {
  if (spinning) { pendingState = s; return; }
  $('#eventName').textContent = s.eventName;
  document.title = `Glücksrad · ${s.eventName}`;
  const w = s.wheel || { blanksPerSpin: 10, segments: [], recent: [] };
  $('#blanks').textContent = w.blanksPerSpin;
  if (!sameSegs(segs, w.segments) || !rotor.firstChild) {
    segs = w.segments;
    rotor.innerHTML = wheelSvg(segs, { uid: 'big' });
  }
  // Legende: gleiche Felder zusammenfassen
  const seen = new Map();
  for (const sg of segs) if (!seen.has(sg.label)) seen.set(sg.label, sg.color);
  $('#legend').innerHTML = seen.size
    ? [...seen].map(([label, color]) => `<li style="--c:${esc(color)}"><i></i>${esc(label)}</li>`).join('')
    : '<li>Das Rad wird gerade bestückt.</li>';
  $('#spinCount').textContent = w.spins ? `${w.spins}×` : '';
  renderRecent(w.recent || []);
}

const hhmm = (ts) => (ts ? new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '');
function renderRecent(list, fresh = false) {
  $('#recent').innerHTML = list.length
    ? list.map((r, i) => `<li class="${fresh && i === 0 ? 'is-new' : ''}" style="--c:${esc(r.color || '')}"><i></i><span>${esc(r.label)}</span><time>${hhmm(r.ts)}</time></li>`).join('')
    : '<li class="empty">Noch niemand gedreht. Wer fängt an?</li>';
}

// --- Bewegung: ein einziger Winkel, per rAF gesetzt (Leerlauf + Dreh nahtlos) ----------
const setRot = (deg) => {
  rot = deg;
  rotor.style.transform = `rotate(${deg}deg)`;
  // Zeiger „klackt“ an jeder Segmentgrenze
  if (segs.length > 1 && !reduced) {
    const a = 360 / segs.length;
    const tick = Math.floor((((-deg % 360) + 360) % 360) / a);
    if (tick !== lastTick) { lastTick = tick; if (spinning) kick(); }
  }
};
function kick() {
  pointer.getAnimations().forEach((an) => an.cancel());
  pointer.animate([{ transform: 'rotate(-14deg)' }, { transform: 'rotate(0deg)' }], { duration: 160, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
}

let prev = performance.now();
function idle(now) {
  const dt = Math.min(64, now - prev); prev = now;
  if (!spinning && !reduced && !document.hidden) setRot(rot + (IDLE_DEG_PER_S * dt) / 1000);
  requestAnimationFrame(idle);
}

// Abbremsen wie ein echtes Rad: schneller Start, langes Auslaufen
const easeSpin = (t) => 1 - Math.pow(1 - t, 4.2);

function spinTo(r) {
  if (!segs.length) return showResult(r);
  // Zielfeld: per ID, sonst per Text; bei mehreren gleichen zufällig
  let idx = segs.findIndex((s) => s.id === r.id);
  if (idx < 0) {
    const cands = segs.map((s, i) => (s.label === r.label ? i : -1)).filter((i) => i >= 0);
    idx = cands.length ? cands[Math.floor(Math.random() * cands.length)] : Math.floor(Math.random() * segs.length);
  }
  const a = 360 / segs.length;
  const jitter = (Math.random() - 0.5) * a * 0.6;
  const want = (360 - (idx * a + a / 2 + jitter)) % 360; // Rotor-Winkel, bei dem das Feld oben steht
  const cur = ((rot % 360) + 360) % 360;
  const delta = ((want - cur) % 360 + 360) % 360;
  const from = rot; const to = rot + (reduced ? delta : 360 * 6 + delta);
  if (reduced) { setRot(to); return showResult(r); }

  spinning = true;
  document.body.classList.add('is-party');
  const t0 = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - t0) / SPIN_MS);
    setRot(from + (to - from) * easeSpin(t));
    if (t < 1) requestAnimationFrame(step);
    else { spinning = false; showResult(r); }
  };
  requestAnimationFrame(step);
}

function showResult(r) {
  const el = $('#result');
  el.innerHTML = `<div class="wr-card ${r.nothing ? 'is-nothing' : ''}" style="--c:${esc(r.color || '#FFD23F')}">
    ${r.nothing ? '' : '<span class="wr-card__chip"></span>'}
    <p class="wr-card__k">${r.nothing ? 'Diesmal nicht' : 'Gewonnen'}</p>
    <p class="wr-card__t">${r.nothing ? 'Knapp daneben!' : esc(r.label)}</p>
  </div>`;
  el.classList.remove('is-out'); el.hidden = false;
  if (!r.nothing) {
    sound.play('win');
    const cols = [r.color || '#FFD23F', '#FFD23F', '#FF4F8B', '#2FD3A7'];
    confetti({ colors: cols, count: 220, spread: 1.4, origin: { x: 0.5, y: 0.5 } });
    setTimeout(() => confetti({ colors: cols, count: 120, origin: { x: 0.1, y: 0.9 } }), 350);
    setTimeout(() => confetti({ colors: cols, count: 120, origin: { x: 0.9, y: 0.9 } }), 600);
  }
  // Liste sofort ergänzen (Server meldet den neuen Stand kurz danach)
  const rec = [{ label: r.label, color: r.color, ts: new Date(r.at || Date.now()).toISOString() }, ...(pendingState?.wheel?.recent || currentRecent())].slice(0, 8);
  renderRecent(rec, true);
  clearTimeout(showResult.t);
  showResult.t = setTimeout(() => {
    el.classList.add('is-out');
    document.body.classList.remove('is-party');
    setTimeout(() => { if (el.classList.contains('is-out')) { el.hidden = true; el.innerHTML = ''; } }, 320);
    if (pendingState) { const s = pendingState; pendingState = null; render(s); }
  }, RESULT_MS);
}
let lastState = null;
const currentRecent = () => lastState?.wheel?.recent || [];

// Warteschlange, falls zwei Stände kurz hintereinander drehen
const queue = [];
function onSpin(r) { queue.push(r); if (queue.length === 1) runQueue(); }
function runQueue() {
  const r = queue[0]; if (!r) return;
  spinTo(r);
  setTimeout(() => { queue.shift(); runQueue(); }, (reduced ? 0 : SPIN_MS) + RESULT_MS + 400);
}

// --- Start -------------------------------------------------------------------------
bulbRing($('#wheel'), 28);
sound.key = 'tombola.sound.wheel';
sound.enabled = false;
$('#start').addEventListener('click', async () => {
  sound.enabled = true; sound.play('tap');
  try { await document.documentElement.requestFullscreen(); } catch { /* optional */ }
  $('#start').remove();
});
setTimeout(() => $('#start')?.classList.add('is-quiet'), 30000);
sound.unlockOnTouch();
keepAwake();
requestAnimationFrame(idle);

const take = (s) => { lastState = s; render(s); };
fetch('/api/display').then((r) => r.json()).then(take);
live('public', { display_state: take, wheel_spin: onSpin }, $('#live'));

// Test ohne Stand: /gluecksrad?demo
if (new URLSearchParams(location.search).has('demo')) {
  setTimeout(() => { const s = segs[Math.floor(Math.random() * segs.length)] || {}; onSpin({ ...s, nothing: /nichts|niete/i.test(s.label || ''), at: Date.now() }); }, 1500);
}
