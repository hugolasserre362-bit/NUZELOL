//! Données champions via Data Dragon (CDN officiel Riot), avec cache local.
use crate::util::*;
use rand::seq::SliceRandom;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

const CDN: &str = "https://ddragon.leagueoflegends.com";
const LANG: &str = "fr_FR";

pub struct Champs {
    pub version: String,
    pub list: Vec<Value>,
    pub by_id: HashMap<String, usize>,
    pub by_key: HashMap<String, usize>,
    by_lower: HashMap<String, usize>,
}

impl Champs {
    pub fn get(&self, id: &str) -> Option<&Value> {
        self.by_id.get(id).map(|&i| &self.list[i])
    }
    pub fn by_key(&self, key: &str) -> Option<&Value> {
        self.by_key.get(key).map(|&i| &self.list[i])
    }
    pub fn name(&self, id: &str) -> String {
        self.get(id).map(|c| s(&c["name"]).to_string()).unwrap_or_else(|| id.to_string())
    }
}

async fn get_json(http: &reqwest::Client, url: &str) -> R<Value> {
    let r = http.get(url).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {} {url}", r.status().as_u16()));
    }
    r.json().await.map_err(|e| e.to_string())
}

/// Clé de tri proche de localeCompare('fr') : sans accents ni casse.
fn collate(name: &str) -> String {
    name.chars()
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            'à' | 'â' | 'ä' | 'á' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' | 'í' => 'i',
            'ô' | 'ö' | 'ó' => 'o',
            'ù' | 'û' | 'ü' | 'ú' => 'u',
            'ç' => 'c',
            c => c,
        })
        .collect()
}

fn alnum_lower(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

fn index(version: String, data: &Value) -> Champs {
    let mut list: Vec<Value> = data
        .as_object()
        .map(|o| {
            o.values()
                .map(|c| json!({ "id": c["id"], "key": c["key"], "name": c["name"], "title": c["title"], "tags": c["tags"], "info": c["info"] }))
                .collect()
        })
        .unwrap_or_default();
    list.sort_by_cached_key(|c| collate(s(&c["name"])));
    let (mut by_id, mut by_key, mut by_lower) = (HashMap::new(), HashMap::new(), HashMap::new());
    for (i, c) in list.iter().enumerate() {
        let (id, name) = (s(&c["id"]), s(&c["name"]));
        by_id.insert(id.to_string(), i);
        by_key.insert(s(&c["key"]).to_string(), i);
        by_lower.insert(id.to_lowercase(), i);
        by_lower.insert(name.to_lowercase(), i);
        by_lower.insert(alnum_lower(name), i);
    }
    Champs { version, list, by_id, by_key, by_lower }
}

pub async fn load_champions(http: &reqwest::Client, cache_dir: &Path) -> R<Champs> {
    let cache_file = cache_dir.join("champions.json");
    let cached: Option<Value> = std::fs::read_to_string(&cache_file).ok().and_then(|t| serde_json::from_str(&t).ok());
    let from_cache = |c: &Value| index(s(&c["version"]).to_string(), &c["data"]);
    let fresh = async {
        let versions = get_json(http, &format!("{CDN}/api/versions.json")).await?;
        let v = s(&versions[0]).to_string();
        if let Some(c) = &cached {
            if s(&c["version"]) == v {
                return Ok(from_cache(c));
            }
        }
        let json = get_json(http, &format!("{CDN}/cdn/{v}/data/{LANG}/champion.json")).await?;
        let _ = std::fs::create_dir_all(cache_dir);
        let _ = std::fs::write(&cache_file, json!({ "version": v, "data": json["data"] }).to_string());
        Ok(index(v, &json["data"]))
    };
    match fresh.await {
        Ok(c) => Ok(c),
        Err(e) => cached.as_ref().map(from_cache).ok_or(e),
    }
}

fn detail_cache() -> &'static Mutex<HashMap<String, String>> {
    static C: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// Lore complet d'un champion (mis en cache en mémoire).
pub async fn get_lore(http: &reqwest::Client, version: &str, id: &str) -> R<String> {
    if let Some(l) = detail_cache().lock().unwrap().get(id) {
        return Ok(l.clone());
    }
    let json = get_json(http, &format!("{CDN}/cdn/{version}/data/{LANG}/champion/{id}.json")).await?;
    let c = &json["data"][id];
    let lore = if truthy(&c["lore"]) { s(&c["lore"]) } else { s(&c["blurb"]) }.to_string();
    detail_cache().lock().unwrap().insert(id.to_string(), lore.clone());
    Ok(lore)
}

/// Extrait court du lore officiel : 1 à 2 phrases, ~220 caractères max.
pub fn lore_line(lore: &str) -> String {
    static TAGS: OnceLock<Regex> = OnceLock::new();
    static WS: OnceLock<Regex> = OnceLock::new();
    static SENT: OnceLock<Regex> = OnceLock::new();
    static TAIL: OnceLock<Regex> = OnceLock::new();
    let tags = TAGS.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    let ws = WS.get_or_init(|| Regex::new(r"\s+").unwrap());
    let sent = SENT.get_or_init(|| Regex::new(r"[^.!?…]+[.!?…]+").unwrap());
    let tail = TAIL.get_or_init(|| Regex::new(r"\s+\S*$").unwrap());

    let clean = ws.replace_all(&tags.replace_all(lore, " "), " ").trim().to_string();
    let mut sentences: Vec<&str> = sent.find_iter(&clean).map(|m| m.as_str()).collect();
    if sentences.is_empty() {
        sentences.push(&clean);
    }
    let len = |x: &str| x.encode_utf16().count();
    let mut out = sentences[0].to_string();
    if let Some(s2) = sentences.get(1) {
        if len(&out) + len(s2) <= 220 {
            out.push_str(s2);
        }
    }
    if len(&out) > 240 {
        let cut: String = out.chars().take(237).collect();
        out = tail.replace(&cut, "").to_string() + "…";
    }
    out.trim().to_string()
}

pub fn possible_builds(c: &Value) -> Vec<&'static str> {
    let ap = n(&c["info"]["magic"]) > n(&c["info"]["attack"]);
    let mut out: Vec<&'static str> = vec![];
    for tag in c["tags"].as_array().into_iter().flatten() {
        let b = match s(tag) {
            "Support" => "Support",
            "Mage" => "AP",
            "Marksman" => if ap { "AP" } else { "AD crit" },
            "Assassin" => if ap { "AP burst" } else { "AD létalité" },
            "Fighter" => if ap { "AP bruiser" } else { "Bruiser" },
            "Tank" => "Tank",
            _ => continue,
        };
        if !out.contains(&b) {
            out.push(b);
        }
    }
    if out.is_empty() {
        out.push(if ap { "AP" } else { "AD" });
    }
    out
}

