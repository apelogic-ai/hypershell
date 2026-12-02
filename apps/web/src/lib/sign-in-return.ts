const MAX_RETURN_PATH = 512;

// Only a path on this site can be a return target; anything that a browser could read as another
// origin, a scheme, or a control sequence falls back to the home page.
export function safeReturnPath(value: string | null | undefined): string {
  if (!value || value.length > MAX_RETURN_PATH || !value.startsWith("/")) return "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return "/";
  }
  for (const candidate of [value, decoded]) {
    if (candidate.includes("//") || candidate.includes("\\") || /[\u0000-\u001f\u007f]/u.test(candidate)
      || /^\/*[a-z][a-z0-9+.-]*:/iu.test(candidate)) return "/";
  }
  return value;
}
