//! The system side of the window: files, the service, Tailscale and GitHub.
//!
//! This is the same work the old GTK window did, now in Rust. Each function is
//! a plain call to a command or a file, so the UI can stay a thin view.

use std::{
    env, fs,
    io::{BufRead, BufReader, Read},
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::model::{OptionalTool, Snapshot, State, Update};

const GITHUB_LATEST: &str = "https://api.github.com/repos/Aljayz/latch/releases/latest";
const CHECK_SECONDS: u64 = 24 * 60 * 60;
const HOST_FILES: [&str; 11] = [
    "app.py",
    "battery.py",
    "latch-login.py",
    "login.py",
    "media.py",
    "passkey.py",
    "power.py",
    "schedule.py",
    "screensaver.py",
    "session.py",
    "tuning.py",
];

pub fn home() -> PathBuf {
    env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

pub fn host_dir() -> PathBuf {
    home().join(".local/share/latchd")
}

pub fn env_file() -> PathBuf {
    home().join(".config/host-control/env")
}

pub fn state_dir() -> PathBuf {
    home().join(".local/state/latchd")
}

fn update_cache() -> PathBuf {
    home().join(".cache/latch/update-check.json")
}

/// Where the package files live: `/usr/lib/latch`, or `desktop/` in the repo.
///
/// The binary lands in `/usr/lib/latch/latch-setup`, and `/usr/bin/latch-setup`
/// is a symlink to it, so the executable's own folder is the answer there.
pub fn lib_dir() -> PathBuf {
    if let Some(dir) = env::var_os("LATCH_LIB_DIR").map(PathBuf::from) {
        if dir.is_dir() {
            return dir;
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("build-info").is_file() {
                return dir.to_path_buf();
            }
            let shared = dir.join("../lib/latch");
            if shared.join("build-info").is_file() {
                return shared;
            }
            if let Some(share_latch) = dir.parent().map(|p| p.join("lib/latch")) {
                if share_latch.join("build-info").is_file() {
                    return share_latch;
                }
            }
        }
    }
    // A dev run: `tauri dev` starts the binary from `src-tauri/target/debug`,
    // so walk up the tree to the repo root that holds `host/` and `desktop/`.
    if let Ok(exe) = env::current_exe() {
        let mut dir = exe.parent();
        for _ in 0..6 {
            let Some(here) = dir else { break };
            if here.join("host").is_dir() && here.join("desktop").is_dir() {
                return here.to_path_buf();
            }
            dir = here.parent();
        }
    }
    env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// The version and channel written into the package at build time.
pub fn build_info() -> (String, String) {
    let mut candidates = Vec::new();
    if let Some(path) = env::var_os("LATCH_BUILD_INFO") {
        candidates.push(PathBuf::from(path));
    }
    candidates.push(PathBuf::from("/usr/lib/latch/build-info"));
    candidates.push(lib_dir().join("build-info"));

    for path in candidates {
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let mut version = String::new();
        let mut channel = String::new();
        for line in text.lines() {
            let (key, value) = match line.split_once('=') {
                Some(pair) => pair,
                None => continue,
            };
            match key.trim() {
                "version" => version = value.trim().to_string(),
                "channel" => channel = value.trim().to_string(),
                _ => {}
            }
        }
        if !version.is_empty() {
            let channel = if channel.is_empty() {
                "beta".to_string()
            } else {
                channel
            };
            return (version, channel);
        }
    }
    // Run straight from a source tree: no package, so no release check either.
    ("dev".to_string(), "beta".to_string())
}

/// The host code: beside the package files, or one level up in the repo.
fn source_host_dir() -> Result<PathBuf, String> {
    let beside = lib_dir().join("host");
    if beside.is_dir() {
        return Ok(beside);
    }
    let up = lib_dir().join("../host");
    if up.is_dir() {
        return Ok(up);
    }
    Err("The Latch files are missing. Install Latch again.".to_string())
}

fn user_name() -> String {
    if let Ok(name) = env::var("USER") {
        if !name.is_empty() {
            return name;
        }
    }
    Command::new("id")
        .arg("-un")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|name| name.trim().to_string())
        .unwrap_or_default()
}

pub fn read_token() -> Option<String> {
    let text = fs::read_to_string(env_file()).ok()?;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("LATCH_TOKEN=") {
            let value = value.trim().trim_matches(['\'', '"']);
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn unit_active(unit: &str) -> bool {
    Command::new("systemctl")
        .args(["is-active", "--quiet", unit])
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn service_active() -> bool {
    unit_active("latchd.service")
}

/// What the Tailscale app on this laptop says.
enum Tailscale {
    /// The `tailscale` command is not on this machine.
    Missing,
    /// Installed, but not signed in or not running.
    Off(String),
    /// Signed in and up, with its `https://<host>.<tailnet>.ts.net` address.
    Ready(String),
}

#[derive(Deserialize)]
struct TailscaleStatus {
    #[serde(rename = "BackendState", default)]
    backend_state: String,
    #[serde(rename = "Self", default)]
    this_node: Option<TailscaleSelf>,
}

#[derive(Deserialize)]
struct TailscaleSelf {
    #[serde(rename = "DNSName", default)]
    dns_name: String,
}

/// The `tailscale` command. Look on PATH first, then in the usual places for
/// each OS, because a window started from the menu may have a short PATH.
fn tailscale_bin() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths) {
            candidates.push(dir.join("tailscale"));
            candidates.push(dir.join("tailscale.exe"));
        }
    }
    match env::consts::OS {
        "linux" => {
            for path in [
                "/usr/bin/tailscale",
                "/usr/sbin/tailscale",
                "/usr/local/bin/tailscale",
                "/snap/bin/tailscale",
            ] {
                candidates.push(PathBuf::from(path));
            }
        }
        "macos" => {
            for path in [
                "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
                "/opt/homebrew/bin/tailscale",
                "/usr/local/bin/tailscale",
            ] {
                candidates.push(PathBuf::from(path));
            }
        }
        "windows" => {
            for path in [
                r"C:\Program Files\Tailscale\tailscale.exe",
                r"C:\Program Files (x86)\Tailscale\tailscale.exe",
            ] {
                candidates.push(PathBuf::from(path));
            }
        }
        _ => {}
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Read one key from `/etc/os-release`. The value may be quoted.
fn os_field(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (name, value) = line.split_once('=')?;
        if name.trim() != key {
            return None;
        }
        Some(value.trim().trim_matches(['"', '\'']).to_string())
    })
}

/// The OS name, the command that installs Tailscale there, and its page.
struct Platform {
    label: String,
    install: String,
    url: String,
}

fn platform() -> Platform {
    match env::consts::OS {
        "linux" => {
            let text = fs::read_to_string("/etc/os-release").unwrap_or_default();
            let id = os_field(&text, "ID").unwrap_or_default().to_lowercase();
            let label = os_field(&text, "PRETTY_NAME")
                .or_else(|| os_field(&text, "NAME"))
                .unwrap_or_else(|| "Linux".to_string());
            let install = match id.as_str() {
                "arch" | "manjaro" | "endeavouros" => "sudo pacman -S tailscale".to_string(),
                _ => "curl -fsSL https://tailscale.com/install.sh | sh".to_string(),
            };
            Platform {
                label,
                install,
                url: "https://tailscale.com/download/linux".to_string(),
            }
        }
        "macos" => Platform {
            label: "macOS".to_string(),
            install: "brew install tailscale".to_string(),
            url: "https://tailscale.com/download/macos".to_string(),
        },
        "windows" => Platform {
            label: "Windows".to_string(),
            install: "winget install Tailscale.Tailscale".to_string(),
            url: "https://tailscale.com/download/windows".to_string(),
        },
        other => Platform {
            label: other.to_string(),
            install: String::new(),
            url: "https://tailscale.com/download".to_string(),
        },
    }
}

/// Read the state of the Tailscale the user installed. It only reads: this
/// window never changes the user's own Tailscale.
fn tailscale() -> Tailscale {
    let Some(bin) = tailscale_bin() else {
        return Tailscale::Missing;
    };
    let output = match Command::new(&bin).args(["status", "--json"]).output() {
        Ok(output) => output,
        Err(_) => return Tailscale::Missing,
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let Ok(status) = serde_json::from_str::<TailscaleStatus>(&text) else {
        return Tailscale::Off(
            "Tailscale is installed but not running. Open Tailscale and turn it on."
                .to_string(),
        );
    };
    match status.backend_state.as_str() {
        "Running" => {
            let name = status
                .this_node
                .map(|node| node.dns_name.trim_end_matches('.').to_string())
                .unwrap_or_default();
            if name.is_empty() {
                Tailscale::Off("Tailscale is on, but it has no name yet. Try again in a moment.".to_string())
            } else {
                Tailscale::Ready(format!("https://{name}"))
            }
        }
        "NeedsLogin" | "Starting" => Tailscale::Off(
            "Tailscale is not signed in. Sign in from this window.".to_string(),
        ),
        "Stopped" => Tailscale::Off(
            "Tailscale is off. Sign in from this window and Latch turns it on.".to_string(),
        ),
        _ => Tailscale::Off(
            "Tailscale is not ready. Sign in from this window.".to_string(),
        ),
    }
}

/// The sign-in page that `tailscale up` printed, kept for the window.
static LOGIN_LINK: OnceLock<Mutex<Option<String>>> = OnceLock::new();
/// The last lines `tailscale up` printed, for an error message.
static LOGIN_OUTPUT: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn login_link() -> &'static Mutex<Option<String>> {
    LOGIN_LINK.get_or_init(|| Mutex::new(None))
}

fn login_output() -> &'static Mutex<Vec<String>> {
    LOGIN_OUTPUT.get_or_init(|| Mutex::new(Vec::new()))
}

/// Read one pipe of `tailscale up` until it closes. Keep the lines, and keep
/// the sign-in page when one shows up.
fn read_login(pipe: impl Read) {
    for line in BufReader::new(pipe).lines().map_while(Result::ok) {
        let line = line.trim().to_string();
        if line.is_empty() {
            continue;
        }
        if let Some(part) = line
            .split_whitespace()
            .find(|part| part.starts_with("https://login.tailscale.com/"))
        {
            *login_link().lock().unwrap() = Some(part.trim_end_matches([',', '.']).to_string());
        }
        let mut lines = login_output().lock().unwrap();
        lines.push(line);
        if lines.len() > 20 {
            lines.remove(0);
        }
    }
}

/// Open a page in the browser of this desktop.
fn open_in_browser(url: &str) {
    let opener = match env::consts::OS {
        "macos" => "open",
        "windows" => "explorer",
        _ => "xdg-open",
    };
    let _ = Command::new(opener).arg(url).spawn();
}

/// Send a command to a program as root. The password prompt belongs to this
/// window, so the person never needs a terminal.
fn run_as_root(program: &str, args: &[&str]) -> Result<(), String> {
    let result = Command::new("pkexec")
        .arg(program)
        .args(args)
        .output()
        .map_err(|err| format!("The password prompt could not open: {err}"))?;
    if result.status.success() {
        return Ok(());
    }
    if matches!(result.status.code(), Some(126) | Some(127)) {
        return Err("The password was not given, so nothing changed.".to_string());
    }
    let text = String::from_utf8_lossy(&result.stderr);
    let message = text
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or("")
        .to_string();
    if message.is_empty() {
        Err(format!("{program} did not finish."))
    } else {
        Err(message)
    }
}

/// Start the Tailscale daemon when it is off. Needs the password prompt.
fn start_daemon() -> Result<(), String> {
    if unit_active("tailscaled") {
        return Ok(());
    }
    let started = run_as_root("systemctl", &["enable", "--now", "tailscaled"]);
    for _ in 0..40 {
        if unit_active("tailscaled") {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    match started {
        Err(message) => Err(message),
        Ok(()) => Err("Tailscale did not start. Try again.".to_string()),
    }
}

/// Turn Tailscale on and start the sign-in from this window.
///
/// Returns the page to open, when `tailscale up` prints one. The command keeps
/// running until the person signs in, so the window can ask for the state again
/// and fill in the address by itself.
pub fn sign_in() -> Result<Option<String>, String> {
    if matches!(tailscale(), Tailscale::Ready(_)) {
        return Ok(None);
    }
    let Some(bin) = tailscale_bin() else {
        return Err("Tailscale is not on this laptop yet. Get it first.".to_string());
    };
    start_daemon()?;

    *login_link().lock().unwrap() = None;
    login_output().lock().unwrap().clear();

    let mut child = Command::new("pkexec")
        .arg(&bin)
        .arg("up")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("Tailscale could not start: {err}"))?;

    if let Some(out) = child.stdout.take() {
        std::thread::spawn(move || read_login(out));
    }
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || read_login(err));
    }
    let mut child = Some(child);

    // `tailscale up` prints the page at once, then waits for the sign-in.
    for _ in 0..150 {
        if let Some(link) = login_link().lock().unwrap().clone() {
            open_in_browser(&link);
            if let Some(mut running) = child.take() {
                std::thread::spawn(move || {
                    let _ = running.wait();
                });
            }
            return Ok(Some(link));
        }
        let exited = match child.as_mut() {
            Some(running) => matches!(running.try_wait(), Ok(Some(_))),
            None => true,
        };
        if exited {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }

    match tailscale() {
        Tailscale::Ready(_) => Ok(None),
        _ => {
            let text = login_output().lock().unwrap().join(" ");
            if text.trim().is_empty() {
                Err("Tailscale did not open a sign-in page. Try again.".to_string())
            } else {
                Err(text)
            }
        }
    }
}

/// True when Tailscale Serve sends HTTPS traffic to the daemon.
fn serve_on() -> bool {
    let Some(bin) = tailscale_bin() else {
        return false;
    };
    let Ok(output) = Command::new(&bin)
        .args(["serve", "status", "--json"])
        .output()
    else {
        return false;
    };
    output.status.success()
        && String::from_utf8_lossy(&output.stdout).contains("127.0.0.1:8765")
}

pub fn snapshot() -> Snapshot {
    let (version, channel) = build_info();
    let token = read_token();
    let service_running = service_active();

    let (address, tailscale, detail) = match tailscale() {
        Tailscale::Ready(url) => (Some(url), "on", None),
        Tailscale::Off(message) => (None, "login", Some(message)),
        Tailscale::Missing => (None, "missing", None),
    };
    let platform = platform();

    let served = address.is_some() && serve_on();
    // Sign in first: nothing else can work until Tailscale is on.
    let state = if tailscale != "on" {
        State::Login
    } else if token.is_none() {
        State::Setup
    } else if service_running && served {
        State::Ready
    } else if address.is_some() {
        State::Fix
    } else {
        State::Network
    };

    let login_url = if tailscale == "on" {
        None
    } else {
        login_link().lock().unwrap().clone()
    };

    Snapshot {
        version,
        channel,
        state,
        address,
        token,
        tailscale: tailscale.to_string(),
        detail,
        login_url,
        platform: platform.label,
        install: platform.install,
        install_url: platform.url,
    }
}

fn copy_host_files() -> Result<(), String> {
    let source = source_host_dir()?;
    let dest = host_dir();
    fs::create_dir_all(&dest).map_err(|err| format!("A file could not be saved: {err}"))?;
    for name in HOST_FILES {
        fs::copy(source.join(name), dest.join(name))
            .map_err(|err| format!("A file could not be saved: {name}: {err}"))?;
    }
    // The vendored WebAuthn package, which passkey.py loads.
    copy_tree(&source.join("vendor"), &dest.join("vendor"))?;
    Ok(())
}

fn copy_tree(from: &std::path::Path, to: &std::path::Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|err| format!("A folder could not be saved: {err}"))?;
    for entry in fs::read_dir(from).map_err(|err| format!("A folder could not be read: {err}"))? {
        let entry = entry.map_err(|err| format!("A folder could not be read: {err}"))?;
        let target = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)
                .map_err(|err| format!("A file could not be saved: {err}"))?;
        }
    }
    Ok(())
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    fs::File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|err| format!("No secure random source: {err}"))?;
    let mut token = String::with_capacity(64);
    for byte in bytes {
        token.push_str(&format!("{byte:02x}"));
    }
    Ok(token)
}

