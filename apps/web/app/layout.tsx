import type { ReactNode } from "react";

import { geistMono, plusJakartaSans } from "@/fonts/fonts.ts";
import "./globals.css";

export const metadata = { title: "HyperShell" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${plusJakartaSans.variable} ${geistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
