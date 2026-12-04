const fs = require('fs');
const path = require('path');
const { DEFAULT_RULES } = require('./rules');

class Store {
  constructor(file) {
    this.file = file;
    const DEFAULT_PREFS = { tracker: true, trackerPos: 'mid-right', multi: {} };
    this.data = { version: 1, settings: { ...DEFAULT_RULES }, prefs: { ...DEFAULT_PREFS }, runs: [], currentRunId: null };
    try {
      if (fs.existsSync(file)) {
        const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.data = { ...this.data, ...loaded, settings: { ...DEFAULT_RULES, ...(loaded.settings || {}) }, prefs: { ...DEFAULT_PREFS, ...(loaded.prefs || {}) } };
      }
    } catch (e) {
      // Sauvegarde corrompue : on la garde de côté au lieu de l'écraser.
      try { fs.copyFileSync(file, file + '.corrupt-' + Date.now()); } catch {}
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = Store;
