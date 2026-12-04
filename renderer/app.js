/* NuzLoL – interface */
const CDN = 'https://ddragon.leagueoflegends.com';
const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const TIER_FR = { IRON: 'Fer', BRONZE: 'Bronze', SILVER: 'Argent', GOLD: 'Or', PLATINUM: 'Platine', EMERALD: 'Émeraude', DIAMOND: 'Diamant', MASTER: 'Maître', GRANDMASTER: 'Grand Maître', CHALLENGER: 'Challenger', UNRANKED: 'Non classé' };
const TIER_COLOR = { IRON: '#7b7378', BRONZE: '#a8683f', SILVER: '#a9b4bd', GOLD: '#d9a944', PLATINUM: '#4fb3a6', EMERALD: '#2fbf71', DIAMOND: '#6f8ff0', MASTER: '#b25fd6' };
const PHASE = {
  None: 'Client ouvert', Lobby: 'Dans le salon', Matchmaking: 'Recherche de partie', ReadyCheck: 'Partie trouvée',
  ChampSelect: 'Sélection des champions', GameStart: 'Chargement', InProgress: 'En jeu', Reconnect: 'Reconnexion',
  WaitingForStats: 'Fin de partie', PreEndOfGame: 'Fin de partie', EndOfGame: 'Fin de partie'
};
const TABS = [['aventure', 'Aventure'], ['equipe', 'Équipe'], ['pc', 'PC'], ['memorial', 'Mémorial'], ['dex', 'LoLdex'], ['journal', 'Journal'], ['runs', 'Runs'], ['multi', 'Multijoueur'], ['parametres', 'Paramètres']];

let S = null;              // état venant du processus principal
let CH = null;             // champions
const ui = { tab: 'aventure', modal: null, starterSel: 0, capSel: null, capAnim: null, pendingRender: false };

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = id => CH ? `${CDN}/cdn/${CH.version}/img/champion/${id}.png` : '';
const loadingArt = (id, n) => `${CDN}/cdn/img/champion/loading/${id}_${n || 0}.jpg`;
const cname = id => (CH && CH.byId[id] ? CH.byId[id].name : id);
const run = () => S && S.data.runs.find(r => r.id === S.data.currentRunId);
const ago = t => {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  return new Date(t).toLocaleDateString('fr-FR');
};
const dur = ms => { const m = Math.floor(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
const av = (id, cls = '') => `<img class="av ${cls}" title="${esc(cname(id))}" src="${icon(id)}">`;
const hpBar = (e, lim) => {
  const left = Math.max(0, lim - e.obedience) / lim;
  return `<div class="hp" title="Obéissance ${e.obedience}/${lim}"><b>OBÉ</b><div class="track"><i class="${left <= .2 ? 'low' : left <= .5 ? 'mid' : ''}" style="width:${left * 100}%"></i></div></div>`;
};
const rankLabel = r => !r || !r.tier || r.tier === 'UNRANKED' ? 'Non classé' : `${TIER_FR[r.tier] || r.tier} ${r.division || ''}`.trim();

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2600);
}
async function act(name, payload) {
  try { return await api.action(name, payload); }
  catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '\w+': (Error: )?/, '')); throw e; }
}

/* ---------------- Rendu ---------------- */
function render() {
  const a = document.activeElement;
  if (a && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName) && a.closest('#app')) { ui.pendingRender = true; return; }
  ui.pendingRender = false;
  const app = document.getElementById('app');
  const scroll = document.querySelector('main') ? document.querySelector('main').scrollTop : 0;
  if (!S) { app.innerHTML = ''; return; }
  const r = run();
  if (r && r.status === 'choosing') app.innerHTML = header(r) + `<main>${starterView(r)}</main>`;
  else app.innerHTML = header(r) + `<main>${view(r)}</main>`;
  const m = document.querySelector('main'); if (m) m.scrollTop = scroll;
  if (r && r.status !== 'choosing' && ui.tab === 'aventure') mountScene(r);
  hydrate(app);
  renderModal();
}
document.addEventListener('focusout', () => setTimeout(() => { if (ui.pendingRender) render(); }, 0));

