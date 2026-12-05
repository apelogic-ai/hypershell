import Link from "next/link";
import type { ReactNode } from "react";

// The prototype's page heading: an optional back link, the title in hunter, actions on the right.
export function PageHeader({ title, back, actions }: {
  title: string;
  back?: { href: string; label: string };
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
        <h1 className="m-0 text-2xl font-bold tracking-[-0.02em] text-hunter">{title}</h1>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
