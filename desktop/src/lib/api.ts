import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";

/** The channel the package was built for. */
export type Channel = "stable" | "beta";

/** The four states of the laptop, decided by the Rust side. */
export type State = "setup" | "network" | "login" | "fix" | "ready";

/** What the Tailscale app on this laptop says. */
export type Tailscale = "missing" | "off" | "login" | "on";

export type Update = {
  version: string;
  url: string;
};

/** One optional program the window can install. */
export type OptionalTool = {
  id: string;
  name: string;
  summary: string;
  installed: boolean;
  note: string | null;
};

/** One full picture of the laptop. The UI never polls for pieces of it. */
export type Snapshot = {
  version: string;
  channel: Channel;
  state: State;
  address: string | null;
  token: string | null;
  /** "missing": not installed. "off"/"login": needs sign-in. "on": ready. */
  tailscale: Tailscale;
  /** A line from the system, when something is not ready. */
  detail: string | null;
  /** The Tailscale sign-in page, once one is open. Null when signed in. */
  loginUrl: string | null;
  /** The OS name, like "Linux Mint 22.1" or "macOS". */
  platform: string;
  /** The command that installs Tailscale on this OS. May be empty. */
  install: string;
  /** The Tailscale download page for this OS. */
  installUrl: string;
};

export const getSnapshot = () => invoke<Snapshot>("snapshot");

/** Do the whole setup, then return the new snapshot. */
export const runSetup = () => invoke<Snapshot>("run_setup");

/** Turn Tailscale on and open its sign-in page. Returns the page, if any. */
export const signIn = () => invoke<string | null>("sign_in");

/** Ask GitHub once a day, and only in a stable build. */
export const checkUpdate = () => invoke<Update | null>("check_update");

/** The optional programs, and whether this laptop has them. */
export const getOptionalTools = () => invoke<OptionalTool[]>("optional_tools");

/** Install one optional program. It asks for the password once. */
export const installTool = (id: string) => invoke<void>("install_tool", { id });

export const copyText = (value: string) => writeText(value);

export const openLink = (url: string) => openUrl(url);