function header(r) {
  const c = S.conn || {};
  const connTxt = c.lcu ? (c.live ? 'En jeu · synchronisé' : 'Synchronisé') : (c.live ? 'Partie détectée' : 'LoL non détecté');
  const rk = r && r.rank && r.rank.current;
  const statusTxt = r ? { active: 'en cours', paused: 'en pause', over: 'terminée', archived: 'archivée', choosing: 'nouvelle' }[r.status] : '';
  return `<header class="top">
    ${LOGO}
    ${r ? `<button class="runpill" data-tab="runs">${avatarUrl(r) ? `<img class="runav" src="${avatarUrl(r)}">` : ''}${r.status === 'paused' ? '❚❚ ' : ''}Run #${r.number}<small>${statusTxt}</small></button>` : ''}
    <nav class="nav">${TABS.map(([k, l]) => `<button class="${ui.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</nav>
    <div class="spacer"></div>
    ${S.update ? `<button class="update" data-act="installUpdate" ${S.update.installing ? 'disabled' : ''} title="Version actuelle : ${esc(S.appVersion)}">${S.update.installing ? 'Installation…' : `⬆ Mise à jour ${esc(S.update.version)}`}</button>` : ''}
    <div class="conn ${c.lcu || c.live ? 'ok' : ''}">${connTxt}</div>
    ${rk && rk.provisional ? `<div class="placements">Placements · ${rk.provTotal - rk.provRemaining}/${rk.provTotal}</div>` : ''}
  </header>`;
}

function view(r) {
  if (ui.tab === 'runs') return runsView();
  if (ui.tab === 'parametres') return settingsView(r);
  if (ui.tab === 'dex') return dexView(r);
  if (ui.tab === 'multi') return multiView(r);
  if (!r) return `<div class="empty-state"><div class="eyebrow red">Bienvenue</div><h1>Prêt pour l'aventure ?</h1>
      <p>Choisis un starter parmi trois champions, capture ceux que tu élimines, et ne perds pas : une défaite, c'est une mort.</p>
      <button class="btn primary" data-act="newRunModal">Nouvelle run</button></div>`;
  switch (ui.tab) {
    case 'equipe': return teamView(r);
    case 'pc': return pcView(r);
    case 'memorial': return memorialView(r);
    case 'journal': return journalView(r);
    case 'dex': return dexView(r);
    default: return adventureView(r);
  }
}

function banners(r) {
  let h = '';
  if (r.coop) h += `<div class="banner warn"><div class="ico">⚑</div><div><b>Run coop · groupe ${esc(r.coop)}</b><div class="muted">Équipe partagée : chaque game d'un membre du groupe fait avancer ou tomber vos champions.</div></div><div class="spacer"></div><button class="btn sm" data-tab="multi">Groupe</button></div>`;
  if (r.race) h += `<div class="banner warn"><div class="ico">⚑</div><div><b>Course · groupe ${esc(r.race.group)}</b><div class="muted">Mêmes règles et mêmes starters pour tout le groupe.</div></div><div class="spacer"></div><button class="btn sm" data-tab="multi">Classement</button></div>`;
  if (r.status === 'archived') h += `<div class="banner"><div class="ico">🗄</div><div><b>Run #${r.number} archivée</b><div class="muted">Consultation seule. Le bilan reste disponible ici.</div></div><div class="spacer"></div><button class="btn" data-act="newRunModal">Nouvelle run</button></div>`;
  if (r.status === 'over') h += `<div class="banner dead"><div class="ico">☠</div><div><b>Run terminée</b><div class="muted">${r.stats.wins} victoires · ${r.stats.captures} captures · sommet : ${rankLabel(r.rank.peak)}</div></div><div class="spacer"></div><button class="btn primary" data-act="newRunModal">Nouvelle run</button></div>`;
  if (r.status === 'paused') h += `<div class="banner warn"><div class="ico">❚❚</div><div><b>Run en pause · depuis ${dur(Date.now() - r.pausedAt)}</b><div class="muted">Les games jouées pendant la pause ne comptent pas pour la run. Les LP restent suivis.</div></div><div class="spacer"></div><button class="btn primary" data-act="togglePause">Reprendre la run</button></div>`;
  if (r.pendingCapture && !ui.modal) h += `<div class="banner warn"><div class="ico">✦</div><div><b>Round de capture disponible</b><div class="muted">${r.pendingCapture.candidates.filter(c => !c.done).map(c => esc(cname(c.champ))).join(', ')}</div></div><div class="spacer"></div><button class="btn primary" data-act="openCapture">Capturer</button></div>`;
  if (r.status === 'active' && r.team.length === 0 && r.pc.length > 0) h += `<div class="banner dead"><div class="ico">!</div><div><b>Équipe vide</b><div class="muted">Fais revenir un champion depuis le PC pour continuer.</div></div><div class="spacer"></div><button class="btn" data-tab="pc">Ouvrir le PC</button></div>`;
  return h;
}

/* ---- Aventure ---- */
function adventureView(r) {
  const c = S.conn || {};
  const cur = r.rank && r.rank.current;
  const team = r.team.map(u => r.roster[u]);
  const lim = r.rules.obedienceLimit;
  let status;
  if (c.liveGame) {
    const lg = c.liveGame;
    const inTeam = team.some(e => e.champ === lg.champion);
    const k = Object.entries(lg.kills || {});
    status = `<div class="eyebrow gold">▶ En jeu · ${Math.floor((lg.duration || 0) / 60)} min</div>
      <div class="row" style="margin:12px 0">${av(lg.champion)}<div><b>${esc(cname(lg.champion))}</b>
      <div class="${inTeam ? 'win-t' : 'loss-t'}" style="font-size:15px">${inTeam ? '✔ Dans ton équipe' : '✖ Pas dans ton équipe'}</div></div></div>
      <div class="eyebrow" style="margin-top:6px">Kills capturables</div>
      <div class="row" style="flex-wrap:wrap;margin-top:8px">${k.length ? k.map(([id, n]) => `<span class="row" style="gap:6px">${av(id, 'sm')}×${n}</span>`).join('') : '<span class="dim">Aucun pour l\'instant</span>'}</div>`;
  } else if (c.champSelect) {
    const cs = c.champSelect;
    const e = cs.champion && team.find(x => x.champ === cs.champion);
    const tired = e && e.obedience >= lim;
    status = `<div class="eyebrow gold">▶ Sélection des champions</div>
      ${cs.champion ? `<div class="row" style="margin:12px 0">${av(cs.champion)}<div><b>${esc(cname(cs.champion))}</b>
      <div class="${e && !tired ? 'win-t' : 'loss-t'}" style="font-size:15px">${!e ? '✖ Pas dans ton équipe !' : tired ? "✖ N'obéit plus : laisse-le se reposer" : `✔ Autorisé · ${esc(e.build)}`}</div></div></div>` : '<p class="muted">Aucun champion sélectionné.</p>'}
      <div class="muted" style="font-size:15px">Autorisés : ${team.filter(x => x.obedience < lim).map(x => esc(x.name)).join(', ') || '—'}</div>`;
  } else {
    status = `<div class="eyebrow">Statut</div><div class="px" style="font-size:22px;line-height:1.3;margin:12px 0 8px;color:${c.lcu ? 'var(--blue)' : 'var(--muted)'}">${c.lcu ? esc(PHASE[c.phase] || c.phase || 'Connecté') : 'Hors ligne'}</div>
      <div class="muted" style="font-size:15px">${c.lcu ? 'Le client League of Legends est connecté. Les games sont détectées automatiquement.' : 'Lance League of Legends : la connexion se fait toute seule.'}</div>`;
  }
  const j = r.journal.slice(1, 6);
  return `${banners(r)}
    <div class="mountain"><div id="scene-slot"></div>
      <div class="mtag"><div class="eyebrow gold">Run #${r.number} · ${{ ranked_solo: 'Classé solo', ranked: 'Classé', all: 'Toutes files' }[r.rules.queues]}</div>
      <div class="big">${esc(rankLabel(cur))}</div><div class="eyebrow">${cur && cur.tier !== 'UNRANKED' ? `${cur.lp} LP · alt. ${cur.alt} m` : 'alt. 0 m'}</div></div>
    </div>
    <div class="dialog"><span class="who">Journal</span><span class="typed" data-text="${esc(r.journal[0] ? r.journal[0].text : "L'aventure commence…")}"></span></div>
    <div class="grid4">
      <div class="panel"><div class="row" style="justify-content:space-between"><div class="eyebrow gold">Équipe · ${team.length}/${r.rules.teamSize}</div><button class="btn sm" data-tab="equipe">Voir</button></div>
        <div class="tl" style="margin-top:10px">${team.map(e => `<div class="it">${av(e.champ)}<div style="flex:1"><div class="nm">${esc(e.name)} <span class="px lv" style="font-size:8px">Nv${e.level}</span></div>
        ${hpBar(e, lim)}${e.idle >= r.rules.neglectAfter ? '<div class="sub" style="color:#f29a4e">négligé</div>' : ''}</div></div>`).join('') || '<div class="dim">Équipe vide</div>'}</div></div>
      <div class="panel">${status}</div>
      <div class="panel"><div class="eyebrow gold">Progression</div>
        <div class="row" style="margin:14px 0 14px;align-items:flex-end"><div class="bigstat">${r.stats.wins}</div><div class="muted" style="padding-bottom:2px;font-size:15px">victoires<br>série : ${r.streak}</div></div>
        <div class="kv"><span>Morts</span><span>${r.stats.losses}</span><span>Captures</span><span>${r.stats.captures}</span><span>Ratées</span><span>${r.stats.failedCaptures}</span><span>Sommet</span><span>${esc(rankLabel(r.rank.peak))}</span><span>Départ</span><span>${esc(rankLabel(r.rank.start))}</span></div></div>
      <div class="panel journal"><div class="row" style="justify-content:space-between"><div class="eyebrow gold">Avant ça…</div><button class="btn sm" data-tab="journal">Tout</button></div>
        ${j.map(x => `<div class="j"><div class="dot ${x.type}"></div><div>${esc(x.text)}<time>${ago(x.date)}</time></div></div>`).join('') || '<div class="dim" style="margin-top:8px">Rien pour l\'instant.</div>'}</div>
    </div>
    ${['active', 'paused'].includes(r.status) ? `<div class="row" style="margin-top:18px;justify-content:flex-end;gap:24px"><button class="btn" data-act="togglePause">${r.status === 'paused' ? 'Reprendre la run' : 'Mettre en pause'}</button><button class="btn red" data-act="endRun">Abandonner la run</button></div>` : ''}`;
}

function mountScene(r) {
  const slot = document.getElementById('scene-slot');
  if (!slot) return;
  slot.appendChild(Scene.el());
  const cur = r.rank && r.rank.current;
  Scene.update({
    alt: cur ? cur.alt || 0 : 0,
    ranked: !!(cur && cur.tier && cur.tier !== 'UNRANKED'),
    label: esc(cur && cur.tier !== 'UNRANKED' ? `${rankLabel(cur)} · ${cur.lp} LP` : 'Non classé'),
    avatar: avatarUrl(r),
    who: esc(r.account && r.account.gameName ? r.account.gameName : 'Vous êtes ici')
  });
}

/* ---- Cartes champions ---- */
function champCard(r, e, opts = {}) {
  const lim = r.rules.obedienceLimit;
  const live = ['active', 'paused'].includes(r.status);
  const tired = e.obedience >= lim;
  const neglected = e.idle >= r.rules.neglectAfter;
  const gone = ['dead', 'abandoned', 'released'].includes(e.status);
  const flag = e.status === 'dead' ? '<div class="flag">K.O.</div>' : e.status === 'abandoned' ? '<div class="flag warn">Abandon</div>' : e.status === 'released' ? '<div class="flag warn">Relâché</div>'
    : tired && e.status === 'team' ? '<div class="flag">Désobéit</div>' : neglected && e.status === 'team' ? '<div class="flag warn">Négligé</div>' : '';
  let acts = '';
  if (live && e.status === 'team') acts = `<div class="acts"><button class="btn sm" data-act="move" data-uid="${e.uid}" data-to="pc">→ PC</button><button class="btn sm" data-act="release" data-uid="${e.uid}">Relâcher</button></div>`;
  if (live && e.status === 'pc') acts = `<div class="acts"><button class="btn sm" data-act="move" data-uid="${e.uid}" data-to="team" ${r.team.length >= r.rules.teamSize ? 'disabled' : ''}>→ Équipe</button><button class="btn sm" data-act="release" data-uid="${e.uid}">Relâcher</button></div>`;
  const info = gone
    ? `<div class="meta"><span class="lv">Nv${e.level}</span><span>${e.wins}V · ${e.losses}D</span></div><div class="skin" style="margin-top:4px">${esc(e.endCause || '')} · ${e.endedAt ? new Date(e.endedAt).toLocaleDateString('fr-FR') : ''}</div>`
    : `<div class="meta"><span class="lv">Nv${e.level}</span><span>${e.wins}V · ${e.games} games</span></div>
       ${hpBar(e, lim)}
       ${e.status === 'team' && e.idle ? `<div class="meta" style="margin-top:6px;color:var(--muted)"><span>Repos</span><span>${e.idle}/${r.rules.abandonAfter}</span></div>` : ''}`;
  return `<div class="card ${gone ? 'dead' : ''} ${opts.cls || ''}" ${opts.attrs || ''}>
    <img class="art" src="${loadingArt(e.champ, 0)}">
    <div class="shade"></div>
    ${flag}
    <div class="top-t"><div class="cname">${esc(e.name)}</div><div class="skin">${esc(ctitle(e))}</div></div>
    <div class="bot"><div class="badge"><b>Build</b><span>${esc(e.build)}</span></div>${opts.noInfo ? '' : info}${acts}</div>
  </div>`;
}

function teamView(r) {
  const team = r.team.map(u => r.roster[u]);
  const empty = Math.max(0, r.rules.teamSize - team.length);
  return `${banners(r)}<div class="section-h"><div><div class="eyebrow red">Run #${r.number}</div><h1>Équipe · ${team.length}/${r.rules.teamSize}</h1></div>
    <div class="muted" style="max-width:420px;text-align:right;font-size:12px">Build fixé pour toute la run. Après ${r.rules.obedienceLimit} games d'affilée, un champion n'obéit plus : joue quelqu'un d'autre. Négligé après ${r.rules.neglectAfter} games, il abandonne après ${r.rules.abandonAfter}.</div></div>
    <div class="cards ${r.rules.teamSize === 6 ? 'six' : ''}">${team.map(e => champCard(r, e)).join('')}${'<div class="card empty">Place libre</div>'.repeat(empty)}</div>`;
}
function pcView(r) {
  const pc = r.pc.map(u => r.roster[u]);
  return `${banners(r)}<div class="section-h"><div><div class="eyebrow red">Stockage</div><h1>PC · ${pc.length} champion${pc.length > 1 ? 's' : ''}</h1></div>
    <div class="muted" style="font-size:12px">Les champions au PC ne sont ni négligés ni jouables.</div></div>
    ${pc.length ? `<div class="cards">${pc.map(e => champCard(r, e)).join('')}</div>` : '<div class="empty-state">Le PC est vide. Les captures y arrivent quand l\'équipe est pleine.</div>'}`;
}
function memorialView(r) {
  const m = r.memorial.map(u => r.roster[u]);
  return `${banners(r)}<div class="section-h"><div><div class="eyebrow red">En mémoire</div><h1>Mémorial · ${m.length}</h1></div>
    <div class="muted" style="font-size:12px">Un champion mort peut être recapturé : il faut le tuer à nouveau puis réussir la capture.</div></div>
    ${m.length ? `<div class="cards">${m.map(e => champCard(r, e)).join('')}</div>` : '<div class="empty-state">Personne n\'est tombé… pour l\'instant.</div>'}`;
}
function journalView(r) {
  return `${banners(r)}<div class="two">
    <div class="panel journal"><div class="eyebrow" style="margin-bottom:8px">Journal complet</div>
      ${r.journal.map(x => `<div class="j"><div class="dot ${x.type}"></div><div>${esc(x.text)}<time>${new Date(x.date).toLocaleString('fr-FR')}</time></div></div>`).join('') || '<div class="dim">Vide</div>'}</div>
    <div class="panel"><div class="eyebrow" style="margin-bottom:8px">Games (${r.games.length})</div>
      <table><tr><th>Date</th><th>Champion</th><th>Résultat</th><th>Kills</th><th>Compté</th></tr>
      ${r.games.map(g => `<tr><td>${new Date(g.date).toLocaleDateString('fr-FR')}</td>
        <td><span class="row" style="gap:6px">${av(g.champion, 'sm')}${esc(cname(g.champion))}</span></td>
        <td class="${g.result === 'win' ? 'win-t' : 'loss-t'}">${g.result === 'win' ? 'Victoire' : g.result === 'loss' ? 'Défaite' : '?'}</td>
        <td>${Object.entries(g.kills || {}).map(([id, n]) => `${av(id, 'sm')}`).join('')}</td>
        <td>${g.counted ? '✔' : `<span class="dim" title="${esc(g.notes.join(', '))}">${esc(g.notes[0] || '✖')}</span>`}</td></tr>`).join('')}</table></div></div>`;
}

/* ---- Runs ---- */
function runsView() {
  const runs = S.data.runs;
  return `<div class="section-h"><div><div class="eyebrow red">Historique</div><h1>Mes runs</h1></div><button class="btn primary" data-act="newRunModal">Nouvelle run</button></div>
    <div class="panel"><table><tr><th>Run</th><th>Compte</th><th>Statut</th><th>Début</th><th>V / D</th><th>Captures</th><th>Rang départ → sommet</th><th></th></tr>
    ${runs.map(r => `<tr><td><b>#${r.number}</b></td><td>${r.account ? esc(`${r.account.gameName}#${r.account.tagLine}`) : '<span class="dim">—</span>'}</td>
      <td>${{ active: 'En cours', paused: 'En pause', over: 'Terminée', archived: 'Archivée', choosing: 'Choix du starter' }[r.status]}</td>
      <td>${new Date(r.createdAt).toLocaleDateString('fr-FR')}</td><td>${r.stats.wins} / ${r.stats.losses}</td><td>${r.stats.captures}</td>
      <td>${esc(rankLabel(r.rank.start))} → ${esc(rankLabel(r.rank.peak))}</td>
      <td style="text-align:right">${r.id === S.data.currentRunId ? '<span class="dim">affichée</span>' : `<button class="btn sm" data-act="selectRun" data-id="${r.id}">Voir</button>`}
      <button class="btn sm ghost" data-act="deleteRun" data-id="${r.id}">Supprimer</button></td></tr>`).join('') || '<tr><td colspan="8" class="dim">Aucune run.</td></tr>'}
    </table></div>`;
}

/* ---- Paramètres ---- */
function settingsView(r) {
  const s = S.data.settings;
  const num = (k, label, min, max) => `<label>${label}<input type="number" name="${k}" value="${s[k]}" min="${min}" max="${max}"></label>`;
  const canApply = r && ['active', 'paused', 'choosing'].includes(r.status);
  const champOpts = CH ? CH.list.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('') : '';
  return `<div class="section-h"><div><div class="eyebrow red">Configuration</div><h1>Paramètres</h1></div></div>
  <div class="two">
    <div class="panel"><div class="eyebrow" style="margin-bottom:12px">Règles (nouvelles runs)</div>
      <form id="rules" class="form">
        ${num('teamSize', 'Places dans l\'équipe', 1, 12)}
        <label>Files comptées<select name="queues">
          <option value="ranked_solo" ${s.queues === 'ranked_solo' ? 'selected' : ''}>Classée solo/duo</option>
          <option value="ranked" ${s.queues === 'ranked' ? 'selected' : ''}>Classées (solo + flex)</option>
          <option value="all" ${s.queues === 'all' ? 'selected' : ''}>Toutes (Faille de l'invocateur)</option></select></label>
        ${num('obedienceLimit', "N'obéit plus après (games d'affilée)", 1, 50)}
        ${num('neglectAfter', 'Négligé après (games sans jouer)', 1, 50)}
        ${num('abandonAfter', 'Abandon après (games sans jouer)', 1, 99)}
        ${num('minGameMinutes', 'Durée min. d\'une game (min)', 0, 20)}
        ${num('captureBase', 'Chance de capture de base (%)', 1, 100)}
        ${num('capturePerExtraKill', '% en plus par kill supplémentaire', 0, 100)}
        ${num('captureMax', 'Chance de capture max (%)', 1, 100)}
        <label>Tentatives par round<select name="captureMode">
          <option value="one" ${s.captureMode === 'one' ? 'selected' : ''}>Une seule (au choix)</option>
          <option value="all" ${s.captureMode === 'all' ? 'selected' : ''}>Une par champion tué</option></select></label>
        <label class="chk"><input type="checkbox" name="streakBonus" ${s.streakBonus ? 'checked' : ''}> Bonus de série sur la capture</label>
        ${num('streakBonusPerWin', '% par victoire de série', 0, 50)}
        <label class="chk"><input type="checkbox" name="backupPick" ${s.backupPick ? 'checked' : ''}> Pick de secours si tout le monde est mort</label>
        ${canApply ? '<label class="chk"><input type="checkbox" name="applyToCurrent"> Appliquer aussi à la run en cours</label>' : '<span></span>'}
      </form>
      <div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn ghost" data-act="resetSettings">Valeurs par défaut</button><button class="btn primary" data-act="saveSettings">Enregistrer</button></div>
    </div>
    <div>
      <div class="panel"><div class="eyebrow" style="margin-bottom:6px">Saisie manuelle d'une game</div>
        <p class="muted" style="font-size:12px;margin-top:0">Si une game n'a pas été détectée (app fermée pendant la partie, par exemple).</p>
        <form id="manual" class="form">
          <label>Champion joué<select name="champion">${champOpts}</select></label>
          <label>Résultat<select name="result"><option value="win">Victoire</option><option value="loss">Défaite</option></select></label>
          <label style="grid-column:1/3">Champions tués par toi (séparés par des virgules)<input name="kills" placeholder="ex : Amumu, Lux, Lux"></label>
        </form>
        <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-act="manualGame" ${r && r.status === 'active' ? '' : 'disabled'}>Ajouter la game</button></div>
      </div>
      ${trackerPanel()}
      <div class="panel" style="margin-top:14px"><div class="eyebrow" style="margin-bottom:6px">Données</div>
        <p class="muted" style="font-size:12px;margin-top:0">Toutes tes runs sont enregistrées localement sur ce PC.</p>
        <button class="btn" data-act="openData">Ouvrir le dossier</button></div>
    </div>
  </div>`;
}

/* ---- Starter ---- */
function starterView(r) {
  const e = r.starters[ui.starterSel];
  return `<div class="starter"><div class="section-h" style="margin-top:10px"><div><div class="eyebrow red">Nouvelle run #${r.number} · étape 1 / 1</div><h1 style="font-size:42px">Choisis ton starter</h1></div>
    <div class="eyebrow">Nv1 · build fixé pour toute la run</div></div>
    <div class="cards">${r.starters.map((s, i) => `<div>${champCard(r, s, { cls: 'pickable ' + (ui.starterSel === i ? 'sel' : ''), attrs: `data-act="selStarter" data-i="${i}"`, noInfo: true })}</div>`).join('')}</div>
    <div class="dialog" style="max-width:800px;margin:30px auto 0;width:100%"><span class="who">Guide</span><span class="typed" data-text="${esc(confirmLine(e))}"></span></div>
    <div class="row" style="justify-content:center;margin-top:22px"><button class="btn primary" data-act="chooseStarter">Partir avec ${esc(e.name)}</button></div></div>`;
}

/* ---------------- Pixel art ---------------- */
const imgCache = {};
function loadImg(url) {
  if (!imgCache[url]) imgCache[url] = new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = url; });
  return imgCache[url];
}
// La police pixel n'a pas les majuscules accentuées : on retire les accents (style rétro).
const PSEL = '.px,.eyebrow,.btn,.nav,.runpill,.conn,.badge,.meta,th,.section-h h1,.modal h2,.bigstat,.mtag .big,.cname,.here,.tier-lbl,.flag,.lv,.hp b,.res,.pct,.who,.placements,.empty-state h1,.banner b,.logo,.card.empty,.tl .sub,.modal .x';
const strip = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
function deaccent(root) {
  root.querySelectorAll(PSEL).forEach(el => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) { const t = strip(n.nodeValue); if (t !== n.nodeValue) n.nodeValue = t; }
  });
}
function hydrate(root = document) {
  if (ui.dexQ) root.querySelectorAll('.dex-cell').forEach(el => { el.style.display = el.dataset.name.includes(ui.dexQ) ? '' : 'none'; });
  root.querySelectorAll('canvas[data-pix]:not([data-done])').forEach(async c => {
    c.dataset.done = '1';
    const w = Number(c.dataset.w), h = Number(c.dataset.h);
    c.width = w; c.height = h;
    let img = await loadImg(c.dataset.pix);
    if (!img && c.dataset.fallback) img = await loadImg(c.dataset.fallback);
    if (!img) return;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
  });
  root.querySelectorAll('canvas[data-orb]:not([data-done])').forEach(c => { c.dataset.done = '1'; drawOrb(c); });
  const t = root.querySelector('.typed');
  if (t) typeText(t);
}

