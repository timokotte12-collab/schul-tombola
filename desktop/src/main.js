'use strict';
// Tombola as a Windows app: locked-down windows on the tombola server's origin.
// Beamer opens as its own full-screen window, on the second screen if there is one.
const { app, BrowserWindow, Menu, shell, ipcMain, session, dialog, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SERVER = 'https://tombola.kotte-truenas.de';
const configFile = () => path.join(app.getPath('userData'), 'config.json');
const LOCAL_PAGES = path.join(__dirname, 'pages');
const DEV_ICON = path.join(__dirname, '..', 'build', 'icon.ico');

app.setAppUserModelId('de.kotte-webhus.tombola');
// Beamer music and win sounds must play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (!app.requestSingleInstanceLock()) app.quit();

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch { return {}; }
}
function writeConfig(patch) {
  const next = { ...readConfig(), ...patch };
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(next, null, 2));
  return next;
}

/** Only http(s) origins; plain http only for LAN/localhost addresses. */
function normalizeServer(input) {
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(input) ? input : `https://${input}`); } catch { return null; }
  if (url.protocol === 'http:') {
    const h = url.hostname;
    const lan = h === 'localhost' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith('.local') || h.endsWith('.lan');
    if (!lan) return null;
  } else if (url.protocol !== 'https:') return null;
  return url.origin;
}

const serverOrigin = () => normalizeServer(readConfig().server || DEFAULT_SERVER) || DEFAULT_SERVER;
const isOwnOrigin = (url) => { try { return new URL(url).origin === serverOrigin(); } catch { return false; } };
const isLocalPage = (url) => url.startsWith('file:');

let win = null;
let beamer = null;

function openExternal(url) {
  try {
    const { protocol } = new URL(url);
    if (['https:', 'http:', 'mailto:', 'tel:'].includes(protocol)) shell.openExternal(url);
  } catch { /* ignore malformed links */ }
}

function baseWebPreferences(withPreload) {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webviewTag: false,
    spellcheck: true,
    backgroundThrottling: false, // live updates and music keep running in background windows
    ...(withPreload ? { preload: path.join(__dirname, 'preload.js') } : {}),
  };
}

function harden(contents) {
  const guard = (event, url) => {
    if (isOwnOrigin(url) || isLocalPage(url)) return;
    event.preventDefault();
    openExternal(url);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(({ url }) => {
    if (isOwnOrigin(url)) {
      if (new URL(url).pathname === '/display') { openBeamer(); return { action: 'deny' }; }
      // PDFs, print views, QR sign: a plain app window
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: baseWebPreferences(false) } };
    }
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

function go(pathname = readConfig().lastPath || '/') {
  if (!win || win.isDestroyed()) return;
  win.loadURL(serverOrigin() + pathname).catch(() => { /* did-fail-load shows the offline page */ });
}

function showOffline(reason) {
  win.loadFile(path.join(LOCAL_PAGES, 'offline.html'), { query: { server: serverOrigin(), reason: reason || '' } });
}

function restoreBounds() {
  const { bounds, maximized } = readConfig();
  return { bounds: bounds && bounds.width >= 600 && bounds.height >= 400 ? bounds : { width: 1280, height: 820 }, maximized };
}

function createWindow() {
  const { bounds, maximized } = restoreBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 360,
    minHeight: 500,
    title: 'Tombola',
    backgroundColor: '#1F3B31',
    autoHideMenuBar: true,
    show: false,
    ...(fs.existsSync(DEV_ICON) ? { icon: DEV_ICON } : {}),
    webPreferences: baseWebPreferences(true),
  });
  if (maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  win.on('close', () => {
    if (win.isMinimized()) return;
    writeConfig({ maximized: win.isMaximized(), ...(win.isMaximized() || win.isFullScreen() ? {} : { bounds: win.getBounds() }) });
  });
  // Remember the last area (Admin, Ausgabe, Verkauf …) for the next start
  win.webContents.on('did-navigate', (_e, url) => {
    if (!isOwnOrigin(url)) return;
    const p = new URL(url).pathname;
    if (['/admin', '/stand', '/verkauf', '/losraum', '/status', '/forum'].includes(p)) writeConfig({ lastPath: p });
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    if (isOwnOrigin(url)) showOffline(desc);
  });
  win.webContents.on('render-process-gone', () => showOffline('Absturz der Seite'));
  win.on('closed', () => { win = null; if (beamer && !beamer.isDestroyed()) beamer.close(); });
  go();
}

/** Beamer: full screen on the external display (projector) if connected, else a normal window. */
function openBeamer() {
  if (beamer && !beamer.isDestroyed()) { beamer.focus(); return; }
  const primary = screen.getPrimaryDisplay();
  const external = screen.getAllDisplays().find((d) => d.id !== primary.id);
  const target = external || primary;
  beamer = new BrowserWindow({
    x: target.bounds.x + 40, y: target.bounds.y + 40, width: 1280, height: 720,
    title: 'Tombola · Beamer',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    fullscreen: Boolean(external),
    ...(fs.existsSync(DEV_ICON) ? { icon: DEV_ICON } : {}),
    webPreferences: baseWebPreferences(false),
  });
  beamer.setMenuBarVisibility(false);
  beamer.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { beamer.setFullScreen(!beamer.isFullScreen()); event.preventDefault(); }
    if (input.key === 'Escape' && beamer.isFullScreen()) { beamer.setFullScreen(false); event.preventDefault(); }
  });
  beamer.webContents.on('did-fail-load', (_e, code, _d, _u, main) => {
    if (main && code !== -3) setTimeout(() => beamer && !beamer.isDestroyed() && beamer.loadURL(`${serverOrigin()}/display`), 5000);
  });
  beamer.webContents.on('render-process-gone', () => beamer.loadURL(`${serverOrigin()}/display`));
  beamer.on('closed', () => { beamer = null; });
  beamer.loadURL(`${serverOrigin()}/display`).catch(() => {});
}

