'use strict';
// Update-Knopf: vergleicht die installierte Version mit GitHub und legt auf Wunsch
// eine Auftragsdatei ab. systemd (tombola-update.path) startet daraufhin das
// Update-Skript als root. Die App selbst bekommt dadurch keine Root-Rechte.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const config = require('./config');

const REPO = process.env.UPDATE_REPO || '';
const BRANCH = process.env.UPDATE_BRANCH || 'main';
const REQUEST = path.join(config.dataDir, 'update.request');
const STATUS = path.join(config.dataDir, 'update.status');
const LOG = path.join(config.dataDir, 'update.log');
// Nur aktiv, wenn install.sh die systemd-Units eingerichtet hat
const PATH_UNIT = '/etc/systemd/system/tombola-update.path';

const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };

function currentVersion() {
  const v = read(path.join(config.root, 'VERSION'));
  if (v) { const [sha, date] = v.split(' '); return { sha, date }; }
  try { // Entwicklung: direkt aus dem Git-Checkout
    const [sha, date] = execFileSync('git', ['-C', config.root, 'log', '-1', '--format=%H %cI'], { encoding: 'utf8' }).trim().split(' ');
    return { sha, date };
  } catch { return { sha: null, date: null }; }
}

let cache = { at: 0, data: null };
async function latestVersion() {
  if (!REPO) return null;
  if (Date.now() - cache.at < 5 * 60e3 && cache.data) return cache.data;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(BRANCH)}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'schul-tombola-updater' },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const c = await r.json();
    cache = { at: Date.now(), data: { sha: c.sha, date: c.commit.committer.date, message: c.commit.message.split('\n')[0] } };
  } catch (e) {
    cache = { at: Date.now() - 4 * 60e3, data: { error: e.message } }; // nach 1 Min. erneut versuchen
  }
  return cache.data;
}

async function info() {
  const [state = 'idle', at = null] = read(STATUS).split(' ');
  const current = currentVersion();
  const latest = await latestVersion();
  return {
    supported: fs.existsSync(PATH_UNIT),
    repo: REPO, branch: BRANCH,
    current, latest,
    available: Boolean(latest?.sha && current.sha && latest.sha !== current.sha),
    pending: fs.existsSync(REQUEST),
    state: read(STATUS) ? state : 'idle', stateAt: at,
    log: read(LOG).split('\n').slice(-25).join('\n'),
  };
}

function request() {
  if (!fs.existsSync(PATH_UNIT)) {
    const e = new Error('Update-Knopf ist auf diesem Server nicht eingerichtet. Einmal deploy/install.sh ausführen.');
    e.status = 409; throw e;
  }
  if (read(STATUS).startsWith('running')) { const e = new Error('Update läuft bereits'); e.status = 409; throw e; }
  fs.writeFileSync(REQUEST, new Date().toISOString());
  cache.at = 0;
}

module.exports = { info, request, currentVersion };
