import type { ReactNode } from "react";

export const metadata = { title: "HyperShell" };

const styles = `
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { width: min(24rem, calc(100vw - 2rem)); display: grid; gap: 1rem; }
  h1 { font-size: 1.5rem; margin: 0; }
  h2 { font-size: 1.125rem; margin: 0; }
  .providers { display: grid; gap: 0.5rem; }
  a.button, button { display: block; padding: 0.75rem 1rem; border-radius: 0.5rem; border: 1px solid currentColor;
    background: none; color: inherit; font: inherit; text-align: center; text-decoration: none; cursor: pointer; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 0.25rem 1rem; margin: 0; }
  dt { font-weight: 600; }
  .notice { margin: 0; }
  .held-runs, .differences { display: grid; gap: 0.75rem; margin: 0; padding-left: 1.25rem; }
  .held-runs li, .differences li { display: grid; gap: 0.25rem; }
  .decisions { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <style>{styles}</style>
      </head>
      <body>{children}</body>
    </html>
  );
}
