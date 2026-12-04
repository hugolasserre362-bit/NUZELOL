//! Moteur de règles Nuzlocke : fonctions qui modifient l'objet "run" (document JSON).
use crate::bail;
use crate::util::*;
use serde_json::{json, Value};

pub fn default_rules() -> Value {
    json!({
        "teamSize": 6,             // places dans l'équipe
        "neglectAfter": 6,         // games sans être joué -> négligé
        "abandonAfter": 10,        // games sans être joué -> abandonne l'équipe
        "obedienceLimit": 5,       // games d'affilée avant de ne plus obéir
        "captureBase": 40,         // % de base pour capturer
        "capturePerExtraKill": 15, // % en plus par kill supplémentaire sur le même champion
        "captureMax": 90,          // plafond %
        "captureMode": "one",      // 'one' = une tentative par victoire, 'all' = une par champion tué
        "streakBonus": false,
        "streakBonusPerWin": 5,
        "backupPick": false,       // champion de secours aléatoire si équipe + PC vides
        "queues": "ranked_solo",   // 'ranked_solo' | 'ranked' | 'all'
        "minGameMinutes": 5        // en dessous : remake, ignoré
    })
}

pub const TIERS: [&str; 10] = [
    "IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER",
];

fn tier_index(t: &str) -> Option<usize> {
    TIERS.iter().position(|x| *x == t)
}

fn tier_fr(t: &str) -> &'static str {
    match t {
        "IRON" => "Fer",
        "BRONZE" => "Bronze",
        "SILVER" => "Argent",
        "GOLD" => "Or",
        "PLATINUM" => "Platine",
        "EMERALD" => "Émeraude",
        "DIAMOND" => "Diamant",
        "MASTER" => "Maître",
        "GRANDMASTER" => "Grand Maître",
        "CHALLENGER" => "Challenger",
        _ => "?",
    }
}

pub fn altitude(rank: &Value) -> f64 {
    let Some(t) = tier_index(s(&rank["tier"])) else { return 0.0 };
    let lp = n(&rank["lp"]);
    if t >= 7 {
        return 7.0 * 400.0 + lp;
    }
    let div = match s(&rank["division"]) {
        "III" => 1.0,
        "II" => 2.0,
        "I" => 3.0,
        _ => 0.0,
    };
    t as f64 * 400.0 + div * 100.0 + lp.min(100.0)
}

pub fn log(run: &mut Value, kind: &str, text: impl Into<String>) {
    let j = arr_mut(&mut run["journal"]);
    j.insert(0, json!({ "date": num(now()), "type": kind, "text": text.into() }));
    j.truncate(1000);
}

pub fn new_entry(champ: &Value, build: &str, origin: &str) -> Value {
    json!({
        "uid": uid(),
        "champ": champ["id"],
        "name": champ["name"],
        "skinNum": 0,
        "skinName": champ["name"],
        "build": build,
        "origin": origin,      // 'starter' | 'capture' | 'backup'
        "level": 1,
        "status": "new",       // 'team' | 'pc' | 'dead' | 'abandoned' | 'released'
        "obedience": 0,
        "idle": 0,
        "games": 0, "wins": 0, "losses": 0,
        "capturedAt": num(now()),
        "endedAt": null, "endCause": null
    })
}

/// Crée une run en tête de `data.runs` et la renvoie.
pub fn create_run<'a>(data: &'a mut Value, account: Option<&Value>, starters: Vec<Value>) -> &'a mut Value {
    let runs = arr_mut(&mut data["runs"]);
    for r in runs.iter_mut() {
        if truthy(&r["coop"]) {
            continue; // la run coop appartient au groupe
        }
        if matches!(s(&r["status"]), "active" | "paused" | "choosing") {
            r["status"] = json!("archived");
            r["archivedAt"] = num(now());
        }
    }
    let number = runs.iter().map(|r| n(&r["number"])).fold(0.0, f64::max) + 1.0;
    let account = account.map(|a| {
        json!({ "puuid": a["puuid"], "gameName": a["gameName"], "tagLine": a["tagLine"], "region": a["region"], "profileIconId": a["profileIconId"] })
    });
    let run = json!({
        "id": uid(), "number": num(number), "createdAt": num(now()),
        "account": account,
        "status": "choosing", "pausedAt": null, "pauseTotal": 0,
        "rules": data["settings"].clone(),
        "starters": starters,
        "roster": {}, "team": [], "pc": [], "memorial": [],
        "stats": { "wins": 0, "losses": 0, "captures": 0, "failedCaptures": 0, "ignored": 0 },
        "streak": 0,
        "pendingCapture": null,
        "games": [], "journal": [],
        "rank": { "start": null, "current": null, "peak": null, "history": [] }
    });
    let runs = arr_mut(&mut data["runs"]);
    runs.insert(0, run);
    &mut runs[0]
}

