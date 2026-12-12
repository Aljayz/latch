// Hide the console window on Windows in release builds. Linux and macOS ignore it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The headless check, kept from the old GTK window.
    if std::env::args().any(|arg| arg == "--self-test") {
        latch_setup::backend::self_test();
        return;
    }
    latch_setup::run();
}
