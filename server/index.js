'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const config = require('./config');
const { db, getSetting, setSetting, log } = require('./db');
const auth = require('./auth');
const events = require('./events');
const T = require('./tombola');
const X = require('./export');
const updater = require('./update');
const E = require('./extras');
const team = require('./team');
const music = require('./music');
const monitor = require('./monitor');
const { requestContext } = require('./db');
const QRCode = require('qrcode');

auth.ensurePins();
const demo = require('./demo');
if (config.demo && db.prepare('SELECT COUNT(*) n FROM tickets').get().n === 0) {
  const r = demo.loadDemo();
  console.log(`[demo] Demo-Daten geladen: ${r.prizes} Preise, ${r.tickets} Lose`);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// --- Security-Header ----------------------------------------------------------
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; media-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  next();
});

app.use(express.json({ limit: '200kb' }));
app.use(auth.attachRole);
// Jede Aktion dieses Requests mit der angemeldeten Person protokollieren
app.use((req, _res, next) => requestContext.run({ actor: req.user ? `${req.user.initials} (${req.user.name})` : null }, next));
app.use(auth.sameOrigin);

// --- Statische Dateien ----------------------------------------------------------
const pub = path.join(config.root, 'public');
const views = path.join(config.root, 'views');
// maxAge 0 + ETag: Browser fragt kurz nach (304), Updates sind sofort sichtbar
app.use(express.static(pub, { index: false, maxAge: 0 }));
app.use('/music', express.static(music.dir, { maxAge: '1d' }));
app.use('/uploads', express.static(config.uploadDir, {
  maxAge: '7d',
  setHeaders: (res) => res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'"),
}));

const page = (file) => (req, res) => res.sendFile(path.join(views, file), { headers: { 'Cache-Control': 'no-cache' } });

// --- Seiten ---------------------------------------------------------------------
app.get('/', (req, res) => res.redirect(req.role === 'admin' ? '/admin' : '/stand'));
app.get('/login', page('login.html'));
app.get('/display', page('display.html'));
app.get('/live', page('live.html'));
app.get(['/gluecksrad', '/gl%C3%BCcksrad', '/glücksrad', '/rad'], page('wheel.html'));
app.get('/verkauf', auth.requirePage('stand'), page('verkauf.html'));
// Hinter Cloudflare/Nginx kommt die Anfrage als http an – öffentliches Schema aus dem Proxy-Header
const proto = (req) => (String(req.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https' ? 'https' : req.protocol);
// A4-Schild mit lokal erzeugtem QR-Code auf /live (Server-URL aus dem Request)
app.get('/admin/qr-sign', auth.requirePage('admin'), async (req, res, next) => {
  try {
    const url = `${proto(req)}://${req.get('host')}/live`;
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#16130E', light: '#FFFFFF' } });
    res.type('html').send(X.qrSignHtml(url, svg));
  } catch (e) { next(e); }
});
app.get('/stand', auth.requirePage('stand'), page('stand.html'));
app.get('/losraum', auth.requirePage('stand'), page('losraum.html'));
app.get('/admin', auth.requirePage('admin'), page('admin.html'));
app.get('/slip', auth.requirePage('stand'), (req, res, next) => { try { res.set('Cache-Control', 'no-store').type('html').send(X.slipHtml(req.query.id)); } catch (e) { next(e); } });
app.get('/forum', auth.requirePage('admin'), page('forum.html'));
app.get('/forum/print', auth.requirePage('admin'), (req, res) => res.set('Cache-Control', 'no-store').type('html').send(X.forumListHtml()));
app.get('/status', auth.requirePage('admin'), page('status.html'));
app.get('/admin/report', auth.requirePage('admin'), (req, res) => res.type('html').send(X.reportHtml()));
// Team-Zugänge drucken: ?kind=list (Übersicht) | slips (Ausschneide-Zettel)
app.get('/admin/wins/print', auth.requirePage('admin'), (req, res) => res.set('Cache-Control', 'no-store').type('html').send(X.winListHtml()));
app.get('/admin/team/print', auth.requirePage('admin'), async (req, res, next) => {
  try {
    const url = `${proto(req)}://${req.get('host')}/login`;
    const svg = await QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#16130E', light: '#FFFFFF' } });
    const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
    const people = team.list(true).filter((p) => (ids.length ? ids.includes(p.id) : p.active));
    res.set('Cache-Control', 'no-store').type('html').send(X.teamPrintHtml(req.query.kind === 'slips' ? 'slips' : 'list', people, url, svg));
  } catch (e) { next(e); }
});

// --- Hilfen -----------------------------------------------------------------------
const wrap = (fn) => (req, res, next) => { try { const r = fn(req, res); if (r !== undefined) res.json(r); } catch (e) { next(e); } };
const id = (req) => Number(req.params.id);

const removeUploads = (files) => files.filter(Boolean).forEach((f) => {
  fs.unlink(path.join(config.uploadDir, path.basename(f)), () => {});
});

const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + IMAGE_TYPES[file.mimetype]),
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 2, fields: 20 },
  fileFilter: (req, file, cb) => cb(IMAGE_TYPES[file.mimetype] ? null : new T.AppError('Nur JPG, PNG, WebP oder GIF erlaubt'), Boolean(IMAGE_TYPES[file.mimetype])),
}).fields([{ name: 'image', maxCount: 1 }, { name: 'sponsor_logo', maxCount: 1 }]);

