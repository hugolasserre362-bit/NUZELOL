const { app, BrowserWindow, ipcMain, shell, Menu, dialog, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const Store = require('./src/store');
const rules = require('./src/rules');
const dd = require('./src/ddragon');
const Watcher = require('./src/watcher');
const Multi = require('./src/multi');

const TRACKER_W = 320, TRACKER_H = 440;
let win, tracker, store, champs = null, watcher, trackerDemoUntil = 0;
const multi = new Multi();

const dataDir = () => process.env.NUZLOL_DATA || app.getPath('userData');
const currentRun = () => store.data.runs.find(r => r.id === store.data.currentRunId) || null;
const champName = id => (champs && champs.byId[id] ? champs.byId[id].name : id);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const prefs = () => store.data.prefs;
const account = () => (watcher && watcher.status.account) || null;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

function snapshot() {
  const acc = account();
  return { data: store.data, conn: watcher ? watcher.status : {}, multi: { ...multi.snapshot(), me: acc ? acc.puuid : null } };
}
function push() {
  if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
  updateTracker();
  multi.publish(playerRow());
}
function commit() { store.save(); push(); }

async function makeEntry(champId, origin, build) {
  const c = champs.byId[champId];
  if (!c) throw new Error('Champion inconnu : ' + champId);
  const e = rules.newEntry(c, { num: 0, name: 'default' }, build || dd.pickBuild(c), origin);
  e.title = c.title;
  try { e.lore = dd.loreLine((await dd.getDetail(champs.version, champId)).lore); } catch { e.lore = ''; }
  return e;
}

/* ---------- Modification d'une run (locale ou coop partagée) ---------- */
function applyCoop(coop, select) {
  if (!coop) return;
  let local = store.data.runs.find(r => r.id === coop.id);
  if (!local) {
    local = { ...coop };
    store.data.runs.unshift(local);
    select = true;
  } else {
    const rank = local.rank;
    for (const k of Object.keys(local)) delete local[k];
    Object.assign(local, coop, { rank: rank || coop.rank });
  }
  if (select) {
    store.data.currentRunId = local.id;
    if (watcher && watcher.status.rank) rules.updateRank(local, watcher.status.rank);
  }
  commit();
}

// fn doit être synchrone : en coop elle peut être rejouée si un ami a écrit en même temps.
async function mutateRun(fn) {
  const run = currentRun();
  if (!run) throw new Error('Aucune run sélectionnée');
  if (run.coop) {
    if (!multi.group || multi.group.code !== run.coop) throw new Error('Rejoins le groupe coop pour modifier cette run.');
    let result;
    const coop = await multi.mutateCoop(c => {
      if (!c || c.id !== run.id) throw new Error('Cette run coop n\'existe plus.');
      result = fn(c);
      return c;
    });
    applyCoop(coop);
    return result;
  }
  const result = fn(run);
  commit();
  return result;
}

async function handleGame(game) {
  const run = currentRun();
  if (!run || !['active', 'paused'].includes(run.status)) return;
  const acc = account();
  game.player = acc ? acc.gameName : null;
  let needBackup = false;
  await mutateRun(r => { if (['active', 'paused'].includes(r.status)) needBackup = !!rules.processGame(r, game, champName).needBackup; });
  if (needBackup) {
    const alive = new Set(Object.values(currentRun().roster).map(e => e.champ));
    const e = await makeEntry(pick(champs.list.filter(x => !alive.has(x.id))).id, 'backup');
    await mutateRun(r => { rules.addToRoster(r, e); rules.log(r, 'info', `Pick de secours : ${e.name} rejoint l'équipe.`); });
  }
  if (win && !win.isFocused()) win.flashFrame(true);
}

/* ---------- Multijoueur ---------- */
function groupRun() {
  const g = multi.group;
  if (!g) return null;
  if (g.mode === 'coop') return g.coop ? store.data.runs.find(r => r.id === g.coop.id) || null : null;
  if (g.mode === 'race') return g.race ? store.data.runs.find(r => r.race && r.race.id === g.race.id) || null : null;
  const r = currentRun();
  return r && !r.coop && !r.race ? r : (store.data.runs.find(r => !r.coop && !r.race && ['active', 'paused'].includes(r.status)) || r);
}

function playerRow() {
  const acc = account();
  if (!acc || !acc.puuid || !multi.group) return null;
  const run = groupRun();
  const rk = watcher.status.rank ? { ...watcher.status.rank, alt: rules.altitude(watcher.status.rank) } : null;
  const lg = watcher.status.liveGame;
  return {
    puuid: acc.puuid, name: acc.gameName, icon: acc.profileIconId == null ? null : acc.profileIconId,
    data: {
      tag: acc.tagLine, region: acc.region, rank: rk, phase: watcher.status.phase || null,
      live: lg ? { champion: lg.champion, scores: lg.scores, kills: lg.kills } : null,
      run: run ? {
        id: run.id, number: run.number, status: run.status, stats: run.stats, streak: run.streak,
        team: run.team.map(u => ({ champ: run.roster[u].champ, level: run.roster[u].level })),
        pc: run.pc.length, dead: run.memorial.length, raceId: run.race ? run.race.id : null,
        startAlt: run.rank.start ? run.rank.start.alt || 0 : null, peakAlt: run.rank.peak ? run.rank.peak.alt || 0 : null
      } : null
    }
  };
}

function savePrefsMulti(patch) {
  store.data.prefs.multi = { ...(store.data.prefs.multi || {}), ...patch };
  store.save();
}

const INVITE = 'NUZ1-';
function makeInvite() {
  if (!multi.cfg || !multi.group) return '';
  return INVITE + Buffer.from(JSON.stringify({ u: multi.cfg.url, k: multi.cfg.key, g: multi.group.code })).toString('base64url');
}

multi.on('change', () => { if (store) push(); });
multi.on('group', g => {
  if (g && g.mode === 'coop' && g.coop) {
    const exists = store.data.runs.some(r => r.id === g.coop.id);
    applyCoop(g.coop, !exists);
  }
});

/* ---------- Overlay en jeu ---------- */
function createTracker() {
  tracker = new BrowserWindow({
    width: TRACKER_W, height: TRACKER_H, transparent: true, frame: false, resizable: false, movable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true, hasShadow: false, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  tracker.setAlwaysOnTop(true, 'screen-saver');
  tracker.setIgnoreMouseEvents(true);
  tracker.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  tracker.loadFile(path.join(__dirname, 'renderer', 'tracker.html'));
}

function positionTracker() {
  if (!tracker) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const pos = prefs().trackerPos || 'mid-right';
  const x = pos.endsWith('right') ? wa.x + wa.width - TRACKER_W - 12 : wa.x + 12;
  const y = pos.startsWith('top') ? wa.y + 110 : wa.y + Math.round((wa.height - TRACKER_H) / 2);
  tracker.setBounds({ x, y, width: TRACKER_W, height: TRACKER_H });
}

function trackerData() {
  const demo = Date.now() < trackerDemoUntil;
  const lg = watcher && watcher.status.liveGame;
  if (!lg && !demo) return null;
  const run = currentRun();
  const g = lg || {
    champion: run && run.team[0] ? run.roster[run.team[0]].champ : 'Ahri',
    scores: { kills: 4, deaths: 1, assists: 6, creepScore: 142 }, level: 11, duration: 1180,
    kills: { Lux: 2, Zed: 1, Garen: 1 }
  };
  const live = run && ['active', 'paused'].includes(run.status);
  const kills = Object.entries(g.kills || {}).map(([id, n]) => ({
    champ: id, name: champName(id), n,
    owned: live ? !!rules.aliveByChamp(run, id) : false,
    chance: live ? rules.captureChance(run, n) : null
  })).sort((a, b) => b.n - a.n);
  return {
    version: champs && champs.version, champion: g.champion, name: champName(g.champion),
    scores: g.scores || null, level: g.level || null, duration: g.duration || 0, kills,
    runActive: !!live, paused: !!(run && run.status === 'paused'),
    inTeam: !!(live && run.team.some(u => run.roster[u].champ === g.champion)),
    mode: run ? run.rules.captureMode : 'one', demo: !lg
  };
}

function updateTracker() {
  if (!tracker || tracker.isDestroyed()) return;
  const d = prefs().tracker ? trackerData() : null;
  if (d) {
    tracker.webContents.send('tracker', d);
    if (!tracker.isVisible()) { positionTracker(); tracker.showInactive(); }
  } else if (tracker.isVisible()) tracker.hide();
}

/* ---------- Actions de l'interface ---------- */
const actions = {
  async prepareRun() {
    if (!champs) throw new Error('Données champions non chargées (connexion internet ?)');
    const starters = await Promise.all(dd.pickStarters(champs).map(c => makeEntry(c.id, 'starter')));
    const run = rules.createRun(store.data, account(), starters);
    store.data.currentRunId = run.id;
    if (watcher.status.rank) rules.updateRank(run, watcher.status.rank);
    commit();
  },
  chooseStarter({ index }) { return mutateRun(r => rules.chooseStarter(r, index)); },
  togglePause() {
    return mutateRun(run => {
      if (run.status === 'active') { run.status = 'paused'; run.pausedAt = Date.now(); rules.log(run, 'pause', 'Run mise en pause.'); }
      else if (run.status === 'paused') { run.pauseTotal += Date.now() - run.pausedAt; run.status = 'active'; run.pausedAt = null; rules.log(run, 'pause', 'Run reprise.'); }
    });
  },
  async capture({ champ }) {
    const entry = await makeEntry(champ, 'capture');
    const res = await mutateRun(r => rules.attemptCapture(r, champ, entry, Math.random(), champName));
    return { ...res, entry };
  },
  skipCapture() { return mutateRun(r => rules.skipCapture(r)); },
  move({ uid: u, to }) { return mutateRun(r => rules.move(r, u, to)); },
  release({ uid: u }) { return mutateRun(r => rules.release(r, u)); },
  endRun() { return mutateRun(run => { run.status = 'over'; run.endedAt = Date.now(); rules.log(run, 'over', 'Run abandonnée.'); }); },
  selectRun({ id }) { store.data.currentRunId = id; commit(); },
  deleteRun({ id }) {
    store.data.runs = store.data.runs.filter(r => r.id !== id);
    if (store.data.currentRunId === id) store.data.currentRunId = store.data.runs[0] ? store.data.runs[0].id : null;
    commit();
  },
  async saveSettings({ settings, applyToCurrent }) {
    store.data.settings = { ...rules.DEFAULT_RULES, ...settings };
    const run = currentRun();
    if (applyToCurrent && run && ['active', 'paused', 'choosing'].includes(run.status)) {
      await mutateRun(r => { r.rules = { ...store.data.settings }; rules.log(r, 'info', 'Règles de la run modifiées.'); });
    } else commit();
  },
  resetSettings() { store.data.settings = { ...rules.DEFAULT_RULES }; commit(); },
  savePrefs({ prefs: p }) {
    store.data.prefs = { ...store.data.prefs, ...p };
    positionTracker();
    commit();
  },
  testTracker() {
    trackerDemoUntil = Date.now() + 10000;
    updateTracker();
    setTimeout(updateTracker, 10200);
  },
  async manualGame({ champion, result, kills }) {
    const killMap = {};
    for (const raw of String(kills || '').split(',').map(s => s.trim()).filter(Boolean)) {
      const id = dd.resolve(champs, null, raw);
      if (!id) throw new Error('Champion introuvable : ' + raw);
      killMap[id] = (killMap[id] || 0) + 1;
    }
    await handleGame({ gameId: 'manual-' + Date.now(), champion, result, kills: killMap, queueType: null, gameMode: null, duration: 0, manual: true, source: 'manual' });
  },
  async champLore({ champ }) {
    if (!champs || !champs.byId[champ]) return '';
    const d = await dd.getDetail(champs.version, champ);
    return dd.loreLine(d.lore);
  },
  openData() { shell.openPath(dataDir()); },
  copy({ text }) { clipboard.writeText(String(text || '')); },

  /* --- multijoueur --- */
  multiSql() { return Multi.SQL; },
  async multiSetup({ url, key }) {
    if (!/^https:\/\/.+/.test(String(url || '').trim())) throw new Error("L'URL du projet doit commencer par https://");
    multi.configure({ url, key });
    try { await multi.test(); }
    catch (e) { multi.configure(null); throw e; }
    savePrefsMulti({ url: multi.cfg.url, key: multi.cfg.key, group: null });
    push();
  },
  multiReset() { multi.configure(null); store.data.prefs.multi = {}; commit(); },
  async multiCreate({ name, mode }) {
    const acc = account();
    if (!acc) throw new Error('Lance League of Legends pour identifier ton compte.');
    if (!['ladder', 'race', 'coop'].includes(mode)) throw new Error('Mode inconnu');
    const g = await multi.createGroup({ name: String(name || '').trim() || `Groupe de ${acc.gameName}`, mode, owner: acc.puuid });
    await multi.join(g.code);
    savePrefsMulti({ group: g.code });
    push();
  },
  async multiJoin({ code }) {
    if (!account()) throw new Error('Lance League of Legends pour identifier ton compte.');
    code = String(code || '').trim();
    if (code.startsWith(INVITE)) {
      let inv;
      try { inv = JSON.parse(Buffer.from(code.slice(INVITE.length), 'base64url').toString('utf8')); }
      catch { throw new Error("Code d'invitation invalide"); }
      multi.configure({ url: inv.u, key: inv.k });
      await multi.test();
      savePrefsMulti({ url: multi.cfg.url, key: multi.cfg.key });
      code = inv.g;
    }
    if (!multi.sb) throw new Error("Configure Supabase ou colle un code d'invitation complet.");
    await multi.join(code);
    savePrefsMulti({ group: multi.group.code });
    push();
  },
  async multiLeave() {
    const acc = account();
    const g = multi.group;
    try { await multi.removeMe(acc && acc.puuid); } catch {}
    multi.leave();
    if (g && g.mode === 'coop') for (const r of store.data.runs) if (r.coop === g.code && r.status !== 'over') r.status = 'archived';
    savePrefsMulti({ group: null });
    commit();
  },
  multiInvite() { return makeInvite(); },
  async startRace() {
    if (!champs) throw new Error('Données champions non chargées');
    const acc = account();
    const starters = dd.pickStarters(champs).map(c => ({ champ: c.id, build: dd.pickBuild(c) }));
    await multi.updateGroup({ race: { id: uid(), startedAt: Date.now(), rules: { ...store.data.settings }, starters, by: acc ? acc.gameName : '?' } });
  },
  async joinRace() {
    const race = multi.group && multi.group.race;
    if (!race) throw new Error('Aucune course en cours');
    if (store.data.runs.some(r => r.race && r.race.id === race.id)) throw new Error('Tu participes déjà à cette course');
    const entries = await Promise.all(race.starters.map(s => makeEntry(s.champ, 'starter', s.build)));
    const run = rules.createRun(store.data, account(), entries);
    run.rules = { ...rules.DEFAULT_RULES, ...race.rules };
    run.race = { id: race.id, group: multi.group.code, startedAt: race.startedAt };
    store.data.currentRunId = run.id;
    if (watcher.status.rank) rules.updateRank(run, watcher.status.rank);
    rules.log(run, 'info', `Course lancée par ${race.by} : mêmes règles et mêmes starters pour tout le groupe.`);
    commit();
  },
  async startCoop() {
    if (!champs) throw new Error('Données champions non chargées');
    const code = multi.group && multi.group.code;
    if (!code || multi.group.mode !== 'coop') throw new Error("Ce groupe n'est pas en mode coop");
    const entries = await Promise.all(dd.pickStarters(champs).map(c => makeEntry(c.id, 'starter')));
    const coop = await multi.mutateCoop(c => {
      if (c && ['active', 'paused', 'choosing'].includes(c.status)) throw new Error('Une run coop est déjà en cours');
      const tmp = { settings: store.data.settings, runs: [] };
      const run = rules.createRun(tmp, null, entries);
      run.number = c ? (c.number || 0) + 1 : 1;
      run.coop = code;
      rules.log(run, 'info', `Run coop lancée par ${account() ? account().gameName : '?'}.`);
      return run;
    });
    applyCoop(coop, true);
  },
  selectCoop() {
    const g = multi.group;
    const r = g && g.coop && store.data.runs.find(x => x.id === g.coop.id);
    if (r) { store.data.currentRunId = r.id; commit(); }
  }
};

/* Reprend les données de l'ancienne version (LoLocke) au premier lancement. */
function migrateOldData(dir) {
  const target = path.join(dir, 'nuzlol-data.json');
  if (fs.existsSync(target)) return;
  const old = path.join(app.getPath('appData'), 'LoLocke');
  try {
    if (fs.existsSync(path.join(old, 'lolocke-data.json'))) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(old, 'lolocke-data.json'), target);
    }
  } catch (e) { console.error('Migration impossible', e); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 1100, minHeight: 720,
    backgroundColor: '#010a13', title: 'NuzLoL', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => { if (tracker && !tracker.isDestroyed()) tracker.destroy(); });

  // Outils de test (captures d'écran automatiques)
  if (process.env.NUZLOL_DEBUG) win.webContents.on('console-message', (...a) => console.log('[renderer]', JSON.stringify(a.slice(1))));
  if (process.env.NUZLOL_SHOT) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      if (process.env.NUZLOL_JS) {
        await win.webContents.executeJavaScript(process.env.NUZLOL_JS);
        await new Promise(r => setTimeout(r, 2500));
      }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.NUZLOL_SHOT, img.toPNG());
      if (process.env.NUZLOL_SHOT_TRACKER) {
        trackerDemoUntil = Date.now() + 60000; updateTracker();
        await new Promise(r => setTimeout(r, 2500));
        fs.writeFileSync(process.env.NUZLOL_SHOT_TRACKER, (await tracker.webContents.capturePage()).toPNG());
      }
      app.quit();
    }, Number(process.env.NUZLOL_SHOT_DELAY || 4000)));
  }
}

