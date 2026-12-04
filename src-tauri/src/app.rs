//! Cœur de l'application : état, actions de l'interface, overlay en jeu et multijoueur.
use crate::bail;
use crate::ddragon::{self as dd, Champs};
use crate::multi::{self, Cfg, Multi, MultiEvent};
use crate::rules;
use crate::store::Store;
use crate::util::*;
use base64::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const TRACKER_W: f64 = 320.0;
const TRACKER_H: f64 = 440.0;
const INVITE: &str = "NUZ1-";

pub struct App {
    pub handle: AppHandle,
    pub store: Mutex<Store>,
    pub champs: RwLock<Option<Arc<Champs>>>,
    /// Statut du client LoL (mis à jour par le watcher).
    pub status: Mutex<Value>,
    pub multi: Arc<Multi>,
    pub http: reqwest::Client,
    pub data_dir: PathBuf,
    demo_until: Mutex<f64>,
    /// Mise à jour disponible : { version, notes, installing } ou null.
    update: Mutex<Value>,
}

/// Dossier de données : le même que la version Electron (%APPDATA%\NuzLoL), pour garder les runs.
fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("NUZLOL_DATA") {
        return PathBuf::from(d);
    }
    let base = std::env::var("APPDATA").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("."));
    base.join("NuzLoL")
}

/// Reprend les données de l'ancienne version (LoLocke) au premier lancement.
fn migrate_old_data(dir: &std::path::Path) {
    let target = dir.join("nuzlol-data.json");
    if target.exists() {
        return;
    }
    let Ok(appdata) = std::env::var("APPDATA") else { return };
    let old = PathBuf::from(appdata).join("LoLocke").join("lolocke-data.json");
    if old.exists() {
        let _ = std::fs::create_dir_all(dir);
        if let Err(e) = std::fs::copy(&old, &target) {
            eprintln!("Migration impossible : {e}");
        }
    }
}

