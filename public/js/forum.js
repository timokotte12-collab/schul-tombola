// Forum: Hauptpreise vorlesen, auf dem Beamer auflösen, übergeben (nur Admin)
import { $, api, esc, toast, live, keepAwake, onColor } from './common.js';

let data = null;
let current = null;            // Los-ID der Karte, die gerade vorgelesen wird
let busy = false;

const ticket = (t) => `<span class="fo-tk" style="--c:${esc(t.color_hex)};--on:${onColor(t.color_hex)}">${esc(t.color_name)} <b>${t.number}</b></span>`;
const person = (t) => (t.winner_name ? `${esc(t.winner_name)}, ${esc(t.winner_class)}${t.winner_consent ? '' : ' · nur Los'}` : 'Name fehlt');
const stateOf = (t) => (t.status === 'issued' ? 'übergeben' : t.revealed_at ? 'vorgelesen' : '');

function render(d) {
  data = d;
  const list = d.winners;
  if (!list.some((t) => t.id === current)) current = (list.find((t) => !t.revealed_at && t.status !== 'issued') || list[0])?.id ?? null;
  $('#off').hidden = d.enabled;
  $('#mode').checked = d.enabled;
  $('#progress').textContent = list.length ? `${list.filter((t) => stateOf(t)).length} von ${list.length} vorgelesen` : '';
  $('#list').innerHTML = list.map((t) => `<li><button data-id="${t.id}" ${t.id === current ? 'aria-current="true"' : ''} class="${stateOf(t) ? 'is-done' : ''}">
      <span><b class="${t.winner_name ? '' : 'is-missing'}">${person(t)}</b><small>${esc(t.prize_title)}</small></span><em>${stateOf(t)}</em></button></li>`).join('')
    || '<li class="empty">Noch kein Hauptpreis gezogen.</li>';
  $('#openBox').hidden = !d.open.length;
  $('#open').innerHTML = d.open.map((t) => `<li>${ticket(t)}<span>${esc(t.prize_title)}</span></li>`).join('');
  // Ein offenes Namensfeld nicht durch ein Live-Update überschreiben
  if (!$('#card form')) renderCard();
}

function renderCard(edit = false) {
  const t = data.winners.find((x) => x.id === current);
  const el = $('#card');
  if (!t) { el.innerHTML = '<p class="fo-empty">Sobald an der Ausgabe ein Hauptpreis gezogen wird, steht er hier mit Name und Klasse.</p>'; return; }
  const idx = data.winners.indexOf(t);
  const last = idx === data.winners.length - 1;
  const read = Boolean(t.revealed_at) || t.status === 'issued';
  el.innerHTML = `
    <div class="fo-card__top">${ticket(t)}<span>${idx + 1} von ${data.winners.length}</span></div>
    ${edit ? `<form class="fo-edit" autocomplete="off">
        <label class="field"><span>Vor- und Nachname</span><input class="input" name="name" required minlength="2" maxlength="80" value="${esc(t.winner_name || '')}"></label>
        <label class="field"><span>Klasse</span><input class="input" name="klass" required maxlength="40" value="${esc(t.winner_class || '')}"></label>
        <label class="check"><input type="checkbox" name="consent" ${t.winner_consent ? 'checked' : ''}> Name darf vorgelesen werden</label>
        <div class="fo-row"><button class="btn btn--primary">Speichern</button><button type="button" class="btn" data-act="cancel">Abbrechen</button></div></form>`
    : t.winner_name && !t.winner_consent ? `<p class="fo-name">Los ${esc(t.color_name)} ${t.number}</p>
       <p class="fo-class fo-nocon">Nur die Losnummer aufrufen. Der Name darf nicht vorgelesen werden: ${esc(t.winner_name)}, ${esc(t.winner_class)}</p>
       <p class="fo-class"><button class="btn btn--sm btn--ghost" data-act="edit">Name ändern</button></p>`
    : `<p class="fo-name ${t.winner_name ? '' : 'is-missing'}">${t.winner_name ? esc(t.winner_name) : 'Kein Name eingetragen'}</p>
       <p class="fo-class">${t.winner_name ? esc(t.winner_class) : 'Frag nach der Los-Nummer'} <button class="btn btn--sm btn--ghost" data-act="edit">${t.winner_name ? 'Name ändern' : 'Name eintragen'}</button></p>`}
    <div class="fo-prize">
      ${t.prize_image ? `<img src="/uploads/${esc(t.prize_image)}" alt="">` : ''}
      <div><p>gewinnt</p><h2>${esc(t.prize_title)}</h2>
        ${t.prize_description ? `<p class="fo-desc">${esc(t.prize_description)}</p>` : ''}
        ${t.sponsor_name ? `<p class="fo-desc">gesponsert von ${esc(t.sponsor_name)}</p>` : ''}
        <p class="fo-where">${[t.prize_tag && `Tag ${esc(t.prize_tag)}`, t.prize_location && `liegt in ${esc(t.prize_location)}`].filter(Boolean).join(', ')}</p></div>
    </div>
    <div class="fo-actions">
      <button class="btn btn--gold btn--xl" data-act="beamer">Auf dem Beamer zeigen</button>
      ${t.status === 'issued' ? '<button class="btn btn--xl" data-act="unhand">Übergabe zurücknehmen</button>' : '<button class="btn btn--primary btn--xl" data-act="hand">Los geprüft, Preis übergeben</button>'}
    </div>
    <div class="fo-row fo-nav">
      <button class="btn" data-act="prev" ${idx ? '' : 'disabled'}>Zurück</button>
      ${read ? (t.status === 'issued' ? '' : '<button class="btn btn--ghost" data-act="hide">Wieder geheim</button>') : '<button class="btn" data-act="read">Nur als vorgelesen merken</button>'}
      <button class="btn" data-act="next" ${last ? 'disabled' : ''}>Nächster</button>
    </div>`;
}

