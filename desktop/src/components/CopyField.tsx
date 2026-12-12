import { Check, Copy, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { copyText } from "../lib/api";

type Props = {
  label: string;
  value: string;
  hint?: string;
};

/** A read-only value with its own Copy button. */
export function CopyField({ label, value, hint }: Props) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    };
  }, []);

  const copy = async () => {
    try {
      await copyText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
    }
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };

  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between">
        <span className="text-[10px] font-medium uppercase tracking-[2px] text-fog-500">
          {label}
        </span>
        {hint ? <span className="text-[10px] text-fog-500">{hint}</span> : null}
      </div>
      <div className="mt-1.5 flex items-start gap-2">
        <code
          data-selectable
          className="min-w-0 flex-1 break-all rounded-lg bg-ink-950/70 px-2.5 py-2 font-mono text-[12px] leading-5 text-fog-300 ring-1 ring-inset ring-ink-700"
        >
          {value}
        </code>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${label.toLowerCase()}`}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-ink-700 bg-ink-800 px-2.5 text-[11px] text-fog-300 transition hover:border-fog-500 hover:text-fog-100 active:translate-y-px"
        >
          {state === "copied" ? (
            <Check size={13} className="text-mint-400" />
          ) : state === "failed" ? (
            <Copy size={13} className="text-rose-400" />
          ) : (
            <Copy size={13} />
          )}
          {state === "copied" ? "Copied" : state === "failed" ? "Failed" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span className="flex items-center gap-2 text-fog-400">
      <Loader2 size={14} className="animate-spin" />
      {label}
    </span>
  );
}