impl App {
    pub fn init(handle: AppHandle) -> Arc<App> {
        let dir = data_dir();
        if std::env::var("NUZLOL_DATA").is_err() {
            migrate_old_data(&dir);
        }
        let store = Store::open(dir.join("nuzlol-data.json"));
        let http = reqwest::Client::builder().user_agent("NuzLoL").build().expect("client HTTP");
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let app = Arc::new(App {
            handle,
            store: Mutex::new(store),
            champs: RwLock::new(None),
            status: Mutex::new(json!({ "lcu": false, "live": false, "phase": null, "account": null, "champSelect": null, "liveGame": null, "rank": null })),
            multi: Multi::new(http.clone(), tx),
            http,
            data_dir: dir,
            demo_until: Mutex::new(0.0),
            update: Mutex::new(Value::Null),
        });
        let a = app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(ev) = rx.recv().await {
                match ev {
                    MultiEvent::Change => a.push(),
                    MultiEvent::Group(g) => a.on_group(&g),
                }
            }
        });
        app
    }

    /* ---------- Fenêtres ---------- */
    pub fn create_windows(self: &Arc<Self>) -> tauri::Result<()> {
        let main = WebviewWindowBuilder::new(&self.handle, "main", WebviewUrl::App("index.html".into()))
            .title("NuzLoL")
            .inner_size(1320.0, 860.0)
            .min_inner_size(1100.0, 720.0)
            .background_color(tauri::window::Color(1, 10, 19, 255))
            .center()
            .build()?;
        let handle = self.handle.clone();
        main.on_window_event(move |e| match e {
            tauri::WindowEvent::Focused(true) => {
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.request_user_attention(None);
                }
            }
            tauri::WindowEvent::CloseRequested { .. } => handle.exit(0),
            _ => {}
        });

        let tracker = WebviewWindowBuilder::new(&self.handle, "tracker", WebviewUrl::App("tracker.html".into()))
            .title("NuzLoL – overlay")
            .inner_size(TRACKER_W, TRACKER_H)
            .transparent(true)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .shadow(false)
            .focused(false)
            .visible(false)
            .build()?;
        let _ = tracker.set_ignore_cursor_events(true);
        overlay::make_non_activating(&tracker);
        Ok(())
    }

    fn tracker(&self) -> Option<WebviewWindow> {
        self.handle.get_webview_window("tracker")
    }

    /* ---------- État ---------- */
    fn account(&self) -> Value {
        self.status.lock().unwrap()["account"].clone()
    }

    pub fn champs(&self) -> Option<Arc<Champs>> {
        self.champs.read().unwrap().clone()
    }

    fn champ_name(&self) -> impl Fn(&str) -> String {
        let c = self.champs();
        move |id: &str| c.as_ref().map(|c| c.name(id)).unwrap_or_else(|| id.to_string())
    }

    pub fn resolve_champ(&self, raw: Option<&str>, display: Option<&str>) -> Option<String> {
        self.champs().and_then(|c| dd::resolve(&c, raw, display))
    }

    pub fn champ_by_key(&self, key: &str) -> Option<String> {
        self.champs().and_then(|c| c.by_key(key).map(|x| s(&x["id"]).to_string()))
    }

    fn prefs(&self) -> Value {
        self.store.lock().unwrap().data["prefs"].clone()
    }

    pub fn snapshot(&self) -> Value {
        let data = self.store.lock().unwrap().data.clone();
        let conn = self.status.lock().unwrap().clone();
        let mut m = self.multi.snapshot();
        m["me"] = self.account()["puuid"].clone();
        let update = self.update.lock().unwrap().clone();
        json!({ "data": data, "conn": conn, "multi": m, "update": update, "appVersion": self.handle.package_info().version.to_string() })
    }

    pub fn champions_payload(&self) -> Value {
        match self.champs() {
            None => Value::Null,
            Some(c) => json!({
                "version": c.version,
                "list": c.list.iter().map(|x| json!({ "id": x["id"], "key": x["key"], "name": x["name"], "title": x["title"], "tags": x["tags"] })).collect::<Vec<_>>()
            }),
        }
    }

    pub fn push(self: &Arc<Self>) {
        let _ = self.handle.emit("state", self.snapshot());
        self.update_tracker();
        self.multi.publish(self.player_row());
    }

    fn commit(self: &Arc<Self>) {
        self.store.lock().unwrap().save();
        self.push();
    }

    async fn make_entry(&self, champ_id: &str, origin: &str, build: Option<String>) -> R<Value> {
        let Some(champs) = self.champs() else { bail!("Données champions non chargées") };
        let Some(c) = champs.get(champ_id) else { bail!("Champion inconnu : {champ_id}") };
        let build = build.unwrap_or_else(|| dd::pick_build(c));
        let mut e = rules::new_entry(c, &build, origin);
        e["title"] = c["title"].clone();
        e["lore"] = json!(match dd::get_lore(&self.http, &champs.version, champ_id).await {
            Ok(l) => dd::lore_line(&l),
            Err(_) => String::new(),
        });
        Ok(e)
    }

    async fn make_entries(&self, list: Vec<(String, Option<String>)>) -> R<Vec<Value>> {
        let futs = list.iter().map(|(id, b)| self.make_entry(id, "starter", b.clone()));
        futures_util::future::try_join_all(futs).await
    }

    /* ---------- Modification d'une run (locale ou coop partagée) ---------- */
    fn apply_coop(self: &Arc<Self>, coop: &Value, mut select: bool) {
        if !truthy(coop) {
            return;
        }
        let rank = self.status.lock().unwrap()["rank"].clone();
        {
            let mut st = self.store.lock().unwrap();
            let idx = match st.run_idx(|r| jeq(&r["id"], &coop["id"])) {
                None => {
                    arr_mut(&mut st.data["runs"]).insert(0, coop.clone());
                    select = true;
                    0
                }
                Some(i) => {
                    let local = &mut st.data["runs"][i];
                    let keep = local["rank"].clone();
                    *local = coop.clone();
                    if truthy(&keep) {
                        local["rank"] = keep;
                    }
                    i
                }
            };
            if select {
                st.data["currentRunId"] = coop["id"].clone();
                if truthy(&rank) {
                    rules::update_rank(&mut st.data["runs"][idx], &rank);
                }
            }
        }
        self.commit();
    }

    /// `f` doit être synchrone : en coop elle peut être rejouée si un ami a écrit en même temps.
    async fn mutate_run<T>(self: &Arc<Self>, mut f: impl FnMut(&mut Value) -> R<T>) -> R<T> {
        let (coop, run_id) = {
            let st = self.store.lock().unwrap();
            let Some(run) = st.current() else { bail!("Aucune run sélectionnée") };
            (run["coop"].clone(), run["id"].clone())
        };
        if truthy(&coop) {
            let group_code = self.multi.group().map(|g| g["code"].clone());
            if group_code.as_ref() != Some(&coop) {
                bail!("Rejoins le groupe coop pour modifier cette run.");
            }
            let mut result = None;
            let new = self
                .multi
                .mutate_coop(|c| {
                    let Some(mut c) = c.filter(|c| jeq(&c["id"], &run_id)) else { bail!("Cette run coop n'existe plus.") };
                    result = Some(f(&mut c)?);
                    Ok(c)
                })
                .await?;
            self.apply_coop(&new, false);
            return result.ok_or_else(|| "Conflit de synchronisation, réessaie.".to_string());
        }
        let result = {
            let mut st = self.store.lock().unwrap();
            let Some(run) = st.current_mut() else { bail!("Aucune run sélectionnée") };
            f(run)
        };
        self.commit();
        result
    }

    pub async fn handle_game(self: &Arc<Self>, mut game: Value) -> R<()> {
        {
            let st = self.store.lock().unwrap();
            match st.current() {
                Some(r) if matches!(s(&r["status"]), "active" | "paused") => {}
                _ => return Ok(()),
            }
        }
        game["player"] = self.account()["gameName"].clone();
        let name = self.champ_name();
        let mut need_backup = false;
        self.mutate_run(|r| {
            if matches!(s(&r["status"]), "active" | "paused") {
                need_backup = rules::process_game(r, &game, &name);
            }
            Ok(())
        })
        .await?;
        if need_backup {
            let Some(champs) = self.champs() else { bail!("Données champions non chargées") };
            let alive: Vec<String> = {
                let st = self.store.lock().unwrap();
                st.current()
                    .and_then(|r| r["roster"].as_object().map(|o| o.values().map(|e| s(&e["champ"]).to_string()).collect()))
                    .unwrap_or_default()
            };
            let pool: Vec<&Value> = champs.list.iter().filter(|c| !alive.contains(&s(&c["id"]).to_string())).collect();
            if !pool.is_empty() {
                let id = s(&pool[(random() * pool.len() as f64) as usize]["id"]).to_string();
                let e = self.make_entry(&id, "backup", None).await?;
                self.mutate_run(|r| {
                    let nm = s(&e["name"]).to_string();
                    rules::add_to_roster(r, e.clone());
                    rules::log(r, "info", format!("Pick de secours : {nm} rejoint l'équipe."));
                    Ok(())
                })
                .await?;
            }
        }
        if let Some(w) = self.handle.get_webview_window("main") {
            if !w.is_focused().unwrap_or(true) {
                let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
            }
        }
        Ok(())
    }

    /* ---------- Événements du watcher ---------- */
    pub fn on_status(self: &Arc<Self>) {
        let acc = self.account();
        {
            let mut st = self.store.lock().unwrap();
            let mut changed = false;
            if let Some(run) = st.current_mut() {
                if truthy(&acc) && s(&run["status"]) != "archived" && !truthy(&run["coop"]) {
                    if !truthy(&run["account"]) {
                        run["account"] = acc.clone();
                        changed = true;
                    } else if jeq(&run["account"]["puuid"], &acc["puuid"]) && !jeq(&run["account"]["profileIconId"], &acc["profileIconId"]) {
                        run["account"]["profileIconId"] = acc["profileIconId"].clone();
                        changed = true;
                    }
                }
            }
            if changed {
                st.save();
            }
        }
        self.push();
    }

    pub fn on_rank(self: &Arc<Self>, rank: &Value) {
        let changed = {
            let mut st = self.store.lock().unwrap();
            match st.current_mut() {
                Some(run) if matches!(s(&run["status"]), "active" | "paused") => rules::update_rank(run, rank),
                _ => false,
            }
        };
        if changed {
            self.commit();
        }
    }

    /* ---------- Multijoueur ---------- */
    fn on_group(self: &Arc<Self>, g: &Value) {
        if s(&g["mode"]) == "coop" && truthy(&g["coop"]) {
            let exists = self.store.lock().unwrap().run_idx(|r| jeq(&r["id"], &g["coop"]["id"])).is_some();
            self.apply_coop(&g["coop"], !exists);
        }
    }

    fn group_run(&self) -> Option<Value> {
        let g = self.multi.group()?;
        let st = self.store.lock().unwrap();
        let runs = st.data["runs"].as_array()?;
        match s(&g["mode"]) {
            "coop" => runs.iter().find(|r| truthy(&g["coop"]) && jeq(&r["id"], &g["coop"]["id"])).cloned(),
            "race" => runs.iter().find(|r| truthy(&g["race"]) && truthy(&r["race"]) && jeq(&r["race"]["id"], &g["race"]["id"])).cloned(),
            _ => {
                let solo = |r: &Value| !truthy(&r["coop"]) && !truthy(&r["race"]);
                match st.current() {
                    Some(r) if solo(r) => Some(r.clone()),
                    cur => runs.iter().find(|r| solo(r) && matches!(s(&r["status"]), "active" | "paused")).or(cur).cloned(),
                }
            }
        }
    }

    fn player_row(&self) -> Option<Value> {
        let acc = self.account();
        if !truthy(&acc) || !truthy(&acc["puuid"]) || self.multi.group().is_none() {
            return None;
        }
        let run = self.group_run();
        let status = self.status.lock().unwrap().clone();
        let rk = if truthy(&status["rank"]) { merge(&status["rank"], &json!({ "alt": num(rules::altitude(&status["rank"])) })) } else { Value::Null };
        let lg = &status["liveGame"];
        let live = if truthy(lg) { json!({ "champion": lg["champion"], "scores": lg["scores"], "kills": lg["kills"] }) } else { Value::Null };
        let run = run.map(|r| {
            let team: Vec<Value> = r["team"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|u| {
                    let e = &r["roster"][s(u)];
                    json!({ "champ": e["champ"], "level": e["level"] })
                })
                .collect();
            let alt = |k: &str| if truthy(&r["rank"][k]) { num(n(&r["rank"][k]["alt"])) } else { Value::Null };
            let len = |k: &str| r[k].as_array().map_or(0, |a| a.len());
            json!({
                "id": r["id"], "number": r["number"], "status": r["status"], "stats": r["stats"], "streak": r["streak"],
                "team": team, "pc": len("pc"), "dead": len("memorial"),
                "raceId": if truthy(&r["race"]) { r["race"]["id"].clone() } else { Value::Null },
                "startAlt": alt("start"), "peakAlt": alt("peak")
            })
        });
        Some(json!({
            "puuid": acc["puuid"], "name": acc["gameName"], "icon": acc["profileIconId"],
            "data": {
                "tag": acc["tagLine"], "region": acc["region"], "rank": rk,
                "phase": if truthy(&status["phase"]) { status["phase"].clone() } else { Value::Null },
                "live": live, "run": run
            }
        }))
    }

    fn save_prefs_multi(&self, patch: Value) {
        let mut st = self.store.lock().unwrap();
        let merged = merge(&st.data["prefs"]["multi"], &patch);
        st.data["prefs"]["multi"] = merged;
        st.save();
    }

    fn make_invite(&self) -> String {
        let (Some(cfg), Some(g)) = (self.multi.cfg(), self.multi.group()) else { return String::new() };
        let raw = json!({ "u": cfg.url, "k": cfg.key, "g": g["code"] }).to_string();
        format!("{INVITE}{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw))
    }

    /* ---------- Overlay en jeu ---------- */
    fn position_tracker(&self) {
        let Some(t) = self.tracker() else { return };
        let Ok(Some(mon)) = t.primary_monitor() else { return };
        let sf = mon.scale_factor();
        let wa = mon.work_area();
        let (w, h) = (TRACKER_W * sf, TRACKER_H * sf);
        let pos = self.prefs()["trackerPos"].as_str().unwrap_or("mid-right").to_string();
        let (wx, wy, ww, wh) = (wa.position.x as f64, wa.position.y as f64, wa.size.width as f64, wa.size.height as f64);
        let x = if pos.ends_with("right") { wx + ww - w - 12.0 * sf } else { wx + 12.0 * sf };
        let y = if pos.starts_with("top") { wy + 110.0 * sf } else { wy + js_round((wh - h) / 2.0) };
        let _ = t.set_size(tauri::LogicalSize::new(TRACKER_W, TRACKER_H));
        let _ = t.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
    }

    fn tracker_data(&self) -> Option<Value> {
        let demo = now() < *self.demo_until.lock().unwrap();
        let lg = self.status.lock().unwrap()["liveGame"].clone();
        if !truthy(&lg) && !demo {
            return None;
        }
        let run = self.store.lock().unwrap().current().cloned();
        let champs = self.champs();
        let name = self.champ_name();
        let g = if truthy(&lg) {
            lg.clone()
        } else {
            let champion = run.as_ref().and_then(|r| r["team"].get(0).map(|u| r["roster"][s(u)]["champ"].clone())).unwrap_or(json!("Ahri"));
            json!({
                "champion": champion, "scores": { "kills": 4, "deaths": 1, "assists": 6, "creepScore": 142 }, "level": 11, "duration": 1180,
                "kills": { "Lux": 2, "Zed": 1, "Garen": 1 }
            })
        };
        let live = run.as_ref().map_or(false, |r| matches!(s(&r["status"]), "active" | "paused"));
        let mut kills: Vec<Value> = g["kills"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(id, cnt)| {
                let r = run.as_ref().filter(|_| live);
                json!({
                    "champ": id, "name": name(id), "n": cnt,
                    "owned": r.map_or(false, |r| rules::alive_by_champ(r, id).is_some()),
                    "chance": r.map_or(Value::Null, |r| num(rules::capture_chance(r, n(cnt))))
                })
            })
            .collect();
        kills.sort_by(|a, b| n(&b["n"]).total_cmp(&n(&a["n"])));
        let in_team = live
            && run.as_ref().map_or(false, |r| {
                r["team"].as_array().into_iter().flatten().any(|u| jeq(&r["roster"][s(u)]["champ"], &g["champion"]))
            });
        let or_null = |v: &Value| if truthy(v) { v.clone() } else { Value::Null };
        Some(json!({
            "version": champs.as_ref().map(|c| c.version.clone()), "champion": g["champion"], "name": name(s(&g["champion"])),
            "scores": or_null(&g["scores"]), "level": or_null(&g["level"]), "duration": num(n(&g["duration"])), "kills": kills,
            "runActive": live, "paused": run.as_ref().map_or(false, |r| s(&r["status"]) == "paused"),
            "inTeam": in_team, "mode": run.as_ref().map_or(json!("one"), |r| r["rules"]["captureMode"].clone()), "demo": !truthy(&lg)
        }))
    }

    fn update_tracker(&self) {
        let Some(t) = self.tracker() else { return };
        let d = if truthy(&self.prefs()["tracker"]) { self.tracker_data() } else { None };
        let visible = t.is_visible().unwrap_or(false);
        match d {
            Some(d) => {
                let _ = t.emit("tracker", d);
                if !visible {
                    self.position_tracker();
                    overlay::show_inactive(&t);
                } else {
                    overlay::raise(&t);
                }
            }
            None if visible => overlay::hide(&t),
            None => {}
        }
    }

    /* ---------- Démarrage ---------- */
    pub async fn start(self: Arc<Self>) {
        match dd::load_champions(&self.http, &self.data_dir.join("cache")).await {
            Ok(c) => *self.champs.write().unwrap() = Some(Arc::new(c)),
            Err(e) => eprintln!("Data Dragon indisponible : {e}"),
        }
        let _ = self.handle.emit("champions", ());

        // Mises à jour : vérification au démarrage puis toutes les 6 heures.
        let a = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let mut every = tokio::time::interval(Duration::from_secs(6 * 3600));
            loop {
                every.tick().await;
                a.check_update().await;
            }
        });

        // Pendant la partie, l'overlay se remet au premier plan chaque seconde.
        let a = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut every = tokio::time::interval(Duration::from_secs(1));
            loop {
                every.tick().await;
                if let Some(t) = a.tracker().filter(|t| t.is_visible().unwrap_or(false)) {
                    overlay::raise(&t);
                }
            }
        });

        crate::watcher::Watcher::new(self.clone()).start();

        // Reconnexion au groupe multijoueur
        let m = self.prefs()["multi"].clone();
        if truthy(&m["url"]) && truthy(&m["key"]) {
            self.multi.configure(Some(Cfg { url: s(&m["url"]).into(), key: s(&m["key"]).into() }));
            if truthy(&m["group"]) {
                if let Err(e) = self.multi.join(s(&m["group"])).await {
                    self.multi.set_error(e);
                    self.push();
                }
            }
        }
        let a = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut every = tokio::time::interval(Duration::from_secs(60));
            every.tick().await;
            loop {
                every.tick().await;
                if let Some(mut row) = a.player_row() {
                    row["heartbeat"] = json!(true);
                    a.multi.publish(Some(row));
                }
            }
        });
        self.push();
    }

    /* ---------- Mises à jour automatiques ---------- */
    async fn find_update(&self) -> R<Option<tauri_plugin_updater::Update>> {
        use tauri_plugin_updater::UpdaterExt;
        let updater = self.handle.updater().map_err(|e| e.to_string())?;
        updater.check().await.map_err(|e| e.to_string())
    }

    async fn check_update(self: &Arc<Self>) {
        match self.find_update().await {
            Ok(Some(u)) => {
                let installing = truthy(&self.update.lock().unwrap()["installing"]);
                *self.update.lock().unwrap() = json!({ "version": u.version, "notes": u.body, "installing": installing });
                self.push();
            }
            Ok(None) => {}
            Err(e) => eprintln!("Vérification des mises à jour impossible : {e}"),
        }
    }

    /// Télécharge et lance l'installeur (mode passif) ; l'application redémarre ensuite.
    async fn install_update(self: &Arc<Self>) -> R<()> {
        let Some(u) = self.find_update().await? else { bail!("Tu as déjà la dernière version.") };
        self.update.lock().unwrap()["installing"] = json!(true);
        self.push();
        // Sauvegarde avant que l'installeur ne ferme l'application.
        self.store.lock().unwrap().save();
        let res = u.download_and_install(|_, _| {}, || {}).await;
        if let Err(e) = res {
            self.update.lock().unwrap()["installing"] = json!(false);
            self.push();
            bail!("Mise à jour impossible : {e}");
        }
        self.handle.restart();
    }

    /* ---------- Actions de l'interface ---------- */
    pub async fn action(self: &Arc<Self>, name: &str, p: Value) -> R<Value> {
        let str_of = |k: &str| s(&p[k]).to_string();
        let name_fn = self.champ_name();
        match name {
            "prepareRun" => {
                let Some(champs) = self.champs() else { bail!("Données champions non chargées (connexion internet ?)") };
                let list = dd::pick_starters(&champs).iter().map(|c| (s(&c["id"]).to_string(), None)).collect();
                let starters = self.make_entries(list).await?;
                let acc = self.account();
                let rank = self.status.lock().unwrap()["rank"].clone();
                {
                    let mut st = self.store.lock().unwrap();
                    let run = rules::create_run(&mut st.data, Some(&acc).filter(|a| truthy(a)), starters);
                    if truthy(&rank) {
                        rules::update_rank(run, &rank);
                    }
                    let id = run["id"].clone();
                    st.data["currentRunId"] = id;
                }
                self.commit();
            }
            "chooseStarter" => {
                let i = n(&p["index"]) as usize;
                self.mutate_run(|r| rules::choose_starter(r, i)).await?;
            }
            "togglePause" => {
                self.mutate_run(|run| {
                    match s(&run["status"]) {
                        "active" => {
                            run["status"] = json!("paused");
                            run["pausedAt"] = num(now());
                            rules::log(run, "pause", "Run mise en pause.");
                        }
                        "paused" => {
                            run["pauseTotal"] = num(n(&run["pauseTotal"]) + now() - n(&run["pausedAt"]));
                            run["status"] = json!("active");
                            run["pausedAt"] = Value::Null;
                            rules::log(run, "pause", "Run reprise.");
                        }
                        _ => {}
                    }
                    Ok(())
                })
                .await?;
            }
            "capture" => {
                let champ = str_of("champ");
                let entry = self.make_entry(&champ, "capture", None).await?;
                let roll = random();
                let mut res = self.mutate_run(|r| rules::attempt_capture(r, &champ, entry.clone(), roll, &name_fn)).await?;
                res["entry"] = entry;
                return Ok(res);
            }
            "skipCapture" => {
                self.mutate_run(|r| Ok(rules::skip_capture(r))).await?;
            }
            "move" => {
                let (u, to) = (str_of("uid"), str_of("to"));
                self.mutate_run(|r| rules::move_entry(r, &u, &to)).await?;
            }
            "release" => {
                let u = str_of("uid");
                self.mutate_run(|r| rules::release(r, &u)).await?;
            }
            "endRun" => {
                self.mutate_run(|run| {
                    run["status"] = json!("over");
                    run["endedAt"] = num(now());
                    rules::log(run, "over", "Run abandonnée.");
                    Ok(())
                })
                .await?;
            }
            "selectRun" => {
                self.store.lock().unwrap().data["currentRunId"] = p["id"].clone();
                self.commit();
            }
            "deleteRun" => {
                {
                    let mut st = self.store.lock().unwrap();
                    arr_mut(&mut st.data["runs"]).retain(|r| !jeq(&r["id"], &p["id"]));
                    if jeq(&st.data["currentRunId"], &p["id"]) {
                        st.data["currentRunId"] = st.data["runs"].get(0).map_or(Value::Null, |r| r["id"].clone());
                    }
                }
                self.commit();
            }
            "saveSettings" => {
                let settings = merge(&rules::default_rules(), &p["settings"]);
                self.store.lock().unwrap().data["settings"] = settings.clone();
                let applies = truthy(&p["applyToCurrent"])
                    && self.store.lock().unwrap().current().map_or(false, |r| matches!(s(&r["status"]), "active" | "paused" | "choosing"));
                if applies {
                    self.mutate_run(|r| {
                        r["rules"] = settings.clone();
                        rules::log(r, "info", "Règles de la run modifiées.");
                        Ok(())
                    })
                    .await?;
                } else {
                    self.commit();
                }
            }
            "resetSettings" => {
                self.store.lock().unwrap().data["settings"] = rules::default_rules();
                self.commit();
            }
            "savePrefs" => {
                {
                    let mut st = self.store.lock().unwrap();
                    let merged = merge(&st.data["prefs"], &p["prefs"]);
                    st.data["prefs"] = merged;
                }
                self.position_tracker();
                self.commit();
            }
            "testTracker" => {
                *self.demo_until.lock().unwrap() = now() + 10000.0;
                self.update_tracker();
                let a = self.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(10200)).await;
                    a.update_tracker();
                });
            }
            "manualGame" => {
                let Some(champs) = self.champs() else { bail!("Données champions non chargées") };
                let mut kills = serde_json::Map::new();
                let raw = match &p["kills"] {
                    Value::String(x) => x.clone(),
                    Value::Null => String::new(),
                    v => v.to_string(),
                };
                for k in raw.split(',').map(str::trim).filter(|k| !k.is_empty()) {
                    let Some(id) = dd::resolve(&champs, None, Some(k)) else { bail!("Champion introuvable : {k}") };
                    let c = n(kills.get(&id).unwrap_or(&Value::Null)) + 1.0;
                    kills.insert(id, num(c));
                }
                let game = json!({
                    "gameId": format!("manual-{}", now() as u64), "champion": p["champion"], "result": p["result"], "kills": kills,
                    "queueType": null, "gameMode": null, "duration": 0, "manual": true, "source": "manual"
                });
                self.handle_game(game).await?;
            }
            "champLore" => {
                let champ = str_of("champ");
                let Some(champs) = self.champs() else { return Ok(json!("")) };
                if champs.get(&champ).is_none() {
                    return Ok(json!(""));
                }
                let lore = dd::get_lore(&self.http, &champs.version, &champ).await?;
                return Ok(json!(dd::lore_line(&lore)));
            }
            "installUpdate" => self.install_update().await?,
            "openData" => {
                let _ = std::process::Command::new("explorer.exe").arg(&self.data_dir).spawn();
            }
            "copy" => {
                let text = match &p["text"] {
                    Value::String(x) => x.clone(),
                    Value::Null => String::new(),
                    v => v.to_string(),
                };
                clipboard_win::set_clipboard_string(&text).map_err(|e| format!("Presse-papiers indisponible : {e}"))?;
            }

            /* --- multijoueur --- */
            "multiSql" => return Ok(json!(multi::SQL)),
            "multiSetup" => {
                let url = str_of("url").trim().to_string();
                if !url.starts_with("https://") || url.len() <= "https://".len() {
                    bail!("L'URL du projet doit commencer par https://");
                }
                self.multi.configure(Some(Cfg { url, key: str_of("key") }));
                if let Err(e) = self.multi.test().await {
                    self.multi.configure(None);
                    return Err(e);
                }
                let Some(cfg) = self.multi.cfg() else { bail!("Clé ou URL manquante") };
                self.save_prefs_multi(json!({ "url": cfg.url, "key": cfg.key, "group": null }));
                self.push();
            }
            "multiReset" => {
                self.multi.configure(None);
                self.store.lock().unwrap().data["prefs"]["multi"] = json!({});
                self.commit();
            }
            "multiCreate" => {
                let acc = self.account();
                if !truthy(&acc) {
                    bail!("Lance League of Legends pour identifier ton compte.");
                }
                let mode = str_of("mode");
                if !matches!(mode.as_str(), "ladder" | "race" | "coop") {
                    bail!("Mode inconnu");
                }
                let gname = match str_of("name").trim() {
                    "" => format!("Groupe de {}", s(&acc["gameName"])),
                    x => x.to_string(),
                };
                let g = self.multi.create_group(&gname, &mode, s(&acc["puuid"])).await?;
                self.multi.join(s(&g["code"])).await?;
                self.save_prefs_multi(json!({ "group": g["code"] }));
                self.push();
            }
            "multiJoin" => {
                if !truthy(&self.account()) {
                    bail!("Lance League of Legends pour identifier ton compte.");
                }
                let mut code = str_of("code").trim().to_string();
                if let Some(rest) = code.strip_prefix(INVITE) {
                    let inv: Value = base64::engine::general_purpose::URL_SAFE_NO_PAD
                        .decode(rest.trim_end_matches('='))
                        .ok()
                        .and_then(|b| serde_json::from_slice(&b).ok())
                        .ok_or("Code d'invitation invalide")?;
                    self.multi.configure(Some(Cfg { url: s(&inv["u"]).into(), key: s(&inv["k"]).into() }));
                    self.multi.test().await?;
                    if let Some(cfg) = self.multi.cfg() {
                        self.save_prefs_multi(json!({ "url": cfg.url, "key": cfg.key }));
                    }
                    code = s(&inv["g"]).to_string();
                }
                if !self.multi.configured() {
                    bail!("Configure Supabase ou colle un code d'invitation complet.");
                }
                let g = self.multi.join(&code).await?;
                self.save_prefs_multi(json!({ "group": g["code"] }));
                self.push();
            }
            "multiLeave" => {
                let g = self.multi.group();
                let _ = self.multi.remove_me(s(&self.account()["puuid"])).await;
                self.multi.leave();
                if let Some(g) = g.filter(|g| s(&g["mode"]) == "coop") {
                    let mut st = self.store.lock().unwrap();
                    for r in arr_mut(&mut st.data["runs"]) {
                        if jeq(&r["coop"], &g["code"]) && s(&r["status"]) != "over" {
                            r["status"] = json!("archived");
                        }
                    }
                }
                self.save_prefs_multi(json!({ "group": null }));
                self.commit();
            }
            "multiInvite" => return Ok(json!(self.make_invite())),
            "startRace" => {
                let Some(champs) = self.champs() else { bail!("Données champions non chargées") };
                let starters: Vec<Value> = dd::pick_starters(&champs).iter().map(|c| json!({ "champ": c["id"], "build": dd::pick_build(c) })).collect();
                let acc = self.account();
                let by = if truthy(&acc) { acc["gameName"].clone() } else { json!("?") };
                let settings = self.store.lock().unwrap().data["settings"].clone();
                self.multi.update_group(json!({ "race": { "id": uid(), "startedAt": num(now()), "rules": settings, "starters": starters, "by": by } })).await?;
            }
            "joinRace" => {
                let Some(g) = self.multi.group() else { bail!("Aucune course en cours") };
                let race = g["race"].clone();
                if !truthy(&race) {
                    bail!("Aucune course en cours");
                }
                if self.store.lock().unwrap().run_idx(|r| truthy(&r["race"]) && jeq(&r["race"]["id"], &race["id"])).is_some() {
                    bail!("Tu participes déjà à cette course");
                }
                let list = race["starters"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|x| (s(&x["champ"]).to_string(), x["build"].as_str().map(String::from)))
                    .collect();
                let entries = self.make_entries(list).await?;
                let acc = self.account();
                let rank = self.status.lock().unwrap()["rank"].clone();
                {
                    let mut st = self.store.lock().unwrap();
                    let run = rules::create_run(&mut st.data, Some(&acc).filter(|a| truthy(a)), entries);
                    run["rules"] = merge(&rules::default_rules(), &race["rules"]);
                    run["race"] = json!({ "id": race["id"], "group": g["code"], "startedAt": race["startedAt"] });
                    if truthy(&rank) {
                        rules::update_rank(run, &rank);
                    }
                    rules::log(run, "info", format!("Course lancée par {} : mêmes règles et mêmes starters pour tout le groupe.", s(&race["by"])));
                    let id = run["id"].clone();
                    st.data["currentRunId"] = id;
                }
                self.commit();
            }
            "startCoop" => {
                let Some(champs) = self.champs() else { bail!("Données champions non chargées") };
                let g = self.multi.group();
                let Some(code) = g.as_ref().filter(|g| s(&g["mode"]) == "coop").map(|g| g["code"].clone()) else {
                    bail!("Ce groupe n'est pas en mode coop")
                };
                let list = dd::pick_starters(&champs).iter().map(|c| (s(&c["id"]).to_string(), None)).collect();
                let entries = self.make_entries(list).await?;
                let settings = self.store.lock().unwrap().data["settings"].clone();
                let acc = self.account();
                let by = if truthy(&acc) { s(&acc["gameName"]).to_string() } else { "?".into() };
                let coop = self
                    .multi
                    .mutate_coop(|c| {
                        if let Some(c) = &c {
                            if matches!(s(&c["status"]), "active" | "paused" | "choosing") {
                                bail!("Une run coop est déjà en cours");
                            }
                        }
                        let mut tmp = json!({ "settings": settings, "runs": [] });
                        let run = rules::create_run(&mut tmp, None, entries.clone());
                        run["number"] = num(c.as_ref().map_or(0.0, |c| n(&c["number"])) + 1.0);
                        run["coop"] = code.clone();
                        rules::log(run, "info", format!("Run coop lancée par {by}."));
                        Ok(run.clone())
                    })
                    .await?;
                self.apply_coop(&coop, true);
            }
            "selectCoop" => {
                if let Some(g) = self.multi.group() {
                    let found = self.store.lock().unwrap().run_idx(|r| truthy(&g["coop"]) && jeq(&r["id"], &g["coop"]["id"])).is_some();
                    if found {
                        self.store.lock().unwrap().data["currentRunId"] = g["coop"]["id"].clone();
                        self.commit();
                    }
                }
            }
            _ => bail!("Action inconnue"),
        }
        Ok(Value::Null)
    }
}

