"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LineState } from "@/lib/client/present";

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger"; size?: "sm" | "md" }) {
  const sizes = { sm: "h-7 px-2.5 text-xs", md: "h-9 px-3.5 text-sm" };
  const variants = {
    primary: "bg-accent text-white hover:bg-accent-strong",
    ghost: "border border-border bg-raised text-text hover:border-faint",
    danger: "bg-bad-soft text-bad hover:brightness-125",
  };
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${sizes[size]} ${variants[variant]} ${className}`}
      {...props}
    />
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return <span aria-hidden className={`inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent ${className}`} />;
}

export function Card({ className = "", children }: { className?: string; children: ReactNode }) {
  return <div className={`rounded-xl border border-border bg-surface ${className}`}>{children}</div>;
}

export function Banner({ tone = "info", className = "", children }: { tone?: "info" | "bad" | "ok"; className?: string; children: ReactNode }) {
  const cls =
    tone === "bad" ? "border-bad/40 bg-bad-soft text-bad" : tone === "ok" ? "border-ok/40 bg-ok-soft text-ok" : "border-accent/40 bg-accent-soft text-text";
  return <div className={`rounded-lg border px-3 py-2 text-sm ${cls} ${className}`}>{children}</div>;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <span className={`inline-flex items-center gap-2 text-xs text-muted ${disabled ? "opacity-50" : ""}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition ${checked ? "bg-accent" : "bg-border"} ${disabled ? "" : "cursor-pointer"}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-[18px]" : "left-0.5"}`} />
      </button>
      {label}
    </span>
  );
}

export type Role = "pm" | "qa" | "architect" | "engineer" | "lead";

const ROLE_META: Record<Role, [string, string]> = {
  pm: ["产", "#f2a93b"],
  qa: ["测", "#34c77b"],
  architect: ["架", "#7c6bff"],
  engineer: ["工", "#38bdf8"],
  lead: ["责", "#f472b6"],
};

export function RoleAvatar({ role, size = 26 }: { role: Role; size?: number }) {
  const [ch, color] = ROLE_META[role];
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-bg"
      style={{ width: size, height: size, background: color, fontSize: Math.round(size * 0.5) }}
    >
      {ch}
    </span>
  );
}

export function StatusDot({ state }: { state: LineState }) {
  if (state === "done") return <span className="mt-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-ok text-[11px] leading-none text-bg">✓</span>;
  if (state === "running") return <Spinner className="mt-[3px]" />;
  if (state === "waiting") return <span className="mt-0.5 h-4 w-4 animate-pulse rounded-full border border-accent bg-accent/40" />;
  if (state === "error") return <span className="mt-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-bad text-[11px] leading-none text-bg">✕</span>;
  return <span className="mt-0.5 h-4 w-4 rounded-full border border-border" />;
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { id: T; label: string }[] }) {
  return (
    <div className="flex items-center gap-0.5 rounded-lg border border-border bg-surface p-0.5">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          onClick={() => onChange(it.id)}
          className={`rounded-md px-2.5 py-1 text-xs transition ${value === it.id ? "bg-raised text-text" : "text-muted hover:text-text"}`}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function SpinnerLine({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 text-muted">
      <Spinner />
      {children}
    </span>
  );
}
