// Gemeinsames Glücksrad-SVG (Beamer, Live, /gluecksrad) – flach, ohne Verläufe
import { esc } from './common.js';

export const FALLBACK = ['#FFD43B', '#E03A2F', '#F2F1EA', '#2F7D57', '#FFD43B', '#E03A2F', '#F2F1EA', '#2F7D57'].map((color) => ({ color, label: '' }));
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
      ? `<text transform="rotate(${mid - 90} 100 100) translate(190 100)" x="0" y="0" text-anchor="end" dominant-baseline="central" font-size="${fs}" font-weight="800" fill="${isDark(sg.color) ? '#FFFFFF' : '#18231E'}">${esc(label.length > max ? label.slice(0, max - 1) + '…' : label)}</text>`
      : '';
    return `<path d="${d}" fill="${esc(sg.color)}"/>${txt}`;
  }).join('');
  const dividers = n > 1 ? segs.map((_, i) => `<line x1="100" y1="100" x2="${pt(i * a).split(' ')[0]}" y2="${pt(i * a).split(' ')[1]}"/>`).join('') : '';
  return `<svg viewBox="0 0 200 200" aria-hidden="true">
    ${slices}
    <g stroke="#18231E" stroke-width="1.4">${dividers}</g>
    <circle cx="100" cy="100" r="17" fill="#18231E"/>
    <circle cx="100" cy="100" r="11" fill="#FFD43B"/>
    <circle cx="100" cy="100" r="3.2" fill="#18231E"/>
  </svg>`;
}
