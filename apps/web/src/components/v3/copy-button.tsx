"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { Button } from "@/components/ui/button.tsx";

// The portal's one copy control: an icon button named for what it copies ("Copy ID"), with the tooltip "Copy".
// After a copy it shows a check, and "Copied" as its tooltip and name, for 1.5 s. When the clipboard refuses, it
// selects the shown text (the element `selectTargetId` names), if it was given one, so the person can copy it by hand; it never claims "Copied" then.
export function CopyButton({ label, value, selectTargetId, size = "icon-xs", className = "" }: {
  label: string;
  value: string;
  selectTargetId?: string;
  size?: "icon-xs" | "icon-sm";
  className?: string;
}) {
  const { notify } = useNotifications();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Only the latest attempt may change the state: an earlier copy that finishes late is ignored.
  const latest = useRef(0);

  useEffect(() => () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
  }, []);

  function clearCopied() {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    setCopied(false);
  }

  async function copy() {
    // Every attempt starts unconfirmed, so a refused copy right after a good one never shows "Copied".
    const attempt = ++latest.current;
    clearCopied();
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      if (attempt !== latest.current) return;
      clearCopied();
      const target = selectTargetId === undefined ? null : document.getElementById(selectTargetId);
      const selection = window.getSelection();
      if (target && selection) {
        selection.selectAllChildren(target);
        notify({ tone: "error", title: "Press Ctrl+C or ⌘C to copy." });
      } else {
        notify({ tone: "error", title: "Could not copy. Select the text and copy it." });
      }
      return;
    }
    if (attempt !== latest.current) return;
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), 1_500);
  }

  return (
    <Button
      aria-label={copied ? "Copied" : label}
      className={`text-muted-foreground hover:text-hunter ${className}`}
      onClick={() => void copy()}
      size={size}
      title={copied ? "Copied" : "Copy"}
      type="button"
      variant="ghost"
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  );
}