// IPC only from the app's own local pages
const fromLocalPage = (event) => isLocalPage(event.senderFrame?.url || '');
ipcMain.handle('tombola:retry', (event) => { if (fromLocalPage(event)) go(); });
ipcMain.handle('tombola:set-server', (event, input) => {
  if (!fromLocalPage(event)) return { ok: false };
  const origin = normalizeServer(String(input || '').trim());
  if (!origin) return { ok: false, error: 'Bitte eine https-Adresse eingeben (http nur im Schul-/Heimnetz).' };
  writeConfig({ server: origin, lastPath: '/' });
  go('/');
  return { ok: true };
});

function buildMenu() {
  const area = (label, p, accelerator) => ({ label, accelerator, click: () => go(p) });
  const template = [
    {
      label: 'Tombola',
      submenu: [
        area('Admin', '/admin', 'Ctrl+1'),
        area('Ausgabe (Stand)', '/stand', 'Ctrl+2'),
        area('Los-Verkauf', '/verkauf', 'Ctrl+3'),
        area('Losraum', '/losraum', 'Ctrl+4'),
        area('Server-Status', '/status', 'Ctrl+5'),
        area('Hauptpreise in der Turnhalle', '/forum', 'Ctrl+6'),
        { type: 'separator' },
        { label: 'Beamer öffnen', accelerator: 'Ctrl+B', click: openBeamer },
        { type: 'separator' },
        { label: 'Server-Adresse …', click: () => showOffline('settings') },
        { role: 'quit', label: 'Beenden' },
      ],
    },
    { label: 'Bearbeiten', submenu: [{ role: 'undo', label: 'Rückgängig' }, { role: 'redo', label: 'Wiederholen' }, { type: 'separator' }, { role: 'cut', label: 'Ausschneiden' }, { role: 'copy', label: 'Kopieren' }, { role: 'paste', label: 'Einfügen' }, { role: 'selectAll', label: 'Alles auswählen' }] },
    {
      label: 'Ansicht',
      submenu: [
        { role: 'reload', label: 'Neu laden' },
        { label: 'Neu laden', accelerator: 'F5', visible: false, click: (_m, w) => w?.webContents.reload() },
        { label: 'Zurück', accelerator: 'Alt+Left', click: (_m, w) => w?.webContents.navigationHistory.canGoBack() && w.webContents.navigationHistory.goBack() },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Originalgröße' },
        { role: 'zoomIn', label: 'Vergrößern' },
        { role: 'zoomOut', label: 'Verkleinern' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Vollbild' },
        { role: 'toggleDevTools', label: 'Entwicklertools' },
      ],
    },
    {
      label: 'Hilfe',
      submenu: [{
        label: 'Über Tombola',
        click: () => dialog.showMessageBox(win, { type: 'info', title: 'Tombola', message: `Tombola ${app.getVersion()}`, detail: `Server: ${serverOrigin()}\nStrg+1–5 wechselt die Bereiche, Strg+B öffnet den Beamer, F11 Vollbild.` }),
      }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.on('web-contents-created', (_e, contents) => harden(contents));

app.whenReady().then(() => {
  const ses = session.defaultSession;
  ses.setUserAgent(`${ses.getUserAgent()} TombolaDesktop/${app.getVersion()}`);
  // Tombola uses: screen wake lock (stand tablets), full screen (beamer), clipboard. Nothing else.
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen', 'screen-wake-lock', 'wake-lock']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  buildMenu();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
