import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: import.meta.dirname,
  serverExternalPackages: ["@aztec/bb.js", "@noir-lang/noir_js"],

  // keep circuits + crs in the serverless bundle
  outputFileTracingIncludes: {
    "/api/desk": ["./circuits/**/*", "./crs/**/*"],
  },
};

export default nextConfig;