// Orbe hextech (24×24) pour la capture
function drawOrb(c) {
  c.width = 24; c.height = 24;
  const g = c.getContext('2d');
  const P = (x, y, col) => { g.fillStyle = col; g.fillRect(x, y, 1, 1); };
  for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) {
    const dx = x - 11.5, dy = y - 11.5, d = Math.hypot(dx, dy);
    if (d > 11.5) continue;
    if (d > 10.3) { P(x, y, '#010a13'); continue; }
    if (d > 8.8) { P(x, y, dy < -2 ? '#f0e6d2' : dy < 3 ? '#c8aa6e' : '#785a28'); continue; }
    if (Math.abs(dy) < 1.2) { P(x, y, '#c8aa6e'); continue; }
    const l = (-dx - dy) / 12 + (8.8 - d) / 10;
    P(x, y, l > .7 ? '#a6f3ec' : l > .35 ? '#0ac8b9' : l > 0 ? '#0397ab' : '#04565e');
  }
  for (let y = 9; y < 15; y++) for (let x = 9; x < 15; x++) {
    const d = Math.hypot(x - 11.5, y - 11.5);
    if (d < 3) P(x, y, d < 1.6 ? '#ffffff' : '#c8aa6e');
    else if (d < 3.6) P(x, y, '#010a13');
  }
  P(6, 5, '#ffffff'); P(7, 5, '#ffffff'); P(6, 6, '#ffffff');
}