pub fn choose_starter(run: &mut Value, index: usize) -> R<()> {
    if s(&run["status"]) != "choosing" {
        bail!("Starter déjà choisi");
    }
    let Some(e) = run["starters"].get(index).cloned() else { bail!("Starter invalide") };
    let (name, build) = (s(&e["name"]).to_string(), s(&e["build"]).to_string());
    add_to_roster(run, e);
    run["status"] = json!("active");
    run["startedAt"] = num(now());
    log(run, "start", format!("L'aventure commence avec {name} ({build})."));
    Ok(())
}

/// Ajoute au roster (équipe si place, sinon PC) et renvoie le statut obtenu.
pub fn add_to_roster(run: &mut Value, mut e: Value) -> String {
    let u = s(&e["uid"]).to_string();
    let full = run["team"].as_array().map_or(0, |t| t.len()) as f64 >= n(&run["rules"]["teamSize"]);
    let status = if full { "pc" } else { "team" };
    e["status"] = json!(status);
    arr_mut(&mut run[status]).push(json!(u));
    if !run["roster"].is_object() {
        run["roster"] = json!({});
    }
    run["roster"][&u] = e;
    status.to_string()
}

pub fn alive_by_champ<'a>(run: &'a Value, champ: &str) -> Option<&'a Value> {
    run["roster"].as_object()?.values().find(|e| s(&e["champ"]) == champ && matches!(s(&e["status"]), "team" | "pc"))
}

fn queue_allowed(mode: &str, queue_type: &str, game_mode: &str) -> bool {
    if !game_mode.is_empty() && game_mode != "CLASSIC" {
        return mode == "all" && game_mode != "PRACTICETOOL" && game_mode != "TUTORIAL";
    }
    if mode == "all" {
        return true;
    }
    if queue_type.is_empty() {
        return false;
    }
    match mode {
        "ranked_solo" => queue_type == "RANKED_SOLO_5x5",
        "ranked" => queue_type == "RANKED_SOLO_5x5" || queue_type == "RANKED_FLEX_SR",
        _ => false,
    }
}

pub fn capture_chance(run: &Value, kills: f64) -> f64 {
    let r = &run["rules"];
    let mut c = n(&r["captureBase"]) + (kills - 1.0).max(0.0) * n(&r["capturePerExtraKill"]);
    let streak = n(&run["streak"]);
    if truthy(&r["streakBonus"]) && streak > 1.0 {
        c += (streak - 1.0) * n(&r["streakBonusPerWin"]);
    }
    js_round(c).min(n(&r["captureMax"])).max(1.0)
}

fn remove_uid(list: &mut Value, u: &str) {
    arr_mut(list).retain(|x| s(x) != u);
}

fn retire(run: &mut Value, u: &str, status: &str, cause: String) {
    remove_uid(&mut run["team"], u);
    remove_uid(&mut run["pc"], u);
    let e = &mut run["roster"][u];
    e["status"] = json!(status);
    e["endedAt"] = num(now());
    e["endCause"] = json!(cause);
    arr_mut(&mut run["memorial"]).insert(0, json!(u));
}

fn bump(v: &mut Value, by: f64) {
    *v = num(n(v) + by);
}

fn team_uids(run: &Value) -> Vec<String> {
    run["team"].as_array().map(|t| t.iter().map(|u| s(u).to_string()).collect()).unwrap_or_default()
}

