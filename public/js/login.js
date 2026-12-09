import { $, api } from './common.js';
import { bulbFrame } from './wheel.js';

bulbFrame($('#intro'), { gap: innerWidth < 700 ? 30 : 44, inset: innerWidth < 700 ? 10 : 16 });

// Kein <input>: so blendet iOS/iPadOS nie die Systemtastatur ein.
// Eingabe über das eigene Pad oder eine Hardware-Tastatur (keydown).
let pin = '';
const dots = $('#pinDots');
const err = $('#error');
const ini = $('#initials');
ini.value = localStorage.getItem('tombola.initials') || '';
ini.addEventListener('input', () => { ini.value = ini.value.toUpperCase().replace(/[^A-ZÄÖÜ0-9]/g, ''); });
ini.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ini.blur(); } });
const params = new URLSearchParams(location.search);
const next = params.get('next');
if (params.get('denied') || params.get('admin')) {
  document.querySelector('.login__intro h1').innerHTML = 'Admin-PIN<br>eingeben';
  document.querySelector('.login__intro .muted').textContent = 'Für Preise, Lose, Verteilung und Auswertung. Danach kannst du über „Zur Ausgabe" zurück an den Stand.';
}
if (params.get('admin')) {
  const back = Object.assign(document.createElement('a'), { className: 'btn btn--ghost btn--sm login__display', href: '/stand', textContent: 'Zurück zur Ausgabe' });
  document.querySelector('.login__display').replaceWith(back);
}

api('/api/demo').then((d) => {
  if (!d.demo) return;
  const box = Object.assign(document.createElement('p'), { className: 'demo-hint' });
  box.innerHTML = `<b>Demo-Version</b> Stand-PIN <code>${d.standPin}</code> · Admin-PIN <code>${d.adminPin}</code>`;
  document.querySelector('.login__intro').append(box);
}).catch(() => {});

const render = () => {
  const n = Math.max(4, pin.length);
  dots.innerHTML = Array.from({ length: n }, (_, i) => `<span class="${i < pin.length ? 'is-filled' : ''}"></span>`).join('');
  dots.setAttribute('aria-label', `${pin.length} Ziffern eingegeben`);
};

const press = (k) => {
  if (k === 'del') pin = pin.slice(0, -1);
  else if (/^\d$/.test(k) && pin.length < 12) pin += k;
  render();
};

$('#pad').addEventListener('click', (e) => {
  const k = e.target.closest('button')?.dataset.k;
  if (k) press(k);
});
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.target === ini) return;
  if (/^\d$/.test(e.key)) { press(e.key); e.preventDefault(); }
  else if (e.key === 'Backspace') { press('del'); e.preventDefault(); }
  else if (e.key === 'Enter') { e.preventDefault(); submit(); }
});

async function submit() {
  if (pin.length < 4) return;
  try {
    const initials = ini.value.trim();
    const { role } = await api('/api/login', { method: 'POST', body: { pin, initials } });
    if (initials) localStorage.setItem('tombola.initials', initials); else localStorage.removeItem('tombola.initials');
    location.href = next && next.startsWith('/') && !next.startsWith('//') ? next : role === 'admin' ? '/admin' : '/stand';
  } catch (ex) {
    err.textContent = ex.message;
    pin = ''; render();
    dots.classList.remove('is-shake'); void dots.offsetWidth; dots.classList.add('is-shake');
  }
}

$('#login').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
render();