// Texte qui s'écrit lettre par lettre
const typing = { text: '', i: 0, timer: null };
function typeText(el) {
  const text = el.dataset.text;
  if (typing.text !== text) { typing.text = text; typing.i = 0; }
  el.textContent = text.slice(0, typing.i);
  clearInterval(typing.timer);
  if (typing.i >= text.length) return;
  typing.timer = setInterval(() => {
    typing.i += 1;
    const cur = document.querySelector('.typed');
    if (cur) cur.textContent = typing.text.slice(0, typing.i);
    if (typing.i >= typing.text.length) clearInterval(typing.timer);
  }, 28);
}

/* ---------------- Modales ---------------- */
function renderModal() {
  const root = document.getElementById('modal-root');
  const r = run();
  if (!ui.modal && r && r.pendingCapture && ui.autoCapture !== r.pendingCapture.gameId && (!r.pendingCapture.by || !S.conn.account || r.pendingCapture.by === S.conn.account.gameName)) { ui.autoCapture = r.pendingCapture.gameId; ui.modal = 'capture'; }
  let html = '';
  if (ui.modal === 'newRun') html = newRunModal(r);
  else if (ui.modal === 'capture') html = captureModal(r);
  if (root._html !== html) { root.innerHTML = html; root._html = html; hydrate(root); }
}

function rulesText(s) {
  return [
    'Un round de capture à chaque victoire',
    'Capture par kill : adversaires que tu achèves (pas les assists)',
    'Une défaite = une mort',
    `${s.teamSize} places dans l'équipe, le reste au PC`,
    `Négligé après ${s.neglectAfter} games, abandon après ${s.abandonAfter}`,
    `N'obéit plus après ${s.obedienceLimit} games d'affilée`,
    `Capture : ${s.captureBase}% (+${s.capturePerExtraKill}% / kill en plus)`,
    s.captureMode === 'one' ? 'Une tentative de capture par round' : 'Une tentative par champion tué',
    s.streakBonus ? 'Avec bonus de série' : 'Sans bonus de série',
    s.backupPick ? 'Avec pick de secours' : 'Sans pick de secours',
    { ranked_solo: 'Seules les classées solo/duo comptent', ranked: 'Les classées (solo + flex) comptent', all: 'Toutes les games sur la Faille comptent' }[s.queues]
  ];
}