/// Keep an existing token, so a phone that is already paired still works.
fn write_env_if_missing() -> Result<(), String> {
    if read_token().is_some() {
        return Ok(());
    }
    let path = env_file();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("A file could not be saved: {err}"))?;
    }
    let token = random_token()?;
    let text = format!(
        "# Latch host token. Keep this file 0600.\nLATCH_TOKEN={token}\n\nLATCH_ALLOW_UNLOCK=1\nLATCH_ALLOW_POWER=1\n"
    );
    fs::write(&path, text).map_err(|err| format!("A file could not be saved: {err}"))?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
        .map_err(|err| format!("A file could not be saved: {err}"))?;
    Ok(())
}

/// The old per-session unit would fight the boot unit for the port.
fn disable_user_unit() {
    let _ = Command::new("systemctl")
        .args(["--user", "disable", "--now", "latchd.service"])
        .status();
}

/// The root helper: beside the package files, or in the repo.
fn root_helper() -> Option<PathBuf> {
    let lib = lib_dir();
    let mut candidates = vec![
        lib.join("latch-setup-root"),
        lib.join("../latch-setup-root"),
        lib.join("desktop/latch-setup-root"),
    ];
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("latch-setup-root"));
            candidates.push(dir.join("../lib/latch/latch-setup-root"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Install the service, the auto-login file, the polkit rule and Tailscale
/// Serve as root. Serve needs root unless the user is the operator.
fn install_system_files() -> Result<(), String> {
    let Some(helper) = root_helper() else {
        return Err("The setup helper is missing. Install Latch again.".to_string());
    };
    let result = Command::new("pkexec")
        .arg(&helper)
        .arg(user_name())
        .output()
        .map_err(|err| format!("The password prompt could not open: {err}"))?;

    if result.status.success() {
        return Ok(());
    }
    if matches!(result.status.code(), Some(126) | Some(127)) {
        return Err("The password was not given, so nothing changed.".to_string());
    }
    let text = String::from_utf8_lossy(&result.stderr);
    let message = text
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or("")
        .to_string();
    if message.is_empty() {
        Err("Setup did not finish.".to_string())
    } else {
        Err(message)
    }
}

/// Do the whole setup.
pub fn run_setup() -> Result<(), String> {
    copy_host_files()?;
    write_env_if_missing()?;
    fs::create_dir_all(state_dir()).map_err(|err| format!("A file could not be saved: {err}"))?;
    disable_user_unit();

    match tailscale() {
        Tailscale::Ready(_) => {}
        Tailscale::Missing => {
            let here = platform();
            let step = if here.install.is_empty() {
                String::new()
            } else {
                format!(" Run: {}", here.install)
            };
            return Err(format!(
                "Install Tailscale on {} first, then press Try again.{step}",
                here.label
            ));
        }
        Tailscale::Off(message) => return Err(message),
    }

    install_system_files()
}

#[derive(Serialize, Deserialize, Debug)]
struct CachedUpdate {
    checked: u64,
    latest: String,
    url: String,
}

struct Release {
    version: String,
    url: String,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|span| span.as_secs())
        .unwrap_or(0)
}

/// `1.2.3` or `v1.2.3` to numbers, or None.
fn version_tuple(text: &str) -> Option<(u64, u64, u64)> {
    let trimmed = text.trim().trim_start_matches(['v', 'V']);
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let major = parts[0].parse().ok()?;
    let minor = parts[1].parse().ok()?;
    let patch = parts[2].parse().ok()?;
    Some((major, minor, patch))
}

/// The newest official release with a desktop package.
fn fetch_latest_release() -> Option<Release> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("Latch-Setup")
        .build()
        .ok()?;
    let response = client
        .get(GITHUB_LATEST)
        .header("Accept", "application/vnd.github+json")
        .send()
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let data: serde_json::Value = response.json().ok()?;

    let tag = data.get("tag_name")?.as_str()?.to_string();
    version_tuple(&tag)?;

    let mut url = data
        .get("html_url")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    if let Some(assets) = data.get("assets").and_then(|value| value.as_array()) {
        for asset in assets {
            let name = asset.get("name").and_then(|value| value.as_str()).unwrap_or("");
            if name.ends_with("-desktop.deb") {
                if let Some(download) = asset
                    .get("browser_download_url")
                    .and_then(|value| value.as_str())
                {
                    url = download.to_string();
                }
                break;
            }
        }
    }

    Some(Release {
        version: tag.trim_start_matches(['v', 'V']).to_string(),
        url,
    })
}

