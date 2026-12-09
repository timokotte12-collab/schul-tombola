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
  quick: localStorage.getItem('tombola.quick') === '1',
};
const QUICK_MAX = 11; // 1–11 als Knöpfe, dazu "Andere"

// Günstigste Kombination für n Lose (gleiche Logik wie Server) -> Preis in Cent oder null
function priceFor(n) {
  const best = [0];
  for (let i = 1; i <= n; i++) {
    let b = null;
    for (const p of state.packages) if (i >= p.count && best[i - p.count] !== null && best[i - p.count] !== undefined) b = Math.min(b ?? Infinity, best[i - p.count] + p.price_cents);
    best[i] = b;
  }
  return best[n];
}
const name = () => (state.num ? `Verkauf ${state.num}` : 'Verkauf');
const total = () => [...state.cart].reduce((s, [count, qty]) => {
  const p = state.packages.find((x) => x.count === count); return p ? { t: s.t + count * qty, c: s.c + p.price_cents * qty } : s;
}, { t: 0, c: 0 });

function renderQuick() {
  document.body.classList.toggle('is-quick', state.quick);
  $('#quickBtn').setAttribute('aria-pressed', state.quick);
  $('#quickBtn').classList.toggle('is-on', state.quick);
  $('#cartLbl').textContent = state.quick ? 'Lose zuletzt' : 'Lose';
  $('#sumLbl').textContent = state.quick ? 'kassieren' : 'zu zahlen';
  if (!state.quick) return false;
  const last = state.lastQuick;
  $('#cartCount').textContent = last ? last.tickets : '–';
  $('#cartSum').textContent = last ? eur(last.amount_cents) : '–';
  const btns = Array.from({ length: QUICK_MAX }, (_, i) => i + 1).map((n) => {
    const c = priceFor(n);
    return `<button class="qbtn" data-qty="${n}" ${c === null ? 'disabled' : ''}><b class="mono">${n}</b><span class="mono">${c === null ? '–' : eur(c)}</span></button>`;
  }).join('');
  $('#packs').innerHTML = state.packages.length
    ? `${btns}<button class="qbtn qbtn--other" data-qty="other"><b>Andere</b><span>Anzahl</span></button>`
    : '<p class="pos-empty">Keine Pakete – im Admin unter „Los-Verkauf" anlegen.</p>';
  return true;
}

function render() {
  if (renderQuick()) return;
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

async function quickSale(n) {
  if (state.busy) return;
  state.busy = true;
  try {
    const r = await api('/api/sales', { method: 'POST', body: { tickets: n, deviceId: device.id, deviceName: name() } });
    device.mark(); state.mine = r.mine; state.lastQuick = r.sale;
    sound.play('win'); navigator.vibrate?.(30);
    toast(`${r.sale.tickets} ${r.sale.tickets === 1 ? 'Los' : 'Lose'} · ${eur(r.sale.amount_cents)} kassieren`);
    offerVoid(r.sale); render();
  } catch (e) { sound.play('error'); toast(e.message, 'error', 5000); } finally { state.busy = false; }
}

function askOther() {
  openSheet(`<h2>Wie viele Lose?</h2>
    <input class="q-input mono" id="qOther" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="z. B. 25" aria-label="Anzahl Lose">
    <p class="muted" id="qPrice">&nbsp;</p>
    <button class="pos-go" id="qGo" disabled>Buchen</button>`, async (e) => {
    if (!e.target.closest('#qGo')) return;
    const n = Number($('#qOther').value); closeSheet(); await quickSale(n);
  });
  const inp = $('#qOther'); inp.focus();
  inp.addEventListener('input', () => {
    const n = Number(inp.value.replace(/\D/g, '')); const c = n > 0 && n <= 500 ? priceFor(n) : null;
    $('#qPrice').textContent = n ? (c === null ? 'Lässt sich mit den Paketen nicht zusammenstellen' : `${n} Lose · ${eur(c)}`) : ' ';
    $('#qGo').disabled = c === null; $('#qGo').textContent = c === null ? 'Buchen' : `Buchen · ${eur(c)}`;
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('#qGo').disabled) $('#qGo').click(); });
}

