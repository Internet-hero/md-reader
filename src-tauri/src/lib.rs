use std::fs;
use std::sync::Mutex;

use tauri::{Emitter, Manager};

/// Путь к файлу, переданному в приложение через Finder («Открыть с помощью»).
struct PendingFile(Mutex<Option<String>>);

#[tauri::command]
fn read_markdown_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|err| format!("Не удалось прочитать файл «{path}»: {err}"))
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Разрешены только ссылки http/https.".into());
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|err| format!("Не удалось открыть ссылку: {err}"))?;
    Ok(())
}

#[tauri::command]
fn take_pending_file(state: tauri::State<PendingFile>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

fn url_to_path(url: tauri::Url) -> Option<String> {
    url.to_file_path()
        .ok()
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(PendingFile(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            read_markdown_file,
            open_url,
            take_pending_file
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Opened { urls } = event {
            if let Some(path) = urls.into_iter().find_map(url_to_path) {
                if let Some(state) = app_handle.try_state::<PendingFile>() {
                    if let Ok(mut guard) = state.0.lock() {
                        *guard = Some(path.clone());
                    }
                }
                let _ = app_handle.emit("file-opened", path);
            }
        }
    });
}
