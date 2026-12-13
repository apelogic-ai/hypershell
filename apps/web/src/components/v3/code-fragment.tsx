"use client";

import { Eye, EyeOff } from "lucide-react";
import { useId } from "react";

import { Button } from "@/components/ui/button";

import { CopyButton } from "./copy-button.tsx";

const ICON_BUTTON = "text-code-foreground hover:bg-code-foreground/15 hover:text-code-foreground";

// The prototype's dark code block, with the copy button at its top right, named for what it copies. For a fragment
// that holds the enrollment code, an eye button sits beside it; the copy button always copies the real text. When the
// clipboard refuses, the block's text is selected for copying by hand, unless it is hidden.
export function CodeFragment({ text, copyText = text, label, secret }: {
  text: string;
  copyText?: string;
  label: string;
  secret?: { shown: boolean; onToggle: () => void };
}) {
  const block = useId();
  return (
    <div data-testid="code-fragment" className="relative rounded-card bg-code">
      <pre id={block} className={`m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap text-code-foreground [overflow-wrap:anywhere] ${secret ? "pr-[84px]" : "pr-12"}`}>
        {text}
      </pre>
      <div className="absolute top-1.5 right-1.5 flex gap-0.5">
        {secret ? (
          <Button type="button" variant="ghost" size="icon-sm" className={ICON_BUTTON}
            aria-label={secret.shown ? "Hide code" : "Show code"} onClick={secret.onToggle}>
            {secret.shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </Button>
        ) : null}
        <CopyButton
          label={label}
          value={copyText}
          selectTargetId={text === copyText ? block : undefined}
          size="icon-sm"
          className={ICON_BUTTON}
        />
      </div>
    </div>
  );
}