function newRunModal(r) {
  const acc = S.conn && S.conn.account;
  const s = S.data.settings;
  const active = S.data.runs.find(x => ['active', 'paused'].includes(x.status));
  return `<div class="modal-bg"><div class="modal">
    <button class="x" data-act="closeModal">✕</button>
    <div class="eyebrow">Nouvelle run</div><h2>Nouvelle run ?</h2>
    <div class="row" style="font-size:13px"><b>${acc ? esc(`${acc.gameName}#${acc.tagLine}`) + (acc.region ? ' · ' + esc(acc.region) : '') : 'Compte non détecté'}</b>
      <span class="dim">${acc ? '(compte connecté au client)' : '(lance LoL pour lier ton compte)'}</span></div>
    <div class="muted" style="font-size:13px;margin-top:2px">Compteurs à zéro, puis choix du starter parmi trois propositions.</div>
    <ul class="ruleslist">${rulesText(s).map(t => `<li>${esc(t)}</li>`).join('')}</ul>
    ${active ? `<div class="note">La run #${active.number} sera archivée : son bilan restera consultable dans MES RUNS.</div>` : ''}
    <div class="foot"><button class="btn ghost" data-act="editRules">Modifier les règles</button><button class="btn primary" data-act="prepareRun">Choisir mon starter</button></div>
  </div></div>`;
}

function captureModal(r) {
  const a = ui.capAnim;
  if (a) {
    const done = a.phase === 'result';
    return `<div class="modal-bg"><div class="modal"><div class="eyebrow">Round de capture</div><h2>${esc(cname(a.champ))}</h2>
      <div class="throw"><div class="orb ${done ? (a.success ? 'ok' : 'ko') : 'shake'}"></div>
      ${done && a.success ? '<div class="stars3">✦ ✦ ✦</div>' : ''}
      <div class="res" style="color:${done ? (a.success ? 'var(--green)' : 'var(--red)') : 'var(--muted)'}">${done ? (a.success ? 'Capturé !' : "S'est échappé…") : '. . .'}</div>
      ${done && a.success ? `<div class="muted">${a.status === 'team' ? "Rejoint l'équipe" : 'Équipe pleine : envoyé au PC'} · build ${esc(a.entry.build)}</div>${a.entry.lore ? `<div class="lore">« ${esc(a.entry.lore)} »</div>` : ''}` : ''}
      ${done ? `<div class="muted" style="font-size:12px;margin-top:6px">Chance : ${a.chance}%</div>` : ''}</div>
      <div class="foot">${done ? `<button class="btn primary" data-act="capDone">${r && r.pendingCapture ? 'Continuer' : 'Fermer'}</button>` : ''}</div></div></div>`;
  }
  if (!r || !r.pendingCapture) { ui.modal = null; return ''; }
  const pc = r.pendingCapture;
  const left = pc.candidates.filter(c => !c.done);
  if (!ui.capSel || !left.find(c => c.champ === ui.capSel)) ui.capSel = left[0] && left[0].champ;
  return `<div class="modal-bg"><div class="modal wide"><button class="x" data-act="closeModal">✕</button>
    <div class="eyebrow red">Victoire !</div><h2>Round de capture</h2>
    <div class="muted">${pc.mode === 'one' ? 'Choisis UN champion parmi ceux que tu as achevés et tente ta chance.' : 'Tu as une tentative pour chaque champion achevé.'}</div>
    <div class="cands">${pc.candidates.map(c => `<div class="cand ${c.done ? 'done' : ''} ${ui.capSel === c.champ && !c.done ? 'sel' : ''}" ${c.done ? '' : `data-act="capSel" data-champ="${c.champ}"`}>
      ${av(c.champ)}<div style="font-weight:600;margin-top:6px">${esc(cname(c.champ))}</div>
      <div class="muted" style="font-size:12px">${c.kills} kill${c.kills > 1 ? 's' : ''}</div><div class="pct">${c.done ? (c.success ? '✔' : '✖') : c.chance + '%'}</div></div>`).join('')}</div>
    <div class="foot"><button class="btn ghost" data-act="skipCapture">Passer</button><button class="btn red" data-act="throw" ${ui.capSel ? '' : 'disabled'}>Lancer la capture</button></div>
  </div></div>`;
}

/* ---------------- Actions UI ---------------- */
function formData(id) {
  const f = document.getElementById(id);
  const o = {};
  for (const el of f.elements) {
    if (!el.name) continue;
    o[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  }
  return o;
}

document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-tab],[data-act]');
  if (!t) return;
  if (t.dataset.tab) { ui.tab = t.dataset.tab; render(); return; }
  const a = t.dataset.act;
  const r = run();
  switch (a) {
    case 'newRunModal': ui.modal = 'newRun'; renderModal(); break;
    case 'closeModal': ui.modal = null; renderModal(); render(); break;
    case 'editRules': ui.modal = null; ui.tab = 'parametres'; render(); break;
    case 'prepareRun': t.disabled = true; try { await act('prepareRun'); ui.modal = null; ui.starterSel = 0; ui.tab = 'aventure'; } finally { render(); } break;
    case 'selStarter': ui.starterSel = Number(t.dataset.i); render(); break;
    case 'chooseStarter': await act('chooseStarter', { index: ui.starterSel }); break;
    case 'togglePause': await act('togglePause'); break;
    case 'endRun': if (confirm('Abandonner définitivement cette run ?')) await act('endRun'); break;
    case 'openCapture': ui.modal = 'capture'; renderModal(); break;
    case 'capSel': ui.capSel = t.dataset.champ; renderModal(); break;
    case 'skipCapture': if (confirm('Passer ce round de capture ?')) { await act('skipCapture'); ui.modal = null; render(); } break;
    case 'throw': {
      const champ = ui.capSel;
      ui.capAnim = { champ, phase: 'throw' }; renderModal();
      try {
        const res = await act('capture', { champ });
        setTimeout(() => { ui.capAnim = { champ, phase: 'result', ...res }; renderModal(); }, 1900);
      } catch { ui.capAnim = null; renderModal(); }
      break;
    }
    case 'capDone': ui.capAnim = null; ui.capSel = null; if (!(r && r.pendingCapture)) ui.modal = null; render(); break;
    case 'move': await act('move', { uid: t.dataset.uid, to: t.dataset.to }); break;
    case 'release': if (confirm('Relâcher ce champion ? Il ira au mémorial.')) await act('release', { uid: t.dataset.uid }); break;
    case 'selectRun': await act('selectRun', { id: t.dataset.id }); ui.tab = 'aventure'; break;
    case 'deleteRun': if (confirm('Supprimer définitivement cette run ?')) await act('deleteRun', { id: t.dataset.id }); break;
    case 'saveSettings': { const d = formData('rules'); const apply = d.applyToCurrent; delete d.applyToCurrent; await act('saveSettings', { settings: d, applyToCurrent: apply }); toast('Règles enregistrées'); break; }
    case 'resetSettings': await act('resetSettings'); toast('Valeurs par défaut restaurées'); break;
    case 'manualGame': await act('manualGame', formData('manual')); toast('Game ajoutée'); ui.tab = 'aventure'; render(); break;
    case 'installUpdate':
      if (confirm(`Installer NuzLoL ${S.update.version} ? L'application va redémarrer (ta progression est sauvegardée).`)) {
        toast('Téléchargement de la mise à jour…');
        await act('installUpdate');
      }
      break;
    case 'testTracker': await act('testTracker'); toast("Aperçu de l'overlay affiché 10 secondes"); break;
    case 'openData': await act('openData'); break;
  }
});

async function loadChampions() {
  const c = await api.getChampions();
  if (!c) return;
  const byId = {}; for (const x of c.list) byId[x.id] = x;
  CH = { version: c.version, list: c.list, byId };
  render();
}

api.onState(s => { S = s; render(); });
api.onChampions(loadChampions);
(async () => { S = await api.getState(); await loadChampions(); render(); })();
setInterval(() => { if (run() && run().status === 'paused' && ui.tab === 'aventure') render(); }, 30000);

document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.dataset.fallback && img.src !== img.dataset.fallback) img.src = img.dataset.fallback;
}, true);

