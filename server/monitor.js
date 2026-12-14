'use strict';
// Status-Seite + Benachrichtigungen aufs Handy (ntfy und/oder Telegram).
// Zugangsdaten liegen nur in der DB (Einstellungen), nie im Code.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('./config');
const events = require('./events');
const { db, getSetting, setSetting } = require('./db');
const updater = require('./update');

const started = Date.now();
const errors = [];            // letzte Server-Fehler (Ringpuffer)
const sent = [];              // letzte Benachrichtigungen
const lastSent = new Map();   // Schlüssel -> Zeit (gegen Flut)

function recordError(err, req) {
  errors.unshift({ at: new Date().toISOString(), message: String(err?.message || err).slice(0, 300), path: req ? `${req.method} ${req.originalUrl}`.slice(0, 120) : '' });
  errors.length = Math.min(errors.length, 30);
  notify('error', `Server-Fehler: ${String(err?.message || err).slice(0, 160)}`, { key: `err:${String(err?.message).slice(0, 60)}`, cooldown: 10 * 60e3 });
}

// --- Einstellungen ------------------------------------------------------------------------
const KINDS = { main_win: 'Hauptpreis gewonnen', device_offline: 'Gerät offline', battery_low: 'Akku fast leer', error: 'Server-Fehler', test: 'Test' };
function notifyConfig() {
  let kinds = {};
  try { kinds = JSON.parse(getSetting('notify_kinds', '{}')) || {}; } catch { /* Standard */ }
  return {
    ntfyUrl: getSetting('notify_ntfy_url', ''),
    telegramToken: getSetting('notify_telegram_token', ''),
    telegramChat: getSetting('notify_telegram_chat', ''),
    kinds: { main_win: true, device_offline: true, battery_low: true, error: true, ...kinds },
  };
}
// Für den Browser: Token nie im Klartext zurückgeben
function publicConfig() {
  const c = notifyConfig();
  return { ntfyUrl: c.ntfyUrl, telegramChat: c.telegramChat, telegramTokenSet: Boolean(c.telegramToken), kinds: c.kinds, labels: KINDS };
}
function saveConfig(b = {}) {
  const url = String(b.ntfyUrl ?? '').trim();
  if (url && !/^https:\/\/[^\s/]+\/[\w-]{4,64}$/i.test(url)) throw Object.assign(new Error('ntfy-Adresse bitte so: https://ntfy.sh/mein-geheimes-thema'), { status: 400 });
  setSetting('notify_ntfy_url', url);
  if (typeof b.telegramToken === 'string' && b.telegramToken !== '') {
    if (b.telegramToken === '-') setSetting('notify_telegram_token', '');
    else if (!/^\d{5,15}:[\w-]{30,60}$/.test(b.telegramToken.trim())) throw Object.assign(new Error('Telegram-Token sieht falsch aus (Format 123456:ABC…)'), { status: 400 });
    else setSetting('notify_telegram_token', b.telegramToken.trim());
  }
  const chat = String(b.telegramChat ?? '').trim();
  if (chat && !/^-?\d{3,20}$/.test(chat)) throw Object.assign(new Error('Telegram-Chat-ID ist eine Zahl'), { status: 400 });
  setSetting('notify_telegram_chat', chat);
  if (b.kinds && typeof b.kinds === 'object') setSetting('notify_kinds', JSON.stringify(Object.fromEntries(Object.keys(KINDS).filter((k) => k !== 'test').map((k) => [k, Boolean(b.kinds[k])]))));
  return publicConfig();
}

