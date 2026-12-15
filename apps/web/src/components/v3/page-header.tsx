import Link from "@/components/link.tsx";
import type { ReactNode } from "react";

// The prototype's page heading: an optional back link, the title in hunter with any badges beside it, actions on
// the right.
export function PageHeader({ title, back, badges, actions }: {
  title: string;
  back?: { href: string; label: string };
  badges?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {back ? (
        <Link
          href={back.href}
          className="self-start text-[13px] font-medium text-hunter underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine"
        >
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="m-0 text-2xl font-bold tracking-[-0.02em] text-hunter">{title}</h1>
          {badges}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
