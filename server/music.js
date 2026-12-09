'use strict';
// Musik für den Beamer-PC: Dateien liegen in data/music, gesteuert wird vom Admin (auch am Handy).
// Der Zustand lebt im Speicher; der Beamer holt ihn beim Laden und folgt den 'music'-Events.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const events = require('./events');

const dir = path.join(config.dataDir, 'music');
fs.mkdirSync(dir, { recursive: true });
const EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i;

const state = { playing: false, index: 0, volume: 60, rev: 0 };

const tracks = () => fs.readdirSync(dir).filter((f) => EXT.test(f)).sort((a, b) => a.localeCompare(b, 'de'))
  .map((f) => ({ file: f, title: f.replace(EXT, '').replace(/[_-]+/g, ' ').trim(), url: `/music/${encodeURIComponent(f)}` }));

function snapshot() {
  const list = tracks();
  if (state.index >= list.length) state.index = 0;
  return { ...state, tracks: list, current: list[state.index] || null };
}
function broadcast() { state.rev += 1; const s = snapshot(); events.send('music', s, 'public'); return s; }

function command({ action, index, volume }) {
  const n = tracks().length;
  if (action === 'play') { if (Number.isInteger(index) && index >= 0 && index < n) state.index = index; state.playing = n > 0; }
  else if (action === 'pause') state.playing = false;
  else if (action === 'toggle') state.playing = !state.playing && n > 0;
  else if (action === 'next') { state.index = n ? (state.index + 1) % n : 0; state.playing = n > 0; }
  else if (action === 'prev') { state.index = n ? (state.index - 1 + n) % n : 0; state.playing = n > 0; }
  else if (action === 'volume') { const v = Number(volume); if (Number.isFinite(v)) state.volume = Math.max(0, Math.min(100, Math.round(v))); }
  else throw Object.assign(new Error('Unbekannter Befehl'), { status: 400 });
  return broadcast();
}

// Dateiname säubern, damit nichts außerhalb von data/music landet
const safeName = (name) => path.basename(String(name)).replace(/[^\p{L}\p{N} ._()-]+/gu, '_').slice(0, 120);

function remove(file) {
  const f = safeName(file);
  if (!EXT.test(f)) throw Object.assign(new Error('Keine Musikdatei'), { status: 400 });
  fs.rmSync(path.join(dir, f), { force: true });
  return broadcast();
}

module.exports = { dir, EXT, safeName, snapshot, command, remove, broadcast };
