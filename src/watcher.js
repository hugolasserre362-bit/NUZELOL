// Surveille le client League of Legends (LCU) et la partie en cours (Live Client Data API).
// Lecture seule : aucune action n'est envoyée au jeu.
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const EventEmitter = require('events');

// Les deux API locales de Riot utilisent un certificat auto-signé sur 127.0.0.1.
const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

function get(port, p, token, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Basic ' + Buffer.from('riot:' + token).toString('base64');
    const req = https.request({ host: '127.0.0.1', port, path: p, method: 'GET', agent, timeout, headers }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => (d += c));
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode }));
        try { resolve(d ? JSON.parse(d) : null); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').split('#')[0].trim().toLowerCase();

function readLockfile(file) {
  try {
    const [, , port, password] = fs.readFileSync(file, 'utf8').split(':');
    if (port && password) return { port: Number(port), token: password };
  } catch {}
  return null;
}

function processCmdline() {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine"],
      { windowsHide: true, timeout: 8000 }, (err, out) => resolve(err ? '' : String(out || '')));
  });
}

class Watcher extends EventEmitter {
  constructor(resolveChamp, champByKey) {
    super();
    this.resolveChamp = resolveChamp;
    this.champByKey = champByKey;
    this.lcu = null;
    this.lastDiscover = 0;
    this.lastAccount = 0;
    this.lastRank = 0;
    this.game = null;
    this.liveMiss = 0;
    this.finalizing = false;
    this.status = { lcu: false, live: false, phase: null, account: null, champSelect: null, liveGame: null, rank: null };
    this._last = '';
  }

  start() { this.loop(); }

  async loop() {
    try { await this.tickLcu(); } catch {}
    try { await this.tickLive(); } catch {}
    const s = JSON.stringify(this.status);
    if (s !== this._last) { this._last = s; this.emit('status', this.status); }
    setTimeout(() => this.loop(), 2000);
  }