/* ---- Logo ---- */
const LOGO = `<div class="logo" title="NuzLoL"><svg viewBox="0 0 256 58" width="232" height="52" aria-label="NuzLoL">
  <defs>
    <linearGradient id="lgY" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff27a"/><stop offset=".55" stop-color="#ffcb05"/><stop offset="1" stop-color="#e09a00"/></linearGradient>
    <linearGradient id="lgG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0e6d2"/><stop offset="1" stop-color="#785a28"/></linearGradient>
    <radialGradient id="lgB" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#cdfafa"/><stop offset=".35" stop-color="#0ac8b9"/><stop offset="1" stop-color="#004a5e"/></radialGradient>
    <path id="lgArc" d="M56 47 Q 154 24 254 47"/>
  </defs>
  <g transform="translate(27 29)">
    <circle r="21" fill="#010a13" stroke="url(#lgG)" stroke-width="2.5"/>
    <path d="M-17.5 0 A17.5 17.5 0 0 1 17.5 0 Z" fill="url(#lgB)"/>
    <path d="M-17.5 0 A17.5 17.5 0 0 0 17.5 0 Z" fill="#0a1428"/>
    <rect x="-18.5" y="-2" width="37" height="4" fill="url(#lgG)"/>
    <circle r="6.5" fill="#010a13" stroke="url(#lgG)" stroke-width="2.5"/>
    <circle r="2.6" fill="#cdfafa"/>
    <path d="M0 -26 L3 -21 L0 -18 L-3 -21 Z M0 26 L3 21 L0 18 L-3 21 Z" fill="#c8aa6e"/>
  </g>
  <text font-family="Cinzel, serif" font-weight="700" font-size="36" letter-spacing="1" fill="url(#lgY)" stroke="#2a4fa8" stroke-width="6" stroke-linejoin="round" paint-order="stroke"><textPath href="#lgArc">NuzLoL</textPath></text>
  <text font-family="Cinzel, serif" font-weight="700" font-size="36" letter-spacing="1" fill="none" stroke="#0d1f4f" stroke-width="1" opacity=".5"><textPath href="#lgArc">NuzLoL</textPath></text>
</svg></div>`;

/* ---- Lore & titres ---- */
function ctitle(e) {
  const t = e.title || (CH && CH.byId[e.champ] ? CH.byId[e.champ].title : '');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}
function confirmLine(e) {
  const t = ctitle(e);
  const head = t ? `${e.name}, ${t.charAt(0).toLowerCase() + t.slice(1)},` : e.name;
  const line = `${head} rejoint ton ascension vers le sommet. Tu confirmes ?`;
  return e.lore ? `« ${e.lore} »\n${line}` : line;
}

/* ---- Overlay en jeu ---- */
function trackerPanel() {
  const p = S.data.prefs || {};
  const pos = [['mid-right', 'Milieu droite'], ['mid-left', 'Milieu gauche'], ['top-right', 'Haut droite'], ['top-left', 'Haut gauche']];
  return `<div class="panel" style="margin-top:14px"><div class="eyebrow" style="margin-bottom:6px">Overlay en jeu</div>
    <p class="muted" style="font-size:12px;margin-top:0">Pendant la partie : ton champion, ton K/D/A, les champions que tu as achevés et ta chance de capture qui évolue. Le jeu doit être en mode <b>Plein écran fenêtré</b> (ou Fenêtré) pour que l'overlay s'affiche par-dessus.</p>
    <div class="form" id="prefs">
      <label class="chk"><input type="checkbox" name="tracker" ${p.tracker ? 'checked' : ''} data-pref="1"> Afficher l'overlay en jeu</label>
      <label>Position<select name="trackerPos" data-pref="1">${pos.map(([v, l]) => `<option value="${v}" ${p.trackerPos === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-act="testTracker">Tester l'overlay</button></div></div>`;
}
document.addEventListener('change', async ev => {
  const el = ev.target;
  if (!el.dataset || !el.dataset.pref) return;
  await act('savePrefs', { prefs: { [el.name]: el.type === 'checkbox' ? el.checked : el.value } });
  toast('Préférence enregistrée');
});

/* ---- Icône de profil ---- */
function avatarUrl(r) {
  const acc = (r && r.account) || (S.conn && S.conn.account);
  const id = acc && acc.profileIconId;
  return id != null && CH ? `${CDN}/cdn/${CH.version}/img/profileicon/${id}.png` : '';
}

/* ---- LoLdex ---- */
const TAG_FR = { Assassin: 'Assassin', Fighter: 'Combattant', Mage: 'Mage', Marksman: 'Tireur', Support: 'Support', Tank: 'Tank' };
Object.assign(ui, { dexScope: 'run', dexRole: '', dexState: '', dexSel: null, dexQ: '', lore: {} });

function dexData(r) {
  const runs = ui.dexScope === 'all' ? S.data.runs : (r ? [r] : []);
  const caught = {}, seen = {}, cur = {};
  for (const x of runs) {
    for (const e of Object.values(x.roster)) caught[e.champ] = (caught[e.champ] || 0) + 1;
    for (const g of x.games) for (const [id, n] of Object.entries(g.kills || {})) seen[id] = (seen[id] || 0) + n;
  }
  if (r) for (const e of Object.values(r.roster)) {
    const rank = { team: 4, pc: 3, dead: 2, abandoned: 1, released: 1 };
    if (!cur[e.champ] || rank[e.status] > rank[cur[e.champ].status]) cur[e.champ] = e;
  }
  return { caught, seen, cur };
}

function dexView(r) {
  if (!CH) return '<div class="empty-state">Chargement des champions…</div>';
  const { caught, seen, cur } = dexData(r);
  const total = CH.list.length;
  const nCaught = CH.list.filter(c => caught[c.id]).length;
  const nSeen = CH.list.filter(c => caught[c.id] || seen[c.id]).length;
  const list = CH.list.map((c, i) => ({ c, num: i + 1, state: caught[c.id] ? 'caught' : seen[c.id] ? 'seen' : 'unknown' }))
    .filter(x => !ui.dexRole || x.c.tags.includes(ui.dexRole))
    .filter(x => !ui.dexState || x.state === ui.dexState);
  const roles = ['', 'Assassin', 'Fighter', 'Mage', 'Marksman', 'Support', 'Tank'];
  const states = [['', 'Tous'], ['caught', 'Capturés'], ['seen', 'Vus'], ['unknown', 'Jamais rencontrés']];
  const badge = id => { const e = cur[id]; if (!e) return ''; return { team: '<b class="db team" title="Dans l\'équipe"></b>', pc: '<b class="db pc" title="Au PC"></b>' }[e.status] || '<b class="db ko" title="Mort / parti">✕</b>'; };
  const sel = ui.dexSel && CH.byId[ui.dexSel] ? ui.dexSel : null;
  return `<div class="section-h"><div><div class="eyebrow red">Encyclopédie</div><h1>LoLdex</h1></div>
      <div class="dex-count"><div><span>${nCaught}</span> / ${total}<small>capturés</small></div><div><span>${nSeen}</span><small>vus</small></div></div></div>
    <div class="dex-prog"><i style="width:${nCaught / total * 100}%"></i></div>
    <div class="dex-bar">
      <input class="dex-q" data-dexq="1" placeholder="Rechercher un champion…" value="${esc(ui.dexQ)}">
      <div class="chips">${roles.map(t => `<button class="chip ${ui.dexRole === t ? 'on' : ''}" data-act="dexRole" data-v="${t}">${t ? TAG_FR[t] : 'Tous les rôles'}</button>`).join('')}</div>
      <div class="chips">${states.map(([v, l]) => `<button class="chip ${ui.dexState === v ? 'on' : ''}" data-act="dexState" data-v="${v}">${l}</button>`).join('')}</div>
      <div class="chips"><button class="chip ${ui.dexScope === 'run' ? 'on' : ''}" data-act="dexScope" data-v="run">Cette run</button><button class="chip ${ui.dexScope === 'all' ? 'on' : ''}" data-act="dexScope" data-v="all">Toutes les runs</button></div>
    </div>
    <div class="dex">
      <div class="dex-grid">${list.map(x => `<button class="dex-cell ${x.state} ${sel === x.c.id ? 'sel' : ''}" data-act="dexSel" data-v="${x.c.id}" data-name="${esc(x.c.name.toLowerCase())}">
        <span class="dn">#${String(x.num).padStart(3, '0')}</span>${badge(x.c.id)}
        <img src="${icon(x.c.id)}" loading="lazy"><span class="nm">${esc(x.c.name)}</span></button>`).join('') || '<div class="dim">Aucun champion.</div>'}</div>
      ${dexDetail(sel, { caught, seen, cur })}
    </div>`;
}

function dexDetail(id, d) {
  if (!id) return '<aside class="dex-side empty"><div class="eyebrow">Sélectionne un champion</div><p class="muted">Clique sur une case pour voir sa fiche.</p></aside>';
  const c = CH.byId[id];
  const num = CH.list.indexOf(c) + 1;
  const state = d.caught[id] ? 'caught' : d.seen[id] ? 'seen' : 'unknown';
  const e = d.cur[id];
  if (ui.lore[id] === undefined) { ui.lore[id] = null; act('champLore', { champ: id }).then(l => { ui.lore[id] = l || ''; render(); }).catch(() => {}); }
  const lore = ui.lore[id];
  const stTxt = e ? { team: "Dans l'équipe", pc: 'Au PC', dead: 'Mort au combat', abandoned: 'A abandonné', released: 'Relâché' }[e.status]
    : state === 'caught' ? 'Capturé (autre run)' : state === 'seen' ? 'Vu, jamais capturé' : 'Jamais rencontré';
  return `<aside class="dex-side ${state}">
    <div class="dex-art"><img src="${loadingArt(id, 0)}"><span class="dn">#${String(num).padStart(3, '0')}</span></div>
    <div class="dex-info"><h2>${esc(c.name)}</h2><div class="muted" style="margin-top:-4px">${esc(ctitle({ champ: id }))}</div>
      <div class="chips" style="margin:10px 0">${c.tags.map(t => `<span class="chip on">${TAG_FR[t] || t}</span>`).join('')}</div>
      <div class="kv"><span>Statut</span><span>${stTxt}</span><span>Éliminé par toi</span><span>${d.seen[id] || 0} fois</span><span>Capturé</span><span>${d.caught[id] || 0} fois</span>${e ? `<span>Niveau</span><span>${e.level}</span><span>Build</span><span>${esc(e.build)}</span>` : ''}</div>
      <p class="dex-lore">${lore === null ? '<span class="dim">Chargement du lore…</span>' : esc(lore)}</p></div>
  </aside>`;
}

document.addEventListener('input', ev => {
  if (!ev.target.dataset || !ev.target.dataset.dexq) return;
  ui.dexQ = ev.target.value.trim().toLowerCase();
  document.querySelectorAll('.dex-cell').forEach(el => { el.style.display = !ui.dexQ || el.dataset.name.includes(ui.dexQ) ? '' : 'none'; });
});
document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-act^="dex"]');
  if (!t) return;
  const k = { dexRole: 'dexRole', dexState: 'dexState', dexScope: 'dexScope', dexSel: 'dexSel' }[t.dataset.act];
  if (!k) return;
  ui[k] = t.dataset.v;
  render();
});

