// Ansicht pro Gerät: Automatisch / Handy / Tablet / Computer.
// Klassisches Script im <head> (kein Modul): setzt html[data-view] vor dem ersten Rendern, damit nichts springt.
(() => {
  const KEY = 'tombola.view';
  const MODES = {
    auto: { label: 'Automatisch', icon: '<rect x="2" y="4" width="13" height="10" rx="1.5"/><rect x="15" y="8" width="7" height="12" rx="1.5"/><path d="M6 18h6"/>' },
    phone: { label: 'Handy', icon: '<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/>' },
    tablet: { label: 'Tablet', icon: '<rect x="4" y="2" width="16" height="20" rx="2.5"/><path d="M11 18h2"/>' },
    desktop: { label: 'Computer', icon: '<rect x="2" y="3" width="20" height="13" rx="1.5"/><path d="M8 21h8M12 16v5"/>' },
  };
  const html = document.documentElement;
  const stored = () => { try { const v = localStorage.getItem(KEY); return MODES[v] ? v : 'auto'; } catch { return 'auto'; } };

  function detect() {
    const w = window.innerWidth;
    const coarse = matchMedia('(pointer: coarse)').matches;
    if (w < 640) return 'phone';
    if (w < 1100 || (coarse && w < 1400)) return 'tablet';
    return 'desktop';
  }

  function apply() {
    const pref = stored();
    html.dataset.viewPref = pref;
    html.dataset.view = pref === 'auto' ? detect() : pref;
    document.querySelectorAll('[data-viewmode] > button').forEach(paint);
  }

  const svg = (m) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${MODES[m].icon}</svg>`;
  function paint(btn) {
    const pref = stored(); const cur = html.dataset.view;
    btn.innerHTML = svg(cur);
    btn.title = `Ansicht: ${MODES[pref].label}${pref === 'auto' ? ` (${MODES[cur].label})` : ''}`;
    btn.setAttribute('aria-label', btn.title);
  }

  function mount(slot) {
    slot.classList.add('vm');
    slot.innerHTML = `<button type="button" class="vm__btn" aria-haspopup="true" aria-expanded="false"></button>
      <div class="vm__menu" role="menu" hidden>
        <p class="vm__head">Ansicht für dieses Gerät</p>
        ${Object.entries(MODES).map(([k, m]) => `<button type="button" role="menuitemradio" data-vm="${k}">${svg(k)}<span>${m.label}</span></button>`).join('')}
      </div>`;
    const btn = slot.firstElementChild; const menu = slot.lastElementChild;
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.onclick = (e) => {
      e.stopPropagation();
      const open = menu.hidden;
      menu.hidden = !open; btn.setAttribute('aria-expanded', String(open));
      if (open) {
        menu.querySelectorAll('[data-vm]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.vm === stored())));
        menu.querySelector('[aria-checked="true"]')?.focus();
      }
    };
    menu.onclick = (e) => {
      const b = e.target.closest('[data-vm]'); if (!b) return;
      try { localStorage.setItem(KEY, b.dataset.vm); } catch { /* privat */ }
      apply(); close(); btn.focus();
      window.dispatchEvent(new Event('resize')); // Layout-abhängige Teile (z. B. Glücksrad) neu messen
    };
    menu.onkeydown = (e) => {
      const items = [...menu.querySelectorAll('[data-vm]')]; const i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { close(); btn.focus(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    };
    document.addEventListener('click', (e) => { if (!slot.contains(e.target)) close(); });
    paint(btn);
  }

  apply();
  let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (stored() === 'auto') apply(); }, 120); });
  document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('[data-viewmode]').forEach(mount));
})();
