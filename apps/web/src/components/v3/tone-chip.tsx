import type { Chip } from "@/lib/backend-detail.ts";

const TONES: Record<Chip["tone"], string> = {
  good: "bg-good text-good-foreground",
  warn: "bg-warn text-warn-foreground",
  bad: "bg-bad text-bad-foreground",
  high: "bg-red-50 text-red-700",
  mute: "bg-mute text-mute-foreground",
  info: "bg-info text-info-foreground",
  hu: "bg-hu text-hu-foreground",
};

// The prototype's status badge.
export function ToneChip({ chip }: { chip: Chip }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-[5px] px-2 py-[3px] text-xs font-semibold leading-[1.3] ${TONES[chip.tone]}`}>
      {chip.label}
    </span>
  );
}
