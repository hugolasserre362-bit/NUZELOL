// Moteur de règles Nuzlocke : fonctions pures qui modifient l'objet "run".

const DEFAULT_RULES = {
  teamSize: 6,            // places dans l'équipe
  neglectAfter: 6,        // games sans être joué -> négligé
  abandonAfter: 10,       // games sans être joué -> abandonne l'équipe
  obedienceLimit: 5,      // games d'affilée avant de ne plus obéir (doit se reposer 1 game)
  captureBase: 40,        // % de base pour capturer
  capturePerExtraKill: 15,// % en plus par kill supplémentaire sur le même champion
  captureMax: 90,         // plafond %
  captureMode: 'one',     // 'one' = une seule tentative par victoire, 'all' = une par champion tué
  streakBonus: false,     // bonus de série de victoires sur la capture
  streakBonusPerWin: 5,
  backupPick: false,      // champion de secours aléatoire si équipe + PC vides
  queues: 'ranked_solo',  // 'ranked_solo' | 'ranked' | 'all'
  minGameMinutes: 5       // en dessous : remake, ignoré
};

const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const TIER_FR = { IRON: 'Fer', BRONZE: 'Bronze', SILVER: 'Argent', GOLD: 'Or', PLATINUM: 'Platine', EMERALD: 'Émeraude', DIAMOND: 'Diamant', MASTER: 'Maître', GRANDMASTER: 'Grand Maître', CHALLENGER: 'Challenger' };
const DIVS = { IV: 0, III: 1, II: 2, I: 3 };

function altitude(rank) {
  if (!rank || !rank.tier || !TIERS.includes(rank.tier)) return 0;
  const t = TIERS.indexOf(rank.tier);
  if (t >= 7) return 7 * 400 + (rank.lp || 0);
  return t * 400 + (DIVS[rank.division] || 0) * 100 + Math.min(100, rank.lp || 0);
}

function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }

function log(run, type, text) {
  run.journal.unshift({ date: Date.now(), type, text });
  if (run.journal.length > 1000) run.journal.length = 1000;
}

function newEntry(champ, skin, build, origin) {
  return {
    uid: uid(),
    champ: champ.id,
    name: champ.name,
    skinNum: skin ? skin.num : 0,
    skinName: skin && skin.name && skin.name !== 'default' ? skin.name : champ.name,
    build,
    origin,              // 'starter' | 'capture' | 'backup'
    level: 1,
    status: 'new',       // 'team' | 'pc' | 'dead' | 'abandoned' | 'released'
    obedience: 0,
    idle: 0,
    games: 0, wins: 0, losses: 0,
    capturedAt: Date.now(),
    endedAt: null, endCause: null
  };
}

function createRun(data, account, starters) {
  for (const r of data.runs) {
    if (r.coop) continue; // la run coop appartient au groupe
    if (r.status === 'active' || r.status === 'paused' || r.status === 'choosing') {
      r.status = 'archived';
      r.archivedAt = Date.now();
    }
  }
  const number = data.runs.reduce((m, r) => Math.max(m, r.number), 0) + 1;
  const run = {
    id: uid(), number, createdAt: Date.now(),
    account: account ? { puuid: account.puuid, gameName: account.gameName, tagLine: account.tagLine, region: account.region, profileIconId: account.profileIconId } : null,
    status: 'choosing', pausedAt: null, pauseTotal: 0,
    rules: { ...data.settings },
    starters,
    roster: {}, team: [], pc: [], memorial: [],
    stats: { wins: 0, losses: 0, captures: 0, failedCaptures: 0, ignored: 0 },
    streak: 0,
    pendingCapture: null,
    games: [], journal: [],
    rank: { start: null, current: null, peak: null, history: [] }
  };
  data.runs.unshift(run);
  return run;
}

function chooseStarter(run, index) {
  if (run.status !== 'choosing') throw new Error('Starter déjà choisi');
  const e = run.starters[index];
  if (!e) throw new Error('Starter invalide');
  addToRoster(run, e);
  run.status = 'active';
  run.startedAt = Date.now();
  log(run, 'start', `L'aventure commence avec ${e.name} (${e.build}).`);
}

function addToRoster(run, e) {
  run.roster[e.uid] = e;
  if (run.team.length < run.rules.teamSize) { e.status = 'team'; run.team.push(e.uid); }
  else { e.status = 'pc'; run.pc.push(e.uid); }
}

function aliveByChamp(run, champId) {
  return Object.values(run.roster).find(e => e.champ === champId && (e.status === 'team' || e.status === 'pc'));
}

function queueAllowed(mode, queueType, gameMode) {
  if (gameMode && gameMode !== 'CLASSIC') return mode === 'all' && gameMode !== 'PRACTICETOOL' && gameMode !== 'TUTORIAL';
  if (mode === 'all') return true;
  if (!queueType) return false;
  if (mode === 'ranked_solo') return queueType === 'RANKED_SOLO_5x5';
  if (mode === 'ranked') return queueType === 'RANKED_SOLO_5x5' || queueType === 'RANKED_FLEX_SR';
  return false;
}

