'use strict';
const path = require('node:path');

const root = path.join(__dirname, '..');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));

module.exports = {
  root,
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  uploadDir: path.join(dataDir, 'uploads'),
  // Nur für die allererste Initialisierung; danach liegen die PIN-Hashes in der DB.
  initialAdminPin: process.env.ADMIN_PIN || '',
  initialStandPin: process.env.STAND_PIN || '',
  // 'auto' = Secure-Cookie nur bei HTTPS (auch hinter Proxy via X-Forwarded-Proto)
  cookieSecure: process.env.COOKIE_SECURE || 'auto',
  trustProxy: process.env.TRUST_PROXY || 'loopback',
  // Demo-Modus: Beispieldaten beim ersten Start, PINs werden auf der Login-Seite angezeigt
  demo: process.env.DEMO === '1',
  sessionHours: Number(process.env.SESSION_HOURS) || 16,
};
