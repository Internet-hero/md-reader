use std::fs;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_markdown_file, open_url])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
