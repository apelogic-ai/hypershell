"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { AppState } from "@/lib/app-context.tsx";
import { SidebarContent, Wordmark } from "./sidebar-content";

const BAR = "flex h-14 w-full shrink-0 items-center justify-between border-b border-sidebar-line bg-sidebar px-4";

// Below 800 px: a menu bar with the wordmark and a menu button, which opens the sidebar's content as a
// full-screen dialog. Radix traps focus, locks the page's scroll and closes on Escape.
export function MobileMenu({ app }: { app: AppState }) {
  const pathname = usePathname();
  // The menu is open only on the page it was opened from, so a route change closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;

  function closeOnLink(event: MouseEvent<HTMLElement>) {
    if ((event.target as Element).closest("a[href]")) setOpenOn(null);
  }

  return (
    <header className={`${BAR} min-[800px]:hidden`}>
      <Wordmark />
      <Dialog open={open} onOpenChange={(next) => setOpenOn(next ? pathname : null)}>
        <DialogTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Open menu">
            <Menu aria-hidden="true" className="size-5" />
          </Button>
        </DialogTrigger>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          onClick={closeOnLink}
          className="inset-0 top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-y-auto rounded-none border-0 bg-sidebar p-0 shadow-none sm:max-w-none"
        >
          <DialogTitle className="sr-only">Menu</DialogTitle>
          <div className={BAR}>
            <Wordmark />
            <DialogClose asChild>
              <Button variant="ghost" size="icon" aria-label="Close menu">
                <X aria-hidden="true" className="size-5" />
              </Button>
            </DialogClose>
          </div>
          <div className="flex flex-1 flex-col gap-1 px-3 pt-4 pb-4">
            <SidebarContent app={app} />
          </div>
        </DialogContent>
      </Dialog>
    </header>
  );
}
