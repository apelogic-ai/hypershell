"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { SCAN_WAIT_MINUTES, scanOutcome } from "@/lib/backend-detail.ts";
import { relativeAge } from "@/lib/format.ts";

// How often the "Last scanned" words are brought up to date while the page stays open.
const AGE_REFRESH_MS = 30_000;

type Start =
  | { kind: "started"; requestId: string }
  | { kind: "refused"; message: string }
  | { kind: "sign-in" };
type Progress =
  | { kind: "progress"; status: string; failureReason?: string }
  | { kind: "unavailable" }
  | { kind: "sign-in" };

// Asks for a scan and waits for it on the same page: no navigation, no tab change. While the scan is queued or
// running the button is disabled and says so; when it ends, the page's server-rendered data is refreshed in place.
// `activeRequestId` is a scan already in progress when the page was rendered. `lastScanned` is when the backend
// last completed a scan, in words and exactly, as the page rendered it; "never" when it has not reported; left
// out when the page could not read it. The words age on a slow timer while the page stays open.
export function ScanNow({ backendId, activeRequestId, lastScanned, start, progress, pollMs = 3_000 }: {
  backendId: string;
  activeRequestId?: string | undefined;
  lastScanned?: { at: string; ago: string; exact: string } | "never" | undefined;
  start: (backendId: string) => Promise<Start>;
  progress: (backendId: string, requestId: string) => Promise<Progress>;
  pollMs?: number;
}) {
  const router = useRouter();
  const [requestId, setRequestId] = useState(activeRequestId);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string>();
  // The refresh runs as a transition: the page keeps showing what it has until the fresh data is ready, instead
  // of falling back to loading placeholders, so nothing jumps and the scroll position holds.
  const [refreshing, startRefresh] = useTransition();
  // Scans this button has already seen end, so a page refresh that still lists one does not restart the wait.
  const ended = useRef(new Set<string>());
  // The server's words at first, so the first render matches the server's; then this browser's clock.
  const scannedAt = typeof lastScanned === "object" ? lastScanned.at : undefined;
  const [aged, setAged] = useState<{ at: string; ago: string }>();
  useEffect(() => {
    if (scannedAt === undefined) return;
    const timer = setInterval(() => setAged({ at: scannedAt, ago: relativeAge(scannedAt, Date.now()) }), AGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [scannedAt]);

  useEffect(() => {
    if (activeRequestId !== undefined && !ended.current.has(activeRequestId)) setRequestId(activeRequestId);
  }, [activeRequestId]);

  const end = useCallback((id: string, text?: string) => {
    ended.current.add(id);
    setRequestId(undefined);
    setMessage(text);
    // Re-renders the page's server components with fresh data; the URL, tab and scroll position stay.
    startRefresh(() => router.refresh());
  }, [router]);

  useEffect(() => {
    if (requestId === undefined) return;
    let stopped = false;
    let unread = 0;
    // One check at a time: on a slow API the next tick waits for the answer instead of asking again.
    let checking = false;
    const startedAt = Date.now();
    const timer = setInterval(async () => {
      if (checking) return;
      if (Date.now() - startedAt > SCAN_WAIT_MINUTES * 60_000) {
        end(requestId, "The scan has not finished yet. Its result will appear in the Governor tab's Scans.");
        return;
      }
      checking = true;
      const result = await progress(backendId, requestId).catch((): Progress => ({ kind: "unavailable" }));
      checking = false;
      if (stopped) return;
      if (result.kind === "sign-in") return end(requestId);
      if (result.kind === "unavailable") {
        unread += 1;
        if (unread >= 3) end(requestId, "The scan's progress could not be read. Its result will appear in the Governor tab's Scans.");
        return;
      }
      unread = 0;
      const outcome = scanOutcome(result);
      if (outcome.kind === "finished") end(requestId);
      if (outcome.kind === "failed") end(requestId, outcome.message);
    }, pollMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [backendId, end, pollMs, progress, requestId]);

  const scan = async () => {
    setStarting(true);
    setMessage(undefined);
    const result = await start(backendId).catch((): Start => ({
      kind: "refused",
      message: "The scan could not be started. Try again shortly.",
    }));
    setStarting(false);
    if (result.kind === "started") setRequestId(result.requestId);
    else if (result.kind === "refused") setMessage(result.message);
    // The session ended: a refresh lets the page ask for sign-in where it already does.
    else startRefresh(() => router.refresh());
  };

  // Busy until the scan has ended and the page shows its result.
  const scanning = starting || requestId !== undefined || refreshing;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="m-0 text-xs text-muted-foreground text-right" data-testid="last-scanned">
          {lastScanned === undefined ? "Last scan time unavailable" : lastScanned === "never" ? "Never scanned" : (
            <>
              Last scanned{" "}
              <time dateTime={lastScanned.at} title={lastScanned.exact}>
                {aged?.at === lastScanned.at ? aged.ago : lastScanned.ago}
              </time>
              <span className="sr-only"> ({lastScanned.exact})</span>
            </>
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={scanning}
          aria-busy={scanning}
          // "asked" until the request is accepted, then "waiting" for the scan itself.
          data-scan={requestId !== undefined ? "waiting" : starting ? "asked" : "idle"}
          onClick={() => void scan()}
        >
          {scanning ? <LoaderCircle aria-hidden data-testid="scan-progress" className="animate-spin" /> : null}
          {scanning ? "Scanning…" : "Scan now"}
        </Button>
      </div>
      {message === undefined ? null : <p role="alert" className="m-0 max-w-xs text-xs text-muted-foreground sm:text-right">{message}</p>}
    </div>
  );
}
