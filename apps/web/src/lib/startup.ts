import { needsSecretResolution, resolveWebSecrets, secretsManagerReader } from "./secrets.ts";

// Secrets named by ARN are read into the process environment before any request. A failed read
// stops the server rather than serving without its secrets; the log names only the setting.
export async function prepareWebSecrets(): Promise<void> {
  if (!needsSecretResolution(process.env)) return;
  try {
    const resolved = await resolveWebSecrets(process.env, await secretsManagerReader());
    for (const name of ["WEB_PORTAL_CLIENT_SECRET_ARN", "WEB_SESSION_SECRET_ARN"]) delete process.env[name];
    for (const [name, value] of Object.entries(resolved)) {
      if (value !== undefined) process.env[name] = value;
    }
  } catch (error) {
    console.error(JSON.stringify({
      event: "web_startup_failed",
      reason: error instanceof Error ? error.message : "Secrets could not be read.",
    }));
    process.exit(1);
  }
}
