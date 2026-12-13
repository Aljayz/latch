import { CircleAlert, CircleCheck, Download, RefreshCw, Wrench } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  getOptionalTools,
  installTool,
  type OptionalTool,
} from "../lib/api";

/**
 * Optional programs, kept out of the way until someone opens Advanced.
 * The window only sends the id; the Rust side picks the fixed command.
 */
export function Advanced() {
  const [tools, setTools] = useState<OptionalTool[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTools(await getOptionalTools());
    } catch (problem) {
      setError(describe(problem));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async (tool: OptionalTool) => {
    if (busy) {
      return;
    }
    setBusy(tool.id);
    setNotice(null);
    setError(null);
    try {
      await installTool(tool.id);
      setNotice(`${tool.name} is installed. Open the Latch app again to see it.`);
    } catch (problem) {
      setError(describe(problem));
    } finally {
      await load();
      setBusy(null);
    }
  };

  return (
    <details className="group mt-4 rounded-xl border border-ink-700 bg-ink-900/70 px-3.5 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-2">
        <Wrench size={14} className="text-fog-400" />
        <p className="text-[10px] font-medium uppercase tracking-[2px] text-fog-500">
          Advanced
        </p>
        <span className="ml-auto text-[10.5px] text-fog-500 group-open:hidden">
          Optional features
        </span>
      </summary>

      <p className="mt-2 text-[12px] leading-5 text-fog-400">
        Add extra features to Latch. Each install asks for your password one time.
      </p>

      {tools === null ? (
        <p className="mt-2 text-[12px] text-fog-400">Checking this laptop…</p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {tools.map((tool) => (
            <li
              key={tool.id}
              className="flex items-start gap-3 rounded-lg border border-ink-700 bg-ink-800/60 px-3 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium leading-5 text-fog-100">{tool.name}</p>
                <p className="mt-0.5 text-[11.5px] leading-4 text-fog-400">{tool.summary}</p>
                {tool.note ? (
                  <p className="mt-1 text-[11px] leading-4 text-fog-500">{tool.note}</p>
                ) : null}
              </div>
              {tool.installed ? (
                <span className="mt-0.5 flex shrink-0 items-center gap-1 rounded-full border border-mint-400/40 px-2 py-0.5 text-[10.5px] font-medium text-mint-300">
                  <CircleCheck size={11} />
                  Installed
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void install(tool)}
                  disabled={busy !== null}
                  className="mt-0.5 flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-ink-700 px-2.5 text-[11.5px] font-medium text-fog-300 transition hover:border-fog-500 hover:text-fog-100 disabled:cursor-default disabled:text-fog-500"
                >
                  {busy === tool.id ? (
                    <RefreshCw size={12} className="animate-spin" />
                  ) : (
                    <Download size={12} />
                  )}
                  {busy === tool.id ? "Installing…" : "Install"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {notice ? (
        <p className="mt-2.5 flex items-start gap-2 text-[12px] leading-5 text-mint-300">
          <CircleCheck size={13} className="mt-0.5 shrink-0" />
          {notice}
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-400/5 px-2.5 py-2 text-[12px] leading-5 text-rose-400"
        >
          <CircleAlert size={13} className="mt-0.5 shrink-0" />
          {error}
        </p>
      ) : null}
    </details>
  );
}

function describe(problem: unknown): string {
  if (typeof problem === "string" && problem.trim()) {
    return problem;
  }
  if (problem instanceof Error && problem.message) {
    return problem.message;
  }
  return "Something went wrong. Try again.";
}