const uploaded = (req) => ({
  image: req.files?.image?.[0]?.filename,
  sponsor_logo: req.files?.sponsor_logo?.[0]?.filename,
});

// ============================================================================
// Öffentliche API
// ============================================================================
app.post('/api/login', auth.login);
app.post('/api/logout', auth.logout);
app.get('/api/me', (req, res) => res.json({ role: req.role || null, user: req.user || null }));
// Demo-Modus: PINs offen anzeigen (nur wenn DEMO=1 gesetzt ist!)
app.get('/api/demo', (req, res) => res.json(config.demo
  ? { demo: true, standPin: config.initialStandPin, adminPin: config.initialAdminPin } : { demo: false }));
app.get('/api/display', wrap(() => T.displayState()));
app.get('/api/music', wrap(() => music.snapshot()));

app.get('/api/events', (req, res) => {
  const channel = req.query.channel === 'staff' ? 'staff' : 'public';
  if (channel === 'staff' && !req.role) return res.status(401).end();
  events.subscribe(req, res, channel);
});

// ============================================================================
// Stand-API (Stand + Admin)
// ============================================================================
const stand = express.Router();
stand.use(auth.requireApi('stand'));

const standSettings = () => ({
  eventName: getSetting('event_name'),
  consolationEnabled: getSetting('consolation_enabled') === '1',
  consolationThreshold: Number(getSetting('consolation_threshold', 5)),
});
stand.get('/settings', wrap(standSettings));
stand.get('/colors', wrap(() => T.listColors()));
stand.get('/stats', wrap(() => T.stats()));
stand.get('/pickups', wrap(() => T.pendingPickups().map(T.mask)));
stand.get('/cash', wrap((req) => E.cashState(req.query.device)));
stand.put('/cash', wrap((req) => E.saveCash(req.body)));
stand.get('/overview', wrap(() => { const s = E.salesSummary(); return { sales: { sales: s.sales, tickets: s.tickets, amount_cents: s.amount_cents }, spins: E.wheelStats().spins }; }));
// Kasse 1–5 (am iPad gewählt, kommt als Header mit)
const station = (req) => { const n = Number(req.get('X-Station')); return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null; };
// Admin-PIN-Prüfung am Stand (Vier-Augen-Check, Notfall-Tausch)
const adminPin = (req) => { try { auth.checkAdminPin(req, req.body?.pin); } catch (e) { throw new T.AppError(e.message, e.status); } };

stand.get('/rush', wrap(() => T.rushState()));
// Geräte-Heartbeat
stand.post('/heartbeat', wrap((req) => E.heartbeat(req.body, req.get('user-agent'))));
// Glücksrad
stand.get('/wheel', wrap(() => E.wheelConfig()));
stand.post('/wheel/spin', wrap((req) => { const r = E.spin(station(req), req.body?.deviceName); T.changed(); return r; }));
// Verkaufs-Kasse
stand.get('/sales/config', wrap((req) => ({ packages: E.getPackages(), mine: E.deviceTotal(req.query.device) })));
stand.post('/sales', wrap((req) => { const s = E.createSale(req.body); return { sale: s, mine: E.deviceTotal(req.body.deviceId) }; }));
stand.post('/sales/:id/void', wrap((req) => { E.voidSale(id(req), req.body?.deviceId, req.role); return { ok: true, mine: E.deviceTotal(req.body?.deviceId) }; }));
stand.post('/redeem', wrap((req) => { const r = T.redeem(req.body, req.role, station(req)); return r.ticket ? { ...r, ticket: T.mask(r.ticket) } : r; }));
stand.put('/tickets/:id/winner', wrap((req) => T.mask(T.setWinner(id(req), req.body, req.role, station(req)))));
stand.post('/tickets/:id/issue', wrap((req) => T.issue(id(req), req.role, station(req))));
stand.post('/tickets/:id/approve', wrap((req) => { adminPin(req); return T.mask(T.approve(id(req), req.role, station(req))); }));
stand.post('/tickets/:id/swap-options', wrap((req) => { adminPin(req); return T.swapOptions(id(req), !!req.body.all); }));
stand.post('/tickets/:id/swap', wrap((req) => { adminPin(req); return T.swapPrize(id(req), req.body.newPrizeId, station(req)); }));
stand.post('/tickets/:id/undo', wrap((req) => {
  if (req.role !== 'admin') {
    const t = T.getTicket(id(req));
    if (t?.redeemed_at && Date.now() - new Date(t.redeemed_at) > 10 * 60e3) {
      throw new T.AppError('Rücknahme nach 10 Minuten nur noch im Admin-Bereich möglich', 403);
    }
  }
  return T.mask(T.undo(id(req), req.role, station(req)));
}));
app.use('/api', stand);

