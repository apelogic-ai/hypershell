"use client";

import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

const ICON_BUTTON = "text-code-foreground hover:bg-code-foreground/15 hover:text-code-foreground";

// The prototype's dark code block, with a copy button at its top right. For a fragment that holds the
// enrollment code, an eye button sits beside it; the copy button always copies the real text.
export function CodeFragment({ text, copyText = text, secret }: {
  text: string;
  copyText?: string;
  secret?: { shown: boolean; onToggle: () => void };
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(copyText);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div data-testid="code-fragment" className="relative rounded-card bg-code">
      <pre className={`m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap text-code-foreground [overflow-wrap:anywhere] ${secret ? "pr-[84px]" : "pr-12"}`}>
        {text}
      </pre>
      <div className="absolute top-1.5 right-1.5 flex gap-0.5">
        {secret ? (
          <Button type="button" variant="ghost" size="icon-sm" className={ICON_BUTTON}
            aria-label={secret.shown ? "Hide code" : "Show code"} onClick={secret.onToggle}>
            {secret.shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="icon-sm" className={ICON_BUTTON}
          aria-label={copied ? "Copied" : "Copy"} onClick={copy}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}
