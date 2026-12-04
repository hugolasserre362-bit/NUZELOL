// Pas de console en version release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod ddragon;
mod multi;
mod rules;
mod store;
mod util;
mod watcher;

use app::App;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Manager, State};

#[tauri::command]
fn get_state(app: State<'_, Arc<App>>) -> Value {
    app.snapshot()
}

#[tauri::command]
fn get_champions(app: State<'_, Arc<App>>) -> Value {
    app.champions_payload()
}

#[tauri::command]
async fn action(app: State<'_, Arc<App>>, name: String, payload: Option<Value>) -> Result<Value, String> {
    let app = app.inner().clone();
    app.action(&name, payload.unwrap_or(Value::Null)).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|tauri_app| {
            let app = App::init(tauri_app.handle().clone());
            tauri_app.manage(app.clone());
            app.create_windows()?;
            tauri::async_runtime::spawn(app.start());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_state, get_champions, action])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de NuzLoL");
}
