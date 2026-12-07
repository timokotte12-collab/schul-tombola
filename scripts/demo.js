'use strict';
// Demo-Version starten: eigener Datenordner, Beispieldaten, feste Demo-PINs.
//   npm run demo            -> http://localhost:3001
//   npm run demo -- --reset -> Demo-Daten neu erzeugen
const fs = require('node:fs');
const path = require('node:path');

const dir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'demo-data'));
if (process.argv.includes('--reset')) fs.rmSync(dir, { recursive: true, force: true });

process.env.DATA_DIR = dir;
process.env.DEMO = '1';
process.env.PORT ||= '3001';
process.env.HOST ||= '0.0.0.0';
process.env.ADMIN_PIN ||= '246810';
process.env.STAND_PIN ||= '1357';

require('../server/index.js');
