// Runs once when the server starts, before any request.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { prepareWebSecrets } = await import("./src/lib/startup.ts");
  await prepareWebSecrets();
}