/* ---- Multijoueur ---- */
Object.assign(ui, { newMode: 'ladder', lbSort: 'alt', sql: null });
const MODES = {
  ladder: { name: 'Classement', ico: '♛', desc: 'Chacun joue sa propre run. Le classement du groupe se met à jour en direct : rang, victoires, morts, captures, équipe.' },
  race: { name: 'Course', ico: '⚑', desc: 'Tout le groupe démarre au même moment avec les mêmes règles et les 3 mêmes starters proposés. Que le meilleur gagne.' },
  coop: { name: 'Coop', ico: '⚭', desc: "Une seule run partagée : l'équipe de champions est commune et chaque game d'un membre la fait avancer… ou tomber." }
};
const picon = id => id != null && CH ? `${CDN}/cdn/${CH.version}/img/profileicon/${id}.png` : '';
const online = p => Date.now() - Date.parse(p.updated_at) < 150000;

function multiView(r) {
  const M = S.multi || {};
  if (!M.configured) return multiSetupView();
  if (!M.group) return multiLobbyView();
  return multiGroupView(r);
}

function multiSetupView() {
  if (ui.sql === null) { ui.sql = ''; act('multiSql').then(x => { ui.sql = x; render(); }); }
  return `<div class="section-h"><div><div class="eyebrow red">Jouer entre amis</div><h1>Multijoueur</h1></div></div>
  <div class="two">
    <div class="panel"><div class="eyebrow gold" style="margin-bottom:10px">Créer ton serveur (une seule fois, gratuit)</div>
      <ol class="steps">
        <li>Crée un compte gratuit sur <b>supabase.com</b>, puis un <b>nouveau projet</b> (nom au choix, région Europe). Note le mot de passe qu'il te demande quelque part, il ne sert pas à NuzLoL.</li>
        <li>Dans le projet, ouvre <b>SQL Editor</b>, colle le script ci-dessous et clique sur <b>Run</b>.
          <pre class="sql">${esc(ui.sql || 'Chargement…')}</pre>
          <button class="btn sm" data-act="copySql">Copier le script</button></li>
        <li>Ouvre <b>Project Settings → API</b> (ou le bouton <b>Connect</b>) et copie l'<b>URL du projet</b> et la clé <b>anon / publishable</b>.</li>
      </ol>
      <div class="form" id="msetup" style="margin-top:14px">
        <label style="grid-column:1/3">URL du projet<input name="url" placeholder="https://xxxxxxxx.supabase.co"></label>
        <label style="grid-column:1/3">Clé anon / publishable<input name="key" placeholder="eyJhbGciOi… ou sb_publishable_…"></label>
      </div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" data-act="multiSetup">Connecter</button></div>
    </div>
    <div class="panel"><div class="eyebrow gold" style="margin-bottom:10px">Un ami t'a invité ?</div>
      <p class="muted" style="margin-top:0">Colle le code d'invitation qu'il t'a envoyé : tout se configure automatiquement, pas besoin de créer de serveur.</p>
      <div class="form" id="mjoin0"><label style="grid-column:1/3">Code d'invitation<input name="code" placeholder="NUZ1-…"></label></div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" data-act="multiJoin" data-form="mjoin0">Rejoindre</button></div>
      <div class="note" style="margin-top:18px">Le code d'invitation contient l'adresse de ton serveur et sa clé publique : partage-le uniquement avec tes amis. Ils voient ta progression NuzLoL (pseudo, rang, run) et rien d'autre.</div>
    </div>
  </div>`;
}

function multiLobbyView() {
  const M = S.multi;
  return `<div class="section-h"><div><div class="eyebrow red">Jouer entre amis</div><h1>Multijoueur</h1></div>
    <div class="row"><span class="conn ok">Serveur connecté</span><button class="btn sm ghost" data-act="multiReset">Changer de serveur</button></div></div>
    ${M.error ? `<div class="banner dead"><div class="ico">!</div><div><b>Erreur</b><div class="muted">${esc(M.error)}</div></div></div>` : ''}
    <div class="two">
      <div class="panel"><div class="eyebrow gold" style="margin-bottom:12px">Créer un groupe</div>
        <div class="modes">${Object.entries(MODES).map(([k, m]) => `<button class="mode ${ui.newMode === k ? 'on' : ''}" data-act="newMode" data-v="${k}">
          <span class="mi">${m.ico}</span><b>${m.name}</b><span>${m.desc}</span></button>`).join('')}</div>
        <div class="form" id="mcreate" style="margin-top:14px"><label style="grid-column:1/3">Nom du groupe<input name="name" placeholder="Les grimpeurs du dimanche"></label></div>
        <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" data-act="multiCreate">Créer le groupe</button></div>
      </div>
      <div class="panel"><div class="eyebrow gold" style="margin-bottom:12px">Rejoindre un groupe</div>
        <p class="muted" style="margin-top:0">Entre le code du groupe (6 caractères) ou colle un code d'invitation.</p>
        <div class="form" id="mjoin"><label style="grid-column:1/3">Code<input name="code" placeholder="ex : K7QF2M"></label></div>
        <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" data-act="multiJoin" data-form="mjoin">Rejoindre</button></div>
      </div>
    </div>`;
}

function playerStatus(p) {
  const d = p.data || {};
  if (d.live && d.live.champion) {
    const sc = d.live.scores || {};
    return `<span class="pst live"><img class="av sm" src="${icon(d.live.champion)}"> En jeu · ${sc.kills || 0}/${sc.deaths || 0}/${sc.assists || 0}</span>`;
  }
  if (!online(p)) return `<span class="pst off">Hors ligne · ${ago(Date.parse(p.updated_at))}</span>`;
  return `<span class="pst on">${esc(PHASE[d.phase] || 'En ligne')}</span>`;
}

