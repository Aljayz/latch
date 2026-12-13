use serde::Serialize;

/// What the window shows. The Rust side decides it, so the page never guesses.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Setup,
    Network,
    Login,
    Fix,
    Ready,
}

/// An optional program the window can install for the person.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OptionalTool {
    pub id: String,
    pub name: String,
    pub summary: String,
    /// True when the program is on this machine already.
    pub installed: bool,
    /// A line about limits, like "ASUS laptops only".
    pub note: Option<String>,
}

/// A newer official release.
#[derive(Serialize, Clone, Debug)]
pub struct Update {
    pub version: String,
    pub url: String,
}

/// One full picture of the laptop, sent as one message.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: String,
    pub channel: String,
    pub state: State,
    pub address: Option<String>,
    pub token: Option<String>,
    /// What the Tailscale app on this laptop says: "missing", "off", "login"
    /// or "on".
    pub tailscale: String,
    /// A line from the system, when something is not ready.
    pub detail: Option<String>,
    /// The Tailscale sign-in page, once one is open. None when signed in.
    pub login_url: Option<String>,
    /// The OS name, like "Linux Mint 22.1" or "macOS".
    pub platform: String,
    /// The command that installs Tailscale on this OS. Empty when not known.
    pub install: String,
    /// The Tailscale download page for this OS.
    pub install_url: String,
}