app.whenReady().then(async () => {
  const dir = dataDir();
  if (!process.env.NUZLOL_DATA) migrateOldData(dir);
  store = new Store(path.join(dir, 'nuzlol-data.json'));

  ipcMain.handle('getState', () => snapshot());
  ipcMain.handle('getChampions', () => champs && { version: champs.version, list: champs.list.map(c => ({ id: c.id, key: c.key, name: c.name, title: c.title, tags: c.tags })) });
  ipcMain.handle('action', async (_e, name, payload) => {
    if (!actions[name]) throw new Error('Action inconnue');
    return actions[name](payload || {});
  });

  createWindow();
  createTracker();

  try { champs = await dd.loadChampions(path.join(dir, 'cache')); }
  catch (e) { console.error('Data Dragon indisponible', e); }
  if (win) win.webContents.send('champions');

  watcher = new Watcher(
    (raw, display) => (champs ? dd.resolve(champs, raw, display) : null),
    key => (champs ? champs.byKey[key] : null)
  );
  watcher.on('status', () => {
    const run = currentRun();
    const acc = account();
    if (run && acc && run.status !== 'archived' && !run.coop) {
      if (!run.account) { run.account = { ...acc }; store.save(); }
      else if (run.account.puuid === acc.puuid && run.account.profileIconId !== acc.profileIconId) { run.account.profileIconId = acc.profileIconId; store.save(); }
    }
    push();
  });
  watcher.on('rank', rank => {
    const run = currentRun();
    if (run && ['active', 'paused'].includes(run.status) && rules.updateRank(run, rank)) commit();
  });
  watcher.on('gameEnd', g => handleGame(g).catch(e => console.error(e)));
  watcher.start();

  // Reconnexion au groupe multijoueur
  const m = prefs().multi || {};
  if (m.url && m.key) {
    multi.configure({ url: m.url, key: m.key });
    if (m.group) multi.join(m.group).catch(e => { multi.error = e.message; push(); });
  }
  setInterval(() => { const row = playerRow(); if (row) multi.publish({ ...row, heartbeat: true }); }, 60000);
  push();
});

app.on('window-all-closed', () => app.quit());
