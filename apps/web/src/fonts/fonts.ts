import localFont from "next/font/local";

// Self-hosted under the SIL Open Font License 1.1 (LICENSE-*.txt in this folder). The files come from the
// official npm packages: @fontsource-variable/plus-jakarta-sans 5.3.0 and geist 1.9.2.
export const plusJakartaSans = localFont({
  src: "./plus-jakarta-sans-latin-wght-normal.woff2",
  weight: "200 800",
  style: "normal",
  display: "swap",
  variable: "--font-plus-jakarta-sans",
});

export const geistMono = localFont({
  src: "./geist-mono-variable.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-geist-mono",
});
