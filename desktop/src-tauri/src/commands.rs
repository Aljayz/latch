//! The four commands the page can call. Each one answers with a full snapshot,
//! so the page sends one message and gets one picture back.

use crate::{
    backend,
    model::{OptionalTool, Snapshot, Update},
};

#[tauri::command]
pub async fn snapshot() -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(backend::snapshot)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn run_setup() -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        backend::run_setup()?;
        Ok::<Snapshot, String>(backend::snapshot())
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Turn Tailscale on and open its sign-in page in the browser. The answer is
/// the page, when there is one.
#[tauri::command]
pub async fn sign_in() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(backend::sign_in)
        .await
        .map_err(|err| err.to_string())?
}

/// The optional programs and whether they are on this laptop.
#[tauri::command]
pub async fn optional_tools() -> Result<Vec<OptionalTool>, String> {
    tauri::async_runtime::spawn_blocking(backend::optional_tools)
        .await
        .map_err(|err| err.to_string())
}

/// Install one optional program. It runs for a while, so the page waits.
#[tauri::command]
pub async fn install_tool(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || backend::install_tool(&id))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn check_update() -> Result<Option<Update>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let (version, channel) = backend::build_info();
        if channel != "stable" {
            return None;
        }
        backend::check_for_update(&version)
    })
    .await
    .map_err(|err| err.to_string())
}
