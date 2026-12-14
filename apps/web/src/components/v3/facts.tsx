import type { ReactNode } from "react";

// The prototype's facts strip: equal cells divided by hairlines, wrapping on narrow screens. Used by the backend page's
// Governor tab.
export function Facts({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div
      aria-label={label}
      className="flex flex-wrap overflow-hidden rounded-card border border-border bg-background"
      role={label === undefined ? undefined : "group"}
    >
      {children}
    </div>
  );
}

export function Fact({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-[1_1_170px] flex-col gap-1 px-4 py-3 shadow-[1px_0_0_var(--border),0_1px_0_var(--border)]">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`text-sm [overflow-wrap:anywhere] ${mono ? "font-mono" : ""}`}>{children}</span>
    </div>
  );
}

export function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-warn border-t-tangerine [animation-duration:.8s]"
    />
  );
}
