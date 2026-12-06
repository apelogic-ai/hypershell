// Times in the prototype's style, in UTC: "12 s ago", "Dec 2 17:40", "Dec 1".
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parse(value: string): Date | undefined {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const two = (value: number) => String(value).padStart(2, "0");

export function shortDate(value: string): string {
  const date = parse(value);
  return date ? `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}` : value;
}

export function shortDateTime(value: string): string {
  const date = parse(value);
  return date ? `${shortDate(value)} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}` : value;
}

export function relativeAge(value: string, now: number): string {
  const date = parse(value);
  if (!date) return value;
  const seconds = Math.floor((now - date.getTime()) / 1000);
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return shortDateTime(value);
}