/// Traite une game terminée. Renvoie `need_backup`.
/// game = { gameId, champion, result: 'win'|'loss'|null, kills: {champId: n}, queueType, gameMode, duration, puuid, remake, source }
pub fn process_game(run: &mut Value, game: &Value, champ_name: &dyn Fn(&str) -> String) -> bool {
    if truthy(&game["gameId"]) && run["games"].as_array().map_or(false, |g| g.iter().any(|x| jeq(&x["gameId"], &game["gameId"]))) {
        return false;
    }
    let mut rec = merge(game, &json!({ "date": num(now()), "counted": false, "notes": [], "captures": [] }));
    let need_backup = process_inner(run, game, &mut rec, champ_name);
    arr_mut(&mut run["games"]).insert(0, rec);
    need_backup
}

fn process_inner(run: &mut Value, game: &Value, rec: &mut Value, champ_name: &dyn Fn(&str) -> String) -> bool {
    let name = |id: &str| champ_name(id);
    let r = run["rules"].clone();
    let coop = truthy(&run["coop"]);
    let who = if coop && truthy(&game["player"]) { format!("[{}] ", s(&game["player"])) } else { String::new() };
    let champion = s(&game["champion"]).to_string();
    let ignore = |run: &mut Value, rec: &mut Value, note: &str, text: String| {
        arr_mut(&mut rec["notes"]).push(json!(note));
        bump(&mut run["stats"]["ignored"], 1.0);
        log(run, "ignored", text);
        false
    };

    // Capture précédente jamais tentée : perdue
    if truthy(&run["pendingCapture"]) {
        log(run, "capture-fail", "Capture non tentée avant la game suivante : occasion perdue.");
        run["pendingCapture"] = Value::Null;
    }

    match s(&run["status"]) {
        "paused" => return ignore(run, rec, "Run en pause", format!("Game ignorée (run en pause) – {}.", name(&champion))),
        "active" => {}
        _ => return ignore(run, rec, "Run inactive", "Game ignorée (run inactive).".into()),
    }
    let acc_puuid = &run["account"]["puuid"];
    if !coop && truthy(acc_puuid) && truthy(&game["puuid"]) && !jeq(&game["puuid"], acc_puuid) {
        return ignore(run, rec, "Autre compte", "Game ignorée : jouée sur un autre compte.".into());
    }
    if !coop && !truthy(&run["account"]) && truthy(&game["account"]) {
        run["account"] = game["account"].clone();
    }
    if !truthy(&game["result"]) {
        return ignore(run, rec, "Résultat inconnu", "Game ignorée : résultat introuvable.".into());
    }
    let duration = n(&game["duration"]);
    if truthy(&game["remake"]) || (duration > 0.0 && duration < n(&r["minGameMinutes"]) * 60.0) {
        return ignore(run, rec, "Remake", "Game ignorée : remake / partie trop courte.".into());
    }
    let (qt, gm) = (s(&game["queueType"]), s(&game["gameMode"]));
    if !truthy(&game["manual"]) && !queue_allowed(s(&r["queues"]), qt, gm) {
        let which = if !qt.is_empty() { qt } else if !gm.is_empty() { gm } else { "inconnue" };
        return ignore(run, rec, "File non comptée", format!("Game ignorée : file non comptée ({which})."));
    }

    let team = team_uids(run);
    let Some(eu) = team.iter().find(|u| s(&run["roster"][u.as_str()]["champ"]) == champion).cloned() else {
        arr_mut(&mut rec["notes"]).push(json!("Champion hors équipe"));
        bump(&mut run["stats"]["ignored"], 1.0);
        log(run, "warn", format!("{who}⚠ {} a été joué alors qu'il n'est pas dans l'équipe : game non comptée.", name(&champion)));
        return false;
    };

    rec["counted"] = json!(true);
    rec["entryUid"] = json!(eu);
    let ename = s(&run["roster"][&eu]["name"]).to_string();
    if n(&run["roster"][&eu]["obedience"]) >= n(&r["obedienceLimit"]) {
        arr_mut(&mut rec["notes"]).push(json!("Désobéissance"));
        log(run, "warn", format!("⚠ {ename} n'obéissait plus ({} games d'affilée) : infraction.", n(&r["obedienceLimit"])));
    }

    for u in &team {
        let t = &mut run["roster"][u.as_str()];
        if *u == eu {
            bump(&mut t["obedience"], 1.0);
            t["idle"] = json!(0);
            bump(&mut t["games"], 1.0);
        } else {
            t["obedience"] = json!(0);
            bump(&mut t["idle"], 1.0);
        }
    }

    if s(&game["result"]) == "win" {
        bump(&mut run["stats"]["wins"], 1.0);
        run["streak"] = num(n(&run["streak"]).max(0.0) + 1.0);
        let e = &mut run["roster"][&eu];
        bump(&mut e["wins"], 1.0);
        e["level"] = num((n(&e["level"]) + 1.0).min(18.0));
        let lvl = n(&e["level"]);
        log(run, "win", format!("{who}Victoire avec {ename} ! {ename} passe niveau {lvl}."));

        let mut cands = vec![];
        if let Some(k) = game["kills"].as_object() {
            for (id, cnt) in k {
                let c = n(cnt);
                if c > 0.0 && *id != champion && alive_by_champ(run, id).is_none() {
                    cands.push(json!({ "champ": id, "kills": cnt, "chance": num(capture_chance(run, c)), "done": false, "success": null }));
                }
            }
        }
        if !cands.is_empty() {
            let names: Vec<String> = cands.iter().map(|c| name(s(&c["champ"]))).collect();
            run["pendingCapture"] = json!({
                "gameId": game["gameId"], "date": num(now()), "mode": r["captureMode"], "candidates": cands,
                "by": if truthy(&game["player"]) { game["player"].clone() } else { Value::Null }
            });
            log(run, "capture-round", format!("Round de capture : {}.", names.join(", ")));
        } else {
            log(run, "info", "Aucun champion capturable cette game.");
        }
    } else {
        bump(&mut run["stats"]["losses"], 1.0);
        run["streak"] = json!(0);
        bump(&mut run["roster"][&eu]["losses"], 1.0);
        let total = n(&run["stats"]["wins"]) + n(&run["stats"]["losses"]);
        retire(run, &eu, "dead", format!("Défaite (game {total})"));
        log(run, "death", format!("{who}💀 Défaite : {ename} tombe au combat et rejoint le mémorial."));
    }

    // Négligence / abandon
    for u in team_uids(run) {
        let t = &run["roster"][u.as_str()];
        let (idle, tname) = (n(&t["idle"]), s(&t["name"]).to_string());
        if idle >= n(&r["abandonAfter"]) {
            retire(run, &u, "abandoned", format!("Négligé {idle} games"));
            log(run, "abandon", format!("{tname} a abandonné l'équipe après {idle} games sans être joué."));
        } else if idle == n(&r["neglectAfter"]) {
            log(run, "warn", format!("{tname} se sent négligé ({idle} games sans jouer). Abandon à {}.", n(&r["abandonAfter"])));
        }
    }

    check_wipe(run)
}

