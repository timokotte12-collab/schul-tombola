import { $, api, esc, toast, sound, live, device, startHeartbeat, keepAwake, logout } from './common.js';

const eur = (c) => `${(c / 100).toFixed(2).replace('.', ',')} €`;
const state = {
  packages: [],
  cart: new Map(),   // count -> qty
  given: null,       // Cent oder null
  mine: { sales: 0, tickets: 0, amount_cents: 0 },
  num: Number(localStorage.getItem('tombola.posNo')) || null,
  lastSale: null,
  busy: false,
};
const name = () => (state.num ? `Verkauf ${state.num}` : 'Verkauf');
const total = () => [...state.cart].reduce((s, [count, qty]) => {
  const p = state.packages.find((x) => x.count === count); return p ? { t: s.t + count * qty, c: s.c + p.price_cents * qty } : s;
}, { t: 0, c: 0 });

function render() {
  const { t, c } = total();
  $('#cartCount').textContent = t;
  $('#cartSum').textContent = eur(c);
  $('#packs').innerHTML = state.packages.map((p) => {
    const q = state.cart.get(p.count) || 0;
    return `<button class="pack ${q ? 'is-on' : ''}" data-add="${p.count}">
      <span class="pack__n">+${p.count} ${p.count === 1 ? 'Los' : 'Lose'}</span><span class="pack__p mono">${eur(p.price_cents)}</span>
      ${q ? `<span class="pack__q mono">×${q}</span><span class="pack__minus" data-minus="${p.count}" role="button" aria-label="Eins weniger">−</span>` : ''}
    </button>`;
  }).join('') || '<p class="pos-empty">Keine Pakete – im Admin unter „Los-Verkauf" anlegen.</p>';
  const given = state.given;
  const ch = given === null ? null : given - c;
  $('#change').textContent = ch === null ? '–' : ch < 0 ? `fehlt ${eur(-ch)}` : eur(ch);
  $('#changeOut').classList.toggle('is-ok', ch !== null && ch >= 0 && c > 0);
  $('#changeOut').classList.toggle('is-bad', ch !== null && ch < 0);
  for (const b of document.querySelectorAll('[data-cash]')) b.classList.toggle('is-on', b.dataset.cash === 'exact' ? given !== null && given === c && c > 0 : Number(b.dataset.cash) === given);
  $('#goBtn').disabled = !c || (given !== null && given < c);
  $('#goBtn').textContent = c ? `Verkauf abschließen · ${eur(c)}` : 'Verkauf abschließen';
}

function setGiven(cents, fromInput = false) {
  state.given = cents;
  if (!fromInput) $('#given').value = cents === null ? '' : (cents / 100).toFixed(2).replace('.', ',');
  render();
}

function clearCart() { state.cart.clear(); setGiven(null); }

$('#packs').addEventListener('click', (e) => {
  const minus = e.target.closest('[data-minus]');
  if (minus) {
    const k = Number(minus.dataset.minus); const q = (state.cart.get(k) || 0) - 1;
    q > 0 ? state.cart.set(k, q) : state.cart.delete(k);
  } else {
    const b = e.target.closest('[data-add]'); if (!b) return;
    const k = Number(b.dataset.add); state.cart.set(k, (state.cart.get(k) || 0) + 1);
    navigator.vibrate?.(15);
  }
  sound.play('tap');
  if (state.given !== null && $('[data-cash="exact"]').classList.contains('is-on')) state.given = total().c;
  render();
});
$('#cash').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cash]'); if (!b) return;
  setGiven(b.dataset.cash === 'exact' ? total().c : Number(b.dataset.cash));
});
$('#given').addEventListener('input', (e) => {
  const v = e.target.value.replace(',', '.').replace(/[^\d.]/g, '');
  setGiven(v ? Math.round(parseFloat(v) * 100) : null, true);
});
$('#given').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('#clearBtn').addEventListener('click', () => { clearCart(); sound.play('tap'); });

$('#goBtn').addEventListener('click', async () => {
  if (state.busy) return;
  const items = [...state.cart].map(([count, qty]) => ({ count, qty }));
  state.busy = true;
  try {
    const r = await api('/api/sales', { method: 'POST', body: { items, given_cents: state.given, deviceId: device.id, deviceName: name() } });
    device.mark();
    state.mine = r.mine;
    sound.play('win');
    toast(`${r.sale.tickets} Lose · ${eur(r.sale.amount_cents)}${r.sale.change_cents ? ` · Rückgeld ${eur(r.sale.change_cents)}` : ''}`);
    offerVoid(r.sale);
    clearCart();
  } catch (e) { sound.play('error'); toast(e.message, 'error', 5000); } finally { state.busy = false; }
});

