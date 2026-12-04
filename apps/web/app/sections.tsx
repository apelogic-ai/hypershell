import Link from "next/link";

import { userSignInPath } from "../src/lib/user-session.ts";

export function SignInAgain({ returnPath }: { returnPath: string }) {
  return (
    <p className="notice">
      Your sign-in expired. <Link href={userSignInPath(returnPath)}>Sign in again</Link> to continue.
    </p>
  );
}

export function Nav() {
  return (
    <nav className="nav">
      <Link href="/">Home</Link>
      <Link href="/backends">Connected accounts</Link>
      <Link href="/agents">Agents</Link>
      <Link href="/held-runs">Held runs</Link>
    </nav>
  );
}

export function formatTime(value: string): string {
  return new Date(value).toLocaleString();
}
