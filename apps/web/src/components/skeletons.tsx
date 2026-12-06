import { Skeleton } from "@/components/ui/skeleton";

// Placeholders shown while a data section streams in. The label is read out; the bars are decoration.
export function ListSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="overflow-hidden rounded-card border border-border bg-card">
      <span className="sr-only">{label}</span>
      <div className="bg-table-head px-4 py-[9px]">
        <Skeleton className="h-3 w-40 bg-black/5" />
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-4 border-t border-row-line px-4 py-[11px]">
          <Skeleton className="size-[30px] rounded-nav" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-3 w-20" />
        </div>
      ))}
    </div>
  );
}

export function DetailSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-2/5" />
    </div>
  );
}