// 10 Sekunden "Letzten Verkauf stornieren"
let voidTimer = null;
function offerVoid(sale) {
  clearInterval(voidTimer);
  state.lastSale = sale;
  const until = Date.now() + 10000;
  const b = $('#voidBtn');
  const draw = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) { clearInterval(voidTimer); b.hidden = true; return; }
    b.innerHTML = `Letzten Verkauf stornieren <small>${sale.tickets} Lose · ${eur(sale.amount_cents)}</small><em class="mono">${left}s</em>`;
  };
  b.hidden = false; draw();
  voidTimer = setInterval(draw, 250);
}
$('#voidBtn').addEventListener('click', async () => {
  const s = state.lastSale; if (!s) return;
  try {
    const r = await api(`/api/sales/${s.id}/void`, { method: 'POST', body: { deviceId: device.id } });
    state.mine = r.mine; clearInterval(voidTimer); $('#voidBtn').hidden = true; state.lastSale = null;
    sound.play('blank'); toast(`Storniert: ${s.tickets} Lose · ${eur(s.amount_cents)}`);
  } catch (e) { toast(e.message, 'error'); }
});

// --- Sheets: Kassensturz, Gerät -------------------------------------------------------
const sheet = $('#sheet');
const openSheet = (html, onClick) => { sheet.innerHTML = `<div class="sheet__card">${html}</div>`; sheet.hidden = false; sheet.onclick = (e) => { if (e.target === sheet || e.target.closest('[data-close]')) closeSheet(); else onClick?.(e); }; };
const closeSheet = () => { sheet.hidden = true; sheet.innerHTML = ''; };

$('#sumBtn').addEventListener('click', async () => {
  try { state.mine = (await api(`/api/sales/config?device=${encodeURIComponent(device.id)}`)).mine; } catch { /* letzter Stand */ }
  const m = state.mine;
  openSheet(`<p class="kicker">Kassensturz · ${esc(name())}</p>
    <div class="sum-big mono">${eur(m.amount_cents)}</div>
    <p class="muted">${m.sales} Verkäufe · ${m.tickets} Lose an diesem Gerät (ohne Stornos). So viel Bargeld sollte in deiner Kasse sein – plus Wechselgeld-Startbestand.</p>
    <button class="pos-go" data-close>Schließen</button>`);
});

function pickDevice() {
  openSheet(`<div class="mode-pick"><button data-mode="ausgabe">🎁 Preis-Ausgabe</button><button class="is-on" disabled>💶 Los-Verkauf</button></div>
    <h2>Welche Verkaufs-Kasse ist dieses Handy?</h2>
    <div class="num-grid">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-n="${n}" class="${n === state.num ? 'is-on' : ''}">${n}</button>`).join('')}</div>
    <button class="pos-chip pos-chip--ghost" data-logout>Abmelden</button>`, (e) => {
    if (e.target.closest('[data-mode]')) { localStorage.setItem('tombola.mode', 'ausgabe'); location.href = '/stand'; return; }
    if (e.target.closest('[data-logout]')) return logout();
    const n = Number(e.target.closest('[data-n]')?.dataset.n);
    if (n) { state.num = n; localStorage.setItem('tombola.posNo', n); $('#deviceBtn').textContent = name(); closeSheet(); }
  });
}
$('#deviceBtn').addEventListener('click', pickDevice);

(async function init() {
  localStorage.setItem('tombola.mode', 'verkauf');
  sound.unlockOnTouch();
  keepAwake();
  $('#deviceBtn').textContent = name();
  const cfg = await api(`/api/sales/config?device=${encodeURIComponent(device.id)}`);
  state.packages = cfg.packages; state.mine = cfg.mine;
  render();
  if (!state.num) pickDevice();
  startHeartbeat(() => ({ name: name(), mode: 'verkauf', station: state.num }));
  live('staff', { sale_config: (c) => { state.packages = c.packages; render(); } }, $('#live'));
})().catch((e) => toast(e.message, 'error', 6000));