// ============================================================================
// Admin-API
// ============================================================================
const admin = express.Router();
admin.use(auth.requireApi('admin'));

// Farben
admin.post('/colors', wrap((req) => ({ id: T.createColor(req.body) })));
admin.put('/colors/:id', wrap((req) => { T.updateColor(id(req), req.body); T.changed(); return { ok: true }; }));
admin.delete('/colors/:id', wrap((req) => { T.deleteColor(id(req)); T.changed(); return { ok: true }; }));

// Kategorien
admin.get('/categories', wrap(() => T.listCategories()));
admin.post('/categories', wrap((req) => ({ id: T.saveCategory(null, req.body) })));
admin.put('/categories/:id', wrap((req) => { T.saveCategory(id(req), req.body); return { ok: true }; }));
admin.delete('/categories/:id', wrap((req) => { T.deleteCategory(id(req)); return { ok: true }; }));

// Preise (multipart wegen Bild-Upload)
admin.get('/prizes', wrap(() => T.listPrizes()));
admin.post('/prizes', upload, (req, res, next) => {
  try { res.json({ id: T.createPrize(req.body, uploaded(req)) }); } catch (e) { removeUploads(Object.values(uploaded(req))); next(e); }
});
admin.put('/prizes/:id', upload, (req, res, next) => {
  try { removeUploads(T.updatePrize(id(req), req.body, uploaded(req))); res.json({ ok: true }); } catch (e) { removeUploads(Object.values(uploaded(req))); next(e); }
});
admin.delete('/prizes/:id', wrap((req) => { removeUploads(T.deletePrize(id(req))); return { ok: true }; }));
admin.post('/prizes/:id/found', wrap((req) => { T.markFound(id(req)); return { ok: true }; }));
admin.get('/audit', wrap(() => T.auditLog()));

// Geräte-Monitor
admin.get('/devices', wrap(() => E.listDevices()));
admin.delete('/devices/:id', wrap((req) => { E.forgetDevice(req.params.id); return { ok: true }; }));
// Verkauf
// Team-Konten
admin.get('/team', wrap(() => ({ people: team.list(), teamOnly: getSetting('team_only') === '1', activity: team.activity() })));
admin.post('/team', wrap((req) => ({ created: team.createMany(req.body.text) })));
admin.put('/team/settings', wrap((req) => { setSetting('team_only', req.body.teamOnly ? '1' : '0'); return { ok: true }; }));
admin.put('/team/:id', wrap((req) => team.update(id(req), req.body)));
admin.post('/team/:id/pin', wrap((req) => team.resetPin(id(req), req.body?.pin)));
admin.delete('/team/:id', wrap((req) => { team.remove(id(req)); return { ok: true }; }));
admin.get('/sales', wrap(() => ({ ...E.salesSummary(), packages: E.getPackages() })));
admin.get('/sales/overview', wrap((req) => E.salesOverview({ limit: req.query.limit, device: String(req.query.device || '') })));
admin.put('/sales/packages', wrap((req) => E.setPackages(req.body.packages)));
admin.post('/sales/:id/void', wrap((req) => E.voidSale(id(req), null, 'admin')));
// Glücksrad
admin.get('/wheel', wrap(() => ({ ...E.wheelConfig(), segments: E.listSegments(true), stats: E.wheelStats() })));
admin.put('/wheel/settings', wrap((req) => { E.setBlanksPerSpin(req.body.blanksPerSpin); return { ok: true }; }));
admin.post('/wheel/segments', wrap((req) => ({ id: E.saveSegment(null, req.body) })));
admin.put('/wheel/segments/:id', wrap((req) => { E.saveSegment(id(req), req.body); return { ok: true }; }));
admin.delete('/wheel/segments/:id', wrap((req) => { E.deleteSegment(id(req)); return { ok: true }; }));
// Soundboard -> Beamer
const SOUNDS = ['drumroll', 'fanfare', 'gong', 'trombone'];
admin.post('/sound', wrap((req) => {
  if (!SOUNDS.includes(req.body?.name)) throw new T.AppError('Unbekannter Sound');
  events.send('sound', { name: req.body.name, at: Date.now() }, 'public');
  return { ok: true, listeners: events.count() };
}));

