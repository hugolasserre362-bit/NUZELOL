/* NuzLoL – overlay en jeu : champion joué, K/D/A, champions achevés et chance de capture. */
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

window.api.onTracker(d => {
  const icon = id => `https://ddragon.leagueoflegends.com/cdn/${d.version}/img/champion/${id}.png`;
  const s = d.scores || { kills: 0, deaths: 0, assists: 0 };
  const ratio = ((s.kills + s.assists) / Math.max(1, s.deaths)).toFixed(1);
  const min = Math.floor((d.duration || 0) / 60), sec = String((d.duration || 0) % 60).padStart(2, '0');

  let foot, warn = false;
  if (!d.runActive) { foot = 'Aucune run en cours'; warn = true; }
  else if (d.paused) { foot = 'Run en pause : cette game ne compte pas'; warn = true; }
  else if (!d.inTeam) { foot = '⚠ Champion hors équipe : game non comptée'; warn = true; }
  else foot = `Capture si victoire · ${d.mode === 'one' ? '1 tentative au choix' : '1 tentative par champion'}`;

  const rows = d.kills.length ? d.kills.map(k => `<div class="k"><img src="${icon(k.champ)}">
      <div class="nm">${esc(k.name)}<small>×${k.n}</small></div>
      ${k.owned ? '<div class="owned">Déjà dans l\'équipe</div>'
        : k.chance == null ? '<div class="owned">—</div>'
        : `<div class="bar"><i style="width:${k.chance}%"></i></div><div class="pct">${k.chance}%</div>`}</div>`).join('')
    : '<div class="empty">Aucun champion achevé pour l\'instant.</div>';

  document.getElementById('t').innerHTML = `<div class="card" style="position:relative">
    ${d.demo ? '<div class="demo">APERÇU</div>' : ''}
    <div class="head"><img src="${icon(d.champion)}">
      <div class="who"><b>${esc(d.name)}</b>${d.level ? `<span class="lv">Nv ${d.level}</span>` : ''}
        <div class="kda">${s.kills} / <span class="d">${s.deaths}</span> / ${s.assists}<span class="r">${ratio} KDA</span><span class="t">${min}:${sec}</span></div></div>
      ${d.demo ? '' : '<div class="brand">NUZLOL</div>'}</div>
    <div class="sec">Kills capturables</div>
    ${rows}
    <div class="foot ${warn ? 'warn' : ''}">${foot}</div>
  </div>`;
});
