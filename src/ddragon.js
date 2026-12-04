// Données champions via Data Dragon (CDN officiel Riot), avec cache local.
const fs = require('fs');
const path = require('path');

const CDN = 'https://ddragon.leagueoflegends.com';
const LANG = 'fr_FR';

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

function index(version, data) {
  const list = Object.values(data).map(c => ({ id: c.id, key: c.key, name: c.name, title: c.title, tags: c.tags, info: c.info }));
  list.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const byId = {}, byKey = {}, byLower = {};
  for (const c of list) {
    byId[c.id] = c; byKey[c.key] = c;
    byLower[c.id.toLowerCase()] = c;
    byLower[c.name.toLowerCase()] = c;
    byLower[c.name.toLowerCase().replace(/[^a-z0-9]/g, '')] = c;
  }
  return { version, list, byId, byKey, byLower };
}

async function loadChampions(cacheDir) {
  const cacheFile = path.join(cacheDir, 'champions.json');
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  try {
    const versions = await getJson(`${CDN}/api/versions.json`);
    const v = versions[0];
    if (cached && cached.version === v) return index(cached.version, cached.data);
    const json = await getJson(`${CDN}/cdn/${v}/data/${LANG}/champion.json`);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ version: v, data: json.data }));
    return index(v, json.data);
  } catch (e) {
    if (cached) return index(cached.version, cached.data);
    throw e;
  }
}

const detailCache = {};
async function getDetail(version, id) {
  if (detailCache[id]) return detailCache[id];
  const json = await getJson(`${CDN}/cdn/${version}/data/${LANG}/champion/${id}.json`);
  const c = json.data[id];
  detailCache[id] = { lore: c.lore || c.blurb || '', title: c.title };
  return detailCache[id];
}

// Extrait court du lore officiel : 1 à 2 phrases, ~220 caractères max.
function loreLine(lore) {
  const clean = String(lore || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const sentences = clean.match(/[^.!?…]+[.!?…]+/g) || [clean];
  let out = sentences[0] || '';
  if (sentences[1] && (out + sentences[1]).length <= 220) out += sentences[1];
  if (out.length > 240) out = out.slice(0, 237).replace(/\s+\S*$/, '') + '…';
  return out.trim();
}

function possibleBuilds(c) {
  const ap = c.info.magic > c.info.attack;
  const out = [];
  for (const tag of c.tags) {
    let b;
    if (tag === 'Support') b = 'Support';
    else if (tag === 'Mage') b = 'AP';
    else if (tag === 'Marksman') b = ap ? 'AP' : 'AD crit';
    else if (tag === 'Assassin') b = ap ? 'AP burst' : 'AD létalité';
    else if (tag === 'Fighter') b = ap ? 'AP bruiser' : 'Bruiser';
    else if (tag === 'Tank') b = 'Tank';
    if (b && !out.includes(b)) out.push(b);
  }
  if (!out.length) out.push(ap ? 'AP' : 'AD');
  return out;
}

function pickBuild(c) {
  const b = possibleBuilds(c);
  // 70 % : build du rôle principal, sinon un build secondaire
  if (b.length === 1 || Math.random() < 0.7) return b[0];
  return b[1 + Math.floor(Math.random() * (b.length - 1))];
}

function pickStarters(champs) {
  // 3 champions avec des rôles principaux différents
  const shuffled = [...champs.list].sort(() => Math.random() - 0.5);
  const out = [], tags = new Set();
  for (const c of shuffled) {
    if (tags.has(c.tags[0])) continue;
    tags.add(c.tags[0]); out.push(c);
    if (out.length === 3) break;
  }
  return out;
}

function resolve(champs, raw, display) {
  if (raw) {
    const k = String(raw).replace(/^game_character_displayname_/i, '').toLowerCase();
    if (champs.byLower[k]) return champs.byLower[k].id;
  }
  if (display) {
    const d = String(display).toLowerCase();
    if (champs.byLower[d]) return champs.byLower[d].id;
    const d2 = d.replace(/[^a-z0-9]/g, '');
    if (champs.byLower[d2]) return champs.byLower[d2].id;
  }
  return null;
}

module.exports = { loadChampions, getDetail, loreLine, possibleBuilds, pickBuild, pickStarters, resolve };
