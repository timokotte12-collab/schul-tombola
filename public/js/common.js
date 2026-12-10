// Gemeinsame Helfer: API, Toasts, Sound, Konfetti, SSE
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function api(path, { method = 'GET', body, form } = {}) {
  const opts = { method, headers: {} };
  const st = localStorage.getItem('tombola.station');
  if (st) opts.headers['X-Station'] = st;
  if (form) opts.body = form;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  let res;
  try { res = await fetch(path, opts); } catch { throw new Error('Keine Verbindung zum Server'); }
  if (res.status === 401 && !path.startsWith('/api/login')) {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    throw new Error('Nicht angemeldet');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || (res.status === 413 ? 'Datei ist zu groß für den Server (Upload-Limit)' : `Fehler ${res.status}`));
  return data;
}

export async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
}

// --- Zeit ---------------------------------------------------------------------
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
export function ago(iso) {
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'gerade eben';
  if (s < 3600) return `vor ${Math.round(s / 60)} Min.`;
  return `vor ${Math.floor(s / 3600)} Std. ${Math.round((s % 3600) / 60)} Min.`;
}

// Lesbare Textfarbe für einen Hintergrund-Hex
export function onColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return L > 0.36 ? '#16130E' : '#FFFFFF';
}

// --- Toasts -----------------------------------------------------------------------
let toastBox;
export function toast(msg, type = 'info', ms = 3200) {
  toastBox ??= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'toasts', role: 'status' }));
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' toast--error' : ''}`;
  el.textContent = msg;
  toastBox.append(el);
  setTimeout(() => { el.classList.add('is-leaving'); el.addEventListener('animationend', () => el.remove()); }, ms);
}

// --- Sound (WebAudio, keine Dateien) ------------------------------------------------
let ctx;
export const sound = {
  key: 'tombola.sound',
  get enabled() { return localStorage.getItem(this.key) !== '0'; },
  set enabled(v) { localStorage.setItem(this.key, v ? '1' : '0'); },
  // iOS erlaubt Ton nur, wenn der AudioContext in einer Nutzer-Geste gestartet wurde.
  // Deshalb beim ersten Antippen „freischalten" – auch wenn der Ton später nach einem fetch() kommt.
  unlockOnTouch() {
    const unlock = () => {
      ctx ??= new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state !== 'running') ctx.resume();
      const b = ctx.createBuffer(1, 1, 22050); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0);
    };
    addEventListener('pointerdown', unlock, { passive: true });
    addEventListener('keydown', unlock);
  },
  play(kind) {
    if (!this.enabled) return;
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    const seq = {
      win: [[523.25, 0, .12], [659.25, .1, .12], [783.99, .2, .12], [1046.5, .3, .45]],
      main: [[392, 0, .14], [523.25, .12, .14], [659.25, .24, .14], [783.99, .36, .14], [1046.5, .48, .2], [1318.5, .62, .6]],
      blank: [[330, 0, .16], [247, .14, .32]],
      repeat: [[220, 0, .12], [220, .18, .12]],
      error: [[160, 0, .28]],
      tap: [[880, 0, .03]],
    }[kind] || [];
    const t0 = ctx.currentTime;
    for (const [f, at, dur] of seq) {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = kind === 'repeat' || kind === 'error' ? 'square' : 'triangle';
      o.frequency.value = f;
      const vol = kind === 'tap' ? 0.04 : kind === 'repeat' || kind === 'error' ? 0.07 : 0.18;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(vol, t0 + at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + at); o.stop(t0 + at + dur + 0.05);
    }
  },
};

// --- Konfetti (Canvas, ohne Library) ------------------------------------------------
export function confetti({ colors = ['#FFC531', '#16130E', '#E5383B', '#2F6FED', '#2BA84A'], count = 160, origin = { x: 0.5, y: 0.45 }, spread = 1 } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  document.body.append(c);
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = (c.width = innerWidth * dpr); const H = (c.height = innerHeight * dpr);
  const g = c.getContext('2d');
  const parts = Array.from({ length: count }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9 * spread;
    const v = (8 + Math.random() * 14) * dpr;
    return {
      x: origin.x * W, y: origin.y * H, vx: Math.cos(a) * v * (0.6 + Math.random()), vy: Math.sin(a) * v,
      w: (6 + Math.random() * 8) * dpr, h: (8 + Math.random() * 12) * dpr,
      rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.35,
      tilt: Math.random() * Math.PI, color: colors[(Math.random() * colors.length) | 0],
      shape: Math.random() < 0.25 ? 'circle' : 'rect',
    };
  });
  const start = performance.now();
  (function frame(now) {
    const t = now - start;
    g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.38 * dpr; p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.tilt += 0.12;
      g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.scale(1, Math.cos(p.tilt));
      g.fillStyle = p.color; g.globalAlpha = Math.max(0, 1 - Math.max(0, t - 2200) / 1200);
      if (p.shape === 'circle') { g.beginPath(); g.arc(0, 0, p.w / 2, 0, Math.PI * 2); g.fill(); }
      else g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      g.restore();
    }
    if (t < 3400) requestAnimationFrame(frame); else c.remove();
  })(start);
}

// --- Server-Sent Events mit Status-Anzeige -----------------------------------------
export function live(channel, handlers, statusEl) {
  let es;
  const connect = () => {
    es = new EventSource(`/api/events?channel=${channel}`);
    es.onopen = () => statusEl?.classList.add('is-on');
    es.onerror = () => statusEl?.classList.remove('is-on'); // EventSource verbindet selbst neu
    for (const [ev, fn] of Object.entries(handlers)) es.addEventListener(ev, (e) => fn(JSON.parse(e.data)));
  };
  connect();
  return () => es.close();
}

// Bildschirm wach halten (iPadOS ≥ 16.4, Chrome, Edge). Wird beim Zurückkehren in den Tab erneuert.
export function keepAwake() {
  if (!('wakeLock' in navigator)) return;
  let lock = null;
  const request = async () => {
    if (document.visibilityState !== 'visible' || lock) return;
    try { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } catch { /* z. B. Energiesparmodus */ }
  };
  request();
  document.addEventListener('visibilitychange', request);
  // iOS gewährt den Lock teils erst nach einer Nutzer-Geste
  addEventListener('pointerdown', request, { passive: true });
}

// Tastenkürzel pro Farbe: erster freier Buchstabe des Namens
export function colorShortcuts(colors) {
  const used = new Set(); const map = new Map();
  for (const c of colors) {
    const letters = c.name.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
    const key = [...letters].find((l) => !used.has(l));
    if (key) { used.add(key); map.set(c.id, key); }
  }
  return map;
}

export const icon = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 010 10h-3"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12H9M13 6l-6 6 6 6"/><path d="M3 5v14" opacity=".0"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5h11v14H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12"/></svg>',
  mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9.5l5 5M22 9.5l-5 5"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v4.5M12 17.5v.5"/></svg>',
  gift: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="9" width="18" height="12" rx="1.5"/><path d="M2 9h20M12 9v12M12 9c-2-4-7-5-7-2s4 2 7 2zM12 9c2-4 7-5 7-2s-4 2-7 2z"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/></svg>',
};

// --- Geräte-Heartbeat (Batterie- & Online-Monitor) ------------------------------------
export const device = {
  get id() {
    let id = localStorage.getItem('tombola.device');
    if (!id) { id = (crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, ''); localStorage.setItem('tombola.device', id); }
    return id;
  },
  lastAction: null,
  mark() { this.lastAction = new Date().toISOString(); },
};

// info() liefert { name, mode, station } – wird alle 15 s mitgeschickt.
// Akku nur, wo der Browser es kann (Chrome/Edge/Android; Safari/iPadOS liefert nichts).
export function startHeartbeat(info) {
  let battery = null;
  navigator.getBattery?.().then((b) => { battery = b; }).catch(() => {});
  const beat = () => api('/api/heartbeat', { method: 'POST', body: {
    id: device.id, ...info(), lastAction: device.lastAction,
    battery: battery ? battery.level : null, charging: battery ? battery.charging : null,
    batteryNote: battery ? null : !window.isSecureContext ? 'nohttps' : !navigator.getBattery ? 'unsupported' : 'denied',
  } }).catch(() => {});
  beat();
  setInterval(beat, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
}

export const audioContext = () => {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
};