pub fn pick_build(c: &Value) -> String {
    let b = possible_builds(c);
    // 70 % : build du rôle principal, sinon un build secondaire
    if b.len() == 1 || random() < 0.7 {
        return b[0].to_string();
    }
    b[1 + (random() * (b.len() - 1) as f64) as usize].to_string()
}

/// 3 champions avec des rôles principaux différents.
pub fn pick_starters(champs: &Champs) -> Vec<Value> {
    let mut shuffled: Vec<&Value> = champs.list.iter().collect();
    shuffled.shuffle(&mut rand::thread_rng());
    let mut out = vec![];
    let mut tags = vec![];
    for c in shuffled {
        let t = s(&c["tags"][0]).to_string();
        if tags.contains(&t) {
            continue;
        }
        tags.push(t);
        out.push(c.clone());
        if out.len() == 3 {
            break;
        }
    }
    out
}

pub fn resolve(champs: &Champs, raw: Option<&str>, display: Option<&str>) -> Option<String> {
    let hit = |k: &str| champs.by_lower.get(k).map(|&i| s(&champs.list[i]["id"]).to_string());
    if let Some(raw) = raw.filter(|r| !r.is_empty()) {
        let lower = raw.to_lowercase();
        let k = lower.strip_prefix("game_character_displayname_").unwrap_or(&lower);
        if let Some(id) = hit(k) {
            return Some(id);
        }
    }
    if let Some(d) = display.filter(|d| !d.is_empty()) {
        let d = d.to_lowercase();
        return hit(&d).or_else(|| hit(&alnum_lower(&d)));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lore_line_keeps_two_short_sentences() {
        let l = lore_line("<p>Première phrase.</p> Deuxième phrase ! Troisième.");
        assert_eq!(l, "Première phrase. Deuxième phrase !");
    }

    #[test]
    fn resolve_by_raw_and_display() {
        let data = json!({ "KSante": { "id": "KSante", "key": "897", "name": "K'Santé", "title": "", "tags": ["Tank"], "info": {} } });
        let c = index("1".into(), &data);
        assert_eq!(resolve(&c, Some("game_character_displayname_KSante"), None).as_deref(), Some("KSante"));
        assert_eq!(resolve(&c, None, Some("K'Santé")).as_deref(), Some("KSante"));
    }
}
