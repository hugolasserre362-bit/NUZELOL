//! Multijoueur NuzLoL via Supabase (base Postgres + temps réel).
//! Tables : nuz_groups (un groupe d'amis, son mode, la course ou la run coop) et nuz_players
//! (progression de chaque joueur). Accès direct à l'API REST (PostgREST) et au WebSocket Realtime.
use crate::bail;
use crate::util::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;
use tokio_tungstenite::tungstenite::Message;

pub const SQL: &str = r#"-- NuzLoL : à exécuter une seule fois dans Supabase > SQL Editor
create table if not exists public.nuz_groups (
  code text primary key,
  name text not null,
  mode text not null check (mode in ('ladder', 'race', 'coop')),
  owner text,
  race jsonb,
  coop jsonb,
  coop_version integer not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.nuz_players (
  group_code text not null references public.nuz_groups(code) on delete cascade,
  puuid text not null,
  name text,
  icon integer,
  data jsonb,
  updated_at timestamptz not null default now(),
  primary key (group_code, puuid)
);
alter table public.nuz_groups enable row level security;
alter table public.nuz_players enable row level security;
drop policy if exists "nuzlol groups" on public.nuz_groups;
drop policy if exists "nuzlol players" on public.nuz_players;
create policy "nuzlol groups" on public.nuz_groups for all to anon, authenticated using (true) with check (true);
create policy "nuzlol players" on public.nuz_players for all to anon, authenticated using (true) with check (true);
grant select, insert, update, delete on public.nuz_groups, public.nuz_players to anon, authenticated;
do $$ begin
  begin alter publication supabase_realtime add table public.nuz_groups; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.nuz_players; exception when duplicate_object then null; end;
end $$;
"#;

const ALPHA: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

fn gen_code() -> String {
    (0..6).map(|_| ALPHA[(random() * ALPHA.len() as f64) as usize] as char).collect()
}

pub enum MultiEvent {
    Change,
    Group(Value),
}

#[derive(Clone)]
pub struct Cfg {
    pub url: String,
    pub key: String,
}

#[derive(Default)]
struct St {
    cfg: Option<Cfg>,
    group: Option<Value>,
    players: Map<String, Value>,
    live: bool,
    error: Option<String>,
    pending: Option<Value>,
    timer: bool,
    last_sent: String,
    /// Incrémenté à chaque départ de groupe : arrête le temps réel et les envois en attente.
    gen: u64,
}

pub struct Multi {
    st: Mutex<St>,
    http: reqwest::Client,
    tx: UnboundedSender<MultiEvent>,
}

enum Method {
    Get,
    Post,
    Patch,
    Delete,
}

impl Multi {
    pub fn new(http: reqwest::Client, tx: UnboundedSender<MultiEvent>) -> Arc<Multi> {
        Arc::new(Multi { st: Mutex::new(St::default()), http, tx })
    }

    fn emit(&self, e: MultiEvent) {
        let _ = self.tx.send(e);
    }

    pub fn cfg(&self) -> Option<Cfg> {
        self.st.lock().unwrap().cfg.clone()
    }
    pub fn configured(&self) -> bool {
        self.st.lock().unwrap().cfg.is_some()
    }
    pub fn group(&self) -> Option<Value> {
        self.st.lock().unwrap().group.clone()
    }
    pub fn set_error(&self, e: String) {
        self.st.lock().unwrap().error = Some(e);
    }

    pub fn configure(&self, cfg: Option<Cfg>) {
        self.leave();
        let mut st = self.st.lock().unwrap();
        st.cfg = cfg.filter(|c| !c.url.trim().is_empty() && !c.key.trim().is_empty()).map(|c| Cfg {
            url: c.url.trim().trim_end_matches('/').to_string(),
            key: c.key.trim().to_string(),
        });
        st.error = None;
        drop(st);
        self.emit(MultiEvent::Change);
    }

    /// Requête PostgREST. Renvoie le JSON de la réponse (ou Null si vide).
    async fn rest(&self, method: Method, table: &str, query: &[(&str, String)], body: Option<Value>, prefer: Option<&str>) -> R<Value> {
        let Some(cfg) = self.cfg() else { bail!("Supabase non configuré") };
        let url = format!("{}/rest/v1/{table}", cfg.url);
        let mut req = match method {
            Method::Get => self.http.get(&url),
            Method::Post => self.http.post(&url),
            Method::Patch => self.http.patch(&url),
            Method::Delete => self.http.delete(&url),
        }
        .query(query)
        .header("apikey", &cfg.key)
        .bearer_auth(&cfg.key)
        .timeout(Duration::from_secs(15));
        if let Some(p) = prefer {
            req = req.header("Prefer", p);
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        let res = req.send().await.map_err(|e| format!("Serveur injoignable : {e}"))?;
        let ok = res.status().is_success();
        let text = res.text().await.unwrap_or_default();
        let v: Value = if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !ok {
            let msg = v["message"].as_str().map(String::from).unwrap_or_else(|| v.to_string());
            return Err(msg);
        }
        Ok(v)
    }

    pub async fn test(&self) -> R<()> {
        match self.rest(Method::Get, "nuz_groups", &[("select", "code".into()), ("limit", "1".into())], None, None).await {
            Ok(_) => Ok(()),
            Err(e) => {
                let l = e.to_lowercase();
                if l.contains("relation") || l.contains("does not exist") || l.contains("schema cache") {
                    bail!("Les tables NuzLoL n'existent pas encore : exécute le script SQL dans Supabase.");
                }
                Err(e)
            }
        }
    }

    pub async fn create_group(&self, name: &str, mode: &str, owner: &str) -> R<Value> {
        for _ in 0..4 {
            let body = json!({ "code": gen_code(), "name": name, "mode": mode, "owner": owner });
            match self.rest(Method::Post, "nuz_groups", &[("select", "*".into())], Some(body), Some("return=representation")).await {
                Ok(v) => return Ok(v[0].clone()),
                Err(e) if e.to_lowercase().contains("duplicate") => continue,
                Err(e) => return Err(e),
            }
        }
        bail!("Impossible de créer le groupe")
    }

    pub async fn fetch_group(&self, code: &str) -> R<Value> {
        let v = self.rest(Method::Get, "nuz_groups", &[("select", "*".into()), ("code", format!("eq.{code}"))], None, None).await?;
        match v.get(0) {
            Some(g) => Ok(g.clone()),
            None => bail!("Groupe introuvable : vérifie le code."),
        }
    }

    pub async fn join(self: &Arc<Self>, code: &str) -> R<Value> {
        if !self.configured() {
            bail!("Supabase non configuré");
        }
        let code = code.trim().to_uppercase();
        let g = self.fetch_group(&code).await?;
        let players = self.rest(Method::Get, "nuz_players", &[("select", "*".into()), ("group_code", format!("eq.{code}"))], None, None).await?;
        self.leave();
        let gen = {
            let mut st = self.st.lock().unwrap();
            st.group = Some(g.clone());
            st.players = players.as_array().into_iter().flatten().map(|p| (s(&p["puuid"]).to_string(), p.clone())).collect();
            st.last_sent.clear();
            st.gen
        };
        tauri::async_runtime::spawn(self.clone().realtime(gen, code));
        self.emit(MultiEvent::Group(g.clone()));
        self.emit(MultiEvent::Change);
        Ok(g)
    }

    pub fn leave(&self) {
        let mut st = self.st.lock().unwrap();
        st.gen += 1;
        st.group = None;
        st.players.clear();
        st.live = false;
        st.timer = false;
        st.pending = None;
    }

    /// Publie ma progression (regroupée : au plus une écriture toutes les 2 s).
    pub fn publish(self: &Arc<Self>, row: Option<Value>) {
        let Some(row) = row else { return };
        let mut st = self.st.lock().unwrap();
        if st.cfg.is_none() || st.group.is_none() {
            return;
        }
        if row.to_string() == st.last_sent && !truthy(&row["heartbeat"]) {
            return;
        }
        st.pending = Some(row);
        if st.timer {
            return;
        }
        st.timer = true;
        let gen = st.gen;
        drop(st);
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let (row, code) = {
                let mut st = me.st.lock().unwrap();
                if st.gen != gen {
                    return;
                }
                st.timer = false;
                let pending = st.pending.take();
                let (Some(mut row), Some(code)) = (pending, st.group.as_ref().map(|g| s(&g["code"]).to_string())) else { return };
                if let Some(o) = row.as_object_mut() {
                    o.remove("heartbeat");
                }
                st.last_sent = row.to_string();
                (row, code)
            };
            let body = json!({
                "group_code": code, "puuid": row["puuid"], "name": row["name"], "icon": row["icon"],
                "data": row["data"], "updated_at": iso_now()
            });
            if let Err(e) = me.rest(Method::Post, "nuz_players", &[], Some(body), Some("resolution=merge-duplicates,return=minimal")).await {
                let mut st = me.st.lock().unwrap();
                st.error = Some(e);
                st.last_sent.clear();
                drop(st);
                me.emit(MultiEvent::Change);
            }
        });
    }

    pub async fn remove_me(&self, puuid: &str) -> R<()> {
        let Some(g) = self.group() else { return Ok(()) };
        if puuid.is_empty() {
            return Ok(());
        }
        let q = [("group_code", format!("eq.{}", s(&g["code"]))), ("puuid", format!("eq.{puuid}"))];
        self.rest(Method::Delete, "nuz_players", &q, None, None).await.map(|_| ())
    }

    pub async fn update_group(&self, patch: Value) -> R<Value> {
        let Some(g) = self.group() else { bail!("Aucun groupe") };
        let q = [("select", "*".into()), ("code", format!("eq.{}", s(&g["code"])))];
        let v = self.rest(Method::Patch, "nuz_groups", &q, Some(patch), Some("return=representation")).await?;
        let Some(data) = v.get(0).cloned() else { bail!("Groupe introuvable : vérifie le code.") };
        self.st.lock().unwrap().group = Some(data.clone());
        self.emit(MultiEvent::Group(data.clone()));
        self.emit(MultiEvent::Change);
        Ok(data)
    }

    /// Modifie la run coop avec contrôle de version (si deux amis écrivent en même temps, on réessaie).
    pub async fn mutate_coop(&self, mut f: impl FnMut(Option<Value>) -> R<Value>) -> R<Value> {
        let Some(code) = self.group().map(|g| s(&g["code"]).to_string()) else { bail!("Aucun groupe") };
        for _ in 0..6 {
            let g = self.fetch_group(&code).await?;
            let coop = if g["coop"].is_null() { None } else { Some(g["coop"].clone()) };
            let next = f(coop)?;
            let ver = n(&g["coop_version"]);
            let q = [("select", "*".into()), ("code", format!("eq.{code}")), ("coop_version", format!("eq.{ver}"))];
            let body = json!({ "coop": next, "coop_version": num(ver + 1.0) });
            let v = self.rest(Method::Patch, "nuz_groups", &q, Some(body), Some("return=representation")).await?;
            if let Some(data) = v.get(0).cloned() {
                self.st.lock().unwrap().group = Some(data.clone());
                self.emit(MultiEvent::Group(data.clone()));
                self.emit(MultiEvent::Change);
                return Ok(data["coop"].clone());
            }
            tokio::time::sleep(Duration::from_millis(150 + (random() * 300.0) as u64)).await;
        }
        bail!("Conflit de synchronisation, réessaie.")
    }

    pub fn snapshot(&self) -> Value {
        let st = self.st.lock().unwrap();
        json!({
            "configured": st.cfg.is_some(),
            "url": st.cfg.as_ref().map(|c| c.url.clone()).unwrap_or_default(),
            "live": st.live, "error": st.error, "group": st.group,
            "players": st.players.values().cloned().collect::<Vec<_>>()
        })
    }

    fn alive(&self, gen: u64) -> bool {
        self.st.lock().unwrap().gen == gen
    }

    fn set_live(&self, gen: u64, live: bool, error: Option<&str>) {
        let mut st = self.st.lock().unwrap();
        if st.gen != gen {
            return;
        }
        st.live = live;
        match error {
            Some(e) => st.error = Some(e.into()),
            None if live => st.error = None,
            None => {}
        }
        drop(st);
        self.emit(MultiEvent::Change);
    }

    /// Abonnement Realtime (protocole Phoenix) aux changements du groupe, avec reconnexion.
    async fn realtime(self: Arc<Self>, gen: u64, code: String) {
        let mut backoff = 2u64;
        while self.alive(gen) {
            if let Err(e) = self.realtime_once(gen, &code).await {
                eprintln!("Temps réel : {e}");
            }
            if !self.alive(gen) {
                break;
            }
            self.set_live(gen, false, None);
            tokio::time::sleep(Duration::from_secs(backoff)).await;
            backoff = (backoff * 2).min(30);
        }
    }

    async fn realtime_once(&self, gen: u64, code: &str) -> R<()> {
        let Some(cfg) = self.cfg() else { return Ok(()) };
        let ws_url = format!(
            "{}/realtime/v1/websocket?apikey={}&vsn=1.0.0",
            cfg.url.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1),
            cfg.key
        );
        let (ws, _) = tokio_tungstenite::connect_async(ws_url).await.map_err(|e| e.to_string())?;
        let (mut tx, mut rx) = ws.split();
        let topic = format!("realtime:nuzlol-{code}");
        let join = json!({
            "topic": topic, "event": "phx_join", "ref": "1", "join_ref": "1",
            "payload": {
                "config": {
                    "broadcast": { "ack": false, "self": false }, "presence": { "key": "" }, "private": false,
                    "postgres_changes": [
                        { "event": "*", "schema": "public", "table": "nuz_players", "filter": format!("group_code=eq.{code}") },
                        { "event": "*", "schema": "public", "table": "nuz_groups", "filter": format!("code=eq.{code}") }
                    ]
                },
                "access_token": cfg.key
            }
        });
        tx.send(Message::Text(join.to_string().into())).await.map_err(|e| e.to_string())?;
        let mut beat = tokio::time::interval(Duration::from_secs(25));
        let mut stop = tokio::time::interval(Duration::from_secs(1));
        let mut seq = 1u64;
        loop {
            tokio::select! {
                _ = beat.tick() => {
                    seq += 1;
                    let hb = json!({ "topic": "phoenix", "event": "heartbeat", "payload": {}, "ref": seq.to_string() });
                    tx.send(Message::Text(hb.to_string().into())).await.map_err(|e| e.to_string())?;
                }
                _ = stop.tick() => {
                    if !self.alive(gen) {
                        let _ = tx.close().await;
                        return Ok(());
                    }
                }
                msg = rx.next() => {
                    let Some(msg) = msg else { bail!("connexion fermée") };
                    let msg = msg.map_err(|e| e.to_string())?;
                    if let Message::Text(t) = msg {
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            if s(&v["topic"]) == topic {
                                self.on_message(gen, &v)?;
                            }
                        }
                    }
                }
            }
        }
    }

    fn on_message(&self, gen: u64, v: &Value) -> R<()> {
        const RT_ERR: &str = "Temps réel indisponible (vérifie le script SQL).";
        let p = &v["payload"];
        match s(&v["event"]) {
            "phx_reply" if s(&v["ref"]) == "1" => {
                if s(&p["status"]) == "ok" {
                    self.set_live(gen, true, None);
                } else {
                    self.set_live(gen, false, Some(RT_ERR));
                    bail!("abonnement refusé");
                }
            }
            "system" if s(&p["status"]) == "error" => {
                self.set_live(gen, false, Some(RT_ERR));
                bail!("erreur du canal");
            }
            "phx_error" | "phx_close" => {
                self.set_live(gen, false, Some(RT_ERR));
                bail!("canal fermé");
            }
            "postgres_changes" => {
                let d = &p["data"];
                let kind = if truthy(&d["type"]) { s(&d["type"]) } else { s(&d["eventType"]) };
                let record = parse_jsonb(if d["record"].is_null() { &d["new"] } else { &d["record"] });
                let old = if d["old_record"].is_null() { &d["old"] } else { &d["old_record"] };
                let mut st = self.st.lock().unwrap();
                if st.gen != gen {
                    return Ok(());
                }
                let mut group_ev = None;
                match (s(&d["table"]), kind) {
                    ("nuz_players", "DELETE") => {
                        st.players.remove(s(&old["puuid"]));
                    }
                    ("nuz_players", _) => {
                        st.players.insert(s(&record["puuid"]).to_string(), record);
                    }
                    ("nuz_groups", "DELETE") => {
                        drop(st);
                        self.leave();
                        self.set_error("Le groupe a été supprimé.".into());
                        self.emit(MultiEvent::Change);
                        return Ok(());
                    }
                    ("nuz_groups", _) => {
                        st.group = Some(record.clone());
                        group_ev = Some(record);
                    }
                    _ => {}
                }
                drop(st);
                if let Some(g) = group_ev {
                    self.emit(MultiEvent::Group(g));
                }
                self.emit(MultiEvent::Change);
            }
            _ => {}
        }
        Ok(())
    }
}

/// Les colonnes jsonb peuvent arriver sous forme de texte selon la version du serveur.
fn parse_jsonb(record: &Value) -> Value {
    let mut r = record.clone();
    for k in ["data", "race", "coop"] {
        if let Some(t) = r[k].as_str() {
            if let Ok(v) = serde_json::from_str(t) {
                r[k] = v;
            }
        }
    }
    r
}

fn iso_now() -> String {
    let ms = now() as i64;
    let (secs, milli) = (ms.div_euclid(1000), ms.rem_euclid(1000));
    let days = secs.div_euclid(86400);
    let sod = secs.rem_euclid(86400);
    // Conversion jours → date civile (algorithme de Howard Hinnant)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z", sod / 3600, sod % 3600 / 60, sod % 60)
}