async function send(path, body, method = 'POST') {
  if (busy) return false;
  busy = true;
  try { render(await api(`/api/admin/forum${path}`, { method, body })); return true; }
  catch (e) { toast(e.message, 'error', 5000); return false; }
  finally { busy = false; }
}

$('#card').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
  const i = data.winners.findIndex((t) => t.id === current);
  if (act === 'prev' || act === 'next') { current = data.winners[i + (act === 'next' ? 1 : -1)].id; $('#card').innerHTML = ''; render(data); }
  if (act === 'edit') { renderCard(true); $('#card input').focus(); }
  if (act === 'cancel') renderCard();
  if (act === 'beamer' && await send(`/${current}/reveal`, { beamer: true })) toast('Der Beamer zeigt jetzt Los und Preis, ohne Namen');
  if (act === 'read') send(`/${current}/reveal`, {});
  if (act === 'hide') send(`/${current}/reveal`, { revealed: false });
  if (act === 'hand') send(`/${current}/hand`, {});
  if (act === 'unhand') send(`/${current}/hand`, { handed: false });
});
$('#card').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  try {
    await api(`/api/tickets/${current}/winner`, { method: 'PUT', body: { name: f.name.value, klass: f.klass.value, consent: f.consent.checked } });
    $('#card').innerHTML = ''; render(await api('/api/admin/forum'));
  } catch (ex) { toast(ex.message, 'error', 5000); }
});
$('#list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-id]'); if (!b) return;
  current = Number(b.dataset.id); $('#card').innerHTML = ''; render(data);
  $('#card').scrollIntoView({ block: 'start' });
});
$('#mode').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (!on && !confirm('Geheimhaltung ausschalten? Schon gezogene Hauptpreise sind dann sofort auf Beamer und iPads zu sehen.')) { e.target.checked = true; return; }
  if (!await send('', { enabled: on }, 'PUT')) e.target.checked = !on;
});
$('#clear').addEventListener('click', async () => {
  if (!confirm('Alle Namen und Klassen endgültig löschen? Das geht nicht rückgängig.')) return;
  if (await send('/clear-names', {})) toast('Alle Namen sind gelöscht');
});

keepAwake();
const load = () => api('/api/admin/forum').then(render);
load().catch((e) => toast(e.message, 'error', 6000));
live('staff', { stats: () => { if (!busy) load().catch(() => {}); } }, null);