function captureChance(run, kills) {
  const r = run.rules;
  let c = r.captureBase + Math.max(0, kills - 1) * r.capturePerExtraKill;
  if (r.streakBonus && run.streak > 1) c += (run.streak - 1) * r.streakBonusPerWin;
  return Math.max(1, Math.min(r.captureMax, Math.round(c)));
}

function retire(run, e, status, cause) {
  run.team = run.team.filter(u => u !== e.uid);
  run.pc = run.pc.filter(u => u !== e.uid);
  e.status = status;
  e.endedAt = Date.now();
  e.endCause = cause;
  run.memorial.unshift(e.uid);
}

/**
 * Traite une game terminée.
 * game = { gameId, champion, result: 'win'|'loss'|null, kills: {champId: n}, queueType, gameMode, duration, puuid, remake, source }
 * Retourne { record, needBackup }
 */
function processGame(run, game, champName) {
  const name = id => champName(id) || id;
  if (game.gameId && run.games.some(g => g.gameId === game.gameId)) return { record: null };

  const rec = { ...game, date: Date.now(), counted: false, notes: [], captures: [] };
  run.games.unshift(rec);
  const r = run.rules;
  const who = run.coop && game.player ? `[${game.player}] ` : '';
  const ignore = (note, text) => { rec.notes.push(note); run.stats.ignored++; log(run, 'ignored', text); return { record: rec }; };

  // Capture précédente jamais tentée : perdue
  if (run.pendingCapture) {
    log(run, 'capture-fail', 'Capture non tentée avant la game suivante : occasion perdue.');
    run.pendingCapture = null;
  }

  if (run.status === 'paused') return ignore('Run en pause', `Game ignorée (run en pause) – ${name(game.champion)}.`);
  if (run.status !== 'active') return ignore('Run inactive', 'Game ignorée (run inactive).');
  if (!run.coop && run.account && run.account.puuid && game.puuid && game.puuid !== run.account.puuid)
    return ignore('Autre compte', 'Game ignorée : jouée sur un autre compte.');
  if (!run.coop && !run.account && game.account) run.account = game.account;
  if (!game.result) return ignore('Résultat inconnu', 'Game ignorée : résultat introuvable.');
  if (game.remake || (game.duration && game.duration < r.minGameMinutes * 60))
    return ignore('Remake', 'Game ignorée : remake / partie trop courte.');
  if (!game.manual && !queueAllowed(r.queues, game.queueType, game.gameMode))
    return ignore('File non comptée', `Game ignorée : file non comptée (${game.queueType || game.gameMode || 'inconnue'}).`);

  const e = run.team.map(u => run.roster[u]).find(x => x.champ === game.champion);
  if (!e) {
    rec.notes.push('Champion hors équipe');
    run.stats.ignored++;
    log(run, 'warn', `${who}⚠ ${name(game.champion)} a été joué alors qu'il n'est pas dans l'équipe : game non comptée.`);
    return { record: rec };
  }

  rec.counted = true;
  rec.entryUid = e.uid;
  if (e.obedience >= r.obedienceLimit) {
    rec.notes.push('Désobéissance');
    log(run, 'warn', `⚠ ${e.name} n'obéissait plus (${r.obedienceLimit} games d'affilée) : infraction.`);
  }

  for (const u of run.team) {
    const t = run.roster[u];
    if (u === e.uid) { t.obedience++; t.idle = 0; t.games++; }
    else { t.obedience = 0; t.idle++; }
  }

  if (game.result === 'win') {
    run.stats.wins++;
    run.streak = Math.max(0, run.streak) + 1;
    e.wins++;
    e.level = Math.min(18, e.level + 1);
    log(run, 'win', `${who}Victoire avec ${e.name} ! ${e.name} passe niveau ${e.level}.`);

    const cands = Object.entries(game.kills || {})
      .filter(([id, n]) => n > 0 && id !== game.champion && !aliveByChamp(run, id))
      .map(([id, n]) => ({ champ: id, kills: n, chance: captureChance(run, n), done: false, success: null }));
    if (cands.length) {
      run.pendingCapture = { gameId: game.gameId, date: Date.now(), mode: r.captureMode, candidates: cands, by: game.player || null };
      log(run, 'capture-round', `Round de capture : ${cands.map(c => name(c.champ)).join(', ')}.`);
    } else {
      log(run, 'info', 'Aucun champion capturable cette game.');
    }
  } else {
    run.stats.losses++;
    run.streak = 0;
    e.losses++;
    retire(run, e, 'dead', `Défaite (game ${run.stats.wins + run.stats.losses})`);
    log(run, 'death', `${who}💀 Défaite : ${e.name} tombe au combat et rejoint le mémorial.`);
  }

  // Négligence / abandon
  for (const u of [...run.team]) {
    const t = run.roster[u];
    if (t.idle >= r.abandonAfter) {
      retire(run, t, 'abandoned', `Négligé ${t.idle} games`);
      log(run, 'abandon', `${t.name} a abandonné l'équipe après ${t.idle} games sans être joué.`);
    } else if (t.idle === r.neglectAfter) {
      log(run, 'warn', `${t.name} se sent négligé (${t.idle} games sans jouer). Abandon à ${r.abandonAfter}.`);
    }
  }

  return { record: rec, needBackup: checkWipe(run) };
}