// Endspurt-Modus
admin.get('/rush', wrap(() => T.rushState()));
admin.put('/rush', wrap((req) => T.setRush(req.body)));
admin.get('/beamer', wrap(() => T.beamerState()));
admin.put('/beamer', wrap((req) => T.setBeamer(req.body)));
admin.post('/announce', wrap((req) => T.announce(req.body)));
admin.post('/beamer/promo', wrap((req) => T.beamerPromoNow(req.body?.page)));

// Lose
admin.get('/tickets', wrap((req) => T.searchTickets(req.query)));
admin.post('/tickets/bulk', wrap((req) => { const r = T.bulkGenerate(req.body); T.changed(); return r; }));
admin.post('/tickets/delete-range', wrap((req) => { const r = T.deleteTicketRange(req.body); T.changed(); return r; }));

// Zuweisung
admin.post('/assign', wrap((req) => { T.assignFixed(req.body); return { ok: true }; }));
admin.post('/tickets/:id/unassign', wrap((req) => { T.unassign(id(req)); return { ok: true }; }));
admin.post('/random/preview', wrap((req) => { const { _pool, _units, ...p } = T.planRandom(req.body); return p; }));
admin.post('/random/distribute', wrap((req) => T.distributeRandom(req.body)));
admin.post('/random/reset', wrap(() => T.resetRandom()));

// Einstellungen
admin.get('/settings', wrap(() => ({
  event_name: getSetting('event_name'),
  consolation_enabled: getSetting('consolation_enabled') === '1',
  consolation_threshold: Number(getSetting('consolation_threshold', 5)),
})));
admin.put('/settings', wrap((req) => {
  const b = req.body;
  if (b.event_name !== undefined) {
    const n = String(b.event_name).trim().slice(0, 80);
    if (!n) throw new T.AppError('Name der Veranstaltung fehlt');
    setSetting('event_name', n);
  }
  if (b.consolation_enabled !== undefined) setSetting('consolation_enabled', b.consolation_enabled ? '1' : '0');
  if (b.consolation_threshold !== undefined) {
    const n = Number(b.consolation_threshold);
    if (!Number.isInteger(n) || n < 2 || n > 100) throw new T.AppError('Trostpreis-Schwelle: 2 bis 100');
    setSetting('consolation_threshold', n);
  }
  events.send('settings', standSettings(), 'staff');
  T.changed();
  return { ok: true };
}));
admin.put('/pins/:role', wrap((req) => {
  auth.setPin(req.params.role, req.body.pin);
  log('admin_pin_change', { role: 'admin', details: { target: req.params.role } });
  return { ok: true };
}));

// Hauptpreise im Forum
admin.get('/forum', wrap(() => T.forumState()));
admin.put('/forum', wrap((req) => T.setForumMode(Boolean(req.body?.enabled))));
admin.post('/forum/clear-names', wrap(() => T.clearWinners()));
admin.post('/forum/:id/reveal', wrap((req) => T.forumReveal(id(req), req.body)));
admin.post('/forum/:id/hand', wrap((req) => T.forumHand(id(req), req.body?.handed !== false)));

// Update-Knopf
admin.get('/update', async (req, res, next) => { try { res.json(await updater.info()); } catch (e) { next(e); } });
admin.post('/update', wrap(() => {
  try { updater.request(); } catch (e) { throw new T.AppError(e.message, e.status || 400); }
  log('admin_update', { role: 'admin' });
  return { ok: true };
}));

