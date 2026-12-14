"use client";

// Small UI primitives on the Niara design tokens (src/app/globals.css).
import { useState, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { AlertTriangle, Check, CheckCircle2, Copy, ExternalLink, Loader2 } from "lucide-react";
import { explorerTx } from "@/lib/config";
import { useI18n } from "./providers";

export function Card({ title, children, className = "" }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-border bg-bg-surface p-5 sm:p-6 ${className}`}>
      {title ? <h2 className="mb-4 text-lg font-semibold">{title}</h2> : null}
      {children}
    </section>
  );
}

type Variant = "primary" | "secondary" | "danger" | "ghost";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-gradient-primary text-text-primary hover:opacity-90",
  secondary: "border border-border bg-bg-elevated text-text-primary hover:border-accent-blue/60",
  danger: "border border-negative/50 bg-negative/10 text-negative hover:bg-negative/20",
  ghost: "text-text-secondary hover:text-text-primary",
};

/** The classes of a Button, for links that look like one. */
export function buttonClass(variant: Variant = "primary"): string {
  return `inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]}`;
}

export function Button({
  variant = "primary",
  busy = false,
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || busy} className={`${buttonClass(variant)} ${className}`}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm text-text-secondary">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-text-muted">{hint}</span> : null}
    </label>
  );
}

const inputClass =
  "w-full rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none";

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputClass} ${props.className ?? ""}`} />;
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`${inputClass} font-mono text-sm ${props.className ?? ""}`} />;
}

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success" | "warning"; children: ReactNode }) {
  const styles = {
    info: "border-accent-blue/40 bg-accent-blue/10",
    error: "border-negative/40 bg-negative/10",
    success: "border-positive/40 bg-positive/10",
    warning: "border-warning/40 bg-warning/10",
  }[kind];
  const Icon = kind === "success" ? CheckCircle2 : kind === "info" ? null : AlertTriangle;
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`flex gap-2 rounded-md border px-3 py-2.5 text-sm text-text-primary ${styles}`}>
      {Icon ? <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : null}
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

export function short(address: string, n = 4): string {
  return address.length > 2 * n + 1 ? `${address.slice(0, n)}…${address.slice(-n)}` : address;
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          // clipboard unavailable
        }
      }}
      className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-text-secondary hover:text-text-primary"
      aria-label={label ?? t.common.copy}
    >
      {done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      {done ? t.common.copied : (label ?? t.common.copy)}
    </button>
  );
}

/**
 * A long key in monospace, complete and copyable whole (no ellipsis, no character added to the text):
 * on one line where it fits, otherwise in exactly 2 lines, broken in the middle (the only break
 * opportunity is the <wbr> between the halves, so it can never wrap into 3 lines).
 */
export function SplitKey({ value, className = "", ...rest }: { value: string; className?: string } & Omit<HTMLAttributes<HTMLSpanElement>, "children">) {
  const mid = Math.ceil(value.length / 2);
  return (
    <Mono {...rest} className={`min-w-0 max-w-full text-xs sm:text-sm [overflow-wrap:normal] [word-break:normal] ${className}`}>
      {value.slice(0, mid)}
      <wbr />
      {value.slice(mid)}
    </Mono>
  );
}

export function Mono({ children, className = "", ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span {...rest} className={`font-mono tabular-nums text-text-primary ${className}`}>
      {children}
    </span>
  );
}

export function TxLink({ signature }: { signature: string }) {
  const { t } = useI18n();
  return (
    <a
      href={explorerTx(signature)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-accent-cyan hover:underline"
      data-testid="tx-link"
    >
      {t.common.viewOnExplorer}
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
    </a>
  );
}

export function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-border/60 py-2.5 last:border-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
      <dt className="text-sm text-text-muted">{label}</dt>
      <dd className="min-w-0 break-all text-sm text-text-primary sm:text-right">{children}</dd>
    </div>
  );
}

export function PageTitle({ children, sub, icon }: { children: ReactNode; sub?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className={`text-2xl font-semibold sm:text-3xl${icon ? " flex items-center gap-3" : ""}`}>
        {icon}
        {children}
      </h1>
      {sub ? <p className="mt-2 max-w-2xl text-sm text-text-secondary">{sub}</p> : null}
    </div>
  );
}
