// The host of the configured public app origin, for Next's Server Actions origin check. It accepts the
// same values as WEB_APP_ORIGIN in config.ts: an exact HTTPS origin without credentials.
export function publicHost(appOrigin: string | undefined): string | undefined {
  if (!appOrigin) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(appOrigin);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || appOrigin !== parsed.origin) {
    return undefined;
  }
  return parsed.host;
}
