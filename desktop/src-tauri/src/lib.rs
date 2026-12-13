pub mod backend;
pub mod commands;
pub mod model;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            // A beta build says so in the title bar too.
            let (_, channel) = backend::build_info();
            if let Some(window) = app.get_webview_window("main") {
                if channel == "beta" {
                    let _ = window.set_title("Latch (Beta)");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::snapshot,
            commands::run_setup,
            commands::sign_in,
            commands::optional_tools,
            commands::install_tool,
            commands::check_update
        ])
        .run(tauri::generate_context!())
        .expect("Latch could not start");
}