// --- Versand -----------------------------------------------------------------------------
async function post(url, opts) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
  try { const r = await fetch(url, { ...opts, signal: ctl.signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); }
  finally { clearTimeout(t); }
}
async function notify(kind, text, { key = kind, cooldown = 0, force = false } = {}) {
  const c = notifyConfig();
  if (!force && !c.kinds[kind]) return { skipped: 'aus' };
  if (cooldown && Date.now() - (lastSent.get(key) || 0) < cooldown) return { skipped: 'cooldown' };
  lastSent.set(key, Date.now());
  const event = getSetting('event_name', 'Tombola');
  const results = [];
  if (c.ntfyUrl) {
    try { await post(c.ntfyUrl, { method: 'POST', body: text, headers: { Title: `${event}: ${KINDS[kind] || kind}`, Tags: kind === 'main_win' ? 'tada' : kind === 'test' ? 'wave' : 'warning', Priority: kind === 'main_win' || kind === 'test' ? '3' : '4' } }); results.push('ntfy ok'); }
    catch (e) { results.push(`ntfy: ${e.message}`); }
  }
  if (c.telegramToken && c.telegramChat) {
    try { await post(`https://api.telegram.org/bot${c.telegramToken}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: c.telegramChat, text: `${event} · ${KINDS[kind] || kind}\n${text}` }) }); results.push('Telegram ok'); }
    catch (e) { results.push(`Telegram: ${e.message}`); }
  }
  if (!results.length) results.push('kein Kanal eingerichtet');
  sent.unshift({ at: new Date().toISOString(), kind, text: text.slice(0, 200), result: results.join(' · ') });
  sent.length = Math.min(sent.length, 20);
  return { results };
}

// Hauptpreis: am bestehenden Event mithören
const origSend = events.send;
events.send = (event, data, channel) => {
  origSend(event, data, channel);
  if (event === 'main_win' && !data.reveal) notify('main_win', `${data.ticket.color} ${data.ticket.number} hat ${data.secret ? 'einen Hauptpreis' : `„${data.prize.title}“`} gewonnen.`, { key: `win:${data.ticket.color}${data.ticket.number}` });
};

// Geräte überwachen (alle 30 s)
const offline = new Set(); const lowBat = new Set();
setInterval(() => {
  try {
    const devs = db.prepare("SELECT * FROM devices WHERE last_seen >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 hours')").all();
    for (const d of devs) {
      const name = d.name || d.mode;
      const silent = Date.now() - new Date(d.last_seen) > 90e3;
      if (silent && !offline.has(d.id)) { offline.add(d.id); notify('device_offline', `${name} meldet sich seit über 90 Sekunden nicht mehr.`, { key: `off:${d.id}` }); }
      if (!silent) offline.delete(d.id);
      const low = d.battery !== null && d.battery < 0.15 && !d.charging;
      if (low && !lowBat.has(d.id)) { lowBat.add(d.id); notify('battery_low', `${name}: Akku ${Math.round(d.battery * 100)} %, bitte laden.`, { key: `bat:${d.id}` }); }
      if (!low) lowBat.delete(d.id);
    }
  } catch (e) { console.error('[monitor]', e.message); }
}, 30e3).unref();

// --- Status ------------------------------------------------------------------------------
const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
function dirSize(d) { try { return fs.readdirSync(d).reduce((s, f) => s + size(path.join(d, f)), 0); } catch { return 0; } }
function status() {
  const dbFile = path.join(config.dataDir, 'tombola.db');
  let disk = null;
  try { const s = fs.statfsSync(config.dataDir); disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { /* älteres Node */ }
  const mem = process.memoryUsage();
  const devices = db.prepare("SELECT name, mode, station, battery, charging, last_seen FROM devices WHERE last_seen >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 hours') ORDER BY mode, name").all()
    .map((d) => ({ ...d, online: Date.now() - new Date(d.last_seen) < 90e3 }));
  return {
    now: new Date().toISOString(),
    uptimeSec: Math.round((Date.now() - started) / 1000),
    node: process.version, platform: `${os.type()} ${os.release()}`,
    version: updater.currentVersion ? updater.currentVersion() : null,
    memory: { rss: mem.rss, heap: mem.heapUsed, systemFree: os.freemem(), systemTotal: os.totalmem() },
    load: os.loadavg(), cpus: os.cpus().length,
    storage: { db: size(dbFile), wal: size(`${dbFile}-wal`), uploads: dirSize(config.uploadDir), music: dirSize(path.join(config.dataDir, 'music')), disk },
    connections: events.count(),
    devices,
    counts: db.prepare("SELECT COUNT(*) tickets, SUM(status <> 'open') redeemed FROM tickets").get(),
    errors, notifications: sent,
  };
}

module.exports = { recordError, notify, status, publicConfig, saveConfig };
