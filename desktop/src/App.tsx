import {
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  LogIn,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import logo from "./assets/logo.png";
import { Advanced } from "./components/Advanced";
import { CopyField, Spinner } from "./components/CopyField";
import {
  checkUpdate,
  getSnapshot,
  openLink,
  runSetup,
  signIn,
  type Snapshot,
  type Update,
} from "./lib/api";

const STEPS = [
  "Open Latch on your phone.",
  "Type the address.",
  "Type the token, then press Save and connect.",
];

type Busy = null | "setup" | "refresh" | "signin";

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The Tailscale sign-in page, shown until the sign-in is done. */
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  /** True while the window watches for the end of the Tailscale sign-in. */
  const [waiting, setWaiting] = useState(false);
  /** Stops the automatic setup from running twice for one sign-in. */
  const afterSignIn = useRef(false);

  const load = useCallback(async () => {
    try {
      setSnapshot(await getSnapshot());
    } catch (problem) {
      setError(describe(problem));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A stable build asks GitHub once a day. A beta build never asks.
  useEffect(() => {
    if (snapshot?.channel !== "stable") {
      return;
    }
    let alive = true;
    checkUpdate()
      .then((found) => {
        if (alive && found) {
          setUpdate(found);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [snapshot?.channel]);

  const setup = async () => {
    if (busy) {
      return;
    }
    setBusy("setup");
    setError(null);
    setNotice(null);
    try {
      const next = await runSetup();
      setSnapshot(next);
      if (next.state === "ready") {
        setNotice("Done. Type these two values into your phone.");
      }
    } catch (problem) {
      setError(describe(problem));
      await load();
    } finally {
      setBusy(null);
    }
  };

  // While a Tailscale sign-in runs, ask the system for the new state until it
  // is signed in. Then stop, so the window is quiet again.
  useEffect(() => {
    if (!waiting) {
      return;
    }
    const timer = window.setInterval(() => {
      void load();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  // The sign-in is done: finish the setup here, so no button is needed.
  useEffect(() => {
    if (!snapshot) {
      return;
    }
    if (snapshot.tailscale !== "on") {
      afterSignIn.current = false;
      return;
    }
    if (loginUrl) {
      setLoginUrl(null);
    }
    if (!waiting) {
      return;
    }
    setWaiting(false);
    if (snapshot.state === "ready") {
      setNotice("Tailscale is signed in.");
      return;
    }
    if (afterSignIn.current) {
      return;
    }
    afterSignIn.current = true;
    setNotice("Tailscale is signed in. Latch finishes the rest now.");
    void setup();
  }, [snapshot, waiting, loginUrl]);

  const startSignIn = async () => {
    if (busy) {
      return;
    }
    setBusy("signin");
    setError(null);
    setNotice(null);
    try {
      const url = await signIn();
      setLoginUrl(url);
      setWaiting(true);
      await load();
    } catch (problem) {
      setError(describe(problem));
      setWaiting(false);
      await load();
    } finally {
      setBusy(null);
    }
  };

  const retry = async () => {
    setBusy("refresh");
    setError(null);
    setNotice(null);
    await load();
    setBusy(null);
  };

  const onAction = () => {
    if (!snapshot) {
      return;
    }
    if (snapshot.tailscale === "missing") {
      void openLink(snapshot.installUrl);
      return;
    }
    // Nothing works before the sign-in, so that is the only first move.
    if (snapshot.tailscale !== "on") {
      void startSignIn();
      return;
    }
    if (snapshot.state === "network") {
      void retry();
      return;
    }
    void setup();
  };

  if (!snapshot) {
    return (
      <main className="flex h-full flex-col items-center justify-center gap-3">
        <Spinner label="Checking this laptop…" />
        {error ? <p className="max-w-[320px] text-center text-sm text-rose-400">{error}</p> : null}
      </main>
    );
  }

  const beta = snapshot.channel === "beta";
  const ready = snapshot.state === "ready";
  const signedIn = snapshot.tailscale === "on";
  const showFields = ready || snapshot.state === "fix";
  const link = signedIn ? null : loginUrl ?? snapshot.loginUrl;

  return (
    <main className="flex h-full flex-col overflow-y-auto px-7 py-6">
      <header className="flex items-center gap-3">
        <img
          src={logo}
          alt=""
          className="h-9 w-9 shrink-0 object-contain"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold leading-6 tracking-tight">Latch</h1>
            {beta ? (
              <span className="rounded-full border border-amber-400/60 px-1.5 py-px text-[9px] font-semibold uppercase tracking-[1.5px] text-amber-400">
                Beta
              </span>
            ) : null}
          </div>
          <p className="text-[11px] leading-4 text-fog-500">Control this laptop from your phone.</p>
        </div>
      </header>

      <StatusRow snapshot={snapshot} />

      <p className="mt-2 text-[13px] leading-5 text-fog-300">{describeState(snapshot)}</p>

      {showFields && snapshot.address && snapshot.token ? (
        <section className="mt-4 space-y-3.5 rounded-xl border border-ink-700 bg-ink-900/70 p-3.5">
          <CopyField label="Address" value={snapshot.address} />
          <CopyField label="Token" value={snapshot.token} hint="Keep it private" />
        </section>
      ) : null}

      <section className="mt-4 rounded-xl border border-ink-700 bg-ink-900/70 px-3.5 py-3">
        <div className="flex items-center gap-2">
          <LogIn size={14} className="text-fog-400" />
          <p className="text-[10px] font-medium uppercase tracking-[2px] text-fog-500">
            Tailscale on this device
          </p>
          <span className="ml-auto truncate text-[10.5px] text-fog-500">
            {snapshot.platform}
          </span>
        </div>
        <p className="mt-2 text-[12.5px] leading-5 text-fog-300">
          {tailscaleLine(snapshot)}
        </p>
        {snapshot.tailscale === "missing" ? (
          <div className="mt-2.5 space-y-2">
            {snapshot.install ? (
              <CopyField label={`Install on ${snapshot.platform}`} value={snapshot.install} />
            ) : null}
            <button
              type="button"
              onClick={() => void openLink(snapshot.installUrl)}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-ink-700 text-[12.5px] font-medium text-fog-300 transition hover:border-fog-500 hover:text-fog-100"
            >
              Get Tailscale
              <ArrowUpRight size={13} />
            </button>
          </div>
        ) : null}
        {link ? (
          <div className="mt-2.5 space-y-2">
            <CopyField
              label="Sign-in page"
              value={link}
              hint="Open it to sign in"
            />
            <button
              type="button"
              onClick={() => void openLink(link)}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-ink-700 text-[12.5px] font-medium text-fog-300 transition hover:border-fog-500 hover:text-fog-100"
            >
              Open the sign-in page again
              <ArrowUpRight size={13} />
            </button>
          </div>
        ) : null}
        {waiting && !signedIn ? (
          <p className="mt-2.5 flex items-start gap-2 text-[12px] leading-5 text-amber-400">
            <RefreshCw size={13} className="mt-0.5 shrink-0 animate-spin" />
            Waiting for you to finish signing in. This window checks by itself.
          </p>
        ) : null}
      </section>

      {!ready ? (
        <section className="mt-4 rounded-xl border border-ink-700 bg-ink-900/70 px-3.5 py-3">
          <div className="flex items-center gap-2">
            <CircleHelp size={14} className="text-fog-400" />
            <p className="text-[10px] font-medium uppercase tracking-[2px] text-fog-500">
              Help with setup
            </p>
          </div>
          <ol className="mt-2 space-y-1.5">
            {helpSteps(snapshot).map((step, index) => (
              <li
                key={step}
                className="flex gap-2 text-[12.5px] leading-5 text-fog-300"
              >
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ink-800 text-[9px] font-semibold text-fog-400">
                  {index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {showFields ? (
        <section className="mt-4">
          <p className="text-[10px] font-medium uppercase tracking-[2px] text-fog-500">
            On your phone
          </p>
          <ol className="mt-2 space-y-1">
            {STEPS.map((step, index) => (
              <li key={step} className="flex gap-2 text-[12.5px] leading-5 text-fog-300">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ink-800 text-[9px] font-semibold text-fog-400">
                  {index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {notice ? (
        <p className="mt-3 flex items-start gap-2 text-[12.5px] leading-5 text-mint-300">
          <CircleCheck size={14} className="mt-0.5 shrink-0" />
          {notice}
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-400/5 px-2.5 py-2 text-[12.5px] leading-5 text-rose-400"
        >
          <CircleAlert size={14} className="mt-0.5 shrink-0" />
          {error}
        </p>
      ) : null}

      {!ready ? (
        <button
          type="button"
          onClick={onAction}
          disabled={busy !== null}
          className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-mint-500 text-[13px] font-semibold text-ink-950 transition hover:bg-mint-400 disabled:cursor-default disabled:bg-ink-700 disabled:text-fog-400"
        >
          {busy === "setup" ? (
            <>
              <RefreshCw size={15} className="animate-spin" />
              Setting up…
            </>
          ) : busy === "refresh" ? (
            <>
              <RefreshCw size={15} className="animate-spin" />
              Checking…
            </>
          ) : busy === "signin" ? (
            <>
              <RefreshCw size={15} className="animate-spin" />
              Turning on Tailscale…
            </>
          ) : snapshot.tailscale === "missing" ? (
            "Get Tailscale"
          ) : snapshot.tailscale !== "on" ? (
            "Sign in to Tailscale"
          ) : snapshot.state === "network" ? (
            "Check again"
          ) : snapshot.state === "fix" ? (
            "Try again"
          ) : (
            "Set up this laptop"
          )}
        </button>
      ) : null}

      {update ? (
        <div className="mt-3 flex items-center gap-3 rounded-xl border border-amber-400/30 bg-amber-400/5 px-3 py-2.5">
          <p className="flex-1 text-[12px] leading-5 text-amber-400">
            Version {update.version} is ready. Download it, then open the file.
          </p>
          {update.url ? (
            <button
              type="button"
              onClick={() => void openLink(update.url)}
              className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-amber-400 underline decoration-amber-400/40 underline-offset-2 hover:decoration-amber-400"
            >
              Get the update
              <ArrowUpRight size={13} />
            </button>
          ) : null}
        </div>
      ) : null}

      {ready ? <Advanced /> : null}

      <footer className="mt-auto pt-5">
        <p className="text-[10.5px] leading-4 text-fog-500">
          Latch starts by itself when this laptop turns on.
        </p>
        <p className="mt-1 flex items-center gap-2 font-mono text-[10.5px] text-fog-500">
          Latch {snapshot.version}
          {beta ? (
            <span className="rounded bg-ink-700 px-1.5 py-px text-[9px] font-semibold uppercase tracking-[1.5px] text-fog-300">
              Beta
            </span>
          ) : null}
        </p>
      </footer>
    </main>
  );
}

function StatusRow({ snapshot }: { snapshot: Snapshot }) {
  const ready = snapshot.state === "ready";
  return (
    <div className="mt-5 flex items-center gap-2">
      {ready ? (
        <ShieldCheck size={15} className="text-mint-400" />
      ) : snapshot.state === "network" ? (
        <WifiOff size={15} className="text-amber-400" />
      ) : (
        <ShieldCheck size={15} className="text-amber-400" />
      )}
      <h2 className="text-[13.5px] font-semibold tracking-tight text-fog-100">
        {title(snapshot)}
      </h2>
      <span
        className={`ml-auto h-1.5 w-1.5 rounded-full ${
          ready ? "bg-mint-400" : "bg-amber-400"
        }`}
      />
    </div>
  );
}

function title(snapshot: Snapshot): string {
  switch (snapshot.state) {
    case "ready":
      return "Latch is running";
    case "network":
      return "Not connected yet";
    case "login":
      return "Sign in to Tailscale";
    case "fix":
      return "Needs a fix";
    default:
      return "Not set up yet";
  }
}

function describeState(snapshot: Snapshot): string {
  switch (snapshot.state) {
    case "ready":
      return "Type these two values into the Latch app on your phone. Keep the token private.";
    case "network":
      return snapshot.detail ?? "Press Check again in a moment.";
    case "login":
      return snapshot.tailscale === "missing"
        ? "Get Tailscale first. Then sign in from this window and press Set up this laptop."
        : "Press Sign in to Tailscale. This window opens the sign-in page and waits for you.";
    case "fix":
      return "Latch is set up, but its service or Tailscale Serve is not running. Press Try again.";
    default:
      return "One click sets up this laptop. It asks for your password once, because it adds a background service.";
  }
}

function tailscaleLine(snapshot: Snapshot): string {
  switch (snapshot.tailscale) {
    case "missing":
      return `${snapshot.platform} does not have Tailscale yet. Install it, then sign in from this window.`;
    case "on":
      return "Tailscale is on and signed in. Your phone reaches this laptop over it.";
    default:
      return (
        snapshot.detail ??
        "Tailscale is installed but not signed in. Sign in from this window."
      );
  }
}

/** The steps a person follows while the laptop is not ready. */
function helpSteps(snapshot: Snapshot): string[] {
  const install = snapshot.install
    ? `Get Tailscale for ${snapshot.platform} with the button in the box above.`
    : `Get Tailscale for ${snapshot.platform} from the Get Tailscale page.`;
  return [
    install,
    "Press Sign in to Tailscale. This window opens the sign-in page in your browser.",
    "Finish the sign-in there, then come back. Latch checks by itself and turns green.",
    "Press Set up this laptop. It asks for your password one time, because it adds a background service.",
    "Open Latch on your phone and type the address and token shown here.",
  ];
}

/** Tauri rejects with a string; anything else is unusual. */
function describe(problem: unknown): string {
  if (typeof problem === "string" && problem.trim()) {
    return problem;
  }
  if (problem instanceof Error && problem.message) {
    return problem.message;
  }
  return "Something went wrong. Try again.";
}
