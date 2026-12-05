import type { ReactNode } from "react";

// The prototype's page column: 1080 px wide, 36/32/56 px padding, 22 px between blocks.
export function Page({ children }: { children: ReactNode }) {
  return (
    <div className="page mx-auto flex w-full max-w-[1080px] flex-col gap-[22px] px-8 pt-9 pb-14">
      {children}
    </div>
  );
}
