import type { WebProvider } from "../src/lib/config.ts";

export function SignInView({ providers, next, failed }: {
  providers: readonly WebProvider[];
  next: string;
  failed: boolean;
}) {
  return (
    <main className="sign-in">
      <h1>Sign in to HyperShell</h1>
      {failed ? <p className="notice" role="alert">Sign-in could not be completed. Try again.</p> : null}
      <div className="providers">
        {providers.map((provider) => {
          const query = new URLSearchParams({ provider: provider.id, ...(next === "/" ? {} : { next }) });
          return (
            <a key={provider.id} className="button" href={`/login?${query.toString()}`}>
              Continue with {provider.label}
            </a>
          );
        })}
      </div>
    </main>
  );
}
