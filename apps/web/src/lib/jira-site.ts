const ATLASSIAN_CLOUD_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export class JiraSiteAddressError extends Error {}
export class JiraSiteLookupError extends Error {}

export async function resolveJiraCloudId(
  address: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  let site: URL;
  try {
    site = new URL(address.trim());
  } catch {
    throw new JiraSiteAddressError("Enter a Jira site address such as https://example.atlassian.net.");
  }
  if (
    site.protocol !== "https:" || site.port !== "" || site.username !== "" || site.password !== "" ||
    !ATLASSIAN_CLOUD_HOST.test(site.hostname) || (site.pathname !== "" && site.pathname !== "/") ||
    site.search !== "" || site.hash !== ""
  ) {
    throw new JiraSiteAddressError("Enter a Jira site address such as https://example.atlassian.net.");
  }

  let response: Response;
  try {
    response = await fetcher(`https://${site.hostname}/_edge/tenant_info`, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    throw new JiraSiteLookupError("That Jira site could not be found. Check the address and try again.");
  }
  if (!response.ok || response.status >= 300) {
    throw new JiraSiteLookupError("That Jira site could not be found. Check the address and try again.");
  }
  try {
    const value: unknown = await response.json();
    const cloudId = typeof value === "object" && value !== null && "cloudId" in value
      ? (value as { cloudId?: unknown }).cloudId
      : undefined;
    if (typeof cloudId !== "string" || !UUID.test(cloudId)) throw new Error("invalid cloud ID");
    return cloudId;
  } catch {
    throw new JiraSiteLookupError("That Jira site could not be found. Check the address and try again.");
  }
}
