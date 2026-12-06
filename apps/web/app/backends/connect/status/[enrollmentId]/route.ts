import { readWebConfig } from "../../../../../src/lib/config.ts";
import { isEnrollmentId, type EnrollmentView } from "../../../../../src/lib/onboarding.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "../../../../../src/lib/user-api.ts";
import { currentUserSession } from "../../../../../src/lib/user-session.ts";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

// Same-origin progress for the connect page; it relays the public enrollment status route.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ enrollmentId: string }> },
): Promise<Response> {
  const { enrollmentId } = await params;
  if (!isEnrollmentId(enrollmentId)) {
    return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  const session = await currentUserSession();
  if (session === undefined) return Response.json({ error: "sign_in_required" }, { status: 401, headers: NO_STORE });
  try {
    const view = await userApiRequest<EnrollmentView>(
      readWebConfig(), session, `/api/v1/enrollments/${encodeURIComponent(enrollmentId)}`,
    );
    return Response.json(view, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof UserSignInRequired) {
      return Response.json({ error: "sign_in_required" }, { status: 401, headers: NO_STORE });
    }
    if (error instanceof UserApiError) {
      return Response.json({ error: "unavailable" }, { status: error.status === 404 ? 404 : 502, headers: NO_STORE });
    }
    throw error;
  }
}
