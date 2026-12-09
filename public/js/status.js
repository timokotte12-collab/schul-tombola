// Status-Seite: Server-Zustand, Geräte, Fehler, Benachrichtigungen
import { $, api, esc, toast } from './common.js';

const mb = (b) => `${(b / 1048576).toFixed(b > 104857600 ? 0 : 1).replace('.', ',')} MB`;
const gb = (b) => `${(b / 1073741824).toFixed(1).replace('.', ',')} GB`;
const t = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function dur(s) { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d} T ${h} Std.` : h ? `${h} Std. ${m} Min.` : `${m} Min.`; }

async function load() {
  let s;
  try { s = await api('/api/admin/status'); $('#live').textContent = `aktualisiert ${t(s.now)}`; $('#live').classList.add('is-on'); }
  catch (e) { $('#live').textContent = 'Server nicht erreichbar'; $('#live').classList.remove('is-on'); return; }
  const disk = s.storage.disk; const diskPct = disk ? disk.free / disk.total : 1;
  const memPct = s.memory.systemFree / s.memory.systemTotal;
  const off = s.devices.filter((d) => !d.online).length;
  const tile = (label, value, note = '', cls = '') => `<div class="st-tile ${cls}"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;
  $('#tiles').innerHTML = [
    tile('Läuft seit', dur(s.uptimeSec), `Node ${esc(s.node)}`),
    tile('Version', esc(s.version?.sha?.slice(0, 7) || '?'), s.version?.date ? new Date(s.version.date).toLocaleDateString('de-DE') : ''),
    tile('Last (1 Min.)', s.load[0].toFixed(2).replace('.', ','), `${s.cpus} Kerne`, s.load[0] > s.cpus ? 'is-warn' : ''),
    tile('App-Speicher', mb(s.memory.rss), `System frei ${mb(s.memory.systemFree)}`, memPct < 0.1 ? 'is-warn' : ''),
    tile('Speicherplatz frei', disk ? gb(disk.free) : '?', disk ? `von ${gb(disk.total)}` : '', diskPct < 0.1 ? 'is-bad' : diskPct < 0.2 ? 'is-warn' : ''),
    tile('Datenbank', mb(s.storage.db + s.storage.wal), `Bilder ${mb(s.storage.uploads)} · Musik ${mb(s.storage.music)}`),
    tile('Live-Verbindungen', s.connections, 'Beamer, Stände, Admin'),
    tile('Geräte', `${s.devices.length - off}/${s.devices.length}`, off ? `${off} offline` : 'alle online', off ? 'is-warn' : ''),
    tile('Fehler', s.errors.length, s.errors[0] ? `zuletzt ${t(s.errors[0].at)}` : 'keine', s.errors.length ? 'is-warn' : ''),
  ].join('');
  $('#devices').innerHTML = s.devices.map((d) => `<li><span>${t(d.last_seen)}</span><span class="${d.online ? '' : 'is-off'}">${esc(d.name || d.mode)} · ${d.online ? 'online' : 'offline'}${d.battery !== null ? ` · Akku ${Math.round(d.battery * 100)} %${d.charging ? ' ⚡' : ''}` : ''}</span></li>`).join('') || '<li class="empty">Keine Geräte in den letzten 12 Stunden.</li>';
  $('#errors').innerHTML = s.errors.map((e) => `<li><span>${t(e.at)}</span><span>${esc(e.message)} <small class="muted">${esc(e.path)}</small></span></li>`).join('') || '<li class="empty">Keine Fehler seit dem Start.</li>';
  $('#sent').innerHTML = s.notifications.map((n) => `<li><span>${t(n.at)}</span><span>${esc(n.text)} <small class="muted">(${esc(n.result)})</small></span></li>`).join('') || '<li class="empty">Noch nichts gesendet.</li>';
}

async function loadNotify() {
  const c = await api('/api/admin/notify');
  const f = $('#notifyForm');
  f.ntfyUrl.value = c.ntfyUrl; f.telegramChat.value = c.telegramChat; f.telegramToken.value = '';
  $('#tokenHint').textContent = c.telegramTokenSet ? 'Token ist gespeichert. „-“ eintragen zum Löschen.' : 'Noch kein Token gespeichert.';
  $('#kinds').innerHTML = '<legend>Melden bei</legend>' + Object.entries(c.labels).filter(([k]) => k !== 'test')
    .map(([k, label]) => `<label class="check"><input type="checkbox" name="kind" value="${k}" ${c.kinds[k] ? 'checked' : ''}> ${esc(label)}</label>`).join('');
}
$('#notifyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const kinds = Object.fromEntries([...f.querySelectorAll('[name=kind]')].map((i) => [i.value, i.checked]));
  try { await api('/api/admin/notify', { method: 'PUT', body: { ntfyUrl: f.ntfyUrl.value, telegramToken: f.telegramToken.value, telegramChat: f.telegramChat.value, kinds } }); toast('Gespeichert'); loadNotify(); }
  catch (ex) { toast(ex.message, 'error', 5000); }
});
$('#testBtn').addEventListener('click', async () => {
  try { const r = await api('/api/admin/notify/test', { method: 'POST' }); toast(r.results.join(' · ')); load(); }
  catch (ex) { toast(ex.message, 'error', 5000); }
});

load(); loadNotify();
setInterval(load, 10000);
