"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export const PENDING_REFRESH_MS = 3_000;

// Reloads the page's data while a test run hasn't started, so its run page shows the live status.
export function PendingRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), PENDING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
