import Link from "@/components/link.tsx";

import { userSignInPath } from "@/lib/user-session.ts";

export function SignInAgain({ returnPath }: { returnPath: string }) {
  return (
    <p className="notice">
      Your sign-in expired. <Link href={userSignInPath(returnPath)}>Sign in again</Link> to continue.
    </p>
  );
}

export function formatTime(value: string): string {
  return new Date(value).toLocaleString();
}
