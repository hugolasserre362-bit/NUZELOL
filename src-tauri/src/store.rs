//! Sauvegarde locale (nuzlol-data.json), même format que la version Electron.
use crate::rules::default_rules;
use crate::util::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;

pub struct Store {
    file: PathBuf,
    pub data: Value,
}

fn default_prefs() -> Value {
    json!({ "tracker": true, "trackerPos": "mid-right", "multi": {} })
}

impl Store {
    pub fn open(file: PathBuf) -> Store {
        let mut data = json!({ "version": 1, "settings": default_rules(), "prefs": default_prefs(), "runs": [], "currentRunId": null });
        if file.exists() {
            match std::fs::read_to_string(&file).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string())) {
                Ok(loaded) if loaded.is_object() => {
                    let settings = merge(&default_rules(), &loaded["settings"]);
                    let prefs = merge(&default_prefs(), &loaded["prefs"]);
                    data = merge(&data, &loaded);
                    data["settings"] = settings;
                    data["prefs"] = prefs;
                }
                _ => {
                    // Sauvegarde corrompue : on la garde de côté au lieu de l'écraser.
                    let mut bak = file.clone().into_os_string();
                    bak.push(format!(".corrupt-{}", now() as u64));
                    let _ = std::fs::copy(&file, bak);
                }
            }
        }
        if !data["runs"].is_array() {
            data["runs"] = json!([]);
        }
        Store { file, data }
    }

    pub fn save(&self) {
        if let Err(e) = self.try_save() {
            eprintln!("Sauvegarde impossible : {e}");
        }
    }

    fn try_save(&self) -> std::io::Result<()> {
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut buf = Vec::new();
        let mut ser = serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
        self.data.serialize(&mut ser)?;
        let mut tmp = self.file.clone().into_os_string();
        tmp.push(".tmp");
        std::fs::write(&tmp, buf)?;
        std::fs::rename(&tmp, &self.file)
    }

    pub fn current_idx(&self) -> Option<usize> {
        let id = &self.data["currentRunId"];
        if id.is_null() {
            return None;
        }
        self.data["runs"].as_array()?.iter().position(|r| jeq(&r["id"], id))
    }

    pub fn current(&self) -> Option<&Value> {
        self.current_idx().map(|i| &self.data["runs"][i])
    }

    pub fn current_mut(&mut self) -> Option<&mut Value> {
        self.current_idx().map(|i| &mut self.data["runs"][i])
    }

    pub fn run_idx(&self, pred: impl Fn(&Value) -> bool) -> Option<usize> {
        self.data["runs"].as_array()?.iter().position(pred)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// NUZLOL_SAVE=<copie de nuzlol-data.json> cargo test real_save -- --nocapture
    #[test]
    fn real_save_roundtrips() {
        let Ok(path) = std::env::var("NUZLOL_SAVE") else { return };
        let original: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let out = std::env::temp_dir().join("nuzlol-roundtrip.json");
        std::fs::copy(&path, &out).unwrap();
        let st = Store::open(out.clone());
        st.save();
        let back: Value = serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
        for k in ["runs", "currentRunId"] {
            assert_eq!(original[k], back[k], "champ {k} modifié");
        }
        println!("runs: {}, run courante: {}", back["runs"].as_array().unwrap().len(), back["currentRunId"]);
    }
}