// Export & Backup
admin.get('/export/:kind', (req, res, next) => {
  try {
    const fn = { tickets: X.ticketsCsv, prizes: X.prizesCsv, log: X.logCsv, sales: X.salesCsv }[req.params.kind];
    if (!fn) return res.status(404).end();
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    res.attachment(`tombola-${req.params.kind}-${stamp}.csv`).type('text/csv; charset=utf-8').send(fn());
  } catch (e) { next(e); }
});
admin.get('/cash', wrap(() => E.listCash()));
// Status + Benachrichtigungen
admin.get('/status', wrap(() => monitor.status()));
admin.get('/notify', wrap(() => monitor.publicConfig()));
admin.put('/notify', wrap((req) => { try { return monitor.saveConfig(req.body); } catch (e) { throw new T.AppError(e.message, e.status || 400); } }));
admin.post('/notify/test', async (req, res, next) => { try { res.json(await monitor.notify('test', 'Test von der Tombola-App. Wenn du das liest, klappt es.', { force: true })); } catch (e) { next(e); } });
// Musik für den Beamer
const musicUpload = multer({
  storage: multer.diskStorage({ destination: music.dir, filename: (req, f, cb) => cb(null, music.safeName(Buffer.from(f.originalname, 'latin1').toString('utf8'))) }),
  limits: { fileSize: 60 * 1024 * 1024, files: 20 },
  fileFilter: (req, f, cb) => cb(music.EXT.test(f.originalname) ? null : new T.AppError('Nur Audiodateien (mp3, m4a, ogg, wav …)', 400), true),
}).array('files', 20);
admin.post('/music', musicUpload, wrap(() => music.broadcast()));
admin.post('/music/cmd', wrap((req) => music.command(req.body || {})));
admin.delete('/music/:file', wrap((req) => music.remove(req.params.file)));
admin.get('/backup', async (req, res, next) => {
  const tmp = path.join(config.dataDir, `backup-${Date.now()}.db`);
  try {
    await db.backup(tmp);
    res.download(tmp, `tombola-backup-${new Date().toISOString().slice(0, 10)}.db`, () => fs.unlink(tmp, () => {}));
  } catch (e) { fs.unlink(tmp, () => {}); next(e); }
});

// Backup einspielen: Datei prüfen, als restore-pending.db ablegen, App neu starten.
// Den Tausch macht db.js beim Start (der laufende Prozess hält die DB offen).
const restoreUpload = multer({ dest: config.dataDir, limits: { fileSize: 500 * 1024 * 1024, files: 1 } }).single('file');
admin.post('/restore', restoreUpload, (req, res, next) => {
  const tmp = req.file?.path;
  try {
    adminPin(req);
    if (!tmp) throw new T.AppError('Keine Datei ausgewählt', 400);
    const head = Buffer.alloc(16); const fd = fs.openSync(tmp, 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
    if (head.subarray(0, 15).toString('latin1') !== 'SQLite format 3') throw new T.AppError('Das ist keine Tombola-Backup-Datei (.db)', 400);
    const check = new (require('better-sqlite3'))(tmp, { readonly: true, fileMustExist: true });
    try {
      if (check.pragma('integrity_check', { simple: true }) !== 'ok') throw new T.AppError('Die Backup-Datei ist beschädigt', 400);
      const tables = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
      for (const t of ['colors', 'tickets', 'prizes', 'settings']) if (!tables.has(t)) throw new T.AppError('Die Datei ist kein Tombola-Backup', 400);
    } finally { check.close(); }
    fs.renameSync(tmp, path.join(config.dataDir, 'restore-pending.db'));
    log('admin_restore', { role: 'admin' });
    res.json({ ok: true });
    setTimeout(() => { try { db.pragma('wal_checkpoint(TRUNCATE)'); db.close(); } catch {} process.exit(0); }, 400);
  } catch (e) { if (tmp) fs.unlink(tmp, () => {}); next(e); }
});

// Zurücksetzen (Bestätigungswort Pflicht)
admin.post('/reset', wrap((req) => {
  const { mode, confirm } = req.body;
  if (confirm !== 'ZURÜCKSETZEN') throw new T.AppError('Bitte Bestätigungswort korrekt eingeben');
  if (mode === 'testrun' || mode === 'redemptions') { adminPin(req); E.resetExtras(); return T.resetRedemptions(); }
  if (mode === 'demo') { adminPin(req); return demo.loadDemo(); }
  if (mode === 'all') { removeUploads(T.wipeAll()); return { ok: true }; }
  throw new T.AppError('Unbekannter Modus');
}));

app.use('/api/admin', admin);
app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden' }));

// --- Fehlerbehandlung ----------------------------------------------------------
app.use((err, req, res, _next) => {
  if (err instanceof T.AppError) return res.status(err.status).json({ error: err.message });
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Datei ist zu groß' : 'Upload fehlgeschlagen' });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültige Anfrage' });
  console.error(err);
  monitor.recordError(err, req);
  res.status(500).json({ error: 'Interner Fehler' });
});

const server = app.listen(config.port, config.host, () => {
  console.log(`[tombola] läuft auf http://${config.host}:${config.port}  (Daten: ${config.dataDir})`);
});

const shutdown = () => { server.close(); db.close(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
