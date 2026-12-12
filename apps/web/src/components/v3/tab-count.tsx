export function TabCount({ count }: { count: number }) {
  return (
    <span
      data-testid="tab-count"
      className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-hunter px-1 font-mono text-[11px] font-bold leading-none text-white"
    >
      {count}
    </span>
  );
}
