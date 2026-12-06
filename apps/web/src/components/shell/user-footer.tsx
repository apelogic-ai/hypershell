import { initials } from "./initials";

export function UserFooter({ name, email, providerLabel }: {
  name?: string;
  email?: string;
  providerLabel: string;
}) {
  const display = name || email || "Signed in";
  return (
    <div className="mt-5 flex items-start gap-2.5 border-t border-sidebar-line px-2 pt-3">
      <span className="inline-grid size-8 shrink-0 place-items-center rounded-full bg-custard text-xs font-semibold text-info-foreground">
        {initials(display)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-[13px] font-semibold">{display}</span>
        <span className="truncate text-xs text-muted-foreground">Signed in with {providerLabel}</span>
        <form method="post" action="/sign-out" className="pt-1">
          <button
            type="submit"
            className="cursor-pointer border-0 bg-transparent p-0 text-xs font-medium text-hunter underline decoration-link-underline underline-offset-[3px] hover:decoration-tangerine"
          >
            Sign out
          </button>
        </form>
      </span>
    </div>
  );
}