fn check_wipe(run: &mut Value) -> bool {
    let empty = |k: &str| run[k].as_array().map_or(true, |a| a.is_empty());
    if !empty("team") || s(&run["status"]) != "active" {
        return false;
    }
    if !empty("pc") {
        log(run, "warn", "Équipe vide ! Récupère un champion depuis le PC.");
        return false;
    }
    if truthy(&run["rules"]["backupPick"]) {
        return true;
    }
    run["status"] = json!("over");
    run["endedAt"] = num(now());
    log(run, "over", "☠ Plus aucun champion en vie : la run est terminée.");
    false
}

pub fn attempt_capture(run: &mut Value, champ: &str, entry: Value, roll: f64, champ_name: &dyn Fn(&str) -> String) -> R<Value> {
    if !truthy(&run["pendingCapture"]) {
        bail!("Aucune capture en attente");
    }
    let pc = &mut run["pendingCapture"];
    let Some(c) = arr_mut(&mut pc["candidates"]).iter_mut().find(|x| s(&x["champ"]) == champ && !truthy(&x["done"])) else {
        bail!("Candidat invalide")
    };
    let chance = n(&c["chance"]);
    let success = roll * 100.0 < chance;
    c["done"] = json!(true);
    c["success"] = json!(success);
    let game_id = pc["gameId"].clone();
    if let Some(rec) = arr_mut(&mut run["games"]).iter_mut().find(|g| jeq(&g["gameId"], &game_id)) {
        arr_mut(&mut rec["captures"]).push(json!({ "champ": champ, "chance": num(chance), "success": success }));
    }
    let nm = champ_name(champ);
    let mut status = Value::Null;
    if success {
        bump(&mut run["stats"]["captures"], 1.0);
        let st = add_to_roster(run, entry);
        let dest = if st == "team" { "Rejoint l'équipe" } else { "Équipe pleine : envoyé au PC" };
        log(run, "capture", format!("✨ {nm} capturé ({chance}%) ! {dest}."));
        status = json!(st);
    } else {
        bump(&mut run["stats"]["failedCaptures"], 1.0);
        log(run, "capture-fail", format!("{nm} s'est échappé… ({chance}%)"));
    }
    let pc = &run["pendingCapture"];
    let all_done = pc["candidates"].as_array().map_or(true, |a| a.iter().all(|x| truthy(&x["done"])));
    if s(&pc["mode"]) == "one" || all_done {
        run["pendingCapture"] = Value::Null;
    }
    Ok(json!({ "success": success, "chance": num(chance), "status": status }))
}

