import Link from "@/components/link.tsx";
import { Fragment, type CSSProperties, type ReactNode } from "react";

export interface DataTableRow {
  cells: ReactNode[];
  detail?: ReactNode;
}

// The prototype's list card: a custard header row and rows on a shared CSS grid, with a dashed empty state.
export function DataTable({ columns, head, rows, empty, label, stackOnPhone = false }: {
  columns: string;
  head: readonly string[];
  rows: Array<ReactNode[] | DataTableRow>;
  empty: string;
  label: string;
  stackOnPhone?: boolean;
}) {
  if (rows.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-input px-6 py-8 text-center text-sm text-muted-foreground">
        {empty}
      </div>
    );
  }
  const responsiveColumns = { "--table-columns": columns } as CSSProperties;
  return (
    <div className="overflow-x-auto rounded-card border border-border bg-card">
      <div role="table" aria-label={label} className={stackOnPhone ? "md:min-w-[850px]" : "min-w-[720px]"}>
        <div role="row" className={`gap-4 bg-table-head px-4 py-[9px] text-xs font-semibold text-muted-foreground ${stackOnPhone ? "hidden md:grid md:[grid-template-columns:var(--table-columns)]" : "grid"}`} style={stackOnPhone ? responsiveColumns : { gridTemplateColumns: columns }}>
          {head.map((cell) => <span key={cell} role="columnheader">{cell}</span>)}
        </div>
        {rows.map((row, index) => {
          const cells = Array.isArray(row) ? row : row.cells;
          const detail = Array.isArray(row) ? undefined : row.detail;
          return (
            <Fragment key={index}>
              <div role="row" data-row-kind="data" className={`items-center gap-4 border-t border-row-line px-4 py-[11px] ${stackOnPhone ? "grid grid-cols-1 md:[grid-template-columns:var(--table-columns)]" : "grid"}`} style={stackOnPhone ? responsiveColumns : { gridTemplateColumns: columns }}>
                {cells.map((cell, cellIndex) => (
                  <span
                    key={cellIndex}
                    role="cell"
                    data-label={stackOnPhone ? head[cellIndex] : undefined}
                    className={`min-w-0 ${stackOnPhone ? "before:mb-1 before:block before:text-[11px] before:font-bold before:uppercase before:tracking-[.05em] before:text-muted-foreground before:content-[attr(data-label)] md:before:hidden" : ""}`}
                  >
                    {cell}
                  </span>
                ))}
              </div>
              {detail === undefined ? null : (
                <div role="row" data-row-kind="detail" className="border-t border-row-line bg-mute/30 px-4 py-3">
                  <div role="cell" className="min-w-0">{detail}</div>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

// A row's main cell: a square initials badge, the name (a link when it has a page), and a muted line below.
export function MainCell({ initials, title, href, sub }: {
  initials: string;
  title: string;
  href?: string;
  sub?: string | undefined;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="inline-grid size-[30px] shrink-0 place-items-center rounded-nav bg-olive text-xs font-semibold text-foreground">
        {initials}
      </span>
      <span className="flex min-w-0 flex-col gap-px">
        {href === undefined ? <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{title}</span> : (
          <Link
            href={href}
            className="self-start text-sm font-semibold text-foreground underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:text-foreground hover:decoration-tangerine"
          >
            {title}
          </Link>
        )}
        {sub ? <span className="truncate text-xs text-muted-foreground">{sub}</span> : null}
      </span>
    </span>
  );
}