$('#quickBtn').addEventListener('click', () => {
  state.quick = !state.quick; localStorage.setItem('tombola.quick', state.quick ? '1' : '0');
  clearCart(); sound.play('tap');
});

$('#packs').addEventListener('click', (e) => {
  if (state.quick) {
    const q = e.target.closest('[data-qty]'); if (!q || q.disabled) return;
    if (q.dataset.qty === 'other') askOther(); else quickSale(Number(q.dataset.qty));
    return;
  }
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

// Wechselgeld-Kasse: Startbestand + Verkäufe = Soll; Ist zählen -> Differenz
const toCents = (v) => { const n = Number(String(v).replace(/[^\d,.-]/g, '').replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) : null; };
async function openCash() {
  let c;
  try { c = await api(`/api/cash?device=${encodeURIComponent(device.id)}`); } catch (e) { return toast(e.message, 'error'); }
  const diff = c.diff_cents;
  openSheet(`<p class="kicker">Kasse · ${esc(name())}</p>
    <div class="cash-grid">
      <label class="cash-row"><span>Wechselgeld-Start</span><input class="input mono" id="cashFloat" inputmode="decimal" value="${(c.float_cents / 100).toFixed(2).replace('.', ',')}"><em>€</em></label>
      <div class="cash-row"><span>+ Verkäufe (${c.mine.sales})</span><b class="mono">${eur(c.mine.amount_cents)}</b></div>
      <div class="cash-row cash-row--sum"><span>= Soll in der Kasse</span><b class="mono" id="cashSoll">${eur(c.expected_cents)}</b></div>
      <label class="cash-row"><span>Gezählt (Ist)</span><input class="input mono" id="cashCount" inputmode="decimal" placeholder="zählen …" value="${c.counted_cents === null ? '' : (c.counted_cents / 100).toFixed(2).replace('.', ',')}"><em>€</em></label>
      <div class="cash-row cash-diff ${diff === null ? '' : diff === 0 ? 'is-ok' : 'is-off'}" id="cashDiff"><span>Differenz</span><b class="mono">${diff === null ? '–' : (diff > 0 ? '+' : '') + eur(diff)}</b></div>
    </div>
    <p class="muted">${c.mine.tickets} Lose an diesem Gerät, ohne Stornos.${c.counted_at ? ` Zuletzt gezählt ${new Date(c.counted_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr.` : ''}</p>
    <button class="pos-go" data-cash-save>Speichern</button>
    <button class="btn btn--ghost" data-close style="width:100%;margin-top:6px">Schließen</button>`, async (e) => {
    if (!e.target.closest('[data-cash-save]')) return;
    const fl = toCents($('#cashFloat').value); const raw = $('#cashCount').value.trim(); const ct = raw ? toCents(raw) : null;
    if (fl === null || (raw && ct === null)) return toast('Betrag bitte als Zahl, z. B. 50,00', 'error');
    try {
      await api('/api/cash', { method: 'PUT', body: { deviceId: device.id, deviceName: name(), float_cents: fl, counted_cents: ct } });
      sound.play('tap'); toast('Kasse gespeichert'); openCash();
    } catch (ex) { toast(ex.message, 'error'); }
  });
  // Soll/Differenz live mitrechnen
  const live = () => {
    const fl = toCents($('#cashFloat').value) ?? 0; const soll = fl + c.mine.amount_cents; $('#cashSoll').textContent = eur(soll);
    const raw = $('#cashCount').value.trim(); const ct = raw ? toCents(raw) : null; const d = ct === null ? null : ct - soll;
    const el = $('#cashDiff'); el.className = `cash-row cash-diff ${d === null ? '' : d === 0 ? 'is-ok' : 'is-off'}`;
    el.querySelector('b').textContent = d === null ? '–' : (d > 0 ? '+' : '') + eur(d);
  };
  $('#cashFloat').addEventListener('input', live); $('#cashCount').addEventListener('input', live);
}
$('#sumBtn').addEventListener('click', openCash);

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