pub fn skip_capture(run: &mut Value) {
    if truthy(&run["pendingCapture"]) {
        log(run, "info", "Capture passée.");
    }
    run["pendingCapture"] = Value::Null;
}

fn available(run: &Value, u: &str) -> R<(String, String)> {
    let e = &run["roster"][u];
    let st = s(&e["status"]);
    if e.is_null() || (st != "team" && st != "pc") {
        bail!("Champion indisponible");
    }
    Ok((st.to_string(), s(&e["name"]).to_string()))
}

pub fn move_entry(run: &mut Value, u: &str, to: &str) -> R<()> {
    let (st, name) = available(run, u)?;
    if to == st {
        return Ok(());
    }
    if to == "team" {
        if run["team"].as_array().map_or(0, |t| t.len()) as f64 >= n(&run["rules"]["teamSize"]) {
            bail!("Équipe pleine");
        }
        remove_uid(&mut run["pc"], u);
        arr_mut(&mut run["team"]).push(json!(u));
        let e = &mut run["roster"][u];
        e["status"] = json!("team");
        e["idle"] = json!(0);
        e["obedience"] = json!(0);
        log(run, "info", format!("{name} rejoint l'équipe."));
    } else if to == "pc" {
        remove_uid(&mut run["team"], u);
        arr_mut(&mut run["pc"]).push(json!(u));
        run["roster"][u]["status"] = json!("pc");
        log(run, "info", format!("{name} est envoyé au PC."));
    }
    Ok(())
}

pub fn release(run: &mut Value, u: &str) -> R<()> {
    let (_, name) = available(run, u)?;
    retire(run, u, "released", "Relâché".into());
    log(run, "info", format!("{name} a été relâché."));
    Ok(())
}