/// Affichage de l'overlay sans voler le focus du jeu (équivalent de showInactive d'Electron).
mod overlay {
    use tauri::WebviewWindow;

    #[cfg(windows)]
    pub fn make_non_activating(w: &WebviewWindow) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW};
        if let Ok(hwnd) = w.hwnd() {
            unsafe {
                let h = hwnd.0 as _;
                let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
                SetWindowLongPtrW(h, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize);
            }
        }
    }

    #[cfg(windows)]
    pub fn show_inactive(w: &WebviewWindow) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE};
        if let Ok(hwnd) = w.hwnd() {
            unsafe {
                let h = hwnd.0 as _;
                ShowWindow(h, SW_SHOWNOACTIVATE);
                SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
        }
    }

    /// Remet l'overlay tout en haut des fenêtres « toujours au premier plan » :
    /// la fenêtre du jeu y passe dès qu'elle prend le focus et recouvrirait sinon l'overlay.
    #[cfg(windows)]
    pub fn raise(w: &WebviewWindow) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE};
        if let Ok(hwnd) = w.hwnd() {
            unsafe {
                SetWindowPos(hwnd.0 as _, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
            }
        }
    }

    /// Masque l'overlay. Il a été affiché directement via Win32 : Tauri ne le sait pas
    /// visible et `hide()` n'aurait aucun effet, on le masque donc aussi via Win32.
    #[cfg(windows)]
    pub fn hide(w: &WebviewWindow) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        if let Ok(hwnd) = w.hwnd() {
            unsafe {
                ShowWindow(hwnd.0 as _, SW_HIDE);
            }
        }
    }

    #[cfg(not(windows))]
    pub fn hide(w: &WebviewWindow) {
        let _ = w.hide();
    }

    #[cfg(not(windows))]
    pub fn raise(_: &WebviewWindow) {}

    #[cfg(not(windows))]
    pub fn make_non_activating(_: &WebviewWindow) {}

    #[cfg(not(windows))]
    pub fn show_inactive(w: &WebviewWindow) {
        let _ = w.show();
    }
}
