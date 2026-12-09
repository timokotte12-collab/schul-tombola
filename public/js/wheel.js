// Gemeinsames Glücksrad-SVG und Glühbirnen-Rahmen (Beamer, Live, /gluecksrad)
import { esc } from './common.js';

export const FALLBACK = ['#FFD23F', '#FF4F8B', '#2FD3A7', '#FFF4DC', '#FFD23F', '#FF4F8B', '#2FD3A7', '#FFF4DC'].map((color) => ({ color, label: '' }));
export const isDark = (hex) => {
  const n = parseInt(String(hex).replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 150;
};

/**
 * Rad als SVG. Segment i liegt (im Uhrzeigersinn ab 12 Uhr) zwischen i*a und (i+1)*a.
 * labels: 'radial' (vom Zentrum nach außen lesbar) | 'none'
 */
export function wheelSvg(segs, { labels = 'radial', uid = 'w' } = {}) {
  if (!segs?.length) segs = FALLBACK;
  const n = segs.length; const a = 360 / n;
  const pt = (deg, r = 100) => `${(100 + r * Math.sin((deg * Math.PI) / 180)).toFixed(3)} ${(100 - r * Math.cos((deg * Math.PI) / 180)).toFixed(3)}`;
  const fs = n > 12 ? 6.4 : n > 8 ? 7.6 : 9;
  const max = n > 12 ? 14 : 18;
  const slices = segs.map((sg, i) => {
    const d = n === 1 ? 'M100 0 A100 100 0 1 1 99.99 0 Z' : `M100 100 L${pt(i * a)} A100 100 0 ${a > 180 ? 1 : 0} 1 ${pt((i + 1) * a)} Z`;
    const mid = i * a + a / 2;
    const label = String(sg.label || '');
    const txt = labels === 'radial' && label
      ? `<text transform="rotate(${mid - 90} 100 100) translate(190 100)" x="0" y="0" text-anchor="end" dominant-baseline="central" font-size="${fs}" font-weight="800" fill="${isDark(sg.color) ? '#FFF4DC' : '#0E1440'}">${esc(label.length > max ? label.slice(0, max - 1) + '…' : label)}</text>`
      : '';
    return `<path d="${d}" fill="${esc(sg.color)}"/>${txt}`;
  }).join('');
  const dividers = n > 1 ? segs.map((_, i) => `<line x1="100" y1="100" x2="${pt(i * a).split(' ')[0]}" y2="${pt(i * a).split(' ')[1]}"/>`).join('') : '';
  return `<svg viewBox="0 0 200 200" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}-shade" cx="50%" cy="50%" r="50%"><stop offset="55%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity=".28"/></radialGradient>
      <radialGradient id="${uid}-sheen" cx="35%" cy="25%" r="70%"><stop offset="0%" stop-color="#fff" stop-opacity=".22"/><stop offset="60%" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <radialGradient id="${uid}-hub" cx="40%" cy="35%" r="65%"><stop offset="0%" stop-color="#FFF1B8"/><stop offset="55%" stop-color="#FFD23F"/><stop offset="100%" stop-color="#C98A00"/></radialGradient>
    </defs>
    ${slices}
    <g stroke="#0E1440" stroke-opacity=".55" stroke-width="1.1">${dividers}</g>
    <circle cx="100" cy="100" r="100" fill="url(#${uid}-shade)"/>
    <circle cx="100" cy="100" r="100" fill="url(#${uid}-sheen)"/>
    <circle cx="100" cy="100" r="17" fill="#0E1440"/>
    <circle cx="100" cy="100" r="12.5" fill="url(#${uid}-hub)"/>
    <circle cx="100" cy="100" r="3.2" fill="#0E1440" fill-opacity=".55"/>
  </svg>`;
}

// Glühbirnen rund ums Rad: zwei Gruppen (gerade/ungerade), die abwechselnd leuchten
export function bulbRing(host, count = 24) {
  host.querySelectorAll(':scope > .bulbs').forEach((b) => b.remove());
  const make = (cls, filter) => {
    const g = document.createElement('div'); g.className = `bulbs ${cls}`; g.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < count; i++) {
      if (!filter(i)) continue;
      const b = document.createElement('i');
      const ang = (i / count) * Math.PI * 2;
      b.style.left = `${50 + 50 * Math.sin(ang)}%`; b.style.top = `${50 - 50 * Math.cos(ang)}%`;
      g.append(b);
    }
    host.append(g);
  };
  make('bulbs--off', () => true);
  make('bulbs--a', (i) => i % 2 === 0);
  make('bulbs--b', (i) => i % 2 === 1);
}

// Glühbirnen entlang eines Rechtecks (Leuchtreklame-Rahmen); passt sich der Größe an
export function bulbFrame(host, { gap = 46, inset = 0 } = {}) {
  const draw = () => {
    host.querySelectorAll(':scope > .bulbs').forEach((b) => b.remove());
    const w = host.clientWidth - inset * 2; const h = host.clientHeight - inset * 2;
    if (w < 40 || h < 40) return;
    const pts = [];
    const nx = Math.max(2, Math.round(w / gap)); const ny = Math.max(2, Math.round(h / gap));
    for (let i = 0; i < nx; i++) pts.push([inset + (i / nx) * w, inset]);
    for (let i = 0; i < ny; i++) pts.push([inset + w, inset + (i / ny) * h]);
    for (let i = 0; i < nx; i++) pts.push([inset + w - (i / nx) * w, inset + h]);
    for (let i = 0; i < ny; i++) pts.push([inset, inset + h - (i / ny) * h]);
    for (const [cls, f] of [['bulbs--off', () => true], ['bulbs--a', (i) => i % 2 === 0], ['bulbs--b', (i) => i % 2 === 1]]) {
      const g = document.createElement('div'); g.className = `bulbs ${cls}`; g.setAttribute('aria-hidden', 'true');
      pts.forEach(([x, y], i) => { if (!f(i)) return; const b = document.createElement('i'); b.style.left = `${x}px`; b.style.top = `${y}px`; g.append(b); });
      host.append(g);
    }
  };
  let t; new ResizeObserver(() => { clearTimeout(t); t = setTimeout(draw, 80); }).observe(host);
  draw();
}
