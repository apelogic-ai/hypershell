"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { Button } from "@/components/ui/button.tsx";

export function CopyButton({ label, value, className = "" }: { label: string; value: string; className?: string }) {
  const { notify } = useNotifications();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      notify({ tone: "error", title: "Could not copy." });
      return;
    }
    setCopied(true);
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1_500);
  }

  return (
    <Button
      aria-label={copied ? "Copied" : label}
      className={`text-muted-foreground hover:text-hunter ${className}`}
      onClick={() => void copy()}
      size="icon-xs"
      title={copied ? "Copied" : label}
      type="button"
      variant="ghost"
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  );
}
