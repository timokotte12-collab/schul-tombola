'use strict';
// Kommandozeile:  node server/cli.js set-pin admin 482913
//                 node server/cli.js set-pin stand 1357
const { setPin } = require('./auth');

const [cmd, role, pin] = process.argv.slice(2);
if (cmd === 'set-pin' && role && pin) {
  try {
    setPin(role, pin);
    console.log(`PIN für "${role}" gesetzt. Bestehende Sitzungen dieser Rolle sind abgemeldet.`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
} else {
  console.log('Verwendung: node server/cli.js set-pin <admin|stand> <PIN (4–12 Ziffern)>');
  process.exit(1);
}
