import type { ReactNode } from "react";

import type { AppState } from "@/lib/app-context.tsx";
import { MobileMenu } from "./mobile-menu";
import { SidebarContent, Wordmark } from "./sidebar-content";

// The prototype's frame: a 236 px custard sidebar beside the content. Below 800 px, where the two no longer fit
// side by side, a menu bar with a full-screen menu takes the sidebar's place. The rows pack to the top there,
// while from 800 px the single row stretches so the sidebar fills the window's height.
export function AppShell({ app, children }: { app: AppState; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-wrap content-start min-[800px]:h-dvh min-[800px]:min-h-0 min-[800px]:flex-nowrap min-[800px]:content-stretch min-[800px]:overflow-hidden">
      <MobileMenu app={app} />
      <aside className="hidden max-w-full flex-[1_1_236px] flex-col gap-1 border-r border-sidebar-line bg-sidebar px-3 pt-5 pb-4 min-[800px]:sticky min-[800px]:top-0 min-[800px]:flex min-[800px]:h-dvh min-[800px]:flex-[0_0_236px]">
        <div className="flex h-9 items-center px-2 pb-4 box-content">
          <Wordmark />
        </div>
        <SidebarContent app={app} />
      </aside>
      <main className="min-w-0 flex-[999_1_560px] min-[800px]:h-dvh min-[800px]:min-h-0 min-[800px]:overflow-y-auto">{children}</main>
    </div>
  );
}
