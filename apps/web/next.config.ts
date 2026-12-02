import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Trace from this app so the standalone server sits at the root of its output.
  outputFileTracingRoot: import.meta.dirname,
  poweredByHeader: false,
};

export default nextConfig;