/// A newer official release, checked at most once a day.
///
/// Returns None when the version is current or the answer is not known.
pub fn check_for_update(version: &str) -> Option<Update> {
    let path = update_cache();
    let mut cache: Option<CachedUpdate> = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());

    let now = now_secs();
    let stale = match &cache {
        Some(entry) => now.saturating_sub(entry.checked) >= CHECK_SECONDS,
        None => true,
    };

    if stale {
        let found = fetch_latest_release()?;
        let next = CachedUpdate {
            checked: now,
            latest: found.version,
            url: found.url,
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string(&next) {
            let _ = fs::write(&path, text);
        }
        cache = Some(next);
    }

    let cache = cache?;
    let current = version_tuple(version)?;
    let latest = version_tuple(&cache.latest)?;
    if latest <= current {
        return None;
    }
    Some(Update {
        version: cache.latest,
        url: cache.url,
    })
}

/// A program on PATH, or in the usual system folders. A window started from
/// the menu may have a short PATH.
fn find_bin(name: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths) {
            candidates.push(dir.join(name));
        }
    }
    for dir in ["/usr/bin", "/usr/local/bin", "/bin", "/snap/bin"] {
        candidates.push(PathBuf::from(dir).join(name));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// The optional programs the window can add, and whether they are here.
pub fn optional_tools() -> Vec<OptionalTool> {
    let linux = env::consts::OS == "linux";
    vec![
        OptionalTool {
            id: "playerctl".to_string(),
            name: "Media control".to_string(),
            summary: "Play, pause, skip a track and set the volume from your phone. Adds the Media card."
                .to_string(),
            installed: find_bin("playerctl").is_some(),
            note: if linux {
                None
            } else {
                Some("Linux only.".to_string())
            },
        },
        OptionalTool {
            id: "boreas".to_string(),
            name: "Fan and power tuning".to_string(),
            summary: "Performance modes, fan speed and the charge limit on ASUS laptops. Adds the Tuning tab."
                .to_string(),
            installed: find_bin("boreasctl").is_some() && find_bin("boreasd").is_some(),
            note: Some(
                "ASUS ROG and TUF laptops only. It turns asusd off while it is installed."
                    .to_string(),
            ),
        },
    ]
}

/// The package manager this system uses, with its install arguments.
fn package_manager(package: &str) -> Option<(&'static str, Vec<String>)> {
    for (program, args) in [
        ("apt-get", ["install", "-y"]),
        ("pacman", ["-S", "--noconfirm"]),
        ("dnf", ["install", "-y"]),
    ] {
        if find_bin(program).is_some() {
            let mut argv: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
            argv.push(package.to_string());
            return Some((program, argv));
        }
    }
    None
}

fn install_playerctl() -> Result<(), String> {
    if find_bin("playerctl").is_some() {
        return Ok(());
    }
    let Some((program, argv)) = package_manager("playerctl") else {
        return Err(
            "This system has no package manager Latch knows. Install playerctl by hand."
                .to_string(),
        );
    };
    let args: Vec<&str> = argv.iter().map(String::as_str).collect();
    run_as_root(program, &args)?;
    if find_bin("playerctl").is_none() {
        return Err("The install finished, but playerctl is still missing.".to_string());
    }
    Ok(())
}

/// Boreas comes as a git checkout with an install script of its own.
const BOREAS_INSTALL: &str = "set -e; \
dir=$(mktemp -d); \
trap 'rm -rf \"$dir\"' EXIT; \
git clone --depth 1 https://github.com/Yusuf-Yonturk/boreas.git \"$dir/boreas\"; \
cd \"$dir/boreas\"; \
./install.sh";

fn install_boreas() -> Result<(), String> {
    if find_bin("boreasctl").is_some() && find_bin("boreasd").is_some() {
        return Ok(());
    }
    if find_bin("git").is_none() {
        return Err("git is not installed, so Boreas cannot be downloaded.".to_string());
    }
    run_as_root("bash", &["-c", BOREAS_INSTALL])?;
    if find_bin("boreasctl").is_none() || find_bin("boreasd").is_none() {
        return Err(
            "The install finished, but Boreas is not on this laptop. Check that it supports this model."
                .to_string(),
        );
    }
    Ok(())
}

/// Install one optional program. The password prompt belongs to this window.
pub fn install_tool(id: &str) -> Result<(), String> {
    if env::consts::OS != "linux" {
        return Err("Latch cannot install it on this system. Use the project page.".to_string());
    }
    match id {
        "playerctl" => install_playerctl(),
        "boreas" => install_boreas(),
        other => Err(format!("Unknown tool: {other}")),
    }
}

/// Print the state without a window, like the old `--self-test`.
pub fn self_test() {
    let state = snapshot();
    println!("version: {} ({})", state.version, state.channel);
    let label = match state.state {
        State::Ready => "ready",
        State::Fix => "fix",
        State::Network => "network",
        State::Login => "login",
        State::Setup => "setup",
    };
    println!("state: {label}");
    println!("platform: {}", state.platform);
    println!(
        "install: {}",
        if state.install.is_empty() {
            "-"
        } else {
            state.install.as_str()
        }
    );
    println!("address: {}", state.address.as_deref().unwrap_or("-"));
    println!(
        "token: {}",
        if state.token.is_some() { "set" } else { "none" }
    );
}
