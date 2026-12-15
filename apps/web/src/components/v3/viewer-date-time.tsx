"use client";

import { useEffect, useState } from "react";

function localDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export function ViewerDateTime({ value, prefix = "" }: { value: string; prefix?: string }) {
  const [display, setDisplay] = useState(value);

  useEffect(() => setDisplay(localDateTime(value)), [value]);

  return <time dateTime={value}>{prefix}{display}</time>;
}
