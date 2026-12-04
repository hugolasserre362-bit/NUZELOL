//! Surveille le client League of Legends (LCU) et la partie en cours (Live Client Data API).
//! Lecture seule : aucune action n'est envoyée au jeu.
use crate::app::App;
use crate::util::*;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone)]
struct Lcu {
    port: u16,
    token: String,
}

#[derive(Default)]
struct WState {
    lcu: Option<Lcu>,
    last_discover: f64,
    last_account: f64,
    last_rank: f64,
    game: Option<Value>,
    live_miss: u32,
    finalizing: bool,
}

pub struct Watcher {
    app: Arc<App>,
    http: reqwest::Client,
    st: Mutex<WState>,
}

fn norm(x: &Value) -> String {
    s(x).split('#').next().unwrap_or("").trim().to_lowercase()
}

fn read_lockfile(path: &std::path::Path) -> Option<Lcu> {
    let t = std::fs::read_to_string(path).ok()?;
    let parts: Vec<&str> = t.split(':').collect();
    let port = parts.get(2)?.parse().ok()?;
    let token = parts.get(3).filter(|p| !p.is_empty())?.to_string();
    Some(Lcu { port, token })
}

async fn process_cmdline() -> String {
    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    match tokio::time::timeout(Duration::from_secs(8), cmd.output()).await {
        Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

impl Watcher {
    pub fn new(app: Arc<App>) -> Arc<Watcher> {
        // Les deux API locales de Riot utilisent un certificat auto-signé sur 127.0.0.1.
        let http = reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true)
            .build()
            .expect("client HTTP");
        Arc::new(Watcher { app, http, st: Mutex::new(WState::default()) })
    }

    async fn get(&self, port: u16, path: &str, token: Option<&str>, timeout_ms: u64) -> R<Value> {
        let mut req = self
            .http
            .get(format!("https://127.0.0.1:{port}{path}"))
            .header("Accept", "application/json")
            .timeout(Duration::from_millis(timeout_ms));
        if let Some(t) = token {
            req = req.basic_auth("riot", Some(t));
        }
        let res = req.send().await.map_err(|e| e.to_string())?;
        if res.status().as_u16() >= 400 {
            return Err(format!("HTTP {}", res.status().as_u16()));
        }
        let text = res.text().await.map_err(|e| e.to_string())?;
        if text.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }

    async fn lcu_get(&self, path: &str) -> R<Value> {
        let Some(l) = self.st.lock().unwrap().lcu.clone() else { return Err("LCU absent".into()) };
        self.get(l.port, path, Some(&l.token), 2000).await
    }

    async fn test(&self, l: &Lcu) -> bool {
        self.get(l.port, "/lol-gameflow/v1/gameflow-phase", Some(&l.token), 1500).await.is_ok()
    }

    pub fn start(self: Arc<Self>) {
        tauri::async_runtime::spawn(async move {
            let mut last = String::new();
            loop {
                let _ = self.tick_lcu().await;
                self.clone().tick_live().await;
                let cur = self.app.status.lock().unwrap().to_string();
                if cur != last {
                    last = cur;
                    self.app.on_status();
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
    }

    fn set_status(&self, key: &str, v: Value) {
        self.app.status.lock().unwrap()[key] = v;
    }

    async fn discover(&self) -> Option<Lcu> {
        self.st.lock().unwrap().last_discover = now();
        for f in ["C:\\Riot Games\\League of Legends\\lockfile", "D:\\Riot Games\\League of Legends\\lockfile"] {
            if let Some(l) = read_lockfile(f.as_ref()) {
                if self.test(&l).await {
                    return Some(l);
                }
            }
        }
        let cmd = process_cmdline().await;
        let cap = |re: &str| Regex::new(re).unwrap().captures(&cmd).map(|c| c[1].to_string());
        if let (Some(port), Some(token)) = (cap(r"--app-port=(\d+)"), cap(r"--remoting-auth-token=([\w-]+)")) {
            if let Ok(port) = port.parse() {
                let l = Lcu { port, token };
                if self.test(&l).await {
                    return Some(l);
                }
            }
        }
        if let Some(dir) = cap(r#"--install-directory=([^"]+?)(?:"|\s--)"#) {
            if let Some(l) = read_lockfile(&std::path::Path::new(dir.trim()).join("lockfile")) {
                if self.test(&l).await {
                    return Some(l);
                }
            }
        }
        None
    }

    async fn tick_lcu(&self) -> R<()> {
        let has_lcu = self.st.lock().unwrap().lcu.is_some();
        if !has_lcu {
            self.set_status("lcu", json!(false));
            if now() - self.st.lock().unwrap().last_discover < 8000.0 {
                return Ok(());
            }
            let Some(l) = self.discover().await else { return Ok(()) };
            self.st.lock().unwrap().lcu = Some(l);
        }
        let phase = match self.lcu_get("/lol-gameflow/v1/gameflow-phase").await {
            Ok(p) => p,
            Err(_) => {
                self.st.lock().unwrap().lcu = None;
                let mut st = self.app.status.lock().unwrap();
                st["lcu"] = json!(false);
                st["phase"] = Value::Null;
                return Ok(());
            }
        };
        let (prev_phase, has_account) = {
            let mut st = self.app.status.lock().unwrap();
            let prev = std::mem::replace(&mut st["phase"], phase.clone());
            st["lcu"] = json!(true);
            (prev, truthy(&st["account"]))
        };

        if !has_account || now() - self.st.lock().unwrap().last_account > 60000.0 {
            self.st.lock().unwrap().last_account = now();
            if let Ok(sm) = self.lcu_get("/lol-summoner/v1/current-summoner").await {
                let region = match self.lcu_get("/riotclient/region-locale").await {
                    Ok(rl) if truthy(&rl["webRegion"]) => s(&rl["webRegion"]).to_string(),
                    Ok(rl) => s(&rl["region"]).to_string(),
                    Err(_) => String::new(),
                };
                let game_name = if truthy(&sm["gameName"]) { sm["gameName"].clone() } else { sm["displayName"].clone() };
                self.set_status(
                    "account",
                    json!({
                        "puuid": sm["puuid"], "gameName": game_name, "tagLine": s(&sm["tagLine"]), "region": region.to_uppercase(),
                        "profileIconId": sm["profileIconId"], "summonerLevel": sm["summonerLevel"]
                    }),
                );
            }
        }

        let endish = matches!(s(&phase), "None" | "Lobby" | "EndOfGame");
        if now() - self.st.lock().unwrap().last_rank > 60000.0 || (!jeq(&prev_phase, &phase) && endish) {
            self.st.lock().unwrap().last_rank = now();
            if let Ok(stats) = self.lcu_get("/lol-ranked/v1/current-ranked-stats").await {
                let q = &stats["queueMap"]["RANKED_SOLO_5x5"];
                if truthy(q) {
                    let tier = s(&q["tier"]);
                    let div = s(&q["division"]);
                    let rank = json!({
                        "tier": if !tier.is_empty() && tier != "NONE" { tier } else { "UNRANKED" },
                        "division": if !div.is_empty() && div != "NA" { div } else { "" },
                        "lp": num(n(&q["leaguePoints"])), "provisional": truthy(&q["isProvisional"]),
                        "provRemaining": num(n(&q["provisionalGamesRemaining"])), "provTotal": num(n(&q["provisionalGameThreshold"]))
                    });
                    self.set_status("rank", rank.clone());
                    self.app.on_rank(&rank);
                }
            }
        }

        if s(&phase) == "ChampSelect" {
            let cs = match self.lcu_get("/lol-champ-select/v1/session").await {
                Ok(sess) => {
                    let me = sess["myTeam"].as_array().into_iter().flatten().find(|p| jeq(&p["cellId"], &sess["localPlayerCellId"]));
                    let key = me.map(|m| if truthy(&m["championId"]) { n(&m["championId"]) } else { n(&m["championPickIntent"]) }).unwrap_or(0.0);
                    let champ = if key != 0.0 { self.app.champ_by_key(&format!("{key}")) } else { None };
                    json!({ "champion": champ, "locked": me.map_or(false, |m| truthy(&m["championId"])) })
                }
                Err(_) => Value::Null,
            };
            self.set_status("champSelect", cs);
        } else {
            self.set_status("champSelect", Value::Null);
        }

        let need_queue = s(&phase) == "InProgress" && self.st.lock().unwrap().game.as_ref().map_or(false, |g| !truthy(&g["queueType"]));
        if need_queue {
            if let Ok(sess) = self.lcu_get("/lol-gameflow/v1/session").await {
                if let Some(g) = self.st.lock().unwrap().game.as_mut() {
                    g["queueType"] = sess["gameData"]["queue"]["type"].clone();
                    if !truthy(&g["gameId"]) {
                        g["gameId"] = sess["gameData"]["gameId"].clone();
                    }
                }
            }
        }
        Ok(())
    }

    async fn tick_live(self: Arc<Self>) {
        if self.st.lock().unwrap().finalizing {
            return;
        }
        let data = self.get(2999, "/liveclientdata/allgamedata", None, 1500).await.unwrap_or(Value::Null);
        if !(truthy(&data["allPlayers"]) && truthy(&data["activePlayer"])) {
            self.set_status("live", json!(false));
            let mut st = self.st.lock().unwrap();
            if st.game.is_some() {
                st.live_miss += 1;
                if st.live_miss >= 3 {
                    st.finalizing = true;
                    drop(st);
                    // La partie est finie : l'overlay disparaît sans attendre les stats de fin de partie.
                    self.set_status("liveGame", Value::Null);
                    tauri::async_runtime::spawn(self.clone().finalize());
                }
            }
            return;
        }
        self.set_status("live", json!(true));
        let mut st = self.st.lock().unwrap();
        st.live_miss = 0;
        let g = st.game.get_or_insert_with(|| json!({ "start": num(now()), "kills": {}, "result": null }));

        let ap = &data["activePlayer"];
        let me_name = if truthy(&ap["riotId"]) { &ap["riotId"] } else { &ap["summonerName"] };
        let players = data["allPlayers"].as_array().cloned().unwrap_or_default();
        let matches = |p: &Value, name: &Value| ["riotId", "riotIdGameName", "summonerName"].iter().any(|k| truthy(&p[*k]) && norm(&p[*k]) == norm(name));
        let Some(me) = players.iter().find(|p| matches(p, me_name)) else { return };
        let resolve = |p: &Value| self.app.resolve_champ(p["rawChampionName"].as_str(), p["championName"].as_str());
        if let Some(c) = resolve(me) {
            g["champion"] = json!(c);
        }
        g["gameMode"] = data["gameData"]["gameMode"].clone();
        g["duration"] = num(js_round(n(&data["gameData"]["gameTime"])));
        let mut kills = Map::new();
        for ev in data["events"]["Events"].as_array().into_iter().flatten() {
            if s(&ev["EventName"]) == "ChampionKill" && norm(&ev["KillerName"]) == norm(me_name) {
                if let Some(v) = players.iter().find(|p| matches(p, &ev["VictimName"])) {
                    if v["team"] != me["team"] {
                        if let Some(id) = resolve(v) {
                            let c = n(kills.get(&id).unwrap_or(&Value::Null)) + 1.0;
                            kills.insert(id, num(c));
                        }
                    }
                }
            }
            if s(&ev["EventName"]) == "GameEnd" {
                let win = s(&ev["Result"]).to_lowercase().contains("win");
                g["result"] = json!(if win { "win" } else { "loss" });
            }
        }
        g["kills"] = Value::Object(kills.clone());
        let sc = &me["scores"];
        let live = json!({
            "champion": g["champion"], "kills": kills, "duration": g["duration"], "gameMode": g["gameMode"],
            "level": if truthy(&me["level"]) { me["level"].clone() } else { Value::Null },
            "scores": { "kills": num(n(&sc["kills"])), "deaths": num(n(&sc["deaths"])), "assists": num(n(&sc["assists"])), "creepScore": num(n(&sc["creepScore"])) }
        });
        drop(st);
        self.set_status("liveGame", live);
    }

    async fn finalize(self: Arc<Self>) {
        let mut g = self.st.lock().unwrap().game.clone().unwrap_or(Value::Null);
        let tries = if truthy(&g["result"]) { 3 } else { 20 };
        for _ in 0..tries {
            if self.st.lock().unwrap().lcu.is_none() {
                break;
            }
            if let Ok(eog) = self.lcu_get("/lol-end-of-game/v1/eog-stats-block").await {
                if truthy(&eog["gameId"]) && (!truthy(&g["gameId"]) || jeq(&eog["gameId"], &g["gameId"])) {
                    let mine = eog["teams"].as_array().into_iter().flatten().find(|t| truthy(&t["isPlayerTeam"]));
                    if let Some(m) = mine {
                        if !truthy(&g["result"]) {
                            g["result"] = json!(if truthy(&m["isWinningTeam"]) { "win" } else { "loss" });
                        }
                    }
                    if truthy(&eog["gameLength"]) {
                        g["duration"] = eog["gameLength"].clone();
                    }
                    if !truthy(&g["queueType"]) {
                        g["queueType"] = eog["queueType"].clone();
                    }
                    if !truthy(&g["gameId"]) {
                        g["gameId"] = eog["gameId"].clone();
                    }
                    if truthy(&eog["gameEndedInEarlySurrender"]) {
                        g["remake"] = json!(true);
                    }
                    break;
                }
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        if truthy(&g["champion"]) {
            let account = self.app.status.lock().unwrap()["account"].clone();
            let or_null = |v: &Value| if truthy(v) { v.clone() } else { Value::Null };
            let game_id = if truthy(&g["gameId"]) { g["gameId"].clone() } else { json!(format!("local-{}", n(&g["start"]))) };
            let ev = json!({
                "gameId": game_id, "champion": g["champion"], "result": g["result"], "kills": g["kills"],
                "queueType": or_null(&g["queueType"]), "gameMode": or_null(&g["gameMode"]), "duration": g["duration"],
                "remake": truthy(&g["remake"]), "puuid": account["puuid"], "account": account, "source": "auto"
            });
            let app = self.app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = app.handle_game(ev).await {
                    eprintln!("{e}");
                }
            });
        }
        {
            let mut st = self.st.lock().unwrap();
            st.game = None;
            st.live_miss = 0;
            st.finalizing = false;
        }
        self.set_status("liveGame", Value::Null);
    }
}
