'use strict';
const crypto = require('node:crypto');
const config = require('./config');
const { getSetting, setSetting } = require('./db');

const COOKIE = 'tombola_session';

// --- PIN hashing -------------------------------------------------------------
function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pin), salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPin(pin, stored) {
  if (!stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  const hash = crypto.scryptSync(String(pin), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

const isValidPin = (pin) => /^\d{4,12}$/.test(String(pin));

function setPin(role, pin) {
  if (!['admin', 'stand'].includes(role)) throw new Error('Unbekannte Rolle');
  if (!isValidPin(pin)) throw new Error('PIN muss aus 4–12 Ziffern bestehen');
  setSetting(`${role}_pin_hash`, hashPin(pin));
}

// Erststart: PINs aus ENV übernehmen oder zufällig erzeugen und ins Log schreiben.
function ensurePins() {
  for (const [role, envPin] of [['admin', config.initialAdminPin], ['stand', config.initialStandPin]]) {
    if (getSetting(`${role}_pin_hash`)) continue;
    let pin = envPin;
    if (!isValidPin(pin)) {
      pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      console.warn(`[auth] Keine gültige ${role.toUpperCase()}_PIN gesetzt – generiert: ${pin}`);
    }
    setPin(role, pin);
  }
  if (!getSetting('session_secret')) setSetting('session_secret', crypto.randomBytes(32).toString('hex'));
}

// --- Session-Token (HMAC-signiert, stateless) ---------------------------------
const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', getSetting('session_secret')).update(data).digest('base64url');

function issueToken(role) {
  const payload = b64(JSON.stringify({ r: role, exp: Date.now() + config.sessionHours * 3600e3, v: getSetting(`${role}_pin_hash`).slice(0, 8) }));
  return `${payload}.${sign(payload)}`;
}

function readToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (data.exp < Date.now()) return null;
    // PIN-Wechsel invalidiert bestehende Sessions dieser Rolle
    if (data.v !== (getSetting(`${data.r}_pin_hash`) || '').slice(0, 8)) return null;
    return data.r;
  } catch { return null; }
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((c) => c.trim().split('=')).filter(([k, v]) => k && v)
    .map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}

function cookieOptions(req) {
  const secure = config.cookieSecure === 'true' || (config.cookieSecure === 'auto' && req.secure);
  return `Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

// --- Brute-Force-Schutz -------------------------------------------------------
const attempts = new Map(); // ip -> { fails, until }
function loginBlockedFor(ip) {
  const a = attempts.get(ip);
  return a && a.until > Date.now() ? Math.ceil((a.until - Date.now()) / 1000) : 0;
}
function registerFail(ip) {
  const a = attempts.get(ip) || { fails: 0, until: 0 };
  a.fails += 1;
  if (a.fails >= 5) a.until = Date.now() + Math.min(300, 15 * 2 ** (a.fails - 5)) * 1000;
  attempts.set(ip, a);
}

// --- Middleware ---------------------------------------------------------------
function attachRole(req, _res, next) {
  req.role = readToken(parseCookies(req.headers.cookie)[COOKIE]);
  next();
}

const allowed = (role, need) => role === 'admin' || (need === 'stand' && role === 'stand');

function requireApi(need) {
  return (req, res, next) => (allowed(req.role, need) ? next() : res.status(401).json({ error: 'Nicht angemeldet oder keine Berechtigung' }));
}

function requirePage(need) {
  return (req, res, next) => {
    if (allowed(req.role, need)) return next();
    res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}${req.role ? '&denied=1' : ''}`);
  };
}

// Schreibende Requests nur same-origin (zusätzlich zu SameSite=Strict)
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-Origin verweigert' });
  next();
}

function login(req, res) {
  const ip = req.ip;
  const wait = loginBlockedFor(ip);
  if (wait) return res.status(429).json({ error: `Zu viele Fehlversuche. Bitte ${wait} s warten.` });
  const pin = String(req.body?.pin || '');
  const role = ['admin', 'stand'].find((r) => verifyPin(pin, getSetting(`${r}_pin_hash`)));
  if (!role) {
    registerFail(ip);
    return res.status(401).json({ error: 'Falsche PIN' });
  }
  attempts.delete(ip);
  res.setHeader('Set-Cookie', `${COOKIE}=${issueToken(role)}; ${cookieOptions(req)}; Max-Age=${config.sessionHours * 3600}`);
  res.json({ role });
}

// Vier-Augen-Check / Notfall-Tausch am Stand: Admin-PIN prüfen (mit Sperre bei Fehlversuchen)
function checkAdminPin(req, pin) {
  const wait = loginBlockedFor(req.ip);
  if (wait) { const e = new Error(`Zu viele Fehlversuche. Bitte ${wait} s warten.`); e.status = 429; throw e; }
  if (!verifyPin(String(pin || ''), getSetting('admin_pin_hash'))) {
    registerFail(req.ip);
    const e = new Error('Falsche Admin-PIN'); e.status = 403; throw e; // 403, nicht 401: Stand bleibt angemeldet
  }
  attempts.delete(req.ip);
}

function logout(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieOptions(req)}; Max-Age=0`);
  res.json({ ok: true });
}

module.exports = { ensurePins, setPin, isValidPin, attachRole, requireApi, requirePage, sameOrigin, login, logout, checkAdminPin };