function checkWipe(run) {
  if (run.team.length > 0 || run.status !== 'active') return false;
  if (run.pc.length > 0) {
    log(run, 'warn', 'Équipe vide ! Récupère un champion depuis le PC.');
    return false;
  }
  if (run.rules.backupPick) return true;
  run.status = 'over';
  run.endedAt = Date.now();
  log(run, 'over', '☠ Plus aucun champion en vie : la run est terminée.');
  return false;
}

function attemptCapture(run, champId, entry, roll, champName) {
  const pc = run.pendingCapture;
  if (!pc) throw new Error('Aucune capture en attente');
  const c = pc.candidates.find(x => x.champ === champId && !x.done);
  if (!c) throw new Error('Candidat invalide');
  const success = roll * 100 < c.chance;
  c.done = true;
  c.success = success;
  const rec = run.games.find(g => g.gameId === pc.gameId);
  if (rec) rec.captures.push({ champ: champId, chance: c.chance, success });
  const nm = champName(champId) || champId;
  if (success) {
    run.stats.captures++;
    addToRoster(run, entry);
    log(run, 'capture', `✨ ${nm} capturé (${c.chance}%) ! ${entry.status === 'team' ? "Rejoint l'équipe" : 'Équipe pleine : envoyé au PC'}.`);
  } else {
    run.stats.failedCaptures++;
    log(run, 'capture-fail', `${nm} s'est échappé… (${c.chance}%)`);
  }
  if (pc.mode === 'one' || pc.candidates.every(x => x.done)) run.pendingCapture = null;
  return { success, chance: c.chance, status: success ? entry.status : null };
}

function skipCapture(run) {
  if (run.pendingCapture) log(run, 'info', 'Capture passée.');
  run.pendingCapture = null;
}

function move(run, entryUid, to) {
  const e = run.roster[entryUid];
  if (!e || (e.status !== 'team' && e.status !== 'pc')) throw new Error('Champion indisponible');
  if (to === e.status) return;
  if (to === 'team') {
    if (run.team.length >= run.rules.teamSize) throw new Error('Équipe pleine');
    run.pc = run.pc.filter(u => u !== e.uid);
    run.team.push(e.uid);
    e.status = 'team'; e.idle = 0; e.obedience = 0;
    log(run, 'info', `${e.name} rejoint l'équipe.`);
  } else if (to === 'pc') {
    run.team = run.team.filter(u => u !== e.uid);
    run.pc.push(e.uid);
    e.status = 'pc';
    log(run, 'info', `${e.name} est envoyé au PC.`);
  }
}

function release(run, entryUid) {
  const e = run.roster[entryUid];
  if (!e || (e.status !== 'team' && e.status !== 'pc')) throw new Error('Champion indisponible');
  retire(run, e, 'released', 'Relâché');
  log(run, 'info', `${e.name} a été relâché.`);
}

function updateRank(run, rank) {
  if (!rank) return false;
  const cur = { tier: rank.tier || 'UNRANKED', division: rank.division || '', lp: rank.lp || 0, provisional: !!rank.provisional, provRemaining: rank.provRemaining || 0, provTotal: rank.provTotal || 0 };
  const prev = run.rank.current;
  const same = prev && prev.tier === cur.tier && prev.division === cur.division && prev.lp === cur.lp && prev.provRemaining === cur.provRemaining;
  if (same) return false;
  cur.alt = altitude(cur);
  run.rank.current = cur;
  if (!run.rank.start) run.rank.start = cur;
  if (!run.rank.peak || cur.alt > run.rank.peak.alt) run.rank.peak = cur;
  run.rank.history.push({ date: Date.now(), ...cur });
  if (prev && TIERS.includes(cur.tier) && prev.tier !== cur.tier) {
    const up = TIERS.indexOf(cur.tier) > TIERS.indexOf(prev.tier);
    log(run, up ? 'rank-up' : 'rank-down', up ? `🏔 Nouveau palier atteint : ${TIER_FR[cur.tier]} !` : `Redescente en ${TIER_FR[cur.tier]}.`);
  }
  return true;
}

module.exports = {
  DEFAULT_RULES, TIERS, TIER_FR, altitude, newEntry, createRun, chooseStarter, addToRoster,
  processGame, attemptCapture, skipCapture, move, release, updateRank, captureChance, log, aliveByChamp
};
