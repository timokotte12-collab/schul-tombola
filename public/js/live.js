import { $, esc, live } from './common.js';

const plural = (name, n) => (n === 1 ? name : /preis$/i.test(name) ? `${name}e` : name);

function render(s) {
  $('#eventName').textContent = s.eventName;
  document.title = `Live-Check · ${s.eventName}`;
  $('#counts').innerHTML = (s.counts || []).map((c, i) => `
    <div class="${i === 0 ? 'is-main' : ''}"><b class="mono">${c.remaining}</b><span>${esc(plural(c.name, c.remaining))} noch drin</span></div>`).join('');
  const sorted = [...s.prizes].sort((a, b) => (b.remaining > 0) - (a.remaining > 0));
  $('#prizes').innerHTML = sorted.map((p) => `
    <li class="${p.remaining > 0 ? '' : 'is-gone'}">
      ${p.image ? `<img src="/uploads/${esc(p.image)}" alt="" loading="lazy">` : '<span class="ph">🎁</span>'}
      <span><b>${esc(p.title)}</b>${p.sponsor_name ? `<small>von ${esc(p.sponsor_name)}</small>` : ''}</span>
      <em>${p.remaining > 0 ? (p.remaining > 1 ? `${p.remaining}× drin` : 'noch drin') : 'gewonnen'}</em>
    </li>`).join('') || '<li class="empty">Die Hauptpreise werden gleich vorgestellt.</li>';
  $('#wins').innerHTML = (s.lastWins || []).slice(0, 5).map((w) => `
    <li><i style="background:${esc(w.ticket.hex)}"></i><b class="mono">${esc(w.ticket.color)} ${w.ticket.number}</b><span>${esc(w.prize.title)}</span></li>`).join('')
    || '<li class="empty">Noch kein Hauptgewinn – vielleicht deiner?</li>';
  rush(s.rush);
  const w = s.wheel;
  $('#lucky').hidden = !w?.segments?.length;
  if (w?.segments?.length) {
    $('#luckyN').textContent = w.blanksPerSpin;
    const n = w.segments.length; const a = 360 / n;
    const pt = (d) => `${100 + 100 * Math.sin((d * Math.PI) / 180)} ${100 - 100 * Math.cos((d * Math.PI) / 180)}`;
    $('#luckyWheel').innerHTML = `<svg viewBox="0 0 200 200">${w.segments.map((sg, i) => `<path d="M100 100 L${pt(i * a)} A100 100 0 ${a > 180 ? 1 : 0} 1 ${pt((i + 1) * a)} Z" fill="${esc(sg.color)}" stroke="#0E1440" stroke-width="2"/>`).join('')}<circle cx="100" cy="100" r="18" fill="#0E1440"/><circle cx="100" cy="100" r="9" fill="#FFD23F"/></svg>`;
  }
}
function rush(r) {
  const el = $('#rush');
  el.hidden = !(r?.enabled && r.text);
  if (!el.hidden) el.textContent = r.text;
}

fetch('/api/display').then((r) => r.json()).then(render);
live('public', { display_state: render, rush }, $('#live'));