function lbTable(players, mode) {
  if (!players.length) return '<div class="dim" style="padding:20px">Personne pour l\'instant. Envoie le code d\'invitation à tes amis !</div>';
  const me = S.multi.me;
  return `<table class="lb"><tr><th>#</th><th>Joueur</th><th>Statut</th><th>Rang</th><th>V / D</th><th>Captures</th><th>Équipe</th><th>Run</th></tr>
    ${players.map((p, i) => {
      const d = p.data || {}, run = d.run, rk = d.rank;
      const gain = run && run.startAlt != null && rk ? (rk.alt || 0) - run.startAlt : null;
      return `<tr class="${p.puuid === me ? 'me' : ''}"><td><span class="pos p${i + 1}">${i + 1}</span></td>
        <td><div class="row" style="gap:10px">${picon(p.icon) ? `<img class="av" src="${picon(p.icon)}">` : '<span class="av"></span>'}
          <div><b>${esc(p.name || '?')}</b><div class="dim" style="font-size:11px">#${esc(d.tag || '')}</div></div></div></td>
        <td>${playerStatus(p)}</td>
        <td><b>${esc(rankLabel(rk))}</b><div class="dim" style="font-size:11px">${rk && rk.tier !== 'UNRANKED' ? `${rk.lp} LP · ${rk.alt} m` : ''}${gain != null && mode !== 'coop' ? ` · <span class="${gain >= 0 ? 'win-t' : 'loss-t'}">${gain >= 0 ? '+' : ''}${gain} m</span>` : ''}</div></td>
        <td>${run ? `<span class="win-t">${run.stats.wins}</span> / <span class="loss-t">${run.stats.losses}</span>` : '—'}</td>
        <td>${run ? run.stats.captures : '—'}</td>
        <td><div class="row" style="gap:3px">${run ? run.team.map(t => `<img class="av sm" title="${esc(cname(t.champ))} Nv${t.level}" src="${icon(t.champ)}">`).join('') : ''}</div></td>
        <td>${run ? `#${run.number} · ${{ active: 'en cours', paused: 'en pause', over: 'terminée', archived: 'archivée', choosing: 'choix du starter' }[run.status] || ''}` : '<span class="dim">aucune</span>'}</td></tr>`;
    }).join('')}</table>`;
}

function multiGroupView(r) {
  const M = S.multi, g = M.group, mode = MODES[g.mode];
  let players = [...M.players];
  let body = '';
  if (g.mode === 'ladder') {
    const key = { alt: p => (p.data && p.data.rank && p.data.rank.alt) || 0, wins: p => (p.data && p.data.run ? p.data.run.stats.wins : -1), caps: p => (p.data && p.data.run ? p.data.run.stats.captures : -1) }[ui.lbSort];
    players.sort((a, b) => key(b) - key(a));
    body = `<div class="row" style="justify-content:space-between;margin-bottom:10px"><div class="eyebrow gold">Classement en direct</div>
      <div class="chips">${[['alt', 'Altitude'], ['wins', 'Victoires'], ['caps', 'Captures']].map(([k, l]) => `<button class="chip ${ui.lbSort === k ? 'on' : ''}" data-act="lbSort" data-v="${k}">${l}</button>`).join('')}</div></div>
      <div class="panel" style="padding:6px 10px">${lbTable(players, 'ladder')}</div>`;
  } else if (g.mode === 'race') {
    const race = g.race;
    const mine = race && S.data.runs.find(x => x.race && x.race.id === race.id);
    if (!race) body = `<div class="panel center"><div class="eyebrow gold">Aucune course en cours</div>
      <p class="muted">Lance une course : tout le groupe reçoit les mêmes règles (celles de tes Paramètres) et les 3 mêmes starters.</p>
      <button class="btn primary" data-act="startRace">Lancer une course</button></div>`;
    else {
      const inRace = players.filter(p => p.data && p.data.run && p.data.run.raceId === race.id);
      const waiting = players.filter(p => !inRace.includes(p));
      inRace.sort((a, b) => (b.data.run.stats.wins - a.data.run.stats.wins) || (a.data.run.stats.losses - b.data.run.stats.losses) || (b.data.run.stats.captures - a.data.run.stats.captures));
      body = `<div class="panel race"><div><div class="eyebrow gold">Course lancée par ${esc(race.by)} · ${ago(race.startedAt)}</div>
          <div class="row" style="margin-top:10px">${race.starters.map(st => `<div class="rs"><img class="av" src="${icon(st.champ)}"><b>${esc(cname(st.champ))}</b><span>${esc(st.build)}</span></div>`).join('')}</div></div>
        <div class="col">${mine ? `<button class="btn" data-act="selectRun" data-id="${mine.id}">Voir ma run</button>` : '<button class="btn primary" data-act="joinRace">Rejoindre la course</button>'}
          <button class="btn sm ghost" data-act="startRace" data-confirm="Relancer une nouvelle course ? L'actuelle sera remplacée pour tout le groupe.">Nouvelle course</button></div></div>
        <div class="eyebrow gold" style="margin:16px 0 10px">Classement de la course</div>
        <div class="panel" style="padding:6px 10px">${lbTable(inRace, 'race')}</div>
        ${waiting.length ? `<div class="muted" style="margin-top:10px;font-size:12px">Pas encore inscrits : ${waiting.map(p => esc(p.name)).join(', ')}</div>` : ''}`;
    }
  } else {
    const c = g.coop;
    const local = c && S.data.runs.find(x => x.id === c.id);
    const runningCoop = c && ['active', 'paused', 'choosing'].includes(c.status);
    body = !runningCoop ? `<div class="panel center"><div class="eyebrow gold">${c ? 'La run coop #' + c.number + ' est terminée' : 'Aucune run coop'}</div>
        <p class="muted">Lancez une run partagée : vous choisirez ensemble un starter, puis chaque game de n'importe qui comptera pour l'équipe commune.</p>
        <button class="btn primary" data-act="startCoop">Lancer une run coop</button></div>`
      : `<div class="panel race"><div><div class="eyebrow gold">Run coop #${c.number} · ${{ active: 'en cours', paused: 'en pause', choosing: 'choix du starter' }[c.status]}</div>
          <div class="row" style="margin-top:10px;gap:6px">${c.team.map(u => `<img class="av" title="${esc(c.roster[u].name)}" src="${icon(c.roster[u].champ)}">`).join('') || '<span class="dim">Starter à choisir</span>'}</div>
          <div class="muted" style="margin-top:8px">${c.stats.wins} victoires · ${c.stats.losses} morts · ${c.stats.captures} captures</div></div>
        <div class="col"><button class="btn primary" data-act="openCoop">Ouvrir la run</button></div></div>`;
    body += `<div class="eyebrow gold" style="margin:16px 0 10px">Membres</div><div class="panel" style="padding:6px 10px">${lbTable(players, 'coop')}</div>`;
  }
  return `<div class="section-h"><div><div class="eyebrow red">Groupe · mode ${mode.name}</div><h1>${esc(g.name)}</h1></div>
      <div class="row"><span class="conn ${M.live ? 'ok' : ''}">${M.live ? 'Temps réel actif' : 'Connexion…'}</span>
        <span class="code">Code : <b>${g.code}</b></span>
        <button class="btn sm" data-act="copyInvite">Copier l'invitation</button>
        <button class="btn sm ghost" data-act="multiLeave">Quitter</button></div></div>
    ${M.error ? `<div class="banner dead"><div class="ico">!</div><div><b>Erreur</b><div class="muted">${esc(M.error)}</div></div></div>` : ''}
    ${body}`;
}

document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-act]');
  if (!t) return;
  const a = t.dataset.act;
  const val = id => { const fm = document.getElementById(id); const o = {}; if (fm) for (const el of fm.querySelectorAll('input,select')) o[el.name] = el.value; return o; };
  try {
    switch (a) {
      case 'copySql': await act('copy', { text: ui.sql }); toast('Script SQL copié'); break;
      case 'multiSetup': t.disabled = true; await act('multiSetup', val('msetup')); toast('Serveur connecté !'); break;
      case 'multiReset': if (confirm('Déconnecter ce serveur ?')) await act('multiReset'); break;
      case 'newMode': ui.newMode = t.dataset.v; render(); break;
      case 'multiCreate': t.disabled = true; await act('multiCreate', { name: val('mcreate').name, mode: ui.newMode }); toast('Groupe créé ! Copie l\'invitation pour tes amis.'); break;
      case 'multiJoin': t.disabled = true; await act('multiJoin', val(t.dataset.form)); toast('Groupe rejoint !'); break;
      case 'multiLeave': if (confirm('Quitter ce groupe ?')) await act('multiLeave'); break;
      case 'copyInvite': { const code = await act('multiInvite'); await act('copy', { text: code }); toast("Code d'invitation copié : envoie-le à tes amis"); break; }
      case 'lbSort': ui.lbSort = t.dataset.v; render(); break;
      case 'startRace': if (!t.dataset.confirm || confirm(t.dataset.confirm)) { await act('startRace'); toast('Course lancée pour tout le groupe !'); } break;
      case 'joinRace': if (!run() || !['active', 'paused'].includes(run().status) || confirm('Ta run actuelle sera archivée pour rejoindre la course. Continuer ?')) { await act('joinRace'); ui.tab = 'aventure'; render(); } break;
      case 'startCoop': await act('startCoop'); ui.tab = 'aventure'; render(); break;
      case 'openCoop': await act('selectCoop'); ui.tab = 'aventure'; render(); break;
    }
  } catch { if (t) t.disabled = false; }
});
