import type { WebConfig } from "./config.ts";
import type { Session } from "./session.ts";

export class UserSignInRequired extends Error {}

export class UserApiError extends Error {
  readonly status: number;
  /** The API's error code (error.schema.json), when it sent one; never its reason text. */
  readonly code?: string;

  constructor(status: number, code?: string) {
    super("The request could not be completed.");
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = await response.json() as { code?: unknown };
    return typeof body.code === "string" && /^[A-Z][A-Z_]{0,63}$/u.test(body.code) ? body.code : undefined;
  } catch {
    return undefined;
  }
}

// Calls a public API route as the signed-in user. The user token stays on the server.
async function userApiFetch(
  config: WebConfig,
  session: Session,
  path: string,
  init: RequestInit | undefined = undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (session.userAccessToken === undefined || session.userAccessTokenExpiresAt === undefined ||
      session.userAccessTokenExpiresAt <= nowSeconds) {
    throw new UserSignInRequired();
  }
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${session.userAccessToken}`);
  headers.set("x-acting-user", session.userId);
  headers.set("accept", "application/json");
  const response = await fetcher(`${config.apiBaseUrl}${path}`, { ...init, headers, cache: "no-store" });
  if (response.status === 401) throw new UserSignInRequired();
  if (!response.ok) throw new UserApiError(response.status, await errorCode(response));
  return response;
}

export async function userApiRequest<T>(
  config: WebConfig,
  session: Session,
  path: string,
  init: RequestInit | undefined = undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const response = await userApiFetch(config, session, path, init, nowSeconds, fetcher);
  return response.json() as Promise<T>;
}

export async function userApiRequestVoid(
  config: WebConfig,
  session: Session,
  path: string,
  init: RequestInit | undefined = undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await userApiFetch(config, session, path, init, nowSeconds, fetcher);
}