  async discover() {
    this.lastDiscover = Date.now();
    const defaults = ['C:\\Riot Games\\League of Legends\\lockfile', 'D:\\Riot Games\\League of Legends\\lockfile'];
    for (const f of defaults) {
      const l = readLockfile(f);
      if (l && await this.test(l)) return (this.lcu = l);
    }
    const cmd = await processCmdline();
    const port = /--app-port=(\d+)/.exec(cmd);
    const tok = /--remoting-auth-token=([\w-]+)/.exec(cmd);
    if (port && tok) {
      const l = { port: Number(port[1]), token: tok[1] };
      if (await this.test(l)) return (this.lcu = l);
    }
    const dir = /--install-directory=([^"]+?)(?:"|\s--)/.exec(cmd);
    if (dir) {
      const l = readLockfile(path.join(dir[1].trim(), 'lockfile'));
      if (l && await this.test(l)) return (this.lcu = l);
    }
    return null;
  }

  async test(l) {
    try { await get(l.port, '/lol-gameflow/v1/gameflow-phase', l.token, 1500); return true; } catch { return false; }
  }

  lcuGet(p, timeout) { return get(this.lcu.port, p, this.lcu.token, timeout); }

  async tickLcu() {
    if (!this.lcu) {
      this.status.lcu = false;
      if (Date.now() - this.lastDiscover < 8000) return;
      if (!(await this.discover())) return;
    }
    let phase;
    try { phase = await this.lcuGet('/lol-gameflow/v1/gameflow-phase'); }
    catch { this.lcu = null; this.status.lcu = false; this.status.phase = null; return; }
    const prevPhase = this.status.phase;
    this.status.lcu = true;
    this.status.phase = phase;

    if (!this.status.account || Date.now() - this.lastAccount > 60000) {
      this.lastAccount = Date.now();
      try {
        const s = await this.lcuGet('/lol-summoner/v1/current-summoner');
        let region = '';
        try { const rl = await this.lcuGet('/riotclient/region-locale'); region = rl.webRegion || rl.region || ''; } catch {}
        this.status.account = { puuid: s.puuid, gameName: s.gameName || s.displayName, tagLine: s.tagLine || '', region: String(region).toUpperCase(), profileIconId: s.profileIconId, summonerLevel: s.summonerLevel };
      } catch {}
    }

    const endish = ['None', 'Lobby', 'EndOfGame'];
    if (Date.now() - this.lastRank > 60000 || (prevPhase !== phase && endish.includes(phase))) {
      this.lastRank = Date.now();
      try {
        const st = await this.lcuGet('/lol-ranked/v1/current-ranked-stats');
        const q = st && st.queueMap && st.queueMap.RANKED_SOLO_5x5;
        if (q) {
          const rank = {
            tier: q.tier && q.tier !== 'NONE' ? q.tier : 'UNRANKED', division: q.division && q.division !== 'NA' ? q.division : '',
            lp: q.leaguePoints || 0, provisional: !!q.isProvisional,
            provRemaining: q.provisionalGamesRemaining || 0, provTotal: q.provisionalGameThreshold || 0
          };
          this.status.rank = rank;
          this.emit('rank', rank);
        }
      } catch {}
    }

    if (phase === 'ChampSelect') {
      try {
        const s = await this.lcuGet('/lol-champ-select/v1/session');
        const me = (s.myTeam || []).find(p => p.cellId === s.localPlayerCellId);
        const key = me ? (me.championId || me.championPickIntent) : 0;
        const c = key ? this.champByKey(String(key)) : null;
        this.status.champSelect = { champion: c ? c.id : null, locked: !!(me && me.championId) };
      } catch { this.status.champSelect = null; }
    } else this.status.champSelect = null;

    if (phase === 'InProgress' && this.game && !this.game.queueType) {
      try {
        const s = await this.lcuGet('/lol-gameflow/v1/session');
        this.game.queueType = s.gameData && s.gameData.queue && s.gameData.queue.type;
        this.game.gameId = this.game.gameId || (s.gameData && s.gameData.gameId);
      } catch {}
    }
  }

  async tickLive() {
    if (this.finalizing) return;
    let data;
    try { data = await get(2999, '/liveclientdata/allgamedata', null, 1500); } catch { data = null; }
    if (data && data.allPlayers && data.activePlayer) {
      this.liveMiss = 0;
      this.status.live = true;
      if (!this.game) this.game = { start: Date.now(), kills: {}, result: null };
      const g = this.game;
      const meName = data.activePlayer.riotId || data.activePlayer.summonerName;
      const matches = (p, n) => [p.riotId, p.riotIdGameName, p.summonerName].some(x => x && norm(x) === norm(n));
      const me = data.allPlayers.find(p => matches(p, meName));
      if (!me) return;
      g.champion = this.resolveChamp(me.rawChampionName, me.championName) || g.champion;
      g.gameMode = data.gameData && data.gameData.gameMode;
      g.duration = Math.round((data.gameData && data.gameData.gameTime) || 0);
      const kills = {};
      for (const ev of (data.events && data.events.Events) || []) {
        if (ev.EventName === 'ChampionKill' && norm(ev.KillerName) === norm(meName)) {
          const v = data.allPlayers.find(p => matches(p, ev.VictimName));
          if (v && v.team !== me.team) {
            const id = this.resolveChamp(v.rawChampionName, v.championName);
            if (id) kills[id] = (kills[id] || 0) + 1;
          }
        }
        if (ev.EventName === 'GameEnd') g.result = /win/i.test(ev.Result) ? 'win' : 'loss';
      }
      g.kills = kills;
      const sc = me.scores || {};
      this.status.liveGame = {
        champion: g.champion, kills, duration: g.duration, gameMode: g.gameMode, level: me.level || null,
        scores: { kills: sc.kills || 0, deaths: sc.deaths || 0, assists: sc.assists || 0, creepScore: sc.creepScore || 0 }
      };
    } else {
      this.status.live = false;
      if (this.game && ++this.liveMiss >= 3) this.finalize();
    }
  }

  async finalize() {
    this.finalizing = true;
    const g = this.game;
    try {
      const tries = g.result ? 3 : 20;
      for (let i = 0; i < tries && this.lcu; i++) {
        try {
          const eog = await this.lcuGet('/lol-end-of-game/v1/eog-stats-block');
          if (eog && eog.gameId && (!g.gameId || eog.gameId === g.gameId)) {
            const mine = (eog.teams || []).find(t => t.isPlayerTeam);
            if (mine && !g.result) g.result = mine.isWinningTeam ? 'win' : 'loss';
            if (eog.gameLength) g.duration = eog.gameLength;
            g.queueType = g.queueType || eog.queueType;
            g.gameId = g.gameId || eog.gameId;
            if (eog.gameEndedInEarlySurrender) g.remake = true;
            break;
          }
        } catch {}
        await sleep(3000);
      }
      if (g.champion) {
        this.emit('gameEnd', {
          gameId: g.gameId || 'local-' + g.start, champion: g.champion, result: g.result, kills: g.kills,
          queueType: g.queueType || null, gameMode: g.gameMode || null, duration: g.duration, remake: !!g.remake,
          puuid: this.status.account && this.status.account.puuid, account: this.status.account, source: 'auto'
        });
      }
    } finally {
      this.game = null;
      this.liveMiss = 0;
      this.status.liveGame = null;
      this.finalizing = false;
    }
  }
}

module.exports = Watcher;
