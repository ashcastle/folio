// Compiled in a disposable bundle, never linked into Officer. Use the app's
// resource lookup and raw IPC response exactly as the production command does.
use tauri::Manager;
mod studio;
fn atomic_write(_: &std::path::Path, _: &[u8]) -> Result<(), String> {
    Err("No document access in the engine test".into())
}
#[tauri::command]
fn job() -> (String, bool) {
    let id = std::env::args().nth(1).unwrap();
    (id, std::env::args().nth(2).as_deref() == Some("legacy"))
}

#[tauri::command]
async fn reference_gzip(app: tauri::AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_lowercase()) {
        return Err("Invalid test id".into());
    }
    let path = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("reference")
        .join(format!("{id}.gz"));
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::read(path)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn finish(app: tauri::AppHandle, report: serde_json::Value) {
    println!("RESULT {report}");
    app.exit(i32::from(report.get("error").is_some()));
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            studio::studio_engine,
            job,
            reference_gzip,
            finish
        ])
        .run(tauri::generate_context!())
        .expect("native engine test");
}
