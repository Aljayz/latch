//! The four commands the page can call. Each one answers with a full snapshot,
//! so the page sends one message and gets one picture back.

use crate::{
    backend,
    model::{Snapshot, Update},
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