pub fn update_rank(run: &mut Value, rank: &Value) -> bool {
    if !truthy(rank) {
        return false;
    }
    let tier = if truthy(&rank["tier"]) { s(&rank["tier"]) } else { "UNRANKED" };
    let mut cur = json!({
        "tier": tier, "division": s(&rank["division"]), "lp": num(n(&rank["lp"])),
        "provisional": truthy(&rank["provisional"]), "provRemaining": num(n(&rank["provRemaining"])), "provTotal": num(n(&rank["provTotal"]))
    });
    let prev = run["rank"]["current"].clone();
    let same = truthy(&prev)
        && prev["tier"] == cur["tier"]
        && prev["division"] == cur["division"]
        && jeq(&prev["lp"], &cur["lp"])
        && jeq(&prev["provRemaining"], &cur["provRemaining"]);
    if same {
        return false;
    }
    let alt = altitude(&cur);
    cur["alt"] = num(alt);
    if !run["rank"].is_object() {
        run["rank"] = json!({ "start": null, "current": null, "peak": null, "history": [] });
    }
    run["rank"]["current"] = cur.clone();
    if !truthy(&run["rank"]["start"]) {
        run["rank"]["start"] = cur.clone();
    }
    if !truthy(&run["rank"]["peak"]) || alt > n(&run["rank"]["peak"]["alt"]) {
        run["rank"]["peak"] = cur.clone();
    }
    arr_mut(&mut run["rank"]["history"]).push(merge(&json!({ "date": num(now()) }), &cur));
    let (pt, ct) = (s(&prev["tier"]), s(&cur["tier"]));
    if truthy(&prev) && tier_index(ct).is_some() && pt != ct {
        let up = tier_index(ct) > tier_index(pt);
        let text = if up { format!("🏔 Nouveau palier atteint : {} !", tier_fr(ct)) } else { format!("Redescente en {}.", tier_fr(ct)) };
        log(run, if up { "rank-up" } else { "rank-down" }, text);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> Value {
        json!({ "settings": default_rules(), "runs": [] })
    }
    fn champ(id: &str) -> Value {
        json!({ "id": id, "name": id })
    }
    fn name(id: &str) -> String {
        id.to_string()
    }

    fn started() -> Value {
        let mut d = data();
        let starters = vec![new_entry(&champ("Ahri"), "AP", "starter")];
        let run = create_run(&mut d, None, starters);
        choose_starter(run, 0).unwrap();
        run.clone()
    }

    #[test]
    fn win_opens_capture_round_and_capture_succeeds() {
        let mut run = started();
        let game = json!({ "gameId": 1, "champion": "Ahri", "result": "win", "kills": { "Zed": 2, "Lux": 1 }, "queueType": "RANKED_SOLO_5x5", "duration": 1500 });
        assert!(!process_game(&mut run, &game, &name));
        assert_eq!(run["stats"]["wins"], json!(1));
        assert_eq!(run["roster"][s(&run["team"][0])]["level"], json!(2));
        let cands = run["pendingCapture"]["candidates"].as_array().unwrap();
        assert_eq!(cands.len(), 2);
        assert_eq!(cands[0]["chance"], json!(55)); // 40 + 1 × 15
        let res = attempt_capture(&mut run, "Zed", new_entry(&champ("Zed"), "AD", "capture"), 0.1, &name).unwrap();
        assert_eq!(res["success"], json!(true));
        assert_eq!(run["team"].as_array().unwrap().len(), 2);
        assert!(run["pendingCapture"].is_null()); // mode 'one'
        // même game rejouée : ignorée
        process_game(&mut run, &game, &name);
        assert_eq!(run["games"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn loss_kills_champion_and_ends_run() {
        let mut run = started();
        let game = json!({ "gameId": "x", "champion": "Ahri", "result": "loss", "kills": {}, "queueType": "RANKED_SOLO_5x5", "duration": 1500 });
        process_game(&mut run, &game, &name);
        assert_eq!(run["status"], json!("over"));
        assert_eq!(run["memorial"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn non_ranked_game_is_ignored() {
        let mut run = started();
        let game = json!({ "gameId": 2, "champion": "Ahri", "result": "win", "kills": {}, "queueType": "NORMAL", "gameMode": "CLASSIC", "duration": 1500 });
        process_game(&mut run, &game, &name);
        assert_eq!(run["stats"]["ignored"], json!(1));
        assert_eq!(run["stats"]["wins"], json!(0));
    }

    #[test]
    fn altitude_matches_js() {
        assert_eq!(altitude(&json!({ "tier": "GOLD", "division": "II", "lp": 50 })), 1450.0);
        assert_eq!(altitude(&json!({ "tier": "MASTER", "lp": 120 })), 2920.0);
        assert_eq!(altitude(&json!({ "tier": "UNRANKED" })), 0.0);
    }
}
